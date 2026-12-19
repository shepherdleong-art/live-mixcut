/**
 * 工单 09：三栏选题策划的中间「选题安排」列（展示/列表 + 建议动作 + 写稿交接按钮）。
 * 从 TopicPlanningPanel 拆出：不持有加载/轮询状态；所有写操作通过回调交回容器，
 * 状态、焦点键、DOM/testid 与原先完全一致。
 */
import { COPY_MAX_CALLS } from '@/lib/live-mixcut/viral/planner-types';
import type { ReactNode, Ref } from 'react';
import type { ViralTopicPlanGap, ViralTopicPlanView, ViralTopicSuggestionRunView } from '@/lib/live-mixcut/viral/topic-plan-store';
import {
  suggestionPhaseLabel, topicPlanReadiness, topicPlanReadinessClass,
  type TopicSuggestionAction,
} from './topic-planning-model';
import type { PlanningUIState } from './topic-planning-state';
import type { PlanningPointOption } from './TopicPlanningSettings';

export interface TopicPlanListColumnProps {
  view: ViralTopicPlanView;
  points: readonly PlanningPointOption[];
  ui: PlanningUIState;
  updateUI: (patch: Partial<PlanningUIState>) => void;
  editable: boolean;
  busyAction: string | null;
  readyCount: number;
  suggestionAction: TopicSuggestionAction | null;
  outcome: { kind: 'ok' | 'reused' | 'stale' | 'error'; message: string } | null;
  generating: boolean;
  cancelling: boolean;
  runActiveForPoll: boolean;
  activeRunSource: ViralTopicSuggestionRunView | null;
  writeIds: string[];
  writeDisabledReason: string;
  writeHandlerBound: boolean;
  writing: boolean;
  writeError: string;
  writeNotice: string;
  modelLabel: string;
  onAddPlan: () => void;
  onSelectPlan: (planId: string) => void;
  onRowKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => void;
  onMovePlan: (planId: string, direction: -1 | 1) => void;
  onAskDeletePlan: (planId: string) => void;
  onCancelDeletePlan: () => void;
  onDeletePlan: (planId: string) => void;
  onRunSuggestions: (action: TopicSuggestionAction) => void;
  onCancelSuggestions: () => void;
  onFocusGap: (gap: ViralTopicPlanGap) => void;
  onHandoffWrite: () => void;
  /** 中间列表滚动容器（供容器恢复滚动位置/候选定位返回焦点）。 */
  listRef?: Ref<HTMLUListElement>;
  /** 滚动时持久化中间列表 scrollTop。 */
  onListScroll?: (scrollTop: number) => void;
}

function runStateLabel(run: ViralTopicSuggestionRunView): string {
  if (run.interrupted) return '已中断（可重试）';
  switch (run.effectiveState) {
    case 'running': return '正在生成';
    case 'completed': return run.partial ? '已完成（有缺口）' : '已完成';
    case 'failed': return '生成失败';
    case 'cancelled': return '已停止';
    default: return run.effectiveState;
  }
}

function gapSeverityLabel(gap: ViralTopicPlanGap): string {
  return gap.severity === 'blocking' ? '阻塞' : gap.severity === 'warning' ? '警告' : '提示';
}

