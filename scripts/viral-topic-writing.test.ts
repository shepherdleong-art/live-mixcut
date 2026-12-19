// 工单 10：按选题策划写稿（引擎/检查/重写撤销/覆盖范围）单元与集成测试。
// 隔离临时数据根 + 真实 SQLite getDb + 假文本模型（仅测试夹具）；不调用真实收费模型、不碰生产库。
/* eslint-disable @typescript-eslint/no-explicit-any -- 测试夹具解析固定假模型 JSON 载荷（仅测试代码） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-topic-writing-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const { getDb } = await import('../lib/db.ts');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { defaultViralTopicPlanSettings, VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE } = await import('../lib/live-mixcut/viral/topic-plan.ts');
const { readViralTopicPlanView } = await import('../lib/live-mixcut/viral/topic-plan-store.ts');
const {
  startViralTopicWriteRun, readViralTopicWriteOverview, cancelViralTopicWriteRun, continueViralTopicWriteRun,
  retryViralTopicWriteCopy, retryFailedViralTopicWrites, rewriteViralTopicDraft, undoViralTopicDraftRewrite,
} = await import('../lib/live-mixcut/viral/topic-write.ts');
const { readViralDraftReview, editViralDraft } = await import('../lib/live-mixcut/viral/copy-run.ts');
const { checkViralTopicCopy } = await import('../lib/live-mixcut/viral/topic-copy-check.ts');

const db = getDb();
const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
assert.equal(readiness.available, true, `实拍混剪表结构未就绪：${JSON.stringify(readiness)}`);
seedLiveMixcutProjects({ db }, ['p']);
db.prepare("UPDATE live_mixcut_projects SET productName=? WHERE id='p'").run('XQ15A 云朵床');

const now = new Date().toISOString();
// ---- 任务级卖点库（事实原文 + 限定 + 原文依据）+ 模板库；不含任何生产硬编码 ----
const LIB = 'lib-t10';
db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
  (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
  VALUES (?,?,1,'fp-t10','{}','ready',?,?)`).run(LIB, 'p', JSON.stringify({
  sourceFingerprint: 'fixture-detail-t10',
  pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1,
    productName: 'XQ15A 云朵床', category: '家具', subCategory: '床', brand: '测试' }],
}), now);
const FACTS = [
  { id: 'f1', title: '床头置物', factText: '床头置物板可放绘本', detail: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], checked: true },
  { id: 'f2', title: '胡桃楸木', factText: '床架采用胡桃楸木', detail: '床架采用胡桃楸木', limits: [], checked: true },
  { id: 'f3', title: '承重', factText: '承重 500 斤', detail: '承重 500 斤', limits: [], checked: false },
  { id: 'f4', title: '云栖加宽', factText: '云栖款床头加宽 20 厘米', detail: '云栖款床头加宽 20 厘米', limits: [{ kind: 'model', text: '仅适用云栖款' }], checked: true },
  { id: 'f5', title: '皮面规格', factText: '皮面厚 1.2 毫米，靠背高 97 厘米', detail: '皮面厚 1.2 毫米，靠背高 97 厘米', limits: [], checked: true },
];
const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
  (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
FACTS.forEach((fact, ordinal) => insertPoint.run(fact.id, LIB, ordinal, fact.title, fact.factText, fact.detail,
  `详情页原文：${fact.factText}`, JSON.stringify(fact.limits), fact.checked ? 1 : 0, now));

db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
  (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES (?,?,?,?,?,?)`)
  .run('tpl-lib-t10', 1, '模板夹具.xlsx', 'tpl-fp-t10', '{}', now);
const insertTemplate = db.prepare(`INSERT INTO live_mixcut_viral_template_entries
  (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,
   structureText,structureSummary,status,disabled,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'usable',0,?)`);
insertTemplate.run('tpl-a', 'tpl-lib-t10', 1, 'tpl-src-1', 'J1', '床', '床头置物', '床边收纳开场', '床头放书的日常开场',
  '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。', '钩子>痛点>卖点>逼单', '先问再答', now);
insertTemplate.run('tpl-b', 'tpl-lib-t10', 2, 'tpl-src-2', 'J2', '床', '卧室空间', '小卧室也能放', '床边空间怎么省',
  '先说床边挤。\n再讲床头收纳。\n结尾：看看详情。', '痛点>卖点>逼单', '痛点先行', now);

function templateSnapshot(entryId: string) {
  const row = db.prepare('SELECT * FROM live_mixcut_viral_template_entries WHERE id=?').get(entryId) as Record<string, string>;
  return {
    entryId: row.id, scriptCode: row.scriptCode, category: row.category, subCategory: row.subCategory,
    name: row.name, title: row.title, refText: row.refText, structureText: row.structureText,
    structureSummary: row.structureSummary, contentFingerprint: `tpl-fp-${row.id}`, platform: '淘宝信息流' as const,
  };
}
function factBasis(id: string) {
  const fact = FACTS.find(item => item.id === id)!;
  return {
    factId: fact.id, title: fact.title, factText: fact.factText, evidenceQuote: `详情页原文：${fact.factText}`,
    detail: fact.detail, limits: fact.limits.map(limit => ({ kind: limit.kind as 'model', text: limit.text })),
    applicableModels: fact.limits.filter(limit => limit.kind === 'model').map(limit => limit.text),
    libraryId: LIB, libraryRevision: 1, evidenceRefs: [{ pageIndex: 0, tileRef: `tile_${fact.id}` }],
    pageIndexes: [0], riskLevel: 'low', evidenceGate: 'passed', source: 'detail' as const, checked: true as const,
  };
}
const AUDIENCES = [
  { id: 'a1', name: '亲子共读家庭', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身去书桌收书怕惊动孩子',
    buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头的动作切入' },
  { id: 'a2', name: '小卧室家庭', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门',
    buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入' },
  { id: 'a3', name: '睡前阅读者', scene: '每晚读几页就睡，书压在被子下，第二天难找', painPoint: '书压在被子下，明晚想续读翻半天',
    buyerQuestion: '书压在被子下，明晚怎么才能一眼找到继续读？', angle: '讲露出封面和伸手取书，不把取走画面当放回' },
];

function candidateOf(factId: string, materialCode = 'M01') {
  return {
    factId, themeId: 'th-bed', requirementId: 'req-put', requirementText: '手从床头置物处放入绘本',
    materialCode, assetId: `asset-${materialCode}`, contentFingerprint: `fp-${materialCode}`, bindingId: `bind-${materialCode}`,
    fileName: `${materialCode}.mp4`, sourceName: `${materialCode}.mp4`, sourcePath: `素材/${materialCode}_床头置物演示.mp4`,
    sourceKind: 'original', sourceHealth: 'ok', sourceAvailable: true, usableInUs: 600_000, usableOutUs: 2_500_000,
    usableRangeOrigin: 'analysis', rangeStatus: 'ok', platforms: ['淘宝信息流'], evidenceVersion: 'ev-1',
    evidenceBindingKey: 'key-1', evidenceMethod: 'vision-1', evidenceFrames: [3, 4], evidenceTimesUs: [900_000, 1_200_000],
    usableEvidenceFrames: [3, 4], usableEvidenceTimesUs: [900_000, 1_200_000], subject: '手', part: '床头',
    direction: '放', observedAction: '把绘本放到床头置物板', result: '绘本在床头', reasons: [], supportReasons: ['画面可见'],
  };
}

let batchSerial = 0;
/** 为批次写入一份“当前输入即最新”的策划文档（只测试夹具，不进生产）。 */
function seedBatch(input: {
  plans: Array<{
    id?: string; audienceId?: string; templateEntryId?: string; scene?: string; painPoint?: string;
    buyerQuestion?: string; angle?: string; primaryFact?: string; selectedFacts?: string[];
    evidenceStatus?: string; candidates?: Array<ReturnType<typeof candidateOf>>;
    boundary?: { canClaimDemo: boolean; needsShoot: boolean; textOnlyNote: string | null; note: string };
    voiceMode?: 'mixed' | 'narration'; howProductSolves?: string; benefit?: string;
  }>;
  copies?: number;
}) {
  batchSerial += 1;
  const batchId = createBatchProduction(db, 'p', `选题写稿-${batchSerial}`, undefined, { planningMode: 'formula' });
  const base = readViralTopicPlanView(db, 'p', batchId);
  const audiences = AUDIENCES.map(aud => ({
    id: aud.id, name: aud.name, source: 'ai' as const, scene: aud.scene, painPoint: aud.painPoint,
    buyerQuestion: aud.buyerQuestion, angle: aud.angle, primaryPointId: 'f1', reasoning: '依据已勾选事实推测',
    uncertainties: [], supportingFactIds: ['f1'], isHypothesis: true as const,
    hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, createdAt: now, updatedAt: now,
  }));
  const plans = input.plans.map((spec, index) => {
    const aud = AUDIENCES.find(item => item.id === (spec.audienceId ?? AUDIENCES[index % AUDIENCES.length]!.id))!;
    const selectedIds = spec.selectedFacts ?? [spec.primaryFact ?? 'f1'];
    const primaryFact = spec.primaryFact ?? selectedIds[0] ?? 'f1';
    const candidates = spec.candidates ?? (spec.evidenceStatus === 'text_only' ? []
      : [candidateOf(primaryFact, `M0${index + 1}`)]);
    const evidenceStatus = spec.evidenceStatus ?? (candidates.length ? 'available' : 'text_only');
    const boundary = spec.boundary ?? (candidates.length
      ? { canClaimDemo: true, needsShoot: false, textOnlyNote: null, note: '已有候选画面' }
      : { canClaimDemo: false, needsShoot: true, textOnlyNote: '本稿只有文字依据，没有已验证实拍演示', note: '只按文字依据说明' });
    const scene = spec.scene ?? aud.scene; const painPoint = spec.painPoint ?? aud.painPoint;
    const buyerQuestion = spec.buyerQuestion ?? aud.buyerQuestion; const angle = spec.angle ?? aud.angle;
    const voiceMode = spec.voiceMode ?? 'mixed';
    return {
      id: spec.id ?? `tp_${batchSerial}_${index + 1}`, createdAt: now, updatedAt: now, source: 'manual' as const,
      editedByOperator: true, locked: false, platform: '淘宝信息流' as const,
      template: templateSnapshot(spec.templateEntryId ?? 'tpl-a'), voiceMode,
      audience: {
        id: aud.id, name: aud.name, origin: 'ai' as const, source: 'ai_auto' as const, isHypothesis: true as const,
        hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, scene: aud.scene, painPoint: aud.painPoint,
        buyerQuestion: aud.buyerQuestion, angle: aud.angle, reasoning: '依据已勾选事实推测', uncertainties: [],
        profileUpdatedAt: now,
      },
      scene, painPoint, buyerQuestion, angle, primaryPointId: primaryFact, auxiliaryPointIds: [],
      selectedFactIds: selectedIds, selectedFacts: selectedIds.map(factBasis),
      howProductSolves: spec.howProductSolves ?? '床头置物板可以把绘本收在伸手可及的位置',
      benefit: spec.benefit ?? '睡前少走一趟书桌，床边更利落',
      footage: [], candidates, evidenceStatus, uncertainties: [],
      boundary, snapshots: {
        libraryId: base.inputs.libraryId, libraryRevision: base.inputs.libraryRevision,
        summaryFingerprint: base.inputs.summaryFingerprint, requirementsFingerprint: base.inputs.requirementsFingerprint,
        materialRevision: base.inputs.materialRevision, materialScopeFingerprint: base.inputs.materialScopeFingerprint,
        inputFingerprint: base.inputs.inputFingerprint,
      }, generation: null,
    };
  });
  const settings = {
    ...defaultViralTopicPlanSettings(),
    platformCounts: { ...defaultViralTopicPlanSettings().platformCounts, '淘宝信息流': Math.max(8, plans.length) },
    copies: input.copies ?? 1, voiceMode: 'mixed' as const,
  };
  const document = {
    version: 'viral-topic-plan-document/1', createdAt: now, updatedAt: now, settings, audiences, plans,
    suggestionRun: null, suggestionCache: [],
  };
  db.prepare(`INSERT INTO live_mixcut_viral_topic_plans (projectId,batchId,revision,documentJson,createdAt,updatedAt)
    VALUES ('p',?,1,?,?,?)`).run(batchId, JSON.stringify(document), now, now);
  return batchId;
}

