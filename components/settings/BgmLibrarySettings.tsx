'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { BatchBgmTrackView } from '@/lib/live-mixcut/bgm';
import {
  BGM_ACCEPT_EXTENSIONS,
  bgmTrackCategory,
  cancelBgmLibrarySync,
  fetchBgmLibrarySnapshot,
  rescanBgmLibraryTracks,
  saveBgmLibrarySourceDir,
  syncBgmLibrarySourceDir,
  uploadBgmLibraryFiles,
  type BgmSourceSyncStatus,
} from '@/lib/live-mixcut/bgm-library-client';

const PAGE_SIZE = 50;

const subscribeNoop = () => () => {};
const hasDesktopFolderPicker = () => typeof window.desktopBridge?.chooseBgmFolder === 'function';
const serverFalse = () => false;

function formatDuration(durationUs: number): string {
  const totalSec = Math.max(0, Math.round(durationUs / 1_000_000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, '0')}` : `${seconds} 秒`;
}

export default function BgmLibrarySettings() {
  const [tracks, setTracks] = useState<BatchBgmTrackView[] | null>(null);
  const [savedSourceDir, setSavedSourceDir] = useState<string | null>(null);
  const [sourceDirInput, setSourceDirInput] = useState('');
  const [sync, setSync] = useState<BgmSourceSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('__all__');
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canPickDesktopFolder = useSyncExternalStore(subscribeNoop, hasDesktopFolderPicker, serverFalse);

  const isSyncing = sync?.state === 'scanning' || sync?.state === 'syncing';

  const stopAudition = useCallback(() => {
    audioRef.current?.pause();
    setPlayingId(null);
  }, []);

  useEffect(() => () => {
    audioRef.current?.pause();
    audioRef.current = null;
  }, []);

  // 初次读取曲库、已配置的源目录与后台同步状态。
  useEffect(() => {
    const controller = new AbortController();
    void fetchBgmLibrarySnapshot(controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        setTracks(snapshot.tracks);
        setSavedSourceDir(snapshot.sourceDir);
        setSourceDirInput(snapshot.sourceDir ?? '');
        setSync(snapshot.sync);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : '曲库读取失败');
        setTracks([]);
      });
    return () => controller.abort();
  }, []);

  // 后台抓取期间每秒轮询一次进度，同时实时刷新已入库曲目。
  useEffect(() => {
    if (!isSyncing) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void fetchBgmLibrarySnapshot(controller.signal)
        .then((snapshot) => {
          if (controller.signal.aborted) return;
          setTracks(snapshot.tracks);
          setSavedSourceDir(snapshot.sourceDir);
          setSync(snapshot.sync);
        })
        .catch(() => { /* 单次轮询失败不打断界面 */ });
    }, 1000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [isSyncing]);

  const handleChooseFolder = useCallback(async () => {
    const picker = window.desktopBridge?.chooseBgmFolder;
    if (!picker) return;
    setError('');
    try {
      const picked = await picker();
      if (picked) setSourceDirInput(picked);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '打开文件夹选择器失败');
    }
  }, []);

  const handleSaveAndSync = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const snapshot = await saveBgmLibrarySourceDir(sourceDirInput, true);
      setTracks(snapshot.tracks);
      setSavedSourceDir(snapshot.sourceDir);
      setSourceDirInput(snapshot.sourceDir ?? '');
      setSync(snapshot.sync);
      setMessage(snapshot.sourceDir ? '已保存音乐库路径并开始自动抓取，完成后将自动出现在下方曲库中。' : '已清除音乐库路径。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存音乐库路径失败');
    } finally {
      setBusy(false);
    }
  }, [busy, sourceDirInput]);

  const handleSyncNow = useCallback(async () => {
    if (busy || isSyncing) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const snapshot = await syncBgmLibrarySourceDir();
      setTracks(snapshot.tracks);
      setSavedSourceDir(snapshot.sourceDir);
      setSync(snapshot.sync);
      setMessage('已开始增量抓取新音乐，已导入且未变动的文件会自动跳过。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '启动抓取失败');
    } finally {
      setBusy(false);
    }
  }, [busy, isSyncing]);

  const handleCancelSync = useCallback(async () => {
    setError('');
    try {
      const snapshot = await cancelBgmLibrarySync();
      setTracks(snapshot.tracks);
      setSync(snapshot.sync);
      setMessage('正在停止同步，已完成入库的曲目会保留。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '停止同步失败');
    }
  }, []);

  const handleClearSourceDir = useCallback(async () => {
    if (busy || isSyncing) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const snapshot = await saveBgmLibrarySourceDir(null, false);
      setTracks(snapshot.tracks);
      setSavedSourceDir(null);
      setSourceDirInput('');
      setSync(snapshot.sync);
      setMessage('已清除音乐库路径；此前已抓取的配乐仍保留在工作台曲库中。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '清除路径失败');
    } finally {
      setBusy(false);
    }
  }, [busy, isSyncing]);

  const handleImport = useCallback(async (files: File[]) => {
    if (!files.length || busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await uploadBgmLibraryFiles(files);
      setTracks(result.tracks);
      setMessage(`已导入 ${result.imported.length} 首，已复用 ${result.reused.length} 首，失败 ${result.errors.length} 首（曲库共 ${result.tracks.length} 首）。`);
      if (result.errors.length) {
        setError(result.errors.map((item) => `${item.filename}：${item.message}`).join('\n'));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '音乐导入未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleRescan = useCallback(async () => {
    if (busy) return;
    stopAudition();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await rescanBgmLibraryTracks();
      const snapshot = await fetchBgmLibrarySnapshot();
      setTracks(snapshot.tracks);
      setSavedSourceDir(snapshot.sourceDir);
      setSync(snapshot.sync);
      setMessage(snapshot.sync.state === 'scanning' || snapshot.sync.state === 'syncing'
        ? `已刷新内部曲库（${snapshot.tracks.length} 首），并同步触发外部目录增量抓取。`
        : `曲库已刷新，共 ${snapshot.tracks.length} 首可用配乐。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '曲库扫描失败，请重试。');
    } finally {
      setBusy(false);
    }
  }, [busy, stopAudition]);

  const toggleAudition = useCallback((trackId: string) => {
    if (playingId === trackId) {
      stopAudition();
      return;
    }
    if (!audioRef.current) audioRef.current = new Audio();
    setError('');
    audioRef.current.src = `/api/final-edit-bgm/${encodeURIComponent(trackId)}/file`;
    audioRef.current.onended = () => setPlayingId(null);
    audioRef.current.play().catch(() => {
      setError('音乐试听失败，请检查文件或重新扫描曲库。');
      setPlayingId(null);
    });
    setPlayingId(trackId);
  }, [playingId, stopAudition]);

  const categories = useMemo(() => {
    if (!tracks) return [];
    const counts = new Map<string, number>();
    for (const track of tracks) {
      const cat = bgmTrackCategory(track.relativePath) || '__uncategorized__';
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const entries = [...counts.entries()].sort((a, b) => {
      if (a[0] === '__uncategorized__') return 1;
      if (b[0] === '__uncategorized__') return -1;
      return a[0].localeCompare(b[0], 'zh-Hans-CN');
    });
    return entries.length > 1 || (entries.length === 1 && entries[0]![0] !== '__uncategorized__') ? entries : [];
  }, [tracks]);

  const filteredTracks = useMemo(() => {
    if (!tracks) return [];
    const keyword = query.trim().toLowerCase();
    return tracks.filter((track) => {
      if (selectedCategory !== '__all__') {
        const cat = bgmTrackCategory(track.relativePath) || '__uncategorized__';
        if (cat !== selectedCategory) return false;
      }
      if (!keyword) return true;
      return track.filename.toLowerCase().includes(keyword) || track.relativePath.toLowerCase().includes(keyword);
    });
  }, [tracks, selectedCategory, query]);

  const shownTracks = filteredTracks.slice(0, visibleCount);
  const syncPercent = sync && sync.total > 0 ? Math.min(100, Math.round((sync.processed / sync.total) * 100)) : 0;

  return (
    <section
      className={`card space-y-5 p-5 transition-colors ${dragging ? 'border-accent bg-accent-tint/5' : ''}`}
      aria-label="配乐曲库"
      onDragOver={(event) => {
        event.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const files = Array.from(event.dataTransfer.files ?? []);
        if (files.length) void handleImport(files);
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">配乐曲库</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            可设置本机或共享盘音乐目录自动递归抓取，也可手动导入单个文件；入库后所有实拍混剪任务共用。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={BGM_ACCEPT_EXTENSIONS}
            aria-label="导入配乐曲库文件"
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void handleImport(files);
            }}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            {busy ? '处理中…' : '导入音乐'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void handleRescan()}
          >
            重新扫描曲库
          </button>
        </div>
      </div>

      {/* 音乐库路径配置与自动抓取 */}
      <div className="space-y-3 rounded-xl border border-hairline bg-surface-subtle p-4">
        <div>
          <h3 className="text-sm font-semibold text-ink">音乐库目录（自动递归抓取）</h3>
          <p className="mt-0.5 text-xs text-ink-secondary">
            填入本机或公司共享盘路径后，工作台会自动递归扫描子文件夹里的全部音频并保留风格分类（只读原目录，不改动原文件；再次同步自动跳过已抓取文件）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="音乐库文件夹路径"
            value={sourceDirInput}
            onChange={(event) => setSourceDirInput(event.target.value)}
            placeholder="例如：P:\06 品牌部\...\premiumbeat音乐"
            disabled={busy || isSyncing}
            className="input-field min-w-[260px] flex-1 font-mono text-xs"
          />
          {canPickDesktopFolder && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || isSyncing}
              onClick={() => void handleChooseFolder()}
            >
              选择文件夹
            </button>
          )}
          <button
            type="button"
            className="btn-primary"
            disabled={busy || isSyncing || !sourceDirInput.trim()}
            onClick={() => void handleSaveAndSync()}
          >
            保存并开始抓取
          </button>
          {savedSourceDir && !isSyncing && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleSyncNow()}
            >
              增量同步
            </button>
          )}
          {savedSourceDir && !isSyncing && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleClearSourceDir()}
            >
              清除路径
            </button>
          )}
        </div>

        {sync && sync.state !== 'idle' && (
          <div className="space-y-2 rounded-lg border border-hairline bg-surface p-3 text-xs" role="status">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-ink">
                {sync.state === 'scanning' && '正在扫描目录结构…'}
                {sync.state === 'syncing' && `正在抓取：${sync.processed} / ${sync.total} 首（${syncPercent}%）`}
                {sync.state === 'completed' && `抓取完成：共发现 ${sync.total} 首（新增 ${sync.imported}，复用 ${sync.reused}，跳过未变动 ${sync.skipped}${sync.failed ? `，失败 ${sync.failed}` : ''}）`}
                {sync.state === 'cancelled' && `已停止抓取：已处理 ${sync.processed} / ${sync.total} 首（新增 ${sync.imported}，跳过 ${sync.skipped}）`}
                {sync.state === 'failed' && `抓取失败：${sync.errorMessage || '请检查目录路径是否可访问'}`}
              </span>
              {isSyncing && (
                <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => void handleCancelSync()}>
                  停止抓取
                </button>
              )}
            </div>
            {isSyncing && (
              <>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${sync.state === 'scanning' ? 5 : syncPercent}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-tertiary">
                  <span className="truncate">
                    {sync.currentFile ? `当前：${sync.currentFile}` : '正在准备读取音频文件…'}
                  </span>
                  <span className="tabular-nums">
                    新增 {sync.imported} · 复用 {sync.reused} · 跳过 {sync.skipped}{sync.failed ? ` · 失败 ${sync.failed}` : ''}
                  </span>
                </div>
              </>
            )}
            {sync.sampleErrors.length > 0 && (
              <details className="pt-1 text-[11px] text-fail">
                <summary className="cursor-pointer">查看失败详情（前 {sync.sampleErrors.length} 条）</summary>
                <ul className="mt-1 space-y-0.5">
                  {sync.sampleErrors.map((item, index) => (
                    <li key={`${item.filename}-${index}`}>{item.filename}：{item.message}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-ink-tertiary">
        支持 MP3、WAV、M4A、AAC、FLAC、OGG，也可直接将音频文件拖入此卡片导入（单次手动上传最多 100 个文件，单文件 256 MB，合计 512 MB）。
      </p>

      {message && <p role="status" className="text-sm text-ok">{message}</p>}
      {error && <p role="alert" className="whitespace-pre-wrap text-sm text-fail">{error}</p>}

      {tracks === null ? (
        <p className="text-sm text-ink-secondary">正在读取曲库…</p>
      ) : tracks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-hairline bg-surface-subtle p-6 text-center text-sm text-ink-secondary">
          曲库暂无配乐，可在上方填入音乐库目录自动抓取，或点击「导入音乐」/ 拖拽音频文件导入。
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-secondary">
              共 {tracks.length} 首可用配乐{filteredTracks.length !== tracks.length ? `（当前筛选 ${filteredTracks.length} 首）` : ''}
            </p>
            <input
              type="search"
              aria-label="搜索配乐"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              placeholder="按文件名或分类搜索…"
              className="input-field h-8 w-56 text-xs"
            />
          </div>

          {categories.length > 0 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="配乐分类筛选">
              <button
                type="button"
                aria-pressed={selectedCategory === '__all__'}
                onClick={() => { setSelectedCategory('__all__'); setVisibleCount(PAGE_SIZE); }}
                className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  selectedCategory === '__all__'
                    ? 'border-accent bg-accent-tint/15 font-medium text-ink'
                    : 'border-hairline bg-surface text-ink-secondary hover:text-ink'
                }`}
              >
                全部 ({tracks.length})
              </button>
              {categories.map(([cat, count]) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={selectedCategory === cat}
                  onClick={() => { setSelectedCategory(cat); setVisibleCount(PAGE_SIZE); }}
                  className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                    selectedCategory === cat
                      ? 'border-accent bg-accent-tint/15 font-medium text-ink'
                      : 'border-hairline bg-surface text-ink-secondary hover:text-ink'
                  }`}
                >
                  {cat === '__uncategorized__' ? '未分类' : cat} ({count})
                </button>
              ))}
            </div>
          )}

          {filteredTracks.length === 0 ? (
            <p className="rounded-xl border border-hairline bg-surface-subtle p-4 text-center text-xs text-ink-secondary">
              没有匹配当前筛选条件的配乐。
            </p>
          ) : (
            <>
              <ul className="divide-y divide-hairline rounded-xl border border-hairline bg-surface-subtle">
                {shownTracks.map((track) => {
                  const category = bgmTrackCategory(track.relativePath);
                  return (
                    <li key={track.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-ink" title={track.filename}>{track.filename}</p>
                        <p className="text-xs text-ink-tertiary">
                          {category ? `${category} · ` : ''}{formatDuration(track.durationUs)}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn-secondary h-8 shrink-0 px-3 text-xs"
                        onClick={() => toggleAudition(track.id)}
                      >
                        {playingId === track.id ? '停止试听' : '试听'}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {filteredTracks.length > visibleCount && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() => setVisibleCount((current) => current + PAGE_SIZE)}
                  >
                    显示更多（还有 {filteredTracks.length - visibleCount} 首）
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
