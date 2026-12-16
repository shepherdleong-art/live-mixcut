// 票 12：生产构建 + 临时数据根 + 300 个不同内容身份的真实视频。
// 验证完整查询结果的分页浏览、全选/批量/撤销、播放器生命周期和五个视口。
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-large-library-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_LARGE_LIBRARY_EVIDENCE || 'outputs/verification/12-large-library');
fs.mkdirSync(evidence, { recursive: true });
for (const name of fs.readdirSync(evidence)) {
  if (name.endsWith('.png') || name === 'failure.txt' || name === 'result.json') fs.rmSync(path.join(evidence, name), { force: true });
}

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';
const metrics = {
  machine: {
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    memoryGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
  },
  media: { requested: 300, generated: 0 },
  viewports: ['1440x900', '1440x760', '1280x800', '2048x1075', '375x812'],
  timings: {},
  network: {},
  screenshots: [],
};

function writeResult(result) {
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ ...metrics, ...result }, null, 2));
}

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env,
      ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`production server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`production server startup timed out: ${logs}`);
}

async function stop() {
  await stopTestServer(server, origin);
  server = null;
}

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function screenshot(name) {
  await page.screenshot({ path: path.join(evidence, name), animations: 'disabled' });
  if (!metrics.screenshots.includes(name)) metrics.screenshots.push(name);
}

async function layoutSnapshot() {
  return page.evaluate(() => {
    const rootElement = document.documentElement;
    const shell = document.querySelector('[data-material-workspace="1"]');
    const browser = document.querySelector('[data-testid="material-browser"]');
    const rect = element => element ? element.getBoundingClientRect().toJSON() : null;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      documentClientWidth: rootElement.clientWidth,
      documentScrollWidth: rootElement.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      shell: rect(shell),
      browser: rect(browser),
    };
  });
}

async function assertCompleteViewport(label) {
  const layout = await layoutSnapshot();
  assert(layout.documentScrollWidth <= layout.documentClientWidth + 1,
    `${label} 出现横向溢出：${JSON.stringify(layout)}`);
  assert(layout.bodyScrollWidth <= layout.bodyClientWidth + 1,
    `${label} body 出现横向溢出：${JSON.stringify(layout)}`);
  assert(layout.shell && Math.abs(layout.shell.y) <= 1
    && Math.abs(layout.shell.y + layout.shell.height - layout.innerHeight) <= 1,
  `${label} 工作区没有铺满窗口：${JSON.stringify(layout)}`);
  assert(layout.browser && layout.browser.x >= -1 && layout.browser.x + layout.browser.width <= layout.innerWidth + 1,
    `${label} 素材区超出窗口：${JSON.stringify(layout)}`);
  return layout;
}

async function assertOutlineVisible(locator, label) {
  await locator.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(locator).toBeFocused();
  const outline = await locator.evaluate(element => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor };
  });
  assert.notEqual(outline.style, 'none', `${label} 没有可见焦点：${JSON.stringify(outline)}`);
  assert.notEqual(outline.width, '0px', `${label} 焦点轮廓宽度为 0：${JSON.stringify(outline)}`);
}

async function assertCategoryControlsAccessible(label, scope = page) {
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  for (const name of ['钩子开头', '痛点开头', '口播开头', '卖点过程验证', '体验过程验证', '促销结尾', '氛围结尾']) {
    const checkbox = scope.getByRole('checkbox', { name, exact: true }).last();
    await checkbox.scrollIntoViewIfNeeded();
    await expect(checkbox).toBeVisible();
    const box = await checkbox.boundingBox();
    assert(box && box.y >= -1 && box.y + box.height <= viewport.height + 1,
      `${label} 下「${name}」不在可访问视口：${JSON.stringify({ box, viewport })}`);
  }
}

const ffmpeg = (await import('ffmpeg-static')).default;
const files = [];
for (let index = 0; index < 300; index += 1) {
  files.push(path.join(root, `原始素材_${String(index + 1).padStart(4, '0')}_第${String(index + 1).padStart(3, '0')}条.mp4`));
}
const hex = value => (value & 0xffffff).toString(16).padStart(6, '0');
let generationCursor = 0;
async function generateOne() {
  while (true) {
    const index = generationCursor++;
    if (index >= files.length) return;
    const base = ((index + 1) * 0x9e3779) & 0xffffff;
    const accent = (((index + 1) * 0x5bd1e995) ^ 0x7f4a7c15) & 0xffffff;
    const duration = (5.8 + (index % 4) * 0.1).toFixed(2);
    const x = 4 + (index * 7) % 50;
    const y = 4 + (index * 11) % 100;
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpeg, [
        '-y', '-f', 'lavfi', '-i',
        `color=c=0x${hex(base)}:s=72x128:r=12:d=${duration},drawbox=x=${x}:y=${y}:w=18:h=12:color=0x${hex(accent)}:t=fill`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', files[index],
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      let error = '';
      child.stderr.on('data', chunk => { error += chunk; });
      child.once('error', reject);
      child.once('exit', code => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg ${index} exited ${code}: ${error.slice(-2000)}`));
      });
    });
    metrics.media.generated += 1;
  }
}
await Promise.all(Array.from({ length: Math.min(8, Math.max(2, os.cpus().length - 1)) }, generateOne));
assert.equal(files.length, 300);
assert.equal(new Set(files.map(file => fs.statSync(file).size + ':' + path.basename(file))).size, 300);

