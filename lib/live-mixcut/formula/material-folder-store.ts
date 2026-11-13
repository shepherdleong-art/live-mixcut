import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import {
  FORMULA_MATERIAL_FOLDER_IDS,
  normalizeFormulaMaterialFolders,
  type FormulaMaterialFolder,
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
  if (typeof input.assetId !== 'string' || !input.assetId) throw new BatchDomainError('invalid_input', '缺少素材身份');
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new BatchDomainError('invalid_input', '缺少有效的用途版本');
  }
  let folders: FormulaMaterialFolder[];
  try {
    if (!Array.isArray(input.folders)) throw new Error();
    folders = normalizeFormulaMaterialFolders(input.folders);
  } catch {
    throw new BatchDomainError('invalid_input', '素材文件夹格式无效');
  }
  const now = (input.now ?? new Date()).toISOString();
  const write = db.transaction(() => {
    assertAssetInCollection(db, collection.id, input.assetId);
    const currentRevision = currentFolderRevision(db, collection.id, input.assetId);
    if (currentRevision !== input.expectedRevision) {
      throw new BatchDomainError('conflict', '素材用途已在其他窗口更新，请重新读取后重试');
    }
    const existing = db.prepare(`SELECT folder FROM live_mixcut_formula_material_folders
      WHERE collectionId=? AND assetId=? ORDER BY folder`).all(collection.id, input.assetId) as Array<{ folder: string }>;
    const existingFolders = normalizeFormulaMaterialFolders(existing.map(row => row.folder));
    const unchanged = existingFolders.length === folders.length
      && existingFolders.every((folder, index) => folder === folders[index]);
    if (unchanged && currentRevision > 0) {
      const row = db.prepare(`SELECT revision, updatedAt, origin FROM live_mixcut_formula_material_folder_sets
        WHERE collectionId=? AND assetId=?`).get(collection.id, input.assetId) as Omit<FolderSetRow, 'assetId'>;
      return { assetId: input.assetId, folders, revision: row.revision, updatedAt: row.updatedAt, origin: row.origin, changed: false };
    }
    const revision = currentRevision + 1;
    db.prepare(`INSERT INTO live_mixcut_formula_material_folder_sets
      (collectionId,assetId,revision,updatedAt,origin) VALUES (?,?,?,?, 'manual')
      ON CONFLICT(collectionId,assetId) DO UPDATE SET
        revision=excluded.revision, updatedAt=excluded.updatedAt, origin='manual'`)
      .run(collection.id, input.assetId, revision, now);
    db.prepare(`DELETE FROM live_mixcut_formula_material_folders
      WHERE collectionId=? AND assetId=?`).run(collection.id, input.assetId);
    const insert = db.prepare(`INSERT INTO live_mixcut_formula_material_folders
      (collectionId,assetId,folder,revision,updatedAt) VALUES (?,?,?,?,?)`);
    for (const folder of folders) insert.run(collection.id, input.assetId, folder, revision, now);
    return { assetId: input.assetId, folders, revision, updatedAt: now, origin: 'manual' as const, changed: true };
  });
  return write.immediate();
}
