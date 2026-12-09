'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { readViralDraftReview } from '@/lib/live-mixcut/viral/copy-run';
import type { ViralReviewView } from '@/lib/live-mixcut/viral/review';
import type { FormulaScriptReviewView } from '@/lib/live-mixcut/formula/script-review';
import ScriptReviewTable from './ScriptReviewTable';

type DraftView = ReturnType<typeof readViralDraftReview>;
type Film = ViralReviewView['films'][number];
export type WritingRequest = { previousId: string | null; pending: boolean; error?: string };
const labels = { ready: '已写好', queued: '排队中', writing: '正在写', failed: '写作失败', deleted: '已删除' };
const filmKey = (row: { copyIndex: number; ordinal: number }) => row.copyIndex + '/' + row.ordinal;

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作未完成，请重试');
  return body;
}

export default function ViralDraftReview({ projectId, batchId, aiModelId, readOnly, writing, active, formId,
  onDraftState, onModelLock, onOpenSettings, onInputChanged, onPrepare, confirmedReview }: {
  projectId: string; batchId: string; aiModelId: string; readOnly: boolean; active: boolean;
  writing: WritingRequest | null; formId: string; onDraftState: (pending: boolean) => void;
  onModelLock: (source: string, locked: boolean) => void;
  onOpenSettings: () => void; onInputChanged: () => Promise<void>; onPrepare: () => void; confirmedReview: ReactNode;
}) {
  const [view, setView] = useState<DraftView | null>(null);
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [currentId, setCurrentId] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [selectionPending, setSelectionPending] = useState(false);
  const [shortfall, setShortfall] = useState<Film[]>([]);
  const [revision, setRevision] = useState(0);
  const working = useRef(false);
  const query = new URLSearchParams({ projectId, batchId });
  const writeUrl = '/api/live-mixcut/viral/write-runs?' + query;
  const reviewUrl = '/api/live-mixcut/viral/review?' + query;
  const formReviewUrl = '/api/live-mixcut/batches/' + encodeURIComponent(batchId) + '/formula/script-review?projectId=' + encodeURIComponent(projectId);
  const titleId = useId();
  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await read<DraftView>(await fetch(writeUrl + '&drafts=1', { cache: 'no-store', signal }));
    if (!signal?.aborted) setView(next);
    return next;
  }, [writeUrl]);
  const awaitingNew = !!writing && (view?.run?.id ?? null) === writing.previousId && (writing.pending || !!writing.error);
  const run = awaitingNew ? null : view?.run;
  const running = run?.state === 'running';
  const drafting = selectionPending || !!writing?.pending || !!(view?.run && !view.confirmed) || !!(awaitingNew && writing?.error);

  useEffect(() => {
    if (action === 'schedule' || action === 'handoff' || selectionPending) return;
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
  }, [load, writing, revision, active, action, selectionPending]);

  useEffect(() => { onDraftState(drafting); }, [drafting, onDraftState]);
  useEffect(() => {
    onModelLock('draft-review', running || !!action);
    return () => onModelLock('draft-review', false);
  }, [running, action, onModelLock]);

  const scripts = awaitingNew ? [] : view?.scripts ?? [];
  const current = scripts.find(row => row.id === currentId) ?? scripts.find(row => row.status === 'ready') ?? scripts[0];
  const selected = scripts.filter(row => row.status === 'ready' && !excluded.has(row.id));
  const canProceed = selected.length > 0 && !readOnly && !running && !writing?.pending && !action;
  const skipped = shortfall.filter(film => selected.some(row => filmKey(row) === filmKey(film)));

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

  async function proceed(edit: boolean) {
    if (!canProceed || !run || working.current) return;
    working.current = true; setAction('handoff'); setError('');
    try {
      let review = await read<ViralReviewView>(await fetch(reviewUrl, { cache: 'no-store' }));
      if (review.runId !== run.id) throw new Error('写作批次已更新，请重新打开审脚本表。');
      if (review.canSchedule) {
        if (!aiModelId) throw new Error('请先选择 AI 模型，以便为脚本匹配镜头。');
        setAction('schedule');
        review = await read<ViralReviewView>(await fetch(reviewUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerId: aiModelId, runId: run.id }) }));
      }
      if (edit) { setAdvanced(true); return; }
      const planned = review.films.filter(film => film.status === 'planned');
      const selectedKeys = new Set(selected.map(filmKey));
      const missing = review.films.filter(film => film.status === 'skipped' && selectedKeys.has(filmKey(film)));
      const available = planned.filter(film => selectedKeys.has(filmKey(film)));
      if (!available.length || missing.some(film => !skipped.some(previous => previous.id === film.id))) {
        setShortfall(missing);
        if (!available.length) setError('所选脚本都缺少合适的镜头。请调整选择，或返回准备素材补充镜头。');
        return;
      }
      const result = await read<{ confirmation: { sessionId: string } }>(await fetch(
        '/api/live-mixcut/viral/review/confirm?' + query + '&runId=' + encodeURIComponent(run.id), { method: 'POST' }));
      if (available.length !== planned.length || selectionPending) {
        setSelectionPending(true);
        const saved = await read<FormulaScriptReviewView>(await fetch(formReviewUrl, { cache: 'no-store' }));
        if (saved.scriptsSessionId !== result.confirmation.sessionId || saved.scripts.length !== planned.length) {
          throw new Error('脚本表已更新，请重新核对选择。');
        }
        const approvedNumbers = new Set(planned.flatMap((film, i) => selectedKeys.has(filmKey(film)) ? [String(i + 1)] : []));
        await read(await fetch(formReviewUrl, { method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedInputRevision: saved.inputRevision, expectedSettingsRevision: saved.settingsRevision,
            scriptsSessionId: saved.scriptsSessionId, items: saved.scripts.filter(row => approvedNumbers.has(row.scriptNumber)).map(row => ({ key: row.key, copies: 1 })) }) }));
      }
      await onInputChanged();
      await load();
      setSelectionPending(false);
      onOpenSettings();
    } catch (err) { setError(err instanceof Error ? err.message : '脚本交接失败，请重试'); }
    finally { working.current = false; setAction(''); }
  }

  if (!view && !writing?.pending) return <div className="card p-5 text-sm">{error || '正在读取脚本…'}{error &&
    <button type="button" className="btn-secondary ml-3" onClick={() => setRevision(value => value + 1)}>重试</button>}</div>;
  if (!drafting) return confirmedReview;
  if (advanced) return <div className="min-h-0 flex-1 space-y-3 overflow-auto">
    <form id={formId} onSubmit={event => { event.preventDefault(); setAdvanced(false); setRevision(value => value + 1); }}>
      <button type="submit" className="btn-secondary">返回审稿</button>
    </form>
    <ScriptReviewTable projectId={projectId} batchId={batchId} aiModelId={aiModelId} readOnly={readOnly}
      onModelLock={onModelLock} onInputChanged={async () => { await onInputChanged(); await load(); setAdvanced(false); }} embeddedEditor />
  </div>;

  return <section aria-labelledby={titleId} className="card flex min-h-0 flex-1 flex-col overflow-auto md:overflow-hidden" data-testid="draft-review">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
      <div><h2 id={titleId} className="text-lg font-semibold text-ink">审脚本表</h2>
        <p role="status" className="mt-1 text-sm text-ink-secondary">{run?.message || (run ? '已写好 ' + run.counts.ready + ' / ' + run.counts.total + ' 条' : writing?.error ? '生成未开始' : '正在准备本批脚本…')}</p>
      </div>
      <div className="flex gap-2">
        {running && <button type="button" className="btn-secondary" disabled={action === 'cancel' || readOnly} onClick={() => void writeAction('cancel')}>停止</button>}
        {run && !running && run.counts.queued > 0 && <button type="button" className="btn-secondary" disabled={!!action || readOnly || !aiModelId} onClick={() => void writeAction('continue')}>继续写</button>}
        <button type="button" className="btn-secondary" disabled={!!action} onClick={onPrepare}>返回准备脚本</button>
      </div>
    </header>
    {(error || writing?.error) && <p role="alert" className="mx-5 my-2 text-sm text-fail">{error || writing?.error}</p>}
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <ol aria-label="本批脚本" className="max-h-[25vh] shrink-0 overflow-y-auto border-b border-hairline md:max-h-none md:w-72 md:border-r md:border-b-0">
        {scripts.map(row => <li key={row.id} className={'flex items-start gap-3 border-b border-hairline px-4 py-3 ' + (row.id === current?.id ? 'bg-accent/5' : '')}>
          <input type="checkbox" aria-label={'选择第 ' + row.copyIndex + ' 条第 ' + (row.ordinal + 1) + ' 份'} className="mt-1"
            checked={row.status === 'ready' && !excluded.has(row.id)} disabled={row.status !== 'ready' || !!action || readOnly}
            onChange={event => { const checked = event.target.checked; setExcluded(prev => { const next = new Set(prev); if (checked) next.delete(row.id); else next.add(row.id); return next; }); }} />
          <button type="button" className="min-w-0 flex-1 text-left" aria-current={current?.id === row.id}
            onClick={() => setCurrentId(row.id)}>
            <span className="flex flex-wrap items-baseline gap-2 text-xs text-ink-secondary"><b className="text-ink">第 {row.copyIndex} 条</b>{row.platform}{row.ordinal > 0 && ' · 第 ' + (row.ordinal + 1) + ' 份'}</span>
            <span className="mt-1 block truncate text-sm">{row.title || row.bodyText || labels[row.status]}</span>
          </button>
        </li>)}
      </ol>
      <article key={current?.id ?? 'waiting'} className="min-w-0 flex-1 overflow-y-auto p-5 md:px-9 md:py-7">
        {current ? <div className="max-w-[46rem]">
          <p className="text-xs text-ink-secondary">{current.platform} · 第 {current.copyIndex} 条 · {labels[current.status]}</p>
          {current.title && <h3 className="mt-3 text-xl font-semibold text-ink">{current.title}</h3>}
          {current.status === 'ready' && current.warnings.length > 0 && <ul className="mt-3 space-y-1 text-xs"
            aria-label="审脚本提醒" data-testid="draft-warnings">
            {current.warnings.map((warning, index) => <li key={`${warning.code}-${index}`}
              className={warning.level === 'gray' ? 'text-ink-tertiary' : 'text-warn'}>
              {warning.level === 'gray' ? '灰' : '黄'}：{warning.message}
            </li>)}
          </ul>}
          <p className="mt-4 whitespace-pre-wrap break-words text-base leading-8 text-ink" data-testid="draft-fulltext">{current.bodyText}</p>
          {current.status === 'failed' && <><p className="text-sm text-fail" data-testid="draft-error">{current.errorMessage}</p>
            <button type="button" className="btn-secondary mt-3" disabled={running || !!action || readOnly || !aiModelId} onClick={() => void writeAction('retry', current.copyIndex)}>重试这一条</button></>}
          {current.status === 'ready' && <button type="button" disabled={!canProceed} className="btn-secondary mt-5" onClick={() => void proceed(true)}>编辑脚本</button>}
        </div> : <p className="text-sm text-ink-secondary">{writing?.error ? '返回准备脚本后可以重新生成。' : '写好的脚本会在这里逐条出现。'}</p>}
      </article>
    </div>
    {skipped.length > 0 && <div className="max-h-32 overflow-auto border-t border-hairline px-5 py-2 text-sm text-warn">
      {skipped.map(film => <p key={film.id}>第 {film.copyIndex} 条第 {film.copy} 份 · {film.skipReason}</p>)}
    </div>}
    <form id={formId} onSubmit={event => { event.preventDefault(); void proceed(false); }} className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline px-5 py-3">
      <span className="text-sm font-medium">已选 {selected.length} 份</span>
      <span className="text-xs text-ink-secondary">自动配镜，每条文案最多调用一次排序模型</span>
      <button type="submit" className="btn-primary ml-auto" disabled={!canProceed || skipped.length >= selected.length}>
        {action === 'schedule' ? '正在自动配镜…' : action === 'handoff' ? '正在确认脚本…' : skipped.length ? '用可生成的脚本继续' : '去生成设置'}
      </button>
    </form>
  </section>;
}
