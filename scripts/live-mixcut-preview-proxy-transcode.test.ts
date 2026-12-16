import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { RunFfmpegOptions } from '../lib/ffmpeg.ts';
import type { PreviewProxyTranscodeRequest } from '../lib/live-mixcut/preview-proxy/transcode.ts';

register('./typescript-extension-loader.mjs', import.meta.url);

const { createPreviewProxyTranscodeRunner } = await import('../lib/live-mixcut/preview-proxy/transcode.ts');
const { abortRunningFfmpegProcesses, waitForFfmpegIdle, probeVideoMedia, resolveFfmpegPath, runFfmpeg } = await import('../lib/ffmpeg.ts');
const { previewProxyScaleFilter } = await import('../lib/live-mixcut/preview-proxy/store.ts');

async function batchRequest(t: TestContext): Promise<PreviewProxyTranscodeRequest> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-proxy-transcode-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return {
    assetId: 'batch-asset', sourcePath: 'source.mov', temporaryPath: path.join(directory, 'preview.part.mp4'),
    profile: { cpuFilter: 'scale=1280:720,format=yuv420p', cpuCrf: 23, hardware: 'cuda' },
    media: { width: 3840, height: 2160, codedWidth: 3840, codedHeight: 2160, rotation: 0 },
  };
}

function withCpuOverride(t: TestContext, value?: 'cpu'): void {
  const variable = 'CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER';
  const original = process.env[variable];
  if (value) process.env[variable] = value;
  else delete process.env[variable];
  t.after(() => {
    if (original === undefined) delete process.env[variable];
    else process.env[variable] = original;
  });
}

async function useStalledVersionCommand(t: TestContext, temporaryPath: string): Promise<void> {
  const original = process.env.CREATIVE_STUDIO_FFMPEG;
  if (process.platform === 'win32') {
    // cmd.exe waits for input on the still-open stdin pipe.
    process.env.CREATIVE_STUDIO_FFMPEG = process.env.ComSpec;
  } else {
    const executable = path.join(path.dirname(temporaryPath), 'ffmpeg');
    await fs.writeFile(executable, '#!/bin/sh\nread line\n', { mode: 0o755 });
    process.env.CREATIVE_STUDIO_FFMPEG = executable;
  }
  assert.ok(process.env.CREATIVE_STUDIO_FFMPEG);
  t.after(() => {
    if (original === undefined) delete process.env.CREATIVE_STUDIO_FFMPEG;
    else process.env.CREATIVE_STUDIO_FFMPEG = original;
  });
}

test('the default resolver stops a stalled version check within the transcode budget', async (t) => {
  const request = await batchRequest(t);
  await useStalledVersionCommand(t, request.temporaryPath);
  const run = createPreviewProxyTranscodeRunner({
    async run() { assert.fail('budget exhaustion must not launch a probe or encode'); },
    log: () => {},
  });
  const startedAt = performance.now();
  await assert.rejects(run(request, { timeoutMs: 100 }), { name: 'TimeoutError' });
  assert.ok(performance.now() - startedAt < 4_000, 'the version check must use the remaining budget');
  assert.equal(await waitForFfmpegIdle(0), 0, 'the timed-out child must close before returning');
});

