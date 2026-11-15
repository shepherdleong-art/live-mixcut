/**
 * 分析画面的结果按素材内容存在项目下。
 *
 * 视觉模型只看画面，给出有效片段和一句简短的画面描述；同一段素材（内容指纹相同）
 * 无论出现在哪个批次，都只分析一次。口播镜头不做画面分析：它的有效片段按原声说话起止算。
 *
 * 有效片段从最关键的那一下算起，开头的铺垫算废片（任务 08）。之前按画质挑有效片段的分析
 * 当作没分析：生成前检查会拦，「分析画面」会重做，并用新结果替换旧的。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  VIDEO_BOUNDARY_ANALYSIS_METHOD, videoEffectiveBoundaryIsComplete, videoEffectiveUsableRanges,
  type VideoContentAnalysis, type VideoEffectiveBoundary,
} from '../../media-core/adapters/video-analysis.ts';
import { getFormulaMaterialIndex } from './material-bindings.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaEffectiveMaterialVoices } from './material-effective-voice.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from './material-folders.ts';

export interface FormulaMaterialAnalysis {
  id: string;
  contentFingerprint: string;
  durationUs: number;
  usableInUs: number;
  usableOutUs: number;
  description: string;
  providerId: string;
  providerName: string;
  model: string;
  analyzedAt: string;
  analysis: VideoContentAnalysis;
}

export interface FormulaMaterialAnalysisGap {
  /** 还差分析的素材编号；按编号顺序。 */
  missingCodes: string[];
  /** 每个编号还差几段文件。 */
  missingByCode: Record<string, number>;
  /** 还差几段，合计。 */
  missingSources: number;
}

interface AnalysisRow {
  id: string; contentFingerprint: string; durationUs: number; usableInUs: number; usableOutUs: number;
  description: string; providerId: string; providerName: string; model: string; analyzedAt: string; analysisJson: string;
}

function toAnalysis(row: AnalysisRow): FormulaMaterialAnalysis {
  return {
    id: row.id, contentFingerprint: row.contentFingerprint, durationUs: row.durationUs,
    usableInUs: row.usableInUs, usableOutUs: row.usableOutUs, description: row.description,
    providerId: row.providerId, providerName: row.providerName, model: row.model, analyzedAt: row.analyzedAt,
    analysis: JSON.parse(row.analysisJson) as VideoContentAnalysis,
  };
}

/**
 * 有效片段只认正片边界（boundary）。boundary 明确未完成时返回 null，绝不回退整段。
 * 没有 boundary 的旧形态分析仍可读取显式 usableRanges（兼容直接构造的分析），
 * 但缺少模型字段的真实返回已经由 readVideoEffectiveBoundary 记为 incomplete。
 */
export function pickFormulaUsableRange(analysis: VideoContentAnalysis): { inUs: number; outUs: number } | null {
  if (analysis.boundary) {
    const range = videoEffectiveUsableRanges(analysis.boundary)[0];
    return range ? { inUs: Math.round(range.startUs), outUs: Math.round(range.endUs) } : null;
  }
  let best: VideoContentAnalysis['usableRanges'][number] | null = null;
  for (const range of analysis.usableRanges) {
    if (!(range.endUs > range.startUs)) continue;
    if (!best || range.qualityScore > best.qualityScore
      || (range.qualityScore === best.qualityScore && range.endUs - range.startUs > best.endUs - best.startUs)) best = range;
  }
  return best ? { inUs: Math.round(best.startUs), outUs: Math.round(best.endUs) } : null;
}

/** 非口播素材要能生成，必须有合法 boundary；旧形态的显式 usableRanges 继续兼容。 */
export function isFormulaAnalysisBoundaryComplete(analysis: VideoContentAnalysis): boolean {
  if (analysis.boundary) return videoEffectiveBoundaryIsComplete(analysis.boundary);
  return analysis.usableRanges.some(range => range.endUs > range.startUs);
}

