/**
 * 旧库收敛（v1–v24 → 精简 v1）的资产搬移与旧结构清理。
 *
 * 设计要点（见 docs/adr/0012）：
 * - **先备份、后收敛**：`.bak` 必须能独立打开并读到旧任务，才允许改动现库；
 * - **资产先读进内存**：供应商、爆文模板库、自定义 LUT 是唯一要保留的数据；
 * - **整域重建**：除迁移记录表外，实拍混剪的旧表全部 DROP，再按精简 v1 重新建。
 *   这样不管来源是 v1 还是 v24（含 v18 重建、v24 删除、v11/v23 加列），收敛结果
 *   都与全新安装**逐字一致**，不需要为每个版本写形状兼容分支；
 * - **只搬白名单资产**：旧任务/脚本/编排/成片/分析缓存不迁移，只留在 `.bak` 里；
 * - **单事务**：调用方把「DROP + 建 v1 + 倒资产 + 重置版本」放进一个事务，失败整体回滚。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { dataRoot } from '../data-root.ts';
import { assertNoStorageSymlink } from '../media-core/storage-path.ts';
import { computeFingerprintFromBuffer, fingerprintsEqual } from './fingerprint.ts';

/** 合并后的阶段结果表：stageId 是全局唯一 UUID，所以 11 张同形表可以安全合一。 */
export const MERGED_RESULT_TABLE = 'live_mixcut_stage_results';

/** 被合并掉的 11 张同形结果表（`stageId, resultJson, createdAt`）。 */
export const MERGED_RESULT_TABLES = [
  'live_mixcut_formula_selection_results',
  'live_mixcut_formula_speech_results',
  'live_mixcut_formula_audio_mapping_results',
  'live_mixcut_formula_narration_results',
  'live_mixcut_formula_timeline_results',
  'live_mixcut_formula_judgment_results',
  'live_mixcut_formula_voice_results',
  'live_mixcut_formula_voice_narration_results',
  'live_mixcut_formula_execution_results',
  'live_mixcut_formula_schedule_results',
  'live_mixcut_formula_schedule_execution_results',
] as const;

/** 零代码引用的死表（仍可能在 v1–v24 旧库里存在）。 */
export const DROPPED_LEGACY_TABLES = [
  'live_mixcut_viral_script_edits',
  'live_mixcut_asset_analysis_requests',
] as const;

/** v24 已删、但更早来源库里还存在的表。 */
export const SUPERSEDED_LEGACY_TABLES = [
  'live_mixcut_proxy_requests',
  'live_mixcut_proxy_cache_items',
  'live_mixcut_semantic_matrices',
] as const;

/** 自定义 LUT 从「项目级」改为「应用级资产」。 */
export const LEGACY_LUT_TABLE = 'live_mixcut_luts';
export const LUT_CATALOG_TABLE = 'live_mixcut_lut_catalog';

/**
 * 必须原样保留的实拍混剪数据（按行倒进新结构）：
 * 原声识别供应商、爆文模板库（库 + 条目）。
 */
export const PRESERVED_LIVE_MIXCUT_TABLES: ReadonlyArray<string> = [
  'live_mixcut_asr_providers',
  'live_mixcut_viral_template_libraries',
  'live_mixcut_viral_template_entries',
];

export const MIGRATION_TABLE = 'live_mixcut_schema_migrations';

export interface LegacyLutRow {
  id: string;
  projectId: string | null;
  contentFingerprint: string;
  displayName: string;
  relativePath: string;
  fileSizeBytes: number | null;
  verifiedAt: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface PreservedSnapshot {
  table: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

export interface LegacyCompactionPlan {
  /** 收敛前存在的实拍混剪表。 */
  existingTables: string[];
  /** 需要物理删除的旧表（除迁移记录表外的全部业务表）。 */
  tablesToDrop: string[];
  /** 保留资产的内存快照。 */
  preserved: PreservedSnapshot[];
  /** 现有 LUT 行。 */
  lutRows: LegacyLutRow[];
}

export interface LegacyCompactionResult {
  droppedTables: number;
  restoredRows: Record<string, number>;
  importedLuts: number;
  reusedLuts: number;
}

export function legacyTableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

export function tableColumnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>)
    .map((row) => row.name);
}

export function countTableRows(db: Database.Database, table: string): number {
  if (!legacyTableExists(db, table)) return 0;
  return (db.prepare(`SELECT count(*) AS n FROM ${JSON.stringify(table)}`).get() as { n: number }).n;
}

