import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, ensureFormulaCollection, getFormulaCollection } from './collection-store.ts';
import { normalizeStoredFormulaPreview, type FormulaImportedRow } from './import-store.ts';
import {
  allocateFormulaScriptNumbers,
  formulaScriptDisplayTitle,
  normalizeFormulaManuscriptInput,
  type FormulaManuscriptFields,
} from './script-contract.ts';
import type { FormulaManuscriptInput } from './script-rows.ts';
import { FORMULA_MAX_OUTPUTS } from './settings.ts';
import { FORMULA_WORKBOOK_LIMITS } from './workbook-budget.ts';
import type { FormulaScriptRow, FormulaWorkbookPreview } from './workbook.ts';

export const FORMULA_SCRIPT_APPEND_LIMITS = {
  bytes: FORMULA_WORKBOOK_LIMITS.bytes,
  scripts: FORMULA_WORKBOOK_LIMITS.rows,
} as const;

export interface FormulaScriptAppendInput {
  requestId: string;
  expectedRevision: number;
  scripts: unknown;
}

export interface FormulaScriptAppendReceipt {
  requestId: string;
  sessionId: string;
  scriptsSessionId: string;
  revision: number;
  appended: Array<{ key: string; scriptId: string; scriptNumber: string }>;
  appendedCount: number;
  totalCount: number;
}

interface StoredAppend {
  version: 1;
  requestId: string;
  payloadHash: string;
  previousSessionId: string | null;
  appended: Array<{ key: string; scriptId: string; scriptNumber: string }>;
  totalCount: number;
  revision: number;
}

interface SessionRow {
  id: string;
  previewJson: string;
  fingerprint: string;
  excludedKeysJson: string;
  confirmedRevision: number | null;
  state: string;
}

function invalid(message: string): never {
  throw new BatchDomainError('invalid_input', message);
}

function readAppendInput(input: FormulaScriptAppendInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('追加请求格式不正确');
  if (typeof input.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > 200
    || /[\u0000-\u001f\u007f]/.test(input.requestId)) {
    invalid('缺少有效的追加请求标识');
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    invalid('缺少有效的资料版本');
  }
  if (!Array.isArray(input.scripts) || !input.scripts.length || input.scripts.length > FORMULA_SCRIPT_APPEND_LIMITS.scripts) {
    invalid(`请提供 1–${FORMULA_SCRIPT_APPEND_LIMITS.scripts.toLocaleString('en-US')} 条完整脚本成稿`);
  }
  const normalized: FormulaManuscriptFields[] = [];
  let textBytes = 0;
  for (const [index, value] of input.scripts.entries()) {
    try {
      const item = normalizeFormulaManuscriptInput(value);
      textBytes += Buffer.byteLength(item.title, 'utf8') + Buffer.byteLength(item.bodyText, 'utf8');
      if (textBytes > FORMULA_SCRIPT_APPEND_LIMITS.bytes) {
        throw new Error(`追加内容超过 ${Math.floor(FORMULA_SCRIPT_APPEND_LIMITS.bytes / (1024 * 1024))} MiB，请分批添加`);
      }
      normalized.push(item);
    } catch (error) {
      const message = error instanceof Error ? error.message : '脚本成稿格式不正确';
      throw new BatchDomainError('invalid_input', `第 ${index + 1} 条：${message}`);
    }
  }
  return { requestId: input.requestId, expectedRevision: input.expectedRevision, normalized };
}

function requestFingerprint(requestId: string): string {
  return createHash('sha256').update(`formula-script-append/v1\0${requestId}`).digest('hex');
}

function payloadHash(scripts: readonly FormulaManuscriptFields[]): string {
  return createHash('sha256').update(JSON.stringify(scripts)).digest('hex');
}

function receiptOf(sessionId: string, meta: StoredAppend): FormulaScriptAppendReceipt {
  return {
    requestId: meta.requestId,
    sessionId,
    scriptsSessionId: sessionId,
    revision: meta.revision,
    appended: meta.appended.map(item => ({ ...item })),
    appendedCount: meta.appended.length,
    totalCount: meta.totalCount,
  };
}

function storedAppend(preview: unknown): StoredAppend | null {
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return null;
  const append = (preview as { append?: unknown }).append;
  if (!append || typeof append !== 'object' || Array.isArray(append)) return null;
  const value = append as Partial<StoredAppend>;
  if (value.version !== 1 || typeof value.requestId !== 'string' || typeof value.payloadHash !== 'string'
    || !Array.isArray(value.appended) || !Number.isSafeInteger(value.totalCount) || !Number.isSafeInteger(value.revision)) return null;
  return value as StoredAppend;
}

