import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';

export const GROUP_ORDER = ['A', 'B', 'C'];
export const ROUND_ORDERS = [
  ['A', 'B', 'C'],
  ['B', 'C', 'A'],
  ['C', 'A', 'B'],
];
export const FFMPEG = ffmpeg;

export function sha256(bufferOrPath) {
  if (Buffer.isBuffer(bufferOrPath)) return createHashHex(bufferOrPath);
  const result = spawnSync(process.execPath, ['-e', `
    const fs=require('fs'),c=require('crypto');const h=c.createHash('sha256');
    const s=fs.createReadStream(process.argv[1]);s.on('data',d=>h.update(d));s.on('end',()=>process.stdout.write(h.digest('hex')));
  `, bufferOrPath], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function createHashHex(buffer) {
  // crypto is only called from worker/test/CLI code; synchronous hash of small buffers.
  return process.getBuiltinModule('node:crypto').createHash('sha256').update(buffer).digest('hex');
}

export function roundRectEven(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** B / A fit target used by the shipped batch preview proxy. */
export function scaledSize(media) {
  const width = media.width;
  const height = media.height;
  const landscape = width > height;
  const maxWidth = landscape ? 1280 : 720;
  const maxHeight = landscape ? 720 : 1280;
  const factor = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: roundRectEven(width * factor), height: roundRectEven(height * factor) };
}

export function cpuScaleFilter() {
  return [
    "scale=w='if(gt(iw,ih),min(iw,1280),min(iw,720))'",
    "h='if(gt(iw,ih),min(ih,720),min(ih,1280))'",
    'force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p',
  ].join(':');
}

/**
 * C converts to NV12 on CPU before upload to minimize transfer size.
 * Rotated input downloads only the already-shrunk frame and rotates on CPU.
 */
export function cFilter(media) {
  const angle = ((media.rotation ?? 0) % 360 + 360) % 360;
  const swap = angle === 90 || angle === 270;
  const out = scaledSize(media);
  const scaleWidth = swap ? out.height : out.width;
  const scaleHeight = swap ? out.width : out.height;
  const base = `format=nv12,hwupload_cuda,scale_cuda=${scaleWidth}:${scaleHeight}:format=nv12`;
  if (angle === 0) return { filter: base, rotate: false, output: out };
  const rotation = angle === 90 ? 'transpose=cclock' : angle === 270 ? 'transpose=clock' : 'hflip,vflip';
  return { filter: `${base},hwdownload,format=nv12,${rotation},format=yuv420p`, rotate: true, output: out };
}

export const NVENC_ARGS = [
  '-c:v', 'h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-rc', 'vbr', '-cq', '36', '-b:v', '0', '-forced-idr', '1',
];
export const NVENC_TIMING = ['-enc_time_base:v', 'demux', '-fps_mode', 'passthrough'];
export const X264_ARGS = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'];

export function encoderArgs(mode) {
  return mode === 'A' ? X264_ARGS : NVENC_ARGS;
}

export function filterFor(mode, media) {
  if (mode === 'C') return cFilter(media).filter;
  return cpuScaleFilter();
}

export function ffmpegArgs(mode, sourcePath, temporaryPath, media) {

  const c = mode === 'C' ? cFilter(media) : null;
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'verbose', '-benchmark', '-y',
    ...(mode === 'C' && media.rotation ? ['-display_rotation', '0', '-noautorotate'] : []),
    '-i', sourcePath, '-map', '0:v:0', '-map', '0:a?',
    '-vf', filterFor(mode, media),
    ...encoderArgs(mode),
    '-force_key_frames', 'expr:gte(t,n_forced*0.5)',
    ...(mode === 'A' ? [] : NVENC_TIMING),
    ...(mode === 'C' && c?.rotate ? ['-pix_fmt', 'yuv420p'] : []),
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4', temporaryPath,
  ];
}

export function probeVideo(filePath) {
  const result = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-i', filePath], {
    encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  });
  const stderr = result.stderr || '';
  const duration = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const video = stderr.split(/\r?\n/).find(line => /Stream .*Video:/.test(line)) || '';
  const audio = stderr.split(/\r?\n/).find(line => /Stream .*Audio:/.test(line)) || '';
  const size = video.match(/(\d{2,6})x(\d{2,6})/);
  const fps = video.match(/(\d+(?:\.\d+)?)\s*fps/);
  const matrix = stderr.includes('displaymatrix') ? stderr.match(/rotation of\s+(-?[\d.]+)/)?.[1] : null;
  const durationSec = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null;
  const codedWidth = size ? Number(size[1]) : null;
  const codedHeight = size ? Number(size[2]) : null;
  const rotation = matrix === null || matrix === undefined ? 0 : Number(matrix);
  const swap = Math.abs(rotation) % 180 === 90;
  return {
    exitCode: result.status, hasVideo: Boolean(video), hasAudio: Boolean(audio),
    videoCodec: video.match(/Video:\s*([^,\s]+)/)?.[1] ?? null,
    pixelFormat: video.match(/Video:[^\n]*?,\s*([a-z0-9_]+)(?:\([^)]*\))?,\s*\d{2,6}x\d{2,6}/i)?.[1] ?? null,
    width: swap ? codedHeight : codedWidth, height: swap ? codedWidth : codedHeight,
    codedWidth, codedHeight,
    fps: fps ? Number(fps[1]) : null, durationSec,
    audioCodec: audio.match(/Audio:\s*([^,\s]+)/)?.[1] ?? null,
    audioSampleRate: audio.match(/\b(\d+)\s*Hz\b/i)?.[1] ? Number(audio.match(/\b(\d+)\s*Hz\b/i)[1]) : null,
    audioChannels: audio.match(/,\s*(mono|stereo|5\.1|[\d.]+(?:\s*channels)?)(?:,|$)/i)?.[1] ?? null,
    rotation,
    videoLine: video.trim(), audioLine: audio.trim(),
  };
}

