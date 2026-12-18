'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { readViralDraftReview } from '@/lib/live-mixcut/viral/copy-run';

type DraftView = ReturnType<typeof readViralDraftReview>;
export type WritingRequest = { previousId: string | null; pending: boolean; error?: string };
export type ViralDraftSelection = { runId: string; scriptIds: string[]; ready: boolean };
const labels = { ready: '已写好', queued: '排队中', writing: '正在写', failed: '写作失败', deleted: '已删除' };

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作未完成，请重试');
  return body;
}

export default function ViralDraftReview({ projectId, batchId, aiModelId, readOnly, writing, active, formId,
  onDraftState, onModelLock, onOpenSettings, onPrepare, confirmedReview }: {
  projectId: string; batchId: string; aiModelId: string; readOnly: boolean; active: boolean;
  writing: WritingRequest | null; formId: string; onDraftState: (draft: ViralDraftSelection | null) => void;
  onModelLock: (source: string, locked: boolean) => void;
  onOpenSettings: () => void; onPrepare: () => void; confirmedReview: ReactNode;
}) {
  const [view, setView] = useState<DraftView | null>(null);
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [currentId, setCurrentId] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<{ id: string; updatedAt: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const working = useRef(false);
  const query = new URLSearchParams({ projectId, batchId });
  const writeUrl = '/api/live-mixcut/viral/write-runs?' + query;
  const titleId = useId();
  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await read<DraftView>(await fetch(writeUrl + '&drafts=1', { cache: 'no-store', signal }));
    if (!signal?.aborted) setView(next);
    return next;
  }, [writeUrl]);
  const awaitingNew = !!writing && (view?.run?.id ?? null) === writing.previousId && (writing.pending || !!writing.error);
  const run = awaitingNew ? null : view?.run;
  const running = run?.state === 'running';
  const drafting = !!writing?.pending || !!(view?.run && !view.confirmed) || !!(awaitingNew && writing?.error);

  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await load(controller.signal);
        if (active && !controller.signal.aborted && (writing?.pending || next.run?.state === 'running' || action === 'continue' || action === 'retry')) {
          timer = setTimeout(tick, 900);
        }
      } catch (err) { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取脚本失败'); }
    };
    void tick();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, writing, revision, active, action, saving]);

  useEffect(() => {
    onModelLock('draft-review', running || !!action);
    return () => onModelLock('draft-review', false);
  }, [running, action, onModelLock]);

  const scripts = awaitingNew ? [] : view?.scripts ?? [];
  const current = scripts.find(row => row.id === currentId) ?? scripts.find(row => row.status === 'ready') ?? scripts[0];
  const editor = editing && current?.id === editing.id ? editing : null;
  const selectedIds = useMemo(() => awaitingNew ? [] : (view?.scripts ?? [])
    .filter(row => row.status === 'ready' && !excluded.has(row.id)).map(row => row.id), [view, awaitingNew, excluded]);
  const canEdit = !readOnly && !running && !writing?.pending && !action;
  const canProceed = selectedIds.length > 0 && canEdit && !editor;
  useEffect(() => {
    onDraftState(drafting ? { runId: run?.id ?? '', scriptIds: selectedIds, ready: canProceed } : null);
  }, [drafting, run?.id, selectedIds, canProceed, onDraftState]);

  async function writeAction(kind: 'cancel' | 'continue' | 'retry', copyIndex?: number) {
    if (!run || (working.current && kind !== 'cancel')) return;
    if (kind !== 'cancel') working.current = true;
    setAction(kind); setError('');
    try {
      await read(await fetch(writeUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: kind, runId: run.id, copyIndex, providerId: aiModelId }) }));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : '写作操作未完成'); }
    finally { if (kind !== 'cancel') working.current = false; setAction(''); }
  }

  async function saveDraft() {
    if (!editor || !run || !canEdit || working.current || !editor.text.trim()) return;
    working.current = true; setSaving(true); setError('');
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'edit_draft', runId: run.id, scriptId: editor.id,
          expectedUpdatedAt: editor.updatedAt, text: editor.text }),
      }));
      setView(next);
      setEditing(null);
    } catch (err) { setError(err instanceof Error ? err.message : '文案未保存，请重试'); }
    finally { working.current = false; setSaving(false); }
  }

  async function deleteDraft(scriptId: string) {
    if (!run || !canEdit || working.current) return;
    working.current = true; setAction('delete'); setError(''); setConfirmClear(false);
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'delete_draft', runId: run.id, scriptId }),
      }));
      setExcluded(prev => {
        if (!prev.has(scriptId)) return prev;
        const copy = new Set(prev);
        copy.delete(scriptId);
        return copy;
      });
      setView(next);
    } catch (err) { setError(err instanceof Error ? err.message : '脚本未删除，请重试'); }
    finally { working.current = false; setAction(''); }
  }

  async function clearDrafts() {
    if (!run || !canEdit || working.current) return;
    working.current = true; setAction('clear'); setError(''); setConfirmClear(false);
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'clear_drafts', runId: run.id }),
      }));
      setExcluded(new Set());
      setCurrentId('');
      setView(next);
    } catch (err) { setError(err instanceof Error ? err.message : '清空失败，请重试'); }
    finally { working.current = false; setAction(''); }
  }

  if (!view && !writing?.pending) return <div className="card p-5 text-sm">{error || '正在读取脚本…'}{error &&
    <button type="button" className="btn-secondary ml-3" onClick={() => setRevision(value => value + 1)}>重试</button>}</div>;
  if (!drafting) return confirmedReview;
  return <section aria-labelledby={titleId} className="card flex min-h-0 flex-1 flex-col overflow-auto md:overflow-hidden" data-testid="draft-review">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
      <div><h2 id={titleId} className="text-lg font-semibold text-ink">审脚本表</h2>
        <p role="status" className="mt-1 text-sm text-ink-secondary">{run?.message || (run ? '已写好 ' + run.counts.ready + ' / ' + run.counts.total + ' 条' : writing?.error ? '生成未开始' : '正在准备本批脚本…')}</p>
        {active && run && <p className="mt-1 text-xs leading-relaxed text-ink-secondary" data-testid="write-request-stats">
          上次实发 {run.stats.total} 次：首稿 {run.stats.drafts}、空稿重取 {run.stats.draftRefetches}、
          修补 {run.stats.repairs}、模板拆解 {run.stats.templateAnalyses}、卖点筛选 {run.stats.pointFilters}、
          网络重试 {run.stats.networkRetries}；准备缓存命中 {run.stats.templateCacheHits + run.stats.pointFilterCacheHits} 次。
        </p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {running && <button type="button" className="btn-secondary" disabled={action === 'cancel' || readOnly} onClick={() => void writeAction('cancel')}>停止</button>}
        {run && !running && run.counts.queued > 0 && <button type="button" className="btn-secondary" disabled={!!action || !!editor || readOnly || !aiModelId} onClick={() => void writeAction('continue')}>继续写</button>}
        {run && scripts.length > 0 && canEdit && !editor && (confirmClear ? <>
          <button type="button" className="btn-secondary text-fail" data-testid="draft-clear-confirm"
            onClick={() => void clearDrafts()}>确认清空全部</button>
          <button type="button" className="btn-secondary" onClick={() => setConfirmClear(false)}>取消</button>
        </> : <button type="button" className="btn-secondary" data-testid="draft-clear-all"
          onClick={() => setConfirmClear(true)}>清空全部</button>)}
        <button type="button" className="btn-secondary" disabled={!!action || !!editor} onClick={onPrepare}>返回准备脚本</button>
      </div>
    </header>
    {(error || writing?.error) && <p role="alert" className="mx-5 my-2 text-sm text-fail">{error || writing?.error}</p>}
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <ol aria-label="本批脚本" className="max-h-[25vh] shrink-0 overflow-y-auto border-b border-hairline md:max-h-none md:w-72 md:border-r md:border-b-0">
        {scripts.map(row => <li key={row.id} className={'flex items-start gap-3 border-b border-hairline px-4 py-3 ' + (row.id === current?.id ? 'bg-accent/5' : '')}>
          <input type="checkbox" aria-label={'选择第 ' + row.copyIndex + ' 条第 ' + (row.ordinal + 1) + ' 份'} className="mt-1"
            checked={row.status === 'ready' && !excluded.has(row.id)} disabled={row.status !== 'ready' || !!action || readOnly}
            onChange={event => { const checked = event.target.checked; setExcluded(prev => { const next = new Set(prev); if (checked) next.delete(row.id); else next.add(row.id); return next; }); }} />
          <button type="button" className="min-w-0 flex-1 text-left" aria-current={current?.id === row.id} disabled={!!editor}
            onClick={() => setCurrentId(row.id)}>
            <span className="flex flex-wrap items-baseline gap-2 text-xs text-ink-secondary">
              <b className="text-ink">第 {row.copyIndex} 条</b>
              {row.platform}{row.ordinal > 0 && ' · 第 ' + (row.ordinal + 1) + ' 份'}
              {row.status !== 'ready' && <span className={row.status === 'failed' ? 'text-fail' : 'text-ink-tertiary'}>{labels[row.status]}</span>}
            </span>
            <span className="mt-1 block truncate text-sm">{row.title || row.bodyText || labels[row.status]}</span>
          </button>
        </li>)}
      </ol>
      <article key={current?.id ?? 'waiting'} className="min-w-0 flex-1 overflow-y-auto p-5 md:px-9 md:py-7">
        {current ? <div className="max-w-[46rem]">
          <p className="text-xs text-ink-secondary">{current.platform} · 第 {current.copyIndex} 条 · {labels[current.status]}</p>
          {current.title && <h3 className="mt-3 text-xl font-semibold text-ink">{current.title}</h3>}
          {editor ? <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void saveDraft(); }}>
            <label className="block text-sm font-medium text-ink" htmlFor={`${titleId}-text`}>脚本文案</label>
            <textarea id={`${titleId}-text`} className="w-full rounded-lg border border-hairline bg-surface p-3 text-base leading-8 text-ink"
              rows={Math.max(6, Math.min(16, current.bodyText.split('\n').length + 2))} value={editor.text} autoFocus disabled={saving}
              onChange={event => setEditing({ ...editor, text: event.target.value })} />
            <div className="flex gap-2">
              <button type="submit" className="btn-primary" disabled={saving || !canEdit || !editor.text.trim()}>{saving ? '正在保存…' : '保存文案'}</button>
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => { setEditing(null); setError(''); }}>取消</button>
            </div>
          </form> : <p className="mt-4 whitespace-pre-wrap break-words text-base leading-8 text-ink" data-testid="draft-fulltext">{current.bodyText}</p>}
          {!editor && current.warnings.length > 0 && <ul className="mt-3 space-y-0.5 text-xs" data-testid="draft-warnings">
            {current.warnings.map((warning, index) => <li key={`${warning.code}-${index}`}
              className={warning.level === 'gray' ? 'text-ink-tertiary' : 'text-warn'}>
              {warning.message}
            </li>)}
          </ul>}
          {current.status === 'failed' && <p className="text-sm text-fail" data-testid="draft-error">{current.errorMessage}</p>}
          {!editor && <div className="mt-5 flex flex-wrap gap-2">
            {current.status === 'failed' && <button type="button" className="btn-secondary" disabled={running || !!action || readOnly || !aiModelId}
              onClick={() => void writeAction('retry', current.copyIndex)}>重试这一条</button>}
            {current.status === 'ready' && <button type="button" disabled={!canEdit} className="btn-secondary"
              onClick={() => { setError(''); setConfirmClear(false); setEditing({ id: current.id, updatedAt: current.updatedAt, text: current.bodyText }); }}>编辑脚本</button>}
            {current.status !== 'writing' && <button type="button" disabled={!canEdit} className="btn-secondary text-fail" data-testid="draft-delete"
              onClick={() => void deleteDraft(current.id)}>删除这条</button>}
          </div>}
        </div> : <p className="text-sm text-ink-secondary">{writing?.error ? '返回准备脚本后可以重新生成。'
          : running || writing?.pending ? '写好的脚本会在这里逐条出现。' : '当前没有脚本，返回准备脚本后可以重新生成。'}</p>}
      </article>
    </div>
    <form id={formId} onSubmit={event => {
      event.preventDefault();
      if (editor) setError('请先保存或取消当前改稿。');
      else if (canProceed) onOpenSettings();
    }} className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline px-5 py-3">
      <span className="text-sm font-medium">已选 {selectedIds.length} 份</span>
      <button type="submit" className="btn-primary ml-auto" disabled={!canProceed}>去生成设置</button>
    </form>
  </section>;
}
