// 生产界面 + 公共 API + 本机回环假模型；SQLite、文件、sharp 切片都是真的。
// 先 npm run build，再 node scripts/viral-selling-points.playwright.test.mjs。
// 覆盖：选「AI 写脚本」、导入详情页、提取卖点、限定与原文、勾选保存、换批次回读、
// 重新提取生成版本、停止与继续、导入脚本表原流程不变。不调用任何真实收费模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-selling-points-ui-'));
const evidence = path.resolve(process.env.VIRAL_SELLING_POINTS_EVIDENCE || 'outputs/verification/05-viral-selling-points');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const calls = [];
const fixtureErrors = [];
let holdPage = null;
let held = null;
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    const images = typeof content === 'string' ? [] : content.filter(part => part.type === 'image_url');
    let answer;
    if (prompt.task === 'extract_detail_page_selling_points') {
      calls.push({ kind: 'extract', pageIndex: prompt.page.pageIndex, images: images.length, start: prompt.tileRange.start });
      // 每页只发一批切片；只在本页第一批里给卖点。
      if (prompt.tileRange.start !== 1) answer = { productName: '', category: '', brand: '', sellingPoints: [] };
      else if (prompt.page.pageIndex === 0) {
        answer = { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [{
          title: '加厚坐垫', factText: '座垫厚 12 厘米', evidenceQuote: '座垫厚 12cm',
          tileRefs: ['tile_1'], limits: [{ kind: 'source', text: '数据来自内部检测' }], confidence: 'high',
        }] };
      } else {
        answer = { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [{
          title: '小 Q 簧内芯', factText: '采用小 Q 簧内芯', evidenceQuote: '小Q簧内芯升级',
          tileRefs: ['tile_1'], limits: [], confidence: 'medium',
        }] };
      }
      if (holdPage === prompt.page.pageIndex) {
        await new Promise(resolve => { held = resolve; });
        // 停止提取会中止这个请求；已断开的连接不再写响应，避免污染假模型日志。
        if (response.destroyed || response.writableEnded) return;
      }
    } else if (prompt.task === 'visual_evidence_closed_question') {
      calls.push({ kind: 'recheck', claim: prompt.claim });
      answer = { quote: prompt.claim.includes('12cm') ? '座垫厚 12cm（内部检测）' : null };
    } else if (prompt.task === 'organize_product_selling_points') {
      calls.push({ kind: 'organize', factIds: prompt.facts.map(fact => fact.id) });
      answer = { sellingPoints: [{
        title: '加厚坐垫与小 Q 簧内芯',
        detail: '座垫厚 12cm，长时间坐也稳；内芯采用小 Q 簧。',
        factIds: prompt.facts.map(fact => fact.id),
      }] };
    } else {
      throw new Error(`未知任务：${prompt.task}`);
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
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

// 合成详情页：1200 宽、约 2500 高，每张切成 3 片，两张共 6 片（每页一批）。
const images = [];
for (const [name, color] of [['详情-1.jpg', '#c33'], ['详情-2.jpg', '#36c']]) {
  const file = path.join(root, name);
  await sharp({ create: { width: 1200, height: 2500, channels: 3, background: color } }).jpeg({ quality: 70 }).toFile(file);
  images.push(file);
}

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
  const exited = new Promise(resolve => owned.once('exit', resolve));
  owned.kill('SIGTERM');
  const timer = setTimeout(() => owned.kill('SIGKILL'), 15_000);
  await exited;
  clearTimeout(timer);
  assert(owned.exitCode === 0 || (process.platform === 'win32' && owned.signalCode === 'SIGTERM'));
}
async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

