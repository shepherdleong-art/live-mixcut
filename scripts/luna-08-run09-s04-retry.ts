import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import Database from 'better-sqlite3';
import type {
  LunaBoundaryStages,
} from '../lib/media-core/luna-boundary/service.ts';
import type {
  LunaCoarseStageFact,
  LunaEndpointStageFact,
} from '../lib/media-core/luna-boundary/contracts.ts';

const US = 1_000_000;
const parentRunId = process.env.LUNA08_PARENT_RUN_ID ?? 'luna08-20261117-09';
const attemptId = process.env.LUNA08_RETRY_ID ?? 'run09-retry1';
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const parentRoot = path.join(evidenceRoot, 'real-run', `authorized-${parentRunId}`);
const attemptRoot = path.join(parentRoot, attemptId);
const productionDataRoot = path.resolve(process.env.LUNA08_PRODUCTION_DATA_ROOT ?? 'I:/LiveMixcutData');
const productionDbPath = path.resolve(
  process.env.LUNA08_PRODUCTION_DB ?? path.join(productionDataRoot, 'data/workbench.db'),
);
const envLocalPath = path.resolve(
  process.env.LUNA08_ENV_LOCAL ?? path.join(productionDataRoot, '.env.local'),
);
const frozenRoot = path.join(evidenceRoot, 'frozen');

type NetworkCallKind = 'litellm_health' | 'luna_model' | 'volc_asr' | 'cos_media' | 'other_http';

interface NetworkCallObservation {
  sequence: number;
  kind: NetworkCallKind;
  method: string;
  endpoint: string;
  startedAt: string;
  durationMs: number;
  httpStatus: number | null;
  ok: boolean | null;
  responseModel: string | null;
  requestId: string | null;
  usage: Record<string, number> | null;
  apiStatusCode: string | null;
  error: string | null;
}

interface FileEvidence {
  path: string;
  exists: boolean;
  size: number | null;
  mtimeNs: number | null;
  sha256: string | null;
}

interface StageObservation {
  type: 'prepare' | 'coarse' | 'head' | 'tail';
  sampleId: 'S04';
  bindingId: string;
  startedAt: string;
  durationMs: number;
  status: string | null;
  reused: boolean;
  error: string | null;
  stageFact: unknown;
}

interface ParentPreflight {
  runId: string;
  isolatedDataRoot: string;
  bindings: Array<{
    sampleId: string;
    assetId: string;
    bindingId: string;
    contentFingerprint: string;
    sourcePath: string;
    sourceName: string;
  }>;
}

interface ParentRun {
  runId: string;
  project: { id: string; name: string; batchId: string; batchName: string };
  isolatedDb: { path: string };
  destinations: Record<string, unknown>;
  provider: Record<string, unknown>;
  speechService: { configured: boolean; identity: Record<string, unknown> };
}

interface SourceFrozenSample {
  sampleId: string;
  sourcePath: string;
  size: number;
  mtimeNs: number;
  sha256: string;
  videoDurationUs: number;
}

const networkCalls: NetworkCallObservation[] = [];
let networkSequence = 0;

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function appendJsonLine(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(value)}\n`, 'utf8');
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(filePath), new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback();
    },
  }));
  return hash.digest('hex');
}

async function fileEvidence(filePath: string): Promise<FileEvidence> {
  if (!fs.existsSync(filePath)) {
    return { path: filePath, exists: false, size: null, mtimeNs: null, sha256: null };
  }
  const stat = fs.statSync(filePath, { bigint: true });
  return {
    path: filePath,
    exists: true,
    size: Number(stat.size),
    mtimeNs: Number(stat.mtimeNs),
    sha256: await sha256File(filePath),
  };
}

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

function safeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text
    .replace(/(api[-_ ]?key|secret[-_ ]?key|authorization|bearer|token)\s*[:=]\s*[^\s,;]+/gi, '$1=<redacted>')
    .replace(/[A-Za-z]:\\[^\s,;]+/g, '<path>');
}

function safeNetworkError(error: unknown): string {
  return safeError(error)
    .replace(/https?:\/\/[^\s,;]+/gi, '<url>')
    .replace(/(q-signature|q-ak|authorization|x-api-key)=?[^&\s,;]*/gi, '$1=<redacted>');
}

function networkKind(url: URL): NetworkCallKind {
  const host = url.hostname.toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    return url.pathname === '/health/liveliness' ? 'litellm_health'
      : url.pathname.endsWith('/chat/completions') ? 'luna_model'
        : 'other_http';
  }
  if (host === 'openspeech.bytedance.com') return 'volc_asr';
  if (host.endsWith('.myqcloud.com') || host.endsWith('.linshimuye.com')) return 'cos_media';
  return 'other_http';
}

function safeEndpoint(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname}`;
}

