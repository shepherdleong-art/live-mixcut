// 生产构建 + 隔离数据根 + 真实 SQLite；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-script-review-edit.playwright.test.mjs。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-review-edit-ui-'));
const evidence = path.join(root, 'evidence');
fs.mkdirSync(evidence, { recursive: true });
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
    env: {
      ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1',
    },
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
  await page.getByTestId('new-live-mixcut-product-code').fill('REVIEW05');
  await page.getByTestId('new-live-mixcut-editor').fill('审稿标题改稿');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const q = `projectId=${encodeURIComponent(projectId)}`;

  // 真实追加接口创建同一批两条同名手写成稿。
  const appended = await api(`${base}/script-append?${q}`, {
    requestId: 'ui-review-edit-append-1',
    expectedRevision: 0,
    scripts: [
      { title: '同名标题', bodyText: '第一篇正文。\n第二段。' },
      { title: '同名标题', bodyText: '另一篇正文。\n另一段。' },
    ],
  }, 'POST');
  assert.equal(appended.appendedCount, 2);

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-tab-review').click();
  const panel = page.getByTestId('script-review-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });

  // 列表优先显示独立标题；同名稿仍可按序号、标题、正文分别搜索。
  await expect(page.getByTestId('script-review-list-title-1')).toHaveText('同名标题');
  await expect(page.getByTestId('script-review-list-title-2')).toHaveText('同名标题');
  await expect(page.getByLabel('脚本 1 份数', { exact: true })).toBeVisible();
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('同名标题');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(2);
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('2');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('另一篇正文。');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('第二段');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('第一篇正文。');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(2);

  // 两条同名稿分别勾选。
  await page.getByTestId('script-review-check-2').uncheck();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 1 条');
  await page.getByTestId('script-review-check-2').check();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 2 条');

  // 独立标题编辑只改第一篇，不改变正文与另一篇同名稿。
  await page.getByLabel('修改脚本 1 独立标题', { exact: true }).fill('独立标题一');
  await page.getByRole('button', { name: '保存标题', exact: true }).click();
  await expect(page.getByText(/标题已单独保存/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('script-review-list-title-1')).toHaveText('独立标题一');
  await expect(page.getByTestId('script-review-list-title-2')).toHaveText('同名标题');
  await expect(page.getByTestId('script-review-title')).toHaveText('独立标题一');
  await expect(page.getByTestId('script-review-fulltext')).toHaveText('第一篇正文。\n第二段。');
  await expect(page.getByTestId('script-review-pending-revision')).toBeVisible();

  // 手写稿全文改稿独立保存，标题不拼进正文，仍保留自动逐句配镜策略。
  await page.getByRole('button', { name: '修改这条全文', exact: true }).click();
  await page.getByLabel('修改脚本 1 全文', { exact: true }).fill('改后第一篇。\n\n改后第二段。');
  await page.getByRole('button', { name: '保存全文', exact: true }).click();
  await expect(page.getByText(/正文会在生成时按自动逐句配镜处理/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('script-review-fulltext')).toHaveText('改后第一篇。\n\n改后第二段。');
  await expect(page.getByTestId('script-review-list-title-1')).toHaveText('独立标题一');
  await expect(page.getByTestId('script-review-list-title-2')).toHaveText('同名标题');
  await page.screenshot({ path: path.join(evidence, 'review-title-draft.png'), fullPage: true });

  // 确认修订后重开页面：同一 scriptId、独立标题、正文换行都在。
  const draftReview = await api(`${base}/script-review?${q}`, undefined, 'GET');
  assert.ok(draftReview.draft, JSON.stringify(draftReview));
  const originalIds = draftReview.scripts.map(script => script.scriptId);
  await api(`${base}/script-rewrite?${q}`, {
    action: 'confirm', sessionId: draftReview.draft.sessionId,
    expectedRevision: draftReview.inputRevision, expectedDraftRevision: draftReview.draft.draftRevision,
    excludedKeys: [],
  }, 'POST');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('script-review-title')).toHaveText('独立标题一', { timeout: 20_000 });
  await expect(page.getByTestId('script-review-fulltext')).toHaveText('改后第一篇。\n\n改后第二段。');
  await expect(page.getByTestId('script-review-list-title-1')).toHaveText('独立标题一');
  await expect(page.getByTestId('script-review-list-title-2')).toHaveText('同名标题');
  const reopened = await api(`${base}/script-review?${q}`, undefined, 'GET');
  assert.deepEqual(reopened.scripts.map(script => script.scriptId), originalIds);
  assert.deepEqual(reopened.scripts.map(script => script.title), ['独立标题一', '同名标题']);
  assert.equal(reopened.scripts[0].bodyText, '改后第一篇。\n\n改后第二段。');
  assert.equal(reopened.scripts[0].bodyText.includes('独立标题一'), false);

  // 切换页签时未保存的选择安全保留：先保存部分选择，再取消全选并来回切页签。
  await page.getByTestId('script-review-check-2').uncheck();
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 1 条选择/)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('script-review-clear-all').click();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 0 条');
  await page.getByTestId('script-tab-prepare').click();
  await expect(page.getByTestId('review-unsaved-selection-hint')).toBeVisible();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 0 条', { timeout: 20_000 });
  await expect(page.getByTestId('script-review-check-1')).not.toBeChecked();
  await expect(page.getByTestId('script-review-check-2')).not.toBeChecked();
  await page.getByTestId('script-review-select-all').click();
  await expect(page.getByTestId('script-review-selected-count')).toContainText('已选 2 条');
  await page.screenshot({ path: path.join(evidence, 'review-reopened.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  console.log('script review edit browser: 独立标题、同名稿独立编辑、搜索、重开与页签保留未保存选择通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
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
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录留给系统清理 */ }
}
