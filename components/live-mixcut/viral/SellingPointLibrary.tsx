'use client';

/**
 * 共享卖点库视图（工单 07）。
 *
 * - `SellingPointLibraryView`：纯展示，接收 `useSellingPointLibrary` 控制器；第一步内嵌、
 *   第二步旧脚本页与受控面板共用同一份版本/勾选/对照渲染。
 * - `SellingPointLibrary`：可直接复用的入口。`mode="inline"` 内嵌；`mode="dialog"` 受控弹出
 *   （09 三栏策划的「调整卖点」按钮调用）：支持 `open/onClose/onSaved/onLocateMaterial`，
 *   关闭/返回时恢复展开、筛选、滚动、平台与焦点；不触碰宿主自己的平台、条数、模板、声音、草稿。
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FocusEvent, type ReactNode } from 'react';
import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import type {
  ViralSellingPointEvidenceAssessmentItem, ViralSellingPointRequirementComparison,
} from '@/lib/live-mixcut/viral/selling-point-comparison';
import {
  LIBRARY_BATCH_SCOPES, LIBRARY_FILTER_OPTIONS, LIBRARY_REQUIREMENT_STATUS_LABELS,
  type SellingPointLibraryThemeRow,
} from './selling-point-library-model';
import {
  patchSellingPointLibraryUIState, readSellingPointLibraryUIState, useSellingPointLibrary,
  type SellingPointLibraryController, type SellingPointLibraryImpact,
  type SellingPointLibraryLocateTarget, type UseSellingPointLibraryOptions,
} from './use-selling-point-library';

const LIMIT_LABELS: Record<string, string> = {
  footnote: '脚注', model: '适用款式', spec: '适用规格', source: '数据来源', other: '其他',
};

function formatUs(us: number): string {
  return `${Number((us / 1_000_000).toFixed(3))}s`;
}

function formatFrames(frames: readonly number[]): string {
  return frames.length ? frames.map(frame => `图${frame}`).join('、') : '—';
}

function formatTimes(timesUs: readonly number[]): string {
  return timesUs.length ? timesUs.map(formatUs).join('、') : '—';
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
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.message || '读取证据失败');
        return body as { tiles: EvidenceTile[] };
      })
      .then(value => { if (!controller.signal.aborted) setTiles(value.tiles ?? []); })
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

function TriStateCheckbox({ checked, indeterminate, className, ...rest }: {
  checked: boolean; indeterminate: boolean; className?: string;
  disabled?: boolean; 'aria-label'?: string; 'data-testid'?: string; 'data-state'?: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate, checked]);
  return <input ref={ref} type="checkbox" checked={checked} className={className} {...rest} />;
}

export interface SellingPointLibraryViewProps {
  controller: SellingPointLibraryController;
  variant?: 'preparation' | 'scripts' | 'controlled';
  active?: boolean;
  readOnly?: boolean;
  aiModelId?: string;
  topNotice?: ReactNode;
  /** 第二步「调整卖点」等入口放在卖点库标题行，不额外占一行挤压旧布局。 */
  headerAction?: ReactNode;
  /** 从素材库返回卖点库时递增：即使内嵌视图未卸载（第一步）也触发滚动/焦点恢复。 */
  returnSignal?: number;
  onLocateMaterial?: (target: SellingPointLibraryLocateTarget) => void;
  /** 旧第二步「调整卖点」演示入口由外层渲染；视图不关心。 */
}

