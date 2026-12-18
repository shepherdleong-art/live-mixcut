/** 画面观察按项目和内容缓存；持久化边界按显式方法版本读取，旧规则保持原语义。 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  VIDEO_BOUNDARY_ANALYSIS_METHOD, VIDEO_ACTION_EVIDENCE_VERSION, videoEffectiveBoundaryIsComplete, videoEffectiveUsableRanges,
  readVideoActionEvidence, type VideoActionEvidence, type VideoContentAnalysis, type VideoEffectiveBoundary,
} from '../../media-core/adapters/video-analysis.ts';
import { getFormulaMaterialIndex } from './material-bindings.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaEffectiveMaterialVoices } from './material-effective-voice.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from './material-folders.ts';
import {
  readAutomaticVideoBoundaryFacts, readStoredVideoBoundaryVersion, readStoredVideoEffectiveBoundary,
  type StoredVideoEffectiveBoundaryVersion,
} from '../../media-core/effective-boundary-policy.ts';
import { listFormulaBoundarySpeechCaches } from './speech-cache.ts';
import { captureFormulaSpeechService } from './speech-provider.ts';
import { readFormulaAssetRanges } from './asset-ranges.ts';
import { getFormulaCollection } from './collection-store.ts';
import { readFormulaLunaBindingDecisions } from './material-luna-boundary-store.ts';
import { formulaLunaAsrReference, formulaLunaVoice } from './luna-boundary-orchestration.ts';
import { alignRangeInwardToFrames } from '../../media-core/render-contract.ts';
import {
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from '../../media-core/luna-boundary/final-method.ts';
import { boundaryBindingInputMismatches } from './boundary-inputs.ts';
import { formulaLunaSpeechTimestampIssue } from './luna-asr-evidence.ts';
import {
  MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, readMaterialSellingPointEvidenceSet,
  type MaterialSellingPointEvidence, type MaterialSellingPointEvidenceSet,
  type SellingPointRequirementEvidence,
} from './material-selling-point-evidence.ts';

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
  profilePromptKey?: string;
  profileVariants?: Record<string, { observation: VideoContentAnalysis; providerId: string; providerName: string; model: string }>;
  /** Version of the persisted boundary that produced the effective range. */
  boundaryVersion: StoredVideoEffectiveBoundaryVersion | null;
  /** Fail-closed validation issues for a malformed or incomplete Luna fact set. */
  boundaryIssues: string[];
}

export interface FormulaMaterialAnalysisGap {
  /** 缺画面分析或有效片段的素材编号；按编号顺序。 */
  missingCodes: string[];
  /** 每个编号还差几段文件。 */
  missingByCode: Record<string, number>;
  reasonsByCode: Record<string, string[]>;
  /** 还差几段，合计。 */
  missingSources: number;
}

/** 导入时已保存的探测时长，供未做画面观察的素材本地计算默认范围。 */
export function listFormulaAssetDurations(db: Database.Database, projectId: string): Map<string, number> {
  const result = new Map<string, number>();
  const rows = db.prepare('SELECT id,mediaJson FROM live_mixcut_assets WHERE projectId=?').all(projectId) as
    Array<{ id: string; mediaJson: string }>;
  for (const row of rows) {
    try {
      const media = JSON.parse(row.mediaJson) as { durationUs?: number; durationSec?: number };
      const durationUs = media.durationUs ?? Math.round((media.durationSec ?? 0) * 1_000_000);
      if (Number.isSafeInteger(durationUs) && durationUs > 0) result.set(row.id, durationUs);
    } catch { /* 没有合法探测时长时等显式分析核验，不猜全片。 */ }
  }
  return result;
}

interface AnalysisRow {
  id: string; contentFingerprint: string; durationUs: number; usableInUs: number; usableOutUs: number;
  description: string; providerId: string; providerName: string; model: string; analyzedAt: string; analysisJson: string;
}

