/**
 * 工单 06 的端到端补验（T6 的界面部分）。
 *
 * 在**真实数据根的副本**上跑生产界面：批次 3 全选 10 条 → 点「只选可生成的 1 条」
 * → 只剩脚本 04 → 另点「生成」→ 只开工一次、只建脚本 04 的成片。
 *
 * 用法：
 *   npm run build
 *   node scripts/pukin-batch3-e2e-generate.playwright.test.mjs "<数据根副本>"
 *
 * 副本由真实数据根复制（workbench.db + storage 里的缩略图/预览缓存）；
 * 原片仍走 G:\ 的链接来源，不复制、不改写。**不使用任何真实 Key、不出网**：
 * 副本里的配音供应商和原声识别都被指到本机 HTTPS 替身，替身只回固定音频/固定台词。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import ffmpeg from 'ffmpeg-static';

const dataRoot = process.argv[2];
if (!dataRoot) throw new Error('缺少数据根副本目录');
const dbFile = path.join(dataRoot, 'data', 'workbench.db');
assert.ok(fs.existsSync(dbFile), `副本里没有 data/workbench.db：${dataRoot}`);
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');

const evidence = path.resolve('outputs/verification/15-batch3-generate');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png', 'result.json']) fs.rmSync(path.join(evidence, name), { force: true });

const PROJECT_ID = '8c77d886-e71a-4fc7-aa84-455d17fd3752';
const BATCH_ID = '70184a87-fc95-4f67-b660-bc220f02f799';

/** 本机 HTTPS 替身：配音返回固定 WAV，识别返回固定台词。 */
function createFixture() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pukin-fixture-cert-'));
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  const openssl = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'openssl']
    .find(candidate => candidate === 'openssl' ? true : fs.existsSync(candidate));
  const generated = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-keyout', keyPath, '-out', certPath, '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(generated.status, 0, generated.stderr);

  const wavPath = path.join(certDir, 'fixture-tts.wav');
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(made.status, 0, made.stderr);
  const wav = fs.readFileSync(wavPath);

  const calls = [];
  const server = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
    async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      calls.push({ url: request.url, method: request.method });
      if (request.url?.includes('/tts/') || request.url === '/api/v3/tts/unidirectional') {
        // 豆包流式接口：分块 JSON + base64 音频。
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write(JSON.stringify({ code: 0, data: wav.toString('base64') }));
        response.end();
        return;
      }
      if (request.url === '/asr' || request.url?.includes('recognize')) {
        response.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' })
          .end(JSON.stringify({ result: { text: '固定替身台词。',
            utterances: [{ words: [{ text: '固定替身台词', start_time: 200, end_time: 900 }] }] } }));
        return;
      }
      // OpenAI 兼容对齐/转写替身。
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ text: '固定替身台词。', words: [{ word: '固定替身台词', start: 0.2, end: 0.9 }] }));
    });
  return { server, wavPath, calls, certDir, body: body => body };
}

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let fixture;
let fixtureOrigin;
let server;
let browser;
let page;
let logs = '';

function requestCount() {
  const db = new Database(dbFile, { readonly: true });
  try {
    return (db.prepare('SELECT count(*) AS n FROM live_mixcut_formula_generation_requests WHERE batchId=?')
      .get(BATCH_ID)).n;
  } finally { db.close(); }
}

function generationOutputs() {
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare(`SELECT o.scriptNumber,o.copyIndex,o.planId FROM live_mixcut_formula_generation_outputs o
      JOIN live_mixcut_formula_generation_requests r ON r.id=o.requestId
      WHERE r.batchId=? ORDER BY o.scriptNumber,o.copyIndex`).all(BATCH_ID);
  } finally { db.close(); }
}

/** 把副本里的供应商指向本机替身（只改副本，不碰真实库）。 */
function pointProvidersAtFixture() {
  const db = new Database(dbFile);
  try {
    db.prepare(`UPDATE final_edit_tts_providers SET baseUrl=?,apiKey='fixture-key',keyEnv='',enabled=1
      WHERE id='doubao-seed-tts-2'`).run(fixtureOrigin);
    db.prepare(`UPDATE final_edit_tts_providers SET enabled=0 WHERE id<>'doubao-seed-tts-2'`).run();
    db.prepare(`UPDATE live_mixcut_asr_providers SET baseUrl=?,apiKey='fixture-key',keyEnv='' WHERE id='volc-flash-asr'`)
      .run(`${fixtureOrigin}/asr`);
    const providers = db.prepare('SELECT id,name,baseUrl,apiKey,keyEnv,model FROM final_edit_tts_providers').all();
    console.log('副本里的配音供应商：', JSON.stringify(providers.map(item => ({ id: item.id, baseUrl: item.baseUrl }))));
  } finally { db.close(); }
}

