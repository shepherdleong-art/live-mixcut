/**
 * 实拍混剪收敛升级验收（替换旧的「v13→v24 逐版本追加」用例）：
 *
 * 1. 覆盖 v1–v24 全部来源版本：按版本造旧库 → 收敛 → 版本表 `{1}`、精简结构齐全、
 *    旧任务清空、保留资产逐行一致、`.bak` 能独立读到旧任务；
 * 2. 收敛后的对象集合与全新安装逐字一致（表/视图/触发器/索引名字全等）；
 * 3. 重复启动不重复备份；备份失败/空间不足/中途失败都不得破坏旧库；
 * 4. 失败后可以用同一路径重试并成功（中断重启）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import {
  buildLegacyLiveMixcutDatabase,
  LEGACY_SCHEMA_MAX_VERSION,
} from './fixtures/legacy-live-mixcut-schema.ts';
import {
  classifyMigrationHistory,
  ensureBatchSchemaReady,
  readLiveMixcutAppliedVersions,
} from '../lib/live-mixcut/schema.ts';
import { checkBatchProductionReadiness } from '../lib/live-mixcut/readiness.ts';
import { readSchemaUpgradeAudit } from '../lib/schema-upgrade/audit.ts';
import { schemaUpgradeRuntimePaths } from '../lib/schema-upgrade/runtime.ts';
import {
  DROPPED_LEGACY_TABLES,
  LEGACY_LUT_TABLE,
  LUT_CATALOG_TABLE,
  MERGED_RESULT_TABLE,
  MERGED_RESULT_TABLES,
  PRESERVED_LIVE_MIXCUT_TABLES,
  SUPERSEDED_LEGACY_TABLES,
  applyLegacyCompaction,
} from '../lib/live-mixcut/legacy-compaction.ts';
import { LIVE_MIXCUT_SCHEMA_V1_SQL } from '../lib/live-mixcut/schema-v1-sql.ts';

const roots: string[] = [];
const BACKUP_NAME_PATTERN = /^workbench\.db\.pre-v2-lean\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d+)?\.bak$/;

function makeRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

function objectNames(db: Database.Database): string[] {
  return (db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string }>).map((row) => `${row.type}:${row.name}`);
}

function tableNames(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>).map((row) => row.name);
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function countRows(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${JSON.stringify(table)}`).get() as { n: number }).n;
}

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>)
    .map((row) => row.name);
}

/** 按来源版本「只写这个版本已经存在的列」，等价于真实旧库升级时的列探测。 */
function insertRow(db: Database.Database, table: string, values: Record<string, unknown>): void {
  if (!tableExists(db, table)) return;
  const available = new Set(columnsOf(db, table));
  const entries = Object.entries(values).filter(([column]) => available.has(column));
  db.prepare(`INSERT INTO ${JSON.stringify(table)} (${entries.map(([column]) => column).join(',')})
    VALUES (${entries.map(() => '?').join(',')})`).run(...entries.map(([, value]) => value));
}

const stamp = '2026-12-08T08:00:00.000Z';

