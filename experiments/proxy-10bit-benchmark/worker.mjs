/**
 * One isolated benchmark workload. Runs the production preview-proxy queue with
 * the shipped prepare/validate/publish pipeline. Only the FFmpeg command is
 * substituted so groups A/B/C can be compared on identical inputs and output
 * contract without changing production routing behavior.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  GROUP_ORDER, ffmpegArgs, probeVideo, sha256, validateOutput,
} from './shared.mjs';

register(pathToFileURL(path.resolve('scripts/typescript-extension-loader.mjs')).href);

const jobPath = process.env.BENCH_JOB;
const dataRoot = process.env.BENCH_DATA_ROOT;
const evidenceDir = process.env.BENCH_EVIDENCE;
if (!jobPath || !dataRoot || !evidenceDir) throw new Error('worker environment incomplete');
process.env.LIVE_MIXCUT_DATA_ROOT = dataRoot;
process.env.CREATIVE_STUDIO_DATA_ROOT = dataRoot;
process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = 'cpu'; // A for probes; each encode substitutes exact group args.
delete process.env.CREATIVE_STUDIO_FFMPEG;
delete process.env.CREATIVE_STUDIO_FFPROBE;
fs.mkdirSync(evidenceDir, { recursive: true });
const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
const mode = job.mode;
assert.ok(GROUP_ORDER.includes(mode), `unknown mode ${mode}`);

const { NextRequest } = await import('next/server.js');
const { getDb, closeDb } = await import('../../lib/db.ts');
const projectRoutes = await import('../../app/api/live-mixcut/projects/route.ts');
const proxyRoutes = await import('../../app/api/live-mixcut/batches/[id]/formula/preview-proxies/route.ts');
const { createBatchProduction } = await import('../../lib/live-mixcut/versions.ts');
const { registerLinkedSource } = await import('../../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../../lib/live-mixcut/formula/material-bindings.ts');
const {
  getPreviewProxyRow, isProxyReadable,
} = await import('../../lib/live-mixcut/preview-proxy/store.ts');
const {
  enqueuePreviewProxy, kickPreviewProxyQueue, waitForPreviewProxyQueue,
} = await import('../../lib/live-mixcut/preview-proxy/queue.ts');
const { runFfmpeg } = await import('../../lib/ffmpeg.ts');


const writeEvidence = (name, value) => fs.writeFileSync(path.join(evidenceDir, `${name}.json`), JSON.stringify(value, null, 2));
const encodeLog = [];
let encodeCalls = 0;

function captureStderr(sink) {
  let tail = '';
  return {
    chunk(text) { tail = (tail + text).slice(-1024 * 1024); sink(text); },
    text() { return tail; },
  };
}

function attachSampler() {
  const samples = [];
  let running = true;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference='SilentlyContinue'
for($i=0;$i -lt 600;$i++){
  $gpu=@(); $mem=0; $nvs=''
  try { $gpu=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.UtilizationPercentage -gt 0 } | ForEach-Object { @{name=$_.Name;value=[double]$_.UtilizationPercentage} }) } catch {}
  try { $mem=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | ForEach-Object { [double]$_.DedicatedUsage } | Measure-Object -Maximum).Maximum } catch {}
  try { $nvs=(& nvidia-smi --query-gpu=utilization.gpu,utilization.memory,utilization.decoder,utilization.encoder,memory.used --format=csv,noheader,nounits) -join ';' } catch {}
  Write-Output (@{t=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();gpu=$gpu;mem=$mem;nvs=$nvs}|ConvertTo-Json -Compress -Depth 5)
  Start-Sleep -Milliseconds 400
}
`], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue;
      try { samples.push(JSON.parse(line)); } catch { /* partial line */ }
    }
  });
  return {
    stop() {
      if (!running) return samples;
      running = false;
      child.kill();
      return samples;
    },
  };
}

function summarizeGpu(samples) {
  const byEngine = {};
  const mem = [], nvidia = [];
  for (const sample of samples) {
    for (const entry of sample.gpu ?? []) {
      const type = String(entry.name).match(/engtype_([A-Za-z0-9_]+)/i)?.[1] ?? 'other';
      const key = type.toLowerCase();
      byEngine[key] ??= [];
      byEngine[key].push(Number(entry.value));
    }
    if (Number.isFinite(sample.mem)) mem.push(Number(sample.mem));
    if (sample.nvs) nvidia.push(String(sample.nvs).split(','));
  }
  const stats = values => {
    if (!values.length) return null;
    return {
      avg: values.reduce((a, b) => a + b, 0) / values.length,
      max: Math.max(...values),
      samples: values.length,
    };
  };
  const engineStats = {};
  for (const [key, values] of Object.entries(byEngine)) engineStats[key] = stats(values);
  const nv = nvidia.length ? {
    samples: nvidia.length,
    gpuAvg: stats(nvidia.map(v => Number(v[0])))?.avg,
    gpuMax: stats(nvidia.map(v => Number(v[0])))?.max,
    memAvg: stats(nvidia.map(v => Number(v[1])))?.avg,
    decoderAvg: stats(nvidia.map(v => Number(v[2])))?.avg,
    encoderAvg: stats(nvidia.map(v => Number(v[3])))?.avg,
    usedMemoryAvgMiB: stats(nvidia.map(v => Number(v[4])))?.avg,
    usedMemoryMaxMiB: stats(nvidia.map(v => Number(v[4])))?.max,
  } : null;
  return {
    samples: samples.length,
    engine: engineStats,
    memoryPeakMiB: stats(mem)?.max ?? null,
    memoryAvgMiB: stats(mem)?.avg ?? null,
    nvidiaSmi: nv,
  };
}

