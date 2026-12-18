import type Database from 'better-sqlite3';
import type { BatchOutputCardView } from '../batch-workspace.ts';
import { getBatchPlanningMode } from '../planning-mode.ts';
import { formulaExecutionAvailable } from './execution-gate.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import { isFormulaRulesV2 } from './rules-version.ts';
import { isUnifiedNarrationVersion } from './unified-narration-align.ts';

/**
 * 制作中被问到的四类数量，口径与规格「正在后台制作」一行一致：
 * 配镜=还在逐句找画面，制作=配镜已定正在排时间/配音/过检查，待补=缺口或需处理，
 * 就绪=制作检查和封面都已成立、可以审片。四类之和恒等于总条数。
 */
export interface FormulaGenerationCounts {
  matching: number; producing: number; needsReview: number; ready: number;
}
export interface FormulaGenerationProgress {
  requestId: string; batchVersionId: string; total: number; ready: number; needsAttention: number;
  pending: number; finished: boolean; inputRevisionOpen: boolean;
  /** 四类数量的分组口径；ready/needsAttention/pending 继续保留，供旧调用方判断批次状态。 */
  counts: FormulaGenerationCounts;
  items: Array<{ planId: string; scriptNumber: string; copyIndex: number; phase: string;
    status: 'pending' | 'running' | 'needs_attention' | 'ready'; detail: string; retryTaskId: string | null;
    /** 现有任务尝试计数与最近一次进度说明（来自 live_mixcut_tasks/task_attempts，不编造）。 */
    attemptCount?: number; attemptDescription?: string;
    /** 这句匹配没拿到结果：可按条重试逐句匹配，而不是整批重来。 */
    retryMatching?: boolean;
    /** 只有当前修订的内部整稿合成失败或取消时才允许逐行回退。 */
    canFallbackNarration?: boolean;
    /** 句级缺口，「去补镜」据此定位到目标脚本和缺口句；没有成片版本的空档也能打开对应草稿。 */
    shotGaps?: Array<{ lineIndex: number; gapId: string; text: string; status: string }> }>;
}
type StageKind = 'select' | 'source_speech' | 'judgment' | 'voice' | 'voice_narration' | 'audio_mapping' | 'narration' | 'timeline' | 'schedule' | 'execution';
const labels: Record<StageKind, string> = { select: '选片', source_speech: '识别原声', judgment: 'AI 判断', voice: '定声音',
  voice_narration: '生成配音', audio_mapping: '安排声音', narration: '生成配音', timeline: '安排画面与字幕', schedule: '排时间',
  execution: '检查画面、声音与包装' };
const order: StageKind[] = ['select', 'source_speech', 'judgment', 'voice', 'voice_narration',
  'audio_mapping', 'narration', 'timeline', 'schedule', 'execution'];

/**
 * 逐条状态归并成四类数量。判据只用阶段名和逐条状态：选片还没走完算「配镜」，
 * 其余没失败的阶段算「制作」，有缺口或需处理算「待补」，已可审片算「就绪」。
 * 界面只消费这四数，不自己再按文案猜分类。
 */
export function summarizeFormulaGeneration(
  items: FormulaGenerationProgress['items'],
): FormulaGenerationCounts {
  const counts: FormulaGenerationCounts = { matching: 0, producing: 0, needsReview: 0, ready: 0 };
  for (const item of items) {
    if (item.status === 'ready') counts.ready += 1;
    else if (item.status === 'needs_attention') counts.needsReview += 1;
    else if (item.phase === labels.select) counts.matching += 1;
    else counts.producing += 1;
  }
  return counts;
}
interface StageResult {
  status?: string; message?: string; issues?: Array<{ message?: string }>; conflicts?: Array<{ message?: string }>;
  narrations?: unknown[];
  slots?: Array<{ logicalCode: string; candidate: unknown; reason: string; replacementCheck?: { message?: string } }>;
  /** 新规矩：逐句配镜留下的缺口与匹配未完成。 */
  lineGaps?: Array<{ lineIndex?: number; text?: string; status?: string; missing?: string | null; reason?: string }>;
}
/**
 * 进度明细里的缺镜句：阶段结果里的 lineGaps 换成「去补镜」能用的定位项。
 * 没有缺口时返回 null，调用方直接展开为空。
 */