function findAppendRequest(db: Database.Database, collectionId: string, fingerprint: string):
  { row: SessionRow; meta: StoredAppend } | null {
  const row = db.prepare(`SELECT id,previewJson,fingerprint,excludedKeysJson,confirmedRevision,state
    FROM live_mixcut_formula_import_sessions
    WHERE collectionId=? AND kind='scripts' AND fingerprint=?
    ORDER BY createdAt, rowid LIMIT 1`).get(collectionId, fingerprint) as SessionRow | undefined;
  if (!row) return null;
  let preview: unknown;
  try { preview = JSON.parse(row.previewJson); } catch { preview = null; }
  const meta = storedAppend(preview);
  if (row.state !== 'confirmed' || !meta) throw new BatchDomainError('conflict', '追加请求记录不完整，请更换请求标识后重试');
  return { row, meta };
}

function collectUsedScriptNumbers(db: Database.Database, collectionId: string): string[] {
  const sessions = db.prepare(`SELECT previewJson FROM live_mixcut_formula_import_sessions
    WHERE collectionId=? AND kind='scripts'`).all(collectionId) as Array<{ previewJson: string }>;
  const used: string[] = [];
  for (const session of sessions) {
    try {
      const preview = JSON.parse(session.previewJson) as {
        rows?: unknown;
        manuscripts?: unknown;
      };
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

function loadCurrentScriptSession(db: Database.Database, collectionId: string, sessionId: string): SessionRow {
  const row = db.prepare(`SELECT id,previewJson,fingerprint,excludedKeysJson,confirmedRevision,state
    FROM live_mixcut_formula_import_sessions
    WHERE id=? AND collectionId=? AND kind='scripts' AND state='confirmed'`).get(sessionId, collectionId) as SessionRow | undefined;
  if (!row) throw new BatchDomainError('conflict', '当前脚本表引用不完整，请刷新后重试');
  return row;
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function copyScriptLineMaps(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string): void {
  if (!hasTable(db, 'live_mixcut_formula_script_line_maps')) return;
  db.prepare(`INSERT INTO live_mixcut_formula_script_line_maps
    (collectionId,scriptsSessionId,scriptKey,linesJson,updatedAt)
    SELECT collectionId,?,scriptKey,linesJson,updatedAt FROM live_mixcut_formula_script_line_maps
    WHERE collectionId=? AND scriptsSessionId=?`)
    .run(newSessionId, collectionId, oldSessionId);
}

function copyExternalNarrations(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string): void {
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

function copyCurrentSettings(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string,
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

function copyCurrentSelectionRules(db: Database.Database, collectionId: string, oldSessionId: string, newSessionId: string,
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

/**
 * 两列 Excel 导入与手动批量共用的一次追加提交。
 *
 * 只接收完整成稿；同一事务内生成新的已确认脚本会话并追加到旧稿之后。
 * 已提交的请求标识按批次幂等返回；复用同一标识提交不同内容会冲突且不写库。
 */
export function appendFormulaScripts(db: Database.Database, projectId: string, batchId: string,
  input: FormulaScriptAppendInput): FormulaScriptAppendReceipt {
  const request = readAppendInput(input);
  const fingerprint = requestFingerprint(request.requestId);
  const nextPayloadHash = payloadHash(request.normalized);
  return db.transaction(() => {
    const project = db.prepare('SELECT 1 FROM live_mixcut_projects WHERE id=? AND deletedAt IS NULL').get(projectId);
    if (!project) throw new BatchDomainError('not_found', '任务不存在或已删除');
    assertFormulaBatch(db, projectId, batchId, false);
    const existingCollection = getFormulaCollection(db, projectId, batchId);
    if (existingCollection) {
      const previous = findAppendRequest(db, existingCollection.id, fingerprint);
      if (previous) {
        if (previous.meta.requestId !== request.requestId) {
          throw new BatchDomainError('conflict', '追加请求标识发生冲突，请更换后重试');
        }
        if (previous.meta.payloadHash !== nextPayloadHash) {
          throw new BatchDomainError('conflict', '同一请求标识不能用于不同的追加内容，请重新发起添加');
        }
        return receiptOf(previous.row.id, previous.meta);
      }
    }

    assertFormulaBatch(db, projectId, batchId, true);
    const current = getFormulaCollection(db, projectId, batchId);
    const currentRevision = current?.revision ?? 0;
    if (currentRevision !== request.expectedRevision) {
      throw new BatchDomainError('conflict', '资料已在其他页面更新，请刷新后重试');
    }
    if (current) {
      const pending = db.prepare(`SELECT 1 FROM live_mixcut_formula_import_sessions
        WHERE collectionId=? AND kind='scripts' AND state='draft' AND baseRevision=? LIMIT 1`)
        .get(current.id, current.revision);
      if (pending) throw new BatchDomainError('conflict', '还有待确认的脚本预览，请先处理当前预览再追加');
    }

    const collection = current ?? ensureFormulaCollection(db, projectId, batchId);
    const oldSession = current?.scriptsSessionId
      ? loadCurrentScriptSession(db, collection.id, current.scriptsSessionId) : null;
    let oldPreview: FormulaWorkbookPreview<FormulaImportedRow> | null = null;
    if (oldSession) {
      try {
        oldPreview = normalizeStoredFormulaPreview(db, projectId, batchId, oldSession.id,
          JSON.parse(oldSession.previewJson) as FormulaWorkbookPreview<FormulaImportedRow>);
      } catch {
        throw new BatchDomainError('conflict', '当前脚本表无法读取，请刷新后重试');
      }
    }
    const oldRows = (oldPreview?.rows ?? []).filter((row): row is FormulaScriptRow =>
      Boolean(row) && typeof row === 'object' && 'scriptNumber' in row);
    if (oldPreview && oldRows.length !== oldPreview.rows.length) {
      throw new BatchDomainError('conflict', '当前脚本表包含无法识别的行，请刷新后重试');
    }

    const scriptNumbers = allocateFormulaScriptNumbers(collectUsedScriptNumbers(db, collection.id), request.normalized.length);
    const appendedManuscripts: FormulaManuscriptInput[] = request.normalized.map((fields, index) => {
      const scriptId = `manuscript:${randomUUID()}`;
      return {
        key: scriptId,
        scriptId,
        scriptNumber: scriptNumbers[index]!,
        origin: 'manuscript',
        requiresLineMatching: true,
        original: { ...fields },
        values: { ...fields },
        edits: [],
      };
    });
    const appendedRows: FormulaScriptRow[] = appendedManuscripts.map((item, index) => ({
      key: item.key,
      scriptId: item.scriptId,
      source: { sheet: '脚本成稿', row: oldRows.length + index + 1, cells: {} },
      scriptNumber: item.scriptNumber,
      origin: 'manuscript',
      requiresLineMatching: true,
      title: item.values.title,
      displayTitle: formulaScriptDisplayTitle(item.values),
      bodyText: item.values.bodyText,
      codes: [],
    }));
    const nextRevision = currentRevision + 1;
    const nextSessionId = randomUUID();
    const now = new Date().toISOString();
    const append: StoredAppend = {
      version: 1,
      requestId: request.requestId,
      payloadHash: nextPayloadHash,
      previousSessionId: oldSession?.id ?? null,
      appended: appendedManuscripts.map(item => ({
        key: item.key, scriptId: item.scriptId, scriptNumber: item.scriptNumber,
      })),
      totalCount: oldRows.length + appendedRows.length,
      revision: nextRevision,
    };
    const preview: FormulaWorkbookPreview<FormulaImportedRow> & { append?: StoredAppend } = {
      kind: 'scripts',
      fingerprint,
      extraction: oldPreview?.extraction ?? 'manuscript',
      mapping: oldPreview?.mapping ? [...oldPreview.mapping] : [],
      sheets: oldPreview?.sheets ? [...oldPreview.sheets] : [],
      rowCount: (oldPreview?.rowCount ?? oldRows.length) + appendedRows.length,
      rows: [...oldRows, ...appendedRows],
      issues: oldPreview?.issues ? [...oldPreview.issues] : [],
      ...(oldPreview ? (oldPreview.scriptInputs ? { scriptInputs: [...oldPreview.scriptInputs] } : {}) : { scriptInputs: [] }),
      manuscripts: [...(oldPreview?.manuscripts ?? []), ...appendedManuscripts],
      ...(oldSession ? { revisionOf: oldSession.id } : {}),
      append,
    };
    db.prepare(`INSERT INTO live_mixcut_formula_import_sessions
      (id,collectionId,kind,fingerprint,filename,baseRevision,previewJson,state,excludedKeysJson,confirmedRevision,createdAt,workbookBytes,draftRevision,extractionJson)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      nextSessionId, collection.id, 'scripts', fingerprint, '追加脚本', currentRevision,
      JSON.stringify(preview), 'confirmed', oldSession?.excludedKeysJson ?? '[]', nextRevision, now, null, 0, null,
    );
    db.prepare(`UPDATE live_mixcut_formula_collections SET scriptsSessionId=?,revision=?,updatedAt=? WHERE id=?`)
      .run(nextSessionId, nextRevision, now, collection.id);
    if (oldSession) {
      const excludedKeysJson = oldSession.excludedKeysJson;
      copyScriptLineMaps(db, collection.id, oldSession.id, nextSessionId);
      copyExternalNarrations(db, collection.id, oldSession.id, nextSessionId);
      copyCurrentSettings(db, collection.id, oldSession.id, nextSessionId, oldRows, excludedKeysJson, now);
      copyCurrentSelectionRules(db, collection.id, oldSession.id, nextSessionId, now);
    }
    return receiptOf(nextSessionId, append);
  }).immediate();
}
