import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../../ffmpeg.ts';
import { withMediaLane } from '../media-work-pool.ts';
import {
  CPU_MATERIAL_DECODE_PLAN, materialDecodeAccelerator, materialDecodeOrientationFilter, materialDecodePlan,
  readMaterialDecodeApplied, type MaterialDecodeApplied, type MaterialDecodeController, type MaterialDecodePlan,
  type MaterialDecoder,
} from '../hw-decode.ts';
import { INLINE_TAIL_FRAME_OFFSET, formatInlineTailFrameId, hasFormalTailFrameCoverage } from '../luna-boundary/formal-tail.ts';
import { prepareLunaVideo, probeLunaVideoStreamTiming, type LunaVideoStreamTiming } from '../luna-boundary/probe.ts';
import { lunaReviewFrameSelection, type LunaPreparedFrame } from '../luna-boundary/sampling.ts';
import { videoActionFrameLabel, type VideoActionFrame } from './video-analysis-prompt.ts';
import { MATERIAL_STEADY_FRAME_SIDE, MATERIAL_STEADY_SAMPLE_FPS, readMaterialSteadyEdges } from './material-steady-edges.ts';
import { VISION_CONSERVATIVE_MAX_ENCODED_BYTES, VISION_CONSERVATIVE_MAX_IMAGES } from '../vision-image-capacity.ts';
import { MATERIAL_SELLING_POINT_SAMPLE_COUNT } from '../../live-mixcut/formula/material-selling-point-evidence.ts';

/** 宫格方法版本：改单格尺寸/格数策略时要升版本，否则旧缓存会被当成同一种图片布局。 */
export const MATERIAL_VISION_GRID_METHOD = 'material-vision-grid/2';
/** 旧版本产出的分析仍算宫格：只比较等值会让这些缓存丢掉宫格专用的边界规则。 */
const LEGACY_MATERIAL_VISION_GRID_METHODS: readonly string[] = ['material-vision-grid/1'];

export function isMaterialVisionGridLayout(value: unknown): boolean {
  return typeof value === 'string'
    && (value === MATERIAL_VISION_GRID_METHOD || LEGACY_MATERIAL_VISION_GRID_METHODS.includes(value));
}

const US = 1_000_000;
export const MATERIAL_GRID_JPEG_QUALITY = 83;
export const MATERIAL_GRID_LABEL_HEIGHT = 32;
/** 未声明容量的模型按保守上限校验；一条请求最多 2～4 张图，不照抄 Luna 的 60 张。 */
export const MATERIAL_GRID_CONSERVATIVE_MAX_IMAGES = 4;
export const MATERIAL_GRID_CONSERVATIVE_MAX_ENCODED_BYTES = 8 * 1024 * 1024;

export interface GridCellResolution { width: number; height: number; labelHeight: number }

export type MaterialGridImageKind = 'overview' | 'denseTail' | 'action';

export interface MaterialGridImageReport {
  kind: MaterialGridImageKind;
  label: string;
  width: number;
  height: number;
  pixels: number;
  bytes: number;
  quality: number;
  cells: number;
  cellWidth: number;
  cellHeight: number;
  cellPixels: number;
}

export interface MaterialGridCapacity { maxImages: number; maxEncodedBytes: number }

/** 格数是全片宫的单一来源，采样与候选选择必须用同一个值。 */
export function materialGridCellCount(durationUs: number): number {
  return durationUs < 8 * US ? 6 : durationUs < 15 * US ? 9 : 12;
}

/**
 * 按格数与场景调单格分辨率：格数越少单格越大（6 格多为短视频特写/验证镜头），
 * 末秒密集宫格与快动作局部复核单列一档。整张宽度 ≤ 1560、总像素 ≤ 约 260 万。
 */
