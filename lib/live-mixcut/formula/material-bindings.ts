import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { verifyAssetSources } from '../media-catalog.ts';
import { assertFormulaBatch, bumpFormulaCollectionRevision, ensureFormulaCollection, getFormulaCollection } from './collection-store.ts';
import { readFormulaInputs } from './import-store.ts';
import { normalizeLogicalCode, parseMaterialFilename } from './parse.ts';

export interface FormulaAssetBinding {
  id: string; assetId: string; sourceName: string; sourcePath: string;
  contentFingerprint: string; detectedCode: string | null; logicalCode: string | null;
  excludedReason: 'preview' | 'disabled' | null;
  /** 从文件名直接读出、不用再点整理：口播台词与两种全景标记。 */
  voLine: string | null; wide: boolean; wideExperience: boolean;
}
export interface FormulaMaterialIndex {
  revision: number;
  bindings: Array<FormulaAssetBinding & { available: boolean }>;
  codes: Array<{
    logicalCode: string; defined: boolean; description: string; candidateAssetIds: string[];
    referencedBy: string[]; status: 'available' | 'missing_file' | 'undefined';
  }>;
}

/** 只保存用户选择文件的相对来源名，不能将它作为服务器读盘路径。 */
export function normalizeFormulaSourcePath(value: string): string {
  if (typeof value !== 'string') throw new BatchDomainError('invalid_input', '素材来源必须是文件相对路径');
  const normalized = value.replaceAll('\\', '/');
  if (!normalized || normalized.length > 1024 || /[\u0000-\u001f\u007f:]/.test(normalized)
    || normalized.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new BatchDomainError('invalid_input', '素材来源必须是文件相对路径，不能包含越级或绝对路径');
  }
  return normalized;
}

export function registerFormulaAssetBinding(db: Database.Database, projectId: string, batchId: string, input: {
  assetId: string; sourcePath: string;
  /**
   * 真实导入入口开启。没有文件名编号时分配稳定的软件编号；重复来源沿用
   * 同一素材已有的软件编号。历史绑定与测试夹具默认保持原编号行为。
   */
  assignDefaultCode?: boolean;
}): FormulaAssetBinding {
  const sourcePath = normalizeFormulaSourcePath(input.sourcePath);
  const sourceName = sourcePath.split('/').at(-1)!;
  const parsed = parseMaterialFilename(sourceName);
  return db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const asset = db.prepare(`SELECT a.contentFingerprint FROM live_mixcut_assets a WHERE a.id=? AND a.projectId=?
      AND a.mediaKind='video' AND a.status='online' AND EXISTS (
        SELECT 1 FROM live_mixcut_asset_sources s
        WHERE s.assetId=a.id AND s.health='healthy' AND s.sourceKind IN ('managed','linked'))`)
      .get(input.assetId, projectId) as { contentFingerprint: string } | undefined;
    if (!asset) throw new BatchDomainError('invalid_input', '素材尚未完成本项目的导入或已不可用');
    const current = ensureFormulaCollection(db, projectId, batchId);
    const existing = db.prepare('SELECT * FROM live_mixcut_formula_asset_bindings WHERE collectionId=? AND assetId=? AND sourcePath=?')
      .get(current.id, input.assetId, sourcePath) as FormulaAssetBinding | undefined;
    if (existing && (!input.assignDefaultCode || existing.logicalCode)) return existing;
    const now = new Date().toISOString();
    const logicalCode = parsed.logicalCode ?? (input.assignDefaultCode
      ? existingDefaultCode(db, current.id, input.assetId) ?? nextDefaultCode(db, current.id)
      : null);
    if (existing) {
      db.prepare('UPDATE live_mixcut_formula_asset_bindings SET logicalCode=?, updatedAt=? WHERE id=?')
        .run(logicalCode, now, existing.id);
      db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1, updatedAt=? WHERE id=?').run(now, current.id);
      return { ...existing, detectedCode: parsed.logicalCode, ...parsed, logicalCode };
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO live_mixcut_formula_asset_bindings
      (id,collectionId,assetId,contentFingerprint,sourceName,sourcePath,detectedCode,logicalCode,excludedReason,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, current.id, input.assetId, asset.contentFingerprint, sourceName, sourcePath,
      parsed.logicalCode, logicalCode, parsed.excludedReason, now, now);
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1, updatedAt=? WHERE id=?').run(now, current.id);
    return { id, assetId: input.assetId, contentFingerprint: asset.contentFingerprint, sourceName, sourcePath,
      detectedCode: parsed.logicalCode, ...parsed, logicalCode };
  }).immediate();
}

