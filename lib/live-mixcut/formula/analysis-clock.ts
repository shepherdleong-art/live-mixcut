import { prepareLunaVideo } from '../../media-core/luna-boundary/probe.ts';

export async function analysisClock(original: string, proxy: string, signal?: AbortSignal) {
  const read = (filePath: string) => prepareLunaVideo({ filePath, signal, packetsOnly: true });
  const source = await read(original);
  const input = original === proxy ? source : await read(proxy);
  const x = input.frames.map(frame => frame.timeUs);
  const y = source.frames.map(frame => frame.timeUs);
  x.push(input.timing.durationUs);
  y.push(source.timing.durationUs);
  // B0001 第二帧相差 19960 µs。逐帧配对，拒绝掉帧、重复时间和超出一帧的漂移。
  const tolerance = Math.max(20000, Math.ceil(source.timing.durationUs / source.frames.length));
  if (x.length !== y.length || x.some((t, i) => i > 0 &&
    (t <= x[i-1] || y[i] <= y[i-1] || Math.abs(t - y[i]) > tolerance))) {
    throw new Error('代理时间映射不可靠，请重新准备该条代理');
  }
  function toOriginal(t: number) {
    if (t <= 0) return 0;
    if (t >= x.at(-1)!) return y.at(-1)!;
    let lo = 0, hi = x.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (x[mid] <= t) lo = mid;
      else hi = mid;
    }
    return y[lo] + Math.round((t - x[lo]) * (y[hi] - y[lo]) / (x[hi] - x[lo]));
  }
  return { toOriginal, timing: source.timing, evidence: {
    method: 'packet-pts/1', frames: source.frames.length, originalStartUs: source.timing.sourceStartUs,
    inputStartUs: input.timing.sourceStartUs, durationUs: source.timing.durationUs,
    maxDeltaUs: x.reduce((max, t, i) => Math.max(max, Math.abs(t - y[i])), 0),
  } };
}

export type AnalysisClock = Awaited<ReturnType<typeof analysisClock>>;

// Only media-relative positions are mapped. Sampling steps, scores and durations are not positions.
const positions = new Set(['startUs', 'endUs', 'timeUs', 'doneUs', 'prepUs', 'firstFrameUs', 'lastFrameUs',
  'firstDecodableUs', 'lastDecodableUs', 'frameTimesUs', 'startFramesUs', 'doneFramesUs', 'coverFrameTimesUs',
  'windowUs', 'endpointUs', 'intervals']);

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
