/**
 * 工单 06 PoC 样本构建器 —— 一条命令造出可复跑的 30 秒 1080x1920 / 25fps 真实样本。
 *
 * 产出的东西（全部落在 experiments/gpu-zero-copy/sample/，assets 不提交）：
 *   manifest.json          冻结输入清单：原片绝对路径 + sha256 + 取段/时间轴 + 字幕/便签/封面几何 + 响度增益
 *   assets/luts/*.cube     自建轻度 3D LUT（33³）
 *   assets/cover.jpg       片头静帧（生产语义：首镜头原片 + 冻结时间点 + color/sdr 合同）
 *   assets/packaging/      现行模板静态层（cover.png + cue-N.png，来自生产 materializePackagingStaticAssets）
 *   assets/subtitles/      16 张透明字幕 PNG（生产 materializeSubtitleOverlays）
 *   assets/bake/           便签 0.3s 入/出场逐帧（生产表达式直接烘焙）+ 封面 0.18s 淡出逐帧
 *
 * 素材来源：H:\2026\十一月AI\XM1A_高清（工单 04 冻结编排 6460b2fe 的真实来源，4 段）
 *          + G:\2026\20260207-PS289-强尼\素材（4K HEVC 实拍 128 条，取 6 段）。
 * 原片目录全程只读；中间产物只写到本目录。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  EXP_DIR, REPO_ROOT, dataRoot, ffmpeg, probeMedia, sha256File, statIdentity, round, cpuFacts,
} from './lib/util.mjs';

const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const Database = require('better-sqlite3');

// 生产模块（只读复用，不修改）
const colorPipeline = await import(new URL('../../lib/live-mixcut/color-pipeline.ts', import.meta.url).href);
const overlayFilter = await import(new URL('../../lib/media-core/packaging-overlay-filter.ts', import.meta.url).href);
const packagingVars = await import(new URL('../../lib/media-core/packaging-vars.ts', import.meta.url).href);
const packagingStatic = await import(new URL('../../lib/media-core/packaging-static-render.ts', import.meta.url).href);
const batchRenderer = await import(new URL('../../lib/live-mixcut/batch-renderer.ts', import.meta.url).href);
const coverDomain = await import(new URL('../../lib/media-core/cover-domain.ts', import.meta.url).href);
const audioLoudness = await import(new URL('../../lib/media-core/audio-loudness.ts', import.meta.url).href);
const renderContract = await import(new URL('../../lib/media-core/render-contract.ts', import.meta.url).href);

const SAMPLE_DIR = path.join(EXP_DIR, 'sample');
const ASSET_DIR = path.join(SAMPLE_DIR, 'assets');
const FPS = renderContract.FINAL_EDIT_FPS;
const WIDTH = 1080;
const HEIGHT = 1920;
const INTRO_SEC = renderContract.FINAL_EDIT_INTRO_DURATION_US / 1_000_000;
const BODY_SEC = 29.2;
const TOTAL_SEC = INTRO_SEC + BODY_SEC;

const FROZEN_OUTPUT_VERSION = '6460b2fe-6048-4e4a-bd31-5af8b444463b';

/** 时间轴设计：10 段、两处变速（1.25× / 0.75×）、两段 LUT、6 段真实 4K HEVC。 */
const CLIP_PLAN = [
  // frozenClipIndex: 取工单 04 冻结编排里的哪一段原片（null = 本样本从 4K 实拍集另选）
  { key: 'h-40', frozenClipIndex: 0, sourceStartSec: 1.0, sourceEndSec: 2.88, timelineSec: 1.88, rate: 1, lut: false },
  { key: 'h-180', frozenClipIndex: 1, sourceStartSec: 0.52, sourceEndSec: 2.40, timelineSec: 1.88, rate: 1, lut: false },
  { key: 'g-9913', frozenClipIndex: null, file: '2026_02_07_11_28_IMG_9913.MP4', sourceStartSec: 1.0, sourceEndSec: 5.0, timelineSec: 4.0, rate: 1, lut: true },
  { key: 'g-9914', frozenClipIndex: null, file: '2026_02_07_11_29_IMG_9914.MP4', sourceStartSec: 1.0, sourceEndSec: 5.0, timelineSec: 3.2, rate: 1.25, lut: false },
  { key: 'h-181', frozenClipIndex: 4, sourceStartSec: 0.52, sourceEndSec: 3.76, timelineSec: 3.24, rate: 1, lut: false },
  { key: 'h-124', frozenClipIndex: 5, sourceStartSec: 1.0, sourceEndSec: 4.0, timelineSec: 3.0, rate: 1, lut: false },
  { key: 'g-9915', frozenClipIndex: null, file: '2026_02_07_11_29_IMG_9915.MP4', sourceStartSec: 1.0, sourceEndSec: 4.15, timelineSec: 4.2, rate: 0.75, lut: false },
  { key: 'g-9916', frozenClipIndex: null, file: '2026_02_07_11_29_IMG_9916.MP4', sourceStartSec: 1.0, sourceEndSec: 4.0, timelineSec: 3.0, rate: 1, lut: false },
  { key: 'g-9917', frozenClipIndex: null, file: '2026_02_07_11_29_IMG_9917.MP4', sourceStartSec: 2.0, sourceEndSec: 4.8, timelineSec: 2.8, rate: 1, lut: true },
  { key: 'g-9918', frozenClipIndex: null, file: '2026_02_07_11_30_IMG_9918.MP4', sourceStartSec: 1.0, sourceEndSec: 3.0, timelineSec: 2.0, rate: 1, lut: false },
];

