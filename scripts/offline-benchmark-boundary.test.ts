/**
 * 工单 01 · 离线对照实验的纯逻辑：边界误差、直出/复核分类、门槛判定、标注冻结校验、报告渲染、
 * 本机有效片段检测（合成帧统计，不碰真实素材）。
 *
 * 运行：node scripts/live-mixcut-port/run-tests.mjs scripts/offline-benchmark-boundary.test.ts
 */
import assert from 'node:assert/strict';
import {
  aggregateBoundary, classifyEdge, compareBoundary, errorStats, formatSeconds, formatTimecode,
} from '../experiments/offline-benchmark/lib/boundary.mjs';
import {
  VERDICT, evaluateAll, evaluateThreshold, summarize,
} from '../experiments/offline-benchmark/lib/thresholds.mjs';
import { ANNOTATION_VERSION, SAMPLE_IDS, validateAnnotations } from '../experiments/offline-benchmark/lib/annotation-schema.mjs';
import {
  PROVISIONAL_BANNER, renderChecklistTable, renderConclusionBlock, renderTemplate, renderThresholdTable, table,
} from '../experiments/offline-benchmark/lib/report.mjs';
import { detectEffectiveRange, toSegments } from '../experiments/offline-benchmark/local-boundary/detect.mjs';

// `experiments/offline-benchmark` 是纯 JS 模块，只有部分 JSDoc 类型；这里给测试用到的最小形状
// 起名字，避免把「JS 推断成 {}」和「隐式 any」当成测试逻辑错误。
type AnnotationDoc = NonNullable<Parameters<typeof validateAnnotations>[0]>;
type AnnotationSample = NonNullable<AnnotationDoc['samples']>[string];
type ThresholdItem = Parameters<typeof evaluateThreshold>[0];
interface DetectResult {
  status: string;
  branch: string;
  rawRangeUs: { inUs: number; outUs: number };
  finalRangeUs: { inUs: number; outUs: number };
  offsetsUs: { inUs: number; outUs: number };
  confidence: string;
  outputFrames: number;
  reasons: string[];
  limitations: string[];
  evidence: {
    uniformMotion: boolean;
    middleGapUs: number;
    segments: Array<{ reasons: string[] }>;
  };
}
type ClipOptions = {
  durationUs?: number;
  mean?: number;
  blackRatio?: number;
  sharpness?: number;
  commands?: unknown;
  speech?: unknown;
};
const detect = detectEffectiveRange as unknown as (input: unknown) => DetectResult;

// ── 误差分布 ────────────────────────────────────────────────────────────
const stats = errorStats([100_000, -250_000, 0, 1_500_000, -50_000]);
assert.equal(stats.count, 5);
assert.equal(stats.maxAbsUs, 1_500_000);
assert.equal(stats.maeUs, Math.round((100_000 + 250_000 + 0 + 1_500_000 + 50_000) / 5));
assert.equal(stats.meanSignedUs, Math.round((100_000 - 250_000 + 0 + 1_500_000 - 50_000) / 5));
assert.deepEqual(stats.buckets.map(bucket => bucket.count), [3, 1, 0, 0, 1], '≤100ms 三条、100–250ms 一条、>1s 一条');
assert.equal(stats.buckets.reduce((sum, bucket) => sum + bucket.count, 0), 5, '分桶必须覆盖全部样本');
assert.equal(stats.minSignedUs, -250_000);
assert.equal(stats.maxSignedUs, 1_500_000);

const emptyStats = errorStats([]);
assert.equal(emptyStats.count, 0);
assert.equal(emptyStats.maeUs, null);

// ── 单端分类 ────────────────────────────────────────────────────────────
assert.equal(classifyEdge({ truthUs: 1_000_000, predictedUs: 1_100_000, confidence: 'high' }).verdict, 'correct_direct');
assert.equal(classifyEdge({ truthUs: 1_000_000, predictedUs: 2_000_000, confidence: 'high' }).verdict, 'wrong_direct');
assert.equal(classifyEdge({ truthUs: 1_000_000, predictedUs: 2_000_000, confidence: 'review' }).verdict, 'review_required');
assert.equal(classifyEdge({ truthUs: null, predictedUs: 2_000_000, confidence: 'high' }).verdict, 'undetermined');
assert.equal(classifyEdge({ truthUs: 1_000_000, predictedUs: null, confidence: 'high' }).verdict, 'undetermined');

