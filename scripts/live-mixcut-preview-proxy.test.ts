import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { register } from 'node:module';
import Database from 'better-sqlite3';
import ffprobe from '@ffprobe-installer/ffprobe';
import { setTimeout as delay } from 'node:timers/promises';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 批次预览代理：单条生成、尺寸与方向、跨批次复用、代理排除、离线播放、
 * 失败原因与重试、时间轴缩略图、保存人工片段不读原片。
 *
 * 全部使用真实临时数据根、真实 SQLite、真实 FFmpeg 媒体和真实回环路由。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-media-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const previewRoutes = await import('../app/api/live-mixcut/assets/[assetId]/preview/route.ts');
const proxyRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/preview-proxies/route.ts');
const filmstripRoutes = await import('../app/api/live-mixcut/assets/[assetId]/filmstrip/route.ts');
const { runFfmpeg, probeVideoMedia } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
assert.equal(getDb().name, path.join(root, 'data', 'workbench.db'));
const { gracefulShutdown } = await import('../lib/shutdown.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerLinkedSource, listAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { saveFormulaAssetRanges, readFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const {
  isDirectlyPlayable, previewProxyFileName, isPreviewProxyArtifact, previewProxyScaleFilter,
  getPreviewProxyRow, upsertPreviewProxyRow, updatePreviewProxyRow, isProxyReadable, readPreviewProxyView, filmstripAbsolutePath,
  readAssetFilmstrip,
} = await import('../lib/live-mixcut/preview-proxy/store.ts');
const { prepareAssetPreviewProxy } = await import('../lib/live-mixcut/preview-proxy/generate.ts');
const { enqueuePreviewProxy, kickPreviewProxyQueue, waitForPreviewProxyQueue, resetPreviewProxyQueueForTests,
  previewProxyStartedOrder, pendingPreviewProxyItems, holdPreviewProxyQueueForTests }
  = await import('../lib/live-mixcut/preview-proxy/queue.ts');

type Json = Record<string, unknown>;
const US = 1_000_000;