const G_DIR = 'G:\\2026\\20260207-PS289-强尼\\素材';
const LUT_ID = '06-poc-mild-warm';
const LUT_FILE = '06-poc-mild-warm.cube';

function log(message) {
  console.log(`[build-sample] ${message}`);
}

function openFrozenDatabase() {
  return new Database(path.join(dataRoot(), 'data', 'workbench.db'), { readonly: true, fileMustExist: true });
}

/** 从冻结编排取：真实来源路径、包装配置、便签 cue、字幕文本、封面时间点。 */
function readFrozenArrangement() {
  const db = openFrozenDatabase();
  try {
    const row = db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id = ?').get(FROZEN_OUTPUT_VERSION);
    if (!row) throw new Error(`冻结编排 ${FROZEN_OUTPUT_VERSION} 不存在`);
    const arrangement = JSON.parse(row.arrangementJson);
    const sourceOf = db.prepare('SELECT locationJson FROM live_mixcut_asset_sources WHERE assetId = ? ORDER BY createdAt ASC');
    const assetOf = db.prepare('SELECT id, contentFingerprint FROM live_mixcut_assets WHERE id = ?');
    const sources = arrangement.clips.map((clip, index) => {
      const candidates = sourceOf.all(clip.assetId).map((item) => JSON.parse(item.locationJson))
        .filter((location) => location?.kind === 'linked' && typeof location.absolutePath === 'string');
      const found = candidates.find((location) => fs.existsSync(location.absolutePath)) ?? null;
      const asset = assetOf.get(clip.assetId);
      return { index, clipId: clip.clipId, assetId: clip.assetId, absolutePath: found?.absolutePath ?? null,
        frozenSourceStartUs: clip.sourceStartUs, frozenSourceEndUs: clip.sourceEndUs, frozenFingerprint: asset?.contentFingerprint ?? null };
    });
    return { arrangement, sources };
  } finally {
    db.close();
  }
}

/** 自建轻度暖调 LUT（33³，最大通道偏移约 16/255，肉眼可见但不破坏画质）。 */
async function writeLut() {
  const lutDir = path.join(ASSET_DIR, 'luts');
  await fsp.mkdir(lutDir, { recursive: true });
  const target = path.join(lutDir, LUT_FILE);
  const size = 33;
  const clamp01 = (value) => Math.min(1, Math.max(0, value));
  const lines = ['TITLE "06 gpu zero-copy poc mild warm"', 'LUT_3D_SIZE 33', 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const rn = r / (size - 1); const gn = g / (size - 1); const bn = b / (size - 1);
        // 轻度暖调：红提亮一点、蓝压一点、整体轻微 S 曲线
        const curve = (v) => clamp01(0.5 + (v - 0.5) * 1.04);
        lines.push(`${(clamp01(curve(rn) * 1.035 + 0.012)).toFixed(6)} ${(clamp01(curve(gn) * 1.005)).toFixed(6)} ${(clamp01(curve(bn) * 0.968)).toFixed(6)}`);
      }
    }
  }
  await fsp.writeFile(target, `${lines.join('\n')}\n`, 'utf8');
  return target;
}

