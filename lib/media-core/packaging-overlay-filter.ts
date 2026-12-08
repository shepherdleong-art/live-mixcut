export interface PackagingOverlayCueAsset {
  id: string;
  pngPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
  startSec: number;
  fadeStartSec: number;
  fadeEndSec: number;
}

export interface PackagingOverlayCompositeInput {
  videoPath: string;
  outputPath: string;
  coverPngPath: string;
  coverSec: number;
  totalSec: number;
  fps: number;
  cues: readonly PackagingOverlayCueAsset[];
  /** The shared export runner can insert the platform-selected encoder. */
  includeEncoder?: boolean;
}

export interface PackagingOverlayGraphInput {
  baseLabel: string;
  coverInput: number;
  cueInputStart: number;
  coverSec: number;
  fps: number;
  cues: readonly PackagingOverlayCueAsset[];
  labelPrefix?: string;
}

const COVER_FADE_SEC = 0.18;
const CUE_FADE_SEC = 0.3;
const BACK_C1 = 1.70158;
const BACK_C3 = 2.70158;

function f(value: number): string {
  return Number(value).toFixed(6);
}

function backOut(progress: string): string {
  return `(1+${BACK_C3}*pow(${progress}-1,3)+${BACK_C1}*pow(${progress}-1,2))`;
}

function backIn(progress: string): string {
  return `(${BACK_C3}*pow(${progress},3)-${BACK_C1}*pow(${progress},2))`;
}

/**
 * 便签 cue 在输入里的帧窗口。
 *
 * 生产给 cue PNG 的输入是 `-loop 1 -framerate <fps> -t <fadeEndSec>`，第一帧 pts=0，
 * 第 k 帧 pts=k/fps。overlay 的 `enable='between(t,startSec,fadeEndSec)'` 只让
 * `startSec <= t <= fadeEndSec` 的主帧去配 cue 流，所以真正会被用到的 cue 帧就是
 * `[ceil(startSec*fps), ceil(fadeEndSec*fps))` 这一段。
 *
 * 减 1e-9 是浮点容差：`startSec*fps` 恰好是整数时（例如 1.8*25=45），
 * 不能让 `Math.ceil` 因为 44.99999999999999 之类的表示误差多丢一帧。
 */
function cueFrameWindow(cue: PackagingOverlayCueAsset, fps: number): { startFrame: number; endFrame: number } {
  return {
    startFrame: Math.ceil(cue.startSec * fps - 1e-9),
    endFrame: Math.ceil(cue.fadeEndSec * fps - 1e-9),
  };
}

function cueScaleExpression(cue: PackagingOverlayCueAsset): string {
  const start = f(cue.startSec);
  const fadeStart = f(cue.fadeStartSec);
  const fadeEnd = f(cue.fadeEndSec);
  const inP = `min(1,max(0,(in_time-${start})/${f(CUE_FADE_SEC)}))`;
  const outP = `min(1,max(0,(in_time-${fadeStart})/${f(CUE_FADE_SEC)}))`;
  return `if(lt(in_time,${start}),0.5,if(lt(in_time,${f(cue.startSec + CUE_FADE_SEC)}),0.5+0.5*${backOut(inP)},`
    + `if(lt(in_time,${fadeStart}),1,if(lt(in_time,${fadeEnd}),1-0.3*${backIn(outP)},0.001))))`;
}

function cueAlphaExpression(cue: PackagingOverlayCueAsset): string {
  const start = f(cue.startSec);
  const fadeStart = f(cue.fadeStartSec);
  const fadeEnd = f(cue.fadeEndSec);
  const inP = `min(1,max(0,(T-${start})/${f(CUE_FADE_SEC)}))`;
  const outP = `min(1,max(0,(T-${fadeStart})/${f(CUE_FADE_SEC)}))`;
  return `clip(if(lt(T,${start}),0,if(lt(T,${f(cue.startSec + CUE_FADE_SEC)}),${backOut(inP)},`
    + `if(lt(T,${fadeStart}),1,if(lt(T,${fadeEnd}),1-${backIn(outP)},0)))),0,1)`;
}

function coverOverlayExpressions(coverSec: number): {
  y: string;
  alpha: string;
} {
  const start = Math.max(0, coverSec - COVER_FADE_SEC);
  const progress = `min(1,max(0,(T-${f(start)})/${f(COVER_FADE_SEC)}))`;
  return {
    y: `if(lt(t,${f(start)}),0,-18*pow(${progress.replaceAll('T', 't')},2))`,
    alpha: `clip(if(lt(T,${f(start)}),1,1-pow(${progress},2)),0,1)`,
  };
}

