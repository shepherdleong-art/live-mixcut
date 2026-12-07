'use client';

import { useCallback, useEffect, useState } from 'react';

interface CacheStats {
  entries: number;
  bytes: number;
  oldestUsedAt: string | null;
  newestUsedAt: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body as T;
}

export default function OutputCacheSettings() {
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setStats(await readResponse<CacheStats>(await fetch('/api/live-mixcut/cache', { cache: 'no-store' })));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '读取镜头缓存失败');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetch('/api/live-mixcut/cache', { cache: 'no-store' })
      .then(readResponse<CacheStats>)
      .then(value => { if (active) setStats(value); })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : '读取镜头缓存失败'); });
    return () => { active = false; };
  }, []);

  const clear = useCallback(async () => {
    if (!window.confirm('清空共用镜头缓存？下次导出会重新生成，不会影响原片、成片或已有版本。')) return;
    setBusy(true);
    setError('');
    try {
      setStats(await readResponse<CacheStats>(await fetch('/api/live-mixcut/cache', { method: 'DELETE' })));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '清空镜头缓存失败');
    } finally {
      setBusy(false);
    }
  }, []);

  return <section className="card p-5" aria-label="导出镜头缓存">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">导出镜头缓存</h2>
        <p className="mt-1 text-sm text-ink-secondary">
          只保存经过取段、变速、构图和调色的画面，不写原片目录，也不含字幕或包装。默认保留 7 天。
        </p>
      </div>
      <button type="button" className="rounded-lg border border-hairline px-3 py-2 text-sm"
        disabled={busy} onClick={() => void refresh()}>刷新</button>
    </div>
    <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
      <div className="rounded-xl bg-surface-subtle p-3">
        <dt className="text-xs text-ink-tertiary">缓存条目</dt>
        <dd className="mt-1 text-lg font-semibold">{stats ? stats.entries : '读取中…'}</dd>
      </div>
      <div className="rounded-xl bg-surface-subtle p-3">
        <dt className="text-xs text-ink-tertiary">占用空间</dt>
        <dd className="mt-1 text-lg font-semibold">{stats ? formatBytes(stats.bytes) : '—'}</dd>
      </div>
      <div className="rounded-xl bg-surface-subtle p-3">
        <dt className="text-xs text-ink-tertiary">最近使用</dt>
        <dd className="mt-1 text-sm font-medium">{stats?.newestUsedAt
          ? new Date(stats.newestUsedAt).toLocaleString('zh-CN')
          : '暂无'}</dd>
      </div>
    </dl>
    {error && <p role="alert" className="mt-3 text-sm text-fail">{error}</p>}
    <button type="button" className="mt-4 rounded-lg border border-fail/30 px-3 py-2 text-sm text-fail"
      disabled={busy || !stats?.entries} onClick={() => void clear()}>
      {busy ? '处理中…' : '清空镜头缓存'}
    </button>
  </section>;
}

