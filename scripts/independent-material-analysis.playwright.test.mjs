// Production UI + public APIs + controlled external HTTP provider only.
// Run after npm run build. SQLite, files, probes and frame extraction stay real.
// 一键「分析素材」：程序底稿不调模型；非口播只调画面模型；勾选、停止与继续在真实界面验证。
import assert from 'node:assert/strict';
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
let failVision = false;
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
    const kind = typeof content !== 'string' ? 'vision' : prompt.kind === 'material_names' ? 'filename' : 'columns';
    let answer;
    if (kind === 'columns') {
      assert.equal(prompt.kind, 'scripts');
      answer = { mapping: [{ sheetId: prompt.sheet.id, headerRow: 1, columns: {
        序号: 1, 平台: 2, 镜头数: 3, '预估时长(s)': 4, '画面分镜(逻辑镜号组合)': 5, 脚本文案: 6,
      } }] };
    } else if (kind === 'filename') {
      answer = { items: prompt.items.map(item => ({ bindingId: item.bindingId, content: {
        description: item.filename, category: '', sellingPoints: [], actions: [], speech: 'unknown',
        evidence: [{ field: 'description', source: 'filename', quote: item.filename }], conflicts: [],
      } })) };
    } else {
      const total = Number(prompt.match(/给出 (\d+) 张图/)[1]);
      const images = content.filter(part => part.type === 'image_url');
      assert(images.length > 0);
      assert.equal(images.length, total);
      for (const image of images) {
        assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
        assert.equal((await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
      }
      answer = { summary: `${payload.model} 实际画面`, sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrames: [],
        action: { description: '合成色块展示', kind: 'continuous', startFrame: 1, endFrame: total },
      };
    }
    calls.push({ kind, model: payload.model, items: kind === 'filename' ? prompt.items.map(item => item.filename) : undefined,
      images: kind === 'vision' ? content.filter(part => part.type === 'image_url').length : undefined });
    if (hold === kind) await new Promise(resolve => { held.push(resolve); });
    if (kind === 'vision' && failVision) {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'fixture server error' } }));
      return;
    }
    const sourceName = kind === 'vision' ? prompt.match(/^素材文件名：(.*)$/m)?.[1] : '';
    const failure = visionFailures.get(sourceName);
    if (failure) {
      response.writeHead(failure.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: failure.message } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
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
  if (!server || server.exitCode !== null) return;
  const owned = server;
  owned.kill('SIGTERM');
  await new Promise(resolve => {
    const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15_000);
    owned.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  assert.equal(owned.exitCode, 0);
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
for (const [filename, color] of [['G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4', 'blue'], ['P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', 'green']]) {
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
  browser = await chromium.launch({ headless: true, executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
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
  const inputs = () => json(`${base}/imports${q}`);
  await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeEnabled();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(videos);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(2);
  await expect(page.getByText(/已选 2 段/)).toBeVisible();
  // 清单和右侧详情直接显示文件名里的素材分组和平台标注。
  const g1TagsRow = page.getByRole('row').filter({ hasText: 'G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4' });
  const p7TagsRow = page.getByRole('row').filter({ hasText: 'P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4' });
  await expect(g1TagsRow).toContainText('悬念-抗造');
  await expect(g1TagsRow).toContainText('抖音');
  await expect(p7TagsRow).toContainText('材质-牛皮');
  await expect(p7TagsRow).toContainText('小红书、详情页');
  await g1TagsRow.click();
  await expect(page.locator('aside')).toContainText('素材分组：悬念-抗造');
  await expect(page.locator('aside')).toContainText('平台标注：抖音');
  await p7TagsRow.click();
  await expect(page.locator('aside')).toContainText('素材分组：材质-牛皮');
  await expect(page.locator('aside')).toContainText('平台标注：小红书、详情页');
  // 点左侧一行，右侧视频预览、文件名和详情同步切换。
  const initial = await notes();
  const g1Item = initial.items.find(item => item.logicalCode === 'G1');
  const p7Item = initial.items.find(item => item.logicalCode === 'P7');
  await page.getByRole('row').filter({ hasText: 'G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4' }).click();
  await expect(page.locator('aside video')).toHaveAttribute('src', new RegExp(g1Item.source.assetId));
  await expect(page.locator('aside')).toContainText('G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4');
  await page.getByRole('row').filter({ hasText: 'P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4' }).click();
  await expect(page.locator('aside video')).toHaveAttribute('src', new RegExp(p7Item.source.assetId));
  await expect(page.locator('aside')).toContainText('P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4');
  const previewBox = await page.locator('aside video').boundingBox();
  assert(previewBox && previewBox.height > 100, '视频预览完整显示');
  await page.screenshot({ path: path.join(evidence, 'preview-switch.png'), fullPage: true });
  await page.getByRole('row').filter({ hasText: 'G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4' }).click();
  assert.equal(calls.length, 0, 'import cannot start AI');
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(calls.length, 0, 'refresh cannot start AI');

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
  await page.getByRole('checkbox', { name: '选择脚本 2', exact: true }).uncheck();
  await page.getByRole('radio', { name: '不加音乐', exact: true }).check();
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  const g1ScopeRow = page.getByRole('row').filter({ hasText: 'G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4' });
  const p7ScopeRow = page.getByRole('row').filter({ hasText: 'P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4' });
  await expect(g1ScopeRow).toContainText('参与生成');
  await expect(p7ScopeRow).toContainText('不参与生成');
  await p7ScopeRow.click();
  await expect(page.locator('aside')).toContainText('不参与生成');
  await page.getByRole('checkbox', { name: '选择 P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', exact: true }).check();
  await expect(p7ScopeRow).toContainText('不参与生成');
  await expect(page.locator('aside')).toContainText('不参与生成');
  await page.getByRole('checkbox', { name: '选择 P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', exact: true }).uncheck();
  await g1ScopeRow.click();
  await expect(page.locator('aside')).toContainText('参与生成');
  // 一键分析：只勾选中脚本用到的素材，画面分析用「AI 模型」，程序自己不调文字模型。
  await expect(page.getByRole('combobox', { name: '画面分析模型', exact: true })).toHaveCount(0);
  await expect(aiModel).toHaveValue(providerB.id);
  await aiModel.selectOption(providerA.id);
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state).toBe('completed');
  let saved = await notes();
  assert.equal(calls.filter(call => call.kind === 'vision').length, 1, '只分析选中脚本用到的素材');
  assert.equal(calls.filter(call => call.kind === 'filename').length, 0, '文件名整理由程序直接读，不调用文字模型');
  assert.equal(saved.run.progress.organize.total, 1);
  assert.equal(saved.run.progress.video.total, 1);
  assert.equal(saved.items.find(item => item.logicalCode === 'P7').profile, null, '没勾选的素材不写说明');
  assert(saved.items.find(item => item.logicalCode === 'G1').analysis !== null);
  await expect(page.getByText('第 2 步 画面', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '修改说明', exact: true }).first().click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工说明始终保留。');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  const manualId = (await notes()).items.find(item => item.logicalCode === 'G1').profile.id;
  // 取消全选后「分析素材」禁用；只勾另一段，跑一次并在运行中停止。
  await page.getByRole('button', { name: '取消全选', exact: true }).click();
  await expect(page.getByRole('button', { name: '分析素材', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: '选择 P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', exact: true }).check();
  const beforeVisual = calls.filter(call => call.kind === 'vision').length;
  hold = 'vision';
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.kind === 'vision').length).toBe(beforeVisual + 1);
  await expect(page.getByRole('button', { name: '停止本次分析', exact: true })).toBeVisible();
  await expect(aiModel).toBeDisabled();
  await page.getByRole('button', { name: '停止本次分析', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state).toBe('cancelled');
  hold = ''; release();
  await expect.poll(async () => (await notes()).items.find(item => item.logicalCode === 'P7').analysis).toBe(null);
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(calls.filter(call => call.kind === 'vision').length, beforeVisual + 1, 'refresh retains cancellation without starting analysis');
  await expect(aiModel).toBeEnabled();
  await aiModel.selectOption(providerB.id);
  await page.getByRole('checkbox', { name: '选择 P7_产品卖点展示_材质-牛皮_小红书-详情页_无人出镜.mp4', exact: true }).check();
  failVision = true;
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('failed');
  await expect(page.getByText(/HTTP 500/).first()).toBeVisible();
  failVision = false;
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('completed');
  saved = await notes();
  const current = saved.items.find(item => item.logicalCode === 'G1');
  assert(current.analysis.usableOutUs > current.analysis.usableInUs);
  assert.equal(current.profile.id, manualId);
  assert.equal(current.profile.content.description, '人工说明始终保留。');
  assert(saved.items.find(item => item.logicalCode === 'P7').analysis !== null, '继续只补缺口');
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');
  await expect(page.getByText(/段 · 完成/).first()).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'material-understanding.png'), fullPage: true });

  // 纯口播没有画面工作时，不需要视觉模型；详情显示实际原声和有效片段。
  const voiceFile = path.join(root, 'VO2_口播_“来”.mp4');
  const voiceGenerated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=gray:s=96x128:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-shortest', voiceFile], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(voiceGenerated.status, 0, voiceGenerated.stderr);
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(voiceFile);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(3);
  await page.getByRole('button', { name: '取消全选', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择 VO2_口播_“来”.mp4', exact: true }).check();
  await page.getByRole('row').filter({ hasText: 'VO2_口播_“来”.mp4' }).click();
  await expect(page.getByRole('button', { name: '分析素材', exact: true })).toBeEnabled();
  const visionBeforeSpeech = calls.filter(call => call.kind === 'vision').length;
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('completed');
  saved = await notes();
  assert.equal(calls.filter(call => call.kind === 'vision').length, visionBeforeSpeech);
  assert.equal(calls.filter(call => call.kind === 'speech').length, 1);
  assert.equal(saved.run.providers.vision, null);
  assert.equal(saved.items.find(item => item.logicalCode === 'VO2').speech.inUs, 1_000_000);
  await expect(page.locator('aside')).toContainText('实际说：今天很好');
  await expect(page.locator('aside')).toContainText('1.0 – 2.2 秒');
  await expect(page.locator('aside')).toContainText('按实际原声');
  await expect(page.locator('aside')).toContainText('仅参考');

  // 全缓存运行也不要求视觉模型。
  await page.getByRole('button', { name: '取消全选', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择 G1_钩子镜头_悬念-抗造_抖快_单人出镜.mp4', exact: true }).check();
  await expect(page.getByRole('button', { name: '分析素材', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state).toBe('completed');
  assert.equal(calls.filter(call => call.kind === 'vision').length, visionBeforeSpeech);
  assert.equal((await notes()).run.providers.vision, null);

  // 七条失败、六种原因：两条合并为一组，初始五组，展开六组。
  const failureFiles = [];
  const failureNames = ['G10_失败A.mp4', 'G11_失败B.mp4', 'G12_失败C.mp4', 'G13_失败D.mp4', 'G14_失败E.mp4', 'G15_失败F.mp4', 'G16_失败G.mp4'];
  for (const [index, filename] of failureNames.entries()) {
    const file = path.join(root, filename);
    const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=0x${(0x101010 + index * 0x10101).toString(16).padStart(6, '0')}:s=32x32:r=24:d=0.4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(generated.status, 0, generated.stderr);
    failureFiles.push(file);
    visionFailures.set(filename, { status: index < 2 ? 500 : 500 + index, message: index < 2 ? 'shared failure' : `failure ${index}` });
  }
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(failureFiles);
  await expect.poll(async () => (await notes()).items.length, { timeout: 15_000 }).toBe(10);
  await page.getByRole('button', { name: '取消全选', exact: true }).click();
  await expect(aiModel).toHaveValue(providerB.id);
  for (const filename of failureNames) await page.getByRole('checkbox', { name: `选择 ${filename}`, exact: true }).check();
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 30_000 }).toBe('failed');
  await expect(page.getByText('失败 7 条，按阶段和原因分组：', { exact: true })).toBeVisible();
  const errorGroups = page.locator('ul.text-xs.text-fail').first().locator('li');
  await expect(errorGroups).toHaveCount(5);
  await expect(page.getByText(/（2 条）/).first()).toBeVisible();
  await page.getByRole('button', { name: '展开全部 6 组', exact: true }).click();
  await expect(errorGroups).toHaveCount(6);
  await page.screenshot({ path: path.join(evidence, 'error-groups.png'), fullPage: true });
  await page.getByRole('button', { name: '收起失败原因', exact: true }).click();
  await expect(errorGroups).toHaveCount(5);
  visionFailures.clear();
  const callCount = calls.length;
  await stop(); await start();
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  const reopened = await notes();
  assert.equal(reopened.items.find(item => item.logicalCode === 'G1').analysis.id, current.analysis.id);
  assert.equal(reopened.items.find(item => item.logicalCode === 'G1').profile.id, manualId);
  assert.equal((await inputs()).scripts.rows[0].bodyText, '人工修订保留的脚本。');
  assert.equal(calls.length, callCount, 'restart and reads do not start AI');
  assert.deepEqual(errors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({ projectId, batchId: project.batchId,
    calls, manualProfileId: manualId, analysisId: current.analysis.id, restartReadback: true,
    noVisionSpeechRun: true, noVisionCachedRun: true, failureGroups: { errors: 7, initial: 5, expanded: 6 },
    pageErrors: errors, fixtureErrors }, null, 2));
  console.log('production material analysis UI passed: one-click analysis, local draft, scope, stop/late, failure/retry, no-vision runs, error groups, manual protection and restart');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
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
