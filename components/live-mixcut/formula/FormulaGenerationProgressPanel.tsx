'use client';

import { useState } from 'react';
import type { FormulaGenerationProgress } from '@/lib/live-mixcut/formula/progress';
import { NARRATION_FALLBACK_LABEL, showsNarrationFallbackAction } from '@/lib/live-mixcut/formula/trial-rules';

export default function FormulaGenerationProgressPanel({ progress, controlState, busy, onControl, onRetry, onReview, onHandleItem, onManualSpeech, onRetryMatching, onFallbackNarration, onRetryFailed }: {
  onRetryFailed?: (taskIds: string[]) => void | Promise<void>;
  progress: FormulaGenerationProgress; controlState: 'running' | 'paused' | 'stopped'; busy: boolean;
  onControl: (action: 'pause' | 'resume' | 'stop') => void; onRetry: (taskId: string) => void; onReview: () => void;
  /** 标红项没有可重试任务时，跳转到该成片的处理入口；阶段用于决定落到第几步。 */
  onHandleItem?: (planId: string, phase: string) => void;
  /** 原声核对失败时，打开人工填写台词与时间的入口。 */
  onManualSpeech?: (planId: string) => void;
  /** 匹配未完成：只重跑这一条的逐句配镜，保留句位和其他条。 */
  onRetryMatching?: (planId: string) => void;
  /** 统一配音失败：显式回退这一条为逐行配音并刷新显示新阶段（绝不自动回退）。 */
  onFallbackNarration?: (planId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const drafts = progress.items.filter(item => item.phase === '待补镜' && item.shotGaps?.length);
  const canReview = progress.ready > 0 || drafts.length > 0;
  const failedTaskIds = [...new Set(progress.items
    .filter(item => item.status === 'needs_attention' && item.retryTaskId)
    .map(item => item.retryTaskId!))];
  return <section className="card sticky bottom-0 z-10 shrink-0 max-h-[min(21rem,38vh)] overflow-y-auto bg-surface px-4 py-2.5"
    aria-label="实拍制作进度" data-testid="generation-progress">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 className="font-semibold text-ink">{controlState === 'stopped' ? '制作已停止' : controlState === 'paused' ? '制作已暂停' : progress.finished ? '制作完成，可以审片' : '实拍制作进度'}</h2>
      <p className="text-xs tabular-nums text-ink-secondary" aria-live="polite" data-testid="generation-progress-counts">
        共 {progress.total} 条 · 配镜 {progress.counts.matching} 条 · 制作 {progress.counts.producing} 条 · <span className={progress.counts.needsReview ? 'text-warn' : ''}>待补 {progress.counts.needsReview} 条</span> · 就绪 {progress.counts.ready} 条
      </p>
      <div className="ml-auto flex flex-wrap gap-2">
        {!progress.finished && controlState !== 'stopped' && <>
          <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => onControl(controlState === 'paused' ? 'resume' : 'pause')}>{controlState === 'paused' ? '继续批次' : '暂停批次'}</button>
          <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => onControl('stop')}>停止批次</button>
          {onRetryFailed && failedTaskIds.length > 0 && controlState === 'running' && <button type="button" className="btn-secondary text-xs"
            disabled={busy} data-testid="generation-retry-failed" onClick={() => void onRetryFailed(failedTaskIds)}>
            仅重试失败项（{failedTaskIds.length}）
          </button>}
        </>}
        {/* 停止批次只让没做完的活停手；已经做好的成片仍要能进去审，所以这里只看数量。 */}
        <button type="button" className="btn-primary text-xs" disabled={!canReview}
          title={canReview ? '打开时间轴，预览和修改画面' : '时间轴生成后即可检查成片'}
          data-testid="review-ready-outputs" onClick={() => {
            if (!progress.ready && drafts.length && onHandleItem) onHandleItem(drafts[0].planId, drafts[0].phase);
            else onReview();
          }}>{drafts.length ? '进入检查成片' : `查看已就绪成片${progress.ready ? `（${progress.ready}）` : ''}`}</button>
      </div>
    </div>
    <details className="mt-1.5" data-testid="generation-progress-details">
      <summary className="cursor-pointer text-xs text-ink-secondary">
        逐条制作状态{progress.needsAttention > 0 && <span className="ml-2 text-warn">{progress.needsAttention} 条需处理</span>}
        {progress.total > 0 && <progress className="ml-3 h-1.5 w-32 align-middle accent-accent" aria-label="可审片数量" value={progress.ready} max={progress.total} />}
      </summary>
      <p className="mt-2 text-xs text-ink-secondary">{progress.items.some(item => item.shotGaps?.length)
        ? '缺画面的位置已在时间轴标出。进入「检查成片」，从素材池拖入画面即可。'
        : '可以先审已就绪的成片。关闭页面后后台继续处理，重启应用会恢复未完成任务。正式 MP4 在导出时生成。'}</p>
      <div className="mt-2 max-h-[min(16rem,30vh)] overflow-auto">
      {(showAll ? progress.items : progress.items.slice(0, 10)).map(item => <div key={item.planId} className="flex items-start justify-between gap-3 border-t border-hairline py-2 text-sm"
        data-testid={`progress-item-${item.planId}`} data-phase={item.phase} data-status={item.status}>
        <div><p className={item.status === 'needs_attention' ? 'text-fail' : 'text-ink'}>脚本 {item.scriptNumber} · 第 {item.copyIndex} 份 · {item.phase}{item.status === 'needs_attention' ? '（需处理）' : ''}
          {item.attemptCount ? <span className="ml-1 text-xs text-ink-secondary">· 尝试 {item.attemptCount}{item.attemptDescription ? ` · ${item.attemptDescription}` : ''}</span> : null}</p>
          <p className="mt-1 text-xs text-ink-secondary">{item.detail}</p></div>
        {item.status === 'needs_attention' && <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {item.retryTaskId && <button type="button" className="btn-secondary text-xs" disabled={busy || controlState !== 'running'} onClick={() => onRetry(item.retryTaskId!)}>{item.phase === '排时间' ? '重新排时间' : '重试此步骤'}</button>}
          {item.retryMatching && onRetryMatching && <button type="button" className="btn-secondary text-xs"
            disabled={busy || controlState !== 'running'} data-testid={`retry-matching-${item.planId}`}
            onClick={() => onRetryMatching(item.planId)}>重试匹配</button>}
          {controlState !== 'stopped' && showsNarrationFallbackAction(item) && onFallbackNarration && <button type="button" className="btn-secondary text-xs"
            disabled={busy || controlState !== 'running'} data-testid={`fallback-narration-${item.planId}`}
            title="只把这一条成片从统一配音显式回退为逐行配音；不会自动回退，也不改其他成片"
            onClick={() => onFallbackNarration(item.planId)}>{NARRATION_FALLBACK_LABEL}</button>}
          {item.phase === '核对原声' && onManualSpeech
            ? <button type="button" className="btn-secondary text-xs" onClick={() => onManualSpeech(item.planId)}>人工核对原声</button>
            : onHandleItem && <button type="button" className="btn-secondary text-xs" data-testid={`handle-item-${item.planId}`}
              onClick={() => onHandleItem(item.planId, item.phase)}>{item.shotGaps?.length ? '在检查成片中修改' : '去处理'}</button>}
        </div>}
      </div>)}
      </div>
      {progress.items.length > 10 && <button type="button" className="btn-secondary mt-2 text-xs" onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : `查看全部 ${progress.total} 条`}</button>}
    </details>
  </section>;
}
