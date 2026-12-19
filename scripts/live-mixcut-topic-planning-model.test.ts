// 工单 09 选题策划纯模型测试：可写状态、就绪计数、写稿交接范围、生成动作门禁（不自动重试/替换）、
// 以及交接处理器注册桥（未绑定不调用、绑定后只传计划 id/修订号，不含正文）。
import assert from 'node:assert/strict';
import {
  buildTopicWriteRequest, formatFingerprint, formatFrameList, formatTimeList, planningReadyCount,
  readyTopicPlans, suggestionPhaseLabel, topicPlanReadiness, topicSuggestionAction, topicWritePlanIds,
  TEXT_ONLY_WRITE_LABEL, TEXT_ONLY_WRITE_NOTE,
} from '../components/live-mixcut/viral/topic-planning-model.ts';
import {
  installTopicWriteBridgeListener, registerTopicWriteHandler, resolveTopicWriteHandler,
  TOPIC_WRITE_BRIDGE_EVENT, type TopicWriteRequest,
} from '../components/live-mixcut/viral/topic-write-bridge.ts';
import type {
  ViralTopicPlanItemView, ViralTopicPlanView, ViralTopicSuggestionRunView,
} from '../lib/live-mixcut/viral/topic-plan-store.ts';

const plan = (id: string, over: Partial<ViralTopicPlanItemView> = {}): ViralTopicPlanItemView => ({
  id, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z',
  source: 'ai', editedByOperator: false, locked: false, platform: '淘宝信息流',
  template: {
    entryId: 'tpl-a', scriptCode: 'J1', category: '床', subCategory: '收纳', name: '床边收纳开场', title: '床头放书的日常开场',
    refText: '', structureText: '', structureSummary: '', contentFingerprint: 'tpl-fp', platform: null,
  },
  voiceMode: 'mixed',
  audience: {
    id: `aud_${id}`, name: `人群 ${id}`, origin: 'ai', source: 'ai_auto', isHypothesis: true,
    hypothesisNote: '创作假设', scene: '场景', painPoint: '痛点', buyerQuestion: '具体问题？', angle: '角度',
    reasoning: '推理', uncertainties: ['不确定'], profileUpdatedAt: null,
  },
  scene: '生活场景', painPoint: '具体痛点', buyerQuestion: '床头怎么收？', primaryPointId: 'f1',
  auxiliaryPointIds: [], selectedFactIds: ['f1'], selectedFacts: [], howProductSolves: '床头置物板可以收绘本',
  benefit: '床边更利落', angle: '从睡前收书切入', footage: [], candidates: [], evidenceStatus: 'available',
  uncertainties: [], boundary: { canClaimDemo: true, needsShoot: false, textOnlyNote: null, note: '有候选' },
  snapshots: {
    libraryId: 'lib-1', libraryRevision: 1, summaryFingerprint: 'sum', requirementsFingerprint: 'req',
    materialRevision: 1, materialScopeFingerprint: 'mat', inputFingerprint: 'in',
  },
  generation: null,
  fresh: true, stale: false, staleReasons: [], sourceLabel: 'AI 建议', audienceSourceLabel: 'AI 自动分配（创作假设）',
  evidenceStatusLabel: '有实拍候选', voiceModeLabel: '原声＋配音',
  ...over,
});

const run = (over: Partial<ViralTopicSuggestionRunView> = {}): ViralTopicSuggestionRunView => ({
  id: 'run-1', state: 'completed', inputFingerprint: 'in', promptVersion: 'viral-topic-suggest/1', model: null,
  startedAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:01.000Z', leaseExpiresAt: null,
  progress: { phase: 'done', requestedTotal: 3, requestedByPlatform: {}, generatedByPlatform: {}, accepted: 3, rejected: 0, reusedExisting: 0 },
  counts: { requested: 3, acceptedNew: 3, rejected: 0, reusedExisting: 0 }, issues: [],
  generatedAt: '2026-12-18T00:00:01.000Z', partial: false, replaceUnlocked: false,
  snapshot: {
    libraryId: 'lib-1', libraryRevision: 1, summaryFingerprint: 'sum', requirementsFingerprint: 'req',
    materialRevision: 1, materialScopeFingerprint: 'mat', settingsFingerprint: 'set', audienceFingerprint: 'aud',
    checksFingerprint: 'chk', toGenerateByPlatform: {},
  },
  effectiveState: 'completed', interrupted: false, recoverable: false, stale: false, staleReasons: [], message: '已生成 3 条选题建议',
  ...over,
});

