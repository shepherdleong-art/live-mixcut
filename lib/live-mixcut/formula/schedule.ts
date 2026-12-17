/**
 * 新规矩的「排时间」：配音之后用排片计算排出画面、声音、字幕和审片标记。
 *
 * 输入全部来自前面阶段的冻结数据和结果：定声音的 plan、配音的实际时长与逐字时间。
 * 这一步只有两种结果：排好了（存结果、生成成片版本），或者失败（带原因，能重试）。
 */
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaNarrationAudio } from './narration.ts';
import { verifyFormulaCandidate, type FormulaCandidateSource } from './candidate-media.ts';
import { readFrozenAssetPreviewProxy } from '../preview-proxy/store.ts';
import { previewSourceAudio } from './preview-source-audio.ts';
import { projectAssetFileIdentity, projectAssetMimeType } from '../project-asset-media.ts';
import { listAssetSources, resolveSourceFilePath } from '../media-catalog.ts';
import { arrangeFormulaTime, framesToMicroseconds, SCHEDULING_FPS, validateFormulaShortFilm, type NarrationTake, type TimelinePlan, type VoicePlan } from '../scheduling/index.ts';
import type { BatchShotUsage, SchedulingFile, SchedulingJudgment, SchedulingLineGap, SchedulingLineTake, SchedulingScript, SchedulingSlotMaterial,
  SchedulingUnifiedNarration } from '../scheduling/types.ts';
import { isUnifiedNarrationVersion, UNIFIED_NARRATION_VERSION, type UnifiedNarrationVersion } from './unified-narration-align.ts';
import { narrationSourceForSound } from './narration-source.ts';
import type { FormulaGenerationOutput, FormulaGenerationRequest } from './generation.ts';
import type { FormulaSelection } from './selection.ts';
import { readFormulaVoiceStage, readFormulaVoiceNarrationResultOfStage, readFormulaVoiceResultOfStage,
  type FormulaVoiceNarrationStageResult } from './pipeline-v2.ts';
import { verifyFormulaCandidateCached, recheckFormulaCandidateCached } from './candidate-cache.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';
import type { FormulaScheduleAudioLoudness } from './schedule-audio-loudness.ts';
import { formulaGenerationMaterialSnapshot } from './generation-materials.ts';

export interface FormulaScheduleStageInput {
  formatVersion: 1;
  /** 排片算法的版本；算法一变就按新输入重排一次，不沿用旧结果。旧记录没有这个字段。 */
  schedulingVersion?: string;
  /** 04：按真实词级时间规划切点的规则版本；不传走旧切点规则。 */
  cutFitVersion?: import('../scheduling/types.ts').CutFitVersion;
  /** 06：显式整稿配音版本；阶段输入可选记录，旧阶段没有此字段。 */
  unifiedNarrationVersion?: UnifiedNarrationVersion;
  voiceStageId: string;
  narrationStageId: string | null;
}

export interface FormulaScheduleStageResult {
  status: 'planned';
  algorithmVersion: 'formula-schedule/1';
  executionReady: false;
  reviewStatus: 'pending';
  voiceStageId: string;
  narrationStageId: string | null;
  plan: VoicePlan;
  timeline: TimelinePlan;
  /** 排时间阶段发现的句级缺口；有缺口时这一句保留声音、暂时没有画面，等补镜。 */
  lineGaps?: SchedulingLineGap[];
  /** 每段人声实际取用区间的响度测量；旧结果没有时按未调平处理。 */
  audioLoudness?: FormulaScheduleAudioLoudness[];
  warnings: string[];
}

export interface FormulaScheduleStage {
  id: string; selectionStageId: string; voiceStageId: string; narrationStageId: string | null;
  revision: number; input: FormulaScheduleStageInput;
}

/**
 * 旧定声音阶段里的 protectedOutUs 已被 5 秒封顶，不能用于判断动作做完。
 * 排时间时按冻结生成请求里的 materialNotes 重建完整动作打点，旧阶段也能正确重排。
 */
