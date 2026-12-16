// 生产构建 + 隔离数据根 + 真实 SQLite/媒体；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-preview-proxy.playwright.test.mjs。
// 覆盖批次预览代理：首次导入提示、跳过/开启、逐条状态、优先处理、
// 单条生成、失败原因与重试、原片离线仍用代理定点保存。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-preview-proxy-ui-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-preview-proxy-media-'));
const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const evidence = path.resolve(process.env.LIVE_MIXCUT_PREVIEW_EVIDENCE || 'outputs/verification/preview-proxies');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
assert.ok(fs.existsSync(path.join(buildRoot, '.next/standalone/server.js')), '请先完成 npm run build');

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function makeVideo(filePath, { size, seconds, pixelFormat = 'yuv420p' }) {
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25`,
    '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', pixelFormat, filePath], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(made.status, 0, made.stderr);
}

function makeMarkedVfr(filePath) {
  // 25 distinct grayscale markers. After frame 9 the source timeline skips three 25 fps ticks.
  const source = "nullsrc=size=320x180:rate=25,geq=lum='20+7*N':cb=128:cr=128,setpts='N+3*gte(N,10)'";
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', source, '-frames:v', '25', '-fps_mode', 'vfr',
    '-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', filePath], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(made.status, 0, made.stderr);
}

async function expectMarkedFrame(video, seconds, sourceFrame) {
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeCloseTo(seconds, 3);
  await expect.poll(async () => {
    const gray = await video.evaluate(element => {
      if (element.seeking || element.readyState < 2) return null;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context.drawImage(element, 0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[0];
    });
    if (gray === null) return Infinity;
    const frame = Math.round((gray * 219 / 255 + 16 - 20) / 7);
    return Math.abs(frame - sourceFrame);
  }).toBeLessThanOrEqual(1);
}

try {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) break; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  // 三种素材：需要代理的可变帧率 HEVC、可直接播放的 720p、竖屏。
  const largePath = path.join(mediaRoot, 'M71_展示_整体外观_抖音_无人出镜.mp4');
  const smallPath = path.join(mediaRoot, 'M72_展示_整体外观_抖音_无人出镜.mp4');
  const portraitPath = path.join(mediaRoot, 'M73_展示_整体外观_抖音_无人出镜.mp4');
  makeMarkedVfr(largePath);
  makeVideo(smallPath, { size: '1280x720', seconds: 1.2 });
  // 10 位 4:2:2 相机片在不支持硬解时会走生产构建内的 CPU 缩放表达式。
  makeVideo(portraitPath, { size: '1080x1920', seconds: 1.2, pixelFormat: 'yuv422p10le' });

  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('PROXYUI');
  await page.getByTestId('new-live-mixcut-editor').fill('代理验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const q = `projectId=${encodeURIComponent(projectId)}`;
  await api(`${base}/imports?${q}`, undefined, 'GET');

  const proxyDialog = page.getByRole('dialog', { name: '预览代理' });
  const staleRead = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const settingsUrl = origin + base + '/preview-proxies?' + q;
  const holdFirstDialogRead = async route => {
    if (route.request().method() !== 'GET' || !await proxyDialog.isVisible()) return route.continue();
    const response = await route.fetch();
    staleRead.resolve();
    await releaseRead.promise;
    await route.fulfill({ response });
    delivered.resolve();
  };
  await page.route(settingsUrl, holdFirstDialogRead);
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  const bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await bridge.chooseFiles([largePath, smallPath, portraitPath]);
  await expect.poll(async () => (await api(`${base}/material-view?${q}`, undefined, 'GET')).items.length,
    { timeout: 40_000 }).toBe(3);

  // 首次导入后自动出现「预览代理」窗口，可以先跳过。

  await expect(proxyDialog).toBeVisible({ timeout: 20_000 });
  await staleRead.promise;
  await proxyDialog.getByTestId('preview-proxy-skip').click();
  await expect.poll(async () => (await api(`${base}/preview-proxies?${q}`, undefined, 'GET')).mode)
    .toBe('skipped');
  const savedMode = proxyDialog.getByText('本批次已跳过批量代理', { exact: true });
  await expect(savedMode).toBeVisible();
  releaseRead.resolve();
  await delivered.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(savedMode).toBeVisible();
  await page.unroute(settingsUrl, holdFirstDialogRead);
  await page.screenshot({ path: path.join(evidence, '01-first-run-skipped.png'), fullPage: true });
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).click();
  await expect(proxyDialog).toHaveCount(0);

  // 追加导入不重复弹窗，且按本批次「跳过」处理。
  const tools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  if (!await tools.evaluate(element => element.open)) await tools.locator('summary').first().click();
  await bridge.chooseFiles([largePath]);
  await expect(page.getByText('本次登记 0 个原片，已存在 1 个，失败 0 个。', { exact: true })).toBeVisible();
  await expect(proxyDialog).toHaveCount(0);

  // 从素材页重新打开代理窗口，开启批量准备。
  const blockedMaterialsUrl = origin + base + '/material-view?' + q;
  const releaseMaterials = Promise.withResolvers();
  const releaseProxyRead = Promise.withResolvers();
  const proxyReadRequested = Promise.withResolvers();
  const delayMaterials = async route => { await releaseMaterials.promise; await route.continue(); };
  const delayProxyRead = async route => {
    proxyReadRequested.resolve();
    await releaseProxyRead.promise;
    await route.continue();
  };
  await page.route(blockedMaterialsUrl, delayMaterials);
  await page.route(settingsUrl, delayProxyRead);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const open = page.getByTestId('preview-proxy-open');
    await expect(open).toBeEnabled({ timeout: 10_000 });
    await open.click();
    await expect(proxyDialog).toBeVisible();
    await proxyReadRequested.promise;
    await expect(proxyDialog.getByText('正在读取预览代理状态…')).toBeVisible();
  } finally {
    releaseMaterials.resolve();
    releaseProxyRead.resolve();
    await page.unroute(blockedMaterialsUrl, delayMaterials);
    await page.unroute(settingsUrl, delayProxyRead);
  }
  await expect(proxyDialog).toContainText('本批次已跳过批量代理');
  // 默认选中的 HEVC 在代理生成前已经预加载失败。保留同一条选中素材直到生成完成。
  const inline = page.getByTestId('material-preview');
  await expect(inline).toHaveAttribute('aria-label', /^播放素材 M71_/);
  await expect.poll(() => inline.evaluate(video => Boolean(video.error))).toBe(true);
  await proxyDialog.getByTestId('preview-proxy-enable').click();
  await expect.poll(async () => (await api(`${base}/preview-proxies?${q}`, undefined, 'GET')).mode)
    .toBe('enabled');
  // 逐条状态到达：需要代理的变可用，720p 直接使用原片。
  await expect.poll(async () => {
    const state = await api(`${base}/preview-proxies?${q}`, undefined, 'GET');
    return state.counts.pending + state.counts.generating === 0;
  }, { timeout: 180_000 }).toBe(true);
  const state = await api(`${base}/preview-proxies?${q}`, undefined, 'GET');
  const portrait = state.items.find(item => item.assetName === path.basename(portraitPath));
  assert.equal(portrait?.status, 'ready', portrait?.failureReason ?? '竖屏 4:2:2 素材应生成代理');
  assert.deepEqual([portrait.width, portrait.height, portrait.proxyReadable], [720, 1280, true]);
  const batchProgress = proxyDialog.getByRole('progressbar', { name: '批次预览代理进度' });
  await expect(batchProgress).toHaveAttribute('max', '3');
  await expect(batchProgress).toHaveAttribute('value', '3');
  const directItems = state.items.filter(item => item.status === 'not_needed');
  assert(directItems.length >= 1, `720p H.264 应显示可直接使用原片：${JSON.stringify(state.items)}`);
  const readyItems = state.items.filter(item => item.status === 'ready');
  const largeAsset = readyItems.find(item => item.assetName === path.basename(largePath));
  assert(largeAsset, 'HEVC 素材应生成代理');
  // 桌面原路径登记的代理必须写在原片旁的 proxy 子目录，且只保留一份。
  for (const item of readyItems) {
    const proxies = [];
    const walk = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(absolute);
        else if (entry.name === item.proxyFileName) proxies.push(absolute);
      }
    };
    walk(mediaRoot);
    assert.equal(proxies.length, 1, `每条原片只保留一份代理：${item.proxyFileName}`);
    assert.equal(path.basename(path.dirname(proxies[0])), 'proxy', '代理必须写在 proxy 子目录');
    assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', 'media', projectId)), false, '原路径登记不复制托管副本');
  }
  await page.screenshot({ path: path.join(evidence, '02-proxies-ready.png'), fullPage: true });
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).click();

  // 不切换素材就能恢复首帧，且不会自行播放。点一次卡片后播放时间应推进。
  await expect.poll(() => inline.evaluate(video =>
    !video.error && video.readyState >= 1 && video.paused)).toBe(true);
  const firstCard = page.getByRole('button', { name: /^查看素材 M71_/ });
  const priorityResponse = page.waitForResponse(response =>
    response.url() === settingsUrl && response.request().method() === 'PATCH');
  await firstCard.click();
  await expect.poll(() => inline.evaluate(video => video.currentTime)).toBeGreaterThan(0);
  assert.equal((await priorityResponse).status(), 204, '点选无需返回整批代理状态');

  // 视频和单条状态查询同时失败时，再点同一条必须能直接重试。
  const portraitCard = page.getByRole('button', { name: /^查看素材 M73_/ });
  const portraitUrl = origin + '/api/live-mixcut/assets/' + portrait.assetId + '/preview?' + q;
  const portraitState = settingsUrl + '&assetId=' + portrait.assetId;
  await page.route(portraitUrl, route => route.fulfill({ status: 503 }), { times: 1 });
  await page.route(portraitState, route => route.fulfill({ status: 503 }), { times: 1 });
  const [check] = await Promise.all([page.waitForResponse(portraitState), portraitCard.click()]);
  assert.equal(check.status(), 503);
  await expect.poll(() => inline.evaluate(video => Boolean(video.error))).toBe(true);
  await portraitCard.click();
  await expect.poll(() => inline.evaluate(video => video.currentTime)).toBeGreaterThan(0);

  // 关闭窗口后，从素材库打开素材：时间轴缩略图来自预生成缓存，拖动不新增取帧。
  const frameRequests = [];
  page.on('request', request => {
    if (request.url().includes('/frame?')) frameRequests.push(request.url());
  });
  await firstCard.click();
  await page.getByTestId('material-details-open').click();
  const details = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(details).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('material-range-filmstrip').locator('img')).toHaveCount(8);
  await expect.poll(async () => page.getByTestId('material-range-filmstrip').locator('img')
    .evaluateAll(images => images.filter(image => image.naturalWidth > 0).length), { timeout: 30_000 }).toBe(8);
  const rangeVideo = details.getByTestId('material-range-preview');
  await expect.poll(() => rangeVideo.evaluate(video => video.readyState),
    { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  const playhead = details.getByRole('slider', { name: '预览播放头', exact: true });
  const inHandle = details.getByRole('slider', { name: '拖动有效片段入点', exact: true });
  const outHandle = details.getByRole('slider', { name: '拖动有效片段出点', exact: true });
  await playhead.press('Home');
  await expectMarkedFrame(rangeVideo, 0, 0);
  await playhead.press('Shift+ArrowRight');
  for (let step = 0; step < 4; step++) await playhead.press('ArrowRight');
  await expectMarkedFrame(rangeVideo, 0.56, 11);
  await outHandle.press('End');
  await expectMarkedFrame(rangeVideo, 1.08, 24);
  await inHandle.press('Home');
  await expectMarkedFrame(rangeVideo, 0, 0);
  await expect(page.getByTestId('material-range-filmstrip')).toBeVisible();
  const track = page.getByTestId('material-range-track');
  await track.scrollIntoViewIfNeeded();
  const bounds = await track.boundingBox();
  assert(bounds);
  for (const fraction of [0.2, 0.4, 0.6]) {
    await page.mouse.move(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * (fraction + 0.05), bounds.y + bounds.height / 2, { steps: 5 });
    await page.mouse.up();
  }
  assert.deepEqual(frameRequests, [], '拖动期间不能再发起逐点取帧');

  // 原片离线但代理仍可读：仍能播放、定点和保存。
  // 先关闭编辑器，只移走这条原片（模拟原片离线），再从素材浏览器重新进入。
  await details.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  const originalAbsolute = path.join(mediaRoot, largeAsset.assetName);
  assert.equal(fs.existsSync(originalAbsolute), true, '原片必须位于原路径');
  fs.renameSync(originalAbsolute, `${originalAbsolute}.moved`);
  await expect.poll(async () => {
    const probe = await api(`${base}/preview-proxies?${q}`, undefined, 'GET');
    return probe.items.find(item => item.assetId === largeAsset.assetId)?.originalOnline;
  }, { timeout: 20_000 }).toBe(false);
  // 刷新页面（模拟重新打开工作台），确认原片离线时代理仍能播放和保存。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^查看素材 M71_/ }).click();
  const offlinePlayer = page.getByTestId('material-preview');
  await expect(offlinePlayer).toBeVisible();
  await expect.poll(() => offlinePlayer.evaluate(video => video.readyState)).toBeGreaterThan(0);
  await page.getByTestId('material-details-open').click();
  await expect(details).toBeVisible();
  await expect(details.getByTestId('material-proxy-offline-original')).toContainText('正在使用代理 · 原片离线',
    { timeout: 20_000 });
  // 原片离线时仍能拖动把手修改草稿（只依赖已登记的原片时长，不读原片）。
  const offlineIn = page.getByRole('slider', { name: '拖动有效片段入点', exact: true });
  await expect(offlineIn).toBeEnabled({ timeout: 20_000 });
  await offlineIn.focus();
  await offlineIn.press('ArrowRight');
  await offlineIn.press('ArrowRight');
  const startCode = page.getByTestId('material-range-start-timecode');
  assert.notEqual(await startCode.textContent(), '00:00.00', '原片离线时仍能调整入点');
  await page.screenshot({ path: path.join(evidence, '03-proxy-offline.png'), fullPage: true });
  const saveButton = page.getByRole('button', { name: '保存素材说明', exact: true });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(page.getByTestId('material-details-saved')).toContainText('已保存', { timeout: 20_000 });
  const savedRange = await api(`${base}/ranges?${q}`, undefined, 'GET');
  const saved = savedRange.items.find(item => item.assetId === largeAsset.assetId)?.saved;
  assert(saved && saved.ranges[0].outUs > saved.ranges[0].inUs, '原片离线时保存的范围必须落库');
  fs.renameSync(`${originalAbsolute}.moved`, originalAbsolute);

  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(), projectId, batchId,
    items: state.items.map(item => ({ assetId: item.assetId, status: item.status, proxyFileName: item.proxyFileName })),
    savedRange: saved.ranges[0],
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('preview proxy browser: first-run prompt, skip/enable, per-item status, VFR frame alignment, filmstrip reuse, offline proxy save passed');
  bridge.cleanup();
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 15_000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  try { fs.rmSync(mediaRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录留给系统清理 */ }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录留给系统清理 */ }
}
