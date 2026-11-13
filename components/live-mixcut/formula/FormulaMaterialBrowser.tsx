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
  const selectFirst = useRef(false);
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const projectQuery = `projectId=${encodeURIComponent(projectId)}`;
  const viewUrl = `${base}/material-view?${projectQuery}`;
  const foldersUrl = `${base}/material-folders?${projectQuery}`;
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
  }), [foldersUrl, viewUrl]);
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

  function chooseFolder(next: FormulaMaterialFolderQuery): void {
    selectFirst.current = true;
    setFolder(next);
  }

  function toggle(folderId: FormulaMaterialFolder, checked: boolean): void {
    if (!selected || readOnly || !view.editable) return;
    manager.toggle(selected.assetId, folderId, checked);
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
              aria-label="搜索当前文件夹" placeholder="搜索原文件名或画面说明"
              className="w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink" />
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {loadError && <p role="alert" className="mb-3 rounded-lg bg-fail/5 p-2 text-sm text-fail">{loadError}</p>}
          {visibleItems.length > 0
            ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
              {visibleItems.map(item => {
                const sourceName = item.sources[0]?.sourceName ?? item.assetId;
                const active = item.assetId === selectedAssetId;
                const entry = snapshot.entries[item.assetId];
                return <button type="button" key={item.assetId} data-testid={`material-card-${item.assetId}`}
                  onClick={() => onSelectAsset(item.assetId)} aria-pressed={active}
                  aria-label={`查看素材 ${sourceName}`}
                  className={`group min-w-0 overflow-hidden rounded-lg border bg-surface text-left transition ${active ? 'border-accent ring-2 ring-accent/20' : 'border-hairline hover:border-ink-tertiary'}`}>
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
                </button>;
              })}
            </div>
            : <div className="flex min-h-64 flex-col items-center justify-center px-4 text-center">
              <p className="text-sm font-medium text-ink">{query ? '当前文件夹没有匹配素材' : '这个文件夹还没有素材'}</p>
              <p className="mt-1 text-xs text-ink-secondary">可以换个关键词，或到「全部素材」继续查看；未分类不会删除素材。</p>
              {query && <button type="button" className="btn-secondary mt-3" onClick={() => setSearch('')}>清除搜索</button>}
            </div>}
        </div>
        <div className="flex min-h-9 flex-wrap items-center gap-3 border-t border-hairline px-3 py-1.5 text-xs text-ink-secondary">
          <span>{snapshot.state === 'saving' ? '正在保存分类改动' : snapshot.state === 'error' ? '有分类未保存' : '分类修改会自动保存'}</span>
          <span className="ml-auto">全部 {counts.all} · 未分类 {counts.uncategorized}</span>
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
  </section>;
}
