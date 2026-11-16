'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ViralSellingPointsView, ViralSellingPointView, ViralExtractRunView } from '@/lib/live-mixcut/viral/selling-points';
import type { ViralComparisonsView } from '@/lib/live-mixcut/viral/comparisons';
import { estimateViralSellingPointExtraction } from '@/lib/live-mixcut/viral/extract-estimate';

type View = ViralSellingPointsView & {
  /** 「提取卖点」运行最后一步自动对照的结果说明。 */
  comparison?: { state: string; message: string } | null;
};
type ComparisonView = ViralComparisonsView & { state?: string };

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

function toggled(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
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
 * 卖点清单和口播台词（工单 05、06、13）。
 *
 * 模型由页面最上面的「AI 模型」统一选，这里不再单独选。
 * 卖点默认收起成一行：勾选框、标题和标签；点标题展开详解，「全部展开」一次展开全部。
 * 展开后，限定、卖点原文、详情页原文、镜头例子再收在「看依据和限定」里。
 * 口播台词单独一块放在卖点清单下面，按文件名里的台词合并，点开看原声。
 * 卖点库属于任务，换批次看到同一份；写脚本时冻结勾选由 07 做。
 */
export default function SellingPointPanel({ projectId, batchId, sourceFingerprint, readOnly, aiModelId, onModelLock }: {
  projectId: string; batchId: string; sourceFingerprint: string; readOnly: boolean;
  /** 页面最上面选的「AI 模型」；空字符串表示还没选。 */
  aiModelId: string;
  /** 提取或对照进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  // 提取请求还没返回时也要轮询运行记录，停止按钮才能在运行中出现。
  const [extracting, setExtracting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [evidencePointId, setEvidencePointId] = useState<string | null>(null);
  // 卖点默认收起成一行（勾选框、标题、标签）；点标题展开详解。展开后「看依据和限定」再收一层。
  const [expandedPoints, setExpandedPoints] = useState<Set<string>>(() => new Set());
  const [openPoints, setOpenPoints] = useState<Set<string>>(() => new Set());
  const [showNotes, setShowNotes] = useState(false);
  // 卖点对照素材和口播台词对照：结果按内容缓存，界面只读；「重新对照」才调用模型。
  const [comparison, setComparison] = useState<ComparisonView | null>(null);
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState('');
  const [comparisonMessage, setComparisonMessage] = useState('');
  const [openLines, setOpenLines] = useState<Set<string>>(() => new Set());
  const url = `/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(projectId)}`;

  const load = useCallback(async (libraryId?: string, signal?: AbortSignal) => {
    const query = libraryId ? `${url}&libraryId=${encodeURIComponent(libraryId)}` : url;
    const next = await read<View>(await fetch(query, { cache: 'no-store', signal }));
    if (!signal?.aborted) setView(next);
    return next;
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(read<View>).then(next => {
      if (!controller.signal.aborted) setView(next);
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取卖点库失败'); });
    return () => controller.abort();
  }, [url, sourceFingerprint]);

  const comparisonLibraryId = view?.library?.id ?? '';

  // 打开或切换卖点库版本时只读缓存，不调用模型。要不要重新对照只看卖点库和素材，换模型不算。
  useEffect(() => {
    if (!batchId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, batchId });
    if (comparisonLibraryId) params.set('libraryId', comparisonLibraryId);
    void fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, { cache: 'no-store', signal: controller.signal })
      .then(read<ComparisonView>)
      .then(next => { if (!controller.signal.aborted) setComparison(next); })
      .catch(err => { if (!controller.signal.aborted) setComparisonError(err instanceof Error ? err.message : '读取对照结果失败'); });
    return () => controller.abort();
  }, [projectId, batchId, comparisonLibraryId]);

  async function runComparison() {
    if (!view?.library || !aiModelId || comparing || readOnly) return;
    setComparing(true); setComparisonError(''); setComparisonMessage('');
    try {
      const params = new URLSearchParams({ projectId });
      const next = await read<ComparisonView>(await fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, libraryId: view.library.id, providerId: aiModelId }),
      }));
      setComparison(next);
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

  // 提取或对照进行中时锁住「AI 模型」；卸载时放开。
  const modelLocked = running || extracting || comparing;
  useEffect(() => {
    onModelLock?.('selling-points', modelLocked);
  }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('selling-points', false), [onModelLock]);

  async function startExtraction() {
    if (!view || busy || readOnly || running || !aiModelId) return;
    setBusy(true); setExtracting(true); setError(''); setMessage(''); setShowNotes(false);
    setComparisonError(''); setComparisonMessage('');
    try {
      const next = await read<View>(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: view.revision, providerId: aiModelId, batchId }) }));
      setView(next);
      setComparisonMessage(next.comparison?.state === 'completed' ? next.comparison.message : '');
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
      setView(next);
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
      setView(next);
    } catch (err) { setError(err instanceof Error ? err.message : '勾选保存失败'); }
    finally { setBusy(false); }
  }

  async function switchVersion(libraryId: string) {
    setSelectedLibraryId(libraryId);
    setError('');
    try { await load(libraryId || undefined); }
    catch (err) { setError(err instanceof Error ? err.message : '读取版本失败'); }
  }

  const latestRevision = view?.revision ?? 0;
  const viewingLatest = !view?.library || view.library.revision === latestRevision;
  const points = view?.points ?? [];
  const notes = view?.run?.errors ?? [];
  const progress = view?.run?.progress;
  const currentLibrary = view?.library ?? null;
  const hasMaterialResult = Boolean(comparison?.sellingPointMaterials.result);
  const comparisonStale = Boolean(comparison && (comparison.sellingPointMaterials.stale || comparison.voiceLineReview.stale));
  const comparisonHasResult = Boolean(comparison && (comparison.sellingPointMaterials.result || comparison.voiceLineReview.result));
  const showRecompare = Boolean(comparison?.ready && (!comparisonHasResult || comparisonStale));
  const footageById = new Map((comparison?.points ?? []).map(item => [item.pointId, item]));
  const missingReasons = comparison?.materials.reasons ?? [];
  const checkedCount = points.filter(point => point.checked).length;
  const withFootage = (comparison?.points ?? []).filter(item => item.count > 0).length;
  const needsFootage = comparison?.needsFootage ?? [];
  const allExpanded = points.length > 0 && points.every(point => expandedPoints.has(point.id));
  const voiceGroups = comparison?.voiceLineGroups ?? [];
  const decideCount = voiceGroups.filter(group => group.requiresDecision).length;

  let comparisonStatus = <span className="text-ink-tertiary">正在读取对照状态…</span>;
  if (comparison?.blockedReason === 'no_materials') {
    comparisonStatus = <span className="text-warn">这个批次还没有素材，先导入素材并「分析素材」。</span>;
  } else if (comparison?.blockedReason === 'missing_analysis') {
    comparisonStatus = <span className="text-warn">还差 {comparison.materials.missingCount} 段素材没分析完（{missingReasons.join('、')}），先分析素材。</span>;
  } else if (comparing) {
    comparisonStatus = <span className="text-ink-secondary">正在对照…</span>;
  } else if (comparison && comparisonHasResult && !comparisonStale) {
    comparisonStatus = <span className="text-ok">对照已是最新。</span>;
  } else if (comparison) {
    comparisonStatus = <span className="text-warn">{comparisonStale ? '卖点库或素材变了，要重新对照。' : '还没对照。'}</span>;
  }

  return <>
    <div className="card space-y-3 p-4" aria-label="卖点库">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">卖点清单</h2>
          <p className="mt-1 text-sm text-ink-secondary">点「提取卖点」才会读图：先切片，同页看图和证据复看最多 4 路并发，再按原顺序去重、整理成核心卖点＋详解。重新提取会生成新版本，旧版本保留。</p>
        </div>
        {view?.libraries?.length ? <label className="text-sm text-ink">版本
          <select aria-label="卖点库版本" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={selectedLibraryId || (view.library?.id ?? '')} disabled={busy || running}
            onChange={event => void switchVersion(event.target.value)}>
            {view.libraries.map(library => <option key={library.id} value={library.id}>第 {library.revision} 版 · {library.pointCount} 条{library.revision === latestRevision ? '（当前）' : ''}</option>)}
          </select>
        </label> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {running
          ? <button type="button" className="btn-secondary" disabled={stopping} onClick={() => void stopExtraction()}>{stopping ? '正在停止…' : '停止提取'}</button>
          : extracting
            ? <button type="button" className="btn-primary" disabled>提取中…</button>
            : <button type="button" className="btn-primary" disabled={busy || readOnly || !aiModelId || !view?.images.length || !viewingLatest}
              onClick={() => void startExtraction()}>{view?.library ? '重新提取卖点' : '提取卖点'}</button>}
        <span className="text-xs text-ink-secondary">{view?.images.length ? `${view.images.length} 张详情页` : '请先导入详情页'}
          {view?.run ? ` · ${runLabel(view.run)}` : ''}</span>
        {view?.images.length && !running && !extracting
          ? <span className="text-xs text-ink-secondary" data-testid="viral-extract-estimate">
            {estimateViralSellingPointExtraction(view.images).text}
          </span>
          : null}
        {!aiModelId && <span className="text-xs text-warn">先在页面最上面选「AI 模型」。</span>}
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
      </div>}
      {(currentLibrary || notes.length > 0) && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-secondary">
        {currentLibrary && <span>第 {currentLibrary.revision} 版{currentLibrary.model ? `用 ${currentLibrary.model.name} 提取` : ''}</span>}
        {/* 外层壳会把按钮文字颜色重置成 inherit，颜色放在里面的文字上。 */}
        {notes.length > 0 && <button type="button" className="hover:underline" aria-expanded={showNotes}
          onClick={() => setShowNotes(value => !value)}><span className="text-accent">{showNotes ? '收起提取说明' : `提取说明 ${notes.length} 条`}</span></button>}
      </div>}
      {showNotes && notes.length > 0 && <ul className="space-y-1 text-xs text-ink-tertiary" aria-label="提取说明">
        {notes.map((item, index) => <li key={index}>{item}</li>)}
      </ul>}
      {view?.library && <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="卖点对照">
        <span className="text-ink-secondary">对照素材和口播：</span>
        {comparisonStatus}
        {showRecompare && !comparing && <button type="button" className="btn-secondary" disabled={busy || readOnly || !aiModelId}
          onClick={() => void runComparison()}>重新对照</button>}
        {comparisonError && <span role="alert" className="text-fail">{comparisonError}</span>}
        {comparisonMessage && <span role="status" className="text-ok">{comparisonMessage}</span>}
        {comparison && comparison.materials.pending.length > 0 && <details className="w-full">
          <summary className="cursor-pointer text-warn">查看 {comparison.materials.pending.length} 段未完成素材</summary>
          <ul className="mt-1 max-h-32 space-y-1 overflow-auto rounded bg-warn/5 p-2 text-ink-secondary">
            {comparison.materials.pending.map(item => <li key={item.assetId}>
              <span className="font-medium text-ink">{item.logicalCode}</span> · {item.fileName} · {item.missing.join('、')}
            </li>)}
          </ul>
        </details>}
      </div>}
      {view?.library && !viewingLatest && <p className="text-xs text-warn">正在查看第 {view.library.revision} 版（历史版本）。勾选只改这一版；写脚本用最新版。</p>}
      {points.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-surface-subtle px-3 py-2 text-xs text-ink-secondary" aria-label="卖点汇总">
        <span><b className="font-semibold text-ink">{points.length}</b> 条卖点</span>
        <span><b className="font-semibold text-ink">{checkedCount}</b> 条勾选</span>
        {hasMaterialResult && <span><b className="font-semibold text-ink">{withFootage}</b> 条有镜头</span>}
        {hasMaterialResult && (needsFootage.length > 0
          ? <span className="text-warn"><b className="font-semibold">{needsFootage.length}</b> 条没拍到镜头（补拍参考）：{needsFootage.map(item => item.title).join('、')}</span>
          : <span className="text-ok">每条卖点都有镜头。</span>)}
        {/* 外层壳会把按钮文字颜色重置成 inherit，颜色放在里面的文字上。 */}
        <button type="button" className="ml-auto hover:underline"
          onClick={() => setExpandedPoints(allExpanded ? new Set() : new Set(points.map(point => point.id)))}>
          <span className="text-accent">{allExpanded ? '全部收起' : '全部展开'}</span>
        </button>
      </div>}
      {points.length > 0 ? <ul className="space-y-2">
        {points.map(point => {
          const footage = hasMaterialResult ? footageById.get(point.id) : undefined;
          const expanded = expandedPoints.has(point.id);
          const bodyId = `selling-point-body-${point.id}`;
          const open = openPoints.has(point.id);
          const detailsId = `selling-point-more-${point.id}`;
          return <li key={point.id} className={`rounded-lg border border-hairline px-3 py-2 ${point.checked ? 'bg-surface' : 'bg-surface-subtle'}`}>
            <div className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" aria-label={`勾选卖点 ${point.title}`} checked={point.checked}
                disabled={busy || readOnly} onChange={() => void toggleChecked(point)} />
              <div className="min-w-0 flex-1">
                <button type="button" className="flex w-full min-w-0 items-start gap-1 text-left" aria-expanded={expanded} aria-controls={bodyId}
                  onClick={() => setExpandedPoints(current => toggled(current, point.id))}>
                  <span aria-hidden className="mt-0.5 w-3 shrink-0 text-xs text-ink-secondary">{expanded ? '▾' : '▸'}</span>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={`text-sm font-medium ${point.checked ? 'text-ink' : 'text-ink-tertiary'}`}>{point.title}</span>
                    {footage && (footage.count > 0
                      ? <span className="rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-secondary">有镜头 {footage.count} 段</span>
                      : <span className="rounded-full bg-warn/10 px-2 py-0.5 text-[11px] text-warn">没拍到镜头 · 补拍参考</span>)}
                    {point.limits.length > 0 && <span className="rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-secondary">限定 {point.limits.length} 条</span>}
                    {point.riskLevel === 'high' && <span className="rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-secondary">含数字或功效说法 · 已复看证据</span>}
                  </span>
                </button>
                {expanded && <div id={bodyId} className="pl-4">
                  <p className={`mt-1.5 whitespace-pre-wrap text-sm ${point.checked ? 'text-ink' : 'text-ink-tertiary'}`}>{point.detail}</p>
                  <button type="button" className="mt-1.5 text-xs hover:underline" aria-expanded={open} aria-controls={detailsId}
                    onClick={() => setOpenPoints(current => toggled(current, point.id))}>
                    <span className="text-accent">{open ? '收起依据和限定' : '看依据和限定'}</span>
                  </button>
                  {open && <dl id={detailsId} className="mt-2 grid gap-x-3 gap-y-1.5 border-t border-hairline pt-2 text-xs sm:grid-cols-[6.5em_minmax(0,1fr)]">
                    {point.limits.length > 0 && <>
                      <dt className="text-ink-tertiary">限定</dt>
                      <dd className="min-w-0"><ul className="space-y-0.5 text-warn">
                        {point.limits.map((limit, index) => <li key={index}>{LIMIT_LABELS[limit.kind] ?? '其他'}：{limit.text}</li>)}
                      </ul></dd>
                    </>}
                    {point.factText && <>
                      <dt className="text-ink-tertiary">卖点原文</dt>
                      <dd className="min-w-0 whitespace-pre-line break-words text-ink-secondary">{point.factText}</dd>
                    </>}
                    {point.evidence && <>
                      <dt className="text-ink-tertiary">详情页原文</dt>
                      <dd className="min-w-0 break-words text-ink-secondary">{point.evidence.split(/\n+/).map(line => line.trim()).filter(Boolean).join(' / ')}</dd>
                    </>}
                    {footage && <>
                      <dt className="text-ink-tertiary">镜头例子</dt>
                      <dd className="min-w-0 text-ink-secondary">{footage.count > 0 ? <ul className="space-y-0.5">
                        {footage.examples.map(example => <li key={example.logicalCode} className="break-words" title={example.fileName}>
                          <span className="font-medium text-ink">{example.logicalCode}</span>
                          {example.description ? ` · ${example.description}` : example.group ? ` · ${example.group}` : ''}
                        </li>)}
                        {footage.count > footage.examples.length && <li className="text-ink-tertiary">另有 {footage.count - footage.examples.length} 段</li>}
                      </ul> : <span className="text-warn">还没拍到对应画面，下次可以补拍。</span>}</dd>
                    </>}
                    <dt className="text-ink-tertiary">来源</dt>
                    <dd className="flex min-w-0 flex-wrap items-center gap-2 text-ink-secondary">
                      <span>{point.pageIndexes.length ? point.pageIndexes.map(index => `第 ${index + 1} 页`).join('、') : '—'}</span>
                      {currentLibrary && <button type="button" className="btn-secondary"
                        onClick={() => setEvidencePointId(current => current === point.id ? null : point.id)}>
                        {evidencePointId === point.id ? '收起详情页依据' : '查看详情页依据'}
                      </button>}
                    </dd>
                  </dl>}
                  {open && currentLibrary && evidencePointId === point.id && <EvidenceTiles projectId={projectId} libraryId={currentLibrary.id}
                    pointId={point.id} onClose={() => setEvidencePointId(null)} />}
                </div>}
              </div>
            </div>
          </li>;
        })}
      </ul> : view?.library
        ? <p className="text-sm text-ink-secondary">这个版本没有可显示的卖点。</p>
        : <p className="text-sm text-ink-secondary">还没有卖点。导入详情页、在页面最上面选好「AI 模型」后点「提取卖点」。导入和选模型都不会调用模型。</p>}
      <p className="text-xs text-ink-tertiary">勾选保存到卖点库；写脚本时会冻结这次用的勾选。</p>
    </div>

    <div className="card space-y-3 p-4" aria-label="口播台词">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">口播台词</h2>
          <p className="mt-1 text-sm text-ink-secondary">按素材文件名里写的台词合并，点开一句看每条实际说的原声。暗示了卖点库里没有的说法，标「要你定」。</p>
        </div>
        {voiceGroups.length > 0 && <p className="text-sm text-ink-secondary">{voiceGroups.length} 句 · 原声 {comparison?.voiceLines.length ?? 0} 条
          {decideCount > 0 && <span className="text-warn"> · {decideCount} 句要你定</span>}</p>}
      </div>
      {!comparison
        ? <p className="text-sm text-ink-secondary">正在读取口播台词…</p>
        : voiceGroups.length > 0
          ? <ul className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline">
            {voiceGroups.map(group => {
              const open = openLines.has(group.line);
              return <li key={group.line} className={group.requiresDecision ? 'bg-warn/5' : 'bg-surface'}>
                <button type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left hover:bg-surface-subtle"
                  aria-expanded={open} onClick={() => setOpenLines(current => toggled(current, group.line))}>
                  <span className="flex min-w-0 items-baseline gap-1">
                    <span aria-hidden className="w-3 shrink-0 text-xs text-ink-secondary">{open ? '▾' : '▸'}</span>
                    <span className="min-w-0 break-words text-sm text-ink">{group.line}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-tertiary">原声 {group.takes.length} 条</span>
                </button>
                {group.requiresDecision && <p className="break-words px-3 pb-2 pl-7 text-xs text-warn">
                  <span className="mr-1 rounded bg-warn/10 px-1.5 py-0.5 text-[11px]">要你定</span>
                  {group.suggests.join('；')}
                </p>}
                {open && <ul className="space-y-0.5 px-3 pb-2 pl-7 text-xs text-ink-secondary">
                  {group.takes.map(take => <li key={take} className="break-words">原声：{take}</li>)}
                </ul>}
              </li>;
            })}
          </ul>
          : <p className="text-sm text-ink-secondary">素材里还没有识别到口播台词。</p>}
    </div>
  </>;
}
