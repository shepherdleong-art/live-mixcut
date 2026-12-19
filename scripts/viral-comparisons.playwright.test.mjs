import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
// 生产界面 + 公共 API + 本机回环假模型；SQLite、文件、素材分析结果都是真的。
// 先 npm run build，再 node scripts/viral-comparisons.playwright.test.mjs。
// 覆盖：卖点清单显示「有镜头 N 段」和镜头例子、补拍参考、口播原片预览与修正、
// 「重新对照」按钮、换卖点库版本要重新对照、素材没分析完时提示先分析素材。
// 不调用任何真实收费模型。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-comparisons-ui-'));
const evidence = path.resolve(process.env.VIRAL_COMPARISONS_EVIDENCE || 'outputs/verification/06-viral-comparisons');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

// 原声识别只需要固定身份：两个进程用同一个地址，测试不发起任何识别请求。
const asrUrl = 'https://asr-fixture.invalid/transcribe';
const asrIdentity = { adapterVersion: 'volc-flash-asr/1', model: 'volc.seedasr.auc',
  endpointHash: createHash('sha256').update(asrUrl).digest('hex') };
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = asrUrl;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

// ---------------------------------------------------------------------------
// 假文本模型：只回答卖点对照素材和口播对照两个任务，记录调用次数。
const calls = [];
const fixtureErrors = [];
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    let answer;
    if (prompt.task === 'extract_detail_page_selling_points') {
      calls.push({ kind: 'extract', images: typeof content === 'string' ? 0 : content.length - 1 });
      answer = { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', sellingPoints: [
        { title: '加厚坐垫', factText: '坐垫填充更厚实', evidenceQuote: '坐垫填充升级，更厚实',
          tileRefs: ['tile_1'], limits: [], confidence: 'low' },
      ] };
    } else if (prompt.task === 'visual_evidence_closed_question') {
      calls.push({ kind: 'recheck' });
      answer = { quote: prompt.claim };
    } else if (prompt.task === 'organize_product_selling_points') {
      calls.push({ kind: 'organize' });
      answer = { sellingPoints: [{ title: '加厚坐垫', detail: '坐垫填充更厚实',
        factIds: prompt.facts.map(fact => fact.id) }] };
    } else if (prompt.task === 'summarize_product_selling_points') {
      const groupIds = prompt.groups.map(group => group.id);
      answer = {
        productSummary: '这款沙发采用加厚坐垫。',
        themes: [{
          title: '加厚坐垫', detail: '坐垫填充更厚实', kind: 'core', groupIds,
          visibleRequirements: [{ text: '近看坐垫填充厚度', groupIds }],
        }],
      };
    } else if (prompt.task === 'compare_selling_points_with_materials') {
      calls.push({ kind: 'materials', points: prompt.sellingPoints.map(point => point.pointId),
        materials: prompt.materials.map(material => material.logicalCode) });
      answer = { matches: [
        { pointId: 'SP1', materialCodes: ['G1', 'P3', 'G1', 'G99'] },
        { pointId: 'SP2', materialCodes: ['S5'] },
      ] };
    } else if (prompt.task === 'review_voice_lines_with_selling_points') {
      calls.push({ kind: 'voice', lines: prompt.voiceLines.map(line => line.line) });
      answer = { lines: prompt.voiceLines.map((line, index) => index === 0
        ? { line: line.line, requiresDecision: true, matchedPointId: null,
          suggests: '暗示不怕猫抓，卖点库里没有防猫抓的说法' }
        : { line: line.line, requiresDecision: false, matchedPointId: 'SP1', suggests: '' }) };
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

// ---------------------------------------------------------------------------
// 先用真实建表/记录接口铺数据：项目、批次、素材、分析结果、卖点库版本。
const { getDb } = await import('../lib/db.ts');
const db = getDb();
db.pragma('foreign_keys=ON');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
assert.equal(readiness.available, true, `实拍混剪表结构未就绪：${JSON.stringify(readiness)}`);
// 数据库里的识别地址优先于环境变量；改成测试地址，让两个进程算出同一个服务身份。
db.prepare("UPDATE live_mixcut_asr_providers SET baseUrl=? WHERE id='volc-flash-asr'").run(asrUrl);

const { createLiveMixcutProject } = await import('../lib/live-mixcut/projects.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
const { randomUUID } = await import('node:crypto');

const project = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'VIRAL06', editorName: '技术验收' });
const batchId = project.batchId;
const missingBatchId = createBatchProduction(db, project.id, '没分析完', undefined, { planningMode: 'formula' });

