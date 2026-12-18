import assert from 'node:assert/strict';
import {
  COPY_PLAN_VERSION, assignCopyPlanTopic, buyerQuestionForPoint, candidateActionsFromMaterials,
  checkViralCopyPlan, copyPlanUsageFromCarried, createCopyPlanUsage, evidenceRefsFromPoints,
  questionIdForPoint,
  type ViralCopyCheckEnding, type ViralCopyPlanFields,
} from '../lib/live-mixcut/viral/copy-plan.ts';
import {
  revalidateViralCopyLines,
  type ViralCopySegment, type ViralCopySellingPoint,
} from '../lib/live-mixcut/viral/copywriter.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/material-catalog.ts';
import type { ViralCopyLine } from '../lib/live-mixcut/viral/planner-types.ts';

/** 05 写稿计划与改稿重验的纯函数测试；只用假数据和内存素材，不读库/不调模型。 */

const ACTION_VERSION = 'video-action-evidence/1' as const;

function actionsOf(code: string, facts: Array<Record<string, unknown>>) {
  return { version: ACTION_VERSION, method: 'fixture-vision', facts } as unknown as ViralMaterialItem['actionEvidence'];
}

function fact(over: Record<string, unknown> = {}) {
  return {
    id: 'a1', kind: 'transition', subject: '书', location: '床头', action: '放书',
    beforeStates: ['书在手里'], afterStates: ['书立稳'], startUs: 1_000_000, doneUs: 2_000_000,
    observedFromUs: 500_000, endUs: 2_500_000, evidenceTimesUs: [1_000_000, 2_000_000], uncertainReasons: [],
    ...over,
  };
}

function material(code: string, sellingPoints: string[], actionEvidence?: ViralMaterialItem['actionEvidence']): ViralMaterialItem {
  return {
    assetId: `asset-${code}`, contentFingerprint: `fp-${code}`, logicalCode: code, category: '沙发', group: '演示',
    platforms: ['淘宝信息流', '小红书'], fileName: `${code}.mp4`, description: `${code} 画面`, sellingPoints, actions: [],
    usableInUs: 0, usableOutUs: 3_000_000, voiceOver: false, voLine: null, speechText: null, missing: [],
    ...(actionEvidence !== undefined ? { actionEvidence } : {}),
  };
}

const MATERIALS: ViralMaterialItem[] = [
  material('M84', ['半青皮'], actionsOf('M84', [fact()])),
  material('M85', ['高靠背'], actionsOf('M85', [fact({ id: 'a1', action: '取书', subject: '书', location: '书架', beforeStates: ['书放好'], afterStates: ['书在手里'] })])),
  material('M29', ['床头收纳'], actionsOf('M29', [fact({ id: 'a1', action: '放杂志', subject: '杂志', location: '茶几', beforeStates: ['杂志在手里'], afterStates: ['杂志放好'] })])),
  material('M77', ['床头收纳'], actionsOf('M77', [fact({ id: 'b1', action: '放书', location: null, uncertainReasons: ['手部遮挡'] })])),
  material('M90', ['半青皮']),
];

const POINTS: ViralCopySellingPoint[] = [
  { id: 'sp1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', evidenceQuote: '采用半青皮，皮面厚 1.2 毫米',
    detail: '半青皮更耐刮', limits: [{ kind: 'model', text: '仅适用云朵款' }, { kind: 'spec', text: '皮面厚 1.2 毫米' }],
    hasFootage: true, materialCodes: ['M84'] },
  { id: 'sp2', title: '高靠背', factText: '靠背高 97 厘米', evidenceQuote: '靠背高 97 厘米，仅适用云栖款',
    detail: '高靠背', limits: [{ kind: 'model', text: '仅适用云栖款' }], hasFootage: true, materialCodes: ['M85'] },
  { id: 'sp3', title: '床头收纳', factText: '床头可放绘本和书', evidenceQuote: '床头可放绘本和书',
    detail: '', limits: [], hasFootage: true, materialCodes: ['M29', 'M77'] },
];

const TEMPLATE_A = { id: 'tpl-a', scriptCode: 'J1', name: '模板A', title: '客厅选沙发', refText: '开头先问客厅怎么选，再说皮面。' };
const TEMPLATE_B = { id: 'tpl-b', scriptCode: 'J1', name: '模板B', title: '家里有娃怎么选沙发', refText: '先聊收纳，再给建议。' };

