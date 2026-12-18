/**
 * 共享卖点库视图的纯计算模型（工单 07）。
 *
 * 只把已读出的卖点库版本（02 摘要 + 事实勾选）与 04 确定性对照（`sellingPointComparison`）
 * 合成界面行；不发请求、不写库、不猜测语义。旧库无摘要时返回 `mode: 'legacy'`，由界面沿用
 * 旧卖点行渲染，绝不伪造六种对照状态。
 *
 * 这里只做类型导入，不把服务端模块（node:crypto 等）带进浏览器包。
 */
import type { ViralSellingPointSummary, ViralSellingPointTheme } from '@/lib/live-mixcut/viral/selling-point-summary';
import type { ViralSellingPointView } from '@/lib/live-mixcut/viral/selling-points';
import type {
  ViralSellingPointComparisonCounts, ViralSellingPointComparisonStatus, ViralSellingPointComparisonView,
  ViralSellingPointEvidenceAssessmentItem, ViralSellingPointRequirementComparison,
  ViralSellingPointRequirementComparisonStatus, ViralSellingPointThemeComparison,
} from '@/lib/live-mixcut/viral/selling-point-comparison';

export type SellingPointLibraryStatus = ViralSellingPointComparisonStatus;
export type SellingPointLibraryFilter = 'all' | SellingPointLibraryStatus;
export type SellingPointBatchScope = 'core' | 'filtered' | 'expanded' | 'info_only';
export type SellingPointRequirementStatus = ViralSellingPointRequirementComparisonStatus;

export const LIBRARY_STATUS_LABELS: Readonly<Record<SellingPointLibraryStatus, string>> = {
  pending: '待对照',
  matched: '有镜头',
  partial: '部分匹配',
  uncertain: '待确认',
  missing: '缺镜',
  info_only: '仅资料',
};

export const LIBRARY_REQUIREMENT_STATUS_LABELS: Readonly<Record<SellingPointRequirementStatus, string>> = {
  pending: '待对照',
  matched: '已命中',
  uncertain: '待确认',
  missing: '缺镜',
};

/** 六种对照状态 + 全部；顺序固定，计数由主题行实时算出。 */
export const LIBRARY_FILTER_OPTIONS: ReadonlyArray<{ value: SellingPointLibraryFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待对照' },
  { value: 'matched', label: '有镜头' },
  { value: 'partial', label: '部分匹配' },
  { value: 'uncertain', label: '待确认' },
  { value: 'missing', label: '缺镜' },
  { value: 'info_only', label: '仅资料' },
];

export const LIBRARY_BATCH_SCOPES: ReadonlyArray<{ value: SellingPointBatchScope; label: string }> = [
  { value: 'core', label: '全部核心卖点' },
  { value: 'filtered', label: '当前筛选结果' },
  { value: 'expanded', label: '已展开核心主题' },
  { value: 'info_only', label: '仅资料' },
];

export interface SellingPointLibraryFactRow {
  factId: string;
  title: string;
  checked: boolean;
  fact: ViralSellingPointView;
}

export interface SellingPointLibraryThemeRow {
  themeId: string;
  ordinal: number;
  title: string;
  detail: string;
  themeKind: 'core' | 'info_only';
  status: SellingPointLibraryStatus;
  statusLabel: string;
  factIds: string[];
  facts: SellingPointLibraryFactRow[];
  checkedCount: number;
  totalCount: number;
  selection: 'all' | 'some' | 'none';
  requirements: ViralSellingPointRequirementComparison[];
  candidates: ViralSellingPointEvidenceAssessmentItem[];
  candidateMaterialCount: number;
  reviewCandidates: ViralSellingPointEvidenceAssessmentItem[];
  rejected: ViralSellingPointEvidenceAssessmentItem[];
  matchedRequirementIds: string[];
  uncertainRequirementIds: string[];
  missingRequirementIds: string[];
  reasons: string[];
}

export interface SellingPointLibraryModelCounts {
  themes: ViralSellingPointComparisonCounts['themes'];
  requirements: ViralSellingPointComparisonCounts['requirements'];
  materials: ViralSellingPointComparisonCounts['materials'];
}