const overTrim = classifyEdge({ truthUs: 1_000_000, predictedUs: 1_800_000, confidence: 'high' });
assert.equal(overTrim.overTrimUs, 800_000, '入点晚于人工 = 误剪正片');
assert.equal(overTrim.underTrimUs, 0);
const underTrim = classifyEdge({ truthUs: 1_000_000, predictedUs: 200_000, confidence: 'high' });
assert.equal(underTrim.underTrimUs, 800_000, '入点早于人工 = 保留废片');

// ── 整条对比与汇总 ──────────────────────────────────────────────────────
const comparisonA = compareBoundary({
  sampleId: 'V01',
  truth: { inUs: 1_000_000, outUs: 5_000_000 },
  predicted: { inUs: 1_100_000, outUs: 4_900_000 },
  confidence: 'high',
});
assert.equal(comparisonA.status, 'measured');
assert.equal(comparisonA.inEdge.verdict, 'correct_direct');
assert.equal(comparisonA.outEdge.verdict, 'correct_direct');

const comparisonB = compareBoundary({
  sampleId: 'P01',
  truth: { inUs: null, outUs: 5_000_000 },
  predicted: { inUs: 1_000_000, outUs: 6_000_000 },
  confidence: 'review',
});
assert.equal(comparisonB.status, 'undetermined', '人工端点未定就单列，不混进误差分布');

const aggregate = aggregateBoundary([comparisonA, comparisonB]);
assert.equal(aggregate.sampleCount, 2);
assert.equal(aggregate.measuredCount, 1);
assert.equal(aggregate.undeterminedCount, 1);
assert.equal(aggregate.correctDirectCount, 1);
assert.equal(aggregate.wrongDirectCount, 0);
assert.equal(aggregate.inError.count, 1);
assert.equal(aggregate.inError.maeUs, 100_000, '只有已测样本进入分布');

assert.equal(formatSeconds(1_500_000), '+1.500s');
assert.equal(formatSeconds(-250_000), '-0.250s');
assert.equal(formatTimecode(3_723_456), '0:03.723');
assert.equal(formatTimecode(63_500_000), '1:03.500');

// ── 门槛判定 ────────────────────────────────────────────────────────────
const threshold = (overrides: Partial<ThresholdItem> = {}): ThresholdItem => ({
  id: 't1', label: '字错率上限', metric: 'asr.cer.offlineMax', comparator: 'lte', unit: 'ratio',
  preset: 0.15, value: 0.15, status: 'frozen', requiresOnlineComparison: false, requiresAiBaseline: false, note: '',
  ...overrides,
});

assert.equal(evaluateThreshold(threshold({}), 0.10).verdict, VERDICT.PASS);
assert.equal(evaluateThreshold(threshold({}), 0.20).verdict, VERDICT.FAIL);
assert.equal(evaluateThreshold(threshold({ status: 'pending', value: null }), 0.10).verdict, VERDICT.PENDING, '未冻结一律待定');
assert.equal(evaluateThreshold(threshold({}), null).verdict, VERDICT.INSUFFICIENT, '实测缺失 = 证据不足');
assert.equal(
  evaluateThreshold(threshold({ requiresOnlineComparison: true }), 0.1, { onlineAvailable: false }).verdict,
  VERDICT.INSUFFICIENT,
  '要求在线对照但在线缺测 = 证据不足',
);
assert.equal(
  evaluateThreshold(threshold({ requiresAiBaseline: true }), 0.1, { aiBaselineAvailable: false }).verdict,
  VERDICT.INSUFFICIENT,
  '要求 AI 基线但基线缺测 = 证据不足',
);
// 未冻结时仍给出「按预设值的参考判定」，但绝不冒充上线依据
const pendingWithPreset = evaluateThreshold(threshold({ status: 'pending', value: null }), 0.30);
assert.equal(pendingWithPreset.verdict, VERDICT.PENDING);
assert.equal(pendingWithPreset.referenceVerdict, VERDICT.FAIL);