test('cancellation and shutdown drain a stalled version check before returning', async (t) => {
  const request = await batchRequest(t);
  await useStalledVersionCommand(t, request.temporaryPath);
  const run = createPreviewProxyTranscodeRunner({
    async run() { assert.fail('cancellation must not launch a probe or encode'); },
    log: () => {},
  });
  const controller = new AbortController();
  const requested = assert.rejects(run(request, { signal: controller.signal, timeoutMs: 20_000 }), { name: 'AbortError' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await waitForFfmpegIdle(0), 1);
  controller.abort();
  await requested;
  assert.equal(await waitForFfmpegIdle(0), 0);

  const shutdown = assert.rejects(run(request, { timeoutMs: 20_000 }), { name: 'AbortError' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(abortRunningFfmpegProcesses(), 1);
  await shutdown;
  assert.equal(await waitForFfmpegIdle(0), 0);
});

test('CPU batch proxies preserve variable frame timing for analysis', async t => {
  withCpuOverride(t, 'cpu');
  const request = await batchRequest(t);
  request.sourcePath = path.join(path.dirname(request.temporaryPath), 'camera.mov');
  request.profile.cpuFilter = previewProxyScaleFilter();
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=4',
    '-vf', "select='lt(n,20)+not(mod(n,4))+gte(n,80)'", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', request.sourcePath]);
  const run = createPreviewProxyTranscodeRunner({ log() {} });
  const result = await run(request, { timeoutMs: 30_000 });
  assert.equal(result.encoder, 'libx264');
  const { analysisClock } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
  const clock = await analysisClock(request.sourcePath, request.temporaryPath);
  assert.equal(clock.evidence.frames, 55);
  assert.equal(clock.evidence.maxDeltaUs, 0);
});

test('the controlled cache profile encodes the first video and all optional audio on CPU', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-proxy-transcode-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const temporaryPath = path.join(directory, 'preview.part.mp4');
  const commands: Array<{ args: string[]; options: RunFfmpegOptions }> = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(args, options) {
      commands.push({ args, options: options ?? {} });
      await fs.writeFile(temporaryPath, 'encoded part');
    },
    log: () => {},
  });
  const result = await run({
    assetId: 'asset-1', sourcePath: 'source.mov', temporaryPath,
    profile: { cpuFilter: 'scale=-2:min(720\\,ih),format=yuv420p', cpuCrf: 19 },
  }, { timeoutMs: 30_000 });
  assert.equal(commands.length, 1);
  const [{ args, options }] = commands;
  assert.equal(options.binaryPath, 'test-ffmpeg');
  assert.deepEqual(args.slice(args.indexOf('-i')), [
    '-i', 'source.mov', '-map', '0:v:0', '-map', '0:a?',
    '-vf', 'scale=-2:min(720\\,ih),format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19',
    '-force_key_frames', 'expr:gte(t,n_forced*0.5)', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4', temporaryPath,
  ]);
  assert.equal(result.encoder, 'libx264');
  assert.equal(result.actualDecode, '未确认');
  assert.equal(await fs.readFile(temporaryPath, 'utf8'), 'encoded part');
});

test('a real NVENC test command unlocks and caches CUDA scaling, with explicit rotation only on rotated input', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const launched: Array<{ args: string[]; options: RunFfmpegOptions }> = [];
  let clock = 0;
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg', now: () => clock,
    async run(args, options) {
      launched.push({ args, options: options ?? {} });
      clock += 1_000;
    },
    log: () => {},
  });
  await run(request, { timeoutMs: 20_000 });
  for (const rotation of [90, 180, 270]) {
    const swapped = rotation !== 180;
    await run({ ...request, media: {
      width: swapped ? 2160 : 3840, height: swapped ? 3840 : 2160,
      codedWidth: 3840, codedHeight: 2160, rotation,
    } }, { timeoutMs: 20_000 });
  }
  await run({ ...request, media: { width: 1176, height: 1760, codedWidth: 1176, codedHeight: 1760, rotation: 0 } }, { timeoutMs: 20_000 });
  await run({ ...request, media: { width: 1920, height: 1080 } }, { timeoutMs: 20_000 });
  assert.equal(launched.length, 7);
  const [probe, landscape, counterclockwise, upsideDown, clockwise, portrait, cpuFrames] = launched;
  assert.ok(probe.args.includes('lavfi'));
  assert.ok(probe.args.some(arg => arg.includes('scale_cuda=')));
  assert.ok(probe.args.includes('h264_nvenc'));
  assert.equal(probe.options.timeoutMs, 10_000);
  assert.equal(landscape.options.timeoutMs, 19_000);
  const hardwareArgs = ['-c:v', 'h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-rc', 'vbr', '-cq', '36', '-b:v', '0'];
  const filters = [
    'scale_cuda=1280:720:format=nv12',
    'scale_cuda=1280:720:format=nv12,hwdownload,format=nv12,transpose=cclock,format=yuv420p',
    'scale_cuda=1280:720:format=nv12,hwdownload,format=nv12,hflip,vflip,format=yuv420p',
    'scale_cuda=1280:720:format=nv12,hwdownload,format=nv12,transpose=clock,format=yuv420p',
    'scale_cuda=720:1078:format=nv12',
  ];
  for (const [index, command] of [landscape, counterclockwise, upsideDown, clockwise, portrait].entries()) {
    const args = command.args;
    assert.ok(args.includes('-hwaccel_output_format'));
    assert.equal(args[args.indexOf('-vf') + 1], filters[index]);
    assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + hardwareArgs.length), hardwareArgs);
  }
  assert.ok(!landscape.args.includes('-display_rotation'));
  assert.ok(!portrait.args.includes('-display_rotation'));
  for (const { args } of [counterclockwise, upsideDown, clockwise]) {
    const rotationIndex = args.indexOf('-display_rotation');
    assert.ok(rotationIndex >= 0 && rotationIndex < args.indexOf('-i'));
    assert.equal(args[rotationIndex + 1], '0');
  }
  assert.ok(!cpuFrames.args.includes('-hwaccel'));
  assert.ok(cpuFrames.args.includes(request.profile.cpuFilter));
  assert.ok(cpuFrames.args.includes('h264_nvenc'));
});

