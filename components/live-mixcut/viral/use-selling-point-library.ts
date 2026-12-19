'use client';

/**
 * 共享卖点库控制器（工单 07）。
 *
 * 数据来源：`GET /api/live-mixcut/viral/selling-points`（版本化事实、勾选、摘要、提取运行）与
 * `GET /api/live-mixcut/viral/comparisons`（04 确定性逐项对照）。勾选只 `PATCH` 当前最新版本的
 * facts；历史版本只读回看，不改最新写稿输入。界面 UI 状态（展开、筛选、搜索、平台、滚动与
 * 焦点恢复标记）按 scopeKey 记忆，跨步骤切换/受控面板关闭重开仍可恢复。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import type { ViralComparisonsView, ViralVoiceTakeView } from '@/lib/live-mixcut/viral/comparisons';
import type { FormulaMaterialDetailsSaveResult } from '@/lib/live-mixcut/formula/material-details-contract';
import type {
  ViralExtractRunView, ViralSellingPointLibraryView, ViralSellingPointsView, ViralSellingPointSummary,
  ViralSellingPointView,
} from '@/lib/live-mixcut/viral/selling-points';
import type {
  ViralSellingPointComparisonView, ViralSellingPointEvidenceAssessmentItem,
} from '@/lib/live-mixcut/viral/selling-point-comparison';
import {
  buildSellingPointLibraryModel, resolveSellingPointBatchScope, type SellingPointBatchScope,
  type SellingPointLibraryFilter, type SellingPointLibraryModel, type SellingPointLibraryThemeRow,
} from './selling-point-library-model';

export type SellingPointsPanelView = ViralSellingPointsView & {
  /** 「提取卖点」运行最后一步自动对照的结果说明。 */
  comparison?: { state: string; message: string } | null;
};
export type ComparisonPanelView = ViralComparisonsView & { state?: string };

export interface SellingPointLibraryLocateTarget {
  assetId: string;
  logicalCode: string;
  fileName: string;
  bindingId: string;
  contentFingerprint: string;
  platforms: string[];
  themeId: string;
  themeTitle: string;
  requirementId: string;
  requirementText: string;
  requirementStatus: string;
  material: ViralSellingPointEvidenceAssessmentItem['material'];
}

export interface SellingPointLibraryImpact {
  kind: 'checks';
  projectId: string;
  batchId: string;
  libraryId: string;
  libraryRevision: number;
  /** 保存后返回的最新可用卖点库修订号。 */
  revision: number;
  changedFacts: Array<{ pointId: string; title: string; checked: boolean; previousChecked: boolean }>;
  affectedThemes: Array<{
    themeId: string; title: string; kind: 'core' | 'info_only'; status: string; statusLabel: string;
    requirementIds: string[];
  }>;
  affectedThemeIds: string[];
  affectedRequirementIds: string[];
  candidateMaterialCodes: string[];
  scope: string;
  scopeDescription: string;
  checkedFactCount: number;
  totalFactCount: number;
  allCoreSelected: boolean;
  triggersReanalysis: false;
  triggersReextraction: false;
  triggersWriting: false;
  /** 给 08/09 的范围化说明：只影响引用这些事实的主题/建议，其余选题与人工稿保持。 */
  reason: string;
}

export interface SellingPointLibraryUIState {
  filter: SellingPointLibraryFilter;
  search: string;
  platform: ViralPlatform | '';
  batchScope: SellingPointBatchScope;
  expandedThemes: string[];
  expandedFacts: string[];
  expandedRequirements: string[];
  openDetailsFacts: string[];
  evidenceFactId: string | null;
  legacyExpandedPoints: string[];
  legacyOpenPoints: string[];
  legacyEvidencePointId: string | null;
  scrollListTop: number;
  scrollOuterTop: number;
  focusKey: string | null;
  pendingReturn: boolean;
  returnNotice: string | null;
}

const UI_STORE = new Map<string, SellingPointLibraryUIState>();

function defaultUIState(platform: ViralPlatform | '' = ''): SellingPointLibraryUIState {
  return {
    filter: 'all', search: '', platform, batchScope: 'core',
    expandedThemes: [], expandedFacts: [], expandedRequirements: [], openDetailsFacts: [], evidenceFactId: null,
    legacyExpandedPoints: [], legacyOpenPoints: [], legacyEvidencePointId: null,
    scrollListTop: 0, scrollOuterTop: 0, focusKey: null, pendingReturn: false, returnNotice: null,
  };
}

