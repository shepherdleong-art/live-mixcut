'use client';

/**
 * 工单 10：按选题写稿的运行视图（准备脚本页签）。
 * 只读服务端状态（GET 总览/逐计划），不自动发起写稿；停止/继续/重试才 PATCH。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViralTopicWriteOverview } from '@/lib/live-mixcut/viral/topic-write';

const runLabels: Record<string, string> = {
  running: '写稿进行中', completed: '写稿完成', failed: '写稿失败', cancelled: '已停止',
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { message?: string }).message || '操作失败，请重试');
  return body as T;
}

export default function TopicWriteProgressPanel({ projectId, batchId, aiModelId, active, refreshNonce, onOpenReview }: {
  projectId: string; batchId: string; aiModelId: string; active: boolean; refreshNonce: number;
  onOpenReview: () => void;
}) {
  const [overview, setOverview] = useState<ViralTopicWriteOverview | null>(null);
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const baseUrl = `/api/live-mixcut/viral/topic-plan/write-runs?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readJson<ViralTopicWriteOverview>(await fetch(baseUrl, { cache: 'no-store', signal }));
    if (!signal?.aborted) setOverview(next);
    return next;
  }, [baseUrl]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await load(controller.signal);
        if (active && !controller.signal.aborted && next.run?.state === 'running') {
          timer = setTimeout(tick, 900);
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取写稿进度失败');
      }
    };
    void tick();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, active, refreshNonce]);

  async function act(kind: 'cancel' | 'continue' | 'retry_failed' | 'retry', copyIndex?: number) {
    if (!overview?.run || working.current) return;
    working.current = true;
    setAction(kind); setError(''); setNotice('');
    try {
      await readJson(await fetch(`/api/live-mixcut/viral/write-runs?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: kind, runId: overview.run.id, copyIndex, providerId: aiModelId }),
      }));
      await load().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : '写稿操作未完成，请重试');
      await load().catch(() => undefined);
    } finally {
      working.current = false;
      setAction('');
    }
  }

  const run = overview?.run;
  const counts = overview?.counts;
  if (!run || !counts) return null;
  const plans = overview.plans;
  const current = plans.find(plan => plan.state === 'writing' || plan.state === 'repairing');
  const remaining = counts.queued + counts.writing;
  const failed = plans.filter(plan => plan.state === 'failed');
  const running = run.state === 'running';

  return <section aria-label="按选题写稿进度" data-testid="topic-write-progress-panel"
    className="card mt-3 space-y-2 p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-ink">写稿进度 · {runLabels[run.state] ?? run.state}</h2>
      <div className="flex flex-wrap gap-2">
        {running && <button type="button" className="btn-secondary text-xs" data-testid="topic-progress-cancel"
          disabled={action === 'cancel'} onClick={() => void act('cancel')}>停止写稿</button>}
        {!running && counts.queued > 0 && <button type="button" className="btn-secondary text-xs" data-testid="topic-progress-continue"
          disabled={!!action || !aiModelId} onClick={() => void act('continue')}>继续写</button>}
        {failed.length > 0 && <button type="button" className="btn-secondary text-xs" data-testid="topic-progress-retry-failed"
          disabled={running || !!action || !aiModelId} onClick={() => void act('retry_failed')}>
          {action === 'retry_failed' ? '正在重试…' : `重试失败项（${failed.length}）`}
        </button>}
        {counts.plansReady > 0 && <button type="button" className="btn-secondary text-xs" data-testid="topic-progress-open-review"
          onClick={onOpenReview}>查看审脚本表</button>}
      </div>
    </div>
    <p data-testid="topic-progress-summary" className="text-xs leading-5 text-ink-secondary">
      成功 {counts.plansReady} · 失败 {counts.plansFailed} · 剩余 {remaining} · 共 {counts.plans} 条
      {overview.skippedPlanIds.length > 0 ? ` · 相同输入跳过 ${overview.skippedPlanIds.length} 条（未重复计费）` : ''}
      {' · '}预算：每条最多 {plans[0]?.maxCalls ?? 6} 次模型调用（首稿 + 最多一次局部修补）
    </p>
    <p data-testid="topic-progress-current" className="text-xs text-ink-secondary">
      当前项：{current ? `第 ${current.copyIndex} 条 · ${current.audienceName} · ${current.buyerQuestion}（${current.label}）` : running ? '准备中' : '无'}
    </p>
    <ol className="space-y-1" data-testid="topic-progress-plans">
      {plans.map(plan => <li key={plan.copyIndex} data-testid={`topic-progress-row-${plan.copyIndex}`}
        className={`rounded border px-2 py-1 text-xs ${plan.state === 'failed' ? 'border-fail/40 bg-fail/5' : 'border-hairline'}`}>
        <div className="flex flex-wrap items-center gap-2">
          <b className="text-ink">第 {plan.copyIndex} 条</b>
          <span className={plan.state === 'failed' ? 'text-fail' : plan.state === 'ready' ? 'text-ok' : 'text-ink-secondary'}>{plan.label}</span>
          <span className="text-ink-secondary">{plan.audienceName || '未绑定人群'} · {plan.buyerQuestion || '（无买家问题）'}</span>
          <span className="text-ink-tertiary">尝试 {plan.attempts} · 已用 {plan.callCount}/{plan.maxCalls} 次调用{plan.manualEdited ? ' · 人工修改' : ''}{plan.carried ? ' · 保留旧稿' : ''}</span>
          {plan.state === 'failed' && <button type="button" className="btn-secondary ml-auto text-xs"
            data-testid={`topic-progress-retry-${plan.copyIndex}`} disabled={running || !!action || !aiModelId}
            onClick={() => void act('retry', plan.copyIndex)}>重试这条</button>}
        </div>
        {plan.errorMessage && <p className="mt-1 break-words text-fail" data-testid={`topic-progress-error-${plan.copyIndex}`}>{plan.errorMessage}</p>}
      </li>)}
    </ol>
    {error && <p role="alert" className="break-words text-xs text-fail" data-testid="topic-progress-error">{error}</p>}
    {notice && <p role="status" className="text-xs text-ok">{notice}</p>}
  </section>;
}
