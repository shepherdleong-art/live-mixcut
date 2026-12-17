import type Database from 'better-sqlite3';
import {
  recommendCoverCandidates,
  type CoverCandidateClip,
  type CoverCandidateSource,
  type CoverRecommendationAnalysis,
  type CoverRecommendationResult,
} from './cover-recommendations.ts';
import { parseMaterialFilename } from './parse.ts';

interface CoverPoolAssetFact {
  assetId: string;
  displayName: string;
  durationSec: number | null;
  excluded: boolean;
}

interface CoverPoolClipFact {
  assetId: string;
  sourceStartUs: number;
  sourceEndUs: number;
}

export interface ReadCoverRecommendationsInput {
  projectId: string;
  batchId: string;
  planId: string;
  outputVersionId: string | null;
  poolAssets: readonly CoverPoolAssetFact[];
  clips: readonly CoverPoolClipFact[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function legacyAnalyses(db: Database.Database, assetIds: readonly string[]): Map<string, CoverRecommendationAnalysis> {
  const result = new Map<string, CoverRecommendationAnalysis>();
  if (!assetIds.length) return result;
  try {
    const rows = db.prepare(`
      SELECT a.id AS assetId, an.analysisJson
      FROM live_mixcut_assets a
      LEFT JOIN live_mixcut_asset_analysis an ON an.id = a.currentAnalysisId
      WHERE a.id IN (${assetIds.map(() => '?').join(',')})
    `).all(...assetIds) as Array<{ assetId: string; analysisJson: string | null }>;
    for (const row of rows) {
      if (!row.analysisJson) continue;
      const parsed = record(JSON.parse(row.analysisJson));
      if (!parsed) continue;
      const scenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
      const description = typeof parsed.description === 'string'
        ? parsed.description
        : typeof parsed.summary === 'string'
          ? parsed.summary
          : scenes.map(scene => record(scene)?.description).filter((value): value is string => typeof value === 'string').join('；');
      result.set(row.assetId, {
        description,
        durationUs: typeof parsed.durationUs === 'number' ? parsed.durationUs : null,
        coverFrameTimesUs: Array.isArray(parsed.coverFrameTimesUs) ? parsed.coverFrameTimesUs : [],
      });
    }
  } catch {
    // 旧素材没有可读分析时仍返回空时间与原因，不阻塞手动封面编辑。
  }
  return result;
}

/**
 * 只读投影：优先使用该成片冻住的原生成请求（素材绑定/说明/分析建议帧）。
 * 没有公式请求的旧成片退回到当前冻结池素材与旧分析，取不到就明确不可用。
 * 结果不写库，也不进入 reviewContext、issueSetHash、审批或渲染契约。
 */
export function readBatchCoverRecommendations(
  db: Database.Database,
  input: ReadCoverRecommendationsInput,
): CoverRecommendationResult {
  try {
    const poolById = new Map(input.poolAssets.map(asset => [asset.assetId, asset]));
    let frozenInput: Record<string, unknown> | null = null;
    if (input.outputVersionId) {
      try {
        const row = db.prepare(`
          SELECT r.inputJson
          FROM live_mixcut_formula_output_lineage v
          JOIN live_mixcut_formula_generation_requests r ON r.id = v.requestId
          WHERE v.outputVersionId = ? AND v.planId = ? AND r.projectId = ? AND r.batchId = ?
        `).get(input.outputVersionId, input.planId, input.projectId, input.batchId) as { inputJson: string } | undefined;
        frozenInput = row ? record(JSON.parse(row.inputJson)) : null;
      } catch {
        frozenInput = null;
      }
    }

    const sources: CoverCandidateSource[] = [];
    const notes = Array.isArray(frozenInput?.materialNotes) ? frozenInput.materialNotes : [];
    const index = record(frozenInput?.materialIndex);
    const bindings = new Map((Array.isArray(index?.bindings) ? index.bindings : [])
      .map(entry => record(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null)
      .flatMap(entry => typeof entry.assetId === 'string' ? [[entry.assetId, entry] as const] : []));
    if (notes.length) {
      for (const rawNote of notes) {
        const note = record(rawNote);
        if (!note) continue;
        const noteSource = record(note.source);
        const assetId = typeof noteSource?.assetId === 'string' ? noteSource.assetId : null;
        if (!assetId) continue;
        const pool = poolById.get(assetId);
        const binding = bindings.get(assetId);
        const rawAnalysis = record(note.analysis);
        const analysis: CoverRecommendationAnalysis | null = rawAnalysis ? {
          description: typeof rawAnalysis.description === 'string' ? rawAnalysis.description : '',
          durationUs: typeof rawAnalysis.durationUs === 'number' ? rawAnalysis.durationUs : null,
          coverFrameTimesUs: Array.isArray(rawAnalysis.coverFrameTimesUs) ? rawAnalysis.coverFrameTimesUs : [],
        } : null;
        const excluded = pool?.excluded === true || note.excluded === true;
        const available = Boolean(pool) && !excluded && note.available !== false && binding?.available !== false;
        const sourceName = typeof note.sourceName === 'string'
          ? note.sourceName
          : typeof noteSource?.filename === 'string' ? noteSource.filename : pool?.displayName ?? '';
        sources.push({
          assetId,
          displayName: pool?.displayName ?? sourceName ?? assetId,
          sourceName,
          logicalCode: typeof note.logicalCode === 'string'
            ? note.logicalCode
            : typeof binding?.logicalCode === 'string' ? binding.logicalCode : null,
          wide: noteSource?.wide === true || binding?.wide === true,
          wideExperience: noteSource?.wideExperience === true || binding?.wideExperience === true,
          available,
          excluded,
          voiceOver: note.voiceOver === true,
          analysis,
        });
      }
    }

    if (!sources.length) {
      const analyses = legacyAnalyses(db, input.poolAssets.map(asset => asset.assetId));
      for (const pool of input.poolAssets) {
        let parsed: ReturnType<typeof parseMaterialFilename> | null = null;
        try {
          parsed = parseMaterialFilename(pool.displayName);
        } catch {
          parsed = null;
        }
        const durationUs = pool.durationSec != null && pool.durationSec > 0
          ? Math.round(pool.durationSec * 1_000_000)
          : null;
        const legacy = analyses.get(pool.assetId);
        sources.push({
          assetId: pool.assetId,
          displayName: pool.displayName,
          sourceName: pool.displayName,
          logicalCode: parsed?.logicalCode ?? null,
          wide: parsed?.wide === true,
          wideExperience: parsed?.wideExperience === true,
          available: !pool.excluded,
          excluded: pool.excluded,
          analysis: legacy ? { ...legacy, durationUs: legacy.durationUs ?? durationUs } : null,
        });
      }
    }

    const clips: CoverCandidateClip[] = input.clips.map(clip => ({
      assetId: clip.assetId,
      sourceInUs: clip.sourceStartUs,
      sourceOutUs: clip.sourceEndUs,
      hasSourceSpeech: false,
    }));
    return recommendCoverCandidates({ pool: sources, clips });
  } catch {
    return { candidates: [], unavailableReason: '封面推荐暂不可用，请直接手动选择素材、截帧、标题与构图' };
  }
}