export interface SellingPointLibraryModel {
  mode: 'summary' | 'legacy' | 'empty';
  /** 六态是否来自已读取完成的 04 对照（targeted/info_only 且状态已拿到）。 */
  comparisonReady: boolean;
  comparisonState: 'loading' | 'ready' | 'error';
  comparisonMode: ViralSellingPointComparisonView['mode'] | null;
  comparisonStatus: ViralSellingPointComparisonView['status'] | null;
  themes: SellingPointLibraryThemeRow[];
  coreThemes: SellingPointLibraryThemeRow[];
  infoOnlyThemes: SellingPointLibraryThemeRow[];
  visibleThemes: SellingPointLibraryThemeRow[];
  visibleCoreThemes: SellingPointLibraryThemeRow[];
  visibleInfoOnlyThemes: SellingPointLibraryThemeRow[];
  counts: SellingPointLibraryModelCounts;
  filterCounts: Record<SellingPointLibraryFilter, number>;
  pendingReasons: string[];
  scopeNote: string;
  scopePlatform: string | null;
  /** 批量全选核心卖点的范围：只含核心主题下的事实，不含仅资料与不可选。 */
  coreFactIds: string[];
  infoOnlyFactIds: string[];
  selectableFactIds: Set<string>;
  checkedFactCount: number;
  totalFactCount: number;
  allCoreSelected: boolean;
}

export interface BuildSellingPointLibraryModelInput {
  points: readonly ViralSellingPointView[];
  summary: ViralSellingPointSummary | null;
  comparison: ViralSellingPointComparisonView | null;
  comparisonState: 'loading' | 'ready' | 'error';
  comparisonError?: string;
  filter?: SellingPointLibraryFilter;
  search?: string;
}

function emptyCounts(): SellingPointLibraryModelCounts {
  return {
    themes: { total: 0, visible: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, pending: 0, infoOnly: 0 },
    requirements: { total: 0, visible: 0, matched: 0, uncertain: 0, missing: 0, pending: 0 },
    materials: { eligible: 0, withCurrentEvidence: 0, pending: 0, requirementCandidateCount: 0, distinctCandidateMaterials: 0 },
  };
}

function requirementStatus(status: ViralSellingPointRequirementComparisonStatus | string): SellingPointRequirementStatus {
  return status === 'matched' || status === 'uncertain' || status === 'missing' ? status : 'pending';
}

function themeStatus(status: ViralSellingPointComparisonStatus | string | undefined): SellingPointLibraryStatus {
  if (status === 'matched' || status === 'partial' || status === 'uncertain' || status === 'missing' || status === 'info_only') {
    return status;
  }
  return 'pending';
}

function pendingReasonOf(state: 'loading' | 'ready' | 'error', error?: string): string[] {
  if (state === 'error') return [`对照结果读取失败${error ? `：${error}` : ''}；对照未完成，恢复后重试或刷新`];
  if (state === 'loading') return ['正在读取卖点对照结果；读取完成前显示待对照，不提前标缺镜或完成'];
  return ['对照尚未完成，完成后再判断缺镜与覆盖'];
}

function pendingRequirement(theme: ViralSellingPointTheme, requirement: ViralSellingPointTheme['visibleRequirements'][number],
  reasons: string[]): ViralSellingPointRequirementComparison {
  return {
    requirementId: requirement.id,
    themeId: theme.id,
    themeTitle: theme.title,
    text: requirement.text,
    factIds: [...requirement.factIds],
    status: 'pending',
    statusLabel: LIBRARY_REQUIREMENT_STATUS_LABELS.pending,
    candidateCount: 0,
    reviewCount: 0,
    rejectedCount: 0,
    candidates: [],
    reviewCandidates: [],
    rejected: [],
    reasons: [...reasons],
  };
}

