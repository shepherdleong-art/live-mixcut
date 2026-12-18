// 工单 06 准备素材页验收：双导入（先图后视频 / 先视频后无详情页）、统一开始（05 准备 API）、
// 三项进度与可访问名称、失败单条重试、焦点/筛选跨轮询保持、卖点摘要与去准备脚本入口、
// 1280×720 / 1440×900 主操作可见与无横向溢出、键盘开关详情页预览与预览代理窗口。
// 只使用隔离临时根、合成短视频/图片、固定假模型 HTTP 夹具与假桌面选择桥；不访问真实服务。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import { lunaBoundaryFixture, packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-ui06-'));
const evidence = path.resolve(process.env.PREPARATION_UI_EVIDENCE || 'docs/verification/selling-point-summary-c/after-t06/ui');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const DIRECT_NAME = '直接展示.mp4';
const LARGE_NAME = '大片_需代理.mp4';
const DETAIL_NAMES = ['详情-1.png', '详情-2.png'];
const calls = [];
let holdingVision = false;
const heldVision = [];
let failLargeOnce = false;
const fixtureErrors = [];

const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    let prompt = null;
    try { prompt = JSON.parse(text); } catch { /* 画面/Luna 提示词不是 JSON */ }
    let answer;
    if (prompt && typeof prompt === 'object' && typeof prompt.task === 'string') {
      if (prompt.task === 'extract_detail_page_selling_points') {
        calls.push({ kind: 'extract', pageIndex: prompt.page.pageIndex, start: prompt.tileRange.start });
        if (prompt.tileRange.start !== 1) answer = { productName: '', category: '', brand: '', sellingPoints: [] };
        else if (prompt.page.pageIndex === 0) answer = {
          productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [{
            title: '加厚坐垫', factText: '座垫厚 12 厘米', evidenceQuote: '座垫厚 12cm', tileRefs: ['tile_1'],
            limits: [{ kind: 'source', text: '数据来自内部检测' }], confidence: 'high',
          }],
        };
        else answer = {
          productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [{
            title: '小 Q 簧内芯', factText: '采用小 Q 簧内芯', evidenceQuote: '小Q簧内芯升级', tileRefs: ['tile_1'],
            limits: [], confidence: 'medium',
          }],
        };
      } else if (prompt.task === 'visual_evidence_closed_question') {
        calls.push({ kind: 'recheck', claim: prompt.claim });
        answer = { quote: prompt.claim.includes('12cm') ? '座垫厚 12cm（内部检测）'
          : (prompt.claim.includes('内芯') || prompt.claim.includes('小Q') || prompt.claim.includes('小 Q')) ? '小Q簧内芯升级' : null };
      } else if (prompt.task === 'organize_product_selling_points') {
        calls.push({ kind: 'organize', factCount: prompt.facts.length });
        answer = { sellingPoints: [{
          title: prompt.facts.length === 1 ? '加厚坐垫' : '加厚坐垫与小 Q 簧内芯',
          detail: prompt.facts.length === 1 ? '座垫厚 12cm。' : '座垫厚 12cm，内芯采用小 Q 簧。',
          factIds: prompt.facts.map(fact => fact.id),
        }] };
      } else if (prompt.task === 'summarize_product_selling_points') {
        calls.push({ kind: 'summarize' });
        const groupIds = prompt.groups.map(group => group.id);
        answer = { productSummary: '这款沙发采用加厚坐垫与小 Q 簧内芯。', themes: [{
          title: '加厚坐垫与小 Q 簧内芯', detail: '座垫厚 12cm，内芯采用小 Q 簧。', kind: 'core', groupIds,
          visibleRequirements: [{ text: '查看座垫厚度与内芯结构', groupIds }],
        }] };
      } else throw new Error(`未知任务：${prompt.task}`);
    } else if (Array.isArray(content) && text.includes('真实视频流时长')) {
      const boundary = lunaBoundaryFixture(text, content);
      assert(boundary, 'Luna 端点提示词未识别');
      calls.push({ kind: 'luna', stage: boundary.kind });
      answer = boundary.answer;
    } else if (Array.isArray(content)) {
      const sourceName = text.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
      const total = Number(text.match(/给出\s+(\d+)\s*张/)?.[1]);
      assert(total > 0, '画面分析提示词缺少图片数量');
      assert.equal(content.filter(part => part.type === 'image_url').length, total);
      calls.push({ kind: 'vision', sourceName, total });
      if (holdingVision) await new Promise(resolve => { heldVision.push(resolve); });
      if (failLargeOnce && sourceName.includes(LARGE_NAME)) {
        failLargeOnce = false;
        calls.push({ kind: 'vision_failed', sourceName });
        response.writeHead(451, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: { message: '上游内容审核拒绝' } }));
        return;
      }
      const requirementIds = [...text.matchAll(/要求ID\s+([^\s（]+)/g)].map(match => match[1]);
      answer = { summary: '合成产品展示', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrames: [], folders: [],
        action: { description: '产品展示', kind: 'continuous', startFrame: 1, endFrame: total },
        speech: { onCamera: 'no', reason: '无人出镜' },
        effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '首帧已开始展示' },
          end: { frame: total, certainty: 'clear', reason: '末帧仍在展示' } },
        ...(requirementIds.length ? { sellingPointEvidence: requirementIds.map(requirementId => ({
          requirementId, status: 'supported', seen: true, evidenceFrames: [1, Math.min(total, 2)], subject: '产品',
          part: null, direction: null, observedAction: null, result: null, reason: '固定假模型核对', uncertainReasons: [],
        })) } : {}) };
    } else throw new Error(`未知提示词：${text.slice(0, 80)}`);
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed && !response.writableEnded) {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'fixture contract failed' } }));
    }
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
const socket = net.createServer();
await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let server;
let browser;
let page;
let bridge;
let logs = '';

