/**
 * 离线 ASR 契约调用。
 *
 * 契约（由并行子代理实现，本实验只按契约调用，**不写、不改** `experiments/offline-benchmark/offline/`）：
 *
 *   <python> experiments/offline-benchmark/offline/run_asr.py \
 *       --engine <engine-a|engine-b> --wav <16k 单声道 wav> --out <json>
 *
 * `<python>` 默认 `I:\asr-bench-venv\Scripts\python.exe`，可用 `--offline-python` 覆盖。
 *
 * 期望输出 JSON：
 *   { engine, engineVersion, text, words:[{word,startMs,endMs}], wordTimestampsAvailable,
 *     coldStartMs, wallMs, audioSeconds, peakVramMb, modelDiskMb, notes }
 *
 * 复用规则：`outputs/.../raw/offline/<engine>/<编号>.json` 已存在且未指定 `--force` 时直接复用；
 * 缺失时再读共享目录 `I:\offline-benchmark-results\raw\offline\<engine>/<编号>.json`。
 * 脚本不存在或报错时记「缺测」并把原因写清楚，绝不中断整批。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_OFFLINE_PYTHON, EXPERIMENT_DIR, OFFLINE_ENGINES, SHARED_OFFLINE_DIR, rawOfflineDir,
} from './paths.mjs';
import { assertWritable } from './guard.mjs';

export const OFFLINE_RUNNER = path.join(EXPERIMENT_DIR, 'offline', 'run_asr.py');

/**
 * 把「逻辑引擎键」映射到真实引擎目录名。
 *
 * 逻辑键固定为 `engine-a` / `fireredasr2`（报告里也用这两个），
 * 真实名字从共享结果目录里自动发现，避免把模型名写死在代码里。
 * @returns {Record<string, string | null>}
 */
