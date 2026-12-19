// 最终审查修复：文案/证据规则集中到 copy-rules.ts 的跨模块一致性回归。
// 纯函数测试（无 DB / 无模型 / 无网络）：规划校验、旧写稿计划检查、按题写稿检查与摘要校验必须用同一套
// 单位/数字、材质/说法、现场实测、演示与承诺口径，补上 亿/千/百/米/km/ml/l 等此前只在部分模块存在的单位。
import assert from 'node:assert/strict';
import {
  canonicalUnitOf, demoClaimHitsOf, demoShowcaseHitsOf, guaranteeHitsOf, numericUnitClaimsOf,
  quantityKeywordsOf, quantityPairsOf, specUnitMatchesOf, unitKeyOf,
} from '../lib/live-mixcut/viral/copy-rules.ts';
import { checkViralTopicTextEvidence } from '../lib/live-mixcut/viral/topic-plan.ts';
import { COPY_PLAN_VERSION, checkViralCopyPlan, type ViralCopyPlanFields } from '../lib/live-mixcut/viral/copy-plan.ts';
import { checkViralTopicCopy, type ViralTopicCopyContext } from '../lib/live-mixcut/viral/topic-copy-check.ts';
import { validateSellingPointSummaryDraft } from '../lib/live-mixcut/viral/selling-point-summary.ts';

// ---------------------------------------------------------------------------
// 1. 单位别名表：一个 canonical key，前后模块共用。
// ---------------------------------------------------------------------------
const UNIT_CASES: Array<[string, string]> = [
  ['亿', '亿'], ['千', '千'], ['百', '百'], ['公里', 'km'], ['千米', 'km'], ['km', 'km'],
  ['米', 'm'], ['m', 'm'], ['厘米', 'cm'], ['cm', 'cm'], ['毫米', 'mm'], ['mm', 'mm'],
  ['ml', 'ml'], ['毫升', 'ml'], ['l', 'l'], ['升', 'l'], ['kg', 'kg'], ['公斤', 'kg'],
  ['小时', 'h'], ['分钟', 'min'], ['％', '%'], ['%', '%'], ['℃', '℃'], ['平方米', '平方米'], ['万次', '万次'],
  ['瓦', 'w'],
];
for (const [alias, canonical] of UNIT_CASES) {
  const pairs = quantityPairsOf(`规格 3 ${alias}`);
  assert.equal(pairs[0]?.number, '3', `应抽出数字：${alias}`);
  assert.ok(pairs[0]?.unit, `应识别单位「${alias}」（旧 topic-plan 曾缺失 亿/千/百/米/km/ml/l）`);
  assert.equal(unitKeyOf(pairs[0]!.unit!), canonical, `单位「${alias}」的规范键`);
  assert.equal(canonicalUnitOf(alias), canonical, `摘要 canonical 与前后检查一致：${alias}`);
}

