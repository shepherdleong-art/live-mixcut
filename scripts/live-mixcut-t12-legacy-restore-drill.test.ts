/**
 * 工单 12 R14 回归：真实旧库（v17，含旧任务/批次/脚本）→ 生产收敛升级生成 .bak →
 * 从 .bak 还原到独立数据根 → 只读读回旧数据。
 *
 * 全程在临时隔离目录，不触碰 I:\LiveMixcutData 或任何在用数据根。
 * 使用生产 `ensureBatchSchemaReady`（由 scripts/live-mixcut-schema-restore-drill.mjs 驱动）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { buildLegacyLiveMixcutDatabase } from './fixtures/legacy-live-mixcut-schema.ts';

const evidence = path.resolve(process.env.T12_RESTORE_DRILL_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/restore-drill');
fs.mkdirSync(evidence, { recursive: true });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't12-legacy-restore-'));
try {
  const sourceRoot = path.join(root, 'source');
  fs.mkdirSync(path.join(sourceRoot, 'data'), { recursive: true });
  const sourceDb = path.join(sourceRoot, 'data', 'workbench.db');
  const legacy = new Database(sourceDb);
  try {
    const applied = buildLegacyLiveMixcutDatabase(legacy, 17);
    assert.deepEqual(applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
      'fixture is a genuine v17 legacy schema (not the current schema)');
    const stamp = '2026-12-08T08:00:00.000Z';
    legacy.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,batchId,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?)`).run('legacy-project', '旧任务·床头置物架', '床头置物架', 'legacy-export', 'legacy-batch', stamp, stamp);
    legacy.prepare(`INSERT INTO live_mixcut_productions (id,projectId,name,createdAt,updatedAt,status)
      VALUES (?,?,?,?,?,?)`).run('legacy-batch', 'legacy-project', '旧批次', stamp, stamp, 'ready');
    legacy.prepare(`INSERT INTO live_mixcut_scripts (id,projectId,sourceKind,sourceId,title,bodyText,sourceVersion,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('legacy-script', 'legacy-project', 'script_draft', 'draft-1',
        '旧脚本', '床头整齐不占地方。\n拿取顺手。', '1', stamp, stamp);
  } finally {
    legacy.close();
  }

  const work = path.join(root, 'drill-work');
  const drill = spawnSync(process.execPath,
    [path.resolve('scripts/live-mixcut-schema-restore-drill.mjs'), sourceDb, work],
    { encoding: 'utf8', timeout: 180_000 });
  assert.equal(drill.status, 0,
    `restore drill must exit 0 for a legacy DB (stderr=${drill.stderr}\nstdout=${drill.stdout})`);
  const reportPath = path.resolve('outputs/verification/05-schema-lean/drill.json');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  report.drillStdout = drill.stdout.trim().split('\n').slice(-20).join('\n');
  fs.writeFileSync(path.join(evidence, 'legacy-v17-restore-drill.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  assert.deepEqual(report.before.versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
    'drill copied the legacy v17 DB as-is before upgrading');
  assert.equal(report.before.tasks, 1);
  assert.equal(report.before.productions, 1);
  assert.equal(report.before.scripts, 1);
  assert.equal(report.upgrade.state, 'ready', `upgrade state: ${JSON.stringify(report.upgrade)}`);
  assert.ok(report.upgrade.fileBackupPath, 'legacy upgrade wrote a .bak file of the old DB');
  assert.ok(/\.bak$/.test(report.upgrade.fileBackupPath), `backup path ends with .bak: ${report.upgrade.fileBackupPath}`);
  assert.ok(report.upgrade.versionsAfter.length > 0, 'upgraded DB reports applied versions');
  assert.equal(report.upgrade.integrity[0]?.integrity_check, 'ok');
  assert.equal(report.upgrade.foreignKeyViolations, 0);

  assert.ok(report.restore, 'restore section present after legacy upgrade');
  assert.equal(report.restore.integrity[0]?.integrity_check, 'ok', 'restored old DB passes integrity_check');
  assert.equal(report.restore.foreignKeyViolations, 0, 'restored old DB has no FK violations');
  assert.equal(report.restore.tasks, 1, 'restored old DB still contains the old task');
  assert.equal(report.restore.productions, 1, 'restored old DB still contains the old batch');
  assert.equal(report.restore.scripts, 1, 'restored old DB still contains the old script');
  assert.equal(report.restore.sampleProject?.id, 'legacy-project');
  assert.equal(report.restore.sampleProject?.name, '旧任务·床头置物架');
  assert.equal(report.restore.sampleProject?.productName, '床头置物架');
  assert.equal(report.restore.sampleBatch?.id, 'legacy-batch');
  assert.equal(report.restore.sampleBatch?.name, '旧批次');
  assert.equal(report.restore.sampleScript?.id, 'legacy-script');
  assert.equal(report.restore.sampleScript?.title, '旧脚本');
  assert.equal(report.restore.sampleScript?.bodyLength, '床头整齐不占地方。\n拿取顺手。'.length,
    'restored old script body bytes/chars read back intact');
  assert.ok(fs.existsSync(path.join(work, 'data', 'workbench.db')), 'upgraded work DB exists');
  assert.ok(fs.existsSync(path.join(work, 'restore', 'data', 'workbench.db')), 'restored old DB exists in isolated restore root');

  // 还原出的就是旧库（仍带旧迁移历史，未被就地升级），作为演练产物独立可读。
  const restored = new Database(path.join(work, 'restore', 'data', 'workbench.db'), { readonly: true, fileMustExist: true });
  try {
    const restoredVersions = (restored.prepare('SELECT version FROM live_mixcut_schema_migrations ORDER BY version')
      .all() as Array<{ version: number }>).map(row => row.version);
    assert.deepEqual(restoredVersions, report.before.versions, 'restored .bak is the untouched old schema version set');
    const restoredProjects = restored.prepare('SELECT count(*) AS n FROM live_mixcut_projects').get() as { n: number };
    assert.equal(restoredProjects.n, 1);
  } finally {
    restored.close();
  }

  console.log('PASS legacy v17 DB -> production upgrade with .bak -> restore -> read back old task/batch/script', JSON.stringify({
    beforeVersions: report.before.versions.at(-1), state: report.upgrade.state,
    backup: path.basename(String(report.upgrade.fileBackupPath)),
    restored: { tasks: report.restore.tasks, productions: report.restore.productions, scripts: report.restore.scripts,
      project: report.restore.sampleProject?.name, script: report.restore.sampleScript?.title },
  }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
