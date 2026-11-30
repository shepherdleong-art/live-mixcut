'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PreviewProxyItemView, PreviewProxyStatus, PreviewProxyView } from '@/lib/live-mixcut/preview-proxy/store';

const STATUS_LABELS: Record<PreviewProxyStatus, string> = {
  pending: '待处理',
  generating: '生成中',
  ready: '可用',
  not_needed: '可直接使用原片',
  failed: '失败',
};

const STATUS_ORDER: PreviewProxyStatus[] = ['generating', 'pending', 'failed', 'ready', 'not_needed'];

function statusText(item: PreviewProxyItemView): string {
  if (item.status === 'failed' && item.failureReason) return `${STATUS_LABELS.failed}：${item.failureReason}`;
  if (item.status === 'ready' && !item.originalOnline) return '可用 · 原片离线，正在使用代理';
  if (item.status === 'not_needed' && !item.originalOnline) return '原片离线';
  if (item.status === 'generating' && item.progressPercent != null) return `生成中 ${item.progressPercent}%`;
  return STATUS_LABELS[item.status];
}

function sizeText(item: PreviewProxyItemView): string {
  return item.width && item.height ? `${item.width} × ${item.height}` : '—';
}

async function readJson(response: Response): Promise<PreviewProxyView> {
  const body = await response.json() as PreviewProxyView & { message?: string };
  if (!response.ok) throw new Error(body.message || '预览代理设置未保存，请重试');
  return body;
}