function toAnalysis(row: AnalysisRow): FormulaMaterialAnalysis {
  const { profilePromptKey, profileVariants, ...parsed } = JSON.parse(row.analysisJson) as VideoContentAnalysis
    & Pick<FormulaMaterialAnalysis, 'profilePromptKey' | 'profileVariants'>;
  const boundaryVersion = parsed.boundary ? readStoredVideoBoundaryVersion(parsed.boundary) : null;
  const boundaryFacts = parsed.boundary ? readAutomaticVideoBoundaryFacts(parsed.boundary) : null;
  const boundary = parsed.boundary ? readStoredVideoEffectiveBoundary(parsed.boundary) : parsed.boundary;
  // 02：未知/损坏的动作证据版本不能被当成已验证；读回时规范化，保留原始不确定原因。
  let normalizedActionEvidence: VideoActionEvidence | undefined;
  if (parsed.actionEvidence !== undefined) {
    const checked = readVideoActionEvidence(parsed.actionEvidence, row.durationUs);
    if (checked) normalizedActionEvidence = checked;
  }
  const baseAnalysis = { ...parsed } as VideoContentAnalysis;
  if (parsed.actionEvidence !== undefined) {
    if (normalizedActionEvidence) baseAnalysis.actionEvidence = normalizedActionEvidence;
    else delete baseAnalysis.actionEvidence;
  }
  // 03：定向卖点证据必须严格按版本读回；旧记录缺字段或未知版本不能当成已证实结论。
  if (parsed.sellingPointEvidence !== undefined) {
    const evidenceSet = readMaterialSellingPointEvidenceSet(parsed.sellingPointEvidence);
    if (evidenceSet) baseAnalysis.sellingPointEvidence = evidenceSet;
    else delete baseAnalysis.sellingPointEvidence;
  }
  const analysis = boundary
    ? { ...baseAnalysis, boundary, usableRanges: videoEffectiveUsableRanges(boundary) }
    : baseAnalysis;
  const range = boundary ? videoEffectiveUsableRanges(boundary)[0] : null;
  const finalMethodIssue = boundaryFacts?.facts
    ? lunaFinalMethodIssue(boundaryFacts.facts.cacheIdentity.method) : null;
  return {
    id: row.id, contentFingerprint: row.contentFingerprint, durationUs: row.durationUs,
    usableInUs: boundary ? range?.startUs ?? 0 : row.usableInUs,
    usableOutUs: boundary ? range?.endUs ?? 0 : row.usableOutUs, description: row.description,
    providerId: row.providerId, providerName: row.providerName, model: row.model, analyzedAt: row.analyzedAt,
    analysis, profilePromptKey, profileVariants, boundaryVersion, boundaryIssues: boundaryFacts?.version === 'luna_boundary_facts'
      ? [...(finalMethodIssue ? [finalMethodIssue] : []), ...boundaryFacts.issues] : [],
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
  profilePromptKey?: string;
}): FormulaMaterialAnalysis {
  const boundary = input.analysis.boundary
    ? readStoredVideoEffectiveBoundary(input.analysis.boundary) : input.analysis.boundary;
  const analysis: VideoContentAnalysis = boundary
    ? { ...input.analysis, boundary, usableRanges: videoEffectiveUsableRanges(boundary) }
    : input.analysis;
  const range = pickFormulaUsableRange(analysis) ?? { inUs: 0, outUs: 0 };
  // 保存边界就是词表版本的落点：旧分析不会被重新保存，只有新结果才补上当前版本；
  // 这样旧缓存不会被误当成新词表结果，也不需要每个调用方自己记得填。
  const storedAnalysis: VideoContentAnalysis = analysis.folders !== undefined && analysis.foldersMethod === undefined
    ? { ...analysis, foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD }
    : analysis;
  // incomplete 以 0/0 落库（列 NOT NULL），由 analysis.boundary.status 区分，不伪造全片。
  // 素材时长用探测到的；旧分析没有时长，才退回正片边界或显式有效片段的结尾。
  const durationUs = analysis.durationUs ?? analysis.boundary?.endUs
    ?? analysis.usableRanges.reduce((max, item) => Math.max(max, item.endUs), 0);
  db.prepare(`INSERT INTO live_mixcut_formula_material_analysis
    (id,projectId,contentFingerprint,durationUs,usableInUs,usableOutUs,description,providerId,providerName,model,analysisJson,analyzedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId, contentFingerprint) DO UPDATE SET
      id=excluded.id, durationUs=excluded.durationUs, usableInUs=excluded.usableInUs, usableOutUs=excluded.usableOutUs,
      description=excluded.description, providerId=excluded.providerId, providerName=excluded.providerName,
      model=excluded.model, analysisJson=excluded.analysisJson, analyzedAt=excluded.analyzedAt
    WHERE json_extract(live_mixcut_formula_material_analysis.analysisJson, '$.method') IS NOT ?
      OR (? IS NULL AND json_extract(live_mixcut_formula_material_analysis.analysisJson, '$.boundary.status') = 'incomplete'
        AND json_extract(live_mixcut_formula_material_analysis.analysisJson, '$.boundary.policy.method') IS NULL)`)
    .run(randomUUID(), projectId, input.contentFingerprint, Math.round(durationUs), range.inUs, range.outUs,
      formulaAnalysisDescription(analysis), input.provider.id, input.provider.name, input.provider.model,
      JSON.stringify({ ...storedAnalysis, profilePromptKey: input.profilePromptKey }), new Date().toISOString(),
      VIDEO_BOUNDARY_ANALYSIS_METHOD, input.profilePromptKey ?? null);
  if (input.profilePromptKey) {
    // 同一原片保留第一份公共观察。其他提示词的回答独立追加，重试不能覆盖已保存的回答。
    db.prepare(`UPDATE live_mixcut_formula_material_analysis
      SET analysisJson=json_insert(analysisJson, ?, json(?))
      WHERE projectId=? AND contentFingerprint=? AND json_extract(analysisJson, '$.profilePromptKey') IS NOT ?`)
      .run(`$.profileVariants."${input.profilePromptKey}"`, JSON.stringify({ observation: storedAnalysis,
        providerId: input.provider.id, providerName: input.provider.name, model: input.provider.model }),
      projectId, input.contentFingerprint, input.profilePromptKey);
  }
  return readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint)!;
}