test('a mirrored quarter-turn MOV preserves the marked corner in the batch proxy', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const directory = path.dirname(request.temporaryPath);
  request.sourcePath = path.join(directory, 'mirrored.mov');
  request.profile.cpuFilter = previewProxyScaleFilter();
  await runFfmpeg(['-f', 'lavfi', '-display_rotation', '90', '-display_hflip', '-noautorotate', '-i',
    'color=black:size=320x180:rate=25,drawbox=x=0:y=0:w=160:h=90:color=white:t=fill',
    '-frames:v', '3', '-c:v', 'libx264', '-y', request.sourcePath]);
  request.media = await probeVideoMedia(request.sourcePath);
  assert.deepEqual([request.media.width, request.media.height, request.media.rotation], [180, 320, undefined]);

  // FFmpeg's metadata-only fallback reports the same angle for mirrored and ordinary rotation.
  const previousProbe = process.env.CREATIVE_STUDIO_FFPROBE;
  try {
    process.env.CREATIVE_STUDIO_FFPROBE = resolveFfmpegPath();
    const fallback = await probeVideoMedia(request.sourcePath);
    assert.deepEqual([fallback.width, fallback.height, fallback.rotation], [180, 320, undefined]);
  } finally {
    if (previousProbe === undefined) delete process.env.CREATIVE_STUDIO_FFPROBE;
    else process.env.CREATIVE_STUDIO_FFPROBE = previousProbe;
  }

  const result = await createPreviewProxyTranscodeRunner()(request, { timeoutMs: 30_000 });
  assert.equal(result.requestedDecode, 'CPU');
  const proxy = await probeVideoMedia(request.temporaryPath);
  assert.deepEqual([proxy.width, proxy.height, proxy.rotation], [180, 320, 0]);
  for (const video of [request.sourcePath, request.temporaryPath]) {
    const raster = path.join(directory, 'frame.gray');
    await runFfmpeg(['-i', video, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-y', raster]);
    const pixels = await fs.readFile(raster);
    assert.equal(pixels.length, 180 * 320);
    const corners = [[45, 80], [135, 80], [45, 240], [135, 240]];
    assert.deepEqual(corners.map(([x, y]) => pixels[y * 180 + x] > 128), [false, false, false, true]);
  }
});

test('input-specific CUDA failure clears the part, retries CPU decoding within the budget, and keeps the hardware cache', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const stages: string[] = [];
  let clock = 0;
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg', now: () => clock,
    async run(args, options) {
      if (args.includes('lavfi')) {
        stages.push('probe');
        clock += 9_000;
        return;
      }
      assert.equal(options?.timeoutMs, [21_000, 13_000, 30_000][stages.length - 1]);
      if (args.includes('-hwaccel') && stages.length === 1) {
        stages.push('cuda-failed');
        await fs.writeFile(request.temporaryPath, 'incomplete');
        clock += 8_000;
        throw new Error('[hevc @ 01] Failed setup for format cuda: hwaccel initialisation returned error.');
      }
      await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
      assert.ok(args.includes('h264_nvenc'));
      stages.push(args.includes('-hwaccel') ? 'cuda' : 'cpu-decode');
      await fs.writeFile(request.temporaryPath, 'encoded');
      options?.onStderrChunk?.('[graph 0 input from stream 0:0 @ 000] w:3840 h:2160 pix');
      options?.onStderrChunk?.('fmt:' + 'yuv420p' + ' tb:1/60000\n');
    },
    log: () => {},
  });
  const result = await run(request, { timeoutMs: 30_000 });
  assert.equal(result.requestedDecode, 'CUDA');
  assert.equal(result.actualDecode, 'CPU');
  assert.equal(result.encoder, 'h264_nvenc');
  assert.equal(result.attempts, 2);
  assert.match(result.fallbackReasons[0], /Failed setup for format cuda/);
  assert.equal(await fs.readFile(request.temporaryPath, 'utf8'), 'encoded');
  await fs.rm(request.temporaryPath);
  await run(request, { timeoutMs: 30_000 });
  assert.deepEqual(stages, ['probe', 'cuda-failed', 'cpu-decode', 'cuda']);
});