function planFor(pointId: string, over: Partial<ViralCopyPlanFields> = {}): ViralCopyPlanFields {
  const evidenceRefs = evidenceRefsFromPoints(POINTS);
  const q = buyerQuestionForPoint(POINTS.find(point => point.id === pointId)!, evidenceRefs.find(ref => ref.pointId === pointId));
  const actionEvidencePoint = POINTS.find(point => point.id === pointId)!;
  return {
    planVersion: COPY_PLAN_VERSION,
    primaryPointId: pointId,
    buyerQuestion: q,
    evidenceRefs,
    candidateActions: candidateActionsFromMaterials(MATERIALS, '淘宝信息流', actionEvidencePoint),
    ending: { kind: 'action_cta', questionId: q.id, textNeed: `最后一段末句给出行动引导并收束「${q.text}」`, source: 'derived' },
    coverage: { complete: true, reasons: [] },
    ...over,
  };
}

// 1. 证据清单保留原文引用、结构化 limits 的 kind 和适用款；缺失原文不伪造。
{
  const refs = evidenceRefsFromPoints(POINTS);
  assert.equal(refs.length, 3);
  assert.equal(refs[0]!.index, 1);
  assert.equal(refs[0]!.evidenceQuote, '采用半青皮，皮面厚 1.2 毫米');
  assert.deepEqual(refs[0]!.limits, [{ kind: 'model', text: '仅适用云朵款' }, { kind: 'spec', text: '皮面厚 1.2 毫米' }]);
  assert.deepEqual(refs[0]!.applicableModels, ['仅适用云朵款']);
  assert.equal(refs[0]!.source, 'detail');
  const legacy = evidenceRefsFromPoints([{ id: 'old', title: '旧卖点', factText: '', detail: '只有整理说明', hasFootage: null }])[0]!;
  assert.equal(legacy.source, 'derived');
  assert.match(legacy.coverageReason ?? '', /缺少可用原文依据/);
  assert.equal(legacy.applicableModels.length, 0);
  const question = buyerQuestionForPoint({ id: 'old', title: '旧卖点', hasFootage: null }, legacy);
  assert.equal(question.source, 'derived');
  assert.equal(question.id, questionIdForPoint('old'));
  assert.match(question.text, /旧卖点/);
  assert.match(question.coverageReason ?? '', /原文引用不足/);
}

// 2. 候选动作保留 02 actionEvidence 的对象/位置/前后状态/源时间；没有证据就留空，不拿动作标签补造。
{
  const actions = candidateActionsFromMaterials(MATERIALS, '淘宝信息流', POINTS[0]!);
  assert.equal(actions.length, 1);
  const action = actions[0]!;
  assert.equal(action.id, 'M84:a1');
  assert.equal(action.materialCode, 'M84');
  assert.equal(action.factId, 'a1');
  assert.equal(action.subject, '书');
  assert.equal(action.location, '床头');
  assert.equal(action.action, '放书');
  assert.deepEqual(action.beforeStates, ['书在手里']);
  assert.deepEqual(action.afterStates, ['书立稳']);
  assert.equal(action.startUs, 1_000_000);
  assert.equal(action.doneUs, 2_000_000);
  assert.equal(action.evidenceVersion, ACTION_VERSION);
  // 别的平台不可用：小红书的允许平台不含该素材 → 候选为空，不假装有。
  const xhsOnly = { ...MATERIALS[0]!, platforms: ['淘宝信息流' as const] };
  assert.deepEqual(candidateActionsFromMaterials([xhsOnly], '小红书', POINTS[0]!), []);
  // 老素材缺 actionEvidence：即使有 actions 字符串标签也不生成候选。
  const legacy = { ...material('OLD', ['半青皮']), actions: ['放书'] };
  assert.deepEqual(candidateActionsFromMaterials([legacy], '淘宝信息流', POINTS[0]!), []);
  // 没有可用动作证据的卖点，计划标出覆盖不足原因。
  const usage = createCopyPlanUsage();
  const noActions = assignCopyPlanTopic({ platform: '淘宝信息流', template: TEMPLATE_A, points: [POINTS[0]!], materials: [legacy], usage });
  assert.equal(noActions.candidateActions.length, 0);
  assert.equal(noActions.coverage.complete, false);
  assert(noActions.coverage.reasons.some(reason => reason.includes('候选动作为空')));
  // 有不确定原因的动作也保留，但写明不确定原因，不丢掉。
  const withUncertain = candidateActionsFromMaterials(MATERIALS, '淘宝信息流', POINTS[2]!);
  assert(withUncertain.some(item => item.id === 'M77:b1' && item.uncertainReasons.includes('手部遮挡')));
}

