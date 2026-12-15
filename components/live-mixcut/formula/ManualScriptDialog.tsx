'use client';

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { FormulaScriptAppendReceipt } from '@/lib/live-mixcut/formula/script-append';
import {
  MANUAL_SCRIPT_MAX_ROWS,
  fillBlankManualSlots,
  isManualScriptBlank,
  manualScriptStatus,
  parseTwoColumnScripts,
  resizeManualDrafts,
  type ManualScriptDraftRow,
  type ManualScriptStatus,
  type TwoColumnScriptInput,
} from '@/lib/live-mixcut/formula/manual-script-draft';

const STATUS_LABELS: Record<ManualScriptStatus, string> = {
  blank: '空白',
  missing_title: '缺标题',
  missing_body: '缺文案',
  complete: '已填',
};

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function trapFocus(dialog: HTMLElement | null, event: KeyboardEvent | ReactKeyboardEvent) {
  if (!dialog || event.key !== 'Tab') return;
  const focusable = [...dialog.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )].filter(element => element.getClientRects().length > 0);
  if (!focusable.length) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusable[0]!;
  const last = focusable.at(-1)!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelRefCallback = useRef(onCancel);

  useEffect(() => {
    cancelRefCallback.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelRefCallback.current();
        return;
      }
      if (event.key === 'Tab') trapFocus(dialogRef.current, event);
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', keydown);
      previousFocus?.focus();
    };
  }, []);

  return <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-4"
    onPointerDown={event => { if (event.target === event.currentTarget) cancelRefCallback.current(); }}>
    <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="manual-confirm-title"
      aria-describedby="manual-confirm-description" tabIndex={-1}
      className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-5 shadow-2xl">
      <h2 id="manual-confirm-title" className="text-base font-semibold text-ink">{title}</h2>
      <p id="manual-confirm-description" className="mt-2 text-sm leading-6 text-ink-secondary">{description}</p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button ref={cancelRef} type="button" className="btn-secondary" onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className="btn-danger" data-testid="manual-confirm-action" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>;
}

function PasteDialog({
  rows,
  onApply,
  onClose,
}: {
  rows: readonly ManualScriptDraftRow[];
  onApply: (parsed: TwoColumnScriptInput[]) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  const [raw, setRaw] = useState('');
  const [skipHeader, setSkipHeader] = useState(false);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => textareaRef.current?.focus(), 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key === 'Tab') trapFocus(dialogRef.current, event);
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', keydown);
      previousFocus?.focus();
    };
  }, []);

  let parsed: TwoColumnScriptInput[] = [];
  let parseError = '';
  if (raw.trim()) {
    try {
      parsed = parseTwoColumnScripts(raw, { skipHeader });
    } catch (error) {
      parseError = error instanceof Error ? error.message : '两列格式有误，请重新复制。';
    }
  }
  const blankSlots = rows.filter(isManualScriptBlank).length;
  const addedRows = Math.max(0, parsed.length - blankSlots);
  const limitError = !parseError && parsed.length > 0 && rows.length + addedRows > MANUAL_SCRIPT_MAX_ROWS
    ? `填入后合计超过 ${MANUAL_SCRIPT_MAX_ROWS.toLocaleString('en-US')} 条上限，请分批添加或减少本次条数。`
    : '';
  const errorMessage = parseError || limitError;
  const canFill = !errorMessage && parsed.length > 0;
  const resultText = errorMessage
    || (parsed.length
      ? `识别到 ${parsed.length} 条，首条标题为「${parsed[0]!.title.slice(0, 35) || '缺标题'}」`
      : '等待粘贴两列内容');

  return <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/45 p-3"
    onPointerDown={event => { if (event.target === event.currentTarget) closeRef.current(); }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="manual-paste-title" tabIndex={-1}
      className="flex w-[min(680px,calc(100vw-16px))] flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-2xl">
      <header className="flex items-center gap-2 border-b border-hairline p-4">
        <h2 id="manual-paste-title" className="text-base font-semibold text-ink">批量粘贴两列</h2>
      </header>
      <div className="space-y-3 p-4">
        <p className="text-sm leading-6 text-ink-secondary">在 Excel 里选中相邻的「标题」「文案」两列，复制后粘贴到下方。</p>
        <textarea ref={textareaRef} aria-label="两列内容" value={raw}
          onChange={event => setRaw(event.target.value)}
          placeholder="每行一篇，标题在左，文案在右。"
          rows={10}
          className="min-h-40 w-full resize-y whitespace-pre rounded-xl border border-hairline bg-surface px-3 py-2 font-mono text-sm leading-6 text-ink" />
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={skipHeader} onChange={event => setSkipHeader(event.target.checked)} />
          第一行是表头，跳过这一行
        </label>
        <p className="text-xs leading-5 text-ink-tertiary">先填入空白稿位，不够时自动增加。已填写的稿件会保留。</p>
        <p role="status" aria-live="polite" data-testid="manual-paste-result"
          className={`text-sm ${errorMessage ? 'text-warn' : 'text-ink-secondary'}`}>{resultText}</p>
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline p-3">
        <button type="button" className="btn-secondary" data-testid="manual-paste-back" onClick={onClose}>返回</button>
        <button type="button" className="btn-primary" data-testid="manual-paste-fill" disabled={!canFill}
          onClick={() => { if (canFill) onApply(parsed); }}>
          填入草稿
        </button>
      </footer>
    </div>
  </div>;
}

