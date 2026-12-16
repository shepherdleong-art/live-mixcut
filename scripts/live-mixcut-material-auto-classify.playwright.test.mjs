// Production build + temporary data root + real SQLite/FFmpeg + controlled HTTP model.
// Covers ticket 05 in the actual folder browser: no-script analyse-all, automatic
// classification, retry, stop/late-response rejection, manual precedence and restart.
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-auto-classify-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_AUTO_CLASSIFY_EVIDENCE || 'outputs/verification/05-auto-classify');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['result.json', 'failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

function held() {
  let enter;
  let release;
  const entered = new Promise(resolve => { enter = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  return { entered, released, enter, release };
}

const behaviors = new Map();
const calls = [];
const fixtureErrors = [];
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const content = payload.messages.find(message => message.role === 'user').content;
    const prompt = typeof content === 'string'
      ? content : content.find(part => part.type === 'text')?.text ?? '';
    const sourceName = prompt.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
    const behavior = behaviors.get(sourceName) ?? {};
    if (typeof content === 'string') {
      assert(prompt.includes('这段素材没有重新抽帧'));
      assert(!prompt.includes('image_url'));
      calls.push({ kind: 'classify', sourceName });
      if (response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          folders: behavior.classifyFolders ?? [], reason: '根据已有观察补归类',
        }) } }],
      }));
      return;
    }
    const images = content.filter(part => part.type === 'image_url');
    assert(images.length > 0, '真实抽帧必须上传图片');
    assert(images.every(image => image.image_url.url.startsWith('data:image/jpeg;base64,')));
    const review = prompt.includes('这次不是看整套全片图片');
    calls.push({ kind: review ? 'review' : 'vision', sourceName, images: images.length });
    if (review) {
      // 票 03：首尾局部复核只返回复核结构。
      assert(images.length <= 50, '复核请求图片数不超过全片上限');
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          kind: 'entire', startFrame: 1, endFrame: images.length,
          startEvidence: ['首尾仍是正式内容'], endEvidence: ['首尾仍是正式内容'],
          startReason: '首帧已进入正式状态', endReason: '尾帧仍属正式内容', reason: '复核确认整段', audioUsed: false,
        }) } }],
      }));
      return;
    }
    behavior.hold?.enter();
    if (behavior.hold) await behavior.hold.released;
    if (response.destroyed) return;
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        summary: `画面观察：${sourceName}`,
        sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrames: [1],
        effectiveRange: { kind: 'entire', startFrame: 1, endFrame: images.length,
          startEvidence: ['整段正式内容'], endEvidence: ['整段正式内容'], reason: '测试素材整段可用' },
        action: {
          description: '展示产品', seen: true, kind: 'continuous',
          startFrame: 1, doneFrame: null, endFrame: images.length,
          prepFrames: null, reason: '从第一帧开始展示',
        },
        folders: behavior.folders,
      }) } }],
    }));
  } catch (error) {
    if (!response.destroyed) {
      fixtureErrors.push(error instanceof Error ? error.message : String(error));
      if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' });
      if (!response.writableEnded) response.end(JSON.stringify({ error: { message: String(error) } }));
    }
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;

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
  const env = { ...process.env };
  delete env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  delete env.CREATIVE_STUDIO_VOLC_ASR_URL;
  delete env.FINAL_EDIT_ALIGNMENT_BASE_URL;
  delete env.FINAL_EDIT_ALIGNMENT_API_KEY;
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1' },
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
async function api(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

const ffmpeg = (await import('ffmpeg-static')).default;
const generated = new Map();
function video(name, color) {
  const file = path.join(root, name);
  const result = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=96x160:r=25:d=1.1`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr);
  generated.set(name, file);
  return file;
}
const initialNames = ['IMG_自动_钩子.mp4', 'IMG_自动_空用途.mp4', 'IMG_自动_格式错.mp4', 'IMG_停止慢.mp4'];
const initialFiles = initialNames.map((name, index) => video(name, ['navy', 'orange', 'green', 'purple'][index]));
const lateName = 'IMG_人工迟到.mp4';
const lateFile = video(lateName, 'maroon');

const slowHold = held();
const lateHold = held();
behaviors.set('IMG_自动_钩子.mp4', { folders: ['promo_ending', 'hook_opening', 'promo_ending'] });
behaviors.set('IMG_自动_空用途.mp4', { folders: [] });
behaviors.set('IMG_自动_格式错.mp4', { folders: 'hook_opening', classifyFolders: ['selling_process'] });
behaviors.set('IMG_停止慢.mp4', { folders: ['experience_process'], hold: slowHold });
behaviors.set(lateName, { folders: ['hook_opening'], hold: lateHold });

let taskUrl = '';
let projectId = '';
try {
  await start();
  const provider = await api('/api/providers/script', {
    name: '本地自动归类验收', baseUrl: fixtureOrigin, apiKey: 'fixture-only',
    model: 'fixture-vision', supportsVision: true, executionScope: 'external',
  });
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
  await page.getByTestId('new-live-mixcut-product-code').fill('CLASS05');
  await page.getByTestId('new-live-mixcut-editor').fill('自动归类验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  taskUrl = page.url();
  projectId = taskUrl.split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`);
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `?projectId=${projectId}`;
  const notes = () => api(`${base}/material-notes${q}`);
  const view = () => api(`${base}/material-view${q}`);
  const folderResult = (folder = 'all') => api(`${base}/material-folders${q}&folder=${folder}`);
  const itemNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));
  const importTools = page.locator('details').filter({
    has: page.locator('summary', { hasText: '导入与分析 ·' }),
  }).first();
  const setImportToolsOpen = async open => {
    const isOpen = await importTools.evaluate(details => details.open);
    if (isOpen !== open) {
      await importTools.locator('summary').first().click();
    }
  };

  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(initialFiles);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(4);
  await page.waitForTimeout(1_800);
  assert.equal(calls.length, 0, '导入和首次刷新不得调用模型');
  await setImportToolsOpen(true);
  const aiModel = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(aiModel).toBeVisible();
  await aiModel.selectOption(provider.id);

  // 第一轮：三张图完成，一张被延迟；停止后只保留已完成项。
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await slowHold.entered;
  await expect.poll(async () => (await view()).items.filter(item => item.analysis).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('1', { timeout: 10_000 });
  await expect(page.getByRole('button', { name: '停止本次分析', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止本次分析', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('cancelled');
  slowHold.release();
  await expect.poll(async () => (await itemNamed('IMG_停止慢'))?.analysis ?? null).toBe(null);
  let saved = await notes();
  assert.equal(saved.items.find(item => item.sourceName === 'IMG_自动_钩子.mp4').folders.includes('hook_opening'), true);
  assert.equal(saved.items.find(item => item.sourceName === 'IMG_自动_格式错.mp4').classification.status, 'invalid');
  assert(saved.items.find(item => item.sourceName === 'IMG_自动_格式错.mp4').analysis, '归类格式错仍保留画面');
  assert.equal(saved.items.find(item => item.sourceName === 'IMG_停止慢.mp4').analysis, null, '迟到响应不能落库');
  await expect(page.getByTestId('material-folder-all')).toContainText('4');
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('1');
  await setImportToolsOpen(false);
  await page.getByRole('button', { name: '查看素材 IMG_自动_格式错.mp4', exact: true }).click();
  await expect(page.getByText('自动归类失败，可重试', { exact: true })).toBeVisible();
  await page.getByTestId('material-details-open').click();
  await expect(page.getByRole('heading', { name: '自动归类结果', exact: true })).toBeVisible();
  await expect(page.getByText(/自动归类失败：.*画面资料已保留/)).toBeVisible();
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, '01-stopped-and-retryable.png'), fullPage: true });

  // 重试：已有观察走文字补归类，停止项重新看画面；完成后失败标记消失。
  const beforeRetry = calls.length;
  await setImportToolsOpen(true);
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 25_000 }).toBe('completed');
  assert(calls.slice(beforeRetry).some(call => call.kind === 'classify' && call.sourceName === 'IMG_自动_格式错.mp4'));
  assert(calls.slice(beforeRetry).some(call => call.kind === 'vision' && call.sourceName === 'IMG_停止慢.mp4'));
  saved = await notes();
  assert.equal(saved.items.find(item => item.sourceName === 'IMG_自动_格式错.mp4').classification.status, 'assigned');
  assert(saved.items.find(item => item.sourceName === 'IMG_自动_格式错.mp4').folders.includes('selling_process'));
  assert(saved.items.find(item => item.sourceName === 'IMG_停止慢.mp4').analysis);
  await expect(page.getByTestId('material-folder-selling_process')).toContainText('1');

  // 人工纠正：取消自动钩子，改到痛点开头；保存后计数立即变化。
  const callsBeforeManual = calls.length;
  await setImportToolsOpen(false);
  await page.getByRole('button', { name: '查看素材 IMG_自动_钩子.mp4', exact: true }).click();
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const callsBeforeCorrection = calls.length;
  assert.equal(calls.length, callsBeforeManual, '改分类不得调用模型');
  assert.equal((await itemNamed('IMG_自动_钩子')).folders.includes('hook_opening'), false);
  assert.equal((await itemNamed('IMG_自动_钩子')).folders.includes('pain_opening'), true);
  await expect(page.getByTestId('material-folder-hook_opening')).toContainText('0');
  await expect(page.getByTestId('material-folder-pain_opening')).toContainText('1');

  // 刷新不续跑、不调用模型；文件夹与人工纠正值还在。
  const callsBeforeRefresh = calls.length;
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1_800);
  assert.equal(calls.length, callsBeforeRefresh, '刷新不自动调用模型');
  await expect(page.getByTestId('material-folder-pain_opening')).toContainText('1');

  // 一轮启动后再导入一条：本轮不暗中加入；占住响应时人工勾选，迟到 AI 不能覆盖。
  await setImportToolsOpen(true);
  await bridge.chooseFiles([lateFile]);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(5);
  const callsBeforeLate = calls.length;
  await page.waitForTimeout(1_500);
  assert.equal(calls.length, callsBeforeLate, '导入新素材仍不调用模型');
  await setImportToolsOpen(true);
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await lateHold.entered;
  await setImportToolsOpen(false);
  await page.getByRole('button', { name: `查看素材 ${lateName}`, exact: true }).click();
  await page.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  lateHold.release();
  await expect.poll(async () => (await notes()).run.state, { timeout: 25_000 }).toBe('completed');
  const late = await itemNamed('IMG_人工迟到');
  assert.deepEqual(late.folders, ['atmosphere_ending'], '运行中人工用途优先于迟到 AI');
  assert.equal(late.foldersOrigin, 'manual');
  assert.equal(late.classification.status, 'manual');
  assert(late.analysis, '人工用途不阻断本轮视觉资料落库');
  await page.screenshot({ path: path.join(evidence, '02-manual-beats-late-ai.png'), fullPage: true });

  // 重启真实服务后回读：自动、人工纠正和人工迟到选择都持久化。
  await stop();
  await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '全部素材', exact: true })).toBeVisible();
  const restarted = await view();
  const restartedHook = restarted.items.find(item => item.sources.some(source => source.sourceName === 'IMG_自动_钩子.mp4'));
  const restartedLate = restarted.items.find(item => item.sources.some(source => source.sourceName === lateName));
  assert.equal(restartedHook.folders.includes('pain_opening'), true);
  assert.equal(restartedHook.folders.includes('hook_opening'), false);
  assert.deepEqual(restartedLate.folders, ['atmosphere_ending']);
  assert.equal((await itemNamed('IMG_停止慢')).analysis !== null, true);
  await expect(page.getByTestId('material-folder-pain_opening')).toContainText('1');
  await page.getByRole('button', { name: `查看素材 ${lateName}`, exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '氛围结尾', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '钩子开头', exact: true })).not.toBeChecked();
  await page.screenshot({ path: path.join(evidence, '03-restart-readback.png'), fullPage: true });

  const allCounts = (await folderResult('all')).counts;
  const result = {
    zeroCallsOnImportRefreshFolderAndManual:
      callsBeforeCorrection === callsBeforeManual
      && callsBeforeRefresh === callsBeforeManual
      && callsBeforeLate === callsBeforeManual,
    retryKinds: calls.slice(beforeRetry).map(call => call.kind),
    folders: allCounts,
    manualLate: restartedLate.folders,
    restartedHook: restartedHook.folders,
    pageErrors,
    fixtureErrors,
  };
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log('PASS 无脚本整批分析、自动归类、失败重试、停止保留、迟到人工优先与重启回读');
} catch (error) {
  fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack : String(error)}\n\n${logs}`);
  if (page) await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
  bridge?.cleanup();
  await stop().catch(() => {});
  await new Promise(resolve => fixture.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
}
