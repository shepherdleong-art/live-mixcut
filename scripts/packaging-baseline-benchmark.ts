import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { PACKAGING_TEMPLATE_IDS } from '../lib/media-core/packaging-vars.ts';

/**
 * 工单 04 固定导出基准。冻结同一批输入后，可分别在本轮改造前后运行：
 *   node scripts/packaging-baseline-benchmark.ts baseline
 *   node scripts/packaging-baseline-benchmark.ts after
 * 计时口径：首帧提交前开始，最后一帧/封面通过视频与 JPG 校验后结束。
 */

const label = process.argv[2] === 'after' || process.argv[2] === '05' ? (process.argv[2] as 'after' | '05') : 'baseline';
const root = path.resolve(process.env.PACKAGING_BASELINE_ROOT || 'outputs/verification/04-packaging-baseline');
const frozenRoot = path.join(root, 'frozen');
const runRoot = path.join(root, 'runs', label);
const dataRoot = path.join(root, 'data');
fs.mkdirSync(runRoot, { recursive: true });
fs.mkdirSync(dataRoot, { recursive: true });
delete process.env.LIVE_MIXCUT_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = dataRoot;
process.env.CREATIVE_STUDIO_PACKAGING_DIR = path.resolve('packaging');
const { runFfmpeg, probeVideoMedia } = await import('../lib/ffmpeg.ts');
const { renderVideoPackaging } = await import('../lib/media-core/packaging-render.ts');
const { userFontDir } = await import('../lib/media-core/packaging-font.ts');
const { disposePackagingStaticRenderer } = await import('../lib/media-core/packaging-static-render.ts');
const { getOrCreateSegmentCache, getSegmentCacheStats, clearSegmentCache } = await import('../lib/live-mixcut/segment-cache.ts');

