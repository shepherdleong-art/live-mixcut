// 生产构建 + 临时数据根 + 真实 SQLite/媒体 + 公开 API/浏览器界面。
// 不调用外部模型；失败与跨窗口竞争只在公开 PATCH 边界注入，持久化仍走真实数据层。
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { createBatchProductionVersion, updateBatchProductionStatus } from '../lib/live-mixcut/versions.ts';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-folders-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_FOLDER_EVIDENCE || 'outputs/verification/04-folders');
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
let bridge;

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root,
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

const ffmpeg = (await import('ffmpeg-static')).default;
const filenames = [
  'G1_钩子_悬念-抗造_抖快.mp4',
  'P2_体验过程_材质-布艺_小红书.mp4',
  'IMG_20261113_原始原片.mp4',
];
const files = [];
for (const [index, filename] of filenames.entries()) {
  const file = path.join(root, filename);
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i',
    `color=${['blue', 'green', 'orange'][index]}:s=96x160:r=25:d=3`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file],
  { encoding: 'utf8', timeout: 20_000 });
  assert.equal(generated.status, 0, generated.stderr);
  files.push(file);
}

try {
  await start();
  browser = await chromium.launch({
    headless: true,
    executablePath: packagedChromium,
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('FOLDERS04');
  await page.getByTestId('new-live-mixcut-editor').fill('文件夹验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const notes = () => api(`${base}/material-notes?${q}`, undefined, 'GET');
  const folderResult = (folder = 'all', query = '') =>
    api(`${base}/material-folders?${q}&folder=${folder}${query ? `&q=${encodeURIComponent(query)}` : ''}`, undefined, 'GET');
  const itemNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(files);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(3);
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[2]}`, exact: true })).toBeVisible();

  // 给原文件名也写一份有效说明，验证搜索同时覆盖原文件名与说明。
  const currentNotes = await notes();
  const p2Note = currentNotes.items.find(item => item.sourceName.includes('P2_体验过程'));
  assert(p2Note);
  await api(`${base}/material-notes?${q}`, {
    bindingId: p2Note.bindingId,
    expectedRevision: currentNotes.revision,
    expectedProfileId: p2Note.profile?.id ?? null,
    content: {
      description: '体验界面里的找车动作',
      category: '体验展示',
      sellingPoints: [],
      actions: ['点按找车'],
      speech: 'no',
      evidence: [],
    },
  }, 'PATCH');
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible();

  const folderNav = page.getByLabel('素材用途');
  const previewPanel = page.getByLabel('素材预览与所属文件夹');
  const allFolder = page.getByTestId('material-folder-all');
  await expect(allFolder).toContainText('3');
  await expect(page.getByTestId('material-folder-uncategorized')).toContainText('3');
  const navBox = await folderNav.boundingBox();
  const previewBox = await previewPanel.boundingBox();
  assert(navBox && previewBox && navBox.x < previewBox.x, '左侧文件夹、中间缩略图、右侧预览形成三栏');
  const firstCard = page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true });
  await expect(firstCard.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect(firstCard.getByRole('checkbox')).toHaveCount(0);
  const cardBox = await firstCard.boundingBox();
  assert(cardBox && cardBox.height > cardBox.width, '中间卡片保留完整竖屏比例');
  await firstCard.click();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '01-three-column.png'), fullPage: true });

  // 播放中第一次保存：让公开 PATCH 暂停，界面必须明确显示保存中，而不是冒充已保存。
  let releaseSave;
  const saveHeld = new Promise(resolve => { releaseSave = resolve; });
  let heldOnce = false;
  await page.route('**/material-folders?*', async route => {
    if (route.request().method() === 'PATCH' && !heldOnce) {
      heldOnce = true;
      await saveHeld;
    }
    await route.continue();
  });
  const preview = page.getByTestId('material-preview');
  await preview.evaluate(video => {
    video.muted = true;
    video.currentTime = 0.8;
    return video.play();
  });
  await expect.poll(async () => preview.evaluate(video => video.currentTime)).toBeGreaterThan(0.9);
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('保存中…');
  releaseSave();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.unroute('**/material-folders?*');
  assert((await itemNamed('G1_钩子')).folders.includes('hook_opening'));
  await expect.poll(async () => preview.evaluate(video => video.currentTime)).toBeGreaterThan(0.8);
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('1');
  await page.screenshot({ path: path.join(evidence, '02-playing-save.png'), fullPage: true });

  // 多用途：G1 再加促销结尾；P2 加口播开头、体验过程验证。七类相加可大于全部素材。
  await page.getByRole('checkbox', { name: '促销结尾', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const p2Card = page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true });
  await p2Card.click();
  await page.getByRole('checkbox', { name: '口播开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '体验过程验证', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const countResult = await folderResult('all');
  const sum = Object.values(countResult.counts.folders).reduce((total, value) => total + value, 0);
  assert.equal(countResult.counts.all, 3);
  assert.equal(sum, 4);
  assert(sum > countResult.counts.all, '多用途计数按身份去重，文件夹相加可以超过全部素材');
  await expect(allFolder).toContainText('3');
  await expect(page.getByTestId('material-folder-experience_process')).toContainText('1');

  // 当前文件夹搜索：原文件名、有效说明和空结果。
  await page.getByTestId('material-folder-hook_opening').click();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toBeVisible();
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  await search.fill('G1_钩子');
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toBeVisible();
  await search.fill('找车动作');
  await expect(page.getByText('当前文件夹没有匹配素材', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '03-search-empty.png'), fullPage: true });
  await search.fill('');
  await page.getByTestId('material-folder-all').click();
  await search.fill('找车动作');
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true })).toBeVisible();
  await search.fill('');
  await page.getByTestId('material-folder-hook_opening').click();

  // 播放中移出当前文件夹：卡片立即移出，当前预览和播放位置保留。
  await page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true }).click();
  await page.screenshot({ path: path.join(evidence, '04-before-move-out.png'), fullPage: true });
  const beforeMove = await page.getByTestId('material-preview').evaluate(video => video.currentTime);
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toHaveCount(0);
  await expect(page.getByText('已移出「钩子开头」，预览和播放位置保留', { exact: true })).toBeVisible();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  const afterMove = await page.getByTestId('material-preview').evaluate(video => video.currentTime);
  assert(afterMove >= Math.max(0, beforeMove - 0.2), '改分类不重置播放位置');
  await page.screenshot({ path: path.join(evidence, '05-moved-out.png'), fullPage: true });

  // 失败保留待保存意图；撤销未提交改动；再失败后重试成功。
  await page.unroute('**/material-folders?*');
  let failuresRemaining = 2;
  await page.route('**/material-folders?*', async route => {
    if (route.request().method() === 'PATCH' && failuresRemaining > 0) {
      failuresRemaining -= 1;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '注入保存失败' }) });
      return;
    }
    await route.continue();
  });
  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('保存失败');
  assert.equal((await itemNamed('G1_钩子')).folders.includes('pain_opening'), false, '失败时数据库没有冒充已保存');
  await page.getByRole('button', { name: '撤销未保存改动', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '痛点开头', exact: true })).not.toBeChecked();
  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('保存失败');
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  assert((await itemNamed('G1_钩子')).folders.includes('pain_opening'));
  await page.screenshot({ path: path.join(evidence, '06-failure-recovered.png'), fullPage: true });
  await page.unroute('**/material-folders?*');

  // 跨窗口竞争：旧 expectedRevision 请求发出前，另一个窗口先保存；界面应重读并重放本地选择。
  let conflictInjected = false;
  await page.route('**/material-folders?*', async route => {
    if (route.request().method() === 'PATCH' && !conflictInjected) {
      conflictInjected = true;
      const current = await itemNamed('G1_钩子');
      await api(`${base}/material-folders?${q}`, {
        assetId: current.assetId,
        folders: ['atmosphere_ending'],
        expectedRevision: current.foldersRevision,
      }, 'PATCH');
    }
    await route.continue();
  });
  await page.getByRole('checkbox', { name: '卖点过程验证', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const afterConflict = await itemNamed('G1_钩子');
  assert(afterConflict.folders.includes('selling_process'), '本地最后选择没有被冲突吞掉');
  assert.equal(afterConflict.folders.includes('atmosphere_ending'), false, '冲突后重放的是本地意图，不是旧请求');
  await page.unroute('**/material-folders?*');
  await page.screenshot({ path: path.join(evidence, '07-conflict-replayed.png'), fullPage: true });

  // 进入脚本只是导航，不检查审核；请求未完成时切页，保存仍继续并能在返回后读回。
  let releaseNavigationSave;
  const navigationSaveHeld = new Promise(resolve => { releaseNavigationSave = resolve; });
  let holdNavigationSave = true;
  await page.route('**/material-folders?*', async route => {
    if (route.request().method() === 'PATCH' && holdNavigationSave) {
      holdNavigationSave = false;
      await navigationSaveHeld;
    }
    await route.continue();
  });
  await page.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('保存中…');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('button', { name: '准备素材', exact: true })).toBeVisible();
  releaseNavigationSave();
  await expect.poll(async () => (await itemNamed('G1_钩子')).folders.includes('atmosphere_ending')).toBe(true);
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true }).click();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await expect(page.getByRole('checkbox', { name: '氛围结尾', exact: true })).toBeChecked();
  await page.unroute('**/material-folders?*');
  await page.screenshot({ path: path.join(evidence, '08-navigation-save.png'), fullPage: true });

  // 刷新后回读。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '促销结尾', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '痛点开头', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '卖点过程验证', exact: true })).toBeChecked();

  // 真正重启生产服务后仍能读回；没有额外模型或文件改动。
  await stop();
  await start();
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '促销结尾', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '卖点过程验证', exact: true })).toBeChecked();
  const restartResult = await folderResult('selling_process');
  assert.equal(restartResult.items.length, 1);
  assert.deepEqual(pageErrors, []);
  await page.screenshot({ path: path.join(evidence, '09-restart-readback.png'), fullPage: true });

  // 将临时批次置于「部分就绪／已锁定」，从任务页面验证真实媒体播放。
  const db = new Database(path.join(root, 'data', 'workbench.db'), { fileMustExist: true });
  try {
    createBatchProductionVersion(db, project.batchId, { copyCount: 1 });
    updateBatchProductionStatus(db, projectId, project.batchId, 'partially_completed');
  } finally {
    db.close();
  }
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByText('已锁定', { exact: true })).toBeVisible();
  await expect(p2Card).toBeEnabled();
  await p2Card.click();
  await expect(preview).toHaveAttribute('aria-label', `播放素材 ${filenames[1]}`);
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeGreaterThan(0);
  await page.getByTestId('material-expand').click();
  await expect(page.getByTestId('material-preview-large')).toBeVisible();
  await expect(page.getByTestId('material-large-dialog').getByRole('checkbox').first()).toBeDisabled();
  await page.getByTestId('material-close-large').click();
  await page.getByTestId('material-folder-uncategorized').click();
  await page.getByLabel('搜索当前文件夹').fill(filenames[2]);
  await expect(page.getByTestId('material-result-count')).toContainText('1 个匹配');
  await expect(page.getByRole('button', { name: '开启多选' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '标为废片' })).toBeDisabled();
  await expect(page.getByTestId('material-details-open')).toBeDisabled();
  await page.locator('details:not([open]) > summary').filter({ hasText: '导入与分析 ·' }).click();
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '选择文件夹', exact: true })).toBeDisabled();
  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    counts: restartResult.counts,
    finalFolders: (await itemNamed('G1_钩子')).folders,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('material-folders browser: 三栏布局、播放中保存、多用途计数、当前文件夹搜索、移出保留预览、失败撤销/重试、冲突重放、刷新与重启回读通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stop().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
}