const baseView = (over: Partial<ViralTopicPlanView> = {}): ViralTopicPlanView => ({
  version: 'viral-topic-plan/1', projectId: 'p1', batchId: 'b1', revision: 7, editable: true, readOnlyReason: null,
  settings: {
    platformCounts: { 淘宝信息流: 3, 抖音: 0, 小红书: 0, 详情页: 0 },
    durations: { 淘宝信息流: 30, 抖音: 30, 小红书: 30, 详情页: 30 },
    copies: 2, templateEntryIdsByPlatform: {}, voiceMode: 'mixed', audienceMode: 'auto', assignedAudienceIds: [],
  },
  defaults: {
    platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 },
    durations: { 淘宝信息流: 30, 抖音: 30, 小红书: 30, 详情页: 30 },
    copies: 1, voiceMode: 'mixed', audienceMode: 'auto',
  },
  inputs: {
    inputFingerprint: 'in', libraryId: 'lib-1', libraryRevision: 1, summaryVersion: 'viral-selling-point-summary/1',
    summaryFingerprint: 'sum', requirementsFingerprint: 'req', materialRevision: 1, materialScopeFingerprint: 'mat',
    comparisonFingerprint: 'cmp', comparisonMode: 'targeted', comparisonStatus: 'complete',
    checkedFactIds: ['f1', 'f2', 'f3', 'f5'], checkedFactsAllCount: 4, excludedFacts: [], checksFingerprint: 'chk',
    eligibleMaterialCountByPlatform: { 淘宝信息流: 3, 抖音: 3, 小红书: 3, 详情页: 3 },
    eligibleMaterialCodesByPlatform: { 淘宝信息流: ['M01'], 抖音: ['M01'], 小红书: ['M01'], 详情页: ['M01'] },
  },
  audienceMode: 'auto', assignedAudienceIds: [], audiences: { ai: [], custom: [], all: [], assigned: [] },
  plans: [], counts: {
    planned: 0, byPlatform: { 淘宝信息流: 0, 抖音: 0, 小红书: 0, 详情页: 0 }, requested: 3,
    requestedByPlatform: { 淘宝信息流: 3, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 2, estimatedOutputs: 6,
    plannedOutputs: 0, shortfall: 3, shortfallByPlatform: { 淘宝信息流: 3, 抖音: 0, 小红书: 0, 详情页: 0 },
  },
  gaps: [], readiness: { canGenerate: true, blockingReasons: [], messages: [] },
  suggestionRun: null, suggestionStale: false, suggestionStaleReasons: [], templatesByPlatform: {
    淘宝信息流: [], 抖音: [], 小红书: [], 详情页: [],
  },
  labels: {
    voiceMode: { mixed: '原声＋配音', narration: '统一配音' },
    planSource: { ai: 'AI 建议', manual: '人工修改/新增' },
    audienceSource: { ai_auto: 'AI 自动分配（创作假设）', operator_assigned: '运营指定（创作假设）', custom: '自定义人群（运营输入）' },
    evidenceStatus: { available: '有实拍候选', text_only: '仅文字依据', uncertain: '待核对', pending: '待对照', unavailable: '无可用画面' },
  },
  ...over,
});

