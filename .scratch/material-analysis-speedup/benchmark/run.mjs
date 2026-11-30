import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import childProcess, { execFileSync } from 'node:child_process';
import { loadEnvFile } from 'node:process';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire, register, syncBuiltinESMExports } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const benchmark = path.dirname(fileURLToPath(import.meta.url));
const [checkoutArg, action, runName] = process.argv.slice(2);
if (!checkoutArg || !['prepare', 'check', 'run', 'offline'].includes(action) || (action !== 'prepare' && !/^[a-z0-9-]+$/.test(runName ?? ''))) {
  throw new Error('Usage: node run.mjs <checkout> prepare | node run.mjs <checkout> {check|run|offline} <run-name>');
}
const checkout = path.resolve(checkoutArg);
const local = path.join(benchmark, 'private');
const production = path.resolve(process.env.MATERIAL_BENCH_PRODUCTION_ROOT ?? 'I:/LiveMixcutData');
const sqlitePath = root => path.join(root, 'data', 'workbench.db');
const stackPath = root => path.join(root, 'storage', 'run', 'stack.json');
const seed = path.join(local, 'seed.db');
const inputsPath = path.join(benchmark, 'inputs.json');
const dataRoot = path.join(local, action === 'prepare' ? `prepare-${process.pid}` : runName);
const output = path.join(benchmark, action === 'prepare' ? 'setup' : runName);
if (!dataRoot.startsWith(local + path.sep) || fs.existsSync(dataRoot)) throw new Error('Choose a new isolated run name');
if (action === 'prepare' && fs.existsSync(seed)) throw new Error('The immutable cold seed already exists');
if (path.relative(production, dataRoot).split(path.sep)[0] !== '..') throw new Error('Benchmark root must be outside production');

loadEnvFile(path.join(production, '.env.local'));
process.env.CREATIVE_STUDIO_DATA_ROOT = dataRoot;
process.env.LIVE_MIXCUT_DATA_ROOT = dataRoot;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_APPLICATION_ROOT = checkout;

const app = relative => import(pathToFileURL(path.join(checkout, relative)).href);
const require = createRequire(path.join(checkout, 'package.json'));
const Database = require('better-sqlite3');
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hashFile = async (file) => {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
const clock = () => performance.now();
const stageContext = new AsyncLocalStorage();
const pending = new Map();
let events;
let start;
let active = false;
let dbReadCount = 0;
let dbReadMs = 0;
let dbReadIncludePollingMs = 0;
const finishedJobs = new Map();
const round = n => Math.round(n * 1000) / 1000;
function record(kind, begin, detail, end = clock()) {
  if (!active) return;
  events.push({ kind, detail, startMs: round(begin - start), durationMs: round(end - begin) });
}
const key = work => `${work.kind}:${(work.item ?? work.items[0]).bindingId}`;
globalThis.__materialAnalysisBenchmark = {
  async measure(kind, operation, detail = null) {
    const begin = clock();
    try { return await operation(); } finally { record(kind, begin, detail); }
  },
  mark(kind, detail) { record(kind, clock(), detail); },
  enqueue(work) {
    for (const item of work) {
      const now = clock();
      const id = key(item);
      pending.set(id, now);
      if (item.kind !== 'boundary') continue;
      const ready = ['video', 'speech'].map(kind => finishedJobs.get(key({ kind, item: item.item }))).filter(value => value !== undefined);
      if (ready.length) record('boundary_dependency_wait', Math.max(...ready), id, now);
    }
  },
  dequeue(work) {
    const id = key(work);
    const begin = pending.get(id);
    if (begin !== undefined) {
      record('job_queue', begin, id);
      pending.delete(id);
    }
  },
  finish(work) { finishedJobs.set(key(work), clock()); },
  observeGate(gate, label) {
    const acquire = gate.acquire.bind(gate);
    gate.acquire = signal => this.measure('gate_queue', () => acquire(signal), label);
  },
};

const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, ...rest) {
  const child = spawn.call(this, command, args, ...rest);
  if (active && /ffmpe?g|ffprobe/i.test(path.basename(command))) {
    const begin = clock();
    const detail = /ffprobe/i.test(path.basename(command)) ? 'probe'
      : args?.includes('-vn') ? 'audio_extract' : 'video_decode_or_extract';
    child.once('close', () => record('media_process', begin, detail));
  }
  return child;
};
syncBuiltinESMExports();

