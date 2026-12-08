/**
 * 质量对照：对齐两条成片的每一帧，算逐帧像素差，定位最差帧，并为封面淡出/便签动效/
 * 字幕/LUT 切换出「左现行 · 右原型 · 右右差异×4」的并排图。
 *
 * 差异算法与 scripts/packaging-baseline-benchmark.ts:116-154 一致：
 *   meanAbsoluteDelta（整帧平均绝对差，0-255）、changedPixelPct（>12 记变化像素）、maxChannelDelta
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { evidenceRoot, probeMedia, countFrames, resolveFfmpegPath, sha256File, statIdentity, round } from './lib/util.mjs';
import { loadManifest } from './render.mjs';

const manifest = loadManifest();
const WIDTH = manifest.output.width;
const HEIGHT = manifest.output.height;
const FPS = manifest.output.fps;
const FRAME_BYTES = WIDTH * HEIGHT * 3;
/** 秒 → 帧序号（必须取整，select=eq(n,..) 不接受小数）。 */
const frameOf = (timeSec) => Math.round(timeSec * FPS);

function parseCli(argv) {
  const options = { current: null, gpu: null, label: 'main' };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--current') options.current = argv[++index];
    else if (item === '--gpu') options.gpu = argv[++index];
    else if (item === '--label') options.label = argv[++index];
  }
  return options;
}

/** 串流解码成 rgb24，逐帧回调；两路并行推进由调用方按帧号配对。 */
function openDecoder(filePath) {
  const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-v', 'error', '-i', filePath, '-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true });
  const queue = [];
  let pending = Buffer.alloc(0);
  let ended = false;
  let waiter = null;
  child.stdout.on('data', (chunk) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (pending.length >= FRAME_BYTES) {
      queue.push(pending.subarray(0, FRAME_BYTES));
      pending = pending.subarray(FRAME_BYTES);
    }
    if (waiter) { const resolve = waiter; waiter = null; resolve(); }
  });
  child.stdout.on('end', () => { ended = true; if (waiter) { const resolve = waiter; waiter = null; resolve(); } });
  child.on('error', () => { ended = true; });
  return {
    async next() {
      while (queue.length === 0 && !ended) await new Promise((resolve) => { waiter = resolve; });
      if (queue.length === 0) return null;
      return queue.shift();
    },
    close() { try { child.kill('SIGKILL'); } catch { /* ignore */ } },
  };
}

function frameStats(a, b) {
  let total = 0;
  let changed = 0;
  let max = 0;
  const pixels = WIDTH * HEIGHT;
  for (let index = 0; index < a.length; index += 3) {
    const dr = Math.abs(a[index] - b[index]);
    const dg = Math.abs(a[index + 1] - b[index + 1]);
    const db = Math.abs(a[index + 2] - b[index + 2]);
    const pixelMax = Math.max(dr, dg, db);
    total += dr + dg + db;
    max = Math.max(max, pixelMax);
    if (pixelMax > 12) changed += 1;
  }
  return {
    meanAbsoluteDelta: round(total / (pixels * 3), 3),
    changedPixelPct: round((changed / pixels) * 100, 3),
    maxChannelDelta: max,
  };
}

async function psnrSsim(current, gpu) {
  const run = (filter) => new Promise((resolve) => {
    const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-v', 'info', '-i', current, '-i', gpu, '-lavfi', filter, '-f', 'null', '-'], { windowsHide: true });
    let text = '';
    child.stderr.on('data', (chunk) => { text += chunk.toString(); });
    child.on('close', () => resolve(text));
  });
  const [psnrText, ssimText] = await Promise.all([run('[0:v][1:v]psnr'), run('[0:v][1:v]ssim')]);
  const psnrAverage = /average:([0-9.]+)/.exec(psnrText)?.[1] ?? null;
  const psnrMin = /min:([0-9.]+)/.exec(psnrText)?.[1] ?? null;
  const ssimAll = /All:([0-9.]+)/.exec(ssimText)?.[1] ?? null;
  return { psnrAverage, psnrMin, ssimAll };
}

