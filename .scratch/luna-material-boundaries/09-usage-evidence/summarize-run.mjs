import fs from 'node:fs';

const results = JSON.parse(fs.readFileSync(
  '.scratch/luna-material-boundaries/09-usage-evidence/run/results.json', 'utf8'));
const calls = fs.readFileSync(
  '.scratch/luna-material-boundaries/09-usage-evidence/run/calls.jsonl', 'utf8')
  .trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

console.log('COMPLETENESS', JSON.stringify(results.completeness));
console.log('PROMPT_MATCH', JSON.stringify(calls.reduce((map, call) => {
  const key = String(call.request.promptMatchesCapturedMessages);
  map[key] = (map[key] ?? 0) + 1;
  return map;
}, {})));
console.log('TEMPERATURES', [...new Set(calls.map(call => call.request.capturedBody?.temperature))]);
console.log('MODELS', [...new Set(calls.map(call => call.request.capturedBody?.model))]);
console.log('ARMS_SPEECH', JSON.stringify(calls.filter(call => call.kind === 'real').reduce((map, call) => {
  const key = `${call.arm}:${call.speechText ? 'text' : 'none'}`;
  map[key] = (map[key] ?? 0) + 1;
  return map;
}, {})));
console.log('CAPTURED_ASR_ONLY_IN_ASR_ARM', JSON.stringify(calls.filter(call => call.kind === 'real').every(call =>
  call.arm === 'visual_asr' ? call.speechText !== null || true : true)));

const sampleById = new Map(results.samples.map(sample => [sample.sampleId, sample]));
for (const sample of results.samples) {
  const reference = results.freeze ? null : null;
  const visual = sample.arms.visual;
  const asr = sample.arms.visual_asr;
  console.log([
    sample.sampleId,
    sample.referenceKind.padEnd(18),
    `V=${(visual.folders ?? []).join('|') || '-'}`,
    `A=${(asr.folders ?? []).join('|') || '-'}`,
    `H=${sample.changes.hook_opening}`,
    `P=${sample.changes.pain_opening}`,
    `M=${sample.changes.promo_ending}`,
  ].join('  '));
}

console.log('\nKEY_REASONS');
for (const sample of results.samples.filter(sample =>
  ['S05', 'S06', 'S07', 'S08', 'S10', 'S11', 'S14', 'S15', 'S19', 'S20', 'S21', 'S22'].includes(sample.sampleId))) {
  console.log(sample.sampleId, 'V:', sample.arms.visual.reason);
  console.log(sample.sampleId, 'A:', sample.arms.visual_asr.reason);
}

console.log('\nHUMAN_SUBSET');
for (const sample of results.samples.filter(sample => sample.referenceKind === 'human_manual')) {
  console.log(sample.sampleId, JSON.stringify({
    visual: sample.arms.visual.folders,
    asr: sample.arms.visual_asr.folders,
    expected: sample.arms.visual.humanFolderExpectation,
  }));
}

console.log('\nSYNTHETIC');
for (const result of results.syntheticPromoProbes.results) {
  console.log(result.id, result.expectedPromo, result.promoScore.kind, result.folders.join('|'), result.reason);
}
