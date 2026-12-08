/**
 * 诊断探针：直接调生产 `analyzeVideoWithVision`，把 400 的**原始回包**抓下来。
 *
 * 只用于定位失败原因，不进报告计分；不写任何组项目（缓存目录用完即删）。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/tools/probe-failure.mjs <sampleId> <providerId> [grid|individual]
 */

import fs from 'node:fs';
import path from 'node:path';
import { applyEnv } from '../lib/env.mjs';
import { OUTPUT_DIR, FROZEN_DIR } from '../lib/paths.mjs';
import { SAMPLES, samplePath } from '../../../experiments/offline-benchmark/lib/samples.mjs';

applyEnv();
const groupsFile = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'groups.json'), 'utf8'));
process.env.LIVE_MIXCUT_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_LITELLM_PORT = '4011';

const [sampleId, providerId = 'gpt', mode = 'individual'] = process.argv.slice(2);
const sample = SAMPLES.find(entry => entry.id === sampleId);
if (!sample) throw new Error(`未知样本 ${sampleId}`);

const bodies = [];
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  const response = await original(input, init);
  if (/chat\/completions/u.test(url) && !response.ok) {
    const text = await response.clone().text();
    bodies.push({ status: response.status, body: text.slice(0, 4000) });
  } else if (/chat\/completions/u.test(url)) {
    void response.clone().text();
  }
  return response;
};

const { analyzeVideoWithVision } = await import('../../../lib/media-core/adapters/video-analysis.ts');
const cacheDir = path.join(OUTPUT_DIR, 'probe-cache', `${sampleId}-${providerId}-${mode}`);
fs.rmSync(cacheDir, { recursive: true, force: true });
fs.mkdirSync(cacheDir, { recursive: true });

const started = Date.now();
let result = null;
let error = null;
try {
  result = await analyzeVideoWithVision({
    filePath: samplePath(sample),
    videoJobId: `probe-${sampleId}`,
    providerId,
    cacheDir,
    sourceName: path.basename(samplePath(sample)),
    logicalCode: sampleId,
    combinedBoundary: true,
    dynamicGrid: mode === 'grid',
    signal: AbortSignal.timeout(180000),
  });
} catch (caught) {
  error = caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught);
} finally {
  globalThis.fetch = original;
  fs.rmSync(cacheDir, { recursive: true, force: true });
}

console.log(JSON.stringify({
  sampleId, providerId, mode, ms: Date.now() - started, ok: !error, error,
  frameCount: result?.frameCoverage?.frameCount ?? null,
  imageLayout: result?.imageLayout ?? null,
  summary: result?.summary?.slice(0, 200) ?? null,
  failedBodies: bodies,
}, null, 2));