export function materialGridCellSize(input: { cells: number; kind: MaterialGridImageKind }): GridCellResolution {
  const labelHeight = MATERIAL_GRID_LABEL_HEIGHT;
  if (input.kind === 'denseTail') return { width: 420, height: 490, labelHeight };
  if (input.kind === 'action') return { width: 400, height: 400, labelHeight };
  if (input.cells >= 12) return { width: 360, height: 420, labelHeight };
  if (input.cells >= 9) return { width: 460, height: 540, labelHeight };
  return { width: 520, height: 600, labelHeight };
}

/** The latest valid picture and the first picture are always included. */
export function materialGridSamples(frames: readonly LunaPreparedFrame[], durationUs: number): LunaPreparedFrame[][] {
  const unique = frames.filter((frame, index) => index === 0 || frame.timeUs > frames[index - 1].timeUs);
  if (unique.length < 2) return unique.map(frame => [frame]);
  const count = materialGridCellCount(durationUs);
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

async function renderMaterialGrid(input: {
  kind: MaterialGridImageKind; label: string; files: readonly string[];
  frames: readonly VideoActionFrame[]; cell: GridCellResolution;
}): Promise<{ jpeg: Buffer; report: MaterialGridImageReport }> {
  const { files, frames, cell, kind, label } = input;
  const columns = Math.min(3, frames.length);
  const { width, height, labelHeight } = cell;
  const pitch = height + labelHeight;
  const overlays = await Promise.all(files.map(async (file, index) => {
    const left = index % columns * width;
    const top = Math.floor(index / columns) * pitch;
    const picture = await sharp(file).resize(width, height, { fit: 'contain', background: '#111716' }).toBuffer();
    const text = `F${frames[index].index}    ${(frames[index].timeUs / US).toFixed(3)} s`;
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${labelHeight}">`
      + `<rect width="100%" height="100%" fill="#263634"/><text x="12" y="22" font-family="monospace" font-size="18" fill="white">${text}</text></svg>`);
    return [{ input: picture, top, left }, { input: svg, top: top + height, left }];
  }));
  const jpeg = await sharp({ create: { width: columns * width, height: Math.ceil(frames.length / columns) * pitch,
    channels: 3, background: '#111716' } }).composite(overlays.flat()).jpeg({ quality: MATERIAL_GRID_JPEG_QUALITY }).toBuffer();
  const fullWidth = columns * width;
  const fullHeight = Math.ceil(frames.length / columns) * pitch;
  return { jpeg, report: {
    kind, label, width: fullWidth, height: fullHeight, pixels: fullWidth * fullHeight,
    bytes: jpeg.byteLength, quality: MATERIAL_GRID_JPEG_QUALITY, cells: frames.length,
    cellWidth: width, cellHeight: height, cellPixels: width * height,
  } };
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

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * 图片分支滤镜。硬解把帧留在显存里时，`hwdownload` 必须写在 `select` 之后：
 * 只下载被选中的那几帧，否则每帧都过一遍 PCIe，比软解还慢（本机实测 2.5–2.9 倍）。
 * 显示方向也要在下载之后补一次——硬件解码不会自动按 display matrix 旋转。
 */
export function materialImageFilter(expression: string, label: string, size: GridCellResolution,
  decode: MaterialDecodePlan = CPU_MATERIAL_DECODE_PLAN, rotation: 0 | 90 | 180 | 270 | null = 0): string {
  const download = decode.needsDownload
    ? ['hwdownload', 'format=nv12', ...(materialDecodeOrientationFilter(rotation) ? [materialDecodeOrientationFilter(rotation)] : [])]
      .join(',') + ','
    : '';
  return `select='${expression}',${download}scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,showinfo${label}`;
}

/** 低清稳态分支。`fps` 必须写在 `hwdownload` 之前：30fps 的 4K 只下载 10fps 的帧。 */
export function materialSteadyFilter(decode: MaterialDecodePlan = CPU_MATERIAL_DECODE_PLAN,
  rotation: 0 | 90 | 180 | 270 | null = 0): string {
  const orientation = decode.needsDownload ? materialDecodeOrientationFilter(rotation) : '';
  const download = decode.needsDownload
    ? ['hwdownload', 'format=nv12', ...(orientation ? [orientation] : [])].join(',') + ','
    : '';
  return `setpts=PTS-STARTPTS,fps=${MATERIAL_STEADY_SAMPLE_FPS},${download}`
    + `scale=${MATERIAL_STEADY_FRAME_SIDE}:${MATERIAL_STEADY_FRAME_SIDE}:flags=area,format=gray`;
}

/** 输入项参数：`-hwaccel*` 必须写在 `-i` 之前（与 preview-proxy/transcode.ts 的顺序一致）。 */
export function materialDecodeInputArgs(decode: MaterialDecodePlan = CPU_MATERIAL_DECODE_PLAN): string[] {
  return [...(decode.hwaccel ? ['-hwaccel', decode.hwaccel] : []),
    ...(decode.hwOutputFormat ? ['-hwaccel_output_format', decode.hwOutputFormat] : [])];
}

async function captureMaterialFrames(input: GridInput, select: string, source: { size: number; mtimeMs: number },
  options: {
    steadyDurationUs?: number; maxFrames?: number; tailSelect?: string;
    /** 缺省 CPU 软解，行为与改造前完全一致。 */
    decode?: MaterialDecodePlan;
    /** 显示方向；只在硬解路径需要自己补旋转（软解由 ffmpeg autorotate 处理）。 */
    rotation?: 0 | 90 | 180 | 270 | null;
    cell: GridCellResolution;
    tailCell?: GridCellResolution;
    /** 测试注入：默认用 lib/ffmpeg.ts 的 runFfmpeg。 */
    run?: typeof runFfmpeg;
  }) {
  const { steadyDurationUs, maxFrames, tailSelect, cell } = options;
  const tailCell = options.tailCell ?? cell;
  const run = options.run ?? runFfmpeg;
  const decode = options.decode ?? CPU_MATERIAL_DECODE_PLAN;
  const rotation = decode.needsDownload ? options.rotation ?? 0 : 0;
  fs.mkdirSync(input.cacheDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(input.cacheDir, 'grid-'));
  const gray = steadyDurationUs !== undefined && steadyDurationUs <= 180 * US ? path.join(dir, 'steady.gray') : null;
  const imageFilter = (expression: string, label: string, size: GridCellResolution) =>
    materialImageFilter(expression, label, size, decode, rotation);
  const steadyFilter = materialSteadyFilter(decode, rotation);
  // The overview, steady samples and optional tail share FFmpeg's display orientation conversion.
  const sources = ['[pictures]', ...(gray ? ['[samples]'] : []), ...(tailSelect ? ['[tail]'] : [])];
  const overview = imageFilter(select, tailSelect ? '@overview' : '', cell);
  const graph = [`[0:v:0]split=${sources.length}${sources.join('')}`, `[pictures]${overview}[tiles]`,
    ...(gray ? [`[samples]${steadyFilter}[steady]`] : []),
    ...(tailSelect ? [`[tail]${imageFilter(tailSelect, '@dense_tail', tailCell)}[tail_tiles]`] : [])];
  const imageInput = sources.length > 1 ? ['-filter_complex', graph.join(';'), '-map', '[tiles]']
    : ['-map', '0:v:0', '-vf', overview];
  const grayOutput = gray ? ['-map', '[steady]', '-an',
    '-f', 'rawvideo', '-c:v', 'rawvideo', '-threads:v', '1', gray] : [];
  const tailOutput = tailSelect ? ['-map', '[tail_tiles]', '-an', '-fps_mode', 'passthrough',
    '-q:v', '4', path.join(dir, 't%04d.jpg')] : [];
  let stderr = '';
  // 不要把 -loglevel 降下来：showinfo 的 time_base 与 pts 都在 info 级，降级会让全部校验失败。
  await run([
    ...materialDecodeInputArgs(decode),
    '-copyts', '-i', input.filePath, ...imageInput, '-an',
    '-fps_mode', 'passthrough', ...(maxFrames ? ['-frames:v', String(maxFrames)] : []),
    '-q:v', '4', '-y', path.join(dir, 'f%04d.jpg'), ...grayOutput, ...tailOutput],
  { binaryPath: decode.binaryPath, signal: input.signal, timeoutMs: 180_000,
    onStderrChunk: chunk => { stderr = (stderr + chunk).slice(-200_000); } });
  input.signal?.throwIfAborted();
  const logsFor = (label: string) => stderr.split('\n').filter(line => line.includes(`[showinfo@${label} @`)).join('\n');
  const { files, times } = readCapturedFrames(dir, 'f', tailSelect ? logsFor('overview') : stderr);
  const tail = tailSelect ? readCapturedFrames(dir, 't', logsFor('dense_tail')) : null;
  const stat = fs.statSync(input.filePath);
  if (!files.length || files.length !== times.length || stat.size !== source.size || stat.mtimeMs !== source.mtimeMs) {
    throw new Error('素材宫格抽帧与原片时间无法核对，请重新分析');
  }
  const steadyBytes = gray ? fs.readFileSync(gray) : null;
  // 硬件路径漏写 hwdownload 时灰度分支会静默产出 0 字节；显式报错才能回退 CPU。
  if (gray && (steadyDurationUs ?? 0) >= US
    && (!steadyBytes || !steadyBytes.length || steadyBytes.length % (MATERIAL_STEADY_FRAME_SIDE ** 2) !== 0)) {
    throw new Error('素材宫格低清稳态采样没有解出画面');
  }
  return { files, times, stderr,
    steady: steadyBytes ? readMaterialSteadyEdges(steadyBytes, steadyDurationUs!) : null,
    tail: tail && tail.files.length === tail.times.length ? tail : null };
}

async function extractExactMaterialFrames(input: GridInput, source: PreparedSource, candidates: readonly LunaPreparedFrame[],
  options: { cell: GridCellResolution; measureSteady?: boolean; decode?: MaterialDecodePlan; run?: typeof runFfmpeg;
    rotation?: 0 | 90 | 180 | 270 | null }) {
  const capture = await captureMaterialFrames(input,
    candidates.map(frame => `eq(n,${frame.sourceIndex})`).join('+'), source.source,
    { steadyDurationUs: options.measureSteady ? source.timing.durationUs : undefined,
      maxFrames: candidates.length, decode: options.decode, cell: options.cell, run: options.run,
      rotation: options.rotation });
  if (capture.times.length !== candidates.length
    || candidates.some((frame, index) => Math.abs(capture.times[index] - frame.sourcePtsUs) > 1_000)) {
    throw new Error('素材宫格抽帧时刻和解码时间戳不一致');
  }
  return capture;
}

function decodeControllerOf(option: MaterialDecodePlan | MaterialDecodeController | undefined): MaterialDecodeController {
  if (!option) return materialDecodeAccelerator;
  if ('select' in option) return option;
  const fixed: MaterialDecodeController = {
    select: async () => ({ plan: option, requested: option.decoder,
      applied: option.decoder === 'cpu' ? 'CPU' : '未确认', fallbacks: [] }),
    noteSuccess: () => {},
    noteFailure: () => ({ retryWithCpu: false, kind: 'unknown', detail: '' }),
    isCoolingDown: () => false,
  };
  return fixed;
}

/**
 * 跑一次抽帧：首选硬解，硬解失败且判定为"硬解不兼容"时用 CPU 再跑一次。
 * 只回退一次，绝不循环；CPU 再失败就是素材本身的问题，按现有错误文案抛出。
 */
async function captureWithDecode(input: GridInput, controller: MaterialDecodeController,
  run: (decode: MaterialDecodePlan) => ReturnType<typeof captureMaterialFrames>,
  options: { forceCpuReason?: string } = {}) {
  const selection = await controller.select({ filePath: input.filePath, signal: input.signal });
  const fallbacks = [...selection.fallbacks];
  let plan = selection.plan;
  let capture;
  if (options.forceCpuReason && plan.decoder !== 'cpu') {
    // 显示方向无法确认（镜像/未知矩阵）时不能猜：硬解不补旋转会把竖屏素材横着放进宫格。
    fallbacks.push(options.forceCpuReason);
    plan = materialDecodePlan('cpu');
  }
  try {
    capture = await run(plan);
    controller.noteSuccess(plan, capture.stderr);
  } catch (error) {
    // 中止/超时不写负缓存：一次用户点停止不该让整机硬解冷却一分钟。
    if (input.signal?.aborted || isAbortLike(error)) throw error;
    const failure = controller.noteFailure(plan, error);
    if (!failure.retryWithCpu || plan.decoder === 'cpu') throw error;
    fallbacks.push(`${plan.decoder} 运行失败（${failure.kind}）回退 CPU`);
    plan = materialDecodePlan('cpu');
    capture = await run(plan);
  }
  const confirmed = readMaterialDecodeApplied(capture.stderr, plan);
  // 生产命令保持 info 级日志（showinfo 的 time_base 与 pts 都在 info），
  // 所以拿不到 pixfmt 标记时用探测时确认的能力值，绝不假装"已硬解"。
  const actual = confirmed !== '未确认' ? confirmed
    : plan.decoder === 'cpu' ? 'CPU' : selection.applied;
  const decoders: MaterialGridDecoders = { requested: selection.requested, requestedPlan: selection.plan.decoder,
    actual, fallbacks, probeMs: selection.probeMs };
  return { capture, decoders };
}

export interface MaterialGridDecoders {
  /** 平台/环境希望用的第一档硬解。 */
  requested: MaterialDecoder;
  /** 探测后实际选中的解码器（回退前）。 */
  requestedPlan: MaterialDecoder;
  /** 从 stderr 确认的这一遍到底用了哪个解码器。 */
  actual: MaterialDecodeApplied;
  fallbacks: string[];
  probeMs?: number;
}

async function gridCandidates(input: GridInput, includeDenseTail: boolean, controller: MaterialDecodeController,
  run?: typeof runFfmpeg) {
  const stat = fs.statSync(input.filePath);
  const timing = await probeLunaVideoStreamTiming(input);
  const count = materialGridCellCount(timing.durationUs);
  const overviewCell = materialGridCellSize({ cells: count, kind: 'overview' });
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
  let denseTailCount = 0;
  const denseTailStartUs = Math.max(0, timing.durationUs - US);
  if (includeDenseTail && denseTailStartUs < finalWindowStartUs) {
    // The overview already captures every image in the terminal window.
    const times = new Set([denseTailStartUs]);
    for (let timeUs = Math.ceil(denseTailStartUs / 100_000) * 100_000; timeUs < finalWindowStartUs; timeUs += 100_000) {
      times.add(timeUs);
    }
    denseTailCount = times.size;
    tailSelect = [...times].map(timeUs => {
      const target = absoluteSeconds(timeUs);
      return `gte(t,${target})*(isnan(prev_selected_t)+lt(prev_selected_t,${target}))`;
    }).join('+');
  }
  const tailCell = materialGridCellSize({ cells: denseTailCount, kind: 'denseTail' });
  const rotation = timing.rotation;
  const { capture, decoders } = await captureWithDecode(input, controller, decode =>
    captureMaterialFrames(input, select.join('+'), stat,
      { steadyDurationUs: timing.durationUs, tailSelect, decode, cell: overviewCell, tailCell, run, rotation }),
  // 镜像/未知 display matrix 时不能猜方向：硬解不补旋转会把竖屏素材横着塞进宫格。
  { forceCpuReason: rotation === null ? '显示方向无法确认（镜像或未知 display matrix），改软解' : undefined });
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
      capture: 'single-pass' as const, tail, decoders };
  }
  const source = await prepareLunaVideo(input);
  const groups = materialGridSamples(source.frames, source.timing.durationUs);
  const exactCell = materialGridCellSize({ cells: groups.flat().length, kind: 'overview' });
  const exact = await extractExactMaterialFrames(input, source, groups.flat(),
    { measureSteady: true, cell: exactCell, run, rotation });
  return { groups, files: exact.files, steady: exact.steady, identity: source.source, timing: source.timing,
    capture: 'full-timestamps' as const, tail: null, decoders };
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
  const rendered = await renderMaterialGrid({ kind: 'denseTail', label: '末秒密集取证宫格',
    frames: labels, files: frames.map(frame => tail.files[frame.sourceIndex]),
    cell: materialGridCellSize({ cells: frames.length, kind: 'denseTail' }) });
  return { frames, interval, jpeg: rendered.jpeg, report: rendered.report };
}

