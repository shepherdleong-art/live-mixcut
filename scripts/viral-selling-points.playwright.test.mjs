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
import Database from 'better-sqlite3';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-selling-points-ui-'));
const evidence = path.resolve(process.env.VIRAL_SELLING_POINTS_EVIDENCE || 'outputs/verification/05-viral-selling-points');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const calls = [];
const fixtureErrors = [];
let holdPage = null;
let held = null;
let holdStage = null;
let differentProduct = false;
let terminalExtractPage = null;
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
      if (terminalExtractPage === prompt.page.pageIndex) {
        response.writeHead(451, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          error: { message: '内容审核拒绝：提示词 sk-test-secret https://signed.example/raw', code: 'content_policy_violation' },
        }));
        return;
      }
      // 每页只发一批切片；只在本页第一批里给卖点。
      if (prompt.tileRange.start !== 1) answer = { productName: '', category: '', brand: '', sellingPoints: [] };
      else if (prompt.page.pageIndex === 0) {
        answer = { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [{
          title: '加厚坐垫', factText: '座垫厚 12 厘米', evidenceQuote: '座垫厚 12cm',
          tileRefs: ['tile_1'], limits: [{ kind: 'source', text: '数据来自内部检测' }], confidence: 'high',
        }] };
      } else {
        answer = { productName: differentProduct ? '玻璃餐桌 B200' : '云朵沙发 A100', category: differentProduct ? '餐桌' : '沙发', brand: '云朵家居', sellingPoints: [{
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
        title: prompt.facts.length === 1 ? '加厚坐垫' : '加厚坐垫与小 Q 簧内芯',
        detail: prompt.facts.length === 1 ? '座垫厚 12cm。' : '座垫厚 12cm，内芯采用小 Q 簧。',
        factIds: prompt.facts.map(fact => fact.id),
      }] };
    } else if (prompt.task === 'summarize_product_selling_points') {
      const groupIds = prompt.groups.map(group => group.id);
      answer = {
        productSummary: '这款沙发采用加厚坐垫与小 Q 簧内芯。',
        themes: [{
          title: '加厚坐垫与小 Q 簧内芯', detail: '座垫厚 12cm，内芯采用小 Q 簧。', kind: 'core', groupIds,
          visibleRequirements: [{ text: '查看座垫厚度与内芯结构', groupIds }],
        }],
      };
    } else {
      throw new Error(`未知任务：${prompt.task}`);
    }
    if (holdStage === prompt.task) await new Promise(resolve => { held = resolve; });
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

