/**
 * 03 工单纯计算验收：同证据分批、款式/限定隔离、逐项证据校验、缓存身份与缺项重试名单。
 * 不读数据库、不调模型、不碰真实媒体或用户数据。
 */
import assert from 'node:assert/strict';
import { normalizeSellingPointLimits } from '../lib/live-mixcut/viral/selling-point-rules.ts';
import {
  VIRAL_RECHECK_RULES_VERSION,
  cacheEntryForViralRecheck,
  estimateViralRecheckBatching,
  isUsableViralRecheckCacheEntry,
  parseViralRecheckBatchResponse,
  planViralRecheckBatches,
  validateViralRecheckResult,
  verifyViralRecheckQuote,
  viralRecheckCacheKey,
  viralRecheckGroupKey,
  viralRecheckStatsSummary,
  viralRecheckStyleSignature,
  type ViralRecheckItemInput,
  type ViralRecheckModelIdentity,
} from '../lib/live-mixcut/viral/recheck-batch.ts';

const tile = (index: number, width = 900, height = 640, top = 0) => ({
  index, mimeType: 'image/jpeg' as const, imageBase64: `synthetic-${index}`, width, height, top,
});
const tiles = [tile(1, 900, 640, 0), tile(2, 900, 640, 600), tile(3, 900, 640, 1200)];
const model: ViralRecheckModelIdentity = { id: 'fixture', name: '假模型', model: 'fixture-vision', executionScope: 'company' };

function item(index: number, overrides: Partial<ViralRecheckItemInput> = {}): ViralRecheckItemInput {
  return {
    index,
    pageIndex: 0,
    pageContentFingerprint: 'synthetic-page-0',
    tilePlanFingerprint: 'synthetic-plan-0',
    productName: 'RC005 储物床',
    applicableModels: [],
    claim: `座垫采用高回弹材料，第 ${index + 1} 条说明`,
    fact: `座垫采用高回弹材料，第 ${index + 1} 条说明`,
    limits: [],
    tileRefs: ['tile_1', 'tile_2'],
    tiles,
    ...overrides,
  };
}

// ── 同页、同切片集合、同款式与同限定的候选合批；限量拆批并给出离线统计 ────────
const sameEvidence = Array.from({ length: 8 }, (_, index) => item(index));
const stats = estimateViralRecheckBatching(sameEvidence, { maxBatchSize: 6 });
assert.deepEqual(stats, {
  items: 8, groups: 1, batches: 2, callsWithoutBatching: 8, callsWithBatching: 2,
  maxSavedCalls: 6, largestBatch: 6, largestGroup: 8,
});
assert.match(viralRecheckStatsSummary(stats), /8 条.*1 组.*2 批.*最多节省 6 次/);
const plans = planViralRecheckBatches({ items: sameEvidence, model, maxBatchSize: 6 });
assert.equal(plans.length, 2);
assert.deepEqual(plans.map(plan => plan.items.length), [6, 2]);
assert.deepEqual(plans.flatMap(plan => plan.items.map(entry => entry.index)), [0, 1, 2, 3, 4, 5, 6, 7], '批内顺序与候选顺序稳定');
assert.ok(plans.every(plan => plan.tiles.length === tiles.length), '每批共享同组切片');
assert.equal(new Set(plans.flatMap(plan => plan.items.map(entry => entry.itemId))).size, 8, 'itemId 在批内唯一');

// 无共享证据：每个不同证据集合各自单条，调用数不下降也不增加。
const disjoint = [item(20), item(21, { tiles: [tiles[2]!] }), item(22, { pageIndex: 1, pageContentFingerprint: 'synthetic-page-1' })];
const noShared = estimateViralRecheckBatching(disjoint);
assert.equal(noShared.groups, 3);
assert.equal(noShared.callsWithBatching, noShared.callsWithoutBatching);
assert.equal(noShared.maxSavedCalls, 0);

// ── 不同款式/尺寸/颜色/长度/限定、不同页与不同切片计划绝不共享结论 ───────────
const rcSmall = item(0, { claim: '储物空间 120L', fact: '储物空间 120L', limits: [{ kind: 'spec', text: '仅限小号 20cm 储物款' }] });
const rcLarge = item(1, { claim: '储物空间 120L', fact: '储物空间 120L', limits: [{ kind: 'spec', text: '仅限大号 30cm 储物款' }] });
const psCreamShort = item(2, { pageIndex: 1, pageContentFingerprint: 'page-ps', productName: 'PS838 边柜', claim: '长度适合小户型', fact: '长度适合小户型',
  limits: [{ kind: 'model', text: '仅限奶油白款' }, { kind: 'spec', text: '长度 1.8 米' }] });