export function buildPackagingOverlayCompositeArgs(input: PackagingOverlayCompositeInput): string[] {
  if (!Number.isFinite(input.coverSec) || input.coverSec <= 0) throw new Error('封面时长无效');
  if (!Number.isFinite(input.totalSec) || input.totalSec < input.coverSec) throw new Error('成片时长无效');
  if (!Number.isSafeInteger(input.fps) || input.fps <= 0) throw new Error('成片帧率无效');
  const graph = buildPackagingOverlayFilters({
    baseLabel: '0:v',
    coverInput: 1,
    cueInputStart: 2,
    coverSec: input.coverSec,
    fps: input.fps,
    cues: input.cues,
  });
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-i', input.videoPath,
    // 封面只在 [0, coverSec) 有内容，滤镜链里还有 trim 兜底；这里少喂一点就不必让
    // image2 循环解 750 帧 PNG。
    '-loop', '1', '-framerate', String(input.fps), '-t', f(input.coverSec), '-i', input.coverPngPath,
    ...input.cues.flatMap(cue => [
      '-loop', '1', '-framerate', String(input.fps), '-t', f(cue.fadeEndSec), '-i', cue.pngPath,
    ]),
    '-filter_complex', graph.filters.join(';'),
    '-map', `[${graph.lastLabel}]`, '-map', '0:a?',
    ...(input.includeEncoder === false ? [] : ['-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast']),
    '-pix_fmt', 'yuv420p',
    '-c:a', 'copy', '-movflags', '+faststart',
    '-t', f(input.totalSec),
    input.outputPath,
  ];
}

/**
 * Build only the packaging overlay chain. The caller owns the inputs and may
 * append this graph to a larger single-pass render.
 *
 * 性能约束（工单 06 归因）：`geq` 是逐像素表达式求值，`overlay` 的 `enable` 只
 * 拦得住叠加那一步，拦不住上游。所以每条输入都先用 `trim` 收到自己真正会被用到的
 * 时间窗，再进 `pad`/`zoompan`/`geq`：
 *
 * - 封面：`[0, coverSec)`，之后靠 `overlay` 的 `eof_action=pass:repeatlast=0` 透传。
 * - 便签：`[startSec, fadeEndSec)`，`zoompan` 会把输出 PTS 从 0 重新编号，
 *   所以 `geq` 之前必须 `setpts` 推回绝对时间轴，`T` 才等于成片时间。
 *
 * 这样逐像素运算只跑真实的 20 帧封面 + 每 cue ~30 帧便签，而不是整条时间轴。
 */
export function buildPackagingOverlayFilters(input: PackagingOverlayGraphInput): {
  filters: string[];
  lastLabel: string;
} {
  if (!Number.isFinite(input.coverSec) || input.coverSec <= 0) throw new Error('封面时长无效');
  if (!Number.isSafeInteger(input.fps) || input.fps <= 0) throw new Error('成片帧率无效');
  const prefix = input.labelPrefix ?? '';
  const label = (name: string): string => `${prefix}${name}`;
  const cover = coverOverlayExpressions(input.coverSec);
  const filters = [
    `[${input.baseLabel}]format=rgba[${label('base0')}]`,
    // trim 在所有逐像素滤镜之前：只有 [0, coverSec) 的帧会被解码/求值。
    `[${input.coverInput}:v]trim=duration=${f(input.coverSec)},format=rgba,`
      + `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${cover.alpha}'[${label('cover')}]`,
    `[${label('base0')}][${label('cover')}]overlay=x=0:y='${cover.y}':enable='lte(t,${f(input.coverSec)})':eof_action=pass:repeatlast=0[${label('v0')}]`,
  ];
  let last = label('v0');
  input.cues.forEach((cue, index) => {
    const scale = cueScaleExpression(cue);
    const alpha = cueAlphaExpression(cue);
    const centerX = cue.x + cue.width / 2;
    const centerY = cue.y + cue.height / 2;
    const canvasWidth = Math.ceil(cue.width * 3 / 2) * 2;
    const canvasHeight = Math.ceil(cue.height * 3 / 2) * 2;
    const { startFrame, endFrame } = cueFrameWindow(cue, input.fps);
    const cueLabel = label(`cue${index}`);
    const next = label(`v${index + 1}`);
    filters.push(
      `[${input.cueInputStart + index}:v]trim=start_frame=${startFrame}:end_frame=${endFrame},format=rgba,`
        + `pad=iw*3:ih*3:(ow-iw)/2:(oh-ih)/2:color=black@0,`
        + `zoompan=z='${scale}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:`
        + `s=${canvasWidth}x${canvasHeight}:fps=${input.fps},`
        // zoompan 的输出 PTS = 第 k 帧/fps（从 0 起），geq 的 T 会因此丢掉时间轴偏移。
        // 用整数帧号恢复绝对 PTS：第 startFrame 帧回到 startSec 所在的帧网格。
        + `format=rgba,setpts=PTS+${startFrame}/${input.fps}/TB,`
        + `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${alpha}'[${cueLabel}]`,
      `[${last}][${cueLabel}]overlay=x='${f(centerX - canvasWidth / 2)}':y='${f(centerY - canvasHeight / 2)}':`
        + `enable='between(t,${f(cue.startSec)},${f(cue.fadeEndSec)})':eof_action=pass:repeatlast=0[${next}]`,
    );
    last = next;
  });
  return { filters, lastLabel: last };
}
