/**
 * 实拍混剪独立迁移流。v1 就是**唯一的**精简结构（见 docs/adr/0012）：
 *
 * - 全新安装：直接建 v1，不需要备份（没有旧数据）。
 * - v1–v24 旧库：先写「目录备份 + 同目录单文件 `.bak`」，独立校验 `.bak` 能读到旧任务后，
 *   再在单个事务里搬移 LUT 资产、清空旧任务/脚本/编排/成片/分析缓存、删除被取代的旧表，
 *   最后把版本表重置为 `{1}`。中途失败整体回滚，旧库保持一致。
 * - 重复启动：`{1}` + 精简结构齐备 → `current`，不重复备份。
 *
 * 备份、锁与审计仍然复用 lib/schema-upgrade/；历史 v1–v24 的 SQL 只留在
 * scripts/fixtures/legacy-schema/ 里给测试造旧库，不再进入生产 import 图。
 */
import type Database from 'better-sqlite3';
import {
  createValidatedSchemaUpgradeBackup,
  type SchemaUpgradeBackupManifest,
  type SchemaUpgradeDiskSpaceProbe,
} from '../schema-upgrade/backup.ts';
import {
  FORMULA_SPEECH_OWNER_SQL, LIVE_MIXCUT_SCHEMA_V1_SQL, LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL,
} from './schema-v1-sql.ts';
import {
  applyLegacyCompaction,
  countTableRows,
  LEGACY_LUT_TABLE,
  LUT_CATALOG_TABLE,
  MERGED_RESULT_TABLE,
  planLegacyCompaction,
  seedLeanDefaults,
  legacyTableExists,
  verifySingleFileBackup,
} from './legacy-compaction.ts';

export const LIVE_MIXCUT_MIGRATION_TABLE = 'live_mixcut_schema_migrations';

/** 唯一版本。旧库最高 24，只用于识别来源，不再逐版本追加。 */
export const LIVE_MIXCUT_MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  { version: 1, sql: LIVE_MIXCUT_SCHEMA_V1_SQL },
];

/** 历史迁移的最大版本号：来源库 1..24 都走同一条收敛路径。 */
export const LEGACY_MIGRATION_MAX_VERSION = 24;

/**
 * v1 精简结构在历史演进中追加进来的表（不在 CORE_TABLES 锚点内，但新装库的 v1 会建）。
 * 早期 v1 库可能缺这些表；由集中式兼容层按同一份 DDL 幂等补建，业务 store 不再执行 DDL。
 */
export const LIVE_MIXCUT_V1_COMPAT_TABLES: ReadonlyArray<{ table: string; sql: string }> = [
  { table: 'live_mixcut_viral_topic_plans', sql: LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL },
];

/**
 * v1 结构的非破坏性兼容补建：只 `CREATE TABLE IF NOT EXISTS` 缺失的 v1 表，
 * 不改已有表/行/版本表，也不新增迁移版本；重复调用幂等。返回本次补建的表名。
 * 由 `ensureBatchSchemaReady` 在 `current` 分支统一调用（打开旧 v1 库时、首写之前即与 fresh 结构一致）。
 */
export function ensureLiveMixcutV1Compat(db: Database.Database): string[] {
  const created: string[] = [];
  for (const compat of LIVE_MIXCUT_V1_COMPAT_TABLES) {
    if (legacyTableExists(db, compat.table)) continue;
    db.exec(compat.sql);
    created.push(compat.table);
  }
  return created;
}

const MIGRATION_TABLE = LIVE_MIXCUT_MIGRATION_TABLE;

/** 精简结构必须存在的锚点表：缺任一张就不能判定为 current。 */
const CORE_TABLES = [
  'live_mixcut_projects',
  'live_mixcut_productions',
  'live_mixcut_output_plans',
  'live_mixcut_formula_generation_requests',
  MERGED_RESULT_TABLE,
  LUT_CATALOG_TABLE,
];

export type BatchSchemaFailureCode =
  | 'schema_history_invalid'
  | 'schema_too_new'
  | 'backup_failed'
  | 'backup_validation_failed'
  | 'insufficient_disk_space'
  | 'migration_failed'
  | 'legacy_import_failed'
  | 'asset_verification_failed'
  | 'restore_verification_failed';