// ---------------------------------------------------------------------------
// 2. 数字+单位错误：规划检查与写稿计划检查必须同时判为不匹配（此前 topic-plan 漏判）。
// ---------------------------------------------------------------------------
function planFact(factText: string) {
  return {
    factId: 'f1', title: '卖点', factText, evidenceQuote: `详情页原文：${factText}`, detail: '',
    limits: [], applicableModels: [], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }], pageIndexes: [0],
    riskLevel: 'low', evidenceGate: 'passed', source: 'detail', checked: true, libraryId: 'lib', libraryRevision: 1,
  };
}
function copyPlanOf(factText: string): ViralCopyPlanFields {
  return {
    planVersion: COPY_PLAN_VERSION, primaryPointId: 'f1',
    buyerQuestion: {
      id: 'bq:f1', pointId: 'f1', topic: '卖点', text: '这款的卖点到底怎么样？', source: 'detail', evidenceQuote: factText,
    },
    evidenceRefs: [{
      index: 1, pointId: 'f1', title: '卖点', factText, evidenceQuote: factText, detail: '',
      limits: [], applicableModels: [], hasFootage: null, materialCodes: [], source: 'detail',
    }],
    candidateActions: [],
    ending: { kind: 'action_cta', questionId: 'bq:f1', textNeed: '最后一句给出明确行动引导', source: 'derived' },
    coverage: { complete: true, reasons: [] },
  };
}
const MISMATCH_CASES: Array<{ fact: string; claim: string; unit: string }> = [
  { fact: '转速 3 万', claim: '转速 3 亿', unit: '亿' },
  { fact: '配件 3 万', claim: '配件 3 千', unit: '千' },
  { fact: '刻度 3 级', claim: '刻度 3 百', unit: '百' },
  { fact: '线长 3 厘米', claim: '线长 3 米', unit: '米' },
  { fact: '线长 3 毫米', claim: '线长 3 km', unit: 'km' },
  { fact: '容量 3 升', claim: '容量 3 ml', unit: 'ml' },
  { fact: '容量 3 毫升', claim: '容量 3 l', unit: 'l' },
];
for (const item of MISMATCH_CASES) {
  const facts = [planFact(item.fact)] as never;
  const topicIssues = checkViralTopicTextEvidence({
    fields: [{ field: 'benefit', text: item.claim }], facts, verifiedCandidates: [], productModelNames: [],
  });
  assert.ok(topicIssues.some(issue => issue.code === 'unsupported_unit' && issue.message.includes('单位')),
    `topic-plan 应识别错误的单位「${item.unit}」：${JSON.stringify(topicIssues)}`);
  const planResult = checkViralCopyPlan({
    plan: copyPlanOf(item.fact),
    segments: [{ label: '卖点', text: item.claim, sellingPointIds: ['f1'], evidenceRefs: ['f1'], actionRefs: [] }],
  });
  assert.ok(planResult.issues.some(issue => issue.code === 'evidence_mismatch' && /单位/.test(issue.message)),
    `copy-plan 应与 topic-plan 同样识别错误单位「${item.unit}」：${JSON.stringify(planResult.issues)}`);
}
// 正确单位（含旧 topic-plan 缺失的单位）两边都通过单位核对。
for (const item of [
  { fact: '转速 3 亿', claim: '转速 3 亿' }, { fact: '线长 3 米', claim: '线长 3 米' },
  { fact: '线长 3 公里', claim: '线长 3 km' }, { fact: '容量 3 毫升', claim: '容量 3 ml' }, { fact: '容量 3 升', claim: '容量 3 l' },
]) {
  const topicIssues = checkViralTopicTextEvidence({
    fields: [{ field: 'benefit', text: item.claim }], facts: [planFact(item.fact)] as never, verifiedCandidates: [], productModelNames: [],
  });
  assert.equal(topicIssues.some(issue => issue.code === 'unsupported_unit'), false, `同单位写法应通过：${item.fact}`);
  const planResult = checkViralCopyPlan({
    plan: copyPlanOf(item.fact),
    segments: [{ label: '卖点', text: item.claim, sellingPointIds: ['f1'], evidenceRefs: ['f1'], actionRefs: [] }],
  });
  assert.equal(planResult.issues.some(issue => issue.code === 'evidence_mismatch' && /单位/.test(issue.message)), false);
}

// ---------------------------------------------------------------------------
// 3. 现场实测 / 演示 / 承诺：同一份规则，同一段文字在两个检查器里都被抓到。
// ---------------------------------------------------------------------------
const measurement = '现场实测床头置物板承重更强';
const measurementFacts = [planFact('床头置物板可放绘本')] as never;
assert.ok(checkViralTopicTextEvidence({ fields: [{ field: 'benefit', text: measurement }], facts: measurementFacts, verifiedCandidates: [], productModelNames: [] })
  .some(issue => issue.code === 'unsupported_measurement' && issue.token === '现场实测'));
assert.ok(checkViralCopyPlan({ plan: copyPlanOf('床头置物板可放绘本'), segments: [{ label: '卖点', text: measurement, sellingPointIds: ['f1'], evidenceRefs: ['f1'], actionRefs: [] }] })
  .issues.some(issue => issue.code === 'measurement_claim' && /现场实测/.test(issue.message)));

function topicContext(over: Partial<ViralTopicCopyContext> = {}): ViralTopicCopyContext {
  return {
    planId: 'tp_1', planRevision: 1, planSource: 'manual', platform: '淘宝信息流',
    scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子', buyerQuestion: '孩子刚睡着，绘本怎么就近收好？',
    angle: '从合上书到放回床头切入', howProductSolves: '床头置物板可放绘本', benefit: '床边更利落',
    primaryPointId: 'f1', primaryPointTitle: '床头置物', auxiliaryPoints: [],
    audience: { id: 'a1', name: '亲子共读家庭', origin: 'ai', source: 'ai_auto', isHypothesis: true, hypothesisNote: '创作假设' },
    voiceMode: 'mixed', voiceModeLabel: '原声＋配音', copies: 1, uncertainties: [],
    boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '缺镜：本批没有可用画面', note: '只按文字依据说明' },
    evidenceStatus: 'unavailable', staleReasons: [],
    facts: [{
      factId: 'f1', title: '床头置物', factText: '床头置物板可放绘本', evidenceQuote: '详情页原文：床头置物板可放绘本',
      detail: '', limits: [], applicableModels: [], evidenceRefs: [], source: 'detail',
    }],
    candidates: [],
    ...over,
  };
}
const demoText = '镜头拍到床头置物板，把绘本放回原位。';
const demoPlanIssues = checkViralTopicTextEvidence({ fields: [{ field: 'benefit', text: demoText }], facts: [planFact('床头置物板可放绘本')] as never, verifiedCandidates: [], productModelNames: [] });
assert.ok(demoPlanIssues.some(issue => issue.code === 'unsupported_demo'), '规划检查：无候选却写「拍到」→ unsupported_demo');
const demoCopyIssues = checkViralTopicCopy({ topic: topicContext(), segments: [{ label: '演示', text: demoText }] });
assert.ok(demoCopyIssues.some(issue => issue.code === 'unverified_demo' && issue.severity === 'blocking'), '按题写稿检查：同一句「拍到」必须同样拦（旧 DEMO_RE 漏「拍到」）');
for (const phrase of ['实拍演示一下', '镜头拍到放回的动作', '演示给你看', '亲测有效']) {
  assert.ok(demoClaimHitsOf(phrase).length > 0, `演示口吻词表应覆盖「${phrase}」`);
  assert.deepEqual(demoShowcaseHitsOf(phrase), demoClaimHitsOf(phrase), '前后演示命中同一份规则');
  assert.ok(checkViralTopicCopy({ topic: topicContext(), segments: [{ label: '演示', text: phrase }] }).some(issue => issue.code === 'unverified_demo'));
}
const promiseText = '床头置物板放上就不会吵醒孩子，一定不塌陷。';
assert.ok(guaranteeHitsOf(promiseText).length > 0);
assert.ok(checkViralTopicCopy({ topic: topicContext(), segments: [{ label: '卖点', text: promiseText }] })
  .some(issue => issue.code === 'unproven_promise' && issue.severity === 'blocking'));