// 3. 同批多稿轮换（非抖音也生效）：三稿问题/主卖点/原文/动作/结尾意图各不相同；第 4 条补最少用的问题。
{
  const usage = createCopyPlanUsage();
  const plans: ViralCopyPlanFields[] = [];
  for (let index = 0; index < 3; index += 1) {
    plans.push(assignCopyPlanTopic({ platform: '淘宝信息流', template: index % 2 ? TEMPLATE_B : TEMPLATE_A,
      points: POINTS, materials: MATERIALS, usage }));
  }
  assert.deepEqual(plans.map(plan => plan.primaryPointId).sort(), ['sp1', 'sp2', 'sp3']);
  assert.equal(new Set(plans.map(plan => plan.buyerQuestion.id)).size, 3);
  assert.equal(new Set(plans.map(plan => plan.buyerQuestion.text)).size, 3);
  assert.equal(new Set(plans.map(plan => plan.ending.textNeed)).size, 3);
  assert.deepEqual(plans.map(plan => plan.candidateActions.map(action => action.materialCode).join(',')).sort(),
    ['M29,M77', 'M84', 'M85']);
  assert.equal(new Set(plans.map(plan => JSON.stringify(plan.evidenceRefs))).size, 1, '同批共用勾选卖点的原文清单');
  for (const plan of plans) assert.equal(plan.planVersion, COPY_PLAN_VERSION);
  // 第四稿：所有问题都用了 1 次 → 落到用量最少的模板/问题组合（仍先保证已用问题均衡）。
  const fourth = assignCopyPlanTopic({ platform: '小红书', template: TEMPLATE_A, points: POINTS, materials: MATERIALS, usage });
  for (const point of POINTS) assert((usage.questionUses.get(questionIdForPoint(point.id)) ?? 0) >= 1);
  assert.equal([...usage.questionUses.values()].reduce((sum, count) => sum + count, 0), 4);
  assert(usage.questionUses.get(fourth.buyerQuestion.id)! >= 1);
}

// 4. 旧稿占用沿用：只有 focusPointId 的老稿折算成问题占用；删除后旧稿不在清单，占用随之释放。
{
  const usage = copyPlanUsageFromCarried([
    { platform: '淘宝信息流', templateEntryId: 'tpl-a', notes: { focusPointId: 'sp1' } },
    { platform: '小红书', templateEntryId: 'tpl-b', notes: { primaryPointId: 'sp2' } },
  ]);
  assert.equal(usage.questionUses.get(questionIdForPoint('sp1')), 1);
  assert.equal(usage.questionUses.get(questionIdForPoint('sp2')), 1);
  assert.equal(usage.pointUses.get('sp1'), 1);
  assert.equal(usage.templatePointUses.get('tpl-a#sp1'), 1);
  // 未使用的 sp3 优先；同样是跨平台整批问题覆盖（不是抖音专属）。
  const next = assignCopyPlanTopic({ platform: '小红书', template: TEMPLATE_B, points: POINTS, materials: MATERIALS, usage });
  assert.equal(next.primaryPointId, 'sp3');
  // 删掉 sp2 旧稿后重新读占用：sp2 回到未用，下一条优先补它。
  const afterDelete = copyPlanUsageFromCarried([
    { platform: '淘宝信息流', templateEntryId: 'tpl-a', notes: { focusPointId: 'sp1' } },
  ]);
  const supplement = assignCopyPlanTopic({ platform: '小红书', template: TEMPLATE_B, points: POINTS, materials: MATERIALS, usage: afterDelete });
  assert.notEqual(supplement.primaryPointId, 'sp1');
}