function seedLegacy(db: Database.Database): void {
  insertRow(db, 'live_mixcut_projects', {
    id: 'task-old', name: '旧任务', productName: '旧产品', exportDirName: 'export-old',
    createdAt: stamp, updatedAt: stamp,
  });
  insertRow(db, 'live_mixcut_productions', {
    id: 'batch-old', projectId: 'task-old', name: '旧批次', createdAt: stamp, updatedAt: stamp,
    status: 'draft', progressJson: '{}',
  });
  insertRow(db, 'live_mixcut_asr_providers', {
    id: 'asr-test-1', name: '测试原声识别', type: 'volc-flash-asr', baseUrl: 'https://example.invalid/asr',
    apiKey: '', keyEnv: 'ASR_KEY', resourceId: 'volc.seedasr.auc', model: 'bigmodel', enabled: 1,
    isBuiltin: 0, createdAt: stamp, updatedAt: stamp,
  });
  insertRow(db, 'live_mixcut_viral_template_libraries', {
    id: 'lib-1', revision: 1, sourceFilename: '模板.xlsx', sourceFingerprint: 'sha256:lib',
    reportJson: '{"ok":true}', importedAt: stamp,
  });
  insertRow(db, 'live_mixcut_viral_template_entries', {
    id: 'entry-1', libraryId: 'lib-1', sourceRow: 2, sourceTemplateId: 'T-1', status: 'usable',
    disabled: 1, createdAt: stamp, scriptCode: 'S-1',
  });
  insertRow(db, LEGACY_LUT_TABLE, {
    id: 'lut-old', projectId: 'task-old', contentFingerprint: 'sha256:lut-content',
    displayName: '暖色胶片.cube', relativePath: 'storage/luts/task-old/lut-content.cube',
    fileSizeBytes: 2048, verifiedAt: stamp, status: 'active', createdAt: stamp, updatedAt: stamp,
  });
}

interface LegacySnapshot {
  tableCount: number;
  projects: number;
  asr: number;
  libraries: number;
  entries: number;
  luts: number;
  /** v11 才加 scriptCode：来源没有这一列时按 null 记，收敛后应保持默认值。 */
  entryScriptCode: string | null;
}

function snapshot(db: Database.Database): LegacySnapshot {
  const rows = (table: string): number => (tableExists(db, table) ? countRows(db, table) : 0);
  const entryColumns = tableExists(db, 'live_mixcut_viral_template_entries')
    ? columnsOf(db, 'live_mixcut_viral_template_entries') : [];
  const entryScriptCode = entryColumns.includes('scriptCode') && rows('live_mixcut_viral_template_entries') > 0
    ? (db.prepare('SELECT scriptCode FROM live_mixcut_viral_template_entries WHERE id = ?').get('entry-1') as
      { scriptCode: string } | undefined)?.scriptCode ?? null
    : null;
  return {
    tableCount: tableNames(db).length,
    projects: rows('live_mixcut_projects'),
    asr: rows('live_mixcut_asr_providers'),
    libraries: rows('live_mixcut_viral_template_libraries'),
    entries: rows('live_mixcut_viral_template_entries'),
    luts: rows(LEGACY_LUT_TABLE),
    entryScriptCode,
  };
}

function assertCompactStructure(db: Database.Database): void {
  const tables = tableNames(db);
  assert.ok(tables.includes(MERGED_RESULT_TABLE), '必须存在合并后的阶段结果表');
  assert.ok(tables.includes(LUT_CATALOG_TABLE), '必须存在应用级 LUT 资产表');
  for (const obsolete of [...MERGED_RESULT_TABLES, ...DROPPED_LEGACY_TABLES, ...SUPERSEDED_LEGACY_TABLES, LEGACY_LUT_TABLE]) {
    assert.equal(tables.includes(obsolete), false, `旧表必须删除：${obsolete}`);
  }
}

function assertNoLegacyTaskData(db: Database.Database): void {
  assert.equal(countRows(db, 'live_mixcut_projects'), 0, '新库必须没有任务');
  assert.equal(countRows(db, 'live_mixcut_productions'), 0);
  assert.equal(countRows(db, 'live_mixcut_output_plans'), 0);
  assert.equal(countRows(db, 'live_mixcut_scripts'), 0);
  assert.equal(countRows(db, MERGED_RESULT_TABLE), 0);
}

function openBackup(file: string): Database.Database {
  return new Database(file, { readonly: true, fileMustExist: true });
}

let checkedVersions = 0;
let referenceObjects: string[] | null = null;

