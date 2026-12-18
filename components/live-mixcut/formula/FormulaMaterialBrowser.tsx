'use client';

import { videoBoundaryAudioLabel } from '@/lib/media-core/effective-boundary-policy';
import {
  formatBoundarySeconds,
  formulaBoundaryEdgeLabel,
  formulaBoundaryGapMessages,
  formulaBoundaryHeadline,
  formulaBoundaryUserSummary,
  formulaBoundaryVersionLabel,
  humanizeBoundaryDetail,
  humanizeBoundaryDetails,
} from '@/lib/live-mixcut/formula/material-boundary-presentation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Image from 'next/image';
import { Icon } from '@/components/ui/Icon';
import {
  FORMULA_MATERIAL_FOLDERS,
  type FormulaMaterialFolder,
  type FormulaMaterialFolderCounts,
  type FormulaMaterialFolderQuery,
  type FormulaMaterialFolderQueryResult,
} from '@/lib/live-mixcut/formula/material-folders';
import type { FormulaMaterialView, FormulaMaterialViewItem, FormulaMaterialViewSource } from '@/lib/live-mixcut/formula/material-view';
import type { FormulaMaterialNoteItem } from '@/lib/live-mixcut/formula/material-notes';
import type { FormulaMaterialSavedDetailChange } from '@/lib/live-mixcut/formula/material-details-contract';
import {
  FormulaMaterialFolderSaveConflict,
  getFormulaMaterialFolderSaveManager,
  type FormulaMaterialFolderSaveSnapshot,
  type FormulaMaterialFolderSavePort,
} from './material-folder-save';
import { useFormulaMaterialFolderSave } from './use-material-folder-save';
import styles from './formula-material-browser.module.css';
import FormulaMaterialDetailsDialog from './FormulaMaterialDetailsDialog';

type TileSize = 'small' | 'medium' | 'large';
type BrowserViewMode = 'grid' | 'list';
const MATERIAL_PAGE_SIZE = 60;

// 桌面桥接是外部环境事实；浏览器与 SSR 永远没有。用外部存储读取，避免在
// effect 里同步 setState 造成级联渲染。
const subscribeDesktopBridge = () => () => {};
const readDesktopBridgeAvailability = (): boolean => (
  typeof window === 'undefined'
    ? false
    : Boolean((window as Window & { desktopBridge?: unknown }).desktopBridge)
);
const readServerDesktopBridgeAvailability = (): boolean => false;

interface BrowsePosition {
  page: number;
  scrollTop: number;
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '素材文件夹操作失败');
  return body as T;
}

