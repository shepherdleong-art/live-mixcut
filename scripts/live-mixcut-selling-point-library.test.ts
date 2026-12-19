// 工单 07 共享卖点库纯模型测试：六态筛选、分母口径、去重计数、仅资料分组、待对照/旧库不伪造。
import assert from 'node:assert/strict';
import {
  buildSellingPointLibraryModel, resolveSellingPointBatchScope,
  type SellingPointLibraryModel,
} from '../components/live-mixcut/viral/selling-point-library-model.ts';
import type { ViralSellingPointSummary } from '../lib/live-mixcut/viral/selling-point-summary.ts';
import type { ViralSellingPointView } from '../lib/live-mixcut/viral/selling-points.ts';
import type { ViralSellingPointComparisonView } from '../lib/live-mixcut/viral/selling-point-comparison.ts';

const checked = new Set<string>(['f1']);
const points: ViralSellingPointView[] = ['f1', 'f2', 'f3', 'f4'].map((id, index) => ({
  id, ordinal: index, title: `事实${id}`, factText: `原文${id}`, detail: `详解${id}`, evidence: `依据${id}`,
  limits: id === 'f1' ? [{ kind: 'model', text: '仅标准款' }, { kind: 'source', text: '来自检测报告' }] : [],
  checked: checked.has(id), pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }],
  riskLevel: id === 'f1' ? 'high' : 'low', evidenceGate: 'passed',
}));

const summary: ViralSellingPointSummary = {
  version: 'viral-selling-point-summary/1',
  productSummary: '这款产品有核心卖点甲与乙。',
  generatedAt: '2026-12-18T00:00:00.000Z',
  model: null,
  themes: [
    { id: 'th-a', ordinal: 0, title: '主题甲', detail: '主题甲详解', kind: 'core', factIds: ['f1', 'f2'],
      visibleRequirements: [
        { id: 'r1', text: '看到动作甲', factIds: ['f1'] },
        { id: 'r2', text: '看到动作乙', factIds: ['f2'] },
      ] },
    { id: 'th-b', ordinal: 1, title: '主题乙', detail: '主题乙详解', kind: 'core', factIds: ['f3'],
      visibleRequirements: [{ id: 'r3', text: '看到动作丙', factIds: ['f3'] }] },
    { id: 'th-c', ordinal: 2, title: '规格与认证资料', detail: '仅文字资料', kind: 'info_only', factIds: ['f4'],
      visibleRequirements: [] },
  ],
};
const summaryAny = summary as unknown as ViralSellingPointSummary;

