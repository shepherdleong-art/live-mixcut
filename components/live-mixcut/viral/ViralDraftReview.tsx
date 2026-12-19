'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { readViralDraftReview } from '@/lib/live-mixcut/viral/copy-run';
import type { ViralTopicWriteOverview } from '@/lib/live-mixcut/viral/topic-write';

type DraftView = ReturnType<typeof readViralDraftReview>;
export type WritingRequest = { previousId: string | null; pending: boolean; error?: string };
export type ViralDraftSelection = { runId: string; scriptIds: string[]; updatedAtById: Record<string, string>; ready: boolean };
const labels = { ready: '已写好', queued: '排队中', writing: '正在写', failed: '写作失败', deleted: '已删除' };

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作未完成，请重试');
  return body;
}

function firstSentence(text: string): string {
  const first = String(text ?? '').split(/\n|[。！？!?]/).map(part => part.trim()).find(Boolean) ?? '';
  return first.slice(0, 48);
}

export default function ViralDraftReview({ projectId, batchId, aiModelId, readOnly, writing, active, formId,
  onDraftState, onModelLock, onOpenSettings, onPrepare, confirmedReview }: {
  projectId: string; batchId: string; aiModelId: string; readOnly: boolean; active: boolean;
  writing: WritingRequest | null; formId: string; onDraftState: (draft: ViralDraftSelection | null) => void;
  onModelLock: (source: string, locked: boolean) => void;
  onOpenSettings: () => void; onPrepare: () => void; confirmedReview: ReactNode;
}) {
  const [view, setView] = useState<DraftView | null>(null);
  const [topicOverview, setTopicOverview] = useState<ViralTopicWriteOverview | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [action, setAction] = useState('');
  const [currentId, setCurrentId] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<{ id: string; updatedAt: string; text: string; title: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const working = useRef(false);
  const loadedRunId = useRef<string | null>(null);
  const query = new URLSearchParams({ projectId, batchId });
  const writeUrl = '/api/live-mixcut/viral/write-runs?' + query;
  const topicUrl = '/api/live-mixcut/viral/topic-plan/write-runs?' + query;
  const titleId = useId();
  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await read<DraftView>(await fetch(writeUrl + '&drafts=1', { cache: 'no-store', signal }));
    if (!signal?.aborted) {
      if (next.run && loadedRunId.current !== next.run.id) {
        loadedRunId.current = next.run.id;
        setExcluded(new Set(next.savedDraftIds
          ? next.scripts.filter(row => !(row.id in next.savedDraftIds!)).map(row => row.id) : []));
      }
      setView(next);
    }
    if (next.source === 'topic-plan') {
      try {
        const overview = await read<ViralTopicWriteOverview>(await fetch(topicUrl, { cache: 'no-store', signal }));
        if (!signal?.aborted) setTopicOverview(overview);
      } catch { /* 进度/依据只是辅助，读不到不阻断审稿 */ }
    } else if (!signal?.aborted) setTopicOverview(null);
    return next;
  }, [writeUrl, topicUrl]);
  const awaitingNew = !!writing && (view?.run?.id ?? null) === writing.previousId && (writing.pending || !!writing.error);
  const run = awaitingNew ? null : view?.run;
  const running = run?.state === 'running';
  const drafting = !!writing?.pending || !!(view?.run && !view.confirmed) || !!(awaitingNew && writing?.error);

  useEffect(() => {
    // 切到生成设置后保持审稿人看到的修订，不能在隐藏页签静默换成另一窗口的改稿。
    if (saving || (!active && loadedRunId.current && !writing?.pending)) return;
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
  const emptySelected = useMemo(() => awaitingNew ? false : (view?.scripts ?? [])
    .some(row => row.status === 'ready' && !excluded.has(row.id) && (!row.bodyText.trim() || !row.title.trim())),
  [view, awaitingNew, excluded]);
  const canEdit = !readOnly && !running && !writing?.pending && !action;
  const canProceed = selectedIds.length > 0 && canEdit && !editor && !emptySelected;
  useEffect(() => {
    const chosen = new Set(selectedIds);
    const updatedAtById = Object.fromEntries((view?.scripts ?? []).filter(row => chosen.has(row.id)).map(row => [row.id, row.updatedAt]));
    onDraftState(drafting ? { runId: run?.id ?? '', scriptIds: selectedIds, updatedAtById, ready: canProceed } : null);
  }, [drafting, run?.id, selectedIds, view, canProceed, onDraftState]);

  async function writeAction(kind: 'cancel' | 'continue' | 'retry' | 'retry_failed', copyIndex?: number) {
    if (!run || (working.current && kind !== 'cancel')) return;
    if (kind !== 'cancel') working.current = true;
    setAction(kind); setError(''); setMessage('');
    try {
      await read(await fetch(writeUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: kind, runId: run.id, copyIndex, providerId: aiModelId }) }));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : '写作操作未完成'); }
    finally { if (kind !== 'cancel') working.current = false; setAction(''); }
  }

  async function rewriteDraft() {
    if (!run || !current || !canEdit || working.current || action) return;
    working.current = true; setAction('rewrite'); setError(''); setMessage('');
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'rewrite_draft', runId: run.id, scriptId: current.id,
          expectedUpdatedAt: current.updatedAt, providerId: aiModelId }),
      }));
      setView(next);
      setEditing(null);
      await load().catch(() => undefined);
      setMessage('已重写这一条；可点「撤销本次重写」恢复重写前刚保存的文本和标题。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重写失败，旧稿已保留');
      await load().catch(() => undefined);
    } finally { working.current = false; setAction(''); }
  }

  async function undoRewrite() {
    if (!run || !current || !canEdit || working.current || action) return;
    working.current = true; setAction('undo_rewrite'); setError(''); setMessage('');
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'undo_rewrite', runId: run.id, scriptId: current.id,
          expectedUpdatedAt: current.updatedAt }),
      }));
      setView(next);
      await load().catch(() => undefined);
      setMessage('已撤销本次重写，恢复重写前保存的文本和标题。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销失败，请刷新后再试');
      await load().catch(() => undefined);
    } finally { working.current = false; setAction(''); }
  }

  async function saveDraft() {
    if (!editor || !run || !canEdit || working.current) return;
    if (!editor.text.trim()) { setError('脚本文案不能为空，未保存，也不会送去生成设置。'); return; }
    if (!editor.title.trim()) { setError('脚本标题不能为空，未保存，也不会送去生成设置。'); return; }
    working.current = true; setSaving(true); setError(''); setMessage('');
    try {
      const next = await read<DraftView>(await fetch(writeUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'edit_draft', runId: run.id, scriptId: editor.id,
          expectedUpdatedAt: editor.updatedAt, text: editor.text, title: editor.title }),
      }));
      setView(next);
      setEditing(null);
      await load().catch(() => undefined);
      setMessage('已保存标题和文案；刷新或切页后仍保留，可勾选后去生成设置。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '文案未保存，请重试');
      // 保存失败/冲突时保持编辑态与当前输入，不把冲突稿送去生成设置。
    } finally { working.current = false; setSaving(false); }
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
  const isTopic = view?.source === 'topic-plan';
  // 工单 10 的整批「重试失败项」只属于按选题写稿；旧写稿继续用失败稿上的「重试这一条」。
  const failedCount = isTopic ? (topicOverview?.counts.plansFailed ?? run?.counts.failed ?? 0) : 0;
  const basisProgress = isTopic && current
    ? topicOverview?.plans.find(plan => plan.copyIndex === current.copyIndex)
      ?? topicOverview?.plans.find(plan => plan.planId && plan.planId === current.topicPlanId)
    : undefined;
  const basis = basisProgress?.snapshot?.plan;
  return <section aria-labelledby={titleId} className="card flex min-h-0 flex-1 flex-col overflow-auto md:overflow-hidden" data-testid="draft-review">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
      <div className="min-w-0"><h2 id={titleId} className="text-lg font-semibold text-ink">审脚本表</h2>
        <p role="status" className="mt-1 text-sm text-ink-secondary">{run?.message || (run ? '已写好 ' + run.counts.ready + ' / ' + run.counts.total + ' 条' : writing?.error ? '生成未开始' : '正在准备本批脚本…')}</p>
        {active && run && <p className="mt-1 text-xs leading-relaxed text-ink-secondary" data-testid="write-request-stats">
          上次实发 {run.stats.total} 次：首稿 {run.stats.drafts}、空稿重取 {run.stats.draftRefetches}、
          修补 {run.stats.repairs}、模板拆解 {run.stats.templateAnalyses}、卖点筛选 {run.stats.pointFilters}、
          网络重试 {run.stats.networkRetries}；准备缓存命中 {run.stats.templateCacheHits + run.stats.pointFilterCacheHits} 次。
        </p>}
        {isTopic && topicOverview && <div className="mt-2 rounded-lg border border-hairline bg-surface-subtle p-2 text-xs text-ink-secondary"
          data-testid="topic-write-progress">
          <p data-testid="topic-write-progress-summary">
            按选题写稿 · 成功 {topicOverview.counts.plansReady} · 失败 {topicOverview.counts.plansFailed}
            · 剩余 {topicOverview.counts.queued + topicOverview.counts.writing} · 共 {topicOverview.counts.plans} 条
            {topicOverview.skippedPlanIds.length ? ` · 相同输入跳过 ${topicOverview.skippedPlanIds.length} 条（不重复计费）` : ''}
            · 预算：每条最多 {topicOverview.plans[0]?.maxCalls ?? 6} 次模型调用（首稿＋最多一次局部修补）
          </p>
          <p data-testid="topic-write-progress-current">当前项：
            {(() => {
              const currentPlan = topicOverview.plans.find(plan => plan.state === 'writing' || plan.state === 'repairing');
              return currentPlan ? `第 ${currentPlan.copyIndex} 条 · ${currentPlan.audienceName} · ${currentPlan.buyerQuestion}（${currentPlan.label}）` : '无';
            })()}
          </p>
          <ol className="mt-1 max-h-24 space-y-0.5 overflow-y-auto" data-testid="topic-write-progress-plans">
            {topicOverview.plans.map(plan => <li key={plan.copyIndex} data-testid={`topic-review-progress-${plan.copyIndex}`}
              className={plan.state === 'failed' ? 'text-fail' : ''}>
              第 {plan.copyIndex} 条 {plan.audienceName} · {plan.label} · 尝试 {plan.attempts} · 已用 {plan.callCount}/{plan.maxCalls}
              {plan.manualEdited ? ' · 人工修改' : ''}{plan.carried ? ' · 保留旧稿' : ''}
              {plan.errorMessage ? ` · ${plan.errorMessage}` : ''}
            </li>)}
          </ol>
        </div>}
      </div>
      <div className="flex flex-wrap gap-2">
        {running && <button type="button" className="btn-secondary" disabled={action === 'cancel' || readOnly} onClick={() => void writeAction('cancel')}>停止</button>}
        {run && !running && run.counts.queued > 0 && <button type="button" className="btn-secondary" disabled={!!action || !!editor || readOnly || !aiModelId} onClick={() => void writeAction('continue')}>继续写</button>}
        {failedCount > 0 && <button type="button" className="btn-secondary" data-testid="draft-retry-failed"
          disabled={running || !!action || !!editor || readOnly || !aiModelId} onClick={() => void writeAction('retry_failed')}>
          {action === 'retry_failed' ? '正在重试…' : `重试失败项（${failedCount}）`}
        </button>}
        {run && scripts.length > 0 && canEdit && !editor && (confirmClear ? <>
          <button type="button" className="btn-secondary text-fail" data-testid="draft-clear-confirm"
            onClick={() => void clearDrafts()}>确认清空全部</button>
          <button type="button" className="btn-secondary" onClick={() => setConfirmClear(false)}>取消</button>
        </> : <button type="button" className="btn-secondary" data-testid="draft-clear-all"
          onClick={() => setConfirmClear(true)}>清空全部</button>)}
        <button type="button" className="btn-secondary" disabled={!!action || !!editor} onClick={onPrepare}>返回准备脚本</button>
      </div>
    </header>
    {(error || writing?.error) && <p role="alert" className="mx-5 my-2 text-sm text-fail" data-testid="draft-error-alert">{error || writing?.error}</p>}
    {message && <p role="status" className="mx-5 my-2 text-sm text-ok" data-testid="draft-review-message">{message}</p>}
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <ol aria-label="本批脚本" className="max-h-[25vh] shrink-0 overflow-y-auto border-b border-hairline md:max-h-none md:w-72 md:border-r md:border-b-0">
        {scripts.map(row => <li key={row.id} className={'flex items-start gap-3 border-b border-hairline px-4 py-3 ' + (row.id === current?.id ? 'bg-accent/5' : '')}>
          <input type="checkbox" aria-label={'选择第 ' + row.copyIndex + ' 条第 ' + (row.ordinal + 1) + ' 份'} className="mt-1"
            checked={row.status === 'ready' && !excluded.has(row.id)} disabled={row.status !== 'ready' || !!action || readOnly || !!editor}
            onChange={event => { const checked = event.target.checked; setExcluded(prev => { const next = new Set(prev); if (checked) next.delete(row.id); else next.add(row.id); return next; }); }} />
          <button type="button" className="min-w-0 flex-1 text-left" aria-current={current?.id === row.id} disabled={!!editor && !saving}
            onClick={() => setCurrentId(row.id)}>
            <span className="flex flex-wrap items-baseline gap-2 text-xs text-ink-secondary">
              <b className="text-ink">第 {row.copyIndex} 条</b>
              {row.platform}{row.ordinal > 0 && ' · 第 ' + (row.ordinal + 1) + ' 份'}
              {row.status !== 'ready' && <span className={row.status === 'failed' ? 'text-fail' : 'text-ink-tertiary'}>{labels[row.status]}</span>}
              {row.manualEdited && <span className="text-warn">人工修改</span>}
            </span>
            <span className="mt-1 block truncate text-sm">{row.title || labels[row.status]}</span>
            {!!row.bodyText.trim() && <span className="mt-0.5 block truncate text-xs text-ink-secondary" data-testid={`draft-first-sentence-${row.id}`}>{firstSentence(row.bodyText)}</span>}
          </button>
        </li>)}
      </ol>
      <article key={current?.id ?? 'waiting'} className="min-w-0 flex-1 overflow-y-auto p-5 md:px-9 md:py-7">
        {current ? <div className="max-w-[46rem]">
          <p className="text-xs text-ink-secondary">{current.platform} · 第 {current.copyIndex} 条 · {labels[current.status]}
            {current.manualEdited ? ' · 已人工修改' : ''}{current.attempts > 0 ? ` · 尝试 ${current.attempts}` : ''}</p>
          {editor ? <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void saveDraft(); }}>
            <div>
              <label className="block text-sm font-medium text-ink" htmlFor={`${titleId}-title`}>脚本标题</label>
              <input id={`${titleId}-title`} data-testid="draft-title-input" type="text"
                className="mt-1 w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-base font-semibold text-ink"
                value={editor.title} disabled={saving} autoFocus
                onChange={event => setEditing({ ...editor, title: event.target.value })} />
            </div>
            <div>
              <label className="block text-sm font-medium text-ink" htmlFor={`${titleId}-text`}>脚本文案</label>
              <textarea id={`${titleId}-text`} data-testid="draft-text-input" className="mt-1 w-full rounded-lg border border-hairline bg-surface p-3 text-base leading-8 text-ink"
                rows={Math.max(6, Math.min(16, editor.text.split('\n').length + 2))} value={editor.text} disabled={saving}
                onChange={event => setEditing({ ...editor, text: event.target.value })} />
            </div>
            {!editor.text.trim() && <p role="alert" className="text-xs text-fail" data-testid="draft-empty-error">脚本文案不能为空；空正文不能保存，也不能送去生成设置。</p>}
            <div className="flex gap-2">
              <button type="submit" className="btn-primary" data-testid="draft-save" disabled={saving || !canEdit || !editor.text.trim() || !editor.title.trim()}>{saving ? '正在保存…' : '保存文案'}</button>
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => { setEditing(null); setError(''); }}>取消</button>
            </div>
          </form> : <div>
            {current.title && <h3 className="mt-3 text-xl font-semibold text-ink" data-testid="draft-title">{current.title}</h3>}
            {current.status === 'ready' && <p className="mt-4 whitespace-pre-wrap break-words text-base leading-8 text-ink" data-testid="draft-fulltext">{current.bodyText}</p>}
            {current.status === 'ready' && (!current.bodyText.trim() || !current.title.trim()) && <p role="alert" className="mt-2 text-sm text-fail" data-testid="draft-empty-block">
              这条稿件的正文或标题为空：请先点「编辑脚本」补全并保存，空稿不会送去生成设置。
            </p>}
            {current.status === 'ready' && <p className="mt-1 text-xs text-ink-tertiary" data-testid="draft-char-count">正文 {current.bodyText.replace(/\s/g, '').length} 字符（含换行手动排版）；口播台词原声提示沿用既有规则</p>}
            {!editor && current.warnings.length > 0 && <ul className="mt-3 space-y-0.5 text-xs" data-testid="draft-warnings">
              {current.warnings.map((warning, index) => <li key={`${warning.code}-${index}`} data-testid={`draft-warning-${warning.code}`}
                className={warning.level === 'gray' ? 'text-ink-tertiary' : 'text-warn'}>
                {warning.message}
              </li>)}
            </ul>}
            {!editor && isTopic && basis && <details className="mt-4 rounded-lg border border-hairline bg-surface-subtle p-3 text-xs text-ink-secondary" data-testid="draft-topic-basis">
              <summary className="cursor-pointer select-none font-medium text-ink">选题依据（只读 · 本次写稿冻结快照）</summary>
              <dl className="mt-2 space-y-1 leading-5">
                <div><dt className="inline font-medium text-ink">目标人群：</dt><dd className="inline">{basis.audience.name} · {basis.audience.source === 'custom' ? '自定义人群（运营输入）' : basis.audience.source === 'operator_assigned' ? '运营指定（创作假设）' : 'AI 自动分配（创作假设）'}</dd></div>
                {basis.audience.hypothesisNote && <div data-testid="draft-basis-hypothesis"><dt className="inline font-medium text-ink">假设边界：</dt><dd className="inline">{basis.audience.hypothesisNote}</dd></div>}
                <div><dt className="inline font-medium text-ink">生活场景：</dt><dd className="inline">{basis.scene}</dd></div>
                <div><dt className="inline font-medium text-ink">具体痛点：</dt><dd className="inline">{basis.painPoint}</dd></div>
                <div><dt className="inline font-medium text-ink">买家问题：</dt><dd className="inline">{basis.buyerQuestion}</dd></div>
                <div><dt className="inline font-medium text-ink">切入角度：</dt><dd className="inline">{basis.angle}</dd></div>
                <div><dt className="inline font-medium text-ink">产品怎么解决：</dt><dd className="inline">{basis.howProductSolves}</dd></div>
                <div><dt className="inline font-medium text-ink">实际利益：</dt><dd className="inline">{basis.benefit}</dd></div>
                <div data-testid="draft-basis-primary"><dt className="inline font-medium text-ink">主卖点：</dt><dd className="inline">{basis.selectedFacts.find(fact => fact.factId === basis.primaryPointId)?.title ?? basis.primaryPointId}{basis.auxiliaryPointIds.length ? `；辅助卖点：${basis.auxiliaryPointIds.map(id => basis.selectedFacts.find(fact => fact.factId === id)?.title ?? id).join('、')}` : ''}</dd></div>
                <div data-testid="draft-basis-facts"><dt className="inline font-medium text-ink">选中事实（原文/限定/证据）：</dt><dd className="inline">
                  <ul className="mt-0.5 space-y-0.5">
                    {basis.selectedFacts.map(fact => <li key={fact.factId} data-testid={`draft-basis-fact-${fact.factId}`}>
                      {fact.title}：{fact.factText}（原文引用：{fact.evidenceQuote || '无'}；限定：{fact.limits.map(limit => limit.text).join('、') || '无'}；适用款：{fact.applicableModels.join('、') || '未限定'}；详情页图 {fact.evidenceRefs.map(ref => ref.tileRef ?? `#${ref.pageIndex + 1}`).join('、') || '未记录'}；卖点库 v{fact.libraryRevision}）
                    </li>)}
                  </ul>
                </dd></div>
                <div data-testid="draft-basis-candidates"><dt className="inline font-medium text-ink">候选实拍依据：</dt><dd className="inline">
                  {basis.candidates.length ? <span>有 {basis.candidates.length} 条候选实拍，生成后可在「检查成片」逐句核对。</span>
                    : <span>无已验证候选镜头；本稿只能按文字依据说明，不写成实拍演示。</span>}
                </dd></div>
                <div><dt className="inline font-medium text-ink">声音方式 / 模板 / 份数：</dt><dd className="inline">{basisProgress?.voiceMode || basis.voiceMode}{' · '}{basis.template.name}「{basis.template.title}」（结构：{basis.template.structureSummary || basis.template.structureText || '按模板参考'}）· 每稿 {basisProgress?.copies ?? 1} 份 · {basis.platform}</dd></div>
                <div><dt className="inline font-medium text-ink">风险/边界：</dt><dd className="inline">{basis.boundary.note}{basis.uncertainties.length ? `；不确定项：${basis.uncertainties.join('；')}` : ''}{basisProgress?.snapshot?.staleReasons?.length ? `；过期原因：${basisProgress.snapshot.staleReasons.join('；')}` : ''}</dd></div>
              </dl>
            </details>}
          </div>}
          {current.status === 'failed' && <p className="mt-3 text-sm text-fail" data-testid="draft-error">{current.errorMessage}</p>}
          {current.status !== 'ready' && current.status !== 'failed' && <p className="mt-3 text-sm text-ink-secondary" data-testid="draft-status-note">
            {current.status === 'writing' ? '这条正在写稿…完成后会在此出现全文。' : '这条还在排队等待写稿；可等当前批次完成或停止后「继续写」。'}
          </p>}
          {!editor && <div className="mt-5 flex flex-wrap gap-2">
            {current.status === 'failed' && <button type="button" className="btn-secondary" data-testid="draft-retry-one" disabled={running || !!action || readOnly || !aiModelId}
              onClick={() => void writeAction('retry', current.copyIndex)}>重试这一条</button>}
            {current.status === 'ready' && <button type="button" disabled={!canEdit} className="btn-secondary" data-testid="draft-edit"
              onClick={() => { setError(''); setMessage(''); setConfirmClear(false); setEditing({ id: current.id, updatedAt: current.updatedAt, text: current.bodyText, title: current.title }); }}>编辑脚本</button>}
            {current.status === 'ready' && isTopic && <button type="button" data-testid="draft-rewrite" disabled={!canEdit || !!action || !aiModelId}
              className="btn-secondary" onClick={() => void rewriteDraft()}>{action === 'rewrite' ? '正在重写…' : '重写本条'}</button>}
            {current.status === 'ready' && isTopic && current.canUndoRewrite && <button type="button" data-testid="draft-undo-rewrite"
              disabled={!canEdit || !!action} className="btn-secondary" onClick={() => void undoRewrite()}>
              {action === 'undo_rewrite' ? '正在撤销…' : '撤销本次重写'}
            </button>}
            {current.status !== 'writing' && <button type="button" disabled={!canEdit} className="btn-secondary text-fail" data-testid="draft-delete"
              onClick={() => void deleteDraft(current.id)}>删除这条</button>}
          </div>}
        </div> : <p className="text-sm text-ink-secondary">{writing?.error ? '返回准备脚本后可以重新生成。'
          : running || writing?.pending ? '写好的脚本会在这里逐条出现。' : '当前没有脚本，返回准备脚本后可以重新生成。'}</p>}
      </article>
    </div>
    <form id={formId} onSubmit={event => {
      event.preventDefault();
      if (editor) setError('请先保存或取消当前改稿，再进入生成设置。');
      else if (emptySelected) setError('有勾选的稿件正文或标题为空，请先补全并保存，不能送去生成设置。');
      else if (canProceed) onOpenSettings();
    }} className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline px-5 py-3">
      <span className="text-sm font-medium">已选 {selectedIds.length} 份</span>
      {emptySelected && <span role="status" className="text-xs text-fail" data-testid="draft-empty-selection-hint">有勾选稿件正文/标题为空，已阻止进入生成设置。</span>}
      <button type="submit" className="btn-primary ml-auto" data-testid="draft-to-settings" disabled={!canProceed}>去生成设置</button>
    </form>
  </section>;
}
