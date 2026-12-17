/**
 * 06 审片配镜辅助 UI：纯状态/投影/导航规则（无 React、无 DB、无写库）。
 *
 * 供素材池「智能推荐」、右侧「配镜核对」、A/B 同声预演与时间轴问题标记共同消费。
 * 所有结论只来自后端 `guidance` 与当前 arrangement；过期/不可用只提示重新打开，
 * 绝不自动覆盖新编辑，也不把建议写入 reviewContext / issueSetHash。
 */
import type { BatchOutputClipEditView } from '@/lib/live-mixcut/output-arrangement';
import type {
  ReviewGuidance, ReviewGuidanceCandidate, ReviewGuidanceLine, ReviewGuidanceMarker,
  ReviewGuidanceMarkerKind, ReviewGuidanceMarkerLevel, ReviewGuidanceModification,
  ReviewGuidanceRevisionKey, ReviewGuidanceTargetKind,
} from '@/lib/live-mixcut/formula/review-guidance';
import type { InspectorTab, SelectionTarget } from './types';

// ---------------------------------------------------------------------------
// 配镜上下文 / 素材池智能推荐 / 搜索
// ---------------------------------------------------------------------------

export type PoolViewMode = 'all' | 'recommended';

export interface PoolRecommendationEntry {
  assetId: string;
  candidateId: string | null;
  code: string;
  displayName: string;
  decision: 'eligible' | 'rejected' | 'uncertain';
  recommended: boolean;
  score: number;
  takeInUs: number | null;
  takeOutUs: number | null;
  /** 落选/不确定原因；合格候选为 null（不编造赢因）。 */
  reason: string | null;
  applyable: boolean;
  notApplyableReason: string | null;
  selected: boolean;
  candidateCount: number;
}

export interface PoolRecommendationContext {
  planId: string;
  lineIndex: number;
  text: string;
  need: ReviewGuidanceLine['need'];
  target: ReviewGuidanceLine['target'];
  matchReason: string;
  matchCode: string | null;
  matchAssetId: string | null;
  entriesByAssetId: Record<string, PoolRecommendationEntry>;
  codesByAssetId: Record<string, string[]>;
  /** 合格（decision=eligible）候选涉及素材，按可应用优先、分数降序、原候选顺序。 */
  recommendedAssetIds: string[];
}

export type PoolRecommendationState =
  | { status: 'ready'; context: PoolRecommendationContext }
  | { status: 'unavailable'; reason: string }
  | { status: 'no-context'; reason: string }
  | { status: 'no-candidates'; reason: string; lineIndex: number; text: string };

const DECISION_LABEL: Record<PoolRecommendationEntry['decision'], string> = {
  eligible: '推荐', uncertain: '不确定', rejected: '落选',
};

export function poolDecisionLabel(decision: PoolRecommendationEntry['decision']): string {
  return DECISION_LABEL[decision];
}

/** 由选中镜头/缺口映射到 guidance 行；找不到不猜。 */
export function guidanceLineForSelection(
  guidance: ReviewGuidance | null | undefined,
  selection: SelectionTarget | null | undefined,
): ReviewGuidanceLine | null {
  if (!guidance || guidance.status !== 'available' || !selection || selection.planId !== guidance.planId) return null;
  if (selection.kind === 'clip' && selection.clipId) {
    const clipId = selection.clipId;
    return guidance.lines.find(line => line.currentClips.some(clip => clip.clipId === clipId)
      || line.baseline.clips.some(clip => clip.clipId === clipId)
      || line.modifications.some(mod => (mod.kind === 'inserted' || mod.kind === 'gap_filled') && mod.clipId === clipId)) ?? null;
  }
  if (selection.kind === 'gap' && selection.gapId) {
    const gapId = selection.gapId;
    return guidance.lines.find(line => line.gaps.some(gap => gap.gapId === gapId)) ?? null;
  }
  return null;
}