function candidate(materialCode: string, requirementId: string): Record<string, unknown> {
  return {
    assetId: `asset-${materialCode}`, contentFingerprint: `fp-${materialCode}`, logicalCode: materialCode,
    bindingId: `binding-${materialCode}`, fileName: `${materialCode}.mp4`, sourceId: null, sourceKind: null,
    sourceName: `${materialCode}.mp4`, sourcePath: `素材/${materialCode}.mp4`, sourceHealth: 'healthy',
    available: true, excluded: false, usableInUs: 600_000, usableOutUs: 2_500_000, usableRangeOrigin: 'manual',
    rangeStatus: 'current', platforms: [], outcome: 'candidate', accepted: true, libraryId: 'lib-1', libraryRevision: 2,
    themeId: requirementId === 'r3' ? 'th-b' : 'th-a', themeTitle: '主题', requirementId,
    requirementText: '要求', factIds: ['f1'], requirementFactIds: ['f1'],
    evidenceBindingKey: `ev-${materialCode}`, evidenceVersion: 'material-selling-point-evidence/1',
    evidenceMethod: 'material-selling-point-vision/1', summaryFingerprint: 'sf', requirementsFingerprint: 'rf',
    evidenceStatus: 'supported', status: 'supported', seen: true, subject: '产品', part: '床头',
    direction: '放入', observedAction: '放入', result: '成功', evidenceFrames: [3, 4], evidenceTimesUs: [600_000, 900_000],
    usableEvidenceFrames: [3, 4], usableEvidenceTimesUs: [600_000, 900_000], frameCount: 10,
    reason: '看到动作', supportReasons: ['画面看到'], opposeReasons: [], uncertainReasons: [], reasons: ['画面看到'],
  };
}
const comparison = {
  version: 'viral-selling-point-comparison/1', mode: 'targeted', status: 'complete', libraryId: 'lib-1', libraryRevision: 2,
  summaryVersion: 'viral-selling-point-summary/1', summaryFingerprint: 'sf', requirementsFingerprint: 'rf', batchId: 'b1',
  platform: null, materialRevision: 3, materialScopeFingerprint: 'msf', comparisonFingerprint: 'cf', analysisRunning: false,
  pendingReasons: [], pendingMaterials: [],
  scope: { version: 'viral-selling-point-comparison/1', batchId: 'b1', platform: null, platformFiltered: false, libraryId: 'lib-1',
    libraryRevision: 2, materialRevision: 3, totalThemes: 3, visibleThemes: 2, infoOnlyThemes: 1, totalRequirements: 3,
    visibleRequirements: 3, eligibleMaterialCount: 5, materialScopeFingerprint: 'msf',
    scopeNote: '共 3 个主题，其中 2 个含可见要求（计入覆盖率分母），1 个仅资料（不计入分母）；范围：全部平台平台可用。' },
  counts: {
    themes: { total: 3, visible: 2, matched: 0, partial: 1, uncertain: 1, missing: 0, pending: 0, infoOnly: 1 },
    requirements: { total: 3, visible: 3, matched: 1, uncertain: 0, missing: 2, pending: 0 },
    materials: { eligible: 5, withCurrentEvidence: 4, pending: 1, requirementCandidateCount: 2, distinctCandidateMaterials: 1 },
  },
  requirements: [],
  candidates: [],
  candidateMaterials: [],
  themes: [
    { themeId: 'th-a', ordinal: 0, title: '主题甲', detail: '主题甲详解', kind: 'core', status: 'partial', statusLabel: '部分匹配',
      factIds: ['f1', 'f2'], candidateMaterialCount: 1, candidates: [candidate('M84', 'r1'), candidate('M84', 'r2')],
      reviewCandidates: [], rejected: [candidate('M85', 'r2')], matchedRequirementIds: ['r1'], uncertainRequirementIds: [],
      missingRequirementIds: ['r2'], reasons: ['一项命中、一项缺镜'],
      requirements: [
        { requirementId: 'r1', themeId: 'th-a', themeTitle: '主题甲', text: '看到动作甲', factIds: ['f1'], status: 'matched',
          statusLabel: '已命中', candidateCount: 1, reviewCount: 0, rejectedCount: 0, candidates: [candidate('M84', 'r1')],
          reviewCandidates: [], rejected: [], reasons: ['看到动作甲'] },
        { requirementId: 'r2', themeId: 'th-a', themeTitle: '主题甲', text: '看到动作乙', factIds: ['f2'], status: 'missing',
          statusLabel: '缺镜', candidateCount: 0, reviewCount: 0, rejectedCount: 1, candidates: [], reviewCandidates: [],
          rejected: [candidate('M85', 'r2')], reasons: ['未看到动作乙'] },
      ] },
    { themeId: 'th-b', ordinal: 1, title: '主题乙', detail: '主题乙详解', kind: 'core', status: 'uncertain', statusLabel: '待确认',
      factIds: ['f3'], candidateMaterialCount: 0, candidates: [], reviewCandidates: [candidate('M86', 'r3')], rejected: [],
      matchedRequirementIds: [], uncertainRequirementIds: ['r3'], missingRequirementIds: [], reasons: ['证据方向存疑'],
      requirements: [
        { requirementId: 'r3', themeId: 'th-b', themeTitle: '主题乙', text: '看到动作丙', factIds: ['f3'], status: 'uncertain',
          statusLabel: '待确认', candidateCount: 0, reviewCount: 1, rejectedCount: 0, candidates: [],
          reviewCandidates: [candidate('M86', 'r3')], rejected: [], reasons: ['方向不明'] },
      ] },
    { themeId: 'th-c', ordinal: 2, title: '规格与认证资料', detail: '仅文字资料', kind: 'info_only', status: 'info_only', statusLabel: '仅资料',
      factIds: ['f4'], candidateMaterialCount: 0, candidates: [], reviewCandidates: [], rejected: [],
      matchedRequirementIds: [], uncertainRequirementIds: [], missingRequirementIds: [],
      reasons: ['仅资料：只作文字依据，不进入画面覆盖率或缺镜分母'], requirements: [] },
  ],
} as unknown as ViralSellingPointComparisonView;

