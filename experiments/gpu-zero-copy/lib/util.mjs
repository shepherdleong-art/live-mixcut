/**
 * GPU 零拷贝合成器 PoC 的公共工具：二进制解析、进程执行、探测、指纹、计时。
 *
 * 不改生产代码：本目录只读调用 lib/ 下的导出函数，或按生产语义另拼命令。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 仓库根（worktree 根）。 */
export const REPO_ROOT = path.resolve(EXP_DIR, '..', '..');

const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';

/** 生产默认 = ffmpeg-static（6.1.1）；显式覆盖走 CREATIVE_STUDIO_FFMPEG。 */
export function resolveFfmpegPath() {
  if (process.env.CREATIVE_STUDIO_FFMPEG) return process.env.CREATIVE_STUDIO_FFMPEG;
  return path.join(REPO_ROOT, 'node_modules', 'ffmpeg-static', `ffmpeg${EXE}`);
}

export function resolveFfprobePath() {
  if (process.env.CREATIVE_STUDIO_FFPROBE) return process.env.CREATIVE_STUDIO_FFPROBE;
  const bundled = path.join(REPO_ROOT, 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', `ffprobe${EXE}`);
  return fs.existsSync(bundled) ? bundled : `ffprobe${EXE}`;
}

export function dataRoot() {
  return process.env.LIVE_MIXCUT_DATA_ROOT ?? 'I:\\LiveMixcutData';
}

/** 证据产物根：仓库 outputs/ 约定目录（gitignore，不参与 lint/typecheck）。 */
export function evidenceRoot() {
  return process.env.GPU_ZC_EVIDENCE_ROOT ?? path.join(REPO_ROOT, 'outputs', 'verification', '06-gpu-zero-copy');
}

export async function runProcess(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const timeout = options.timeoutMs ? setTimeout(() => { child.kill('SIGKILL'); }, options.timeoutMs) : null;
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr.push(chunk);
      else stderr[stderr.length - 1] = chunk;
    });
    child.once('error', (error) => { if (!settled) { settled = true; if (timeout) clearTimeout(timeout); reject(error); } });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve({
        code, signal,
        stdout: Buffer.concat(stdout.map((b) => Buffer.from(b))),
        stderrText: Buffer.concat(stderr.map((b) => Buffer.from(b))).toString('utf8'),
      });
    });
    if (options.onStdout) child.stdout.on('data', options.onStdout);
  });
}

/** 运行 ffmpeg；失败抛出带 stderr 尾部的错误。 */
export async function ffmpeg(args, options = {}) {
  const startedAt = process.hrtime.bigint();
  const result = await runProcess(resolveFfmpegPath(), ['-hide_banner', '-nostdin', ...args], options);
  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
  if (result.code !== 0) {
    const error = new Error(`ffmpeg 退出码 ${result.code}: ${result.stderrText.slice(-2000)}`);
    error.stderrText = result.stderrText;
    error.elapsedMs = elapsedMs;
    throw error;
  }
  return { ...result, elapsedMs };
}

/** ffprobe JSON。 */
export async function ffprobeJson(args) {
  const result = await runProcess(resolveFfprobePath(), ['-v', 'error', '-of', 'json', ...args], { timeoutMs: 120_000 });
  if (result.code !== 0) throw new Error(`ffprobe 退出码 ${result.code}: ${result.stderrText.slice(-800)}`);
  return JSON.parse(result.stdout.toString('utf8') || '{}');
}

/** 视频/音频流摘要。 */
export async function probeMedia(filePath) {
  const info = await ffprobeJson(['-show_streams', '-show_format', filePath]);
  const streams = info.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const rotation = video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? null;
  return {
    format: info.format ?? {},
    video: video ? {
      codec: video.codec_name, width: video.width, height: video.height, pixFmt: video.pix_fmt,
      fps: parseFps(video.avg_frame_rate || video.r_frame_rate), declaredFrames: video.nb_frames ? Number(video.nb_frames) : null,
      durationSec: video.duration ? Number(video.duration) : null,
      rotation: rotation === null ? null : Number(rotation),
      color: { primaries: video.color_primaries ?? null, transfer: video.color_transfer ?? null, space: video.color_space ?? null, range: video.color_range ?? null },
    } : null,
    audio: audio ? { codec: audio.codec_name, sampleRate: Number(audio.sample_rate), channels: audio.channels, durationSec: audio.duration ? Number(audio.duration) : null } : null,
  };
}

export async function countFrames(filePath) {
  const info = await ffprobeJson(['-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,r_frame_rate,avg_frame_rate', filePath]);
  const stream = (info.streams ?? [])[0] ?? {};
  return { frames: stream.nb_read_frames ? Number(stream.nb_read_frames) : null, fps: parseFps(stream.avg_frame_rate || stream.r_frame_rate) };
}

export function parseFps(value) {
  if (!value || typeof value !== 'string') return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(`sha256:${hash.digest('hex')}`));
  });
}

export async function statIdentity(filePath) {
  const stat = await fsp.stat(filePath);
  return { size: stat.size, mtimeMs: stat.mtimeMs, dev: stat.dev, ino: stat.ino };
}

export function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function formatMs(ms) {
  return `${Math.round(ms)} ms`;
}

export function cpuFacts() {
  const cpus = os.cpus();
  return { model: cpus[0]?.model ?? 'unknown', logicalCpus: cpus.length, memoryGiB: round(os.totalmem() / 1024 ** 3, 1), platform: `${process.platform} ${process.arch}`, node: process.version };
}
