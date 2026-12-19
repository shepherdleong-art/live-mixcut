// 工单 10 聚焦验收：真实页面「AI 写脚本」→ 假模型捕获策划 payload → 进度 → 自动审稿表 →
// 全文/标题/选题依据展开 → 手改保存 → 单条重写/持久化撤销 → 返回策划保留手改 → 覆盖范围确认 →
// 部分失败重试 → 刷新恢复不重发 → 去生成设置边界。
// 隔离临时数据根 + 合成/直接种子 + 本机回环假文本模型；不调用真实收费模型、不碰生产库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-writing-e2e-'));
const evidence = path.resolve(process.env.TOPIC_WRITING_E2E_EVIDENCE || 'docs/verification/selling-point-summary-c/after-t10/e2e');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

// ---------------------------------------------------------------------------
// 假文本模型（本机回环）：按请求 topicPlan 字段生成三人群各自不同的正文
// ---------------------------------------------------------------------------
const state = { draftDelayMs: 0, failFor: null, draftCalls: [], repairCalls: [], errors: [] };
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
    if (kind === 'template_analysis') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] }) } }],
      }));
      return;
    }
    if (kind === 'point_filter') {
      const keep = Array.from({ length: prompt.sellingPoints?.length ?? 1 }, (_, index) => index + 1);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ keep }) } }],
      }));
      return;
    }
    if (kind === 'draft') {
      state.draftCalls.push({ topicPlan: prompt.topicPlan, buyerQuestion: prompt.buyerQuestion, template: prompt.template, evidenceRefs: prompt.evidenceRefs, raw: prompt });
      if (state.draftDelayMs) await new Promise(resolve => setTimeout(resolve, state.draftDelayMs));
      if (response.destroyed || response.writableEnded) return;
      if (state.failFor && prompt.topicPlan?.audience?.id === state.failFor) {
        response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: '假上游一次性失败' } }));
        return;
      }
      const t = prompt.topicPlan;
      const fact = t.facts[0];
      const sceneText = String(t.scene).replace(/[^\u4e00-\u9fff]/g, '');
      const tail = sceneText.slice(-2);
      const anchor = sceneText.slice(-4);
      const cta = `点下方链接看看${tail}。`;
      const segments = [
        { label: '钩子', text: `${t.scene}。`, refs: [], evidenceRefs: [], actionRefs: [] },
        { label: '痛点', text: `${t.painPoint}。`, refs: [], evidenceRefs: [], actionRefs: [] },
        { label: '卖点', text: `${anchor}时床头置物板可放绘本。`, refs: [1], evidenceRefs: [1], actionRefs: [] },
        { label: '逼单', text: cta, refs: [], evidenceRefs: [], actionRefs: [] },
      ];
      const answer = {
        title: sceneText.slice(0, 10),
        coverTitleParts: { primary: t.primaryPointTitle, secondary: '床头好收纳' },
        note: `围绕「${t.audience.name}」的场景回答；保留模板结构。`,
        buyerQuestion: { id: prompt.buyerQuestion.id, text: prompt.buyerQuestion.text },
        ending: { type: 'cta', text: cta },
        segments,
      };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(answer) } }],
      }));
      void fact;
      return;
    }
    if (kind === 'repair') {
      state.repairCalls.push(prompt);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(prompt.currentDraft) } }],
      }));
      return;
    }
    throw new Error(`未知任务：${kind}`);
  } catch (error) {
    state.errors.push(String(error));
    if (!response.destroyed) response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: String(error) } }));
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;

// ---------------------------------------------------------------------------
// 种子：项目/批次 + 卖点库/模板 + 当前即最新的三条人群选题策划（全部仅文字依据）
// ---------------------------------------------------------------------------
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