function make(overrides: Partial<Parameters<typeof buildSellingPointLibraryModel>[0]> = {}): SellingPointLibraryModel {
  return buildSellingPointLibraryModel({
    points, summary: summaryAny, comparison, comparisonState: 'ready', filter: 'all', search: '', ...overrides,
  });
}

const model = make();
assert.equal(model.mode, 'summary');
assert.equal(model.comparisonReady, true);
assert.deepEqual(model.counts.themes, { total: 3, visible: 2, matched: 0, partial: 1, uncertain: 1, missing: 0, pending: 0, infoOnly: 1 });
assert.deepEqual(model.counts.requirements, { total: 3, visible: 3, matched: 1, uncertain: 1, missing: 1, pending: 0 });
assert.equal(model.counts.materials.distinctCandidateMaterials, 1, '同素材多要求去重计数=1');
assert.equal(model.counts.materials.requirementCandidateCount, 2, '要求×素材候选=2');
assert.deepEqual(model.filterCounts, { all: 3, pending: 0, matched: 0, partial: 1, uncertain: 1, missing: 0, info_only: 1 });
assert.deepEqual(model.coreFactIds, ['f1', 'f2', 'f3'], '核心全选排除仅资料 f4');
assert.deepEqual(model.infoOnlyFactIds, ['f4']);
assert.equal(model.checkedFactCount, 1);
assert.equal(model.allCoreSelected, false);
const themeA = model.themes[0]!;
assert.equal(themeA.selection, 'some', '局部勾选为半选（1/2）');
assert.equal(themeA.checkedCount, 1);
assert.equal(themeA.totalCount, 2);
assert.equal(themeA.statusLabel, '部分匹配');
assert.equal(themeA.candidateMaterialCount, 1);
assert.equal(themeA.requirements[0]!.statusLabel, '已命中');
assert.equal(themeA.requirements[1]!.statusLabel, '缺镜');
assert.equal(themeA.requirements[1]!.rejected.length, 1);
assert.match(model.scopeNote, /全部平台平台可用/, '口径说明沿 04 scopeNote');
assert.deepEqual(model.pendingReasons, []);

// 六态筛选/搜索
assert.deepEqual(make({ filter: 'uncertain' }).visibleThemes.map(row => row.themeId), ['th-b']);
assert.deepEqual(make({ filter: 'info_only' }).visibleThemes.map(row => row.themeId), ['th-c']);
assert.deepEqual(make({ filter: 'missing' }).visibleThemes, []);
assert.deepEqual(make({ search: '看到动作丙' }).visibleThemes.map(row => row.themeId), ['th-b'], '搜索匹配要求文本');
assert.deepEqual(make({ search: '主题乙详解' }).visibleThemes.map(row => row.themeId), ['th-b'], '搜索匹配主题详解');
assert.deepEqual(make({ filter: 'partial' }).visibleCoreThemes.map(row => row.themeId), ['th-a']);

