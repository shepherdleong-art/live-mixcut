import type Database from 'better-sqlite3';
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';
import type { BatchOutputClipView, BatchOutputPoolAssetView } from '../output-arrangement.ts';
import { effectiveFormulaPlatform } from './settings.ts';
import { matchingScripts, readFormulaGenerationRequest } from './generation.ts';
import { formulaGenerationMaterialSnapshot } from './generation-materials.ts';
import { readFormulaLineMatch } from './line-match-store.ts';
import { buildFormulaLineMatchMaterials, evaluateFormulaLines, formulaLineManualChoices,
  resolveFormulaLineMatches } from './line-matching.ts';
import type { FormulaShotGap } from './shot-gaps.ts';

export interface ShotGapSuggestion { assetId: string; inUs: number }

/** 旧草稿也可复用已经付费生成的逐句判断。只建议能独立覆盖缺口的本句镜头，不重排已有画面。 */
export function suggestShotGapFills(db: Database.Database, projectId: string, batchId: string, planId: string,
  gaps: FormulaShotGap[], pool: BatchOutputPoolAssetView[], clips: BatchOutputClipView[]): Record<string, ShotGapSuggestion> {
  const suggestions: Record<string, ShotGapSuggestion> = {};
  if (!gaps.length) return suggestions;
  const match = readFormulaLineMatch(db, planId);
  if (!match?.document.judgment?.length || match.projectId !== projectId || match.batchId !== batchId) return suggestions;
  const request = readFormulaGenerationRequest(db, projectId, batchId, match.requestId);
  const snapshot = formulaGenerationMaterialSnapshot(request);
  const script = matchingScripts(db, projectId, batchId, request.input).find(s => s.key === match.scriptKey);
  if (!snapshot || !script) return suggestions;
  const platform = effectiveFormulaPlatform(script, request.input.settings.settings.platform);
  const materials = buildFormulaLineMatchMaterials(snapshot, platform, { includePlatformMismatch: true });
  const { judgment, lines, copyIndex, scriptNumber } = match.document;
  const manual = formulaLineManualChoices(script.key, lines.length, request.input.selectionRules, materials, script.codes);
  const evaluated = evaluateFormulaLines(judgment, judgment, materials, {
    platform, fixed: manual.fixed, lineCodes: manual.lineCodes,
    voiceMode: request.input.settings.settings.production.audio.mode === 'narration' ? 'narration' : 'mixed',
  });
  const used = new Set(clips.map(clip => clip.assetId));
  const assets = new Map(pool.filter(item => !item.excluded).map(item => [item.assetId, item]));
  const frame = 1e6 / FINAL_EDIT_FPS;
  for (const gap of gaps) {
    const line = evaluated.find(item => item.line.lineIndex === gap.lineIndex && item.line.text === gap.text);
    if (!line || gap.status === 'match_failed') continue;
    const frames = Math.round((gap.timelineEndUs - gap.timelineStartUs) / frame);
    const candidates = line.candidates.flatMap(candidate => {
      const asset = assets.get(candidate.assetId);
      if (!asset || used.has(candidate.assetId) || asset.contentFingerprint !== candidate.contentFingerprint
        || !candidate.eligible || candidate.takeInUs === null || candidate.takeOutUs === null
        || asset.usableInUs === null || asset.usableOutUs === null
        || materials.some(m => m.assetId === candidate.assetId && m.voiceOver)) return [];
      const start = Math.ceil(Math.max(asset.usableInUs, candidate.takeInUs) / frame);
      const end = Math.floor(Math.min(asset.usableOutUs, candidate.takeOutUs) / frame);
      return end - start >= frames ? [{ ...candidate, takeInUs: start * frame }] : [];
    });
    const [choice] = resolveFormulaLineMatches({ lines: [{ ...line, candidates }], copyIndex, scriptNumber,
      platform, usage: new Map(), manual });
    if (choice?.assetId && choice.takeInUs !== null) {
      suggestions[gap.gapId] = { assetId: choice.assetId, inUs: choice.takeInUs };
      used.add(choice.assetId);
    }
  }
  return suggestions;
}