function matchThemeSearch(theme: SellingPointLibraryThemeRow, query: string): boolean {
  if (!query) return true;
  const haystack = [
    theme.title, theme.detail,
    ...theme.facts.flatMap(fact => [fact.title, fact.fact.detail, fact.fact.factText, fact.fact.evidence]),
    ...theme.requirements.flatMap(requirement => [requirement.text]),
  ].join('\n').toLocaleLowerCase();
  return haystack.includes(query);
}

/**
 * 把当前卖点库版本 + 对照合成可渲染模型。
 * comparisonState = loading/error 时：非仅资料主题统一显示待对照并带原因，不伪造有镜头/缺镜。
 */
export function buildSellingPointLibraryModel(input: BuildSellingPointLibraryModelInput): SellingPointLibraryModel {
  const { points, summary, comparison, comparisonState } = input;
  const filter: SellingPointLibraryFilter = input.filter ?? 'all';
  const search = (input.search ?? '').trim().toLocaleLowerCase();
  if (!summary) {
    const counts = emptyCounts();
    counts.themes.total = 0;
    counts.materials.eligible = comparison?.counts.materials.eligible ?? 0;
    return {
      mode: points.length > 0 ? 'legacy' : 'empty',
      comparisonReady: false,
      comparisonState,
      comparisonMode: comparison?.mode ?? null,
      comparisonStatus: comparison?.status ?? null,
      themes: [], coreThemes: [], infoOnlyThemes: [], visibleThemes: [], visibleCoreThemes: [], visibleInfoOnlyThemes: [],
      counts,
      filterCounts: { all: 0, pending: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, info_only: 0 },
      pendingReasons: [],
      scopeNote: '当前版本是旧格式（没有归纳摘要与可见画面要求），不生成六种对照状态；仍可浏览事实并勾选。',
      scopePlatform: comparison?.scope.platform ?? null,
      coreFactIds: [], infoOnlyFactIds: [], selectableFactIds: new Set(), checkedFactCount: 0, totalFactCount: 0,
      allCoreSelected: false,
    };
  }

  const comparisonReady = comparisonState === 'ready' && Boolean(comparison)
    && (comparison!.mode === 'targeted' || comparison!.mode === 'info_only');
  const comparisonThemeById = new Map<string, ViralSellingPointThemeComparison>(
    (comparisonReady ? comparison!.themes : []).map(theme => [theme.themeId, theme]));
  const pointById = new Map(points.map(point => [point.id, point]));
  const fallbackReasons = pendingReasonOf(comparisonState, input.comparisonError);
  const pendingReasons = comparisonReady && comparison
    ? [...comparison.pendingReasons]
    : fallbackReasons;

  const themes: SellingPointLibraryThemeRow[] = summary.themes.map(theme => {
    const compared = comparisonThemeById.get(theme.id) ?? null;
    const facts: SellingPointLibraryFactRow[] = theme.factIds
      .map(factId => pointById.get(factId))
      .filter((fact): fact is ViralSellingPointView => Boolean(fact))
      .map(fact => ({ factId: fact.id, title: fact.title, checked: fact.checked, fact }));
    const checkedCount = facts.filter(fact => fact.checked).length;
    const totalCount = facts.length;
    const selection: SellingPointLibraryThemeRow['selection'] = totalCount > 0 && checkedCount === totalCount
      ? 'all' : checkedCount === 0 ? 'none' : 'some';
    const kind: SellingPointLibraryThemeRow['themeKind'] = theme.kind === 'info_only' ? 'info_only' : 'core';
    let status: SellingPointLibraryStatus;
    let reasons: string[];
    if (comparisonReady && compared) {
      status = themeStatus(compared.status);
      reasons = [...compared.reasons];
    } else if (comparisonState === 'ready' && comparison && comparison.mode === 'info_only') {
      status = 'info_only';
      reasons = ['仅资料：只作文字依据，不要求实拍验证，不进入画面覆盖率或缺镜分母'];
    } else if (kind === 'info_only') {
      status = 'info_only';
      reasons = ['仅资料：只作文字依据，不要求实拍验证，不进入画面覆盖率或缺镜分母'];
    } else {
      status = 'pending';
      reasons = [...fallbackReasons];
    }
    const requirements = compared
      ? compared.requirements.map(requirement => ({ ...requirement, factIds: [...requirement.factIds],
        reasons: [...requirement.reasons] }))
      : kind === 'info_only'
        ? []
        : theme.visibleRequirements.map(requirement => pendingRequirement(theme, requirement, reasons));
    return {
      themeId: theme.id,
      ordinal: theme.ordinal,
      title: theme.title,
      detail: theme.detail,
      themeKind: kind,
      status,
      statusLabel: compared?.statusLabel ?? (status === 'info_only' ? LIBRARY_STATUS_LABELS.info_only : LIBRARY_STATUS_LABELS[status]),
      factIds: [...theme.factIds],
      facts,
      checkedCount,
      totalCount,
      selection,
      requirements,
      candidates: compared ? compared.candidates.map(candidate => ({ ...candidate })) : [],
      candidateMaterialCount: compared?.candidateMaterialCount ?? 0,
      reviewCandidates: compared ? compared.reviewCandidates.map(candidate => ({ ...candidate })) : [],
      rejected: compared ? compared.rejected.map(candidate => ({ ...candidate })) : [],
      matchedRequirementIds: compared ? [...compared.matchedRequirementIds] : [],
      uncertainRequirementIds: compared ? [...compared.uncertainRequirementIds] : [],
      missingRequirementIds: compared ? [...compared.missingRequirementIds] : [],
      reasons,
    };
  });

  const coreThemes = themes.filter(theme => theme.themeKind === 'core');
  const infoOnlyThemes = themes.filter(theme => theme.themeKind === 'info_only');
  const matchesFilter = (theme: SellingPointLibraryThemeRow): boolean => {
    if (filter !== 'all' && theme.status !== filter) return false;
    return matchThemeSearch(theme, search);
  };
  const visibleThemes = themes.filter(matchesFilter);
  const visibleCoreThemes = visibleThemes.filter(theme => theme.themeKind === 'core');
  const visibleInfoOnlyThemes = visibleThemes.filter(theme => theme.themeKind === 'info_only');

  const counts = emptyCounts();
  counts.themes.total = themes.length;
  counts.themes.infoOnly = infoOnlyThemes.length;
  for (const theme of coreThemes) {
    if (theme.requirements.length > 0) counts.themes.visible += 1;
    if (theme.status === 'matched') counts.themes.matched += 1;
    else if (theme.status === 'partial') counts.themes.partial += 1;
    else if (theme.status === 'uncertain') counts.themes.uncertain += 1;
    else if (theme.status === 'missing') counts.themes.missing += 1;
    else if (theme.status === 'pending') counts.themes.pending += 1;
    else counts.themes.infoOnly += 1;
  }
  for (const theme of themes) {
    for (const requirement of theme.requirements) {
      counts.requirements.total += 1;
      counts.requirements.visible += 1;
      const status = requirementStatus(requirement.status);
      if (status === 'matched') counts.requirements.matched += 1;
      else if (status === 'uncertain') counts.requirements.uncertain += 1;
      else if (status === 'missing') counts.requirements.missing += 1;
      else counts.requirements.pending += 1;
    }
  }
  if (comparisonReady && comparison) counts.materials = { ...comparison.counts.materials };

  const filterCounts: Record<SellingPointLibraryFilter, number> = {
    all: themes.length, pending: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, info_only: 0,
  };
  for (const theme of themes) filterCounts[theme.status] += 1;

  const coreFactIds = coreThemes.flatMap(theme => theme.facts.map(fact => fact.factId));
  const infoOnlyFactIds = infoOnlyThemes.flatMap(theme => theme.facts.map(fact => fact.factId));
  const selectableFactIds = new Set(themes.flatMap(theme => theme.facts.map(fact => fact.factId)));
  const checkedFactCount = points.filter(point => point.checked).length;
  const allCoreSelected = coreFactIds.length > 0 && coreFactIds.every(factId => pointById.get(factId)?.checked === true);

  let scopeNote: string;
  if (comparisonReady && comparison) scopeNote = comparison.scope.scopeNote;
  else if (comparisonState === 'error') scopeNote = `对照结果读取失败${input.comparisonError ? `：${input.comparisonError}` : ''}；未完成前统一按待对照显示，不提前标缺镜或完成。`;
  else if (comparisonState === 'loading') scopeNote = '正在读取卖点对照结果；读取完成前按待对照显示，不提前标缺镜或完成。';
  else scopeNote = '对照尚未完成；完成前按待对照显示，不提前标缺镜或完成。';
  if (comparisonReady && comparison) {
    scopeNote += ` 候选素材去重后 ${counts.materials.distinctCandidateMaterials} 段`
      + `（要求×素材候选 ${counts.materials.requirementCandidateCount} 项；仅资料 ${counts.themes.infoOnly} 个主题不计入分母）。`;
  }

  return {
    mode: 'summary',
    comparisonReady,
    comparisonState,
    comparisonMode: comparison?.mode ?? null,
    comparisonStatus: comparison?.status ?? null,
    themes,
    coreThemes,
    infoOnlyThemes,
    visibleThemes,
    visibleCoreThemes,
    visibleInfoOnlyThemes,
    counts,
    filterCounts,
    pendingReasons,
    scopeNote,
    scopePlatform: comparison?.scope.platform ?? null,
    coreFactIds,
    infoOnlyFactIds,
    selectableFactIds,
    checkedFactCount,
    totalFactCount: points.length,
    allCoreSelected,
  };
}

