// 生产构建 + 临时数据根 + 真实 SQLite/媒体 + 可控画面/原声 HTTP 替身。
// 票 06：无 VO 原文件名经一轮分析形成统一原声引用；改用途不改口播事实；重启后可回读。
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'original-speech-reference-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_SPEECH_EVIDENCE || 'outputs/verification/06-original-speech');
fs.mkdirSync(evidence, { recursive: true });
for (const name of fs.readdirSync(evidence)) {
  if (name.endsWith('.png') || ['failure.txt', 'result.json', 'server.log'].includes(name)) {
    fs.rmSync(path.join(evidence, name), { force: true });
  }
}

const calls = [];
const fixtureErrors = [];
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === '/asr') {
      calls.push({ kind: 'speech' });
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'X-Api-Status-Code': '20000000',
      }).end(JSON.stringify({ result: {
        text: '来，今天很好',
        utterances: [{ words: [
          { text: '来', start_time: 1000, end_time: 1200 },
          { text: '今天', start_time: 1200, end_time: 1600 },
          { text: '很', start_time: 1600, end_time: 1800 },
          { text: '好', start_time: 1800, end_time: 2000 },
        ] }],
      } }));
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    assert(Array.isArray(content), '画面分析必须带真实抽帧图片');
    const images = content.filter(part => part.type === 'image_url');
    assert(images.length > 0);
    for (const image of images) assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
    const total = images.length;
    calls.push({ kind: 'vision', model: payload.model, images: total });
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        summary: '人物正面看镜头介绍产品',
        sellingPoints: [],
        semanticTags: [],
        qualityIssues: [],
        coverFrames: [1],
        effectiveRange: { kind: 'entire', startFrame: 1, endFrame: total, startEvidence: ['整段正式内容'], endEvidence: ['整段正式内容'], reason: '口播画面整段可用' },
        action: { description: '人物对镜头介绍产品', kind: 'continuous', startFrame: 1, endFrame: total },
        speech: { onCamera: 'yes', reason: '人物正面看镜头并开口说话' },
        folders: ['speech_opening'],
      }) } }],
    }));
  } catch (error) {
    fixtureErrors.push(error instanceof Error ? error.stack ?? error.message : String(error));
    if (!response.headersSent) response.writeHead(500);
    response.end('fixture contract failed');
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

const filename = 'IMG_20261113_120000.mp4';
const videoPath = path.join(root, filename);
const ffmpeg = (await import('ffmpeg-static')).default;
const generated = spawnSync(ffmpeg, ['-y',
  '-f', 'lavfi', '-i', 'color=0x345678:s=160x284:r=25:d=3',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', videoPath,
], { encoding: 'utf8', timeout: 20_000 });
assert.equal(generated.status, 0, generated.stderr);

try {
  await start();
  await api('/api/providers/asr', {
    baseUrl: `${fixtureOrigin}/asr`,
    apiKey: 'fixture-asr',
    enabled: true,
  }, 'PUT');
  const provider = await api('/api/providers/script', {
    name: '原始口播验收模型',
    baseUrl: fixtureOrigin,
    apiKey: 'fixture-only',
    model: 'fixture-original-speech',
    supportsVision: true,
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
  await page.getByTestId('new-live-mixcut-product-code').fill('SPEECH06');
  await page.getByTestId('new-live-mixcut-editor').fill('原始口播验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const notes = () => api(`${base}/material-notes?${q}`, undefined, 'GET');

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles([videoPath]);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(1);
  const initialNote = (await notes()).items[0];
  assert.equal(initialNote.logicalCode, 'M1');
  assert.equal(initialNote.automaticCode, true);
  assert.equal(initialNote.voiceType, 'unknown', '机内原文件名和 M1 自动编号不表达口播类型');
  assert.equal(initialNote.plannedLine, null);
  assert.equal((await view()).items[0].speechReference, null);

  await page.locator('summary').filter({ hasText: '导入与分析' }).click();
  const aiModel = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(aiModel).toBeEnabled();
  await aiModel.selectOption(provider.id);
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run?.state, { timeout: 30_000 }).toBe('completed');
  assert.equal(calls.filter(call => call.kind === 'vision').length, 1);
  assert.equal(calls.filter(call => call.kind === 'speech').length, 1);

  const savedNotes = await notes();
  const savedNote = savedNotes.items[0];
  assert.equal(savedNote.voiceType, 'yes');
  assert.equal(savedNote.voiceTypeSource, 'vision_audio');
  assert.equal(savedNote.speech?.status, 'transcribed');
  assert.equal(savedNote.speech?.text, '今天很好', '既有开头口令清洗生效');
  const savedItem = (await view()).items[0];
  const reference = savedItem.speechReference;
  assert(reference);
  assert.equal(reference.source, 'source_speech');
  assert.equal(reference.text, '今天很好');
  assert.equal(reference.actualText, '今天很好');
  assert.equal(reference.plannedLine, null);
  assert.equal(reference.inUs, 1_200_000);
  assert.equal(reference.outUs, 2_200_000);
  assert(reference.revision >= 1);
  assert.equal(reference.algorithmVersion, 'formula-material-speech-reference/1');

  await page.locator('summary').filter({ hasText: '导入与分析' }).click();
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await page.getByTestId('material-details-open').click();
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(dialog).toBeVisible();
  const speechFacts = page.getByTestId('material-speech-facts');
  await expect(speechFacts).toContainText('口播镜头');
  await expect(speechFacts).toContainText('画面观察＋真实音轨');
  await expect(page.getByTestId('material-planned-line')).toHaveText('没有预写台词');
  await expect(page.getByTestId('material-actual-speech')).toHaveText('今天很好');
  await expect(page.getByTestId('material-speech-range')).toHaveText('1.2 – 2.2 秒');
  await expect(page.getByTestId('material-speech-reference')).toHaveText('今天很好');
  await expect(speechFacts).toContainText(`来源：清洗后的实际原声 · 版本 ${reference.revision}`);
  await speechFacts.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, '01-reference-details.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();

  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存', { timeout: 30_000 });
  assert((await view()).items[0].folders.includes('pain_opening'));
  await page.getByRole('checkbox', { name: '口播开头', exact: true }).uncheck();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  const afterFolderChange = (await view()).items[0];
  assert.deepEqual(afterFolderChange.folders, ['pain_opening']);
  assert.equal(afterFolderChange.voiceType, 'yes');
  assert.deepEqual(afterFolderChange.speechReference, reference, '改用途不新增、不改写原声引用');
  assert.equal((await notes()).items[0].speech?.status, 'transcribed');
  assert.equal(calls.filter(call => call.kind === 'speech').length, 1, '改用途不重新识别原声');
  await page.screenshot({ path: path.join(evidence, '02-folder-independent.png'), fullPage: true });

  await stop();
  await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByTestId('material-folder-all').click();
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  const restartedItem = (await view()).items[0];
  assert.deepEqual(restartedItem.folders, ['pain_opening']);
  assert.deepEqual(restartedItem.speechReference, reference);
  await page.getByTestId('material-details-open').click();
  await expect(page.getByTestId('material-actual-speech')).toHaveText('今天很好');
  await expect(page.getByTestId('material-speech-range')).toHaveText('1.2 – 2.2 秒');
  await expect(page.getByTestId('material-speech-reference')).toHaveText('今天很好');
  await expect(page.getByTestId('material-speech-facts')).toContainText(`来源：清洗后的实际原声 · 版本 ${reference.revision}`);
  await page.getByTestId('material-speech-facts').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, '03-restart-readback.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    calls,
    folders: restartedItem.folders,
    voiceType: restartedItem.voiceType,
    speechReference: restartedItem.speechReference,
    restartReadback: true,
    pageErrors,
    fixtureErrors,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('original-speech-reference browser: 无 VO 原片形成实际原声引用、详情分区、改用途独立、重启回读通过');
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
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