let pageErrors = [];
let bridge;
const originalRequests = [];
const thumbnailRequests = [];
const activePreviewRequests = new Set();
let maxConcurrentPreviewRequests = 0;
let networkPhase = 'setup';

async function trackResponse(request) {
  let url;
  try { url = new URL(request.url()); } catch { return; }
  const preview = url.pathname.match(/\/api\/live-mixcut\/assets\/([^/]+)\/preview$/);
  if (preview && request.resourceType() === 'media') {
    const record = { request, assetId: decodeURIComponent(preview[1]), phase: networkPhase, startedAt: Date.now() };
    originalRequests.push(record);
    activePreviewRequests.add(record);
    maxConcurrentPreviewRequests = Math.max(maxConcurrentPreviewRequests, activePreviewRequests.size);
    return;
  }
  const thumbnail = url.pathname.match(/\/api\/live-mixcut\/assets\/([^/]+)\/thumbnail$/);
  if (thumbnail && request.resourceType() === 'image') {
    thumbnailRequests.push({ assetId: decodeURIComponent(thumbnail[1]), phase: networkPhase });
  }
}

function finishPreviewRequest(request) {
  for (const record of activePreviewRequests) {
    if (record.request === request) {
      record.finishedAt = Date.now();
      activePreviewRequests.delete(record);
      return;
    }
  }
}

function networkSummary(fromIndex) {
  const requests = originalRequests.slice(fromIndex);
  return {
    previewRequestCount: requests.length,
    previewUniqueAssets: new Set(requests.map(record => record.assetId)).size,
    activePreviewAtSample: activePreviewRequests.size,
    maxConcurrentPreview: maxConcurrentPreviewRequests,
  };
}

