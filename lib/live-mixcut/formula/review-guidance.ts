/**
 * 06：配镜只读指导模型（纯计算，不读库、不调模型、不写库）。
 *
 * 把「逐句配镜记录 + 该版冻结排片 + 当前成片片段 + 当前素材池状态 + 已有自检/缺口」
 * 投影成统一只读 `ReviewGuidance`，供素材池「智能推荐」、右侧「配镜核对」和时间轴
 * 问题标记消费。推荐与建议不进入 reviewContext / issueSetHash / 审批门槛。
 *
 * 结论全部来自已有数据：
 * - 候选 eligible / decision / reasonCode / rejectedReason 原样来自 02 的统一判断；
 * - 选择理由原样来自逐句配镜记录的 reason（旧记录只有笼统原因时不编造「因为避重」）；
 * - 未绑定的配镜记录（证据缺失/版本不匹配）只返回 unavailable，不拿最新 retry 冒充历史依据；
 * - 04 已排出的 cutDecisions 原样透传（顶层与所属句），没有就省略。
 */
import { createHash } from 'node:crypto';
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';
import { canonicalJson } from '../cover-contract.ts';
import { verifyActualClip, type TakePolicy } from '../editorial/action-state-policy.ts';
import { describeScheduleFormulaDeviations, scheduleClipSlotIds } from './deviations.ts';
import type {
  FormulaLineMatchCandidate, FormulaLineMatchDocument, FormulaLineMatchNeed, FormulaLineMatchStatus,
} from './line-matching.ts';
import type { FormulaShotGap } from './shot-gaps.ts';
import type { FormulaSelection } from './selection.ts';
import type { FormulaScheduleStageResult } from './schedule.ts';
import type { BatchReviewIssue } from '../review-context.ts';
import type { CutDecision } from '../scheduling/types.ts';

const FRAME_US = 1_000_000 / FINAL_EDIT_FPS;

export type ReviewGuidanceStatus = 'available' | 'unavailable';

export type ReviewGuidanceUnavailableCode =
  | 'schedule_missing'
  | 'schedule_mismatch'
  | 'selection_missing'
  | 'match_missing'
  | 'match_version_mismatch'
  | 'match_scope_mismatch'
  | 'match_data_invalid'
  | 'read_failed';

export interface ReviewGuidanceRevisionKey {
  outputVersionId: string | null;
  editRevision: number;
  timelineStageId: string | null;
  selectionStageId: string | null;
  matchRevision: number | null;
  matchFingerprint: string | null;
}

export interface ReviewGuidanceClipInput {
  clipId: string;
  segmentId: string;
  formulaSourceId?: string;
  assetId: string;
  contentFingerprint: string;
  sourceStartUs: number;
  sourceEndUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  locked?: boolean;
  playbackRate?: number;
}

/** 当前素材状态；由读库入口把 view.poolAssets 与 FormulaMaterialView 合并成一份事实。 */
export interface ReviewGuidanceAssetFact {
  assetId: string;
  displayName?: string | null;
  contentFingerprint?: string | null;
  inPool: boolean;
  excluded: boolean;
  disabled: boolean;
  /** 来源副本当前可用（没有来源事实时按可用处理）。 */
  available: boolean;
  usableInUs: number | null;
  usableOutUs: number | null;
}

export interface ReviewGuidanceAudioClipInput {
  id: string;
  kind: 'source' | 'narration';
  linkedVideoClipId?: string;
  timelineStartUs: number;
  timelineEndUs: number;
}

export interface ReviewGuidanceAudioPlanInput {
  clips: readonly ReviewGuidanceAudioClipInput[];
}

export interface ReviewGuidanceMatchInput {
  document: FormulaLineMatchDocument;
  revision: number;
  inputFingerprint: string;
  planId?: string;
  requestId?: string;
}

export interface ReviewGuidanceScheduleInput {
  timeline: FormulaScheduleStageResult['timeline'];
  plan?: FormulaScheduleStageResult['plan'];
  lineGaps?: FormulaScheduleStageResult['lineGaps'];
}

export type ReviewGuidanceMarkerKind =
  | 'self_check' | 'gap' | 'action_conflict' | 'action_uncertain' | 'continuity_risk' | 'suggestion';

/** red/yellow/gray 沿用自检原 tone；gap 沿用缺口占位；info/advice 永远不是阻断。 */
export type ReviewGuidanceMarkerLevel = 'red' | 'yellow' | 'gray' | 'gap' | 'info' | 'advice';

export interface ReviewGuidanceMarker {
  id: string;
  kind: ReviewGuidanceMarkerKind;
  level: ReviewGuidanceMarkerLevel;
  message: string;
  bodyTimeUs?: number;
  clipId?: string;
  gapId?: string;
  cueId?: string;
  soundId?: string;
  lineIndex?: number;
  evidenceHash?: string;
  source?: string;
  code?: string;
}

/** 04 将来给出的共享建议/连续性证据；当前数据库没有该来源，未提供时完全不出现。 */
export interface ReviewGuidanceAdvisory {
  kind: 'action_conflict' | 'action_uncertain' | 'continuity_risk' | 'suggestion';
  id?: string;
  message: string;
  bodyTimeUs?: number;
  clipId?: string;
  gapId?: string;
  cueId?: string;
  soundId?: string;
  lineIndex?: number;
  evidenceHash?: string;
  source?: string;
  level?: 'info' | 'advice';
}

export interface ReviewGuidanceInput {
  planId: string;
  outputVersionId: string | null;
  editRevision: number;
  timelineStageId: string | null;
  selectionStageId?: string | null;
  clips: readonly ReviewGuidanceClipInput[];
  assets: readonly ReviewGuidanceAssetFact[];
  audioPlan?: ReviewGuidanceAudioPlanInput | null;
  shotGaps: readonly FormulaShotGap[];
  originalShotGaps?: readonly FormulaShotGap[] | null;
  issues: readonly BatchReviewIssue[];
  subtitleCues?: readonly { id: string; startUs: number; endUs: number }[];
  schedule?: ReviewGuidanceScheduleInput | null;
  selection?: FormulaSelection | null;
  match?: ReviewGuidanceMatchInput | null;
  unavailable?: { code: ReviewGuidanceUnavailableCode; reason: string } | null;
  advisories?: readonly ReviewGuidanceAdvisory[];
  cutDecisions?: readonly unknown[];
}