assert.deepEqual(guaranteeHitsOf('一定要看看'), [], '泛用「一定要」不是效果承诺');

// ---------------------------------------------------------------------------
// 4. 规格单位命中：额外单位（米/km/ml/l/公里…）也计入平铺规格检查，不再漏判。
// ---------------------------------------------------------------------------
const specHits = specUnitMatchesOf('高 3 米，长 5 km，容量 2 ml，重 4 kg，转速 5 亿');
assert.equal(specHits.length, 5, `规格单位应全部命中：${JSON.stringify(specHits)}`);
const flatSpec = checkViralTopicCopy({
  topic: topicContext({ scene: '门厅换鞋场景', painPoint: '鞋柜太窄', buyerQuestion: '窄门厅怎么放鞋？' }),
  segments: [
    { label: '规格', text: '整机高 3 米，线长 5 km。' },
    { label: '规格2', text: '水箱 2 ml，整体 4 kg。' },
  ],
});
assert.ok(flatSpec.some(issue => issue.code === 'flat_spec' && issue.severity === 'repairable'), '新增单位同样触发平铺规格提示');

// ---------------------------------------------------------------------------
// 5. 限定关键词：copy-check 的关键词与统一单位表同源，保留「200万次→200万」旧口径。
// ---------------------------------------------------------------------------
assert.deepEqual(quantityKeywordsOf('产品做过 200 万次耐折测试，线长 3 公里'), ['200万', '3公里']);
assert.deepEqual(quantityKeywordsOf('转速 5 亿转，容量 2 ml'), ['5亿', '2ml']);

// ---------------------------------------------------------------------------
// 6. 摘要校验：单位 canonical 与前后检查一致（厘米/cm、公斤/kg、毫升/ml、米/m、小时/h…）。
// ---------------------------------------------------------------------------
assert.deepEqual(numericUnitClaimsOf('长 3 米，重 2 公斤，容量 5 毫升，时长 2 小时').map(item => item.unit), ['m', 'kg', 'ml', 'h']);
assert.deepEqual(numericUnitClaimsOf('长 300 cm，重 2000 g，容量 500 ml').map(item => item.unit), ['cm', 'g', 'ml']);
for (const [aliasA, aliasB] of [['厘米', 'cm'], ['毫米', 'mm'], ['千克', 'kg'], ['公斤', 'kg'], ['米', 'm'], ['小时', 'h'], ['分钟', 'min'], ['％', '%']] as const) {
  assert.equal(canonicalUnitOf(aliasA), canonicalUnitOf(aliasB), `摘要与检查同一 canonical：${aliasA}/${aliasB}`);
}
// 同一主题里 3 米 与 5 m 是同一单位两个值，摘要只写一个值会被拒（旧 canonicalUnit('米') 与 unitKeyOf 曾漂移）。
const groups = [{
  input: { id: 'g1', title: '线长', factIds: ['f1', 'f2'], limits: [] },
  members: [
    { title: '线长', fact: '线长 3 米', evidenceQuote: '线长 3 米', limits: [] },
    { title: '线长', fact: '线长 5 m', evidenceQuote: '线长 5 m', limits: [] },
  ],
}];
const conflict = validateSellingPointSummaryDraft({
  productSummary: '产品概括', themes: [{ title: '线长', detail: '线长 3 米', kind: 'core', groupIds: ['g1'] }],
} as never, groups as never, '');
assert.equal(conflict.ok, false);
assert.match(conflict.ok ? '' : conflict.issue, /多个数字|同一单位|线长/);

console.log('PASS viral-copy-rules-consistency: 单位 canonical / 前后单位校验一致 / 现场实测与演示承诺同源 / 新增规格单位 / 限定关键词 / 摘要 canonical 一致');