export function SellingPointLibraryView({
  controller, variant = 'controlled', active = true, readOnly = false, aiModelId = '',
  topNotice, headerAction, returnSignal, onLocateMaterial,
}: SellingPointLibraryViewProps) {
  const rootRef = useRef<HTMLElement>(null);
  const listScrollRef = useRef<HTMLUListElement | HTMLDivElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNotes, setShowNotes] = useState(false);

  const canEditChecks = !readOnly && controller.viewingLatest && !controller.savingChecks
    && !controller.extracting && !controller.running && !controller.switchingVersion;
  const history = Boolean(controller.library && !controller.viewingLatest);
  const notes = controller.view?.run?.errors ?? [];

  // 从素材库返回：恢复列表/外层滚动、焦点，并提示平台或筛选调整（仅一次性，不抢轮询/保存焦点）。
  useEffect(() => {
    if (!active) return;
    const state = readSellingPointLibraryUIState(controller.scopeKey);
    if (!state.pendingReturn) return;
    // 候选按钮依赖异步对照。卖点库先返回时不能提前消费定位标记。
    if (state.focusKey?.startsWith('locate:') && controller.comparisonLoading) return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        if (listScrollRef.current) listScrollRef.current.scrollTop = state.scrollListTop;
        const outer = rootRef.current?.closest('[data-formula-step-scroll]') as HTMLElement | null;
        if (outer) outer.scrollTop = state.scrollOuterTop;
        const key = state.focusKey;
        let target: HTMLElement | null = null;
        if (key) {
          try { target = rootRef.current?.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`) ?? null; } catch { target = null; }
          // 受控面板卸载重挂后首帧只有旧 UI 记忆、卖点库数据尚未到达：保留待恢复标记，数据就绪后重试。
          if (!target && !controller.view?.library?.id) return;
        }
        (target ?? rootRef.current)?.focus({ preventScroll: true });
        patchSellingPointLibraryUIState(controller.scopeKey, { pendingReturn: false });
        if (state.returnNotice) setNotice(state.returnNotice);
      });
    });
    return () => { window.cancelAnimationFrame(first); if (second) window.cancelAnimationFrame(second); };
  }, [active, controller.scopeKey, returnSignal, controller.view?.library?.id, controller.comparisonLoading]);

  function rememberFocus(target: EventTarget | null): void {
    const element = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-focus-key]') : null;
    if (element && rootRef.current?.contains(element)) {
      const focusKey = element.getAttribute('data-focus-key');
      if (focusKey && controller.ui.focusKey !== focusKey) controller.updateUI({ focusKey });
    }
  }

  function persistListScroll(element: HTMLElement | null): void {
    patchSellingPointLibraryUIState(controller.scopeKey, { scrollListTop: element?.scrollTop ?? 0 });
  }

  function locateMaterial(item: ViralSellingPointEvidenceAssessmentItem): void {
    const outer = rootRef.current?.closest('[data-formula-step-scroll]') as HTMLElement | null;
    const itemPlatforms = item.material.platforms as ViralPlatform[];
    const currentPlatform = controller.ui.platform;
    const switchPlatform = Boolean(currentPlatform && itemPlatforms.length > 0 && !itemPlatforms.includes(currentPlatform));
    const switchNotice = switchPlatform
      ? `目标素材 ${item.material.logicalCode} 不在当前对照平台「${currentPlatform}」，已显式切回全部平台并保留定位目标。` : null;
    controller.updateUI({
      pendingReturn: true,
      scrollListTop: listScrollRef.current?.scrollTop ?? 0,
      scrollOuterTop: outer?.scrollTop ?? 0,
      ...(switchPlatform ? { platform: '' } : {}),
      returnNotice: switchNotice,
    });
    const target: SellingPointLibraryLocateTarget = {
      assetId: item.material.assetId,
      logicalCode: item.material.logicalCode,
      fileName: item.material.fileName,
      bindingId: item.material.bindingId,
      contentFingerprint: item.material.contentFingerprint,
      platforms: [...item.material.platforms],
      themeId: item.themeId,
      themeTitle: item.themeTitle,
      requirementId: item.requirementId,
      requirementText: item.requirementText,
      requirementStatus: item.status,
      material: item.material,
    };
    if (onLocateMaterial) onLocateMaterial(target);
    else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('live-mixcut:locate-material', { detail: target }));
    }
  }

  const focusProps = { onFocusCapture: (event: FocusEvent<HTMLElement>) => rememberFocus(event.target) };
  const projectIdForEvidence = controller.projectId;

  function renderCandidate(item: ViralSellingPointEvidenceAssessmentItem, keyPrefix: string): ReactNode {
    return <li key={`${keyPrefix}:${item.material.assetId}:${item.requirementId}`} data-testid={`library-candidate-${item.requirementId}-${item.material.logicalCode}`}
      className="rounded-md border border-hairline bg-surface p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{item.material.logicalCode}</span>
        <span className="text-ink-secondary">{item.material.fileName}</span>
        <span className="rounded-full border border-hairline px-2 py-0.5 text-[11px] text-ink-secondary">
          {item.outcome === 'candidate' ? '已命中候选' : item.outcome === 'review' ? '待核对' : '落选'}
        </span>
        <button type="button" className="btn-secondary ml-auto text-xs"
          data-focus-key={`locate:${item.themeId}:${item.requirementId}:${item.material.assetId}`}
          data-testid={`library-locate-${item.requirementId}-${item.material.logicalCode}`}
          aria-label={`定位素材 ${item.material.logicalCode}`}
          onClick={() => locateMaterial(item)}>
          定位素材 {item.material.logicalCode}
        </button>
      </div>
      <p className="mt-1 break-words text-ink-secondary">
        图号 {formatFrames(item.evidenceFrames)} · 原片时间 {formatTimes(item.evidenceTimesUs)}
        {item.usableEvidenceFrames.length ? ` · 有效片段内图号 ${formatFrames(item.usableEvidenceFrames)}（${formatTimes(item.usableEvidenceTimesUs)}）` : ''}
      </p>
      <p className="mt-1 break-words text-ink-secondary">
        主体 {item.subject || '—'} · 部位 {item.part || '—'} · 方向 {item.direction || '—'}
        {' · '}动作 {item.observedAction || '—'} · 结果 {item.result || '—'}
      </p>
      <p className="mt-1 break-words text-ink-secondary">
        支持：{item.supportReasons.join('；') || '—'}；反对：{item.opposeReasons.join('；') || '—'}；
        不确定：{item.uncertainReasons.join('；') || '—'}；原因：{item.reason || '—'}
      </p>
      {item.material.sourcePath && <p className="mt-1 break-all text-ink-tertiary">原片位置：{item.material.sourcePath}
        {item.material.sourceHealth && item.material.sourceHealth !== 'healthy' ? `（来源状态 ${item.material.sourceHealth}）` : ''}</p>}
    </li>;
  }

  function renderReviewItem(item: ViralSellingPointEvidenceAssessmentItem, keyPrefix: string): ReactNode {
    return <li key={`${keyPrefix}:review:${item.material.assetId}`} className="rounded-md border border-warn/30 bg-warn/5 p-2 text-xs"
      data-testid={`library-review-${item.material.logicalCode}`}>
      <p className="font-medium text-ink">待核对素材 {item.material.logicalCode} · {item.material.fileName}</p>
      <p className="mt-1 break-words text-warn">
        待核对原因：{[...item.opposeReasons, ...item.uncertainReasons, item.reason].filter(Boolean).join('；') || '证据不足或存疑'}
      </p>
      <p className="mt-1 break-words text-ink-secondary">
        图号 {formatFrames(item.evidenceFrames)} · 原片时间 {formatTimes(item.evidenceTimesUs)}
        {' · '}主体 {item.subject || '—'} · 部位 {item.part || '—'} · 方向 {item.direction || '—'}
        {' · '}动作 {item.observedAction || '—'} · 结果 {item.result || '—'}
      </p>
      <p className="mt-1 text-ink-secondary">需人工核对方向/部位/景别或补拍，不当作已证实候选，也不提供假播放。</p>
    </li>;
  }

  function renderRejectedItem(item: ViralSellingPointEvidenceAssessmentItem, keyPrefix: string): ReactNode {
    return <li key={`${keyPrefix}:rejected:${item.material.assetId}`} data-testid={`library-rejected-${item.material.logicalCode}`}
      className="text-xs text-ink-secondary">
      <span className="font-medium text-ink">{item.material.logicalCode}</span>：{[...item.opposeReasons, ...item.uncertainReasons, item.reason].filter(Boolean).join('；') || '落选'}
    </li>;
  }

  function renderRequirement(requirement: ViralSellingPointRequirementComparison, theme: SellingPointLibraryThemeRow): ReactNode {
    const expanded = controller.ui.expandedRequirements.includes(requirement.requirementId);
    const bodyId = `library-req-body-${requirement.requirementId}`;
    const candidates = requirement.candidates;
    const statusLabel = LIBRARY_REQUIREMENT_STATUS_LABELS[requirement.status] ?? requirement.statusLabel;
    return <li key={requirement.requirementId} data-testid={`library-requirement-${requirement.requirementId}`}
      data-req-status={requirement.status} className="rounded-md border border-hairline bg-surface-subtle p-2 text-xs">
      <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left"
        aria-expanded={expanded} aria-controls={bodyId}
        data-focus-key={`req:${requirement.requirementId}`}
        data-testid={`library-requirement-toggle-${requirement.requirementId}`}
        onClick={() => controller.toggleRequirementExpanded(requirement.requirementId)}>
        <span aria-hidden className="w-3 text-ink-secondary">{expanded ? '▾' : '▸'}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] ${requirement.status === 'matched' ? 'bg-ok/10 text-ok'
          : requirement.status === 'uncertain' ? 'bg-warn/10 text-warn'
            : requirement.status === 'missing' ? 'bg-fail/10 text-fail' : 'bg-surface text-ink-secondary border border-hairline'}`}>
          {statusLabel}
        </span>
        <span className="font-medium text-ink">{requirement.text}</span>
        <span className="text-ink-secondary">候选 {candidates.length} 段{requirement.reviewCandidates.length ? ` · 待核对 ${requirement.reviewCandidates.length} 段` : ''}{requirement.rejected.length ? ` · 落选 ${requirement.rejected.length} 段` : ''}</span>
      </button>
      {expanded && <div id={bodyId} className="mt-2 space-y-2 pl-4">
        {requirement.reasons.length > 0 && <p className="break-words text-ink-secondary">判定原因：{requirement.reasons.join('；')}</p>}
        {candidates.length > 0 && <ul aria-label={`需求候选素材 ${requirement.text}`} className="space-y-1.5">
          {candidates.map(item => renderCandidate(item, requirement.requirementId))}
        </ul>}
        {requirement.reviewCandidates.length > 0 && <ul aria-label="待核对素材" className="space-y-1">
          {requirement.reviewCandidates.map(item => renderReviewItem(item, requirement.requirementId))}
        </ul>}
        {requirement.rejected.length > 0 && <details className="text-ink-secondary">
          <summary className="cursor-pointer">查看落选 {requirement.rejected.length} 段原因</summary>
          <ul className="mt-1 space-y-1">{requirement.rejected.map(item => renderRejectedItem(item, requirement.requirementId))}</ul>
        </details>}
        {requirement.status === 'pending' && <p className="text-ink-secondary">待对照：对照尚未完成（见上方原因）；先准备素材并完成画面分析后再判断，不能当作缺镜或完成。</p>}
        {requirement.status === 'missing' && <p className="text-warn">缺镜：本批暂未找到满足这条要求的可用画面；可补拍对应动作/部位、核实是否已分析完成，或换一个已有画面依据的主题。此状态不提供播放入口。</p>}
        {requirement.status === 'uncertain' && <p className="text-warn">待确认：已有素材但证据不足或存疑；需人工核对方向/部位/景别或补拍核实，不能直接当作已证实候选。此状态不提供假播放。</p>}
        {theme.themeKind === 'info_only' && <p className="text-ink-secondary">仅资料：只作文字依据，不要求实拍验证，不计入画面覆盖率或缺镜分母。</p>}
      </div>}
    </li>;
  }

  function renderTheme(row: SellingPointLibraryThemeRow, index: number): ReactNode {
    const expanded = controller.ui.expandedThemes.includes(row.themeId);
    const bodyId = `library-theme-body-${row.themeId}`;
    const themeLimits = row.facts.reduce((sum, fact) => sum + fact.fact.limits.length, 0);
    return <li key={row.themeId} data-testid={`library-theme-${row.themeId}`} data-theme-status={row.status} data-index={index}
      className="rounded-lg border border-hairline bg-surface p-2.5">
      <div className="flex items-start gap-2">
        <TriStateCheckbox className="mt-1" checked={row.selection === 'all'} indeterminate={row.selection === 'some'}
          data-testid={`library-theme-checkbox-${row.themeId}`} data-state={row.selection}
          disabled={!canEditChecks || row.totalCount === 0}
          aria-label={`勾选主题 ${row.title}（${row.checkedCount}/${row.totalCount} 项已选${row.selection === 'some' ? '，部分勾选' : row.selection === 'all' ? '，全选' : '，未选'}）`}
          onChange={() => void controller.setThemeChecked(row.themeId, row.selection !== 'all')} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button type="button" className="flex min-w-0 flex-wrap items-center gap-1 text-left"
              aria-expanded={expanded} aria-controls={bodyId}
              aria-label={`${expanded ? '收起' : '展开'}${row.themeKind === 'core' ? '核心卖点主题' : '仅资料主题'} ${row.title}（${row.statusLabel}）`}
              data-focus-key={`theme:${row.themeId}`} data-testid={`library-theme-toggle-${row.themeId}`}
              onClick={() => controller.toggleThemeExpanded(row.themeId)}>
              <span aria-hidden className="w-3 shrink-0 text-xs text-ink-secondary">{expanded ? '▾' : '▸'}</span>
              <span className="text-sm font-medium text-ink">{row.title}</span>
              <span className="rounded-full border border-hairline px-2 py-0.5 text-[11px] text-ink-secondary">{row.themeKind === 'core' ? '核心卖点' : '仅资料'}</span>
            </button>
            <span className={`rounded-full px-2 py-0.5 text-[11px] ${row.status === 'matched' ? 'bg-ok/10 text-ok'
              : row.status === 'partial' ? 'bg-accent/10 text-accent'
                : row.status === 'uncertain' ? 'bg-warn/10 text-warn'
                  : row.status === 'missing' ? 'bg-fail/10 text-fail'
                    : row.status === 'info_only' ? 'bg-surface-subtle text-ink-secondary' : 'bg-surface-subtle text-ink-secondary border border-hairline'}`}
              data-testid={`library-theme-status-${row.themeId}`} data-status={row.status}>
              {row.statusLabel}
            </span>
            {row.candidateMaterialCount > 0 && <span className="text-[11px] text-ink-secondary" data-testid={`library-theme-candidate-count-${row.themeId}`}>
              命中素材 {row.candidateMaterialCount} 段（去重）
            </span>}
            {row.selection === 'some' && <span className="text-[11px] text-warn">部分勾选 {row.checkedCount}/{row.totalCount}</span>}
            {themeLimits > 0 && <span className="text-[11px] text-ink-secondary">限定 {themeLimits} 条</span>}
          </div>
          {expanded && <div id={bodyId} className="mt-2 space-y-2">
            <p className="whitespace-pre-wrap break-words text-xs text-ink-secondary">{row.detail}</p>
            {row.reasons.length > 0 && <p className="break-words text-xs text-ink-secondary">对照说明：{row.reasons.join('；')}</p>}
            <ul aria-label={`主题事实 ${row.title}`} className="space-y-1.5">
              {row.facts.map(fact => {
                const factExpanded = controller.ui.expandedFacts.includes(fact.factId);
                const detailsOpen = controller.ui.openDetailsFacts.includes(fact.factId);
                const evidenceOpen = controller.ui.evidenceFactId === fact.factId;
                const factBodyId = `library-fact-body-${fact.factId}`;
                const factDetailsId = `library-fact-details-${fact.factId}`;
                return <li key={fact.factId} data-testid={`library-fact-${fact.factId}`}
                  className={`rounded-md border border-hairline p-2 ${fact.checked ? 'bg-surface' : 'bg-surface-subtle'}`}>
                  <div className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" aria-label={`勾选卖点 ${fact.title}`}
                      data-testid={`library-fact-checkbox-${fact.factId}`}
                      checked={fact.checked} disabled={!canEditChecks}
                      onChange={() => void controller.setFactChecked(fact.factId, !fact.checked)} />
                    <div className="min-w-0 flex-1">
                      <button type="button" className="flex w-full min-w-0 flex-wrap items-center gap-1.5 text-left"
                        aria-expanded={factExpanded} aria-controls={factBodyId}
                        aria-label={`${factExpanded ? '收起' : '展开'}卖点事实 ${fact.title}`}
                        data-focus-key={`fact:${fact.factId}`} data-testid={`library-fact-toggle-${fact.factId}`}
                        onClick={() => controller.toggleFactExpanded(fact.factId)}>
                        <span aria-hidden className="w-3 shrink-0 text-xs text-ink-secondary">{factExpanded ? '▾' : '▸'}</span>
                        <span className={`text-sm font-medium ${fact.checked ? 'text-ink' : 'text-ink-tertiary'}`}>{fact.title}</span>
                        {fact.fact.limits.length > 0 && <span className="rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-secondary">限定 {fact.fact.limits.length} 项</span>}
                        {fact.fact.riskLevel === 'high' && <span className="rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-secondary">含数字或功效说法 · 已复看证据</span>}
                      </button>
                      {factExpanded && <div id={factBodyId} className="mt-1 pl-4">
                        <p className={`whitespace-pre-wrap break-words text-xs ${fact.checked ? 'text-ink' : 'text-ink-tertiary'}`}>{fact.fact.detail}</p>
                        <button type="button" className="mt-1.5 text-xs hover:underline" aria-expanded={detailsOpen} aria-controls={factDetailsId}
                          data-focus-key={`fact-details:${fact.factId}`}
                          onClick={() => controller.toggleFactDetails(fact.factId)}>
                          <span className="text-accent">{detailsOpen ? '收起依据和限定' : '看依据和限定'}</span>
                        </button>
                        {detailsOpen && <dl id={factDetailsId} className="mt-2 grid gap-x-3 gap-y-1.5 border-t border-hairline pt-2 text-xs sm:grid-cols-[6.5em_minmax(0,1fr)]">
                          {fact.fact.limits.length > 0 && <>
                            <dt className="text-ink-tertiary">限定</dt>
                            <dd className="min-w-0"><ul className="space-y-0.5 text-warn">
                              {fact.fact.limits.map((limit, limitIndex) => <li key={limitIndex}>{LIMIT_LABELS[limit.kind] ?? '其他'}：{limit.text}</li>)}
                            </ul></dd>
                          </>}
                          {fact.fact.factText && <>
                            <dt className="text-ink-tertiary">卖点原文</dt>
                            <dd className="min-w-0 whitespace-pre-line break-words text-ink-secondary">{fact.fact.factText}</dd>
                          </>}
                          {fact.fact.evidence && <>
                            <dt className="text-ink-tertiary">详情页原文</dt>
                            <dd className="min-w-0 break-words text-ink-secondary">{fact.fact.evidence.split(/\n+/).map(line => line.trim()).filter(Boolean).join(' / ')}</dd>
                          </>}
                          <dt className="text-ink-tertiary">来源</dt>
                          <dd className="flex min-w-0 flex-wrap items-center gap-2 text-ink-secondary">
                            <span>{fact.fact.pageIndexes.length ? fact.fact.pageIndexes.map(page => `第 ${page + 1} 页`).join('、') : '—'}</span>
                            {controller.library && <button type="button" className="btn-secondary"
                              data-focus-key={`fact-evidence:${fact.factId}`}
                              onClick={() => controller.toggleEvidenceFact(fact.factId)}>
                              {evidenceOpen ? '收起详情页依据' : '查看详情页依据'}
                            </button>}
                          </dd>
                          {fact.fact.evidenceRefs.length > 0 && <>
                            <dt className="text-ink-tertiary">证据切片</dt>
                            <dd className="min-w-0 break-words text-ink-secondary">{fact.fact.evidenceRefs.map(ref => `第 ${ref.pageIndex + 1} 页 ${ref.tileRef}`).join('、')}</dd>
                          </>}
                        </dl>}
                        {detailsOpen && evidenceOpen && controller.library && <EvidenceTiles
                          projectId={projectIdForEvidence} libraryId={controller.library.id}
                          pointId={fact.factId} onClose={() => controller.toggleEvidenceFact(null)} />}
                      </div>}
                    </div>
                  </div>
                </li>;
              })}
            </ul>
            {row.requirements.length > 0 && <div aria-label={`画面要求 ${row.title}`} className="space-y-1.5">
              <p className="text-xs font-medium text-ink">画面要求（{row.requirements.length} 项，逐项对照；候选不计入最终配镜）</p>
              <ul className="space-y-1.5">
                {row.requirements.map(requirement => renderRequirement(requirement, row))}
              </ul>
            </div>}
            {row.themeKind === 'info_only' && <p className="text-xs text-ink-secondary">仅资料：只作文字依据，不要求实拍验证，不计入画面覆盖率或缺镜分母；不伪造六态或播放入口。</p>}
            {row.candidates.length > 0 && <p className="text-xs text-ink-secondary" data-testid={`library-theme-candidate-codes-${row.themeId}`}>
              命中素材（去重）：{row.candidates.map(candidate => candidate.material.logicalCode).join('、')}
            </p>}
          </div>}
        </div>
      </div>
    </li>;
  }

  const view = controller.view;
  const library = controller.library;
  const model = controller.model;
  const summaryMode = model.mode === 'summary';
  const legacyMode = model.mode === 'legacy';
  const filterLabel = LIBRARY_FILTER_OPTIONS.find(option => option.value === controller.ui.filter)?.label ?? '全部';
  const currentBatchScope = controller.batchScopes[controller.ui.batchScope];
  const batchScopeLabel = LIBRARY_BATCH_SCOPES.find(scope => scope.value === controller.ui.batchScope)?.label ?? '全部核心卖点';
  // legacy 兼容渲染用计算
  const points = controller.points;
  const comparison = controller.comparison;
  const checkedCount = points.filter(point => point.checked).length;
  const allLegacyExpanded = points.length > 0 && points.every(point => controller.ui.legacyExpandedPoints.includes(point.id));
  const hasMaterialResult = Boolean(comparison?.sellingPointMaterials.result);
  const comparisonStale = Boolean(comparison && (comparison.sellingPointMaterials.stale || comparison.voiceLineReview.stale));
  const comparisonHasResult = Boolean(comparison && (comparison.sellingPointMaterials.result || comparison.voiceLineReview.result));
  const showRecompare = Boolean(comparison?.ready && (!comparisonHasResult || comparisonStale));
  const footageById = new Map((comparison?.points ?? []).map(item => [item.pointId, item]));
  const needsFootage = comparison?.needsFootage ?? [];
  const withFootage = (comparison?.points ?? []).filter(item => item.count > 0).length;
  let legacyComparisonStatus: ReactNode = <span className="text-ink-tertiary">正在读取对照状态…</span>;
  if (comparison?.blockedReason === 'no_materials') {
    legacyComparisonStatus = <span className="text-warn">这个批次还没有素材，先导入素材并「分析素材」。</span>;
  } else if (comparison?.blockedReason === 'missing_analysis') {
    legacyComparisonStatus = <span className="text-warn">还差 {comparison.materials.missingCount} 段素材没分析完（{comparison.materials.reasons.join('、')}），先分析素材。</span>;
  } else if (controller.comparing) {
    legacyComparisonStatus = <span className="text-ink-secondary">正在对照…</span>;
  } else if (comparison && comparisonHasResult && !comparisonStale) {
    legacyComparisonStatus = <span className="text-ok">对照已是最新。</span>;
  } else if (comparison) {
    legacyComparisonStatus = <span className="text-warn">{comparisonStale ? '卖点库或素材变了，要重新对照。' : '还没对照。'}</span>;
  }

  return <section ref={rootRef} aria-label="卖点库" data-testid="selling-point-library" data-variant={variant} tabIndex={-1}
    {...focusProps}
    className="card min-w-0 space-y-4 p-4 sm:p-5 focus:outline-none">
    {topNotice}
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-base font-semibold text-ink">卖点清单</h2>
        {library && <p className="mt-1 text-sm text-ink-secondary">勾选要写入脚本的卖点。</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {headerAction}
        {controller.libraries.length > 0 && <label className="text-sm text-ink">版本
          <select aria-label="卖点库版本" className="ml-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink"
            value={controller.selectedLibraryId} disabled={Boolean(controller.busy || controller.running)}
            onChange={event => void controller.switchVersion(event.target.value)}>
            {controller.libraries.map(item => <option key={item.id} value={item.id}>第 {item.revision} 版 · {item.pointCount} 条{item.revision === controller.revision ? '（当前）' : ''}</option>)}
          </select>
        </label>}
      </div>
    </div>

    {controller.loadError && <p role="alert" className="text-sm text-fail">{controller.loadError}</p>}
    {controller.error && <p role="alert" className="text-sm text-fail">{controller.error}</p>}
    {controller.saveError && <div role="alert" data-testid="selling-point-save-error"
      className="rounded-lg border border-fail/40 bg-fail/5 p-3 text-sm text-ink">
      <p className="font-semibold text-fail">勾选保存失败，已恢复为保存前显示</p>
      <p className="mt-1 break-words">{controller.saveError}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" data-testid="selling-point-save-retry"
          disabled={controller.savingChecks || !controller.viewingLatest || readOnly || !controller.pendingRetry}
          onClick={() => void controller.retrySave()}>
          {controller.savingChecks ? '正在重试…' : '重试保存'}
        </button>
        <button type="button" className="btn-secondary" data-testid="selling-point-save-reload"
          onClick={() => void controller.reload().catch(() => {})}>刷新回读</button>
      </div>
    </div>}

    {history && <p role="status" data-testid="selling-point-history-notice" className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
      正在查看第 {library?.revision} 版（历史版本）·只读。切回当前第 {controller.revision} 版后可修改勾选；历史版本不改变最新写稿输入，对照与依据只按该历史版回看。
    </p>}
    {!history && readOnly && library && <p role="status" className="rounded-lg border border-hairline bg-surface-subtle p-2 text-xs text-ink-secondary">当前批次只读，不能修改勾选。</p>}
    {notice && <p role="status" data-testid="selling-point-return-notice" className="rounded-lg border border-accent/30 bg-accent/5 p-2 text-xs text-ink">
      {notice}
      <button type="button" className="ml-2 hover:underline" aria-label="关闭返回提示" onClick={() => setNotice(null)}>知道了</button>
    </p>}

    {!view && controller.loading && <p role="status" className="text-sm text-ink-secondary">正在读取卖点库…</p>}
    {!view && !controller.loading && !controller.loadError && <p role="status" className="text-sm text-ink-secondary">读取卖点库失败，请重试。</p>}

    {view && !library && <div data-testid="selling-point-library-empty" className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3 text-sm text-ink-secondary">
      <p>这个任务还没有可用的卖点库版本，暂无卖点可显示或勾选；也不需要先完成卖点库。</p>
      <p className="text-xs">可先导入详情页并提取卖点，或继续使用「导入脚本表」「手动添加脚本」。</p>
    </div>}

    {library && points.length === 0 && !summaryMode && <p data-testid="selling-point-library-empty" className="text-sm text-ink-secondary">这个版本没有可显示的卖点。</p>}

    {summaryMode && library && <>
      <div aria-label="产品概括与核心卖点" data-testid="selling-point-summary"
        className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
        <div>
          <p className="text-[11px] font-medium text-ink-tertiary">产品概括</p>
          <p className="text-sm font-medium leading-6 text-ink" data-testid="selling-point-product-summary">{controller.summary?.productSummary}</p>
        </div>
        <p className="text-xs text-ink-secondary" data-testid="selling-point-summary-meta">
          第 {library.revision} 版摘要 · 核心卖点 {model.coreThemes.length} 个 · 仅资料 {model.infoOnlyThemes.length} 个 · 已勾选 {model.checkedFactCount}/{model.totalFactCount} 项事实
        </p>
        <div aria-label="卖点对照范围" data-testid="selling-point-comparison-scope" className="space-y-1 rounded-md border border-hairline bg-surface p-2 text-xs text-ink-secondary">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">对照状态</span>
            <span data-testid="selling-point-comparison-state" data-comparison-state={comparisonStateLabel(controller)} className={controller.comparisonState === 'error' ? 'text-fail' : model.comparisonStatus === 'pending' || !model.comparisonReady ? 'text-warn' : 'text-ok'}>
              {comparisonStateLabel(controller)}
            </span>
            {model.comparisonMode && <span className="text-ink-tertiary">模式：{comparisonModeLabel(model.comparisonMode)}</span>}
            <span className="text-ink-tertiary">平台：{controller.ui.platform || '全部平台'}</span>
          </p>
          <p data-testid="selling-point-comparison-counts" className="break-words">
            核心主题 {model.counts.themes.visible} 个（待对照 {model.counts.themes.pending} / 有镜头 {model.counts.themes.matched} / 部分匹配 {model.counts.themes.partial} / 待确认 {model.counts.themes.uncertain} / 缺镜 {model.counts.themes.missing}）；
            仅资料 {model.counts.themes.infoOnly} 个（不计入覆盖率与缺镜分母）；要求 {model.counts.requirements.total} 项（已命中 {model.counts.requirements.matched} / 待确认 {model.counts.requirements.uncertain} / 缺镜 {model.counts.requirements.missing} / 待对照 {model.counts.requirements.pending}）；
            可用画面素材 {model.counts.materials.eligible} 段；候选素材去重 {model.counts.materials.distinctCandidateMaterials} 段（要求×素材候选 {model.counts.materials.requirementCandidateCount} 项）
          </p>
          <p data-testid="selling-point-scope-note" className="break-words text-ink-tertiary">{model.scopeNote}</p>
          {model.pendingReasons.length > 0 && <ul aria-label="对照未完成原因" data-testid="selling-point-pending-reasons" className="list-disc space-y-0.5 pl-4 text-warn">
            {model.pendingReasons.map((reason, index) => <li key={index}>{reason}</li>)}
          </ul>}
        </div>
      </div>

      <div className="space-y-2" aria-label="卖点库筛选">
        <div className="flex flex-wrap gap-1" role="group" aria-label="按对照状态筛选">
          {LIBRARY_FILTER_OPTIONS.map(option => <button type="button" key={option.value}
            aria-pressed={controller.ui.filter === option.value}
            data-focus-key={`filter:${option.value}`} data-testid={`library-filter-${option.value}`}
            onClick={() => controller.setFilter(option.value)}
            className={`rounded-full border px-2.5 py-1 text-xs ${controller.ui.filter === option.value
              ? 'border-accent bg-accent/10 text-accent' : 'border-hairline bg-surface text-ink-secondary hover:bg-surface-subtle'}`}>
            {option.label} <span className="tabular-nums" data-testid={`library-filter-count-${option.value}`}>{model.filterCounts[option.value]}</span>
          </button>)}
        </div>
        <div className="flex flex-wrap items-end gap-3 text-xs text-ink-secondary">
          <label className="flex items-center gap-1.5">对照平台
            <select aria-label="对照平台" className="rounded-lg border border-hairline bg-surface px-2 py-1.5 text-xs text-ink"
              value={controller.ui.platform}
              onChange={event => controller.setPlatform(event.target.value as ViralPlatform | '')}>
              <option value="">全部平台</option>
              {VIRAL_PLATFORMS.map(platform => <option key={platform} value={platform}>{platform}</option>)}
            </select>
          </label>
          <label className="flex min-w-[12rem] flex-1 items-center gap-1.5">搜索卖点
            <input type="search" aria-label="搜索卖点库" value={controller.ui.search}
              placeholder="主题、事实或画面要求"
              className="w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-xs text-ink"
              onChange={event => controller.setSearch(event.target.value)} />
          </label>
        </div>
      </div>

      <div aria-label="批量勾选" data-testid="selling-point-batch" className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-2.5 text-xs text-ink-secondary">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary text-xs" data-testid="selling-point-core-toggle"
            disabled={!canEditChecks || model.coreFactIds.length === 0}
            onClick={() => void controller.setFactsChecked(model.coreFactIds, !model.allCoreSelected,
              '全部核心卖点', `全部核心卖点 ${model.coreFactIds.length} 项事实（排除仅资料 ${model.infoOnlyFactIds.length} 项）`)}>
            {model.allCoreSelected ? '清空核心卖点' : '全选核心卖点'}（{model.coreFactIds.length} 项事实）
          </button>
          <span data-testid="selling-point-batch-hint">
            批量核心范围：全部核心卖点 {model.coreFactIds.length} 项事实（排除仅资料 {model.infoOnlyFactIds.length} 项与不可选事实）；只改当前版本勾选，不重析素材、不重提卖点、不自动写稿。
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">批量范围
            <select aria-label="批量勾选范围" className="rounded-lg border border-hairline bg-surface px-2 py-1.5 text-xs text-ink"
              value={controller.ui.batchScope}
              onChange={event => controller.setBatchScope(event.target.value as keyof typeof controller.batchScopes)}>
              {LIBRARY_BATCH_SCOPES.map(scope => <option key={scope.value} value={scope.value}>
                {scope.label}（{controller.batchScopes[scope.value].factIds.length} 项事实）
              </option>)}
            </select>
          </label>
          <button type="button" className="btn-secondary text-xs" data-testid="selling-point-scope-check"
            disabled={!canEditChecks || currentBatchScope.factIds.length === 0}
            onClick={() => void controller.setScopeChecked(controller.ui.batchScope, true)}>
            全选该范围（{currentBatchScope.factIds.length} 项事实）
          </button>
          <button type="button" className="btn-secondary text-xs" data-testid="selling-point-scope-uncheck"
            disabled={!canEditChecks || currentBatchScope.factIds.length === 0}
            onClick={() => void controller.setScopeChecked(controller.ui.batchScope, false)}>
            清空该范围（{currentBatchScope.factIds.length} 项事实）
          </button>
          <span role="status" data-testid="selling-point-scope-current">
            当前批量范围：{batchScopeLabel}，将作用于 {currentBatchScope.factIds.length} 项事实（{currentBatchScope.description}）
          </span>
        </div>
      </div>

      <div ref={listScrollRef as React.RefObject<HTMLDivElement>} data-testid="selling-point-list-scroll"
        onScroll={event => persistListScroll(event.currentTarget)}
        className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
        {model.visibleCoreThemes.length > 0 && <div>
          <ul aria-label="核心卖点主题" className="space-y-2">
            {model.visibleCoreThemes.map((row, index) => renderTheme(row, index))}
          </ul>
        </div>}
        {model.visibleCoreThemes.length === 0 && model.visibleInfoOnlyThemes.length === 0 && <p data-testid="selling-point-filter-empty" className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm text-ink-secondary">
          当前筛选「{filterLabel}」{controller.ui.search.trim() ? `与搜索「${controller.ui.search.trim()}」` : ''}下没有主题。
          <button type="button" className="ml-2 hover:underline" onClick={() => { controller.setFilter('all'); controller.setSearch(''); }}>显示全部</button>
        </p>}
        {model.visibleInfoOnlyThemes.length > 0 && <div aria-label="仅资料主题" data-testid="selling-point-info-only">
          <p className="mb-1 text-xs font-medium text-ink-secondary">仅资料（不参与画面覆盖率与缺镜分母；不单独立题）<span className="ml-1 font-normal text-ink-tertiary">展开也不计入「已展开核心主题」批量范围</span></p>
          <ul aria-label="仅资料主题列表" className="space-y-2">
            {model.visibleInfoOnlyThemes.map((row, index) => renderTheme(row, index))}
          </ul>
        </div>}
      </div>
    </>}

    {legacyMode && library && <>
      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-surface-subtle px-3 py-2 text-xs text-ink-secondary" aria-label="卖点汇总">
        <span><b className="font-semibold text-ink">{points.length}</b> 条卖点</span>
        <span><b className="font-semibold text-ink">{checkedCount}</b> 条勾选</span>
        {hasMaterialResult && <span><b className="font-semibold text-ink">{withFootage}</b> 条有镜头</span>}
        {hasMaterialResult && (needsFootage.length > 0
          ? <span className="text-warn"><b className="font-semibold">{needsFootage.length}</b> 条没拍到镜头（补拍参考）：{needsFootage.map(item => item.title).join('、')}</span>
          : <span className="text-ok">每条卖点都有镜头。</span>)}
        <button type="button" className="ml-auto hover:underline"
          onClick={() => controller.setLegacyExpanded(allLegacyExpanded ? [] : points.map(point => point.id))}>
          <span className="text-accent">{allLegacyExpanded ? '全部收起' : '全部展开'}</span>
        </button>
      </div>
      <p className="text-xs text-ink-tertiary">当前版本是旧格式（没有归纳摘要与可见画面要求），不生成六种对照状态；仍可按事实勾选，旧兼容对照沿用下方结果。</p>
      <ul ref={listScrollRef as React.RefObject<HTMLUListElement>} aria-label="可选卖点"
        onScroll={event => persistListScroll(event.currentTarget)}
        className="max-h-[38vh] divide-y divide-hairline overflow-y-auto">
        {points.map(point => {
          const footage = hasMaterialResult ? footageById.get(point.id) : undefined;
          const expanded = controller.ui.legacyExpandedPoints.includes(point.id);
          const bodyId = `selling-point-body-${point.id}`;
          const open = controller.ui.legacyOpenPoints.includes(point.id);
          const detailsId = `selling-point-more-${point.id}`;
          const evidenceOpen = controller.ui.legacyEvidencePointId === point.id;
          return <li key={point.id} className={`rounded-md px-2 py-2.5 ${point.checked ? 'bg-surface' : 'bg-surface-subtle'}`}>
            <div className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" aria-label={`勾选卖点 ${point.title}`}
                data-focus-key={`legacy-fact:${point.id}`}
                checked={point.checked} disabled={!canEditChecks}
                onChange={() => void controller.setFactChecked(point.id, !point.checked)} />
              <div className="min-w-0 flex-1">
                <button type="button" className="flex w-full min-w-0 items-start gap-1 text-left" aria-expanded={expanded} aria-controls={bodyId}
                  data-focus-key={`legacy-fact-toggle:${point.id}`}
                  onClick={() => controller.toggleLegacyExpanded(point.id)}>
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
                    data-focus-key={`legacy-open:${point.id}`}
                    onClick={() => controller.toggleLegacyOpen(point.id)}>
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
                      {library && <button type="button" className="btn-secondary"
                        onClick={() => controller.setLegacyEvidencePoint(evidenceOpen ? null : point.id)}>
                        {evidenceOpen ? '收起详情页依据' : '查看详情页依据'}
                      </button>}
                    </dd>
                  </dl>}
                  {open && evidenceOpen && library && <EvidenceTiles projectId={projectIdForEvidence}
                    libraryId={library.id} pointId={point.id} onClose={() => controller.setLegacyEvidencePoint(null)} />}
                </div>}
              </div>
            </div>
          </li>;
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="卖点对照">
        <span className="text-ink-secondary">对照素材和口播：</span>
        {legacyComparisonStatus}
        {showRecompare && !controller.comparing && <button type="button" className="btn-secondary"
          disabled={Boolean(controller.busy || readOnly || !aiModelId)}
          onClick={() => void controller.runComparison()}>重新对照</button>}
        {(controller.comparisonError || controller.comparisonLoadError) && <span role="alert" className="text-fail">{controller.comparisonError || controller.comparisonLoadError}</span>}
        {controller.comparisonMessage && <span role="status" className="text-ok">{controller.comparisonMessage}</span>}
        {comparison && comparison.materials.pending.length > 0 && <details className="w-full">
          <summary className="cursor-pointer text-warn">查看 {comparison.materials.pending.length} 段未完成素材</summary>
          <ul className="mt-1 max-h-32 space-y-1 overflow-auto rounded bg-warn/5 p-2 text-ink-secondary">
            {comparison.materials.pending.map(item => <li key={item.assetId}>
              <span className="font-medium text-ink">{item.logicalCode}</span> · {item.fileName} · {item.missing.join('、')}
            </li>)}
          </ul>
        </details>}
      </div>
    </>}

    {(library || notes.length > 0) && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-secondary">
      {library && <span>第 {library.revision} 版{library.model ? ` 用 ${library.model.name} 提取` : ''}</span>}
      {notes.length > 0 && <button type="button" className="hover:underline" aria-expanded={showNotes}
        onClick={() => setShowNotes(value => !value)}><span className="text-accent">{showNotes ? '收起提取说明' : `提取说明 ${notes.length} 条`}</span></button>}
    </div>}
    {showNotes && notes.length > 0 && <ul className="space-y-1 text-xs text-ink-tertiary" aria-label="提取说明">
      {notes.map((item, index) => <li key={index}>{item}</li>)}
    </ul>}
  </section>;
}

function comparisonStateLabel(controller: SellingPointLibraryController): string {
  if (controller.comparisonState === 'loading') return '正在读取对照…';
  if (controller.comparisonState === 'error') return '对照读取失败，待重试';
  if (!controller.model.comparisonReady) return '待对照';
  return controller.model.comparisonStatus === 'pending' ? '待对照' : controller.model.comparisonStatus === 'complete' ? '对照已完成' : '待对照';
}

function comparisonModeLabel(mode: string): string {
  if (mode === 'targeted') return '逐项可见要求对照';
  if (mode === 'info_only') return '仅资料（无可见画面要求）';
  if (mode === 'legacy') return '旧格式兼容（不生成六态）';
  return '暂无卖点库';
}

export interface SellingPointLibraryProps extends UseSellingPointLibraryOptions {
  mode?: 'inline' | 'dialog';
  open?: boolean;
  variant?: 'preparation' | 'scripts' | 'controlled';
  topNotice?: ReactNode;
  onLocateMaterial?: (target: SellingPointLibraryLocateTarget) => void;
  onClose?: () => void;
  /** 保存勾选后的范围化影响（同 onChecksSaved 选项；供 09 刷新受影响选题，不动其他状态）。 */
  onSaved?: (impact: SellingPointLibraryImpact) => void | Promise<void>;
  dialogTitle?: string;
  /** 关闭受控面板后的焦点归处选择器；原打开元素已随切步卸载时使用（09 可传入自己的入口）。 */
  returnFocusSelector?: string;
}

export function SellingPointLibrary({
  mode = 'inline', open = true, variant = mode === 'dialog' ? 'controlled' : 'preparation',
  topNotice, onLocateMaterial, onClose, onSaved, dialogTitle = '调整卖点', returnFocusSelector, ...options
}: SellingPointLibraryProps) {
  const controller = useSellingPointLibrary({ ...options, active: mode === 'dialog' ? open : (options.active ?? true),
    onChecksSaved: onSaved ?? options.onChecksSaved });
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const restoreOpenerFocus = useCallback(() => {
    const opener = openerRef.current;
    if (opener?.isConnected && opener.getClientRects().length > 0) { opener.focus(); return; }
    if (returnFocusSelector) {
      const fallback = document.querySelector<HTMLElement>(returnFocusSelector);
      if (fallback && fallback.isConnected) { fallback.focus(); return; }
    }
    if (opener?.isConnected) opener.focus();
  }, [returnFocusSelector]);

  useEffect(() => {
    if (mode !== 'dialog') return;
    if (open && !wasOpen.current) {
      wasOpen.current = true;
      // 从素材库返回重开时，当前焦点可能已随返回按钮移除/落在 body；保留原先「调整卖点」入口作为关闭后焦点归处。
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (active && active !== document.body && active !== document.documentElement && active.getClientRects().length > 0) {
        openerRef.current = active;
      }
      const closeButton = dialogRef.current?.querySelector<HTMLElement>('[data-testid="selling-point-library-close"]');
      (closeButton ?? dialogRef.current)?.focus();
      return;
    }
    if (!open && wasOpen.current) {
      wasOpen.current = false;
      window.setTimeout(restoreOpenerFocus, 0);
    }
  }, [mode, open, restoreOpenerFocus]);

  useEffect(() => () => {
    if (mode === 'dialog') restoreOpenerFocus();
  }, [mode, restoreOpenerFocus]);

  if (mode === 'dialog') {
    if (!open) return null;
    return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={dialogTitle} tabIndex={-1}
        data-testid="selling-point-library-dialog" data-formula-step-scroll="dialog"
        className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl bg-surface shadow-xl focus:outline-none"
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onClose?.(); return; }
          if (event.key !== 'Tab') return;
          const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? [])]
            .filter(element => element.getClientRects().length > 0);
          if (!focusable.length) { event.preventDefault(); dialogRef.current?.focus(); return; }
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
            event.preventDefault(); last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault(); first.focus();
          }
        }}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-hairline bg-surface px-4 py-3">
          <h2 className="text-base font-semibold text-ink">{dialogTitle}</h2>
          <button type="button" className="btn-secondary" data-testid="selling-point-library-close"
            onClick={() => onClose?.()} aria-label="关闭调整卖点">关闭</button>
        </div>
        <div className="p-3">
          <SellingPointLibraryView controller={controller} variant={variant} active={open} readOnly={options.readOnly}
            aiModelId={options.aiModelId} topNotice={topNotice} onLocateMaterial={onLocateMaterial} />
        </div>
      </div>
    </div>;
  }

  return <SellingPointLibraryView controller={controller} variant={variant} active={options.active ?? true}
    readOnly={options.readOnly} aiModelId={options.aiModelId} topNotice={topNotice} onLocateMaterial={onLocateMaterial} />;
}

export default SellingPointLibrary;
