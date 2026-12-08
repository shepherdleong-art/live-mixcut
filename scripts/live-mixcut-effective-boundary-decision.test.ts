import assert from 'node:assert/strict';
import { decideLunaMaterialBoundary, MERGED_OPENING_REVIEW_REASON } from '../lib/live-mixcut/formula/effective-boundary-decision.ts';
import { formulaLunaVoice } from '../lib/live-mixcut/formula/luna-boundary-orchestration.ts';
import { MERGED_OPENING_POLICY, mergedCountdownConflictsWithVisualStart, readAutomaticVideoBoundaryFacts } from '../lib/media-core/effective-boundary-policy.ts';
import { videoEffectiveUsableRanges } from '../lib/media-core/adapters/video-analysis.ts';
import { CURRENT_LUNA_FINAL_METHOD } from '../lib/media-core/luna-boundary/final-method.ts';

const US = 1_000_000;

const evidence = {
  videoStream: {
    startUs: 0,
    endUs: 8 * US,
    durationUs: 8 * US,
    frameRate: 25,
    variableFrameRate: false,
  },
  cacheIdentity: {
    method: CURRENT_LUNA_FINAL_METHOD,
    projectTaskScope: 'project:p/batch:b',
    contentFingerprint: 'content',
    provider: { id: 'luna', model: 'gpt-5-6-luna-standard', executionScope: 'hosted' },
    methods: {
      coarse: 'luna-coarse/1',
      startReview: 'luna-edge-review/1',
      endReview: 'luna-edge-review/1',
      prompt: 'luna-boundary-prompt/1',
      sampling: 'boundary-sampling/1',
      motion: 'boundary-motion/1',
      parser: 'boundary-parser/1',
      asr: 'formula-source-speech/1',
    },
  },
  coarseLocation: {
    status: 'not_required',
    method: null,
    rangeUs: null,
    reference: null,
    message: null,
  },
  startReview: {
    status: 'not_required',
    method: null,
    windowUs: null,
    endpointUs: null,
    reference: null,
    message: null,
  },
  endReview: {
    status: 'not_required',
    method: null,
    windowUs: null,
    endpointUs: null,
    reference: null,
    message: null,
  },
} as const;

const decision = decideLunaMaterialBoundary({
  ...evidence,
  manualRange: { startUs: 2_510_000, endUs: 6_310_000 },
  manualRangeRevision: 4,
  voice: { status: 'unknown', source: 'vision_observation' },
  plannedLine: null,
  speech: null,
});

assert.equal(decision.kind, 'manual');
assert.equal(decision.status, 'complete');
assert.deepEqual(decision.finalRangeUs, { startUs: 2_510_000, endUs: 6_310_000 });
assert.deepEqual(decision.renderRangeUs, { startUs: 2_520_000, endUs: 6_280_000 });
assert.equal(decision.facts, null, '人工范围不写入自动事实');

const visualEvidence = (startUs: number, endUs: number, durationUs = 8 * US) => ({
  ...evidence,
  videoStream: { startUs: 0, endUs: durationUs, durationUs, frameRate: 25, variableFrameRate: false },
  coarseLocation: {
    status: 'complete' as const,
    method: 'luna-coarse/1',
    rangeUs: { startUs, endUs },
    reference: { kind: 'coarse_location' as const, method: 'luna-coarse/1', cacheKey: `coarse-${startUs}-${endUs}` },
    message: null,
  },
  startReview: {
    status: 'complete' as const,
    method: 'luna-edge-review/1',
    windowUs: { startUs: 0, endUs: Math.min(durationUs, Math.max(3 * US, startUs + 1_500_000)) },
    endpointUs: startUs,
    reference: { kind: 'start_review' as const, method: 'luna-edge-review/1', cacheKey: `start-${startUs}` },
    message: null,
  },
  endReview: {
    status: 'complete' as const,
    method: 'luna-edge-review/1',
    windowUs: { startUs: Math.max(0, Math.min(endUs - 1_500_000, durationUs - 3 * US)), endUs: durationUs },
    endpointUs: endUs,
    reference: { kind: 'end_review' as const, method: 'luna-edge-review/1', cacheKey: `end-${endUs}` },
    message: null,
  },
});