/** 同一素材的多个原始文件名来源共享软件编号；旧编号/人工编号仍作为别名保留。 */
function existingDefaultCode(db: Database.Database, collectionId: string, assetId: string): string | null {
  const row = db.prepare(`SELECT logicalCode FROM live_mixcut_formula_asset_bindings
    WHERE collectionId=? AND assetId=? AND detectedCode IS NULL AND logicalCode IS NOT NULL
    ORDER BY createdAt, id LIMIT 1`).get(collectionId, assetId) as { logicalCode: string } | undefined;
  return row?.logicalCode ?? null;
}

/**
 * 软件编号只在当前资料集合内分配。已有绑定以及素材表、脚本表（含确认历史和
 * 未确认草稿）出现过的编号都不能复用；因此绝不会替旧公式里缺的编号补一条无关素材。
 */
function nextDefaultCode(db: Database.Database, collectionId: string): string {
  const used = new Set<string>();
  const bindings = db.prepare(`SELECT logicalCode, detectedCode FROM live_mixcut_formula_asset_bindings
    WHERE collectionId=?`).all(collectionId) as Array<{ logicalCode: string | null; detectedCode: string | null }>;
  for (const row of bindings) {
    if (row.logicalCode) used.add(row.logicalCode);
    if (row.detectedCode) used.add(row.detectedCode);
  }
  const sessions = db.prepare(`SELECT previewJson, excludedKeysJson FROM live_mixcut_formula_import_sessions
    WHERE collectionId=?`).all(collectionId) as Array<{ previewJson: string; excludedKeysJson: string }>;
  const addRows = (rows: ReadonlyArray<Record<string, unknown>> | undefined) => {
    for (const row of rows ?? []) {
      if (typeof row.logicalCode === 'string') used.add(row.logicalCode);
      if (Array.isArray(row.codes)) {
        for (const code of row.codes) if (typeof code === 'string') used.add(code);
      }
      if (typeof row.originalFormula === 'string') {
        for (const code of row.originalFormula.match(/\b[A-Z]+[0-9]+\b/gi) ?? []) {
          try { used.add(normalizeLogicalCode(code)); } catch { /* 旧表里的非编号片段不参与占用 */ }
        }
      }
    }
  };
  for (const session of sessions) {
    try {
      const preview = JSON.parse(session.previewJson) as { rows?: unknown };
      const excluded = new Set(JSON.parse(session.excludedKeysJson) as string[]);
      addRows((Array.isArray(preview.rows) ? preview.rows : []).filter((row): row is Record<string, unknown> =>
        Boolean(row) && typeof row === 'object' && !excluded.has(String((row as { key?: unknown }).key))));
    } catch { /* 历史预览损坏时忽略该行，不阻断新导入 */ }
  }
  for (let index = 1; ; index += 1) {
    const code = `M${index}`;
    if (!used.has(code)) return code;
  }
}

