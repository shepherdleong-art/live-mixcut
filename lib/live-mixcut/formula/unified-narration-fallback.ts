/**
 * 06：整稿配音失败后的显式回退。
 *
 * 只在请求曾显式启用 single-take/1 且该片整稿配音尚未完成时，创建一个同片新的
 * voice 修订（克隆原定声音结果并记录回退）与新的逐行 narration stage，
 * 继续走既有逐行 items、逐行缓存、排片和审片；不静默拼接两种声源，
 * 也不改动外部整篇上传路径或旧版本快照。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch } from './collection-store.ts';
import { readFormulaGenerationRequest } from './generation.ts';
import {
  queueFormulaV2Plan, type FormulaUnifiedNarrationFallback, type FormulaVoiceStageInput, type FormulaVoiceStageResult,
} from './pipeline-v2.ts';
import { isFormulaRulesV2 } from './rules-version.ts';
import {
  isUnifiedNarrationVersion, UNIFIED_NARRATION_FALLBACK_VERSION, UNIFIED_NARRATION_VERSION,
} from './unified-narration-align.ts';

export interface FormulaUnifiedNarrationFallbackInput {
  /** 显式回退原因；不传时记录原失败任务的可见原因。 */
  reason?: string;
}
export interface FormulaUnifiedNarrationFallbackResult {
  status: 'queued';
  voiceStageId: string;
  narrationStageId: string;
  taskId: string;
  fallback: FormulaUnifiedNarrationFallback;
}

