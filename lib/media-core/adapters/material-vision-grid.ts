import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../../ffmpeg.ts';
import { INLINE_TAIL_FRAME_OFFSET, formatInlineTailFrameId, hasFormalTailFrameCoverage } from '../luna-boundary/formal-tail.ts';
import { prepareLunaVideo, probeLunaVideoStreamTiming } from '../luna-boundary/probe.ts';
import { lunaReviewFrameSelection, type LunaPreparedFrame } from '../luna-boundary/sampling.ts';
import type { VideoActionFrame } from './video-analysis-prompt.ts';
import { MATERIAL_STEADY_FRAME_SIDE, MATERIAL_STEADY_SAMPLE_FPS, readMaterialSteadyEdges } from './material-steady-edges.ts';

export const MATERIAL_VISION_GRID_METHOD = 'material-vision-grid/1';
const US = 1_000_000;

/** The latest valid picture and the first picture are always included. */
export function materialGridSamples(frames: readonly LunaPreparedFrame[], durationUs: number): LunaPreparedFrame[][] {
  const unique = frames.filter((frame, index) => index === 0 || frame.timeUs > frames[index - 1].timeUs);
  if (unique.length < 2) return unique.map(frame => [frame]);
  const count = durationUs < 8 * US ? 6 : durationUs < 15 * US ? 9 : 12;
  const end = unique.at(-1)!;
  const step = end.timeUs / (count - 1);
  const candidates: LunaPreparedFrame[][] = [[unique[0]]];
  let position = 1;
  const radius = Math.min(0.35 * US, step / 3);
  for (let index = 1; index < count - 1; index++) {
    const center = index * step;
    const high = center + step / 2;
    const available: LunaPreparedFrame[] = [];
    while (position < unique.length - 1 && unique[position].timeUs < high) {
      if (unique[position].timeUs >= center - step / 2) available.push(unique[position]);
      position++;
    }
    if (!available.length) continue;
    const nearest = (time: number) => available.reduce((best, frame) =>
      Math.abs(frame.timeUs - time) < Math.abs(best.timeUs - time) ? frame : best);
    candidates.push([...new Set([nearest(center - radius), nearest(center), nearest(center + radius)])]);
  }
  candidates.push([end]);
  return candidates;
}

async function renderMaterialGrid(files: readonly string[], frames: readonly VideoActionFrame[]): Promise<Buffer> {
  const columns = Math.min(3, frames.length);
  const width = 360;
  const height = 420;
  const labelHeight = 32;
  const pitch = height + labelHeight;
  const overlays = await Promise.all(files.map(async (file, index) => {
    const left = index % columns * width;
    const top = Math.floor(index / columns) * pitch;
    const picture = await sharp(file).resize(width, height, { fit: 'contain', background: '#111716' }).toBuffer();
    const label = `F${frames[index].index}    ${(frames[index].timeUs / US).toFixed(3)} s`;
    const text = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${labelHeight}">`
      + `<rect width="100%" height="100%" fill="#263634"/><text x="12" y="22" font-family="monospace" font-size="18" fill="white">${label}</text></svg>`);
    return [{ input: picture, top, left }, { input: text, top: top + height, left }];
  }));
  return sharp({ create: { width: columns * width, height: Math.ceil(frames.length / columns) * pitch,
    channels: 3, background: '#111716' } }).composite(overlays.flat()).jpeg({ quality: 83 }).toBuffer();
}

type GridInput = { filePath: string; cacheDir: string; signal?: AbortSignal };
type PreparedSource = Awaited<ReturnType<typeof prepareLunaVideo>>;

function readCapturedFrames(dir: string, prefix: 'f' | 't', log: string) {
  const files = fs.readdirSync(dir).filter(file => file.startsWith(prefix) && /^[ft]\d{4}\.jpg$/u.test(file))
    .sort().map(file => path.join(dir, file));
  const timeBase = /config in time_base:\s*(\d+)\/(\d+)/u.exec(log);
  const times = timeBase ? [...log.matchAll(/\bn:\s*\d+\s+pts:\s*(-?\d+)/gu)]
    .map(match => Math.round(Number(match[1]) * US * Number(timeBase[1]) / Number(timeBase[2]))) : [];
  return { files, times };
}

