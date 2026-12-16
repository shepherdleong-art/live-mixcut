// Run after npm run build. Only the public UI/HTTP seams agreed in the extraction spec are used.
// No app routes are mocked; real SQLite, uploads, probing, thumbnails and media serving run.
import { skipFirstPreviewProxyPrompt, closeSavedMaterialDetails } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium, expect } from '@playwright/test';
import ExcelJS from 'exceljs';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-manual-import-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_IMPORT_EVIDENCE || 'outputs/manual-import-verification');
const browserPath = packagedChromium;
assert(fs.existsSync(path.join(buildRoot, '.next/standalone/server.js')), '请先运行 npm run build');
assert(fs.existsSync(browserPath), '请先运行 npm run setup:packaging');
fs.mkdirSync(evidence, { recursive: true });
const socket = net.createServer();
await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let logs = '';
const checks = [];
async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      NEXT_TELEMETRY_DISABLED: '1', HOSTNAME: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk.toString(); });
  server.stderr.on('data', chunk => { logs += chunk.toString(); });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`生产服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* process startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`生产服务启动超时: ${logs}`);
}
async function stop() {
  await stopTestServer(server, origin);
  server = null;
}
async function json(url, options) {
  const response = await fetch(`${origin}${url}`, options);
  const body = await response.json();
  assert(response.ok, `${response.status} ${JSON.stringify(body)}`);
  return body;
}
const fields = ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'];
const workbook = new ExcelJS.Workbook();
workbook.addWorksheet('人工映射').addRows([
  ['ID', '渠道', '镜数', '秒数', '镜头', '文案'],
  [1, '本地验收', 1, 6, 'G1', '第一行原始文案。'],
  [2, '本地验收', 1, 6, 'G1', '第二行原始文案。'],
]);
const bookBytes = Buffer.from(await workbook.xlsx.writeBuffer());
const videoPath = path.join(root, 'G1_展示.mp4');
const ffmpegPath = (await import('ffmpeg-static')).default;
const generated = spawnSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=360x480:r=24:d=3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath], { encoding: 'utf8', timeout: 30_000 });
assert.equal(generated.status, 0, generated.stderr);
try {
  await start();
  browser = await chromium.launch({ headless: true, executablePath: browserPath });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  const aiStarts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/formula/material-notes')) aiStarts.push(request.url());
    if (request.method() === 'PATCH' && request.url().includes('/formula/imports') && request.postDataJSON()?.action === 'ai') aiStarts.push(request.url());
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  await expect(page.getByText('还没有实拍混剪任务', { exact: true })).toBeVisible();
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('IMPORT03');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${batchId}`;
  const q = `?projectId=${projectId}`;
  const providers = await json('/api/providers/script');
  assert(providers.every(provider => !provider.configured), '人工导入不以前置模型配置为条件');
  const bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  const tools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  const openTools = async () => {
    if (!await tools.evaluate(element => element.open)) await tools.locator('summary').first().click();
  };
  await openTools();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.expectNativePicker();
  await bridge.chooseFiles([videoPath]);
  await expect.poll(async () => (await json(`${base}/formula/materials${q}`)).bindings.length).toBe(1);
  await openTools();
  await expect(page.getByText('本次登记 1 个原片，已存在 0 个，失败 0 个。', { exact: true })).toBeVisible({ timeout: 30_000 });
  const materials = await json(`${base}/formula/materials${q}`);
  assert.equal(materials.bindings.length, 1);
  assert.equal(materials.bindings[0].logicalCode, 'G1');
  const assetId = materials.bindings[0].assetId;
  const thumbnail = await fetch(`${origin}/api/live-mixcut/assets/${assetId}/thumbnail${q}`);
  assert(thumbnail.ok && thumbnail.headers.get('content-type').startsWith('image/'));
  assert((await thumbnail.arrayBuffer()).byteLength > 100);
  await tools.locator('summary').first().click();
  await page.getByRole('button', { name: '查看素材 G1_展示.mp4', exact: true }).click();
  const video = page.locator('video').first();
  await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(2);
  await video.evaluate(element => { element.muted = true; return element.play(); });
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0.1);
  await video.evaluate(element => element.pause());
  checks.push('真实界面原路径登记/探测/缩略图/视频播放');

  await page.getByRole('button', { name: '片段／说明', exact: true }).click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工确认的测试展示画面。');
  await page.getByLabel('素材类别', { exact: true }).fill('展示');
  await page.getByLabel('素材口播标记', { exact: true }).selectOption('no');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect.poll(async () => (await json(`${base}/formula/material-view${q}`)).items[0].description).toBe('人工确认的测试展示画面。');
  await expect(page.getByTestId('material-preview-panel').getByText('人工确认的测试展示画面。', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(evidence, 'material-preview.png'), fullPage: true });
  await openTools();
  await bridge.chooseFiles([{ name: 'G2_损坏.mp4', buffer: Buffer.from('invalid media') }]);
  await expect(page.getByText('本次登记 0 个原片，已存在 0 个，失败 1 个。', { exact: true })).toBeVisible();
  assert.equal((await json(`${base}/formula/materials${q}`)).bindings.length, 1, '坏媒体不能生成成功绑定');
  checks.push('人工素材说明保存；坏媒体错误可见且无成功记录');

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeEnabled();
  await page.getByLabel('选择脚本表', { exact: true }).setInputFiles({ name: '手动映射.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bookBytes });
  await expect(page.getByText(/待确认：手动映射.xlsx/)).toBeVisible();
  for (const [index, field] of fields.entries()) await page.getByRole('combobox', { name: `人工映射 ${field}对应列`, exact: true }).selectOption(String(index + 1));
  await page.getByRole('button', { name: '保存列对应并重新预览', exact: true }).click();
  await expect(page.getByText('已保存列对应，预览已更新。', { exact: true }).filter({visible:true})).toBeVisible();
  await page.getByRole('button', { name: '修改脚本 1', exact: true }).click();
  await page.getByText('查看 Excel 原文与修改记录', { exact: true }).click();
  await expect(page.getByText('第一行原始文案。', { exact: true }).first()).toBeVisible();
  await page.getByRole('textbox', { name: '脚本文案', exact: true }).fill('人工修订后保留的文案。');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  const editedDraft = (await json(`${base}/formula/imports${q}`)).drafts[0];
  assert.equal(editedDraft.preview.scriptInputs[0].original['脚本文案'], '第一行原始文案。', '人工修改保留 Excel 原文');
  await page.getByRole('button', { name: '确认导入 2 条', exact: true }).click();
  await expect(page.getByText('已保存 2 条脚本表资料，刷新或重新打开批次后仍可查看。', { exact: true }).filter({visible:true})).toBeVisible();
  await page.getByTestId('script-tab-review').click();
  // 切到审稿页签会重新读取共享勾选；等这次读取落地再改份数，
  // 否则读回来的旧值会把刚填的份数覆盖掉。
  const reviewCount = page.getByTestId('script-review-selected-count');
  await expect(reviewCount).toHaveText('已选 2 条 · 共 2 份');
  const secondScript = page.getByRole('checkbox', { name: '选择脚本 2', exact: true });
  await expect(secondScript).toBeChecked();
  const copiesInput = page.getByRole('spinbutton', { name: '脚本 1 份数', exact: true });
  await copiesInput.fill('3');
  await expect(reviewCount).toHaveText('已选 2 条 · 共 4 份');
  await secondScript.uncheck();
  await expect(secondScript).not.toBeChecked();
  await expect(reviewCount).toHaveText('已选 1 条 · 共 3 份');
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 1 条选择/)).toBeVisible();
  await page.getByTestId('script-review-to-settings').click();
  await page.getByRole('radio', { name: '不加音乐', exact: true }).check();
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  checks.push('无模型手动映射/原表检查/脚本修订/脚本选择与份数保存');
  const input = await json(`${base}/formula/imports${q}`);
  assert.equal(input.scripts.rows[0].bodyText, '人工修订后保留的文案。');
  const savedSettings = await json(`${base}/formula/settings${q}`);
  assert.deepEqual(savedSettings.saved.settings.selections, [{ key: input.scripts.rows[0].key, copies: 3 }]);
  await page.screenshot({ path: path.join(evidence, 'script-settings.png'), fullPage: true });

  await page.getByTestId('script-tab-prepare').click();
  await page.getByLabel('选择脚本表', { exact: true }).setInputFiles({ name: '损坏.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('not an xlsx') });
  await expect(page.getByRole('alert')).toBeVisible();
  assert.equal((await json(`${base}/formula/imports${q}`)).scripts.rows.length, 2, '坏表格不替换已确认资料');
  const other = await json('/api/live-mixcut/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeCode: 'D店', productCode: 'OTHER03', editorName: '技术验收' }) });
  const otherQ = `?projectId=${other.project.id}`;
  assert.equal((await json(`/api/live-mixcut/batches/${other.project.batchId}/formula/imports${otherQ}`)).scripts, null);
  assert.equal((await json(`/api/live-mixcut/batches/${other.project.batchId}/formula/materials${otherQ}`)).bindings.length, 0);
  const blank = await json('/api/live-mixcut/batches', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, name: '同任务空白批次', copyInputs: false }) });
  const blankBase = `/api/live-mixcut/batches/${blank.batch.id}`;
  assert.equal((await json(`${blankBase}/formula/imports${q}`)).scripts, null, '同任务其他批次不混入脚本');
  assert.equal((await json(`${blankBase}/formula/materials${q}`)).bindings.length, 0, '同任务其他批次不混入素材');
  assert((await fetch(`${origin}${base}/formula/imports${otherQ}`)).status >= 400, '其他任务不能读取此批资料');
  assert((await fetch(`${origin}/api/live-mixcut/assets/${assetId}/preview${otherQ}`)).status >= 400, '其他任务不能读取此素材');
  checks.push('坏表格不覆盖成功输入；任务/批次/媒体归属隔离');

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByRole('checkbox', { name: '选择脚本 1', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '选择脚本 2', exact: true })).not.toBeChecked();
  await expect(page.getByRole('spinbutton', { name: '脚本 1 份数', exact: true })).toHaveValue('3');
  await stop();
  await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('material-preview-panel').getByText('人工确认的测试展示画面。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByRole('spinbutton', { name: '脚本 1 份数', exact: true })).toHaveValue('3');
  await expect(page.getByRole('checkbox', { name: '选择脚本 2', exact: true })).not.toBeChecked();
  await expect(page.getByText('人工修订后保留的文案。', { exact: true }).first()).toBeVisible();
  assert.deepEqual(aiStarts, [], '上传、编辑、刷新和重启不发起 AI');
  bridge.cleanup();
  assert.deepEqual(errors, [], '真实界面没有未处理异常');
  checks.push('刷新及生产服务重启后说明/脚本/选择/份数回读；无 AI 启动');
  await page.screenshot({ path: path.join(evidence, 'restarted-inputs.png'), fullPage: true });
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({ checks, projectId, batchId, configuredModels: 0, aiStarts, errors }, null, 2));
  console.log(`PASS manual import production UI: ${checks.join('；')}`);
  console.log(`Evidence: ${evidence}`);
} finally {
  if (browser) await browser.close();
  await stop();
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
