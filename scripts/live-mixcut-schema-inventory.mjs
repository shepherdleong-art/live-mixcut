#!/usr/bin/env node
/**
 * 实拍混剪数据库盘点：表数 / 行数 / 资产指纹。
 *
 * 用法：node scripts/live-mixcut-schema-inventory.mjs <workbench.db> [--out <json>]
 *
 * 只读打开目标库，不写任何文件（除 --out 指定的报告）。密钥类列只输出
 * 「是否为空」与 sha256 摘要，禁止把明文写进报告。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const MIGRATION_TABLES = new Set([
  'app_schema_migrations',
  'live_mixcut_schema_migrations',
  'usage_schema_migrations',
]);

const USAGE_TABLES = new Set([
  'usage_ledger',
  'usage_call_events',
  'usage_backfill_state',
]);

/** 应用配置与资产库：不进「实拍混剪核心业务表」计数，但必须整体保留。 */
const APP_CONFIG_TABLES = new Set([
  'script_providers',
  'live_mixcut_asr_providers',
  'final_edit_tts_providers',
  'final_edit_bgm_tracks',
  'final_edit_title_presets',
  'font_favorites',
  'live_mixcut_viral_template_libraries',
  'live_mixcut_viral_template_entries',
  'live_mixcut_lut_catalog',
  'job_logs',
]);

export function classifyTable(name) {
  if (MIGRATION_TABLES.has(name)) return 'migrationMetadata';
  if (USAGE_TABLES.has(name)) return 'usage';
  if (APP_CONFIG_TABLES.has(name)) return 'appConfig';
  if (name.startsWith('live_mixcut_')) return 'business';
  return 'other';
}

function sha256Json(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
}

function objectCounts(db) {
  const rows = db.prepare("SELECT type, count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' GROUP BY type").all();
  const counts = { table: 0, view: 0, trigger: 0, index: 0 };
  for (const row of rows) counts[row.type] = row.n;
  return counts;
}

function countRows(db, table) {
  try {
    return db.prepare(`SELECT count(*) AS n FROM ${JSON.stringify(table)}`).get().n;
  } catch {
    return null;
  }
}

function queryAll(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return null;
  }
}

function hasTable(db, table, names) {
  return names.includes(table);
}

function columnsOf(db, table, names) {
  if (!hasTable(db, table, names)) return [];
  return db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all().map((column) => column.name);
}

const pick = (row, columns) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));

/**
 * 资产指纹：按列白名单取行，逐行哈希后整体哈希。
 * 密钥列只记「是否为空」；路径列按原文参与哈希，报告里只出现哈希。
 */
