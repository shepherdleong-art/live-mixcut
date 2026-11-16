// 素材分析反馈的最小生产验收：一条成功、一条由本机假模型返回 HTTP 451。
// 不读取正式任务，不调用真实供应商。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-analysis-feedback-'));
const evidence = path.resolve('outputs/verification/analysis-feedback');
fs.mkdirSync(evidence, { recursive: true });
const successName = 'G1_展示_无人出镜.mp4';
const failedName = 'G13_道具演示_无人出镜.mp4';
let releaseFailure;
const failureGate = new Promise(resolve => { releaseFailure = resolve; });
let failureRequestCount = 0;
let failureStarted = false;
const calls = [];
const fixtureErrors = [];
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = content.find(part => part.type === 'text').text;
    const sourceName = text.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
    const total = Number(text.match(/给出 (\d+) 张图/)?.[1]);
    assert(total > 0);
    calls.push({ sourceName });
    if (sourceName === failedName) {
      failureStarted = true;
      failureRequestCount += 1;
      if (failureRequestCount === 1) await failureGate;
      response.writeHead(451, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: '上游内容审核拒绝' } }));
      return;
    }
    const answer = {
      summary: '合成产品展示', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrames: [], folders: [],
      action: { description: '产品展示', kind: 'continuous', startFrame: 1, endFrame: total },
      speech: { onCamera: 'no', reason: '无人出镜' },
    };
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed && !response.writableEnded) response.writeHead(500).end('fixture contract failed');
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

async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const owned = server;
  const exited = new Promise(resolve => owned.once('exit', resolve));
  owned.kill('SIGTERM');
  const timer = setTimeout(() => owned.kill('SIGKILL'), 15_000);
  await exited;
  clearTimeout(timer);
  assert(owned.exitCode === 0 || (process.platform === 'win32' && owned.signalCode === 'SIGTERM'));
}

try {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_VOLC_ASR_API_KEY: '', CREATIVE_STUDIO_VOLC_ASR_URL: '',
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  await expect.poll(async () => { try { return (await fetch(origin)).ok; } catch { return false; } },
    { timeout: 60_000 }).toBe(true);
  const provider = await json('/api/providers/script', {
    name: '分析反馈假模型', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-vision', supportsVision: true,
  });
  const { project } = await json('/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'ANALYSISFEEDBACK', editorName: '技术验收',
  });
  const notesUrl = `/api/live-mixcut/batches/${project.batchId}/formula/material-notes?projectId=${project.id}`;
  const notes = () => json(notesUrl, undefined, 'GET');
  const videos = [];
  for (const [name, color] of [[successName, 'navy'], [failedName, 'orange']]) {
    const file = path.join(root, name);
    const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=0.6`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(generated.status, 0, generated.stderr);
    videos.push(file);
  }

  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(`${origin}/live-mixcut/${project.id}`, { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const importTools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  const openImportTools = async () => {
    if (!await importTools.evaluate(details => details.open)) await importTools.locator('summary').first().click();
    await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeVisible();
  };
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(videos);
  await expect.poll(async () => (await notes()).items.length, { timeout: 20_000 }).toBe(2);
  await openImportTools();
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).items.find(item => item.sourceName === successName)?.analysis?.id ?? null,
    { timeout: 20_000 }).not.toBeNull();
  await expect.poll(() => failureStarted, { timeout: 20_000 }).toBe(true);

  const overall = page.getByTestId('material-analysis-overall');
  await expect(overall).toBeVisible();
  await expect(overall).toContainText('1 / 2');
  await expect(overall).toContainText('已完成 1 · 失败 0 · 进行中/待完成 1');
  await expect(overall.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
  await expect(overall.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '2');
  await importTools.locator('summary').first().click();
  await expect(importTools.locator('summary').first()).toContainText('1/2');
  await expect(page.getByRole('button', { name: `查看素材 ${successName}`, exact: true }).getByTestId('material-analysis-status'))
    .toHaveText('画面分析完成');
  await expect(page.getByRole('button', { name: `查看素材 ${failedName}`, exact: true }).getByTestId('material-analysis-status'))
    .toHaveText('画面分析未完成');

  releaseFailure();
  await expect.poll(async () => (await notes()).run.state, { timeout: 30_000 }).toBe('failed');
  await openImportTools();
  await expect(overall).toContainText('已完成 1 · 失败 1 · 待完成 0');
  await expect(overall).toContainText('HTTP 451');
  const runDetails = page.locator('details').filter({ has: page.locator('summary', { hasText: '本次分析结果' }) }).last();
  if (!await runDetails.evaluate(details => details.open)) await runDetails.locator('summary').first().click();
  await expect(runDetails).toContainText(failedName);
  await expect(runDetails).toContainText('HTTP 451');
  await page.screenshot({ path: path.join(evidence, 'failed-visible.png'), fullPage: true });
  await importTools.locator('summary').first().click();
  await expect(page.getByRole('button', { name: `查看素材 ${failedName}`, exact: true }).getByTestId('material-analysis-status'))
    .toHaveText('画面分析失败');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  const writeBlocked = page.getByRole('alert').filter({ hasText: '还不能写脚本' });
  await expect(writeBlocked).toContainText('G13');
  await expect(writeBlocked).toContainText(failedName);
  await page.screenshot({ path: path.join(evidence, 'write-gap-identified.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  const finalNotes = await notes();
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    running: { completed: 1, failed: 0, pending: 1 },
    finished: { state: finalNotes.run.state, completed: finalNotes.run.succeeded, errors: finalNotes.run.errors.length },
    successCard: '画面分析完成', failedCard: '画面分析失败', calls: calls.map(call => call.sourceName),
    pageErrors, fixtureErrors,
  }, null, 2));
  console.log('PASS production material feedback: overall progress, collapsed count, per-card success/pending/failure, HTTP 451 filename and reason');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  releaseFailure();
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
