/**
 * 帧统计缓存。
 *
 * 4K 素材解码一次要几十秒（24 条合计约 10 分钟），而判定阈值需要反复调试。
 * 因此把「64×64 / 10 fps 的逐帧与逐对统计」缓存到 outputs 的 work 目录：
 * 属于实验中间产物，不进版本库，也绝不写原片目录。
 * 判定阈值变化时只需重跑纯计算，不必重新解码。
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORK_DIR } from '../lib/paths.mjs';
import { assertWritable } from '../lib/guard.mjs';

export const METRICS_DIR = path.join(WORK_DIR, 'metrics');

/** @param {string} sampleId */
export function metricsCachePath(sampleId) {
  return path.join(METRICS_DIR, `${sampleId}.json`);
}

/**
 * @param {string} sampleId
 * @param {{ fingerprintDigest?: string | null }} [identity]
 */
export function loadMetrics(sampleId, identity = {}) {
  const file = metricsCachePath(sampleId);
  if (!fs.existsSync(file)) return null;
  try {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(payload.frameStats) || !Array.isArray(payload.pairStats)) return null;
    const fingerprint = identity.fingerprintDigest ?? null;
    if (fingerprint && payload.fingerprintDigest && payload.fingerprintDigest !== fingerprint) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * @param {string} sampleId
 * @param {object} payload
 */
export function saveMetrics(sampleId, payload) {
  const file = assertWritable(metricsCachePath(sampleId));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, 'utf8');
  return file;
}
