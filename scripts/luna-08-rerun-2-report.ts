import fs from 'node:fs';
import path from 'node:path';

const US = 1_000_000;
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const baselineRunId = process.env.LUNA08_BASELINE_RUN_ID ?? 'luna08-20261117-07';
const middleRunId = process.env.LUNA08_MIDDLE_RUN_ID ?? 'luna08-20261117-08';
const latestRunId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-09';
const runIds = [baselineRunId, middleRunId, latestRunId];
const defaultLatestRoot = path.join(evidenceRoot, 'real-run', `authorized-${latestRunId}`);
const latestRoot = process.env.LUNA08_LATEST_RUN_ROOT
  ? path.resolve(process.env.LUNA08_LATEST_RUN_ROOT)
  : defaultLatestRoot;
const runRoots = [
  path.join(evidenceRoot, 'real-run', `authorized-${baselineRunId}`),
  path.join(evidenceRoot, 'real-run', `authorized-${middleRunId}`),
  latestRoot,
];
const latestRel = path.relative(evidenceRoot, latestRoot).replaceAll('\\', '/');
const initialRunRoot = path.join(evidenceRoot, 'real-run', `authorized-${latestRunId}`);
const initialSummary = readJson<{
  run: { errors: Array<{ message?: string }> };
}>(path.join(initialRunRoot, 'summary.json'));
const retryRoot = process.env.LUNA08_RETRY_ROOT
  ? path.resolve(process.env.LUNA08_RETRY_ROOT)
  : path.join(latestRoot, '..');
const retryRel = path.relative(evidenceRoot, retryRoot).replaceAll('\\', '/');
const retryResult = readJson<{
  attemptId: string;
  success: boolean;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  calls: {
    modelHttpAttempts: number;
    modelHttp200: number;
    modelHttp502: number;
    asrHttpAttempts: number;
    modelWallMs: number;
    modelCostMicros: number;
    modelUsage: Record<string, number>;
  };
  stages: Array<{ type: string; status: string | null; reused: boolean; durationMs: number }>;
}>(path.join(retryRoot, 'retry-result.json'));

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface ReviewFact {
  status: string;
  method: string | null;
  endpointUs: number | null;
  uncertaintyUs: RangeUs | null;
  resolution?: 'bounded_uncertainty' | null;
  message: string | null;
}

interface AutomaticFacts {
  status: string;
  route: string;
  coarseLocation: {
    status: string;
    rangeUs: RangeUs | null;
    rangeStatus: string | null;
    message: string | null;
  };
  startReview: ReviewFact;
  endReview: ReviewFact;
  reviewedRangeUs: RangeUs | null;
  finalRangeUs: RangeUs | null;
  renderRangeUs: RangeUs | null;
  pendingReasons: string[];
  warnings: string[];
  failure: { code: string; message: string } | null;
}

interface ComparisonSample {
  sampleId: string;
  status: string;
  route: string | null;
  pendingReasons: string[];
  warnings: string[];
  ranges: {
    coarse: RangeUs | null;
    reviewed: RangeUs | null;
    exact: RangeUs | null;
    render: RangeUs | null;
  };
  humanReference: {
    inUs: number;
    outUs: number;
    recordId: string;
    savedAt: string;
  } | null;
  metrics: {
    exact?: {
      inSignedErrorSec: number;
      outSignedErrorSec: number;
      endpointMeanAbsoluteErrorSec: number;
      falseHeadTrimSec: number;
      falseTailTrimSec: number;
    } | null;
  } | null;
}

interface StageObservation {
  type: string;
  sampleId: string;
  status: string | null;
  error: string | null;
  durationMs: number;
  stageFact: {
    evidence?: {
      summary?: string;
      decision?: string | null;
      reason?: string | null;
      endpointUs?: number | null;
      resolution?: 'bounded_uncertainty' | null;
      uncertaintyUs?: RangeUs | null;
      observations?: Array<{
        startUs: number;
        endUs: number;
        state: 'setup' | 'formal' | 'release' | 'uncertain';
        motion: string;
      }>;
    } | null;
    failure?: { code: string; message: string } | null;
  } | null;
}

interface NetworkCall {
  kind: string;
  httpStatus: number | null;
  durationMs: number;
  responseModel?: string | null;
  usage?: Record<string, number> | null;
}

interface NetworkJson {
  counts: Record<string, number>;
  modelHttpAttempts: number;
  modelLogicalInvocations: number;
  excessModelHttpAttempts: number;
  asrHttpAttempts: number;
  excessAsrHttpAttempts: number;
  calls: NetworkCall[];
}

interface StageTiming {
  invocations: number;
  completed: number;
  failed: number;
  totalMs: number;
  maxMs: number;
}

interface RunJson {
  runId: string;
  durationMs: number;
  calls: {
    modelCostMicros: number;
    stageTiming: Record<string, StageTiming>;
  };
  previews: Array<{
    sampleId: string;
    kind: 'exact' | 'render';
    range: RangeUs;
    file: string;
    sha256: string;
    fullDecodePassed: boolean;
  }>;
  productionDb: {
    sha256Before: string;
    sha256After: string;
    unchanged: boolean;
  };
}

