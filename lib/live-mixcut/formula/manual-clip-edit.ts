import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { listAssetSources } from '../media-catalog.ts';
import { applyBatchOutputClipEdit, getBatchOutputArrangementView, type BatchOutputClipEdit } from '../output-arrangement.ts';
import { verifyFormulaCandidate, recheckFormulaCandidate } from './candidate-media.ts';
import { parseFormulaAvailableRanges, type FormulaRangeBounds } from './range-contract.ts';
import { formulaManualMediaTable, manualMediaForClip, readFormulaManualMedia, type FormulaManualMediaProof, type FormulaReplacedSpeechRange } from './manual-media.ts';
import { parseFormulaManualSpeech } from './manual-speech.ts';
import { effectiveFormulaOutputBasis } from './manual-audio-basis.ts';
import { readFormulaMaterialView } from './material-view.ts';
import { formulaAssetBoundInBatch } from './material-bindings.ts';
import type { FormulaShotGap } from './shot-gaps.ts';
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';
import { mediaDurationBases, pictureRangeViolation, sourceAudioRangeViolation } from '../media-duration-basis.ts';
import { resolveSourceFilePath } from '../media-catalog.ts';
import { measureAudioLoudnessCached, type AudioLoudnessFact } from '../audio-loudness.ts';

const FRAME_US = 1_000_000 / FINAL_EDIT_FPS;
const frameToUs = (frame: number): number => Math.round((frame / FINAL_EDIT_FPS) * 1_000_000);
const seconds = (us: number): string => (Math.max(0, us) / 1_000_000).toFixed(1);

/**
 * 这份原片当前生效的取用范围：人工有效片段优先，其次自动边界；
 * 未登记任何边界（如推荐之外的项目素材）时不额外收窄，只受原片时长约束。
 * 补镜必须落在它里面，否则会把入出点拖进分析判定为废片的区间。
 */
function formulaUsableRange(db: Database.Database, projectId: string, batchId: string,
  assetId: string): { inUs: number; outUs: number } | null {
  try {
    const item = readFormulaMaterialView(db, projectId, batchId, { assetId }).items.find(entry => entry.assetId === assetId);
    if (!item || item.usableInUs === null || item.usableOutUs === null || item.usableOutUs <= item.usableInUs) return null;
    return { inUs: item.usableInUs, outUs: item.usableOutUs };
  } catch {
    return null;
  }
}

function insertManualProof(db: Database.Database, projectId: string, outputVersionId: string,
  requestKey: string, inputJson: string, proof: FormulaManualMediaProof) {
  const table = formulaManualMediaTable(db, outputVersionId);
  db.prepare(`INSERT INTO ${table} (id,projectId,outputVersionId,assetId,requestKey,inputJson,proofJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?)`).run(proof.id, projectId, outputVersionId, proof.candidate.assetId,
    requestKey, inputJson, JSON.stringify(proof), new Date().toISOString());
}

