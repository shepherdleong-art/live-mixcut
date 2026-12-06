import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { spawnSync } from 'node:child_process';
import { openSync, closeSync, readFileSync } from 'node:fs';
import { PACKAGING_TEMPLATE_IDS } from '../lib/media-core/packaging-vars.ts';
import { parsePackagingConfig } from '../lib/media-core/packaging-vars.ts';

const root = path.resolve(process.env.PACKAGING_TEST_ROOT || 'outputs/packaging-render-verification');
await fs.mkdir(root, { recursive: true });
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_PACKAGING_DIR = path.resolve('packaging');
const { runFfmpeg, probeVideoMedia, resolveFfprobePath } = await import('../lib/ffmpeg.ts');
const { renderStaticCoverPackaging, renderVideoPackaging } = await import('../lib/media-core/packaging-render.ts');
const { disposePackagingStaticRenderer } = await import('../lib/media-core/packaging-static-render.ts');
const controller = new AbortController();
// Fractional-second input catches millisecond rounding and overlay tail padding.
const expectedFrames = 68;
const durationSec = expectedFrames / 24;
for (const template of PACKAGING_TEMPLATE_IDS) {
  if (process.env.PACKAGING_TEST_TEMPLATE && process.env.PACKAGING_TEST_TEMPLATE !== template) continue;
  const dir = path.join(root, template);
  await fs.mkdir(dir, { recursive: true });
  const video = path.join(dir, 'video.mp4');
  const cover = path.join(dir, 'cover.jpg');
  await sharp({ create: { width: 360, height: 480, channels: 3, background: '#aabbaa' } }).jpeg().toFile(cover);
  const before = await fs.readFile(cover);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', `color=c=0xaabbaa:s=360x480:r=24:d=${durationSec}`, '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${durationSec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(durationSec), video], { signal: controller.signal });
  await renderVideoPackaging({ videoPath: video, coverPath: cover, totalSec: durationSec, signal: controller.signal,
    config: { enabled: true, template, varsOverrides: { title: '实木餐边柜', subtitle: '客厅收纳新选择', point1: '环保实木', point2: '大容量收纳', point3: '灵活分区' },
      pointCues: [{ id: 'p_test', text: '大容量收纳', startSec: 0.9, endSec: 1.9 }], pointCuesMode: 'timed',
      layouts: { [template]: { cover: { title: { x: 42, y: 12, scale: 0.9, rotate: -3 } } } } } });
  const probe = await probeVideoMedia(video);
  assert.equal(probe.width, 360); assert.equal(probe.height, 480); assert.equal(probe.fps, 24);
  assert.equal(probe.hasAudio, true); assert.equal(probe.audioSampleRate, 48000);
  assert.equal(probe.videoCodec, 'h264'); assert.equal(probe.pixelFormat, 'yuv420p');
  assert.ok(Math.abs(probe.durationUs / 1e6 - durationSec) < 0.12);
  const countPath = path.join(dir, 'frame-count.json');
  const errorPath = path.join(dir, 'frame-count.stderr');
  const stdout = openSync(countPath, 'w'); const stderr = openSync(errorPath, 'w');
  try {
    const counted = spawnSync(resolveFfprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', video], { stdio: ['ignore', stdout, stderr], windowsHide: true, timeout: 60_000 });
    assert.equal(counted.status, 0, readFileSync(errorPath, 'utf8'));
  } finally { closeSync(stdout); closeSync(stderr); }
  const frames = Number(JSON.parse(readFileSync(countPath, 'utf8')).streams[0].nb_read_frames);
  assert.equal(frames, expectedFrames, `${template}: packaging must not lengthen the source video`);
  assert.notDeepEqual(await fs.readFile(cover), before, '正式封面包含包装');
  assert.deepEqual((await fs.readdir(dir)).filter(name => /\.(?:webm|part\.mp4)$/i.test(name)), [],
    '单遍正式导出不得遗留透明视频或临时视频');
  const directCoverDir = path.join(root, `${template}-cover-direct`);
  await fs.mkdir(directCoverDir, { recursive: true });
  const directCover = path.join(directCoverDir, 'cover.jpg');
  await fs.writeFile(directCover, before);
  const directStarted = performance.now();
  await renderStaticCoverPackaging({
    coverPath: directCover, width: 360, height: 480, fps: 24,
    config: parsePackagingConfig({ enabled: true, template, varsOverrides: {
      title: '实木餐边柜', subtitle: '客厅收纳新选择', point1: '环保实木', point2: '大容量收纳', point3: '灵活分区',
    } }),
  });
  const directMs = performance.now() - directStarted;
  assert.notDeepEqual(await fs.readFile(directCover), before, '静态封面直出也包含包装');
  assert.deepEqual((await fs.readdir(directCoverDir)).filter(name => /\.(?:mp4|webm|tmp)$/i.test(name)), [],
    '静态封面不得创建任何临时视频');
  assert(directMs < 5_000, `静态封面直出耗时异常：${directMs.toFixed(0)}ms`);
  await runFfmpeg(['-y', '-ss', '1.4', '-i', video, '-frames:v', '1', path.join(dir, 'body.png')], { signal: controller.signal });
  console.log(`${template}: actual transparent render, packaged cover, audio and video contracts passed`);
}
assert.equal(parsePackagingConfig({ enabled: true, template: 'overlay-basic' }).template, 'overlay-poster',
  '历史 overlay-basic 字段安全回退到现行默认模板');
await disposePackagingStaticRenderer();
const rebuildDir = path.join(root, 'browser-rebuild');
await fs.mkdir(rebuildDir, { recursive: true });
const rebuildCover = path.join(rebuildDir, 'cover.jpg');
await sharp({ create: { width: 360, height: 480, channels: 3, background: '#bbaa99' } }).jpeg().toFile(rebuildCover);
const rebuildBefore = await fs.readFile(rebuildCover);
await renderStaticCoverPackaging({
  coverPath: rebuildCover, width: 360, height: 480, fps: 24,
  config: parsePackagingConfig({ enabled: true, template: 'overlay-poster', varsOverrides: {
    title: '重建验收', subtitle: '优雅停止后重新启动', point1: '稳定', point2: '可恢复', point3: '无残留',
  } }),
});
assert.notDeepEqual(await fs.readFile(rebuildCover), rebuildBefore, '优雅停止后再次导出应自动重建常驻渲染上下文');
await assert.rejects(() => renderVideoPackaging({
  videoPath: path.join(rebuildDir, 'missing.mp4'), coverPath: rebuildCover,
  totalSec: 1, signal: AbortSignal.abort(new Error('测试取消')), config: parsePackagingConfig({ enabled: true }),
}), /取消|abort/i, '任务取消必须在启动浏览器/编码前退出');
console.log(`Packaging render evidence: ${root}`);
await disposePackagingStaticRenderer();
