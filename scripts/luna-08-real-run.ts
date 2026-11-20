import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import Database from 'better-sqlite3';
import type { LunaBoundaryStages } from '../lib/media-core/luna-boundary/service.ts';
import type {
  LunaCoarseStageFact,
  LunaEndpointStageFact,
} from '../lib/media-core/luna-boundary/contracts.ts';

const US = 1_000_000;
const workspaceRoot = path.resolve('.');
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const frozenRoot = path.join(evidenceRoot, 'frozen');
const runOutputRoot = path.resolve(
  process.env.LUNA08_REAL_RUN_OUTPUT ?? path.join(evidenceRoot, 'real-run'),
);
const productionDataRoot = path.resolve(
  process.env.LUNA08_PRODUCTION_DATA_ROOT ?? 'I:/LiveMixcutData',
);
const productionDbPath = path.resolve(
  process.env.LUNA08_PRODUCTION_DB ?? path.join(productionDataRoot, 'data/workbench.db'),
);
const envLocalPath = path.resolve(
  process.env.LUNA08_ENV_LOCAL ?? path.join(productionDataRoot, '.env.local'),
);
const runId = process.env.LUNA08_RUN_ID
  ?? new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const isolatedRoot = path.resolve(
  process.env.LUNA08_ISOLATED_ROOT
    ?? path.join(workspaceRoot, '.cache', 'luna08-runs', runId),
);
const isolatedDbPath = path.join(isolatedRoot, 'data', 'workbench.db');
const productionConfigPath = path.join(productionDataRoot, 'config.yaml');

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

interface SourceFrozenSample {
  sampleId: string;
  sourcePath: string;
  sourceMode: 'linked' | 'managed';
  size: number;
  mtimeNs: number;
  sha256: string;
  videoDurationUs: number;
}

interface ReplayFrozenSample {
  sampleId: string;
  durationUs: number;
  voice: 'yes' | 'no';
  coarseRangeUs: { startUs: number; endUs: number };
  startEndpointUs: number;
  endEndpointUs: number;
  speech: {
    status: string;
    text: string;
    words: Array<{ text: string; startUs: number; endUs: number }>;
  } | null;
  expected: {
    exactRangeUs: { startUs: number; endUs: number };
    renderRangeUs: { startUs: number; endUs: number };
    fullOutputFrames: number;
    route: string;
  };
}

interface StageObservation {
  type: 'vision' | 'classify' | 'prepare' | 'coarse' | 'head' | 'tail';
  sampleId: string;
  bindingId: string;
  startedAt: string;
  durationMs: number;
  status: string | null;
  error: string | null;
  stageFact: unknown;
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

function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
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
      apiStatusCode: null,
    };
  } catch {
    return {
      responseModel: null,
      requestId: response.headers.get('x-request-id'),
      usage: null,
      apiStatusCode: null,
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
      appendJsonLine(path.join(runOutputRoot, 'network-calls.jsonl'), observation);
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
      appendJsonLine(path.join(runOutputRoot, 'network-calls.jsonl'), networkCalls.at(-1));
      throw error;
    }
  };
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