try {
  await start();
  const provider = await json('/api/providers/script', {
    name: '验收看图模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key', model: 'fixture-vision', supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('VIRAL05');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const detailUrl = `/api/live-mixcut/viral/detail-pages?projectId=${encodeURIComponent(projectId)}`;
  const pointsUrl = `/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(projectId)}`;
  const detail = () => json(detailUrl, undefined, 'GET');
  const points = () => json(pointsUrl, undefined, 'GET');

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  // 默认仍是「导入脚本表」：现有流程原样可见。
  await expect(page.getByRole('radio', { name: '导入脚本表', exact: true })).toBeChecked();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '01-source-choice.png'), fullPage: true });

  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('选择详情页图片', { exact: true })).toBeVisible();
  assert.equal(calls.length, 0, '导入详情页和选模型不调用模型');

  await page.getByLabel('选择详情页图片', { exact: true }).setInputFiles(images);
  await expect.poll(async () => (await detail()).images.length, { timeout: 20_000 }).toBe(2);
  const savedDetail = await detail();
  assert.deepEqual(savedDetail.images.map(image => image.width), [1200, 1200]);
  assert.deepEqual(savedDetail.images.map(image => image.height), [2500, 2500]);
  await expect(page.getByText('详情-1.jpg', { exact: true })).toBeVisible();
  await expect(page.getByText('1200 × 2500 像素', { exact: false }).first()).toBeVisible();
  assert.equal(calls.length, 0, '导入图片本身不花钱');

  // 工单 13：整页只有一个「AI 模型」；没选过时提取按钮不能点，选了存进数据目录。
  const modelSelect = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(modelSelect).toHaveValue('');
  await expect(page.getByRole('button', { name: '提取卖点', exact: true })).toBeDisabled();
  await expect(page.getByText(/先在页面最上面选「AI 模型」/).first()).toBeVisible();
  await modelSelect.selectOption(provider.id);
  await expect.poll(async () => (await json('/api/live-mixcut/ai-model', undefined, 'GET')).selected?.id).toBe(provider.id);
  for (const removed of ['卖点提取模型', '卖点对照模型', '写文案用的文本模型', '配镜用的文本模型', '修改用的文本模型', '表格识别模型']) {
    await expect(page.getByRole('combobox', { name: removed, exact: true })).toHaveCount(0);
  }
  assert.equal(calls.length, 0, '选模型不调用模型');

  await page.getByRole('button', { name: '提取卖点', exact: true }).click();
  await expect.poll(async () => (await points()).run?.state, { timeout: 40_000 }).toBe('completed');
  let view = await points();
  assert.equal(view.revision, 1);
  assert.equal(view.points.length, 1);
  assert.equal(view.points[0].title, '加厚坐垫与小 Q 簧内芯');
  assert.match(view.points[0].factText, /座垫厚 12 厘米/);
  assert.match(view.points[0].detail, /座垫厚 12cm/);
  assert.match(view.points[0].evidence, /座垫厚 12cm/);
  assert.deepEqual(view.points[0].limits.map(limit => limit.kind), ['source']);
  assert.equal(view.points[0].checked, true);
  assert.deepEqual(calls.filter(call => call.kind === 'extract').map(call => call.pageIndex).sort(), [0, 1]);
  assert.equal(calls.filter(call => call.kind === 'recheck').length, 1);
  assert.equal(calls.filter(call => call.kind === 'organize').length, 1);
  assert(calls.filter(call => call.kind === 'extract').every(call => call.images > 0), '看图请求带着切片');

  await expect(page.getByText('加厚坐垫与小 Q 簧内芯')).toBeVisible();
  // 卖点默认收起成一行：勾选框、标题和标签；详解、限定和原文都看不到（工单 13）。
  await expect(page.getByText('限定 1 条', { exact: true })).toBeVisible();
  const pointToggle = page.getByRole('button', { name: /加厚坐垫与小 Q 簧内芯/ });
  await expect(pointToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(view.points[0].detail, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '看依据和限定', exact: true })).toHaveCount(0);
  await expect(page.getByText('数据来源：数据来自内部检测', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看详情页依据', exact: true })).toHaveCount(0);
  const checkbox = page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯', exact: true });
  await expect(checkbox).toBeChecked();
  // 点标题展开详解；限定和原文还在「看依据和限定」里收一层。
  await pointToggle.click();
  await expect(pointToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(view.points[0].detail, { exact: true })).toBeVisible();
  await expect(page.getByText('数据来源：数据来自内部检测', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '看依据和限定', exact: true }).click();
  await expect(page.getByText('数据来源：数据来自内部检测', { exact: true })).toBeVisible();
  await expect(page.getByText('卖点原文', { exact: true })).toBeVisible();
  await expect(page.getByText('详情页原文', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看详情页依据', exact: true }).click();
  await expect(page.getByAltText(/第 1 页 tile_1/, { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '02-selling-points.png'), fullPage: true });
  await page.getByRole('button', { name: '收起详情页依据', exact: true }).click();

  // 勾选保存：取消勾选后刷新页面，回读仍是未勾选。
  await checkbox.click();
  await expect.poll(async () => (await points()).points[0].checked).toBe(false);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯', exact: true })).not.toBeChecked();
  assert.equal(calls.length, 4, '刷新不会发起模型调用');

  // 换批次回读：详情页和卖点库属于任务，第二批看到同一份。
  const secondBatch = (await json(`/api/live-mixcut/batches?projectId=${encodeURIComponent(projectId)}`,
    { projectId, name: '批次 2', copyInputs: false })).batch;
  await page.getByTestId(`live-mixcut-batch-${secondBatch.id}`).getByRole('button').first().click();
  // 切换批次会回到第一步，现有行为和导入脚本表流程一致。
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByText('加厚坐垫与小 Q 簧内芯')).toBeVisible();
  assert.equal((await detail()).images.length, 2, '换批次看到同一份详情页');
  assert.equal((await points()).revision, 1, '换批次看到同一个卖点库版本');
  assert.equal(secondBatch.projectId, projectId);

  // 重新提取生成第 2 版，旧版本可以切回去看。
  await page.getByRole('button', { name: '重新提取卖点', exact: true }).click();
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(2);
  view = await points();
  assert.equal(view.libraries.length, 2);
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(view.libraries.at(-1).id);
  await expect(page.getByText(/正在查看第 1 版（历史版本）/)).toBeVisible();
  await expect(page.getByText('加厚坐垫与小 Q 簧内芯')).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '03-version.png'), fullPage: true });

  // 停止与继续：第二页请求在飞时停止；继续只补这一页，第一页不重新看。
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(view.libraries[0].id);
  holdPage = 1;
  const beforeExtract = calls.filter(call => call.kind === 'extract').length;
  await page.getByRole('button', { name: '重新提取卖点', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.kind === 'extract').length, { timeout: 30_000 }).toBe(beforeExtract + 2);
  await expect(page.getByRole('button', { name: '停止提取', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止提取', exact: true }).click();
  await expect.poll(async () => (await points()).run?.state, { timeout: 20_000 }).toBe('cancelled');
  assert.equal((await points()).revision, 2, '停止不留空版本');
  await expect(page.getByText(/已看完的页面保留/).first()).toBeVisible();
  holdPage = null;
  if (held) { held(); held = null; }

  const pageZeroCalls = calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length;
  const pageOneCalls = calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length;
  await page.getByRole('button', { name: '重新提取卖点', exact: true }).click();
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(3);
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length, pageZeroCalls, '继续不重看已完成的页');
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length, pageOneCalls + 1, '继续只补没完成的页');
  view = await points();
  assert.equal(view.libraries.length, 3);
  await expect(page.getByText('加厚坐垫与小 Q 簧内芯')).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '04-continue.png'), fullPage: true });

  // 回到「导入脚本表」：现有流程和以前一样（上传入口还在，不触发模型）。
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeVisible();
  await expect(page.getByLabel('选择详情页图片', { exact: true })).toHaveCount(0);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);

  // 重开应用：卖点库、勾选和版本都还在，且不会自己开始提取。
  const callCount = calls.length;
  await stop(); await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  // 「AI 模型」存在数据目录里，重开以后不用再选；两步看到的是同一个选择。
  await expect(page.getByRole('combobox', { name: 'AI 模型', exact: true })).toHaveValue(provider.id);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'AI 模型', exact: true })).toHaveValue(provider.id);
  const reopened = await points();
  assert.equal(reopened.revision, 3);
  assert.equal(reopened.points.length, 1);
  assert.equal(reopened.points[0].checked, true, '新版本默认勾选');
  const firstRevision = await json(`${pointsUrl}&libraryId=${encodeURIComponent(reopened.libraries.at(-1).id)}`, undefined, 'GET');
  assert.equal(firstRevision.points[0].checked, false, '旧版本的勾选也保留');
  assert.equal(calls.length, callCount, '重开后读取不会调用模型');

  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId: project.batchId, secondBatchId: secondBatch.id,
    revisions: reopened.revision, libraries: reopened.libraries.length,
    calls: calls.map(call => ({ kind: call.kind, pageIndex: call.pageIndex, images: call.images })),
    pageErrors, fixtureErrors, restartReadback: true,
  }, null, 2));
  console.log('production viral selling points UI passed: source choice, detail import, extraction, limits, checks, batch reuse, versions, stop/continue, restart');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
  }
  throw error;
} finally {
  if (held) held();
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
