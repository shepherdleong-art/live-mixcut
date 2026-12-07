// Production UI + real HTTP settings + SQLite + process restart. No model calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-ai-settings-browser-'));
const evidence = path.resolve('outputs/verification/02-settings');
fs.mkdirSync(evidence, { recursive: true });
const keys = ['fixture-script-private-key', 'fixture-asr-private-key', 'fixture-tts-private-key'];
let server; let browser; let origin;
const errors = []; let output = '';
async function start() {
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: path.resolve('.next/standalone'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_APPLICATION_ROOT: path.join(root, 'application'), CREATIVE_STUDIO_VOLC_ASR_API_KEY: '',
      VAPI_TTS_API_KEY: '', DOUBAO_TTS_API_KEY: '', HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' } });
  server.stdout.on('data', chunk => { output += chunk; }); server.stderr.on('data', chunk => { output += chunk; });
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`production child exited: ${output}`);
    try { if ((await fetch(`${origin}/settings`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline) throw new Error(`production child timed out: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const child = server;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([exited, new Promise((_, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('production service did not stop')); }, 8000); timer.unref();
  })]);
}
try {
  assert(fs.existsSync(path.resolve('.next/standalone/server.js')), 'build production service first');
  await start();
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  let page = await browser.newPage({ viewport: { width: 1365, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/settings`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '辅助 AI 设置', exact: true })).toBeVisible();
  assert.equal(await page.getByRole('button', { name: /图片生成|视频生成|运镜模板|脚本知识/ }).count(), 0);
  await expect(page.getByText('缺少配置：API Key', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '添加理解模型', exact: true }).click();
  let form = page.getByRole('form', { name: '理解模型配置' });
  await form.getByLabel('名称', { exact: true }).fill('界面验收模型');
  await form.getByLabel('Base URL', { exact: true }).fill('https://settings-fixture.invalid');
  await form.getByLabel('模型', { exact: true }).fill('fixture-model');
  await form.getByLabel('API Key', { exact: true }).fill(keys[0]);
  await form.getByLabel('支持视觉理解', { exact: true }).check();
  await form.getByRole('button', { name: '保存理解模型' }).click();
  let card = page.getByRole('article', { name: '界面验收模型', exact: true });
  await expect(card.getByText('已配置', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: '编辑', exact: true }).click();
  form = page.getByRole('form', { name: '理解模型配置' });
  await expect(form.getByLabel('Base URL', { exact: true })).toHaveValue('https://settings-fixture.invalid');
  await expect(form.getByLabel('API Key', { exact: true })).toHaveValue('');
  await form.getByLabel('名称', { exact: true }).fill('已修改界面模型');
  await form.getByRole('button', { name: '保存理解模型' }).click();
  card = page.getByRole('article', { name: '已修改界面模型', exact: true });
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await expect(card.getByText('已停用', { exact: true })).toBeVisible();

  const nav = page.getByRole('navigation', { name: '辅助 AI 服务分类' });
  await nav.getByRole('button', { name: /^原声识别/ }).click();
  let asr = page.getByRole('region', { name: '原声识别服务' });
  await expect(asr.getByText('未配置 API Key', { exact: true })).toBeVisible();
  await asr.getByLabel('Base URL', { exact: true }).fill('https://settings-fixture.invalid/asr');
  await asr.getByLabel('API Key', { exact: true }).fill(keys[1]);
  await asr.getByRole('button', { name: '保存', exact: true }).click();
  await expect(asr.getByText('已配置', { exact: true })).toBeVisible();
  await asr.getByLabel('启用', { exact: true }).uncheck();
  await asr.getByRole('button', { name: '保存', exact: true }).click();
  await expect(asr.getByText('已停用', { exact: true })).toBeVisible();

  await nav.getByRole('button', { name: /^口播配音/ }).click();
  let tts = page.getByRole('region', { name: 'V-API Qwen3 TTS Flash', exact: true });
  await expect(tts.getByText('未配置 API Key', { exact: true })).toBeVisible();
  await tts.getByLabel('Base URL', { exact: true }).fill('https://settings-fixture.invalid');
  await tts.getByLabel('API Key', { exact: true }).fill(keys[2]);
  await tts.getByRole('button', { name: '保存', exact: true }).click();
  await expect(tts.getByText('已配置', { exact: true })).toBeVisible();
  await tts.getByLabel('API Key', { exact: true }).fill('');
  await tts.getByRole('button', { name: '保存', exact: true }).click();
  await expect(tts.getByText('已配置', { exact: true })).toBeVisible();
  await tts.getByLabel('启用', { exact: true }).uncheck();
  await tts.getByRole('button', { name: '保存', exact: true }).click();
  await expect(tts.getByText('已停用', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'tts-saved-disabled.png'), fullPage: true });
  const before = {};
  for (const kind of ['script', 'asr', 'tts']) {
    const response = await fetch(`${origin}/api/providers/${kind}`);
    assert.equal(response.status, 200);
    before[kind] = await response.json();
    for (const key of keys) assert.equal(JSON.stringify(before[kind]).includes(key), false);
  }
  await page.close(); await stop(); await start();
  for (const kind of ['script', 'asr', 'tts']) assert.deepEqual(await (await fetch(`${origin}/api/providers/${kind}`)).json(), before[kind]);
  page = await browser.newPage();
  await page.goto(`${origin}/settings`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('article', { name: '已修改界面模型', exact: true }).getByText('已停用', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'understanding-after-restart.png'), fullPage: true });
  for (const key of keys) assert.equal(output.includes(key), false, 'service output never exposes keys');
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({ passed: true, productionService: true,
    databaseRestartReadback: true, externalModelCalls: 0, screenshots: ['tts-saved-disabled.png', 'understanding-after-restart.png'] }, null, 2));
  console.log(`independent AI settings production UI save/edit/disable/restart passed: ${evidence}`);
} finally {
  await browser?.close(); await stop(); fs.rmSync(root, { recursive: true, force: true });
}