test('an unavailable NVIDIA path cools for one minute and force-CPU ignores cached capabilities', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let binary = 'no-nvidia';
  let clock = 0;
  const launches: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => binary, now: () => clock,
    async run(args, options) {
      assert.equal(options?.binaryPath, binary);
      if (args.includes('lavfi')) {
        launches.push(`${binary}:probe`);
        if (binary === 'no-nvidia') throw new Error('Cannot load libcuda.so.1');
      } else {
        launches.push(`${binary}:${args[args.indexOf('-c:v') + 1]}`);
      }
    },
    log: () => {},
  });
  assert.match((await run(request, { timeoutMs: 20_000 })).fallbackReasons[0], /Cannot load libcuda/);
  binary = 'nvidia';
  assert.equal((await run(request, { timeoutMs: 20_000 })).encoder, 'h264_nvenc');
  clock = 59_999;
  binary = 'no-nvidia';
  await run(request, { timeoutMs: 20_000 });
  clock = 60_000;
  await run(request, { timeoutMs: 20_000 });
  binary = 'nvidia';
  withCpuOverride(t, 'cpu');
  assert.equal((await run(request, { timeoutMs: 20_000 })).encoder, 'libx264');
  process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = 'auto';
  clock = 299_999;
  await run(request, { timeoutMs: 20_000 });
  clock = 300_000;
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(launches, [
    'no-nvidia:probe', 'no-nvidia:libx264', 'nvidia:probe', 'nvidia:h264_nvenc',
    'no-nvidia:libx264', 'no-nvidia:probe', 'no-nvidia:libx264', 'nvidia:libx264',
    'nvidia:h264_nvenc', 'nvidia:probe', 'nvidia:h264_nvenc',
  ]);
});

test('NVENC rejection cools only matching inputs until expiry', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let fail = true;
  let time = 0;
  const launched: string[] = [];
  const run = createPreviewProxyTranscodeRunner({ now: () => time,
    resolvePath: () => 'test-ffmpeg',
    async run(args) {
      if (args.includes('lavfi')) { launched.push('probe'); return; }
      const codec = args[args.indexOf('-c:v') + 1];
      launched.push(codec);
      await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
      if (fail) {
        fail = false;
        await fs.writeFile(request.temporaryPath, 'incomplete');
        throw new Error('[h264_nvenc @ 1] InitializeEncoder failed: invalid param (8): Invalid input width');
      }
    },
    log: () => {},
  });
  const result = await run(request, { timeoutMs: 20_000 });
  assert.equal(result.attempts, 2);
  assert.equal(result.encoder, 'libx264');
  assert.match(result.fallbackReasons[0], /Invalid input width/);
  await run({ ...request, sourcePath: 'same-format.mov' }, { timeoutMs: 20_000 });
  await run({ ...request, media: { ...request.media!, rotation: 180 } }, { timeoutMs: 20_000 });
  time += 61_000;
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(launched, ['probe', 'h264_nvenc', 'libx264', 'libx264', 'h264_nvenc', 'h264_nvenc']);
});

