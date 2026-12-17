/**
 * 新规矩（formula-generation/2）的生产链：选片 → 识别原声 → AI 判断 → 定声音 → 配音 → 排时间。
 *
 * 配音齐了就交给 schedule-store 排时间；旧批次的时间轴和声音编排一行不碰。
 * 每一步只有两种结果：做好了，或者失败（带原因、能重试）。缺号、文案没写口播台词
 * 都不停下等人；只有识别、AI、配音接口真的报错才让这条成片失败。
 *
 * 阶段表都挂在本条成片的选片阶段下，和旧批次的旧表互不相干。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { createBatchTask } from '../tasks.ts';
import type { FormulaGenerationOutput, FormulaGenerationRequest } from './generation.ts';
import type { FormulaSelection } from './selection.ts';
import { isVoiceOver } from '../scheduling/text.ts';
import { voiceUsableRange } from '../scheduling/arrange-time.ts';
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';
import type { SchedulingFile, SchedulingJudgment, SchedulingLineTake, SchedulingScript, SchedulingSlotMaterial,
  SchedulingSpeech, VoicePlan } from '../scheduling/types.ts';
import { withCleanedSourceSpeech, type FormulaSourceSpeech } from './source-speech.ts';
import type { FormulaJudgmentInput } from './judgment.ts';
import type { FormulaTtsService } from './narration.ts';
import type { FormulaExternalNarration } from './external-narration.ts';
import { formulaNarrationReuseKey } from './narration.ts';
import {
  isUnifiedNarrationVersion, UNIFIED_NARRATION_FALLBACK_VERSION,
  type UnifiedNarrationAlignment, type UnifiedNarrationVersion,
} from './unified-narration-align.ts';
import { isFormulaRulesV2 } from './rules-version.ts';
import { formulaLineMissingText, selectionHasOnlyShotGaps } from './shot-gaps.ts';
import { queueFormulaSchedule } from './schedule-store.ts';
import { speechContent } from '../../media-core/adapters/alignment.ts';
import { verifyFormulaCandidateCached, recheckFormulaCandidateCached } from './candidate-cache.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';
import { formulaGenerationMaterialSnapshot, formulaGenerationMaterialForAsset,
  isVoiceOverForGeneration, materialKindForGeneration, manualRangeForGeneration,
  plannedLineForGeneration, formulaGenerationBoundaryForBinding,
  formulaGenerationSourceForAsset,
  isVersionedFormulaMaterialSnapshot } from './generation-materials.ts';
import type { FormulaFrozenBoundary } from './generation-boundaries.ts';
import type { FormulaMaterialViewItem, FormulaMaterialViewSource } from './material-view.ts';
import { readFormulaLineMatch } from './line-match-store.ts';
import type { FormulaLineMatchDocument } from './line-matching.ts';
import { isViralPlatformUsable, type ViralPlatform } from '../viral/platforms.ts';
import { effectiveFormulaPlatform } from './settings.ts';

export interface FormulaJudgmentStageInput { formatVersion: 1; judgment: FormulaJudgmentInput }
export interface FormulaJudgmentStageResult {
  status: 'ready'; algorithmVersion: 'formula-judgment-stage/1'; executionReady: false;
  judgment: SchedulingJudgment;
  provider: { id: string; name: string; model: string };
  cached: boolean;
}
export interface FormulaVoiceStageInput {
  formatVersion: 1;
  script: SchedulingScript;
  voiceMode: 'mixed' | 'narration';
  materials: SchedulingSlotMaterial[];
  judgment: SchedulingJudgment;
  /** 审片时恢复的文案行：这些行按普通文案配音，不再由相近口播顶掉。 */
  restoredLines?: number[];
  /**
   * 逐句配镜的取段与合格候选（工单 06）：排时间按这里的时段取主镜头，
   * 补镜也只从这里取。旧阶段结果没有这个字段，按旧规矩从素材池补镜。
   */
  lineTakes?: SchedulingLineTake[];
  /** 06：统一配音显式选择整稿合成试验版本；旧阶段输入没有此字段。 */
  unifiedNarrationVersion?: UnifiedNarrationVersion;
  /** 06：显式回退逐行配音的版本与原因；只影响这一修订及之后，不静默混用声源。 */
  unifiedNarrationFallback?: FormulaUnifiedNarrationFallback;
}
export interface FormulaUnifiedNarrationFallback {
  version: 'per-line/1';
  from: 'single-take/1';
  reason: string;
  failedStageId?: string;
}
export interface FormulaVoiceStageResult {
  status: 'ready'; algorithmVersion: 'formula-voice/1'; executionReady: false;
  mode: 'mixed' | 'narration';
  plan: VoicePlan;
  narrationLines: number[];
  missingCodes: string[];
  narrationMode?: 'per-line/1' | 'single-take/1';
  unifiedNarrationFallback?: FormulaUnifiedNarrationFallback;
}
export interface FormulaVoiceNarrationItem { id: string; lineIndex: number; text: string }
export interface FormulaVoiceNarrationStageInput {
  formatVersion: 1; service: FormulaTtsService | null; items: FormulaVoiceNarrationItem[]; reuseKeys: string[];
  externalNarration?: FormulaExternalNarration;
  unifiedNarrationVersion?: UnifiedNarrationVersion;
  unifiedNarrationFallback?: FormulaUnifiedNarrationFallback;
}
export interface FormulaVoiceNarrationUnifiedResult {
  version: 'single-take/1';
  alignmentVersion: UnifiedNarrationAlignment['alignmentVersion'];
  pausePolicy: UnifiedNarrationAlignment['pausePolicy'];
  text: string;
  audio: import('./narration.ts').FormulaNarrationAudio;
  lines: UnifiedNarrationAlignment['lines'];
  words: UnifiedNarrationAlignment['words'];
}
export interface FormulaVoiceNarrationStageResult {
  status: 'ready'; algorithmVersion: 'formula-narration-stage/2'; executionReady: false;
  items: Array<FormulaVoiceNarrationItem & { audio: import('./narration.ts').FormulaNarrationAudio }>;
  narrationMode?: 'per-line/1' | 'single-take/1';
  unifiedNarration?: FormulaVoiceNarrationUnifiedResult;
  unifiedNarrationFallback?: FormulaUnifiedNarrationFallback;
}
export interface FormulaJudgmentStage {
  id: string; selectionStageId: string; revision: number; input: FormulaJudgmentStageInput;
}
export interface FormulaVoiceStage {
  id: string; selectionStageId: string; judgmentStageId: string; revision: number; input: FormulaVoiceStageInput;
}
export interface FormulaVoiceNarrationStage {
  id: string; voiceStageId: string; input: FormulaVoiceNarrationStageInput;
}