function shotGapItemsOf(lineGaps: StageResult['lineGaps']): { shotGaps: NonNullable<FormulaGenerationProgress['items'][number]['shotGaps']> } | null {
  const items = (lineGaps ?? []).flatMap(gap => typeof gap.lineIndex === 'number'
    ? [{ lineIndex: gap.lineIndex, gapId: `gap:${gap.lineIndex}`, text: gap.text ?? '',
      status: gap.status ?? 'no_candidate' }] : []);
  return items.length ? { shotGaps: items } : null;
}

function lineGapMessage(result: StageResult): string {
  const gaps = (result.lineGaps ?? []).filter(gap => typeof gap.lineIndex === 'number');
  if (!gaps.length) return '';
  const failed = gaps.filter(gap => gap.status === 'match_failed');
  if (failed.length) {
    return `匹配未完成（可重试）：第 ${failed.map(gap => (gap.lineIndex as number) + 1).join('、')} 句等 ${failed.length} 句还没有拿到结果`;
  }
  const details = gaps.slice(0, 3).map(gap => `第 ${(gap.lineIndex as number) + 1} 句${gap.missing ? `：${gap.missing}` : ''}`);
  return `有 ${gaps.length} 句缺镜，${details.join('；')}${gaps.length > 3 ? ' 等' : ''}`;
}
function resultMessage(result: StageResult | null): string {
  if (!result) return '';
  const gaps = lineGapMessage(result);
  if (gaps) return gaps;
  if (result.message) return result.message;
  const issues = [...(result.issues ?? []), ...(result.conflicts ?? [])].map(issue => issue.message).filter(Boolean);
  if (issues.length) return issues.join('；');
  return (result.slots ?? []).filter(slot => !slot.candidate).map(slot => `${slot.logicalCode}：${slot.replacementCheck?.message
    || (slot.reason === 'undefined' ? '编号未定义，请补充资料或修正公式' : slot.reason === 'missing_file' ? '缺少原片' : '没有可用原片或区间')}`).join('；');
}

