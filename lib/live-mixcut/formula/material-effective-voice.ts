import type Database from 'better-sqlite3';
import { getFormulaCollection } from './collection-store.ts';
import { getFormulaMaterialIndex, type FormulaAssetBinding } from './material-bindings.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaMaterialDetailAssignments } from './material-detail-store.ts';
import {
  formulaMaterialPlannedLine,
  legacyFormulaMaterialVoice,
  readFormulaMaterialVoiceObservations,
  resolveFormulaMaterialVoiceType,
  type FormulaMaterialVoiceType,
  type FormulaMaterialVoiceTypeSource,
} from './material-speech-reference.ts';

export interface FormulaEffectiveMaterialVoice {
  bindingId: string;
  assetId: string;
  contentFingerprint: string;
  logicalCode: string | null;
  available: boolean;
  excludedReason: FormulaAssetBinding['excludedReason'];
  plannedLine: string | null;
  status: FormulaMaterialVoiceType;
  source: FormulaMaterialVoiceTypeSource;
  reason: string;
}

/**
 * 生成前检查使用的有效类型，来源优先级与统一资料视图一致：
 * 人工类型 > 计划台词/旧 VO 兼容资料 > 分析观察。
 *
 * 单独放在轻量模块里，避免 speech-cache / material-analysis 为了检查类型
 * 反过来依赖完整素材视图而形成循环。
 */
export function readFormulaEffectiveMaterialVoices(db: Database.Database, projectId: string, batchId: string):
Map<string, FormulaEffectiveMaterialVoice> {
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const inputs = readFormulaInputs(db, projectId, batchId);
  const definitions = new Map((inputs.materials?.rows ?? []).flatMap(row =>
    'logicalCode' in row ? [[row.logicalCode, row] as const] : []));
  const collection = getFormulaCollection(db, projectId, batchId);
  const assetIds = [...new Set(index.bindings.map(binding => binding.assetId))];
  const details = collection ? readFormulaMaterialDetailAssignments(db, collection.id, assetIds) : new Map();
  const observations = collection ? readFormulaMaterialVoiceObservations(db, collection.id, assetIds) : new Map();
  const result = new Map<string, FormulaEffectiveMaterialVoice>();
  for (const binding of index.bindings) {
    const definition = binding.logicalCode ? definitions.get(binding.logicalCode) : undefined;
    const plannedLine = formulaMaterialPlannedLine(binding.voLine, definition?.fields);
    const legacy = legacyFormulaMaterialVoice({
      detectedCode: binding.detectedCode,
      plannedLine,
      fields: definition?.fields,
    });
    const resolved = resolveFormulaMaterialVoiceType({
      manual: details.get(binding.assetId)?.voiceOver,
      legacy,
      observed: observations.get(binding.assetId),
    });
    result.set(binding.id, {
      bindingId: binding.id,
      assetId: binding.assetId,
      contentFingerprint: binding.contentFingerprint,
      logicalCode: binding.logicalCode,
      available: binding.available,
      excludedReason: binding.excludedReason,
      plannedLine,
      ...resolved,
    });
  }
  return result;
}
