/**
 * 现行辅助 AI 边界基线（只读复用生产代码，不改一行）。
 *
 * 生产链路（`lib/media-core/adapters/video-analysis.ts`，方法 `boundary-frames/5` +
 * `material-visual-boundary/1`）在按 provider 配置访问公司供应商时，会经过
 * `@/lib/db`（SQLite）与无扩展名相对导入，并且要求「受控媒体传输」（COS）已配置。
 * 因此这里：
 *   1. 对生产 SQLite 执行 `VACUUM INTO`，在**隔离数据根**生成一致快照（源只读，不复制
 *      `-wal`/`-shm`），并注入 `.env.local` 的键名白名单；
 *   2. 用 `alias-hook.mjs` 补上 `@/` 与无扩展名解析；
 *   3. 每条样本起一个子进程，带时间盒；失败只记缺测，绝不中断整批。
 *
 * 数据根隔离纪律：子进程的 `LIVE_MIXCUT_DATA_ROOT` 与 `CREATIVE_STUDIO_DATA_ROOT` **同时**
 * 指向隔离目录。生产 `lib/data-root.ts` 的优先级是 `LIVE_MIXCUT_DATA_ROOT` 在前，只设后者时
 * 父环境一旦带有前者，生产代码会解析回真实数据根，实验就可能写生产库。
 *
 * 从首轮联合边界到「可交付范围」的确定性偏移与 ADR-0009 一致：
 * 出点一律减 1 秒；入点落在素材 0 秒边沿时加 1 秒，否则直接采用。
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import {
  EXPERIMENT_DIR, PRODUCTION_CONFIG_YAML, WORK_DIR, RAW_AI_BOUNDARY_DIR,
} from './paths.mjs';
import { assertWritable } from './guard.mjs';

export const AI_BASELINE_METHOD = 'ai-baseline/boundary-frames-5+material-visual-boundary-1';
const ALIAS_HOOK = path.join(EXPERIMENT_DIR, 'lib', 'alias-hook.mjs');
const PROBE = path.join(EXPERIMENT_DIR, 'lib', 'ai-baseline-probe.mjs');
const AUTO_FRAMES_FPS = 4;
const OUTPUT_FPS_ASSUMED = 25;
const MIN_OUTPUT_FRAMES = 13;
const MIN_RANGE_US = Math.ceil((MIN_OUTPUT_FRAMES * 1_000_000) / OUTPUT_FPS_ASSUMED);

export const PRODUCTION_DATA_DIR = path.join(
  process.env.APPDATA ?? '', 'LiveMixcut', 'data',
);

/**
 * 隔离数据根：用 SQLite 官方一致快照，绝不写生产。
 *
 * 直接 `copyFileSync` 主库 + `-wal` + `-shm` 得到的是不一致快照（`-shm` 是共享内存索引，
 * 复制它没有意义；`-wal` 与主库页可能来自不同时刻）。`VACUUM INTO` 会读一份一致读事务内的
 * 全部已提交页（含 WAL 内容）并写成新的独立数据库，产物本身不带 `-wal`/`-shm`。
 *
 * @returns {{ root: string, dataDir: string, sourceDb: string, snapshotMethod: 'vacuum_into' | 'missing_source', snapshotBytes: number | null }}
 */
