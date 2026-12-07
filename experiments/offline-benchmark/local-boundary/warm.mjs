#!/usr/bin/env node
/**
 * 预热 64×64 / 10 fps 帧统计缓存（`outputs/.../work/metrics/<编号>.json`）。
 *
 * 4K 素材解码很贵（24 条合计约 10 分钟），判定阈值需要反复调。
 * 先把统计量算好缓存，之后调算法只跑纯计算。
 *
 * 用法：
 *   node experiments/offline-benchmark/local-boundary/warm.mjs            # 缺的才补
 *   node experiments/offline-benchmark/local-boundary/warm.mjs --force    # 全部重算
 *   node experiments/offline-benchmark/local-boundary/warm.mjs G01 P07    # 只算指定编号
 */
import { SAMPLES, samplePath } from '../lib/samples.mjs';
import { contentFingerprint, decodeGrayFrames } from '../lib/media.mjs';
import { LOCAL_BOUNDARY_ALGORITHM } from './detect.mjs';
import { loadMetrics, saveMetrics } from './cache.mjs';
import { computeFrameStats, computePairStats } from './metrics.mjs';

const args = process.argv.slice(2);
const force = args.includes('--force');
const ids = args.filter(arg => !arg.startsWith('--'));
const targets = ids.length ? SAMPLES.filter(sample => ids.includes(sample.id)) : SAMPLES;
if (ids.length && targets.length !== ids.length) {
  throw new Error(`未知样本编号：${ids.filter(id => !SAMPLES.some(sample => sample.id === id)).join(', ')}`);
}

const fps = 10;
const size = 64;
let done = 0;
for (const sample of targets) {
  const startedAt = Date.now();
  const file = samplePath(sample);
  const fingerprint = contentFingerprint(file);
  const cached = force ? null : loadMetrics(sample.id, { fingerprintDigest: fingerprint.digest });
  if (cached) {
    console.log(`[${++done}/${targets.length}] ${sample.id} 复用缓存（${cached.frameCount} 帧）`);
    continue;
  }
  const decoded = decodeGrayFrames(file, { fps, size });
  const layout = { frameBytes: decoded.frameBytes, width: decoded.width, height: decoded.height, frameCount: decoded.frameCount };
  const frameStats = computeFrameStats(decoded.data, layout);
  const pairStats = computePairStats(decoded.data, layout);
  saveMetrics(sample.id, {
    version: LOCAL_BOUNDARY_ALGORITHM,
    sampleId: sample.id,
    fingerprintDigest: fingerprint.digest,
    sampling: { width: size, height: size, fps, filter: decoded.filter, frameCount: decoded.frameCount },
    decodeMs: Date.now() - startedAt,
    frameStats,
    pairStats,
  });
  console.log(`[${++done}/${targets.length}] ${sample.id} 已缓存 ${decoded.frameCount} 帧（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`);
}
console.log(`统计缓存就绪（${done}/${targets.length}）`);