export interface ReviewGuidanceBaselineClip {
  clipId: string;
  slotId: string | null;
  kind: FormulaScheduleStageResult['timeline']['clips'][number]['kind'];
  lineIndexes: number[];
  assetId: string;
  contentFingerprint: string;
  logicalCode: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  editorialProof?: FormulaScheduleStageResult['timeline']['clips'][number]['editorialProof'];
}

export interface ReviewGuidanceBaselineSound {
  soundId: string;
  kind: 'source' | 'narration';
  text: string;
  logicalCode: string | null;
  assetId: string | null;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  lineIndexes: number[];
}

export interface ReviewGuidanceCurrentClip {
  clipId: string;
  segmentId: string;
  slotId: string | null;
  assetId: string;
  displayName: string;
  formulaSourceId?: string;
  sourceStartUs: number;
  sourceEndUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  playbackRate: number;
  locked: boolean;
  /** 该片段在原声/原声+配音口播里受保护（audioPlan 有 linkedVideoClipId 指向它）。 */
  protectedSource: boolean;
}

export type ReviewGuidanceModification =
  | {
    kind: 'replaced'; slotId: string;
    before: { originalCode: string; selectedCode: string; assetId: string | null; contentFingerprint: string | null };
    after: { clipId: string; assetId: string; contentFingerprint: string; actualCodes: string[] };
  }
  | {
    kind: 'trimmed'; slotId: string; originalCode: string;
    before: { sourceInUs: number; sourceOutUs: number };
    after: Array<{ sourceInUs: number; sourceOutUs: number }>;
  }
  | {
    kind: 'split'; slotId: string;
    before: Array<{ clipId: string; sourceInUs: number; sourceOutUs: number }>;
    after: Array<{ clipId: string; sourceInUs: number; sourceOutUs: number }>;
  }
  | {
    kind: 'inserted'; clipId: string; assetId: string; contentFingerprint: string; actualCodes: string[];
    timelineStartUs: number; timelineEndUs: number;
  }
  | {
    kind: 'gap_filled'; gapId: string | null; clipId: string; assetId: string; contentFingerprint: string;
    timelineStartUs: number; timelineEndUs: number;
  }
  | { kind: 'deleted'; slotId: string; originalCode: string };

export interface ReviewGuidanceChanges {
  reordered: boolean;
  originalOrder: string[];
  actualOrder: string[];
  counts: { replaced: number; trimmed: number; split: number; inserted: number; gapFilled: number; deleted: number };
}

export interface ReviewGuidanceCandidatePool {
  inPool: boolean;
  disabled: boolean;
  excluded: boolean;
  /** 当前仍在可用池（在池、未废片、未排除、来源可用）。 */
  available: boolean;
  usableInUs: number | null;
  usableOutUs: number | null;
}

export interface ReviewGuidanceCandidate {
  candidateId: string | null;
  bindingId: string | null;
  code: string;
  assetId: string;
  displayName: string;
  sourceName: string;
  contentFingerprint: string;
  score: number;
  takeInUs: number | null;
  takeOutUs: number | null;
  eligible: boolean;
  decision: 'eligible' | 'rejected' | 'uncertain';
  rejectedReason: string | null;
  reasonCode: string | null;
  matchedFactIds: string[];
  factIds: string[];
  selected: boolean;
  pool: ReviewGuidanceCandidatePool;
  applyable: boolean;
  notApplyableReason: string | null;
}

export type ReviewGuidanceTargetKind =
  | 'narration' | 'silent' | 'protected_source' | 'gap' | 'multiple_clips' | 'none' | 'unknown';

export interface ReviewGuidanceLineTarget {
  kind: ReviewGuidanceTargetKind;
  applyable: boolean;
  reason: string | null;
  clipId: string | null;
}

export interface ReviewGuidanceLine {
  lineIndex: number;
  text: string;
  paragraph: string;
  need: FormulaLineMatchNeed;
  matchStatus: FormulaLineMatchStatus;
  match: {
    status: FormulaLineMatchStatus;
    code: string | null;
    assetId: string | null;
    assetDisplayName: string | null;
    score: number | null;
    takeInUs: number | null;
    takeOutUs: number | null;
    source: 'auto' | 'manual';
    reason: string;
    missing: string | null;
    candidateId: string | null;
    bindingId: string | null;
  };
  currentClips: ReviewGuidanceCurrentClip[];
  baseline: { clips: ReviewGuidanceBaselineClip[]; sounds: ReviewGuidanceBaselineSound[] };
  gaps: Array<{ gapId: string; status: FormulaShotGap['status']; missing: string | null; reason: string; timelineStartUs: number; timelineEndUs: number }>;
  modifications: ReviewGuidanceModification[];
  modified: boolean;
  orderChanged: boolean;
  target: ReviewGuidanceLineTarget;
  candidates: ReviewGuidanceCandidate[];
  /** 04 切点规划给这一句的原样决策（原因/锚点/帧范围）；旧排片或未启用时省略。 */
  cutDecisions?: CutDecision[];
}

export interface ReviewGuidance {
  status: ReviewGuidanceStatus;
  reason: string | null;
  unavailableCode: ReviewGuidanceUnavailableCode | null;
  planId: string;
  outputVersionId: string | null;
  editRevision: number;
  revisionKey: ReviewGuidanceRevisionKey;
  /** 无论可用与否都返回当前全部池素材的 assetId，供手动浏览/剪辑。 */
  poolAssetIds: string[];
  lines: ReviewGuidanceLine[];
  markers: ReviewGuidanceMarker[];
  changes?: ReviewGuidanceChanges;
  /** 04 cutDecisions 存在时按原样透传；没有该来源时字段省略。 */
  cutDecisions?: readonly unknown[];
}

const MARKER_KIND_ORDER: Record<ReviewGuidanceMarkerKind, number> = {
  gap: 0, self_check: 1, action_conflict: 2, action_uncertain: 3, continuity_risk: 4, suggestion: 5,
};