export function discoverEngineNames() {
  /** @type {Record<string, string | null>} */
  const mapping = Object.fromEntries(OFFLINE_ENGINES.map(key => [key, null]));
  let entries = [];
  try {
    entries = fs.readdirSync(SHARED_OFFLINE_DIR, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
  } catch {
    return mapping;
  }
  for (const name of entries) {
    // `_logs`、`.` 开头之类不是引擎目录；再要求目录里至少有一份 <编号>.json，
    // 避免把日志目录误认成引擎、覆盖掉真正的引擎名。
    if (name.startsWith('_') || name.startsWith('.')) continue;
    let hasSample = false;
    try {
      hasSample = fs.readdirSync(path.join(SHARED_OFFLINE_DIR, name))
        .some(file => /^(?:G|P|V)\d{2}\.json$/u.test(file));
    } catch {
      hasSample = false;
    }
    if (!hasSample) continue;
    const lower = name.toLowerCase();
    if (lower.includes('firered')) mapping.fireredasr2 = name;
    else mapping['engine-a'] = name;
  }
  return mapping;
}

/** 引擎级汇总（并行子代理写的 `_summary.json`）；缺失时返回 null。 */
export function readEngineSummary(engineKey, engineNames = discoverEngineNames()) {
  const name = engineNames[engineKey];
  if (!name) return null;
  const file = path.join(SHARED_OFFLINE_DIR, name, '_summary.json');
  if (!fs.existsSync(file)) return null;
  return readJson(file);
}

export function localOfflinePath(engineKey, sampleId) {
  return path.join(rawOfflineDir(engineKey), `${sampleId}.json`);
}

function sharedOfflinePath(engineKey, sampleId, engineNames) {
  const name = engineNames[engineKey];
  if (!name) return null;
  return path.join(SHARED_OFFLINE_DIR, name, `${sampleId}.json`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 按「自己的 outputs 优先，缺失则读共享目录」读取已有结果。
 * @param {string} engineKey
 * @param {string} sampleId
 * @param {Record<string, string | null>} [engineNames]
 */
export function readOfflineResult(engineKey, sampleId, engineNames = discoverEngineNames()) {
  const local = localOfflinePath(engineKey, sampleId);
  if (fs.existsSync(local)) {
    const payload = readJson(local);
    if (payload) return { payload, source: 'local', file: local };
  }
  const shared = sharedOfflinePath(engineKey, sampleId, engineNames);
  if (shared && fs.existsSync(shared)) {
    const payload = readJson(shared);
    if (payload) return { payload, source: 'shared', file: shared };
  }
  return { payload: null, source: null, file: null };
}

/** 把契约里的毫秒字级时间统一成微秒，方便和在线结果同口径比较。 */
export function normalizeOfflinePayload(engineKey, sampleId, payload, source) {
  const words = Array.isArray(payload?.words)
    ? payload.words
      .filter(word => word && typeof word === 'object')
      .map((word, index) => ({
        text: String(word.word ?? word.text ?? '').trim(),
        startMs: Number(word.startMs ?? word.start ?? 0),
        endMs: Number(word.endMs ?? word.end ?? 0),
        index,
      }))
      .filter(word => word.text && Number.isFinite(word.startMs) && Number.isFinite(word.endMs) && word.endMs >= word.startMs)
      .map(word => ({ text: word.text, startUs: Math.round(word.startMs * 1000), endUs: Math.round(word.endMs * 1000) }))
    : [];
  const wordTimestampsAvailable = payload?.wordTimestampsAvailable ?? words.length > 0;
  return {
    sampleId,
    engine: engineKey,
    engineVersion: payload?.engineVersion ?? null,
    source,
    text: typeof payload?.text === 'string' ? payload.text : '',
    words,
    wordTimestampsAvailable: Boolean(wordTimestampsAvailable) && words.length > 0,
    coldStartMs: Number.isFinite(Number(payload?.coldStartMs)) ? Number(payload.coldStartMs) : null,
    wallMs: Number.isFinite(Number(payload?.wallMs)) ? Number(payload.wallMs) : null,
    audioSeconds: Number.isFinite(Number(payload?.audioSeconds)) ? Number(payload.audioSeconds) : null,
    peakVramMb: Number.isFinite(Number(payload?.peakVramMb)) ? Number(payload.peakVramMb) : null,
    modelDiskMb: Number.isFinite(Number(payload?.modelDiskMb)) ? Number(payload.modelDiskMb) : null,
    notes: typeof payload?.notes === 'string' ? payload.notes : null,
    raw: payload,
  };
}

/**
 * 调用离线契约脚本跑一条。
 * 失败时返回 `{ ok: false, status, reason }`，由调用方记缺测。
 * @param {{
 *   engineKey: string,
 *   sampleId: string,
 *   wavPath: string,
 *   python?: string,
 *   engineNames?: Record<string, string | null>,
 *   force?: boolean,
 *   timeoutMs?: number,
 * }} input
 */
export function runOfflineAsr(input) {
  const engineNames = input.engineNames ?? discoverEngineNames();
  if (!input.force) {
    const existing = readOfflineResult(input.engineKey, input.sampleId, engineNames);
    if (existing.payload) {
      return {
        ok: true, reused: true, source: existing.source, file: existing.file,
        result: normalizeOfflinePayload(input.engineKey, input.sampleId, existing.payload, existing.source),
      };
    }
  }
  if (!fs.existsSync(OFFLINE_RUNNER)) {
    return {
      ok: false,
      status: 'missing_runner',
      reason: `离线契约脚本不存在：${OFFLINE_RUNNER}（该脚本由并行子代理实现，本实验只按契约调用）`,
    };
  }
  const python = input.python ?? DEFAULT_OFFLINE_PYTHON;
  if (!fs.existsSync(python)) {
    return { ok: false, status: 'missing_python', reason: `离线解释器不存在：${python}（可用 --offline-python 覆盖）` };
  }
  const outPath = assertWritable(localOfflinePath(input.engineKey, input.sampleId));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const engineArgument = engineNames[input.engineKey] ?? input.engineKey;
  const startedAt = Date.now();
  const run = spawnSync(python, [OFFLINE_RUNNER, '--engine', engineArgument, '--wav', input.wavPath, '--out', outPath], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    timeout: input.timeoutMs ?? 900_000,
  });
  const wallMs = Date.now() - startedAt;
  if (run.error) {
    return { ok: false, status: 'spawn_failed', reason: `无法启动离线脚本：${run.error.message}`, wallMs };
  }
  if (run.status !== 0) {
    const tail = `${run.stderr ?? ''}\n${run.stdout ?? ''}`.trim().split('\n').slice(-6).join(' | ');
    return { ok: false, status: 'failed', reason: `离线脚本退出码 ${run.status}：${tail || '（无输出）'}`, wallMs };
  }
  const payload = readJson(outPath);
  if (!payload) {
    return { ok: false, status: 'invalid_output', reason: `离线脚本未写出合法 JSON：${outPath}`, wallMs };
  }
  const result = normalizeOfflinePayload(input.engineKey, input.sampleId, payload, 'local');
  if (result.wallMs == null) result.wallMs = wallMs;
  return { ok: true, reused: false, source: 'local', file: outPath, result };
}