export function readSellingPointLibraryUIState(scopeKey: string, platform: ViralPlatform | '' = ''): SellingPointLibraryUIState {
  const existing = UI_STORE.get(scopeKey);
  if (existing) return { ...existing };
  const fresh = defaultUIState(platform);
  UI_STORE.set(scopeKey, fresh);
  return { ...fresh };
}

export function patchSellingPointLibraryUIState(scopeKey: string, patch: Partial<SellingPointLibraryUIState>): void {
  const current = UI_STORE.get(scopeKey) ?? defaultUIState();
  UI_STORE.set(scopeKey, { ...current, ...patch });
}

export function resetSellingPointLibraryUIState(scopeKey: string): void {
  UI_STORE.delete(scopeKey);
}

export interface UseSellingPointLibraryOptions {
  projectId: string;
  batchId: string;
  /** 页面最上面选的「AI 模型」；提取/续提与旧兼容「重新对照」使用。 */
  aiModelId?: string;
  /** 输入修订（05/06 沿用）：素材/输入变化时重新读取对照。 */
  materialRevision?: number;
  readOnly?: boolean;
  /** 当前入口是否激活；重新激活时刷新当前版本（不把历史回看覆盖回最新）。 */
  active?: boolean;
  /** 某些受控宿主（如三栏策划）的对照平台默认值；未给则默认全部平台。 */
  platform?: ViralPlatform | null;
  /** UI 状态记忆命名空间；默认 `${projectId}:${batchId}:library`。 */
  scopeKey?: string;
  onModelLock?: (source: string, locked: boolean) => void;
  onMaterialChanged?: () => void | Promise<void>;
  onChecksSaved?: (impact: SellingPointLibraryImpact) => void | Promise<void>;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => { throw new Error('卖点库响应格式异常，请重新加载'); });
  if (!response.ok) throw new Error((body as { message?: string }).message || '操作失败，请重试');
  return body as T;
}

function computeLibraryImpact(input: {
  projectId: string; batchId: string; beforeView: SellingPointsPanelView; afterView: SellingPointsPanelView;
  checks: Array<{ pointId: string; checked: boolean }>; scope: string; scopeDescription: string;
  comparison: ViralSellingPointComparisonView | null;
}): SellingPointLibraryImpact {
  const { projectId, batchId, beforeView, afterView, checks, scope, scopeDescription, comparison } = input;
  const beforeById = new Map(beforeView.points.map(point => [point.id, point]));
  const afterById = new Map(afterView.points.map(point => [point.id, point]));
  const changedFacts: SellingPointLibraryImpact['changedFacts'] = [];
  const considered = new Set<string>();
  const pushChanged = (next: ViralSellingPointView): void => {
    if (considered.has(next.id)) return;
    considered.add(next.id);
    const previous = beforeById.get(next.id);
    if (!previous || previous.checked === next.checked) return;
    changedFacts.push({ pointId: next.id, title: next.title, checked: next.checked, previousChecked: previous.checked });
  };
  for (const check of checks) {
    const next = afterById.get(check.pointId);
    if (next) pushChanged(next);
  }
  for (const next of afterView.points) pushChanged(next);
  const changedIds = new Set(changedFacts.map(item => item.pointId));
  const affectedThemes: SellingPointLibraryImpact['affectedThemes'] = [];
  const summary = afterView.summary;
  if (summary) {
    for (const theme of summary.themes) {
      if (!theme.factIds.some(id => changedIds.has(id))) continue;
      const compared = comparison?.themes.find(item => item.themeId === theme.id);
      affectedThemes.push({
        themeId: theme.id, title: theme.title, kind: theme.kind,
        status: compared?.status ?? (theme.kind === 'info_only' ? 'info_only' : 'pending'),
        statusLabel: compared?.statusLabel ?? (theme.kind === 'info_only' ? '仅资料' : '待对照'),
        requirementIds: compared?.requirements.map(requirement => requirement.requirementId) ?? [],
      });
    }
  }
  const affectedThemeIds = affectedThemes.map(theme => theme.themeId);
  const affectedRequirementIds = [...new Set(affectedThemes.flatMap(theme => theme.requirementIds))];
  const candidateMaterialCodes = [...new Set((comparison?.themes ?? [])
    .filter(theme => affectedThemeIds.includes(theme.themeId))
    .flatMap(theme => theme.candidates.map(candidate => candidate.material.logicalCode)))];
  const model = buildSellingPointLibraryModel({
    points: afterView.points, summary, comparison,
    comparisonState: comparison ? 'ready' : 'loading',
  });
  const checkedFactCount = afterView.points.filter(point => point.checked).length;
  const libraryRevision = afterView.library?.revision ?? 0;
  return {
    kind: 'checks', projectId, batchId,
    libraryId: afterView.library?.id ?? '', libraryRevision,
    revision: afterView.revision,
    changedFacts, affectedThemes, affectedThemeIds, affectedRequirementIds, candidateMaterialCodes,
    scope, scopeDescription,
    checkedFactCount, totalFactCount: afterView.points.length,
    allCoreSelected: model.allCoreSelected,
    triggersReanalysis: false, triggersReextraction: false, triggersWriting: false,
    reason: `只保存第 ${libraryRevision} 版事实勾选（变更 ${changedFacts.length} 项事实）；`
      + `不重新分析素材、不重新提取卖点、不自动写稿。`
      + `受影响主题 ${affectedThemes.length} 个、关联候选素材 ${candidateMaterialCodes.length} 段；`
      + `08/09 仅复核引用这些事实的选题或建议，其余选题、人工稿与其他计划保持原样。`,
  };
}

