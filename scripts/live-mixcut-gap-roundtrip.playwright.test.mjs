// 生产构建 + 隔离数据根 + 真实 SQLite/媒体；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-gap-roundtrip.playwright.test.mjs。
// 覆盖工单 09（T3）：生成设置按当前勾选报缺口；点缺口跳到那一段原片；
// 保存人工片段后回来，勾选、份数与未保存设置仍在，脚本就绪状态更新，请求数不变。
import { skipFirstPreviewProxyPrompt, closeSavedMaterialDetails } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import ffmpeg from 'ffmpeg-static';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-gap-roundtrip-ui-'));
const evidence = path.resolve('outputs/verification/14-gap-roundtrip');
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

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

try {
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
    try { if ((await fetch(origin)).ok) break; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  // 两段素材：M128 是脚本 02 的唯一缺口，M77 未被任何脚本引用。
  const makeVideo = (name, color) => {
    const file = path.join(root, name);
    const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=160x284:r=25:d=4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(made.status, 0, made.stderr);
    return file;
  };
  const gapVideo = makeVideo('M128_口播_口播-真人_抖音_单人出镜.mp4', '0x7a2b2b');
  const unusedVideo = makeVideo('M77_展示_整体外观_抖音_无人出镜.mp4', '0x2b5a7a');

  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('GAP14');
  await page.getByTestId('new-live-mixcut-editor').fill('往返验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const q = `projectId=${encodeURIComponent(projectId)}`;
  await api(`${base}/imports?${q}`, undefined, 'GET');

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  const bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles([gapVideo, unusedVideo]);
  await expect.poll(async () => (await api(`${base}/material-view?${q}`, undefined, 'GET')).items.length,
    { timeout: 40_000 }).toBe(2);
  bridge.cleanup();

  // 导入两条脚本：脚本 01 只用已就绪的 M77；脚本 02 缺 M128。
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow(['1', '抖音', 1, 5, '【M77】', '第一条脚本。']);
  sheet.addRow(['2', '抖音', 1, 5, '【M128】', '第二条脚本。']);
  const inputs = await api(`${base}/imports?${q}`, undefined, 'GET');
  const created = await (await fetch(`${origin}${base}/imports?${q}&kind=scripts`
    + `&revision=${inputs.revision}&filename=${encodeURIComponent('脚本.xlsx')}`, {
    method: 'POST', body: Buffer.from(await workbook.xlsx.writeBuffer()),
  })).json();
  assert(created.id, JSON.stringify(created));
  await api(`${base}/imports?${q}`, { sessionId: created.id, expectedRevision: created.baseRevision,
    expectedDraftRevision: created.draftRevision, excludedKeys: [] }, 'PUT');

  // 先给 M77 人工片段，保证脚本 01 就绪、脚本 02 单独缺 M128。
  const view = await api(`${base}/material-view?${q}`, undefined, 'GET');
  const m77 = view.items.find(item => item.sources.some(source => source.logicalCode === 'M77'));
  const m128 = view.items.find(item => item.sources.some(source => source.logicalCode === 'M128'));
  assert(m77 && m128);
  const ranges = await api(`${base}/ranges?${q}`, undefined, 'GET');
  await api(`${base}/ranges?${q}`, { assetId: m77.assetId, contentFingerprint: m77.contentFingerprint,
    expectedInputRevision: ranges.inputRevision,
    expectedRangeRevision: ranges.items.find(item => item.assetId === m77.assetId)?.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 0, outUs: 2_000_000 }] }, 'PUT');

  // 生成设置：按当前勾选报缺口。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('有缺口 1 条');
  await expect(page.getByTestId('settings-blocked-script')).toContainText('脚本 2');
  await expect(page.getByTestId('settings-blocked-script')).toContainText('M128');
  // 最终审查修复（finding 3）：从未保存过设置时应为脏（未保存），不是恒显示。
  await expect(page.getByText('当前设置尚未保存', { exact: true })).toBeVisible();
  await page.getByTestId('settings-readiness').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, '01-settings-gap.png'), fullPage: true });

  // 「只选可生成的 1 条」只调整勾选，不启动制作；原先没勾的脚本不会被补进来。
  const requestsBefore = (() => {
    const inspection = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true });
    try {
      return (inspection.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests')
        .get()).count;
    } finally { inspection.close(); }
  })();
  await page.getByTestId('settings-only-ready').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条', { timeout: 20_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  const afterOnlyReady = (() => {
    const inspection = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true });
    try {
      return (inspection.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests')
        .get()).count;
    } finally { inspection.close(); }
  })();
  assert.equal(afterOnlyReady, requestsBefore, '只选可生成不创建制作请求');
  await page.screenshot({ path: path.join(evidence, '01b-only-ready.png'), fullPage: true });

  // 回到全选，继续验证「处理缺口后回来」的往返。
  await page.getByRole('button', { name: '调整选择', exact: true }).first().click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-review-clear-all').click();
  await page.getByTestId('script-review-select-all').click();
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 2 条选择/)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('script-review-to-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 2 条', { timeout: 20_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('有缺口 1 条', { timeout: 20_000 });
  // 从审稿表保存新选择后返回：服务端已保存的选择成为新快照，不应再显示「尚未保存」。
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible({ timeout: 20_000 });

  // 未保存设置：先把输出画幅改掉，往返后应仍保留。
  await page.getByLabel('输出画幅', { exact: true }).selectOption('9x16');
  await expect(page.getByText('当前设置尚未保存', { exact: true })).toBeVisible();

  // 点缺口跳到那一段实际绑定的原片。
  await page.getByTestId('settings-blocked-script').getByRole('button', { name: '去处理这段素材', exact: true }).click();
  await expect(page.getByTestId('pending-material-return')).toBeVisible({ timeout: 20_000 });
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog).toContainText('M128_口播_口播-真人_抖音_单人出镜.mp4');
  await page.screenshot({ path: path.join(evidence, '02-jump-to-material.png'), fullPage: true });
  const editorPreview = page.getByTestId('material-range-preview');
  await expect.poll(() => editorPreview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  const track = page.getByTestId('material-range-track');
  await track.scrollIntoViewIfNeeded();
  const drag = async (name, fraction) => {
    const handle = page.getByRole('slider', { name, exact: true });
    const box = await handle.boundingBox();
    const bounds = await track.boundingBox();
    assert(box && bounds);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2, { steps: 10 });
    await page.mouse.up();
  };
  await drag('拖动有效片段入点', 0.15);
  await drag('拖动有效片段出点', 0.75);
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });

  // 回到生成设置：勾选、份数和未保存的输出画幅都还在；脚本 02 已就绪。
  await page.getByTestId('return-to-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 2 条', { timeout: 20_000 });
  await expect(page.getByLabel('输出画幅', { exact: true })).toHaveValue('9x16');
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 2 条', { timeout: 20_000 });
  await expect(page.getByText('当前设置尚未保存', { exact: true })).toBeVisible();
  await page.getByTestId('settings-readiness').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, '03-back-to-settings.png'), fullPage: true });

  // 保存成功后立即显示已保存（旧实现因恒真 dirty 一直显示「当前设置尚未保存」）。
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible({ timeout: 20_000 });
  // 刷新回读：保存后的勾选、画幅与已保存状态都保留。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 2 条', { timeout: 20_000 });
  await expect(page.getByLabel('输出画幅', { exact: true })).toHaveValue('9x16');
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible({ timeout: 20_000 });
  // 切页返回仍是已保存；再修改任一项（画幅）应变脏，改回已保存值又恢复干净。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByLabel('输出画幅', { exact: true })).toHaveValue('9x16', { timeout: 20_000 });
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('输出画幅', { exact: true }).selectOption('3x4');
  await expect(page.getByText('当前设置尚未保存', { exact: true })).toBeVisible();
  await page.getByLabel('输出画幅', { exact: true }).selectOption('9x16');
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible();

  // 往返期间生成请求数仍为 0。
  const inspection = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true });
  try {
    assert.equal((inspection.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests')
      .get()).count, 0, '处理素材与往返不创建制作请求');
  } finally { inspection.close(); }

  // 处理未被引用的 M77：只有整批待处理数变化，所选脚本的可生成数不变。
  const readyBefore = (await api(`${base}/script-readiness?${q}`, undefined, 'GET')).counts.ready;
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  const unusedCard = page.getByRole('button', { name: '查看素材 M77_展示_整体外观_抖音_无人出镜.mp4', exact: true });
  await unusedCard.click();
  const batchPending = async () => (await api(`${base}/material-readiness?${q}`, undefined, 'GET')).counts.pending;
  const pendingBefore = await batchPending();
  const batchRanges = await api(`${base}/ranges?${q}`, undefined, 'GET');
  const m77Now = (await api(`${base}/material-view?${q}`, undefined, 'GET')).items
    .find(item => item.sources.some(source => source.logicalCode === 'M77'));
  await api(`${base}/ranges?${q}`, { assetId: m77Now.assetId, contentFingerprint: m77Now.contentFingerprint,
    expectedInputRevision: batchRanges.inputRevision,
    expectedRangeRevision: batchRanges.items.find(item => item.assetId === m77Now.assetId)?.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 0, outUs: 2_500_000 }] }, 'PUT');
  assert.equal(await batchPending(), pendingBefore, '已就绪素材再改片段不改变整批待处理数');
  const readyAfter = (await api(`${base}/script-readiness?${q}`, undefined, 'GET')).counts.ready;
  assert.equal(readyAfter, readyBefore, '处理未被引用的素材不改变所选脚本的可生成数');
  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(), projectId, batchId,
    batchPendingBefore: pendingBefore, selectedReadyBefore: readyBefore, selectedReadyAfter: readyAfter,
  }, null, 2));
  console.log('gap roundtrip browser: settings gap list, jump to bound material, save, return keeps selection/settings, counts update');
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
