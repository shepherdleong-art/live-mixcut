import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-throughput-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_EXPORT_ENCODER = 'cpu';

try {
  const { createExportVideoRunner } = await import('../lib/media-core/export-video-encoder.ts');
  const { runFfmpeg, probeVideoMedia } = await import('../lib/ffmpeg.ts');
  const { defaultTextStyle } = await import('../lib/media-core/cover-domain.ts');
  const { materializeSubtitleOverlays } = await import('../lib/live-mixcut/batch-renderer.ts');
  const {
    cleanupSegmentCache, clearSegmentCache, computeSegmentCacheKey, getOrCreateSegmentCache, getSegmentCacheStats,
  } = await import('../lib/live-mixcut/segment-cache.ts');
  const { notifyBatchScheduler, waitForBatchSchedulerWake, resetBatchSchedulerWakeForTests } =
    await import('../lib/live-mixcut/scheduler-wake.ts');
  const { schedulerLaneForTask } = await import('../lib/live-mixcut/tasks.ts');

  delete process.env.CREATIVE_STUDIO_EXPORT_ENCODER;
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    if (args.includes('-f') && args.includes('null')) return;
    if (args.includes('h264_nvenc')) throw new Error('fixture NVENC session failure');
  };
  const runner = createExportVideoRunner({
    run,
    resolvePath: () => '/fixture/ffmpeg',
    platform: 'win32',
    now: () => 1_000,
  });
  const selected = await runner(['-i', 'input.mp4', 'output.mp4']);
  assert.equal(selected, 'h264_qsv', 'NVENC 失败后应先尝试 QSV 硬件编码，而不是直接 CPU');
  assert.ok(calls.some(args => args.includes('h264_qsv')), '必须实际尝试 QSV');

  process.env.CREATIVE_STUDIO_EXPORT_ENCODER = 'cpu';
  const cpuCalls: string[][] = [];
  const cpuRunner = createExportVideoRunner({
    run: async args => { cpuCalls.push(args); },
    resolvePath: () => '/fixture/ffmpeg',
    platform: 'win32',
  });
  assert.equal(await cpuRunner(['-i', 'input.mp4', 'output.mp4']), 'libx264');
  assert.equal(cpuCalls.length, 1, '强制 CPU 时不能再做硬件探测');

  const subtitleDir = path.join(root, 'subtitle');
  const fullSubtitleCanvas = await sharp({
    create: { width: 360, height: 480, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{
    input: await sharp({ create: { width: 20, height: 10, channels: 4, background: '#ff0000' } }).png().toBuffer(),
    left: 100, top: 200,
  }]).png().toBuffer();
  const trimmedCanvas = await sharp(fullSubtitleCanvas).trim({
    background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1,
  }).png().toBuffer({ resolveWithObject: true });
  assert.equal(Object.getOwnPropertyDescriptor(trimmedCanvas.info, 'trimOffsetLeft')?.value, -100);
  assert.equal(Object.getOwnPropertyDescriptor(trimmedCanvas.info, 'trimOffsetTop')?.value, -200);
  const overlays = await materializeSubtitleOverlays({
    directory: subtitleDir,
    cues: [
      { id: 'cue-1', sourceSegmentId: 'cue-1', text: '第一句字幕', startUs: 0, endUs: 500_000 },
      { id: 'cue-2', sourceSegmentId: 'cue-2', text: '第二句字幕', startUs: 600_000, endUs: 1_100_000 },
    ],
    width: 360,
    height: 480,
    style: defaultTextStyle('subtitle', 360),
    formula: false,
  });
  assert.equal(overlays.length, 2);
  for (const overlay of overlays) {
    const metadata = await sharp(overlay.path).metadata();
    assert.equal(metadata.width, overlay.width);
    assert.equal(metadata.height, overlay.height);
    assert(overlay.width < 360 && overlay.height < 480, '字幕图层必须是透明包围盒，不能是全画幅');
    assert(overlay.x >= 0 && overlay.y >= 0);
  }

  const base = {
    assetFingerprint: 'sha256:source',
    sourceStartUs: 0,
    width: 64,
    height: 64,
    fps: 25,
    framing: { scale: 1, offsetX: 0, offsetY: 0 },
    colorSnapshot: { lutId: null, lutFingerprint: '', colorPipelineVersion: '1', interpolation: 'trilinear', outputContract: 'sdr-v1' },
    lutFingerprint: null,
    dataRootPath: root,
  } as const;
  const oneSecond = { ...base, sourceEndUs: 1_000_000, targetFrames: 25 };
  const twoSeconds = { ...base, sourceEndUs: 2_000_000, targetFrames: 50 };
  assert.notEqual(computeSegmentCacheKey(oneSecond), computeSegmentCacheKey(twoSeconds));

  const makeClip = async (temporaryPath: string, frames: number, signal?: AbortSignal): Promise<void> => {
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=64x64:r=25:d=2', '-frames:v', String(frames),
      '-vf', 'fps=25,scale=64:64,setsar=1,format=yuv420p', '-an', '-c:v', 'ffv1', '-level', '3',
      '-pix_fmt', 'yuv420p', '-f', 'matroska', '-y', temporaryPath], { signal });
  };
  const first = await getOrCreateSegmentCache(oneSecond, (temporary, signal) => makeClip(temporary, 25, signal));
  assert.equal(first.hit, false);
  const repeat = await getOrCreateSegmentCache(oneSecond, (temporary, signal) => makeClip(temporary, 25, signal));
  assert.equal(repeat.hit, true);
  assert.equal(repeat.path, first.path);
  const longer = await getOrCreateSegmentCache(twoSeconds, (temporary, signal) => makeClip(temporary, 50, signal));
  assert.notEqual(longer.path, first.path, '25 帧和 50 帧必须是两个缓存项');
  assert.equal(Math.round((await probeVideoMedia(first.path)).durationUs / 10_000), 100);
  assert.equal(Math.round((await probeVideoMedia(longer.path)).durationUs / 10_000), 200);
  assert.deepEqual(getSegmentCacheStats(root).entries, 2);
  assert.equal(await cleanupSegmentCache({ rootPath: root, now: Date.now() + 8 * 24 * 60 * 60 * 1000 }), 2);
  assert.equal(getSegmentCacheStats(root).entries, 0);
  await clearSegmentCache({ rootPath: root });

  resetBatchSchedulerWakeForTests();
  const waiting = waitForBatchSchedulerWake(5_000);
  notifyBatchScheduler();
  await Promise.race([waiting, new Promise((_, reject) => setTimeout(() => reject(new Error('调度唤醒超时')), 1_000))]);
  assert.equal(schedulerLaneForTask({ workType: 'render', targetKind: 'output_version' }), 'media-export');
  assert.equal(schedulerLaneForTask({ workType: 'render', targetKind: 'output_version_cover' }), 'interactive');
  assert.equal(schedulerLaneForTask({ workType: 'proxy_generate', targetKind: 'proxy_request' }), 'media-proxy');
  assert.equal(schedulerLaneForTask({ workType: 'formula_stage', targetKind: 'formula_stage' }), 'ai');
  console.log('live-mixcut throughput cache, subtitle, encoder and wake tests passed');
} finally {
  delete process.env.CREATIVE_STUDIO_EXPORT_ENCODER;
  delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  fs.rmSync(root, { recursive: true, force: true });
}