function assetFingerprints(db, names) {
  const assets = {};

  if (hasTable(db, 'script_providers', names)) {
    const columns = ['id', 'name', 'type', 'apiStyle', 'baseUrl', 'model', 'keyEnv', 'baseUrlEnv', 'modelEnv',
      'defaultBaseUrl', 'defaultModel', 'maxTokens', 'enabled', 'isBuiltin', 'supportsVision',
      'visionCostPerRequest', 'executionScope'];
    const rows = queryAll(db, `SELECT ${columns.join(',')}, apiKey FROM script_providers ORDER BY id`) ?? [];
    assets.scriptProviders = {
      rows: rows.length,
      fingerprint: sha256Json(rows.map((row) => pick(row, columns))),
      rowsWithStoredKey: rows.filter((row) => String(row.apiKey ?? '').trim() !== '').length,
      keyDigest: sha256Json(rows.map((row) => [row.id, String(row.apiKey ?? '').trim() !== ''])),
    };
  }

  if (hasTable(db, 'live_mixcut_asr_providers', names)) {
    const columns = ['id', 'name', 'baseUrl', 'keyEnv', 'resourceId', 'model', 'enabled'];
    const rows = queryAll(db, `SELECT ${columns.join(',')}, apiKey FROM live_mixcut_asr_providers ORDER BY id`) ?? [];
    assets.asrProviders = {
      rows: rows.length,
      fingerprint: sha256Json(rows.map((row) => pick(row, columns))),
      rowsWithStoredKey: rows.filter((row) => String(row.apiKey ?? '').trim() !== '').length,
    };
  }

  if (hasTable(db, 'final_edit_tts_providers', names)) {
    const columns = ['id', 'name', 'type', 'baseUrl', 'keyEnv', 'model', 'enabled', 'isBuiltin',
      'costPerThousandCharacters', 'createdAt', 'updatedAt'];
    const rows = queryAll(db, `SELECT ${columns.join(',')}, apiKey FROM final_edit_tts_providers ORDER BY id`) ?? [];
    assets.ttsProviders = {
      rows: rows.length,
      fingerprint: sha256Json(rows.map((row) => pick(row, columns))),
      rowsWithStoredKey: rows.filter((row) => String(row.apiKey ?? '').trim() !== '').length,
    };
  }

  if (hasTable(db, 'final_edit_bgm_tracks', names)) {
    const rows = queryAll(db, `SELECT id, relativePath, fileFingerprint, durationUs, format, loudnessJson, status,
      errorMessage, scannedAt FROM final_edit_bgm_tracks ORDER BY id`) ?? [];
    assets.bgmTracks = {
      rows: rows.length,
      fingerprint: sha256Json(rows),
      relativePaths: rows.map((row) => row.relativePath),
    };
  }

  if (hasTable(db, 'final_edit_title_presets', names)) {
    const rows = queryAll(db, 'SELECT id, name, stylesByPresetJson, createdAt, updatedAt FROM final_edit_title_presets ORDER BY id') ?? [];
    assets.titlePresets = { rows: rows.length, fingerprint: sha256Json(rows) };
  }

  if (hasTable(db, 'font_favorites', names)) {
    const rows = queryAll(db, 'SELECT identity, family, favorite, updatedAt FROM font_favorites ORDER BY identity') ?? [];
    assets.fontFavorites = { rows: rows.length, fingerprint: sha256Json(rows) };
  }

  if (hasTable(db, 'live_mixcut_viral_template_libraries', names)) {
    const libraries = queryAll(db, 'SELECT id, revision, sourceFilename, sourceFingerprint, reportJson, importedAt FROM live_mixcut_viral_template_libraries ORDER BY revision') ?? [];
    const entryColumns = ['id', 'libraryId', 'sourceRow', 'sourceTemplateId', 'category', 'subCategory', 'name', 'title',
      'refText', 'structureText', 'structureSummary', 'status', 'statusReason', 'disabled', 'createdAt', 'scriptCode'];
    const available = columnsOf(db, 'live_mixcut_viral_template_entries', names);
    const selected = entryColumns.filter((column) => available.includes(column));
    const entries = queryAll(db, `SELECT ${selected.join(',')} FROM live_mixcut_viral_template_entries
      ORDER BY libraryId, sourceRow`) ?? [];
    const perLibrary = libraries.map((library) => {
      const own = entries.filter((entry) => entry.libraryId === library.id);
      return { id: library.id, revision: library.revision, entries: own.length, disabled: own.filter((entry) => entry.disabled === 1).length };
    });
    assets.viralTemplates = {
      libraries: libraries.length,
      entries: entries.length,
      perLibrary,
      libraryFingerprint: sha256Json(libraries),
      entryFingerprint: sha256Json(entries),
      contentFingerprint: sha256Json(entries.map((entry) => [entry.id, entry.libraryId, entry.sourceRow, entry.scriptCode, entry.status, entry.disabled])),
    };
  }

  const lutTable = hasTable(db, 'live_mixcut_lut_catalog', names) ? 'live_mixcut_lut_catalog'
    : hasTable(db, 'live_mixcut_luts', names) ? 'live_mixcut_luts' : null;
  if (lutTable) {
    const rows = queryAll(db, `SELECT id, contentFingerprint, displayName, relativePath, fileSizeBytes, status FROM ${lutTable} ORDER BY id`) ?? [];
    assets.luts = {
      table: lutTable,
      rows: rows.length,
      fingerprint: sha256Json(rows),
      projectIds: [...new Set((queryAll(db, `SELECT projectId FROM ${lutTable}`) ?? []).map((row) => row.projectId).filter(Boolean))].length,
    };
  }

  return assets;
}

export function inventoryDatabase(db, options = {}) {
  const names = tableNames(db);
  const tables = names.map((name) => ({ name, category: classifyTable(name), rows: countRows(db, name) }));
  const totals = { all: tables.length, business: 0, appConfig: 0, usage: 0, migrationMetadata: 0, other: 0 };
  for (const table of tables) totals[table.category] += 1;
  const pageCount = db.pragma('page_count', { simple: true });
  const pageSize = db.pragma('page_size', { simple: true });
  return {
    generatedAt: new Date().toISOString(),
    databaseFile: options.databaseFile ?? null,
    bytes: options.bytes ?? null,
    journalMode: db.pragma('journal_mode', { simple: true }),
    pageCount,
    pageSize,
    objects: objectCounts(db),
    totals,
    tables,
    assets: assetFingerprints(db, names),
    aggregated: options.extra ?? undefined,
  };
}

function main() {
  const [, , databaseFile, ...rest] = process.argv;
  if (!databaseFile) {
    console.error('用法: node scripts/live-mixcut-schema-inventory.mjs <workbench.db> [--out report.json]');
    process.exit(2);
  }
  const outIndex = rest.indexOf('--out');
  const db = new Database(databaseFile, { readonly: true, fileMustExist: true });
  try {
    const report = inventoryDatabase(db, { databaseFile: path.resolve(databaseFile), bytes: fs.statSync(databaseFile).size });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (outIndex >= 0 && rest[outIndex + 1]) {
      fs.mkdirSync(path.dirname(path.resolve(rest[outIndex + 1])), { recursive: true });
      fs.writeFileSync(rest[outIndex + 1], text, 'utf8');
    }
    console.log(JSON.stringify({ totals: report.totals, objects: report.objects, bytes: report.bytes }));
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
