/**
 * ffmpeg / ffprobe 最小封装。
 *
 * 只做实验需要的事：探针、抽 16k 单声道 wav、抽单帧 PNG、按低分辨率灰度抽帧序列。
 * 全部使用仓库已有的 `ffmpeg-static` / `ffprobe-static`，不新增依赖。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { FFPROBE, FFMPEG } from './paths.mjs';

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{encoding?: 'utf8' | 'buffer', timeoutMs?: number}} [options]
 */
function run(command, args, options = {}) {
  const encoding = options.encoding ?? 'utf8';
  const result = spawnSync(command, args, {
    encoding: encoding === 'buffer' ? 'buffer' : 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    timeout: options.timeoutMs ?? 600_000,
  });
  if (result.error) throw new Error(`${command} 无法启动：${result.error.message}`);
  return result;
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{encoding?: 'utf8' | 'buffer', timeoutMs?: number, what?: string}} [options]
 */
function runChecked(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const stderr = typeof result.stderr === 'string' ? result.stderr : Buffer.from(result.stderr ?? '').toString('utf8');
    throw new Error(`${options.what ?? 'ffmpeg'} 失败（退出码 ${result.status}）：${stderr.trim().split('\n').slice(-6).join(' | ')}`);
  }
  return result;
}

/**
 * @typedef {{
 *   durationUs: number,
 *   durationSec: number,
 *   containerDurationUs: number | null,
 *   videoDurationUs: number | null,
 *   audioDurationUs: number | null,
 *   width: number,
 *   height: number,
 *   fps: number,
 *   fpsRaw: string,
 *   videoCodec: string,
 *   pixFmt: string,
 *   bitrate: number,
 *   sizeBytes: number,
 *   hasAudio: boolean,
 *   audio: Array<{ index: number, codec: string, channels: number, sampleRate: number, durationUs: number | null }>,
 *   rotation: number | null,
 *   probeError: string | null,
 * }} VideoProbe
 */

/** 把 "30000/1001" 这类分数字符串转成数字。 */
function parseRate(value) {
  if (typeof value !== 'string' || !value.trim()) return Number.NaN;
  const [num, den] = value.split('/').map(Number);
  if (Number.isFinite(den) && den !== 0) return num / den;
  return Number(value);
}

/**
 * 真实媒体探针。任何字段都不猜：缺失就记 null / 0，并保留 probeError。
 * @param {string} file
 * @returns {VideoProbe}
 */