function hashOf(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

function seconds(us: number): string {
  return (us / 1_000_000).toFixed(3);
}

function frameAligned(us: number): boolean {
  return Math.round(Math.round(us * FINAL_EDIT_FPS / 1_000_000) * 1_000_000 / FINAL_EDIT_FPS) === us;
}

function overlaps(startUs: number, endUs: number, window: { startUs: number; endUs: number }): boolean {
  return startUs < window.endUs && endUs > window.startUs;
}

function decisionOf(candidate: FormulaLineMatchCandidate): 'eligible' | 'rejected' | 'uncertain' {
  if (candidate.decision === 'eligible' || candidate.decision === 'rejected' || candidate.decision === 'uncertain') return candidate.decision;
  return candidate.eligible ? 'eligible' : 'rejected';
}

/**
 * 构建只读指导模型。输入全部由调用方准备；本函数不读库、不写库、不调模型。
 */
export function buildReviewGuidance(input: ReviewGuidanceInput): ReviewGuidance {
  const assetsById = new Map(input.assets.map(asset => [asset.assetId, asset]));
  const displayNameOf = (assetId: string | null | undefined): string => {
    if (!assetId) return '';
    return assetsById.get(assetId)?.displayName?.trim() || assetId;
  };
  const poolAssetIds = input.assets.filter(asset => asset.inPool).map(asset => asset.assetId);
  const audioPlan = input.audioPlan ?? null;
  const audioClips = audioPlan?.clips ?? [];
  const linkedSourceClipIds = new Set(audioClips.filter(clip => clip.kind === 'source' && clip.linkedVideoClipId)
    .map(clip => clip.linkedVideoClipId!));

  // ---- 可用性：证据缺失或版本不匹配时只返回 unavailable，不猜 ----
  let unavailable: { code: ReviewGuidanceUnavailableCode; reason: string } | null = null;
  if (input.unavailable) unavailable = input.unavailable;
  else if (!input.schedule || !input.schedule.timeline) {
    unavailable = { code: 'schedule_missing', reason: '这一版成片缺少冻结的排片依据，无法核对逐句配镜' };
  } else if (!input.match) {
    unavailable = { code: 'match_missing', reason: '这一版成片没有可绑定的逐句配镜记录，暂不提供推荐' };
  } else if ((input.match.planId && input.match.planId !== input.planId) || !input.match.document?.lines) {
    unavailable = { code: 'match_scope_mismatch', reason: '逐句配镜记录不属于这张成片计划，不能作为本版依据' };
  }
  const available = unavailable === null && input.schedule !== null && input.schedule !== undefined
    && input.match !== null && input.match !== undefined;

  const revisionKey: ReviewGuidanceRevisionKey = {
    outputVersionId: input.outputVersionId,
    editRevision: input.editRevision,
    timelineStageId: input.timelineStageId,
    selectionStageId: input.selectionStageId ?? null,
    matchRevision: available ? input.match!.revision : null,
    matchFingerprint: available ? (input.match!.inputFingerprint || input.match!.document.inputFingerprint || null) : null,
  };

  const base: ReviewGuidance = {
    status: available ? 'available' : 'unavailable',
    reason: available ? null : unavailable!.reason,
    unavailableCode: available ? null : unavailable!.code,
    planId: input.planId,
    outputVersionId: input.outputVersionId,
    editRevision: input.editRevision,
    revisionKey,
    poolAssetIds,
    lines: [],
    markers: [],
    ...(input.cutDecisions && input.cutDecisions.length ? { cutDecisions: input.cutDecisions } : {}),
  };
  if (!available) {
    const earlyCuts = input.cutDecisions?.length ? input.cutDecisions
      : (input.schedule?.timeline && Array.isArray(input.schedule.timeline.cutDecisions) && input.schedule.timeline.cutDecisions.length
        ? input.schedule.timeline.cutDecisions : undefined);
    return { ...base, ...(earlyCuts ? { cutDecisions: earlyCuts } : {}), markers: buildMarkers(input, null, new Map()) };
  }

  const schedule = input.schedule!;
  const match = input.match!;
  const selection = input.selection ?? null;
  const timeline = schedule.timeline;
  const timelineCutDecisions: CutDecision[] = Array.isArray(timeline.cutDecisions) ? timeline.cutDecisions : [];
  if (timelineCutDecisions.length) base.cutDecisions = input.cutDecisions?.length ? input.cutDecisions : timelineCutDecisions;
  const scheduleClips = timeline.clips ?? [];
  const scheduleSounds = timeline.sounds ?? [];
  const clips = input.clips;

  const slotIdByClipId = selection ? scheduleClipSlotIds(selection, schedule) : new Map<string, string>();
  const selectionSlotIds = new Set((selection?.slots ?? []).map(slot => slot.slotId));
  const slotById = new Map((selection?.slots ?? []).map(slot => [slot.slotId, slot]));
  const normalizeSlotId = (clip: ReviewGuidanceClipInput): string | null => {
    const mapped = slotIdByClipId.get(clip.clipId) ?? slotIdByClipId.get(clip.segmentId);
    if (mapped) return mapped;
    return selectionSlotIds.has(clip.segmentId) ? clip.segmentId : null;
  };
  const currentEntries = clips.map(clip => ({ clip, slotId: normalizeSlotId(clip) }));

  // 时间轴级人工改动事实：沿用 describeScheduleFormulaDeviations 的现成结论。
  let deviations: ReturnType<typeof describeScheduleFormulaDeviations> | null = null;
  if (selection) {
    try { deviations = describeScheduleFormulaDeviations(selection, schedule, clips); }
    catch { deviations = null; }
  }
  const lineOfSlot = (slotId: string): number | null => {
    const slot = slotById.get(slotId);
    return slot && Number.isSafeInteger(slot.clipId) ? slot.clipId : null;
  };

  const originalGaps = input.originalShotGaps ?? input.shotGaps;
  const currentClipById = new Map(currentEntries.map(entry => [entry.clip.clipId, entry]));

  // 每句的排片基线 + 覆盖窗口（用于归因人工插入/补镜片段）。
  interface LineLayout {
    lineIndex: number;
    baselineClips: ReviewGuidanceBaselineClip[];
    baselineSounds: ReviewGuidanceBaselineSound[];
    gaps: FormulaShotGap[];
    windows: Array<{ startUs: number; endUs: number }>;
    current: Array<{ clip: ReviewGuidanceClipInput; slotId: string | null }>;
  }
  const layouts = new Map<number, LineLayout>();
  for (const line of match.document.lines) {
    const lineIndex = line.lineIndex;
    const baselineClips: ReviewGuidanceBaselineClip[] = scheduleClips
      .filter(clip => (clip.lineIndexes ?? []).includes(lineIndex))
      .map(clip => ({
        clipId: clip.id, slotId: slotIdByClipId.get(clip.id) ?? null, kind: clip.kind,
        lineIndexes: [...(clip.lineIndexes ?? [])], assetId: clip.assetId, contentFingerprint: clip.contentFingerprint,
        logicalCode: clip.logicalCode, sourceInUs: clip.sourceInUs, sourceOutUs: clip.sourceOutUs,
        timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
        ...(clip.editorialProof ? { editorialProof: clip.editorialProof } : {}),
      }));
    const baselineSounds: ReviewGuidanceBaselineSound[] = scheduleSounds
      .filter(sound => (sound.lineIndexes ?? []).includes(lineIndex))
      .map(sound => {
        const window = sound.lineWindows?.find(item => item.lineIndex === lineIndex);
        const timelineStartUs = window?.timelineStartUs ?? sound.timelineStartUs;
        const timelineEndUs = window?.timelineEndUs ?? sound.timelineEndUs;
        return {
          soundId: sound.id, kind: sound.kind, text: window ? line.text : sound.text,
          logicalCode: sound.logicalCode, assetId: sound.assetId,
          sourceInUs: window ? sound.sourceInUs + timelineStartUs - sound.timelineStartUs : sound.sourceInUs,
          sourceOutUs: window ? sound.sourceInUs + timelineEndUs - sound.timelineStartUs : sound.sourceOutUs,
          timelineStartUs, timelineEndUs, lineIndexes: window ? [lineIndex] : [...(sound.lineIndexes ?? [])],
        };
      });
    const gaps = input.shotGaps.filter(gap => gap.lineIndex === lineIndex);
    const originalLineGaps = originalGaps.filter(gap => gap.lineIndex === lineIndex);
    const windows: Array<{ startUs: number; endUs: number }> = [];
    const addWindow = (startUs: number, endUs: number) => {
      if (Number.isFinite(startUs) && Number.isFinite(endUs) && endUs > startUs) windows.push({ startUs, endUs });
    };
    for (const clip of baselineClips) addWindow(clip.timelineStartUs, clip.timelineEndUs);
    for (const sound of baselineSounds) addWindow(sound.timelineStartUs, sound.timelineEndUs);
    for (const gap of originalLineGaps) addWindow(gap.timelineStartUs, gap.timelineEndUs);
    layouts.set(lineIndex, { lineIndex, baselineClips, baselineSounds, gaps, windows, current: [] });
  }
  // 先按槽位归因（换片/裁切/拆分仍属同句），未归因的插入/补镜片段再按时间窗口归因。
  for (const entry of currentEntries) {
    if (entry.slotId) {
      const lineIndexes = new Set<number>();
      for (const layout of layouts.values()) {
        if (layout.baselineClips.some(clip => clip.slotId === entry.slotId)) lineIndexes.add(layout.lineIndex);
      }
      for (const lineIndex of lineIndexes) layouts.get(lineIndex)!.current.push(entry);
      continue;
    }
    for (const layout of layouts.values()) {
      if (layout.windows.some(window => overlaps(entry.clip.timelineStartUs, entry.clip.timelineEndUs, window))) {
        layout.current.push(entry);
      }
    }
  }

  // 时间轴级改动汇总。
  const changes: ReviewGuidanceChanges = {
    reordered: deviations?.reordered ?? false,
    originalOrder: deviations ? [...deviations.originalOrder] : [],
    actualOrder: deviations ? [...deviations.actualOrder] : [],
    counts: { replaced: 0, trimmed: 0, split: 0, inserted: 0, gapFilled: 0, deleted: 0 },
  };
  const lineModifications = new Map<number, ReviewGuidanceModification[]>();
  const pushModification = (lineIndex: number | null, modification: ReviewGuidanceModification) => {
    if (lineIndex === null) return;
    const list = lineModifications.get(lineIndex) ?? [];
    list.push(modification);
    lineModifications.set(lineIndex, list);
  };
  if (deviations) {
    for (const replaced of deviations.replacedClips) {
      pushModification(lineOfSlot(replaced.slotId), {
        kind: 'replaced', slotId: replaced.slotId,
        before: { originalCode: replaced.originalCode, selectedCode: replaced.selectedCode,
          assetId: replaced.selectedAssetId, contentFingerprint: replaced.selectedFingerprint },
        after: { clipId: replaced.clipId, assetId: replaced.assetId, contentFingerprint: replaced.contentFingerprint, actualCodes: [...replaced.actualCodes] },
      });
    }
    for (const trimmed of deviations.sourceRangeChanges) {
      pushModification(lineOfSlot(trimmed.slotId), {
        kind: 'trimmed', slotId: trimmed.slotId, originalCode: trimmed.originalCode,
        before: { sourceInUs: trimmed.originalRange.sourceInUs, sourceOutUs: trimmed.originalRange.sourceOutUs },
        after: trimmed.actualRanges.map(range => ({ sourceInUs: range.sourceInUs, sourceOutUs: range.sourceOutUs })),
      });
    }
    for (const deleted of deviations.deletedSlots) {
      pushModification(lineOfSlot(deleted.slotId), { kind: 'deleted', slotId: deleted.slotId, originalCode: deleted.originalCode });
    }
    for (const inserted of deviations.insertedClips) {
      const entry = currentClipById.get(inserted.clipId);
      const clip = entry?.clip;
      if (!clip) continue;
      const owners = [...layouts.values()].filter(layout => layout.current.some(item => item.clip.clipId === clip.clipId));
      if (!owners.length) continue;
      for (const owner of owners) {
        const filledGap = originalGaps.find(gap => gap.lineIndex === owner.lineIndex
          && Math.abs(gap.timelineStartUs - clip.timelineStartUs) <= FRAME_US
          && Math.abs(gap.timelineEndUs - clip.timelineEndUs) <= FRAME_US);
        if (filledGap) {
          pushModification(owner.lineIndex, {
            kind: 'gap_filled', gapId: filledGap.gapId, clipId: clip.clipId, assetId: clip.assetId,
            contentFingerprint: clip.contentFingerprint, timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
          });
        } else {
          pushModification(owner.lineIndex, {
            kind: 'inserted', clipId: clip.clipId, assetId: clip.assetId, contentFingerprint: clip.contentFingerprint,
            actualCodes: [...inserted.actualCodes], timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
          });
        }
      }
    }
  }
  // 拆分：同一基线槽位出现多个当前片段（describeSchedule 不含拆分项，按当前片段结构补事实）。
  for (const layout of layouts.values()) {
    const bySlot = new Map<string, ReviewGuidanceClipInput[]>();
    for (const entry of layout.current) {
      if (!entry.slotId) continue;
      bySlot.set(entry.slotId, [...(bySlot.get(entry.slotId) ?? []), entry.clip]);
    }
    for (const [slotId, pieces] of bySlot) {
      const baselinePieces = layout.baselineClips.filter(clip => clip.slotId === slotId);
      if (pieces.length > 1 && baselinePieces.length === 1) {
        pushModification(layout.lineIndex, {
          kind: 'split', slotId,
          before: baselinePieces.map(clip => ({ clipId: clip.clipId, sourceInUs: clip.sourceInUs, sourceOutUs: clip.sourceOutUs })),
          after: pieces.slice().sort((left, right) => left.timelineStartUs - right.timelineStartUs)
            .map(clip => ({ clipId: clip.clipId, sourceInUs: clip.sourceStartUs, sourceOutUs: clip.sourceEndUs })),
        });
      }
    }
  }

  const lines: ReviewGuidanceLine[] = [];
  for (const matchLine of match.document.lines) {
    const layout = layouts.get(matchLine.lineIndex)!;
    const currentClips: ReviewGuidanceCurrentClip[] = layout.current
      .slice().sort((left, right) => left.clip.timelineStartUs - right.clip.timelineStartUs || left.clip.clipId.localeCompare(right.clip.clipId))
      .map(({ clip, slotId }) => ({
        clipId: clip.clipId, segmentId: clip.segmentId, slotId, assetId: clip.assetId,
        displayName: displayNameOf(clip.assetId), ...(clip.formulaSourceId ? { formulaSourceId: clip.formulaSourceId } : {}),
        sourceStartUs: clip.sourceStartUs, sourceEndUs: clip.sourceEndUs,
        timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
        playbackRate: clip.playbackRate ?? 1, locked: clip.locked === true,
        protectedSource: linkedSourceClipIds.has(clip.clipId),
      }));

    const modifications = lineModifications.get(matchLine.lineIndex) ?? [];
    const target = resolveTarget(currentClips, layout.gaps, audioPlan, audioClips);
    const selectedCandidateId = matchLine.candidateId ?? null;
    const candidates: ReviewGuidanceCandidate[] = matchLine.candidates.map(candidate => {
      const asset = assetsById.get(candidate.assetId);
      const pool: ReviewGuidanceCandidatePool = {
        inPool: asset?.inPool === true,
        disabled: asset?.disabled === true,
        excluded: asset?.excluded === true,
        available: Boolean(asset && asset.inPool && !asset.excluded && !asset.disabled && asset.available),
        usableInUs: asset?.usableInUs ?? null,
        usableOutUs: asset?.usableOutUs ?? null,
      };
      const decision = decisionOf(candidate);
      const selected = selectedCandidateId !== null && (candidate.candidateId ?? null) !== null
        ? candidate.candidateId === selectedCandidateId
        : matchLine.assetId === candidate.assetId && matchLine.code === candidate.code;
      const verdict = resolveApply({
        document: match.document, line: matchLine, candidate, decision, pool, asset, target,
        targetClip: currentClips.length === 1 ? currentClips[0]! : null,
        otherClips: clips,
      });
      return {
        candidateId: candidate.candidateId ?? null,
        bindingId: candidate.bindingId ?? null,
        code: candidate.code, assetId: candidate.assetId, displayName: displayNameOf(candidate.assetId) || candidate.sourceName || candidate.assetId,
        sourceName: candidate.sourceName, contentFingerprint: candidate.contentFingerprint, score: candidate.score,
        takeInUs: verdict.window?.inUs ?? candidate.takeInUs, takeOutUs: verdict.window?.outUs ?? candidate.takeOutUs,
        eligible: candidate.eligible === true, decision,
        rejectedReason: candidate.rejectedReason ?? null, reasonCode: candidate.reasonCode ?? null,
        matchedFactIds: [...(candidate.matchedFactIds ?? [])], factIds: [...(candidate.factIds ?? [])],
        selected, pool, applyable: verdict.applyable, notApplyableReason: verdict.reason,
      };
    });

    const lineCutDecisions = timelineCutDecisions.filter(decision => (decision.lineIndexes ?? []).includes(matchLine.lineIndex));
    lines.push({
      lineIndex: matchLine.lineIndex, text: matchLine.text, paragraph: matchLine.paragraph, need: matchLine.need,
      matchStatus: matchLine.status,
      match: {
        status: matchLine.status, code: matchLine.code, assetId: matchLine.assetId,
        assetDisplayName: matchLine.assetId ? displayNameOf(matchLine.assetId) : null,
        score: matchLine.score, takeInUs: matchLine.takeInUs, takeOutUs: matchLine.takeOutUs,
        source: matchLine.source, reason: matchLine.reason, missing: matchLine.missing,
        candidateId: matchLine.candidateId ?? null, bindingId: matchLine.bindingId ?? null,
      },
      currentClips,
      baseline: { clips: layout.baselineClips, sounds: layout.baselineSounds },
      gaps: layout.gaps.map(gap => ({ gapId: gap.gapId, status: gap.status, missing: gap.missing, reason: gap.reason,
        timelineStartUs: gap.timelineStartUs, timelineEndUs: gap.timelineEndUs })),
      modifications, modified: modifications.length > 0,
      orderChanged: changes.reordered, target, candidates,
      ...(lineCutDecisions.length ? { cutDecisions: lineCutDecisions } : {}),
    });
  }
  lines.sort((left, right) => left.lineIndex - right.lineIndex);

  changes.counts = {
    replaced: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'replaced').length, 0),
    trimmed: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'trimmed').length, 0),
    split: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'split').length, 0),
    inserted: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'inserted').length, 0),
    gapFilled: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'gap_filled').length, 0),
    deleted: lines.reduce((sum, line) => sum + line.modifications.filter(item => item.kind === 'deleted').length, 0),
  };

  const anchors = new Map<number, { bodyTimeUs?: number; clipId?: string; gapId?: string }>();
  for (const line of lines) {
    if (line.currentClips[0]) anchors.set(line.lineIndex, { bodyTimeUs: line.currentClips[0].timelineStartUs, clipId: line.currentClips[0].clipId });
    else if (line.gaps[0]) anchors.set(line.lineIndex, { bodyTimeUs: line.gaps[0].timelineStartUs, gapId: line.gaps[0].gapId });
    else if (line.baseline.clips[0]) anchors.set(line.lineIndex, { bodyTimeUs: line.baseline.clips[0].timelineStartUs });
    else if (line.baseline.sounds[0]) anchors.set(line.lineIndex, { bodyTimeUs: line.baseline.sounds[0].timelineStartUs });
  }
  return { ...base, lines, changes, markers: buildMarkers(input, match, anchors) };
}