const visualT01 = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.equal(visualT01.status, 'complete');
assert.equal(visualT01.route, 'non_speech_visual_inset');
assert.deepEqual(visualT01.reviewedRangeUs, { startUs: 0, endUs: 7_800_000 });
assert.deepEqual(visualT01.finalRangeUs, { startUs: 1_000_000, endUs: 6_800_000 });
assert.deepEqual(visualT01.renderRangeUs, { startUs: 1_000_000, endUs: 6_800_000 });
assert.deepEqual(visualT01.facts?.finalRangeUs, { startUs: 1_000_000, endUs: 6_800_000 });
assert.equal(visualT01.facts?.audio.status, 'no_audio_stream');
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: visualT01.facts }).issues, []);
assert.deepEqual(videoEffectiveUsableRanges({
  automaticFacts: visualT01.facts!,
  status: 'automatic',
  startUs: 1_000_000,
  endUs: 6_800_000,
  evidence: {
    startReason: '', endReason: '', startEvidence: [], endEvidence: [],
    usedAudioEvidence: false, reviewed: true,
  },
  raw: null,
  corrections: [],
}),
  [{ startUs: 1_000_000, endUs: 6_800_000, qualityScore: 1 }]);

const visualT01Again = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.deepEqual(visualT01Again.finalRangeUs, visualT01.finalRangeUs, '重复计算始终从未内缩复核值开始');

const visualT02 = decideLunaMaterialBoundary({
  ...visualEvidence(2_400_000, 8_000_000),
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.equal(visualT02.status, 'complete');
assert.deepEqual(visualT02.finalRangeUs, { startUs: 2_400_000, endUs: 7_000_000 },
  '模型给出明确正式起幅时，入点不再叠加固定 1 秒；出点仍内缩');
assert.equal(visualT02.facts?.edges.start.offsetUs, 0);
assert.equal(visualT02.facts?.edges.end.offsetUs, -1_000_000);

// 入点内缩只在复核落到 0 秒边沿时发生；一旦模型给出正时间点，偏移必须是 0，
// 否则会在已准确定位的正式起幅上再切掉一秒（run 12 的 S04 就是这样丢了 0.97s）。
for (const endpointUs of [200_000, 800_000, 1_000_000, 2_400_000]) {
  const positiveHead = decideLunaMaterialBoundary({
    ...visualEvidence(endpointUs, 7_800_000),
    voice: { status: 'no', source: 'vision_observation' },
    plannedLine: null,
    speech: { status: 'no_audio_stream' },
  });
  assert.equal(positiveHead.facts?.edges.start.offsetUs, 0, `入点 ${endpointUs}µs 不应再叠加 1 秒`);
  assert.equal(positiveHead.finalRangeUs?.startUs, endpointUs, `入点应直接采用 ${endpointUs}µs`);
  assert.equal(positiveHead.facts?.edges.end.offsetUs, -1_000_000, '出点始终内缩 1 秒');
  assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: positiveHead.facts }).issues, []);
}

