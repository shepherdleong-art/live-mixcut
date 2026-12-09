'use client';

import { useState } from 'react';
import type { FormulaGenerationProgress } from '@/lib/live-mixcut/formula/progress';

export default function FormulaGenerationProgressPanel({ progress, controlState, busy, onControl, onRetry, onReview, onHandleItem, onManualSpeech, onRetryMatching }: {
  progress: FormulaGenerationProgress; controlState: 'running' | 'paused' | 'stopped'; busy: boolean;
  onControl: (action: 'pause' | 'resume' | 'stop') => void; onRetry: (taskId: string) => void; onReview: () => void;
  /** 标红项没有可重试任务时，跳转到该成片的处理入口；阶段用于决定落到第几步。 */
  onHandleItem?: (planId: string, phase: string) => void;
  /** 原声核对失败时，打开人工填写台词与时间的入口。 */
  onManualSpeech?: (planId: string) => void;
  /** 匹配未完成：只重跑这一条的逐句配镜，保留句位和其他条。 */
  onRetryMatching?: (planId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  // 断点续做时一次可能几十条：明细默认收起，摘要一行先说清哪一步卡住，
  // 卡片自身也有高度上限，不要用明细把下面三个页签和设置区挤出屏幕。
  return <section className="card max-h-[min(24rem,55vh)] shrink-0 space-y-3 overflow-y-auto p-4"
    aria-label="实拍制作进度" aria-live="polite" data-testid="generation-progress">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold text-ink">{controlState === 'stopped' ? '制作已停止' : controlState === 'paused' ? '制作已暂停' : progress.finished ? '制作完成，可以审片' : '实拍制作进度'}</h2>
      <div className="flex flex-wrap gap-2">
        {!progress.finished && controlState !== 'stopped' && <>
          <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => onControl(controlState === 'paused' ? 'resume' : 'pause')}>{controlState === 'paused' ? '继续批次' : '暂停批次'}</button>
          <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => onControl('stop')}>停止批次</button>
        </>}
        {/* 停止批次只让没做完的活停手；已经做好的成片仍要能进去审，所以这里只看数量。 */}
        <button type="button" className="btn-primary text-xs" disabled={!progress.ready} title={progress.ready
          ? '进入检查成片，审已经做好的成片' : '还没有做到可审的成片；下面一行数量会随后台制作更新'}
          data-testid="review-ready-outputs" onClick={onReview}>查看已就绪成片{progress.ready ? `（${progress.ready}）` : ''}</button>
      </div>
    </div>
    <p className="text-sm text-ink" data-testid="generation-progress-counts">
      共 {progress.total} 条 · 配镜 {progress.counts.matching} 条 · 制作 {progress.counts.producing} 条 · 待补 {progress.counts.needsReview} 条 · 就绪 {progress.counts.ready} 条
    </p>
    {progress.total > 0 && <progress className="h-2 w-full accent-accent" aria-label="可审片数量" value={progress.ready} max={progress.total} />}
    <p className="text-xs text-ink-secondary">配镜还在逐句找画面，制作在排时间、配音和过检查；待补要等缺口补齐或重试。就绪的可以先去审片。刷新或关闭页面后后台继续处理，重启应用会恢复未完成任务；正式 MP4 在第四步导出时生成。</p>
    <details data-testid="generation-progress-details">
      <summary className="cursor-pointer text-xs text-ink-secondary">逐条制作状态（按需展开）</summary>
      <div className="mt-2 max-h-72 overflow-auto">
      {(showAll ? progress.items : progress.items.slice(0, 10)).map(item => <div key={item.planId} className="flex items-start justify-between gap-3 border-t border-hairline py-2 text-sm"
        data-testid={`progress-item-${item.planId}`} data-phase={item.phase} data-status={item.status}>
        <div><p className={item.status === 'needs_attention' ? 'text-fail' : 'text-ink'}>脚本 {item.scriptNumber} · 第 {item.copyIndex} 份 · {item.phase}{item.status === 'needs_attention' ? '（需处理）' : ''}</p>
          <p className="mt-1 text-xs text-ink-secondary">{item.detail}</p></div>
        {item.status === 'needs_attention' && <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {item.retryTaskId && <button type="button" className="btn-secondary text-xs" disabled={busy || controlState !== 'running'} onClick={() => onRetry(item.retryTaskId!)}>重试此步骤</button>}
          {item.retryMatching && onRetryMatching && <button type="button" className="btn-secondary text-xs"
            disabled={busy || controlState !== 'running'} data-testid={`retry-matching-${item.planId}`}
            onClick={() => onRetryMatching(item.planId)}>重试匹配</button>}
          {item.phase === '核对原声' && onManualSpeech
            ? <button type="button" className="btn-secondary text-xs" onClick={() => onManualSpeech(item.planId)}>人工核对原声</button>
            : onHandleItem && <button type="button" className="btn-secondary text-xs" data-testid={`handle-item-${item.planId}`}
              onClick={() => onHandleItem(item.planId, item.phase)}>{item.shotGaps?.length ? '去补镜' : '去处理'}</button>}
        </div>}
      </div>)}
      </div>
      {progress.items.length > 10 && <button type="button" className="btn-secondary mt-2 text-xs" onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : `查看全部 ${progress.total} 条`}</button>}
    </details>
  </section>;
}
