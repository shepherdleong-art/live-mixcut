/**
 * 06 审片配镜辅助 UI 纯函数验收：素材池推荐/搜索、A/B 草稿过期与采用校验、
 * 预览临时替换、时间轴标记聚合/导航、键盘焦点守卫。
 * 不依赖 React/DOM/DB，不调模型，不写库。
 */
import assert from 'node:assert/strict';
import type { BatchOutputClipEditView } from '../lib/live-mixcut/output-arrangement.ts';
import type {
  ReviewGuidance, ReviewGuidanceCandidate, ReviewGuidanceLine, ReviewGuidanceMarker, ReviewGuidanceRevisionKey,
} from '../lib/live-mixcut/formula/review-guidance.ts';
import type { SelectionTarget } from '../components/live-mixcut/review/types.ts';
import {
  MATCH_EXPIRED_MESSAGE, applyPreviewComparison, buildMatchDraft, describeGuidanceModification,
  filterPoolAssetsBySearch, guidanceLineForSelection, layoutGuidanceMarkers, matchDraftExpiryReason,
  matchPreviewOverride, resolveMarkerNavigation, resolveMatchAdoption, resolvePoolRecommendation,
  resolveReviewShortcut, sameGuidanceRevisionKey, sortPoolAssetsByRecommendation,
} from '../components/live-mixcut/review/review-ui-state.ts';

// ---------------------------------------------------------------------------
// 夹具（只填 UI 投影会读的字段）
// ---------------------------------------------------------------------------

function revisionKeyOf(over: Partial<ReviewGuidanceRevisionKey> = {}): ReviewGuidanceRevisionKey {
  return {
    outputVersionId: 'ov-1', editRevision: 2, timelineStageId: 'sched-stage-1', selectionStageId: 'sel-stage-1',
    matchRevision: 3, matchFingerprint: 'fp-match-3', ...over,
  };
}

function candidateOf(over: Partial<ReviewGuidanceCandidate> & Pick<ReviewGuidanceCandidate, 'candidateId' | 'assetId' | 'code'>): ReviewGuidanceCandidate {
  return {
    bindingId: `bind-${over.candidateId}`, displayName: `${over.code}_${over.assetId}.mp4`, sourceName: `${over.code}.mp4`,
    contentFingerprint: `fp-${over.assetId}`, score: 8, takeInUs: 2_400_000, takeOutUs: 4_000_000,
    eligible: true, decision: 'eligible', rejectedReason: null, reasonCode: 'eligible', matchedFactIds: ['fact-1'], factIds: ['fact-1'],
    selected: false,
    pool: { inPool: true, disabled: false, excluded: false, available: true, usableInUs: 0, usableOutUs: 4_000_000 },
    applyable: true, notApplyableReason: null, ...over,
  };
}

function currentClipOf(over: Partial<ReviewGuidanceLine['currentClips'][number]> = {}): ReviewGuidanceLine['currentClips'][number] {
  return {
    clipId: 'clip-0', segmentId: 'seg-0', slotId: 'slot-0', assetId: 'a-place', displayName: 'G1_放书.mp4',
    sourceStartUs: 0, sourceEndUs: 1_600_000, timelineStartUs: 0, timelineEndUs: 1_600_000,
    playbackRate: 1, locked: false, protectedSource: false, ...over,
  };
}

function needOf() {
  return { subject: '书', detail: null, action: '放下', kind: 'transition' as const, explicit: true, location: '床头', beforeStates: ['手中'], afterStates: ['放稳'] };
}

function lineOf(over: Partial<ReviewGuidanceLine> = {}): ReviewGuidanceLine {
  const clip = currentClipOf();
  return {
    lineIndex: 0, text: '床头还能放绘本', paragraph: 'selling_point', need: needOf(), matchStatus: 'matched',
    match: {
      status: 'matched', code: 'M1', assetId: 'a-place', assetDisplayName: 'G1_放书.mp4', score: 9,
      takeInUs: 0, takeOutUs: 1_600_000, source: 'auto', reason: '按模型候选与证据核验结果选用这份原片',
      missing: null, candidateId: 'cand-place', bindingId: 'bind-cand-place',
    },
    currentClips: [clip],
    baseline: {
      clips: [{
        clipId: 'clip-0', slotId: 'slot-0', kind: 'vo', lineIndexes: [0], assetId: 'a-place', contentFingerprint: 'fp-a-place',
        logicalCode: 'M1', sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartUs: 0, timelineEndUs: 1_600_000,
      }],
      sounds: [],
    },
    gaps: [], modifications: [], modified: false, orderChanged: false,
    target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-0' },
    candidates: [], ...over,
  };
}

function guidanceOf(lines: ReviewGuidanceLine[], over: Partial<ReviewGuidance> = {}): ReviewGuidance {
  const rev = over.revisionKey ?? revisionKeyOf();
  return {
    status: 'available', reason: null, unavailableCode: null, planId: 'plan-1', outputVersionId: 'ov-1', editRevision: 2,
    revisionKey: rev, poolAssetIds: ['a-place', 'a-take', 'a-other'], lines, markers: [],
    changes: { reordered: false, originalOrder: [], actualOrder: [], counts: { replaced: 0, trimmed: 0, split: 0, inserted: 0, gapFilled: 0, deleted: 0 } },
    ...over,
  };
}

function arrangementOf(guidance: ReviewGuidance | undefined, over: Partial<BatchOutputClipEditView> = {}): BatchOutputClipEditView {
  return {
    planId: guidance?.planId ?? 'plan-1', outputVersionId: guidance?.outputVersionId ?? 'ov-1',
    editRevision: guidance?.editRevision ?? 2, ...(guidance ? { guidance } : {}), ...over,
  } as unknown as BatchOutputClipEditView;
}

