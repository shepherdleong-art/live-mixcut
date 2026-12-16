import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';

export const CONTROL_RECIPES = Object.freeze([
  Object.freeze({
    group: 'control', id: 'C1_h264-high-4k50-rot90', label: 'Control: hardware-decodable H.264 High 4K50 rotated +90°',
    sourceSize: '3840x2160', rate: 50, profile: 'high', pixelFormat: 'yuv420p',
    audio: true, rotation: 90, durationSec: 1.2,
  }),
  Object.freeze({
    group: 'control', id: 'C2_h264-high-1080p-rot270', label: 'Control: hardware-decodable H.264 High 1080p rotated +270°',
    sourceSize: '1920x1080', rate: 50, profile: 'high', pixelFormat: 'yuv420p',
    audio: true, rotation: 270, durationSec: 1.2,
  }),
  Object.freeze({
    group: 'control', id: 'C3_small-direct-1280x720', label: 'Control: directly playable H.264 1280×720',
    sourceSize: '1280x720', rate: 25, profile: 'high', pixelFormat: 'yuv420p',
    audio: true, durationSec: 0.6,
  }),
]);

export function fixtureCommand(recipe, outputPath, overrides = {}) {
  const size = overrides.sourceSize ?? recipe.sourceSize;
  const rate = overrides.rate ?? recipe.rate;
  const durationSec = overrides.durationSec ?? recipe.durationSec;
  const pixelFormat = overrides.pixelFormat ?? recipe.pixelFormat;
  const profile = overrides.profile ?? recipe.profile;
  const rotation = overrides.rotation ?? recipe.rotation;
  const audio = overrides.audio ?? recipe.audio;
  const filter = [
    "drawbox=x=0:y=0:w='iw/5':h='ih/5':color=0xff3020:t=fill",
    "drawbox=x='iw-140':y='ih-140':w='140':h='140':color=0x20ff20:t=fill",
  ].join(',');
  const input = `testsrc2=size=${size}:rate=${rate}:duration=${durationSec},${filter}`;
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (rotation) args.push('-display_rotation', String(rotation), '-noautorotate');
  args.push('-f', 'lavfi', '-i', input);
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=1000:sample_rate=48000:duration=${durationSec}`);
  args.push('-map', '0:v:0', ...(audio ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '128k'] : ['-an']),
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', profile,
    '-pix_fmt', pixelFormat, '-g', String(rate), '-keyint_min', String(rate),
    '-movflags', '+faststart', outputPath);
  return args;
}

export function generateFixture(recipe, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const result = spawnSync(ffmpeg, fixtureCommand(recipe, outputPath), {
    encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `fixture generation failed for ${recipe.id}: ${result.stderr || result.error}`);
  return outputPath;
}

export function deriveAudioFree(sourcePath, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourcePath,
    '-map', '0:v:0', '-c:v', 'copy', '-an', '-movflags', '+faststart', outputPath],
  { encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(result.status, 0, `audio-free derivative failed: ${result.stderr || result.error}`);
  return outputPath;
}

export function deriveRotated(sourcePath, outputPath, rotation) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y',
    '-display_rotation', String(rotation), '-noautorotate', '-i', sourcePath,
    '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', outputPath],
  { encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(result.status, 0, `rotated derivative failed: ${result.stderr || result.error}`);
  return outputPath;
}