export function isolatedDataRoot() {
  const root = path.join(WORK_DIR, 'ai-baseline-root');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const sourceDb = path.join(PRODUCTION_DATA_DIR, 'workbench.db');
  const target = path.join(dataDir, 'workbench.db');
  // 旧版产物可能带着复制来的 -wal/-shm；先全部清掉，避免旧快照被误当成本轮快照。
  for (const name of ['workbench.db', 'workbench.db-wal', 'workbench.db-shm']) {
    fs.rmSync(path.join(dataDir, name), { force: true });
  }
  if (!fs.existsSync(sourceDb)) {
    return { root, dataDir, sourceDb, snapshotMethod: 'missing_source', snapshotBytes: null };
  }
  const db = new Database(sourceDb, { readonly: true, fileMustExist: true });
  try {
    // 参数绑定而不是拼 SQL：目录里出现单引号也不会破坏语句。
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  return {
    root,
    dataDir,
    sourceDb,
    snapshotMethod: 'vacuum_into',
    snapshotBytes: fs.statSync(target).size,
  };
}

export function aiBaselinePath(sampleId) {
  return path.join(RAW_AI_BOUNDARY_DIR, `${sampleId}.json`);
}

/**
 * 从首轮联合边界推出可交付范围 + 状态。
 * @param {any} combined
 * @param {number} durationUs
 */
export function deriveAiRange(combined, durationUs) {
  if (!combined || typeof combined !== 'object') {
    return { status: 'missing_observation', reason: '视觉模型未返回首轮联合边界', range: null };
  }
  const startUs = Number(combined.start?.timeUs);
  const endUs = Number(combined.end?.timeUs);
  if (!Number.isFinite(startUs) || !Number.isFinite(endUs)) {
    return { status: 'invalid_observation', reason: '首轮联合边界的起止时间不是有限数值', range: null };
  }
  if (combined.continuous === false) {
    return {
      status: 'needs_manual',
      reason: '首轮判定中间存在明确不可用的整段，按 ADR-0009 只能标为待确认连续的有效片段',
      rawRangeUs: { inUs: startUs, outUs: endUs },
      range: null,
    };
  }
  const inOffsetUs = startUs <= 0 ? 1_000_000 : 0;
  const outOffsetUs = -1_000_000;
  const inUs = Math.min(durationUs, Math.max(0, Math.round(startUs + inOffsetUs)));
  const outUs = Math.max(inUs, Math.min(durationUs, Math.round(endUs + outOffsetUs)));
  const certainties = [combined.start?.certainty, combined.end?.certainty];
  const uncertainEnds = ['start', 'end'].filter((_, index) => certainties[index] !== 'clear');
  let status = 'complete';
  if (outUs - inUs < MIN_RANGE_US) status = 'needs_manual';
  else if (uncertainEnds.length > 0) status = 'needs_review';
  return {
    status,
    reason: status === 'complete' ? '首轮两端清晰，直接采用并套 ADR-0009 确定性偏移'
      : status === 'needs_review' ? `首轮 ${uncertainEnds.join('/')} 端不确定，需局部密集复核`
        : '套用偏移后不足 13 个完整 25fps 输出帧',
    rawRangeUs: { inUs: Math.round(startUs), outUs: Math.round(endUs) },
    offsetsUs: { inUs: inOffsetUs, outUs: outOffsetUs },
    range: { inUs, outUs },
    certainty: { start: combined.start?.certainty ?? null, end: combined.end?.certainty ?? null },
    reasons: { start: combined.start?.reason ?? null, end: combined.end?.reason ?? null },
    uncertainEnds,
  };
}

/**
 * 跑一条样本的 AI 基线（失败只返回缺测原因）。
 *
 * 用异步 `spawn` + 硬超时 + `taskkill /T /F`：`spawnSync` 的 `timeout` 在网络挂起时
 * 会被残留的 stdio 管道卡住，实测会把整批拖死，所以这里改成可控的子进程树强杀。
 * @param {{ sampleId: string, file: string, durationUs: number, providerId: string, model: string, timeboxMs?: number, force?: boolean, dataRoot: string }} input
 */
export async function runAiBaselineSample(input) {
  const target = assertWritable(aiBaselinePath(input.sampleId));
  if (!input.force && fs.existsSync(target)) {
    try {
      const payload = JSON.parse(fs.readFileSync(target, 'utf8'));
      // 缓存里也可能是失败结果：必须保持 ok=false，否则缺测会被静默吞掉。
      return payload?.ok
        ? { ok: true, reused: true, payload }
        : { ok: false, reused: true, status: payload?.status ?? 'failed', reason: payload?.reason ?? '缓存中的失败结果', payload };
    } catch {
      // 缓存损坏就重跑
    }
  }
  if (!fs.existsSync(ALIAS_HOOK) || !fs.existsSync(PROBE)) {
    return { ok: false, status: 'missing_probe', reason: '实验侧的 alias-hook.mjs / ai-baseline-probe.mjs 缺失' };
  }
  const cacheDir = path.join(WORK_DIR, 'ai-cache', input.sampleId);
  fs.mkdirSync(cacheDir, { recursive: true });
  const timeboxMs = input.timeboxMs ?? 240_000;
  const hardTimeoutMs = timeboxMs + 60_000;
  const startedAt = Date.now();

  const child = spawn(process.execPath, ['--import', pathToFileURL(ALIAS_HOOK).href, PROBE,
    input.sampleId, input.file, cacheDir, input.providerId, input.model, input.sampleId], {
    windowsHide: true,
    env: {
      ...process.env,
      // 生产代码优先读 LIVE_MIXCUT_DATA_ROOT；两个都设，父环境带了哪个都指向隔离目录。
      LIVE_MIXCUT_DATA_ROOT: input.dataRoot,
      CREATIVE_STUDIO_DATA_ROOT: input.dataRoot,
      OFFLINE_BENCHMARK_AI_TIMEBOX_MS: String(timeboxMs),
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });

  const exit = await new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // 强杀整棵子树：只 kill 父进程会留下 piped 句柄把等待拖死。
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
      resolve({ timedOut: true, code: null });
    }, hardTimeoutMs);
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut: false, code });
    });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut: false, code: null, error });
    });
  });

  const wallMs = Date.now() - startedAt;
  if (exit.timedOut) {
    return { ok: false, status: 'timeout', reason: `AI 基线单条超出 ${hardTimeoutMs}ms 硬超时，已强杀（整批继续）`, wallMs };
  }
  const line = stdout.split('\n').reverse().find(item => item.trim().startsWith('{'));
  let payload = null;
  if (line) {
    try {
      payload = JSON.parse(line);
    } catch {
      payload = null;
    }
  }
  if (!payload) {
    const tail = stderr.trim().split('\n').slice(-4).join(' | ');
    return { ok: false, status: 'no_result', reason: `子进程未返回 JSON（退出码 ${exit.code}）：${tail || '（无输出）'}`, wallMs };
  }
  const enriched = {
    ...payload,
    method: AI_BASELINE_METHOD,
    wallMs: payload.totalMs ?? wallMs,
    derived: payload.ok ? deriveAiRange(payload.combinedBoundary, Number(payload.durationUs) || input.durationUs) : null,
    productionConfigPath: PRODUCTION_CONFIG_YAML,
  };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(enriched, null, 2)}\n`, 'utf8');
  return { ok: Boolean(payload.ok), status: payload.status ?? 'unknown', payload: enriched };
}

/** 探测是否有已配置且支持画面理解的模型（只读），并回报生产代码实际解析到的数据根。 */
export function probeVisionModels(dataRoot) {
  const dataRootModule = pathToFileURL(path.join(EXPERIMENT_DIR, '..', '..', 'lib', 'data-root.ts')).href;
  const script = `
import { dataRoot } from ${JSON.stringify(dataRootModule)};
import { listVideoContentModels } from ${JSON.stringify(pathToFileURL(path.join(EXPERIMENT_DIR, '..', '..', 'lib', 'media-core', 'adapters', 'video-analysis.ts')).href)};
const resolvedDataRoot = dataRoot();
try { console.log(JSON.stringify({ ok: true, models: await listVideoContentModels(), resolvedDataRoot })); }
catch (error) { console.log(JSON.stringify({ ok: false, reason: error?.message ?? String(error), resolvedDataRoot })); }
`;
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(ALIAS_HOOK).href, '--input-type=module', '-e', script], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    timeout: 120_000,
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: dataRoot,
      CREATIVE_STUDIO_DATA_ROOT: dataRoot,
    },
  });
  const line = `${run.stdout ?? ''}`.split('\n').reverse().find(item => item.trim().startsWith('{'));
  if (!line) return { ok: false, reason: `模型探测未返回 JSON（退出码 ${run.status}）` };
  try {
    return JSON.parse(line);
  } catch {
    return { ok: false, reason: '模型探测输出不是合法 JSON' };
  }
}

export { AUTO_FRAMES_FPS };