/** 时间点所在句：当前片段窗口优先，其次该版排片窗口。 */
export function guidanceLineAtTime(
  guidance: ReviewGuidance | null | undefined,
  bodyTimeUs: number | null | undefined,
): ReviewGuidanceLine | null {
  if (!guidance || guidance.status !== 'available' || typeof bodyTimeUs !== 'number' || !Number.isFinite(bodyTimeUs)) return null;
  const inWindow = (startUs: number, endUs: number) => bodyTimeUs >= startUs && bodyTimeUs < endUs;
  const current = guidance.lines.find(line => line.currentClips.some(clip => inWindow(clip.timelineStartUs, clip.timelineEndUs)));
  if (current) return current;
  return guidance.lines.find(line => line.baseline.clips.some(clip => inWindow(clip.timelineStartUs, clip.timelineEndUs))
    || line.baseline.sounds.some(sound => inWindow(sound.timelineStartUs, sound.timelineEndUs))) ?? null;
}

function buildPoolRecommendationContext(planId: string, line: ReviewGuidanceLine): PoolRecommendationContext {
  const ordered = line.candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => {
      const rank = (decision: ReviewGuidanceCandidate['decision']) => (decision === 'eligible' ? 0 : decision === 'uncertain' ? 1 : 2);
      const byDecision = rank(left.candidate.decision) - rank(right.candidate.decision);
      if (byDecision !== 0) return byDecision;
      if (left.candidate.decision === 'eligible') {
        const byApplyable = Number(right.candidate.applyable) - Number(left.candidate.applyable);
        if (byApplyable !== 0) return byApplyable;
      }
      const byScore = right.candidate.score - left.candidate.score;
      return byScore !== 0 ? byScore : left.index - right.index;
    });
  const countsByAsset = new Map<string, number>();
  const codesByAssetId: Record<string, string[]> = {};
  for (const candidate of line.candidates) {
    countsByAsset.set(candidate.assetId, (countsByAsset.get(candidate.assetId) ?? 0) + 1);
    const codes = codesByAssetId[candidate.assetId] ?? [];
    if (candidate.code && !codes.includes(candidate.code)) codes.push(candidate.code);
    codesByAssetId[candidate.assetId] = codes;
  }
  const entriesByAssetId: Record<string, PoolRecommendationEntry> = {};
  const recommendedAssetIds: string[] = [];
  for (const { candidate } of ordered) {
    if (entriesByAssetId[candidate.assetId]) continue;
    const reason = candidate.rejectedReason
      ?? (candidate.decision === 'uncertain' ? '候选证据不确定，需人工核对' : null);
    entriesByAssetId[candidate.assetId] = {
      assetId: candidate.assetId,
      candidateId: candidate.candidateId,
      code: candidate.code,
      displayName: candidate.displayName,
      decision: candidate.decision,
      recommended: candidate.decision === 'eligible',
      score: candidate.score,
      takeInUs: candidate.takeInUs,
      takeOutUs: candidate.takeOutUs,
      reason,
      applyable: candidate.applyable,
      notApplyableReason: candidate.notApplyableReason,
      selected: candidate.selected,
      candidateCount: countsByAsset.get(candidate.assetId) ?? 1,
    };
  }
  for (const { candidate } of ordered) {
    if (candidate.decision !== 'eligible') continue;
    if (!recommendedAssetIds.includes(candidate.assetId)) recommendedAssetIds.push(candidate.assetId);
  }
  return {
    planId,
    lineIndex: line.lineIndex,
    text: line.text,
    need: line.need,
    target: line.target,
    matchReason: line.match.reason,
    matchCode: line.match.code,
    matchAssetId: line.match.assetId,
    entriesByAssetId,
    codesByAssetId,
    recommendedAssetIds,
  };
}

/**
 * 父组件按当前成片/选中镜头或缺镜句计算素材池推荐上下文。
 * 优先级：选中映射到的句 → fallbackLineIndex（例如点击了无镜头映射的问题标记）→ 无上下文。
 */