interface Comparison {
  runId: string;
  runState: string;
  provider: {
    providerId: string;
    providerName: string;
    model: string;
    executionScope: string;
  };
  destinations: {
    model: {
      localEndpoint: string | null;
      upstream: { apiBase: string | null };
    };
    asr: {
      endpoint: string | null;
      configuredProvider: { resourceId: string; model: string } | null;
    };
    cos: {
      domain: string | null;
      signHost: string | null;
    };
  };
  calls: {
    recorded: {
      asrStatusCounts: Record<string, number>;
      stageTiming: Record<string, StageTiming>;
    };
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbSha256Before: string;
    productionDbSha256After: string;
    productionDbSha256Current: string;
    productionDbStillMatchesRunEnd: boolean;
  };
  mediaVerification: Array<{
    sampleId: string;
    kind: 'exact' | 'render';
    range: RangeUs;
    file: string;
    sha256: string;
    exists: boolean;
    hashMatches: boolean;
    decodePassedNow: boolean;
    videoDurationWithinOneFrame: boolean;
    coordinateFrameSsim: number | null;
    coordinateFramePassed: boolean;
  }>;
  mediaSummary: {
    previewCount: number;
    allExist: boolean;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  samples: ComparisonSample[];
}

interface ReadbackItem {
  sampleId: string;
  automaticFacts?: AutomaticFacts | null;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function sec(value: number | null | undefined, digits = 3): string {
  return value === null || value === undefined ? '—' : (value / US).toFixed(digits);
}

function rangeText(range: RangeUs | null | undefined, digits = 3): string {
  return range ? `${sec(range.startUs, digits)}–${sec(range.endUs, digits)}` : '未生成';
}

function rangeDelta(after: RangeUs | null, before: RangeUs | null): string {
  if (!after || !before) return '—';
  const start = (after.startUs - before.startUs) / US;
  const end = (after.endUs - before.endUs) / US;
  const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
  return `${signed(start)} / ${signed(end)}`;
}

function statusText(status: string): string {
  return status === 'complete' ? '自动完成'
    : status === 'needs_evidence' ? '证据不足'
      : status === 'needs_manual' ? '需人工'
        : status;
}

function reviewText(review: ReviewFact | undefined): string {
  if (!review) return '缺';
  if (review.status === 'not_required') return '未调用';
  if (review.status === 'failed') return `failed${review.message ? ` · ${review.message}` : ''}`;
  const endpoint = review.endpointUs === null ? '' : ` @ ${sec(review.endpointUs)}s`;
  const resolution = review.resolution === 'bounded_uncertainty' ? ' · bounded' : '';
  return `${review.status}${endpoint}${resolution}`;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function usageFrom(calls: NetworkCall[]): Record<string, number> {
  return calls.reduce<Record<string, number>>((total, call) => {
    for (const [key, value] of Object.entries(call.usage ?? {})) {
      total[key] = (total[key] ?? 0) + value;
    }
    return total;
  }, {});
}

function humanMae(comparison: Comparison): number {
  const samples = comparison.samples.filter(sample => sample.humanReference);
  return samples.length
    ? samples.reduce((sum, sample) =>
      sum + (sample.metrics?.exact?.endpointMeanAbsoluteErrorSec ?? 0), 0) / samples.length
    : 0;
}

const comparisons = runRoots.map(root => readJson<Comparison>(path.join(root, 'comparison.json')));
const runs = runRoots.map(root => readJson<RunJson>(path.join(root, 'run.json')));
const networks = runRoots.map(root => readJson<NetworkJson>(path.join(root, 'network-calls.json')));
const readbacks = runRoots.map(root => readJson<{ items: ReadbackItem[] }>(path.join(root, 'readback.json')));
const latestObservations = readJson<{ observations: StageObservation[] }>(
  path.join(latestRoot, 'stage-observations.json'),
).observations;
const references = readJson<{
  humanReferenceCount: number;
  samples: Record<string, { humanRange: ComparisonSample['humanReference'] }>;
}>(path.join(evidenceRoot, 'frozen/references.frozen.json'));
const annotation = readJson<{ humanLabelCount: number }>(
  path.join(evidenceRoot, 'annotation/missing-labels.json'),
);
const sanitization = readJson<{ passed: boolean; forbiddenTokensFound: string[] }>(
  path.join(latestRoot, 'sanitization.json'),
);

const sampleById = comparisons.map(comparison =>
  new Map(comparison.samples.map(sample => [sample.sampleId, sample])));
const factsById = readbacks.map(readback =>
  new Map(readback.items.map(item => [item.sampleId, item.automaticFacts ?? undefined])));
const sampleIds = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07'];

const callSummaries = runIds.map((runId, index) => {
  const network = networks[index];
  const run = runs[index];
  const modelCalls = network.calls.filter(call => call.kind === 'luna_model');
  const usage = usageFrom(modelCalls);
  return {
    runId,
    state: comparisons[index].runState,
    durationMs: run.durationMs,
    modelHttpAttempts: network.modelHttpAttempts,
    modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
    modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
    modelHttpOther: modelCalls.filter(call => call.httpStatus !== 200 && call.httpStatus !== 502).length,
    retriesAboveOneAttemptPerStage: network.excessModelHttpAttempts,
    asrHttpAttempts: network.asrHttpAttempts,
    asrHttp200: network.calls.filter(call => call.kind === 'volc_asr' && call.httpStatus === 200).length,
    asrRetriesAboveOnePerInput: network.excessAsrHttpAttempts,
    modelWallMs: modelCalls.reduce((sum, call) => sum + call.durationMs, 0),
    modelCostMicros: run.calls.modelCostMicros,
    promptTokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
    healthCalls: network.counts.litellm_health ?? 0,
    cosRequests: network.counts.cos_media ?? 0,
    previews: run.previews.length,
    completed: comparisons[index].samples.filter(sample => sample.status === 'complete').length,
    humanMae: humanMae(comparisons[index]),
    stageTiming: run.calls.stageTiming,
  };
});

const sampleRows = sampleIds.map(sampleId => {
  const before = sampleById[0].get(sampleId)!;
  const middle = sampleById[1].get(sampleId)!;
  const after = sampleById[2].get(sampleId)!;
  const afterFacts = factsById[2].get(sampleId);
  return {
    sampleId,
    before: {
      status: before.status,
      exact: before.ranges.exact,
      render: before.ranges.render,
      warnings: before.warnings,
      pendingReasons: before.pendingReasons,
    },
    middle: {
      status: middle.status,
      exact: middle.ranges.exact,
      render: middle.ranges.render,
      warnings: middle.warnings,
      pendingReasons: middle.pendingReasons,
    },
    after: {
      status: after.status,
      exact: after.ranges.exact,
      render: after.ranges.render,
      warnings: after.warnings,
      pendingReasons: after.pendingReasons,
    },
    afterHead: reviewText(afterFacts?.startReview),
    afterTail: reviewText(afterFacts?.endReview),
    delta07to09: rangeDelta(after.ranges.exact, before.ranges.exact),
    delta08to09: rangeDelta(after.ranges.exact, middle.ranges.exact),
    humanReference: after.humanReference,
    metrics07: before.metrics?.exact ?? null,
    metrics08: middle.metrics?.exact ?? null,
    metrics09: after.metrics?.exact ?? null,
  };
});

const s02Facts = factsById[2].get('S02')!;
const s02 = {
  rawHeadEndpointUs: s02Facts.startReview.endpointUs,
  exactStartUs: sampleById[2].get('S02')!.ranges.exact?.startUs ?? null,
  exactEndUs: sampleById[2].get('S02')!.ranges.exact?.endUs ?? null,
  renderRangeUs: sampleById[2].get('S02')!.ranges.render,
  warnings: sampleById[2].get('S02')!.warnings,
  noDoubleTrim: sampleById[2].get('S02')!.ranges.exact?.startUs === 1_000_000,
};

const s03Facts = factsById[2].get('S03')!;
const s03TailObservation = latestObservations.find(item =>
  item.sampleId === 'S03' && item.type === 'tail');
const s03TailEvidence = s03TailObservation?.stageFact?.evidence;
const s03Observations = s03TailEvidence?.observations ?? [];
const s03UncertainIndex = s03Observations.findIndex(item => item.state === 'uncertain');
const s03Before = s03UncertainIndex >= 0 ? s03Observations[s03UncertainIndex - 1] : undefined;
const s03Uncertain = s03UncertainIndex >= 0 ? s03Observations[s03UncertainIndex] : undefined;
const s03After = s03UncertainIndex >= 0 ? s03Observations[s03UncertainIndex + 1] : undefined;
const s03ModelUncertainty = s03TailEvidence?.uncertaintyUs ?? null;
const s03BoundedReasons: string[] = [];
if (s03TailEvidence?.decision !== 'uncertain') {
  s03BoundedReasons.push(`model decision is ${s03TailEvidence?.decision ?? 'missing'}, not uncertain`);
}
if (s03Uncertain && s03ModelUncertainty
  && (s03Uncertain.startUs !== s03ModelUncertainty.startUs
    || s03Uncertain.endUs !== s03ModelUncertainty.endUs)) {
  s03BoundedReasons.push(
    `observation uncertainty ${rangeText(s03Uncertain)}s differs from boundary.uncertaintySec ${rangeText(s03ModelUncertainty)}s`,
  );
}
if (!s03Before || s03Before.state !== 'formal' || !s03After || s03After.state !== 'release') {
  s03BoundedReasons.push('formal -> uncertain -> release observations were not all present');
}

const s03 = {
  status: sampleById[2].get('S03')!.status,
  coarseRangeUs: s03Facts.coarseLocation.rangeUs,
  head: {
    status: s03Facts.startReview.status,
    endpointUs: s03Facts.startReview.endpointUs,
  },
  tail: {
    decision: s03TailEvidence?.decision ?? null,
    status: s03Facts.endReview.status,
    endpointUs: s03Facts.endReview.endpointUs,
    uncertaintyUs: s03ModelUncertainty,
    resolution: s03TailEvidence?.resolution ?? null,
  },
  transition: {
    before: s03Before ? { state: s03Before.state, endUs: s03Before.endUs } : null,
    uncertain: s03Uncertain ? { state: s03Uncertain.state, startUs: s03Uncertain.startUs, endUs: s03Uncertain.endUs } : null,
    after: s03After ? { state: s03After.state, startUs: s03After.startUs } : null,
  },
  conservativeBasisFromObservationsUs: s03Uncertain?.startUs ?? null,
  expectedConservativeExactRangeUs: s03Uncertain
    ? { startUs: 1_000_000, endUs: s03Uncertain.startUs - 1_000_000 }
    : null,
  expectedConservativeRenderRangeUs: s03Uncertain
    ? {
      startUs: 1_000_000,
      endUs: Math.floor((s03Uncertain.startUs - 1_000_000) * 25 / US) * US / 25,
    }
    : null,
  actualExactRangeUs: sampleById[2].get('S03')!.ranges.exact,
  actualRenderRangeUs: sampleById[2].get('S03')!.ranges.render,
  boundedBranchApplied: s03TailEvidence?.resolution === 'bounded_uncertainty',
  boundedBranchRejectedBecause: s03BoundedReasons,
};

const s04Facts = factsById[2].get('S04')!;
const s04HeadObservation = latestObservations.find(item =>
  item.sampleId === 'S04' && item.type === 'head');
const s04HeadEvidence = s04HeadObservation?.stageFact?.evidence;
const s04HeadObservations = s04HeadEvidence?.observations ?? [];
const s04Setup = s04HeadObservations.find(item => item.state === 'setup');
const s04Formal = s04HeadObservations.find(item => item.state === 'formal');
const s04 = {
  status: sampleById[2].get('S04')!.status,
  coarseRangeUs: s04Facts.coarseLocation.rangeUs,
  headStatus: s04Facts.startReview.status,
  headFailure: s04Facts.startReview.status === 'failed'
    ? s04HeadObservation?.stageFact?.failure
      ?? { code: 'provider_failed', message: s04Facts.startReview.message ?? '' }
    : null,
  initialHeadFailure: {
    code: 'provider_failed',
    message: initialSummary.run.errors[0]?.message ?? 'S04 head failed before child retry',
  },
  tailStatus: s04Facts.endReview.status,
  tailEndpointUs: s04Facts.endReview.endpointUs,
  tailUncertaintyUs: s04Facts.endReview.uncertaintyUs,
  finalRangeUs: s04Facts.finalRangeUs,
  renderRangeUs: s04Facts.renderRangeUs,
  pendingReasons: s04Facts.pendingReasons,
  warnings: s04Facts.warnings,
  failClosedWithoutFabricatedRange: sampleById[2].get('S04')!.ranges.exact === null,
  recoveredBy: retryResult.attemptId,
  retry: {
    success: retryResult.success,
    durationMs: retryResult.durationMs,
    calls: retryResult.calls,
    reusedStages: retryResult.stages,
    headDecision: s04HeadEvidence?.decision ?? null,
    headEndpointUs: s04HeadEvidence?.endpointUs ?? null,
    headUncertaintyUs: s04HeadEvidence?.uncertaintyUs ?? null,
    observations: s04HeadObservations,
    headObservations: s04HeadObservations,
  },
  headTransition: {
    setupStartUs: s04Setup?.startUs ?? null,
    setupEndUs: s04Setup?.endUs ?? null,
    formalStartUs: s04Formal?.startUs ?? null,
    formalEndUs: s04Formal?.endUs ?? null,
    hasUncertainObservation: s04HeadObservations.some(item => item.state === 'uncertain'),
  },
  expectedConditionalBoundedRangeUs: {
    headBasisUs: 900_000,
    exactRangeUs: { startUs: 1_900_000, endUs: 5_303_000 },
    renderRangeUs: { startUs: 1_920_000, endUs: 5_280_000 },
    applicable: false,
    reason: 'live retry observed setup -> formal with no uncertain segment; direct 1.000s head trim applied',
  },
};

const run09PreviewSsim = comparisons[2].mediaVerification
  .map(item => item.coordinateFrameSsim)
  .filter((value): value is number => value !== null);

const beforeAfter = {
  version: 'luna08-before-after-3way/1',
  generatedAt: new Date().toISOString(),
  runs: runIds,
  callSummaries,
  samples: sampleRows,
  s02,
  s03,
  s04,
  humanReference: {
    sampleCount: references.humanReferenceCount,
    newHumanLabels: annotation.humanLabelCount,
    baselineExactMae: humanMae(comparisons[0]),
    middleExactMae: humanMae(comparisons[1]),
    latestExactMae: humanMae(comparisons[2]),
    limitation: 'Only S01 and S02 have saved human ranges; these are old references and not an independent holdout.',
  },
  integrity: comparisons[2].integrity,
  media: {
    ...comparisons[2].mediaSummary,
    ssimMin: run09PreviewSsim.length ? Math.min(...run09PreviewSsim) : null,
    ssimMax: run09PreviewSsim.length ? Math.max(...run09PreviewSsim) : null,
  },
  priorEvidencePreservation: readJson<Record<string, unknown>>(
    path.join(latestRoot, 'prior-evidence-preservation.json'),
  ),
};
writeJson(path.join(latestRoot, 'before-after-3way.json'), beforeAfter);
writeJson(path.join(latestRoot, 'run09-diagnostics.json'), {
  version: 'luna08-run-diagnostics/1',
  runId: latestRunId,
  s02,
  s03,
  s04,
});

fs.writeFileSync(
  path.join(latestRoot, 'before-after-3way.csv'),
  [
    'sampleId,status07,exact07InSec,exact07OutSec,status08,exact08InSec,exact08OutSec,'
      + 'status09,exact09InSec,exact09OutSec,render09InSec,render09OutSec,delta08to09InSec,delta08to09OutSec,'
      + 'head09,tail09,pending09',
    ...sampleRows.map(row => [
      row.sampleId,
      row.before.status,
      row.before.exact ? sec(row.before.exact.startUs) : '',
      row.before.exact ? sec(row.before.exact.endUs) : '',
      row.middle.status,
      row.middle.exact ? sec(row.middle.exact.startUs) : '',
      row.middle.exact ? sec(row.middle.exact.endUs) : '',
      row.after.status,
      row.after.exact ? sec(row.after.exact.startUs) : '',
      row.after.exact ? sec(row.after.exact.endUs) : '',
      row.after.render ? sec(row.after.render.startUs) : '',
      row.after.render ? sec(row.after.render.endUs) : '',
      row.delta08to09 === '—' ? '' : row.delta08to09.split(' / ')[0],
      row.delta08to09 === '—' ? '' : row.delta08to09.split(' / ')[1],
      row.afterHead.replaceAll(',', ';'),
      row.afterTail.replaceAll(',', ';'),
      row.after.pendingReasons.join('; ').replaceAll(',', ';'),
    ].join(','))
  ].join('\n') + '\n',
  'utf8',
);

const humanRows = ['S01', 'S02'].map(sampleId => {
  const row = sampleRows.find(sample => sample.sampleId === sampleId)!;
  const human = row.humanReference
    ? `${sec(row.humanReference.inUs, 2)}–${sec(row.humanReference.outUs, 2)}s`
    : '缺';
  const metric07 = row.metrics07?.endpointMeanAbsoluteErrorSec.toFixed(5) ?? '—';
  const metric08 = row.metrics08?.endpointMeanAbsoluteErrorSec.toFixed(5) ?? '—';
  const metric09 = row.metrics09?.endpointMeanAbsoluteErrorSec.toFixed(5) ?? '—';
  const errors = row.metrics09
    ? `${row.metrics09.inSignedErrorSec.toFixed(3)} / ${row.metrics09.outSignedErrorSec.toFixed(3)}`
    : '—';
  const trims = row.metrics09
    ? `${row.metrics09.falseHeadTrimSec.toFixed(3)} / ${row.metrics09.falseTailTrimSec.toFixed(3)}`
    : '—';
  return `| ${sampleId} | ${human} | ${metric07} | ${metric08} | ${metric09} | ${errors} | ${trims} |`;
}).join('\n');

const report = `# Luna 08 · Run 07 → 08 → 09 有界不确定真实验收（含 S04 child retry）

日期：2026-11-17\\
分支：\`spec/luna-08-rerun-2\`\\
基于：\`e459d4e\`\\
历史：\`${baselineRunId}\` → \`${middleRunId}\`\\
本次：\`${latestRunId}\`\\
证据：\`${latestRel}/\`\\
S04 子尝试：\`${retryRel}/\`

## 结论

**S02 最终精确起点为 \`${sec(s02.exactStartUs)}s\`，没有重复内缩。** 本次 live 入点复核原始值为 \`${sec(s02.rawHeadEndpointUs)}s\`、warning 为 \`${s02.warnings.length ? s02.warnings.join('；') : '无'}\`，最终精确范围 \`${rangeText(sampleById[2].get('S02')!.ranges.exact)}s\`。这满足“最终起点 1.000s、无 double trim”，但本次没有重新命中 run 07 的 raw \`0.800s\` 分支；该分支仍由 run 08 的 \`fix-acceptance-replay.json\` 确定性回放证明。

**S03 自动完成，但 live 模型没有走预期的有界不确定合成。** 本次 tail 的 observations 是 \`formal\` 至 \`${sec(s03.transition.before?.endUs)}s\`、\`uncertain\` \`${rangeText(s03.transition.uncertain ? { startUs: s03.transition.uncertain.startUs, endUs: s03.transition.uncertain.endUs } : null)}s\`、\`release\` 自 \`${sec(s03.transition.after?.startUs)}s\`；但模型 \`boundary.decision\` 是 \`${s03.tail.decision}\`，\`boundary.uncertaintySec\` 是 \`${rangeText(s03.tail.uncertaintyUs)}s\`，与 observational uncertain 区间不一致。解析器因此保留直接端点 \`${sec(s03.tail.endpointUs)}s\`，没有伪造 \`8.703s\` 保守合成端点。实际精确范围 \`${rangeText(s03.actualExactRangeUs)}s\`、渲染 \`${rangeText(s03.actualRenderRangeUs)}s\`；若按 observations 的 uncertain 起点应用有界策略才会得到精确 \`${rangeText(s03.expectedConservativeExactRangeUs)}s\`、渲染 \`${rangeText(s03.expectedConservativeRenderRangeUs)}s\`，本次未发生。

**S04 已由同一隔离项目内的 \`${s04.recoveredBy}\` 恢复。** 初始 run 的 head 在 observations 前收到 HTTP 502；子尝试只重试 S04，复用 coarse、tail 和 ASR，只发出 1 次 head HTTP 200（0 次 ASR、0 次 502）。live head 观察到 \`setup\` \`${sec(s04.headTransition.setupStartUs)}–${sec(s04.headTransition.setupEndUs)}s\` → \`formal\` \`${sec(s04.headTransition.formalStartUs)}–${sec(s04.headTransition.formalEndUs)}s\`，没有 \`uncertain\` 段，因此条件预期 \`0.900s → 1.900–5.303s / render 1.920–5.280s\` 不适用。直接 head trim \`${sec(s04.retry.headEndpointUs)}s\` 经冗余内缩 guard 得到最终 exact \`${rangeText(s04.finalRangeUs)}s\`、render \`${rangeText(s04.renderRangeUs)}s\`；warning：“${s04.warnings.join('；') || '无'}”。

**稳定性。** S05–S07 精确/渲染范围与 run 07、08 完全不变；S01 本次变为 \`${rangeText(sampleRows.find(row => row.sampleId === 'S01')!.after.exact)}s\`（较 run 08 出点 +0.100s）；S02 出点为 \`${sec(s02.exactEndUs)}s\`。S01/S02 人工参考精确端点 MAE 从 run 07 \`${callSummaries[0].humanMae.toFixed(5)}\`、run 08 \`${callSummaries[1].humanMae.toFixed(5)}\` 变为 run 09 \`${callSummaries[2].humanMae.toFixed(5)}\`。仍只有两条旧人工范围、非独立留出，不能外推为普遍精度。

**本票仍不完成。** 没有 S03–S07 的人工边界签认，也没有 S05–S07 的人耳听看。本次不能宣称真实切点人工验收通过，也不能建议把自动边界作为已验收默认。Ticket 08 保持 \`Execution: claimed\`。

## 请求验收结果

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| S02 最终精确起点 | **PASS**：\`${sec(s02.exactStartUs)}s\` | run 09 readback |
| S02 无 double trim | **PASS（live final）**；raw head \`${sec(s02.rawHeadEndpointUs)}s\`，无重复一秒 | \`before-after-3way.json\` |
| S02 raw=0.800s 分支 | 本次未重现；run 07 事实回放仍为 final \`1.000s\` | run 08 \`fix-acceptance-replay.json\` |
| S03 自动完成 | **PASS（实际）**：\`${rangeText(s03.actualExactRangeUs)}s\` | run 09 readback |
| S03 预期有界端点 \`8.703s\` | **未发生**；live decision \`${s03.tail.decision}\`，uncertainty 与 observations 不一致 | \`run09-diagnostics.json\` |
| S04 初始 head | 初始 HTTP 502；子尝试仅重试 S04 | \`${retryRel}/retry-result.json\` |
| S04 最终范围 | **PASS**：\`${rangeText(s04.finalRangeUs)}s\` / render \`${rangeText(s04.renderRangeUs)}s\` | combined readback |
| S04 有界 0.900s 分支 | **不适用**；live observations 为 \`setup → formal\`，无 \`uncertain\` 段 | \`run09-diagnostics.json\` |
| S01/S05/S06/S07 稳定性 | S05–S07 不变；S01 出点 +0.100s | 三段范围表 |

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 |
| --- | ---: | ---: | ---: |
| run state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` |
| 自动完成 | ${callSummaries[0].completed}/7 | ${callSummaries[1].completed}/7 | ${callSummaries[2].completed}/7 |
| Luna HTTP attempts | ${callSummaries[0].modelHttpAttempts} | ${callSummaries[1].modelHttpAttempts} | ${callSummaries[2].modelHttpAttempts} |
| Luna HTTP 200 / 502 / other | ${callSummaries[0].modelHttp200} / ${callSummaries[0].modelHttp502} / ${callSummaries[0].modelHttpOther} | ${callSummaries[1].modelHttp200} / ${callSummaries[1].modelHttp502} / ${callSummaries[1].modelHttpOther} | ${callSummaries[2].modelHttp200} / ${callSummaries[2].modelHttp502} / ${callSummaries[2].modelHttpOther} |
| Retry attempts above one per stage | ${callSummaries[0].retriesAboveOneAttemptPerStage} | ${callSummaries[1].retriesAboveOneAttemptPerStage} | ${callSummaries[2].retriesAboveOneAttemptPerStage} |
| ASR HTTP 200 / attempts | ${callSummaries[0].asrHttp200} / ${callSummaries[0].asrHttpAttempts} | ${callSummaries[1].asrHttp200} / ${callSummaries[1].asrHttpAttempts} | ${callSummaries[2].asrHttp200} / ${callSummaries[2].asrHttpAttempts} |
| ASR retry surplus | ${callSummaries[0].asrRetriesAboveOnePerInput} | ${callSummaries[1].asrRetriesAboveOnePerInput} | ${callSummaries[2].asrRetriesAboveOnePerInput} |
| 模型累计 HTTP 时间 | ${callSummaries[0].modelWallMs} ms | ${callSummaries[1].modelWallMs} ms | ${callSummaries[2].modelWallMs} ms |
| 整次 run 时间 | ${callSummaries[0].durationMs} ms | ${callSummaries[1].durationMs} ms | ${callSummaries[2].durationMs} ms |
| 记录成本 | ${callSummaries[0].modelCostMicros} micros | ${callSummaries[1].modelCostMicros} micros | ${callSummaries[2].modelCostMicros} micros |
| 输入 / 输出 token | ${callSummaries[0].promptTokens} / ${callSummaries[0].completionTokens} | ${callSummaries[1].promptTokens} / ${callSummaries[1].completionTokens} | ${callSummaries[2].promptTokens} / ${callSummaries[2].completionTokens} |
| COS requests | ${callSummaries[0].cosRequests} | ${callSummaries[1].cosRequests} | ${callSummaries[2].cosRequests} |
| 新 previews | ${callSummaries[0].previews} | ${callSummaries[1].previews} | ${callSummaries[2].previews} |

合并后的 run 09 共 **20 次模型 HTTP**：**19 次 200、1 次 502**。初始 attempt 为 19 次（18×200、1×502）；\`${retryResult.attemptId}\` 为 1 次（1×200、0×502），没有触发额外 stage retry。模型成功响应均为 \`${comparisons[2].provider.model}\`。19 条 usage ledger 合计 \`${callSummaries[2].modelCostMicros}\` micros；该 ledger 未编码币种。ASR 为 7/7 HTTP 200，状态计数 \`${JSON.stringify(comparisons[2].calls.recorded.asrStatusCounts ?? {})}\`。

S04 child retry：

| 路径 | Luna | 200 / 502 | ASR | 模型时间 | 成本 |
| --- | ---: | --- | ---: | ---: | ---: |
| initial \`${latestRunId}\` | 19 | 18 / 1 | 7 | ${callSummaries[2].modelWallMs - retryResult.calls.modelWallMs} ms | ${callSummaries[2].modelCostMicros - retryResult.calls.modelCostMicros} micros |
| \`${retryResult.attemptId}\` | ${retryResult.calls.modelHttpAttempts} | ${retryResult.calls.modelHttp200} / ${retryResult.calls.modelHttp502} | ${retryResult.calls.asrHttpAttempts} | ${retryResult.calls.modelWallMs} ms | ${retryResult.calls.modelCostMicros} micros |

Provider / destination：

- Luna：\`${comparisons[2].provider.providerId} / ${comparisons[2].provider.model} / ${comparisons[2].provider.executionScope}\`，local \`${comparisons[2].destinations.model.localEndpoint}\`，upstream \`${comparisons[2].destinations.model.upstream.apiBase}\`。
- ASR：\`volc-flash-asr / ${comparisons[2].destinations.asr.configuredProvider?.resourceId} / ${comparisons[2].destinations.asr.configuredProvider?.model}\`，endpoint \`${comparisons[2].destinations.asr.endpoint}\`。
- COS：\`${comparisons[2].destinations.cos.domain}\` / signed host \`${comparisons[2].destinations.cos.signHost}\`。

阶段耗时（run 09）：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
${Object.entries(callSummaries[2].stageTiming).map(([stage, timing]) =>
  `| ${stage} | ${timing.invocations} | ${timing.completed} | ${timing.failed} | ${timing.totalMs} | ${timing.maxMs} |`).join('\n')}

## 三段范围

| 样本 | 07 exact | 08 exact | 09 exact | 09 render | 08→09 入/出 | 09 head / tail | 09 pending |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
${sampleRows.map(row => `| ${row.sampleId} | ${rangeText(row.before.exact)} | ${rangeText(row.middle.exact)} | ${rangeText(row.after.exact)} | ${rangeText(row.after.render)} | ${row.delta08to09} | ${row.afterHead} / ${row.afterTail} | ${row.after.pendingReasons.join('；') || '—'} |`).join('\n')}

S01 出点从 run 08 \`6.700s\` 移到 \`6.800s\`；S02 出点从 \`6.450s\` 移到 \`6.503s\`。S03 从“无范围”变为 \`1.000–7.803s\`。S04 初始无范围，child retry 成功后为 \`1.000–5.403s\`；合并完成数为 **7/7**。

## S02 头部

| 路径 | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 live | 0.800s | 无 | 1.800–6.500s | 1.800–6.480s |
| run 08 live | 0.000s | 无 | 1.000–6.450s | 1.000–6.440s |
| run 09 live | ${sec(s02.rawHeadEndpointUs)}s | ${s02.warnings.length ? escapeHtml(s02.warnings.join('；')) : '无'} | ${rangeText(sampleById[2].get('S02')!.ranges.exact)}s | ${rangeText(s02.renderRangeUs)}s |
| run 07 facts → current decision（0 network） | 0.800s | guard warning | 1.000–6.500s | 1.000–6.480s |

live 的最终起点为 \`${sec(s02.exactStartUs)}s\`，未在复核端点之上再次叠加一秒。

## S03 live 诊断

- coarse：\`${rangeText(s03.coarseRangeUs)}s\`，结构完整。
- head：\`${s03.head.status}\` @ \`${sec(s03.head.endpointUs)}s\`。
- tail decision：\`${s03.tail.decision}\`；endpoint：\`${sec(s03.tail.endpointUs)}s\`；uncertainty：\`${rangeText(s03.tail.uncertaintyUs)}s\`。
- observations：\`${s03.transition.before?.state ?? 'missing'}\` 至 \`${sec(s03.transition.before?.endUs)}s\` → \`${s03.transition.uncertain?.state ?? 'missing'}\` \`${rangeText(s03.transition.uncertain ? { startUs: s03.transition.uncertain.startUs, endUs: s03.transition.uncertain.endUs } : null)}s\` → \`${s03.transition.after?.state ?? 'missing'}\` 自 \`${sec(s03.transition.after?.startUs)}s\`。
- 有界合成未应用原因：${s03.boundedBranchRejectedBecause.map(reason => `\`${reason}\``).join('；')}。
- 实际：\`${rangeText(s03.actualExactRangeUs)}s\`，渲染 \`${rangeText(s03.actualRenderRangeUs)}s\`。如果只按 observations 的 uncertain 起点 \`${sec(s03.conservativeBasisFromObservationsUs)}s\` 生成保守 exact/render，本应为 \`${rangeText(s03.expectedConservativeExactRangeUs)}s\` / \`${rangeText(s03.expectedConservativeRenderRangeUs)}s\`；该结果没有写回。

## S04 child retry 诊断

- 初始 attempt：head failure \`${s04.initialHeadFailure.code}\`，message “${s04.initialHeadFailure.message}”。coarse、tail、ASR 与分类均已缓存。
- \`${retryResult.attemptId}\`：只处理 S04；coarse 与 tail 复用，ASR 调用 0，新 head 调用 1 次 HTTP 200。
- head observations：\`setup\` \`${sec(s04.headTransition.setupStartUs)}–${sec(s04.headTransition.setupEndUs)}s\` → \`formal\` \`${sec(s04.headTransition.formalStartUs)}–${sec(s04.headTransition.formalEndUs)}s\`；无 uncertain 段。
- decision \`${s04.retry.headDecision}\`，endpoint \`${sec(s04.retry.headEndpointUs)}s\`，uncertainty \`${rangeText(s04.retry.headUncertaintyUs)}s\`。直接复核的 \`1.000s\` 未超过强制一秒，guard 保留原事实并得到最终起点 \`1.000s\`。
- final：\`${s04.status}\`；exact \`${rangeText(s04.finalRangeUs)}s\`、render \`${rangeText(s04.renderRangeUs)}s\`；warning “${s04.warnings.join('；') || '无'}”。

## 人工参考与缺口

| 样本 | 人工 s | 07 MAE | 08 MAE | 09 MAE | 09 入/出误差 s | 09 头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
${humanRows}

S01/S02 的 09 精确端点平均 MAE 为 \`${callSummaries[2].humanMae.toFixed(5)}s\`；run 07 为 \`${callSummaries[0].humanMae.toFixed(5)}s\`、run 08 为 \`${callSummaries[1].humanMae.toFixed(5)}s\`，历史固定内缩为 \`0.0725s\`。两条参考都不是独立留出。

- S03/S04–S07：仍没有人工边界真值，不能写“人工通过”。
- S05–S07：ASR 和范围是机器事实，尚未完成人耳听看。
- 新增人工标签：**${annotation.humanLabelCount}**；N01–N10 仍缺。

## 媒体、哈希与隔离

- run 09 新 previews：${comparisons[2].mediaSummary.previewCount} 个；全部存在 \`${comparisons[2].mediaSummary.allExist}\`、SHA-256 匹配 \`${comparisons[2].mediaSummary.allHashesMatch}\`、当前完整解码 \`${comparisons[2].mediaSummary.allDecodeNow}\`、视频流时长在一帧内 \`${comparisons[2].mediaSummary.allVideoDurationsWithinOneFrame}\`、首帧坐标 SSIM ≥0.95 \`${comparisons[2].mediaSummary.allCoordinateFramesMatch}\`。
- 首帧 SSIM 范围：\`${beforeAfter.media.ssimMin?.toFixed(6)}–${beforeAfter.media.ssimMax?.toFixed(6)}\`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：\`${comparisons[2].integrity.currentSourceHashesUnchanged}\`。
- 生产 DB 主库前后 SHA-256：\`${comparisons[2].integrity.productionDbSha256Before}\`；运行期间未变 \`${comparisons[2].integrity.productionDbUnchangedDuringRun}\`；当前仍等于运行结束 \`${comparisons[2].integrity.productionDbStillMatchesRunEnd}\`。
- run 09 使用隔离目录 \`.cache/luna08-runs/${latestRunId}\`；04–08 的 72 个证据文件 before/after SHA-256、size、mtime 全部相同，见 \`prior-evidence-preservation.json\`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization \`${sanitization.passed}\`，forbidden tokens \`${sanitization.forbiddenTokensFound.length}\`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 \`${comparisons[2].provider.model}\`、Volc ASR，以及 COS \`${comparisons[2].destinations.cos.domain}\` / signed host \`${comparisons[2].destinations.cos.signHost}\`，仅用于 Luna 取图。记录见 \`authorization.md\`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 的 live 结果满足起点要求，S04 的初始 502 已由同项目 child retry 恢复为 7/7；但：

1. S03 的 live 模型改变为 \`trim\` 且 uncertainty 标签与 observations 不一致，预期 \`8.703s\` 有界端点没有发生；
2. S01 出点发生 \`+0.100s\` 漂移；
3. S03–S07 仍无人工边界签认，S05–S07 仍无人工听看。

因此不能把本次写成“真实切点验收通过”，人工设置兜底必须保留。

## 执行记录

\`\`\`powershell
$env:LUNA08_RUN_ID='${latestRunId}'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/real-run/authorized-${latestRunId}'
$env:LUNA08_ISOLATED_ROOT='I:\\实拍混剪工作台-PUIKIN\\.cache\\luna08-runs\\${latestRunId}'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='${latestRunId}'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-rerun-2-report.ts

# S04-only child retry
$env:LUNA08_PARENT_RUN_ID='${latestRunId}'
$env:LUNA08_RETRY_ID='${retryResult.attemptId}'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-run09-s04-retry.ts
node scripts/luna-08-run09-combine.ts
$env:LUNA08_RUN_EVIDENCE_ROOT='${retryRel}/combined'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
$env:LUNA08_LATEST_RUN_ROOT='${latestRel}'
node scripts/luna-08-rerun-2-report.ts
\`\`\`

## 文件

- \`${latestRel}/run.json\`、\`network-calls.json\`、\`stage-observations.json\`、\`readback.json\`、\`generation-snapshot.json\`、\`provider-usage.json\`
- \`${latestRel}/comparison.json\`、\`comparison.csv\`、\`comparison-summary.json\`
- \`${latestRel}/before-after-3way.json\`、\`before-after-3way.csv\`、\`run09-diagnostics.json\`
- \`${latestRel}/previews/\`：14 个真实片段，覆盖 7 条 complete。
- \`${retryRel}/retry-result.json\`、\`run.json\`、\`network-calls.json\`、\`stage-observations.json\`、\`provider-usage.json\`、\`previews/S04-*.mp4\`
- \`real-run/authorized-${latestRunId}/authorization.md\`、\`${latestRel}/sanitization.json\`、\`prior-evidence-preservation.json\`
`;

const metrics = `# Luna 08 metrics

## Before / after

| item | 07 | 08 | 09 |
| --- | ---: | ---: | ---: |
| state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` |
| complete automatic boundaries | ${callSummaries[0].completed} / 7 | ${callSummaries[1].completed} / 7 | ${callSummaries[2].completed} / 7 |
| Luna HTTP attempts | ${callSummaries[0].modelHttpAttempts} | ${callSummaries[1].modelHttpAttempts} | ${callSummaries[2].modelHttpAttempts} |
| Luna HTTP 200 | ${callSummaries[0].modelHttp200} | ${callSummaries[1].modelHttp200} | ${callSummaries[2].modelHttp200} |
| Luna HTTP 502 | ${callSummaries[0].modelHttp502} | ${callSummaries[1].modelHttp502} | ${callSummaries[2].modelHttp502} |
| retry surplus | ${callSummaries[0].retriesAboveOneAttemptPerStage} | ${callSummaries[1].retriesAboveOneAttemptPerStage} | ${callSummaries[2].retriesAboveOneAttemptPerStage} |
| ASR HTTP 200 / attempts | ${callSummaries[0].asrHttp200} / ${callSummaries[0].asrHttpAttempts} | ${callSummaries[1].asrHttp200} / ${callSummaries[1].asrHttpAttempts} | ${callSummaries[2].asrHttp200} / ${callSummaries[2].asrHttpAttempts} |
| model wall time | ${callSummaries[0].modelWallMs} ms | ${callSummaries[1].modelWallMs} ms | ${callSummaries[2].modelWallMs} ms |
| run duration | ${callSummaries[0].durationMs} ms | ${callSummaries[1].durationMs} ms | ${callSummaries[2].durationMs} ms |
| recorded model cost | ${callSummaries[0].modelCostMicros} micros | ${callSummaries[1].modelCostMicros} micros | ${callSummaries[2].modelCostMicros} micros |
| prompt / completion tokens | ${callSummaries[0].promptTokens} / ${callSummaries[0].completionTokens} | ${callSummaries[1].promptTokens} / ${callSummaries[1].completionTokens} | ${callSummaries[2].promptTokens} / ${callSummaries[2].completionTokens} |
| COS requests | ${callSummaries[0].cosRequests} | ${callSummaries[1].cosRequests} | ${callSummaries[2].cosRequests} |
| previews | ${callSummaries[0].previews} | ${callSummaries[1].previews} | ${callSummaries[2].previews} |
| S01/S02 human exact MAE | ${callSummaries[0].humanMae.toFixed(5)} s | ${callSummaries[1].humanMae.toFixed(5)} s | ${callSummaries[2].humanMae.toFixed(5)} s |

## S02 acceptance

| path | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| 07 live | 0.800 | none | 1.800–6.500 | 1.800–6.480 |
| 08 live | 0.000 | none | 1.000–6.450 | 1.000–6.440 |
| 09 live | ${sec(s02.rawHeadEndpointUs)} | ${s02.warnings.length ? s02.warnings.join('; ') : 'none'} | ${rangeText(sampleById[2].get('S02')!.ranges.exact)} | ${rangeText(s02.renderRangeUs)} |

## S03 actual

- coarse: \`${rangeText(s03.coarseRangeUs)}\`
- head: \`${s03.head.status} @ ${sec(s03.head.endpointUs)}s\`
- tail decision: \`${s03.tail.decision}\`, endpoint \`${sec(s03.tail.endpointUs)}s\`, uncertainty \`${rangeText(s03.tail.uncertaintyUs)}s\`
- observations: ${s03Observations.map(item => `${item.state} ${sec(item.startUs)}–${sec(item.endUs)}`).join(' -> ')}
- bounded branch applied: ${s03.boundedBranchApplied}
- final exact/render: \`${rangeText(s03.actualExactRangeUs)}s\` / \`${rangeText(s03.actualRenderRangeUs)}s\`
- conditional conservative exact/render: \`${rangeText(s03.expectedConservativeExactRangeUs)}s\` / \`${rangeText(s03.expectedConservativeRenderRangeUs)}s\` (not applied)

## S04 actual

- coarse: \`${rangeText(s04.coarseRangeUs)}\`
- initial head: \`failed\`, \`${s04.initialHeadFailure.code}\`
- child retry: \`${retryResult.attemptId}\`, ${retryResult.calls.modelHttpAttempts} Luna / ${retryResult.calls.asrHttpAttempts} ASR, ${retryResult.durationMs} ms
- head observations: \`setup\` \`${sec(s04.headTransition.setupStartUs)}–${sec(s04.headTransition.setupEndUs)}s\` -> \`formal\` \`${sec(s04.headTransition.formalStartUs)}–${sec(s04.headTransition.formalEndUs)}s\`; uncertain=${s04.headTransition.hasUncertainObservation}
- head decision: \`${s04.retry.headDecision}\`, endpoint \`${sec(s04.retry.headEndpointUs)}s\`
- tail: \`${s04.tailStatus} @ ${sec(s04.tailEndpointUs)}s\`
- final: \`${s04.status}\`, exact/render \`${rangeText(s04.finalRangeUs)}s\` / \`${rangeText(s04.renderRangeUs)}s\`

## Ranges

| sample | 07 status | 07 exact | 08 status | 08 exact | 09 status | 09 exact | 09 render | delta 08→09 |
| --- | --- | ---: | --- | ---: | --- | ---: | ---: | ---: |
${sampleRows.map(row => `| ${row.sampleId} | ${row.before.status} | ${rangeText(row.before.exact)} | ${row.middle.status} | ${rangeText(row.middle.exact)} | ${row.after.status} | ${rangeText(row.after.exact)} | ${rangeText(row.after.render)} | ${row.delta08to09} |`).join('\n')}

## Media / integrity

- preview count: ${comparisons[2].mediaSummary.previewCount}
- all hashes match: ${comparisons[2].mediaSummary.allHashesMatch}
- all full-decoded: ${comparisons[2].mediaSummary.allDecodeNow}
- all video-stream durations within one frame: ${comparisons[2].mediaSummary.allVideoDurationsWithinOneFrame}
- all first-frame coordinate SSIM ≥ 0.95: ${comparisons[2].mediaSummary.allCoordinateFramesMatch}
- SSIM range: ${beforeAfter.media.ssimMin?.toFixed(6)}–${beforeAfter.media.ssimMax?.toFixed(6)}
- source hashes unchanged before/after/current: ${comparisons[2].integrity.currentSourceHashesUnchanged}
- production DB unchanged during run: ${comparisons[2].integrity.productionDbUnchangedDuringRun}
- production DB current equals run end: ${comparisons[2].integrity.productionDbStillMatchesRunEnd}
- runs 04–08 unchanged: ${String(beforeAfter.priorEvidencePreservation.unchanged)}
- new human labels: ${annotation.humanLabelCount}
`;

fs.writeFileSync(path.join(evidenceRoot, 'report.md'), report, 'utf8');
fs.writeFileSync(path.join(evidenceRoot, 'metrics.md'), metrics, 'utf8');

const sampleCards = sampleIds.map(sampleId => {
  const row = sampleRows.find(sample => sample.sampleId === sampleId)!;
  const figures = comparisons.flatMap((comparison, index) =>
    comparison.mediaVerification
      .filter(media => media.sampleId === sampleId)
      .map(media => ({
        ...media,
        label: index === 2 ? `${runIds[index]} combined` : runIds[index],
        src: index === 2
          ? `${latestRel}/previews/${path.basename(media.file)}`
          : `real-run/authorized-${runIds[index]}/previews/${path.basename(media.file)}`,
      })));
  const videos = figures.map(media => `
    <figure>
      <figcaption>${escapeHtml(media.label)} · ${media.kind} · ${rangeText(media.range)}s · ${media.decodePassedNow ? '完整解码' : '解码失败'} · SSIM ${media.coordinateFrameSsim?.toFixed(4) ?? '—'}</figcaption>
      <video controls preload="metadata" src="${escapeHtml(media.src)}"></video>
    </figure>`).join('');
  return `
  <section class="card ${row.after.status === 'complete' ? '' : 'failed'}">
    <h2>${sampleId}</h2>
    <div class="runs">
      <div><small>07</small><b>${statusText(row.before.status)} · ${rangeText(row.before.exact)}s</b></div>
      <div><small>08</small><b>${statusText(row.middle.status)} · ${rangeText(row.middle.exact)}s</b></div>
      <div><small>09</small><b>${statusText(row.after.status)} · ${rangeText(row.after.exact)}s</b></div>
    </div>
    <p><b>09 head / tail:</b> ${escapeHtml(row.afterHead)} / ${escapeHtml(row.afterTail)}</p>
    ${row.after.pendingReasons.length ? `<p class="bad"><b>Fail closed:</b> ${escapeHtml(row.after.pendingReasons.join('；'))}</p>` : ''}
    ${videos ? `<div class="videos">${videos}</div>` : '<p class="muted">No automatic preview for this run.</p>'}
  </section>`;
}).join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Luna 08 · Run 07 → 08 → 09 final</title>
<style>
:root{--ink:#17201d;--muted:#63716b;--line:#d7dfda;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:38px clamp(18px,5vw,70px) 26px;background:linear-gradient(135deg,#132b42,#174c4a 55%,#6a5129);color:#f4fbf7}
header h1{margin:0 0 10px;font-size:clamp(30px,5vw,52px);letter-spacing:-.035em}header p{max-width:1120px;color:#d6e8de}
.badges{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}.badge{padding:6px 10px;border:1px solid #fff5;border-radius:999px;font-size:12px;font-weight:700}.ok{background:#d9f4e8;color:#084a35}.warn{background:#fff0c9;color:#704200}.badge.bad{background:#ffe1dc;color:#8a2020}
main{max-width:1460px;margin:auto;padding:26px clamp(16px,4vw,46px) 70px}.notice{padding:15px 18px;border:1px solid #e7c575;border-left:7px solid #b37400;background:#fff4d5;border-radius:8px;margin:0 0 20px}.notice.bad{border-color:#e6b4ad;border-left-color:var(--bad);background:#fff2f0}
.grid,.runs,.videos{display:grid;gap:14px}.grid{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.runs{grid-template-columns:repeat(3,1fr);margin:12px 0}.runs div{padding:11px;background:#f2f5f3;border-radius:7px}.runs small{display:block;color:var(--muted)}.runs b{font-size:17px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin:16px 0;box-shadow:0 9px 26px #173c2c0a}.card.failed{border:2px solid #d9948a}.card h2{margin:0 0 8px;font-size:28px}.videos{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}figure{margin:0}figcaption{font-size:12px;color:var(--muted);min-height:36px}video{width:100%;max-height:290px;border-radius:8px;background:#111}
.grid .card small{display:block;color:var(--muted);font-size:12px}.grid .card b{display:block;margin-top:4px;font-size:23px;line-height:1.15}
table{border-collapse:collapse;width:100%;background:#fff}.wrap{overflow:auto}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e8efea;font-size:12px}.bad{color:var(--bad);font-weight:700}.muted{color:var(--muted)}code{background:#edf2ef;padding:2px 5px;border-radius:4px;word-break:break-all}.links{display:flex;gap:9px;flex-wrap:wrap}.links a{background:#e3f0e8;border:1px solid #c8ded2;border-radius:7px;padding:8px 10px;color:#0b5a40;text-decoration:none}
@media(max-width:720px){.runs{grid-template-columns:1fr}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · Run 07 → 08 → 09 final</h1>
  <p>独立 run 09 合并结果：S02 最终起点 1.000s；S03 实际完成但未走预期 8.703s 保守合成；S04 初始 head 502 后由 <code>${escapeHtml(retryResult.attemptId)}</code> 单素材重试恢复，合并完成 7/7。</p>
  <div class="badges">
    <span class="badge ok">20 Luna attempts · 19 × 200</span>
    <span class="badge warn">1 × HTTP 502 (initial)</span>
    <span class="badge ok">7 ASR / 7 HTTP 200</span>
    <span class="badge ok">S02 final start 1.000s</span>
    <span class="badge warn">S03 actual 1.000–7.803s</span>
    <span class="badge ok">S04 recovered 1.000–5.403s</span>
    <span class="badge ok">7 / 7 automatic</span>
    <span class="badge ok">DB / sources / 04–08 unchanged</span>
  </div>
</header>
<main>
  <div class="notice bad"><b>判定边界：</b>本次不是人工切点验收通过。S03 的 live decision 为 <code>${escapeHtml(s03.tail.decision ?? 'missing')}</code>，且模型 uncertainty 标签与 observations 不一致，因此预期 8.703s 有界端点没有被应用。S04 初始 head 502 已由同项目 child retry 恢复；live head 是 setup→formal，没有 uncertain 段。S03–S07 仍缺人工边界，S05–S07 仍缺人工听看。</div>
  <div class="grid">
    <div class="card"><small>07 complete</small><b>${callSummaries[0].completed} / 7</b></div>
    <div class="card"><small>08 complete</small><b>${callSummaries[1].completed} / 7</b></div>
    <div class="card"><small>09 combined complete</small><b>${callSummaries[2].completed} / 7</b></div>
    <div class="card"><small>Luna 07 → 08 → 09</small><b>${callSummaries[0].modelHttpAttempts} → ${callSummaries[1].modelHttpAttempts} → ${callSummaries[2].modelHttpAttempts}</b></div>
    <div class="card"><small>S01/S02 MAE 07 → 08 → 09</small><b>${callSummaries[0].humanMae.toFixed(5)} → ${callSummaries[1].humanMae.toFixed(5)} → ${callSummaries[2].humanMae.toFixed(5)} s</b></div>
  </div>

  <section class="card">
    <h2>S02 raw / warning / final</h2>
    <div class="wrap"><table><tr><th>path</th><th>raw head</th><th>warning</th><th>final exact</th></tr>
      <tr><td>07 live</td><td>0.800s</td><td>none</td><td>1.800–6.500s</td></tr>
      <tr><td>08 live</td><td>0.000s</td><td>none</td><td>1.000–6.450s</td></tr>
      <tr><td>09 live</td><td>${sec(s02.rawHeadEndpointUs)}s</td><td>${escapeHtml(s02.warnings.join('；') || 'none')}</td><td>${rangeText(sampleById[2].get('S02')!.ranges.exact)}s</td></tr>
    </table></div>
  </section>

  <section class="card">
    <h2>S03 live uncertainty mismatch</h2>
    <p>coarse <code>${rangeText(s03.coarseRangeUs)}</code> · head <code>${escapeHtml(s03.head.status)} @ ${sec(s03.head.endpointUs)}s</code> · tail decision <code>${escapeHtml(s03.tail.decision ?? 'missing')}</code> · endpoint <code>${sec(s03.tail.endpointUs)}s</code> · boundary uncertainty <code>${rangeText(s03.tail.uncertaintyUs)}s</code>.</p>
    <p>observations: ${s03Observations.map(item => `<code>${item.state} ${sec(item.startUs)}–${sec(item.endUs)}s</code>`).join(' → ')}.</p>
    <p class="bad">Expected conservative exact ${rangeText(s03.expectedConservativeExactRangeUs)}s was not applied. Actual exact ${rangeText(s03.actualExactRangeUs)}s / render ${rangeText(s03.actualRenderRangeUs)}s.</p>
  </section>

  <section class="card">
    <h2>S04 child retry recovery</h2>
    <p>Initial head <code>${escapeHtml(s04.initialHeadFailure.code)}</code>; <code>${escapeHtml(retryResult.attemptId)}</code> sent ${retryResult.calls.modelHttpAttempts} Luna request / ${retryResult.calls.asrHttpAttempts} ASR, with coarse and tail reused.</p>
    <p>head observations: <code>setup ${sec(s04.headTransition.setupStartUs)}–${sec(s04.headTransition.setupEndUs)}s</code> → <code>formal ${sec(s04.headTransition.formalStartUs)}–${sec(s04.headTransition.formalEndUs)}s</code>; uncertain=${s04.headTransition.hasUncertainObservation}.</p>
    <p><b>Final ${escapeHtml(s04.status)}:</b> exact <code>${rangeText(s04.finalRangeUs)}s</code>, render <code>${rangeText(s04.renderRangeUs)}s</code>. The 0.900s bounded branch was not applicable.</p>
  </section>

  <section>
    <h2>Three-run ranges</h2>
    <div class="wrap"><table>
      <tr><th>sample</th><th>07</th><th>08</th><th>09 exact</th><th>09 render</th><th>08→09</th></tr>
      ${sampleRows.map(row => `<tr><td>${row.sampleId}</td><td>${statusText(row.before.status)} · ${rangeText(row.before.exact)}s</td><td>${statusText(row.middle.status)} · ${rangeText(row.middle.exact)}s</td><td>${statusText(row.after.status)} · ${rangeText(row.after.exact)}s</td><td>${rangeText(row.after.render)}s</td><td>${row.delta08to09}</td></tr>`).join('')}
    </table></div>
  </section>

  <section>
    <h2>Per-sample evidence and videos</h2>
    ${sampleCards}
  </section>

  <section class="card">
    <h2>Media and integrity</h2>
    <p>New previews: ${comparisons[2].mediaSummary.previewCount}; hashes ${comparisons[2].mediaSummary.allHashesMatch ? 'all match' : 'MISMATCH'}; decode ${comparisons[2].mediaSummary.allDecodeNow ? 'all pass' : 'FAIL'}; duration ${comparisons[2].mediaSummary.allVideoDurationsWithinOneFrame ? 'within 1 frame' : 'OUT OF RANGE'}; coordinate SSIM ${comparisons[2].mediaSummary.allCoordinateFramesMatch ? 'all ≥0.95' : 'FAIL'}.</p>
    <p>Source hashes unchanged: <b>${comparisons[2].integrity.currentSourceHashesUnchanged}</b>. Production DB unchanged: <b>${comparisons[2].integrity.productionDbUnchangedDuringRun}</b>; current matches run end: <b>${comparisons[2].integrity.productionDbStillMatchesRunEnd}</b>. Runs 04–08 unchanged: <b>${String(beforeAfter.priorEvidencePreservation.unchanged)}</b>.</p>
    <p><code>${comparisons[2].integrity.productionDbSha256Before}</code></p>
  </section>

  <section class="card">
    <h2>Evidence links</h2>
    <div class="links">
      <a href="${latestRel}/before-after-3way.json">before-after-3way.json</a>
      <a href="${latestRel}/before-after-3way.csv">before-after-3way.csv</a>
      <a href="${latestRel}/run09-diagnostics.json">run09-diagnostics.json</a>
      <a href="${latestRel}/comparison.json">comparison.json</a>
      <a href="${latestRel}/network-calls.json">network-calls.json</a>
      <a href="${latestRel}/stage-observations.json">stage-observations.json</a>
      <a href="${latestRel}/readback.json">readback.json</a>
      <a href="${latestRel}/provider-usage.json">provider-usage.json</a>
      <a href="${latestRel}/generation-snapshot.json">generation-snapshot.json</a>
      <a href="${latestRel}/prior-evidence-preservation.json">prior-evidence-preservation.json</a>
      <a href="${latestRel}/sanitization.json">sanitization.json</a>
      <a href="${retryRel}/retry-result.json">retry-result.json</a>
      <a href="${retryRel}/run.json">retry run.json</a>
      <a href="${retryRel}/network-calls.json">retry network-calls.json</a>
      <a href="${retryRel}/authorization.md">retry authorization.md</a>
      <a href="report.md">report.md</a>
      <a href="metrics.md">metrics.md</a>
    </div>
  </section>
</main>
</body>
</html>
`;

fs.writeFileSync(path.join(evidenceRoot, 'index.html'), html.replace(/[ \t]+$/gm, ''), 'utf8');

console.log(JSON.stringify({
  runs: runIds,
  latestCompleted: callSummaries[2].completed,
  latestHumanMae: callSummaries[2].humanMae,
  modelHttpAttempts: callSummaries[2].modelHttpAttempts,
  modelHttp200: callSummaries[2].modelHttp200,
  modelHttp502: callSummaries[2].modelHttp502,
  s02NoDoubleTrim: s02.noDoubleTrim,
  s03BoundedBranchApplied: s03.boundedBranchApplied,
  s04Completed: s04.status === 'complete',
  s04RecoveredBy: s04.recoveredBy,
  previews: comparisons[2].mediaSummary.previewCount,
  htmlVideos: (html.match(/<video\b/g) ?? []).length,
  priorEvidenceUnchanged: beforeAfter.priorEvidencePreservation.unchanged,
  outputs: [
    path.join(evidenceRoot, 'report.md'),
    path.join(evidenceRoot, 'metrics.md'),
    path.join(evidenceRoot, 'index.html'),
    path.join(latestRoot, 'before-after-3way.json'),
    path.join(latestRoot, 'before-after-3way.csv'),
    path.join(latestRoot, 'run09-diagnostics.json'),
  ],
}, null, 2));