const psBrownLong = item(3, { pageIndex: 1, pageContentFingerprint: 'page-ps', productName: 'PS838 边柜', claim: '长度适合小户型', fact: '长度适合小户型',
  limits: [{ kind: 'model', text: '仅限胡桃棕款' }, { kind: 'spec', text: '长度 2.4 米' }] });
const psCreamLong = item(4, { pageIndex: 1, pageContentFingerprint: 'page-ps', productName: 'PS838 边柜', claim: '长度适合小户型', fact: '长度适合小户型',
  limits: [{ kind: 'model', text: '仅限奶油白款' }, { kind: 'spec', text: '长度 2.4 米' }] });
const variants = [rcSmall, rcLarge, psCreamShort, psBrownLong, psCreamLong];
assert.equal(estimateViralRecheckBatching(variants).groups, 5, '不同储物尺寸、颜色、长度分别成组');
assert.equal(new Set(variants.map(viralRecheckStyleSignature)).size, 5);
const unchangedLimits = item(5, { limits: [{ kind: 'model', text: '仅限奶油白款' }] });
const changedLimitText = item(6, { limits: [{ kind: 'model', text: '仅限胡桃棕款' }] });
assert.notEqual(viralRecheckStyleSignature(unchangedLimits), viralRecheckStyleSignature(changedLimitText));
assert.equal(viralRecheckGroupKey(item(7)), viralRecheckGroupKey(item(8)), '相同页、计划与实际切片才同组');
assert.notEqual(viralRecheckGroupKey(item(7)), viralRecheckGroupKey(item(8, { tiles: [tiles[0]!, tiles[1]!] })), '实际切片集合不同不同组');
assert.notEqual(viralRecheckGroupKey(item(7)), viralRecheckGroupKey(item(8, { tilePlanFingerprint: 'other-plan' })));
assert.notEqual(viralRecheckGroupKey(item(7)), viralRecheckGroupKey(item(8, { pageContentFingerprint: 'other-content' })));

// ── 缓存身份：模型/范围/内容/切片/规则/限定任一变化都不命中 ─────────────────
const baseKeyItem = item(10, { claim: '座垫厚 12.5cm', fact: '座垫厚 12.5cm', limits: [{ kind: 'spec', text: '长度 2.4 米' }] });
const baseKey = viralRecheckCacheKey(baseKeyItem, model);
assert.equal(baseKey, viralRecheckCacheKey(structuredClone(baseKeyItem), structuredClone(model)), '相同输入与模型身份稳定');
assert.notEqual(baseKey, viralRecheckCacheKey(baseKeyItem, { ...model, id: 'other' }));
assert.notEqual(baseKey, viralRecheckCacheKey(baseKeyItem, { ...model, model: 'other-model' }));
assert.notEqual(baseKey, viralRecheckCacheKey(baseKeyItem, { ...model, executionScope: 'external' }), '运行方式不同不共用');
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, pageContentFingerprint: 'other-page' }, model));
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, tilePlanFingerprint: 'other-plan' }, model));
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, tiles: [tiles[0]!] }, model));
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, claim: '座垫厚 12.5cm 更耐用' }, model));
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, fact: '座垫厚 12.5cm 高回弹' }, model));
assert.notEqual(baseKey, viralRecheckCacheKey({ ...baseKeyItem, limits: [{ kind: 'spec', text: '长度 3.1 米' }] }, model));
const cacheEntry = cacheEntryForViralRecheck({ cacheKey: baseKey, quote: '座垫厚 12.5cm', accepted: true, issues: [] });
assert.ok(cacheEntry && cacheEntry.rulesVersion === VIRAL_RECHECK_RULES_VERSION);
assert.equal(isUsableViralRecheckCacheEntry(cacheEntry, baseKey), true);
assert.equal(isUsableViralRecheckCacheEntry(cacheEntry, 'other-key'), false, '缓存键不匹配视为未命中');
assert.equal(isUsableViralRecheckCacheEntry({ ...cacheEntry, rulesVersion: 'old/1' }, baseKey), false, '规则版本过期不命中');
assert.equal(cacheEntryForViralRecheck({ cacheKey: baseKey, quote: null, accepted: true }), null, '没有明确原文不能缓存为通过');

