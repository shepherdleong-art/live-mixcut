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

/**
 * 这份原片是否属于本批次的冻结输入（有编号绑定）。没有绑定的项目素材
 * 就是「推荐之外/成片级导入」的原片，人工补镜在 proof 里标出来源。
 */
export function formulaAssetBoundInBatch(db: Database.Database, projectId: string, batchId: string, assetId: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM live_mixcut_formula_asset_bindings b
    JOIN live_mixcut_formula_collections c ON c.id = b.collectionId
    WHERE c.projectId = ? AND c.batchId = ? AND b.assetId = ? LIMIT 1`).get(projectId, batchId, assetId));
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

/**
 * 停用（界面上叫「废片」）按原片生效：同一素材的全部分来源绑定共享这一条记录。
 * 单条与批量共用这里，避免两条路径对「什么素材能标」判断不一致。
 */
function assertUsageTarget(db: Database.Database, collectionId: string, assetId: string): void {
  if (!db.prepare(`SELECT 1 FROM live_mixcut_formula_asset_bindings
    WHERE collectionId=? AND assetId=? AND excludedReason IS NULL LIMIT 1`).get(collectionId, assetId)) {
    throw new BatchDomainError('not_found', '此素材不在当前批次');
  }
}

/** 返回这次是否真的写了库；已经处于目标状态时保持原样，方便批量回报「跳过」。 */
function writeUsage(db: Database.Database, collectionId: string, assetId: string, disabled: boolean): boolean {
  const result = disabled
    ? db.prepare(`INSERT INTO live_mixcut_formula_disabled_materials (collectionId,assetId) VALUES (?,?)
      ON CONFLICT(collectionId,assetId) DO NOTHING`).run(collectionId, assetId)
    : db.prepare('DELETE FROM live_mixcut_formula_disabled_materials WHERE collectionId=? AND assetId=?')
      .run(collectionId, assetId);
  return result.changes > 0;
}

export function setFormulaMaterialDisabled(db: Database.Database, projectId: string, batchId: string,
  assetId: string, disabled: boolean): void {
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const collection = getFormulaCollection(db, projectId, batchId);
    if (!collection) throw new BatchDomainError('not_found', '此素材不在当前批次');
    assertUsageTarget(db, collection.id, assetId);
    if (writeUsage(db, collection.id, assetId, disabled)) bumpFormulaCollectionRevision(db, collection.id);
  }).immediate();
}

export interface FormulaMaterialUsageChange {
  assetId: string;
  /** true 表示这次真的改了状态；false 表示本来就是这个状态，界面按「跳过」回报。 */
  changed: boolean;
}

export interface FormulaMaterialUsageBatchResult {
  disabled: boolean;
  /** 逐项回报，界面据此说明成功范围而不是笼统说「已保存」。 */
  changed: FormulaMaterialUsageChange[];
  changedAssetIds: string[];
  unchangedAssetIds: string[];
  /** 保存后的资料集合版本；界面拿它继续做并发校验。 */
  revision: number;
}

function normalizeUsageAssetIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500
    || value.some(id => typeof id !== 'string' || !id.trim())) {
    throw new BatchDomainError('invalid_input', '请选择要标为废片或恢复使用的素材');
  }
  return [...new Set(value.map(id => (id as string).trim()))];
}

/**
 * 批量标为废片 / 恢复使用。
 *
 * 和素材文件夹批量一样共用一份 `expectedRevision`、一次事务全成或全败：只要有一条
 * 素材不在本批次（例如只有预览代理），这一次请求整批不写，并把涉及的原片列出来，
 * 避免界面显示「部分成功」却说不清哪几条。真正写入时只推进一次集合版本。
 * 恢复仍然只是删掉停用行，不碰画面分析、人工有效片段、素材文件夹和平台标注。
 */
export function setFormulaMaterialDisabledBatch(db: Database.Database, projectId: string, batchId: string, input: {
  assetIds: unknown; disabled: unknown; expectedRevision: unknown;
}): FormulaMaterialUsageBatchResult {
  const assetIds = normalizeUsageAssetIds(input.assetIds);
  if (typeof input.disabled !== 'boolean') {
    throw new BatchDomainError('invalid_input', '请说明是标为废片还是恢复使用');
  }
  if (!Number.isSafeInteger(input.expectedRevision)) {
    throw new BatchDomainError('invalid_input', '缺少素材资料版本，请刷新后重试');
  }
  const disabled = input.disabled;
  const expectedRevision = input.expectedRevision as number;
  return db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const collection = getFormulaCollection(db, projectId, batchId);
    if (!collection) throw new BatchDomainError('not_found', '此批次还没有素材资料');
    if (collection.revision !== expectedRevision) {
      throw new BatchDomainError('conflict', '素材资料已更新，请刷新后重试');
    }
    // 先整体校验：全成或全败，不能出现「这批里有的改了、有的没改」。
    const blockedNames: string[] = [];
    for (const assetId of assetIds) {
      try { assertUsageTarget(db, collection.id, assetId); }
      catch {
        const row = db.prepare(`SELECT sourceName FROM live_mixcut_formula_asset_bindings
          WHERE collectionId=? AND assetId=? ORDER BY sourcePath LIMIT 1`).get(collection.id, assetId) as
          { sourceName: string } | undefined;
        blockedNames.push(row?.sourceName ?? assetId);
      }
    }
    if (blockedNames.length) {
      throw new BatchDomainError('invalid_input',
        `有 ${blockedNames.length} 段素材不在本批次或只有预览代理，整批没有保存：${blockedNames.slice(0, 6).join('、')}`);
    }
    const changed: FormulaMaterialUsageChange[] = [];
    let writes = 0;
    for (const assetId of assetIds) {
      const didChange = writeUsage(db, collection.id, assetId, disabled);
      if (didChange) writes += 1;
      changed.push({ assetId, changed: didChange });
    }
    if (writes) bumpFormulaCollectionRevision(db, collection.id);
    return {
      disabled,
      changed,
      changedAssetIds: changed.filter(item => item.changed).map(item => item.assetId),
      unchangedAssetIds: changed.filter(item => !item.changed).map(item => item.assetId),
      revision: collection.revision + (writes ? 1 : 0),
    };
  }).immediate();
}