export function withFormulaFrozenActions(materials: SchedulingSlotMaterial[],
  request: FormulaGenerationRequest): SchedulingSlotMaterial[] {
  const { actionByAsset, evidenceByAsset, actionEvidenceByAsset } = frozenActionsByAsset(request);
  return materials.map(material => ({
    ...material,
    files: material.files.map(file => file.speech
      ? file
      : { ...file, visualEvidence: evidenceByAsset.get(file.assetId), action: actionByAsset.get(file.assetId) ?? null,
        ...(actionEvidenceByAsset.get(file.assetId) ? { actionEvidence: actionEvidenceByAsset.get(file.assetId) } : {}) }),
  }));
}

/**
 * 逐句匹配带来的本句候选也按冻结资料重建动作打点：
 * 定声音阶段封存的动作可能被截断，排时间必须用完整打点判断「动作做完」还在不在可取片段里。
 */
export function withFormulaFrozenTakeActions(lineTakes: readonly SchedulingLineTake[] | undefined,
  request: FormulaGenerationRequest): SchedulingLineTake[] | undefined {
  if (!lineTakes) return undefined;
  const { actionByAsset, evidenceByAsset, actionEvidenceByAsset } = frozenActionsByAsset(request);
  return lineTakes.map(take => ({
    ...take,
    candidates: take.candidates.map(file => file.speech
      ? file
      : { ...file, visualEvidence: evidenceByAsset.get(file.assetId), action: actionByAsset.get(file.assetId) ?? null,
        ...(actionEvidenceByAsset.get(file.assetId) ? { actionEvidence: actionEvidenceByAsset.get(file.assetId) } : {}) }),
  }));
}

function frozenActionsByAsset(request: FormulaGenerationRequest) {
  const evidenceByAsset = new Map<string, string>();
  const actionByAsset = new Map<string, { startUs: number; doneUs: number | null; endUs: number; seen: boolean } | null>();
  const actionEvidenceByAsset = new Map<string, SchedulingFile['actionEvidence']>();
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (snapshot) {
    for (const item of snapshot.view.items) {
      const action = item.analysis?.action;
      evidenceByAsset.set(item.assetId, [item.analysis?.description ?? item.description, ...(item.actions ?? [])].join(' ').trim());
      actionByAsset.set(item.assetId, action ? {
        startUs: action.startUs, doneUs: action.doneUs, endUs: action.endUs, seen: action.seen,
      } : null);
      if (item.analysis?.actionEvidence) actionEvidenceByAsset.set(item.assetId, item.analysis.actionEvidence);
    }
  } else {
    const notes = new Map(request.input.materialNotes.map(note => [note.bindingId, note]));
    const assetByBinding = new Map(request.input.materialIndex.bindings.map(binding => [binding.id, binding.assetId]));
    for (const [bindingId, note] of notes) {
      const assetId = assetByBinding.get(bindingId);
      if (!assetId) continue;
      const action = note.analysis?.action;
      if (note.analysis?.description) evidenceByAsset.set(assetId, note.analysis.description);
      actionByAsset.set(assetId, action ? {
        startUs: action.startUs, doneUs: action.doneUs, endUs: action.endUs, seen: action.seen,
      } : null);
    }
  }
  return { actionByAsset, evidenceByAsset, actionEvidenceByAsset };
}

export function readFormulaScheduleStage(db: Database.Database, stageId: string): FormulaScheduleStage {
  const row = db.prepare('SELECT * FROM live_mixcut_formula_schedule_stages WHERE id=?').get(stageId) as
    { id: string; selectionStageId: string; voiceStageId: string; narrationStageId: string | null; revision: number; inputJson: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '排时间阶段不存在');
  const input = JSON.parse(row.inputJson) as FormulaScheduleStageInput;
  if (input.formatVersion !== 1) throw new BatchDomainError('conflict', '不支持这次排时间的输入版本');
  if (input.unifiedNarrationVersion !== undefined && !isUnifiedNarrationVersion(input.unifiedNarrationVersion)) {
    throw new BatchDomainError('conflict', '不支持这次排时间的整稿配音版本');
  }
  return { ...row, input };
}

export function readFormulaScheduleStageResult(db: Database.Database, stageId: string): FormulaScheduleStageResult | null {
  const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stageId) as
    { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaScheduleStageResult : null;
}

