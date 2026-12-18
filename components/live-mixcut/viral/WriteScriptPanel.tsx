'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VIRAL_PLATFORMS, VIRAL_DEFAULT_DURATIONS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { estimateViralWriteRun, VIRAL_WRITE_MAX_COPIES_PER_SCRIPT } from '@/lib/live-mixcut/viral/write-estimate';
import { getFormulaMaterialFolderSaveManager } from '@/components/live-mixcut/formula/material-folder-save';
import { useFormulaMaterialUsage } from '@/components/live-mixcut/formula/use-material-usage';
import type { ViralWriteReadiness } from '@/lib/live-mixcut/viral/copy-run';
import { COPY_PLAN_VERSION } from '@/lib/live-mixcut/viral/writing-version';

/** 和 copy-run.ts / write-estimate.ts 对齐的最小视图；界面只读这里用到的字段。 */
interface WritePointView { id: string; title: string; checked: boolean; hasFootage: boolean | null }
interface WriteStats {
  templateAnalyses: number; pointFilters: number; drafts: number; draftRefetches: number;
  repairs: number; networkRetries: number; total: number;
  templateCacheHits: number; pointFilterCacheHits: number;
}
interface WriteEstimate {
  scriptCount: number; outputCount: number; estimatedCalls: number; draftCalls: number;
  preparationCalls: number; maximumRepairCalls: number; maximumCalls: number;
  estimatedSeconds: number; concurrency: number; overLimit: boolean;
}
interface RunError { copyIndex: number; platform: string; code: string; message: string }
interface RunView {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  counts: { total: number; ready: number; failed: number; queued: number; writing: number };
  errors: RunError[];
  callCount: number;
  stats: WriteStats;
  message: string | null;
}
interface Overview {
  readiness: ViralWriteReadiness;
  sellingPoints: { points: WritePointView[]; checked: number };
  material: { total: number; voiceLines: string[]; groups: Array<{ group: string; count: number }> };
  defaults: { platformCounts: Record<string, number>; durations: Record<string, number>; copies: number };
  run: RunView | null;
  models: Array<{ id: string; name: string; model: string }>;
  concurrencyByProvider?: Record<string, number>;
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

export interface ScriptWriteNavigation {
  onWriteStart: (previousRunId: string | null) => void;
  onWriteEnd: (error?: string) => void;
  onOpenReview: () => void;
  reviewRevision: number;
}

interface WriteScriptSettings {
  counts: Record<string, number>;
  durations: Record<string, number>;
  copies: number;
  trialBatchId: string | null;
}

const WRITE_SCRIPT_SETTINGS = new Map<string, WriteScriptSettings>();

function readWriteScriptSettings(key: string): WriteScriptSettings {
  const existing = WRITE_SCRIPT_SETTINGS.get(key);
  if (existing) return { counts: { ...existing.counts }, durations: { ...existing.durations }, copies: existing.copies, trialBatchId: existing.trialBatchId };
  return { counts: {}, durations: { ...VIRAL_DEFAULT_DURATIONS }, copies: 1, trialBatchId: null };
}

function patchWriteScriptSettings(key: string, patch: Partial<WriteScriptSettings>): void {
  WRITE_SCRIPT_SETTINGS.set(key, { ...readWriteScriptSettings(key), ...patch });
}

export default function WriteScriptPanel({ projectId, batchId, readOnly, materialRevision, sellingPointSelection, selectionReady, aiModelId, onModelLock, onMaterialUsageChanged, onOpenMaterials, onWriteStart, onWriteEnd, onOpenReview, reviewRevision }: ScriptWriteNavigation & {
  projectId: string;
  batchId: string;
  readOnly: boolean;
  materialRevision: number;
  sellingPointSelection: string;
  selectionReady: boolean;
  onOpenMaterials: () => void;
  onMaterialUsageChanged?: () => void | Promise<void>;
  /** 页面最上面选的「AI 模型」（工单 13）；空字符串表示还没选。 */
  aiModelId: string;
  /** 写文案进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
}) {
  const settingsKey = `${projectId}:${batchId}`;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>(() => readWriteScriptSettings(settingsKey).counts);
  const [durations, setDurations] = useState<Record<string, number>>(() => readWriteScriptSettings(settingsKey).durations);
  const [trialBatchId, setTrialBatchId] = useState<string | null>(() => readWriteScriptSettings(settingsKey).trialBatchId);
  const [copies, setCopies] = useState(() => readWriteScriptSettings(settingsKey).copies);
  // 工单 07：定位素材/切页会让脚本面板暂时卸载；平台限数/时长/份数与试跑勾选按任务+批次保留。
  useEffect(() => { patchWriteScriptSettings(settingsKey, { counts }); }, [settingsKey, counts]);
  useEffect(() => { patchWriteScriptSettings(settingsKey, { durations }); }, [settingsKey, durations]);
  useEffect(() => { patchWriteScriptSettings(settingsKey, { copies }); }, [settingsKey, copies]);
  useEffect(() => { patchWriteScriptSettings(settingsKey, { trialBatchId }); }, [settingsKey, trialBatchId]);
  const providerId = aiModelId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saveBlocked, setSaveBlocked] = useState('');
  const [materialNames, setMaterialNames] = useState<Record<string, string>>({});
  const submitting = useRef(false);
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
    if (!signal?.aborted) applyOverview(next);
  }, [baseUrl, applyOverview]);
  const materialUsage = useFormulaMaterialUsage(projectId, batchId, async () => {
    await Promise.all([load(), onMaterialUsageChanged?.()]);
  });

  useEffect(() => {
    const controller = new AbortController();
    // 放到下一拍再读：effect 里同步 setState 会触发级联渲染。
    const timer = setTimeout(() => {
      void load(controller.signal).catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取写脚本设置失败');
      });
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load, materialRevision, sellingPointSelection, reviewRevision]);

  const estimate = useMemo<WriteEstimate>(
    () => estimateViralWriteRun({
      platformCounts: counts as Partial<Record<ViralPlatform, number>>,
      copies,
      providerConcurrency: providerId ? overview?.concurrencyByProvider?.[providerId] : undefined,
    }),
    [counts, copies, overview?.concurrencyByProvider, providerId],
  );

  const run = overview?.run ?? null;
  const running = run?.state === 'running';
  const canWrite = selectionReady && Boolean(overview?.readiness.ok) && !running && !readOnly && !busy && !materialUsage.savingAssetId;
  const modelLocked = running || busy;
  useEffect(() => { onModelLock?.('write-script', modelLocked); }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('write-script', false), [onModelLock]);

  async function start() {
    if (!canWrite || submitting.current) return;
    if (!estimate.scriptCount) { setError('请至少选一个平台，并写 1 条以上'); return; }
    submitting.current = true;
    setBusy(true); setError(''); setMessage(''); setSaveBlocked('');
    // 导航不拦保存；真正启动前等本次分类提交结束。失败时保留待保存值，
    // 必须由用户重试或撤销，不能用界面上的新分类配旧数据库资料开写。
    const settled = await folderSave.waitForIdle();
    if (!settled.ok || folderSave.hasBlockingChanges()) {
      const current = folderSave.getSnapshot();
      setSaveBlocked(`还有 ${current.pendingChanges} 条素材分类没有保存成功。重试保存或撤销失败改动后才能开始写脚本。`);
      submitting.current = false;
      setBusy(false);
      return;
    }
    onWriteStart(run?.id ?? null);
    try {
      const next = await readJson<Overview>(await fetch(baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platformCounts: counts, durations, copies, providerId,
          ...(trialBatchId === batchId ? { planVersion: COPY_PLAN_VERSION } : {}) }),
      }));
      applyOverview(next);
      onWriteEnd();
    } catch (err) {
      const reason = err instanceof Error ? err.message : '写脚本失败，请重试';
      setError(reason);
      onWriteEnd(reason);
      await load().catch(() => undefined);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function disableMaterial(assetId: string, fileName: string) {
    setMessage('');
    if (await materialUsage.setDisabled(assetId, true)) {
      setMessage(`已将 ${fileName} 标为废片，可在「准备素材」的废片清单恢复使用。`);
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

  const numberValue = (value: string) => Math.max(0, Math.min(50, Math.floor(Number(value) || 0)));

  return <section aria-label="写脚本设置" className="card min-w-0 space-y-4 p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">写脚本</h2>
        <p className="mt-1 text-sm text-ink-secondary">选择投放平台，并填写每个平台的脚本条数。</p>
      </div>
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
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {overview && !overview.readiness.ok && <div role="status" data-testid={overview.readiness.materialCount === 0 ? 'write-empty-materials' : undefined}
      className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm text-ink">
      <p className="font-medium">还不能写脚本</p>
      {overview.readiness.setupMessages.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {overview.readiness.setupMessages.map(item => <li key={item}>{item}</li>)}
      </ul>}
      {(overview.readiness.materialCount === 0 || overview.readiness.materialGaps.length > 0) &&
        <button type="button" className="btn-secondary mt-2" onClick={onOpenMaterials}>去准备素材</button>}
      {overview.readiness.materialGaps.length > 0 && <>
        <p className="mt-1 text-ink-secondary">画面分析失败的素材可在「准备素材 → 素材状态 → 待处理」点「重新分析」，会保留人工片段和分类。标为废片后本批次将使用其余素材，原片保留。</p>
        <ul className="mt-1 max-h-52 divide-y divide-hairline overflow-y-auto">
          {overview.readiness.materialGaps.map(item => <li key={item.assetId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <div className="min-w-0 break-all">
              <p>{item.logicalCode} · {item.fileName}</p>
              <p className="text-xs text-ink-secondary">{item.missing.join(' · ')}</p>
              {materialUsage.error?.assetId === item.assetId && <p className="text-xs text-fail">{materialUsage.error.message}</p>}
            </div>
            <button type="button" className="btn-secondary text-xs"
              title={`本批次不再取用这段原片：${item.fileName}`}
              disabled={readOnly || busy || running || materialUsage.savingAssetId !== null}
              onClick={() => void disableMaterial(item.assetId, item.fileName)}>
              {materialUsage.savingAssetId === item.assetId ? '保存中…' : '标为废片'}
            </button>
          </li>)}
        </ul>
      </>}
    </div>}

    {overview && <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">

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
        <details className="sm:col-span-2">
          <summary className="w-fit cursor-pointer text-sm text-ink-secondary">更多设置 · 时长与份数</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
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
        </details>
      </div>

      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" className="mt-1" data-testid="viral-copy-plan-trial"
          checked={trialBatchId === batchId} disabled={readOnly || busy || running}
          onChange={event => setTrialBatchId(event.target.checked ? batchId : null)} />
        <span>按买家问题规划写稿（试验）
          <span className="block text-xs text-ink-secondary">先分配主卖点和实拍动作，再核对原文。只影响新生成或追加的脚本，重试沿用原设置。</span>
        </span>
      </label>
      {!providerId && <p className="text-sm text-warn">请先选择 AI 模型。</p>}
      {estimate.overLimit && <p role="alert" className="text-sm text-fail">一次最多写 50 条，请减少条数。</p>}
      <div className="space-y-3 border-t border-hairline pt-4">
        <p className="text-xs leading-relaxed text-ink-secondary">
          预计 {estimate.scriptCount} 条文案 · 产出 {estimate.outputCount} 行 · 缓存命中时首稿 {estimate.draftCalls} 次
          {estimate.preparationCalls > 0 ? ` + 冷缓存准备 ${estimate.preparationCalls} 次` : '，模板与卖点准备复用缓存'}
          {' · '}每条最多再修补一次（上限共 {estimate.maximumCalls} 次）
          {' · '}按当前 {estimate.concurrency} 路并发约 {formatSeconds(estimate.estimatedSeconds)}
        </p>
        {run && <p className="text-xs leading-relaxed text-ink-secondary" data-testid="write-request-stats">
          上次实发 {run.stats.total} 次：首稿 {run.stats.drafts}、空稿重取 {run.stats.draftRefetches}、
          修补 {run.stats.repairs}、模板拆解 {run.stats.templateAnalyses}、卖点筛选 {run.stats.pointFilters}、
          网络重试 {run.stats.networkRetries}；准备缓存命中 {run.stats.templateCacheHits + run.stats.pointFilterCacheHits} 次。
        </p>}
        {run && run.counts.ready > 0 && <p className="text-xs leading-relaxed text-ink-secondary" data-testid="write-append-hint">
          当前已有 {run.counts.ready} 条脚本；本次新生成的会追加在后面，除非在审脚本表里手动删除，不会覆盖原有脚本。
        </p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-primary" disabled={!canWrite || !providerId || estimate.overLimit || !estimate.scriptCount}
            onClick={() => void start()}>{busy || running ? '正在生成…' : run && run.counts.ready > 0 ? '追加生成脚本' : '生成脚本'}</button>
          {run && run.counts.total > 0 && <button type="button" className="btn-secondary" onClick={onOpenReview}>查看本批脚本</button>}
        </div>
      </div>
      {message && <p role="status" className="text-sm text-ok">{message}</p>}
    </div>}
  </section>;
}
