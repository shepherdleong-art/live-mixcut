import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import {
  FORMULA_MATERIAL_FOLDER_IDS,
  normalizeFormulaMaterialFolders,
  type FormulaMaterialFolder,
  type FormulaMaterialFolderBatchResult,
  type FormulaMaterialFolderUndoChange,
  type FormulaMaterialFolderUndoResult,
  type FormulaMaterialFolderWriteChange,
  type FormulaMaterialFolderWriteIntent,
} from './material-folders.ts';

/**
 * 素材用途的字段级持久化。每个「资料集合＋素材身份」都有一条版本锚点，
 * 因此空用途（人工清空）也有 revision；归属行只表达实际选中的七类用途。
 * 此模块不读写 material profiles、画面分析、原声、编号或媒体文件。
 */
export interface FormulaMaterialFolderAssignment {
  assetId: string;
  folders: FormulaMaterialFolder[];
  revision: number;
  updatedAt: string | null;
  origin: 'manual' | 'ai' | null;
}

interface FolderSetRow {
  assetId: string;
  revision: number;
  updatedAt: string;
  origin: 'manual' | 'ai';
}

interface FolderRow {
  assetId: string;
  folder: string;
}

export function readFormulaMaterialFolderAssignments(
  db: Database.Database,
  collectionId: string,
  assetIds: readonly string[],
): Map<string, FormulaMaterialFolderAssignment> {
  const uniqueAssetIds = [...new Set(assetIds)];
  if (!uniqueAssetIds.length) return new Map();
  const placeholders = uniqueAssetIds.map(() => '?').join(',');
  const sets = db.prepare(`SELECT assetId, revision, updatedAt, origin
    FROM live_mixcut_formula_material_folder_sets
    WHERE collectionId=? AND assetId IN (${placeholders})`).all(collectionId, ...uniqueAssetIds) as FolderSetRow[];
  const rows = db.prepare(`SELECT assetId, folder
    FROM live_mixcut_formula_material_folders
    WHERE collectionId=? AND assetId IN (${placeholders})`).all(collectionId, ...uniqueAssetIds) as FolderRow[];
  const byAsset = new Map<string, FormulaMaterialFolder[]>();
  for (const row of rows) {
    if (!FORMULA_MATERIAL_FOLDER_IDS.includes(row.folder as FormulaMaterialFolder)) continue;
    const current = byAsset.get(row.assetId) ?? [];
    current.push(row.folder as FormulaMaterialFolder);
    byAsset.set(row.assetId, current);
  }
  return new Map(sets.map(row => [row.assetId, {
    assetId: row.assetId,
    folders: normalizeFormulaMaterialFolders(byAsset.get(row.assetId) ?? []),
    revision: row.revision,
    updatedAt: row.updatedAt,
    origin: row.origin,
  }]));
}

function assertAssetInCollection(db: Database.Database, collectionId: string, assetId: string): void {
  const row = db.prepare(`SELECT 1 FROM live_mixcut_formula_asset_bindings
    WHERE collectionId=? AND assetId=? LIMIT 1`).get(collectionId, assetId);
  if (!row) throw new BatchDomainError('not_found', '素材不在当前资料集合中');
}

function currentFolderRevision(db: Database.Database, collectionId: string, assetId: string): number {
  const row = db.prepare(`SELECT revision FROM live_mixcut_formula_material_folder_sets
    WHERE collectionId=? AND assetId=?`).get(collectionId, assetId) as { revision: number } | undefined;
  return row?.revision ?? 0;
}

function currentFolders(db: Database.Database, collectionId: string, assetId: string): FormulaMaterialFolder[] {
  const rows = db.prepare(`SELECT folder FROM live_mixcut_formula_material_folders
    WHERE collectionId=? AND assetId=? ORDER BY folder`).all(collectionId, assetId) as Array<{ folder: string }>;
  return normalizeFormulaMaterialFolders(rows.map(row => row.folder));
}

const sameFolders = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((folder, index) => folder === right[index]);