async function video(name, color, withAudio = false) {
  const file = path.join(root, name);
  const args = ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${withAudio ? 5 : 1}`];
  if (withAudio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:a', 'aac', '-shortest');
  await runFfmpeg([...args, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  return registerManagedCopy(db, project.id, { sourcePath: file });
}
const red = await video('red.mp4', 'red');
const orange = await video('orange.mp4', 'orange');
const purple = await video('purple.mp4', 'purple', true);
const brown = await video('brown.mp4', 'brown', true);
const green = await video('green.mp4', 'green');
const yellow = await video('yellow.mp4', 'yellow');
const bind = (assetId, sourcePath, targetBatch = batchId) =>
  registerFormulaAssetBinding(db, project.id, targetBatch, { assetId, sourcePath });

const g1 = bind(red, '素材/G1_钩子镜头_悬念-抗造_抖快-淘宝信息流_单人出镜_手按坐垫.mp4');
const p3 = bind(orange, '素材/P3_产品卖点展示_全景_详情页_单人出镜.mp4');
const s5 = bind(green, '素材/S5_产品卖点展示_整体外观_全平台_无人出镜.mp4');
const vo1 = bind(purple, '素材/VO1_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“养猫三年，我终于敢买真皮沙发了。”.mp4');
const vo2 = bind(brown, '素材/VO2_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“买皮沙发踩过坑的，先别划走。”.mp4');
// 第二个批次的素材故意不做分析：界面应提示「先分析素材」。
bind(yellow, '素材/G2_钩子镜头_悬念-承重_小红书_单人出镜.mp4', missingBatchId);

function analysisOf(description) {
  return { method: VIDEO_ACTION_ANALYSIS_METHOD, durationUs: 3_000_000, summary: description,
    sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }] };
}
function saveAnalysis(fingerprint, description) {
  saveFormulaMaterialAnalysis(db, project.id, { contentFingerprint: fingerprint, analysis: analysisOf(description),
    provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision' } });
}
saveAnalysis(g1.contentFingerprint, '手按坐垫，坐垫回弹');
saveAnalysis(p3.contentFingerprint, '全景展示沙发整体');
saveAnalysis(s5.contentFingerprint, '无人出镜，全景外观');

function saveSpeech(fingerprint, text, words) {
  saveFormulaSourceSpeechCache(db, project.id, { contentFingerprint: fingerprint,
    serviceIdentityJson: JSON.stringify(asrIdentity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: purple,
      contentFingerprint: fingerprint, status: 'transcribed', sourceId: 'fixture-source',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text, words,
      audioStreamIndex: 0, transcriptionIdentity: null } });
}
saveSpeech(vo1.contentFingerprint, '三二一开始。养猫三年，我终于敢买真皮沙发了。OK.', [
  { text: '三二一开始', startUs: 0, endUs: 1_200_000 },
  { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
  { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 },
  { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 },
]);
saveSpeech(vo2.contentFingerprint, '买皮沙发踩过坑的，先别划走。', [
  { text: '买皮沙发踩过坑的', startUs: 1_200_000, endUs: 3_000_000 },
  { text: '先别划走', startUs: 3_000_000, endUs: 4_000_000 },
]);
const notes = readFormulaMaterialNotes(db, project.id, batchId);
await organizeFormulaMaterialNotes(db, project.id, batchId, {
  expectedRevision: notes.revision,
  bindingIds: [vo1.id, vo2.id],
}, {
  id: 'fixture-vision', name: '假画面', model: 'fixture-vision',
  analyze: async () => ({
    method: VIDEO_ACTION_ANALYSIS_METHOD, durationUs: 5_000_000, summary: '人物对镜头说话',
    sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 1_000_000, endUs: 4_200_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 5_000_000, description: '人物对镜头说话', labels: [], qualityScore: 0.9 }],
    speechObservation: { onCamera: 'yes', reason: '人物对镜头说话' },
  }),
});

// 默认显示最新版本（第 2 版，3 条卖点）；第 1 版只有 2 条，用来验证换版本要重新对照。
const library1 = { id: randomUUID(), revision: 2, points: ['坐垫填充', '实木框架', '头层牛皮'] };
const library2 = { id: randomUUID(), revision: 1, points: ['坐垫填充', '实木框架'] };
function seedLibrary(library) {
  const createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
    .run(library.id, project.id, library.revision, `fixture-${library.revision}`,
      JSON.stringify({ id: 'fixture-vision', name: '假卖点视觉', model: 'fixture-vision' }),
      'ready', '{}', createdAt);
  library.pointIds = library.points.map((title, index) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,1,?)`)
      .run(id, library.id, index, title, `${title}的卖点原文`, `${title}的详解`, `${title}的详情页原文`, '[]', createdAt);
    return id;
  });
}
seedLibrary(library1);
seedLibrary(library2);
db.close();

