'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ViralSellingPointsView, ViralSellingPointView, ViralExtractRunView } from '@/lib/live-mixcut/viral/selling-points';
import type { FormulaMaterialDetailsSaveResult } from '@/lib/live-mixcut/formula/material-details-contract';
import type { ViralComparisonsView, ViralVoiceTakeView } from '@/lib/live-mixcut/viral/comparisons';
import { estimateViralSellingPointExtraction } from '@/lib/live-mixcut/viral/extract-estimate';
import ViralVoiceLinesPanel from './ViralVoiceLinesPanel';
import DetailPageSection from './DetailPageSection';
import WriteScriptPanel, { type ScriptWriteNavigation } from './WriteScriptPanel';

type View = ViralSellingPointsView & {
  /** 「提取卖点」运行最后一步自动对照的结果说明。 */
  comparison?: { state: string; message: string } | null;
};
type ComparisonView = ViralComparisonsView & { state?: string };

const LIMIT_LABELS: Record<string, string> = {
  footnote: '脚注', model: '适用款式', spec: '适用规格', source: '数据来源', other: '其他',
};
const PHASE_LABELS: Record<ViralExtractRunView['phase'], string> = {
  '': '正在准备提取', tiling: '正在切分详情页', extract: '正在读取详情页', dedupe: '正在合并重复卖点',
  verify: '正在核验证据', organize: '正在整理卖点', save: '正在保存卖点库', done: '卖点已保存',
};

function ExtractionProgress({ run }: { run: ViralExtractRunView }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(run.startedAt)) / 1000));
  const { pages, tiles, verification, organization, reusedPages, reusedBatches } = run.progress;
  const stages = [
    { name: '读取详情页', count: tiles, unit: '片', active: ['tiling', 'extract', 'dedupe'].includes(run.phase) },
    { name: '证据核验', count: verification, unit: '条', active: run.phase === 'verify' },
    { name: '整理卖点', count: organization, unit: '组', active: run.phase === 'organize' },
  ];
  return <div role="group" aria-label="卖点提取进度" className="space-y-3">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-secondary tabular-nums">
      <span className="text-sm font-medium text-ink">{PHASE_LABELS[run.phase]}</span>
      <span>已用 {Math.floor(seconds / 60)} 分 {seconds % 60} 秒</span>
      <span>模型调用 {run.callCount} 次</span>
      {Boolean(organization?.retries) && <span>整理重试 {organization?.retries} 次</span>}
    </div>
    <div className="grid grid-cols-3 gap-3">
      {stages.map(({ name, count, unit, active }) => {
        const label = count?.total ? `${count.completed}/${count.total} ${unit}`
          : count && unit === '条' ? '无需核验' : active ? '处理中' : '待处理';
        const fraction = count?.total ? Math.min(1, count.completed / count.total) : count ? 1 : 0;
        return <div key={name} className="min-w-0">
          <div className="mb-1.5 flex flex-wrap justify-between gap-x-1 text-xs tabular-nums">
            <span className={active ? 'font-medium text-accent' : 'text-ink-secondary'}>{name}</span>
            <span className="text-ink-secondary">{label}</span>
          </div>
          <div role="progressbar" aria-label={name} aria-valuetext={label} aria-valuemin={0}
            aria-valuemax={count?.total || 1} aria-valuenow={count?.total ? count.completed : fraction}
            className="h-1.5 overflow-hidden rounded bg-surface-subtle">
            <span className="block h-full rounded bg-accent transition-[width]" style={{ width: `${fraction * 100}%` }} />
          </div>
        </div>;
      })}
    </div>
    <p className="text-xs text-ink-secondary">
      已读取 {pages.completed}/{pages.total} 页
      {reusedPages ? ` · 复用已完成的 ${reusedPages} 页` : ''}
      {reusedBatches ? ` · 复用已完成 ${reusedBatches} 个切片批次` : ''}
      {run.counts.usablePoints ? ` · 共 ${run.counts.usablePoints} 条候选事实` : ''}
      {run.phase === 'organize' && ' · 全部组通过校验后保存卖点'}
    </p>
  </div>;
}

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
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
 * 口播台词按计划台词合并，原片和人工镜头类型可直接在这里核对。
 * 卖点库属于任务，换批次看到同一份；写脚本时冻结勾选由 07 做。
 */