async function video(filePath: string, options: { size?: string; seconds?: number; codec?: string[] } = {}) {
  await runFfmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${options.size ?? '160x284'}:rate=25`,
    '-t', String(options.seconds ?? 1.2), ...(options.codec ?? ['-c:v', 'libx264']),
    '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
}

async function readJson(response: Response): Promise<Json> {
  return await response.json() as Json;
}

function proxyRequest(batchId: string, body: Json) {
  return new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batchId}/formula/preview-proxies?projectId=${projectId}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
}

let projectId = '';
let batchA = '';
let batchB = '';
const db = getDb();
assert.ok(path.resolve(db.name).startsWith(root + path.sep), '代理测试数据库必须位于临时根');

try {
  const project = (await readJson(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'PROXY22', editorName: '代理验收' }),
  })))).project as unknown as { id: string };
  projectId = project.id;
  batchA = createBatchProduction(getDb(), projectId, '代理批次A', undefined, { planningMode: 'formula' });
  batchB = createBatchProduction(getDb(), projectId, '代理批次B', undefined, { planningMode: 'formula' });

  // ---------------------------------------------------------------------------
  // 1. 尺寸/方向/直放判定与文件名规则（纯函数）。
  // ---------------------------------------------------------------------------
  assert.equal(previewProxyFileName('IMG_9959.MP4', 'sha256:abcdef0123456789'), 'IMG_9959_proxy.mp4');
  assert.equal(previewProxyFileName('IMG_9959.MP4', 'sha256:abcdef0123456789', true), 'IMG_9959_proxy-abcdef01.mp4');
  assert(isPreviewProxyArtifact('IMG_9959_proxy.mp4'), '代理成品必须可识别');
  assert(isPreviewProxyArtifact('IMG_9959_proxy-abcd1234.mp4'), '重名代理必须可识别');
  assert(isPreviewProxyArtifact('IMG_9959_proxy.mp4.1.part.mp4'), '未完成文件必须可识别');
  assert(!isPreviewProxyArtifact('IMG_9959.MP4'), '原片不能被误判为代理');
  assert(!isPreviewProxyArtifact('我的代理镜头.mp4'), '普通中文文件名不能被误判');
  assert.match(previewProxyScaleFilter(), /1280/, '横屏上限必须写入滤镜');
  assert.match(previewProxyScaleFilter(), /720/, '竖屏上限必须写入滤镜');
  assert.equal(isDirectlyPlayable({
    durationUs: US, width: 1280, height: 720, fps: 25, videoCodec: 'h264', pixelFormat: 'yuv420p',
    hasAudio: true, audioCodec: 'aac',
  }, 'a.mp4'), true, '720p H.264 应可直接使用原片');
  assert.equal(isDirectlyPlayable({
    durationUs: US, width: 1920, height: 1080, fps: 25, videoCodec: 'h264', pixelFormat: 'yuv420p',
  }, 'b.mp4'), false, '1080p H.264 也应在代理范围内');
  assert.equal(isDirectlyPlayable({
    durationUs: US, width: 720, height: 1280, fps: 25, videoCodec: 'h264', pixelFormat: 'yuv420p',
  }, 'c.mp4'), true, '竖屏 720p H.264 可直放');

  // ---------------------------------------------------------------------------
  // 2. 单条生成：4K HEVC 横屏 → 1280×720；竖屏 → 720×1280；小画面不放大。
  // ---------------------------------------------------------------------------
  const hevc4k = path.join(mediaRoot, '4k-hevc.mp4');
  await video(hevc4k, { size: '3840x2160', seconds: 1.4, codec: ['-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error'] });
  const hevcAsset = await registerLinkedSource(getDb(), projectId, { filePath: hevc4k, displayName: '4k-hevc.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchA, { assetId: hevcAsset, sourcePath: '4k-hevc.mp4', assignDefaultCode: true });

  let response = await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'generate', assetId: hevcAsset }), {
    params: Promise.resolve({ id: batchA }),
  });
  assert.equal(response.status, 200, `单条生成请求失败：${JSON.stringify(await readJson(response))}`);
  await waitForPreviewProxyQueue(getDb());
  let row = getPreviewProxyRow(getDb(), projectId, hevcAsset);
  assert.ok(row, '必须登记代理');
  assert.equal(row.status, 'ready', `4K HEVC 代理应就绪：${row.failureReason}`);
  assert.equal(row.proxyPath, path.join(path.dirname(hevc4k), 'proxy', '4k-hevc_proxy.mp4'), '代理必须在原片旁 proxy 子目录');
  assert.ok(fs.existsSync(row.proxyPath), '代理文件必须存在');
  const proxyProbe = await probeVideoMedia(row.proxyPath);
  const sourceProbe = await probeVideoMedia(hevc4k);
  assert.deepEqual([sourceProbe.codedWidth, sourceProbe.codedHeight, sourceProbe.rotation], [3840, 2160, 0]);
  assert.equal(proxyProbe.width, 1280, `横屏代理宽度应为 1280，实际 ${proxyProbe.width}`);
  assert.equal(proxyProbe.height, 720, `横屏代理高度应为 720，实际 ${proxyProbe.height}`);
  assert.equal(proxyProbe.videoCodec, 'h264', '代理必须是 H.264');
  const frameProbe = spawnSync(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0', '-show_frames',
    '-show_entries', 'frame=key_frame,pts_time', '-of', 'json', row.proxyPath], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(frameProbe.status, 0, frameProbe.stderr);
  const keyTimes = (JSON.parse(frameProbe.stdout).frames as Array<{ key_frame: number; pts_time: string }>)
    .filter(frame => frame.key_frame === 1).map(frame => Number(frame.pts_time)).sort((a, b) => a - b);
  assert(keyTimes.length >= 3, `代理关键帧过少：${keyTimes.join(',')}`);
  assert(keyTimes.slice(1).every((time, index) => time - keyTimes[index]! <= 0.6),
    `代理关键帧间隔应约 0.5 秒：${keyTimes.join(',')}`);

  // 竖屏
  const portrait = path.join(mediaRoot, 'portrait.mov');
  await video(portrait, { size: '1080x1920', seconds: 1.2 });
  const portraitAsset = await registerLinkedSource(getDb(), projectId, { filePath: portrait, displayName: 'portrait.mov' });
  registerFormulaAssetBinding(getDb(), projectId, batchA, { assetId: portraitAsset, sourcePath: 'portrait.mov', assignDefaultCode: true });
  response = await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'generate', assetId: portraitAsset }), {
    params: Promise.resolve({ id: batchA }),
  });
  assert.equal(response.status, 200);
  await waitForPreviewProxyQueue(getDb());
  row = getPreviewProxyRow(getDb(), projectId, portraitAsset)!;
  assert.equal(row.status, 'ready', row.failureReason ?? '');
  const portraitProbe = await probeVideoMedia(row.proxyPath);
  assert.equal(portraitProbe.width, 720, `竖屏代理宽度应为 720，实际 ${portraitProbe.width}`);
  assert.equal(portraitProbe.height, 1280, `竖屏代理高度应为 1280，实际 ${portraitProbe.height}`);

  // 小画面 H.264 720p 及以下直接使用原片。
  const small = path.join(mediaRoot, 'small.mp4');
  await video(small, { size: '960x540', seconds: 1.2 });
  const smallAsset = await registerLinkedSource(getDb(), projectId, { filePath: small, displayName: 'small.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchA, { assetId: smallAsset, sourcePath: 'small.mp4', assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'generate', assetId: smallAsset }), {
    params: Promise.resolve({ id: batchA }),
  });
  await waitForPreviewProxyQueue(getDb());
  row = getPreviewProxyRow(getDb(), projectId, smallAsset)!;
  assert.equal(row.status, 'not_needed', `720p H.264 应免转码：${row.failureReason}`);
  assert.equal(fs.existsSync(row.proxyPath), false, '免转码素材不能生成代理文件');
  assert.equal(readAssetFilmstrip(getDb(), projectId, smallAsset).row, null, '检查直放时无需准备时间轴缩略图');

  // 原片目录只有 proxy 子目录里的代理，原片内容不被改写。
  const before = fs.statSync(hevc4k);
  assert.equal(fs.existsSync(path.join(mediaRoot, '4k-hevc_proxy.mp4')), false, '代理不能写进原片目录根');
  assert.equal(fs.statSync(hevc4k).size, before.size);

  // ---------------------------------------------------------------------------
  // 3. 跨批次复用：同一原片在另一批次申请时只生成一次，两批次读同一成品。
  // ---------------------------------------------------------------------------
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: hevcAsset, sourcePath: '4k-hevc.mp4', assignDefaultCode: true });
  const hevcRow = getPreviewProxyRow(getDb(), projectId, hevcAsset)!;
  const beforeReuse = fs.statSync(hevcRow.proxyPath).mtimeMs;
  response = await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: hevcAsset }), {
    params: Promise.resolve({ id: batchB }),
  });
  assert.equal(response.status, 200);
  await waitForPreviewProxyQueue(getDb());
  const reused = getPreviewProxyRow(getDb(), projectId, hevcAsset)!;
  assert.equal(reused.status, 'ready');
  assert.equal(fs.statSync(reused.proxyPath).mtimeMs, beforeReuse, '已有成品不能重复编码');
  const viewA = readPreviewProxyView(getDb(), projectId, batchA);
  const viewB = readPreviewProxyView(getDb(), projectId, batchB);
  assert.equal(viewA.items.find(item => item.assetId === hevcAsset)?.proxyFileName,
    viewB.items.find(item => item.assetId === hevcAsset)?.proxyFileName, '两个批次必须指向同一份代理');

  // ---------------------------------------------------------------------------
  // 4. 离线播放：移走原片后仍能从代理打开；代理不可读时明确失败。
  // ---------------------------------------------------------------------------
  const moved = `${hevc4k}.moved`;
  fs.renameSync(hevc4k, moved);
  const offlinePreview = await previewRoutes.GET(
    new NextRequest(`http://localhost/api/live-mixcut/assets/${hevcAsset}/preview?projectId=${projectId}`),
    { params: Promise.resolve({ assetId: hevcAsset }) },
  );
  assert.equal(offlinePreview.status, 200, '原片离线但有代理时必须能播放');
  assert.equal(offlinePreview.headers.get('x-preview-source'), 'proxy');
  const offlineView = readPreviewProxyView(getDb(), projectId, batchA);
  const offlineItem = offlineView.items.find(item => item.assetId === hevcAsset)!;
  assert.equal(offlineItem.originalOnline, false);
  assert.equal(offlineItem.proxyReadable, true);

  // ---------------------------------------------------------------------------
  // 5. 保存人工片段不读原片、不算指纹、不启动媒体进程。
  // ---------------------------------------------------------------------------
  const view = readFormulaMaterialView(getDb(), projectId, batchA);
  const hevcItem = view.items.find(item => item.assetId === hevcAsset)!;
  assert.ok(hevcItem.mediaDurationUs && hevcItem.mediaDurationUs > 0, '必须暴露已登记的原片时长');
  const inputRevision = readFormulaAssetRanges(getDb(), projectId, batchA).inputRevision;
  const saved = await saveFormulaAssetRanges(getDb(), projectId, batchA, {
    assetId: hevcAsset,
    contentFingerprint: hevcItem.contentFingerprint,
    expectedInputRevision: inputRevision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '离线片段', inUs: 120_000, outUs: 720_000, protected: null }],
  });
  const savedRange = saved.items.find(item => item.assetId === hevcAsset)?.saved;
  assert.deepEqual(savedRange?.ranges.map(range => [range.inUs, range.outUs]), [[120_000, 720_000]],
    '原片离线时仍能保存已调好的范围');

  const details = await saveFormulaMaterialDetails(getDb(), projectId, batchA, {
    assetId: hevcAsset,
    range: { expectedRevision: savedRange!.revision, inUs: 200_000, outUs: 800_000 },
  });
  assert.ok(details.change?.range, '同一表单保存应带回范围变化');
  const reread = readFormulaMaterialView(getDb(), projectId, batchA).items.find(item => item.assetId === hevcAsset)!;
  assert.deepEqual([reread.range?.ranges[0].inUs, reread.range?.ranges[0].outUs], [200_000, 800_000]);

  // 正式生成使用同一份人工范围：生成边界冻结必须读到刚刚保存的 0.2–0.8 秒。
  const { buildFormulaGenerationBoundaryFreeze } = await import('../lib/live-mixcut/formula/generation-boundaries.ts');
  const freeze = buildFormulaGenerationBoundaryFreeze(getDb(), projectId, batchA);
  const frozen = freeze.byAsset[hevcAsset];
  assert.equal(frozen?.version, 'manual', `正式生成必须采用人工范围：${JSON.stringify(frozen)}`);
  assert.deepEqual([frozen!.renderRangeUs?.startUs, frozen!.renderRangeUs?.endUs], [200_000, 800_000],
    '正式生成读取的取用范围必须与保存的人工范围一致');

  // 缺少可信时长时给出原因，而不是用代理时长猜边界。
  const noDuration = await registerLinkedSource(getDb(), projectId, { filePath: path.join(mediaRoot, 'portrait.mov'), displayName: 'portrait.mov' });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: noDuration, sourcePath: 'portrait.mov', assignDefaultCode: true });
  getDb().prepare('UPDATE live_mixcut_assets SET mediaJson = ? WHERE id = ?').run('{}', noDuration);
  await assert.rejects(saveFormulaMaterialDetails(getDb(), projectId, batchB, {
    assetId: noDuration,
    range: { expectedRevision: 0, inUs: 0, outUs: 500_000 },
  }), /缺少可信的原片时长/, '缺少时长必须给出原因');

  // 拔盘（原片和代理都不可读）：已保存范围保留，草稿仍能提交，正式使用要等原片恢复。
  const diskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-disk-'));
  const diskVideo = path.join(diskDir, 'disk.mp4');
  await video(diskVideo, { size: '1920x1080', seconds: 1 });
  const diskAsset = await registerLinkedSource(getDb(), projectId, { filePath: diskVideo, displayName: 'disk.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: diskAsset, sourcePath: 'disk.mp4', assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: diskAsset }), { params: Promise.resolve({ id: batchB }) });
  await waitForPreviewProxyQueue(getDb());
  const diskInput = readFormulaAssetRanges(getDb(), projectId, batchB).inputRevision;
  const diskView = readFormulaMaterialView(getDb(), projectId, batchB).items.find(item => item.assetId === diskAsset)!;
  const diskInputAtSave = readFormulaAssetRanges(getDb(), projectId, batchB).inputRevision;
  const diskSaved = await saveFormulaAssetRanges(getDb(), projectId, batchB, {
    assetId: diskAsset, contentFingerprint: diskView.contentFingerprint,
    expectedInputRevision: diskInputAtSave, expectedRangeRevision: 0, confirmed: true,
    ranges: [{ label: '拔盘前', inUs: 100_000, outUs: 700_000, protected: null }],
  });
  // 整个素材目录不可访问（模拟拔盘）。
  fs.renameSync(diskDir, `${diskDir}.unplugged`);
  const unpluggedView = readPreviewProxyView(getDb(), projectId, batchB).items.find(item => item.assetId === diskAsset)!;
  assert.equal(unpluggedView.originalOnline, false, '拔盘后必须显示原片离线');
  assert.equal(unpluggedView.proxyReadable, false, '拔盘后代理也不可读');
  // 拔盘前调好的草稿仍能提交（只依赖登记资料）。
  const diskRangeRevision = diskSaved.items.find(item => item.assetId === diskAsset)!.saved!.revision;
  const diskDraft = await saveFormulaAssetRanges(getDb(), projectId, batchB, {
    assetId: diskAsset, contentFingerprint: diskView.contentFingerprint,
    expectedInputRevision: diskSaved.inputRevision, expectedRangeRevision: diskRangeRevision, confirmed: true,
    ranges: [{ label: '拔盘草稿', inUs: 200_000, outUs: 800_000, protected: null }],
  });
  assert.deepEqual(diskDraft.items.find(item => item.assetId === diskAsset)!.saved!.ranges
    .map(range => [range.inUs, range.outUs]), [[200_000, 800_000]], '拔盘前的草稿仍可提交');
  // 正式使用该素材前提示重新链接。
  const unpluggedPreview = await previewRoutes.GET(
    new NextRequest(`http://localhost/api/live-mixcut/assets/${diskAsset}/preview?projectId=${projectId}`),
    { params: Promise.resolve({ assetId: diskAsset }) },
  );
  assert.notEqual(unpluggedPreview.status, 200, '原片和代理都不可读时预览必须明确失败');
  // 素材资料视图的健康状态在浏览/分析时刷新；这里直接核验来源健康，确认拔盘被如实标记。
  const { verifyAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
  await verifyAssetSources(getDb(), diskAsset);
  assert.equal(listAssetSources(getDb(), diskAsset)[0].health, 'offline', '拔盘素材的来源必须标记离线');
  assert.equal(readFormulaMaterialView(getDb(), projectId, batchB).items
    .find(item => item.assetId === diskAsset)!.available, false, '拔盘素材不能冒充可用');
  // 接回硬盘：预览恢复，已保存范围仍可回读。
  fs.renameSync(`${diskDir}.unplugged`, diskDir);
  const restored = readPreviewProxyView(getDb(), projectId, batchB).items.find(item => item.assetId === diskAsset)!;
  assert.equal(restored.originalOnline, true);
  assert.equal(restored.proxyReadable, true);
  assert.deepEqual(readFormulaMaterialView(getDb(), projectId, batchB).items
    .find(item => item.assetId === diskAsset)!.range?.ranges.map(range => [range.inUs, range.outUs]),
    [[200_000, 800_000]], '恢复后回读之前保存的范围');

  // ---------------------------------------------------------------------------
  // 6. 失败与重试：只读目录标出原因，其他素材继续；恢复后单条重试成功。
  // ---------------------------------------------------------------------------
  const failureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-readonly-'));
  const failureVideo = path.join(failureDir, 'blocked.mp4');
  // 与前面素材时长不同，确保内容指纹不同、不会并成同一条素材。
  await video(failureVideo, { size: '1920x1080', seconds: 1.8 });
  const blockedAsset = await registerLinkedSource(getDb(), projectId, { filePath: failureVideo, displayName: 'blocked.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchA, { assetId: blockedAsset, sourcePath: 'blocked.mp4', assignDefaultCode: true });
  // 用目标目录被同名文件占住模拟无法创建 proxy 目录（跨平台可复现）。
  fs.writeFileSync(path.join(failureDir, 'proxy'), 'not-a-directory');
  await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'generate', assetId: blockedAsset }), {
    params: Promise.resolve({ id: batchA }),
  });
  await waitForPreviewProxyQueue(getDb());
  const failedRow = getPreviewProxyRow(getDb(), projectId, blockedAsset)!;
  assert.equal(failedRow.status, 'failed');
  assert.ok(failedRow.failureReason, '失败必须带具体原因');
  assert.equal(readPreviewProxyView(getDb(), projectId, batchA).lastFailure?.assetId, blockedAsset);
  assert.equal(readPreviewProxyView(getDb(), projectId, batchB).lastFailure, null, '其他批次不得显示此素材的代理失败');
  // 其他素材不受影响：4K 代理仍然就绪。
  assert.equal(getPreviewProxyRow(getDb(), projectId, hevcAsset)!.status, 'ready');
  fs.rmSync(path.join(failureDir, 'proxy'), { force: true });
  await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'retry', assetId: blockedAsset }), {
    params: Promise.resolve({ id: batchA }),
  });
  await waitForPreviewProxyQueue(getDb());
  assert.equal(getPreviewProxyRow(getDb(), projectId, blockedAsset)!.status, 'ready');
  assert.equal(fs.existsSync(path.join(failureDir, 'proxy', 'blocked_proxy.mp4')), true);
  assert.equal(fs.existsSync(path.join(failureDir, 'blocked.mp4')), true, '重试不能动原片');

  // ---------------------------------------------------------------------------
  // 7. 首次请求时才从可用代理生成缩略图，原片离线时也能完成。
  // ---------------------------------------------------------------------------
  const stripRow = getPreviewProxyRow(getDb(), projectId, hevcAsset)!;
  assert.ok(stripRow, '代理登记必须存在');
  assert.equal(stripRow.status, 'ready');
  assert.equal(readAssetFilmstrip(getDb(), projectId, hevcAsset).row, null, '代理就绪时还没有时间轴缩略图');
  assert.equal(fs.existsSync(hevc4k), false);
  const stripResponse = await filmstripRoutes.GET(
    new NextRequest(`http://localhost/api/live-mixcut/assets/${hevcAsset}/filmstrip?projectId=${projectId}&index=3`),
    { params: Promise.resolve({ assetId: hevcAsset }) },
  );
  assert.equal(stripResponse.status, 200, '原片离线时首次请求也能从代理取图');
  await stripResponse.arrayBuffer();
  const { row: stripSource, entries: stripEntries } = readAssetFilmstrip(getDb(), projectId, hevcAsset);
  assert.equal(stripSource?.mediaPath, stripRow.proxyPath);
  assert.equal(stripEntries.length, 8, '首次打开时间轴准备一组缩略图');
  assert.ok(stripEntries.every(entry => fs.existsSync(filmstripAbsolutePath(entry.relativePath))));
  assert.equal(stripResponse.headers.get('x-frame-time-us'), String(stripEntries[3].us));

  // 旋转素材：显示尺寸按方向归一，代理保留原有方向；时间轴按原片时长映射。
  const rotated = path.join(mediaRoot, 'rotated.mp4');
  // 竖屏显示：旋转 90°，ffprobe 读到显示尺寸为 1080×1920，代理应放入 720×1280。
  await runFfmpeg(['-f', 'lavfi', '-display_rotation', '90', '-noautorotate', '-i', 'testsrc2=size=1920x1080:rate=25', '-t', '1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', rotated]);
  const rotatedSource = await probeVideoMedia(rotated);
  assert.deepEqual([rotatedSource.codedWidth, rotatedSource.codedHeight, rotatedSource.rotation], [1920, 1080, 90]);
  assert.deepEqual([rotatedSource.width, rotatedSource.height], [1080, 1920]);
  const rotatedAsset = await registerLinkedSource(getDb(), projectId, { filePath: rotated, displayName: 'rotated.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: rotatedAsset, sourcePath: 'rotated.mp4', assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: rotatedAsset }), { params: Promise.resolve({ id: batchB }) });
  await waitForPreviewProxyQueue(getDb());
  const rotatedRow = getPreviewProxyRow(getDb(), projectId, rotatedAsset)!;
  assert.equal(rotatedRow.status, 'ready', rotatedRow.failureReason ?? '');
  const rotatedProxy = await probeVideoMedia(rotatedRow.proxyPath);
  assert.equal(rotatedProxy.width, 720, `旋转后的竖屏代理宽度应为 720，实际 ${rotatedProxy.width}`);
  assert.equal(rotatedProxy.height, 1280, `旋转后的竖屏代理高度应为 1280，实际 ${rotatedProxy.height}`);
  assert.equal(rotatedProxy.rotation, 0);

  // 180° 的显示尺寸不变，解码产物确认红色标记由左上移至右下。
  const inverted = path.join(mediaRoot, 'rotation-180.mov');
  await runFfmpeg(['-f', 'lavfi', '-display_rotation', '180', '-noautorotate', '-i',
    'color=green:size=320x180:rate=25,drawbox=x=0:y=0:w=iw/2:h=ih/2:color=red:t=fill',
    '-t', '0.64', '-c:v', 'libx264', '-y', inverted]);
  const invertedSource = await probeVideoMedia(inverted);
  assert.deepEqual([invertedSource.codedWidth, invertedSource.codedHeight, invertedSource.rotation], [320, 180, 180]);
  const invertedDigest = createHash('sha256').update(fs.readFileSync(inverted)).digest('hex');
  const invertedMtime = fs.statSync(inverted).mtimeMs;
  const invertedAsset = await registerLinkedSource(getDb(), projectId, { filePath: inverted });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: invertedAsset, sourcePath: path.basename(inverted), assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: invertedAsset }), { params: Promise.resolve({ id: batchB }) });
  await waitForPreviewProxyQueue(getDb());
  const invertedRow = getPreviewProxyRow(getDb(), projectId, invertedAsset)!;
  assert.equal(invertedRow.status, 'ready', invertedRow.failureReason ?? '');
  const invertedProbe = await probeVideoMedia(invertedRow.proxyPath);
  assert.deepEqual([invertedProbe.width, invertedProbe.height, invertedProbe.rotation], [320, 180, 0]);
  const raster = path.join(mediaRoot, 'rotation-180.rgb');
  await runFfmpeg(['-i', invertedRow.proxyPath, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-y', raster]);
  const colors = fs.readFileSync(raster);
  assert.equal(colors.length, 320 * 180 * 3);
  const topLeft = (45 * 320 + 80) * 3;
  const bottomRight = (135 * 320 + 240) * 3;
  assert.ok(colors[topLeft + 1] > colors[topLeft] + 50, '左上应为绿色');
  assert.ok(colors[bottomRight] > colors[bottomRight + 1] + 100, '右下应为红色');
  assert.equal(createHash('sha256').update(fs.readFileSync(inverted)).digest('hex'), invertedDigest);
  assert.equal(fs.statSync(inverted).mtimeMs, invertedMtime);

  // 可变帧率：代理容器时长可能舍入，人工边界仍用原片时长校验。
  const vfr = path.join(mediaRoot, 'vfr.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '2',
    '-vf', 'setpts=if(lt(N\\,15)\\,N/30/TB\\,(N+3)/30/TB)', '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', vfr]);
  const vfrAsset = await registerLinkedSource(getDb(), projectId, { filePath: vfr, displayName: 'vfr.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: vfrAsset, sourcePath: 'vfr.mp4', assignDefaultCode: true });
  const vfrView = readFormulaMaterialView(getDb(), projectId, batchB).items.find(item => item.assetId === vfrAsset)!;
  // 首次并发拉八个格子：失败的任务可重试，恢复后整组缩略图只生成一次。
  const requestStrip = (index: number) => filmstripRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/assets/${vfrAsset}/filmstrip?projectId=${projectId}&index=${index}`,
  ), { params: Promise.resolve({ assetId: vfrAsset }) });
  const indexes = Array.from({ length: 8 }, (_, index) => index);
  fs.renameSync(vfr, `${vfr}.away`);
  try {
    const missing = await Promise.all(indexes.map(requestStrip));
    assert.ok(missing.every(response => response.status === 404));
  } finally {
    fs.renameSync(`${vfr}.away`, vfr);
  }
  const rename = fs.renameSync;
  let publishedFrames = 0;
  fs.renameSync = (from, to) => {
    if (String(from).endsWith('.part.jpg')) publishedFrames++;
    return rename(from, to);
  };
  try {
    const recovered = await Promise.all(indexes.map(requestStrip));
    await Promise.all(recovered.map(async response => {
      assert.equal(response.status, 200);
      assert.ok((await response.arrayBuffer()).byteLength);
    }));
    assert.equal(publishedFrames, indexes.length, '八个并发请求应只发布八个缩略图');
  } finally {
    fs.renameSync = rename;
  }
  const vfrInput = readFormulaAssetRanges(getDb(), projectId, batchB).inputRevision;
  // 贴近片尾的入点：仍按登记的原片时长，不按代理容器时长。
  const vfrSaved = await saveFormulaAssetRanges(getDb(), projectId, batchB, {
    assetId: vfrAsset,
    contentFingerprint: vfrView.contentFingerprint,
    expectedInputRevision: vfrInput,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '片尾', inUs: Math.max(0, (vfrView.mediaDurationUs ?? 0) - 700_000),
      outUs: (vfrView.mediaDurationUs ?? 0) - 40_000, protected: null }],
  });
  assert.equal(vfrSaved.items.find(item => item.assetId === vfrAsset)!.saved!.mediaDurationUs, vfrView.mediaDurationUs,
    '可变帧率素材的边界必须使用登记的原片时长');

  // ---------------------------------------------------------------------------
  // 8. 队列优先级与批次开关。
  // ---------------------------------------------------------------------------
  // 同目录同名异扩展：各自定位代理，互不串片；预先存在的无关同名文件保持完整。
  const sameNameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-samename-'));
  const sameNameMp4 = path.join(sameNameDir, 'IMG_9959.mp4');
  const sameNameMov = path.join(sameNameDir, 'IMG_9959.mov');
  await video(sameNameMp4, { size: '1920x1080', seconds: 1 });
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=magenta:s=1920x1080:r=25', '-t', '1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', sameNameMov]);
  // 预先放入一个重名的无关文件（不是工作台生成的代理），生成后内容必须不变。
  const targetDirectory = path.join(sameNameDir, 'proxy');
  fs.mkdirSync(targetDirectory);
  const unrelated = path.join(targetDirectory, 'IMG_9959_proxy.mp4');
  fs.writeFileSync(unrelated, 'unrelated-file-must-survive');
  const unrelatedBefore = fs.readFileSync(unrelated);
  const mp4Asset = await registerLinkedSource(getDb(), projectId, { filePath: sameNameMp4, displayName: 'IMG_9959.mp4' });
  const movAsset = await registerLinkedSource(getDb(), projectId, { filePath: sameNameMov, displayName: 'IMG_9959.mov' });
  const mp4Fingerprint = (getDb().prepare('SELECT contentFingerprint FROM live_mixcut_assets WHERE id = ?')
    .get(mp4Asset) as { contentFingerprint: string }).contentFingerprint;
  const shortName = path.join(targetDirectory, previewProxyFileName('IMG_9959.mp4', mp4Fingerprint, true));
  fs.writeFileSync(shortName, 'taken-short-name');
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: mp4Asset, sourcePath: 'IMG_9959.mp4', assignDefaultCode: true });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: movAsset, sourcePath: 'IMG_9959.mov', assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: mp4Asset }), { params: Promise.resolve({ id: batchB }) });
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'generate', assetId: movAsset }), { params: Promise.resolve({ id: batchB }) });
  await waitForPreviewProxyQueue(getDb());
  const mp4Row = getPreviewProxyRow(getDb(), projectId, mp4Asset)!;
  const movRow = getPreviewProxyRow(getDb(), projectId, movAsset)!;
  assert.equal(mp4Row.status, 'ready', mp4Row.failureReason ?? '');
  assert.equal(movRow.status, 'ready', movRow.failureReason ?? '');
  assert.notEqual(mp4Row.proxyPath, movRow.proxyPath, '同名异扩展必须各自定位代理');
  assert.equal(fs.readFileSync(unrelated).toString(), unrelatedBefore.toString(), '预先存在的无关同名文件必须保持完整');
  assert.equal(fs.readFileSync(shortName, 'utf8'), 'taken-short-name');
  const mp4Bytes = fs.readFileSync(mp4Row.proxyPath);
  const movBytes = fs.readFileSync(movRow.proxyPath);
  assert.notDeepEqual(mp4Bytes, movBytes, '同名异扩展不能串片');

  // 目标名称在登记后被其他文件占用，编码发布与后续重试均不能覆盖它。
  const changedPath = await video(path.join(mediaRoot, 'replacement.mov'), { size: '160x284', seconds: 0.88 });
  const changedAsset = await registerLinkedSource(getDb(), projectId, { filePath: changedPath });
  registerFormulaAssetBinding(getDb(), projectId, batchB, { assetId: changedAsset, sourcePath: 'replacement.mov', assignDefaultCode: true });
  const source = listAssetSources(getDb(), changedAsset)[0];
  const fingerprint = (getDb().prepare('SELECT contentFingerprint FROM live_mixcut_assets WHERE id = ?')
    .get(changedAsset) as { contentFingerprint: string }).contentFingerprint;
  const record = upsertPreviewProxyRow(getDb(), { projectId, assetId: changedAsset, source, fingerprint, contentFingerprint: fingerprint });
  const originalBytes = fs.readFileSync(changedPath);
  fs.copyFileSync(small, changedPath);
  const sourceCheck = new AbortController();
  const verifying = prepareAssetPreviewProxy(getDb(), projectId, changedAsset, {
    signal: sourceCheck.signal,
    probe: async () => assert.fail('a cancelled source rehash must not start media probing'),
  });
  sourceCheck.abort();
  const interruptedSource = await verifying;
  assert.equal(interruptedSource.ok, false);
  assert.match(interruptedSource.reason ?? '', /预览代理生成已取消/);
  const wrong = await prepareAssetPreviewProxy(getDb(), projectId, changedAsset);
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason ?? '', /原片内容与登记时不同/);
  assert.equal(fs.existsSync(record.proxyPath), false);
  assert.equal(readAssetFilmstrip(getDb(), projectId, changedAsset).entries.length, 0);
  fs.writeFileSync(changedPath, originalBytes);
  fs.writeFileSync(record.proxyPath, 'appeared-after-reservation');
  assert.equal((await prepareAssetPreviewProxy(getDb(), projectId, changedAsset)).ok, false);
  assert.equal(fs.readFileSync(record.proxyPath, 'utf8'), 'appeared-after-reservation');
  await proxyRoutes.PATCH(proxyRequest(batchB, { action: 'retry', assetId: changedAsset }), { params: Promise.resolve({ id: batchB }) });
  await waitForPreviewProxyQueue(getDb());
  const retried = getPreviewProxyRow(getDb(), projectId, changedAsset)!;
  assert.ok(isProxyReadable(retried), retried.failureReason ?? '');
  assert.notEqual(retried.proxyPath, record.proxyPath);
  assert.equal(fs.readFileSync(record.proxyPath, 'utf8'), 'appeared-after-reservation');
  fs.writeFileSync(retried.proxyPath, 'replaced-after-publication');
  assert.equal(isProxyReadable(retried), false);

  if (process.platform === 'win32' || process.platform === 'darwin') {
    const noLinks = { linkFile: async () => { throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' }); } };
    const input = { projectId, assetId: changedAsset, source, fingerprint, contentFingerprint: fingerprint, retry: true };
    const target = upsertPreviewProxyRow(getDb(), input);
    fs.writeFileSync(target.proxyPath, 'occupied-on-removable-disk');
    const refused = await prepareAssetPreviewProxy(getDb(), projectId, changedAsset, noLinks);
    assert.equal(refused.ok, false);
    assert.equal(fs.readFileSync(target.proxyPath, 'utf8'), 'occupied-on-removable-disk');
    upsertPreviewProxyRow(getDb(), input);
    const movedProxy = await prepareAssetPreviewProxy(getDb(), projectId, changedAsset, noLinks);
    assert.ok(movedProxy.ok, movedProxy.reason);
    assert.ok(isProxyReadable(getPreviewProxyRow(getDb(), projectId, changedAsset)));
    assert.equal(fs.readFileSync(target.proxyPath, 'utf8'), 'occupied-on-removable-disk');
  }

  // 重新扫描含原片、代理和未完成文件的目录：代理与未完成文件被跳过，原片仍可选用。
  const { groupFormulaVideoUploads, isPreviewProxyUpload } = await import('../lib/live-mixcut/formula/video-upload.ts');
  assert.equal(isPreviewProxyUpload({ name: 'IMG_9959_proxy.mp4' }), true);
  assert.equal(isPreviewProxyUpload({ name: 'IMG_9959_proxy-abcd1234.mp4' }), true);
  assert.equal(isPreviewProxyUpload({ name: 'x.part.mp4' }), true);
  assert.equal(isPreviewProxyUpload({ name: 'IMG_9959.MP4', webkitRelativePath: 'A机/proxy/IMG_9959.MP4' }), true);
  assert.equal(isPreviewProxyUpload({ name: 'IMG_9959.MP4' }), false);
  const grouped = groupFormulaVideoUploads([
    { name: 'IMG_9959.MP4', size: 10 },
    { name: 'IMG_9959_proxy.mp4', size: 10 },
    { name: 'half.part.mp4', size: 10 },
  ]);
  assert.deepEqual(grouped.batches.flat().map(file => file.name), ['IMG_9959.MP4'], '重新导入只保留原片');
  assert.equal(grouped.rejected.length, 0, '代理与未完成文件静默跳过，不报错');

  // 多条素材逐条生成，开始后仍能调整下一条的顺序。
  const priorityBatch = createBatchProduction(getDb(), projectId, '代理优先批次', undefined, { planningMode: 'formula' });
  const sharedPriorityBatch = createBatchProduction(getDb(), projectId, '代理优先共享批次', undefined, { planningMode: 'formula' });
  resetPreviewProxyQueueForTests(getDb());
  const queued: string[] = [];
  for (const index of [0, 1, 2, 3, 4]) {
    const filePath = path.join(mediaRoot, `queued-${index}.mp4`);
    // 尺寸和时长使内容指纹区别于本测试的其余素材。
    await video(filePath, { size: '1440x810', seconds: 1 + index * 0.2 });
    const assetId = await registerLinkedSource(getDb(), projectId, { filePath, displayName: `queued-${index}.mp4` });
    registerFormulaAssetBinding(getDb(), projectId, priorityBatch, { assetId, sourcePath: `queued-${index}.mp4`, assignDefaultCode: true });
    queued.push(assetId);
  }
  const priorityAssetId = queued[4];
  // 先用闸门拦住队列，再模拟「点开队尾项」。
  const releaseGate = holdPreviewProxyQueueForTests(getDb());
  response = await proxyRoutes.PATCH(proxyRequest(priorityBatch, { action: 'set-mode', mode: 'enabled' }), {
    params: Promise.resolve({ id: priorityBatch }),
  });
  assert.equal(response.status, 200);
  // 点开队尾项后排到待处理首位。
  await proxyRoutes.PATCH(proxyRequest(priorityBatch, { action: 'prioritize', assetId: priorityAssetId }), {
    params: Promise.resolve({ id: priorityBatch }),
  });
  // 两个批次共享已排队的素材，关闭其中一个只释放它自己的请求。
  registerFormulaAssetBinding(getDb(), projectId, sharedPriorityBatch, { assetId: priorityAssetId, sourcePath: 'shared.mp4', assignDefaultCode: true });
  await proxyRoutes.PATCH(proxyRequest(sharedPriorityBatch, { action: 'set-mode', mode: 'enabled' }), { params: Promise.resolve({ id: sharedPriorityBatch }) });
  await proxyRoutes.PATCH(proxyRequest(sharedPriorityBatch, { action: 'set-mode', mode: 'skipped' }), { params: Promise.resolve({ id: sharedPriorityBatch }) });
  const activeAssetState = async () => (await proxyRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${priorityBatch}/formula/preview-proxies?projectId=${projectId}&assetId=${priorityAssetId}`,
  ), { params: Promise.resolve({ id: priorityBatch }) })).json();
  const waitingPreview = await activeAssetState();
  assert.equal(waitingPreview.queued, true);
  assert.equal(waitingPreview.status, 'pending');
  assert.equal(waitingPreview.items, undefined, '编辑器轮询只返回当前素材');
  const queuedOrder = pendingPreviewProxyItems(getDb()).map(item => item.assetId);
  assert.equal(queuedOrder[0], priorityAssetId, '点开的素材必须排到待处理首位');
  assert.equal(queuedOrder.length, 5, '五条素材各排队一次');
  releaseGate();
  await Promise.resolve();
  assert.deepEqual(previewProxyStartedOrder(db), [priorityAssetId], '一次只领取一条代理');
  assert.deepEqual(pendingPreviewProxyItems(db).map(item => item.assetId), queuedOrder.slice(1));
  const nextAssetId = queuedOrder[4];
  const prioritized = await proxyRoutes.PATCH(proxyRequest(priorityBatch, { action: 'prioritize', assetId: nextAssetId }), {
    params: Promise.resolve({ id: priorityBatch }),
  });
  assert.equal(prioritized.status, 200);
  assert.deepEqual(previewProxyStartedOrder(db), [priorityAssetId], '优先处理不能启动第二条转码');
  const remaining = [nextAssetId, ...queuedOrder.slice(1, 4)];
  assert.deepEqual(pendingPreviewProxyItems(db).map(item => item.assetId), remaining);
  await waitForPreviewProxyQueue(getDb());
  const started = previewProxyStartedOrder(getDb());
  assert.deepEqual(started, [priorityAssetId, ...remaining], '当前代理完成后按调整后的顺序逐条生成');
  const priorityRow = getPreviewProxyRow(getDb(), projectId, priorityAssetId)!;
  assert.equal(priorityRow.status, 'ready', '被优先的素材必须完成');
  const readyPreview = await activeAssetState();
  assert.equal(readyPreview.queued, false);
  assert.equal(readyPreview.proxyReadable, true);
  const finalView = readPreviewProxyView(getDb(), projectId, priorityBatch);
  assert.equal(finalView.mode, 'enabled');
  assert.ok(finalView.counts.ready >= 1);

  response = await proxyRoutes.PATCH(proxyRequest(batchA, { action: 'set-mode', mode: 'skipped' }), {
    params: Promise.resolve({ id: batchA }),
  });
  assert.equal(response.status, 200);
  assert.equal(readPreviewProxyView(getDb(), projectId, batchA).mode, 'skipped');

  // 单条生成在跳过后仍可用。
  enqueuePreviewProxy(getDb(), projectId, smallAsset, { front: true });
  kickPreviewProxyQueue(getDb());
  await waitForPreviewProxyQueue(getDb());
  assert.equal(getPreviewProxyRow(getDb(), projectId, smallAsset)!.status, 'not_needed');

  // 通过实际浏览器上传入口追加素材，开启过的批次直接排队。
  const uploadRoute = await import('../app/api/live-mixcut/assets/import/route.ts');
  const more = path.join(mediaRoot, 'odd-upload.mov');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=1281x721:rate=25', '-t', '0.64',
    '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-y', more]);
  const upload = new FormData();
  upload.append('files', new File([fs.readFileSync(more)], 'odd-upload.mov', { type: 'video/quicktime' }));
  upload.append('sourcePaths', JSON.stringify(['odd-upload.mov']));
  const imported = await uploadRoute.POST(new NextRequest(
    `http://localhost/api/live-mixcut/assets/import?projectId=${projectId}&formulaBatchId=${priorityBatch}`,
    { method: 'POST', body: upload },
  ));
  const receipt = await imported.json() as { assetIds: string[]; errors: unknown[] };
  assert.equal(imported.status, 200);
  assert.deepEqual(receipt.errors, []);
  await waitForPreviewProxyQueue(getDb());
  const oddRow = getPreviewProxyRow(getDb(), projectId, receipt.assetIds[0]);
  assert.ok(oddRow && isProxyReadable(oddRow), oddRow?.failureReason ?? '应生成奇数尺寸素材的代理');
  assert.equal(path.dirname(oddRow.proxyPath), path.join(oddRow.sourceDirectory, 'proxy'));
  const oddProxy = await probeVideoMedia(oddRow.proxyPath);
  assert.deepEqual([oddProxy.width, oddProxy.height, oddProxy.videoCodec, oddProxy.pixelFormat, oddProxy.hasAudio],
    [1280, 720, 'h264', 'yuv420p', false]);
  assert.ok(fs.readdirSync(path.dirname(oddRow.proxyPath)).every(name => !name.endsWith('.part.mp4')));

  // 编码中途已写出半成品时，I/O 错误按各自原因失败一次，队列继续生成后续素材。
  const incidentBatch = createBatchProduction(getDb(), projectId, '代理转码故障', undefined, { planningMode: 'formula' });
  const incidents = [
    { name: '01-full-disk', seconds: 0.64, diagnostic: 'Error writing trailer: No space left on device', reason: /目标磁盘空间不足/ },
    { name: '02-read-only', seconds: 0.68, diagnostic: 'Error muxing a packet: Permission denied', reason: /目标目录只读或没有写入权限/ },
    { name: '03-input-unreadable', seconds: 0.72, diagnostic: 'Error during demuxing: Input/output error', reason: /原片不可读或已离线/ },
    { name: '04-healthy', seconds: 0.76, diagnostic: undefined, reason: undefined },
  ];
  const attempts = new Map<string, number>();
  const progressReported = Promise.withResolvers<void>();
  const releaseEncode = Promise.withResolvers<void>();
  const incidentAssets: Array<(typeof incidents)[number] & { sourcePath: string; assetId: string }> = [];
  for (const incident of incidents) {
    const directory = path.join(mediaRoot, incident.name);
    fs.mkdirSync(directory);
    const sourcePath = await video(path.join(directory, `${incident.name}.mov`), { size: '320x180', seconds: incident.seconds });
    const assetId = await registerLinkedSource(getDb(), projectId, { filePath: sourcePath });
    registerFormulaAssetBinding(getDb(), projectId, incidentBatch,
      { assetId, sourcePath: path.basename(sourcePath), assignDefaultCode: true });
    incidentAssets.push({ ...incident, sourcePath, assetId });
  }
  enqueuePreviewProxy(getDb(), projectId, incidentAssets[0].assetId, { batchId: incidentBatch, generate: {
    async encode(args, options) {
      if (args.includes('lavfi')) return; // 模拟探测通过，验证 I/O 错误不会触发硬件回退。
      const temporary = args.at(-1)!;
      if (!temporary.endsWith('.part.mp4')) return runFfmpeg(args, options);
      const sourcePath = args[args.indexOf('-i') + 1];
      const incident = incidentAssets.find(item => item.sourcePath === sourcePath)!;
      attempts.set(sourcePath, (attempts.get(sourcePath) ?? 0) + 1);
      if (incident.diagnostic) {
        fs.writeFileSync(temporary, 'incomplete mp4');
        const error = `\n${incident.diagnostic}\n[libx264 @ 000] Error initializing output stream\n`;
        options?.onStderrChunk?.(error);
        throw new Error(error);
      }
      // 成功素材走实际编码，模拟设备会话不可用时也可继续。
      if (args.includes('h264_nvenc')) throw new Error('OpenEncodeSessionEx failed: no encode device');
      assert.equal(args[args.indexOf('-progress') + 1], 'pipe:1');
      options?.onProgressSec?.(0.38);
      progressReported.resolve();
      await releaseEncode.promise;
      await runFfmpeg(args, options);
    },
  } });
  for (const incident of incidentAssets.slice(1)) {
    enqueuePreviewProxy(getDb(), projectId, incident.assetId, { batchId: incidentBatch });
  }
  await proxyRoutes.PATCH(proxyRequest(incidentBatch, { action: 'set-mode', mode: 'enabled' }),
    { params: Promise.resolve({ id: incidentBatch }) });
  try {
    await Promise.race([progressReported.promise,
      delay(10_000, undefined, { ref: false }).then(() => { throw new Error('代理未上报编码进度'); })]);
    const progressResponse = await proxyRoutes.GET(new NextRequest(
      `http://localhost/api/live-mixcut/batches/${incidentBatch}/formula/preview-proxies?projectId=${projectId}`,
    ), { params: Promise.resolve({ id: incidentBatch }) });
    const current = (await progressResponse.json()).items.find(
      (item: { assetId: string }) => item.assetId === incidentAssets[3].assetId,
    );
    assert.equal(current.status, 'generating');
    assert.equal(current.progressPercent, 50, '把真实的编码时间换算成百分比');
  } finally {
    releaseEncode.resolve();
  }
  await waitForPreviewProxyQueue(getDb());
  assert.deepEqual(previewProxyStartedOrder(getDb()).slice(-incidentAssets.length), incidentAssets.map(item => item.assetId));
  const incidentState = await proxyRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${incidentBatch}/formula/preview-proxies?projectId=${projectId}`,
  ), { params: Promise.resolve({ id: incidentBatch }) });
  const { items: incidentItems } = await incidentState.json() as {
    items: Array<{ assetId: string; status: string; failureReason: string }>;
  };
  for (const incident of incidentAssets) {
    const item = incidentItems.find(candidate => candidate.assetId === incident.assetId)!;
    if (incident.reason) {
      assert.equal(item.status, 'failed');
      assert.match(item.failureReason, incident.reason);
      assert.equal(attempts.get(incident.sourcePath), 1, '磁盘、权限和原片读取错误应只尝试一次');
      assert.deepEqual(fs.readdirSync(path.join(path.dirname(incident.sourcePath), 'proxy')), []);
    } else {
      assert.equal(item.status, 'ready', item.failureReason);
    }
  }

  // 共享预览路由也服务仅有 module4 来源的旧素材。
  const modulePath = path.join(root, 'storage', 'module4-preview.mp4');
  fs.copyFileSync(small, modulePath);
  getDb().prepare('UPDATE live_mixcut_asset_sources SET sourceKind=?, locationJson=? WHERE assetId=?')
    .run('module4', JSON.stringify({ kind: 'module4', videoJobId: 'test', shotSetId: 'set', relativePath: 'module4-preview.mp4' }), smallAsset);
  const modulePreview = await previewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/assets/${smallAsset}/preview?projectId=${projectId}`,
    { headers: { range: 'bytes=0-9' } },
  ), { params: Promise.resolve({ assetId: smallAsset }) });
  assert.equal(modulePreview.status, 206);
  assert.equal(modulePreview.headers.get('x-preview-source'), 'original');
  assert.equal((await modulePreview.arrayBuffer()).byteLength, 10);

  // 关停服务时清理当前半成品，尚未领取的任务保持待处理。
  resetPreviewProxyQueueForTests(db);
  const shutdownAssets = [...incidentAssets.map(item => item.assetId), queued[0]];
  const transcodeStarted = Promise.withResolvers<string>();
  enqueuePreviewProxy(db, projectId, shutdownAssets[0], { generate: {
    async encode(args, options) {
      if (args.includes('lavfi')) return;
      const temporary = args.at(-1)!;
      if (!temporary.endsWith('.part.mp4')) return runFfmpeg(args, options);
      const sourcePath = args[args.indexOf('-i') + 1];
      const work = runFfmpeg(['-re', '-stream_loop', '-1', '-i', sourcePath, '-an', '-f', 'null', '-'], options);
      fs.writeFileSync(temporary, 'incomplete mp4');
      transcodeStarted.resolve(temporary);
      await work;
    },
  } });
  for (const assetId of shutdownAssets) {
    updatePreviewProxyRow(db, getPreviewProxyRow(db, projectId, assetId)!.id, { status: 'pending', failureReason: null });
    enqueuePreviewProxy(db, projectId, assetId);
  }
  kickPreviewProxyQueue(db);
  const activeFile = await Promise.race([
    transcodeStarted.promise,
    delay(10_000, undefined, { ref: false }).then(() => { throw new Error('等待关停测试编码超时'); }),
  ]);
  assert.ok(fs.existsSync(activeFile));
  assert.deepEqual(await gracefulShutdown({ timeoutMs: 5_000 }), { stopped: true, pendingTasks: 0 });
  assert.deepEqual(previewProxyStartedOrder(db), [shutdownAssets[0]], '服务关停后不能领取下一条');
  assert.ok(!fs.existsSync(activeFile), '服务关停必须清理半成品');
  const reopened = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true });
  try {
    for (const assetId of shutdownAssets) {
      assert.equal(getPreviewProxyRow(reopened, projectId, assetId)?.status, 'pending');
    }
  } finally {
    reopened.close();
  }

  console.log('preview proxy: sizing/orientation, reuse, exclusion, offline, probe-free save, retry, filmstrip, queue, I/O isolation and shutdown passed');
} finally {
  resetPreviewProxyQueueForTests(db);
  closeDb();
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