// ---------------------------------------------------------------------------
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
async function stop() { await stopTestServer(server, origin); }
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
    name: '验收对照文本模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key', model: 'fixture-text',
    supportsVision: true,
  });
  // 第二个模型：用来验证换模型不算过期（工单 13）。
  const otherProvider = await json('/api/providers/script', {
    name: '验收换上的模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key', model: 'fixture-other',
    supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(`${origin}/live-mixcut/${project.id}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();

  // 1. 还没对照：卖点和全部口播台词都能看到；有「重新对照」按钮。
  // 口播台词在卖点清单下面，原文件名直接显示，点它预览。
  await expect(page.getByText('卖点清单', { exact: true })).toBeVisible();
  await expect(page.getByText('坐垫填充', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toBeVisible();
  assert.equal(calls.length, 0, '打开界面只读缓存，不调用模型');
  await expect(page.getByLabel('补拍参考和口播台词')).toHaveCount(0);
  const voicePanel = page.getByLabel('口播台词', { exact: true });
  const voiceToggle = voicePanel.getByRole('button', { name: /^口播台词/ });
  await expect(voiceToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(voicePanel.getByText('养猫三年，我终于敢买真皮沙发了。', { exact: true })).toHaveCount(0);
  await voiceToggle.click();
  await expect(voicePanel.getByText('养猫三年，我终于敢买真皮沙发了。', { exact: true })).toBeVisible();
  await expect(voicePanel.getByText('买皮沙发踩过坑的，先别划走。', { exact: true })).toBeVisible();
  await expect(voicePanel.getByText('原声：养猫三年我终于敢买真皮沙发了', { exact: true })).toBeVisible();
  const firstPreview = voicePanel.getByRole('button', { name: `预览 ${vo1.sourceName}`, exact: true });
  const secondPreview = voicePanel.getByRole('button', { name: `预览 ${vo2.sourceName}`, exact: true });
  await expect(firstPreview).toBeVisible();
  await expect(secondPreview).toBeVisible();
  const voicePlayer = voicePanel.locator('video');
  await expect(voicePlayer).toHaveCount(0);
  await firstPreview.click();
  await expect(voicePlayer).toHaveAttribute('src', new RegExp(`/assets/${purple}/preview`));
  await expect.poll(() => voicePlayer.evaluate(video => video.currentTime > 0 && !video.muted)).toBe(true);
  await voicePanel.screenshot({ path: path.join(evidence, '05-voice-preview.png') });
  await secondPreview.click();
  await expect(voicePlayer).toHaveCount(1);
  await expect(voicePlayer).toHaveAttribute('src', new RegExp(`/assets/${brown}/preview`));
  await voicePanel.getByRole('button', { name: `收起预览 ${vo2.sourceName}`, exact: true }).click();
  await expect(voicePlayer).toHaveCount(0);
  const panelBox = await page.getByLabel('卖点库', { exact: true }).boundingBox();
  const voiceBox = await voicePanel.boundingBox();
  assert(panelBox && voiceBox && voiceBox.y >= panelBox.y + panelBox.height, '口播台词在卖点清单下面，不并排');
  await page.screenshot({ path: path.join(evidence, '01-before-compare.png'), fullPage: true });

  // 2. 点「重新对照」：两种对照各一次，显示镜头数、例子、补拍参考和「要你定」。
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toBeDisabled();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '重新对照', exact: true }).click();
  await expect.poll(() => calls.length, { timeout: 20_000 }).toBe(2);
  assert.deepEqual(calls.map(call => call.kind), ['materials', 'voice']);
  assert.deepEqual(calls[0].points, ['SP1', 'SP2', 'SP3']);
  assert.deepEqual(calls[0].materials.sort(), ['G1', 'P3', 'S5'], '模型只拿到画面镜头');
  await expect(page.getByText('有镜头 2 段', { exact: true })).toBeVisible();
  await expect(page.getByText('有镜头 1 段', { exact: true })).toBeVisible();
  // 卖点默认收起成一行；镜头例子在「看依据和限定」里，先点开卖点再点开依据才显示。
  const sellingPoints = page.getByLabel('卖点库', { exact: true });
  const cushion = sellingPoints.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: '勾选卖点 坐垫填充', exact: true }) });
  const cushionExample = cushion.getByText('手按坐垫，坐垫回弹', { exact: false });
  await expect(cushionExample).toHaveCount(0);
  await expect(sellingPoints.getByRole('button', { name: '看依据和限定', exact: true })).toHaveCount(0);
  await cushion.getByRole('button', { name: /^坐垫填充/ }).click();
  await expect(cushionExample).toHaveCount(0);
  await cushion.getByRole('button', { name: '看依据和限定', exact: true }).click();
  await expect(cushionExample).toBeVisible();
  // 补拍参考不单独占一栏：卡上打标签，清单顶部汇总。
  await expect(page.getByText('没拍到镜头 · 补拍参考', { exact: true })).toBeVisible();
  await expect(page.getByLabel('卖点汇总').getByText(/1 条没拍到镜头（补拍参考）：头层牛皮/)).toBeVisible();
  await expect(voicePanel.getByText('要你定', { exact: true })).toBeVisible();
  await expect(voicePanel.getByText('暗示不怕猫抓，卖点库里没有防猫抓的说法', { exact: false })).toBeVisible();
  await expect(voicePanel.getByText(/1 句要你定/)).toBeVisible();
  await expect(page.getByText('对照已是最新。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(evidence, '02-compared.png'), fullPage: true });

  // 「全部展开」一次展开全部卖点，「全部收起」收回成一行一条。
  const pointToggles = sellingPoints.getByRole('button', { name: /^(坐垫填充|实木框架|头层牛皮)/ });
  await expect(pointToggles).toHaveCount(3);
  await page.getByRole('button', { name: '全部展开', exact: true }).click();
  for (let index = 0; index < 3; index += 1) await expect(pointToggles.nth(index)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('实木框架的详解', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '全部收起', exact: true }).click();
  for (let index = 0; index < 3; index += 1) await expect(pointToggles.nth(index)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('实木框架的详解', { exact: true })).toHaveCount(0);

  // 2b. 换模型不算过期：卖点库和素材都没变，不提示重新对照，也不调用模型。
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(otherProvider.id);
  await expect.poll(async () => (await json('/api/live-mixcut/ai-model', undefined, 'GET')).selected?.id).toBe(otherProvider.id);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByRole('combobox', { name: 'AI 模型', exact: true })).toHaveValue(otherProvider.id);
  await expect(page.getByText('对照已是最新。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toHaveCount(0);
  assert.equal(calls.length, 2, '换模型不调用模型');
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);

  // 3. 刷新页面：同样输入直接命中缓存，不再调用模型。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByText('有镜头 2 段', { exact: true })).toBeVisible();
  assert.equal(calls.length, 2, '刷新不会重新调用模型');

  // 4. 换到旧版本（还没对照）：出现「重新对照」；点了才调用模型。
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(library2.id);
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toBeVisible();
  await expect(page.getByText('有镜头 2 段', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '重新对照', exact: true }).click();
  await expect.poll(() => calls.length, { timeout: 20_000 }).toBe(4);
  assert.deepEqual(calls.slice(2).map(call => call.kind), ['materials', 'voice']);
  await expect(page.getByText('有镜头 2 段', { exact: true })).toBeVisible();
  await expect(page.getByText('有镜头 1 段', { exact: true })).toBeVisible();
  // 第 1 版只有两条卖点，都有镜头，清单顶部汇总显示「每条卖点都有镜头」。
  await expect(page.getByLabel('卖点汇总').getByText('每条卖点都有镜头。', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '03-library-v2.png'), fullPage: true });

  // 5. 换到素材没分析完的批次：提示先分析素材，不出现「重新对照」，也不调用模型。
  await page.getByTestId(`live-mixcut-batch-${missingBatchId}`).getByRole('button').first().click();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByText(/先分析素材/).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: '重新对照', exact: true })).toHaveCount(0);
  assert.equal(calls.length, 4, '素材没分析完不调用模型');
  await page.screenshot({ path: path.join(evidence, '04-missing-materials.png'), fullPage: true });

  // 6. 「提取卖点」运行的最后一步：生产 API 里素材分析完了就自动对照一次。
  const projectQuery = `projectId=${encodeURIComponent(project.id)}`;
  const detailImage = await sharp({ create: { width: 1200, height: 2000, channels: 3, background: '#c33' } })
    .jpeg({ quality: 70 }).toBuffer();
  const form = new FormData();
  form.append('files', new Blob([detailImage], { type: 'image/jpeg' }), '详情-1.jpg');
  const imported = await (await fetch(`${origin}/api/live-mixcut/viral/detail-pages?${projectQuery}`,
    { method: 'POST', body: form })).json();
  assert.equal(imported.images.length, 1, '详情页导入成功');

  const beforeExtract = await json(`/api/live-mixcut/viral/selling-points?${projectQuery}`, undefined, 'GET');
  const comparisonCalls = () => calls.filter(call => call.kind === 'materials' || call.kind === 'voice').length;
  const comparisonsBefore = comparisonCalls();
  const extracted = await json(`/api/live-mixcut/viral/selling-points?${projectQuery}`, {
    expectedRevision: beforeExtract.revision, providerId: provider.id, batchId, textProviderId: provider.id,
  }, 'POST');
  assert.equal(extracted.library.revision, beforeExtract.revision + 1);
  // 工单 04 后的契约：有 02 摘要走确定性画面证据对照；素材尚无当前版本定向证据 → 待对照（不提前标缺镜），
  // 自动对照只保留口播台词对照，不再调用文本模型猜卖点匹配，也不写旧 selling_point_materials 缓存。
  assert.equal(extracted.comparison.state, 'pending');
  assert.match(extracted.comparison.message, /^待对照：/);
  assert.match(extracted.comparison.message, /定向证据/);
  assert.equal(comparisonCalls(), comparisonsBefore + 1, '自动对照只调用口播台词对照，不调用卖点文本匹配');
  assert.equal(calls[calls.length - 1].kind, 'voice');
  assert.equal(calls.filter(call => call.kind === 'materials').length, 2, '本流程只有旧版本兼容路径的 2 次卖点对照');
  assert(!extracted.run.errors.some(item => /跳过卖点对照/.test(item)));
  const autoView = await json(`/api/live-mixcut/viral/comparisons?${projectQuery}`
    + `&batchId=${encodeURIComponent(batchId)}&libraryId=${encodeURIComponent(extracted.library.id)}`
    + `&providerId=${encodeURIComponent(provider.id)}`, undefined, 'GET');
  assert.equal(autoView.ready, true);
  assert.equal(autoView.sellingPointComparison.mode, 'targeted');
  assert.equal(autoView.sellingPointComparison.status, 'pending');
  assert.equal(autoView.sellingPointComparison.themes[0].status, 'pending');
  assert.equal(autoView.sellingPointComparison.themes[0].statusLabel, '待对照');
  assert.equal(autoView.sellingPointComparison.candidates.length, 0, '没有定向证据不产生候选');
  assert(autoView.sellingPointComparison.pendingReasons.some(reason => /定向证据/.test(reason)));
  assert.equal(autoView.sellingPointMaterials.result, null, '定向模式不写旧文本匹配结果');
  assert.equal(autoView.sellingPointMaterials.stale, false);
  assert.equal(autoView.voiceLineReview.stale, false, '口播台词对照能力保留并缓存');

  // 7. 素材没分析完的批次：提取完成但对照跳过，原因记进提取运行结果。
  const beforeSkip = await json(`/api/live-mixcut/viral/selling-points?${projectQuery}`, undefined, 'GET');
  const comparisonsBeforeSkip = comparisonCalls();
  const skippedExtract = await json(`/api/live-mixcut/viral/selling-points?${projectQuery}`, {
    expectedRevision: beforeSkip.revision, providerId: provider.id, batchId: missingBatchId, textProviderId: provider.id,
  }, 'POST');
  assert.equal(comparisonCalls(), comparisonsBeforeSkip, '素材没分析完不调用对照模型');
  assert.equal(skippedExtract.comparison.state, 'skipped');
  assert.match(skippedExtract.comparison.message, /先.*分析素材/);
  const afterSkip = await json(`/api/live-mixcut/viral/selling-points?${projectQuery}`, undefined, 'GET');
  assert(afterSkip.run.errors.some(item => /先.*分析素材/.test(item)), '跳过原因写进提取说明');

  // 8. 在口播台词里修正原片。接口和界面都应立即只剩另一条口播。
  await page.getByTestId(`live-mixcut-batch-${batchId}`).getByRole('button').first().click();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  const viewUrl = `/api/live-mixcut/batches/${batchId}/formula/material-view?${projectQuery}`;
  const beforeCorrection = await json(viewUrl, undefined, 'GET');
  const callsBeforeCorrection = calls.length;
  await voiceToggle.click();
  await firstPreview.click();
  await Promise.all([
    page.waitForResponse(async response => response.request().method() === 'GET'
      && new URL(response.url()).pathname === '/api/live-mixcut/viral/write-runs'
      && response.ok() && (await response.json()).readiness?.voiceLineCount === 1),
    voicePanel.getByRole('button', { name: `将 ${vo1.sourceName} 改为画面镜头`, exact: true }).click(),
  ]);
  await expect(voicePanel.getByRole('status')).toHaveText('已将 VO1 改为画面镜头。');
  await expect(firstPreview).toHaveCount(0);
  await expect(voicePlayer).toHaveCount(0);
  await expect(secondPreview).toBeVisible();
  const materialAfter = await json(viewUrl, undefined, 'GET');
  assert.equal(materialAfter.items.length, beforeCorrection.items.length);
  const corrected = materialAfter.items.find(item => item.assetId === purple);
  assert.equal(corrected.voiceType, 'no');
  assert.equal(corrected.voiceTypeSource, 'manual');
  assert.equal(corrected.available, true);
  assert.equal(calls.length, callsBeforeCorrection, '修正只保存人工类型，无需模型');

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await voiceToggle.click();
  await expect(secondPreview).toBeVisible();
  await expect(firstPreview).toHaveCount(0);

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId: project.id, batchId, missingBatchId,
    libraries: [library1.id, library2.id], calls,
    pageErrors, fixtureErrors,
  }, null, 2));
  console.log('production viral comparisons UI passed: comparisons, source video playback, one-click voice correction');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
  }
  throw error;
} finally {
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