const s02Shaped = decideLunaMaterialBoundary({
  ...visualEvidence(800_000, 7_500_000, 8_720_000),
  coarseLocation: {
    ...visualEvidence(0, 8_620_000, 8_720_000).coarseLocation,
    rangeUs: { startUs: 0, endUs: 8_620_000 },
  },
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.equal(s02Shaped.status, 'complete');
assert.deepEqual(s02Shaped.finalRangeUs, { startUs: 800_000, endUs: 6_500_000 },
  '0.8s 的入点细化直接作为正式起幅，不再叠加固定 1 秒；出点仍内缩');
assert.equal(s02Shaped.facts?.startReview.endpointUs, 800_000,
  'the raw head-review endpoint remains preserved for audit');
assert.equal(s02Shaped.facts?.edges.start.basisUs, 800_000);
assert.equal(s02Shaped.facts?.edges.start.offsetUs, 0);

const clearSetupTrim = decideLunaMaterialBoundary({
  ...visualEvidence(1_200_000, 7_500_000, 8_720_000),
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.equal(clearSetupTrim.status, 'complete');
assert.equal(clearSetupTrim.facts?.edges.start.basisUs, 1_200_000);
assert.deepEqual(clearSetupTrim.finalRangeUs, { startUs: 1_200_000, endUs: 6_500_000 },
  '明确 1.2s 的入点复核直接作为正式起幅，不再叠加固定 1 秒');

const directShortHeadTrim = decideLunaMaterialBoundary({
  ...visualEvidence(900_000, 7_500_000, 8_720_000),
  voice: { status: 'no', source: 'vision_observation' },
  plannedLine: null,
  speech: { status: 'no_audio_stream' },
});
assert.deepEqual(directShortHeadTrim.finalRangeUs, { startUs: 900_000, endUs: 6_500_000 },
  '不足 1 秒的入点细化也直接采用，不折叠回 0 秒再统一内缩');

const inconsistentBoundedHead = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_500_000, 8_720_000),
  startReview: {
    ...visualEvidence(0, 7_500_000, 8_720_000).startReview,
    endpointUs: 900_000,
    resolution: 'bounded_uncertainty',
    uncertaintyUs: { startUs: 600_000, endUs: 1_000_000 },
  },
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(inconsistentBoundedHead.status, 'needs_evidence');
assert.equal(inconsistentBoundedHead.finalRangeUs, null);
assert.match(inconsistentBoundedHead.pendingReasons.join('\n'), /保守复核端点与不确定区间不一致/);

const asrReference = {
  kind: 'asr' as const,
  method: 'formula-source-speech/1',
  cacheKey: 'frozen-asr',
};
const speechEvidence = (text: string, words: Array<{ text: string; startUs: number; endUs: number }>, durationUs: number) => ({
  ...visualEvidence(0, durationUs - 1_000_000, durationUs),
  voice: { status: 'yes' as const, source: 'legacy_code' as const },
  speech: {
    status: 'transcribed' as const,
    text,
    words,
    reference: asrReference,
  },
});

const s05 = decideLunaMaterialBoundary({
  ...speechEvidence('三二一开始。这沙发啊，看着像一万块的，其实你猜多少钱？好，OK。', [
    { text: '三二一开始', startUs: 0, endUs: 2_150_000 },
    { text: '这', startUs: 2_710_000, endUs: 3_070_000 },
    { text: '沙', startUs: 3_070_000, endUs: 3_270_000 },
    { text: '发', startUs: 3_270_000, endUs: 3_390_000 },
    { text: '啊', startUs: 3_390_000, endUs: 3_550_000 },
    { text: '看', startUs: 3_590_000, endUs: 3_750_000 },
    { text: '着', startUs: 3_750_000, endUs: 3_830_000 },
    { text: '像', startUs: 3_830_000, endUs: 4_030_000 },
    { text: '一', startUs: 4_030_000, endUs: 4_230_000 },
    { text: '万', startUs: 4_230_000, endUs: 4_390_000 },
    { text: '块', startUs: 4_390_000, endUs: 4_550_000 },
    { text: '的', startUs: 4_550_000, endUs: 4_830_000 },
    { text: '其', startUs: 4_910_000, endUs: 5_110_000 },
    { text: '实', startUs: 5_110_000, endUs: 5_230_000 },
    { text: '你', startUs: 5_230_000, endUs: 5_430_000 },
    { text: '猜', startUs: 5_430_000, endUs: 5_630_000 },
    { text: '多', startUs: 5_630_000, endUs: 5_790_000 },
    { text: '少', startUs: 5_790_000, endUs: 5_910_000 },
    { text: '钱', startUs: 5_910_000, endUs: 6_110_000 },
    { text: '好', startUs: 6_630_000, endUs: 6_730_000 },
    { text: 'OK', startUs: 6_730_000, endUs: 6_830_000 },
  ], 7_680_000),
  plannedLine: '这沙发看着像一万块的，其实你猜多少钱？',
});
assert.equal(s05.status, 'complete');
assert.equal(s05.route, 'speech_asr');
assert.deepEqual(s05.finalRangeUs, { startUs: 2_210_000, endUs: 6_310_000 },
  '口播入点保留 0.5 秒开场气口，出点仍留 0.2 秒');
assert.deepEqual(s05.renderRangeUs, { startUs: 2_240_000, endUs: 6_280_000 });
assert.equal(s05.facts?.asr.cleaned?.text, '这沙发啊看着像一万块的其实你猜多少钱');
assert.equal(s05.facts?.edges.start.source, 'asr_cleaned');
assert.equal(s05.facts?.edges.end.source, 'asr_cleaned');
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: s05.facts }).issues, []);
assert.deepEqual(videoEffectiveUsableRanges({
  automaticFacts: s05.facts!,
  status: 'automatic',
  startUs: 2_240_000,
  endUs: 6_280_000,
  evidence: {
    startReason: '', endReason: '', startEvidence: [], endEvidence: [],
    usedAudioEvidence: true, reviewed: false,
  },
  raw: null,
  corrections: [],
}),
  [{ startUs: 2_240_000, endUs: 6_280_000, qualityScore: 1 }],
  '取段用 renderRangeUs，不改变 finalRangeUs 的冻结实验值');

const s06 = decideLunaMaterialBoundary({
  ...speechEvidence('三二一开始。买沙发踩过坑的先别划走。OK.', [
    { text: '三二一开始', startUs: 0, endUs: 1_960_000 },
    { text: '买', startUs: 2_280_000, endUs: 2_560_000 },
    { text: '沙', startUs: 2_560_000, endUs: 2_840_000 },
    { text: '发', startUs: 2_840_000, endUs: 3_000_000 },
    { text: '踩', startUs: 3_120_000, endUs: 3_280_000 },
    { text: '过', startUs: 3_280_000, endUs: 3_520_000 },
    { text: '坑', startUs: 3_520_000, endUs: 3_720_000 },
    { text: '的', startUs: 3_720_000, endUs: 3_960_000 },
    { text: '先', startUs: 4_040_000, endUs: 4_240_000 },
    { text: '别', startUs: 4_240_000, endUs: 4_440_000 },
    { text: '划', startUs: 4_480_000, endUs: 4_640_000 },
    { text: '走', startUs: 4_640_000, endUs: 4_920_000 },
    { text: 'OK', startUs: 6_170_000, endUs: 6_370_000 },
  ], 6_720_000),
  plannedLine: '买皮沙发踩过坑的，先别划走。',
});
assert.deepEqual(s06.finalRangeUs, { startUs: 1_960_000, endUs: 5_120_000 },
  '计划台词与 ASR 不一致时仍用实际原声；入点被“三二一开始”清洗终点夹住，不越过口令');