// 1) 单条状态：available/text_only 就绪；uncertain/pending/unavailable/stale 不就绪且给原因。
assert.deepEqual(topicPlanReadiness(plan('a')), { state: 'ready', label: '已就绪（有实拍候选）', ready: true, reasons: [] });
assert.equal(topicPlanReadiness(plan('t', { evidenceStatus: 'text_only', uncertainties: ['仅文字'] })).label, '已就绪（仅文字依据）');
assert.equal(topicPlanReadiness(plan('t', { evidenceStatus: 'text_only' })).ready, true);
for (const [status, state, label] of [
  ['uncertain', 'uncertain', '待确认'], ['pending', 'pending', '待对照'], ['unavailable', 'unavailable', '缺镜/无可用画面'],
] as const) {
  const readiness = topicPlanReadiness(plan(state, { evidenceStatus: status, uncertainties: [] }));
  assert.equal(readiness.ready, false, `${status} 不就绪`);
  assert.equal(readiness.state, state);
  assert.equal(readiness.label, label);
  assert.ok(readiness.reasons.length > 0, `${status} 必须说明原因`);
}
const stalePlan = plan('stale', { stale: true, staleReasons: ['所选事实「床头置物」已取消勾选'] });
assert.equal(topicPlanReadiness(stalePlan).ready, false);
assert.equal(topicPlanReadiness(stalePlan).state, 'stale');
assert.match(topicPlanReadiness(stalePlan).reasons[0]!, /已取消勾选/);
// stale 优先于 evidenceStatus=available：依据过期不能当已就绪。
assert.equal(topicPlanReadiness(plan('s2', { stale: true, staleReasons: ['x'] })).label, '待核对（依据已更新）');

// 1b) 缺镜/待核对/待对照但有已核验文字事实：可写「仅文字依据、无实拍演示」，ready 语义准确并给原因。
const textFacts = [{
  factId: 'f1', title: '床头置物', factText: '床头置物板可放绘本', evidenceQuote: '详情页原文：床头置物板可放绘本',
  detail: '', limits: [], applicableModels: [], evidenceRefs: [], source: 'detail',
}] as unknown as ViralTopicPlanItemView['selectedFacts'];
for (const [evidenceStatus, reasonPattern] of [
  ['uncertain', /待核对|核对/], ['pending', /待对照|对照/], ['unavailable', /缺镜|没有/],
] as const) {
  const readiness = topicPlanReadiness(plan(`tb-${evidenceStatus}`, {
    evidenceStatus, selectedFacts: textFacts, uncertainties: ['原始缺口说明'],
  }));
  assert.equal(readiness.ready, true, `${evidenceStatus} + 可用文字事实应可写仅文字依据`);
  assert.equal(readiness.state, 'text_only');
  assert.equal(readiness.label, TEXT_ONLY_WRITE_LABEL);
  assert.ok(readiness.reasons.includes('原始缺口说明'));
  assert.ok(readiness.reasons.includes(TEXT_ONLY_WRITE_NOTE), '明确仅文字依据、无实拍演示');
  const bare = topicPlanReadiness(plan(`tb2-${evidenceStatus}`, { evidenceStatus, selectedFacts: textFacts, uncertainties: [] }));
  assert.equal(bare.ready, true);
  assert.ok(bare.reasons.some(reason => reasonPattern.test(reason)), `${evidenceStatus} 没有 uncertainties 时也必须有明确原因`);
  assert.ok(bare.reasons.includes(TEXT_ONLY_WRITE_NOTE));
}
// 没有任何已核验文字事实（selectedFacts 为空）时仍不就绪，原因说明缺文字依据，不能立题。
for (const status of ['uncertain', 'pending', 'unavailable'] as const) {
  const readiness = topicPlanReadiness(plan(`nt-${status}`, { evidenceStatus: status, uncertainties: [] }));
  assert.equal(readiness.ready, false);
  assert.equal(readiness.state, status);
  assert.ok(readiness.reasons.some(reason => /缺少可用的文字事实依据/.test(reason)), `${status} 无文字依据必须说明`);
}
// 过期优先：即使有文字事实也不能写。
const staleText = topicPlanReadiness(plan('stale-text', {
  stale: true, staleReasons: ['依据已更新'], evidenceStatus: 'unavailable', selectedFacts: textFacts,
}));
assert.equal(staleText.ready, false);
assert.equal(staleText.state, 'stale');
// 写稿范围：可写仅文字依据的缺镜/待确认/待对照计划进入 ready/selected；无文字依据的不进入。
const textView = baseView({ plans: [
  plan('p1'),
  plan('p-unavailable', { evidenceStatus: 'unavailable', selectedFacts: textFacts, uncertainties: ['缺镜'] }),
  plan('p-uncertain', { evidenceStatus: 'uncertain', selectedFacts: textFacts, uncertainties: ['待核对'] }),
  plan('p-pending', { evidenceStatus: 'pending', selectedFacts: textFacts, uncertainties: ['待对照'] }),
  plan('p-blocked', { evidenceStatus: 'unavailable', selectedFacts: [], uncertainties: ['缺镜'] }),
  plan('p-text', { evidenceStatus: 'text_only' }),
] });
assert.equal(planningReadyCount(textView), 5);
assert.deepEqual(readyTopicPlans(textView).map(item => item.plan.id), ['p1', 'p-unavailable', 'p-uncertain', 'p-pending', 'p-text']);
assert.deepEqual(topicWritePlanIds(textView, 'p-unavailable', 'ready'), ['p1', 'p-unavailable', 'p-uncertain', 'p-pending', 'p-text']);
assert.deepEqual(topicWritePlanIds(textView, 'p-unavailable', 'selected'), ['p-unavailable']);
assert.deepEqual(topicWritePlanIds(textView, 'p-blocked', 'selected'), []);
const textRequest = buildTopicWriteRequest({ view: textView, selectedPlanId: 'p-unavailable', scope: 'selected', requestedAt: '2026-12-19T00:00:00.000Z' });
assert.equal(textRequest.plans.length, 1);
assert.equal(textRequest.plans[0]!.readiness, 'text_only');
assert.equal(textRequest.plans[0]!.evidenceStatus, 'unavailable', '保留真实画面证据状态，不伪造成 available');