/** 这条成片最新一次排时间的结果；没有就是还没排。 */
export function readFormulaScheduleResult(db: Database.Database, selectStageId: string): FormulaScheduleStageResult | null {
  const row = db.prepare(`SELECT x.resultJson FROM live_mixcut_formula_schedule_stages s
    JOIN live_mixcut_stage_results x ON x.stageId=s.id
    WHERE s.selectionStageId=? ORDER BY s.revision DESC LIMIT 1`).get(selectStageId) as { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaScheduleStageResult : null;
}

export function readFormulaScheduleStageId(db: Database.Database, selectStageId: string): string | null {
  const row = db.prepare('SELECT id FROM live_mixcut_formula_schedule_stages WHERE selectionStageId=? ORDER BY revision DESC LIMIT 1')
    .get(selectStageId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** 配音的逐行结果；没有要配音的行时是空数组。 */
export function narrationTakes(result: FormulaVoiceNarrationStageResult | null): NarrationTake[] {
  if (result?.unifiedNarration) {
    const frameUs = 1_000_000 / SCHEDULING_FPS;
    const frameCeil = (us: number) => Math.max(0, Math.ceil(us / frameUs - 1e-6));
    return result.unifiedNarration.lines.map(line => ({
      lineIndex: line.lineIndex, text: line.text,
      durationUs: line.windowEndUs - line.windowStartUs,
      durationFrames: frameCeil(line.windowEndUs) - frameCeil(line.windowStartUs),
      words: line.words.map(word => ({ text: word.text, startUs: word.startUs - line.windowStartUs,
        endUs: word.endUs - line.windowStartUs })),
      contentFingerprint: result.unifiedNarration!.audio.fingerprint,
    }));
  }
  return (result?.items ?? []).map(item => ({ lineIndex: item.lineIndex, text: item.text,
    durationUs: item.audio.durationUs, words: item.audio.words.map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs })),
    contentFingerprint: item.audio.fingerprint, relativePath: item.audio.relativePath }));
}

/** 整稿配音结果 → 排时间纯输入；旧逐行/外部整篇/回退逐行返回 null。 */
export function unifiedNarrationScheduleInput(result: FormulaVoiceNarrationStageResult | null): SchedulingUnifiedNarration | null {
  const unified = result?.unifiedNarration;
  if (!unified) return null;
  if (unified.version !== UNIFIED_NARRATION_VERSION) {
    throw new BatchDomainError('conflict', '整稿配音结果版本不受支持，请重新生成或显式回退逐行配音');
  }
  return {
    version: UNIFIED_NARRATION_VERSION, durationUs: unified.audio.durationUs,
    relativePath: unified.audio.relativePath, contentFingerprint: unified.audio.fingerprint,
    words: unified.words.map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs })),
    lines: unified.lines.map(line => ({
      lineIndex: line.lineIndex, text: line.text, speechStartUs: line.speechStartUs, speechEndUs: line.speechEndUs,
      windowStartUs: line.windowStartUs, windowEndUs: line.windowEndUs,
      words: line.words.map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs })),
    })),
  };
}

export function formulaBatchShotUsage(request: FormulaGenerationRequest, output: FormulaGenerationOutput): BatchShotUsage | undefined {
  if (request.outputs.length < 2) return undefined;
  const ordinal = request.outputs.findIndex(item => item.planId === output.planId);
  if (ordinal < 0) return undefined;
  const byCode = new Map<string, { count: number; before: number }>();
  request.outputs.forEach((film, index) => {
    for (const { logicalCode } of film.slots) {
      const usage = byCode.get(logicalCode) ?? { count: 0, before: 0 };
      usage.count++;
      if (index < ordinal) usage.before++;
      byCode.set(logicalCode, usage);
    }
  });
  return { ordinal, byCode };
}

