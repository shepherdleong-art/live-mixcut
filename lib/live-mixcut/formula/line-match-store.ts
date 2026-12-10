/**
 * 逐句配镜结果的存取。
 *
 * 一份记录对应「一次生成请求里的一条成片」，保存每句的候选、核验结论、选中的
 * 素材与原片时段，以及这次判断用的输入指纹和模型身份。选片、进度、预览和人工
 * 补镜都读这一份，不再各自按编号重新猜。
 *
 * 同稿、同素材依据、同模型的判断按 `inputFingerprint` 跨请求复用：重复点击不会
 * 再调一次模型。写入一律带 `revision` 比较，迟到的旧结果不能覆盖较新的匹配。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL } from '../schema-v1-sql.ts';
import type { FormulaLineMatchDocument } from './line-matching.ts';

export interface FormulaStoredLineMatch {
  id: string;
  planId: string;
  projectId: string;
  batchId: string;
  requestId: string;
  scriptKey: string;
  inputFingerprint: string;
  modelIdentityJson: string | null;
  revision: number;
  retryKey: string | null;
  createdAt: string;
  document: FormulaLineMatchDocument;
}

interface MatchRow {
  id: string; planId: string; projectId: string; batchId: string; requestId: string; scriptKey: string;
  inputFingerprint: string; modelIdentityJson: string | null; revision: number; retryKey: string | null;
  createdAt: string; matchesJson: string;
}

/** 已升级到 v1 的库不会重跑建表 SQL；这里按同一份 DDL 补建，只加不删。 */
const ensured = new WeakSet<Database.Database>();

export function ensureFormulaLineMatchTable(db: Database.Database): void {
  if (ensured.has(db)) return;
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_formula_line_matches'").get();
  if (!exists) db.exec(LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL);
  ensured.add(db);
}

function toStored(row: MatchRow): FormulaStoredLineMatch {
  return {
    id: row.id, planId: row.planId, projectId: row.projectId, batchId: row.batchId, requestId: row.requestId,
    scriptKey: row.scriptKey, inputFingerprint: row.inputFingerprint,
    modelIdentityJson: row.modelIdentityJson, revision: row.revision, retryKey: row.retryKey,
    createdAt: row.createdAt, document: JSON.parse(row.matchesJson) as FormulaLineMatchDocument,
  };
}

export function readFormulaLineMatch(db: Database.Database, planId: string): FormulaStoredLineMatch | null {
  ensureFormulaLineMatchTable(db);
  const row = db.prepare('SELECT * FROM live_mixcut_formula_line_matches WHERE planId=?').get(planId) as MatchRow | undefined;
  return row ? toStored(row) : null;
}

export function readFormulaLineMatchesForRequest(db: Database.Database, requestId: string): FormulaStoredLineMatch[] {
  ensureFormulaLineMatchTable(db);
  const rows = db.prepare(`SELECT * FROM live_mixcut_formula_line_matches WHERE requestId=?
    ORDER BY createdAt, rowid`).all(requestId) as MatchRow[];
  return rows.map(toStored);
}

export function formulaLineMatchUsage(db: Database.Database, requestId: string, exceptPlanId: string): Map<string, number> {
  ensureFormulaLineMatchTable(db);
  const rows = db.prepare(`SELECT json_extract(line.value,'$.assetId') AS asset, count(*) AS uses
    FROM live_mixcut_formula_line_matches m, json_each(m.matchesJson,'$.lines') line
    WHERE m.requestId=? AND m.planId<>? AND json_extract(line.value,'$.assetId') IS NOT NULL
    GROUP BY asset`).all(requestId, exceptPlanId) as Array<{ asset: string; uses: number }>;
  return new Map(rows.map(row => [row.asset, row.uses]));
}

/** 可复用的判断：同任务、同输入指纹、且那次判断是完整跑完的（失败结果不能当依据）。 */
export function findCachedFormulaLineMatch(db: Database.Database, projectId: string, inputFingerprint: string): FormulaStoredLineMatch | null {
  ensureFormulaLineMatchTable(db);
  const rows = db.prepare(`SELECT * FROM live_mixcut_formula_line_matches
    WHERE projectId=? AND inputFingerprint=? AND json_extract(matchesJson,'$.status')='complete'
    ORDER BY createdAt DESC, rowid DESC LIMIT 1`).get(projectId, inputFingerprint) as MatchRow | undefined;
  return rows ? toStored(rows) : null;
}

export function insertFormulaLineMatch(db: Database.Database, input: {
  planId: string; projectId: string; batchId: string; requestId: string; scriptKey: string;
  inputFingerprint: string; modelIdentityJson: string | null; document: FormulaLineMatchDocument; retryKey?: string;
}): void {
  ensureFormulaLineMatchTable(db);
  db.prepare(`INSERT INTO live_mixcut_formula_line_matches
    (planId,id,projectId,batchId,requestId,scriptKey,inputFingerprint,modelIdentityJson,revision,retryKey,createdAt,matchesJson)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(input.planId, randomUUID(), input.projectId, input.batchId, input.requestId,
    input.scriptKey, input.inputFingerprint, input.modelIdentityJson, input.document.revision, input.retryKey ?? null,
    input.document.createdAt, JSON.stringify(input.document));
}

/**
 * 用 revision 比较写入新一份匹配：只有当前仍是 `expectedRevision` 时才落库。
 * 返回 false 表示别处已经写入了更新的结果，这次迟到的匹配不能覆盖它。
 */
export function replaceFormulaLineMatch(db: Database.Database, input: {
  planId: string; expectedRevision: number; document: FormulaLineMatchDocument;
  modelIdentityJson: string | null; retryKey: string | null;
}): boolean {
  ensureFormulaLineMatchTable(db);
  const result = db.prepare(`UPDATE live_mixcut_formula_line_matches SET revision=?,matchesJson=?,modelIdentityJson=?,
    retryKey=?,createdAt=?,inputFingerprint=? WHERE planId=? AND revision=?`).run(input.document.revision, JSON.stringify(input.document),
    input.modelIdentityJson, input.retryKey, input.document.createdAt, input.document.inputFingerprint, input.planId, input.expectedRevision);
  return result.changes > 0;
}

/** 手动补镜等逐句决定会推进版本：旧匹配不能覆盖新的人工结果。 */
export function bumpFormulaLineMatchRevision(db: Database.Database, planId: string): void {
  ensureFormulaLineMatchTable(db);
  db.prepare('UPDATE live_mixcut_formula_line_matches SET revision=revision+1 WHERE planId=?').run(planId);
}
