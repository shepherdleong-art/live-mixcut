'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import {
  FORMULA_MATERIAL_FOLDERS,
  type FormulaMaterialFolder,
  type FormulaMaterialFolderCounts,
  type FormulaMaterialFolderQuery,
  type FormulaMaterialFolderQueryResult,
} from '@/lib/live-mixcut/formula/material-folders';
import type { FormulaMaterialView, FormulaMaterialViewItem } from '@/lib/live-mixcut/formula/material-view';
import {
  FormulaMaterialFolderSaveConflict,
  getFormulaMaterialFolderSaveManager,
  type FormulaMaterialFolderSaveSnapshot,
  type FormulaMaterialFolderSavePort,
} from './material-folder-save';
import { useFormulaMaterialFolderSave } from './use-material-folder-save';

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '素材文件夹操作失败');
  return body as T;
}

function folderMatches(item: FormulaMaterialViewItem, folders: FormulaMaterialFolder[],
  folder: FormulaMaterialFolderQuery): boolean {
  if (folder === 'all') return true;
  if (folder === 'uncategorized') return folders.length === 0;
  return folders.includes(folder);
}

function countMaterials(items: readonly FormulaMaterialViewItem[],
  snapshot: FormulaMaterialFolderSaveSnapshot): FormulaMaterialFolderCounts {
  const foldersOf = (item: FormulaMaterialViewItem) =>
    snapshot.entries[item.assetId]?.desiredFolders ?? item.folders;
  return {
    all: items.length,
    uncategorized: items.filter(item => foldersOf(item).length === 0).length,
    folders: Object.fromEntries(FORMULA_MATERIAL_FOLDERS.map(({ id }) =>
      [id, items.filter(item => foldersOf(item).includes(id)).length])) as FormulaMaterialFolderCounts['folders'],
  };
}

function folderLabel(folder: FormulaMaterialFolderQuery): string {
  if (folder === 'all') return '全部素材';
  if (folder === 'uncategorized') return '未分类';
  return FORMULA_MATERIAL_FOLDERS.find(item => item.id === folder)?.label ?? folder;
}

function statusText(entry: FormulaMaterialFolderSaveSnapshot['entries'][string] | undefined): string {
  if (!entry) return '分类修改会自动保存';
  if (entry.phase === 'saving') return '保存中…';
  if (entry.phase === 'error') return '保存失败';
  if (entry.phase === 'saved') return '已保存';
  return '分类修改会自动保存';
}

