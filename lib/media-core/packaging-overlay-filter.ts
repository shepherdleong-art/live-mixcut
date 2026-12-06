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
  const cover = coverOverlayExpressions(input.coverSec);
  const filters = [
    '[0:v]format=rgba[base0]',
    `[1:v]format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${cover.alpha}'[cover]`,
    `[base0][cover]overlay=x=0:y='${cover.y}':enable='lte(t,${f(input.coverSec)})':eof_action=pass:repeatlast=0[v0]`,
  ];
  let last = 'v0';
  input.cues.forEach((cue, index) => {
    const scale = cueScaleExpression(cue);
    const alpha = cueAlphaExpression(cue);
    const centerX = cue.x + cue.width / 2;
    const centerY = cue.y + cue.height / 2;
    const canvasWidth = Math.ceil(cue.width * 3 / 2) * 2;
    const canvasHeight = Math.ceil(cue.height * 3 / 2) * 2;
    const label = `cue${index}`;
    const next = `v${index + 1}`;
    filters.push(
      `[${index + 2}:v]format=rgba,pad=iw*3:ih*3:(ow-iw)/2:(oh-ih)/2:color=black@0,`
        + `zoompan=z='${scale}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:`
        + `s=${canvasWidth}x${canvasHeight}:fps=${input.fps},`
        + `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${alpha}'[${label}]`,
      `[${last}][${label}]overlay=x='${f(centerX - canvasWidth / 2)}':y='${f(centerY - canvasHeight / 2)}':`
        + `enable='between(t,${f(cue.startSec)},${f(cue.fadeEndSec)})':eof_action=pass:repeatlast=0[${next}]`,
    );
    last = next;
  });
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-i', input.videoPath,
    '-loop', '1', '-framerate', String(input.fps), '-t', f(input.totalSec), '-i', input.coverPngPath,
    ...input.cues.flatMap(cue => [
      '-loop', '1', '-framerate', String(input.fps), '-t', f(cue.fadeEndSec), '-i', cue.pngPath,
    ]),
    '-filter_complex', filters.join(';'),
    '-map', `[${last}]`, '-map', '0:a?',
    '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy', '-movflags', '+faststart',
    '-t', f(input.totalSec),
    input.outputPath,
  ];
}