export function resolvePoolRecommendation(
  guidance: ReviewGuidance | null | undefined,
  selection: SelectionTarget | null | undefined,
  selectedPlanId: string | null | undefined,
  fallbackLineIndex: number | null = null,
): PoolRecommendationState {
  if (!selectedPlanId) {
    return { status: 'no-context', reason: '请先选择一条成片，再选中镜头或缺镜句查看智能推荐。' };
  }
  if (!guidance) {
    return { status: 'unavailable', reason: '这一版成片暂无配镜依据，仍可浏览全部素材并手动剪辑。' };
  }
  if (guidance.planId !== selectedPlanId) {
    return { status: 'unavailable', reason: '配镜依据与当前成片不一致，仍可浏览全部素材并手动剪辑。' };
  }
  if (guidance.status !== 'available') {
    return { status: 'unavailable', reason: guidance.reason || '这一版成片暂无可用的配镜依据，仍可浏览全部素材并手动剪辑。' };
  }
  const line = guidanceLineForSelection(guidance, selection)
    ?? (fallbackLineIndex !== null ? guidance.lines.find(item => item.lineIndex === fallbackLineIndex) ?? null : null);
  if (!line) {
    return { status: 'no-context', reason: '选中镜头或缺镜句后可查看智能推荐；仍可浏览全部素材并手动剪辑。' };
  }
  if (!line.candidates.length) {
    return {
      status: 'no-candidates', lineIndex: line.lineIndex, text: line.text,
      reason: '本句暂无配镜候选，仍可浏览全部素材并手动核对换镜。',
    };
  }
  return { status: 'ready', context: buildPoolRecommendationContext(guidance.planId, line) };
}

export interface PoolSearchAsset {
  assetId: string;
  displayName: string;
}