// 2) 就绪计数与顺序：mixed ready/缺失/待确认/stale，只有 available、text_only（或文字可用的缺镜类）且未过期计入。
const plans = [
  plan('p1'),
  plan('p2', { evidenceStatus: 'available' }),
  plan('p3', { evidenceStatus: 'unavailable', uncertainties: ['缺镜：本批没有可用画面'] }),
  plan('p4', { evidenceStatus: 'uncertain' }),
  plan('p5', { stale: true, staleReasons: ['旧快照'] }),
  plan('p6', { evidenceStatus: 'text_only' }),
];
const view = baseView({ plans, counts: { ...baseView().counts, planned: 6, shortfall: 0 } });
assert.equal(planningReadyCount(view), 3);
assert.deepEqual(readyTopicPlans(view).map(item => item.plan.id), ['p1', 'p2', 'p6']);
assert.deepEqual(topicWritePlanIds(view, 'p3', 'ready'), ['p1', 'p2', 'p6']);
assert.deepEqual(topicWritePlanIds(view, 'p1', 'selected'), ['p1']);
assert.deepEqual(topicWritePlanIds(view, 'p3', 'selected'), [], '未就绪的选中项不能写');
assert.deepEqual(topicWritePlanIds(view, 'missing', 'selected'), []);
assert.deepEqual(topicWritePlanIds(view, null, 'ready'), ['p1', 'p2', 'p6']);

// 3) 写稿交接请求：只带计划 id/修订/策划摘要，不带正文、不发模型请求；保留顺序与选中边界。
const request = buildTopicWriteRequest({ view, selectedPlanId: 'p2', scope: 'ready', requestedAt: '2026-12-18T01:00:00.000Z' });
assert.equal(request.kind, 'viral-topic-write-request');
assert.equal(request.version, 'viral-topic-plan/1');
assert.equal(request.projectId, 'p1');
assert.equal(request.batchId, 'b1');
assert.equal(request.revision, 7);
assert.equal(request.scope, 'ready');
assert.deepEqual(request.planIds, ['p1', 'p2', 'p6']);
assert.equal(request.requestedAt, '2026-12-18T01:00:00.000Z');
assert.deepEqual(request.plans.map(item => item.planId), ['p1', 'p2', 'p6']);
const first = request.plans[0]!;
assert.equal(first.primaryPointId, 'f1');
assert.equal(first.audienceId, 'aud_p1');
assert.equal(first.audienceName, '人群 p1');
assert.equal(first.templateEntryId, 'tpl-a');
assert.equal(first.readiness, 'ready');
const selectedRequest = buildTopicWriteRequest({ view, selectedPlanId: 'p2', scope: 'selected', requestedAt: 'now' });
assert.deepEqual(selectedRequest.planIds, ['p2']);
assert.deepEqual(selectedRequest.plans.map(item => item.planId), ['p2']);
const serialized = JSON.stringify(request);
for (const forbidden of ['bodyText', 'fullText', 'scriptBody', 'draftText']) {
  assert.equal(serialized.includes(forbidden), false, `交接请求不能包含正文字段 ${forbidden}`);
}