export default function PreviewProxyDialog({
  projectId,
  batchId,
  firstRun,
  readOnly = false,
  onClose,
  onChanged,
}: {
  projectId: string;
  batchId: string;
  /** 首次导入后的自动弹窗：只给「开启 / 暂时跳过」，不需要额外关闭按钮。 */
  firstRun: boolean;
  readOnly?: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<PreviewProxyView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`;

  const viewVersion = useRef(0);
  const load = useCallback(async (signal: AbortSignal) => {
    const version = viewVersion.current;
    const next = await readJson(await fetch(url, { cache: 'no-store', signal }));
    if (!signal.aborted && version === viewVersion.current) setView(next);
    return next;
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    // 首屏读取放到微任务里，避免在 effect 体内同步写状态。
    void Promise.resolve()
      .then(() => load(controller.signal))
      .catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败');
      });
    return () => controller.abort();
  }, [load]);

  const shouldPoll = view?.items.some(item => item.status === 'generating'
    || (item.status === 'pending' && (view.mode === 'enabled' || item.updatedAt !== null)));
  useEffect(() => {
    if (busy || !shouldPoll) return;
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try { await load(controller.signal); } catch { /* 暂时读取失败，下一轮重试。 */ }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 1_500);
    };
    timer = window.setTimeout(refresh, 1_500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [busy, shouldPoll, load]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ) ?? [])].filter(element => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', keydown);
      previousFocus?.focus();
    };
  }, [busy, onClose]);

  async function act(action: 'set-mode' | 'generate' | 'retry' | 'prioritize', payload: Record<string, unknown>) {
    if (busy) return;
    viewVersion.current += 1;
    setBusy(true);
    setError('');
    try {
      const next = await readJson(await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      }));
      setView(next);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const items = [...(view?.items ?? [])].sort((left, right) =>
    STATUS_ORDER.indexOf(left.status) - STATUS_ORDER.indexOf(right.status));
  const mode = view?.mode ?? null;
  const counts = view?.counts;
  const firstRunOpen = firstRun && mode === null;
  const editable = !readOnly && Boolean(view?.editable);
  const loading = !view && !error;
  const progressItems = mode === 'enabled' ? items : items.filter(item => item.updatedAt !== null);
  const processed = progressItems.filter(item => item.status !== 'pending' && item.status !== 'generating').length;

  return <div className="fixed inset-0 z-[86] flex items-center justify-center bg-black/50 p-3"
    onPointerDown={event => { if (!busy && !firstRunOpen && event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="preview-proxy-title"
      aria-busy={busy || loading} tabIndex={-1}
      className="max-h-[min(820px,calc(100dvh-24px))] w-full max-w-3xl overflow-auto rounded-xl border border-hairline bg-surface shadow-2xl">
      <div className="sticky top-0 z-10 flex items-start gap-3 border-b border-hairline bg-surface p-4">
        <div className="min-w-0 flex-1">
          <h2 id="preview-proxy-title" className="text-base font-semibold text-ink">预览代理</h2>
          <p className="mt-1 text-xs leading-5 text-ink-secondary">
            开启后，工作台在后台为需要的素材准备 720p H.264 预览代理。
            原路径登记的素材，代理保存在原片文件夹的 <code>proxy</code> 子目录。网页上传或托管复制的素材，代理保存在工作台数据目录中托管副本旁的 <code>proxy</code> 子目录。
            关闭窗口后队列继续运行，正式生成仍读取原片。
          </p>
        </div>
        <button ref={closeRef} type="button" className="btn-secondary" disabled={busy}
          aria-label="关闭预览代理窗口" onClick={onClose}>关闭</button>
      </div>

      <div className="space-y-4 p-4">
        {firstRunOpen ? <>
          <p className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm leading-6 text-ink-secondary">
            本批次首次导入已完成。现在开启代理，工作台会在后台准备素材；也可以暂时跳过，之后从素材页重新打开。
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={busy || readOnly}
              data-testid="preview-proxy-enable" onClick={() => void act('set-mode', { mode: 'enabled' })}>
              开启 720p H.264 代理
            </button>
            <button type="button" className="btn-secondary" disabled={busy || readOnly}
              data-testid="preview-proxy-skip" onClick={() => void act('set-mode', { mode: 'skipped' })}>
              暂时跳过
            </button>
          </div>
        </> : !view ? (loading && <div className="space-y-2" role="status">
          <p className="text-sm text-ink-secondary">正在读取预览代理状态…</p>
          <progress className="block h-2 w-full accent-accent" aria-label="正在读取预览代理状态" />
        </div>) : <>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface-subtle p-3">
            <span className="text-sm text-ink">
              {mode === 'enabled' ? '本批次已开启后台代理' : mode === 'skipped' ? '本批次已跳过批量代理' : '本批次还没有选择'}
            </span>
            {mode !== 'enabled' && <button type="button" className="btn-primary" disabled={busy || !editable}
              data-testid="preview-proxy-enable" onClick={() => void act('set-mode', { mode: 'enabled' })}>
              开启 720p H.264 代理
            </button>}
            {mode === 'enabled' && <button type="button" className="btn-secondary" disabled={busy || !editable}
              data-testid="preview-proxy-skip" onClick={() => void act('set-mode', { mode: 'skipped' })}>
              暂时跳过
            </button>}
            {counts && <span className="ml-auto text-xs text-ink-secondary">
              可用 {counts.ready} · 可直接用原片 {counts.not_needed} · 待处理 {counts.pending} · 生成中 {counts.generating} · 失败 {counts.failed}
            </span>}
          </div>
          {progressItems.length > 0 && <div className="space-y-2">
            <p className="flex justify-between gap-2 text-xs text-ink-secondary">
              <span>已处理 {processed} / {progressItems.length} 条</span>
              <span className="tabular-nums">{Math.floor(processed * 100 / progressItems.length)}%</span>
            </p>
            <progress className="block h-2 w-full accent-accent" aria-label="批次预览代理进度"
              value={processed} max={progressItems.length} />
          </div>}
          {mode === 'skipped' && <p className="text-xs leading-5 text-ink-secondary">
            批量代理已跳过。仍可在下面为单条素材生成代理，或随时开启批量准备。
          </p>}
          {!editable && <p className="text-xs text-warn">当前批次只能查看代理状态。</p>}
          {items.length === 0 ? <p className="text-sm text-ink-secondary">还没有需要预览代理的素材。</p>
            : <ul className="space-y-2" data-testid="preview-proxy-list">
              {items.map(item => <li key={item.assetId} className="rounded-lg border border-hairline p-3"
                data-testid="preview-proxy-item" data-status={item.status}>
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="break-all text-sm text-ink">
                      {item.logicalCodes[0] ? `${item.logicalCodes[0]} · ` : ''}{item.assetName}
                      {item.priority && item.status === 'pending' && <span className="ml-2 text-xs text-accent">优先处理</span>}
                    </p>
                    <p className="mt-1 break-all text-xs leading-5 text-ink-secondary">{statusText(item)}</p>
                    {item.status === 'generating' && <progress className="mb-1 block h-1.5 w-full accent-accent"
                      aria-label={`${item.assetName} 生成进度`} value={item.progressPercent ?? undefined} max={100} />}
                    <p className="text-xs text-ink-tertiary">
                      {sizeText(item)}
                      {item.proxyFileName ? ` · ${item.proxyFileName}` : ''}
                      {!item.originalOnline && item.proxyReadable ? ' · 正在使用代理 · 原片离线' : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {item.status === 'failed' && <button type="button" className="btn-secondary text-xs"
                      disabled={busy || !editable} data-testid="preview-proxy-retry"
                      onClick={() => void act('retry', { assetId: item.assetId })}>重试</button>}
                    {(item.status === 'pending' || item.status === 'not_needed') && mode !== 'enabled'
                      && <button type="button" className="btn-secondary text-xs" disabled={busy || !editable}
                        data-testid="preview-proxy-generate"
                        onClick={() => void act('generate', { assetId: item.assetId })}>生成代理</button>}
                    {item.status === 'pending' && !item.priority && <button type="button" className="btn-secondary text-xs"
                      disabled={busy || !editable} onClick={() => void act('prioritize', { assetId: item.assetId })}>
                      优先处理
                    </button>}
                  </div>
                </div>
              </li>)}
            </ul>}
        </>}
        {error && <p role="alert" className="rounded-lg border border-fail/30 bg-fail/5 p-3 text-sm text-fail">{error}</p>}
        {view?.lastFailure && <p role="status" className="text-xs text-ink-secondary">
          最近失败：{view.lastFailure.reason}。修复后可在对应素材上单条重试。
        </p>}
      </div>
    </div>
  </div>;
}
