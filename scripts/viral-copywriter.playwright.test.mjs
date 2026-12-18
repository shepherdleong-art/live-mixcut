// 生产界面 + 公共 API + 本机回环假模型；SQLite、视频、迁移都是真的。
// 先 npm run build，再 node scripts/viral-copywriter.playwright.test.mjs。
// 覆盖：写脚本设置、预估、开始写、已写列表、停止、继续；不调用任何真实收费模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-copywriter-ui-'));
const evidence = path.resolve(process.env.VIRAL_COPYWRITER_EVIDENCE || 'outputs/verification/07-viral-copywriter');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

// 种子数据要用同一份数据根；必须在 import 业务模块之前设好。
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';
const TEMPLATE_ROWS = [
  ['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID'],
  ['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT, '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-1'],
  ['J2', '沙发', '功能沙发', '占位模板', '占位', '测试文本', '', '', 'tpl-2'],
];

const calls = [];
const fixtureErrors = [];
const state = { draftDelayMs: 0, draftMode: 'success', modeDraftCount: 0 };

/** 假文本模型：识别提示词里的 kind，返回固定的结构化 JSON。 */
function draftVariant(platform, assignment) {
  const variants = [
    { title: '真皮沙发放心养猫', coverPrimary: '养猫也能买真皮', pain: '怕猫抓、又怕不好打理，很多人卡在这一步。', selling: '这张沙发用半青皮，猫爪划一下也不心疼。', cta: '点下方链接看看。' },
    { title: '养猫家庭选沙发', coverPrimary: '关键看皮面', pain: '担心猫抓，也担心难清理，这些顾虑我都懂。', selling: '半青皮这个材质，钥匙划一下也不留印子。', cta: '喜欢就点下方链接。' },
    { title: '客厅里养猫也能用', coverPrimary: '打理不麻烦', pain: '家里有猫，选沙发怕抓花，我也纠结很久。', selling: '这张沙发的皮面用的是半青皮，摸着扎实。', cta: '想看细节点下方链接。' },
    { title: '周末在家看皮面', coverPrimary: '摸一摸再挑', pain: '周末总想窝在客厅，坐垫摸着舒服很重要。', selling: '手掌沿着半青皮轻轻推过去，能看到自然的纹路。', cta: '把细节放大看，点这里。' },
  ];
  const variant = variants[(platform === '抖音' ? 2 : 0) + (assignment ? 0 : 1)];
  return {
    title: variant.title,
    coverTitleParts: { primary: variant.coverPrimary, secondary: '沙发怎么挑' },
    note: '',
    segments: [
      { label: '钩子', text: assignment?.line ?? variant.coverPrimary + '。', refs: [] },
      { label: '痛点', text: variant.pain, refs: [1] },
      { label: '卖点', text: variant.selling, refs: [2] },
      { label: '逼单', text: variant.cta, refs: [] },
    ],
  };
}

const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    const kind = String(prompt.kind ?? '').replace(/^viral_/, '');
    calls.push({ kind });
    let answer;
    if (kind === 'point_filter') answer = { keep: [1, 2] };
    else if (kind === 'template_analysis') {
      answer = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
    } else if (kind === 'draft') {
      state.modeDraftCount += 1;
      if (state.draftDelayMs) await new Promise(resolve => setTimeout(resolve, state.draftDelayMs));
      if (response.destroyed || response.writableEnded) return;
      if (state.draftMode === 'invalid-json-once' && state.modeDraftCount === 1) {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          choices: [{ message: { content: '{这不是合法 JSON' }, finish_reason: 'stop' }],
        }));
        return;
      }
      if (state.draftMode === 'reasoning-only') {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          choices: [{
            message: {
              content: '',
              reasoning_content: `${'推理内容'.repeat(120)}REASONING_BODY_MARKER${'推理内容'.repeat(8)}`,
            },
            finish_reason: 'stop',
          }],
        }));
        return;
      }
      answer = draftVariant(prompt.platform, prompt.voiceOverAssignment);
    } else if (kind === 'repair') {
      answer = prompt.currentDraft;
    } else {
      throw new Error(`未知任务：${prompt.kind}`);
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed) response.writeHead(500).end('fixture contract failed');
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
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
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