for (let version = 1; version <= LEGACY_SCHEMA_MAX_VERSION; version++) {
  const root = makeRoot(`t05-compact-v${version}-`);
  const file = path.join(root, 'data', 'workbench.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  try {
    const applied = buildLegacyLiveMixcutDatabase(db, version);
    assert.deepEqual(applied.at(-1), version);
    seedLegacy(db);
    const before = snapshot(db);
    const paths = schemaUpgradeRuntimePaths(root);

    const readiness = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(readiness.state, 'ready', `v${version} 必须完成收敛`);
    assert.deepEqual(readiness.appliedVersions, [1]);
    if (readiness.state !== 'ready') continue;
    assert.ok(readiness.fileBackupPath, '收敛必须产生单文件备份');
    assert.match(path.basename(readiness.fileBackupPath), BACKUP_NAME_PATTERN);
    assert.equal(path.dirname(readiness.fileBackupPath), path.join(root, 'data'), '单文件备份必须与库同目录');
    assert.ok(fs.existsSync(readiness.fileBackupPath));
    assert.deepEqual(readiness.compaction?.tasksBefore, before.projects);

    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1], '版本表必须重置为 {1}');
    assert.deepEqual(db.pragma('foreign_key_check'), [], '收敛后外键检查必须为空');
    assert.deepEqual(db.pragma('integrity_check'), [{ integrity_check: 'ok' }]);
    assertCompactStructure(db);
    assertNoLegacyTaskData(db);

    // 保留资产逐行一致；v1 来源没有内置 ASR 行，收敛后补上默认配置（1 行）。
    assert.equal(countRows(db, 'live_mixcut_asr_providers'), Math.max(before.asr, 1), `v${version} ASR 行数`);
    assert.equal(countRows(db, 'live_mixcut_viral_template_libraries'), before.libraries);
    assert.equal(countRows(db, 'live_mixcut_viral_template_entries'), before.entries);
    if (before.asr > 0) {
      const asr = db.prepare('SELECT * FROM live_mixcut_asr_providers WHERE id = ?').get('asr-test-1') as
        Record<string, unknown>;
      assert.equal(asr.keyEnv, 'ASR_KEY');
      assert.equal(asr.resourceId, 'volc.seedasr.auc');
      assert.equal(asr.model, 'bigmodel');
    }
    if (before.entries > 0) {
      const entry = db.prepare('SELECT * FROM live_mixcut_viral_template_entries WHERE id = ?').get('entry-1') as
        Record<string, unknown>;
      assert.equal(entry.disabled, 1, '用户停用状态必须保留');
      assert.equal(entry.sourceRow, 2);
      if (before.entryScriptCode !== null) assert.equal(entry.scriptCode, before.entryScriptCode);
    }
    if (before.luts > 0) {
      const lut = db.prepare(`SELECT * FROM ${LUT_CATALOG_TABLE} WHERE contentFingerprint = ?`).get('sha256:lut-content') as
        Record<string, unknown>;
      assert.ok(lut, '自定义 LUT 必须迁入应用级资产表');
      assert.equal(lut.displayName, '暖色胶片.cube');
      assert.equal(lut.relativePath, 'storage/luts/task-old/lut-content.cube');
      assert.equal(lut.status, 'active');
      assert.equal(columnsOf(db, LUT_CATALOG_TABLE).includes('projectId'), false, 'LUT 不再从属于任务');
    }

    // `.bak` 能脱离工作台读到旧任务与保留资产
    const backupDb = openBackup(readiness.fileBackupPath);
    try {
      assert.deepEqual(backupDb.pragma('integrity_check'), [{ integrity_check: 'ok' }]);
      assert.equal(countRows(backupDb, 'live_mixcut_projects'), before.projects, '备份必须保留旧任务');
      assert.equal(
        (backupDb.prepare('SELECT name FROM live_mixcut_projects WHERE id = ?').get('task-old') as { name: string }).name,
        '旧任务',
      );
      if (before.asr > 0) {
        assert.equal(countRows(backupDb, 'live_mixcut_asr_providers'), before.asr, '备份必须保留 ASR 配置');
      }
      if (before.entries > 0) {
        assert.equal(countRows(backupDb, 'live_mixcut_viral_template_entries'), before.entries, '备份必须保留模板条目');
      }
      assert.equal(tableNames(backupDb).length, before.tableCount, '备份表数必须等于升级前');
    } finally {
      backupDb.close();
    }

    // 与全新安装的对象集合逐字一致
    const fresh = new Database(':memory:');
    try {
      const freshReadiness = await ensureBatchSchemaReady({ db: fresh, backupRoot: path.join(root, 'fresh-backups') });
      assert.equal(freshReadiness.state, 'ready');
      const freshObjects = objectNames(fresh);
      if (!referenceObjects) referenceObjects = freshObjects;
      assert.deepEqual(freshObjects, referenceObjects, '所有版本的收敛结果必须与全新安装一致');
      assert.deepEqual(objectNames(db), freshObjects, `v${version} 收敛结果必须与全新安装一致`);
      const viewSql = "SELECT name, sql FROM sqlite_master WHERE type='view' ORDER BY name";
      assert.deepEqual(db.prepare(viewSql).all(), fresh.prepare(viewSql).all(), `v${version} 视图定义必须与新库一致`);
    } finally {
      fresh.close();
    }

    // 重复启动：current，不再生成第二个 .bak
    const baksBefore = fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak'));
    const repeated = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(repeated.state, 'current');
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1]);
    assert.equal(fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length, baksBefore.length,
      '重复启动不得重复备份');
    checkedVersions += 1;
  } finally {
    db.close();
  }
}

