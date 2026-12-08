/**
 * 四组串行跑批编排。
 *
 * 为什么串行：`material-notes.ts` 有 DB 级约束「同一 providerId 同时最多 2 个 running 批」，
 * 而且四组共用同一个隔离库；串行既满足约束，也让「整批实际等待」口径干净。
 *
 * 用法：node experiments/t03-dual-model-benchmark/run.mjs [--only luna-individual,luna-grid]
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GROUPS, OUTPUT_DIR, RAW_DIR, rawGroupPath } from './lib/paths.mjs';

const EXPERIMENT_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const REPO_ROOT = path.resolve(EXPERIMENT_DIR, '..', '..');
const HOOK = path.join(REPO_ROOT, 'experiments', 'offline-benchmark', 'lib', 'alias-hook.mjs');
const CHILD = path.join(EXPERIMENT_DIR, 'run-group.mjs');

const onlyArg = process.argv.findIndex(arg => arg === '--only');
const only = onlyArg >= 0 ? String(process.argv[onlyArg + 1] ?? '').split(',').filter(Boolean) : null;
const groups = GROUPS.filter(group => !only || only.includes(group.id));

fs.mkdirSync(RAW_DIR, { recursive: true });
const summary = [];
for (const group of groups) {
  if (fs.existsSync(rawGroupPath(group.id))) {
    console.log(`[run] ${group.id} 已有结果，跳过（如需重跑先删除 ${rawGroupPath(group.id)}）`);
    continue;
  }
  console.log(`[run] ===== ${group.id}（${group.providerLabel} × ${group.analysisMode}）=====`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, ['--import', pathToFileURL(HOOK).href, CHILD, group.id], {
    cwd: REPO_ROOT, windowsHide: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { stderr += chunk; process.stderr.write(chunk); });
  const code = await new Promise(resolve => child.on('close', resolve));
  const wallMs = Date.now() - startedAt;
  fs.writeFileSync(path.join(RAW_DIR, `${group.id}.log`), `${stdout}\n--- stderr ---\n${stderr}`, 'utf8');
  summary.push({ groupId: group.id, exitCode: code, wallMs });
  console.log(`[run] ${group.id} 结束：exit=${code} wall=${wallMs}ms`);
  if (code !== 0) console.log(`[run] 该组退出码非 0，后续组继续（缺测会写进报告）`);
}
fs.writeFileSync(path.join(OUTPUT_DIR, 'run-summary.json'), `${JSON.stringify({ schema: 't03-run-summary/1',
  finishedAt: new Date().toISOString(), groups: summary }, null, 2)}\n`, 'utf8');
console.log(JSON.stringify(summary));
