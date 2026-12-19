// 最终审查修复（Primitive Obsession）：画面验证状态必须有显式标记，调用方不再从
// {hasFootage:null, materialCodes:[], footageVerified:true} 猜「未知/缺镜/有候选」。
// 同时保证旧快照（没有 verificationStatus 字段）仍按旧字段 fail-closed 读取。
import assert from 'node:assert/strict';
import { copyPointsForPlatform } from '../lib/live-mixcut/viral/copy-focus.ts';
import {
  viralFootageHintsForFacts, type ViralSellingPointComparisonView,
} from '../lib/live-mixcut/viral/selling-point-comparison.ts';
import { candidateActionsFromMaterials } from '../lib/live-mixcut/viral/copy-plan.ts';
import type { ViralSellingPointSummary } from '../lib/live-mixcut/viral/selling-point-summary.ts';
import type { ViralSellingPointView, ViralSellingPointsView } from '../lib/live-mixcut/viral/selling-points.ts';
import type { ViralCopySellingPoint } from '../lib/live-mixcut/viral/copywriter.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/material-catalog.ts';

// ---------------------------------------------------------------------------
// 1. copyPointsForPlatform：显式状态优先；旧快照无标记时保留旧推断。
// ---------------------------------------------------------------------------
const materials = [
  { logicalCode: 'M01', voiceOver: false, missing: [], platforms: [] },
  { logicalCode: 'M02', voiceOver: false, missing: [], platforms: ['抖音'] },
  { logicalCode: 'M03', voiceOver: false, missing: [], platforms: ['抖音'] },
] as unknown as ViralMaterialItem[];
const points = [
  { id: 'a', title: '有候选', verificationStatus: 'verified_candidates', hasFootage: true, footageVerified: true, materialCodes: ['M01', 'M02'] },
  { id: 'g', title: '候选均不适用当前平台', verificationStatus: 'verified_candidates', hasFootage: true, footageVerified: true, materialCodes: ['M02'] },
  { id: 'b', title: '未知', verificationStatus: 'unknown', hasFootage: null, footageVerified: true, materialCodes: [] },
  { id: 'c', title: '已确认缺镜', verificationStatus: 'verified_empty', hasFootage: false, footageVerified: true, materialCodes: [] },
  // 旧快照：没有 verificationStatus 字段。
  { id: 'd', title: '旧快照-编号有镜头', hasFootage: false, materialCodes: ['M01'] },
  { id: 'e', title: '旧快照-空数组未知', hasFootage: null, materialCodes: [] },
  { id: 'f', title: '旧快照-only false', hasFootage: false },
  { id: 'h', title: '旧快照-only null', hasFootage: null },
] as unknown as ViralCopySellingPoint[];
const scoped = new Map(copyPointsForPlatform(points, materials, '淘宝信息流').map(point => [point.id, point]));

assert.deepEqual(
  [scoped.get('a')!.hasFootage, scoped.get('a')!.materialCodes, scoped.get('a')!.verificationStatus],
  [true, ['M01'], 'verified_candidates'], '有候选：按当前平台可用素材收窄 materialCodes，仍显式 verified_candidates');
assert.deepEqual(
  [scoped.get('g')!.hasFootage, scoped.get('g')!.materialCodes, scoped.get('g')!.verificationStatus],
  [false, [], 'verified_empty'], '已验证候选在当前平台都不可用 → 显式 verified_empty（不是未知）');
assert.deepEqual(
  [scoped.get('b')!.hasFootage, scoped.get('b')!.materialCodes, scoped.get('b')!.verificationStatus],
  [null, [], 'unknown'], 'unknown 显式保持未知，不当缺镜也不当候选');
assert.deepEqual(
  [scoped.get('c')!.hasFootage, scoped.get('c')!.materialCodes, scoped.get('c')!.verificationStatus],
  [false, [], 'verified_empty'], 'verified_empty 保持缺镜');
assert.deepEqual(
  [scoped.get('d')!.hasFootage, scoped.get('d')!.verificationStatus],
  [true, 'verified_candidates'], '旧快照材料编号命中当前平台 → 有镜头');
assert.deepEqual(
  [scoped.get('e')!.hasFootage, scoped.get('e')!.verificationStatus],
  [null, 'unknown'], '旧快照空数组+null → 未知');
assert.deepEqual(
  [scoped.get('f')!.hasFootage, scoped.get('f')!.verificationStatus],
  [false, 'verified_empty'], '旧快照明确 false → 缺镜');
assert.deepEqual(
  [scoped.get('h')!.hasFootage, scoped.get('h')!.verificationStatus],
  [null, 'unknown'], '旧快照 true/null 不能证明当前平台有镜头 → 未知');