export interface FormulaSchedulePlanInput {
  batchUsage?: BatchShotUsage;
  script: SchedulingScript;
  plan: VoicePlan;
  materials: import('../scheduling/types.ts').SchedulingSlotMaterial[];
  judgment: SchedulingJudgment;
  narration: FormulaVoiceNarrationStageResult | null;
  /** 逐句匹配的取段与合格候选；旧阶段结果没有时按旧规矩补镜。 */
  lineTakes?: readonly SchedulingLineTake[];
  /** 02：显式新规则；旧阶段结果不传保持旧行为。 */
  editorialRulesVersion?: import('../editorial/action-state-policy.ts').EditorialRulesVersion;
  /** 04：显式切点规则版本；不传、无可靠词、人工锁定、外部整篇均分或缺口时保持旧规则。 */
  cutFitVersion?: import('../scheduling/types.ts').CutFitVersion;
  /** 06：显式整稿配音版本；结果缺少整稿对齐且没有逐行回退记录时拒绝排片。 */
  unifiedNarrationVersion?: UnifiedNarrationVersion;
}

/** 纯计算：排片计算 + 逐条检查。规矩 h 不通过时抛错，由调用方让这条成片带原因失败。 */
export function buildFormulaSchedulePlan(input: FormulaSchedulePlanInput): TimelinePlan {
  const unified = unifiedNarrationScheduleInput(input.narration);
  const external = unified ? undefined : input.narration?.items.find(item => item.audio.externalNarrationId);
  if (!unified && input.unifiedNarrationVersion === UNIFIED_NARRATION_VERSION
    && !external && !input.narration?.unifiedNarrationFallback) {
    throw new BatchDomainError('conflict', '整稿配音结果缺失或不可用，不能按旧的逐行/平均时间冒充整稿对齐；请重新生成或显式回退逐行配音');
  }
  // An imported recording is one continuous take. These frame budgets guide
  // pictures only; no audio is split and no word/cue timing is inferred.
  const lines = input.plan.lines.filter(line => !line.fate);
  const totalFrames = external ? Math.ceil(external.audio.durationUs * SCHEDULING_FPS / 1_000_000) : 0;
  const narration = unified ? narrationTakes(input.narration) : external ? lines.map((line, index): NarrationTake => {
    const start = Math.floor(index * totalFrames / lines.length);
    const end = Math.floor((index + 1) * totalFrames / lines.length);
    return { lineIndex: line.index, text: line.text, durationUs: framesToMicroseconds(Math.max(1, end - start)), words: [] };
  }) : narrationTakes(input.narration);
  const timeline = arrangeFormulaTime({ batchUsage: input.batchUsage, plan: input.plan, materials: input.materials, narrations: narration,
    judgment: input.judgment, scriptNumber: input.script.scriptNumber, copyIndex: input.script.copyIndex,
    ...(unified ? { unifiedNarration: unified } : {}),
    ...(input.lineTakes?.length ? { lineTakes: input.lineTakes } : {}),
    ...(input.editorialRulesVersion ? { editorialRulesVersion: input.editorialRulesVersion } : {}),
    ...(input.cutFitVersion ? { cutFitVersion: input.cutFitVersion } : {}) });
  if (external) {
    timeline.sounds = [{ id: `narration:${external.lineIndex}`, kind: 'narration', slotIndex: null,
      lineIndexes: lines.map(line => line.index), logicalCode: null, assetId: null,
      contentFingerprint: external.audio.fingerprint, fileName: null, text: external.text,
      timelineStartFrame: 0, timelineEndFrame: totalFrames, timelineStartUs: 0, timelineEndUs: external.audio.durationUs,
      sourceInUs: 0, sourceOutUs: external.audio.durationUs, relativePath: external.audio.relativePath,
      timingSource: external.audio.timingSource, externalNarrationId: external.audio.externalNarrationId }];
    timeline.words = external.audio.words.map(word => ({ soundId: timeline.sounds[0].id, ...word }));
    timeline.speechEndUs = external.audio.durationUs;
  }
  const problems = validateFormulaShortFilm({ plan: input.plan, timeline, materials: input.materials });
  if (problems.length) throw new BatchDomainError('conflict', `排时间没有通过检查：${problems.join('；')}`);
  return timeline;
}

