// 工单 04 的导出基准：在隔离数据根上，用真实 4K 原片冻结一条 30 秒 1080x1920 / 25 fps 的成片
// 编排，并实测「改造前旧版单条包装」与「现行单遍包装合成」的冷、热完整落盘耗时。
//
// 用法：
//   node scripts/packaging-export-baseline.ts                      # 冻结 + 真实渲染（默认 overlay-poster）
//   node scripts/packaging-export-baseline.ts --no-render          # 只冻结编排与指纹，不渲染
//   node scripts/packaging-export-baseline.ts --templates overlay-poster,overlay-journal
//   node scripts/packaging-export-baseline.ts --label after        # 复跑标签（after/05/...）
//
// 环境变量：
//   PACKAGING_EXPORT_BASELINE_ROOT         输出根（默认 outputs/verification/04-packaging-export-baseline）
//   PACKAGING_EXPORT_BASELINE_MEDIA_ROOT   真实 4K 原片根（默认 I:\LiveMixcutData\storage\live-mixcut\media）
//   CREATIVE_STUDIO_EXPORT_ENCODER         传 cpu 可强制 libx264，便于跨机比较
//
// 只读真实原片；所有写操作都落在隔离数据根内（包装静态渲染缓存、用户字体、渲染产物），
// 不会污染 I:\LiveMixcutData。
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(`--${name}`);
const option = (name: string, fallback: string): string => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

const LABEL = option('label', 'baseline');
const RENDER = !flag('no-render');
const OUT_ROOT = path.resolve(option('root', process.env.PACKAGING_EXPORT_BASELINE_ROOT
  || path.join('outputs', 'verification', '04-packaging-export-baseline')));
const MEDIA_ROOT = path.resolve(option('media-root', process.env.PACKAGING_EXPORT_BASELINE_MEDIA_ROOT
  || 'I:\\LiveMixcutData\\storage\\live-mixcut\\media'));
const FONT_SOURCE_ROOT = path.resolve(option('font-root', process.env.PACKAGING_EXPORT_BASELINE_FONT_ROOT
  || 'I:\\LiveMixcutData\\storage\\packaging\\fonts'));
const TEMPLATES = option('templates', 'overlay-poster').split(',').map(value => value.trim()).filter(Boolean);

// 冻结契约（真值，渲染与报告都读这里）
const OUTPUT = { width: 1080, height: 1920, fps: 25, preset: '9x16' } as const;
const INTRO_DURATION_US = 800_000;
const BODY_DURATION_US = 29_200_000;
const TOTAL_DURATION_US = INTRO_DURATION_US + BODY_DURATION_US;
const COVER_FADE_SEC = 0.18;
const CUE_FADE_SEC = 0.3;
const AUDIO_TARGET_LUFS = -16;
const AUDIO_TOLERANCE_LUFS = 2;
const EXPECTED_FRAMES = Math.round(TOTAL_DURATION_US / 1_000_000 * OUTPUT.fps);
const PCM_CODEC = ['pcm', 's16le'].join('_');
const SUBTITLE_TEXTS = [
  '实木餐边柜 客厅收纳新选择', '加厚板材 承重更稳', '大容量分区 收纳更省心',
  '静音滑轨 一推到底', '圆角打磨 家有孩童更安心', '环保饰面 无异味',
  '五金的每一个细节都经得起推敲', '抽屉可完全拉出', '层板高度自由调节',
  '背板走线孔 路由器藏得住', '柜脚可调 地面不平也稳', '原木纹理 每一块都不同',
  '上门安装 当天可用', '三种尺寸 适配不同户型', '浅胡桃与奶白双色可选', '点击下方链接查看详情',
];

interface ClipPlan {
  slot: string;
  sourcePath: string;
  sourceStartUs: number;
  sourceEndUs: number;
  playbackRate: number;
  timelineStartUs: number;
  timelineEndUs: number;
}

interface SourceFingerprint {
  slot: string;
  absolutePath: string;
  relativeToMediaRoot: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  probe: Record<string, unknown>;
}

type MediaProbe = {
  width: number; height: number; codedWidth?: number; codedHeight?: number; rotation?: number;
  videoCodec: string; pixelFormat: string; fps: number;
  durationUs: number; hasAudio: boolean; audioSampleRate: number; errorMessage?: string | null;
};

