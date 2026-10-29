// Production UI + public APIs + controlled external HTTP provider only.
// Run after npm run build. SQLite, files, probes and frame extraction stay real.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import sharp from 'sharp';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-material-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_ANALYSIS_EVIDENCE || 'outputs/verification/04-analysis');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
const calls = [];
const fixtureErrors = [];
let hold = '';
let failVision = false;
const held = [];
const release = () => { while (held.length) held.shift()(); };
const fixture = http.createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const prompt = typeof content === 'string' ? JSON.parse(content) : content.find(part => part.type === 'text').text;
    const kind = typeof content !== 'string' ? 'vision' : prompt.kind === 'material_names' ? 'filename' : 'columns';
    let answer;
    if (kind === 'columns') {
      assert.equal(prompt.kind, 'scripts');
      answer = { mapping: [{ sheetId: prompt.sheet.id, headerRow: 1, columns: {
        序号: 1, 平台: 2, 镜头数: 3, '预估时长(s)': 4, '画面分镜(逻辑镜号组合)': 5, 脚本文案: 6,
      } }] };
    } else if (kind === 'filename') {
      answer = { items: prompt.items.map(item => ({ bindingId: item.bindingId, content: {
        description: item.filename, category: '', sellingPoints: [], actions: [], speech: 'unknown',
        evidence: [{ field: 'description', source: 'filename', quote: item.filename }], conflicts: [],
      } })) };
    } else {
      const ranges = JSON.parse(prompt.match(/场景区间 (\[.*?\])（总时长/)[1]);
      const images = content.filter(part => part.type === 'image_url');
      assert(images.length > 0);
      for (const image of images) {
        assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
        assert.equal((await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
      }
      answer = { summary: `${payload.model} 实际画面`, sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        scenes: ranges.map(range => ({ ...range, description: '合成色块展示', labels: [], qualityScore: 1 })),
        usableRanges: ranges.map(range => ({ ...range, qualityScore: 1 })),
      };
    }
    calls.push({ kind, model: payload.model, items: kind === 'filename' ? prompt.items.map(item => item.filename) : undefined,
      images: kind === 'vision' ? content.filter(part => part.type === 'image_url').length : undefined });
    if (hold === kind) await new Promise(resolve => { held.push(resolve); });
    if (kind === 'vision' && failVision) {
      response.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: '429 fixture rate limit' } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    response.writeHead(500).end('fixture contract failed');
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
async function start() {
  server = spawn(process.execPath, ['server.js'], { cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`production server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('production server startup timed out');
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
async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}
const workbook = new ExcelJS.Workbook();
workbook.addWorksheet('识别工作表').addRows([
  ['ID', '渠道', '镜数', '秒数', '镜头', '文案'],
  [1, '本地验收', 1, 3, 'G1', '第一行原表文案。'],
  [2, '本地验收', 1, 3, 'P7', '第二行原表文案。'],
]);
const bookBytes = Buffer.from(await workbook.xlsx.writeBuffer());
const ffmpeg = (await import('ffmpeg-static')).default;
const videos = [];
for (const [filename, color] of [['G1_正面.mp4', 'blue'], ['P7_细节.mp4', 'green']]) {
  const file = path.join(root, filename);
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=96x128:r=24:d=1.5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(generated.status, 0, generated.stderr);
  videos.push(file);
}
try {
  await start();
  const providerA = await json('/api/providers/script', { name: '验收模型 A', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-a', supportsVision: true });
  const providerB = await json('/api/providers/script', { name: '验收模型 B', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-b', supportsVision: true });
  browser = await chromium.launch({ headless: true, executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
  page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('ANALYSIS04');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `?projectId=${projectId}`;
  const notes = () => json(`${base}/material-notes${q}`);
  const inputs = () => json(`${base}/imports${q}`);
  await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeEnabled();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(videos);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(2);
  await page.getByRole('radio', { name: '根据文件名整理', exact: true }).check();
  await page.getByLabel('文件名整理模型', { exact: true }).selectOption(providerA.id);
  assert.equal(calls.length, 0, 'import and model selection cannot start AI');
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(calls.length, 0, 'refresh cannot start AI');

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeEnabled();
  await page.getByLabel('选择脚本表', { exact: true }).setInputFiles({ name: '需识别.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bookBytes });
  await expect.poll(async () => (await inputs()).drafts.length).toBe(1);
  await expect(page.getByLabel('表格识别模型', { exact: true })).toBeEnabled();
  await page.getByLabel('表格识别模型', { exact: true }).selectOption(providerA.id);
  assert.equal(calls.length, 0, 'spreadsheet import and model change cannot start AI');
  hold = 'columns';
  await page.getByRole('button', { name: '用 AI 识别表头', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.kind === 'columns').length).toBe(1);
  await page.getByLabel('表格识别模型', { exact: true }).selectOption(providerB.id);
  await expect.poll(async () => (await inputs()).drafts[0].extraction.state).toBe('failed');
  hold = ''; release();
  await page.getByRole('button', { name: '重新用 AI 识别', exact: true }).click();
  await expect.poll(async () => (await inputs()).drafts[0].extraction.state).toBe('completed');
  assert.equal((await inputs()).drafts[0].extraction.providerId, providerB.id);
  await page.getByRole('button', { name: '修改脚本 1', exact: true }).click();
  await page.getByRole('textbox', { name: '脚本文案', exact: true }).fill('人工修订保留的脚本。');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'table-recognition.png'), fullPage: true });
  await page.getByRole('button', { name: '确认导入 2 条', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择脚本 2', exact: true }).uncheck();
  await page.getByRole('radio', { name: '不加音乐', exact: true }).check();
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await page.getByRole('radio', { name: '根据文件名整理', exact: true }).check();
  await page.getByLabel('文件名整理模型', { exact: true }).selectOption(providerA.id);
  await page.getByRole('button', { name: /开始整理（1 项待整理）/ }).click();
  await expect.poll(async () => (await notes()).run.state).toBe('completed');
  let saved = await notes();
  assert.deepEqual(calls.find(call => call.kind === 'filename').items, ['G1_正面.mp4'], 'only selected script sources are sent');
  assert.equal(saved.items.find(item => item.logicalCode === 'P7').profile, null);
  assert.equal(saved.items.find(item => item.logicalCode === 'G1').analysis, null);
  await page.getByRole('button', { name: '修改说明', exact: true }).first().click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工说明始终保留。');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  const manualId = (await notes()).items.find(item => item.logicalCode === 'G1').profile.id;
  await page.getByRole('radio', { name: '分析视频画面', exact: true }).check();
  await page.getByLabel('画面分析模型', { exact: true }).selectOption(providerA.id);
  const beforeVisual = calls.length;
  hold = 'vision';
  await page.getByRole('button', { name: /分析画面（1 项待分析）/ }).click();
  await expect.poll(() => calls.length).toBe(beforeVisual + 1);
  await expect(page.getByRole('button', { name: '停止本次分析', exact: true })).toBeVisible();
  await page.getByLabel('画面分析模型', { exact: true }).selectOption(providerB.id);
  await expect.poll(async () => (await notes()).run.state).toBe('cancelled');
  hold = ''; release();
  await expect.poll(async () => (await notes()).items.find(item => item.logicalCode === 'G1').analysis).toBe(null);
  assert.equal(calls.length, beforeVisual + 1, 'model switching cancels without automatically starting the next model');
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(calls.length, beforeVisual + 1, 'refresh retains cancellation without starting analysis');
  await page.getByLabel('画面分析模型', { exact: true }).selectOption(providerB.id);
  failVision = true;
  await page.getByRole('button', { name: /分析画面（1 项待分析）/ }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('failed');
  await expect(page.getByText(/HTTP 429.*上游限流/).first()).toBeVisible();
  failVision = false;
  await page.getByRole('button', { name: /分析画面（1 项待分析）/ }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('completed');
  saved = await notes();
  const current = saved.items.find(item => item.logicalCode === 'G1');
  assert(current.analysis.usableOutUs > current.analysis.usableInUs);
  assert.equal(current.profile.id, manualId);
  assert.equal(current.profile.content.description, '人工说明始终保留。');
  assert.equal(saved.items.find(item => item.logicalCode === 'P7').analysis, null);
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');
  await expect(page.getByText(/本次分析完成：已保存 1 \/ 1 项/).first()).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'material-understanding.png'), fullPage: true });
  const callCount = calls.length;
  await stop(); await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  const reopened = await notes();
  assert.equal(reopened.items.find(item => item.logicalCode === 'G1').analysis.id, current.analysis.id);
  assert.equal(reopened.items.find(item => item.logicalCode === 'G1').profile.id, manualId);
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');
  assert.equal(calls.length, callCount, 'restart and reads do not start AI');
  assert.deepEqual(errors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({ projectId, batchId: project.batchId,
    calls, manualProfileId: manualId, analysisId: current.analysis.id, restartReadback: true, pageErrors: errors, fixtureErrors }, null, 2));
  console.log('production material analysis UI passed: explicit filename/video/table, scope, cancel/late, failure/retry, manual protection and restart');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
  }
  throw error;
} finally {
  hold = ''; release();
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