/** 当前请求、当前选片链和当前编辑检查的只读摘要；不读取整份素材/表格快照。 */
export function readFormulaGenerationProgress(db: Database.Database, projectId: string, batchId: string,
  cards: readonly BatchOutputCardView[]): FormulaGenerationProgress | null {
  if (getBatchPlanningMode(db, projectId, batchId) !== 'formula' || !formulaExecutionAvailable(db)) return null;
  const request = db.prepare(`SELECT r.id,r.batchVersionId,r.rulesVersion,json_type(r.inputJson,'$.ttsService')='object' AS hasTtsService
    FROM live_mixcut_formula_generation_requests r
    JOIN live_mixcut_productions b ON b.id=r.batchId AND b.currentVersionId=r.batchVersionId
    WHERE r.projectId=? AND r.batchId=?`).get(projectId, batchId) as
    { id: string; batchVersionId: string; rulesVersion: string; hasTtsService: number | null } | undefined;
  if (!request) return null;
  // 旧批次的原声阶段仍叫「核对原声」，界面上的「人工核对原声」入口按这个名字出现。
  const stageLabel = (kind: StageKind) => kind === 'source_speech' && request.rulesVersion !== 'formula-generation/2'
    ? '核对原声' : labels[kind];
  const outputs = db.prepare(`SELECT o.planId,o.scriptNumber,o.copyIndex FROM live_mixcut_formula_generation_outputs o
    JOIN live_mixcut_output_plans p ON p.id=o.planId WHERE o.requestId=? ORDER BY p.seq`).all(request.id) as
    Array<{ planId: string; scriptNumber: string; copyIndex: number }>;
  const stages = db.prepare(`SELECT s.id,s.planId,s.kind,t.id AS taskId,t.status,t.attemptCount AS taskAttemptCount,
      a.errorMessage,a.progressJson AS attemptProgressJson,
      r.resultJson, json_extract(n.inputJson,'$.unifiedNarrationVersion') AS narrationVersion
    FROM live_mixcut_formula_execution_stages s
    JOIN live_mixcut_formula_stages latest ON latest.id=s.selectionStageId
      AND latest.revision=(SELECT MAX(revision) FROM live_mixcut_formula_stages WHERE planId=s.planId AND kind='select')
    LEFT JOIN live_mixcut_tasks t ON t.id=(SELECT id FROM live_mixcut_tasks WHERE targetId=s.id AND workType='formula_stage' ORDER BY rowid DESC LIMIT 1)
    LEFT JOIN live_mixcut_task_attempts a ON a.taskId=t.id AND a.attemptNumber=t.attemptCount
    LEFT JOIN live_mixcut_stage_results r ON r.stageId=s.id
    LEFT JOIN live_mixcut_formula_voice_narration_stages n ON s.kind='voice_narration' AND n.id=s.id
    WHERE s.requestId=? AND (s.kind NOT IN ('voice','voice_narration') OR s.revision=(
      SELECT MAX(v.revision) FROM live_mixcut_formula_voice_stages v WHERE v.selectionStageId=s.selectionStageId
    ))`).all(request.id) as Array<{ id: string; planId: string; kind: StageKind; taskId: string | null;
      status: string | null; taskAttemptCount: number | null; attemptProgressJson: string | null;
      errorMessage: string | null; resultJson: string | null; narrationVersion: string | null }>;
  const byPlan = new Map<string, typeof stages>();
  for (const stage of stages) byPlan.set(stage.planId, [...(byPlan.get(stage.planId) ?? []), stage]);
  const attemptsByPlan = new Map<string, { attemptCount: number; attemptDescription?: string }>();
  for (const stage of stages) {
    const count = Number(stage.taskAttemptCount ?? 0);
    const existing = attemptsByPlan.get(stage.planId);
    if (existing && existing.attemptCount >= count) continue;
    let description: string | undefined;
    if (stage.attemptProgressJson) {
      try {
        const progress = JSON.parse(stage.attemptProgressJson) as { description?: unknown; phase?: unknown };
        if (typeof progress.description === 'string' && progress.description.trim()) description = progress.description.trim();
      } catch { /* 旧进度说明损坏不阻断状态读取 */ }
    }
    attemptsByPlan.set(stage.planId, {
      attemptCount: Math.max(existing?.attemptCount ?? 0, count),
      ...(description ? { attemptDescription: description } : existing?.attemptDescription ? { attemptDescription: existing.attemptDescription } : {}),
    });
  }
  const cardMap = new Map(cards.map(card => [card.planId, card]));
  const items: FormulaGenerationProgress['items'] = outputs.map(output => {
    const card = cardMap.get(output.planId);
    const base = { ...output, retryTaskId: null };
    // 用「做到可审」而不是「可以批量确认」判断就绪：停止批次只让未完成的工作停手，
    // 不会把已经做好的成片退回制作中，停止后仍要能从进度面板进去审这些成片。
    if (card?.reviewReady) return { ...base, phase: '待审片', status: 'ready', detail: '制作检查和封面已完成，可预览并确认；正式视频在导出时渲染。' };
    // 句级缺口已经落成工作台草稿：能打开预览，但还不能审片；计入「待补」而不是「就绪」。
    if (card?.shotGaps?.length) {
      const gaps = card.shotGaps;
      const failed = gaps.filter(gap => gap.status === 'match_failed');
      const details = gaps.slice(0, 3).map(gap => `第 ${gap.lineIndex + 1} 句${gap.missing ? `：${gap.missing}` : ''}`);
      return { ...base, phase: '待补镜', status: 'needs_attention',
        detail: failed.length
          ? `匹配未完成（可重试）：第 ${failed.map(gap => gap.lineIndex + 1).join('、')} 句等 ${failed.length} 句还没有拿到结果`
          : `有 ${gaps.length} 句缺镜，${details.join('；')}${gaps.length > 3 ? ' 等' : ''}`,
        retryTaskId: null, retryMatching: failed.length > 0,
        shotGaps: gaps.map(gap => ({ lineIndex: gap.lineIndex, gapId: gap.gapId, text: gap.text, status: gap.status })) };
    }
    const chain = (byPlan.get(output.planId) ?? []).filter(stage => stage.kind !== 'execution' || stage.taskId === card?.executionTask?.id)
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const stage of chain) {
      const result = stage.resultJson ? JSON.parse(stage.resultJson) as StageResult : null;
      // 显式回退直接复用已完成的定声音结果，新修订没有单独的定声音任务。
      if (stage.kind === 'voice' && !stage.taskId && result?.status === 'ready') continue;
      const canFallbackNarration = stage.kind === 'voice_narration' && !result
        && isUnifiedNarrationVersion(stage.narrationVersion) && (stage.status === 'failed' || stage.status === 'cancelled');
      // V2 缺画面仍会继续配音、排时间。只在时间轴落地后用上面的 card.shotGaps
      // 提示剪辑师，不能让选片的历史缺口盖过下游进度、真实失败或补齐后的复检。
      if (stage.status === 'succeeded' && result?.lineGaps?.length) {
        if (stage.kind === 'select' && isFormulaRulesV2(request.rulesVersion) && result.status === 'needs_attention'
          && !result.lineGaps.some(gap => gap.status === 'match_failed')) continue;
        if ((stage.kind === 'select' || stage.kind === 'schedule') && card?.versionId
          && (card.executionTask || card.productionReady)) continue;
      }
      if (canFallbackNarration || stage.status === 'failed' || result?.status === 'needs_attention' || result?.status === 'blocked') {
        // 旧版排时间失败时只保存了笼统报错。重试会重新读取已选镜头与配音，不用修改制作输入。
        const legacySubtitleError = stage.kind === 'schedule' && stage.errorMessage === '公式声音字幕区间无效';
        return { ...base, phase: stageLabel(stage.kind), status: 'needs_attention',
          detail: legacySubtitleError ? '字幕时间与实际取用的声音不一致。点击「重新排时间」只处理这一条，保留已选镜头和配音。'
            : stage.errorMessage || resultMessage(result) || `${stageLabel(stage.kind)}需要处理，请查看这条成片的资料和提示。`,
          retryTaskId: stage.status === 'failed' ? stage.taskId : null,
          ...(canFallbackNarration ? { canFallbackNarration: true } : {}),
          retryMatching: Boolean(result?.lineGaps?.some(gap => gap.status === 'match_failed')),
          ...(shotGapItemsOf(result?.lineGaps) ?? {}) };
      }
      if (stage.status !== 'succeeded') return { ...base, phase: stageLabel(stage.kind),
        status: stage.status === 'running' ? 'running' : 'pending', detail: stage.status === 'cancelled' ? '任务已中止，请检查批次控制状态。' : '后台会继续处理，刷新或关闭页面不会重新选片。' };
      // 排时间发现句子缺画面：任务本身做完了，这一条要等补镜，不能算失败也不能算就绪。
      if (stage.kind === 'schedule' && (result?.lineGaps ?? []).length) {
        return { ...base, phase: stageLabel(stage.kind), status: 'needs_attention',
          detail: (result && lineGapMessage(result)) || '排时间发现这一条还有句子缺画面，待补镜后继续', retryTaskId: null,
          retryMatching: Boolean(result?.lineGaps?.some(gap => gap.status === 'match_failed')),
          ...(shotGapItemsOf(result?.lineGaps) ?? {}) };
      }
      if (stage.kind === 'audio_mapping' && result?.status === 'mapped' && result.narrations?.length && !request.hasTtsService
        && !chain.some(item => item.kind === 'narration')) {
        return { ...base, phase: labels.narration, status: 'needs_attention',
          detail: '这条文案需要配音，但本次制作未设置配音音色。请回到第二步点「修改输入」，选择音色后重新生成。' };
      }
    }
    if (card?.executionTask?.status === 'queued' || card?.executionTask?.status === 'running') {
      return { ...base, phase: labels.execution, status: card.executionTask.status === 'queued' ? 'pending' : 'running',
        detail: '修改已保存，正在检查画面、声音、字幕和包装。' };
    }
    if (card?.executionTask?.status === 'failed') return { ...base, phase: labels.execution, status: 'needs_attention',
      detail: card.executionTask.errorMessage || '制作检查失败，请重试。', retryTaskId: card.executionTask.id };
    if (card?.coverTask?.status === 'failed') return { ...base, phase: '生成审片封面', status: 'needs_attention',
      detail: card.coverTask.errorMessage || '封面生成失败，请重试。', retryTaskId: card.coverTask.id };
    return { ...base, phase: card?.productionReady ? '生成审片封面' : chain.length ? '等待下一阶段' : '选片',
      status: card?.coverTask?.status === 'running' ? 'running' : 'pending', detail: '尚未完成制作，请等待后台处理。' };
  });
  const itemsWithAttempts = items.map(item => {
    const attempt = attemptsByPlan.get(item.planId);
    return attempt ? { ...item, ...attempt } : item;
  });
  const counts = summarizeFormulaGeneration(itemsWithAttempts);
  return { requestId: request.id, batchVersionId: request.batchVersionId, total: itemsWithAttempts.length,
    ready: counts.ready, needsAttention: counts.needsReview,
    pending: itemsWithAttempts.length - counts.ready - counts.needsReview, finished: itemsWithAttempts.length > 0 && counts.ready === itemsWithAttempts.length,
    inputRevisionOpen: !!readFormulaInputEditing(db, projectId, batchId).revisionId, counts, items: itemsWithAttempts };
}
