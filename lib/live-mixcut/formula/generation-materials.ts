import type Database from 'better-sqlite3';
import { isVoiceOver, slotKind } from '../scheduling/text.ts';
import { readFormulaMaterialView, type FormulaMaterialView, type FormulaMaterialViewItem,
  type FormulaMaterialViewSource } from './material-view.ts';
import {
  listFormulaSourceSpeechCaches, readFormulaSourceSpeechCacheById, readFormulaSourceSpeechCacheByReference,
  type FormulaSourceSpeechCache,
} from './speech-cache.ts';
import { formulaLunaAsrReferenceMatches } from './luna-asr-evidence.ts';
import type { FormulaSpeechService } from './speech-provider.ts';
import type { FormulaGenerationRequest } from './generation.ts';
import type { FormulaSavedAssetRanges } from './range-contract.ts';
import { readFormulaMaterialSpeechReferencesForCollection } from './material-speech-reference.ts';
import {
  FORMULA_GENERATION_BOUNDARY_FREEZE_VERSION,
  buildFormulaGenerationBoundaryFreeze,
  formulaGenerationBoundaryGap,
  type FormulaFrozenBoundary,
  type FormulaGenerationBoundaryFreeze,
  type FormulaGenerationBoundaryGap,
} from './generation-boundaries.ts';

/**
 * 生成冻结节点的素材资料结构版本。
 *
 * 和旧请求里的 materialIndex / materialNotes / assetRanges 并存：旧请求没有本字段时
 * 继续按旧文件名和旧冻结资料读取；新请求只从这份自包含快照读取素材事实。
 */
export const FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION = 'formula-generation-material-snapshot/2' as const;
/** 02：新规则冻结动作/状态事实的版本；旧 /2 原样可读，不升格。 */
export const FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3 = 'formula-generation-material-snapshot/3' as const;
export const LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION = 'formula-generation-material-snapshot/1' as const;

export type FormulaGenerationMaterialSnapshotVersion =
  | typeof LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
  | typeof FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
  | typeof FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3;

export function isVersionedFormulaMaterialSnapshot(version: unknown): boolean {
  return version === FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION || version === FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3;
}

