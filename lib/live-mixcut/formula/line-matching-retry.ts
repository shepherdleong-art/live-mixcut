/**
 * 按条重试逐句匹配（工单 05）。
 *
 * 只重跑这一条的配镜：保留句位（slotId/clipId 不变）、人工决定和其他条的结果。
 * 写入带 revision 比较——点两次或迟到的结果都不会覆盖更新的匹配；同一个 requestKey
 * 重复提交直接回读当前结果。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchApiUnavailableError, BatchDomainError } from '../errors.ts';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { createBatchTask } from '../tasks.ts';
import { assertFormulaBatch } from './collection-store.ts';
import { formulaFrozenScriptRequiresLineMatching, matchingScripts, readFormulaGenerationRequest, type FormulaGenerationOutput } from './generation.ts';
import { formulaExecutionAvailable } from './execution-gate.ts';
import { isFormulaRulesV2 } from './rules-version.ts';
import { insertFormulaLineMatch, readFormulaLineMatch, formulaLineMatchUsage, replaceFormulaLineMatch } from './line-match-store.ts';
import { planFormulaGenerationLineMatching, resolveFormulaLineMatchingModel,
  type FormulaLineMatchDocument } from './line-matching.ts';
import { formulaGenerationMaterialSnapshot } from './generation-materials.ts';

export interface FormulaLineMatchingRetryInput {
  requestKey: string;
  /** 上一次读到的匹配版本；不传时按当前版本比较。 */
  expectedRevision?: number;
  model?: TextJsonModel | null;
  signal?: AbortSignal;
}

export interface FormulaLineMatchingRetryResult {
  planId: string;
  requestId: string;
  scriptKey: string;
  scriptNumber: string;
  copyIndex: number;
  revision: number;
  status: 'complete' | 'incomplete';
  reused: boolean;
  /** 这次重试是否真的排了新的选片任务；重复提交时为 false。 */
  queued: boolean;
  slots: FormulaGenerationOutput['slots'];
  lines: FormulaLineMatchDocument['lines'];
}

function readback(db: Database.Database, planId: string, queued: boolean): FormulaLineMatchingRetryResult {
  const stored = readFormulaLineMatch(db, planId);
  if (!stored) throw new BatchDomainError('conflict', '这条成片还没有逐句匹配记录，请重新发起生成');
  const output = db.prepare('SELECT o.scriptNumber,o.copyIndex,o.slotsJson FROM live_mixcut_formula_generation_outputs o WHERE o.planId=?')
    .get(planId) as { scriptNumber: string; copyIndex: number; slotsJson: string } | undefined;
  if (!output) throw new BatchDomainError('not_found', '这条公式输出不存在');
  // 冻结的输出身份不能改写：句位（slotId/clipId）沿用原槽位，编号以这次匹配结果为准。
  const storedSlots = JSON.parse(output.slotsJson) as FormulaGenerationOutput['slots'];
  const slots = stored.document.lines.map((line, index) => ({
    slotId: storedSlots.find(slot => slot.clipId === line.lineIndex)?.slotId ?? storedSlots[index]?.slotId ?? `line-${index + 1}`,
    clipId: line.lineIndex,
    logicalCode: line.code ?? '',
  }));
  return {
    planId, requestId: stored.requestId, scriptKey: stored.scriptKey, scriptNumber: output.scriptNumber,
    copyIndex: output.copyIndex, revision: stored.revision, status: stored.document.status,
    reused: stored.document.reused, queued, slots, lines: stored.document.lines,
  };
}

