'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ViralSellingPointsView, ViralSellingPointView, ViralExtractRunView } from '@/lib/live-mixcut/viral/selling-points';
import type { ViralComparisonsView } from '@/lib/live-mixcut/viral/comparisons';
import { estimateViralSellingPointExtraction } from '@/lib/live-mixcut/viral/extract-estimate';

type ComparisonModel = { id: string; name: string; model: string };
type ComparisonView = ViralComparisonsView & { models?: ComparisonModel[]; state?: string };
type View = ViralSellingPointsView & {
  models?: ComparisonModel[];
  /** 「提取卖点」运行最后一步自动对照的结果说明。 */
  comparison?: { state: string; message: string } | null;
};

const MODEL_STORAGE_KEY = 'live-mixcut:viral-selling-point-model';
const COMPARISON_MODEL_STORAGE_KEY = 'live-mixcut:viral-comparison-model';
const LIMIT_LABELS: Record<string, string> = {
  footnote: '脚注', model: '适用款式', spec: '适用规格', source: '数据来源', other: '其他',
};
const PHASE_LABELS: Record<string, string> = {
  tiling: '切片', extract: '读取详情页', dedupe: '去重', verify: '证据核验', organize: '整理卖点', save: '保存版本', done: '完成',
};

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
}

function storedModel(models: ComparisonModel[] | undefined, key = MODEL_STORAGE_KEY): string {
  if (typeof window === 'undefined' || !models?.length) return '';
  const stored = window.localStorage.getItem(key);
  return stored && models.some(model => model.id === stored) ? stored : '';
}

function runTone(run: ViralExtractRunView | null | undefined): string {
  if (!run) return '';
  return run.state === 'running' ? 'text-ink-secondary' : run.state === 'completed' ? 'text-ok'
    : run.state === 'cancelled' ? 'text-warn' : 'text-fail';
}

function runLabel(run: ViralExtractRunView | null | undefined): string {
  if (!run) return '';
  return run.state === 'running' ? '正在提取' : run.state === 'completed' ? '完成'
    : run.state === 'cancelled' ? '已停止' : '未完成';
}

