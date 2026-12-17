/**
 * J：新规则试验启用/退路的纯逻辑与前端/路由接线字符串回归。
 * 不调真实模型、不读写生产数据；只验证请求体校验、默认关闭、显式回退入口和接线。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FORMULA_TRIAL_RULES_LABEL, FORMULA_TRIAL_VERSIONS, MATERIAL_ACTION_EVIDENCE_LABEL, NARRATION_FALLBACK_LABEL,
  generationRequestKey, generationTrialVersions, parseGenerationTrialVersions, parseMaterialActionEvidence, showsNarrationFallbackAction,
} from '../lib/live-mixcut/formula/trial-rules.ts';
import { EDITORIAL_RULES_VERSION } from '../lib/live-mixcut/editorial/action-state-policy.ts';
import { CUT_FIT_VERSION } from '../lib/live-mixcut/scheduling/types.ts';
import { UNIFIED_NARRATION_VERSION } from '../lib/live-mixcut/formula/unified-narration-align.ts';

// 1) 生成请求体：三个版本字段缺省 = 旧行为；合法值原样透传；非法值明确拒绝，不静默忽略。
assert.deepEqual(parseGenerationTrialVersions({}), { ok: true, versions: {} });
assert.deepEqual(parseGenerationTrialVersions({ requestKey: 'k', settingsId: 's' }), { ok: true, versions: {} });
assert.deepEqual(FORMULA_TRIAL_VERSIONS, {
  editorialRulesVersion: 'action-state-evidence/1', cutFitVersion: 'cut-fit/1', unifiedNarrationVersion: 'single-take/1',
});
assert.equal(EDITORIAL_RULES_VERSION, 'action-state-evidence/1');
assert.equal(CUT_FIT_VERSION, 'cut-fit/1');
assert.equal(UNIFIED_NARRATION_VERSION, 'single-take/1');
const parsed = parseGenerationTrialVersions({ ...FORMULA_TRIAL_VERSIONS });
assert.equal(parsed.ok, true);
if (parsed.ok) {
  assert.deepEqual(parsed.versions, {
    editorialRulesVersion: 'action-state-evidence/1', cutFitVersion: 'cut-fit/1', unifiedNarrationVersion: 'single-take/1',
  });
}
for (const [field, bad] of [['editorialRulesVersion', 'action-state-evidence/0'], ['cutFitVersion', 'cut-fit/0'],
  ['unifiedNarrationVersion', 'single-take/0'], ['editorialRulesVersion', true], ['cutFitVersion', 1]] as const) {
  const rejected = parseGenerationTrialVersions({ [field]: bad });
  assert.equal(rejected.ok, false, `${field}=${String(bad)} 必须校验失败`);
  if (!rejected.ok) assert.match(rejected.message, /不支持/);
}

// 2) 素材分析 02 选项：route 透传的选项名是 actionEvidence: true；缺省/false 不启用，非布尔拒绝。
assert.deepEqual(parseMaterialActionEvidence(undefined), { ok: true });
assert.deepEqual(parseMaterialActionEvidence(null), { ok: true });
assert.deepEqual(parseMaterialActionEvidence(false), { ok: true });
assert.deepEqual(parseMaterialActionEvidence(true), { ok: true, actionEvidence: true });
for (const bad of ['true', 1, {}, []]) {
  const result = parseMaterialActionEvidence(bad);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /格式无效/);
}

// 3) 开关只影响新请求：打开的请求 key 与旧 key 不同（不会撞旧冻结请求），关闭时完全沿用旧 key。
const allTrials = { editorial: true, cutFit: true, unified: true, mode: 'narration' as const, external: false };
assert.deepEqual(generationTrialVersions(allTrials), FORMULA_TRIAL_VERSIONS);
for (const change of [{ mode: 'mixed' as const }, { mode: 'original' as const }, { external: true }, { unified: false }]) {
  assert.deepEqual(generationTrialVersions({ ...allTrials, ...change }), {
    editorialRulesVersion: EDITORIAL_RULES_VERSION, cutFitVersion: CUT_FIT_VERSION,
  });
}
const keys = Array.from({ length: 8 }, (_, mask) => generationRequestKey('generate:s1:3',
  generationTrialVersions({ ...allTrials, editorial: !!(mask & 1), cutFit: !!(mask & 2), unified: !!(mask & 4) })));
assert.equal(keys[0], 'generate:s1:3');
assert.equal(keys[7], 'generate:s1:3:trial-rule');
assert.equal(new Set(keys).size, 8);

// 4) 回退入口：只在统一配音「生成配音」阶段 needs_attention 时出现，不自动回退；成功/其它阶段不出现。
assert.equal(showsNarrationFallbackAction({ phase: '生成配音', status: 'needs_attention', canFallbackNarration: true }), true);
assert.equal(showsNarrationFallbackAction({ phase: '生成配音', status: 'needs_attention' }), false);
assert.equal(showsNarrationFallbackAction({ phase: '生成配音', status: 'ready' }), false);
assert.equal(showsNarrationFallbackAction({ phase: '生成配音', status: 'running' }), false);
assert.equal(showsNarrationFallbackAction({ phase: '排时间', status: 'needs_attention' }), false);
assert.equal(NARRATION_FALLBACK_LABEL, '回退逐行配音');
assert.match(FORMULA_TRIAL_RULES_LABEL, /仅对之后的新请求生效/);
assert.match(MATERIAL_ACTION_EVIDENCE_LABEL, /默认关闭/);

// 5) 接线回归（轻量源码断言，防止以后把开关/回退入口/路由透传删掉退回不可用）：
const root = process.cwd();
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');
const generationRoute = read('app/api/live-mixcut/batches/[id]/formula/generation/route.ts');
assert.match(generationRoute, /parseGenerationTrialVersions\(input/);
assert.match(generationRoute, /\.\.\.trial\.versions/);
const materialRoute = read('app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts');
assert.match(materialRoute, /parseMaterialActionEvidence\(body\.actionEvidence\)/);
assert.match(materialRoute, /actionEvidence: true/);
const settings = read('components/live-mixcut/formula/FormulaGenerationSettings.tsx');
assert.match(settings, /FORMULA_TRIAL_RULES_LABEL/);
assert.match(settings, /data-testid="trial-new-rules-toggle"/);
assert.match(settings, /data-testid="trial-cut-fit-toggle"/);
assert.match(settings, /data-testid="trial-unified-narration-toggle"/);
assert.match(settings, /generationTrialVersions\(/);
assert.match(settings, /\.\.\.versions/);
assert.match(settings, /generationRequestKey\(/);
// 开关不写进已保存设置：persistSettings / PUT body 不含试验版本字段。
const putBody = settings.slice(settings.indexOf('async function persistSettings'), settings.indexOf('async function save()'));
assert.equal(putBody.includes('FORMULA_TRIAL_VERSIONS'), false, '试验开关不得写进生成设置，旧设置回读仍为未启用');
assert.equal(putBody.includes('editorialRulesVersion'), false);
const importPanel = read('components/live-mixcut/formula/FormulaVideoImportPanel.tsx');
assert.match(importPanel, /data-testid="trial-action-evidence-toggle"/);
assert.match(importPanel, /trialActionEvidence \? \{ actionEvidence: true \} : \{\}/);
const progress = read('components/live-mixcut/formula/FormulaGenerationProgressPanel.tsx');
assert.match(progress, /NARRATION_FALLBACK_LABEL/);
assert.match(progress, /showsNarrationFallbackAction\(item\)/);
assert.match(progress, /fallback-narration-\$\{item\.planId\}/);
const taskPanel = read('components/live-mixcut/LiveMixcutTaskPanel.tsx');
assert.match(taskPanel, /narration-fallback\?projectId=/);
assert.match(taskPanel, /onFallbackNarration=/);
assert.match(taskPanel, /await loadWorkspace\(selectedBatchId\)/, '回退调用后刷新以显示新的逐行配音阶段');
assert.match(taskPanel, /window\.confirm/, '显式确认，不自动回退');

console.log('PASS live-mixcut trial rules: 请求校验/默认关闭/新请求键/显式回退入口与接线');