test('an NVENC session failure skips all other NVENC attempts and cools only the current binary', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const launched: string[] = [];
  let clock = 0;
  let binary = 'one';
  let fail = true;
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => binary, now: () => clock,
    async run(args) {
      if (args.includes('lavfi')) { launched.push(`${binary}:probe`); return; }
      const codec = args[args.indexOf('-c:v') + 1];
      launched.push(`${binary}:${codec}`);
      await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
      if (fail) {
        fail = false;
        await fs.writeFile(request.temporaryPath, 'incomplete');
        throw new Error('[h264_nvenc @ 1] OpenEncodeSessionEx failed: out of memory (10)');
      }
    },
    log: () => {},
  });
  const result = await run(request, { timeoutMs: 20_000 });
  assert.equal(result.attempts, 2);
  assert.equal(result.encoder, 'libx264');
  assert.match(result.fallbackReasons[0], /OpenEncodeSessionEx/);
  binary = 'two';
  await run(request, { timeoutMs: 20_000 });
  clock = 59_999;
  binary = 'one';
  await run(request, { timeoutMs: 20_000 });
  clock = 60_000;
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(launched, [
    'one:probe', 'one:h264_nvenc', 'one:libx264', 'two:probe', 'two:h264_nvenc',
    'one:libx264', 'one:probe', 'one:h264_nvenc',
  ]);
});

test('I/O faults and unknown encoder failures leave no part and preserve the existing capability', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const cases = [
    ['Error writing trailer: No space left on device', /目标磁盘空间不足/],
    ['Error opening output file: Permission denied', /目标目录只读或没有写入权限/],
    ['Error during demuxing: Input/output error', /原片不可读或已离线/],
    ['[mp4 @ 000] Error writing trailer: Broken pipe', /MP4 写入或收尾失败/],
    ["[mov,mp4 @ 001] st: 0 edit list: 1 Missing key frame while searching for timestamp: 1000\n"
      + "[AVFilterGraph @ 002] No such filter: 'ih)'\nError initializing a simple filtergraph", /视频滤镜.*No such filter/],
    ['[hevc @ 000] Unexpected invalid slice', /Unexpected invalid slice/],
  ] as const;
  let message = '';
  let recoverable = false;
  const codecs: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(args, options) {
      if (args.includes('lavfi')) { codecs.push('probe'); return; }
      codecs.push(args[args.indexOf('-c:v') + 1]);
      if (message) {
        await fs.writeFile(request.temporaryPath, 'incomplete');
        options?.onStderrChunk?.(`${message}\n${'verbose output\n'.repeat(600)}`);
        if (!recoverable) {
          const summary = /Unexpected|No such filter/.test(message) ? 'Conversion failed!' : 'OpenEncodeSessionEx failed: out of memory (10)';
          throw new Error(summary);
        }
      }
    },
    log: () => {},
  });
  for (const [ffmpegMessage, reason] of cases) {
    message = ffmpegMessage;
    await assert.rejects(run(request, { timeoutMs: 20_000 }), reason);
    await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  }
  message = 'Error during demuxing: Input/output error';
  recoverable = true;
  await assert.rejects(run(request, { timeoutMs: 20_000 }), /原片不可读或已离线/);
  await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  message = '';
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(codecs, ['probe', ...Array.from({ length: cases.length + 2 }, () => 'h264_nvenc')]);
});

