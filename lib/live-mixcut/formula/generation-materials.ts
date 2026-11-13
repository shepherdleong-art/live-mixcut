import type Database from 'better-sqlite3';
import { isVoiceOver, slotKind } from '../scheduling/text.ts';
import { readFormulaMaterialView, type FormulaMaterialView, type FormulaMaterialViewItem,
  type FormulaMaterialViewSource } from './material-view.ts';
import { listFormulaSourceSpeechCaches, type FormulaSourceSpeechCache } from './speech-cache.ts';
import type { FormulaSpeechService } from './speech-provider.ts';
import type { FormulaGenerationRequest } from './generation.ts';
import type { FormulaSavedAssetRanges } from './range-contract.ts';

/**
 * 生成冻结节点的素材资料结构版本。
 *
 * 和旧请求里的 materialIndex / materialNotes / assetRanges 并存：旧请求没有本字段时
 * 继续按旧文件名和旧冻结资料读取；新请求只从这份自包含快照读取素材事实。
 */
export const FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION = 'formula-generation-material-snapshot/1' as const;

export interface FormulaGenerationMaterialSnapshot {
  structureVersion: typeof FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION;
  revision: number;
  frozenAt: string;
  collectionId: string | null;
  /** 身份、全部来源绑定、有效类型/说明/范围/平台、原声引用及编号别名。 */
  view: FormulaMaterialView;
  /** 识别原文和逐字时间；用于让执行期字幕与实际播放不依赖今天的缓存表。 */
  sourceSpeech: FormulaSourceSpeechCache[];
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isMaterialView(value: unknown): value is FormulaMaterialView {
  const row = object(value);
  return Boolean(row && Number.isSafeInteger(row.revision) && Array.isArray(row.items) && Array.isArray(row.codes)
    && (row.collectionId === null || typeof row.collectionId === 'string')
    && row.items.every(item => {
      const candidate = object(item);
      return Boolean(candidate && typeof candidate.assetId === 'string'
        && typeof candidate.contentFingerprint === 'string' && Array.isArray(candidate.sources)
        && Array.isArray(candidate.codes));
    }));
}

/** 只有结构版本和必备身份都完整的快照才生效，坏掉的旧记录退回旧冻结字段。 */
export function formulaGenerationMaterialSnapshot(request: FormulaGenerationRequest): FormulaGenerationMaterialSnapshot | null {
  const value = object(request.input.materialSnapshot);
  if (!value || value.structureVersion !== FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
    || !isMaterialView(value.view) || !Array.isArray(value.sourceSpeech)
    || typeof value.frozenAt !== 'string') return null;
  const sourceSpeech = value.sourceSpeech.filter((entry): entry is FormulaSourceSpeechCache => {
    const item = object(entry);
    return Boolean(item && typeof item.contentFingerprint === 'string' && typeof item.status === 'string'
      && typeof item.mediaDurationUs === 'number' && Array.isArray(item.words));
  });
  return {
    structureVersion: FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION,
    revision: value.view.revision,
    frozenAt: value.frozenAt,
    collectionId: value.view.collectionId,
    view: value.view,
    sourceSpeech,
  };
}

export function captureFormulaGenerationMaterialSnapshot(db: Database.Database, projectId: string, batchId: string,
  speechService: FormulaSpeechService, frozenAt: string): FormulaGenerationMaterialSnapshot {
  const view = readFormulaMaterialView(db, projectId, batchId);
  const caches = speechService.configured
    ? listFormulaSourceSpeechCaches(db, projectId, JSON.stringify(speechService.identity)) : new Map<string, FormulaSourceSpeechCache>();
  const fingerprints = new Set(view.items.map(item => item.contentFingerprint));
  return {
    structureVersion: FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION,
    revision: view.revision,
    frozenAt,
    collectionId: view.collectionId,
    view,
    sourceSpeech: [...caches.values()].filter(entry => fingerprints.has(entry.contentFingerprint))
      .sort((left, right) => left.contentFingerprint.localeCompare(right.contentFingerprint)),
  };
}

export function formulaGenerationMaterialForAsset(request: FormulaGenerationRequest, assetId: string | null | undefined):
FormulaMaterialViewItem | null {
  if (!assetId) return null;
  return formulaGenerationMaterialSnapshot(request)?.view.items.find(item => item.assetId === assetId) ?? null;
}

export function formulaGenerationSourceForAsset(request: FormulaGenerationRequest, assetId: string | null | undefined,
  logicalCode?: string | null): FormulaMaterialViewSource | null {
  const item = formulaGenerationMaterialForAsset(request, assetId);
  if (!item) return null;
  if (logicalCode) {
    const exact = item.sources.find(source => source.logicalCode === logicalCode);
    if (exact) return exact;
  }
  return item.sources[0] ?? null;
}

/**
 * 计划台词只从冻结资料读。新快照里 null 也是有效事实，绝不再去今天的文件名找台词；
 * 只有无快照的旧请求沿用旧绑定里的 voLine。
 */
export function plannedLineForGeneration(request: FormulaGenerationRequest, assetId: string): string | null {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (snapshot) return snapshot.view.items.find(item => item.assetId === assetId)?.plannedLine ?? null;
  return request.input.materialIndex.bindings.find(binding => binding.assetId === assetId)?.voLine ?? null;
}

/**
 * 口播类型同样只认冻结的有效资料。旧请求保留 VO 前缀兼容；新快照里的 M 编号
 * 没有旧前缀语义，缺失文件时才按旧编号规则兜底。
 */
export function isVoiceOverForGeneration(request: FormulaGenerationRequest, logicalCode: string,
  assetId?: string | null): boolean {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) return isVoiceOver(logicalCode);
  if (assetId) {
    const item = snapshot.view.items.find(candidate => candidate.assetId === assetId);
    if (item) return item.voiceOver;
  }
  const item = snapshot.view.items.find(candidate => candidate.codes.some(code => code.logicalCode === logicalCode)
    || candidate.sources.some(source => source.logicalCode === logicalCode));
  return item ? item.voiceOver : isVoiceOver(logicalCode);
}