function normalizeWriteIntent(input: {
  assetId: string;
  folders: readonly unknown[];
  expectedRevision: number;
}): FormulaMaterialFolderWriteIntent {
  if (typeof input.assetId !== 'string' || !input.assetId) {
    throw new BatchDomainError('invalid_input', '缺少素材身份');
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new BatchDomainError('invalid_input', '缺少有效的用途版本');
  }
  try {
    if (!Array.isArray(input.folders)) throw new Error();
    return {
      assetId: input.assetId,
      expectedRevision: input.expectedRevision,
      folders: normalizeFormulaMaterialFolders(input.folders),
    };
  } catch {
    throw new BatchDomainError('invalid_input', '素材文件夹格式无效');
  }
}

function assertUniqueAssetIds(items: readonly { assetId: string }[]): void {
  if (new Set(items.map(item => item.assetId)).size !== items.length) {
    throw new BatchDomainError('invalid_input', '同一批用途修改不能重复包含同一素材');
  }
}

function writeFolders(
  db: Database.Database,
  collectionId: string,
  assetId: string,
  folders: FormulaMaterialFolder[],
  currentRevision: number,
  now: string,
): SavedFormulaMaterialFolders {
  const existingFolders = currentFolders(db, collectionId, assetId);
  const unchanged = sameFolders(existingFolders, folders);
  if (unchanged && currentRevision > 0) {
    const row = db.prepare(`SELECT revision, updatedAt, origin FROM live_mixcut_formula_material_folder_sets
      WHERE collectionId=? AND assetId=?`).get(collectionId, assetId) as Omit<FolderSetRow, 'assetId'>;
    return { assetId, folders, revision: row.revision, updatedAt: row.updatedAt, origin: row.origin, changed: false };
  }
  const revision = currentRevision + 1;
  db.prepare(`INSERT INTO live_mixcut_formula_material_folder_sets
    (collectionId,assetId,revision,updatedAt,origin) VALUES (?,?,?,?, 'manual')
    ON CONFLICT(collectionId,assetId) DO UPDATE SET
      revision=excluded.revision, updatedAt=excluded.updatedAt, origin='manual'`)
    .run(collectionId, assetId, revision, now);
  db.prepare(`DELETE FROM live_mixcut_formula_material_folders
    WHERE collectionId=? AND assetId=?`).run(collectionId, assetId);
  const insert = db.prepare(`INSERT INTO live_mixcut_formula_material_folders
    (collectionId,assetId,folder,revision,updatedAt) VALUES (?,?,?,?,?)`);
  for (const folder of folders) insert.run(collectionId, assetId, folder, revision, now);
  return { assetId, folders, revision, updatedAt: now, origin: 'manual', changed: true };
}

export interface SaveFormulaMaterialFoldersInput {
  assetId: string;
  folders: readonly unknown[];
  expectedRevision: number;
  now?: Date;
}

export interface SavedFormulaMaterialFolders extends FormulaMaterialFolderAssignment {
  changed: boolean;
}

/**
 * 以 expectedRevision 保存一份用途集合。人工用途（包括空集合）只在此入口写；
 * 冲突不会覆盖任何数据，客户端可重读 revision 后重放本地意图。
 */
export function saveFormulaMaterialFolders(
  db: Database.Database,
  projectId: string,
  batchId: string,
  input: SaveFormulaMaterialFoldersInput,
): SavedFormulaMaterialFolders {
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  const intent = normalizeWriteIntent(input);
  const now = (input.now ?? new Date()).toISOString();
  const write = db.transaction(() => {
    assertAssetInCollection(db, collection.id, intent.assetId);
    const currentRevision = currentFolderRevision(db, collection.id, intent.assetId);
    if (currentRevision !== intent.expectedRevision) {
      throw new BatchDomainError('conflict', '素材用途已在其他窗口更新，请重新读取后重试');
    }
    return writeFolders(db, collection.id, intent.assetId, intent.folders, currentRevision, now);
  });
  return write.immediate();
}

/**
 * 一次批量替换所选素材的完整用途集合。事务开始时先核对全部身份与版本，
 * 再写任何一行；后项失败、冲突或数据库注入失败都会连同前项一起回滚。
 */