test('input and output file names do not override the FFmpeg failure reason', async (t) => {
  const request = await batchRequest(t);
  request.sourcePath = path.join(path.dirname(request.temporaryPath), 'no space.mov');
  request.temporaryPath = path.join(path.dirname(request.temporaryPath), 'no space.part.mp4');
  const cases = [
    [`[in#0 @ 000] Error opening input file ${request.sourcePath}.`, /原片不可读或已离线/],
    [`[out#0 @ 000] Error opening output file ${request.temporaryPath}: Permission denied.`, /目标目录只读或没有写入权限/],
  ] as const;
  let line = '';
  const failures: Array<string | undefined> = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(_args, options) {
      options?.onStderrChunk?.(`${line}\n`);
      throw new Error(line);
    },
    log: (item) => { failures.push(item.failure); },
  });
  for (const [stderr, reason] of cases) {
    line = stderr;
    await assert.rejects(run({ ...request, profile: { ...request.profile, hardware: undefined } }, { timeoutMs: 20_000 }), reason);
  }
  assert.ok(failures.every((message, index) => message?.includes(cases[index][0])), 'diagnostics retain the original file names');
});

test('abort during capability probe does not launch encode or cache the probe', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const abort = new AbortController();
  const stages: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(args, options) {
      stages.push(args.includes('lavfi') ? 'probe' : 'encode');
      if (options?.signal) {
        assert.equal(options.signal, abort.signal);
        abort.abort();
        options.signal.throwIfAborted();
      }
    },
    log: () => {},
  });
  await assert.rejects(run(request, { signal: abort.signal, timeoutMs: 20_000 }), { name: 'AbortError' });
  assert.deepEqual(stages, ['probe']);
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(stages, ['probe', 'probe', 'encode']);
});

test('the overall budget caps probing and budget exhaustion skips encoding without cooling the binary', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let clock = 0;
  const budgetByStage: Array<number | undefined> = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg', now: () => clock,
    async run(_args, options) {
      budgetByStage.push(options?.timeoutMs);
      if (budgetByStage.length === 1) {
        clock = 2_000;
        throw Object.assign(new Error('ffmpeg probe timed out'), { name: 'TimeoutError' });
      }
    },
    log: () => {},
  });
  await assert.rejects(run(request, { timeoutMs: 2_000 }), { name: 'TimeoutError' });
  assert.deepEqual(budgetByStage, [2_000]);
  assert.equal((await run(request, { timeoutMs: 20_000 })).encoder, 'h264_nvenc');
  assert.deepEqual(budgetByStage, [2_000, 10_000, 20_000]);
});

test('abort of the retry after device loss clears the part without cooling healthy cached capabilities', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const abort = new AbortController();
  const stages: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(args, options) {
      if (args.includes('lavfi')) { stages.push('probe'); return; }
      const encoder = args[args.indexOf('-c:v') + 1];
      stages.push(encoder);
      if (options?.signal) {
        await fs.writeFile(request.temporaryPath, 'incomplete');
        if (encoder === 'h264_nvenc') throw new Error('[h264_nvenc @ 001] OpenEncodeSessionEx failed: out of memory (10)');
        abort.abort();
        // Model the child closing after the abort event, before run() rejects.
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(await fs.readFile(request.temporaryPath, 'utf8'), 'incomplete');
        options.signal.throwIfAborted();
      }
    },
    log: () => {},
  });
  await run(request, { timeoutMs: 20_000 });
  await assert.rejects(run(request, { signal: abort.signal, timeoutMs: 20_000 }), { name: 'AbortError' });
  await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(stages, ['probe', 'h264_nvenc', 'h264_nvenc', 'libx264', 'h264_nvenc']);
});