const allPass = evaluateAll({ items: [threshold({ id: 'a' })] }, { 'asr.cer.offlineMax': 0.1 });
assert.equal(allPass.status, 'all_absolute_thresholds_passed');
assert.equal(allPass.unlock07, true);
const allPending = evaluateAll({ items: [threshold({ id: 'a', status: 'pending', value: null })] }, { 'asr.cer.offlineMax': 0.1 });
assert.equal(allPending.status, 'pending_threshold_freeze');
assert.equal(allPending.unlock07, false, '门槛未冻结不能解锁 07');
const failed = evaluateAll({ items: [threshold({ id: 'a' })] }, { 'asr.cer.offlineMax': 0.4 });
assert.equal(failed.status, 'not_passed');
assert.equal(failed.blockedReasons.length, 1);
assert.equal(summarize([]).status, 'all_absolute_thresholds_passed');

// ── 标注冻结校验 ────────────────────────────────────────────────────────
function validAnnotation(id: string): AnnotationSample {
  const isSpeech = id.startsWith('V');
  return {
    source: 'human',
    needsHumanReview: false,
    referenceTranscript: isSpeech ? '先别急着看款式' : '',
    transcriptStatus: isSpeech ? 'formal_speech' : 'no_formal_speech',
    sentenceStartUs: isSpeech ? 1_200_000 : null,
    sentenceEndUs: isSpeech ? 5_400_000 : null,
    startCommand: { text: '三二一走', startUs: 400_000, endUs: 800_000 },
    endCommand: null,
    startCommandStatus: 'present',
    endCommandStatus: 'absent',
    effectiveRange: { inUs: 0, outUs: 6_000_000, undetermined: false, reason: '' },
    notes: '',
  };
}

function validDoc(): AnnotationDoc {
  return {
    version: ANNOTATION_VERSION,
    source: 'human',
    needsHumanReview: false,
    frozenAt: '2026-12-07T10:00:00.000Z',
    reviewer: '剪辑师 A',
    samples: Object.fromEntries(SAMPLE_IDS.map(id => [id, validAnnotation(id)])),
  };
}

const frozenThresholds = {
  status: 'frozen',
  items: [{ id: 't1', label: '字错率上限', status: 'frozen', value: 0.15 }],
};

assert.equal(validateAnnotations(validDoc(), frozenThresholds).ok, true, '完整的人工标注 + 冻结门槛应通过');

const draft = validDoc();
for (const id of SAMPLE_IDS) draft.samples![id]!.source = 'draft';
const draftResult = validateAnnotations(draft, frozenThresholds);
assert.equal(draftResult.ok, false);
assert.match(draftResult.problems.join('\n'), /草案标注不能冻结/u);

const missingSample = validDoc();
delete missingSample.samples!.G07;
assert.match(validateAnnotations(missingSample, frozenThresholds).problems.join('\n'), /缺少样本标注：G07/u);

const missingTail = validDoc();
missingTail.samples!.V01!.sentenceEndUs = null;
assert.match(validateAnnotations(missingTail, frozenThresholds).problems.join('\n'), /整句正式开口与说完/u);

const pendingThreshold = validateAnnotations(validDoc(), { status: 'pending', items: [{ id: 't1', label: '字错率上限', status: 'pending', value: null }] });
assert.equal(pendingThreshold.ok, false);
assert.match(pendingThreshold.problems.join('\n'), /尚未冻结/u);

const undeterminedRange = validDoc();
undeterminedRange.samples!.P02!.effectiveRange = { inUs: null, outUs: null, undetermined: true, reason: '' } as unknown as AnnotationSample['effectiveRange'];

assert.match(validateAnnotations(undeterminedRange, frozenThresholds).problems.join('\n'), /必须写清原因/u);

// ── 报告渲染 ────────────────────────────────────────────────────────────
assert.equal(renderTemplate('A {{X}} B {{Y}}', { X: '1' }), 'A 1 B {{Y}}', '未替换的占位符保留，便于发现漏填');
assert.equal(table(['a', 'b'], [['x|y', 'z']]), '| a | b |\n| --- | --- |\n| x\\|y | z |');