export function fallbackFormulaVoiceNarrationPerLine(db: Database.Database, projectId: string, batchId: string,
  planId: string, input: FormulaUnifiedNarrationFallbackInput = {}): FormulaUnifiedNarrationFallbackResult {
  assertFormulaBatch(db, projectId, batchId);
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 500)) {
    throw new BatchDomainError('invalid_input', '回退原因必须是一段不超过 500 字的说明');
  }
  return db.transaction((): FormulaUnifiedNarrationFallbackResult => {
    const batch = db.prepare('SELECT controlState FROM live_mixcut_productions WHERE id=? AND projectId=?')
      .get(batchId, projectId) as { controlState: string };
    if (batch.controlState === 'stopped') throw new BatchDomainError('conflict', '批次已停止，不能回退逐行配音');
    const selection = db.prepare(`SELECT s.id,s.requestId FROM live_mixcut_formula_stages s
      JOIN live_mixcut_formula_generation_requests r ON r.id=s.requestId
      WHERE s.planId=? AND r.projectId=? AND r.batchId=? AND s.kind='select'
      ORDER BY s.revision DESC LIMIT 1`).get(planId, projectId, batchId) as { id: string; requestId: string } | undefined;
    if (!selection) throw new BatchDomainError('not_found', '这条成片的配音记录不存在');
    const request = readFormulaGenerationRequest(db, projectId, batchId, selection.requestId);
    if (!isFormulaRulesV2(request.rulesVersion)) throw new BatchDomainError('conflict', '旧制作链不支持整稿配音回退');
    if (!isUnifiedNarrationVersion(request.input.unifiedNarrationVersion)) {
      throw new BatchDomainError('conflict', '这次制作没有启用整稿配音，无需回退逐行配音');
    }
    const output = request.outputs.find(item => item.planId === planId);
    if (!output) throw new BatchDomainError('conflict', '回退目标与这次制作请求不一致');
    const voice = db.prepare(`SELECT id,judgmentStageId,revision,inputJson FROM live_mixcut_formula_voice_stages
      WHERE selectionStageId=? ORDER BY revision DESC LIMIT 1`).get(selection.id) as
      { id: string; judgmentStageId: string; revision: number; inputJson: string } | undefined;
    if (!voice) throw new BatchDomainError('conflict', '这条成片还没有定过声音，暂时不能回退');
    const voiceInput = JSON.parse(voice.inputJson) as FormulaVoiceStageInput;
    if (voiceInput.unifiedNarrationFallback) {
      throw new BatchDomainError('conflict', '这条成片已经回退为逐行配音，无需重复回退');
    }
    const voiceResultRow = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(voice.id) as
      { resultJson: string } | undefined;
    if (!voiceResultRow) throw new BatchDomainError('conflict', '定声音结果尚未完成，请稍候再试');
    const voiceResult = JSON.parse(voiceResultRow.resultJson) as FormulaVoiceStageResult;
    const narration = db.prepare(`SELECT id FROM live_mixcut_formula_voice_narration_stages WHERE voiceStageId=?`)
      .get(voice.id) as { id: string } | undefined;
    if (!narration) throw new BatchDomainError('conflict', '整稿配音阶段尚未创建，暂时不能回退');
    const resultRow = db.prepare('SELECT 1 FROM live_mixcut_stage_results WHERE stageId=?').get(narration.id);
    if (resultRow) throw new BatchDomainError('conflict', '整稿配音已经完成，不能回退为逐行配音');
    const task = db.prepare(`SELECT t.id,t.status,a.errorMessage FROM live_mixcut_tasks t
      LEFT JOIN live_mixcut_task_attempts a ON a.taskId=t.id AND a.attemptNumber=t.attemptCount
      WHERE t.workType='formula_stage' AND t.targetId=? ORDER BY t.createdAt DESC,t.rowid DESC LIMIT 1`)
      .get(narration.id) as { id: string; status: string; errorMessage: string | null } | undefined;
    if (task && (task.status === 'queued' || task.status === 'running')) {
      throw new BatchDomainError('conflict', '整稿配音仍在处理中，请等待完成或失败后再回退');
    }
    if (!task || (task.status !== 'failed' && task.status !== 'cancelled')) {
      throw new BatchDomainError('conflict', '只有失败或取消的整稿配音才能显式回退逐行配音');
    }
    const explicit = typeof input.reason === 'string' ? input.reason.trim() : '';
    const reason = (explicit || task.errorMessage?.trim() || '整稿配音未可靠对齐，显式回退逐行配音').slice(0, 500);
    const fallback: FormulaUnifiedNarrationFallback = {
      version: UNIFIED_NARRATION_FALLBACK_VERSION, from: UNIFIED_NARRATION_VERSION,
      reason, failedStageId: narration.id,
    };
    const nextVoiceId = randomUUID();
    const nextVoiceInput: FormulaVoiceStageInput = { ...voiceInput, unifiedNarrationFallback: fallback };
    db.prepare(`INSERT INTO live_mixcut_formula_voice_stages
      (id,selectionStageId,judgmentStageId,revision,inputJson,createdAt) VALUES (?,?,?,?,?,?)`)
      .run(nextVoiceId, selection.id, voice.judgmentStageId, voice.revision + 1, JSON.stringify(nextVoiceInput), new Date().toISOString());
    const nextVoiceResult: FormulaVoiceStageResult = {
      ...voiceResult, narrationMode: 'per-line/1', unifiedNarrationFallback: fallback,
    };
    db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
      .run(nextVoiceId, JSON.stringify(nextVoiceResult), new Date().toISOString());
    queueFormulaV2Plan(db, projectId, batchId, { id: selection.id, planId }, request, output);
    const nextNarration = db.prepare('SELECT id FROM live_mixcut_formula_voice_narration_stages WHERE voiceStageId=?')
      .get(nextVoiceId) as { id: string } | undefined;
    if (!nextNarration) throw new BatchDomainError('conflict', '显式回退未能创建新的逐行配音阶段，请重试');
    const nextTask = db.prepare(`SELECT id FROM live_mixcut_tasks WHERE workType='formula_stage' AND targetId=?
      ORDER BY createdAt DESC,rowid DESC LIMIT 1`).get(nextNarration.id) as { id: string } | undefined;
    if (!nextTask) throw new BatchDomainError('conflict', '显式回退未能创建新的逐行配音任务，请重试');
    return { status: 'queued', voiceStageId: nextVoiceId, narrationStageId: nextNarration.id, taskId: nextTask.id, fallback };
  }).immediate();
}