/** 素材池纯 UI 搜索：名称、内部编号与当前句候选的 M 编号，多个空格分词全部命中。 */
export function matchesPoolSearch(asset: PoolSearchAsset, query: string, extraTerms: readonly string[] = []): boolean {
  const tokens = (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = [asset.displayName ?? '', asset.assetId ?? '', ...extraTerms].join('\n').toLowerCase();
  return tokens.every(token => haystack.includes(token));
}

export function filterPoolAssetsBySearch<T extends PoolSearchAsset>(
  assets: readonly T[],
  query: string,
  extraByAssetId?: Record<string, readonly string[]> | null,
): T[] {
  if (!(query ?? '').trim()) return [...assets];
  return assets.filter(asset => matchesPoolSearch(asset, query, extraByAssetId?.[asset.assetId] ?? []));
}

/** 推荐模式只改变排序：合格优先（可应用优先、分数降序），其次不确定、落选、未在候选；同组保持原顺序。 */
export function sortPoolAssetsByRecommendation<T extends { assetId: string }>(
  assets: readonly T[],
  context: PoolRecommendationContext | null | undefined,
): T[] {
  if (!context) return [...assets];
  const weighted = assets.map((asset, index) => ({ asset, index }));
  weighted.sort((left, right) => {
    const leftEntry = context.entriesByAssetId[left.asset.assetId];
    const rightEntry = context.entriesByAssetId[right.asset.assetId];
    const group = (entry: PoolRecommendationEntry | undefined) => {
      if (!entry) return 3;
      return entry.decision === 'eligible' ? 0 : entry.decision === 'uncertain' ? 1 : 2;
    };
    const byGroup = group(leftEntry) - group(rightEntry);
    if (byGroup !== 0) return byGroup;
    if (!leftEntry || !rightEntry) return left.index - right.index;
    if (leftEntry.decision === 'eligible' && rightEntry.decision === 'eligible') {
      const byApplyable = Number(rightEntry.applyable) - Number(leftEntry.applyable);
      if (byApplyable !== 0) return byApplyable;
    }
    const byScore = rightEntry.score - leftEntry.score;
    return byScore !== 0 ? byScore : left.index - right.index;
  });
  return weighted.map(item => item.asset);
}

// ---------------------------------------------------------------------------
// A/B 同声预演草稿与采用校验
// ---------------------------------------------------------------------------

export type MatchSide = 'current' | 'candidate';
export type MatchReturnTab = Exclude<InspectorTab, 'match'>;

export const MATCH_EXPIRED_MESSAGE = '画面已被修改，请重新打开推荐。';

export interface MatchDraft {
  planId: string;
  outputVersionId: string | null;
  editRevision: number;
  revisionKey: ReviewGuidanceRevisionKey;
  lineIndex: number;
  targetClipId: string;
  targetKind: ReviewGuidanceTargetKind;
  candidateId: string | null;
  candidateAssetId: string;
  candidateCode: string;
  candidateDisplayName: string;
  candidateContentFingerprint: string;
  candidateScore: number;
  candidateTakeInUs: number;
  candidateTakeOutUs: number;
  side: MatchSide;
  savedPlayheadSec: number;
  savedSelection: SelectionTarget | null;
  returnTab: MatchReturnTab;
}

export interface MatchCandidateKeyInput {
  candidateId: string | null;
  assetId: string;
  code: string;
  takeInUs: number | null;
  takeOutUs: number | null;
}

export function guidanceCandidateKey(candidate: MatchCandidateKeyInput): string {
  if (candidate.candidateId) return `id:${candidate.candidateId}`;
  return `asset:${candidate.assetId}|code:${candidate.code}|in:${candidate.takeInUs ?? 'null'}|out:${candidate.takeOutUs ?? 'null'}`;
}

export function matchDraftCandidateKey(draft: Pick<MatchDraft, 'candidateId' | 'candidateAssetId' | 'candidateCode' | 'candidateTakeInUs' | 'candidateTakeOutUs'>): string {
  return guidanceCandidateKey({
    candidateId: draft.candidateId, assetId: draft.candidateAssetId, code: draft.candidateCode,
    takeInUs: draft.candidateTakeInUs, takeOutUs: draft.candidateTakeOutUs,
  });
}

export function findGuidanceCandidate(line: ReviewGuidanceLine, draft: Pick<MatchDraft, 'candidateId' | 'candidateAssetId' | 'candidateCode' | 'candidateTakeInUs' | 'candidateTakeOutUs'>): ReviewGuidanceCandidate | null {
  const key = matchDraftCandidateKey(draft);
  return line.candidates.find(candidate => guidanceCandidateKey(candidate) === key) ?? null;
}

export function sameGuidanceRevisionKey(left: ReviewGuidanceRevisionKey | null | undefined, right: ReviewGuidanceRevisionKey | null | undefined): boolean {
  if (!left || !right) return false;
  return left.outputVersionId === right.outputVersionId
    && left.editRevision === right.editRevision
    && left.timelineStageId === right.timelineStageId
    && left.selectionStageId === right.selectionStageId
    && left.matchRevision === right.matchRevision
    && left.matchFingerprint === right.matchFingerprint;
}

export type MatchAdoptionResolution =
  | {
    ok: true; planId: string; line: ReviewGuidanceLine; candidate: ReviewGuidanceCandidate;
    target: ReviewGuidanceLine['target']; arrangement: BatchOutputClipEditView;
  }
  | { ok: false; code: 'expired' | 'unavailable' | 'not-applyable'; reason: string };

/**
 * 采用前校验：草稿 token 必须与当前 arrangement 完全一致，目标仍唯一位于该句且为配音/静音等长画面，
 * 候选仍合格可应用；任何变化都返回可读原因，调用方只提示重新打开，不自动套用旧候选。
 */
export function resolveMatchAdoption(
  draft: MatchDraft | null | undefined,
  arrangement: BatchOutputClipEditView | null | undefined,
): MatchAdoptionResolution {
  if (!draft || !arrangement) return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  if (arrangement.planId !== draft.planId || arrangement.outputVersionId !== draft.outputVersionId
    || arrangement.editRevision !== draft.editRevision) {
    return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  }
  const guidance = arrangement.guidance;
  if (!guidance || guidance.planId !== draft.planId) return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  if (!sameGuidanceRevisionKey(guidance.revisionKey, draft.revisionKey)) {
    return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  }
  if (guidance.status !== 'available') {
    return { ok: false, code: 'unavailable', reason: guidance.reason || '这一版成片的配镜依据暂不可用，请重新打开推荐核对。' };
  }
  const line = guidance.lines.find(item => item.lineIndex === draft.lineIndex);
  if (!line) return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  const target = line.target;
  const targetClip = line.currentClips.find(clip => clip.clipId === draft.targetClipId) ?? null;
  if (!targetClip || line.currentClips.length !== 1 || target.clipId !== draft.targetClipId) {
    return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  }
  const candidate = findGuidanceCandidate(line, draft);
  if (!candidate) {
    return { ok: false, code: 'expired', reason: '这条候选已不在当前推荐中，请重新打开推荐核对。' };
  }
  if (!target.applyable) {
    return { ok: false, code: 'not-applyable', reason: target.reason || '当前目标片段不开放一键同声采用，请人工核对。' };
  }
  if (target.kind !== 'narration' && target.kind !== 'silent') {
    return { ok: false, code: 'not-applyable', reason: target.reason || '只有配音画面或静音画面可等长同声采用。' };
  }
  if (targetClip.protectedSource || (targetClip.playbackRate ?? 1) !== 1) {
    return { ok: false, code: 'not-applyable', reason: '目标片段保留受保护原声或已变速，不开放一键同声采用。' };
  }
  if (candidate.decision !== 'eligible' || candidate.eligible !== true || candidate.applyable !== true) {
    return {
      ok: false, code: 'not-applyable',
      reason: candidate.notApplyableReason || candidate.rejectedReason || '候选未通过本句核验，不开放一键同声采用。',
    };
  }
  if (candidate.takeInUs === null || candidate.takeOutUs === null || candidate.takeOutUs <= candidate.takeInUs) {
    return { ok: false, code: 'not-applyable', reason: '候选没有可用的建议取段，不开放一键同声采用。' };
  }
  if (candidate.takeInUs !== draft.candidateTakeInUs || candidate.takeOutUs !== draft.candidateTakeOutUs) {
    return { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE };
  }
  const targetLengthUs = targetClip.sourceEndUs - targetClip.sourceStartUs;
  if (candidate.takeOutUs - candidate.takeInUs !== targetLengthUs) {
    return { ok: false, code: 'not-applyable', reason: candidate.notApplyableReason || '建议取段与目标片段不等长，不能等长替换。' };
  }
  return { ok: true, planId: draft.planId, line, candidate, target, arrangement };
}

export function matchDraftExpiryReason(draft: MatchDraft | null | undefined, arrangement: BatchOutputClipEditView | null | undefined): string | null {
  if (!draft) return null;
  const resolved = resolveMatchAdoption(draft, arrangement);
  return resolved.ok ? null : resolved.reason;
}

export interface BuildMatchDraftInput {
  lineIndex: number;
  candidate: MatchCandidateKeyInput & { displayName?: string };
  savedPlayheadSec: number;
  savedSelection: SelectionTarget | null;
  returnTab: MatchReturnTab;
  side?: MatchSide;
}

export type BuildMatchDraftResult = { ok: true; draft: MatchDraft } | { ok: false; reason: string };

export function buildMatchDraft(
  arrangement: BatchOutputClipEditView | null | undefined,
  input: BuildMatchDraftInput,
): BuildMatchDraftResult {
  if (!arrangement) return { ok: false, reason: '成片尚未读取完成，请稍后再试。' };
  const guidance = arrangement.guidance;
  if (!guidance) return { ok: false, reason: '这一版成片暂无配镜依据，仍可手动核对与编辑。' };
  if (guidance.status !== 'available') return { ok: false, reason: guidance.reason || '配镜依据暂不可用，仍可手动编辑。' };
  const line = guidance.lines.find(item => item.lineIndex === input.lineIndex);
  if (!line) return { ok: false, reason: '当前句不在配镜依据中，请重新选择。' };
  const key = guidanceCandidateKey(input.candidate);
  const candidate = line.candidates.find(item => guidanceCandidateKey(item) === key);
  if (!candidate) return { ok: false, reason: '候选已变化，请重新打开推荐。' };
  if (candidate.takeInUs === null || candidate.takeOutUs === null || candidate.takeOutUs <= candidate.takeInUs) {
    return { ok: false, reason: candidate.rejectedReason || candidate.notApplyableReason || '该候选没有可用的建议取段，不开放试听。' };
  }
  if (!line.target.clipId) return { ok: false, reason: line.target.reason || '本句没有唯一目标片段，不开放 A/B 试听。' };
  const draft: MatchDraft = {
    planId: arrangement.planId,
    outputVersionId: arrangement.outputVersionId,
    editRevision: arrangement.editRevision,
    revisionKey: { ...guidance.revisionKey },
    lineIndex: line.lineIndex,
    targetClipId: line.target.clipId,
    targetKind: line.target.kind,
    candidateId: candidate.candidateId,
    candidateAssetId: candidate.assetId,
    candidateCode: candidate.code,
    candidateDisplayName: candidate.displayName || candidate.sourceName || candidate.assetId,
    candidateContentFingerprint: candidate.contentFingerprint,
    candidateScore: candidate.score,
    candidateTakeInUs: candidate.takeInUs,
    candidateTakeOutUs: candidate.takeOutUs,
    side: input.side ?? 'candidate',
    savedPlayheadSec: input.savedPlayheadSec,
    savedSelection: input.savedSelection ? { ...input.savedSelection } : null,
    returnTab: input.returnTab,
  };
  const resolved = resolveMatchAdoption(draft, arrangement);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  return { ok: true, draft };
}

/** 预演 B 时只覆盖目标 clip 的画面来源与取段；A（current）返回 null 使用当前成片。 */
export function matchPreviewOverride(
  draft: Pick<MatchDraft, 'side' | 'targetClipId' | 'candidateAssetId' | 'candidateTakeInUs' | 'candidateTakeOutUs'> | null | undefined,
): { clipId: string; assetId: string; sourceStartUs: number; sourceEndUs: number } | null {
  if (!draft || draft.side !== 'candidate') return null;
  return {
    clipId: draft.targetClipId,
    assetId: draft.candidateAssetId,
    sourceStartUs: draft.candidateTakeInUs,
    sourceEndUs: draft.candidateTakeOutUs,
  };
}

export interface PreviewComparisonOverride {
  clipId: string;
  assetId: string;
  sourceStartUs: number;
  sourceEndUs: number;
}

/** 仅生成临时预览片段：不改 timeline 起止/其它片段，不写回 arrangement。 */
export function applyPreviewComparison<T extends { clipId: string; assetId: string; sourceStartUs: number; sourceEndUs: number }>(
  clips: readonly T[],
  override: PreviewComparisonOverride | null | undefined,
): T[] {
  if (!override) return [...clips];
  return clips.map(clip => clip.clipId === override.clipId
    ? { ...clip, assetId: override.assetId, sourceStartUs: override.sourceStartUs, sourceEndUs: override.sourceEndUs }
    : clip);
}

// ---------------------------------------------------------------------------
// 时间轴问题标记聚合/定位
// ---------------------------------------------------------------------------

const LEVEL_WEIGHT: Record<ReviewGuidanceMarkerLevel, number> = {
  red: 6, gap: 5, yellow: 4, info: 3, advice: 2, gray: 1,
};
const KIND_ORDER: Record<ReviewGuidanceMarkerKind, number> = {
  gap: 0, self_check: 1, action_conflict: 2, action_uncertain: 3, continuity_risk: 4, suggestion: 5,
};

export interface GuidanceMarkerCluster {
  id: string;
  bodyTimeUs: number;
  leftPx: number;
  count: number;
  level: ReviewGuidanceMarkerLevel;
  kind: ReviewGuidanceMarkerKind;
  title: string;
  markers: ReviewGuidanceMarker[];
}

export interface GuidanceMarkerLayout {
  clusters: GuidanceMarkerCluster[];
  untimed: ReviewGuidanceMarker[];
  minGapPx: number;
}

/**
 * 按 bodyTimeUs × zoom 定位并聚合相邻标记（默认 14px 内合为一个数字 pin）。
 * 无有效 bodyTimeUs 的标记不强行造时间，放入 untimed 由核对面板/问题入口列出。
 */
export function layoutGuidanceMarkers(
  markers: readonly ReviewGuidanceMarker[] | null | undefined,
  zoom: number,
  minGapPx = 14,
): GuidanceMarkerLayout {
  const list = markers ?? [];
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 0;
  const safeGap = Number.isFinite(minGapPx) && minGapPx >= 0 ? minGapPx : 14;
  const untimed: ReviewGuidanceMarker[] = [];
  const timed: Array<{ marker: ReviewGuidanceMarker; bodyTimeUs: number; index: number }> = [];
  list.forEach((marker, index) => {
    if (typeof marker.bodyTimeUs === 'number' && Number.isFinite(marker.bodyTimeUs) && marker.bodyTimeUs >= 0) {
      timed.push({ marker, bodyTimeUs: marker.bodyTimeUs, index });
    } else {
      untimed.push(marker);
    }
  });
  timed.sort((left, right) => left.bodyTimeUs - right.bodyTimeUs
    || KIND_ORDER[left.marker.kind] - KIND_ORDER[right.marker.kind]
    || left.index - right.index);
  const clusters: GuidanceMarkerCluster[] = [];
  let current: typeof timed = [];
  const flush = () => {
    if (!current.length) return;
    let dominant = current[0].marker;
    for (const item of current) {
      const candidate = item.marker;
      const weightDiff = LEVEL_WEIGHT[candidate.level] - LEVEL_WEIGHT[dominant.level];
      if (weightDiff > 0 || (weightDiff === 0 && KIND_ORDER[candidate.kind] < KIND_ORDER[dominant.kind])) dominant = candidate;
    }
    const markerList = current.map(item => item.marker);
    const first = current[0];
    clusters.push({
      id: first.marker.id,
      bodyTimeUs: first.bodyTimeUs,
      leftPx: first.bodyTimeUs / 1_000_000 * safeZoom,
      count: current.length,
      level: dominant.level,
      kind: dominant.kind,
      title: markerList.length === 1 ? markerList[0].message : `${markerList.length} 条提醒：${markerList.map(item => item.message).join('；')}`,
      markers: markerList,
    });
    current = [];
  };
  for (const item of timed) {
    const itemPx = item.bodyTimeUs / 1_000_000 * safeZoom;
    if (current.length && itemPx - current[0].bodyTimeUs / 1_000_000 * safeZoom > safeGap) flush();
    current.push(item);
  }
  flush();
  return { clusters, untimed, minGapPx: safeGap };
}

export interface GuidanceMarkerNavigation {
  planId: string;
  lineIndex: number | null;
  selection: SelectionTarget | null;
  seekSec: number | null;
}

function finiteTimeUs(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 点击问题标记的统一导航计划：选中成片/片段或缺口、seek 到问题时段并定位对应句。 */
export function resolveMarkerNavigation(
  planId: string,
  marker: ReviewGuidanceMarker,
  arrangement: BatchOutputClipEditView | null | undefined,
  guidance?: ReviewGuidance | null,
): GuidanceMarkerNavigation {
  let selection: SelectionTarget | null = null;
  let fallbackTimeUs: number | null = finiteTimeUs(marker.bodyTimeUs);
  if (marker.gapId) {
    selection = { planId, kind: 'gap', gapId: marker.gapId };
    const gap = arrangement?.shotGaps.find(item => item.gapId === marker.gapId);
    if (fallbackTimeUs === null && gap) fallbackTimeUs = gap.timelineStartUs;
  } else if (marker.clipId) {
    selection = { planId, kind: 'clip', clipId: marker.clipId };
    const clip = arrangement?.clips.find(item => item.clipId === marker.clipId);
    if (fallbackTimeUs === null && clip) fallbackTimeUs = clip.timelineStartUs;
  } else if (marker.cueId) {
    selection = { planId, kind: 'subtitle', cueId: marker.cueId };
    const cue = arrangement?.subtitleCues.find(item => item.id === marker.cueId);
    if (fallbackTimeUs === null && cue) fallbackTimeUs = cue.startUs;
  } else if (marker.soundId) {
    const sound = arrangement?.audioPlan?.clips.find(item => item.id === marker.soundId);
    if (sound?.linkedVideoClipId) {
      selection = { planId, kind: 'clip', clipId: sound.linkedVideoClipId };
    } else if (sound?.kind === 'narration') {
      selection = { planId, kind: 'audio', track: 'narration', clipId: marker.soundId };
    }
    if (fallbackTimeUs === null && sound) fallbackTimeUs = sound.timelineStartUs;
  }
  let lineIndex: number | null = marker.lineIndex ?? null;
  const effectiveGuidance = guidance ?? arrangement?.guidance ?? null;
  if (lineIndex === null && effectiveGuidance) {
    const line = guidanceLineForSelection(effectiveGuidance, selection) ?? guidanceLineAtTime(effectiveGuidance, fallbackTimeUs);
    if (line) lineIndex = line.lineIndex;
  }
  return {
    planId,
    lineIndex,
    selection,
    seekSec: fallbackTimeUs !== null ? Math.max(0, fallbackTimeUs / 1_000_000) : null,
  };
}

/** 修改前后事实的中文摘要；输入来自后端 deviations，不另造原因。 */
export function describeGuidanceModification(mod: ReviewGuidanceModification): string {
  const sec = (us: number) => (us / 1_000_000).toFixed(2);
  const range = (item: { sourceInUs: number; sourceOutUs: number }) => `${sec(item.sourceInUs)}–${sec(item.sourceOutUs)}s`;
  switch (mod.kind) {
    case 'replaced':
      return `替换：原 ${mod.before.originalCode}${mod.before.assetId ? `（${mod.before.assetId.slice(0, 8)}）` : ''} → 现 ${mod.after.actualCodes.join('/') || mod.after.assetId.slice(0, 8)}`;
    case 'trimmed':
      return `改取段：${range(mod.before)} → ${mod.after.map(range).join(' / ') || '无'}`;
    case 'split':
      return `拆分：${mod.before.map(range).join(' / ')} → ${mod.after.map(range).join(' / ')}`;
    case 'inserted':
      return `插入镜头：${mod.assetId.slice(0, 8)} · ${sec(mod.timelineStartUs)}–${sec(mod.timelineEndUs)}s`;
    case 'gap_filled':
      return `补镜：${mod.gapId ?? '缺口'} → ${mod.clipId} · ${sec(mod.timelineStartUs)}–${sec(mod.timelineEndUs)}s`;
    case 'deleted':
      return `删除：${mod.originalCode}（${mod.slotId}）`;
    default:
      return '未知修改';
  }
}

// ---------------------------------------------------------------------------
// 键盘焦点守卫
// ---------------------------------------------------------------------------

export interface ReviewShortcutInput {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  tagName?: string | null;
  isContentEditable?: boolean;
  inDialog?: boolean;
  inSeparator?: boolean;
  coverEditorOpen?: boolean;
  sourceSessionOpen?: boolean;
  shortcutsDialogOpen?: boolean;
  matchPanelOpen?: boolean;
  matchPreviewOpen?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

export type ReviewShortcutAction =
  | { type: 'toggle-play' }
  | { type: 'tool'; tool: 'select' | 'split' }
  | { type: 'split-at-playhead' }
  | { type: 'toggle-snap' }
  | { type: 'delete-selection' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'seek-frames'; deltaFrames: number }
  | { type: 'escape' };

/**
 * 底层剪辑快捷键守卫：文本输入/内容可编辑、封面编辑、原片监看、弹窗、分区手柄下返回 null。
 * 配镜核对页继续沿用时间轴快捷键；A/B 临时预演只保留试听所需的播放/逐帧/Escape，
 * 阻断会改时间轴或工具状态的键（V/B/N/Delete/撤销重做等），但保留 Space 播放/暂停。
 */
export function resolveReviewShortcut(input: ReviewShortcutInput): ReviewShortcutAction | null {
  if (input.defaultPrevented || input.isComposing) return null;
  if (input.coverEditorOpen || input.sourceSessionOpen || input.shortcutsDialogOpen || input.inDialog || input.inSeparator) return null;
  const tag = (input.tagName ?? '').toUpperCase();
  if (input.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return null;

  const previewOnly = Boolean(input.matchPreviewOpen);
  const key = input.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const ctrl = Boolean(input.ctrlKey || input.metaKey);
  if ((key === ' ' || key === 'Spacebar' || input.code === 'Space') && !input.altKey) return { type: 'toggle-play' };
  if (key === 'Escape') return { type: 'escape' };
  if (previewOnly) {
    // A/B 预演是临时播放层：只放行逐帧查看候选，不改工具/快照/选中内容。
    if (key === 'ArrowLeft') return input.altKey ? null : { type: 'seek-frames', deltaFrames: input.shiftKey ? -10 : -1 };
    if (key === 'ArrowRight') return input.altKey ? null : { type: 'seek-frames', deltaFrames: input.shiftKey ? 10 : 1 };
    return null;
  }
  if (key === 'Delete' || key === 'Backspace') return { type: 'delete-selection' };
  if (key === 'ArrowLeft') return input.altKey ? null : { type: 'seek-frames', deltaFrames: input.shiftKey ? -10 : -1 };
  if (key === 'ArrowRight') return input.altKey ? null : { type: 'seek-frames', deltaFrames: input.shiftKey ? 10 : 1 };
  if (lower === 'z' && ctrl) return input.shiftKey ? { type: 'redo' } : { type: 'undo' };
  if (ctrl) {
    if (lower === 'b' && !input.altKey) return { type: 'split-at-playhead' };
    return null;
  }
  if (input.altKey) return null;
  if (lower === 'v') return { type: 'tool', tool: 'select' };
  if (lower === 'b') return { type: 'tool', tool: 'split' };
  if (lower === 'n') return { type: 'toggle-snap' };
  return null;
}
