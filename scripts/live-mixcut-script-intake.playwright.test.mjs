// 生产构建 + 隔离数据根 + 真实 SQLite；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-script-intake.playwright.test.mjs。
// 覆盖工单 04：两列 Excel 预览/纠正/补齐跳过/追加开审稿、手动 41 条与粘贴、
// 10 条定位补齐、同请求幂等重试、防双击、焦点与窄窗口、旧六列表替换提示。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-intake-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_INTAKE_EVIDENCE || 'outputs/verification/17-script-intake-ui');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png', 'report.json']) fs.rmSync(path.join(evidence, name), { force: true });
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');
assert.ok(fs.existsSync(packagedChromium), '缺少打包 Chromium，请先运行 npm run setup:packaging');

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let server;
let browser;
let page;
let logs = '';
const checks = [];
const pageErrors = [];

async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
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
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try {
      if ((await fetch(origin)).ok) return;
    } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`启动超时: ${logs}`);
}

async function openNewProject(projectCode, editor) {
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill(projectCode);
  await page.getByTestId('new-live-mixcut-editor').fill(editor);
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('radio', { name: '导入脚本表', exact: true })).toBeVisible({ timeout: 20_000 });
  return { taskUrl, projectId, batchId: project.batchId };
}

function formulaUrls(batchId, projectId) {
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const query = `?projectId=${encodeURIComponent(projectId)}`;
  return { base, query };
}

async function readInputs(ctx) {
  const { base, query } = formulaUrls(ctx.batchId, ctx.projectId);
  return json(`${base}/imports${query}`, undefined, 'GET');
}