export function getFormulaMaterialIndex(db: Database.Database, projectId: string, batchId: string): FormulaMaterialIndex {
  const inputs = readFormulaInputs(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  // 旧库在升级前也可读取编号索引，v20 以前没有人工停用状态。
  const hasUsageTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_formula_disabled_materials'").get();
  const disabledAssetIds = new Set(collection && hasUsageTable
    ? db.prepare('SELECT assetId FROM live_mixcut_formula_disabled_materials WHERE collectionId=?').pluck().all(collection.id) as string[]
    : []);
  const rows = collection ? db.prepare(`SELECT f.*, (a.status='online' AND a.contentFingerprint=f.contentFingerprint AND EXISTS (
    SELECT 1 FROM live_mixcut_asset_sources s
    WHERE s.assetId=a.id AND s.health='healthy' AND s.sourceKind IN ('managed','linked'))) AS available
    FROM live_mixcut_formula_asset_bindings f JOIN live_mixcut_assets a ON a.id=f.assetId AND a.projectId=?
    WHERE f.collectionId=? ORDER BY f.sourcePath, f.id`).all(projectId, collection.id) as Array<FormulaAssetBinding & { available: number }> : [];
  // 编号以库里的为准（可能人工改过）；旧绑定若已保存口播台词或全景标记，
  // 这些非空资料优先，只有缺失时才回落到文件名解析。不能直接用库行覆盖整个
  // 解析结果，否则旧记录的 wide/wideExperience 会变成 undefined，丢掉全景兼容。
  const bindings = rows.map(row => {
    const parsed = parseMaterialFilename(row.sourceName);
    const legacy = row as FormulaAssetBinding & {
      voLine?: string | null;
      wide?: boolean | number | string | null;
      wideExperience?: boolean | number | string | null;
    };
    const legacyFlag = (value: boolean | number | string | null | undefined, fallback: boolean): boolean => {
      if (typeof value === 'boolean') return value;
      if (value === 1 || value === '1' || value === 'true') return true;
      if (value === 0 || value === '0' || value === 'false') return false;
      return fallback;
    };
    return {
      ...row,
      detectedCode: row.detectedCode ?? parsed.logicalCode,
      logicalCode: row.logicalCode ?? parsed.logicalCode,
      excludedReason: row.excludedReason ?? parsed.excludedReason ?? (disabledAssetIds.has(row.assetId) ? 'disabled' as const : null),
      voLine: legacy.voLine?.trim() || parsed.voLine,
      wide: legacyFlag(legacy.wide, parsed.wide),
      wideExperience: legacyFlag(legacy.wideExperience, parsed.wideExperience),
      available: Boolean(row.available),
    };
  });
  const codes = new Map<string, FormulaMaterialIndex['codes'][number]>();
  const item = (logicalCode: string) => {
    let found = codes.get(logicalCode);
    if (!found) { found = { logicalCode, defined: false, description: '', candidateAssetIds: [], referencedBy: [], status: 'undefined' }; codes.set(logicalCode, found); }
    return found;
  };
  for (const row of inputs.materials?.rows ?? []) {
    if (!('logicalCode' in row)) continue;
    Object.assign(item(row.logicalCode), { defined: true, description: row.fields['画面描述'] ?? '', status: 'missing_file' });
  }
  for (const binding of bindings) {
    if (!binding.logicalCode) continue;
    const target = item(binding.logicalCode);
    if (!binding.excludedReason && binding.available && !target.candidateAssetIds.includes(binding.assetId)) {
      target.candidateAssetIds.push(binding.assetId); target.status = 'available';
    }
  }
  for (const row of inputs.scripts?.rows ?? []) {
    if (!('codes' in row)) continue;
    for (const code of new Set(row.codes)) item(code).referencedBy.push(row.scriptNumber);
  }
  return { revision: inputs.revision, bindings, codes: [...codes.values()].sort((a, b) => a.logicalCode.localeCompare(b.logicalCode, 'en', { numeric: true })) };
}

/** 页面回读和补传判断须重验受控副本，不能仅信任上次导入留下的 healthy。 */
export async function refreshFormulaMaterialIndex(db: Database.Database, projectId: string, batchId: string, signal?: AbortSignal): Promise<FormulaMaterialIndex> {
  const current = getFormulaMaterialIndex(db, projectId, batchId);
  for (const assetId of new Set(current.bindings.map(binding => binding.assetId))) {
    signal?.throwIfAborted();
    await verifyAssetSources(db, assetId);
  }
  signal?.throwIfAborted();
  return getFormulaMaterialIndex(db, projectId, batchId);
}

export function mapFormulaAssetBinding(db: Database.Database, projectId: string, batchId: string, bindingId: string, input: {
  logicalCode: string; expectedRevision: number;
}): void {
  let code: string;
  try { code = normalizeLogicalCode(input.logicalCode); } catch { throw new BatchDomainError('invalid_input', '请输入完整编号，例如 G1、VO13'); }
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const current = getFormulaCollection(db, projectId, batchId);
    if (!current || current.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '资料已更新，请刷新后重试');
    const row = db.prepare('SELECT * FROM live_mixcut_formula_asset_bindings WHERE id=? AND collectionId=?').get(bindingId, current.id) as FormulaAssetBinding | undefined;
    if (!row) throw new BatchDomainError('not_found', '素材绑定不存在');
    if (row.logicalCode === code) return;
    const now = new Date().toISOString();
    db.prepare('UPDATE live_mixcut_formula_asset_bindings SET logicalCode=?, updatedAt=? WHERE id=?').run(code, now, bindingId);
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1, updatedAt=? WHERE id=?').run(now, current.id);
  }).immediate();
}

export function setFormulaMaterialDisabled(db: Database.Database, projectId: string, batchId: string,
  assetId: string, disabled: boolean): void {
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const collection = getFormulaCollection(db, projectId, batchId);
    if (!collection || !db.prepare(`SELECT 1 FROM live_mixcut_formula_asset_bindings
      WHERE collectionId=? AND assetId=? AND excludedReason IS NULL LIMIT 1`).get(collection.id, assetId)) {
      throw new BatchDomainError('not_found', '此素材不在当前批次');
    }
    const result = disabled
      ? db.prepare(`INSERT INTO live_mixcut_formula_disabled_materials (collectionId,assetId) VALUES (?,?)
        ON CONFLICT(collectionId,assetId) DO NOTHING`).run(collection.id, assetId)
      : db.prepare('DELETE FROM live_mixcut_formula_disabled_materials WHERE collectionId=? AND assetId=?')
        .run(collection.id, assetId);
    if (result.changes) bumpFormulaCollectionRevision(db, collection.id);
  }).immediate();
}