/** 停服务器后直接往 SQLite 里放素材、卖点库和模板；这些数据本来由 02/04/05 的界面生产。 */
async function seed(projectId, batchId) {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  try {
    db.pragma('foreign_keys=ON');
    const { runFfmpeg } = await import('../lib/ffmpeg.ts');
    const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
    const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
    const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
    const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
    const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
    const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
    const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
    const ExcelJS = (await import('exceljs')).default;

    let colorSeed = 0x304050;
    const makeAsset = async (name, withAudio = false) => {
      colorSeed = (colorSeed + 0x1d47) & 0xffffff;
      const file = path.join(root, `${name}.mp4`);
      const color = `0x${colorSeed.toString(16).padStart(6, '0')}`;
      await runFfmpeg(withAudio
        ? ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=2`, '-f', 'lavfi',
          '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
        : ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=1`, '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p', '-y', file]);
      return registerManagedCopy(db, projectId, { sourcePath: file });
    };
    const visualAsset = await makeAsset('shot-visual');
    const voiceAsset = await makeAsset('shot-voice', true);
    const g1 = registerFormulaAssetBinding(db, projectId, batchId, { assetId: visualAsset,
      sourcePath: '素材/G1_钩子镜头_悬念-抗造_淘宝信息流_单人出镜_猫爪划皮面.mp4' });
    const vo1 = registerFormulaAssetBinding(db, projectId, batchId, { assetId: voiceAsset,
      sourcePath: `素材/VO1_通用口播话术_口播-真人_全平台_单人出镜_“${VO_LINE}”.mp4` });
    const speechService = captureFormulaSpeechService();
    saveFormulaSourceSpeechCache(db, projectId, { contentFingerprint: vo1.contentFingerprint,
      serviceIdentityJson: JSON.stringify(speechService.identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: voiceAsset,
        contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
        words: [
          { text: '三二一开始', startUs: 0, endUs: 1_200_000 },
          { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
          { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 },
        ], audioStreamIndex: 0, transcriptionIdentity: null } });
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1',
      analyze: async ({ sourceName }) => {
        const voice = sourceName?.includes('VO1');
        return {
          method, durationUs: 3_000_000, summary: voice ? '人物对镜头说话' : '猫爪划过皮面',
          sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
          usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
          scenes: [{ startUs: 0, endUs: 3_000_000, description: voice ? '人物对镜头说话' : '猫爪划过皮面',
            labels: [], qualityScore: 0.9 }],
          speechObservation: voice
            ? { onCamera: 'yes', reason: '人物对镜头说话' }
            : { onCamera: 'no', reason: '猫爪划过皮面，无对镜口播' },
        };
      } };
    await organizeFormulaMaterialNotes(db, projectId, batchId,
      { expectedRevision: notes.revision, bindingIds: [g1.id, vo1.id] }, vision);

    const now = new Date().toISOString();
    const libraryId = 'ui-lib-1';
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,1,'fp','{}','ready',?,?)`).run(libraryId, projectId,
      JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1, productName: '云朵沙发', category: '沙发', brand: '' }] }), now);
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertPoint.run('ui-sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '["仅中荔枝纹款"]', 1, now);
    insertPoint.run('ui-sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', 1, now);

    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('沙发');
    for (const row of TEMPLATE_ROWS) sheet.addRow(row);
    await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '模板.xlsx' });
  } finally {
    (await import('../lib/db.ts')).closeDb();
    db.close();
  }
}

try {
  await start();
  const provider = await json('/api/providers/script', {
    name: '验收文本模型', baseUrl: fixtureOrigin, apiKey: 'fake-key', model: 'fixture-text',
    // 工单 13：整个实拍混剪只用一个「AI 模型」，列表只放支持视觉理解的模型。
    supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('VIRAL07');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const batchId = project.batchId;
  assert(projectId && batchId);

  // 造数据：停服务后直接写库，再重开。
  await stop();
  await seed(projectId, batchId);
  await start();

  const writeUrl = `/api/live-mixcut/viral/write-runs?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const overview = () => json(writeUrl, undefined, 'GET');
  const progress = () => json(`${writeUrl}&progress=1`, undefined, 'GET');

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  // 工单 09 后第二步顶部是三栏选题策划；旧共享卖点库/旧写稿面板保留在下方，视口断言前逐个滚入视口。
  const legacyPointCheckbox = page.getByRole('checkbox', { name: /^勾选卖点/ }).first();
  // 旧库兼容清单本身有内层滚动；显式滚动外层步骤容器把整张卖点库卡片带入视口。
  await page.evaluate(() => {
    const library = document.querySelector('[data-testid="selling-point-library"]');
    library?.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
  await expect(legacyPointCheckbox).toBeInViewport({ ratio: 1 });
  const generate = page.getByRole('button', { name: '生成脚本', exact: true });
  await generate.scrollIntoViewIfNeeded();
  await expect(generate).toBeInViewport({ ratio: 1 });
  const legacyWriteHeading = page.getByRole('heading', { name: '写脚本', exact: true });
  await legacyWriteHeading.scrollIntoViewIfNeeded();
  await expect(legacyWriteHeading).toBeInViewport();
  await expect(page.getByText(/还不能写脚本/)).toHaveCount(0);

  // 1. 设置和预估：选平台、条数、时长、份数，开始前看到预计调用次数和时间。
  await page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true }).check();
  await page.getByLabel('淘宝信息流 写几条', { exact: true }).fill('2');
  await expect(page.getByText(/预计 2 条文案 · 产出 2 行 · 缓存命中时首稿 2 次/)).toBeVisible();
  await expect(page.getByText(/每条最多再修补一次（上限共 4 次）/)).toBeVisible();
  await expect(page.getByText(/按当前 4 路并发约 10 秒/)).toBeVisible();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const checkedPoints = page.getByRole('region', { name: '卖点库', exact: true }).getByRole('checkbox', { checked: true });
  const checkedNames = await checkedPoints.evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  assert(checkedNames.length > 0);
  for (const name of checkedNames) {
    const checkbox = page.getByRole('checkbox', { name, exact: true });
    await checkbox.click();
    await expect(checkbox).not.toBeChecked();
  }
  await expect(generate).toBeDisabled();
  for (const name of checkedNames) {
    const checkbox = page.getByRole('checkbox', { name, exact: true });
    await checkbox.click();
    await expect(checkbox).toBeChecked();
  }
  await expect(generate).toBeEnabled();
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('2');
  assert.equal(calls.length, 0, '选模型和看预估不调用模型');
  await page.screenshot({ path: path.join(evidence, '01-settings-estimate.png'), fullPage: true });

  // 2. 写脚本：等列表出现两条，正文逐字保留口播台词、最后一行号召下单。
  await generate.click();
  await expect(page.getByText('第 1 条', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('第 2 条', { exact: true })).toBeVisible();
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '去生成设置', exact: true })).toBeEnabled({ timeout: 60_000 });
  let view = await overview();
  assert.equal(view.run.state, 'completed');
  assert.equal(view.run.counts.ready, 2);
  assert.equal(view.scripts.length, 2);
  assert.deepEqual(view.scripts.map(script => script.bodyText.includes(VO_LINE)), [true, false],
    '同平台一个口播镜头只分配给第一条脚本，第二条使用纯配音');
  assert(view.scripts.every(script => script.lines.at(-1).paragraph === 'cta'));
  assert.equal(view.scripts[0].bodyText === view.scripts[1].bodyText, false, '两条文案不重复');
  assert.equal(calls.filter(call => call.kind === 'point_filter').length, 1, '同模板同候选并发只筛选一次');
  assert.equal(calls.filter(call => call.kind === 'template_analysis').length, 1, '同模板只拆解一次');
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2, '两条各一次首稿');
  assert.equal(calls.some(call => call.kind === 'humanize' || call.kind === 'smooth'), false);
  assert.equal(view.run.stats.drafts, 2);
  assert.equal(view.run.stats.pointFilters, 1);
  assert.equal(view.run.stats.templateAnalyses, 1);
  assert.equal(view.run.callCount, view.run.stats.total);
  await expect(page.getByTestId('draft-fulltext')).toContainText(VO_LINE);
  // 写稿验稿的黄/灰提示现在会显示在审脚本表（工单 04）：这条夹具的文案本身没有
  // 「口播＋后文」断裂，只允许字数/修改说明这类非致命提示，且不能出现红标。
  const draftWarnings = view.scripts.flatMap(script => script.warnings);
  assert.equal(draftWarnings.some(warning => /continuity|vo_withdrawn|vo_not_used/.test(warning.code)),
    false, `没有口播连贯问题：${JSON.stringify(draftWarnings)}`);
  assert.equal(view.scripts.every(script => script.status === 'ready'), true);
  await expect(page.getByTestId('draft-warnings')).toBeVisible();
  await expect(page.getByTestId('draft-warnings')).not.toContainText('口播＋后文');
  await expect(page.getByTestId('write-request-stats')).toContainText('上次实发 4 次');
  await page.screenshot({ path: path.join(evidence, '02-written-list.png'), fullPage: true });

  // 3. 追加保留 + 停止和继续：已有 2 条脚本回准备脚本再生成 2 条，原有 2 条保留；慢模型点停止后继续只补没写完的。
  await page.getByTestId('script-tab-prepare').click();
  await expect(page.getByTestId('write-append-hint')).toContainText('当前已有 2 条脚本');
  await page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: '写 抖音 的脚本', exact: true }).check();
  await page.getByLabel('抖音 写几条', { exact: true }).fill('2');
  state.draftDelayMs = 2_500;
  await page.getByRole('button', { name: '追加生成脚本', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeEnabled({ timeout: 20_000 });
  // 等服务端真的进入写作阶段再停，避免还没建好运行就取消。
  await expect.poll(async () => {
    const current = await progress();
    return current.run?.state === 'running' && current.run.counts.writing > 0;
  }, { timeout: 20_000 }).toBe(true);
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await expect(page.getByText(/已停止/).first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await progress()).run?.state, { timeout: 20_000 }).toBe('cancelled');
  const stopped = await overview();
  assert(stopped.run.counts.queued + stopped.run.counts.ready >= 3, '原有 2 条保留，没写完的回到排队');

  state.draftDelayMs = 0;
  await page.getByRole('button', { name: '继续写', exact: true }).click();
  await expect.poll(async () => (await progress()).run?.state, { timeout: 60_000 }).toBe('completed');
  const resumed = await overview();
  assert.equal(resumed.run.counts.queued, 0);
  assert.equal(resumed.run.counts.ready, 4,
    `原有 2 条加上新写的 2 条共 4 条。${resumed.scripts.flatMap(row => row.errorMessage ?? []).join('；')}`);
  assert.equal(resumed.scripts.length, 4);
  await expect(page.getByText('已写完', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '03-stop-continue.png'), fullPage: true });

  // 手动删除一条，再手动清空全部，确认只有手动删除才会移除旧脚本。
  await page.getByTestId('draft-delete').click();
  await expect.poll(async () => (await overview()).scripts.length, { timeout: 20_000 }).toBe(3);
  await page.getByTestId('draft-clear-all').click();
  await page.getByTestId('draft-clear-confirm').click();
  await expect.poll(async () => (await overview()).scripts.length, { timeout: 20_000 }).toBe(0);

  // 4. 实际审脚本表：无效 JSON 空稿重取一次后成稿；仅推理 512 字只请求一次并显示真实失败卡片。
  await page.getByTestId('script-tab-prepare').click();
  await page.getByLabel('抖音 写几条', { exact: true }).fill('1');
  state.draftMode = 'invalid-json-once';
  state.modeDraftCount = 0;
  await page.getByRole('button', { name: '生成脚本', exact: true }).click();
  await expect.poll(async () => (await progress()).run?.state, { timeout: 60_000 }).toBe('completed');
  const recovered = await overview();
  assert.equal(recovered.run.stats.draftRefetches, 1);
  assert.equal(recovered.run.stats.networkRetries, 0);
  assert.equal(recovered.scripts[0].status, 'ready');
  await expect(page.getByTestId('write-request-stats')).toContainText('空稿重取 1');
  await page.screenshot({ path: path.join(evidence, '04-invalid-json-refetch.png'), fullPage: true });

  await page.getByTestId('script-tab-prepare').click();
  state.draftMode = 'reasoning-only';
  state.modeDraftCount = 0;
  await page.getByRole('button', { name: '追加生成脚本', exact: true }).click();
  await expect.poll(async () => (await progress()).run?.state, { timeout: 60_000 }).toBe('completed');
  const reasoningRun = await overview();
  assert.equal(reasoningRun.scripts.length, 2, '新条失败时保留上一条已写好的脚本');
  assert.equal(reasoningRun.scripts[0].status, 'ready');
  assert.equal(reasoningRun.scripts[1].status, 'failed');
  assert.match(reasoningRun.scripts[1].errorMessage,
    /AI 写文案调用失败（验收文本模型 · fixture-text）：.*只返回了推理内容.*正文为空/);
  assert.equal(reasoningRun.run.stats.drafts, 1);
  assert.equal(reasoningRun.run.stats.draftRefetches, 0);
  assert.equal(reasoningRun.run.stats.networkRetries, 0);
  await expect(page.getByTestId('draft-review')).toBeVisible();
  await page.getByRole('button', { name: /第 2 条/ }).click();
  await expect(page.getByTestId('draft-error')).toContainText(
    /AI 写文案调用失败（验收文本模型 · fixture-text）：.*只返回了推理内容.*正文为空/);
  assert.equal((await page.locator('body').innerText()).includes('REASONING_BODY_MARKER'), false,
    '审脚本表不得显示推理正文');
  await page.screenshot({ path: path.join(evidence, '05-reasoning-failure-card.png'), fullPage: true });
  // 工单 10 收尾：旧写稿（非选题快照运行）仍只提供失败稿上的单条重试，不显示按选题的整批重试入口。
  await expect(page.getByTestId('draft-retry-one')).toBeVisible();
  assert.equal(await page.getByTestId('draft-retry-failed').count(), 0, '旧写稿运行不显示按选题的整批重试入口');

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId,
    calls: calls.map(call => call.kind),
    runStates: {
      first: view.run.state, stopped: stopped.run.state, resumed: resumed.run.state,
      recovered: recovered.run.state, reasoning: reasoningRun.run.state,
    },
    callsTotal: calls.length, pageErrors, fixtureErrors,
  }, null, 2));
  console.log('production viral copywriter UI passed: settings, write, retry, failure card, stop, continue');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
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