type PendingConfirm =
  | { kind: 'remove'; index: number }
  | { kind: 'discard' }
  | null;

export default function ManualScriptDialog({
  projectId,
  batchId,
  expectedRevision,
  readOnly,
  onRefreshRevision,
  onCancel,
  onAppended,
}: {
  projectId: string;
  batchId: string;
  expectedRevision: number;
  readOnly: boolean;
  onRefreshRevision: () => Promise<number>;
  onCancel: () => void;
  onAppended: (receipt: FormulaScriptAppendReceipt) => void | Promise<void>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nextKeyRef = useRef(1);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const attemptRef = useRef<{ payloadKey: string; requestId: string } | null>(null);
  const revisionRef = useRef(expectedRevision);
  const createBlank = useCallback((): ManualScriptDraftRow => ({
    key: `manual-${++nextKeyRef.current}`,
    title: '',
    bodyText: '',
  }), []);
  const [rows, setRows] = useState<ManualScriptDraftRow[]>(() => [{ key: 'manual-1', title: '', bodyText: '' }]);
  const rowsRef = useRef(rows);
  const [active, setActive] = useState(0);
  const [quantityInput, setQuantityInput] = useState('1');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);
  const [formError, setFormError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [info, setInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    revisionRef.current = expectedRevision;
  }, [expectedRevision]);

  useEffect(() => {
    mountedRef.current = true;
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => titleRef.current?.focus(), 0);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);

  useEffect(() => {
    if (pasteOpen || confirm) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (submittingRef.current) return;
        event.preventDefault();
        if (rowsRef.current.some(row => !isManualScriptBlank(row))) setConfirm({ kind: 'discard' });
        else onCancel();
        return;
      }
      if (event.key === 'Tab') trapFocus(dialogRef.current, event);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [pasteOpen, confirm, onCancel]);

  const statuses = rows.map(manualScriptStatus);
  const completeCount = statuses.filter(status => status === 'complete').length;
  const incompleteCount = statuses.filter(status => status === 'missing_title' || status === 'missing_body').length;
  const blankCount = rows.length - completeCount - incompleteCount;
  const nonEmptyCount = completeCount + incompleteCount;
  const safeActive = Math.min(active, Math.max(0, rows.length - 1));
  const activeRow = rows[safeActive] ?? { key: 'empty', title: '', bodyText: '' };
  const activeStatus = manualScriptStatus(activeRow);
  const summary = `已填 ${completeCount} / ${rows.length} 条`
    + (incompleteCount ? `　待补 ${incompleteCount} 条` : '')
    + (blankCount ? `　空白 ${blankCount} 条` : '');
  const canSubmit = completeCount > 0 && incompleteCount === 0 && !submitting && !readOnly;

  const activate = useCallback((index: number, options: { focusEditor?: boolean; focusList?: boolean } = {}) => {
    if (submittingRef.current) return;
    const bounded = Math.max(0, Math.min(index, rowsRef.current.length - 1));
    setActive(bounded);
    window.requestAnimationFrame(() => {
      const listItem = listRef.current?.querySelector<HTMLElement>(`[data-draft-index="${bounded}"]`);
      listItem?.scrollIntoView({ block: 'nearest' });
      if (options.focusList) {
        listItem?.focus();
        return;
      }
      if (options.focusEditor === false) return;
      const row = rowsRef.current[bounded];
      if (!row?.title.trim()) titleRef.current?.focus();
      else bodyRef.current?.focus();
    });
  }, []);

  function handleDraftKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(index + 1, rows.length - 1)
      : event.key === 'ArrowUp' ? Math.max(index - 1, 0)
        : event.key === 'Home' ? 0 : rows.length - 1;
    activate(next, { focusList: true });
  }

  function clearNotices() {
    setFormError('');
    setSubmitError('');
    setInfo('');
  }

  function updateActive(field: 'title' | 'bodyText', value: string) {
    if (submittingRef.current || readOnly) return;
    const index = Math.min(active, rowsRef.current.length - 1);
    const next = rowsRef.current.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row);
    rowsRef.current = next;
    setRows(next);
    clearNotices();
  }

  function applyQuantity() {
    if (submittingRef.current || readOnly) return;
    const raw = quantityInput.trim();
    const target = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(target) || target > MANUAL_SCRIPT_MAX_ROWS) {
      setFormError(`请输入 1 至 ${MANUAL_SCRIPT_MAX_ROWS.toLocaleString('en-US')} 的整数`);
      return;
    }
    const previousLength = rowsRef.current.length;
    const activeKey = rowsRef.current[Math.min(active, previousLength - 1)]?.key;
    let next: ManualScriptDraftRow[];
    try {
      next = resizeManualDrafts(rowsRef.current, target, createBlank);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '条数设置失败');
      return;
    }
    rowsRef.current = next;
    setRows(next);
    setQuantityInput(String(next.length));
    const keptActive = next.findIndex(row => row.key === activeKey);
    setActive(keptActive >= 0 ? keptActive : Math.min(active, next.length - 1));
    clearNotices();
    if (previousLength > target && next.length > target) {
      setInfo(`已保留 ${next.length} 条有内容的稿件，只移除空稿。`);
    }
  }

  function addOne() {
    if (submittingRef.current || readOnly) return;
    if (rowsRef.current.length >= MANUAL_SCRIPT_MAX_ROWS) {
      setFormError(`最多 ${MANUAL_SCRIPT_MAX_ROWS.toLocaleString('en-US')} 条，请先提交或移除部分稿件。`);
      return;
    }
    const next = [...rowsRef.current, createBlank()];
    rowsRef.current = next;
    setRows(next);
    setActive(next.length - 1);
    setQuantityInput(String(next.length));
    clearNotices();
    window.requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-draft-index="${next.length - 1}"]`)?.scrollIntoView({ block: 'nearest' });
      const focused = document.activeElement;
      if (focused !== titleRef.current && focused !== bodyRef.current) titleRef.current?.focus();
    });
  }

  function removeRow(index: number) {
    let next = rowsRef.current.filter((_, rowIndex) => rowIndex !== index);
    if (!next.length) next = [createBlank()];
    rowsRef.current = next;
    setRows(next);
    setActive(Math.min(index, next.length - 1));
    setQuantityInput(String(next.length));
    setConfirm(null);
    clearNotices();
    window.requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-draft-index="${Math.min(index, next.length - 1)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  }

  function requestRemove() {
    if (submittingRef.current || readOnly) return;
    const index = Math.min(active, rowsRef.current.length - 1);
    const row = rowsRef.current[index];
    if (!row) return;
    if (isManualScriptBlank(row)) removeRow(index);
    else setConfirm({ kind: 'remove', index });
  }

  function requestClose() {
    if (submittingRef.current) return;
    if (rowsRef.current.some(row => !isManualScriptBlank(row))) setConfirm({ kind: 'discard' });
    else onCancel();
  }

  function focusMissing() {
    if (submittingRef.current) return;
    const currentStatuses = rowsRef.current.map(manualScriptStatus);
    let target = currentStatuses.findIndex(status => status === 'missing_title' || status === 'missing_body');
    if (target < 0) target = currentStatuses.findIndex(status => status === 'blank');
    if (target < 0) return;
    setActive(target);
    window.requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-draft-index="${target}"]`)?.scrollIntoView({ block: 'nearest' });
      const row = rowsRef.current[target];
      if (!row?.title.trim()) titleRef.current?.focus();
      else bodyRef.current?.focus();
    });
  }

  function applyPaste(parsed: TwoColumnScriptInput[]) {
    if (submittingRef.current || readOnly) return;
    const result = fillBlankManualSlots(rowsRef.current, parsed, createBlank);
    rowsRef.current = result.rows;
    setRows(result.rows);
    const first = Math.max(0, result.firstFilledIndex);
    setActive(first);
    setQuantityInput(String(result.rows.length));
    setPasteOpen(false);
    clearNotices();
    window.setTimeout(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-draft-index="${first}"]`)?.scrollIntoView({ block: 'nearest' });
      const row = rowsRef.current[first];
      if (!row?.title.trim()) titleRef.current?.focus();
      else bodyRef.current?.focus();
    }, 0);
  }

  function completeScripts() {
    const current = rowsRef.current;
    const currentStatuses = current.map(manualScriptStatus);
    const complete = current.filter((_, index) => currentStatuses[index] === 'complete');
    const incomplete = currentStatuses.filter(status => status === 'missing_title' || status === 'missing_body').length;
    if (!complete.length || incomplete > 0) return null;
    return complete.map(row => ({ title: row.title, bodyText: row.bodyText }));
  }

  async function appendWithRevision(targetRevision: number, scripts: Array<{ title: string; bodyText: string }>) {
    const payloadKey = JSON.stringify({ expectedRevision: targetRevision, scripts });
    if (!attemptRef.current || attemptRef.current.payloadKey !== payloadKey) {
      attemptRef.current = { payloadKey, requestId: createRequestId() };
    }
    const requestId = attemptRef.current.requestId;
    const response = await fetch(
      `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-append?projectId=${encodeURIComponent(projectId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, expectedRevision: targetRevision, scripts }),
      },
    );
    const body = await response.json().catch(() => ({})) as FormulaScriptAppendReceipt & { message?: string };
    if (response.status === 409) {
      if (mountedRef.current) {
        setConflict(true);
        setSubmitError(`${body.message || '批次资料已更新，请刷新后重试'} 当前输入已保留；可点“刷新版本并重试”继续。`);
      }
      return;
    }
    if (!response.ok) throw new Error(body.message || '添加失败，请保留输入后重试');
    if (mountedRef.current) setConflict(false);
    await onAppended(body);
  }

  async function submit() {
    if (submittingRef.current || readOnly) return;
    const scripts = completeScripts();
    if (!scripts) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    setFormError('');
    setConflict(false);
    try {
      await appendWithRevision(revisionRef.current, scripts);
    } catch (error) {
      if (mountedRef.current) setSubmitError(error instanceof Error ? error.message : '添加失败，请保留输入后重试');
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  async function refreshAndRetry() {
    if (submittingRef.current || readOnly) return;
    const scripts = completeScripts();
    if (!scripts) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    setFormError('');
    try {
      const latestRevision = await onRefreshRevision();
      revisionRef.current = latestRevision;
      await appendWithRevision(latestRevision, scripts);
    } catch (error) {
      if (mountedRef.current) {
        setSubmitError(error instanceof Error ? error.message : '刷新批次版本失败，请保留输入后重试');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  if (typeof document === 'undefined') return null;
  return createPortal(<>
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-2 sm:p-3"
      onPointerDown={event => {
        if (event.target === event.currentTarget && !submitting && !pasteOpen && !confirm) requestClose();
      }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="manual-script-title"
        aria-busy={submitting} tabIndex={-1}
        className="flex h-[min(780px,calc(100dvh-16px))] w-[min(1000px,calc(100vw-16px))] flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-2xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-hairline p-4">
          <div className="min-w-0 flex-1">
            <h2 id="manual-script-title" className="text-base font-semibold text-ink">手动添加脚本</h2>
            <p className="mt-1 text-xs leading-5 text-ink-secondary">本次只添加到审脚本表；原有脚本、勾选和份数保持不变。</p>
          </div>
          <button type="button" className="btn-secondary btn-sm shrink-0" data-testid="manual-script-close"
            aria-label="关闭手动添加脚本窗口" disabled={submitting} onClick={requestClose}>✕</button>
        </header>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline bg-surface-subtle/60 p-3">
          <label htmlFor="manual-quantity" className="text-sm font-medium text-ink">本次条数</label>
          <input id="manual-quantity" data-testid="manual-script-quantity" type="number" min={1}
            max={MANUAL_SCRIPT_MAX_ROWS} value={quantityInput} disabled={submitting || readOnly}
            onChange={event => setQuantityInput(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') applyQuantity(); }}
            className="w-24 rounded-lg border border-hairline bg-surface px-2 py-1.5 text-center text-sm tabular-nums text-ink" />
          <button type="button" className="btn-secondary btn-sm" data-testid="manual-script-apply"
            disabled={submitting || readOnly} onClick={applyQuantity}>设置</button>
          <button type="button" className="btn-secondary btn-sm ml-auto" data-testid="manual-paste-open"
            disabled={submitting || readOnly}
            onClick={() => { setFormError(''); setSubmitError(''); setPasteOpen(true); }}>批量粘贴两列</button>
        </div>
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(92px,30%)_minmax(0,1fr)] overflow-hidden md:grid-cols-[minmax(190px,28%)_minmax(0,1fr)] md:grid-rows-1">
          <aside className="flex min-h-0 flex-col border-b border-hairline bg-surface-subtle/40 md:border-b-0 md:border-r">
            <div ref={listRef} data-testid="manual-drafts-list" role="group" aria-label="本次稿件"
              className="min-h-0 flex-1 overflow-y-auto p-2">
              {rows.map((row, index) => {
                const status = statuses[index] ?? 'blank';
                const current = safeActive === index;
                return <button key={row.key} type="button" data-testid={`manual-draft-${index + 1}`}
                  data-draft-index={index} aria-current={current ? 'true' : undefined}
                  disabled={submitting} onClick={() => activate(index)}
                  onKeyDown={event => handleDraftKeyDown(event, index)}
                  className={`mb-1 flex min-h-10 w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${current
                    ? 'border-accent/40 bg-accent/10 text-accent' : 'border-transparent text-ink hover:bg-surface'}`}>
                  <span className="w-6 shrink-0 font-mono text-xs text-ink-secondary">{String(index + 1).padStart(2, '0')}</span>
                  <span className="min-w-0 flex-1 truncate text-sm" title={row.title.trim() || undefined}>
                    {row.title.trim() || '未填标题'}
                  </span>
                  <span className={`shrink-0 text-xs ${status === 'complete' ? 'text-ok' : status === 'blank' ? 'text-ink-tertiary' : 'text-warn'}`}>
                    {STATUS_LABELS[status]}
                  </span>
                </button>;
              })}
            </div>
            <button type="button" className="btn-secondary btn-sm m-2 shrink-0" data-testid="manual-script-more"
              disabled={submitting || readOnly} onClick={addOne}>＋ 再加一条</button>
          </aside>
          <section className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden p-3">
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <label htmlFor="manual-title" className="text-sm font-semibold text-ink">标题</label>
              <small className="text-xs text-ink-secondary">第 {safeActive + 1} / {rows.length} 条 · {STATUS_LABELS[activeStatus]}</small>
              <button type="button" className="btn-danger btn-sm ml-auto" data-testid="manual-script-remove"
                disabled={submitting || readOnly} onClick={requestRemove}>移除此条</button>
            </div>
            <input id="manual-title" ref={titleRef} data-testid="manual-title" value={activeRow.title}
              maxLength={65_536} autoComplete="off" placeholder="输入或粘贴标题" disabled={submitting || readOnly}
              onChange={event => updateActive('title', event.target.value)}
              className="input-field shrink-0" />
            <div className="flex shrink-0 items-center gap-2">
              <label htmlFor="manual-body" className="text-sm font-semibold text-ink">脚本文案</label>
              <small className="ml-auto text-xs text-ink-tertiary">{activeRow.bodyText.length} 字符</small>
            </div>
            <textarea id="manual-body" ref={bodyRef} data-testid="manual-body" value={activeRow.bodyText}
              maxLength={65_536} placeholder="粘贴整篇文案，保留段落和换行" disabled={submitting || readOnly}
              onChange={event => updateActive('bodyText', event.target.value)}
              className="min-h-24 w-full flex-1 resize-none overflow-y-auto rounded-xl border border-hairline bg-surface px-3 py-2 text-sm leading-7 text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent" />
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary btn-sm" data-testid="manual-script-prev"
                disabled={submitting || safeActive <= 0} onClick={() => activate(safeActive - 1)}>上一条</button>
              <button type="button" className="btn-secondary btn-sm" data-testid="manual-script-next"
                disabled={submitting || safeActive >= rows.length - 1} onClick={() => activate(safeActive + 1)}>下一条</button>
              <button type="button" className="btn-secondary btn-sm ml-auto" data-testid="manual-missing-next"
                disabled={submitting || (incompleteCount === 0 && blankCount === 0)} onClick={focusMissing}>找待补稿件</button>
            </div>
          </section>
        </div>
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline bg-surface p-3">
          <div className="min-w-0 flex-1 basis-56 space-y-1">
            {formError && <p role="alert" className="text-xs text-fail">{formError}</p>}
            {submitError && <p role="alert" data-testid="manual-submit-error" className="text-xs text-fail">{submitError}</p>}
            {conflict && <div className="flex flex-wrap items-center gap-2" data-testid="manual-conflict-recovery">
              <button type="button" className="btn-secondary btn-sm" data-testid="manual-refresh-retry"
                disabled={submitting || readOnly} onClick={() => void refreshAndRetry()}>
                {submitting ? '正在刷新并重试…' : '刷新版本并重试'}
              </button>
            </div>}
            {info && <p role="status" className="text-xs text-ink-secondary">{info}</p>}
            <p role="status" aria-live="polite" data-testid="manual-script-summary"
              className={`text-xs ${incompleteCount ? 'text-warn' : 'text-ink-secondary'}`}>{summary}</p>
          </div>
          <button type="button" className="btn-secondary" data-testid="manual-script-cancel"
            disabled={submitting} onClick={requestClose}>取消</button>
          <button type="button" className="btn-primary" data-testid="manual-script-submit"
            disabled={!canSubmit} onClick={() => void submit()}>
            {submitting ? '正在添加…' : `添加 ${completeCount} 条到审脚本表`}
          </button>
        </footer>
      </div>
    </div>
    {pasteOpen && <PasteDialog rows={rows} onApply={applyPaste} onClose={() => setPasteOpen(false)} />}
    {confirm?.kind === 'discard' && <ConfirmDialog title="放弃本次尚未添加的稿件？"
      description={`已填写 ${nonEmptyCount} 条内容尚未保存，关闭后不会添加到审脚本表，也无法恢复。`}
      confirmLabel="放弃并关闭" cancelLabel="继续编辑"
      onConfirm={() => { setConfirm(null); onCancel(); }} onCancel={() => setConfirm(null)} />}
    {confirm?.kind === 'remove' && <ConfirmDialog title="移除这条稿件？"
      description={`第 ${confirm.index + 1} 条已有内容，确认移除后无法恢复。`}
      confirmLabel="确认移除" cancelLabel="保留稿件"
      onConfirm={() => removeRow(confirm.index)} onCancel={() => setConfirm(null)} />}
  </>, document.body);
}
