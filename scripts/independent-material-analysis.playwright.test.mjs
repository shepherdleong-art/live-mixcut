// Production UI + public APIs + controlled external HTTP provider only.
// Run after npm run build. SQLite, files, probes and frame extraction stay real.
// 一键「分析素材」：默认整池可用原片；程序底稿不调模型，画面、用途、停止重试与人工保护在真实界面验证。
import { skipFirstPreviewProxyPrompt, closeSavedMaterialDetails } from './live-mixcut-material-dialogs.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer, lunaBoundaryFixture } from './live-mixcut-playwright-runtime.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import sharp from 'sharp';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-material-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_ANALYSIS_EVIDENCE || 'outputs/verification/04-analysis');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
const calls = [];
const fixtureErrors = [];
let hold = '';
let holdVisionSource = '';
const visionFailures = new Map();
const held = [];
const release = () => { while (held.length) held.shift()(); };
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === '/asr') {
      calls.push({ kind: 'speech' });
      response.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end(JSON.stringify({ result: {
        text: '今天很好', utterances: [{ words: [
          { text: '今天', start_time: 1200, end_time: 1600 }, { text: '很', start_time: 1600, end_time: 1800 }, { text: '好', start_time: 1800, end_time: 2000 },
        ] }],
      } }));
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const prompt = typeof content === 'string' ? JSON.parse(content) : content.find(part => part.type === 'text').text;
    const boundary = typeof prompt === 'string' ? lunaBoundaryFixture(prompt, content) : null;
    const kind = boundary?.kind ?? (typeof content !== 'string'
      ? prompt.includes('这次不是看整套全片图片') ? 'review' : 'vision'
      : prompt.kind === 'material_names' ? 'filename' : 'columns');
    let answer;
    if (boundary) {
      answer = boundary.answer;
    } else if (kind === 'columns') {
      assert.equal(prompt.kind, 'scripts');
      answer = { mapping: [{ sheetId: prompt.sheet.id, headerRow: 1, columns: {
        序号: 1, 平台: 2, 镜头数: 3, '预估时长(s)': 4, '画面分镜(逻辑镜号组合)': 5, 脚本文案: 6,
      } }] };
    } else if (kind === 'filename') {
      answer = { items: prompt.items.map(item => ({ bindingId: item.bindingId, content: {
        description: item.filename, category: '', sellingPoints: [], actions: [], speech: 'unknown',
        evidence: [{ field: 'description', source: 'filename', quote: item.filename }], conflicts: [],
      } })) };
    } else if (kind === 'review') {
      // 票 03：首尾局部复核只接收局部图片并返回复核结构。
      const images = content.filter(part => part.type === 'image_url');
      assert(images.length > 0 && images.length <= 50, '复核请求只含首尾局部图片且不超上限');
      answer = { kind: 'entire', startFrame: 1, endFrame: images.length,
        startEvidence: ['首尾仍是正式内容'], endEvidence: ['首尾仍是正式内容'],
        startReason: '首帧已进入正式状态', endReason: '尾帧仍属正式内容', reason: '复核确认整段', audioUsed: false };
    } else {
      const total = Number(prompt.match(/给出 (\d+) 张图/)[1]);
      const images = content.filter(part => part.type === 'image_url');
      assert(images.length > 0);
      assert.equal(images.length, total);
      for (const image of images) {
        assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
        assert.equal((await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
      }
      const sourceName = prompt.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
      const folders = sourceName.startsWith('G1_') ? ['hook_opening']
        : sourceName.startsWith('P7_') ? ['selling_process']
          : sourceName.startsWith('VO2_') ? ['speech_opening']
            : sourceName.startsWith('G20_') ? ['atmosphere_ending']
              : sourceName.startsWith('G21_') ? ['experience_process'] : [];
      const sellingPoints = sourceName.startsWith('G1_') ? ['抗造展示'] : sourceName.startsWith('P71_') ? ['受力细节'] : [];
      answer = { summary: `${payload.model} 实际画面`, sellingPoints, semanticTags: [], qualityIssues: [], coverFrames: [],
        effectiveRange: { kind: 'entire', startFrame: 1, endFrame: total, startEvidence: ['整段正式内容'], endEvidence: ['整段正式内容'], reason: '测试素材整段可用' },
        action: { description: '合成色块展示', kind: 'continuous', startFrame: 1, endFrame: total },
        speech: { onCamera: sourceName.startsWith('VO2_') ? 'yes' : 'no', reason: '按夹具镜头身份标注' },
        folders,
      };
    }
    const sourceName = Array.isArray(content) ? prompt.match(/^素材文件名：(.*)$/m)?.[1] : '';
    calls.push({ kind, model: payload.model, items: kind === 'filename' ? prompt.items.map(item => item.filename) : undefined,
      sourceName: sourceName || undefined,
      images: Array.isArray(content) ? content.filter(part => part.type === 'image_url').length : undefined });
    if (hold === kind && (!holdVisionSource || sourceName === holdVisionSource)) {
      await new Promise(resolve => { held.push(resolve); });
    }
    const failure = visionFailures.get(sourceName);
    if (failure) {
      response.writeHead(failure.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: failure.message } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ model: payload.model, choices: [{ message: { content: JSON.stringify(answer) } }] }));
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
let server;
let browser;
let page;
let logs = '';
async function start() {
  server = spawn(process.execPath, ['server.js'], { cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_VOLC_ASR_URL: `${fixtureOrigin}/asr`, CREATIVE_STUDIO_VOLC_ASR_API_KEY: 'fixture-asr',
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
  await stopTestServer(server, origin);
  server = null;
}
async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}
const workbook = new ExcelJS.Workbook();
workbook.addWorksheet('识别工作表').addRows([
  ['ID', '渠道', '镜数', '秒数', '镜头', '文案'],
  [1, '本地验收', 1, 3, 'G1', '第一行原表文案。'],
  [2, '本地验收', 1, 3, 'P7', '第二行原表文案。'],
]);
const bookBytes = Buffer.from(await workbook.xlsx.writeBuffer());
const ffmpeg = (await import('ffmpeg-static')).default;
const videos = [];
for (const [filename, color] of [
  ['G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4', 'blue'],
  ['P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', 'green'],
  ['未编号_空镜.mp4', 'orange'],
]) {
  const file = path.join(root, filename);
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=96x128:r=24:d=1.5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(generated.status, 0, generated.stderr);
  videos.push(file);
}
try {
  await start();
  await json('/api/providers/asr', { baseUrl: `${fixtureOrigin}/asr`, apiKey: 'fixture-asr', enabled: true }, 'PUT');
  const providerA = await json('/api/providers/script', { name: '验收模型 A', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-a', supportsVision: true });
  const providerB = await json('/api/providers/script', { name: '验收模型 B', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-b', supportsVision: true });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('ANALYSIS04');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `?projectId=${projectId}`;
  const notes = () => json(`${base}/material-notes${q}`);
  const view = () => json(`${base}/material-view${q}`);
  const folders = (folder = 'all') => json(`${base}/material-folders${q}&folder=${folder}`);
  const runAnalysisToCompletion = async () => {
    const started = page.waitForResponse(reply => reply.request().method() === 'POST'
      && new URL(reply.url()).pathname.endsWith('/material-notes'));
    await page.getByRole('button', { name: '分析素材', exact: true }).click();
    const reply = await started;
    assert(reply.ok(), await reply.text());
    await expect.poll(async () => {
      const { run } = await notes();
      if (run.state === 'failed') throw new Error(JSON.stringify(run.errors));
      return run.state;
    }, { timeout: 120_000 }).toBe('completed');
  };
  const inputs = () => json(`${base}/imports${q}`);
  const noteNamed = async part => (await notes()).items.find(item => item.sourceName.includes(part));
  const viewNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));
  const expectFolderCount = async (testId, label, count) =>
    expect(page.getByTestId(`material-folder-${testId}`)).toHaveAttribute('aria-label', `${label}，${count} 条素材`);
  const importTools = page.locator('details').filter({
    has: page.locator('summary', { hasText: '导入与分析 ·' }),
  }).first();
  const openImportTools = async () => {
    await expect(importTools).toBeVisible();
    if (await importTools.getAttribute('open') === null) await importTools.locator('summary').first().click();
    await expect(importTools.getByLabel('选择实拍视频', { exact: true })).toBeVisible();
  };
  const closeImportTools = async () => {
    if (await importTools.evaluate(details => details.open)) {
      await importTools.locator('summary').first().click();
    }
    await expect.poll(() => importTools.evaluate(details => !details.open)).toBe(true);
  };
  const runDetails = page.locator('details').filter({
    has: page.locator('summary', { hasText: '本次分析结果' }),
  }).last();
  const openRunDetails = async () => {
    await openImportTools();
    await expect(runDetails).toBeVisible();
    if (!await runDetails.evaluate(details => details.open)) {
      await runDetails.locator('summary').first().click();
    }
    await expect.poll(() => runDetails.evaluate(details => details.open)).toBe(true);
  };
  const selectAsset = async sourceName => {
    await closeImportTools();
    const card = page.getByRole('button', { name: `查看素材 ${sourceName}`, exact: true });
    await card.click();
    await expect(page.getByTestId('material-preview-panel')).toContainText(sourceName);
  };
  await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(videos);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(3);
  const initial = await notes();
  const g1Item = initial.items.find(item => item.logicalCode === 'G1');
  const p7Item = initial.items.find(item => item.logicalCode === 'P7');
  const unnumberedItem = initial.items.find(item => item.sourceName.includes('未编号_空镜'));
  assert.equal(unnumberedItem.source.filenameCode, null, '原文件名没有旧编号，软件可另行分配编号');
  assert.equal(initial.analysisScope.basis, 'all-materials');
  assert.deepEqual([...initial.defaultSelection].sort(),
    [g1Item.bindingId, p7Item.bindingId, unnumberedItem.bindingId].sort(),
    '无脚本、无编号依赖时默认整池');
  await expectFolderCount('all', '全部素材', 3);
  await expectFolderCount('uncategorized', '未分类', 3);
  // 卡片选中后，右侧播放器、文件名和资料同步切换。
  await selectAsset(g1Item.sourceName);
  await expect(page.getByTestId('material-preview')).toHaveAttribute('src', new RegExp(g1Item.source.assetId));
  await selectAsset(p7Item.sourceName);
  await expect(page.getByTestId('material-preview')).toHaveAttribute('src', new RegExp(p7Item.source.assetId));
  const previewBox = await page.getByTestId('material-preview').boundingBox();
  assert(previewBox && previewBox.height > 100, '视频预览完整显示');
  await page.screenshot({ path: path.join(evidence, 'preview-switch.png'), fullPage: true });
  await selectAsset(g1Item.sourceName);
  const callsBeforeFolders = calls.length;
  await page.getByTestId('material-folder-uncategorized').click();
  await expect(page.getByTestId('material-result-count')).toContainText('3 段');
  await page.getByTestId('material-folder-all').click();
  const folderSwitchZeroCalls = calls.length === callsBeforeFolders;
  assert(folderSwitchZeroCalls, '切文件夹不能调用模型');
  assert.equal(calls.length, 0, 'import cannot start AI');
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(calls.length, 0, 'refresh cannot start AI');
  const importRefreshZeroCalls = calls.length === 0;

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByLabel('选择脚本表', { exact: true })).toBeEnabled();
  await page.getByLabel('选择脚本表', { exact: true }).setInputFiles({ name: '需识别.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bookBytes });
  await expect.poll(async () => (await inputs()).drafts.length).toBe(1);
  // 工单 13：表格识别不再单独选模型，用页面最上面的「AI 模型」；识别进行中不能换，停了才能换。
  const aiModel = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(page.getByRole('combobox', { name: '表格识别模型', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '用 AI 识别表头', exact: true })).toBeDisabled();
  await aiModel.selectOption(providerA.id);
  await expect(page.getByRole('button', { name: '用 AI 识别表头', exact: true })).toBeEnabled();
  assert.equal(calls.length, 0, 'spreadsheet import and model change cannot start AI');
  hold = 'columns';
  await page.getByRole('button', { name: '用 AI 识别表头', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.kind === 'columns').length).toBe(1);
  await expect(aiModel).toBeDisabled();
  await page.getByRole('button', { name: '停止识别', exact: true }).click();
  await expect.poll(async () => (await inputs()).drafts[0].extraction.state).toBe('failed');
  hold = ''; release();
  await expect(aiModel).toBeEnabled();
  await aiModel.selectOption(providerB.id);
  await page.getByRole('button', { name: '重新用 AI 识别', exact: true }).click();
  await expect.poll(async () => (await inputs()).drafts[0].extraction.state).toBe('completed');
  assert.equal((await inputs()).drafts[0].extraction.providerId, providerB.id);
  await page.getByRole('button', { name: '修改脚本 1', exact: true }).click();
  await page.getByRole('textbox', { name: '脚本文案', exact: true }).fill('人工修订保留的脚本。');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'table-recognition.png'), fullPage: true });
  await page.getByRole('button', { name: '确认导入 2 条', exact: true }).click();
  await page.getByTestId('script-tab-review').click();
  await page.getByRole('checkbox', { name: '选择脚本 2', exact: true }).uncheck();
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 1 条选择/)).toBeVisible();
  await page.getByTestId('script-review-to-settings').click();
  await page.getByRole('radio', { name: '不加音乐', exact: true }).check();
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await openImportTools();
  const afterScriptSettings = await notes();
  assert.deepEqual([...afterScriptSettings.defaultSelection].sort(),
    [g1Item.bindingId, p7Item.bindingId, unnumberedItem.bindingId].sort(),
    '生成设置只筛脚本，不得缩窄素材分析池');
  assert.equal(calls.filter(call => call.kind === 'vision').length, 0, '脚本设置不能开始画面分析');
  assert.equal(calls.filter(call => call.kind === 'filename').length, 0, '脚本设置不能调用文件名模型');

  // 一键分析：默认整池，三张图都由程序直接整理文件名后交给「AI 模型」，不调文字模型。
  await expect(page.getByRole('combobox', { name: '画面分析模型', exact: true })).toHaveCount(0);
  await expect(aiModel).toHaveValue(providerB.id);
  await aiModel.selectOption(providerA.id);
  const callsBeforeAnalysis = calls.length;
  await runAnalysisToCompletion();
  let saved = await notes();
  const firstAnalysisCalls = calls.slice(callsBeforeAnalysis);
  assert.equal(firstAnalysisCalls.filter(call => call.kind === 'vision').length, 3, '整池三段都分析');
  for (const kind of ['coarse', 'head_review', 'tail_review']) {
    assert.equal(firstAnalysisCalls.filter(call => call.kind === kind).length, 3, `三段非口播素材完成 ${kind}`);
  }
  assert.equal(calls.filter(call => call.kind === 'filename').length, 0, '文件名整理由程序直接读，不调用文字模型');
  assert.equal(saved.run.progress.organize.total, 3);
  assert.equal(saved.run.progress.video.total, 3);
  assert.equal(saved.run.progress.classify.total, 3);
  assert.equal(saved.run.progress.classify.empty, 1, '空用途按未分类保留');
  for (const name of ['G1_', 'P7_', '未编号_空镜']) {
    const note = saved.items.find(item => item.sourceName.includes(name));
    assert(note?.analysis, `${name} 必须有画面资料`);
    assert(note?.profile, `${name} 必须有程序/AI 合并后的说明`);
  }
  assert.deepEqual(saved.items.find(item => item.sourceName.includes('G1_')).folders, ['hook_opening']);
  assert.deepEqual(saved.items.find(item => item.sourceName.includes('P7_')).folders, ['selling_process']);
  assert.deepEqual(saved.items.find(item => item.sourceName.includes('未编号_空镜')).folders, []);
  assert.equal(saved.items.find(item => item.sourceName.includes('未编号_空镜')).classification.status, 'empty');
  await expectFolderCount('all', '全部素材', 3);
  await expectFolderCount('hook_opening', '钩子开头', 1);
  await expectFolderCount('selling_process', '卖点过程验证', 1);
  await expectFolderCount('uncategorized', '未分类', 1);
  await openRunDetails();
  await expect(runDetails.getByText('本地整理', { exact: true })).toBeVisible();
  await expect(runDetails.getByText('画面分析', { exact: true })).toBeVisible();
  await expect(runDetails.getByText('自动归类', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'material-understanding.png'), fullPage: true });

  // 人工纠正 AI 归类后，文件夹计数按结果变化；这次写入不经过模型。
  await selectAsset(g1Item.sourceName);
  const callsBeforeFolderCorrection = calls.length;
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await expect.poll(async () => (await noteNamed('G1_')).foldersOrigin).toBe('manual');
  const manualFolderZeroCalls = calls.length === callsBeforeFolderCorrection;
  assert(manualFolderZeroCalls, '人工改分类不得调用模型');
  assert.deepEqual((await noteNamed('G1_')).folders, ['pain_opening']);
  await expectFolderCount('hook_opening', '钩子开头', 0);
  await expectFolderCount('pain_opening', '痛点开头', 1);

  // 人工说明与人工用途分别保护：后续运行不覆盖说明。
  await page.getByTestId('material-details-open').click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工说明始终保留。');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect.poll(async () => (await noteNamed('G1_')).profile?.origin).toBe('manual');
  const manualId = (await noteNamed('G1_')).profile.id;
  await expect(page.getByTestId('material-details-status')).toHaveText('已保存片段与说明');
  const g1InitialAnalysisId = saved.items.find(item => item.sourceName.includes('G1_')).analysis.id;

  // 新增两条素材，占住迟到响应；先完成的一条保留，停止后迟到的一项不落库，人工用途优先。
  const stoppedName = 'G20_停止迟到.mp4';
  const completedName = 'G21_先完成.mp4';
  const lateFiles = [];
  for (const [filename, color, duration] of [[stoppedName, 'purple', 1.2], [completedName, 'navy', 3.2]]) {
    const file = path.join(root, filename);
    const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=96x128:r=24:d=${duration}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(generated.status, 0, generated.stderr);
    lateFiles.push(file);
  }
  await openImportTools();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(lateFiles);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(5);
  assert.deepEqual([...((await notes()).defaultSelection)].sort(),
    (await notes()).items.map(item => item.bindingId).sort(), '运行后新导入的素材进入下一次整池范围');
  const callsBeforeLateImport = calls.length;
  await page.waitForTimeout(1_500);
  const lateImportZeroCalls = calls.length === callsBeforeLateImport;
  assert(lateImportZeroCalls, '导入新素材不得自动调用模型');
  const beforeStopRun = calls.length;
  hold = 'vision';
  holdVisionSource = stoppedName;
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => {
    const material = await viewNamed(completedName);
    return [material?.automaticBoundary?.automaticFacts?.status, material?.usableRangeOrigin];
  }, { timeout: 20_000 }).toEqual(['complete', 'automatic']);
  const completedBeforeStop = await viewNamed(completedName);
  assert(completedBeforeStop.usableOutUs > completedBeforeStop.usableInUs, '停止前有效片段已可读');
  await expect(page.getByRole('button', { name: '停止本次分析', exact: true })).toBeVisible();
  await expect(aiModel).toBeDisabled();
  await selectAsset(stoppedName);
  await page.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await expect.poll(async () => (await noteNamed('G20_')).foldersOrigin).toBe('manual');
  await openImportTools();
  const stopRunRequests = calls.slice(beforeStopRun);
  assert.deepEqual(stopRunRequests.filter(call => call.sourceName === stoppedName).map(call => call.kind), ['vision'],
    '停止项还在等待画面观察');
  assert.deepEqual(stopRunRequests.filter(call => call.sourceName === completedName).map(call => call.kind).sort(),
    ['coarse', 'head_review', 'tail_review', 'vision'], '另一条素材已经完成全部自动边界阶段');
  await page.getByRole('button', { name: '停止本次分析', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('cancelled');
  const callsAtStop = calls.length;
  hold = ''; holdVisionSource = ''; release();
  await page.waitForTimeout(1_800);
  saved = await notes();
  assert(saved.items.find(item => item.sourceName === completedName).analysis, '停止前完成项保留');
  assert.equal(saved.items.find(item => item.sourceName === stoppedName).analysis, null, '停止后的迟到响应丢弃');
  assert.deepEqual(saved.items.find(item => item.sourceName === stoppedName).folders, ['atmosphere_ending']);
  assert.equal(saved.items.find(item => item.sourceName === stoppedName).foldersOrigin, 'manual');
  assert.equal(calls.length, callsAtStop, '停止后迟到的画面观察不会启动边界请求');
  await page.screenshot({ path: path.join(evidence, 'stopped-preserved.png'), fullPage: true });

  // 刷新保留已完成、取消与人工用途，且不续跑。
  await page.reload({ waitUntil: 'networkidle' });
  await expect.poll(async () => (await notes()).items.length).toBe(5);
  assert.equal(calls.length, callsAtStop, 'refresh retains cancellation without starting analysis');
  saved = await notes();
  assert(saved.items.find(item => item.sourceName === completedName).analysis);
  assert.equal(saved.items.find(item => item.sourceName === stoppedName).analysis, null);
  assert.deepEqual(saved.items.find(item => item.sourceName === stoppedName).folders, ['atmosphere_ending']);

  // 再次显式分析只补停止项；迟到 AI 即使返回也不能覆盖人工用途。
  await openImportTools();
  await expect(aiModel).toBeEnabled();
  await aiModel.selectOption(providerB.id);
  const completedAnalysisId = saved.items.find(item => item.sourceName === completedName).analysis.id;
  const beforeRetryStop = calls.length;
  await runAnalysisToCompletion();
  saved = await notes();
  const retried = saved.items.find(item => item.sourceName === stoppedName);
  assert(retried.analysis, '继续只补停止项的画面');
  assert.deepEqual(retried.folders, ['atmosphere_ending'], '迟到 AI 不覆盖人工用途');
  assert.equal(retried.foldersOrigin, 'manual');
  assert.equal(retried.classification.status, 'manual');
  assert.equal(saved.items.find(item => item.sourceName === completedName).analysis.id, completedAnalysisId,
    '已完成项不重复分析');
  const retryCalls = calls.slice(beforeRetryStop);
  assert.equal(retryCalls.filter(call => call.kind === 'vision').length, 1);
  assert.equal(retryCalls.find(call => call.kind === 'vision').sourceName, stoppedName);
  for (const kind of ['coarse', 'head_review', 'tail_review']) {
    const completedSources = new Set(calls.slice(beforeStopRun).filter(call => call.kind === kind).map(call => call.sourceName));
    assert.deepEqual(completedSources, new Set([completedName, stoppedName, ...initial.items.map(item => item.sourceName)]),
      `新增素材和切换提供方后的既有素材均以选定模型完成 ${kind}`);
  }
  assert.equal(saved.items.find(item => item.sourceName.includes('G1_')).analysis.id, g1InitialAnalysisId);
  const revisedProfile = saved.items.find(item => item.sourceName.includes('G1_')).profile;
  assert(revisedProfile.manualFields.includes('description'), '后续分析保留人工说明字段');
  assert.equal((await viewNamed('G1_')).descriptionOrigin, 'manual');
  assert.equal(saved.items.find(item => item.sourceName.includes('G1_')).profile.content.description, '人工说明始终保留。');
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');

  // 口播也要补用途所需的视觉观察；有效片段仍取实际原声，不用抽帧区间冒充。
  const voiceFile = path.join(root, 'VO2_口播_“来”.mp4');
  const voiceGenerated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=gray:s=96x128:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-shortest', voiceFile], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(voiceGenerated.status, 0, voiceGenerated.stderr);
  await openImportTools();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(voiceFile);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(6);
  const voiceCallsBefore = calls.length;
  await openImportTools();
  await expect(page.getByRole('button', { name: '分析素材', exact: true })).toBeEnabled();
  await runAnalysisToCompletion();
  saved = await notes();
  const voiceCalls = calls.slice(voiceCallsBefore);
  assert.equal(voiceCalls.filter(call => call.kind === 'vision').length, 1, '口播需要补视觉观察');
  assert.equal(voiceCalls.find(call => call.kind === 'vision').sourceName, 'VO2_口播_“来”.mp4');
  assert.equal(voiceCalls.filter(call => ['coarse', 'head_review', 'tail_review'].includes(call.kind)).length, 0, '口播按 ASR 正式台词定边界');
  assert.equal(voiceCalls.filter(call => call.kind === 'speech').length, 1);
  assert(saved.run.providers.vision, '口播视觉观察使用显式选择的支持视觉模型');
  const voiceNote = saved.items.find(item => item.sourceName === 'VO2_口播_“来”.mp4');
  const voiceView = await viewNamed('VO2_');
  assert.equal(voiceNote.speech.status, 'transcribed');
  assert.equal(voiceNote.speech.text, '今天很好');
  assert.equal(voiceNote.speech.inUs, 1_000_000);
  assert.equal(voiceNote.speech.outUs, 2_200_000);
  assert(voiceNote.analysis, '口播也落盘视觉观察/用途');
  assert(voiceNote.folders.includes('speech_opening'));
  assert.equal(voiceView.usableInUs, 720_000, '首词 1.2 秒前保留半秒气口，向内对齐到 25fps 帧');
  assert.equal(voiceView.usableOutUs, voiceNote.speech.outUs, '有效终点取实际原声');
  await selectAsset('VO2_口播_“来”.mp4');
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.72–2\.2 秒/);
  await page.getByTestId('material-details-open').click();
  await expect(page.getByText(/原声清洗：1(?:\.0)?\s*–\s*2(?:\.2)? 秒/)).toBeVisible();
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'voice-visual-speech.png'), fullPage: true });

  // 全缓存运行仍按整池发起，但不要求视觉模型，也不增加任何外部调用。
  await openImportTools();
  await expect(page.getByRole('button', { name: '分析素材', exact: true })).toBeEnabled();
  const beforeCachedRun = calls.length;
  await runAnalysisToCompletion();
  saved = await notes();
  assert.equal(calls.length, beforeCachedRun, '全缓存运行不得调用外部服务');
  assert.equal(saved.run.providers.vision, null);
  assert.equal(saved.run.progress.video.total, 0);
  assert.equal(saved.run.progress.speech.total, 0);

  // 七条失败、六种原因：两条合并为一组，初始五组，展开六组。
  const failureFiles = [];
  const failureNames = ['G10_失败A.mp4', 'G11_失败B.mp4', 'G12_失败C.mp4', 'G13_失败D.mp4', 'G14_失败E.mp4', 'G15_失败F.mp4', 'G16_失败G.mp4'];
  const failureColors = ['red', 'lime', 'blue', 'yellow', 'magenta', 'cyan', 'white'];
  for (const [index, filename] of failureNames.entries()) {
    const file = path.join(root, filename);
    const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${failureColors[index]}:s=32x32:r=24:d=${(0.4 + index * 0.03).toFixed(2)}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(generated.status, 0, generated.stderr);
    failureFiles.push(file);
    visionFailures.set(filename, { status: index < 2 ? 500 : 500 + index, message: index < 2 ? 'shared failure' : `failure ${index}` });
  }
  await openImportTools();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(failureFiles);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(13);
  const callsBeforeFailure = calls.length;
  await page.waitForTimeout(1_500);
  const failureImportZeroCalls = calls.length === callsBeforeFailure;
  assert(failureImportZeroCalls, '失败素材导入不得自动调用模型');
  await openImportTools();
  await expect(aiModel).toHaveValue(providerB.id);
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 30_000 }).toBe('failed');
  await openRunDetails();
  const errorHeading = runDetails.getByText('失败 7 条，按阶段和原因分组：', { exact: true });
  await expect(errorHeading).toBeVisible();
  const errorGroups = errorHeading.locator('..').locator('ul > li');
  await expect(errorGroups).toHaveCount(5);
  await expect(page.getByText(/（2 条）/).first()).toBeVisible();
  await page.getByRole('button', { name: '展开全部 6 组', exact: true }).click();
  await expect(errorGroups).toHaveCount(6);
  await page.screenshot({ path: path.join(evidence, 'error-groups.png'), fullPage: true });
  await page.getByRole('button', { name: '收起失败原因', exact: true }).click();
  await expect(errorGroups).toHaveCount(5);

  // 清掉故障后重试整池只补七条失败素材。
  visionFailures.clear();
  const beforeFailureRetry = calls.length;
  await runAnalysisToCompletion();
  saved = await notes();
  for (const filename of failureNames) {
    assert(saved.items.find(item => item.sourceName === filename)?.analysis, `${filename} 重试后应补齐`);
  }
  assert.equal(saved.run.errors.length, 0);
  assert.equal(calls.slice(beforeFailureRetry).filter(call => call.kind === 'vision').length, 7);
  for (const kind of ['coarse', 'head_review', 'tail_review']) {
    assert.deepEqual(calls.slice(beforeFailureRetry).filter(call => call.kind === kind).map(call => call.sourceName).sort(),
      [...failureNames].sort(), `七条失败素材各补一次 ${kind}`);
  }

  const profileBeforeRestart = (await noteNamed('G1_')).profile;
  const callCount = calls.length;
  await stop(); await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  const reopened = await notes();
  const reopenedG1 = reopened.items.find(item => item.sourceName.includes('G1_'));
  assert.equal(reopenedG1.analysis.id, g1InitialAnalysisId);
  assert.equal(reopenedG1.profile.id, profileBeforeRestart.id);
  assert(reopenedG1.profile.manualFields.includes('description'));
  assert.equal(reopenedG1.profile.content.description, '人工说明始终保留。');
  assert.deepEqual(reopenedG1.folders, ['pain_opening']);
  assert.equal(reopened.items.find(item => item.sourceName === stoppedName).classification.status, 'manual');
  assert.deepEqual(reopened.items.find(item => item.sourceName === stoppedName).folders, ['atmosphere_ending']);
  assert.equal(reopened.items.find(item => item.sourceName === 'VO2_口播_“来”.mp4').speech.text, '今天很好');
  assert(reopened.items.find(item => item.sourceName === 'VO2_口播_“来”.mp4').analysis);
  assert(reopened.items.find(item => item.sourceName === completedName).analysis);
  for (const filename of failureNames) assert(reopened.items.find(item => item.sourceName === filename)?.analysis);
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');
  assert.equal(calls.length, callCount, 'restart and reads do not start AI');
  await expectFolderCount('all', '全部素材', 13);
  await expectFolderCount('pain_opening', '痛点开头', 1);
  await expectFolderCount('speech_opening', '口播开头', 1);
  await expectFolderCount('atmosphere_ending', '氛围结尾', 1);
  await expectFolderCount('uncategorized', '未分类', 8);
  const finalFolderCounts = (await folders()).counts;
  await page.screenshot({ path: path.join(evidence, 'restart-readback.png'), fullPage: true });
  // 已有缓存时再导入同一原片的另一个编号，通过界面分别查看两份模型回答。
  const aliasName = 'P71_受力细节.mp4';
  await openImportTools();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles({
    name: aliasName, mimeType: 'video/mp4', buffer: fs.readFileSync(videos[0]),
  });
  await expect.poll(async () => (await viewNamed(aliasName))?.sources.length).toBe(2);
  await aiModel.selectOption(providerA.id);
  await runAnalysisToCompletion();
  await closeImportTools();
  await page.getByTestId(`material-card-${g1Item.source.assetId}`).click();
  await page.getByTestId('material-details-open').click();
  const aliasSource = await noteNamed(aliasName);
  const sourceSelect = page.getByLabel('编号对应来源', { exact: true });
  await sourceSelect.selectOption(aliasSource.bindingId);
  await expect(page.getByText('识别到的卖点：受力细节', { exact: true })).toBeVisible();
  await sourceSelect.selectOption(g1Item.bindingId);
  await expect(page.getByText('识别到的卖点：抗造展示', { exact: true })).toBeVisible();
  await expect(page.getByLabel('素材内容说明', { exact: true })).toHaveValue('人工说明始终保留。');
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  assert.deepEqual(errors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({ projectId, batchId: project.batchId,
    calls,
    wholePool: { initial: 3, withStopped: 5, withVoice: 6, withFailures: 13, basis: initial.analysisScope.basis },
    defaultSelection: initial.defaultSelection.length,
    manualProfileId: manualId,
    g1AnalysisId: g1InitialAnalysisId,
    manualFolders: { g1: reopenedG1.folders, stopped: reopened.items.find(item => item.sourceName === stoppedName).folders },
    voice: { visualObservation: Boolean(reopened.items.find(item => item.sourceName === 'VO2_口播_“来”.mp4').analysis),
      range: [voiceNote.speech.inUs, voiceNote.speech.outUs], text: voiceNote.speech.text,
      folders: voiceNote.folders },
    stopped: { completedPreserved: Boolean(saved.items.find(item => item.sourceName === completedName)?.analysis),
      lateDroppedBeforeRetry: true, retried: Boolean(retried.analysis) },
    failureGroups: { errors: 7, initial: 5, expanded: 6 },
    cachedRun: { visionProvider: null, externalCalls: 0 },
    zeroCallsOnImportRefreshFolderAndManual: {
      importAndRefresh: importRefreshZeroCalls,
      folderSwitch: folderSwitchZeroCalls,
      manualFolder: manualFolderZeroCalls,
      lateImport: lateImportZeroCalls,
      failureImport: failureImportZeroCalls,
    },
    restartReadback: true,
    folderCounts: finalFolderCounts,
    pageErrors: errors, fixtureErrors }, null, 2));
  console.log('production material analysis UI passed: whole-pool analysis, local draft, auto folders, stop/late, failure/retry, voice visual range, error groups, manual protection and restart');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}\n${JSON.stringify(fixtureErrors)}`);
  }
  throw error;
} finally {
  hold = ''; release();
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