async function extractFrame(filePath, frameIndex, targetPath) {
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await fsp.rm(targetPath, { force: true });
  await new Promise((resolve, reject) => {
    const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-v', 'error', '-i', filePath,
      '-vf', `select='eq(n,${Math.round(frameIndex)})'`, '-vsync', '0', '-frames:v', '1', '-y', targetPath], { windowsHide: true });
    child.stderr.on('data', () => {});
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`抽帧失败 ${frameIndex}`))));
  });
  if (!fs.existsSync(targetPath)) throw new Error(`抽帧没有写出文件：frame=${frameIndex} ${targetPath}`);
}

async function buildComparisonPair(sharp, current, gpu, frameIndex, name, outDir) {
  const leftPath = path.join(outDir, `${name}-current.png`);
  const rightPath = path.join(outDir, `${name}-gpu.png`);
  await extractFrame(current, frameIndex, leftPath);
  await extractFrame(gpu, frameIndex, rightPath);
  const left = await sharp(leftPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const right = await sharp(rightPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = WIDTH * HEIGHT;
  const diff = Buffer.alloc(pixels * 4);
  let total = 0;
  let changedPixels = 0;
  let max = 0;
  for (let index = 0; index < pixels * 4; index += 4) {
    let pixelMax = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left.data[index + channel] - right.data[index + channel]);
      total += delta;
      pixelMax = Math.max(pixelMax, delta);
      diff[index + channel] = Math.min(255, delta * 4);
    }
    max = Math.max(max, pixelMax);
    if (pixelMax > 12) changedPixels += 1;
  }
  const sidePath = path.join(outDir, `${name}-side.png`);
  await sharp({ create: { width: WIDTH * 2, height: HEIGHT, channels: 4, background: { r: 18, g: 18, b: 18, alpha: 1 } } })
    .composite([{ input: leftPath, left: 0, top: 0 }, { input: rightPath, left: WIDTH, top: 0 }])
    .png().toFile(sidePath);
  const diffPath = path.join(outDir, `${name}-diff.png`);
  await sharp(diff, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).png().toFile(diffPath);
  return {
    name, frameIndex, timeSec: round(frameIndex / FPS, 3),
    meanAbsoluteDelta: round(total / (pixels * 4), 3),
    changedPixelPct: round((changedPixels / pixels) * 100, 3),
    maxChannelDelta: max,
    sideBySide: path.relative(evidenceRoot(), sidePath), diff: path.relative(evidenceRoot(), diffPath),
  };
}

async function audioPcm(filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-v', 'error', '-i', filePath, '-map', '0:a:0', '-f', 's16le', '-ac', '2', '-ar', '48000', '-'], { windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', () => {});
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('音频解码失败'))));
  });
}

async function loudness(filePath) {
  return new Promise((resolve) => {
    const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-nostats', '-i', filePath, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], { windowsHide: true });
    let text = '';
    child.stderr.on('data', (chunk) => { text += chunk.toString(); });
    child.on('close', () => {
      const summary = text.slice(Math.max(0, text.lastIndexOf('Integrated loudness:')));
      resolve({
        integratedLufs: /I:\s*(-?[\d.]+)\s*LUFS/.exec(summary)?.[1] ?? null,
        truePeakDb: /Peak:\s*(-?[\d.]+)\s*dBFS/.exec(summary)?.[1] ?? null,
        lra: /LRA:\s*(-?[\d.]+)\s*LU/.exec(summary)?.[1] ?? null,
      });
    });
  });
}

/** 原片只读复核：sha256 + 身份（size/mtime）必须与构建样本时一致。 */
async function verifySourceReadOnly() {
  const results = [];
  for (const clip of manifest.clips) {
    const fingerprint = await sha256File(clip.path);
    const identity = await statIdentity(clip.path);
    results.push({
      key: clip.key, path: clip.path,
      sha256Matches: fingerprint === clip.sha256,
      mtimeUnchanged: Math.abs(identity.mtimeMs - clip.identity.mtimeMs) < 1,
      sizeUnchanged: identity.size === clip.identity.size,
    });
  }
  return { allOk: results.every((item) => item.sha256Matches && item.mtimeUnchanged && item.sizeUnchanged), items: results };
}

