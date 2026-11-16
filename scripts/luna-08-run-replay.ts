import fs from 'node:fs';
import path from 'node:path';
import {
  LUNA08_FROZEN_REPLAY_PATH,
  replayLuna08FrozenSamples,
  type FrozenLuna08ReplayInput,
} from './luna-08-replay.ts';

const evidenceRoot = path.dirname(path.dirname(LUNA08_FROZEN_REPLAY_PATH));
const frozen = JSON.parse(fs.readFileSync(LUNA08_FROZEN_REPLAY_PATH, 'utf8')) as FrozenLuna08ReplayInput;
const references = JSON.parse(fs.readFileSync(
  path.join(evidenceRoot, 'frozen/references.frozen.json'), 'utf8',
)) as {
  samples: Record<string, { humanRange: { inUs: number; outUs: number } | null }>;
};
const result = replayLuna08FrozenSamples(frozen);

function deltas(actual: { startUs: number; endUs: number }, human: { inUs: number; outUs: number }) {
  const inSignedErrorSec = (actual.startUs - human.inUs) / 1_000_000;
  const outSignedErrorSec = (actual.endUs - human.outUs) / 1_000_000;
  return {
    inSignedErrorSec,
    outSignedErrorSec,
    inAbsoluteErrorSec: Math.abs(inSignedErrorSec),
    outAbsoluteErrorSec: Math.abs(outSignedErrorSec),
    endpointMeanAbsoluteErrorSec: (Math.abs(inSignedErrorSec) + Math.abs(outSignedErrorSec)) / 2,
    headResidueSec: Math.max(0, human.inUs - actual.startUs) / 1_000_000,
    tailResidueSec: Math.max(0, actual.endUs - human.outUs) / 1_000_000,
    falseHeadTrimSec: Math.max(0, actual.startUs - human.inUs) / 1_000_000,
    falseTailTrimSec: Math.max(0, human.outUs - actual.endUs) / 1_000_000,
  };
}

const rows = result.samples.map(sample => {
  const human = references.samples[sample.sampleId]?.humanRange ?? null;
  const basis = {
    defaultTrim: { startUs: 1_000_000, endUs: frozen.samples.find(item => item.sampleId === sample.sampleId)!.durationUs - 1_000_000 },
    coarse: frozen.samples.find(item => item.sampleId === sample.sampleId)!.coarseRangeUs,
    reviewed: sample.reviewedRangeUs,
    final: sample.finalRangeUs,
    render: sample.renderRangeUs,
  };
  return {
    sampleId: sample.sampleId,
    route: sample.route,
    exactRangeUs: sample.finalRangeUs,
    renderRangeUs: sample.renderRangeUs,
    fullOutputFrames: sample.fullOutputFrames,
    humanReference: human,
    manualAdjustmentsApplied: 0,
    metrics: human ? Object.fromEntries(Object.entries(basis).map(([name, range]) => [
      name, range ? deltas(range, human) : null,
    ])) : null,
    warnings: sample.warnings,
    exactMatchesFrozen: sample.exactMatchesFrozen,
    renderMatchesFrozen: sample.renderMatchesFrozen,
    frameCountMatchesFrozen: sample.frameCountMatchesFrozen,
    routeMatchesFrozen: sample.routeMatchesFrozen,
  };
});

fs.mkdirSync(path.join(evidenceRoot, 'replay'), { recursive: true });
fs.writeFileSync(path.join(evidenceRoot, 'replay/results.json'), `${JSON.stringify({
  ...result,
  generatedAt: new Date().toISOString(),
  newInferenceCalls: 0,
  humanReferencesUsedForDecision: 0,
  humanReferencesUsedForScoringOnly: rows.filter(row => row.humanReference).length,
  rows,
}, null, 2)}\n`, 'utf8');

const csvHeaders = [
  'sampleId', 'route', 'exactInSec', 'exactOutSec', 'renderInSec', 'renderOutSec',
  'fullOutputFrames', 'humanInSec', 'humanOutSec', 'manualAdjustmentsApplied',
  'inSignedErrorSec', 'outSignedErrorSec', 'inAbsoluteErrorSec', 'outAbsoluteErrorSec',
  'endpointMeanAbsoluteErrorSec', 'headResidueSec', 'tailResidueSec',
  'falseHeadTrimSec', 'falseTailTrimSec',
  'defaultTrimEndpointMAE', 'coarseEndpointMAE', 'reviewedEndpointMAE',
];
const sec = (us: number) => (us / 1_000_000).toFixed(6);
const csvRows = rows.map(row => {
  const metric = row.metrics?.final ?? null;
  return [
    row.sampleId,
    row.route,
    sec(row.exactRangeUs.startUs),
    sec(row.exactRangeUs.endUs),
    sec(row.renderRangeUs.startUs),
    sec(row.renderRangeUs.endUs),
    row.fullOutputFrames,
    row.humanReference ? sec(row.humanReference.inUs) : '',
    row.humanReference ? sec(row.humanReference.outUs) : '',
    row.manualAdjustmentsApplied,
    metric?.inSignedErrorSec.toFixed(6) ?? '',
    metric?.outSignedErrorSec.toFixed(6) ?? '',
    metric?.inAbsoluteErrorSec.toFixed(6) ?? '',
    metric?.outAbsoluteErrorSec.toFixed(6) ?? '',
    metric?.endpointMeanAbsoluteErrorSec.toFixed(6) ?? '',
    metric?.headResidueSec.toFixed(6) ?? '',
    metric?.tailResidueSec.toFixed(6) ?? '',
    metric?.falseHeadTrimSec.toFixed(6) ?? '',
    metric?.falseTailTrimSec.toFixed(6) ?? '',
    row.metrics?.defaultTrim?.endpointMeanAbsoluteErrorSec.toFixed(6) ?? '',
    row.metrics?.coarse?.endpointMeanAbsoluteErrorSec.toFixed(6) ?? '',
    row.metrics?.reviewed?.endpointMeanAbsoluteErrorSec.toFixed(6) ?? '',
  ];
});
fs.writeFileSync(path.join(evidenceRoot, 'replay/metrics.csv'),
  `${[csvHeaders, ...csvRows].map(row => row.join(',')).join('\n')}\n`, 'utf8');

console.log(JSON.stringify({
  samples: result.samples.map(sample => ({
    sampleId: sample.sampleId,
    exactRangeUs: sample.finalRangeUs,
    renderRangeUs: sample.renderRangeUs,
    fullOutputFrames: sample.fullOutputFrames,
  })),
  output: path.join(evidenceRoot, 'replay/results.json'),
}, null, 2));