/** 双击人工画面等长移动选框。只从当前片段取得身份与保护条件，旧记录留给撤销和分割出的其他片段。 */
export async function applyFormulaManualTrim(db: Database.Database, projectId: string, batchId: string, planId: string,
  edit: Extract<BatchOutputClipEdit, { type: 'trim' }>, signal = new AbortController().signal) {
  const view = getBatchOutputArrangementView(db, projectId, batchId, planId);
  const { outputVersionId } = view;
  if (!view.editable || !view.formulaPreview || !outputVersionId || outputVersionId !== edit.expectedOutputVersionId
    || view.editRevision !== edit.expectedEditRevision) {
    throw new BatchDomainError('conflict', '成片已被修改，请重新打开素材后截取');
  }
  const clip = view.clips.find(item => item.clipId === edit.clipId);
  const prior = clip && manualMediaForClip(db, projectId, outputVersionId, { ...clip });
  if (!clip || !prior) throw new BatchDomainError('conflict', '人工片段已变化，请重新打开素材后截取');
  const { sourceStartUs: inUs, sourceEndUs: outUs } = edit;
  if (!Number.isSafeInteger(inUs) || !Number.isSafeInteger(outUs) || inUs < 0 || inUs % FRAME_US !== 0
    || outUs - inUs !== clip.sourceEndUs - clip.sourceStartUs) {
    throw new BatchDomainError('invalid_input', '请按帧移动选框并保持原片段时长');
  }
  if (inUs >= prior.inUs && outUs <= prior.outUs) return applyBatchOutputClipEdit(db, projectId, batchId, planId, edit);
  if (prior.sound === 'source') {
    throw new BatchDomainError('conflict', '这段画面保留了原声，超出已核对的区间时请重新换片并核对台词');
  }
  if (prior.protected && (inUs > prior.protected.inUs || outUs < prior.protected.outUs)) {
    throw new BatchDomainError('invalid_input', '所选区间会截断已确认的保护动作，请调整入出点');
  }
  const { assetId, contentFingerprint } = clip;
  const candidate = await verifyFormulaCandidate(db, projectId, assetId, contentFingerprint,
    listAssetSources(db, assetId).map(source => ({ id: source.id, location: source.locationJson })), signal);
  if (!candidate) throw new BatchDomainError('conflict', '原片无法读取或内容已变化，请重新选择素材');
  const violation = pictureRangeViolation(mediaDurationBases(candidate.media), { assetId, range: { inUs, outUs } });
  if (violation) throw new BatchDomainError('invalid_input', violation);
  return db.transaction(() => {
    signal.throwIfAborted();
    recheckFormulaCandidate(db, projectId, candidate);
    const usable = formulaUsableRange(db, projectId, batchId, assetId);
    if (usable && (inUs < usable.inUs || outUs > usable.outUs)) {
      throw new BatchDomainError('invalid_input', `请将截取区间移到有效片段 ${seconds(usable.inUs)}–${seconds(usable.outUs)} 秒内`);
    }
    const table = formulaManualMediaTable(db, outputVersionId);
    const source = db.prepare(`SELECT json_extract(inputJson, '$.gapId') AS gapId FROM ${table}
      WHERE id=? AND projectId=? AND outputVersionId=?`).get(prior.id, projectId, outputVersionId) as { gapId: string | null } | undefined;
    // 只有整段移动才能代表原句，分割后的一小段不能在重试配镜时替换整句。
    const gapId = clip.sourceStartUs === prior.inUs && clip.sourceEndUs === prior.outUs ? source?.gapId : undefined;
    const proof = { ...prior, id: `manual-media:${randomUUID()}`, candidate, inUs, outUs };
    insertManualProof(db, projectId, outputVersionId, proof.id,
      JSON.stringify({ ...edit, previousProofId: prior.id, gapId }), proof);
    // trim 在同一个事务内复查版本、时长和新核验记录，失败时一起回滚。
    return applyBatchOutputClipEdit(db, projectId, batchId, planId, { ...edit, formulaSourceId: proof.id });
  })();
}

export type FormulaManualClipEdit = ({ type: 'replace'; clipId: string } | { type: 'insert'; afterClipId: string | null; timelineStartUs?: number }
  | { type: 'apply_shot_gap'; gapId: string }) & {
  assetId: string; expectedOutputVersionId: string; expectedEditRevision: number; requestKey: string;
  media: { contentFingerprint: string; inUs: number; outUs: number; protected: FormulaRangeBounds | null; fromPool?: boolean;
    recommendation?: { lineIndex: number; candidateId: string; matchRevision: number; matchFingerprint: string };
    sound: 'mute' | 'source'; segments: unknown[]; confirmed: boolean; speechConfirmed?: boolean; replaceNarrationClipIds?: string[] };
};