/** 画面描述：优先用整体总结，没有就用各段的描述拼起来。 */
export function formulaAnalysisDescription(analysis: VideoContentAnalysis): string {
  return (analysis.summary || analysis.scenes.map(scene => scene.description).filter(Boolean).join('；')).slice(0, 400);
}

export function isCurrentFormulaAnalysis(analysis: VideoContentAnalysis): boolean {
  return analysis.method === VIDEO_BOUNDARY_ANALYSIS_METHOD;
}

/** 只列按现行方法做的分析；旧方法的分析等同于没分析（但原始行仍可按素材读取说明）。 */
export function listFormulaMaterialAnalyses(db: Database.Database, projectId: string): Map<string, FormulaMaterialAnalysis> {
  const rows = db.prepare('SELECT * FROM live_mixcut_formula_material_analysis WHERE projectId=? ORDER BY analyzedAt, rowid')
    .all(projectId) as AnalysisRow[];
  return new Map(rows.map(toAnalysis).filter(item => isCurrentFormulaAnalysis(item.analysis))
    .map(item => [item.contentFingerprint, item]));
}

/** 所有方法的分析行：旧方法结果仍保留用于说明和缓存观察，但不能当作现行边界。 */
export function listAllFormulaMaterialAnalyses(db: Database.Database, projectId: string): Map<string, FormulaMaterialAnalysis> {
  const rows = db.prepare('SELECT * FROM live_mixcut_formula_material_analysis WHERE projectId=? ORDER BY analyzedAt, rowid')
    .all(projectId) as AnalysisRow[];
  return new Map(rows.map(toAnalysis).map(item => [item.contentFingerprint, item]));
}

export function readFormulaMaterialAnalysis(db: Database.Database, projectId: string, contentFingerprint: string): FormulaMaterialAnalysis | null {
  const row = db.prepare('SELECT * FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .get(projectId, contentFingerprint) as AnalysisRow | undefined;
  return row ? toAnalysis(row) : null;
}

/**
 * 保存一段素材的画面分析。同一方法的分析只留第一份：同样的画面分析两次没有意义，
 * 而且并发调用时后到的结果不该覆盖先到的。旧方法的分析由新方法的结果替换。
 */
export function saveFormulaMaterialAnalysis(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; analysis: VideoContentAnalysis;
  provider: { id: string; name: string; model: string };
}): FormulaMaterialAnalysis {
  const range = pickFormulaUsableRange(input.analysis) ?? { inUs: 0, outUs: 0 };
  // 保存边界就是词表版本的落点：旧分析不会被重新保存，只有新结果才补上当前版本；
  // 这样旧缓存不会被误当成新词表结果，也不需要每个调用方自己记得填。
  const storedAnalysis: VideoContentAnalysis = input.analysis.folders !== undefined && input.analysis.foldersMethod === undefined
    ? { ...input.analysis, foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD }
    : input.analysis;
  // incomplete 以 0/0 落库（列 NOT NULL），由 analysis.boundary.status 区分，不伪造全片。
  // 素材时长用探测到的；旧分析没有时长，才退回正片边界或显式有效片段的结尾。
  const durationUs = input.analysis.durationUs ?? input.analysis.boundary?.endUs
    ?? input.analysis.usableRanges.reduce((max, item) => Math.max(max, item.endUs), 0);
  db.prepare(`INSERT INTO live_mixcut_formula_material_analysis
    (id,projectId,contentFingerprint,durationUs,usableInUs,usableOutUs,description,providerId,providerName,model,analysisJson,analyzedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId, contentFingerprint) DO UPDATE SET
      id=excluded.id, durationUs=excluded.durationUs, usableInUs=excluded.usableInUs, usableOutUs=excluded.usableOutUs,
      description=excluded.description, providerId=excluded.providerId, providerName=excluded.providerName,
      model=excluded.model, analysisJson=excluded.analysisJson, analyzedAt=excluded.analyzedAt
    WHERE json_extract(live_mixcut_formula_material_analysis.analysisJson, '$.method') IS NOT ?
      OR json_extract(live_mixcut_formula_material_analysis.analysisJson, '$.boundary.status') = 'incomplete'`)
    .run(randomUUID(), projectId, input.contentFingerprint, Math.round(durationUs), range.inUs, range.outUs,
      formulaAnalysisDescription(input.analysis), input.provider.id, input.provider.name, input.provider.model,
      JSON.stringify(storedAnalysis), new Date().toISOString(), VIDEO_BOUNDARY_ANALYSIS_METHOD);
  return readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint)!;
}