/** 02：只读版本化动作/状态证据；旧分析没有或版本不认识返回 null（绝不从旧单 action 猜）。 */
export function readFormulaActionEvidence(db: Database.Database, projectId: string, contentFingerprint: string): VideoActionEvidence | null {
  return readFormulaMaterialAnalysis(db, projectId, contentFingerprint)?.analysis.actionEvidence ?? null;
}

/**
 * 02：局部补证专用保存：只 patch analysisJson 里的 actionEvidence 字段，
 * 不覆盖旧单 action、说明、边界或人工区间；同一行按内容指纹更新，供按需补证。
 */
export function saveFormulaActionEvidence(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; evidence: VideoActionEvidence;
}): VideoActionEvidence {
  const existing = readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint);
  if (!existing) throw new Error('动作证据保存失败：这段素材还没有画面分析');
  if (input.evidence.version !== VIDEO_ACTION_EVIDENCE_VERSION || !Array.isArray(input.evidence.facts)) {
    throw new Error('动作证据保存失败：版本或结构不正确');
  }
  const canonical = readVideoActionEvidence(input.evidence, existing.durationUs);
  if (!canonical) throw new Error('动作证据保存失败：版本或结构不正确');
  const result = db.prepare(`UPDATE live_mixcut_formula_material_analysis
    SET analysisJson=json_set(analysisJson, '$.actionEvidence', json(?))
    WHERE projectId=? AND contentFingerprint=?`).run(JSON.stringify(canonical), projectId, input.contentFingerprint);
  if (result.changes < 1) throw new Error('动作证据保存失败：找不到对应分析行');
  return readFormulaActionEvidence(db, projectId, input.contentFingerprint)!;
}

/**
 * 工单 03：定向卖点证据按内容行追加/替换（绑定键 = 卖点库版本 + 摘要/需求指纹 + 模型/配置）。
 * 只改 analysisJson.sellingPointEvidence；不覆盖基础画面观察、动作/状态事实、边界、
 * 人工说明或人工有效片段。同一绑定键重写为最新，不同绑定键保留为历史，按绑定精确读取。
 */