assert.equal(s06.facts?.asr.cleaned?.text, '买沙发踩过坑的先别划走');

const s07 = decideLunaMaterialBoundary({
  ...speechEvidence('正在选客厅沙发的，这条看完能省3000。', [
    { text: '正', startUs: 1_840_000, endUs: 2_040_000 },
    { text: '在', startUs: 2_040_000, endUs: 2_240_000 },
    { text: '选', startUs: 2_240_000, endUs: 2_440_000 },
    { text: '客', startUs: 2_480_000, endUs: 2_640_000 },
    { text: '厅', startUs: 2_640_000, endUs: 2_800_000 },
    { text: '沙', startUs: 2_840_000, endUs: 3_040_000 },
    { text: '发', startUs: 3_040_000, endUs: 3_120_000 },
    { text: '的', startUs: 3_120_000, endUs: 3_400_000 },
    { text: '这', startUs: 3_480_000, endUs: 3_680_000 },
    { text: '条', startUs: 3_680_000, endUs: 3_880_000 },
    { text: '看', startUs: 3_880_000, endUs: 4_040_000 },
    { text: '完', startUs: 4_040_000, endUs: 4_240_000 },
    { text: '能', startUs: 4_240_000, endUs: 4_480_000 },
    { text: '省', startUs: 4_480_000, endUs: 4_680_000 },
    { text: '3000', startUs: 4_720_000, endUs: 5_200_000 },
  ], 6_720_000),
  plannedLine: '正在选客厅沙发的，这条看完能省三千。',
});
assert.deepEqual(s07.finalRangeUs, { startUs: 1_340_000, endUs: 5_400_000 },
  '没有 321/OK 的口播仍按 ASR 取段：入点前 0.5 秒气口、出点后 0.2 秒');
assert.deepEqual(s07.renderRangeUs, { startUs: 1_360_000, endUs: 5_400_000 },
  '渲染范围向内对齐到完整 25 fps 帧');
assert.equal(s07.facts?.asr.cleaned?.text, '正在选客厅沙发的这条看完能省3000');

assert.equal(formulaLunaVoice('yes', 'audio').source, 'audio',
  'ASR-only voice evidence must not be relabelled as vision observation');
assert.equal(formulaLunaVoice('no', 'vision_audio').source, 'vision_audio',
  'combined visual and audio evidence must remain distinguishable');
const audioSourceSpeech = decideLunaMaterialBoundary({
  ...speechEvidence('正在选客厅沙发的，这条看完能省3000。', [
    { text: '正在选客厅沙发的这条看完能省3000', startUs: 1_840_000, endUs: 5_200_000 },
  ], 6_720_000),
  voice: formulaLunaVoice('yes', 'audio'),
});
assert.equal(audioSourceSpeech.facts?.bindingInputs.speechTypeSource, 'audio');
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: audioSourceSpeech.facts }).issues, [],
  'new source values persist and read back without being downgraded');

const speechVisualConflict = decideLunaMaterialBoundary({
  ...speechEvidence('正在选客厅沙发的，这条看完能省3000。', [
    { text: '正在选客厅沙发的这条看完能省3000', startUs: 1_840_000, endUs: 5_200_000 },
  ], 6_720_000),
  coarseLocation: {
    ...visualEvidence(0, 5_000_000, 6_720_000).coarseLocation,
    rangeUs: { startUs: 3_000_000, endUs: 4_000_000 },
  },
  plannedLine: '正在选客厅沙发的，这条看完能省三千。',
});
assert.deepEqual(speechVisualConflict.finalRangeUs, { startUs: 1_340_000, endUs: 5_400_000 },
  '视觉冲突只提示，不截断正式 ASR 台词');
assert.match(speechVisualConflict.warnings.join('\n'), /视觉范围冲突/);

const commandSpeech = (
  text: string,
  words: Array<{ text: string; startUs: number; endUs: number }>,
  plannedLine: string | null = null,
) => ({
  ...visualEvidence(0, 9_000_000, 10 * US),
  voice: { status: 'no' as const, source: 'vision_observation' as const },
  plannedLine,
  speech: {
    status: 'transcribed' as const,
    text,
    words,
    reference: asrReference,
  },
});

