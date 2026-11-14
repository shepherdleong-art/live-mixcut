import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, bumpFormulaCollectionRevision, getFormulaCollection } from './collection-store.ts';
import {
  FORMULA_MATERIAL_FOLDER_IDS,
  FORMULA_MATERIAL_FOLDER_METHOD,
  isFormulaMaterialFolder,
  normalizeFormulaMaterialFolders,
  type FormulaMaterialFolder,
  type FormulaMaterialFolderBatchResult,
  type FormulaMaterialFolderClassificationStatus,
  type FormulaMaterialFolderClassificationView,
  type FormulaMaterialFolderUndoChange,
  type FormulaMaterialFolderUndoResult,
  type FormulaMaterialFolderWriteChange,
  type FormulaMaterialFolderWriteIntent,
} from './material-folders.ts';

/**
 * 素材用途的字段级持久化。每个「资料集合＋素材身份」都有一条版本锚点，
 * 因此空用途（人工清空）也有 revision；归属行只表达实际选中的八类用途。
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

interface ClassificationRow {
  assetId: string;
  status: FormulaMaterialFolderClassificationStatus;
  source: 'vision' | 'cached_observation';
  foldersJson: string;
  rejectedJson: string;
  reason: string | null;
  method: string;
  analysisId: string | null;
  providerId: string | null;
  providerName: string | null;
  model: string | null;
  updatedAt: string;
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

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** 每条素材最近一次归类尝试；人工用途不写这张表，因此这里只表达 AI 结果。 */
export function readFormulaMaterialFolderClassifications(
  db: Database.Database,
  collectionId: string,
  assetIds: readonly string[],
): Map<string, FormulaMaterialFolderClassificationView> {
  const uniqueAssetIds = [...new Set(assetIds)];
  if (!uniqueAssetIds.length) return new Map();
  const placeholders = uniqueAssetIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT assetId, status, source, foldersJson, rejectedJson, reason, method, analysisId,
    providerId, providerName, model, updatedAt
    FROM live_mixcut_formula_material_folder_classifications
    WHERE collectionId=? AND assetId IN (${placeholders})`).all(collectionId, ...uniqueAssetIds) as ClassificationRow[];
  return new Map(rows.map(row => [row.assetId, {
    status: row.status,
    folders: normalizeFormulaMaterialFolders(parseStringArray(row.foldersJson)),
    rejected: parseStringArray(row.rejectedJson),
    reason: row.reason,
    method: row.method,
    source: row.source,
    analysisId: row.analysisId,
    provider: row.providerId && row.providerName && row.model
      ? { id: row.providerId, name: row.providerName, model: row.model }
      : null,
    updatedAt: row.updatedAt,
  } satisfies FormulaMaterialFolderClassificationView]));
}

export interface FormulaMaterialFolderPrediction {
  status: Extract<FormulaMaterialFolderClassificationStatus, 'assigned' | 'empty' | 'unknown' | 'invalid'>;
  folders: FormulaMaterialFolder[];
  rejected: string[];
  reason: string;
}

/**
 * 服务端词表校验。格式错误与词表外值分开：
 * - 非数组或非字符串：invalid（可重试的分析失败）；
 * - 只有词表外值：unknown，保存空用途并留下原因；
 * - 空数组：empty，明确「没有适用八类用途」，不是弃用；
 * - 有效值去重后按词表顺序保存。
 */
export function readFormulaMaterialFolderPrediction(raw: unknown): FormulaMaterialFolderPrediction {
  if (!Array.isArray(raw)) {
    return { status: 'invalid', folders: [], rejected: [], reason: '用途返回格式无效：应为固定词表中的字符串数组' };
  }
  const values: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') {
      return { status: 'invalid', folders: [], rejected: values,
        reason: '用途返回格式无效：数组里只能放固定词表字符串' };
    }
    const trimmed = value.trim();
    if (trimmed) values.push(trimmed.slice(0, 120));
  }
  const valid = new Set<FormulaMaterialFolder>();
  const rejected = new Set<string>();
  for (const value of values) {
    if (isFormulaMaterialFolder(value)) valid.add(value);
    else rejected.add(value);
  }
  const folders = normalizeFormulaMaterialFolders([...valid]);
  const rejectedList = [...rejected];
  if (folders.length) {
    return { status: 'assigned', folders, rejected: rejectedList,
      reason: rejectedList.length ? `已采用固定用途；忽略词表外值：${rejectedList.slice(0, 6).join('、')}` : '' };
  }
  if (rejectedList.length) {
    return { status: 'unknown', folders: [], rejected: rejectedList,
      reason: `用途不在固定词表：${rejectedList.slice(0, 6).join('、')}` };
  }
  return { status: 'empty', folders: [], rejected: [],
    reason: '画面和声音没有指向八类固定用途' };
}

export interface ApplyFormulaMaterialFolderClassificationInput {
  assetId: string;
  prediction: Pick<FormulaMaterialFolderPrediction, 'status' | 'folders' | 'rejected' | 'reason'>
    | { status: 'failed'; folders: readonly FormulaMaterialFolder[]; rejected: readonly string[]; reason: string };
  source: 'vision' | 'cached_observation';
  analysisId: string | null;
  contentFingerprint: string;
  provider: { id: string; name: string; model: string } | null;
  /** 这次归类使用的词表/提示版本；不传则使用当前版本。 */
  method?: string;
  now?: Date;
  /** 停止或运行失效时在事务内再检查一次，迟到结果不能落库。 */
  assertActive?: () => void;
}

export interface AppliedFormulaMaterialFolderClassification {
  protectedByManual: boolean;
  applied: boolean;
  folders: FormulaMaterialFolder[];
  revision: number;
  classification: FormulaMaterialFolderClassificationView;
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
  const updatedAt = input.now ?? new Date();
  const now = updatedAt.toISOString();
  const write = db.transaction(() => {
    assertAssetInCollection(db, collection.id, intent.assetId);
    const currentRevision = currentFolderRevision(db, collection.id, intent.assetId);
    if (currentRevision !== intent.expectedRevision) {
      throw new BatchDomainError('conflict', '素材用途已在其他窗口更新，请重新读取后重试');
    }
    const saved = writeFolders(db, collection.id, intent.assetId, intent.folders, currentRevision, now);
    if (saved.changed) bumpFormulaCollectionRevision(db, collection.id, updatedAt);
    return saved;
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
  const updatedAt = input.now ?? new Date();
  const now = updatedAt.toISOString();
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
    if (items.some(item => item.changed)) bumpFormulaCollectionRevision(db, collection.id, updatedAt);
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
  const updatedAt = nowInput ?? new Date();
  const now = updatedAt.toISOString();
  const write = db.transaction(() => {
    for (const change of normalized) {
      assertAssetInCollection(db, collection.id, change.assetId);
      const revision = currentFolderRevision(db, collection.id, change.assetId);
      const folders = currentFolders(db, collection.id, change.assetId);
      if (revision !== change.expectedRevision || !sameFolders(folders, change.afterFolders)) {
        throw new BatchDomainError('conflict', '素材用途已在其他窗口更新，无法撤销；请重新核对当前分类');
      }
    }
    const items = normalized.map(change => {
        const revision = currentFolderRevision(db, collection.id, change.assetId);
        const saved = writeFolders(db, collection.id, change.assetId, change.beforeFolders, revision, now);
        return {
          assetId: saved.assetId,
          folders: saved.folders,
          foldersRevision: saved.revision,
          changed: saved.changed,
        };
      });
    if (items.some(item => item.changed)) bumpFormulaCollectionRevision(db, collection.id, updatedAt);
    return { items };
  });
  return write.immediate();
}

/**
 * 写入一次 AI 归类。人工用途（包括空集合）始终优先：发现 origin='manual'
 * 就只返回现状，不改 folder_sets、不写归类记录。invalid/failed 只记录失败，
 * 不清空已有用途；assigned/empty/unknown 才更新用途表。
 */
export function applyFormulaMaterialFolderClassification(
  db: Database.Database,
  projectId: string,
  batchId: string,
  input: ApplyFormulaMaterialFolderClassificationInput,
): AppliedFormulaMaterialFolderClassification {
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  const updatedAt = input.now ?? new Date();
  const now = updatedAt.toISOString();
  const write = db.transaction(() => {
    assertAssetInCollection(db, collection.id, input.assetId);
    const current = db.prepare(`SELECT revision, origin FROM live_mixcut_formula_material_folder_sets
      WHERE collectionId=? AND assetId=?`).get(collection.id, input.assetId) as { revision: number; origin: 'manual' | 'ai' } | undefined;
    const existingFolders = normalizeFormulaMaterialFolders(
      (db.prepare(`SELECT folder FROM live_mixcut_formula_material_folders
        WHERE collectionId=? AND assetId=? ORDER BY folder`).all(collection.id, input.assetId) as Array<{ folder: string }>)
        .map(row => row.folder));
    const previousClassification = db.prepare(`SELECT status,source,foldersJson,rejectedJson,reason,method,analysisId,
      contentFingerprint,providerId,providerName,model FROM live_mixcut_formula_material_folder_classifications
      WHERE collectionId=? AND assetId=?`).get(collection.id, input.assetId) as Record<string, string | null> | undefined;
    if (current?.origin === 'manual') {
      return {
        protectedByManual: true,
        applied: false,
        folders: existingFolders,
        revision: current.revision,
        classification: {
          status: input.prediction.status,
          folders: existingFolders,
          rejected: [...input.prediction.rejected],
          reason: '已保留人工用途，不再写入这次 AI 归类',
          method: input.method ?? FORMULA_MATERIAL_FOLDER_METHOD,
          source: input.source,
          analysisId: input.analysisId,
          provider: input.provider,
          updatedAt: now,
        } satisfies FormulaMaterialFolderClassificationView,
      };
    }
    input.assertActive?.();
    const folders = normalizeFormulaMaterialFolders(input.prediction.folders);
    const terminal = input.prediction.status !== 'invalid' && input.prediction.status !== 'failed';
    let foldersChanged = false;
    if (terminal) {
      const unchanged = current?.origin === 'ai' && existingFolders.length === folders.length
        && existingFolders.every((folder, index) => folder === folders[index]);
      const revision = unchanged ? current!.revision : (current?.revision ?? 0) + 1;
      if (!unchanged) {
        db.prepare(`INSERT INTO live_mixcut_formula_material_folder_sets
          (collectionId,assetId,revision,updatedAt,origin) VALUES (?,?,?,?, 'ai')
          ON CONFLICT(collectionId,assetId) DO UPDATE SET
            revision=excluded.revision, updatedAt=excluded.updatedAt, origin='ai'`)
          .run(collection.id, input.assetId, revision, now);
        db.prepare(`DELETE FROM live_mixcut_formula_material_folders
          WHERE collectionId=? AND assetId=?`).run(collection.id, input.assetId);
        const insert = db.prepare(`INSERT INTO live_mixcut_formula_material_folders
          (collectionId,assetId,folder,revision,updatedAt) VALUES (?,?,?,?,?)`);
        for (const folder of folders) insert.run(collection.id, input.assetId, folder, revision, now);
        foldersChanged = true;
      }
    }
    const classification = {
      status: input.prediction.status,
      source: input.source,
      foldersJson: JSON.stringify(input.prediction.status === 'assigned' ? folders : input.prediction.folders),
      rejectedJson: JSON.stringify(input.prediction.rejected),
      reason: input.prediction.reason || null,
      method: input.method ?? FORMULA_MATERIAL_FOLDER_METHOD,
      analysisId: input.analysisId,
      contentFingerprint: input.contentFingerprint,
      providerId: input.provider?.id ?? null,
      providerName: input.provider?.name ?? null,
      model: input.provider?.model ?? null,
    };
    const classificationChanged = !previousClassification
      || Object.entries(classification).some(([key, value]) => previousClassification[key] !== value);
    db.prepare(`INSERT INTO live_mixcut_formula_material_folder_classifications
      (collectionId,assetId,status,source,foldersJson,rejectedJson,reason,method,analysisId,contentFingerprint,
       providerId,providerName,model,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(collectionId,assetId) DO UPDATE SET
        status=excluded.status, source=excluded.source, foldersJson=excluded.foldersJson,
        rejectedJson=excluded.rejectedJson, reason=excluded.reason, method=excluded.method,
        analysisId=excluded.analysisId,
        contentFingerprint=excluded.contentFingerprint, providerId=excluded.providerId,
        providerName=excluded.providerName, model=excluded.model, updatedAt=excluded.updatedAt`)
      .run(collection.id, input.assetId, input.prediction.status, input.source,
        classification.foldersJson, classification.rejectedJson, classification.reason, classification.method,
        classification.analysisId,
        classification.contentFingerprint, classification.providerId, classification.providerName,
        classification.model, now);
    if (foldersChanged || classificationChanged) bumpFormulaCollectionRevision(db, collection.id, updatedAt);
    const revision = db.prepare(`SELECT revision FROM live_mixcut_formula_material_folder_sets
      WHERE collectionId=? AND assetId=?`).get(collection.id, input.assetId) as { revision: number } | undefined;
    return {
      protectedByManual: false,
      applied: terminal,
      folders: terminal ? folders : existingFolders,
      revision: revision?.revision ?? 0,
      classification: {
        status: input.prediction.status,
        folders: terminal ? folders : existingFolders,
        rejected: [...input.prediction.rejected],
        reason: input.prediction.reason || null,
        method: input.method ?? FORMULA_MATERIAL_FOLDER_METHOD,
        source: input.source,
        analysisId: input.analysisId,
        provider: input.provider,
        updatedAt: now,
      } satisfies FormulaMaterialFolderClassificationView,
    };
  });
  return write.immediate();
}