// 5. 合法新格式稿：回答买家问题、数字单位材质/适用款只引原文、动作一致、结尾落地 → 无阻断。
{
  const plan = planFor('sp1');
  const segments: ViralCopySegment[] = [
    { label: '钩子', text: '先看这张沙发侧面的纹理。', sellingPointIds: [], evidenceRefs: [], actionRefs: [] },
    { label: '痛点', text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用，靠背造型也利落。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'], actionRefs: [] },
    { label: '卖点', text: '镜头里把书放上书架，再坐下去靠住高靠背。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'], actionRefs: ['M84:a1'] },
    { label: '逼单', text: '想看细节，点下方链接。', sellingPointIds: [], evidenceRefs: [], actionRefs: [] },
  ];
  const result = checkViralCopyPlan({
    plan, segments, draftQuestion: { id: plan.buyerQuestion.id, text: plan.buyerQuestion.text },
    draftEnding: { type: 'cta', text: '想看细节，点下方链接。' }, exemptVoiceLines: ['养猫三年，我终于敢买真皮沙发了。'],
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.actionRefs.map(ref => [ref.segmentIndex, ref.candidateId]), [[2, 'M84:a1']]);
}

// 6. 未回答买家问题：只复述问题或换题 → 阻断；答句要引用主卖点/原文能支持的肯定陈述。
{
  const plan = planFor('sp1');
  const segments: ViralCopySegment[] = [
    { label: '钩子', text: '半青皮到底怎么样？', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ];
  const result = checkViralCopyPlan({ plan, segments, draftEnding: { text: '点下方链接了解。' } });
  const issue = result.issues.find(item => item.code === 'question_unanswered');
  assert(issue, '只问不答要命中 question_unanswered');
  assert.equal(issue!.severity, 'blocking');
  assert.deepEqual(issue!.segmentIndexes, [0]);
  // 首稿声明回答别的问题 → 同样拦截。
  const wrong = checkViralCopyPlan({ plan, segments: [
    { label: '钩子', text: '半青皮采用半青皮，皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftQuestion: { id: questionIdForPoint('sp2'), text: '高靠背怎么样？' }, draftEnding: { text: '点下方链接了解。' } });
  assert(wrong.issues.some(item => item.code === 'question_unanswered' && /不是本题/.test(item.message)));
}

// 7. 数字/材质/说法/适用款与原文不符：硬标并给原因；同句没说明适用范围只黄标。
{
  const plan = planFor('sp1');
  const check = (text: string) => checkViralCopyPlan({ plan,
    segments: [
      { label: '卖点', text, sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
      { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
    ],
    draftEnding: { text: '点下方链接了解。' } }).issues;
  const numberMismatch = check('半青皮，皮面厚 1.5 毫米，仅云朵款适用。');
  assert(numberMismatch.some(issue => issue.code === 'evidence_mismatch' && issue.message.includes('1.5')));
  const unitMismatch = check('半青皮，皮面厚 1.2 厘米，仅云朵款适用。');
  assert(unitMismatch.some(issue => issue.code === 'evidence_mismatch' && issue.message.includes('单位')));
  const materialMismatch = check('半青皮，皮面厚 1.2 毫米，实木框架，仅云朵款适用。');
  assert(materialMismatch.some(issue => issue.code === 'evidence_mismatch' && issue.message.includes('实木')));
  const claimMismatch = check('半青皮，皮面厚 1.2 毫米，防水还防污，仅云朵款适用。');
  assert(claimMismatch.some(issue => issue.code === 'evidence_mismatch' && issue.message.includes('防水')));
  const modelMismatch = check('半青皮，皮面厚 1.2 毫米，云栖款也适用。');
  assert(modelMismatch.some(issue => issue.code === 'model_mismatch' && issue.message.includes('云栖')));
  const scopeMissing = check('半青皮，皮面厚 1.2 毫米，纹理很清楚。');
  assert(scopeMissing.some(issue => issue.code === 'model_scope_missing' && issue.severity === 'advisory'));
  // 没引用任何卖点却写数字 → 不能核对，硬标。
  const noRef = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: '皮面厚 1.2 毫米。', sellingPointIds: [], evidenceRefs: [] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '点下方链接了解。' } }).issues;
  assert(noRef.some(issue => issue.code === 'evidence_mismatch' && issue.message.includes('没有引用')));
}

// 同一段可列举多款，但每个参数都要由对应款式单独支持。
{
  const evidenceRefs = evidenceRefsFromPoints([
    { id: 'sp1', title: '床箱深度', factText: '标准款床箱深度20cm', limits: [{ kind: 'model', text: '仅限标准款' }] },
    { id: 'sp2', title: '床箱深度', factText: '升级款床箱深度30cm', limits: [{ kind: 'model', text: '仅限升级款' }] },
  ]);
  const plan = planFor('sp1', { evidenceRefs });
  const check = (text: string) => checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text, sellingPointIds: ['sp1', 'sp2'], evidenceRefs: ['sp1', 'sp2'] },
    { label: '结尾', text: '点下方链接了解。', sellingPointIds: [] },
  ] }).issues;
  assert(check('标准款床箱深度30cm。').some(issue => issue.code === 'evidence_mismatch' && issue.severity === 'blocking'));
  assert(check('标准款床箱深度30cm，升级款床箱深度20cm。').some(issue => issue.code === 'evidence_mismatch'));
  assert.deepEqual(check('标准款床箱深度20cm，升级款床箱深度30cm。'), []);
}

// 8. 把详情页参数说成现场实测/亲测 → 硬标；原文自己写了实测才允许引用。
{
  const plan = planFor('sp1');
  const plain = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: '现场实测皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '点下方链接了解。' } });
  const issue = plain.issues.find(item => item.code === 'measurement_claim');
  assert(issue);
  assert.equal(issue!.severity, 'blocking');
  assert.match(issue!.message, /现场实测/);
  // 原文里本身就写「实测皮面厚 1.2 毫米」时可以照引（不把正常引用判错）。
  const quoted = checkViralCopyPlan({ plan: planFor('sp1', { evidenceRefs: evidenceRefsFromPoints([
    { ...POINTS[0]!, factText: '实测皮面厚 1.2 毫米，仅适用云朵款', evidenceQuote: '实测皮面厚 1.2 毫米，仅适用云朵款' },
  ]) }), segments: [
    { label: '卖点', text: '原文写着实测皮面厚 1.2 毫米。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '点下方链接了解。' } });
  assert.equal(quoted.issues.some(item => item.code === 'measurement_claim'), false);
}

// 8b. 真实采用并逐字引用的口播原声里的“实测/亲测”是固定原文，豁免改写口吻检查；纯配音句仍拦。
{
  const plan = planFor('sp1');
  const tail = { label: '逼单', text: '想看细节，点下方链接。', sellingPointIds: [], evidenceRefs: [], actionRefs: [] };
  const voiceLine = '我亲测过这款沙发，坐下去真的很稳当。';
  const voiceSegment = { label: '钩子', text: voiceLine, sellingPointIds: [], evidenceRefs: [], actionRefs: [] };
  const trusted = checkViralCopyPlan({ plan, segments: [voiceSegment, tail],
    draftEnding: { type: 'cta', text: tail.text }, exemptVoiceLines: [voiceLine] });
  assert.equal(trusted.issues.some(item => item.code === 'measurement_claim'), false,
    '已采用且逐字引用的口播原声不按改写口吻拦亲测/实测');
  for (const text of [voiceLine + '现场实测99cm。', '现场实测99cm。' + voiceLine]) {
    const mixed = checkViralCopyPlan({ plan, segments: [{ ...voiceSegment, text }, tail], exemptVoiceLines: [voiceLine] });
    assert(mixed.issues.some(item => item.code === 'measurement_claim' && item.severity === 'blocking'));
    assert(mixed.issues.some(item => item.code === 'evidence_mismatch' && item.severity === 'blocking'));
  }
  const dubbed = checkViralCopyPlan({ plan, segments: [voiceSegment, tail],
    draftEnding: { type: 'cta', text: tail.text }, exemptVoiceLines: [] });
  assert(dubbed.issues.some(item => item.code === 'measurement_claim' && item.severity === 'blocking'),
    '纯配音句出现亲测仍按实测口吻拦');
}

// 8c. 候选口播池里的台词没有被真正采用时，正文只是它的子串不构成原声豁免：实测口吻与无据数字照样拦。
{
  const plan = planFor('sp1');
  const tail = { label: '逼单', text: '想看细节，点下方链接。', sellingPointIds: [], evidenceRefs: [], actionRefs: [] };
  const candidateLine = '我现场实测这款沙发皮面厚 1.2 毫米，坐下去真的很稳当。';
  const fragment = '现场实测这款沙发皮面厚 1.2 毫米';
  assert(candidateLine.includes(fragment) && fragment.length >= 4);
  const fragmentResult = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: `${fragment}，仅云朵款适用。`, sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    tail,
  ], draftEnding: { type: 'cta', text: tail.text }, exemptVoiceLines: [candidateLine] });
  assert(fragmentResult.issues.some(item => item.code === 'measurement_claim' && item.severity === 'blocking'),
    '候选口播的子串不是逐字采用的原声，仍拦现场实测口吻');
  const numericCandidate = '我拿尺子量了，这款皮面足足有 3.8 毫米厚，真的扎实。';
  const numericFragment = '拿尺子量了，这款皮面足足有 3.8 毫米厚';
  assert(numericCandidate.includes(numericFragment));
  const numericResult = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: `${numericFragment}。`, sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    tail,
  ], draftEnding: { type: 'cta', text: tail.text }, exemptVoiceLines: [numericCandidate] });
  assert(numericResult.issues.some(item => item.code === 'evidence_mismatch' && item.severity === 'blocking'
    && /3\.8/.test(item.message)), '候选口播子串里的无据数字 3.8 仍被拦');
  assert(numericResult.issues.some(item => item.code === 'measurement_claim' && item.severity === 'blocking'),
    '候选口播子串里的拿尺子量仍按实测口吻拦');
}

