// 回归：包装叠加的逐像素滤镜（geq/zoompan）只能跑「真正会被用到的帧窗口」。
//
// 工单 06 的归因实测：30 s 成片里 71% 的时间花在生产 geq/zoompan 上——封面 PNG 被
// `-t totalSec` 循环喂进整条时间轴，overlay 的 `enable` 只拦得住叠加这一步，拦不住
// 上游逐像素求值。修复方式是给每条包装输入先 `trim` 到自己的时间窗（封面
// `[0, coverSec)`、便签 `[startSec, fadeEndSec)`），便签还要把 zoompan 重编号过的
// PTS 推回绝对时间轴，这样 geq 的 T 才等于成片时间。
//
// 本用例同时守住两件事：① 逐像素滤镜不再横跨整条时间轴；② 淡出/回弹表达式与
// overlay 时间窗一字不改，成片逐字节一致。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPackagingOverlayCompositeArgs, buildPackagingOverlayFilters } from '../lib/media-core/packaging-overlay-filter.ts';
import type { PackagingOverlayCueAsset } from '../lib/media-core/packaging-overlay-filter.ts';
import { runFfmpeg } from '../lib/ffmpeg.ts';

const FPS = 25;
const WIDTH = 320;
const HEIGHT = 240;
const COVER_SEC = 0.8;
const TOTAL_SEC = 2;
const TOTAL_FRAMES = Math.round(TOTAL_SEC * FPS);
const COVER_FRAMES = Math.round(COVER_SEC * FPS);
const CUE: PackagingOverlayCueAsset = {
  id: 'cue-window', pngPath: '', x: 40, y: 30, width: 120, height: 60,
  startSec: 0.4, fadeStartSec: 0.7, fadeEndSec: 1.0,
};
const CUE_START_FRAME = 10;
const CUE_END_FRAME = 25;

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'packaging-overlay-window-'));
const coverPng = path.join(root, 'cover.png');
const cuePng = path.join(root, 'cue.png');
const baseMp4 = path.join(root, 'base.mp4');

// 半透明封面 + 带 alpha 渐变的便签，确保 overlay 走真实混合而不是纯色覆盖。
await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x2266ff@0.6:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=1,format=rgba`,
  '-frames:v', '1', '-y', coverPng]);
await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x33cc44:s=${CUE.width}x${CUE.height}:r=${FPS}:d=1,format=rgba`,
  '-vf', "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='128+80*sin(X/20)'", '-frames:v', '1', '-y', cuePng]);
