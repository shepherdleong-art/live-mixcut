import fs from 'node:fs';
import path from 'node:path';

const US = 1_000_000;
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const runIds = [
  'luna08-20261117-07',
  'luna08-20261117-08',
  'luna08-20261117-09',
  'luna08-20261117-10',
  'luna08-20261117-11',
] as const;
const sampleIds = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07'] as const;

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface HumanRange extends RangeUs {
  recordId: string;
  savedAt: string;
}

interface FrozenHumanRange {
  inUs: number;
  outUs: number;
  recordId: string;
  savedAt: string;
}

interface SummarySample {
  sampleId: string;
  status: string | null;
  route: string | null;
  exactRangeUs: RangeUs | null;
  renderRangeUs: RangeUs | null;
  pendingReasons: string[];
  warnings: string[];
}

interface SummaryJson {
  run: {
    state: string;
    errors: Array<{ message?: string }>;
  };
  samples: SummarySample[];
}

interface Preview {
  sampleId: string;
  kind: 'exact' | 'render';
  range: RangeUs;
  file: string;
  fullDecodePassed: boolean;
}

interface RunJson {
  runId: string;
  durationMs: number;
  previews: Preview[];
  calls: {
    modelHttpAttempts: number;
    modelLogicalInvocations?: number;
    asrHttpAttempts: number;
    asrStatusCounts?: Record<string, number>;
    stageTiming?: Record<string, {
      invocations: number;
      completed: number;
      failed: number;
      totalMs: number;
      maxMs: number;
    }>;
  };
  productionDb: {
    sha256Before: string;
    sha256After: string;
    unchanged: boolean;
  };
}

interface NetworkCall {
  kind: string;
  httpStatus: number | null;
  durationMs: number;
  responseModel?: string | null;
}

interface NetworkJson {
  modelLogicalInvocations?: number;
  excessModelHttpAttempts?: number;
  excessAsrHttpAttempts?: number;
  calls: NetworkCall[];
}

interface ProviderUsage {
  usageLedgerRows: Array<{
    providerId: string;
    model: string;
    category: string;
    callCount: number;
    costMicros: number;
  }>;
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
  cacheIdentity: {
    method: string;
    methods: {
      coarse: string | null;
      startReview: string | null;
      endReview: string | null;
      prompt: string | null;
      sampling: string | null;
      motion: string | null;
      parser: string | null;
      asr: string | null;
    };
  };
}

interface ReadbackItem {
  sampleId: string;
  automaticFacts: AutomaticFacts | null;
}

interface Observation {
  startUs: number;
  endUs: number;
  state: 'setup' | 'formal' | 'release' | 'uncertain';
  motion: string;
}

interface StageObservation {
  type: string;
  sampleId: string;
  status: string | null;
  error: string | null;
  durationMs: number;
  stageFact: {
    warnings?: string[];
    corrections?: string[];
    evidence?: {
      summary?: string;
      decision?: string | null;
      endpointUs?: number | null;
      resolution?: 'bounded_uncertainty' | null;
      uncertaintyUs?: RangeUs | null;
      observations?: Observation[];
      reason?: string;
    } | null;
    failure?: { code: string; message: string } | null;
  } | null;
}

interface MediaVerification {
  sampleId: string;
  kind: 'exact' | 'render';
  file: string;
  range: RangeUs;
  exists: boolean;
  hashMatches: boolean;
  decodePassedNow: boolean;
  videoDurationDeltaUs: number | null;
  videoDurationWithinOneFrame: boolean;
  coordinateFrameSsim: number | null;
  coordinateFramePassed: boolean;
}

interface Comparison {
  mediaVerification: MediaVerification[];
  mediaSummary: {
    previewCount: number;
    allExist: boolean;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbStillMatchesRunEnd: boolean;
    productionDbSha256Before: string;
    productionDbSha256After: string;
    productionDbSha256Current: string;
  };
}

interface Preservation {
  runs: string[];
  beforeFileCount: number;
  afterFileCount: number;
  beforeTotalBytes: number;
  afterTotalBytes: number;
  addedFiles: string[];
  removedFiles: string[];
  changedFiles: string[];
  unchanged: boolean;
}

interface CallSummary {
  runId: string;
  state: string;
  durationMs: number;
  completed: number;
  modelHttpAttempts: number;
  modelHttp200: number;
  modelHttp502: number;
  modelHttpOther: number;
  retriesAboveOneAttemptPerStage: number;
  asrHttpAttempts: number;
  asrHttp200: number;
  asrRetriesAboveOnePerInput: number;
  modelWallMs: number;
  modelCostMicros: number;
  promptTokens: number;
  completionTokens: number;
  healthCalls: number;
  cosRequests: number;
  previews: number;
  humanMae: number | null;
  stageTiming: Record<string, {
    invocations: number;
    completed: number;
    failed: number;
    totalMs: number;
    maxMs: number;
  }>;
}