function BatchFolderDialog({
  items,
  saving,
  error,
  conflict,
  onClose,
  onSave,
}: {
  items: readonly FormulaMaterialViewItem[];
  saving: boolean;
  error: string | null;
  conflict: boolean;
  onClose: () => void;
  onSave: (folders: FormulaMaterialFolder[]) => Promise<boolean>;
}) {
  const counts = FORMULA_MATERIAL_FOLDERS.map(folder => ({
    ...folder,
    count: items.filter(item => item.folders.includes(folder.id)).length,
  }));
  const common = counts.filter(folder => folder.count === items.length).map(folder => folder.id);
  const mixed = counts.filter(folder => folder.count > 0 && folder.count < items.length);
  const [chosen, setChosen] = useState<FormulaMaterialFolder[]>(common);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(saving);
  const onCloseRef = useRef(onClose);

  useEffect(() => { savingRef.current = saving; }, [saving]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !savingRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ) ?? [])].filter(element => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        dialogRef.current?.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', keydown);
      previousFocus?.focus();
    };
  }, []);

  const toggle = (folder: FormulaMaterialFolder, checked: boolean) => {
    setChosen(current => checked
      ? FORMULA_MATERIAL_FOLDERS.filter(item => item.id === folder || current.includes(item.id)).map(item => item.id)
      : current.filter(item => item !== folder));
  };
  const folderSummary = (folders: typeof counts): string =>
    folders.length ? folders.map(folder => folder.label).join('、') : '无';
  const mixedText = mixed.length
    ? mixed.map(folder => `${folder.label}（${folder.count}/${items.length}）`).join('、')
    : '无';

  return <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4"
    onPointerDown={event => { if (!saving && event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="batch-folder-title"
      aria-describedby="batch-folder-description" aria-busy={saving} tabIndex={-1}
      className="max-h-[min(760px,calc(100dvh-32px))] w-full max-w-2xl overflow-auto rounded-xl border border-hairline bg-surface shadow-2xl">
      <div className="flex items-start gap-3 border-b border-hairline p-4">
        <div className="min-w-0 flex-1">
          <h2 id="batch-folder-title" className="text-base font-semibold text-ink">批量调整文件夹</h2>
          <p className="mt-1 text-sm text-ink-secondary">已选择 {items.length} 条素材</p>
        </div>
        <button ref={closeRef} type="button" className="btn-secondary" aria-label="关闭批量调整"
          disabled={saving} onClick={onClose}>关闭</button>
      </div>
      <div className="space-y-4 p-4">
        <div className="grid gap-2 rounded-lg bg-surface-subtle p-3 text-sm sm:grid-cols-2">
          <p><span className="text-ink-secondary">共有用途：</span><span className="text-ink">{folderSummary(counts.filter(folder => folder.count === items.length))}</span></p>
          <p><span className="text-ink-secondary">混合状态：</span><span className="text-ink">{mixedText}</span></p>
        </div>
        <p id="batch-folder-description" className="rounded-lg border border-warn/30 bg-warn/5 p-3 text-sm leading-6 text-ink">
          选择「保存分类」后，会用下面勾选的集合完整替换这 {items.length} 条素材的全部用途。
          部分素材已有但未勾选的用途会被移除；空集合表示全部归入「未分类」。
        </p>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink">保存后的用途集合</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {counts.map(folder => {
              const state = folder.count === items.length ? '全部已有'
                : folder.count > 0 ? `部分已有 ${folder.count}/${items.length}` : '均无';
              return <label key={folder.id}
                className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-hairline px-3 py-2 text-sm text-ink hover:bg-surface-subtle">
                <input type="checkbox" checked={chosen.includes(folder.id)} disabled={saving}
                  aria-label={folder.label}
                  onChange={event => toggle(folder.id, event.target.checked)} />
                <span className="flex-1">{folder.label}</span>
                <span className="text-xs text-ink-tertiary">{state}</span>
              </label>;
            })}
          </div>
        </fieldset>
        {chosen.length === 0 && <p role="note" className="text-sm text-warn">
          当前为空集合：保存后这 {items.length} 条素材都会进入「未分类」，但不会被删除或限制脚本取用。
        </p>}
        {error && <p role="alert" className={`rounded-lg p-3 text-sm ${conflict ? 'border border-warn/30 bg-warn/5 text-warn' : 'bg-fail/5 text-fail'}`}>
          {conflict ? `跨窗口冲突：${error}` : error}
        </p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline p-4">
        <button type="button" className="btn-secondary" disabled={saving} onClick={onClose}>取消</button>
        <button type="button" className="btn-primary" disabled={saving}
          onClick={() => void onSave(chosen)}>
          {saving ? '保存中…' : error ? '重试保存分类' : '保存分类'}
        </button>
      </div>
    </div>
  </div>;
}