await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${TOTAL_SEC}`,
  '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-y', baseMp4]);

const cue: PackagingOverlayCueAsset = { ...CUE, pngPath: cuePng };

// ---------- 1. 滤镜图：逐像素滤镜被收进时间窗，表达式与时间窗不变 ----------

const graph = buildPackagingOverlayFilters({
  baseLabel: '0:v', coverInput: 1, cueInputStart: 2, coverSec: COVER_SEC, fps: FPS,
  cues: [cue], labelPrefix: 'packaging_',
});
assert.equal(graph.filters.length, 3 + 2 * 1, '封面 3 条 + 每 cue 2 条');
assert.equal(graph.lastLabel, 'packaging_v1');

const [baseFilter, coverChain, coverOverlay, cueChain, cueOverlay] = graph.filters;
assert.equal(baseFilter, '[0:v]format=rgba[packaging_base0]');

// 封面：输入先 trim 到 [0, coverSec)，逐像素 geq 不能再挂在未裁剪的输入上。
assert.match(coverChain, new RegExp(`^\\[1:v\\]trim=duration=${COVER_SEC.toFixed(6)},format=rgba,geq=`),
  '封面逐像素求值必须只覆盖 coverSec 窗口');
assert.doesNotMatch(coverChain, /^\[1:v\]format=rgba,geq=/, '封面输入不得整条时间轴进 geq');
assert.match(coverChain, /a='alpha\(X,Y\)\*clip\(if\(lt\(T,0\.620000\),1,1-pow\(min\(1,max\(0,\(T-0\.620000\)\/0\.180000\)\),2\)\),0,1\)'/,
  '封面 0.18s 淡出 alpha 表达式必须原样保留');
assert.match(coverOverlay, /^\[packaging_base0\]\[packaging_cover\]overlay=x=0:y='if\(lt\(t,0\.620000\),0,-18\*pow\(/,
  '封面淡出位移 -18p² 必须原样保留');
assert.match(coverOverlay, /enable='lte\(t,0\.800000\)':eof_action=pass:repeatlast=0\[packaging_v0\]$/,
  '封面之后的帧必须靠 eof_action=pass 透传');

// 便签：输入先 trim 到 [startSec, fadeEndSec) 帧窗口，zoompan 之后把 PTS 推回绝对时间轴。
assert.match(cueChain, new RegExp(`^\\[2:v\\]trim=start_frame=${CUE_START_FRAME}:end_frame=${CUE_END_FRAME},format=rgba,pad=iw\\*3:ih\\*3`),
  '便签逐像素求值必须只覆盖自己的可见窗口');
assert.doesNotMatch(cueChain, /^\[2:v\]format=rgba,pad=/, '便签输入不得整条时间轴进 pad/zoompan/geq');
assert.match(cueChain, /zoompan=z='if\(lt\(in_time,0\.400000\),0\.5,if\(lt\(in_time,0\.700000\),0\.5\+0\.5\*\(1\+2\.70158\*pow\(/,
  '入场 back.out(1.5) 缩放表达式必须原样保留');
assert.match(cueChain, /1-0\.3\*\(2\.70158\*pow\(/,
  '出场 back.in(1.2) 缩放表达式必须原样保留');
assert.match(cueChain, new RegExp(`format=rgba,setpts=PTS\\+${CUE_START_FRAME},geq=`),
  'zoompan 重编号过的 PTS 必须推回绝对时间轴，geq 的 T 才等于成片时间');
assert.match(cueChain, /a='alpha\(X,Y\)\*clip\(if\(lt\(T,0\.400000\),0,if\(lt\(T,0\.700000\),\(1\+2\.70158\*pow\(/,
  '便签 alpha 表达式必须原样保留');
assert.match(cueOverlay, /enable='between\(t,0\.400000,1\.000000\)':eof_action=pass:repeatlast=0\[packaging_v1\]$/,
  '便签叠加时间窗必须原样保留');

// 完整命令行：封面输入只喂 coverSec，不再喂 totalSec。
const coverArgs = buildPackagingOverlayCompositeArgs({
  videoPath: baseMp4, outputPath: path.join(root, 'out.mp4'), coverPngPath: coverPng,
  coverSec: COVER_SEC, totalSec: TOTAL_SEC, fps: FPS, cues: [cue],
});
const coverInputIndex = coverArgs.indexOf(coverPng);
assert.equal(coverArgs[coverInputIndex - 1], '-i');
assert.equal(coverArgs[coverInputIndex - 2], COVER_SEC.toFixed(6), '封面输入时长必须等于封面窗口，而不是成片时长');
assert.equal(coverArgs.filter(item => item === TOTAL_SEC.toFixed(6)).length, 1, '成片时长只用在输出时长上');

// ---------- 2. 实测：逐像素滤镜只产出窗口内的帧 ----------

async function renderFrames(name: string, args: string[], width: number, height: number) {
  const out = path.join(root, `${name}.rgba`);
  await runFfmpeg(['-v', 'error', ...args, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-y', out]);
  const bytes = await fs.readFile(out);
  const per = width * height * 4;
  assert.equal(bytes.length % per, 0, `${name}: 原始 RGBA 帧必须整帧对齐`);
  return { bytes, per, frames: bytes.length / per };
}

const coverOnly = await renderFrames('cover-only', [
  '-loop', '1', '-framerate', String(FPS), '-t', String(TOTAL_SEC), '-i', coverPng, '-vf', coverChain.replace(/^\[[^\]]+\]/, '').replace(/\[[^\]]+\]$/, ''),
], WIDTH, HEIGHT);
assert.equal(coverOnly.frames, COVER_FRAMES,
  `封面逐像素求值只应产出 ${COVER_FRAMES} 帧（${COVER_SEC}s），实测 ${coverOnly.frames} 帧`);

const cueOnly = await renderFrames('cue-only', [
  '-loop', '1', '-framerate', String(FPS), '-t', String(CUE.fadeEndSec), '-i', cuePng, '-vf', cueChain.replace(/^\[[^\]]+\]/, '').replace(/\[[^\]]+\]$/, ''),
], Math.ceil(CUE.width * 3 / 2) * 2, Math.ceil(CUE.height * 3 / 2) * 2);
assert.equal(cueOnly.frames, CUE_END_FRAME - CUE_START_FRAME,
  `便签逐像素求值只应产出 ${CUE_END_FRAME - CUE_START_FRAME} 帧（可见窗口），实测 ${cueOnly.frames} 帧`);

// ---------- 3. 实测：成片逐字节一致（时间窗外的帧不得被包装改动） ----------

const withCue = await renderFrames('with-cue', ['-i', baseMp4,
  '-loop', '1', '-framerate', String(FPS), '-t', String(COVER_SEC), '-i', coverPng,
  '-loop', '1', '-framerate', String(FPS), '-t', String(CUE.fadeEndSec), '-i', cuePng,
  '-filter_complex', `${graph.filters.join(';')};[${graph.lastLabel}]format=rgba[vout]`, '-map', '[vout]'], WIDTH, HEIGHT);

const withoutCueGraph = buildPackagingOverlayFilters({
  baseLabel: '0:v', coverInput: 1, cueInputStart: 2, coverSec: COVER_SEC, fps: FPS, cues: [], labelPrefix: 'packaging_',
});
const withoutCue = await renderFrames('without-cue', ['-i', baseMp4,
  '-loop', '1', '-framerate', String(FPS), '-t', String(COVER_SEC), '-i', coverPng,
  '-filter_complex', `${withoutCueGraph.filters.join(';')};[${withoutCueGraph.lastLabel}]format=rgba[vout]`, '-map', '[vout]'], WIDTH, HEIGHT);

assert.equal(withCue.frames, TOTAL_FRAMES, '叠加包装不得改变成片帧数');
assert.equal(withoutCue.frames, TOTAL_FRAMES);
assert.ok(withCue.bytes.equals(withoutCue.bytes) === false, '便签窗口内必须真的画上了东西');
const differingInside: number[] = [];
for (let frame = 0; frame < TOTAL_FRAMES; frame += 1) {
  const offset = frame * withCue.per;
  const inside = frame >= CUE_START_FRAME && frame < CUE_END_FRAME;
  const same = withCue.bytes.subarray(offset, offset + withCue.per)
    .equals(withoutCue.bytes.subarray(offset, offset + withCue.per));
  if (!inside) {
    assert.equal(same, true, `第 ${frame} 帧在便签窗口外，必须与无便签版本逐字节一致`);
    continue;
  }
  if (!same) differingInside.push(frame);
}
// 入场首帧的 back.out(1.5) 进度 p=0，回弹量恰好是 0 —— alpha=0 的帧本来就看不见，
// 所以窗口首帧与「无便签」一致是正确的；此后每一帧都必须真的改变画面。
assert.equal(differingInside[0], CUE_START_FRAME + 1,
  `便签窗口首帧（p=0）应无可见像素，从第 ${CUE_START_FRAME + 1} 帧起必须真的改变画面`);
assert.equal(differingInside.length, CUE_END_FRAME - CUE_START_FRAME - 1,
  '便签窗口内除入场首帧外每帧都必须真的改变画面');

// 在 25 fps 下，29 / 25 / TB 会被截断到第 28 帧。用未裁剪的时间轴作参照，
// 连同窗口内的透明度和缩放一起逐帧比对。
const lateCue = { ...cue, startSec: 1.16, fadeStartSec: 1.52, fadeEndSec: 1.82 };
const lateGraph = buildPackagingOverlayFilters({
  baseLabel: '0:v', coverInput: 1, cueInputStart: 2, coverSec: COVER_SEC, fps: FPS, cues: [lateCue],
});
const lateInputs = ['-i', baseMp4,
  '-loop', '1', '-framerate', String(FPS), '-t', String(COVER_SEC), '-i', coverPng,
  '-loop', '1', '-framerate', String(FPS), '-t', String(lateCue.fadeEndSec), '-i', cuePng];
const lateFilters = lateGraph.filters.join(';');
const referenceFilters = lateFilters.replace(/trim=start_frame=\d+:end_frame=\d+,/, '').replace(/setpts=[^,]+,/, '');
const renderLateCue = (name: string, filters: string) => renderFrames(name, [
  ...lateInputs, '-filter_complex', filters, '-map', `[${lateGraph.lastLabel}]`,
], WIDTH, HEIGHT);
const late = await renderLateCue('cue-at-frame-29', lateFilters);
const reference = await renderLateCue('cue-full-timeline', referenceFilters);
assert.ok(late.bytes.equals(reference.bytes), '第 29 帧开始的便签应与完整时间轴逐帧一致');

await fs.rm(root, { recursive: true, force: true });
console.log('PASS packaging overlay per-pixel filters are windowed (cover + cue), expressions and timeline unchanged');