function resolveTarget(
  currentClips: readonly ReviewGuidanceCurrentClip[],
  gaps: readonly FormulaShotGap[],
  audioPlan: ReviewGuidanceAudioPlanInput | null,
  audioClips: readonly ReviewGuidanceAudioClipInput[],
): ReviewGuidanceLineTarget {
  if (currentClips.length === 0) {
    return gaps.length
      ? { kind: 'gap', applyable: false, reason: '本句当前是缺口，请先补镜，不适用等长一键换片', clipId: null }
      : { kind: 'none', applyable: false, reason: '本句当前没有画面片段，不适用等长一键换片', clipId: null };
  }
  if (currentClips.length > 1) {
    return { kind: 'multiple_clips', applyable: false, reason: '本句画面由多个片段承载（拆分/补镜叠加），不开放整句等长一键换片', clipId: null };
  }
  const clip = currentClips[0]!;
  if (clip.locked) return { kind: 'unknown', applyable: false, clipId: clip.clipId, reason: '目标片段已锁定，请先解锁' };
  if (clip.protectedSource || audioClips.some(sound => sound.kind === 'source' && sound.linkedVideoClipId === clip.clipId)) {
    return { kind: 'protected_source', applyable: false, clipId: clip.clipId,
      reason: '目标片段保留受保护原声（原声/原声+配音口播），不开放一键自动采用，请人工试听核对后替换' };
  }
  if (!audioPlan) {
    return { kind: 'unknown', applyable: false, reason: '缺少当前声音计划，无法确认是否为受保护的配音/静音目标', clipId: clip.clipId };
  }
  const hasNarration = audioClips.some(sound => sound.kind === 'narration'
    && sound.timelineStartUs < clip.timelineEndUs && sound.timelineEndUs > clip.timelineStartUs);
  if ((clip.playbackRate ?? 1) !== 1) {
    return { kind: hasNarration ? 'narration' : 'silent', applyable: false, clipId: clip.clipId,
      reason: `目标片段已变速（${clip.playbackRate}×），不开放等长一键换片` };
  }
  return { kind: hasNarration ? 'narration' : 'silent', applyable: true, reason: null, clipId: clip.clipId };
}