async function captureMaterialFrames(input: GridInput, select: string, source: { size: number; mtimeMs: number },
  options: { steadyDurationUs?: number; maxFrames?: number; tailSelect?: string } = {}) {
  const { steadyDurationUs, maxFrames, tailSelect } = options;
  fs.mkdirSync(input.cacheDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(input.cacheDir, 'grid-'));
  const gray = steadyDurationUs !== undefined && steadyDurationUs <= 180 * US ? path.join(dir, 'steady.gray') : null;
  const imageFilter = (expression: string, label: string) =>
    `select='${expression}',scale=420:420:force_original_aspect_ratio=decrease,showinfo${label}`;
  const steadyFilter = `setpts=PTS-STARTPTS,fps=${MATERIAL_STEADY_SAMPLE_FPS},scale=${MATERIAL_STEADY_FRAME_SIDE}:${MATERIAL_STEADY_FRAME_SIDE}:flags=area,format=gray`;
  // The overview, steady samples and optional tail share FFmpeg's display orientation conversion.
  const sources = ['[pictures]', ...(gray ? ['[samples]'] : []), ...(tailSelect ? ['[tail]'] : [])];
  const overview = imageFilter(select, tailSelect ? '@overview' : '');
  const graph = [`[0:v:0]split=${sources.length}${sources.join('')}`, `[pictures]${overview}[tiles]`,
    ...(gray ? [`[samples]${steadyFilter}[steady]`] : []),
    ...(tailSelect ? [`[tail]${imageFilter(tailSelect, '@dense_tail')}[tail_tiles]`] : [])];
  const imageInput = sources.length > 1 ? ['-filter_complex', graph.join(';'), '-map', '[tiles]']
    : ['-map', '0:v:0', '-vf', overview];
  const grayOutput = gray ? ['-map', '[steady]', '-an',
    '-f', 'rawvideo', '-c:v', 'rawvideo', '-threads:v', '1', gray] : [];
  const tailOutput = tailSelect ? ['-map', '[tail_tiles]', '-an', '-fps_mode', 'passthrough',
    '-q:v', '4', path.join(dir, 't%04d.jpg')] : [];
  let stderr = '';
  await runFfmpeg(['-copyts', '-i', input.filePath, ...imageInput, '-an',
    '-fps_mode', 'passthrough', ...(maxFrames ? ['-frames:v', String(maxFrames)] : []),
    '-q:v', '4', '-y', path.join(dir, 'f%04d.jpg'), ...grayOutput, ...tailOutput],
  { signal: input.signal, timeoutMs: 180_000, onStderrChunk: chunk => { stderr = (stderr + chunk).slice(-200_000); } });
  input.signal?.throwIfAborted();
  const logsFor = (label: string) => stderr.split('\n').filter(line => line.includes(`[showinfo@${label} @`)).join('\n');
  const { files, times } = readCapturedFrames(dir, 'f', tailSelect ? logsFor('overview') : stderr);
  const tail = tailSelect ? readCapturedFrames(dir, 't', logsFor('dense_tail')) : null;
  const stat = fs.statSync(input.filePath);
  if (!files.length || files.length !== times.length || stat.size !== source.size || stat.mtimeMs !== source.mtimeMs) {
    throw new Error('素材宫格抽帧与原片时间无法核对，请重新分析');
  }
  return { files, times, steady: gray ? readMaterialSteadyEdges(fs.readFileSync(gray), steadyDurationUs!) : null,
    tail: tail && tail.files.length === tail.times.length ? tail : null };
}

async function extractExactMaterialFrames(input: GridInput, source: PreparedSource, candidates: readonly LunaPreparedFrame[],
  measureSteady = false) {
  const captured = await captureMaterialFrames(input, candidates.map(frame => `eq(n,${frame.sourceIndex})`).join('+'),
    source.source, { steadyDurationUs: measureSteady ? source.timing.durationUs : undefined, maxFrames: candidates.length });
  if (captured.times.length !== candidates.length
    || candidates.some((frame, index) => Math.abs(captured.times[index] - frame.sourcePtsUs) > 1_000)) {
    throw new Error('素材宫格抽帧时刻和解码时间戳不一致');
  }
  return captured;
}

