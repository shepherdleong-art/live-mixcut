export interface LunaPreparedFrame {
  sourceIndex: number;
  frameId: string;
  /** Media-relative time; zero is the probed video stream start. */
  timeUs: number;
  /** Actual decoded PTS in the source timeline. */
  sourcePtsUs: number;
}

export interface LunaRangeUs {
  startUs: number;
  endUs: number;
}

export interface LunaSelectedFrame extends LunaPreparedFrame {
  contextOnly: boolean;
}

export interface LunaReviewSelection {
  intervals: LunaRangeUs[];
  denseFrames: LunaSelectedFrame[];
  anchors: LunaSelectedFrame[];
  frames: LunaSelectedFrame[];
}

export type LunaReviewEdge = 'head' | 'tail';

const US = 1_000_000;
const REVIEW_FPS = 10;
const REVIEW_RADIUS_US = 1_500_000;
const FIXED_EDGE_US = 3_000_000;
const GRID_US = 100_000;
const ANCHOR_DEDUPE_US = 45_000;

function nearestFrame(frames: readonly LunaPreparedFrame[], targetUs: number,
  predicate: (frame: LunaPreparedFrame) => boolean = () => true): LunaPreparedFrame | null {
  let best: LunaPreparedFrame | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    if (!predicate(frame)) continue;
    const current = Math.abs(frame.timeUs - targetUs);
    if (current < distance || (current === distance && best && frame.timeUs < best.timeUs)) {
      best = frame;
      distance = current;
    }
  }
  return best;
}

function dedupeFrames(frames: readonly LunaPreparedFrame[]): LunaPreparedFrame[] {
  const seen = new Set<number>();
  const seenTimes = new Set<number>();
  const output: LunaPreparedFrame[] = [];
  for (const frame of frames) {
    if (seen.has(frame.sourceIndex) || seenTimes.has(frame.timeUs)) continue;
    seen.add(frame.sourceIndex);
    seenTimes.add(frame.timeUs);
    output.push(frame);
  }
  return output;
}

export function lunaCoarseSamples(frames: readonly LunaPreparedFrame[], durationUs: number): LunaSelectedFrame[] {
  const fps = 4;
  const duration = Math.max(0, Math.round(durationUs));
  const ordered = dedupeFrames(frames.filter(frame => frame.timeUs >= 0 && frame.timeUs < duration)
    .sort((left, right) => left.timeUs - right.timeUs));
  if (!ordered.length) return [];
  const requiredSamples = Math.max(1, Math.ceil(duration * fps / US));
  let next = 0;
  const selected = dedupeFrames(Array.from({ length: requiredSamples }, (_, index) => {
    const target = Math.round(index * US / fps);
    while (next < ordered.length && ordered[next].timeUs < target) next++;
    const before = ordered[next - 1];
    const after = ordered[next];
    if (!after || before && target - before.timeUs <= after.timeUs - target) return before;
    return after;
  }));

  selected[0] = ordered[0];
  selected[Math.max(1, selected.length - 1)] = ordered.at(-1)!;
  return dedupeFrames(selected).map(frame => ({ ...frame, contextOnly: false }));
}

function roundedOutward(valueUs: number, mode: 'floor' | 'ceil'): number {
  const bucket = mode === 'floor' ? Math.floor(valueUs / GRID_US) : Math.ceil(valueUs / GRID_US);
  return bucket * GRID_US;
}

