/**
 * 生成 `lib/live-mixcut/schema-v1-sql.ts`：把 v1–v24 的最终并集压成一份精简结构。
 *
 * 用法：node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts [--check]
 *
 * 做法：把 24 条历史迁移按版本序回放进内存库（等于真实库升级到 v24 后的结构），
 * 再从 sqlite_master dump 出 SQL，然后做四类可核对的收敛：
 *   1. 11 张同形阶段结果表 → `live_mixcut_stage_results`（stageId 是全局唯一 UUID 主键，
 *      所有读取都按 stageId 命中，语义不变；用 owner/restrict 触发器补回外键语义）；
 *   2. 删除零引用死表 `live_mixcut_viral_script_edits`、`live_mixcut_asset_analysis_requests`；
 *   3. 项目级 `live_mixcut_luts` → 应用级 `live_mixcut_lut_catalog`（去掉 projectId）；
 *   4. 去掉已由 v24 DROP 的历史对象，并统一加 IF NOT EXISTS。
 *
 * 输出必须与 --check 时逐字一致；CI/测试会用它防止手改精简结构。
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  LEGACY_LIVE_MIXCUT_MIGRATIONS,
  LEGACY_MIGRATION_TABLE,
} from '../legacy-live-mixcut-schema.ts';
import {
  DROPPED_LEGACY_TABLES,
  LEGACY_LUT_TABLE,
  LUT_CATALOG_TABLE,
  MERGED_RESULT_TABLE,
  MERGED_RESULT_TABLES,
} from '../../../lib/live-mixcut/legacy-compaction.ts';

export const LEAN_SCHEMA_FILE = path.resolve('lib/live-mixcut/schema-v1-sql.ts');

/** 常量以 lib/live-mixcut/legacy-compaction.ts 为唯一事实源，避免生成器与收敛逻辑漂移。 */
export { MERGED_RESULT_TABLE };
export const RESULT_TABLES = MERGED_RESULT_TABLES;
export const DROPPED_TABLES = DROPPED_LEGACY_TABLES;
const LUTS_TABLE = LEGACY_LUT_TABLE;

export const LUT_CATALOG_DDL = `CREATE TABLE IF NOT EXISTS ${LUT_CATALOG_TABLE} (
  id TEXT PRIMARY KEY,
  contentFingerprint TEXT NOT NULL UNIQUE,
  displayName TEXT NOT NULL,
  relativePath TEXT NOT NULL UNIQUE,
  fileSizeBytes INTEGER CHECK(fileSizeBytes IS NULL OR fileSizeBytes > 0),
  verifiedAt TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
)`;

export const LUT_CATALOG_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_live_mixcut_lut_catalog_status
  ON ${LUT_CATALOG_TABLE}(status, createdAt)`;

interface DumpObject {
  type: 'table' | 'index' | 'view' | 'trigger';
  name: string;
  tableName: string | null;
  sql: string;
}

function lowercase(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function dumpLegacySchema(): { db: Database.Database; objects: DumpObject[] } {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE ${LEGACY_MIGRATION_TABLE} (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)`);
  for (const migration of LEGACY_LIVE_MIXCUT_MIGRATIONS) {
    db.exec(migration.sql);
    db.prepare(`INSERT INTO ${LEGACY_MIGRATION_TABLE} (version, appliedAt) VALUES (?, ?)`)
      .run(migration.version, new Date().toISOString());
  }
  const objects = db.prepare(`SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL AND name <> ?
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid`)
    .all(LEGACY_MIGRATION_TABLE) as DumpObject[];
  return { db, objects };
}