/** 证据预览：按记录里的页码和切片号从原图重切，看到的是详情页原文。 */
interface EvidenceTile { pageIndex: number; tileRef: string; mimeType: string; imageBase64: string }
function EvidenceTiles({ projectId, libraryId, pointId, onClose }: {
  projectId: string; libraryId: string; pointId: string; onClose: () => void;
}) {
  const [tiles, setTiles] = useState<EvidenceTile[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/live-mixcut/viral/selling-points/evidence?projectId=${encodeURIComponent(projectId)}`
      + `&libraryId=${encodeURIComponent(libraryId)}&pointId=${encodeURIComponent(pointId)}`, { cache: 'no-store', signal: controller.signal })
      .then(read<{ tiles: EvidenceTile[] }>).then(value => { if (!controller.signal.aborted) setTiles(value.tiles ?? []); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取证据失败'); });
    return () => controller.abort();
  }, [projectId, libraryId, pointId]);
  return <div className="mt-2 rounded-lg border border-hairline bg-surface-subtle p-2">
    <div className="flex items-center justify-between gap-2">
      <p className="text-xs text-ink-secondary">详情页原文（按记录切片重新切出）</p>
      <button type="button" className="btn-secondary" onClick={onClose}>收起</button>
    </div>
    {error && <p role="alert" className="mt-1 text-xs text-fail">{error}</p>}
    {!tiles && !error && <p className="mt-1 text-xs text-ink-tertiary">正在重新切图…</p>}
    {tiles && <div className="mt-2 flex flex-wrap gap-2">
      {tiles.map(tile => <figure key={`${tile.pageIndex}:${tile.tileRef}`} className="w-40">
        <img src={`data:${tile.mimeType};base64,${tile.imageBase64}`} alt={`第 ${tile.pageIndex + 1} 页 ${tile.tileRef}`}
          className="w-full rounded border border-hairline" />
        <figcaption className="mt-1 text-xs text-ink-tertiary">第 {tile.pageIndex + 1} 页 · {tile.tileRef}</figcaption>
      </figure>)}
    </div>}
  </div>;
}

/**
 * 卖点清单：模型选择、提取/停止、版本切换、勾选、限定与原文依据。
 * 卖点库属于任务，换批次看到同一份；写脚本时冻结勾选由 07 做。
 */
export default function SellingPointPanel({ projectId, batchId, sourceFingerprint, readOnly }: {
  projectId: string; batchId: string; sourceFingerprint: string; readOnly: boolean;
}) {
  const [view, setView] = useState<View | null>(null);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>('');
  const [providerId, setProviderId] = useState('');
  const [busy, setBusy] = useState(false);
  // 提取请求还没返回时也要轮询运行记录，停止按钮才能在运行中出现。
  const [extracting, setExtracting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [evidencePointId, setEvidencePointId] = useState<string | null>(null);
  const [showAllErrors, setShowAllErrors] = useState(false);
  // 卖点对照素材和口播台词对照：结果按内容缓存，界面只读；「重新对照」才调用模型。
  const [comparison, setComparison] = useState<ComparisonView | null>(null);
  const [comparisonProviderId, setComparisonProviderId] = useState('');
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState('');
  const [comparisonMessage, setComparisonMessage] = useState('');
  const url = `/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(projectId)}`;

  const load = useCallback(async (libraryId?: string, signal?: AbortSignal) => {
    const query = libraryId ? `${url}&libraryId=${encodeURIComponent(libraryId)}` : url;
    const next = await read<View>(await fetch(query, { cache: 'no-store', signal }));
    if (signal?.aborted) return next;
    setView(current => ({ ...next, models: next.models ?? current?.models }));
    setProviderId(current => current || storedModel(next.models));
    return next;
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(read<View>).then(next => {
      if (controller.signal.aborted) return;
      setView(next);
      setProviderId(current => current || storedModel(next.models));
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取卖点库失败'); });
    return () => controller.abort();
  }, [url, sourceFingerprint]);

  const comparisonLibraryId = view?.library?.id ?? '';
  const comparisonModels = comparison?.models ?? [];
  const selectedComparisonModelId = comparisonModels.some(model => model.id === comparisonProviderId)
    ? comparisonProviderId : comparisonModels[0]?.id ?? '';

  // 打开或切换卖点库版本时只读缓存；选模型只改判断「要不要重新对照」，都不调用模型。
  useEffect(() => {
    if (!batchId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, batchId });
    if (comparisonLibraryId) params.set('libraryId', comparisonLibraryId);
    if (selectedComparisonModelId) params.set('providerId', selectedComparisonModelId);
    void fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, { cache: 'no-store', signal: controller.signal })
      .then(read<ComparisonView>)
      .then(next => {
        if (controller.signal.aborted) return;
        setComparison(current => ({ ...next, models: next.models ?? current?.models }));
        setComparisonProviderId(current => current || storedModel(next.models, COMPARISON_MODEL_STORAGE_KEY));
      })
      .catch(err => { if (!controller.signal.aborted) setComparisonError(err instanceof Error ? err.message : '读取对照结果失败'); });
    return () => controller.abort();
  }, [projectId, batchId, comparisonLibraryId, selectedComparisonModelId]);

  async function runComparison() {
    if (!view?.library || !selectedComparisonModelId || comparing || readOnly) return;
    setComparing(true); setComparisonError('');
    try {
      const params = new URLSearchParams({ projectId });
      const next = await read<ComparisonView>(await fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, libraryId: view.library.id, providerId: selectedComparisonModelId }),
      }));
      setComparison(current => ({ ...next, models: next.models ?? current?.models }));
      if (next.state === 'failed') setComparisonError(next.message || '对照失败，请重试');
      else setComparisonMessage(next.message || '');
    } catch (err) { setComparisonError(err instanceof Error ? err.message : '对照失败，请重试'); }
    finally { setComparing(false); }
  }

  const running = view?.run?.state === 'running';
  useEffect(() => {
    if (!running && !extracting) return;
    const controller = new AbortController();
    let sawRunning = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = async () => {
      try {
        const progress = await read<{ revision: number; run: ViralExtractRunView | null }>(
          await fetch(`${url}&progress=1`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (progress.run?.state === 'running') sawRunning = true;
        if (progress.run) setView(current => current ? { ...current, run: progress.run } : current);
        if (sawRunning && progress.run && progress.run.state !== 'running') {
          if (timer) clearInterval(timer);
          timer = null;
          await load(selectedLibraryId || undefined);
        }
      } catch { /* 下一拍再试 */ }
    };
    timer = setInterval(() => { void tick(); }, 1200);
    return () => { if (timer) clearInterval(timer); controller.abort(); };
  }, [running, extracting, url, load, selectedLibraryId]);

  async function startExtraction() {
    if (!view || busy || readOnly || running) return;
    setBusy(true); setExtracting(true); setError(''); setMessage(''); setShowAllErrors(false);
    try {
      const models = view.models ?? [];
      const modelId = models.some(model => model.id === providerId) ? providerId : models[0]?.id ?? '';
      if (!modelId) throw new Error('请选择能看图的提取模型');
      const next = await read<View>(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: view.revision, providerId: modelId, batchId,
          ...(selectedComparisonModelId ? { textProviderId: selectedComparisonModelId } : {}) }) }));
      setView({ ...next, models });
      setComparisonMessage(next.comparison?.message ?? '');
      setMessage(next.run?.state === 'completed' ? `已提取 ${next.points.length} 条卖点，默认全部勾选。`
        : next.run?.message ?? '提取没有完成，请查看原因');
    } catch (err) { setError(err instanceof Error ? err.message : '提取失败'); await load().catch(() => {}); }
    finally { setBusy(false); setExtracting(false); }
  }

  async function stopExtraction() {
    if (!view?.run || stopping) return;
    setStopping(true); setError('');
    try {
      const next = await read<View>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', runId: view.run.id, expectedRevision: view.revision }) }));
      setView(current => ({ ...next, models: current?.models }));
      setMessage('已停止提取，已看完的页面保留；再点「提取卖点」只补没完成的部分。');
    } catch (err) { setError(err instanceof Error ? err.message : '停止失败，请重试'); }
    finally { setStopping(false); }
  }

  async function toggleChecked(point: ViralSellingPointView) {
    if (!view?.library || busy || readOnly) return;
    setBusy(true); setError('');
    try {
      const next = await read<View>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checks', libraryId: view.library.id, expectedRevision: view.revision,
          checks: [{ pointId: point.id, checked: !point.checked }] }) }));
      setView(current => ({ ...next, models: current?.models }));
    } catch (err) { setError(err instanceof Error ? err.message : '勾选保存失败'); }
    finally { setBusy(false); }
  }

  async function switchVersion(libraryId: string) {
    setSelectedLibraryId(libraryId);
    setError('');
    try { await load(libraryId || undefined); }
    catch (err) { setError(err instanceof Error ? err.message : '读取版本失败'); }
  }

  const models = view?.models ?? [];
  const selectedModelId = models.some(model => model.id === providerId) ? providerId : models[0]?.id ?? '';
  const latestRevision = view?.revision ?? 0;
  const viewingLatest = !view?.library || view.library.revision === latestRevision;
  const points = view?.points ?? [];
  const errors = view?.run?.errors ?? [];
  const visibleErrors = showAllErrors ? errors : errors.slice(0, 6);
  const progress = view?.run?.progress;
  const currentLibrary = view?.library ?? null;
  const hasMaterialResult = Boolean(comparison?.sellingPointMaterials.result);
  const comparisonStale = Boolean(comparison && (comparison.sellingPointMaterials.stale || comparison.voiceLineReview.stale));
  const comparisonHasResult = Boolean(comparison && (comparison.sellingPointMaterials.result || comparison.voiceLineReview.result));
  const showRecompare = Boolean(comparison?.ready && (!comparisonHasResult || comparisonStale));
  const footageById = new Map((comparison?.points ?? []).map(item => [item.pointId, item]));
  const missingReasons = comparison?.materials.reasons ?? [];

  return <div className="card space-y-3 p-4" aria-label="卖点库">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">卖点清单</h2>
        <p className="mt-1 text-sm text-ink-secondary">点「提取卖点」才会读图：先切片，再按顺序看图提取、去重、复看可疑证据，最后整理成核心卖点＋详解。重新提取会生成新版本，旧版本保留。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {view?.libraries?.length ? <label className="text-sm text-ink">版本
          <select aria-label="卖点库版本" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={selectedLibraryId || (view.library?.id ?? '')} disabled={busy || running}
            onChange={event => void switchVersion(event.target.value)}>
            {view.libraries.map(library => <option key={library.id} value={library.id}>第 {library.revision} 版 · {library.pointCount} 条{library.revision === latestRevision ? '（当前）' : ''}</option>)}
          </select>
        </label> : null}
        <label className="text-sm text-ink">提取模型
          <select aria-label="卖点提取模型" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={selectedModelId} disabled={busy || running || readOnly || !models.length}
            onChange={event => {
              setProviderId(event.target.value);
              if (typeof window !== 'undefined') window.localStorage.setItem(MODEL_STORAGE_KEY, event.target.value);
            }}>
            <option value="">{models.length ? '请选择模型' : '暂无可用模型'}</option>
            {models.map(model => <option key={model.id} value={model.id}>{model.name} · {model.model}</option>)}
          </select>
        </label>
        <label className="text-sm text-ink">对照模型
          <select aria-label="卖点对照模型" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={selectedComparisonModelId} disabled={busy || running || readOnly || !comparisonModels.length}
            onChange={event => {
              setComparisonProviderId(event.target.value);
              if (typeof window !== 'undefined') window.localStorage.setItem(COMPARISON_MODEL_STORAGE_KEY, event.target.value);
            }}>
            <option value="">{comparisonModels.length ? '请选择文本模型' : '暂无可用文本模型'}</option>
            {comparisonModels.map(model => <option key={model.id} value={model.id}>{model.name} · {model.model}</option>)}
          </select>
        </label>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {running
        ? <button type="button" className="btn-secondary" disabled={stopping} onClick={() => void stopExtraction()}>{stopping ? '正在停止…' : '停止提取'}</button>
        : extracting
          ? <button type="button" className="btn-primary" disabled>提取中…</button>
          : <button type="button" className="btn-primary" disabled={busy || readOnly || !selectedModelId || !view?.images.length || !viewingLatest}
            onClick={() => void startExtraction()}>{view?.library ? '重新提取卖点' : '提取卖点'}</button>}
      <span className="text-xs text-ink-secondary">{view?.images.length ? `${view.images.length} 张详情页` : '请先导入详情页'}
        {view?.run ? ` · ${runLabel(view.run)}` : ''}</span>
      {view?.images.length && !running && !extracting
        ? <span className="text-xs text-ink-secondary" data-testid="viral-extract-estimate">
          {estimateViralSellingPointExtraction(view.images).text}
        </span>
        : null}
      {!models.length && <span className="text-xs text-warn">没有可用的看图模型，请先在辅助 AI 设置里配置。</span>}
    </div>
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    {view?.run && <div className="space-y-2">
      <p className={`text-sm ${runTone(view.run)}`}>
        {runLabel(view.run)}{view.run.phase && view.run.phase !== 'done' ? ` · ${PHASE_LABELS[view.run.phase] ?? view.run.phase}` : ''}
        {progress ? ` · 页 ${progress.pages.completed}/${progress.pages.total} · 切片 ${progress.tiles.completed}/${progress.tiles.total}` : ''}
        {view.run.callCount ? ` · 模型调用 ${view.run.callCount} 次` : ''}
        {progress?.reusedPages ? ` · 复用已看完的 ${progress.reusedPages} 页` : ''}
      </p>
      {view.run.state === 'running' && progress && progress.pages.total > 0 && <div className="h-1.5 overflow-hidden rounded bg-surface-subtle">
        <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round(progress.pages.completed / progress.pages.total * 100))}%` }} />
      </div>}
      {view.run.message && view.run.state !== 'running' && <p role="status" className="text-sm text-ink-secondary">{view.run.message}</p>}
      {errors.length > 0 && <div className="space-y-1">
        <p className="text-xs text-ink-secondary">提取说明：{errors.length} 条</p>
        <ul className="space-y-1 text-xs text-ink-tertiary">
          {visibleErrors.map((item, index) => <li key={index}>{item}</li>)}
        </ul>
        {errors.length > 6 && <button type="button" className="btn-secondary" onClick={() => setShowAllErrors(value => !value)}>
          {showAllErrors ? '收起说明' : `展开全部 ${errors.length} 条`}
        </button>}
      </div>}
    </div>}
    {view?.library && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3" aria-label="卖点对照">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink">卖点对照素材与口播</p>
          <p className="text-xs text-ink-secondary">
            {comparison
              ? comparison.ready
                ? `素材 ${comparison.materials.total} 段都已分析完；对照结果按卖点库版本、素材和模型缓存，模型没变不会重复调用。`
                : comparison.blockedReason === 'no_materials'
                  ? '这个批次还没有素材，先导入素材并「分析素材」。'
                  : `还有 ${comparison.materials.missingCount} 段素材没分析完（${missingReasons.join('、')}），先分析素材。`
              : '正在读取对照状态…'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {comparing
            ? <span className="text-sm text-ink-secondary">正在对照…</span>
            : showRecompare
              ? <button type="button" className="btn-secondary" disabled={busy || readOnly || !selectedComparisonModelId}
                onClick={() => void runComparison()}>重新对照</button>
              : null}
        </div>
      </div>
      {comparison?.blockedReason === 'missing_analysis' && <p className="text-sm text-warn">
        先分析素材：分析完成后才能对照卖点；还差 {comparison.materials.missingCount} 段（{missingReasons.join('、')}）。
      </p>}
      {comparison?.blockedReason === 'no_materials' && <p className="text-sm text-warn">
        先导入素材并「分析素材」，完成后再对照卖点。
      </p>}
      {comparison && comparison.ready && comparisonHasResult && !comparisonStale && !comparing
        && <p className="text-xs text-ok">对照已是最新。</p>}
      {!comparisonModels.length && <p className="text-xs text-warn">没有可用的文本模型；请先在辅助 AI 设置里配置文本模型，之后才能对照。</p>}
      {comparisonError && <p role="alert" className="text-sm text-fail">{comparisonError}</p>}
      {comparisonMessage && <p role="status" className="text-sm text-ok">{comparisonMessage}</p>}
    </div>}
    {view?.library && !viewingLatest && <p className="text-xs text-warn">正在查看第 {view.library.revision} 版（历史版本）。勾选只改这一版；写脚本用最新版。</p>}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0">
        {points.length > 0 ? <ul className="space-y-3">
          {points.map(point => {
            const footage = footageById.get(point.id);
            return <li key={point.id} className="rounded-lg border border-hairline bg-surface p-3">
              <div className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" aria-label={`勾选卖点 ${point.title}`} checked={point.checked}
                  disabled={busy || readOnly} onChange={() => void toggleChecked(point)} />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-ink">{point.title}
                    {point.riskLevel === 'high' && <span className="ml-2 rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn">含数字或功效说法 · 已复看证据</span>}
                  </p>
                  {hasMaterialResult && footage && <div className="rounded border border-hairline bg-surface-subtle px-2 py-1.5">
                    {footage.count > 0 ? <>
                      <p className="text-xs text-ink-secondary">有镜头 {footage.count} 段</p>
                      <ul className="mt-1 space-y-0.5 text-xs text-ink-tertiary">
                        {footage.examples.map(example => <li key={example.logicalCode} className="truncate"
                          title={`${example.fileName}${example.description ? ` · ${example.description}` : ''}`}>
                          <span className="font-medium text-ink-secondary">{example.logicalCode}</span>
                          {example.description ? ` · ${example.description}` : example.group ? ` · ${example.group}` : ''}
                        </li>)}
                      </ul>
                    </> : <p className="text-xs text-warn">有镜头 0 段，已列入补拍参考</p>}
                  </div>}
                  {point.factText && <p className="text-sm text-ink-secondary">卖点原文：{point.factText}</p>}
                  <p className="whitespace-pre-wrap text-sm text-ink">{point.detail}</p>
                  {point.evidence && <p className="break-words text-xs text-ink-secondary">详情页原文依据：{point.evidence}</p>}
                  {point.limits.length > 0 && <ul className="space-y-0.5 text-xs text-warn">
                    {point.limits.map((limit, index) => <li key={index}>限定 · {LIMIT_LABELS[limit.kind] ?? '其他'}：{limit.text}</li>)}
                  </ul>}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-xs text-ink-tertiary">来源：{point.pageIndexes.length ? point.pageIndexes.map(index => `第 ${index + 1} 页`).join('、') : '—'}</span>
                    {currentLibrary && <button type="button" className="btn-secondary"
                      onClick={() => setEvidencePointId(current => current === point.id ? null : point.id)}>
                      {evidencePointId === point.id ? '收起详情页依据' : '查看详情页依据'}
                    </button>}
                  </div>
                  {currentLibrary && evidencePointId === point.id && <EvidenceTiles projectId={projectId} libraryId={currentLibrary.id}
                    pointId={point.id} onClose={() => setEvidencePointId(null)} />}
                </div>
              </div>
            </li>;
          })}
        </ul> : view?.library
          ? <p className="text-sm text-ink-secondary">这个版本没有可显示的卖点。</p>
          : <p className="text-sm text-ink-secondary">还没有卖点。导入详情页、选好模型后点「提取卖点」。导入和选模型都不会调用模型。</p>}
      </div>
      <aside className="space-y-3" aria-label="补拍参考和口播台词">
        {hasMaterialResult && <div className="rounded-lg border border-hairline bg-surface p-3">
          <h3 className="text-sm font-medium text-ink">补拍参考</h3>
          <p className="mt-1 text-xs text-ink-secondary">没有对应镜头的卖点：讲了也配不上画面，下次可以补拍。</p>
          {(comparison?.needsFootage.length ?? 0) > 0 ? <ul className="mt-2 space-y-1 text-sm text-ink-secondary">
            {comparison!.needsFootage.map(item => <li key={item.pointId}>· {item.title}
              <span className="text-xs text-warn">（还没拍到对应画面）</span></li>)}
          </ul> : <p className="mt-2 text-sm text-ink-secondary">每条卖点都有镜头。</p>}
        </div>}
        <div className="rounded-lg border border-hairline bg-surface p-3">
          <h3 className="text-sm font-medium text-ink">口播台词</h3>
          <p className="mt-1 text-xs text-ink-secondary">全部口播台词（按实际说的话去重，speechText 为主）。暗示了卖点库里没有的说法的，标「要你定」。</p>
          {(comparison?.voiceLines.length ?? 0) > 0 ? <ul className="mt-2 space-y-2">
            {comparison!.voiceLines.map(line => <li key={line.line} className="min-w-0 text-sm">
              <p className="break-words text-ink">{line.line}</p>
              {line.requiresDecision && <p className="mt-0.5 break-words text-xs text-warn">
                <span className="mr-1 rounded bg-warn/10 px-1.5 py-0.5 text-[11px]">要你定</span>
                {line.suggests}
              </p>}
            </li>)}
          </ul> : <p className="mt-2 text-sm text-ink-secondary">{comparison ? '素材里还没有识别到口播台词。' : '正在读取对照结果…'}</p>}
        </div>
      </aside>
    </div>
    <p className="text-xs text-ink-tertiary">勾选保存到卖点库；写脚本时会冻结这次用的勾选。没有镜头的卖点列在「补拍参考」里，口播台词在右侧对照卖点库。</p>
  </div>;
}
