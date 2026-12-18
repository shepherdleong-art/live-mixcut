'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FormulaPreparationRecoveryAction, FormulaPreparationViewModel } from '@/lib/live-mixcut/formula/preparation-run';
import type { LinkedImportProgress } from '@/desktop/bridge-types';

type RunView = NonNullable<FormulaPreparationViewModel['run']>;
type Counts = RunView['counts'];

const PHASE_LABELS: Record<string, string> = {
  '': '准备提取', tiling: '切片', extract: '提取详情页', dedupe: '合并重复卖点',
  verify: '核验证据', organize: '归纳卖点', save: '保存卖点库', done: '提取结束',
};
const STAGE_LABELS: Record<string, string> = {
  proxies: '预览代理', extraction: '卖点提取', analysis: '素材分析', comparison: '卖点对照',
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body as T;
}

function countsText(counts: Counts): string {
  return `共 ${counts.total} · 完成 ${counts.done} · 失败 ${counts.failed} · 复用 ${counts.reused} · 待处理 ${counts.pending}`;
}

function phaseText(phase: string | null | undefined): string {
  if (phase === null || phase === undefined) return '等待';
  return PHASE_LABELS[phase] ?? phase;
}

function stageLabel(key: string): string {
  return STAGE_LABELS[key] ?? key;
}