export default function SellingPointPanel({ projectId, batchId, materialRevision, readOnly, aiModelId, onModelLock, onMaterialChanged, onOpenMaterials, navigation, variant = 'scripts', preparationTop, active = true }: {
  /** scripts：第二步写稿（不含详情页管理/提取控制）；preparation：第一步准备素材里的卖点库与详情页单独提取。 */
  variant?: 'scripts' | 'preparation';
  /** 当前页签是否处于激活状态；停用时保留已加载状态但不输出 DOM，避免隐藏页重复可访问内容。 */
  active?: boolean;
  /** 第一步：由「准备素材」传入的统一开始/进度区，渲染在详情页卡片之前。 */
  preparationTop?: ReactNode;
  navigation?: ScriptWriteNavigation;
  projectId: string; batchId: string; materialRevision: number; readOnly: boolean;
  /** 页面最上面选的「AI 模型」；空字符串表示还没选。 */
  aiModelId: string;
  /** 提取或对照进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
  onMaterialChanged?: () => void | Promise<void>;
  onOpenMaterials: () => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [sourceFingerprint, setSourceFingerprint] = useState('');
  const resultSection = useRef<HTMLDivElement>(null);
  const revealResult = useRef(false);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  // 提取请求还没返回时也要轮询运行记录，停止按钮才能在运行中出现。
  const [extracting, setExtracting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [extractionError, setExtractionError] = useState('');
  const [error, setError] = useState('');
  const [evidencePointId, setEvidencePointId] = useState<string | null>(null);
  // 卖点默认收起成一行（勾选框、标题、标签）；点标题展开详解。展开后「看依据和限定」再收一层。
  const [expandedPoints, setExpandedPoints] = useState<Set<string>>(() => new Set());
  const [openPoints, setOpenPoints] = useState<Set<string>>(() => new Set());
  const [showNotes, setShowNotes] = useState(false);
  // 卖点对照素材和口播台词对照：结果按内容缓存，界面只读；「重新对照」才调用模型。
  const [comparison, setComparison] = useState<ComparisonView | null>(null);
  const [comparisonReload, setComparisonReload] = useState(0);
  const [comparisonLoadError, setComparisonLoadError] = useState('');
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState('');
  const [comparisonMessage, setComparisonMessage] = useState('');
  const [correctedAtRevision, setCorrectedAtRevision] = useState<Record<string, number>>({});
  const comparisonMaterialRevision = Math.max(materialRevision, ...Object.values(correctedAtRevision));
  const url = `/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(projectId)}`;
  const viewUrl = aiModelId ? `${url}&providerId=${encodeURIComponent(aiModelId)}` : url;

  const selectedLibraryRef = useRef('');
  const loadSeq = useRef(0);
  const load = useCallback(async (libraryId?: string, signal?: AbortSignal) => {
    // 未显式指定版本时沿用当前查看的版本；避免换页/外部刷新把历史版本跳回最新版。
    const effectiveLibraryId = libraryId ?? selectedLibraryRef.current;
    const seq = ++loadSeq.current;
    const query = effectiveLibraryId ? `${viewUrl}&libraryId=${encodeURIComponent(effectiveLibraryId)}` : viewUrl;
    const next = await read<View>(await fetch(query, { cache: 'no-store', signal }));
    // 只接受最新一次读取：防止较早发出的刷新回包覆盖刚切换的版本。
    if (!signal?.aborted && seq === loadSeq.current) setView(next);
    return next;
  }, [viewUrl]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(viewUrl, { cache: 'no-store', signal: controller.signal }).then(read<View>).then(next => {
      if (!controller.signal.aborted) {
        setSelectedLibraryId('');
        setExtractionError('');
        setView(next);
      }
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取卖点库失败'); });
    return () => controller.abort();
  }, [viewUrl, sourceFingerprint]);

  const comparisonLibraryId = view?.library?.id ?? '';
  const preparationMode = variant === 'preparation';

  // 同任务的另一个卖点库实例（第一步与第二步）或 05 准备进度改变了版本/勾选后，重新读取当前版本。
  useEffect(() => {
    const onExternalChange = () => { void load().catch(() => {}); };
    window.addEventListener('live-mixcut:selling-points-changed', onExternalChange);
    return () => window.removeEventListener('live-mixcut:selling-points-changed', onExternalChange);
  }, [load]);

  // 重新进入该页签/步骤时补读一次当前卖点库：另一页签刚提取、勾选或切换版本后这里不能沿用旧视图。
  const wasActive = useRef(active);
  useEffect(() => {
    const previous = wasActive.current;
    wasActive.current = active;
    if (!active || previous) return;
    const timer = window.setTimeout(() => { void load().catch(() => {}); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, load]);

  // 卖点库或素材资料变化时重新读取当前对照状态。
  useEffect(() => {
    if (!batchId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, batchId });
    if (comparisonLibraryId) params.set('libraryId', comparisonLibraryId);
    void fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, { cache: 'no-store', signal: controller.signal })
      .then(read<ComparisonView>)
      .then(next => {
        if (controller.signal.aborted) return;
        setComparison(next);
        setComparisonLoadError('');
      })
      .catch(err => { if (!controller.signal.aborted) setComparisonLoadError(err instanceof Error ? err.message : '读取对照结果失败'); });
    return () => controller.abort();
  }, [projectId, batchId, comparisonLibraryId, comparisonMaterialRevision, comparisonReload]);

  async function correctVoiceTake(take: ViralVoiceTakeView) {
    const query = new URLSearchParams({ projectId });
    const response = await fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-details?${query}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: take.assetId, voiceOver: { value: false, expectedRevision: take.detailsRevision } }),
    });
    if (response.status === 409) setComparisonReload(value => value + 1);
    const { revision } = await read<FormulaMaterialDetailsSaveResult>(response);
    setCorrectedAtRevision(current => ({ ...current, [take.assetId]: revision }));
    try {
      await onMaterialChanged?.();
    } catch {
      setComparisonError('镜头类型已保存。写脚本资料刷新失败，请刷新页面。');
    }
  }

  async function runComparison() {
    if (!view?.library || !aiModelId || comparing || readOnly) return;
    setComparing(true); setComparisonError(''); setComparisonMessage('');
    try {
      const params = new URLSearchParams({ projectId });
      const next = await read<ComparisonView>(await fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, libraryId: view.library.id, providerId: aiModelId }),
      }));
      setComparison(current => current && (current.libraryId !== next.libraryId || current.materialRevision > next.materialRevision)
        ? current : next);
      if (next.state === 'failed') setComparisonError(next.message || '对照失败，请重试');
      else setComparisonMessage(next.message || '');
    } catch (err) { setComparisonError(err instanceof Error ? err.message : '对照失败，请重试'); }
    finally { setComparing(false); }
  }

  const running = view?.run?.state === 'running';
  useEffect(() => {
    if (!running && !extracting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const progress = await read<{ revision: number; run: ViralExtractRunView | null }>(
          await fetch(`${url}&progress=1`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (progress.run?.state === 'running') {
          setView(current => current ? { ...current, run: progress.run } : current);
        } else if (extracting && progress.run?.state === 'completed') {
          // 卖点已发布时 POST 可能还在等自动对照。忽略点击后首次轮询读到的旧版本。
          setView(current => current && progress.revision > current.revision ? { ...current, run: progress.run } : current);
        } else if (running && !extracting && progress.run) {
          await load(undefined, controller.signal);
          return;
        }
      } catch { /* 下一拍再试 */ }
      if (!controller.signal.aborted) timer = setTimeout(tick, 1200);
    };
    timer = setTimeout(tick, 1200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [running, extracting, url, load]);

  useEffect(() => {
    if (running || extracting) {
      revealResult.current = true;
    } else if (revealResult.current) {
      revealResult.current = false;
      const section = resultSection.current;
      if (section?.getClientRects().length) {
        section.focus({ preventScroll: true });
        const scrollOptions = { block: 'start', container: 'nearest' } as const;
        section.scrollIntoView(scrollOptions);
      }
    }
  }, [running, extracting]);

  // 提取或对照进行中时锁住「AI 模型」；卸载时放开。
  const modelLocked = running || extracting || comparing;
  useEffect(() => {
    onModelLock?.('selling-points', modelLocked);
  }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('selling-points', false), [onModelLock]);

  async function startExtraction(mode: 'fresh' | 'resume') {
    if (!view || busy || readOnly || running || !aiModelId) return;
    if (mode === 'resume' && (!view.resume.available || !view.resume.runId)) return;
    setBusy(true); setExtracting(true); setExtractionError(''); setShowNotes(false);
    setComparisonError(''); setComparisonMessage('');
    try {
      const next = await read<View>(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: view.revision, providerId: aiModelId, batchId,
          intent: mode === 'resume' ? { mode: 'resume', runId: view.resume.runId } : { mode: 'fresh' } }) }));
      setView(next);
      selectedLibraryRef.current = '';
      window.dispatchEvent(new CustomEvent('live-mixcut:selling-points-changed'));
      setSelectedLibraryId('');
      setComparisonMessage(next.comparison?.state === 'completed' ? next.comparison.message : '');
    } catch (err) { setExtractionError(err instanceof Error ? err.message : '提取失败'); await load().catch(() => {}); }
    finally { setBusy(false); setExtracting(false); }
  }

  async function stopExtraction() {
    if (!view?.run || stopping) return;
    setStopping(true); setExtractionError('');
    try {
      const next = await read<View>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', runId: view.run.id, expectedRevision: view.revision, providerId: aiModelId }) }));
      setView(next);
      window.dispatchEvent(new CustomEvent('live-mixcut:selling-points-changed'));
      await load().catch(() => {});
    } catch (err) { setError(err instanceof Error ? err.message : '停止失败，请重试'); }
    finally { setStopping(false); }
  }

  async function toggleChecked(point: ViralSellingPointView) {
    if (!view?.library || busy || readOnly) return;
    setBusy(true); setError('');
    try {
      const next = await read<View>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checks', libraryId: view.library.id, expectedRevision: view.revision,
          checks: [{ pointId: point.id, checked: !point.checked }], providerId: aiModelId }) }));
      setView(next);
      window.dispatchEvent(new CustomEvent('live-mixcut:selling-points-changed'));
    } catch (err) { setError(err instanceof Error ? err.message : '勾选保存失败'); }
    finally { setBusy(false); }
  }

  async function switchVersion(libraryId: string) {
    const previous = selectedLibraryRef.current;
    selectedLibraryRef.current = libraryId;
    setBusy(true); setError('');
    try {
      await load(libraryId || undefined);
      setSelectedLibraryId(libraryId);
      window.dispatchEvent(new CustomEvent('live-mixcut:selling-points-changed'));
    }
    catch (err) { selectedLibraryRef.current = previous; setError(err instanceof Error ? err.message : '读取版本失败'); }
    finally { setBusy(false); }
  }

  const latestRevision = view?.revision ?? 0;
  const viewingLatest = !view?.library || view.library.revision === latestRevision;
  const points = view?.points ?? [];
  const notes = view?.run?.errors ?? [];
  const comparingAfterExtraction = extracting && view?.run?.state === 'completed' && view.run.libraryId !== view.library?.id;
  const extractionStatus = comparingAfterExtraction ? '卖点已保存，正在对照素材和口播…'
    : running && view?.run ? PHASE_LABELS[view.run.phase] : '正在准备提取…';
  const currentLibrary = view?.library ?? null;
  const extractedSource = currentLibrary?.report?.sourceFingerprint;
  const pagesChanged = Boolean(sourceFingerprint && extractedSource && extractedSource !== sourceFingerprint);
  const hasMaterialResult = Boolean(comparison?.sellingPointMaterials.result);
  const comparisonStale = Boolean(comparison && (comparison.sellingPointMaterials.stale || comparison.voiceLineReview.stale));
  const comparisonHasResult = Boolean(comparison && (comparison.sellingPointMaterials.result || comparison.voiceLineReview.result));
  const showRecompare = Boolean(comparison?.ready && (!comparisonHasResult || comparisonStale));
  const footageById = new Map((comparison?.points ?? []).map(item => [item.pointId, item]));
  const missingReasons = comparison?.materials.reasons ?? [];
  const checkedIds = points.filter(point => point.checked).map(point => point.id);
  const checkedCount = checkedIds.length;
  const writeSelection = currentLibrary && viewingLatest ? [currentLibrary.id, ...checkedIds].join('|') : '';
  const failure = extractionError || (view?.run?.state === 'failed' ? view.run.message || '未能提取卖点，请重试。' : '');
  const withFootage = (comparison?.points ?? []).filter(item => item.count > 0).length;
  const needsFootage = comparison?.needsFootage ?? [];
  const allExpanded = points.length > 0 && points.every(point => expandedPoints.has(point.id));
  const resumeAvailable = Boolean(view?.resume.available && view.resume.runId);
  const extractionDisabled = busy || extracting || readOnly || !aiModelId || !view?.images.length
    || !viewingLatest || view.sourceFingerprint !== sourceFingerprint;
  // 保留已保存的修正在当前画面，直到读到包含该修正的资料版本。
  const voiceGroups = comparison?.voiceLineGroups.flatMap(group => {
    const takes = group.takes.filter(take => (correctedAtRevision[take.assetId] ?? 0) <= comparison.materialRevision);
    return takes.length ? [{ ...group, takes }] : [];
  });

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

  const sellingPointList = <section className="card min-w-0 space-y-4 p-4 sm:p-5" aria-label="卖点库">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-base font-semibold text-ink">卖点清单</h2>
        {currentLibrary && <p className="mt-1 text-sm text-ink-secondary">勾选要写入脚本的卖点。</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {view?.libraries?.length ? <label className="text-sm text-ink">版本
          <select aria-label="卖点库版本" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={selectedLibraryId || (view.library?.id ?? '')} disabled={busy || running}
            onChange={event => void switchVersion(event.target.value)}>
            {view.libraries.map(library => <option key={library.id} value={library.id}>第 {library.revision} 版 · {library.pointCount} 条{library.revision === latestRevision ? '（当前）' : ''}</option>)}
          </select>
        </label> : null}
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {failure && !extracting && !running && <div role="alert" className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm text-ink">
      <p className="font-semibold">卖点提取未完成{currentLibrary && viewingLatest ? `，仍可使用第 ${currentLibrary.revision} 版的 ${points.length} 条卖点` : ''}</p>
      <p className="mt-1 break-words">{failure}</p>
    </div>}
    {view?.run?.state === 'cancelled' && !extracting && <p role="status" className="text-sm text-warn">已停止提取，已完成的切片批次保留。</p>}
    {view?.run && running && <ExtractionProgress key={view.run.id} run={view.run} />}
    {extracting && !running && <p className="text-sm text-ink-secondary">{extractionStatus}</p>}
    {view?.library && !viewingLatest && <p className="text-xs text-warn">正在查看第 {view.library.revision} 版（历史版本）。勾选只改这一版；写脚本用最新版。</p>}
    {preparationMode && view?.summary && <div aria-label="产品概括与核心卖点" data-testid="selling-point-summary"
      className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <p className="text-sm font-medium leading-6 text-ink" data-testid="selling-point-product-summary">{view.summary.productSummary}</p>
      <ul aria-label="核心卖点主题" className="space-y-2">
        {view.summary.themes.map(theme => <li key={theme.id} className="rounded-md border border-hairline bg-surface p-2">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-ink">{theme.title}</span>
            <span className="rounded-full border border-hairline px-2 py-0.5 text-[11px] text-ink-secondary">{theme.kind === 'core' ? '核心卖点' : '仅资料'}</span>
            {theme.kind === 'core' && theme.visibleRequirements.length > 0
              && <span className="text-[11px] text-ink-secondary">画面要求 {theme.visibleRequirements.length} 项</span>}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-xs text-ink-secondary">{theme.detail}</p>
          {theme.kind === 'core' && theme.visibleRequirements.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-ink-secondary">
            {theme.visibleRequirements.map(requirement => <li key={requirement.id}>{requirement.text}</li>)}
          </ul>}
        </li>)}
      </ul>
      <p className="text-xs text-ink-tertiary">第 {view.library?.revision ?? '—'} 版摘要 · {view.summary.themes.length} 个核心卖点 · 勾选只决定写稿依据；展开下方卖点可看事实与详情页原文。</p>
    </div>}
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
    {points.length > 0 ? <ul aria-label="可选卖点" className="max-h-[38vh] divide-y divide-hairline overflow-y-auto">
      {points.map(point => {
        const footage = hasMaterialResult ? footageById.get(point.id) : undefined;
        const expanded = expandedPoints.has(point.id);
        const bodyId = `selling-point-body-${point.id}`;
        const open = openPoints.has(point.id);
        const detailsId = `selling-point-more-${point.id}`;
        return <li key={point.id} className={`rounded-md px-2 py-2.5 ${point.checked ? 'bg-surface' : 'bg-surface-subtle'}`}>
          <div className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" aria-label={`勾选卖点 ${point.title}`} checked={point.checked}
              disabled={busy || readOnly || running} onChange={() => void toggleChecked(point)} />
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
      : !running && !extracting && <p className="text-sm text-ink-secondary">导入详情页并提取后，卖点会显示在这里。</p>}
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
      {(comparisonError || comparisonLoadError) && <span role="alert" className="text-fail">{comparisonError || comparisonLoadError}</span>}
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
  </section>;

  // 隐藏步骤/页签不输出 DOM（组件仍挂载并保留状态）；避免同一任务两个卖点库视图的可访问内容重复。
  if (!active) return null;

  // 第一步「准备素材」：详情页管理（含单独提取/停止/继续，沿用原接口语义）＋卖点库摘要/勾选/版本；
  // 第二步「准备脚本」：只保留共享卖点清单和写稿入口，不再挂载详情页／提取控制器（工单 06）。
  const detailController = preparationMode ? <DetailPageSection projectId={projectId} readOnly={readOnly || extracting || running}
    onChanged={setSourceFingerprint} resultVersion={view?.revision}
    action={running
        ? <button type="button" className="btn-secondary" disabled={stopping} onClick={() => void stopExtraction()}>{stopping ? '正在停止…' : '停止提取'}</button>
        : <>
          {resumeAvailable && <button type="button" className="btn-primary" disabled={extractionDisabled}
            onClick={() => void startExtraction('resume')}>{extracting ? '提取中…' : '继续提取'}</button>}
          <button type="button" className={resumeAvailable || currentLibrary ? 'btn-secondary' : 'btn-primary'}
            disabled={extractionDisabled}
            onClick={() => void startExtraction('fresh')}>
            {extracting ? '提取中…' : currentLibrary || resumeAvailable ? '重新提取卖点' : '提取卖点'}
          </button>
        </>}>
      {view?.images.length ? <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
        <span>{view.images.length} 张详情页</span>
        {running || extracting
          ? <span role="status">{extractionStatus}</span>
          : <span data-testid="viral-extract-estimate">{estimateViralSellingPointExtraction(view.images).text}</span>}
        {!aiModelId && <span className="text-warn">先在页面最上面选「AI 模型」。</span>}
        {!viewingLatest && <span>请先在卖点清单切回当前版本，再重新提取。</span>}
        {viewingLatest && pagesChanged && !extracting && !running && <span className="text-warn">详情页已更新，点「重新提取卖点」可用当前图片生成新版卖点。</span>}
        {view?.resume.reason && (view.run?.state === 'failed' || view.run?.state === 'cancelled')
          && !running && !extracting && !resumeAvailable && <span>{view.resume.reason}</span>}
      </div> : null}
    </DetailPageSection> : null;
  const writingPanel = !preparationMode && navigation ? <WriteScriptPanel {...navigation} projectId={projectId} batchId={batchId} readOnly={readOnly} sellingPointSelection={writeSelection}
    selectionReady={Boolean(currentLibrary && viewingLatest && checkedCount && !busy && !running && !extracting)}
    materialRevision={materialRevision} aiModelId={aiModelId} onModelLock={onModelLock}
    onOpenMaterials={onOpenMaterials} onMaterialUsageChanged={onMaterialChanged} /> : null;
  return <>
    {preparationMode && preparationTop}
    {detailController}
    <div ref={resultSection} tabIndex={-1} role="region" aria-label="卖点与脚本" className="scroll-mt-3 space-y-2 focus:outline-none">
      {preparationMode
        ? (view?.library || points.length > 0 || view?.summary || view?.run ? sellingPointList : null)
        : <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)]">
          {sellingPointList}
          {writingPanel}
        </div>}
    </div>

    {!preparationMode && <ViralVoiceLinesPanel projectId={projectId} groups={voiceGroups} readOnly={readOnly}
      loadError={comparisonLoadError} onCorrect={correctVoiceTake} />}
  </>;
}
