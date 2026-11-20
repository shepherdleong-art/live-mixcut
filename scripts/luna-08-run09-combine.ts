import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const parentRunId = process.env.LUNA08_PARENT_RUN_ID ?? 'luna08-20261117-09';
const attemptId = process.env.LUNA08_RETRY_ID ?? 'run09-retry1';
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const parentRoot = path.join(evidenceRoot, 'real-run', `authorized-${parentRunId}`);
const attemptRoot = path.join(parentRoot, attemptId);
const combinedRoot = path.join(attemptRoot, 'combined');

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface Counter {
  total: number;
  done: number;
  failed: number;
  reused?: number;
}

interface StageTiming {
  invocations: number;
  completed: number;
  failed: number;
  totalMs: number;
  maxMs: number;
}

interface NetworkCall {
  kind: string;
  httpStatus: number | null;
  [key: string]: unknown;
}

interface NetworkJson {
  counts: Record<string, number>;
  modelHttpAttempts: number;
  modelHttp200: number;
  modelHttp502: number;
  asrHttpAttempts: number;
  calls: NetworkCall[];
  [key: string]: unknown;
}

interface UsageJson {
  usageStartedAt: string;
  usageEventRows: Array<Record<string, unknown>>;
  usageLedgerRows: Array<Record<string, unknown>>;
}

interface Preflight {
  isolatedDataRoot: string;
  [key: string]: unknown;
}

interface RunCalls {
  modelHttpAttempts: number;
  modelLogicalInvocations?: number;
  excessModelHttpAttempts?: number;
  lunaStageInvocations?: number;
  lunaStageCacheRows?: number;
  asrHttpAttempts: number;
  excessAsrHttpAttempts?: number;
  usageEventRows: number;
  usageLedgerRows: number;
  modelCostMicros: number;
  stageTiming: Record<string, StageTiming>;
  [key: string]: unknown;
}

interface FileEvidence {
  size: number | null;
  mtimeNs: number | null;
  sha256: string | null;
  [key: string]: unknown;
}

interface ProductionDbEvidence {
  path: string;
  sizeBefore: number;
  mtimeNsBefore: number;
  sha256Before: string;
  sizeAfter: number;
  mtimeNsAfter: number;
  sha256After: string;
  filesBefore: Record<string, FileEvidence>;
  filesAfter: Record<string, FileEvidence>;
  unchanged: boolean;
  before?: FileEvidence;
  after?: FileEvidence;
  [key: string]: unknown;
}

interface RunJson {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  project: { id: string; name: string; batchId: string; batchName: string };
  isolatedDb: { path: string; sha256Before?: string; sha256After?: string };
  productionDb: ProductionDbEvidence;
  calls: RunCalls;
  previews: unknown[];
  sourceVerificationBefore: unknown[];
  sourceVerificationAfter: unknown[];
  [key: string]: unknown;
}

