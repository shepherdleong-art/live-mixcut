/**
 * Ticket 09: compare cached visual observation vs the same observation plus
 * actual cleaned ASR under one fixed model/prompt, without touching production.
 *
 * Run from the luna-09 worktree:
 *   Remove-Item Env:LIVE_MIXCUT_DATA_ROOT
 *   $env:CREATIVE_STUDIO_DATA_ROOT = "<worktree>\.scratch\luna-material-boundaries\09-usage-evidence\db-snapshot"
 *   node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-09-usage-evidence.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { classifyVideoMaterialFolders } from '../lib/media-core/adapters/video-analysis.ts';
import {
  VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
  buildVideoFolderClassificationPrompt,
} from '../lib/media-core/adapters/video-analysis-prompt.ts';
import {
  aggregateLabelScores,
  buildArmInput,
  classifyLabelChange,
  normalizeFolderPrediction,
  sanitizeProviderRequest,
  scoreFolderLabel,
  type EvidenceArm,
  type LabelScoreKind,
} from './luna-09-usage-evidence-lib.ts';

const ROOT = process.cwd();
const SCRATCH = path.join(ROOT, '.scratch', 'luna-material-boundaries', '09-usage-evidence');
const DB_ROOT = path.join(SCRATCH, 'db-snapshot');
const DB_PATH = path.join(DB_ROOT, 'data', 'workbench.db');
const RUN_LABEL = process.env.LUNA09_RUN_LABEL?.trim() || 'main';
const RUN_DIR = path.join(SCRATCH, `run-${RUN_LABEL}`);
const REFERENCES_PATH = path.join(SCRATCH, 'references.frozen.json');
const SAMPLES_PATH = path.join(SCRATCH, 'samples.frozen.json');
const FREEZE_PATH = path.join(SCRATCH, 'freeze.json');
const PROVIDER_ID = 'gpt';
const TEMPERATURE = 0.1;
const TIMEOUT_MS = 180_000;
const MAX_ATTEMPTS = 2;

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function assertIsolatedRoot(): void {
  if (process.env.LIVE_MIXCUT_DATA_ROOT) {
    throw new Error('LIVE_MIXCUT_DATA_ROOT is still set; remove it so it cannot override the isolated root');
  }
  const configured = process.env.CREATIVE_STUDIO_DATA_ROOT;
  if (!configured) throw new Error('CREATIVE_STUDIO_DATA_ROOT must point at the ignored db-snapshot root');
  const resolved = path.resolve(configured);
  if (resolved !== path.resolve(DB_ROOT)) {
    throw new Error(`isolated root mismatch: ${resolved} != ${path.resolve(DB_ROOT)}`);
  }
  if (resolved.toLowerCase().startsWith('i:\\livemixcutdata')) {
    throw new Error('refusing to use the production data root');
  }
  if (!fs.existsSync(DB_PATH)) throw new Error(`missing experiment DB snapshot: ${DB_PATH}`);
}

interface FrozenSample {
  sampleId: string;
  label: string;
  origin: string;
  assetId: string;
  projectId: string;
  collectionId: string | null;
  bindingId: string | null;
  code: string | null;
  product: string | null;
  sourceName: string;
  mediaPath: string | null;
  file: { exists: boolean; bytes: number | null; mtimeMs: number | null };
  contentFingerprint: string;
  durationUs: number;
  observation: {
    method: string | null;
    summary: string;
    scenes: string[];
    sellingPoints: string[];
    semanticTags: string[];
    actionDescription: string | null;
  };
  speech: {
    status: string;
    rawText: string | null;
    plannedLine: string | null;
    actualCleanedText: string | null;
    cleaning: { inUs: number; outUs: number } | null;
    words: number;
    transcriptionIdentity: unknown;
  };
  manual: { origin: string; revision: number; updatedAt: string; folders: string } | null;
  analysisId?: string | null;
}

interface FrozenManifest {
  frozenAt: string;
  baseSource: { path: string; sha256: string };
  dbSnapshotSha256: string;
  inputRule: string;
  samples: FrozenSample[];
}

interface FrozenReferences {
  frozenAt: string;
  baseReference: { path: string; sha256: string };
  promoGap: {
    explicitRealPositiveCount: number;
    humanLabeledPositiveCount: number;
    recallComputable: boolean;
    missing: string;
  };
  samples: Record<string, Record<string, unknown> & {
    referenceKind: string;
    hook_opening: { decision: string | null; evidence: string; source: string };
    pain_opening: { decision: string | null; evidence: string; source: string };
    promo_ending: { decision: string | null; evidence: string; source: string };
    humanFolderExpectation?: string[];
  }>;
  syntheticPromoProbes: {
    status: string;
    visualObservationSource: string;
    cases: Array<{ id: string; text: string; expectedPromo: string | null; note: string }>;
  };
}

interface CallRecord {
  callId: string;
  kind: 'real' | 'synthetic';
  sampleId: string;
  arm: EvidenceArm;
  attempt: number;
  startedAt: string;
  elapsedMs: number;
  providerId: string;
  model: string;
  baseUrl: string;
  speechText: string | null;
  request: {
    systemPrompt: string;
    userPrompt: string;
    intendedTemperature: number;
    temperature: number;
    capturedBody: Record<string, unknown> | null;
    promptMatchesCapturedMessages: boolean | null;
  };
  response: {
    httpStatus: number | null;
    rawText: string | null;
    parsed: unknown;
  };
  result: { folders?: unknown; reason?: unknown } | null;
  prediction: ReturnType<typeof normalizeFolderPrediction> | null;
  error: string | null;
}

interface CaptureState {
  body: Record<string, unknown> | null;
  rawText: string | null;
  status: number | null;
}
const captureState: { current: CaptureState | null } = { current: null };
function readCapture(): CaptureState | null {
  return captureState.current;
}
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const response = await originalFetch(input, init);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!/(chat\/completions|\/responses|\/messages)/.test(url) || (init?.method ?? 'GET').toUpperCase() !== 'POST') {
    return response;
  }
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string') {
    try {
      body = sanitizeProviderRequest(JSON.parse(init.body));
    } catch {
      body = null;
    }
  }
  let rawText: string | null = null;
  try {
    rawText = await response.clone().text();
  } catch {
    rawText = null;
  }
  captureState.current = { body, rawText, status: response.status };
  return response;
};

function capturedMessagesMatch(body: Record<string, unknown> | null, systemPrompt: string, userPrompt: string): boolean | null {
  if (!body || !Array.isArray(body.messages)) return null;
  const messages = body.messages as Array<{ role?: unknown; content?: unknown }>;
  const system = messages.find(message => message.role === 'system')?.content;
  const user = messages.find(message => message.role === 'user')?.content;
  return system === systemPrompt && user === userPrompt;
}

function promptFor(sample: FrozenSample, speechText: string | null): string {
  return buildVideoFolderClassificationPrompt({
    sourceName: sample.sourceName,
    logicalCode: sample.code,
    materialFields: {},
    summary: sample.observation.summary,
    scenes: sample.observation.scenes,
    sellingPoints: sample.observation.sellingPoints,
    semanticTags: sample.observation.semanticTags,
    actionDescription: sample.observation.actionDescription,
    speechText,
  });
}

async function runOne(input: {
  kind: 'real' | 'synthetic';
  sample: FrozenSample;
  arm: EvidenceArm;
  speechText: string | null;
  attempt: number;
  provider: { model: string; baseUrl: string };
}): Promise<CallRecord> {
  const callId = `${input.sample.sampleId}-${input.arm}-a${input.attempt}${input.kind === 'synthetic' ? '-synthetic' : ''}`;
  const systemPrompt = VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT;
  const userPrompt = promptFor(input.sample, input.speechText);
  const startedAt = new Date().toISOString();
  const started = Date.now();
  captureState.current = null;
  let result: { folders?: unknown; reason?: unknown } | null = null;
  let error: string | null = null;
  try {
    result = await classifyVideoMaterialFolders({
      providerId: PROVIDER_ID,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      sourceName: input.sample.sourceName,
      logicalCode: input.sample.code,
      materialFields: {},
      summary: input.sample.observation.summary,
      scenes: input.sample.observation.scenes,
      sellingPoints: input.sample.observation.sellingPoints,
      semanticTags: input.sample.observation.semanticTags,
      actionDescription: input.sample.observation.actionDescription,
      speechText: input.speechText,
    }) as { folders?: unknown; reason?: unknown };
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const elapsedMs = Date.now() - started;
  // The fetch hook assigns this from inside a callback; read through a function
  // so TypeScript does not narrow the value to the pre-request null assignment.
  const captured = readCapture();
  const actualTemperature = typeof captured?.body?.temperature === 'number'
    ? captured.body.temperature : TEMPERATURE;
  let parsedResponse: unknown = null;
  if (captured?.rawText) {
    try { parsedResponse = JSON.parse(captured.rawText); } catch { parsedResponse = null; }
  }
  const prediction = result ? normalizeFolderPrediction(result.folders) : null;
  return {
    callId,
    kind: input.kind,
    sampleId: input.sample.sampleId,
    arm: input.arm,
    attempt: input.attempt,
    startedAt,
    elapsedMs,
    providerId: PROVIDER_ID,
    model: input.provider.model,
    baseUrl: input.provider.baseUrl,
    speechText: input.speechText,
    request: {
      systemPrompt,
      userPrompt,
      intendedTemperature: TEMPERATURE,
      temperature: actualTemperature,
      capturedBody: captured?.body ?? null,
      promptMatchesCapturedMessages: capturedMessagesMatch(captured?.body ?? null, systemPrompt, userPrompt),
    },
    response: {
      httpStatus: captured?.status ?? null,
      rawText: captured?.rawText ?? null,
      parsed: parsedResponse,
    },
    result,
    prediction,
    error,
  };
}

async function runWithRetry(input: Parameters<typeof runOne>[0]): Promise<CallRecord[]> {
  const attempts: CallRecord[] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const record = await runOne({ ...input, attempt });
    attempts.push(record);
    if (!record.error) return attempts;
    if (attempt < MAX_ATTEMPTS) await sleep(2_000);
  }
  return attempts;
}

function latestSuccessful(records: CallRecord[], sampleId: string, arm: EvidenceArm): CallRecord | null {
  return records.filter(record => record.kind === 'real' && record.sampleId === sampleId
    && record.arm === arm && !record.error).at(-1) ?? null;
}

function labelDecision(reference: FrozenReferences['samples'][string], key: string): 'yes' | 'no' | null {
  const entry = reference[key] as { decision?: string | null } | undefined;
  const decision = entry?.decision;
  return decision === 'yes' || decision === 'no' ? decision : null;
}

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function main(): Promise<void> {
  assertIsolatedRoot();
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const freeze = readJson<Record<string, string>>(FREEZE_PATH);
  const actualHashes = {
    referencesSha256: sha256(REFERENCES_PATH),
    samplesSha256: sha256(SAMPLES_PATH),
  };
  if (freeze.referencesSha256 !== actualHashes.referencesSha256) {
    throw new Error(`references changed after freeze: ${actualHashes.referencesSha256}`);
  }
  if (freeze.samplesSha256 !== actualHashes.samplesSha256) {
    throw new Error(`samples changed after freeze: ${actualHashes.samplesSha256}`);
  }
  const manifest = readJson<FrozenManifest>(SAMPLES_PATH);
  const references = readJson<FrozenReferences>(REFERENCES_PATH);
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  const provider = db.prepare(`select id, name, model, baseUrl, executionScope
    from script_providers where id = ?`).get(PROVIDER_ID) as
    { id: string; name: string; model: string; baseUrl: string; executionScope: string } | undefined;
  db.close();
  if (!provider) throw new Error('provider gpt missing from snapshot');
  if (provider.model !== 'GPT-5-6-Luna-Standard') {
    throw new Error(`unexpected model snapshot: ${provider.model}`);
  }

  const calls: CallRecord[] = [];
  const arms: EvidenceArm[] = ['visual', 'visual_asr'];
  for (const sample of manifest.samples) {
    for (const arm of arms) {
      const armInput = buildArmInput(sample, arm);
      const attempts = await runWithRetry({
        kind: 'real', sample, arm, speechText: armInput.speechText,
        attempt: 1, provider,
      });
      calls.push(...attempts);
      const final = attempts.at(-1)!;
      console.log(`${final.error ? 'FAIL' : 'PASS'} ${sample.sampleId} ${arm} ${final.elapsedMs}ms`
        + ` speech=${final.speechText ? 'text' : 'none'}`
        + `${final.error ? ` error=${final.error}` : ` folders=${JSON.stringify(final.prediction?.folders ?? [])}`}`);
      await sleep(250);
    }
  }

  const syntheticSample = manifest.samples.find(sample => sample.sampleId === 'S13');
  if (!syntheticSample) throw new Error('S13 is required as the synthetic-probe observation');
  for (const probe of references.syntheticPromoProbes.cases) {
    const attempts = await runWithRetry({
      kind: 'synthetic', sample: syntheticSample, arm: 'visual_asr', speechText: probe.text,
      attempt: 1, provider,
    });
    calls.push(...attempts);
    const final = attempts.at(-1)!;
    console.log(`${final.error ? 'FAIL' : 'PASS'} synthetic ${probe.id} ${final.elapsedMs}ms`
      + `${final.error ? ` error=${final.error}` : ` folders=${JSON.stringify(final.prediction?.folders ?? [])}`}`);
    await sleep(250);
  }

  fs.writeFileSync(path.join(RUN_DIR, 'calls.jsonl'),
    `${calls.map(record => JSON.stringify(record)).join('\n')}\n`);

  const sampleResults = manifest.samples.map(sample => {
    const reference = references.samples[sample.sampleId];
    const armResults: Record<string, unknown> = {};
    const armCalls: Record<string, CallRecord | null> = {};
    for (const arm of arms) {
      const call = latestSuccessful(calls, sample.sampleId, arm);
      armCalls[arm] = call;
      const predicted = call?.prediction?.folders ?? [];
      const predictedSet = new Set<string>(predicted);
      const labels = {
        hook_opening: call ? scoreFolderLabel(labelDecision(reference, 'hook_opening'), predicted, 'hook_opening') : null,
        pain_opening: call ? scoreFolderLabel(labelDecision(reference, 'pain_opening'), predicted, 'pain_opening') : null,
        promo_ending: call ? scoreFolderLabel(labelDecision(reference, 'promo_ending'), predicted, 'promo_ending') : null,
      };
      armResults[arm] = {
        callId: call?.callId ?? null,
        failed: !call,
        status: call?.prediction?.status ?? null,
        folders: predicted,
        rejected: call?.prediction?.rejected ?? [],
        reason: (call?.result?.reason as string | undefined) ?? null,
        labels,
        humanFolderExpectation: reference.humanFolderExpectation
          ? {
            expected: reference.humanFolderExpectation,
            matched: reference.humanFolderExpectation.filter(folder => predictedSet.has(folder)),
            allMatched: reference.humanFolderExpectation.every(folder => predictedSet.has(folder)),
          }
          : null,
      };
    }
    const changes = {
      hook_opening: armCalls.visual && armCalls.visual_asr
        ? classifyLabelChange(labelDecision(reference, 'hook_opening'),
          Boolean((armCalls.visual.prediction?.folders ?? []).includes('hook_opening')),
          Boolean((armCalls.visual_asr.prediction?.folders ?? []).includes('hook_opening')))
        : 'unavailable',
      pain_opening: armCalls.visual && armCalls.visual_asr
        ? classifyLabelChange(labelDecision(reference, 'pain_opening'),
          Boolean((armCalls.visual.prediction?.folders ?? []).includes('pain_opening')),
          Boolean((armCalls.visual_asr.prediction?.folders ?? []).includes('pain_opening')))
        : 'unavailable',
      promo_ending: armCalls.visual && armCalls.visual_asr
        ? classifyLabelChange(labelDecision(reference, 'promo_ending'),
          Boolean((armCalls.visual.prediction?.folders ?? []).includes('promo_ending')),
          Boolean((armCalls.visual_asr.prediction?.folders ?? []).includes('promo_ending')))
        : 'unavailable',
    };
    return {
      sampleId: sample.sampleId,
      label: sample.label,
      referenceKind: reference.referenceKind,
      code: sample.code,
      sourceName: sample.sourceName,
      speechStatus: sample.speech.status,
      plannedLine: sample.speech.plannedLine,
      actualCleanedText: sample.speech.actualCleanedText,
      manual: sample.manual,
      arms: armResults,
      changes,
    };
  });

  const aggregates: Record<string, Record<string, unknown>> = {};
  for (const arm of arms) {
    aggregates[arm] = {};
    for (const folder of ['hook_opening', 'pain_opening', 'promo_ending']) {
      const scores = sampleResults
        .map(sample => (sample.arms as Record<string, { labels: Record<string, { kind: string } | null> }>)[arm]
          .labels[folder])
        .filter((score): score is { kind: string } => Boolean(score))
        .map(score => ({ kind: score.kind as LabelScoreKind }));
      aggregates[arm][folder] = {
        ...aggregateLabelScores(scores),
        scoredSamples: scores.length,
        failedSamples: sampleResults.length - scores.length,
      };
    }
  }

  const humanRows = sampleResults.filter(sample => sample.referenceKind === 'human_manual');
  const syntheticResults = references.syntheticPromoProbes.cases.map(probe => {
    const call = calls.filter(record => record.kind === 'synthetic'
      && record.speechText === probe.text && !record.error).at(-1) ?? null;
    const predicted = call?.prediction?.folders ?? [];
    const score = probe.expectedPromo === null
      ? { kind: 'excluded', predicted: predicted.includes('promo_ending') }
      : scoreFolderLabel(probe.expectedPromo as 'yes' | 'no', predicted, 'promo_ending');
    return {
      id: probe.id,
      text: probe.text,
      expectedPromo: probe.expectedPromo,
      note: probe.note,
      failed: !call,
      folders: predicted,
      reason: (call?.result?.reason as string | undefined) ?? null,
      promoScore: score,
    };
  });

  const realAttempts = calls.filter(record => record.kind === 'real');
  const syntheticAttempts = calls.filter(record => record.kind === 'synthetic');
  const realFinal = new Map<string, CallRecord>();
  for (const record of realAttempts) realFinal.set(`${record.sampleId}:${record.arm}`, record);
  const syntheticFinal = new Map<string, CallRecord>();
  for (const record of syntheticAttempts) syntheticFinal.set(record.speechText ?? record.callId, record);
  const failedReal = [...realFinal.values()].filter(record => Boolean(record.error));
  const failedSynthetic = [...syntheticFinal.values()].filter(record => Boolean(record.error));

  const results = {
    runAt: new Date().toISOString(),
    runLabel: RUN_LABEL,
    ticket: '09-usage-classification-evidence',
    modelComparison: {
      providerId: PROVIDER_ID,
      providerName: provider.name,
      model: provider.model,
      baseUrl: provider.baseUrl,
      executionScope: provider.executionScope,
      temperature: {
        adapterRequested: TEMPERATURE,
        actualProviderRequests: [...new Set(calls.map(record => record.request.temperature))],
        note: 'The provider adapter forces temperature=1 for GPT-5-6-Luna-Standard; captured request bodies are authoritative.',
      },
      systemPrompt: VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
      comparison: 'Same model, same prompt builder, same cached observation; only speechText differs.',
      audioInput: 'none; this run sends text only. No direct-audio arm.',
    },
    freeze: {
      ...freeze,
      verifiedReferencesSha256: actualHashes.referencesSha256,
      verifiedSamplesSha256: actualHashes.samplesSha256,
      promptSource: 'lib/media-core/adapters/video-analysis-prompt.ts buildVideoFolderClassificationPrompt',
    },
    inputAudit: readJson<Record<string, unknown>>(path.join(SCRATCH, 'audit.json')),
    completeness: {
      realCallsPlanned: manifest.samples.length * arms.length,
      realCallsSucceeded: manifest.samples.length * arms.length - failedReal.length,
      realCallsFailed: failedReal.length,
      syntheticCallsPlanned: references.syntheticPromoProbes.cases.length,
      syntheticCallsSucceeded: references.syntheticPromoProbes.cases.length - failedSynthetic.length,
      syntheticCallsFailed: failedSynthetic.length,
    },
    promoGap: references.promoGap,
    samples: sampleResults,
    aggregates,
    humanSubset: {
      rows: humanRows,
      hookPositiveS19: humanRows.find(row => row.sampleId === 'S19')?.arms ?? null,
    },
    syntheticPromoProbes: {
      status: references.syntheticPromoProbes.status,
      note: 'Synthetic text only; not real ASR, not human-labeled, excluded from real-sample recall.',
      results: syntheticResults,
    },
    calls: calls.map(record => ({
      callId: record.callId, kind: record.kind, sampleId: record.sampleId, arm: record.arm,
      attempt: record.attempt, elapsedMs: record.elapsedMs, speechText: record.speechText,
      httpStatus: record.response.httpStatus, promptMatchesCapturedMessages: record.request.promptMatchesCapturedMessages,
      folders: record.prediction?.folders ?? null, status: record.prediction?.status ?? null,
      error: record.error,
    })),
  };
  writeJson(path.join(RUN_DIR, 'results.json'), results);

  const header = ['sampleId', 'label', 'referenceKind', 'arm', 'speechStatus', 'plannedLine', 'actualCleanedText',
    'status', 'folders', 'hook_ref', 'hook_result', 'pain_ref', 'pain_result', 'promo_ref', 'promo_result',
    'manualOrigin', 'manualFolders', 'reason'];
  const rows: string[] = [header.join(',')];
  for (const sample of sampleResults) {
    const reference = references.samples[sample.sampleId];
    for (const arm of arms) {
      const armResult = (sample.arms as Record<string, {
        status: string | null; folders: string[]; labels: Record<string, { kind: string } | null>; reason: string | null;
      }>)[arm];
      rows.push([
        sample.sampleId, sample.label, sample.referenceKind, arm, sample.speechStatus,
        sample.plannedLine, sample.actualCleanedText, armResult.status, armResult.folders.join('|'),
        reference.hook_opening.decision, armResult.labels.hook_opening?.kind ?? 'call_failed',
        reference.pain_opening.decision, armResult.labels.pain_opening?.kind ?? 'call_failed',
        reference.promo_ending.decision, armResult.labels.promo_ending?.kind ?? 'call_failed',
        sample.manual?.origin ?? '', sample.manual?.folders ?? '', armResult.reason ?? '',
      ].map(csvEscape).join(','));
    }
  }
  fs.writeFileSync(path.join(RUN_DIR, 'evidence.csv'), `${rows.join('\r\n')}\r\n`);

  console.log('\nSUMMARY');
  console.log(JSON.stringify({
    completeness: results.completeness,
    aggregates,
    promoGap: results.promoGap,
    synthetic: syntheticResults.map(row => ({
      id: row.id, expected: row.expectedPromo, folders: row.folders, score: row.promoScore.kind,
    })),
  }, null, 2));
  if (failedReal.length || failedSynthetic.length) process.exitCode = 1;
}

await main();