// 9. 动作/对象/前后状态与候选相反或未给出 → 硬标；未引用候选动作的动作描述只黄标；不确定原因只黄标。
{
  const planSp1 = planFor('sp1');
  const tail = { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] };
  const checkSp1 = (text: string, actionRefs: string[]) => checkViralCopyPlan({ plan: planSp1, segments: [
    { label: '卖点', text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '演示', text, sellingPointIds: ['sp1'], evidenceRefs: ['sp1'], actionRefs },
    tail,
  ], draftEnding: { text: '点下方链接了解。' } }).issues;
  const reverse = checkSp1('把书取走。', ['M84:a1']);
  assert(reverse.some(issue => issue.code === 'action_mismatch' && issue.severity === 'blocking' && /动作方向不符/.test(issue.message)));
  const unknown = checkSp1('把书放上书架。', ['M00:z9']);
  assert(unknown.some(issue => issue.code === 'action_mismatch' && issue.message.includes('不在本题候选动作')));
  const state = checkSp1('书在手里，还没放好。', ['M84:a1']);
  assert(state.some(issue => issue.code === 'action_mismatch' && /前后状态不符/.test(issue.message)));
  const objectIssues = checkViralCopyPlan({ plan: planFor('sp3'), segments: [
    { label: '卖点', text: '床头可放绘本和书。', sellingPointIds: ['sp3'], evidenceRefs: ['sp3'] },
    { label: '演示', text: '把绘本放上书架。', sellingPointIds: ['sp3'], evidenceRefs: ['sp3'], actionRefs: ['M29:a1'] },
    tail,
  ], draftEnding: { text: '点下方链接了解。' } }).issues;
  assert(objectIssues.some(issue => issue.code === 'action_mismatch' && /动作对象不符/.test(issue.message)));
  const unverified = checkSp1('把绘本放上书架。', []);
  assert(unverified.some(issue => issue.code === 'action_unverified' && issue.severity === 'advisory'));
  // M77:b1 带不确定原因 → 引用只黄标，不阻断。
  const planSp3 = planFor('sp3');
  const uncertain = checkViralCopyPlan({ plan: planSp3, segments: [
    { label: '卖点', text: '床头可放绘本和书。', sellingPointIds: ['sp3'], evidenceRefs: ['sp3'] },
    { label: '演示', text: '把书放上书架。', sellingPointIds: ['sp3'], evidenceRefs: ['sp3'], actionRefs: ['M77:b1'] },
    { ...tail, text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '点下方链接了解。' } }).issues;
  assert(uncertain.some(issue => issue.code === 'action_unverified' && issue.severity === 'advisory'));
  assert.equal(uncertain.some(issue => issue.code === 'action_mismatch' && issue.severity === 'blocking'), false);
}