function safeUsage(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const usage = value as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const key of [
    'prompt_tokens', 'completion_tokens', 'total_tokens',
    'input_tokens', 'output_tokens', 'cached_tokens',
  ]) {
    const number = usage[key];
    if (typeof number === 'number' && Number.isFinite(number) && number >= 0) counts[key] = number;
  }
  return Object.keys(counts).length ? counts : null;
}

async function responseCallMetadata(response: Response, kind: NetworkCallKind): Promise<{
  responseModel: string | null;
  requestId: string | null;
  usage: Record<string, number> | null;
  apiStatusCode: string | null;
}> {
  const apiStatusCode = kind === 'volc_asr'
    ? response.headers.get('x-api-status-code') : null;
  if (kind !== 'luna_model') {
    return {
      responseModel: null,
      requestId: response.headers.get('x-request-id'),
      usage: null,
      apiStatusCode,
    };
  }
  try {
    const payload = await response.clone().json() as Record<string, unknown>;
    return {
      responseModel: typeof payload.model === 'string' ? payload.model : null,
      requestId: response.headers.get('x-request-id')
        ?? (typeof payload.id === 'string' ? payload.id : null),
      usage: safeUsage(payload.usage),
      apiStatusCode,
    };
  } catch {
    return {
      responseModel: null,
      requestId: response.headers.get('x-request-id'),
      usage: null,
      apiStatusCode,
    };
  }
}

function installNetworkCallCapture(): void {
  const baseFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL ? input.href : input.url;
    const parsed = new URL(rawUrl);
    const kind = networkKind(parsed);
    const endpoint = safeEndpoint(parsed);
    const started = Date.now();
    try {
      const response = await baseFetch(input, init);
      const metadata = await responseCallMetadata(response, kind);
      const observation: NetworkCallObservation = {
        sequence: ++networkSequence,
        kind,
        method: String(init?.method ?? (typeof input === 'object' && 'method' in input
          ? input.method : 'GET')).toUpperCase(),
        endpoint,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        httpStatus: response.status,
        ok: response.ok,
        ...metadata,
        error: null,
      };
      networkCalls.push(observation);
      appendJsonLine(path.join(attemptRoot, 'network-calls.jsonl'), observation);
      console.log(JSON.stringify({
        event: 'http',
        sequence: observation.sequence,
        kind: observation.kind,
        endpoint: observation.endpoint,
        httpStatus: observation.httpStatus,
        durationMs: observation.durationMs,
      }));
      return response;
    } catch (error) {
      networkCalls.push({
        sequence: ++networkSequence,
        kind,
        method: String(init?.method ?? 'GET').toUpperCase(),
        endpoint,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        httpStatus: null,
        ok: false,
        responseModel: null,
        requestId: null,
        usage: null,
        apiStatusCode: null,
        error: safeNetworkError(error),
      });
      appendJsonLine(path.join(attemptRoot, 'network-calls.jsonl'), networkCalls.at(-1));
      throw error;
    }
  };
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function treeEvidence(root: string, excludedRoot: string): Promise<{
  files: Array<{ path: string; size: number; mtimeNs: number; sha256: string }>;
}> {
  const files: Array<{ path: string; size: number; mtimeNs: number; sha256: string }> = [];
  const walk = async (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name))) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (path.resolve(absolute) === path.resolve(excludedRoot)) continue;
        await walk(absolute);
      } else if (entry.isFile()) {
        const stat = fs.statSync(absolute, { bigint: true });
        files.push({
          path: path.relative(root, absolute).replaceAll('\\', '/'),
          size: Number(stat.size),
          mtimeNs: Number(stat.mtimeNs),
          sha256: await sha256File(absolute),
        });
      }
    }
  };
  await walk(root);
  return { files };
}

function safeRequest(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  const images = Array.isArray(request.images) ? request.images : [];
  return {
    method: request.method ?? null,
    promptSha256: request.promptSha256 ?? null,
    imageCount: images.length,
    imageSha256: images.flatMap(image => {
      if (!image || typeof image !== 'object' || Array.isArray(image)) return [];
      const sha = (image as Record<string, unknown>).sha256;
      return typeof sha === 'string' ? [sha] : [];
    }),
    intervalsUs: request.intervalsUs ?? null,
    budget: request.budget ?? null,
    note: 'Prompt text and request body omitted; only reproducibility metadata retained.',
  };
}