const bothCommands = decideLunaMaterialBoundary(commandSpeech(
  '321 action. 产品展示. OK cut.',
  [
    { text: '321action', startUs: 200_000, endUs: 800_000 },
    { text: '产品展示', startUs: 3_000_000, endUs: 7_000_000 },
    { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
  ],
));
assert.equal(bothCommands.status, 'complete');
assert.equal(bothCommands.route, 'non_speech_commands');
assert.deepEqual(bothCommands.finalRangeUs, { startUs: 800_000, endUs: 8_400_000 });
assert.deepEqual([
  bothCommands.facts?.edges.start.offsetUs,
  bothCommands.facts?.edges.end.offsetUs,
], [0, 0]);

const fused = { text: '321ZOU', startUs: 130_000, endUs: 1_850_000 };
const stop = { text: '卡', startUs: 7_060_000, endUs: 7_420_000 };
assert.equal(mergedCountdownConflictsWithVisualStart(fused, [fused, stop], 0), true);
assert.equal(mergedCountdownConflictsWithVisualStart(fused, [fused, stop], 1_450_000), false);
assert.equal(mergedCountdownConflictsWithVisualStart(fused, [
  { text: '321', startUs: 130_000, endUs: 1_450_000 }, { text: '走', startUs: 1_450_000, endUs: 1_850_000 }, stop,
], 0), false);
const heldOpening = decideLunaMaterialBoundary({ ...commandSpeech('321ZOU. 卡。', [fused, stop]),
  cacheIdentity: { ...evidence.cacheIdentity, methods: { ...evidence.cacheIdentity.methods, opening: MERGED_OPENING_POLICY } } });
assert.equal(heldOpening.status, 'needs_manual');
assert.equal(heldOpening.facts?.commands.start?.endUs, 1_850_000);
assert.equal(heldOpening.facts?.edges.start.status, 'pending');
assert.equal(heldOpening.renderRangeUs, null);
assert.deepEqual(heldOpening.pendingReasons, [MERGED_OPENING_REVIEW_REASON]);
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: heldOpening.facts }).issues, []);

const startOnly = decideLunaMaterialBoundary({
  ...commandSpeech('action. 产品展示.', [
    { text: 'action', startUs: 200_000, endUs: 800_000 },
    { text: '产品展示', startUs: 3_000_000, endUs: 8_000_000 },
  ]),
  endReview: {
    ...visualEvidence(0, 8_000_000, 10 * US).endReview,
    endpointUs: 8_000_000,
  },
});
assert.equal(startOnly.route, 'non_speech_mixed_commands');
assert.deepEqual(startOnly.finalRangeUs, { startUs: 800_000, endUs: 7_000_000 },
  '只有开拍口令时，出点仍按 Luna 复核减一秒');
assert.deepEqual([startOnly.facts?.edges.start.offsetUs, startOnly.facts?.edges.end.offsetUs], [0, -1_000_000]);