// 4) 生成动作：只有显式点击才给 generate/retry/fill/replace；没有模型/只读/设置脏/有阻塞时 blocked。
const actionBase = { view: baseView(), editable: true, aiModelId: 'model-1', generating: false, settingsDirty: false, replaceChecked: false };
assert.deepEqual(topicSuggestionAction(actionBase), { kind: 'generate', label: '生成选题建议', reason: '', payload: {} });
assert.equal(topicSuggestionAction({ ...actionBase, aiModelId: '' }).kind, 'blocked');
assert.match(topicSuggestionAction({ ...actionBase, aiModelId: '' }).reason, /选择 AI 模型/);
assert.equal(topicSuggestionAction({ ...actionBase, editable: false }).kind, 'blocked');
assert.equal(topicSuggestionAction({ ...actionBase, settingsDirty: true }).kind, 'blocked');
assert.match(topicSuggestionAction({ ...actionBase, settingsDirty: true }).reason, /先保存设置/);
const blockedView = baseView({ readiness: { canGenerate: false, blockingReasons: ['指定人群为空'], messages: [] } });
const blocked = topicSuggestionAction({ ...actionBase, view: blockedView });
assert.equal(blocked.kind, 'blocked');
assert.match(blocked.reason, /指定人群为空/);
// 运行中（本地 POST 在飞或服务端 running）只能等待/取消，不能再 POST。
assert.equal(topicSuggestionAction({ ...actionBase, generating: true }).kind, 'running');
assert.equal(topicSuggestionAction({ ...actionBase, view: baseView({ suggestionRun: run({ state: 'running', effectiveState: 'running' }) }) }).kind, 'running');
// 中断/取消/失败：重试/续做需要显式点击，保留替换选项只在勾选时传。
assert.deepEqual(topicSuggestionAction({ ...actionBase, view: baseView({ suggestionRun: run({ state: 'cancelled', effectiveState: 'cancelled', message: '已停止生成选题建议：已有计划保留，可显式重试' }) }) }),
  { kind: 'retry', label: '继续生成选题建议', reason: '', payload: { retry: true } });
assert.equal(topicSuggestionAction({ ...actionBase, view: baseView({ suggestionRun: run({ state: 'failed', effectiveState: 'failed' }) }) }).kind, 'retry');
const interrupted = topicSuggestionAction({ ...actionBase, view: baseView({ suggestionRun: run({ state: 'running', effectiveState: 'failed', interrupted: true }) }) });
assert.equal(interrupted.kind, 'retry');
assert.match(interrupted.label, /重试/);
assert.deepEqual(topicSuggestionAction({ ...actionBase, replaceChecked: true, view: baseView({ plans: [plan('p1')], suggestionRun: run() }) }).payload,
  { retry: true, replaceUnlocked: true });
// 已完成且条数满足：不再给任何自动重生成动作；stale 或需要换批只能勾选替换后显式点击。
const completed = baseView({ plans: [plan('p1'), plan('p2'), plan('p6')], counts: { ...baseView().counts, planned: 3, shortfall: 0 }, suggestionRun: run() });
assert.equal(topicSuggestionAction({ ...actionBase, view: completed }).kind, 'blocked');
assert.match(topicSuggestionAction({ ...actionBase, view: completed }).reason, /不会重复调用模型/);
const replaceAction = topicSuggestionAction({ ...actionBase, view: completed, replaceChecked: true });
assert.equal(replaceAction.kind, 'replace');
assert.deepEqual(replaceAction.payload, { retry: true, replaceUnlocked: true });
// 过期：不勾选替换不能静默重生成；有条数缺口时先给补齐动作。
const staleRunView = baseView({ plans: [plan('p1'), plan('p2'), plan('p6')], counts: { ...baseView().counts, planned: 3, shortfall: 0 }, suggestionRun: run({ stale: true, staleReasons: ['平台/条数设置已变化'] }) });
const staleBlocked = topicSuggestionAction({ ...actionBase, view: staleRunView });
assert.equal(staleBlocked.kind, 'blocked');
assert.match(staleBlocked.reason, /替换未锁定的 AI 选题/);
assert.equal(topicSuggestionAction({ ...actionBase, view: staleRunView, replaceChecked: true }).kind, 'replace');
const shortfallView = baseView({ plans: [plan('p1')], counts: { ...baseView().counts, planned: 1, shortfall: 2 }, suggestionRun: run({ partial: true, issues: [{ code: 'x', message: '少 1 条' }] }) });
const fill = topicSuggestionAction({ ...actionBase, view: shortfallView });
assert.equal(fill.kind, 'fill');
assert.deepEqual(fill.payload, { retry: true });
assert.match(fill.label, /补齐缺少的 2 条/);
// partial 但 shortfall=0 仍给重新检查补齐，不自动循环。
assert.equal(topicSuggestionAction({ ...actionBase, view: baseView({ plans: [plan('p1')], counts: { ...baseView().counts, shortfall: 0 }, suggestionRun: run({ partial: true, issues: [{ code: 'x', message: '部分拒绝' }] }) }) }).kind, 'fill');