/** 范围化批量勾选：返回本次会作用的事实 id 与范围说明；核心全选明确排除仅资料。 */
export function resolveSellingPointBatchScope(model: SellingPointLibraryModel, expandedThemeIds: ReadonlySet<string>):
  Record<SellingPointBatchScope, { factIds: string[]; label: string; description: string; includesInfoOnly: boolean }> {
  const factsOf = (rows: SellingPointLibraryThemeRow[]): string[] => [...new Set(rows.flatMap(row => row.facts.map(fact => fact.factId)))];
  const core = factsOf(model.coreThemes);
  const filtered = factsOf(model.visibleThemes);
  const filteredInfoOnly = model.visibleThemes.some(theme => theme.themeKind === 'info_only');
  // 「已展开核心主题」只统计核心主题；仅资料有独立范围（info_only），展开它们不能悄悄混入核心批量。
  const expandedThemes = model.themes.filter(theme => expandedThemeIds.has(theme.themeId) && theme.themeKind === 'core');
  const expanded = factsOf(expandedThemes);
  const expandedInfoOnlyCount = model.themes.filter(theme => expandedThemeIds.has(theme.themeId) && theme.themeKind === 'info_only').length;
  const infoOnly = factsOf(model.infoOnlyThemes);
  return {
    core: {
      factIds: core,
      label: '全部核心卖点',
      description: `全部核心卖点共 ${core.length} 项事实（排除仅资料 ${model.infoOnlyFactIds.length} 项）`,
      includesInfoOnly: false,
    },
    filtered: {
      factIds: filtered,
      label: '当前筛选结果',
      description: `当前筛选/搜索命中的主题共 ${filtered.length} 项事实${filteredInfoOnly ? '（含仅资料范围）' : ''}`,
      includesInfoOnly: filteredInfoOnly,
    },
    expanded: {
      factIds: expanded,
      label: '已展开核心主题',
      description: `已展开的核心主题共 ${expanded.length} 项事实（排除仅资料 ${model.infoOnlyFactIds.length} 项${expandedInfoOnlyCount > 0 ? `，已展开的仅资料主题 ${expandedInfoOnlyCount} 个不计入` : ''}）`,
      includesInfoOnly: false,
    },
    info_only: {
      factIds: infoOnly,
      label: '仅资料',
      description: `仅资料共 ${infoOnly.length} 项事实（不计入核心卖点全选与画面覆盖率分母）`,
      includesInfoOnly: true,
    },
  };
}