const evaluated = evaluateAll({ items: [threshold({ id: 't1' }), threshold({ id: 't2', status: 'pending', value: null })] },
  { 'asr.cer.offlineMax': 0.1 });
const thresholdTable = renderThresholdTable(evaluated);
assert.match(thresholdTable, /通过/u);
assert.match(thresholdTable, /待定/u);
assert.match(thresholdTable, /参考判定/u);

const conclusion = renderConclusionBlock(evaluated, { provisional: true });
assert.match(conclusion, /待人工验收/u, '结论区必须留给人');
assert.match(conclusion, /草案标注与未冻结门槛/u, '草案运行时必须提示不能作为上线依据');
assert.match(renderConclusionBlock(evaluated, { provisional: false }), /待人工验收/u);
assert.match(PROVISIONAL_BANNER, /草案标注，非人工冻结，结论不可用于上线判定/u);

const checklist = renderChecklistTable(SAMPLE_IDS);
assert.match(checklist, /G01/u);
assert.match(checklist, /V06/u);
assert.equal(checklist.split('\n').length, 2 + SAMPLE_IDS.length * 2, '24 条 × 2 个核对项');

// ── 本机有效片段检测（合成帧统计） ──────────────────────────────────────
assert.deepEqual(toSegments([true, true, false, true, true], 1), [{ fromFrame: 0, toFrame: 4 }], '间隔 ≤ 合并阈值就合并');
assert.deepEqual(toSegments([true, true, false, true, true], 0), [{ fromFrame: 0, toFrame: 1 }, { fromFrame: 3, toFrame: 4 }]);

function buildClip(blockMotion: number[], options: ClipOptions = {}) {
  const frameCount = blockMotion.length;
  return {
    durationUs: options.durationUs ?? Math.round((frameCount * 1_000_000) / 10),
    fps: 10,
    frameStats: Array.from({ length: frameCount }, () => ({
      mean: options.mean ?? 100, blackRatio: options.blackRatio ?? 0, laplacianVar: options.sharpness ?? 100,
    })),
    pairStats: blockMotion.map(value => ({ meanAbsDiff: 0, changedBlockRatio: value })),
    commands: options.commands ?? null,
    speech: options.speech ?? null,
  };
}

// 两端各有 2 秒调机位，中间 6 秒稳态：入点取扰动结束处（不加内缩），出点减 1 秒。
const bothEnds = buildClip([
  ...Array.from({ length: 20 }, () => 0.8),
  ...Array.from({ length: 60 }, () => 0.05),
  ...Array.from({ length: 20 }, () => 0.8),
]);
const bothEndsResult = detect(bothEnds);
assert.equal(bothEndsResult.branch, 'non_speech_visual_inset');
assert.equal(bothEndsResult.status, 'complete');
assert.equal(bothEndsResult.rawRangeUs.inUs, 2_000_000);
assert.equal(bothEndsResult.rawRangeUs.outUs, 8_000_000);
assert.equal(bothEndsResult.offsetsUs.inUs, 0, '入点落在正时间点时不叠加一秒');
assert.equal(bothEndsResult.offsetsUs.outUs, -1_000_000, '出点一律减一秒');
assert.equal(bothEndsResult.finalRangeUs.inUs, 2_000_000);
assert.equal(bothEndsResult.finalRangeUs.outUs, 7_000_000);
assert.equal(bothEndsResult.confidence, 'high', '扰动与背景分离明显时给高置信度');
assert.equal(bothEndsResult.outputFrames, 125);

// 整段静止：没有证据支持裁切 → 整段可用 + 低置信度（不假装已经确认起幅）。
const staticClip = detect(buildClip(Array.from({ length: 100 }, () => 0.02)));
assert.equal(staticClip.evidence.uniformMotion, true);
assert.equal(staticClip.finalRangeUs.inUs, 1_000_000, '落在 0 秒边沿时加一秒预卷');
assert.equal(staticClip.finalRangeUs.outUs, 9_000_000);
assert.equal(staticClip.confidence, 'review');
assert.match(staticClip.limitations.join('\n'), /没有证据支持裁切/u);

