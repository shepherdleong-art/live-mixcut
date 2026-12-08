/**
 * 只读加载 `<数据根>/.env.local`（与生产启动时注入的同一份键）。
 *
 * 纪律：只读、只注入、不打印、不序列化任何值。调用方只能记录「注入了哪些键名」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, LIVE_DATA_ROOT } from './paths.mjs';

const ALLOWED_PREFIXES = Object.freeze(['CREATIVE_STUDIO_', 'DOUBAO_', 'FINAL_EDIT_', 'LIVE_MIXCUT_']);

function envFiles() {
  // 隔离根继承生产根的 .env.local（快照里没有 .env.local）；两处都试，先隔离根后生产根。
  return [path.join(DATA_ROOT, '.env.local'), path.join(LIVE_DATA_ROOT, '.env.local')];
}

function parseValue(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function readEnvLocal() {
  const values = {};
  let filePresent = false;
  for (const file of envFiles()) {
    if (!fs.existsSync(file)) continue;
    filePresent = true;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/u)) {
      const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/u.exec(line);
      if (!match) continue;
      const [, key, value] = match;
      if (!ALLOWED_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
      if (values[key] === undefined) values[key] = parseValue(value);
    }
  }
  return { values, filePresent, keyNames: Object.keys(values) };
}

/** 把 .env.local 注入当前进程（已存在的环境变量优先）。返回注入的键名，不含值。 */
export function applyEnv() {
  const { values } = readEnvLocal();
  const applied = [];
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] !== undefined) continue;
    process.env[key] = value;
    applied.push(key);
  }
  return applied;
}

/** 只报告布尔结果，绝不输出密钥本身。 */
export function keyPresence() {
  return {
    cosSecretId: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_ID),
    cosSecretKey: Boolean(process.env.CREATIVE_STUDIO_COS_SECRET_KEY),
    cosDomain: Boolean(process.env.CREATIVE_STUDIO_COS_DOMAIN),
    volcAsr: Boolean(process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY),
  };
}