// ---------------------------------------------------------------------------
// 假文本模型（按请求 topicPlan 字段生成不同正文，测试夹具，仅测试使用）
// ---------------------------------------------------------------------------
const STYLE_ANALYSIS = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };

function goodDraftFromPrompt(prompt: Record<string, any>) {
  const t = prompt.topicPlan!;
  const sceneText = String(t.scene).replace(/[^\u4e00-\u9fff]/g, '');
  const tail = sceneText.slice(-2);
  const sceneAnchor = sceneText.slice(-4);
  const title = sceneText.slice(0, 10);
  const segments = [
    { label: '钩子', text: `${t.scene}。`, refs: [] },
    { label: '痛点', text: `${t.painPoint}。`, refs: [] },
    { label: '卖点', text: `${sceneAnchor}时床头置物板可放绘本。`, refs: [1] },
    { label: '逼单', text: `点下方链接看看${tail}。`, refs: [] },
  ];
  const expanded = segments.map(segment => ({
    ...segment,
    evidenceRefs: segment.refs.length ? [1] : [],
    actionRefs: [],
  }));
  return {
    title,
    coverTitleParts: { primary: t.primaryPointTitle, secondary: '床头好收纳' },
    note: `围绕「${t.audience.name}」的场景写了回答；保留模板结构。`,
    buyerQuestion: { id: prompt.buyerQuestion.id, text: prompt.buyerQuestion.text },
    ending: { type: 'cta', text: expanded.at(-1)!.text },
    segments: expanded,
  };
}