async function runQueue() {
  assert.equal(getDb().name, path.join(dataRoot,'data','workbench.db'));
  const projectResponse = await projectRoutes.POST(new NextRequest('http://127.0.0.1/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: `BENCH${mode}`, editorName: '工单04实测' }),
  }));
  assert.equal(projectResponse.status, 201, `project create failed ${projectResponse.status}`);
  const project = (await projectResponse.json()).project;
  const batchId = createBatchProduction(getDb(), project.id, '工单04代理基准', undefined, { planningMode: 'formula' });
  const db = getDb();
  const assets = [];
  for (const item of job.items) {
    assert.equal(path.dirname(item.path), path.dirname(dataRoot));
    const assetId = await registerLinkedSource(db, project.id, { filePath: item.path, displayName: path.basename(item.path) });
    registerFormulaAssetBinding(db, project.id, batchId, { assetId, sourcePath: path.basename(item.path), assignDefaultCode: true });
    assets.push({ ...item, assetId, media: probeVideo(item.path) });
  }
  const q = `?projectId=${encodeURIComponent(project.id)}`;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;

  async function encode(args, options = {}) {
    encodeCalls += 1;
    const sourcePath = args[args.indexOf('-i') + 1];
    const outputPath = args.at(-1);
    const item = assets.find(candidate => candidate.path === sourcePath);
    assert.ok(item, `encode source not found in job: ${sourcePath}`);
    if (String(outputPath).endsWith('.part.mp4')) {
      const customArgs = ffmpegArgs(mode, item.path, outputPath, item.media);
      const sink = captureStderr(options.onStderrChunk ?? (() => {}));
      const started = Date.now();
      let failure;
      try {
        await runFfmpeg(customArgs, { ...options, onStderrChunk: text => sink.chunk(text) });
      } catch (error) {
        failure = error;
      }
      const stderr = sink.text();
      const bench = stderr.match(/bench:\s*utime=([\d.]+)s\s*stime=([\d.]+)s\s*rtime=([\d.]+)s/);
      encodeLog.push({
        id: item.id, mode, startedAt: started, wallMs: Date.now() - started, sourcePath, outputPath,
        args: customArgs, exitCode: failure ? 1 : 0, error: failure ? String(failure.message ?? failure) : null,
        userSec: bench ? Number(bench[1]) : null, systemSec: bench ? Number(bench[2]) : null,
        cpuSec: bench ? Number(bench[1]) + Number(bench[2]) : null, realSec: bench ? Number(bench[3]) : null,
        trace: stderr.split(/\r?\n/).filter(line =>
          /Parsed_scale_cuda|Using input frames context|pixfmt:|Input #0|Stream #0:0 ->|bench:|h264_nvenc/.test(line)).slice(-80),
        stderrSample: failure ? stderr.slice(-2000) : undefined,
      });
      if (failure) throw failure;
      return;
    }
    // Capability probe (`lavfi`): production probe, no encode statistics.
    const sink = captureStderr(options.onStderrChunk ?? (() => {}));
    await runFfmpeg(args, { ...options, onStderrChunk: text => sink.chunk(text) });
    encodeLog.push({ id: 'capability-probe', mode, args, exitCode: 0, trace: sink.text().split(/\r?\n/).slice(-20) });
  }

  // PATCH starts the queue immediately. Install the measured runner before it can claim any asset.
  const sampler = attachSampler();
  const beforeWall = Date.now();
  for (const asset of assets) {
    enqueuePreviewProxy(db, project.id, asset.assetId, { batchId, generate: { encode } });
  }
  const setMode = await proxyRoutes.PATCH(new NextRequest(`http://127.0.0.1${base}/preview-proxies${q}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set-mode', mode: 'enabled' }),
  }), { params: Promise.resolve({ id: batchId }) });
  assert.equal(setMode.status, 200, `set-mode failed ${setMode.status}`);
  kickPreviewProxyQueue(db);
  const deadline = Date.now() + 20 * 60_000;
  let view;
  for (;;) {
    await waitForPreviewProxyQueue(db, 60_000);
    view = await (await proxyRoutes.GET(new NextRequest(`http://127.0.0.1${base}/preview-proxies${q}`), {
      params: Promise.resolve({ id: batchId }),
    })).json();
    if (view.counts.pending + view.counts.generating === 0) break;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${mode} queue`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const batchWallMs = Date.now() - beforeWall;
  await new Promise(resolve => setTimeout(resolve, 50));
  const gpuSamples = sampler.stop();
  const inputAfter = assets.map(item => ({ id: item.id, sha256: sha256(item.path), size: fs.statSync(item.path).size, mtimeMs: fs.statSync(item.path).mtimeMs }));
  for (const [index, item] of assets.entries()) {
    assert.equal(inputAfter[index].sha256, item.sha256, `input changed: ${item.id}`);
  }
  const rows = [];
  let totalBytes = 0; let failures = 0; let fallbacks = 0; let ready = 0; let direct = 0;
  for (const item of assets) {
    const row = getPreviewProxyRow(db, project.id, item.assetId);
    const readable = isProxyReadable(row);
    const notNeeded = row?.status === 'not_needed';
    if (notNeeded) direct += 1;
    const validation = notNeeded
      ? { valid: true, failures: [], notNeeded: true, bytes: 0 }
      : row && readable ? validateOutput(item.media, item.media, mode, row.proxyPath) : { valid: false, failures: ['no readable proxy'], bytes: 0 };
    const logsForAsset = encodeLog.filter(log => log.id === item.id);
    if (!notNeeded) assert.equal(logsForAsset.length, 1, item.id + ' missing or repeated measured encode');
    if (readable && !notNeeded) {
      const [log] = logsForAsset;
      assert.equal(log.exitCode, 0);
      assert.ok(log.trace.some(line => line.includes('->') && line.includes(mode === 'A' ? 'libx264' : 'h264_nvenc')));
      assert.equal(log.trace.some(line => line.includes('Parsed_scale_cuda')), mode === 'C');
      assert.ok(Number.isFinite(log.cpuSec));
    }
    if (!validation.valid) failures += 1;
    if (row?.status === 'ready' && readable && validation.valid) ready += 1;
    if (logsForAsset.length > 1) fallbacks += logsForAsset.length - 1;
    if (row?.proxyPath && fs.existsSync(row.proxyPath)) totalBytes += fs.statSync(row.proxyPath).size;
    let savedPath = null;
    if (row?.proxyPath && fs.existsSync(row.proxyPath)) {
      savedPath = path.join(evidenceDir, `${mode}-${item.id}.mp4`);
      fs.copyFileSync(row.proxyPath, savedPath);
    }
    rows.push({
      id: item.id, series: item.group ?? 'primary', path: item.path, assetId: item.assetId,
      proxyPath: row?.proxyPath, savedPath, readable, status: row?.status, failureReason: row?.failureReason ?? null,
      validation, encodes: logsForAsset,
    });
  }
  // Cache/reuse hit: open a second batch against the same project and ready proxies.
  const batch2 = createBatchProduction(db, project.id, '工单04缓存命中', undefined, { planningMode: 'formula' });
  for (const item of assets) registerFormulaAssetBinding(db, project.id, batch2, {
    assetId: item.assetId, sourcePath: path.basename(item.path), assignDefaultCode: true,
  });
  const callsBeforeCache = encodeCalls;
  const cacheStarted = Date.now();
  const base2 = `/api/live-mixcut/batches/${encodeURIComponent(batch2)}/formula`;
  const cacheResponse = await proxyRoutes.PATCH(new NextRequest(`http://127.0.0.1${base2}/preview-proxies${q}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set-mode', mode: 'enabled' }),
  }), { params: Promise.resolve({ id: batch2 }) });
  assert.equal(cacheResponse.status, 200);
  await waitForPreviewProxyQueue(db, 30_000);
  const cacheWallMs = Date.now() - cacheStarted;
  const cacheCalls = encodeCalls - callsBeforeCache;
  assert.equal(cacheCalls, 0);
  const result = {
    kind: 'benchmark', mode, round: job.round, projectId: project.id, batchId, batch2,
    database: db.name, beforeWall, batchWallMs, encodeCalls, fallbacks, failures, ready, direct,
    totalProxyBytes: totalBytes,
    encodeLog, rows,
    cacheHit: { batchWallMs: cacheWallMs, encodeCalls: cacheCalls, counts: (await cacheResponse.json()).counts },
    gpu: summarizeGpu(gpuSamples),
    gpuSamples: gpuSamples.slice(0, 200),
    inputAfter,
    viewCounts: view.counts,
  };
  writeEvidence('result', result);
  console.log(`BENCH_RESULT ${JSON.stringify({ mode, round: job.round, batchWallMs, encodeCalls, failures, fallbacks, totalProxyBytes: totalBytes, cacheHitMs: cacheWallMs, gpu: result.gpu.nvidiaSmi, engine: result.gpu.engine })}`);
}

try {
  await runQueue();
} finally {
  closeDb();
}

export { runQueue };
