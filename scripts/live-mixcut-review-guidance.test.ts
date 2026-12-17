/**
 * 06：配镜只读指导模型验收。
 *
 * 一、纯模型：用合成夹具覆盖放/取、同片多动作、人工修改前后、缺口、不确定、
 * 等长可应用/不可应用原因、markers 排序与稳定 id、缺证据/版本不匹配 unavailable。
 * 二、隔离数据库：真实生成链（假模型、临时库、本地合成小视频）验证
 * getBatchOutputArrangementView 带可选 guidance、GET 只读、编辑推进 revisionKey、
 * retry 替换配镜记录后旧版本成片降级 unavailable。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
import {
  buildReviewGuidance, type ReviewGuidanceInput, type ReviewGuidanceScheduleInput, type ReviewGuidanceAssetFact,
  type ReviewGuidanceClipInput,
} from '../lib/live-mixcut/formula/review-guidance.ts';
import { EDITORIAL_RULES_VERSION, type TakePolicy } from '../lib/live-mixcut/editorial/action-state-policy.ts';
import type {
  FormulaLineMatch, FormulaLineMatchCandidate, FormulaLineMatchDocument, FormulaLineMatchNeed,
} from '../lib/live-mixcut/formula/line-matching.ts';
import type { FormulaSelection } from '../lib/live-mixcut/formula/selection.ts';
import type { FormulaShotGap } from '../lib/live-mixcut/formula/shot-gaps.ts';
import type { BatchReviewIssue } from '../lib/live-mixcut/review-context.ts';
import { buildMatchDraft, resolveMatchAdoption } from '../components/live-mixcut/review/review-ui-state.ts';
import type { BatchOutputClipEditView } from '../lib/live-mixcut/output-arrangement.ts';

// ---------------------------------------------------------------------------
// 合成夹具
// ---------------------------------------------------------------------------

function policyOf(candidateId: string, over: Partial<TakePolicy> = {}): TakePolicy {
  return {
    version: 'take-policy/1', candidateId, bindingId: `binding-${candidateId}`, factIds: ['fact-1'], needKind: 'transition',
    requiredEvidenceUs: [{ inUs: 0, outUs: 400_000 }], allowedWindowsUs: [{ inUs: 0, outUs: 4_000_000 }], forbiddenUs: [],
    ...over,
  };
}

function needOf(over: Partial<FormulaLineMatchNeed> = {}): FormulaLineMatchNeed {
  return {
    subject: '书', detail: null, action: '放下', kind: 'transition', explicit: true, location: '床头',
    beforeStates: ['手中'], afterStates: ['放稳'], ...over,
  };
}

function candidateOf(over: Partial<FormulaLineMatchCandidate> & Pick<FormulaLineMatchCandidate, 'candidateId' | 'assetId' | 'code' | 'score'>): FormulaLineMatchCandidate {
  const candidateId = over.candidateId!;
  return {
    contentFingerprint: `fp-${over.assetId}`, sourceName: `${over.code}_素材.mp4`, shotScale: 'other', folders: [],
    group: null, actionKind: 'discrete', bindingId: `binding-${over.assetId}`,
    takeInUs: 0, takeOutUs: 1_600_000, eligible: true, rejectedReason: null,
    decision: 'eligible', reasonCode: 'eligible', factIds: ['fact-1'], matchedFactIds: ['fact-1'], policy: policyOf(candidateId),
    ...over,
  };
}

function lineOf(lineIndex: number, text: string, over: Partial<FormulaLineMatch> = {}): FormulaLineMatch {
  return {
    lineIndex, text, paragraph: 'selling_point', status: 'matched', code: 'M1', assetId: 'a-place', score: 9,
    takeInUs: 0, takeOutUs: 1_600_000, source: 'auto', reason: '按模型候选与证据核验结果选用这份原片', missing: null,
    need: needOf(), candidates: [], ...over,
  };
}

function docOf(lines: FormulaLineMatch[], over: Partial<FormulaLineMatchDocument> = {}): FormulaLineMatchDocument {
  return {
    structureVersion: 'formula-line-matching/2', promptVersion: 'formula-line-matching/2',
    editorialRulesVersion: EDITORIAL_RULES_VERSION, candidateManifestFingerprint: 'manifest-fp',
    scriptKey: '1:2', scriptNumber: '12', copyIndex: 1, inputFingerprint: 'fingerprint-v1',
    modelIdentity: { id: 'fixture', name: 'fixture', model: 'fixture' }, status: 'complete', reused: false,
    lines, createdAt: '2026-12-17T10:00:00.000Z', revision: 1, ...over,
  };
}

function schedClip(over: Record<string, unknown>): ReviewGuidanceScheduleInput['timeline']['clips'][number] {
  return {
    id: 'sched-0', kind: 'vo', logicalCode: 'M1', assetId: 'a-place', contentFingerprint: 'fp-a-place',
    fileName: 'M1.mp4', sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartFrame: 0, timelineEndFrame: 40,
    timelineStartUs: 0, timelineEndUs: 1_600_000, lineIndexes: [0], slotIndex: 0, ...over,
  } as unknown as ReviewGuidanceScheduleInput['timeline']['clips'][number];
}

function schedSound(over: Record<string, unknown>): ReviewGuidanceScheduleInput['timeline']['sounds'][number] {
  return {
    id: 'narr-0', kind: 'narration', slotIndex: null, lineIndexes: [0], logicalCode: null, assetId: null,
    contentFingerprint: 'fp-narration', fileName: null, text: '台词', timelineStartFrame: 0, timelineEndFrame: 40,
    timelineStartUs: 0, timelineEndUs: 1_600_000, sourceInUs: 0, sourceOutUs: 1_600_000, ...over,
  } as unknown as ReviewGuidanceScheduleInput['timeline']['sounds'][number];
}

function scheduleOf(clips: Array<Record<string, unknown>>, sounds: Array<Record<string, unknown>>): ReviewGuidanceScheduleInput {
  return {
    timeline: {
      algorithmVersion: 'formula-scheduling/8', mode: 'narration', fps: 25, clips: clips.map(schedClip),
      sounds: sounds.map(schedSound), words: [], marks: [], unused: [], totalFrames: 200, totalDurationUs: 8_000_000,
      speechEndUs: 8_000_000, lineGaps: [], warnings: [],
    } as unknown as ReviewGuidanceScheduleInput['timeline'],
  };
}

function selectionOf(slots: Array<{ slotId: string; clipId: number; assetId: string; code: string }>): FormulaSelection {
  return {
    algorithmVersion: 'formula-selection/7', status: 'selected', executionReady: false,
    slots: slots.map(slot => ({
      slotId: slot.slotId, clipId: slot.clipId, logicalCode: slot.code, sourceLogicalCode: slot.code,
      assetId: slot.assetId, candidate: { assetId: slot.assetId, contentFingerprint: `fp-${slot.assetId}` },
      media: null, rangeStatus: 'pending', reason: 'line_match',
      lineMatch: { lineIndex: slot.clipId, code: slot.code, score: 9, takeInUs: 0, takeOutUs: 1_600_000, source: 'auto' },
    })),
  } as unknown as FormulaSelection;
}

function currentClip(over: Partial<ReviewGuidanceClipInput> & Pick<ReviewGuidanceClipInput, 'clipId'>): ReviewGuidanceClipInput {
  return {
    segmentId: 'slot-0', assetId: 'a-place', contentFingerprint: 'fp-a-place', sourceStartUs: 0, sourceEndUs: 1_600_000,
    timelineStartUs: 0, timelineEndUs: 1_600_000, locked: false, playbackRate: 1, ...over,
  };
}

function asset(assetId: string, over: Partial<ReviewGuidanceAssetFact> = {}): ReviewGuidanceAssetFact {
  return {
    assetId, displayName: `${assetId} 展示名`, contentFingerprint: `fp-${assetId}`, inPool: true, excluded: false,
    disabled: false, available: true, usableInUs: 0, usableOutUs: 4_000_000, ...over,
  };
}

const ASSET_FACTS: ReviewGuidanceAssetFact[] = [
  asset('a-place'), asset('a-take'), asset('a-other', { usableInUs: 0, usableOutUs: 4_000_000 }),
];

const NARRATION_PLAN = {
  clips: [
    { id: 'narr-0', kind: 'narration' as const, timelineStartUs: 0, timelineEndUs: 1_600_000 },
    { id: 'narr-1', kind: 'narration' as const, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
  ],
};

function baseInput(over: Partial<ReviewGuidanceInput> = {}): ReviewGuidanceInput {
  const placeCandidates = [
    candidateOf({ candidateId: 'cand-place-a', assetId: 'a-place', code: 'M1', score: 9 }),
    candidateOf({ candidateId: 'cand-take-a', assetId: 'a-place', code: 'M1', score: 4, decision: 'rejected',
      eligible: false, reasonCode: 'direction_conflict', factIds: ['fact-take'], matchedFactIds: [],
      takeInUs: 2_400_000, takeOutUs: 4_000_000, policy: null,
      rejectedReason: '动作方向相反：本句要求「放下」，画面事实是「拿起」' }),
    candidateOf({ candidateId: 'cand-take-b', assetId: 'a-take', code: 'M2', score: 8, decision: 'rejected',
      eligible: false, reasonCode: 'hard_precheck', policy: null, rejectedReason: '平台标注不允许用在这个平台' }),
  ];
  const takeCandidates = [
    candidateOf({ candidateId: 'cand-take-b-2', assetId: 'a-take', code: 'M2', score: 8,
      takeInUs: 2_400_000, takeOutUs: 4_000_000,
      policy: policyOf('cand-take-b-2', { allowedWindowsUs: [{ inUs: 2_400_000, outUs: 4_000_000 }],
        requiredEvidenceUs: [{ inUs: 2_400_000, outUs: 2_800_000 }] }) }),
  ];
  const lines = [
    lineOf(0, '床头还能放绘本', { candidateId: 'cand-place-a', candidates: placeCandidates }),
    lineOf(1, '明天再拿下来', { candidateId: 'cand-take-b-2', code: 'M2', assetId: 'a-take', score: 8,
      takeInUs: 2_400_000, takeOutUs: 4_000_000, need: needOf({ action: '拿起', beforeStates: ['放稳'], afterStates: ['手中'] }),
      candidates: takeCandidates }),
  ];
  return {
    planId: 'plan-1', outputVersionId: 'ov-1', editRevision: 0, timelineStageId: 'sched-stage-1', selectionStageId: 'sel-stage-1',
    clips: [
      currentClip({ clipId: 'sched-0', segmentId: 'slot-0', assetId: 'a-place', sourceStartUs: 0, sourceEndUs: 1_600_000,
        timelineStartUs: 0, timelineEndUs: 1_600_000 }),
      currentClip({ clipId: 'sched-1', segmentId: 'slot-1', assetId: 'a-take', sourceStartUs: 2_400_000,
        sourceEndUs: 4_000_000, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 }),
    ],
    assets: ASSET_FACTS,
    audioPlan: NARRATION_PLAN,
    shotGaps: [],
    issues: [],
    schedule: scheduleOf([
      { id: 'sched-0', slotIndex: 0, lineIndexes: [0], assetId: 'a-place', logicalCode: 'M1', sourceInUs: 0, sourceOutUs: 1_600_000,
        timelineStartUs: 0, timelineEndUs: 1_600_000 },
      { id: 'sched-1', slotIndex: 1, lineIndexes: [1], assetId: 'a-take', contentFingerprint: 'fp-a-take', logicalCode: 'M2', sourceInUs: 2_400_000, sourceOutUs: 4_000_000,
        timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
    ], [
      { id: 'narr-0', lineIndexes: [0], timelineStartUs: 0, timelineEndUs: 1_600_000 },
      { id: 'narr-1', lineIndexes: [1], timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
    ]),
    selection: selectionOf([
      { slotId: 'slot-0', clipId: 0, assetId: 'a-place', code: 'M1' },
      { slotId: 'slot-1', clipId: 1, assetId: 'a-take', code: 'M2' },
    ]),
    match: { document: docOf(lines), revision: 1, inputFingerprint: 'fingerprint-v1', planId: 'plan-1', requestId: 'req-1' },
    ...over,
  };
}

// ---------------------------------------------------------------------------
// 一、纯模型
// ---------------------------------------------------------------------------

// 1. 放/取与同片多动作：候选不按 assetId 合并；结论和原因原样来自 02 文档；未知理由不编造。
{
  const guidance = buildReviewGuidance(baseInput());
  assert.equal(guidance.status, 'available');
  assert.equal(guidance.reason, null);
  assert.equal(guidance.unavailableCode, null);
  assert.deepEqual(guidance.revisionKey, {
    outputVersionId: 'ov-1', editRevision: 0, timelineStageId: 'sched-stage-1', selectionStageId: 'sel-stage-1',
    matchRevision: 1, matchFingerprint: 'fingerprint-v1',
  });
  assert.deepEqual(guidance.poolAssetIds, ['a-place', 'a-take', 'a-other']);
  assert.equal(guidance.lines.length, 2);
  const [place, take] = guidance.lines;
  assert.equal(place!.lineIndex, 0);
  assert.equal(place!.text, '床头还能放绘本');
  assert.deepEqual(place!.need, needOf());
  assert.equal(place!.match.reason, '按模型候选与证据核验结果选用这份原片', '选择理由原样来自配镜记录');
  assert.equal(place!.match.source, 'auto');
  assert.equal(place!.match.code, 'M1');
  assert.equal(place!.baseline.clips[0]!.clipId, 'sched-0');
  assert.equal(place!.baseline.clips[0]!.slotId, 'slot-0');
  assert.equal(place!.baseline.clips[0]!.sourceInUs, 0);
  assert.equal(place!.baseline.clips[0]!.timelineEndUs, 1_600_000);
  assert.equal(place!.baseline.sounds[0]!.soundId, 'narr-0');
  assert.equal(place!.baseline.sounds[0]!.text, '台词');
  assert.deepEqual(place!.currentClips.map(clip => [clip.clipId, clip.sourceStartUs, clip.sourceEndUs, clip.timelineStartUs, clip.timelineEndUs,
    clip.protectedSource, clip.displayName]), [['sched-0', 0, 1_600_000, 0, 1_600_000, false, 'a-place 展示名']]);
  assert.equal(place!.target.kind, 'narration');
  assert.equal(place!.target.applyable, true);
  assert.equal(place!.target.reason, null);
  assert.equal(place!.target.clipId, 'sched-0');
  // 同一素材 a-place 的两个候选（放/取动作）分别保留，不按 assetId 吞并。
  assert.equal(place!.candidates.length, 3);
  assert.deepEqual(place!.candidates.map(item => item.candidateId), ['cand-place-a', 'cand-take-a', 'cand-take-b']);
  assert.equal(new Set(place!.candidates.map(item => item.candidateId)).size, 3);
  const chosen = place!.candidates[0]!;
  assert.equal(chosen.selected, true);
  assert.equal(chosen.decision, 'eligible');
  assert.equal(chosen.eligible, true);
  assert.equal(chosen.reasonCode, 'eligible');
  assert.equal(chosen.applyable, true);
  assert.equal(chosen.notApplyableReason, null);
  assert.deepEqual(chosen.pool, { inPool: true, disabled: false, excluded: false, available: true,
    usableInUs: 0, usableOutUs: 4_000_000 });
  assert.equal(chosen.displayName, 'a-place 展示名');
  assert.equal(chosen.contentFingerprint, 'fp-a-place');
  const reverse = place!.candidates[1]!;
  assert.equal(reverse.assetId, chosen.assetId, '同片不同动作仍是独立候选');
  assert.equal(reverse.selected, false);
  assert.equal(reverse.eligible, false);
  assert.equal(reverse.decision, 'rejected');
  assert.equal(reverse.reasonCode, 'direction_conflict');
  assert.equal(reverse.rejectedReason, '动作方向相反：本句要求「放下」，画面事实是「拿起」');
  assert.equal(reverse.applyable, false);
  assert.equal(reverse.notApplyableReason, reverse.rejectedReason, '方向相反不开放一键采用，原因原样给出');
  const platform = place!.candidates[2]!;
  assert.equal(platform.decision, 'rejected');
  assert.equal(platform.reasonCode, 'hard_precheck');
  assert.equal(platform.notApplyableReason, '平台标注不允许用在这个平台');
  assert.equal(take!.matchStatus, 'matched');
  assert.equal(take!.target.kind, 'narration');
  assert.equal(take!.candidates[0]!.selected, true);
  assert.equal(take!.candidates[0]!.candidateId, 'cand-take-b-2');
  assert.equal(take!.candidates[0]!.applyable, true, '等长、帧对齐、在可用窗口内且 02 合格 → 可一键采用');
  assert.equal(guidance.markers.length, 0, '已匹配且无已有自检/缺口时不新造 marker');
  assert.equal('cutDecisions' in guidance, false, '没有 04 cutDecisions 时字段省略');
  console.log('纯模型 1：放/取、同片多动作、结论与原因原样 通过');
}

// 2. 受保护原声/原声+配音口播不开放一键自动采用；静音目标仍可等长替换。
{
  const protectedPlan = {
    clips: [
      ...NARRATION_PLAN.clips,
      { id: 'src-1', kind: 'source' as const, linkedVideoClipId: 'sched-1', timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
    ],
  };
  const guidance = buildReviewGuidance(baseInput({ audioPlan: protectedPlan }));
  const [place, take] = guidance.lines;
  assert.equal(place!.target.kind, 'narration');
  assert.equal(place!.target.applyable, true, '配音目标不受另一句原声影响');
  assert.equal(take!.target.kind, 'protected_source');
  assert.equal(take!.target.applyable, false);
  assert.match(String(take!.target.reason), /受保护原声/);
  assert.match(String(take!.target.reason), /原声\+配音口播|原声\/原声\+配音口播/);
  assert.equal(take!.target.clipId, 'sched-1');
  const cand = take!.candidates[0]!;
  assert.equal(cand.decision, 'eligible', '02 结论仍是 eligible，不被 guidance 改写');
  assert.equal(cand.applyable, false, '受保护原声目标不开放一键采用');
  assert.match(String(cand.notApplyableReason), /受保护原声/);

  const silentPlan = { clips: [NARRATION_PLAN.clips[0]!] };
  const silent = buildReviewGuidance(baseInput({ audioPlan: silentPlan }));
  assert.equal(silent.lines[1]!.target.kind, 'silent');
  assert.equal(silent.lines[1]!.target.applyable, true);
  assert.equal(silent.lines[1]!.candidates[0]!.applyable, true, '静音目标可等长替换');
  // 缺少声音计划时保守关闭。
  const unknown = buildReviewGuidance(baseInput({ audioPlan: null }));
  assert.equal(unknown.lines[0]!.target.kind, 'unknown');
  assert.equal(unknown.lines[0]!.candidates[0]!.applyable, false);
  assert.match(String(unknown.lines[0]!.candidates[0]!.notApplyableReason), /声音计划/);
  console.log('纯模型 2：受保护原声/原声+配音口播与静音/配音目标 通过');
}

// 3. 等长可应用与不可应用原因：长度、帧边界、政策复验、池状态、废片、排除、有效片段、内容变化、不确定、旧版记录。
{
  const mutateLine = (mutate: (input: ReviewGuidanceInput) => void) => {
    const input = baseInput();
    mutate(input);
    return buildReviewGuidance(input).lines[0]!.candidates[0]!;
  };
  // raw suggested take 短于目标时长不再一刀切拒绝：policy 安全窗能帧对齐裁出等长且覆盖必要证据的段就可替换。
  const rawShort = mutateLine(input => {
    const inputLine = input.match!.document.lines[0]!;
    const cand = inputLine.candidates[0]!;
    cand.takeOutUs = 1_000_000;
    cand.policy = policyOf(cand.candidateId!, { allowedWindowsUs: [{ inUs: 0, outUs: 4_000_000 }],
      requiredEvidenceUs: [{ inUs: 0, outUs: 400_000 }] });
  });
  assert.equal(rawShort.applyable, true, 'raw suggested take 不是唯一可用窗：安全窗可裁出等长且覆盖证据的帧对齐段');
  assert.deepEqual([rawShort.takeInUs, rawShort.takeOutUs], [0, 1_600_000]);
  const unified = baseInput();
  unified.schedule!.timeline.sounds = [schedSound({ id: 'unified', unifiedNarrationVersion: 'single-take/1',
    lineIndexes: [0, 1], timelineEndUs: 3_200_000, sourceOutUs: 3_200_000, lineWindows: [
      { lineIndex: 0, timelineStartUs: 0, timelineEndUs: 1_600_000 },
      { lineIndex: 1, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
    ] })];
  const alternative = candidateOf({ candidateId: 'different', assetId: 'a-other', code: 'M3', score: 8,
    takeInUs: 0, takeOutUs: 4_000_000, policy: policyOf('different', {
      requiredEvidenceUs: [{ inUs: 2_000_000, outUs: 3_000_000 }], forbiddenUs: [{ inUs: 0, outUs: 1_500_000 }],
    }) });
  unified.match!.document.lines[0]!.candidates.push(alternative);
  const guidance = buildReviewGuidance(unified);
  assert.deepEqual(guidance.lines.map(line => line.baseline.sounds.map(s => [s.timelineStartUs, s.timelineEndUs])),
    [[[0, 1_600_000]], [[1_600_000, 3_200_000]]]);
  const candidate = guidance.lines[0]!.candidates.find(c => c.candidateId === 'different')!;
  assert.deepEqual([candidate.takeInUs, candidate.takeOutUs], [1_520_000, 3_120_000]);
  const view = { planId: guidance.planId, outputVersionId: guidance.outputVersionId, editRevision: guidance.editRevision,
    guidance } as BatchOutputClipEditView;
  const draft = buildMatchDraft(view, { lineIndex: 0, candidate, savedPlayheadSec: 0, savedSelection: null, returnTab: 'picture' });
  assert.ok(draft.ok);
  assert.equal(resolveMatchAdoption(draft.draft, view).ok, true, '后端求出的等长取段可直接试听并采用');
  const overlap = mutateLine(input => {
    input.match!.document.lines[0]!.candidates[0] = candidateOf({ assetId: 'a-take', code: 'M2', score: 9,
      candidateId: 'already-used', takeInUs: 2_400_000, takeOutUs: 4_000_000,
      policy: policyOf('already-used', { allowedWindowsUs: [{ inUs: 2_400_000, outUs: 4_000_000 }],
        requiredEvidenceUs: [{ inUs: 2_400_000, outUs: 3_200_000 }] }) });
  });
  assert.equal(overlap.applyable, false, '不能把后一句已使用的画面重复用于前一句');
  // 候选安全窗本身短于目标片段时长 → 不能等长替换。
  const short = mutateLine(input => {
    const cand = input.match!.document.lines[0]!.candidates[0]!;
    cand.takeOutUs = 1_520_000;
    cand.policy = policyOf(cand.candidateId!, { allowedWindowsUs: [{ inUs: 0, outUs: 1_000_000 }],
      requiredEvidenceUs: [{ inUs: 0, outUs: 400_000 }] });
  });
  assert.equal(short.applyable, false);
  assert.match(String(short.notApplyableReason), /可用安全窗不足/);
  // 帧边界：安全窗内没有任何 25fps 帧对齐的等长起点（不是只看 raw take 是否对齐）。
  const offFrame = mutateLine(input => {
    const inputLine = input.match!.document.lines[0]!;
    const cand = inputLine.candidates[0]!;
    cand.takeInUs = 10_000; cand.takeOutUs = 1_610_000;
    inputLine.takeInUs = 10_000; inputLine.takeOutUs = 1_610_000;
    cand.policy = policyOf(cand.candidateId!, { allowedWindowsUs: [{ inUs: 10_000, outUs: 1_610_000 }],
      requiredEvidenceUs: [{ inUs: 10_000, outUs: 410_000 }] });
  });
  assert.equal(offFrame.applyable, false);
  assert.match(String(offFrame.notApplyableReason), /帧边界/);
  // 02 最终区间复验（禁用区相交）
  const forbidden = mutateLine(input => {
    const cand = input.match!.document.lines[0]!.candidates[0]!;
    cand.policy = policyOf(cand.candidateId!, { forbiddenUs: [{ inUs: 800_000, outUs: 1_200_000 }] });
  });
  assert.equal(forbidden.applyable, false);
  assert.match(String(forbidden.notApplyableReason), /未通过最终区间复验/);
  // 缺 policy
  const noPolicy = mutateLine(input => { input.match!.document.lines[0]!.candidates[0]!.policy = null; });
  assert.equal(noPolicy.applyable, false);
  assert.match(String(noPolicy.notApplyableReason), /取段证明策略/);
  // 不确定结论
  const uncertain = mutateLine(input => {
    const cand = input.match!.document.lines[0]!.candidates[0]!;
    cand.decision = 'uncertain'; cand.eligible = false; cand.reasonCode = 'uncertain_evidence';
    cand.rejectedReason = '证据不确定：动作完成点不清晰'; cand.policy = null;
  });
  assert.equal(uncertain.decision, 'uncertain');
  assert.equal(uncertain.applyable, false);
  assert.equal(uncertain.notApplyableReason, '证据不确定：动作完成点不清晰');
  // 池状态
  const disabled = mutateLine(input => { input.assets = [asset('a-place', { disabled: true }), asset('a-take')]; });
  assert.equal(disabled.pool.disabled, true);
  assert.equal(disabled.pool.available, false);
  assert.equal(disabled.applyable, false);
  assert.match(String(disabled.notApplyableReason), /废片/);
  const excluded = mutateLine(input => { input.assets = [asset('a-place', { excluded: true }), asset('a-take')]; });
  assert.equal(excluded.pool.excluded, true);
  assert.equal(excluded.applyable, false);
  assert.match(String(excluded.notApplyableReason), /排除/);
  const gone = mutateLine(input => { input.assets = [asset('a-take')]; });
  assert.equal(gone.pool.inPool, false);
  assert.equal(gone.applyable, false);
  assert.match(String(gone.notApplyableReason), /不在当前素材池/);
  const unavailableSource = mutateLine(input => { input.assets = [asset('a-place', { available: false }), asset('a-take')]; });
  assert.equal(unavailableSource.applyable, false);
  assert.match(String(unavailableSource.notApplyableReason), /来源不可用/);
  const changed = mutateLine(input => { input.assets = [asset('a-place', { contentFingerprint: 'fp-changed' }), asset('a-take')]; });
  assert.equal(changed.applyable, false);
  assert.match(String(changed.notApplyableReason), /内容已变化/);
  const narrowRange = mutateLine(input => { input.assets = [asset('a-place', { usableInUs: 0, usableOutUs: 1_000_000 }), asset('a-take')]; });
  assert.equal(narrowRange.applyable, false);
  assert.match(String(narrowRange.notApplyableReason), /超出该素材当前有效片段/);
  const noRange = mutateLine(input => { input.assets = [asset('a-place', { usableInUs: null, usableOutUs: null }), asset('a-take')]; });
  assert.equal(noRange.applyable, false);
  assert.match(String(noRange.notApplyableReason), /没有可用的有效片段/);
  // 旧版 /1 记录：可用但全部候选不开放一键自动采用（不推定为已验证）
  const legacy = buildReviewGuidance(baseInput({
    match: {
      document: docOf(baseInput().match!.document.lines, { structureVersion: 'formula-line-matching/1',
        promptVersion: 'formula-line-matching/1', editorialRulesVersion: undefined, candidateManifestFingerprint: undefined } as Partial<FormulaLineMatchDocument>),
      revision: 1, inputFingerprint: 'fingerprint-v1', planId: 'plan-1', requestId: 'req-1',
    },
  }));
  assert.equal(legacy.status, 'available');
  assert.equal(legacy.lines[0]!.candidates[0]!.applyable, false);
  assert.match(String(legacy.lines[0]!.candidates[0]!.notApplyableReason), /旧版配镜记录/);
  console.log('纯模型 3：等长可应用/不可应用原因与旧版记录 通过');
}

// 4. 人工修改前后：拆分、换片、裁切、删除、插入、补缺口、移序 + 多片段不开放等长换片。
{
  const lines = [
    lineOf(0, '第一句', { candidateId: 'c0', candidates: [candidateOf({ candidateId: 'c0', assetId: 'a-place', code: 'M1', score: 9 })] }),
    lineOf(1, '第二句', { candidateId: 'c1', code: 'M2', assetId: 'a-take', takeInUs: 2_400_000, takeOutUs: 4_000_000,
      candidates: [candidateOf({ candidateId: 'c1', assetId: 'a-take', code: 'M2', score: 8, takeInUs: 2_400_000, takeOutUs: 4_000_000 })] }),
    lineOf(2, '第三句', { candidateId: 'c2', code: 'M2', assetId: 'a-take', takeInUs: 2_400_000, takeOutUs: 4_000_000,
      candidates: [candidateOf({ candidateId: 'c2', assetId: 'a-take', code: 'M2', score: 8, takeInUs: 2_400_000, takeOutUs: 4_000_000 })] }),
    lineOf(3, '第四句', { candidateId: 'c3', assetId: 'a-place', candidates: [candidateOf({ candidateId: 'c3', assetId: 'a-place', code: 'M1', score: 9 })] }),
  ];
  const schedule = scheduleOf([
    { id: 'sched-0', slotIndex: 0, lineIndexes: [0], assetId: 'a-place', logicalCode: 'M1', sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartUs: 0, timelineEndUs: 1_600_000 },
    { id: 'sched-1', slotIndex: 1, lineIndexes: [1], assetId: 'a-take', contentFingerprint: 'fp-a-take', logicalCode: 'M2', sourceInUs: 2_400_000, sourceOutUs: 4_000_000, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 },
    { id: 'sched-2', slotIndex: 2, lineIndexes: [2], assetId: 'a-take', contentFingerprint: 'fp-a-take', logicalCode: 'M2', sourceInUs: 2_400_000, sourceOutUs: 4_000_000, timelineStartUs: 3_200_000, timelineEndUs: 4_800_000 },
    { id: 'sched-3', slotIndex: 3, lineIndexes: [3], assetId: 'a-place', logicalCode: 'M1', sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartUs: 4_800_000, timelineEndUs: 6_400_000 },
  ], []);
  const selection = selectionOf([
    { slotId: 'slot-0', clipId: 0, assetId: 'a-place', code: 'M1' },
    { slotId: 'slot-1', clipId: 1, assetId: 'a-take', code: 'M2' },
    { slotId: 'slot-2', clipId: 2, assetId: 'a-take', code: 'M2' },
    { slotId: 'slot-3', clipId: 3, assetId: 'a-place', code: 'M1' },
  ]);
  const clips: ReviewGuidanceClipInput[] = [
    // 第 1 句被拆成两个片段。
    currentClip({ clipId: 'sched-0', segmentId: 'slot-0', sourceStartUs: 0, sourceEndUs: 800_000, timelineStartUs: 0, timelineEndUs: 800_000 }),
    currentClip({ clipId: 'manual:split-0', segmentId: 'slot-0', sourceStartUs: 800_000, sourceEndUs: 1_600_000, timelineStartUs: 800_000, timelineEndUs: 1_600_000 }),
    // 第 2 句被人工换片（同槽位/时刻换素材）。
    currentClip({ clipId: 'sched-1', segmentId: 'slot-1', assetId: 'a-place', contentFingerprint: 'fp-a-place', sourceStartUs: 0, sourceEndUs: 1_600_000, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 }),
    // 第 3 句被人工裁切入点（2.4s → 2.6s），以及一个未归槽的人工插入片段重叠该句窗口。
    currentClip({ clipId: 'sched-2', segmentId: 'slot-2', assetId: 'a-take', contentFingerprint: 'fp-a-take', sourceStartUs: 2_600_000, sourceEndUs: 4_000_000, timelineStartUs: 3_200_000, timelineEndUs: 4_600_000 }),
    currentClip({ clipId: 'manual:insert', segmentId: '', assetId: 'a-other', contentFingerprint: 'fp-a-other', sourceStartUs: 0, sourceEndUs: 400_000, timelineStartUs: 4_200_000, timelineEndUs: 4_600_000 }),
    // 第 4 句被删除 → 无当前片段。
  ];
  const guidance = buildReviewGuidance(baseInput({
    planId: 'plan-4', schedule, selection, clips,
    match: { document: docOf(lines), revision: 2, inputFingerprint: 'fp-manual', planId: 'plan-4', requestId: 'req-4' },
    originalShotGaps: [], shotGaps: [],
  }));
  assert.equal(guidance.status, 'available');
  const [line0, line1, line2, line3] = guidance.lines;
  // 拆分
  assert.equal(line0!.currentClips.length, 2);
  assert.deepEqual(line0!.currentClips.map(clip => [clip.clipId, clip.sourceStartUs, clip.sourceEndUs, clip.timelineStartUs, clip.timelineEndUs]),
    [['sched-0', 0, 800_000, 0, 800_000], ['manual:split-0', 800_000, 1_600_000, 800_000, 1_600_000]]);
  assert.equal(line0!.target.kind, 'multiple_clips');
  assert.equal(line0!.target.applyable, false);
  assert.equal(line0!.candidates[0]!.applyable, false);
  assert.match(String(line0!.candidates[0]!.notApplyableReason), /多个片段|整句等长/);
  const split = line0!.modifications.find(item => item.kind === 'split');
  assert.ok(split && split.kind === 'split');
  assert.equal(split.before[0]!.sourceInUs, 0);
  assert.equal(split.after.length, 2);
  assert.equal(line0!.modified, true);
  // 换片
  const replaced = line1!.modifications.find(item => item.kind === 'replaced');
  assert.ok(replaced && replaced.kind === 'replaced');
  assert.equal(replaced.before.selectedCode, 'M2');
  assert.equal(replaced.before.assetId, 'a-take');
  assert.equal(replaced.after.assetId, 'a-place');
  assert.equal(replaced.after.contentFingerprint, 'fp-a-place');
  assert.equal(replaced.after.clipId, 'sched-1');
  assert.equal(line1!.currentClips.length, 1);
  assert.equal(line1!.currentClips[0]!.assetId, 'a-place');
  // 裁切 + 插入
  const trimmed = line2!.modifications.find(item => item.kind === 'trimmed');
  assert.ok(trimmed && trimmed.kind === 'trimmed');
  assert.deepEqual(trimmed.before, { sourceInUs: 2_400_000, sourceOutUs: 4_000_000 });
  assert.deepEqual(trimmed.after, [{ sourceInUs: 2_600_000, sourceOutUs: 4_000_000 }]);
  const inserted = line2!.modifications.find(item => item.kind === 'inserted');
  assert.ok(inserted && inserted.kind === 'inserted');
  assert.equal(inserted.clipId, 'manual:insert');
  assert.equal(line2!.currentClips.length, 2);
  // 删除
  assert.equal(line3!.currentClips.length, 0);
  assert.equal(line3!.target.kind, 'none');
  assert.ok(line3!.modifications.some(item => item.kind === 'deleted' && item.originalCode === 'M1'));
  assert.equal(guidance.changes!.counts.replaced, 1);
  assert.equal(guidance.changes!.counts.trimmed, 1);
  assert.equal(guidance.changes!.counts.split, 1);
  assert.equal(guidance.changes!.counts.inserted, 1);
  assert.equal(guidance.changes!.counts.deleted, 1);
  // 补缺口：原缺口区间被插入片段等长覆盖 → gap_filled，且该句 currentClips 归因到补镜片段。
  const gapSchedule = scheduleOf([
    { id: 'sched-0', slotIndex: 0, lineIndexes: [0], assetId: 'a-place', logicalCode: 'M1', sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartUs: 0, timelineEndUs: 1_600_000 },
  ], [{ id: 'narr-1', lineIndexes: [1], timelineStartUs: 1_600_000, timelineEndUs: 2_400_000 }]);
  const originalGap: FormulaShotGap = {
    gapId: 'gap:1', lineIndex: 1, text: '缺一句', status: 'short_take', missing: '缺少画面', reason: '画面不足',
    timelineStartUs: 1_600_000, timelineEndUs: 2_400_000, prevClipId: null, nextClipId: null, soundStatus: 'narration',
  };
  const gapFilled = buildReviewGuidance(baseInput({
    schedule: gapSchedule,
    selection: selectionOf([{ slotId: 'slot-0', clipId: 0, assetId: 'a-place', code: 'M1' }]),
    clips: [
      currentClip({ clipId: 'sched-0', segmentId: 'slot-0' }),
      currentClip({ clipId: 'manual:gap-fill', segmentId: '', assetId: 'a-other', contentFingerprint: 'fp-a-other',
        sourceStartUs: 0, sourceEndUs: 800_000, timelineStartUs: 1_600_000, timelineEndUs: 2_400_000 }),
    ],
    shotGaps: [], originalShotGaps: [originalGap],
    match: { document: docOf([
      lineOf(0, '放书', { candidateId: 'c0', candidates: [candidateOf({ candidateId: 'c0', assetId: 'a-place', code: 'M1', score: 9 })] }),
      lineOf(1, '拿书', { status: 'no_candidate', code: null, assetId: null, score: null, takeInUs: null, takeOutUs: null,
        reason: '候选都不合格：动作方向相反', missing: '缺少能看清「拿起」的画面', candidateId: null, bindingId: null, policy: null,
        candidates: [candidateOf({ candidateId: 'c1', assetId: 'a-take', code: 'M2', score: 4, eligible: false, decision: 'rejected',
          reasonCode: 'direction_conflict', policy: null, rejectedReason: '动作方向相反' })] }),
    ]), revision: 1, inputFingerprint: 'fp-gap', planId: 'plan-1', requestId: 'req-1' },
  }));
  const filledLine = gapFilled.lines[1]!;
  assert.equal(filledLine.currentClips.length, 1, '补镜片段按缺口窗口归到该句');
  assert.equal(filledLine.currentClips[0]!.clipId, 'manual:gap-fill');
  assert.equal(filledLine.target.kind, 'narration', '缺口已补齐后可按目标类型等长换片');
  const gapFilledMod = filledLine.modifications.find(item => item.kind === 'gap_filled');
  assert.ok(gapFilledMod && gapFilledMod.kind === 'gap_filled');
  assert.equal(gapFilledMod.gapId, 'gap:1');
  console.log('纯模型 4：人工拆分/换片/裁切/插入/删除/补缺口前后 通过');
}

// 5. 移序：沿用 describeScheduleFormulaDeviations 的 reordered 事实。
{
  const lines = [
    lineOf(0, '第一句', { candidateId: 'c0', candidates: [candidateOf({ candidateId: 'c0', assetId: 'a-place', code: 'M1', score: 9 })] }),
    lineOf(1, '第二句', { candidateId: 'c1', code: 'M2', assetId: 'a-take', takeInUs: 2_400_000, takeOutUs: 4_000_000,
      candidates: [candidateOf({ candidateId: 'c1', assetId: 'a-take', code: 'M2', score: 8, takeInUs: 2_400_000, takeOutUs: 4_000_000 })] }),
  ];
  const guidance = buildReviewGuidance(baseInput({
    clips: [
      // 交换两句在时间轴上的位置。
      currentClip({ clipId: 'sched-0', segmentId: 'slot-0', assetId: 'a-place', sourceStartUs: 0, sourceEndUs: 1_600_000, timelineStartUs: 1_600_000, timelineEndUs: 3_200_000 }),
      currentClip({ clipId: 'sched-1', segmentId: 'slot-1', assetId: 'a-take', contentFingerprint: 'fp-a-take', sourceStartUs: 2_400_000, sourceEndUs: 4_000_000, timelineStartUs: 0, timelineEndUs: 1_600_000 }),
    ],
    match: { document: docOf(lines), revision: 1, inputFingerprint: 'fp-order', planId: 'plan-1', requestId: 'req-1' },
  }));
  assert.equal(guidance.changes!.reordered, true);
  assert.deepEqual(guidance.changes!.originalOrder, ['slot-0', 'slot-1']);
  assert.deepEqual(guidance.changes!.actualOrder, ['slot-1', 'slot-0']);
  assert.equal(guidance.lines[0]!.orderChanged, true);
  assert.equal(guidance.lines[1]!.orderChanged, true);
  console.log('纯模型 5：移序前后 通过');
}

// 6. 缺口/不确定/自检 markers：只引用既有结论，位置、排序、稳定 id；不新造建议/连续性风险。
{
  const issues: BatchReviewIssue[] = [
    { kind: 'self_check', tone: 'red', code: 'tail_silence', message: '结尾有静音', bodyTimeUs: 500_000,
      clipId: 'sched-0', lineIndex: 0, evidenceHash: 'sha256:' + 'a'.repeat(64) },
    { kind: 'self_check', tone: 'yellow', code: 'single_char', message: '单字字幕', cueId: 'cue-1',
      evidenceHash: 'sha256:' + 'b'.repeat(64) },
    { kind: 'deviation', message: '人工换片不是自检，不应复制为 self_check marker' },
  ];
  const gap: FormulaShotGap = {
    gapId: 'gap:1', lineIndex: 1, text: '明天再拿下来', status: 'no_candidate',
    missing: '缺少能看清「拿起」的画面', reason: '候选都不合格：动作方向相反', timelineStartUs: 1_600_000,
    timelineEndUs: 3_200_000, prevClipId: 'sched-0', nextClipId: null, soundStatus: 'narration',
  };
  const lines = [
    lineOf(0, '床头还能放绘本', { candidateId: 'cand-place-a', candidates: [candidateOf({ candidateId: 'cand-place-a', assetId: 'a-place', code: 'M1', score: 9 })] }),
    lineOf(1, '明天再拿下来', { status: 'no_candidate', code: null, assetId: null, score: null, takeInUs: null, takeOutUs: null,
      reason: '候选都不合格：动作方向相反', missing: '缺少能看清「拿起」的画面',
      need: needOf({ action: '拿起' }), candidateId: null, bindingId: null, policy: null,
      candidates: [
        candidateOf({ candidateId: 'cand-rev', assetId: 'a-take', code: 'M2', score: 4, eligible: false, decision: 'rejected',
          reasonCode: 'direction_conflict', policy: null, rejectedReason: '动作方向相反：本句要求「拿起」，画面事实是「放下」' }),
        candidateOf({ candidateId: 'cand-uncertain', assetId: 'a-other', code: 'M3', score: 3, eligible: false, decision: 'uncertain',
          reasonCode: 'uncertain_evidence', policy: null, rejectedReason: '证据不确定：动作完成点不清晰' }),
      ] }),
  ];
  const input = baseInput({
    clips: [currentClip({ clipId: 'sched-0', segmentId: 'slot-0', assetId: 'a-place', sourceStartUs: 0, sourceEndUs: 1_600_000,
      timelineStartUs: 0, timelineEndUs: 1_600_000 })],
    issues, shotGaps: [gap],
    subtitleCues: [{ id: 'cue-1', startUs: 1_000_000, endUs: 1_400_000 }],
    match: { document: docOf(lines), revision: 1, inputFingerprint: 'fp-markers', planId: 'plan-1', requestId: 'req-1' },
  });
  const issuesSnapshot = JSON.parse(JSON.stringify(issues)) as BatchReviewIssue[];
  const guidance = buildReviewGuidance(input);
  assert.deepEqual(issues, issuesSnapshot, '构建 guidance 不得改写已有 issues');
  assert.equal(guidance.status, 'available');
  assert.equal(guidance.lines[1]!.target.kind, 'gap');
  assert.equal(guidance.lines[1]!.target.applyable, false);
  // 自检 marker 引用原 issue 字段
  const selfCheck = guidance.markers.filter(marker => marker.kind === 'self_check');
  assert.equal(selfCheck.length, 2, '只复制 reviewContext 的 self_check，不把 deviation 制造成自检');
  assert.equal(selfCheck[0]!.id, `self_check:tail_silence:${'a'.repeat(16)}`);
  assert.equal(selfCheck[0]!.level, 'red');
  assert.equal(selfCheck[0]!.message, '结尾有静音');
  assert.equal(selfCheck[0]!.bodyTimeUs, 500_000);
  assert.equal(selfCheck[0]!.clipId, 'sched-0');
  assert.equal(selfCheck[0]!.lineIndex, 0);
  assert.equal(selfCheck[0]!.evidenceHash, 'sha256:' + 'a'.repeat(64));
  assert.equal(selfCheck[0]!.source, 'reviewContext');
  assert.equal(selfCheck[1]!.id, `self_check:single_char:${'b'.repeat(16)}`);
  assert.equal(selfCheck[1]!.bodyTimeUs, 1_000_000, '无 bodyTimeUs 时用 cue 起点');
  assert.equal(selfCheck[1]!.cueId, 'cue-1');
  assert.equal(selfCheck[1]!.level, 'yellow');
  // 缺口 marker
  const gapMarker = guidance.markers.find(marker => marker.kind === 'gap');
  assert.ok(gapMarker);
  assert.equal(gapMarker!.id, 'gap:gap:1');
  assert.equal(gapMarker!.level, 'gap');
  assert.equal(gapMarker!.bodyTimeUs, 1_600_000);
  assert.equal(gapMarker!.gapId, 'gap:1');
  assert.equal(gapMarker!.lineIndex, 1);
  assert.match(gapMarker!.message, /缺少能看清「拿起」的画面/);
  // 02 冲突/不确定 markers：原因原样来自候选决策，仅 info
  const conflict = guidance.markers.find(marker => marker.kind === 'action_conflict');
  assert.ok(conflict);
  assert.equal(conflict!.id, 'action_conflict:line:1');
  assert.equal(conflict!.level, 'info');
  assert.match(conflict!.message, /动作方向相反：本句要求「拿起」，画面事实是「放下」/);
  assert.equal(conflict!.bodyTimeUs, 1_600_000);
  assert.equal(conflict!.gapId, 'gap:1');
  assert.equal(conflict!.lineIndex, 1);
  assert.match(String(conflict!.evidenceHash), /^sha256:[a-f0-9]{64}$/);
  const uncertainMarker = guidance.markers.find(marker => marker.kind === 'action_uncertain');
  assert.ok(uncertainMarker);
  assert.equal(uncertainMarker!.id, 'action_uncertain:line:1');
  assert.equal(uncertainMarker!.level, 'info');
  assert.match(uncertainMarker!.message, /证据不确定：动作完成点不清晰/);
  // 没有 04 证据时不出 continuity_risk / suggestion
  assert.equal(guidance.markers.some(marker => marker.kind === 'continuity_risk' || marker.kind === 'suggestion'), false);
  // 排序：时间升序，同一时间按 kind 固定次序（gap → action_conflict → action_uncertain）
  assert.deepEqual(guidance.markers.map(marker => marker.id), [
    `self_check:tail_silence:${'a'.repeat(16)}`, `self_check:single_char:${'b'.repeat(16)}`,
    'gap:gap:1', 'action_conflict:line:1', 'action_uncertain:line:1',
  ]);
  const stable = buildReviewGuidance(input);
  assert.deepEqual(stable, guidance, '重复构建结果与 marker id 稳定');
  // 04/共享建议透传：有输入才出现，级别 info/advice，不进入阻断。
  const withAdvisory = buildReviewGuidance(baseInput({
    advisories: [
      { kind: 'continuity_risk', message: '相邻镜头动作方向接不上', bodyTimeUs: 1_500_000, clipId: 'sched-1', lineIndex: 1 },
      { kind: 'suggestion', message: '可试另一条合格候选', bodyTimeUs: 1_500_000, lineIndex: 1 },
    ],
  }));
  const continuity = withAdvisory.markers.find(marker => marker.kind === 'continuity_risk');
  const suggestion = withAdvisory.markers.find(marker => marker.kind === 'suggestion');
  assert.equal(continuity?.level, 'info');
  assert.equal(suggestion?.level, 'advice');
  assert.equal(withAdvisory.markers.some(marker => marker.level === 'red' || marker.level === 'yellow'), false);
  console.log('纯模型 6：缺口/自检/冲突/不确定 markers 与稳定排序 通过');
}

// 7. 证据缺失/版本不匹配 → unavailable，仍返回全部池素材；不拿未绑定记录生成 action markers。
{
  const gap: FormulaShotGap = {
    gapId: 'gap:0', lineIndex: 0, text: '床头还能放绘本', status: 'no_candidate', missing: '缺少画面', reason: '没有候选',
    timelineStartUs: 0, timelineEndUs: 1_600_000, prevClipId: null, nextClipId: null, soundStatus: 'narration',
  };
  const issues: BatchReviewIssue[] = [{ kind: 'self_check', tone: 'red', code: 'tail_silence', message: '结尾有静音',
    bodyTimeUs: 400_000, clipId: 'sched-0', evidenceHash: 'sha256:' + 'c'.repeat(64) }];
  const input = baseInput({
    issues, shotGaps: [gap],
    unavailable: { code: 'match_version_mismatch', reason: '逐句配镜记录已在后续重试中更新，与这一版成片冻结的依据不一致' },
  });
  const guidance = buildReviewGuidance(input);
  assert.equal(guidance.status, 'unavailable');
  assert.equal(guidance.unavailableCode, 'match_version_mismatch');
  assert.match(String(guidance.reason), /重试/);
  assert.deepEqual(guidance.lines, []);
  assert.deepEqual(guidance.poolAssetIds, ['a-place', 'a-take', 'a-other'], '不可用时仍返回全部池素材');
  assert.deepEqual(guidance.revisionKey, {
    outputVersionId: 'ov-1', editRevision: 0, timelineStageId: 'sched-stage-1', selectionStageId: 'sel-stage-1',
    matchRevision: null, matchFingerprint: null,
  }, '未绑定成功不暴露最新 retry 的 revision/fingerprint');
  assert.deepEqual(guidance.markers.map(marker => marker.kind), ['gap', 'self_check'], '自检/缺口标记与配镜证据独立');
  assert.equal(guidance.markers.some(marker => marker.kind === 'action_conflict' || marker.kind === 'action_uncertain'), false,
    '不能拿未绑定的最新文档生成动作 marker');
  assert.equal('changes' in guidance, false);

  const missing = buildReviewGuidance(baseInput({ match: null }));
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.unavailableCode, 'match_missing');
  assert.deepEqual(missing.poolAssetIds, ['a-place', 'a-take', 'a-other']);
  const noSchedule = buildReviewGuidance(baseInput({ schedule: null }));
  assert.equal(noSchedule.unavailableCode, 'schedule_missing');
  const wrongPlan = buildReviewGuidance(baseInput({ planId: 'plan-other' }));
  assert.equal(wrongPlan.status, 'unavailable');
  assert.equal(wrongPlan.unavailableCode, 'match_scope_mismatch');
  const cuts = [{ cutId: 'cut-1', suggestion: '保留原句' }];
  const withCuts = buildReviewGuidance(baseInput({ cutDecisions: cuts }));
  assert.deepEqual(withCuts.cutDecisions, cuts);
  console.log('纯模型 7：缺证据/版本不匹配 unavailable 仍返回全部池素材 通过');
}

// 8. 04 已排进冻结 timeline 的 cutDecisions：顶层与所属句原样透传，没有就省略。
{
  const decision = {
    lineIndexes: [0], logicalCode: 'M1', assetId: 'a-place', candidateId: 'cand-place-a',
    sourceInUs: 0, sourceOutUs: 1_600_000, timelineStartFrame: 0, timelineEndFrame: 40,
    anchor: { text: '放绘本', startUs: 0, endUs: 1_600_000 }, doneUs: 800_000, holdFrames: 10,
    sharedFromLine: null, borrowedFrames: 0, reason: '按动作完成点保留余量',
  };
  const input = baseInput();
  (input.schedule!.timeline as unknown as Record<string, unknown>).cutDecisions = [decision];
  const guidance = buildReviewGuidance(input);
  assert.deepEqual(guidance.cutDecisions, [decision], '顶层原样透传 04 cutDecisions');
  assert.deepEqual(guidance.lines[0]!.cutDecisions, [decision], '所属句带出原样决策与原因');
  assert.equal('cutDecisions' in guidance.lines[1]!, false, '没有决策的句子省略字段');
  assert.equal(guidance.lines[0]!.match.reason, '按模型候选与证据核验结果选用这份原片', '不拿 04 原因覆盖配镜选择理由');
  const without = buildReviewGuidance(baseInput());
  assert.equal('cutDecisions' in without, false, '没有 04 cutDecisions 时省略');
  // 配镜不可用时，冻结排片自己的 cutDecisions 仍然可以只读透传，不生成新结论。
  const unavailable = buildReviewGuidance(baseInput({ unavailable: { code: 'match_missing', reason: '没有配镜记录' } }));
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.lines.length, 0);
  console.log('纯模型 8：04 cutDecisions 可选透传 通过');
}

// ---------------------------------------------------------------------------
// 二、隔离数据库集成（临时库 + 假模型 + 本地合成视频；不调用任何真实服务）
// ---------------------------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-review-guidance-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const db = new Database(path.join(root, 'test.db'));
const originalFetch = globalThis.fetch;
try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchOutputArrangementView } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { batchOutputReviewContext, batchReviewMatches } = await import('../lib/live-mixcut/review-context.ts');
  const { applyBatchOutputClipEdit } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { retryFormulaLineMatching } = await import('../lib/live-mixcut/formula/line-matching-retry.ts');
  const { readFormulaLineMatch } = await import('../lib/live-mixcut/formula/line-match-store.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','review-guidance');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const voice = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', voice]);
  const assetIds: string[] = [];
  for (const [index, color] of (['red', 'blue', 'green'] as const).entries()) {
    const file = path.join(root, `material-${index}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    assetIds.push(await registerManagedCopy(db, 'p', { sourcePath: file }));
  }
  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [12, '抖音', 2, 6, 'G1 G2', '床头还能放绘本\n明天再拿下来'],
  ]);
  const batchId = createBatchProduction(db, 'p', '配镜只读指导集成', undefined, { planningMode: 'formula' });
  for (const [index, sourcePath] of ['G1_近景_材质.mp4', 'G2_中景_使用.mp4', 'G3_近景_备选.mp4'].entries()) {
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: assetIds[index]!, sourcePath });
  }
  await seedFormulaMaterialAnalysis({ db }, 'p', batchId);
  const collectionRevision = (db.prepare('SELECT revision FROM live_mixcut_formula_collections WHERE batchId=? AND projectId=?')
    .get(batchId, 'p') as { revision: number }).revision;
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: 'AI脚本-验收.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: collectionRevision,
    scriptMetadata: { origin: 'manuscript', requiresLineMatching: true } });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: collectionRevision, excludedKeys: [] });
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
  production.packaging = { mode: 'none', templateIds: [] };
  const saved = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', batchId).inputRevision, expectedSettingsRevision: 0, scriptsSessionId: imported.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production },
  });

  let matchCalls = 0;
  const makeMatchModel = (label: string) => ({
    id: 'fixture-line-match', name: '测试逐句配镜', model: `fixture-line-match/${label}`,
    async complete(input: { userPrompt: string }) {
      matchCalls += 1;
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number; text: string }> };
        candidates: Array<{ candidateId: string; code: string }>;
      };
      const byCode = new Map(body.candidates.map(item => [item.code, item]));
      return { lines: body.script.lines.map(line => {
        const pick = line.text.includes('拿下来') ? byCode.get('G2')! : byCode.get('G1')!;
        return { lineIndex: line.lineIndex,
          need: { kind: 'display', explicit: false, subject: null, detail: null, action: null, location: null,
            beforeStates: [], afterStates: [] },
          candidates: [{ candidateId: pick.candidateId, score: 9, matchedFactIds: [] },
            { candidateId: byCode.get('G3')!.candidateId, score: 5, matchedFactIds: [] }] };
      }) };
    },
  });
  const judgmentModel = { id: 'fixture', name: '测试判断', model: 'fixture-judgment',
    async complete() { return { similar: [], bestVo: null, related: [] }; } };
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      const body = JSON.parse(String(init!.body)) as { input: string };
      assert.ok(body.input.trim());
      return Response.json({ output: { audio: { data: fs.readFileSync(voice).toString('base64') } } });
    }
    if (init?.body instanceof FormData && init.body.has('prompt')) {
      const text = String(init.body.get('prompt'));
      return Response.json({ words: [{ word: text.replace(/[。！？，]/g, ''), start: 0.1, end: 0.9 }] });
    }
    return Response.json({ text: '', words: [] });
  };
  const executor = createFormulaStageExecutor(async () => judgmentModel);
  const drain = async (workerId: string) => {
    for (let round = 0; round < 16; round += 1) {
      await runPendingOnce({ db, workerId, concurrency: 1, executors: [executor], log: () => {} });
    }
  };

  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'review-guidance-first', settingsId: saved.saved!.id,
    expectedInputRevision: readFormulaSettings(db, 'p', batchId).inputRevision,
    rulesVersion: 'formula-generation/2', matchModel: makeMatchModel('v1') as never,
    editorialRulesVersion: EDITORIAL_RULES_VERSION as never,
  });
  assert.equal(matchCalls, 1, '按稿一次配镜');
  const planId = request.outputs[0]!.planId;
  await drain('review-guidance-first');

  const changesBeforeGet = (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const view = getBatchOutputArrangementView(db, 'p', batchId, planId);
  const changesAfterGet = (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  assert.equal(changesAfterGet, changesBeforeGet, '只读 GET 不写库');
  assert.ok(view.outputVersionId);
  assert.ok(view.guidance, '公式成片 GET 返回可选 guidance');
  const guidance = view.guidance!;
  assert.equal(guidance.status, 'available');
  assert.equal(guidance.unavailableCode, null);
  const stored = readFormulaLineMatch(db, planId)!;
  assert.equal(guidance.revisionKey.outputVersionId, view.outputVersionId);
  assert.equal(guidance.revisionKey.editRevision, view.editRevision);
  assert.equal(guidance.revisionKey.matchRevision, stored.revision);
  assert.equal(guidance.revisionKey.matchFingerprint, stored.inputFingerprint);
  assert.equal(guidance.lines.length, 2);
  assert.equal(guidance.lines[0]!.text, '床头还能放绘本');
  assert.equal(guidance.lines[0]!.candidates[0]!.decision, 'eligible');
  assert.equal(guidance.lines[0]!.candidates[0]!.assetId, assetIds[0]);
  assert.equal(guidance.lines[0]!.candidates[0]!.applyable, true,
    'G 跨模块回归：02 /2 给出的合格候选虽 raw suggested take 是整段可用窗，仍可在同长配音目标上按安全窗裁出等长帧对齐替换段');
  assert.equal(guidance.lines[0]!.candidates[0]!.notApplyableReason, null);
  assert.equal(guidance.lines[1]!.candidates[0]!.assetId, assetIds[1]);
  assert.equal(guidance.lines[1]!.candidates[0]!.applyable, true, '第二句合格候选同样 applyable=true');
  assert.deepEqual(guidance.poolAssetIds, view.poolAssets.map(asset => asset.assetId));
  assert.ok(guidance.lines[0]!.currentClips.length >= 1);
  assert.ok(guidance.revisionKey.timelineStageId);
  const scheduleOwnerRow = db.prepare(`SELECT s.selectionStageId FROM live_mixcut_formula_schedule_output_versions f
    JOIN live_mixcut_formula_schedule_stages s ON s.id=f.scheduleStageId WHERE f.outputVersionId=?`)
    .get(view.outputVersionId!) as { selectionStageId: string } | undefined;
  assert.ok(scheduleOwnerRow);
  assert.equal(guidance.revisionKey.selectionStageId, scheduleOwnerRow.selectionStageId, '排片阶段绑定到具体选片阶段');
  // reviewContext / 审批 hash 完全不变：markers 只是独立投影。
  const arrangement = JSON.parse((db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
    .get(view.outputVersionId) as { arrangementJson: string }).arrangementJson) as Record<string, unknown>;
  const directContext = batchOutputReviewContext(db, view.outputVersionId!, arrangement);
  assert.deepEqual(view.reviewContext, directContext);
  assert.equal(view.reviewContext!.issueSetHash, directContext.issueSetHash);
  assert.equal(view.reviewContext!.issues.some(issue => (issue as { guidance?: unknown }).guidance !== undefined), false);
  // 审批匹配只认原 context；带 markers 的 guidance 不影响 hash。
  const approvedReview = { version: 1, decision: 'approved', decidedAt: '2026-12-17T11:00:00.000Z', ...directContext };
  assert.equal(batchReviewMatches(approvedReview, directContext, true), true);
  assert.equal(batchReviewMatches({ ...approvedReview, issueSetHash: 'sha256:' + '0'.repeat(64) }, directContext, true), false);

  // 编辑（人工等长移动取段）后 revisionKey.editRevision 推进、currentClips 反映新时间。
  const firstClip = view.clips.find(clip => clip.segmentId === view.clips[0]!.segmentId) ?? view.clips[0]!;
  const clipLength = firstClip.sourceEndUs - firstClip.sourceStartUs;
  const edited = applyBatchOutputClipEdit(db, 'p', batchId, planId, {
    type: 'trim', clipId: firstClip.clipId, sourceStartUs: firstClip.sourceStartUs + 40_000,
    sourceEndUs: firstClip.sourceEndUs + 40_000, expectedEditRevision: view.editRevision, expectedOutputVersionId: view.outputVersionId!,
  });
  assert.equal(edited.visualChanged, true);
  assert.equal(edited.editRevision, view.editRevision + 1);
  const afterEdit = getBatchOutputArrangementView(db, 'p', batchId, planId);
  assert.equal(afterEdit.guidance!.status, 'available');
  assert.equal(afterEdit.guidance!.revisionKey.editRevision, edited.editRevision, '编辑后 revisionKey.editRevision 更新');
  assert.equal(afterEdit.guidance!.revisionKey.outputVersionId, edited.outputVersionId);
  assert.equal(afterEdit.guidance!.revisionKey.matchRevision, stored.revision);
  const editedLine = afterEdit.guidance!.lines.find(line => line.currentClips.some(clip => clip.clipId === firstClip.clipId))!;
  assert.ok(editedLine.currentClips.find(clip => clip.clipId === firstClip.clipId)!.sourceStartUs === firstClip.sourceStartUs + 40_000);
  assert.ok(editedLine.modifications.some(item => item.kind === 'trimmed' || item.kind === 'split'), '人工编辑进入前后事实');
  assert.ok(clipLength > 0);

  // 按条重试配镜：新记录 revision+1 写入后、新选片尚未完成前，旧成片版本仍指向旧选片阶段 → unavailable。
  const retried = await retryFormulaLineMatching(db, 'p', batchId, planId, {
    requestKey: 'review-guidance-retry', expectedRevision: stored.revision, model: makeMatchModel('v2') as never,
  });
  assert.equal(retried.revision, stored.revision + 1);
  const staleView = getBatchOutputArrangementView(db, 'p', batchId, planId);
  assert.equal(staleView.guidance!.status, 'unavailable', '历史版本不能拿最新 retry 文档冒充依据');
  assert.equal(staleView.guidance!.unavailableCode, 'match_version_mismatch');
  assert.deepEqual(staleView.guidance!.lines, []);
  assert.deepEqual(staleView.guidance!.poolAssetIds, staleView.poolAssets.map(asset => asset.assetId), '不可用时仍保留全部素材');
  assert.equal(staleView.guidance!.revisionKey.matchRevision, null, '未绑定不暴露新 retry 的 revision');
  assert.equal(staleView.guidance!.revisionKey.matchFingerprint, null);
  const { applyFormulaManualClipEdit } = await import('../lib/live-mixcut/formula/manual-clip-edit.ts');
  const oldCandidate = editedLine.candidates[0]!;
  const oldEdit = {
    type: 'replace' as const, clipId: firstClip.clipId, assetId: oldCandidate.assetId,
    requestKey: 'review-guidance:stale', expectedEditRevision: afterEdit.editRevision,
    expectedOutputVersionId: afterEdit.outputVersionId!,
    media: { contentFingerprint: oldCandidate.contentFingerprint, inUs: oldCandidate.takeInUs!, outUs: oldCandidate.takeOutUs!,
      fromPool: true, sound: 'mute' as const, segments: [], protected: null, confirmed: true,
      recommendation: { lineIndex: editedLine.lineIndex, candidateId: oldCandidate.candidateId!,
        matchRevision: stored.revision, matchFingerprint: stored.inputFingerprint } },
  };
  await assert.rejects(applyFormulaManualClipEdit(db, 'p', batchId, planId, oldEdit), /配镜推荐已变化/);
  assert.equal(getBatchOutputArrangementView(db, 'p', batchId, planId).editRevision, afterEdit.editRevision);
  assert.ok(staleView.guidance!.markers.some(marker => marker.kind === 'self_check') || staleView.shotGaps.length === 0);
  // 重试任务完成后当前版本升级，新版本 guidance 重新可用并绑定新 revision。
  await drain('review-guidance-retry');
  const refreshed = getBatchOutputArrangementView(db, 'p', batchId, planId);
  assert.notEqual(refreshed.outputVersionId, staleView.outputVersionId, '重试产出新成片版本');
  assert.equal(refreshed.guidance!.status, 'available');
  assert.equal(refreshed.guidance!.revisionKey.matchRevision, retried.revision);
  assert.equal(refreshed.guidance!.revisionKey.outputVersionId, refreshed.outputVersionId);
  const freshStored = readFormulaLineMatch(db, planId)!;
  assert.equal(refreshed.guidance!.revisionKey.matchFingerprint, freshStored.inputFingerprint);
  // E：素材资料读取异常时不能 fail open 把未知的停用/可用状态当可用推荐；整份 guidance 降级不可用。
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE live_mixcut_formula_asset_bindings RENAME TO live_mixcut_formula_asset_bindings_e_fixture');
    const degraded = getBatchOutputArrangementView(db, 'p', batchId, planId);
    assert.equal(degraded.guidance?.status, 'unavailable', '素材资料读不到时 guidance 必须 unavailable，不得把未知素材当可用');
    assert.equal(degraded.guidance?.unavailableCode, 'read_failed');
    assert.deepEqual(degraded.guidance?.lines, []);
    assert.deepEqual(degraded.guidance?.poolAssetIds, degraded.poolAssets.map(asset => asset.assetId), '不可用时素材池仍可浏览');
  } finally {
    db.exec('ROLLBACK');
  }
  const restored = getBatchOutputArrangementView(db, 'p', batchId, planId);
  assert.equal(restored.guidance?.status, 'available', '素材资料恢复后 guidance 重新可用');
  const swapLine = restored.guidance!.lines[0]!;
  const swap = swapLine.candidates.find(item => item.assetId === assetIds[2])!;
  assert.equal(swap.applyable, true);
  const saveSwap = { ...oldEdit, clipId: swapLine.target.clipId!, assetId: swap.assetId, requestKey: 'review-guidance:fresh',
    expectedEditRevision: restored.editRevision, expectedOutputVersionId: restored.outputVersionId!,
    media: { ...oldEdit.media, inUs: swap.takeInUs!, outUs: swap.takeOutUs!, contentFingerprint: swap.contentFingerprint,
      recommendation: { lineIndex: 0, candidateId: swap.candidateId!, matchRevision: freshStored.revision,
        matchFingerprint: freshStored.inputFingerprint } } };
  await applyFormulaManualClipEdit(db, 'p', batchId, planId, saveSwap);
  const replaced = getBatchOutputArrangementView(db, 'p', batchId, planId);
  assert.equal(replaced.clips[0]!.assetId, assetIds[2]);
  assert.deepEqual(replaced.clips.slice(1), restored.clips.slice(1));
  assert.deepEqual(replaced.audioPlan, restored.audioPlan);
  console.log('隔离数据库集成：GET guidance/只读/编辑推进 revisionKey/retry 历史版本 unavailable 全部通过');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('review-guidance：纯模型与隔离数据库集成全部通过');