try {
  await start();
  browser = await chromium.launch({
    headless: true,
    executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => { void trackResponse(request); });
  page.on('requestfinished', finishPreviewRequest);
  page.on('requestfailed', finishPreviewRequest);

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('LARGE12');
  await page.getByTestId('new-live-mixcut-editor').fill('300条素材验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const folderResult = (folder = 'all', query = '') =>
    api(`${base}/material-folders?${q}&folder=${folder}${query ? `&q=${encodeURIComponent(query)}` : ''}`, undefined, 'GET');

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toHaveCount(0);
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await bridge.expectNativePicker();
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  const importStarted = Date.now();
  await bridge.chooseFiles(files);
  // 首次代理选择出现在全部上传和资料刷新结束后；此时才读取这一批的 300 个内容指纹。
  const proxyDialog = page.getByRole('dialog', { name: '预览代理', exact: true });
  await expect(proxyDialog).toBeVisible({ timeout: 360_000 });
  metrics.timings.importMs = Date.now() - importStarted;
  const [proxyChoice] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname.endsWith('/formula/preview-proxies')),
    proxyDialog.getByRole('button', { name: '暂时跳过', exact: true }).click(),
  ]);
  assert.equal((await proxyChoice.json()).mode, 'skipped');
  await expect(proxyDialog.getByText('本批次已跳过批量代理', { exact: true })).toBeVisible();
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).click();
  const importedView = await view();
  assert.equal(importedView.items.length, 300);
  assert.equal(new Set(importedView.items.map(item => item.contentFingerprint)).size, 300, '300 条必须保留不同内容身份');
  metrics.media.uniqueFingerprints = 300;

  // 首屏从重新打开图库计时；只渲染当前页，且只加载视口附近缩略图。
  const cacheSession = await page.context().newCDPSession(page);
  await cacheSession.send('Network.enable');
  await cacheSession.send('Network.setCacheDisabled', { cacheDisabled: true });
  networkPhase = 'initial';
  const galleryStarted = Date.now();
  const initialNetworkStart = originalRequests.length;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await expect(page.getByTestId('material-result-count')).toContainText('300');
  const allCards = page.getByRole('button', { name: /^查看素材 / });
  await expect(allCards).toHaveCount(60);
  const firstCard = allCards.first();
  await expect(firstCard).toBeVisible();
  await expect.poll(() => firstCard.locator('img').evaluate(image =>
    image.complete && image.naturalWidth > 0)).toBe(true);
  metrics.timings.galleryReadyMs = Date.now() - galleryStarted;
  await page.waitForTimeout(700);
  metrics.network.initial = {
    ...networkSummary(initialNetworkStart),
    thumbnailUniqueAssets: new Set(thumbnailRequests.filter(record => record.phase === 'initial')
      .map(record => record.assetId)).size,
  };
  assert(metrics.network.initial.previewUniqueAssets <= 2,
    `首屏不应请求全部原片：${JSON.stringify(metrics.network.initial)}`);
  assert(metrics.network.initial.thumbnailUniqueAssets < 300,
    `首屏不应加载全部缩略图：${JSON.stringify(metrics.network.initial)}`);
  assert.equal(await page.locator('video').count(), 1, '只挂载当前预览播放器');
  assert.equal(await page.locator('[data-testid^="material-card-"] video').count(), 0, '卡片不能创建视频节点');
  await expect(page.getByTestId('material-page-status')).toContainText('第 1 / 5 页');
  await expect(page.getByTestId('material-folder-all')).toContainText('300');
  await assertOutlineVisible(page.getByTestId('material-folder-all'), '全部素材文件夹');
  await assertOutlineVisible(firstCard, '素材卡片');
  await screenshot('1440x900.png');

  // 滚动与搜索耗时使用真实 DOM；搜索覆盖完整结果并可定位最后一条。
  const scrollStarted = Date.now();
  await page.getByTestId('material-card-scroll').evaluate(async scroller => {
    scroller.scrollTop = scroller.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  metrics.timings.scrollToBottomMs = Date.now() - scrollStarted;
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  const searchStarted = Date.now();
  const [lastMatch] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/formula/material-folders') && url.searchParams.get('q') === '第300条';
    }),
    search.fill('第300条'),
  ]);
  assert(lastMatch.ok(), `搜索失败：HTTP ${lastMatch.status()}`);
  assert.equal((await lastMatch.json()).total, 1, '查询结果必须覆盖所有五页');
  await expect(page.getByTestId('material-result-count')).toContainText('1 个匹配');
  await expect(page.getByRole('button', { name: /第300条/ })).toBeVisible();
  metrics.timings.searchLastMs = Date.now() - searchStarted;
  await expect(page.getByTestId('material-page-status')).toHaveCount(0);
  await search.fill('');
  await expect(page.getByTestId('material-result-count')).toContainText('300 段');

  // 跨页方向键导航和最后一条：位置、按钮及页码同步。
  const pageSwitchStarted = Date.now();
  await page.getByTestId('material-page-next').click();
  await expect(page.getByTestId('material-page-status')).toContainText('第 2 / 5 页');
  metrics.timings.pageSwitchMs = Date.now() - pageSwitchStarted;
  const firstPageTwoCard = allCards.first();
  await firstPageTwoCard.click();
  await expect(page.getByTestId('material-position')).toHaveText('61 / 300');
  const stage = page.getByTestId('material-preview-stage');
  await stage.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('material-position')).toHaveText('60 / 300');
  await expect(page.getByTestId('material-page-status')).toContainText('第 1 / 5 页');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('material-position')).toHaveText('61 / 300');
  await expect(page.getByTestId('material-page-status')).toContainText('第 2 / 5 页');

  await page.getByTestId('material-page-last').click();
  await expect(page.getByTestId('material-page-status')).toContainText('第 5 / 5 页');
  const lastCard = page.getByRole('button', { name: /查看素材 原始素材_0300_第300条.mp4/ });
  await lastCard.scrollIntoViewIfNeeded();
  await expect(lastCard).toBeVisible();
  await lastCard.click();
  await expect(page.getByTestId('material-position')).toHaveText('300 / 300');
  await expect(page.getByTestId('material-next')).toBeDisabled();
  await expect(page.getByTestId('material-prev')).toBeEnabled();
  await stage.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('material-position')).toHaveText('299 / 300');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('material-position')).toHaveText('300 / 300');

  // 单条分类；分类保存不重建播放器，也不让列表跳回顶部。
  await page.getByTestId('material-preview').evaluate(async video => {
    video.dataset.playbackProbe = 'last-song';
    video.muted = true;
    await video.play();
  });
  const lastVideo = page.getByTestId('material-preview');
  const lastVideoElement = await lastVideo.elementHandle();
  const lastBeforeCategory = await lastVideo.evaluate(video => video.currentTime);
  const pageFiveScrollBefore = await page.getByTestId('material-card-scroll').evaluate(element => element.scrollTop);
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const lastAfterCategory = await lastVideo.evaluate(video => ({
    time: video.currentTime,
    probe: video.dataset.playbackProbe,
  }));
  assert.equal(lastAfterCategory.probe, 'last-song');
  assert(lastAfterCategory.time >= lastBeforeCategory - .2, '分类保存不应重置播放位置');
  assert(await lastVideo.evaluate((video, previous) => video === previous, lastVideoElement),
    '分类保存不应重建播放器节点');
  const pageFiveScrollAfter = await page.getByTestId('material-card-scroll').evaluate(element => element.scrollTop);
  assert(Math.abs(pageFiveScrollAfter - pageFiveScrollBefore) <= 2,
    `分类保存不应改变滚动位置：${pageFiveScrollBefore} → ${pageFiveScrollAfter}`);
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('1');
  await screenshot('last-item-category.png');

  // 多文件夹浏览后返回，保留页与滚动位置。
  await page.getByTestId('material-folder-hook_opening').click();
  await expect(page.getByTestId('material-result-count')).toContainText('1 段');
  await expect(lastCard).toBeVisible();
  await page.getByTestId('material-folder-all').click();
  await expect(page.getByTestId('material-result-count')).toContainText('300 段');
  await expect(page.getByTestId('material-page-status')).toContainText('第 5 / 5 页');

  // 长时间切换只保留一个播放器；旧请求必须有界并最终释放。
  await page.getByTestId('material-page-first').click();
  const switchStart = originalRequests.length;
  const pageCards = page.getByRole('button', { name: /^查看素材 / });
  for (let index = 1; index < 25; index += 1) {
    await pageCards.nth(index).click();
    await page.waitForTimeout(25);
  }
  await page.waitForTimeout(1200);
  metrics.network.longSwitch = networkSummary(switchStart);
  assert.equal(await page.locator('video').count(), 1, '长时间切换后仍只有一个播放器');
  assert(metrics.network.longSwitch.activePreviewAtSample <= 2,
    `长时间切换后媒体请求仍在累积：${JSON.stringify(metrics.network.longSwitch)}`);
  assert(metrics.network.longSwitch.maxConcurrentPreview <= 4,
    `并发媒体请求应有界：${JSON.stringify(metrics.network.longSwitch)}`);

  // 暂停并测试窗口失焦停播；编辑文字不会触发视频快捷键。
  await page.getByTestId('material-preview').evaluate(video => video.pause());
  await page.getByTestId('material-preview').evaluate(video => { video.dataset.shortcutProbe = 'guard'; });
  const guardedSource = await page.getByTestId('material-preview').getAttribute('src');
  await search.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(search).toHaveValue(' ');
  await expect(page.getByTestId('material-preview')).toHaveAttribute('src', guardedSource);
  assert.equal(await page.getByTestId('material-preview').evaluate(video => video.dataset.shortcutProbe), 'guard');
  await search.fill('');
  await page.getByTestId('material-preview').evaluate(async video => { video.muted = true; await video.play(); });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(() => page.getByTestId('material-preview').evaluate(video => video.paused)).toBe(true);

  // 播放中把完整 300 条筛选结果一次改为同一用途，再按同一批撤销。
  const firstPageButton = page.getByTestId('material-page-first');
  if (await firstPageButton.isEnabled()) await firstPageButton.click();
  await expect(page.getByTestId('material-page-status')).toContainText('第 1 / 5 页');
  await pageCards.first().click();
  await page.getByTestId('material-preview').evaluate(async video => {
    video.dataset.playbackProbe = 'bulk-300';
    video.muted = true;
    await video.play();
  });
  const bulkVideo = page.getByTestId('material-preview');
  const bulkVideoElement = await bulkVideo.elementHandle();
  await page.getByRole('button', { name: '开启多选', exact: true }).click();
  await page.getByRole('button', { name: /全选当前结果（300）/ }).click();
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 300 条');
  assert.equal(await page.getByRole('checkbox', { name: /^选择素材 / }).count(), 60,
    '视图只渲染当前页，但全选语义覆盖完整结果');
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const batchDialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await expect(batchDialog).toContainText('已选择 300 条素材');
  await batchDialog.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  await batchDialog.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(batchDialog).toHaveCount(0);
  await expect(page.getByText('已一次更新 300 条素材的分类。', { exact: true })).toBeVisible();
  await expect(page.getByTestId('material-folder-all')).toContainText('300');
  await expect(page.getByTestId('material-folder-atmosphere_ending')).toContainText('300');
  await expect(page.getByTestId('material-folder-uncategorized')).toContainText('0');
  let result = await folderResult('all');
  assert.equal(result.counts.all, 300);
  assert.equal(result.counts.folders.atmosphere_ending, 300);
  assert.equal(result.counts.uncategorized, 0);
  result = await folderResult('atmosphere_ending');
  assert.equal(result.total, 300, '批量修改命中完整筛选结果，而不是当前页');
  const bulkAfter = await bulkVideo.evaluate(video => ({
    time: video.currentTime,
    probe: video.dataset.playbackProbe,
    paused: video.paused,
  }));
  assert.equal(bulkAfter.probe, 'bulk-300');
  assert.equal(bulkAfter.paused, false);
  assert(await bulkVideo.evaluate((video, previous) => video === previous, bulkVideoElement));
  await screenshot('batch-300-saved.png');

  await page.getByTestId('material-undo').click();
  await expect(page.getByText('已撤销最近一次分类修改', { exact: true })).toBeVisible();
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('1');
  await expect(page.getByTestId('material-folder-uncategorized')).toContainText('299');
  await expect(page.getByTestId('material-folder-atmosphere_ending')).toContainText('0');
  result = await folderResult('all');
  assert.equal(result.counts.folders.hook_opening, 1);
  assert.equal(result.counts.uncategorized, 299);
  assert.equal(result.counts.folders.atmosphere_ending, 0);
  await expect.poll(() => bulkVideo.evaluate(video => video.currentTime)).toBeGreaterThan(bulkAfter.time - .3);
  await page.getByRole('button', { name: '退出多选', exact: true }).click();

  // 桌面三种高度：画面完整、分类可达、播放器保持，无横向溢出。
  for (const [width, height, name] of [
    [1440, 760, '1440x760.png'],
    [1280, 800, '1280x800.png'],
    [2048, 1075, '2048x1075.png'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await assertCompleteViewport(`${width}×${height}`);
    await assertCategoryControlsAccessible(`${width}×${height}`);
    await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
    await screenshot(name);
    if (name === '1440x760.png') {
      await page.getByTestId('material-expand').click();
      const largeDialog = page.getByTestId('material-large-dialog');
      await expect(largeDialog).toBeVisible();
      await assertCategoryControlsAccessible('1440×760 大预览', largeDialog);
      await screenshot('1440x760-large.png');
      await page.getByTestId('material-close-large').click();
    }
  }

  // 375×812：窄屏分区切换后返回同一页与滚动位置，随后打开预览验证分类和焦点。
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(350);
  await assertCompleteViewport('375×812');
  if (await firstPageButton.isEnabled()) await firstPageButton.click();
  await expect(page.getByTestId('material-page-status')).toContainText('第 1 / 5 页');
  await page.getByTestId('material-page-next').click();
  await expect(page.getByTestId('material-page-status')).toContainText('第 2 / 5 页');
  await page.waitForTimeout(100);
  await page.getByTestId('material-card-scroll').evaluate(scroller => { scroller.scrollTop = 420; });
  const mobileAllScroll = await page.getByTestId('material-card-scroll').evaluate(scroller => scroller.scrollTop);
  await page.getByTestId('material-folder-hook_opening').click();
  await expect(page.getByTestId('material-result-count')).toContainText('1 段');
  await page.getByTestId('material-folder-all').click();
  await expect(page.getByTestId('material-result-count')).toContainText('300 段');
  await expect(page.getByTestId('material-page-status')).toContainText('第 2 / 5 页');
  await expect.poll(() => page.getByTestId('material-card-scroll').evaluate(scroller => scroller.scrollTop))
    .toBeGreaterThanOrEqual(mobileAllScroll - 2);
  const mobileRestoredScroll = await page.getByTestId('material-card-scroll').evaluate(scroller => scroller.scrollTop);
  await page.getByRole('button', { name: /^查看素材 / }).nth(5).click();
  await expect(page.getByTestId('material-preview-panel')).toBeVisible();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await assertCategoryControlsAccessible('375×812 预览');
  await assertOutlineVisible(page.getByTestId('material-preview-stage'), '375×812 播放器');
  const category = page.getByRole('checkbox', { name: '钩子开头', exact: true });
  await category.focus();
  const categoryOutline = await category.evaluate(input => {
    const style = getComputedStyle(input.closest('label'));
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  assert.notEqual(categoryOutline.style, 'none', '分类控件没有可见焦点');
  await screenshot('375x812.png');

  await page.getByRole('button', { name: '关闭素材预览', exact: true }).click();
  await expect(page.locator('video')).toHaveCount(0);
  await expect.poll(() => page.getByTestId('material-card-scroll').evaluate(scroller => scroller.scrollTop))
    .toBeGreaterThanOrEqual(mobileRestoredScroll - 2);

  // 窄屏弹出批量分类：可读名称、焦点和主要操作均可到达。
  await page.getByRole('button', { name: '开启多选', exact: true }).click();
  await page.getByRole('checkbox', { name: /^选择素材 / }).first().check();
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const mobileDialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await expect(mobileDialog).toBeVisible();
  await expect(mobileDialog).toContainText('已选择 1 条素材');
  const dialogClose = mobileDialog.getByRole('button', { name: '关闭批量调整', exact: true });
  await expect(dialogClose).toBeFocused();
  await assertOutlineVisible(dialogClose, '批量弹窗关闭按钮');
  await screenshot('375x812-batch-dialog.png');
  await mobileDialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '退出多选', exact: true }).click();
  const finalLayout = await assertCompleteViewport('375×812 列表');
  await screenshot('375x812-gallery.png');

  // 回到桌面离开素材步骤：卸载播放器，不留下播放中的旧实例。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(250);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.locator('video')).toHaveCount(0);

  assert.deepEqual(pageErrors, []);
  assert(originalRequests.every(record => record.startedAt >= 0));
  assert(originalRequests.some(record => record.finishedAt), '应实际完成媒体请求');
  metrics.player = {
    finalActiveVideoCount: await page.locator('video').count(),
    cardVideoCount: await page.locator('[data-testid^="material-card-"] video').count(),
    longSwitchMaxConcurrent: metrics.network.longSwitch.maxConcurrentPreview,
  };
  metrics.viewportResults = {
    mobileRestoredPage: '2 / 5',
    mobileAllScroll,
    mobileRestoredScroll,
    finalHorizontalOverflow: finalLayout.documentScrollWidth - finalLayout.documentClientWidth,
  };
  writeResult({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    importedItems: importedView.items.length,
    uniqueFingerprints: new Set(importedView.items.map(item => item.contentFingerprint)).size,
    mediaFileCount: files.length,
    pageSize: 60,
    finalFolderCounts: result.counts,
  });
  console.log('large-library browser: 300 条不同身份导入、完整结果分页/搜索/全选/批量/撤销、媒体有界、焦点与五视口通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), animations: 'disabled' }).catch(() => {});
  }
  writeResult({ passedAt: null, error: error?.stack ?? String(error), pageErrors });
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stop().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
}