function enforceGridCapacity(reports: readonly MaterialGridImageReport[], capacity?: Partial<MaterialGridCapacity>): void {
  const maxImages = Number.isSafeInteger(capacity?.maxImages) && Number(capacity?.maxImages) > 0
    ? Number(capacity?.maxImages) : MATERIAL_GRID_CONSERVATIVE_MAX_IMAGES;
  const maxBytes = Number.isSafeInteger(capacity?.maxEncodedBytes) && Number(capacity?.maxEncodedBytes) > 0
    ? Number(capacity?.maxEncodedBytes) : MATERIAL_GRID_CONSERVATIVE_MAX_ENCODED_BYTES;
  if (reports.length > maxImages) {
    throw new Error(`宫格需要 ${reports.length} 张图，超过所选模型 ${maxImages} 张容量；未截掉画面或降低采样率`);
  }
  const bytes = reports.reduce((total, report) => total + report.bytes, 0);
  if (bytes > maxBytes) {
    throw new Error(`宫格输入 ${bytes} 字节，超过所选模型 ${maxBytes} 字节容量；未压缩或稀释输入`);
  }
}

export async function prepareMaterialVisionGrid(input: GridInput, options?: {
  includeDenseTail?: boolean;
  capacity?: Partial<MaterialGridCapacity>;
  /** 测试注入口：固定解码方案，或整个选择器。 */
  decoder?: MaterialDecodePlan | MaterialDecodeController;
  /** 测试注入口：替换实际抽帧用的 runFfmpeg。 */
  run?: typeof runFfmpeg;
}) {
  // 本机解码走独立车道：在线调用并发再怎么抬，同时解码的素材数量都有上限。
  return withMediaLane('analysis', () => prepareMaterialVisionGridInner(input, options), input.signal);
}

