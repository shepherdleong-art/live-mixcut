// Production build + real UI + real upload API + temporary SQLite and FFmpeg media.
// No provider is configured: import and reload must not start a model call.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-original-filename-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_ORIGINAL_FILENAME_EVIDENCE
  || 'outputs/verification/03-original-filename-import');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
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
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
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
    try {
      if ((await fetch(origin)).ok) return;
    } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`production server startup timed out: ${logs}`);
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const owned = server;
  owned.kill('SIGTERM');
  await new Promise(resolve => {
    const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15_000);
    owned.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  assert.equal(owned.exitCode, 0);
}

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

const video = path.join(root, 'IMG_20261113_142530.mp4');
const ffmpeg = (await import('ffmpeg-static')).default;
const generated = spawnSync(ffmpeg, [
  '-y', '-f', 'lavfi', '-i', 'color=red:s=96x128:r=24:d=1.2',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video,
], { encoding: 'utf8', timeout: 20_000 });
assert.equal(generated.status, 0, generated.stderr);
const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(video)).digest('hex');

try {
  await start();
  browser = await chromium.launch({
    headless: true,
    executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell'),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  const modelRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/v1\/chat\/completions|\/asr(?:\?|$)/.test(request.url())) modelRequests.push(request.url());
  });

  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('ORIGINAL03UI');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const viewUrl = `/api/live-mixcut/batches/${project.batchId}/formula/material-view?projectId=${projectId}`;

  await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeEnabled();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(video);
  await expect.poll(async () => (await api(viewUrl, undefined, 'GET')).items.length, { timeout: 20_000 }).toBe(1);
  let view = await api(viewUrl, undefined, 'GET');
  assert.match(view.items[0].sources[0].logicalCode, /^M[0-9]+$/);
  assert.equal(view.items[0].sources[0].sourceName, 'IMG_20261113_142530.mp4');
  const code = view.items[0].sources[0].logicalCode;

  const row = page.getByRole('row').filter({ hasText: 'IMG_20261113_142530.mp4' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('尚未分析');
  await expect(row).toContainText('IMG_20261113_142530.mp4');
  await expect(row).not.toContainText(code, { timeout: 2_000 });
  await row.click();
  const aside = page.locator('aside');
  await expect(aside).toContainText('原文件名：IMG_20261113_142530.mp4');
  await expect(aside).toContainText('来源：IMG_20261113_142530.mp4');
  await expect(aside).toContainText(`软件编号：${code}`);
  await expect(aside).toContainText('非口播镜头');

  await page.reload({ waitUntil: 'networkidle' });
  const reopened = page.getByRole('row').filter({ hasText: 'IMG_20261113_142530.mp4' });
  await expect(reopened).toBeVisible();
  await reopened.click();
  await expect(page.locator('aside')).toContainText(`软件编号：${code}`);
  view = await api(viewUrl, undefined, 'GET');
  assert.equal(view.items[0].sources[0].logicalCode, code);
  assert.equal(view.items[0].sources.length, 1);

  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(video);
  await expect(page.getByText(/已存在 1 个/)).toBeVisible({ timeout: 20_000 });
  view = await api(viewUrl, undefined, 'GET');
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].sources.length, 1);
  assert.equal(view.items[0].sources[0].logicalCode, code);
  assert.equal(errors.length, 0, errors.join('\n'));
  assert.deepEqual(modelRequests, [], '导入、浏览和重载不得发起模型调用');
  assert.equal(fs.existsSync(video), true, '原文件仍在原路径');
  assert.equal(fs.statSync(video).size > 0, true);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(video)).digest('hex'), beforeHash, '原文件内容未改变');

  await page.screenshot({ path: path.join(evidence, 'original-filename-import.png'), fullPage: true });
  fs.writeFileSync(path.join(evidence, 'original-filename-import.json'), JSON.stringify({
    projectId, batchId: project.batchId, code, sourceName: view.items[0].sources[0].sourceName,
    sourcePath: view.items[0].sources[0].sourcePath, itemCount: view.items.length,
    sourceCount: view.items[0].sources.length, originalFileUnchanged: true, modelRequests,
  }, null, 2));
  console.log(`independent-original-filename-import: 浏览器导入 ${code}，详情显示原文件名/来源/软件编号，重载与重复导入稳定`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => undefined);
  }
  fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? `${error.stack}\n` : String(error)}\n${logs}`);
  throw error;
} finally {
  if (browser) await browser.close();
  await stop();
  fs.rmSync(root, { recursive: true, force: true });
}
