// Public media adapter with a real MP4 and real FFmpeg. Only FFprobe failure is injected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import ffmpeg from 'ffmpeg-static';
import { probeDurationSec } from '../lib/ffmpeg.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-duration-fallback-'));
const evidence = path.resolve('outputs/verification/pre-review-duration-fallback');
fs.mkdirSync(evidence, { recursive: true });
const file = path.join(root, 'real-video.mp4');
// 仓库在 Windows 上验收：`/bin/sh` 包装脚本无法被 Node 直接 spawn（.cmd/.bat 被
// 18.20+ 拒绝，shebang 文件不是 PE 映像），所以“详细 FFmpeg 包装器”改由
// NODE_OPTIONS 预载的模块实现。生产端仍然 spawn 配置的真实可执行文件路径，
// 真实 FFmpeg 子进程、真实 stderr 与真实退出码都不变，只在调用前追加详细日志参数。
const wrapperHook = path.join(root, 'verbose-ffmpeg-hook.mjs');
const invoked = path.join(root, 'fallback-invoked');
const verboseBytesFile = path.join(root, 'fallback-stderr-bytes');
// 存在但不可执行的 FFprobe 路径：真实的 spawn 失败，不是伪造探测结果。
const unavailableProbe = path.join(root, 'unavailable-ffprobe');
fs.mkdirSync(unavailableProbe);
const saved = { probe: process.env.CREATIVE_STUDIO_FFPROBE, ffmpeg: process.env.CREATIVE_STUDIO_FFMPEG,
  nodeOptions: process.env.NODE_OPTIONS };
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
  fs.writeFileSync(wrapperHook, `import fs from 'node:fs';
import { spawn } from 'node:child_process';
// Node 把生产的 -i 当成自己的交互选项，于是素材路径与剩余参数变成脚本位置参数。
const media = process.argv.slice(1);
if (media.length !== 4 || media[1] !== '-f' || media[2] !== 'null' || media[3] !== '-') {
  throw new Error('unexpected FFmpeg fallback arguments: ' + JSON.stringify(process.argv));
}
fs.appendFileSync(process.env.LIVE_MIXCUT_FALLBACK_MARKER, 'invoked\\n');
const child = spawn(process.env.LIVE_MIXCUT_VERBOSE_FFMPEG, ['-loglevel', 'debug', '-debug_ts', '-i', ...media],
  { stdio: ['ignore', 'ignore', 'pipe'] });
let bytes = 0;
child.stderr.on('data', chunk => { bytes += chunk.length; fs.writeSync(2, chunk); });
const code = await new Promise(resolve => child.on('close', resolve));
fs.writeFileSync(process.env.LIVE_MIXCUT_FALLBACK_BYTES, String(bytes));
process.exit(typeof code === 'number' ? code : 1);
`);
  process.env.CREATIVE_STUDIO_FFPROBE = unavailableProbe;
  process.env.CREATIVE_STUDIO_FFMPEG = process.execPath;
  process.env.NODE_OPTIONS = `--import ${pathToFileURL(wrapperHook).href}`;
  process.env.LIVE_MIXCUT_VERBOSE_FFMPEG = ffmpeg;
  process.env.LIVE_MIXCUT_FALLBACK_MARKER = invoked;
  process.env.LIVE_MIXCUT_FALLBACK_BYTES = verboseBytesFile;
  Object.assign(report, { realDiagnosticBytes: Buffer.byteLength(actual.stderr), durationAbsentFromLast8000: true,
    injectedFailure: 'unusable FFprobe path (spawn fails) with a real verbose FFmpeg fallback', actualFfmpeg: ffmpeg });
  const duration = await probeDurationSec(file);
  assert.equal(duration, 3, 'a successful real decode keeps its header duration despite verbose progress');
  report.fallbackDurationSec = duration;
  assert(fs.existsSync(invoked), 'the real FFmpeg fallback must actually run');
  const calls = fs.readFileSync(invoked, 'utf8');
  assert.equal(calls, 'invoked\n', 'exactly one fallback runs for one probe');
  const fallbackBytes = Number(fs.readFileSync(verboseBytesFile, 'utf8'));
  assert(fallbackBytes > 8000, 'the fallback diagnostics exceed the retained tail, so the header duration is only recoverable incrementally');
  report.fallbackDiagnosticBytes = fallbackBytes;
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(probeDurationSec(file, { signal: aborted.signal }), error => error.name === 'AbortError');
  assert.equal(fs.readFileSync(invoked, 'utf8'), calls, 'abort never starts a new fallback');
  const invalid = path.join(root, 'invalid.mp4'); fs.writeFileSync(invalid, 'not a media file');
  await assert.rejects(probeDurationSec(invalid), /ffprobe failed|media probe|Invalid|invalid/i);
  // 恢复生产默认探测选择，验证正常真实 FFprobe 路径仍然有效。
  if (saved.probe === undefined) delete process.env.CREATIVE_STUDIO_FFPROBE; else process.env.CREATIVE_STUDIO_FFPROBE = saved.probe;
  if (saved.ffmpeg === undefined) delete process.env.CREATIVE_STUDIO_FFMPEG; else process.env.CREATIVE_STUDIO_FFMPEG = saved.ffmpeg;
  if (saved.nodeOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved.nodeOptions;
  assert.equal(await probeDurationSec(file), 3, 'the normal real FFprobe path remains valid');
  report.abortWithoutFallback = true; report.invalidFileRejected = true; report.normalDurationSec = 3;
  console.log('PASS real verbose FFmpeg duration fallback, bounded diagnostics, abort and invalid-file rejection');
} catch (error) {
  report.error = error.stack || String(error); throw error;
} finally {
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  for (const [key, value] of [['CREATIVE_STUDIO_FFPROBE', saved.probe], ['CREATIVE_STUDIO_FFMPEG', saved.ffmpeg],
    ['NODE_OPTIONS', saved.nodeOptions], ['LIVE_MIXCUT_VERBOSE_FFMPEG', undefined],
    ['LIVE_MIXCUT_FALLBACK_MARKER', undefined], ['LIVE_MIXCUT_FALLBACK_BYTES', undefined]]) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
}