const clipSelection: SelectionTarget = { planId: 'plan-1', kind: 'clip', clipId: 'clip-0' };

// ---------------------------------------------------------------------------
// 1. 素材池：推荐上下文/排序/搜索保留
// ---------------------------------------------------------------------------

{
  const mixedLine = lineOf({
    candidates: [
      candidateOf({ candidateId: 'c-reject-high', assetId: 'a-rej', code: 'M4', score: 8, decision: 'rejected', eligible: false, applyable: false, rejectedReason: '动作方向相反：要求放下但画面是拿起' }),
      candidateOf({ candidateId: 'c-uncertain', assetId: 'a-unc', code: 'M3', score: 5, decision: 'uncertain', eligible: false, applyable: false, rejectedReason: '动作证据不确定：后帧遮挡' }),
      candidateOf({ candidateId: 'c-place', assetId: 'a-place', code: 'M1', score: 9, selected: true }),
      candidateOf({ candidateId: 'c-take-short', assetId: 'a-short', code: 'M2', score: 7, takeInUs: 0, takeOutUs: 1_200_000, applyable: false, notApplyableReason: '建议取段 0.000–1.200 秒与目标片段 1.600 秒不等长，不能等长替换' }),
    ],
    target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-0' },
  });
  const guidance = guidanceOf([mixedLine]);
  // 无 guidance / unavailable / 无选择 / 不一致都明确说明且不改素材操作。
  assert.deepEqual(resolvePoolRecommendation(null, clipSelection, 'plan-1'), {
    status: 'unavailable', reason: '这一版成片暂无配镜依据，仍可浏览全部素材并手动剪辑。',
  });
  assert.equal(resolvePoolRecommendation(guidance, null, 'plan-1').status, 'no-context');
  assert.equal(resolvePoolRecommendation(guidance, clipSelection, null).status, 'no-context');
  assert.equal(resolvePoolRecommendation(guidance, { planId: 'other-plan', kind: 'clip', clipId: 'clip-0' }, 'plan-1').status, 'no-context');
  const unavailableGuidance = guidanceOf([mixedLine], { status: 'unavailable', reason: '这一版成片没有可绑定的逐句配镜记录', unavailableCode: 'match_missing', lines: [] });
  assert.deepEqual(resolvePoolRecommendation(unavailableGuidance, clipSelection, 'plan-1'), {
    status: 'unavailable', reason: '这一版成片没有可绑定的逐句配镜记录',
  });
  assert.equal(resolvePoolRecommendation(unavailableGuidance, clipSelection, 'plan-2').status, 'unavailable');
  // 选中镜头映射到句，返回全部候选决策证据与建议取段。
  assert.equal(guidanceLineForSelection(guidance, clipSelection)?.lineIndex, 0);
  const ready = resolvePoolRecommendation(guidance, clipSelection, 'plan-1');
  assert.equal(ready.status, 'ready');
  if (ready.status !== 'ready') throw new Error('expected ready');
  const ctx = ready.context;
  assert.equal(ctx.planId, 'plan-1');
  assert.equal(ctx.lineIndex, 0);
  assert.equal(ctx.text, '床头还能放绘本');
  assert.equal(ctx.matchReason, '按模型候选与证据核验结果选用这份原片');
  assert.deepEqual(ctx.recommendedAssetIds, ['a-place', 'a-short']);
  assert.equal(ctx.entriesByAssetId['a-place']!.recommended, true);
  assert.equal(ctx.entriesByAssetId['a-place']!.decision, 'eligible');
  assert.equal(ctx.entriesByAssetId['a-place']!.score, 9);
  assert.equal(ctx.entriesByAssetId['a-place']!.reason, null, '合格候选不编造赢因');
  assert.equal(ctx.entriesByAssetId['a-place']!.selected, true);
  assert.equal(ctx.entriesByAssetId['a-place']!.takeInUs, 2_400_000);
  assert.equal(ctx.entriesByAssetId['a-place']!.takeOutUs, 4_000_000);
  assert.equal(ctx.entriesByAssetId['a-short']!.recommended, true);
  assert.equal(ctx.entriesByAssetId['a-short']!.applyable, false);
  assert.equal(ctx.entriesByAssetId['a-short']!.notApplyableReason, '建议取段 0.000–1.200 秒与目标片段 1.600 秒不等长，不能等长替换');
  assert.equal(ctx.entriesByAssetId['a-rej']!.decision, 'rejected');
  assert.equal(ctx.entriesByAssetId['a-rej']!.reason, '动作方向相反：要求放下但画面是拿起');
  assert.equal(ctx.entriesByAssetId['a-rej']!.score, 8);
  assert.equal(ctx.entriesByAssetId['a-unc']!.decision, 'uncertain');
  assert.equal(ctx.entriesByAssetId['a-unc']!.reason, '动作证据不确定：后帧遮挡');
  assert.deepEqual(ctx.codesByAssetId['a-short'], ['M2']);
  // 推荐只是排序：合格优先（可应用优先、分数降序），其次不确定、落选、无候选；同组原顺序稳定，不改输入。
  const assets = [
    { assetId: 'a-other', displayName: 'G5_其它.mp4' },
    { assetId: 'a-rej', displayName: 'G4_取书.mp4' },
    { assetId: 'a-unc', displayName: 'G3_不确定.mp4' },
    { assetId: 'a-short', displayName: 'G2_短段.mp4' },
    { assetId: 'a-place', displayName: 'G1_放书.mp4' },
  ];
  const originalOrder = assets.map(item => item.assetId);
  const sorted = sortPoolAssetsByRecommendation(assets, ctx);
  assert.deepEqual(sorted.map(item => item.assetId), ['a-place', 'a-short', 'a-unc', 'a-rej', 'a-other']);
  assert.deepEqual(assets.map(item => item.assetId), originalOrder, '排序不修改原数组');
  assert.deepEqual(sortPoolAssetsByRecommendation(assets, null).map(item => item.assetId), originalOrder);
  // 搜索：名称/编号/当前句候选 M 编号，空格多词全命中；清空查询恢复同一列表顺序。
  assert.deepEqual(filterPoolAssetsBySearch(assets, '放书', ctx.codesByAssetId).map(item => item.assetId), ['a-place']);
  assert.deepEqual(filterPoolAssetsBySearch(assets, 'a-rej', ctx.codesByAssetId).map(item => item.assetId), ['a-rej']);
  assert.deepEqual(filterPoolAssetsBySearch(assets, 'M2', ctx.codesByAssetId).map(item => item.assetId), ['a-short']);
  assert.deepEqual(filterPoolAssetsBySearch(assets, ' g3   不确定 ', ctx.codesByAssetId).map(item => item.assetId), ['a-unc']);
  assert.deepEqual(filterPoolAssetsBySearch(assets, '不存在的素材', ctx.codesByAssetId), []);
  assert.deepEqual(filterPoolAssetsBySearch(assets, '   ', ctx.codesByAssetId).map(item => item.assetId), originalOrder);
  assert.deepEqual(sortPoolAssetsByRecommendation(filterPoolAssetsBySearch(assets, '', ctx.codesByAssetId), ctx).map(item => item.assetId),
    ['a-place', 'a-short', 'a-unc', 'a-rej', 'a-other'], '清空搜索后推荐排序仍可恢复');
  // 选中缺口映射到句；其它素材（无候选）仍保留在排序末尾。
  const gapLine = lineOf({
    lineIndex: 1, text: '这里还没有画面', currentClips: [], target: { kind: 'gap', applyable: false, reason: '本句当前是缺口，请先补镜，不适用等长一键换片', clipId: null },
    gaps: [{ gapId: 'gap-1', status: 'short_take', missing: '缺放下过程', reason: '候选过短', timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 }],
    candidates: [candidateOf({ candidateId: 'c-gap', assetId: 'a-other', code: 'M5', score: 6, applyable: false, notApplyableReason: '本句当前是缺口，请先补镜，不适用等长一键换片' })],
  });
  const gapGuidance = guidanceOf([gapLine]);
  const gapState = resolvePoolRecommendation(gapGuidance, { planId: 'plan-1', kind: 'gap', gapId: 'gap-1' }, 'plan-1');
  assert.equal(gapState.status, 'ready');
  if (gapState.status === 'ready') assert.equal(gapState.context.entriesByAssetId['a-other']!.notApplyableReason, '本句当前是缺口，请先补镜，不适用等长一键换片');
}