async function workbookBuffer(build) {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function uploadExcel(buffer, name) {
  await page.getByTestId('script-intake-file').setInputFiles({
    name,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
}

async function expectScriptStat(count) {
  const toggle = page.getByRole('button', { name: '批次概览', exact: true });
  if (await toggle.count()) {
    if (await toggle.first().getAttribute('aria-expanded') === 'false') await toggle.first().click();
  }
  const label = page.getByText('已导入脚本', { exact: true }).first();
  await expect(label).toBeVisible({ timeout: 10_000 });
  await expect(label.locator('..')).toContainText(String(count));
}

function quotedField(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

try {
  await start();
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => pageErrors.push(error.message));

  const main = await openNewProject('INTAKE04', '录入验收');
  const manualOpen = page.getByRole('button', { name: '＋ 手动添加脚本', exact: true });
  await expect(manualOpen).toBeVisible();
  await expect(manualOpen).toBeEnabled();
  await manualOpen.click();
  const emptyDialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await expect(emptyDialog).toBeVisible();
  await expect(emptyDialog.getByLabel('本次条数', { exact: true })).toHaveValue('1');
  await expect(emptyDialog.getByTestId('manual-title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(emptyDialog).toHaveCount(0);
  await expect(manualOpen).toBeFocused();
  checks.push('空批次 AI 页可直接打开手动窗口，Esc 关闭回焦');
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();

  // 1. 新入口与旧入口并存。
  await expect(page.getByText('只提取标题和文案，其他列会忽略。无需调整列名或顺序。', { exact: true })).toBeVisible();
  const chooseExcel = page.getByRole('button', { name: '选择 Excel 文件', exact: true });
  await expect(chooseExcel).toBeVisible();
  await expect(chooseExcel).toBeEnabled();
  await expect(manualOpen).toBeVisible();
  await expect(manualOpen).toBeEnabled();
  await expect(page.getByRole('heading', { name: '按原编号公式导入（旧六列表）', exact: true })).toBeVisible();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeVisible();
  checks.push('两列入口、手动添加入口与旧六列表入口并存');

  // 2. 无匹配：展开选择器，拒绝同列，手工应用后只读预览，取消不改批次。
  const noMatchBuffer = await workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('自定义页');
    sheet.addRows([
      ['说明', '脚本'],
      ['无匹配标题一', '无匹配正文一\n第二段'],
      ['无匹配标题二', '无匹配正文二'],
    ]);
  });
  await uploadExcel(noMatchBuffer, '无匹配.xlsx');
  const mapping = page.getByTestId('script-intake-mapping');
  await expect(mapping).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('script-intake-mapping-reason')).toContainText('没有自动匹配');
  await expect(page.getByLabel('选择工作表', { exact: true })).toHaveValue(/\d+/);
  await expect(page.getByLabel('选择工作表', { exact: true }).locator('option')).toHaveCount(1);
  await expect(page.getByLabel('选择标题列', { exact: true }).locator('option')).toHaveCount(2);
  await expect(page.getByLabel('选择文案列', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('选择标题列', { exact: true }).selectOption('1');
  await page.getByLabel('选择文案列', { exact: true }).selectOption('1');
  await expect(page.getByTestId('script-intake-mapping-error')).toContainText('同一列');
  await expect(page.getByTestId('script-intake-apply-mapping')).toBeDisabled();
  await page.getByLabel('选择文案列', { exact: true }).selectOption('2');
  await expect(page.getByTestId('script-intake-mapping-error')).toHaveCount(0);
  await page.getByTestId('script-intake-apply-mapping').click();
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：自定义页');
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 2 条');
  await expect(page.getByTestId('script-intake-samples')).toContainText('无匹配标题一');
  const untouchedAfterPreview = await readInputs(main);
  assert.equal(untouchedAfterPreview.revision, 0);
  assert.equal(untouchedAfterPreview.scripts, null);
  assert.equal(untouchedAfterPreview.drafts.length, 0);
  await page.getByTestId('script-intake-cancel').click();
  await expect(page.getByTestId('script-intake-mapping-summary')).toHaveCount(0);
  assert.equal((await readInputs(main)).revision, 0, '取消预览不改批次');
  checks.push('无匹配选择器阻止同列，取消预览零写入');

  // 3. 多候选：展示原始样例，可改工作表/表头行/列顺序。
  const ambiguousBuffer = await workbookBuffer(workbook => {
    const first = workbook.addWorksheet('脚本甲');
    first.addRows([['标题', '文案'], ['甲标题', '甲正文']]);
    const second = workbook.addWorksheet('脚本乙');
    second.addRows([['说明'], ['备注', '正文', '发布标题'], ['无关', '乙正文', '乙标题']]);
  });
  await uploadExcel(ambiguousBuffer, '多候选.xlsx');
  await expect(page.getByTestId('script-intake-mapping')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('script-intake-mapping-reason')).toContainText('多个');
  await expect(page.getByLabel('选择工作表', { exact: true }).locator('option')).toHaveCount(2);
  await expect(page.getByTestId('script-intake-sheet-samples')).toContainText('甲标题');
  await page.getByLabel('选择工作表', { exact: true }).selectOption({ label: '脚本乙' });
  await page.getByLabel('选择表头行', { exact: true }).selectOption('2');
  await page.getByLabel('选择标题列', { exact: true }).selectOption('3');
  await page.getByLabel('选择文案列', { exact: true }).selectOption('2');
  await expect(page.getByTestId('script-intake-sheet-samples')).toContainText('乙标题');
  await page.screenshot({ path: path.join(evidence, '01-excel-mapping-desktop.png'), fullPage: false });
  await page.getByTestId('script-intake-apply-mapping').click();
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：脚本乙');
  await expect(page.getByTestId('script-intake-samples')).toContainText('乙标题');
  await page.getByTestId('script-intake-cancel').click();
  assert.equal((await readInputs(main)).revision, 0);
  checks.push('多候选纠正工作表、表头行与交换列');

  // 4. 主样表：自动认列、前三条、计数、异常定位、补齐/明确跳过、追加并打开审稿表。
  const mainBuffer = await workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('脚本');
    sheet.addRows([
      ['序号', '标题', '文案', '文案反馈', '生成口令'],
      [1, '表标题01', '表正文01\n第二段', '反馈', '超长生成口令干扰列不应导入'],
      [2, '表标题02', '表正文02', '反馈', '超长生成口令干扰列不应导入'],
      [3, '表标题03', '表正文03', '反馈', '超长生成口令干扰列不应导入'],
      [4, '表标题04', '表正文04', '反馈', '超长生成口令干扰列不应导入'],
      [5, '', '只有正文无标题', '反馈', '超长生成口令干扰列不应导入'],
      [6, '只有标题无正文', '', '反馈', '超长生成口令干扰列不应导入'],
      [7, '', '', '反馈', '超长生成口令干扰列不应导入'],
    ]);
    sheet.getCell('B9').value = { formula: '"公式标题"', result: '公式标题' };
    sheet.getCell('C9').value = '公式行正文';
    sheet.getCell('D9').value = '反馈';
  });
  await uploadExcel(mainBuffer, '主样表.xlsx');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：脚本', { timeout: 15_000 });
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('第 2 列');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('第 3 列');
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 4 条');
  await expect(page.getByTestId('script-intake-counts')).toContainText('不完整 3 行');
  await expect(page.getByTestId('script-intake-counts')).toContainText('空行已跳过 1 行');
  const samples = page.getByTestId('script-intake-samples');
  await expect(samples).toContainText('表标题01');
  await expect(samples).toContainText('表正文01');
  await expect(samples).toContainText('表标题03');
  assert.equal(await samples.getByText('表标题04', { exact: true }).count(), 0, '样例区只展示前三条');
  await page.screenshot({ path: path.join(evidence, '02a-excel-preview-top.png'), fullPage: false });
  const issue6 = page.getByTestId('script-intake-issue-row-6');
  const issue7 = page.getByTestId('script-intake-issue-row-7');
  const issue9 = page.getByTestId('script-intake-issue-row-9');
  await expect(issue6).toContainText('第 6 行缺少标题');
  await expect(issue7).toContainText('第 7 行缺少文案');
  await expect(issue9).toContainText('计算公式');
  await expect(page.getByTestId('script-intake-confirm-summary')).toContainText('将添加 4 条 · 将跳过 1 条');
  await expect(page.getByTestId('script-intake-confirm')).toBeDisabled();
  await page.getByLabel('第 6 行标题', { exact: true }).fill('补齐标题06');
  await page.getByTestId('script-intake-skip-7').click();
  await expect(page.getByTestId('script-intake-issue-row-9').getByLabel('第 9 行标题', { exact: true })).toHaveCount(0);
  await page.getByTestId('script-intake-skip-9').click();
  await expect(page.getByTestId('script-intake-confirm-summary')).toContainText('将添加 5 条 · 将跳过 3 条');
  const confirmExcel = page.getByTestId('script-intake-confirm');
  await expect(confirmExcel).toBeEnabled();
  await page.screenshot({ path: path.join(evidence, '02-excel-preview-desktop.png'), fullPage: false });
  await confirmExcel.click();
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('script-review-fulltext')).toContainText('表正文01');
  await expect(page.getByTestId('draft-fulltext')).toHaveCount(0);
  const afterExcel = await readInputs(main);
  assert.equal(afterExcel.revision, 1);
  assert.equal(afterExcel.scripts.rows.length, 5);
  assert.deepEqual(afterExcel.scripts.rows.map(row => row.title), [
    '表标题01', '表标题02', '表标题03', '表标题04', '补齐标题06',
  ]);
  assert.equal(afterExcel.scripts.rows[4].bodyText, '只有正文无标题');
  assert.equal(JSON.stringify(afterExcel.scripts.rows).includes('超长生成口令干扰列不应导入'), false);
  await expectScriptStat(5);
  await page.getByTestId('script-tab-prepare').click();
  checks.push('两列自动预览、缺项原行补齐/跳过、追加 5 条并打开已保存审稿表');

  // 5. 焦点、焦点约束、有稿关闭确认与移除确认。
  await manualOpen.focus();
  await manualOpen.click();
  const dialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('本次条数', { exact: true })).toHaveValue('1');
  await expect(dialog.getByTestId('manual-title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(manualOpen).toBeFocused();
  checks.push('空手动窗口 Esc 关闭并把焦点还回原按钮');

  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-title').fill('尚未保存的标题');
  await dialog.getByTestId('manual-body').fill('第一行');
  await dialog.getByTestId('manual-body').press('End');
  await dialog.getByTestId('manual-body').press('Enter');
  await dialog.getByTestId('manual-body').pressSequentially('第二行');
  await expect(dialog.getByTestId('manual-body')).toHaveValue('第一行\n第二行');
  await expect(dialog.getByTestId('manual-draft-1')).toContainText('已填');
  await dialog.getByTestId('manual-script-close').click();
  const discardDialog = page.getByRole('alertdialog', { name: '放弃本次尚未添加的稿件？', exact: true });
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole('button', { name: '放弃并关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(manualOpen).toBeFocused();
  assert.equal((await readInputs(main)).scripts.rows.length, 5, '放弃手动窗口不改批次');
  checks.push('正文回车保留换行、有稿关闭二次确认、焦点返回');

  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('10');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(10);
  await dialog.getByTestId('manual-title').fill('保留稿件');
  await dialog.getByTestId('manual-body').fill('保留正文');
  await dialog.getByTestId('manual-script-quantity').fill('3');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(3);
  await expect(dialog.getByTestId('manual-title')).toHaveValue('保留稿件');
  await dialog.getByTestId('manual-script-quantity').fill('6');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(6);
  await expect(dialog.getByTestId('manual-title')).toHaveValue('保留稿件');
  await dialog.getByTestId('manual-script-remove').click();
  const removeDialog = page.getByRole('alertdialog', { name: '移除这条稿件？', exact: true });
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole('button', { name: '保留稿件', exact: true }).click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('保留稿件');
  await dialog.getByTestId('manual-script-remove').click();
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(dialog.getByTestId('manual-draft-1')).toContainText('空白');
  await dialog.getByTestId('manual-script-close').click();
  await expect(dialog).toHaveCount(0);
  checks.push('设置条数增补/减量保稿，有内容移除需确认');

  // 6. 10 条中 7 完整、1 缺正文、2 空白：定位补齐，减到 7 仍保留 8 条有内容稿。
  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('10');
  await dialog.getByTestId('manual-script-apply').click();
  for (let index = 1; index <= 7; index += 1) {
    await dialog.getByTestId('manual-title').fill(`作品标题${index}`);
    await dialog.getByTestId('manual-body').fill(`作品正文${index}\n第二段${index}`);
    await dialog.getByTestId('manual-script-next').click();
  }
  await dialog.getByTestId('manual-title').fill('待补第八标题');
  await expect(dialog.getByTestId('manual-draft-8')).toContainText('缺文案');
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 7 / 10 条');
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('待补 1 条');
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('空白 2 条');
  await expect(dialog.getByTestId('manual-script-submit')).toBeDisabled();
  await dialog.getByTestId('manual-missing-next').click();
  await expect(dialog.getByTestId('manual-draft-8')).toHaveAttribute('aria-current', 'true');
  await expect(dialog.getByTestId('manual-body')).toBeFocused();
  await dialog.getByTestId('manual-body').fill('补齐第八正文');
  await expect(dialog.getByTestId('manual-script-submit')).toHaveText('添加 8 条到审脚本表');
  await expect(dialog.getByTestId('manual-script-submit')).toBeEnabled();
  await dialog.getByTestId('manual-script-quantity').fill('7');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(8);
  await expect(dialog.getByTestId('manual-draft-8')).toContainText('已填');
  await expect(dialog.getByTestId('manual-script-quantity')).toHaveValue('8');
  await dialog.getByTestId('manual-draft-1').focus();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByTestId('manual-draft-2')).toHaveAttribute('aria-current', 'true');
  await expect(dialog.getByTestId('manual-draft-2')).toBeFocused();
  await dialog.getByTestId('manual-body').fill('作品正文2\n第二段2');
  await dialog.getByTestId('manual-body').press('End');
  await page.keyboard.press('Enter');
  await dialog.getByTestId('manual-body').pressSequentially('键盘续行');
  await expect(dialog.getByTestId('manual-body')).toHaveValue('作品正文2\n第二段2\n键盘续行');
  await page.screenshot({ path: path.join(evidence, '03-manual-10rows-desktop.png'), fullPage: false });
  checks.push('10 条中定位第 8 条补齐，减至 7 保留 8 条，键盘切换与正文回车通过');

  // 7. 首次提交已在服务端落库但响应丢失：保留输入；同请求重试不重复写入，提交中防双击。
  let appendRequests = 0;
  const appendBodies = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let notifyFirst;
  const firstSeen = new Promise(resolve => { notifyFirst = resolve; });
  const appendRoute = async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    appendRequests += 1;
    appendBodies.push(route.request().postDataJSON());
    if (appendRequests === 1) {
      notifyFirst();
      await firstGate;
      const response = await route.fetch();
      assert.equal(response.ok(), true, '首次提交在服务端已成功落库');
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: '模拟保存响应丢失' }),
      });
    } else {
      await route.continue();
    }
  };
  await page.route(/\/formula\/script-append\?/, appendRoute);
  const submit8 = dialog.getByTestId('manual-script-submit');
  await submit8.evaluate(button => { button.click(); button.click(); });
  await firstSeen;
  await expect(submit8).toBeDisabled();
  await expect(submit8).toContainText('正在添加');
  assert.equal(appendRequests, 1, '提交中连续点击只发出一个请求');
  releaseFirst();
  await expect(dialog.getByTestId('manual-submit-error')).toContainText('模拟保存响应丢失');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(8);
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 8 / 8 条');
  assert.equal((await readInputs(main)).scripts.rows.length, 13, '服务端已保存首次成功请求');
  await dialog.getByTestId('manual-draft-1').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('作品标题1');
  await dialog.getByTestId('manual-script-submit').click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  const afterRetry = await readInputs(main);
  assert.equal(afterRetry.scripts.rows.length, 13, '同请求重试不重复追加');
  assert.equal(appendBodies.length, 2);
  assert.equal(appendBodies[0].requestId, appendBodies[1].requestId, '重试复用同一请求标识');
  assert.equal(appendBodies[0].expectedRevision, appendBodies[1].expectedRevision);
  assert.deepEqual(appendBodies[0].scripts, appendBodies[1].scripts);
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await page.unroute(/\/formula\/script-append\?/, appendRoute);
  await page.getByTestId('script-tab-prepare').click();
  checks.push('提交失败留稿，双击只发一请求，同 requestId 重试仍为 13 条');

  // 8. 已有批次设 40、填首稿、粘贴 39 条、再补第 41 条，只确认一次。
  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('40');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(40);
  await dialog.getByTestId('manual-title').fill('首稿41标题');
  await dialog.getByTestId('manual-body').fill('首稿41正文\n首稿第二段');
  await dialog.getByTestId('manual-paste-open').click();
  const pasteDialog = page.getByRole('dialog', { name: '批量粘贴两列', exact: true });
  await expect(pasteDialog).toBeVisible();
  await pasteDialog.getByLabel('两列内容', { exact: true }).fill('单列坏格式\n第二行');
  await expect(pasteDialog.getByTestId('manual-paste-result')).toContainText('两列');
  await expect(pasteDialog.getByTestId('manual-paste-fill')).toBeDisabled();
  await pasteDialog.getByTestId('manual-paste-back').click();
  await expect(pasteDialog).toHaveCount(0);
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(40);
  await expect(dialog.getByTestId('manual-title')).toHaveValue('首稿41标题');
  const pasteRows = Array.from({ length: 39 }, (_, offset) => {
    const number = String(offset + 2).padStart(2, '0');
    return `粘贴标题${number}\t${quotedField(`粘贴正文${number}第一段\n\n第二段包含"引号"和段落`)}`;
  });
  const pasteRaw = ['标题\t文案', ...pasteRows].join('\r\n');
  await dialog.getByTestId('manual-paste-open').click();
  await expect(pasteDialog).toBeVisible();
  await pasteDialog.getByLabel('两列内容', { exact: true }).fill(pasteRaw);
  await pasteDialog.getByLabel('第一行是表头，跳过这一行', { exact: true }).check();
  await expect(pasteDialog.getByTestId('manual-paste-result')).toHaveText('识别到 39 条，首条标题为「粘贴标题02」');
  await pasteDialog.getByTestId('manual-paste-fill').click();
  await expect(pasteDialog).toHaveCount(0);
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(40);
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 40 / 40 条');
  await dialog.getByTestId('manual-draft-1').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('首稿41标题');
  await dialog.getByTestId('manual-draft-2').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('粘贴标题02');
  await expect(dialog.getByTestId('manual-body')).toHaveValue('粘贴正文02第一段\n\n第二段包含"引号"和段落');
  await dialog.getByTestId('manual-script-more').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(41);
  await dialog.getByTestId('manual-title').fill('第41条标题');
  await dialog.getByTestId('manual-body').fill('第41条正文\n保留续行');
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 41 / 41 条');
  await expect(dialog.getByTestId('manual-script-submit')).toHaveText('添加 41 条到审脚本表');
  await page.screenshot({ path: path.join(evidence, '04-manual-41-desktop.png'), fullPage: false });
  await dialog.getByTestId('manual-script-submit').click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const after41 = await readInputs(main);
  assert.equal(after41.scripts.rows.length, 54);
  const new41 = after41.scripts.rows.slice(13);
  assert.equal(new41.length, 41);
  assert.equal(new41[0].title, '首稿41标题');
  assert.equal(new41[1].title, '粘贴标题02');
  assert.equal(new41[1].bodyText, '粘贴正文02第一段\n\n第二段包含"引号"和段落');
  assert.equal(new41[40].title, '第41条标题');
  assert.equal(new41[40].bodyText, '第41条正文\n保留续行');
  await expectScriptStat(54);
  await page.screenshot({ path: path.join(evidence, '05-review-after-append-desktop.png'), fullPage: false });
  await page.getByTestId('script-tab-prepare').click();
  checks.push('40 条首稿 + 两列粘贴 39 条 + 再加 1 条，一次确认新增 41 条并刷新统计');

  // 8b. 两列 Excel 追加到已有批次：旧稿保持，不覆盖选择或顺序。
  const appendBuffer = await workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('追加页');
    sheet.addRows([
      ['发布标题', '正文'],
      ['Excel追加标题', 'Excel追加正文\n第二段'],
    ]);
  });
  await uploadExcel(appendBuffer, '追加一条.xlsx');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：追加页', { timeout: 15_000 });
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 1 条');
  await expect(page.getByTestId('script-intake-confirm')).toHaveText('确认添加 1 条');
  await page.getByTestId('script-intake-confirm').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const afterExcelAppend = await readInputs(main);
  assert.equal(afterExcelAppend.scripts.rows.length, 55);
  assert.equal(afterExcelAppend.scripts.rows[0].title, '表标题01');
  assert.equal(afterExcelAppend.scripts.rows[54].title, 'Excel追加标题');
  assert.equal(afterExcelAppend.scripts.rows[54].bodyText, 'Excel追加正文\n第二段');
  await expectScriptStat(55);
  await page.getByTestId('script-tab-prepare').click();
  checks.push('两列 Excel 对已有批次只追加 1 条，旧稿顺序与内容保持');

  // 9. 粘贴只填空位、不够自动增加；异常格式不污染。
  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('2');
  await dialog.getByTestId('manual-script-apply').click();
  await dialog.getByTestId('manual-title').fill('已填保留标题');
  await dialog.getByTestId('manual-body').fill('已填保留正文');
  await dialog.getByTestId('manual-paste-open').click();
  await expect(pasteDialog).toBeVisible();
  await pasteDialog.getByLabel('两列内容', { exact: true }).fill(
    '新增一\t新增正文一\n新增二\t新增正文二\n新增三\t新增正文三\n',
  );
  await expect(pasteDialog.getByTestId('manual-paste-result')).toContainText('识别到 3 条');
  await pasteDialog.getByTestId('manual-paste-fill').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(4);
  await dialog.getByTestId('manual-draft-1').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('已填保留标题');
  await dialog.getByTestId('manual-draft-2').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('新增一');
  await dialog.getByTestId('manual-draft-3').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('新增二');
  await dialog.getByTestId('manual-draft-4').click();
  await expect(dialog.getByTestId('manual-title')).toHaveValue('新增三');
  await dialog.getByTestId('manual-script-close').click();
  await discardDialog.getByRole('button', { name: '放弃并关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  assert.equal((await readInputs(main)).scripts.rows.length, 55);
  checks.push('两列粘贴只填空白位，已填不覆盖，不够自动增加');

  // 10. 窄窗口长稿/滚动列表/底部按钮、焦点约束与关闭回焦。
  await page.setViewportSize({ width: 720, height: 760 });
  await manualOpen.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('30');
  await dialog.getByTestId('manual-script-apply').click();
  const longBody = Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 段长稿内容，用于验证窄窗口滚动。`).join('\n');
  await dialog.getByTestId('manual-body').fill(longBody);
  await dialog.getByTestId('manual-title').fill('窄窗长稿');
  const lastDraft = dialog.getByTestId('manual-draft-30');
  await lastDraft.scrollIntoViewIfNeeded();
  await lastDraft.click();
  await dialog.getByTestId('manual-title').fill('窄窗末稿');
  await dialog.getByTestId('manual-body').fill('窄窗末稿正文');
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 2 / 30 条');
  await dialog.getByTestId('manual-draft-1').click();
  await expect(dialog.getByTestId('manual-body')).toHaveValue(longBody);
  const narrow = await page.evaluate(() => {
    const dialogElement = document.querySelector('[role="dialog"][aria-labelledby="manual-script-title"]');
    const list = document.querySelector('[data-testid="manual-drafts-list"]');
    const body = document.querySelector('[data-testid="manual-body"]');
    const submit = document.querySelector('[data-testid="manual-script-submit"]');
    const rect = element => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height) };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      dialog: rect(dialogElement),
      list: { ...rect(list), scrollHeight: list?.scrollHeight ?? 0, clientHeight: list?.clientHeight ?? 0 },
      body: { ...rect(body), scrollHeight: body?.scrollHeight ?? 0, clientHeight: body?.clientHeight ?? 0 },
      submit: rect(submit),
    };
  });
  assert(narrow.dialog && narrow.dialog.top >= 0 && narrow.dialog.bottom <= narrow.viewport.height + 1,
    `窄窗口弹窗应留在视口内：${JSON.stringify(narrow)}`);
  assert(narrow.submit && narrow.submit.top >= 0 && narrow.submit.bottom <= narrow.viewport.height + 1,
    `窄窗口底部提交按钮应可操作：${JSON.stringify(narrow)}`);
  assert(narrow.list.scrollHeight > narrow.list.clientHeight, '窄窗口稿件列表应可独立滚动');
  assert(narrow.body.scrollHeight > narrow.body.clientHeight, '长稿正文应在自身区域滚动');
  const submitNarrow = dialog.getByTestId('manual-script-submit');
  await expect(submitNarrow).toBeEnabled();
  await submitNarrow.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"][aria-labelledby="manual-script-title"]'))),
    true, 'Tab 焦点约束在弹窗内');
  await dialog.getByTestId('manual-script-close').focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"][aria-labelledby="manual-script-title"]'))),
    true, 'Shift+Tab 焦点约束在弹窗内');
  await page.screenshot({ path: path.join(evidence, '06-manual-narrow.png'), fullPage: false });
  await page.keyboard.press('Escape');
  await discardDialog.getByRole('button', { name: '放弃并关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(manualOpen).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  checks.push('窄窗口长稿与列表滚动、底部按钮可达、键盘焦点约束和关闭回焦');

  // 11. 旧六列表独立入口：空批次直接导入；已有脚本替换前必须明确勾选影响范围。
  const legacy = await openNewProject('LEGACY04', '旧入口回归');
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  const legacyBuffer = count => workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('旧六列');
    sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
    for (let index = 1; index <= count; index += 1) {
      sheet.addRow([index, '抖音', 1, 5, '【M1】', `旧表第${count}批正文${index}`]);
    }
  });
  const oldInput = page.getByLabel('选择脚本表', { exact: true });
  await oldInput.setInputFiles({
    name: '旧表一.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await legacyBuffer(2),
  });
  await expect(page.getByText(/待确认：旧表一\.xlsx/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: '确认导入 2 条', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '确认导入 2 条', exact: true }).click();
  await expect(page.getByText('已保存 2 条脚本表资料，刷新或重新打开批次后仍可查看。', { exact: true }).filter({ visible: true }))
    .toBeVisible({ timeout: 15_000 });
  assert.equal((await readInputs(legacy)).scripts.rows.length, 2);
  await oldInput.setInputFiles({
    name: '旧表二.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await legacyBuffer(3),
  });
  await expect(page.getByText(/待确认：旧表二\.xlsx/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/将替换当前批次已有 2 条脚本/)).toBeVisible();
  const replaceCheckbox = page.getByRole('checkbox', {
    name: '我已知晓：确认后替换当前批次已有脚本、勾选和份数',
    exact: true,
  });
  const confirmReplace = page.getByRole('button', { name: '确认导入 3 条', exact: true });
  await expect(confirmReplace).toBeDisabled();
  await replaceCheckbox.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, '07-legacy-replace-warning.png'), fullPage: false });
  await replaceCheckbox.check();
  await expect(confirmReplace).toBeEnabled();
  await confirmReplace.click();
  await expect(page.getByText('已保存 3 条脚本表资料，刷新或重新打开批次后仍可查看。', { exact: true }).filter({ visible: true }))
    .toBeVisible({ timeout: 15_000 });
  const afterLegacyReplace = await readInputs(legacy);
  assert.equal(afterLegacyReplace.scripts.rows.length, 3);
  assert(afterLegacyReplace.scripts.rows.every(row => row.bodyText.includes('旧表第3批')));
  checks.push('旧六列表独立入口可用，替换已有脚本前明确提示并需勾选确认');

  // 12. 外部变更导致 409：保留输入/预览，刷新批次版本后携同一批内容重试，不重复写入。
  const conflict = await openNewProject('CONFLICT04', '版本冲突恢复');
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  const conflictUrls = formulaUrls(conflict.batchId, conflict.projectId);
  const conflictRequests = [];
  const onConflictRequest = request => {
    if (request.method() === 'POST' && /\/formula\/script-append\?/.test(request.url())) {
      conflictRequests.push(request.postDataJSON());
    }
  };
  page.on('request', onConflictRequest);
  const conflictManualOpen = page.getByRole('button', { name: '＋ 手动添加脚本', exact: true });
  const conflictDialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await conflictManualOpen.click();
  await expect(conflictDialog).toBeVisible();
  await conflictDialog.getByTestId('manual-title').fill('冲突手稿标题');
  await conflictDialog.getByTestId('manual-body').fill('冲突手稿正文\n第二段');
  await json(`${conflictUrls.base}/script-append${conflictUrls.query}`, {
    requestId: 'external-before-manual-conflict', expectedRevision: 0,
    scripts: [{ title: '外部先写入稿', bodyText: '外部先写入正文' }],
  });
  const manualConflictStart = conflictRequests.length;
  const manualConflictResponse = page.waitForResponse(response =>
    /\/formula\/script-append\?/.test(response.url()) && response.request().method() === 'POST' && response.status() === 409);
  await conflictDialog.getByTestId('manual-script-submit').click();
  await manualConflictResponse;
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog.getByTestId('manual-title')).toHaveValue('冲突手稿标题');
  await expect(conflictDialog.getByTestId('manual-body')).toHaveValue('冲突手稿正文\n第二段');
  await expect(conflictDialog.getByTestId('manual-submit-error')).toContainText(/其他页面更新|刷新/);
  const manualRefresh = conflictDialog.getByTestId('manual-refresh-retry');
  await expect(manualRefresh).toHaveText(/刷新版本并重试/);
  await manualRefresh.click();
  await expect(conflictDialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const afterManualConflict = await readInputs(conflict);
  assert.equal(afterManualConflict.revision, 2);
  assert.deepEqual(afterManualConflict.scripts.rows.map(row => row.title), ['外部先写入稿', '冲突手稿标题']);
  assert.equal(afterManualConflict.scripts.rows[1].bodyText, '冲突手稿正文\n第二段');
  const manualRetryBodies = conflictRequests.slice(manualConflictStart);
  assert.equal(manualRetryBodies.length, 2);
  assert.deepEqual(manualRetryBodies.map(body => body.expectedRevision), [0, 1]);
  assert.equal(manualRetryBodies[0].requestId, manualRetryBodies[1].requestId);
  assert.deepEqual(manualRetryBodies[0].scripts, manualRetryBodies[1].scripts,
    '刷新版本重试必须携带同一批手动稿内容');
  checks.push('手动稿 409 后保留输入，刷新版本并携同一批内容重试成功且不重复');

  await page.getByTestId('script-tab-prepare').click();
  const conflictWorkbook = await workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('冲突表');
    sheet.addRows([
      ['标题', '文案'],
      ['冲突表格标题', '冲突表格正文\n第二段'],
      ['冲突补齐标题', ''],
    ]);
  });
  await uploadExcel(conflictWorkbook, '冲突表.xlsx');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：冲突表', { timeout: 15_000 });
  await page.getByLabel('第 3 行文案', { exact: true }).fill('冲突表补齐正文');
  await json(`${conflictUrls.base}/script-append${conflictUrls.query}`, {
    requestId: 'external-before-excel-conflict', expectedRevision: 2,
    scripts: [{ title: '外部Excel冲突稿', bodyText: '外部Excel冲突正文' }],
  });
  const excelConflictStart = conflictRequests.length;
  const excelConflictResponse = page.waitForResponse(response =>
    /\/formula\/script-append\?/.test(response.url()) && response.request().method() === 'POST' && response.status() === 409);
  await page.getByTestId('script-intake-confirm').click();
  await excelConflictResponse;
  await expect(page.getByTestId('script-intake-confirm-summary')).toContainText('将添加 2 条');
  await expect(page.getByLabel('第 3 行文案', { exact: true })).toHaveValue('冲突表补齐正文');
  const excelRefresh = page.getByTestId('script-intake-refresh-retry');
  await expect(excelRefresh).toHaveText(/刷新版本并重试/);
  await excelRefresh.click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const afterExcelConflict = await readInputs(conflict);
  assert.equal(afterExcelConflict.revision, 4);
  assert.deepEqual(afterExcelConflict.scripts.rows.map(row => row.title),
    ['外部先写入稿', '冲突手稿标题', '外部Excel冲突稿', '冲突表格标题', '冲突补齐标题']);
  const excelRetryBodies = conflictRequests.slice(excelConflictStart);
  assert.equal(excelRetryBodies.length, 2);
  assert.deepEqual(excelRetryBodies.map(body => body.expectedRevision), [2, 3]);
  assert.equal(excelRetryBodies[0].requestId, excelRetryBodies[1].requestId);
  assert.deepEqual(excelRetryBodies[0].scripts, excelRetryBodies[1].scripts,
    '刷新版本重试必须携带同一批 Excel 预览及补齐内容');
  checks.push('Excel 预览 409 后保留预览和补齐输入，刷新版本并携同一批内容重试成功且不重复');

  // 13. 刷新后仍有待确认草稿：保留输入并给出可恢复提示，随后仍可再次操作。
  await page.getByTestId('script-tab-prepare').click();
  await conflictManualOpen.click();
  await expect(conflictDialog).toBeVisible();
  await conflictDialog.getByTestId('manual-title').fill('仍冲突手稿');
  await conflictDialog.getByTestId('manual-body').fill('仍冲突手稿正文');
  await json(`${conflictUrls.base}/script-append${conflictUrls.query}`, {
    requestId: 'external-before-pending-conflict', expectedRevision: 4,
    scripts: [{ title: '外部修订稿', bodyText: '外部修订正文' }],
  });
  const pendingDraftBook = await workbookBuffer(workbook => {
    const sheet = workbook.addWorksheet('脚本');
    sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
    sheet.addRow([1, '抖音', 1, 5, '【M1】', '另行待确认的草稿正文']);
  });
  const pendingDraftResponse = await fetch(
    `${origin}${conflictUrls.base}/imports${conflictUrls.query}&kind=scripts&revision=5&filename=${encodeURIComponent('外部待确认.xlsx')}`,
    { method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      body: pendingDraftBook },
  );
  assert.equal(pendingDraftResponse.status, 201, await pendingDraftResponse.text());
  const pendingConflictStart = conflictRequests.length;
  const pendingFirstConflict = page.waitForResponse(response =>
    /\/formula\/script-append\?/.test(response.url()) && response.request().method() === 'POST' && response.status() === 409);
  await conflictDialog.getByTestId('manual-script-submit').click();
  await pendingFirstConflict;
  const pendingRefresh = conflictDialog.getByTestId('manual-refresh-retry');
  await expect(pendingRefresh).toBeVisible();
  const pendingRetryResponse = page.waitForResponse(response =>
    /\/formula\/script-append\?/.test(response.url()) && response.request().method() === 'POST' && response.status() === 409);
  await pendingRefresh.click();
  await pendingRetryResponse;
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog.getByTestId('manual-title')).toHaveValue('仍冲突手稿');
  await expect(conflictDialog.getByTestId('manual-body')).toHaveValue('仍冲突手稿正文');
  await expect(conflictDialog.getByTestId('manual-submit-error')).toContainText(/待确认|预览/);
  await expect(conflictDialog.getByTestId('manual-refresh-retry')).toBeVisible();
  const pendingRetryBodies = conflictRequests.slice(pendingConflictStart);
  assert.equal(pendingRetryBodies.length, 2);
  assert.deepEqual(pendingRetryBodies[0].scripts, pendingRetryBodies[1].scripts);
  assert.deepEqual(pendingRetryBodies.map(body => body.expectedRevision), [4, 5]);
  await conflictDialog.getByTestId('manual-script-close').click();
  await page.getByRole('alertdialog', { name: '放弃本次尚未添加的稿件？', exact: true })
    .getByRole('button', { name: '放弃并关闭', exact: true }).click();
  await expect(conflictDialog).toHaveCount(0);
  page.off('request', onConflictRequest);
  checks.push('刷新后仍遇待确认草稿时保留手动稿输入并提示可恢复冲突');

  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    main,
    legacy,
    checks,
    counts: { afterExcel: 5, afterLostResponse: 13, afterRetry: 13, after41: 54, afterExcelAppend: 55 },
    appendRetry: { requests: appendRequests, sameRequestId: appendBodies[0]?.requestId === appendBodies[1]?.requestId },
    narrow,
    pageErrors,
  }, null, 2));
  console.log(`PASS script intake UI: ${checks.length} 组验收通过`);
  for (const check of checks) console.log(`- ${check}`);
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    await stopTestServer(server, origin).catch(() => {
      if (server?.exitCode === null) server.kill('SIGKILL');
    });
  }
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch { /* 临时目录留给系统清理 */ }
}