// 使用未压缩的 PNG，使合计大小和单独追加的第二张都超过 10 MiB。
const images = [];
for (const [name, color, height] of [['详情-1.png', '#c33', 2500], ['详情-2.png', '#36c', 3100]]) {
  const file = path.join(root, name);
  await sharp({ create: { width: 1200, height, channels: 3, background: color } }).png({ compressionLevel: 0 }).toFile(file);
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
  const otherProvider = await json('/api/providers/script', {
    name: '验收第二看图模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key', model: 'fixture-vision-2', supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1894, height: 940 } });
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
  const comparisonRowCount = () => {
    const local = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true });
    try {
      return local.prepare('SELECT count(*) AS count FROM live_mixcut_viral_comparisons').get().count;
    } finally { local.close(); }
  };
  const extractionPosts = [];
  const pointPatches = [];
  // 工单 07：共享卖点库按主题分组，默认收起主题；事实/详解/依据在主题展开后再展开事实查看。
  const themeToggleOf = title => page.getByRole('button', { name: new RegExp(`(展开|收起)核心卖点主题.*${title}`) });
  const ensureThemeExpanded = async title => {
    const toggle = themeToggleOf(title);
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  };
  const ensureFactExpanded = async title => {
    const toggle = page.getByRole('button', { name: new RegExp(`(展开|收起)卖点事实 ${title}$`) });
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  };
  page.on('request', request => {
    if (!request.url().startsWith(`${origin}${pointsUrl}`)) return;
    try {
      if (request.method() === 'POST') extractionPosts.push(request.postDataJSON());
      if (request.method() === 'PATCH') pointPatches.push(request.postDataJSON());
    } catch { /* ignore non-JSON request */ }
  });

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeChecked();
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '01-source-choice.png'), fullPage: true });

  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toHaveCount(0);
  // 工单 06：详情页管理与卖点提取入口移到第一步「准备素材」；第二步只保留写稿与共享卖点库。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByLabel('选择详情页图片', { exact: true })).toBeVisible();
  assert.equal(calls.length, 0, '导入详情页和选模型不调用模型');

  const upload = page.getByLabel('选择详情页图片', { exact: true });
  await upload.setInputFiles(images);
  await expect(page.getByText(/导入 2 张/)).toBeVisible();
  const savedDetail = await detail();
  assert.deepEqual(savedDetail.images.map(image => image.width), [1200, 1200]);
  assert.deepEqual(savedDetail.images.map(image => image.height), [2500, 3100]);
  const filenames = images.map(file => path.basename(file));
  assert.deepEqual(savedDetail.images.map(image => image.sourceName), filenames);
  await page.getByRole('listitem').filter({ hasText: filenames[1] }).getByRole('button', { name: '删除' }).click();
  await expect(page.getByText(filenames[1], { exact: true })).toHaveCount(0);
  await upload.setInputFiles(images[1]);
  await expect(page.getByText(/导入 1 张/)).toBeVisible();
  assert.deepEqual((await detail()).images.map(image => image.sourceName), filenames);
  await expect(page.getByText(filenames[0], { exact: true })).toBeVisible();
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

  const detailSection = page.getByRole('region', { name: '详情页', exact: true });
  const extract = detailSection.getByRole('button', { name: '提取卖点', exact: true });
  await expect(extract).toBeInViewport({ ratio: 1 });
  // 第一版只用第一张图，稍后复现已有卖点时追加第二张的场景。
  await detailSection.getByRole('listitem').filter({ hasText: filenames[1] }).getByRole('button', { name: '删除' }).click();
  await expect(page.getByText(filenames[1], { exact: true })).toHaveCount(0);
  holdStage = 'visual_evidence_closed_question';
  await extract.click();
  const progress = page.getByRole('group', { name: '卖点提取进度' });
  const progressBar = name => progress.getByRole('progressbar', { name, exact: true });
  await expect(progress).toContainText('正在核验证据', { timeout: 20_000 });
  await expect(progressBar('读取详情页')).toHaveAttribute('aria-valuetext', '3/3 片');
  await expect(progressBar('证据核验')).toHaveAttribute('aria-valuenow', '0');
  await expect(progressBar('证据核验')).toHaveAttribute('aria-valuemax', '1');
  await expect(progress).toContainText('已用');
  holdStage = 'organize_product_selling_points';
  held();
  held = null;
  await expect(progress).toContainText('正在整理卖点', { timeout: 20_000 });
  await expect(progressBar('证据核验')).toHaveAttribute('aria-valuetext', '1/1 条');
  await expect(progressBar('整理卖点')).toHaveAttribute('aria-valuetext', '0/1 组');
  await expect(progressBar('整理卖点')).toHaveAttribute('aria-valuenow', '0');
  await expect(page.getByText(/正在读取详情页，提取完成后/)).toHaveCount(0);
  await progress.screenshot({ path: path.join(evidence, '00-progress.png') });
  holdStage = null;
  held();
  held = null;
  await expect.poll(async () => (await points()).run?.state, { timeout: 40_000 }).toBe('completed');
  await expect(progress).toHaveCount(0);
  let view = await points();
  assert.equal(view.revision, 1);
  assert.equal(view.points.length, 1);
  assert.equal(view.points[0].title, '加厚坐垫');
  assert.match(view.points[0].factText, /座垫厚 12 厘米/);
  assert.match(view.points[0].detail, /座垫厚 12cm/);
  assert.match(view.points[0].evidence, /座垫厚 12cm/);
  assert.deepEqual(view.points[0].limits.map(limit => limit.kind), ['source']);
  assert.equal(view.points[0].checked, true);
  assert.deepEqual(calls.filter(call => call.kind === 'extract').map(call => call.pageIndex), [0]);
  assert.equal(calls.filter(call => call.kind === 'recheck').length, 1);
  assert.equal(calls.filter(call => call.kind === 'organize').length, 1);
  assert(calls.filter(call => call.kind === 'extract').every(call => call.images > 0), '看图请求带着切片');

  // 工单 06：就绪后第一步展示产品概括、核心卖点摘要与去准备脚本入口。
  await expect(page.getByTestId('selling-point-product-summary')).toContainText('这款沙发采用加厚坐垫与小 Q 簧内芯');
  await expect(page.getByTestId('selling-point-summary')).toContainText('核心卖点');
  await expect(page.getByRole('button', { name: '去准备脚本', exact: true })).toBeVisible();

  // 写稿在第二步「脚本与口播 → AI 写脚本」；卖点清单与摘要也在第二步展示（同一任务、同一卖点库）。
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByRole('region', { name: '卖点与脚本' })).toBeVisible();
  await expect(page.getByText('限定 1 条', { exact: true })).toBeVisible();
  // 工单 07：共享主题默认收起成一行（组勾选框、标题、标签）；点主题后再展开事实看详解与依据。
  const pointToggle = themeToggleOf('加厚坐垫与小 Q 簧内芯');
  await expect(pointToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(view.points[0].detail, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '看依据和限定', exact: true })).toHaveCount(0);
  await expect(page.getByText('数据来源：数据来自内部检测', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看详情页依据', exact: true })).toHaveCount(0);
  const generate = page.getByRole('button', { name: '生成脚本', exact: true });
  const missingChecks = page.getByText('至少勾选一条卖点才能写脚本', { exact: true });
  // 工单 09 后三栏选题策划在第二步顶部，旧版写稿/卖点面板保留在其下方；视口断言前先滚入旧面板。
  await generate.scrollIntoViewIfNeeded();
  await expect(generate).toBeInViewport({ ratio: 1 });
  await expect(generate).toBeDisabled();
  await page.getByRole('button', { name: '去准备素材' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '去准备素材' })).toBeInViewport({ ratio: 1 });
  await expect(missingChecks).toHaveCount(0);
  await page.getByLabel('淘宝信息流 写几条', { exact: true }).fill('3');
  // 点主题展开：主题组三态勾选与事实行出现；事实详解和原文仍在下一层。
  await pointToggle.click();
  await expect(pointToggle).toHaveAttribute('aria-expanded', 'true');
  const checkbox = page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫', exact: true });
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(view.points[0].detail, { exact: true })).toHaveCount(0);
  await ensureFactExpanded('加厚坐垫');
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
  await expect.poll(() => pointPatches.filter(patch => patch.action === 'checks').at(-1)?.providerId)
    .toBe(provider.id);
  await expect(generate).toBeDisabled();
  await expect(missingChecks).toBeVisible();
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('3');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫', exact: true })).not.toBeChecked();
  assert.equal(calls.length, 3, '刷新不会发起模型调用');

  // 换批次回读：详情页和卖点库属于任务，第二批看到同一份。
  const secondBatch = (await json(`/api/live-mixcut/batches?projectId=${encodeURIComponent(projectId)}`,
    { projectId, name: '批次 2', copyInputs: false })).batch;
  await page.getByTestId(`live-mixcut-batch-${secondBatch.id}`).getByRole('button').first().click();
  // 切换批次会回到第一步，现有行为和导入脚本表流程一致。
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(page.getByText('加厚坐垫', { exact: true })).toBeVisible();
  assert.equal((await detail()).images.length, 1, '换批次看到同一份详情页');
  assert.equal((await points()).revision, 1, '换批次看到同一个卖点库版本');
  assert.equal(secondBatch.projectId, projectId);

  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await upload.setInputFiles(images[1]);
  await expect(detailSection.getByText('本次导入 1 张，当前共 2 张', { exact: true })).toBeVisible();
  const reextract = detailSection.getByRole('button', { name: '重新提取卖点', exact: true });
  await expect(reextract).toBeEnabled();
  await expect(reextract).toBeInViewport({ ratio: 1 });
  await expect(detailSection.getByText(/详情页已更新/)).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'two-pages-extract-action.png') });
  await page.setViewportSize({ width: 1426, height: 900 });
  await reextract.click();
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(2);
  view = await points();
  assert.equal(view.libraries.length, 2);
  assert.deepEqual(view.library.report.pages.map(item => item.filename), filenames);
  assert.equal(view.points[0].title, '加厚坐垫与小 Q 簧内芯');
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByTestId('script-tab-prepare')).toBeInViewport({ ratio: 1 });
  await generate.scrollIntoViewIfNeeded();
  await expect(generate).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: path.join(evidence, 'two-page-result-and-writer.png') });
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await page.mouse.wheel(0, -900);
  await expect(reextract).toBeInViewport({ ratio: 1 });
  assert.deepEqual(calls.filter(call => call.kind === 'extract').slice(1).map(call => call.pageIndex).sort(), [0, 1]);
  await expect(detailSection.getByText(/详情页已更新/)).toHaveCount(0);
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(view.libraries.at(-1).id);
  await expect(page.getByText(/正在查看第 1 版（历史版本）/)).toBeVisible();
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(page.getByText('加厚坐垫', { exact: true })).toBeVisible();
  const historicalFactCheckbox = page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫', exact: true });
  await expect(historicalFactCheckbox).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /^勾选主题 加厚坐垫与小 Q 簧内芯/ })).toBeDisabled();
  await page.screenshot({ path: path.join(evidence, '03-version.png'), fullPage: true });

  // 停止与继续：第二页请求在飞时停止；继续只补这一页，第一页不重新看。
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(view.libraries[0].id);
  holdPage = 1;
  const beforeExtract = calls.filter(call => call.kind === 'extract').length;
  await page.getByRole('button', { name: '重新提取卖点', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.kind === 'extract').length, { timeout: 30_000 }).toBe(beforeExtract + 2);
  await expect(page.getByRole('button', { name: '停止提取', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止提取', exact: true }).click();
  await expect.poll(() => pointPatches.filter(patch => patch.action === 'cancel').at(-1)?.providerId)
    .toBe(provider.id);
  await expect.poll(async () => (await points()).run?.state, { timeout: 20_000 }).toBe('cancelled');
  assert.equal((await points()).revision, 2, '停止不留空版本');
  await expect(page.getByText(/已完成的切片批次保留/).first()).toBeVisible();
  holdPage = null;
  if (held) { held(); held = null; }

  const continueButton = page.getByRole('button', { name: '继续提取', exact: true });
  await expect(continueButton).toBeVisible();
  await expect(reextract).toBeVisible();
  const interruptedRunId = (await points()).run.id;

  // 换模型后后端计算的断点元数据立即失效；显式过期续提不发起模型调用。
  await modelSelect.selectOption(otherProvider.id);
  await expect(continueButton).toHaveCount(0);
  await expect(page.getByText(/AI 模型或运行方式已变化/)).toBeVisible();
  const callsBeforeStaleResume = calls.length;
  const staleResponse = await fetch(`${origin}${pointsUrl}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: (await points()).revision, providerId: otherProvider.id, batchId: secondBatch.id,
      intent: { mode: 'resume', runId: interruptedRunId },
    }),
  });
  assert.equal(staleResponse.status, 409);
  const removedProvider = await fetch(`${origin}${pointsUrl}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: (await points()).revision, providerId: 'removed-provider',
      intent: { mode: 'resume', runId: interruptedRunId } }),
  });
  assert.equal(removedProvider.status, 409);
  assert.match((await removedProvider.json()).message, /刷新/);
  assert.equal(calls.length, callsBeforeStaleResume, '过期续提在模型调用前拒绝');
  await modelSelect.selectOption(provider.id);
  await expect(continueButton).toBeVisible();

  const pageZeroCalls = calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length;
  const pageOneCalls = calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length;
  await continueButton.click();
  await expect.poll(() => extractionPosts.at(-1)?.intent?.mode).toBe('resume');
  assert.equal(extractionPosts.at(-1)?.intent?.runId, interruptedRunId, '继续提取提交上次运行编号');
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(3);
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length, pageZeroCalls, '继续不重看已完成的页');
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length, pageOneCalls + 1, '继续只补没完成的页');
  view = await points();
  assert.equal(view.libraries.length, 3);
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯' })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '04-continue.png'), fullPage: true });

  // 「重新提取卖点」是显式 fresh：即使刚有兼容断点，也从第一批重看全部切片。
  const pageZeroBeforeFresh = calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length;
  const pageOneBeforeFresh = calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length;
  await reextract.click();
  await expect.poll(() => extractionPosts.at(-1)?.intent?.mode).toBe('fresh');
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(4);
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 0).length, pageZeroBeforeFresh + 1,
    '重新提取从第一页第一批重看');
  assert.equal(calls.filter(call => call.kind === 'extract' && call.pageIndex === 1).length, pageOneBeforeFresh + 1,
    '重新提取从第二页第一批重看');

  // 终止类 451：整轮失败、旧 ready 版本保持可读，面板只显示 01 的本地安全文案。
  const comparisonRowsBeforeFailure = comparisonRowCount();
  terminalExtractPage = 1;
  await reextract.click();
  const failure = page.getByRole('region', { name: '卖点与脚本' }).getByRole('alert').filter({ hasText: '上游内容审核拒绝' });
  await expect(failure).toContainText('仍可使用第 4 版的 1 条卖点', { timeout: 40_000 });
  await expect(failure.getByText('卖点提取未完成', { exact: false })).toBeInViewport({ ratio: 1 });
  await expect(failure.getByText('上游内容审核拒绝', { exact: false })).toBeInViewport({ ratio: 1 });
  assert.doesNotMatch(await failure.innerText(), /sk-test-secret|signed\.example|提示词/);
  assert.equal((await points()).revision, 4, '终止错误不发布半成品');
  assert.equal(comparisonRowCount(), comparisonRowsBeforeFailure, '失败运行不得拿旧卖点库触发自动对照');
  const failedRunCheckbox = page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯' });
  await ensureThemeExpanded('加厚坐垫与小 Q 簧内芯');
  await expect(failedRunCheckbox).toBeInViewport({ ratio: 1 });
  await expect(continueButton).toBeVisible();
  await failedRunCheckbox.click();
  await expect.poll(() => pointPatches.filter(patch => patch.action === 'checks').at(-1)?.providerId)
    .toBe(provider.id);
  await expect(continueButton).toBeVisible();
  await failedRunCheckbox.click();
  await expect.poll(async () => (await points()).points[0].checked).toBe(true);
  await expect(continueButton).toBeVisible();
  terminalExtractPage = null;
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-review').click();
  await page.getByRole('button', { name: '返回准备脚本' }).click();
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(failure).toBeVisible();

  // 回到「导入脚本表」：现有流程和以前一样（上传入口还在，不触发模型）。
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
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
  assert.equal(reopened.revision, 4);
  assert.equal(reopened.points.length, 1);
  assert.equal(reopened.points[0].checked, true, '新版本默认勾选');
  const firstRevision = await json(`${pointsUrl}&libraryId=${encodeURIComponent(reopened.libraries.at(-1).id)}`, undefined, 'GET');
  assert.equal(firstRevision.points[0].checked, false, '旧版本的勾选也保留');
  assert.equal(calls.length, callCount, '重开后读取不会调用模型');

  // 上次 451 留下了第一页的断点。第一步仍有继续/重新提取入口，重新提取须重看第一页。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(continueButton).toBeVisible();
  await reextract.click();
  await expect.poll(async () => (await points()).revision, { timeout: 40_000 }).toBe(5);
  assert.deepEqual(calls.slice(callCount).filter(call => call.kind === 'extract')
    .map(call => call.pageIndex), [0, 1], '有可用断点时重新提取仍重看全部页');
  assert.equal(extractionPosts.at(-1)?.intent?.mode, 'fresh');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  const finalView = await points();
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId: project.batchId, secondBatchId: secondBatch.id,
    revisions: finalView.revision, libraries: finalView.libraries.length,
    calls: calls.map(call => ({ kind: call.kind, pageIndex: call.pageIndex, images: call.images })),
    extractionIntents: extractionPosts.map(post => post.intent),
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