assert.equal(checkedVersions, LEGACY_SCHEMA_MAX_VERSION);

// ---------- 全新安装：不需要旧库备份 ----------
{
  const root = makeRoot('t05-compact-fresh-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  db.pragma('journal_mode = WAL');
  try {
    const paths = schemaUpgradeRuntimePaths(root);
    const readiness = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(readiness.state, 'ready');
    assert.deepEqual(readiness.appliedVersions, [1]);
    assert.equal(readiness.fileBackupPath, undefined, '全新安装没有旧库可备份');
    const readOwner = () => (db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='live_mixcut_formula_speech_owner'")
      .get() as { sql: string }).sql;
    const currentOwner = readOwner();
    assert.match(currentOwner, /lineGaps/);
    const previousOwner = currentOwner.replace(/AND \(\s*json_extract\(x\.resultJson,'\$\.status'\)='selected'[\s\S]*?\n +AND a\.id=/,
      "AND json_extract(x.resultJson,'$.status')='selected'\n            AND a.id=");
    assert.doesNotMatch(previousOwner, /lineGaps/);
    db.exec('DROP TRIGGER live_mixcut_formula_speech_owner');
    db.exec(previousOwner);
    seedLiveMixcutProjects({ db }, ['keep-on-reopen']);
    assert.equal((await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot })).state, 'current');
    assert.equal(readOwner(), currentOwner, '重开精简库时只修复旧原声归属条件');
    assert.ok(db.prepare("SELECT 1 FROM live_mixcut_projects WHERE id='keep-on-reopen'").get());
    const version = db.pragma('schema_version', { simple: true });
    await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(db.pragma('schema_version', { simple: true }), version, '重复启动不再重建触发器');
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1]);
    assertCompactStructure(db);
    assert.equal(fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length, 0);
    assert.ok(!fs.existsSync(paths.backupRoot) || fs.readdirSync(paths.backupRoot).length === 0);
  } finally {
    db.close();
  }
}

