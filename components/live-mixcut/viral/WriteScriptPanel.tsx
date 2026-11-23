'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VIRAL_PLATFORMS, VIRAL_DEFAULT_DURATIONS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { estimateViralWriteRun, VIRAL_WRITE_MAX_COPIES_PER_SCRIPT } from '@/lib/live-mixcut/viral/write-estimate';
import { getFormulaMaterialFolderSaveManager } from '@/components/live-mixcut/formula/material-folder-save';
import { useFormulaMaterialUsage } from '@/components/live-mixcut/formula/use-material-usage';
import type { ViralWriteReadiness, ViralWriteScriptView } from '@/lib/live-mixcut/viral/copy-run';

/** 和 copy-run.ts / write-estimate.ts 对齐的最小视图；界面只读这里用到的字段。 */
interface WritePointView { id: string; title: string; checked: boolean; hasFootage: boolean | null }
interface WriteEstimate { scriptCount: number; outputCount: number; estimatedCalls: number; estimatedSeconds: number; overLimit: boolean }
interface RunError { copyIndex: number; platform: string; code: string; message: string }
interface RunView {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  counts: { total: number; ready: number; failed: number; queued: number; writing: number };
  errors: RunError[];
  callCount: number;
  message: string | null;
}
interface ScriptView {
  id: string;
  copyIndex: number;
  ordinal: number;
  platform: string;
  status: 'queued' | 'writing' | 'ready' | 'failed' | 'deleted';
  title: string;
  bodyText: string;
  callCount: number;
  errorMessage: string | null;
  template: ViralWriteScriptView['template'];
}
interface Overview {
  readiness: ViralWriteReadiness;
  sellingPoints: { points: WritePointView[]; checked: number };
  material: { total: number; voiceLines: string[]; groups: Array<{ group: string; count: number }> };
  defaults: { platformCounts: Record<string, number>; durations: Record<string, number>; copies: number };
  run: RunView | null;
  scripts: ScriptView[];
  models: Array<{ id: string; name: string; model: string }>;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { message?: string }).message || '操作失败，请重试');
  return body as T;
}