function folderMatches(item: FormulaMaterialViewItem, folders: readonly FormulaMaterialFolder[],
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

function folderSummary(folders: readonly FormulaMaterialFolder[]): string {
  if (!folders.length) return '未分类';
  return folders.map(id => FORMULA_MATERIAL_FOLDERS.find(folder => folder.id === id)?.label).filter(Boolean).join('、');
}

function usRangeText(startUs: number | null, endUs: number | null): string {
  if (startUs === null || endUs === null) return '未完成';
  const text = (us: number) => (us / 1_000_000).toFixed(3).replace(/\.?0+$/, '');
  return `${text(startUs)}–${text(endUs)} 秒`;
}

function usSecondsText(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${(value / 1_000_000).toFixed(2)} 秒`;
}

function statusText(entry: FormulaMaterialFolderSaveSnapshot['entries'][string] | undefined): string {
  if (!entry) return '勾选即保存';
  if (entry.phase === 'saving') return '保存中…';
  if (entry.phase === 'error') return '保存失败';
  if (entry.phase === 'saved') return '已保存';
  return '勾选即保存';
}

function formatSeconds(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0:00';
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return Boolean((target as HTMLElement | null)?.closest(
    'input,textarea,select,button,a,summary,[contenteditable="true"],[role="button"],[role="checkbox"],[role="slider"],[role="menuitem"]',
  ));
}

function materialThumbnailUrl(projectId: string, assetId: string): string {
  return `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/thumbnail?projectId=${encodeURIComponent(projectId)}&fit=source`;
}

interface MaterialVideoProps {
  assetId: string;
  projectId: string;
  batchId: string;
  proxyDialogOpen: boolean;
  sourceName: string;
  initialTime: number;
  shouldPlay: boolean;
  rangeEndUs: number | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  testId: string;
  className: string;
  onTime: (seconds: number) => void;
  onDuration: (seconds: number) => void;
  onPlayingChange: (playing: boolean) => void;
}

/**
 * 同一时刻只挂载一个真实媒体节点。主预览、大预览和移动抽屉切换时，
 * 旧节点先卸载，新节点从统一时间与播放状态恢复，不会出现双重声音。
 */
function MaterialVideo({
  assetId, projectId, batchId, proxyDialogOpen, sourceName, initialTime, shouldPlay, rangeEndUs, videoRef,
  testId, className, onTime, onDuration, onPlayingChange,
}: MaterialVideoProps) {
  const activeRef = useRef(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const mountedVideo = videoRef.current;
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      if (!mountedVideo) return;
      mountedVideo.pause();
      mountedVideo.removeAttribute('src');
      mountedVideo.load();
    };
  }, [videoRef]);

  // 首条素材可能在开启代理前就预加载失败。关闭窗口后只查当前素材，
  // 若提前关闭则跟到队列结束。一次失败只自动重载一次，避免坏文件循环请求。
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !loadFailed || proxyDialogOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const params = new URLSearchParams({ projectId, assetId });
    const check = async () => {
      const response = await fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?${params}`,
        { cache: 'no-store', signal });
      if (!response.ok) return;
      const state = await response.json() as { proxyReadable: boolean; queued: boolean; status: string };
      if (signal.aborted || videoRef.current !== video) return;
      if (state.proxyReadable) {
        if (video.error) video.load();
      } else if (state.queued || state.status === 'generating') {
        timer = window.setTimeout(() => { void check().catch(() => undefined); }, 1500);
      }
    };
    void check().catch(() => undefined);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [assetId, batchId, loadFailed, projectId, proxyDialogOpen, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (shouldPlay && video.paused) {
      // 同一素材的地址不会随代理生成改变，play() 本身不会重试已失败的加载。
      if (video.error) video.load();
      void video.play().catch(() => {
        if (activeRef.current) onPlayingChange(false);
      });
    } else if (!shouldPlay && !video.paused) {
      video.pause();
    }
  }, [onPlayingChange, shouldPlay, videoRef]);

  const sourceUrl = `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/preview?projectId=${encodeURIComponent(projectId)}`;
  const thumbnailUrl = materialThumbnailUrl(projectId, assetId);
  return <video
    ref={videoRef}
    data-testid={testId}
    aria-label={`播放素材 ${sourceName}`}
    controls
    playsInline
    preload="metadata"
    poster={thumbnailUrl}
    src={sourceUrl}
    className={className}
    onLoadedData={() => setLoadFailed(false)}
    onLoadedMetadata={event => {
      const video = event.currentTarget;
      onDuration(video.duration);
      const target = Number.isFinite(initialTime) ? Math.min(Math.max(0, initialTime), Math.max(0, video.duration || initialTime)) : 0;
      if (target > 0.01) video.currentTime = target;
      if (shouldPlay) {
        void video.play().catch(() => {
          if (activeRef.current) onPlayingChange(false);
        });
      }
    }}
    onTimeUpdate={event => {
      if (!activeRef.current) return;
      const video = event.currentTarget;
      const end = rangeEndUs;
      if (end !== null && video.currentTime * 1_000_000 >= end - 30_000) {
        video.pause();
        onTime(end / 1_000_000);
        onPlayingChange(false);
        return;
      }
      onTime(video.currentTime);
    }}
    onDurationChange={event => {
      if (activeRef.current) onDuration(event.currentTarget.duration);
    }}
    onPlay={() => { if (activeRef.current) onPlayingChange(true); }}
    onPause={() => { if (activeRef.current) onPlayingChange(false); }}
    onEnded={() => { if (activeRef.current) onPlayingChange(false); }}
    onError={() => {
      if (!activeRef.current) return;
      setLoadFailed(true);
      onPlayingChange(false);
    }}
  />;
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
  proxyDialogOpen,
  view,
  selectedAssetId,
  onSelectAsset,
  readOnly,
  onEnterScripts,
  stepActive,
  analysisStatusByAsset = {},
  sidebarFooter,
  statusPanel,
  usageControl,
  boundaryReviewControl,
  detailNote,
  onReloadDetails,
  openDetailsRequest,
  locateRequest,
}: {
  projectId: string;
  batchId: string;
  proxyDialogOpen: boolean;
  view: FormulaMaterialView;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  readOnly: boolean;
  /** 直接进入脚本页；只做导航，不做播放、浏览或审核检查。 */
  onEnterScripts?: () => void;
  /** 当前画面资料与最近一轮失败记录合成的逐条状态。 */
  stepActive: boolean;
  analysisStatusByAsset?: Readonly<Record<string, 'completed' | 'failed' | 'pending'>>;
  sidebarFooter?: ReactNode;
  statusPanel?: ReactNode;
  usageControl?: ReactNode;
  boundaryReviewControl?: ReactNode;
  detailNote?: FormulaMaterialNoteItem | null;
  onReloadDetails: () => Promise<void>;
  /**
   * 外部要求打开某条素材的片段／说明编辑器（就绪清单、生成设置缺口入口）。
   * 只负责选中并展开现有编辑器，不改任何素材状态。
   */
  openDetailsRequest?: { assetId: string; nonce: number } | null;
  /** 工单 07：卖点库定位候选/素材证据；清掉会隐藏目标的搜索/文件夹筛选，翻到目标页并滚动聚焦卡片。 */
  locateRequest?: { assetId: string; nonce: number; logicalCode?: string } | null;
}) {
  const [folder, setFolder] = useState<FormulaMaterialFolderQuery>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Pick<FormulaMaterialFolderQueryResult<FormulaMaterialViewItem>, 'folder' | 'query' | 'items'> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [multiSelectEnabled, setMultiSelect] = useState(false);
  const canEdit = !readOnly && view.editable;
  const multiSelect = canEdit && multiSelectEnabled;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchDialogOpen, setBatchDialogOpen] = useState(false);
  const [tileSize, setTileSize] = useState<TileSize>('medium');
  const [viewMode, setViewMode] = useState<BrowserViewMode>('grid');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rangeEndUs, setRangeEndUs] = useState<number | null>(null);
  const [navigationAnchor, setNavigationAnchor] = useState<{ assetId: string | null; index: number }>({
    assetId: selectedAssetId,
    index: 0,
  });
  const compact = useMediaQuery('(max-width: 1023px)');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showingStatus = Boolean(statusPanel);
  const [detailsNotice, setDetailsNotice] = useState('');
  const [locateNotice, setLocateNotice] = useState('');
  const handledLocateNonceRef = useRef(0);
  const pendingLocateRef = useRef<{ assetId: string; nonce: number; logicalCode?: string; cleared: string[] } | null>(null);
  const [locateTick, setLocateTick] = useState(0);
  const [relocatingSourceId, setRelocatingSourceId] = useState<string | null>(null);
  const [relocateError, setRelocateError] = useState('');
  const desktopBridgeAvailable = useSyncExternalStore(
    subscribeDesktopBridge,
    readDesktopBridgeAvailability,
    readServerDesktopBridgeAvailability,
  );
  const lastSelectedRef = useRef(selectedAssetId);
  const rootRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackStageRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const expandTriggerRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const mobileTriggerRef = useRef<HTMLElement | null>(null);
  const cardsScrollRef = useRef<HTMLDivElement | null>(null);
  const browsePositionsRef = useRef(new Map<string, BrowsePosition>());
  const pendingFolderPositionRef = useRef<BrowsePosition | null>(null);
  const pendingScrollRestoreRef = useRef<BrowsePosition | null>(null);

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
    undoMaterial: async change => {
      const response = await fetch(undoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'material', change }),
      });
      const body = await response.json();
      if (response.status === 409 && body.code === 'conflict' && !body.message?.includes('冻结')) {
        throw new FormulaMaterialFolderSaveConflict(body.message || '素材资料已变化，无法撤销');
      }
      if (!response.ok) throw new Error(body.message || '撤销素材资料修改失败');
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
    if (pendingLocateRef.current) return;
    const timer = setTimeout(() => {
      setPage(1);
      pendingScrollRestoreRef.current = { page: 1, scrollTop: 0 };
      setQuery(search.trim());
    }, 180);
    return () => clearTimeout(timer);
  }, [search]);

  // 工单 07：从卖点库点击候选/素材证据 → 定位原素材库并选中；清除会隐藏目标的筛选并给出可恢复提示。
  /* eslint-disable react-hooks/set-state-in-effect -- 定位素材时一次性同步筛选、选中与定位提示 */
  useEffect(() => {
    const request = locateRequest;
    if (!request?.assetId || request.nonce === handledLocateNonceRef.current) return;
    const target = view.items.find(item => item.assetId === request.assetId);
    handledLocateNonceRef.current = request.nonce;
    if (!target) {
      setLocateNotice(`素材 ${request.logicalCode || request.assetId} 不在本批素材库（可能已移出或未登记），未定位；请返回卖点库核对或重新登记素材。`);
      return;
    }
    const cleared: string[] = [];
    if (folder !== 'all') cleared.push(`素材文件夹「${folderLabel(folder)}」`);
    if (search.trim() || query) cleared.push(`搜索「${search.trim() || query}」`);
    setSelectedIds(new Set());
    setDetailsOpen(false);
    setExpanded(false);
    if (search) setSearch('');
    if (query) setQuery('');
    setFolder('all');
    pendingLocateRef.current = { assetId: request.assetId, nonce: request.nonce, logicalCode: request.logicalCode, cleared };
    const targetCode = request.logicalCode || target.codes[0]?.logicalCode || target.assetId;
    lastSelectedRef.current = request.assetId;
    setCurrentTime(target.usableInUs === null ? 0 : target.usableInUs / 1_000_000);
    setRangeEndUs(target.usableInUs !== null && target.usableOutUs !== null && target.usableOutUs > target.usableInUs
      ? target.usableOutUs : null);
    setPlaying(false);
    onSelectAsset(request.assetId);
    setLocateNotice(`已定位并选中素材 ${targetCode}${cleared.length ? `；为显示目标已清除：${cleared.join('、')}` : ''}。`);
    setLocateTick(value => value + 1);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 以 locateRequest 字段为键，避免对象身份每次渲染变化重复定位
  }, [locateRequest?.assetId, locateRequest?.nonce, locateRequest?.logicalCode, view.items, folder, search, query, onSelectAsset]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, folder });
    if (query) params.set('q', query);
    const load = async () => {
      setLoading(true);
      setLoadError('');
      try {
        // 首屏已经持有完整素材视图，无筛选时直接复用。
        const value = folder === 'all' && !query ? { folder, query, items: view.items }
          : await responseJson<FormulaMaterialFolderQueryResult<FormulaMaterialViewItem>>(
            await fetch(`${base}/material-folders?${params}`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        setResult(value);
        const pending = pendingFolderPositionRef.current;
        pendingFolderPositionRef.current = null;
        if (pending) {
          const nextPageCount = Math.max(1, Math.ceil(value.items.length / MATERIAL_PAGE_SIZE));
          const nextPage = Math.min(Math.max(1, pending.page), nextPageCount);
          const firstOnPage = value.items[(nextPage - 1) * MATERIAL_PAGE_SIZE];
          setPage(nextPage);
          if (firstOnPage) {
            lastSelectedRef.current = firstOnPage.assetId;
            setCurrentTime(firstOnPage.usableInUs === null ? 0 : firstOnPage.usableInUs / 1_000_000);
            setPlaying(false);
            setRangeEndUs(firstOnPage.usableInUs !== null && firstOnPage.usableOutUs !== null
              && firstOnPage.usableOutUs > firstOnPage.usableInUs ? firstOnPage.usableOutUs : null);
            onSelectAsset(firstOnPage.assetId);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '读取素材文件夹失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [base, folder, onSelectAsset, projectId, query, view]);

  useEffect(() => {
    if (selectedAssetId || !view.items[0]) return;
    onSelectAsset(view.items[0].assetId);
  }, [onSelectAsset, selectedAssetId, view.items]);

  useEffect(() => {
    if (lastSelectedRef.current === selectedAssetId) return;
    lastSelectedRef.current = selectedAssetId;
    setCurrentTime(0);
    setDuration(0);
    setPlaying(false);
    setRangeEndUs(null);
  }, [selectedAssetId]);

  useEffect(() => {
    if (!expanded) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const frame = window.requestAnimationFrame(() => playbackStageRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      if (dialog.open) dialog.close();
    };
  }, [expanded]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries[0]?.isIntersecting) {
        videoRef.current?.pause();
        setPlaying(false);
      }
    }, { threshold: 0.04 });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (!document.hidden) return;
      videoRef.current?.pause();
      setPlaying(false);
    };
    const onWindowBlur = () => {
      videoRef.current?.pause();
      setPlaying(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    const currentVideo = videoRef.current;
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      currentVideo?.pause();
    };
  }, []);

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
  const effectiveInUs = selected?.usableInUs ?? null;
  const effectiveOutUs = selected?.usableOutUs ?? null;
  const effectiveRange = effectiveInUs !== null && effectiveOutUs !== null && effectiveOutUs > effectiveInUs
    ? { inUs: effectiveInUs, outUs: effectiveOutUs } : null;
  const boundary = selected?.automaticBoundary ?? selected?.analysis?.boundary ?? null;
  const boundaryVersion = selected?.analysis?.boundaryVersion ?? (boundary?.automaticFacts ? 'luna_boundary_facts' : null);
  const boundaryIssues = selected?.analysis?.boundaryIssues ?? [];
  const boundaryStatusLabel = selected ? formulaBoundaryHeadline({
    boundary,
    version: boundaryVersion,
    issues: boundaryIssues,
    analysisPresent: Boolean(selected.analysis),
    analysisLegacy: Boolean(selected.analysis?.legacy),
    manualStatus: selected.rangeStatus,
  }) : null;
  const boundaryGapMessages = selected ? formulaBoundaryGapMessages({
    boundary,
    version: boundaryVersion,
    issues: boundaryIssues,
    analysisPresent: Boolean(selected.analysis),
    analysisLegacy: Boolean(selected.analysis?.legacy),
    manualStatus: selected.rangeStatus,
    manualIssue: selected.manualRangeIssue,
  }) : [];
  const automaticFacts = boundary?.automaticFacts ?? null;
  const resolvedReviewedRange = automaticFacts?.reviewedRangeUs ?? null;
  const resolvedFinalRange = automaticFacts?.finalRangeUs ?? null;
  const resolvedRenderRange = automaticFacts?.renderRangeUs
    ?? (effectiveRange ? { startUs: effectiveRange.inUs, endUs: effectiveRange.outUs } : null);
  // 抽帧覆盖来自画面观察；它只作取证，不改变 Luna 决定的范围。
  const frameCoverage = selected?.analysis?.frameCoverage ?? null;
  const reviewCoverage = boundary?.review?.request?.coverage ?? null;
  const manualCurrent = selected?.rangeStatus === 'current';
  const manualRange = manualCurrent && selected?.range?.ranges[0]
    ? { startUs: selected.range.ranges[0].inUs, endUs: selected.range.ranges[0].outUs }
    : null;
  const boundarySummary = selected ? formulaBoundaryUserSummary({
    boundary,
    version: boundaryVersion,
    issues: boundaryIssues,
    analysisPresent: Boolean(selected.analysis),
    analysisLegacy: Boolean(selected.analysis?.legacy),
    manualStatus: selected.rangeStatus,
    manualRange,
    usableRange: effectiveRange ? { startUs: effectiveRange.inUs, endUs: effectiveRange.outUs } : null,
  }) : null;
  const boundaryNotes = humanizeBoundaryDetails(boundary?.corrections ?? [])
    .filter(noteText => !boundaryGapMessages.includes(noteText));
  const boundaryStartReason = boundary?.evidence.startReason
    ? humanizeBoundaryDetail(boundary.evidence.startReason)
    : null;
  const boundaryEndReason = boundary?.evidence.endReason
    ? humanizeBoundaryDetail(boundary.evidence.endReason)
    : null;
  const previewUsesEffective = Boolean(effectiveRange && rangeEndUs === effectiveOutUs);
  const selectedEntry = selected ? snapshot.entries[selected.assetId] : undefined;
  const selectedVisibleIndex = visibleItems.findIndex(item => item.assetId === selectedAssetId);
  const anchorIndex = navigationAnchor.assetId === selectedAssetId
    ? Math.min(navigationAnchor.index, visibleItems.length)
    : Math.min(selectedVisibleIndex >= 0 ? selectedVisibleIndex : 0, visibleItems.length);
  const previousIndex = selectedVisibleIndex >= 0 ? selectedVisibleIndex - 1 : anchorIndex - 1;
  const nextIndex = selectedVisibleIndex >= 0 ? selectedVisibleIndex + 1 : anchorIndex;
  const canPrevious = visibleItems.length > 0 && previousIndex >= 0 && previousIndex < visibleItems.length;
  const canNext = visibleItems.length > 0 && nextIndex >= 0 && nextIndex < visibleItems.length;
  const movedOut = Boolean(selected && !folderMatches(selected, selected.folders, folder));
  const failed = Object.values(snapshot.entries).filter(entry => entry.phase === 'error');
  const selectedForBatch = visibleItems.filter(item => selectedIds.has(item.assetId));
  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every(item => selectedIds.has(item.assetId));
  const currentResultTotal = visibleItems.length;
  const pageCount = Math.max(1, Math.ceil(currentResultTotal / MATERIAL_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * MATERIAL_PAGE_SIZE;
  const pageItems = visibleItems.slice(pageStart, pageStart + MATERIAL_PAGE_SIZE);
  const batch = snapshot.batch;
  const undo = snapshot.undo;
  // 筛选清空后结果就绪：翻到目标所在页、滚动聚焦目标卡片，不静默丢目标。
  useEffect(() => {
    const pending = pendingLocateRef.current;
    if (!pending || !resultReady || folder !== 'all' || query !== '') return;
    const visibleIndex = visibleItems.findIndex(item => item.assetId === pending.assetId);
    if (visibleIndex < 0) {
      pendingLocateRef.current = null;
      setLocateNotice(current => current || `素材 ${pending.logicalCode || pending.assetId} 不在当前素材视图（可能被隐藏或已移出），请检查素材库。`);
      return;
    }
    const targetPage = Math.floor(visibleIndex / MATERIAL_PAGE_SIZE) + 1;
    if (page !== targetPage) { setPage(targetPage); return; }
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        const current = pendingLocateRef.current;
        if (!current || current.assetId !== pending.assetId || current.nonce !== pending.nonce) return;
        const root = rootRef.current;
        if (!root) return;
        pendingLocateRef.current = null;
        const card = root.querySelector<HTMLElement>(`[data-testid="material-card-${CSS.escape(current.assetId)}"]`);
        if (card) {
          card.scrollIntoView({ block: 'center', inline: 'nearest' });
          card.focus({ preventScroll: true });
        } else {
          setLocateNotice(notice => notice || `素材 ${current.logicalCode || current.assetId} 已选中，但目标卡片当前不可见；请检查筛选或分页。`);
        }
      });
    });
    return () => { window.cancelAnimationFrame(first); if (second) window.cancelAnimationFrame(second); };
  }, [resultReady, folder, query, visibleItems, page, locateTick]);
  const positionLabel = selectedVisibleIndex >= 0
    ? `${selectedVisibleIndex + 1} / ${visibleItems.length}`
    : movedOut && visibleItems.length
      ? `已移出 · ${visibleItems.length}`
      : `${visibleItems.length} 条`;
  const available = Boolean((selected?.available || selected?.offlineProxyAvailable) && selected.status !== 'archived');
  const inlinePlayerVisible = stepActive && !detailsOpen && (expanded ? false : compact ? mobilePreviewOpen : true);
  const sourceName = selected?.sources[0]?.sourceName ?? '';
  const sourceIssues = selected?.sources.filter(source => source.health !== 'healthy') ?? [];
  const relocatableIssues = sourceIssues.filter(source => source.sourceId && source.sourceKind === 'linked');
  const changedSource = sourceIssues.some(source => source.health === 'changed');

  useEffect(() => {
    if (page <= pageCount) return;
    const timer = window.setTimeout(() => setPage(current => Math.min(current, pageCount)), 0);
    return () => window.clearTimeout(timer);
  }, [page, pageCount]);

  // 外部要求打开某条素材的片段／说明：先选中，再展开现有编辑器。
  // 只读批次沿用「修改输入」流程，这里不强行打开不能保存的对话框。
  const openDetailsNonce = openDetailsRequest?.nonce ?? 0;
  const handledOpenNonceRef = useRef(0);
  useEffect(() => {
    const target = openDetailsRequest?.assetId;
    if (!target || !canEdit) return;
    // 只处理一次新的请求；素材刷新（保存后重新读取）不能让编辑器再次弹开。
    if (handledOpenNonceRef.current === openDetailsNonce) return;
    if (!view.items.some(item => item.assetId === target)) return;
    handledOpenNonceRef.current = openDetailsNonce;
    // 延后一拍发起，避免在 effect 体内同步写状态造成级联渲染。
    const timer = window.setTimeout(() => {
      onSelectAsset(target);
      setDetailsOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openDetailsNonce, openDetailsRequest?.assetId, onSelectAsset, canEdit, view.items]);

  useEffect(() => {
    if (!resultReady || !pendingScrollRestoreRef.current) return;
    const target = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const scroller = cardsScrollRef.current;
        if (scroller) scroller.scrollTop = Math.min(target.scrollTop, scroller.scrollHeight);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [currentPage, folder, query, resultReady]);

  function chooseFolder(next: FormulaMaterialFolderQuery): void {
    const currentContext = `${folder}\u0000${query}`;
    const nextContext = `${next}\u0000${query}`;
    browsePositionsRef.current.set(currentContext, {
      page: currentPage,
      scrollTop: cardsScrollRef.current?.scrollTop ?? 0,
    });
    const saved = browsePositionsRef.current.get(nextContext) ?? { page: 1, scrollTop: 0 };
    pendingFolderPositionRef.current = saved;
    pendingScrollRestoreRef.current = saved;
    setSelectedIds(new Set());
    setPage(saved.page);
    setFolder(next);
  }

  function changePage(next: number): void {
    const target = Math.min(Math.max(1, next), pageCount);
    if (target === currentPage) return;
    setPage(target);
    window.requestAnimationFrame(() => {
      const scroller = cardsScrollRef.current;
      if (scroller) scroller.scrollTop = 0;
    });
  }

  function toggle(folderId: FormulaMaterialFolder, checked: boolean): void {
    if (!selected || !canEdit) return;
    const visibleIndex = visibleItems.findIndex(item => item.assetId === selected.assetId);
    if (visibleIndex >= 0) setNavigationAnchor({ assetId: selected.assetId, index: visibleIndex });
    manager.toggle(selected.assetId, folderId, checked);
  }

  function toggleFromCategoryInput(folderId: FormulaMaterialFolder, input: HTMLInputElement): void {
    const panel = input.closest<HTMLElement>('[data-material-category-panel]');
    const hadFocus = document.activeElement === input;
    toggle(folderId, input.checked);
    if (!hadFocus) return;
    window.requestAnimationFrame(() => {
      const current = panel?.isConnected
        ? panel.querySelector<HTMLInputElement>(`input[data-folder-id="${folderId}"]`)
        : null;
      if (current && document.activeElement !== current) current.focus();
    });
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
    if (!canEdit || !selectedForBatch.length) return false;
    const completed = await manager.commitBatch(selectedForBatch.map(item => item.assetId), folders);
    if (completed.ok) {
      setSelectedIds(new Set());
      setBatchDialogOpen(false);
    }
    return completed.ok;
  }

  async function undoLast(): Promise<void> {
    const kind = snapshot.undo?.kind;
    const result = await manager.undo();
    if (result.ok && kind === 'material') {
      try { await onReloadDetails(); setDetailsNotice(''); }
      catch { setDetailsNotice('已撤销，但刷新显示失败；请刷新页面核对'); }
    }
  }

  async function detailsSaved(
    change: FormulaMaterialSavedDetailChange | null,
    savedItem: FormulaMaterialViewItem,
  ): Promise<void> {
    manager.recordMaterialUndo(change);
    setDetailsNotice('已保存片段与说明');
    // 保存后保持编辑器打开：范围已在对话框内回显，可以继续核对或直接处理下一条。
    if (savedItem.usableInUs !== null && savedItem.usableOutUs !== null
      && savedItem.usableOutUs > savedItem.usableInUs) {
      const start = savedItem.usableInUs / 1_000_000;
      setCurrentTime(start);
      setRangeEndUs(savedItem.usableOutUs);
      if (videoRef.current) videoRef.current.currentTime = start;
    }
    try { await onReloadDetails(); }
    catch { setDetailsNotice('已保存，但刷新显示失败；请刷新页面核对'); }
  }

  function selectAsset(assetId: string, autoplay: boolean, openPreview = false): void {
    // 点开尚在排队的素材时，把它的预览代理提到待处理队列首位。
    void fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ action: 'prioritize', assetId }),
    }).catch(() => undefined);
    const visibleIndex = visibleItems.findIndex(item => item.assetId === assetId);
    const target = view.items.find(item => item.assetId === assetId)
      ?? visibleItems.find(item => item.assetId === assetId);
    const start = target?.usableInUs;
    const end = target?.usableOutUs;
    if (visibleIndex >= 0) {
      setNavigationAnchor({ assetId, index: visibleIndex });
      const targetPage = Math.floor(visibleIndex / MATERIAL_PAGE_SIZE) + 1;
      if (targetPage !== currentPage) {
        setPage(targetPage);
        window.requestAnimationFrame(() => {
          const scroller = cardsScrollRef.current;
          if (scroller) scroller.scrollTop = 0;
        });
      }
    }
    if (assetId !== selectedAssetId) {
      lastSelectedRef.current = assetId;
      setDuration(0);
    }
    setCurrentTime(start === null || start === undefined ? 0 : start / 1_000_000);
    setRangeEndUs(start !== null && start !== undefined && end !== null && end !== undefined
      && end > start ? end : null);
    if (videoRef.current && start !== null && start !== undefined) {
      videoRef.current.currentTime = start / 1_000_000;
    }
    setPlaying(autoplay);
    if (compact && !openPreview) {
      mobileTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    onSelectAsset(assetId);
    if (compact || openPreview) setMobilePreviewOpen(true);
    window.requestAnimationFrame(() => {
      if (!compact && !expanded) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== playbackStageRef.current && isInteractiveTarget(active)) return;
      playbackStageRef.current?.focus();
    });
  }

  function openLargePreview(): void {
    if (!selected || !available) return;
    const video = videoRef.current;
    if (video) {
      setCurrentTime(video.currentTime);
      if (!video.paused) setPlaying(true);
    }
    expandTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setExpanded(true);
  }

  function openLargeFor(item: FormulaMaterialViewItem): void {
    if ((!item.available && !item.offlineProxyAvailable) || item.status === 'archived') return;
    if (item.assetId !== selectedAssetId) {
      lastSelectedRef.current = item.assetId;
      setCurrentTime(0);
      setDuration(0);
      setPlaying(true);
      setRangeEndUs(null);
      onSelectAsset(item.assetId);
    }
    expandTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setExpanded(true);
  }

  function closeLargePreview(): void {
    const video = videoRef.current;
    if (video) setCurrentTime(video.currentTime);
    video?.pause();
    setPlaying(false);
    restoreFocusRef.current = expandTriggerRef.current;
    setExpanded(false);
  }

  function closeMobilePreview(): void {
    videoRef.current?.pause();
    setPlaying(false);
    setMobilePreviewOpen(false);
    const target = mobileTriggerRef.current;
    mobileTriggerRef.current = null;
    window.requestAnimationFrame(() => target?.focus());
  }

  function togglePlayback(): void {
    if (!selected || !available) return;
    const video = videoRef.current;
    if (video && !video.paused) {
      video.pause();
      setPlaying(false);
      return;
    }
    if (rangeEndUs !== null && currentTime * 1_000_000 >= rangeEndUs - 50_000) {
      const start = selected.usableInUs ?? 0;
      setCurrentTime(start / 1_000_000);
      if (video) video.currentTime = start / 1_000_000;
    } else if (duration > 0 && currentTime >= duration - 0.05) {
      setCurrentTime(0);
      if (video) video.currentTime = 0;
    }
    setPlaying(true);
  }

  function playEffectiveRange(): void {
    if (!selected || selected.usableInUs === null || selected.usableOutUs === null || !available) return;
    const start = selected.usableInUs / 1_000_000;
    setRangeEndUs(selected.usableOutUs);
    setCurrentTime(start);
    if (videoRef.current) videoRef.current.currentTime = start;
    setPlaying(true);
    window.requestAnimationFrame(() => playbackStageRef.current?.focus());
  }

  function playFromStart(): void {
    if (!selected || !available) return;
    setRangeEndUs(null);
    setCurrentTime(0);
    if (videoRef.current) videoRef.current.currentTime = 0;
    setPlaying(true);
    window.requestAnimationFrame(() => playbackStageRef.current?.focus());
  }

  async function relocateSource(source: FormulaMaterialViewSource): Promise<void> {
    if (!selected || !source.sourceId || source.sourceKind !== 'linked') return;
    const bridge = window.desktopBridge;
    if (!bridge) {
      setRelocateError('重新定位原片仅桌面版可用，请使用桌面端打开工作台');
      return;
    }
    setRelocatingSourceId(source.sourceId);
    setRelocateError('');
    try {
      const result = await bridge.relocateLinkedSource(selected.assetId, source.sourceId);
      if (!result.relocated) return;
      setDetailsNotice('已重新定位原片');
      await onReloadDetails();
    } catch (error) {
      setRelocateError(error instanceof Error ? error.message : '原片重新定位失败');
    } finally {
      setRelocatingSourceId(null);
    }
  }

  function navigate(direction: -1 | 1): void {
    const targetIndex = direction < 0 ? previousIndex : nextIndex;
    const target = visibleItems[targetIndex];
    if (!target) return;
    selectAsset(target.assetId, true);
  }

  useEffect(() => {
    if (showingStatus) videoRef.current?.pause();
  }, [showingStatus]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!stepActive || showingStatus) return;
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (batchDialogOpen) return;
      if (expanded && event.key === 'Escape') {
        event.preventDefault();
        closeLargePreview();
        return;
      }
      if (!expanded && compact && mobilePreviewOpen && event.key === 'Escape') {
        event.preventDefault();
        closeMobilePreview();
        return;
      }
      if (isInteractiveTarget(event.target)) return;
      if (!expanded && compact && !mobilePreviewOpen) return;
      if (event.key === 'ArrowLeft') {
        if (!canPrevious) return;
        event.preventDefault();
        navigate(-1);
      } else if (event.key === 'ArrowRight') {
        if (!canNext) return;
        event.preventDefault();
        navigate(1);
      } else if (event.code === 'Space') {
        event.preventDefault();
        togglePlayback();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  useEffect(() => {
    if (expanded || !restoreFocusRef.current) return;
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    const frame = window.requestAnimationFrame(() => target.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [expanded]);

  if (!stepActive && playing) setPlaying(false);
  if (!stepActive && expanded) setExpanded(false);

  const renderVideo = (testId: string, className: string) => selected && available
    ? <MaterialVideo
      key={selected.assetId}
      assetId={selected.assetId}
      projectId={projectId}
      batchId={batchId}
      proxyDialogOpen={proxyDialogOpen}
      sourceName={sourceName}
      initialTime={currentTime}
      shouldPlay={playing}
      rangeEndUs={rangeEndUs}
      videoRef={videoRef}
      testId={testId}
      className={className}
      onTime={setCurrentTime}
      onDuration={setDuration}
      onPlayingChange={setPlaying}
    />
    : <div className={styles.unavailable}>{selected?.status === 'archived'
      ? '素材已归档，不能播放'
      : selected?.sources.some(source => source.excludedReason === 'preview')
        ? '预览代理文件已排除，原片不可用'
        : selected ? '素材文件不可用' : '选择素材，即可预览'}</div>;

  /**
   * 离线/已变化来源的明确提示。健康同内容来源仍可用时只提示「部分来源」，
   * 不把整条素材误报成不可用；只有来源类型是原路径时才提供重新定位入口。
   */
  const sourceHealthNotice = sourceIssues.length > 0 ? <div
    className={styles.sourceHealth} role="status" data-testid="material-source-health">
    <strong>{changedSource ? '原片内容已变化' : '原片离线或已被移动'}</strong>
    <p>
      {selected?.available
        ? '这条来源当前不可用，但同一素材仍有其他健康来源可继续使用。'
        : selected?.offlineProxyAvailable
          ? '仍可使用已登记的预览代理。正式生成前请恢复原片。'
        : changedSource
          ? '原片内容与登记身份不一致，不能继续预览或用于正式生成。'
          : '原片暂不可读，预览和正式生成暂不可用；素材资料与绑定仍保留。'}
    </p>
    {relocatableIssues.length > 0 && (desktopBridgeAvailable
      ? <div className={styles.sourceHealthActions}>
        {relocatableIssues.map(source => <button key={source.sourceId} type="button"
          disabled={!canEdit || relocatingSourceId !== null}
          onClick={() => void relocateSource(source)}>
          {relocatingSourceId === source.sourceId
            ? '正在核验新位置…'
            : `重新定位原片${relocatableIssues.length > 1 ? `（${source.sourceName}）` : ''}`}
        </button>)}
      </div>
      : <p className={styles.sourceHealthHint}>重新定位原片仅桌面版可用；请在桌面端打开工作台定位原片，或恢复素材盘后重新检查。</p>)}
    {relocatableIssues.length === 0 && <p className={styles.sourceHealthHint}>
      工作台数据中的历史托管副本不可用；请恢复工作台数据或从备份恢复原文件。不会把低清预览代理当作正式素材。
    </p>}
    {relocateError && <p role="alert" className={styles.sourceHealthError}>{relocateError}</p>}
  </div> : null;

  const categoryPanel = (large: boolean) => selected ? <section
    className={styles.categoryPanel} aria-label="所属文件夹" data-material-category-panel="1">
    <div className={styles.categoryHeader}>
      <h3>所属文件夹</h3>
      <span role="status" data-testid={large ? 'material-large-folder-save-status' : 'material-folder-save-status'}
        className={`${styles.saveStatus} ${selectedEntry?.phase === 'error' ? styles.saveStatusError
          : selectedEntry?.phase === 'saving' ? styles.saveStatusSaving : ''}`}>
        {statusText(selectedEntry)}
      </span>
    </div>
    <div className={styles.categoryGrid}>
      {FORMULA_MATERIAL_FOLDERS.map(item => <label key={item.id}
        className={styles.categoryOption}>
        <input type="checkbox" checked={selected.folders.includes(item.id)}
          disabled={!canEdit}
          data-folder-id={item.id}
          onChange={event => toggleFromCategoryInput(item.id, event.currentTarget)} />
        <span>{item.label}</span>
      </label>)}
    </div>
    <p className={styles.categoryHint}>取消全部勾选后，素材会进入「未分类」。</p>
    {selectedEntry?.phase === 'error' && <div className={styles.saveError}>
      <p role="alert">{selectedEntry.error}</p>
      <div className={styles.saveErrorActions}>
        <button type="button" disabled={!canEdit} onClick={() => manager.retry(selected.assetId)}>重试保存</button>
        <button type="button" onClick={() => manager.discard(selected.assetId)}>撤销未保存改动</button>
      </div>
    </div>}
  </section> : null;

  return <section ref={rootRef} className={styles.workspace} aria-label="素材文件夹浏览"
    data-testid="material-browser" data-material-browser="1">
    <div className={styles.layout} hidden={showingStatus}>
      <aside className={styles.folders} aria-label="素材用途">
        <p className={styles.sideLabel}>素材文件夹</p>
        <div className={styles.foldersScroll}>
          <button type="button" data-testid="material-folder-all" onClick={() => chooseFolder('all')}
            aria-label={`全部素材，${counts.all} 条素材`}
            aria-current={folder === 'all' ? 'page' : undefined}
            className={`${styles.folderButton} ${folder === 'all' ? styles.folderButtonActive : ''}`}>
            <span className={styles.folderIcon}><Icon name="grid" size={16} /></span>
            <span>全部素材</span><span className={styles.folderCount}>{counts.all}</span>
          </button>
          <div className={styles.sideDivider} />
          {FORMULA_MATERIAL_FOLDERS.map(item => <button type="button" key={item.id}
            data-testid={`material-folder-${item.id}`} onClick={() => chooseFolder(item.id)}
            aria-label={`${item.label}，${counts.folders[item.id]} 条素材`}
            aria-current={folder === item.id ? 'page' : undefined}
            className={`${styles.folderButton} ${folder === item.id ? styles.folderButtonActive : ''}`}>
            <span className={styles.folderIcon}><Icon name="folder" size={16} /></span>
            <span>{item.label}</span><span className={styles.folderCount}>{counts.folders[item.id]}</span>
          </button>)}
          <div className={styles.sideDivider} />
          <button type="button" data-testid="material-folder-uncategorized" onClick={() => chooseFolder('uncategorized')}
            aria-label={`未分类，${counts.uncategorized} 条素材`}
            aria-current={folder === 'uncategorized' ? 'page' : undefined}
            className={`${styles.folderButton} ${folder === 'uncategorized' ? styles.folderButtonActive : ''}`}>
            <span className={styles.folderIcon}><Icon name="folder" size={16} /></span>
            <span>未分类</span><span className={styles.folderCount}>{counts.uncategorized}</span>
          </button>
        </div>
        {sidebarFooter && <div className={styles.sidebarTools}>{sidebarFooter}</div>}
      </aside>

      <main className={styles.library} aria-label="素材库" aria-busy={loading}>
        <div className={styles.toolbar}>
          <div className={styles.heading}>
            <h2>{folderLabel(folder)}</h2>
            <span className={styles.headingMeta} aria-live="polite" data-testid="material-result-count">
              {loading ? '正在查询…' : `${visibleItems.length} ${query ? '个匹配' : '段'}`}
              {snapshot.pendingChanges > 0 ? ` · ${snapshot.pendingChanges} 待提交` : ''}
            </span>
          </div>
          <label className={styles.search}>
            <span className="sr-only">搜索当前文件夹</span>
            <Icon name="search" size={15} className={styles.searchIcon} />
            <input type="search" value={search} onChange={event => setSearch(event.target.value)}
              onInput={() => setSelectedIds(new Set())}
              aria-label="搜索当前文件夹" placeholder="搜索原文件名或画面说明" />
          </label>
          <select className={styles.sizeSelect} aria-label="缩略图大小" value={tileSize}
            onChange={event => { setTileSize(event.target.value as TileSize); setViewMode('grid'); }}>
            <option value="small">小图</option>
            <option value="medium">中图</option>
            <option value="large">大图</option>
          </select>
          <div className={styles.viewGroup} role="group" aria-label="素材呈现方式">
            <button type="button" className={`${styles.viewButton} ${viewMode === 'grid' ? styles.viewButtonActive : ''}`}
              aria-label="网格视图" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}>
              <Icon name="grid" size={16} />
            </button>
            <button type="button" className={`${styles.viewButton} ${viewMode === 'list' ? styles.viewButtonActive : ''}`}
              aria-label="列表视图" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>
              <Icon name="table" size={16} />
            </button>
          </div>
          <button type="button" className={`${styles.multiSelectButton} ${multiSelect ? styles.multiSelectButtonActive : ''}`}
            disabled={!canEdit} aria-pressed={multiSelect} aria-label={multiSelect ? '退出多选' : '开启多选'}
            onClick={() => {
              setSelectedIds(new Set());
              setMultiSelect(value => !value);
            }}>
            {multiSelect ? '退出多选' : '多选'}
          </button>
          {snapshot.state !== 'idle' && <span role="status" data-testid="material-save-summary"
            className={`${styles.headingMeta} ${snapshot.state === 'error' ? 'text-fail' : ''}`}>
            {snapshot.state === 'saving'
              ? `分类保存中${snapshot.pendingChanges > 0 ? ` · ${snapshot.pendingChanges} 条待提交` : ''}`
              : snapshot.state === 'error'
                ? `分类未保存${snapshot.pendingChanges > 0 ? ` · ${snapshot.pendingChanges} 条` : ''}`
                : '分类已保存'}
          </span>}
          {onEnterScripts && <button type="button" className={styles.batchPrimary}
            data-testid="material-enter-scripts" title="整个当前素材池都会参加写文案与配镜"
            onClick={onEnterScripts}>进入脚本</button>}
        </div>
        {multiSelect && <div className={styles.batchBar} aria-label="批量分类操作">
          <div className={styles.batchActions}>
            <button type="button" className={styles.batchButton} disabled={loading || !visibleItems.length}
              aria-pressed={allVisibleSelected} onClick={toggleSelectAll}>
              {allVisibleSelected ? '取消全选当前结果' : '全选当前结果'}（{currentResultTotal}）
            </button>
            <span data-testid="material-batch-selected">已选 {selectedForBatch.length} 条</span>
            <button type="button" className={styles.batchPrimary} disabled={!selectedForBatch.length || loading}
              onClick={() => setBatchDialogOpen(true)}>批量调整文件夹</button>
            {selectedForBatch.length > 0 && <button type="button" className={styles.batchLink}
              onClick={() => setSelectedIds(new Set())}>清空选择</button>}
            <span className={styles.batchHint}>选择只决定本次批量编辑对象，不代表保留，也不限制脚本素材池。</span>
          </div>
          {batch?.phase === 'saving' && <p role="status" className={styles.batchStatus}>
            正在一次提交 {batch.assetIds.length} 条素材的分类…
          </p>}
          {batch?.phase === 'saved' && <p role="status" className={styles.batchSaved}>
            已一次更新 {batch.assetIds.length} 条素材的分类。
          </p>}
          {batch?.phase === 'error' && <div className={styles.batchError}>
            <p role="alert">
              {batch.conflict ? `跨窗口冲突：${batch.error}` : `批量保存失败：${batch.error}`}
              未选素材和其他字段均未改动。
            </p>
            <div className={styles.batchErrorActions}>
              <button type="button" className={styles.batchButton}
                onClick={() => void manager.retryBatch()}>重试整批保存</button>
              <button type="button" className={styles.batchButton} onClick={() => manager.dismissBatch()}>放弃批量改动</button>
            </div>
          </div>}
        </div>}
        {loadError && <p role="alert" className={styles.loadError}>{loadError}</p>}
        {locateNotice && <p role="status" data-testid="material-locate-notice" className="mx-3 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-xs text-ink">
          {locateNotice}
          <button type="button" className={styles.batchLink} onClick={() => setLocateNotice('')}>知道了</button>
        </p>}
        <div ref={cardsScrollRef} className={styles.cardsScroll} data-testid="material-card-scroll">
          {visibleItems.length > 0
            ? <div className={viewMode === 'list' ? styles.listCards
              : `${styles.grid} ${tileSize === 'small' ? styles.gridSmall : tileSize === 'large' ? styles.gridLarge : styles.gridMedium}`}
            data-testid={viewMode === 'list' ? 'material-list' : 'material-grid'}>
              {pageItems.map(item => {
                const itemSourceName = item.sources[0]?.sourceName ?? item.assetId;
                const itemTitle = item.description || itemSourceName;
                const sourceIssue = item.sources.find(source => source.health !== 'healthy');
                const active = item.assetId === selectedAssetId;
                const entry = snapshot.entries[item.assetId];
                const checked = multiSelect && selectedIds.has(item.assetId);
                const analysisStatus = analysisStatusByAsset[item.assetId] ?? (item.analysis ? 'completed' : 'pending');
                return <div key={item.assetId} className={styles.cardShell}>
                  {multiSelect && <label className={styles.cardSelect}>
                    <input type="checkbox" checked={checked} aria-label={`选择素材 ${itemSourceName}`}
                      onChange={() => toggleSelected(item.assetId)} />
                  </label>}
                  <button type="button" data-testid={`material-card-${item.assetId}`}
                  onClick={() => selectAsset(item.assetId, true)}
                  onDoubleClick={() => openLargeFor(item)}
                  aria-pressed={active}
                  aria-label={`查看素材 ${itemSourceName}`}
                  className={`${styles.card} ${checked ? styles.cardSelected : active ? styles.cardActive : ''}`}>
                  <span className={styles.thumb}>
                    <Image fill unoptimized loading="lazy" decoding="async"
                      sizes="(min-width: 1280px) 230px, (min-width: 1024px) 180px, 45vw"
                      src={materialThumbnailUrl(projectId, item.assetId)}
                      alt="" />
                    <span className={styles.playHint} aria-hidden="true"><Icon name="play" size={16} /></span>
                    {entry?.phase === 'error' && <span className={`${styles.cardStatus} ${styles.cardStatusError}`}>保存失败</span>}
                    {entry?.phase === 'saving' && <span className={`${styles.cardStatus} ${styles.cardStatusSaving}`}>保存中</span>}
                    {sourceIssue && <span className={`${styles.cardStatus} ${styles.cardStatusOffline}`}>
                      {!item.available
                        ? (sourceIssue.health === 'changed' ? '内容已变化' : '原片离线')
                        : '部分来源离线'}
                    </span>}
                  </span>
                  <span className={styles.cardInfo}>
                    <span className={styles.cardTitle} title={itemTitle}>{itemTitle}</span>
                    {itemTitle !== itemSourceName && <span className={styles.cardFile} title={itemSourceName}>{itemSourceName}</span>}
                    <span className={styles.cardFolders}>
                      {item.analysis ? `${formatSeconds(item.analysis.durationUs / 1_000_000)} · ` : ''}{folderSummary(item.folders)}
                    </span>
                    <span data-testid="material-analysis-status" className={`mt-1 block text-[10px] ${item.disabled ? 'text-warn' : analysisStatus === 'completed'
                      ? 'text-ok' : analysisStatus === 'failed' ? 'text-fail' : 'text-ink-tertiary'}`}>
                      {item.disabled ? '本批次已停用' : analysisStatus === 'completed' ? '画面分析完成' : analysisStatus === 'failed' ? '画面分析失败' : '画面分析未完成'}
                    </span>
                    {item.classification && (item.classification.status === 'invalid' || item.classification.status === 'failed')
                      && <span className="mt-1 block truncate text-[10px] text-fail" title={item.classification.reason ?? '自动归类失败'}>
                        自动归类失败，可重试
                      </span>}
                  </span>
                  </button>
                </div>;
              })}
            </div>
            : <div className={styles.empty} data-testid="material-empty">
              <Icon name="image" size={32} />
              <strong>{query ? '当前文件夹没有匹配素材'
                : view.items.length === 0 ? '还没有实拍素材' : '这个文件夹还没有素材'}</strong>
              <p>{query ? '可以换个关键词，或到「全部素材」继续查看；未分类不会删除素材。'
                : view.items.length === 0
                  ? desktopBridgeAvailable
                    ? '在左侧「导入与分析」用「选择视频」或「选择文件夹」登记本机原片，不复制、不改写原片。'
                    : '网页版不提供上传。需要新增实拍视频时，请在桌面端打开工作台登记原片。'
                  : '到「全部素材」继续查看，或在右侧为这段素材勾选用途；未分类不会删除素材。'}</p>
              {query && <button type="button" className={styles.emptyButton} onClick={() => setSearch('')}>清除搜索</button>}
            </div>}
        </div>
        {pageCount > 1 && <nav className={styles.pagination} aria-label="素材分页" data-testid="material-pagination">
          <button type="button" className={styles.pageButton} data-testid="material-page-first"
            disabled={currentPage === 1} onClick={() => changePage(1)}>首页</button>
          <button type="button" className={styles.pageButton} data-testid="material-page-prev"
            disabled={currentPage === 1} onClick={() => changePage(currentPage - 1)}>上一页</button>
          <span className={styles.pageStatus} aria-live="polite" data-testid="material-page-status">
            第 {currentPage} / {pageCount} 页
            <span className={styles.pageRange}>第 {pageStart + 1}–{Math.min(pageStart + MATERIAL_PAGE_SIZE, currentResultTotal)} 条</span>
          </span>
          <button type="button" className={styles.pageButton} data-testid="material-page-next"
            disabled={currentPage === pageCount} onClick={() => changePage(currentPage + 1)}>下一页</button>
          <button type="button" className={styles.pageButton} data-testid="material-page-last"
            disabled={currentPage === pageCount} onClick={() => changePage(pageCount)}>末页</button>
        </nav>}
        <div className={styles.libraryFooter}>
          <span aria-live="polite">{snapshot.state === 'saving' ? '正在保存分类改动'
            : snapshot.state === 'error' ? '有分类未保存' : '分类修改会自动保存'}</span>
          <button type="button" data-testid="material-undo" className={styles.undoButton}
            disabled={!canEdit || undo?.phase !== 'ready'} onClick={() => void undoLast()}>
            {undo?.phase === 'undoing' ? '正在撤销最近一次修改…'
              : undo?.kind === 'material' ? '撤销最近一次资料修改'
                : `撤销最近一次${undo?.kind === 'batch' ? `批量（${undo.assetIds.length} 条）` : ''}修改`}
          </button>
          {undo?.phase === 'saved' && <span role="status" className={styles.undoSaved}>
            {undo.kind === 'material' ? '已撤销最近一次资料修改' : '已撤销最近一次分类修改'}
          </span>}
          {undo?.phase === 'error' && <div className={styles.undoError}>
            <p role="alert">
              {undo.conflict ? `跨窗口冲突：${undo.error}` : `撤销失败：${undo.error}`}
              未覆盖其他窗口的新修改。
            </p>
            <div className={styles.undoErrorActions}>
              {!undo.conflict && <button type="button" disabled={!canEdit}
                onClick={() => void manager.undo()}>重试撤销</button>}
              <button type="button" onClick={() => manager.dismissUndo()}>
                {undo.conflict ? '关闭冲突提示' : '放弃撤销'}
              </button>
            </div>
          </div>}
        </div>
      </main>

      <aside className={`${styles.inspector} ${compact && mobilePreviewOpen ? styles.inspectorOpen : ''}`}
        aria-label="素材预览与所属文件夹" data-testid="material-preview-panel">
        {selected ? <>
          <div className={styles.previewHeader}>
            <div className={styles.previewIdentity}>
              <p className={styles.previewTitle} title={selected.description || sourceName}>
                {selected.description || sourceName}
              </p>
              {selected.description && selected.description !== sourceName && <p className={styles.previewFilename} title={sourceName}>
                {sourceName}
              </p>}
              <p className={styles.previewMeta}>
                {selected.codes[0]?.logicalCode ?? '未编号'} · {formatSeconds(currentTime)} / {duration ? formatSeconds(duration) : '—'}
                <span data-testid="material-effective-range">
                  {' · '}
                  {effectiveRange
                    ? `有效 ${(effectiveRange.inUs / 1_000_000).toFixed(3).replace(/\.?0+$/, '')}–${(effectiveRange.outUs / 1_000_000).toFixed(3).replace(/\.?0+$/, '')} 秒`
                    : selected.manualRangeIssue ? '人工片段未生效' : '尚无有效片段'}
                </span>
              </p>
            </div>
            <button type="button" className={styles.iconButton} data-testid="material-expand"
              aria-label="放大素材预览" title="放大预览（双击卡片也可）" disabled={!available}
              onClick={openLargePreview}><Icon name="maximize" size={16} /></button>
            <button type="button" className={`${styles.iconButton} ${styles.closePreview}`}
              aria-label="关闭素材预览" title="返回素材列表" onClick={closeMobilePreview}>
              <Icon name="close" size={16} />
            </button>
          </div>
          {sourceHealthNotice}
          <div className={styles.stage} ref={playbackStageRef} tabIndex={0}
            data-testid="material-preview-stage" role="group"
            aria-label="当前素材播放器。空格播放或暂停，左右方向键切换素材">
            {inlinePlayerVisible ? renderVideo('material-preview', styles.video)
              : <div className={styles.unavailable}>{selected.status === 'archived' ? '素材已归档，不能播放'
                : selected.sources.some(source => source.excludedReason === 'preview') ? '预览代理文件已排除，原片不可用'
                  : available ? '打开预览后播放' : '素材文件不可用'}</div>}
            {movedOut && <p className={styles.movedHint} role="status" data-testid="material-moved-out">
              已移出「{folderLabel(folder)}」，预览和播放位置保留
            </p>}
          </div>
          <div className={styles.transport}>
            <button type="button" className={styles.transportButton} aria-label="上一条素材" title="上一条（←）"
              data-testid="material-prev" disabled={!canPrevious} onClick={() => navigate(-1)}>
              <Icon name="chevron-left" size={17} />
            </button>
            <span className={styles.position} data-testid="material-position">{positionLabel}</span>
            <button type="button" className={styles.transportButton} aria-label="下一条素材" title="下一条（→）"
              data-testid="material-next" disabled={!canNext} onClick={() => navigate(1)}>
              <Icon name="chevron-right" size={17} />
            </button>
            <span className={styles.transportSpacer} />
            <button type="button" className={styles.rangeButton} data-testid="material-play-range"
              disabled={!available || selected.usableInUs === null || selected.usableOutUs === null}
              aria-pressed={previewUsesEffective} onClick={playEffectiveRange}>
              <span data-testid="material-preview-effective">有效片段</span>
            </button>
            <button type="button" className={styles.sourceButton} data-testid="material-play-source"
              disabled={!available} aria-pressed={!previewUsesEffective} onClick={playFromStart}>
              <span data-testid="material-preview-original">原片</span>
            </button>
          </div>
          <div className={styles.inspectorActions}>
            <button type="button" className="btn-secondary text-xs" data-testid="material-details-open"
              disabled={!canEdit || !detailNote} onClick={() => {
                videoRef.current?.pause();
                setPlaying(false);
                setDetailsOpen(true);
              }}>
              片段／说明
            </button>
            {boundaryReviewControl}
            {usageControl}
            {detailsNotice && <p role="status" data-testid="material-details-status" className="basis-full text-xs text-ok">
              {detailsNotice}
            </p>}
          </div>
          {categoryPanel(false)}
          <details key={selected.assetId} className={styles.detailPanel} data-testid="material-boundary-evidence">
            <summary>
              <strong>片段依据</strong>
              <span data-testid="material-boundary-status">{boundaryStatusLabel}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <div className={styles.detailBody}>
              {boundarySummary && <>
                <p className="font-medium text-ink">{boundarySummary.title}</p>
                <p>{boundarySummary.subtitle}</p>
              </>}
              <p data-testid="material-boundary-version">
                {manualCurrent ? '人工范围（当前生效）' : formulaBoundaryVersionLabel(boundaryVersion)}
              </p>
              {manualRange && <p data-testid="material-manual-range">
                人工决策 {usRangeText(manualRange.startUs, manualRange.endUs)}
                {effectiveRange
                  && (formatBoundarySeconds(manualRange.startUs) !== formatBoundarySeconds(effectiveRange.inUs)
                    || formatBoundarySeconds(manualRange.endUs) !== formatBoundarySeconds(effectiveRange.outUs))
                  && <>{' · '}对齐后 {usRangeText(effectiveRange.inUs, effectiveRange.outUs)}</>}
              </p>}
              <p data-testid="material-boundary-start-source">
                起点来源：{manualCurrent ? formulaBoundaryEdgeLabel(null, true)
                  : formulaBoundaryEdgeLabel(automaticFacts?.edges.start)}
              </p>
              <p data-testid="material-boundary-end-source">
                终点来源：{manualCurrent ? formulaBoundaryEdgeLabel(null, true)
                  : formulaBoundaryEdgeLabel(automaticFacts?.edges.end)}
              </p>
              {manualCurrent && (automaticFacts || boundary) && (
                <p className="mt-1 border-t border-hairline pt-1 font-medium text-ink-tertiary">
                  历史自动分析记录（当前未生效，仅供参考）
                </p>
              )}
              {automaticFacts && <>
                <p data-testid="material-boundary-reviewed-range">
                  复核前：{usRangeText(resolvedReviewedRange?.startUs ?? null, resolvedReviewedRange?.endUs ?? null)}
                </p>
                <p data-testid="material-boundary-final-range">
                  精确决策：{usRangeText(resolvedFinalRange?.startUs ?? null, resolvedFinalRange?.endUs ?? null)}
                </p>
                <p data-testid="material-boundary-render-range">
                  {manualCurrent ? '自动完整帧取用' : '完整帧取用'}：{usRangeText(
                    manualCurrent ? automaticFacts.renderRangeUs?.startUs ?? null : resolvedRenderRange?.startUs ?? null,
                    manualCurrent ? automaticFacts.renderRangeUs?.endUs ?? null : resolvedRenderRange?.endUs ?? null,
                  )}
                </p>
                <p data-testid="material-boundary-audio-status">{videoBoundaryAudioLabel(boundary!)}</p>
              </>}
              {!automaticFacts && boundary && <p data-testid="material-boundary-audio-status">{videoBoundaryAudioLabel(boundary)}</p>}
              {boundaryStartReason && <p>{manualCurrent ? '自动起点记录' : '起点依据'}：{boundaryStartReason}</p>}
              {boundaryEndReason && <p>{manualCurrent ? '自动终点记录' : '终点依据'}：{boundaryEndReason}</p>}
              {boundary?.evidence.startEvidence.length ? <p>开头证据：{boundary.evidence.startEvidence.join('、')}</p> : null}
              {boundary?.evidence.endEvidence.length ? <p>结尾证据：{boundary.evidence.endEvidence.join('、')}</p> : null}
              {boundaryGapMessages.length > 0 && <p data-testid="material-boundary-pending-reasons">
                {boundaryGapMessages.join('；')}
              </p>}
              {boundaryNotes.length > 0 && <p>{boundaryNotes.join('；')}</p>}
              {frameCoverage && <p data-testid="material-frame-coverage">
                全片抽帧：{frameCoverage.frameCount} 张 · {usSecondsText(frameCoverage.firstFrameUs)}–{usSecondsText(frameCoverage.lastFrameUs)}
                {' · '}首帧{frameCoverage.coversFirst ? '已覆盖' : '未覆盖'}、末帧{frameCoverage.coversLast ? '已覆盖' : '未覆盖'}
                {frameCoverage.problems.length > 0 ? ` · ${frameCoverage.problems.join('；')}` : ''}
              </p>}
              {boundary?.review && <div data-testid="material-boundary-review">
                <p>复核：{boundary.review.status === 'reviewed' ? '已复核' : boundary.review.status === 'uncertain' ? '复核无法确定' : '复核失败'}
                  {' · '}{boundary.review.audio.used
                    ? `使用声音证据（首尾 ${boundary.review.audio.cueCount} 个词）` : '未使用声音证据'}</p>
                <p>复核前：{usRangeText(boundary.review.before.startUs, boundary.review.before.endUs)}
                  {' → '}复核后：{boundary.review.after
                    ? usRangeText(boundary.review.after.startUs, boundary.review.after.endUs)
                    : boundary.review.status === 'failed' ? '维持初步边界（未复核）' : '未完成'}</p>
                {boundary.review.evidence.startReason && <p>复核起点：{humanizeBoundaryDetail(boundary.review.evidence.startReason)}</p>}
                {boundary.review.evidence.endReason && <p>复核终点：{humanizeBoundaryDetail(boundary.review.evidence.endReason)}</p>}
                {boundary.review.reason && <p>复核依据：{humanizeBoundaryDetail(boundary.review.reason)}</p>}
                {reviewCoverage && <p data-testid="material-review-coverage">
                  复核抽帧：{boundary.review.request?.images ?? reviewCoverage.frameCount} 张
                  {' · '}{usSecondsText(reviewCoverage.firstFrameUs)}–{usSecondsText(reviewCoverage.lastFrameUs)}
                  {' · '}首帧{reviewCoverage.coversFirst ? '已覆盖' : '未覆盖'}、末帧{reviewCoverage.coversLast ? '已覆盖' : '未覆盖'}
                  {reviewCoverage.problems.length > 0 ? ` · ${reviewCoverage.problems.join('；')}` : ''}
                </p>}
                {boundary.review.status === 'failed' && boundary.review.message && <p>复核失败：{boundary.review.message}</p>}
              </div>}
            </div>
          </details>
          {failed.length > 0 && failed.some(entry => entry.assetId !== selected.assetId) && <div className={styles.failedList}>
            <p>还有 {failed.length} 条素材保存失败</p>
            {failed.map(entry => {
              const item = view.items.find(candidate => candidate.assetId === entry.assetId);
              return <div className={styles.failedRow} key={entry.assetId}>
                <button type="button" onClick={() => selectAsset(entry.assetId, false)}>
                  {item?.sources[0]?.sourceName ?? entry.assetId}
                </button>
                <button type="button" disabled={!canEdit} onClick={() => manager.retry(entry.assetId)}>重试</button>
              </div>;
            })}
          </div>}
        </> : <div className={styles.noSelection}>选择素材查看完整画面、连续播放和所属文件夹</div>}
      </aside>
    </div>
    {statusPanel}
    {!showingStatus && canEdit && batchDialogOpen && selectedForBatch.length > 0 && <BatchFolderDialog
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

    {!showingStatus && compact && mobilePreviewOpen && !expanded && <button type="button" className={styles.mobileBackdrop}
      aria-label="关闭素材预览并返回列表" onClick={closeMobilePreview} />}

    {stepActive && expanded && selected && <dialog
      ref={dialogRef}
      className={styles.largeDialog}
      aria-labelledby="material-large-title"
      data-testid="material-large-dialog"
      onCancel={event => { event.preventDefault(); closeLargePreview(); }}
      onMouseDown={event => { if (event.target === event.currentTarget) closeLargePreview(); }}
    >
      <div className={styles.largeShell}>
        <header className={styles.largeHeader}>
          <div className={styles.largeIdentity}>
            <h2 id="material-large-title">{selected.description || sourceName}</h2>
            <p>{sourceName}</p>
          </div>
          <span className={styles.keyHint}>← → 切换素材 · 空格播放</span>
          <button type="button" className={styles.iconButton} aria-label="关闭大图预览"
            data-testid="material-close-large" onClick={closeLargePreview}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className={styles.largeBody}>
          <div className={styles.largePlayerColumn}>
            <div className={styles.largeStage} ref={playbackStageRef} tabIndex={0}
              data-testid="material-large-stage" role="group"
              aria-label="大图素材播放器。空格播放或暂停，左右方向键切换素材">
              {renderVideo('material-preview-large', styles.video)}
              {movedOut && <p className={styles.movedHint} role="status">
                已移出「{folderLabel(folder)}」，预览和播放位置保留
              </p>}
            </div>
            <div className={styles.largeTransport}>
              <button type="button" className={styles.transportButton} aria-label="上一条素材"
                data-testid="material-large-prev" disabled={!canPrevious} onClick={() => navigate(-1)}>
                <Icon name="chevron-left" size={18} />
              </button>
              <span className={styles.position} data-testid="material-large-position">{positionLabel}</span>
              <button type="button" className={styles.transportButton} aria-label="下一条素材"
                data-testid="material-large-next" disabled={!canNext} onClick={() => navigate(1)}>
                <Icon name="chevron-right" size={18} />
              </button>
              <button type="button" className={styles.rangeButton}
                disabled={!available || selected.usableInUs === null || selected.usableOutUs === null}
                onClick={playEffectiveRange}>播放有效片段</button>
              <button type="button" className={styles.sourceButton} disabled={!available}
                onClick={playFromStart}>原片从头播放</button>
            </div>
          </div>
          <aside className={styles.largeAside} aria-label="大图预览分类">
            <p className={styles.largeAsideHint}>勾选后自动保存，可多选</p>
            {categoryPanel(true)}
            {sourceHealthNotice}
            {movedOut && <p className={styles.largeMovedHint}>这条素材已移出当前文件夹；继续浏览会按移出前的位置找下一条。</p>}
          </aside>
        </div>
      </div>
    </dialog>}
    {stepActive && detailsOpen && selected && detailNote && <FormulaMaterialDetailsDialog
      projectId={projectId}
      batchId={batchId}
      item={selected}
      note={detailNote}
      readOnly={!canEdit}
      onSaved={(change, savedItem) => void detailsSaved(change, savedItem)}
      onClose={() => setDetailsOpen(false)}
    />}
  </section>;
}
