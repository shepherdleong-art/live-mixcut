/**
 * 新规矩的选片：直接使用这次生成逐句匹配的结果。
 *
 * 与旧选片的区别：
 * - 编号和素材都来自 `live_mixcut_formula_line_matches`；不再按 `rotationIndex` 同号换文件，
 *   也不再因为缺号或文件不可用让这条成片假装「已配齐」。
 * - 每句选中的文件仍要按素材身份和冻结来源核验一次；核验不过就是这一句的缺口。
 * - 有缺口时结果是 `needs_attention` 并带句级缺口；后续阶段据此停下等人工补镜，
 *   同批其他条照常走自己的链。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import type { FormulaGenerationOutput, FormulaGenerationRequest } from './generation.ts';
import type { FormulaCandidateSource, FormulaVerifiedCandidate } from './candidate-media.ts';
import type { FormulaSelection, FormulaSelectionLineGap, FormulaSelectionSlot } from './selection.ts';
import { formulaGenerationMaterialSnapshot } from './generation-materials.ts';
import { readFormulaLineMatch, ensureFormulaLineMatchTable } from './line-match-store.ts';
import { formulaScriptMatchLines, type FormulaLineMatchDocument } from './line-matching.ts';
import { effectiveFormulaPlatform } from './settings.ts';
import { isViralPlatformUsable } from '../viral/platforms.ts';

/** 已核验文件的查询入口；批量里每条成片共用同一个缓存，同一文件只核验一次。 */
export type FormulaCandidateVerifier = (assetId: string, contentFingerprint: string,
  sources: FormulaCandidateSource[], signal: AbortSignal) => Promise<FormulaVerifiedCandidate | null>;

export interface FormulaSelectionV2Options {
  document?: FormulaLineMatchDocument;
  verify: FormulaCandidateVerifier;
  onProgress?: (completed: number, total: number) => void;
}

/** 公式里缺的编号：没有文件，或文件都核验不过。按公式顺序去重。 */
function addMissing(missing: string[], code: string): void {
  if (code && !missing.includes(code)) missing.push(code);
}

/** 没有逐句匹配记录的旧请求：把每个槽位标成匹配未完成，等重试，绝不按编号兜底。 */
function unmatchedSelection(request: FormulaGenerationRequest, output: FormulaGenerationOutput,
  reason: string): FormulaSelection {
  const script = request.input.scripts.find(item => item.key === output.scriptKey);
  const lines = script ? formulaScriptMatchLines(script.bodyText) : [];
  const slots: FormulaSelectionSlot[] = output.slots.map(slot => ({
    ...slot, sourceLogicalCode: slot.logicalCode, candidate: null, assetId: null, media: null,
    rangeStatus: 'pending', reason: 'match_failed',
    gap: { lineIndex: slot.clipId, status: 'match_failed',
      missing: null, reason },
  }));
  return {
    algorithmVersion: 'formula-selection/7', status: 'needs_attention', executionReady: false, slots,
    missingCodes: output.slots.flatMap(slot => slot.logicalCode ? [slot.logicalCode] : []),
    lineGaps: slots.map(slot => ({
      lineIndex: slot.clipId,
      text: lines.find(line => line.lineIndex === slot.clipId)?.text ?? '',
      status: 'match_failed' as const, missing: null, reason,
    })),
  };
}