try {
  fixture = createFixture();
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', resolve));
  fixtureOrigin = `https://127.0.0.1:${fixture.server.address().port}`;
  pointProvidersAtFixture();

  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: dataRoot,
      CREATIVE_STUDIO_DATA_ROOT: dataRoot,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      // 替身是自签证书：只让本进程信任这张临时证书，不放宽全局校验。
      NODE_EXTRA_CA_CERTS: path.join(fixture.certDir, 'cert.pem'),
      CREATIVE_STUDIO_VOLC_ASR_API_KEY: 'fixture-key',
      CREATIVE_STUDIO_VOLC_ASR_URL: `${fixtureOrigin}/asr`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs.slice(-2000)}`);
    try { if ((await fetch(origin)).ok) break; } catch { /* 启动中 */ }
    if (Date.now() > deadline) throw new Error(`启动超时: ${logs.slice(-2000)}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  assert.equal(requestCount(), 0, '副本起点应当还没有生成请求');

  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto(`${origin}/live-mixcut/${PROJECT_ID}`, { waitUntil: 'networkidle' });
  const batchOverview = page.getByRole('button', { name: '批次概览', exact: true });
  if (await batchOverview.getAttribute('aria-expanded') === 'false') await batchOverview.click();
  await page.getByText('批次 3', { exact: true }).first().click();
  await page.getByTestId('material-menu-status').click();
  await expect(page.getByTestId('material-readiness')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('material-readiness-count-all')).toContainText('128');
  await expect(page.getByTestId('material-readiness-count-pending')).toContainText('18');
  await page.screenshot({ path: path.join(evidence, '01-batch3-readiness.png'), fullPage: true });

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 10 条', { timeout: 30_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('有缺口 9 条');
  await expect(page.getByTestId('settings-readiness')).toContainText('11 段');
  await page.screenshot({ path: path.join(evidence, '02-all-selected.png'), fullPage: true });

  await page.getByTestId('settings-only-ready').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条', { timeout: 30_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await expect(page.getByTestId('settings-readiness')).not.toContainText('有缺口');
  const selectedNumbers = await page.evaluate(() => [...document.querySelectorAll('table tbody tr')]
    .map(row => row.querySelector('td')?.textContent?.trim()).filter(Boolean));
  assert.deepEqual(selectedNumbers, ['4'], `只选可生成后应只剩脚本 04，实际 ${JSON.stringify(selectedNumbers)}`);
  await page.screenshot({ path: path.join(evidence, '03-only-ready-04.png'), fullPage: true });

  assert.equal(requestCount(), 0, '点「只选可生成」不创建生成请求');
  assert.equal(generationOutputs().length, 0, '点「只选可生成」不开工');

  // 选配音音色（指向本机替身）。
  const provider = page.getByLabel('公式配音供应商', { exact: true });
  if (!(await provider.inputValue())) {
    const options = await provider.locator('option:not([disabled])').evaluateAll(items =>
      items.map(item => item.value).filter(Boolean));
    assert(options.length, '副本里没有可用的配音供应商');
    await provider.selectOption(options[0]);
  }
  await expect(page.getByLabel('公式配音音色', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(evidence, '03b-voice-chosen.png'), fullPage: true });

  // 另点「生成」：只为脚本 04 开工一次。
  const generateButton = page.getByRole('button', { name: '生成', exact: true });
  await expect(generateButton).toBeEnabled({ timeout: 30_000 });
  await generateButton.click();
  // 「已开始制作」会同时出现在状态提示和只读说明里；取第一条即可。
  await expect(page.getByText(/已开始制作/).first()).toBeVisible({ timeout: 90_000 });
  await expect.poll(requestCount, { timeout: 30_000 }).toBe(1);
  const outputs = generationOutputs();
  assert.deepEqual(outputs.map(output => `${output.scriptNumber}#${output.copyIndex}`), ['4#1'],
    `应只为脚本 04 开工，实际 ${JSON.stringify(outputs)}`);
  await page.screenshot({ path: path.join(evidence, '04-generated.png'), fullPage: true });

  // 刷新/重试不重复开工。
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(requestCount(), 1, '刷新后仍只有一个生成请求');
  assert.equal(generationOutputs().length, 1, '刷新后仍只有一条成片');
  assert.deepEqual(pageErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    dataRoot, projectId: PROJECT_ID, batchId: BATCH_ID,
    requests: requestCount(),
    outputs: generationOutputs().map(output => `${output.scriptNumber}#${output.copyIndex}`),
    fixtureCalls: fixture.calls.length,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('batch3 generate e2e (local fixture): 10 selected → only-ready keeps 04 → 生成 creates exactly one request for 4#1');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs.slice(-4000)}`);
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
  if (fixture?.server.listening) await new Promise(resolve => fixture.server.close(resolve));
}