const cli = parseCli(process.argv.slice(2));
const outDir = path.join(evidenceRoot(), 'quality', cli.label);
fs.mkdirSync(outDir, { recursive: true });
const currentPath = cli.current;
const gpuPath = cli.gpu;
if (!fs.existsSync(currentPath) || !fs.existsSync(gpuPath)) throw new Error('缺少对照成片');

const sharp = (await import('sharp')).default;
const [currentMedia, gpuMedia] = await Promise.all([probeMedia(currentPath), probeMedia(gpuPath)]);
const [currentFrames, gpuFrames] = await Promise.all([countFrames(currentPath), countFrames(gpuPath)]);

// —— 1. 逐帧推进对齐 ——
const currentDecoder = openDecoder(currentPath);
const gpuDecoder = openDecoder(gpuPath);
const perFrame = [];
let index = 0;
for (;;) {
  const [a, b] = await Promise.all([currentDecoder.next(), gpuDecoder.next()]);
  if (!a || !b) break;
  perFrame.push({ index, ...frameStats(a, b) });
  index += 1;
}
currentDecoder.close();
gpuDecoder.close();

const sorted = [...perFrame].sort((x, y) => y.meanAbsoluteDelta - x.meanAbsoluteDelta);
const worst = sorted.slice(0, 10);
const deltaList = perFrame.map((frame) => frame.meanAbsoluteDelta);
const average = (list) => (list.length ? list.reduce((x, y) => x + y, 0) / list.length : 0);

// —— 2. 关键时间段并排图 ——
const clips = manifest.clips;
const lutClip = clips.find((clip) => clip.lut);
const lutClipStartSec = manifest.output.introSec + lutClip.timelineStartSec;
const firstCue = manifest.bakedCues[0];
const firstSubtitle = manifest.subtitles[0];
const evidence = [
  ['cover-early', frameOf(0.10), '封面 0→0.62s 静态段'],
  ['cover-fade-before', frameOf(0.60), '淡出前最后一帧'],
  ['cover-fade-p1', manifest.cover.fade.frames[0].frameIndex, '淡出第 1 帧（alpha 起降）'],
  ['cover-fade-p3', manifest.cover.fade.frames[2].frameIndex, '淡出第 3 帧'],
  ['cover-after', frameOf(0.90), '封面结束、正文第 1 帧'],
  ['cue-in', frameOf(firstCue.startSec + 0.16), '便签入场 0.3s 中段'],
  ['cue-hold', frameOf(firstCue.startSec + 0.6), '便签保持'],
  ['cue-out', frameOf(firstCue.fadeStartSec + 0.16), '便签出场 0.3s 中段'],
  ['cue-after', frameOf(firstCue.fadeEndSec + 0.2), '便签结束之后'],
  ['subtitle-in', frameOf(firstSubtitle.startSec + 0.08), '字幕出现'],
  ['subtitle-hold', frameOf(firstSubtitle.startSec + 0.6), '字幕保持'],
  ['subtitle-after', frameOf(firstSubtitle.endSec + 0.2), '字幕消失之后'],
  ['lut-before', frameOf(lutClipStartSec - 0.08), 'LUT 段之前一帧（无 LUT）'],
  ['lut-inside', frameOf(lutClipStartSec + 0.4), 'LUT 段内（有 LUT）'],
];
const comparisons = [];
for (const [name, frameIndex, description] of evidence) {
  comparisons.push({ ...(await buildComparisonPair(sharp, currentPath, gpuPath, frameIndex, name, outDir)), description });
}