function liveMixcutTables(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'live\\_mixcut\\_%' ESCAPE '\\' ORDER BY name")
    .all() as Array<{ name: string }>).map((row) => row.name);
}

/**
 * 现有 LUT 行：只取当前结构里实际存在的列，兼容 v1–v24 各来源版本。
 * `projectId` 只在旧结构里存在，收敛后不再从属任何任务。
 */
export function readLegacyLutRows(db: Database.Database): LegacyLutRow[] {
  if (!legacyTableExists(db, LEGACY_LUT_TABLE)) return [];
  const columns = tableColumnsOf(db, LEGACY_LUT_TABLE);
  const select = (column: string, fallback: string): string => (columns.includes(column) ? column : `${fallback} AS ${column}`);
  return db.prepare(`SELECT
      ${select('id', 'NULL')}, ${select('projectId', 'NULL')}, ${select('contentFingerprint', 'NULL')},
      ${select('displayName', "''")}, ${select('relativePath', "''")}, ${select('fileSizeBytes', 'NULL')},
      ${select('verifiedAt', 'NULL')}, ${select('status', "'active'")}, ${select('createdAt', "''")}, ${select('updatedAt', "''")}
    FROM ${LEGACY_LUT_TABLE} ORDER BY createdAt, id`).all() as LegacyLutRow[];
}

function snapshotTable(db: Database.Database, table: string): PreservedSnapshot {
  const columns = tableColumnsOf(db, table);
  const rows = db.prepare(`SELECT * FROM ${JSON.stringify(table)}`).all() as Array<Record<string, unknown>>;
  return { table, columns, rows };
}

export function planLegacyCompaction(db: Database.Database): LegacyCompactionPlan {
  const existingTables = liveMixcutTables(db);
  return {
    existingTables,
    // 迁移记录表之外全部重建：v18 重建过表、v24 删过表、v11/v23 加过列，
    // 只有整域重建才能保证收敛结果与全新安装逐字一致。
    tablesToDrop: existingTables.filter((table) => table !== MIGRATION_TABLE),
    preserved: PRESERVED_LIVE_MIXCUT_TABLES
      .filter((table) => existingTables.includes(table))
      .map((table) => snapshotTable(db, table)),
    lutRows: readLegacyLutRows(db),
  };
}

/**
 * 资产表回填：旧列必须全部落到新结构里。
 * 旧版本表可能比精简结构少列（后加的列走默认值），但**不允许**出现新结构没有的旧列：
 * 过滤掉未知列再插入会让数据静默丢失，而行数校验仍然通过。
 */
function restoreSnapshot(db: Database.Database, snapshot: PreservedSnapshot): number {
  const target = new Set(tableColumnsOf(db, snapshot.table));
  const missing = snapshot.columns.filter((column) => !target.has(column));
  if (missing.length) {
    throw new Error(`收敛后资产表 ${snapshot.table} 缺少旧列：${missing.join('、')}（拒绝静默丢列）`);
  }
  const columns = snapshot.columns;
  if (!columns.length) return 0;
  const insert = db.prepare(`INSERT INTO ${JSON.stringify(snapshot.table)}
    (${columns.map((column) => JSON.stringify(column)).join(',')})
    VALUES (${columns.map(() => '?').join(',')})`);
  let restored = 0;
  for (const row of snapshot.rows) {
    insert.run(...columns.map((column) => row[column] ?? null));
    restored += 1;
  }
  return restored;
}

/**
 * 核对受管文件的当前内容。缺失或不可读的副本保留旧路径，重复指纹优先采用核验通过的文件。
 */
function inspectLutCopy(row: Pick<LegacyLutRow, 'relativePath' | 'contentFingerprint' | 'verifiedAt'>) {
  const absolute = assertNoStorageSymlink(dataRoot(), row.relativePath);
  const unavailable = { row, fileSizeBytes: null, matches: false };
  try {
    const stat = fs.statSync(absolute);
    if (!stat.isFile() || stat.size === 0) return unavailable;
    const bytes = fs.readFileSync(absolute);
    const matches = fingerprintsEqual(row.contentFingerprint, computeFingerprintFromBuffer(bytes));
    return { row, fileSizeBytes: bytes.length, matches };
  } catch {
    return unavailable;
  }
}

