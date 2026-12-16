// Run: npm run build && node scripts/viral-templates.playwright.test.mjs
// 生产浏览器验收：设置页导入爆文模板表、看列表、按类目筛、停用，刷新后回读。
// 不调用任何模型；只本机回环，使用独立临时数据目录。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { chromium, expect } from '@playwright/test';

assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build，再运行爆文模板库浏览器验收');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-templates-browser-'));
const fixturePath = path.join(root, '爆文模板-验收.xlsx');

/** 现场生成小 xlsx：5 条 = 3 可用 + 1 不可用 + 1 待检查。 */
async function writeFixture() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('全部模板');
  sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
  sheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '云朵真皮沙发标题', '标题：云朵真皮沙发\n正文：客厅不大，放一张真皮沙发刚刚好。', '', '', 'tpl1']);
  sheet.addRow(['J2', '沙发', '真皮沙发', '意式真皮沙发', '意式真皮沙发标题', '正文：真皮沙发也能很好打理。', '', '', 'tpl2']);
  sheet.addRow(['J3', '沙发', '布艺沙发', '奶油布艺沙发', '奶油布艺沙发标题', '正文：奶油风客厅，布艺沙发更温柔。', '', '', 'tpl3']);
  sheet.addRow(['J4', '沙发', '功能沙发', '占位模板', '占位', '测试文本', '', '', 'tpl4']);
  sheet.addRow(['J5', '床', '实木床', '歌词模板', '歌词', '正文：当我家太陌生，呜呜呜，当我家太陌生，呜呜呜', '', '', 'tpl5']);
  await book.xlsx.writeFile(fixturePath);
}

const socket = net.createServer();
await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
const address = socket.address();
assert.ok(address && typeof address === 'object');
const port = address.port;
await new Promise(resolve => socket.close(resolve));

let server;
let browser;
try {
  await writeFixture();
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', chunk => process.stderr.write(chunk));
  for (;;) {
    if (server.exitCode !== null) throw new Error(`验收服务退出：${server.exitCode}`);
    try { if ((await fetch(`${origin}/settings`)).ok) break; } catch { /* 等待服务启动 */ }
    if (Date.now() > deadline) throw new Error('验收服务启动超时');
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(`${origin}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '爆文模板库' }).click();
  await page.getByText('导入模板表', { exact: true }).waitFor();
  await expect(page.getByTestId('viral-template-empty')).toContainText('还没有导入爆文模板表');

  // 1. 导入：上传 xlsx 后看到导入报告与列表。
  await page.getByTestId('viral-template-import-input').setInputFiles(fixturePath);
  await expect(page.getByTestId('viral-template-report-counts'))
    .toContainText('共 5 行：可用 3 条，不可用 1 条，待检查 1 条');
  await expect(page.getByTestId('viral-template-library')).toContainText('当前版本 v1');
  await expect(page.locator('[data-testid="viral-template-row"]')).toHaveCount(5);
  console.log('PASS 导入 xlsx 并显示报告与列表');

  // 2. 列表：按类目筛选、搜索编号、状态徽章与原因。
  await page.getByTestId('viral-template-category').selectOption('沙发');
  await expect(page.locator('[data-testid="viral-template-row"]')).toHaveCount(4);
  await expect(page.getByTestId('viral-template-list')).toContainText('不可用');
  await page.getByTestId('viral-template-category').selectOption('');
  await page.getByTestId('viral-template-search').fill('J2');
  await page.getByTestId('viral-template-search').press('Enter');
  await expect(page.locator('[data-testid="viral-template-row"]')).toHaveCount(1);
  await expect(page.getByTestId('viral-template-list')).toContainText('意式真皮沙发');
  await page.getByTestId('viral-template-search').fill('');
  await page.getByTestId('viral-template-search').press('Enter');
  await expect(page.locator('[data-testid="viral-template-row"]')).toHaveCount(5);
  console.log('PASS 类目筛选与搜索');

  // 3. 停用单条：按钮变「启用」，计数变「已停用 1」。
  await page.getByRole('button', { name: '停用 云朵真皮沙发' }).click();
  await expect(page.getByRole('button', { name: '启用 云朵真皮沙发' })).toBeVisible();
  await expect(page.getByTestId('viral-template-library')).toContainText('已停用 1');
  console.log('PASS 停用单条模板');

  // 4. 刷新后回读：重新进入设置页，停用状态还在。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '爆文模板库' }).click();
  await expect(page.getByTestId('viral-template-library')).toContainText('已停用 1');
  await expect(page.getByRole('button', { name: '启用 云朵真皮沙发' })).toBeVisible();
  await expect(page.getByTestId('viral-template-list')).toContainText('云朵真皮沙发');
  console.log('PASS 刷新后停用状态回读');

  // 5. 再导入一次：生成新版本 v2，旧版本保留在版本历史里。
  await page.getByTestId('viral-template-import-input').setInputFiles(fixturePath);
  await expect(page.getByTestId('viral-template-library')).toContainText('当前版本 v2');
  await page.getByText(/版本历史（共 2 版/).click();
  await expect(page.getByText(/v1 · 5 条/)).toBeVisible();
  console.log('PASS 再次导入生成新版本并保留旧版本');

  assert.deepEqual(errors, []);
  await page.screenshot({ path: '/tmp/viral-templates-acceptance.png', fullPage: true });
  console.log('viral templates browser acceptance passed');
} finally {
  if (browser) await browser.close();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3_000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  fs.rmSync(root, { recursive: true, force: true });
}