export function keyframeCount(filePath) {
  const result = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'info', '-i', filePath, '-map', '0:v:0',
    '-vf', 'showinfo', '-f', 'null', '-'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
  const times = [...(result.stderr || '').matchAll(/pts_time:([\d.]+)[^\r\n]*iskey:1/g)].map(match => Number(match[1]));
  return [...new Set(times)];
}

export function hasMoovBeforeMdat(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.statSync(filePath);
    let offset = 0;
    const order = [];
    while (offset + 8 <= stat.size) {
      const header = Buffer.alloc(16);
      const read = fs.readSync(fd, header, 0, 16, offset);
      if (read < 8) break;
      let size = header.readUInt32BE(0);
      const type = header.subarray(4, 8).toString('latin1');
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      if (size < 8) break;
      if (['moov', 'mdat'].includes(type)) order.push(type);
      offset += size;
    }
    return order.indexOf('moov') !== -1 && order.indexOf('moov') < order.indexOf('mdat');
  } finally { fs.closeSync(fd); }
}

export function cpuInfo() {
  const out = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$c=Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed; $c | ConvertTo-Json -Compress"],
  { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  try { return JSON.parse(out.stdout.trim()); } catch { return { Name: os.cpus()[0]?.model ?? 'unknown', NumberOfLogicalProcessors: os.cpus().length }; }
}

export function gpuInfo() {
  const result = spawnSync('nvidia-smi', ['--query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu,utilization.memory',
    '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  if (result.status !== 0) return { available: false, detail: (result.stderr || String(result.error)).trim() };
  const [name, driverVersion, memoryTotalMiB, memoryUsedMiB, utilizationGpu, utilizationMemory] = result.stdout.trim().split(',').map(v => v.trim());
  return { available: true, name, driverVersion, memoryTotalMiB: Number(memoryTotalMiB), memoryUsedMiB: Number(memoryUsedMiB),
    utilizationGpu: Number(utilizationGpu), utilizationMemory: Number(utilizationMemory) };
}

export function diskInfo(directory) {
  const drive = path.parse(directory).root.slice(0, 1);
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$v=Get-Volume -DriveLetter '${drive}' | Select-Object DriveLetter,FileSystem,Size,SizeRemaining; $d=Get-PhysicalDisk | Select-Object FriendlyName,MediaType,BusType,Size; @{volume=$v;disks=$d} | ConvertTo-Json -Depth 4 -Compress`],
  { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  try { return JSON.parse(result.stdout.trim()); } catch { return { error: (result.stderr || result.stdout || '').trim() }; }
}

export function bundledFfmpegDetails() {
  const run = args => spawnSync(FFMPEG, args, { encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
  const version = run(['-hide_banner', '-version']);
  const filters = run(['-hide_banner', '-filters']);
  const encoders = run(['-hide_banner', '-encoders']);
  const lines = (version.stdout || '').split(/\r?\n/);
  return {
    path: FFMPEG, sha256: sha256(FFMPEG), version: lines[0] ?? '', build: lines[1] ?? '',
    configuration: lines.find(line => line.startsWith('configuration:')) ?? '',
    filters: ['scale_cuda', 'hwupload_cuda', 'yadif_cuda', 'rotate', 'transpose'].map(name => ({
      name, available: new RegExp(`\\s${name}\\s`).test(filters.stdout || ''),
    })),
    encoders: ['h264_nvenc', 'libx264'].map(name => ({ name, available: new RegExp(`\\s${name}\\s`).test(encoders.stdout || '') })),
  };
}

export function validateOutput(source, media, mode, proxyPath) {
  if (!fs.existsSync(proxyPath)) return { valid: false, failures: ['proxy missing'] };
  const p = probeVideo(proxyPath);
  const expected = scaledSize(media);
  const failures = [];
  if (p.videoCodec !== 'h264') failures.push(`codec=${p.videoCodec}`);
  if (p.pixelFormat !== 'yuv420p') failures.push(`pixelFormat=${p.pixelFormat}`);
  if (p.width !== expected.width || p.height !== expected.height) failures.push(`size=${p.width}x${p.height}, expected ${expected.width}x${expected.height}`);
  if (Math.abs(p.rotation) > 0.01) failures.push(`rotation=${p.rotation}, expected 0`);
  if (p.hasAudio !== media.hasAudio) failures.push(`audioPresence=${p.hasAudio}, expected ${media.hasAudio}`);
  if (p.hasAudio && p.audioCodec !== 'aac') failures.push(`audioCodec=${p.audioCodec}`);
  if (p.fps && media.fps && Math.abs(p.fps - media.fps) > 0.15) failures.push(`fps=${p.fps}, expected ${media.fps}`);
  if (media.durationSec && p.durationSec && Math.abs(p.durationSec - media.durationSec) > 0.35) failures.push(`duration=${p.durationSec}, expected ${media.durationSec}`);
  const keyframes = keyframeCount(proxyPath);
  if (!keyframes.length) failures.push("no keyframes");
  const faststart = hasMoovBeforeMdat(proxyPath);
  if (!faststart) failures.push('moov not before mdat');
  return {
    valid: failures.length === 0, failures, width: p.width, height: p.height, videoCodec: p.videoCodec,
    pixelFormat: p.pixelFormat, audioCodec: p.audioCodec, audioChannels: p.audioChannels, hasAudio: p.hasAudio,
    rotation: p.rotation, durationSec: p.durationSec, fps: p.fps, bytes: fs.statSync(proxyPath).size,
    keyframes, faststart, sourceDurationSec: source.durationSec ?? media.durationSec,
    videoLine: p.videoLine, audioLine: p.audioLine,
  };
}

export function localTime() {
  return new Date().toString();
}
