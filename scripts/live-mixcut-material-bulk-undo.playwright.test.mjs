// 生产构建 + 临时数据根 + 真实 SQLite/媒体 + 公开 API/浏览器界面。
// 失败与跨窗口竞争在公开批量/单条 PATCH 边界注入，数据库仍是真实事务。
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

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-bulk-undo-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_BULK_EVIDENCE || 'outputs/verification/08-bulk-undo');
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
  'G1_钩子_悬念_抖快.mp4',
  'P2_体验过程_材质_小红书.mp4',
  'IMG_0003_原始原片.mp4',
  'T4_痛点_日常.mp4',
  'A5_氛围_客厅.mp4',
];
const colors = ['blue', 'green', 'orange', 'purple', 'gray'];
const files = [];
for (const [index, filename] of filenames.entries()) {
  const file = path.join(root, filename);
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i',
    `color=${colors[index]}:s=96x160:r=25:d=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file],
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
  await page.getByTestId('new-live-mixcut-product-code').fill('BULK08');
  await page.getByTestId('new-live-mixcut-editor').fill('批量撤销验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const folderResult = (folder = 'all', query = '') =>
    api(`${base}/material-folders?${q}&folder=${folder}${query ? `&q=${encodeURIComponent(query)}` : ''}`, undefined, 'GET');
  const itemNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));
  const setFolders = async (part, folders) => {
    const item = await itemNamed(part);
    assert(item);
    return api(`${base}/material-folders?${q}`, {
      assetId: item.assetId,
      folders,
      expectedRevision: item.foldersRevision,
    }, 'PATCH');
  };
  const foldersOf = async part => (await itemNamed(part)).folders;

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(files);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(5);

  await setFolders('G1_钩子', ['hook_opening']);
  await setFolders('P2_体验过程', ['hook_opening', 'promo_ending']);
  await setFolders('IMG_0003', ['pain_opening']);
  await setFolders('T4_痛点', ['selling_process']);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible();

  // 单条自动保存也登记最近一次撤销；撤销后回到保存前值。
  await page.getByRole('button', { name: `查看素材 ${filenames[4]}`, exact: true }).click();
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await expect(page.getByTestId('material-undo')).toBeVisible();
  await page.getByTestId('material-undo').click();
  await expect(page.getByText('已撤销最近一次分类修改', { exact: true })).toBeVisible();
  await expect.poll(async () => foldersOf('A5_氛围')).toEqual([]);

  // 默认无卡片选择框、无批量栏；主动开启后才出现。
  await expect(page.getByRole('checkbox', { name: /^选择素材 / })).toHaveCount(0);
  await expect(page.getByLabel('批量分类操作')).toHaveCount(0);
  await page.getByRole('button', { name: '开启多选', exact: true }).click();
  const bulk = page.getByLabel('批量分类操作');
  await expect(bulk).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^选择素材 / })).toHaveCount(5);
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 0 条');
  await page.screenshot({ path: path.join(evidence, '01-multiselect-enabled.png'), fullPage: true });

  // 全选覆盖完整查询结果；切文件夹和搜索条件都清空选择。
  await page.getByRole('button', { name: /全选当前结果（5）/ }).click();
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 5 条');
  await expect(page.getByRole('checkbox', { name: /^选择素材 / })).toHaveCount(5);
  for (const checkbox of await page.getByRole('checkbox', { name: /^选择素材 / }).all()) {
    await expect(checkbox).toBeChecked();
  }
  await page.getByTestId('material-folder-hook_opening').click();
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 0 条');
  await expect(page.getByRole('button', { name: /全选当前结果（2）/ })).toBeVisible();
  await page.getByRole('button', { name: /全选当前结果（2）/ }).click();
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 2 条');
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  await search.fill('G1_钩子');
  await expect(page.getByRole('button', { name: /全选当前结果（1）/ })).toBeVisible();
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 0 条');
  await search.fill('');
  await expect(page.getByRole('button', { name: /全选当前结果（2）/ })).toBeVisible();

  // 混合状态弹窗；保存按最终勾选替换，只影响当前筛选中的两条，隐藏的另一文件夹不变。
  await page.getByRole('button', { name: /全选当前结果（2）/ }).click();
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await expect(dialog).toContainText('已选择 2 条素材');
  await expect(dialog).toContainText('共有用途：钩子开头');
  await expect(dialog).toContainText('混合状态：促销结尾（1/2）');
  await expect(dialog.getByRole('checkbox', { name: '钩子开头', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '促销结尾', exact: true })).not.toBeChecked();
  await dialog.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await expect(dialog.getByText(/当前为空集合/)).toBeVisible();
  await dialog.getByRole('checkbox', { name: '卖点过程验证', exact: true }).check();
  await page.screenshot({ path: path.join(evidence, '02-mixed-dialog.png'), fullPage: true });

  let releaseBatch;
  const batchHeld = new Promise(resolve => { releaseBatch = resolve; });
  let heldOnce = false;
  await page.route('**/material-folders/batch?*', async route => {
    if (route.request().method() === 'POST' && !heldOnce) {
      heldOnce = true;
      await batchHeld;
    }
    await route.continue();
  });
  await dialog.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存中…', exact: true })).toBeVisible();
  releaseBatch();
  await expect(dialog).toHaveCount(0);
  await expect(bulk).toContainText('已一次更新 2 条素材的分类。');
  await page.unroute('**/material-folders/batch?*');
  await expect.poll(async () => foldersOf('G1_钩子')).toEqual(['selling_process']);
  assert.deepEqual(await foldersOf('P2_体验过程'), ['selling_process']);
  assert.deepEqual(await foldersOf('IMG_0003'), ['pain_opening'], '其他文件夹素材没有被批量误改');
  await expect(page.getByTestId('material-batch-selected')).toHaveText('已选 0 条');
  await page.screenshot({ path: path.join(evidence, '03-batch-saved.png'), fullPage: true });

  // 批量作为一次撤销，恢复两条各自的前值。
  await page.getByTestId('material-undo').click();
  await expect(page.getByText('已撤销最近一次分类修改', { exact: true })).toBeVisible();
  await expect.poll(async () => foldersOf('G1_钩子')).toEqual(['hook_opening']);
  assert.deepEqual(await foldersOf('P2_体验过程'), ['hook_opening', 'promo_ending']);
  assert.deepEqual(await foldersOf('IMG_0003'), ['pain_opening']);

  // 失败：整批数据库不变；同一弹窗按相同最终选择重试成功。
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('checkbox', { name: `选择素材 ${filenames[0]}`, exact: true }).check();
  await page.getByRole('checkbox', { name: `选择素材 ${filenames[1]}`, exact: true }).check();
  let failOnce = true;
  await page.route('**/material-folders/batch?*', async route => {
    if (route.request().method() === 'POST' && failOnce) {
      failOnce = false;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: '注入整批失败' }),
      });
      return;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const retryDialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await retryDialog.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await retryDialog.getByRole('checkbox', { name: '体验过程验证', exact: true }).check();
  await retryDialog.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(retryDialog.getByRole('alert')).toContainText('注入整批失败');
  assert.deepEqual(await foldersOf('G1_钩子'), ['hook_opening'], '失败时数据库没有半批修改');
  assert.deepEqual(await foldersOf('P2_体验过程'), ['hook_opening', 'promo_ending']);
  await page.screenshot({ path: path.join(evidence, '04-batch-failure.png'), fullPage: true });
  await retryDialog.getByRole('button', { name: '重试保存分类', exact: true }).click();
  await expect(retryDialog).toHaveCount(0);
  await page.unroute('**/material-folders/batch?*');
  await expect.poll(async () => foldersOf('G1_钩子')).toEqual(['experience_process']);
  assert.deepEqual(await foldersOf('P2_体验过程'), ['experience_process']);

  // 其他窗口先改同一字段：撤销整批明确冲突，不覆盖外部值，也不部分恢复另一条。
  const external = await itemNamed('G1_钩子');
  await api(`${base}/material-folders?${q}`, {
    assetId: external.assetId,
    folders: ['atmosphere_ending'],
    expectedRevision: external.foldersRevision,
  }, 'PATCH');
  await page.getByTestId('material-undo').click();
  await expect(page.getByRole('alert').filter({ hasText: '跨窗口冲突' })).toContainText('无法撤销');
  assert.deepEqual(await foldersOf('G1_钩子'), ['atmosphere_ending']);
  assert.deepEqual(await foldersOf('P2_体验过程'), ['experience_process'], '冲突时不部分撤销其他素材');
  await page.screenshot({ path: path.join(evidence, '05-undo-conflict.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭冲突提示', exact: true }).click();

  // 空集合也是明确的批量结果：单条进入未分类，其他素材保持原状。
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('checkbox', { name: `选择素材 ${filenames[2]}`, exact: true }).check();
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const emptyDialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await emptyDialog.getByRole('checkbox', { name: '痛点开头', exact: true }).uncheck();
  await expect(emptyDialog.getByText(/当前为空集合/)).toBeVisible();
  await emptyDialog.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(emptyDialog).toHaveCount(0);
  await expect.poll(async () => foldersOf('IMG_0003')).toEqual([]);
  assert.deepEqual(await foldersOf('G1_钩子'), ['atmosphere_ending']);
  assert.deepEqual(await foldersOf('P2_体验过程'), ['experience_process']);
  assert.equal((await folderResult('uncategorized')).counts.uncategorized >= 2, true);
  assert.deepEqual(pageErrors, []);
  await page.screenshot({ path: path.join(evidence, '06-empty-set.png'), fullPage: true });

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    counts: (await folderResult('all')).counts,
    folders: {
      g1: await foldersOf('G1_钩子'),
      p2: await foldersOf('P2_体验过程'),
      img: await foldersOf('IMG_0003'),
    },
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('material-bulk-undo browser: 默认多选隐藏、完整结果全选、筛选清空、混合状态、事务保存、失败重试、撤销、跨窗口冲突和跨文件夹隔离通过');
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