// —— 3. 音频 / 响度 / 帧数 / 色彩 ——
const [currentPcm, gpuPcm] = await Promise.all([audioPcm(currentPath), audioPcm(gpuPath)]);
const sameLength = currentPcm.length === gpuPcm.length;
let audioMaxDiff = 0;
let audioRmsDiff = 0;
if (sameLength) {
  let sumSquares = 0;
  let samples = 0;
  for (let i = 0; i + 3 < currentPcm.length; i += 4) {
    const deltaLeft = Math.abs(currentPcm.readInt16LE(i) - gpuPcm.readInt16LE(i));
    const deltaRight = Math.abs(currentPcm.readInt16LE(i + 2) - gpuPcm.readInt16LE(i + 2));
    audioMaxDiff = Math.max(audioMaxDiff, deltaLeft, deltaRight);
    sumSquares += deltaLeft * deltaLeft + deltaRight * deltaRight;
    samples += 2;
  }
  audioRmsDiff = round(Math.sqrt(sumSquares / Math.max(1, samples)), 3);
}
const [currentLoudness, gpuLoudness] = await Promise.all([loudness(currentPath), loudness(gpuPath)]);
const [currentPsnr, sourceReadOnly] = await Promise.all([psnrSsim(currentPath, gpuPath), verifySourceReadOnly()]);

const audioDurationSec = round(currentPcm.length / 4 / 48000, 3);
const report = {
  schemaVersion: 'gpu-zero-copy-quality/1',
  measuredAt: new Date().toISOString(),
  inputs: {
    current: { path: currentPath, sha256: await sha256File(currentPath), sizeBytes: fs.statSync(currentPath).size },
    gpu: { path: gpuPath, sha256: await sha256File(gpuPath), sizeBytes: fs.statSync(gpuPath).size },
  },
  alignment: { currentFrames: currentFrames.frames, gpuFrames: gpuFrames.frames, comparedFrames: perFrame.length, fps: FPS },
  perFrameDelta: {
    average: round(average(deltaList), 3),
    median: round([...deltaList].sort((x, y) => x - y)[Math.floor(deltaList.length / 2)], 3),
    p95: round([...deltaList].sort((x, y) => x - y)[Math.floor(deltaList.length * 0.95)], 3),
    max: Math.max(...deltaList),
    worstFrames: worst,
  },
  psnr: currentPsnr,
  comparisons,
  audio: {
    sameLengthBytes: sameLength, maxSampleDelta: audioMaxDiff, rmsSampleDelta: audioRmsDiff,
    decodedDurationSec: audioDurationSec, note: '两路音频链完全共用（同 amix/同增益/同 AAC 参数）',
  },
  loudness: { current: currentLoudness, gpu: gpuLoudness, targetLufs: -16, toleranceLu: 2 },
  video: {
    current: { width: currentMedia.video.width, height: currentMedia.video.height, fps: currentMedia.video.fps, durationSec: round(Number(currentMedia.format.duration), 3), color: currentMedia.video.color, audio: currentMedia.audio },
    gpu: { width: gpuMedia.video.width, height: gpuMedia.video.height, fps: gpuMedia.video.fps, durationSec: round(Number(gpuMedia.format.duration), 3), color: gpuMedia.video.color, audio: gpuMedia.audio },
    frameDeltaAbs: Math.abs((currentFrames.frames ?? 0) - (gpuFrames.frames ?? 0)),
    audioDurationVsVideoSec: round(audioDurationSec - Number(gpuMedia.format.duration), 3),
  },
  sourceReadOnly,
};
const reportPath = path.join(evidenceRoot(), 'quality', `${cli.label}.json`);
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({
  report: reportPath,
  frames: report.alignment,
  delta: { average: report.perFrameDelta.average, p95: report.perFrameDelta.p95, max: report.perFrameDelta.max },
  worst: worst.slice(0, 3),
  psnr: report.psnr,
  audio: report.audio,
  loudness: report.loudness,
  readOnly: sourceReadOnly.allOk,
  comparisons: comparisons.map((item) => ({ name: item.name, t: item.timeSec, mean: item.meanAbsoluteDelta })),
}, null, 2));
if (!sourceReadOnly.allOk) process.exitCode = 3;
