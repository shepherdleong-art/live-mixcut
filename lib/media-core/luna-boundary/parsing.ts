import type {
  LunaBoundaryEdgeObservation, LunaBoundaryObservation, LunaCoarseEvidence,
  LunaParsedCoarseResponse, LunaParsedEndpointResponse,
  LunaReviewParseContext, LunaStageFailure,
} from './contracts.ts';
import type { LunaPreparedFrame, LunaRangeUs, LunaReviewEdge } from './sampling.ts';

const US = 1_000_000;
const ENDPOINT_EVIDENCE_TOLERANCE_US = 350_000;
const WINDOW_TOLERANCE_US = 100_000;
const KEEP_EDGE_TOLERANCE_US = 100_000;
const BOUNDED_UNCERTAINTY_ADJACENCY_US = 100_000;

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function text(value: unknown, max = 800): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function list(value: unknown): string[] {
  // 证据帧可能被写成序号数字（`[0, 30]`）而不是完整帧号（`F000030`）；
  // 数字和字符串都按同一套规则归一，避免把「写法不同」误判成「引用了没有的帧」。
  return Array.isArray(value)
    ? value
      .map(item => (typeof item === 'number' && Number.isSafeInteger(item) ? String(item) : item))
      .filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
    : [];
}

function timeUs(value: unknown, durationUs: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const result = Math.round(value * US);
  return Number.isSafeInteger(result) && result <= durationUs + 5_000 ? result : null;
}

export function lunaUncertaintyRange(value: unknown, durationUs: number): LunaRangeUs | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const startUs = timeUs(value[0], durationUs);
  const endUs = timeUs(value[1], durationUs);
  return startUs !== null && endUs !== null && endUs >= startUs ? { startUs, endUs } : null;
}