async function prepareMaterialVisionGridInner(input: GridInput, options?: {
  includeDenseTail?: boolean;
  capacity?: Partial<MaterialGridCapacity>;
  decoder?: MaterialDecodePlan | MaterialDecodeController;
  run?: typeof runFfmpeg;
}) {
  const controller = decodeControllerOf(options?.decoder);
  const { groups, files, steady, timing, identity, capture, tail, decoders } =
    await gridCandidates(input, options?.includeDenseTail === true, controller, options?.run);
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
  const rendered = await renderMaterialGrid({ kind: 'overview', label: '全片画面宫格',
    frames, files: chosen.map(index => files[index]),
    cell: materialGridCellSize({ cells: frames.length, kind: 'overview' }) });
  const denseTail = tail ? await renderDenseTail(tail, timing) : null;
  const images = [rendered.report, ...(denseTail ? [denseTail.report] : [])];
  enforceGridCapacity(images, options?.capacity);
  input.signal?.throwIfAborted();
  for (const report of images) {
    console.info('[material-grid]', JSON.stringify({ kind: report.kind, cells: report.cells,
      width: report.width, height: report.height, pixels: report.pixels, bytes: report.bytes,
      cell: [report.cellWidth, report.cellHeight], decoder: decoders.actual }));
  }
  return { timing, identity, frames, jpeg: rendered.jpeg, steady, capture, denseTail, columns: Math.min(3, frames.length),
    images, decoders };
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
  const cell = materialGridCellSize({ cells: candidates.length, kind: 'action' });
  const { files } = await extractExactMaterialFrames(input, source, candidates, { cell });
  const filesByIndex = new Map(candidates.map((frame, index) => [frame.sourceIndex, files[index]]));
  const grids = await Promise.all(windows.map(async (window, position) => {
    const frames = window.map(({ timeUs }, index) => ({ index: index + 1, timeUs }));
    const rendered = await renderMaterialGrid({ kind: 'action', label: position === 0 ? '动作开始' : '动作完成',
      frames, files: window.map(frame => filesByIndex.get(frame.sourceIndex)!),
      cell: materialGridCellSize({ cells: frames.length, kind: 'action' }) });
    return { frames, jpeg: rendered.jpeg, report: rendered.report };
  }));
  input.signal?.throwIfAborted();
  return grids;
}