function sanitizeStageFact(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { request: _request, ...rest } = value as Record<string, unknown>;
  return { ...rest, request: safeRequest(_request) };
}

function sanitizeObservation(value: StageObservation): StageObservation {
  return {
    ...value,
    stageFact: value.stageFact === null ? null : sanitizeStageFact(value.stageFact),
  };
}

async function main(): Promise<void> {
  const parentPreflight = readJson<ParentPreflight>(path.join(parentRoot, 'preflight.json'));
  const parentRun = readJson<ParentRun>(path.join(parentRoot, 'run.json'));
  if (parentPreflight.runId !== parentRunId) {
    throw new Error(`parent run mismatch: ${parentPreflight.runId}`);
  }
  const existingAttemptFiles = fs.existsSync(attemptRoot) ? fs.readdirSync(attemptRoot) : [];
  const bootstrapOnly = existingAttemptFiles.every(name =>
    name === 'authorization.md' || name === 'bootstrap-failure.md');
  if (existingAttemptFiles.length && !bootstrapOnly) {
    throw new Error(`retry evidence already exists: ${attemptRoot}`);
  }
  fs.mkdirSync(attemptRoot, { recursive: true });
  fs.writeFileSync(path.join(attemptRoot, 'authorization.md'),
    `# Luna 08 ${attemptId} authorization\n\n`
    + `Child attempt of \`${parentRunId}\`. The existing user authorization to send S01–S07 `
    + 'frames/audio to GPT-5-6-Luna-Standard, Volc ASR, and the configured COS transport '
    + 'remains in force.\n\n'
    + 'This attempt is restricted to the failed S04 work in the same isolated project, batch, '
    + 'and data root. No credentials, request bodies, signed URLs, image bytes, or audio bytes '
    + 'are persisted.\n', 'utf8');

  loadEnvFile(envLocalPath);
  process.env.CREATIVE_STUDIO_DATA_ROOT = parentPreflight.isolatedDataRoot;
  process.env.LIVE_MIXCUT_DATA_ROOT = parentPreflight.isolatedDataRoot;
  process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
  process.env.CREATIVE_STUDIO_APPLICATION_ROOT ??= productionDataRoot;
  installNetworkCallCapture();

  const isolatedDbPath = path.join(parentPreflight.isolatedDataRoot, 'data', 'workbench.db');
  const sourceManifest = readJson<{ samples: SourceFrozenSample[] }>(
    path.join(frozenRoot, 'source-media.frozen.json'),
  ).samples;
  const s04Binding = parentPreflight.bindings.find(binding => binding.sampleId === 'S04');
  if (!s04Binding) throw new Error('S04 binding missing from parent preflight');

  const parentEvidenceBefore = await treeEvidence(parentRoot, attemptRoot);
  const productionDbBefore = await fileEvidence(productionDbPath);
  const productionDbFilesBefore = {
    main: productionDbBefore,
    wal: await fileEvidence(`${productionDbPath}-wal`),
    shm: await fileEvidence(`${productionDbPath}-shm`),
  };
  const sourceBefore = [];
  for (const sample of sourceManifest) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    const currentSha256 = await sha256File(sample.sourcePath);
    if (Number(stat.size) !== sample.size || Number(stat.mtimeNs) !== sample.mtimeNs
      || currentSha256 !== sample.sha256) {
      throw new Error(`${sample.sampleId} source differs from frozen input`);
    }
    sourceBefore.push({
      sampleId: sample.sampleId,
      path: sample.sourcePath,
      size: Number(stat.size),
      mtimeNs: Number(stat.mtimeNs),
      sha256: currentSha256,
      unchanged: true,
    });
  }

  const {
    readFormulaMaterialNotes,
    organizeFormulaMaterialNotes,
  } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const {
    readFormulaMaterialView,
  } = await import('../lib/live-mixcut/formula/material-view.ts');
  const {
    resolveVideoContentModel,
  } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    resolveLunaBoundaryStages,
  } = await import('../lib/media-core/luna-boundary/service.ts');
  const {
    loadFormulaLunaStageCache,
    readFormulaLunaBindingDecision,
  } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
  const {
    captureFormulaSpeechService,
  } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const {
    captureFormulaGenerationMaterialSnapshot,
  } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const {
    runFfmpeg,
    probeVideoMedia,
  } = await import('../lib/ffmpeg.ts');
  const {
    assertStoredScriptProviderExecutionAvailable,
  } = await import('../lib/script-providers/index.ts');
  const { isCosMediaConfigured } = await import('../lib/cos-media.ts');
  const { closeDb } = await import('../lib/db.ts');

  const db = new Database(isolatedDbPath);
  db.pragma('foreign_keys=ON');
  const isolatedDbSha256Before = await sha256File(isolatedDbPath);
  const notesBefore = readFormulaMaterialNotes(db, parentRun.project.id, parentRun.project.batchId);
  const collectionRow = db.prepare(
    'SELECT id FROM live_mixcut_formula_collections WHERE projectId=? AND batchId=?',
  ).get(parentRun.project.id, parentRun.project.batchId) as { id: string } | undefined;
  if (!collectionRow) throw new Error('parent formula collection is missing');
  const collectionId = collectionRow.id;
  const s04Note = notesBefore.items.find(item => item.bindingId === s04Binding.bindingId);
  if (!s04Note) throw new Error('S04 item missing from parent isolated project');
  if (!s04Note.available || s04Note.excluded) throw new Error('S04 is not selectable');
  if (!s04Note.analysis) throw new Error('S04 video analysis cache is missing');
  if (s04Note.classification?.status !== 'assigned'
    || s04Note.classification.method !== 'folders/2') {
    throw new Error('S04 classification is not complete; refusing non-isolated work');
  }

  const speechService = captureFormulaSpeechService();
  if (!speechService.configured) throw new Error('Volc ASR is not configured');
  const speechIdentityJson = JSON.stringify(speechService.identity);
  const speechRow = db.prepare(`SELECT id,status,createdAt FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? AND contentFingerprint=? AND serviceIdentityJson=?
    ORDER BY createdAt DESC LIMIT 1`).get(
    parentRun.project.id, s04Binding.contentFingerprint, speechIdentityJson,
  ) as { id: string; status: string; createdAt: string } | undefined;
  if (!speechRow) throw new Error('S04 ASR cache is missing; refusing non-isolated work');

  const stageBefore = db.prepare(`SELECT stage,cacheKey,createdAt
    FROM live_mixcut_formula_luna_stage_cache
    WHERE projectId=? AND contentFingerprint=? ORDER BY createdAt`).all(
    parentRun.project.id, s04Binding.contentFingerprint,
  ) as Array<{ stage: string; cacheKey: string; createdAt: string }>;
  if (!stageBefore.some(row => row.stage === 'coarse')
    || !stageBefore.some(row => row.stage === 'end_review')
    || stageBefore.some(row => row.stage === 'start_review')) {
    throw new Error('S04 cache shape is not the expected coarse + tail without head');
  }
  const preStageKeys = new Set(stageBefore.map(row => `${row.stage}:${row.cacheKey}`));
  const decisionBefore = readFormulaLunaBindingDecision(
    db,
    collectionId,
    s04Binding.bindingId,
  );

  const model = await resolveVideoContentModel('gpt');
  const baseStages: LunaBoundaryStages = await resolveLunaBoundaryStages('gpt', {
    loadStage: async identity => loadFormulaLunaStageCache(db, parentRun.project.id, identity),
  });
  await assertStoredScriptProviderExecutionAvailable('gpt', {
    capability: 'media',
    mediaTransportAvailable: isCosMediaConfigured(),
  });

  const stageObservations: StageObservation[] = [];
  const observeStage = async <T>(
    type: StageObservation['type'],
    operation: () => Promise<T>,
  ): Promise<T> => {
    const started = Date.now();
    try {
      const value = await operation();
      const fact = value as { status?: unknown; cacheIdentity?: { stage?: string; key?: string } };
      const status = typeof fact?.status === 'string' ? fact.status : null;
      const cacheKey = fact?.cacheIdentity?.key;
      const reused = Boolean(cacheKey
        && preStageKeys.has(`${fact.cacheIdentity?.stage ?? ''}:${cacheKey}`));
      stageObservations.push({
        type,
        sampleId: 'S04',
        bindingId: s04Binding.bindingId,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        status,
        reused,
        error: null,
        stageFact: value,
      });
      return value;
    } catch (error) {
      stageObservations.push({
        type,
        sampleId: 'S04',
        bindingId: s04Binding.bindingId,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        status: 'threw',
        reused: false,
        error: safeError(error),
        stageFact: null,
      });
      throw error;
    }
  };

  const stages: LunaBoundaryStages = {
    ...baseStages,
    async prepareVideo(input) {
      return observeStage('prepare', () => baseStages.prepareVideo(input));
    },
    async locateCoarse(input) {
      return observeStage<LunaCoarseStageFact>('coarse', () => baseStages.locateCoarse(input));
    },
    async reviewEndpoint(input) {
      return observeStage<LunaEndpointStageFact>(
        input.edge === 'head' ? 'head' : 'tail',
        () => baseStages.reviewEndpoint(input),
      );
    },
  };

  writeJson(path.join(attemptRoot, 'preflight.json'), {
    version: 'luna08-s04-retry-preflight/1',
    attemptId,
    parentRunId,
    startedAt: new Date().toISOString(),
    project: parentRun.project,
    isolatedDataRoot: parentPreflight.isolatedDataRoot,
    isolatedDb: { path: isolatedDbPath, sha256Before: isolatedDbSha256Before },
    productionDb: productionDbBefore,
    sourceVerification: sourceBefore,
    binding: s04Binding,
    notesRevision: notesBefore.revision,
    classification: s04Note.classification,
    speech: {
      configured: speechService.configured,
      identity: speechService.identity,
      cache: speechRow,
      cacheKeySha256: hash(speechIdentityJson),
    },
    stageCacheBefore: stageBefore,
    decisionBefore: decisionBefore ? {
      id: decisionBefore.id,
      revision: decisionBefore.revision,
      decisionKey: decisionBefore.decisionKey,
      status: decisionBefore.facts.status,
    } : null,
    destinations: parentRun.destinations,
    provider: parentRun.provider,
  });

  const usageStartedAt = new Date().toISOString();
  const runStarted = Date.now();
  const startedAt = new Date(runStarted).toISOString();
  let runError: string | null = null;
  let notesAfter: Awaited<ReturnType<typeof readFormulaMaterialNotes>> | null = null;
  try {
    notesAfter = await organizeFormulaMaterialNotes(db, parentRun.project.id, parentRun.project.batchId, {
      expectedRevision: notesBefore.revision,
      bindingIds: [s04Binding.bindingId],
      lunaBoundary: { stages },
    }, model);
  } catch (error) {
    runError = safeError(error);
    notesAfter = readFormulaMaterialNotes(db, parentRun.project.id, parentRun.project.batchId);
  }
  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - runStarted;

  const view = readFormulaMaterialView(db, parentRun.project.id, parentRun.project.batchId);
  const bindingById = new Map(parentPreflight.bindings.map(binding => [binding.bindingId, binding]));
  const readback = view.items.map(item => {
    const binding = bindingById.get(
      item.sources.find(source => bindingById.has(source.bindingId))?.bindingId ?? '',
    );
    const note = notesAfter?.items.find(entry => entry.bindingId === binding?.bindingId);
    return {
      sampleId: binding?.sampleId ?? null,
      assetId: item.assetId,
      bindingId: binding?.bindingId ?? null,
      contentFingerprint: item.contentFingerprint,
      voiceType: item.voiceType,
      voiceTypeSource: item.voiceTypeSource,
      usableInUs: item.usableInUs,
      usableOutUs: item.usableOutUs,
      usableRangeOrigin: item.usableRangeOrigin,
      rangeStatus: item.rangeStatus,
      automaticBoundary: item.automaticBoundary ?? null,
      automaticFacts: note?.analysis?.boundary?.automaticFacts ?? null,
      analysis: note?.analysis ?? null,
      speechReference: item.speechReference,
      speech: item.speech,
      description: item.description,
      folders: item.folders,
      classification: item.classification,
      stale: item.stale,
    };
  }).filter(item => item.sampleId);
  const s04Readback = readback.find(item => item.sampleId === 'S04');
  if (!s04Readback) throw new Error('S04 readback missing after retry');

  const stageAfter = db.prepare(`SELECT stage,cacheKey,createdAt
    FROM live_mixcut_formula_luna_stage_cache
    WHERE projectId=? AND contentFingerprint=? ORDER BY createdAt`).all(
    parentRun.project.id, s04Binding.contentFingerprint,
  ) as Array<{ stage: string; cacheKey: string; createdAt: string }>;
  const decisionAfter = readFormulaLunaBindingDecision(
    db,
    collectionId,
    s04Binding.bindingId,
  );
  const usageEventRows = db.prepare(`SELECT eventKey,status,ownerInstanceId,snapshotJson,usageJson,
    projectId,refType,refId,errorMessage,createdAt,updatedAt
    FROM usage_call_events WHERE createdAt>=? ORDER BY createdAt,eventKey`)
    .all(usageStartedAt) as Array<Record<string, unknown>>;
  const usageLedgerRows = db.prepare(`SELECT providerId,model,category,unit,quantity,callCount,costMicros,
    detailJson,projectId,refType,refId,createdAt FROM usage_ledger WHERE createdAt>=? ORDER BY createdAt,id`)
    .all(usageStartedAt) as Array<Record<string, unknown>>;
  const snapshot = captureFormulaGenerationMaterialSnapshot(
    db, parentRun.project.id, parentRun.project.batchId, speechService, new Date().toISOString(),
  );

  const sourceS04 = sourceManifest.find(sample => sample.sampleId === 'S04')!;
  const previewRoot = path.join(attemptRoot, 'previews');
  fs.mkdirSync(previewRoot, { recursive: true });
  const previews = [];
  const finalRangeUs = s04Readback.automaticFacts?.finalRangeUs ?? null;
  const renderRangeUs = s04Readback.automaticFacts?.renderRangeUs ?? null;
  if (finalRangeUs && renderRangeUs) {
    for (const artifact of [
      { kind: 'exact' as const, range: finalRangeUs },
      { kind: 'render' as const, range: renderRangeUs },
    ]) {
      const output = path.join(previewRoot, `S04-${artifact.kind}.mp4`);
      await runFfmpeg([
        '-v', 'error',
        '-i', sourceS04.sourcePath,
        '-ss', (artifact.range.startUs / US).toFixed(6),
        '-t', ((artifact.range.endUs - artifact.range.startUs) / US).toFixed(6),
        '-vf', 'scale=min(640\\,iw):-2',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k',
        '-movflags', '+faststart',
        '-y', output,
      ]);
      const probed = await probeVideoMedia(output);
      let decodeError: string | null = null;
      try {
        await runFfmpeg(['-v', 'error', '-i', output, '-map', '0', '-f', 'null', '-']);
      } catch (error) {
        decodeError = safeError(error);
      }
      previews.push({
        sampleId: 'S04',
        kind: artifact.kind,
        range: artifact.range,
        file: path.relative(attemptRoot, output).replaceAll('\\', '/'),
        sha256: await sha256File(output),
        size: fs.statSync(output).size,
        probedDurationUs: probed.durationUs,
        expectedDurationUs: artifact.range.endUs - artifact.range.startUs,
        fullDecodePassed: decodeError === null,
        decodeError,
      });
    }
  }

  const sourceAfter = [];
  for (const sample of sourceManifest) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    const currentSha256 = await sha256File(sample.sourcePath);
    sourceAfter.push({
      sampleId: sample.sampleId,
      size: Number(stat.size),
      mtimeNs: Number(stat.mtimeNs),
      sha256: currentSha256,
      unchanged: Number(stat.size) === sample.size
        && Number(stat.mtimeNs) === sample.mtimeNs
        && currentSha256 === sample.sha256,
    });
  }
  const productionDbAfter = await fileEvidence(productionDbPath);
  const productionDbFilesAfter = {
    main: productionDbAfter,
    wal: await fileEvidence(`${productionDbPath}-wal`),
    shm: await fileEvidence(`${productionDbPath}-shm`),
  };
  closeDb();
  db.close();
  const isolatedDbSha256After = await sha256File(isolatedDbPath);

  const networkCounts = networkCalls.reduce<Record<string, number>>((counts, call) => {
    counts[call.kind] = (counts[call.kind] ?? 0) + 1;
    return counts;
  }, {});
  const modelCalls = networkCalls.filter(call => call.kind === 'luna_model');
  const asrCalls = networkCalls.filter(call => call.kind === 'volc_asr');
  const modelUsage = modelCalls.reduce<Record<string, number>>((total, call) => {
    for (const [key, value] of Object.entries(call.usage ?? {})) {
      total[key] = (total[key] ?? 0) + value;
    }
    return total;
  }, {});
  const s04Status = s04Readback.automaticFacts?.status ?? null;
  const success = s04Status === 'complete' && Boolean(finalRangeUs && renderRangeUs);
  const sanitizedObservations = stageObservations.map(sanitizeObservation);
  writeJson(path.join(attemptRoot, 'stage-observations.json'), {
    version: 'luna08-s04-retry-observations/1',
    observations: sanitizedObservations,
  });
  fs.writeFileSync(path.join(attemptRoot, 'stage-observations.jsonl'),
    `${sanitizedObservations.map(item => JSON.stringify(item)).join('\n')}\n`, 'utf8');
  writeJson(path.join(attemptRoot, 'network-calls.json'), {
    version: 'luna08-network-calls/1',
    policy: 'Only HTTP method, URL origin/path without query, status, timing and sanitized metadata are recorded. Request headers, keys, signed URLs, request bodies, frames and audio are omitted.',
    counts: networkCounts,
    modelHttpAttempts: modelCalls.length,
    modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
    modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
    asrHttpAttempts: asrCalls.length,
    calls: networkCalls,
  });
  writeJson(path.join(attemptRoot, 'provider-usage.json'), {
    version: 'luna08-provider-usage/1',
    usageStartedAt,
    modelUsage,
    modelCostMicros: usageLedgerRows.reduce((sum, row) => sum + Number(row.costMicros ?? 0), 0),
    usageEventRows,
    usageLedgerRows,
  });
  writeJson(path.join(attemptRoot, 'readback.json'), {
    version: 'luna08-s04-retry-readback/1',
    viewRevision: view.revision,
    items: readback,
  });
  writeJson(path.join(attemptRoot, 'summary.json'), {
    version: 'luna08-s04-retry-summary/1',
    run: notesAfter?.run ?? null,
    state: notesAfter?.run?.state ?? null,
    runError,
    samples: readback.map(item => ({
      sampleId: item.sampleId,
      route: item.automaticFacts?.route ?? null,
      status: item.automaticFacts?.status ?? null,
      exactRangeUs: item.automaticFacts?.finalRangeUs ?? null,
      renderRangeUs: item.automaticFacts?.renderRangeUs ?? null,
      usableInUs: item.usableInUs,
      usableOutUs: item.usableOutUs,
      pendingReasons: item.automaticFacts?.pendingReasons ?? [],
      warnings: item.automaticFacts?.warnings ?? [],
      failure: item.automaticFacts?.failure ?? null,
      voiceType: item.voiceType,
    })),
  });
  writeJson(path.join(attemptRoot, 'retry-result.json'), {
    version: 'luna08-s04-retry-result/1',
    attemptId,
    parentRunId,
    startedAt,
    finishedAt,
    durationMs,
    success,
    run: notesAfter?.run ?? null,
    runError,
    s04: {
      status: s04Status,
      exactRangeUs: finalRangeUs,
      renderRangeUs,
      pendingReasons: s04Readback.automaticFacts?.pendingReasons ?? [],
      warnings: s04Readback.automaticFacts?.warnings ?? [],
      coarseLocation: s04Readback.automaticFacts?.coarseLocation ?? null,
      startReview: s04Readback.automaticFacts?.startReview ?? null,
      endReview: s04Readback.automaticFacts?.endReview ?? null,
    },
    calls: {
      modelHttpAttempts: modelCalls.length,
      modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
      modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
      asrHttpAttempts: asrCalls.length,
      healthCalls: networkCounts.litellm_health ?? 0,
      cosRequests: networkCounts.cos_media ?? 0,
      modelWallMs: modelCalls.reduce((sum, call) => sum + call.durationMs, 0),
      modelUsage,
      modelCostMicros: usageLedgerRows.reduce((sum, row) => sum + Number(row.costMicros ?? 0), 0),
    },
    stages: sanitizedObservations.map(item => ({
      type: item.type,
      status: item.status,
      reused: item.reused,
      durationMs: item.durationMs,
      error: item.error,
    })),
    stageCacheBefore: stageBefore,
    stageCacheAfter: stageAfter,
    decisionBefore: decisionBefore ? {
      id: decisionBefore.id,
      revision: decisionBefore.revision,
      decisionKey: decisionBefore.decisionKey,
      status: decisionBefore.facts.status,
    } : null,
    decisionAfter: decisionAfter ? {
      id: decisionAfter.id,
      revision: decisionAfter.revision,
      decisionKey: decisionAfter.decisionKey,
      status: decisionAfter.facts.status,
    } : null,
    previews,
  });
  writeJson(path.join(attemptRoot, 'generation-snapshot.json'), snapshot);
  writeJson(path.join(attemptRoot, 'run.json'), {
    version: 'luna08-s04-retry-run/1',
    attemptId,
    parentRunId,
    startedAt,
    finishedAt,
    durationMs,
    project: parentRun.project,
    isolatedDataRoot: parentPreflight.isolatedDataRoot,
    isolatedDb: {
      path: isolatedDbPath,
      sha256Before: isolatedDbSha256Before,
      sha256After: isolatedDbSha256After,
    },
    productionDb: {
      path: productionDbPath,
      before: productionDbBefore,
      after: productionDbAfter,
      filesBefore: productionDbFilesBefore,
      filesAfter: productionDbFilesAfter,
      unchanged: productionDbBefore.sha256 === productionDbAfter.sha256
        && productionDbBefore.size === productionDbAfter.size
        && productionDbBefore.mtimeNs === productionDbAfter.mtimeNs,
    },
    sourceVerificationBefore: sourceBefore,
    sourceVerificationAfter: sourceAfter,
    destinations: parentRun.destinations,
    provider: parentRun.provider,
    speechService: parentRun.speechService,
    run: notesAfter?.run ?? null,
    runError,
    calls: {
      modelHttpAttempts: modelCalls.length,
      modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
      modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
      asrHttpAttempts: asrCalls.length,
      healthCalls: networkCounts.litellm_health ?? 0,
      cosRequests: networkCounts.cos_media ?? 0,
      modelWallMs: modelCalls.reduce((sum, call) => sum + call.durationMs, 0),
      modelUsage,
      usageEventRows: usageEventRows.length,
      usageLedgerRows: usageLedgerRows.length,
      modelCostMicros: usageLedgerRows.reduce((sum, row) => sum + Number(row.costMicros ?? 0), 0),
    },
    stageCacheAfter: stageAfter,
    decisionAfter: decisionAfter ? {
      id: decisionAfter.id,
      revision: decisionAfter.revision,
      decisionKey: decisionAfter.decisionKey,
      status: decisionAfter.facts.status,
    } : null,
    previews,
  });

  const forbidden = [
    '"systemPrompt"', '"userPrompt"', 'q-signature=',
    'Authorization: Bearer', 'CREATIVE_STUDIO_COS_SECRET_ID=',
    'CREATIVE_STUDIO_COS_SECRET_KEY=', 'CREATIVE_STUDIO_VOLC_ASR_API_KEY=',
  ].filter(token => [
    'stage-observations.json', 'stage-observations.jsonl', 'network-calls.json', 'readback.json',
  ].some(file => fs.readFileSync(path.join(attemptRoot, file), 'utf8').includes(token)));
  writeJson(path.join(attemptRoot, 'sanitization.json'), {
    version: 'luna08-evidence-sanitization/1',
    attemptId,
    policy: 'Request prompt/body fields replaced by reproducibility metadata; no credentials, signed URLs, image bytes, or audio bytes retained.',
    sanitizedFiles: ['stage-observations.json', 'stage-observations.jsonl'],
    forbiddenTokensFound: forbidden,
    passed: forbidden.length === 0,
  });
  if (forbidden.length) throw new Error(`unsafe retry evidence tokens: ${forbidden.join(', ')}`);

  const parentEvidenceAfter = await treeEvidence(parentRoot, attemptRoot);
  const beforeByPath = new Map(parentEvidenceBefore.files.map(file => [file.path, file]));
  const changed = parentEvidenceAfter.files.filter(file => {
    const before = beforeByPath.get(file.path);
    return !before || before.sha256 !== file.sha256
      || before.size !== file.size || before.mtimeNs !== file.mtimeNs;
  });
  writeJson(path.join(attemptRoot, 'parent-evidence-before.json'), {
    version: 'luna08-parent-evidence/1',
    parentRunId,
    capturedAt: startedAt,
    files: parentEvidenceBefore.files,
  });
  writeJson(path.join(attemptRoot, 'parent-evidence-after.json'), {
    version: 'luna08-parent-evidence/1',
    parentRunId,
    capturedAt: new Date().toISOString(),
    files: parentEvidenceAfter.files,
  });
  writeJson(path.join(attemptRoot, 'parent-evidence-preservation.json'), {
    version: 'luna08-parent-evidence-preservation/1',
    parentRunId,
    fileCountBefore: parentEvidenceBefore.files.length,
    fileCountAfter: parentEvidenceAfter.files.length,
    changedFiles: changed.map(file => file.path),
    unchanged: parentEvidenceBefore.files.length === parentEvidenceAfter.files.length
      && changed.length === 0,
  });

  console.log(JSON.stringify({
    attemptId,
    parentRunId,
    success,
    s04Status,
    exactRangeUs: finalRangeUs,
    renderRangeUs,
    modelHttpAttempts: modelCalls.length,
    modelHttp200: modelCalls.filter(call => call.httpStatus === 200).length,
    modelHttp502: modelCalls.filter(call => call.httpStatus === 502).length,
    asrHttpAttempts: asrCalls.length,
    stageCacheBefore: stageBefore.map(row => row.stage),
    stageCacheAfter: stageAfter.map(row => row.stage),
    stageObservations: sanitizedObservations.map(item => ({
      type: item.type, status: item.status, reused: item.reused,
    })),
    previews: previews.length,
    productionDbUnchanged: productionDbBefore.sha256 === productionDbAfter.sha256,
    parentEvidenceUnchanged: changed.length === 0,
  }, null, 2));
  if (!success) process.exitCode = 2;
}

await main();
