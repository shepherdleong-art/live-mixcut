import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { FORMULA_MAX_OUTPUTS } from './settings.ts';
import type { FormulaScriptRow } from './workbook.ts';

function validSavedSelections(contentJson: string, oldRows: readonly FormulaScriptRow[], excludedKeysJson: string): boolean {
  try {
    const excluded = new Set(JSON.parse(excludedKeysJson) as string[]);
    const keys = new Set(oldRows.filter(row => !excluded.has(row.key)).map(row => row.key));
    const content = JSON.parse(contentJson) as { selections?: unknown };
    if (!Array.isArray(content.selections) || !content.selections.length || content.selections.length > FORMULA_MAX_OUTPUTS) return false;
    const seen = new Set<string>();
    let total = 0;
    for (const value of content.selections) {
      const item = value as { key?: unknown; copies?: unknown } | null;
      if (!item || typeof item.key !== 'string' || !keys.has(item.key) || seen.has(item.key)
        || !Number.isSafeInteger(item.copies) || (item.copies as number) < 1) return false;
      seen.add(item.key);
      total += item.copies as number;
      if (total > FORMULA_MAX_OUTPUTS) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function copyCurrentSettings(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string,
  oldRows: readonly FormulaScriptRow[], excludedKeysJson: string, now: string): void {
  const row = db.prepare(`SELECT id,revision,scriptsSessionId,contentJson
    FROM live_mixcut_formula_settings WHERE collectionId=? ORDER BY revision DESC LIMIT 1`)
    .get(collectionId) as { id: string; revision: number; scriptsSessionId: string; contentJson: string } | undefined;
  if (!row || row.scriptsSessionId !== oldSessionId) return;
  if (!validSavedSelections(row.contentJson, oldRows, excludedKeysJson)) return;
  db.prepare(`INSERT INTO live_mixcut_formula_settings
    (id,collectionId,revision,scriptsSessionId,contentJson,createdAt) VALUES (?,?,?,?,?,?)`)
    .run(randomUUID(), collectionId, row.revision + 1, newSessionId, row.contentJson, now);
}

export function copyCurrentSelectionRules(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string,
  now: string): void {
  const row = db.prepare(`SELECT id,revision,scriptsSessionId,contentJson,formatVersion
    FROM live_mixcut_formula_selection_rules WHERE collectionId=? ORDER BY revision DESC LIMIT 1`)
    .get(collectionId) as { id: string; revision: number; scriptsSessionId: string | null; contentJson: string; formatVersion: 1 | 2 } | undefined;
  if (!row || row.scriptsSessionId !== oldSessionId) return;
  try { JSON.parse(row.contentJson); } catch { return; }
  db.prepare(`INSERT INTO live_mixcut_formula_selection_rules
    (id,collectionId,revision,scriptsSessionId,contentJson,createdAt,formatVersion) VALUES (?,?,?,?,?,?,?)`)
    .run(randomUUID(), collectionId, row.revision + 1, newSessionId, row.contentJson, now, row.formatVersion === 2 ? 2 : 1);
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/** 收集批次内所有脚本会话已分配的序号，供后续新稿避让。 */
export function collectFormulaUsedScriptNumbers(db: Database.Database, collectionId: string): string[] {
  const sessions = db.prepare(`SELECT previewJson FROM live_mixcut_formula_import_sessions
    WHERE collectionId=? AND kind='scripts'`).all(collectionId) as Array<{ previewJson: string }>;
  const used: string[] = [];
  for (const session of sessions) {
    try {
      const preview = JSON.parse(session.previewJson) as { rows?: unknown; manuscripts?: unknown };
      const add = (value: unknown) => {
        const number = (value as { scriptNumber?: unknown } | null)?.scriptNumber;
        if (typeof number === 'string' && number) used.push(number);
      };
      if (Array.isArray(preview.rows)) preview.rows.forEach(add);
      if (Array.isArray(preview.manuscripts)) preview.manuscripts.forEach(add);
    } catch {
      continue;
    }
  }
  return used;
}

/** 把旧脚本会话的逐句映射原样复制到新会话，保持同一事务语义。 */
export function copyFormulaScriptLineMaps(db: Database.Database, collectionId: string,
  oldSessionId: string, newSessionId: string): void {
  if (!hasTable(db, 'live_mixcut_formula_script_line_maps')) return;
  db.prepare(`INSERT INTO live_mixcut_formula_script_line_maps
    (collectionId,scriptsSessionId,scriptKey,linesJson,updatedAt)
    SELECT collectionId,?,scriptKey,linesJson,updatedAt FROM live_mixcut_formula_script_line_maps
    WHERE collectionId=? AND scriptsSessionId=?`)
    .run(newSessionId, collectionId, oldSessionId);
}

/** 把旧脚本会话的外部配音记录复制到新会话。 */
export function copyFormulaExternalNarrations(db: Database.Database, collectionId: string,
  oldSessionId: string, newSessionId: string): void {
  if (!hasTable(db, 'live_mixcut_formula_external_narrations')) return;
  const rows = db.prepare(`SELECT scriptKey,revision,baseInputRevision,inputHash,contentJson,createdAt
    FROM live_mixcut_formula_external_narrations WHERE collectionId=? AND scriptsSessionId=?`)
    .all(collectionId, oldSessionId) as Array<{
      scriptKey: string; revision: number; baseInputRevision: number; inputHash: string; contentJson: string; createdAt: string;
    }>;
  const insert = db.prepare(`INSERT INTO live_mixcut_formula_external_narrations
    (id,collectionId,scriptsSessionId,scriptKey,revision,baseInputRevision,inputHash,contentJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const row of rows) {
    insert.run(randomUUID(), collectionId, newSessionId, row.scriptKey, row.revision,
      row.baseInputRevision, row.inputHash, row.contentJson, row.createdAt);
  }
}