/** 旧 LUT 状态原样保留；出现精简结构不认识的状态时 fail closed，而不是当成 active。 */
function assertLegacyLutStatus(row: LegacyLutRow): void {
  if (row.status !== 'active' && row.status !== 'archived') {
    throw new Error(`旧 LUT 状态无法迁移：${row.id || row.contentFingerprint}（status=${String(row.status)}）`);
  }
}

/**
 * 把旧库 LUT 搬进应用级资产表：按内容指纹去重，保留显示名、指纹、受管相对路径与状态。
 * 只动数据库行，不碰磁盘上的 `.cube`。
 *
 * 数据一律来自旧行或磁盘事实：文件大小按 `.cube` 实测（缺失记 null），
 * 同指纹沿用首条身份与显示名；任一项目启用即保持启用，优先引用与指纹相符的副本。
 */
export function importLegacyLuts(db: Database.Database, rows: LegacyLutRow[]): { imported: number; reused: number } {
  if (!legacyTableExists(db, LUT_CATALOG_TABLE)) throw new Error('应用级 LUT 资产表不存在');
  const groups = new Map<string, LegacyLutRow[]>();
  for (const row of rows) {
    if (!row.contentFingerprint?.trim() || !row.relativePath?.trim()) {
      throw new Error(`旧 LUT 记录缺少内容指纹或受管路径：${row.id ?? '(无 id)'}`);
    }
    assertLegacyLutStatus(row);
    if (typeof row.displayName !== 'string') throw new Error(`旧 LUT 缺少显示名：${row.id}`);
    const group = groups.get(row.contentFingerprint);
    if (group) group.push(row);
    else groups.set(row.contentFingerprint, [row]);
  }
  const findByFingerprint = db.prepare(`SELECT * FROM ${LUT_CATALOG_TABLE} WHERE contentFingerprint = ?`);
  const upsert = db.prepare(`INSERT INTO ${LUT_CATALOG_TABLE}
    (id, contentFingerprint, displayName, relativePath, fileSizeBytes, verifiedAt, status, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(contentFingerprint) DO UPDATE SET status=excluded.status, relativePath=excluded.relativePath,
      fileSizeBytes=excluded.fileSizeBytes, verifiedAt=excluded.verifiedAt`);
  return db.transaction(() => {
    let imported = 0;
    for (const [fingerprint, group] of groups) {
      const existing = findByFingerprint.get(fingerprint) as Omit<LegacyLutRow, 'projectId'> | undefined;
      const candidates = existing ? [existing, ...group] : group;
      const identity = candidates[0];
      const copies = candidates.map(inspectLutCopy);
      const copy = copies.find(item => item.matches) ?? copies.find(item => item.fileSizeBytes !== null) ?? copies[0];
      const status = candidates.some(row => row.status === 'active') ? 'active' : 'archived';
      const createdAt = identity.createdAt || new Date().toISOString();
      upsert.run(identity.id || randomUUID(), fingerprint, identity.displayName, copy.row.relativePath,
        copy.fileSizeBytes, copy.row.verifiedAt, status, createdAt, identity.updatedAt || createdAt);
      if (!existing) imported += 1;
    }
    return { imported, reused: rows.length - imported };
  })();
}

/** 内置原声识别供应商（等价 v2 迁移里的 `INSERT OR IGNORE`）：全新安装与收敛后都要有。 */
export function seedLeanDefaults(db: Database.Database): void {
  if (!legacyTableExists(db, 'live_mixcut_asr_providers')) return;
  db.prepare(`INSERT OR IGNORE INTO live_mixcut_asr_providers
    (id,name,type,baseUrl,apiKey,keyEnv,resourceId,model,enabled,isBuiltin,createdAt,updatedAt)
    VALUES ('volc-flash-asr','火山 大模型录音文件极速版识别','volc-flash-asr',
      'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash','',
      'CREATIVE_STUDIO_VOLC_ASR_API_KEY','volc.seedasr.auc','bigmodel',1,1,
      '1970-01-01T00:00:00.000Z','1970-01-01T00:00:00.000Z')`).run();
}

/**
 * 收敛主体：删除全部旧业务表 → 建精简 v1 → 倒回保留资产 → 校验。
 *
 * 调用方负责：事务外 `PRAGMA foreign_keys=OFF`，把这些动作放进**一个**事务，
 * 事务内先执行本函数再重置版本表；任何异常都必须传播出去触发整体回滚。
 */