/**
 * 镜头类别取旧来源文件名里的明确编号；自动 M 编号不制造类别。
 * 缺号没有来源文件时，旧式 G/P/S 编号仍按兼容前缀归类，替代池才能照旧工作。
 */
export function materialKindForGeneration(request: FormulaGenerationRequest, logicalCode: string,
  assetId?: string | null): string {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) return slotKind(logicalCode);
  const source = formulaGenerationSourceForAsset(request, assetId, logicalCode);
  const detected = source?.filenameCode ?? source?.filename.logicalCode ?? null;
  if (detected) return slotKind(detected);
  if (assetId) return '';
  return /^M\d+$/i.test(logicalCode) ? '' : slotKind(logicalCode);
}

/** 人工有效片段；新快照冻结范围内的第一段是下游既有单区间排片入口使用的范围。 */
export function manualRangeForGeneration(request: FormulaGenerationRequest, assetId: string,
  contentFingerprint?: string | null): FormulaSavedAssetRanges['ranges'][number] | null {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (snapshot) {
    const item = snapshot.view.items.find(candidate => candidate.assetId === assetId);
    if (!item || (contentFingerprint && item.contentFingerprint !== contentFingerprint)) return null;
    return item.range?.ranges[0] ?? null;
  }
  return request.input.assetRanges?.find(range => range.assetId === assetId
    && (!contentFingerprint || range.contentFingerprint === contentFingerprint))?.ranges[0] ?? null;
}

export function speechCacheForGeneration(request: FormulaGenerationRequest, assetId: string,
  contentFingerprint?: string | null): FormulaSourceSpeechCache | null {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) return null;
  const item = snapshot.view.items.find(candidate => candidate.assetId === assetId);
  if (!item || (contentFingerprint && item.contentFingerprint !== contentFingerprint)) return null;
  return snapshot.sourceSpeech.find(entry => entry.contentFingerprint === item.contentFingerprint) ?? null;
}