/** 从阶段自己的冻结输入还原排时间要用的全部东西。 */
export function readFormulaScheduleInput(db: Database.Database, stage: FormulaScheduleStage) {
  const voiceStage = readFormulaVoiceStage(db, stage.voiceStageId);
  const plan = readFormulaVoiceResultOfStage(db, stage.voiceStageId);
  if (!plan) throw new BatchDomainError('conflict', '排时间缺少定声音结果');
  const narration = stage.narrationStageId ? readFormulaVoiceNarrationResultOfStage(db, stage.narrationStageId) : null;
  if (stage.narrationStageId && !narration) throw new BatchDomainError('conflict', '排时间缺少配音结果');
  if (plan.narrationLines.length && !narration) throw new BatchDomainError('conflict', '排时间缺少这部成片的配音');
  const selection = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?')
    .get(stage.selectionStageId) as { resultJson: string } | undefined;
  if (!selection) throw new BatchDomainError('conflict', '排时间缺少选片结果');
  return { voiceStage, plan, narration, selection: JSON.parse(selection.resultJson) as FormulaSelection };
}

export function readFormulaScheduleSelection(db: Database.Database, selectStageId: string): FormulaSelection {
  const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(selectStageId) as
    { resultJson: string } | undefined;
  if (!row) throw new BatchDomainError('conflict', '排时间缺少选片结果');
  return JSON.parse(row.resultJson) as FormulaSelection;
}

/** 定声音里的 slotIndex 就是公式镜头序号，和选片槽位一一对应。 */
export function selectionSlotId(selection: FormulaSelection, slotIndex: number): string {
  const slot = selection.slots[slotIndex];
  if (!slot) throw new BatchDomainError('conflict', '排时间与选片槽位对不上');
  return slot.slotId;
}

/** 成片版本和排时间结果对得上；失败信息写明是哪一份材料出了问题。 */
export async function verifyFormulaScheduleFiles(db: Database.Database, projectId: string, request: FormulaGenerationRequest,
  timeline: TimelinePlan, signal: AbortSignal): Promise<{ verified: FormulaVerifiedCandidate[]; recheck: () => void }> {
  const files = new Map<string, { contentFingerprint: string; fileName: string }>();
  for (const clip of timeline.clips) files.set(clip.assetId, { contentFingerprint: clip.contentFingerprint, fileName: clip.fileName });
  const verified: FormulaVerifiedCandidate[] = [];
  for (const [assetId, file] of files) {
    // 人工补镜可能用了冻结输入之外的素材（推荐之外的项目原片、预览里新导入的原片）：
    // 这类素材没有冻结来源，按它当前登记的来源核验，不能因此让整条排时间失败。
    const frozenSources = request.input.mediaSources.find(item => item.assetId === assetId)?.sources ?? [];
    const sources = frozenSources.length ? frozenSources
      : listAssetSources(db, assetId).map(source => ({ id: source.id, location: source.locationJson }));
    const candidate = await verifyFormulaCandidateCached(db, projectId, assetId, file.contentFingerprint, sources, signal);
    if (!candidate) throw new BatchDomainError('conflict', `排时间要用到的素材无法核验：${file.fileName}。请恢复原片后重试`);
    verified.push(candidate);
  }
  return { verified, recheck: () => { for (const candidate of verified) recheckFormulaCandidateCached(db, projectId, candidate); } };
}

/** 生成时的脚本编号和份次，排时间只需要这两个数。 */
export function scheduleScriptOf(request: FormulaGenerationRequest, output: FormulaGenerationOutput,
  codes?: readonly string[]): SchedulingScript {
  const script = request.input.scripts.find(item => item.key === output.scriptKey);
  if (!script) throw new BatchDomainError('conflict', '这条成片缺少冻结的脚本');
  return { scriptNumber: output.scriptNumber, copyIndex: output.copyIndex,
    lines: script.bodyText.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    // 有定声音时用那一阶段的编号（来自逐句匹配）；没有时才退回归档的槽位编号。
    codes: codes ? [...codes] : output.slots.map(slot => slot.logicalCode),
    estimatedDurationSec: script.targetDurationSec ?? null };
}

export interface FormulaScheduleOutputOwner { planId: string; selectionStageId: string; requestId: string }

