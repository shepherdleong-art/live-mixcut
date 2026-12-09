/**
 * 旧版实拍混剪迁移的**测试专用**留档（v1–v24）。
 *
 * 生产代码只认 `lib/live-mixcut/schema.ts` 里的 v1 精简结构；这里保留 v1–v24
 * 的历史 SQL，用来：
 *   1. 按来源版本现场造旧库（v1…v24），验证收敛升级能读各版本已存在的表和列；
 *   2. 生成精简结构的对照基准（`build-lean-schema-sql.ts`）。
 *
 * 本文件不在生产 import 图里，只被 `scripts/` 下的测试与工具引用。
 */
import type Database from 'better-sqlite3';
import { LIVE_MIXCUT_SCHEMA_V1_SQL } from './legacy-schema/schema-v1-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V2_SQL } from './legacy-schema/schema-v2-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V3_SQL } from './legacy-schema/schema-v3-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V4_SQL } from './legacy-schema/schema-v4-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V5_SQL } from './legacy-schema/schema-v5-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V6_SQL } from './legacy-schema/schema-v6-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V7_SQL } from './legacy-schema/schema-v7-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V8_SQL } from './legacy-schema/schema-v8-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V9_SQL } from './legacy-schema/schema-v9-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V10_SQL } from './legacy-schema/schema-v10-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V11_SQL } from './legacy-schema/schema-v11-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V12_SQL } from './legacy-schema/schema-v12-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V13_SQL } from './legacy-schema/schema-v13-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V14_SQL } from './legacy-schema/schema-v14-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V15_SQL } from './legacy-schema/schema-v15-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V16_SQL } from './legacy-schema/schema-v16-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V17_SQL } from './legacy-schema/schema-v17-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V18_SQL } from './legacy-schema/schema-v18-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V19_SQL } from './legacy-schema/schema-v19-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V20_SQL } from './legacy-schema/schema-v20-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V21_SQL } from './legacy-schema/schema-v21-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V22_SQL } from './legacy-schema/schema-v22-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V23_SQL } from './legacy-schema/schema-v23-sql.ts';
import { LIVE_MIXCUT_SCHEMA_V24_SQL } from './legacy-schema/schema-v24-sql.ts';

export interface LegacyLiveMixcutMigration {
  version: number;
  sql: string;
}

export const LEGACY_LIVE_MIXCUT_MIGRATIONS: ReadonlyArray<LegacyLiveMixcutMigration> = [
  { version: 1, sql: LIVE_MIXCUT_SCHEMA_V1_SQL },
  { version: 2, sql: LIVE_MIXCUT_SCHEMA_V2_SQL },
  { version: 3, sql: LIVE_MIXCUT_SCHEMA_V3_SQL },
  { version: 4, sql: LIVE_MIXCUT_SCHEMA_V4_SQL },
  { version: 5, sql: LIVE_MIXCUT_SCHEMA_V5_SQL },
  { version: 6, sql: LIVE_MIXCUT_SCHEMA_V6_SQL },
  { version: 7, sql: LIVE_MIXCUT_SCHEMA_V7_SQL },
  { version: 8, sql: LIVE_MIXCUT_SCHEMA_V8_SQL },
  { version: 9, sql: LIVE_MIXCUT_SCHEMA_V9_SQL },
  { version: 10, sql: LIVE_MIXCUT_SCHEMA_V10_SQL },
  { version: 11, sql: LIVE_MIXCUT_SCHEMA_V11_SQL },
  { version: 12, sql: LIVE_MIXCUT_SCHEMA_V12_SQL },
  { version: 13, sql: LIVE_MIXCUT_SCHEMA_V13_SQL },
  { version: 14, sql: LIVE_MIXCUT_SCHEMA_V14_SQL },
  { version: 15, sql: LIVE_MIXCUT_SCHEMA_V15_SQL },
  { version: 16, sql: LIVE_MIXCUT_SCHEMA_V16_SQL },
  { version: 17, sql: LIVE_MIXCUT_SCHEMA_V17_SQL },
  { version: 18, sql: LIVE_MIXCUT_SCHEMA_V18_SQL },
  { version: 19, sql: LIVE_MIXCUT_SCHEMA_V19_SQL },
  { version: 20, sql: LIVE_MIXCUT_SCHEMA_V20_SQL },
  { version: 21, sql: LIVE_MIXCUT_SCHEMA_V21_SQL },
  { version: 22, sql: LIVE_MIXCUT_SCHEMA_V22_SQL },
  { version: 23, sql: LIVE_MIXCUT_SCHEMA_V23_SQL },
  { version: 24, sql: LIVE_MIXCUT_SCHEMA_V24_SQL },
];

export const LEGACY_SCHEMA_MAX_VERSION = 24;

export const LEGACY_MIGRATION_TABLE = 'live_mixcut_schema_migrations';

/**
 * 按来源版本现场造一个旧库（不经过生产升级门禁，只用于测试夹具）。
 * 已经存在的库重复调用时按 version 断点续跑，与真实逐版本升级一致。
 */
export function buildLegacyLiveMixcutDatabase(
  db: Database.Database,
  targetVersion: number,
): number[] {
  if (targetVersion < 1 || targetVersion > LEGACY_SCHEMA_MAX_VERSION) {
    throw new Error(`旧库版本必须在 1..${LEGACY_SCHEMA_MAX_VERSION} 之间：${targetVersion}`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ${LEGACY_MIGRATION_TABLE} (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)`);
  const applied = new Set(
    (db.prepare(`SELECT version FROM ${LEGACY_MIGRATION_TABLE} ORDER BY version`).all() as Array<{ version: number }>)
      .map(({ version }) => version),
  );
  for (const migration of LEGACY_LIVE_MIXCUT_MIGRATIONS) {
    if (migration.version > targetVersion || applied.has(migration.version)) continue;
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare(`INSERT INTO ${LEGACY_MIGRATION_TABLE} (version, appliedAt) VALUES (?, ?)`)
        .run(migration.version, new Date().toISOString());
    });
    apply.immediate();
    applied.add(migration.version);
  }
  return [...applied].sort((left, right) => left - right);
}