function resolveApply(input: {
  document: FormulaLineMatchDocument;
  line: FormulaLineMatchDocument['lines'][number];
  candidate: FormulaLineMatchCandidate;
  decision: 'eligible' | 'rejected' | 'uncertain';
  pool: ReviewGuidanceCandidatePool;
  asset: ReviewGuidanceAssetFact | undefined;
  target: ReviewGuidanceLineTarget;
  targetClip: ReviewGuidanceCurrentClip | null;
  otherClips: readonly ReviewGuidanceClipInput[];
}): { applyable: boolean; reason: string | null; window?: { inUs: number; outUs: number } } {
  const refuse = (reason: string) => ({ applyable: false, reason });
  const { candidate, decision, pool, asset, target, targetClip, document } = input;
  // 旧版 /1 记录只有编号核验，没有动作/状态证据结论：不推定为已验证，不开放一键自动采用。
  if (document.structureVersion !== 'formula-line-matching/2') {
    return refuse('旧版配镜记录只有编号核验，未包含动作/状态证据结论，请人工核对后采用');
  }
  if (decision !== 'eligible' || candidate.eligible !== true) {
    return refuse(candidate.rejectedReason ?? (decision === 'uncertain' ? '本句候选证据不确定，需人工核对' : '候选未通过本句核验'));
  }
  if (!candidate.policy || candidate.policy.version !== 'take-policy/1') {
    return refuse('候选缺少有效的取段证明策略，不开放一键自动采用');
  }
  if (!pool.inPool) return refuse('该素材已不在当前素材池');
  if (pool.disabled) return refuse('该素材在本批次已标为废片');
  if (pool.excluded) return refuse('该素材已排除出本批次可用池');
  if (pool.available !== true) return refuse('该素材当前来源不可用');
  if (asset?.contentFingerprint && candidate.contentFingerprint && asset.contentFingerprint !== candidate.contentFingerprint) {
    return refuse('该素材内容已变化，与配镜时的原片不一致');
  }
  if (!target.applyable) return refuse(target.reason ?? '当前目标片段不开放一键换片');
  if (!targetClip) return refuse('本句没有唯一的目标片段，不开放等长一键换片');
  if (pool.usableInUs === null || pool.usableOutUs === null) {
    return refuse('该素材当前没有可用的有效片段，不能替换');
  }
  const targetLengthUs = targetClip.sourceEndUs - targetClip.sourceStartUs;
  const occupied = input.otherClips.filter(clip => clip.clipId !== targetClip.clipId && clip.assetId === candidate.assetId)
    .map(clip => ({ inUs: clip.sourceStartUs, outUs: clip.sourceEndUs }));
  const policy = occupied.length
    ? { ...candidate.policy, forbiddenUs: [...candidate.policy.forbiddenUs, ...occupied] } : candidate.policy;
  if (candidate.takeInUs !== null && candidate.takeOutUs !== null && candidate.takeOutUs - candidate.takeInUs === targetLengthUs
    && frameAligned(candidate.takeInUs) && frameAligned(candidate.takeOutUs)
    && candidate.takeInUs >= pool.usableInUs && candidate.takeOutUs <= pool.usableOutUs) {
    const window = { inUs: candidate.takeInUs, outUs: candidate.takeOutUs };
    if (verifyActualClip(policy, window, 'primary').ok) return { applyable: true, reason: null, window };
  }
  const replacement = findReplacementWindow(policy, targetLengthUs, pool.usableInUs, pool.usableOutUs);
  if (!replacement.ok) return refuse(replacement.reason);
  // 直接复用 02 的最终区间复验（在 findReplacementWindow 内逐窗调用），不在这里另写语义规则。
  return { applyable: true, reason: null, window: replacement.window };
}