const endOnly = decideLunaMaterialBoundary(commandSpeech(
  '产品展示. OK cut.',
  [
    { text: '产品展示', startUs: 1_000_000, endUs: 8_000_000 },
    { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
  ],
));
assert.equal(endOnly.route, 'non_speech_mixed_commands');
assert.deepEqual(endOnly.finalRangeUs, { startUs: 1_000_000, endUs: 8_400_000 },
  '只有停拍口令时，入点仍按 Luna 复核加一秒');
assert.deepEqual([endOnly.facts?.edges.start.offsetUs, endOnly.facts?.edges.end.offsetUs], [1_000_000, 0]);

for (const status of ['pending', 'failed', 'uncertain'] as const) {
  const endOnlyWithoutUsableHead = decideLunaMaterialBoundary({
    ...commandSpeech('产品展示. OK cut.', [
      { text: '产品展示', startUs: 1_000_000, endUs: 8_000_000 },
      { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
    ]),
    startReview: {
      status,
      method: status === 'pending' ? null : 'luna-edge-review/1',
      windowUs: status === 'failed' || status === 'uncertain'
        ? { startUs: 0, endUs: 3_000_000 } : null,
      endpointUs: null,
      reference: status === 'failed' || status === 'uncertain'
        ? { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: `missing-head-${status}` }
        : null,
      message: `fixture ${status} head review`,
    },
  });
  assert.equal(endOnlyWithoutUsableHead.status, 'needs_evidence');
  assert.equal(endOnlyWithoutUsableHead.route, 'non_speech_mixed_commands');
  assert.equal(endOnlyWithoutUsableHead.finalRangeUs, null);
  assert.equal(endOnlyWithoutUsableHead.renderRangeUs, null);
  assert.match(endOnlyWithoutUsableHead.pendingReasons.join('\n'), /入点复核/,
    `an end-only command with a ${status} head review must return a precise pending head edge`);
  assert.equal(endOnlyWithoutUsableHead.facts?.edges.start.status, 'pending');
  assert.equal(endOnlyWithoutUsableHead.facts?.edges.start.basisUs, null);
  assert.equal(endOnlyWithoutUsableHead.facts?.edges.start.finalUs, null);
}

const endOnlyWithRedundantHead = decideLunaMaterialBoundary({
  ...commandSpeech('产品展示. OK cut.', [
    { text: '产品展示', startUs: 1_000_000, endUs: 8_000_000 },
    { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
  ]),
  startReview: {
    ...visualEvidence(800_000, 9_000_000, 10 * US).startReview,
    endpointUs: 800_000,
  },
});
assert.deepEqual(endOnlyWithRedundantHead.finalRangeUs, { startUs: 800_000, endUs: 8_400_000 },
  '只有出点受口令控制时，入点同样直接采用复核给出的正式起幅');
assert.equal(endOnlyWithRedundantHead.facts?.edges.start.basisUs, 800_000);
assert.equal(endOnlyWithRedundantHead.facts?.edges.start.offsetUs, 0);

const ordinaryWords = decideLunaMaterialBoundary(commandSpeech(
  '好舒服。OK。准备开始。',
  [
    { text: '好舒服', startUs: 200_000, endUs: 800_000 },
    { text: 'OK', startUs: 3_000_000, endUs: 3_200_000 },
    { text: '准备开始', startUs: 7_000_000, endUs: 7_400_000 },
  ],
));
assert.equal(ordinaryWords.route, 'non_speech_mixed_commands', '孤立成句的 OK 现在作为停拍口令');
assert.equal(ordinaryWords.facts?.commands.end?.text, 'OK');
assert.deepEqual(ordinaryWords.finalRangeUs, { startUs: 1_000_000, endUs: 3_000_000 });

const ordinaryNonCommands = decideLunaMaterialBoundary(commandSpeech(
  '好舒服。可以。准备开始。',
  [
    { text: '好舒服', startUs: 200_000, endUs: 800_000 },
    { text: '可以', startUs: 3_000_000, endUs: 3_200_000 },
    { text: '准备开始', startUs: 7_000_000, endUs: 7_400_000 },
  ],
));
assert.equal(ordinaryNonCommands.route, 'non_speech_visual_inset', '普通「好」「可以」不能单独成为口令');
assert.deepEqual(ordinaryNonCommands.finalRangeUs, { startUs: 1_000_000, endUs: 8_000_000 });

const plannedCommand = decideLunaMaterialBoundary(commandSpeech(
  '产品名就叫OK cut。',
  [{ text: '产品名就叫OKcut', startUs: 3_000_000, endUs: 5_000_000 }],
  '产品名就叫OK cut',
));
assert.equal(plannedCommand.route, 'non_speech_visual_inset', '计划台词中的口令字样不控制非口播边界');

const conflictingCommand = decideLunaMaterialBoundary({
  ...commandSpeech('321 action. 中段.', [
    { text: '321action', startUs: 200_000, endUs: 1_800_000 },
    { text: '中段', startUs: 4_000_000, endUs: 7_000_000 },
  ]),
  startReview: {
    ...visualEvidence(0, 9_000_000, 10 * US).startReview,
    endpointUs: 6_000_000,
    windowUs: { startUs: 4_500_000, endUs: 7_500_000 },
  },
});
assert.equal(conflictingCommand.facts?.edges.start.source, 'filming_command');
assert.equal(conflictingCommand.finalRangeUs?.startUs, 1_800_000, '口令与视觉冲突时口令端不静默扩张');
assert.match(conflictingCommand.warnings.join('\n'), /冲突/);

const invalidMixed = decideLunaMaterialBoundary({
  ...commandSpeech('321 action.', [
    { text: '321action', startUs: 8_000_000, endUs: 8_500_000 },
  ]),
  endReview: {
    ...visualEvidence(0, 9_000_000, 10 * US).endReview,
    endpointUs: 8_000_000,
    windowUs: { startUs: 6_500_000, endUs: 10_000_000 },
  },
});
assert.equal(invalidMixed.status, 'needs_manual');
assert.equal(invalidMixed.finalRangeUs, null);
assert.deepEqual(invalidMixed.renderRangeUs, null);

const unknownVoice = decideLunaMaterialBoundary({
  ...evidence,
  voice: { status: 'unknown', source: 'vision_observation' },
  speech: { status: 'transcribed', text: '有文字也不等于口播', words: [
    { text: '有文字也不等于口播', startUs: 1_000_000, endUs: 3_000_000 },
  ], reference: asrReference },
});
assert.equal(unknownVoice.status, 'needs_evidence');
assert.equal(unknownVoice.route, 'unknown');
assert.equal(unknownVoice.finalRangeUs, null, 'ASR 有文字也不能把未知口径当成口播或非口播');
assert.match(unknownVoice.pendingReasons.join('\n'), /口播身份/);
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: unknownVoice.facts }).issues, []);