async function gridCandidates(input: GridInput, includeDenseTail: boolean) {
  const stat = fs.statSync(input.filePath);
  const timing = await probeLunaVideoStreamTiming(input);
  const count = timing.durationUs < 8 * US ? 6 : timing.durationUs < 15 * US ? 9 : 12;
  const tailWindowUs = Math.max(250_000, Math.round(2 * US / (timing.frameRate ?? 25)));
  const finalWindowStartUs = timing.durationUs - tailWindowUs;
  const step = timing.durationUs / (count - 1);
  const radius = Math.min(0.35 * US, step / 3);
  const absoluteSeconds = (relativeUs: number) => ((timing.sourceStartUs + relativeUs) / US).toFixed(6);
  const select = ['eq(n,0)', `gte(t,${absoluteSeconds(finalWindowStartUs)})`];
  for (let index = 1; index < count - 1; index++) {
    for (const shift of [-radius, 0, radius]) {
      const target = absoluteSeconds(index * step + shift);
      select.push(`gte(t,${target})*lt(prev_selected_t,${target})`);
    }
  }
  let tailSelect: string | undefined;
  const denseTailStartUs = Math.max(0, timing.durationUs - US);
  if (includeDenseTail && denseTailStartUs < finalWindowStartUs) {
    // The overview already captures every image in the terminal window.
    const times = new Set([denseTailStartUs]);
    for (let timeUs = Math.ceil(denseTailStartUs / 100_000) * 100_000; timeUs < finalWindowStartUs; timeUs += 100_000) {
      times.add(timeUs);
    }
    tailSelect = [...times].map(timeUs => {
      const target = absoluteSeconds(timeUs);
      return `gte(t,${target})*(isnan(prev_selected_t)+lt(prev_selected_t,${target}))`;
    }).join('+');
  }
  const capture = await captureMaterialFrames(input, select.join('+'), stat, { steadyDurationUs: timing.durationUs, tailSelect });
  const first = capture.times[0];
  const last = capture.times.at(-1)!;
  // The selection retains every picture in the tail window. If the stream's declared
  // timing does not cover a real tail window, use the full timestamp scan for that file.
  if (Math.abs(first - timing.sourceStartUs) <= 1_000 && last >= timing.sourceEndUs - tailWindowUs
    && last < timing.sourceEndUs && capture.times.every((time, index) => !index || time > capture.times[index - 1])) {
    const frames = capture.times.map((sourcePtsUs, sourceIndex) => ({ sourceIndex, sourcePtsUs,
      timeUs: sourcePtsUs - first, frameId: '' }));
    const groups = materialGridSamples(frames, timing.durationUs);
    let tail = null;
    if (includeDenseTail && (!tailSelect || capture.tail)) {
      const terminal = new Map<number, string>();
      capture.tail?.times.forEach((time, index) => terminal.set(time, capture.tail!.files[index]));
      for (const frame of frames) {
        if (frame.sourcePtsUs >= timing.sourceStartUs + finalWindowStartUs) {
          terminal.set(frame.sourcePtsUs, capture.files[frame.sourceIndex]);
        }
      }
      const orderedTimes = [...terminal.keys()].sort((left, right) => left - right);
      tail = { times: orderedTimes, files: orderedTimes.map(time => terminal.get(time)!) };
    }
    return { groups, files: groups.flat().map(frame => capture.files[frame.sourceIndex]), steady: capture.steady, identity: stat,
      timing: { ...timing, sourceStartUs: first, firstFrameSourcePtsUs: first, lastFrameSourcePtsUs: last },
      capture: 'single-pass' as const, tail };
  }
  const source = await prepareLunaVideo(input);
  const groups = materialGridSamples(source.frames, source.timing.durationUs);
  const { files, steady } = await extractExactMaterialFrames(input, source, groups.flat(), true);
  return { groups, files, steady, identity: source.source, timing: source.timing, capture: 'full-timestamps' as const, tail: null };
}

async function renderDenseTail(tail: { files: string[]; times: number[] },
  timing: Pick<PreparedSource['timing'], 'durationUs' | 'sourceStartUs' | 'lastFrameSourcePtsUs'>) {
  if (tail.times.at(-1) !== timing.lastFrameSourcePtsUs) return null;
  const interval = { startUs: Math.max(0, timing.durationUs - US), endUs: timing.durationUs };
  const candidates = tail.times.map((sourcePtsUs, sourceIndex) => ({ sourcePtsUs, sourceIndex,
    timeUs: sourcePtsUs - timing.sourceStartUs, frameId: formatInlineTailFrameId(sourceIndex) }));
  const { denseFrames: frames } = lunaReviewFrameSelection({ denseFrames: candidates,
    coarseFrames: [], durationUs: timing.durationUs, intervals: [interval] });
  if (!hasFormalTailFrameCoverage(frames, timing.durationUs)) return null;
  const labels = frames.map(frame => ({ index: INLINE_TAIL_FRAME_OFFSET + frame.sourceIndex, timeUs: frame.timeUs }));
  const jpeg = await renderMaterialGrid(frames.map(frame => tail.files[frame.sourceIndex]), labels);
  return { frames, interval, jpeg };
}