function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${seconds % 60} 秒`;
}

function statusText(status: ScriptView['status']): string {
  switch (status) {
    case 'queued': return '排队中';
    case 'writing': return '正在写';
    case 'ready': return '已写好';
    case 'failed': return '失败';
    default: return status;
  }
}

/**
 * 写脚本面板（工单 07）：设置写多少、看预估、开始/停止/继续/重试，已写列表。
 * 挂在 ViralScriptPanel 的 write-script 槽位里；卖点勾选由 05 的面板负责。
 */
export default function WriteScriptPanel({ projectId, batchId, readOnly, materialRevision, aiModelId, onModelLock, onMaterialUsageChanged }: {
  projectId: string;
  batchId: string;
  readOnly: boolean;
  materialRevision: number;
  onMaterialUsageChanged?: () => void | Promise<void>;
  /** 页面最上面选的「AI 模型」（工单 13）；空字符串表示还没选。 */
  aiModelId: string;
  /** 写文案进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [durations, setDurations] = useState<Record<string, number>>({ ...VIRAL_DEFAULT_DURATIONS });
  const [copies, setCopies] = useState(1);
  const providerId = aiModelId;
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saveBlocked, setSaveBlocked] = useState('');
  const [materialNames, setMaterialNames] = useState<Record<string, string>>({});
  const controllerRef = useRef<AbortController | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const baseUrl = `/api/live-mixcut/viral/write-runs?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  // 分类保存管理器按批次常驻：从素材页切到脚本页后，待提交/失败状态仍然可见。
  const folderSave = getFormulaMaterialFolderSaveManager(projectId, batchId);
  const saveSnapshot = useSyncExternalStore(folderSave.subscribe, folderSave.getSnapshot, folderSave.getSnapshot);
  const blockingEntries = useMemo(() => Object.values(saveSnapshot.entries)
    .filter(entry => entry.phase === 'error'
      || entry.desiredFolders.length !== entry.confirmedFolders.length
      || entry.desiredFolders.some((folder, index) => folder !== entry.confirmedFolders[index])),
  [saveSnapshot.entries]);
  const batchBlocked = saveSnapshot.batch?.phase === 'error' ? saveSnapshot.batch : null;

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-view?projectId=${encodeURIComponent(projectId)}`,
      { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then((view: { items?: Array<{ assetId: string; description: string; sources: Array<{ sourceName: string }> }> } | null) => {
        if (controller.signal.aborted || !view?.items) return;
        setMaterialNames(Object.fromEntries(view.items.map(item =>
          [item.assetId, item.sources[0]?.sourceName || item.description || item.assetId])));
      })
      .catch(() => { /* 名称只用于失败定位；读不到时退回素材 ID */ });
    return () => controller.abort();
  }, [batchId, projectId]);

  const applyOverview = useCallback((next: Overview) => {
    setOverview(next);
    setCounts(current => Object.keys(current).length
      ? current
      : (next.defaults.platformCounts as Record<string, number>));
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readJson<Overview>(await fetch(baseUrl, { cache: 'no-store', signal }));
    applyOverview(next);
  }, [baseUrl, applyOverview]);
  const materialUsage = useFormulaMaterialUsage(projectId, batchId, async () => {
    await Promise.all([load(), onMaterialUsageChanged?.()]);
  });

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    // 放到下一拍再读：effect 里同步 setState 会触发级联渲染。
    const timer = setTimeout(() => {
      void load(controller.signal).catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取写脚本设置失败');
      });
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, materialRevision]);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const estimate = useMemo<WriteEstimate>(
    () => estimateViralWriteRun({ platformCounts: counts as Partial<Record<ViralPlatform, number>>, copies }),
    [counts, copies],
  );

  const run = overview?.run ?? null;
  const running = run?.state === 'running';
  const canWrite = Boolean(overview?.readiness.ok) && !running && !readOnly && !busy && !materialUsage.savingAssetId;
  const hasQueued = Boolean(run && (run.counts.queued > 0 || run.counts.writing > 0));
  const canContinue = Boolean(run && !running && hasQueued && !readOnly && !busy);
  const hasFailed = Boolean(run && run.counts.failed > 0);

  // 写文案、继续写、重试进行中时锁住「AI 模型」；卸载时放开。
  const modelLocked = running || busy || retrying !== null;
  useEffect(() => { onModelLock?.('write-script', modelLocked); }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('write-script', false), [onModelLock]);

  async function start() {
    if (!canWrite) return;
    if (!estimate.scriptCount) { setError('请至少选一个平台，并写 1 条以上'); return; }
    setBusy(true); setError(''); setMessage(''); setSaveBlocked('');
    // 导航不拦保存；真正启动前等本次分类提交结束。失败时保留待保存值，
    // 必须由用户重试或撤销，不能用界面上的新分类配旧数据库资料开写。
    const settled = await folderSave.waitForIdle();
    if (!settled.ok || folderSave.hasBlockingChanges()) {
      const current = folderSave.getSnapshot();
      setSaveBlocked(`还有 ${current.pendingChanges} 条素材分类没有保存成功。重试保存或撤销失败改动后才能开始写脚本。`);
      setBusy(false);
      return;
    }
    const poll = setInterval(() => {
      void fetch(`${baseUrl}&progress=1`, { cache: 'no-store' }).then(response => readJson<{ run: RunView | null }>(response))
        .then(next => setOverview(current => current ? { ...current, run: next.run } : current))
        .catch(() => undefined);
    }, 800);
    pollRef.current = poll;
    try {
      const next = await readJson<Overview>(await fetch(baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platformCounts: counts, durations, copies, providerId }),
      }));
      applyOverview(next);
      setMessage(next.run?.message ?? '已写完');
    } catch (err) {
      setError(err instanceof Error ? err.message : '写脚本失败，请重试');
      await load().catch(() => undefined);
    } finally {
      clearInterval(poll);
      pollRef.current = null;
      setBusy(false);
    }
  }

  async function disableMaterial(assetId: string, fileName: string) {
    setMessage('');
    if (await materialUsage.setDisabled(assetId, true)) {
      setMessage(`已在本批次停用 ${fileName}。可在「准备素材」恢复使用。`);
    }
  }

  function retryBlockedSaves() {
    for (const entry of blockingEntries) folderSave.retry(entry.assetId);
    if (batchBlocked) void folderSave.retryBatch();
    setSaveBlocked('');
  }

  function discardBlockedSaves() {
    for (const entry of blockingEntries) folderSave.discard(entry.assetId);
    if (batchBlocked) folderSave.dismissBatch();
    setSaveBlocked('');
  }

  async function stop() {
    if (!run || !running || stopping) return;
    setStopping(true); setError('');
    try {
      const next = await readJson<Overview>(await fetch(baseUrl, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', runId: run.id }),
      }));
      applyOverview(next);
      setMessage('已停止，已写好的保留；点「继续写」只补没写完的');
    } catch (err) { setError(err instanceof Error ? err.message : '停止失败'); }
    finally { setStopping(false); }
  }

  async function continueWrite() {
    if (!run || !canContinue) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const next = await readJson<Overview>(await fetch(baseUrl, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'continue', runId: run.id, providerId }),
      }));
      applyOverview(next);
      setMessage(next.run?.message ?? '已继续写完');
    } catch (err) { setError(err instanceof Error ? err.message : '继续写失败'); }
    finally { setBusy(false); }
  }

  async function retry(copyIndex: number) {
    if (!run || retrying !== null || readOnly) return;
    setRetrying(copyIndex); setError(''); setMessage('');
    try {
      const next = await readJson<Overview>(await fetch(baseUrl, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'retry', runId: run.id, copyIndex, providerId }),
      }));
      applyOverview(next);
      setMessage(`第 ${copyIndex} 条已重写`);
    } catch (err) { setError(err instanceof Error ? err.message : '重试失败'); }
    finally { setRetrying(null); }
  }

  const scriptsByCopy = useMemo(() => {
    const groups = new Map<number, ScriptView[]>();
    for (const script of overview?.scripts ?? []) {
      const list = groups.get(script.copyIndex) ?? [];
      list.push(script);
      groups.set(script.copyIndex, list);
    }
    return [...groups.entries()].sort((left, right) => left[0] - right[0]);
  }, [overview?.scripts]);

  const numberValue = (value: string) => Math.max(0, Math.min(50, Math.floor(Number(value) || 0)));

  return <div className="card space-y-4 p-4">
    <div>
      <h2 className="text-base font-semibold text-ink">写脚本</h2>
      <p className="mt-1 text-sm text-ink-secondary">按爆文模板和各平台可用的素材写脚本。有口播台词时会引用原句，没有口播时整篇用配音。</p>
    </div>

    {saveSnapshot.state === 'saving' && <div role="status" data-testid="write-folder-save-pending"
      className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm text-ink-secondary">
      素材分类还在保存（{saveSnapshot.pendingChanges} 条待提交）。可以继续设置；点「写脚本」会先等保存完成。
    </div>}
    {(saveBlocked || batchBlocked || blockingEntries.some(entry => entry.phase === 'error')) && <div role="alert" data-testid="write-folder-save-blocked"
      className="rounded-lg border border-fail/40 bg-fail/5 p-3 text-sm text-ink">
      <p className="font-medium text-fail">{saveBlocked || '素材分类有未保存改动，写脚本已暂停。'}</p>
      <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-xs text-ink-secondary">
        {blockingEntries.map(entry => <li key={entry.assetId} data-asset-id={entry.assetId}>
          {materialNames[entry.assetId] || entry.assetId}
          {entry.phase === 'error' ? `：${entry.error || '保存失败'}` : '：等待保存'}
        </li>)}
        {batchBlocked && <li>批量分类 {batchBlocked.assetIds.length} 条：{batchBlocked.error || '保存失败'}</li>}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" onClick={retryBlockedSaves}>重试保存</button>
        <button type="button" className="btn-secondary" onClick={discardBlockedSaves}>撤销未保存改动</button>
      </div>
    </div>}

    {!overview && <p role="status" className="text-sm text-ink-secondary">正在读取写脚本设置…</p>}
    {overview && overview.readiness.materialCount === 0 && <div role="status" data-testid="write-empty-materials"
      className="rounded-lg border border-dashed border-hairline bg-surface-subtle p-4 text-sm text-ink-secondary">
      <p className="font-medium text-ink">当前素材池还没有可用素材</p>
      <p className="mt-1">回到「准备素材」导入原片或恢复已停用的素材，再点「分析素材」。</p>
    </div>}
    {overview && !overview.readiness.ok && <div role="alert" className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm text-ink">
      <p className="font-medium">还不能写脚本</p>
      {overview.readiness.setupMessages.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {overview.readiness.setupMessages.map(item => <li key={item}>{item}</li>)}
      </ul>}
      {overview.readiness.materialGaps.length > 0 && <>
        <p className="mt-1 text-ink-secondary">可回到「准备素材」补分析，或停用下列素材。本批次将使用其余素材，原片保留。</p>
        <ul className="mt-1 max-h-52 divide-y divide-hairline overflow-y-auto">
          {overview.readiness.materialGaps.map(item => <li key={item.assetId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <div className="min-w-0 break-all">
              <p>{item.logicalCode} · {item.fileName}</p>
              <p className="text-xs text-ink-secondary">{item.missing.join(' · ')}</p>
              {materialUsage.error?.assetId === item.assetId && <p className="text-xs text-fail">{materialUsage.error.message}</p>}
            </div>
            <button type="button" className="btn-secondary text-xs"
              title={`在本批次停用 ${item.fileName}`}
              disabled={readOnly || busy || running || materialUsage.savingAssetId !== null}
              onClick={() => void disableMaterial(item.assetId, item.fileName)}>
              {materialUsage.savingAssetId === item.assetId ? '保存中…' : '停用此素材'}
            </button>
          </li>)}
        </ul>
      </>}
    </div>}

    {overview && <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
        <div className="space-y-2">
          <span className="text-sm font-medium text-ink">平台和条数</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {VIRAL_PLATFORMS.map(platform => {
              const selected = (counts[platform] ?? 0) > 0;
              return <div key={platform} className={`flex items-center gap-2 rounded-lg border p-2 text-sm ${selected ? 'border-accent bg-accent/5' : 'border-hairline'}`}>
                <input type="checkbox" id={`viral-write-${platform}`} checked={selected} disabled={readOnly || busy || running}
                  aria-label={`写 ${platform} 的脚本`}
                  onChange={event => {
                    const checked = event.target.checked;
                    setCounts(current => ({ ...current, [platform]: checked ? Math.max(1, current[platform] ?? 1) : 0 }));
                  }} />
                <label htmlFor={`viral-write-${platform}`} className="min-w-0 flex-1 cursor-pointer truncate">{platform}</label>
                <input type="number" min={0} max={50} value={counts[platform] ?? 0}
                  aria-label={`${platform} 写几条`} disabled={readOnly || busy || running || !selected}
                  className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-sm"
                  onChange={event => setCounts(current => ({ ...current, [platform]: numberValue(event.target.value) }))} />
              </div>;
            })}
          </div>
        </div>
        <div className="space-y-2">
          <span className="text-sm font-medium text-ink">目标时长（秒）</span>
          <div className="space-y-1">
            {VIRAL_PLATFORMS.filter(platform => (counts[platform] ?? 0) > 0).map(platform => <label key={platform} className="flex items-center gap-2 text-sm">
              <span className="w-20 text-ink-secondary">{platform}</span>
              <input type="number" min={5} max={180} value={durations[platform] ?? VIRAL_DEFAULT_DURATIONS[platform]}
                aria-label={`${platform} 目标时长`} disabled={readOnly || busy || running}
                className="w-20 rounded border border-hairline bg-surface px-2 py-1 text-sm"
                onChange={event => setDurations(current => ({
                  ...current, [platform]: Math.max(5, Math.min(180, Math.floor(Number(event.target.value) || VIRAL_DEFAULT_DURATIONS[platform]))),
                }))} />
            </label>)}
            {!VIRAL_PLATFORMS.some(platform => (counts[platform] ?? 0) > 0) && <p className="text-xs text-ink-tertiary">选平台后可以改目标时长</p>}
          </div>
        </div>
        <div className="space-y-2">
          <span className="text-sm font-medium text-ink">每条出几份</span>
          <select value={copies} aria-label="每条出几份" disabled={readOnly || busy || running}
            className="rounded border border-hairline bg-surface px-2 py-1 text-sm"
            onChange={event => setCopies(Number(event.target.value))}>
            {Array.from({ length: VIRAL_WRITE_MAX_COPIES_PER_SCRIPT }, (_, index) => index + 1)
              .map(value => <option key={value} value={value}>{value} 份</option>)}
          </select>
          <p className="text-xs text-ink-tertiary">多出的份数只换镜头，不另写文案</p>
        </div>
      </div>

      {!providerId && <p className="text-sm text-warn">先在页面最上面选「AI 模型」，才能写脚本。</p>}

      <div className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm">
        <p className="text-ink">预计 {estimate.scriptCount} 条文案 · 产出 {estimate.outputCount} 行 · 约 {estimate.estimatedCalls} 次文本调用 · 大概 {formatSeconds(estimate.estimatedSeconds)}</p>
        <p className="mt-1 text-xs text-ink-tertiary">按每条约 11 次调用估，单条上限 12 次；并发 2。一次最多写 50 条。</p>
        {estimate.overLimit && <p role="alert" className="mt-1 text-sm text-fail">超过一次 50 条的上限，请减少条数分批写。</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={!canWrite || !providerId || estimate.overLimit || estimate.scriptCount === 0}
          onClick={() => void start()}>
          {busy ? '正在写…' : running ? '正在写…' : run && !running ? '再写一批' : '写脚本'}
        </button>
        <button type="button" className="btn-secondary" disabled={!running || stopping} onClick={() => void stop()}>
          {stopping ? '正在停止…' : '停止'}
        </button>
        <button type="button" className="btn-secondary" disabled={!canContinue || !providerId} onClick={() => void continueWrite()}>
          继续写
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setError(''); void load().catch(err => setError(err instanceof Error ? err.message : '刷新失败')); }}>
          刷新
        </button>
        {running && <span role="status" className="text-sm text-ink-secondary">正在写：{run!.counts.ready}/{run!.counts.total} 条完成，{run!.counts.failed} 条失败</span>}
      </div>
      {error && <p role="alert" className="text-sm text-fail">{error}</p>}
      {message && <p role="status" className="text-sm text-ok">{message}</p>}
      {run && run.message && <p className="text-sm text-ink-secondary">{run.message}</p>}
    </div>}

    {run && <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">已写列表</h3>
        <span className="text-xs text-ink-tertiary">
          共 {run.counts.total} 条文案 · 已写好 {run.counts.ready} · 失败 {run.counts.failed} · 排队 {run.counts.queued} · 调用 {run.callCount} 次
        </span>
      </div>
      {hasFailed && <p className="text-sm text-fail">有 {run.counts.failed} 条失败：{run.errors.map(item => `第 ${item.copyIndex} 条：${item.message}`).join('；')}</p>}
      {scriptsByCopy.length === 0 && <p className="text-sm text-ink-secondary">还没有写出文案。</p>}
      <ol className="space-y-2">
        {scriptsByCopy.map(([copyIndex, rows]) => {
          const first = rows[0];
          const failed = first.status === 'failed';
          return <li key={copyIndex} className="rounded-lg border border-hairline bg-surface p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-tertiary">
              <span className="font-medium text-ink">第 {copyIndex} 条</span>
              <span>{first.platform}</span>
              <span>{[first.template.scriptCode, first.template.name].filter(Boolean).join(' · ')}</span>
              <span>调用 {first.callCount} 次</span>
              <span className={failed ? 'text-fail' : first.status === 'ready' ? 'text-ok' : 'text-ink-secondary'}>{statusText(first.status)}</span>
              {rows.length > 1 && <span>{rows.length} 份</span>}
            </div>
            {first.title && <p className="mt-1 text-sm font-medium text-ink">{first.title}</p>}
            {first.bodyText && <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-sm text-ink-secondary">{first.bodyText}</pre>}
            {first.errorMessage && <p className="mt-1 text-sm text-fail">{first.errorMessage}</p>}
            {failed && <button type="button" className="btn-secondary mt-2" disabled={readOnly || retrying !== null || running || !providerId}
              onClick={() => void retry(copyIndex)}>{retrying === copyIndex ? '正在重试…' : '重试这一条'}</button>}
          </li>;
        })}
      </ol>
    </div>}
  </div>;
}