// ── 逐条校验：主张+事实+限定分别判断，整批不能互相担保 ──────────────────────
const accepts = (input: Parameters<typeof validateViralRecheckResult>[0]) => validateViralRecheckResult(input).accepted;
for (const fact of ['床箱深度30cm', '床箱深度20mm', '实木床箱深度20cm', '床箱深度20cm通过认证']) {
  assert.equal(accepts({ claim: '床箱深度20cm', quote: '床箱深度20cm', fact }), false, fact);
}
assert.equal(accepts({ claim: '不含真皮', quote: '不含真皮', fact: '含真皮' }), false);
assert.equal(accepts({ claim: '床箱深度20cm', quote: '床箱深度20cm', fact: '床箱深约20厘米' }), true);
const restricted = normalizeSellingPointLimits(['限豪华款']);
assert.equal(accepts({ claim: '床箱深度20cm', quote: '标准款床箱深度20cm', limits: restricted }), false);
assert.equal(accepts({ claim: '床箱深度20cm', quote: '豪华款床箱深度20cm', limits: restricted }), true);
assert.equal(accepts({ claim: '座垫厚 12 厘米', fact: '座垫厚 12 厘米', quote: '座垫厚 12cm（内部检测）' }), true, '厘米与 cm 是相同单位');
assert.equal(accepts({ claim: '座垫厚 12.5cm', fact: '座垫厚 12.5 厘米', quote: '座垫厚 12.5cm，加厚设计' }), true);
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', quote: '座垫厚 125cm' }), false, '12 不能借 125');
assert.equal(accepts({ claim: '座垫厚 125cm', fact: '座垫厚 125cm', quote: '座垫厚 125cm' }), true);
assert.equal(accepts({ claim: '座垫厚 12.5cm', fact: '座垫厚 12.5cm', quote: '座垫厚 125cm' }), false, '小数 12.5 不能借 125');
assert.equal(accepts({ claim: '座垫厚 125cm', fact: '座垫厚 125cm', quote: '座垫厚 12.5cm' }), false, '125 不能借小数 12.5');
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', quote: '座垫厚 12mm' }), false, '单位不一致不能通过');
assert.equal(accepts({ claim: '含 12cm 导轨', fact: '含 12cm 导轨', quote: '不含 12cm 导轨' }), false, '肯定主张不能借否定原文');
assert.equal(accepts({ claim: '不含 12cm 导轨', fact: '不含 12cm 导轨', quote: '不含 12cm 导轨' }), true);
assert.equal(accepts({ claim: '不含 12cm 导轨', fact: '不含 12cm 导轨', quote: '含 12cm 导轨' }), false, '否定主张不能借肯定原文');
assert.equal(accepts({ claim: '真皮接触面', fact: '真皮接触面', quote: '真皮接触面，触感细腻' }), true);
assert.equal(accepts({ claim: '真皮接触面', fact: '真皮接触面', quote: '实木接触面' }), false, '材质不一致');
assert.equal(accepts({ claim: '通过认证', fact: '通过认证', quote: '通过认证' }), true);
assert.equal(accepts({ claim: '通过认证', fact: '通过认证', quote: '通过检测' }), false, '认证词不一致');
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', limits: [{ kind: 'spec', text: '只适用于三人位 2.4 米规格' }],
  quote: '座垫厚 12cm，只适用于三人位 2.4 米规格' }), true);
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', limits: [{ kind: 'spec', text: '只适用于三人位 2.4 米规格' }],
  quote: '座垫厚 12cm' }), false, '规格限定缺失不能通过');
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', limits: [{ kind: 'model', text: '仅限奶油白款' }],
  quote: '座垫厚 12cm，仅限奶油白款' }), true);
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', limits: [{ kind: 'model', text: '仅限奶油白款' }],
  quote: '座垫厚 12cm，仅限胡桃棕款' }), false, '不同颜色款式不能借原文');
assert.equal(accepts({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', applicableModels: ['PS838'], quote: '座垫厚 12cm' }), false, '适用型号未出现');
const missing = verifyViralRecheckQuote({ claim: '座垫厚 12cm', fact: '座垫厚 12cm', quote: null });
assert.equal(missing.accepted, false);
assert.match(String(missing.reason), /原文|依据/);

// ── 响应解析：整批中缺项/重复冲突/格式错只让这些条目待重试，不连坐其他条目 ──
const parsed = parseViralRecheckBatchResponse({ items: [
  { itemId: 'r1', quote: '座垫厚 12cm' },
  { itemId: 'r2', quote: '甲' },
  { itemId: 'r2', quote: '乙' },
  { itemId: 'r3' },
  { itemId: 'r4', quote: null },
  { itemId: 'r999', quote: '无关' },
] }, ['r1', 'r2', 'r3', 'r4', 'r5']);
assert.deepEqual([...parsed.results.keys()], ['r1', 'r4']);
assert.deepEqual(parsed.conflicts, ['r2']);
assert.deepEqual(parsed.invalid, ['r3']);
assert.deepEqual(parsed.missing, ['r5']);
const invalidShape = parseViralRecheckBatchResponse({ nope: [] }, ['r1']);
assert.deepEqual(invalidShape.missing, ['r1']);
assert.deepEqual(invalidShape.invalid, ['r1']);

console.log('viral recheck batching: 同证据合批、款式隔离、逐项证据与缓存身份通过');