export async function selectFormulaOutputV2(db: Database.Database, projectId: string, request: FormulaGenerationRequest,
  output: FormulaGenerationOutput, signal: AbortSignal, options: FormulaSelectionV2Options): Promise<FormulaSelection> {
  signal.throwIfAborted();
  const script = request.input.scripts.find(item => item.key === output.scriptKey);
  if (!script) throw new BatchDomainError('conflict', '选片缺少这条脚本的冻结文案');
  const platform = effectiveFormulaPlatform(script, request.input.settings.settings.platform);
  ensureFormulaLineMatchTable(db);
  const document = options.document ?? readFormulaLineMatch(db, output.planId)?.document;
  if (!document) {
    // 没有逐句依据就不能假装选好：整条标成匹配未完成，等按条重试匹配。
    return unmatchedSelection(request, output, '这次生成没有逐句匹配记录，请重试匹配');
  }
  const snapshot = formulaGenerationMaterialSnapshot(request);
  const sources = (assetId: string) => request.input.mediaSources.find(item => item.assetId === assetId)?.sources ?? [];
  const verified = new Map<string, FormulaVerifiedCandidate | null>();
  const slots: FormulaSelectionSlot[] = [];
  const gaps: FormulaSelectionLineGap[] = [];
  const missingCodes: string[] = [];
  let completed = 0;

  for (const line of document.lines) {
    signal.throwIfAborted();
    const storedSlot = output.slots.find(slot => slot.clipId === line.lineIndex) ?? output.slots[line.lineIndex];
    const slot: FormulaSelectionSlot = { slotId: storedSlot?.slotId ?? `line-${line.lineIndex + 1}`, clipId: line.lineIndex,
      logicalCode: line.code ?? '', sourceLogicalCode: line.code ?? '', assetId: null, candidate: null, media: null,
      rangeStatus: 'pending', reason: 'line_gap',
      lineMatch: { lineIndex: line.lineIndex, code: line.code, score: line.score,
        takeInUs: line.takeInUs, takeOutUs: line.takeOutUs, source: line.source } };
    const recordGap = (reason: string, slotReason: 'line_gap' | 'match_failed' | 'unusable') => {
      const status = line.status === 'match_failed' ? 'match_failed' : 'no_candidate';
      const gap = { lineIndex: line.lineIndex, status, missing: line.missing, reason } as const;
      slots.push({ ...slot, reason: slotReason, gap });
      gaps.push({ ...gap, text: line.text });
      addMissing(missingCodes, line.code ?? '');
      completed += 1;
      options.onProgress?.(completed, document.lines.length);
    };
    if (line.status !== 'matched' || !line.assetId) {
      recordGap(line.reason || '没有合格候选', line.status === 'match_failed' ? 'match_failed' : 'line_gap');
      continue;
    }
    const item = snapshot?.view.items.find(candidate => candidate.assetId === line.assetId);
    const fingerprint = item?.contentFingerprint
      ?? line.candidates.find(candidate => candidate.assetId === line.assetId)?.contentFingerprint;
    if (!item || !fingerprint) {
      const reason = '匹配选中的素材不在这份冻结资料里';
      recordGap(reason, 'line_gap');
      continue;
    }
    if (platform && !item.sources.some(source => source.logicalCode === line.code
      && isViralPlatformUsable(source.platforms, platform))) {
      recordGap(`这句选中的素材平台标注不允许用在这个平台（${platform}）`, 'unusable');
      continue;
    }
    if (!verified.has(line.assetId)) {
      verified.set(line.assetId, await options.verify(line.assetId, fingerprint, sources(line.assetId), signal));
    }
    const candidate = verified.get(line.assetId) ?? null;
    if (!candidate) {
      const reason = `这句选中的原片现在不可用：${line.candidates.find(item => item.assetId === line.assetId)?.sourceName ?? line.assetId}`;
      recordGap(reason, 'unusable');
      continue;
    }
    slots.push({ ...slot, candidate, assetId: candidate.assetId, media: candidate.media,
      rangeStatus: 'pending', reason: 'line_match' });
    completed += 1;
    options.onProgress?.(completed, document.lines.length);
  }
  const selection: FormulaSelection = {
    algorithmVersion: 'formula-selection/7', status: gaps.length ? 'needs_attention' : 'selected',
    executionReady: false, slots, missingCodes,
    ...(gaps.length ? { lineGaps: gaps } : {}),
  };
  return selection;
}
