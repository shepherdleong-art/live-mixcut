import assert from 'node:assert/strict';
import {
  aggregateLabelScores,
  buildArmInput,
  classifyLabelChange,
  normalizeFolderPrediction,
  sanitizeProviderRequest,
  scoreFolderLabel,
} from './luna-09-usage-evidence-lib.ts';

const sample = {
  sampleId: 'S05',
  speech: { status: 'transcribed', actualCleanedText: '这沙发啊看着像一万块的其实你猜多少钱' },
};

assert.deepEqual(buildArmInput(sample, 'visual'), { sampleId: 'S05', arm: 'visual', speechText: null });
assert.deepEqual(buildArmInput(sample, 'visual_asr'), {
  sampleId: 'S05', arm: 'visual_asr', speechText: '这沙发啊看着像一万块的其实你猜多少钱',
});
assert.deepEqual(buildArmInput({ ...sample, speech: { status: 'no_speech', actualCleanedText: null } }, 'visual_asr'), {
  sampleId: 'S05', arm: 'visual_asr', speechText: null,
});

assert.equal(scoreFolderLabel('yes', [], 'hook_opening').kind, 'miss');
assert.equal(scoreFolderLabel('yes', ['hook_opening'], 'hook_opening').kind, 'hit');
assert.equal(scoreFolderLabel('no', ['promo_ending'], 'promo_ending').kind, 'false_positive');
assert.equal(scoreFolderLabel('no', [], 'promo_ending').kind, 'true_negative');
assert.equal(scoreFolderLabel(null, ['promo_ending'], 'promo_ending').kind, 'excluded');
// @ts-expect-error exercise the runtime guard for a malformed reference
assert.equal(scoreFolderLabel('maybe', [], 'promo_ending').kind, 'invalid_reference');

const aggregate = aggregateLabelScores([
  { kind: 'hit' },
  { kind: 'miss' },
  { kind: 'false_positive' },
  { kind: 'true_negative' },
  { kind: 'excluded' },
  { kind: 'invalid_reference' },
]);
assert.deepEqual(aggregate, {
  positives: 2, hits: 1, misses: 1, negatives: 2, falsePositives: 1, trueNegatives: 1,
  excluded: 1, invalidReferences: 1, recall: 0.5, falsePositiveRate: 0.5,
});
assert.equal(aggregateLabelScores([]).recall, null);
assert.equal(aggregateLabelScores([]).falsePositiveRate, null);

assert.deepEqual(normalizeFolderPrediction(['hook_opening', 'bogus', 'hook_opening']), {
  status: 'assigned', folders: ['hook_opening'], rejected: ['bogus'], ok: true,
});
assert.deepEqual(normalizeFolderPrediction([]), {
  status: 'empty', folders: [], rejected: [], ok: true,
});
assert.deepEqual(normalizeFolderPrediction('hook_opening'), {
  status: 'invalid', folders: [], rejected: [], ok: false,
});

assert.deepEqual(sanitizeProviderRequest({
  model: 'GPT-5-6-Luna-Standard',
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
  temperature: 0.1,
  max_tokens: 1024,
  stream: false,
  headers: { Authorization: 'secret' },
  apiKey: 'secret',
}), {
  model: 'GPT-5-6-Luna-Standard',
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
  temperature: 0.1,
  max_tokens: 1024,
  stream: false,
});

assert.equal(classifyLabelChange('yes', false, true), 'gained_correct');
assert.equal(classifyLabelChange('yes', true, false), 'lost_correct');
assert.equal(classifyLabelChange('yes', false, false), 'unchanged_miss');
assert.equal(classifyLabelChange('no', false, true), 'false_positive_added');
assert.equal(classifyLabelChange('no', true, false), 'false_positive_removed');
assert.equal(classifyLabelChange('no', false, false), 'unchanged_correct');
assert.equal(classifyLabelChange(null, false, true), 'excluded_changed');
assert.equal(classifyLabelChange(null, true, true), 'excluded_unchanged');

console.log('luna-09 usage evidence lib: all assertions passed');