/**
 * 方案 C 定向首轮（工单 03）的独立分图采样：按真实视频流的首个到最后一个不同帧时间
 * 均匀选最多 count 个时间点（含真实首末帧）；不同帧不足 count 时只取全部不同帧，不重复补帧。
 * 输入时间已是解码/代理时间基准（微秒），代理→原片映射仍走 analysisClock/originalObservation。
 */
export function sampleUniformMaterialFrames<T extends { timeUs: number }>(
  frames: readonly T[], count = MATERIAL_SELLING_POINT_SAMPLE_COUNT,
): T[] {
  const limit = Math.max(1, Math.floor(count));
  if (!frames.length) return [];
  const ordered = [...frames].sort((left, right) => left.timeUs - right.timeUs)
    .filter((frame, index, list) => index === 0 || frame.timeUs > list[index - 1]!.timeUs);
  if (ordered.length <= limit) return ordered;
  if (limit === 1) return [ordered[0]!];
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const span = last.timeUs - first.timeUs;
  const selectedIndexes: number[] = [];
  const used = new Set<number>();
  for (let index = 0; index < limit; index += 1) {
    let chosen = -1;
    if (index === 0) chosen = 0;
    else if (index === limit - 1) chosen = ordered.length - 1;
    else {
      const target = first.timeUs + (span * index) / (limit - 1);
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let candidate = 0; candidate < ordered.length; candidate += 1) {
        if (used.has(candidate)) continue;
        const distance = Math.abs(ordered[candidate]!.timeUs - target);
        if (distance < bestDistance || (distance === bestDistance && candidate < chosen)) {
          bestDistance = distance;
          chosen = candidate;
        }
      }
    }
    if (chosen < 0 || used.has(chosen)) continue;
    used.add(chosen);
    selectedIndexes.push(chosen);
  }
  return selectedIndexes.sort((left, right) => left - right).map(index => ordered[index]!);
}