function truncate(text: string, max = 120): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 工单 06：第一步「准备素材」的统一开始、就绪信息和 05 进度视图。只调用 05 的准备 API。 */
export default function FormulaPreparationControl({
  projectId, batchId, providerId, readOnly, materialCount, detailImageCount, aiControls,
  desktopBridge, linkedBusy, linkedProgress, linkedResult, linkedRequestId, linkError,
  onImportLinked, onCancelImport, onChanged, onEnterScripts, onOpenPreviewProxies,
  dynamicGrid, actionEvidence, refreshKey,
}: {
  projectId: string; batchId: string;
  /** 页面顶部统一的 AI 模型选择结果；空字符串表示还没选。 */
  providerId: string;
  readOnly: boolean;
  /** 素材清单数量；准备视图加载前先用它显示。 */
  materialCount: number;
  /** 当前任务详情页数量；准备视图加载前先用它显示。 */
  detailImageCount: number;
  aiControls: ReactNode;
  desktopBridge: boolean;
  linkedBusy: boolean;
  linkedProgress: LinkedImportProgress | null;
  linkedResult: { imported: number; skipped: number; failed: Array<{ name: string; message: string }> } | null;
  linkedRequestId: string | null;
  linkError: string;
  onImportLinked: (kind: 'files' | 'folder') => void | Promise<void>;
  onCancelImport?: (requestId: string) => void;
  onChanged?: () => void | Promise<void>;
  onEnterScripts?: () => void;
  onOpenPreviewProxies?: () => void;
  dynamicGrid?: boolean;
  actionEvidence?: boolean;
  refreshKey?: string | number;
}) {
  const [view, setView] = useState<FormulaPreparationViewModel | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const inFlight = useRef(false);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preparation?projectId=${encodeURIComponent(projectId)}`;

  const load = useCallback(async (signal?: AbortSignal): Promise<FormulaPreparationViewModel | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    try {
      const next = await readJson<FormulaPreparationViewModel>(await fetch(url, { cache: 'no-store', signal }));
      if (!signal?.aborted) { setView(next); setLoadError(''); }
      return next;
    } catch (err) {
      if (!signal?.aborted) setLoadError(err instanceof Error ? err.message : '无法读取准备进度');
      return null;
    } finally {
      inFlight.current = false;
    }
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    // 异步读视图：延后一拍发起，避免在 effect 体内同步写状态造成级联渲染。
    const timer = window.setTimeout(() => { void load(controller.signal); }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  // 首次挂载之后，素材或详情页输入变化时重新只读读取就绪状态（不触发任何模型）。
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) { firstRefresh.current = false; return; }
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshKey, load]);

  useEffect(() => {
    const onInputsChanged = () => { void load(); };
    window.addEventListener('live-mixcut:detail-pages-changed', onInputsChanged);
    window.addEventListener('live-mixcut:selling-points-changed', onInputsChanged);
    return () => {
      window.removeEventListener('live-mixcut:detail-pages-changed', onInputsChanged);
      window.removeEventListener('live-mixcut:selling-points-changed', onInputsChanged);
    };
  }, [load]);

  // 只读轮询：运行中由服务端推进，这里只读数；不启动、不推进阶段。
  const polling = view?.run?.state === 'preparing';
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const timer = setInterval(() => { if (!cancelled) void load(); }, 1300);
    return () => { cancelled = true; clearInterval(timer); };
  }, [polling, load]);

  const run = view?.run ?? null;

  const signature = useMemo(() => {
    const readiness = view?.readiness;
    if (!view) return '';
    const stageSig = run ? JSON.stringify([
      run.runId, run.state, run.inputChanged, run.workerActive,
      run.stages.proxies.state, run.stages.proxies.counts.done, run.stages.proxies.counts.failed,
      run.stages.proxies.current?.assetId ?? null, run.stages.proxies.next?.assetId ?? null,
      run.stages.extraction.state, run.stages.extraction.counts.done, run.stages.extraction.counts.failed,
      run.stages.extraction.libraryRevision, run.stages.extraction.phase,
      run.stages.analysis.state, run.stages.analysis.items.map(item => item.state).join(','),
      run.stages.comparison.state, run.stages.comparison.comparisonFingerprint,
      run.stages.comparison.counts.done, run.stages.comparison.counts.failed,
    ]) : '';
    return `${stageSig}|${JSON.stringify([readiness?.materialCount, readiness?.detailImageCount, readiness?.libraryRevision,
      readiness?.hasLibrarySummary, readiness?.libraryId])}`;
  }, [view, run]);
  const lastSignature = useRef('');
  useEffect(() => {
    if (!signature) return;
    if (lastSignature.current === signature) return;
    const first = lastSignature.current === '';
    lastSignature.current = signature;
    if (first) return;
    // 让素材库/卖点库两个实例刷新只读视图；不会自动开始任何模型调用。
    window.dispatchEvent(new CustomEvent('live-mixcut:selling-points-changed'));
    void Promise.resolve(onChanged?.()).catch(() => {});
  }, [signature, onChanged]);

  const editable = Boolean(view?.editable) && !readOnly;
  const rvMaterial = view?.readiness.materialCount ?? materialCount;
  const rvDetail = view?.readiness.detailImageCount ?? detailImageCount;
  const hasInputs = rvMaterial + rvDetail > 0;
  const hasDetailPages = view?.readiness.hasDetailPages ?? rvDetail > 0;
  const libraryRevision = view?.readiness.libraryRevision ?? 0;
  const hasLibrarySummary = view?.readiness.hasLibrarySummary ?? false;
  const runActive = Boolean(run && (run.state === 'preparing' || run.state === 'needs_action'));
  const startLabel = !hasDetailPages && rvMaterial > 0 ? '仅分析素材' : '开始准备';
  const startDisabledReason = !editable ? (readOnly ? '批次只读或输入已锁定，不能开始准备' : '当前批次不可编辑')
    : !providerId ? '先在页面最上面选「AI 模型」'
      : !hasInputs ? '请先选择实拍素材或详情页图片'
        : runActive && run ? '准备正在进行，等待完成或先停止'
          : '';
  const startDisabled = Boolean(startDisabledReason) || busy !== null;

  const scopeParts: string[] = [];
  if (rvDetail > 0) {
    const reuse = libraryRevision > 0 && view?.readiness.hasLibrarySummary;
    scopeParts.push(reuse ? `复用卖点库第 ${libraryRevision} 版`
      : libraryRevision > 0 ? `卖点库第 ${libraryRevision} 版缺少摘要，将补归纳` : '提取卖点');
  } else scopeParts.push('跳过卖点提取，按通用分析');
  const proxyMode = run?.stages.proxies.mode ?? null;
  if (proxyMode === 'skipped') scopeParts.push('批量代理已跳过（不擅自开启）');
  else if (proxyMode === 'enabled') scopeParts.push(`预览代理 ${rvMaterial} 条逐条生成`);
  else scopeParts.push('已开启的预览代理随准备启动（未开启不自动开启）');
  scopeParts.push(rvDetail > 0 ? `${rvMaterial} 条素材分析后自动对照卖点` : `${rvMaterial} 条素材通用分析`);
  const scopeText = scopeParts.join(' · ');

  const patch = useCallback(async (body: Record<string, unknown>): Promise<FormulaPreparationViewModel> => readJson<FormulaPreparationViewModel>(
    await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  ), [url]);

  async function start() {
    if (startDisabled || busy) return;
    setBusy('start'); setActionError(''); setNotice('');
    try {
      const next = await readJson<FormulaPreparationViewModel>(await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId, dynamicGrid: Boolean(dynamicGrid), actionEvidence: Boolean(actionEvidence) }),
      }));
      setView(next);
      setNotice('已开始准备：服务端同一次启动卖点提取与已开启的预览代理，素材按条接续分析。');
      await Promise.resolve(onChanged?.()).catch(() => {});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '开始准备失败，请重试');
      await load().catch(() => {});
    } finally { setBusy(null); }
  }

  async function stop() {
    if (!run || busy || !editable) return;
    setBusy('stop'); setActionError(''); setNotice('');
    try {
      const next = await patch({ action: 'stop', runId: run.runId });
      setView(next);
      setNotice('已停止准备；已完成的结果保留，可稍后继续。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '停止准备失败，请重试');
      await load().catch(() => {});
    } finally { setBusy(null); }
  }

  async function prioritizeProxy(assetId: string) {
    if (!run || busy || !editable) return;
    setBusy(`prioritize:${assetId}`); setActionError(''); setNotice('');
    try {
      setView(await patch({ action: 'prioritizeProxy', runId: run.runId, assetId }));
      setNotice('已把该素材排到下一条代理；当前在飞代理不会被打断。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '调整代理顺序失败');
      await load().catch(() => {});
    } finally { setBusy(null); }
  }

  async function executeRecovery(action: FormulaPreparationRecoveryAction, key: string) {
    if (busy || !editable) return;
    setBusy(key); setActionError(''); setNotice('');
    try {
      if (action.api === 'preview-proxies') {
        const proxyUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`;
        await readJson<unknown>(await fetch(proxyUrl, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action.body),
        }));
        const waitingAssetIds = [...new Set((run?.stages.analysis.items ?? [])
          .filter(item => item.state === 'waiting_proxy').map(item => item.assetId))];
        let next: FormulaPreparationViewModel | null = null;
        if (run) {
          next = await patch({ action: 'resume', runId: run.runId });
          // 若原 worker 仍活着（resume 返回同一 preparing），显式把缺失代理逐条排入队列，唤醒/接续。
          if (next.run?.state === 'preparing' && waitingAssetIds.length > 0) {
            for (const assetId of waitingAssetIds) {
              try { next = await patch({ action: 'retry', runId: run.runId, stage: 'proxy', assetId }); }
              catch { /* 该条可能已被别的窗口排入；继续处理其余 */ }
            }
          }
        } else {
          next = await load();
        }
        if (next) setView(next);
        setNotice('已开启批量代理并排入缺失的预览代理；不改变当前在飞代理。');
      } else {
        const next = await patch(action.body);
        setView(next);
        if (action.kind === 'resume') setNotice('已继续准备：只补未完成的阶段和条目。');
        else if (action.kind === 'retry_comparison') setNotice('已重试卖点对照；复用已有卖点库与素材分析。');
        else if (action.kind === 'retry_analysis') setNotice('已重试素材分析。');
        else if (action.kind === 'retry_proxy' || action.kind === 'generate_proxy') setNotice('已提交预览代理生成；就绪后按条接续分析。');
        else if (action.kind === 'retry') setNotice('已重试未完成的阶段。');
      }
      await Promise.resolve(onChanged?.()).catch(() => {});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '操作失败，请重试');
      await load().catch(() => {});
    } finally { setBusy(null); }
  }

  const assetName = (assetId?: string | null) => {
    if (!assetId) return '';
    const proxy = run?.stages.proxies.items.find(item => item.assetId === assetId);
    const analysis = run?.stages.analysis.items.find(item => item.assetId === assetId);
    return proxy?.assetName || analysis?.sourceName || assetId;
  };
  const bindingName = (bindingId?: string) => {
    if (!bindingId) return '';
    const item = run?.stages.analysis.items.find(entry => entry.bindingId === bindingId);
    return item?.sourceName ?? bindingId;
  };
  const actionSuffix = (action: FormulaPreparationRecoveryAction): string => action.assetId
    ? assetName(action.assetId) : action.bindingId ? bindingName(action.bindingId) : action.stage ? stageLabel(action.stage) : '';
  const actionLabel = (action: FormulaPreparationRecoveryAction): string => {
    const suffix = actionSuffix(action);
    return suffix ? `${action.label}（${suffix}）` : action.label;
  };

  const recoveryButton = (action: FormulaPreparationRecoveryAction, key: string) => <button key={key} type="button"
    className="btn-secondary text-xs" disabled={!editable || busy !== null}
    aria-label={actionLabel(action)} title={actionLabel(action)}
    onClick={() => void executeRecovery(action, key)}>
    {busy === key ? '处理中…' : action.label}
  </button>;

  const allRecovery = useMemo(() => {
    if (!run) return [] as Array<{ action: FormulaPreparationRecoveryAction; key: string }>;
    const seen = new Set<string>();
    const list: Array<{ action: FormulaPreparationRecoveryAction; key: string }> = [];
    const push = (action: FormulaPreparationRecoveryAction, where: string) => {
      const id = JSON.stringify([action.kind, action.api, action.body]);
      if (seen.has(id)) return;
      seen.add(id);
      list.push({ action, key: `${where}:${id}` });
    };
    run.recovery.forEach(action => push(action, 'run'));
    (['proxies', 'extraction', 'analysis', 'comparison'] as const).forEach(stage => {
      run.stages[stage].recovery.forEach(action => push(action, stage));
    });
    return list;
  }, [run]);

  const runErrors = useMemo(() => {
    if (!run) return [] as Array<{ stage: string; message: string; who?: string | null }>;
    const out: Array<{ stage: string; message: string; who?: string | null }> = [];
    const seen = new Set<string>();
    (['proxies', 'extraction', 'analysis', 'comparison'] as const).forEach(stage => {
      run.stages[stage].errors.forEach(error => {
        const key = `${stage}:${error.message}:${error.assetId ?? ''}:${error.bindingId ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ stage, message: error.message,
          who: error.sourceName ?? error.logicalCode ?? (error.assetId ? assetName(error.assetId) : null) });
      });
    });
    return out;
  }, [run]); // eslint-disable-line react-hooks/exhaustive-deps

  const ended = Boolean(run && (run.state === 'completed' || run.state === 'stopped' || run.state === 'interrupted'
    || run.state === 'failed' || (run.state === 'needs_action' && !run.workerActive)));
  const comparisonSettled = Boolean(run && (['completed', 'reused', 'skipped'].includes(run.stages.comparison.state)
    || run.stages.comparison.mode === 'no_library'));
  const overallLabel = run ? (run.state === 'completed' && !comparisonSettled ? '待对照' : run.stateLabel) : '';

  if (!view && !loadError) {
    return <section aria-label="准备素材" data-testid="formula-preparation-header" className="shrink-0 border-b border-hairline bg-surface px-3 py-2">
      <div className="flex flex-wrap items-start gap-2">{aiControls}
        <p role="status" className="text-xs text-ink-secondary">正在读取准备状态…</p></div>
    </section>;
  }

  const proxies = run?.stages.proxies;
  const extraction = run?.stages.extraction;
  const analysis = run?.stages.analysis;
  const comparison = run?.stages.comparison;

  const proxyDetail = proxies ? [
    `完成 ${proxies.counts.done}/${proxies.counts.total}${proxies.counts.failed ? ` · 失败 ${proxies.counts.failed}` : ''}${proxies.counts.reused ? ` · 复用 ${proxies.counts.reused}` : ''}`,
    proxies.mode === 'skipped' ? '批量代理已跳过' : '',
    proxies.current ? `当前 ${proxies.current.assetName}` : '',
    proxies.next ? `下一条 ${proxies.next.assetName}` : '',
  ].filter(Boolean).join(' · ') : '';

  const extractionDetail = extraction ? [
    `阶段：${phaseText(extraction.phase)}`,
    `共 ${extraction.counts.total} · 完成 ${extraction.counts.done} · 失败 ${extraction.counts.failed} · 复用 ${extraction.counts.reused} · 待处理 ${extraction.counts.pending}`,
    `读取 ${extraction.detail.pages.completed}/${extraction.detail.pages.total} 页 · 切片 ${extraction.detail.tiles.completed}/${extraction.detail.tiles.total}${extraction.detail.reusedPages ? ` · 复用页 ${extraction.detail.reusedPages}` : ''}${extraction.detail.reusedBatches ? ` · 复用批次 ${extraction.detail.reusedBatches}` : ''} · 模型调用 ${extraction.detail.modelCalls}`,
  ].filter(Boolean).join(' · ') : '';

  const analysisCurrent = analysis
    ? analysis.items.find(item => item.state === 'running')
      ?? analysis.items.find(item => item.state === 'failed')
      ?? analysis.items.find(item => item.state === 'waiting_proxy')
      ?? analysis.items.find(item => item.state === 'pending')
      ?? analysis.items.find(item => !['done', 'reused'].includes(item.state))
    : null;
  const analysisDetail = analysis ? [
    `完成 ${analysis.counts.done}/${analysis.counts.total}${analysis.counts.running ? ` · 运行 ${analysis.counts.running}` : ''}${analysis.counts.failed ? ` · 失败 ${analysis.counts.failed}` : ''}${analysis.counts.reused ? ` · 复用 ${analysis.counts.reused}` : ''} · 待处理 ${analysis.counts.pending}`,
    analysisCurrent ? `当前 ${analysisCurrent.logicalCode ? `${analysisCurrent.logicalCode} · ` : ''}${analysisCurrent.sourceName}：${analysisCurrent.stateLabel}${analysisCurrent.error ? `（${truncate(analysisCurrent.error, 80)}）` : analysisCurrent.reasons.length ? `（${truncate(analysisCurrent.reasons[0], 80)}）` : ''}` : '',
    analysis.missingProxyCount > 0 ? `缺预览代理 ${analysis.missingProxyCount} 条` : '',
  ].filter(Boolean).join(' · ') : '';

  const analysisSettled = Boolean(analysis && ['completed', 'reused', 'skipped'].includes(analysis.state));
  const showComparisonAsThird = Boolean(analysisSettled && comparison && comparison.mode !== 'no_library');
  const thirdLabel = showComparisonAsThird ? '卖点对照' : '素材分析';
  const thirdStateLabel = showComparisonAsThird ? (comparison?.stateLabel ?? '') : (analysis?.stateLabel ?? '');
  let thirdDetail = analysisDetail;
  if (showComparisonAsThird && comparison) {
    const completed = comparison.state === 'completed' || comparison.state === 'reused';
    const parts: string[] = [];
    parts.push(comparison.state === 'pending' ? '待对照（素材已全部分析，等待核对对应镜头）' : comparison.stateLabel);
    if (comparison.message) parts.push(comparison.message);
    if (!completed) {
      if (comparison.pendingReasons.length) parts.push(comparison.pendingReasons.slice(0, 2).join('；'));
      if (comparison.pendingMaterials.length) parts.push(`待处理 ${comparison.pendingMaterials.length} 条`);
    } else if (comparison.comparisonCounts) {
      const t = comparison.comparisonCounts.themes;
      parts.push(`主题 ${t.total} · 有镜头 ${t.matched} · 部分匹配 ${t.partial} · 待确认 ${t.uncertain} · 缺镜 ${t.missing} · 仅资料 ${t.infoOnly}`);
    }
    thirdDetail = parts.join(' · ');
  }

  const thirdDetailSafe = showComparisonAsThird && comparison && !['completed', 'reused'].includes(comparison.state)
    ? thirdDetail.replace(/完成/g, '就绪').replace(/缺镜/g, '待核对') : thirdDetail;

  return <section aria-label="准备素材" data-testid="formula-preparation-header"
    className="shrink-0 space-y-2 border-b border-hairline bg-surface px-3 py-2">
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1 basis-[20rem]">{aiControls}</div>
      <div className="flex min-w-0 flex-1 basis-[24rem] flex-col gap-1.5 rounded-xl border border-hairline bg-surface-subtle px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">实拍素材</h2>
          <span className="text-xs text-ink-secondary" data-testid="preparation-material-count">本批 {rvMaterial} 条</span>
          {desktopBridge ? <>
            <button type="button" className="btn-secondary" disabled={readOnly || linkedBusy || !editable}
              onClick={() => void onImportLinked('files')}>选择视频</button>
            <button type="button" className="btn-secondary" disabled={readOnly || linkedBusy || !editable}
              onClick={() => void onImportLinked('folder')}>选择文件夹</button>
            {linkedBusy && linkedRequestId && onCancelImport && <button type="button" className="btn-secondary"
              onClick={() => onCancelImport(linkedRequestId)}>停止本次导入</button>}
          </> : <span className="text-xs text-ink-secondary">网页版不提供上传；请在桌面端添加实拍视频，已有素材可继续浏览、分析、分类和核对。</span>}
        </div>
        {desktopBridge && <p className="text-[11px] leading-4 text-ink-secondary">用桌面原生选择器登记本机原片，不复制、不改名、不移动文件；仅登记路径，不启动模型。</p>}
        {desktopBridge && linkedProgress && <p role="status" className="text-xs text-ink-secondary">
          {linkedProgress.status === 'processing'
            ? `正在登记 ${linkedProgress.name}（第 ${linkedProgress.completed + 1} / ${linkedProgress.total} 条）`
            : linkedProgress.status === 'imported'
              ? `已登记原片 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`
              : linkedProgress.status === 'skipped'
                ? `已存在 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`
                : `登记失败 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`}
        </p>}
        {linkedResult && <p role="status" className="text-xs text-ink-secondary">
          本次登记 {linkedResult.imported} 个原片，已存在 {linkedResult.skipped} 个，失败 {linkedResult.failed.length} 个。
        </p>}
        {linkError && <p role="alert" className="text-xs text-fail">{linkError}</p>}
        {linkedResult && linkedResult.failed.length > 0 && <ul className="max-h-20 space-y-0.5 overflow-auto text-xs text-fail">
          {linkedResult.failed.map((item, index) => <li key={index}>{item.name}：{item.message}</li>)}
        </ul>}
        {desktopBridge && <details className="text-[11px] text-ink-secondary"><summary className="w-fit cursor-pointer">追加去重与失败处理</summary>
          <p className="mt-1">同一路径重复登记会跳过；同内容的其他路径复用素材身份，同名但内容不同分别保存。可选择整个文件夹并包含子目录；代理目录和未完成文件不登记。单条失败不影响其余原片，停止后重新选择可只补未完成的项。</p>
        </details>}
      </div>
    </div>

    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-hairline bg-surface px-3 py-2" data-testid="formula-preparation-actions">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-ink-secondary" data-testid="formula-preparation-readiness">
          <span>本批素材 <b className="font-medium text-ink">{rvMaterial}</b> 条</span>
          <span>当前任务详情图 <b className="font-medium text-ink">{rvDetail}</b> 张</span>
          <span>{libraryRevision > 0
            ? `可复用卖点库 第 ${libraryRevision} 版${hasLibrarySummary ? '（含产品概括与核心卖点摘要）' : '（暂无摘要）'}`
            : '可复用卖点库 暂无'}</span>
        </p>
        <p className="text-[11px] leading-4 text-ink-tertiary" data-testid="formula-preparation-scope">新调用范围：{scopeText}</p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!providerId && <span className="text-xs text-warn">先在页面最上面选「AI 模型」。</span>}
        {startDisabledReason && !runActive && <span className="text-xs text-ink-secondary">{startDisabledReason}</span>}
        {onEnterScripts && (libraryRevision > 0 || run?.canGenerateTopics || run?.state === 'completed'
          || (!hasDetailPages && rvMaterial > 0)) && <button type="button"
          className="btn-primary" data-testid="preparation-enter-scripts" onClick={onEnterScripts}>去准备脚本</button>}
        <button type="button" className="btn-primary" data-testid="formula-preparation-start"
          disabled={startDisabled} title={startDisabledReason || startLabel} onClick={() => void start()}>
          {busy === 'start' ? '正在开始…' : startLabel}
        </button>
      </div>
    </div>
    {!hasDetailPages && <p className="text-xs text-ink-secondary" data-testid="general-analysis-note">
      当前没有详情页：点「仅分析素材」会按通用分析说明画面并进入自备稿路径（导入脚本表或手动添加脚本）；之后添加详情页仍可复用已有画面观察。
    </p>}
    {loadError && <p role="alert" className="text-xs text-fail">{loadError}</p>}
    {actionError && <p role="alert" className="text-xs text-fail">{actionError}</p>}
    {notice && <p role="status" className="text-xs text-ok">{notice}</p>}
    {!view && <span className="sr-only">正在读取准备状态</span>}

    {run && proxies && extraction && analysis && comparison && <section aria-label="准备进度" data-testid="formula-preparation-progress"
      className="rounded-xl border border-hairline bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <p role="status" className="text-sm font-medium text-ink" data-testid="formula-preparation-state" aria-live="polite">
          {overallLabel}<span className="sr-only">：{run.message}</span>
        </p>
        <span className="min-w-0 text-xs text-ink-secondary" data-testid="formula-preparation-run-message">{run.message}</span>
        <span className="text-xs text-ink-secondary tabular-nums" data-testid="formula-preparation-counts">{countsText(run.counts)}</span>
        {run.inputChanged && <span className="text-xs text-warn">输入已变更：已有结果保留，请继续准备只补新增项。</span>}
        {run.blockingReasons.length > 0 && <span className="text-xs text-warn">{run.blockingReasons.join('；')}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {run.canStop && <button type="button" className="btn-secondary text-xs" data-testid="formula-preparation-stop"
            disabled={busy !== null || !editable} onClick={() => void stop()}>{busy === 'stop' ? '正在停止…' : '停止准备'}</button>}
          <button type="button" className="btn-secondary text-xs" aria-expanded={expanded}
            aria-controls="formula-preparation-details" data-testid="formula-preparation-toggle"
            onClick={() => setExpanded(value => !value)}>{expanded ? '收起明细' : '展开明细'}</button>
        </div>
      </div>
      {ended && !expanded && <p className="px-3 pb-2 text-xs text-ink-secondary" data-testid="formula-preparation-ended-line">
        {proxies.label} {proxies.stateLabel} · {extraction.label} {extraction.stateLabel} · {analysis.label} {analysis.stateLabel} · {comparison.label} {comparison.stateLabel}
      </p>}
      {ended && !expanded && allRecovery.length > 0 && <div className="flex flex-wrap items-center gap-1 px-3 pb-2">
        {allRecovery.slice(0, 3).map(item => recoveryButton(item.action, item.key))}
      </div>}
      {expanded && allRecovery.length > 0 && <div className="flex flex-wrap items-center gap-1 px-3 pb-2">
        {allRecovery.map(item => recoveryButton(item.action, item.key))}
      </div>}
      {!ended && <ul aria-label="准备阶段状态" className="grid gap-1.5 px-3 pb-2 sm:grid-cols-2 xl:grid-cols-3">
        <li aria-label={`预览代理：${proxies.stateLabel}${proxyDetail ? `，${proxyDetail}` : ''}`} data-testid="preparation-stage-proxies"
          className="min-w-0 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1.5">
          <p className="flex flex-wrap items-center gap-x-2 text-xs"><span className="font-medium text-ink">预览代理</span>
            <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[11px] text-ink-secondary">{proxies.stateLabel}</span>
            {proxies.current && <span className="text-[11px] text-ink-secondary">当前 {proxies.current.assetName}{proxies.current.progressPercent != null ? ` ${proxies.current.progressPercent}%` : ''}</span>}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-ink-secondary tabular-nums">{proxyDetail}</p>
        </li>
        <li aria-label={`卖点提取：${extraction.stateLabel}${extractionDetail ? `，${extractionDetail}` : ''}`} data-testid="preparation-stage-extraction"
          className="min-w-0 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1.5">
          <p className="flex flex-wrap items-center gap-x-2 text-xs"><span className="font-medium text-ink">卖点提取</span>
            <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[11px] text-ink-secondary">{extraction.stateLabel}</span>
            {extraction.libraryRevision > 0 && <span className="text-[11px] text-ink-secondary">第 {extraction.libraryRevision} 版</span>}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-ink-secondary tabular-nums">{extractionDetail}</p>
        </li>
        <li aria-label={`${thirdLabel}：${thirdStateLabel}${thirdDetailSafe ? `，${thirdDetailSafe}` : ''}`} data-testid="preparation-stage-third"
          className="min-w-0 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1.5">
          <p className="flex flex-wrap items-center gap-x-2 text-xs"><span className="font-medium text-ink">{thirdLabel}</span>
            <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[11px] text-ink-secondary">{thirdStateLabel}</span>
            {showComparisonAsThird && comparison!.state === 'pending' && <span className="text-[11px] text-ink-secondary">素材已全部分析</span>}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-ink-secondary tabular-nums">{thirdDetailSafe}</p>
        </li>
      </ul>}
      {expanded && <div id="formula-preparation-details" data-testid="formula-preparation-details"
        className="space-y-3 border-t border-hairline px-3 py-2 text-xs text-ink-secondary">
        <div>
          <p className="font-medium text-ink">预览代理 · {proxies.stateLabel} · {countsText(proxies.counts)}</p>
          {proxies.message && <p>{proxies.message}</p>}
          {proxies.mode && <p>批量代理：{proxies.mode === 'enabled' ? '已开启' : proxies.mode === 'skipped' ? '已跳过（不擅自开启，也不退回全分辨率分析）' : proxies.mode}</p>}
          {proxies.queue.order.length > 0 && <p>队列顺序：{proxies.queue.order.map(id => assetName(id)).join(' → ')}</p>}
          {proxies.items.length > 0 && <ul className="mt-1 space-y-1">
            {proxies.items.map(item => <li key={item.assetId} className="flex flex-wrap items-center gap-1">
              <span>{item.logicalCodes.join('、')}{item.logicalCodes.length ? ' · ' : ''}{item.assetName} · {item.stateLabel}{item.progressPercent != null ? ` ${item.progressPercent}%` : ''}{item.reused ? ' · 已复用' : ''}{item.reason ? ` · ${item.reason}` : ''}</span>
              {run.canPrioritizeProxy && (item.state === 'queued' || item.state === 'pending') && <button type="button"
                className="btn-secondary text-xs" data-testid="preparation-prioritize-proxy" disabled={!editable || busy !== null}
                onClick={() => void prioritizeProxy(item.assetId)} title="只把排队中的这条移到下一条，不打断当前在飞代理">优先下一条</button>}
              {item.recovery.map((action, index) => recoveryButton(action, `proxy-item:${item.assetId}:${index}`))}
            </li>)}
          </ul>}
          {proxies.errors.map((error, index) => <p key={index} role="alert" className="break-words text-fail">代理失败：{error.sourceName ? `${error.sourceName}：` : ''}{error.message}</p>)}
          {proxies.recovery.map((action, index) => recoveryButton(action, `proxies:${index}`))}
        </div>
        <div>
          <p className="font-medium text-ink">卖点提取 · {extraction.stateLabel} · 阶段 {phaseText(extraction.phase)}</p>
          <p>共 {extraction.counts.total} · 完成 {extraction.counts.done} · 失败 {extraction.counts.failed} · 复用 {extraction.counts.reused} · 待处理 {extraction.counts.pending} · 运行 {extraction.counts.running}</p>
          <p>详情页 {extraction.detail.pages.completed}/{extraction.detail.pages.total} 页 · 切片 {extraction.detail.tiles.completed}/{extraction.detail.tiles.total} · 复用页 {extraction.detail.reusedPages} · 复用批次 {extraction.detail.reusedBatches} · 模型调用 {extraction.detail.modelCalls} · 候选事实 {extraction.detail.rawPoints} · 卖点 {extraction.detail.points}</p>
          {extraction.message && <p>{extraction.message}</p>}
          {extraction.errors.map((error, index) => <p key={index} role="alert" className="break-words text-fail">提取失败：{error.phase ? `${phaseText(error.phase)} · ` : ''}{error.message}</p>)}
          {extraction.recovery.map((action, index) => recoveryButton(action, `extraction:${index}`))}
        </div>
        <div>
          <p className="font-medium text-ink">素材分析 · {analysis.stateLabel}{analysis.model ? ` · ${analysis.model}` : ''}</p>
          <p>共 {analysis.counts.total} · 完成 {analysis.counts.done} · 失败 {analysis.counts.failed} · 复用 {analysis.counts.reused} · 待处理 {analysis.counts.pending} · 运行 {analysis.counts.running}{analysis.missingProxyCount ? ` · 缺预览代理 ${analysis.missingProxyCount} 条` : ''}</p>
          {analysis.message && <p>{analysis.message}</p>}
          {analysis.items.length > 0 && <ul className="mt-1 space-y-1">
            {analysis.items.map(item => <li key={item.bindingId} className="flex flex-wrap items-center gap-1">
              <span>{item.logicalCode ? `${item.logicalCode} · ` : ''}{item.sourceName} · {item.stateLabel}{item.error ? ` · ${item.error}` : ''}{item.reasons.length ? ` · ${item.reasons.join('；')}` : ''}</span>
              {item.recovery.map((action, index) => recoveryButton(action, `analysis-item:${item.bindingId}:${index}`))}
            </li>)}
          </ul>}
          {analysis.errors.map((error, index) => <p key={index} role="alert" className="break-words text-fail">分析失败：{error.sourceName ? `${error.sourceName}：` : ''}{error.message}</p>)}
          {analysis.recovery.map((action, index) => recoveryButton(action, `analysis:${index}`))}
        </div>
        <div>
          <p className="font-medium text-ink">卖点对照 · {comparison.stateLabel}{comparison.mode ? ` · ${comparison.mode}` : ''}</p>
          {comparison.message && <p>{comparison.message}</p>}
          {['completed', 'reused'].includes(comparison.state) && comparison.comparisonCounts && <p>
            主题 {comparison.comparisonCounts.themes.total} · 有镜头 {comparison.comparisonCounts.themes.matched} · 部分匹配 {comparison.comparisonCounts.themes.partial} · 待确认 {comparison.comparisonCounts.themes.uncertain} · 缺镜 {comparison.comparisonCounts.themes.missing} · 仅资料 {comparison.comparisonCounts.themes.infoOnly}
          </p>}
          {!['completed', 'reused', 'skipped'].includes(comparison.state) && comparison.pendingReasons.length > 0
            && <p>待对照原因：{comparison.pendingReasons.join('；')}</p>}
          {!['completed', 'reused', 'skipped'].includes(comparison.state) && comparison.pendingMaterials.length > 0
            && <p>待处理素材：{comparison.pendingMaterials.map(item => `${item.logicalCode || item.assetId}（${item.reasons.join('、')}）`).join('；')}</p>}
          {comparison.errors.map((error, index) => <p key={index} role="alert" className="break-words text-fail">对照失败：{error.message}</p>)}
          {comparison.recovery.map((action, index) => recoveryButton(action, `comparison:${index}`))}
        </div>
        {runErrors.length > 0 && <div>
          <p className="font-medium text-fail">错误与失败原因（{runErrors.length} 条）</p>
          <ul className="space-y-0.5 text-fail">
            {runErrors.map((error, index) => <li key={index} className="break-words">{stageLabel(error.stage)}{error.who ? ` · ${error.who}` : ''}：{error.message}</li>)}
          </ul>
        </div>}
        <p>说明：等待不会占用模型并发；停止后不再自动推进；继续/重试只补未完成或失败项，已完成结果保留。</p>
      </div>}
      {!ended && onOpenPreviewProxies && <div className="px-3 pb-2">
        <button type="button" className="text-xs text-accent hover:underline" onClick={onOpenPreviewProxies}>查看代理队列与开关</button>
      </div>}
    </section>}
  </section>;
}