// ---------------------------------------------------------------------------
// 2. viralFootageHintsForFacts：新快照总是带 verificationStatus。
// ---------------------------------------------------------------------------
const view = {
  points: [{ id: 'f1', checked: true } as unknown as ViralSellingPointView],
  summary: {
    version: 'viral-selling-point-summary/1', productSummary: '产品概括', generatedAt: '2026-12-19T00:00:00.000Z', model: null,
    themes: [{
      id: 'th1', ordinal: 0, title: '主题', detail: 'd', kind: 'core', factIds: ['f1'],
      visibleRequirements: [{ id: 'r1', text: '看到放入', factIds: ['f1'] }],
    }],
  } as unknown as ViralSellingPointSummary,
} as unknown as Pick<ViralSellingPointsView, 'points' | 'summary'>;
function comparisonOf(mode: 'targeted' | 'legacy', status: 'complete' | 'pending',
  requirementStatus: 'matched' | 'missing' | 'uncertain' | 'pending', withCandidate = requirementStatus === 'matched') {
  const candidate = { material: { logicalCode: 'M01' } };
  const candidates = requirementStatus === 'matched' && withCandidate ? [candidate] : [];
  return {
    mode, status,
    themes: [{
      themeId: 'th1', ordinal: 0, title: '主题', detail: 'd', kind: 'core',
      status: requirementStatus === 'matched' ? 'matched' : requirementStatus === 'missing' ? 'missing'
        : requirementStatus === 'uncertain' ? 'uncertain' : 'pending',
      statusLabel: '', factIds: ['f1'], candidateMaterialCount: candidates.length,
      candidates: requirementStatus === 'matched' ? candidates : [], reviewCandidates: [], rejected: [],
      matchedRequirementIds: requirementStatus === 'matched' ? ['r1'] : [],
      uncertainRequirementIds: requirementStatus === 'uncertain' ? ['r1'] : [],
      missingRequirementIds: requirementStatus === 'missing' ? ['r1'] : [],
      reasons: [],
      requirements: [{
        requirementId: 'r1', themeId: 'th1', themeTitle: '主题', text: '看到放入', factIds: ['f1'],
        status: requirementStatus, statusLabel: '', candidateCount: candidates.length, reviewCount: 0, rejectedCount: 0,
        candidates, reviewCandidates: [], rejected: [], reasons: [],
      }],
    }],
  } as unknown as ViralSellingPointComparisonView;
}
const matchedHint = viralFootageHintsForFacts(view, comparisonOf('targeted', 'complete', 'matched')).get('f1')!;
assert.deepEqual(
  [matchedHint.hasFootage, matchedHint.materialCodes, matchedHint.footageVerified, matchedHint.verificationStatus],
  [true, ['M01'], true, 'verified_candidates'], '确定性对照命中候选 → 显式 verified_candidates');
const missingHint = viralFootageHintsForFacts(view, comparisonOf('targeted', 'complete', 'missing')).get('f1')!;
assert.deepEqual(
  [missingHint.hasFootage, missingHint.materialCodes, missingHint.footageVerified, missingHint.verificationStatus],
  [false, [], true, 'verified_empty'], '确定性对照缺镜 → 显式 verified_empty');
for (const [label, comp] of [
  ['待确认', comparisonOf('targeted', 'complete', 'uncertain')],
  ['待对照', comparisonOf('targeted', 'pending', 'pending')],
] as const) {
  const hint = viralFootageHintsForFacts(view, comp).get('f1')!;
  assert.deepEqual(
    [hint.hasFootage, hint.materialCodes, hint.footageVerified, hint.verificationStatus],
    [null, [], true, 'unknown'], `${label} → 显式 unknown（不冒充缺镜，也不冒充已验证候选）`);
}
assert.equal(viralFootageHintsForFacts(view, comparisonOf('legacy', 'complete', 'missing')).size, 0, '旧格式不启用确定性提示');
// 确定性对照里命中要求但候选列表为空：未知（不能当作已验证候选）。
const emptyMatched = viralFootageHintsForFacts(view, comparisonOf('targeted', 'complete', 'matched', false)).get('f1')!;
assert.equal(emptyMatched.verificationStatus, 'unknown');
assert.equal(emptyMatched.hasFootage, null);

// ---------------------------------------------------------------------------
// 3. copy-plan：显式标记存在时不再退回按卖点标题/素材标签文字匹配动作。
// ---------------------------------------------------------------------------
const materialWithAction = {
  logicalCode: 'M01', assetId: 'a1', contentFingerprint: 'fp1', platforms: [], sellingPoints: ['床头置物'],
  actions: ['放入'], usableInUs: 0, usableOutUs: 1_000_000,
  actionEvidence: {
    version: 'material-action-evidence/1',
    facts: [{
      id: 'a1', kind: 'transition', subject: '手', location: '床头', action: '放入', beforeStates: [], afterStates: [],
      startUs: 0, doneUs: 1_000_000, observedFromUs: 0, endUs: 1_000_000, evidenceTimesUs: [], uncertainReasons: [],
    }],
  },
} as unknown as ViralMaterialItem;
const unknownPoint = { id: 'p1', title: '床头置物', materialCodes: [], verificationStatus: 'unknown' } as unknown as ViralCopySellingPoint;
assert.deepEqual(candidateActionsFromMaterials([materialWithAction], '淘宝信息流', unknownPoint), [],
  'unknown 语义：不按标题匹配素材标签，不伪造候选动作');
const legacyPoint = { id: 'p1', title: '床头置物', materialCodes: [] } as unknown as ViralCopySellingPoint;
assert.equal(candidateActionsFromMaterials([materialWithAction], '淘宝信息流', legacyPoint).length, 1,
  '旧快照没有显式标记/确定对照时保留旧兼容行为');

console.log('PASS viral-footage-verification-status: copy-focus 显式状态/旧快照兼容、footage hints 三态、copy-plan 不按标题兜底');