// ---------- v1 旧库缺后来追加的选题计划表：集中 schema 兼容补建（不在业务 store） ----------
{
  const root = makeRoot('t05-v1-compat-');
  const dbPath = path.join(root, 'data', 'workbench.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    const paths = schemaUpgradeRuntimePaths(root);
    const first = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(first.state, 'ready');
    seedLiveMixcutProjects({ db }, ['v1-compat-keep']);
    db.exec('DROP TABLE live_mixcut_viral_topic_plans');
    assert.equal(tableExists(db, 'live_mixcut_viral_topic_plans'), false);
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1], '模拟旧 v1 库：版本记录仍是 {1}、核心锚点齐备');
    const backupsBefore = fs.readdirSync(path.join(root, 'data')).filter(name => name.endsWith('.bak')).length;

    // ensureBatchSchemaReady 判定为 current 后，由集中兼容层在返回前补建；不新增迁移版本、不备份、不改数据。
    const reopened = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(reopened.state, 'current');
    assert.equal(tableExists(db, 'live_mixcut_viral_topic_plans'), true);
    assert.ok(db.prepare("SELECT 1 FROM live_mixcut_projects WHERE id='v1-compat-keep'").get(), '旧库已有数据保留');
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1], '兼容补建不改版本历史');
    assert.equal(fs.readdirSync(path.join(root, 'data')).filter(name => name.endsWith('.bak')).length, backupsBefore, 'current 兼容补建不生成 .bak');

    // 与全新安装逐字同结构（表/索引/触发器/视图与 SQL 文本）。
    const fresh = new Database(':memory:');
    try {
      assert.equal((await ensureBatchSchemaReady({ db: fresh, backupRoot: path.join(root, 'fresh-backups') })).state, 'ready');
      const schemaSql = (target: Database.Database) => target.prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
      assert.deepEqual(schemaSql(fresh), schemaSql(db), '缺表 v1 库经集中补建后与 fresh 结构一致');
    } finally {
      fresh.close();
    }

    // 幂等：再次打开不重建/不改结构、不写备份。
    const schemaVersion = db.pragma('schema_version', { simple: true });
    const repeated = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(repeated.state, 'current');
    assert.equal(db.pragma('schema_version', { simple: true }), schemaVersion);
    assert.equal(fs.readdirSync(path.join(root, 'data')).filter(name => name.endsWith('.bak')).length, backupsBefore);
  } finally {
    db.close();
  }
}