/** Probe outside the write transaction; recheck identity + revision, then atomically save proof and edit. */
export async function applyFormulaManualClipEdit(db: Database.Database, projectId: string, batchId: string, planId: string,
  input: FormulaManualClipEdit, signal = new AbortController().signal) {
  if (!input || !['replace', 'insert', 'apply_shot_gap'].includes(input.type) || typeof input.requestKey !== 'string' || !input.requestKey.trim()
    || input.requestKey.length > 200 || !input.media || input.media.confirmed !== true || !['mute', 'source'].includes(input.media.sound)
    || !Array.isArray(input.media.segments) || (input.media.sound === 'mute' ? input.media.segments.length !== 0 : input.media.speechConfirmed !== true)
    || typeof input.assetId !== 'string' || !input.assetId.trim() || typeof input.media.contentFingerprint !== 'string'
    || (input.type === 'apply_shot_gap' && (typeof input.gapId !== 'string' || !input.gapId.trim()))
    || typeof input.expectedOutputVersionId !== 'string' || !input.expectedOutputVersionId
    || !Number.isSafeInteger(input.expectedEditRevision) || input.expectedEditRevision < 0) {
    throw new BatchDomainError('invalid_input', '请明确原声处理方式；保留原声须试听确认实际台词、区间及替换前的话语');
  }
  const recommendation = input.media.recommendation;
  if (recommendation !== undefined && (!recommendation || input.type !== 'replace' || !input.media.fromPool
    || input.media.sound !== 'mute' || !Number.isSafeInteger(recommendation.lineIndex)
    || !Number.isSafeInteger(recommendation.matchRevision) || typeof recommendation.matchFingerprint !== 'string'
    || typeof recommendation.candidateId !== 'string' || !recommendation.candidateId)) {
    throw new BatchDomainError('invalid_input', '换镜推荐缺少有效的配镜版本或候选，请重新试听');
  }
  const narrationIds = input.media.replaceNarrationClipIds ?? [];
  if (!Array.isArray(narrationIds) || narrationIds.length > 1000 || narrationIds.some(id => typeof id !== 'string' || !id.trim())
    || new Set(narrationIds).size !== narrationIds.length || (narrationIds.length && input.media.sound !== 'source')) {
    throw new BatchDomainError('invalid_input', '请选择要由新原声替代的配音片段');
  }
  const inputJson = JSON.stringify({ type: input.type, assetId: input.assetId,
    ...(input.type === 'replace' ? { clipId: input.clipId }
      : input.type === 'insert' ? { afterClipId: input.afterClipId, timelineStartUs: input.timelineStartUs }
        : { gapId: input.gapId }),
    expectedOutputVersionId: input.expectedOutputVersionId, expectedEditRevision: input.expectedEditRevision,
    media: { contentFingerprint: input.media.contentFingerprint, inUs: input.media.inUs, outUs: input.media.outUs,
      ...(input.media.fromPool === true ? { fromPool: true } : {}),
      ...(recommendation ? { recommendation } : {}),
      protected: input.media.protected ? { inUs: input.media.protected.inUs, outUs: input.media.protected.outUs } : null, sound: input.media.sound,
      ...(input.media.sound === 'source' ? { segments: input.media.segments, speechConfirmed: true,
        ...(narrationIds.length ? { replaceNarrationClipIds: [...narrationIds].sort() } : {}) } : {}) } });
  const check = () => {
    signal.throwIfAborted();
    const view = getBatchOutputArrangementView(db, projectId, batchId, planId);
    if (!view.formulaPreview || !view.editable || view.outputVersionId !== input.expectedOutputVersionId) {
      throw new BatchDomainError('conflict', '公式成片版本已变化或当前不能编辑');
    }
    const prior = db.prepare(`SELECT inputJson FROM ${formulaManualMediaTable(db, view.outputVersionId)} WHERE projectId=? AND outputVersionId=? AND requestKey=?`)
      .get(projectId, view.outputVersionId, input.requestKey) as { inputJson: string } | undefined;
    if (prior) {
      if (prior.inputJson !== inputJson) throw new BatchDomainError('conflict', '同一次人工编辑请求不能改用其他素材或区间');
      return { view, replay: true, gap: undefined as FormulaShotGap | undefined };
    }
    if (view.editRevision !== input.expectedEditRevision) throw new BatchDomainError('conflict', '成片已被修改，请刷新后重试');
    // 按条重试配镜可能先换掉推荐，成片编辑版本尚未变化。探测前后及提交事务均核对同一段。
    if (recommendation && input.type === 'replace') {
      const guidance = view.guidance;
      const line = guidance?.lines.find(item => item.lineIndex === recommendation.lineIndex);
      const candidate = line?.candidates.find(item => item.candidateId === recommendation.candidateId);
      if (guidance?.status !== 'available' || guidance.revisionKey.matchRevision !== recommendation.matchRevision
        || guidance.revisionKey.matchFingerprint !== recommendation.matchFingerprint || line?.target.clipId !== input.clipId
        || !candidate?.applyable || candidate.assetId !== input.assetId || candidate.contentFingerprint !== input.media.contentFingerprint
        || candidate.takeInUs !== input.media.inUs || candidate.takeOutUs !== input.media.outUs) {
        throw new BatchDomainError('conflict', '配镜推荐已变化，请刷新后重新试听');
      }
    }
    if (input.media.fromPool === true) {
      const asset = view.poolAssets.find(item => item.assetId === input.assetId);
      if (!asset || asset.contentFingerprint !== input.media.contentFingerprint || asset.excluded) {
        throw new BatchDomainError('conflict', '素材池已变化，请刷新后重新拖入');
      }
      if (asset.needsManualRange || (asset.usableInUs != null && input.media.inUs < asset.usableInUs)
        || (asset.usableOutUs != null && input.media.outUs > asset.usableOutUs)) {
        throw new BatchDomainError('invalid_input', '拖入的画面超出有效片段，请核对素材范围后重试');
      }
    }
    if (input.type === 'replace') {
      const target = view.clips.find(clip => clip.clipId === input.clipId);
      if (!target) throw new BatchDomainError('not_found', '待替换片段不存在');
      if (input.media.sound === 'mute' && view.audioPlan?.clips.some(clip => clip.kind === 'source' && clip.linkedVideoClipId === target.clipId)) {
        throw new BatchDomainError('conflict', '这段画面含需要保留的原声，不能通过静音换片删除台词');
      }
      if (input.media.outUs - input.media.inUs !== target.sourceEndUs - target.sourceStartUs) {
        throw new BatchDomainError('invalid_input', '替换区间须与原片段取用长度相同');
      }
    }
    if (input.type === 'apply_shot_gap') {
      const gap = view.shotGaps.find(item => item.gapId === input.gapId);
      if (!gap) throw new BatchDomainError('conflict', '这处缺口已补齐或成片已变化，请刷新后重试');
      return { view, replay: false, gap };
    }
    return { view, replay: false, gap: undefined as FormulaShotGap | undefined };
  };
  const previous = check();
  const unchanged = (view: typeof previous.view) => ({ outputVersionId: view.outputVersionId!, editRevision: view.editRevision,
    changed: false, replayed: true, visualChanged: false, reviewCleared: false, warnings: [] as string[] });
  if (previous.replay) return unchanged(previous.view);
  const sources = listAssetSources(db, input.assetId);
  const candidate = await verifyFormulaCandidate(db, projectId, input.assetId, input.media.contentFingerprint,
    sources.map(source => ({ id: source.id, location: source.locationJson })), signal);
  if (!candidate) {
    throw new BatchDomainError('conflict', sources.some(source => source.sourceKind === 'managed')
      ? '历史托管副本无法读取或内容已变化，请恢复工作台数据或从备份恢复原文件后重试'
      : '新素材无法读取或内容已变化，请重新选择');
  }
  const [range] = parseFormulaAvailableRanges([{ inUs: input.media.inUs, outUs: input.media.outUs, protected: input.media.protected }], candidate.media.durationUs,
    input.type === 'apply_shot_gap' ? 1 : undefined);
  if ([range.inUs, range.outUs].some(us => Math.round(Math.round(us * FINAL_EDIT_FPS / 1_000_000) * 1_000_000 / FINAL_EDIT_FPS) !== us)) {
    throw new BatchDomainError('invalid_input', `人工素材取用区间须落在 ${FINAL_EDIT_FPS}fps 的帧边界上`);
  }
  // 补镜：缺口时长就是这一句人声需要的画面长度。所选区间比缺口短，要求剪辑师延长出点并说明还差多少秒；
  // 比缺口长则按缺口时长裁到合法范围（不能侵占相邻已确认镜头）。
  let outUs = range.outUs;
  let timelineStartUs = 0;
  let narrationIdsForProof = narrationIds;
  if (input.type === 'apply_shot_gap') {
    const gap = previous.gap!;
    const gapStartUs = Math.round(Math.round(gap.timelineStartUs * FINAL_EDIT_FPS / 1e6) * 1e6 / FINAL_EDIT_FPS);
    const gapEndUs = Math.round(Math.round(gap.timelineEndUs * FINAL_EDIT_FPS / 1e6) * 1e6 / FINAL_EDIT_FPS);
    const gapFrames = Math.round((gapEndUs - gapStartUs) / FRAME_US);
    if (gapFrames < 1) {
      throw new BatchDomainError('invalid_input', '这处缺口不足一个完整输出帧');
    }
    const gapLengthUs = frameToUs(gapFrames);
    const selectionLengthUs = outUs - range.inUs;
    if (selectionLengthUs < gapLengthUs) {
      const shortfallUs = gapLengthUs - selectionLengthUs;
      throw new BatchDomainError('invalid_input', `所选区间比这处缺口短 ${seconds(shortfallUs)} 秒；请把出点再往后延 ${seconds(shortfallUs)} 秒`
        + `（这一句需要 ${seconds(gapLengthUs)} 秒画面），不能用静帧或重复帧补足`);
    }
    if (selectionLengthUs > gapLengthUs) {
      if (range.protected && range.protected.outUs > range.inUs + gapLengthUs) {
        throw new BatchDomainError('invalid_input', '所选区间长于缺口；按缺口裁切会截断已确认的保护动作，请把入点前移或换一段');
      }
      outUs = range.inUs + gapLengthUs;
    }
    const bases = mediaDurationBases(candidate.media);
    const context = { assetId: input.assetId, range: { inUs: range.inUs, outUs } };
    const violation = pictureRangeViolation(bases, context)
      ?? (input.media.sound === 'source' ? sourceAudioRangeViolation(bases, context) : null);
    if (violation) throw new BatchDomainError('invalid_input', violation);
    const usable = formulaUsableRange(db, projectId, batchId, input.assetId);
    if (usable && (range.inUs < usable.inUs || outUs > usable.outUs)) {
      throw new BatchDomainError('invalid_input', `所选区间 ${seconds(range.inUs)}–${seconds(outUs)} 秒超出这份原片的可用范围 `
        + `${seconds(usable.inUs)}–${seconds(usable.outUs)} 秒（人工有效片段/自动边界），请重新调整入出点`);
    }
    timelineStartUs = gapStartUs;
    if (input.media.sound === 'source' && !narrationIdsForProof.length) {
      // 保留原声时，新素材原声替换的是这一句已生成的配音。默认找完整落在缺口里的配音段；
      // 只覆盖半句的配音不能直接换掉，否则观众会听到半句旧配音接半句新原声。
      const narrationClips = previous.view.audioPlan?.clips.filter(clip => clip.kind === 'narration') ?? [];
      const overlapping = narrationClips.filter(clip => clip.timelineStartUs < gapEndUs && clip.timelineEndUs > gapStartUs);
      const inside = overlapping.filter(clip => clip.timelineStartUs >= timelineStartUs
        && clip.timelineEndUs <= timelineStartUs + gapLengthUs);
      if (!inside.length) {
        throw new BatchDomainError('invalid_input', '这处缺口的已有声音不是配音，不能只替换半句；请选择静音画面沿用原声');
      }
      if (inside.length !== overlapping.length) {
        throw new BatchDomainError('invalid_input', '这处缺口只压住半句配音，不能只替换半句；请先在配音轨道按完整话语分割');
      }
      narrationIdsForProof = inside.map(clip => clip.id);
    }
  }
  const verifiedState = check();
  if (verifiedState.replay) return unchanged(verifiedState.view);
  // 补镜素材不在本批冻结输入里（成片级导入/推荐之外）时，proof 记下「导入补镜」和来源，
  // 审片与导出据此追溯；素材库、集合版本和生成请求都不因此改变。
  const importedSource = input.type === 'apply_shot_gap'
    && !formulaAssetBoundInBatch(db, projectId, batchId, input.assetId)
    ? (() => {
      const kinds = listAssetSources(db, input.assetId).map(source => source.sourceKind);
      const sourceKind = kinds.includes('managed') ? 'managed' as const
        : kinds.includes('linked') ? 'linked' as const : 'unknown' as const;
      return { sourceKind };
    })()
    : undefined;
  const base = { id: `manual-media:${randomUUID()}`, candidate, inUs: range.inUs, outUs,
    protected: range.protected, origin: 'manual' as const, ...(importedSource ? { imported: importedSource } : {}) };
  let proof: FormulaManualMediaProof;
  let loudness: AudioLoudnessFact | undefined;
  if (input.media.sound === 'mute') proof = { ...base, version: 1, sound: 'mute' };
  else {
    if (!candidate.media.hasAudio) throw new BatchDomainError('invalid_input', '新素材没有音轨，不能保留原声');
    const speech = parseFormulaManualSpeech('speech', input.media.segments, candidate.media.durationUs);
    if (speech.segments.some(segment => segment.startUs < range.inUs || segment.endUs > outUs)) {
      throw new BatchDomainError('invalid_input', '取用区间必须完整包含已核对的台词');
    }
    const replaces: FormulaReplacedSpeechRange[] = [];
    let previousText = '';
    const row = db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?').get(input.expectedOutputVersionId) as { arrangementJson: string };
    const basis = effectiveFormulaOutputBasis(db, projectId, input.expectedOutputVersionId, JSON.parse(row.arrangementJson))!;
    if (input.type === 'replace') {
      const target = previous.view.clips.find(clip => clip.clipId === input.clipId)!;
      if ((target.playbackRate ?? 1) !== 1) throw new BatchDomainError('invalid_input', '保留原声的画面暂不支持变速');
      const oldSound = previous.view.audioPlan?.clips.find(sound => sound.linkedVideoClipId === target.clipId);
      if (oldSound) {
        const oldSource = basis.audioSources.find(source => source.mediaId === oldSound.mediaId);
        if (!oldSource) throw new BatchDomainError('conflict', '原声已变化，请重新读取成片后核对');
        const words = oldSource.words.filter(word => word.sourceInUs < target.sourceEndUs && word.sourceOutUs > target.sourceStartUs);
        if (words.some(word => word.sourceInUs < target.sourceStartUs || word.sourceOutUs > target.sourceEndUs)) {
          throw new BatchDomainError('invalid_input', '不能只替换半句话，请先选择完整话语所在的画面');
        }
        previousText = words.map(word => word.text).join('');
        replaces.push({ mediaId: oldSound.mediaId, inUs: target.sourceStartUs, outUs: target.sourceEndUs,
          replacementInUs: range.inUs, replacementOutUs: outUs });
        if (oldSource.manualMediaId) {
          const oldProof = readFormulaManualMedia(db, projectId, input.expectedOutputVersionId, oldSource.manualMediaId);
          if (oldProof.sound === 'source') for (const ancestor of oldProof.replaces) {
            const start = Math.max(target.sourceStartUs, ancestor.replacementInUs);
            const end = Math.min(target.sourceEndUs, ancestor.replacementOutUs);
            if (end > start) replaces.push({ ...ancestor,
              inUs: ancestor.narration ? ancestor.inUs : ancestor.inUs + start - ancestor.replacementInUs,
              outUs: ancestor.narration ? ancestor.outUs : ancestor.inUs + end - ancestor.replacementInUs,
              replacementInUs: range.inUs + start - target.sourceStartUs, replacementOutUs: range.inUs + end - target.sourceStartUs,
              ...(ancestor.narration ? { narration: { ...ancestor.narration, partInUs: ancestor.narration.partInUs + start - ancestor.replacementInUs } } : {}) });
          }
        }
      }
    }
    if (input.type === 'replace') timelineStartUs = previous.view.clips.find(clip => clip.clipId === input.clipId)!.timelineStartUs;
    else if (input.type === 'insert') timelineStartUs = input.timelineStartUs === undefined
      ? previous.view.clips.find(clip => clip.clipId === input.afterClipId)?.timelineEndUs ?? 0
      : Math.round(Math.round(input.timelineStartUs * FINAL_EDIT_FPS / 1e6) * 1e6 / FINAL_EDIT_FPS);
    for (const id of narrationIdsForProof) {
      const sound = previous.view.audioPlan?.clips.find(clip => clip.id === id && clip.kind === 'narration');
      if (!sound) throw new BatchDomainError('conflict', '所选配音已变化，请重新读取后选择');
      if (sound.timelineStartUs < timelineStartUs || sound.timelineEndUs > timelineStartUs + outUs - range.inUs) {
        throw new BatchDomainError('invalid_input', '新画面须完整覆盖所选配音；请先在配音轨道按完整话语分割');
      }
      const source = basis.audioSources.find(source => source.mediaId === sound.mediaId && source.kind === 'narration');
      if (!source) throw new BatchDomainError('conflict', '配音来源已变化，请重新读取后核对');
      const words = source.words.filter(word => word.sourceInUs < sound.sourceOutUs && word.sourceOutUs > sound.sourceInUs);
      if (!words.length || words.some(word => word.sourceInUs < sound.sourceInUs || word.sourceOutUs > sound.sourceOutUs)) {
        throw new BatchDomainError('invalid_input', '请完整选择配音话语，不能只替换半句话');
      }
      const text = words.map(word => word.text).join('');
      replaces.push({ mediaId: sound.mediaId, inUs: sound.sourceInUs, outUs: sound.sourceOutUs,
        replacementInUs: speech.segments[0].startUs, replacementOutUs: speech.segments.at(-1)!.endUs,
        narration: { clipId: sound.id, text, coverageId: `${base.id}:${sound.id}`, requiredInUs: speech.segments[0].startUs,
          requiredOutUs: speech.segments.at(-1)!.endUs, partInUs: speech.segments[0].startUs } });
    }
    proof = { ...base, version: replaces.some(range => range.narration) ? 3 : 2,
      sound: 'source', speechConfirmed: true, segments: speech.segments, previousText, replaces };
    loudness = await measureAudioLoudnessCached(db, {
      contentFingerprint: candidate.contentFingerprint,
      sourceInUs: range.inUs,
      sourceOutUs: outUs,
      filePath: resolveSourceFilePath(candidate.location),
      channels: candidate.media.audioChannels,
      signal,
    });
    proof = { ...proof, loudness };
  }
  return db.transaction(() => {
    const current = check();
    if (current.replay) return unchanged(current.view);
    recheckFormulaCandidate(db, projectId, candidate);
    insertManualProof(db, projectId, input.expectedOutputVersionId, input.requestKey, inputJson, proof);
    if (input.type === 'apply_shot_gap') {
      return applyBatchOutputClipEdit(db, projectId, batchId, planId, {
        type: 'apply_shot_gap', gapId: input.gapId, assetId: input.assetId,
        sourceStartUs: range.inUs, sourceEndUs: outUs, formulaSourceId: proof.id,
        expectedEditRevision: input.expectedEditRevision, expectedOutputVersionId: input.expectedOutputVersionId,
      });
    }
    return applyBatchOutputClipEdit(db, projectId, batchId, planId, { ...input, formulaSourceId: proof.id });
  })();
}