/**
 * 保存复核后的正片边界。复核只能更新同一条现行方法的分析，不改说明和用途；
 * reviewed_* 按新边界派生有效片段，incomplete 以 0/0 落库但保留未完成状态。
 */
export function saveFormulaMaterialAnalysisReview(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; boundary: VideoEffectiveBoundary;
}): FormulaMaterialAnalysis {
  const existing = readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint);
  if (!existing) throw new Error('边界复核保存失败：找不到这段素材的画面分析');
  if (!isCurrentFormulaAnalysis(existing.analysis)) throw new Error('边界复核保存失败：画面分析不是现行方法');
  const ranges = videoEffectiveUsableRanges(input.boundary);
  const range = ranges[0] ?? { startUs: 0, endUs: 0 };
  const analysis: VideoContentAnalysis = { ...existing.analysis, usableRanges: ranges, boundary: input.boundary };
  db.prepare(`UPDATE live_mixcut_formula_material_analysis
    SET durationUs=?,usableInUs=?,usableOutUs=?,analysisJson=?,analyzedAt=?
    WHERE projectId=? AND contentFingerprint=?`)
    .run(Math.round(existing.analysis.durationUs ?? existing.durationUs), range.startUs, range.endUs,
      JSON.stringify(analysis), new Date().toISOString(), projectId, input.contentFingerprint);
  return readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint)!;
}

/**
 * 生成前检查：本批公式用到、但还没有画面分析的非口播素材。
 *
 * 只统计正式、可用的文件：预览/代理文件不算，副本丢失的也算不了。
 * 口径与生成一致——传进来的编号是这次真正要生成的脚本用到的编号。
 */
export function formulaMaterialAnalysisGap(db: Database.Database, projectId: string, batchId: string,
  onlyCodes?: readonly string[]): FormulaMaterialAnalysisGap {
  const scripts = readFormulaInputs(db, projectId, batchId).scripts?.rows ?? [];
  const referenced = new Set<string>(onlyCodes ?? []);
  if (!onlyCodes) {
    for (const row of scripts) {
      if (!('codes' in row)) continue;
      for (const code of row.codes) referenced.add(code);
    }
  }
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const analysed = listFormulaMaterialAnalyses(db, projectId);
  const voices = readFormulaEffectiveMaterialVoices(db, projectId, batchId);
  const missingByCode: Record<string, number> = {};
  let missingSources = 0;
  for (const binding of index.bindings) {
    const code = binding.logicalCode;
    if (!code || !referenced.has(code)) continue;
    if (binding.excludedReason || !binding.available) continue;
    // 生成前缺口不要求口播画面：口播有效片段按原声说话起止算；
    // 用途分析仍会补视觉观察，但不会拿抽帧结果冒充原声区间。
    if (voices.get(binding.id)?.status === 'yes') continue;
    const analysis = analysed.get(binding.contentFingerprint);
    // 非口播必须已有现行方法的合法正片边界；缺字段/非法帧号的 incomplete 视为没分析。
    if (analysis && isCurrentFormulaAnalysis(analysis.analysis)
      && isFormulaAnalysisBoundaryComplete(analysis.analysis)) continue;
    missingByCode[code] = (missingByCode[code] ?? 0) + 1;
    missingSources += 1;
  }
  return {
    missingCodes: Object.keys(missingByCode).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    missingByCode,
    missingSources,
  };
}