// 批量范围：核心排除仅资料；筛选/展开/仅资料各自明确
const scopes = resolveSellingPointBatchScope(model, new Set(['th-a']));
assert.deepEqual(scopes.core.factIds, ['f1', 'f2', 'f3']);
assert.equal(scopes.core.includesInfoOnly, false);
assert.deepEqual(scopes.filtered.factIds, ['f1', 'f2', 'f3', 'f4']);
assert.deepEqual(scopes.expanded.factIds, ['f1', 'f2']);
assert.deepEqual(scopes.info_only.factIds, ['f4']);
// 已展开核心主题：仅资料主题被展开也不计入；描述/实际范围一致且明确排除仅资料。
const expandedInfoOnly = resolveSellingPointBatchScope(model, new Set(['th-c']));
assert.deepEqual(expandedInfoOnly.expanded.factIds, [], '展开仅资料主题不改变已展开核心主题范围');
assert.equal(expandedInfoOnly.expanded.includesInfoOnly, false);
assert.match(expandedInfoOnly.expanded.description, /排除仅资料 1 项/);
assert.match(expandedInfoOnly.expanded.description, /已展开的仅资料主题 1 个不计入/);
assert.equal(expandedInfoOnly.expanded.label, '已展开核心主题');
const expandedMixed = resolveSellingPointBatchScope(model, new Set(['th-a', 'th-c']));
assert.deepEqual(expandedMixed.expanded.factIds, ['f1', 'f2'], '展开核心+仅资料主题：范围只含核心主题事实');
assert.equal(expandedMixed.expanded.includesInfoOnly, false);
assert.deepEqual(expandedMixed.expanded.factIds, [...new Set([...expandedInfoOnly.expanded.factIds, ...expandedMixed.expanded.factIds])].filter(id => id !== 'f4'));
assert.deepEqual(expandedMixed.info_only.factIds, ['f4'], '仅资料范围独立，仍可单独全选 f4');
assert.deepEqual(expandedMixed.core.factIds, ['f1', 'f2', 'f3'], '核心全选不受展开仅资料影响');
assert.equal(expandedMixed.filtered.includesInfoOnly, true, '当前筛选（全部）含仅资料时如实标记');
const filteredInfo = resolveSellingPointBatchScope(make({ filter: 'info_only' }), new Set());
assert.deepEqual(filteredInfo.filtered.factIds, ['f4']);
assert.equal(filteredInfo.filtered.includesInfoOnly, true);
assert.deepEqual(filteredInfo.core.factIds, ['f1', 'f2', 'f3'], '筛选仅资料不改核心全选范围');

// 待对照/读取中/失败：不提前标缺镜或完成
const loading = make({ comparison: null, comparisonState: 'loading' });
assert.equal(loading.comparisonReady, false);
assert.equal(loading.themes.find(row => row.themeId === 'th-a')!.status, 'pending');
assert.equal(loading.themes.find(row => row.themeId === 'th-c')!.status, 'info_only');
assert.equal(loading.counts.themes.pending, 2);
assert.equal(loading.counts.themes.missing, 0);
assert.equal(loading.counts.themes.matched, 0);
assert.match(loading.scopeNote, /正在读取/);
assert.match(loading.pendingReasons.join(''), /正在读取/);
assert.equal(loading.filterCounts.pending, 2);
const failed = make({ comparison: null, comparisonState: 'error', comparisonError: '网络错误' });
assert.equal(failed.themes.find(row => row.themeId === 'th-a')!.status, 'pending');
assert.match(failed.themes.find(row => row.themeId === 'th-a')!.reasons.join(''), /读取失败：网络错误/);
assert.equal(failed.counts.themes.missing, 0);