function makeVideo(file, color, size, seconds) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=${size}:r=24:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 40_000 });
  assert.equal(made.status, 0, made.stderr);
  return file;
}

async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_VOLC_ASR_API_KEY: '', CREATIVE_STUDIO_VOLC_ASR_URL: '', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`服务启动超时: ${logs}`);
}

async function api(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

try {
  await startServer();
  const provider = await api('/api/providers/script', { name: '准备验收假模型', baseUrl: fixtureOrigin,
    apiKey: 'fixture-key', model: 'fixture-vision', supportsVision: true });
  const { project } = await api('/api/live-mixcut/projects', { storeCode: 'K店', productCode: 'PREPUI06', editorName: '技术验收' });
  const batchId = project.batchId;
  const taskUrl = `${origin}/live-mixcut/${project.id}`;
  const prepUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preparation?projectId=${encodeURIComponent(project.id)}`;
  const detailUrl = `/api/live-mixcut/viral/detail-pages?projectId=${encodeURIComponent(project.id)}`;
  const preparation = () => api(prepUrl);

  const inputDir = path.join(root, 'inputs');
  const directVideo = makeVideo(path.join(inputDir, DIRECT_NAME), 'navy', '320x180', 1.0);
  const largeVideo = makeVideo(path.join(inputDir, LARGE_NAME), 'orange', '1440x810', 0.8);
  const detailImages = [];
  for (const [index, color] of [['#c33'], ['#36c']].entries()) {
    const file = path.join(inputDir, DETAIL_NAMES[index]);
    await sharp({ create: { width: 1200, height: 2500, channels: 3, background: color[0] } }).png().toFile(file);
    detailImages.push(file);
  }

  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const startPosts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes(`/batches/${batchId}/formula/preparation`)) startPosts.push(request.url());
  });
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });

  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  const modelSelect = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(modelSelect).toHaveValue('');
  await modelSelect.selectOption(provider.id);
  const start = page.getByTestId('formula-preparation-start');
  await expect(start).toHaveText('开始准备');
  await expect(start).toBeDisabled();

  // 1) 先导入详情页图片：追加、复用、删除、排序、键盘查看/关闭预览；不触发模型。
  const detailInput = page.getByLabel('选择详情页图片', { exact: true });
  await detailInput.setInputFiles([detailImages[0]]);
  await expect(page.getByText('本次导入 1 张，当前共 1 张', { exact: true })).toBeVisible();
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/当前任务详情图\s*1\s*张/);
  await detailInput.setInputFiles([detailImages[1]]);
  await expect(page.getByText('本次导入 1 张，当前共 2 张', { exact: true })).toBeVisible();
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/当前任务详情图\s*2\s*张/);
  await detailInput.setInputFiles([detailImages[0]]);
  await expect(page.getByText('本次导入 0 张，复用 1 张，当前共 2 张', { exact: true })).toBeVisible();
  assert.equal(calls.length, 0, '只选择/导入详情页图片不调用模型');

  await page.getByRole('button', { name: `上移 ${DETAIL_NAMES[1]}`, exact: true }).click();
  await expect.poll(async () => (await api(detailUrl)).images.map(image => image.sourceName))
    .toEqual([DETAIL_NAMES[1], DETAIL_NAMES[0]]);
  await page.getByRole('button', { name: `下移 ${DETAIL_NAMES[1]}`, exact: true }).click();
  await expect.poll(async () => (await api(detailUrl)).images.map(image => image.sourceName))
    .toEqual([DETAIL_NAMES[0], DETAIL_NAMES[1]]);

  const viewButton = page.getByRole('button', { name: `查看 ${DETAIL_NAMES[0]}`, exact: true });
  await viewButton.focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('dialog', { name: '详情页预览' });
  await expect(preview).toBeVisible();
  await expect(preview.getByAltText(`详情页预览 ${DETAIL_NAMES[0]}`, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();

  await page.getByRole('listitem').filter({ hasText: DETAIL_NAMES[1] }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText(`已删除「${DETAIL_NAMES[1]}」`, { exact: true })).toBeVisible();
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/当前任务详情图\s*1\s*张/);
  await detailInput.setInputFiles([detailImages[1]]);
  await expect(page.getByText('本次导入 1 张，当前共 2 张', { exact: true })).toBeVisible();
  assert.equal(calls.length, 0, '删除/重排/复用详情页不调用模型');

  // 2) 再导入实拍视频（桌面选择桥）；首次开启批量代理，仅保存设置不调用模型。
  await bridge.chooseFiles([directVideo, largeVideo]);
  await expect(page.getByText('本次登记 2 个原片，已存在 0 个，失败 0 个。', { exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/本批素材\s*2\s*条/);
  const proxyDialog = page.getByRole('dialog', { name: '预览代理' });
  await expect(proxyDialog).toBeVisible({ timeout: 25_000 });
  await proxyDialog.getByTestId('preview-proxy-enable').click();
  await expect(proxyDialog.getByText('本批次已开启后台代理', { exact: true })).toBeVisible();
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).focus();
  await page.keyboard.press('Enter');
  await expect(proxyDialog).toHaveCount(0);
  assert.equal(calls.length, 0, '登记原片、开启代理设置与关闭提示都不调用模型');
  await expect(page.getByTestId('formula-preparation-progress')).toHaveCount(0);

  // 合成夹具只验证编排/UI，不验证模型给出的自动边界：按现有规则给两条素材登记有效片段，避免边界未决。
  const rangesUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/ranges?projectId=${encodeURIComponent(project.id)}`;
  for (const name of [DIRECT_NAME, LARGE_NAME]) {
    const ranges = await api(rangesUrl);
    const asset = ranges.items.find(item => item.names.includes(name));
    assert(asset, `素材 ${name} 应已登记`);
    await api(rangesUrl, { assetId: asset.assetId, contentFingerprint: asset.contentFingerprint,
      expectedInputRevision: ranges.inputRevision, expectedRangeRevision: 0, confirmed: true,
      ranges: [{ inUs: 0, outUs: 560_000 }] }, 'PUT');
  }

  const readiness = page.getByTestId('formula-preparation-readiness');
  await expect(readiness).toContainText('可复用卖点库 暂无');
  await expect(page.getByTestId('formula-preparation-scope')).toContainText('提取卖点');
  await expect(page.getByTestId('formula-preparation-scope')).toContainText('2 条素材分析后自动对照卖点');
  await expect(start).toHaveText('开始准备');
  await expect(start).toBeEnabled();
  await page.screenshot({ path: path.join(evidence, 'ui-ready-to-start-1440x900.png') });

  // 3) 一次「开始准备」：挂起画面模型以观察运行中状态；只提交一次 05 POST。
  holdingVision = true;
  await start.click();
  await expect.poll(async () => (await preparation()).run?.state, { timeout: 25_000 }).toBe('preparing');
  const progress = page.getByTestId('formula-preparation-progress');
  await expect(progress).toBeVisible();
  await expect(page.getByTestId('formula-preparation-state')).toHaveText(/^准备中/);
  const proxiesCard = page.getByTestId('preparation-stage-proxies');
  const extractionCard = page.getByTestId('preparation-stage-extraction');
  const thirdCard = page.getByTestId('preparation-stage-third');
  await expect(proxiesCard).toBeVisible();
  await expect(extractionCard).toBeVisible();
  await expect(thirdCard).toBeVisible();
  await expect.poll(async () => await extractionCard.getAttribute('aria-label').catch(() => '') ?? '')
    .toMatch(/^卖点提取：/);
  const proxiesAria = await proxiesCard.getAttribute('aria-label');
  const thirdAria = await thirdCard.getAttribute('aria-label');
  assert.match(proxiesAria ?? '', /^预览代理：.+当前|^预览代理：.+共/);
  assert.match(thirdAria ?? '', /^(素材分析|卖点对照)：/);
  assert(!(await page.getByTestId('formula-preparation-state').innerText()).includes('已完成'), '运行中不能显示已完成');
  assert(!(thirdAria ?? '').includes('已完成'), '对照未完成不能提前显示已完成');
  const progressText = await progress.innerText();
  assert.match(progressText, /预览代理/);
  assert.match(progressText, /卖点提取/);
  assert.match(progressText, /素材分析|卖点对照/);
  await expect(progress.getByRole('list', { name: '准备阶段状态' })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'ui-running-1440x900.png') });

  // 展开明细：各阶段、计数与说明可读。
  const toggle = page.getByTestId('formula-preparation-toggle');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  const details = page.getByTestId('formula-preparation-details');
  await expect(details).toBeVisible();
  for (const label of ['预览代理', '卖点提取', '素材分析', '卖点对照', '等待不会占用模型并发']) {
    await expect(details).toContainText(label);
  }
  await page.screenshot({ path: path.join(evidence, 'ui-running-details-1440x900.png') });

  // 运行中轮询：用户筛选与输入焦点不被重置。
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  await search.scrollIntoViewIfNeeded();
  await search.fill('直接');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('material-result-count')).toContainText('1');
  await page.waitForTimeout(3000);
  await expect(search).toHaveValue('直接');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('material-result-count')).toContainText('1');
  await search.fill('');

  // 放行画面模型，并让「需代理的大片」首次画面分析失败一次：进度显示需处理与单条重试。
  failLargeOnce = true;
  holdingVision = false;
  for (const resolve of heldVision.splice(0)) resolve();
  await expect.poll(async () => (await preparation()).run?.state, { timeout: 90_000 }).toBe('needs_action');
  const failed = await preparation();
  assert(failed.run?.stages.analysis.items.some(item => item.state === 'failed'),
    `分析失败项应保留在 05 进展中（analysis=${failed.run?.stages.analysis.state}, items=${failed.run?.stages.analysis.items.map(item => item.state).join(',')}）`);
  assert.equal(failed.run?.stages.comparison.state, 'pending', '存在失败分析时对照保持待对照');
  await expect(page.getByTestId('formula-preparation-state')).toHaveText(/^需处理/);
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(details).toBeVisible();
  await expect(details).toContainText(/画面分析|临时失败|失败/);
  const retryItem = page.getByRole('button', { name: /^重试本条分析/ }).first();
  await expect(retryItem).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'ui-needs-action-1440x900.png') });

  await retryItem.click();
  await expect.poll(async () => (await preparation()).run?.state, { timeout: 90_000 }).toBe('completed');
  await expect(page.getByTestId('formula-preparation-state')).toHaveText(/^已完成/);
  const finalView = await preparation();
  assert.equal(finalView.run.stages.comparison.state, 'completed');
  assert.equal(finalView.run.stages.analysis.items.every(item => item.done || item.state === 'done' || item.state === 'reused'), true);

  // 4) 就绪后：产品概括、核心卖点、事实/证据、去准备脚本入口；进度收起为一行。
  await expect(page.getByTestId('selling-point-product-summary')).toContainText('这款沙发采用加厚坐垫与小 Q 簧内芯。');
  await expect(page.getByTestId('selling-point-summary')).toContainText('核心卖点');
  // 工单 07：主题默认收起，展开主题后逐条事实可独立勾选（主题组三态勾选同时可见）。
  const summaryThemeToggle = page.getByRole('button', { name: /核心卖点主题 加厚坐垫与小 Q 簧内芯/ });
  await expect(summaryThemeToggle).toBeVisible();
  if (await summaryThemeToggle.getAttribute('aria-expanded') !== 'true') await summaryThemeToggle.click();
  await expect(page.getByRole('checkbox', { name: '勾选卖点 加厚坐垫与小 Q 簧内芯', exact: true })).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
  await expect(page.getByTestId('formula-preparation-ended-line')).toBeVisible();
  await expect(page.getByTestId('formula-preparation-ended-line')).toContainText('卖点对照 已完成');
  await expect(page.getByTestId('formula-preparation-details')).toHaveCount(0);
  const enterScripts = page.getByTestId('preparation-enter-scripts');
  await expect(enterScripts).toBeVisible();
  await expect(enterScripts).toHaveText('去准备脚本');
  await page.screenshot({ path: path.join(evidence, 'ui-completed-1440x900.png'), fullPage: true });

  // 去准备脚本（第二步）→ 返回第一步：摘要/进度仍在，且不重复调用模型或开始接口。
  await enterScripts.click();
  await expect(page.getByTestId('script-tab-prepare')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '写脚本', exact: true })).toBeVisible();
  // 工单 07：第二步「准备脚本」与第一步共享同一份卖点库摘要，只有当前激活页签渲染 DOM。
  await expect(page.getByTestId('selling-point-product-summary')).toHaveCount(1);
  await expect(page.getByTestId('selling-point-product-summary')).toBeVisible();
  const callsAfterDone = calls.length;
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('selling-point-product-summary')).toBeVisible();
  await expect(page.getByTestId('formula-preparation-state')).toHaveText(/^已完成/);
  await page.waitForTimeout(1800);
  assert.equal(calls.length, callsAfterDone, '切回第一步与轮询不重复调用模型');
  assert.equal(startPosts.length, 1, '「开始准备」只提交一次 05 POST');

  // 5) 1280×720 与 1440×900：主操作可见、无横向溢出。
  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await expect(start).toBeInViewport({ ratio: 1 });
    await expect(enterScripts).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '选择文件夹', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('label', { hasText: '继续导入详情页图片' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('formula-preparation-state')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('formula-preparation-ended-line')).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    assert(overflow.doc <= overflow.win + 1, `${width}×${height} 出现横向溢出：${overflow.doc} > ${overflow.win}`);
    await page.screenshot({ path: path.join(evidence, `ui-ready-${width}x${height}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // 6) 先视频后加详情页：无详情页任务可「仅分析素材」进入自备稿路径，不触发卖点提取。
  const { project: second } = await api('/api/live-mixcut/projects', { storeCode: 'K店', productCode: 'PREPUI06B', editorName: '技术验收' });
  const taskUrl2 = `${origin}/live-mixcut/${second.id}`;
  const prepUrl2 = `/api/live-mixcut/batches/${encodeURIComponent(second.batchId)}/formula/preparation?projectId=${encodeURIComponent(second.id)}`;
  const extractCallsBefore = calls.filter(call => call.kind === 'extract').length;
  await page.goto(taskUrl2, { waitUntil: 'networkidle' });
  const model2 = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(model2).toHaveValue(provider.id, { timeout: 15_000 });
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/当前任务详情图\s*0\s*张/);
  await expect(page.getByTestId('general-analysis-note')).toContainText('没有详情页');
  await bridge.chooseFiles([directVideo]);
  await expect(page.getByText('本次登记 1 个原片，已存在 0 个，失败 0 个。', { exact: true })).toBeVisible({ timeout: 25_000 });
  const proxyDialog2 = page.getByRole('dialog', { name: '预览代理' });
  await expect(proxyDialog2).toBeVisible({ timeout: 25_000 });
  await proxyDialog2.getByTestId('preview-proxy-skip').click();
  await expect(proxyDialog2.getByText('本批次已跳过批量代理', { exact: true })).toBeVisible();
  await proxyDialog2.getByRole('button', { name: '关闭预览代理窗口' }).click();
  await expect(proxyDialog2).toHaveCount(0);
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/本批素材\s*1\s*条/);
  const start2 = page.getByTestId('formula-preparation-start');
  await expect(start2).toHaveText('仅分析素材');
  await expect(start2).toBeEnabled();
  await start2.click();
  await expect.poll(async () => (await api(prepUrl2)).run?.state, { timeout: 90_000 }).toBe('completed');
  const noDetailView = await api(prepUrl2);
  assert.equal(noDetailView.run.stages.extraction.state, 'skipped', '无详情页时跳过卖点提取');
  assert.equal(calls.filter(call => call.kind === 'extract').length, extractCallsBefore, '无详情页不调用卖点提取');
  await expect(page.getByTestId('formula-preparation-progress')).toContainText('卖点提取');
  await expect(page.getByTestId('formula-preparation-ended-line')).toContainText('卖点提取 已跳过');
  await expect(page.getByTestId('formula-preparation-state')).toHaveText(/^已完成/);
  await expect(page.getByTestId('preparation-enter-scripts')).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'ui-no-detail-completed-1440x900.png') });
  await page.getByTestId('preparation-enter-scripts').click();
  await expect(page.getByTestId('script-tab-prepare')).toBeVisible();
  await expect(page.getByRole('radio', { name: '导入脚本表', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /手动添加脚本/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeVisible();

  assert.deepEqual(pageErrors, [], '页面没有未处理异常');
  assert.deepEqual(fixtureErrors, [], '假模型夹具没有契约失败');
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId: project.id, batchId, secondProjectId: second.id, secondBatchId: second.batchId,
    calls: calls.map(call => ({ kind: call.kind, pageIndex: call.pageIndex, sourceName: call.sourceName, stage: call.stage })),
    startPosts: startPosts.length, finalRun: { state: finalView.run.state, comparison: finalView.run.stages.comparison.state,
      counts: finalView.run.counts, attempts: finalView.run.attempts },
    pageErrors, fixtureErrors, viewports: ['1440x900', '1280x720'], screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('PASS 06 preparation UI: dual import order/append/delete/reorder/reuse, keyboard preview, single 05 start, three stages/aria, polling preserves search+focus, failure single retry, summary+enter scripts, 1280/1440 no overflow, no-detail path');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\nCALLS=${JSON.stringify(calls)}\nFIXTURE_ERRORS=${JSON.stringify(fixtureErrors)}\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stopTestServer(server, origin).catch(() => {});
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