export interface FormulaGenerationMaterialSnapshot {
  structureVersion: FormulaGenerationMaterialSnapshotVersion;
  revision: number;
  frozenAt: string;
  collectionId: string | null;
  /** 身份、全部来源绑定、有效类型/说明/范围/平台、原声引用及编号别名。 */
  view: FormulaMaterialView;
  /** 识别原文和逐字时间；用于让执行期字幕与实际播放不依赖今天的缓存表。 */
  sourceSpeech: FormulaSourceSpeechCache[];
  /** Versioned effective-boundary freeze. /1 snapshots do not have this field. */
  boundaries?: FormulaGenerationBoundaryFreeze;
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

function isBoundaryFreeze(value: unknown): value is FormulaGenerationBoundaryFreeze {
  const row = object(value);
  return Boolean(row && row.structureVersion === FORMULA_GENERATION_BOUNDARY_FREEZE_VERSION
    && object(row.byBinding) && object(row.byAsset));
}

function snapshotVersion(value: unknown): FormulaGenerationMaterialSnapshotVersion | null {
  if (value === LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
    || value === FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
    || value === FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3) return value;
  if (typeof value === 'string' && value.startsWith('formula-generation-material-snapshot/')) {
    throw new Error(`不支持的生成素材快照版本：${value}`);
  }
  return null;
}

/**
 * /1 keeps the old fallback behavior when malformed. /2 is a new frozen
 * contract: a damaged boundary projection is an explicit error, never a quiet
 * downgrade to legacy full-clip behavior.
 */
export function formulaGenerationMaterialSnapshot(request: FormulaGenerationRequest): FormulaGenerationMaterialSnapshot | null {
  const value = object(request.input.materialSnapshot);
  if (!value) return null;
  const version = snapshotVersion(value.structureVersion);
  if (!version) return null;
  if (!isMaterialView(value.view) || !Array.isArray(value.sourceSpeech) || typeof value.frozenAt !== 'string') {
    if (version !== LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION) {
      throw new Error('生成素材快照损坏：缺少素材视图或原声证据');
    }
    return null;
  }
  const view = value.view;
  const rawSourceSpeech = value.sourceSpeech;
  const frozenAtValue = value.frozenAt;
  if (version !== LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION && !isBoundaryFreeze(value.boundaries)) {
    throw new Error('生成素材快照损坏：缺少版本化有效片段投影');
  }
  const sourceSpeech = rawSourceSpeech.filter((entry): entry is FormulaSourceSpeechCache => {
    const item = object(entry);
    return Boolean(item && typeof item.contentFingerprint === 'string' && typeof item.status === 'string'
      && typeof item.mediaDurationUs === 'number' && Array.isArray(item.words));
  });
  return {
    structureVersion: version,
    revision: view.revision,
    frozenAt: frozenAtValue,
    collectionId: view.collectionId,
    view,
    sourceSpeech,
    ...(version !== LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
      ? { boundaries: value.boundaries as FormulaGenerationBoundaryFreeze }
      : {}),
  };
}

export function captureFormulaGenerationMaterialSnapshot(db: Database.Database, projectId: string, batchId: string,
  speechService: FormulaSpeechService, frozenAt: string,
  version: typeof FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION | typeof FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3 =
    FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION): FormulaGenerationMaterialSnapshot {
  const view = readFormulaMaterialView(db, projectId, batchId);
  const caches = speechService.configured
    ? listFormulaSourceSpeechCaches(db, projectId, JSON.stringify(speechService.identity)) : new Map<string, FormulaSourceSpeechCache>();
  const fingerprints = new Set(view.items.map(item => item.contentFingerprint));
  const extraCaches: FormulaSourceSpeechCache[] = [];
  if (view.collectionId) {
    const references = readFormulaMaterialSpeechReferencesForCollection(db, view.collectionId,
      view.items.map(item => item.assetId));
    for (const reference of references.values()) {
      if (!reference.speechCacheId) continue;
      const cache = readFormulaSourceSpeechCacheById(db, projectId, reference.speechCacheId);
      if (cache && fingerprints.has(cache.contentFingerprint)) extraCaches.push(cache);
    }
  }
  const boundaries = buildFormulaGenerationBoundaryFreeze(db, projectId, batchId);
  for (const boundary of Object.values(boundaries.byBinding)) {
    for (const reference of [boundary.edges.start.reference, boundary.edges.end.reference]) {
      if (reference?.kind !== 'asr') continue;
      const cache = readFormulaSourceSpeechCacheByReference(
        db, projectId, boundary.contentFingerprint, reference,
      );
      if (cache && fingerprints.has(cache.contentFingerprint)) extraCaches.push(cache);
    }
  }
  const sourceSpeech = [...new Map([...caches.values(), ...extraCaches]
    .filter(entry => fingerprints.has(entry.contentFingerprint))
    .map(entry => [entry.id, entry] as const)).values()]
    .sort((left, right) => left.contentFingerprint.localeCompare(right.contentFingerprint)
      || left.id.localeCompare(right.id));
  return {
    structureVersion: version,
    revision: view.revision,
    frozenAt,
    collectionId: view.collectionId,
    view,
    sourceSpeech,
    boundaries,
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
    if (isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) {
      const manual = snapshot.boundaries?.byAsset[assetId]?.manualRange;
      return manual ? {
        id: manual.id, label: '人工有效片段', protected: null,
        inUs: manual.exactRangeUs.startUs, outUs: manual.exactRangeUs.endUs,
      } : null;
    }
    return item.range?.ranges[0] ?? null;
  }
  return request.input.assetRanges?.find(range => range.assetId === assetId
    && (!contentFingerprint || range.contentFingerprint === contentFingerprint))?.ranges[0] ?? null;
}

export function speechCacheForGeneration(request: FormulaGenerationRequest, assetId: string,
  contentFingerprint?: string | null, bindingId?: string | null): FormulaSourceSpeechCache | null {
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) return null;
  const item = snapshot.view.items.find(candidate => candidate.assetId === assetId);
  if (!item || (contentFingerprint && item.contentFingerprint !== contentFingerprint)) return null;
  if (isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) {
    const boundary = bindingId ? snapshot.boundaries?.byBinding[bindingId] : null;
    const reference = boundary?.edges.start.reference?.kind === 'asr'
      ? boundary.edges.start.reference
      : boundary?.edges.end.reference?.kind === 'asr' ? boundary.edges.end.reference : null;
    if (reference) {
      return snapshot.sourceSpeech.find(entry =>
        entry.contentFingerprint === item.contentFingerprint
        && formulaLunaAsrReferenceMatches(entry, reference)) ?? null;
    }
    if (boundary?.route === 'speech_asr') return null;
  }
  const reference = item.speechReference?.speechCacheId;
  if (reference) {
    const frozen = snapshot.sourceSpeech.find(entry => entry.id === reference);
    if (frozen) return frozen;
  }
  return snapshot.structureVersion === LEGACY_FORMULA_GENERATION_MATERIAL_SNAPSHOT_VERSION
    ? snapshot.sourceSpeech.find(entry => entry.contentFingerprint === item.contentFingerprint) ?? null
    : null;
}

export function formulaGenerationBoundaryForBinding(request: FormulaGenerationRequest,
  bindingId: string | null | undefined): FormulaFrozenBoundary | null {
  if (!bindingId) return null;
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot || !isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) return null;
  return snapshot.boundaries?.byBinding[bindingId] ?? null;
}

export function formulaGenerationBoundaryForAsset(request: FormulaGenerationRequest,
  assetId: string | null | undefined): FormulaFrozenBoundary | null {
  if (!assetId) return null;
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot || !isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)) return null;
  return snapshot.boundaries?.byAsset[assetId] ?? null;
}

export function formulaGenerationBoundaryGapFor(
  snapshot: FormulaGenerationMaterialSnapshot,
  onlyCodes?: readonly string[],
): FormulaGenerationBoundaryGap {
  return formulaGenerationBoundaryGap(snapshot, onlyCodes);
}

export { formulaGenerationBoundaryGap };
