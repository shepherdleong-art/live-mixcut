import assert from 'node:assert/strict';
import {
  LUNA_ENDPOINT_PROMPT_METHOD,
  LUNA_PARSER_METHOD,
  type LunaMotionEvidence,
  type LunaSpeechReference,
} from '../lib/media-core/luna-boundary/contracts.ts';
import {
  buildLunaCoarsePrompt,
  buildLunaEndpointPrompt,
  lunaPromptImageLabels,
} from '../lib/media-core/luna-boundary/prompts.ts';
import {
  parseLunaCoarseResponse,
  parseLunaEndpointResponse,
} from '../lib/media-core/luna-boundary/parsing.ts';
import { lunaReviewEdgesNeeded } from '../lib/media-core/luna-boundary/service.ts';
import type { LunaPreparedFrame, LunaRangeUs } from '../lib/media-core/luna-boundary/sampling.ts';

const US = 1_000_000;

const frames: Array<LunaPreparedFrame & { contextOnly: boolean }> = Array.from({ length: 90 }, (_, index) => ({
  sourceIndex: index,
  frameId: `F${String(index).padStart(6, '0')}`,
  timeUs: index * 100_000,
  sourcePtsUs: 7_000_000 + index * 100_000,
  contextOnly: false,
}));

const headFrames = frames.slice(0, 30);
const headContext = frames[30];
headContext.contextOnly = true;
const tailFrames = frames.slice(60, 90);
const tailContext = frames[30];

const speech: LunaSpeechReference = {
  status: 'transcribed',
  text: 'ASR_REFERENCE_SENTINEL 正式开始',
  words: [
    { text: 'ASR_REFERENCE_SENTINEL', startUs: 500_000, endUs: 900_000 },
    { text: '正式开始', startUs: 1_000_000, endUs: 1_500_000 },
  ],
};
const headIntervals: LunaRangeUs[] = [{ startUs: 0, endUs: 3 * US }];
const tailIntervals: LunaRangeUs[] = [{ startUs: 6 * US, endUs: 9 * US }];

