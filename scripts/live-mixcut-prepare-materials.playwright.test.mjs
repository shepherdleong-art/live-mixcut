// Ticket 01 production UI acceptance: prepare materials uses native desktop
// selection only; the web view exposes no upload controls and keeps existing
// material work available.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-materials-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_PREPARE_EVIDENCE || 'outputs/verification/prepare-materials');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
assert(fs.existsSync(path.join(buildRoot, '.next/standalone/server.js')), '请先运行 npm run build');
const ffmpeg = (await import('ffmpeg-static')).default;
const socket = net.createServer();
await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env, ...desktopImportEnv(),
      LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`服务启动超时: ${logs}`);
}

async function api(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function makeVideo(file, color, seconds = 0.8) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=96x128:r=25:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(made.status, 0, made.stderr);
  return file;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function snapshot(directory) {
  const rows = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else rows.push([path.relative(directory, absolute), fs.lstatSync(absolute).size, fs.statSync(absolute).mtimeMs]);
    }
  };
  walk(directory);
  return rows;
}

async function createTask() {
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill(`PREP${Date.now() % 100000}`);
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`);
  return { projectId, batchId: project.batchId, base: `/api/live-mixcut/batches/${project.batchId}/formula`, q: `?projectId=${projectId}` };
}

async function openImportTools() {
  const tools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  await tools.waitFor();
  if (!await tools.evaluate(element => element.open)) await tools.locator('summary').first().click();
  return tools;
}

try {
  await start();
  browser = await chromium.launch({ headless: true, executablePath: process.env.T01_BROWSER || packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  page.on('request', request => {
    if (request.method() !== 'GET') requests.push({ method: request.method(), url: request.url() });
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  const { projectId, batchId, base, q } = await createTask();
  const tools = await openImportTools();

  // 1. Web view: no upload controls, clear desktop guidance, no browser upload requests.
  await expect(tools.getByText('网页版不提供上传；请在桌面端添加实拍视频', { exact: false })).toBeVisible();
  for (const label of ['选择实拍视频', '选择实拍文件夹', '选择实拍视频并托管复制', '选择实拍文件夹并托管复制']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }
  await expect(page.getByText('托管复制', { exact: false })).toHaveCount(0);
  await expect(page.getByText('256 MiB', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '选择文件夹', exact: true })).toHaveCount(0);
  await expect(page.getByText('还没有实拍素材', { exact: true })).toBeVisible();
  await expect(page.getByTestId('material-empty')).toContainText('请在桌面端打开工作台登记原片');
  assert.equal(requests.some(request => request.method === 'POST' && request.url.includes('/assets/import')), false);
  await page.screenshot({ path: path.join(evidence, 'web-empty-no-upload.png'), fullPage: true });

  // 2. Desktop bridge: show native buttons, not copy controls; cancelled selection changes nothing.
  const bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await openImportTools();
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '选择文件夹', exact: true })).toBeEnabled();
  await expect(page.getByText('托管复制', { exact: false })).toHaveCount(0);
  for (const label of ['选择实拍视频', '选择实拍文件夹', '选择实拍视频并托管复制', '选择实拍文件夹并托管复制']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }
  await expect(page.getByText('256 MiB', { exact: false })).toHaveCount(0);
  await expect(page.getByTestId('material-empty')).toContainText('选择视频');
  await expect(tools.locator('input[type=file]')).toHaveCount(0);
  await page.screenshot({ path: path.join(evidence, 'desktop-empty.png'), fullPage: true });
  await bridge.cancelFiles();
  await expect(page.getByText(/本次登记/)).toHaveCount(0);
  assert.equal((await api(`${base}/materials${q}`, undefined, 'GET')).bindings.length, 0, '取消文件选择不改动素材');
  await bridge.cancelFolder();
  assert.equal((await api(`${base}/materials${q}`, undefined, 'GET')).bindings.length, 0, '取消文件夹选择不改动素材');

  // 3. Desktop folder import: nested files, proxy/partial exclusion, progress, frozen input, no writes.
  const mediaRoot = path.join(root, 'media-folder');
  const rawA = makeVideo(path.join(mediaRoot, 'A机', 'top.mp4'), 'red');
  const rawNested = makeVideo(path.join(mediaRoot, 'A机', 'sub', 'nested.mp4'), 'blue');
  makeVideo(path.join(mediaRoot, 'A机', 'proxy', 'top_proxy.mp4'), 'green');
  makeVideo(path.join(mediaRoot, 'A机', 'sub', 'nested_proxy-abcd1234.mp4'), 'yellow');
  makeVideo(path.join(mediaRoot, 'A机', 'unfinished_proxy.mp4'), 'white');
  fs.writeFileSync(path.join(mediaRoot, 'A机', 'partial.part.mp4'), 'partial');
  const before = snapshot(mediaRoot);
  const hashes = new Map([rawA, rawNested].map(file => [file, sha256(file)]));
  await bridge.pickFolder(path.join(mediaRoot, 'A机'));
  await expect.poll(async () => (await api(`${base}/material-view${q}`)).items.length, { timeout: 30_000 }).toBe(2);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length, { timeout: 30_000 }).toBe(2);
  const firstView = await api(`${base}/material-view${q}`);
  assert.deepEqual(firstView.items.flatMap(item => item.sources).map(source => source.sourceName).sort(), ['nested.mp4', 'top.mp4']);
  assert.equal(firstView.items.every(item => item.sources.every(source => source.available)), true);
  assert.deepEqual(snapshot(mediaRoot), before, '文件夹登记不写入原片目录');
  for (const [file, hash] of hashes) assert.equal(sha256(file), hash, '原片内容未变');
  const managed = path.join(root, 'storage', 'live-mixcut', 'media', projectId);
  assert.equal(fs.existsSync(managed), false, '文件夹登记不创建托管副本');
  await expect(page.getByRole('dialog', { name: '预览代理' })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(evidence, 'desktop-folder-first-run.png'), fullPage: true });
  await page.getByRole('dialog', { name: '预览代理' }).getByTestId('preview-proxy-skip').click();
  await expect(page.getByRole('dialog', { name: '预览代理' }).getByText('本批次已跳过批量代理', { exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '预览代理' }).getByRole('button', { name: '关闭预览代理窗口' }).click();
  await openImportTools();
  await expect(page.getByText('本次登记 2 个原片，已存在 0 个，失败 0 个。', { exact: true })).toBeVisible();
  assert(bridge.issuedRequests.some(request => request.kind === 'folder' && request.names.length === 2),
    '逐条桌面登记请求可见');

  // 4. Duplicate path skip, same-size different content, partial failure, stop and retry.
  await bridge.pickFiles([rawA]);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length).toBe(2);
  await expect(page.getByText('本次登记 0 个原片，已存在 1 个，失败 0 个。', { exact: true })).toBeVisible();

  const baseBytes = Buffer.concat([fs.readFileSync(rawA), Buffer.alloc(256 * 1024)]);
  const sameSizeA = path.join(mediaRoot, '同大小甲.mp4');
  const sameSizeB = path.join(mediaRoot, '同大小乙.mp4');
  fs.writeFileSync(sameSizeA, baseBytes);
  const changed = Buffer.from(baseBytes); changed[Math.floor(changed.length / 2)] ^= 1;
  fs.writeFileSync(sameSizeB, changed);
  await bridge.pickFiles([sameSizeA, sameSizeB]);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length, { timeout: 30_000 }).toBe(4);
  const sameSizeView = await api(`${base}/material-view${q}`);
  assert.equal(new Set(sameSizeView.items.flatMap(item => item.sources).filter(source => ['同大小甲.mp4', '同大小乙.mp4'].includes(source.sourceName)).map(source => source.assetId)).size, 2, '同大小不同镜头分别保留');
  assert.equal(fs.existsSync(managed), false, '文件登记不创建托管副本');

  const bad = path.join(mediaRoot, '坏文件.mp4');
  fs.writeFileSync(bad, '');
  const good = makeVideo(path.join(mediaRoot, '后续正常.mp4'), 'magenta');
  await bridge.pickFiles([bad, good]);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length, { timeout: 30_000 }).toBe(5);
  await expect(page.getByText('本次登记 1 个原片，已存在 0 个，失败 1 个。', { exact: true })).toBeVisible();
  await expect(page.getByText('坏文件.mp4：', { exact: false })).toBeVisible();
  await expect(page.getByText('后续正常.mp4', { exact: true })).toBeVisible();
  const bindableBefore = (await api(`${base}/materials${q}`)).bindings.length;
  await bridge.pickFiles([bad, good]);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length).toBe(bindableBefore);
  await expect(page.getByText('本次登记 0 个原片，已存在 1 个，失败 1 个。', { exact: true })).toBeVisible();

  const slower = makeVideo(path.join(mediaRoot, '停止甲.mp4'), 'cyan');
  const stopped = makeVideo(path.join(mediaRoot, '停止乙.mp4'), 'orange');
  bridge.setImportDelay(700);
  let secondStarted = false;
  await bridge.pickFiles([slower, stopped], {
    notify: {
      started: (_requestId, index) => { if (index === 1) secondStarted = true; },
    },
  });
  await expect.poll(() => secondStarted, { timeout: 15_000 }).toBe(true);
  await expect(page.getByRole('button', { name: '停止本次导入', exact: true })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: '停止本次导入', exact: true }).click();
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length, { timeout: 30_000 }).toBe(bindableBefore + 1);
  await expect(page.getByRole('button', { name: '停止本次导入', exact: true })).toHaveCount(0, { timeout: 20_000 });
  bridge.setImportDelay(0);
  const afterStop = (await api(`${base}/materials${q}`)).bindings.length;
  await openImportTools();
  await bridge.pickFiles([slower, stopped]);
  await expect.poll(async () => (await api(`${base}/materials${q}`)).bindings.length, { timeout: 30_000 }).toBe(afterStop + 1);
  await expect(page.getByText('本次登记 1 个原片，已存在 1 个，失败 0 个。', { exact: true })).toBeVisible();

  // 5. Existing material browsing, classification and effective ranges still work in the web app.
  const view = await api(`${base}/material-view${q}`);
  assert(view.items.length >= 7);
  const url = page.url();
  await page.close();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => requests.push({ method: request.method(), url: request.url() }));
  await page.goto(url, { waitUntil: 'networkidle' });
  const webTools = await openImportTools();
  await expect(webTools.locator('input[type=file]')).toHaveCount(0);
  await expect(webTools.getByRole('button', { name: '分析素材', exact: true })).toBeVisible();
  await webTools.locator('summary').first().click();
  const firstCard = page.getByRole('button', { name: /^查看素材 / }).first();
  await firstCard.click();
  await expect(page.getByTestId('material-preview-panel')).toBeVisible();
  const category = page.getByLabel('所属文件夹', { exact: true }).getByLabel('钩子开头', { exact: true });
  await category.check();
  await expect.poll(async () => {
    const latest = await api(`${base}/material-view${q}`);
    return latest.items.some(item => item.folders.includes('hook_opening'));
  }).toBe(true);
  await page.getByTestId('material-details-open').click();
  const details = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(details).toBeVisible({ timeout: 20_000 });
  await expect(details.getByRole('button', { name: '使用全片', exact: false })).toBeEnabled({ timeout: 20_000 });
  await details.getByRole('button', { name: '使用全片', exact: false }).click();
  await expect(details.getByTestId('material-details-saved')).toContainText('已设为使用全片');
  await details.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'web-existing-material.png'), fullPage: true });

  assert.equal(requests.some(r => r.method === 'POST' && r.url.includes('/assets/import')), false);
  assert.equal(fs.existsSync(managed), false);
  for (const [file, hash] of hashes) assert.equal(sha256(file), hash);
  assert.deepEqual(errors, [], '页面没有未处理异常');
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    projectId, batchId, clipsImported: (await api(`${base}/material-view${q}`)).items.length,
    originalFilesUnchanged: true, managedCopyCreated: false, browserUploadRequests: 0,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  bridge.cleanup();
  console.log('prepare-materials: 桌面原生文件/文件夹、取消、去重、同大小异内容、坏文件、停止重试、首次代理提示和网页版素材管理通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\n\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (page) await page.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (server) await stopTestServer(server, origin).catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
}
