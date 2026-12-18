// 工单 08：选题计划 HTTP 入口契约测试（viral-topic-plan/1）。
// 隔离临时数据根 + 真实 SQLite/getDb + 假文本供应商（stub fetch）；不调用真实收费模型、不碰生产库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

register('./typescript-extension-loader.mjs', import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-topic-plan-api-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
fs.writeFileSync(path.join(root, 'config.yaml'), 'model_list: []\n');

const { NextRequest } = await import('next/server.js');
const { getDb, closeDb } = await import('../lib/db.ts');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');

const db = getDb();
const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
assert.equal(readiness.available, true, JSON.stringify(readiness));

const planRoute = await import('../app/api/live-mixcut/viral/topic-plan/route.ts');
const suggestionsRoute = await import('../app/api/live-mixcut/viral/topic-plan/suggestions/route.ts');
const settingsRoute = await import('../app/api/live-mixcut/viral/topic-plan/settings/route.ts');
const audienceModeRoute = await import('../app/api/live-mixcut/viral/topic-plan/audience-mode/route.ts');
const audiencesRoute = await import('../app/api/live-mixcut/viral/topic-plan/audiences/route.ts');
const audienceItemRoute = await import('../app/api/live-mixcut/viral/topic-plan/audiences/[audienceId]/route.ts');
const plansRoute = await import('../app/api/live-mixcut/viral/topic-plan/plans/route.ts');
const planItemRoute = await import('../app/api/live-mixcut/viral/topic-plan/plans/[planId]/route.ts');
const bulkRoute = await import('../app/api/live-mixcut/viral/topic-plan/bulk/route.ts');
const writeSnapshotRoute = await import('../app/api/live-mixcut/viral/topic-plan/write-snapshots/[planId]/route.ts');
const { createBatchProduction, createBatchProductionVersion } = await import('../lib/live-mixcut/versions.ts');

// ---------------------------------------------------------------------------
// 夹具：任务、可复用卖点库版本、模板库（不硬编码任何产品/人群到生产代码）
// ---------------------------------------------------------------------------
seedLiveMixcutProjects({ db }, ['p']);
db.prepare("UPDATE live_mixcut_projects SET productName=? WHERE id='p'").run('XQ15A 云朵床');
const libraryId = 'lib-api-1';
const libraryRevision = 1;
const nowIso = new Date().toISOString();
const facts = [
  { id: 'f1', title: '床头置物', factText: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], checked: true },
  { id: 'f2', title: '胡桃楸木', factText: '床头框架采用胡桃楸木', limits: [], checked: true },
  { id: 'f3', title: '未勾选承重', factText: '承重 500 斤', limits: [], checked: false },
  { id: 'f4', title: '云栖加宽', factText: '云栖款床头加宽 20 厘米', limits: [{ kind: 'model', text: '仅适用云栖款' }], checked: true },
];
const report = {
  sourceFingerprint: 'fixture-detail',
  pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 2000, tileCount: 1,
    productName: 'XQ15A 云朵床', category: '家具', subCategory: '床', brand: '测试' }],
  pointMeta: Object.fromEntries(facts.map((fact, index) => [fact.id, {
    pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: `tile_${index + 1}` }],
    riskLevel: 'low', evidenceGate: 'passed',
  }])),
  summary: {
    version: 'viral-selling-point-summary/1',
    productSummary: '这款床把床头置物、软包与木质框架做在一起。',
    generatedAt: nowIso,
    model: { id: 'summary-model', name: '归纳模型', model: 'summary/1' },
    themes: [
      { id: 'th-bed', ordinal: 0, title: '床头能置物', detail: '手从床头置物处放入或取走小物', kind: 'core',
        factIds: ['f1'], visibleRequirements: [{ id: 'req-put', text: '手从床头置物处放入绘本', factIds: ['f1'] }] },
      { id: 'th-wood', ordinal: 1, title: '床头木作', detail: '画面能看到床头木纹和框架', kind: 'core',
        factIds: ['f2'], visibleRequirements: [{ id: 'req-wood', text: '画面能看到床头木纹和框架', factIds: ['f2'] }] },
      { id: 'th-wide', ordinal: 2, title: '云栖加宽', detail: '云栖款适用', kind: 'core',
        factIds: ['f4'], visibleRequirements: [{ id: 'req-wide', text: '画面能看到加宽床头', factIds: ['f4'] }] },
    ],
  },
};
db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
  (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
  VALUES (?,?,?,?,?,?,?,?)`).run(libraryId, 'p', libraryRevision, 'fixture-detail',
  JSON.stringify({ id: 'sp-model', name: '卖点模型', model: 'sp/1' }), 'ready', JSON.stringify(report), nowIso);
const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
  (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
  VALUES (?,?,?,?,?,?,?,?,?,?)`);
facts.forEach((fact, ordinal) => {
  insertPoint.run(fact.id, libraryId, ordinal, fact.title, fact.factText, fact.factText,
    `详情页原文：${fact.factText}`, JSON.stringify(fact.limits), fact.checked ? 1 : 0, nowIso);
});

