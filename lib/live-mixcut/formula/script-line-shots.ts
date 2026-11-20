/**
 * 给新增或换了卖点的句子配镜（工单 08）。
 *
 * 复用现有 AI 相关度排序与正式配镜规则：只给这次要配的行调用排序，
 * 其他行沿用已保存镜头；素材来自本批实拍素材，遵守平台标注、原声引用、
 * 开场和镜头复用限制。没有合适候选或排序失败时，稿子仍可保存，
 * 只是这些行继续标成待配镜。
 *
 * 结果按脚本修订写回逐行映射；晚到的旧修订结果会被丢弃，不会覆盖新稿。
 */
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { BatchDomainError } from '../errors.ts';
import { readFormulaScriptLineMap, type FormulaScriptLineMap } from './script-rewrite.ts';
import { saveMappedScript } from './script-rewrite.ts';
import type { FormulaScriptLine } from './script-line-align.ts';
import { readViralMaterialCatalog, type ViralMaterialItem } from '../viral/material-catalog.ts';
import { rankViralScript, rankableMaterials } from '../viral/schedule.ts';
import { platformVoiceLines } from '../viral/common.ts';
import { isViralPlatform, type ViralPlatform } from '../viral/platforms.ts';
import { readFormulaInputs, reviseFormulaScriptImport } from './import-store.ts';

export interface FormulaLineShotResult {
  map: FormulaScriptLineMap;
  /** 这次实际配上的行与编号。 */
  assigned: Array<{ lineId: string; text: string; code: string }>;
  /** 没有合适候选、需要补资料或改稿的行。 */
  unresolved: Array<{ lineId: string; text: string; reason: string }>;
  calls: number;
}

function pendingLines(map: FormulaScriptLineMap): FormulaScriptLine[] {
  // 只认保存时明确标出的待配镜行；旧批次按整条公式还原的换行不当作缺画面。
  return map.lines.filter(line => line.pendingShot);
}

function paragraphOf(text: string): string {
  if (/[？?]$/.test(text.trim())) return 'hook';
  if (/点|链接|关注|下单/.test(text)) return 'cta';
  return 'selling_point';
}

/**
 * 为待配镜行排序并取第一个合规候选。
 *
 * `signal` 被中止时不再写库；调用方在保存新稿后可用它丢弃旧请求。
 */