/** 这条成片确实由这次排时间产生；界面传来的阶段身份不接受张冠李戴。 */
export function readFormulaScheduleOutputOwner(db: Database.Database, outputVersionId: string,
  scheduleStageId: string, selectionStageId: string): FormulaScheduleOutputOwner | null {
  const row = db.prepare(`SELECT planId,selectionStageId,sourceStageId,requestId FROM live_mixcut_formula_output_lineage
    WHERE outputVersionId=? AND sourceKind='schedule'`).get(outputVersionId) as
      { planId: string; selectionStageId: string; sourceStageId: string; requestId: string } | undefined;
  if (!row || row.sourceStageId !== scheduleStageId || row.selectionStageId !== selectionStageId) return null;
  return { planId: row.planId, selectionStageId: row.selectionStageId, requestId: row.requestId };
}

/** 排时间结果的画面和声音来自哪里：只认这份结果里登记过的片段，重新核验原片。 */
export async function resolveFormulaScheduleMedia(db: Database.Database, projectId: string, batchId: string, planId: string,
  selectionStageId: string, scheduleStageId: string, outputVersionId: string, kind: string, mediaId: string, signal: AbortSignal,
  preferProxy = false) {
  signal.throwIfAborted();
  const owner = readFormulaScheduleOutputOwner(db, outputVersionId, scheduleStageId, selectionStageId);
  if (!owner || owner.planId !== planId) throw new BatchDomainError('not_found', '排片预览不存在，请刷新');
  const result = readFormulaScheduleStageResult(db, scheduleStageId);
  if (!result || result.status !== 'planned') throw new BatchDomainError('not_found', '排片预览尚未就绪');
  if (!db.prepare('SELECT 1 FROM live_mixcut_formula_generation_requests WHERE id=? AND projectId=? AND batchId=?')
    .get(owner.requestId, projectId, batchId)) throw new BatchDomainError('not_found', '这次公式生成请求不存在');
  const verify = async (assetId: string, contentFingerprint: string, needAudio: boolean) => {
    const row = db.prepare(`SELECT json_extract(m.value, '$.sources') AS sourcesJson
      FROM live_mixcut_formula_generation_requests r, json_each(r.inputJson, '$.mediaSources') m
      WHERE r.id=? AND r.projectId=? AND r.batchId=? AND json_extract(m.value, '$.assetId')=? LIMIT 1`)
      .get(owner.requestId, projectId, batchId, assetId) as { sourcesJson: string } | undefined;
    const sources: FormulaCandidateSource[] = row ? JSON.parse(row.sourcesJson) : [];
    const verified = await verifyFormulaCandidate(db, projectId, assetId, contentFingerprint, sources, signal, { fast: true });
    if (!verified || (needAudio && !verified.media.hasAudio)) throw new BatchDomainError('conflict', '原片已变化，请重新核验');
    return verified;
  };
  if (kind === 'video') {
    const clip = result.timeline.clips.find(item => item.id === mediaId);
    if (!clip) throw new BatchDomainError('not_found', '这段画面不属于当前排片');
    if (preferProxy) {
      const proxy = readFrozenAssetPreviewProxy(db, projectId, clip.assetId, clip.contentFingerprint);
      if (proxy) return proxy;
    }
    const verified = await verify(clip.assetId, clip.contentFingerprint, false);
    const absolutePath = resolveSourceFilePath(verified.location);
    signal.throwIfAborted();
    return { absolutePath, identity: verified.fileIdentity, mimeType: projectAssetMimeType(absolutePath) };
  }
  const sound = result.timeline.sounds.find(item => item.id === mediaId);
  if (!sound) throw new BatchDomainError('not_found', '这段声音不属于当前排片');
  if (sound.kind === 'narration') {
    const narration = result.narrationStageId ? readFormulaVoiceNarrationResultOfStage(db, result.narrationStageId) : null;
    const item = narrationSourceForSound(narration, sound);
    if (!item || item.audio.fingerprint !== sound.contentFingerprint) throw new BatchDomainError('conflict', '配音不属于这份成片');
    const absolutePath = assertFormulaNarrationAudio(projectId, item.text, item.audio);
    return { absolutePath, identity: projectAssetFileIdentity(fs.statSync(absolutePath)), mimeType: 'audio/wav' };
  }
  if (!sound.assetId) throw new BatchDomainError('conflict', '这段原声缺少关联画面');
  const verified = await verify(sound.assetId, sound.contentFingerprint, true);
  return previewSourceAudio(projectId, verified, signal);
}