test('shutdown between attempts stops the retry and leaves the next independent call free to probe', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let shuttingDown = false;
  let checks = 0;
  let failOnce = true;
  const stages: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg', isShuttingDown: () => shuttingDown,
    async run(args) {
      if (args.includes('lavfi')) { stages.push('probe'); return; }
      stages.push('encode');
      if (failOnce) {
        failOnce = false;
        await fs.writeFile(request.temporaryPath, 'incomplete');
        throw new Error('Impossible to convert between the formats supported by the filter');
      }
    },
    log: () => {},
  });
  const validateSource = () => { if (++checks === 2) shuttingDown = true; };
  await assert.rejects(run({ ...request, validateSource }, { timeoutMs: 20_000 }), { name: 'AbortError' });
  await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  assert.deepEqual(stages, ['probe', 'encode']);
  shuttingDown = false;
  await run(request, { timeoutMs: 20_000 });
  assert.deepEqual(stages, ['probe', 'encode', 'probe', 'encode']);
});

test('timeout or source change during encoding clears the part without retrying either encoder', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let clock = 0;
  let sourceChanged = false;
  let cause = 'timeout';
  const stages: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg', now: () => clock,
    async run(args) {
      if (args.includes('lavfi')) { stages.push('probe'); return; }
      stages.push('encode');
      await fs.writeFile(request.temporaryPath, 'incomplete');
      if (cause === 'timeout') clock += 20_000;
      else sourceChanged = true;
      throw new Error('[h264_nvenc @ 01] OpenEncodeSessionEx failed: out of memory (10)');
    },
    log: () => {},
  });
  await assert.rejects(run(request, { timeoutMs: 20_000 }), { name: 'TimeoutError' });
  await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  cause = 'source changed';
  const validateSource = () => { if (sourceChanged) throw new Error('原片发生变化'); };
  await assert.rejects(run({ ...request, validateSource }, { timeoutMs: 20_000 }), /原片发生变化/);
  await assert.rejects(fs.access(request.temporaryPath), { code: 'ENOENT' });
  assert.deepEqual(stages, ['probe', 'encode', 'probe', 'encode']);
});

test('a requested CUDA decode is confirmed only by runtime decoder evidence and is written to the diagnostic log', async (t) => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  let message = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'source.mov':",
    '  Metadata:',
    '    comment         : format cuda chosen by get_format',
    '    longer_metadata_key: Disk full',
    "                    : Warning on yesterday's camera: Permission denied.",
    '                    : [graph 0 input from stream 0:0 @ 000] w:3840 h:2160 pixfmt:cuda tb:1/60000',
    'Selected hardware acceleration method: -hwaccel cuda\n',
  ].join('\n');
  const logs: unknown[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'test-ffmpeg',
    async run(args, options) {
      if (!args.includes('lavfi')) options?.onStderrChunk?.(message);
    },
    log: (item) => { logs.push(item); },
  });
  const unconfirmed = await run(request, { timeoutMs: 20_000 });
  assert.equal(unconfirmed.actualDecode, '未确认');
  assert.equal(unconfirmed.encoder, 'h264_nvenc');
  message = '[graph 0 input from stream 0:0 @ 000] w:3840 h:2160 pixfmt:cuda tb:1/60000';
  const confirmed = await run(request, { timeoutMs: 20_000 });
  assert.equal(confirmed.actualDecode, 'CUDA');
  assert.equal(confirmed.requestedDecode, 'CUDA');
  assert.equal(confirmed.assetId, request.assetId);
  message = '[graph -1 input from stream 0:0 @ 00000246e0f93c80] w:320 h:180 pixfmt:yuv420p tb:1/12800 fr:25/1';
  const software = await run(request, { timeoutMs: 20_000 });
  assert.equal(software.actualDecode, 'CPU');
  assert.deepEqual(logs, [unconfirmed, confirmed, software]);
});

const camera = {
  width: 2160, height: 3840, codedWidth: 3840, codedHeight: 2160, rotation: 90,
  videoCodec: 'h264', pixelFormat: 'yuv422p10le', fps: 50, averageFps: 50, colorSpace: 'bt709',
};