interface ModelOptions {
  draft?: (payload: Record<string, any>, state: { draftCalls: number; repairCalls: number }) => unknown | Promise<unknown>;
  repair?: (payload: Record<string, any>, state: { draftCalls: number; repairCalls: number }) => unknown | Promise<unknown>;
}
function makeModel(options: ModelOptions = {}) {
  const calls: Array<{ kind: string; payload: Record<string, any> }> = [];
  const state = { draftCalls: 0, repairCalls: 0 };
  const model = {
    id: 'fake-topic-model', name: '假选题写稿模型', model: 'fake-topic/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, any>;
      const kind = String(payload.kind ?? '').replace(/^viral_/, '');
      calls.push({ kind, payload });
      if (kind === 'template_analysis') return STYLE_ANALYSIS;
      if (kind === 'point_filter') {
        const count = Array.isArray(payload.sellingPoints) ? payload.sellingPoints.length : 1;
        return { keep: Array.from({ length: count }, (_, index) => index + 1) };
      }
      if (kind === 'draft') {
        state.draftCalls += 1;
        return options.draft ? await options.draft(payload, state) : goodDraftFromPrompt(payload);
      }
      if (kind === 'repair') {
        state.repairCalls += 1;
        return options.repair ? await options.repair(payload, state) : payload.currentDraft;
      }
      throw new Error(`未知假模型任务：${kind}`);
    },
  };
  return { model: model as any, calls, state };
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ===========================================================================
// 1. 三人群同一模板同一主卖点：真实请求携带冻结策划依据，三稿真正不同
// ===========================================================================
{
  const batchId = seedBatch({ plans: AUDIENCES.map(aud => ({ audienceId: aud.id, templateEntryId: 'tpl-a', selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  assert.equal(view.plans.length, 3);
  assert(view.plans.every(plan => !plan.stale), `策划应是最新：${JSON.stringify(view.plans.map(p => p.staleReasons))}`);
  assert(view.plans.every(plan => plan.evidenceStatus === 'available'));
  const { model, calls } = makeModel();
  const overview = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model', mode: 'append',
  }, model);
  assert.equal(overview.run?.state, 'completed', JSON.stringify(overview.plans.map(plan => [plan.state, plan.errorMessage])));
  assert.equal(overview.counts.ready, 3, JSON.stringify(overview.plans.map(plan => [plan.copyIndex, plan.state, plan.errorMessage])));
  assert.equal(overview.plans.length, 3);
  const drafts = calls.filter(call => call.kind === 'draft');
  assert.equal(drafts.length, 3, '三条计划各一次首稿');
  assert.equal(calls.some(call => call.kind === 'draft_refetch'), false);
  assert.equal(calls.some(call => call.kind === 'repair'), false, '正常首稿不触发修补');
  assert.equal(calls.filter(call => call.kind === 'template_analysis').length, 1, '同模板拆解只调用一次');
  const frozenPayloads = drafts.map(call => call.payload);
  const first = frozenPayloads[0]!;
  assert.equal(first.kind, 'viral_draft');
  assert.equal(first.topicPlan.planId, view.plans[0]!.id);
  assert.equal(first.topicPlan.scene, AUDIENCES[0]!.scene);
  assert.equal(first.topicPlan.painPoint, AUDIENCES[0]!.painPoint);
  assert.equal(first.topicPlan.buyerQuestion, AUDIENCES[0]!.buyerQuestion);
  assert.equal(first.topicPlan.angle, AUDIENCES[0]!.angle);
  assert.equal(first.topicPlan.howProductSolves, view.plans[0]!.howProductSolves);
  assert.equal(first.topicPlan.benefit, view.plans[0]!.benefit);
  assert.equal(first.topicPlan.audience.name, AUDIENCES[0]!.name);
  assert.equal(first.topicPlan.audience.isHypothesis, true);
  assert.equal(first.topicPlan.voiceMode, 'mixed');
  assert.equal(first.topicPlan.voiceModeLabel, '原声＋配音');
  assert.equal(first.topicPlan.copies, 1);
  assert.equal(first.topicPlan.primaryPointTitle, '床头置物');
  assert.equal(first.topicPlan.primaryPointId, 'f1');
  assert.equal(first.topicPlan.facts[0].factText, '床头置物板可放绘本');
  assert.equal(first.topicPlan.facts[0].evidenceQuote, '详情页原文：床头置物板可放绘本');
  assert.deepEqual(first.topicPlan.facts[0].limits, [{ kind: 'model', text: '仅适用云朵款' }]);
  assert.deepEqual(first.topicPlan.facts[0].evidenceRefs, [{ pageIndex: 0, tileRef: 'tile_f1' }]);
  assert.equal(first.topicPlan.candidates[0].materialCode, 'M01');
  assert.equal(first.topicPlan.candidates[0].observedAction, '把绘本放到床头置物板');
  assert.equal(first.buyerQuestion.text, AUDIENCES[0]!.buyerQuestion);
  assert.equal(first.evidenceRefs[0].factText, '床头置物板可放绘本');
  assert.deepEqual(first.evidenceRefs[0].limits, [{ kind: 'model', text: '仅适用云朵款' }]);
  assert.equal(first.candidateActions[0].materialCode, 'M01');
  assert.equal(first.template.structure, '钩子>痛点>卖点>逼单');
  assert.equal(first.template.refText.includes('先问：睡前书往哪儿放'), true);
  // 未选事实/未勾选事实不进入真实请求正文依据
  const draftPayloadJson = JSON.stringify(drafts.map(call => call.payload));
  assert.equal(draftPayloadJson.includes('胡桃楸木'), false, '未选中的已勾选事实不进入本条请求');
  assert.equal(draftPayloadJson.includes('床架采用胡桃楸木'), false);
  assert.equal(draftPayloadJson.includes('承重 500 斤'), false, '未勾选事实不进入请求');
  assert.equal(draftPayloadJson.includes('云栖款'), false, '不适用款事实不进入请求');
  assert.equal(draftPayloadJson.includes('bodyText'), false, '点击前无预生成正文');
  // 三人群场景/痛点/问题/角度进入各自真实请求（不是只换称呼）
  assert.deepEqual(new Set(frozenPayloads.map(payload => payload.topicPlan.scene)).size, 3);
  assert.deepEqual(new Set(frozenPayloads.map(payload => payload.topicPlan.buyerQuestion)).size, 3);
  // 落库三稿不同，且分别回答了各自场景的问题
  const review = readViralDraftReview(db, 'p', batchId);
  assert.equal(review.source, 'topic-plan');
  assert.equal(review.scripts.length, 3);
  const texts = review.scripts.map(script => script.bodyText);
  assert.equal(new Set(texts).size, 3, '三稿正文必须真正不同');
  const byPlan = new Map(overview.plans.map(plan => [plan.planId!, scriptOf(review, plan.copyIndex)]));
  for (const [index, aud] of AUDIENCES.entries()) {
    const text = overview.plans[index]!.bodyText;
    assert(text.includes(aud.scene), `第 ${index + 1} 条应写到本题场景`);
    assert(text.includes('床头置物板可放绘本'), '引用事实原文回答');
    assert.equal(/一定不吵醒|实测|保证/.test(text), false);
    assert.equal(overview.plans[index]!.warnings.some(warning => /unproven_promise|unverified_demo|flat_spec|duplicate_copy/.test(warning.code)), false,
      `正常稿不误报：${JSON.stringify(overview.plans[index]!.warnings)}`);
  }
  assert.equal(byPlan.size, 3);
  // 进度逐计划信息
  for (const plan of overview.plans) {
    assert.equal(plan.state, 'ready');
    assert.equal(plan.attempts, 1);
    assert.equal(plan.maxCalls, 6);
    assert.equal(plan.callCount, 1, '首稿 1 次调用');
    assert.equal((plan.snapshot?.plan.buyerQuestion ?? '').length > 0, true, '审稿依据可读冻结快照');
  }
  // 重载/轮询恢复：不再调用模型/不新建运行
  const again = readViralTopicWriteOverview(db, 'p', batchId);
  assert.equal(again.run?.id, overview.run?.id);
  assert.equal(again.counts.ready, 3);
  assert.equal(calls.filter(call => call.kind === 'draft').length, 3);
}

function scriptOf(review: ReturnType<typeof readViralDraftReview>, copyIndex: number) {
  const script = review.scripts.find(row => row.copyIndex === copyIndex);
  assert(script, `应有第 ${copyIndex} 条`);
  return script;
}

// ===========================================================================
// 2. 只换称呼/开头其余雷同：被真实 writer 判重 → 修补一次 → 仍雷同则失败并给具体位置
// ===========================================================================
{
  const batchId = seedBatch({ plans: [AUDIENCES[0]!, AUDIENCES[1]!].map(aud => ({
    audienceId: aud.id, selectedFacts: ['f1'], scene: aud.scene, painPoint: aud.painPoint,
    buyerQuestion: aud.buyerQuestion, angle: aud.angle,
  })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  const { model, state, calls } = makeModel({
    draft: payload => {
      // 第二条只替换人群称呼/开头，其余段落与第一条完全相同
      if (payload.topicPlan.audience.id === 'a2') {
        const firstScene = AUDIENCES[0]!.scene;
        const firstSceneText = firstScene.replace(/[^\u4e00-\u9fff]/g, '');
        const tail = firstSceneText.slice(-2);
        const sceneAnchor = firstSceneText.slice(-4);
        const cta = `点下方链接看看${tail}。`;
        return {
          title: '小卧室床头收纳',
          coverTitleParts: { primary: '床头置物', secondary: '床边好收纳' },
          note: '照搬第一条只换开头',
          buyerQuestion: { id: payload.buyerQuestion.id, text: payload.buyerQuestion.text },
          ending: { type: 'cta', text: cta },
          segments: [
            { label: '钩子', text: '小卧室家庭也怕床头这堆书乱。', refs: [], evidenceRefs: [], actionRefs: [] },
            { label: '痛点', text: `${AUDIENCES[0]!.painPoint}。`, refs: [], evidenceRefs: [], actionRefs: [] },
            { label: '卖点', text: `${sceneAnchor}时床头置物板可放绘本。`, refs: [1], evidenceRefs: [1], actionRefs: [] },
            { label: '逼单', text: cta, refs: [], evidenceRefs: [], actionRefs: [] },
          ],
        };
      }
      return goodDraftFromPrompt(payload);
    },
    repair: payload => payload.currentDraft,
  });
  // 依次写：先 a1 完成，再 a2 与已有 a1 雷同（避免并发顺序不确定）
  const first = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: [view.plans[0]!.id], providerId: 'fake-topic-model', mode: 'append',
  }, model);
  assert.equal(first.run?.state, 'completed');
  const second = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: [view.plans[1]!.id], providerId: 'fake-topic-model', mode: 'append',
  }, model);
  // 已保留的第 1 条让运行是「部分成功」；失败的第 2 条单独可重试。
  assert.equal(second.run?.state, 'completed', JSON.stringify(second.plans.map(plan => [plan.state, plan.planId, plan.errorMessage])));
  assert.equal(second.counts.plansFailed, 1);
  assert.equal(second.counts.plansReady, 1);
  const failed = second.plans.find(plan => plan.planId === view.plans[1]!.id)!;
  assert.equal(failed.state, 'failed');
  assert.match(failed.errorMessage ?? '', /高度雷同/);
  assert.match(failed.errorMessage ?? '', /第 \d+ 句|整体与/);
  assert.match(failed.errorMessage ?? '', /称呼|开头/);
  assert(state.repairCalls >= 1, '命中雷同应先做一次局部修补');
  const repairs = calls.filter(call => call.kind === 'repair');
  assert.equal(repairs.length, 1, '最多一次局部修补，不串行全文重写');
  const repairPayload = repairs[0]!.payload;
  assert.equal(repairPayload.issues[0].code, 'duplicate_copy');
  assert.match(JSON.stringify(repairPayload.issues), /高度雷同/);
  assert.match(JSON.stringify(repairPayload.issues), /第 \d+ 句|整体与/);
  assert(repairPayload.topicPlan, '修补请求同样带本题策划');
  assert.equal(calls.some(call => ['humanize', 'smooth', 'rewrite'].includes(call.kind)), false, '不增加串行全文重写');
}

// ===========================================================================
// 3. 虚构效果（一定不吵醒/实测）、未验证演示、平铺规格：有具体提示与位置
// ===========================================================================
{
  // 3a 承诺未证效果 + 实测口吻：阻断 → 修补一次 → 仍不改判失败（带段/句位置）
  const batchA = seedBatch({ plans: [{ ...AUDIENCES[0]!, selectedFacts: ['f1'] }] });
  const viewA = readViralTopicPlanView(db, 'p', batchA);
  const promised = (payload: Record<string, any>) => ({
    title: '孩子睡着不吵醒', coverTitleParts: { primary: '床头置物', secondary: '就近收书' },
    note: '承诺效果', buyerQuestion: { id: payload.buyerQuestion.id, text: payload.buyerQuestion.text },
    ending: { type: 'cta', text: '点下方链接看看。' },
    segments: [
      { label: '钩子', text: '孩子刚睡着，手里还攥着绘本。', refs: [], evidenceRefs: [], actionRefs: [] },
      { label: '痛点', text: '起身去书桌收书怕惊动孩子，床头置物板可放绘本。', refs: [1], evidenceRefs: [1], actionRefs: [] },
      { label: '卖点', text: '床头置物板可放绘本，实测一定不吵醒孩子。', refs: [1], evidenceRefs: [1], actionRefs: [] },
      { label: '逼单', text: '点下方链接看看。', refs: [], evidenceRefs: [], actionRefs: [] },
    ],
  });
  const modelA = makeModel({ draft: promised, repair: payload => payload.currentDraft });
  const resultA = await startViralTopicWriteRun(db, 'p', batchA, {
    expectedRevision: viewA.revision, planIds: [viewA.plans[0]!.id], providerId: 'fake-topic-model',
  }, modelA.model);
  assert.equal(resultA.run?.state, 'failed');
  const errorMsg = resultA.plans[0]!.errorMessage ?? '';
  assert.match(errorMsg, /(一定不吵醒|实测)/, errorMsg);
  assert.match(errorMsg, /第 \d+ 段/, errorMsg);
  assert(modelA.state.repairCalls === 1, '阻断问题最多修补一次');
  assert.equal(resultA.counts.ready, 0);
  // 撤销/失败保留：没有丢任何旧稿（此批本来无稿）

  // 3b 平铺规格：修补一次仍在 → 黄标提示带位置，不判失败
  const batchB = seedBatch({ plans: [{ ...AUDIENCES[0]!, selectedFacts: ['f1', 'f5'], scene: '周末午后整理卧室', painPoint: '小物散落在床边', buyerQuestion: '床边小物怎么收？', angle: '从规格讲起' }] });
  const viewB = readViralTopicPlanView(db, 'p', batchB);
  const flatDraft = (payload: Record<string, any>) => ({
    title: '规格摆一排', coverTitleParts: { primary: '床头规格', secondary: '看参数' },
    note: '平铺规格', buyerQuestion: { id: payload.buyerQuestion.id, text: payload.buyerQuestion.text },
    ending: { type: 'cta', text: '点下方链接看看。' },
    segments: [
      { label: '卖点', text: '皮面厚 1.2 毫米，靠背高 97 厘米。', refs: [2], evidenceRefs: [2], actionRefs: [] },
      { label: '卖点', text: '床头置物板可放绘本，皮面厚 1.2 毫米。', refs: [1, 2], evidenceRefs: [1, 2], actionRefs: [] },
      { label: '逼单', text: '点下方链接看看。', refs: [], evidenceRefs: [], actionRefs: [] },
    ],
  });
  const modelB = makeModel({ draft: flatDraft, repair: payload => payload.currentDraft });
  const resultB = await startViralTopicWriteRun(db, 'p', batchB, {
    expectedRevision: viewB.revision, planIds: [viewB.plans[0]!.id], providerId: 'fake-topic-model',
  }, modelB.model);
  const flatPlan = resultB.plans[0]!;
  assert.equal(flatPlan.state, 'ready', JSON.stringify(flatPlan.errorMessage));
  assert.equal(modelB.state.repairCalls, 1, '平铺规格进一次局部修补');
  const flatWarning = flatPlan.warnings.find(warning => warning.code === 'flat_spec');
  assert(flatWarning, `应有平铺规格黄标：${JSON.stringify(flatPlan.warnings)}`);
  assert.match(flatWarning.message, /只平铺规格/);
  assert.match(flatWarning.message, /第 \d+(?:、\d+)* 段/);
  assert.match(flatWarning.message, /场景|痛点/);

  // 3c 未验证演示（boundary.canClaimDemo=false）：写“实拍演示”被阻断，改写后通过
  const batchC = seedBatch({ plans: [{
    ...AUDIENCES[1]!, selectedFacts: ['f1'], evidenceStatus: 'text_only', candidates: [],
    boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '本稿只有文字依据，没有已验证实拍演示', note: '只按文字依据说明' },
  }] });
  const viewC = readViralTopicPlanView(db, 'p', batchC);
  const modelC = makeModel({
    draft: payload => {
      const base = goodDraftFromPrompt(payload);
      return { ...base, segments: base.segments.map((segment: any, index: number) => index === 2
        ? { ...segment, text: '实拍演示：床头置物板可放绘本。' } : segment) };
    },
    repair: payload => {
      // 修补后改成文字依据（不写实拍演示）
      const t = payload.topicPlan;
      return {
        title: '小卧室床头收纳', coverTitleParts: { primary: '床头置物', secondary: '床边好收纳' },
        note: '改为文字描述', buyerQuestion: { id: payload.buyerQuestion.id, text: payload.buyerQuestion.text },
        ending: { type: 'cta', text: '点下方链接看看。' },
        segments: [
          { label: '钩子', text: `${t.scene}。`, refs: [], evidenceRefs: [], actionRefs: [] },
          { label: '痛点', text: `${t.painPoint}。`, refs: [], evidenceRefs: [], actionRefs: [] },
          { label: '卖点', text: `详情页写明：${t.facts[0].factText}。`, refs: [1], evidenceRefs: [1], actionRefs: [] },
          { label: '逼单', text: '点下方链接看看。', refs: [], evidenceRefs: [], actionRefs: [] },
        ],
      };
    },
  });
  const resultC = await startViralTopicWriteRun(db, 'p', batchC, {
    expectedRevision: viewC.revision, planIds: [viewC.plans[0]!.id], providerId: 'fake-topic-model',
  }, modelC.model);
  assert.equal(resultC.run?.state, 'completed', JSON.stringify(resultC.plans.map(p => [p.state, p.errorMessage])));
  assert.equal(modelC.state.repairCalls, 1, '未验证演示先修补一次');
  const repairIssues = JSON.stringify(modelC.calls.find(call => call.kind === 'repair')!.payload.issues);
  assert.match(repairIssues, /unverified_demo/);
  assert.match(repairIssues, /实拍演示/);
  assert.match(repairIssues, /第 \d+ 段/);
}

// ===========================================================================
// 4. 部分成功可先审成功稿、只重试失败项；全失败可重试；取消保留成功稿；重复/同输入不重复计费
// ===========================================================================
{
  const batchId = seedBatch({ plans: AUDIENCES.map(aud => ({ audienceId: aud.id, selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  let failFor: string | null = 'a2';
  const model1 = makeModel({
    draft: payload => {
      if (payload.topicPlan.audience.id === failFor) throw new Error('假上游超时');
      return goodDraftFromPrompt(payload);
    },
  });
  const partial = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, model1.model);
  assert.equal(partial.run?.state, 'completed', '部分成功也是完成态');
  assert.equal(partial.counts.plansReady, 2);
  assert.equal(partial.counts.plansFailed, 1);
  const failedPlan = partial.plans.find(plan => plan.state === 'failed')!;
  assert.equal(failedPlan.planId, view.plans[1]!.id);
  assert(failedPlan.errorMessage, '失败原因可见');
  const readyBefore = partial.plans.filter(plan => plan.state === 'ready');
  const beforeScripts = readViralDraftReview(db, 'p', batchId).scripts;
  const readyTexts = new Map(beforeScripts.map(script => [script.copyIndex, { text: script.bodyText, updatedAt: script.updatedAt }]));
  // 重试已完成条应拒绝（避免覆盖人工/重复计费）
  await assert.rejects(
    retryViralTopicWriteCopy(db, 'p', batchId, { runId: partial.run!.id, copyIndex: readyBefore[0]!.copyIndex },
      makeModel().model),
    /已经写好|不需要重试|重写本条/,
  );
  // 只重试失败项
  failFor = null;
  const callsBeforeRetry = model1.calls.filter(call => call.kind === 'draft').length;
  const afterRetry = await retryViralTopicWriteCopy(db, 'p', batchId,
    { runId: partial.run!.id, copyIndex: failedPlan.copyIndex }, model1.model);
  assert.equal(afterRetry.run?.state, 'completed');
  assert.equal(afterRetry.counts.ready, 3);
  assert.equal(afterRetry.plans.every(plan => plan.state === 'ready'), true);
  const draftCalls = model1.calls.filter(call => call.kind === 'draft').slice(callsBeforeRetry);
  assert.equal(draftCalls.length, 1, '只对失败的那一条调用一次首稿');
  assert.equal(draftCalls[0]!.payload.topicPlan.audience.id, 'a2');
  const afterScripts = readViralDraftReview(db, 'p', batchId).scripts;
  for (const plan of readyBefore) {
    const script = afterScripts.find(row => row.copyIndex === plan.copyIndex)!;
    assert.equal(script.bodyText, readyTexts.get(plan.copyIndex)!.text, '成功稿原文保留');
    assert.equal(script.updatedAt, readyTexts.get(plan.copyIndex)!.updatedAt, '成功稿时间戳不被重试改写');
  }
  // 同一输入再次发起：相同输入已完成不重复计费，不新建运行
  const draftsBeforeRepeat = model1.calls.filter(call => call.kind === 'draft').length;
  const repeated = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, model1.model);
  assert.equal(repeated.reused, true);
  assert.equal(repeated.started, false);
  assert.equal(repeated.run?.id, partial.run!.id, '不新建运行、不重写完成稿');
  assert.equal(model1.calls.filter(call => call.kind === 'draft').length, draftsBeforeRepeat, '不重复请求模型');
  assert.match(repeated.notice ?? '', /未重复请求模型/);
  fs.writeFileSync(path.join(root, 'partial.json'), JSON.stringify({ runId: partial.run!.id }));
}

{
  // 全失败 → failed 态保留可重试；重试全部失败项补齐
  const batchId = seedBatch({ plans: AUDIENCES.slice(0, 2).map(aud => ({ audienceId: aud.id, selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  let broken = true;
  const model = makeModel({ draft: payload => {
    if (broken) throw new Error('假上游一次全失败');
    return goodDraftFromPrompt(payload);
  } });
  const allFailed = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, model.model);
  assert.equal(allFailed.run?.state, 'failed');
  assert.equal(allFailed.counts.ready, 0);
  assert.equal(allFailed.counts.plansFailed, 2);
  assert.equal(allFailed.errors.length, 2);
  assert(allFailed.plans.every(plan => plan.state === 'failed' && plan.errorMessage));
  broken = false;
  const retried = await retryFailedViralTopicWrites(db, 'p', batchId, { runId: allFailed.run!.id }, model.model);
  assert.equal(retried.run?.state, 'completed');
  assert.equal(retried.counts.ready, 2);
  assert.equal(retried.plans.every(plan => plan.state === 'ready'), true);
}

{
  // 取消：正在写的那条回到排队，已写好保留；继续只补没写完的
  const batchId = seedBatch({ plans: AUDIENCES.slice(0, 2).map(aud => ({ audienceId: aud.id, selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  let releaseHang: (() => void) | null = null;
  let calls = 0;
  const slowModel = {
    id: 'fake-topic-model', name: '假选题写稿模型', model: 'fake-topic/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, any>;
      const slowKind = String(payload.kind ?? '').replace(/^viral_/, '');
      if (slowKind === 'template_analysis') return STYLE_ANALYSIS;
      if (slowKind === 'point_filter') return { keep: [1] };
      if (slowKind === 'draft') {
        calls += 1;
        if (calls === 2) {
          await new Promise<void>(resolve => { releaseHang = resolve; });
          // 被取消后仍返回，但不应写库
        }
        return goodDraftFromPrompt(payload);
      }
      return payload.currentDraft;
    },
  } as any;
  const running = startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, slowModel);
  // 等第二个 draft 进入挂起（并发 2：两条同时开始）
  for (let i = 0; i < 200 && !releaseHang; i += 1) await sleep(20);
  const progress = readViralTopicWriteOverview(db, 'p', batchId);
  assert.equal(progress.run?.state, 'running');
  assert(progress.plans.some(plan => plan.state === 'writing'));
  cancelViralTopicWriteRun(db, 'p', batchId, { runId: progress.run!.id });
  (releaseHang as (() => void) | null)?.();
  const settled = await running;
  assert.equal(settled.run?.state, 'cancelled', JSON.stringify(settled.run));
  assert(settled.counts.ready >= 1, '已写好的保留');
  assert(settled.counts.queued >= 1, '没写完的回到排队');
  assert.equal(calls, 2, '取消不重发');
  const readyBefore = settled.plans.filter(plan => plan.state === 'ready');
  const afterContinue = await continueViralTopicWriteRun(db, 'p', batchId, { runId: settled.run!.id },
    makeModel().model);
  assert.equal(afterContinue.run?.state, 'completed');
  assert.equal(afterContinue.counts.ready, 2);
  for (const plan of readyBefore) {
    assert.equal(afterContinue.plans.find(item => item.copyIndex === plan.copyIndex)?.bodyText, plan.bodyText,
      '继续不重写已成功稿');
  }
}

// ===========================================================================
// 5. 改策划后的覆盖范围：改单条只影响该计划新稿；不覆盖手改稿除非明确确认；取消/失败保留旧稿
// ===========================================================================
{
  const batchId = seedBatch({ plans: [AUDIENCES[0]!, AUDIENCES[1]!, AUDIENCES[2]!].map(aud => ({ audienceId: aud.id, selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  const model = makeModel();
  const initial = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, model.model);
  assert.equal(initial.counts.ready, 3);
  const initialScripts = readViralDraftReview(db, 'p', batchId).scripts;
  // 人工修改第 1 条（标题 + 正文 + 换行）
  const firstScript = initialScripts.find(script => script.copyIndex === 1)!;
  const manualText = '孩子刚睡着，手里还攥着绘本。\n\n床头置物板可放绘本，放进床头置物板就能顺手收好。\n点下方链接看看。';
  const edited = editViralDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: firstScript.id, expectedUpdatedAt: firstScript.updatedAt,
    text: manualText, title: '亲子床头收纳手改标题',
  });
  const editedScript = edited.scripts.find(script => script.id === firstScript.id)!;
  assert.equal(editedScript.title, '亲子床头收纳手改标题');
  assert.equal(editedScript.bodyText, manualText);
  assert.equal(editedScript.manualEdited, true);
  // 改第 2 条计划场景（模拟回准备脚本修改单条）
  const row = db.prepare('SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?').get('p', batchId) as { documentJson: string };
  const doc = JSON.parse(row.documentJson);
  doc.plans[1].scene = '合租房间只有一张床，床边没有床头柜台面';
  doc.plans[1].painPoint = '睡前手机和小物只能堆在床上';
  doc.revision = undefined;
  db.prepare('UPDATE live_mixcut_viral_topic_plans SET revision=revision+1, documentJson=?, updatedAt=? WHERE projectId=? AND batchId=?')
    .run(JSON.stringify(doc), new Date().toISOString(), 'p', batchId);
  const view2 = readViralTopicPlanView(db, 'p', batchId);
  const draftCallsBefore = model.calls.filter(call => call.kind === 'draft').length;
  // append 同输入：只给“快照变了的第 2 条”追加新稿；已完成且同输入的第 1(手改)/3 条跳过不计费
  const updated = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view2.revision, planIds: view2.plans.map(plan => plan.id), providerId: 'fake-topic-model', mode: 'append',
  }, model.model);
  assert.equal(updated.started, true);
  assert.equal(updated.run?.state, 'completed', JSON.stringify(updated.plans.map(p => [p.state, p.errorMessage])));
  const newDrafts = model.calls.filter(call => call.kind === 'draft').slice(draftCallsBefore);
  assert.equal(newDrafts.length, 1, '只有改过的那条计划产生新写稿请求');
  assert.equal(newDrafts[0]!.payload.topicPlan.buyerQuestion, AUDIENCES[1]!.buyerQuestion);
  assert.equal(newDrafts[0]!.payload.topicPlan.scene, '合租房间只有一张床，床边没有床头柜台面');
  const afterUpdate = readViralDraftReview(db, 'p', batchId).scripts;
  assert.equal(afterUpdate.some(script => script.copyIndex === 1 && script.bodyText === manualText
    && script.title === '亲子床头收纳手改标题' && script.manualEdited), true, '手改稿保留（内容/标题/人工标记）');
  assert.equal(afterUpdate.filter(script => script.copyIndex === 3).length, 1);
  assert.equal(afterUpdate.filter(script => script.copyIndex === 1).length, 1, '第 1 条不因改别的计划被重置');
  assert.equal(afterUpdate.filter(script => script.copyIndex === 4).length, 1, '仅第 2 条新增一条稿');
  // 旧的第 2 条（旧场景）仍保留；改后的第 2 条新增为第 4 条
  assert.equal(afterUpdate.filter(script => script.copyIndex === 2).length, 1, '旧第 2 条原稿保留');
  assert.equal(updated.plans.filter(plan => plan.planId === view2.plans[1]!.id).length, 2, '同一计划新旧两稿都在');
  const carried = afterUpdate.find(script => script.copyIndex === 1)!;
  const carriedModel = makeModel();
  await rewriteViralTopicDraft(db, 'p', batchId, {
    runId: updated.run!.id, scriptId: carried.id, expectedUpdatedAt: carried.updatedAt,
  }, carriedModel.model);
  assert.equal(carriedModel.calls.find(call => call.kind === 'draft')?.payload.topicPlan.scene, AUDIENCES[0]!.scene);
  const rewritten = readViralDraftReview(db, 'p', batchId).scripts.find(row => row.id === carried.id)!;
  undoViralTopicDraftRewrite(db, 'p', batchId, {
    runId: updated.run!.id, scriptId: rewritten.id, expectedUpdatedAt: rewritten.updatedAt,
  });
  // replace 覆盖范围：未确认 → 409，且旧稿未动
  const view3 = readViralTopicPlanView(db, 'p', batchId);
  const beforeReplaceConflict = readViralDraftReview(db, 'p', batchId).scripts;
  await assert.rejects(
    startViralTopicWriteRun(db, 'p', batchId, {
      expectedRevision: view3.revision, planIds: view3.plans.map(plan => plan.id), providerId: 'fake-topic-model', mode: 'replace',
    }, model.model),
    /覆盖所选计划的已有稿需要确认/,
  );
  assert.deepEqual(readViralDraftReview(db, 'p', batchId).scripts.map(s => s.id), beforeReplaceConflict.map(s => s.id), '未确认不得覆盖/改旧稿');
  // 确认覆盖但手改稿未单独确认 → 409 并明确提示人工修改
  await assert.rejects(
    startViralTopicWriteRun(db, 'p', batchId, {
      expectedRevision: view3.revision, planIds: view3.plans.map(plan => plan.id), providerId: 'fake-topic-model',
      mode: 'replace', confirmOverwrite: true,
    }, model.model),
    /人工修改/,
  );
  // 全部确认：覆盖后手改稿被替换为确认后的新稿（旧稿保留为 deleted 行）
  const replaced = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view3.revision, planIds: view3.plans.map(plan => plan.id), providerId: 'fake-topic-model',
    mode: 'replace', confirmOverwrite: true, confirmManualOverwrite: true,
  }, model.model);
  assert.equal(replaced.run?.state, 'completed', JSON.stringify(replaced.plans.map(p => [p.state, p.errorMessage])));
  assert.equal(replaced.counts.ready, 3, `覆盖后仅新稿可见：${JSON.stringify(replaced.plans.map(plan => [plan.copyIndex, plan.planId, plan.state, plan.carried, plan.errorMessage, plan.bodyText.slice(0, 24)]))}`);
}

// ===========================================================================
// 仅加份数不再计费。覆盖失败后重试不能删除期间的人工修订。
{
  const batchId = seedBatch({ plans: [{ audienceId: AUDIENCES[0]!.id, selectedFacts: ['f1'] }] });
  const input = () => {
    const view = readViralTopicPlanView(db, 'p', batchId);
    return { expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model' };
  };
  const model = makeModel();
  await startViralTopicWriteRun(db, 'p', batchId, input(), model.model);
  const before = model.calls.length;
  db.prepare(`UPDATE live_mixcut_viral_topic_plans SET documentJson=json_set(documentJson,'$.settings.copies',2),
    revision=revision+1 WHERE batchId=?`).run(batchId);
  const expanded = await startViralTopicWriteRun(db, 'p', batchId, input(), model.model);
  assert.equal(expanded.plans[0]?.copies, 2);
  assert.equal(model.calls.length, before);
  const failed = await startViralTopicWriteRun(db, 'p', batchId, {
    ...input(), mode: 'replace', confirmOverwrite: true,
  }, makeModel({ draft() { throw new Error('本次写稿失败'); } }).model);
  assert.equal(failed.counts.failed, 1);
  const old = readViralDraftReview(db, 'p', batchId).scripts.find(script => script.status === 'ready')!;
  editViralDraft(db, 'p', batchId, { runId: failed.run!.id, scriptId: old.id, expectedUpdatedAt: old.updatedAt,
    text: old.bodyText, title: '重试前人工改标题' });
  const retried = await retryFailedViralTopicWrites(db, 'p', batchId, { runId: failed.run!.id }, model.model);
  assert.equal(retried.counts.failed, 1);
  assert.match(retried.plans.find(plan => plan.state === 'failed')!.errorMessage!, /旧稿已更新/);
  assert.equal(readViralDraftReview(db, 'p', batchId).scripts.find(row => row.id === old.id)?.title, '重试前人工改标题');
  assert.equal(model.calls.length, before);
}

// 草稿设置只保存勾选和制作参数，不能在脚本确认前写出编号公式。
{
  const batchId = seedBatch({ plans: [{ audienceId: AUDIENCES[0]!.id, selectedFacts: ['f1'] }] });
  const model = makeModel();
  const view = readViralTopicPlanView(db, 'p', batchId);
  const input = { expectedRevision: view.revision, planIds: [view.plans[0]!.id], providerId: model.model.id };
  const written = await startViralTopicWriteRun(db, 'p', batchId, input, model.model);
  const script = readViralDraftReview(db, 'p', batchId).scripts[0]!;
  const { readDraftSettings, saveDraftSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const production = defaultFormulaProductionSettings();
  const args = {
    runId: written.run!.id, expectedInputRevision: readFormulaSettings(db, 'p', batchId).inputRevision,
    expectedDraftRevision: 0, updatedAtById: { [script.id]: script.updatedAt },
    settings: { selections: [{ key: script.id, copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production },
  };
  const count = model.calls.length;
  const saved = await saveDraftSettings(db, 'p', batchId, args);
  assert.equal(saved.draft?.revision, 1);
  assert.equal(saved.scriptsSessionId, null);
  assert.deepEqual(readDraftSettings(db, 'p', batchId)?.settings.selections, args.settings.selections);
  assert.deepEqual(readViralDraftReview(db, 'p', batchId).savedDraftIds, args.updatedAtById);
  await assert.rejects(saveDraftSettings(db, 'p', batchId, args), /已更新/);
  await assert.rejects(saveDraftSettings(db, 'p', batchId, { ...args, expectedDraftRevision: 1, updatedAtById: {} }), /脚本已更新/);
  const { createBatchProductionVersion } = await import('../lib/live-mixcut/versions.ts');
  const versionId = createBatchProductionVersion(db, batchId, { copyCount: 1 });
  db.prepare("UPDATE live_mixcut_production_versions SET inputState='frozen', frozenAt=? WHERE id=?").run(now, versionId);
  await assert.rejects(startViralTopicWriteRun(db, 'p', batchId, input, model.model), /冻结/);
  await assert.rejects(rewriteViralTopicDraft(db, 'p', batchId, {
    runId: written.run!.id, scriptId: script.id, expectedUpdatedAt: script.updatedAt,
  }, model.model), /冻结/);
  assert.equal(model.calls.length, count, '只保存、修订冲突和冻结批次均不得调用模型');
}

// 6. 单条重写/撤销/持久化/乐观锁/失败保留旧稿；人工标题编辑与空/冲突保护
// ===========================================================================
{
  const batchId = seedBatch({ plans: [AUDIENCES[0]!, AUDIENCES[2]!].map(aud => ({ audienceId: aud.id, selectedFacts: ['f1'] })) });
  const view = readViralTopicPlanView(db, 'p', batchId);
  const model = makeModel();
  const initial = await startViralTopicWriteRun(db, 'p', batchId, {
    expectedRevision: view.revision, planIds: view.plans.map(plan => plan.id), providerId: 'fake-topic-model',
  }, model.model);
  assert.equal(initial.run?.state, 'completed');
  const scripts = readViralDraftReview(db, 'p', batchId).scripts;
  const target = scripts.find(script => script.copyIndex === 1)!;
  const other = scripts.find(script => script.copyIndex === 2)!;
  // 人工排版 + 手改标题
  const manualText = '孩子刚睡着，手里还攥着绘本。\n床头置物板可放绘本，\n放回床头就近收好。\n点下方链接看看。';
  const edited = editViralDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: target.updatedAt,
    text: manualText, title: '妈妈手改标题',
  });
  const afterEdit = edited.scripts.find(script => script.id === target.id)!;
  assert.equal(afterEdit.title, '妈妈手改标题');
  assert.equal(afterEdit.bodyText, manualText);
  assert.equal(afterEdit.manualEdited, true);
  assert.equal(afterEdit.canUndoRewrite, false);
  // 空正文/空标题/陈旧版本
  assert.throws(() => editViralDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterEdit.updatedAt, text: '   ',
  }), /不能为空/);
  assert.throws(() => editViralDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterEdit.updatedAt, text: manualText, title: '   ',
  }), /标题不能为空/);
  assert.throws(() => editViralDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: target.updatedAt, text: '旧版本冲突内容',
  }), (error: any) => error?.code === 'conflict');
  // 修改计划文档场景：重写仍必须基于运行冻结快照，不读取新策划
  const docRow = db.prepare('SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?').get('p', batchId) as { documentJson: string };
  const doc = JSON.parse(docRow.documentJson);
  doc.plans[0].scene = '后来改掉的场景不应进入重写';
  db.prepare('UPDATE live_mixcut_viral_topic_plans SET revision=revision+1, documentJson=?, updatedAt=? WHERE projectId=? AND batchId=?')
    .run(JSON.stringify(doc), new Date().toISOString(), 'p', batchId);
  const rewriteModel = makeModel({
    draft: payload => {
      // 重写请求使用冻结快照（旧场景），且只影响这一条
      return {
        title: '重写后的新标题',
        coverTitleParts: { primary: '床头收纳', secondary: '睡前更顺手' },
        note: '按冻结策划重写', buyerQuestion: { id: payload.buyerQuestion.id, text: payload.buyerQuestion.text },
        ending: { type: 'cta', text: '点下方链接看看。' },
        segments: [
          { label: '钩子', text: `${payload.topicPlan.scene}。`, refs: [], evidenceRefs: [], actionRefs: [] },
          { label: '痛点', text: `${payload.topicPlan.painPoint}。`, refs: [], evidenceRefs: [], actionRefs: [] },
          { label: '卖点', text: `床头置物板可放绘本，${payload.topicPlan.angle}。`, refs: [1], evidenceRefs: [1], actionRefs: [] },
          { label: '逼单', text: '点下方链接看看。', refs: [], evidenceRefs: [], actionRefs: [] },
        ],
      };
    },
  });
  // 陈旧 expectedUpdatedAt 重写 → 409
  await assert.rejects(
    rewriteViralTopicDraft(db, 'p', batchId, { runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: target.updatedAt }, rewriteModel.model),
    (error: any) => error?.code === 'conflict',
  );
  // 失败保留旧稿
  const failingModel = makeModel({ draft: () => { throw new Error('假模型重写失败'); } });
  await assert.rejects(
    rewriteViralTopicDraft(db, 'p', batchId, { runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterEdit.updatedAt }, failingModel.model),
    /重写失败，旧稿已保留/,
  );
  assert.equal(readViralDraftReview(db, 'p', batchId).scripts.find(script => script.id === target.id)!.bodyText, manualText);
  // 正常重写：成功、只影响该条、请求使用冻结快照（旧场景）
  await rewriteViralTopicDraft(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterEdit.updatedAt,
  }, rewriteModel.model);
  const rewriteDraft = rewriteModel.calls.find(call => call.kind === 'draft')!;
  assert.equal(rewriteDraft.payload.topicPlan.scene, AUDIENCES[0]!.scene, '重写读取冻结快照，不读改后的策划');
  assert.notEqual(rewriteDraft.payload.topicPlan.scene, '后来改掉的场景不应进入重写');
  assert.equal(JSON.stringify(rewriteDraft.payload).includes(manualText), false, '不拿自己的旧稿当批内雷同参照');
  const afterRewrite = readViralDraftReview(db, 'p', batchId).scripts;
  const rewrittenTarget = afterRewrite.find(script => script.id === target.id)!;
  assert.equal(rewrittenTarget.title, '重写后的新标题');
  assert.notEqual(rewrittenTarget.bodyText, manualText);
  assert.equal(rewrittenTarget.canUndoRewrite, true);
  const otherAfter = afterRewrite.find(script => script.id === other.id)!;
  assert.equal(otherAfter.bodyText, other.bodyText, '其他稿件不受影响');
  assert.equal(otherAfter.updatedAt, other.updatedAt);
  assert.deepEqual(afterRewrite.map(script => script.id), scripts.map(script => script.id), '顺序/勾选 ID 不变');
  // 持久化：新连接读同一 SQLite 文件，notes 里保留 rewritePrevious（刷新/重启后仍可撤销）
  const raw = new (await import('better-sqlite3')).default(db.name, { readonly: true });
  try {
    const persisted = raw.prepare('SELECT notesJson FROM live_mixcut_viral_scripts WHERE id=?').get(target.id) as { notesJson: string };
    const notes = JSON.parse(persisted.notesJson);
    assert.equal(notes.rewritePrevious.title, '妈妈手改标题');
    assert.equal(notes.rewritePrevious.bodyText, manualText);
    assert.equal(notes.rewritePrevious.notesJson.includes('rewritePrevious'), false, '快照不递归嵌套');
  } finally { raw.close(); }
  // 撤销版本陈旧 → 409
  assert.throws(() => undoViralTopicDraftRewrite(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterEdit.updatedAt,
  }), (error: any) => error?.code === 'conflict');
  // 撤销恢复重写前刚保存的标题/文本/换行（含人工排版）
  const undone = undoViralTopicDraftRewrite(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: rewrittenTarget.updatedAt,
  });
  assert.equal(undone.plans.find(plan => plan.copyIndex === 1)?.title, '妈妈手改标题');
  const afterUndo = readViralDraftReview(db, 'p', batchId).scripts.find(script => script.id === target.id)!;
  assert.equal(afterUndo.title, '妈妈手改标题');
  assert.equal(afterUndo.bodyText, manualText, '恢复含人工换行的全文');
  assert.equal(afterUndo.canUndoRewrite, false);
  assert.equal(afterUndo.manualEdited, true, '恢复后仍标记人工修改');
  // 重复撤销没有可撤销重写 → 409
  assert.throws(() => undoViralTopicDraftRewrite(db, 'p', batchId, {
    runId: initial.run!.id, scriptId: target.id, expectedUpdatedAt: afterUndo.updatedAt,
  }), (error: any) => error?.code === 'conflict');
}

// ===========================================================================
// 7. 纯检查器直接断言：只换人群称呼/开头 → 重复/称黄标位置
// ===========================================================================
{
  const topic = {
    planId: 'tp_x', planRevision: 1, planSource: 'manual' as const, platform: '淘宝信息流',
    scene: AUDIENCES[0]!.scene, painPoint: AUDIENCES[0]!.painPoint, buyerQuestion: AUDIENCES[0]!.buyerQuestion,
    angle: AUDIENCES[0]!.angle, howProductSolves: '床头置物板可以把绘本收在伸手可及的位置',
    benefit: '睡前少走一趟书桌，床边更利落', primaryPointId: 'f1', primaryPointTitle: '床头置物',
    auxiliaryPoints: [], audience: { id: 'a1', name: '亲子共读家庭', origin: 'ai' as const, source: 'ai_auto' as const, isHypothesis: true, hypothesisNote: '创作假设' },
    voiceMode: 'mixed' as const, voiceModeLabel: '原声＋配音', copies: 1, uncertainties: [],
    boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '仅文字', note: '只按文字依据说明' },
    evidenceStatus: 'text_only', staleReasons: [],
    facts: [{ factId: 'f1', title: '床头置物', factText: '床头置物板可放绘本', evidenceQuote: '详情页原文：床头置物板可放绘本',
      detail: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], applicableModels: ['仅适用云朵款'],
      evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_f1' }], source: 'detail' as const }],
    candidates: [],
  };
  const issuesPromise = checkViralTopicCopy({ topic, segments: [
    { label: '钩子', text: '孩子刚睡着，手里还攥着绘本。' },
    { label: '卖点', text: '床头置物板可放绘本，一定不吵醒孩子。' },
    { label: '演示', text: '实拍演示一下，床头置物板可放绘本。' },
  ] });
  assert(issuesPromise.some(issue => issue.code === 'unproven_promise' && issue.severity === 'blocking' && /一定不吵醒/.test(issue.message)));
  assert(issuesPromise.some(issue => issue.code === 'unverified_demo' && /实拍演示/.test(issue.message)));
  assert(issuesPromise.every(issue => issue.message.includes('段')));
  const onlyLabel = checkViralTopicCopy({ topic, segments: [
    { label: '钩子', text: '亲子共读家庭看过来。' },
    { label: '卖点', text: '床头置物板可放绘本，喜欢可以看看。' },
  ] });
  assert(onlyLabel.some(issue => issue.code === 'audience_label_only' && /亲子共读家庭/.test(issue.message)));
  // 允许非痛点开头：先讲事实/动作也可以，只要落到场景/痛点
  const nonPainOpening = checkViralTopicCopy({ topic, segments: [
    { label: '钩子', text: '床头置物板可放绘本。' },
    { label: '场景', text: '孩子刚睡着，手里还拿着绘本。' },
    { label: '逼单', text: '点下方链接看看。' },
  ] });
  assert.equal(nonPainOpening.some(issue => issue.code === 'unproven_promise' || issue.code === 'unverified_demo' || issue.code === 'flat_spec' || issue.code === 'audience_label_only'), false);
}

// ===========================================================================
// 8. 缺镜/待核对/待对照但已核验文字事实可用：可实际写稿（仅文字依据、无实拍演示）
// ===========================================================================
{
  const scenarios = [
    { evidenceStatus: 'unavailable', boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '缺镜：本批没有合适画面，可做文字说明或补拍', note: '只按文字依据说明' } },
    { evidenceStatus: 'uncertain', boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '候选画面对应点待核对，不能写成已拍演示', note: '只按文字依据说明' } },
    { evidenceStatus: 'pending', boundary: { canClaimDemo: false, needsShoot: false, textOnlyNote: '待对照：可先做文字说明', note: '只按文字依据说明' } },
  ] as const;
  for (const scenario of scenarios) {
    const batchId = seedBatch({ plans: [{ evidenceStatus: scenario.evidenceStatus, candidates: [], boundary: scenario.boundary }] });
    const view = readViralTopicPlanView(db, 'p', batchId);
    const plan = view.plans[0]!;
    assert.equal(plan.selectedFacts.length > 0, true, `${scenario.evidenceStatus}：已有已核验文字事实`);
    assert.equal(plan.candidates.length, 0, `${scenario.evidenceStatus}：没有已验证候选`);
    const { model, calls } = makeModel();
    const overview = await startViralTopicWriteRun(db, 'p', batchId, {
      expectedRevision: view.revision, planIds: [plan.id], providerId: 'fake-topic-model', mode: 'append',
    }, model);
    assert.equal(overview.run?.state, 'completed', `${scenario.evidenceStatus} 应可实际写稿：${JSON.stringify(overview.plans.map(item => [item.state, item.errorMessage]))}`);
    assert.equal(overview.counts.ready, 1);
    const draftCall = calls.find(call => call.kind === 'draft');
    assert.ok(draftCall, `${scenario.evidenceStatus}：真实请求了写稿模型`);
    const payload = draftCall.payload;
    assert.ok(JSON.stringify(payload).includes('仅文字依据、无实拍演示'), '写稿提示明确仅文字依据、无实拍演示');
    assert.equal((payload.candidateActions ?? []).length, 0, 'text-only 写稿请求不携带候选演示动作');
    assert.equal((payload.topicPlan?.candidates ?? []).length, 0, 'text-only 写稿请求不携带未验证候选');
    assert.equal(payload.topicPlan?.boundary?.canClaimDemo, false);
    // 检查/黄标口径保留：写了未证实的实拍演示仍被按题检查识别为阻断项。
    const issues = checkViralTopicCopy({
      topic: payload.topicPlan,
      segments: [{ label: '演示', text: '镜头拍到床头置物板，实拍演示把绘本放回。' }],
    });
    assert.ok(issues.some(issue => issue.code === 'unverified_demo' && issue.severity === 'blocking'),
      `${scenario.evidenceStatus}：未验证演示仍需被检查拦截`);
  }
  // 连可用文字事实都没有（selectedFacts 为空）：不能立题写稿，明确拦截。
  const emptyBatch = seedBatch({
    plans: [{ evidenceStatus: 'unavailable', selectedFacts: [], candidates: [],
      boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '缺镜且无文字事实', note: '只按文字依据说明' } }],
  });
  const emptyView = readViralTopicPlanView(db, 'p', emptyBatch);
  await assert.rejects(() => startViralTopicWriteRun(db, 'p', emptyBatch, {
    expectedRevision: emptyView.revision, planIds: [emptyView.plans[0]!.id], providerId: 'fake-topic-model', mode: 'append',
  }, makeModel().model), (error: any) => error?.code === 'conflict' && /文字事实依据/.test(String(error.message)));
}

console.log('PASS viral-topic-writing: 三人群差异化真实请求与文案、只换称呼/开头判重修补、未证承诺/实测/演示/平铺规格位置提示、部分失败只重试失败、全失败重试、取消保留成功稿与继续、同输入不重复计费、改单条只影响该条、覆盖确认/人工修改保护、单条重写撤销与持久化、乐观锁、标题编辑保护、缺镜/待核对仅文字可写');
process.exit(0);