// 整段均匀横移（P07 那类正常运镜）：不能因为画面在动就裁切。
const panClip = detect(buildClip(Array.from({ length: 100 }, () => 0.7)));
assert.equal(panClip.evidence.uniformMotion, true);
assert.equal(panClip.evidence.segments.length, 0, '均匀运镜不产生扰动段');

// 现场口令优先，且口令端偏移为零。
const commanded = detect(buildClip(Array.from({ length: 100 }, () => 0.02), {
  commands: { start: { text: '三二一走', startUs: 100_000, endUs: 600_000 }, end: { text: '停', startUs: 9_000_000, endUs: 9_200_000 } },
}));
assert.equal(commanded.branch, 'non_speech_commands');
assert.equal(commanded.finalRangeUs.inUs, 600_000);
assert.equal(commanded.finalRangeUs.outUs, 9_000_000);
assert.equal(commanded.offsetsUs.inUs, 0);
assert.equal(commanded.offsetsUs.outUs, 0);

// 只有一端有口令 → mixed 分支，另一端走视觉内缩。
const mixed = detect(buildClip(Array.from({ length: 100 }, () => 0.02), {
  commands: { start: { text: '开', startUs: 100_000, endUs: 200_000 }, end: null },
}));
assert.equal(mixed.branch, 'non_speech_mixed_commands');
assert.equal(mixed.finalRangeUs.inUs, 200_000);
assert.equal(mixed.offsetsUs.outUs, -1_000_000);

// 口播分支：首词前 0.5 秒、末词后 0.2 秒。
const spoken = detect(buildClip(Array.from({ length: 100 }, () => 0.02), {
  speech: { status: 'transcribed', words: [
    { text: '先', startUs: 2_000_000, endUs: 2_200_000 },
    { text: '木材', startUs: 5_000_000, endUs: 5_400_000 },
  ] },
}));
assert.equal(spoken.branch, 'speech_asr');
assert.equal(spoken.finalRangeUs.inUs, 1_500_000);
assert.equal(spoken.finalRangeUs.outUs, 5_600_000);
assert.equal(spoken.offsetsUs.inUs, 0);
assert.equal(spoken.offsetsUs.outUs, 0);

// 中间有明确废片 → 待手动设置连续范围（ADR-0009 第 6 条）。
const middleGap = detect(buildClip([
  ...Array.from({ length: 30 }, () => 0.02),
  ...Array.from({ length: 15 }, () => 0.9),
  ...Array.from({ length: 55 }, () => 0.02),
]));
assert.equal(middleGap.status, 'needs_manual');
assert.equal(middleGap.evidence.middleGapUs, 1_500_000);
assert.match(middleGap.reasons.join('\n'), /待确认连续的有效片段/u);

// 不足 13 个完整 25fps 输出帧 → 需手动设置，不伪造范围。
const tooShort = detect(buildClip(Array.from({ length: 6 }, () => 0.02), { durationUs: 600_000 }));
assert.equal(tooShort.status, 'needs_manual');
assert.match(tooShort.reasons.join('\n'), /13 个完整 25fps 输出帧/u);
assert.ok(tooShort.finalRangeUs.outUs >= tooShort.finalRangeUs.inUs, '不能给出反向范围');

// 黑场/遮挡帧被判为扰动。
const blackout = detect(buildClip([
  ...Array.from({ length: 50 }, () => 0.02),
  ...Array.from({ length: 10 }, () => 0.02),
  ...Array.from({ length: 40 }, () => 0.02),
], { blackRatio: 0 }));
assert.equal(blackout.status, 'complete');
const blackFrames = buildClip(Array.from({ length: 100 }, () => 0.02));
for (let index = 90; index < 100; index += 1) blackFrames.frameStats[index] = { mean: 2, blackRatio: 0.98, laplacianVar: 100 };
const blackResult = detect(blackFrames);
assert.equal(blackResult.evidence.segments.length, 1);
assert.match(blackResult.evidence.segments[0].reasons.join('/'), /黑场/u);

// 缺少真实时长 → 直接失败，不猜。
assert.equal(detect({ durationUs: 0, fps: 10, frameStats: [], pairStats: [] }).status, 'failed');

console.log('离线实验纯逻辑：边界误差分布、直出/复核分类、门槛判定、标注冻结校验、报告渲染、本机有效片段检测全部通过');