export function useSellingPointLibrary(options: UseSellingPointLibraryOptions) {
  const {
    projectId, batchId, aiModelId = '', materialRevision = 0, readOnly = false, active = true,
    platform = null, scopeKey: explicitScopeKey, onModelLock, onMaterialChanged, onChecksSaved,
  } = options;
  const scopeKey = explicitScopeKey ?? `${projectId}:${batchId}:library`;
  const url = `/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(projectId)}`;
  const viewUrl = aiModelId ? `${url}&providerId=${encodeURIComponent(aiModelId)}` : url;

  const [view, setView] = useState<SellingPointsPanelView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [extractionError, setExtractionError] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [savingChecks, setSavingChecks] = useState(false);
  const [savingPointIds, setSavingPointIds] = useState<string[]>([]);
  const [switchingVersion, setSwitchingVersion] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [pendingRetry, setPendingRetry] = useState<{ checks: Array<{ pointId: string; checked: boolean }>; scope: string; scopeDescription: string } | null>(null);
  const [recentImpact, setRecentImpact] = useState<SellingPointLibraryImpact | null>(null);
  const [sourceFingerprint, setSourceFingerprint] = useState('');
  const [selectedLibraryId, setSelectedLibraryId] = useState('');
  const selectedLibraryRef = useRef('');
  const loadSeq = useRef(0);
  const suppressOwnChangeRef = useRef(false);
  const onChecksSavedRef = useRef(onChecksSaved);
  const onModelLockRef = useRef(onModelLock);
  const onMaterialChangedRef = useRef(onMaterialChanged);
  useEffect(() => { onChecksSavedRef.current = onChecksSaved; }, [onChecksSaved]);
  useEffect(() => { onModelLockRef.current = onModelLock; }, [onModelLock]);
  useEffect(() => { onMaterialChangedRef.current = onMaterialChanged; }, [onMaterialChanged]);

  // 对照状态：按 (libraryId, platform, materialRevision, reload) 键控，避免历史/当前串用旧对照。
  const [comparison, setComparison] = useState<ComparisonPanelView | null>(null);
  const [comparisonSettledKey, setComparisonSettledKey] = useState('');
  const [comparisonErrorState, setComparisonErrorState] = useState<{ key: string; message: string } | null>(null);
  const [comparisonReload, setComparisonReload] = useState(0);
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState('');
  const [comparisonMessage, setComparisonMessage] = useState('');
  const [correctedAtRevision, setCorrectedAtRevision] = useState<Record<string, number>>({});

  const [ui, setUi] = useState<SellingPointLibraryUIState>(() => readSellingPointLibraryUIState(scopeKey, platform ?? ''));
  /* eslint-disable react-hooks/set-state-in-effect -- 切换作用域/宿主平台时按模块 store 重新同步 UI 记忆 */
  useEffect(() => {
    setUi(readSellingPointLibraryUIState(scopeKey, platform ?? ''));
  }, [scopeKey, platform]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const updateUI = useCallback((patch: Partial<SellingPointLibraryUIState> | ((current: SellingPointLibraryUIState) => Partial<SellingPointLibraryUIState>)) => {
    // 同步写模块 store：定位会让宿主同一事件内切页/卸载本实例，不能只依赖 setState updater 的副作用。
    const existing = readSellingPointLibraryUIState(scopeKey);
    const resolved = typeof patch === 'function' ? patch(existing) : patch;
    const next = { ...existing, ...resolved };
    patchSellingPointLibraryUIState(scopeKey, next);
    setUi(next);
  }, [scopeKey]);

  const emitChanged = useCallback(() => {
    if (typeof window === 'undefined') return;
    suppressOwnChangeRef.current = true;
    window.dispatchEvent(new Event('live-mixcut:selling-points-changed'));
    window.setTimeout(() => { suppressOwnChangeRef.current = false; }, 0);
  }, []);

  const load = useCallback(async (libraryId?: string, signal?: AbortSignal) => {
    const effectiveLibraryId = libraryId ?? selectedLibraryRef.current;
    const seq = ++loadSeq.current;
    const query = effectiveLibraryId
      ? `${viewUrl}&libraryId=${encodeURIComponent(effectiveLibraryId)}` : viewUrl;
    const next = await readJson<SellingPointsPanelView>(await fetch(query, { cache: 'no-store', signal }));
    if (!signal?.aborted && seq === loadSeq.current) {
      setView(next);
      setLoadError('');
      setLoading(false);
    }
    return next;
  }, [viewUrl]);

  // 初始/模型/provider 变化或详情页源变化：重新读取最新当前版本（与原 SellingPointPanel 行为一致）。
  /* eslint-disable react-hooks/set-state-in-effect -- 来源指纹变化时重置版本选择并进入加载态 */
  useEffect(() => {
    const controller = new AbortController();
    selectedLibraryRef.current = '';
    setSelectedLibraryId('');
    setExtractionError('');
    setLoading(true);
    void load('', controller.signal).catch(err => {
      if (controller.signal.aborted) return;
      setLoading(false);
      setLoadError(err instanceof Error ? err.message : '读取卖点库失败');
      setError(err instanceof Error ? err.message : '读取卖点库失败');
    });
    return () => controller.abort();
  }, [load, sourceFingerprint]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // 同任务的另一个卖点库实例（第一步与第二步）或 05 准备进度改变了版本/勾选后，重新读取当前版本。
  useEffect(() => {
    const onExternalChange = (): void => {
      if (suppressOwnChangeRef.current) return;
      void load().catch(() => {});
    };
    window.addEventListener('live-mixcut:selling-points-changed', onExternalChange);
    return () => window.removeEventListener('live-mixcut:selling-points-changed', onExternalChange);
  }, [load]);

  // 重新进入该页签/步骤/受控面板时补读一次当前版本：另一页签刚提取、勾选或切换版本后不能沿用旧视图。
  const wasActive = useRef(active);
  useEffect(() => {
    const previous = wasActive.current;
    wasActive.current = active;
    if (!active || previous) return;
    const timer = window.setTimeout(() => { void load().catch(() => {}); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, load]);

  const library = view?.library ?? null;
  const summary: ViralSellingPointSummary | null = view?.summary ?? null;
  const points: ViralSellingPointView[] = useMemo(() => view?.points ?? [], [view?.points]);
  const images = view?.images ?? [];
  const libraries: ViralSellingPointLibraryView[] = view?.libraries ?? [];
  const revision = view?.revision ?? 0;
  const latestLibraryId = libraries[0]?.id ?? null;
  const viewingLatest = !library || latestLibraryId === library.id;
  const run: ViralExtractRunView | null = view?.run ?? null;
  const running = run?.state === 'running';
  const resumeAvailable = Boolean(view?.resume.available && view.resume.runId);
  const pagesChanged = Boolean(sourceFingerprint && library?.report?.sourceFingerprint
    && library.report.sourceFingerprint !== sourceFingerprint);
  const busy = extracting || stopping || savingChecks || switchingVersion;

  // 05/提取进行中锁住「AI 模型」；卸载时放开。
  useEffect(() => {
    onModelLockRef.current?.('selling-points', Boolean(running || extracting || comparing));
  }, [running, extracting, comparing]);
  useEffect(() => () => onModelLockRef.current?.('selling-points', false), []);

  const correctedRevisionMax = Math.max(0, ...Object.values(correctedAtRevision));
  const comparisonKey = view?.library
    ? `${view.library.id}|${ui.platform}|${materialRevision}|${correctedRevisionMax}|${comparisonReload}` : '';

  // 当前版本/平台/素材修订变化时重新读取 04 确定性对照；读取完成前不沿用旧版本对照。
  useEffect(() => {
    if (!batchId || !view?.library) return;
    const key = comparisonKey;
    const controller = new AbortController();
    const params = new URLSearchParams({ projectId, batchId, libraryId: view.library.id });
    if (ui.platform) params.set('platform', ui.platform);
    void fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, { cache: 'no-store', signal: controller.signal })
      .then(readJson<ComparisonPanelView>)
      .then(next => {
        if (controller.signal.aborted) return;
        setComparison(next);
        setComparisonErrorState(null);
        setComparisonSettledKey(key);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setComparisonErrorState({ key, message: err instanceof Error ? err.message : '读取对照结果失败' });
        setComparisonSettledKey(key);
      });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, batchId, view?.library?.id, ui.platform, materialRevision, correctedRevisionMax, comparisonReload]);

  const comparisonLoading = Boolean(view?.library) && comparisonSettledKey !== comparisonKey;
  const comparisonLoadError = comparisonSettledKey === comparisonKey ? comparisonErrorState?.message ?? '' : '';
  const currentComparison = !comparisonLoading && !comparisonLoadError && comparison
    && comparison.libraryId === (library?.id ?? null) ? comparison : null;
  const comparisonState: 'loading' | 'ready' | 'error' = !view?.library
    ? 'loading' : comparisonLoading ? 'loading' : comparisonLoadError ? 'error' : currentComparison ? 'ready' : 'loading';

  const model: SellingPointLibraryModel = useMemo(() => buildSellingPointLibraryModel({
    points, summary,
    comparison: currentComparison?.sellingPointComparison ?? null,
    comparisonState,
    comparisonError: comparisonLoadError || undefined,
    filter: ui.filter,
    search: ui.search,
  }), [points, summary, currentComparison?.sellingPointComparison, comparisonState, comparisonLoadError, ui.filter, ui.search]);

  const expandedThemeSet = useMemo(() => new Set(ui.expandedThemes), [ui.expandedThemes]);
  const batchScopes = useMemo(() => resolveSellingPointBatchScope(model, expandedThemeSet), [model, expandedThemeSet]);

  // -------------------------------------------------------------------------
  // 勾选保存：乐观更新 → 失败回滚 + 错误 + 可重试；只 PATCH 当前最新版本 facts。
  async function applyChecks(rawChecks: Array<{ pointId: string; checked: boolean }>, scope: string,
    scopeDescription: string, retry = false): Promise<boolean> {
    if (!view?.library || savingChecks || readOnly || !viewingLatest || running || extracting) return false;
    const beforeView = view;
    const libraryId = view.library.id;
    const expectedRevision = view.revision;
    const currentById = new Map(view.points.map(point => [point.id, point.checked]));
    const desired = new Map<string, boolean>();
    for (const check of rawChecks) {
      if (!currentById.has(check.pointId)) continue;
      if (currentById.get(check.pointId) !== check.checked) desired.set(check.pointId, check.checked);
    }
    if (desired.size === 0) {
      if (retry) { setSaveError(''); setPendingRetry(null); }
      return true;
    }
    const checks = [...desired].map(([pointId, checked]) => ({ pointId, checked }));
    setSavingChecks(true);
    setSavingPointIds(checks.map(check => check.pointId));
    setSaveError('');
    setView(previous => previous && previous.library?.id === libraryId ? {
      ...previous,
      points: previous.points.map(point => desired.has(point.id)
        ? { ...point, checked: desired.get(point.id) === true } : point),
    } : previous);
    try {
      const next = await readJson<SellingPointsPanelView>(await fetch(url, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'checks', libraryId, expectedRevision, checks,
          ...(aiModelId ? { providerId: aiModelId } : {}),
        }),
      }));
      setView(next);
      setPendingRetry(null);
      setSaveError('');
      const impact = computeLibraryImpact({
        projectId, batchId, beforeView, afterView: next, checks, scope, scopeDescription,
        comparison: currentComparison?.sellingPointComparison ?? null,
      });
      setRecentImpact(impact);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('live-mixcut:selling-point-checks-saved', { detail: impact }));
      }
      emitChanged();
      try { await onChecksSavedRef.current?.(impact); } catch { /* 宿主回调失败不回滚已保存的勾选 */ }
      return true;
    } catch (err) {
      // 回滚乐观显示，沿用/重载服务端真实勾选；保留重试意图，不假装保存成功。
      setView(beforeView);
      const message = err instanceof Error ? err.message : '勾选保存失败，请重试';
      setSaveError(message);
      setPendingRetry({ checks, scope: scope, scopeDescription });
      void load(libraryId).catch(() => {});
      return false;
    } finally {
      setSavingChecks(false);
      setSavingPointIds([]);
    }
  }

  const setFactChecked = useCallback(async (factId: string, checked: boolean): Promise<boolean> => {
    const fact = view?.points.find(point => point.id === factId);
    return applyChecks([{ pointId: factId, checked }], `单条事实：${fact?.title ?? factId}`,
      '仅切换该条事实的勾选');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, savingChecks, readOnly, viewingLatest, running, extracting, aiModelId, currentComparison, emitChanged]);

  const setFactsChecked = useCallback(async (factIds: string[], checked: boolean, scope: string,
    scopeDescription: string): Promise<boolean> => applyChecks(
    [...new Set(factIds)].map(pointId => ({ pointId, checked })), scope, scopeDescription),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [view, savingChecks, readOnly, viewingLatest, running, extracting, aiModelId, currentComparison, emitChanged]);

  const setThemeChecked = useCallback(async (themeId: string, checked: boolean): Promise<boolean> => {
    const row = model.themes.find(theme => theme.themeId === themeId);
    if (!row) return false;
    return applyChecks(row.facts.map(fact => ({ pointId: fact.factId, checked })),
      `主题：${row.title}`, `只改该主题的 ${row.facts.length} 项事实勾选`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, view, savingChecks, readOnly, viewingLatest, running, extracting, aiModelId, currentComparison, emitChanged]);

  const setScopeChecked = useCallback(async (scope: SellingPointBatchScope, checked: boolean): Promise<boolean> => {
    const resolved = batchScopes[scope];
    return applyChecks(resolved.factIds.map(pointId => ({ pointId, checked })),
      `批量：${resolved.label}`, resolved.description);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchScopes, view, savingChecks, readOnly, viewingLatest, running, extracting, aiModelId, currentComparison, emitChanged]);

  const retrySave = useCallback(async (): Promise<boolean> => {
    if (!pendingRetry) return false;
    return applyChecks(pendingRetry.checks, pendingRetry.scope, pendingRetry.scopeDescription, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRetry, view, savingChecks, readOnly, viewingLatest, running, extracting, aiModelId, currentComparison, emitChanged]);

  async function switchVersion(libraryId: string): Promise<void> {
    if (switchingVersion || busy) return;
    const previous = selectedLibraryRef.current;
    selectedLibraryRef.current = libraryId;
    setSelectedLibraryId(libraryId);
    setSwitchingVersion(true);
    setError('');
    try {
      await load(libraryId || undefined);
      setComparisonError('');
      setComparisonMessage('');
    } catch (err) {
      selectedLibraryRef.current = previous;
      setSelectedLibraryId(previous);
      setError(err instanceof Error ? err.message : '读取版本失败');
    } finally {
      setSwitchingVersion(false);
    }
  }

  // -------------------------------------------------------------------------
  // 提取运行（工单 02/05/06 兼容）：开始/继续、停止、轻量进度轮询。
  const extractionDisabled = Boolean(busy || extracting || readOnly || !aiModelId || !images.length
    || !viewingLatest || (view ? view.sourceFingerprint !== sourceFingerprint : true));

  async function startExtraction(mode: 'fresh' | 'resume'): Promise<void> {
    if (!view || busy || extracting || readOnly || running || !aiModelId) return;
    if (mode === 'resume' && (!view.resume.available || !view.resume.runId)) return;
    setExtracting(true);
    setExtractionError('');
    setComparisonError('');
    setComparisonMessage('');
    try {
      const next = await readJson<SellingPointsPanelView>(await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedRevision: view.revision, providerId: aiModelId, batchId,
          intent: mode === 'resume' ? { mode: 'resume', runId: view.resume.runId } : { mode: 'fresh' },
        }),
      }));
      setView(next);
      selectedLibraryRef.current = '';
      setSelectedLibraryId('');
      emitChanged();
      setComparisonMessage(next.comparison?.state === 'completed' ? next.comparison.message : '');
    } catch (err) {
      setExtractionError(err instanceof Error ? err.message : '提取失败');
      await load().catch(() => {});
    } finally {
      setExtracting(false);
    }
  }

  async function stopExtraction(): Promise<void> {
    if (!view?.run || stopping) return;
    setStopping(true);
    setExtractionError('');
    try {
      const next = await readJson<SellingPointsPanelView>(await fetch(url, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', runId: view.run.id, expectedRevision: view.revision, providerId: aiModelId }),
      }));
      setView(next);
      emitChanged();
      await load().catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败，请重试');
    } finally {
      setStopping(false);
    }
  }

  // 运行中轻量轮询：只 GET；停止/轮询不改变筛选、焦点或滚动。
  useEffect(() => {
    if (!running && !extracting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (): Promise<void> => {
      try {
        const progress = await readJson<{ revision: number; run: ViralExtractRunView | null }>(
          await fetch(`${url}&progress=1`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (progress.run?.state === 'running') {
          setView(current => current ? { ...current, run: progress.run } : current);
        } else if (extracting && progress.run?.state === 'completed') {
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

  // -------------------------------------------------------------------------
  // 旧兼容对照动作（legacy 库：无摘要仍可走旧路径重新对照与口播修正）。
  async function runComparison(): Promise<void> {
    if (!view?.library || !aiModelId || comparing || readOnly) return;
    const requestKey = comparisonKey;
    setComparing(true);
    setComparisonError('');
    setComparisonMessage('');
    try {
      const params = new URLSearchParams({ projectId });
      const next = await readJson<ComparisonPanelView>(await fetch(`/api/live-mixcut/viral/comparisons?${params.toString()}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, libraryId: view.library.id, providerId: aiModelId }),
      }));
      setComparison(current => current && (current.libraryId !== next.libraryId || current.materialRevision > next.materialRevision)
        ? current : next);
      setComparisonErrorState(null);
      setComparisonSettledKey(requestKey);
      if (next.state === 'failed') setComparisonError(next.message || '对照失败，请重试');
      else setComparisonMessage(next.message || '');
    } catch (err) {
      setComparisonError(err instanceof Error ? err.message : '对照失败，请重试');
    } finally {
      setComparing(false);
    }
  }

  async function correctVoiceTake(take: ViralVoiceTakeView): Promise<void> {
    const query = new URLSearchParams({ projectId });
    const response = await fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-details?${query}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: take.assetId, voiceOver: { value: false, expectedRevision: take.detailsRevision } }),
    });
    if (response.status === 409) setComparisonReload(value => value + 1);
    const { revision: savedRevision } = await readJson<FormulaMaterialDetailsSaveResult>(response);
    setCorrectedAtRevision(current => ({ ...current, [take.assetId]: savedRevision }));
    try {
      await onMaterialChangedRef.current?.();
    } catch {
      setComparisonError('镜头类型已保存。写脚本资料刷新失败，请刷新页面。');
    }
  }

  const voiceGroups = currentComparison?.voiceLineGroups.flatMap(group => {
    const takes = group.takes.filter(take =>
      (correctedAtRevision[take.assetId] ?? 0) <= currentComparison.materialRevision);
    return takes.length ? [{ ...group, takes }] : [];
  });

  const failure = extractionError || (view?.run?.state === 'failed' ? view.run.message || '未能提取卖点，请重试。' : '');
  const canRetrySave = Boolean(pendingRetry && saveError);

  const setFilter = useCallback((filter: SellingPointLibraryFilter) => updateUI({ filter }), [updateUI]);
  const setSearch = useCallback((search: string) => updateUI({ search }), [updateUI]);
  const setPlatform = useCallback((next: ViralPlatform | '') => updateUI({ platform: next }), [updateUI]);
  const setBatchScope = useCallback((batchScope: SellingPointBatchScope) => updateUI({ batchScope }), [updateUI]);
  const toggleThemeExpanded = useCallback((themeId: string) => updateUI(current => ({
    expandedThemes: current.expandedThemes.includes(themeId)
      ? current.expandedThemes.filter(id => id !== themeId) : [...current.expandedThemes, themeId],
  })), [updateUI]);
  const toggleFactExpanded = useCallback((factId: string) => updateUI(current => ({
    expandedFacts: current.expandedFacts.includes(factId)
      ? current.expandedFacts.filter(id => id !== factId) : [...current.expandedFacts, factId],
  })), [updateUI]);
  const toggleRequirementExpanded = useCallback((requirementId: string) => updateUI(current => ({
    expandedRequirements: current.expandedRequirements.includes(requirementId)
      ? current.expandedRequirements.filter(id => id !== requirementId) : [...current.expandedRequirements, requirementId],
  })), [updateUI]);
  const toggleFactDetails = useCallback((factId: string) => updateUI(current => ({
    openDetailsFacts: current.openDetailsFacts.includes(factId)
      ? current.openDetailsFacts.filter(id => id !== factId) : [...current.openDetailsFacts, factId],
  })), [updateUI]);
  const toggleEvidenceFact = useCallback((factId: string | null) => updateUI(current => ({
    evidenceFactId: current.evidenceFactId === factId ? null : factId,
  })), [updateUI]);
  const toggleLegacyExpanded = useCallback((pointId: string) => updateUI(current => ({
    legacyExpandedPoints: current.legacyExpandedPoints.includes(pointId)
      ? current.legacyExpandedPoints.filter(id => id !== pointId) : [...current.legacyExpandedPoints, pointId],
  })), [updateUI]);
  const toggleLegacyOpen = useCallback((pointId: string) => updateUI(current => ({
    legacyOpenPoints: current.legacyOpenPoints.includes(pointId)
      ? current.legacyOpenPoints.filter(id => id !== pointId) : [...current.legacyOpenPoints, pointId],
  })), [updateUI]);
  const setLegacyExpanded = useCallback((pointIds: string[]) => updateUI({ legacyExpandedPoints: pointIds }), [updateUI]);
  const setLegacyEvidencePoint = useCallback((pointId: string | null) => updateUI(current => ({
    legacyEvidencePointId: current.legacyEvidencePointId === pointId ? null : pointId,
  })), [updateUI]);

  return {
    // scope/store
    projectId, batchId, aiModelId, readOnly, scopeKey, ui, updateUI,
    reload: () => load(),
    // data
    view, library, summary, points, images, libraries, revision, latestLibraryId, viewingLatest,
    selectedLibraryId: selectedLibraryId || library?.id || '',
    run, running, resumeAvailable, pagesChanged,
    loading, loadError, error, setError, clearError: () => setError(''),
    extractionError, extracting, stopping, failure, extractionDisabled,
    busy, switchingVersion,
    // comparison
    comparison: currentComparison, comparisonLoading, comparisonLoadError, comparisonState,
    comparing, comparisonError, comparisonMessage, voiceGroups,
    runComparison, correctVoiceTake,
    switchVersion,
    // extraction
    startExtraction, stopExtraction, sourceFingerprint, setSourceFingerprint,
    // checks
    savingChecks, savingPointIds, saveError, pendingRetry, canRetrySave, retrySave, recentImpact,
    setFactChecked, setFactsChecked, setThemeChecked, setScopeChecked,
    applyChecks,
    // UI state
    setFilter, setSearch, setPlatform, setBatchScope,
    toggleThemeExpanded, toggleFactExpanded, toggleRequirementExpanded, toggleFactDetails,
    toggleEvidenceFact, toggleLegacyExpanded, toggleLegacyOpen, setLegacyExpanded, setLegacyEvidencePoint,
    // derived model (summary mode) / batch scopes
    model, batchScopes,
  };
}

export type SellingPointLibraryController = ReturnType<typeof useSellingPointLibrary>;
export type SellingPointLibraryThemeModel = SellingPointLibraryThemeRow;
