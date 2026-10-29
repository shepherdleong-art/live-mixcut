import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { dataRoot } from './data-root.ts';
import { initUsageSchema } from './usage-schema.ts';
import { seedAuxiliaryProviders } from './seed.ts';
import { processLifecycle } from './process-lifecycle.ts';
const usageReadyInThisBundle = new WeakSet<Database.Database>();

/** Independent application core. Live-mixcut migrations retain their own safety gate. */
export function getDb(): Database.Database {
 const file = path.join(dataRoot(), 'data', 'workbench.db');
 const cached = processLifecycle.databases.get(file);
 if (cached) {
  if (!usageReadyInThisBundle.has(cached)) { initUsageSchema(cached); usageReadyInThisBundle.add(cached); }
  return cached;
 }
 if (processLifecycle.shuttingDown) throw new Error('实拍服务正在退出，数据库连接已关闭');
 fs.mkdirSync(path.dirname(file), { recursive: true });
 const opened = new Database(file);
 try {
  opened.pragma('journal_mode = WAL');
  opened.pragma('foreign_keys = ON');
  opened.exec('CREATE TABLE IF NOT EXISTS app_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  const coreReady = opened.prepare('SELECT 1 FROM app_schema_migrations WHERE version = 1').get();
  if (!coreReady) opened.transaction(() => {
   opened.exec(`
    CREATE TABLE IF NOT EXISTS script_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'openai-compatible',
      apiStyle TEXT NOT NULL DEFAULT 'openai-compatible',
      baseUrl TEXT NOT NULL DEFAULT '',
      apiKey TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      keyEnv TEXT NOT NULL DEFAULT '',
      baseUrlEnv TEXT NOT NULL DEFAULT '',
      modelEnv TEXT NOT NULL DEFAULT '',
      defaultBaseUrl TEXT NOT NULL DEFAULT '',
      defaultModel TEXT NOT NULL DEFAULT '',
      maxTokens INTEGER NOT NULL DEFAULT 8192,
      enabled INTEGER NOT NULL DEFAULT 1,
      isBuiltin INTEGER NOT NULL DEFAULT 1,
      supportsVision INTEGER NOT NULL DEFAULT 0,
      visionCostPerRequest REAL NOT NULL DEFAULT 0,
      executionScope TEXT NOT NULL DEFAULT 'external'
        CHECK(executionScope IN ('external','company'))
    );
    CREATE TABLE IF NOT EXISTS job_logs (
      id TEXT PRIMARY KEY,
      jobId TEXT,
      projectId TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
CREATE TABLE IF NOT EXISTS final_edit_bgm_tracks (
 id TEXT PRIMARY KEY, relativePath TEXT NOT NULL, fileFingerprint TEXT NOT NULL UNIQUE,
 durationUs INTEGER NOT NULL, format TEXT NOT NULL, loudnessJson TEXT NOT NULL DEFAULT '{}',
 status TEXT NOT NULL, errorMessage TEXT, scannedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS final_edit_title_presets (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, stylesByPresetJson TEXT NOT NULL,
 createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS final_edit_tts_providers (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, baseUrl TEXT NOT NULL,
 apiKey TEXT NOT NULL DEFAULT '', keyEnv TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1, isBuiltin INTEGER NOT NULL DEFAULT 1,
 costPerThousandCharacters REAL NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS font_favorites (
 identity TEXT PRIMARY KEY, family TEXT NOT NULL, favorite INTEGER NOT NULL CHECK(favorite IN (0,1)), updatedAt INTEGER NOT NULL
);

  `);
   opened.prepare('INSERT INTO app_schema_migrations (version, appliedAt) VALUES (1, ?)').run(new Date().toISOString());
  })();
  initUsageSchema(opened);
  usageReadyInThisBundle.add(opened);
  seedAuxiliaryProviders(opened);
  processLifecycle.databases.set(file, opened);
  return opened;
 } catch (error) {
  opened.close();
  throw error;
 }
}
export function closeDb(): void {
 const file = path.join(dataRoot(), 'data', 'workbench.db');
 processLifecycle.databases.get(file)?.close();
 processLifecycle.databases.delete(file);
}