function readConfiguredUpstreamRoute(configPath: string, modelName: string): {
  configPath: string;
  modelName: string;
  apiBase: string | null;
} {
  if (!fs.existsSync(configPath)) return { configPath, modelName, apiBase: null };
  const lines = fs.readFileSync(configPath, 'utf8').split(/\r?\n/);
  let modelStart = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*-\s*model_name:\s*(.+?)\s*$/.exec(lines[index]);
    if (!match) continue;
    const configured = match[1].trim().replace(/^['"]|['"]$/g, '');
    if (configured === modelName) {
      modelStart = index;
      break;
    }
  }
  if (modelStart < 0) return { configPath, modelName, apiBase: null };
  for (let index = modelStart + 1; index < lines.length; index += 1) {
    if (/^\s*-\s*model_name:\s*/.test(lines[index])) break;
    const match = /^\s*api_base:\s*(.+?)\s*$/.exec(lines[index]);
    if (match) {
      return {
        configPath,
        modelName,
        apiBase: match[1].trim().replace(/^['"]|['"]$/g, ''),
      };
    }
  }
  return { configPath, modelName, apiBase: null };
}

function stageStatus(fact: unknown): string | null {
  return fact && typeof fact === 'object' && 'status' in fact
    ? String((fact as { status: unknown }).status) : null;
}

function toRelativeEvidencePath(filePath: string): string {
  return path.relative(runOutputRoot, filePath).replaceAll('\\', '/');
}

async function main(): Promise<void> {
  installNetworkCallCapture();
  loadEnvFile(envLocalPath);
  process.env.CREATIVE_STUDIO_DATA_ROOT = isolatedRoot;
  process.env.LIVE_MIXCUT_DATA_ROOT = isolatedRoot;
  process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
  process.env.CREATIVE_STUDIO_APPLICATION_ROOT ??= workspaceRoot;
  fs.mkdirSync(runOutputRoot, { recursive: true });
  fs.mkdirSync(path.dirname(isolatedDbPath), { recursive: true });
  const productionStackPath = path.join(productionDataRoot, 'storage', 'run', 'stack.json');
  const isolatedStackPath = path.join(isolatedRoot, 'storage', 'run', 'stack.json');
  let runtimeStackEvidence: {
    sourcePath: string;
    isolatedPath: string;
    copied: boolean;
    sourceSha256: string | null;
    isolatedSha256: string | null;
  } = {
    sourcePath: productionStackPath,
    isolatedPath: isolatedStackPath,
    copied: false,
    sourceSha256: null,
    isolatedSha256: null,
  };
  if (fs.existsSync(productionStackPath)) {
    fs.mkdirSync(path.dirname(isolatedStackPath), { recursive: true });
    if (!fs.existsSync(isolatedStackPath)) {
      fs.copyFileSync(productionStackPath, isolatedStackPath);
    }
    runtimeStackEvidence = {
      ...runtimeStackEvidence,
      copied: true,
      sourceSha256: await sha256File(productionStackPath),
      isolatedSha256: await sha256File(isolatedStackPath),
    };
  }

  const sourceManifest = readJson<{ samples: SourceFrozenSample[] }>(
    path.join(frozenRoot, 'source-media.frozen.json'),
  ).samples;
  const replayInput = readJson<{ samples: ReplayFrozenSample[] }>(
    path.join(frozenRoot, 'replay-inputs.json'),
  );
  const frozenById = new Map(sourceManifest.map(sample => [sample.sampleId, sample]));
  const replayById = new Map(replayInput.samples.map(sample => [sample.sampleId, sample]));

  const productionDbBefore = fs.statSync(productionDbPath, { bigint: true });
  const productionDbSha256Before = await sha256File(productionDbPath);
  const productionDbFilesBefore = {
    main: await fileEvidence(productionDbPath),
    wal: await fileEvidence(`${productionDbPath}-wal`),
    shm: await fileEvidence(`${productionDbPath}-shm`),
  };
  const sourceVerificationBefore = [];
  for (const sample of sourceManifest) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    const sha256 = await sha256File(sample.sourcePath);
    if (Number(stat.size) !== sample.size || Number(stat.mtimeNs) !== sample.mtimeNs
      || sha256 !== sample.sha256) {
      throw new Error(`${sample.sampleId} source differs from frozen input; refusing to analyze`);
    }
    sourceVerificationBefore.push({
      sampleId: sample.sampleId,
      size: Number(stat.size),
      mtimeNs: Number(stat.mtimeNs),
      sha256,
      sizeUnchanged: Number(stat.size) === sample.size,
      mtimeUnchanged: Number(stat.mtimeNs) === sample.mtimeNs,
      sha256Unchanged: sha256 === sample.sha256,
    });
  }
  if (fs.existsSync(isolatedDbPath)) {
    throw new Error(`isolated database already exists; choose a new LUNA08_RUN_ID: ${isolatedDbPath}`);
  }
  const sourceDbCopy = new Database(productionDbPath, { readonly: true });
  const sqlPathQuote = String.fromCharCode(39);
  sourceDbCopy.exec(`VACUUM INTO ${sqlPathQuote}${isolatedDbPath.replaceAll('\\', '/')}${sqlPathQuote}`);
  sourceDbCopy.close();
  const isolatedDbDaCopySha256 = await sha256File(isolatedDbPath);

  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const isolatedDbHandle = new Database(isolatedDbPath);
  isolatedDbHandle.pragma('foreign_keys=ON');
  const readiness = await checkBatchProductionReadiness({
    db: isolatedDbHandle,
    ...schemaUpgradeRuntimePaths(isolatedRoot),
  });
  if (readiness.available !== true) {
    throw new Error(`isolated schema readiness failed: ${readiness.code ?? 'unknown'} ${readiness.message ?? ''}`.trim());
  }
  const configuredModelProvider = isolatedDbHandle.prepare(
    `SELECT id,name,type,apiStyle,baseUrl,model,executionScope,enabled,supportsVision
       FROM script_providers WHERE id='gpt'`,
  ).get() as {
    id: string; name: string; type: string; apiStyle: string; baseUrl: string;
    model: string; executionScope: string; enabled: number; supportsVision: number;
  } | undefined;
  const configuredAsrProvider = isolatedDbHandle.prepare(
    `SELECT id,name,type,baseUrl,keyEnv,resourceId,model,enabled,isBuiltin
       FROM live_mixcut_asr_providers WHERE id='volc-flash-asr'`,
  ).get() as {
    id: string; name: string; type: string; baseUrl: string; keyEnv: string;
    resourceId: string; model: string; enabled: number; isBuiltin: number;
  } | undefined;
  isolatedDbHandle.close();

  const {
    createLiveMixcutProject,
  } = await import('../lib/live-mixcut/projects.ts');
  const {
    registerLinkedSource,
  } = await import('../lib/live-mixcut/media-catalog.ts');
  const {
    registerFormulaAssetBinding,
  } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const {
    saveFormulaMaterialDetails,
  } = await import('../lib/live-mixcut/formula/material-details.ts');
  const {
    readFormulaMaterialView,
  } = await import('../lib/live-mixcut/formula/material-view.ts');
  const {
    readFormulaMaterialNotes,
    organizeFormulaMaterialNotes,
  } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const {
    resolveVideoContentModel,
  } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    resolveLunaBoundaryStages,
  } = await import('../lib/media-core/luna-boundary/service.ts');
  const {
    loadFormulaLunaStageCache,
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
  const project = createLiveMixcutProject(db, {
    storeCode: 'B店',
    productCode: 'LUNA08',
    editorName: `Codex${runId.slice(-4)}`,
  });
  const projectId = project.id;
  const batchId = project.batchId;

  const bindings: Array<{
    sampleId: string;
    assetId: string;
    bindingId: string;
    contentFingerprint: string;
    sourcePath: string;
    sourceName: string;
  }> = [];
  for (const sample of sourceManifest) {
    const frozen = frozenById.get(sample.sampleId)!;
    const displayName = `${sample.sampleId}${path.extname(frozen.sourcePath) || '.mp4'}`;
    const assetId = await registerLinkedSource(db, projectId, {
      filePath: frozen.sourcePath,
      displayName,
      role: 'body',
    });
    const binding = registerFormulaAssetBinding(db, projectId, batchId, {
      assetId,
      sourcePath: displayName,
      assignDefaultCode: true,
    });
    bindings.push({
      sampleId: sample.sampleId,
      assetId,
      bindingId: binding.id,
      contentFingerprint: binding.contentFingerprint,
      sourcePath: frozen.sourcePath,
      sourceName: displayName,
    });
  }

  for (const binding of bindings) {
    const replaySample = replayById.get(binding.sampleId)!;
    const view = readFormulaMaterialView(db, projectId, batchId);
    const item = view.items.find(entry => entry.assetId === binding.assetId)!;
    await saveFormulaMaterialDetails(db, projectId, batchId, {
      assetId: binding.assetId,
      voiceOver: {
        expectedRevision: item.detailsRevision,
        value: replaySample.voice === 'yes',
      },
    }, { now: new Date() });
  }

  const speechService = captureFormulaSpeechService();
  const model = await resolveVideoContentModel('gpt');
  const baseStages: LunaBoundaryStages = await resolveLunaBoundaryStages('gpt', {
    loadStage: async identity => loadFormulaLunaStageCache(db, projectId, identity),
  });
  if (!speechService.configured) {
    throw new Error('Volc ASR is not configured; refusing to start the explicit analysis run');
  }
  await assertStoredScriptProviderExecutionAvailable('gpt', {
    capability: 'media',
    mediaTransportAvailable: isCosMediaConfigured(),
  });
  const configuredModelEndpoint = configuredModelProvider
    ? `${configuredModelProvider.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`
    : null;
  const configuredAsrEndpoint = configuredAsrProvider?.baseUrl
    || process.env.CREATIVE_STUDIO_VOLC_ASR_URL
    || null;
  const configuredUpstreamRoute = readConfiguredUpstreamRoute(
    productionConfigPath,
    baseStages.provider.model,
  );
  const providerIdentity = {
    providerId: baseStages.provider.id,
    providerName: baseStages.provider.name,
    model: baseStages.provider.model,
    executionScope: baseStages.provider.executionScope,
    supportsImageInput: baseStages.provider.supportsImageInput,
    capacity: baseStages.provider.capacity,
  };
  writeJson(path.join(runOutputRoot, 'preflight.json'), {
    version: 'luna08-real-run-preflight/1',
    runId,
    startedAt: new Date().toISOString(),
    productionDb: {
      path: productionDbPath,
      size: Number(productionDbBefore.size),
      mtimeNs: Number(productionDbBefore.mtimeNs),
      sha256: productionDbSha256Before,
      files: productionDbFilesBefore,
    },
    isolatedDataRoot: isolatedRoot,
    runtimeStack: runtimeStackEvidence,
    envKeysPresent: {
      cosSecretId: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_ID),
      cosSecretKey: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_KEY),
      cosDomain: Boolean(process.env.CREATIVE_STUDIO_COS_DOMAIN),
      volcAsrKey: Boolean(process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY),
    },
    destinations: {
      model: {
        provider: configuredModelProvider,
        localEndpoint: configuredModelEndpoint,
        upstream: configuredUpstreamRoute,
      },
      asr: {
        provider: configuredAsrProvider,
        endpoint: configuredAsrEndpoint,
      },
      cos: {
        configured: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_ID
          && process.env.CREATIVE_STUDIO_COS_SECRET_KEY
          && process.env.CREATIVE_STUDIO_COS_DOMAIN),
        domain: process.env.CREATIVE_STUDIO_COS_DOMAIN ?? null,
        signHost: process.env.CREATIVE_STUDIO_COS_SIGN_HOST ?? null,
        prefix: process.env.CREATIVE_STUDIO_COS_PREFIX ?? null,
      },
    },
    provider: providerIdentity,
    speechService: { configured: speechService.configured, identity: speechService.identity },
    bindings,
  });
  const bindingByContent = new Map(bindings.map(binding => [binding.contentFingerprint, binding]));
  const bindingByPath = new Map(bindings.map(binding => [
    path.resolve(binding.sourcePath).toLowerCase(),
    binding,
  ]));
  const bindingByAsset = new Map(bindings.map(binding => [binding.assetId, binding]));
  const bindingByName = new Map(bindings.map(binding => [binding.sourceName, binding]));
  const stageObservations: StageObservation[] = [];
  const observe = async <T>(
    type: StageObservation['type'],
    contentFingerprint: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const binding = bindingByContent.get(contentFingerprint);
    const started = Date.now();
    let error: string | null = null;
    try {
      const value = await operation();
      const observation: StageObservation = {
        type,
        sampleId: binding?.sampleId ?? 'unknown',
        bindingId: binding?.bindingId ?? 'unknown',
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        status: stageStatus(value),
        error: null,
        stageFact: value,
      };
      stageObservations.push(observation);
      appendJsonLine(path.join(runOutputRoot, 'stage-observations.jsonl'), observation);
      return value;
    } catch (caught) {
      error = safeError(caught);
      const observation: StageObservation = {
        type,
        sampleId: binding?.sampleId ?? 'unknown',
        bindingId: binding?.bindingId ?? 'unknown',
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        status: 'threw',
        error,
        stageFact: null,
      };
      stageObservations.push(observation);
      appendJsonLine(path.join(runOutputRoot, 'stage-observations.jsonl'), observation);
      throw caught;
    }
  };
  const observedModel = {
    ...model,
    analyze: async (input: Parameters<typeof model.analyze>[0]) => {
      const binding = bindingByAsset.get(input.assetId);
      return observe('vision', binding?.contentFingerprint ?? 'unknown',
        () => model.analyze(input));
    },
    ...(model.classify ? {
      classify: async (input: Parameters<NonNullable<typeof model.classify>>[0]) => {
        const binding = bindingByName.get(String(input.sourceName ?? ''));
        return observe('classify', binding?.contentFingerprint ?? 'unknown',
          () => model.classify!(input));
      },
    } : {}),
  };
  const stages: LunaBoundaryStages = {
    ...baseStages,
    async prepareVideo(input) {
      const binding = bindingByPath.get(path.resolve(input.filePath).toLowerCase());
      return observe('prepare', binding?.contentFingerprint ?? 'unknown',
        () => baseStages.prepareVideo(input));
    },
    async locateCoarse(input) {
      return observe<LunaCoarseStageFact>('coarse', input.contentFingerprint,
        () => baseStages.locateCoarse(input));
    },
    async reviewEndpoint(input) {
      return observe<LunaEndpointStageFact>(input.edge === 'head' ? 'head' : 'tail',
        input.contentFingerprint, () => baseStages.reviewEndpoint(input));
    },
  };

  const decodeVerification = [];
  for (const sample of sourceManifest) {
    const started = Date.now();
    let error: string | null = null;
    try {
      await runFfmpeg(['-v', 'error', '-i', sample.sourcePath, '-map', '0', '-f', 'null', '-']);
    } catch (caught) {
      error = safeError(caught);
    }
    decodeVerification.push({
      sampleId: sample.sampleId,
      fullDecodePassed: error === null,
      durationMs: Date.now() - started,
      error,
    });
  }

  const notesBefore = readFormulaMaterialNotes(db, projectId, batchId);
  const usageStartedAt = new Date().toISOString();
  const runStarted = Date.now();
  const inferenceStartedAt = new Date().toISOString();
  let runError: string | null = null;
  let notesAfter: Awaited<ReturnType<typeof readFormulaMaterialNotes>> | null = null;
  try {
    notesAfter = await organizeFormulaMaterialNotes(db, projectId, batchId, {
      expectedRevision: notesBefore.revision,
      lunaBoundary: { stages },
    }, observedModel);
  } catch (caught) {
    runError = safeError(caught);
    try {
      notesAfter = readFormulaMaterialNotes(db, projectId, batchId);
    } catch {
      notesAfter = null;
    }
  }
  const runDurationMs = Date.now() - runStarted;
  const inferenceFinishedAt = new Date().toISOString();

  const view = readFormulaMaterialView(db, projectId, batchId);
  const bindingById = new Map(bindings.map(binding => [binding.bindingId, binding]));
  const readback = view.items.map(item => {
    const binding = bindingById.get(
      item.sources.find(source => bindings.some(candidate => candidate.bindingId === source.bindingId))?.bindingId ?? '',
    );
    const sampleId = binding?.sampleId ?? null;
    const note = notesAfter?.items.find(entry => entry.bindingId === binding?.bindingId);
    return {
      sampleId,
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

  const stageCacheRows = db.prepare(`SELECT stage,contentFingerprint,identityJson,factJson,createdAt
    FROM live_mixcut_formula_luna_stage_cache WHERE projectId=? ORDER BY createdAt,rowid`)
    .all(projectId) as Array<{
      stage: string; contentFingerprint: string; identityJson: string; factJson: string; createdAt: string;
    }>;
  const decisionRows = db.prepare(`SELECT d.* FROM live_mixcut_formula_luna_binding_decisions d
    JOIN live_mixcut_formula_collections c ON c.id=d.collectionId
    WHERE c.projectId=? ORDER BY d.createdAt,d.rowid`).all(projectId) as Array<Record<string, unknown>>;
  const speechRows = db.prepare(`SELECT * FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? ORDER BY createdAt,rowid`).all(projectId) as Array<Record<string, unknown>>;
  const usageEventRows = db.prepare(`SELECT eventKey,status,ownerInstanceId,snapshotJson,usageJson,
    projectId,refType,refId,errorMessage,createdAt,updatedAt
    FROM usage_call_events WHERE createdAt>=? ORDER BY createdAt,eventKey`)
    .all(usageStartedAt) as Array<Record<string, unknown>>;
  const usageLedgerRows = db.prepare(`SELECT providerId,model,category,unit,quantity,callCount,costMicros,
    detailJson,projectId,refType,refId,createdAt FROM usage_ledger WHERE createdAt>=? ORDER BY createdAt,id`)
    .all(usageStartedAt) as Array<Record<string, unknown>>;

  const snapshot = captureFormulaGenerationMaterialSnapshot(
    db, projectId, batchId, speechService, new Date().toISOString(),
  );

  const previewRoot = path.join(runOutputRoot, 'previews');
  fs.mkdirSync(previewRoot, { recursive: true });
  const previews = [];
  for (const item of readback) {
    if (!item.sampleId || !item.usableInUs || !item.usableOutUs) continue;
    const binding = bindings.find(candidate => candidate.sampleId === item.sampleId)!;
    const exact = item.automaticFacts?.finalRangeUs ?? null;
    const artifacts = [
      {
        kind: 'exact',
        range: exact,
      },
      {
        kind: 'render',
        range: { startUs: item.usableInUs, endUs: item.usableOutUs },
      },
    ].filter(entry => entry.range);
    for (const artifact of artifacts) {
      const range = artifact.range!;
      const output = path.join(previewRoot, `${item.sampleId}-${artifact.kind}.mp4`);
      try {
        await runFfmpeg([
          '-v', 'error',
          '-i', binding.sourcePath,
          '-ss', (range.startUs / US).toFixed(6),
          '-t', ((range.endUs - range.startUs) / US).toFixed(6),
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
        } catch (caught) {
          decodeError = safeError(caught);
        }
        previews.push({
          sampleId: item.sampleId,
          kind: artifact.kind,
          range,
          file: toRelativeEvidencePath(output),
          sha256: await sha256File(output),
          size: fs.statSync(output).size,
          probedDurationUs: probed.durationUs,
          expectedDurationUs: range.endUs - range.startUs,
          fullDecodePassed: decodeError === null,
          decodeError,
        });
      } catch (caught) {
        previews.push({
          sampleId: item.sampleId,
          kind: artifact.kind,
          range,
          file: null,
          error: safeError(caught),
        });
      }
    }
  }

  const sourceVerificationAfter = [];
  for (const sample of sourceManifest) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    const sha256 = await sha256File(sample.sourcePath);
    sourceVerificationAfter.push({
      sampleId: sample.sampleId,
      size: Number(stat.size),
      mtimeNs: Number(stat.mtimeNs),
      sha256,
      sizeUnchanged: Number(stat.size) === sample.size,
      mtimeUnchanged: Number(stat.mtimeNs) === sample.mtimeNs,
      sha256Unchanged: sha256 === sample.sha256,
    });
  }
  const productionDbAfter = fs.statSync(productionDbPath, { bigint: true });
  const productionDbSha256After = await sha256File(productionDbPath);
  const productionDbFilesAfter = {
    main: await fileEvidence(productionDbPath),
    wal: await fileEvidence(`${productionDbPath}-wal`),
    shm: await fileEvidence(`${productionDbPath}-shm`),
  };

  const stageCacheBySample = new Map<string, unknown[]>();
  for (const row of stageCacheRows) {
    const binding = bindingByContent.get(row.contentFingerprint);
    if (!binding) continue;
    const list = stageCacheBySample.get(binding.sampleId) ?? [];
    list.push({
      stage: row.stage,
      createdAt: row.createdAt,
      identity: JSON.parse(row.identityJson),
      fact: JSON.parse(row.factJson),
    });
    stageCacheBySample.set(binding.sampleId, list);
  }

  const asrBySample = new Map<string, unknown[]>();
  for (const row of speechRows) {
    const binding = bindingByContent.get(String(row.contentFingerprint));
    if (!binding) continue;
    const list = asrBySample.get(binding.sampleId) ?? [];
    list.push({
      id: row.id,
      contentFingerprint: row.contentFingerprint,
      serviceIdentityJson: row.serviceIdentityJson,
      mediaDurationUs: row.mediaDurationUs,
      status: row.status,
      transcript: JSON.parse(String(row.transcriptJson)),
      transcriptSha256: sha256Text(String(row.transcriptJson)),
      createdAt: row.createdAt,
    });
    asrBySample.set(binding.sampleId, list);
  }

  const networkCounts = networkCalls.reduce<Record<string, number>>((counts, call) => {
    counts[call.kind] = (counts[call.kind] ?? 0) + 1;
    return counts;
  }, {});
  const modelLogicalInvocations = stageObservations.filter(item =>
    ['vision', 'classify', 'coarse', 'head', 'tail'].includes(item.type)).length;
  const modelHttpAttempts = networkCalls.filter(call => call.kind === 'luna_model').length;
  const asrHttpAttempts = networkCalls.filter(call => call.kind === 'volc_asr').length;
  const stageTiming = stageObservations.reduce<Record<string, {
    invocations: number; completed: number; failed: number; totalMs: number; maxMs: number;
  }>>((summary, item) => {
    const current = summary[item.type] ?? { invocations: 0, completed: 0, failed: 0, totalMs: 0, maxMs: 0 };
    current.invocations += 1;
    current.totalMs += item.durationMs;
    current.maxMs = Math.max(current.maxMs, item.durationMs);
    if (item.error || item.status === 'failed' || item.status === 'threw') current.failed += 1;
    else current.completed += 1;
    summary[item.type] = current;
    return summary;
  }, {});
  const usageTotals = usageLedgerRows.reduce<Record<string, {
    callCount: number; costMicros: number; quantity: Record<string, number>;
  }>>((summary, row) => {
    const key = `${String(row.providerId)}|${String(row.model)}|${String(row.category)}`;
    const current = summary[key] ?? { callCount: 0, costMicros: 0, quantity: {} };
    current.callCount += Number(row.callCount ?? 0);
    current.costMicros += Number(row.costMicros ?? 0);
    try {
      const rawQuantity = row.quantity;
      const quantity = typeof rawQuantity === 'number'
        ? { [String(row.unit ?? 'unit')]: rawQuantity }
        : JSON.parse(String(rawQuantity ?? '{}')) as Record<string, unknown>;
      for (const [name, value] of Object.entries(quantity)) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          current.quantity[name] = (current.quantity[name] ?? 0) + value;
        }
      }
    } catch {
      // The raw ledger row is retained; a malformed quantity does not hide the call.
    }
    summary[key] = current;
    return summary;
  }, {});
  writeJson(path.join(runOutputRoot, 'network-calls.json'), {
    version: 'luna08-network-calls/1',
    policy: 'Only HTTP method, URL origin/path without query, status, timing and sanitized metadata are recorded. Request headers, keys, signed URLs, request bodies, frames and audio are omitted.',
    counts: networkCounts,
    modelHttpAttempts,
    modelLogicalInvocations,
    excessModelHttpAttempts: Math.max(0, modelHttpAttempts - modelLogicalInvocations),
    asrHttpAttempts,
    expectedAsrTranscriptions: bindings.length,
    excessAsrHttpAttempts: Math.max(0, asrHttpAttempts - bindings.length),
    calls: networkCalls,
  });
  const versionManifest = readJson<Record<string, unknown>>(path.join(frozenRoot, 'version-manifest.json'));
  writeJson(path.join(runOutputRoot, 'run.json'), {
    version: 'luna08-real-run/1',
    runId,
    startedAt: inferenceStartedAt,
    finishedAt: inferenceFinishedAt,
    durationMs: runDurationMs,
    project: { id: projectId, name: project.name, batchId, batchName: project.name },
    isolatedDataRoot: isolatedRoot,
    isolatedDb: {
      path: isolatedDbPath,
      sha256AfterCopy: isolatedDbDaCopySha256,
      usesNewProject: true,
      usesNewBatch: true,
    },
    runtimeStack: runtimeStackEvidence,
    productionDb: {
      path: productionDbPath,
      sizeBefore: Number(productionDbBefore.size),
      mtimeNsBefore: Number(productionDbBefore.mtimeNs),
      sha256Before: productionDbSha256Before,
      sizeAfter: Number(productionDbAfter.size),
      mtimeNsAfter: Number(productionDbAfter.mtimeNs),
      sha256After: productionDbSha256After,
      filesBefore: productionDbFilesBefore,
      filesAfter: productionDbFilesAfter,
      unchanged: productionDbSha256Before === productionDbSha256After
        && productionDbBefore.size === productionDbAfter.size
        && productionDbBefore.mtimeNs === productionDbAfter.mtimeNs,
    },
    destinations: {
      model: {
        configuredProvider: configuredModelProvider
          ? {
            id: configuredModelProvider.id,
            name: configuredModelProvider.name,
            type: configuredModelProvider.type,
            apiStyle: configuredModelProvider.apiStyle,
            baseUrl: configuredModelProvider.baseUrl,
            model: configuredModelProvider.model,
            executionScope: configuredModelProvider.executionScope,
            enabled: configuredModelProvider.enabled,
            supportsVision: configuredModelProvider.supportsVision,
          }
          : null,
        localEndpoint: configuredModelEndpoint,
        upstream: configuredUpstreamRoute,
      },
      asr: {
        configuredProvider: configuredAsrProvider
          ? {
            id: configuredAsrProvider.id,
            name: configuredAsrProvider.name,
            type: configuredAsrProvider.type,
            baseUrl: configuredAsrProvider.baseUrl,
            keyEnv: configuredAsrProvider.keyEnv,
            resourceId: configuredAsrProvider.resourceId,
            model: configuredAsrProvider.model,
            enabled: configuredAsrProvider.enabled,
            isBuiltin: configuredAsrProvider.isBuiltin,
          }
          : null,
        endpoint: configuredAsrEndpoint,
      },
      cos: {
        configured: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_ID
          && process.env.CREATIVE_STUDIO_COS_SECRET_KEY
          && process.env.CREATIVE_STUDIO_COS_DOMAIN),
        domain: process.env.CREATIVE_STUDIO_COS_DOMAIN ?? null,
        signHost: process.env.CREATIVE_STUDIO_COS_SIGN_HOST ?? null,
        prefix: process.env.CREATIVE_STUDIO_COS_PREFIX ?? null,
      },
    },
    provider: providerIdentity,
    speechService: {
      configured: speechService.configured,
      identity: speechService.identity,
    },
    versions: versionManifest,
    run: {
      state: notesAfter?.run?.state ?? null,
      errors: notesAfter?.run?.errors ?? [],
      error: runError,
      total: notesAfter?.run?.total ?? null,
      succeeded: notesAfter?.run?.succeeded ?? null,
      skipped: notesAfter?.run?.skipped ?? null,
      progress: notesAfter?.run?.progress ?? null,
    },
    calls: {
      modelHttpAttempts,
      modelLogicalInvocations,
      excessModelHttpAttempts: Math.max(0, modelHttpAttempts - modelLogicalInvocations),
      lunaStageInvocations: stageObservations.filter(item =>
        item.type === 'coarse' || item.type === 'head' || item.type === 'tail').length,
      lunaStageCacheRows: stageCacheRows.length,
      asrHttpAttempts,
      asrLogicalTranscriptionInputs: bindings.length,
      excessAsrHttpAttempts: Math.max(0, asrHttpAttempts - bindings.length),
      asrSuccessCacheRows: speechRows.length,
      asrStatusCounts: speechRows.reduce<Record<string, number>>((counts, row) => {
        const status = String(row.status);
        counts[status] = (counts[status] ?? 0) + 1;
        return counts;
      }, {}),
      networkByKind: networkCounts,
      usageEventRows: usageEventRows.length,
      usageLedgerRows: usageLedgerRows.length,
      modelCostMicros: usageLedgerRows.reduce((sum, row) => sum + Number(row.costMicros ?? 0), 0),
      usageTotals,
      stageTiming,
    },
    decodeVerification,
    sourceVerificationBefore,
    sourceVerificationAfter,
    previews,
    humanRangesExposedToInference: false,
    humanRangesUsedForInput: 0,
  });
  writeJson(path.join(runOutputRoot, 'stage-observations.json'), {
    version: 'luna08-stage-observations/1',
    observations: stageObservations,
  });
  writeJson(path.join(runOutputRoot, 'stage-cache-by-sample.json'), {
    version: 'luna08-stage-cache/1',
    samples: Object.fromEntries(stageCacheBySample),
  });
  writeJson(path.join(runOutputRoot, 'asr-by-sample.json'), {
    version: 'luna08-asr-run/1',
    samples: Object.fromEntries(asrBySample),
  });
  writeJson(path.join(runOutputRoot, 'readback.json'), {
    version: 'luna08-readback/1',
    viewRevision: view.revision,
    items: readback,
  });
  writeJson(path.join(runOutputRoot, 'binding-decisions.json'), {
    version: 'luna08-binding-decisions/1',
    decisions: decisionRows.map(row => ({
      ...row,
      facts: typeof row.factsJson === 'string' ? JSON.parse(row.factsJson) : null,
    })),
  });
  writeJson(path.join(runOutputRoot, 'provider-usage.json'), {
    version: 'luna08-provider-usage/1',
    usageStartedAt,
    usageEventRows,
    usageLedgerRows,
  });
  writeJson(path.join(runOutputRoot, 'generation-snapshot.json'), snapshot);
  const rangeById = new Map(readback.map(item => [item.sampleId!, item]));
  const summary = bindings.map(binding => {
    const item = rangeById.get(binding.sampleId);
    return {
      sampleId: binding.sampleId,
      route: item?.automaticFacts?.route ?? null,
      status: item?.automaticFacts?.status ?? null,
      exactRangeUs: item?.automaticFacts?.finalRangeUs ?? null,
      renderRangeUs: item?.automaticFacts?.renderRangeUs ?? null,
      usableInUs: item?.usableInUs ?? null,
      usableOutUs: item?.usableOutUs ?? null,
      pendingReasons: item?.automaticFacts?.pendingReasons ?? [],
      warnings: item?.automaticFacts?.warnings ?? [],
      failure: item?.automaticFacts?.failure ?? null,
      voiceType: item?.voiceType ?? null,
    };
  });
  writeJson(path.join(runOutputRoot, 'summary.json'), {
    version: 'luna08-real-run-summary/1',
    run: notesAfter?.run ?? null,
    state: notesAfter?.run?.state ?? null,
    runError,
    samples: summary,
  });

  console.log(JSON.stringify({
    runId,
    runOutput: runOutputRoot,
    isolatedDataRoot: isolatedRoot,
    projectId,
    batchId,
    runState: notesAfter?.run?.state ?? null,
    runError,
    sampleCount: summary.length,
    completedBoundaries: summary.filter(item => item.status === 'complete').length,
    stageCacheRows: stageCacheRows.length,
    asrCacheRows: speechRows.length,
    modelUsageEvents: usageEventRows.length,
    sourceHashesUnchanged: sourceVerificationAfter.every(item => item.sha256Unchanged),
    productionDbUnchanged: productionDbSha256Before === productionDbSha256After
      && productionDbBefore.size === productionDbAfter.size
      && productionDbBefore.mtimeNs === productionDbAfter.mtimeNs,
  }, null, 2));

  closeDb();
  db.close();
}

await main();
