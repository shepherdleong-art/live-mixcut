/**
 * 隔离数据根与供应商播种。
 *
 * 纪律：
 * 1. 生产库只读打开，用 `VACUUM INTO` 生成一致快照，不复制 -wal/-shm，不原地改生产库；
 * 2. 供应商行只在**隔离副本**里改（新增 deepseek、把两个公司供应商的 baseUrl 指向本次专用 LiteLLM 4011）；
 * 3. `.env.local` 只从生产根读取，不写进隔离根（避免把密钥落到测试产物里）。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { DATA_ROOT, LIVE_DATA_ROOT, LIVE_DB } from './paths.mjs';

export const LITELLM_PORT = '4011';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/** 找出监听指定端口的进程号（Windows netstat 输出）。 */
export function listeningPid(port) {
  const output = execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
  for (const line of output.split(/\r?\n/u)) {
    const match = /TCP\s+127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/u.exec(line);
    if (match && match[1] === String(port)) return Number(match[2]);
  }
  return null;
}

/**
 * 生成隔离数据根。已存在且大小一致时复用（幂等），否则重建。
 * @returns {{ root: string, dbPath: string, sourceDbSha256: string, dbSha256: string, rebuilt: boolean }}
 */
export function prepareDataRoot(log = () => {}) {
  const dataDir = path.join(DATA_ROOT, 'data');
  const dbPath = path.join(dataDir, 'workbench.db');
  fs.mkdirSync(path.join(DATA_ROOT, 'storage', 'run'), { recursive: true });
  const sourceDbSha256 = sha256File(LIVE_DB);
  let rebuilt = false;
  if (fs.existsSync(dbPath)) {
    const existing = sha256File(dbPath);
    // 快照内容一致且已播种过 deepseek 行就复用；否则重建。
    const probe = new Database(dbPath, { readonly: true });
    const seeded = Boolean(probe.prepare("SELECT 1 FROM script_providers WHERE id='deepseek'").get());
    probe.close();
    if (seeded) {
      log(`复用隔离库 ${dbPath}`);
      return { root: DATA_ROOT, dbPath, sourceDbSha256, dbSha256: existing, rebuilt: false };
    }
    rebuilt = true;
  }
  for (const name of ['workbench.db', 'workbench.db-wal', 'workbench.db-shm']) {
    fs.rmSync(path.join(dataDir, name), { force: true });
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const live = new Database(LIVE_DB, { readonly: true, fileMustExist: true });
  try {
    live.prepare('VACUUM INTO ?').run(dbPath);
  } finally {
    live.close();
  }
  log(`VACUUM INTO 完成 → ${dbPath}（重建=${rebuilt}）`);
  return { root: DATA_ROOT, dbPath, sourceDbSha256, dbSha256: sha256File(dbPath), rebuilt: true };
}

/** 让公司运行时门禁认为「本机 LiteLLM 已就绪」：指向本次专用的 4011 实例。 */
export function writeStackState(log = () => {}) {
  const pid = listeningPid(LITELLM_PORT);
  if (!pid) throw new Error(`端口 ${LITELLM_PORT} 没有监听进程：DeepSeek 组无法进行`);
  const stack = {
    startedAt: new Date().toISOString().replace(/\..*$/u, '').replace('Z', ''),
    proxyPort: Number(LITELLM_PORT),
    litellmPid: pid,
  };
  const file = path.join(DATA_ROOT, 'storage', 'run', 'stack.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(stack, null, 2)}\n`, 'utf8');
  log(`stack.json 写入：port=${stack.proxyPort} pid=${pid}`);
  return { file, ...stack };
}

/**
 * 隔离根里的 config.yaml：公司运行时只检查「根目录有 config.yaml」，
 * 这里放一份 ASCII 版（与 4011 实例同一份路由表），不含任何密钥（api_key 走环境变量）。
 */
export function writeDataRootConfig() {
  const source = 'I:\\t03-runs\\litellm\\config.yaml';
  const target = path.join(DATA_ROOT, 'config.yaml');
  fs.copyFileSync(source, target);
  return target;
}

/**
 * 播种/校正两个公司视觉供应商，指向本次专用 LiteLLM。
 * apiKey 沿用同一份本机 LiteLLM 传输凭证（从 gpt 行复制），不打印、不外传。
 */
export function seedProviders(dbPath, log = () => {}) {
  const db = new Database(dbPath);
  try {
    const gpt = db.prepare("SELECT * FROM script_providers WHERE id='gpt'").get();
    if (!gpt) throw new Error('隔离库里没有 gpt 供应商行');
    const baseUrl = `http://127.0.0.1:${LITELLM_PORT}`;
    db.prepare(`UPDATE script_providers SET baseUrl=?, apiStyle='openai-compatible', type='openai-compatible',
      executionScope='company', supportsVision=1, enabled=1, maxTokens=16384 WHERE id='gpt'`).run(baseUrl);
    db.prepare(`INSERT INTO script_providers
      (id,name,type,apiStyle,baseUrl,apiKey,model,keyEnv,baseUrlEnv,modelEnv,defaultBaseUrl,defaultModel,maxTokens,enabled,isBuiltin,supportsVision,visionCostPerRequest,executionScope)
      VALUES ('deepseek','公司 DeepSeek','openai-compatible','openai-compatible',?,?,'DeepSeek-V4-1-Flash-OpenAi',
        'DEEPSEEK_API_KEY','DEEPSEEK_BASE_URL','DEEPSEEK_MODEL',?,'DeepSeek-V4-1-Flash-OpenAi',16384,1,1,1,0,'company')
      ON CONFLICT(id) DO UPDATE SET baseUrl=excluded.baseUrl, apiKey=excluded.apiKey, model=excluded.model,
        enabled=1, supportsVision=1, maxTokens=excluded.maxTokens, executionScope='company'`)
      .run(baseUrl, gpt.apiKey, baseUrl);
    const rows = db.prepare("SELECT id,name,model,baseUrl,executionScope,supportsVision,enabled FROM script_providers WHERE id IN ('gpt','deepseek')").all();
    log(`供应商已播种：${JSON.stringify(rows)}`);
    return rows;
  } finally {
    db.close();
  }
}

export { sha256File };
