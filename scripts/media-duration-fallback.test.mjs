// Public media adapter with a real MP4 and real FFmpeg. Only FFprobe failure is injected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import { probeDurationSec } from '../lib/ffmpeg.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-duration-fallback-'));
const evidence = path.resolve('outputs/verification/pre-review-duration-fallback');
fs.mkdirSync(evidence, { recursive: true });
const file = path.join(root, 'real-video.mp4');
const wrapper = path.join(root, 'verbose-ffmpeg');
const invoked = path.join(root, 'fallback-invoked');
const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
const saved = { probe: process.env.CREATIVE_STUDIO_FFPROBE, ffmpeg: process.env.CREATIVE_STUDIO_FFMPEG };
const report = {};
try {
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20000 });
  assert.equal(generated.status, 0, generated.stderr);
  const actual = spawnSync(ffmpeg, ['-loglevel', 'debug', '-debug_ts', '-i', file, '-f', 'null', '-'], { encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal(actual.status, 0, actual.stderr);
  assert(actual.stderr.length > 8000, 'real decode emits more diagnostics than the bounded tail');
  assert(actual.stderr.includes('Duration: 00:00:03.00'));
  assert(!actual.stderr.slice(-8000).includes('Duration:'), 'the known duration is genuinely before the retained diagnostic tail');
  fs.writeFileSync(path.join(evidence, 'real-ffmpeg-debug.txt'), actual.stderr);
  fs.writeFileSync(wrapper, `#!/bin/sh\necho invoked >> ${quote(invoked)}\nexec ${quote(ffmpeg)} -loglevel debug -debug_ts "$@"\n`, { mode: 0o755 });
  process.env.CREATIVE_STUDIO_FFPROBE = '/usr/bin/false';
  process.env.CREATIVE_STUDIO_FFMPEG = wrapper;
  Object.assign(report, { realDiagnosticBytes: Buffer.byteLength(actual.stderr), durationAbsentFromLast8000: true, injectedFailure: '/usr/bin/false as unavailable FFprobe', actualFfmpeg: ffmpeg });
  const duration = await probeDurationSec(file);
  assert.equal(duration, 3, 'a successful real decode keeps its header duration despite verbose progress');
  report.fallbackDurationSec = duration;
  const calls = fs.readFileSync(invoked, 'utf8');
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(probeDurationSec(file, { signal: aborted.signal }), error => error.name === 'AbortError');
  assert.equal(fs.readFileSync(invoked, 'utf8'), calls, 'abort never starts a new fallback');
  const invalid = path.join(root, 'invalid.mp4'); fs.writeFileSync(invalid, 'not a media file');
  await assert.rejects(probeDurationSec(invalid), /ffprobe failed|media probe|Invalid|invalid/i);
  process.env.CREATIVE_STUDIO_FFPROBE = ffprobe.path;
  assert.equal(await probeDurationSec(file), 3, 'the normal real FFprobe path remains valid');
  report.abortWithoutFallback = true; report.invalidFileRejected = true; report.normalDurationSec = 3;
  console.log('PASS real verbose FFmpeg duration fallback, bounded diagnostics, abort and invalid-file rejection');
} catch (error) {
  report.error = error.stack || String(error); throw error;
} finally {
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  for (const [key, value] of [['CREATIVE_STUDIO_FFPROBE', saved.probe], ['CREATIVE_STUDIO_FFMPEG', saved.ffmpeg]]) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
}