export default function FormulaMaterialBrowser({
  projectId,
  batchId,
  view,
  selectedAssetId,
  onSelectAsset,
  readOnly,
  detailContent,
}: {
  projectId: string;
  batchId: string;
  view: FormulaMaterialView;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  readOnly: boolean;
  detailContent?: ReactNode;
}) {
  const [folder, setFolder] = useState<FormulaMaterialFolderQuery>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<FormulaMaterialFolderQueryResult<FormulaMaterialViewItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchDialogOpen, setBatchDialogOpen] = useState(false);
  const selectFirst = useRef(false);
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const projectQuery = `projectId=${encodeURIComponent(projectId)}`;
  const viewUrl = `${base}/material-view?${projectQuery}`;
  const foldersPath = `${base}/material-folders`;
  const foldersUrl = `${foldersPath}?${projectQuery}`;
  const batchUrl = `${foldersPath}/batch?${projectQuery}`;
  const undoUrl = `${foldersPath}/undo?${projectQuery}`;
  const port = useMemo<FormulaMaterialFolderSavePort>(() => ({
    read: async assetId => {
      const next = await responseJson<FormulaMaterialView>(await fetch(viewUrl, { cache: 'no-store' }));
      const item = next.items.find(entry => entry.assetId === assetId);
      if (!item) throw new Error('这条素材已不在当前资料集合中');
      return {
        assetId,
        folders: item.folders,
        foldersRevision: item.foldersRevision,
        editable: next.editable,
      };
    },
    write: async (assetId, folders, expectedRevision) => {
      const response = await fetch(foldersUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId, folders, expectedRevision }),
      });
      const body = await response.json();
      if (response.status === 409 && body.code === 'conflict') {
        throw new FormulaMaterialFolderSaveConflict(body.message || '用途版本已变化');
      }
      if (!response.ok) throw new Error(body.message || '素材用途保存失败');
      return body;
    },
    readMany: async assetIds => {
      const next = await responseJson<FormulaMaterialView>(await fetch(viewUrl, { cache: 'no-store' }));
      return assetIds.map(assetId => {
        const item = next.items.find(entry => entry.assetId === assetId);
        if (!item) throw new Error('这条素材已不在当前资料集合中');
        return {
          assetId,
          folders: item.folders,
          foldersRevision: item.foldersRevision,
          editable: next.editable,
        };
      });
    },
    writeBatch: async items => {
      const response = await fetch(batchUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const body = await response.json();
      if (response.status === 409 && body.code === 'conflict') {
        throw new FormulaMaterialFolderSaveConflict(body.message || '所选素材的用途已变化');
      }
      if (!response.ok) throw new Error(body.message || '批量分类保存失败');
      return body;
    },
    undo: async changes => {
      const response = await fetch(undoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes }),
      });
      const body = await response.json();
      if (response.status === 409 && body.code === 'conflict') {
        throw new FormulaMaterialFolderSaveConflict(body.message || '素材用途已变化，无法撤销');
      }
      if (!response.ok) throw new Error(body.message || '撤销分类修改失败');
      return body;
    },
  }), [batchUrl, foldersUrl, undoUrl, viewUrl]);
  const manager = getFormulaMaterialFolderSaveManager(projectId, batchId);
  const { snapshot } = useFormulaMaterialFolderSave(projectId, batchId, port);

  useEffect(() => {
    manager.initialize(view.items.map(item => ({
      assetId: item.assetId,
      folders: item.folders,
      foldersRevision: item.foldersRevision,
      editable: view.editable,
    })));
  }, [manager, view]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 180);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, folder });
    if (query) params.set('q', query);
    const load = async () => {
      setLoading(true);
      setLoadError('');
      try {
        const value = await responseJson<FormulaMaterialFolderQueryResult<FormulaMaterialViewItem>>(
          await fetch(`${base}/material-folders?${params}`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        setResult(value);
        if (selectFirst.current) {
          selectFirst.current = false;
          if (value.items[0]) onSelectAsset(value.items[0].assetId);
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '读取素材文件夹失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [base, folder, onSelectAsset, projectId, query, view.revision]);

  useEffect(() => {
    if (!selectedAssetId && view.items[0]) onSelectAsset(view.items[0].assetId);
  }, [onSelectAsset, selectedAssetId, view.items]);

  const counts = useMemo(() => countMaterials(view.items, snapshot), [snapshot, view.items]);
  const effectiveFolders = (item: FormulaMaterialViewItem): FormulaMaterialFolder[] =>
    snapshot.entries[item.assetId]?.desiredFolders ?? item.folders;
  const resultReady = result?.folder === folder && result.query === query;
  const baseItems = resultReady ? result.items : view.items;
  const visibleItems = baseItems
    .map(item => ({ ...item, folders: effectiveFolders(item) }))
    .filter(item => folderMatches(item, item.folders, folder));
  const selectedBase = view.items.find(item => item.assetId === selectedAssetId) ?? null;
  const selected = selectedBase ? { ...selectedBase, folders: effectiveFolders(selectedBase) } : null;
  const selectedEntry = selected ? snapshot.entries[selected.assetId] : undefined;
  const movedOut = Boolean(selected && folder !== 'all' && folder !== 'uncategorized'
    && !selected.folders.includes(folder));
  const failed = Object.values(snapshot.entries).filter(entry => entry.phase === 'error');
  const selectedForBatch = visibleItems.filter(item => selectedIds.has(item.assetId));
  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every(item => selectedIds.has(item.assetId));
  const currentResultTotal = visibleItems.length;
  const batch = snapshot.batch;
  const undo = snapshot.undo;

  function chooseFolder(next: FormulaMaterialFolderQuery): void {
    selectFirst.current = true;
    setSelectedIds(new Set());
    setFolder(next);
  }

  function toggle(folderId: FormulaMaterialFolder, checked: boolean): void {
    if (!selected || readOnly || !view.editable) return;
    manager.toggle(selected.assetId, folderId, checked);
  }

  function toggleSelected(assetId: string): void {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId); else next.add(assetId);
      return next;
    });
  }

  function toggleSelectAll(): void {
    setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleItems.map(item => item.assetId)));
  }

  async function saveBatch(folders: FormulaMaterialFolder[]): Promise<boolean> {
    if (!selectedForBatch.length) return false;
    const completed = await manager.commitBatch(selectedForBatch.map(item => item.assetId), folders);
    if (completed.ok) {
      setSelectedIds(new Set());
      setBatchDialogOpen(false);
    }
    return completed.ok;
  }

  return <section className="overflow-hidden rounded-xl border border-hairline bg-surface" aria-label="素材文件夹浏览">
    <div className="grid h-[min(760px,calc(100dvh-330px))] min-h-[480px] grid-cols-1 xl:grid-cols-[190px_minmax(0,1fr)_380px]">
      <aside className="border-b border-hairline bg-surface-subtle p-2 xl:border-b-0 xl:border-r" aria-label="素材用途">
        <p className="px-2 py-2 text-xs font-medium text-ink-secondary">素材文件夹</p>
        <div className="flex gap-1 overflow-auto xl:block">
          <button type="button" data-testid="material-folder-all" onClick={() => chooseFolder('all')}
            aria-current={folder === 'all' ? 'page' : undefined}
            className={`flex min-w-max items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm xl:w-full ${folder === 'all' ? 'bg-accent/10 font-semibold text-accent' : 'text-ink hover:bg-surface'}`}>
            <span>全部素材</span><span className="tabular-nums text-xs text-ink-secondary">{counts.all}</span>
          </button>
          <div className="my-2 hidden h-px bg-hairline xl:block" />
          {FORMULA_MATERIAL_FOLDERS.map(item => <button type="button" key={item.id}
            data-testid={`material-folder-${item.id}`} onClick={() => chooseFolder(item.id)}
            aria-current={folder === item.id ? 'page' : undefined}
            className={`flex min-w-max items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm xl:w-full ${folder === item.id ? 'bg-accent/10 font-semibold text-accent' : 'text-ink hover:bg-surface'}`}>
            <span>{item.label}</span><span className="tabular-nums text-xs text-ink-secondary">{counts.folders[item.id]}</span>
          </button>)}
          <div className="my-2 hidden h-px bg-hairline xl:block" />
          <button type="button" data-testid="material-folder-uncategorized" onClick={() => chooseFolder('uncategorized')}
            aria-current={folder === 'uncategorized' ? 'page' : undefined}
            className={`flex min-w-max items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm xl:w-full ${folder === 'uncategorized' ? 'bg-accent/10 font-semibold text-accent' : 'text-ink hover:bg-surface'}`}>
            <span>未分类</span><span className="tabular-nums text-xs text-ink-secondary">{counts.uncategorized}</span>
          </button>
        </div>
        <p className="mt-3 hidden px-2 text-xs leading-5 text-ink-tertiary xl:block">
          一条素材可同时属于多类。全部素材按素材身份计数，不等于七个文件夹数量相加。
        </p>
      </aside>

      <div className="flex min-w-0 flex-col border-b border-hairline xl:border-b-0 xl:border-r">
        <div className="flex flex-wrap items-center gap-3 border-b border-hairline p-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-ink">{folderLabel(folder)}</h2>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {loading ? '正在查询…' : `${visibleItems.length} 条${query ? '匹配结果' : '素材'}`}
              {snapshot.pendingChanges > 0 ? ` · ${snapshot.pendingChanges} 条待提交` : ''}
            </p>
          </div>
          <label className="relative min-w-[170px] flex-1 sm:max-w-[240px]">
            <span className="sr-only">搜索当前文件夹</span>
            <input type="search" value={search} onChange={event => setSearch(event.target.value)}
              onInput={() => setSelectedIds(new Set())}
              aria-label="搜索当前文件夹" placeholder="搜索原文件名或画面说明"
              className="w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink" />
          </label>
          <button type="button" className="btn-secondary" aria-pressed={multiSelect}
            aria-label={multiSelect ? '退出多选' : '开启多选'}
            onClick={() => {
              setSelectedIds(new Set());
              setMultiSelect(value => !value);
            }}>
            {multiSelect ? '退出多选' : '多选'}
          </button>
        </div>
        {multiSelect && <div className="border-b border-hairline bg-surface-subtle px-3 py-2" aria-label="批量分类操作">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
            <button type="button" className="btn-secondary" disabled={loading || !visibleItems.length}
              aria-pressed={allVisibleSelected} onClick={toggleSelectAll}>
              {allVisibleSelected ? '取消全选当前结果' : '全选当前结果'}（{currentResultTotal}）
            </button>
            <span data-testid="material-batch-selected">已选 {selectedForBatch.length} 条</span>
            <button type="button" className="btn-primary" disabled={!selectedForBatch.length || loading}
              onClick={() => setBatchDialogOpen(true)}>批量调整文件夹</button>
            {selectedForBatch.length > 0 && <button type="button" className="text-accent underline"
              onClick={() => setSelectedIds(new Set())}>清空选择</button>}
            <span className="basis-full text-ink-tertiary">
              选择只决定本次批量编辑对象，不代表保留，也不限制脚本素材池。
            </span>
          </div>
          {batch?.phase === 'saving' && <p role="status" className="mt-2 text-xs text-warn">
            正在一次提交 {batch.assetIds.length} 条素材的分类…
          </p>}
          {batch?.phase === 'saved' && <p role="status" className="mt-2 text-xs text-ok">
            已一次更新 {batch.assetIds.length} 条素材的分类。
          </p>}
          {batch?.phase === 'error' && <div className="mt-2 rounded-lg border border-fail/30 bg-fail/5 p-2">
            <p role="alert" className="text-xs text-fail">
              {batch.conflict ? `跨窗口冲突：${batch.error}` : `批量保存失败：${batch.error}`}
              未选素材和其他字段均未改动。
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary"
                onClick={() => void manager.retryBatch()}>重试整批保存</button>
              <button type="button" className="btn-secondary" onClick={() => manager.dismissBatch()}>放弃批量改动</button>
            </div>
          </div>}
        </div>}
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {loadError && <p role="alert" className="mb-3 rounded-lg bg-fail/5 p-2 text-sm text-fail">{loadError}</p>}
          {visibleItems.length > 0
            ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
              {visibleItems.map(item => {
                const sourceName = item.sources[0]?.sourceName ?? item.assetId;
                const active = item.assetId === selectedAssetId;
                const entry = snapshot.entries[item.assetId];
                const checked = selectedIds.has(item.assetId);
                return <div key={item.assetId} className="relative min-w-0">
                  {multiSelect && <label className="absolute left-2 top-2 z-10 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md bg-black/75 shadow"
                    onClick={event => event.stopPropagation()}>
                    <input type="checkbox" checked={checked} aria-label={`选择素材 ${sourceName}`}
                      onChange={() => toggleSelected(item.assetId)} className="h-4 w-4 accent-accent" />
                  </label>}
                  <button type="button" data-testid={`material-card-${item.assetId}`}
                    onClick={() => onSelectAsset(item.assetId)} aria-pressed={active}
                    aria-label={`查看素材 ${sourceName}`}
                    className={`group w-full min-w-0 overflow-hidden rounded-lg border bg-surface text-left transition ${checked ? 'border-accent ring-2 ring-accent/30' : active ? 'border-accent ring-2 ring-accent/20' : 'border-hairline hover:border-ink-tertiary'}`}>
                    <span className="relative block aspect-[9/16] w-full overflow-hidden bg-surface-subtle">
                      <Image fill unoptimized sizes="(min-width: 1280px) 190px, 33vw"
                        src={`/api/live-mixcut/assets/${encodeURIComponent(item.assetId)}/thumbnail?projectId=${encodeURIComponent(projectId)}`}
                        alt="" className="object-contain" />
                      {entry?.phase === 'error' && <span className="absolute right-1.5 top-1.5 rounded bg-fail px-1.5 py-0.5 text-[10px] font-medium text-white">保存失败</span>}
                      {entry?.phase === 'saving' && <span className="absolute right-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">保存中</span>}
                    </span>
                    <span className="block p-2">
                      <span className="block truncate text-xs font-medium text-ink" title={sourceName}>{sourceName}</span>
                      <span className="mt-1 block line-clamp-2 min-h-8 text-[11px] leading-4 text-ink-secondary">
                        {item.description || '尚未分析画面，仍可取用'}
                      </span>
                      <span className="mt-1 block truncate text-[10px] text-ink-tertiary">
                        {item.folders.length ? item.folders.map(id => FORMULA_MATERIAL_FOLDERS.find(folder => folder.id === id)?.label).join('、') : '未分类'}
                      </span>
                    </span>
                  </button>
                </div>;
              })}
            </div>
            : <div className="flex min-h-64 flex-col items-center justify-center px-4 text-center">
              <p className="text-sm font-medium text-ink">{query ? '当前文件夹没有匹配素材' : '这个文件夹还没有素材'}</p>
              <p className="mt-1 text-xs text-ink-secondary">可以换个关键词，或到「全部素材」继续查看；未分类不会删除素材。</p>
              {query && <button type="button" className="btn-secondary mt-3" onClick={() => setSearch('')}>清除搜索</button>}
            </div>}
        </div>
        <div className="border-t border-hairline px-3 py-1.5 text-xs text-ink-secondary">
          <div className="flex min-h-7 flex-wrap items-center gap-3">
            <span>{snapshot.state === 'saving' ? '正在保存分类改动' : snapshot.state === 'error' ? '有分类未保存' : '分类修改会自动保存'}</span>
            <button type="button" data-testid="material-undo"
              className="text-accent underline disabled:cursor-not-allowed disabled:text-ink-tertiary disabled:no-underline"
              disabled={undo?.phase !== 'ready'} onClick={() => void manager.undo()}>
              {undo?.phase === 'undoing' ? '正在撤销分类修改…'
                : `撤销最近一次${undo?.kind === 'batch' ? `批量（${undo.assetIds.length} 条）` : ''}修改`}
            </button>
            {undo?.phase === 'saved' && <span role="status" className="text-ok">已撤销最近一次分类修改</span>}
            <span className="ml-auto">全部 {counts.all} · 未分类 {counts.uncategorized}</span>
          </div>
          {undo?.phase === 'error' && <div className="mt-1 rounded-lg border border-fail/30 bg-fail/5 p-2">
            <p role="alert" className="text-fail">
              {undo.conflict ? `跨窗口冲突：${undo.error}` : `撤销失败：${undo.error}`}
              未覆盖其他窗口的新修改。
            </p>
            <div className="mt-2 flex gap-2">
              {!undo.conflict && <button type="button" className="btn-secondary"
                onClick={() => void manager.undo()}>重试撤销</button>}
              <button type="button" className="btn-secondary" onClick={() => manager.dismissUndo()}>
                {undo.conflict ? '关闭冲突提示' : '放弃撤销'}
              </button>
            </div>
          </div>}
        </div>
      </div>

      <aside className="min-w-0 overflow-auto p-3" aria-label="素材预览与所属文件夹">
        {selected ? <>
          <div className="relative overflow-hidden rounded-lg bg-black">
            {selected.available && selected.status !== 'archived'
              ? <video key={selected.assetId} data-testid="material-preview" controls preload="metadata"
                poster={`/api/live-mixcut/assets/${encodeURIComponent(selected.assetId)}/thumbnail?projectId=${encodeURIComponent(projectId)}`}
                src={`/api/live-mixcut/assets/${encodeURIComponent(selected.assetId)}/preview?projectId=${encodeURIComponent(projectId)}`}
                className="h-[clamp(240px,34vh,520px)] w-full object-contain" />
              : <div className="flex h-[clamp(180px,32vh,380px)] items-center justify-center px-4 text-center text-sm text-white/80">
                {selected.status === 'archived' ? '素材已归档，不能播放' : selected.sources.find(source => source.excluded) ? '预览文件已排除' : '素材文件不可用'}
              </div>}
            {movedOut && <p role="status" className="absolute inset-x-2 bottom-2 rounded bg-black/80 px-2 py-1.5 text-xs text-white">
              已移出「{folderLabel(folder)}」，预览和播放位置保留
            </p>}
          </div>
          <div className="mt-2">
            <p className="break-all text-sm font-medium text-ink">{selected.sources[0]?.sourceName}</p>
            <p className="mt-1 text-xs text-ink-secondary">
              {selected.codes[0]?.logicalCode ?? '未编号'} · {selected.description || '尚未分析画面'}
              {selected.sources.length > 1 ? ` · 同一素材 ${selected.sources.length} 个来源` : ''}
            </p>
          </div>
          <section className="mt-3 rounded-lg border border-hairline p-3" aria-label="所属文件夹">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">所属文件夹</h3>
              <span role="status" data-testid="material-folder-save-status"
                className={`text-xs ${selectedEntry?.phase === 'error' ? 'text-fail' : selectedEntry?.phase === 'saving' ? 'text-warn' : 'text-ok'}`}>
                {statusText(selectedEntry)}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              {FORMULA_MATERIAL_FOLDERS.map(item => <label key={item.id}
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-ink hover:bg-surface-subtle">
                <input type="checkbox" checked={selected.folders.includes(item.id)}
                  disabled={readOnly || !view.editable}
                  onChange={event => toggle(item.id, event.target.checked)} />
                <span>{item.label}</span>
              </label>)}
            </div>
            <p className="mt-2 text-xs leading-5 text-ink-tertiary">勾选立即保存。全部取消即进入未分类，不代表删除或弃用。</p>
            {selectedEntry?.phase === 'error' && <div className="mt-2 rounded-lg bg-fail/5 p-2">
              <p role="alert" className="text-xs text-fail">{selectedEntry.error}</p>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn-secondary" onClick={() => manager.retry(selected.assetId)}>重试保存</button>
                <button type="button" className="btn-secondary" onClick={() => manager.discard(selected.assetId)}>撤销未保存改动</button>
              </div>
            </div>}
          </section>
          {failed.length > 0 && failed.some(entry => entry.assetId !== selected.assetId) && <div className="mt-2 rounded-lg border border-fail/30 bg-fail/5 p-2">
            <p className="text-xs font-medium text-fail">还有 {failed.length} 条素材保存失败</p>
            <ul className="mt-1 space-y-1">{failed.map(entry => {
              const item = view.items.find(candidate => candidate.assetId === entry.assetId);
              return <li key={entry.assetId} className="flex items-center gap-2 text-xs text-ink-secondary">
                <button type="button" className="min-w-0 flex-1 truncate text-left underline" onClick={() => onSelectAsset(entry.assetId)}>
                  {item?.sources[0]?.sourceName ?? entry.assetId}
                </button>
                <button type="button" className="text-accent" onClick={() => manager.retry(entry.assetId)}>重试</button>
              </li>;
            })}</ul>
          </div>}
          {detailContent && <div className="mt-3 border-t border-hairline pt-3">{detailContent}</div>}
        </> : <div className="flex min-h-64 items-center justify-center text-sm text-ink-secondary">选择左侧素材查看完整预览</div>}
      </aside>
    </div>
    {batchDialogOpen && selectedForBatch.length > 0 && <BatchFolderDialog
      key={selectedForBatch.map(item => item.assetId).join(':')}
      items={selectedForBatch}
      saving={batch?.phase === 'saving'}
      error={batch?.phase === 'error' ? batch.error : null}
      conflict={batch?.phase === 'error' ? batch.conflict : false}
      onClose={() => {
        if (batch?.phase !== 'saving') {
          setBatchDialogOpen(false);
          if (batch?.phase === 'error') manager.dismissBatch();
        }
      }}
      onSave={saveBatch}
    />}
  </section>;
}