const fetchOriginal = globalThis.fetch;
let speechOrigin;
let cosOrigin;
const offline = !['run', 'check'].includes(action);
const visionOrigin = 'http://127.0.0.1:4001';
const allowedCos = 'https://chanzhong-1314313902.linshimuye.com';
const asrEndpoint = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
const coarseSpanPattern = /判断范围为原片 ([\d.]+)s 至 ([\d.]+)s/;

function coarseWindowObservation(body) {
  try {
    const content = JSON.parse(body).messages.at(-1).content;
    const prompt = typeof content === 'string' ? content : content[0]?.text;
    const window = coarseSpanPattern.exec(prompt ?? '');
    if (!window) return {};
    return { coarseWindowUs: {
      startUs: Math.round(Number(window[1]) * 1_000_000),
      endUs: Math.round(Number(window[2]) * 1_000_000),
    } };
  } catch {
    return {};
  }
}

function fixtureResponse(kind, method, init) {
  if (kind === 'provider_health') return new Response('alive');
  if (kind === 'cos') return new Response(null, { status: method === 'PUT' ? 200 : 404 });
  if (kind === 'asr') {
    return new Response(JSON.stringify({
      result: { text: '这是一段固定口播', utterances: [{ words: [{ text: '这是一段固定口播', start_time: 620, end_time: 1920 }] }] },
    }), { headers: { 'X-Api-Status-Code': '20000000' } });
  }
  if (kind !== 'vision') throw new Error('Offline benchmark refused an unrecognized network request');
  const { model, messages } = JSON.parse(init.body);
  const content = messages.at(-1).content;
  const prompt = typeof content === 'string' ? content : content[0].text;
  const evidence = Array.isArray(content)
    ? content.filter(part => part.type === 'text').flatMap(part => [...part.text.matchAll(/(F\d+) \| 判断用素材相对时间 ([\d.]+)s/g)])
    : [];
  const begin = evidence[0];
  const end = evidence.at(-1);
  const duration = Number(/真实视频流时长 ([\d.]+) 秒/.exec(prompt)?.[1]);
  const span = coarseSpanPattern.exec(prompt);
  let raw;
  if (prompt.includes('请独立复核')) {
    raw = { summary: '离线端点夹具', observations: [], boundary: { decision: 'uncertain' } };
  } else if (prompt.includes('全片粗定位') && begin && end) {
    const startSec = span ? Number(span[1]) : 0;
    const endSec = span ? Number(span[2]) : duration;
    const firstFrame = begin[1];
    const lastFrame = end[1];
    raw = {
      summary: '离线粗定位夹具',
      cameraSegments: [{ startSec, endSec, state: 'formal', motion: '固定回放', evidenceFrames: [firstFrame, lastFrame] }],
      range: { inSec: startSec, outSec: endSec, status: 'confident', confidence: 1 },
      inBoundary: { uncertaintySec: [startSec, startSec], reason: '固定回放', evidenceFrames: [firstFrame] },
      outBoundary: { uncertaintySec: [endSec, endSec], reason: '固定回放', evidenceFrames: [lastFrame] },
      limitations: [],
    };
  } else {
    raw = { summary: '离线画面分析夹具', folders: [], speech: { status: 'unknown' } };
  }
  return Response.json({ model, choices: [{ message: { content: JSON.stringify(raw) } }] });
}

globalThis.fetch = async function (input, init) {
  const url = new URL(typeof input === 'object' && 'url' in input ? input.url : input);
  const method = init?.method ?? input?.method ?? 'GET';
  const kind = /\/chat\/completions$|\/responses$|\/messages$/.test(url.pathname) ? 'vision'
    : url.origin === speechOrigin || /openspeech\./.test(url.hostname) ? 'asr'
    : url.origin === cosOrigin || /\.myqcloud\.com$/.test(url.hostname) ? 'cos'
    : /\/health\//.test(url.pathname) ? 'provider_health' : 'other_http';
  const begin = clock();
  const coarseWindow = kind === 'vision' ? coarseWindowObservation(init?.body) : {};
  let observation;
  try {
    const health = kind === 'provider_health' && method === 'GET' && url.href === `${visionOrigin}/health/liveliness`;
    const permitted = (kind === 'vision' && method === 'POST' && url.href === `${visionOrigin}/v1/chat/completions`)
      || (kind === 'asr' && method === 'POST' && url.href === asrEndpoint)
      || (kind === 'cos' && ['GET', 'PUT'].includes(method) && url.origin === allowedCos);
    if (!offline && !health && !(active && action === 'run' && permitted)) {
      throw new Error('Benchmark refused a destination outside its configured scope');
    }
    const response = offline ? fixtureResponse(kind, method, init)
      : await fetchOriginal(input, { ...init, redirect: 'error' });
    observation = { method, httpStatus: response.status, ...coarseWindow,
      ...(kind === 'asr' ? { serviceStatus: response.headers.get('x-api-status-code') } : {}) };
    if (kind === 'vision' || kind === 'asr') {
      for (const name of ['json', 'text', 'arrayBuffer']) {
        const read = response[name].bind(response);
        response[name] = async (...args) => {
          try { return await read(...args); } finally {
            if (observation) record(kind, begin, observation);
            observation = null;
          }
        };
      }
      setImmediate(() => {
        if (observation && !response.bodyUsed) {
          record(kind, begin, observation);
          observation = null;
        }
      });
    } else {
      record(kind, begin, observation);
    }
    return response;
  } catch (error) {
    record(kind, begin, { method, ...coarseWindow, errorType: error?.name ?? 'Error' });
    throw error;
  }
};

