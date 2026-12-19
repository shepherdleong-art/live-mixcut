/**
 * 工单 09：三栏选题策划的纯计算规则（可单测、不依赖 React、不硬编码任何产品/人群/条数）。
 *
 * 只读取 t08 `viral-topic-plan/1` 视图字段；写稿交接请求只带计划 id/修订号和策划摘要，
 * 不含正文；真实写稿（10）应按 planId 读取冻结快照。
 */
import type {
  ViralTopicPlanItemView, ViralTopicPlanView,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import { viralTopicPlanHasTextBasis } from '../../../lib/live-mixcut/viral/topic-plan-text-basis.ts';
import type { TopicWritePlanRef, TopicWriteRequest, TopicWriteScope } from './topic-write-bridge';

export type TopicPlanReadinessState = 'ready' | 'text_only' | 'stale' | 'uncertain' | 'pending' | 'unavailable';

export interface TopicPlanReadiness {
  state: TopicPlanReadinessState;
  label: string;
  /** 是否进入「可写/已就绪」数量；stale/uncertain/pending/unavailable 不算。 */
  ready: boolean;
  reasons: string[];
}

/** 仅文字依据（缺镜/待核对/待对照但有已核验文字事实）的可写标签与写稿提示。 */
export const TEXT_ONLY_WRITE_LABEL = '可写（仅文字依据，无实拍演示）';
export const TEXT_ONLY_WRITE_NOTE = '仅文字依据、无实拍演示：不能写成实拍演示/镜头里看到；检查仍会拦截未证实演示与承诺';

/** 从 t08 返回的字段推导单条计划的可写状态与原因，不臆造字段。 */
export function topicPlanReadiness(plan: ViralTopicPlanItemView): TopicPlanReadiness {
  if (plan.stale) {
    return {
      state: 'stale', label: '待核对（依据已更新）', ready: false,
      reasons: plan.staleReasons.length ? plan.staleReasons : ['计划快照的依据已更新，需重新核对'],
    };
  }
  const hasTextBasis = viralTopicPlanHasTextBasis(plan);
  // 缺镜/待核对/待对照/仅资料但已有可用文字事实：可写「仅文字依据」稿，但不能声称实拍演示。
  const textOnlyReadiness = (fallback: string): TopicPlanReadiness => {
    const reasons = [...(plan.uncertainties ?? [])];
    if (!reasons.length) reasons.push(fallback);
    reasons.push(TEXT_ONLY_WRITE_NOTE);
    return { state: 'text_only', label: TEXT_ONLY_WRITE_LABEL, ready: true, reasons: [...new Set(reasons)] };
  };
  const blockedReadiness = (state: TopicPlanReadinessState, label: string, fallback: string): TopicPlanReadiness => {
    const reasons = [...(plan.uncertainties?.length ? plan.uncertainties : [fallback])];
    reasons.push('缺少可用的文字事实依据，不足以立题写稿');
    return { state, label, ready: false, reasons: [...new Set(reasons)] };
  };
  switch (plan.evidenceStatus) {
    case 'available':
      return { state: 'ready', label: '已就绪（有实拍候选）', ready: true, reasons: plan.uncertainties ?? [] };
    case 'text_only':
      return { state: 'text_only', label: '已就绪（仅文字依据）', ready: true, reasons: plan.uncertainties ?? [] };
    case 'uncertain':
      return hasTextBasis
        ? textOnlyReadiness('已有候选画面待人工核对，不当作已验证演示')
        : blockedReadiness('uncertain', '待确认', '已有画面证据待人工核对，不当作已验证演示');
    case 'pending':
      return hasTextBasis
        ? textOnlyReadiness('画面依据尚未完成对照，不当作已验证演示')
        : blockedReadiness('pending', '待对照', '画面依据尚未完成对照，待对照完成后复核');
    case 'unavailable':
    default:
      return hasTextBasis
        ? textOnlyReadiness('当前批次没有已验证的候选画面；仅可做文字说明或补拍')
        : blockedReadiness('unavailable', '缺镜/无可用画面', '当前批次没有已验证的候选画面');
  }
}

export function readyTopicPlans(view: ViralTopicPlanView): Array<{ plan: ViralTopicPlanItemView; readiness: TopicPlanReadiness }> {
  return view.plans
    .map(plan => ({ plan, readiness: topicPlanReadiness(plan) }))
    .filter(item => item.readiness.ready);
}

/** 可写状态徽标的展示色：可写（含有候选/仅文字）为成功色，过期/待核对为警示，其余为失败色。 */
export function topicPlanReadinessClass(state: TopicPlanReadiness['state']): string {
  switch (state) {
    case 'ready':
    case 'text_only': return 'border-ok/40 bg-ok/10 text-ok';
    case 'stale':
    case 'uncertain':
    case 'pending': return 'border-warn/40 bg-warn/10 text-warn';
    default: return 'border-fail/40 bg-fail/10 text-fail';
  }
}

export function planningReadyCount(view: ViralTopicPlanView): number {
  return readyTopicPlans(view).length;
}

/** 写稿范围：`ready` 为全部已就绪计划，`selected` 仅当前选中且已就绪的计划。 */
export function topicWritePlanIds(view: ViralTopicPlanView, selectedPlanId: string | null, scope: TopicWriteScope): string[] {
  if (scope === 'selected') {
    const selected = view.plans.find(plan => plan.id === selectedPlanId);
    return selected && topicPlanReadiness(selected).ready ? [selected.id] : [];
  }
  return readyTopicPlans(view).map(item => item.plan.id);
}

export function buildTopicWriteRequest(input: {
  view: ViralTopicPlanView;
  selectedPlanId: string | null;
  scope: TopicWriteScope;
  requestedAt?: string;
}): TopicWriteRequest {
  const { view, selectedPlanId, scope } = input;
  const byId = new Map(view.plans.map(plan => [plan.id, plan]));
  const planIds = topicWritePlanIds(view, selectedPlanId, scope);
  const plans: TopicWritePlanRef[] = planIds.flatMap(id => {
    const plan = byId.get(id);
    if (!plan) return [];
    return [{
      planId: plan.id,
      platform: plan.platform,
      primaryPointId: plan.primaryPointId,
      auxiliaryPointIds: [...plan.auxiliaryPointIds],
      selectedFactIds: [...plan.selectedFactIds],
      audienceId: plan.audience.id,
      audienceName: plan.audience.name,
      buyerQuestion: plan.buyerQuestion,
      templateEntryId: plan.template.entryId,
      voiceMode: plan.voiceMode,
      source: plan.source,
      locked: plan.locked,
      editedByOperator: plan.editedByOperator,
      stale: plan.stale,
      evidenceStatus: plan.evidenceStatus,
      readiness: topicPlanReadiness(plan).state,
    }];
  });
  return {
    kind: 'viral-topic-write-request',
    version: 'viral-topic-plan/1',
    projectId: view.projectId,
    batchId: view.batchId,
    revision: view.revision,
    scope,
    planIds,
    plans,
    requestedAt: input.requestedAt ?? new Date().toISOString(),
  };
}

export interface TopicSuggestionAction {
  kind: 'blocked' | 'running' | 'generate' | 'retry' | 'fill' | 'replace';
  label: string;
  reason: string;
  payload?: { retry?: boolean; replaceUnlocked?: boolean };
}

/**
 * 「生成选题建议 / 重试 / 补齐 / 重新生成」的显式动作状态。
 * 只有 generate/retry/fill/replace 才允许用户点击并 POST；blocked 时给出可见原因，绝不自动调用。
 */
export function topicSuggestionAction(input: {
  view: ViralTopicPlanView;
  editable: boolean;
  aiModelId: string;
  generating: boolean;
  settingsDirty: boolean;
  replaceChecked: boolean;
}): TopicSuggestionAction {
  const { view, editable, aiModelId, generating, settingsDirty, replaceChecked } = input;
  const run = view.suggestionRun;
  const runActive = Boolean(run && run.effectiveState === 'running' && !run.interrupted);
  if (generating || runActive) {
    return { kind: 'running', label: run?.effectiveState === 'running' ? '正在生成选题建议…' : '正在准备生成选题建议…', reason: '' };
  }
  if (!editable) return { kind: 'blocked', label: '生成选题建议', reason: '当前批次只读或输入已锁定，仅可查看选题计划' };
  if (!aiModelId) return { kind: 'blocked', label: '生成选题建议', reason: '请先在页面顶部选择 AI 模型' };
  if (settingsDirty) return { kind: 'blocked', label: '生成选题建议', reason: '设置改动尚未保存：请先保存设置，生成只使用已保存的设置' };
  if (!view.readiness.canGenerate) {
    return { kind: 'blocked', label: '生成选题建议', reason: view.readiness.blockingReasons.join('；') || '当前还不能生成选题建议' };
  }
  if (!run) return { kind: 'generate', label: '生成选题建议', reason: '', payload: {} };
  if (run.effectiveState !== 'completed') {
    return {
      kind: 'retry',
      label: run.effectiveState === 'cancelled' ? '继续生成选题建议' : '重试生成选题建议',
      reason: '',
      payload: { retry: true, ...(replaceChecked && view.plans.length ? { replaceUnlocked: true } : {}) },
    };
  }
  if (replaceChecked && view.plans.length > 0) {
    return { kind: 'replace', label: '重新生成选题建议', reason: '', payload: { retry: true, replaceUnlocked: true } };
  }
  if (view.counts.shortfall > 0) {
    return { kind: 'fill', label: `补齐缺少的 ${view.counts.shortfall} 条选题`, reason: '', payload: { retry: true } };
  }
  if (run.partial || run.issues.length > 0) {
    return { kind: 'fill', label: '重新检查并补齐选题', reason: '', payload: { retry: true } };
  }
  if (run.stale) {
    return {
      kind: 'blocked', label: '重新生成选题建议',
      reason: '现有选题建议基于旧输入或旧设置（已过期）：勾选「替换未锁定的 AI 选题」后重新生成，或继续调整设置/卖点/人群',
    };
  }
  return {
    kind: 'blocked', label: '生成选题建议',
    reason: '当前计划条数已满足：不会重复调用模型；如需换一批建议，请勾选「替换未锁定的 AI 选题」再重新生成',
  };
}

export const SUGGESTION_PHASE_LABELS: Record<string, string> = {
  preparing: '准备输入与范围',
  calling_model: '调用模型生成选题策划',
  validating: '校验事实依据与去重',
  merging: '合并并保存有效计划',
  done: '生成结束',
};

export function suggestionPhaseLabel(phase: string | null | undefined): string {
  if (!phase) return '准备中';
  return SUGGESTION_PHASE_LABELS[phase] ?? phase;
}

export function formatUsSeconds(us: number | null | undefined): string {
  if (us === null || us === undefined) return '—';
  return `${Number((us / 1_000_000).toFixed(3))}s`;
}

export function formatFrameList(frames: readonly number[]): string {
  return frames.length ? frames.map(frame => `图${frame}`).join('、') : '—';
}

export function formatTimeList(timesUs: readonly number[]): string {
  return timesUs.length ? timesUs.map(formatUsSeconds).join('、') : '—';
}

export function formatFingerprint(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}