export interface MaterialSampleImageReport {
  index: number;
  label: string;
  bytes: number;
}

/** 独立分图同样走模型容量检查：超过张数/编码字节上限时拒绝，不截画面、不用重复帧凑数。 */
export function enforceMaterialSampleCapacity(
  reports: readonly { bytes: number }[], capacity?: Partial<MaterialGridCapacity>,
): void {
  const maxImages = Number.isSafeInteger(capacity?.maxImages) && Number(capacity?.maxImages) > 0
    ? Number(capacity?.maxImages) : VISION_CONSERVATIVE_MAX_IMAGES;
  const maxBytes = Number.isSafeInteger(capacity?.maxEncodedBytes) && Number(capacity?.maxEncodedBytes) > 0
    ? Number(capacity?.maxEncodedBytes) : VISION_CONSERVATIVE_MAX_ENCODED_BYTES;
  if (reports.length > maxImages) {
    throw new Error(`分图需要 ${reports.length} 张图，超过所选模型 ${maxImages} 张容量；未截掉画面或降低采样率`);
  }
  const bytes = reports.reduce((total, report) => total + report.bytes, 0);
  if (bytes > maxBytes) {
    throw new Error(`分图输入 ${bytes} 字节，超过所选模型 ${maxBytes} 字节容量；未压缩或稀释输入`);
  }
}