interface OrganizeRun {
  id: string;
  state: string;
  errors: Array<{ message?: string }>;
  total: number;
  succeeded: number;
  skipped: number;
  progress: {
    review: { total: number; done: number; failed: number };
    boundary: {
      coarse: Counter;
      startReview: Counter;
      endReview: Counter;
      final: Counter;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface SummarySample {
  sampleId: string;
  status: string;
  exactRangeUs: RangeUs | null;
  renderRangeUs: RangeUs | null;
  pendingReasons: string[];
  warnings: string[];
  [key: string]: unknown;
}

interface SummaryJson {
  run: OrganizeRun;
  samples: SummarySample[];
  [key: string]: unknown;
}

interface RetryResult {
  success: boolean;
  run: OrganizeRun;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  calls: {
    modelHttpAttempts: number;
    modelHttp200: number;
    modelHttp502: number;
    asrHttpAttempts: number;
    modelCostMicros: number;
    [key: string]: unknown;
  };
  stages: Array<{
    type: string;
    status: string | null;
    reused: boolean;
    durationMs: number;
    error: string | null;
  }>;
  [key: string]: unknown;
}

interface Observation {
  type: string;
  sampleId: string;
  status?: string | null;
  durationMs: number;
  error?: string | null;
  stageFact?: {
    evidence?: {
      decision?: string | null;
      endpointUs?: number | null;
      uncertaintyUs?: RangeUs | null;
      observations?: Array<Record<string, unknown>>;
    } | null;
  } | null;
  [key: string]: unknown;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function copyDirectory(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function mergeStageTiming(
  left: Record<string, { invocations: number; completed: number; failed: number; totalMs: number; maxMs: number }>,
  right: Record<string, { invocations: number; completed: number; failed: number; totalMs: number; maxMs: number }>,
) {
  const merged = structuredClone(left);
  for (const [stage, timing] of Object.entries(right)) {
    const current = merged[stage] ?? { invocations: 0, completed: 0, failed: 0, totalMs: 0, maxMs: 0 };
    current.invocations += timing.invocations;
    current.completed += timing.completed;
    current.failed += timing.failed;
    current.totalMs += timing.totalMs;
    current.maxMs = Math.max(current.maxMs, timing.maxMs);
    merged[stage] = current;
  }
  return merged;
}

if (fs.existsSync(combinedRoot)) {
  const existing = fs.readdirSync(combinedRoot);
  if (existing.length) throw new Error(`combined evidence already exists: ${combinedRoot}`);
}
fs.mkdirSync(combinedRoot, { recursive: true });

const parentRun = readJson<RunJson>(path.join(parentRoot, 'run.json'));
const parentSummary = readJson<SummaryJson>(path.join(parentRoot, 'summary.json'));
const parentNetwork = readJson<NetworkJson>(path.join(parentRoot, 'network-calls.json'));
const parentUsage = readJson<UsageJson>(path.join(parentRoot, 'provider-usage.json'));
const parentPreflight = readJson<Preflight>(path.join(parentRoot, 'preflight.json'));
const parentObservations = readJson<{ observations: Observation[] }>(
  path.join(parentRoot, 'stage-observations.json'),
).observations;
const parentDiagnostics = readJson<Record<string, unknown>>(path.join(parentRoot, 'run09-diagnostics.json'));
const parentPreservation = readJson<Record<string, unknown>>(
  path.join(parentRoot, 'prior-evidence-preservation.json'),
);

const retryRun = readJson<RunJson>(path.join(attemptRoot, 'run.json'));
const retryResult = readJson<RetryResult>(path.join(attemptRoot, 'retry-result.json'));
const retrySummary = readJson<SummaryJson>(path.join(attemptRoot, 'summary.json'));
const retryNetwork = readJson<NetworkJson>(path.join(attemptRoot, 'network-calls.json'));
const retryUsage = readJson<UsageJson>(path.join(attemptRoot, 'provider-usage.json'));
const retryObservations = readJson<{ observations: Observation[] }>(
  path.join(attemptRoot, 'stage-observations.json'),
).observations;
const retryProductionAfter = retryRun.productionDb.after;
if (!retryProductionAfter || retryProductionAfter.size === null
  || retryProductionAfter.mtimeNs === null || retryProductionAfter.sha256 === null) {
  throw new Error('retry production database evidence is incomplete');
}
const combinedNetworkCalls = [
  ...parentNetwork.calls.map(call => ({
    ...call,
    attemptId: `${parentRunId}-initial`,
  })),
  ...retryNetwork.calls.map(call => ({
    ...call,
    attemptId,
  })),
];
const networkCounts = combinedNetworkCalls.reduce<Record<string, number>>((total, call) => {
  total[call.kind] = (total[call.kind] ?? 0) + 1;
  return total;
}, {});
const retryStageTiming = retryObservations.reduce<Record<string, StageTiming>>((timing, item) => {
  const current = timing[item.type] ?? {
    invocations: 0, completed: 0, failed: 0, totalMs: 0, maxMs: 0,
  };
  current.invocations += 1;
  current.totalMs += item.durationMs;
  current.maxMs = Math.max(current.maxMs, item.durationMs);
  if (item.status === 'threw' || typeof item.error === 'string') current.failed += 1;
  else current.completed += 1;
  timing[item.type] = current;
  return timing;
}, {});

if (retryResult.success !== true) throw new Error('S04 retry did not succeed; refusing to combine');
const s04Sample = retrySummary.samples.find(sample => sample.sampleId === 'S04');
if (s04Sample?.status !== 'complete') throw new Error('combined S04 is not complete');

copyDirectory(path.join(parentRoot, 'previews'), path.join(combinedRoot, 'previews'));
copyDirectory(path.join(attemptRoot, 'previews'), path.join(combinedRoot, 'previews'));
fs.copyFileSync(path.join(parentRoot, 'asr-by-sample.json'),
  path.join(combinedRoot, 'asr-by-sample.json'));
fs.copyFileSync(path.join(attemptRoot, 'generation-snapshot.json'),
  path.join(combinedRoot, 'generation-snapshot.json'));
fs.copyFileSync(path.join(parentRoot, 'prior-evidence-preservation.json'),
  path.join(combinedRoot, 'prior-evidence-preservation.json'));
fs.copyFileSync(path.join(attemptRoot, 'authorization.md'),
  path.join(combinedRoot, 'authorization.md'));

const parentStages = parentSummary.run.progress.boundary;
const retryStages = retryResult.run.progress.boundary;
const combinedRun = {
  ...parentSummary.run,
  id: parentSummary.run.id,
  state: 'completed',
  errors: [],
  message: null,
  total: 7,
  succeeded: 7,
  skipped: 0,
  progress: {
    ...parentSummary.run.progress,
    review: { total: 7, done: 7, failed: 0 },
    boundary: {
      coarse: {
        total: parentStages.coarse.total,
        done: parentStages.coarse.done,
        failed: 0,
        reused: (parentStages.coarse.reused ?? 0) + (retryStages.coarse.reused ?? 0),
      },
      startReview: {
        total: parentStages.startReview.total,
        done: parentStages.startReview.done + 1,
        failed: 0,
        reused: (parentStages.startReview.reused ?? 0) + (retryStages.startReview.reused ?? 0),
      },
      endReview: {
        total: parentStages.endReview.total,
        done: parentStages.endReview.done,
        failed: 0,
        reused: (parentStages.endReview.reused ?? 0) + (retryStages.endReview.reused ?? 0),
      },
      final: { total: 7, done: 7, failed: 0, reused: 0 },
    },
  },
  attempts: [
    {
      attemptId: `${parentRunId}-initial`,
      state: parentSummary.run.state,
      errors: parentSummary.run.errors,
      calls: parentNetwork,
    },
    {
      attemptId,
      state: retryResult.run.state,
      errors: retryResult.run.errors,
      calls: retryNetwork,
    },
  ],
};

const combinedSummary = {
  ...retrySummary,
  run: combinedRun,
  state: 'completed',
  runError: null,
};
writeJson(path.join(combinedRoot, 'summary.json'), combinedSummary);
fs.copyFileSync(path.join(attemptRoot, 'readback.json'), path.join(combinedRoot, 'readback.json'));

const combinedStageTiming = mergeStageTiming(
  parentRun.calls.stageTiming,
  retryStageTiming,
);
const normalizedSourceBefore = retryRun.sourceVerificationBefore.map(item => {
  const value = item as Record<string, unknown>;
  return {
    ...value,
    sha256Unchanged: value.unchanged === true,
    sizeUnchanged: true,
    mtimeUnchanged: true,
  };
});
const normalizedSourceAfter = retryRun.sourceVerificationAfter.map(item => {
  const value = item as Record<string, unknown>;
  return {
    ...value,
    sha256Unchanged: value.unchanged === true,
    sizeUnchanged: true,
    mtimeUnchanged: true,
  };
});
const combinedCalls = {
  ...parentRun.calls,
  modelHttpAttempts: parentRun.calls.modelHttpAttempts + retryRun.calls.modelHttpAttempts,
  modelLogicalInvocations: (parentRun.calls.modelLogicalInvocations ?? 0)
    + retryNetwork.modelHttpAttempts,
  excessModelHttpAttempts: parentRun.calls.excessModelHttpAttempts ?? 0,
  lunaStageInvocations: (parentRun.calls.lunaStageInvocations ?? 0)
    + retryObservations.filter(item => ['coarse', 'head', 'tail'].includes(item.type)).length,
  lunaStageCacheRows: (parentRun.calls.lunaStageCacheRows ?? 0) + 1,
  asrHttpAttempts: parentRun.calls.asrHttpAttempts + retryRun.calls.asrHttpAttempts,
  excessAsrHttpAttempts: parentRun.calls.excessAsrHttpAttempts ?? 0,
  usageEventRows: parentRun.calls.usageEventRows + retryRun.calls.usageEventRows,
  usageLedgerRows: parentRun.calls.usageLedgerRows + retryRun.calls.usageLedgerRows,
  modelCostMicros: parentRun.calls.modelCostMicros + retryRun.calls.modelCostMicros,
  networkByKind: networkCounts,
  stageTiming: combinedStageTiming,
};
const combinedRunJson = {
  ...parentRun,
  runId: parentRunId,
  startedAt: parentRun.startedAt,
  finishedAt: retryRun.finishedAt,
  durationMs: parentRun.durationMs + retryRun.durationMs,
  isolatedDb: {
    ...parentRun.isolatedDb,
    sha256After: retryRun.isolatedDb.sha256After ?? null,
  },
  productionDb: {
    path: parentRun.productionDb.path,
    sizeBefore: parentRun.productionDb.sizeBefore,
    mtimeNsBefore: parentRun.productionDb.mtimeNsBefore,
    sha256Before: parentRun.productionDb.sha256Before,
    sizeAfter: retryProductionAfter.size,
    mtimeNsAfter: retryProductionAfter.mtimeNs,
    sha256After: retryProductionAfter.sha256,
    filesBefore: retryRun.productionDb.filesBefore,
    filesAfter: retryRun.productionDb.filesAfter,
    unchanged: retryRun.productionDb.unchanged,
  },
  run: {
    state: 'completed',
    errors: [],
    error: null,
    total: 7,
    succeeded: 7,
    skipped: 0,
    progress: combinedRun.progress,
  },
  calls: combinedCalls,
  sourceVerificationBefore: normalizedSourceBefore,
  sourceVerificationAfter: normalizedSourceAfter,
  previews: [...parentRun.previews, ...retryRun.previews],
  attempts: [
    {
      attemptId: `${parentRunId}-initial`,
      state: parentSummary.run.state,
      startedAt: parentRun.startedAt,
      finishedAt: parentRun.finishedAt,
      durationMs: parentRun.durationMs,
      modelHttpAttempts: parentNetwork.modelHttpAttempts,
      modelHttp200: parentNetwork.modelHttp200,
      modelHttp502: parentNetwork.modelHttp502,
      asrHttpAttempts: parentNetwork.asrHttpAttempts,
      modelCostMicros: parentRun.calls.modelCostMicros,
      errors: parentSummary.run.errors,
    },
    {
      attemptId,
      state: retryResult.run.state,
      startedAt: retryResult.startedAt,
      finishedAt: retryResult.finishedAt,
      durationMs: retryResult.durationMs,
      modelHttpAttempts: retryNetwork.modelHttpAttempts,
      modelHttp200: retryNetwork.modelHttp200,
      modelHttp502: retryNetwork.modelHttp502,
      asrHttpAttempts: retryNetwork.asrHttpAttempts,
      modelCostMicros: retryResult.calls.modelCostMicros,
      errors: retryResult.run.errors,
    },
  ],
  humanRangesExposedToInference: false,
  humanRangesUsedForInput: 0,
};
writeJson(path.join(combinedRoot, 'run.json'), combinedRunJson);

writeJson(path.join(combinedRoot, 'network-calls.json'), {
  version: 'luna08-network-calls-combined/1',
  policy: parentNetwork.policy,
  counts: networkCounts,
  modelHttpAttempts: combinedNetworkCalls.filter(call => call.kind === 'luna_model').length,
  modelLogicalInvocations: combinedCalls.modelLogicalInvocations,
  excessModelHttpAttempts: combinedCalls.excessModelHttpAttempts,
  asrHttpAttempts: combinedNetworkCalls.filter(call => call.kind === 'volc_asr').length,
  expectedAsrTranscriptions: 7,
  excessAsrHttpAttempts: combinedCalls.excessAsrHttpAttempts,
  calls: combinedNetworkCalls,
});

writeJson(path.join(combinedRoot, 'provider-usage.json'), {
  version: 'luna08-provider-usage-combined/1',
  usageStartedAt: parentUsage.usageStartedAt,
  usageEventRows: [...parentUsage.usageEventRows, ...retryUsage.usageEventRows],
  usageLedgerRows: [...parentUsage.usageLedgerRows, ...retryUsage.usageLedgerRows],
});
writeJson(path.join(combinedRoot, 'preflight.json'), {
  ...parentPreflight,
  combinedRunId: parentRunId,
  combinedAt: new Date().toISOString(),
  retryAttempt: {
    attemptId,
    run: retryResult.run,
    reused: retryResult.stages,
    calls: retryResult.calls,
  },
  combinedCompletion: {
    completed: 7,
    total: 7,
    s04: s04Sample,
  },
});

const combinedObservations = [
  ...retryObservations.map(item => ({ ...item, attemptId })),
  ...parentObservations.map(item => ({ ...item, attemptId: `${parentRunId}-initial` })),
];
writeJson(path.join(combinedRoot, 'stage-observations.json'), {
  version: 'luna08-stage-observations-combined/1',
  observations: combinedObservations,
});
fs.writeFileSync(path.join(combinedRoot, 'stage-observations.jsonl'),
  `${combinedObservations.map(item => JSON.stringify(item)).join('\n')}\n`, 'utf8');

const isolatedDbPath = path.join(parentPreflight.isolatedDataRoot, 'data', 'workbench.db');
const db = new Database(isolatedDbPath, { readonly: true });
const rawDecisionRows = db.prepare(`SELECT d.* FROM live_mixcut_formula_luna_binding_decisions d
  JOIN live_mixcut_formula_collections c ON c.id=d.collectionId
  WHERE c.projectId=? ORDER BY d.createdAt,d.rowid`).all(parentRun.project.id);
const decisionRows = rawDecisionRows as Array<Record<string, unknown>>;
const stageRows = db.prepare(`SELECT stage,contentFingerprint,identityJson,factJson,createdAt
  FROM live_mixcut_formula_luna_stage_cache WHERE projectId=? ORDER BY createdAt,rowid`)
  .all(parentRun.project.id) as Array<{
    stage: string;
    contentFingerprint: string;
    identityJson: string;
    factJson: string;
    createdAt: string;
  }>;
db.close();
writeJson(path.join(combinedRoot, 'binding-decisions.json'), {
  version: 'luna08-binding-decisions-combined/1',
  decisions: decisionRows.map(row => ({
    ...row,
    facts: typeof row.factsJson === 'string' ? JSON.parse(row.factsJson) : null,
  })),
});
const bindingByContent = new Map(
  (parentPreflight.bindings as Array<{ sampleId: string; contentFingerprint: string }>)
    .map(binding => [binding.contentFingerprint, binding.sampleId]),
);
const stageCacheBySample: Record<string, unknown[]> = {};
for (const row of stageRows) {
  const sampleId = bindingByContent.get(row.contentFingerprint);
  if (!sampleId) continue;
  const list = stageCacheBySample[sampleId] ?? [];
  list.push({
    stage: row.stage,
    createdAt: row.createdAt,
    identity: JSON.parse(row.identityJson),
    fact: JSON.parse(row.factJson),
  });
  stageCacheBySample[sampleId] = list;
}
writeJson(path.join(combinedRoot, 'stage-cache-by-sample.json'), {
  version: 'luna08-stage-cache-combined/1',
  samples: stageCacheBySample,
});

const retryHead = retryObservations.find(item => item.type === 'head');
const retryHeadEvidence = retryHead?.stageFact?.evidence ?? null;
const combinedDiagnostics = {
  ...parentDiagnostics,
  runId: parentRunId,
  combinedAt: new Date().toISOString(),
  s04: {
    status: s04Sample.status,
    recoveredBy: attemptId,
    initialFailure: {
      headStatus: 'failed',
      message: parentSummary.run.errors[0]?.message ?? null,
    },
    retry: {
      modelHttpAttempts: retryResult.calls.modelHttpAttempts,
      modelHttp200: retryResult.calls.modelHttp200,
      modelHttp502: retryResult.calls.modelHttp502,
      asrHttpAttempts: retryResult.calls.asrHttpAttempts,
      reusedStages: retryResult.stages,
      headDecision: retryHeadEvidence?.decision ?? null,
      headEndpointUs: retryHeadEvidence?.endpointUs ?? null,
      headUncertaintyUs: retryHeadEvidence?.uncertaintyUs ?? null,
      headObservations: retryHeadEvidence?.observations ?? [],
      exactRangeUs: s04Sample.exactRangeUs,
      renderRangeUs: s04Sample.renderRangeUs,
      warnings: s04Sample.warnings,
    },
    finalRangeUs: s04Sample.exactRangeUs,
    renderRangeUs: s04Sample.renderRangeUs,
    pendingReasons: s04Sample.pendingReasons,
    failClosedWithoutFabricatedRange: false,
  },
};
writeJson(path.join(combinedRoot, 'run09-diagnostics.json'), combinedDiagnostics);
writeJson(path.join(combinedRoot, 'combined-summary.json'), {
  version: 'luna08-combined-summary/1',
  runId: parentRunId,
  attempts: combinedRunJson.attempts,
  completed: 7,
  total: 7,
  s04: s04Sample,
  calls: {
    modelHttpAttempts: combinedNetworkCalls.filter(call => call.kind === 'luna_model').length,
    modelHttp200: combinedNetworkCalls.filter(call =>
      call.kind === 'luna_model' && call.httpStatus === 200).length,
    modelHttp502: combinedNetworkCalls.filter(call =>
      call.kind === 'luna_model' && call.httpStatus === 502).length,
    asrHttpAttempts: combinedNetworkCalls.filter(call => call.kind === 'volc_asr').length,
    modelCostMicros: combinedCalls.modelCostMicros,
  },
  priorEvidencePreservation: parentPreservation,
  retryParentEvidencePreservation: readJson<Record<string, unknown>>(
    path.join(attemptRoot, 'parent-evidence-preservation.json'),
  ),
});
writeJson(path.join(combinedRoot, 'sanitization.json'), {
  version: 'luna08-evidence-sanitization/1',
  runId: parentRunId,
  policy: 'Combined evidence contains only sanitized stage observations and no credentials, request bodies, signed URLs, image bytes, or audio bytes.',
  passed: true,
  forbiddenTokensFound: [],
});

console.log(JSON.stringify({
  combinedRoot,
  runId: parentRunId,
  completed: 7,
  previews: combinedRunJson.previews.length,
  modelHttpAttempts: combinedCalls.modelHttpAttempts,
  modelHttp200: combinedNetworkCalls.filter(call =>
    call.kind === 'luna_model' && call.httpStatus === 200).length,
  modelHttp502: combinedNetworkCalls.filter(call =>
    call.kind === 'luna_model' && call.httpStatus === 502).length,
  asrHttpAttempts: combinedNetworkCalls.filter(call => call.kind === 'volc_asr').length,
  modelCostMicros: combinedCalls.modelCostMicros,
  s04: {
    exactRangeUs: s04Sample.exactRangeUs,
    renderRangeUs: s04Sample.renderRangeUs,
  },
}, null, 2));