db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
  (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES (?,?,?,?,?,?)`)
  .run('tpl-lib-1', 1, '模板夹具.xlsx', 'tpl-fixture-source', '{}', nowIso);
const insertTemplate = db.prepare(`INSERT INTO live_mixcut_viral_template_entries
  (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,
   structureText,structureSummary,status,disabled,createdAt)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`);
insertTemplate.run('tpl-a', 'tpl-lib-1', 1, 'tpl-src-1', 'J1', '床', '床头置物', '床边收纳开场', '床头放书的日常开场',
  '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。', '钩子>痛点>卖点>逼单', '先问再答', 'usable', nowIso);
insertTemplate.run('tpl-b', 'tpl-lib-1', 2, 'tpl-src-2', 'J2', '床', '卧室空间', '小卧室也能放', '床边空间怎么省',
  '先说床边挤。\n再讲床头收纳。\n结尾：看看详情。', '痛点>卖点>逼单', '痛点先行', 'usable', nowIso);
insertTemplate.run('tpl-dj', 'tpl-lib-1', 3, 'tpl-src-3', 'DJ1', '床', '抖音开场', '抖音床头收纳', '床头收纳一镜到底',
  '开头一句抓人。\n中间演示。\n结尾行动。', '钩子>卖点>逼单', '快节奏', 'usable', nowIso);
insertTemplate.run('tpl-off', 'tpl-lib-1', 4, 'tpl-src-4', 'J3', '床', '停用模板', '已停用模板', '停用',
  '停用', '', '', 'usable', nowIso);
db.prepare("UPDATE live_mixcut_viral_template_entries SET disabled=1 WHERE id='tpl-off'").run();

// 假外部文本供应商：仅允许测试用假响应；实际调用仍走 resolveTextJsonModel + fetch。
db.prepare(`UPDATE script_providers
  SET baseUrl=?, apiKey=?, model=?, enabled=1, supportsVision=1, executionScope='external' WHERE id='qwen'`)
  .run('https://fixture.invalid/v1', 'fixture-key', 'fixture-model');

const base = 'http://localhost/api/live-mixcut/viral/topic-plan';
function req(url: string, method: string, body?: unknown): InstanceType<typeof NextRequest> {
  const init: { method: string; headers: Record<string, string>; body?: string } = {
    method, headers: { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return new NextRequest(url, init);
}
function viewUrl(batchId: string): string {
  return `${base}?projectId=p&batchId=${batchId}`;
}
function batchUrl(suffix: string, batchId: string): string {
  return `${base}/${suffix}?projectId=p&batchId=${batchId}`;
}

// ---------------------------------------------------------------------------
// 假文本模型响应（仅测试样例，不进生产）
// ---------------------------------------------------------------------------
const okAudience = (key: string, name: string, scene: string, painPoint: string, buyerQuestion: string, angle: string) => ({
  key, name, scene, painPoint, buyerQuestion, angle,
  reasoning: `依据已勾选的床头置物事实与当前可用画面推测「${name}」的日常场景`,
});
const basePlan = (over: Record<string, unknown>) => ({
  platform: '淘宝信息流', primaryPointId: 'f1', auxiliaryPointIds: [], selectedFactIds: ['f1'],
  howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
  angle: '从睡前收书这一件小事切入', candidateMaterialCodes: [], uncertainties: [], ...over,
});
const threeAudienceReply = {
  audiences: [
    okAudience('a1', '亲子共读家庭', '孩子刚睡着，家长还拿着绘本，起身收书怕惊动孩子', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入，不承诺不会吵醒'),
    okAudience('a2', '小卧室家庭', '衣柜靠床边，额外摆床头柜会挡柜门', '床边放不下床头柜，书没处放', '床边放不下柜子，睡前看的书放哪儿？', '讲清床头已有收纳位置，不声称所有户型都适用'),
    okAudience('a3', '睡前阅读者', '每晚读几页就睡，书压在被子下，第二天难找', '书压在被子下，明晚想续读翻半天', '书压在被子下，明晚怎么才能一眼找到继续找读？', '讲露出封面和伸手取书，不把取走画面当放回'),
  ],
  plans: [
    basePlan({ audienceKey: 'a1', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身去书桌收书怕惊动孩子', buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头的动作切入' }),
    basePlan({ audienceKey: 'a2', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门', buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入' }),
  ],
};
const singleReply = {
  audiences: [threeAudienceReply.audiences[0]!],
  plans: [threeAudienceReply.plans[0]!],
};

// ---------------------------------------------------------------------------
// requireResult 的 HTTP JSON 小助手
// ---------------------------------------------------------------------------
interface GapShape { code: string; severity: string; message: string; recoverable: boolean }
interface AudienceShape {
  id: string; name: string; source: string; scene: string | null; painPoint: string | null;
  buyerQuestion: string | null; angle: string | null; primaryPointId: string | null;
  supportingFactIds: string[]; isHypothesis: boolean; hypothesisNote: string; updatedAt: string;
}
interface FactBasisShape {
  factId: string; title: string; factText: string; evidenceQuote: string; detail: string;
  limits: Array<{ kind: string; text: string }>; libraryId: string | null; libraryRevision: number;
  evidenceRefs: Array<{ pageIndex: number; tileRef?: string }>;
}
interface PlanShape {
  id: string; source: string; locked: boolean; editedByOperator: boolean; platform: string; voiceMode: string;
  template: { entryId: string; name: string };
  audience: { id: string; name: string; origin: string; source: string; isHypothesis: boolean; hypothesisNote: string };
  scene: string; painPoint: string; buyerQuestion: string; angle: string;
  primaryPointId: string; auxiliaryPointIds: string[]; selectedFactIds: string[]; selectedFacts: FactBasisShape[];
  howProductSolves: string; benefit: string; candidates: Array<{ materialCode: string; evidenceFrames: number[] }>;
  evidenceStatus: string; uncertainties: string[]; boundary: { canClaimDemo: boolean; needsShoot: boolean; textOnlyNote: string | null };
  stale: boolean; staleReasons: string[]; updatedAt: string;
}
interface RunShape {
  id: string; state: string; effectiveState?: string; promptVersion: string;
  progress: { requestedTotal: number; requestedByPlatform: Record<string, number>; generatedByPlatform: Record<string, number>; accepted: number; rejected: number };
  counts: { requested: number; acceptedNew: number; rejected: number; reusedExisting: number };
  partial: boolean; issues: Array<{ code: string; message: string }>; message: string | null;
}
interface ViewShape {
  version: string; revision: number; editable: boolean; readOnlyReason: string | null;
  settings: { audienceMode: string; assignedAudienceIds: string[]; copies: number; voiceMode: string;
    platformCounts: Record<string, number>; durations: Record<string, number>; templateEntryIdsByPlatform: Record<string, string[]> };
  audienceMode: string; assignedAudienceIds: string[];
  inputs: { libraryId: string | null; libraryRevision: number; checkedFactIds: string[]; excludedFacts: Array<{ factId: string; reason: string }> };
  audiences: { ai: AudienceShape[]; custom: AudienceShape[]; all: AudienceShape[]; assigned: AudienceShape[] };
  plans: PlanShape[]; counts: { planned: number; requested: number; copies: number; estimatedOutputs: number; plannedOutputs: number; shortfall: number };
  gaps: GapShape[]; readiness: { canGenerate: boolean; blockingReasons: string[] };
  suggestionRun: RunShape | null; suggestionStale: boolean; suggestionStaleReasons: string[];
  templatesByPlatform: Record<string, Array<{ entryId: string }>>; models?: Array<{ id: string; name: string; model: string }>;
}
interface ImpactShape { changed: string[]; affectedPlanIds: string[]; stalePlanIds: string[]; notes: string[] }
interface MutationBody { view: ViewShape; impact: ImpactShape }

async function readJson<T>(response: Response): Promise<T> {
  return await response.json() as T;
}
async function getView(batchId: string): Promise<ViewShape> {
  const response = await planRoute.GET(req(viewUrl(batchId), 'GET'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return readJson<ViewShape>(response);
}

const originalFetch = globalThis.fetch;
let fetchMode: 'good' | 'fail' | 'hang' = 'good';
let fetchCalls = 0;
const prompts: string[] = [];
const hang: { started: (() => void) | null; release: (() => void) | null; signal: AbortSignal | null | undefined } = {
  started: null, release: null, signal: undefined,
};
function takeHangRelease(): (() => void) | null {
  return hang.release;
}
let activeReply: unknown = threeAudienceReply;
globalThis.fetch = async (_input, init) => {
  fetchCalls += 1;
  const rawBody = String(init?.body ?? '{}');
  let promptText = rawBody;
  try {
    const parsed = JSON.parse(rawBody) as { messages?: Array<{ content?: unknown }> };
    const content = parsed.messages?.[1]?.content;
    promptText = typeof content === 'string' ? content : JSON.stringify(content ?? null);
    prompts.push(promptText);
  } catch { prompts.push(rawBody); }
  if (fetchMode === 'fail') {
    return new Response(JSON.stringify({ error: { message: 'fixture upstream auth rejected' } }),
      { status: 401, headers: { 'content-type': 'application/json' } });
  }
  if (fetchMode === 'hang') {
    hang.signal = init?.signal ?? null;
    hang.started?.();
    return await new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(new Error('fixture request aborted'));
      if (hang.signal?.aborted) { onAbort(); return; }
      hang.signal?.addEventListener('abort', onAbort, { once: true });
      hang.release = () => resolve(Response.json({ choices: [{ message: { content: JSON.stringify(activeReply) } }] }));
    });
  }
  return Response.json({ choices: [{ message: { content: JSON.stringify(activeReply) } }] });
};

try {
  const mainBatch = createBatchProduction(db, 'p', 'API 主批次', undefined, { planningMode: 'formula' });
  const tableExists = (): boolean => Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get());

  // =========================================================================
  // 1. 既有 v1 库缺新表：统一门禁先由集中 schema 兼容层补建；GET 不写任何计划行；权限与 503 映射
  // =========================================================================
  db.exec('DROP TABLE IF EXISTS live_mixcut_viral_topic_plans');
  assert.equal(tableExists(), false);
  const initial = await getView(mainBatch);
  assert.equal(initial.version, 'viral-topic-plan/1');
  assert.equal(initial.revision, 0);
  assert.equal(initial.editable, true);
  assert.equal(initial.settings.audienceMode, 'auto');
  assert.equal(initial.inputs.libraryId, libraryId);
  assert.equal(initial.inputs.libraryRevision, libraryRevision);
  assert.deepEqual([...initial.inputs.checkedFactIds].sort(), ['f1', 'f2']);
  assert.deepEqual(initial.inputs.excludedFacts.map(fact => fact.factId), ['f4']);
  assert.ok(initial.gaps.some(gap => gap.code === 'facts_excluded_by_model'));
  assert.ok(initial.models?.some(model => model.id === 'qwen'));
  assert.ok(initial.templatesByPlatform['淘宝信息流']?.some(entry => entry.entryId === 'tpl-a'));
  assert.equal(initial.templatesByPlatform['淘宝信息流']?.some(entry => entry.entryId === 'tpl-dj'), false);
  assert.equal(tableExists(), true, '统一门禁的集中 v1 兼容补建在首写前已建表（与 fresh v1 结构一致）');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM live_mixcut_viral_topic_plans').get() as { n: number }).n, 0,
    '补建只建表，不写任何计划行/修订');

  // 缺参数 / 未知批次
  const missingParams = await planRoute.GET(new NextRequest(base));
  assert.equal(missingParams.status, 400);
  assert.equal(await readJson<{ code: string }>(missingParams).then(body => body.code), 'invalid_input');
  const missingBatch = await planRoute.GET(req(`${base}?projectId=p&batchId=b-missing`, 'GET'));
  assert.equal(missingBatch.status, 404);

  // =========================================================================
  // 2. 设置（条数≠份数）PATCH 创建/更新、输入校验与多窗口冲突
  // =========================================================================
  const settingsUrl = batchUrl('settings', mainBatch);
  const saved = await settingsRoute.PATCH(req(settingsUrl, 'PATCH', {
    expectedRevision: 0,
    patch: {
      platformCounts: { 淘宝信息流: 2, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 2, voiceMode: 'narration',
      templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-a', 'tpl-b'] },
    },
  }));
  assert.equal(saved.status, 200);
  const savedBody = await readJson<MutationBody>(saved);
  assert.equal(savedBody.view.revision, 1);
  assert.equal(tableExists(), true, '写库时表已由集中兼容层建好（store 不再执行 DDL）');
  assert.equal(savedBody.view.settings.copies, 2);
  assert.equal(savedBody.view.settings.voiceMode, 'narration');
  assert.deepEqual(savedBody.view.settings.platformCounts, { 淘宝信息流: 2, 抖音: 0, 小红书: 0, 详情页: 0 });
  assert.equal(savedBody.view.counts.requested, 2);
  assert.equal(savedBody.view.counts.estimatedOutputs, 4, '预计产出 = 计划条数 × 每稿份数');
  assert.ok(savedBody.impact.changed.includes('copies'));

  const staleSettings = await settingsRoute.PATCH(req(settingsUrl, 'PATCH', {
    expectedRevision: 0, patch: { copies: 3 },
  }));
  assert.equal(staleSettings.status, 409);
  const staleSettingsBody = await readJson<{ code: string; message: string }>(staleSettings);
  assert.equal(staleSettingsBody.code, 'conflict');
  assert.match(staleSettingsBody.message, /当前修订 1/);
  assert.equal((await getView(mainBatch)).settings.copies, 2, '旧修订不得覆盖当前设置');

  for (const [label, body, pattern] of [
    ['未知字段', { expectedRevision: 1, patch: { copies: 2, unknownKey: 1 } }, /不支持的字段/],
    ['非法份数', { expectedRevision: 1, patch: { copies: 0 } }, /份/],
    ['未知平台', { expectedRevision: 1, patch: { platformCounts: { 微博: 1 } } }, /平台/],
    ['模板不适用平台', { expectedRevision: 1, patch: { templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-dj'] } } }, /只适用于/],
    ['停用模板', { expectedRevision: 1, patch: { templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-off'] } } }, /不在当前可用/],
  ] as Array<[string, Record<string, unknown>, RegExp]>) {
    const response = await settingsRoute.PATCH(req(settingsUrl, 'PATCH', body));
    assert.equal(response.status, 400, label);
    const error = await readJson<{ code: string; message: string }>(response);
    assert.equal(error.code, 'invalid_input', label);
    assert.match(error.message, pattern, label);
  }

  // =========================================================================
  // 3. 人群模式：自动无需预填；指定空集合保留且有阻塞原因，不偷偷改回自动
  // =========================================================================
  const assignedUrl = batchUrl('audience-mode', mainBatch);
  const emptyAssigned = await audienceModeRoute.PATCH(req(assignedUrl, 'PATCH', {
    expectedRevision: 1, mode: 'assigned', audienceIds: [],
  }));
  assert.equal(emptyAssigned.status, 200);
  const emptyAssignedBody = await readJson<MutationBody>(emptyAssigned);
  assert.equal(emptyAssignedBody.view.audienceMode, 'assigned');
  assert.deepEqual(emptyAssignedBody.view.assignedAudienceIds, []);
  assert.ok(emptyAssignedBody.view.gaps.some(gap => gap.code === 'empty_assigned_audiences' && gap.severity === 'blocking'));
  assert.equal(emptyAssignedBody.view.readiness.canGenerate, false);
  const blockedGenerate = await suggestionsRoute.POST(req(batchUrl('suggestions', mainBatch), 'POST', {
    expectedRevision: emptyAssignedBody.view.revision, providerId: 'qwen',
  }));
  assert.equal(blockedGenerate.status, 409);
  assert.equal((await readJson<{ code: string; message: string }>(blockedGenerate)).code, 'conflict');
  assert.equal(fetchCalls, 0, '空指定人群阻塞生成，不调用模型');
  const autoAgain = await audienceModeRoute.PATCH(req(assignedUrl, 'PATCH', {
    expectedRevision: emptyAssignedBody.view.revision, mode: 'auto',
  }));
  assert.equal(autoAgain.status, 200);
  const autoBody = await readJson<MutationBody>(autoAgain);
  assert.equal(autoBody.view.audienceMode, 'auto');
  assert.equal(autoBody.view.readiness.canGenerate, true);
  const badMode = await audienceModeRoute.PATCH(req(assignedUrl, 'PATCH', {
    expectedRevision: autoBody.view.revision, mode: 'custom',
  }));
  assert.equal(badMode.status, 400);

  // =========================================================================
  // 4. 自定义人群 CRUD：纯文本、空白/重名/泛问句/不适用主卖点校验、影响范围
  // =========================================================================
  let revision = autoBody.view.revision;
  const createAudience = async (body: Record<string, unknown>) => audiencesRoute.POST(req(batchUrl('audiences', mainBatch), 'POST', {
    expectedRevision: revision, ...body,
  }));
  const customScene = '衣柜靠床边，额外摆一个床头柜会挡柜门';
  const customPain = '床边放不下床头柜，睡前看的书没处放';
  const customQuestion = '床边放不下柜子，睡前看的书该放哪儿？';
  const customAngle = '从柜门开合受限、讲清床头已有收纳位置切入';
  const createdAud = await createAudience({
    name: '衣柜门受限家庭', scene: customScene, painPoint: customPain,
    buyerQuestion: customQuestion, angle: customAngle, primaryPointId: 'f1',
  });
  assert.equal(createdAud.status, 200);
  const createdAudBody = await readJson<MutationBody & { audience: AudienceShape }>(createdAud);
  const customAudienceId = createdAudBody.audience.id;
  assert.equal(createdAudBody.audience.source, 'custom');
  assert.equal(createdAudBody.audience.isHypothesis, true);
  assert.match(createdAudBody.audience.hypothesisNote, /不是真实消费者调研/);
  assert.deepEqual(createdAudBody.audience.supportingFactIds, ['f1']);
  assert.equal(createdAudBody.audience.primaryPointId, 'f1');
  assert.deepEqual(createdAudBody.impact.affectedPlanIds, []);
  assert.match(createdAudBody.impact.notes[0]!, /不会改写已有选题/);
  revision = createdAudBody.view.revision;

  for (const [label, body, pattern] of [
    ['空名称', { name: '   ' }, /名称不能为空/],
    ['重名', { name: '衣柜门受限家庭' }, /同名/],
    ['泛问句', { name: '新人群甲', buyerQuestion: '这款的床头置物到底怎么样？' }, /具体生活决策/],
    ['未勾选主卖点', { name: '新人群乙', primaryPointId: 'f3' }, /主卖点/],
    ['不适用款式主卖点', { name: '新人群丙', primaryPointId: 'f4' }, /主卖点/],
    ['非文本名称', { name: 123 }, /文本/],
  ] as Array<[string, Record<string, unknown>, RegExp]>) {
    const response = await createAudience(body);
    assert.equal(response.status, 400, label);
    const error = await readJson<{ code: string; message: string }>(response);
    assert.equal(error.code, 'invalid_input', label);
    assert.match(error.message, pattern, label);
  }

  const audUrl = batchUrl(`audiences/${customAudienceId}`, mainBatch);
  const patchedAud = await audienceItemRoute.PATCH(req(audUrl, 'PATCH', {
    expectedRevision: revision, patch: { angle: '从衣柜门被挡、讲床头已有收纳位置切入', painPoint: customPain },
  }), { params: Promise.resolve({ audienceId: customAudienceId }) });
  assert.equal(patchedAud.status, 200);
  const patchedAudBody = await readJson<MutationBody & { audience: AudienceShape }>(patchedAud);
  assert.equal(patchedAudBody.audience.angle, '从衣柜门被挡、讲床头已有收纳位置切入');
  assert.equal(patchedAudBody.audience.name, '衣柜门受限家庭');
  revision = patchedAudBody.view.revision;
  const staleAudPatch = await audienceItemRoute.PATCH(req(audUrl, 'PATCH', {
    expectedRevision: revision - 1, patch: { angle: '旧窗口写入' },
  }), { params: Promise.resolve({ audienceId: customAudienceId }) });
  assert.equal(staleAudPatch.status, 409);
  assert.equal((await readJson<{ code: string }>(staleAudPatch)).code, 'conflict');
  assert.equal((await getView(mainBatch)).audiences.custom.find(item => item.id === customAudienceId)!.angle,
    '从衣柜门被挡、讲床头已有收纳位置切入');

  // 删除自定义人群：query 修订与 JSON body 修订均可；只影响该人群
  const tempAud = await createAudience({ name: '待删除人群甲' });
  assert.equal(tempAud.status, 200);
  const tempAudBody = await readJson<MutationBody & { audience: AudienceShape }>(tempAud);
  revision = tempAudBody.view.revision;
  const deleteByQuery = await audienceItemRoute.DELETE(
    req(`${batchUrl(`audiences/${tempAudBody.audience.id}`, mainBatch)}&expectedRevision=${revision}`, 'DELETE'),
    { params: Promise.resolve({ audienceId: tempAudBody.audience.id }) });
  assert.equal(deleteByQuery.status, 200);
  const deleteQueryBody = await readJson<MutationBody & { audienceId: string; removedFromAssigned: boolean }>(deleteByQuery);
  assert.equal(deleteQueryBody.removedFromAssigned, false);
  assert.equal(deleteQueryBody.view.audiences.custom.some(item => item.id === tempAudBody.audience.id), false);
  revision = deleteQueryBody.view.revision;
  const tempAud2 = await createAudience({ name: '待删除人群乙' });
  const tempAud2Body = await readJson<MutationBody & { audience: AudienceShape }>(tempAud2);
  revision = tempAud2Body.view.revision;
  const deleteByBody = await audienceItemRoute.DELETE(
    req(batchUrl(`audiences/${tempAud2Body.audience.id}`, mainBatch), 'DELETE', { expectedRevision: revision }),
    { params: Promise.resolve({ audienceId: tempAud2Body.audience.id }) });
  assert.equal(deleteByBody.status, 200);
  revision = (await readJson<MutationBody>(deleteByBody)).view.revision;
  const deleteMissing = await audienceItemRoute.DELETE(
    req(`${batchUrl('audiences/aud_missing', mainBatch)}&expectedRevision=${revision}`, 'DELETE'),
    { params: Promise.resolve({ audienceId: 'aud_missing' }) });
  assert.equal(deleteMissing.status, 404);

  // =========================================================================
  // 5. 单条人工新增 / 详情 / 依据 / 修改 / 只读冻结快照 / 删除
  // =========================================================================
  const manualPlanInput = {
    platform: '淘宝信息流', audienceId: customAudienceId,
    scene: '租房卧室很小，床头旁边只有一把椅子放书', painPoint: '夜里想找一本书还得起身翻椅子',
    buyerQuestion: '床尾没柜子，手机和书放哪儿顺手？', primaryPointId: 'f1',
    auxiliaryPointIds: [], selectedFactIds: ['f1'],
    howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
    angle: '从夜里顺手归位小物切入', candidateMaterialCodes: [], uncertainties: [],
  };
  const plansUrl = batchUrl('plans', mainBatch);
  const addManual = await plansRoute.POST(req(plansUrl, 'POST', { expectedRevision: revision, plan: manualPlanInput }));
  assert.equal(addManual.status, 200);
  const addManualBody = await readJson<MutationBody & { plan: PlanShape }>(addManual);
  const manualId = addManualBody.plan.id;
  assert.match(manualId, /^tp_/);
  assert.equal(addManualBody.plan.source, 'manual');
  assert.equal(addManualBody.plan.editedByOperator, true);
  assert.equal(addManualBody.plan.locked, true);
  assert.equal(addManualBody.plan.audience.id, customAudienceId);
  assert.equal(addManualBody.plan.audience.source, 'custom');
  assert.equal(addManualBody.plan.voiceMode, 'narration');
  assert.ok(['tpl-a', 'tpl-b'].includes(addManualBody.plan.template.entryId));
  assert.equal(addManualBody.plan.selectedFacts[0]!.factId, 'f1');
  assert.equal(addManualBody.plan.selectedFacts[0]!.factText, '床头置物板可放绘本');
  assert.equal(addManualBody.plan.selectedFacts[0]!.evidenceQuote, '详情页原文：床头置物板可放绘本');
  assert.equal(addManualBody.plan.boundary.canClaimDemo, false, '没有已验证候选时不得声称已拍演示');
  assert.equal(addManualBody.plan.candidates.length, 0);
  assert.ok(addManualBody.plan.uncertainties.length > 0);
  revision = addManualBody.view.revision;

  for (const [label, plan, pattern] of [
    ['数组形状非法', { ...manualPlanInput, auxiliaryPointIds: 'f2' }, /必须是文本数组/],
    ['未知字段', { ...manualPlanInput, unknownField: true }, /不支持的字段/],
    ['未勾选事实', { ...manualPlanInput, primaryPointId: 'f3', selectedFactIds: ['f3'] }, /主卖点|已勾选|适用/],
    ['不适用款式', { ...manualPlanInput, primaryPointId: 'f4', selectedFactIds: ['f4'] }, /主卖点|已勾选|适用/],
    ['只换称呼重复', {
      ...manualPlanInput, audienceId: undefined, audience: { name: '另一个家庭' },
    }, /只换称呼|重复同一场景|已有选题/],
  ] as Array<[string, Record<string, unknown>, RegExp]>) {
    const response = await plansRoute.POST(req(plansUrl, 'POST', { expectedRevision: revision, plan }));
    assert.equal(response.status, 400, label);
    const error = await readJson<{ code: string; message: string }>(response);
    assert.equal(error.code, 'invalid_input', label);
    assert.match(error.message, pattern, label);
  }

  const planUrl = batchUrl(`plans/${manualId}`, mainBatch);
  const detail = await planItemRoute.GET(req(planUrl, 'GET'), { params: Promise.resolve({ planId: manualId }) });
  assert.equal(detail.status, 200);
  const detailBody = await readJson<{ version: string; revision: number; plan: PlanShape }>(detail);
  assert.equal(detailBody.version, 'viral-topic-plan/1');
  assert.equal(detailBody.revision, revision);
  assert.equal(detailBody.plan.id, manualId);
  assert.equal(detailBody.plan.selectedFacts[0]!.libraryId, libraryId);
  assert.equal(detailBody.plan.selectedFacts[0]!.libraryRevision, libraryRevision);
  assert.ok(detailBody.plan.selectedFacts[0]!.evidenceRefs.length >= 1);
  assert.equal(detailBody.plan.primaryPointId, 'f1');
  const detailMissing = await planItemRoute.GET(req(batchUrl('plans/tp_missing', mainBatch), 'GET'),
    { params: Promise.resolve({ planId: 'tp_missing' }) });
  assert.equal(detailMissing.status, 404);

  // 只读冻结快照（供 10）：读取前后库文档字节不变
  const snapshotBefore = (db.prepare('SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?')
    .get('p', mainBatch) as { documentJson: string }).documentJson;
  const snapshotRes = await writeSnapshotRoute.GET(req(batchUrl(`write-snapshots/${manualId}`, mainBatch), 'GET'),
    { params: Promise.resolve({ planId: manualId }) });
  assert.equal(snapshotRes.status, 200);
  const snapshot = await readJson<{
    frozen: boolean; revision: number; plan: PlanShape; facts: FactBasisShape[];
    candidates: PlanShape['candidates']; platform: string; voiceMode: string; voiceModeLabel: string;
    audience: { id: string }; copies: number; stale: boolean;
  }>(snapshotRes);
  assert.equal(snapshot.frozen, true);
  assert.equal(snapshot.revision, revision);
  assert.equal(snapshot.plan.id, manualId);
  assert.equal(snapshot.facts[0]!.factId, 'f1');
  assert.equal(snapshot.platform, '淘宝信息流');
  assert.equal(snapshot.voiceMode, 'narration');
  assert.equal(snapshot.voiceModeLabel, '统一配音');
  assert.equal(snapshot.audience.id, customAudienceId);
  assert.equal(snapshot.copies, 2);
  assert.equal(snapshot.stale, false);
  const snapshotAfter = (db.prepare('SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?')
    .get('p', mainBatch) as { documentJson: string }).documentJson;
  assert.equal(snapshotAfter, snapshotBefore, '只读冻结快照不写库、不改修订');

  // 单条修改：只动这条，主卖点/事实/候选/其他选题保持
  const updatedPlan = await planItemRoute.PATCH(req(planUrl, 'PATCH', {
    expectedRevision: revision, patch: { buyerQuestion: '床尾没柜子，睡前手机和书放哪儿顺手？' },
  }), { params: Promise.resolve({ planId: manualId }) });
  assert.equal(updatedPlan.status, 200);
  const updatedPlanBody = await readJson<MutationBody & { plan: PlanShape }>(updatedPlan);
  assert.equal(updatedPlanBody.plan.buyerQuestion, '床尾没柜子，睡前手机和书放哪儿顺手？');
  assert.equal(updatedPlanBody.plan.primaryPointId, 'f1');
  assert.deepEqual(updatedPlanBody.plan.selectedFactIds, ['f1']);
  assert.deepEqual(updatedPlanBody.plan.selectedFacts, addManualBody.plan.selectedFacts);
  revision = updatedPlanBody.view.revision;
  const metaPatch = await planItemRoute.PATCH(req(planUrl, 'PATCH', { expectedRevision: revision, patch: { foo: 1 } }),
    { params: Promise.resolve({ planId: manualId }) });
  assert.equal(metaPatch.status, 400);
  const stalePlanPatch = await planItemRoute.PATCH(req(planUrl, 'PATCH', {
    expectedRevision: revision - 1, patch: { angle: '旧窗口覆盖' },
  }), { params: Promise.resolve({ planId: manualId }) });
  assert.equal(stalePlanPatch.status, 409);
  assert.equal((await getView(mainBatch)).plans.find(plan => plan.id === manualId)!.angle, manualPlanInput.angle);

  // 删除单条：只移除该条，其他计划/人工修改保持；重复删除 404
  const deletePlan = await planItemRoute.DELETE(
    req(`${planUrl}&expectedRevision=${revision}`, 'DELETE'),
    { params: Promise.resolve({ planId: manualId }) });
  assert.equal(deletePlan.status, 200);
  const deletePlanBody = await readJson<MutationBody & { planId: string }>(deletePlan);
  assert.equal(deletePlanBody.planId, manualId);
  assert.equal(deletePlanBody.view.plans.some(plan => plan.id === manualId), false);
  revision = deletePlanBody.view.revision;
  const deletePlanAgain = await planItemRoute.DELETE(
    req(`${planUrl}&expectedRevision=${revision}`, 'DELETE'),
    { params: Promise.resolve({ planId: manualId }) });
  assert.equal(deletePlanAgain.status, 404);

  // =========================================================================
  // 6. 显式 POST 生成（自动模式）、只带已勾选且适用事实、同输入幂等复用、显式替换
  // =========================================================================
  const suggestionsUrl = batchUrl('suggestions', mainBatch);
  const generate = await suggestionsRoute.POST(req(suggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen',
  }));
  assert.equal(generate.status, 200);
  const generateBody = await readJson<{
    view: ViewShape; run: RunShape | null; reused: boolean; stale: boolean; started: boolean; message: string | null;
    models?: Array<{ id: string }>;
  }>(generate);
  assert.equal(fetchCalls, 1, '显式 POST 才调用一次文本模型');
  assert.equal(generateBody.started, true);
  assert.equal(generateBody.reused, false);
  assert.equal(generateBody.stale, false);
  assert.equal(generateBody.run?.state, 'completed');
  assert.equal(generateBody.run?.partial, false);
  assert.equal(generateBody.run?.counts.requested, 2);
  assert.equal(generateBody.run?.counts.acceptedNew, 2);
  assert.equal(generateBody.view.plans.length, 2, '每条独立文案；计划条数 2 不等于每稿份数 2');
  assert.equal(generateBody.view.settings.copies, 2);
  assert.equal(generateBody.view.counts.planned, 2);
  assert.equal(generateBody.view.counts.plannedOutputs, 4);
  assert.ok(generateBody.models?.some(model => model.id === 'qwen'));
  const aiPlanIds = generateBody.view.plans.map(plan => plan.id);
  assert.equal(new Set(aiPlanIds).size, 2);
  for (const plan of generateBody.view.plans) {
    assert.match(plan.id, /^tp_/);
    assert.equal(plan.source, 'ai');
    assert.equal(plan.platform, '淘宝信息流');
    assert.equal(plan.voiceMode, 'narration');
    assert.equal(plan.audience.origin, 'ai');
    assert.equal(plan.audience.source, 'ai_auto');
    assert.equal(plan.audience.isHypothesis, true);
    assert.match(plan.audience.hypothesisNote, /创作假设/);
    assert.equal(plan.selectedFactIds.length > 0, true);
    assert.equal(plan.selectedFacts.some(fact => fact.factId === 'f1'), true);
    assert.equal(plan.selectedFacts.some(fact => fact.factId === 'f3' || fact.factId === 'f4'), false);
    assert.equal(plan.boundary.canClaimDemo, false);
  }
  // 模型输入只含当前已勾选且适用的事实与脱敏画面候选；未勾选/不适用事实不进提示词。
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /床头置物板可放绘本/);
  assert.equal(prompts[0]!.includes('承重 500 斤'), false, '未勾选事实不进提示词');
  assert.equal(prompts[0]!.includes('云栖款床头加宽 20 厘米'), false, '不适用当前款式的事实不进提示词');
  assert.equal(prompts[0]!.includes('"f4"'), false);
  assert.match(prompts[0]!, /plan_viral_topics/);
  revision = generateBody.view.revision;

  // 同输入第二次 POST：复用已完成结果，不重复调用模型、不改修订。
  const reuse = await suggestionsRoute.POST(req(suggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen',
  }));
  assert.equal(reuse.status, 200);
  const reuseBody = await readJson<{ view: ViewShape; reused: boolean; started: boolean; run: RunShape | null }>(reuse);
  assert.equal(fetchCalls, 1, '相同输入不重复调用付费模型');
  assert.equal(reuseBody.reused, true);
  assert.equal(reuseBody.started, false);
  assert.equal(reuseBody.view.revision, revision);
  assert.deepEqual(reuseBody.view.plans.map(plan => plan.id), aiPlanIds);

  // 显式替换未锁定 AI 选题：才重新调用模型并产生新的选题身份。
  const regenerate = await suggestionsRoute.POST(req(suggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen', replaceUnlocked: true,
  }));
  assert.equal(regenerate.status, 200);
  const regenerateBody = await readJson<{ view: ViewShape; reused: boolean; started: boolean; run: RunShape | null }>(regenerate);
  assert.equal(fetchCalls, 2);
  assert.equal(regenerateBody.reused, false);
  assert.equal(regenerateBody.started, true);
  assert.equal(regenerateBody.run?.state, 'completed');
  assert.equal(regenerateBody.view.plans.length, 2);
  const regeneratedIds = regenerateBody.view.plans.map(plan => plan.id);
  assert.equal(regeneratedIds.some(id => aiPlanIds.includes(id)), false, '显式替换生成新的选题身份');
  assert.equal(new Set(regeneratedIds).size, 2);
  revision = regenerateBody.view.revision;

  // =========================================================================
  // 7. 显式批量调整：只动指定范围；锁定/人工项给冲突且不改；其他选题保持
  // =========================================================================
  const manualAdd2 = await plansRoute.POST(req(plansUrl, 'POST', { expectedRevision: revision, plan: manualPlanInput }));
  assert.equal(manualAdd2.status, 200);
  const manualAdd2Body = await readJson<MutationBody & { plan: PlanShape }>(manualAdd2);
  const manual2Id = manualAdd2Body.plan.id;
  revision = manualAdd2Body.view.revision;
  const [aiA, aiB] = regeneratedIds as [string, string];

  // 修改设置后，显式把设置应用到指定未锁定 AI 项：锁定项冲突不改，范围外项不改。
  const setForBulk = await settingsRoute.PATCH(req(settingsUrl, 'PATCH', {
    expectedRevision: revision,
    patch: { voiceMode: 'mixed', templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-b', 'tpl-a'] } },
  }));
  assert.equal(setForBulk.status, 200);
  const setForBulkBody = await readJson<MutationBody>(setForBulk);
  revision = setForBulkBody.view.revision;
  const beforeBulk = setForBulkBody.view;
  const bulkUrl = batchUrl('bulk', mainBatch);
  const applied = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'apply_settings', scope: 'planIds', planIds: [aiA, manual2Id],
  }));
  assert.equal(applied.status, 200);
  const appliedBody = await readJson<MutationBody & { conflicts: Array<{ planId: string; reason: string }>; affectedPlanIds: string[] }>(applied);
  assert.ok(appliedBody.conflicts.some(item => item.planId === manual2Id && /锁定|人工/.test(item.reason)));
  assert.deepEqual(appliedBody.affectedPlanIds, [aiA]);
  revision = appliedBody.view.revision;
  const appliedA = appliedBody.view.plans.find(plan => plan.id === aiA)!;
  assert.equal(appliedA.voiceMode, 'mixed');
  assert.equal(appliedA.template.entryId, 'tpl-b');
  assert.deepEqual(appliedA.selectedFacts, beforeBulk.plans.find(plan => plan.id === aiA)!.selectedFacts);
  assert.deepEqual(appliedA.candidates, beforeBulk.plans.find(plan => plan.id === aiA)!.candidates);
  assert.deepEqual(appliedBody.view.plans.find(plan => plan.id === aiB), beforeBulk.plans.find(plan => plan.id === aiB),
    '范围外 AI 选题原样');
  assert.deepEqual(appliedBody.view.plans.find(plan => plan.id === manual2Id),
    beforeBulk.plans.find(plan => plan.id === manual2Id),
    '锁定/人工项冲突不改');

  // 显式重排：只重排未锁定 AI 项；锁定项保持原位并给冲突。
  const reorder = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'reorder', scope: 'unlocked', order: [manual2Id, aiB, aiA],
  }));
  assert.equal(reorder.status, 200);
  const reorderBody = await readJson<MutationBody & { conflicts: Array<{ planId: string; reason: string }> }>(reorder);
  assert.ok(reorderBody.conflicts.some(item => item.planId === manual2Id));
  assert.deepEqual(reorderBody.view.plans.map(plan => plan.id), [aiB, aiA, manual2Id]);
  for (const plan of reorderBody.view.plans) {
    const previous = appliedBody.view.plans.find(item => item.id === plan.id)!;
    assert.deepEqual(plan.selectedFacts, previous.selectedFacts);
    assert.deepEqual(plan.candidates, previous.candidates);
  }
  revision = reorderBody.view.revision;
  const badOrder = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'reorder', scope: 'unlocked', order: [aiB, aiA],
  }));
  assert.equal(badOrder.status, 400);
  const badAction = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'delete_all', scope: 'unlocked',
  }));
  assert.equal(badAction.status, 400);
  const staleBulk = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision - 1, action: 'apply_settings', scope: 'unlocked',
  }));
  assert.equal(staleBulk.status, 409);

  // 显式指定人群重排：未锁定 AI 项改用目标人群资料，主卖点/候选保留；锁定项冲突不改。
  const reassigned = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'reassign_audiences', scope: 'planIds', planIds: [aiB, manual2Id],
    audienceAssignments: [
      { planId: aiB, audienceId: customAudienceId },
      { planId: manual2Id, audienceId: customAudienceId },
    ],
  }));
  assert.equal(reassigned.status, 200);
  const reassignedBody = await readJson<MutationBody & { conflicts: Array<{ planId: string; reason: string }>; affectedPlanIds: string[] }>(reassigned);
  assert.ok(reassignedBody.conflicts.some(item => item.planId === manual2Id));
  assert.deepEqual(reassignedBody.affectedPlanIds, [aiB]);
  revision = reassignedBody.view.revision;
  const reassignedB = reassignedBody.view.plans.find(plan => plan.id === aiB)!;
  assert.equal(reassignedB.audience.id, customAudienceId);
  assert.equal(reassignedB.audience.origin, 'custom');
  assert.equal(reassignedB.audience.source, 'custom');
  assert.equal(reassignedB.scene, customScene);
  assert.equal(reassignedB.painPoint, customPain);
  assert.equal(reassignedB.buyerQuestion, customQuestion);
  assert.equal(reassignedB.angle, '从衣柜门被挡、讲床头已有收纳位置切入');
  assert.equal(reassignedB.primaryPointId, 'f1');
  assert.deepEqual(reassignedB.selectedFacts, reorderBody.view.plans.find(plan => plan.id === aiB)!.selectedFacts);
  assert.deepEqual(reassignedB.candidates, reorderBody.view.plans.find(plan => plan.id === aiB)!.candidates);
  assert.deepEqual(reassignedBody.view.plans.find(plan => plan.id === manual2Id),
    reorderBody.view.plans.find(plan => plan.id === manual2Id));
  assert.deepEqual(reassignedBody.view.plans.find(plan => plan.id === aiA), reorderBody.view.plans.find(plan => plan.id === aiA));

  // 人群资料不完整时重排不允许只换称呼：给冲突且不改当前。
  const incompleteAud = await createAudience({ name: '资料不完整人群' });
  assert.equal(incompleteAud.status, 200);
  const incompleteAudBody = await readJson<MutationBody & { audience: AudienceShape }>(incompleteAud);
  revision = incompleteAudBody.view.revision;
  const incompleteBulk = await bulkRoute.POST(req(bulkUrl, 'POST', {
    expectedRevision: revision, action: 'reassign_audiences', scope: 'planIds', planIds: [aiA],
    audienceAssignments: [{ planId: aiA, audienceId: incompleteAudBody.audience.id }],
  }));
  assert.equal(incompleteBulk.status, 200);
  const incompleteBulkBody = await readJson<MutationBody & { conflicts: Array<{ planId: string; reason: string }>; affectedPlanIds: string[] }>(incompleteBulk);
  assert.ok(incompleteBulkBody.conflicts.some(item => item.planId === aiA && /缺少场景|痛点|买家问题|切入角度/.test(item.reason)));
  assert.deepEqual(incompleteBulkBody.affectedPlanIds, []);
  assert.deepEqual(incompleteBulkBody.view.plans.find(plan => plan.id === aiA), reassignedBody.view.plans.find(plan => plan.id === aiA));
  revision = incompleteBulkBody.view.revision;
  const mainBatchRevision = revision;

  // =========================================================================
  // 8. 失败 → 保留已有计划与手改 → 显式 retry 续做；取消中断；过期回包丢弃
  // =========================================================================
  activeReply = singleReply;
  const runBatch = createBatchProduction(db, 'p', 'API 运行批次', undefined, { planningMode: 'formula' });
  const runSet = await settingsRoute.PATCH(req(batchUrl('settings', runBatch), 'PATCH', {
    expectedRevision: 0,
    patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 1, voiceMode: 'mixed' },
  }));
  assert.equal(runSet.status, 200);
  revision = (await readJson<MutationBody>(runSet)).view.revision;
  const runSuggestionsUrl = batchUrl('suggestions', runBatch);

  // 先人工放一条锁定计划并手改，失败/取消不得丢它。
  const runManualPlan = {
    ...manualPlanInput, audienceId: undefined,
    audience: { name: '衣柜门受限家庭', scene: customScene, painPoint: customPain, buyerQuestion: customQuestion, angle: customAngle },
  };
  const keepManual = await plansRoute.POST(req(batchUrl('plans', runBatch), 'POST', {
    expectedRevision: revision, plan: { ...runManualPlan, platform: '抖音' },
  }));
  // 该批次默认未给抖音计划条数，手工新增被拒绝（平台条数为 0），先扩设置再放。
  assert.equal(keepManual.status, 400);
  const runSet2 = await settingsRoute.PATCH(req(batchUrl('settings', runBatch), 'PATCH', {
    expectedRevision: revision,
    patch: { platformCounts: { 淘宝信息流: 1, 抖音: 1, 小红书: 0, 详情页: 0 } },
  }));
  revision = (await readJson<MutationBody>(runSet2)).view.revision;
  const keepManualOk = await plansRoute.POST(req(batchUrl('plans', runBatch), 'POST', {
    expectedRevision: revision, plan: { ...runManualPlan, platform: '抖音' },
  }));
  assert.equal(keepManualOk.status, 200);
  const keepManualBody = await readJson<MutationBody & { plan: PlanShape }>(keepManualOk);
  revision = keepManualBody.view.revision;
  const keptSnapshot = JSON.parse(JSON.stringify(keepManualBody.plan)) as PlanShape;

  // 模型失败：run=failed + 原因，已有计划保留，不写假计划。
  fetchMode = 'fail';
  const callsBeforeFail = fetchCalls;
  const failed = await suggestionsRoute.POST(req(runSuggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen',
  }));
  assert.equal(failed.status, 200);
  const failedBody = await readJson<{ view: ViewShape; run: RunShape | null; message: string | null }>(failed);
  assert.equal(fetchCalls, callsBeforeFail + 1);
  assert.equal(failedBody.run?.state, 'failed');
  assert.match(failedBody.message ?? failedBody.run?.message ?? '', /生成选题建议失败/);
  assert.equal(failedBody.view.plans.length, 1, '失败不新增/不丢已有计划');
  assert.deepEqual(failedBody.view.plans[0], keptSnapshot);
  revision = failedBody.view.revision;
  const failedStatus = await suggestionsRoute.GET(req(runSuggestionsUrl, 'GET'));
  assert.equal(failedStatus.status, 200);
  const failedStatusBody = await readJson<{ revision: number; suggestionRun: RunShape | null; readiness: { canGenerate: boolean } }>(failedStatus);
  assert.equal(failedStatusBody.suggestionRun?.state, 'failed');
  assert.equal(failedStatusBody.revision, revision);

  // 显式 retry 续做：生成补齐缺失平台（抖音 1 条），已有锁定项保留。
  fetchMode = 'good';
  const resumed = await suggestionsRoute.POST(req(runSuggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen', retry: true,
  }));
  assert.equal(resumed.status, 200);
  const resumedBody = await readJson<{ view: ViewShape; run: RunShape | null; reused: boolean; stale: boolean }>(resumed);
  assert.equal(resumedBody.reused, false);
  assert.equal(resumedBody.run?.state, 'completed');
  assert.equal(resumedBody.view.plans.length, 2, '已有锁定计划 1 + 补齐 抖音 1');
  assert.equal(resumedBody.view.plans.find(plan => plan.id === keepManualBody.plan.id)?.source, 'manual');
  const resumedIds = resumedBody.view.plans.map(plan => plan.id);
  assert.equal(resumedIds.includes(keepManualBody.plan.id), true);
  revision = resumedBody.view.revision;

  // 取消：运行中 GET 可看状态，PATCH action=cancel 中断模型并保留已有计划；之后可重试。
  const cancelBatch = createBatchProduction(db, 'p', 'API 取消批次', undefined, { planningMode: 'formula' });
  const cancelSet = await settingsRoute.PATCH(req(batchUrl('settings', cancelBatch), 'PATCH', {
    expectedRevision: 0,
    patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 1, voiceMode: 'mixed' },
  }));
  revision = (await readJson<MutationBody>(cancelSet)).view.revision;
  fetchMode = 'hang';
  hang.started = null;
  hang.release = null;
  let cancelStartedResolve!: () => void;
  const cancelStarted = new Promise<void>(resolve => { cancelStartedResolve = resolve; });
  hang.started = () => cancelStartedResolve();
  const cancelSuggestionsUrl = batchUrl('suggestions', cancelBatch);
  const pendingCancel = suggestionsRoute.POST(req(cancelSuggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen',
  }));
  await cancelStarted;
  const runningStatus = await suggestionsRoute.GET(req(cancelSuggestionsUrl, 'GET'));
  assert.equal(runningStatus.status, 200);
  const runningBody = await readJson<{ revision: number; suggestionRun: RunShape | null }>(runningStatus);
  assert.equal(runningBody.suggestionRun?.state, 'running');
  assert.equal(runningBody.suggestionRun?.effectiveState, 'running');
  assert.equal(runningBody.suggestionRun?.progress.requestedTotal, 1);
  const cancelled = await suggestionsRoute.PATCH(req(cancelSuggestionsUrl, 'PATCH', {
    action: 'cancel', expectedRevision: runningBody.revision, runId: runningBody.suggestionRun!.id,
  }));
  assert.equal(cancelled.status, 200);
  const cancelledBody = await readJson<{ view: ViewShape; cancelled: boolean; run: RunShape | null }>(cancelled);
  assert.equal(cancelledBody.cancelled, true);
  assert.equal(cancelledBody.run?.state, 'cancelled');
  const pendingCancelBody = await readJson<{ view: ViewShape; run: RunShape | null }>(await pendingCancel);
  assert.equal(pendingCancelBody.run?.state ?? pendingCancelBody.view.suggestionRun?.state, 'cancelled');
  assert.equal(pendingCancelBody.view.plans.length, 0, '取消不写假计划');
  assert.ok(hang.signal?.aborted, '取消中断在飞模型请求');
  revision = cancelledBody.view.revision;
  const cancelAgain = await suggestionsRoute.PATCH(req(cancelSuggestionsUrl, 'PATCH', {
    action: 'cancel', expectedRevision: revision, runId: runningBody.suggestionRun!.id,
  }));
  assert.equal(cancelAgain.status, 409);
  const wrongRun = await suggestionsRoute.PATCH(req(cancelSuggestionsUrl, 'PATCH', {
    action: 'cancel', expectedRevision: revision, runId: 'tpgen_missing',
  }));
  assert.equal(wrongRun.status, 404);
  fetchMode = 'good';
  const cancelRetry = await suggestionsRoute.POST(req(cancelSuggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen', retry: true,
  }));
  assert.equal(cancelRetry.status, 200);
  const cancelRetryBody = await readJson<{ view: ViewShape; run: RunShape | null }>(cancelRetry);
  assert.equal(cancelRetryBody.run?.state, 'completed');
  assert.equal(cancelRetryBody.view.plans.length, 1);

  // 过期回包：生成期间另一窗口改设置 → 回包丢弃、不改当前、不覆盖新设置。
  const staleBatch = createBatchProduction(db, 'p', 'API 过期回包批次', undefined, { planningMode: 'formula' });
  const staleSet = await settingsRoute.PATCH(req(batchUrl('settings', staleBatch), 'PATCH', {
    expectedRevision: 0,
    patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 1, voiceMode: 'mixed' },
  }));
  revision = (await readJson<MutationBody>(staleSet)).view.revision;
  fetchMode = 'hang';
  let staleStartedResolve!: () => void;
  const staleStarted = new Promise<void>(resolve => { staleStartedResolve = resolve; });
  hang.started = () => staleStartedResolve();
  const staleSuggestionsUrl = batchUrl('suggestions', staleBatch);
  const pendingStale = suggestionsRoute.POST(req(staleSuggestionsUrl, 'POST', {
    expectedRevision: revision, providerId: 'qwen',
  }));
  await staleStarted;
  const midStatus = await suggestionsRoute.GET(req(staleSuggestionsUrl, 'GET'));
  const midBody = await readJson<{ revision: number; suggestionRun: RunShape | null }>(midStatus);
  const otherWindow = await settingsRoute.PATCH(req(batchUrl('settings', staleBatch), 'PATCH', {
    expectedRevision: midBody.revision, patch: { copies: 2 },
  }));
  assert.equal(otherWindow.status, 200);
  const otherWindowBody = await readJson<MutationBody>(otherWindow);
  assert.equal(otherWindowBody.view.settings.copies, 2);
  const releaseStale = takeHangRelease();
  assert.ok(releaseStale, '假模型应处于挂起状态');
  fetchMode = 'good';
  releaseStale();
  const staleOutcome = await readJson<{ view: ViewShape; run: RunShape | null; stale: boolean; message: string | null }>(await pendingStale);
  assert.equal(staleOutcome.stale, true);
  assert.equal(staleOutcome.view.plans.length, 0, '过期回包不可写当前计划');
  assert.equal(staleOutcome.view.settings.copies, 2, '另一窗口的设置修改保留');
  assert.match(staleOutcome.message ?? staleOutcome.run?.message ?? '', /过期|丢弃/);

  // =========================================================================
  // 9. 只读批次：GET 可看计划与内容，写入口 409 conflict 且不调用模型
  // =========================================================================
  const readOnlyBatch = createBatchProduction(db, 'p', 'API 只读批次', undefined, { planningMode: 'formula' });
  const versionId = createBatchProductionVersion(db, readOnlyBatch, { copyCount: 1 });
  db.prepare("UPDATE live_mixcut_production_versions SET inputState='frozen', frozenAt=? WHERE id=?")
    .run(new Date().toISOString(), versionId);
  const roView = await getView(readOnlyBatch);
  assert.equal(roView.editable, false);
  assert.match(roView.readOnlyReason ?? '', /只读|冻结/);
  const callsBeforeReadOnly = fetchCalls;
  const roSettings = await settingsRoute.PATCH(req(batchUrl('settings', readOnlyBatch), 'PATCH', {
    expectedRevision: roView.revision, patch: { copies: 2 },
  }));
  assert.equal(roSettings.status, 409);
  assert.equal((await readJson<{ code: string; message: string }>(roSettings)).code, 'conflict');
  const roAudience = await audiencesRoute.POST(req(batchUrl('audiences', readOnlyBatch), 'POST', {
    expectedRevision: roView.revision, name: '只读写入尝试',
  }));
  assert.equal(roAudience.status, 409);
  const roGenerate = await suggestionsRoute.POST(req(batchUrl('suggestions', readOnlyBatch), 'POST', {
    expectedRevision: roView.revision, providerId: 'qwen',
  }));
  assert.equal(roGenerate.status, 409);
  assert.equal((await readJson<{ code: string }>(roGenerate)).code, 'conflict');
  assert.equal(fetchCalls, callsBeforeReadOnly, '只读批次的生成在调用模型前被拒绝');
  const roViewAgain = await getView(readOnlyBatch);
  assert.equal(roViewAgain.revision, roView.revision);
  assert.equal(roViewAgain.plans.length, 0);

  // =========================================================================
  // 10. 备份还原后仍可追溯；商品事实/卖点写入口未被改写
  // =========================================================================
  const factsAfter = JSON.stringify(db.prepare('SELECT id,title,factText,detail,evidence,limitsJson,checked FROM live_mixcut_viral_selling_points ORDER BY id').all());
  assert.equal(factsAfter, JSON.stringify(facts.map(fact => ({
    id: fact.id, title: fact.title, factText: fact.factText, detail: fact.factText,
    evidence: `详情页原文：${fact.factText}`, limitsJson: JSON.stringify(fact.limits), checked: fact.checked ? 1 : 0,
  })).sort((left, right) => left.id.localeCompare(right.id))), '选题/人群/自定义输入不写回卖点库');
  const backupPath = path.join(root, 'topic-api-backup.db');
  await db.backup(backupPath);
  const restored = new Database(backupPath, { readonly: true });
  try {
    const row = restored.prepare('SELECT revision, documentJson FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?')
      .get('p', mainBatch) as { revision: number; documentJson: string } | undefined;
    assert.ok(row, '备份还原后仍有选题计划行');
    assert.equal(row.revision, mainBatchRevision);
    const doc = JSON.parse(row.documentJson) as { plans: Array<{ selectedFacts: FactBasisShape[]; audience: { source: string } }> };
    assert.equal(doc.plans.length, 3);
    for (const plan of doc.plans) {
      assert.ok(plan.selectedFacts.every(fact => fact.factId === 'f1' && fact.libraryId === libraryId));
      assert.ok(['ai_auto', 'operator_assigned', 'custom'].includes(plan.audience.source));
    }
  } finally {
    restored.close();
  }

  console.log('topic plan HTTP API contract ok');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
}