function recordedFrames(frameIds: string[], frameRate: number): Array<LunaPreparedFrame & { contextOnly: boolean }> {
  return [...new Set(frameIds)].map(frameId => {
    const sourceIndex = Number(frameId.slice(1));
    const timeUs = Math.round(sourceIndex * US / frameRate);
    return {
      sourceIndex,
      frameId,
      timeUs,
      sourcePtsUs: timeUs,
      contextOnly: false,
    };
  });
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const motion: LunaMotionEvidence[] = [{
  frameId: 'F000001',
  fromFrameId: 'F000000',
  timeGapUs: 100_000,
  reliable: false,
  trackedPoints: 4,
  inlierRatio: null,
  dxPercentWidth: null,
  dyPercentHeight: null,
  rotationDeg: null,
  scalePercent: null,
  medianResidualPx: null,
  missingReason: '可跟踪角点不足',
}];

const coarsePrompt = buildLunaCoarsePrompt({
  durationUs: 9 * US,
  frames: [headFrames[0], headFrames[10], tailFrames.at(-1)!],
  speechReference: speech,
  sourceName: 'fixture.mp4',
});
assert.match(coarsePrompt, /ASR 文本参考，不是实听/);
assert.match(coarsePrompt, /你没有听到音频/);
assert.match(coarsePrompt, /ASR_REFERENCE_SENTINEL/);

const headPrompt = buildLunaEndpointPrompt({
  edge: 'head',
  durationUs: 9 * US,
  intervalsUs: headIntervals,
  frames: [...headFrames, headContext],
  motion,
  speechReference: speech,
});
assert.doesNotMatch(headPrompt, /粗定位/, 'endpoint request must not expose the coarse answer or stage conclusion');
assert.doesNotMatch(headPrompt, /结尾候选窗口/);
assert.doesNotMatch(headPrompt, /出点：/, 'head request must not include the other endpoint prompt');
assert.match(headPrompt, /只提供该端自己的密集窗口/);
assert.match(headPrompt, /ASR 文本参考，不是实听/);
assert.match(headPrompt, /你没有听到音频/);
assert.match(headPrompt, /"missingReason":"可跟踪角点不足"/);
assert.match(headPrompt, /构图和主体已经清楚建立后/, 'endpoint prompt must qualify direction/speed changes');
assert.match(headPrompt, /实际等待|构图不完整|遮挡|反复调平|明确预卷/,
  'endpoint prompt must require positive setup evidence instead of ordinary motion changes');
assert.match(headPrompt, /落在 observations 的 uncertain 段内或边界/,
  'endpoint prompt must require uncertain when the chosen transition sits in an uncertain segment');
assert.match(headPrompt, /与相邻 setup／formal／release 状态转换冲突时，必须返回 decision=uncertain/);
assert.equal(LUNA_PARSER_METHOD, 'luna-boundary-parser/6');

const tailPrompt = buildLunaEndpointPrompt({
  edge: 'tail',
  durationUs: 9 * US,
  intervalsUs: tailIntervals,
  frames: [tailContext, ...tailFrames],
  motion,
  speechReference: speech,
});
assert.doesNotMatch(tailPrompt, /入点：/, 'tail request must not include the other endpoint prompt');
assert.doesNotMatch(tailPrompt, /"uncertaintySec":\[0,0\]/, 'a window starting at six seconds must not give a zero-second example');
assert.match(tailPrompt, /\[6\.000s,9\.000s\)/);
assert.match(tailPrompt, /uncertaintySec.*同一个密集窗口/);
assert.match(tailPrompt, /窗口的起点不重新计为 0 秒/);
assert.match(tailPrompt, /uncertaintySec.*恰好两个 JSON 数字/);
assert.equal(LUNA_ENDPOINT_PROMPT_METHOD, 'luna-edge-prompt/7');

const labels = lunaPromptImageLabels([headFrames[0], headFrames[1], headContext]);
assert.equal(labels[0], 'F000000 | 判断用素材相对时间 0.000s | 原片PTS 7.000s（仅追溯）');
assert.match(labels[2], /contextOnly/);
assert.deepEqual(lunaReviewEdgesNeeded({ startCommandControlled: true, endCommandControlled: true }), [],
  'both command-controlled endpoints must skip visual review calls');
assert.deepEqual(lunaReviewEdgesNeeded({ startCommandControlled: true, endCommandControlled: false }), ['tail'],
  'one command-controlled endpoint must leave only the other endpoint requested');

const coarseValid = parseLunaCoarseResponse({
  summary: '开场已就位，尾部收机',
  cameraSegments: [
    { startSec: 0, endSec: 7.8, state: 'formal', motion: '平稳横移', evidenceFrames: ['F000000', 'F000078'] },
    { startSec: 7.8, endSec: 9, state: 'release', motion: '反向收机', evidenceFrames: ['F000078', 'F000089'] },
  ],
  range: { inSec: 0, outSec: 7.8, status: 'confident', confidence: 0.82 },
  inBoundary: { uncertaintySec: [0, 0.1], reason: '首帧构图成立', evidenceFrames: ['F000000', 'F000001'] },
  outBoundary: { uncertaintySec: [7.7, 7.9], reason: '7.8 后反向收机', evidenceFrames: ['F000077', 'F000078', 'F000079'] },
  limitations: [],
}, { durationUs: 9 * US, frames });
assert.equal(coarseValid.status, 'complete');
assert.deepEqual(coarseValid.evidence?.rangeUs, { startUs: 0, endUs: 7_800_000 });

const coarseProvisional = parseLunaCoarseResponse({
  summary: '门后推进展示，尾部仍有正式画面',
  cameraSegments: [{
    startSec: 0, endSec: 8.936667, state: 'formal', motion: '持续缓慢推进',
    evidenceFrames: ['F000000', 'F000022', 'F000089'],
  }],
  range: { inSec: 2.252, outSec: 8.936667, status: 'uncertain', confidence: 0.55 },
  inBoundary: {
    uncertaintySec: [2.2, 2.5], reason: '门框遮挡和构图建立', evidenceFrames: ['F000022', 'F000023'],
  },
  outBoundary: {
    uncertaintySec: [8.8, 8.936667], reason: '尾部仍推进，未见退出', evidenceFrames: ['F000088', 'F000089'],
  },
  limitations: ['开头建立段不确定'],
}, { durationUs: 8_936_667, frames });
assert.equal(coarseProvisional.status, 'uncertain');
assert.equal(coarseProvisional.evidence?.rangeStatus, 'uncertain');
assert.deepEqual(coarseProvisional.evidence?.rangeUs, { startUs: 2_252_000, endUs: 8_936_667 },
  'an uncertain but structurally valid range must remain a provisional endpoint-review candidate');
assert.match(coarseProvisional.warnings.join('\n'), /临时候选.*复核/,
  'provisional range warning must state that endpoint reviews still decide the boundary');

const coarseNoUsable = parseLunaCoarseResponse({
  summary: '没有明确正式范围',
  cameraSegments: [{
    startSec: 0, endSec: 9, state: 'uncertain', motion: '看得不清',
    evidenceFrames: ['F000000', 'F000089'],
  }],
  range: { inSec: 2.252, outSec: 8.936667, status: 'no_usable', confidence: 0.2 },
  inBoundary: { uncertaintySec: [2.2, 2.5], reason: '门框遮挡', evidenceFrames: ['F000022', 'F000023'] },
  outBoundary: { uncertaintySec: [8.8, 8.936667], reason: '末帧', evidenceFrames: ['F000088', 'F000089'] },
  limitations: [],
}, { durationUs: 9 * US, frames });
assert.equal(coarseNoUsable.evidence?.rangeStatus, 'no_usable');
assert.equal(coarseNoUsable.evidence?.rangeUs, null,
  'no_usable must never become an endpoint-review candidate');
assert.match(coarseNoUsable.warnings.join('\n'), /不生成可用候选范围/);

const coarseInvalid = parseLunaCoarseResponse({
  summary: '越界',
  cameraSegments: [{ startSec: 0, endSec: 9, state: 'formal', motion: '', evidenceFrames: ['F000000'] }],
  range: { inSec: 0, outSec: 10, status: 'confident', confidence: 0.9 },
  inBoundary: { uncertaintySec: [0, 0], reason: '首帧', evidenceFrames: ['F000000'] },
  outBoundary: { uncertaintySec: [8, 9], reason: '尾部', evidenceFrames: ['F000089'] },
  limitations: [],
}, { durationUs: 9 * US, frames });
assert.equal(coarseInvalid.status, 'failed');
assert.equal(coarseInvalid.evidence, null, 'an out-of-stream coarse range must not become a default range');
assert.equal(coarseInvalid.failure?.code, 'invalid_time');

// 公司 DeepSeek 把证据帧写成序号数字（`[0, 78]`）而不是完整帧号（`F000078`）。
// 同一个帧只是写法不同，不能判成「引用了没有提供的帧」而整段作废。
const coarseNumericFrames = parseLunaCoarseResponse({
  summary: '开场已就位，尾部收机',
  cameraSegments: [
    { startSec: 0, endSec: 7.8, state: 'formal', motion: '平稳横移', evidenceFrames: [0, 78] },
    { startSec: 7.8, endSec: 9, state: 'release', motion: '反向收机', evidenceFrames: [78, 89] },
  ],
  range: { inSec: 0, outSec: 7.8, status: 'confident', confidence: 0.82 },
  inBoundary: { uncertaintySec: [0, 0.1], reason: '首帧构图成立', evidenceFrames: [0, 1] },
  outBoundary: { uncertaintySec: [7.7, 7.9], reason: '7.8 后反向收机', evidenceFrames: [77, 78, 79] },
  limitations: [],
}, { durationUs: 9 * US, frames });
assert.equal(coarseNumericFrames.status, 'complete', '序号写法的证据帧必须能定位到对应帧');
assert.deepEqual(coarseNumericFrames.evidence?.rangeUs, { startUs: 0, endUs: 7_800_000 });

// 序号对不上任何已提供帧时仍然是未知引用，不能拿一张猜的帧当证据。
const coarseUnknownNumericFrame = parseLunaCoarseResponse({
  summary: '开场已就位',
  cameraSegments: [{ startSec: 0, endSec: 7.8, state: 'formal', motion: '平稳横移', evidenceFrames: [0, 9999] }],
  range: { inSec: 0, outSec: 7.8, status: 'confident', confidence: 0.82 },
  inBoundary: { uncertaintySec: [0, 0.1], reason: '首帧构图成立', evidenceFrames: [0] },
  outBoundary: { uncertaintySec: [7.7, 7.9], reason: '7.8 后反向收机', evidenceFrames: [78] },
  limitations: [],
}, { durationUs: 9 * US, frames });
assert.equal(coarseUnknownNumericFrame.status, 'failed', '定位不到的序号必须整段作废');
assert.equal(coarseUnknownNumericFrame.failure?.code, 'invalid_response');

const tailMismatch = parseLunaEndpointResponse({
  summary: '8.8 秒后退正式状态',
  observations: [{
    startSec: 6, endSec: 8.8, state: 'formal', motion: '平稳展示', evidenceFrames: ['F000060', 'F000088'],
  }],
  boundary: {
    timeSec: 8.8,
    uncertaintySec: [8.8, 8.9],
    decision: 'keep_edge',
    confidence: 0.88,
    reason: '8.8 秒仍可保留',
    beforeEvidence: 'D087-D088 构图稳定',
    afterEvidence: 'D089 反向加速',
    evidenceFrames: ['F000087', 'F000088', 'F000089'],
    riskOfDiscardingFormal: '过早会丢落幅',
  },
  limitations: ['0.1 秒粒度'],
}, { edge: 'tail', durationUs: 9 * US, frames, intervalsUs: tailIntervals });
assert.equal(tailMismatch.status, 'complete');
assert.equal(tailMismatch.evidence?.decision, 'trim');
assert.equal(tailMismatch.evidence?.endpointUs, 8_800_000);
assert.match(tailMismatch.corrections[0], /keep_edge 标签与数值不一致/);

const uncertain = parseLunaEndpointResponse({
  summary: '看不清',
  observations: [],
  boundary: {
    timeSec: 1.2, uncertaintySec: [1.0, 1.4], decision: 'uncertain', confidence: 0.2,
    reason: '画面仍被遮挡', beforeEvidence: '', afterEvidence: '', evidenceFrames: ['F000012'],
    riskOfDiscardingFormal: '',
  },
  limitations: [],
}, { edge: 'head', durationUs: 9 * US, frames, intervalsUs: headIntervals });
assert.equal(uncertain.status, 'uncertain');
assert.equal(uncertain.evidence?.endpointUs, null, 'uncertain must never become a default endpoint');

const s03TailRaw = {
  summary: '尾部正式构图持续成立；退出点落在 8.703–8.903 秒之间。',
  observations: [
    {
      startSec: 5.902, endSec: 8.703, state: 'formal',
      motion: '连续稳定的推近，主体和构图清楚成立。',
      evidenceFrames: ['F000354', 'F000360', 'F000390', 'F000420', 'F000456', 'F000492', 'F000522'],
    },
    {
      startSec: 8.703, endSec: 8.903, state: 'uncertain',
      motion: '减速后方向转变，画面仍清楚，无法确认是否已收机。',
      evidenceFrames: ['F000522', 'F000528', 'F000534'],
    },
    {
      startSec: 8.903, endSec: 8.937, state: 'release',
      motion: '末段出现反向位移，更像退出原构图或收机。',
      evidenceFrames: ['F000534', 'F000535'],
    },
  ],
  boundary: {
    timeSec: 8.803,
    uncertaintySec: [8.703, 8.903],
    decision: 'uncertain',
    confidence: 0.68,
    reason: '最后可保留边界位于运动减速和方向转变之间。',
    beforeEvidence: '8.703 秒仍保持清楚的产品展示构图。',
    afterEvidence: '8.903 秒出现疑似反向回摆。',
    evidenceFrames: ['F000522', 'F000528', 'F000534'],
    riskOfDiscardingFormal: '直接取 8.703 秒可能误删正常落幅；保留到 8.903 秒可能带上收机。',
  },
  limitations: ['8.803–8.903 秒之间仅有 0.10 秒采样。'],
};
const s03TailFrames = recordedFrames(
  s03TailRaw.observations.flatMap(item => item.evidenceFrames),
  59.977620290936215,
);
const boundedS03Tail = parseLunaEndpointResponse(s03TailRaw, {
  edge: 'tail',
  durationUs: 8_936_667,
  frames: s03TailFrames,
  intervalsUs: [{ startUs: 5_900_000, endUs: 8_936_667 }],
});
assert.equal(boundedS03Tail.status, 'complete',
  'S03 tail uncertainty bounded by formal and release observations must resolve conservatively');
assert.equal(boundedS03Tail.evidence?.endpointUs, 8_703_000,
  'the tail endpoint must use the exact formal observation end, not boundary.timeSec or the interval midpoint');
assert.equal(boundedS03Tail.evidence?.decision, 'trim');
assert.deepEqual(boundedS03Tail.evidence?.uncertaintyUs, { startUs: 8_703_000, endUs: 8_903_000 });
assert.match(boundedS03Tail.warnings.join('\n'), /保守/);
assert.match(boundedS03Tail.corrections.join('\n'), /8\.703/);

const s03TailWithoutBoundaryPoint = clone(s03TailRaw);
(s03TailWithoutBoundaryPoint.boundary as { timeSec: number | null }).timeSec = null;
const boundedWithoutBoundaryPoint = parseLunaEndpointResponse(s03TailWithoutBoundaryPoint, {
  edge: 'tail',
  durationUs: 8_936_667,
  frames: s03TailFrames,
  intervalsUs: [{ startUs: 5_900_000, endUs: 8_936_667 }],
});
assert.equal(boundedWithoutBoundaryPoint.status, 'complete');
assert.equal(boundedWithoutBoundaryPoint.evidence?.endpointUs, 8_703_000,
  'bounded resolution must use observation times even when the model boundary point is absent');

const s04HeadRaw = {
  summary: '前 0.6 秒调机位，0.9 秒后进入连续正式运动。',
  observations: [
    {
      startSec: 0, endSec: 0.6, state: 'setup',
      motion: '先持续向左移动并明显减速，构图随后进入停顿。',
      evidenceFrames: ['F000006', 'F000012', 'F000018', 'F000024', 'F000030', 'F000036', 'F000042'],
    },
    {
      startSec: 0.6, endSec: 0.9, state: 'uncertain',
      motion: '接近静止后开始向右并放大，可能是调机结束，也可能是正式起幅。',
      evidenceFrames: ['F000048', 'F000054', 'F000060', 'F000066', 'F000072', 'F000078', 'F000084'],
    },
    {
      startSec: 0.9, endSec: 3, state: 'formal',
      motion: '向右并持续推近，方向和速度总体连贯，主体和完整构图成立。',
      evidenceFrames: ['F000090', 'F000096', 'F000102', 'F000108', 'F000114', 'F000120', 'F000126',
        'F000132', 'F000138', 'F000144', 'F000150', 'F000156', 'F000162', 'F000168', 'F000174', 'F000179'],
    },
  ],
  boundary: {
    timeSec: 0.8,
    uncertaintySec: [0.6, 0.9],
    decision: 'uncertain',
    confidence: 0.72,
    reason: '无法由帧间资料精确确定反向运动的意图。',
    beforeEvidence: '前 0.6 秒持续调整构图并接近停住。',
    afterEvidence: '0.9 秒后持续向右移动并推近，构图完整。',
    evidenceFrames: ['F000048', 'F000060', 'F000078', 'F000084', 'F000090', 'F000126'],
    riskOfDiscardingFormal: '后移到 0.9 秒可能丢失自然起幅；从 0 秒保留可能带上调机。',
  },
  limitations: ['帧间资料无法确认反向运动的意图。'],
};
const s04HeadFrames = recordedFrames(
  s04HeadRaw.observations.flatMap(item => item.evidenceFrames),
  59.97060264576188,
);
const boundedS04Head = parseLunaEndpointResponse(s04HeadRaw, {
  edge: 'head',
  durationUs: 6_803_333,
  frames: s04HeadFrames,
  intervalsUs: [{ startUs: 0, endUs: 3_000_000 }],
});
assert.equal(boundedS04Head.status, 'complete',
  'S04 head uncertainty bounded by setup and formal observations must resolve conservatively');
assert.equal(boundedS04Head.evidence?.endpointUs, 900_000,
  'the head endpoint must use the exact formal observation start, not boundary.timeSec or the interval midpoint');
assert.equal(boundedS04Head.evidence?.decision, 'trim');
assert.deepEqual(boundedS04Head.evidence?.uncertaintyUs, { startUs: 600_000, endUs: 900_000 });
assert.match(boundedS04Head.warnings.join('\n'), /保守/);
assert.match(boundedS04Head.corrections.join('\n'), /0\.900/);

const boundedS03TailContext = {
  edge: 'tail' as const,
  durationUs: 8_936_667,
  frames: s03TailFrames,
  intervalsUs: [{ startUs: 5_900_000, endUs: 8_936_667 }],
};
const tailMissingRelease = clone(s03TailRaw);
tailMissingRelease.observations.pop();
const noRelease = parseLunaEndpointResponse(tailMissingRelease, boundedS03TailContext);
assert.equal(noRelease.status, 'complete',
  'tail uncertainty without a release observation resolves at the last clearly formal frame');
assert.equal(noRelease.evidence?.endpointUs, 8_703_000);
assert.equal(noRelease.evidence?.resolution, 'observed_formal_edge');

const tailNonAdjacentFormal = clone(s03TailRaw);
tailNonAdjacentFormal.observations[0].endSec = 8.4;
const nonAdjacentTail = parseLunaEndpointResponse(tailNonAdjacentFormal, boundedS03TailContext);
assert.equal(nonAdjacentTail.status, 'uncertain',
  'tail uncertainty must stay fail-closed when formal does not end at the uncertainty start');
assert.equal(nonAdjacentTail.evidence?.endpointUs, null);

const tailOverlappingObservations = clone(s03TailRaw);
tailOverlappingObservations.observations[0].endSec = 8.9;
const overlappingTail = parseLunaEndpointResponse(tailOverlappingObservations, boundedS03TailContext);
assert.equal(overlappingTail.status, 'uncertain',
  'overlapping observations must not be normalized into a conservative endpoint');
assert.equal(overlappingTail.evidence?.endpointUs, null);

const tailWithoutNearbyBoundaryEvidence = clone(s03TailRaw);
tailWithoutNearbyBoundaryEvidence.boundary.evidenceFrames = ['F000354'];
for (const observation of tailWithoutNearbyBoundaryEvidence.observations) {
  observation.evidenceFrames = ['F000354'];
}
const insufficientTail = parseLunaEndpointResponse(tailWithoutNearbyBoundaryEvidence, {
  ...boundedS03TailContext,
  frames: recordedFrames(['F000354'], 59.977620290936215),
});
assert.equal(insufficientTail.status, 'uncertain',
  'the uncertainty interval needs dense boundary evidence near the transition');
assert.equal(insufficientTail.evidence?.endpointUs, null);

const tailOnlyStartEvidence = clone(s03TailRaw);
tailOnlyStartEvidence.boundary.evidenceFrames = ['F000522'];
for (const observation of tailOnlyStartEvidence.observations) {
  observation.evidenceFrames = ['F000522'];
}
const missingTailEndEvidence = parseLunaEndpointResponse(tailOnlyStartEvidence, {
  ...boundedS03TailContext,
  frames: recordedFrames(['F000522'], 59.977620290936215),
});
assert.equal(missingTailEndEvidence.status, 'complete',
  'a dense frame at the last formal observation can support the more conservative formal-edge fallback');
assert.equal(missingTailEndEvidence.evidence?.endpointUs, 8_703_000);
assert.equal(missingTailEndEvidence.evidence?.resolution, 'observed_formal_edge');

const tailOnlyEndEvidence = clone(s03TailRaw);
tailOnlyEndEvidence.boundary.evidenceFrames = ['F000534'];
for (const observation of tailOnlyEndEvidence.observations) {
  observation.evidenceFrames = ['F000534'];
}
const missingTailStartEvidence = parseLunaEndpointResponse(tailOnlyEndEvidence, {
  ...boundedS03TailContext,
  frames: recordedFrames(['F000534'], 59.977620290936215),
});
assert.equal(missingTailStartEvidence.status, 'uncertain',
  'one dense frame near the uncertainty end cannot evidence the uncertainty start');
assert.equal(missingTailStartEvidence.evidence?.endpointUs, null);

const disjointWindowsRaw = {
  summary: '4.2 到 5.0 秒之间是不确定段。',
  observations: [
    {
      startSec: 3, endSec: 4.2, state: 'formal', motion: '正式展示',
      evidenceFrames: ['F000030', 'F000042'],
    },
    {
      startSec: 4.2, endSec: 5, state: 'uncertain', motion: '开始松手，退出时刻不清楚',
      evidenceFrames: ['F000042', 'F000050'],
    },
    {
      startSec: 5, endSec: 6, state: 'release', motion: '已退出正式构图',
      evidenceFrames: ['F000050', 'F000060'],
    },
  ],
  boundary: {
    timeSec: 4.6, uncertaintySec: [4.2, 5], decision: 'uncertain', confidence: 0.6,
    reason: '退出时刻无法精确确定', beforeEvidence: '4.2 秒前仍正式', afterEvidence: '5 秒后已退出',
    evidenceFrames: ['F000042', 'F000050'], riskOfDiscardingFormal: '',
  },
  limitations: [],
};
const disjointFrames = recordedFrames(
  disjointWindowsRaw.observations.flatMap(item => item.evidenceFrames),
  10,
);
const acceptedInOneWindow = parseLunaEndpointResponse(disjointWindowsRaw, {
  edge: 'tail',
  durationUs: 9 * US,
  frames: disjointFrames,
  intervalsUs: [
    { startUs: 3_900_000, endUs: 5_100_000 },
    { startUs: 7_000_000, endUs: 8_000_000 },
  ],
});
assert.equal(acceptedInOneWindow.status, 'complete',
  'a bounded uncertainty wholly inside one of two disjoint review windows remains reviewable');
assert.equal(acceptedInOneWindow.evidence?.endpointUs, 4_200_000);

const gapSpanningRaw = clone(disjointWindowsRaw);
gapSpanningRaw.observations[0].endSec = 4.1;
gapSpanningRaw.observations[1].startSec = 4.1;
gapSpanningRaw.observations[1].endSec = 5.1;
gapSpanningRaw.observations[1].evidenceFrames = ['F000041', 'F000051'];
gapSpanningRaw.observations[2].startSec = 5.1;
gapSpanningRaw.observations[2].evidenceFrames = ['F000051', 'F000060'];
gapSpanningRaw.boundary.uncertaintySec = [4.1, 5.1];
gapSpanningRaw.boundary.timeSec = 4.6;
gapSpanningRaw.boundary.evidenceFrames = ['F000041', 'F000051'];
const gapSpanningFrames = recordedFrames(
  gapSpanningRaw.observations.flatMap(item => item.evidenceFrames),
  10,
);
const spanningDisjointWindows = parseLunaEndpointResponse(gapSpanningRaw, {
  edge: 'tail',
  durationUs: 9 * US,
  frames: gapSpanningFrames,
  intervalsUs: [
    { startUs: 3_900_000, endUs: 5_000_000 },
    { startUs: 5_200_000, endUs: 6_000_000 },
  ],
});
assert.equal(spanningDisjointWindows.status, 'uncertain',
  'an uncertainty interval spanning the gap between disjoint windows must fail closed');
assert.equal(spanningDisjointWindows.evidence?.endpointUs, null);

const wholeWindowTail = parseLunaEndpointResponse(s03TailRaw, {
  ...boundedS03TailContext,
  intervalsUs: [{ startUs: 8_703_000, endUs: 8_903_000 }],
});
assert.equal(wholeWindowTail.status, 'uncertain',
  'uncertainty covering the whole inspected window must stay fail-closed');
assert.equal(wholeWindowTail.evidence?.endpointUs, null);

const reversedTailUncertainty = clone(s03TailRaw);
reversedTailUncertainty.boundary.uncertaintySec = [8.903, 8.703];
const reversedTail = parseLunaEndpointResponse(reversedTailUncertainty, boundedS03TailContext);
assert.equal(reversedTail.status, 'failed');
assert.equal(reversedTail.evidence?.endpointUs ?? null, null);
assert.match(reversedTail.failure?.message ?? '', /下界 8\.903 秒晚于上界 8\.703 秒/);

const boundedS04HeadContext = {
  edge: 'head' as const,
  durationUs: 6_803_333,
  frames: s04HeadFrames,
  intervalsUs: [{ startUs: 0, endUs: 3_000_000 }],
};
const headMissingSetup = clone(s04HeadRaw);
headMissingSetup.observations.shift();
const noSetup = parseLunaEndpointResponse(headMissingSetup, boundedS04HeadContext);
assert.equal(noSetup.status, 'uncertain',
  'head uncertainty must stay fail-closed when the setup state before the interval is absent');
assert.equal(noSetup.evidence?.endpointUs, null);

const headWrongAdjacentState = clone(s04HeadRaw);
headWrongAdjacentState.observations[0].state = 'formal';
const wrongHeadState = parseLunaEndpointResponse(headWrongAdjacentState, boundedS04HeadContext);
assert.equal(wrongHeadState.status, 'uncertain',
  'a formal state before head uncertainty is not the setup evidence required for a conservative start');
assert.equal(wrongHeadState.evidence?.endpointUs, null);

const invalidEvidence = parseLunaEndpointResponse({
  summary: '引用不存在的图',
  observations: [],
  boundary: {
    timeSec: 1.2, uncertaintySec: [1.0, 1.4], decision: 'trim', confidence: 0.8,
    reason: '测试', beforeEvidence: '之前', afterEvidence: '之后', evidenceFrames: ['F999999'],
    riskOfDiscardingFormal: '',
  },
  limitations: [],
}, { edge: 'head', durationUs: 9 * US, frames, intervalsUs: headIntervals });
assert.equal(invalidEvidence.status, 'failed');
assert.equal(invalidEvidence.failure?.code, 'invalid_evidence');

const contextOnlyFrames = frames.map(frame => ({ ...frame, contextOnly: true }));
const onlyContext = parseLunaEndpointResponse({
  summary: '只有全片参照',
  observations: [],
  boundary: {
    timeSec: 1.2, uncertaintySec: [1.0, 1.4], decision: 'keep_edge', confidence: 0.8,
    reason: '测试', beforeEvidence: '之前', afterEvidence: '之后', evidenceFrames: ['F000012'],
    riskOfDiscardingFormal: '',
  },
  limitations: [],
}, { edge: 'head', durationUs: 9 * US, frames: contextOnlyFrames, intervalsUs: headIntervals });
assert.equal(onlyContext.status, 'uncertain');
assert.match(onlyContext.warnings[0], /contextOnly/);

const outsideWindow = parseLunaEndpointResponse({
  summary: '时间越窗',
  observations: [],
  boundary: {
    timeSec: 5, uncertaintySec: [4.9, 5.1], decision: 'trim', confidence: 0.8,
    reason: '测试', beforeEvidence: '之前', afterEvidence: '之后', evidenceFrames: ['F000012'],
    riskOfDiscardingFormal: '',
  },
  limitations: [],
}, { edge: 'head', durationUs: 9 * US, frames, intervalsUs: headIntervals });
assert.equal(outsideWindow.status, 'failed');
assert.equal(outsideWindow.failure?.code, 'invalid_time');
assert.match(outsideWindow.failure?.message ?? '', /返回 \[4\.900, 5\.100\] 秒.*窗口 \[0\.000, 3\.000\] 秒/);

const headTrimRaw = {
  summary: '入点在 1.2 秒',
  observations: [{
    startSec: 1.2, endSec: 2, state: 'formal', motion: '构图建立',
    evidenceFrames: ['F000012', 'F000020'],
  }],
  boundary: {
    timeSec: 1.2, uncertaintySec: [1.1, 1.3], decision: 'trim', confidence: 0.8,
    reason: '1.2 秒前仍在调机位', beforeEvidence: '首段画面水平线在调整',
    afterEvidence: '1.2 秒后构图稳定', evidenceFrames: ['F000012', 'F000013'],
    riskOfDiscardingFormal: '过早会丢正式起幅',
  },
  limitations: [],
};
const headTrimContext = { edge: 'head' as const, durationUs: 9 * US, frames, intervalsUs: headIntervals };
const headTrim = parseLunaEndpointResponse(headTrimRaw, headTrimContext);
assert.equal(headTrim.status, 'complete');
assert.equal(headTrim.evidence?.endpointUs, 1_200_000,
  'a valid head review must be able to return a non-zero in-point (T02)');
for (const uncertaintySec of [['1.1', '1.3'], { startSec: 1.1, endSec: 1.3 }]) {
  const parsed = parseLunaEndpointResponse({ ...headTrimRaw, boundary: { ...headTrimRaw.boundary, uncertaintySec } }, headTrimContext);
  assert.deepEqual(parsed.evidence?.uncertaintyUs, headTrim.evidence?.uncertaintyUs);
  assert.equal(parsed.evidence?.endpointUs, headTrim.evidence?.endpointUs);
}
const malformedHead = parseLunaEndpointResponse({ ...headTrimRaw,
  boundary: { ...headTrimRaw.boundary, uncertaintySec: ['', '1.3'] } }, headTrimContext);
assert.equal(malformedHead.status, 'failed');
assert.match(malformedHead.failure?.message ?? '', /上下界须为有效秒数/);

console.log('luna boundary contract: isolated prompts and fail-closed parsing passed');