const FPS = 24;
const FRAME_COUNT = 68;
const DURATION_SEC = FRAME_COUNT / FPS;
const COVER_SEC = 0.8;
const FONT_SOURCES = [
  ['baseline-title.ttf', 'FZLTKHJW.TTF'],
  ['baseline-subtitle.ttf', 'FZY4JW.TTF'],
  ['baseline-point.ttf', 'FZZDHJW.TTF'],
] as const;

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function gpuFacts(): string[] {
  if (process.platform !== 'win32') return [];
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    return raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function freezeInputs() {
  const fontDir = userFontDir();
  fs.mkdirSync(fontDir, { recursive: true });
  for (const [target, source] of FONT_SOURCES) {
    fs.copyFileSync(path.join('packaging', 'fonts', source), path.join(fontDir, target));
  }
  const manifest: Array<Record<string, unknown>> = [];
  for (const template of PACKAGING_TEMPLATE_IDS) {
    const dir = path.join(frozenRoot, template);
    fs.mkdirSync(dir, { recursive: true });
    const video = path.join(dir, 'rough.mp4');
    const cover = path.join(dir, 'cover.jpg');
    if (!fs.existsSync(video)) {
      await runFfmpeg(['-y', '-f', 'lavfi', '-i', `color=c=0xaabbaa:s=360x480:r=${FPS}:d=${DURATION_SEC.toFixed(6)}`,
        '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${DURATION_SEC.toFixed(6)}`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', DURATION_SEC.toFixed(6), video]);
    }
    if (!fs.existsSync(cover)) {
      await sharp({ create: { width: 360, height: 480, channels: 3, background: '#aabbaa' } })
        .jpeg({ quality: 92 }).toFile(cover);
    }
    const config = {
      enabled: true,
      template,
      varsOverrides: {
        title: '实木餐边柜', subtitle: '客厅收纳新选择',
        point1: '环保实木', point2: '大容量收纳', point3: '灵活分区',
      },
      pointCues: [{ id: `p_${template}`, text: '大容量收纳', startSec: 0.9, endSec: 1.9 }],
      pointCuesMode: 'timed',
      layouts: { [template]: { cover: { title: { x: 42, y: 12, scale: 0.9, rotate: -3 } } } },
      titleFont: { family: 'BaselineTitle', file: 'baseline-title.ttf' },
      subtitleFont: { family: 'BaselineSubtitle', file: 'baseline-subtitle.ttf' },
      pointFont: { family: 'BaselinePoint', file: 'baseline-point.ttf' },
    };
    const configPath = path.join(dir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    manifest.push({ template, video, cover, configPath, videoSha256: sha256(video), coverSha256: sha256(cover),
      durationSec: DURATION_SEC, width: 360, height: 480, fps: FPS, audio: 'AAC 48kHz mono' });
  }
  const index = {
    frozenAt: new Date().toISOString(), packageVersion: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
    gitCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    platform: `${process.platform} ${process.arch}`, node: process.version,
    cpu: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length,
    memoryGiB: Math.round(os.totalmem() / 1024 ** 3 * 10) / 10, gpu: gpuFacts(),
    films: manifest, outputPreset: '3:4 360x480', coverage: '4 films × 68 frames = 11.33s',
    // 现行管线是单遍合成：常驻 Chrome 截图 + 一次 libx264 编码，没有透明 WebM/VP9 与二次编码。
    softwareEncoder: 'libx264 CPU 单遍包装合成（常驻 Chrome 截图 + 一次 H.264 编码）',
  };
  fs.writeFileSync(path.join(frozenRoot, 'index.json'), JSON.stringify(index, null, 2));
  return index;
}

function frozenConfig(template: string) {
  return JSON.parse(fs.readFileSync(path.join(frozenRoot, template, 'config.json'), 'utf8'));
}

async function compareImages(oldPath: string, newPath: string, outputPath: string) {
  const old = await sharp(oldPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const latest = await sharp(newPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(latest.info.width, old.info.width, `${outputPath}: width mismatch`);
  assert.equal(latest.info.height, old.info.height, `${outputPath}: height mismatch`);
  const pixels = old.info.width * old.info.height;
  const diff = Buffer.alloc(pixels * 4);
  let total = 0;
  let changedPixels = 0;
  let max = 0;
  for (let index = 0; index < pixels * 4; index += 4) {
    let pixelMax = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(old.data[index + channel]! - latest.data[index + channel]!);
      total += delta;
      pixelMax = Math.max(pixelMax, delta);
      diff[index + channel] = Math.min(255, delta * 4);
    }
    max = Math.max(max, pixelMax);
    if (pixelMax > 12) changedPixels += 1;
  }
  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await sharp({
    create: {
      width: old.info.width * 2, height: old.info.height, channels: 4,
      background: { r: 18, g: 18, b: 18, alpha: 1 },
    },
  }).composite([
    { input: oldPath, left: 0, top: 0 },
    { input: newPath, left: old.info.width, top: 0 },
  ]).png().toFile(outputPath);
  await sharp(diff, { raw: { width: old.info.width, height: old.info.height, channels: 4 } })
    .png().toFile(outputPath.replace(/\.png$/i, '-diff.png'));
  return {
    meanAbsoluteDelta: Math.round((total / (pixels * 4)) * 1000) / 1000,
    changedPixelPct: Math.round((changedPixels / pixels) * 10_000) / 100,
    maxChannelDelta: max,
  };
}

async function extractFrames(template: string, video: string, outputRoot: string) {
  const dir = path.join(outputRoot, 'frames', template);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [
    ['cover-early', 0.10], ['cover-fade-before', 0.58], ['cover-fade-mid', 0.71], ['cover-after', 0.86],
    ['point-in', 0.98], ['point-hold', 1.30], ['point-out-before', 1.78], ['point-after', 1.96], ['body', 2.35],
  ] as const;
  for (const [name, time] of frames) {
    await runFfmpeg(['-y', '-ss', time.toFixed(3), '-i', video, '-frames:v', '1', '-q:v', '2', path.join(dir, `${name}.png`)],
      { timeoutMs: 30_000 });
  }
}

async function renderFilm(template: string, phase: 'first' | 'repeat') {
  const dir = path.join(runRoot, phase, template);
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, 'video.mp4');
  const cover = path.join(dir, 'cover.jpg');
  fs.copyFileSync(path.join(frozenRoot, template, 'rough.mp4'), video);
  fs.copyFileSync(path.join(frozenRoot, template, 'cover.jpg'), cover);
  const beforeCover = sha256(cover);
  const started = performance.now();
  const packagingResult = await renderVideoPackaging({ videoPath: video, coverPath: cover, totalSec: DURATION_SEC, config: frozenConfig(template) });
  const elapsedMs = performance.now() - started;
  const media = await probeVideoMedia(video);
  assert.equal(media.width, 360);
  assert.equal(media.height, 480);
  assert.equal(media.fps, FPS);
  assert.equal(media.hasAudio, true);
  assert.equal(media.videoCodec, 'h264');
  assert.notEqual(sha256(cover), beforeCover, `${template}: cover must contain packaging`);
  await extractFrames(template, video, runRoot);
  return { template, phase, elapsedMs, durationUs: media.durationUs, videoSha256: sha256(video),
    coverSha256: sha256(cover), encoder: packagingResult.encoder ?? 'libx264', decoder: 'single-pass',
    packagingCacheHit: packagingResult.cacheHit };
}

async function renderCover(template: string) {
  const dir = path.join(runRoot, 'cover', template);
  fs.mkdirSync(dir, { recursive: true });
  const sourceCover = path.join(frozenRoot, template, 'cover.jpg');
  const cover = path.join(dir, 'cover.jpg');
  const video = path.join(dir, 'cover-input.mp4');
  fs.copyFileSync(sourceCover, cover);
  await runFfmpeg(['-y', '-loop', '1', '-framerate', '25', '-i', cover,
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-t', COVER_SEC.toFixed(6), '-r', '25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest', video], { timeoutMs: 60_000 });
  const started = performance.now();
  await renderVideoPackaging({ videoPath: video, coverPath: cover, config: frozenConfig(template),
    totalSec: COVER_SEC, staticCover: true });
  const elapsedMs = performance.now() - started;
  const metadata = await sharp(cover).metadata();
  assert.equal(metadata.width, 360);
  assert.equal(metadata.height, 480);
  return { template, elapsedMs, coverSha256: sha256(cover) };
}

const frozen = await freezeInputs();
const firstFilms = [];
const repeatFilms = [];
for (const template of PACKAGING_TEMPLATE_IDS) firstFilms.push(await renderFilm(template, 'first'));
for (const template of PACKAGING_TEMPLATE_IDS) repeatFilms.push(await renderFilm(template, 'repeat'));
const covers = [];
for (const template of PACKAGING_TEMPLATE_IDS) covers.push(await renderCover(template));
let segmentCacheProbe: Record<string, unknown> | null = null;
if (label === '05') {
  const probe = [];
  for (const template of PACKAGING_TEMPLATE_IDS) {
    const source = path.join(frozenRoot, template, 'rough.mp4');
    const fingerprint = sha256(source);
    const base = { assetFingerprint: fingerprint, sourceStartUs: 0, width: 360, height: 480, fps: FPS,
      framing: { scale: 1, offsetX: 0, offsetY: 0 },
      colorSnapshot: { lutId: null, lutFingerprint: '', colorPipelineVersion: '1', interpolation: 'trilinear', outputContract: 'sdr-v1' },
      lutFingerprint: null };
    for (const [targetFrames, endUs] of [[25, 1_000_000], [50, 2_000_000]] as const) {
      const key = { ...base, sourceEndUs: endUs, targetFrames };
      const first = await getOrCreateSegmentCache({ ...key, dataRootPath: dataRoot }, async (target, signal) => {
        await runFfmpeg(['-ss', '0', '-t', String(endUs / 1e6), '-i', source, '-frames:v', String(targetFrames),
          '-vf', `fps=${FPS},scale=360:480:force_original_aspect_ratio=increase,crop=360:480,setsar=1,format=yuv420p`,
          '-an', '-c:v', 'ffv1', '-level', '3', '-pix_fmt', 'yuv420p', '-f', 'matroska', '-y', target], { signal });
      });
      const repeat = await getOrCreateSegmentCache({ ...key, dataRootPath: dataRoot }, async () => { throw new Error('cache should hit'); });
      probe.push({ template, targetFrames, firstHit: first.hit, repeatHit: repeat.hit, samePath: first.path === repeat.path });
    }
  }
  segmentCacheProbe = { entries: probe, stats: getSegmentCacheStats(dataRoot) };
  await clearSegmentCache({ rootPath: dataRoot });
}
const sum = (items: Array<{ elapsedMs: number }>) => Math.round(items.reduce((total, item) => total + item.elapsedMs, 0));
const result = {
  label, measuredAt: new Date().toISOString(), frozen,
  schemaVersion: 'packaging-baseline/1',
  cacheState: label === 'baseline' ? 'not_applicable' : label === '05' ? 'segment-cache-miss-then-hit' : 'packaging-static-warm',
  firstFilms, repeatFilms, covers,
  ...(segmentCacheProbe ? { segmentCache: segmentCacheProbe } : {}),
  totals: {
    firstSeconds: sum(firstFilms) / 1000,
    repeatSeconds: sum(repeatFilms) / 1000,
    coverSeconds: sum(covers) / 1000,
    firstBatchWithCoversSeconds: (sum(firstFilms) + sum(covers)) / 1000,
    repeatBatchWithCoversSeconds: (sum(repeatFilms) + sum(covers)) / 1000,
  },
};
let visualComparison: Array<Record<string, unknown>> | null = null;
if (label === 'after' || label === '05') {
  visualComparison = [];
  const comparisonRoot = path.join(root, label === '05' ? 'comparison-05' : 'comparison');
  for (const template of PACKAGING_TEMPLATE_IDS) {
    for (const frame of ['cover-early', 'cover-fade-before', 'cover-fade-mid', 'cover-after',
      'point-in', 'point-hold', 'point-out-before', 'point-after', 'body']) {
      visualComparison.push({ template, frame, ...(await compareImages(
        path.join(root, 'runs', 'baseline', 'frames', template, `${frame}.png`),
        path.join(runRoot, 'frames', template, `${frame}.png`),
        path.join(comparisonRoot, template, `${frame}.png`),
      )) });
    }
    visualComparison.push({ template, frame: 'cover-jpg', ...(await compareImages(
      path.join(root, 'runs', 'baseline', 'cover', template, 'cover.jpg'),
      path.join(runRoot, 'cover', template, 'cover.jpg'),
      path.join(comparisonRoot, template, 'cover-jpg.png'),
    )) });
  }
  (result as unknown as Record<string, unknown>).visualComparison = visualComparison;
  fs.writeFileSync(path.join(comparisonRoot, 'README.md'),
    label === '05'
      ? '# 05 packaging comparison\n\nEach PNG is old-baseline on the left and post-05 on the right; `-diff.png` magnifies the per-channel difference.\n'
      : '# 04 packaging comparison\n\nEach PNG is old-baseline on the left and post-04 on the right; `-diff.png` magnifies the per-channel difference.\n',
    'utf8');
}
fs.writeFileSync(path.join(root, `results-${label}.json`), JSON.stringify(result, null, 2));
fs.writeFileSync(path.join(root, `manifest-${label}.md`),
  `# Packaging ${label}\n\n${JSON.stringify(result, null, 2)}\n`, 'utf8');
console.log(JSON.stringify(result.totals, null, 2));
console.log(`Packaging ${label} evidence: ${root}`);
await disposePackagingStaticRenderer();
