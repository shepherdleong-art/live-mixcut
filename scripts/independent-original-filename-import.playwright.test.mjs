// Production build + real UI + real upload API + temporary SQLite and FFmpeg media.
// No provider is configured: import and reload must not start a model call.
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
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
      ...desktopImportEnv(),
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
    executablePath: packagedChromium,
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

  const bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await bridge.expectNativePicker();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles([video]);
  await expect.poll(async () => (await api(viewUrl, undefined, 'GET')).items.length, { timeout: 20_000 }).toBe(1);
  let view = await api(viewUrl, undefined, 'GET');
  assert.match(view.items[0].sources[0].logicalCode, /^M[0-9]+$/);
  assert.equal(view.items[0].sources[0].sourceName, 'IMG_20261113_142530.mp4');
  const code = view.items[0].sources[0].logicalCode;

  const card = page.getByRole('button', { name: '查看素材 IMG_20261113_142530.mp4', exact: true });
  const inspect = async () => {
    await expect(card).toBeVisible();
    await expect(card).toContainText('画面分析未完成');
    await expect(card).toContainText('IMG_20261113_142530.mp4');
    await expect(card).not.toContainText(code);
    await card.click();
    await page.getByRole('button', { name: '片段／说明', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
    await expect(dialog).toContainText('IMG_20261113_142530.mp4');
    await expect(dialog.getByLabel('编号对应来源').locator('option:checked')).toContainText('IMG_20261113_142530.mp4');
    await expect(dialog.getByLabel('素材编号', { exact: true })).toHaveValue(code);
    await expect(dialog.getByTestId('material-speech-facts')).toContainText('类型待分析');
    await dialog.getByRole('button', { name: '关闭片段说明' }).click();
  };
  await inspect();
  await page.reload({ waitUntil: 'networkidle' });
  await inspect();
  view = await api(viewUrl, undefined, 'GET');
  assert.equal(view.items[0].sources[0].logicalCode, code);
  assert.equal(view.items[0].sources.length, 1);

  const importTools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  if (!(await importTools.evaluate(element => element.open))) await importTools.locator('summary').first().click();
  await bridge.chooseFiles([video]);
  await expect(page.getByText('本次登记 0 个原片，已存在 1 个，失败 0 个。', { exact: true })).toBeVisible({ timeout: 20_000 });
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
  bridge.cleanup();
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
