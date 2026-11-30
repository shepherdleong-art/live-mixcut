import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import { getFormulaMaterialIndex } from './material-bindings.ts';
import { parseFormulaAvailableRanges, type FormulaSavedAssetRanges } from './range-contract.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import { registeredAssetDurationUs } from '../preview-proxy/store.ts';

export interface FormulaAssetRangesView {
  inputRevision: number; editable: boolean;
  items: Array<{ assetId: string; contentFingerprint: string; names: string[]; logicalCodes: string[]; available: boolean;
    saved: FormulaSavedAssetRanges | null }>;
}

export function readFormulaAssetRanges(db: Database.Database, projectId: string, batchId: string): FormulaAssetRangesView {
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  const rows = collection ? db.prepare(`SELECT r.* FROM live_mixcut_formula_asset_ranges r WHERE r.collectionId=? AND NOT EXISTS (
    SELECT 1 FROM live_mixcut_formula_asset_ranges newer WHERE newer.collectionId=r.collectionId AND newer.assetId=r.assetId AND newer.revision>r.revision)`)
    .all(collection.id) as Array<{ id: string; assetId: string; contentFingerprint: string; revision: number; contentJson: string; createdAt: string }> : [];
  const bindings = index.bindings.filter(binding => binding.logicalCode && binding.excludedReason !== 'preview');
  return { inputRevision: index.revision,
    editable: readFormulaInputEditing(db, projectId, batchId).editable,
    items: [...new Set(bindings.map(binding => binding.assetId))].map(assetId => {
      const aliases = bindings.filter(binding => binding.assetId === assetId);
      const row = rows.find(item => item.assetId === assetId);
      return { assetId, contentFingerprint: aliases[0].contentFingerprint, names: aliases.map(item => item.sourcePath),
        logicalCodes: [...new Set(aliases.map(item => item.logicalCode!))], available: aliases.some(item => item.available),
        saved: row ? { id: row.id, assetId, contentFingerprint: row.contentFingerprint, revision: row.revision,
          createdAt: row.createdAt, ...JSON.parse(row.contentJson) } : null };
    }) };
}