function mergeIntervals(intervals: readonly LunaRangeUs[]): LunaRangeUs[] {
  const merged: LunaRangeUs[] = [];
  for (const interval of intervals.slice().sort((left, right) => left.startUs - right.startUs)) {
    const previous = merged.at(-1);
    if (previous && interval.startUs <= previous.endUs) {
      previous.endUs = Math.max(previous.endUs, interval.endUs);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

export function lunaBoundaryReviewIntervals(durationUs: number, candidateUs: number,
  edge: LunaReviewEdge, alignToGrid = true): LunaRangeUs[] {
  const duration = Math.max(0, Math.round(durationUs));
  const candidate = Math.round(candidateUs);
  if (!(duration > 0)) return [];
  if (!Number.isFinite(candidate) || candidate < 0 || candidate > duration) {
    throw new RangeError('边界复核候选点必须在真实视频流范围内');
  }
  const fixed = edge === 'head'
    ? { startUs: 0, endUs: Math.min(FIXED_EDGE_US, duration) }
    : { startUs: Math.max(0, duration - FIXED_EDGE_US), endUs: duration };
  const around = {
    startUs: Math.max(0, candidate - REVIEW_RADIUS_US),
    endUs: Math.min(duration, candidate + REVIEW_RADIUS_US),
  };
  const intervals = alignToGrid ? [fixed, around].map(interval => ({
    startUs: Math.max(0, roundedOutward(interval.startUs, 'floor')),
    endUs: Math.min(duration, roundedOutward(interval.endUs, 'ceil')),
  })) : [fixed, around];
  return mergeIntervals(intervals.filter(interval => interval.endUs > interval.startUs));
}

function denseForInterval(frames: readonly LunaPreparedFrame[], interval: LunaRangeUs,
  exactWindow: boolean): LunaPreparedFrame[] {
  const ordered = frames.filter(frame => frame.timeUs >= interval.startUs && frame.timeUs < interval.endUs)
    .slice().sort((left, right) => left.timeUs - right.timeUs);
  if (!ordered.length) return [];
  if (exactWindow) {
    // Keep the nominal 10 fps count within the exact window, including its first and last decoded frames.
    const count = Math.max(2, Math.ceil((interval.endUs - interval.startUs) * REVIEW_FPS / US));
    if (ordered.length <= count) return ordered;
    const first = ordered[0].timeUs;
    const span = ordered.at(-1)!.timeUs - first;
    return dedupeFrames(Array.from({ length: count }, (_, index) => (
      nearestFrame(ordered, first + Math.round(span * index / (count - 1)))!
    )));
  }
  const targets: number[] = [interval.startUs];
  const firstGrid = Math.ceil(interval.startUs / GRID_US) * GRID_US;
  for (let target = firstGrid; target < interval.endUs; target += Math.round(US / REVIEW_FPS)) {
    if (target > interval.startUs) targets.push(target);
  }
  targets.push(interval.endUs - 1);
  const selected = targets.map(target => nearestFrame(ordered, target)).filter((frame): frame is LunaPreparedFrame => !!frame);
  selected.push(ordered[0], ordered.at(-1)!);
  return dedupeFrames(selected).sort((left, right) => left.timeUs - right.timeUs);
}

export function lunaReviewFrameSelection(input: {
  denseFrames: readonly LunaPreparedFrame[];
  coarseFrames: readonly LunaPreparedFrame[];
  durationUs: number;
  intervals: readonly LunaRangeUs[];
  exactWindows?: boolean;
}): LunaReviewSelection {
  const intervals = mergeIntervals(input.intervals.map(interval => ({
    startUs: Math.max(0, Math.round(interval.startUs)),
    endUs: Math.min(Math.round(input.durationUs), Math.round(interval.endUs)),
  }))).filter(interval => interval.endUs > interval.startUs);
  const dense = dedupeFrames(intervals.flatMap(interval => (
    denseForInterval(input.denseFrames, interval, input.exactWindows === true)
  )))
    .sort((left, right) => left.timeUs - right.timeUs)
    .map(frame => ({ ...frame, contextOnly: false }));
  if (input.exactWindows) return { intervals, denseFrames: dense, anchors: [], frames: dense };
  const orderedCoarse = input.coarseFrames.slice().sort((left, right) => left.timeUs - right.timeUs);
  const anchors: LunaSelectedFrame[] = [];
  for (const fraction of [0.33, 0.5, 0.67]) {
    const target = Math.round(Math.round(input.durationUs) * fraction);
    const frame = nearestFrame(orderedCoarse, target);
    if (!frame) continue;
    if (dense.some(candidate => Math.abs(candidate.timeUs - frame.timeUs) < ANCHOR_DEDUPE_US)) continue;
    if (anchors.some(candidate => Math.abs(candidate.timeUs - frame.timeUs) < ANCHOR_DEDUPE_US)) continue;
    anchors.push({ ...frame, contextOnly: true });
  }
  const frames = [...dense, ...anchors].sort((left, right) => left.timeUs - right.timeUs);
  return { intervals, denseFrames: dense, anchors, frames };
}