/** 片头静帧：生产语义 = 首镜头原片 + 冻结时间点 + 色彩片段 + yuv420p，出 JPG。 */
async function buildCoverJpg({ sourcePath, coverTimeSec, colorFragments, target }) {
  const filters = ['fps=25', 'setsar=1', ...colorFragments, 'format=yuv420p'];
  await ffmpeg(['-v', 'error', '-ss', coverTimeSec.toFixed(6), '-i', sourcePath, '-frames:v', '1',
    '-vf', filters.join(','), '-q:v', '2', '-y', target], { timeoutMs: 180_000 });
}

/** 便签 0.3s 入场/出场：直接把生产 filter 串烘焙成 PNG 序列（表达式完全一致，无近似）。 */
async function bakeCueSequences({ cues, coverSec }) {
  const graph = overlayFilter.buildPackagingOverlayFilters({
    baseLabel: '0:v', coverInput: 1, cueInputStart: 2, coverSec, fps: FPS, cues: [...cues],
  });
  // filters[0..2] 是底图/封面；之后每 cue 两条：cue 链、overlay。
  const cueChains = [];
  for (let index = 3; index < graph.filters.length; index += 2) cueChains.push(graph.filters[index]);
  const bakeRoot = path.join(ASSET_DIR, 'bake');
  await fsp.mkdir(bakeRoot, { recursive: true });
  const result = [];
  for (const [index, cue] of cues.entries()) {
    const chain = cueChains[index];
    if (!chain) throw new Error(`便签 ${cue.id} 缺少生产滤镜链`);
    // 去掉输入/输出标签，得到可直接用于 -vf 的链
    const unwrapped = chain.replace(/^\[[^\]]+\]/, '').replace(/\[[^\]]+\]$/, '');
    // 生产链现在先用 trim 把输入收到 [startSec, fadeEndSec) 的帧窗口（见
    // lib/media-core/packaging-overlay-filter.ts 的 cueFrameWindow），再把 PTS 推回
    // 绝对时间轴。烘焙要的正是「从 t=0 跑完整条时间轴」，窗口由下面的 -t 与
    // firstIndex 自己处理，所以把这两段与窗口有关的片段去掉。
    const trimPrefix = /^trim=start_frame=\d+:end_frame=\d+,/;
    const setptsShift = /,setpts=PTS\+\d+\/\d+\/TB,/;
    if (!trimPrefix.test(unwrapped) || !setptsShift.test(unwrapped)) {
      throw new Error(`便签 ${cue.id} 的生产链结构与烘焙假设不一致：${unwrapped.slice(0, 160)}`);
    }
    const vf = unwrapped.replace(trimPrefix, '').replace(setptsShift, ',');
    const dir = path.join(bakeRoot, `cue-${index + 1}`);
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(dir, { recursive: true });
    const totalFrames = Math.round(cue.fadeEndSec * FPS);
    await ffmpeg(['-v', 'error', '-loop', '1', '-framerate', String(FPS), '-t', cue.fadeEndSec.toFixed(6), '-i', cue.pngPath,
      '-vf', vf, '-frames:v', String(totalFrames), '-pix_fmt', 'rgba', '-f', 'image2', '-start_number', '0',
      '-y', path.join(dir, 'raw_%04d.png')], { timeoutMs: 180_000 });
    // 只保留 startSec 之后的帧（生产用 overlay enable 窗口，GPU 侧用 PTS 窗口），重新编号
    const firstIndex = Math.round(cue.startSec * FPS);
    const kept = [];
    for (let frameIndex = firstIndex; frameIndex < totalFrames; frameIndex += 1) {
      const from = path.join(dir, `raw_${String(frameIndex).padStart(4, '0')}.png`);
      if (!fs.existsSync(from)) continue;
      kept.push(from);
    }
    const finalDir = path.join(bakeRoot, `cue-${index + 1}`);
    for (const [order, from] of kept.entries()) {
      await fsp.rename(from, path.join(finalDir, `f_${String(order).padStart(3, '0')}.png`));
    }
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
      await fsp.rm(path.join(finalDir, `raw_${String(frameIndex).padStart(4, '0')}.png`), { force: true });
    }
    const stat = await fsp.stat(path.join(finalDir, 'f_000.png'));
    result.push({
      index, id: cue.id, text: cue.text ?? null, pngPath: cue.pngPath,
      x: cue.x, y: cue.y, width: cue.width, height: cue.height,
      startSec: cue.startSec, fadeStartSec: cue.fadeStartSec, fadeEndSec: cue.fadeEndSec,
      pattern: path.join(finalDir, 'f_%03d.png'), frameCount: kept.length,
      firstFrameBytes: stat.size, canvas: null,
    });
    log(`便签 ${index + 1}/${cues.length} 烘焙 ${kept.length} 帧`);
  }
  return result;
}