export function saveFormulaMaterialFolderBatch(
  db: Database.Database,
  projectId: string,
  batchId: string,
  input: { items: readonly FormulaMaterialFolderWriteIntent[]; now?: Date },
): FormulaMaterialFolderBatchResult {
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  if (!Array.isArray(input.items) || !input.items.length) {
    throw new BatchDomainError('invalid_input', '批量分类至少需要一条素材');
  }
  const intents = input.items.map(normalizeWriteIntent);
  assertUniqueAssetIds(intents);
  const now = (input.now ?? new Date()).toISOString();
  const write = db.transaction(() => {
    const before = intents.map(intent => {
      assertAssetInCollection(db, collection.id, intent.assetId);
      const beforeRevision = currentFolderRevision(db, collection.id, intent.assetId);
      if (beforeRevision !== intent.expectedRevision) {
        throw new BatchDomainError('conflict', '所选素材的用途已在其他窗口更新，请重新读取后重试');
      }
      return {
        intent,
        beforeRevision,
        beforeFolders: currentFolders(db, collection.id, intent.assetId),
      };
    });
    const items: FormulaMaterialFolderWriteChange[] = [];
    for (const item of before) {
      const saved = writeFolders(
        db,
        collection.id,
        item.intent.assetId,
        item.intent.folders,
        item.beforeRevision,
        now,
      );
      items.push({
        assetId: saved.assetId,
        beforeFolders: item.beforeFolders,
        beforeRevision: item.beforeRevision,
        folders: saved.folders,
        foldersRevision: saved.revision,
        changed: saved.changed,
      });
    }
    return { items };
  });
  return write.immediate();
}

/**
 * 撤销一次人工用途修改。只接受「当前值仍等于 after 且版本仍是该次保存后的
 * 版本」的素材，全部核对通过后才恢复 before；不会读取或重写整份素材资料。
 */
export function undoFormulaMaterialFolderChanges(
  db: Database.Database,
  projectId: string,
  batchId: string,
  changes: readonly FormulaMaterialFolderUndoChange[],
  nowInput?: Date,
): FormulaMaterialFolderUndoResult {
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  if (!Array.isArray(changes) || !changes.length) {
    throw new BatchDomainError('invalid_input', '没有可撤销的分类修改');
  }
  const normalized = changes.map(change => {
    if (typeof change.assetId !== 'string' || !change.assetId
      || !Number.isSafeInteger(change.expectedRevision) || change.expectedRevision < 0) {
      throw new BatchDomainError('invalid_input', '撤销记录缺少素材身份或版本');
    }
    try {
      if (!Array.isArray(change.beforeFolders) || !Array.isArray(change.afterFolders)) throw new Error();
      return {
        ...change,
        beforeFolders: normalizeFormulaMaterialFolders(change.beforeFolders),
        afterFolders: normalizeFormulaMaterialFolders(change.afterFolders),
      };
    } catch {
      throw new BatchDomainError('invalid_input', '撤销记录的用途格式无效');
    }
  });
  assertUniqueAssetIds(normalized);
  const now = (nowInput ?? new Date()).toISOString();
  const write = db.transaction(() => {
    for (const change of normalized) {
      assertAssetInCollection(db, collection.id, change.assetId);
      const revision = currentFolderRevision(db, collection.id, change.assetId);
      const folders = currentFolders(db, collection.id, change.assetId);
      if (revision !== change.expectedRevision || !sameFolders(folders, change.afterFolders)) {
        throw new BatchDomainError('conflict', '素材用途已在其他窗口更新，无法撤销；请重新核对当前分类');
      }
    }
    return {
      items: normalized.map(change => {
        const revision = currentFolderRevision(db, collection.id, change.assetId);
        const saved = writeFolders(db, collection.id, change.assetId, change.beforeFolders, revision, now);
        return {
          assetId: saved.assetId,
          folders: saved.folders,
          foldersRevision: saved.revision,
          changed: saved.changed,
        };
      }),
    };
  });
  return write.immediate();
}