export async function saveFormulaAssetRanges(db: Database.Database, projectId: string, batchId: string, input: {
  assetId: string; contentFingerprint: string; expectedInputRevision: number; expectedRangeRevision: number;
  confirmed: boolean; ranges: unknown; signal?: AbortSignal;
}): Promise<FormulaAssetRangesView> {
  if (typeof input.assetId !== 'string' || typeof input.contentFingerprint !== 'string'
    || !Number.isSafeInteger(input.expectedInputRevision) || input.expectedInputRevision < 0
    || !Number.isSafeInteger(input.expectedRangeRevision) || input.expectedRangeRevision < 0
    || !Array.isArray(input.ranges) || input.ranges.length > 100 || (input.ranges.length > 0 && input.confirmed !== true)) {
    throw new BatchDomainError('invalid_input', '请先预览原片并确认可用区间，提交有效的区间和资料版本');
  }
  const signal = input.signal ?? new AbortController().signal;
  const readExpected = () => {
    signal.throwIfAborted();
    assertFormulaBatch(db, projectId, batchId, true);
    const view = readFormulaAssetRanges(db, projectId, batchId);
    const item = view.items.find(item => item.assetId === input.assetId);
    if (!item || item.contentFingerprint !== input.contentFingerprint) throw new BatchDomainError('invalid_input', '原片不属于本批次的正式编号素材或内容已变化');
    if (view.inputRevision !== input.expectedInputRevision || (item.saved?.revision ?? 0) !== input.expectedRangeRevision) {
      throw new BatchDomainError('conflict', '素材或区间已更新，请重新读取后核对');
    }
    return item;
  };
  readExpected();
  signal.throwIfAborted();
  // 保存人工有效片段只依赖已登记的原片时长：不打开或探测原片、不启动
  // FFprobe/FFmpeg、不计算 SHA-256。原片内容核验仍用于导入和重新链接。
  const durationUs = registeredAssetDurationUs(db, projectId, input.assetId) ?? 0;
  if (input.ranges.length && durationUs <= 0) {
    throw new BatchDomainError('conflict', '这条素材缺少可信的原片时长，请先让原片在线读取或重新登记后再保存片段');
  }
  const ranges = parseFormulaAvailableRanges(input.ranges, durationUs);
  return db.transaction(() => {
    const current = readExpected();
    const previous = current.saved?.ranges.map(({ label, inUs, outUs, protected: protection }) => ({ inUs, outUs, label, protected: protection }));
    if (current.saved && JSON.stringify(previous) === JSON.stringify(ranges)) return readFormulaAssetRanges(db, projectId, batchId);
    const now = new Date().toISOString();
    const collection = getFormulaCollection(db, projectId, batchId)!;
    const content = { origin: 'manual', audioStatus: 'pending', mediaDurationUs: durationUs > 0 ? durationUs : null,
      ranges: ranges.map(range => ({ ...range, id: randomUUID() })) };
    db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
      VALUES (?,?,?,?,?,?,?)`).run(randomUUID(), collection.id, input.assetId, input.contentFingerprint,
        input.expectedRangeRevision + 1, JSON.stringify(content), now);
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1,updatedAt=? WHERE id=?').run(now, collection.id);
    return readFormulaAssetRanges(db, projectId, batchId);
  }).immediate();
}

export interface FormulaFullClipSaveResult {
  updatedAssetIds: string[];
  skipped: Array<{ assetId: string; reason: string }>;
  view: FormulaAssetRangesView;
}

/**
 * 批量或单条把素材设为「使用全片」（人工有效片段 0..durationUs）。
 * 只依赖已登记的原片时长，不启动 ffprobe/ffmpeg。
 */
export async function saveFormulaFullClipRanges(db: Database.Database, projectId: string, batchId: string, input: {
  assetIds: unknown; signal?: AbortSignal;
}): Promise<FormulaFullClipSaveResult> {
  if (!Array.isArray(input.assetIds) || input.assetIds.length === 0 || input.assetIds.length > 500
    || input.assetIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new BatchDomainError('invalid_input', '请选择要设为使用全片的素材');
  }
  const uniqueIds = [...new Set(input.assetIds.map(id => id.trim()))];
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  assertFormulaBatch(db, projectId, batchId, true);

  return db.transaction(() => {
    signal.throwIfAborted();
    assertFormulaBatch(db, projectId, batchId, true);
    const collection = getFormulaCollection(db, projectId, batchId);
    if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
    const view = readFormulaAssetRanges(db, projectId, batchId);
    const byAsset = new Map(view.items.map(item => [item.assetId, item] as const));
    const now = new Date().toISOString();
    const updatedAssetIds: string[] = [];
    const skipped: Array<{ assetId: string; reason: string }> = [];

    for (const assetId of uniqueIds) {
      const item = byAsset.get(assetId);
      if (!item) {
        skipped.push({ assetId, reason: '素材不属于当前批次' });
        continue;
      }
      const durationUs = registeredAssetDurationUs(db, projectId, assetId) ?? 0;
      if (durationUs <= 0) {
        skipped.push({ assetId, reason: '缺少原片时长，请先让原片在线读取' });
        continue;
      }
      let ranges;
      try {
        ranges = parseFormulaAvailableRanges([{ label: '使用全片', inUs: 0, outUs: durationUs, protected: null }], durationUs);
      } catch (error) {
        skipped.push({ assetId, reason: error instanceof Error ? error.message : '原片时长不足以作为有效片段' });
        continue;
      }
      const previous = item.saved?.ranges.map(({ label, inUs, outUs, protected: protection }) =>
        ({ inUs, outUs, label, protected: protection }));
      const nextComparable = ranges.map(({ label, inUs, outUs, protected: protection }) =>
        ({ inUs, outUs, label, protected: protection }));
      if (item.saved && item.saved.contentFingerprint === item.contentFingerprint
        && JSON.stringify(previous) === JSON.stringify(nextComparable)) {
        updatedAssetIds.push(assetId);
        continue;
      }
      const content = {
        origin: 'manual',
        audioStatus: 'pending',
        mediaDurationUs: durationUs,
        ranges: ranges.map(range => ({ ...range, id: randomUUID() })),
      };
      db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
        VALUES (?,?,?,?,?,?,?)`).run(
        randomUUID(), collection.id, assetId, item.contentFingerprint,
        (item.saved?.revision ?? 0) + 1, JSON.stringify(content), now,
      );
      updatedAssetIds.push(assetId);
    }

    if (updatedAssetIds.length > 0) {
      db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1,updatedAt=? WHERE id=?').run(now, collection.id);
    }
    return {
      updatedAssetIds,
      skipped,
      view: readFormulaAssetRanges(db, projectId, batchId),
    };
  }).immediate();
}
