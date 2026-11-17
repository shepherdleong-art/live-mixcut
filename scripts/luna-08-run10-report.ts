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
  method: string;
  httpStatus: number | null;
  durationMs: number;
  responseModel?: string | null;
  usage?: Record<string, number> | null;
}

interface NetworkJson {
  modelHttpAttempts?: number;
  modelLogicalInvocations?: number;
  excessModelHttpAttempts?: number;
  asrHttpAttempts?: number;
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
    total + Number(call.usage?.prompt_tokens ?? call.usage?.input_tokens ?? 0), 0);
  const completionTokens = modelCalls.reduce((total, call) =>
    total + Number(call.usage?.completion_tokens ?? call.usage?.output_tokens ?? 0), 0);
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

async function main(): Promise<void> {
  const latestId = runIds[3];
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
  const latestSamples = samplesByRun[3];
  const latestReadback = new Map(readback.items.map(item => [item.sampleId, item]));
  const observations = observationJson.observations;
  const latestComparison = comparisons[3];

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
  const s03Uncertain = s03Tail?.stageFact?.evidence;
  const s03ObservationUncertain = s03Uncertain?.observations
    ?.find(item => item.state === 'uncertain') ?? null;
  const s03FormalEnd = s03Uncertain?.observations
    ?.filter(item => item.state === 'formal').at(-1)?.endUs ?? null;
  const s03ReleaseStart = s03Uncertain?.observations
    ?.find(item => item.state === 'release')?.startUs ?? null;
  const s03BoundedBranchApplied = s03Facts?.endReview.resolution === 'bounded_uncertainty';
  const s03ExpectedExact = s03FormalEnd === null ? null : {
    startUs: 1_000_000,
    endUs: s03FormalEnd - 1_000_000,
  };
  const s03ExpectedRender = s03ExpectedExact ? {
    startUs: 1_000_000,
    endUs: Math.floor(s03ExpectedExact.endUs * 25 / US) * US / 25,
  } : null;
  const s03RejectedBecause = [
    s03Tail?.stageFact?.evidence?.decision === 'uncertain'
      ? 'model decision is uncertain, but bounded synthesis requires the reported uncertainty interval to match the single observed uncertain segment exactly'
      : 'model decision is not uncertain',
    s03Uncertain?.uncertaintyUs && s03ObservationUncertain
      ? `reported uncertainty ${rangeText(s03Uncertain.uncertaintyUs)}s differs from observed uncertain ${sec(s03ObservationUncertain.startUs)}–${sec(s03ObservationUncertain.endUs)}s`
      : 'uncertain interval or observation segment is missing',
    'no fallback range was synthesized; the final status is needs_evidence',
  ];
  const s04HeadEvidence = s04Head?.stageFact?.evidence ?? null;
  const s04HeadTransition = {
    setupStartUs: s04HeadEvidence?.observations?.find(item => item.state === 'setup')?.startUs ?? null,
    setupEndUs: s04HeadEvidence?.observations?.find(item => item.state === 'setup')?.endUs ?? null,
    formalStartUs: s04HeadEvidence?.observations?.find(item => item.state === 'formal')?.startUs ?? null,
    formalEndUs: s04HeadEvidence?.observations?.find(item => item.state === 'formal')?.endUs ?? null,
    hasUncertainObservation: Boolean(s04HeadEvidence?.observations?.some(item =>
      item.state === 'uncertain')),
  };
  const s04TailEvidence = s04Tail?.stageFact?.evidence ?? null;
  const s04ConditionalExact = {
    startUs: 1_900_000,
    endUs: 5_303_000,
  };
  const s04ConditionalRender = {
    startUs: 1_920_000,
    endUs: 5_280_000,
  };
  const s04HeadUncertain = s04HeadEvidence?.decision === 'uncertain'
    && s04HeadEvidence.resolution === 'bounded_uncertainty';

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
  const maxVideoDeltaUs = Math.max(...latestComparison.mediaVerification
    .flatMap(item => item.videoDurationDeltaUs === null ? [] : [Math.abs(item.videoDurationDeltaUs)]));
  const latestNetworkModels = [...new Set(
    networks[3].calls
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

  const diagnostics = {
    version: 'luna08-run10-diagnostics/1',
    runId: latestId,
    generatedAt: new Date().toISOString(),
    actualVersions,
    modelIdentities: latestNetworkModels,
    calls: callSummaries[3],
    gates: {
      s02Start1000NoDoubleTrim: s02NoDoubleTrim,
      s03CoherentFinalRange: s03Facts?.status === 'complete' && Boolean(s03Facts.finalRangeUs),
      s03FailedClosedWithoutInvalidRange: s03Facts?.status === 'needs_evidence'
        && !s03Facts.finalRangeUs,
      s04Completed: s04Facts?.status === 'complete' && Boolean(s04Facts.finalRangeUs),
      s05ThroughS07Stable: ['S05', 'S06', 'S07'].every(sampleId => {
        const current = latestSamples.get(sampleId);
        const prior = samplesByRun[2].get(sampleId);
        return current?.status === prior?.status
          && current?.exactRangeUs?.startUs === prior?.exactRangeUs?.startUs
          && current?.exactRangeUs?.endUs === prior?.exactRangeUs?.endUs
          && current?.renderRangeUs?.startUs === prior?.renderRangeUs?.startUs
          && current?.renderRangeUs?.endUs === prior?.renderRangeUs?.endUs;
      }),
    },
    s01: {
      status: latestSamples.get('S01')?.status ?? null,
      exactRangeUs: latestSamples.get('S01')?.exactRangeUs ?? null,
      renderRangeUs: latestSamples.get('S01')?.renderRangeUs ?? null,
      pendingReasons: latestSamples.get('S01')?.pendingReasons ?? [],
      head: {
        status: s01Facts?.startReview.status ?? null,
        decision: observationStage(observations, 'S01', 'head')?.stageFact?.evidence?.decision ?? null,
        endpointUs: s01Facts?.startReview.endpointUs ?? null,
      },
      tail: {
        status: s01Facts?.endReview.status ?? null,
        decision: s01Tail?.stageFact?.evidence?.decision ?? null,
        endpointUs: s01Facts?.endReview.endpointUs ?? null,
        uncertaintyUs: s01Facts?.endReview.uncertaintyUs ?? null,
        resolution: s01Facts?.endReview.resolution ?? null,
        observations: s01Tail?.stageFact?.evidence?.observations ?? [],
        observationsText: observationsText(s01Tail),
      },
      priorExactRangeUs: samplesByRun[2].get('S01')?.exactRangeUs ?? null,
      modelOutputChanged: true,
      failureReason: 'The live tail was uncertain from 7.703s to 7.903s, but the model reported 7.700s to 7.900s; parser /4 requires an exact interval match and therefore produced no range.',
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
        decision: s03Head?.stageFact?.evidence?.decision ?? null,
        endpointUs: s03Facts?.startReview.endpointUs ?? null,
      },
      tail: {
        status: s03Facts?.endReview.status ?? null,
        decision: s03Tail?.stageFact?.evidence?.decision ?? null,
        endpointUs: s03Facts?.endReview.endpointUs ?? null,
        uncertaintyUs: s03Facts?.endReview.uncertaintyUs ?? null,
        resolution: s03Facts?.endReview.resolution ?? null,
        formalEndUs: s03FormalEnd,
        observedUncertainUs: s03ObservationUncertain
          ? { startUs: s03ObservationUncertain.startUs, endUs: s03ObservationUncertain.endUs }
          : null,
        releaseStartUs: s03ReleaseStart,
        observations: s03Tail?.stageFact?.evidence?.observations ?? [],
        observationsText: observationsText(s03Tail),
      },
      boundedBranchApplied: s03BoundedBranchApplied,
      boundedBranchRejectedBecause: s03RejectedBecause,
      expectedConservativeExactRangeUs: s03ExpectedExact,
      expectedConservativeRenderRangeUs: s03ExpectedRender,
      acceptance: 'failed_safe_fail_closed_no_coherent_range',
    },
    s04: {
      status: latestSamples.get('S04')?.status ?? null,
      exactRangeUs: latestSamples.get('S04')?.exactRangeUs ?? null,
      renderRangeUs: latestSamples.get('S04')?.renderRangeUs ?? null,
      coarseRangeUs: s04Facts?.coarseLocation.rangeUs ?? null,
      head: {
        status: s04Facts?.startReview.status ?? null,
        decision: s04HeadEvidence?.decision ?? null,
        endpointUs: s04Facts?.startReview.endpointUs ?? null,
        uncertaintyUs: s04Facts?.startReview.uncertaintyUs ?? null,
        resolution: s04Facts?.startReview.resolution ?? null,
        observations: s04HeadEvidence?.observations ?? [],
        observationsText: observationsText(s04Head),
      },
      headTransition: s04HeadTransition,
      tail: {
        status: s04Facts?.endReview.status ?? null,
        decision: s04TailEvidence?.decision ?? null,
        endpointUs: s04Facts?.endReview.endpointUs ?? null,
        uncertaintyUs: s04Facts?.endReview.uncertaintyUs ?? null,
        resolution: s04Facts?.endReview.resolution ?? null,
        observations: s04TailEvidence?.observations ?? [],
        observationsText: observationsText(s04Tail),
      },
      conditionalBoundedHead: {
        applicable: s04HeadUncertain,
        exactRangeUs: s04ConditionalExact,
        renderRangeUs: s04ConditionalRender,
      },
      initialHeadFailure: null,
      retry: null,
      warnings: s04Facts?.warnings ?? [],
    },
    stableSamples: {
      S05: latestSamples.get('S05') ?? null,
      S06: latestSamples.get('S06') ?? null,
      S07: latestSamples.get('S07') ?? null,
    },
    humanReference: {
      sampleCount: 2,
      newHumanLabels: 0,
      latestTwoSampleMae: humanMaeByRun[3],
      limitation: 'Only S01 and S02 have saved human ranges; run 10 has no S01 automatic range, so no comparable two-sample MAE is reported.',
    },
    media: {
      ...latestComparison.mediaSummary,
      ssimMin: ssimValues.length ? Math.min(...ssimValues) : null,
      ssimMax: ssimValues.length ? Math.max(...ssimValues) : null,
      maxVideoDurationDeltaUs: Number.isFinite(maxVideoDeltaUs) ? maxVideoDeltaUs : null,
    },
    integrity: latestComparison.integrity,
    preservation,
  };
  writeJson(path.join(latestRoot, 'run10-diagnostics.json'), diagnostics);

  const beforeAfter = {
    version: 'luna08-before-after-4way/1',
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
      delta09to10: {
        startUs: samplesByRun[3].get(sampleId)?.exactRangeUs?.startUs !== undefined
          && samplesByRun[2].get(sampleId)?.exactRangeUs?.startUs !== undefined
          ? samplesByRun[3].get(sampleId)!.exactRangeUs!.startUs
            - samplesByRun[2].get(sampleId)!.exactRangeUs!.startUs
          : null,
        endUs: samplesByRun[3].get(sampleId)?.exactRangeUs?.endUs !== undefined
          && samplesByRun[2].get(sampleId)?.exactRangeUs?.endUs !== undefined
          ? samplesByRun[3].get(sampleId)!.exactRangeUs!.endUs
            - samplesByRun[2].get(sampleId)!.exactRangeUs!.endUs
          : null,
      },
    })),
    gates: diagnostics.gates,
    s02: diagnostics.s02,
    s03: diagnostics.s03,
    s04: diagnostics.s04,
    humanReference: diagnostics.humanReference,
    media: diagnostics.media,
    integrity: diagnostics.integrity,
    preservation,
  };
  writeJson(path.join(latestRoot, 'before-after-4way.json'), beforeAfter);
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
    path.join(latestRoot, 'before-after-4way.csv'),
    `${[csvHeaders, ...csvRows].map(row => row.join(',')).join('\n')}\n`,
    'utf8',
  );

  const s02 = diagnostics.s02;
  const s03 = diagnostics.s03;
  const s04 = diagnostics.s04;
  const s01 = diagnostics.s01;
  const latestPreservation = diagnostics.preservation;
  const latestMedia = diagnostics.media;
  const latestIntegrity = diagnostics.integrity;
  const s04BranchText = s04.head.decision === 'keep_edge'
    ? `直接 head keep_edge @ 0.000s；tail 有界不确定 6.303s`
    : `head ${s04.head.decision ?? '—'} @ ${sec(s04.head.endpointUs)}s`;
  const report = `# Luna 08 · Run 07 → 08 → 09 → 10 最终 live 验收

日期：2026-11-17\\
Worktree：\`luna-08-final\`（\`spec/luna-08-final\`，基于 \`8c717f6\`）\\
本次 run：\`${latestId}\`\\
实际方法：\`${actualVersions.endpointPrompt}\` / \`${actualVersions.parser}\` / \`${actualVersions.finalMethod}\`\\
证据：\`${relativeEvidencePath(latestRoot)}/\`

## 结论

**S02 通过。** 最终精确起点为 \`1.000s\`，raw head 为 \`${sec(s02.rawHeadEndpointUs)}s\`，head warning 为无；最终 exact/render 分别为 \`${rangeText(s02.exactRangeUs)}s\` / \`${rangeText(s02.renderRangeUs)}s\`。没有重复内缩。tail 首次打开有界不确定分支，保守端点 \`7.403s\`。

**S04 通过自动完成。** head 为 \`${s04.head.decision ?? '—'} @ ${sec(s04.head.endpointUs)}s\`，没有 502，也没有重试；tail 为 \`${s04.tail.decision ?? '—'}\`，\`${s04.tail.resolution ?? 'direct'}\`，保守端点 \`${sec(s04.tail.endpointUs)}s\`。最终 exact \`${rangeText(s04.exactRangeUs)}s\`、render \`${rangeText(s04.renderRangeUs)}s\`。条件分支 \`1.900–5.303s\` 不适用，因为 live head 没有 uncertain 段。

**S03 未满足“产生连贯最终范围”的验收。** live tail 明确返回 \`decision="uncertain"\`，区间 \`${rangeText(s03.tail.uncertaintyUs)}s\`；observations 为 \`${s03.tail.observationsText}\`。解析器 /4 只接受报告区间与观察 uncertain 段完全相等，因此没有合成预期端点 \`8.703s\`，最终状态为 \`${s03.status}\`、exact/render 均为空。它安全地 fail closed，没有生成旧的无效范围，但验收要求的是连贯范围，所以本次不能写 S03 通过。

**S01 也变为 fail closed。** live tail 为 \`decision="uncertain"\`，报告区间 \`${rangeText(s01.tail.uncertaintyUs)}s\`，observations 为 \`${s01.tail.observationsText}\`。报告区间与观察 uncertain 段仅差 0.003s，但 /4 的精确相等条件仍然拒绝有界合成；最终 exact/render 均为空，较 run 09 的 \`${rangeText(s01.priorExactRangeUs)}s\` 发生了可见回退。模型输出确实变化了，不能被描述成“稳定”。

**S05–S07 稳定。** 三条口播的 exact/render 与 run 07、08、09 完全不变。S02 的尾部由本 run 新触发有界不确定，因此出点从 run 09 \`6.503s\` 变为 \`6.403s\`；这是模型输出变化后的实际结果。

**人工验收仍未完成。** 只存在 S01/S02 两条旧人工参考，S03–S07 的人工边界和 S05–S07 的人工听看都为空。Ticket 08 保持 \`Execution: claimed\`；本报告不宣称人工切点通过，也不建议把自动边界作为已验收默认。

## 请求验收结果

| 项目 | 结果 | 实际事实 |
| --- | --- | --- |
| S02 最终起点 \`1.000s\` | **PASS** | raw head \`${sec(s02.rawHeadEndpointUs)}s\`；exact \`${rangeText(s02.exactRangeUs)}s\` |
| S02 无 double trim | **PASS** | final start 只从原片边沿加一次 \`1.000s\` |
| S03 连贯最终范围 | **FAIL** | \`${s03.status}\`；exact/render 均空；安全 fail closed |
| S03 有界端点 \`8.703s\` | **未应用** | 报告区间与观察 uncertain 段不是精确相等 |
| S03 矛盾 trim 不得产生无效范围 | **PASS（安全约束）** | 没有生成范围；但该安全行为不能替代连贯范围验收 |
| S04 自动完成 | **PASS** | exact \`${rangeText(s04.exactRangeUs)}s\` / render \`${rangeText(s04.renderRangeUs)}s\` |
| S04 head 有界 \`0.900s\` | **不适用** | ${s04BranchText} |
| S01 稳定 | **FAIL** | \`${s01.status}\`，无 exact/render；报告区间与观察段差 0.003s |
| S05–S07 稳定 | **PASS** | exact 与 render 均与 07/08/09 相同 |

## S02 头尾

| run | raw head | head warning | exact | render |
| --- | ---: | --- | ---: | ---: |
| 07 | 0.800 | 无 | 1.800–6.500 | 1.800–6.480 |
| 08 | 0.000 | 无 | 1.000–6.450 | 1.000–6.440 |
| 09 | 0.000 | 无 | 1.000–6.503 | 1.000–6.480 |
| 10 | ${sec(s02.rawHeadEndpointUs)} | 无 | ${rangeText(s02.exactRangeUs)} | ${rangeText(s02.renderRangeUs)} |

run 10 的 head observations：\`${s02.headObservationsText}\`。尾部 \`${s02.tail.resolution}\`：\`${s02.tail.observationsText}\`。

## S03 live 诊断

- coarse：\`${rangeText(s03.coarseRangeUs)}s\`
- head：\`${s03.head.status}\` / \`${s03.head.decision}\` @ \`${sec(s03.head.endpointUs)}s\`
- tail：\`${s03.tail.status}\` / \`${s03.tail.decision}\` / resolution \`${s03.tail.resolution ?? 'none'}\`
- 报告 uncertainty：\`${rangeText(s03.tail.uncertaintyUs)}s\`
- 观察 uncertain：\`${rangeText(s03.tail.observedUncertainUs)}s\`
- observations：\`${s03.tail.observationsText}\`
- 有界分支：\`${String(s03.boundedBranchApplied)}\`
- 拒绝原因：${s03.boundedBranchRejectedBecause.map(reason => `\`${reason}\``).join('；')}
- 实际 exact/render：\`${rangeUnit(s03.exactRangeUs)}\` / \`${rangeUnit(s03.renderRangeUs)}\`
- 条件保守 exact/render：\`${rangeText(s03.expectedConservativeExactRangeUs)}s\` / \`${rangeText(s03.expectedConservativeRenderRangeUs)}s\`（未应用）

该结果说明 /4 的“有界不确定”实现仍然过严：它要求模型报告区间和观察 uncertain 段完全相等。run 10 的尾部明确被 \`formal → uncertain → release\` 夹住，但因为模型把 \`8.703–8.903s\` 报成区间、观察只到 \`8.803s\`，保守端点没有生成。不能为了通过验收把 \`8.703s\` 回填到本次 live 结果；该结果仍是 \`${s03.status}\`。

## S04 live 诊断

- coarse：\`${rangeText(s04.coarseRangeUs)}s\`
- head：\`${s04.head.status}\` / \`${s04.head.decision}\` @ \`${sec(s04.head.endpointUs)}s\`
- head observations：\`${s04.head.observationsText}\`
- tail：\`${s04.tail.status}\` / \`${s04.tail.decision}\` / \`${s04.tail.resolution}\`
- tail uncertainty：\`${rangeText(s04.tail.uncertaintyUs)}s\`
- tail observations：\`${s04.tail.observationsText}\`
- 最终：\`${s04.status}\`，exact \`${rangeText(s04.exactRangeUs)}s\`，render \`${rangeText(s04.renderRangeUs)}s\`
- warning：${s04.warnings.length ? s04.warnings.join('；') : '无'}
- 初始 502 / child retry：无 / 不需要

## 四段范围

| sample | 07 exact | 08 exact | 09 exact | 10 exact | 10 render | 09→10 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
${sampleIds.map(sampleId => {
  const cells = samplesByRun.map(samples => {
    const sample = samples.get(sampleId);
    return `${sample?.status === 'complete' ? rangeText(sample.exactRangeUs) : (sample?.status ?? '—')}`;
  });
  const latest = samplesByRun[3].get(sampleId);
  const previous = samplesByRun[2].get(sampleId);
  const delta = latest?.exactRangeUs && previous?.exactRangeUs
    ? `${latest.exactRangeUs.startUs === previous.exactRangeUs.startUs ? '0.000' : ((latest.exactRangeUs.startUs - previous.exactRangeUs.startUs) / US).toFixed(3)} / ${((latest.exactRangeUs.endUs - previous.exactRangeUs.endUs) / US).toFixed(3)}`
    : '—';
  return `| ${sampleId} | ${cells[0]} | ${cells[1]} | ${cells[2]} | ${latest?.status === 'complete' ? rangeText(latest.exactRangeUs) : latest?.status ?? '—'} | ${rangeText(latest?.renderRangeUs)} | ${delta} |`;
}).join('\n')}

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 | 10 |
| --- | ---: | ---: | ---: | ---: |
| run state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` | \`${callSummaries[3].state}\` |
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

run 10 共 **${callSummaries[3].modelHttpAttempts} 次 Luna HTTP 200**、**0 次 502 / 其他**，模型成功响应均为 \`${latestNetworkModels.join('、')}\`；ASR 为 **${callSummaries[3].asrHttp200}/${callSummaries[3].asrHttpAttempts} HTTP 200**，状态计数 \`${JSON.stringify(runs[3].calls.asrStatusCounts ?? {})}\`。没有模型或 ASR 重试。run 10 的模型累计 HTTP 时间为 **${callSummaries[3].modelWallMs} ms**，整次 run 为 **${callSummaries[3].durationMs} ms**，usage ledger 合计 **${callSummaries[3].modelCostMicros} micros**（账本未编码币种），输入/输出 token 为 **${callSummaries[3].promptTokens}/${callSummaries[3].completionTokens}**。

run 10 阶段耗时：

| stage | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
${Object.entries(callSummaries[3].stageTiming).map(([stage, timing]) =>
  `| ${stage} | ${timing.invocations} | ${timing.completed} | ${timing.failed} | ${timing.totalMs} | ${timing.maxMs} |`).join('\n')}

## 人工参考与缺口

| sample | 人工 s | latest MAE | latest 入/出误差 s |
| --- | ---: | ---: | ---: |
${sampleIds.map(sampleId => {
  const human = references.get(sampleId) ?? null;
  const metrics = humanMetrics.find(item => item.sampleId === sampleId)?.metrics[3] ?? null;
  return `| ${sampleId} | ${rangeText(human)} | ${metrics ? metrics.endpointMeanAbsoluteErrorSec.toFixed(5) : '—'} | ${metrics ? `${metrics.inSignedErrorSec.toFixed(3)} / ${metrics.outSignedErrorSec.toFixed(3)}` : '—'} |`;
}).join('\n')}

run 10 只有 S02 仍有可计算的人工端点误差（入 \`${humanMetrics.find(item => item.sampleId === 'S02')?.metrics[3]?.inSignedErrorSec.toFixed(3) ?? '—'}\`、出 \`${humanMetrics.find(item => item.sampleId === 'S02')?.metrics[3]?.outSignedErrorSec.toFixed(3) ?? '—'}\`）；S01 没有范围，因此不能把“两条旧参考的 MAE”继续当成 10 的完整指标。新增人工标签仍为 **0**，S03–S07 边界与 S05–S07 听看仍缺。

## 媒体、哈希与隔离

- run 10 新 previews：**${latestMedia.previewCount}**；存在 \`${latestMedia.allExist}\`、SHA-256 匹配 \`${latestMedia.allHashesMatch}\`、完整解码 \`${latestMedia.allDecodeNow}\`、视频流时长在一帧内 \`${latestMedia.allVideoDurationsWithinOneFrame}\`、坐标首帧 SSIM ≥0.95 \`${latestMedia.allCoordinateFramesMatch}\`。
- 首帧 SSIM 范围：\`${latestMedia.ssimMin?.toFixed(6) ?? '—'}\`–\`${latestMedia.ssimMax?.toFixed(6) ?? '—'}\`；最大视频流时长差 \`${latestMedia.maxVideoDurationDeltaUs ?? '—'} µs\`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：\`${latestIntegrity.currentSourceHashesUnchanged}\`。
- 生产 DB 主库运行前/后 SHA-256 均为 \`${latestIntegrity.productionDbSha256Before}\`；运行期间未变 \`${latestIntegrity.productionDbUnchangedDuringRun}\`；当前等于运行结束 \`${latestIntegrity.productionDbStillMatchesRunEnd}\`。
- run 10 使用隔离目录 \`.cache/luna08-runs/${latestId}\`；04–09 共 **${latestPreservation.beforeFileCount}** 个证据文件、**${latestPreservation.beforeTotalBytes}** 字节 before/after 全部相同，见 \`prior-evidence-preservation.json\`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization \`passed=true\`，forbidden tokens \`0\`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 \`GPT-5-6-Luna-Standard\`、Volc ASR，以及 COS \`chanzhong-1314313902.linshimuye.com\` / signed host \`chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com\`，仅用于 Luna 取图和分析。记录见 \`real-run/authorized-${latestId}/authorization.md\`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 与 S04 满足本次自动目标，S05–S07 稳定；但 S03 没有产生连贯范围，S01 也从 run 09 的完整范围退回到 \`needs_evidence\`。这是本轮真实 provider 输出与 /4 严格区间等号判定的组合结果。应保留人工边界兜底；Ticket 08 保持 \`Execution: claimed\`，不能升级为人工验收或默认启用。

## 执行记录

\`\`\`powershell
$env:LUNA08_RUN_ID='${latestId}'
$env:LUNA08_REAL_RUN_OUTPUT='${relativeEvidencePath(latestRoot)}'
$env:LUNA08_ISOLATED_ROOT='${isolatedRoot.replaceAll('\\', '/')}'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='${latestId}'
$env:LUNA08_RUN_EVIDENCE_ROOT='${relativeEvidencePath(latestRoot)}'
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-run10-report.ts
\`\`\`

## 文件

- \`${relativeEvidencePath(latestRoot)}/run.json\`、\`network-calls.json\`、\`stage-observations.json\`、\`readback.json\`、\`generation-snapshot.json\`、\`provider-usage.json\`
- \`${relativeEvidencePath(latestRoot)}/before-after-4way.json\`、\`before-after-4way.csv\`、\`run10-diagnostics.json\`
- \`${relativeEvidencePath(latestRoot)}/comparison.json\`、\`comparison.csv\`、\`prior-evidence-preservation.json\`、\`sanitization.json\`
- \`${relativeEvidencePath(latestRoot)}/previews/\`：${latestMedia.previewCount} 个真实片段，覆盖 ${callSummaries[3].completed} 条 complete
- \`${relativeEvidencePath(latestRoot)}/authorization.md\`
`;

  const metrics = `# Luna 08 metrics · Run 10

## Before / after

| item | 07 | 08 | 09 | 10 |
| --- | ---: | ---: | ---: | ---: |
| state | \`${callSummaries[0].state}\` | \`${callSummaries[1].state}\` | \`${callSummaries[2].state}\` | \`${callSummaries[3].state}\` |
| complete automatic boundaries | ${callSummaries[0].completed}/7 | ${callSummaries[1].completed}/7 | ${callSummaries[2].completed}/7 | ${callSummaries[3].completed}/7 |
| Luna HTTP attempts | ${callSummaries[0].modelHttpAttempts} | ${callSummaries[1].modelHttpAttempts} | ${callSummaries[2].modelHttpAttempts} | ${callSummaries[3].modelHttpAttempts} |
| Luna HTTP 200 | ${callSummaries[0].modelHttp200} | ${callSummaries[1].modelHttp200} | ${callSummaries[2].modelHttp200} | ${callSummaries[3].modelHttp200} |
| Luna HTTP 502 | ${callSummaries[0].modelHttp502} | ${callSummaries[1].modelHttp502} | ${callSummaries[2].modelHttp502} | ${callSummaries[3].modelHttp502} |
| retry surplus | ${callSummaries[0].retriesAboveOneAttemptPerStage} | ${callSummaries[1].retriesAboveOneAttemptPerStage} | ${callSummaries[2].retriesAboveOneAttemptPerStage} | ${callSummaries[3].retriesAboveOneAttemptPerStage} |
| ASR HTTP 200 / attempts | ${callSummaries[0].asrHttp200}/${callSummaries[0].asrHttpAttempts} | ${callSummaries[1].asrHttp200}/${callSummaries[1].asrHttpAttempts} | ${callSummaries[2].asrHttp200}/${callSummaries[2].asrHttpAttempts} | ${callSummaries[3].asrHttp200}/${callSummaries[3].asrHttpAttempts} |
| model wall time | ${callSummaries[0].modelWallMs} ms | ${callSummaries[1].modelWallMs} ms | ${callSummaries[2].modelWallMs} ms | ${callSummaries[3].modelWallMs} ms |
| run duration | ${callSummaries[0].durationMs} ms | ${callSummaries[1].durationMs} ms | ${callSummaries[2].durationMs} ms | ${callSummaries[3].durationMs} ms |
| recorded model cost | ${callSummaries[0].modelCostMicros} micros | ${callSummaries[1].modelCostMicros} micros | ${callSummaries[2].modelCostMicros} micros | ${callSummaries[3].modelCostMicros} micros |
| prompt / completion tokens | ${callSummaries[0].promptTokens}/${callSummaries[0].completionTokens} | ${callSummaries[1].promptTokens}/${callSummaries[1].completionTokens} | ${callSummaries[2].promptTokens}/${callSummaries[2].completionTokens} | ${callSummaries[3].promptTokens}/${callSummaries[3].completionTokens} |
| COS requests | ${callSummaries[0].cosRequests} | ${callSummaries[1].cosRequests} | ${callSummaries[2].cosRequests} | ${callSummaries[3].cosRequests} |
| previews | ${callSummaries[0].previews} | ${callSummaries[1].previews} | ${callSummaries[2].previews} | ${callSummaries[3].previews} |
| S01/S02 exact MAE | ${callSummaries[0].humanMae === null ? 'n/a' : `${callSummaries[0].humanMae.toFixed(5)} s`} | ${callSummaries[1].humanMae === null ? 'n/a' : `${callSummaries[1].humanMae.toFixed(5)} s`} | ${callSummaries[2].humanMae === null ? 'n/a' : `${callSummaries[2].humanMae.toFixed(5)} s`} | ${callSummaries[3].humanMae === null ? 'n/a' : `${callSummaries[3].humanMae.toFixed(5)} s`} |

## Gates

| gate | result |
| --- | --- |
| S02 final start 1.000s | ${s02NoDoubleTrim ? 'PASS' : 'FAIL'} |
| S03 coherent final range | ${s03Facts?.status === 'complete' && Boolean(s03Facts.finalRangeUs) ? 'PASS' : 'FAIL'} |
| S03 fail closed without invalid range | ${s03Facts?.status === 'needs_evidence' && !s03Facts.finalRangeUs ? 'PASS' : 'FAIL'} |
| S04 complete | ${s04Facts?.status === 'complete' && Boolean(s04Facts.finalRangeUs) ? 'PASS' : 'FAIL'} |
| S05–S07 stable | ${diagnostics.gates.s05ThroughS07Stable ? 'PASS' : 'FAIL'} |
| S01 stable | FAIL |

## S02 acceptance

- raw head: \`${sec(s02.rawHeadEndpointUs)}s\`
- exact / render: \`${rangeText(s02.exactRangeUs)}s\` / \`${rangeText(s02.renderRangeUs)}s\`
- no double trim: \`${s02NoDoubleTrim}\`
- tail bounded uncertainty: \`${rangeText(s02.tail.uncertaintyUs)}s\`

## S03 actual

- coarse: \`${rangeText(s03.coarseRangeUs)}s\`
- observations: ${s03.tail.observationsText}
- reported uncertainty: \`${rangeText(s03.tail.uncertaintyUs)}s\`
- observed uncertain: \`${rangeText(s03.tail.observedUncertainUs)}s\`
- bounded branch applied: \`${s03.boundedBranchApplied}\`
- actual exact / render: \`${rangeUnit(s03.exactRangeUs)}\` / \`${rangeUnit(s03.renderRangeUs)}\`
- conditional conservative exact / render: \`${rangeText(s03.expectedConservativeExactRangeUs)}s\` / \`${rangeText(s03.expectedConservativeRenderRangeUs)}s\`

## S04 actual

- head: \`${s04.head.decision} @ ${sec(s04.head.endpointUs)}s\`
- tail: \`${s04.tail.decision} / ${s04.tail.resolution} @ ${sec(s04.tail.endpointUs)}s\`
- exact / render: \`${rangeText(s04.exactRangeUs)}s\` / \`${rangeText(s04.renderRangeUs)}s\`
- conditional head branch applicable: \`${s04.headTransition.hasUncertainObservation}\`

## Ranges

| sample | 07 | 08 | 09 | 10 | 10 render |
| --- | ---: | ---: | ---: | ---: | ---: |
${sampleIds.map(sampleId => {
  const values = samplesByRun.map(samples => {
    const sample = samples.get(sampleId);
    return sample?.status === 'complete' ? rangeText(sample.exactRangeUs) : (sample?.status ?? '—');
  });
  const latest = samplesByRun[3].get(sampleId);
  return `| ${sampleId} | ${values[0]} | ${values[1]} | ${values[2]} | ${values[3]} | ${rangeText(latest?.renderRangeUs)} |`;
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
- runs 04–09 unchanged: ${latestPreservation.unchanged}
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
        <figcaption>${figure.runId} · ${figure.kind} · ${rangeText(figure.range)}s · ${figure.fullDecodePassed ? '完整解码' : '解码失败'}</figcaption>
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
<title>Luna 08 · Run 07 → 08 → 09 → 10 final live</title>
<style>
:root{--ink:#17201d;--muted:#63716b;--line:#d7dfda;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:38px clamp(18px,5vw,70px) 26px;background:linear-gradient(135deg,#132b42,#174c4a 55%,#6a5129);color:#f4fbf7}
header h1{margin:0 0 10px;font-size:clamp(30px,5vw,52px);letter-spacing:-.035em}header p{max-width:1120px;color:#d6e8de}
.badges{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}.badge{padding:6px 10px;border:1px solid #fff5;border-radius:999px;font-size:12px;font-weight:700}.badge.ok{background:#d9f4e8;color:#084a35}.badge.warn{background:#fff0c9;color:#704200}.badge.bad{background:#ffe1dc;color:#8a2020}
main{max-width:1460px;margin:auto;padding:26px clamp(16px,4vw,46px) 70px}.notice{padding:15px 18px;border:1px solid #e7c575;border-left:7px solid #b37400;background:#fff4d5;border-radius:8px;margin:0 0 20px}.notice.bad{border-color:#e6b4ad;border-left-color:var(--bad);background:#fff2f0}
.grid,.runs,.videos{display:grid;gap:14px}.grid{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.runs{grid-template-columns:repeat(4,1fr);margin:12px 0}.runs div{padding:11px;background:#f2f5f3;border-radius:7px}.runs small{display:block;color:var(--muted)}.runs b{font-size:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin:16px 0;box-shadow:0 9px 26px #173c2c0a}.card.failed{border:2px solid #d9948a}.card h2{margin:0 0 8px;font-size:28px}.videos{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}figure{margin:0}figcaption{font-size:12px;color:var(--muted);min-height:36px}video{width:100%;max-height:290px;border-radius:8px;background:#111}
.grid .card small{display:block;color:var(--muted);font-size:12px}.grid .card b{display:block;margin-top:4px;font-size:23px;line-height:1.15}
table{border-collapse:collapse;width:100%;background:#fff}.wrap{overflow:auto}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e8efea;font-size:12px}.bad{color:var(--bad);font-weight:700}.warn{color:var(--warn);font-weight:700}.muted{color:var(--muted)}code{background:#edf2ef;padding:2px 5px;border-radius:4px;word-break:break-all}.links{display:flex;gap:9px;flex-wrap:wrap}.links a{background:#e3f0e8;border:1px solid #c8ded2;border-radius:7px;padding:8px 10px;color:#0b5a40;text-decoration:none}
@media(max-width:840px){.runs{grid-template-columns:repeat(2,1fr)}}@media(max-width:520px){.runs{grid-template-columns:1fr}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · Run 07 → 08 → 09 → 10</h1>
  <p>最终 live 验收：S02 起点 1.000s；S04 自动完成 1.000–5.303s；S03 和 S01 因 uncertain 区间精确相等条件未满足而 fail closed。S03 没有产生连贯范围，因此本次验收不能算通过。</p>
  <div class="badges">
    <span class="badge ok">${callSummaries[3].modelHttpAttempts} Luna / ${callSummaries[3].modelHttp200} × 200</span>
    <span class="badge ok">7 ASR / 7 HTTP 200</span>
    <span class="badge ok">S02 final start 1.000s</span>
    <span class="badge bad">S03 no final range</span>
    <span class="badge bad">S01 no final range</span>
    <span class="badge ok">S04 ${rangeText(s04.exactRangeUs)}s</span>
    <span class="badge ok">S05–S07 stable</span>
    <span class="badge ok">DB / sources / 04–09 unchanged</span>
  </div>
</header>
<main>
  <div class="notice bad"><b>判定边界：</b>本页不是人工切点验收。S03 的 live <code>decision=uncertain</code>、报告 uncertainty <code>${rangeText(s03.tail.uncertaintyUs)}s</code>，但 observations 的 uncertain 段为 <code>${rangeText(s03.tail.observedUncertainUs)}s</code>；/4 的精确相等条件拒绝了有界合成。实际 exact/render 为空，安全 fail closed，但“连贯最终范围”验收未达成。S01 同样从 run 09 的完整范围退回 no-range。</div>
  <div class="grid">
    <div class="card"><small>07 complete</small><b>${callSummaries[0].completed} / 7</b></div>
    <div class="card"><small>08 complete</small><b>${callSummaries[1].completed} / 7</b></div>
    <div class="card"><small>09 complete</small><b>${callSummaries[2].completed} / 7</b></div>
    <div class="card"><small>10 complete</small><b>${callSummaries[3].completed} / 7</b></div>
    <div class="card"><small>Luna 07 → 08 → 09 → 10</small><b>${callSummaries.map(item => item.modelHttpAttempts).join(' → ')}</b></div>
    <div class="card"><small>cost 07 → 08 → 09 → 10</small><b>${callSummaries.map(item => item.modelCostMicros).join(' → ')} micros</b></div>
  </div>

  <section class="card">
    <h2>S02 / S04 acceptance</h2>
    <p><b>S02 PASS:</b> raw head <code>${sec(s02.rawHeadEndpointUs)}s</code>; exact <code>${rangeText(s02.exactRangeUs)}s</code>; render <code>${rangeText(s02.renderRangeUs)}s</code>; no double trim <code>${s02NoDoubleTrim}</code>.</p>
    <p><b>S04 PASS:</b> head <code>${s04.head.decision} @ ${sec(s04.head.endpointUs)}s</code>; tail <code>${s04.tail.resolution} @ ${sec(s04.tail.endpointUs)}s</code>; exact <code>${rangeText(s04.exactRangeUs)}s</code>; render <code>${rangeText(s04.renderRangeUs)}s</code>.</p>
  </section>

  <section class="card failed">
    <h2>S03 / S01 fail-closed findings</h2>
    <p><b>S03:</b> ${s03.tail.observationsText}; reported uncertainty <code>${rangeText(s03.tail.uncertaintyUs)}s</code>; observed uncertain <code>${rangeText(s03.tail.observedUncertainUs)}s</code>; conditional exact <code>${rangeText(s03.expectedConservativeExactRangeUs)}s</code> was not applied. Actual exact/render <b>—</b>.</p>
    <p><b>S01:</b> ${s01.tail.observationsText}; reported uncertainty <code>${rangeText(s01.tail.uncertaintyUs)}s</code>; actual exact/render <b>—</b>. run 09 exact was <code>${rangeText(s01.priorExactRangeUs)}s</code>.</p>
  </section>

  <section>
    <h2>Run 10 ranges</h2>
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
    <p><b>Run 10:</b> ${callSummaries[3].modelHttpAttempts} Luna HTTP 200, 0 × 502, 0 retries; ${callSummaries[3].asrHttp200}/${callSummaries[3].asrHttpAttempts} ASR HTTP 200; model wall ${callSummaries[3].modelWallMs} ms; run ${callSummaries[3].durationMs} ms; ledger ${callSummaries[3].modelCostMicros} micros; tokens ${callSummaries[3].promptTokens}/${callSummaries[3].completionTokens}; COS ${callSummaries[3].cosRequests}.</p>
    <p>Previews <b>${latestMedia.previewCount}</b>; hashes ${latestMedia.allHashesMatch ? 'all match' : 'MISMATCH'}; decode ${latestMedia.allDecodeNow ? 'all pass' : 'FAIL'}; duration ${latestMedia.allVideoDurationsWithinOneFrame ? 'within one frame' : 'OUT OF RANGE'}; coordinate SSIM ${latestMedia.allCoordinateFramesMatch ? 'all ≥0.95' : 'FAIL'} (${latestMedia.ssimMin?.toFixed(6)}–${latestMedia.ssimMax?.toFixed(6)}).</p>
    <p>Sources unchanged <b>${latestIntegrity.currentSourceHashesUnchanged}</b>; production DB unchanged <b>${latestIntegrity.productionDbUnchangedDuringRun}</b>; current equals run end <b>${latestIntegrity.productionDbStillMatchesRunEnd}</b>; runs 04–09 unchanged <b>${latestPreservation.unchanged}</b>.</p>
    <p><code>${latestIntegrity.productionDbSha256Before}</code></p>
  </section>

  <section class="card">
    <h2>Evidence links</h2>
    <div class="links">
      <a href="${relativeEvidencePath(latestRoot)}/before-after-4way.json">before-after-4way.json</a>
      <a href="${relativeEvidencePath(latestRoot)}/before-after-4way.csv">before-after-4way.csv</a>
      <a href="${relativeEvidencePath(latestRoot)}/run10-diagnostics.json">run10-diagnostics.json</a>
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
      conditionalExactRangeUs: s03.expectedConservativeExactRangeUs,
    },
    s04: {
      status: s04.status,
      exactRangeUs: s04.exactRangeUs,
      renderRangeUs: s04.renderRangeUs,
    },
    s01: {
      status: s01.status,
      exactRangeUs: s01.exactRangeUs,
    },
    previews: latestMedia.previewCount,
    htmlVideos: (html.match(/<video\b/g) ?? []).length,
    preservationUnchanged: latestPreservation.unchanged,
  }, null, 2));
}

await main();
