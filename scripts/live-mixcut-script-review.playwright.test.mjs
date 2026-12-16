// 生产构建 + 隔离数据根 + 真实 SQLite；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-script-review.playwright.test.mjs。
// 覆盖：三个页签、A 版纯文字审稿（无缩略图/逐句配镜）、搜索、勾选、下一条、
// 去生成设置后共享选择、窄窗口主操作可达、整批素材状态与最近一次分析同屏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import ffmpeg from 'ffmpeg-static';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-review-ui-'));
const evidence = path.resolve('outputs/verification/12-script-review');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');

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

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`启动超时: ${logs}`);
}

try {
  await start();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('REVIEW12');
  await page.getByTestId('new-live-mixcut-editor').fill('审稿验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const q = `projectId=${encodeURIComponent(projectId)}`;

  // 直接往隔离库写入素材与已确认脚本：浏览器只负责验证界面。
  const dbPath = path.join(root, 'data', 'workbench.db');
  // 资料集合在第一次读写公式资料时才建立；先读一次输入。
  await api(`${base}/imports?${q}`, undefined, 'GET');
  const ffmpegBin = ffmpeg;
  const { spawnSync } = await import('node:child_process');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  for (let index = 1; index <= 10; index += 1) {
    sheet.addRow([String(index), '抖音', 1, 5, '【M1】',
      `第 ${index} 条脚本的标题句。\n第 ${index} 条的第二句，用来验证连续阅读和换行。`]);
  }
  // 先登记一段真实素材，保证脚本编号 M1 有绑定。
  const videoPath = path.join(root, 'M1_展示_整体外观_抖音_无人出镜.mp4');
  const made = spawnSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'color=0x203040:s=96x128:r=25:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(made.status, 0, made.stderr);

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await bridge.chooseFiles([videoPath]);
  await expect.poll(async () => (await api(`${base}/material-view?${q}`, undefined, 'GET')).items.length,
    { timeout: 30_000 }).toBe(1);

  const proxyDialog = page.getByRole('dialog', { name: '预览代理', exact: true });
  await proxyDialog.getByRole('button', { name: '暂时跳过', exact: true }).click();
  await expect(proxyDialog.getByText('本批次已跳过批量代理', { exact: true })).toBeVisible();
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口', exact: true }).click();

  // 整批素材状态与最近一次分析同屏（工单 03）。
  await page.getByTestId('material-menu-status').click();
  await expect(page.getByTestId('material-readiness')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('material-readiness-count-all')).toContainText('1');
  await expect(page.getByTestId('material-readiness-count-pending')).toContainText('1');
  await expect(page.getByTestId('material-readiness-last-run-line')).toContainText('还没有运行过分析');
  await expect(page.getByTestId('material-readiness-item')).toHaveCount(1);
  await page.screenshot({ path: path.join(evidence, '01-material-readiness.png'), fullPage: true });

  // 导入并确认 10 条脚本。
  const inputs = await api(`${base}/imports?${q}`, undefined, 'GET');
  const created = await (await fetch(`${origin}${base}/imports?${q}&kind=scripts`
    + `&revision=${inputs.revision}&filename=${encodeURIComponent('脚本.xlsx')}`, {
    method: 'POST', body: Buffer.from(await workbook.xlsx.writeBuffer()),
  })).json();
  assert(created.id, JSON.stringify(created));
  await api(`${base}/imports?${q}`, { sessionId: created.id,
    expectedRevision: created.baseRevision, expectedDraftRevision: created.draftRevision, excludedKeys: [] }, 'PUT');

  // 第二步：三个页签；审脚本表只给文字。
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-tab-review').click();
  const panel = page.getByTestId('script-review-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('script-review-fulltext')).toContainText('第 1 条脚本的标题句。');
  assert.equal(await panel.locator('img').count(), 0, '审稿页不出现缩略图');
  assert.equal(await panel.locator('video').count(), 0, '审稿页不出现逐句视频');
  await expect(panel).not.toContainText('贴合分');
  await expect(panel).not.toContainText('换镜头');
  await page.screenshot({ path: path.join(evidence, '02-review-desktop.png'), fullPage: true });

  // 搜索、下一条、勾选。
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('第 7 条');
  await expect(page.getByTestId('script-review-fulltext')).toContainText('第 7 条脚本的标题句。');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(10);
  await page.getByTestId('script-review-next').click();
  await expect(page.getByTestId('script-review-fulltext')).toContainText('第 2 条脚本的标题句。');
  const firstScriptCopies = panel.getByRole('spinbutton', { name: '脚本 1 份数', exact: true });
  await firstScriptCopies.fill('3');
  await page.getByTestId('script-review-check-2').uncheck();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 9 条');
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 9 条选择/)).toBeVisible({ timeout: 15_000 });

  // 去生成设置：同一份选择，没有第二张全文表。
  await page.getByTestId('script-review-to-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 9 条', { timeout: 20_000 });
  await expect(page.getByTestId('settings-selection-summary')).toContainText('11 份');
  const settings = page.getByLabel('生成设置');
  await expect(settings.getByTestId('settings-readiness-summary')).toBeVisible({ timeout: 20_000 });
  assert.equal(await settings.locator('textarea').count(), 0, '生成设置不重复显示整篇文案');
  await page.screenshot({ path: path.join(evidence, '03-settings-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '调整选择', exact: true }).first().click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible();

  await expect(firstScriptCopies).toHaveValue('3');

  // 窄窗口：首条、末条都能操作到底部按钮。
  await page.setViewportSize({ width: 760, height: 900 });
  await page.getByTestId('script-review-list').locator('[data-script-key]').last().click();
  await expect(page.getByTestId('script-review-next')).toBeVisible();
  await expect(page.getByTestId('script-review-selected-count')).toBeVisible();
  await expect(page.getByTestId('script-review-to-settings')).toBeVisible();
  const narrowBoxes = await page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { top: Math.round(rect.top), height: Math.round(rect.height), bottom: Math.round(rect.bottom) };
    };
    return { viewport: window.innerHeight, body: box('[data-testid="script-review-body"]'),
      list: box('[data-testid="script-review-list"]'),
      reading: box('[data-testid="script-review-reading"]'),
      footer: box('[data-testid="script-review-selected-count"]') };
  });
  fs.writeFileSync(path.join(evidence, 'narrow-layout.json'), JSON.stringify(narrowBoxes, null, 2));
  assert(narrowBoxes.reading && narrowBoxes.reading.height > 80, `窄窗口阅读区应有可用高度：${JSON.stringify(narrowBoxes)}`);
  // 窄窗口按列排布、整页滚动；滚到阅读区后，底部操作要能直接点到。
  // 窄窗口按列排布、整页滚动（工单 05）：阅读区先滚到，底部操作再滚一下就要能直接点到，
  // 不能被 overflow-hidden 裁在视口外。
  await page.getByTestId('script-review-reading').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('script-review-fulltext')).toBeVisible();
  await page.getByTestId('script-review-selected-count').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('script-review-to-settings')).toBeInViewport();
  await expect(page.getByTestId('script-review-selected-count')).toBeInViewport();
  await page.screenshot({ path: path.join(evidence, '04-review-narrow.png'), fullPage: true });
  await page.getByTestId('script-review-to-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 9 条', { timeout: 20_000 });
  await page.screenshot({ path: path.join(evidence, '05-settings-narrow.png'), fullPage: true });

  // 生成请求仍为 0：浏览、保存设置、改勾选都不启动制作。
  const settingsView = await api(`${base}/settings?${q}`, undefined, 'GET');
  assert(settingsView.saved, '保存勾选后应能读到生成设置');
  assert.equal(settingsView.saved.settings.selections.length, 9, '生成设置读到同一份 9 条选择');
  assert.equal(settingsView.saved.totalCopies, 11);
  const inspection = new Database(dbPath, { readonly: true });
  try {
    assert.equal((inspection.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests').get()).count, 0,
      '浏览、保存设置、改勾选都没有创建制作请求');
  } finally { inspection.close(); }
  assert.deepEqual(pageErrors, []);
  console.log('script review browser: tabs, text-only review, search, next, shared selection, settings summary, narrow layout passed');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 15_000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  // Windows 上 SQLite 句柄关闭有延迟；清理失败不能伪装成验收失败。
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录留给系统清理 */ }
}