// 10. 缺结尾/声明的结尾不在正文：repairable；覆盖不足：advisory。
{
  const plan = planFor('sp1');
  const missing = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '收尾', text: '今天就介绍到这里。', sellingPointIds: [], evidenceRefs: [] },
  ] });
  const ending = missing.issues.find(item => item.code === 'ending_missing');
  assert(ending);
  assert.equal(ending!.severity, 'repairable');
  assert.deepEqual(ending!.segmentIndexes, [1]);
  const mismatched = checkViralCopyPlan({ plan, segments: [
    { label: '卖点', text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '快去橱窗下单吧。' } as ViralCopyCheckEnding });
  assert(mismatched.issues.some(item => item.code === 'ending_missing' && /没有出现在最后一段/.test(item.message)));
  const thin = checkViralCopyPlan({ plan: planFor('sp1', { coverage: { complete: false, reasons: ['缺动作证据'] } }), segments: [
    { label: '卖点', text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'] },
    { label: '逼单', text: '点下方链接了解。', sellingPointIds: [], evidenceRefs: [] },
  ], draftEnding: { text: '点下方链接了解。' } });
  assert(thin.issues.some(item => item.code === 'coverage_insufficient' && item.severity === 'advisory'));
}

// 11. 改稿重验（纯函数）：只重查改动行/邻句；证据/动作/续写/口播释放与新引用占用都返回。
{
  const plan = planFor('sp1');
  const lines: ViralCopyLine[] = [
    { index: 1, text: '半青皮到底怎么样？', paragraph: '钩子', sellingPointIds: ['sp1'], isVoiceOver: false, voIndex: null },
    { index: 2, text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', paragraph: '卖点', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'], isVoiceOver: false, voIndex: null },
    { index: 3, text: '想看细节，点下方链接。', paragraph: '逼单', sellingPointIds: [], isVoiceOver: false, voIndex: null },
  ];
  // 改第 2 行：数字改成 1.5 → 红标挂在第 2 行；未改动且无关的第 1/3 行不挂计划标。
  const edited = lines.map(line => line.index === 2 ? { ...line, text: '半青皮，皮面厚 1.5 毫米，仅云朵款适用。' } : line);
  const bad = revalidateViralCopyLines({ lines: edited, editedLineIndexes: [2], plan,
    knownVoiceLines: ['养猫三年，我终于敢买真皮沙发了。', '预算想买真皮沙发的，机会来了。'] });
  assert.deepEqual(bad.affectedLineIndexes, [1, 2, 3]);
  assert(bad.planBlocking.some(item => item.code === 'evidence_mismatch'));
  assert(bad.flags.some(item => item.lineIndex === 2 && item.flag.level === 'red' && /1.5/.test(item.flag.text)));
  assert.equal(bad.flags.some(item => item.lineIndex === 1 && /写稿计划/.test(item.flag.text)), false);
  // 连续性：第 1 行是口播提问（真实原声），改第 2 行跑题后 → 只报邻句连续性。
  const broken = lines.map(line => line.index === 2 ? { ...line, text: '今天天气不错，出门逛了逛。', evidenceRefs: undefined } : line);
  broken[0] = { ...broken[0]!, text: '预算想买真皮沙发的，机会来了？', isVoiceOver: true, voIndex: 0 };
  const continuity = revalidateViralCopyLines({ lines: broken, editedLineIndexes: [2], plan,
    knownVoiceLines: ['预算想买真皮沙发的，机会来了？'] });
  assert(continuity.flags.some(item => item.lineIndex === 1 && /连续性问题|连续/.test(item.flag.text)), '提问＋紧接后文跑题要报连续性');
  // 口播：改掉原已采用的口播 → 释放；改出新引用其他已知台词 → 记偷用；同一句出现两次 → 重复。
  const voiceLine = '预算想买真皮沙发的，机会来了。';
  const baseVoice: ViralCopyLine[] = [
    { index: 1, text: voiceLine, paragraph: '钩子', sellingPointIds: [], isVoiceOver: true, voIndex: 0 },
    { index: 2, text: '半青皮，皮面厚 1.2 毫米，仅云朵款适用。', paragraph: '卖点', sellingPointIds: ['sp1'], evidenceRefs: ['sp1'], isVoiceOver: false, voIndex: null },
    { index: 3, text: '想看细节，点下方链接。', paragraph: '逼单', sellingPointIds: [], isVoiceOver: false, voIndex: null },
  ];
  const released = revalidateViralCopyLines({ lines: baseVoice.map(line => line.index === 1
    ? { ...line, text: '先看这张沙发的皮面。', isVoiceOver: false, voIndex: null } : line),
    editedLineIndexes: [1], plan, knownVoiceLines: [voiceLine, '养猫三年，我终于敢买真皮沙发了。'],
    assignedVoiceLine: voiceLine, previousBodyText: [voiceLine, baseVoice[1]!.text, baseVoice[2]!.text].join('\n') });
  assert.equal(released.voice.adopted, false);
  assert.equal(released.voice.released, true, '原分配台词不在正文后要能看出名额已释放');
  const stolen = revalidateViralCopyLines({ lines: baseVoice.map(line => line.index === 1
    ? { ...line, text: '养猫三年，我终于敢买真皮沙发了。', isVoiceOver: false, voIndex: null } : line),
    editedLineIndexes: [1], plan, knownVoiceLines: [voiceLine, '养猫三年，我终于敢买真皮沙发了。'],
    assignedVoiceLine: null, previousBodyText: baseVoice.map(line => line.text).join('\n') });
  assert(stolen.voice.unauthorizedLines.includes('养猫三年，我终于敢买真皮沙发了。'));
  assert(stolen.flags.some(item => item.lineIndex === 1 && item.flag.level === 'red' && /未分配给本条的口播/.test(item.flag.text)));
  const duplicated = revalidateViralCopyLines({ lines: [baseVoice[0]!, { ...baseVoice[0]!, index: 2 }, baseVoice[2]!],
    editedLineIndexes: [2], plan, knownVoiceLines: [voiceLine], assignedVoiceLine: voiceLine,
    previousBodyText: baseVoice.map(line => line.text).join('\n') });
  assert.equal(duplicated.voice.duplicate, true);
  assert(duplicated.flags.some(item => item.lineIndex === 2 && /出现多次/.test(item.flag.text)));
  // 短已知台词被「已分配」长台词逐字包含：只是同一次原声，不算未分配偷用；独立出现才报。
  const longAssigned = '预算想买真皮沙发的，机会来了，先看看这张半青皮沙发。';
  const shortKnown = '机会来了';
  const containedLines: ViralCopyLine[] = [
    { index: 1, text: longAssigned, paragraph: '钩子', sellingPointIds: [], isVoiceOver: true, voIndex: 0 },
    baseVoice[1]!, baseVoice[2]!,
  ];
  const contained = revalidateViralCopyLines({ lines: containedLines, editedLineIndexes: [1], plan,
    knownVoiceLines: [longAssigned, shortKnown], assignedVoiceLine: longAssigned,
    previousBodyText: containedLines.map(line => line.text).join('\n') });
  assert.equal(contained.voice.adopted, true);
  assert.deepEqual(contained.voice.unauthorizedLines, [], '已分配长句内含的短已知台词不算偷用');
  assert.equal(contained.flags.some(item => /未分配给本条的口播/.test(item.flag.text)), false);
  const independentUse: ViralCopyLine[] = containedLines.map(line => line.index === 3
    ? { ...line, text: '想看细节，机会来了，点下方链接。' } : line);
  const independent = revalidateViralCopyLines({ lines: independentUse, editedLineIndexes: [3], plan,
    knownVoiceLines: [longAssigned, shortKnown], assignedVoiceLine: longAssigned,
    previousBodyText: containedLines.map(line => line.text).join('\n') });
  assert.deepEqual(independent.voice.unauthorizedLines, [shortKnown], '已分配长句外的独立短句仍要报');
  assert(independent.flags.some(item => item.lineIndex === 3 && item.flag.level === 'red' && /未分配给本条的口播/.test(item.flag.text)));
  const longerUnassigned = '预算想买真皮沙发的，机会来了，先看看这张半青皮沙发，今天下单更划算。';
  const longerKnown = revalidateViralCopyLines({ lines: containedLines.map(line => line.index === 1
    ? { ...line, text: longerUnassigned } : line), editedLineIndexes: [1], plan,
    knownVoiceLines: [longAssigned, longerUnassigned], assignedVoiceLine: longAssigned,
    previousBodyText: containedLines.map(line => line.text).join('\n') });
  assert.deepEqual(longerKnown.voice.unauthorizedLines, [longerUnassigned], '较长的未分配台词不能被已分配长句掩盖');
  assert.equal(released.needsReplan, false, '干净改稿不无故标红');
  assert.equal(bad.needsReplan, true);
}

// 04：确定性对照给出的候选清单（包括空数组）优先；为空的已验证候选不得退回按卖点标题匹配素材文字标签。
{
  const verifiedEmpty = candidateActionsFromMaterials(MATERIALS, '淘宝信息流', {
    id: 'point-x', title: '半青皮', materialCodes: [], footageVerified: true, hasFootage: false,
  });
  assert.deepEqual(verifiedEmpty, [], '已验证候选为空时，不能拿素材标签里的半青皮字样凑候选动作');
  const verifiedHit = candidateActionsFromMaterials(MATERIALS, '淘宝信息流', {
    id: 'point-x', title: '半青皮', materialCodes: ['M84'], footageVerified: true, hasFootage: true,
  });
  assert.deepEqual(verifiedHit.map(action => action.id), ['M84:a1'], '只消费确定性对照给出的候选编号');
  const legacyFallback = candidateActionsFromMaterials(MATERIALS, '淘宝信息流', {
    id: 'point-x', title: '半青皮', hasFootage: null,
  });
  assert.deepEqual(legacyFallback.map(action => action.id), ['M84:a1'], '旧数据没有 footageVerified 时保留原兼容行为');
}