// 5) 展示辅助：相位中文、帧/时间/指纹边界不伪造。
assert.equal(suggestionPhaseLabel('calling_model'), '调用模型生成选题策划');
assert.equal(suggestionPhaseLabel(null), '准备中');
assert.equal(formatFrameList([]), '—');
assert.equal(formatFrameList([3, 4]), '图3、图4');
assert.equal(formatTimeList([]), '—');
assert.equal(formatTimeList([300_000, 900_000]), '0.3s、0.9s');
assert.equal(formatFingerprint(null), '—');
assert.equal(formatFingerprint('abcdef1234567890'), 'abcdef123456…');

// 6) 写稿桥：未绑定返回 null；注册/注销按 projectId:batchId 隔离；只把 request 交给处理器，不写稿。
assert.equal(resolveTopicWriteHandler('p1', 'b1'), null);
const received: TopicWriteRequest[] = [];
const unregister = registerTopicWriteHandler('p1', 'b1', req => { received.push(req); });
assert.equal(typeof resolveTopicWriteHandler('p1', 'b1'), 'function');
assert.equal(resolveTopicWriteHandler('p1', 'b2'), null, '不同批次互不串用');
assert.equal(resolveTopicWriteHandler('p2', 'b1'), null);
const handler = resolveTopicWriteHandler('p1', 'b1')!;
await handler(request);
assert.deepEqual(received, [request]);
unregister();
assert.equal(resolveTopicWriteHandler('p1', 'b1'), null);
// window 桥接事件：注册成功并触发 onChange；无关批次/缺 handler 忽略。
const fakeWindow = new EventTarget();
(globalThis as unknown as { window?: EventTarget }).window = fakeWindow;
let changed = 0;
const uninstall = installTopicWriteBridgeListener('p1', 'b1', () => { changed += 1; });
fakeWindow.dispatchEvent(new CustomEvent(TOPIC_WRITE_BRIDGE_EVENT, { detail: { projectId: 'p1', batchId: 'b9', handler: () => {} } }));
assert.equal(resolveTopicWriteHandler('p1', 'b1'), null);
assert.equal(changed, 0);
const bridged: TopicWriteRequest[] = [];
fakeWindow.dispatchEvent(new CustomEvent(TOPIC_WRITE_BRIDGE_EVENT, { detail: { projectId: 'p1', batchId: 'b1', handler: (req: TopicWriteRequest) => { bridged.push(req); } } }));
assert.equal(changed, 1);
assert.equal(typeof resolveTopicWriteHandler('p1', 'b1'), 'function');
await resolveTopicWriteHandler('p1', 'b1')!(selectedRequest);
assert.deepEqual(bridged.map(item => item.planIds), [['p2']]);
uninstall();
resolveTopicWriteHandler('p1', 'b1')?.({ ...selectedRequest });
assert.equal(changed, 1);
delete (globalThis as unknown as { window?: EventTarget }).window;

console.log('topic planning model passed: readiness/ready counts, write request scopes, suggestion actions/blocked reasons/retry/replace/fill, bridge registration & isolation');
