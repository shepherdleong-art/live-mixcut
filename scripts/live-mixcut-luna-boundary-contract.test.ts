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
assert.equal(LUNA_ENDPOINT_PROMPT_METHOD, 'luna-edge-prompt/2');
assert.equal(LUNA_PARSER_METHOD, 'luna-boundary-parser/2');

const tailPrompt = buildLunaEndpointPrompt({
  edge: 'tail',
  durationUs: 9 * US,
  intervalsUs: tailIntervals,
  frames: [tailContext, ...tailFrames],
  motion,
  speechReference: speech,
});
assert.doesNotMatch(tailPrompt, /入点：/, 'tail request must not include the other endpoint prompt');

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

const headTrim = parseLunaEndpointResponse({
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
}, { edge: 'head', durationUs: 9 * US, frames, intervalsUs: headIntervals });
assert.equal(headTrim.status, 'complete');
assert.equal(headTrim.evidence?.endpointUs, 1_200_000,
  'a valid head review must be able to return a non-zero in-point (T02)');

console.log('luna boundary contract: isolated prompts and fail-closed parsing passed');