const unconfirmed = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'unconfigured', message: '未配置 ASR' },
});
assert.equal(unconfirmed.status, 'complete', '非口播视觉结果可在声音未确认时使用');
assert.equal(unconfirmed.facts?.audio.status, 'unconfigured');
assert.equal(unconfirmed.facts?.audio.checked, false);
assert.match(unconfirmed.warnings.join('\n'), /声音未确认/);

const failedAudio = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'failed', message: 'ASR 超时' },
});
assert.equal(failedAudio.status, 'complete');
assert.equal(failedAudio.facts?.audio.status, 'failed');
assert.match(failedAudio.warnings.join('\n'), /ASR 失败/);
assert.equal(failedAudio.facts?.failure, null, '非口播视觉完成后，ASR 失败作为声音状态保留而不是整份事实失败');

const invalidAudio = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'invalid_timestamps' },
});
assert.equal(invalidAudio.status, 'complete');
assert.equal(invalidAudio.facts?.audio.status, 'invalid_timestamps');
assert.match(invalidAudio.warnings.join('\n'), /时间戳非法/);

const corruptTranscribedAudio = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  speech: {
    status: 'transcribed',
    text: '产品展示',
    words: [{ text: '产品展示', startUs: 4_000_000, endUs: 3_000_000 }],
    reference: asrReference,
  },
});
assert.equal(corruptTranscribedAudio.status, 'complete');
assert.equal(corruptTranscribedAudio.facts?.audio.status, 'invalid_timestamps',
  '从缓存读出的非法词级时间在非口播分流中仍标为声音未确认');
assert.match(corruptTranscribedAudio.warnings.join('\n'), /时间戳非法/);

const mismatchedTranscript = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000),
  voice: { status: 'no', source: 'vision_observation' },
  speech: {
    status: 'transcribed',
    text: '普通聊天',
    words: [{ text: 'OK cut', startUs: 6_400_000, endUs: 6_800_000 }],
    reference: asrReference,
  },
});
assert.equal(mismatchedTranscript.route, 'non_speech_visual_inset',
  '转写原文与词级时间对不上时不能只凭词表命中拍摄口令');
assert.equal(mismatchedTranscript.facts?.audio.status, 'invalid_timestamps');

const voiceFailure = decideLunaMaterialBoundary({
  ...evidence,
  voice: { status: 'yes', source: 'manual' },
  speech: { status: 'failed', message: 'ASR 超时' },
});
assert.equal(voiceFailure.status, 'needs_evidence');
assert.equal(voiceFailure.facts?.failure?.stage, 'asr');
assert.equal(voiceFailure.finalRangeUs, null);
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: voiceFailure.facts }).issues, []);

const voiceUnconfigured = decideLunaMaterialBoundary({
  ...evidence,
  voice: { status: 'yes', source: 'manual' },
  speech: { status: 'unconfigured' },
});
assert.equal(voiceUnconfigured.status, 'needs_evidence');
assert.equal(voiceUnconfigured.facts?.asr.status, 'unconfigured');
assert.equal(voiceUnconfigured.finalRangeUs, null);

const allClapper = decideLunaMaterialBoundary({
  ...evidence,
  voice: { status: 'yes', source: 'manual' },
  speech: {
    status: 'transcribed',
    text: '三二一开始。OK.',
    words: [
      { text: '三二一开始', startUs: 200_000, endUs: 1_500_000 },
      { text: 'OK', startUs: 6_000_000, endUs: 6_300_000 },
    ],
    reference: asrReference,
  },
});
assert.equal(allClapper.status, 'needs_manual');
assert.equal(allClapper.finalRangeUs, null, '全是口令时不能把完整转写当作正式台词');
assert.match(allClapper.pendingReasons.join('\n'), /没有正式台词/);
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: allClapper.facts }).issues, []);

const shortFrames = decideLunaMaterialBoundary(commandSpeech(
  'action. cut.',
  [
    { text: 'action', startUs: 200_000, endUs: 1_001_000 },
    { text: 'cut', startUs: 1_521_000, endUs: 1_800_000 },
  ],
));
assert.equal(shortFrames.status, 'needs_manual');
assert.equal(shortFrames.finalRangeUs?.endUs, 1_521_000);
assert.equal(shortFrames.renderRangeUs, null, '0.52 秒不一定等于 13 个完整帧');
assert.match(shortFrames.pendingReasons.join('\n'), /不足 13 个完整输出帧/);
assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: shortFrames.facts }).issues, []);