export interface PreparedMaterialIndependentFrames {
  timing: LunaVideoStreamTiming;
  /** index 是本次首轮请求里的 1-based 图号；timeUs 是输入视频流相对时间（微秒）。 */
  frames: Array<{ index: number; timeUs: number; sourcePtsUs: number; file: string }>;
  images: Array<{ mimeType: 'image/jpeg'; imageBase64: string; label: string }>;
  reports: MaterialSampleImageReport[];
  firstFrameTimeUs: number;
  lastFrameTimeUs: number;
}

export async function prepareMaterialIndependentFrames(input: GridInput, options?: {
  count?: number;
  capacity?: Partial<MaterialGridCapacity>;
  decoder?: MaterialDecodePlan | MaterialDecodeController;
  run?: typeof runFfmpeg;
}): Promise<PreparedMaterialIndependentFrames> {
  return withMediaLane('analysis', () => prepareMaterialIndependentFramesInner(input, options), input.signal);
}

async function prepareMaterialIndependentFramesInner(input: GridInput, options?: {
  count?: number;
  capacity?: Partial<MaterialGridCapacity>;
  decoder?: MaterialDecodePlan | MaterialDecodeController;
  run?: typeof runFfmpeg;
}): Promise<PreparedMaterialIndependentFrames> {
  const stat = fs.statSync(input.filePath);
  const streamTiming = await probeLunaVideoStreamTiming(input);
  const source = await prepareLunaVideo(input);
  if (stat.size !== source.source.size || stat.mtimeMs !== source.source.mtimeMs) {
    throw new Error('素材分图抽帧期间原片发生变化，请重新分析');
  }
  const count = options?.count ?? MATERIAL_SELLING_POINT_SAMPLE_COUNT;
  const selected = sampleUniformMaterialFrames(source.frames, count);
  if (!selected.length) throw new Error('素材画面抽取失败：没有可抽取的视频帧');
  const controller = decodeControllerOf(options?.decoder);
  const rotation = streamTiming.rotation;
  // 与原有独立分图输入一致的 960 像素缩放框；标签由请求里每张图的 label/提示词时间表提供，不烧进画面。
  const cell: GridCellResolution = { width: 960, height: 960, labelHeight: 0 };
  const select = selected.map(frame => `eq(n,${frame.sourceIndex})`).join('+');
  const { capture } = await captureWithDecode(input, controller, decode =>
    captureMaterialFrames(input, select, stat, { maxFrames: selected.length, cell, decode, run: options?.run, rotation }),
  { forceCpuReason: rotation === null ? '显示方向无法确认（镜像或未知 display matrix），改软解' : undefined });
  if (capture.files.length !== selected.length || capture.times.length !== selected.length) {
    throw new Error('素材分图抽帧数量与所选时间点不一致，请重试');
  }
  for (const [index, frame] of selected.entries()) {
    if (Math.abs(capture.times[index]! - frame.sourcePtsUs) > 1_000) {
      throw new Error('素材分图抽帧时刻与视频流时间戳不一致，请重试');
    }
  }
  const images = capture.files.map((file, index) => {
    const jpeg = fs.readFileSync(file);
    const label = videoActionFrameLabel({ index: index + 1, timeUs: selected[index]!.timeUs });
    return { mimeType: 'image/jpeg' as const, imageBase64: jpeg.toString('base64'), label, bytes: jpeg.length };
  });
  const reports = images.map((image, index) => ({ index: index + 1, label: image.label, bytes: image.bytes }));
  enforceMaterialSampleCapacity(reports, options?.capacity);
  return {
    timing: { ...source.timing, rotation: streamTiming.rotation },
    frames: selected.map((frame, index) => ({
      index: index + 1, timeUs: frame.timeUs, sourcePtsUs: frame.sourcePtsUs, file: capture.files[index]!,
    })),
    images: images.map(({ mimeType, imageBase64, label }) => ({ mimeType, imageBase64, label })),
    reports,
    firstFrameTimeUs: source.frames[0]!.timeUs,
    lastFrameTimeUs: source.frames[source.frames.length - 1]!.timeUs,
  };
}
