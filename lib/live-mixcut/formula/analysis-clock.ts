import { prepareLunaVideo } from '../../media-core/luna-boundary/probe.ts';

export class OriginalTimingError extends Error {}

export async function analysisClock(original: string, proxy: string, signal?: AbortSignal) {
  const read = (filePath: string) => prepareLunaVideo({ filePath, signal, packetsOnly: true });
  const source = await read(original).catch(() => {
    signal?.throwIfAborted();
    throw new OriginalTimingError('原片时间映射缺少可靠证据，请检查原片后重试');
  });
  const input = original === proxy ? source : await read(proxy);
  const inputTimes = input.frames.map(frame => frame.timeUs);
  const originalTimes = source.frames.map(frame => frame.timeUs);
  inputTimes.push(input.timing.durationUs);
  originalTimes.push(source.timing.durationUs);
  if (originalTimes.some((t, i) => i > 0 && t <= originalTimes[i - 1])) {
    throw new OriginalTimingError('原片时间戳重复，请检查原片后重试');
  }
  // B0001 第二帧相差 19960 µs。逐帧配对，拒绝掉帧、重复时间和超出一帧的漂移。
  const tolerance = Math.max(20000, Math.ceil(source.timing.durationUs / source.frames.length));
  if (inputTimes.length !== originalTimes.length || inputTimes.some((t, i) => i > 0 &&
    (t <= inputTimes[i - 1] || Math.abs(t - originalTimes[i]) > tolerance))) {
    throw new Error('代理时间映射不可靠，请重新准备该条代理');
  }
  function toOriginal(t: number) {
    if (t <= 0) return 0;
    if (t >= input.timing.durationUs) return source.timing.durationUs;
    let lo = 0, hi = inputTimes.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (inputTimes[mid] <= t) lo = mid;
      else hi = mid;
    }
    const fraction = (t - inputTimes[lo]) / (inputTimes[hi] - inputTimes[lo]);
    return originalTimes[lo] + Math.round(fraction * (originalTimes[hi] - originalTimes[lo]));
  }
  return { toOriginal, timing: source.timing, evidence: {
    method: 'packet-pts/1', frames: source.frames.length, originalStartUs: source.timing.sourceStartUs,
    inputStartUs: input.timing.sourceStartUs, durationUs: source.timing.durationUs,
    maxDeltaUs: inputTimes.reduce((max, t, i) => Math.max(max, Math.abs(t - originalTimes[i])), 0),
  } };
}

export type AnalysisClock = Awaited<ReturnType<typeof analysisClock>>;

// Only media-relative positions are mapped. Sampling steps, scores and durations are not positions.
const positions = new Set(['startUs', 'endUs', 'timeUs', 'doneUs', 'prepUs', 'firstFrameUs', 'lastFrameUs',
  'firstDecodableUs', 'lastDecodableUs', 'frameTimesUs', 'startFramesUs', 'doneFramesUs', 'coverFrameTimesUs',
  'windowUs', 'endpointUs', 'intervals',
  // 02：版本化动作/状态事实的原片时间字段。只映射位置，不映射格号/分值。
  'observedFromUs', 'evidenceTimesUs']);

export function originalObservation<T extends import('../../media-core/adapters/video-analysis.ts').VideoContentAnalysis>(
  observed: T, clock: AnalysisClock | null): T {
  if (!clock) return observed;
  function visit(value: unknown, key: string): unknown {
    if (typeof value === 'number' && positions.has(key)) return clock!.toOriginal(value);
    if (Array.isArray(value)) return value.map(item => visit(item, key));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'folders' ? v : visit(v, k)]));
  }
  const mapped = visit(observed, '') as T;
  mapped.videoStartUs = clock.timing.sourceStartUs;
  if (mapped.inlineFormalTail) {
    mapped.inlineFormalTail.videoStartUs = clock.timing.sourceStartUs;
    mapped.inlineFormalTail.durationUs = clock.timing.durationUs;
  }
  if (mapped.frameCoverage) {
    const times = mapped.frameCoverage.frameTimesUs;
    mapped.frameCoverage.maxGapUs = times.reduce((max, t, i) => i ? Math.max(max, t - times[i-1]) : max, 0);
  }
  return mapped;
}
