import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { buildFormulaSchedulingLineTakes, buildFormulaSchedulingMaterials } from '../lib/live-mixcut/formula/pipeline-v2.ts';
import type { FormulaGenerationRequest } from '../lib/live-mixcut/formula/generation.ts';
import type { FormulaSelection } from '../lib/live-mixcut/formula/selection.ts';
import type { FormulaLineMatchDocument } from '../lib/live-mixcut/formula/line-matching.ts';
import { insertFormulaLineMatch } from '../lib/live-mixcut/formula/line-match-store.ts';
import { EDITORIAL_RULES_VERSION, type TakePolicy } from '../lib/live-mixcut/editorial/action-state-policy.ts';
import { arrangeFormulaTime, assignFormulaVoice, CUT_FIT_VERSION, validateFormulaShortFilm } from '../lib/live-mixcut/scheduling/index.ts';

// 同一编号的两份原片分别拍到放书、取书。第一份还有一个同号、不同有效片段的旧绑定。
const db = new Database(':memory:');
db.pragma('foreign_keys=OFF');
db.exec('CREATE TABLE live_mixcut_assets(id TEXT, projectId TEXT, mediaJson TEXT)');
const lines = ['放好绘本', '拿起绘本'];
const ids = ['put', 'take'];
const sources = ['other', ...ids].map(bindingId => ({
  bindingId, logicalCode: 'M1', sourceName: bindingId + '.mp4', available: true, excluded: false,
  platforms: [], filename: { logicalCode: 'M1' },
}));
const byBinding = Object.fromEntries(sources.map(({ bindingId }) => {
  const assetId = bindingId === 'other' ? 'put' : bindingId;
  const range = bindingId === 'other' ? { startUs: 4_000_000, endUs: 6_000_000 } : { startUs: 0, endUs: 4_000_000 };
  return [bindingId, { bindingId, assetId, logicalCode: 'M1', contentFingerprint: 'fp-' + assetId,
    status: 'complete', version: 'manual', durationUs: 6_000_000, exactRangeUs: range, renderRangeUs: range }];
}));
const request = { outputs: [], input: { editorialRulesVersion: EDITORIAL_RULES_VERSION, materialSnapshot: {
  frozenAt: '2026-12-17', structureVersion: 'formula-generation-material-snapshot/3', sourceSpeech: [],
  boundaries: { structureVersion: 'formula-generation-boundary-freeze/1', byBinding, byAsset: {} },
  view: { revision: 1, collectionId: null, codes: [], items: ids.map(assetId => ({
    assetId, contentFingerprint: 'fp-' + assetId, available: true, voiceOver: false,
    codes: [{ logicalCode: 'M1' }], sources: sources.filter(source => byBinding[source.bindingId].assetId === assetId),
  })) },
} } } as unknown as FormulaGenerationRequest;
const selection = { slots: ids.map((assetId, clipId) => ({ assetId, clipId, logicalCode: 'M1',
  candidate: { assetId, contentFingerprint: 'fp-' + assetId } })) } as FormulaSelection;
const document: FormulaLineMatchDocument = {
  structureVersion: 'formula-line-matching/2', promptVersion: 'formula-line-matching/2',
  editorialRulesVersion: EDITORIAL_RULES_VERSION, candidateManifestFingerprint: 'manifest',
  scriptKey: 'script', scriptNumber: '1', copyIndex: 1, inputFingerprint: 'input', modelIdentity: null,
  status: 'complete', reused: false, revision: 1, createdAt: '2026-12-17', judgment: [],
  lines: ids.map((assetId, lineIndex) => {
    const candidateId = 'cand-' + assetId;
    const policy: TakePolicy = { version: 'take-policy/1', candidateId, bindingId: assetId,
      factIds: [assetId], needKind: 'transition', forbiddenUs: [],
      allowedWindowsUs: [{ inUs: 0, outUs: 4_000_000 }], requiredEvidenceUs: [{ inUs: 400_000, outUs: 1_000_000 }] };
    const selected = { assetId, candidateId, bindingId: assetId, policy, code: 'M1', score: 9,
      takeInUs: 0, takeOutUs: 4_000_000 };
    return { ...selected, lineIndex, text: lines[lineIndex], paragraph: 'selling_point', status: 'matched',
      source: 'auto', reason: '', missing: null, need: { kind: 'transition', explicit: true,
        subject: '绘本', detail: null, action: lines[lineIndex].slice(0, 2) },
      candidates: [{ ...selected, contentFingerprint: 'fp-' + assetId, sourceName: assetId + '.mp4',
        eligible: true, decision: 'eligible', rejectedReason: null, folders: [], shotScale: null }] };
  }),
};
insertFormulaLineMatch(db, { planId: 'plan', projectId: 'p', batchId: 'b', requestId: 'r',
  scriptKey: 'script', inputFingerprint: 'input', modelIdentityJson: null, document });