// ---------- 门禁：锁 + 审计 + 备份事件 ----------
{
  const root = makeRoot('t05-compact-gate-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  db.pragma('journal_mode = WAL');
  try {
    buildLegacyLiveMixcutDatabase(db, 24);
    seedLegacy(db);
    const paths = schemaUpgradeRuntimePaths(root);
    const readiness = await checkBatchProductionReadiness({ db, ...paths });
    assert.equal(readiness.available, true);
    assert.equal(readiness.schemaState, 'ready');
    const records = await readSchemaUpgradeAudit(paths.auditFilePath);
    const events = records.map((record) => record.event);
    assert.ok(events.includes('started'));
    assert.ok(events.includes('backup_completed'));
    assert.ok(events.includes('backup_file_published'), '审计必须记录单文件备份');
    assert.ok(events.includes('validation_completed'));
    assert.ok(events.includes('finished'));
    const published = records.find((record) => record.event === 'backup_file_published');
    assert.match(String(published?.details?.fileBackup?.fileName), BACKUP_NAME_PATTERN);
    assert.equal(records.some((record) => record.event === 'interrupted_recovered'), false);
  } finally {
    db.close();
  }
}

// ---------- 备份失败：旧库保持可用 ----------
{
  const root = makeRoot('t05-compact-backupfail-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  db.pragma('journal_mode = WAL');
  try {
    buildLegacyLiveMixcutDatabase(db, 24);
    seedLegacy(db);
    const before = snapshot(db);
    const readiness = await ensureBatchSchemaReady({
      db,
      backupRoot: schemaUpgradeRuntimePaths(root).backupRoot,
      diskSpaceProbe: async () => { throw new Error('statfs unavailable'); },
    });
    assert.equal(readiness.state, 'compatibility_only');
    if (readiness.state !== 'compatibility_only') throw new Error('unreachable');
    assert.equal(readiness.code, 'backup_failed');
    // 旧库必须原样可用
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    assert.equal(countRows(db, 'live_mixcut_projects'), before.projects);
    assert.equal(tableNames(db).length, before.tableCount);
    assert.equal(tableExists(db, LEGACY_LUT_TABLE), true);
    assert.equal(fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length, 0);

    // 空间不足同样是 compatibility_only，且不动旧库
    const noSpace = await ensureBatchSchemaReady({
      db,
      backupRoot: schemaUpgradeRuntimePaths(root).backupRoot,
      diskSpaceProbe: async () => 0,
    });
    assert.equal(noSpace.state, 'compatibility_only');
    if (noSpace.state === 'compatibility_only') assert.equal(noSpace.code, 'insufficient_disk_space');
    assert.equal(countRows(db, 'live_mixcut_projects'), before.projects);
  } finally {
    db.close();
  }
}

// ---------- 收敛中途失败：整体回滚，重试可成功 ----------
{
  const root = makeRoot('t05-compact-interrupted-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  db.pragma('journal_mode = WAL');
  try {
    buildLegacyLiveMixcutDatabase(db, 24);
    seedLegacy(db);
    const before = snapshot(db);
    const paths = schemaUpgradeRuntimePaths(root);
    // 造一条坏 LUT（受管路径为空），让资产搬移失败（等价于升级中途断电/被杀）。
    insertRow(db, LEGACY_LUT_TABLE, {
      id: 'lut-broken', projectId: 'task-old', contentFingerprint: 'sha256:broken',
      displayName: '坏记录', relativePath: '', fileSizeBytes: 1, verifiedAt: stamp,
      status: 'active', createdAt: stamp, updatedAt: stamp,
    });
    const failed = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(failed.state, 'compatibility_only');
    if (failed.state === 'compatibility_only') assert.equal(failed.code, 'legacy_import_failed');
    // 事务整体回滚：旧表、旧任务、旧版本记录都还在
    assert.equal(tableExists(db, LEGACY_LUT_TABLE), true);
    assert.equal(tableExists(db, MERGED_RESULT_TABLE), false, '建表也必须回滚');
    assert.equal(countRows(db, 'live_mixcut_projects'), before.projects);
    assert.equal(readLiveMixcutAppliedVersions(db).length, 24);
    assert.ok(failed.state === 'compatibility_only' && failed.fileBackupPath, '失败也要留下可恢复备份');

    // 修复后重启：同一条路径重试成功，不产生第二份旧库单文件
    db.prepare(`DELETE FROM ${LEGACY_LUT_TABLE} WHERE id = ?`).run('lut-broken');
    const retried = await ensureBatchSchemaReady({ db, backupRoot: paths.backupRoot });
    assert.equal(retried.state, 'ready');
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1]);
    assertCompactStructure(db);
    assert.equal(countRows(db, LUT_CATALOG_TABLE), before.luts);
    const baks = fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak'));
    assert.equal(baks.length, 2, '失败与重试各留一份旧库备份，互不覆盖');
    assert.equal(new Set(baks).size, baks.length);
  } finally {
    db.close();
  }
}

// ---------- 版本历史异常 ----------
{
  const root = makeRoot('t05-compact-history-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  db.pragma('journal_mode = WAL');
  try {
    buildLegacyLiveMixcutDatabase(db, 3);
    db.prepare('INSERT INTO live_mixcut_schema_migrations (version, appliedAt) VALUES (?, ?)').run(25, stamp);
    assert.deepEqual(classifyMigrationHistory(db), { kind: 'invalid', code: 'schema_too_new' });
    const readiness = await ensureBatchSchemaReady({ db, backupRoot: schemaUpgradeRuntimePaths(root).backupRoot });
    assert.equal(readiness.state, 'compatibility_only');
    if (readiness.state === 'compatibility_only') assert.equal(readiness.code, 'schema_too_new');
    db.prepare('DELETE FROM live_mixcut_schema_migrations WHERE version = 25').run();
    db.prepare('DELETE FROM live_mixcut_schema_migrations WHERE version = 2').run();
    assert.deepEqual(classifyMigrationHistory(db), { kind: 'invalid', code: 'schema_history_invalid' });
  } finally {
    db.close();
  }
}

// 新版库结构或版本记录不全，必须停止升级并保留当前任务。
{
  const root = makeRoot('t05-partial-lean-');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  const options = { db, backupRoot: schemaUpgradeRuntimePaths(root).backupRoot };
  try {
    assert.equal((await ensureBatchSchemaReady(options)).state, 'ready');
    seedLegacy(db);
    db.exec('DROP TABLE live_mixcut_lut_catalog');
    for (const history of ['recorded', 'missing']) {
      if (history === 'missing') db.exec('DELETE FROM live_mixcut_schema_migrations');
      const result = await ensureBatchSchemaReady(options);
      assert.equal(result.state, 'compatibility_only');
      assert.equal(countRows(db, 'live_mixcut_projects'), 1, '不完整的新版库必须保留当前任务');
    }
  } finally { db.close(); }
}

{
  const root = makeRoot('t05-concurrent-write-');
  const file = path.join(root, 'data', 'workbench.db');
  const db = new Database(file);
  const writer = new Database(file);
  const options = { db, backupRoot: schemaUpgradeRuntimePaths(root).backupRoot };
  try {
    buildLegacyLiveMixcutDatabase(db, 24);
    seedLegacy(db);
    // 模拟升级过程中另一个窗口保存配置，即使行数相同，也不能拿旧快照覆盖这次编辑。
    let wrote = false;
    const first = await ensureBatchSchemaReady({ ...options, diskSpaceProbe: async () => {
      if (!wrote) {
        writer.prepare("UPDATE live_mixcut_asr_providers SET name='更新的配置' WHERE id='asr-test-1'").run();
        wrote = true;
      }
      return Number.MAX_SAFE_INTEGER;
    } });
    assert.equal(first.state, 'compatibility_only');
    assert.equal(countRows(db, 'live_mixcut_projects'), 1);
    db.prepare("DELETE FROM live_mixcut_asr_providers WHERE id='volc-flash-asr'").run();
    assert.equal((await ensureBatchSchemaReady(options)).state, 'ready');
    assert.deepEqual(db.prepare('SELECT name FROM live_mixcut_asr_providers').all(), [{ name: '更新的配置' }]);
  } finally { writer.close(); db.close(); }
}

// 保留资产白名单与收敛表清单必须自洽。
assert.deepEqual(
  PRESERVED_LIVE_MIXCUT_TABLES,
  ['live_mixcut_asr_providers', 'live_mixcut_viral_template_libraries', 'live_mixcut_viral_template_entries'],
  '除这三张表外，实拍混剪的旧数据都只留在 .bak 里；LUT 单独迁入应用级资产表',
);

// ---------- 资产回填 fail closed：旧列在精简结构里不存在时不得静默丢数据 ----------
{
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE live_mixcut_asr_providers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, legacyRenamedColumn TEXT)`);
    db.prepare('INSERT INTO live_mixcut_asr_providers (id, name, legacyRenamedColumn) VALUES (?, ?, ?)')
      .run('asr-old', '旧原声', '旧列值');
    assert.throws(
      () => applyLegacyCompaction(db, {
        existingTables: ['live_mixcut_asr_providers'],
        tablesToDrop: ['live_mixcut_asr_providers'],
        preserved: [{
          table: 'live_mixcut_asr_providers',
          // 旧列在新结构里被改名/删除：行数仍能对上，但数据会丢，必须报错。
          columns: ['id', 'name', 'legacyRenamedColumn'],
          rows: [{ id: 'asr-old', name: '旧原声', legacyRenamedColumn: '旧列值' }],
        }],
        lutRows: [],
      }, LIVE_MIXCUT_SCHEMA_V1_SQL),
      /资产表 live_mixcut_asr_providers 缺少旧列：legacyRenamedColumn/,
      '旧列没有目标列时必须 fail closed，不能过滤掉列后继续',
    );
  } finally {
    db.close();
  }
}

for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
console.log(`schema 收敛: v1–v${LEGACY_SCHEMA_MAX_VERSION} 来源、备份恢复、失败回滚、重复启动与全新安装通过`);
