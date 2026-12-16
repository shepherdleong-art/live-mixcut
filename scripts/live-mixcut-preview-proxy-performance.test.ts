import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 整体验收：后台仍在生成其他素材时，用户操作不等待后台转码。
 *
 * 对比空闲与后台繁忙两种状态下：
 * - 保存人工片段的响应耗时；
 * - 打开已就绪素材到首帧的耗时。
 * 同时确认保存期间没有访问原片、没有启动 FFprobe/FFmpeg、没有重新读取整批素材。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-perf-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proxy-perf-media-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const previewRoutes = await import('../app/api/live-mixcut/assets/[assetId]/preview/route.ts');
const proxyRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/preview-proxies/route.ts');
const detailsRoute = await import('../app/api/live-mixcut/batches/[id]/formula/material-details/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
assert.equal(getDb().name, path.join(root, 'data', 'workbench.db'));
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerLinkedSource } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { getPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
const { holdPreviewProxyQueueForTests, resetPreviewProxyQueueForTests, waitForPreviewProxyQueue }
  = await import('../lib/live-mixcut/preview-proxy/queue.ts');

const US = 1_000_000;
let projectId = '';
let batchId = '';

async function video(filePath: string, seconds: number) {
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25',
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
}

async function saveViaRoute(assetId: string, inUs: number, outUs: number) {
  const item = readFormulaMaterialView(getDb(), projectId, batchId, { assetId }).items[0];
  const response = await detailsRoute.PATCH(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batchId}/formula/material-details?projectId=${projectId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetId,
        range: { expectedRevision: item.range?.revision ?? 0, inUs, outUs },
      }),
    },
  ), { params: Promise.resolve({ id: batchId }) });
  const body = await response.json() as { message?: string; view?: { items: unknown[] } };
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function timeFirstByte(assetId: string): Promise<number> {
  const started = performance.now();
  const response = await previewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/assets/${assetId}/preview?projectId=${projectId}`,
  ), { params: Promise.resolve({ assetId }) });
  assert.equal(response.status, 200);
  const first = await response.body!.getReader().read();
  assert(first.value && first.value.byteLength > 0);
  return performance.now() - started;
}

try {
  const project = (await (await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'PROXYPERF', editorName: '性能验收' }),
  }))).json()) as unknown as { project: { id: string } };
  projectId = project.project.id;
  batchId = createBatchProduction(getDb(), projectId, '性能批次', undefined, { planningMode: 'formula' });

  const readyPath = await video(path.join(mediaRoot, 'ready.mp4'), 1.2);
  const readyAsset = await registerLinkedSource(getDb(), projectId, { filePath: readyPath, displayName: 'ready.mp4' });
  registerFormulaAssetBinding(getDb(), projectId, batchId, { assetId: readyAsset, sourcePath: 'ready.mp4', assignDefaultCode: true });
  await proxyRoutes.PATCH(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batchId}/formula/preview-proxies?projectId=${projectId}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate', assetId: readyAsset }) },
  ), { params: Promise.resolve({ id: batchId }) });
  await waitForPreviewProxyQueue(getDb());
  assert.equal(getPreviewProxyRow(getDb(), projectId, readyAsset)!.status, 'ready');

  // 空闲：保存 + 打开首帧。
  const idleSaveStarted = performance.now();
  const idleSaved = await saveViaRoute(readyAsset, 100_000, 700_000);
  const idleSaveMs = performance.now() - idleSaveStarted;
  // 响应只带本次素材，不重建整批视图。
  assert.equal(idleSaved.view!.items.length, 1, '保存响应只应携带本次素材');
  const idleFirstFrameMs = await timeFirstByte(readyAsset);

  // 保存期间：不打开原片、不算指纹、不启动 FFprobe/FFmpeg。
  const { processLifecycle } = await import('../lib/process-lifecycle.ts');
  const mediaProcessesBefore = processLifecycle.ffmpegProcesses.size;
  let originalReads = 0;
  const originalRead = fs.readFileSync;
  const originalOpen = fs.openSync;
  const originalCreateReadStream = fs.createReadStream;
  const isSource = (value: unknown): boolean => typeof value === 'string'
    && path.resolve(value) === path.resolve(readyPath);
  fs.readFileSync = ((file: unknown, ...rest: unknown[]) => {
    if (isSource(file)) originalReads += 1;
    return (originalRead as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync;
  fs.openSync = ((file: unknown, ...rest: unknown[]) => {
    if (isSource(file)) originalReads += 1;
    return (originalOpen as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.openSync;
  fs.createReadStream = ((file: unknown, ...rest: unknown[]) => {
    if (isSource(file)) originalReads += 1;
    return (originalCreateReadStream as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.createReadStream;
  try {
    await saveViaRoute(readyAsset, 150_000, 750_000);
  } finally {
    fs.readFileSync = originalRead;
    fs.openSync = originalOpen;
    fs.createReadStream = originalCreateReadStream;
  }
  assert.equal(originalReads, 0, '保存期间不能打开或读取原片');
  assert.equal(processLifecycle.ffmpegProcesses.size, mediaProcessesBefore, '保存期间不能启动 FFprobe/FFmpeg');

  // 后台繁忙：另起几条 4K 素材持续编码，再测同一素材的保存与首帧。
  const busyAssets: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const busyPath = await video(path.join(mediaRoot, `busy-${index}.mp4`), 2.4 + index * 0.3);
    const assetId = await registerLinkedSource(getDb(), projectId, { filePath: busyPath, displayName: `busy-${index}.mp4` });
    registerFormulaAssetBinding(getDb(), projectId, batchId, { assetId, sourcePath: `busy-${index}.mp4`, assignDefaultCode: true });
    busyAssets.push(assetId);
  }
  const releaseGate = holdPreviewProxyQueueForTests(getDb());
  await proxyRoutes.PATCH(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batchId}/formula/preview-proxies?projectId=${projectId}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-mode', mode: 'enabled' }) },
  ), { params: Promise.resolve({ id: batchId }) });
  releaseGate();
  // 等后台真的开始编码。
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline
    && !busyAssets.some(assetId => getPreviewProxyRow(getDb(), projectId, assetId)?.status === 'generating')) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert(busyAssets.some(assetId => getPreviewProxyRow(getDb(), projectId, assetId)?.status === 'generating'),
    '后台必须仍在生成其他素材');

  const busySaveStarted = performance.now();
  await saveViaRoute(readyAsset, 200_000, 800_000);
  const busySaveMs = performance.now() - busySaveStarted;
  const busyFirstFrameMs = await timeFirstByte(readyAsset);
  const stillBusy = busyAssets.some(assetId =>
    ['generating', 'pending'].includes(getPreviewProxyRow(getDb(), projectId, assetId)?.status ?? ''));
  await waitForPreviewProxyQueue(getDb());

  // 记录到验收目录，供人工对照规格里的诊断基线。
  const evidence = path.resolve('outputs/verification/preview-proxies');
  fs.mkdirSync(evidence, { recursive: true });
  const report = {
    passedAt: new Date().toISOString(),
    idle: { saveMs: Math.round(idleSaveMs), firstFrameMs: Math.round(idleFirstFrameMs) },
    busy: { saveMs: Math.round(busySaveMs), firstFrameMs: Math.round(busyFirstFrameMs), backgroundStillEncoding: stillBusy },
  };
  fs.writeFileSync(path.join(evidence, 'performance.json'), JSON.stringify(report, null, 2));

  // 用户操作不应等待后台转码：保存保持在同一条数量级，不被 4K 转码拖慢到秒级。
  assert.ok(busySaveMs < Math.max(1_500, idleSaveMs * 4),
    `后台生成时保存不应被拖慢：空闲 ${idleSaveMs.toFixed(0)}ms，繁忙 ${busySaveMs.toFixed(0)}ms`);
  assert.ok(busyFirstFrameMs < Math.max(2_000, idleFirstFrameMs * 4),
    `后台生成时打开首帧不应被拖慢：空闲 ${idleFirstFrameMs.toFixed(0)}ms，繁忙 ${busyFirstFrameMs.toFixed(0)}ms`);
  console.log(`preview proxy performance: idle save ${Math.round(idleSaveMs)}ms / first frame ${Math.round(idleFirstFrameMs)}ms; `
    + `busy save ${Math.round(busySaveMs)}ms / first frame ${Math.round(busyFirstFrameMs)}ms`);
} finally {
  resetPreviewProxyQueueForTests(getDb());
  closeDb();
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