export async function prepareMaterialVisionGrid(input: GridInput, options?: { includeDenseTail?: boolean }) {
  const { groups, files, steady, timing, identity, capture, tail } = await gridCandidates(input, options?.includeDenseTail === true);
  const candidates = groups.flat();
  const previews = await Promise.all(files.map(file => sharp(file).resize(32, 32, { fit: 'fill' }).greyscale().raw().toBuffer()));
  const motion = previews.map((preview, index) => index === 0 ? 0
    : preview.reduce((total, pixel, offset) => total + Math.abs(pixel - previews[index - 1][offset]), 0));
  let offset = 0;
  const chosen = groups.map(group => {
    const limit = offset + group.length;
    let best = offset;
    for (let index = offset + 1; index < limit; index++) if (motion[index] > motion[best]) best = index;
    offset = limit;
    return best;
  });
  const frames = chosen.map((index, position) => ({ index: position + 1, timeUs: candidates[index].timeUs }));
  const jpeg = await renderMaterialGrid(chosen.map(index => files[index]), frames);
  const denseTail = tail ? await renderDenseTail(tail, timing) : null;
  input.signal?.throwIfAborted();
  return { timing, identity, frames, jpeg, steady, capture, denseTail, columns: Math.min(3, frames.length) };
}

export function materialActionWindow(source: readonly LunaPreparedFrame[], coarse: readonly VideoActionFrame[], frame: unknown) {
  if (typeof frame !== 'number' || !Number.isSafeInteger(frame) || frame < 1 || frame > coarse.length) return [];
  const timeUs = coarse[frame - 1].timeUs;
  const maxGap = 250_000;
  const count = 12;
  const maxSpan = (count - 1) * maxGap;
  const narrowedSpan = (count - 1) * (maxGap - 40_000);
  const rawBefore = Math.max(0, (coarse[frame - 2]?.timeUs ?? timeUs) - 160_000);
  const after = timeUs + 160_000;
  // 长镜头相邻宫格间隔超过密集窗口跨度时，以目标格为右界收窄窗口（预留 25fps 帧量化余量），避免误清空动作完成打点。
  const before = after - rawBefore > maxSpan ? Math.max(0, after - narrowedSpan) : rawBefore;
  const interval = source.filter((item, i) => item.timeUs >= before && item.timeUs <= after
    && (i === 0 || item.timeUs > source[i - 1].timeUs));
  if (interval.length < 2) return [];
  const from = interval[0].timeUs;
  const to = interval.at(-1)!.timeUs;
  const targets = Math.min(interval.length, count);
  const selected = [...new Set(Array.from({ length: targets }, (_, index) => {
    const target = from + (to - from) * index / (targets - 1);
    return interval.reduce((best, item) => Math.abs(item.timeUs - target) < Math.abs(best.timeUs - target) ? item : best);
  }))];
  return selected.some((item, index) => index > 0 && item.timeUs - selected[index - 1].timeUs > maxGap) ? [] : selected;
}

export async function prepareMaterialActionGrids(input: GridInput, source: PreparedSource,
  windows: readonly [readonly LunaPreparedFrame[], readonly LunaPreparedFrame[]]) {
  // Decode through the later window once. Each grid keeps its own order and frame numbers.
  const byIndex = new Map(windows.flat().map(frame => [frame.sourceIndex, frame]));
  const candidates = [...byIndex.values()].sort((left, right) => left.sourceIndex - right.sourceIndex);
  const { files } = await extractExactMaterialFrames(input, source, candidates);
  const filesByIndex = new Map(candidates.map((frame, index) => [frame.sourceIndex, files[index]]));
  const grids = await Promise.all(windows.map(async window => {
    const frames = window.map(({ timeUs }, index) => ({ index: index + 1, timeUs }));
    const jpeg = await renderMaterialGrid(window.map(frame => filesByIndex.get(frame.sourceIndex)!), frames);
    return { frames, jpeg };
  }));
  input.signal?.throwIfAborted();
  return grids;
}
