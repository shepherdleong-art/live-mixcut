'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from '@/components/ui/Icon';
import type { FormulaMaterialOrganizeRun } from '@/lib/live-mixcut/formula/material-notes';
import type { FormulaMaterialReadinessAsset, FormulaMaterialReadinessView } from '@/lib/live-mixcut/formula/material-readiness';
import { useFormulaMaterialUsage } from './use-material-usage';
import styles from './formula-material-readiness.module.css';

/** 四个区都按「废片 / 恢复使用」说话；「本批次已停用」只作素材库卡片上的副标题。 */
const FILTERS = [
  { key: 'pending', count: 'pending', label: '待处理', heading: '待处理素材', empty: '没有待处理素材。', selectAll: '全选待处理' },
  { key: 'ready', count: 'ready', label: '片段就绪', heading: '片段就绪', empty: '暂无就绪素材。', selectAll: '全选就绪' },
  { key: 'all', count: 'total', label: '全部', heading: '全部素材', empty: '还没有实拍素材。', selectAll: '全选全部' },
  { key: 'disabled', count: 'disabled', label: '废片', heading: '废片清单', empty: '还没有标为废片的素材。', selectAll: '全选废片' },
] as const;

type ReadinessFilter = (typeof FILTERS)[number]['key'];

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '无法读取素材就绪状态');
  return body as T;
}

function formatRunState(run: NonNullable<FormulaMaterialReadinessView['lastRun']>): string {
  if (run.state === 'running') return '分析中';
  if (run.state === 'cancelled') return '已停止';
  if (run.state === 'completed' && run.failed === 0) return '已完成';
  return run.succeeded > 0 ? '部分完成' : '未完成';
}