{
  // 无候选 / 推荐为空都有明确状态。
  const empty = guidanceOf([lineOf({ candidates: [] })]);
  assert.deepEqual(resolvePoolRecommendation(empty, clipSelection, 'plan-1'), {
    status: 'no-candidates', reason: '本句暂无配镜候选，仍可浏览全部素材并手动核对换镜。', lineIndex: 0, text: '床头还能放绘本',
  });
  const allRejected = guidanceOf([lineOf({
    candidates: [candidateOf({ candidateId: 'c-x', assetId: 'a-rej', code: 'M4', decision: 'rejected', eligible: false, applyable: false, rejectedReason: '平台不允许' })],
  })]);
  const state = resolvePoolRecommendation(allRejected, clipSelection, 'plan-1');
  assert.equal(state.status, 'ready');
  if (state.status === 'ready') {
    assert.deepEqual(state.context.recommendedAssetIds, [], '全部落选时推荐为空');
    assert.equal(state.context.entriesByAssetId['a-rej']!.reason, '平台不允许');
  }
  // fallbackLineIndex：选中了无句映射的音频时可由问题导航提供句号。
  const fallback = resolvePoolRecommendation(guidanceOf([lineOf({ candidates: [candidateOf({ candidateId: 'c1', assetId: 'a-place', code: 'M1' })] })]),
    { planId: 'plan-1', kind: 'audio', track: 'narration', clipId: 'narr-0' }, 'plan-1', 0);
  assert.equal(fallback.status, 'ready');
}

// ---------------------------------------------------------------------------
// 2. A/B 草稿、过期、采用校验、预览临时覆盖
// ---------------------------------------------------------------------------

const FRESH_CANDIDATE = candidateOf({
  candidateId: 'cand-take-ok', assetId: 'a-take', code: 'M2', score: 8.5, selected: false,
  takeInUs: 2_400_000, takeOutUs: 4_000_000, contentFingerprint: 'fp-a-take',
  displayName: 'G2_取书.mp4',
});
const candidateLine = lineOf({ candidates: [FRESH_CANDIDATE] });
const freshGuidance = guidanceOf([candidateLine]);
const freshArrangement = arrangementOf(freshGuidance);