const AUDIENCES = [
  { id: 'aud-e2e-1', name: '亲子共读家庭', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身去书桌收书怕惊动孩子',
    buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头的动作切入' },
  { id: 'aud-e2e-2', name: '小卧室家庭', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门',
    buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入' },
  { id: 'aud-e2e-3', name: '睡前阅读者', scene: '每晚读几页就睡，书压在被子下，第二天难找', painPoint: '书压在被子下，明晚想续读翻半天',
    buyerQuestion: '书压在被子下，明晚怎么才能一眼找到继续读？', angle: '讲露出封面和伸手取书，不把取走画面当放回' },
];
let seeded;
try {
  const { getDb, closeDb } = await import('../lib/db.ts');
  const db = getDb();
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  assert.equal(readiness.available, true, JSON.stringify(readiness));
  const { createLiveMixcutProject } = await import('../lib/live-mixcut/projects.ts');
  const { defaultViralTopicPlanSettings, VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE } = await import('../lib/live-mixcut/viral/topic-plan.ts');
  const { readViralTopicPlanView } = await import('../lib/live-mixcut/viral/topic-plan-store.ts');
  const project = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'T10E2E', editorName: '技术验收' });
  const batchId = project.batchId;
  db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run('XQ15A 云朵床', project.id);
  const now = new Date().toISOString();
  const libId = 'lib-e2e-t10';
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,1,'fp-e2e','{}','ready',?,?)`)
    .run(libId, project.id, JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1,
      productName: 'XQ15A 云朵床', category: '家具', subCategory: '床', brand: '测试' }] }), now);
  const facts = [
    { id: 'f1', title: '床头置物', factText: '床头置物板可放绘本', detail: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], checked: 1 },
    { id: 'f2', title: '胡桃楸木', factText: '床架采用胡桃楸木', detail: '床架采用胡桃楸木', limits: [], checked: 1 },
    { id: 'f3', title: '承重', factText: '承重 500 斤', detail: '承重 500 斤', limits: [], checked: 0 },
  ];
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  facts.forEach((fact, index) => insertPoint.run(fact.id, libId, index, fact.title, fact.factText, fact.detail,
    `详情页原文：${fact.factText}`, JSON.stringify(fact.limits), fact.checked, now));
  db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
    (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES ('tpl-lib-e2e',1,'模板.xlsx','tpl-fp-e2e','{}',?)`).run(now);
  db.prepare(`INSERT INTO live_mixcut_viral_template_entries
    (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,structureText,structureSummary,status,disabled,createdAt)
    VALUES ('tpl-e2e','tpl-lib-e2e',1,'tpl-src-e2e','J1','床','床头置物','床边收纳开场','床头放书的日常开场',
      '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。','钩子>痛点>卖点>逼单','先问再答','usable',0,?)`).run(now);
  const base = readViralTopicPlanView(db, project.id, batchId);
  const templateRow = db.prepare("SELECT * FROM live_mixcut_viral_template_entries WHERE id='tpl-e2e'").get();
  const template = {
    entryId: 'tpl-e2e', scriptCode: templateRow.scriptCode, category: templateRow.category, subCategory: templateRow.subCategory,
    name: templateRow.name, title: templateRow.title, refText: templateRow.refText, structureText: templateRow.structureText,
    structureSummary: templateRow.structureSummary, contentFingerprint: 'tpl-fp-tpl-e2e', platform: '淘宝信息流',
  };
  const factBasis = {
    factId: 'f1', title: '床头置物', factText: '床头置物板可放绘本', evidenceQuote: '详情页原文：床头置物板可放绘本',
    detail: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], applicableModels: ['仅适用云朵款'],
    libraryId: libId, libraryRevision: 1, evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_f1' }], pageIndexes: [0],
    riskLevel: 'low', evidenceGate: 'passed', source: 'detail', checked: true,
  };
  const audienceRecords = AUDIENCES.map(aud => ({
    id: aud.id, name: aud.name, source: 'ai', scene: aud.scene, painPoint: aud.painPoint, buyerQuestion: aud.buyerQuestion,
    angle: aud.angle, primaryPointId: 'f1', reasoning: '依据已勾选事实与实拍动作推测', uncertainties: [],
    supportingFactIds: ['f1'], isHypothesis: true, hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, createdAt: now, updatedAt: now,
  }));
  const plans = AUDIENCES.map((aud, index) => ({
    id: `tp_e2e_${index + 1}`, createdAt: now, updatedAt: now, source: 'ai', editedByOperator: false, locked: false,
    platform: '淘宝信息流', template, voiceMode: 'mixed',
    audience: { id: aud.id, name: aud.name, origin: 'ai', source: 'ai_auto', isHypothesis: true,
      hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, scene: aud.scene, painPoint: aud.painPoint,
      buyerQuestion: aud.buyerQuestion, angle: aud.angle, reasoning: '依据已勾选事实与实拍动作推测',
      uncertainties: [], profileUpdatedAt: now },
    scene: aud.scene, painPoint: aud.painPoint, buyerQuestion: aud.buyerQuestion, angle: aud.angle,
    primaryPointId: 'f1', auxiliaryPointIds: [], selectedFactIds: ['f1'], selectedFacts: [factBasis],
    howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
    footage: [], candidates: [], evidenceStatus: 'text_only', uncertainties: ['没有已验证的实拍演示，仅按文字依据说明'],
    boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '本稿只有文字依据，没有已验证实拍演示', note: '只按文字依据说明' },
    snapshots: {
      libraryId: base.inputs.libraryId, libraryRevision: base.inputs.libraryRevision,
      summaryFingerprint: base.inputs.summaryFingerprint, requirementsFingerprint: base.inputs.requirementsFingerprint,
      materialRevision: base.inputs.materialRevision, materialScopeFingerprint: base.inputs.materialScopeFingerprint,
      inputFingerprint: base.inputs.inputFingerprint,
    },
    generation: null,
  }));
  const settings = { ...defaultViralTopicPlanSettings(),
    platformCounts: { 淘宝信息流: 8, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 1, voiceMode: 'mixed' };
  const document = { version: 'viral-topic-plan-document/1', createdAt: now, updatedAt: now, settings,
    audiences: audienceRecords, plans, suggestionRun: null, suggestionCache: [] };
  db.prepare(`INSERT INTO live_mixcut_viral_topic_plans (projectId,batchId,revision,documentJson,createdAt,updatedAt)
    VALUES (?,?,1,?,?,?)`).run(project.id, batchId, JSON.stringify(document), now, now);
  const checkView = readViralTopicPlanView(db, project.id, batchId);
  assert.equal(checkView.plans.length, 3);
  assert(checkView.plans.every(plan => !plan.stale), JSON.stringify(checkView.plans.map(plan => plan.staleReasons)));
  seeded = { projectId: project.id, batchId };
  closeDb();
} catch (error) {
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
  throw error;
}