export function saveFormulaMaterialSellingPointEvidence(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; set: MaterialSellingPointEvidenceSet;
}): FormulaMaterialAnalysis {
  const existing = readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint);
  if (!existing) throw new Error('卖点证据保存失败：这段素材还没有画面分析');
  const incoming = readMaterialSellingPointEvidenceSet(input.set);
  if (!incoming) throw new Error('卖点证据保存失败：版本或结构不正确');
  const current = readMaterialSellingPointEvidenceSet(existing.analysis.sellingPointEvidence);
  const merged = new Map<string, MaterialSellingPointEvidence>();
  for (const entry of current?.entries ?? []) merged.set(entry.bindingKey, entry);
  for (const entry of incoming.entries) {
    merged.delete(entry.bindingKey);
    merged.set(entry.bindingKey, entry);
  }
  const entries = [...merged.values()].slice(-16);
  const nextSet: MaterialSellingPointEvidenceSet = {
    version: MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, entries,
  };
  const result = db.prepare(`UPDATE live_mixcut_formula_material_analysis
    SET analysisJson=json_set(analysisJson, '$.sellingPointEvidence', json(?))
    WHERE projectId=? AND contentFingerprint=?`)
    .run(JSON.stringify(nextSet), projectId, input.contentFingerprint);
  if (result.changes < 1) throw new Error('卖点证据保存失败：找不到对应分析行');
  return readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint)!;
}

export interface ReadFormulaMaterialSellingPointEvidenceInput {
  /** 按内容身份读取；或用 batchId + bindingId 按素材绑定读取。 */
  contentFingerprint?: string;
  batchId?: string;
  bindingId?: string;
  bindingKey?: string;
  libraryId?: string;
  libraryRevision?: number;
  summaryFingerprint?: string;
  requirementsFingerprint?: string;
  providerId?: string;
  model?: string;
  configFingerprint?: string;
  requirementId?: string;
}

export interface FormulaMaterialSellingPointEvidenceRead {
  contentFingerprint: string | null;
  matchedBindingKey: string | null;
  evidence: MaterialSellingPointEvidence | null;
  requirements: SellingPointRequirementEvidence[];
  requirement: SellingPointRequirementEvidence | null;
}

function resolveBindingContentFingerprint(db: Database.Database, projectId: string,
  input: ReadFormulaMaterialSellingPointEvidenceInput): string | null {
  if (input.contentFingerprint) return input.contentFingerprint;
  if (!input.bindingId) return null;
  if (input.batchId) {
    const row = db.prepare(`SELECT b.contentFingerprint FROM live_mixcut_formula_asset_bindings b
      JOIN live_mixcut_formula_collections c ON c.id=b.collectionId
      WHERE c.projectId=? AND c.batchId=? AND b.id=?`)
      .get(projectId, input.batchId, input.bindingId) as { contentFingerprint: string } | undefined;
    return row?.contentFingerprint ?? null;
  }
  const row = db.prepare(`SELECT b.contentFingerprint FROM live_mixcut_formula_asset_bindings b
    JOIN live_mixcut_formula_collections c ON c.id=b.collectionId
    WHERE c.projectId=? AND b.id=?`)
    .get(projectId, input.bindingId) as { contentFingerprint: string } | undefined;
  return row?.contentFingerprint ?? null;
}

/**
 * 工单 03 → 04 的只读入口：按素材绑定（batchId+bindingId 或 contentFingerprint）、
 * 卖点库版本/摘要指纹、模型/配置和需求 ID 读取已保存的定向证据；不写库、不调用模型。
 * 旧记录、未知版本或无匹配证据时返回 evidence:null / requirements:[]，绝不伪造或猜测。
 */