const thirteenFrames = decideLunaMaterialBoundary(commandSpeech(
  'action. cut.',
  [
    { text: 'action', startUs: 200_000, endUs: 1_001_000 },
    { text: 'cut', startUs: 1_560_000, endUs: 1_800_000 },
  ],
));
assert.equal(thirteenFrames.status, 'complete');
assert.deepEqual(thirteenFrames.renderRangeUs, { startUs: 1_040_000, endUs: 1_560_000 });

const reversedVisual = decideLunaMaterialBoundary({
  ...visualEvidence(7_200_000, 6_000_000, 8 * US),
  coarseLocation: {
    ...visualEvidence(7_200_000, 6_000_000, 8 * US).coarseLocation,
    rangeUs: { startUs: 6_000_000, endUs: 7_200_000 },
  },
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(reversedVisual.status, 'needs_manual');
assert.equal(reversedVisual.finalRangeUs, null, '反向复核值保留在原始证据，不伪造最终范围');
assert.equal(reversedVisual.renderRangeUs, null);

const outsideVideo = decideLunaMaterialBoundary({
  ...visualEvidence(7_800_000, 8_000_000, 8 * US),
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(outsideVideo.status, 'needs_manual');
assert.equal(outsideVideo.finalRangeUs, null, '内缩后越过真实视频流时不得靠改顺序凑出范围');

const nonzeroOrigin = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000, 8 * US),
  videoStream: { startUs: 5_000_000, endUs: 13_000_000, durationUs: 8 * US, frameRate: 25, variableFrameRate: true },
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(nonzeroOrigin.status, 'complete');
assert.deepEqual(nonzeroOrigin.finalRangeUs, { startUs: 1_000_000, endUs: 6_800_000 });
assert.equal(nonzeroOrigin.facts?.cacheIdentity.videoStream.startUs, 5_000_000,
  '保留真实视频流起点；边界仍使用从原片零点起的 ASR／取段坐标');

const uncertainVisual = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000, 8 * US),
  startReview: {
    ...visualEvidence(0, 7_800_000, 8 * US).startReview,
    status: 'uncertain',
  },
  voice: { status: 'no', source: 'vision_observation' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(uncertainVisual.status, 'needs_evidence');
assert.match(uncertainVisual.pendingReasons.join('\n'), /复核未完成/);

const paddedToVideoEnd = decideLunaMaterialBoundary({
  ...evidence,
  videoStream: { startUs: 0, endUs: 8 * US, durationUs: 8 * US, frameRate: 25, variableFrameRate: false },
  voice: { status: 'yes', source: 'legacy_code' },
  speech: {
    status: 'transcribed',
    text: '台词',
    words: [{ text: '台词', startUs: 1_000_000, endUs: 7_900_000 }],
    reference: asrReference,
  },
});
assert.deepEqual(paddedToVideoEnd.finalRangeUs, { startUs: 500_000, endUs: 8_000_000 },
  'ASR 头尾余量夹在真实视频流内，不伸进更长音轨');

const wordOutsideVideo = decideLunaMaterialBoundary({
  ...evidence,
  videoStream: { startUs: 0, endUs: 8 * US, durationUs: 8 * US, frameRate: 25, variableFrameRate: false },
  voice: { status: 'yes', source: 'legacy_code' },
  speech: {
    status: 'transcribed',
    text: '台词',
    words: [{ text: '台词', startUs: 1_000_000, endUs: 8_100_000 }],
    reference: asrReference,
  },
});
assert.equal(wordOutsideVideo.status, 'needs_evidence');
assert.equal(wordOutsideVideo.finalRangeUs, null, '正式词超出画面时不能只把头尾夹到 8 秒');

const manualConflict = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000, 8 * US),
  manualRange: { startUs: 600_000, endUs: 7_400_000 },
  manualRangeRevision: 9,
  voice: { status: 'yes', source: 'manual' },
  speech: { status: 'failed', message: 'ASR 失败' },
});
assert.equal(manualConflict.kind, 'manual');
assert.equal(manualConflict.status, 'complete');
assert.deepEqual(manualConflict.finalRangeUs, { startUs: 600_000, endUs: 7_400_000 },
  '合法人工范围优先于台词、视觉和失败事实');

const shortManual = decideLunaMaterialBoundary({
  ...visualEvidence(0, 7_800_000, 8 * US),
  manualRange: { startUs: 1_000_000, endUs: 1_480_000 },
  manualRangeRevision: 10,
  voice: { status: 'no', source: 'manual' },
  speech: { status: 'no_audio_stream' },
});
assert.equal(shortManual.status, 'needs_manual');
assert.equal(shortManual.renderRangeUs, null);
assert.equal(shortManual.facts, null, '非法人工范围不得回退自动范围');

console.log('effective-boundary-decision: routes, exact/render ranges, frames, bounds and manual precedence passed');