function formatDurationBadge(durationUs: number | null): string | null {
  if (durationUs === null || !Number.isFinite(durationUs) || durationUs <= 0) return null;
  const totalSeconds = Math.max(1, Math.round(durationUs / 1_000_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function assetThumbnailUrl(projectId: string, assetId: string): string {
  return `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/thumbnail?projectId=${encodeURIComponent(projectId)}&fit=source`;
}

function retryBindings(asset: FormulaMaterialReadinessAsset) {
  return asset.bindings.filter(binding => binding.available && !binding.disabled
    && (asset.kind === 'analysis_failed' ? binding.kind === 'analysis_failed' : binding.kind !== 'needs_manual'))
    .map(binding => binding.bindingId);
}

export default function FormulaMaterialReadinessPanel({
  projectId,
  batchId,
  revisionKey,
  onOpenAsset,
  onMaterialsChanged,
  onOpenPreviewProxies,
  disabled,
  analysis,
  inputEditing,
  onReviseInput,
  revising,
  children,
}: {
  projectId: string;
  batchId: string;
  /** 素材、分析或片段版本；变化时重新读取。 */
  revisionKey: string;
  onOpenAsset: (assetId: string) => void;
  /** 一键设为使用全片或批量标废片后刷新整批资料与就绪状态。 */
  onMaterialsChanged?: () => Promise<void> | void;
  /** 打开批次预览代理窗口（素材页常驻入口）。 */
  onOpenPreviewProxies?: () => void;
  disabled: boolean;
  /** 这次制作的输入是否已锁定；锁定后素材页也要能直接打开下一轮输入。 */
  inputEditing?: { editable: boolean; canRevise: boolean; revisionId: string | null };
  onReviseInput?: () => Promise<void> | void;
  revising?: boolean;
  analysis: {
    run: FormulaMaterialOrganizeRun | null;
    active: boolean;
    stopping: boolean;
    blockedReason: string;
    needsModelSelection: (bindingIds: string[]) => boolean;
    error: string;
    stages: ReactNode;
    onStart: (bindingIds: string[]) => void;
    onStop?: () => Promise<boolean>;
  };
  children: (statusPanel: ReactNode) => ReactNode;
}) {
  const [view, setView] = useState<FormulaMaterialReadinessView | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [filter, setFilter] = useState<ReadinessFilter>('pending');
  const [error, setError] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [fullClipBusy, setFullClipBusy] = useState(false);
  const [fullClipNotice, setFullClipNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [usageNotice, setUsageNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-readiness?projectId=${encodeURIComponent(projectId)}`;
  const rangesUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/ranges?projectId=${encodeURIComponent(projectId)}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readJson<FormulaMaterialReadinessView>(await fetch(url, { cache: 'no-store', signal }));
    if (!signal?.aborted) { setView(next); setError(''); }
    return next;
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    // 读取是异步的；延后一拍再发起，避免在 effect 体内同步写状态。
    const timer = window.setTimeout(() => {
      void load(controller.signal).catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法读取素材就绪状态');
      });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load, revisionKey]);

  // 片段或废片状态保存后，除了自己的清单，还要让素材库、写稿和生成设置一起重读。
  const refreshMaterials = useCallback(async () => {
    await Promise.all([load(), Promise.resolve(onMaterialsChanged?.())]);
  }, [load, onMaterialsChanged]);
  const materialUsage = useFormulaMaterialUsage(projectId, batchId, refreshMaterials);

  const activeFilter = FILTERS.find(option => option.key === filter)!;
  const pendingAssets = useMemo(() => view?.assets.filter(asset => !asset.disabled && !asset.ready) ?? [], [view]);
  const shown = useMemo(() => {
    if (!statusOpen || !view) return [];
    if (filter === 'pending') return pendingAssets;
    if (filter === 'ready') return view.assets.filter(asset => !asset.disabled && asset.ready);
    if (filter === 'disabled') return view.assets.filter(asset => asset.disabled);
    return view.assets;
  }, [statusOpen, view, filter, pendingAssets]);

  // 「废片」清单里勾选是为了恢复使用，其它清单里勾选是为了标为废片。
  // 只有预览代理的素材不参与：服务端会整批拒绝，界面不该让人白点一次。
  const selectableAssets = useMemo<FormulaMaterialReadinessAsset[]>(() => shown
    .filter(asset => asset.canMarkDiscarded && (filter === 'disabled' ? asset.disabled : !asset.disabled)),
  [shown, filter]);
  const selectableIds = useMemo(() => selectableAssets.map(asset => asset.assetId), [selectableAssets]);
  const selectableIdSet = useMemo(() => new Set(selectableIds), [selectableIds]);
  const activeSelectedIds = useMemo(
    () => selectedAssetIds.filter(id => selectableIds.includes(id)),
    [selectedAssetIds, selectableIds],
  );
  const allSelectableSelected = selectableIds.length > 0 && activeSelectedIds.length === selectableIds.length;
  // 「使用全片」只对待处理里能整段使用的素材生效；废片批量要能带上暂时无法分析、
  // 无法整段使用的素材，所以两者分开算，不共用一个可用性门槛。
  const fullClipSelectedIds = useMemo(() => filter === 'pending'
    ? activeSelectedIds.filter(id => pendingAssets.some(asset => asset.assetId === id && asset.canUseFullClip))
    : [], [filter, activeSelectedIds, pendingAssets]);

  const toggleAssetSelect = useCallback((assetId: string, checked: boolean) => {
    setSelectedAssetIds(current => checked
      ? (current.includes(assetId) ? current : [...current, assetId])
      : current.filter(id => id !== assetId));
  }, []);

  const toggleSelectAll = useCallback((checked: boolean) => {
    setSelectedAssetIds(checked ? selectableIds : []);
  }, [selectableIds]);

  const applyFullClip = useCallback(async (assetIds: string[]) => {
    if (!assetIds.length || fullClipBusy || disabled) return;
    setFullClipBusy(true);
    setFullClipNotice(null);
    try {
      const response = await fetch(rangesUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'use_full_clip', assetIds }),
      });
      const body = await readJson<{
        updatedAssetIds: string[];
        skipped: Array<{ assetId: string; reason: string }>;
      }>(response);
      setSelectedAssetIds(current => current.filter(id => !body.updatedAssetIds.includes(id)));
      await Promise.all([load(), Promise.resolve(onMaterialsChanged?.())]);
      if (body.skipped.length > 0 && body.updatedAssetIds.length === 0) {
        setFullClipNotice({ tone: 'warn', text: body.skipped[0]?.reason || '未能设为使用全片' });
      } else if (body.skipped.length > 0) {
        setFullClipNotice({
          tone: 'warn',
          text: `已将 ${body.updatedAssetIds.length} 段设为使用全片，另有 ${body.skipped.length} 段未能设置（${body.skipped[0]?.reason ?? ''}）`,
        });
      } else {
        setFullClipNotice({
          tone: 'ok',
          text: body.updatedAssetIds.length === 1
            ? '已将这段素材设为使用全片，现已就绪'
            : `已将 ${body.updatedAssetIds.length} 段素材设为使用全片，现已就绪`,
        });
      }
    } catch (err) {
      setFullClipNotice({ tone: 'warn', text: err instanceof Error ? err.message : '设为使用全片失败，请重试' });
    } finally {
      setFullClipBusy(false);
    }
  }, [disabled, fullClipBusy, load, onMaterialsChanged, rangesUrl]);

  /**
   * 批量标为废片 / 恢复使用。单张卡片也走同一条批量路径：一次事务全成或全败，
   * 界面上「成功 N 条、跳过几条」和失败原因都来自同一个结果。
   */
  const applyUsageBatch = useCallback(async (assetIds: string[], makeDiscarded: boolean) => {
    if (!assetIds.length || disabled || materialUsage.batchSaving) return;
    setUsageNotice(null);
    try {
      const result = await materialUsage.setDisabledBatch(assetIds, makeDiscarded, view?.collectionRevision ?? 0);
      setSelectedAssetIds(current => current.filter(id => !assetIds.includes(id)));
      const done = result.changedAssetIds.length;
      const skipped = result.unchangedAssetIds.length;
      const action = makeDiscarded ? '标为废片' : '恢复使用';
      const sameState = makeDiscarded ? '废片' : '可用状态';
      // 跳过的是哪几条要说得出来，不能只报一个总数。
      const nameOf = (assetId: string) => {
        const asset = view?.assets.find(item => item.assetId === assetId);
        return asset ? asset.codes.join('、') || asset.sourceNames[0] || assetId : assetId;
      };
      const skippedNames = `${result.unchangedAssetIds.slice(0, 4).map(nameOf).join('、')}${skipped > 4 ? ' 等' : ''}`;
      if (!done) {
        setUsageNotice({ tone: 'ok', text: `这 ${skipped} 条素材已经是${sameState}，没有重复保存：${skippedNames}。` });
        return;
      }
      setUsageNotice({
        tone: 'ok',
        text: `已将 ${done} 条素材${action}${skipped ? `；另有 ${skipped} 条已经是${sameState}，已跳过：${skippedNames}` : ''}。${makeDiscarded
          ? '原片保留，可在「废片」清单恢复使用。'
          : '原有的画面分析与人工有效片段都还在。'}`,
      });
    } catch (err) {
      setUsageNotice({ tone: 'warn', text: err instanceof Error ? err.message : '未能保存素材状态，请重试' });
    }
  }, [disabled, materialUsage, view]);

  const retryGroups = pendingAssets.map(retryBindings).filter(group => group.length > 0);
  const retryBindingIds = retryGroups.flat();
  const manualCount = pendingAssets.length - retryGroups.length;
  const blockedReason = analysis.blockedReason || (error ? '素材状态读取失败'
    : !view ? '正在读取素材状态…'
    : !pendingAssets.length ? '没有待处理素材'
    : !retryBindingIds.length ? '待处理素材需手动处理'
    : analysis.needsModelSelection(retryBindingIds) ? '请在「导入与分析」选择 AI 模型'
    : '');

  const snapshot = view?.lastRun;
  const liveRun = analysis.run?.state === 'running' ? analysis.run : null;
  const run = analysis.run ? {
    ...analysis.run,
    codes: snapshot?.id === analysis.run.id ? snapshot.codes : [],
    scopeLabel: `本次范围 ${analysis.run.total} 段`,
    failed: new Set(analysis.run.errors.map(entry => entry.bindingId)).size,
  } : snapshot;
  // 画面资料复用可能一开始就达到全数，进入复核后显示复核实际处理量。
  const review = liveRun?.progress.review;
  const progress = liveRun && (review && review.total > 0
    ? { label: '有效片段复核', done: Math.min(review.total, review.done + review.failed), total: review.total }
    : { label: '素材资料', done: Math.min(liveRun.total, liveRun.succeeded), total: liveRun.total });
  const pending = error ? 0 : view?.counts.pending ?? 0;
  const statusPanel = statusOpen ? <section className={styles.page} aria-label="素材状态" data-testid="material-readiness">
    <div className={styles.pageInner}>
      <header className={styles.pageHeader}>
        <h2>素材状态</h2>
        <div className={styles.analysisActions}>
          {!analysis.active && (blockedReason || manualCount > 0) &&
            <span>{blockedReason || `另有 ${manualCount} 段需手动处理`}</span>}
          {filter !== 'disabled' && activeSelectedIds.length > 0 && (
            <button type="button" className="btn-secondary"
              disabled={disabled || materialUsage.batchSaving}
              data-testid="material-readiness-batch-discard"
              onClick={() => void applyUsageBatch(activeSelectedIds, true)}>
              {materialUsage.batchSaving ? '正在保存…' : `已选标为废片（${activeSelectedIds.length} 条）`}
            </button>
          )}
          {filter === 'disabled' && activeSelectedIds.length > 0 && (
            <button type="button" className="btn-secondary"
              disabled={disabled || materialUsage.batchSaving}
              data-testid="material-readiness-batch-restore"
              onClick={() => void applyUsageBatch(activeSelectedIds, false)}>
              {materialUsage.batchSaving ? '正在保存…' : `已选恢复使用（${activeSelectedIds.length} 条）`}
            </button>
          )}
          {fullClipSelectedIds.length > 0 && (
            <button type="button" className="btn-secondary" disabled={disabled || fullClipBusy}
              data-testid="material-readiness-batch-full-clip"
              onClick={() => void applyFullClip(fullClipSelectedIds)}>
              {fullClipBusy ? '正在设置…' : `已选使用全片（${fullClipSelectedIds.length} 段）`}
            </button>
          )}
          {analysis.active
            ? <button type="button" className="btn-secondary" disabled={analysis.stopping || !analysis.onStop}
                onClick={() => void analysis.onStop?.()}>
                <Icon name="stop" size={14} />{analysis.stopping ? '正在停止…' : '停止本次分析'}
              </button>
            : <button type="button" className="btn-primary" disabled={Boolean(blockedReason)}
                onClick={() => analysis.onStart(retryBindingIds)}>
                <Icon name="retry" size={15} />补分析待处理（{retryGroups.length} 段）
              </button>}
        </div>
      </header>
      {inputEditing && !inputEditing.editable && (
        <div className={styles.locked} data-testid="material-status-locked">
          <p>这次制作的输入已锁定，标为废片或恢复使用都要从「修改下一轮输入」开始。旧成片和导出包仍留在「检查成片」里，可随时查看。</p>
          {inputEditing.canRevise && onReviseInput && (
            <button type="button" className="btn-secondary" disabled={revising}
              data-testid="material-status-revise-input"
              onClick={() => void onReviseInput()}>
              {revising ? '正在打开…' : '修改下一轮输入'}
            </button>
          )}
        </div>
      )}
      {inputEditing?.revisionId && (
        <p role="status" className={styles.noticeOk} data-testid="material-status-revising">
          正在修改下一轮制作的输入。第二步点「生成」后才用新输入重新制作，旧成片仍可在「检查成片」查看。
        </p>
      )}
      {fullClipNotice && (
        <p role="status" data-testid="material-readiness-full-clip-notice"
          className={fullClipNotice.tone === 'ok' ? styles.noticeOk : styles.noticeWarn}>
          {fullClipNotice.text}
        </p>
      )}
      {usageNotice && (
        <p role="status" data-testid="material-readiness-usage-notice"
          className={usageNotice.tone === 'ok' ? styles.noticeOk : styles.noticeWarn}>
          {usageNotice.text}
        </p>
      )}
      {view && !error && (
        <div className={styles.counts} role="group" aria-label="素材状态清单">
          {FILTERS.map(option => <button key={option.key} type="button" className={styles.count}
            data-testid={`material-readiness-count-${option.key}`} data-tone={view.counts[option.count] > 0 ? option.key : undefined}
            aria-pressed={filter === option.key} onClick={() => setFilter(option.key)}>
            {option.label} <strong>{view.counts[option.count]}</strong>
          </button>)}
        </div>
      )}
      <div className={styles.results}>
        <aside className={styles.run} data-active={analysis.active || undefined}
          aria-label={analysis.active ? '本次分析进度' : '最近一次分析'} data-testid="material-readiness-last-run">
            <div className={styles.runHeader}>
              <h3>{analysis.active ? '本次分析进度' : '最近一次分析'}</h3>
              {analysis.active
                ? <span className={styles.liveState} role="status">{analysis.stopping ? '正在停止' : '分析中'}</span>
                : run && <span className={styles.runState}>{formatRunState(run)}</span>}
            </div>
            {analysis.active ? <div className={styles.liveProgress} data-testid="material-readiness-analysis-progress">
              {progress && run ? <>
                <p className={styles.runScope}>{run.scopeLabel}</p>
                <p className={styles.progressLabel}>
                  <span>{progress.label}</span><strong>{progress.done} / {progress.total}</strong>
                </p>
                <progress aria-label={progress.label} value={progress.done} max={Math.max(progress.total, 1)} />
                <p>失败素材 {run.failed} 段</p>
                <details className={styles.runDetails}>
                  <summary>各阶段进度</summary>
                  <div className="mt-2 grid gap-2">{analysis.stages}</div>
                </details>
              </> : <>
                <p className={styles.runScope}>{analysis.stopping ? '正在等待分析停止…' : '正在同步本次分析进度…'}</p>
                <progress aria-label="正在同步本次分析进度" />
              </>}
            </div> : <>
              <p className={styles.runScope} data-testid="material-readiness-last-run-line">
                {run ? run.total === 1 && run.codes.length === 1
                  ? `${run.scopeLabel} · ${run.codes[0]}` : run.scopeLabel
                  : '还没有运行过分析'}
              </p>
              {run && <>
                <dl className={styles.runStats}>
                  <div><dt>资料已处理</dt><dd>{run.succeeded}/{run.total}</dd></div>
                  <div><dt>失败素材</dt><dd data-tone={run.failed > 0 ? 'pending' : undefined}>{run.failed}</dd></div>
                  <div><dt>跳过</dt><dd>{run.skipped}</dd></div>
                </dl>
                {run.message && <p className={styles.runMessage}>{run.message}</p>}
                {run.codes.length > 1 && <details className={styles.runDetails}>
                  <summary>本次素材编号</summary>
                  <p>{run.codes.join('、')}</p>
                </details>}
              </>}
            </>}
            {analysis.error && <p className="mt-3 text-xs text-fail" role="alert">{analysis.error}</p>}
        </aside>

        <section className={styles.list} data-empty={!shown.length || error ? '' : undefined}
          aria-label={activeFilter.heading} data-testid="material-readiness-queue">
            {error ? <div className={styles.empty}>
              <p role="alert" className="text-xs text-fail">{error}</p>
              <button type="button" className="btn-secondary mt-2" onClick={() => void load().catch(() => {})}>重新读取</button>
            </div> : !view ? <p className={styles.empty} role="status">正在读取素材状态…</p>
              : shown.length === 0 ? <p className={styles.empty}>{activeFilter.empty}</p> : <>
              <div className={styles.gridToolbar}>
                {selectableIds.length > 0 ? (
                  <label className={styles.selectAllLabel}>
                    <input type="checkbox" className={styles.selectBox}
                      aria-label={filter === 'disabled' ? '全选废片' : `全选${activeFilter.label}素材`}
                      checked={allSelectableSelected}
                      disabled={disabled || materialUsage.batchSaving}
                      onChange={event => toggleSelectAll(event.target.checked)} />
                    <span>{activeFilter.selectAll}（{selectableIds.length} 条）</span>
                    <span className={styles.toolbarHint}>{filter === 'disabled'
                      ? '勾选后在右上角批量恢复使用，原来的分析和人工片段都保留'
                      : '勾选后在右上角批量标为废片；待处理里能整段使用的素材还能设为使用全片'}</span>
                  </label>
                ) : (
                  <span className={styles.toolbarTitle}>{activeFilter.heading}（{shown.length} 段）</span>
                )}
              </div>
              <ul key={filter} className={styles.cards}>
                {shown.map(asset => {
                  const checked = activeSelectedIds.includes(asset.assetId);
                  const durationLabel = formatDurationBadge(asset.durationUs);
                  const codeLabel = asset.codes.join('、') || '无编号';
                  const fileLabel = asset.sourceNames.join('、');
                  const tone = asset.disabled ? 'disabled' : asset.ready ? 'ready' : 'pending';
                  const failedIds = asset.kind === 'analysis_failed' ? retryBindings(asset) : [];
                  const retryBlocked = analysis.blockedReason || error || (failedIds.length && analysis.needsModelSelection(failedIds)
                    ? '请先选择 AI 模型' : '');
                  return <li key={asset.assetId} className={styles.card}
                    data-testid="material-readiness-item"
                    data-kind={asset.kind}
                    data-code={asset.codes[0] ?? ''}
                    data-selected={checked || undefined}>
                    <div className={styles.cardMedia}>
                      <button type="button" className={styles.thumbButton} disabled={disabled}
                        aria-label={`预览并处理 ${codeLabel}`}
                        onClick={() => onOpenAsset(asset.assetId)}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={assetThumbnailUrl(projectId, asset.assetId)}
                          alt={asset.description || fileLabel}
                          loading="lazy"
                          className={styles.thumbImg} />
                      </button>
                      {selectableIdSet.has(asset.assetId) && (
                        <label className={styles.cardCheckbox}
                          title={filter === 'disabled' ? '勾选后可批量恢复使用' : '勾选后可批量标为废片'}>
                          <input type="checkbox" className={styles.selectBox}
                            aria-label={`选择 ${codeLabel || fileLabel}`}
                            checked={checked}
                            disabled={disabled || materialUsage.batchSaving}
                            onChange={event => toggleAssetSelect(asset.assetId, event.target.checked)} />
                        </label>
                      )}
                      <span className={styles.statusBadge} data-tone={tone}>{asset.label}</span>
                      {asset.sourceFolder && (
                        <span className={styles.folderBadge}
                          data-ai={/^ai$/i.test(asset.sourceFolder) || undefined}
                          title={`原文件夹：${asset.sourceFolder}`}>
                          {asset.sourceFolder}
                        </span>
                      )}
                      {durationLabel && <span className={styles.durationBadge}>{durationLabel}</span>}
                    </div>
                    <div className={styles.cardBody}>
                      <div className={styles.cardHead}>
                        <strong className={styles.cardCode}>{codeLabel}</strong>
                        <span className={styles.cardImpact}>
                          {asset.referencedScripts.length
                            ? `影响脚本 ${asset.referencedScripts.join('、')}`
                            : '暂无引用'}
                        </span>
                      </div>
                      <p className={styles.cardFile} title={fileLabel}>{fileLabel}</p>
                      {asset.description && (
                        <p className={styles.cardDesc} title={asset.description}>{asset.description}</p>
                      )}
                      {asset.reasons.length > 0 && (
                        <p className={styles.cardReason}>{asset.reasons.join('；')}</p>
                      )}
                    </div>
                    <div className={styles.cardFooter}>
                      {failedIds.length > 0 && (
                        <button type="button" className="btn-primary text-xs"
                          title={retryBlocked || '只重新分析这段素材，保留人工片段和分类'}
                          disabled={disabled || Boolean(retryBlocked) || analysis.active || materialUsage.batchSaving || fullClipBusy}
                          onClick={() => analysis.onStart(failedIds)}>
                          重新分析
                        </button>
                      )}
                      {!asset.ready && asset.canUseFullClip && (
                        <button type="button" className={styles.fullClipBtn}
                          data-testid="material-readiness-use-full-clip"
                          disabled={disabled || fullClipBusy}
                          onClick={() => void applyFullClip([asset.assetId])}>
                          使用全片
                        </button>
                      )}
                      {!asset.disabled && asset.canMarkDiscarded && (
                        <button type="button" className={styles.discardBtn}
                          data-testid="material-readiness-discard"
                          title="本批次不再取用这段原片；原片、分析和人工片段都保留"
                          disabled={disabled || materialUsage.batchSaving}
                          onClick={() => void applyUsageBatch([asset.assetId], true)}>
                          标为废片
                        </button>
                      )}
                      {asset.disabled && asset.canMarkDiscarded && (
                        <button type="button" className={styles.fullClipBtn}
                          data-testid="material-readiness-restore"
                          title="让这段原片重新参与本批次；原有的分析与人工片段都保留"
                          disabled={disabled || materialUsage.batchSaving}
                          onClick={() => void applyUsageBatch([asset.assetId], false)}>
                          恢复使用
                        </button>
                      )}
                      <button type="button" className={styles.openAsset} disabled={disabled}
                        onClick={() => onOpenAsset(asset.assetId)}>
                        {failedIds.length ? '调整片段' : '打开素材处理'} <Icon name="chevron-right" size={14} />
                      </button>
                    </div>
                  </li>;
                })}
              </ul>
            </>}
        </section>
      </div>
    </div>
  </section> : null;

  return <>
    <nav className={styles.menu} aria-label="准备素材二级菜单">
      <button type="button" aria-pressed={!statusOpen} onClick={() => setStatusOpen(false)}
        data-testid="material-menu-library">素材库</button>
      <button type="button" aria-pressed={statusOpen} onClick={() => setStatusOpen(true)}
        data-testid="material-menu-status">
        素材状态
        {pending > 0 && <span className={styles.pending}>{pending} 待处理</span>}
      </button>
      {onOpenPreviewProxies && <button type="button" className={styles.proxyEntry}
        data-testid="preview-proxy-open"
        onClick={onOpenPreviewProxies}>预览代理</button>}
    </nav>
    {children(statusPanel)}
  </>;
}