let server;
let browser;
let page;
let logs = '';
const pageErrors = [];
const requests = [];
async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`服务启动超时: ${logs}`);
}
async function apiJson(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}
const p = seeded.projectId;
const b = seeded.batchId;
const query = `projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}`;
const overviewUrl = `/api/live-mixcut/viral/topic-plan/write-runs?${query}`;
const writePostCount = () => requests.filter(item => item.method === 'POST'
  && item.path === '/api/live-mixcut/viral/topic-plan/write-runs').length;

async function openModelAndScripts() {
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  const select = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  if (await select.count()) await select.selectOption('fixture-provider').catch(() => {});
  const viral = page.getByRole('radio', { name: 'AI 写脚本', exact: true });
  if (await viral.count() && !(await viral.isChecked())) await viral.check();
}

try {
  await startServer();
  const providers = await apiJson('/api/providers/script?scope=model', undefined, 'GET').catch(() => null);
  void providers;
  const provider = await apiJson('/api/providers/script', {
    name: '验收选题写稿模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key-e2e', model: 'fixture-text', supportsVision: true,
  });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    try {
      requests.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postData() });
    } catch { /* ignore */ }
  });
  const taskUrl = `${origin}/live-mixcut/${p}`;
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  const panel = page.getByTestId('topic-planning-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByTestId('planning-plan-list').getByRole('listitem')).toHaveCount(3);
  await expect(panel.getByTestId('planning-write-hint')).toContainText('3 条已就绪计划');
  await expect(panel.getByTestId('planning-write-hint')).toContainText('已绑定');
  // 点击前：0 写稿 POST、0 模型首稿、无正文预生成
  assert.equal(writePostCount(), 0, '挂载/选择模型不得自动提交写稿');
  assert.equal(state.draftCalls.length, 0, '未点击不得调用写稿模型');
  assert.equal(await page.getByTestId('draft-fulltext').count(), 0, '策划阶段不显示完整新稿');

  // 1) 点击「AI 写脚本」→ 真实 POST（冻结计划/修订/模型，不预生成正文）→ 进度 → 自动打开审脚本表
  state.draftDelayMs = 250;
  await panel.getByTestId('planning-write-script').click();
  const directly = await expect(page.getByTestId('topic-write-submitting')).toBeVisible({ timeout: 5_000 }).then(() => true).catch(() => false);
  assert.equal(directly, true, '写稿进行时显示真实服务端进度提示');
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  state.draftDelayMs = 0;
  await expect(page.getByTestId('draft-review')).toBeVisible();
  await expect(page.getByTestId('draft-fulltext')).not.toBeEmpty();
  await expect(page.getByTestId('topic-write-progress-summary')).toContainText('成功 3');
  await expect(page.getByTestId('topic-write-progress-summary')).toContainText('失败 0');
  const posts = requests.filter(item => item.method === 'POST' && item.path === '/api/live-mixcut/viral/topic-plan/write-runs');
  assert.equal(posts.length, 1, '点击只提交一次写稿请求');
  const postBody = JSON.parse(posts[0].body);
  assert.equal(postBody.expectedRevision, 1);
  assert.equal(postBody.providerId, provider.id);
  assert.equal(postBody.mode, 'append');
  assert.deepEqual(postBody.planIds, ['tp_e2e_1', 'tp_e2e_2', 'tp_e2e_3']);
  assert.equal(JSON.stringify(postBody).includes('bodyText'), false, '请求不含预生成正文');
  assert.equal(state.draftCalls.length, 3, '三条计划各一次首稿（同模板拆解缓存共享）');
  const prompts = state.draftCalls.map(call => call.topicPlan);
  assert.deepEqual(new Set(prompts.map(item => item.scene)).size, 3, '三人群场景进入各自真实请求');
  assert.deepEqual(new Set(prompts.map(item => item.buyerQuestion)).size, 3, '三人群问题真正不同');
  assert.equal(prompts[0].painPoint, AUDIENCES[0].painPoint);
  assert.equal(prompts[0].angle, AUDIENCES[0].angle);
  assert.equal(prompts[0].benefit, '睡前少走一趟书桌，床边更利落');
  assert.equal(prompts[0].voiceMode, 'mixed');
  assert.equal(prompts[0].voiceModeLabel, '原声＋配音');
  assert.equal(prompts[0].copies, 1);
  assert.equal(prompts[0].audience.name, AUDIENCES[0].name);
  assert.equal(prompts[0].facts[0].factText, '床头置物板可放绘本');
  assert.equal(prompts[0].facts[0].limits[0].text, '仅适用云朵款');
  assert.equal(prompts[0].template, undefined);
  assert.equal(state.draftCalls[0].buyerQuestion.text, AUDIENCES[0].buyerQuestion);
  assert.equal(state.draftCalls[0].evidenceRefs[0].factText, '床头置物板可放绘本');
  const allPrompts = JSON.stringify(state.draftCalls.map(call => call.raw));
  assert.equal(allPrompts.includes('胡桃楸木'), false, '未选中的已勾选事实不进入本条真实请求');
  assert.equal(allPrompts.includes('承重 500 斤'), false, '未勾选事实不进入真实请求');

  // 2) 审脚本表只审文字：按序号+首句、连续全文/独立标题、只读选题依据可展开、无视频/时间轴/缩略图
  assert.equal(await page.getByTestId('draft-review').locator('video').count(), 0, '审稿表不塞视频/时间轴');
  assert.equal(await page.getByTestId('draft-review').locator('img').count(), 0, '审稿表不塞缩略图/素材编号图');
  assert.equal((await page.getByTestId('draft-review').innerText()).includes('逐句配镜'), false);
  await expect(page.getByTestId('draft-first-sentence-tp_e2e_1').or(page.locator('[data-testid^="draft-first-sentence-"]').first())).toBeVisible();
  const basis = page.getByTestId('draft-topic-basis');
  await expect(basis).toBeVisible();
  await basis.locator('summary').click();
  await expect(basis).toContainText('亲子共读家庭');
  await expect(basis).toContainText(AUDIENCES[0].scene);
  await expect(basis).toContainText(AUDIENCES[0].painPoint);
  await expect(basis).toContainText(AUDIENCES[0].buyerQuestion);
  await expect(basis).toContainText(AUDIENCES[0].angle);
  await expect(basis).toContainText('床头置物板可放绘本');
  await expect(basis).toContainText('详情页原文');
  await expect(basis).toContainText('仅适用云朵款');
  await expect(basis).toContainText('详情页图');
  await expect(basis).toContainText('无已验证候选');
  await expect(basis).toContainText('原声＋配音');
  await expect(basis).toContainText('床边收纳开场');
  await expect(basis).toContainText('每稿 1 份');
  await expect(basis).toContainText('不代表真实消费者调研');

  // 3) 手改标题+全文（含手动空行）；空正文/编辑中阻止保存与进入生成设置；保存后刷新保留
  const manualText = '孩子刚睡着，手里还攥着绘本。\n\n床头置物板可放绘本，\n放回床头就近收好。\n点下方链接看看。';
  await page.getByTestId('draft-edit').click();
  await page.getByTestId('draft-title-input').fill('手改标题E2E');
  await page.getByTestId('draft-text-input').fill(manualText);
  await expect(page.getByTestId('draft-to-settings')).toBeDisabled();
  await page.getByTestId('draft-text-input').fill('   ');
  await expect(page.getByTestId('draft-empty-error')).toBeVisible();
  await expect(page.getByTestId('draft-save')).toBeDisabled();
  await page.getByTestId('draft-text-input').fill(manualText);
  await page.getByTestId('draft-save').click();
  await expect(page.getByTestId('draft-review-message')).toContainText('已保存');
  await expect(page.getByTestId('draft-title')).toHaveText('手改标题E2E');
  await expect(page.getByTestId('draft-fulltext')).toHaveText(manualText);
  await page.reload({ waitUntil: 'networkidle' });
  await openModelAndScripts();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('draft-fulltext')).toHaveText(manualText);
  await expect(page.getByTestId('draft-title')).toHaveText('手改标题E2E');
  // 记录第 2 条原文，稍后验证单条重写/撤销不影响其他稿件
  await page.getByRole('button', { name: /第 2 条/ }).click();
  const otherBefore = await page.getByTestId('draft-fulltext').textContent();
  await page.getByRole('button', { name: /第 1 条/ }).click();

  // 4) 单条重写（只改这一条）→ 刷新后仍可撤销 → 撤销恢复手改文本/标题/换行
  const draftsBeforeRewrite = state.draftCalls.length;
  await page.getByTestId('draft-rewrite').click();
  await expect(page.getByTestId('draft-review-message')).toContainText('已重写', { timeout: 20_000 });
  await expect(page.getByTestId('draft-title')).not.toHaveText('手改标题E2E');
  await expect(page.getByTestId('draft-undo-rewrite')).toBeVisible();
  assert.equal(state.draftCalls.length, draftsBeforeRewrite + 1, '单条重写只调用一次模型');
  await page.reload({ waitUntil: 'networkidle' });
  await openModelAndScripts();
  await page.getByTestId('script-tab-review').click();
  await page.getByRole('button', { name: /第 1 条/ }).click();
  await expect(page.getByTestId('draft-undo-rewrite')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('draft-undo-rewrite').click();
  await expect(page.getByTestId('draft-review-message')).toContainText('已撤销本次重写');
  await expect(page.getByTestId('draft-title')).toHaveText('手改标题E2E');
  await expect(page.getByTestId('draft-fulltext')).toHaveText(manualText);
  await expect(page.getByTestId('draft-undo-rewrite')).toHaveCount(0);
  await page.getByRole('button', { name: /第 2 条/ }).click();
  assert.equal(await page.getByTestId('draft-fulltext').textContent(), otherBefore, '其他稿件不受单条重写/撤销影响');

  // 5) 返回准备脚本保留手改与计划；已有稿再写前必须明确覆盖范围
  await page.getByRole('button', { name: '返回准备脚本', exact: true }).click();
  await expect(page.getByTestId('topic-planning-panel')).toBeVisible();
  await expect(page.getByTestId('topic-write-progress-panel')).toBeVisible();
  await expect(page.getByTestId('topic-progress-row-1')).toContainText('人工修改');
  await page.getByTestId('script-tab-review').click();
  await page.getByRole('button', { name: /第 1 条/ }).click();
  await expect(page.getByTestId('draft-title')).toHaveText('手改标题E2E');
  await expect(page.getByTestId('draft-fulltext')).toHaveText(manualText);
  await page.getByRole('button', { name: '返回准备脚本', exact: true }).click();
  const writePostsBeforeConfirm = writePostCount();
  state.failFor = 'aud-e2e-2';
  await page.getByTestId('planning-write-script').click();
  const dialog = page.getByTestId('topic-write-confirm');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('topic-write-confirm-existing')).toContainText('已人工修改');
  await expect(page.getByTestId('topic-write-confirm-existing')).toContainText('手改标题E2E');
  assert.equal(writePostCount(), writePostsBeforeConfirm, '确认前不得提交/覆盖/计费');
  // 取消范围确认：不删手改稿、不发 POST、不调模型；再次点击才重新进入确认。
  const draftsBeforeCancel = state.draftCalls.length;
  await page.getByTestId('topic-write-confirm-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('planning-write-notice')).toContainText('已取消本次写稿');
  assert.equal(writePostCount(), writePostsBeforeConfirm, '取消确认不得提交/覆盖/计费');
  assert.equal(state.draftCalls.length, draftsBeforeCancel, '取消确认不得调用模型');
  const afterCancelOverview = await apiJson(overviewUrl);
  assert.equal(afterCancelOverview.plans.find(plan => plan.copyIndex === 1)?.bodyText, manualText, '取消确认不得删除手改稿');
  await page.getByTestId('planning-write-script').click();
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('topic-write-confirm-existing')).toContainText('已人工修改');
  assert.equal(writePostCount(), writePostsBeforeConfirm, '确认前不得提交/覆盖/计费');
  await page.getByTestId('topic-write-mode-replace').check();
  await expect(page.getByTestId('topic-write-confirm-ok')).toBeDisabled();
  await expect(page.getByTestId('topic-write-manual-hint')).toBeVisible();
  await page.getByTestId('topic-write-confirm-manual').check();
  await expect(page.getByTestId('topic-write-confirm-ok')).toBeEnabled();
  await page.getByTestId('topic-write-confirm-ok').click();
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  const replacePost = requests.filter(item => item.method === 'POST' && item.path === '/api/live-mixcut/viral/topic-plan/write-runs').at(-1);
  const replaceBody = JSON.parse(replacePost.body);
  assert.equal(replaceBody.mode, 'replace');
  assert.equal(replaceBody.confirmOverwrite, true);
  assert.equal(replaceBody.confirmManualOverwrite, true);

  // 6) 部分成功可先审成功稿，失败项可单独重试；刷新恢复不重发/不重复计费
  await expect(page.getByTestId('draft-retry-failed')).toContainText('重试失败项（1）', { timeout: 20_000 });
  await expect(page.getByTestId('topic-review-progress-5')).toContainText('写作失败');
  await expect(page.getByTestId('topic-write-progress-summary')).toContainText('失败 1');
  const failedOverview = await apiJson(overviewUrl);
  assert.equal(failedOverview.counts.plansFailed, 1);
  assert(failedOverview.counts.plansReady >= 3, '成功稿保留可先审');
  state.failFor = null;
  const draftCallsBeforeRetry = state.draftCalls.length;
  await page.getByTestId('draft-retry-failed').click();
  await expect.poll(async () => (await apiJson(overviewUrl)).counts.plansFailed, { timeout: 30_000 }).toBe(0);
  await expect(page.getByTestId('draft-retry-failed')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('topic-review-progress-5')).toContainText('已写好', { timeout: 20_000 });
  assert.equal(state.draftCalls.length, draftCallsBeforeRetry + 1, '只重试失败的那一条计划');
  const draftCallsAfterRetry = state.draftCalls.length;
  const writePostsAfterRetry = writePostCount();
  await page.reload({ waitUntil: 'networkidle' });
  await openModelAndScripts();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('draft-review')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('draft-fulltext')).not.toBeEmpty();
  await expect(page.getByTestId('topic-write-progress-summary')).toContainText('失败 0');
  assert.equal(state.draftCalls.length, draftCallsAfterRetry, '刷新恢复不重新调用模型');
  assert.equal(writePostCount(), writePostsAfterRetry, '刷新恢复不重新发起写稿');
  await page.screenshot({ path: path.join(evidence, '01-review-after-retry.png'), fullPage: true });

  // 7) 去生成设置：已保存/勾选的最终修订可交接（空/未保存冲突已在前述禁用）
  await page.getByTestId('draft-to-settings').click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选', { timeout: 20_000 });

  // 工单 11：写稿后改声音方式 = 策划与生成设置共用批次当前值；已审正文不改并说明影响范围。
  const planBefore = await apiJson(`/api/live-mixcut/viral/topic-plan?${query}`);
  const changedVoice = await apiJson(`/api/live-mixcut/viral/topic-plan/settings?${query}`, {
    expectedRevision: planBefore.revision, patch: { voiceMode: 'narration' },
  }, 'PATCH');
  assert.equal(changedVoice.view.settings.voiceMode, 'narration');
  assert.match(changedVoice.impact.notes.join('；'), /声音方式已改为「统一配音」/);
  assert.match(changedVoice.impact.notes.join('；'), /已审正文保留不改/);
  assert.match(changedVoice.impact.notes.join('；'), /重新配镜、配音、排时间并重新审核/);
  const sharedSettings = await apiJson(`/api/live-mixcut/batches/${b}/formula/settings?projectId=${encodeURIComponent(p)}`);
  assert.equal(sharedSettings.batchVoiceMode, 'narration', '生成设置默认读共用批次当前声音方式');
  const draftAfterVoice = await apiJson(`/api/live-mixcut/viral/write-runs?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}&drafts=1`);
  assert(draftAfterVoice.scripts.every(row => row.status !== 'ready' || row.bodyText.trim().length > 0), '改声音方式不删改已审正文');
  await page.reload({ waitUntil: 'networkidle' });
  await openModelAndScripts();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('draft-review')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('draft-to-settings').click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选', { timeout: 20_000 });
  await expect(page.getByRole('radio', { name: '统一配音', exact: true })).toBeChecked({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: '保存生成设置', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: '原声优先，其余配音', exact: true }).check();
  await expect(page.getByTestId('voice-mode-impact')).toContainText('声音方式已改为「原声＋配音」');
  await expect(page.getByTestId('voice-mode-impact')).toContainText('已审正文保留不改');

  assert.deepEqual(pageErrors, [], '页面无未处理异常');
  assert.deepEqual(state.errors, [], '假模型夹具无契约失败');
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId: p, batchId: b, writePosts: requests.filter(item => item.method === 'POST'
      && item.path === '/api/live-mixcut/viral/topic-plan/write-runs').map(item => JSON.parse(item.body)),
    draftCalls: state.draftCalls.map(call => ({ scene: call.topicPlan?.scene, painPoint: call.topicPlan?.painPoint,
      buyerQuestion: call.topicPlan?.buyerQuestion, audience: call.topicPlan?.audience?.name,
      facts: call.topicPlan?.facts?.map(fact => fact.factId), limits: call.topicPlan?.facts?.[0]?.limits,
      voiceMode: call.topicPlan?.voiceMode, copies: call.topicPlan?.copies })),
    draftCallCount: state.draftCalls.length, repairCallCount: state.repairCalls.length,
    pageErrors, fixtureErrors: state.errors,
  }, null, 2));
  console.log('PASS 10 topic writing/review UI: AI write click only, real payload freeze, progress, auto review, basis read-only, title/text edit + empty guard, rewrite + persisted undo, return keeps manual edits, overwrite scope confirm + manual protect, partial failure retry failed only, reload recovery no resend, handoff to generation settings');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopTestServer(server, origin).catch(() => {});
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