export default function TopicPlanListColumn({
  view, points, ui, updateUI, editable, busyAction, readyCount, suggestionAction, outcome,
  generating, cancelling, runActiveForPoll, activeRunSource, writeIds, writeDisabledReason,
  writeHandlerBound, writing, writeError, writeNotice, onAddPlan, onSelectPlan, onRowKeyDown,
  onMovePlan, onAskDeletePlan, onCancelDeletePlan, onDeletePlan, onRunSuggestions,
  onCancelSuggestions, onFocusGap, onHandoffWrite, modelLabel, listRef, onListScroll,
}: TopicPlanListColumnProps): ReactNode {
  const textOnlyWriteCount = writeIds.filter(id => {
    const plan = view.plans.find(item => item.id === id);
    return Boolean(plan && topicPlanReadiness(plan).state === 'text_only');
  }).length;
  return <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-hairline bg-surface p-2 lg:max-h-[calc(100vh-15rem)]" data-testid="planning-column-plans" aria-label="选题安排">
    <div className="flex flex-wrap items-center justify-between gap-1.5">
      <h3 className="text-sm font-semibold text-ink">选题安排</h3>
      <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid="planning-add-plan"
        disabled={!editable || busyAction !== null || ui.adding || (view.inputs.primaryFactIds ?? view.inputs.checkedFactIds).length === 0}
        title={(view.inputs.primaryFactIds ?? view.inputs.checkedFactIds).length === 0 ? '没有已勾选且适用的事实：请先调整卖点' : '新增一条人工选题（默认锁定）'}
        onClick={onAddPlan}>＋ 新增选题</button>
    </div>
    <p className="break-words text-xs text-ink-secondary" data-testid="planning-counts">
      共 <b className="font-medium text-ink">{view.plans.length}</b> 条选题 · 已就绪 <b className="font-medium text-ink">{readyCount}</b> 条
      {' · '}目标 {view.counts.requested} 条{view.counts.shortfall > 0 ? `（还差 ${view.counts.shortfall} 条）` : ''}
      {' · '}每稿 {view.counts.copies} 份（目标预计 {view.counts.estimatedOutputs} 份 / 当前计划 {view.counts.plannedOutputs} 份）
    </p>
    {view.plans.length === 0 && <div data-testid="planning-empty-state" className="space-y-1.5 rounded-lg border border-dashed border-hairline bg-surface-subtle p-3 text-xs leading-5 text-ink-secondary">
      <p className="text-sm font-medium text-ink">还没有选题建议</p>
      <p className="break-words" data-testid="planning-empty-scope">
        将使用：卖点库{view.inputs.libraryRevision > 0 ? `第 ${view.inputs.libraryRevision} 版` : '（暂无可用版本）'} · 已勾选适用事实 {view.inputs.checkedFactIds.length} 项
        {view.inputs.excludedFacts.length ? ` · 不适用当前型号 ${view.inputs.excludedFacts.length} 项` : ''}
        {' · '}模型 {modelLabel || '未选择'}
        {' · '}已完成对照 {view.inputs.comparisonStatus === 'complete' ? '是' : '否'}
      </p>
      <p className="break-words">
        只有点击下方「生成选题建议」才会调用模型。生成只提出人群、生活场景、痛点、买家问题、主辅卖点与候选画面依据（创作假设，不是调研数据），
        不写正文、不配镜、不生成编号公式，也不自动进入审稿。
      </p>
      {!view.inputs.libraryId && <p className="break-words text-warn" data-testid="planning-no-library-note">
        当前任务还没有可用的卖点库版本：可先回「准备素材」导入详情页并提取卖点；或改用「导入脚本表」「＋ 手动添加脚本」（旧路径不依赖选题策划）。
      </p>}
    </div>}
    <ul ref={listRef} onScroll={event => onListScroll?.(event.currentTarget.scrollTop)}
      aria-label="选题计划列表" data-testid="planning-plan-list" className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5 focus:outline-none">
      {view.plans.map((plan, index) => {
        const readiness = topicPlanReadiness(plan);
        const selected = plan.id === ui.selectedPlanId;
        return <li key={plan.id} data-testid={`plan-row-wrap-${plan.id}`} className="min-w-0">
          <div className={`min-w-0 rounded-lg border p-2 ${selected ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-hairline bg-surface'}`}>
            <button type="button" aria-pressed={selected} data-testid={`plan-row-${plan.id}`} data-focus-key={`plan-row:${plan.id}`}
              onClick={() => onSelectPlan(plan.id)} onKeyDown={event => onRowKeyDown(event, index)}
              className="block w-full min-w-0 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <span className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="font-semibold text-ink tabular-nums">#{index + 1}</span>
                <span className={`rounded-full border px-1.5 py-0.5 ${topicPlanReadinessClass(readiness.state)}`} data-testid={`plan-row-readiness-${plan.id}`}>{readiness.label}</span>
                {plan.locked && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">已锁定</span>}
                {plan.editedByOperator && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">人工修改</span>}
                {plan.platform && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">{plan.platform}</span>}
              </span>
              <span className="mt-1 block break-words text-sm font-medium text-ink">{plan.buyerQuestion}</span>
              <span className="mt-0.5 block break-words text-xs text-ink-secondary" data-testid={`plan-row-audience-${plan.id}`}>
                {plan.audience.name} · {plan.audienceSourceLabel ?? view.labels.audienceSource[plan.audience.source]}
              </span>
              <span className="mt-0.5 block break-words text-xs text-ink-secondary">
                主卖点 {plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId)?.title
                  ?? points.find(point => point.id === plan.primaryPointId)?.title ?? plan.primaryPointId}
                {' · '}候选 {plan.candidates.length} 段
                {plan.auxiliaryPointIds.length ? ` · 辅助卖点 ${plan.auxiliaryPointIds.length} 个` : ''}
              </span>
              {readiness.reasons.length > 0 && <span className="mt-0.5 block break-words text-[11px] text-warn" data-testid={`plan-row-reasons-${plan.id}`}>
                {readiness.ready ? '不确定：' : '原因：'}{readiness.reasons.slice(0, 2).join('；')}
              </span>}
            </button>
            <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-hairline pt-1.5 text-[11px]">
              <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-move-up-${plan.id}`}
                aria-label={`上移第 ${index + 1} 条选题`} disabled={!editable || busyAction !== null || index === 0}
                title={plan.locked || plan.source === 'manual' ? '已锁定/人工修改项不参与自动重排；显式上移会提示冲突' : '上移一位（显式重排，仅未锁定 AI 项可移动）'}
                onClick={() => onMovePlan(plan.id, -1)}>上移</button>
              <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-move-down-${plan.id}`}
                aria-label={`下移第 ${index + 1} 条选题`} disabled={!editable || busyAction !== null || index === view.plans.length - 1}
                title={plan.locked || plan.source === 'manual' ? '已锁定/人工修改项不参与自动重排；显式下移会提示冲突' : '下移一位（显式重排，仅未锁定 AI 项可移动）'}
                onClick={() => onMovePlan(plan.id, 1)}>下移</button>
              <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-delete-${plan.id}`}
                disabled={!editable || busyAction !== null || ui.deleteConfirmPlanId === plan.id}
                onClick={() => onAskDeletePlan(plan.id)}>删除</button>
              {ui.deleteConfirmPlanId === plan.id && <>
                <span className="text-warn">确认删除？</span>
                <button type="button" className="btn-secondary px-2 py-0.5 text-[11px] text-fail" data-testid={`plan-delete-confirm-${plan.id}`}
                  disabled={!editable || busyAction !== null} onClick={() => onDeletePlan(plan.id)}>确认删除</button>
                <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-delete-cancel-${plan.id}`}
                  onClick={onCancelDeletePlan}>取消</button>
              </>}
              <span className="ml-auto text-ink-tertiary">{plan.sourceLabel ?? view.labels.planSource[plan.source]}{plan.locked ? ' · 不参与自动重排' : ''}</span>
            </div>
          </div>
        </li>;
      })}
    </ul>
    {view.gaps.length > 0 && <div data-testid="planning-gaps" aria-label="选题缺口与补救" className="max-h-28 shrink-0 space-y-1 overflow-y-auto rounded-lg border border-warn/30 bg-warn/5 p-1.5 text-[11px] text-ink-secondary">
      {view.gaps.map((gap, index) => {
        const actionable = ['no_checked_facts', 'facts_excluded_by_model', 'empty_assigned_audiences', 'no_platform_counts', 'no_selling_point_library'].includes(gap.code) || gap.code.startsWith('no_templates') || gap.code.startsWith('no_materials');
        return <p key={`${gap.code}:${index}`} className="break-words" data-gap-code={gap.code} data-severity={gap.severity}>
          <span className="mr-1 rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[10px]">{gapSeverityLabel(gap)}</span>
          {gap.message}
          {actionable && <button type="button" className="ml-1 text-[11px] text-accent hover:underline" data-testid={`planning-gap-action-${index}`}
            onClick={() => onFocusGap(gap)}>
            {gap.code === 'no_checked_facts' || gap.code === 'facts_excluded_by_model' ? '调整卖点'
              : gap.code === 'empty_assigned_audiences' ? '去选择人群'
                : gap.code === 'no_platform_counts' ? '去设置条数'
                  : gap.code.startsWith('no_templates') ? '检查模板'
                    : '回准备素材'}
          </button>}
        </p>;
      })}
    </div>}
    <div className="shrink-0 space-y-1.5 border-t border-hairline pt-1.5" data-testid="planning-suggestion-controls">
      <div className="flex flex-wrap items-center gap-2">
        {suggestionAction && ['generate', 'retry', 'fill', 'replace'].includes(suggestionAction.kind)
          ? <button type="button" className="btn-primary text-xs" data-testid="planning-suggest-action"
            disabled={busyAction !== null} onClick={() => onRunSuggestions(suggestionAction)}>{suggestionAction.label}</button>
          : <button type="button" className="btn-secondary text-xs" data-testid="planning-suggest-action" disabled
            title={suggestionAction?.reason || '正在生成选题建议'}>{suggestionAction?.label || '生成选题建议'}</button>}
        {runActiveForPoll && <button type="button" className="btn-secondary text-xs" data-testid="planning-cancel-suggestions"
          disabled={cancelling} onClick={onCancelSuggestions}>{cancelling ? '正在停止…' : '取消生成'}</button>}
        {view.plans.length > 0 && <label className="flex min-w-0 items-start gap-1 break-words text-[11px] text-ink-secondary">
          <input type="checkbox" data-testid="planning-replace-unlocked" checked={ui.replaceChecked}
            disabled={!editable || busyAction !== null || generating}
            onChange={event => updateUI({ replaceChecked: event.target.checked })} />
          替换未锁定的 AI 选题（保留人工修改与锁定项）
        </label>}
      </div>
      {suggestionAction && suggestionAction.reason && <p data-testid="planning-suggest-blocked-reason" className="break-words text-[11px] leading-4 text-warn">
        {suggestionAction.reason}
      </p>}
      {outcome && <p role={outcome.kind === 'error' ? 'alert' : 'status'} data-testid="planning-suggestion-outcome"
        className={`break-words rounded-lg border p-1.5 text-[11px] ${outcome.kind === 'error' || outcome.kind === 'stale' ? 'border-warn/40 bg-warn/5 text-warn' : 'border-hairline bg-surface-subtle text-ink-secondary'}`}>
        {outcome.kind === 'reused' ? '复用已有建议（未重复调用模型）：' : outcome.kind === 'stale' ? '回包过期，未写入当前计划：' : outcome.kind === 'error' ? '生成失败：' : ''}{outcome.message}
      </p>}
      {(generating || activeRunSource) && <div role="region" aria-label="选题建议生成进度" data-testid="planning-suggestion-run"
        className="space-y-1 rounded-lg border border-accent/30 bg-accent/5 p-1.5 text-[11px] text-ink-secondary">
        {activeRunSource
          ? <div className="flex flex-wrap items-center gap-2">
            <span role="status" data-testid="planning-run-state" className="font-medium text-ink">{generating && !activeRunSource ? '正在提交生成请求…' : runStateLabel(activeRunSource)}</span>
            <span data-testid="planning-run-phase">阶段：{generating && !activeRunSource ? '等待服务端进度' : suggestionPhaseLabel(activeRunSource.progress.phase)}</span>
          </div>
          : <p role="status" data-testid="planning-run-state" className="font-medium text-ink">正在提交生成请求并等待服务端进度…</p>}
        {activeRunSource && <>
          <div role="progressbar" aria-label="选题建议生成进度" aria-valuemin={0} aria-valuemax={Math.max(1, activeRunSource.progress.requestedTotal)}
            aria-valuenow={Math.min(activeRunSource.progress.requestedTotal, activeRunSource.progress.accepted + activeRunSource.progress.rejected)}
            aria-valuetext={`${suggestionPhaseLabel(activeRunSource.progress.phase)}：请求 ${activeRunSource.progress.requestedTotal} 条，已接受 ${activeRunSource.progress.accepted} 条，拒绝 ${activeRunSource.progress.rejected} 条`}
            className="h-1.5 overflow-hidden rounded bg-surface">
            <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round((Math.min(activeRunSource.progress.requestedTotal, activeRunSource.progress.accepted + activeRunSource.progress.rejected) / Math.max(1, activeRunSource.progress.requestedTotal)) * 100))}%` }} />
          </div>
          <p data-testid="planning-run-counts" className="break-words tabular-nums">
            请求 {activeRunSource.progress.requestedTotal} 条 · 已接受 {activeRunSource.progress.accepted} 条 · 拒绝 {activeRunSource.progress.rejected} 条 · 复用已有 {activeRunSource.progress.reusedExisting} 条
            {activeRunSource.model ? ` · 模型 ${activeRunSource.model.name}` : ''}
          </p>
        </>}
        {activeRunSource?.message && <p data-testid="planning-run-message" className="break-words">{activeRunSource.message}</p>}
        {activeRunSource && activeRunSource.issues.length > 0 && <ul data-testid="planning-run-issues" className="max-h-24 space-y-0.5 overflow-y-auto text-warn">
          {activeRunSource.issues.slice(0, 8).map((issue, index) => <li key={`${issue.code}:${index}`} className="break-words">
            {typeof issue.index === 'number' ? `第 ${issue.index + 1} 条：` : ''}{issue.message}{issue.field ? `（${issue.field}）` : ''}
          </li>)}
        </ul>}
      </div>}
      {!activeRunSource && view.suggestionRun && (
        <div data-testid="planning-suggestion-summary" className="space-y-1 rounded-lg border border-hairline bg-surface-subtle p-1.5 text-[11px] text-ink-secondary">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium text-ink" data-testid="planning-run-state">{runStateLabel(view.suggestionRun)}</span>
            <span>阶段：{suggestionPhaseLabel(view.suggestionRun.progress.phase)}</span>
            <span>已接受 {view.suggestionRun.progress.accepted} 条 · 拒绝 {view.suggestionRun.progress.rejected} 条</span>
          </p>
          {view.suggestionRun.message && <p data-testid="planning-run-message" className="break-words">{view.suggestionRun.message}</p>}
          {view.suggestionRun.issues.length > 0 && <ul data-testid="planning-run-issues" className="max-h-24 space-y-0.5 overflow-y-auto text-warn">
            {view.suggestionRun.issues.slice(0, 8).map((issue, index) => <li key={`${issue.code}:${index}`} className="break-words">
              {typeof issue.index === 'number' ? `第 ${issue.index + 1} 条：` : ''}{issue.message}
            </li>)}
          </ul>}
          {(view.suggestionStale || view.suggestionRun.stale) && <p data-testid="planning-suggestion-stale" className="break-words text-warn">
            选题建议基于旧输入或旧设置：{(view.suggestionStaleReasons.length ? view.suggestionStaleReasons : view.suggestionRun.staleReasons).join('；')}。已有计划与人工修改保留；可调整设置或显式重新生成。
          </p>}
        </div>
      )}
    </div>
    <div className="shrink-0 space-y-1.5 border-t border-hairline pt-1.5" data-testid="planning-write-footer">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-[11px] text-ink-secondary">AI 写脚本范围
          <select aria-label="AI 写脚本范围" data-testid="planning-write-scope" value={ui.writeScope}
            disabled={!editable || generating || runActiveForPoll || busyAction !== null}
            onChange={event => updateUI({ writeScope: event.target.value === 'selected' ? 'selected' : 'ready' })}
            className="rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink">
            <option value="ready">全部已就绪选题（{readyCount} 条）</option>
            <option value="selected">仅当前选中选题{
              (() => {
                const selectedPlan = view.plans.find(plan => plan.id === ui.selectedPlanId) ?? null;
                return selectedPlan && topicPlanReadiness(selectedPlan).ready
                  ? (topicPlanReadiness(selectedPlan).state === 'text_only' ? '（仅文字依据，无实拍演示）' : '（已就绪）')
                  : '（未就绪，不可写）';
              })()
            }</option>
          </select>
        </label>
        <button type="button" className="btn-primary text-xs" data-testid="planning-write-script"
          disabled={Boolean(writeDisabledReason) || writing} title={writeDisabledReason || `交接 ${writeIds.length} 条已就绪选题计划给写稿入口`}
          onClick={onHandoffWrite}>{writing ? '正在交接…' : 'AI 写脚本'}</button>
        <span className="min-w-0 break-words text-[11px] text-ink-secondary" data-testid="planning-write-hint">
          将交接 {writeIds.length} 条已就绪计划{textOnlyWriteCount > 0 ? `（其中仅文字依据 ${textOnlyWriteCount} 条，无实拍演示）` : ''} · 预计首稿 {writeIds.length} 次，含准备、重试与修补合计最多 {writeIds.length * COPY_MAX_CALLS} 次模型调用 · 写稿入口{writeHandlerBound ? '已绑定' : '未绑定（工单 10）'} · 本页不出正文
        </span>
      </div>
      {writeDisabledReason && <p data-testid="planning-write-disabled-reason" className="break-words text-[11px] leading-4 text-ink-secondary">{writeDisabledReason}</p>}
      {writeError && <p role="alert" data-testid="planning-write-error" className="break-words text-[11px] text-fail">{writeError}</p>}
      {writeNotice && <p role="status" data-testid="planning-write-notice" className="break-words text-[11px] text-ok">{writeNotice}</p>}
    </div>
  </div>;
}