/** 文案按行；只去掉空行，不改变文字本身。 */
export function formulaScriptLines(bodyText: string): string[] {
  return bodyText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function selectionResult(db: Database.Database, selectStageId: string): FormulaSelection | null {
  const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?')
    .get(selectStageId) as { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaSelection : null;
}

interface SpeechEntry { stageId: string; result: FormulaSourceSpeech }
/** 本条成片各段原声的最新识别结果；没有对应选片阶段的旧记录不混进来。 */
export function readFormulaV2Speech(db: Database.Database, selectStageId: string): Map<string, SpeechEntry> {
  const rows = db.prepare(`SELECT s.id,s.assetId,x.resultJson FROM live_mixcut_formula_speech_stages s
    JOIN live_mixcut_stage_results x ON x.stageId=s.id
    WHERE s.selectionStageId=? ORDER BY s.assetId,s.revision`).all(selectStageId) as
    Array<{ id: string; assetId: string; resultJson: string }>;
  const latest = new Map<string, SpeechEntry>();
  for (const row of rows) latest.set(row.assetId, { stageId: row.id, result: JSON.parse(row.resultJson) as FormulaSourceSpeech });
  return latest;
}

function plannedLineOf(request: FormulaGenerationRequest, assetId: string): string | null {
  return plannedLineForGeneration(request, assetId);
}

/** 取清洗后的原声；旧结果在这里补洗，不再调用识别服务。 */
export function cleanedFormulaSpeech(request: FormulaGenerationRequest, assetId: string, result: FormulaSourceSpeech): FormulaSourceSpeech {
  return withCleanedSourceSpeech(result, plannedLineOf(request, assetId));
}

export function readFormulaJudgmentStage(db: Database.Database, stageId: string): FormulaJudgmentStage {
  const row = db.prepare('SELECT * FROM live_mixcut_formula_judgment_stages WHERE id=?').get(stageId) as
    { id: string; selectionStageId: string; revision: number; inputJson: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', 'AI 判断阶段不存在');
  return { ...row, input: JSON.parse(row.inputJson) as FormulaJudgmentStageInput };
}

export function readFormulaVoiceStage(db: Database.Database, stageId: string): FormulaVoiceStage {
  const row = db.prepare('SELECT * FROM live_mixcut_formula_voice_stages WHERE id=?').get(stageId) as
    { id: string; selectionStageId: string; judgmentStageId: string; revision: number; inputJson: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '定声音阶段不存在');
  return { ...row, input: JSON.parse(row.inputJson) as FormulaVoiceStageInput };
}

export function readFormulaVoiceNarrationInput(db: Database.Database, stageId: string): FormulaVoiceNarrationStageInput {
  const row = db.prepare('SELECT inputJson FROM live_mixcut_formula_voice_narration_stages WHERE id=?').get(stageId) as
    { inputJson: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '配音阶段不存在');
  const input = JSON.parse(row.inputJson) as FormulaVoiceNarrationStageInput;
  if (input.formatVersion !== 1) throw new BatchDomainError('conflict', '不支持这次配音的输入版本');
  if (input.unifiedNarrationVersion !== undefined && !isUnifiedNarrationVersion(input.unifiedNarrationVersion)) {
    throw new BatchDomainError('conflict', '不支持这次整稿配音的输入版本');
  }
  if (input.unifiedNarrationFallback !== undefined) {
    const fallback = input.unifiedNarrationFallback;
    if (!fallback || fallback.version !== UNIFIED_NARRATION_FALLBACK_VERSION || fallback.from !== 'single-take/1'
      || typeof fallback.reason !== 'string' || !fallback.reason.trim() || fallback.reason.length > 500) {
      throw new BatchDomainError('conflict', '逐行配音回退记录无效');
    }
  }
  if (input.unifiedNarrationVersion && input.externalNarration) {
    throw new BatchDomainError('conflict', '外部整篇配音不能与内部整稿配音同时启用');
  }
  return input;
}

export function readFormulaJudgmentResult(db: Database.Database, selectStageId: string): FormulaJudgmentStageResult | null {
  const row = db.prepare(`SELECT x.resultJson FROM live_mixcut_formula_judgment_stages j
    JOIN live_mixcut_stage_results x ON x.stageId=j.id
    WHERE j.selectionStageId=? ORDER BY j.revision DESC LIMIT 1`).get(selectStageId) as { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaJudgmentStageResult : null;
}

/** 某一次定声音的结果；阶段还没有结果时是 null。 */
export function readFormulaVoiceResultOfStage(db: Database.Database, stageId: string): FormulaVoiceStageResult | null {
  const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stageId) as
    { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaVoiceStageResult : null;
}

/** 最新一次定声音的结果；新修订还在算时按「还没有结果」处理，不能拿旧结果往下走。 */
export function readFormulaVoiceResult(db: Database.Database, selectStageId: string): FormulaVoiceStageResult | null {
  return readFormulaVoiceResultOfStage(db, voiceStageId(db, selectStageId) ?? '');
}

/** 某一次配音的结果；阶段还没有结果时是 null。 */
export function readFormulaVoiceNarrationResultOfStage(db: Database.Database, stageId: string): FormulaVoiceNarrationStageResult | null {
  const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stageId) as
    { resultJson: string } | undefined;
  return row ? JSON.parse(row.resultJson) as FormulaVoiceNarrationStageResult : null;
}

/** 最新一次定声音对应的配音结果；那一版还没出配音就算没有。 */
export function readFormulaVoiceNarrationResult(db: Database.Database, selectStageId: string): FormulaVoiceNarrationStageResult | null {
  const voiceStageIdValue = voiceStageId(db, selectStageId);
  if (!voiceStageIdValue) return null;
  const row = db.prepare('SELECT id FROM live_mixcut_formula_voice_narration_stages WHERE voiceStageId=?').get(voiceStageIdValue) as
    { id: string } | undefined;
  return row ? readFormulaVoiceNarrationResultOfStage(db, row.id) : null;
}

function judgmentStageId(db: Database.Database, selectStageId: string): string | null {
  const row = db.prepare('SELECT id FROM live_mixcut_formula_judgment_stages WHERE selectionStageId=? ORDER BY revision DESC LIMIT 1')
    .get(selectStageId) as { id: string } | undefined;
  return row?.id ?? null;
}

function voiceStageId(db: Database.Database, selectStageId: string): string | null {
  const row = db.prepare('SELECT id FROM live_mixcut_formula_voice_stages WHERE selectionStageId=? ORDER BY revision DESC LIMIT 1')
    .get(selectStageId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** 配音复用的身份，和其它阶段一样由文字和声音共同决定。 */
function narrationReuseKeys(items: FormulaVoiceNarrationItem[], service: FormulaTtsService | null): string[] {
  return [...new Set(items.map(item => formulaNarrationReuseKey(item.text, service)))].sort();
}

function voiceMode(request: FormulaGenerationRequest): 'mixed' | 'narration' {
  const mode = request.input.settings.settings.production.audio.mode;
  if (mode === 'mixed' || mode === 'narration') return mode;
  throw new BatchDomainError('invalid_input', '新规矩不支持「只用原声」，请选择「原声＋配音」或「统一配音」');
}

/**
 * 从一段素材的多份来源里挑一份真正还能用的来源。
 *
 * 以前平台为空时会回落到 `item.sources[0]`：脚本没写平台或写「全平台」时，
 * 已经标成废片的来源又会被拿来当画面。这里统一按「可用、没被排除、有编号」挑，
 * 挑不到就返回 null，由调用方按缺镜处理，绝不回退到被排除的来源。
 */
function usableMaterialSource(item: FormulaMaterialViewItem, platform: ViralPlatform | null): FormulaMaterialViewSource | null {
  const candidates = item.sources.filter(source => source.available && !source.excluded && source.logicalCode);
  if (!platform) return candidates[0] ?? null;
  return candidates.find(source => isViralPlatformUsable(source.platforms, platform)) ?? null;
}

/** AI 判断的素材：全部可用、适合这条脚本平台的资料，描述来自冻结的统一资料。 */
function judgmentMaterials(request: FormulaGenerationRequest,
  platform: ViralPlatform | null = null): FormulaJudgmentInput['materials'] {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (snapshot) {
    return snapshot.view.items
      .filter(item => item.available && !item.voiceOver && !item.disabled)
      .sort((left, right) => left.assetId.localeCompare(right.assetId))
      .flatMap(item => {
        // 同一素材的多份来源可能有不同平台限制；判断池必须按脚本平台选中
        // 一份真正可用的来源，不能用素材卡片的平台并集放宽限制。
        const source = usableMaterialSource(item, platform);
        if (!source?.logicalCode) return [];
        return [{ logicalCode: source.logicalCode, assetId: item.assetId, fileName: source.sourceName,
          description: item.analysis?.description ?? item.description ?? null }];
      });
  }
  const notes = new Map(request.input.materialNotes.map(note => [note.bindingId, note]));
  const seen = new Set<string>();
  const result: FormulaJudgmentInput['materials'] = [];
  for (const binding of [...request.input.materialIndex.bindings].sort((left, right) => left.assetId.localeCompare(right.assetId))) {
    if (!binding.logicalCode || !binding.available || binding.excludedReason || isVoiceOver(binding.logicalCode)) continue;
    if (seen.has(binding.assetId)) continue;
    seen.add(binding.assetId);
    result.push({ logicalCode: binding.logicalCode, assetId: binding.assetId, fileName: binding.sourceName,
      description: notes.get(binding.id)?.analysis?.description ?? null });
  }
  return result;
}

/** 口播素材：本条公式里有文件、原声也识别出实际台词的。 */
function judgmentVoiceOvers(request: FormulaGenerationRequest, selection: FormulaSelection,
  speech: Map<string, SpeechEntry>): FormulaJudgmentInput['voiceOvers'] {
  const result: FormulaJudgmentInput['voiceOvers'] = [];
  const seen = new Set<string>();
  for (const slot of selection.slots) {
    if (!isVoiceOverForGeneration(request, slot.logicalCode, slot.candidate?.assetId)
      || !slot.candidate || seen.has(slot.logicalCode)) continue;
    const entry = speech.get(slot.candidate.assetId);
    if (!entry) continue;
    const cleaned = cleanedFormulaSpeech(request, slot.candidate.assetId, entry.result);
    if (cleaned.status !== 'transcribed' || !cleaned.cleaned || !speechContent(cleaned.cleaned.text)) continue;
    seen.add(slot.logicalCode);
    result.push({ logicalCode: slot.logicalCode, plannedLine: plannedLineOf(request, slot.candidate.assetId),
      speechText: cleaned.cleaned.text });
  }
  return result;
}

function assetDurations(db: Database.Database, projectId: string): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of db.prepare('SELECT id,mediaJson FROM live_mixcut_assets WHERE projectId=?').all(projectId) as
    Array<{ id: string; mediaJson: string }>) {
    try {
      const media = JSON.parse(row.mediaJson) as { durationUs?: number; durationSec?: number };
      const durationUs = Number.isSafeInteger(media.durationUs) && (media.durationUs as number) > 0 ? media.durationUs as number
        : typeof media.durationSec === 'number' ? Math.round(media.durationSec * 1_000_000) : 0;
      if (durationUs > 0) result.set(row.id, durationUs);
    } catch { /* 损坏的媒体信息按没有处理 */ }
  }
  return result;
}

function speechOf(cleaned: FormulaSourceSpeech): SchedulingSpeech | null {
  if (cleaned.status !== 'transcribed' || !cleaned.cleaned || !cleaned.cleaned.words.length) return null;
  if (!speechContent(cleaned.cleaned.text)) return null;
  return { text: cleaned.cleaned.text, words: cleaned.cleaned.words, startUs: cleaned.cleaned.startUs,
    endUs: cleaned.cleaned.endUs, headCutEndUs: cleaned.cleaned.headCutEndUs, tailCutStartUs: cleaned.cleaned.tailCutStartUs };
}

const natural = (left: string, right: string): number => left.localeCompare(right, 'en', { numeric: true });

function schedulingFile(binding: { assetId: string; contentFingerprint: string; sourceName: string },
  logicalCode: string, durationUs: number, usableInUs: number, usableOutUs: number, speech: SchedulingSpeech | null,
  action: { startUs: number; doneUs: number | null; endUs: number; seen: boolean } | null = null,
  actionEvidence?: SchedulingFile['actionEvidence']): SchedulingFile | null {
  const inUs = Math.max(0, Math.min(usableInUs, durationUs));
  const outUs = Math.min(usableOutUs, durationUs);
  if (speech) {
    const range = voiceUsableRange({ assetId: binding.assetId, contentFingerprint: binding.contentFingerprint,
      fileName: binding.sourceName, durationUs, usableInUs: inUs, usableOutUs: outUs, speech });
    const boundedInUs = Math.max(inUs, range.inUs);
    const boundedOutUs = Math.min(outUs, range.outUs);
    if (boundedOutUs <= boundedInUs) return null;
    return { assetId: binding.assetId, contentFingerprint: binding.contentFingerprint, fileName: binding.sourceName,
      logicalCode, durationUs, usableInUs: boundedInUs, usableOutUs: boundedOutUs, speech };
  }
  if (outUs <= inUs) return null;
  return { assetId: binding.assetId, contentFingerprint: binding.contentFingerprint, fileName: binding.sourceName,
    logicalCode, durationUs, usableInUs: inUs, usableOutUs: outUs, speech: null,
    action: action ? { startUs: action.startUs, doneUs: action.doneUs, endUs: action.endUs, seen: action.seen } : null,
    ...(actionEvidence ? { actionEvidence } : {}) };
}

/**
 * 定声音的素材清单：按公式槽位保留选中的文件（同一编号可以选中不同原片或绑定），
 * 其余可用素材作为补镜和替代池；没有分析画面的非口播文件不参与。
 */
export function buildFormulaSchedulingMaterials(db: Database.Database, projectId: string, request: FormulaGenerationRequest,
  selection: FormulaSelection, speech: Map<string, SpeechEntry>,
  platform: ViralPlatform | null = null, match?: FormulaLineMatchDocument | null): SchedulingSlotMaterial[] {
  const durations = assetDurations(db, projectId);
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (snapshot) {
    const formulaSet = new Set(selection.slots.map(slot => slot.logicalCode));
    const matches = new Map(match?.lines.map(line => [line.lineIndex, line]));
    const materials: SchedulingSlotMaterial[] = [];

    const sourceForItem = (item: NonNullable<ReturnType<typeof formulaGenerationMaterialForAsset>>,
      logicalCode: string, bindingId?: string | null) => {
      const matching = item.sources.filter(source => source.logicalCode === logicalCode
        && (!bindingId || source.bindingId === bindingId));
      const available = matching.filter(source => source.available && !source.excluded);
      // 平台限制属于来源绑定：选了某份来源，就不能拿同素材另一份来源的
      // 平台标注替它过关。没有可用来源时留空，让这个编号走缺镜，
      // 不能拿已标为废片的来源补上。
      if (platform) return available.find(source => isViralPlatformUsable(source.platforms, platform)) ?? null;
      return available[0] ?? null;
    };
    const frozenBoundaryOf = (item: NonNullable<ReturnType<typeof formulaGenerationMaterialForAsset>>,
      bindingId: string | null | undefined): FormulaFrozenBoundary | null => {
      const frozen = formulaGenerationBoundaryForBinding(request, bindingId);
      if (frozen && request.input.editorialRulesVersion && (frozen.bindingId !== bindingId
        || frozen.assetId !== item.assetId || frozen.contentFingerprint !== item.contentFingerprint
        || !item.sources.some(source => source.bindingId === bindingId && source.logicalCode === frozen.logicalCode))) return null;
      return frozen;
    };
    const usableOf = (item: NonNullable<ReturnType<typeof formulaGenerationMaterialForAsset>>,
      bindingId: string | null | undefined, durationUs: number) => {
      if (isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) {
        const frozen = frozenBoundaryOf(item, bindingId);
        if (!frozen || frozen.status !== 'complete' || !frozen.renderRangeUs || !(frozen.durationUs > 0)) return null;
        return {
          inUs: frozen.renderRangeUs.startUs, outUs: frozen.renderRangeUs.endUs,
          hardRange: { inUs: frozen.renderRangeUs.startUs, outUs: frozen.renderRangeUs.endUs },
          durationUs: frozen.durationUs, frozen,
        };
      }
      const manual = manualRangeForGeneration(request, item.assetId, item.contentFingerprint);
      const boundary = item.automaticBoundary ?? item.analysis?.boundary;
      if (boundary?.policy) {
        // 只向有效片段内取整，防止排时间的最近帧取整把开拍口令带回成片。
        const inUs = manual?.inUs ?? boundary.startUs ?? 0;
        const outUs = manual?.outUs ?? boundary.endUs ?? 0;
        return { inUs: Math.ceil(inUs * FINAL_EDIT_FPS / 1_000_000) * 1_000_000 / FINAL_EDIT_FPS,
          outUs: Math.floor(Math.min(outUs, durationUs) * FINAL_EDIT_FPS / 1_000_000) * 1_000_000 / FINAL_EDIT_FPS,
          hardRange: null, durationUs, frozen: null };
      }
      // 口播作为纯画面时，素材视图的有效区间为 null，回退到视觉边界；没有边界才按原片长度兼容。
      const inUs = manual?.inUs ?? item.usableInUs ?? item.analysis?.usableInUs ?? 0;
      const outUs = manual?.outUs ?? item.usableOutUs ?? item.analysis?.usableOutUs ?? durationUs;
      return { inUs: Math.max(0, Math.min(inUs, durationUs)), outUs: Math.min(outUs, durationUs),
        hardRange: null, durationUs, frozen: null };
    };

    for (const [slotIndex, slot] of selection.slots.entries()) {
      const { logicalCode, assetId: selectedAssetId } = slot;
      const line = matches.get(slot.clipId);
      const item = (selectedAssetId ? snapshot.view.items.find(candidate => candidate.assetId === selectedAssetId) : null)
        ?? snapshot.view.items.find(candidate => candidate.codes.some(code => code.logicalCode === logicalCode)
          || candidate.sources.some(source => source.logicalCode === logicalCode)) ?? null;
      const source = item ? sourceForItem(item, logicalCode, line?.bindingId) : null;
      if (!item || !source || !selectedAssetId) {
        materials.push({ slotIndex, logicalCode, kind: materialKindForGeneration(request, logicalCode),
          files: [], isVo: isVoiceOverForGeneration(request, logicalCode),
          voLine: plannedLineOf(request, selectedAssetId ?? ''), wide: item?.wide ?? false,
          wideExperience: item?.wideExperience ?? false,
          // 没选中来源时不回填素材级并集，避免另一份来源的平台替这份缺片放宽限制。
          // 旧快照可能没有用途字段；没有就按无用途处理，不能回读今天的资料。
          platforms: platform ? [] : item?.platforms ?? [], folders: [...(item?.folders ?? [])] });
        continue;
      }
      const entry = speech.get(selectedAssetId);
      const cleaned = entry ? cleanedFormulaSpeech(request, selectedAssetId, entry.result) : null;
      const spoken = cleaned ? speechOf(cleaned) : null;
      const frozenCandidate = isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
        ? frozenBoundaryOf(item, source.bindingId) : null;
      const durationUs = isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
        ? frozenCandidate?.durationUs ?? 0
        : spoken && cleaned?.status === 'transcribed' ? cleaned.mediaDurationUs
          : item.range?.mediaDurationUs ?? item.analysis?.durationUs ?? durations.get(selectedAssetId) ?? 0;
      const isVo = item.voiceOver;
      // 新规则：口播和画面遵守同一硬边界；缺 policy 的历史快照保留当时的原声取段方式。
      const manual = isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
        ? null : isVo ? manualRangeForGeneration(request, item.assetId, item.contentFingerprint) : null;
      const currentBoundary = item.automaticBoundary ?? item.analysis?.boundary;
      const usable = isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
        ? usableOf(item, source.bindingId, durationUs)
        : isVo && spoken && !currentBoundary?.policy
          ? { inUs: manual?.inUs ?? 0, outUs: manual?.outUs ?? durationUs, hardRange: null, durationUs, frozen: null }
          : usableOf(item, source.bindingId, durationUs);
      let file: SchedulingFile | null = null;
      if (usable && durationUs > 0 && usable.outUs > usable.inUs) {
        file = isVo && spoken
          ? schedulingFile({ assetId: selectedAssetId, contentFingerprint: item.contentFingerprint,
            sourceName: source.sourceName }, logicalCode, durationUs, usable.inUs, usable.outUs, spoken)
          : schedulingFile({ assetId: selectedAssetId, contentFingerprint: item.contentFingerprint,
            sourceName: source.sourceName }, logicalCode, durationUs, usable.inUs, usable.outUs, null,
            item.analysis?.action ?? null, item.analysis?.actionEvidence ?? null);
      }
      if (file) file.bindingId = source.bindingId;
      if (file && usable?.hardRange) file.hardRange = usable.hardRange;
      else if (file && currentBoundary?.policy) file.hardRange = { inUs: usable!.inUs, outUs: usable!.outUs };
      materials.push({ slotIndex, logicalCode, kind: materialKindForGeneration(request, logicalCode, selectedAssetId),
        files: file ? [file] : [], isVo, voLine: item.plannedLine, wide: item.wide,
        wideExperience: item.wideExperience, platforms: [...source.platforms], folders: [...(item.folders ?? [])] });
    }

    for (const item of [...snapshot.view.items].sort((left, right) => left.assetId.localeCompare(right.assetId))) {
      if (!item.available || item.voiceOver || item.disabled) continue;
      if (item.codes.some(code => formulaSet.has(code.logicalCode))) continue;
      // 补镜和替代都从这个池子里挑，同样不能取废片。
      const source = usableMaterialSource(item, platform);
      if (!source?.logicalCode) continue;
      const durationUs = isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
        ? frozenBoundaryOf(item, source.bindingId)?.durationUs ?? 0
        : item.range?.mediaDurationUs ?? item.analysis?.durationUs ?? durations.get(item.assetId) ?? 0;
      const usable = usableOf(item, source.bindingId, durationUs);
      if (!usable || durationUs <= 0 || usable.outUs <= usable.inUs
        || (!isVersionedFormulaMaterialSnapshot(snapshot.structureVersion) && !item.analysis)) continue;
      const file = schedulingFile({ assetId: item.assetId, contentFingerprint: item.contentFingerprint,
        sourceName: source.sourceName }, source.logicalCode, durationUs, usable.inUs, usable.outUs, null,
        item.analysis?.action ?? null, item.analysis?.actionEvidence ?? null);
      if (!file) continue;
      file.bindingId = source.bindingId;
      if (usable.hardRange) {
        file.hardRange = usable.hardRange;
      } else if ((item.automaticBoundary ?? item.analysis?.boundary)?.policy) {
        file.hardRange = { inUs: usable.inUs, outUs: usable.outUs };
      }
      materials.push({ logicalCode: source.logicalCode,
        kind: materialKindForGeneration(request, source.logicalCode, item.assetId), files: [file],
        isVo: false, voLine: null, wide: item.wide, wideExperience: item.wideExperience,
        platforms: [...source.platforms], folders: [...(item.folders ?? [])] });
    }
    return materials;
  }
  const notes = new Map(request.input.materialNotes.map(note => [note.bindingId, note]));
  const formulaSet = new Set(selection.slots.map(slot => slot.logicalCode));
  const bindings = request.input.materialIndex.bindings.filter(binding =>
    binding.logicalCode && binding.available && !binding.excludedReason);
  const byCode = new Map<string, typeof bindings>();
  for (const binding of bindings) byCode.set(binding.logicalCode!, [...(byCode.get(binding.logicalCode!) ?? []), binding]);
  const materials: SchedulingSlotMaterial[] = [];
  for (const [slotIndex, slot] of selection.slots.entries()) {
    const { logicalCode } = slot;
    const isVo = isVoiceOver(logicalCode);
    const first = bindings.find(binding => binding.logicalCode === logicalCode);
    const files: SchedulingFile[] = [];
    for (const binding of [...(byCode.get(logicalCode) ?? [])].sort((left, right) => left.assetId.localeCompare(right.assetId))) {
      if (slot.candidate?.assetId !== binding.assetId) continue;
      const analysis = notes.get(binding.id)?.analysis ?? null;
      const entry = speech.get(binding.assetId);
      const cleaned = entry ? cleanedFormulaSpeech(request, binding.assetId, entry.result) : null;
      const spoken = cleaned ? speechOf(cleaned) : null;
      const durationUs = spoken && cleaned?.status === 'transcribed' ? cleaned.mediaDurationUs
        : analysis?.durationUs ?? durations.get(binding.assetId) ?? 0;
      if (durationUs <= 0) continue;
      // 口播有实际原声时只认原声；口播当纯画面时才使用视觉边界。
      const file = isVo
        ? spoken ? schedulingFile(binding, logicalCode, durationUs, 0, durationUs, spoken)
          : analysis ? schedulingFile(binding, logicalCode, durationUs, analysis.usableInUs, analysis.usableOutUs, null,
            analysis.action ?? null) : null
        : spoken ? schedulingFile(binding, logicalCode, durationUs, 0, durationUs, spoken)
          : analysis ? schedulingFile(binding, logicalCode, durationUs, analysis.usableInUs, analysis.usableOutUs, null,
            analysis.action ?? null)
            : null;
      if (file) files.push(file);
    }
    materials.push({ slotIndex, logicalCode, kind: first?.detectedCode?.replace(/\d+$/, '') ?? logicalCode.replace(/\d+$/, ''),
      files, isVo, voLine: first?.voLine ?? null, wide: first?.wide ?? false, wideExperience: first?.wideExperience ?? false,
      platforms: [] });
  }
  // 补镜和替代从全量素材里挑：不重复公式编号，只留能用的文件。
  for (const [logicalCode, list] of [...byCode.entries()].sort(([left], [right]) => natural(left, right))) {
    if (formulaSet.has(logicalCode) || isVoiceOver(logicalCode)) continue;
    const files: SchedulingFile[] = [];
    for (const binding of [...list].sort((left, right) => left.assetId.localeCompare(right.assetId))) {
      const analysis = notes.get(binding.id)?.analysis ?? null;
      const durationUs = analysis?.durationUs ?? durations.get(binding.assetId) ?? 0;
      if (!analysis || durationUs <= 0) continue;
      const file = schedulingFile(binding, logicalCode, durationUs, analysis.usableInUs, analysis.usableOutUs, null,
        analysis.action ?? null);
      if (file) files.push(file);
    }
    if (!files.length) continue;
    const first = list[0];
    materials.push({ logicalCode, kind: first.detectedCode?.replace(/\d+$/, '') ?? logicalCode.replace(/\d+$/, ''),
      files, isVo: false, voLine: null, wide: first.wide, wideExperience: first.wideExperience, platforms: [] });
  }
  return materials;
}

/**
 * 这句缺少的画面（缺口说明用）：沿用逐句匹配的 missing；这一句配上了但排时间取不到时，
 * 仍要能说清它需要看清什么。文案与选片、进度明细共用。
 */
function lineMissingText(need: { subject: string | null; detail: string | null; action: string | null },
  missing: string | null): string | null {
  return formulaLineMissingText(need, { missing });
}

/**
 * 从冻结快照补一份候选文件：同一编号的其他文件没有进 `materials`（公式只带选中那份），
 * 但它们仍是这一句的合格候选，补镜要用。取段按冻结的有效片段和动作打点重建。
 */
function frozenCandidateFile(request: FormulaGenerationRequest, assetId: string, code: string,
  platform: ViralPlatform | null, bindingId?: string): SchedulingFile | null {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) return null;
  const item = snapshot.view.items.find(candidateItem => candidateItem.assetId === assetId);
  if (!item || item.disabled || !item.available) return null;
  const source = item.sources.find(candidateSource => candidateSource.logicalCode === code
    && (!bindingId || candidateSource.bindingId === bindingId)
    && candidateSource.available && !candidateSource.excluded
    && (!platform || isViralPlatformUsable(candidateSource.platforms, platform)));
  if (!source) return null;
  const boundary = item.automaticBoundary ?? item.analysis?.boundary;
  let durationUs = item.range?.mediaDurationUs ?? item.analysis?.durationUs ?? 0;
  let usableInUs = item.usableInUs ?? item.analysis?.usableInUs ?? 0;
  let usableOutUs = item.usableOutUs ?? item.analysis?.usableOutUs ?? durationUs;
  let hardRange: { inUs: number; outUs: number } | null = null;
  if (isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) {
    const frozen = formulaGenerationBoundaryForBinding(request, source.bindingId);
    if (!frozen || frozen.status !== 'complete' || !frozen.renderRangeUs || !(frozen.durationUs > 0)) return null;
    if (bindingId && (frozen.bindingId !== bindingId || frozen.assetId !== assetId
      || frozen.contentFingerprint !== item.contentFingerprint || frozen.logicalCode !== code)) return null;
    durationUs = frozen.durationUs;
    usableInUs = frozen.renderRangeUs.startUs;
    usableOutUs = frozen.renderRangeUs.endUs;
    hardRange = { inUs: usableInUs, outUs: usableOutUs };
  } else if (boundary?.policy) {
    usableInUs = boundary.startUs ?? 0;
    usableOutUs = Math.min(boundary.endUs ?? durationUs, durationUs);
  }
  if (!(durationUs > 0) || usableOutUs <= usableInUs) return null;
  return {
    assetId, contentFingerprint: item.contentFingerprint, fileName: source.sourceName, logicalCode: code, bindingId: source.bindingId,
    durationUs, usableInUs, usableOutUs, speech: null,
    action: item.analysis?.action
      ? { startUs: item.analysis.action.startUs, doneUs: item.analysis.action.doneUs,
        endUs: item.analysis.action.endUs, seen: item.analysis.action.seen }
      : null,
    ...(item.analysis?.actionEvidence ? { actionEvidence: item.analysis.actionEvidence } : {}),
    ...(hardRange ? { hardRange } : {}),
  };
}

/**
 * 把逐句匹配记录整理成排时间要用的「每句取段 + 本句合格候选」。
 *
 * 主镜头时段和候选时段都来自逐句匹配；只保留核验通过的候选，
 * 核验未通过的候选不在这里复活（工单 05 的结论照用）。
 */
export function buildFormulaSchedulingLineTakes(db: Database.Database, request: FormulaGenerationRequest,
  materials: readonly SchedulingSlotMaterial[], planId: string,
  document: FormulaLineMatchDocument | null = readFormulaLineMatch(db, planId)?.document ?? null): SchedulingLineTake[] {
  if (!document) return [];
  const output = request.outputs?.find(item => item.planId === planId);
  const script = output ? request.input.scripts.find(item => item.key === output.scriptKey) : null;
  const platform = script ? effectiveFormulaPlatform(script, request.input.settings.settings.platform) : null;
  const files = materials.flatMap(material => material.files);
  return document.lines.map(line => {
    const candidates: SchedulingFile[] = [];
    const added = new Set<string>();
    for (const candidate of line.candidates) {
      if (line.source === 'manual' && line.assetId !== candidate.assetId) continue;
      if (!candidate.eligible) continue;
      if (candidate.decision !== undefined && candidate.decision !== 'eligible') continue;
      const editorialCandidate = document.structureVersion === 'formula-line-matching/2';
      if (editorialCandidate && (!candidate.candidateId || !candidate.bindingId || candidate.decision !== 'eligible'
        || candidate.policy?.candidateId !== candidate.candidateId || candidate.policy.bindingId !== candidate.bindingId)) continue;
      const candidateKey = editorialCandidate ? candidate.candidateId! : candidate.assetId;
      if (added.has(candidateKey)) continue;
      const base = files.find(file => file.assetId === candidate.assetId && (!editorialCandidate
        || (file.bindingId === candidate.bindingId && file.logicalCode === candidate.code)))
        ?? frozenCandidateFile(request, candidate.assetId, candidate.code, platform, candidate.bindingId);
      if (!base || (editorialCandidate && base.contentFingerprint !== candidate.contentFingerprint)) continue;
      added.add(candidateKey);
      const hasTake = candidate.takeInUs !== null && candidate.takeOutUs !== null
        && (candidate.takeOutUs as number) > (candidate.takeInUs as number);
      candidates.push({
        ...base,
        ...(editorialCandidate ? {
          candidateId: candidate.candidateId, bindingId: candidate.bindingId ?? base.bindingId,
          policy: candidate.policy ?? null,
        } : {}),
        matchRange: hasTake ? { inUs: candidate.takeInUs as number, outUs: candidate.takeOutUs as number } : null,
      });
    }
    return {
      lineIndex: line.lineIndex,
      manual: line.source === 'manual',
      text: line.text,
      takeInUs: line.takeInUs,
      takeOutUs: line.takeOutUs,
      missing: lineMissingText(line.need, line.missing),
      ...(line.need ? { need: {
        subject: line.need.subject ?? null, detail: line.need.detail ?? null, action: line.need.action ?? null,
        ...(line.need.kind ? { kind: line.need.kind } : {}),
        ...(typeof line.need.explicit === 'boolean' ? { explicit: line.need.explicit } : {}),
        ...(line.need.location !== undefined ? { location: line.need.location ?? null } : {}),
        ...(line.need.beforeStates ? { beforeStates: [...line.need.beforeStates] } : {}),
        ...(line.need.afterStates ? { afterStates: [...line.need.afterStates] } : {}),
      } } : {}),
      candidates,
      ...(line.candidateId || line.policy ? {
        candidateId: line.candidateId ?? null, bindingId: line.bindingId ?? null, policy: line.policy ?? null,
      } : {}),
    };
  });
}

/**
 * 从当前已有的结果往下接一步：建语音识别、AI 判断、定声音或配音阶段并排任务。
 * 幂等：阶段和任务都在就返回；重试失败任务时也从这里接。
 */
export function queueFormulaV2Plan(db: Database.Database, projectId: string, batchId: string,
  selectStage: { id: string; planId: string }, request: FormulaGenerationRequest, output: FormulaGenerationOutput): void {
  if (!isFormulaRulesV2(request.rulesVersion)) return;
  const selection = selectionResult(db, selectStage.id);
  // 有句级缺口也继续往下走：缺口句保留稳定句位和台词，其他句子照常定声音、配音、
  // 排时间，最后落成可在工作台打开的缺口草稿，不阻塞同批其他成片。
  if (!selection || !selectionHasOnlyShotGaps(selection)) return;
  const mode = voiceMode(request);
  const speech = readFormulaV2Speech(db, selectStage.id);
  if (mode === 'mixed') {
    const voiceSlots = selection.slots.filter(slot => slot.candidate
      && isVoiceOverForGeneration(request, slot.logicalCode, slot.candidate.assetId));
    for (const slot of voiceSlots) {
      const candidate = slot.candidate!;
      let stage = db.prepare('SELECT id FROM live_mixcut_formula_speech_stages WHERE selectionStageId=? AND assetId=? ORDER BY revision DESC LIMIT 1')
        .get(selectStage.id, candidate.assetId) as { id: string } | undefined;
      if (!stage) {
        const id = randomUUID();
        const bindingId = formulaGenerationSourceForAsset(request, candidate.assetId, slot.logicalCode)?.bindingId ?? null;
        db.prepare(`INSERT INTO live_mixcut_formula_speech_stages
          (id,selectionStageId,assetId,contentFingerprint,revision,inputJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
          .run(id, selectStage.id, candidate.assetId, candidate.contentFingerprint,
            JSON.stringify({ formatVersion: 1, service: request.input.speechService ?? null, bindingId }),
            new Date().toISOString());
        stage = { id };
      }
      createBatchTask(db, projectId, { batchId, workType: 'formula_stage', targetKind: 'formula_stage', targetId: stage.id,
        requestKey: `formula:speech:${stage.id}` });
    }
    const expected = [...new Set(voiceSlots.map(slot => slot.candidate!.assetId))];
    if (expected.some(assetId => !speech.has(assetId))) return;
    for (const assetId of expected) {
      const cleaned = cleanedFormulaSpeech(request, assetId, speech.get(assetId)!.result);
      // 识别失败会让那条任务失败；这里先停下，等重试或修复后继续。
      if (cleaned.status === 'needs_attention') return;
    }
  }

  const script = request.input.scripts.find(item => item.key === output.scriptKey);
  if (!script) throw new BatchDomainError('conflict', '这条成片缺少冻结的脚本');
  const platform = effectiveFormulaPlatform(script, request.input.settings.settings.platform);
  const lines = formulaScriptLines(script.bodyText);
  if (!lines.length) throw new BatchDomainError('invalid_input', '这条脚本没有文案，无法定声音');

  if (!judgmentStageId(db, selectStage.id)) {
    const input: FormulaJudgmentStageInput = { formatVersion: 1, judgment: { script: { lines },
      voiceOvers: judgmentVoiceOvers(request, selection, speech), materials: judgmentMaterials(request, platform) } };
    const id = randomUUID();
    db.prepare('INSERT INTO live_mixcut_formula_judgment_stages (id,selectionStageId,revision,inputJson,createdAt) VALUES (?,?,1,?,?)')
      .run(id, selectStage.id, JSON.stringify(input), new Date().toISOString());
    createBatchTask(db, projectId, { batchId, workType: 'formula_stage', targetKind: 'formula_stage', targetId: id,
      requestKey: `formula:judgment:${id}` });
    return;
  }

  const judgment = readFormulaJudgmentResult(db, selectStage.id);
  if (!judgment) return;

  if (!voiceStageId(db, selectStage.id)) {
    // 编号公式来自选片结果（逐句匹配），不读冻结时写下的旧槽位编号，
    // 否则按条重试匹配后这里仍会按旧的导入公式排画面。
    const scriptInput: SchedulingScript = { scriptNumber: output.scriptNumber, copyIndex: output.copyIndex, lines,
      codes: selection.slots.map(slot => slot.logicalCode), estimatedDurationSec: script.targetDurationSec ?? null };
    const match = readFormulaLineMatch(db, output.planId)?.document ?? null;
    const materials = buildFormulaSchedulingMaterials(db, projectId, request, selection, speech, platform, match);
    // 整篇外部配音是一段连续录音，按行均分只是给画面一个时长预算，不是「这一句说了这么久」：
    // 不能按逐句取段判缺口，仍按公式镜头 + 动态补镜铺满（既有行为）。
    const wholeTakeAudio = Boolean(request.input.externalNarrations?.some(item =>
      item.scriptKey === output.scriptKey && item.audio));
    const input: FormulaVoiceStageInput = { formatVersion: 1, script: scriptInput, voiceMode: mode,
      materials,
      // 逐句匹配的取段和合格候选：定声音的缺号替代与排时间的取段/补镜共用这一份。
      lineTakes: wholeTakeAudio ? [] : buildFormulaSchedulingLineTakes(db, request, materials, output.planId, match),
      judgment: judgment.judgment,
      ...(mode === 'narration' && !wholeTakeAudio && request.input.unifiedNarrationVersion
        ? { unifiedNarrationVersion: request.input.unifiedNarrationVersion } : {}) };
    const id = randomUUID();
    db.prepare(`INSERT INTO live_mixcut_formula_voice_stages
      (id,selectionStageId,judgmentStageId,revision,inputJson,createdAt) VALUES (?,?,?,1,?,?)`)
      .run(id, selectStage.id, judgmentStageId(db, selectStage.id)!, JSON.stringify(input), new Date().toISOString());
    createBatchTask(db, projectId, { batchId, workType: 'formula_stage', targetKind: 'formula_stage', targetId: id,
      requestKey: `formula:voice:${id}` });
    return;
  }

  const voice = readFormulaVoiceResult(db, selectStage.id);
  if (!voice) return;
  const latestVoiceStageId = voiceStageId(db, selectStage.id)!;
  const narrationId = db.prepare('SELECT id FROM live_mixcut_formula_voice_narration_stages WHERE voiceStageId=?')
    .get(latestVoiceStageId) as { id: string } | undefined;
  if (voice.narrationLines.length && !narrationId) {
    const items: FormulaVoiceNarrationItem[] = voice.narrationLines.map(lineIndex => ({ id: `line-${lineIndex}`,
      lineIndex, text: voice.plan.lines[lineIndex].text }));
    const external = request.input.externalNarrations?.find(item => item.scriptKey === output.scriptKey);
    if (external && (!external.audio || mode !== 'narration'
      || speechContent(external.text) !== speechContent(lines.join('')))) {
      throw new BatchDomainError('conflict', '外部配音与实际朗读文案不一致，请重新核对整篇配音');
    }
    const latestVoiceInput = readFormulaVoiceStage(db, latestVoiceStageId).input;
    const fallback = voice.unifiedNarrationFallback ?? latestVoiceInput.unifiedNarrationFallback;
    const unifiedVersion = !external && mode === 'narration' && !fallback
      && isUnifiedNarrationVersion(request.input.unifiedNarrationVersion)
      ? request.input.unifiedNarrationVersion : undefined;
    const wholeText = items.map(item => item.text).join('\n');
    const input: FormulaVoiceNarrationStageInput = external
      ? { formatVersion: 1, service: null, items: [{ id: 'line-0', lineIndex: 0, text: external.text }],
        reuseKeys: [`external:${external.id}:${external.audio!.fingerprint}`], externalNarration: external }
      : { formatVersion: 1, service: request.input.ttsService ?? null,
        items,
        reuseKeys: unifiedVersion ? [formulaNarrationReuseKey(wholeText, request.input.ttsService ?? null)]
          : narrationReuseKeys(items, request.input.ttsService ?? null),
        ...(unifiedVersion ? { unifiedNarrationVersion: unifiedVersion } : {}),
        ...(fallback ? { unifiedNarrationFallback: fallback } : {}) };
    const id = randomUUID();
    db.prepare('INSERT INTO live_mixcut_formula_voice_narration_stages (id,voiceStageId,inputJson,createdAt) VALUES (?,?,?,?)')
      .run(id, voiceStageId(db, selectStage.id)!, JSON.stringify(input), new Date().toISOString());
    createBatchTask(db, projectId, { batchId, workType: 'formula_stage', targetKind: 'formula_stage', targetId: id,
      requestKey: `formula:voice_narration:${id}` });
    return;
  }
  // 配音齐了（或本来就不用配音）：接着排时间。
  queueFormulaSchedule(db, projectId, batchId, selectStage, request, output);
}

/** 定声音用到的每个文件都要能核验；失败让这条成片带原因重试。 */
export async function verifyFormulaVoicePlanFiles(db: Database.Database, projectId: string, request: FormulaGenerationRequest,
  plan: VoicePlan, signal: AbortSignal): Promise<FormulaVerifiedCandidate[]> {
  const files = plan.items.flatMap(item => 'file' in item ? [item.file] : []);
  const seen = new Set<string>();
  const verified: FormulaVerifiedCandidate[] = [];
  for (const file of files) {
    if (seen.has(file.assetId)) continue;
    seen.add(file.assetId);
    const sources = request.input.mediaSources.find(item => item.assetId === file.assetId)?.sources ?? [];
    const candidate = await verifyFormulaCandidateCached(db, projectId, file.assetId, file.contentFingerprint, sources, signal);
    if (!candidate) throw new BatchDomainError('conflict', `定声音要用到的素材无法核验：${file.fileName}。请恢复原片后重试`);
    verified.push(candidate);
  }
  return verified;
}

/** 提交定声音结果前，再确认一次文件身份。 */
export function recheckFormulaVoicePlanFiles(db: Database.Database, projectId: string,
  candidates: FormulaVerifiedCandidate[]): void {
  for (const candidate of candidates) recheckFormulaCandidateCached(db, projectId, candidate);
}