/**
 * 06 真实可替换性：不把 02 给出的 raw suggested take 当唯一可用窗。
 * 只要能在 25fps 帧对齐下，从 policy 的 allowed 安全窗 ∩ 素材当前有效片段里选出一段
 * 与当前目标 clip 等长的窗口，并且该窗口覆盖 requiredEvidence、避开 forbidden（verifyActualClip 复验），
 * 就代表 04/06 真能这样裁出替换段。
 */
function findReplacementWindow(policy: TakePolicy, targetLengthUs: number, usableInUs: number, usableOutUs: number):
  { ok: true; window: { inUs: number; outUs: number } } | { ok: false; reason: string } {
  if (!(targetLengthUs > 0)) return { ok: false, reason: '目标片段长度无效，不能等长替换' };
  if (!frameAligned(targetLengthUs)) {
    return { ok: false, reason: `目标片段长度 ${seconds(targetLengthUs)} 秒不在 ${FINAL_EDIT_FPS}fps 帧边界上，不能等长替换` };
  }
  if (!(usableOutUs > usableInUs)) return { ok: false, reason: '该素材当前没有可用的有效片段，不能替换' };
  const required = policy.requiredEvidenceUs ?? [];
  const minReqIn = required.length ? Math.min(...required.map(item => item.inUs)) : Number.POSITIVE_INFINITY;
  const maxReqOut = required.length ? Math.max(...required.map(item => item.outUs)) : Number.NEGATIVE_INFINITY;
  if (required.length && maxReqOut - minReqIn > targetLengthUs) {
    return { ok: false, reason: `候选可用安全窗不足以等长替换：必须覆盖的证据窗 ${seconds(minReqIn)}–${seconds(maxReqOut)} 秒已长于目标片段 ${seconds(targetLengthUs)} 秒` };
  }
  let sawUnalignedInterval = false;
  let poolBlocked = false;
  let sawAlignedSlot = false;
  let lastViolation = '';
  for (const allowed of policy.allowedWindowsUs ?? []) {
    // 非帧对齐候选窗口也约束可行起点：起点要在 allowed 内、终点也在 allowed 内，并覆盖全部必要证据。
    const lowerAllowed = Math.max(allowed.inUs, required.length ? maxReqOut - targetLengthUs : Number.NEGATIVE_INFINITY);
    const upperAllowed = Math.min(allowed.outUs - targetLengthUs, required.length ? minReqIn : Number.POSITIVE_INFINITY);
    if (lowerAllowed > upperAllowed) continue;
    const lower = Math.max(lowerAllowed, usableInUs);
    const upper = Math.min(upperAllowed, usableOutUs - targetLengthUs);
    if (lower > upper) { poolBlocked = true; continue; }
    sawUnalignedInterval = true;
    // 25fps 帧对齐起点：帧号必须是整数，终点随等长且帧对齐的目标长度自然对齐。
    const firstFrame = Math.max(0, Math.ceil(lower / FRAME_US - 1e-9));
    const startUs = Math.round(firstFrame * FRAME_US);
    if (startUs > upper + 1e-6) continue;
    const window = { inUs: startUs, outUs: startUs + targetLengthUs };
    if (window.inUs < usableInUs || window.outUs > usableOutUs) continue;
    sawAlignedSlot = true;
    const verification = verifyActualClip(policy, window, 'primary');
    if (verification.ok) return { ok: true, window };
    lastViolation = verification.violations.map(item => item.message).join('；');
    // 同一起点被 forbidden 挡住时，允许窗内后移一个帧再试（直到上限）。
    for (let frame = firstFrame + 1; ; frame += 1) {
      const shifted = { inUs: Math.round(frame * FRAME_US), outUs: Math.round(frame * FRAME_US) + targetLengthUs };
      if (shifted.outUs > usableOutUs || shifted.outUs - targetLengthUs > upper + 1e-6) break;
      const retry = verifyActualClip(policy, shifted, 'primary');
      if (retry.ok) return { ok: true, window: shifted };
      lastViolation = retry.violations.map(item => item.message).join('；');
    }
  }
  if (sawAlignedSlot && lastViolation) {
    return { ok: false, reason: `建议取段未通过最终区间复验：${lastViolation}` };
  }
  if (sawUnalignedInterval) {
    return { ok: false, reason: `候选可用安全窗内没有 ${FINAL_EDIT_FPS}fps 帧对齐的等长起点（帧边界不满足），无法替换` };
  }
  if (poolBlocked) {
    return { ok: false, reason: `候选等长取段超出该素材当前有效片段 ${seconds(usableInUs)}–${seconds(usableOutUs)} 秒，无法替换` };
  }
  return { ok: false, reason: `候选可用安全窗不足，无法覆盖必要证据并等长替换当前目标片段（需 ${seconds(targetLengthUs)} 秒）` };
}