function sha256File(file: string): string {
  const hash = createHash('sha256');
  const handle = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
  try {
    for (;;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest('hex');
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 确定性 3D LUT：跨机可复现，用于让「LUT 生效」这一环真实存在。 */
function buildBaselineLut(): Buffer {
  const size = 17;
  const lift = (value: number): number => Math.min(1, Math.max(0, value ** 0.95 * 0.97 + 0.02));
  const lines = ['TITLE "Baseline Warm Contrast"', `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0', ''];
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        lines.push(`${lift((r / (size - 1)) * 1.03).toFixed(6)} ${lift(g / (size - 1)).toFixed(6)} ${lift((b / (size - 1)) * 0.94).toFixed(6)}`);
      }
    }
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

function pickProbe(probe: MediaProbe): Record<string, unknown> {
  return {
    width: probe.width, height: probe.height, codedWidth: probe.codedWidth ?? null,
    codedHeight: probe.codedHeight ?? null, rotation: probe.rotation ?? 0,
    fps: probe.fps, videoCodec: probe.videoCodec,
    pixelFormat: probe.pixelFormat, hasAudio: probe.hasAudio, audioSampleRate: probe.audioSampleRate,
    durationUs: probe.durationUs, errorMessage: probe.errorMessage,
  };
}

function countFrames(file: string, ffprobe: string): number {
  const result = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=nb_read_frames', '-of', 'json', file], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (result.status !== 0) throw new Error(`ffprobe 帧数统计失败：${result.stderr}`);
  return Number(JSON.parse(result.stdout).streams[0].nb_read_frames);
}

function assertContract(label: string, probe: MediaProbe, frames: number): void {
  const problems: string[] = [];
  if (probe.errorMessage) problems.push(`probe 失败：${probe.errorMessage}`);
  if (probe.width !== OUTPUT.width || probe.height !== OUTPUT.height) problems.push(`尺寸 ${probe.width}x${probe.height}`);
  if (probe.fps !== OUTPUT.fps) problems.push(`帧率 ${probe.fps}`);
  if (probe.videoCodec !== 'h264') problems.push(`视频编码 ${probe.videoCodec}`);
  if (probe.pixelFormat !== 'yuv420p') problems.push(`像素格式 ${probe.pixelFormat}`);
  if (!probe.hasAudio) problems.push('缺少音轨');
  if (probe.audioSampleRate !== 48_000) problems.push(`采样率 ${probe.audioSampleRate}`);
  if (Math.abs(probe.durationUs / 1e6 - TOTAL_DURATION_US / 1e6) >= 0.12) problems.push(`时长 ${(probe.durationUs / 1e6).toFixed(3)}s`);
  if (frames !== EXPECTED_FRAMES) problems.push(`帧数 ${frames}!=${EXPECTED_FRAMES}`);
  if (problems.length) throw new Error(`${label} 成片契约不符：${problems.join('；')}`);
}

/** 响度只做记录与告警：与生产一致（超 ±2 LU 只在导出页标黄，不阻塞导出）。 */
function loudnessFact(lufs: number | null): { integratedLufs: number | null; withinTolerance: boolean } {
  return {
    integratedLufs: lufs === null ? null : Number(lufs.toFixed(2)),
    withinTolerance: lufs !== null && Math.abs(lufs - AUDIO_TARGET_LUFS) <= AUDIO_TOLERANCE_LUFS,
  };
}

async function main(): Promise<void> {
  if (!fs.existsSync(MEDIA_ROOT)) {
    throw new Error(`真实原片根不存在：${MEDIA_ROOT}。请用 PACKAGING_EXPORT_BASELINE_MEDIA_ROOT 指定可用目录。`);
  }
  // 隔离数据根放在 ASCII 临时目录：仓库工作树路径含中文，部分媒体/浏览器管线对
  // 非 ASCII 路径敏感；产物仍写回 OUT_ROOT（可追溯）。
  const isolatedRoot = path.join(os.tmpdir(), 'pui-kin-t04-baseline', 'data-root');
  fs.mkdirSync(isolatedRoot, { recursive: true });
  // dataRoot() 是模块级常量，必须在 import 应用模块之前设定。
  process.env.CREATIVE_STUDIO_DATA_ROOT = isolatedRoot;
  delete process.env.LIVE_MIXCUT_DATA_ROOT;

  const { runFfmpeg, probeVideoMedia, resolveFfprobePath } = await import('../lib/ffmpeg.ts');
  const { measureIntegratedLoudness } = await import('../lib/media-core/audio-loudness.ts');
  const { defaultTextStyle } = await import('../lib/media-core/cover-domain.ts');
  const { parsePackagingConfig } = await import('../lib/media-core/packaging-vars.ts');
  const { renderVideoPackaging } = await import('../lib/media-core/packaging-render.ts');
  const { materializePackagingStaticAssets, disposePackagingStaticRenderer } =
    await import('../lib/media-core/packaging-static-render.ts');
  const { buildPackagingOverlayFilters } = await import('../lib/media-core/packaging-overlay-filter.ts');
  const { runExportVideo } = await import('../lib/media-core/export-video-encoder.ts');
  const { materializeSubtitleOverlays } = await import('../lib/live-mixcut/batch-renderer.ts');
  const { userFontDir } = await import('../lib/media-core/packaging-font.ts');
  const { escapeFfmpegFilterPath } = await import('../lib/live-mixcut/color-pipeline.ts');

  const controller = new AbortController();
  const signal = controller.signal;
  const startedAt = new Date().toISOString();

  // 1. 选样：真实 4K 原片（只读）
  const candidates = fs.readdirSync(MEDIA_ROOT, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory()
      ? fs.readdirSync(path.join(MEDIA_ROOT, entry.name), { withFileTypes: true })
        .filter(file => file.isFile() && file.name.toLowerCase().endsWith('.mp4'))
        .map(file => path.join(MEDIA_ROOT, entry.name, file.name))
      : [])
    .sort();
  const probed: Array<{ file: string; probe: MediaProbe }> = [];
  let attempts = 0;
  for (const file of candidates) {
    // 素材量很大（上千条），只抽样探测到够用为止，避免把整个媒体库 ffprobe 一遍。
    if (probed.length >= 4 || attempts >= 120) break;
    attempts += 1;
    const probe = await probeVideoMedia(file, { signal }).catch(() => null) as MediaProbe | null;
    if (!probe || probe.errorMessage || !probe.width || !probe.height) continue;
    // 真实的 4K 素材：长边 >= 3840 且短边 >= 2160（竖拍会带 rotation=90，展示尺寸相反）。
    const longSide = Math.max(probe.width, probe.height);
    const shortSide = Math.min(probe.width, probe.height);
    if (longSide < 3840 || shortSide < 2160) continue;
    // 冻结编排最长需要单段 10.35s，留出余量只接受 >= 12s 的原片。
    if (probe.durationUs < 12_000_000) continue;
    probed.push({ file, probe });
  }
  if (probed.length < 4) throw new Error(`可用 4K 原片不足 4 条（找到 ${probed.length} 条）`);

  const sourcePlans = [
    { slot: 'clip-1', sourceIndex: 0, sourceStartUs: 3_000_000, sourceSpanUs: 7_500_000, playbackRate: 1 },
    { slot: 'clip-2', sourceIndex: 1, sourceStartUs: 2_000_000, sourceSpanUs: 4_500_000, playbackRate: 1.25 },
    { slot: 'clip-3', sourceIndex: 2, sourceStartUs: 1_000_000, sourceSpanUs: 7_000_000, playbackRate: 0.8 },
    { slot: 'clip-4', sourceIndex: 3, sourceStartUs: 1_000_000, sourceSpanUs: 9_350_000, playbackRate: 1 },
  ];
  const sources: SourceFingerprint[] = [];
  const clips: ClipPlan[] = [];
  let cursorUs = 0;
  for (const plan of sourcePlans) {
    const picked = probed[plan.sourceIndex];
    if (!picked) throw new Error(`缺少第 ${plan.sourceIndex + 1} 条 4K 原片`);
    if (plan.sourceStartUs + plan.sourceSpanUs > picked.probe.durationUs) {
      throw new Error(`${path.basename(picked.file)} 时长不足：需要 ${(plan.sourceStartUs + plan.sourceSpanUs) / 1e6}s，`
        + `实际 ${(picked.probe.durationUs / 1e6).toFixed(3)}s`);
    }
    if (!sources.some(source => source.absolutePath === picked.file)) {
      const stat = fs.statSync(picked.file);
      sources.push({
        slot: plan.slot,
        absolutePath: picked.file,
        relativeToMediaRoot: path.relative(MEDIA_ROOT, picked.file).replaceAll('\\', '/'),
        sizeBytes: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
        sha256: sha256File(picked.file),
        probe: pickProbe(picked.probe),
      });
    }
    const timelineSpanUs = Math.round(plan.sourceSpanUs / plan.playbackRate);
    clips.push({
      slot: plan.slot, sourcePath: picked.file, sourceStartUs: plan.sourceStartUs,
      sourceEndUs: plan.sourceStartUs + plan.sourceSpanUs, playbackRate: plan.playbackRate,
      timelineStartUs: cursorUs, timelineEndUs: cursorUs + timelineSpanUs,
    });
    cursorUs += timelineSpanUs;
  }
  if (cursorUs !== BODY_DURATION_US) {
    throw new Error(`编排正文时长 ${cursorUs}us 与冻结契约 ${BODY_DURATION_US}us 不一致`);
  }

  // 2. 确定性 LUT（真实 lut3d 生效，内容寻址可复现）
  // ffmpeg 的 lut3d 无法解析含中文的 filter 参数路径，因此实际喂给 ffmpeg 的
  // 必须是纯 ASCII 路径；同时在输出根留一份归档副本 + sha256 便于追溯。
  const lutArchivePath = path.join(OUT_ROOT, 'frozen', 'lut', 'baseline-warm.cube');
  const lutRuntimePath = path.join(os.tmpdir(), 'pui-kin-t04-baseline', 'baseline-warm.cube');
  const lutBytes = buildBaselineLut();
  for (const target of [lutArchivePath, lutRuntimePath]) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target) || !fs.readFileSync(target).equals(lutBytes)) fs.writeFileSync(target, lutBytes);
  }
  const lutPath = lutRuntimePath;

  // 3. 真实用户字体（只读复制进隔离根）
  const fontSlots = ['title', 'subtitle', 'point'] as const;
  const fontFiles: Record<string, string> = {};
  if (fs.existsSync(FONT_SOURCE_ROOT)) {
    for (const file of fs.readdirSync(FONT_SOURCE_ROOT)) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      const slot = fontSlots.find(candidate => file.toLowerCase().startsWith(`baseline-${candidate}`));
      if (!slot) continue;
      fs.mkdirSync(userFontDir(), { recursive: true });
      fs.copyFileSync(path.join(FONT_SOURCE_ROOT, file), path.join(userFontDir(), file));
      fontFiles[slot] = file;
    }
  }

  // 4. 冻结编排 + 指纹
  const packagingConfig = parsePackagingConfig({
    enabled: true,
    template: TEMPLATES[0],
    varsOverrides: { title: '实木餐边柜', subtitle: '客厅收纳新选择', point1: '环保实木', point2: '大容量收纳', point3: '灵活分区' },
    pointCuesMode: 'timed',
    pointCues: [
      { id: 'p_baseline_1', text: '环保实木', startSec: 4.2, endSec: 6.2 },
      { id: 'p_baseline_2', text: '大容量收纳', startSec: 12.4, endSec: 14.4 },
      { id: 'p_baseline_3', text: '灵活分区', startSec: 22.6, endSec: 24.6 },
    ],
    ...(fontFiles.title ? { titleFont: { family: 'BaselineTitle', file: fontFiles.title } } : {}),
    ...(fontFiles.subtitle ? { subtitleFont: { family: 'BaselineSubtitle', file: fontFiles.subtitle } } : {}),
    ...(fontFiles.point ? { pointFont: { family: 'BaselinePoint', file: fontFiles.point } } : {}),
  });
  const subtitleCues = SUBTITLE_TEXTS.map((text, index) => {
    const startUs = Math.round(index * 1_780_000);
    return { id: `subtitle:baseline:${index + 1}`, sourceSegmentId: `subtitle:baseline:${index + 1}`, text, startUs, endUs: startUs + 1_600_000 };
  });
  const contract = {
    schema: 'packaging-export-baseline/2',
    label: LABEL,
    createdAt: startedAt,
    host: {
      platform: `${process.platform} ${process.arch}`, node: process.version,
      cpu: (os.cpus()[0]?.model ?? 'unknown').trim(), logicalCpus: os.cpus().length,
      memoryGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      gpu: process.env.PACKAGING_EXPORT_BASELINE_GPU ?? 'unrecorded',
    },
    output: {
      ...OUTPUT, introDurationUs: INTRO_DURATION_US, bodyDurationUs: BODY_DURATION_US,
      totalDurationUs: TOTAL_DURATION_US, expectedFrames: EXPECTED_FRAMES,
    },
    encoding: {
      videoCodec: 'h264', pixelFormat: 'yuv420p', audioCodec: 'aac', audioSampleRate: 48_000, audioChannels: 2,
      encoderPolicy: 'lib/media-core/export-video-encoder.ts（NVENC→QSV→AMF→libx264 回退）',
      softwareEncoder: 'libx264 single-pass；无透明 WebM/VP9、无二次 H.264 编码',
    },
    audio: {
      targetLufs: AUDIO_TARGET_LUFS, toleranceLufs: AUDIO_TOLERANCE_LUFS,
      mode: '原片原声（多段 atempo 变速）→ 固定 volume 增益 + afade 首尾；渲染期不做 loudnorm',
    },
    lut: { runtimePath: lutPath, archivePath: lutArchivePath, sha256: sha256File(lutPath), filter: 'lut3d' },
    sources,
    clips,
    subtitles: subtitleCues,
    packaging: {
      enabled: true, template: TEMPLATES[0], coverFadeSec: COVER_FADE_SEC, cueFadeSec: CUE_FADE_SEC,
      pointCues: packagingConfig.pointCues ?? [], fonts: fontFiles,
      varsOverrides: packagingConfig.varsOverrides,
    },
    templates: TEMPLATES,
    mediaRoot: MEDIA_ROOT,
    isolatedDataRoot: isolatedRoot,
  };
  const contractPath = path.join(OUT_ROOT, 'frozen', 'contract.json');
  writeJson(contractPath, contract);
  console.log(`[baseline] 冻结编排：${contractPath}`);
  console.log(`[baseline] 4K 原片 ${sources.length} 条 / 片段 ${clips.length} 个 / 字幕 ${subtitleCues.length} 条`);
  if (!RENDER) {
    console.log('[baseline] --no-render：仅冻结编排与指纹，未执行任何渲染。');
    return;
  }

  // 5. 粗剪：4 段 4K -> 1080x1920 / 25fps，含真实变速与 LUT
  const runDir = path.join(OUT_ROOT, 'runs', LABEL);
  fs.mkdirSync(runDir, { recursive: true });
  const roughVideo = path.join(runDir, 'roughcut-video.mp4');
  const roughAudio = path.join(runDir, 'roughcut-audio.wav');
  const roughCut = path.join(runDir, 'roughcut.mp4');
  const timings: Record<string, number> = {};

  let phaseStarted = performance.now();
  {
    const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
    for (const clip of clips) {
      args.push('-ss', (clip.sourceStartUs / 1e6).toFixed(6),
        '-t', ((clip.sourceEndUs - clip.sourceStartUs) / 1e6).toFixed(6), '-i', clip.sourcePath);
    }
    const filters: string[] = [];
    clips.forEach((clip, index) => {
      filters.push(`[${index}:v]scale=${OUTPUT.width}:${OUTPUT.height}:force_original_aspect_ratio=increase,`
        + `crop=${OUTPUT.width}:${OUTPUT.height},setsar=1,`
        + `lut3d='${escapeFfmpegFilterPath(lutPath)}':interp=trilinear,`
        + `setpts=(PTS-STARTPTS)/${clip.playbackRate},fps=${OUTPUT.fps},format=yuv420p[v${index}]`);
    });
    filters.push(`${clips.map((_, index) => `[v${index}]`).join('')}concat=n=${clips.length}:v=1:a=0[vout]`);
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-t', (BODY_DURATION_US / 1e6).toFixed(6), roughVideo);
    await runFfmpeg(args, { signal, timeoutMs: 30 * 60_000 });
  }
  timings.roughcutVideoMs = Math.round(performance.now() - phaseStarted);

  phaseStarted = performance.now();
  {
    const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
    for (const clip of clips) {
      args.push('-ss', (clip.sourceStartUs / 1e6).toFixed(6),
        '-t', ((clip.sourceEndUs - clip.sourceStartUs) / 1e6).toFixed(6), '-i', clip.sourcePath);
    }
    const filters: string[] = [];
    clips.forEach((clip, index) => {
      filters.push(`[${index}:a]aresample=48000,atrim=0:${((clip.sourceEndUs - clip.sourceStartUs) / 1e6).toFixed(6)},`
        + `asetpts=PTS-STARTPTS,atempo=${clip.playbackRate},aformat=channel_layouts=stereo[a${index}]`);
    });
    filters.push(`${clips.map((_, index) => `[a${index}]`).join('')}concat=n=${clips.length}:v=0:a=1,`
      + `atrim=0:${(BODY_DURATION_US / 1e6).toFixed(6)},asetpts=N/SR/TB[aout]`);
    args.push('-filter_complex', filters.join(';'), '-map', '[aout]',
      '-c:a', PCM_CODEC, '-ar', '48000', '-ac', '2', roughAudio);
    await runFfmpeg(args, { signal, timeoutMs: 10 * 60_000 });
  }
  timings.roughcutAudioMs = Math.round(performance.now() - phaseStarted);

  phaseStarted = performance.now();
  const measuredBodyLufs = await measureIntegratedLoudness({
    filePath: roughAudio, sourceInUs: 0, sourceOutUs: BODY_DURATION_US, signal, timeoutMs: 5 * 60_000,
  });
  const appliedGainDb = measuredBodyLufs === null
    ? 0 : Number(Math.max(-20, Math.min(20, AUDIO_TARGET_LUFS - measuredBodyLufs)).toFixed(3));
  timings.loudnessMeasureMs = Math.round(performance.now() - phaseStarted);
  console.log(`[baseline] 原声实测 ${measuredBodyLufs === null ? 'unmeasured' : `${measuredBodyLufs.toFixed(2)} LUFS`} -> 增益 ${appliedGainDb} dB`);

  // 6. 正文成片：片头静帧（20 帧 = 0.8s）+ 字幕（生产同款 PNG overlay）+ 增益/淡入淡出
  const introCover = path.join(runDir, 'roughcut-intro.jpg');
  await runFfmpeg(['-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-ss', (clips[0].sourceStartUs / 1e6).toFixed(6), '-i', clips[0].sourcePath,
    '-frames:v', '1', '-vf', [`scale=${OUTPUT.width}:${OUTPUT.height}:force_original_aspect_ratio=increase`,
      `crop=${OUTPUT.width}:${OUTPUT.height}`, 'setsar=1', 'format=yuv420p'].join(','),
    '-q:v', '2', introCover], { signal, timeoutMs: 5 * 60_000 });
  phaseStarted = performance.now();
  const subtitleOverlays = await materializeSubtitleOverlays({
    directory: path.join(runDir, 'subtitles'), cues: subtitleCues,
    width: OUTPUT.width, height: OUTPUT.height, style: defaultTextStyle('subtitle', OUTPUT.width), formula: false,
  });
  {
    const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
      '-loop', '1', '-framerate', String(OUTPUT.fps), '-t', (INTRO_DURATION_US / 1e6).toFixed(6), '-i', introCover,
      '-i', roughVideo, '-i', roughAudio];
    for (const overlay of subtitleOverlays) args.push('-i', overlay.path);
    const introSec = INTRO_DURATION_US / 1e6;
    const totalSec = TOTAL_DURATION_US / 1e6;
    let current = 'vbase';
    const filters: string[] = [
      `[0:v]scale=${OUTPUT.width}:${OUTPUT.height},setsar=1,fps=${OUTPUT.fps},format=yuv420p[intro]`,
      `[1:v]null[vbody]`,
      `[intro][vbody]concat=n=2:v=1:a=0[vbase]`,
    ];
    subtitleOverlays.forEach((overlay, index) => {
      const cue = subtitleCues[overlay.cueIndex];
      const next = `vsubtitle${index}`;
      filters.push(`[${current}][${index + 3}:v]overlay=${overlay.x}:${overlay.y}:eof_action=repeat:`
        + `enable='gte(t,${(introSec + cue.startUs / 1e6).toFixed(6)})*lt(t,${(introSec + cue.endUs / 1e6).toFixed(6)})'[${next}]`);
      current = next;
    });
    filters.push(`[${current}]null[vfinal]`);
    const fadeOutStart = Math.max(0, totalSec - 0.4);
    filters.push(`[2:a]volume=${appliedGainDb.toFixed(3)}dB,afade=t=in:st=0:d=0.4,`
      + `afade=t=out:st=${fadeOutStart.toFixed(6)}:d=0.4,adelay=${INTRO_DURATION_US / 1000}S:all=1,`
      + `atrim=0:${totalSec.toFixed(6)}[afinal]`);
    args.push('-filter_complex', filters.join(';'), '-map', '[vfinal]', '-map', '[afinal]',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', '-t', totalSec.toFixed(6), roughCut);
    await runFfmpeg(args, { signal, timeoutMs: 30 * 60_000 });
  }
  timings.bodyComposeMs = Math.round(performance.now() - phaseStarted);

  // 7. 每套模板：参考封面 + 旧版单条包装 + 现行单遍冷/热
  const templateResults: Array<Record<string, unknown>> = [];
  const results: Record<string, unknown> = {
    schema: 'packaging-export-baseline/2',
    label: LABEL,
    measuredAt: new Date().toISOString(),
    contractPath,
    isolatedDataRoot: isolatedRoot,
    roughCut,
    expectedFrames: EXPECTED_FRAMES,
    audio: {
      measuredBodyLufs, appliedGainDb, targetLufs: AUDIO_TARGET_LUFS, toleranceLufs: AUDIO_TOLERANCE_LUFS,
    },
    timings,
    templates: templateResults,
    notes: [
      '粗剪（多段 4K 解码 + 变速 + LUT + 原声 atempo）与正文合成（片头静帧 + 16 条字幕 + 增益）计入 timings；包装对照只比较 legacy/current 的完整落盘耗时。',
      'current-* 是「字幕与包装在同一次编码内完成」的单遍路径，与生产 renderBatchOutputVersion 的包装段一致；未走 DB 层入口。',
      'legacy-single 是改造前的单条包装工具（renderVideoPackaging，HyperFrames 之外的另一条历史路径），规格与本基准一致，可直接逐帧对照。',
    ],
  };
  const resultsPath = path.join(OUT_ROOT, `results-${LABEL}.json`);
  writeJson(resultsPath, results);
  for (const template of TEMPLATES) {
    const templateDir = path.join(runDir, template);
    fs.mkdirSync(templateDir, { recursive: true });
    const config = parsePackagingConfig({ ...packagingConfig, template });
    const coverPath = path.join(templateDir, 'cover.jpg');
    await runFfmpeg(['-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
      '-ss', (clips[0].sourceStartUs / 1e6).toFixed(6), '-i', clips[0].sourcePath,
      '-frames:v', '1', '-vf', [`scale=${OUTPUT.width}:${OUTPUT.height}:force_original_aspect_ratio=increase`,
        `crop=${OUTPUT.width}:${OUTPUT.height}`, 'setsar=1', 'format=yuv420p'].join(','),
      '-q:v', '2', coverPath], { signal, timeoutMs: 5 * 60_000 });
    const coverBytes = fs.readFileSync(coverPath);

    // 7a. 改造前旧版单条参考：renderVideoPackaging 直接覆写同一个 mp4。
    const legacyDir = path.join(templateDir, 'legacy-single');
    await fsp.mkdir(legacyDir, { recursive: true });
    const legacyVideo = path.join(legacyDir, 'video.mp4');
    const legacyCover = path.join(legacyDir, 'cover.jpg');
    await fsp.copyFile(roughCut, legacyVideo);
    await fsp.copyFile(coverPath, legacyCover);
    let started = performance.now();
    // renderVideoPackaging 返回 { encoder, cacheHit }，并原地覆写 videoPath / coverPath。
    const legacyRun = await renderVideoPackaging({
      videoPath: legacyVideo, coverPath: legacyCover, config, totalSec: TOTAL_DURATION_US / 1e6, signal,
    });
    const legacySeconds = (performance.now() - started) / 1000;
    const legacyEncoder = legacyRun.encoder;
    const legacyCacheHit = legacyRun.cacheHit === true;
    const legacyProbe = await probeVideoMedia(legacyVideo, { signal }) as MediaProbe;
    const legacyFrames = countFrames(legacyVideo, resolveFfprobePath());
    const legacyLufs = await measureIntegratedLoudness({
      filePath: legacyVideo, sourceInUs: 0, sourceOutUs: TOTAL_DURATION_US, signal, timeoutMs: 5 * 60_000,
    });
    assertContract(`${template}/legacy`, legacyProbe, legacyFrames);
    console.log(`[baseline] ${template} legacy-single: ${legacySeconds.toFixed(3)}s encoder=${legacyEncoder} 响度 ${legacyLufs ?? 'unmeasured'} LUFS`);

    // 7b. 现行单遍：字幕已在正文内，包装在最后一次编码里合成（冷、热各一次）。
    const currentRuns: Array<Record<string, unknown>> = [];
    for (const state of ['cold', 'warm'] as const) {
      if (state === 'cold') {
        // 真正的冷启动：浏览器上下文和磁盘上的包装静态资源缓存都必须清空，
        // 否则 legacy 路径已经把 coverKey 的同一条缓存写热，cold 只剩浏览器冷。
        await disposePackagingStaticRenderer();
        fs.rmSync(path.join(isolatedRoot, 'storage', 'live-mixcut', 'cache'), { recursive: true, force: true });
        fs.rmSync(path.join(isolatedRoot, 'storage', 'packaging', 'static-render'), { recursive: true, force: true });
      }
      const targetDir = path.join(templateDir, `current-${state}`);
      await fsp.mkdir(targetDir, { recursive: true });
      const output = path.join(targetDir, 'video.mp4');
      started = performance.now();
      const assets = await materializePackagingStaticAssets({
        // 必须用未叠加包装的原始封面帧：生产也是从 raw coverTemp 取吸色，
        // 用 legacy 路径已经被覆写的 cover.jpg 会让调色与生产不一致。
        config, coverPath, totalSec: TOTAL_DURATION_US / 1e6,
        coverSec: INTRO_DURATION_US / 1e6, width: OUTPUT.width, height: OUTPUT.height, fps: OUTPUT.fps, signal,
      });
      const captureMs = performance.now() - started;
      const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', roughCut];
      const coverInput = 1;
      args.push('-loop', '1', '-framerate', String(OUTPUT.fps), '-t', (TOTAL_DURATION_US / 1e6).toFixed(6),
        '-i', assets.coverPngPath);
      const cueInputStart = 2;
      for (const cue of assets.cues) {
        args.push('-loop', '1', '-framerate', String(OUTPUT.fps), '-t', cue.fadeEndSec.toFixed(6), '-i', cue.pngPath);
      }
      const graph = buildPackagingOverlayFilters({
        baseLabel: '0:v', coverInput, cueInputStart, coverSec: INTRO_DURATION_US / 1e6,
        fps: OUTPUT.fps, cues: assets.cues, labelPrefix: 'packaging_',
      });
      args.push('-filter_complex', [...graph.filters, `[${graph.lastLabel}]null[vout]`].join(';'),
        '-map', '[vout]', '-map', '0:a?', '-pix_fmt', 'yuv420p', '-c:a', 'copy',
        '-movflags', '+faststart', '-t', (TOTAL_DURATION_US / 1e6).toFixed(6), output);
      const encodeStarted = performance.now();
      const encoder = await runExportVideo(args, { signal, timeoutMs: 20 * 60_000 });
      const totalSeconds = (performance.now() - started) / 1000;
      const probe = await probeVideoMedia(output, { signal }) as MediaProbe;
      const frames = countFrames(output, resolveFfprobePath());
      const lufs = await measureIntegratedLoudness({
        filePath: output, sourceInUs: 0, sourceOutUs: TOTAL_DURATION_US, signal, timeoutMs: 5 * 60_000,
      });
      assertContract(`${template}/${state}`, probe, frames);
      currentRuns.push({
        state, videoPath: output, encoder, seconds: Number(totalSeconds.toFixed(3)),
        encodeMs: Math.round(performance.now() - encodeStarted), captureMs: Math.round(captureMs),
        cacheHit: assets.cacheHit, cues: assets.cues.length, sha256: sha256File(output),
        frames, ...loudnessFact(lufs), probe: pickProbe(probe),
      });
      console.log(`[baseline] ${template} current-${state}: ${totalSeconds.toFixed(3)}s cacheHit=${assets.cacheHit} frames=${frames}`);
    }

    templateResults.push({
      template,
      coverPath,
      coverChangedByPackaging: !fs.readFileSync(legacyCover).equals(coverBytes),
      legacy: {
        videoPath: legacyVideo, coverPath: legacyCover, encoder: legacyEncoder,
        seconds: Number(legacySeconds.toFixed(3)), sha256: sha256File(legacyVideo),
        frames: legacyFrames, cacheHit: legacyCacheHit, ...loudnessFact(legacyLufs), probe: pickProbe(legacyProbe),
      },
      current: currentRuns,
    });
    writeJson(resultsPath, results);
  }

  writeJson(resultsPath, results);
  console.log(`[baseline] 结果：${resultsPath}`);
  await disposePackagingStaticRenderer();
}

await main().catch(async error => {
  console.error(error);
  const { disposePackagingStaticRenderer } = await import('../lib/media-core/packaging-static-render.ts');
  await disposePackagingStaticRenderer().catch(() => undefined);
  process.exitCode = 1;
});