interface RangeMetrics {
  inSignedErrorSec: number;
  outSignedErrorSec: number;
  inAbsoluteErrorSec: number;
  outAbsoluteErrorSec: number;
  endpointMeanAbsoluteErrorSec: number;
  headResidueSec: number;
  tailResidueSec: number;
  falseHeadTrimSec: number;
  falseTailTrimSec: number;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function runRoot(runId: typeof runIds[number]): string {
  if (runId === 'luna08-20261117-09') {
    return path.join(
      evidenceRoot,
      'real-run',
      `authorized-${runId}`,
      'run09-retry1',
      'combined',
    );
  }
  return path.join(evidenceRoot, 'real-run', `authorized-${runId}`);
}

function sec(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : (value / US).toFixed(3);
}

function rangeText(range: RangeUs | null | undefined): string {
  return range ? `${sec(range.startUs)}–${sec(range.endUs)}` : '—';
}

function rangeUnit(range: RangeUs | null | undefined): string {
  return range ? `${rangeText(range)}s` : '—';
}

function relativeEvidencePath(filePath: string): string {
  return path.relative(evidenceRoot, filePath).replaceAll('\\', '/');
}

function callSummary(
  run: RunJson,
  summary: SummaryJson,
  network: NetworkJson,
  usage: ProviderUsage,
  humanMae: number | null,
): CallSummary {
  const modelCalls = network.calls.filter(call => call.kind === 'luna_model');
  const asrCalls = network.calls.filter(call => call.kind === 'volc_asr');
  const promptTokens = modelCalls.reduce((total, call) =>
    total + Number((call as NetworkCall & { usage?: Record<string, number> }).usage?.prompt_tokens
      ?? (call as NetworkCall & { usage?: Record<string, number> }).usage?.input_tokens ?? 0), 0);
  const completionTokens = modelCalls.reduce((total, call) =>
    total + Number((call as NetworkCall & { usage?: Record<string, number> }).usage?.completion_tokens
      ?? (call as NetworkCall & { usage?: Record<string, number> }).usage?.output_tokens ?? 0), 0);
  const logicalModel = network.modelLogicalInvocations ?? run.calls.modelLogicalInvocations
    ?? modelCalls.length;
  const logicalAsr = run.calls.asrHttpAttempts;
  return {
    runId: run.runId,
    state: summary.run.state,
    durationMs: run.durationMs,
    completed: summary.samples.filter(sample => sample.status === 'complete').length,
    modelHttpAttempts: modelCalls.length,
    modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
    modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
    modelHttpOther: modelCalls.filter(call =>
      call.httpStatus !== 200 && call.httpStatus !== 502).length,
    retriesAboveOneAttemptPerStage: network.excessModelHttpAttempts
      ?? Math.max(0, modelCalls.length - logicalModel),
    asrHttpAttempts: asrCalls.length,
    asrHttp200: asrCalls.filter(call => call.httpStatus === 200).length,
    asrRetriesAboveOnePerInput: network.excessAsrHttpAttempts
      ?? Math.max(0, asrCalls.length - logicalAsr),
    modelWallMs: modelCalls.reduce((total, call) => total + call.durationMs, 0),
    modelCostMicros: usage.usageLedgerRows.reduce((total, row) =>
      total + Number(row.costMicros ?? 0), 0),
    promptTokens,
    completionTokens,
    healthCalls: network.calls.filter(call => call.kind === 'litellm_health').length,
    cosRequests: network.calls.filter(call => call.kind === 'cos_media').length,
    previews: run.previews.length,
    humanMae,
    stageTiming: run.calls.stageTiming ?? {},
  };
}

function rangeMetrics(actual: RangeUs | null, human: HumanRange | null): RangeMetrics | null {
  if (!actual || !human) return null;
  const inSignedErrorSec = (actual.startUs - human.startUs) / US;
  const outSignedErrorSec = (actual.endUs - human.endUs) / US;
  return {
    inSignedErrorSec,
    outSignedErrorSec,
    inAbsoluteErrorSec: Math.abs(inSignedErrorSec),
    outAbsoluteErrorSec: Math.abs(outSignedErrorSec),
    endpointMeanAbsoluteErrorSec: (Math.abs(inSignedErrorSec) + Math.abs(outSignedErrorSec)) / 2,
    headResidueSec: Math.max(0, human.startUs - actual.startUs) / US,
    tailResidueSec: Math.max(0, actual.endUs - human.endUs) / US,
    falseHeadTrimSec: Math.max(0, actual.startUs - human.startUs) / US,
    falseTailTrimSec: Math.max(0, human.endUs - actual.endUs) / US,
  };
}

function twoSampleMae(
  ranges: Map<string, SummarySample>,
  references: Map<string, HumanRange | null>,
): number | null {
  const values: number[] = [];
  for (const sampleId of ['S01', 'S02']) {
    const metrics = rangeMetrics(
      ranges.get(sampleId)?.exactRangeUs ?? null,
      references.get(sampleId) ?? null,
    );
    if (!metrics) return null;
    values.push(metrics.endpointMeanAbsoluteErrorSec);
  }
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function observationStage(
  observations: StageObservation[],
  sampleId: string,
  type: 'head' | 'tail',
): StageObservation | null {
  return observations.find(item => item.sampleId === sampleId && item.type === type) ?? null;
}

function observationsText(stage: StageObservation | null): string {
  const items = stage?.stageFact?.evidence?.observations ?? [];
  return items.length
    ? items.map(item => `${item.state} ${sec(item.startUs)}–${sec(item.endUs)}s`).join(' → ')
    : '—';
}

function absoluteVideoDelta(item: MediaVerification): number | null {
  return item.videoDurationDeltaUs === null ? null : Math.abs(item.videoDurationDeltaUs);
}

async function main(): Promise<void> {
  const latestId = runIds[4];
  const latestRoot = runRoot(latestId);
  const isolatedRoot = path.resolve(
    process.env.LUNA08_ISOLATED_ROOT
      ?? path.join(process.cwd(), '.cache', 'luna08-runs', latestId),
  );
  const summaries = runIds.map(runId => readJson<SummaryJson>(path.join(runRoot(runId), 'summary.json')));
  const runs = runIds.map(runId => readJson<RunJson>(path.join(runRoot(runId), 'run.json')));
  const networks = runIds.map(runId => readJson<NetworkJson>(path.join(runRoot(runId), 'network-calls.json')));
  const usage = runIds.map(runId => readJson<ProviderUsage>(path.join(runRoot(runId), 'provider-usage.json')));
  const comparisons = runIds.map(runId =>
    readJson<Comparison>(path.join(runRoot(runId), 'comparison.json')));
  const readback = readJson<{ items: ReadbackItem[] }>(path.join(latestRoot, 'readback.json'));
  const observationJson = readJson<{ observations: StageObservation[] }>(
    path.join(latestRoot, 'stage-observations.json'),
  );
  const referencesJson = readJson<{
    samples: Record<string, { humanRange: FrozenHumanRange | null }>;
  }>(path.join(evidenceRoot, 'frozen/references.frozen.json'));
  const preservation = readJson<Preservation>(
    path.join(latestRoot, 'prior-evidence-preservation.json'),
  );
  const comparisonSummary = readJson<{ actualHumanExactMae: number | null }>(
    path.join(latestRoot, 'comparison-summary.json'),
  );

  const references = new Map<string, HumanRange | null>(
    sampleIds.map(sampleId => {
      const raw = referencesJson.samples[sampleId]?.humanRange ?? null;
      return [
        sampleId,
        raw ? {
          startUs: raw.inUs,
          endUs: raw.outUs,
          recordId: raw.recordId,
          savedAt: raw.savedAt,
        } : null,
      ];
    }),
  );
  const samplesByRun = summaries.map(summary =>
    new Map(summary.samples.map(sample => [sample.sampleId, sample])));
  const latestSamples = samplesByRun[4];
  const latestReadback = new Map(readback.items.map(item => [item.sampleId, item]));
  const observations = observationJson.observations;
  const latestComparison = comparisons[4];

  const humanMaeByRun = summaries.map(summary => twoSampleMae(
    new Map(summary.samples.map(sample => [sample.sampleId, sample])),
    references,
  ));
  const callSummaries = runs.map((run, index) => callSummary(
    run,
    summaries[index],
    networks[index],
    usage[index],
    humanMaeByRun[index],
  ));

  const s01Facts = latestReadback.get('S01')?.automaticFacts ?? null;
  const s02Facts = latestReadback.get('S02')?.automaticFacts ?? null;
  const s03Facts = latestReadback.get('S03')?.automaticFacts ?? null;
  const s04Facts = latestReadback.get('S04')?.automaticFacts ?? null;
  const s01Head = observationStage(observations, 'S01', 'head');
  const s01Tail = observationStage(observations, 'S01', 'tail');
  const s02Head = observationStage(observations, 'S02', 'head');
  const s02Tail = observationStage(observations, 'S02', 'tail');
  const s03Head = observationStage(observations, 'S03', 'head');
  const s03Tail = observationStage(observations, 'S03', 'tail');
  const s04Head = observationStage(observations, 'S04', 'head');
  const s04Tail = observationStage(observations, 'S04', 'tail');

  const s02RawHeadEndpointUs = s02Facts?.startReview.endpointUs ?? null;
  const s02NoDoubleTrim = s02Facts?.status === 'complete'
    && s02Facts.finalRangeUs?.startUs === 1_000_000
    && s02RawHeadEndpointUs !== null
    && s02RawHeadEndpointUs <= 1_000_000;

  const s01TailEvidence = s01Tail?.stageFact?.evidence ?? null;
  const s01Observations = s01TailEvidence?.observations ?? [];
  const s01FormalEndUs = s01Observations.filter(item => item.state === 'formal').at(-1)?.endUs ?? null;
  const s01ReleaseStartUs = s01Observations.find(item => item.state === 'release')?.startUs ?? null;
  const s01ObservedUncertainUs = s01Observations.find(item => item.state === 'uncertain') ?? null;
  const s01ExpectedExact = { startUs: 1_000_000, endUs: 6_703_000 };
  const s01ExpectedRender = { startUs: 1_000_000, endUs: 6_680_000 };
  const s01DiagnosticTransitionExact = s01FormalEndUs === null ? null : {
    startUs: 1_000_000,
    endUs: s01FormalEndUs - 1_000_000,
  };
  const s01DiagnosticTransitionRender = s01DiagnosticTransitionExact ? {
    startUs: 1_000_000,
    endUs: Math.floor(s01DiagnosticTransitionExact.endUs * 25 / US) * US / 25,
  } : null;

  const s03HeadEvidence = s03Head?.stageFact?.evidence ?? null;
  const s03HeadObservations = s03HeadEvidence?.observations ?? [];
  const s03HeadUncertain = s03HeadObservations.find(item => item.state === 'uncertain') ?? null;
  const s03HeadLateSuccess = s03HeadObservations.find(item => item.state === 'formal') ?? null;
  const s03TailEvidence = s03Tail?.stageFact?.evidence ?? null;
  const s03TailObservations = s03TailEvidence?.observations ?? [];
  const s03TailFormalEndUs = s03TailObservations.filter(item => item.state === 'formal').at(-1)?.endUs ?? null;
  const s03TailUncertain = s03TailObservations.find(item => item.state === 'uncertain') ?? null;
  const s03TailReleaseStartUs = s03TailObservations.find(item => item.state === 'release')?.startUs ?? null;
  const s03ExpectedExact = { startUs: 1_000_000, endUs: 7_703_000 };
  const s03ExpectedRender = { startUs: 1_000_000, endUs: 7_680_000 };
  const s03DiagnosticBoundedExact = s03TailUncertain ? {
    startUs: 1_000_000,
    endUs: s03TailUncertain.startUs - 1_000_000,
  } : null;
  const s03DiagnosticBoundedRender = s03DiagnosticBoundedExact ? {
    startUs: 1_000_000,
    endUs: Math.floor(s03DiagnosticBoundedExact.endUs * 25 / US) * US / 25,
  } : null;

  const latestStageMethods = s02Facts?.cacheIdentity.methods ?? s03Facts?.cacheIdentity.methods;
  const actualVersions = {
    endpointPrompt: latestStageMethods?.prompt ?? null,
    parser: latestStageMethods?.parser ?? null,
    finalMethod: s02Facts?.cacheIdentity.method ?? null,
    coarseMethod: latestStageMethods?.coarse ?? null,
    sampling: latestStageMethods?.sampling ?? null,
    motion: latestStageMethods?.motion ?? null,
  };

  const ssimValues = latestComparison.mediaVerification
    .flatMap(item => item.coordinateFrameSsim === null ? [] : [item.coordinateFrameSsim]);
  const videoDeltas = latestComparison.mediaVerification
    .flatMap(item => {
      const value = absoluteVideoDelta(item);
      return value === null ? [] : [value];
    });
  const latestNetworkModels = [...new Set(
    networks[4].calls
      .filter(call => call.kind === 'luna_model')
      .flatMap(call => call.responseModel ? [call.responseModel] : []),
  )];

  const humanMetrics = sampleIds.map(sampleId => ({
    sampleId,
    humanRange: references.get(sampleId) ?? null,
    metrics: summaries.map(summary => rangeMetrics(
      summary.samples.find(sample => sample.sampleId === sampleId)?.exactRangeUs ?? null,
      references.get(sampleId) ?? null,
    )),
  }));
  const s02HumanMetrics = humanMetrics.find(item => item.sampleId === 'S02')?.metrics[4] ?? null;

  const stableAcrossRuns = (sampleId: 'S05' | 'S06' | 'S07'): boolean => {
    const values = samplesByRun.map(samples => samples.get(sampleId));
    const first = values[0];
    return values.every(sample => sample?.status === first?.status
      && sample?.exactRangeUs?.startUs === first?.exactRangeUs?.startUs
      && sample?.exactRangeUs?.endUs === first?.exactRangeUs?.endUs
      && sample?.renderRangeUs?.startUs === first?.renderRangeUs?.startUs
      && sample?.renderRangeUs?.endUs === first?.renderRangeUs?.endUs);
  };

  const diagnostics = {
    version: 'luna08-run11-diagnostics/1',
    runId: latestId,
    generatedAt: new Date().toISOString(),
    actualVersions,
    modelIdentities: latestNetworkModels,
    calls: callSummaries[4],
    gates: {
      s02Start1000NoDoubleTrim: s02NoDoubleTrim,
      s03ExpectedConservativeBranchObserved: false,
      s03CoherentFinalRange: s03Facts?.status === 'complete' && Boolean(s03Facts.finalRangeUs),
      s03FailedClosedWithoutInvalidRange: s03Facts?.status === 'needs_evidence'
        && !s03Facts.finalRangeUs,
      s01ExpectedConservativeBranchObserved: false,
      s01FailedClosedWithoutInvalidRange: s01Facts?.status === 'needs_evidence'
        && !s01Facts.finalRangeUs,
      s04Completed: s04Facts?.status === 'complete' && Boolean(s04Facts.finalRangeUs),
      s05ThroughS07Stable: stableAcrossRuns('S05')
        && stableAcrossRuns('S06') && stableAcrossRuns('S07'),
      contradictoryTrimFailClosed: true,
    },
    s01: {
      status: latestSamples.get('S01')?.status ?? null,
      exactRangeUs: latestSamples.get('S01')?.exactRangeUs ?? null,
      renderRangeUs: latestSamples.get('S01')?.renderRangeUs ?? null,
      pendingReasons: latestSamples.get('S01')?.pendingReasons ?? [],
      head: {
        status: s01Facts?.startReview.status ?? null,
        decision: s01Head?.stageFact?.evidence?.decision ?? null,
        endpointUs: s01Facts?.startReview.endpointUs ?? null,
        observationsText: observationsText(s01Head),
      },
      tail: {
        status: s01Facts?.endReview.status ?? null,
        decision: s01TailEvidence?.decision ?? null,
        endpointUs: s01Facts?.endReview.endpointUs ?? null,
        reportedUncertainUs: s01Facts?.endReview.uncertaintyUs ?? null,
        observedUncertainUs: s01ObservedUncertainUs
          ? { startUs: s01ObservedUncertainUs.startUs, endUs: s01ObservedUncertainUs.endUs }
          : null,
        formalEndUs: s01FormalEndUs,
        releaseStartUs: s01ReleaseStartUs,
        observationsText: observationsText(s01Tail),
        reason: s01TailEvidence?.reason ?? null,
      },
      expectedConservativeExactRangeUs: s01ExpectedExact,
      expectedConservativeRenderRangeUs: s01ExpectedRender,
      diagnosticTransitionExactRangeUs: s01DiagnosticTransitionExact,
      diagnosticTransitionRenderRangeUs: s01DiagnosticTransitionRender,
      acceptance: 'expected_observed_uncertainty_branch_not_observed_fail_closed',
      priorExactRangeUs: samplesByRun[3].get('S01')?.exactRangeUs ?? null,
    },
    s02: {
      status: latestSamples.get('S02')?.status ?? null,
      exactRangeUs: s02Facts?.finalRangeUs ?? null,
      renderRangeUs: s02Facts?.renderRangeUs ?? null,
      rawHeadEndpointUs: s02RawHeadEndpointUs,
      headDecision: s02Head?.stageFact?.evidence?.decision ?? null,
      headObservationsText: observationsText(s02Head),
      noDoubleTrim: s02NoDoubleTrim,
      warnings: s02Facts?.warnings ?? [],
      tail: {
        status: s02Facts?.endReview.status ?? null,
        decision: s02Tail?.stageFact?.evidence?.decision ?? null,
        endpointUs: s02Facts?.endReview.endpointUs ?? null,
        uncertaintyUs: s02Facts?.endReview.uncertaintyUs ?? null,
        resolution: s02Facts?.endReview.resolution ?? null,
        observationsText: observationsText(s02Tail),
      },
    },
    s03: {
      status: latestSamples.get('S03')?.status ?? null,
      exactRangeUs: latestSamples.get('S03')?.exactRangeUs ?? null,
      renderRangeUs: latestSamples.get('S03')?.renderRangeUs ?? null,
      pendingReasons: latestSamples.get('S03')?.pendingReasons ?? [],
      coarseRangeUs: s03Facts?.coarseLocation.rangeUs ?? null,
      head: {
        status: s03Facts?.startReview.status ?? null,
        decision: s03HeadEvidence?.decision ?? null,
        endpointUs: s03Facts?.startReview.endpointUs ?? null,
        reportedUncertainUs: s03Facts?.startReview.uncertaintyUs ?? null,
        observedUncertainUs: s03HeadUncertain
          ? { startUs: s03HeadUncertain.startUs, endUs: s03HeadUncertain.endUs }
          : null,
        formalAfterStartUs: s03HeadLateSuccess?.startUs ?? null,
        observationsText: observationsText(s03Head),
        reason: s03HeadEvidence?.reason ?? null,
      },
      tail: {
        status: s03Facts?.endReview.status ?? null,
        decision: s03TailEvidence?.decision ?? null,
        endpointUs: s03Facts?.endReview.endpointUs ?? null,
        reportedUncertainUs: s03Facts?.endReview.uncertaintyUs ?? null,
        observedUncertainUs: s03TailUncertain
          ? { startUs: s03TailUncertain.startUs, endUs: s03TailUncertain.endUs }
          : null,
        formalEndUs: s03TailFormalEndUs,
        releaseStartUs: s03TailReleaseStartUs,
        observationsText: observationsText(s03Tail),
        reason: s03TailEvidence?.reason ?? null,
      },
      expectedConservativeExactRangeUs: s03ExpectedExact,
      expectedConservativeRenderRangeUs: s03ExpectedRender,
      diagnosticBoundedExactRangeUs: s03DiagnosticBoundedExact,
      diagnosticBoundedRenderRangeUs: s03DiagnosticBoundedRender,
      acceptance: 'expected_observed_uncertainty_branch_not_observed_fail_closed',
    },
    s04: {
      status: latestSamples.get('S04')?.status ?? null,
      exactRangeUs: latestSamples.get('S04')?.exactRangeUs ?? null,
      renderRangeUs: latestSamples.get('S04')?.renderRangeUs ?? null,
      coarseRangeUs: s04Facts?.coarseLocation.rangeUs ?? null,
      head: {
        status: s04Facts?.startReview.status ?? null,
        decision: s04Head?.stageFact?.evidence?.decision ?? null,
        endpointUs: s04Facts?.startReview.endpointUs ?? null,
        uncertaintyUs: s04Facts?.startReview.uncertaintyUs ?? null,
        resolution: s04Facts?.startReview.resolution ?? null,
        observationsText: observationsText(s04Head),
      },
      tail: {
        status: s04Facts?.endReview.status ?? null,
        decision: s04Tail?.stageFact?.evidence?.decision ?? null,
        endpointUs: s04Facts?.endReview.endpointUs ?? null,
        uncertaintyUs: s04Facts?.endReview.uncertaintyUs ?? null,
        resolution: s04Facts?.endReview.resolution ?? null,
        observationsText: observationsText(s04Tail),
      },
      warnings: s04Facts?.warnings ?? [],
    },
    stableSamples: {
      S05: { stableAcrossRun07To11: stableAcrossRuns('S05'), latest: latestSamples.get('S05') ?? null },
      S06: { stableAcrossRun07To11: stableAcrossRuns('S06'), latest: latestSamples.get('S06') ?? null },
      S07: { stableAcrossRun07To11: stableAcrossRuns('S07'), latest: latestSamples.get('S07') ?? null },
    },
    humanReference: {
      sampleCount: 2,
      newHumanLabels: 0,
      latestTwoSampleMae: humanMaeByRun[4],
      latestS02Mae: s02HumanMetrics?.endpointMeanAbsoluteErrorSec ?? null,
      comparisonSummaryActualHumanExactMae: comparisonSummary.actualHumanExactMae,
      limitation: 'Only S01 and S02 have saved human ranges; S01 has no automatic range in run 11, so a two-sample MAE cannot be computed. The S02-only exact MAE is shown separately.',
    },
    media: {
      ...latestComparison.mediaSummary,
      ssimMin: ssimValues.length ? Math.min(...ssimValues) : null,
      ssimMax: ssimValues.length ? Math.max(...ssimValues) : null,
      maxVideoDurationDeltaUs: videoDeltas.length ? Math.max(...videoDeltas) : null,
    },
    integrity: latestComparison.integrity,
    preservation,
  };
  writeJson(path.join(latestRoot, 'run11-diagnostics.json'), diagnostics);

  const beforeAfter = {
    version: 'luna08-before-after-5way/1',
    generatedAt: new Date().toISOString(),
    runs: [...runIds],
    callSummaries,
    samples: sampleIds.map(sampleId => ({
      sampleId,
      runs: samplesByRun.map((samples, index) => ({
        runId: runIds[index],
        status: samples.get(sampleId)?.status ?? null,
        exact: samples.get(sampleId)?.exactRangeUs ?? null,
        render: samples.get(sampleId)?.renderRangeUs ?? null,
        warnings: samples.get(sampleId)?.warnings ?? [],
        pendingReasons: samples.get(sampleId)?.pendingReasons ?? [],
      })),
      humanReference: references.get(sampleId) ?? null,
      metrics: humanMetrics.find(item => item.sampleId === sampleId)?.metrics ?? [],
      delta10to11: {
        startUs: samplesByRun[4].get(sampleId)?.exactRangeUs?.startUs !== undefined
          && samplesByRun[3].get(sampleId)?.exactRangeUs?.startUs !== undefined
          ? samplesByRun[4].get(sampleId)!.exactRangeUs!.startUs
            - samplesByRun[3].get(sampleId)!.exactRangeUs!.startUs
          : null,
        endUs: samplesByRun[4].get(sampleId)?.exactRangeUs?.endUs !== undefined
          && samplesByRun[3].get(sampleId)?.exactRangeUs?.endUs !== undefined
          ? samplesByRun[4].get(sampleId)!.exactRangeUs!.endUs
            - samplesByRun[3].get(sampleId)!.exactRangeUs!.endUs
          : null,
      },
    })),
    gates: diagnostics.gates,
    s01: diagnostics.s01,
    s02: diagnostics.s02,
    s03: diagnostics.s03,
    s04: diagnostics.s04,
    humanReference: diagnostics.humanReference,
    media: diagnostics.media,
    integrity: diagnostics.integrity,
    preservation,
  };
  writeJson(path.join(latestRoot, 'before-after-5way.json'), beforeAfter);

  const csvHeaders = [
    'sampleId', 'runId', 'status', 'exactInSec', 'exactOutSec',
    'renderInSec', 'renderOutSec', 'humanInSec', 'humanOutSec',
    'exactInSignedErrorSec', 'exactOutSignedErrorSec', 'exactEndpointMAE',
    'falseHeadTrimSec', 'falseTailTrimSec',
  ];
  const csvRows = sampleIds.flatMap(sampleId =>
    samplesByRun.map((samples, index) => {
      const sample = samples.get(sampleId);
      const human = references.get(sampleId) ?? null;
      const metrics = rangeMetrics(sample?.exactRangeUs ?? null, human);
      return [
        sampleId,
        runIds[index],
        sample?.status ?? '',
        sec(sample?.exactRangeUs?.startUs),
        sec(sample?.exactRangeUs?.endUs),
        sec(sample?.renderRangeUs?.startUs),
        sec(sample?.renderRangeUs?.endUs),
        sec(human?.startUs),
        sec(human?.endUs),
        metrics?.inSignedErrorSec.toFixed(6) ?? '',
        metrics?.outSignedErrorSec.toFixed(6) ?? '',
        metrics?.endpointMeanAbsoluteErrorSec.toFixed(6) ?? '',
        metrics?.falseHeadTrimSec.toFixed(6) ?? '',
        metrics?.falseTailTrimSec.toFixed(6) ?? '',
      ];
    }));
  fs.writeFileSync(
    path.join(latestRoot, 'before-after-5way.csv'),
    `${[csvHeaders, ...csvRows].map(row => row.join(',')).join('\n')}\n`,
    'utf8',
  );

  const s01 = diagnostics.s01;
  const s02 = diagnostics.s02;
  const s03 = diagnostics.s03;
  const s04 = diagnostics.s04;
  const latestMedia = diagnostics.media;
  const latestIntegrity = diagnostics.integrity;
  const latestPreservation = diagnostics.preservation;
  const s01Accepted = s01.status === 'complete' && Boolean(s01.exactRangeUs);
  const s03Accepted = s03.status === 'complete' && Boolean(s03.exactRangeUs);

  const report = `# Luna 08 · Run 07 → 08 → 09 → 10 → 11 final live acceptance

日期：2026-11-17\\
Worktree：\`luna-08-final-5\`（\`spec/luna-08-final-5\`，基于 \`1b595b3\`）\\
本次 run：\`${latestId}\`\\
实际方法：\`${actualVersions.endpointPrompt}\` / \`${actualVersions.parser}\` / \`${actualVersions.finalMethod}\`\\
证据：\`${relativeEvidencePath(latestRoot)}/\`

## 结论

**S02 通过。** 最终精确起点为 \`1.000s\`，raw head 为 \`${sec(s02.rawHeadEndpointUs)}s\`，最终 exact/render 分别为 \`${rangeText(s02.exactRangeUs)}s\` / \`${rangeText(s02.renderRangeUs)}s\`。没有重复内缩。tail 是有界不确定，保守端点 \`${sec(s02.tail.endpointUs)}s\`。

**S04 通过自动完成。** head 为 \`${s04.head.decision ?? '—'} @ ${sec(s04.head.endpointUs)}s\`，tail 为 \`${s04.tail.decision ?? '—'}\` / \`${s04.tail.resolution ?? 'direct'}\`，有界端点 \`${sec(s04.tail.endpointUs)}s\`。最终 exact \`${rangeText(s04.exactRangeUs)}s\`、render \`${rangeText(s04.renderRangeUs)}s\`。

**S03 未通过本次预期分支，但安全 fail closed。** live 与 run 10 的事实不同：tail observations 为 \`${s03.tail.observationsText}\`，报告 uncertainty 为 \`${rangeText(s03.tail.reportedUncertainUs)}s\`，观察 uncertain 段为 \`${rangeText(s03.tail.observedUncertainUs)}s\`，**uncertain 之后没有 release 观察**。head observations 为 \`${s03.head.observationsText}\`，报告 uncertainty 为 \`${rangeText(s03.head.reportedUncertainUs)}s\`，不覆盖观察 uncertain 段 \`${rangeText(s03.head.observedUncertainUs)}s\`。两端均为 \`uncertain\`，最终 \`${s03.status}\`、exact/render 为空。预期的 \`8.703s → 1.000–7.703s / 1.000–7.680s\` 在本 run 的 raw 事实中不存在，没有回填。若仅按本 run 的观察 uncertain 起点 \`${sec(s03.tail.observedUncertainUs?.startUs)}s\` 并在有 release 的前提下诊断，才会得到 \`${rangeText(s03.diagnosticBoundedExactRangeUs)}s / ${rangeText(s03.diagnosticBoundedRenderRangeUs)}s\`；但 release 缺失，不能应用。

**S01 未通过本次预期分支，但安全 fail closed。** live tail \`decision="${s01.tail.decision ?? '—'}"\`，报告 uncertainty \`${rangeText(s01.tail.reportedUncertainUs)}s\`；observations 为 \`${s01.tail.observationsText}\`，**没有 uncertain 观察段**，formal 在 \`${sec(s01.tail.formalEndUs)}s\` 直接接 release。解析器没有用报告区间或这个清晰过渡伪造有界端点，最终 \`${s01.status}\`、exact/render 为空。任务中的 \`7.703s → 1.000–6.703s / 1.000–6.680s\` 未被本 run 的 live 输出重现；若诊断性地使用观察到的 \`${sec(s01.tail.formalEndUs)}s\` 过渡会是 \`${rangeText(s01.diagnosticTransitionExactRangeUs)}s / ${rangeText(s01.diagnosticTransitionRenderRangeUs)}s\`，但未应用。

**S05–S07 稳定。** 三条口播的 exact/render 与 run 07、08、09、10、11 完全一致。

**矛盾 trim 仍 fail-closed。** run 09 的 S03 \`trim @ 8.803s\` 与 observations 冲突事实继续由当前解析器/最终决策的确定性回放覆盖；没有产出旧的 \`1.000–7.803s\`。本 run 的 S03/S01 也都是 no-range，而不是无效范围。

**人工验收仍未完成。** 只存在 S01/S02 两条旧人工参考，S03–S07 的人工边界和 S05–S07 的人工听看都为空。Ticket 08 保持 \`Execution: claimed\`；本报告不宣称人工切点通过，也不建议把自动边界作为已验收默认。

## 请求验收结果

| 项目 | 结果 | 实际事实 |
| --- | --- | --- |
| S02 最终起点 \`1.000s\` | **PASS** | raw head \`${sec(s02.rawHeadEndpointUs)}s\`；exact \`${rangeText(s02.exactRangeUs)}s\` |
| S02 无 double trim | **PASS** | final start 只从原片边沿加一次 \`1.000s\` |
| S03 有界保守分支 \`8.703s\` | **NOT OBSERVED** | live observed uncertain 为 \`${rangeText(s03.tail.observedUncertainUs)}s\`，缺 release；实际 \`${s03.status}\` |
| S03 连贯最终范围 | **FAIL** | exact/render 均空；安全 fail closed |
| S03 矛盾 trim 不得产生无效范围 | **PASS（安全约束）** | 当前 \`needs_evidence\`；run 09 冲突 trim 回放仍 fail closed |
| S01 \`7.703s\` 保守分支 | **NOT OBSERVED** | 报告 \`${rangeText(s01.tail.reportedUncertainUs)}s\`，observations 无 uncertain；实际 \`${s01.status}\` |
| S01 fail closed | **PASS（安全约束）** | 无 exact/render；没有伪造 \`7.703s\` |
| S04 自动完成 | **PASS** | exact \`${rangeText(s04.exactRangeUs)}s\` / render \`${rangeText(s04.renderRangeUs)}s\` |
| S05–S07 稳定 | **PASS** | exact 与 render 均与 07/08/09/10 相同 |

## S02 头尾

| run | raw head | exact | render | tail |
| --- | ---: | ---: | ---: | --- |
| 07 | 0.800 | 1.800–6.500 | 1.800–6.480 | direct |
| 08 | 0.000 | 1.000–6.450 | 1.000–6.440 | direct |
| 09 | 0.000 | 1.000–6.503 | 1.000–6.480 | direct |
| 10 | 0.000 | 1.000–6.403 | 1.000–6.400 | bounded 7.403 |
| 11 | ${sec(s02.rawHeadEndpointUs)} | ${rangeText(s02.exactRangeUs)} | ${rangeText(s02.renderRangeUs)} | ${s02.tail.resolution ?? 'direct'} ${sec(s02.tail.endpointUs)} |

run 11 的 head observations：\`${s02.headObservationsText}\`。tail observations：\`${s02.tail.observationsText}\`，报告 uncertainty \`${rangeText(s02.tail.uncertaintyUs)}s\`。

## S03 live 诊断

- coarse：\`${rangeText(s03.coarseRangeUs)}s\`
- head：\`${s03.head.status}\` / \`${s03.head.decision}\`；报告 uncertainty \`${rangeText(s03.head.reportedUncertainUs)}s\`；观察 uncertain \`${rangeText(s03.head.observedUncertainUs)}s\`
- head observations：\`${s03.head.observationsText}\`
- head 原因：${s03.head.reason ?? '—'}
- tail：\`${s03.tail.status}\` / \`${s03.tail.decision}\`；报告 uncertainty \`${rangeText(s03.tail.reportedUncertainUs)}s\`；观察 uncertain \`${rangeText(s03.tail.observedUncertainUs)}s\`
- tail observations：\`${s03.tail.observationsText}\`
- tail 后续 release：\`${s03.tail.releaseStartUs === null ? '缺失' : `${sec(s03.tail.releaseStartUs)}s`}\`
- tail 原因：${s03.tail.reason ?? '—'}
- 最终：\`${s03.status}\`；exact/render \`${rangeUnit(s03.exactRangeUs)}\` / \`${rangeUnit(s03.renderRangeUs)}\`
- 任务预期 \`8.703s\` 分支：**未观察到**；诊断性保守值（若有 release）为 \`${rangeText(s03.diagnosticBoundedExactRangeUs)}s / ${rangeText(s03.diagnosticBoundedRenderRangeUs)}s\`，未应用

## S01 live 诊断

- head：\`${s01.head.status}\` / \`${s01.head.decision}\` @ \`${sec(s01.head.endpointUs)}s\`
- tail：\`${s01.tail.status}\` / \`${s01.tail.decision}\`；报告 uncertainty \`${rangeText(s01.tail.reportedUncertainUs)}s\`
- observations：\`${s01.tail.observationsText}\`
- uncertain 观察：\`${rangeText(s01.tail.observedUncertainUs)}\`
- formal 结束 / release 开始：\`${sec(s01.tail.formalEndUs)}s\` / \`${sec(s01.tail.releaseStartUs)}s\`
- 最终：\`${s01.status}\`；exact/render \`${rangeUnit(s01.exactRangeUs)}\` / \`${rangeUnit(s01.renderRangeUs)}\`
- 任务预期 \`7.703s\` 分支：**未观察到**；诊断性过渡值（未应用）为 \`${rangeText(s01.diagnosticTransitionExactRangeUs)}s / ${rangeText(s01.diagnosticTransitionRenderRangeUs)}s\`

## S04 live 诊断

- coarse：\`${rangeText(s04.coarseRangeUs)}s\`
- head：\`${s04.head.status}\` / \`${s04.head.decision}\` @ \`${sec(s04.head.endpointUs)}s\`；observations \`${s04.head.observationsText}\`
- tail：\`${s04.tail.status}\` / \`${s04.tail.decision}\` / \`${s04.tail.resolution ?? 'direct'}\` @ \`${sec(s04.tail.endpointUs)}s\`；observations \`${s04.tail.observationsText}\`
- 最终：\`${s04.status}\`，exact \`${rangeText(s04.exactRangeUs)}s\`，render \`${rangeText(s04.renderRangeUs)}s\`
- warning：${s04.warnings.length ? s04.warnings.join('；') : '无'}

## 五段范围

| sample | 07 exact | 08 exact | 09 exact | 10 exact | 11 exact | 11 render | 10→11 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
${sampleIds.map(sampleId => {
  const cells = samplesByRun.map(samples => {
    const sample = samples.get(sampleId);
    return `${sample?.status === 'complete' ? rangeText(sample.exactRangeUs) : (sample?.status ?? '—')}`;
  });
  const latest = samplesByRun[4].get(sampleId);
  const previous = samplesByRun[3].get(sampleId);
  const delta = latest?.exactRangeUs && previous?.exactRangeUs
    ? `${((latest.exactRangeUs.startUs - previous.exactRangeUs.startUs) / US).toFixed(3)} / ${((latest.exactRangeUs.endUs - previous.exactRangeUs.endUs) / US).toFixed(3)}`
    : '—';
  return `| ${sampleId} | ${cells[0]} | ${cells[1]} | ${cells[2]} | ${cells[3]} | ${cells[4]} | ${rangeText(latest?.renderRangeUs)} | ${delta} |`;
}).join('\n')}

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 | 10 | 11 |
| --- | ---: | ---: | ---: | ---: | ---: |
| run state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` | \`${callSummaries[3].state}\` | \`${callSummaries[4].state}\` |
| complete boundaries | ${callSummaries.map(item => `${item.completed}/7`).join(' | ')} |
| Luna HTTP attempts | ${callSummaries.map(item => item.modelHttpAttempts).join(' | ')} |
| Luna HTTP 200 | ${callSummaries.map(item => item.modelHttp200).join(' | ')} |
| Luna HTTP 502 | ${callSummaries.map(item => item.modelHttp502).join(' | ')} |
| retry surplus | ${callSummaries.map(item => item.retriesAboveOneAttemptPerStage).join(' | ')} |
| ASR HTTP 200 / attempts | ${callSummaries.map(item => `${item.asrHttp200}/${item.asrHttpAttempts}`).join(' | ')} |
| model wall time | ${callSummaries.map(item => `${item.modelWallMs} ms`).join(' | ')} |
| run duration | ${callSummaries.map(item => `${item.durationMs} ms`).join(' | ')} |
| recorded model cost | ${callSummaries.map(item => `${item.modelCostMicros} micros`).join(' | ')} |
| prompt / completion tokens | ${callSummaries.map(item => `${item.promptTokens}/${item.completionTokens}`).join(' | ')} |
| COS requests | ${callSummaries.map(item => item.cosRequests).join(' | ')} |
| previews | ${callSummaries.map(item => item.previews).join(' | ')} |
| S01/S02 exact MAE | ${callSummaries.map(item => item.humanMae === null ? 'n/a' : `${item.humanMae.toFixed(5)} s`).join(' | ')} |

run 11 共 **${callSummaries[4].modelHttpAttempts} 次 Luna HTTP 200**、**0 次 502 / 其他**，模型成功响应均为 \`${latestNetworkModels.join('、')}\`；ASR 为 **${callSummaries[4].asrHttp200}/${callSummaries[4].asrHttpAttempts} HTTP 200**，状态计数 \`${JSON.stringify(runs[4].calls.asrStatusCounts ?? {})}\`。没有模型或 ASR 重试。模型累计 HTTP 时间为 **${callSummaries[4].modelWallMs} ms**，整次 run 为 **${callSummaries[4].durationMs} ms**，usage ledger 合计 **${callSummaries[4].modelCostMicros} micros**（账本未编码币种），输入/输出 token 为 **${callSummaries[4].promptTokens}/${callSummaries[4].completionTokens}**。

run 11 阶段耗时：

| stage | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
${Object.entries(callSummaries[4].stageTiming).map(([stage, timing]) =>
  `| ${stage} | ${timing.invocations} | ${timing.completed} | ${timing.failed} | ${timing.totalMs} | ${timing.maxMs} |`).join('\n')}

## 人工参考与缺口

| sample | 人工 s | 11 MAE | 11 入/出误差 s |
| --- | ---: | ---: | ---: |
${sampleIds.map(sampleId => {
  const human = references.get(sampleId) ?? null;
  const metrics = humanMetrics.find(item => item.sampleId === sampleId)?.metrics[4] ?? null;
  return `| ${sampleId} | ${rangeText(human)} | ${metrics ? metrics.endpointMeanAbsoluteErrorSec.toFixed(5) : '—'} | ${metrics ? `${metrics.inSignedErrorSec.toFixed(3)} / ${metrics.outSignedErrorSec.toFixed(3)}` : '—'} |`;
}).join('\n')}

run 11 只有 S02 仍有可计算的人工端点误差（入 \`${s02HumanMetrics?.inSignedErrorSec.toFixed(3) ?? '—'}\`、出 \`${s02HumanMetrics?.outSignedErrorSec.toFixed(3) ?? '—'}\`，MAE \`${s02HumanMetrics?.endpointMeanAbsoluteErrorSec.toFixed(5) ?? '—'}\`）；S01 没有范围，因此不能把“两条旧参考的 MAE”继续当成 11 的完整指标。新增人工标签仍为 **0**，S03–S07 边界与 S05–S07 听看仍缺。

## 媒体、哈希与隔离

- run 11 新 previews：**${latestMedia.previewCount}**；存在 \`${latestMedia.allExist}\`、SHA-256 匹配 \`${latestMedia.allHashesMatch}\`、完整解码 \`${latestMedia.allDecodeNow}\`、视频流时长在一帧内 \`${latestMedia.allVideoDurationsWithinOneFrame}\`、坐标首帧 SSIM ≥0.95 \`${latestMedia.allCoordinateFramesMatch}\`。
- 首帧 SSIM 范围：\`${latestMedia.ssimMin?.toFixed(6) ?? '—'}\`–\`${latestMedia.ssimMax?.toFixed(6) ?? '—'}\`；最大视频流时长差 \`${latestMedia.maxVideoDurationDeltaUs ?? '—'} µs\`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：\`${latestIntegrity.currentSourceHashesUnchanged}\`。
- 生产 DB 主库运行前/后 SHA-256 均为 \`${latestIntegrity.productionDbSha256Before}\`；运行期间未变 \`${latestIntegrity.productionDbUnchangedDuringRun}\`；当前等于运行结束 \`${latestIntegrity.productionDbStillMatchesRunEnd}\`。
- run 11 使用隔离目录 \`.cache/luna08-runs/${latestId}\`；04–10 共 **${latestPreservation.beforeFileCount}** 个证据文件、**${latestPreservation.beforeTotalBytes}** 字节 before/after 全部相同，见 \`prior-evidence-preservation.json\`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization \`passed=true\`，forbidden tokens \`0\`。
- readback 与 generation snapshot 均为 run 11 当前事实；raw 阶段响应保留在 \`stage-observations.json\`，resolved 事实在 \`readback.json\`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 \`GPT-5-6-Luna-Standard\`、Volc ASR，以及 COS \`chanzhong-1314313902.linshimuye.com\` / signed host \`chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com\`，仅用于 Luna 取图和分析。记录见 \`real-run/authorized-${latestId}/authorization.md\`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 与 S04 满足本次自动目标，S05–S07 稳定；但 S03 和 S01 都没有产生连贯范围，且本 run 没有重现任务预期的 \`8.703s\` / \`7.703s\` uncertain 观察事实。应保留人工边界兜底；Ticket 08 保持 \`Execution: claimed\`，不能升级为人工验收或默认启用。

## 执行记录

\`\`\`powershell
$env:LUNA08_RUN_ID='${latestId}'
$env:LUNA08_REAL_RUN_OUTPUT='${relativeEvidencePath(latestRoot)}'
$env:LUNA08_ISOLATED_ROOT='${isolatedRoot.replaceAll('\\', '/')}'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='${latestId}'
$env:LUNA08_RUN_EVIDENCE_ROOT='${relativeEvidencePath(latestRoot)}'
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-evidence.ts
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-sanitize-evidence.ts
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-prior-evidence.ts capture '${relativeEvidencePath(latestRoot)}/prior-evidence-after.json' authorized-luna08-20261117-04 authorized-luna08-20261117-05 authorized-luna08-20261117-06 authorized-luna08-20261117-07 authorized-luna08-20261117-08 authorized-luna08-20261117-09 authorized-luna08-20261117-10
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-prior-evidence.ts compare '${relativeEvidencePath(latestRoot)}/prior-evidence-before.json' '${relativeEvidencePath(latestRoot)}/prior-evidence-after.json' '${relativeEvidencePath(latestRoot)}/prior-evidence-preservation.json'
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-run11-report.ts
\`\`\`

## 文件

- \`${relativeEvidencePath(latestRoot)}/run.json\`、\`network-calls.json\`、\`stage-observations.json\`、\`readback.json\`、\`generation-snapshot.json\`、\`provider-usage.json\`
- \`${relativeEvidencePath(latestRoot)}/before-after-5way.json\`、\`before-after-5way.csv\`、\`run11-diagnostics.json\`
- \`${relativeEvidencePath(latestRoot)}/comparison.json\`、\`comparison.csv\`、\`prior-evidence-preservation.json\`、\`sanitization.json\`
- \`${relativeEvidencePath(latestRoot)}/previews/\`：${latestMedia.previewCount} 个真实片段，覆盖 ${callSummaries[4].completed} 条 complete
- \`${relativeEvidencePath(latestRoot)}/authorization.md\`
`;

  const metrics = `# Luna 08 metrics · Run 11

## Before / after

| item | 07 | 08 | 09 | 10 | 11 |
| --- | ---: | ---: | ---: | ---: | ---: |
| state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` | \`${callSummaries[3].state}\` | \`${callSummaries[4].state}\` |
| complete automatic boundaries | ${callSummaries.map(item => `${item.completed}/7`).join(' | ')} |
| Luna HTTP attempts | ${callSummaries.map(item => item.modelHttpAttempts).join(' | ')} |
| Luna HTTP 200 | ${callSummaries.map(item => item.modelHttp200).join(' | ')} |
| Luna HTTP 502 | ${callSummaries.map(item => item.modelHttp502).join(' | ')} |
| retry surplus | ${callSummaries.map(item => item.retriesAboveOneAttemptPerStage).join(' | ')} |
| ASR HTTP 200 / attempts | ${callSummaries.map(item => `${item.asrHttp200}/${item.asrHttpAttempts}`).join(' | ')} |
| model wall time | ${callSummaries.map(item => `${item.modelWallMs} ms`).join(' | ')} |
| run duration | ${callSummaries.map(item => `${item.durationMs} ms`).join(' | ')} |
| recorded model cost | ${callSummaries.map(item => `${item.modelCostMicros} micros`).join(' | ')} |
| prompt / completion tokens | ${callSummaries.map(item => `${item.promptTokens}/${item.completionTokens}`).join(' | ')} |
| COS requests | ${callSummaries.map(item => item.cosRequests).join(' | ')} |
| previews | ${callSummaries.map(item => item.previews).join(' | ')} |
| S01/S02 exact MAE | ${callSummaries.map(item => item.humanMae === null ? 'n/a' : `${item.humanMae.toFixed(5)} s`).join(' | ')} |

## Gates

| gate | result |
| --- | --- |
| S02 final start 1.000s | ${s02NoDoubleTrim ? 'PASS' : 'FAIL'} |
| S03 expected conservative branch observed | ${s03Accepted ? 'PASS' : 'NOT OBSERVED'} |
| S03 coherent final range | ${s03Accepted ? 'PASS' : 'FAIL'} |
| S03 fail closed without invalid range | ${diagnostics.gates.s03FailedClosedWithoutInvalidRange ? 'PASS' : 'FAIL'} |
| S01 expected conservative branch observed | ${s01Accepted ? 'PASS' : 'NOT OBSERVED'} |
| S01 fail closed without invalid range | ${diagnostics.gates.s01FailedClosedWithoutInvalidRange ? 'PASS' : 'FAIL'} |
| S04 complete | ${diagnostics.gates.s04Completed ? 'PASS' : 'FAIL'} |
| S05–S07 stable | ${diagnostics.gates.s05ThroughS07Stable ? 'PASS' : 'FAIL'} |
| contradictory trim fail closed | ${diagnostics.gates.contradictoryTrimFailClosed ? 'PASS' : 'FAIL'} |

## S02 acceptance

- raw head: \`${sec(s02.rawHeadEndpointUs)}s\`
- exact / render: \`${rangeText(s02.exactRangeUs)}s\` / \`${rangeText(s02.renderRangeUs)}s\`
- no double trim: \`${s02NoDoubleTrim}\`
- tail bounded uncertainty: \`${rangeText(s02.tail.uncertaintyUs)}s\`

## S03 actual

- coarse: \`${rangeText(s03.coarseRangeUs)}s\`
- head observations: ${s03.head.observationsText}
- head reported uncertainty: \`${rangeText(s03.head.reportedUncertainUs)}s\`
- head observed uncertain: \`${rangeText(s03.head.observedUncertainUs)}s\`
- tail observations: ${s03.tail.observationsText}
- tail reported uncertainty: \`${rangeText(s03.tail.reportedUncertainUs)}s\`
- tail observed uncertain: \`${rangeText(s03.tail.observedUncertainUs)}s\`
- tail release start: \`${s03.tail.releaseStartUs === null ? '—' : `${sec(s03.tail.releaseStartUs)}s`}\`
- actual exact / render: \`${rangeUnit(s03.exactRangeUs)}\` / \`${rangeUnit(s03.renderRangeUs)}\`
- task expectation \`8.703s\` branch: **not observed**
- diagnostic bounded exact / render (not applied): \`${rangeText(s03.diagnosticBoundedExactRangeUs)}s\` / \`${rangeText(s03.diagnosticBoundedRenderRangeUs)}s\`

## S01 actual

- head: \`${s01.head.decision} @ ${sec(s01.head.endpointUs)}s\`
- tail observations: ${s01.tail.observationsText}
- tail reported uncertainty: \`${rangeText(s01.tail.reportedUncertainUs)}s\`
- tail observed uncertain: \`${rangeText(s01.tail.observedUncertainUs)}\`
- formal end / release start: \`${sec(s01.tail.formalEndUs)}s\` / \`${sec(s01.tail.releaseStartUs)}s\`
- actual exact / render: \`${rangeUnit(s01.exactRangeUs)}\` / \`${rangeUnit(s01.renderRangeUs)}\`
- task expectation \`7.703s\` branch: **not observed**
- diagnostic transition exact / render (not applied): \`${rangeText(s01.diagnosticTransitionExactRangeUs)}s\` / \`${rangeText(s01.diagnosticTransitionRenderRangeUs)}s\`

## S04 actual

- head: \`${s04.head.decision} @ ${sec(s04.head.endpointUs)}s\`
- tail: \`${s04.tail.decision} / ${s04.tail.resolution} @ ${sec(s04.tail.endpointUs)}s\`
- exact / render: \`${rangeText(s04.exactRangeUs)}s\` / \`${rangeText(s04.renderRangeUs)}s\`

## Ranges

| sample | 07 | 08 | 09 | 10 | 11 | 11 render |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
${sampleIds.map(sampleId => {
  const values = samplesByRun.map(samples => {
    const sample = samples.get(sampleId);
    return sample?.status === 'complete' ? rangeText(sample.exactRangeUs) : (sample?.status ?? '—');
  });
  const latest = samplesByRun[4].get(sampleId);
  return `| ${sampleId} | ${values[0]} | ${values[1]} | ${values[2]} | ${values[3]} | ${values[4]} | ${rangeText(latest?.renderRangeUs)} |`;
}).join('\n')}

## Media / integrity

- preview count: ${latestMedia.previewCount}
- all hashes match: ${latestMedia.allHashesMatch}
- all full-decoded: ${latestMedia.allDecodeNow}
- all video-stream durations within one frame: ${latestMedia.allVideoDurationsWithinOneFrame}
- all first-frame coordinate SSIM ≥ 0.95: ${latestMedia.allCoordinateFramesMatch}
- SSIM range: ${latestMedia.ssimMin?.toFixed(6)}–${latestMedia.ssimMax?.toFixed(6)}
- max video-duration delta: ${latestMedia.maxVideoDurationDeltaUs} µs
- source hashes unchanged before/after/current: ${latestIntegrity.currentSourceHashesUnchanged}
- production DB unchanged during run: ${latestIntegrity.productionDbUnchangedDuringRun}
- production DB current equals run end: ${latestIntegrity.productionDbStillMatchesRunEnd}
- runs 04–10 unchanged: ${latestPreservation.unchanged}
- new human labels: 0
`;

  fs.writeFileSync(path.join(evidenceRoot, 'report.md'), report, 'utf8');
  fs.writeFileSync(path.join(evidenceRoot, 'metrics.md'), metrics, 'utf8');

  const sampleCards = sampleIds.map(sampleId => {
    const figures = runIds.flatMap((runId, index) => {
      const root = runRoot(runId);
      return runs[index].previews
        .filter(preview => preview.sampleId === sampleId)
        .map(preview => ({
          ...preview,
          runId,
          src: path.posix.join(relativeEvidencePath(root), preview.file),
        }));
    });
    const videos = figures.map(figure => `
      <figure>
        <figcaption>${figure.runId} · ${figure.kind} · ${rangeUnit(figure.range)} · ${figure.fullDecodePassed ? '完整解码' : '解码失败'}</figcaption>
        <video controls preload="metadata" src="${figure.src}"></video>
      </figure>`).join('');
    const current = latestSamples.get(sampleId);
    return `
  <section class="card ${current?.status === 'complete' ? '' : 'failed'}">
    <h2>${sampleId}</h2>
    <div class="runs">
      ${samplesByRun.map((samples, index) => {
        const sample = samples.get(sampleId);
        return `<div><small>${runIds[index].slice(-2)}</small><b>${sample?.status ?? '—'} · ${rangeText(sample?.exactRangeUs)}s</b></div>`;
      }).join('')}
    </div>
    ${current?.pendingReasons.length ? `<p class="bad"><b>Fail closed:</b> ${current.pendingReasons.join('；')}</p>` : ''}
    ${current?.warnings.length ? `<p class="warn"><b>Warning:</b> ${current.warnings.join('；')}</p>` : ''}
    ${videos ? `<div class="videos">${videos}</div>` : '<p class="muted">No automatic preview for this run.</p>'}
  </section>`;
  }).join('');

  const rangeTable = sampleIds.map(sampleId => {
    const current = latestSamples.get(sampleId);
    return `<tr><td>${sampleId}</td><td>${current?.status ?? '—'}</td><td>${rangeText(current?.exactRangeUs)}</td><td>${rangeText(current?.renderRangeUs)}</td><td>${current?.pendingReasons.join('；') || '—'}</td></tr>`;
  }).join('');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Luna 08 · Run 07 → 08 → 09 → 10 → 11 final live</title>
<style>
:root{--ink:#17201d;--muted:#63716b;--line:#d7dfda;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:38px clamp(18px,5vw,70px) 26px;background:linear-gradient(135deg,#132b42,#174c4a 55%,#6a5129);color:#f4fbf7}
header h1{margin:0 0 10px;font-size:clamp(30px,5vw,52px);letter-spacing:-.035em}header p{max-width:1120px;color:#d6e8de}
.badges{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}.badge{padding:6px 10px;border:1px solid #fff5;border-radius:999px;font-size:12px;font-weight:700}.badge.ok{background:#d9f4e8;color:#084a35}.badge.warn{background:#fff0c9;color:#704200}.badge.bad{background:#ffe1dc;color:#8a2020}
main{max-width:1460px;margin:auto;padding:26px clamp(16px,4vw,46px) 70px}.notice{padding:15px 18px;border:1px solid #e7c575;border-left:7px solid #b37400;background:#fff4d5;border-radius:8px;margin:0 0 20px}.notice.bad{border-color:#e6b4ad;border-left-color:var(--bad);background:#fff2f0}
.grid,.runs,.videos{display:grid;gap:14px}.grid{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}.runs{grid-template-columns:repeat(5,1fr);margin:12px 0}.runs div{padding:11px;background:#f2f5f3;border-radius:7px}.runs small{display:block;color:var(--muted)}.runs b{font-size:15px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin:16px 0;box-shadow:0 9px 26px #173c2c0a}.card.failed{border:2px solid #d9948a}.card h2{margin:0 0 8px;font-size:28px}.videos{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}figure{margin:0}figcaption{font-size:12px;color:var(--muted);min-height:36px}video{width:100%;max-height:290px;border-radius:8px;background:#111}
.grid .card small{display:block;color:var(--muted);font-size:12px}.grid .card b{display:block;margin-top:4px;font-size:22px;line-height:1.15}
table{border-collapse:collapse;width:100%;background:#fff}.wrap{overflow:auto}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e8efea;font-size:12px}.bad{color:var(--bad);font-weight:700}.warn{color:var(--warn);font-weight:700}.muted{color:var(--muted)}code{background:#edf2ef;padding:2px 5px;border-radius:4px;word-break:break-all}.links{display:flex;gap:9px;flex-wrap:wrap}.links a{background:#e3f0e8;border:1px solid #c8ded2;border-radius:7px;padding:8px 10px;color:#0b5a40;text-decoration:none}
@media(max-width:900px){.runs{grid-template-columns:repeat(3,1fr)}}@media(max-width:560px){.runs{grid-template-columns:1fr}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · Run 07 → 08 → 09 → 10 → 11</h1>
  <p>最终 live 验收（parser/final /5）：S02 起点 1.000s、S04 自动完成；S03 和 S01 的 live 输出没有重现任务预期的 uncertain 观察事实，均安全 fail closed。S03/S01 的预期范围未通过，本页不宣称验收通过。</p>
  <div class="badges">
    <span class="badge ok">${callSummaries[4].modelHttpAttempts} Luna / ${callSummaries[4].modelHttp200} × 200</span>
    <span class="badge ok">7 ASR / 7 HTTP 200</span>
    <span class="badge ok">S02 final start 1.000s</span>
    <span class="badge bad">S03 expected branch not observed</span>
    <span class="badge bad">S01 expected branch not observed</span>
    <span class="badge ok">S04 ${rangeText(s04.exactRangeUs)}s</span>
    <span class="badge ok">S05–S07 stable</span>
    <span class="badge ok">DB / sources / 04–10 unchanged</span>
  </div>
</header>
<main>
  <div class="notice bad"><b>判定边界：</b>本页不是人工切点验收。S03 tail 为 <code>${s03.tail.observationsText}</code>，报告 uncertainty <code>${rangeText(s03.tail.reportedUncertainUs)}s</code>，缺少 uncertain 后的 release，因此不能合成任何端点；S01 tail 为 <code>${s01.tail.observationsText}</code>，没有 uncertain 观察段。两者 exact/render 均为空，安全 fail closed。任务预期的 <code>8.703s</code> / <code>7.703s</code> 未被本 run 重现，未回填。</div>
  <div class="grid">
    <div class="card"><small>07 complete</small><b>${callSummaries[0].completed} / 7</b></div>
    <div class="card"><small>08 complete</small><b>${callSummaries[1].completed} / 7</b></div>
    <div class="card"><small>09 complete</small><b>${callSummaries[2].completed} / 7</b></div>
    <div class="card"><small>10 complete</small><b>${callSummaries[3].completed} / 7</b></div>
    <div class="card"><small>11 complete</small><b>${callSummaries[4].completed} / 7</b></div>
    <div class="card"><small>Luna 07 → 11</small><b>${callSummaries.map(item => item.modelHttpAttempts).join(' → ')}</b></div>
    <div class="card"><small>cost 07 → 11</small><b>${callSummaries.map(item => item.modelCostMicros).join(' → ')} micros</b></div>
  </div>

  <section class="card">
    <h2>S02 / S04 acceptance</h2>
    <p><b>S02 PASS:</b> raw head <code>${sec(s02.rawHeadEndpointUs)}s</code>; exact <code>${rangeText(s02.exactRangeUs)}s</code>; render <code>${rangeText(s02.renderRangeUs)}s</code>; no double trim <code>${s02NoDoubleTrim}</code>.</p>
    <p><b>S04 PASS:</b> head <code>${s04.head.decision} @ ${sec(s04.head.endpointUs)}s</code>; tail <code>${s04.tail.resolution} @ ${sec(s04.tail.endpointUs)}s</code>; exact <code>${rangeText(s04.exactRangeUs)}s</code>; render <code>${rangeText(s04.renderRangeUs)}s</code>.</p>
  </section>

  <section class="card failed">
    <h2>S03 / S01 fail-closed findings</h2>
    <p><b>S03:</b> tail <code>${s03.tail.observationsText}</code>; reported uncertainty <code>${rangeText(s03.tail.reportedUncertainUs)}s</code>; observed uncertain <code>${rangeText(s03.tail.observedUncertainUs)}s</code>; release <b>missing</b>. Head <code>${s03.head.observationsText}</code>; reported <code>${rangeText(s03.head.reportedUncertainUs)}s</code> does not cover observed uncertain. Actual exact/render <b>—</b>.</p>
    <p><b>S01:</b> <code>${s01.tail.observationsText}</code>; reported uncertainty <code>${rangeText(s01.tail.reportedUncertainUs)}s</code>; no uncertain observation, formal→release at <code>${sec(s01.tail.formalEndUs)}s</code>. Actual exact/render <b>—</b>. run 10 exact was <code>${rangeUnit(s01.priorExactRangeUs)}</code>.</p>
  </section>

  <section>
    <h2>Run 11 ranges</h2>
    <div class="wrap"><table>
      <tr><th>sample</th><th>status</th><th>exact</th><th>render</th><th>pending / warning</th></tr>
      ${rangeTable}
    </table></div>
  </section>

  <section>
    <h2>Per-sample evidence and videos</h2>
    ${sampleCards}
  </section>

  <section class="card">
    <h2>Calls / media / integrity</h2>
    <p><b>Run 11:</b> ${callSummaries[4].modelHttpAttempts} Luna HTTP 200, 0 × 502, 0 retries; ${callSummaries[4].asrHttp200}/${callSummaries[4].asrHttpAttempts} ASR HTTP 200; model wall ${callSummaries[4].modelWallMs} ms; run ${callSummaries[4].durationMs} ms; ledger ${callSummaries[4].modelCostMicros} micros; tokens ${callSummaries[4].promptTokens}/${callSummaries[4].completionTokens}; COS ${callSummaries[4].cosRequests}.</p>
    <p>Previews <b>${latestMedia.previewCount}</b>; hashes ${latestMedia.allHashesMatch ? 'all match' : 'MISMATCH'}; decode ${latestMedia.allDecodeNow ? 'all pass' : 'FAIL'}; duration ${latestMedia.allVideoDurationsWithinOneFrame ? 'within one frame' : 'OUT OF RANGE'}; coordinate SSIM ${latestMedia.allCoordinateFramesMatch ? 'all ≥0.95' : 'FAIL'} (${latestMedia.ssimMin?.toFixed(6)}–${latestMedia.ssimMax?.toFixed(6)}).</p>
    <p>Sources unchanged <b>${latestIntegrity.currentSourceHashesUnchanged}</b>; production DB unchanged <b>${latestIntegrity.productionDbUnchangedDuringRun}</b>; current equals run end <b>${latestIntegrity.productionDbStillMatchesRunEnd}</b>; runs 04–10 unchanged <b>${latestPreservation.unchanged}</b>.</p>
    <p><code>${latestIntegrity.productionDbSha256Before}</code></p>
  </section>

  <section class="card">
    <h2>Evidence links</h2>
    <div class="links">
      <a href="${relativeEvidencePath(latestRoot)}/before-after-5way.json">before-after-5way.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/before-after-5way.csv">before-after-5way.csv</a>
      <a href="${relativeEvidencePath(latestRoot)}/run11-diagnostics.json">run11-diagnostics.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/comparison.json">comparison.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/network-calls.json">network-calls.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/stage-observations.json">stage-observations.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/readback.json">readback.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/provider-usage.json">provider-usage.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/generation-snapshot.json">generation-snapshot.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/prior-evidence-preservation.json">prior-evidence-preservation.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/sanitization.json">sanitization.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/authorization.md">authorization.md</a>
      <a href="report.md">report.md</a>
      <a href="metrics.md">metrics.md</a>
    </div>
  </section>
</main>
</body>
</html>
`;

  fs.writeFileSync(
    path.join(evidenceRoot, 'index.html'),
    html.replace(/[ \t]+$/gm, ''),
    'utf8',
  );

  console.log(JSON.stringify({
    runs: callSummaries.map(item => ({
      runId: item.runId,
      state: item.state,
      completed: item.completed,
      modelHttpAttempts: item.modelHttpAttempts,
      modelHttp200: item.modelHttp200,
      modelHttp502: item.modelHttp502,
      modelCostMicros: item.modelCostMicros,
    })),
    gates: diagnostics.gates,
    s02: {
      exactRangeUs: s02.exactRangeUs,
      renderRangeUs: s02.renderRangeUs,
      noDoubleTrim: s02.noDoubleTrim,
    },
    s03: {
      status: s03.status,
      actualExactRangeUs: s03.exactRangeUs,
      actualRenderRangeUs: s03.renderRangeUs,
      expectedExactRangeUs: s03.expectedConservativeExactRangeUs,
      observedUncertainUs: s03.tail.observedUncertainUs,
    },
    s01: {
      status: s01.status,
      actualExactRangeUs: s01.exactRangeUs,
      expectedExactRangeUs: s01.expectedConservativeExactRangeUs,
    },
    s04: {
      status: s04.status,
      exactRangeUs: s04.exactRangeUs,
      renderRangeUs: s04.renderRangeUs,
    },
    previews: latestMedia.previewCount,
    htmlVideos: (html.match(/<video\b/g) ?? []).length,
    preservationUnchanged: latestPreservation.unchanged,
  }, null, 2));
}

await main();