export function probeVideo(file) {
  const base = /** @type {VideoProbe} */ ({
    durationUs: 0, durationSec: 0, containerDurationUs: null, videoDurationUs: null, audioDurationUs: null,
    width: 0, height: 0, fps: Number.NaN, fpsRaw: '',
    videoCodec: '', pixFmt: '', bitrate: 0, sizeBytes: 0, hasAudio: false, audio: [],
    rotation: null, probeError: null,
  });
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    return { ...base, probeError: `文件不可读：${error instanceof Error ? error.message : String(error)}` };
  }
  base.sizeBytes = stat.size;
  const result = run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (result.status !== 0) {
    return { ...base, probeError: `ffprobe 失败（退出码 ${result.status}）：${(result.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    return { ...base, probeError: `ffprobe 输出不是合法 JSON：${error instanceof Error ? error.message : String(error)}` };
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find(stream => stream.codec_type === 'video');
  const formatDuration = Number(parsed.format?.duration);
  const videoDuration = Number(video?.duration);
  const audioDurations = streams.filter(stream => stream.codec_type === 'audio')
    .map(stream => Number(stream.duration)).filter(value => Number.isFinite(value) && value > 0);
  // 素材时长以容器时长为准（工单表列时长就是它）；视频流、音频流各自单独记录，
  // 因为 iPhone 摄制常见视频流比容器短 0.3–0.5 秒。ADR-0009 的「真实视频流结束」用 videoDurationUs。
  const candidates = [formatDuration, videoDuration, ...audioDurations].filter(value => Number.isFinite(value) && value > 0);
  const durationSec = candidates.length ? Math.max(...candidates) : 0;
  base.containerDurationUs = Number.isFinite(formatDuration) && formatDuration > 0 ? Math.round(formatDuration * 1_000_000) : null;
  base.videoDurationUs = Number.isFinite(videoDuration) && videoDuration > 0 ? Math.round(videoDuration * 1_000_000) : null;
  base.audioDurationUs = audioDurations.length ? Math.round(Math.max(...audioDurations) * 1_000_000) : null;
  base.durationSec = durationSec;
  base.durationUs = Math.round(durationSec * 1_000_000);
  base.width = Number(video?.width) || 0;
  base.height = Number(video?.height) || 0;
  base.fpsRaw = String(video?.avg_frame_rate ?? video?.r_frame_rate ?? '');
  base.fps = parseRate(base.fpsRaw);
  base.videoCodec = String(video?.codec_name ?? '');
  base.pixFmt = String(video?.pix_fmt ?? '');
  base.bitrate = Number(parsed.format?.bit_rate) || 0;
  const rotation = Number(video?.side_data_list?.find?.(item => item?.rotation != null)?.rotation ?? video?.tags?.rotate);
  base.rotation = Number.isFinite(rotation) ? rotation : null;
  base.audio = streams.filter(stream => stream.codec_type === 'audio').map((stream, index) => ({
    index: Number(stream.index ?? index),
    codec: String(stream.codec_name ?? ''),
    channels: Number(stream.channels) || 0,
    sampleRate: Number(stream.sample_rate) || 0,
    durationUs: Number.isFinite(Number(stream.duration)) ? Math.round(Number(stream.duration) * 1_000_000) : null,
  }));
  base.hasAudio = base.audio.length > 0;
  return base;
}

/** 内容指纹：体积 + 首 8 MiB 的 sha256。只读原片前 8 MiB，不拷整片。 */
export function contentFingerprint(file, headBytes = 8 * 1024 * 1024) {
  const stat = fs.statSync(file);
  const length = Math.min(headBytes, stat.size);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const hash = createHash('sha256').update(buffer).update(String(stat.size)).digest('hex');
  return { algorithm: `sha256(head ${Math.round(headBytes / 1024 / 1024)}MiB + size)`, sizeBytes: stat.size, digest: hash };
}

/** 抽 16 kHz 单声道 wav（火山 ASR 与离线模型共用同一份输入）。 */
export function extractAsrWav(file, outPath) {
  runChecked(FFMPEG, ['-v', 'error', '-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000',
    outPath], { what: '抽 16k 单声道 wav' });
  return outPath;
}

/** 抽单帧 PNG（坏例索引用）。 */
export function extractFrame(file, outPath, timeUs) {
  const seconds = Math.max(0, timeUs / 1_000_000).toFixed(3);
  runChecked(FFMPEG, ['-v', 'error', '-y', '-ss', seconds, '-i', file, '-frames:v', '1',
    '-vf', 'scale=480:-1:flags=lanczos', '-q:v', '4', outPath], { what: '抽帧' });
  return outPath;
}

/**
 * 按固定帧率抽灰度低分辨率帧序列。
 * 64×64、10 fps 足够做稳态/清晰度/遮挡统计，同时把 4K 解码成本压到最低。
 * @param {string} file
 * @param {{fps?: number, size?: number}} [options]
 * @returns {{ data: Buffer, frameCount: number, frameBytes: number, width: number, height: number, fps: number, filter: string }}
 */
export function decodeGrayFrames(file, options = {}) {
  const fps = options.fps ?? 10;
  const size = options.size ?? 64;
  const filter = `fps=${fps},scale=${size}:${size}:flags=area,format=gray`;
  const result = runChecked(FFMPEG, ['-v', 'error', '-i', file, '-an', '-sn', '-vf', filter,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', what: '抽灰度帧序列' });
  const data = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '');
  const frameBytes = size * size;
  return {
    data, frameCount: Math.floor(data.length / frameBytes), frameBytes,
    width: size, height: size, fps, filter,
  };
}

/** 一次 ffmpeg 调用同时算 scene score，用于交叉验证画面变化量（可选证据）。 */
export function sceneScores(file) {
  const result = run(FFMPEG, ['-v', 'error', '-i', file, '-an', '-sn', '-vf', 'scdet=threshold=0', '-f', 'null', '-']);
  if (result.status !== 0) return null;
  const scores = [];
  for (const line of String(result.stderr ?? '').split('\n')) {
    const match = /lavfi\.scd\.time:\s*([\d.]+)\s+lavfi\.scd\.score:\s*([\d.]+)/.exec(line);
    if (match) scores.push({ timeSec: Number(match[1]), score: Number(match[2]) });
  }
  return scores;
}