// 待对照的 04 结果（status=pending）也保持 pending 与原因
const pendingComparison = {
  ...comparison,
  status: 'pending',
  pendingReasons: ['还有 2 条可用画面素材缺当前卖点库第 2 版的完整定向证据'],
  counts: { ...comparison.counts, themes: { total: 3, visible: 2, matched: 0, partial: 0, uncertain: 0, missing: 0, pending: 2, infoOnly: 1 },
    requirements: { total: 3, visible: 3, matched: 0, uncertain: 0, missing: 0, pending: 3 },
    materials: { eligible: 5, withCurrentEvidence: 3, pending: 2, requirementCandidateCount: 0, distinctCandidateMaterials: 0 } },
  themes: comparison.themes.map(row => row.kind === 'info_only' ? row : {
    ...row, status: 'pending', statusLabel: '待对照', candidates: [], reviewCandidates: [], rejected: [], candidateMaterialCount: 0,
    requirements: row.requirements.map(req => ({ ...req, status: 'pending', statusLabel: '待对照', candidates: [], reviewCandidates: [], rejected: [], candidateCount: 0, reviewCount: 0, rejectedCount: 0 })),
  }),
} as unknown as ViralSellingPointComparisonView;
const pendingView = make({ comparison: pendingComparison, comparisonState: 'ready' });
assert.equal(pendingView.themes[0]!.status, 'pending', 'pendingStatus 不提前标缺失');
assert.equal(pendingView.counts.themes.pending, 2);
assert.equal(pendingView.counts.themes.missing, 0);
assert.equal(pendingView.themes[0]!.requirements[0]!.status, 'pending');
assert.match(pendingView.pendingReasons.join(''), /定向证据/);

// 旧库无摘要：legacy 模式，不生成六态主题，可保留事实行由界面沿用
const legacy = buildSellingPointLibraryModel({ points, summary: null, comparison: null, comparisonState: 'ready' });
assert.equal(legacy.mode, 'legacy');
assert.deepEqual(legacy.themes, []);
assert.equal(legacy.counts.themes.total, 0);
assert.match(legacy.scopeNote, /旧格式|不生成六种/);
assert.equal(legacy.comparisonReady, false);
const empty = buildSellingPointLibraryModel({ points: [], summary: null, comparison: null, comparisonState: 'ready' });
assert.equal(empty.mode, 'empty');

// 仅资料摘要（info_only）：仅资料不计入可见主题/分母
const infoOnlyComparison = {
  ...comparison, mode: 'info_only', status: 'complete', pendingReasons: [], scope: { ...comparison.scope, totalThemes: 1, visibleThemes: 0, infoOnlyThemes: 1, totalRequirements: 0, visibleRequirements: 0, scopeNote: '共 1 个主题，全部为仅资料（不计入覆盖率或缺镜分母）；没有可见画面要求需要对照。' },
  counts: { themes: { total: 1, visible: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, pending: 0, infoOnly: 1 }, requirements: { total: 0, visible: 0, matched: 0, uncertain: 0, missing: 0, pending: 0 }, materials: { eligible: 5, withCurrentEvidence: 0, pending: 0, requirementCandidateCount: 0, distinctCandidateMaterials: 0 } },
  themes: [comparison.themes[2]!],
} as unknown as ViralSellingPointComparisonView;
const infoOnlySummary = { ...summary, themes: [summary.themes[2]!] } as unknown as ViralSellingPointSummary;
const infoOnly = buildSellingPointLibraryModel({ points, summary: infoOnlySummary, comparison: infoOnlyComparison, comparisonState: 'ready' });
assert.equal(infoOnly.comparisonReady, true);
assert.equal(infoOnly.counts.themes.visible, 0);
assert.equal(infoOnly.counts.themes.infoOnly, 1);
assert.equal(infoOnly.counts.themes.missing, 0);
assert.equal(infoOnly.themes[0]!.status, 'info_only');
assert.deepEqual(infoOnly.themes[0]!.requirements, []);

console.log('selling point library model passed: six states/filter, denominators, dedup counts, info-only grouping, pending/legacy no fake, batch scopes');