export async function assignFormulaLineShots(db: Database.Database, projectId: string, batchId: string, input: {
  scriptsSessionId: string;
  scriptKey: string;
  platform: string;
  model: TextJsonModel;
  signal?: AbortSignal;
  /** 只配这些行；不传时配所有待配镜行。 */
  lineIds?: readonly string[];
}): Promise<FormulaLineShotResult> {
  input.signal?.throwIfAborted();
  if (!isViralPlatform(input.platform)) throw new BatchDomainError('invalid_input', '这条脚本的平台无效，不能配镜');
  const platform = input.platform as ViralPlatform;
  const map = readFormulaScriptLineMap(db, projectId, batchId, input.scriptsSessionId, input.scriptKey);
  if (!map) throw new BatchDomainError('conflict', '这条稿已更新，请重新读取后再配镜');
  // 旧修订的迟到结果不能落到新稿上：只接受当前已确认或当前草稿修订。
  const inputs = readFormulaInputs(db, projectId, batchId);
  const currentDraft = inputs.drafts.find(item => item.kind === 'scripts' && item.baseRevision === inputs.revision);
  if (input.scriptsSessionId !== inputs.scripts?.sessionId && input.scriptsSessionId !== currentDraft?.id) {
    throw new BatchDomainError('conflict', '这条稿已更新，请重新读取后再配镜');
  }
  const wanted = input.lineIds ? new Set(input.lineIds) : null;
  const targets = pendingLines(map).filter(line => !wanted || wanted.has(line.id));
  if (!targets.length) return { map, assigned: [], unresolved: [], calls: 0 };
  const catalog = readViralMaterialCatalog(db, projectId, batchId, { platform });
  const materials = rankableMaterials(catalog.items, platform);
  if (!materials.length) {
    return { map, assigned: [], calls: 0,
      unresolved: targets.map(line => ({ lineId: line.id, text: line.text, reason: '本批没有这个平台可用的非口播素材' })) };
  }
  // A confirmed sheet is immutable. Apply rankings to its editable revision and check that
  // revision again inside the transaction after the model returns.
  if (currentDraft && currentDraft.id !== input.scriptsSessionId) {
    throw new BatchDomainError('conflict', '这条稿已更新，请重新读取后再配镜');
  }
  const session = currentDraft ?? await reviseFormulaScriptImport(db, projectId, batchId, input.scriptsSessionId,
    { expectedRevision: inputs.revision });
  const draft = {
    id: input.scriptKey,
    platform,
    copies: 1,
    lines: targets.map((line, index) => ({
      index,
      text: line.text,
      paragraph: paragraphOf(line.text),
      sellingPointIds: [] as string[],
      isVoiceOver: false,
      voIndex: null,
    })),
  };
  let ranked;
  try {
    ranked = await rankViralScript(db, projectId, {
      draft, materials, voLines: platformVoiceLines(catalog.items, platform), model: input.model, signal: input.signal,
    });
  } catch (error) {
    // 排序失败不丢稿：保留待配镜，让剪辑师补资料或重试。
    return { map, calls: 1, assigned: [], unresolved: targets.map(line => ({
      lineId: line.id, text: line.text,
      reason: error instanceof Error ? error.message : '配镜排序失败，可稍后重试',
    })) };
  }
  input.signal?.throwIfAborted();
  const used = new Set(map.lines.flatMap(line => line.codes));
  const assigned: FormulaLineShotResult['assigned'] = [];
  const unresolved: FormulaLineShotResult['unresolved'] = [];

  for (const target of targets) {
    // 排序结果按 draft 里的行号回读；draft 行号就是 targets 的顺序。
    const lineIndex = targets.indexOf(target);
    const ranking = ranked.ranking.lines.find(line => line.lineIndex === lineIndex);
    const byCode = new Map(materials.map(material => [material.logicalCode, material]));
    // 合规候选：本批真实素材、按分数排序、不重复已用编号、优先未用过的镜头。
    const candidates = (ranking?.candidates ?? [])
      .filter(candidate => byCode.has(candidate.code) && !used.has(candidate.code))
      .sort((left, right) => right.score - left.score);
    const chosen = candidates[0];
    if (!chosen) {
      unresolved.push({ lineId: target.id, text: target.text,
        reason: materials.length ? '没有合适候选；其余可用镜头已在其他句子用过，可补素材或改稿' : '本批没有可用素材' });
      continue;
    }
    const material = byCode.get(chosen.code) as ViralMaterialItem;
    used.add(material.logicalCode);
    assigned.push({ lineId: target.id, text: target.text, code: material.logicalCode });
  }
  const codesByLine = new Map(assigned.map(item => [item.lineId, item.code]));
  const nextMap = { ...map, scriptsSessionId: session.id, updatedAt: new Date().toISOString(),
    lines: map.lines.map(line => codesByLine.has(line.id)
      ? { ...line, codes: [codesByLine.get(line.id)!], pendingShot: false } : line) };
  if (assigned.length) await saveMappedScript(db, projectId, batchId, session, nextMap);
  return { map: assigned.length ? nextMap : map, assigned, unresolved, calls: ranked.cached ? 0 : 1 };
}

/** 当前修订里还有多少待配镜行；生成设置和审稿页据此拦住这条稿。 */
export function formulaPendingShotLines(db: Database.Database, projectId: string, batchId: string,
  scriptKey: string): Array<{ lineId: string; text: string }> {
  const inputs = readFormulaInputs(db, projectId, batchId);
  // 草稿修订还没确认时，待配镜状态挂在草稿上；生成设置要看到的是当前正在编辑的这份。
  const draft = inputs.drafts.find(item => item.kind === 'scripts' && item.baseRevision === inputs.revision);
  const sessionId = draft?.id ?? inputs.scripts?.sessionId;
  if (!sessionId) return [];
  const map = readFormulaScriptLineMap(db, projectId, batchId, sessionId, scriptKey);
  return map ? pendingLines(map).map(line => ({ lineId: line.id, text: line.text })) : [];
}