/** 合并后的结果表要补回外键语义：插入必须命中某个阶段表，阶段表删除仍要 RESTRICT。 */
function resultParentColumns(db: Database.Database): Array<{ table: string; column: string }> {
  const parents = new Map<string, { table: string; column: string }>();
  for (const table of RESULT_TABLES) {
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${JSON.stringify(table)})`).all() as Array<{
      table: string; from: string; to: string;
    }>;
    if (foreignKeys.length !== 1) {
      throw new Error(`${table} 期望恰好一个外键，实际 ${foreignKeys.length} 个`);
    }
    const [{ table: parent, from, to }] = foreignKeys;
    if (from !== 'stageId' || to !== 'id') {
      throw new Error(`${table} 的外键不是 stageId → ${parent}.id（实际 ${from} → ${to}）`);
    }
    parents.set(`${parent}.${to}`, { table: parent, column: to });
  }
  return [...parents.values()];
}

function mergedResultDdl(db: Database.Database): { table: string; triggers: string[] } {
  const parents = resultParentColumns(db);
  const ownerExists = parents
    .map(({ table, column }) => `EXISTS (SELECT 1 FROM ${table} WHERE ${column}=NEW.stageId)`)
    .join('\n    OR ');
  const restrictTriggers = parents.map(({ table, column }) => `CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_${table.replace(/^live_mixcut_/, '')}_restrict
  BEFORE DELETE ON ${table} WHEN EXISTS (SELECT 1 FROM ${MERGED_RESULT_TABLE} WHERE stageId=OLD.${column})
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END`);
  return {
    table: `CREATE TABLE IF NOT EXISTS ${MERGED_RESULT_TABLE} (
  stageId TEXT PRIMARY KEY,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL
)`,
    triggers: [
      `CREATE TRIGGER IF NOT EXISTS live_mixcut_stage_result_owner
  BEFORE INSERT ON ${MERGED_RESULT_TABLE}
  WHEN NOT (${ownerExists})
  BEGIN SELECT RAISE(ABORT, 'stage result owner mismatch'); END`,
      `CREATE TRIGGER IF NOT EXISTS live_mixcut_stage_result_immutable
  BEFORE UPDATE ON ${MERGED_RESULT_TABLE}
  BEGIN SELECT RAISE(ABORT, 'stage result immutable'); END`,
      ...restrictTriggers,
    ],
  };
}

function buildLeanSchema(): string {
  const { db, objects } = dumpLegacySchema();
  try {
    // 同形性自检：结果表列必须完全一致，否则不能合并。
    for (const table of RESULT_TABLES) {
      const columns = (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>)
        .map((row) => row.name);
      if (columns.join(',') !== 'stageId,resultJson,createdAt') {
        throw new Error(`${table} 结构与其它结果表不同：${columns.join(',')}`);
      }
    }

    const dropped = new Set<string>([...RESULT_TABLES, ...DROPPED_TABLES, LUTS_TABLE]);
    const kept: DumpObject[] = [];
    for (const object of objects) {
      if (object.type === 'table' && dropped.has(object.name)) continue;
      if (object.type === 'index' && object.tableName && dropped.has(object.tableName)) continue;
      if (object.type === 'trigger' && object.tableName && dropped.has(object.tableName)) {
        // 11 张结果表各有一条「不可修改」触发器；合并后由 mergedResultDdl() 统一给一条。
        continue;
      }
      kept.push(object);
    }

    const rewrite = (sql: string): string => {
      let next = sql;
      for (const table of RESULT_TABLES) next = next.replaceAll(table, MERGED_RESULT_TABLE);
      return next;
    };

    // 幂等：同一份 DDL 既要能建全新库，也要能作用在已有旧库上。
    const ensureIfNotExists = (sql: string): string => sql.replace(
      /^CREATE (UNIQUE\s+)?(TABLE|INDEX|VIEW|TRIGGER) (?!IF NOT EXISTS)/i,
      (_match, unique: string | undefined, kind: string) => `CREATE ${unique ?? ''}${kind} IF NOT EXISTS `,
    );

    const tables: string[] = [];
    const indexes: string[] = [];
    const views: string[] = [];
    const triggers: string[] = [];
    let speechOwner = '';
    for (const object of kept) {
      const sql = ensureIfNotExists(rewrite(object.sql.trim().replace(/;+$/, '')));
      // 合并后原结果表 DDL 不再出现，由 mergedResultDdl() 统一给出。
      if (object.type === 'table') tables.push(sql);
      else if (object.type === 'index') indexes.push(sql);
      else if (object.type === 'view') views.push(sql);
      else if (object.name === 'live_mixcut_formula_speech_owner') {
        // 与 selectionHasOnlyShotGaps 对齐，其他句缺镜时仍逐条核验已选原声的来源。
        const selected = "json_extract(x.resultJson,'$.status')='selected'";
        if (!sql.includes(selected)) throw new Error('缺少原声选片状态校验');
        speechOwner = sql.replace(selected, `(
              ${selected}
              OR (r.rulesVersion='formula-generation/2' AND json_extract(x.resultJson,'$.status')='needs_attention'
                  AND json_array_length(x.resultJson,'$.lineGaps')>0))`);
        triggers.push('${FORMULA_SPEECH_OWNER_SQL}');
      } else triggers.push(sql);
    }
    if (!speechOwner) throw new Error('缺少原声归属触发器');

    const resultTableIndex = tables.findIndex((sql) => /^CREATE TABLE IF NOT EXISTS live_mixcut_formula_stages\b/.test(sql));
    if (resultTableIndex < 0) throw new Error('找不到 live_mixcut_formula_stages，无法定位合并位置');
    const merged = mergedResultDdl(db);
    tables.splice(resultTableIndex, 0, merged.table);
    triggers.push(...merged.triggers);
    tables.push(LUT_CATALOG_DDL);
    indexes.push(LUT_CATALOG_INDEX_DDL);
    // 选题计划状态表（工单 08）：新装库由 v1 建表；已有 v1 库由 topic-plan-store 首次写库时非破坏性补建。
    tables.push('${LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL}');

    // 32 位源码里最长的是触发器体；按 SQLite 默认上限没有风险，但空行必须收敛成单行分隔。
    const body = [
      ...tables.map((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS live_mixcut_formula_generation_outputs (')
        ? `${sql};\n\n\${LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL}\n` : `${sql};\n`),
      ...indexes.map((sql) => `${sql};\n`),
      ...views.map((sql) => `${sql};\n`),
      ...triggers.map((sql) => `${sql};\n`),
    ].join('\n').replace(/\n{3,}/g, '\n\n');

    const header = `/**
 * 实拍混剪**唯一**的库结构（v1）。由 scripts/fixtures/legacy-schema/build-lean-schema-sql.ts
 * 从 v1–v24 的历史迁移并集生成后收敛；不要手改，改生成器再重新生成。
 *
 * 与历史并集相比的变化（见 docs/adr/0012-实拍混剪数据库收敛为精简结构与单文件备份.md）：
 * - ${RESULT_TABLES.length} 张同形阶段结果表合并为 ${MERGED_RESULT_TABLE}（stageId 全局唯一，
 *   用 owner/restrict 触发器补回外键语义）；
 * - 删除零引用死表 ${DROPPED_TABLES.join('、')}；
 * - 项目级 ${LUTS_TABLE} 改为应用级 ${LUT_CATALOG_TABLE}（自定义 LUT 不再从属于任务）。
 */

/**
 * 逐句配镜结果的表结构。
 *
 * 一次生成在写库之前先按稿逐句找画面，结果按「请求 + 成片」存一份 JSON：
 * 每句的候选、核验结论、选中的素材与原片时段都留在这里，选片、进度、预览和
 * 人工补镜共用同一份真相。新装库由 v1 建表；已有库用同一份 DDL 非破坏性补建。
 */
export const LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL = \`
CREATE TABLE IF NOT EXISTS live_mixcut_formula_line_matches (
  planId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_generation_outputs(planId) ON DELETE RESTRICT,
  id TEXT NOT NULL UNIQUE,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
  requestId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_requests(id) ON DELETE RESTRICT,
  scriptKey TEXT NOT NULL,
  inputFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  retryKey TEXT,
  createdAt TEXT NOT NULL,
  matchesJson TEXT NOT NULL CHECK(json_valid(matchesJson))
);

CREATE INDEX IF NOT EXISTS live_mixcut_formula_line_matches_fingerprint
  ON live_mixcut_formula_line_matches(projectId, inputFingerprint);

CREATE INDEX IF NOT EXISTS live_mixcut_formula_line_matches_request
  ON live_mixcut_formula_line_matches(requestId);
\`;

export const FORMULA_SPEECH_OWNER_SQL = \`${speechOwner}\`;

/**
 * 选题计划状态表（工单 08）：每个任务+批次一行，JSON 文档 + 乐观锁 revision。
 * 新装库由 v1 建表；已有 v1 库由 topic-plan-store 首次写库时按同一份 DDL 非破坏性补建
 * （只读打开旧批次不建表、不改数据）。人群/场景/痛点/买家问题等只是计划 JSON，不写回商品事实。
 */
export const LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL = \`
CREATE TABLE IF NOT EXISTS live_mixcut_viral_topic_plans (
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  documentJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(documentJson)),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(projectId, batchId)
);
\`;

export const LIVE_MIXCUT_SCHEMA_V1_SQL = \``;
    return `${header}\n${body}\`;\n`;
  } finally {
    db.close();
  }
}

function main(): void {
  const checkOnly = process.argv.includes('--check');
  const generated = buildLeanSchema();
  if (checkOnly) {
    const current = fs.existsSync(LEAN_SCHEMA_FILE) ? fs.readFileSync(LEAN_SCHEMA_FILE, 'utf8') : '';
    if (lowercase(current) !== lowercase(generated)) {
      console.error('lib/live-mixcut/schema-v1-sql.ts 与生成结果不一致，请重新生成。');
      process.exit(1);
    }
    console.log('精简结构已是最新');
    return;
  }
  fs.writeFileSync(LEAN_SCHEMA_FILE, generated, 'utf8');
  const tables = generated.match(/CREATE TABLE IF NOT EXISTS/g)?.length ?? 0;
  console.log(`已生成 ${path.relative(process.cwd(), LEAN_SCHEMA_FILE)}：${tables} 张表`);
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) main();