export function applyLegacyCompaction(
  db: Database.Database,
  plan: LegacyCompactionPlan,
  leanSchemaSql: string,
): LegacyCompactionResult {
  // DROP TABLE 不会移除引用它的视图。旧视图若留着，精简结构的 CREATE VIEW IF NOT EXISTS 会跳过更新。
  db.exec(`DROP VIEW IF EXISTS live_mixcut_formula_execution_lineage;
    DROP VIEW IF EXISTS live_mixcut_formula_output_lineage;
    DROP VIEW IF EXISTS live_mixcut_formula_execution_stages;`);
  for (const table of plan.tablesToDrop) {
    db.exec(`DROP TABLE IF EXISTS ${JSON.stringify(table)}`);
  }
  db.exec(leanSchemaSql);

  const restoredRows: Record<string, number> = {};
  for (const snapshot of plan.preserved) {
    restoredRows[snapshot.table] = restoreSnapshot(db, snapshot);
  }
  const luts = importLegacyLuts(db, plan.lutRows);
  restoredRows[LUT_CATALOG_TABLE] = luts.imported + luts.reused;
  // v1 来源还没有 ASR 表。已有该表时完整保留旧配置，包括用户已移除内置配置的情况。
  if (!plan.existingTables.includes('live_mixcut_asr_providers')) seedLeanDefaults(db);

  const violations = db.pragma('foreign_key_check') as unknown[];
  if (violations.length > 0) throw new Error(`收敛后外键检查未通过：${violations.length} 处`);

  for (const snapshot of plan.preserved) {
    if (countTableRows(db, snapshot.table) !== snapshot.rows.length) {
      throw new Error(`收敛后资产行数不一致：${snapshot.table}`);
    }
  }
  if (luts.imported + luts.reused !== plan.lutRows.length) {
    throw new Error(`自定义 LUT 迁移行数不一致：${luts.imported + luts.reused} ≠ ${plan.lutRows.length}`);
  }
  return { droppedTables: plan.tablesToDrop.length, restoredRows, importedLuts: luts.imported, reusedLuts: luts.reused };
}

/**
 * 独立校验旧库单文件备份：必须能只读打开、通过完整性/外键检查，并读到原表数与旧任务数。
 * 只在备份通过后，调用方才允许改动现库。
 */
export function verifySingleFileBackup(
  backupPath: string,
  expected: { tableCount: number; taskCount: number; assetRows: Record<string, number> },
): void {
  const backupDb = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = backupDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('旧库备份完整性检查未通过');
    if ((backupDb.pragma('foreign_key_check') as unknown[]).length > 0) throw new Error('旧库备份外键检查未通过');
    const tableCount = (backupDb.prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).get() as { n: number }).n;
    if (tableCount !== expected.tableCount) {
      throw new Error(`旧库备份表数不一致：${tableCount} ≠ ${expected.tableCount}`);
    }
    if (legacyTableExists(backupDb, 'live_mixcut_projects')) {
      const tasks = countTableRows(backupDb, 'live_mixcut_projects');
      if (tasks !== expected.taskCount) throw new Error(`旧库备份任务数不一致：${tasks} ≠ ${expected.taskCount}`);
    } else if (expected.taskCount !== 0) {
      throw new Error('旧库备份缺少任务表');
    }
    for (const [table, rows] of Object.entries(expected.assetRows)) {
      if (!legacyTableExists(backupDb, table)) throw new Error(`旧库备份缺少资产表 ${table}`);
      if (countTableRows(backupDb, table) !== rows) throw new Error(`旧库备份资产行数不一致：${table}`);
    }
  } finally {
    backupDb.close();
  }
}

/** 旧表全量清单（收敛报告用）：来源库里存在、但精简结构不再保留的表。 */
export function obsoleteLegacyTableNames(existingTables: ReadonlyArray<string>): string[] {
  const preserved = new Set<string>([...PRESERVED_LIVE_MIXCUT_TABLES, MIGRATION_TABLE, LUT_CATALOG_TABLE, MERGED_RESULT_TABLE]);
  return existingTables.filter((table) => !preserved.has(table));
}

/** 收敛前后对象集合对比（测试与 ADR 证据用）。 */
export function objectNames(db: Database.Database): string[] {
  return (db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string }>).map((row) => `${row.type}:${row.name}`);
}
