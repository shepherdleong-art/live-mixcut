/**
 * 只读加载 `%APPDATA%\LiveMixcut\.env.local`。
 *
 * 生产应用启动时会把它注入 `process.env`；实验脚本是独立进程，需要自己注入一次，
 * 否则「公司供应商受控媒体传输」（COS）之类的配置会被判为未配置。
 *
 * **只读**：本模块只读文件，不写、不打印、不序列化任何值。
 * 调用方禁止把返回对象写进日志或提交物。
 */
import fs from 'node:fs';
import { PRODUCTION_ENV_LOCAL } from './paths.mjs';

/** 只注入实验用得到的键前缀，避免把无关凭证扩散到子进程。 */
const ALLOWED_PREFIXES = Object.freeze([
  'CREATIVE_STUDIO_',
  'DOUBAO_',
  'FINAL_EDIT_',
  'LIVE_MIXCUT_',
]);

function parseValue(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * @returns {{ values: Record<string, string>, filePresent: boolean, keyNames: string[] }}
 */
export function readProductionEnv() {
  if (!fs.existsSync(PRODUCTION_ENV_LOCAL)) {
    return { values: {}, filePresent: false, keyNames: [] };
  }
  /** @type {Record<string, string>} */
  const values = {};
  for (const line of fs.readFileSync(PRODUCTION_ENV_LOCAL, 'utf8').split(/\r?\n/u)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (!ALLOWED_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
    values[key] = parseValue(value);
  }
  return { values, filePresent: true, keyNames: Object.keys(values) };
}

/**
 * 把生产环境变量注入当前进程（已存在的环境变量优先，不被覆盖）。
 * @returns {string[]} 实际注入的键名（只有键名，不含值）
 */
export function applyProductionEnv() {
  const { values } = readProductionEnv();
  const applied = [];
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] !== undefined) continue;
    process.env[key] = value;
    applied.push(key);
  }
  return applied;
}
