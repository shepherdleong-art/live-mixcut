#!/usr/bin/env node
/**
 * 收敛升级演练：在**隔离副本**上真实执行一次，再从单文件备份恢复一次。
 *
 * 用法：node scripts/live-mixcut-schema-restore-drill.mjs <源workbench.db> [工作目录]
 *
 * - 源库只读复制，绝不原地修改；
 * - 输出 `<工作目录>/data/workbench.db.pre-v2-lean.*.bak` 是本次升级的可恢复旧库；
 * - 从 `.bak` 复制到 `<工作目录>/restore/data/workbench.db` 并只读打开，读旧任务/批次/脚本；
 * - 报告写 `outputs/verification/05-schema-lean/drill.json`（不含任何密钥明文）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ensureBatchSchemaReady, readLiveMixcutAppliedVersions } from '../lib/live-mixcut/schema.ts';
import { schemaUpgradeRuntimePaths } from '../lib/schema-upgrade/runtime.ts';
import { inventoryDatabase } from './live-mixcut-schema-inventory.mjs';

const [, , sourceArgument, workArgument] = process.argv;
if (!sourceArgument) {
  console.error('用法: node scripts/live-mixcut-schema-restore-drill.mjs <源workbench.db> [工作目录]');
  process.exit(2);
}
const source = path.resolve(sourceArgument);
const work = path.resolve(workArgument ?? fs.mkdtempSync(path.join(os.tmpdir(), 't05-drill-')));
fs.mkdirSync(work, { recursive: true });
// 独占新的 data 目录，防止调用方误把在用数据根或上一次演练目录传进来。
fs.mkdirSync(path.join(work, 'data'));
const target = path.join(work, 'data', 'workbench.db');
const sourceDb = new Database(source, { readonly: true, fileMustExist: true });
try { await sourceDb.backup(target); } finally { sourceDb.close(); }

const report = { source, work, startedAt: new Date().toISOString() };
const beforeDb = new Database(target, { readonly: true });
try {
  report.before = {
    bytes: fs.statSync(target).size,
    totals: inventoryDatabase(beforeDb, { databaseFile: target }).totals,
    versions: (beforeDb.prepare(`SELECT version FROM live_mixcut_schema_migrations ORDER BY version`).all() ?? [])
      .map((row) => row.version),
    tasks: tableCount(beforeDb, 'live_mixcut_projects'),
    productions: tableCount(beforeDb, 'live_mixcut_productions'),
    scripts: tableCount(beforeDb, 'live_mixcut_scripts'),
    outputPlans: tableCount(beforeDb, 'live_mixcut_output_plans'),
    artifacts: tableCount(beforeDb, 'live_mixcut_artifacts'),
    assets: tableCount(beforeDb, 'live_mixcut_assets'),
    assetSources: tableCount(beforeDb, 'live_mixcut_asset_sources'),
    luts: tableCount(beforeDb, 'live_mixcut_luts'),
  };
} finally {
  beforeDb.close();
}

const db = new Database(target);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
const upgradeStarted = Date.now();
let readiness;
try {
  readiness = await ensureBatchSchemaReady({ db, backupRoot: schemaUpgradeRuntimePaths(work).backupRoot });
  report.upgrade = {
    state: readiness.state,
    code: readiness.state === 'compatibility_only' ? readiness.code : undefined,
    message: readiness.message,
    appliedVersions: readiness.appliedVersions,
    compaction: readiness.compaction,
    fileBackupPath: readiness.fileBackupPath,
    seconds: Math.round((Date.now() - upgradeStarted) / 100) / 10,
    versionsAfter: readLiveMixcutAppliedVersions(db),
    afterBytes: fs.statSync(target).size,
    after: {
      totals: inventoryDatabase(db).totals,
      tasks: tableCount(db, 'live_mixcut_projects'),
      assets: tableCount(db, 'live_mixcut_assets'),
      stageResults: tableCount(db, 'live_mixcut_stage_results'),
      lutCatalog: tableCount(db, 'live_mixcut_lut_catalog'),
      asrProviders: tableCount(db, 'live_mixcut_asr_providers'),
      templateLibraries: tableCount(db, 'live_mixcut_viral_template_libraries'),
      templateEntries: tableCount(db, 'live_mixcut_viral_template_entries'),
    },
    integrity: db.pragma('integrity_check'),
    foreignKeyViolations: db.pragma('foreign_key_check').length,
  };
} finally {
  db.close();
}

if (readiness?.state === 'ready' && readiness.fileBackupPath) {
  // 隔离恢复：把 `.bak` 当成新的 workbench.db 复制过去，只读读旧数据。
  const restoreRoot = path.join(work, 'restore');
  fs.mkdirSync(path.join(restoreRoot, 'data'), { recursive: true });
  const restoredPath = path.join(restoreRoot, 'data', 'workbench.db');
  fs.copyFileSync(readiness.fileBackupPath, restoredPath, fs.constants.COPYFILE_EXCL);
  const restored = new Database(restoredPath, { readonly: true, fileMustExist: true });
  try {
    const sample = restored.prepare(`SELECT id, name, productName FROM live_mixcut_projects ORDER BY createdAt LIMIT 1`).get();
    const sampleBatch = sample
      ? restored.prepare(`SELECT id, name, status FROM live_mixcut_productions WHERE projectId = ? LIMIT 1`).get(sample.id)
      : undefined;
    const sampleScript = restored.prepare(`SELECT id, title, length(bodyText) AS bodyLength FROM live_mixcut_scripts LIMIT 1`).get();
    report.restore = {
      backupBytes: fs.statSync(readiness.fileBackupPath).size,
      backupFile: path.basename(readiness.fileBackupPath),
      integrity: restored.pragma('integrity_check'),
      foreignKeyViolations: restored.pragma('foreign_key_check').length,
      tables: (restored.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .get()).n,
      tasks: tableCount(restored, 'live_mixcut_projects'),
      productions: tableCount(restored, 'live_mixcut_productions'),
      scripts: tableCount(restored, 'live_mixcut_scripts'),
      outputPlans: tableCount(restored, 'live_mixcut_output_plans'),
      artifacts: tableCount(restored, 'live_mixcut_artifacts'),
      luts: tableCount(restored, 'live_mixcut_luts'),
      sampleProject: sample ?? null,
      sampleBatch: sampleBatch ?? null,
      sampleScript: sampleScript ?? null,
    };
  } finally {
    restored.close();
  }
}

function tableCount(handle, table) {
  try {
    return handle.prepare(`SELECT count(*) AS n FROM ${JSON.stringify(table)}`).get().n;
  } catch {
    return null;
  }
}

report.finishedAt = new Date().toISOString();
const out = path.resolve('outputs/verification/05-schema-lean/drill.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({
  before: report.before.totals, after: report.upgrade.after.totals,
  state: report.upgrade.state, seconds: report.upgrade.seconds,
  versionsAfter: report.upgrade.versionsAfter,
  backup: report.restore?.backupFile, restoredTasks: report.restore?.tasks,
  restoredScripts: report.restore?.scripts,
}, null, 1));
if (!report.restore || report.restore.integrity[0]?.integrity_check !== 'ok' || report.restore.foreignKeyViolations) {
  process.exitCode = 1;
}