test('04 camera tries hardware decode first then uploads CPU frames and scales before rotation', async t => {
  withCpuOverride(t);
  const request = { ...await batchRequest(t), media: camera };
  const routes: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    enableCameraUpload: true,
    resolvePath: () => 'ffmpeg',
    async run(args, options) {
      if (args.includes('lavfi')) return;
      if (args.includes('-hwaccel')) {
        routes.push('decode');
        throw new Error('Failed setup for format cuda: hwaccel initialisation returned error.');
      }
      routes.push(args[args.indexOf('-vf') + 1]);
      options?.onStderrChunk?.('[graph 0 input from stream 0:0 @ 001] pixfmt:yuv422p10le\n[Parsed_scale_cuda_2 @ 002] w:3840 h:2160 fmt:nv12 -> w:1280 h:720 fmt:nv12');
    },
  });
  const result = await run(request, { timeoutMs: 20000 });
  assert.deepEqual(routes, ['decode', 'format=nv12,hwupload_cuda,scale_cuda=1280:720:format=nv12,hwdownload,format=nv12,transpose=cclock,format=yuv420p']);
  assert.equal(result.actualScale, 'CUDA');
  assert.equal(result.actualDecode, 'CPU');
});

test('incompatible upload cools only the measured format and preserves hardware controls', async t => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const routes: string[] = [];
  let control = false;
  let clock = 0;
  const run = createPreviewProxyTranscodeRunner({
    enableCameraUpload: true,
    resolvePath: () => 'ffmpeg', now: () => clock, log() {},
    async run(args, options) {
      if (args.includes('lavfi')) return;
      assert.equal(options?.timeoutMs, 20000 - clock % 300);
      clock += 100;
      if (args.includes('-hwaccel')) {
        routes.push('decode');
        if (!control) throw new Error('Hardware does not support this format');
      } else if (args.some(value => value.includes('hwupload_cuda'))) {
        routes.push('C');
        throw new Error("No such filter: 'hwupload_cuda'");
      } else routes.push(args.includes('h264_nvenc') ? 'B' : 'A');
    },
  });
  for (const media of [camera, camera, { ...camera, pixelFormat: 'yuv420p' }]) {
    clock = 0;
    control = media.pixelFormat === 'yuv420p';
    const result = await run({ ...request, media }, { timeoutMs: 20000 });
    assert.equal(result.actualScale, '未确认');
    if (!control) assert.match(result.fallbackReasons.join(' '), /hwupload_cuda/);
  }
  assert.deepEqual(routes, ['decode', 'C', 'B', 'B', 'decode']);
});

test('probe filter failure keeps software scaling with NVENC available', async t => {
  withCpuOverride(t);
  const request = await batchRequest(t);
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'ffmpeg', log() {},
    async run(args, options) {
      if (args.includes('lavfi')) throw new Error("No such filter: 'scale_cuda'");
      assert.ok(args.includes(request.profile.cpuFilter));
      options?.onStderrChunk?.('[Parsed_scale_0 @ 012] w:3840 h:2160 fmt:yuv420p -> w:1280 h:720 fmt:yuv420p');
    },
  });
  const result = await run(request, { timeoutMs: 20000 });
  assert.equal(result.encoder, 'h264_nvenc');
  assert.equal(result.actualScale, 'CPU');
  assert.match(result.fallbackReasons.join(' '), /scale_cuda/);
});
test('06 camera defaults to B after hardware decode fails and reuses that decision', async t => {
  withCpuOverride(t);
  const request = { ...await batchRequest(t), media: camera };
  const routes: string[] = [];
  const run = createPreviewProxyTranscodeRunner({
    resolvePath: () => 'ffmpeg', log() {},
    async run(args) {
      if (args.includes('lavfi')) return;
      if (args.includes('-hwaccel')) {
        routes.push('decode');
        throw new Error('Hardware does not support this format');
      }
      assert.ok(args.includes('h264_nvenc'));
      routes.push(args.some(value => value.includes('hwupload_cuda')) ? 'C' : 'B');
    },
  });
  await run(request, { timeoutMs: 20000 });
  await run(request, { timeoutMs: 20000 });
  assert.deepEqual(routes, ['decode', 'B', 'B']);
});