export type BatchSchemaReadiness =
  | {
      state: 'current' | 'ready';
      appliedVersions: number[];
      targetVersion: number;
      backupDirectory?: string;
      backupManifest?: SchemaUpgradeBackupManifest;
      fileBackupPath?: string;
      /** 收敛时实际搬移/清空的统计，写进审计与报告。 */
      compaction?: Record<string, number>;
    }
  | {
      state: 'compatibility_only';
      code: BatchSchemaFailureCode;
      message: string;
      appliedVersions: number[];
      targetVersion: number;
      backupDirectory?: string;
      backupManifest?: SchemaUpgradeBackupManifest;
      fileBackupPath?: string;
    };

export interface EnsureLiveMixcutSchemaOptions {
  db: Database.Database;
  backupRoot: string;
  now?: () => Date;
  diskSpaceProbe?: SchemaUpgradeDiskSpaceProbe;
  /** 收敛后是否 VACUUM 回收空间；默认 true，失败不影响升级结果。 */
  vacuum?: boolean;
}

export function readLiveMixcutAppliedVersions(db: Database.Database): number[] {
  if (!legacyTableExists(db, MIGRATION_TABLE)) return [];
  return (db.prepare(`SELECT version FROM ${MIGRATION_TABLE} ORDER BY version`).all() as Array<{ version: number }>)
    .map(({ version }) => version);
}

/** 是否已经存在实拍混剪的表；开关关闭时不得产生这些表。 */
export function liveMixcutTablesPresent(db: Database.Database): boolean {
  return CORE_TABLES.some(table => legacyTableExists(db, table));
}

type HistoryState =
  | { kind: 'fresh' }
  | { kind: 'current' }
  | { kind: 'legacy'; versions: number[] }
  | { kind: 'invalid'; code: BatchSchemaFailureCode };

function isContiguousFromOne(versions: number[]): boolean {
  return versions.length > 0 && versions.every((version, index) => version === index + 1);
}

/**
 * 版本历史判定：
 * - `[]` → 全新安装；
 * - `[1]` 且精简结构锚点齐备 → current；
 * - 连续的 `1..N`（2 ≤ N ≤ 24）→ 旧库，走收敛；
 * - 只有旧库专有的项目级 LUT 表能确认旧结构；新旧标记混合或缺失时停止升级；
 * - 出现 24 以上的版本 → schema_too_new；
 * - 其它 → schema_history_invalid。
 */
export function classifyMigrationHistory(db: Database.Database): HistoryState {
  const applied = readLiveMixcutAppliedVersions(db);
  if (applied.length === 0) {
    const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name GLOB 'live_mixcut_*' AND name != ? LIMIT 1").get(MIGRATION_TABLE);
    return existing ? { kind: 'invalid', code: 'schema_history_invalid' } : { kind: 'fresh' };
  }
  if (applied.some(version => version > LEGACY_MIGRATION_MAX_VERSION)) return { kind: 'invalid', code: 'schema_too_new' };
  if (!isContiguousFromOne(applied)) return { kind: 'invalid', code: 'schema_history_invalid' };
  const legacyLuts = legacyTableExists(db, LEGACY_LUT_TABLE);
  if (!legacyLuts && applied.length === 1 && CORE_TABLES.every(table => legacyTableExists(db, table))) {
    return { kind: 'current' };
  }
  if (legacyLuts && !legacyTableExists(db, LUT_CATALOG_TABLE) && !legacyTableExists(db, MERGED_RESULT_TABLE)) {
    return { kind: 'legacy', versions: applied };
  }
  return { kind: 'invalid', code: 'schema_history_invalid' };
}

function scanUserTableCount(db: Database.Database): number {
  return (db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get() as { n: number }).n;
}

function ensureMigrationTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)`);
}

/** 全新安装：单事务建 v1 并把版本表写成 `{1}`，没有旧数据所以不需要备份。 */
function applyFreshInstall(db: Database.Database, appliedAt: string): void {
  const apply = db.transaction(() => {
    ensureMigrationTable(db);
    db.exec(LIVE_MIXCUT_SCHEMA_V1_SQL);
    seedLeanDefaults(db);
    const violations = db.pragma('foreign_key_check') as unknown[];
    if (violations.length > 0) throw new Error(`实拍混剪迁移后的外键检查未通过：${violations.length} 处`);
    db.prepare(`INSERT OR REPLACE INTO ${MIGRATION_TABLE} (version, appliedAt) VALUES (1, ?)`).run(appliedAt);
  });
  apply.immediate();
}

/** 收敛旧库：备份 → 独立校验 `.bak` → 单事务搬移资产并重置版本。 */
async function compactLegacyDatabase(params: {
  db: Database.Database;
  backupRoot: string;
  legacyVersions: number[];
  now: () => Date;
  diskSpaceProbe?: SchemaUpgradeDiskSpaceProbe;
}): Promise<
  | { ok: true; backupDirectory: string; manifest: SchemaUpgradeBackupManifest; compaction: Record<string, number> }
  | { ok: false; code: BatchSchemaFailureCode; message: string; backupDirectory?: string; manifest?: SchemaUpgradeBackupManifest }
> {
  const { db, backupRoot, legacyVersions, now, diskSpaceProbe } = params;
  const targetVersion = 1;
  // 备份是异步的。SQLite data_version 捕获其它连接的提交，total_changes 捕获本连接的写入。
  const revision = () => db.prepare('SELECT data_version, total_changes() AS changes FROM pragma_data_version').get() as { data_version: number; changes: number };
  const beforeBackup = revision();
  const plan = planLegacyCompaction(db);
  const sourceTableCount = scanUserTableCount(db);
  const sourceTaskCount = countTableRows(db, 'live_mixcut_projects');
  const assetRows = Object.fromEntries(plan.preserved.map(snapshot => [snapshot.table, snapshot.rows.length]));

  let backupDirectory: string;
  let manifest: SchemaUpgradeBackupManifest;
  try {
    const backup = await createValidatedSchemaUpgradeBackup({
      db,
      backupRoot,
      scope: 'live-mixcut',
      sourceVersions: legacyVersions,
      targetVersion,
      now: now(),
      diskSpaceProbe,
      fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
    });
    backupDirectory = backup.directory;
    manifest = backup.manifest;
  } catch (error) {
    const code: BatchSchemaFailureCode = (error as { code?: string }).code === 'insufficient_disk_space'
      ? 'insufficient_disk_space'
      : (error as { code?: string }).code === 'backup_validation_failed'
        ? 'backup_validation_failed'
        : 'backup_failed';
    return { ok: false, code, message: error instanceof Error ? error.message : '无法完成数据库安全备份' };
  }

  // 只有单文件备份能独立读到旧任务与保留资产，才允许改动现库。
  try {
    if (!manifest.fileBackup) throw new Error('缺少旧库单文件备份');
    verifySingleFileBackup(manifest.fileBackup.path, { tableCount: sourceTableCount, taskCount: sourceTaskCount, assetRows });
  } catch (error) {
    return {
      ok: false,
      code: 'restore_verification_failed',
      message: error instanceof Error ? error.message : '旧库备份无法独立恢复',
      backupDirectory,
      manifest,
    };
  }

  // SQLite 不允许在事务内改 PRAGMA foreign_keys。
  db.pragma('foreign_keys = OFF');
  try {
    try {
      // 删除旧表 + 建精简 v1 + 倒回保留资产 + 版本重置：**同一个事务**。
      // 中途任何一步失败都整体回滚，旧库保持升级前的样子（`.bak` 仍然可恢复）。
      const run = db.transaction(() => {
        const current = revision();
        if (current.data_version !== beforeBackup.data_version || current.changes !== beforeBackup.changes) {
          throw new Error('备份期间数据库已有写入，请重试升级以备份最新数据');
        }
        ensureMigrationTable(db);
        const compaction = applyLegacyCompaction(db, plan, LIVE_MIXCUT_SCHEMA_V1_SQL);
        if (!CORE_TABLES.every(table => legacyTableExists(db, table))) {
          throw new Error('收敛后缺少精简结构锚点表');
        }
        for (const [table, rows] of Object.entries(assetRows)) {
          if (countTableRows(db, table) !== rows) throw new Error(`收敛后资产表 ${table} 行数不一致`);
        }
        db.exec(`DELETE FROM ${MIGRATION_TABLE}`);
        db.prepare(`INSERT INTO ${MIGRATION_TABLE} (version, appliedAt) VALUES (1, ?)`).run(now().toISOString());
        return compaction;
      });
      const compaction = run.immediate();
      return {
        ok: true,
        backupDirectory,
        manifest,
        compaction: {
          tableCountBefore: plan.existingTables.length,
          tableCountAfter: scanUserTableCount(db),
          tasksBefore: sourceTaskCount,
          tablesDropped: compaction.droppedTables,
          preservedRows: Object.values(assetRows).reduce((total, rows) => total + rows, 0),
          lutsImported: compaction.importedLuts,
          lutsReused: compaction.reusedLuts,
        },
      };
    } catch (error) {
      return {
        ok: false,
        code: 'legacy_import_failed',
        message: error instanceof Error ? error.message : '旧库收敛失败',
        backupDirectory,
        manifest,
      };
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function unavailable(code: BatchSchemaFailureCode, message: string, targetVersion: number,
  extra: Partial<Pick<Extract<BatchSchemaReadiness, { state: 'compatibility_only' }>,
    'appliedVersions' | 'backupDirectory' | 'backupManifest' | 'fileBackupPath'>> = {}): BatchSchemaReadiness {
  return { state: 'compatibility_only', code, message, appliedVersions: [], targetVersion, ...extra };
}

export async function ensureBatchSchemaReady(options: EnsureLiveMixcutSchemaOptions): Promise<BatchSchemaReadiness> {
  const { db, backupRoot, now = () => new Date(), diskSpaceProbe, vacuum = true } = options;
  const targetVersion = 1;
  let applied: number[];
  let history: HistoryState;
  try {
    applied = readLiveMixcutAppliedVersions(db);
    history = classifyMigrationHistory(db);
  } catch {
    return unavailable('schema_history_invalid', '实拍混剪的升级记录无法读取，其他功能不受影响。', targetVersion);
  }

  if (history.kind === 'invalid') {
    return unavailable(history.code, history.code === 'schema_too_new'
      ? '当前数据库来自更新版本，实拍混剪暂不可用。' : '实拍混剪的升级记录不完整，其他功能不受影响。', targetVersion);
  }
  if (history.kind === 'current') {
    try {
      // 已有精简库不会重放建表 SQL：
      // 1) 集中式 v1 兼容补建（早期 v1 库缺失的追加表，如选题计划表）；
      // 2) 仅替换旧的「整条选片完成」限制，保留所有阶段和任务。
      db.transaction(() => {
        ensureLiveMixcutV1Compat(db);
        const owner = db.prepare(`SELECT sql FROM sqlite_master WHERE type='trigger'
          AND name='live_mixcut_formula_speech_owner'`).get() as { sql: string } | undefined;
        if (!owner || (!owner.sql.includes('$.lineGaps') && owner.sql.includes("json_extract(x.resultJson,'$.status')='selected'"))) {
          db.exec('DROP TRIGGER IF EXISTS live_mixcut_formula_speech_owner');
          db.exec(FORMULA_SPEECH_OWNER_SQL);
        }
      }).immediate();
    } catch {
      return unavailable('migration_failed', '实拍混剪 v1 兼容补建或原声归属校验更新失败，请重新启动工作台。', targetVersion,
        { appliedVersions: applied });
    }
    return { state: 'current', appliedVersions: applied, targetVersion };
  }

  if (history.kind === 'fresh') {
    try {
      applyFreshInstall(db, now().toISOString());
    } catch {
      return unavailable('migration_failed', '实拍混剪数据库升级未完成，其他功能不受影响。', targetVersion);
    }
    return { state: 'ready', appliedVersions: [1], targetVersion };
  }

  const legacyVersions = history.kind === 'legacy' ? history.versions : [];
  const compacted = await compactLegacyDatabase({ db, backupRoot, legacyVersions, now, diskSpaceProbe });
  if (!compacted.ok) {
    return unavailable(compacted.code, compacted.message, targetVersion, {
      appliedVersions: legacyVersions,
      ...(compacted.backupDirectory ? { backupDirectory: compacted.backupDirectory } : {}),
      ...(compacted.manifest ? { backupManifest: compacted.manifest } : {}),
      ...(compacted.manifest?.fileBackup ? { fileBackupPath: compacted.manifest.fileBackup.path } : {}),
    });
  }
  if (vacuum) {
    try {
      db.exec('VACUUM');
    } catch {
      // 空间不足或其它原因 VACUUM 失败不影响结构正确性：库依然可用，只是没回收空间。
    }
  }
  return {
    state: 'ready',
    appliedVersions: [1],
    targetVersion,
    backupDirectory: compacted.backupDirectory,
    backupManifest: compacted.manifest,
    fileBackupPath: compacted.manifest.fileBackup?.path,
    compaction: compacted.compaction,
  };
}
