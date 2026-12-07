/**
 * 本机有效片段检测入口：抽帧（或复用缓存）→ 统计 → 判定。
 *
 * 只读原片。抽帧走 ffmpeg 管道，不落任何中间图片到原片目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodeGrayFrames } from '../lib/media.mjs';
import { assertWritable } from '../lib/guard.mjs';
import { computeFrameStats, computePairStats } from './metrics.mjs';
import { LOCAL_BOUNDARY_ALGORITHM, detectEffectiveRange } from './detect.mjs';
import { loadMetrics, saveMetrics } from './cache.mjs';

export { LOCAL_BOUNDARY_ALGORITHM, detectEffectiveRange };

export const DEFAULT_SAMPLE_FPS = 10;
export const DEFAULT_SAMPLE_SIZE = 64;

/**
 * 取（或算）逐帧/逐对统计。
 * @param {{ sampleId: string, file: string, force?: boolean, fingerprintDigest?: string | null }} input
 */
export function ensureMetrics(input) {
  const cached = input.force ? null : loadMetrics(input.sampleId, { fingerprintDigest: input.fingerprintDigest ?? null });
  if (cached) return { ...cached, cached: true };
  const startedAt = Date.now();
  const decoded = decodeGrayFrames(input.file, { fps: DEFAULT_SAMPLE_FPS, size: DEFAULT_SAMPLE_SIZE });
  const layout = { frameBytes: decoded.frameBytes, width: decoded.width, height: decoded.height, frameCount: decoded.frameCount };
  const frameStats = computeFrameStats(decoded.data, layout);
  const pairStats = computePairStats(decoded.data, layout);
  const payload = {
    version: LOCAL_BOUNDARY_ALGORITHM,
    sampleId: input.sampleId,
    fingerprintDigest: input.fingerprintDigest ?? null,
    sampling: { width: decoded.width, height: decoded.height, fps: decoded.fps, filter: decoded.filter, frameCount: decoded.frameCount },
    decodeMs: Date.now() - startedAt,
    frameStats,
    pairStats,
  };
  saveMetrics(input.sampleId, payload);
  return { ...payload, cached: false };
}

/**
 * 对一条真实素材跑本机边界检测。
 * @param {{
 *   sampleId: string,
 *   file: string,
 *   durationUs: number,
 *   videoDurationUs?: number | null,
 *   fingerprintDigest?: string | null,
 *   commands?: Parameters<typeof detectEffectiveRange>[0]['commands'],
 *   speech?: Parameters<typeof detectEffectiveRange>[0]['speech'],
 *   force?: boolean,
 * }} input
 */
export function analyzeLocalBoundary(input) {
  const startedAt = Date.now();
  let metrics;
  try {
    metrics = ensureMetrics(input);
  } catch (error) {
    return {
      sampleId: input.sampleId,
      algorithm: LOCAL_BOUNDARY_ALGORITHM,
      status: 'failed',
      failure: `抽帧/统计失败：${error instanceof Error ? error.message : String(error)}`,
      wallMs: Date.now() - startedAt,
    };
  }
  const result = detectEffectiveRange({
    durationUs: input.durationUs,
    videoDurationUs: input.videoDurationUs ?? null,
    fps: metrics.sampling.fps,
    frameStats: metrics.frameStats,
    pairStats: metrics.pairStats,
    commands: input.commands ?? null,
    speech: input.speech ?? null,
  });
  return {
    sampleId: input.sampleId,
    file: input.file,
    sampling: metrics.sampling,
    statisticsCached: metrics.cached,
    statisticsDecodeMs: metrics.decodeMs,
    ...result,
    wallMs: Date.now() - startedAt,
  };
}

/**
 * 把结果写到 outputs 目录（绝不写原片目录）。
 * @param {string} targetPath
 * @param {unknown} payload
 */
export function writeLocalBoundaryResult(targetPath, payload) {
  assertWritable(targetPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return targetPath;
}
