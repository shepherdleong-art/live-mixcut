import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LUNA08_FROZEN_REPLAY_PATH,
  replayLuna08FrozenSamples,
} from './luna-08-replay.ts';

assert.equal(fs.existsSync(LUNA08_FROZEN_REPLAY_PATH), true,
  `missing frozen replay input: ${LUNA08_FROZEN_REPLAY_PATH}`);

const result = replayLuna08FrozenSamples(JSON.parse(
  fs.readFileSync(LUNA08_FROZEN_REPLAY_PATH, 'utf8'),
));

assert.equal(result.samples.length, 7);
assert.deepEqual(result.samples.map(item => item.sampleId), [
  'S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07',
]);
assert.deepEqual(result.samples.map(item => item.finalRangeUs), [
  { startUs: 1_000_000, endUs: 6_800_000 },
  { startUs: 1_000_000, endUs: 6_550_000 },
  { startUs: 1_000_000, endUs: 7_800_000 },
  { startUs: 1_000_000, endUs: 5_500_000 },
  { startUs: 2_210_000, endUs: 6_310_000 },
  { startUs: 1_960_000, endUs: 5_120_000 },
  { startUs: 1_340_000, endUs: 5_400_000 },
]);
assert.deepEqual(result.samples.map(item => item.renderRangeUs), [
  { startUs: 1_000_000, endUs: 6_800_000 },
  { startUs: 1_000_000, endUs: 6_520_000 },
  { startUs: 1_000_000, endUs: 7_800_000 },
  { startUs: 1_000_000, endUs: 5_480_000 },
  { startUs: 2_240_000, endUs: 6_280_000 },
  { startUs: 1_960_000, endUs: 5_120_000 },
  { startUs: 1_360_000, endUs: 5_400_000 },
]);
assert.deepEqual(result.samples.map(item => item.fullOutputFrames), [
  145, 138, 170, 112, 101, 79, 101,
]);
assert.deepEqual(result.samples.map(item => item.route), [
  'non_speech_visual_inset',
  'non_speech_visual_inset',
  'non_speech_visual_inset',
  'non_speech_visual_inset',
  'speech_asr',
  'speech_asr',
  'speech_asr',
]);
assert.equal(result.modelCalls, 0);
assert.equal(result.transcriptionCalls, 0);

console.log('luna 08 deterministic replay: S01-S07 exact and render ranges passed');
