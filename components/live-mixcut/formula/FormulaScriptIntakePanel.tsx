'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormulaScriptAppendReceipt } from '@/lib/live-mixcut/formula/script-append';
import type {
  FormulaScriptIntakePreview,
  FormulaScriptPreviewIncompleteRow,
} from '@/lib/live-mixcut/formula/script-intake-preview';

interface SelectionFields {
  sheetId: number;
  headerRow: number;
  titleColumn: number;
  bodyColumn: number;
}

interface IntakePreviewState extends SelectionFields {
  file: File;
  preview: FormulaScriptIntakePreview;
  mappingOpen: boolean;
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `excel-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function initialSelection(preview: FormulaScriptIntakePreview): SelectionFields & { mappingOpen: boolean } {
  if (preview.selection) {
    return {
      sheetId: preview.selection.sheetId,
      headerRow: preview.selection.headerRow,
      titleColumn: preview.selection.titleColumn,
      bodyColumn: preview.selection.bodyColumn,
      mappingOpen: false,
    };
  }
  const candidate = preview.candidates[0];
  const sheet = preview.sheets.find(item => item.id === candidate?.sheetId) ?? preview.sheets[0];
  return {
    sheetId: sheet?.id ?? 0,
    headerRow: candidate?.headerRow ?? sheet?.headerRows[0] ?? 1,
    titleColumn: candidate?.titleColumn ?? 1,
    bodyColumn: candidate?.bodyColumn ?? ((sheet?.columnCount ?? 0) >= 2 ? 2 : 1),
    mappingOpen: true,
  };
}

function mappingValidation(state: SelectionFields, sheet: FormulaScriptIntakePreview['sheets'][number] | undefined): string {
  if (!sheet) return '没有可读取的工作表。';
  if (sheet.columnCount < 2) return '这个工作表不足两列，不能同时选择标题列和文案列。';
  if (state.titleColumn === state.bodyColumn) return '标题列和文案列不能是同一列。';
  if (state.titleColumn < 1 || state.titleColumn > sheet.columnCount
    || state.bodyColumn < 1 || state.bodyColumn > sheet.columnCount) {
    return `所选列须在工作表范围内（1–${sheet.columnCount} 列）。`;
  }
  if (!sheet.headerRows.includes(state.headerRow)) return '表头行须位于工作表前 20 行内。';
  return '';
}

export default function FormulaScriptIntakePanel({
  projectId,
  batchId,
  expectedRevision,
  readOnly,
  disabled = false,
  onRefreshRevision,
  onAppended,
}: {
  projectId: string;
  batchId: string;
  expectedRevision: number;
  readOnly: boolean;
  disabled?: boolean;
  onRefreshRevision: () => Promise<number>;
  onAppended: (receipt: FormulaScriptAppendReceipt) => void | Promise<void>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadControllerRef = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);
  const submittingRef = useRef(false);
  const attemptRef = useRef<{ payloadKey: string; requestId: string } | null>(null);
  const revisionRef = useRef(expectedRevision);
  const mountedRef = useRef(true);
  const [state, setState] = useState<IntakePreviewState | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [mappingError, setMappingError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [fillValues, setFillValues] = useState<Record<number, { title: string; bodyText: string }>>({});
  const [skippedRows, setSkippedRows] = useState<Set<number>>(() => new Set());

  const previewUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-intake/preview?projectId=${encodeURIComponent(projectId)}`;
  const appendUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-append?projectId=${encodeURIComponent(projectId)}`;
  const controlsDisabled = readOnly || disabled || loading || submitting;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeq.current += 1;
      uploadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    revisionRef.current = expectedRevision;
  }, [expectedRevision]);

  async function loadPreview(file: File, selection?: SelectionFields) {
    const seq = ++requestSeq.current;
    uploadControllerRef.current?.abort();
    const controller = new AbortController();
    uploadControllerRef.current = controller;
    setLoading(true);
    setMappingError('');
    if (!selection) {
      setState(null);
      setFillValues({});
      setSkippedRows(new Set());
      setError('');
      setConflict(false);
    }
    try {
      const query = selection
        ? `&sheetId=${selection.sheetId}&headerRow=${selection.headerRow}&titleColumn=${selection.titleColumn}&bodyColumn=${selection.bodyColumn}`
        : '';
      const response = await fetch(`${previewUrl}${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        body: file,
        signal: controller.signal,
        cache: 'no-store',
      });
      const body = await response.json().catch(() => ({})) as FormulaScriptIntakePreview & { message?: string };
      if (!response.ok) throw new Error(body.message || '无法读取脚本表预览，请检查文件格式。');
      if (seq !== requestSeq.current) return;
      if (selection) {
        const chosen = body.selection;
        setState(previous => previous ? {
          ...previous,
          preview: body,
          sheetId: chosen?.sheetId ?? selection.sheetId,
          headerRow: chosen?.headerRow ?? selection.headerRow,
          titleColumn: chosen?.titleColumn ?? selection.titleColumn,
          bodyColumn: chosen?.bodyColumn ?? selection.bodyColumn,
          mappingOpen: false,
        } : null);
        setError('');
        setFillValues({});
        setSkippedRows(new Set());
      } else {
        const initial = initialSelection(body);
        setState({ file, preview: body, ...initial });
        setError('');
        setFillValues({});
        setSkippedRows(new Set());
      }
    } catch (cause) {
      if (controller.signal.aborted || seq !== requestSeq.current) return;
      const message = cause instanceof Error ? cause.message : '无法读取脚本表预览，请检查文件格式。';
      if (selection) {
        setMappingError(message);
      } else {
        setState(null);
        setError(message);
        setFillValues({});
        setSkippedRows(new Set());
      }
    } finally {
      if (seq === requestSeq.current) {
        uploadControllerRef.current = null;
        setLoading(false);
      }
    }
  }

  function cancelPreview() {
    if (submittingRef.current) return;
    requestSeq.current += 1;
    uploadControllerRef.current?.abort();
    uploadControllerRef.current = null;
    setLoading(false);
    setState(null);
    setFillValues({});
    setSkippedRows(new Set());
    setError('');
    setMappingError('');
    setConflict(false);
    attemptRef.current = null;
    if (fileRef.current) fileRef.current.value = '';
  }

  function updateMapping(patch: Partial<SelectionFields>) {
    setState(previous => previous ? { ...previous, ...patch } : previous);
    setMappingError('');
  }

  function chooseSheet(sheetId: number) {
    setState(previous => {
      if (!previous) return previous;
      const sheet = previous.preview.sheets.find(item => item.id === sheetId);
      if (!sheet) return previous;
      return {
        ...previous,
        sheetId,
        headerRow: sheet.headerRows[0] ?? 1,
        titleColumn: 1,
        bodyColumn: sheet.columnCount >= 2 ? 2 : 1,
      };
    });
    setMappingError('');
  }

  function openMapping() {
    setState(previous => {
      if (!previous) return previous;
      const selected = previous.preview.selection;
      return {
        ...previous,
        mappingOpen: true,
        ...(selected ? {
          sheetId: selected.sheetId,
          headerRow: selected.headerRow,
          titleColumn: selected.titleColumn,
          bodyColumn: selected.bodyColumn,
        } : {}),
      };
    });
    setMappingError('');
  }

  function cancelMapping() {
    setState(previous => {
      if (!previous) return previous;
      const selected = previous.preview.selection;
      if (!selected) return previous;
      return {
        ...previous,
        mappingOpen: false,
        sheetId: selected.sheetId,
        headerRow: selected.headerRow,
        titleColumn: selected.titleColumn,
        bodyColumn: selected.bodyColumn,
      };
    });
    setMappingError('');
  }

  function applyMapping() {
    if (!state || controlsDisabled) return;
    const sheet = state.preview.sheets.find(item => item.id === state.sheetId);
    if (mappingValidation(state, sheet)) return;
    void loadPreview(state.file, {
      sheetId: state.sheetId,
      headerRow: state.headerRow,
      titleColumn: state.titleColumn,
      bodyColumn: state.bodyColumn,
    });
  }

  function valuesFor(row: FormulaScriptPreviewIncompleteRow) {
    return fillValues[row.row] ?? { title: row.title, bodyText: row.bodyText };
  }

  function updateFill(row: FormulaScriptPreviewIncompleteRow, field: 'title' | 'bodyText', value: string) {
    setFillValues(previous => {
      const current = previous[row.row] ?? { title: row.title, bodyText: row.bodyText };
      return { ...previous, [row.row]: { ...current, [field]: value } };
    });
    setError('');
  }

  function toggleSkip(rowNumber: number) {
    setSkippedRows(previous => {
      const next = new Set(previous);
      if (next.has(rowNumber)) next.delete(rowNumber);
      else next.add(rowNumber);
      return next;
    });
    setError('');
  }

  function appendableScripts() {
    if (!state) return null;
    const preview = state.preview;
    const incomplete = preview.incompleteRows ?? [];
    const filled = incomplete.filter(row => {
      if (skippedRows.has(row.row) || !row.fixable) return false;
      const values = valuesFor(row);
      return Boolean(values.title.trim() && values.bodyText.trim());
    });
    const unresolved = incomplete.filter(row => {
      if (skippedRows.has(row.row)) return false;
      if (!row.fixable) return true;
      const values = valuesFor(row);
      return !(values.title.trim() && values.bodyText.trim());
    });
    if (unresolved.length) return null;
    const scripts = [
      ...preview.importableRows.map(row => ({ row: row.row, title: row.title, bodyText: row.bodyText })),
      ...filled.map(row => {
        const values = valuesFor(row);
        return { row: row.row, title: values.title, bodyText: values.bodyText };
      }),
    ].sort((left, right) => left.row - right.row).map(item => ({ title: item.title, bodyText: item.bodyText }));
    return scripts.length ? scripts : null;
  }

  async function appendWithRevision(targetRevision: number, scripts: Array<{ title: string; bodyText: string }>) {
    const payloadKey = JSON.stringify({ expectedRevision: targetRevision, scripts });
    if (!attemptRef.current || attemptRef.current.payloadKey !== payloadKey) {
      attemptRef.current = { payloadKey, requestId: createRequestId() };
    }
    const requestId = attemptRef.current.requestId;
    const response = await fetch(appendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, expectedRevision: targetRevision, scripts }),
    });
    const body = await response.json().catch(() => ({})) as FormulaScriptAppendReceipt & { message?: string };
    if (response.status === 409) {
      if (mountedRef.current) {
        setConflict(true);
        setError(`${body.message || '脚本追加未保存，请保留预览后重试'} 当前预览已保留；可点“刷新版本并重试”继续。`);
      }
      return;
    }
    if (!response.ok) throw new Error(body.message || '脚本追加未保存，请保留预览后重试');
    requestSeq.current += 1;
    uploadControllerRef.current?.abort();
    uploadControllerRef.current = null;
    setConflict(false);
    setState(null);
    setFillValues({});
    setSkippedRows(new Set());
    setMappingError('');
    setLoading(false);
    await onAppended(body);
  }

  async function confirmAppend() {
    if (submittingRef.current || controlsDisabled || !state) return;
    const scripts = appendableScripts();
    if (!scripts) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    setConflict(false);
    try {
      await appendWithRevision(revisionRef.current, scripts);
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : '脚本追加未保存，请保留预览后重试');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  async function refreshAndRetry() {
    if (submittingRef.current || readOnly || disabled || loading) return;
    const scripts = appendableScripts();
    if (!scripts) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const latestRevision = await onRefreshRevision();
      revisionRef.current = latestRevision;
      await appendWithRevision(latestRevision, scripts);
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : '刷新批次版本失败，请保留预览后重试');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  const preview = state?.preview;
  const sheet = preview?.sheets.find(item => item.id === state?.sheetId);
  const validation = state ? mappingValidation(state, sheet) : '';
  const selected = preview?.selection ?? null;
  const ready = Boolean(preview?.status === 'ready' && selected);
  const showMapping = Boolean(state && (state.mappingOpen || preview?.status === 'selection_required'));
  const incompleteRows = preview?.incompleteRows ?? [];
  const filledIncomplete = incompleteRows.filter(row => {
    if (!preview || skippedRows.has(row.row) || !row.fixable) return false;
    const values = valuesFor(row);
    return Boolean(values.title.trim() && values.bodyText.trim());
  });
  const skippedIncomplete = incompleteRows.filter(row => skippedRows.has(row.row));
  const unresolvedIncomplete = incompleteRows.filter(row => {
    if (skippedRows.has(row.row)) return false;
    if (!row.fixable) return true;
    const values = valuesFor(row);
    return !(values.title.trim() && values.bodyText.trim());
  });
  const toAdd = (preview?.counts.importableRows ?? 0) + filledIncomplete.length;
  const toSkip = (preview?.counts.emptyRowsSkipped ?? 0) + skippedIncomplete.length;
  const canConfirm = ready && !showMapping && unresolvedIncomplete.length === 0 && toAdd > 0 && !controlsDisabled;
  const columnCount = sheet?.columnCount ?? 0;
  const headerRowSample = sheet?.samples.find(sample => sample.row === state?.headerRow);
  const headerText = (column: number) => headerRowSample?.cells.find(cell => cell.column === column)?.text ?? '';
  const mappingReason = preview?.status === 'selection_required'
    ? preview.reason === 'ambiguous'
      ? '发现多个可能的表头/列组合，请确认工作表、表头行和两列。'
      : '没有自动匹配到“标题/文案”表头，请手动选择工作表、表头行和两列。'
    : '可直接改选工作表、表头行和两列，再重新预览。';

  return <section className="card space-y-3 p-4" data-testid="script-intake-panel"
    aria-labelledby="script-intake-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id="script-intake-heading" className="text-base font-semibold text-ink">导入脚本表</h2>
        <p className="mt-1 text-sm text-ink-secondary">只提取标题和文案，其他列会忽略。无需调整列名或顺序。</p>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-primary" data-testid="script-intake-choose"
          disabled={controlsDisabled} onClick={() => fileRef.current?.click()}>
          选择 Excel 文件
        </button>
        <input ref={fileRef} type="file" accept=".xlsx" aria-hidden="true" tabIndex={-1}
          data-testid="script-intake-file" disabled={controlsDisabled} className="sr-only"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file && !controlsDisabled) void loadPreview(file);
          }} />
      </div>
    </div>
    <p className="text-xs text-ink-tertiary">支持 XLSX，一行一稿，单元格内可多段。每个工作簿不超过 10 MiB、10,000 行、50 列。只读取预览；确认前不会修改当前批次。</p>
    {error && <p role="alert" data-testid="script-intake-error" className="rounded-lg border border-fail/30 bg-fail/5 p-2 text-sm text-fail">{error}</p>}
    {conflict && <div data-testid="script-intake-conflict-recovery">
      <button type="button" className="btn-secondary btn-sm" data-testid="script-intake-refresh-retry"
        disabled={submitting || readOnly || disabled || loading} onClick={() => void refreshAndRetry()}>
        {submitting ? '正在刷新并重试…' : '刷新版本并重试'}
      </button>
    </div>}
    {loading && <p role="status" className="text-sm text-ink-secondary">正在读取工作簿预览…</p>}

    {state && preview && <div className="space-y-3 border-t border-hairline pt-3">
      {showMapping ? <div data-testid="script-intake-mapping" className="space-y-3 rounded-xl border border-hairline bg-surface-subtle/40 p-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">确认工作表与两列</h3>
          <p data-testid="script-intake-mapping-reason" className="mt-1 text-xs leading-5 text-warn">{mappingReason}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="min-w-0 text-xs text-ink-secondary">工作表
            <select aria-label="选择工作表" value={state.sheetId} disabled={controlsDisabled}
              onChange={event => chooseSheet(Number(event.target.value))}
              className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-2 text-sm text-ink">
              {preview.sheets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="min-w-0 text-xs text-ink-secondary">表头行
            <select aria-label="选择表头行" value={state.headerRow} disabled={controlsDisabled || !sheet}
              onChange={event => updateMapping({ headerRow: Number(event.target.value) })}
              className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-2 text-sm text-ink">
              {(sheet?.headerRows ?? []).map(row => <option key={row} value={row}>第 {row} 行</option>)}
            </select>
          </label>
          <label className="min-w-0 text-xs text-ink-secondary">标题列
            <select aria-label="选择标题列" value={state.titleColumn} disabled={controlsDisabled || !sheet}
              onChange={event => updateMapping({ titleColumn: Number(event.target.value) })}
              className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-2 text-sm text-ink">
              {Array.from({ length: columnCount }, (_, index) => index + 1).map(column => <option key={column} value={column}>
                第 {column} 列 · {headerText(column) || '空表头'}
              </option>)}
            </select>
          </label>
          <label className="min-w-0 text-xs text-ink-secondary">文案列
            <select aria-label="选择文案列" value={state.bodyColumn} disabled={controlsDisabled || !sheet}
              onChange={event => updateMapping({ bodyColumn: Number(event.target.value) })}
              className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-2 text-sm text-ink">
              {Array.from({ length: columnCount }, (_, index) => index + 1).map(column => <option key={column} value={column}>
                第 {column} 列 · {headerText(column) || '空表头'}
              </option>)}
            </select>
          </label>
        </div>
        {(validation || mappingError) && <p role="alert" data-testid="script-intake-mapping-error"
          className="rounded-lg border border-fail/30 bg-fail/5 p-2 text-xs text-fail">{validation || mappingError}</p>}
        {sheet ? <div data-testid="script-intake-sheet-samples" className="space-y-2">
          <p className="text-xs font-medium text-ink-secondary">工作表样例（前 {Math.min(sheet.samples.length, 8)} 行）</p>
          <div className="max-h-64 overflow-auto rounded-lg border border-hairline bg-surface">
            <table className="min-w-full text-left text-xs">
              <thead className="sticky top-0 bg-surface-subtle text-ink-secondary">
                <tr>
                  <th scope="col" className="whitespace-nowrap border-b border-hairline p-2">行号</th>
                  {Array.from({ length: columnCount }, (_, index) => index + 1).map(column => <th key={column} scope="col"
                    className={`min-w-32 border-b border-hairline p-2 ${column === state.titleColumn ? 'bg-accent/10 text-accent' : ''} ${column === state.bodyColumn ? 'ring-1 ring-inset ring-accent/25' : ''}`}>
                    第 {column} 列{headerText(column) ? ` · ${headerText(column)}` : ''}
                  </th>)}
                </tr>
              </thead>
              <tbody>
                {sheet.samples.slice(0, 8).map(sample => <tr key={sample.row}
                  className={`border-b border-hairline last:border-b-0 ${sample.row === state.headerRow ? 'bg-accent/5' : ''}`}>
                  <th scope="row" className="whitespace-nowrap p-2 font-normal text-ink-tertiary">第 {sample.row} 行</th>
                  {Array.from({ length: columnCount }, (_, index) => index + 1).map(column => {
                    const cell = sample.cells.find(item => item.column === column);
                    return <td key={column} className={`max-w-64 whitespace-pre-wrap break-words p-2 align-top text-ink ${column === state.titleColumn ? 'bg-accent/5' : ''}`}>
                      {cell?.text || '—'}
                    </td>;
                  })}
                </tr>)}
              </tbody>
            </table>
          </div>
        </div> : <p className="text-sm text-warn">工作簿中没有可读取的工作表。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" data-testid="script-intake-apply-mapping"
            disabled={controlsDisabled || Boolean(validation)} onClick={applyMapping}>
            {loading ? '正在预览…' : '应用选择并预览'}
          </button>
          {ready && selected && <button type="button" className="btn-secondary" disabled={submitting}
            onClick={cancelMapping}>取消调整</button>}
        </div>
      </div> : ready && selected ? <>
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-hairline bg-surface-subtle/50 p-3">
          <div data-testid="script-intake-mapping-summary" className="space-y-1 text-sm text-ink">
            <p>工作表：<strong>{selected.sheetName}</strong>
              <span className="ml-2 text-xs text-ink-tertiary">{selected.source === 'manual' ? '人工选择' : '自动匹配'}</span></p>
            <p>列对应：标题 第 {selected.titleColumn} 列{selected.titleHeader ? `（${selected.titleHeader}）` : ''}
              {' · '}文案 第 {selected.bodyColumn} 列{selected.bodyHeader ? `（${selected.bodyHeader}）` : ''}</p>
          </div>
          <button type="button" className="btn-secondary btn-sm" data-testid="script-intake-toggle-mapping"
            disabled={controlsDisabled} onClick={openMapping}>调整工作表或列</button>
        </div>
        <p data-testid="script-intake-counts" className="text-sm text-ink">
          可导入 {preview.counts.importableRows} 条 · 不完整 {preview.counts.incompleteRows} 行 · 空行已跳过 {preview.counts.emptyRowsSkipped} 行
          {preview.issues.length > 0 && <span className="text-warn"> · 异常 {preview.issues.length} 项</span>}
        </p>
        <div data-testid="script-intake-samples" className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">前三条预览</h3>
            <span className="text-xs text-ink-tertiary">仅展示前三条；确认会按原行顺序添加全部可导入稿</span>
          </div>
          {preview.samples.length > 0 ? <div className="overflow-x-auto rounded-lg border border-hairline">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-subtle text-xs text-ink-secondary">
                <tr><th className="w-20 p-2 font-medium">原行</th><th className="w-1/3 p-2 font-medium">标题</th><th className="p-2 font-medium">脚本文案</th></tr>
              </thead>
              <tbody>
                {preview.samples.map(sample => <tr key={sample.row} className="border-t border-hairline align-top">
                  <td className="p-2 text-xs text-ink-tertiary">第 {sample.row} 行</td>
                  <td className="whitespace-pre-wrap break-words p-2 text-ink">{sample.title || '（空标题）'}</td>
                  <td className="whitespace-pre-wrap break-words p-2 leading-6 text-ink">{sample.bodyText}</td>
                </tr>)}
              </tbody>
            </table>
          </div> : <p className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm text-ink-secondary">
            当前没有完整可导入的稿件，请处理下方异常行。
          </p>}
        </div>
        {incompleteRows.length > 0 && <div data-testid="script-intake-issues" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">异常行（{incompleteRows.length} 行 · {preview.issues.length} 项）</h3>
          {incompleteRows.map(row => {
            const rowIssues = preview.issues.filter(issue => issue.sheetId === row.sheetId && issue.row === row.row);
            const skipped = skippedRows.has(row.row);
            const values = valuesFor(row);
            const fixed = !skipped && row.fixable && Boolean(values.title.trim() && values.bodyText.trim());
            return <div key={`${row.sheetId}:${row.row}`} data-testid={`script-intake-issue-row-${row.row}`}
              className={`space-y-2 rounded-xl border p-3 ${skipped ? 'border-hairline bg-surface-subtle/50'
                : fixed ? 'border-ok/30 bg-ok/5' : 'border-warn/30 bg-warn/5'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-ink">工作表「{row.sheet}」第 {row.row} 行</p>
                <span className={`text-xs ${skipped ? 'text-ink-tertiary' : fixed ? 'text-ok' : 'text-warn'}`}>
                  {skipped ? '将跳过' : fixed ? '已补齐' : '待处理'}
                </span>
                <button type="button" className="btn-secondary btn-sm ml-auto"
                  data-testid={skipped ? `script-intake-unskip-${row.row}` : `script-intake-skip-${row.row}`}
                  disabled={controlsDisabled} onClick={() => toggleSkip(row.row)}>
                  {skipped ? '取消跳过' : `跳过第 ${row.row} 行`}
                </button>
              </div>
              <ul className="space-y-1 text-xs leading-5 text-fail">
                {rowIssues.map((issue, index) => <li key={`${issue.column}:${issue.field}:${issue.code}:${index}`}>{issue.message}</li>)}
              </ul>
              {row.fixable && !skipped && <div className="grid gap-2 md:grid-cols-2">
                <label className="min-w-0 text-xs text-ink-secondary">第 {row.row} 行标题
                  <input aria-label={`第 ${row.row} 行标题`} value={values.title} disabled={controlsDisabled}
                    onChange={event => updateFill(row, 'title', event.target.value)}
                    className="input-field mt-1" />
                </label>
                <label className="min-w-0 text-xs text-ink-secondary">第 {row.row} 行文案
                  <textarea aria-label={`第 ${row.row} 行文案`} rows={3} value={values.bodyText} disabled={controlsDisabled}
                    onChange={event => updateFill(row, 'bodyText', event.target.value)}
                    className="mt-1 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm leading-6 text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent" />
                </label>
              </div>}
              {!row.fixable && !skipped && <p className="text-xs leading-5 text-ink-secondary">
                此行含公式或错误值，请在 Excel 中修正后重新选择文件，或明确跳过。
              </p>}
            </div>;
          })}
        </div>}
      </> : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
        {ready && !showMapping && <p data-testid="script-intake-confirm-summary" className="mr-auto text-sm font-medium text-ink">
          将添加 {toAdd} 条 · 将跳过 {toSkip} 条
          {unresolvedIncomplete.length > 0 && <span className="ml-2 text-xs font-normal text-warn">
            还有 {unresolvedIncomplete.length} 行待补齐或跳过
          </span>}
        </p>}
        <button type="button" className="btn-secondary ml-auto" data-testid="script-intake-cancel"
          disabled={submitting} onClick={cancelPreview}>取消</button>
        {ready && !showMapping && <button type="button" className="btn-primary" data-testid="script-intake-confirm"
          disabled={!canConfirm} onClick={() => void confirmAppend()}>
          {submitting ? '正在添加…' : `确认添加 ${toAdd} 条`}
        </button>}
      </div>
    </div>}
  </section>;
}