const materials = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map(), null, document);
const lineTakes = buildFormulaSchedulingLineTakes(db, request, materials, 'plan');
const stale = structuredClone(document);
stale.lines[0].candidates[0].contentFingerprint = 'other-content';
stale.lines[1].candidates[0].bindingId = 'other';
const invalidTakes = buildFormulaSchedulingLineTakes(db, request, materials, 'plan', stale);
const staleRequest = structuredClone(request);
staleRequest.input.materialSnapshot!.boundaries!.byBinding.put.assetId = 'take';
const staleMaterials = buildFormulaSchedulingMaterials(db, 'p', staleRequest, selection, new Map(), null, document);
assert.deepEqual(staleMaterials[0].files, [], '同号其他原片的冻结边界不能借给本槽位');
assert.deepEqual(buildFormulaSchedulingLineTakes(db, staleRequest, staleMaterials, 'plan')[0].candidates, [],
  '恢复同号备选也要校验冻结边界身份');
db.close();
const script = { scriptNumber: '1', copyIndex: 1, lines, codes: ['M1', 'M1'] };
const plan = assignFormulaVoice({ script, materials, judgment: null, lineTakes, voiceMode: 'narration' });
assert.deepEqual(plan.items.map(item => 'file' in item && item.file.fileName), ['put.mp4', 'take.mp4'],
  '定声音保留每个槽位的实际文件和绑定');
assert.deepEqual(plan.items.map(item => 'file' in item && item.file.candidateId), ['cand-put', 'cand-take'],
  '定声音冻结选中候选，不能在排时间时仅凭素材编号反推');
for (const cutFitVersion of [undefined, CUT_FIT_VERSION]) {
  const timeline = arrangeFormulaTime({ plan, materials, judgment: null, lineTakes, cutFitVersion,
    scriptNumber: '1', copyIndex: 1, editorialRulesVersion: EDITORIAL_RULES_VERSION,
    narrations: lines.map((text, lineIndex) => ({ text, lineIndex, durationUs: 1_600_000,
      words: [{ text, startUs: 0, endUs: 1_500_000 }] })) });
  assert.deepEqual(timeline.lineGaps, []);
  assert.deepEqual(timeline.clips.map(clip => [clip.assetId, clip.editorialProof?.candidateId,
    clip.editorialProof?.policy.bindingId, clip.slotIndex]), [['put', 'cand-put', 'put', 0], ['take', 'cand-take', 'take', 1]]);
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline, materials }), []);
  if (cutFitVersion) assert.deepEqual(timeline.cutDecisions?.map(cut => [cut.assetId, cut.bindingId, cut.candidateId]),
    [['put', 'put', 'cand-put'], ['take', 'take', 'cand-take']]);
  const bad = structuredClone(timeline);
  bad.clips[0].editorialProof = bad.clips[1].editorialProof;
  assert.ok(validateFormulaShortFilm({ plan, timeline: bad, materials }).some(problem => problem.includes('身份')),
    '时间窗相同也不能互换候选证明');
  const invalid = arrangeFormulaTime({ plan, materials, judgment: null, lineTakes: invalidTakes, cutFitVersion,
    scriptNumber: '1', copyIndex: 1, editorialRulesVersion: EDITORIAL_RULES_VERSION,
    narrations: lines.map((text, lineIndex) => ({ text, lineIndex, durationUs: 1_600_000,
      words: [{ text, startUs: 0, endUs: 1_500_000 }] })) });
  assert.deepEqual(invalid.clips, [], '失效绑定或指纹不能直接套用句级策略');
  assert.deepEqual(invalid.lineGaps.map(gap => gap.lineIndex), [0, 1]);
}

// 前句已用掉主要证据，下一句可以用另一份同号合格原片。落轨、替代标记、证明都指向实际取用的文件。
{
  const first = lineTakes[0].candidates[0];
  const other = lineTakes[1].candidates[0];
  const repeated = [{ ...lineTakes[0], manual: true }, { ...lineTakes[0], lineIndex: 1, candidates: [first, other] }];
  const repeatedPlan = assignFormulaVoice({ script, judgment: null, voiceMode: 'narration', lineTakes: repeated,
    materials: [materials[0], { ...materials[0], slotIndex: 1 }] });
  const timeline = arrangeFormulaTime({ plan: repeatedPlan, materials, judgment: null, lineTakes: repeated,
    scriptNumber: '1', copyIndex: 1, editorialRulesVersion: EDITORIAL_RULES_VERSION,
    narrations: lines.map((text, lineIndex) => ({ text, lineIndex, durationUs: 1_600_000, words: [] })) });
  assert.deepEqual(timeline.lineGaps, []);
  const second = timeline.clips[1];
  assert.deepEqual([second.kind, second.slotIndex, second.assetId, second.substitution?.file.candidateId,
    second.editorialProof?.candidateId], ['substitute', 1, 'take', 'cand-take', 'cand-take']);
  assert.deepEqual(validateFormulaShortFilm({ plan: repeatedPlan, timeline, materials }), []);
}
