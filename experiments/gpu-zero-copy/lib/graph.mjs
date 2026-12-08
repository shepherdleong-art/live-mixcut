/**
 * 两条管线的滤镜图构建：现行单遍（CPU 降采样/缩放/合成 + nvenc）与 GPU 零拷贝原型。
 *
 * 现行链严格照抄 lib/live-mixcut/batch-renderer.ts 的 clipVisualFilters / 字幕 overlay /
 * packaging-overlay-filter 语义（同参数、同顺序），包装与字幕 PNG 直接来自生产函数。
 * GPU 链只把「帧在显存里怎么走」换掉，编码器与音频链完全共用。
 */
import path from 'node:path';
import { EXP_DIR } from './util.mjs';

const FPS = 25;
const WIDTH = 1080;
const HEIGHT = 1920;

export function sampleDir() {
  return path.join(EXP_DIR, 'sample');
}

export function assetPath(relativeOrAbsolute) {
  return path.isAbsolute(relativeOrAbsolute) ? relativeOrAbsolute : path.join(sampleDir(), relativeOrAbsolute);
}

function even(value) {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

/** 原片显示尺寸（考虑旋转元数据）与 cover 缩放后的目标尺寸。 */
export function displayGeometry(clip) {
  const rotated = clip.rotation !== null && Math.abs(clip.rotation % 180) === 90;
  const displayWidth = rotated ? clip.height : clip.width;
  const displayHeight = rotated ? clip.width : clip.height;
  const scale = Math.max(WIDTH / displayWidth, HEIGHT / displayHeight);
  const scaledDisplayWidth = even(displayWidth * scale);
  const scaledDisplayHeight = even(displayHeight * scale);
  // 转置前的“存储方向”目标尺寸：横竖互换
  const storedWidth = rotated ? scaledDisplayHeight : scaledDisplayWidth;
  const storedHeight = rotated ? scaledDisplayWidth : scaledDisplayHeight;
  return {
    rotated, displayWidth, displayHeight, scale,
    scaledDisplayWidth, scaledDisplayHeight, storedWidth, storedHeight,
    coversExactly: scaledDisplayWidth === WIDTH && scaledDisplayHeight === HEIGHT,
    transpose: clip.rotation === -90 || clip.rotation === 270 ? 'clock' : 'cclock',
  };
}

function colorFragments(manifest, clip) {
  const source = clip.lut ? manifest.colorFragments.on : manifest.colorFragments.off;
  return source.filter((fragment) => !(clip.lut === false && fragment.startsWith('setparams')));
}

/** 现行单遍：10 段 4K/9:16 原片 → CPU 解码缩放 → concat → 字幕 → 包装 → nvenc。 */
export function buildCurrentPipeline(manifest, options = {}) {
  const includePackaging = options.packaging !== false;
  const args = [];
  const filters = [];
  const inputs = [];

  for (const clip of manifest.clips) {
    args.push('-ss', clip.sourceStartSec.toFixed(6), '-t', (clip.sourceEndSec - clip.sourceStartSec).toFixed(6), '-i', clip.path);
  }
  const clipInputCount = manifest.clips.length;
  manifest.subtitles.forEach((subtitle) => {
    args.push('-i', assetPath(subtitle.pngPath));
  });
  const coverInput = clipInputCount + manifest.subtitles.length;
  args.push('-loop', '1', '-framerate', String(FPS), '-i', manifest.cover.jpgPath);
  const packagingCoverInput = coverInput + 1;
  args.push('-loop', '1', '-framerate', String(FPS), '-t', manifest.output.totalSec.toFixed(6), '-i', assetPath(manifest.cover.layerPng));
  const cueInputStart = packagingCoverInput + 1;
  manifest.packaging.cues.forEach((cue) => {
    args.push('-loop', '1', '-framerate', String(FPS), '-t', cue.fadeEndSec.toFixed(6), '-i', assetPath(cue.pngPath));
  });

  manifest.clips.forEach((clip, index) => {
    const sourceSpan = clip.sourceEndSec - clip.sourceStartSec;
    const timeScale = clip.timelineSec / sourceSpan;
    const chain = [
      `trim=duration=${sourceSpan.toFixed(6)}`,
      'setpts=PTS-STARTPTS',
      Math.abs(timeScale - 1) > 1e-7 ? `setpts=PTS*${timeScale.toFixed(8)}` : '',
      `fps=${FPS}`,
      `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase`,
      `scale=iw*${clip.framing.scale.toFixed(4)}:ih*${clip.framing.scale.toFixed(4)}`,
      `pad=iw+${WIDTH * 2}:ih+${HEIGHT * 2}:(ow-iw)/2:(oh-ih)/2:black`,
      `crop=${WIDTH}:${HEIGHT}:'(iw-${WIDTH})/2-${clip.framing.offsetX.toFixed(4)}*${WIDTH}/2':'(ih-${HEIGHT})/2-${clip.framing.offsetY.toFixed(4)}*${HEIGHT}/2'`,
      'setsar=1',
      ...colorFragments(manifest, clip),
      'format=yuv420p',
      `tpad=stop_mode=clone:stop_duration=${clip.timelineSec.toFixed(6)}`,
      `trim=end_frame=${clip.frames}`,
      'setpts=PTS-STARTPTS',
    ].filter(Boolean);
    filters.push(`[${index}:v]${chain.join(',')}[clip${index}]`);
  });

  filters.push(`${manifest.clips.map((_, index) => `[clip${index}]`).join('')}concat=n=${manifest.clips.length}:v=1:a=0[vconcat]`);
  filters.push(`[vconcat]trim=duration=${manifest.output.bodySec.toFixed(6)},setpts=PTS-STARTPTS[vbody]`);
  filters.push(`[${coverInput}:v]trim=duration=${manifest.output.introSec.toFixed(6)},setpts=PTS-STARTPTS,`
    + `scale=${WIDTH}:${HEIGHT},crop=${WIDTH}:${HEIGHT},setsar=1,fps=${FPS},format=yuv420p[intro]`);
  filters.push('[intro][vbody]concat=n=2:v=1:a=0[vbase]');

  let current = 'vbase';
  manifest.subtitles.forEach((subtitle, index) => {
    const next = `vsub${index}`;
    filters.push(`[${current}][${clipInputCount + index}:v]overlay=${subtitle.x}:${subtitle.y}:eof_action=repeat:`
      + `enable='gte(t,${subtitle.startSec.toFixed(6)})*lt(t,${subtitle.endSec.toFixed(6)})'[${next}]`);
    current = next;
  });

  const overlayGraph = includePackaging
    ? buildPackagingFilters(manifest, { baseLabel: current, coverInput: packagingCoverInput, cueInputStart })
    : { filters: [], lastLabel: current };
  filters.push(...overlayGraph.filters);
  filters.push(`[${overlayGraph.lastLabel}]null[vout]`);
  filters.push(...buildAudioFilters(manifest));
  return { args, filters, inputs, videoLabel: 'vout', audioLabel: 'aout', pipeline: 'current', encoder: 'h264_nvenc' };
}

/** GPU 零拷贝：NVDEC → scale_cuda/旋转回传 → (LUT 回传) → concat → overlay_cuda → nvenc。 */
export function buildGpuPipeline(manifest, options = {}) {
  const args = ['-init_hw_device', 'cuda=gpu:0', '-filter_hw_device', 'gpu'];
  const filters = [];
  const readbacks = [];
  const uploads = [];
  const HW = ['-hwaccel', 'cuda', '-hwaccel_device', 'gpu', '-hwaccel_output_format', 'cuda'];
  // 硬解范围：默认全部 4K+ 段落都硬解（本机 1080p/1440p 段 CPU 解也行，但混合解码会
  // 额外增加 hwupload 实例；实测在 38 路输入时反而更容易撞满显存，故默认 all）。
  const hardwareMode = options.hardwareDecode ?? 'all';
  const usesHardwareDecode = (clip) => hardwareMode === 'all' || (clip.width >= 3000 || clip.height >= 3000);
  const decodeFlags = new WeakMap();

  const pushClipInput = (clip) => {
    const hardware = usesHardwareDecode(clip);
    decodeFlags.set(clip, hardware);
    if (hardware) args.push(...HW);
    if (hardware && clip.rotation !== null) args.push('-noautorotate');
    args.push('-ss', clip.sourceStartSec.toFixed(6), '-t', (clip.sourceEndSec - clip.sourceStartSec).toFixed(6), '-i', clip.path);
  };
  manifest.clips.forEach(pushClipInput);
  const clipInputCount = manifest.clips.length;

  const subtitleInputStart = clipInputCount;
  manifest.subtitles.forEach((subtitle) => {
    const duration = subtitle.endSec - subtitle.startSec;
    args.push('-loop', '1', '-framerate', String(FPS), '-t', duration.toFixed(6), '-i', assetPath(subtitle.pngPath));
    uploads.push({
      kind: 'subtitle', label: `subtitle-${subtitle.index + 1}`, source: subtitle.pngPath,
      bytes: subtitle.bytes, frames: Math.round(duration * FPS), uploads: 1,
      note: `静态 PNG 每次导出上传 1 次；窗口 ${subtitle.startSec}→${subtitle.endSec}s`,
    });
  });

  const cueInputStart = subtitleInputStart + manifest.subtitles.length;
  manifest.bakedCues.forEach((cue) => {
    args.push('-framerate', String(FPS), '-start_number', '0', '-i', assetPath(cue.pattern));
    uploads.push({
      kind: 'packaging-cue', label: `cue-${cue.index + 1}`, source: cue.pattern,
      bytes: cue.firstFrameBytes * cue.frameCount, frames: cue.frameCount, uploads: cue.frameCount,
      note: `0.3s 入/出场逐帧预烘（生产表达式同源），逐帧上传`,
    });
  });

  // 4 帧淡出用一条 image2 序列输入（否则 4 条独立输入会把 CUDA 输入/表面数推过显存上限）
  const fadeFrames = manifest.cover.fade.frames ?? [];
  const coverFadeInputStart = cueInputStart + manifest.bakedCues.length;
  if (fadeFrames.length > 0) {
    args.push('-framerate', String(FPS), '-start_number', '0', '-i', assetPath(manifest.cover.fade.pattern));
    fadeFrames.forEach((frame) => {
      uploads.push({
        kind: 'cover-fade', label: `cover-fade-${frame.index}`, source: manifest.cover.fade.pattern,
        bytes: manifest.cover.fade.firstFrameBytes, frames: 1, uploads: 1,
        note: `封面淡出第 ${frame.index} 帧（全画幅 RGBA，t=${frame.timeSec}s，p=${frame.progress}，位移 ${frame.driftPx}px 已烘焙）`,
      });
    });
  }

  const coverStaticInput = coverFadeInputStart + (fadeFrames.length > 0 ? 1 : 0);
  const firstFadeTimeSec = fadeFrames.length > 0 ? fadeFrames[0].timeSec : manifest.cover.fade.fadeStartSec;
  args.push('-loop', '1', '-framerate', String(FPS), '-t', firstFadeTimeSec.toFixed(6), '-i', assetPath(manifest.cover.layerPng));
  uploads.push({ kind: 'cover-static', label: 'cover-static', source: manifest.cover.layerPng, bytes: manifest.cover.layerBytes, frames: 1, uploads: 1, note: `封面静态层（0 → ${firstFadeTimeSec}s）` });

  const introInput = coverStaticInput + 1;
  args.push('-loop', '1', '-framerate', String(FPS), '-t', manifest.output.introSec.toFixed(6), '-i', manifest.cover.jpgPath);
  uploads.push({ kind: 'intro', label: 'intro-jpg', source: manifest.cover.jpgPath, bytes: 0, frames: 1, uploads: 1, note: '片头静帧（色度 4:2:0 JPEG → hwupload）' });

  manifest.clips.forEach((clip, index) => {
    const sourceSpan = clip.sourceEndSec - clip.sourceStartSec;
    const timeScale = clip.timelineSec / sourceSpan;
    const geometry = displayGeometry(clip);
    if (!geometry.coversExactly) {
      throw new Error(`片段 ${clip.key} 旋转后 cover 尺寸为 ${geometry.scaledDisplayWidth}x${geometry.scaledDisplayHeight}，本原型只支持正好 1080x1920`);
    }
    const chain = [];
    chain.push(`trim=duration=${sourceSpan.toFixed(6)}`, 'setpts=PTS-STARTPTS');
    if (Math.abs(timeScale - 1) > 1e-7) chain.push(`setpts=PTS*${timeScale.toFixed(8)}`);
    chain.push(`fps=${FPS}`);
    // 非硬解段落：CPU 解出来是普通帧，先转 4:2:0 再上载（1080p/1440p 段 CPU 解码很便宜）
    if (!decodeFlags.get(clip)) chain.push('format=yuv420p', 'hwupload_cuda=0');
    if (geometry.rotated && !options.skipRotationReadback) {
      chain.push(`scale_cuda=w=${geometry.storedWidth}:h=${geometry.storedHeight}:format=yuv420p`);
      chain.push('hwdownload', 'format=yuv420p', `transpose=${geometry.transpose}`, 'hwupload_cuda=0');
      readbacks.push({
        clipIndex: index, key: clip.key, where: 'rotation', reason: `原片 ${clip.width}x${clip.height} 带 ${clip.rotation}° 旋转元数据，本构建无 transpose_cuda`,
        frames: clip.frames, pixelsPerFrame: geometry.storedWidth * geometry.storedHeight,
        bytesPerFrame: Math.round(geometry.storedWidth * geometry.storedHeight * 1.5),
      });
    } else {
      chain.push(`scale_cuda=w=${geometry.storedWidth}:h=${geometry.storedHeight}:format=yuv420p`);
    }
    if (clip.lut) {
      // lut3d 的输出会被协商成 rgb0（与生产 CPU 链一致：后面再由 format=yuv420p 拉回 4:2:0）。
      // hwupload 只能传 yuv420p/yuva420p 之类，所以这里显式 format 再上传。
      chain.push('hwdownload', 'format=yuv420p', `lut3d='${escapeFilterPath(manifest.lut.path)}':interp=trilinear`,
        'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
        'format=yuv420p', 'hwupload_cuda=0');
      readbacks.push({
        clipIndex: index, key: clip.key, where: 'lut3d', reason: '本构建无 GPU 版 lut3d，必须 hwdownload→lut3d→hwupload',
        frames: clip.frames, pixelsPerFrame: WIDTH * HEIGHT, bytesPerFrame: Math.round(WIDTH * HEIGHT * 1.5),
      });
    }
    // 每次回传后重新上传的帧，其 hw_frames_ctx 与 NVDEC 帧不同；直接送进 concat 会让
    // 下游 scale_cuda 在 cuTexObjectCreate 处拿到 INVALID_VALUE（实测）。用 passthrough=0
    // 的 scale_cuda 把帧重新分配回 filter_hw_device 的标准上下文。
    if (geometry.rotated || clip.lut) chain.push(`scale_cuda=w=${WIDTH}:h=${HEIGHT}:format=yuv420p:passthrough=0`);
    chain.push('setsar=1', `tpad=stop_mode=clone:stop_duration=${clip.timelineSec.toFixed(6)}`,
      `trim=end_frame=${clip.frames}`, 'setpts=PTS-STARTPTS');
    filters.push(`[${index}:v]${chain.join(',')}[clip${index}]`);
  });

  filters.push(`${manifest.clips.map((_, index) => `[clip${index}]`).join('')}concat=n=${manifest.clips.length}:v=1:a=0[vconcat]`);
  filters.push(`[vconcat]trim=duration=${manifest.output.bodySec.toFixed(6)},setpts=PTS-STARTPTS[vbody]`);
  // 片头静帧本来就是 1080x1920，只需转 4:2:0 后上传；给 cuda 帧再加 scale_cuda
  // 会触发 cuTexObjectCreate(INVALID_VALUE)（实测），所以这里不做冗余缩放。
  filters.push(`[${introInput}:v]trim=duration=${manifest.output.introSec.toFixed(6)},setpts=PTS-STARTPTS,fps=${FPS},`
    + 'format=yuv420p,hwupload_cuda=0[intro]');
  filters.push('[intro][vbody]concat=n=2:v=1:a=0[vbase]');
  // ffmpeg 6.1 + h264_nvenc 的已知坑：concat 之后帧的 hw_frames_ctx 会被判为不可注册
  // （resource register failed 23）。用一个 passthrough=0 的 scale_cuda 把帧重新分配到
  // filter_hw_device 的上下文即可。见报告「失败尝试」。
  filters.push(`[vbase]scale_cuda=w=${WIDTH}:h=${HEIGHT}:format=yuv420p:passthrough=0[vnorm]`);

  let current = 'vnorm';
  manifest.subtitles.forEach((subtitle, index) => {
    const inputIndex = subtitleInputStart + index;
    const next = `vsub${index}`;
    filters.push(`[${inputIndex}:v]format=rgba,hwupload_cuda=0,setpts=PTS+${subtitle.startSec.toFixed(6)}/TB[sub${index}]`);
    filters.push(`[${current}][sub${index}]overlay_cuda=x=${Math.round(subtitle.x)}:y=${Math.round(subtitle.y)}:eof_action=pass:repeatlast=0[${next}]`);
    current = next;
  });

  manifest.bakedCues.forEach((cue, index) => {
    const inputIndex = cueInputStart + index;
    const next = `vcue${index}`;
    filters.push(`[${inputIndex}:v]format=rgba,hwupload_cuda=0,setpts=PTS+${cue.startSec.toFixed(6)}/TB[cue${index}]`);
    const centerX = cue.x + cue.width / 2;
    const centerY = cue.y + cue.height / 2;
    const canvasWidth = Math.ceil(cue.width * 3 / 2) * 2;
    const canvasHeight = Math.ceil(cue.height * 3 / 2) * 2;
    filters.push(`[${current}][cue${index}]overlay_cuda=x=${Math.round(centerX - canvasWidth / 2)}:y=${Math.round(centerY - canvasHeight / 2)}:eof_action=pass:repeatlast=0[${next}]`);
    current = next;
  });

  filters.push(`[${coverStaticInput}:v]format=rgba,hwupload_cuda=0,setpts=PTS-STARTPTS[coverStatic]`);
  filters.push(`[${current}][coverStatic]overlay_cuda=x=0:y=0:eof_action=pass:repeatlast=0[vcover]`);
  current = 'vcover';
  // 封面淡出：一条序列输入，PTS 对齐到第一帧真实时刻（0.64s），播完 4 帧后 pass-through
  if (fadeFrames.length > 0) {
    filters.push(`[${coverFadeInputStart}:v]format=rgba,hwupload_cuda=0,setpts=PTS+${fadeFrames[0].timeSec.toFixed(6)}/TB[fadeSeq]`);
    filters.push(`[${current}][fadeSeq]overlay_cuda=x=0:y=0:eof_action=pass:repeatlast=0[vfade]`);
    current = 'vfade';
  }

  filters.push(`[${current}]null[vout]`);
  filters.push(...buildAudioFilters(manifest));

  return {
    args, filters, readbacks, uploads, videoLabel: 'vout', audioLabel: 'aout', pipeline: 'gpu', encoder: 'h264_nvenc',
    sentinel: options.sentinel === true,
  };
}

/** 生产包装叠加图（0.18s 封面淡出 + 0.3s 便签动效），逐字复用生产函数。 */
function buildPackagingFilters(manifest, input) {
  return overlayFilterBuild({
    baseLabel: input.baseLabel,
    coverInput: input.coverInput,
    cueInputStart: input.cueInputStart,
    coverSec: manifest.output.introSec,
    fps: FPS,
    cues: manifest.packaging.cues.map((cue) => ({
      id: cue.id, pngPath: assetPath(cue.pngPath), x: cue.x, y: cue.y, width: cue.width, height: cue.height,
      startSec: cue.startSec, fadeStartSec: cue.fadeStartSec, fadeEndSec: cue.fadeEndSec,
    })),
    labelPrefix: 'packaging_',
  });
}

/** 延迟绑定生产模块（保持本文件可被 lint / 单测静态加载）。 */
let productionOverlayFilter = null;
export async function loadProductionOverlayFilter() {
  if (!productionOverlayFilter) {
    productionOverlayFilter = await import(new URL('../../../lib/media-core/packaging-overlay-filter.ts', import.meta.url).href);
  }
  return productionOverlayFilter;
}
export function setProductionOverlayFilter(module) {
  productionOverlayFilter = module;
}
function overlayFilterBuild(input) {
  if (!productionOverlayFilter) throw new Error('生产包装滤镜模块尚未加载：先 await loadProductionOverlayFilter()');
  return productionOverlayFilter.buildPackagingOverlayFilters(input);
}

/** 音频链（两条管线共用）：原声 atrim → 变速 → 对齐 → amix → 固定增益 → 片头静音 → AAC。 */
function buildAudioFilters(manifest) {
  const filters = [];
  const body = manifest.output.bodySec.toFixed(6);
  manifest.clips.forEach((clip) => {
    const sourceSpan = (clip.sourceEndSec - clip.sourceStartSec).toFixed(6);
    const delayMs = Math.round(clip.timelineStartSec * 1000);
    const tempo = Math.abs(clip.rate - 1) > 1e-6 ? `atempo=${clip.rate},` : '';
    filters.push(`[${clip.index}:a]asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,aresample=48000,`
      + `atrim=duration=${sourceSpan},asetpts=PTS-STARTPTS,${tempo}adelay=${delayMs}S:all=1,apad,atrim=duration=${body}[a${clip.index}]`);
  });
  filters.push(`${manifest.clips.map((clip) => `[a${clip.index}]`).join('')}`
    + `amix=inputs=${manifest.clips.length}:normalize=0:duration=longest:dropout_transition=0,`
    + `atrim=duration=${body},asetpts=N/SR/TB[amix]`);
  // 片头静音：照 batch-renderer.ts:1377-1382 的公式路径顺序（先按样本数 adelay，
  // 再 asetpts=N/SR/TB 给静音补时间戳，最后 apad+atrim）。实测 `adelay=800|800,apad,atrim,
  // asetpts=PTS-STARTPTS` 那种顺序会把 0.8s 片头静音当成 NOPTS 丢掉，音轨只剩 29.2s。
  const introSamples = Math.round(manifest.output.introSec * 48_000);
  filters.push(`[amix]volume=${manifest.audio.gainDb.toFixed(1)}dB,adelay=${introSamples}S:all=1,`
    + `asetpts=N/SR/TB,apad,atrim=duration=${manifest.output.totalSec.toFixed(6)}[aout]`);
  return filters;
}

export function escapeFilterPath(absolutePath) {
  return absolutePath.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}