function endpointSeconds(value: unknown): number | null {
  if (typeof value === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function endpointUncertainty(value: unknown, durationUs: number): LunaRangeUs | { issue: string } {
  const interval = record(value);
  const bounds = Array.isArray(value) ? value
    : interval && 'startSec' in interval && 'endSec' in interval ? [interval.startSec, interval.endSec] : null;
  if (bounds?.length !== 2) return { issue: '须提供两个秒数作为上下界' };
  const start = endpointSeconds(bounds[0]);
  const end = endpointSeconds(bounds[1]);
  if (start === null || end === null) return { issue: '上下界须为有效秒数' };
  const range = lunaUncertaintyRange([start, end], durationUs);
  if (range) return range;
  if (start > end) return { issue: `下界 ${start.toFixed(3)} 秒晚于上界 ${end.toFixed(3)} 秒` };
  return { issue: `返回 [${start.toFixed(3)}, ${end.toFixed(3)}] 秒超出真实视频流 0–${seconds(durationUs)} 秒` };
}

function failure(code: LunaStageFailure['code'], message: string): LunaStageFailure {
  return { code, message };
}

interface EvidenceResolution {
  refs: string[];
  frames: Array<LunaPreparedFrame & { contextOnly: boolean }>;
  unknown: string[];
}

/**
 * 证据帧引用归一：模型可能写完整帧号（`F000030`）、只写序号（`30`），
 * 或带前后缀。只要序号能唯一定位到一张已提供的帧就认；定位不到或
 * 对上多张（有歧义）都算未知引用，不能拿一张猜的帧当证据。
 */
function matchEvidenceFrames(ref: string,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): typeof frames {
  const normalized = ref.trim().toUpperCase();
  const exact = frames.filter(frame => frame.frameId.toUpperCase() === normalized);
  if (exact.length) return exact;
  const digits = /\d+/.exec(normalized);
  if (!digits) return [];
  const index = Number(digits[0]);
  if (!Number.isSafeInteger(index)) return [];
  return frames.filter(frame => Number(frame.frameId.slice(1)) === index);
}

function resolveEvidence(value: unknown, frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): EvidenceResolution {
  const refs = list(value);
  const resolved: Array<LunaPreparedFrame & { contextOnly: boolean }> = [];
  const unknown: string[] = [];
  for (const ref of refs) {
    const matches = matchEvidenceFrames(ref, frames);
    if (matches.length !== 1) unknown.push(ref);
    else if (!resolved.some(frame => frame.frameId === matches[0].frameId)) resolved.push(matches[0]);
  }
  return { refs, frames: resolved, unknown };
}

function observation(value: unknown, durationUs: number,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): LunaBoundaryObservation | null {
  const item = record(value);
  if (!item) return null;
  const startUs = timeUs(item.startSec, durationUs);
  const endUs = timeUs(item.endSec, durationUs);
  const state = item.state;
  const evidence = resolveEvidence(item.evidenceFrames, frames);
  if (startUs === null || endUs === null || endUs <= startUs
    || (state !== 'setup' && state !== 'formal' && state !== 'release' && state !== 'uncertain')
    || !evidence.refs.length || evidence.unknown.length) return null;
  return { startUs, endUs, state, motion: text(item.motion, 500), evidenceFrames: evidence.refs };
}

function observations(value: unknown, durationUs: number,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): LunaBoundaryObservation[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = value.map(item => observation(item, durationUs, frames));
  return parsed.every((item): item is LunaBoundaryObservation => item !== null) ? parsed : null;
}

function intersects(interval: LunaRangeUs, intervals: readonly LunaRangeUs[]): boolean {
  return intervals.some(candidate => interval.startUs <= candidate.endUs + WINDOW_TOLERANCE_US
    && interval.endUs >= candidate.startUs - WINDOW_TOLERANCE_US);
}

function insideWindows(us: number, intervals: readonly LunaRangeUs[]): boolean {
  return intervals.some(interval => us >= interval.startUs - WINDOW_TOLERANCE_US
    && us <= interval.endUs + WINDOW_TOLERANCE_US);
}

function nearestEvidenceDistance(us: number,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): number {
  const dense = frames.filter(frame => !frame.contextOnly);
  return dense.length ? Math.min(...dense.map(frame => Math.abs(frame.timeUs - us))) : Number.POSITIVE_INFINITY;
}

function seconds(us: number): string {
  return (us / US).toFixed(3);
}

function secondsRange({ startUs, endUs }: LunaRangeUs): string {
  return `[${seconds(startUs)}, ${seconds(endUs)}]`;
}

function observationsAreOrdered(observations: readonly LunaBoundaryObservation[]): boolean {
  return observations.every((item, index) => index === 0
    || item.startUs >= observations[index - 1].endUs - BOUNDED_UNCERTAINTY_ADJACENCY_US);
}

function overlaps(left: LunaRangeUs, right: LunaRangeUs): boolean {
  return left.startUs < right.endUs && left.endUs > right.startUs;
}

function clearDecisionContradictsObservations(
  edge: LunaReviewEdge,
  boundaryTimeUs: number,
  observations: readonly LunaBoundaryObservation[],
  reportedUncertaintyUs: LunaRangeUs,
): boolean {
  const uncertain = observations.filter(item => item.state === 'uncertain');
  if (uncertain.length !== 1 || !observationsAreOrdered(observations)) return false;
  const segment = uncertain[0];
  if (boundaryTimeUs < segment.startUs || boundaryTimeUs > segment.endUs) return false;
  if (!overlaps(reportedUncertaintyUs, segment)) return true;
  if (reportedUncertaintyUs.startUs === segment.startUs && reportedUncertaintyUs.endUs === segment.endUs) return true;
  const containingState = observations.find(item =>
    boundaryTimeUs >= item.startUs && boundaryTimeUs < item.endUs)?.state;
  return edge === 'tail' ? containingState === 'release' : containingState === 'setup';
}

function boundedEndpointResolution(
  edge: LunaReviewEdge,
  observations: readonly LunaBoundaryObservation[],
  boundaryEvidence: EvidenceResolution,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>,
  uncertaintyUs: LunaRangeUs,
  intervalsUs: readonly LunaRangeUs[],
): {
  endpointUs: number;
  observedUncertaintyUs: LunaRangeUs;
  correction: string;
  warning: string;
} | null {
  if (observations.length < 3 || !observationsAreOrdered(observations)) return null;
  if (observations.filter(item => item.state === 'uncertain').length !== 1) return null;
  const uncertainIndices = observations.flatMap((item, index) =>
    item.state === 'uncertain'
      && item.endUs > item.startUs
      && item.startUs >= uncertaintyUs.startUs - BOUNDED_UNCERTAINTY_ADJACENCY_US
      && item.endUs <= uncertaintyUs.endUs + BOUNDED_UNCERTAINTY_ADJACENCY_US ? [index] : []);
  if (uncertainIndices.length !== 1) return null;
  const uncertainIndex = uncertainIndices[0];
  const uncertain = observations[uncertainIndex];
  const before = observations[uncertainIndex - 1];
  const after = observations[uncertainIndex + 1];
  if (!before || !after) return null;
  if (edge === 'tail' ? before.state !== 'formal' || after.state !== 'release'
    : before.state !== 'setup' || after.state !== 'formal') return null;
  if (Math.abs(before.endUs - uncertain.startUs) > BOUNDED_UNCERTAINTY_ADJACENCY_US
    || Math.abs(after.startUs - uncertain.endUs) > BOUNDED_UNCERTAINTY_ADJACENCY_US) return null;
  const containingWindow = intervalsUs.find(interval =>
    uncertaintyUs.startUs >= interval.startUs && uncertaintyUs.endUs <= interval.endUs);
  if (!containingWindow) return null;
  const windowStartUs = containingWindow.startUs;
  const windowEndUs = containingWindow.endUs;
  if (uncertaintyUs.startUs <= windowStartUs || uncertaintyUs.endUs >= windowEndUs) return null;
  if (!boundaryEvidence.frames.length) return null;
  const denseEvidence = frames.filter(frame => !frame.contextOnly);
  const hasDenseNear = (timeUs: number) => denseEvidence.some(frame =>
    Math.abs(frame.timeUs - timeUs) <= BOUNDED_UNCERTAINTY_ADJACENCY_US);
  if (!hasDenseNear(uncertain.startUs) || !hasDenseNear(uncertain.endUs)) return null;
  const reportedInterval = `${seconds(uncertaintyUs.startUs)}–${seconds(uncertaintyUs.endUs)}s`;
  const observedInterval = `${seconds(uncertain.startUs)}–${seconds(uncertain.endUs)}s`;
  const endpointUs = edge === 'tail' ? uncertain.startUs : uncertain.endUs;
  const direction = edge === 'tail' ? '回退到不确定区间起点' : '推进到不确定区间终点';
  return {
    endpointUs,
    observedUncertaintyUs: { startUs: uncertain.startUs, endUs: uncertain.endUs },
    correction: `模型报告不确定区间为 ${reportedInterval}；观察到的实际不确定段为 ${observedInterval}，`
      + `为准确定位使用观察段；${before.state} 结束于 ${seconds(before.endUs)}s、`
      + `${after.state} 始于 ${seconds(after.startUs)}s，保守${direction} ${seconds(endpointUs)}s`,
    warning: `模型端点不确定；已按相邻清晰状态保守定在 ${seconds(endpointUs)}s，`
      + `原始响应与 ${reportedInterval} 报告区间保留`,
  };
}

function observedFormalEdgeResolution(
  edge: LunaReviewEdge,
  observations: readonly LunaBoundaryObservation[],
  boundaryEvidence: EvidenceResolution,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>,
  uncertaintyUs: LunaRangeUs,
  intervalsUs: readonly LunaRangeUs[],
  durationUs: number,
): { endpointUs: number; correction: string; warning: string } | null {
  if (!observations.length || !observationsAreOrdered(observations)) return null;
  const containingWindow = intervalsUs.find(interval =>
    uncertaintyUs.startUs >= interval.startUs && uncertaintyUs.endUs <= interval.endUs);
  if (!containingWindow
    || uncertaintyUs.startUs <= containingWindow.startUs
    || uncertaintyUs.endUs >= containingWindow.endUs) return null;
  const formalIndices = observations.flatMap((item, index) => item.state === 'formal' ? [index] : []);
  if (!formalIndices.length) return null;
  const formalIndex = edge === 'head' ? formalIndices[0] : formalIndices.at(-1)!;
  const formal = observations[formalIndex];
  const endpointUs = edge === 'head' ? formal.startUs : formal.endUs;
  if (edge === 'head' && formalIndex > 0
    && observations[formalIndex - 1].state !== 'setup'
    && observations[formalIndex - 1].state !== 'uncertain') return null;
  if (edge === 'head' && formalIndex > 0 && observations[formalIndex - 1].state === 'uncertain'
    && !observations.slice(0, formalIndex).some(item => item.state === 'setup')) return null;
  if (edge === 'tail' && formalIndex < observations.length - 1
    && observations[formalIndex + 1].state !== 'release'
    && observations[formalIndex + 1].state !== 'uncertain') return null;
  if (edge === 'head' && formalIndex > 0
    && Math.abs(observations[formalIndex - 1].endUs - formal.startUs) > BOUNDED_UNCERTAINTY_ADJACENCY_US) return null;
  if (edge === 'tail' && formalIndex < observations.length - 1
    && Math.abs(observations[formalIndex + 1].startUs - formal.endUs) > BOUNDED_UNCERTAINTY_ADJACENCY_US) return null;
  const endpointWindow = intervalsUs.find(interval =>
    endpointUs >= interval.startUs && endpointUs <= interval.endUs);
  if (!endpointWindow) return null;
  if (!boundaryEvidence.frames.length) return null;
  const denseEvidence = frames.filter(frame => !frame.contextOnly);
  if (!denseEvidence.some(frame => Math.abs(frame.timeUs - endpointUs) <= BOUNDED_UNCERTAINTY_ADJACENCY_US)) {
    return null;
  }
  if (edge === 'head' && endpointUs > 0 && formalIndex === 0) return null;
  if (edge === 'tail' && endpointUs < durationUs && formalIndex === observations.length - 1) return null;
  const adjacent = edge === 'head'
    ? formalIndex === 0 ? '视频开头' : `${observations[formalIndex - 1].state} 后`
    : formalIndex === observations.length - 1 ? '视频结尾前' : `${observations[formalIndex + 1].state} 前`;
  return {
    endpointUs,
    correction: `模型端点数值不稳定，但观察状态明确：${adjacent}的 formal 段在 ${seconds(endpointUs)}s `
      + `${edge === 'head' ? '开始' : '结束'}，采用该正式状态边缘`,
    warning: `模型端点未给出可精确到帧的数值；已按明确观察到的 formal 状态`
      + `${edge === 'head' ? '起点' : '终点'}保守取 ${seconds(endpointUs)}s，原始响应保留`,
  };
}

function coarseBoundary(value: unknown, durationUs: number,
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>): {
  boundary: LunaBoundaryEdgeObservation | null;
  issue: LunaStageFailure | null;
} {
  const item = record(value);
  if (!item) return { boundary: null, issue: failure('invalid_response', '粗定位缺少边界观察对象') };
  const uncertaintyUs = lunaUncertaintyRange(item.uncertaintySec, durationUs);
  const evidence = resolveEvidence(item.evidenceFrames, frames);
  const reason = text(item.reason);
  if (!uncertaintyUs) return { boundary: null, issue: failure('invalid_time', '粗定位边界不确定区间非法') };
  if (!reason) return { boundary: null, issue: failure('missing_evidence', '粗定位边界缺少理由') };
  if (!evidence.refs.length) return { boundary: null, issue: failure('missing_evidence', '粗定位边界缺少证据帧') };
  if (evidence.unknown.length) {
    return { boundary: null, issue: failure('invalid_evidence', `粗定位引用了未提供的帧：${evidence.unknown.join('、')}`) };
  }
  return {
    boundary: { uncertaintyUs, reason, evidenceFrames: evidence.refs },
    issue: null,
  };
}

export function parseLunaCoarseResponse(raw: unknown, input: {
  durationUs: number;
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>;
  windowUs?: LunaRangeUs;
}): LunaParsedCoarseResponse {
  const value = record(raw);
  const failed = (issue: LunaStageFailure): LunaParsedCoarseResponse => ({
    status: 'failed', evidence: null, warnings: [], corrections: [], failure: issue,
  });
  if (!value) return failed(failure('invalid_response', '粗定位没有返回 JSON 对象'));
  const summary = text(value.summary);
  const cameraSegments = observations(value.cameraSegments, input.durationUs, input.frames);
  const range = record(value.range);
  if (!summary) return failed(failure('invalid_response', '粗定位 summary 为空'));
  if (!cameraSegments) return failed(failure('invalid_response', '粗定位 cameraSegments 非法'));
  if (!range) return failed(failure('invalid_response', '粗定位缺少 range'));
  const rangeStatus = range.status;
  if (rangeStatus !== 'confident' && rangeStatus !== 'uncertain' && rangeStatus !== 'no_usable') {
    return failed(failure('invalid_response', '粗定位 range.status 非法'));
  }
  const inSec = timeUs(range.inSec, input.durationUs);
  const outSec = timeUs(range.outSec, input.durationUs);
  if (inSec === null || outSec === null || outSec <= inSec) {
    return failed(failure('invalid_time', '粗定位范围非法、反向或超出真实视频流'));
  }
  const rangeUs = { startUs: inSec, endUs: outSec };
  const inBoundary = coarseBoundary(value.inBoundary, input.durationUs, input.frames);
  const outBoundary = coarseBoundary(value.outBoundary, input.durationUs, input.frames);
  if (inBoundary.issue) return failed(inBoundary.issue);
  if (outBoundary.issue) return failed(outBoundary.issue);
  const window = input.windowUs;
  if (window && [rangeUs, ...cameraSegments, inBoundary.boundary!.uncertaintyUs, outBoundary.boundary!.uncertaintyUs]
    .some(span => span.startUs < window.startUs - 5_000 || span.endUs > window.endUs + 5_000)) {
    return failed(failure('invalid_time', '粗定位返回的时间超出了本次取证范围'));
  }
  const inEvidence = resolveEvidence(inBoundary.boundary!.evidenceFrames, input.frames);
  const outEvidence = resolveEvidence(outBoundary.boundary!.evidenceFrames, input.frames);
  if (nearestEvidenceDistance(inSec, inEvidence.frames) > ENDPOINT_EVIDENCE_TOLERANCE_US
    || nearestEvidenceDistance(outSec, outEvidence.frames) > ENDPOINT_EVIDENCE_TOLERANCE_US) {
    return failed(failure('missing_evidence', '粗定位端点附近缺少可核查证据帧'));
  }
  const warnings = rangeStatus === 'confident' ? []
    : rangeStatus === 'uncertain'
      ? ['模型粗定位状态为 uncertain，范围仅作为临时候选；必须由入点/出点复核决定最终边界']
      : [`模型粗定位状态为 ${rangeStatus}，不生成可用候选范围`];
  const evidence: LunaCoarseEvidence = {
    summary,
    cameraSegments,
    rangeUs: rangeStatus === 'confident' || rangeStatus === 'uncertain' ? rangeUs : null,
    rangeStatus,
    inBoundary: inBoundary.boundary!,
    outBoundary: outBoundary.boundary!,
    limitations: list(value.limitations),
  };
  return {
    status: rangeStatus === 'confident' ? 'complete' : 'uncertain',
    evidence,
    warnings,
    corrections: [],
    failure: null,
  };
}

export function parseLunaEndpointResponse(raw: unknown, input: LunaReviewParseContext): LunaParsedEndpointResponse {
  const value = record(raw);
  const failed = (issue: LunaStageFailure): LunaParsedEndpointResponse => ({
    status: 'failed', evidence: null, warnings: [], corrections: [], failure: issue,
  });
  if (!value) return failed(failure('invalid_response', '端点复核没有返回 JSON 对象'));
  const summary = text(value.summary);
  if (!summary) return failed(failure('invalid_response', '端点复核 summary 为空'));
  const parsedObservations = observations(value.observations, input.durationUs, input.frames);
  if (!parsedObservations) return failed(failure('invalid_response', '端点复核 observations 非法'));
  const boundary = record(value.boundary);
  if (!boundary) return failed(failure('invalid_response', '端点复核缺少 boundary'));
  const decision = boundary.decision;
  if (decision !== 'trim' && decision !== 'keep_edge' && decision !== 'uncertain') {
    return failed(failure('invalid_response', '端点复核 decision 非法'));
  }
  const boundaryTimeUs = timeUs(boundary.timeSec, input.durationUs);
  const uncertaintyUs = endpointUncertainty(boundary.uncertaintySec, input.durationUs);
  const evidence = resolveEvidence(boundary.evidenceFrames, input.frames);
  const confidence = typeof boundary.confidence === 'number' && Number.isFinite(boundary.confidence)
    && boundary.confidence >= 0 && boundary.confidence <= 1 ? boundary.confidence : null;
  const reason = text(boundary.reason, 1200);
  const beforeEvidence = text(boundary.beforeEvidence, 1200);
  const afterEvidence = text(boundary.afterEvidence, 1200);
  const riskOfDiscardingFormal = text(boundary.riskOfDiscardingFormal, 1200);
  if ('issue' in uncertaintyUs) {
    return failed(failure('invalid_time', `端点复核 uncertaintySec 非法（${uncertaintyUs.issue}）`));
  }
  if (!intersects(uncertaintyUs, input.intervalsUs)) {
    const windows = input.intervalsUs.map(secondsRange).join('、');
    return failed(failure('invalid_time', `端点复核不确定区间不在本次取证窗口内（模型返回 ${secondsRange(uncertaintyUs)} 秒，窗口 ${windows} 秒）`));
  }
  if (evidence.unknown.length) {
    return failed(failure('invalid_evidence', `端点复核引用了未提供的帧：${evidence.unknown.join('、')}`));
  }
  const limitations = list(value.limitations);
  if (decision === 'uncertain') {
    if (!reason) return failed(failure('missing_evidence', '端点复核明确不确定但没有说明理由'));
    const bounded = boundedEndpointResolution(
      input.edge, parsedObservations, evidence, input.frames, uncertaintyUs, input.intervalsUs,
    );
    if (bounded) {
      const edgeUs = input.edge === 'head' ? 0 : input.durationUs;
      return {
        status: 'complete',
        evidence: {
          summary, observations: parsedObservations,
          decision: bounded.endpointUs === edgeUs ? 'keep_edge' : 'trim',
          endpointUs: bounded.endpointUs,
          uncertaintyUs, resolution: 'bounded_uncertainty',
          observedUncertaintyUs: bounded.observedUncertaintyUs,
          confidence, reason, beforeEvidence, afterEvidence,
          evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
        },
        warnings: [bounded.warning],
        corrections: [bounded.correction],
        failure: null,
      };
    }
    const observedFormal = observedFormalEdgeResolution(
      input.edge, parsedObservations, evidence, input.frames, uncertaintyUs, input.intervalsUs, input.durationUs,
    );
    if (observedFormal) {
      const edgeUs = input.edge === 'head' ? 0 : input.durationUs;
      return {
        status: 'complete',
        evidence: {
          summary, observations: parsedObservations,
          decision: observedFormal.endpointUs === edgeUs ? 'keep_edge' : 'trim',
          endpointUs: observedFormal.endpointUs,
          uncertaintyUs, resolution: 'observed_formal_edge',
          confidence, reason, beforeEvidence, afterEvidence,
          evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
        },
        warnings: [observedFormal.warning],
        corrections: [observedFormal.correction],
        failure: null,
      };
    }
    return {
      status: 'uncertain',
      evidence: {
        summary, observations: parsedObservations, decision, endpointUs: null,
        uncertaintyUs, confidence, reason, beforeEvidence, afterEvidence,
        evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
      },
      warnings: ['模型明确表示端点无法确定，未生成默认范围'],
      corrections: [], failure: null,
    };
  }
  if (boundaryTimeUs === null) return failed(failure('invalid_time', '端点复核时间缺失、非法或超出真实视频流'));
  if (!evidence.refs.length) return failed(failure('missing_evidence', '端点复核没有引用任何证据帧'));
  const denseEvidence = evidence.frames.filter(frame => !frame.contextOnly);
  if (!denseEvidence.length) {
    return {
      status: 'uncertain',
      evidence: {
        summary, observations: parsedObservations, decision, endpointUs: null,
        uncertaintyUs, confidence, reason, beforeEvidence, afterEvidence,
        evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
      },
      warnings: ['端点复核只引用了 contextOnly 参照图，不能作为端点证据'],
      corrections: [], failure: null,
    };
  }
  if (!insideWindows(boundaryTimeUs, input.intervalsUs)) {
    const windows = input.intervalsUs.map(secondsRange).join('、');
    return failed(failure('invalid_time', `端点复核时间不在本次取证窗口内（模型返回 ${seconds(boundaryTimeUs)} 秒，窗口 ${windows} 秒）`));
  }
  if (!reason || !beforeEvidence || !afterEvidence) {
    return failed(failure('missing_evidence', '端点复核缺少边界理由或前后画面证据'));
  }
  if (nearestEvidenceDistance(boundaryTimeUs, denseEvidence) > ENDPOINT_EVIDENCE_TOLERANCE_US) {
    return {
      status: 'uncertain',
      evidence: {
        summary, observations: parsedObservations, decision, endpointUs: null,
        uncertaintyUs, confidence, reason, beforeEvidence, afterEvidence,
        evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
      },
      warnings: ['端点附近缺少可核查的密集证据帧，保留为不确定'],
      corrections: [], failure: null,
    };
  }
  if (clearDecisionContradictsObservations(input.edge, boundaryTimeUs, parsedObservations, uncertaintyUs)) {
    return {
      status: 'uncertain',
      evidence: {
        summary, observations: parsedObservations, decision: 'uncertain', endpointUs: null,
        uncertaintyUs, confidence, reason, beforeEvidence, afterEvidence,
        evidenceFrames: evidence.refs, riskOfDiscardingFormal, limitations,
      },
      warnings: [
        `模型返回 ${decision}，但拟选时间 ${seconds(boundaryTimeUs)}s 与 observations 的 `
        + 'uncertain／清晰状态转换冲突；不生成端点，保留为待补证据',
      ],
      corrections: [],
      failure: null,
    };
  }

  const corrections: string[] = [];
  const warnings: string[] = [];
  const edgeUs = input.edge === 'head' ? 0 : input.durationUs;
  let normalizedDecision: 'trim' | 'keep_edge' = decision;
  let endpointUs = boundaryTimeUs;
  if (decision === 'keep_edge') {
    const inwardUs = input.edge === 'head' ? boundaryTimeUs : input.durationUs - boundaryTimeUs;
    if (inwardUs > KEEP_EDGE_TOLERANCE_US) {
      normalizedDecision = 'trim';
      corrections.push(`keep_edge 标签与数值不一致；数值向内 ${inwardUs}µs 且有合法证据，按实际裁切处理`);
      warnings.push('已纠正 keep_edge 标签，原始响应保留');
    } else {
      endpointUs = edgeUs;
    }
  }
  return {
    status: 'complete',
    evidence: {
      summary,
      observations: parsedObservations,
      decision: normalizedDecision,
      endpointUs,
      uncertaintyUs,
      confidence,
      reason,
      beforeEvidence,
      afterEvidence,
      evidenceFrames: evidence.refs,
      riskOfDiscardingFormal,
      limitations,
    },
    warnings,
    corrections,
    failure: null,
  };
}
