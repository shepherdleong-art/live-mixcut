import assert from 'node:assert/strict';
import {
  lunaBoundaryReviewIntervals,
  lunaCoarseSamples,
  lunaReviewFrameSelection,
  type LunaPreparedFrame,
} from '../lib/media-core/luna-boundary/sampling.ts';

const US = 1_000_000;

function frames(fromUs: number, toUs: number, fps: number, offsetUs = 0): LunaPreparedFrame[] {
  const stepUs = US / fps;
  const output: LunaPreparedFrame[] = [];
  for (let timeUs = fromUs, index = 0; timeUs < toUs; timeUs += stepUs, index += 1) {
    output.push({
      sourceIndex: index + Math.round(offsetUs / stepUs),
      frameId: `F${index + Math.round(offsetUs / stepUs)}`,
      timeUs: Math.round(timeUs),
      sourcePtsUs: Math.round(timeUs + 7_000_000),
    });
  }
  return output;
}

const coarse = lunaCoarseSamples(frames(0, 12_500_000, 25), 12_500_000);
assert.equal(coarse.length, 50, '4 fps must fit the documented 50-image request size at 12.5s');
assert.equal(coarse[0].timeUs, 0, 'coarse sampling must include the first real frame');
assert.equal(coarse.at(-1)!.timeUs, 12_480_000, 'coarse sampling must end on the real final frame');
assert(coarse.every((frame, index) => index === 0 || frame.timeUs > coarse[index - 1].timeUs),
  'coarse sampling must never duplicate a frame to fill the cadence');

const overOneRequest = lunaCoarseSamples(frames(0, 12_600_000, 25), 12_600_000);
assert.equal(overOneRequest.length, 51, 'sampling covers the full clip beyond one request');
assert.equal(overOneRequest.at(-1)?.timeUs, 12_560_000);

const head = lunaBoundaryReviewIntervals(12 * US, 6 * US, 'head');
assert.deepEqual(head, [
  { startUs: 0, endUs: 3 * US },
  { startUs: 4_500_000, endUs: 7_500_000 },
], 'head review must union the first three seconds with candidate ±1.5 seconds');

const tail = lunaBoundaryReviewIntervals(12 * US, 6 * US, 'tail');
assert.deepEqual(tail, [
  { startUs: 4_500_000, endUs: 7_500_000 },
  { startUs: 9 * US, endUs: 12 * US },
], 'tail review must union the final three seconds with candidate ±1.5 seconds');

const overlappingHead = lunaBoundaryReviewIntervals(12 * US, 1 * US, 'head');
assert.deepEqual(overlappingHead, [{ startUs: 0, endUs: 3 * US }],
  'touching or overlapping review intervals must be merged');

const dense = frames(0, 12 * US, 10);
const review = lunaReviewFrameSelection({
  denseFrames: dense,
  coarseFrames: frames(0, 12 * US, 4),
  durationUs: 12 * US,
  intervals: [
    { startUs: 0, endUs: 3 * US },
    { startUs: 4_500_000, endUs: 7_500_000 },
  ],
});
assert.deepEqual(review.intervals, [
  { startUs: 0, endUs: 3 * US },
  { startUs: 4_500_000, endUs: 7_500_000 },
]);
assert.equal(review.denseFrames.filter(frame => frame.timeUs < 3 * US).length, 30,
  'dense review samples use the real 10 fps source times');
assert.equal(review.denseFrames.filter(frame => frame.timeUs >= 4_500_000).length, 30);
assert.deepEqual(review.anchors.map(frame => frame.timeUs), [4_000_000, 8_000_000],
  '33/50/67 percent context anchors come from the nearest coarse frame and skip dense overlap');
assert(review.anchors.every(frame => frame.contextOnly), 'context anchors must never be boundary evidence');
assert.deepEqual(review.frames.map(frame => frame.timeUs),
  [...new Set(review.frames.map(frame => frame.timeUs))].sort((left, right) => left - right),
  'review images must be time-ordered and de-duplicated');

const longSourceDuration = 11_171_667;
const longSourceFrames = frames(0, longSourceDuration, 60);
const paddedReview = lunaReviewFrameSelection({
  denseFrames: longSourceFrames,
  coarseFrames: frames(0, longSourceDuration, 4),
  durationUs: longSourceDuration,
  intervals: lunaBoundaryReviewIntervals(longSourceDuration, 5_250_000, 'tail'),
});
assert(paddedReview.frames.length > 60, 'the default windows reproduce the real image budget failure');
const preciseIntervals = lunaBoundaryReviewIntervals(longSourceDuration, 5_250_000, 'tail', false);
assert.deepEqual(preciseIntervals, [
  { startUs: 3_750_000, endUs: 6_750_000 },
  { startUs: 8_171_667, endUs: longSourceDuration },
]);
const preciseReview = lunaReviewFrameSelection({
  denseFrames: longSourceFrames, coarseFrames: frames(0, longSourceDuration, 4),
  durationUs: longSourceDuration, intervals: preciseIntervals, exactWindows: true,
});
assert.equal(preciseReview.frames.length, 60);
assert.equal(preciseReview.anchors.length, 0);
for (const window of preciseIntervals) {
  const inWindow = (frame: LunaPreparedFrame) => frame.timeUs >= window.startUs && frame.timeUs < window.endUs;
  const samples = preciseReview.frames.filter(inWindow);
  const source = longSourceFrames.filter(inWindow);
  assert.equal(samples.length, 30);
  assert.equal(samples[0].frameId, source[0].frameId);
  assert.equal(samples.at(-1)?.frameId, source.at(-1)?.frameId);
  assert(samples.every((frame, index) => index === 0 || frame.timeUs - samples[index - 1].timeUs <= 120_000));
}

const vfrFrames: LunaPreparedFrame[] = [
  { sourceIndex: 10, frameId: 'V10', timeUs: 0, sourcePtsUs: 4_000_000 },
  { sourceIndex: 11, frameId: 'V11', timeUs: 70_000, sourcePtsUs: 4_070_000 },
  { sourceIndex: 12, frameId: 'V12', timeUs: 190_000, sourcePtsUs: 4_190_000 },
  { sourceIndex: 13, frameId: 'V13', timeUs: 400_000, sourcePtsUs: 4_400_000 },
];
const vfrSamples = lunaCoarseSamples(vfrFrames, 650_000);
assert.deepEqual(vfrSamples.map(frame => frame.timeUs), [0, 190_000, 400_000],
  'VFR sampling must preserve real source PTS and collapse duplicate grid picks');
assert.deepEqual(vfrSamples.map(frame => frame.sourcePtsUs), [4_000_000, 4_190_000, 4_400_000]);

console.log('luna boundary sampling: cadence, windows, context, VFR and capacity passed');