export async function retryFormulaLineMatching(db: Database.Database, projectId: string, batchId: string,
  planId: string, input: FormulaLineMatchingRetryInput): Promise<FormulaLineMatchingRetryResult> {
  if (typeof input.requestKey !== 'string' || !input.requestKey.trim() || input.requestKey.length > 200
    || /[\u0000-\u001f\u007f]/.test(input.requestKey)) {
    throw new BatchDomainError('invalid_input', '缺少有效的重试请求标识');
  }
  if (input.expectedRevision !== undefined
    && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)) {
    throw new BatchDomainError('invalid_input', '重试请求的匹配版本无效');
  }
  if (!formulaExecutionAvailable(db)) throw new BatchApiUnavailableError('formula_unavailable', '公式制作尚未启用或数据结构未就绪');
  assertFormulaBatch(db, projectId, batchId);
  const identity = db.prepare(`SELECT o.requestId FROM live_mixcut_formula_generation_outputs o
    JOIN live_mixcut_formula_generation_requests r ON r.id=o.requestId
    WHERE o.planId=? AND r.projectId=? AND r.batchId=?`).get(planId, projectId, batchId) as { requestId: string } | undefined;
  if (!identity) throw new BatchDomainError('not_found', '这条公式制作记录不存在');
  const request = readFormulaGenerationRequest(db, projectId, batchId, identity.requestId);
  if (!isFormulaRulesV2(request.rulesVersion)) {
    throw new BatchDomainError('invalid_input', '旧规矩没有逐句匹配，不能按句重试');
  }
  const output = request.outputs.find(item => item.planId === planId);
  if (!output) throw new BatchDomainError('conflict', '这条成片的公式输出已变化，请刷新');
  const stored = readFormulaLineMatch(db, planId);
  const baseRevision = stored?.revision ?? 0;
  if (!stored && request.input.backgroundMatching) throw new BatchDomainError('conflict', '这条成片的首次配镜尚未完成');
  if (stored?.retryKey === input.requestKey) return readback(db, planId, false);
  if (input.expectedRevision !== undefined && input.expectedRevision !== baseRevision) {
    throw new BatchDomainError('conflict', '这次匹配已经有更新的结果，请刷新后再重试');
  }
  const snapshot = formulaGenerationMaterialSnapshot(request);
  if (!snapshot) throw new BatchDomainError('conflict', '这次生成缺少冻结的素材事实，不能重试匹配');
  const script = request.input.scripts.find(item => item.key === output.scriptKey);
  if (!script) throw new BatchDomainError('conflict', '这条成片缺少冻结的脚本');
  if (!formulaFrozenScriptRequiresLineMatching(db, projectId, batchId, request.input, script)) {
    throw new BatchDomainError('invalid_input', '这条旧公式稿保留指定编号顺序，不支持按句重试配镜');
  }
  const model = input.model !== undefined ? input.model
    : await resolveFormulaLineMatchingModel({ sessions: request.input.sessions ?? [],
      materialNotes: request.input.materialNotes, refId: request.id });
  input.signal?.throwIfAborted();
  const documents = await planFormulaGenerationLineMatching(db, projectId, {
    scripts: matchingScripts(db, projectId, batchId, request.input, [script]),
    settings: request.input.settings, selectionRules: request.input.selectionRules,
    materialSnapshot: snapshot,
    ...(request.input.editorialRulesVersion ? { editorialRulesVersion: request.input.editorialRulesVersion } : {}),
  }, {
    model, signal: input.signal, usage: formulaLineMatchUsage(db, request.id, planId),
    only: { scriptKey: output.scriptKey, copyIndexes: [output.copyIndex] },
  });
  const document = documents[0];
  if (!document) throw new BatchDomainError('conflict', '这条成片的匹配依据不完整，请重新发起生成');
  input.signal?.throwIfAborted();
  const now = new Date().toISOString();
  const nextDocument: FormulaLineMatchDocument = { ...document, revision: baseRevision + 1, createdAt: now };
  const queued = db.transaction(() => {
    const current = readFormulaLineMatch(db, planId);
    // 模型调用期间别处已经写入新结果：这次迟到的匹配不能覆盖它。
    if (current?.retryKey === input.requestKey) return false;
    if ((current?.revision ?? 0) !== baseRevision) {
      throw new BatchDomainError('conflict', '这次匹配已经有更新的结果，请刷新后再重试');
    }
    const match = {
      planId, expectedRevision: baseRevision, document: nextDocument,
      modelIdentityJson: nextDocument.modelIdentity ? JSON.stringify(nextDocument.modelIdentity) : null,
      retryKey: input.requestKey,
    };
    if (!current) {
      insertFormulaLineMatch(db, { ...match, projectId, batchId, requestId: request.id,
        scriptKey: output.scriptKey, inputFingerprint: nextDocument.inputFingerprint });
    } else if (!replaceFormulaLineMatch(db, match)) {
      throw new BatchDomainError('conflict', '这次匹配已经有更新的结果，请刷新后再重试');
    }
    const latest = db.prepare(`SELECT id,revision FROM live_mixcut_formula_stages
      WHERE planId=? AND kind='select' ORDER BY revision DESC LIMIT 1`).get(planId) as
      { id: string; revision: number } | undefined;
    const stageId = randomUUID();
    db.prepare("INSERT INTO live_mixcut_formula_stages (id,requestId,planId,kind,revision,createdAt) VALUES (?,?,?,'select',?,?)")
      .run(stageId, request.id, planId, (latest?.revision ?? 0) + 1, now);
    // 旧选片链上的任务停掉（运行中的让它自己收尾），新修订从头核验文件。
    db.prepare(`UPDATE live_mixcut_tasks SET expectedState='stopped',
      status=CASE WHEN status='running' THEN 'running' ELSE 'cancelled' END, updatedAt=?
      WHERE batchId=? AND workType='formula_stage' AND status IN ('queued','running','failed')
        AND targetId IN (SELECT id FROM live_mixcut_formula_execution_stages WHERE planId=? AND id<>?)`)
      .run(now, batchId, planId, stageId);
    createBatchTask(db, projectId, { batchId, workType: 'formula_stage', targetKind: 'formula_stage',
      targetId: stageId, requestKey: `formula:select:${stageId}` });
    return true;
  }).immediate();
  return readback(db, planId, queued);
}