export function readFormulaMaterialSellingPointEvidence(db: Database.Database, projectId: string,
  input: ReadFormulaMaterialSellingPointEvidenceInput): FormulaMaterialSellingPointEvidenceRead {
  const contentFingerprint = resolveBindingContentFingerprint(db, projectId, input);
  if (!contentFingerprint) {
    return { contentFingerprint: null, matchedBindingKey: null, evidence: null, requirements: [], requirement: null };
  }
  const row = readFormulaMaterialAnalysis(db, projectId, contentFingerprint);
  const set = row?.analysis.sellingPointEvidence ?? null;
  const candidates = (set?.entries ?? []).filter(entry =>
    (!input.bindingKey || entry.bindingKey === input.bindingKey)
    && (!input.libraryId || entry.libraryId === input.libraryId)
    && (input.libraryRevision === undefined || entry.libraryRevision === input.libraryRevision)
    && (!input.summaryFingerprint || entry.summaryFingerprint === input.summaryFingerprint)
    && (!input.requirementsFingerprint || entry.requirementsFingerprint === input.requirementsFingerprint)
    && (!input.providerId || entry.model.providerId === input.providerId)
    && (!input.model || entry.model.model === input.model)
    && (!input.configFingerprint || entry.model.configFingerprint === input.configFingerprint));
  const evidence = candidates.length ? candidates[candidates.length - 1] : null;
  if (!evidence) {
    return { contentFingerprint, matchedBindingKey: null, evidence: null, requirements: [], requirement: null };
  }
  const requirements = input.requirementId
    ? evidence.requirements.filter(item => item.requirementId === input.requirementId)
    : evidence.requirements.slice();
  if (input.requirementId && requirements.length === 0) {
    // 指定了要求 ID 却没有该项记录（例如从未知/已移除要求读取）：不返回任何可被当作证实的证据。
    return { contentFingerprint, matchedBindingKey: null, evidence: null, requirements: [], requirement: null };
  }
  return {
    contentFingerprint, matchedBindingKey: evidence.bindingKey, evidence,
    requirements, requirement: requirements[0] ?? null,
  };
}

export function materialProfileObservation(shared: FormulaMaterialAnalysis | undefined, promptKey: string,
  allowLegacy = false): FormulaMaterialAnalysis | undefined {
  if (!shared) return undefined;
  if (shared.profilePromptKey === promptKey) return shared;
  const variant = shared.profileVariants?.[promptKey];
  if (!variant) return !shared.profilePromptKey && !shared.profileVariants && allowLegacy ? shared : undefined;
  return { ...shared, providerId: variant.providerId, providerName: variant.providerName, model: variant.model,
    description: formulaAnalysisDescription(variant.observation), analysis: variant.observation };
}

/**
 * 保存本地计算的有效片段，仅更新现行分析的边界，不改说明和用途；
 * incomplete 以 0/0 落库但保留未完成状态，不回退全片。
 */
export function saveFormulaMaterialAnalysisBoundary(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; boundary: VideoEffectiveBoundary; durationUs?: number;
}): FormulaMaterialAnalysis {
  const existing = readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint);
  if (!existing) throw new Error('有效片段保存失败：找不到这段素材的画面分析');
  if (!isCurrentFormulaAnalysis(existing.analysis)) throw new Error('有效片段保存失败：画面分析不是现行方法');
  const boundary = readStoredVideoEffectiveBoundary(input.boundary) ?? input.boundary;
  const ranges = videoEffectiveUsableRanges(boundary);
  const range = ranges[0] ?? { startUs: 0, endUs: 0 };
  const durationUs = input.durationUs ?? existing.analysis.durationUs ?? existing.durationUs;
  db.prepare(`UPDATE live_mixcut_formula_material_analysis
    SET durationUs=?,usableInUs=?,usableOutUs=?,
      analysisJson=json_set(analysisJson, '$.durationUs', ?, '$.usableRanges', json(?), '$.boundary', json(?)),analyzedAt=?
    WHERE projectId=? AND contentFingerprint=?`)
    .run(Math.round(durationUs), range.startUs, range.endUs,
      durationUs, JSON.stringify(ranges), JSON.stringify(boundary), new Date().toISOString(), projectId, input.contentFingerprint);
  return readFormulaMaterialAnalysis(db, projectId, input.contentFingerprint)!;
}

/** 历史复核读写入口；现行素材流程只调用本地边界计算。 */
export const saveFormulaMaterialAnalysisReview = saveFormulaMaterialAnalysisBoundary;