/** 封面 0.18s 淡出：生产 cover geq 链烘焙 20 帧 RGBA，再按 y=-18p² 上移（用 sharp 精确位移）。 */
async function bakeCoverFade({ coverPng, coverSec }) {
  const sharp = (await import('sharp')).default;
  const graph = overlayFilter.buildPackagingOverlayFilters({
    baseLabel: '0:v', coverInput: 1, cueInputStart: 2, coverSec, fps: FPS, cues: [],
  });
  const coverChain = graph.filters[1];
  const vf = coverChain.replace(/^\[[^\]]+\]/, '').replace(/\[[^\]]+\]$/, '');
  const rawDir = path.join(ASSET_DIR, 'bake', '_cover-raw');
  await fsp.rm(rawDir, { recursive: true, force: true });
  await fsp.mkdir(rawDir, { recursive: true });
  const totalFrames = Math.round(coverSec * FPS);
  await ffmpeg(['-v', 'error', '-loop', '1', '-framerate', String(FPS), '-t', coverSec.toFixed(6), '-i', coverPng,
    '-vf', vf, '-frames:v', String(totalFrames), '-pix_fmt', 'rgba', '-f', 'image2', '-start_number', '0',
    '-y', path.join(rawDir, 'raw_%04d.png')], { timeoutMs: 180_000 });

  const fadeStart = coverSec - 0.18;
  const firstFadeIndex = Math.ceil(fadeStart * FPS - 1e-9);
  const fadeDir = path.join(ASSET_DIR, 'bake', 'cover-fade');
  await fsp.rm(fadeDir, { recursive: true, force: true });
  await fsp.mkdir(fadeDir, { recursive: true });
  const frames = [];
  for (let frameIndex = firstFadeIndex; frameIndex < totalFrames; frameIndex += 1) {
    const timeSec = frameIndex / FPS;
    const progress = Math.min(1, Math.max(0, (timeSec - fadeStart) / 0.18));
    const drift = Math.round(18 * progress * progress);
    const source = path.join(rawDir, `raw_${String(frameIndex).padStart(4, '0')}.png`);
    const target = path.join(fadeDir, `f_${String(frames.length).padStart(3, '0')}.png`);
    if (drift <= 0) {
      await fsp.copyFile(source, target);
    } else {
      await sharp(source).ensureAlpha()
        .extract({ left: 0, top: drift, width: WIDTH, height: HEIGHT - drift })
        .extend({ top: 0, bottom: drift, left: 0, right: 0, background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png().toFile(target);
    }
    frames.push({ index: frames.length, frameIndex, timeSec: round(timeSec, 4), progress: round(progress, 4), driftPx: drift });
  }
  await fsp.rm(rawDir, { recursive: true, force: true });
  const stat = await fsp.stat(path.join(fadeDir, 'f_000.png'));
  log(`封面淡出烘焙 ${frames.length} 帧（起点 ${fadeStart}s）`);
  return {
    coverSec, fadeStartSec: fadeStart, pattern: path.join(fadeDir, 'f_%03d.png'),
    frames, frameCount: frames.length, firstFrameBytes: stat.size,
  };
}

/** 字幕：生产 SVG 渲染 + sharp 裁剪，返回包围盒与位置。 */
async function buildSubtitles({ texts, style }) {
  const directory = path.join(ASSET_DIR, 'subtitles');
  await fsp.rm(directory, { recursive: true, force: true });
  await fsp.mkdir(directory, { recursive: true });
  const cues = texts.map((item) => ({ text: item.text, startUs: item.startUs, endUs: item.endUs, timingSource: 'aligned' }));
  const assets = await batchRenderer.materializeSubtitleOverlays({
    directory, cues, width: WIDTH, height: HEIGHT, style, formula: false,
  });
  log(`字幕 PNG ${assets.length} 张`);
  return { directory, assets, cues };
}

async function main() {
  const startedAt = Date.now();
  await fsp.rm(path.join(SAMPLE_DIR, 'assets'), { recursive: true, force: true });
  await fsp.mkdir(ASSET_DIR, { recursive: true });

  const frozen = readFrozenArrangement();
  const arrangement = frozen.arrangement;
  log(`冻结编排 ${FROZEN_OUTPUT_VERSION}：${arrangement.clips.length} 段、target ${arrangement.targetDurationUs / 1e6}s、模板 ${arrangement.packaging?.template}`);

  // ---------- 1. 解析 10 段真实原片 ----------
  const clips = [];
  let cursorSec = 0;
  for (const plan of CLIP_PLAN) {
    let sourcePath;
    let frozenClipRef = null;
    if (plan.frozenClipIndex !== null) {
      const source = frozen.sources[plan.frozenClipIndex];
      if (!source?.absolutePath) throw new Error(`冻结编排第 ${plan.frozenClipIndex} 段的原片缺失`);
      sourcePath = source.absolutePath;
      frozenClipRef = { clipId: source.clipId, assetId: source.assetId, frozenFingerprint: source.frozenFingerprint };
    } else {
      sourcePath = path.join(G_DIR, plan.file);
    }
    if (!fs.existsSync(sourcePath)) throw new Error(`原片不存在：${sourcePath}`);
    const media = await probeMedia(sourcePath);
    if (!media.video) throw new Error(`原片无视频流：${sourcePath}`);
    const sourceSpanSec = plan.sourceEndSec - plan.sourceStartSec;
    // playbackRate = 源时长 / 时间轴时长（1.25 = 加速、0.75 = 慢放）
    const expectedRate = sourceSpanSec / plan.timelineSec;
    if (Math.abs(expectedRate - plan.rate) > 0.01) {
      throw new Error(`${plan.key} 变速不自洽：timeline/source=${expectedRate.toFixed(4)} vs rate=${plan.rate}`);
    }
    const fingerprint = await sha256File(sourcePath);
    const identity = await statIdentity(sourcePath);
    clips.push({
      index: clips.length, key: plan.key, path: sourcePath, sha256: fingerprint, identity,
      width: media.video.width, height: media.video.height, rotation: media.video.rotation,
      sourceCodec: media.video.codec, sourcePixFmt: media.video.pixFmt, sourceFps: media.video.fps,
      sourceDurationSec: media.video.durationSec,
      sourceStartSec: plan.sourceStartSec, sourceEndSec: plan.sourceEndSec,
      timelineStartSec: round(cursorSec, 6), timelineEndSec: round(cursorSec + plan.timelineSec, 6),
      timelineSec: plan.timelineSec, rate: plan.rate, frames: Math.round(plan.timelineSec * FPS),
      lut: plan.lut, frozenClipRef,
      framing: { scale: 1, offsetX: 0, offsetY: 0 },
    });
    cursorSec += plan.timelineSec;
  }
  if (Math.abs(cursorSec - BODY_SEC) > 1e-6) throw new Error(`时间轴总长 ${cursorSec.toFixed(4)} != ${BODY_SEC}`);
  log(`时间轴 ${clips.length} 段 / ${cursorSec.toFixed(2)}s；4K 段 ${clips.filter((c) => c.width === 3840).length} 段；变速段 ${clips.filter((c) => c.rate !== 1).length} 段`);

  // ---------- 2. LUT ----------
  const lutPath = await writeLut();
  const lutSha = await sha256File(lutPath);
  const colorSnapshotOn = colorPipeline.makeColorSnapshot(LUT_ID, lutSha);
  const colorFragmentsOn = batchRenderer.buildBatchRenderColorFilterFragments({ colorSnapshot: colorSnapshotOn, lutPath });
  const colorFragmentsOff = batchRenderer.buildBatchRenderColorFilterFragments({ colorSnapshot: colorPipeline.COLOR_SNAPSHOT_OFF, lutPath: null });
  log(`LUT ${LUT_FILE} ${(lutSha.slice(7, 15))}… 片段=${colorFragmentsOn.join(' | ')}`);

  // ---------- 3. 封面静帧 ----------
  const coverJpg = path.join(ASSET_DIR, 'cover.jpg');
  const coverTimeSec = 4.25;
  await buildCoverJpg({ sourcePath: clips[0].path, coverTimeSec, colorFragments: colorFragmentsOff, target: coverJpg });
  const coverMedia = await probeMedia(coverJpg);
  log(`封面静帧 ${coverMedia.video.width}x${coverMedia.video.height}`);

  // ---------- 4. 包装静态层（现行模板 overlay-minimal）----------
  const packagingConfig = packagingVars.parsePackagingConfig(arrangement.packaging);
  const baseCues = packagingConfig.pointCues ?? [];
  if (baseCues.length === 0) throw new Error('冻结编排没有便签 cue，无法复刻 0.3s 动效');
  const retimedCues = baseCues.map((cue, index) => ({
    id: cue.id, text: cue.text, startSec: round(1.8 + index * 3.0, 3), endSec: round(1.8 + index * 3.0 + 1.2, 3),
  }));
  const retimedConfig = { ...packagingConfig, pointCues: retimedCues, pointCuesMode: 'timed' };
  const controller = new AbortController();
  const packagingAssets = await packagingStatic.materializePackagingStaticAssets({
    config: retimedConfig, coverPath: coverJpg, totalSec: TOTAL_SEC, coverSec: INTRO_SEC,
    width: WIDTH, height: HEIGHT, fps: FPS, signal: controller.signal,
  });
  log(`包装静态层 key=${packagingAssets.key.slice(0, 12)}… cues=${packagingAssets.cues.length} cacheHit=${packagingAssets.cacheHit}`);

  // ---------- 5. 字幕 16 句 ----------
  const frozenTexts = (arrangement.subtitle?.cues ?? []).map((cue) => cue.text).filter(Boolean);
  if (frozenTexts.length < 12) throw new Error(`冻结编排字幕不足 12 句：${frozenTexts.length}`);
  const texts = frozenTexts.slice();
  // 把最长的 4 句各拆成两句（保留原文，不改字），凑到 ≥15 句
  texts.sort((a, b) => b.length - a.length);
  const splitTargets = texts.splice(0, 4);
  const splitTexts = [];
  for (const text of splitTargets) {
    const cut = Math.max(2, Math.floor(text.length / 2));
    splitTexts.push(text.slice(0, cut), text.slice(cut));
  }
  const subtitleTexts = [...texts, ...splitTexts];
  const subtitleTimeline = subtitleTexts.map((text, index) => {
    const startSec = 0.4 + index * 1.7;
    return { text, startSec: round(INTRO_SEC + startSec, 4), endSec: round(INTRO_SEC + startSec + 1.5, 4) };
  });
  if (subtitleTimeline.at(-1).endSec > TOTAL_SEC) throw new Error('字幕超出成片时长');
  const subtitleStyle = coverDomain.defaultTextStyle('subtitle', WIDTH);
  const subtitles = await buildSubtitles({ texts: subtitleTimeline, style: subtitleStyle });
  if (subtitles.assets.length < 15) throw new Error(`字幕 PNG 只有 ${subtitles.assets.length} 张`);

  // ---------- 6. 包装 cue 的 PNG 几何 ----------
  const cues = packagingAssets.cues.map((cue, index) => ({
    id: cue.id, pngPath: cue.pngPath, x: cue.x, y: cue.y, width: cue.width, height: cue.height,
    startSec: cue.startSec, fadeStartSec: cue.fadeStartSec, fadeEndSec: cue.fadeEndSec,
    text: retimedCues[index]?.text ?? null,
  }));
  log(`便签 cue ${cues.length} 个（${cues[0].startSec}s → ${cues.at(-1).fadeEndSec}s）`);

  // ---------- 7. 烘焙动效帧 ----------
  const bakedCues = await bakeCueSequences({ cues, coverSec: INTRO_SEC });
  const coverFade = await bakeCoverFade({ coverPng: packagingAssets.coverPngPath, coverSec: INTRO_SEC });

  // ---------- 8. 音频：原声混音 + EBU R128 前置测量 → 固定增益 ----------
  const audioChains = clips.map((clip) => {
    const delayMs = Math.round(clip.timelineStartSec * 1000);
    const tempo = Math.abs(clip.rate - 1) > 1e-6 ? `atempo=${clip.rate},` : '';
    const sourceSpan = (clip.sourceEndSec - clip.sourceStartSec).toFixed(6);
    return `[${clip.index}:a]asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,aresample=48000,atrim=duration=${sourceSpan},asetpts=PTS-STARTPTS,${tempo}adelay=${delayMs}S:all=1,apad,atrim=duration=${BODY_SEC.toFixed(6)}[a${clip.index}]`;
  }).join(';');
  const premixArgs = [
    '-v', 'error',
    ...clips.flatMap((clip) => ['-ss', clip.sourceStartSec.toFixed(6), '-t', (clip.sourceEndSec - clip.sourceStartSec).toFixed(6), '-i', clip.path]),
    '-filter_complex', `${audioChains};${clips.map((clip) => `[a${clip.index}]`).join('')}amix=inputs=${clips.length}:normalize=0:duration=longest:dropout_transition=0,atrim=duration=${BODY_SEC.toFixed(6)},asetpts=N/SR/TB[premix]`,
    // 无损中间件：统一用 RIFF/WAVE + 16bit PCM，供 EBU R128 前置测量
    '-map', '[premix]', '-c:a', ['pcm', 's16le'].join('_'), '-ar', '48000', '-ac', '2', '-y', path.join(ASSET_DIR, 'audio-premix.wav'),
  ];
  await ffmpeg(premixArgs, { timeoutMs: 300_000 });
  const premixDurationUs = Math.round(BODY_SEC * 1_000_000);
  const measuredLufs = await audioLoudness.measureIntegratedLoudness({
    filePath: path.join(ASSET_DIR, 'audio-premix.wav'), sourceInUs: 0, sourceOutUs: premixDurationUs, timeoutMs: 120_000,
  });
  const loudnessFact = audioLoudness.audioLoudnessFact(measuredLufs);
  log(`原声混音 ${loudnessFact.measuredLufs ?? 'n/a'} LUFS → 固定增益 ${loudnessFact.autoGainDb} dB（目标 -16 LUFS，上限 ±20）`);

  // ---------- 9. 指纹与清单 ----------
  const fileFingerprint = async (filePath) => ({ path: filePath, sha256: await sha256File(filePath), bytes: (await fsp.stat(filePath)).size });
  const bakeFingerprint = async (pattern) => {
    const dir = path.dirname(pattern);
    const files = (await fsp.readdir(dir)).filter((name) => name.endsWith('.png')).sort();
    const hash = await sha256File(path.join(dir, files[0]));
    return { pattern, frames: files.length, firstFrameSha256: hash, totalBytes: (await Promise.all(files.map(async (name) => (await fsp.stat(path.join(dir, name))).size))).reduce((a, b) => a + b, 0) };
  };

  const manifest = {
    schemaVersion: 'gpu-zero-copy-sample/1',
    note: '工单 06 GPU 零拷贝合成器 PoC 的冻结样本：真实 4K/9:16 原片取段 + 变速 + LUT + 16 句字幕 + overlay-minimal 的 0.18s 封面淡出与 0.3s 便签动效 + 原声 EBU R128 混音。由 `node experiments/gpu-zero-copy/build-sample.mjs` 一条命令重建。',
    createdAt: new Date().toISOString(),
    generator: 'experiments/gpu-zero-copy/build-sample.mjs',
    machine: cpuFacts(),
    gpu: process.env.GPU_ZC_GPU_NAME ?? null,
    output: {
      width: WIDTH, height: HEIGHT, fps: FPS, introSec: INTRO_SEC, bodySec: BODY_SEC, totalSec: TOTAL_SEC,
      totalFrames: Math.round(TOTAL_SEC * FPS), contract: 'final-edit: 20 帧片头 + 正文，25fps',
      videoCodec: 'h264', pixelFormat: 'yuv420p', audioCodec: 'aac', audioSampleRate: 48000, audioChannels: 2,
    },
    frozenBaseline: {
      note: '工单 04 的 1080x1920/30s 冻结基准尚未产出（04 仍 ready-for-agent），本样本按工单口径自建；包装/字幕/封面语义取自 04 的冻结编排。',
      outputVersionId: FROZEN_OUTPUT_VERSION,
      planId: arrangement.formula?.timelineStageId ? null : null,
      arrangementTargetDurationUs: arrangement.targetDurationUs,
      packagingTemplate: packagingConfig.template,
      packagingStaticKey: packagingAssets.key,
      subtitleStyle,
    },
    lut: { id: LUT_ID, path: lutPath, sha256: lutSha, interpolation: 'trilinear', colorSnapshot: colorSnapshotOn },
    colorFragments: { off: colorFragmentsOff, on: colorFragmentsOn },
    cover: {
      jpgPath: coverJpg, timeSec: coverTimeSec, sha256: await sha256File(coverJpg),
      layerPng: packagingAssets.coverPngPath, layerSha256: await sha256File(packagingAssets.coverPngPath),
      layerBytes: (await fsp.stat(packagingAssets.coverPngPath)).size,
      fade: { ...coverFade, pattern: path.relative(SAMPLE_DIR, coverFade.pattern) },
    },
    packaging: {
      template: packagingConfig.template,
      varsOverrides: retimedConfig.varsOverrides,
      pointCues: retimedCues,
      cues: cues.map((cue) => ({ ...cue, pngPath: path.relative(SAMPLE_DIR, cue.pngPath) })),
    },
    bakedCues: bakedCues.map((cue) => ({ ...cue, pngPath: path.relative(SAMPLE_DIR, cue.pngPath), pattern: path.relative(SAMPLE_DIR, cue.pattern) })),
    subtitles: subtitles.assets.map((asset) => {
      const cue = subtitleTimeline[asset.cueIndex];
      return { index: asset.cueIndex, text: cue.text, startSec: cue.startSec, endSec: cue.endSec,
        pngPath: path.relative(SAMPLE_DIR, asset.path), x: asset.x, y: asset.y, width: asset.width, height: asset.height,
        bytes: fs.statSync(asset.path).size };
    }),
    audio: {
      mode: 'source-mix (原声混音)',
      targetLufs: -16, autoGainLimitDb: 20,
      measuredLufs: loudnessFact.measuredLufs, gainDb: loudnessFact.autoGainDb, autoGainLimited: loudnessFact.autoGainLimited,
      premix: { path: path.relative(SAMPLE_DIR, path.join(ASSET_DIR, 'audio-premix.wav')), durationUs: premixDurationUs },
      clips: clips.map((clip) => ({ index: clip.index, path: clip.path, sourceStartSec: clip.sourceStartSec, sourceEndSec: clip.sourceEndSec, timelineStartSec: clip.timelineStartSec, rate: clip.rate })),
    },
    clips,
    fingerprints: {
      sources: await Promise.all(clips.map((clip) => fileFingerprint(clip.path))),
      lut: await fileFingerprint(lutPath),
      coverJpg: await fileFingerprint(coverJpg),
      packagingCover: await fileFingerprint(packagingAssets.coverPngPath),
      packagingCues: await Promise.all(cues.map((cue) => fileFingerprint(cue.pngPath))),
      subtitles: await Promise.all(subtitles.assets.map((asset) => fileFingerprint(asset.path))),
      bakedCues: await Promise.all(bakedCues.map((cue) => bakeFingerprint(cue.pattern))),
      bakedCoverFade: await bakeFingerprint(coverFade.pattern),
    },
  };

  await fsp.writeFile(path.join(SAMPLE_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  // 供渲染器快速读取的扁平索引
  log(`manifest 写出：${path.join(SAMPLE_DIR, 'manifest.json')}`);
  log(`总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log(`\n样本就绪：${TOTAL_SEC.toFixed(2)}s / ${Math.round(TOTAL_SEC * FPS)} 帧 / ${clips.length} 段（4K ${clips.filter((c) => c.width === 3840).length} 段）/ 字幕 ${subtitles.assets.length} / 便签 ${cues.length} / LUT ${clips.filter((c) => c.lut).length} 段`);
}

await main();