register(pathToFileURL(path.join(checkout, 'scripts/typescript-extension-loader.mjs')));
register('./observe.mjs', import.meta.url);

function copyProvider(input, output, table, id) {
  const row = input.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  if (!row) throw new Error(`Missing provider ${id}`);
  const names = Object.keys(row);
  output.prepare(`INSERT OR REPLACE INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...Object.values(row));
}

async function prepare(db, closeDb) {
  const { createLiveMixcutProject } = await app('lib/live-mixcut/projects.ts');
  const { registerLinkedSource } = await app('lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await app('lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialDetails } = await app('lib/live-mixcut/formula/material-details.ts');
  const { readFormulaMaterialView } = await app('lib/live-mixcut/formula/material-view.ts');
  const { readFormulaMaterialNotes } = await app('lib/live-mixcut/formula/material-notes.ts');
  const original = new Database(sqlitePath(production), { readonly: true, fileMustExist: true });
  const providerId = 'gpt';
  try {
    copyProvider(original, db, 'script_providers', providerId);
    copyProvider(original, db, 'live_mixcut_asr_providers', 'volc-flash-asr');
    const frozenDir = path.join(checkout, 'docs/verification/luna-08-real-material-validation/frozen');
    const frozen = readJson(path.join(frozenDir, 'source-media.frozen.json')).samples;
    const replay = readJson(path.join(frozenDir, 'replay-inputs.json')).samples;
    const project = createLiveMixcutProject(db, { storeCode: 'B店', productCode: 'ANALYSISBENCH', editorName: 'Bench' });
    const { id: projectId, batchId } = project;
    const long = original.prepare('SELECT mediaJson, locationJson FROM live_mixcut_assets WHERE id = ?')
      .get('281edb01-9811-4421-8eb9-58dd23b638e2');
    const samples = [...frozen, {
      sampleId: 'S08', sourcePath: JSON.parse(long.locationJson).absolutePath,
      videoDurationUs: Math.round(JSON.parse(long.mediaJson).durationSec * 1e6),
    }];
    const bindings = [];
    for (const sample of samples) {
      const stat = fs.statSync(sample.sourcePath, { bigint: true });
      const sha256 = await hashFile(sample.sourcePath);
      if (sample.sha256 && (sample.sha256 !== sha256 || sample.size !== Number(stat.size))) {
        throw new Error(`${sample.sampleId} differs from the frozen source`);
      }
      const sourceName = `${sample.sampleId}${path.extname(sample.sourcePath)}`;
      const assetId = await registerLinkedSource(db, projectId, { filePath: sample.sourcePath, displayName: sourceName, role: 'body' });
      const binding = registerFormulaAssetBinding(db, projectId, batchId, { assetId, sourcePath: sourceName, assignDefaultCode: true });
      const voice = replay.find(item => item.sampleId === sample.sampleId)?.voice ?? null;
      if (voice) {
        const item = readFormulaMaterialView(db, projectId, batchId).items.find(entry => entry.assetId === assetId);
        await saveFormulaMaterialDetails(db, projectId, batchId, {
          assetId, voiceOver: { expectedRevision: item.detailsRevision, value: voice === 'yes' },
        }, { now: new Date() });
      }
      bindings.push({
        sampleId: sample.sampleId, sourcePath: sample.sourcePath, sha256,
        size: Number(stat.size), mtimeNs: String(stat.mtimeNs), durationUs: sample.videoDurationUs,
        meanBitrateMbps: round(Number(stat.size) * 8 / sample.videoDurationUs),
        voice, assetId, bindingId: binding.id,
      });
    }
    const before = readFormulaMaterialNotes(db, projectId, batchId);
    if (before.items.length !== bindings.length || before.items.some(item => item.analysis || !item.needsModel)) {
      throw new Error('Seed must require new vision work for every sample');
    }
    const visible = readFormulaMaterialView(db, projectId, batchId);
    if (visible.items.some(item => item.usableRangeOrigin)) throw new Error('Seed already exposes a usable range');
    db.prepare('VACUUM INTO ?').run(seed.replaceAll('\\', '/'));
    closeDb();
    writeJson(inputsPath, {
      projectId, batchId, providerId, bindings, seedSha256: await hashFile(seed),
    });
    console.log(JSON.stringify({ prepared: bindings.length, longestSeconds: Math.max(...bindings.map(item => item.durationUs)) / 1e6 }));
  } finally {
    original.close();
  }
}

const fn = path.join(output, 'events.json');
async function run(db, closeDb) {
  const { projectId, batchId, providerId, bindings } = readJson(inputsPath);
  const { NextRequest } = await import('next/server');
  const { readFormulaMaterialNotes } = await app('lib/live-mixcut/formula/material-notes.ts');
  const { captureFormulaSpeechService } = await app('lib/live-mixcut/formula/speech-provider.ts');
  const { readAsrProviderRow, resolveAsrConfig } = await app('lib/live-mixcut/asr-provider.ts');
  const { assertStoredScriptProviderExecutionAvailable } = await app('lib/script-providers/index.ts');
  const { resolveVideoContentModel } = await app('lib/media-core/adapters/video-analysis.ts');
  const { resolveLunaBoundaryStages } = await app('lib/media-core/luna-boundary/service.ts');
  const { isCosMediaConfigured } = await app('lib/cos-media.ts');
  const notesRoute = await app('app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts');
  const viewRoute = await app('app/api/live-mixcut/batches/[id]/formula/material-view/route.ts');
  const request = (segment, init) => new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batchId}/formula/${segment}?projectId=${projectId}`, init);
  const route = { params: Promise.resolve({ id: batchId }) };
  const speech = captureFormulaSpeechService();
  const asr = resolveAsrConfig(readAsrProviderRow(db));
  if (!speech.configured) throw new Error('Expected the configured production ASR');
  speechOrigin = new URL(asr.baseUrl).origin;
  const cosDomain = process.env.CREATIVE_STUDIO_COS_DOMAIN;
  if (cosDomain) cosOrigin = new URL(cosDomain.includes('://') ? cosDomain : `https://${cosDomain}`).origin;
  const provider = db.prepare('SELECT id, model, executionScope, baseUrl FROM script_providers WHERE id = ?').get(providerId);
  const modelRoutes = fs.readFileSync(path.join(production, 'config.yaml'), 'utf8').split(/^\s*-\s*model_name:\s*/m);
  const routeConfig = modelRoutes.find(entry => entry.trim().split(/\r?\n/)[0].trim().replace(/^['"]|['"]$/g, '') === provider.model);
  const upstream = /^\s*api_base:\s*([^\s#]+)/m.exec(routeConfig ?? '')?.[1].replace(/^['"]|['"]$/g, '');
  if (!offline && (provider.model !== 'GPT-5-6-Luna-Standard' || provider.executionScope !== 'company'
      || provider.baseUrl !== visionOrigin || upstream !== 'https://llm-gateway-idc.linshimuye.com/v1'
      || asr.baseUrl !== asrEndpoint || cosOrigin !== allowedCos
      || process.env.CREATIVE_STUDIO_COS_SIGN_HOST !== 'chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com')) {
    throw new Error('Live benchmark refused changed provider configuration');
  }
  const mediaTransportAvailable = isCosMediaConfigured();
  const model = await resolveVideoContentModel(providerId);
  const stages = await resolveLunaBoundaryStages(providerId);
  await assertStoredScriptProviderExecutionAvailable(providerId, { capability: 'media', mediaTransportAvailable });
  const statement = Object.getPrototypeOf(db.prepare('SELECT 1'));
  for (const method of ['get', 'all']) {
    const execute = statement[method];
    statement[method] = function (...args) {
      if (!active || !this.reader || !/^\s*(SELECT|WITH|PRAGMA)\b/i.test(this.source)) return execute.apply(this, args);
      const begin = clock();
      try { return execute.apply(this, args); } finally {
        if (stageContext.getStore() === 'poll') {
          dbReadIncludePollingMs += clock() - begin;
        } else {
          dbReadCount += 1;
          dbReadMs += clock() - begin;
        }
      }
    };
  }
  const prepareStatement = db.prepare;
  db.prepare = function (sql) {
    if (!active || !/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) return prepareStatement.call(this, sql);
    const begin = clock();
    try { return prepareStatement.call(this, sql); } finally {
      if (stageContext.getStore() === 'poll') dbReadIncludePollingMs += clock() - begin;
      else dbReadMs += clock() - begin;
    }
  };
  const before = readFormulaMaterialNotes(db, projectId, batchId);
  const ids = bindings.map(item => item.bindingId);
  if (before.items.some(item => item.analysis || !item.needsModel) || before.items.length !== ids.length) {
    throw new Error('The restored batch must need fresh work for all inputs');
  }
  const gitStatus = git('status', '--porcelain', '--untracked-files=no');
  if (gitStatus) throw new Error('Benchmark checkout has tracked changes');
  const startedAt = new Date().toISOString();
  writeJson(path.join(output, 'preflight.json'), {
    startedAt, commit: git('rev-parse', 'HEAD'),
    machine: { os: os.release(), cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, ramBytes: os.totalmem(), node: process.version },
    provider, resolvedModel: model.model, visualCapacity: stages.provider.capacity, upstream,
    cosOrigin, cosSignHost: process.env.CREATIVE_STUDIO_COS_SIGN_HOST, mediaTransportAvailable,
    speech, asrEndpoint: asr.baseUrl, speechKeySource: asr.keySource, seedSha256: readJson(inputsPath).seedSha256,
    mode: action === 'check' ? 'localhost_preflight_only' : offline ? 'offline_mocked_transport' : 'live',
    materialCount: ids.length,
  });
  if (action === 'check') {
    console.log(JSON.stringify({ preflight: 'ready', model: model.model, mediaTransportAvailable, speechConfigured: speech.configured }));
    closeDb();
    return;
  }
  events = [];
  const visible = new Map();
  const terminalBoundaries = new Map();
  const byAsset = new Map(bindings.map(item => [item.assetId, item.sampleId]));
  async function observeView() {
    const begin = clock();
    const response = await stageContext.run('poll', () => viewRoute.GET(request('material-view'), route));
    if (!response.ok) throw new Error(`Material view HTTP ${response.status}`);
    const result = await response.json();
    const atMs = round(clock() - start);
    let revealed = false;
    for (const item of result.items) {
      const sampleId = byAsset.get(item.assetId);
      if (!sampleId || item.usableInUs == null || item.usableOutUs <= item.usableInUs || item.usableRangeOrigin === 'manual') continue;
      const current = { sampleId, atMs, origin: item.usableRangeOrigin, inUs: item.usableInUs, outUs: item.usableOutUs };
      if (!visible.has(sampleId)) { visible.set(sampleId, current); revealed = true; }
      if (item.automaticBoundary?.automaticFacts?.status === 'complete' && !terminalBoundaries.has(sampleId)) {
        terminalBoundaries.set(sampleId, current);
        revealed = true;
      }
    }
    record('poll', begin, { revealed });
    return result.items;
  }
  const post = request('material-notes', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: before.revision, bindingIds: ids, visionProviderId: providerId }),
  });
  let completed = false;
  let lastPollError = null;
  start = clock();
  active = true;
  console.log(offline ? 'Running material-notes POST with offline provider fixtures' : 'Running real material-notes POST');
  const completion = notesRoute.POST(post, route)
    .then(response => ({ response, finishMs: round(clock() - start) }))
    .finally(() => { completed = true; });
  const polls = (async () => {
    while (!completed) {
      await delay(150);
      if (completed) break;
      try { await observeView(); } catch (error) { lastPollError = error.message; }
    }
  })();
  const { response, finishMs } = await completion;
  const finishedAt = new Date().toISOString();
  await polls;
  active = false;
  const finalView = await observeView();
  const snapshot = await response.json();
  const results = bindings.map(binding => {
    const note = snapshot.items?.find(item => item.bindingId === binding.bindingId);
    const item = finalView.find(item => item.assetId === binding.assetId);
    const facts = note?.automaticBoundary?.automaticFacts ?? item?.automaticBoundary?.automaticFacts;
    const errors = snapshot.run?.errors?.filter(error => error.bindingId === binding.bindingId)
      .map(error => ({ stage: error.stage, phase: error.phase ?? null })) ?? [];
    return {
      sampleId: binding.sampleId, status: facts?.status ?? null, route: facts?.route ?? null,
      pendingReasons: facts?.pendingReasons ?? [], range: facts?.renderRangeUs ?? null,
      visibleOrigin: item?.usableRangeOrigin ?? null, errors,
    };
  });
  writeJson(fn, events);
  const groups = new Map();
  for (const event of events) {
    const groupKey = event.kind === 'cos' ? `cos_${event.detail.method.toLowerCase()}` : event.kind;
    const group = groups.get(groupKey) ?? [];
    group.push(event);
    groups.set(groupKey, group);
  }
  const totals = Object.fromEntries([...groups].map(([kind, group]) => {
    const points = group.filter(event => event.durationMs > 0).flatMap(event => [
      [event.startMs, 1], [event.startMs + event.durationMs, -1],
    ]).sort(([left, leftDelta], [right, rightDelta]) => left - right || leftDelta - rightDelta);
    let current = 0;
    let peak = 0;
    let elapsed = 0;
    let prior = 0;
    for (const [at, delta] of points) {
      if (current > 0) elapsed += at - prior;
      current += delta;
      peak = Math.max(peak, current);
      prior = at;
    }
    return [kind, { count: group.length, summedMs: round(group.reduce((sum, event) => sum + event.durationMs, 0)),
      unionMs: round(elapsed), peakConcurrent: peak }];
  }));
  const usable = results.filter(result => result.status === 'complete').length;
  const failed = results.filter(result => result.status === 'failed' || (!result.status && result.errors.length)).length;
  const summary = {
    startedAt, finishedAt, postHttpStatus: response.status, mode: offline ? 'offline_mocked_transport' : 'live',
    firstVisible: [...visible.values()][0] ?? null,
    firstAutomatic: [...terminalBoundaries.values()][0] ?? null,
    visibilityBySample: [...visible.values()],
    automaticVisibilityBySample: [...terminalBoundaries.values()],
    batchCompletedMs: finishMs, state: snapshot.run?.state ?? null,
    outcomes: { usable, pending: results.length - usable - failed, failed },
    results, lastPollError,
    requests: {
      visionAttempts: events.filter(event => event.kind === 'vision').length,
      asrAttempts: events.filter(event => event.kind === 'asr').length,
      retries: events.filter(event => event.kind === 'retry').reduce((counts, event) => {
        counts[event.detail] = (counts[event.detail] ?? 0) + 1;
        return counts;
      }, {}),
    },
    sqliteReads: { count: dbReadCount, summedMs: round(dbReadMs), pollingMs: round(dbReadIncludePollingMs) },
    totals,
  };
  writeJson(path.join(output, 'summary.json'), summary);
  console.log(JSON.stringify({ state: summary.state, firstVisible: summary.firstVisible,
    firstAutomatic: summary.firstAutomatic, batchCompletedMs: finishMs, outcomes: summary.outcomes }));
  closeDb();
  if (!response.ok) process.exitCode = 1;
}

fs.mkdirSync(path.dirname(sqlitePath(dataRoot)), { recursive: true });
fs.mkdirSync(path.dirname(stackPath(dataRoot)), { recursive: true });
fs.mkdirSync(output, { recursive: true });
fs.copyFileSync(stackPath(production), stackPath(dataRoot), fs.constants.COPYFILE_EXCL);
fs.copyFileSync(path.join(production, 'config.yaml'), path.join(dataRoot, 'config.yaml'), fs.constants.COPYFILE_EXCL);
if (action !== 'prepare') {
  const inputs = readJson(inputsPath);
  if (await hashFile(seed) !== inputs.seedSha256) throw new Error('Cold seed checksum mismatch');
  for (const sample of inputs.bindings) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    if (Number(stat.size) !== sample.size || String(stat.mtimeNs) !== sample.mtimeNs) {
      throw new Error(`${sample.sampleId} source identity no longer matches the frozen input`);
    }
  }
  fs.copyFileSync(seed, sqlitePath(dataRoot), fs.constants.COPYFILE_EXCL);
}
const { getDb, closeDb } = await app('lib/db.ts');
const { assertFormulaApiReady } = await app('lib/live-mixcut/formula/runtime-readiness.ts');
await assertFormulaApiReady();
const db = getDb();
if (action === 'prepare') await prepare(db, closeDb);
else await run(db, closeDb);