/**
 * 生成前检查：本批公式用到、但还没有可用有效片段的素材。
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
  const durations = listFormulaAssetDurations(db, projectId);
  const voices = readFormulaEffectiveMaterialVoices(db, projectId, batchId);
  const service = captureFormulaSpeechService();
  const caches = listFormulaBoundarySpeechCaches(db, projectId, service.configured ? JSON.stringify(service.identity) : undefined);
  const rangeItems = readFormulaAssetRanges(db, projectId, batchId).items;
  const manual = new Map(rangeItems
    .filter(item => {
      if (item.saved?.contentFingerprint !== item.contentFingerprint || item.saved.ranges.length !== 1) return false;
      const durationUs = item.saved.mediaDurationUs ?? durations.get(item.assetId)
        ?? analysed.get(item.contentFingerprint)?.durationUs ?? 0;
      return alignRangeInwardToFrames({
        startUs: item.saved.ranges[0].inUs,
        endUs: item.saved.ranges[0].outUs,
      }, durationUs) !== null;
    })
    .map(item => [item.assetId, item.saved!] as const));
  const collection = getFormulaCollection(db, projectId, batchId);
  const bindingDecisions = collection
    ? readFormulaLunaBindingDecisions(db, collection.id, index.bindings.map(binding => binding.id))
    : new Map();
  const missingByCode: Record<string, number> = {};
  const reasonsByCode: Record<string, string[]> = {};
  let missingSources = 0;
  for (const binding of index.bindings) {
    const code = binding.logicalCode;
    if (!code || !referenced.has(code)) continue;
    if (binding.excludedReason || !binding.available) continue;
    if (manual.has(binding.assetId)) continue;
    const analysis = analysed.get(binding.contentFingerprint);
    const decision = bindingDecisions.get(binding.id);
    const boundaryCache = caches.get(binding.contentFingerprint);
    if (decision?.facts.status === 'complete'
      && isCurrentLunaFinalMethod(decision.facts.cacheIdentity.method)
      && decision.contentFingerprint === binding.contentFingerprint) {
      const currentVoice = voices.get(binding.id);
      const expectedSpeechType = currentVoice?.status === 'yes' ? 'speech'
        : currentVoice?.status === 'no' ? 'non_speech' : 'unknown';
      const expectedSource = formulaLunaVoice(currentVoice?.status ?? 'unknown',
        currentVoice?.source ?? 'unknown').source;
      const asrReference = formulaLunaAsrReference(boundaryCache);
      if (boundaryBindingInputMismatches(decision.facts, {
        speechType: expectedSpeechType,
        speechTypeSource: expectedSource,
        plannedLine: currentVoice?.plannedLine ?? null,
        asrReference,
        manualRangeRevision: null,
      }).length === 0) continue;
    }
    // A new versioned decision that is not complete must fail closed. Do not
    // replace it with the legacy local rule.
    const storedBoundary = analysis?.analysis.boundary;
    // Historical visual and filming-command results remain readable for
    // browsing, but only a persisted Luna fact set satisfies the new flow.
    // Missing boundaries and legacy methods stay explicit gaps instead of
    // synthesizing another local one-second suggestion.
    if (!decision && storedBoundary
      && readStoredVideoBoundaryVersion(storedBoundary) === 'luna_boundary_facts'
      && isCurrentLunaFinalMethod(storedBoundary.automaticFacts?.cacheIdentity.method)
      && storedBoundary.automaticFacts?.cacheIdentity.contentFingerprint === binding.contentFingerprint
      && isFormulaAnalysisBoundaryComplete(analysis!.analysis)) continue;
    missingByCode[code] = (missingByCode[code] ?? 0) + 1;
    missingSources += 1;
    const facts = decision?.facts ?? storedBoundary?.automaticFacts;
    const reason = formulaLunaSpeechTimestampIssue(facts, boundaryCache)
      ?? (analysis ? '尚无可用的有效片段' : '尚未分析画面');
    (reasonsByCode[code] ??= []).push(reason);
  }
  return {
    missingCodes: Object.keys(missingByCode).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    missingByCode,
    reasonsByCode,
    missingSources,
  };
}