const ADVISORY_KINDS = new Set<ReviewGuidanceAdvisory['kind']>(['action_conflict', 'action_uncertain', 'continuity_risk', 'suggestion']);
const SEMANTIC_CONFLICT_CODES = new Set(['direction_conflict', 'state_conflict', 'location_conflict', 'subject_conflict']);

function buildMarkers(input: ReviewGuidanceInput, boundMatch: ReviewGuidanceMatchInput | null,
  anchors: ReadonlyMap<number, { bodyTimeUs?: number; clipId?: string; gapId?: string }>): ReviewGuidanceMarker[] {
  const markers: ReviewGuidanceMarker[] = [];
  const clipsById = new Map(input.clips.map(clip => [clip.clipId, clip]));
  const cuesById = new Map((input.subtitleCues ?? []).map(cue => [cue.id, cue]));
  const soundsById = new Map((input.audioPlan?.clips ?? []).map(sound => [sound.id, sound]));
  const resolveTime = (issue: BatchReviewIssue): number | undefined => {
    if (typeof issue.bodyTimeUs === 'number' && Number.isFinite(issue.bodyTimeUs)) return issue.bodyTimeUs;
    if (issue.clipId) {
      const clip = clipsById.get(issue.clipId);
      if (clip) return clip.timelineStartUs;
    }
    if (issue.cueId) {
      const cue = cuesById.get(issue.cueId);
      if (cue) return cue.startUs;
    }
    if (issue.soundId) {
      const sound = soundsById.get(issue.soundId);
      if (sound) return sound.timelineStartUs;
    }
    return undefined;
  };

  // 自检：只引用已有 reviewContext issues 的原字段与位置，绝不重新判定或改写 issues。
  for (const issue of input.issues) {
    if (issue.kind !== 'self_check') continue;
    const level: ReviewGuidanceMarkerLevel = issue.tone === 'red' ? 'red' : issue.tone === 'gray' ? 'gray' : 'yellow';
    const fingerprint = issue.evidenceHash ?? hashOf({ code: issue.code ?? null, message: issue.message,
      bodyTimeUs: issue.bodyTimeUs ?? null, clipId: issue.clipId ?? null, cueId: issue.cueId ?? null, soundId: issue.soundId ?? null });
    const bodyTimeUs = resolveTime(issue);
    markers.push({
      id: `self_check:${issue.code ?? 'issue'}:${fingerprint.replace(/^sha256:/, '').slice(0, 16)}`,
      kind: 'self_check', level, message: issue.message,
      ...(bodyTimeUs !== undefined ? { bodyTimeUs } : {}),
      ...(issue.clipId ? { clipId: issue.clipId } : {}),
      ...(issue.cueId ? { cueId: issue.cueId } : {}),
      ...(issue.soundId ? { soundId: issue.soundId } : {}),
      ...(issue.lineIndex !== undefined ? { lineIndex: issue.lineIndex } : {}),
      ...(issue.evidenceHash ? { evidenceHash: issue.evidenceHash } : {}),
      ...(issue.code ? { code: issue.code } : {}),
      source: 'reviewContext',
    });
  }

  // 缺口：直接来自 shotGaps（已成片占位），不新造缺口。
  for (const gap of input.shotGaps) {
    markers.push({
      id: `gap:${gap.gapId}`, kind: 'gap', level: 'gap',
      message: gap.missing ? `第 ${gap.lineIndex + 1} 句缺画面：${gap.missing}` : `第 ${gap.lineIndex + 1} 句待补镜：${gap.reason || gap.text}`,
      bodyTimeUs: gap.timelineStartUs, gapId: gap.gapId, lineIndex: gap.lineIndex, source: 'shotGaps',
    });
  }

  // 02 统一判断带来的动作/状态冲突或不确定：只在逐句记录已给出原因时出现，仅 info，不阻断。
  if (boundMatch) {
    for (const line of boundMatch.document.lines) {
      if (line.status === 'matched') continue;
      const anchor = anchors.get(line.lineIndex) ?? {};
      const conflicts = line.candidates.filter(candidate => candidate.decision === 'rejected'
        && candidate.reasonCode && SEMANTIC_CONFLICT_CODES.has(candidate.reasonCode));
      if (conflicts.length) {
        const reasons = [...new Set(conflicts.map(candidate => candidate.rejectedReason).filter((value): value is string => Boolean(value)))];
        markers.push({
          id: `action_conflict:line:${line.lineIndex}`, kind: 'action_conflict', level: 'info',
          message: `第 ${line.lineIndex + 1} 句已有候选因动作/状态/位置冲突被淘汰：${reasons.join('；') || '见候选落选原因'}`,
          lineIndex: line.lineIndex, ...anchor,
          evidenceHash: hashOf(conflicts.map(candidate => ({ candidateId: candidate.candidateId ?? null, assetId: candidate.assetId,
            decision: candidate.decision ?? null, reasonCode: candidate.reasonCode ?? null, rejectedReason: candidate.rejectedReason ?? null }))),
          source: 'line_matching',
        });
      }
      const uncertain = line.candidates.filter(candidate => candidate.decision === 'uncertain');
      if (uncertain.length) {
        const reasons = [...new Set(uncertain.map(candidate => candidate.rejectedReason).filter((value): value is string => Boolean(value)))];
        markers.push({
          id: `action_uncertain:line:${line.lineIndex}`, kind: 'action_uncertain', level: 'info',
          message: `第 ${line.lineIndex + 1} 句候选证据不确定：${reasons.join('；') || '证据不足'}`,
          lineIndex: line.lineIndex, ...anchor,
          evidenceHash: hashOf(uncertain.map(candidate => ({ candidateId: candidate.candidateId ?? null, assetId: candidate.assetId,
            decision: candidate.decision ?? null, reasonCode: candidate.reasonCode ?? null, rejectedReason: candidate.rejectedReason ?? null }))),
          source: 'line_matching',
        });
      }
    }
  }

  // 仅来自 04/共享建议输入（当前没有就完全省略 continuity_risk / suggestion）。
  for (const [index, advisory] of (input.advisories ?? []).entries()) {
    if (!advisory || !ADVISORY_KINDS.has(advisory.kind) || typeof advisory.message !== 'string' || !advisory.message.trim()) continue;
    const anchor = advisory.lineIndex !== undefined ? anchors.get(advisory.lineIndex) ?? {} : {};
    const id = advisory.id ?? `${advisory.kind}:${advisory.lineIndex ?? ''}:${advisory.bodyTimeUs ?? ''}:${(advisory.evidenceHash ?? hashOf(advisory.message)).replace(/^sha256:/, '').slice(0, 16)}:${index}`;
    markers.push({
      id, kind: advisory.kind, level: advisory.level ?? (advisory.kind === 'suggestion' ? 'advice' : 'info'),
      message: advisory.message,
      ...(advisory.bodyTimeUs !== undefined ? { bodyTimeUs: advisory.bodyTimeUs }
        : anchor.bodyTimeUs !== undefined ? { bodyTimeUs: anchor.bodyTimeUs } : {}),
      ...(advisory.clipId ? { clipId: advisory.clipId } : anchor.clipId ? { clipId: anchor.clipId } : {}),
      ...(advisory.gapId ? { gapId: advisory.gapId } : anchor.gapId ? { gapId: anchor.gapId } : {}),
      ...(advisory.cueId ? { cueId: advisory.cueId } : {}),
      ...(advisory.soundId ? { soundId: advisory.soundId } : {}),
      ...(advisory.lineIndex !== undefined ? { lineIndex: advisory.lineIndex } : {}),
      ...(advisory.evidenceHash ? { evidenceHash: advisory.evidenceHash } : {}),
      source: advisory.source ?? 'advisory',
    });
  }

  // 稳定排序 + 稳定去重 id（相同 id 保留首次出现，追加 #n 保证 DOM key 唯一）。
  markers.sort((left, right) => {
    const leftTime = left.bodyTimeUs ?? Number.POSITIVE_INFINITY;
    const rightTime = right.bodyTimeUs ?? Number.POSITIVE_INFINITY;
    return leftTime - rightTime || MARKER_KIND_ORDER[left.kind] - MARKER_KIND_ORDER[right.kind] || left.id.localeCompare(right.id);
  });
  const seen = new Map<string, number>();
  return markers.map(marker => {
    const count = seen.get(marker.id) ?? 0;
    seen.set(marker.id, count + 1);
    return count === 0 ? marker : { ...marker, id: `${marker.id}#${count + 1}` };
  });
}