{
  const built = buildMatchDraft(freshArrangement, {
    lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0.72,
    savedSelection: { planId: 'plan-1', kind: 'clip', clipId: 'clip-0' }, returnTab: 'subtitle',
  });
  if (!built.ok) throw new Error(built.reason);
  const draft = built.draft;
  assert.equal(draft.planId, 'plan-1');
  assert.equal(draft.outputVersionId, 'ov-1');
  assert.equal(draft.editRevision, 2);
  assert.deepEqual(draft.revisionKey, revisionKeyOf());
  assert.equal(draft.lineIndex, 0);
  assert.equal(draft.targetClipId, 'clip-0');
  assert.equal(draft.candidateAssetId, 'a-take');
  assert.equal(draft.candidateCode, 'M2');
  assert.equal(draft.candidateContentFingerprint, 'fp-a-take');
  assert.equal(draft.candidateTakeInUs, 2_400_000);
  assert.equal(draft.candidateTakeOutUs, 4_000_000);
  assert.equal(draft.side, 'candidate');
  assert.equal(draft.savedPlayheadSec, 0.72);
  assert.deepEqual(draft.savedSelection, clipSelection);
  assert.equal(draft.returnTab, 'subtitle');
  assert.deepEqual(resolveMatchAdoption(draft, freshArrangement).ok, true);
  assert.equal(matchDraftExpiryReason(draft, freshArrangement), null);
  // 采用解析返回当前 line/candidate/target，供工作台走既有 handleMediaEdit。
  const adopted = resolveMatchAdoption(draft, freshArrangement);
  if (!adopted.ok) throw new Error(adopted.reason);
  assert.equal(adopted.planId, 'plan-1');
  assert.equal(adopted.candidate.candidateId, 'cand-take-ok');
  assert.equal(adopted.target.kind, 'narration');
  assert.equal(adopted.line.lineIndex, 0);

  // 过期：revision/版本/计划/revisionKey 任一变化都停用并提示重新打开，不自动覆盖。
  for (const changed of [
    arrangementOf(freshGuidance, { editRevision: 3 }),
    arrangementOf(freshGuidance, { outputVersionId: 'ov-2' }),
    arrangementOf(freshGuidance, { planId: 'plan-2' }),
    arrangementOf(guidanceOf([candidateLine], { revisionKey: revisionKeyOf({ matchFingerprint: 'fp-match-4' }) })),
    arrangementOf(guidanceOf([candidateLine], { revisionKey: revisionKeyOf({ timelineStageId: 'sched-stage-9' }) })),
    arrangementOf(guidanceOf([candidateLine], { editRevision: 3, revisionKey: revisionKeyOf({ editRevision: 3 }) })),
    null,
  ]) {
    assert.equal(matchDraftExpiryReason(draft, changed), MATCH_EXPIRED_MESSAGE);
    assert.deepEqual(resolveMatchAdoption(draft, changed).ok, false);
  }
  const unavailableNow = arrangementOf(guidanceOf([candidateLine], { status: 'unavailable', reason: '逐句配镜记录已失效', unavailableCode: 'match_version_mismatch' }));
  const unavailableAdoption = resolveMatchAdoption(draft, unavailableNow);
  assert.equal(unavailableAdoption.ok, false);
  if (!unavailableAdoption.ok) {
    assert.equal(unavailableAdoption.code, 'unavailable');
    assert.equal(unavailableAdoption.reason, '逐句配镜记录已失效');
  }
  assert.equal(matchDraftExpiryReason(draft, unavailableNow), '逐句配镜记录已失效');
  // 候选变化/目标变化（同 revision 也不放行）。
  const otherCandidateGuidance = guidanceOf([lineOf({ candidates: [{ ...FRESH_CANDIDATE, candidateId: 'cand-new' }] })]);
  const missingCandidate = resolveMatchAdoption(draft, arrangementOf(otherCandidateGuidance));
  assert.equal(missingCandidate.ok, false);
  if (!missingCandidate.ok) assert.equal(missingCandidate.code, 'expired');
  const targetMovedGuidance = guidanceOf([lineOf({ currentClips: [currentClipOf({ clipId: 'clip-new' })], target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-new' }, candidates: [FRESH_CANDIDATE] })]);
  assert.deepEqual(resolveMatchAdoption(draft, arrangementOf(targetMovedGuidance)), { ok: false, code: 'expired', reason: MATCH_EXPIRED_MESSAGE });

  // A/B 预览只覆盖目标 clip 的画面来源，保持时间位置/其它片段/声音不动。
  assert.equal(matchPreviewOverride({ ...draft, side: 'current' }), null);
  const override = matchPreviewOverride(draft);
  assert.deepEqual(override, { clipId: 'clip-0', assetId: 'a-take', sourceStartUs: 2_400_000, sourceEndUs: 4_000_000 });
  const clips = [
    { clipId: 'clip-0', assetId: 'a-place', contentFingerprint: 'fp-a-place', sourceStartUs: 0, sourceEndUs: 1_600_000, timelineStartUs: 0, timelineEndUs: 1_600_000 },
    { clipId: 'clip-1', assetId: 'a-place', contentFingerprint: 'fp-a-place', sourceStartUs: 1_600_000, sourceEndUs: 3_200_000, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
  ];
  const previewClips = applyPreviewComparison(clips, override);
  assert.equal(previewClips[0]!.assetId, 'a-take');
  assert.equal(previewClips[0]!.sourceStartUs, 2_400_000);
  assert.equal(previewClips[0]!.sourceEndUs, 4_000_000);
  assert.equal(previewClips[0]!.timelineStartUs, 0);
  assert.equal(previewClips[0]!.timelineEndUs, 1_600_000);
  assert.equal(previewClips[1], clips[1], '后继镜头对象保持不变');
  assert.equal(clips[0]!.assetId, 'a-place', '临时替换不修改正式安排');
  assert.deepEqual(applyPreviewComparison(clips, null), clips);
}

{
  // 受保护原声/原声+配音口播、多片段、变速都不开放一键采用或草稿。
  for (const target of [
    { kind: 'protected_source' as const, applyable: false, reason: '目标片段保留受保护原声（原声/原声+配音口播），不开放一键自动采用，请人工试听核对后替换', clipId: 'clip-0' },
    { kind: 'multiple_clips' as const, applyable: false, reason: '本句画面由多个片段承载（拆分/补镜叠加），不开放整句等长一键换片', clipId: null },
    { kind: 'gap' as const, applyable: false, reason: '本句当前是缺口，请先补镜，不适用等长一键换片', clipId: null },
    { kind: 'silent' as const, applyable: false, reason: '目标片段已变速（1.25×），不开放等长一键换片', clipId: 'clip-0' },
  ]) {
    const guidance = guidanceOf([lineOf({ target, candidates: [FRESH_CANDIDATE] })]);
    const arr = arrangementOf(guidance);
    const built = buildMatchDraft(arr, { lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0, savedSelection: null, returnTab: 'subtitle' });
    assert.equal(built.ok, false);
    if (!built.ok) assert.equal(built.reason, target.reason);
  }
  // 目标片段仍带保护标记或变速时，即使 guidance 误标 applyable 也拒绝。
  const protectedGuidance = guidanceOf([lineOf({
    target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-0' }, candidates: [FRESH_CANDIDATE],
    currentClips: [currentClipOf({ protectedSource: true })],
  })]);
  const protectedBuild = buildMatchDraft(arrangementOf(protectedGuidance), { lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0, savedSelection: clipSelection, returnTab: 'subtitle' });
  assert.equal(protectedBuild.ok, false);
  if (!protectedBuild.ok) assert.match(protectedBuild.reason, /受保护原声/);
  const fastGuidance = guidanceOf([lineOf({
    target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-0' }, candidates: [FRESH_CANDIDATE],
    currentClips: [currentClipOf({ playbackRate: 1.25 })],
  })]);
  assert.equal(buildMatchDraft(arrangementOf(fastGuidance), { lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0, savedSelection: null, returnTab: 'subtitle' }).ok, false);
  // 落选/不确定/不可应用候选不能生成草稿或采用，原因原样展示。
  for (const candidate of [
    candidateOf({ candidateId: 'c-rejected', assetId: 'a-take', code: 'M2', decision: 'rejected', eligible: false, applyable: false, rejectedReason: '动作方向相反：本句要求「放下」，画面事实是「拿起」' }),
    candidateOf({ candidateId: 'c-uncertain', assetId: 'a-take', code: 'M2', decision: 'uncertain', eligible: false, applyable: false, rejectedReason: '动作证据不确定', notApplyableReason: '候选证据不确定，需人工核对' }),
    candidateOf({ candidateId: 'c-short', assetId: 'a-take', code: 'M2', applyable: false, notApplyableReason: '建议取段 0.000–1.200 秒与目标片段 1.600 秒不等长，不能替换' }),
  ]) {
    const guidance = guidanceOf([lineOf({ candidates: [candidate] })]);
    const arr = arrangementOf(guidance);
    const built = buildMatchDraft(arr, { lineIndex: 0, candidate, savedPlayheadSec: 0, savedSelection: null, returnTab: 'picture' });
    assert.equal(built.ok, false);
    if (!built.ok) assert.ok(built.reason.length > 0);
    const forced = buildMatchDraft(freshArrangement, { lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0, savedSelection: null, returnTab: 'picture' });
    if (!forced.ok) throw new Error(forced.reason);
    const resolved = resolveMatchAdoption({ ...forced.draft, candidateId: candidate.candidateId, candidateAssetId: candidate.assetId, candidateCode: candidate.code, candidateTakeInUs: candidate.takeInUs ?? -1, candidateTakeOutUs: candidate.takeOutUs ?? -1 }, arr);
    assert.equal(resolved.ok, false);
    if (!resolved.ok) {
      assert.equal(resolved.code, 'not-applyable', '候选存在但落选/不可用时明确拒绝原因');
      assert.ok(resolved.reason.length > 0);
    }
  }
  // 候选已不在当前依据中：要求重新打开。
  const vanishedGuidance = guidanceOf([lineOf({ candidates: [{ ...FRESH_CANDIDATE, candidateId: 'cand-other' }] })]);
  const vanishedBuilt = buildMatchDraft(freshArrangement, { lineIndex: 0, candidate: FRESH_CANDIDATE, savedPlayheadSec: 0, savedSelection: null, returnTab: 'subtitle' });
  if (!vanishedBuilt.ok) throw new Error(vanishedBuilt.reason);
  const vanished = resolveMatchAdoption(vanishedBuilt.draft, arrangementOf(vanishedGuidance));
  assert.equal(vanished.ok, false);
  if (!vanished.ok) assert.equal(vanished.code, 'expired');
  const mismatchGuidance = guidanceOf([lineOf({ candidates: [{ ...FRESH_CANDIDATE, takeInUs: 2_400_000, takeOutUs: 3_600_000, applyable: true, notApplyableReason: null }] })]);
  const mismatchArr = arrangementOf(mismatchGuidance);
  const mismatchBuilt = buildMatchDraft(mismatchArr, { lineIndex: 0, candidate: mismatchGuidance.lines[0]!.candidates[0]!, savedPlayheadSec: 0, savedSelection: null, returnTab: 'subtitle' });
  assert.equal(mismatchBuilt.ok, false);
  if (!mismatchBuilt.ok) assert.match(mismatchBuilt.reason, /不等长/);
}

{
  // candidateId 为空时用 asset/code/取段稳定定位（旧记录兼容），取段变了则过期。
  const legacyCandidate = { ...FRESH_CANDIDATE, candidateId: null };
  const guidance = guidanceOf([lineOf({ candidates: [legacyCandidate] })]);
  const arr = arrangementOf(guidance);
  const built = buildMatchDraft(arr, { lineIndex: 0, candidate: legacyCandidate, savedPlayheadSec: 1, savedSelection: null, returnTab: 'audio' });
  if (!built.ok) throw new Error(built.reason);
  assert.equal(resolveMatchAdoption(built.draft, arr).ok, true);
  const sameKey = guidanceOf([lineOf({ candidates: [{ ...legacyCandidate }] })]);
  assert.equal(resolveMatchAdoption(built.draft, arrangementOf(sameKey)).ok, true);
  const changedTake = guidanceOf([lineOf({ candidates: [{ ...legacyCandidate, takeOutUs: 4_040_000 }] })]);
  const changed = resolveMatchAdoption(built.draft, arrangementOf(changedTake));
  assert.equal(changed.ok, false);
  if (!changed.ok) assert.equal(changed.code, 'expired');
  assert.equal(sameGuidanceRevisionKey(revisionKeyOf(), revisionKeyOf({ selectionStageId: 'x' })), false);
  assert.equal(sameGuidanceRevisionKey(null, revisionKeyOf()), false);
}

// ---------------------------------------------------------------------------
// 3. 时间轴问题标记：聚合、缩放、未定时、导航
// ---------------------------------------------------------------------------

{
  const markers: ReviewGuidanceMarker[] = [
    { id: 'gap:g1', kind: 'gap', level: 'gap', message: '第 1 句待补镜：缺放下过程', bodyTimeUs: 1_000_000, gapId: 'g1', lineIndex: 0 },
    { id: 'self:red', kind: 'self_check', level: 'red', message: '尾部静音', bodyTimeUs: 1_020_000, clipId: 'clip-1', soundId: 'snd-1' },
    { id: 'self:yellow', kind: 'self_check', level: 'yellow', message: '单字字幕', bodyTimeUs: 1_050_000, cueId: 'cue-1' },
    { id: 'self:at-125', kind: 'self_check', level: 'gray', message: '可选提醒', bodyTimeUs: 1_250_000, clipId: 'clip-1' },
    { id: 'conflict:1', kind: 'action_conflict', level: 'info', message: '第 2 句候选因方向冲突被淘汰', bodyTimeUs: 3_000_000, lineIndex: 1 },
    { id: 'advice:untimed', kind: 'suggestion', level: 'advice', message: '可选：考虑补一个过渡镜', lineIndex: 1 },
    { id: 'bad:time', kind: 'suggestion', level: 'advice', message: '无有效时间', bodyTimeUs: Number.NaN },
  ];
  const before = markers.map(item => item.id);
  const zoom100 = layoutGuidanceMarkers(markers, 100);
  assert.deepEqual(zoom100.clusters.map(c => c.bodyTimeUs), [1_000_000, 1_250_000, 3_000_000], '14px 内聚合，超过另起');
  assert.deepEqual(zoom100.clusters[0]!.markers.map(m => m.id), ['gap:g1', 'self:red', 'self:yellow']);
  assert.equal(zoom100.clusters[0]!.count, 3);
  assert.equal(zoom100.clusters[0]!.leftPx, 100);
  assert.equal(zoom100.clusters[0]!.level, 'red', '聚合点显示最高级别');
  assert.equal(zoom100.clusters[0]!.kind, 'self_check');
  assert.match(zoom100.clusters[0]!.title, /3 条提醒：/);
  assert.equal(zoom100.clusters[1]!.count, 1);
  assert.equal(zoom100.clusters[1]!.level, 'gray');
  assert.equal(zoom100.clusters[2]!.kind, 'action_conflict');
  assert.equal(zoom100.clusters[2]!.level, 'info');
  assert.deepEqual(zoom100.untimed.map(m => m.id), ['advice:untimed', 'bad:time'], '无 bodyTimeUs 不硬造时间');
  // 缩小后 1.25s 落入 14px 聚合半径。
  const zoom40 = layoutGuidanceMarkers(markers, 40);
  assert.deepEqual(zoom40.clusters.map(c => c.bodyTimeUs), [1_000_000, 3_000_000]);
  assert.equal(zoom40.clusters[0]!.count, 4);
  assert.equal(zoom40.clusters[0]!.leftPx, 40);
  assert.equal(zoom40.clusters[1]!.leftPx, 120);
  assert.deepEqual(markers.map(item => item.id), before, '布局不修改输入顺序');
  // 稳定排序：输入乱序仍按时间/kind 输出，0 秒合法。
  const reordered = [markers[4]!, { ...markers[0]!, bodyTimeUs: 0 }, markers[3]!];
  const zero = layoutGuidanceMarkers(reordered, 100);
  assert.deepEqual(zero.clusters.map(c => c.bodyTimeUs), [0, 1_250_000, 3_000_000]);
  assert.equal(layoutGuidanceMarkers([], 100).clusters.length, 0);
  assert.doesNotThrow(() => layoutGuidanceMarkers(markers, Number.NaN));
  assert.equal(layoutGuidanceMarkers(markers, Number.NaN).clusters.every(c => Number.isFinite(c.leftPx)), true);
}

{
  const arr = arrangementOf(undefined, {
    planId: 'plan-1', outputVersionId: 'ov-1', editRevision: 2,
    clips: [
      { clipId: 'clip-1', assetId: 'a1', sourceStartUs: 0, sourceEndUs: 1_000_000, timelineStartUs: 1_600_000, timelineEndUs: 2_600_000, contentFingerprint: 'f1', segmentId: 's1', locked: false },
    ],
    shotGaps: [{ gapId: 'g1', lineIndex: 0, text: '放书', timelineStartUs: 0, timelineEndUs: 1_600_000, status: 'short_take', missing: null, reason: '缺画面' }],
    subtitleCues: [{ id: 'cue-1', sourceSegmentId: 'seg-1', startUs: 2_200_000, endUs: 2_800_000, text: '台词' }],
    audioPlan: { clips: [{ id: 'snd-narr', kind: 'narration', timelineStartUs: 1_600_000, timelineEndUs: 2_600_000 }] },
  } as unknown as Partial<BatchOutputClipEditView>);
  const guidance = guidanceOf([
    lineOf({ lineIndex: 0, currentClips: [], gaps: [{ gapId: 'g1', status: 'short_take', missing: null, reason: '缺画面', timelineStartUs: 0, timelineEndUs: 1_600_000 }], target: { kind: 'gap', applyable: false, reason: null, clipId: null } }),
    lineOf({
      lineIndex: 1, text: '取书', currentClips: [currentClipOf({ clipId: 'clip-1', timelineStartUs: 1_600_000, timelineEndUs: 2_600_000 })],
      target: { kind: 'narration', applyable: true, reason: null, clipId: 'clip-1' }, candidates: [],
    }),
  ]);
  const arrWithGuidance = { ...arr, guidance } as BatchOutputClipEditView;
  const gapNav = resolveMarkerNavigation('plan-1', { id: 'gap:g1', kind: 'gap', level: 'gap', message: '待补镜', bodyTimeUs: 1_600_000, gapId: 'g1' }, arrWithGuidance, guidance);
  assert.deepEqual(gapNav.selection, { planId: 'plan-1', kind: 'gap', gapId: 'g1' });
  assert.equal(gapNav.lineIndex, 0);
  assert.equal(gapNav.seekSec, 1.6);
  const clipNav = resolveMarkerNavigation('plan-1', { id: 'c', kind: 'action_conflict', level: 'info', message: '冲突', clipId: 'clip-1' }, arrWithGuidance, guidance);
  assert.deepEqual(clipNav.selection, { planId: 'plan-1', kind: 'clip', clipId: 'clip-1' });
  assert.equal(clipNav.seekSec, 1.6, '缺 bodyTimeUs 用片段起点');
  assert.equal(clipNav.lineIndex, 1);
  const cueNav = resolveMarkerNavigation('plan-1', { id: 'cue', kind: 'self_check', level: 'yellow', message: '单字', cueId: 'cue-1' }, arrWithGuidance, guidance);
  assert.deepEqual(cueNav.selection, { planId: 'plan-1', kind: 'subtitle', cueId: 'cue-1' });
  assert.equal(cueNav.seekSec, 2.2);
  assert.equal(cueNav.lineIndex, 1, '仅时间时按窗口定位句');
  const soundNav = resolveMarkerNavigation('plan-1', { id: 'snd', kind: 'self_check', level: 'yellow', message: '口播过低', bodyTimeUs: 2_000_000, soundId: 'snd-narr' }, arrWithGuidance, guidance);
  assert.deepEqual(soundNav.selection, { planId: 'plan-1', kind: 'audio', track: 'narration', clipId: 'snd-narr' });
  assert.equal(soundNav.lineIndex, 1);
  assert.equal(soundNav.seekSec, 2);
  const noneNav = resolveMarkerNavigation('plan-1', { id: 'none', kind: 'suggestion', level: 'advice', message: '可选' }, arrWithGuidance, guidance);
  assert.deepEqual(noneNav, { planId: 'plan-1', lineIndex: null, selection: null, seekSec: null });
  // 自检/建议标记不进入 reviewContext：纯导航不会改写 arrangement。
  assert.equal('reviewContext' in arrWithGuidance, false);
  assert.equal(arrWithGuidance.guidance?.markers.length, 0);
}

{
  const fmt = describeGuidanceModification;
  assert.equal(fmt({ kind: 'replaced', slotId: 'slot-0', before: { originalCode: 'M1', selectedCode: 'M1', assetId: 'a-place', contentFingerprint: 'fp' }, after: { clipId: 'clip-0', assetId: 'a-take', contentFingerprint: 'fp2', actualCodes: ['M2'] } }),
    '替换：原 M1（a-place） → 现 M2');
  assert.match(fmt({ kind: 'trimmed', slotId: 'slot-0', originalCode: 'M1', before: { sourceInUs: 0, sourceOutUs: 2_000_000 }, after: [{ sourceInUs: 200_000, sourceOutUs: 2_200_000 }] }),
    /改取段：0\.00–2\.00s → 0\.20–2\.20s/);
  assert.match(fmt({ kind: 'gap_filled', gapId: 'g1', clipId: 'clip-9', assetId: 'a', contentFingerprint: 'fp', timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 }), /补镜：g1/);
  assert.match(fmt({ kind: 'split', slotId: 'slot-0', before: [{ clipId: 'c0', sourceInUs: 0, sourceOutUs: 3_000_000 }], after: [{ clipId: 'c1', sourceInUs: 0, sourceOutUs: 1_500_000 }, { clipId: 'c2', sourceInUs: 1_500_000, sourceOutUs: 3_000_000 }] }), /拆分/);
  assert.match(fmt({ kind: 'deleted', slotId: 'slot-2', originalCode: 'M3' }), /删除：M3/);
}

// ---------------------------------------------------------------------------
// 4. 焦点与快捷键守卫
// ---------------------------------------------------------------------------

{
  const base = { key: ' ', code: 'Space' };
  const shortcut = (over: Record<string, unknown>) => resolveReviewShortcut({ ...base, code: undefined, ...over } as Parameters<typeof resolveReviewShortcut>[0]);
  assert.deepEqual(shortcut({}), { type: 'toggle-play' });
  assert.deepEqual(shortcut({ key: 'v' }), { type: 'tool', tool: 'select' });
  assert.deepEqual(shortcut({ key: 'V' }), { type: 'tool', tool: 'select' });
  assert.deepEqual(shortcut({ key: 'b' }), { type: 'tool', tool: 'split' });
  assert.deepEqual(shortcut({ key: 'B', ctrlKey: true }), { type: 'split-at-playhead' });
  assert.deepEqual(shortcut({ key: 'b', metaKey: true }), { type: 'split-at-playhead' });
  assert.deepEqual(shortcut({ key: 'n' }), { type: 'toggle-snap' });
  assert.deepEqual(shortcut({ key: 'N' }), { type: 'toggle-snap' });
  assert.deepEqual(shortcut({ key: 'Delete' }), { type: 'delete-selection' });
  assert.deepEqual(shortcut({ key: 'Backspace' }), { type: 'delete-selection' });
  assert.deepEqual(shortcut({ key: 'z', ctrlKey: true }), { type: 'undo' });
  assert.deepEqual(shortcut({ key: 'Z', ctrlKey: true, shiftKey: true }), { type: 'redo' }, 'Shift+Z 大写 Z 仍重做');
  assert.deepEqual(shortcut({ key: 'z', metaKey: true, shiftKey: true }), { type: 'redo' });
  assert.deepEqual(shortcut({ key: 'ArrowLeft', code: 'ArrowLeft' }), { type: 'seek-frames', deltaFrames: -1 });
  assert.deepEqual(shortcut({ key: 'ArrowRight', code: 'ArrowRight' }), { type: 'seek-frames', deltaFrames: 1 });
  assert.deepEqual(shortcut({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }), { type: 'seek-frames', deltaFrames: -10 });
  assert.deepEqual(shortcut({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }), { type: 'seek-frames', deltaFrames: 10 });
  assert.deepEqual(shortcut({ key: 'Escape', code: 'Escape' }), { type: 'escape' });
  // 不引入 A/B/C 布局键；A、C 无任何动作，B 仍是原分割工具。
  assert.equal(shortcut({ key: 'a', code: 'KeyA' }), null);
  assert.equal(shortcut({ key: 'A', code: 'KeyA', shiftKey: true }), null);
  assert.equal(shortcut({ key: 'c', code: 'KeyC' }), null);
  assert.equal(shortcut({ key: 'C', code: 'KeyC', shiftKey: true }), null);
  assert.equal(shortcut({ key: 'a', code: 'KeyA', ctrlKey: true }), null);
  assert.equal(shortcut({ key: 'v', code: 'KeyV', ctrlKey: true }), null);
  assert.equal(shortcut({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }), null);
  // 焦点守卫：输入框/文本域/下拉/可编辑内容/分区手柄/对话框/封面编辑/原片监看仍全部阻断。
  const guardedKeys = [
    { key: ' ', code: 'Space' }, { key: 'v' }, { key: 'b' }, { key: 'n' }, { key: 'Delete' },
    { key: 'z', ctrlKey: true }, { key: 'ArrowLeft' }, { key: 'ArrowRight', shiftKey: true },
  ];
  const guards = [
    { tagName: 'INPUT' }, { tagName: 'input' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { isContentEditable: true },
    { inSeparator: true }, { inDialog: true }, { coverEditorOpen: true }, { sourceSessionOpen: true }, { shortcutsDialogOpen: true },
  ];
  for (const guard of guards) {
    for (const key of guardedKeys) {
      assert.equal(resolveReviewShortcut({ ...key, ...guard }), null, `guard ${JSON.stringify(guard)} must block ${JSON.stringify(key)}`);
    }
  }
  // 配镜核对页（matchPanelOpen）不再一刀切屏蔽底层快捷键：空格/V/B/N/Delete/撤销/重做/逐帧都仍生效；
  // 面板里的输入控件仍由 tagName/可编辑守卫挡住，不会误触输入。
  assert.deepEqual(shortcut({ matchPanelOpen: true }), { type: 'toggle-play' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'V' }), { type: 'tool', tool: 'select' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'B' }), { type: 'tool', tool: 'split' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'N' }), { type: 'toggle-snap' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'Delete' }), { type: 'delete-selection' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'z', ctrlKey: true }), { type: 'undo' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'z', ctrlKey: true, shiftKey: true }), { type: 'redo' });
  assert.deepEqual(shortcut({ matchPanelOpen: true, key: 'ArrowLeft', code: 'ArrowLeft' }), { type: 'seek-frames', deltaFrames: -1 });
  assert.equal(resolveReviewShortcut({ ...base, matchPanelOpen: true, tagName: 'INPUT' }), null, '配镜核对页输入框仍不触发热键');
  assert.equal(resolveReviewShortcut({ ...base, matchPanelOpen: true, isContentEditable: true }), null);
  // A/B 临时预演：保留 Space 播放/暂停与逐帧/Escape 试听导航；会改时间轴/工具/选中内容的键一律不生效。
  assert.deepEqual(shortcut({ matchPreviewOpen: true }), { type: 'toggle-play' }, 'A/B 预演打开时 Space 仍播放/暂停');
  assert.deepEqual(shortcut({ matchPreviewOpen: true, key: 'ArrowLeft', code: 'ArrowLeft' }), { type: 'seek-frames', deltaFrames: -1 });
  assert.deepEqual(shortcut({ matchPreviewOpen: true, key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }), { type: 'seek-frames', deltaFrames: 10 });
  assert.deepEqual(shortcut({ matchPreviewOpen: true, key: 'Escape', code: 'Escape' }), { type: 'escape' });
  for (const key of [{ key: 'v' }, { key: 'b' }, { key: 'n' }, { key: 'Delete' }, { key: 'z', ctrlKey: true },
    { key: 'B', ctrlKey: true }, { key: 'z', ctrlKey: true, shiftKey: true }]) {
    assert.equal(resolveReviewShortcut({ ...base, code: undefined, ...key, matchPreviewOpen: true }), null,
      `A/B 预演不得触发会改时间轴/工具的键 ${JSON.stringify(key)}`);
  }
  assert.equal(resolveReviewShortcut({ ...base, matchPreviewOpen: true, tagName: 'INPUT' }), null);
  assert.equal(resolveReviewShortcut({ ...base, defaultPrevented: true }), null);
  assert.equal(resolveReviewShortcut({ ...base, isComposing: true }), null);
  // 普通按钮上的空格仍沿用原空格播放行为；输入框中的空格才由浏览器输入。
  assert.deepEqual(shortcut({ tagName: 'BUTTON' }), { type: 'toggle-play' });
}

console.log('PASS review UX pure helpers: pool recommendation/search, match draft expiry/adoption/preview, marker layout/navigation, shortcut focus guards');
