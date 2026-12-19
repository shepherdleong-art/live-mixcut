'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import type {
  ViralTopicPlanAudienceView, ViralTopicPlanGap, ViralTopicPlanImpact, ViralTopicPlanItemView,
  ViralTopicPlanView, ViralTopicSuggestionRunView,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import SellingPointLibrary from './SellingPointLibrary';
import TopicPlanDetail from './TopicPlanDetail';
import TopicPlanListColumn from './TopicPlanListColumn';
import TopicPlanForm from './TopicPlanForm';
import {
  buildTopicWriteRequest, planningReadyCount, topicPlanReadiness, topicSuggestionAction, topicWritePlanIds,
  type TopicSuggestionAction,
} from './topic-planning-model';
import {
  emptyCustomAudienceDraft, emptyPlanFormDraft, persistPlanningUI, readPlanningUI,
  type CustomAudienceDraft, type PlanFormDraft, type PlanningUIState, type TopicSettingsDraft,
} from './topic-planning-state';
import TopicPlanningSettings, { type PlanningPointOption } from './TopicPlanningSettings';
import {
  installTopicWriteBridgeListener, resolveTopicWriteHandler, type TopicWriteHandler,
} from './topic-write-bridge';
import type { SellingPointLibraryImpact, SellingPointLibraryLocateTarget } from './use-selling-point-library';

type ModelOption = { id: string; name: string; model: string };
type PlanViewModel = ViralTopicPlanView & { models?: ModelOption[] };
type SuggestOutcome = { view: PlanViewModel; run: ViralTopicSuggestionRunView | null; reused: boolean; stale: boolean; started: boolean; message: string | null; models?: ModelOption[] };
type SuggestStatus = {
  revision: number; suggestionRun: ViralTopicSuggestionRunView | null;
  suggestionStale?: boolean; suggestionStaleReasons?: string[];
};
type CancelOutcome = { view: PlanViewModel; cancelled: boolean; run: ViralTopicSuggestionRunView | null; models?: ModelOption[] };
type Impact = ViralTopicPlanImpact;
type MutationOutcome = { view: PlanViewModel; impact: Impact };

class ApiError extends Error {
  status: number;
  code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new ApiError(response.status, typeof body.message === 'string' ? body.message : `操作失败（HTTP ${response.status}）`,
      typeof body.code === 'string' ? body.code : undefined);
  }
  return body as T;
}

function errMsg(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '操作失败，请重试';
}

function jsonHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json' };
}

function settingsDraftOf(settings: ViralTopicPlanView['settings']): TopicSettingsDraft {
  const templateEntryIdsByPlatform: Record<string, string[]> = {};
  for (const platform of VIRAL_PLATFORMS) {
    const ids = settings.templateEntryIdsByPlatform[platform];
    if (ids?.length) templateEntryIdsByPlatform[platform] = [...ids];
  }
  return {
    platformCounts: Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, settings.platformCounts[platform] ?? 0])),
    durations: Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, settings.durations[platform] ?? 30])),
    copies: settings.copies,
    templateEntryIdsByPlatform,
    voiceMode: settings.voiceMode,
  };
}

function canonicalSettingsDraft(draft: TopicSettingsDraft): string {
  return JSON.stringify({
    platformCounts: VIRAL_PLATFORMS.map(platform => Number(draft.platformCounts[platform] ?? 0)),
    durations: VIRAL_PLATFORMS.map(platform => Number(draft.durations[platform] ?? 30)),
    copies: Number(draft.copies),
    templateEntryIdsByPlatform: VIRAL_PLATFORMS.map(platform => [platform, draft.templateEntryIdsByPlatform[platform]?.[0] ?? '']),
    voiceMode: draft.voiceMode,
  });
}

function impactText(impact: Impact | null | undefined): string {
  if (!impact) return '';
  const notes = (impact.notes ?? []).filter(Boolean);
  return notes.length ? ` ${notes.join('；')}` : '';
}

function buildPlanPayload(draft: PlanFormDraft): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    platform: draft.platform,
    scene: draft.scene,
    painPoint: draft.painPoint,
    buyerQuestion: draft.buyerQuestion,
    primaryPointId: draft.primaryPointId,
    auxiliaryPointIds: draft.auxiliaryPointIds.filter(id => id !== draft.primaryPointId),
    selectedFactIds: Array.from(new Set([draft.primaryPointId, ...draft.auxiliaryPointIds].filter(Boolean))),
    howProductSolves: draft.howProductSolves,
    benefit: draft.benefit,
    angle: draft.angle,
    voiceMode: draft.voiceMode,
    templateEntryId: draft.templateEntryId || null,
    uncertainties: draft.uncertaintiesText.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
  };
  if (draft.audienceId === '__new__' || !draft.audienceId) {
    payload.audience = { name: draft.audienceName };
    delete payload.audienceId;
  } else {
    payload.audienceId = draft.audienceId;
    delete payload.audience;
  }
  return payload;
}

export default function TopicPlanningPanel({
  projectId, batchId, readOnly, aiModelId, materialRevision = 0, onLocateMaterial, onOpenMaterials,
  returnNonce = 0, onWriteScripts, points = [],
}: {
  projectId: string;
  batchId: string;
  readOnly: boolean;
  aiModelId: string;
  materialRevision?: number;
  onLocateMaterial?: (target: SellingPointLibraryLocateTarget, source: 'scripts' | 'control') => void;
  onOpenMaterials?: () => void;
  returnNonce?: number;
  onWriteScripts?: TopicWriteHandler;
  points?: readonly PlanningPointOption[];
}) {
  const planUrl = `/api/live-mixcut/viral/topic-plan?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const suggestionsUrl = `/api/live-mixcut/viral/topic-plan/suggestions?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const settingsUrl = `/api/live-mixcut/viral/topic-plan/settings?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const audienceModeUrl = `/api/live-mixcut/viral/topic-plan/audience-mode?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const itemQuery = `?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const audiencesPath = '/api/live-mixcut/viral/topic-plan/audiences';
  const plansPath = '/api/live-mixcut/viral/topic-plan/plans';
  const audiencesUrl = `${audiencesPath}${itemQuery}`;
  const plansUrl = `${plansPath}${itemQuery}`;
  const bulkUrl = `/api/live-mixcut/viral/topic-plan/bulk?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;

  const [view, setView] = useState<PlanViewModel | null>(null);
  const viewRef = useRef<PlanViewModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<TopicSettingsDraft>(() => settingsDraftOf({
    platformCounts: Object.fromEntries(VIRAL_PLATFORMS.map(p => [p, p === VIRAL_PLATFORMS[0] ? 1 : 0])) as Record<ViralPlatform, number>,
    durations: Object.fromEntries(VIRAL_PLATFORMS.map(p => [p, 30])) as Record<ViralPlatform, number>,
    copies: 1, templateEntryIdsByPlatform: {}, voiceMode: 'mixed', audienceMode: 'auto', assignedAudienceIds: [],
  }));
  const draftRef = useRef<TopicSettingsDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [runPoll, setRunPoll] = useState<(ViralTopicSuggestionRunView & { revision?: number }) | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [outcome, setOutcome] = useState<{ kind: 'ok' | 'reused' | 'stale' | 'error'; message: string } | null>(null);
  const [audienceError, setAudienceError] = useState('');
  const [audienceNotice, setAudienceNotice] = useState('');
  const [planFormError, setPlanFormError] = useState('');
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState('');
  const [writeNotice, setWriteNotice] = useState('');
  const [adjustNotice, setAdjustNotice] = useState('');
  const [, setHandlerVersion] = useState(0);
  const [ui, setUi] = useState<PlanningUIState>(() => readPlanningUI(projectId, batchId));
  const uiRef = useRef(ui);
  const loadSeq = useRef(0);
  const latestRevisionRef = useRef<number>(0);

  const panelRef = useRef<HTMLElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const middleListRef = useRef<HTMLUListElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const returnNonceRef = useRef(returnNonce);
  const focusRef = useRef<string>('');
  const returnFocusRef = useRef(false);
  const restoredReadyRef = useRef(false);

  const editable = Boolean(view?.editable) && !readOnly;
  const settingsDirty = Boolean(view)
    && canonicalSettingsDraft(settingsDraft) !== canonicalSettingsDraft(settingsDraftOf(view!.settings));

  const persistSilent = useCallback((patch: Partial<PlanningUIState>) => {
    const next = { ...uiRef.current, ...patch };
    uiRef.current = next;
    persistPlanningUI(projectId, batchId, next);
  }, [projectId, batchId]);

  const updateUI = useCallback((patch: Partial<PlanningUIState>) => {
    const next = { ...uiRef.current, ...patch };
    uiRef.current = next;
    persistPlanningUI(projectId, batchId, next);
    setUi(next);
  }, [projectId, batchId]);

  const focusSoon = useCallback((key: string) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const root = panelRef.current;
        if (!root) return;
        let target: HTMLElement | null = null;
        try { target = root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`); } catch { target = null; }
        target?.focus({ preventScroll: true });
      });
    });
  }, []);

  const applyView = useCallback((next: PlanViewModel, options?: { forceDraft?: boolean }) => {
    const previous = viewRef.current;
    if (previous && next.revision < previous.revision) return;
    const draft = draftRef.current;
    const previousKey = previous ? canonicalSettingsDraft(settingsDraftOf(previous.settings)) : '';
    const currentKey = draft ? canonicalSettingsDraft(draft) : '';
    if (!draft || options?.forceDraft || currentKey === previousKey) {
      const fresh = settingsDraftOf(next.settings);
      draftRef.current = fresh;
      setSettingsDraft(fresh);
    }
    viewRef.current = next;
    latestRevisionRef.current = next.revision;
    setView(next);
    setLoading(false);
    const currentUi = uiRef.current;
    let selected = currentUi.selectedPlanId;
    if (!selected || !next.plans.some(plan => plan.id === selected)) {
      selected = next.plans[0]?.id ?? null;
      if (selected !== currentUi.selectedPlanId) updateUI({ selectedPlanId: selected });
    }
    if (currentUi.editingPlanId && !next.plans.some(plan => plan.id === currentUi.editingPlanId)) {
      const drafts = { ...currentUi.editDrafts };
      delete drafts[currentUi.editingPlanId];
      updateUI({ editingPlanId: null, editDrafts: drafts });
    }
  }, [updateUI]);

  const load = useCallback(async (): Promise<PlanViewModel | null> => {
    const seq = ++loadSeq.current;
    try {
      const next = await apiJson<PlanViewModel>(planUrl);
      if (seq !== loadSeq.current) return null;
      applyView(next);
      setLoadError('');
      return next;
    } catch (error) {
      if (seq === loadSeq.current) {
        setLoadError(errMsg(error));
        setLoading(false);
      }
      return null;
    }
  }, [planUrl, applyView]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // 绑定/解绑写稿入口（工单 10）时刷新按钮状态。
  useEffect(() => installTopicWriteBridgeListener(projectId, batchId, () => setHandlerVersion(value => value + 1)), [projectId, batchId]);

  // 受控「调整卖点」弹窗打开时，即使勾选保存后的重渲染把焦点落到 body，Escape 仍能关闭（焦点由弹窗卸载逻辑归还入口）。
  useEffect(() => {
    if (!ui.adjustOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      updateUI({ adjustOpen: false });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ui.adjustOpen, updateUI]);

  const restoreViewState = useCallback(() => {
    const stored = readPlanningUI(projectId, batchId);
    const scrolls = stored.scrolls;
    if (leftRef.current) leftRef.current.scrollTop = scrolls.left;
    if (middleListRef.current) middleListRef.current.scrollTop = scrolls.middle;
    if (rightRef.current) rightRef.current.scrollTop = scrolls.right;
    if (stored.reopenAdjustOnReturn) {
      updateUI({ reopenAdjustOnReturn: false, adjustOpen: true });
    }
    const shouldFocus = returnFocusRef.current || stored.returnFocusPending;
    if (!shouldFocus) return;
    const key = stored.focusKey;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const root = panelRef.current;
        const target = key && root ? root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`) : null;
        if (target) target.focus({ preventScroll: true });
        returnFocusRef.current = false;
        updateUI({ returnFocusPending: false });
      });
    });
  }, [projectId, batchId, updateUI]);

  useEffect(() => {
    if (!view) return;
    if (returnNonce !== returnNonceRef.current) {
      returnNonceRef.current = returnNonce;
      returnFocusRef.current = true;
      restoreViewState();
      return;
    }
    if (!restoredReadyRef.current) {
      restoredReadyRef.current = true;
      restoreViewState();
    }
  }, [view, returnNonce, restoreViewState]);

  const changeSettingsDraft = useCallback((patch: (current: TopicSettingsDraft) => TopicSettingsDraft) => {
    setSettingsDraft(current => {
      const next = patch(current);
      draftRef.current = next;
      return next;
    });
  }, []);

  const setPlatformCount = useCallback((platform: ViralPlatform, value: number) => {
    changeSettingsDraft(current => ({ ...current, platformCounts: { ...current.platformCounts, [platform]: value } }));
  }, [changeSettingsDraft]);
  const setPlatformDuration = useCallback((platform: ViralPlatform, value: number) => {
    changeSettingsDraft(current => ({ ...current, durations: { ...current.durations, [platform]: value } }));
  }, [changeSettingsDraft]);
  const setCopies = useCallback((value: number) => {
    changeSettingsDraft(current => ({ ...current, copies: value }));
  }, [changeSettingsDraft]);
  const setTemplate = useCallback((platform: ViralPlatform, entryId: string) => {
    changeSettingsDraft(current => {
      const templateEntryIdsByPlatform = { ...current.templateEntryIdsByPlatform };
      if (entryId) templateEntryIdsByPlatform[platform] = [entryId];
      else delete templateEntryIdsByPlatform[platform];
      return { ...current, templateEntryIdsByPlatform };
    });
  }, [changeSettingsDraft]);
  const setVoiceMode = useCallback((mode: 'mixed' | 'narration') => {
    changeSettingsDraft(current => ({ ...current, voiceMode: mode }));
  }, [changeSettingsDraft]);

  const saveSettings = useCallback(async () => {
    const current = viewRef.current;
    const draft = draftRef.current;
    if (!current || !draft || busyAction || !editable) return;
    setBusyAction('settings'); setActionError(''); setNotice(''); setConflict('');
    try {
      const patch = {
        platformCounts: draft.platformCounts,
        durations: draft.durations,
        copies: draft.copies,
        templateEntryIdsByPlatform: draft.templateEntryIdsByPlatform,
        voiceMode: draft.voiceMode,
      };
      const result = await apiJson<MutationOutcome>(settingsUrl, {
        method: 'PATCH', headers: jsonHeaders(),
        body: JSON.stringify({ expectedRevision: current.revision, patch }),
      });
      applyView(result.view, { forceDraft: true });
      const message = `设置已保存。${impactText(result.impact)}`.trim();
      setNotice(message);
    } catch (error) {
      const message = errMsg(error);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
        setActionError(`设置保存冲突：${message}。已重新载入最新视图，你的设置草稿保留；请核对后再次保存。`);
      } else {
        setActionError(`设置未保存：${message}。你的输入保留，可重试。`);
      }
    } finally { setBusyAction(null); }
  }, [settingsUrl, editable, busyAction, applyView, load, setConflict]);

  const runSuggestions = useCallback(async (action: TopicSuggestionAction) => {
    const current = viewRef.current;
    if (!current || generating || !action.payload) return;
    setGenerating(true); setCancelling(false); setOutcome(null); setRunPoll(null);
    setActionError(''); setNotice(''); setConflict('');
    try {
      const result = await apiJson<SuggestOutcome>(suggestionsUrl, {
        method: 'POST', headers: jsonHeaders(),
        body: JSON.stringify({ expectedRevision: current.revision, providerId: aiModelId, ...action.payload }),
      });
      applyView(result.view);
      setRunPoll(null);
      const serverMessage = result.message ?? '';
      const resultRunState = result.run?.effectiveState ?? result.view.suggestionRun?.effectiveState ?? null;
      if (result.stale) {
        setOutcome({ kind: 'stale', message: serverMessage });
        setNotice(`这次生成的回包已过期（期间计划/设置被其他窗口修改）：未写入当前计划，已保留最新视图。${serverMessage}`);
      } else if (result.reused) {
        setOutcome({ kind: 'reused', message: serverMessage });
        setNotice(`复用同一输入的已有建议：未重复调用模型，也未改修订。${serverMessage}`);
      } else if (resultRunState === 'failed') {
        setOutcome({ kind: 'error', message: serverMessage });
        setNotice(serverMessage || '生成选题建议失败：已有计划与人工修改保留，可显式重试。');
      } else {
        setOutcome({ kind: 'ok', message: serverMessage });
        setNotice(serverMessage || '选题建议已更新。');
      }
      // 失败/取消/过期不清除「替换未锁定 AI」选择：否则重试会退化成只补齐缺口，无法替换旧 AI 项。
      if (action.payload.replaceUnlocked && resultRunState === 'completed' && !result.stale && !result.reused) {
        updateUI({ replaceChecked: false });
      }
    } catch (error) {
      const message = errMsg(error);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
      }
      setOutcome({ kind: 'error', message });
      setActionError(`生成选题建议失败：${message}。已有计划与人工修改保留，可显式重试。`);
    } finally {
      setGenerating(false);
    }
  }, [suggestionsUrl, aiModelId, generating, applyView, load, updateUI]);

  const cancelSuggestions = useCallback(async () => {
    if (cancelling) return;
    setCancelling(true); setActionError('');
    try {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        let status: SuggestStatus;
        try {
          status = await apiJson<SuggestStatus>(suggestionsUrl, { method: 'GET' });
        } catch {
          await new Promise(resolve => setTimeout(resolve, 150));
          continue;
        }
        latestRevisionRef.current = status.revision;
        const run = status.suggestionRun;
        if (!run || run.effectiveState !== 'running' || run.interrupted) {
          await load().catch(() => {});
          setNotice(run?.effectiveState === 'cancelled' ? '已停止生成选题建议。' : '这次生成已经结束。');
          return;
        }
        try {
          const result = await apiJson<CancelOutcome>(suggestionsUrl, {
            method: 'PATCH', headers: jsonHeaders(),
            body: JSON.stringify({ action: 'cancel', expectedRevision: status.revision, runId: run.id }),
          });
          applyView(result.view);
          setRunPoll(null);
          setNotice('已停止生成选题建议：已有计划与人工修改保留，可显式重试。');
          return;
        } catch (error) {
          if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
            await new Promise(resolve => setTimeout(resolve, 150));
            continue;
          }
          throw error;
        }
      }
      setActionError('停止生成未完成：服务端仍在更新进度，请稍后重试或刷新。');
      await load().catch(() => {});
    } catch (error) {
      setActionError(`停止生成失败：${errMsg(error)}`);
      await load().catch(() => {});
    } finally { setCancelling(false); }
  }, [cancelling, suggestionsUrl, applyView, load]);

  const runActiveForPoll = generating || Boolean(view?.suggestionRun
    && view.suggestionRun.effectiveState === 'running' && !view.suggestionRun.interrupted);

  useEffect(() => {
    if (!runActiveForPoll) return;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = async () => {
      try {
        const status = await apiJson<SuggestStatus>(suggestionsUrl, { method: 'GET' });
        if (stopped) return;
        latestRevisionRef.current = status.revision;
        const run = status.suggestionRun;
        setRunPoll(run ? { ...run, revision: status.revision } : null);
        const terminal = !run || run.effectiveState !== 'running' || run.interrupted;
        if (terminal && !generating) {
          if (timer) { clearInterval(timer); timer = null; }
          await load().catch(() => {});
          if (!stopped) setRunPoll(null);
        }
      } catch { /* 下一拍再读，不自动重试生成 */ }
    };
    void tick();
    timer = setInterval(() => { void tick(); }, 650);
    return () => { stopped = true; if (timer) clearInterval(timer); };
  }, [runActiveForPoll, suggestionsUrl, load, generating]);

  const setAudienceMode = useCallback(async (mode: 'auto' | 'assigned') => {
    const current = viewRef.current;
    if (!current || busyAction || !editable) return;
    setBusyAction('audience-mode'); setAudienceError(''); setAudienceNotice(''); setActionError('');
    try {
      const result = await apiJson<MutationOutcome>(audienceModeUrl, {
        method: 'PATCH', headers: jsonHeaders(),
        body: JSON.stringify({
          expectedRevision: current.revision, mode,
          ...(mode === 'assigned' ? { audienceIds: current.settings.assignedAudienceIds } : {}),
        }),
      });
      applyView(result.view);
      setAudienceNotice(`已切换为${mode === 'auto' ? '自动分配' : '指定人群'}。${impactText(result.impact)}`.trim());
    } catch (error) {
      const message = errMsg(error);
      setAudienceError(`切换人群模式失败：${message}`);
      if (error instanceof ApiError && error.status === 409) { setConflict(message); await load().catch(() => {}); }
    } finally { setBusyAction(null); }
  }, [audienceModeUrl, editable, busyAction, applyView, load]);

  const toggleAssignedAudience = useCallback(async (audienceId: string) => {
    const current = viewRef.current;
    if (!current || busyAction || !editable || current.settings.audienceMode !== 'assigned') return;
    const selected = current.settings.assignedAudienceIds;
    const audienceIds = selected.includes(audienceId) ? selected.filter(id => id !== audienceId) : [...selected, audienceId];
    setBusyAction('audience-mode'); setAudienceError(''); setAudienceNotice(''); setActionError('');
    try {
      const result = await apiJson<MutationOutcome>(audienceModeUrl, {
        method: 'PATCH', headers: jsonHeaders(),
        body: JSON.stringify({ expectedRevision: current.revision, mode: 'assigned', audienceIds }),
      });
      applyView(result.view);
      setAudienceNotice(`指定人群集合已更新（${audienceIds.length} 个）。${impactText(result.impact)}`.trim());
    } catch (error) {
      const message = errMsg(error);
      setAudienceError(`更新指定人群失败：${message}`);
      if (error instanceof ApiError && error.status === 409) { setConflict(message); await load().catch(() => {}); }
    } finally { setBusyAction(null); }
  }, [audienceModeUrl, editable, busyAction, applyView, load]);

  const createAudience = useCallback(async () => {
    const current = viewRef.current;
    const draft = uiRef.current.customDraft;
    if (!current || busyAction || !editable) return;
    setBusyAction('audience-create'); setAudienceError(''); setAudienceNotice(''); setActionError('');
    try {
      const body: Record<string, unknown> = {
        expectedRevision: current.revision,
        name: draft.name,
        scene: draft.scene,
        painPoint: draft.painPoint,
        buyerQuestion: draft.buyerQuestion,
        angle: draft.angle,
      };
      if (draft.primaryPointId) body.primaryPointId = draft.primaryPointId;
      const result = await apiJson<MutationOutcome & { audience: ViralTopicPlanAudienceView }>(audiencesUrl, {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify(body),
      });
      applyView(result.view);
      updateUI({ customDraft: emptyCustomAudienceDraft() });
      setAudienceNotice(`已新增自定义人群「${result.audience.name}」（运营输入，纯文本；不是调研数据）。${impactText(result.impact)}`.trim());
    } catch (error) {
      const message = errMsg(error);
      setAudienceError(`新增自定义人群失败：${message}`);
      if (error instanceof ApiError && error.status === 409) { setConflict(message); await load().catch(() => {}); }
    } finally { setBusyAction(null); }
  }, [audiencesUrl, editable, busyAction, applyView, load, updateUI]);

  const startEditAudience = useCallback((audience: ViralTopicPlanAudienceView) => {
    updateUI({
      editingAudienceId: audience.id,
      deleteConfirmAudienceId: null,
      audienceEditDraft: {
        name: audience.name, scene: audience.scene ?? '', painPoint: audience.painPoint ?? '',
        buyerQuestion: audience.buyerQuestion ?? '', angle: audience.angle ?? '',
        primaryPointId: audience.primaryPointId ?? '',
      },
    });
    setAudienceError(''); setAudienceNotice('');
  }, [updateUI]);

  const updateAudience = useCallback(async () => {
    const current = viewRef.current;
    const editingId = uiRef.current.editingAudienceId;
    const draft = uiRef.current.audienceEditDraft;
    if (!current || !editingId || busyAction || !editable) return;
    setBusyAction('audience-update'); setAudienceError(''); setAudienceNotice(''); setActionError('');
    try {
      const result = await apiJson<MutationOutcome & { audience: ViralTopicPlanAudienceView }>(`${audiencesPath}/${encodeURIComponent(editingId)}${itemQuery}`, {
        method: 'PATCH', headers: jsonHeaders(),
        body: JSON.stringify({
          expectedRevision: current.revision,
          patch: {
            name: draft.name, scene: draft.scene, painPoint: draft.painPoint,
            buyerQuestion: draft.buyerQuestion, angle: draft.angle, primaryPointId: draft.primaryPointId || null,
          },
        }),
      });
      applyView(result.view);
      updateUI({ editingAudienceId: null, audienceEditDraft: emptyCustomAudienceDraft() });
      setAudienceNotice(`已修改自定义人群「${result.audience.name}」。${impactText(result.impact)}`.trim());
    } catch (error) {
      const message = errMsg(error);
      setAudienceError(`修改自定义人群失败：${message}`);
      if (error instanceof ApiError && error.status === 409) { setConflict(message); await load().catch(() => {}); }
    } finally { setBusyAction(null); }
  }, [itemQuery, editable, busyAction, applyView, load, updateUI]);

  const deleteAudience = useCallback(async (audienceId: string) => {
    const current = viewRef.current;
    if (!current || busyAction || !editable) return;
    setBusyAction('audience-delete'); setAudienceError(''); setAudienceNotice(''); setActionError('');
    try {
      const result = await apiJson<MutationOutcome & { audienceId: string; removedFromAssigned: boolean }>(
        `${audiencesPath}/${encodeURIComponent(audienceId)}${itemQuery}&expectedRevision=${current.revision}`, { method: 'DELETE' });
      applyView(result.view);
      updateUI({ deleteConfirmAudienceId: null, editingAudienceId: null, audienceEditDraft: emptyCustomAudienceDraft() });
      setAudienceNotice(`已删除自定义人群。${result.removedFromAssigned ? '同时已从指定人群集合移除。' : '该人群不在指定集合中。'}${impactText(result.impact)}`.trim());
    } catch (error) {
      const message = errMsg(error);
      setAudienceError(`删除自定义人群失败：${message}`);
      if (error instanceof ApiError && error.status === 409) { setConflict(message); await load().catch(() => {}); }
    } finally { setBusyAction(null); }
  }, [itemQuery, editable, busyAction, applyView, load, updateUI]);

  const selectPlan = useCallback((planId: string) => {
    const current = uiRef.current;
    if (current.selectedPlanId === planId && !current.adding) return;
    updateUI({
      selectedPlanId: planId, editingPlanId: null, adding: false, deleteConfirmPlanId: null,
    });
    setPlanFormError('');
  }, [updateUI]);

  const startEditPlan = useCallback((plan: ViralTopicPlanItemView) => {
    const current = viewRef.current;
    if (!current || !editable) return;
    const audienceExists = current.audiences.all.some(audience => audience.id === plan.audience.id);
    const draft: PlanFormDraft = {
      platform: plan.platform,
      audienceId: audienceExists ? plan.audience.id : '__new__',
      audienceName: audienceExists ? '' : plan.audience.name,
      scene: plan.scene, painPoint: plan.painPoint, buyerQuestion: plan.buyerQuestion,
      primaryPointId: plan.primaryPointId,
      auxiliaryPointIds: [...plan.auxiliaryPointIds],
      howProductSolves: plan.howProductSolves, benefit: plan.benefit, angle: plan.angle,
      templateEntryId: plan.template.entryId,
      voiceMode: plan.voiceMode,
      uncertaintiesText: (plan.uncertainties ?? []).join('\n'),
    };
    updateUI({
      editingPlanId: plan.id, adding: false, selectedPlanId: plan.id,
      editDrafts: { ...uiRef.current.editDrafts, [plan.id]: draft }, deleteConfirmPlanId: null,
    });
    setPlanFormError(''); setActionError('');
  }, [editable, updateUI]);

  const changeEditDraft = useCallback((planId: string, patch: Partial<PlanFormDraft>) => {
    const existing = uiRef.current.editDrafts[planId];
    if (!existing) return;
    updateUI({ editDrafts: { ...uiRef.current.editDrafts, [planId]: { ...existing, ...patch } } });
  }, [updateUI]);

  const cancelEditPlan = useCallback((planId: string) => {
    const drafts = { ...uiRef.current.editDrafts };
    delete drafts[planId];
    updateUI({ editingPlanId: null, editDrafts: drafts });
    setPlanFormError('');
    focusSoon(`plan-row:${planId}`);
  }, [updateUI, focusSoon]);

  const saveEditPlan = useCallback(async (planId: string) => {
    const current = viewRef.current;
    const draft = uiRef.current.editDrafts[planId];
    if (!current || !draft || busyAction || !editable) return;
    setBusyAction('plan-save'); setPlanFormError(''); setActionError(''); setNotice(''); setConflict('');
    try {
      const result = await apiJson<MutationOutcome & { plan: ViralTopicPlanItemView }>(
        `${plansPath}/${encodeURIComponent(planId)}${itemQuery}`, {
          method: 'PATCH', headers: jsonHeaders(),
          body: JSON.stringify({ expectedRevision: current.revision, patch: buildPlanPayload(draft) }),
        });
      applyView(result.view);
      const drafts = { ...uiRef.current.editDrafts };
      delete drafts[planId];
      updateUI({
        editingPlanId: null, editDrafts: drafts, selectedPlanId: planId,
        focusKey: `plan-edit-open:${planId}`, deleteConfirmPlanId: null,
      });
      setNotice(`已保存人工修改：本条标记为人工修改并锁定，不参与自动重排；其他选题、候选画面与人工稿保持不变。${impactText(result.impact)}`.trim());
      focusSoon(`plan-edit-open:${planId}`);
    } catch (error) {
      const message = errMsg(error);
      setPlanFormError(`保存失败：${message}`);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
        setPlanFormError(`保存冲突：${message}。已重新载入最新视图，你的编辑草稿保留；请核对后再次保存。`);
      }
    } finally { setBusyAction(null); }
  }, [itemQuery, editable, busyAction, applyView, load, updateUI, focusSoon]);

  const startAddPlan = useCallback(() => {
    const current = viewRef.current;
    if (!current || !editable) return;
    const selected = current.plans.find(plan => plan.id === uiRef.current.selectedPlanId) ?? null;
    const activePlatforms = VIRAL_PLATFORMS.filter(platform => (current.settings.platformCounts[platform] ?? 0) > 0);
    const platform = selected?.platform ?? activePlatforms[0] ?? VIRAL_PLATFORMS[0];
    const firstAudience = selected && current.audiences.all.some(audience => audience.id === selected.audience.id)
      ? selected.audience.id
      : (current.settings.assignedAudienceIds[0] ?? current.audiences.all[0]?.id ?? '__new__');
    const primaryPointId = selected?.primaryPointId ?? (current.inputs.primaryFactIds ?? current.inputs.checkedFactIds)[0] ?? '';
    const templateEntryId = current.templatesByPlatform[platform]?.some(entry => entry.entryId === (selected?.template.entryId ?? ''))
      ? selected!.template.entryId : '';
    const draft: PlanFormDraft = {
      ...emptyPlanFormDraft(),
      platform, audienceId: firstAudience, primaryPointId, templateEntryId, voiceMode: current.settings.voiceMode,
    };
    updateUI({ adding: true, editingPlanId: null, newDraft: draft, deleteConfirmPlanId: null });
    setPlanFormError(''); setActionError(''); setNotice('');
  }, [editable, updateUI]);

  const submitNewPlan = useCallback(async () => {
    const current = viewRef.current;
    const draft = uiRef.current.newDraft;
    if (!current || busyAction || !editable) return;
    setBusyAction('plan-add'); setPlanFormError(''); setActionError(''); setNotice(''); setConflict('');
    try {
      const result = await apiJson<MutationOutcome & { plan: ViralTopicPlanItemView }>(plansUrl, {
        method: 'POST', headers: jsonHeaders(),
        body: JSON.stringify({ expectedRevision: current.revision, plan: buildPlanPayload(draft) }),
      });
      applyView(result.view);
      updateUI({
        adding: false, newDraft: emptyPlanFormDraft(), selectedPlanId: result.plan.id, editingPlanId: null,
        focusKey: `plan-row:${result.plan.id}`, deleteConfirmPlanId: null,
      });
      setNotice(`已新增 1 条人工选题并锁定；其他选题、候选画面与人工修改保持不变，不自动重排。${impactText(result.impact)}`.trim());
      focusSoon(`plan-row:${result.plan.id}`);
    } catch (error) {
      const message = errMsg(error);
      setPlanFormError(`新增失败：${message}`);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
        setPlanFormError(`新增冲突：${message}。已重新载入最新视图，你的新增草稿保留；请核对后再次提交。`);
      }
    } finally { setBusyAction(null); }
  }, [plansUrl, editable, busyAction, applyView, load, updateUI, focusSoon]);

  const deletePlan = useCallback(async (planId: string) => {
    const current = viewRef.current;
    if (!current || busyAction || !editable) return;
    setBusyAction('plan-delete'); setActionError(''); setNotice(''); setConflict('');
    try {
      const indexBefore = current.plans.findIndex(plan => plan.id === planId);
      const result = await apiJson<MutationOutcome & { planId: string }>(
        `${plansPath}/${encodeURIComponent(planId)}${itemQuery}&expectedRevision=${current.revision}`, { method: 'DELETE' });
      applyView(result.view);
      const drafts = { ...uiRef.current.editDrafts };
      delete drafts[planId];
      const wasSelected = uiRef.current.selectedPlanId === planId;
      const remaining = result.view.plans;
      const nextSelected = wasSelected ? (remaining[Math.min(Math.max(indexBefore, 0), remaining.length - 1)]?.id ?? null) : uiRef.current.selectedPlanId;
      updateUI({
        deleteConfirmPlanId: null, editDrafts: drafts, selectedPlanId: nextSelected,
        editingPlanId: uiRef.current.editingPlanId === planId ? null : uiRef.current.editingPlanId,
        focusKey: nextSelected ? `plan-row:${nextSelected}` : '',
      });
      setNotice(`已删除 1 条选题；其他选题、候选画面、人工修改与锁定项保持不变，不自动补位或重排。${impactText(result.impact)}`.trim());
      if (nextSelected) focusSoon(`plan-row:${nextSelected}`);
    } catch (error) {
      const message = errMsg(error);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
        setActionError(`删除冲突：${message}。已重新载入最新视图，请核对后重试。`);
      } else setActionError(`删除失败：${message}`);
    } finally { setBusyAction(null); }
  }, [itemQuery, editable, busyAction, applyView, load, updateUI, focusSoon]);

  const movePlan = useCallback(async (planId: string, direction: -1 | 1) => {
    const current = viewRef.current;
    if (!current || busyAction || !editable) return;
    const ids = current.plans.map(plan => plan.id);
    const index = ids.indexOf(planId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const nextIds = [...ids];
    const swap = nextIds[index]!;
    nextIds[index] = nextIds[target]!;
    nextIds[target] = swap;
    setBusyAction(`move:${planId}`); setActionError(''); setNotice(''); setConflict('');
    try {
      const result = await apiJson<MutationOutcome & { conflicts: Array<{ planId: string; reason: string }>; affectedPlanIds: string[] }>(bulkUrl, {
        method: 'POST', headers: jsonHeaders(),
        body: JSON.stringify({ expectedRevision: current.revision, action: 'reorder', order: nextIds }),
      });
      applyView(result.view);
      if (result.conflicts.length > 0) {
        const questionOf = (id: string): string => current.plans.find(plan => plan.id === id)?.buyerQuestion ?? id;
        setNotice(`重排冲突：${result.conflicts.map(item => `${questionOf(item.planId)}：${item.reason}`).join('；')}。已锁定/人工修改的选题保持原位。`);
      } else {
        setNotice(`已按明确顺序重排未锁定的 AI 选题；锁定/人工项、候选画面与人工稿保持不变。${impactText(result.impact)}`.trim());
      }
      updateUI({ focusKey: `plan-row:${planId}` });
      focusSoon(`plan-row:${planId}`);
    } catch (error) {
      const message = errMsg(error);
      if (error instanceof ApiError && error.status === 409) {
        setConflict(message);
        await load().catch(() => {});
        setActionError(`重排冲突：${message}。已重新载入最新视图，请核对后重试。`);
      } else setActionError(`重排失败：${message}`);
    } finally { setBusyAction(null); }
  }, [bulkUrl, editable, busyAction, applyView, load, updateUI, focusSoon]);

  const handleRowKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const current = viewRef.current;
    if (!current || current.plans.length === 0) return;
    let nextIndex = index;
    if (event.key === 'ArrowDown') nextIndex = Math.min(current.plans.length - 1, index + 1);
    else if (event.key === 'ArrowUp') nextIndex = Math.max(0, index - 1);
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = current.plans.length - 1;
    else return;
    event.preventDefault();
    const nextPlan = current.plans[nextIndex];
    if (!nextPlan) return;
    selectPlan(nextPlan.id);
    focusSoon(`plan-row:${nextPlan.id}`);
  }, [selectPlan, focusSoon]);

  const handleLocateCandidate = useCallback((plan: ViralTopicPlanItemView, candidate: ViralTopicPlanItemView['candidates'][number], index: number) => {
    if (!onLocateMaterial) return;
    const key = `plan-candidate:${plan.id}:${candidate.materialCode}:${index}`;
    persistSilent({
      scrolls: {
        left: leftRef.current?.scrollTop ?? uiRef.current.scrolls.left,
        middle: middleListRef.current?.scrollTop ?? uiRef.current.scrolls.middle,
        right: rightRef.current?.scrollTop ?? uiRef.current.scrolls.right,
      },
      focusKey: key, returnFocusPending: true, selectedPlanId: plan.id,
    });
    const target: SellingPointLibraryLocateTarget = {
      assetId: candidate.assetId, logicalCode: candidate.materialCode, fileName: candidate.fileName,
      bindingId: candidate.bindingId, contentFingerprint: candidate.contentFingerprint,
      platforms: [...candidate.platforms], themeId: candidate.themeId, themeTitle: candidate.themeId,
      requirementId: candidate.requirementId, requirementText: candidate.requirementText,
      requirementStatus: 'candidate',
      material: {
        assetId: candidate.assetId, contentFingerprint: candidate.contentFingerprint,
        logicalCode: candidate.materialCode, bindingId: candidate.bindingId, fileName: candidate.fileName,
        sourceId: null, sourceKind: candidate.sourceKind, sourceName: candidate.sourceName,
        sourcePath: candidate.sourcePath, sourceHealth: candidate.sourceHealth, available: candidate.sourceAvailable,
        excluded: false, usableInUs: candidate.usableInUs, usableOutUs: candidate.usableOutUs,
        usableRangeOrigin: candidate.usableRangeOrigin, rangeStatus: candidate.rangeStatus,
        platforms: [...candidate.platforms] as ViralPlatform[],
      },
    };
    onLocateMaterial(target, 'scripts');
  }, [onLocateMaterial, persistSilent]);

  const handleAdjustSaved = useCallback((impact: SellingPointLibraryImpact) => {
    const text = `卖点勾选已保存（不重抽帧、不重提卖点、不自动写稿）：影响 ${impact.affectedThemeIds.length} 个主题、${impact.affectedRequirementIds.length} 项画面要求。`
      + '引用已变更事实的选题由服务端标记待核对；其他选题、候选与人工稿保持原样。';
    setAdjustNotice(text);
    setNotice(text);
    void load();
  }, [load]);

  const handleAdjustLocate = useCallback((target: SellingPointLibraryLocateTarget) => {
    persistSilent({
      scrolls: {
        left: leftRef.current?.scrollTop ?? uiRef.current.scrolls.left,
        middle: middleListRef.current?.scrollTop ?? uiRef.current.scrolls.middle,
        right: rightRef.current?.scrollTop ?? uiRef.current.scrolls.right,
      },
      focusKey: 'planning-adjust-sell-points', reopenAdjustOnReturn: true, adjustOpen: false,
    });
    updateUI({ adjustOpen: false, reopenAdjustOnReturn: true, returnFocusPending: false });
    onLocateMaterial?.(target, 'control');
  }, [onLocateMaterial, persistSilent, updateUI]);

  // 旧素材库切换/返回后的额外刷新（只 GET，不自动生成）。
  const lastMaterialRevision = useRef(materialRevision);
  useEffect(() => {
    if (lastMaterialRevision.current === materialRevision) return;
    lastMaterialRevision.current = materialRevision;
    void load();
  }, [materialRevision, load]);

  const modelLabel = useMemo(() => {
    if (!aiModelId) return '';
    const found = view?.models?.find(model => model.id === aiModelId);
    return found ? (found.name.includes(found.model) ? found.name : `${found.name} · ${found.model}`) : aiModelId;
  }, [view, aiModelId]);

  const writeHandler = resolveTopicWriteHandler(projectId, batchId) ?? onWriteScripts;
  const readyCount = view ? planningReadyCount(view) : 0;
  const activeRunSource = runPoll ?? view?.suggestionRun ?? null;
  const runActive = Boolean(activeRunSource && activeRunSource.effectiveState === 'running' && !activeRunSource.interrupted);
  const suggestionAction = view
    ? topicSuggestionAction({ view, editable, aiModelId, generating, settingsDirty, replaceChecked: ui.replaceChecked })
    : null;
  const selectedPlan = view?.plans.find(plan => plan.id === ui.selectedPlanId) ?? null;
  const writeIds = view ? topicWritePlanIds(view, ui.selectedPlanId, ui.writeScope) : [];
  let writeDisabledReason = '';
  if (!view) writeDisabledReason = '正在读取选题计划';
  else if (!editable) writeDisabledReason = '当前批次只读或输入已锁定，仅可查看选题计划';
  else if (generating || runActive) writeDisabledReason = '正在生成选题建议：请先等待完成或取消';
  else if (writeIds.length === 0) {
    writeDisabledReason = ui.writeScope === 'selected'
      ? '当前选中的选题未就绪或尚未选择：请查看右侧原因，或改选已就绪的选题/「全部已就绪选题」'
      : '没有已就绪的选题可写：请先生成选题建议，或调整缺口后重试';
  } else if (!writeHandler) writeDisabledReason = '写稿入口尚未绑定（工单 10 接入真实写稿）：本页只保存选题计划，不生成正文，也不显示模拟进度';
  const handoffWrite = useCallback(async () => {
    const current = viewRef.current;
    if (!current || writeDisabledReason || !writeHandler || writing) return;
    setWriting(true); setWriteError(''); setWriteNotice(''); setActionError('');
    try {
      const request = buildTopicWriteRequest({ view: current, selectedPlanId: uiRef.current.selectedPlanId, scope: uiRef.current.writeScope });
      const notice = await writeHandler(request);
      setWriteNotice(typeof notice === 'string' && notice.trim()
        ? notice
        : `已把 ${request.planIds.length} 条选题计划（修订 ${request.revision}）交接给写稿入口；本页不生成正文，也不显示模拟进度。`);
    } catch (error) {
      setWriteError(`写稿交接失败：${errMsg(error)}`);
    } finally { setWriting(false); }
  }, [writeDisabledReason, writeHandler, writing, setWriting]);

  const openAdjust = useCallback(() => {
    setAdjustNotice('');
    updateUI({ adjustOpen: true, reopenAdjustOnReturn: false });
  }, [updateUI]);

  const focusGapTarget = useCallback((gap: ViralTopicPlanGap) => {
    const current = viewRef.current;
    if (!current) return;
    if (gap.code === 'no_checked_facts' || gap.code === 'facts_excluded_by_model') {
      openAdjust();
      return;
    }
    if (gap.code === 'empty_assigned_audiences') {
      const firstId = current.audiences.all[0]?.id;
      const selector = firstId ? `[data-testid="audience-select-${CSS.escape(firstId)}"]` : '[data-testid="planning-audience-assigned-radio"]';
      panelRef.current?.querySelector<HTMLElement>(selector)?.focus();
      return;
    }
    if (gap.code === 'no_platform_counts') {
      panelRef.current?.querySelector<HTMLElement>('[data-testid="planning-count-淘宝信息流"]')?.focus();
      return;
    }
    if (gap.code.startsWith('no_templates')) {
      const platform = gap.platform ?? VIRAL_PLATFORMS[0];
      panelRef.current?.querySelector<HTMLElement>(`[data-testid="planning-template-${CSS.escape(platform)}"]`)?.focus();
      return;
    }
    if (gap.code.startsWith('no_materials') || gap.code === 'no_selling_point_library') {
      onOpenMaterials?.();
    }
  }, [openAdjust, onOpenMaterials]);

  if (!view) {
    return <section ref={panelRef} aria-label="选题策划" data-testid="topic-planning-panel" className="min-w-0 space-y-2 rounded-xl border border-hairline bg-surface p-3">
      <p role="status" data-testid="topic-planning-loading" className="text-sm text-ink-secondary">{loading ? '正在读取选题策划…' : '选题策划读取失败'}</p>
      {loadError && <div role="alert" data-testid="topic-planning-load-error" className="flex flex-wrap items-center gap-2 text-sm text-fail">
        <span className="break-words">{loadError}</span>
        <button type="button" className="btn-secondary text-xs" data-testid="planning-reload" onClick={() => { setLoadError(''); setLoading(true); void load(); }}>重试读取</button>
      </div>}
    </section>;
  }

  const selectedReadiness = selectedPlan ? topicPlanReadiness(selectedPlan) : null;
  const newDraft = ui.newDraft;
  const editingDraft = ui.editingPlanId ? ui.editDrafts[ui.editingPlanId] ?? null : null;

  return <section ref={panelRef} aria-label="选题策划" data-testid="topic-planning-panel" data-plan-revision={view.revision}
    onFocusCapture={event => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-focus-key]');
      const key = target?.getAttribute('data-focus-key') ?? '';
      if (key && key !== focusRef.current) { focusRef.current = key; persistSilent({ focusKey: key }); }
    }}
    className="min-w-0 space-y-2 rounded-xl border border-accent/30 bg-surface-subtle p-2 sm:p-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="topic-planning-header">
      <h2 className="text-base font-semibold text-ink">选题策划</h2>
      <p className="min-w-0 flex-1 break-words text-xs text-ink-secondary" data-testid="topic-planning-scope">
        卖点库{view.inputs.libraryRevision > 0 ? `第 ${view.inputs.libraryRevision} 版` : '暂无可用版本'} · 已勾选适用事实 {view.inputs.checkedFactIds.length} 项
        {view.inputs.excludedFacts.length ? ` · 不适用 ${view.inputs.excludedFacts.length} 项` : ''}
        {' · '}模型 {modelLabel || '未选择（请先在页面顶部选择 AI 模型）'}
        {' · '}修订 #{view.revision}
        {view.inputs.materialRevision > 0 ? ` · 素材修订 ${view.inputs.materialRevision}` : ''}
      </p>
      <span className="text-[11px] text-ink-tertiary" data-testid="planning-reading-only-state">
        {!view.editable ? '只读' : readOnly ? '只读' : '可编辑'}
      </span>
    </div>
    {!editable && <p role="status" data-testid="topic-planning-readonly" className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
      当前批次只读或输入已锁定：仅可查看选题策划与依据，不能保存修改、切换人群或生成/重写。{view.readOnlyReason ? `原因：${view.readOnlyReason}` : ''}
    </p>}
    {conflict && <div role="alert" data-testid="topic-planning-conflict" className="flex flex-wrap items-center gap-2 rounded-lg border border-fail/40 bg-fail/5 p-2 text-xs text-fail">
      <span className="min-w-0 flex-1 break-words">版本冲突：{conflict}。已重新载入最新视图（修订 #{view.revision}），未保存的输入与编辑草稿保留，请核对后再次操作。</span>
      <button type="button" className="btn-secondary text-xs" data-testid="planning-reload-latest" onClick={() => { setConflict(''); void load().then(next => { if (next) setNotice(`已重新读取最新视图（修订 #${next.revision}）。`); }); }}>刷新最新视图</button>
    </div>}
    {actionError && <p role="alert" data-testid="topic-planning-error" className="break-words rounded-lg border border-fail/40 bg-fail/5 p-2 text-xs text-fail">{actionError}</p>}
    {notice && <p role="status" data-testid="topic-planning-notice" className="break-words rounded-lg border border-accent/30 bg-accent/5 p-2 text-xs text-ink">{notice}</p>}
    {loadError && <p role="alert" className="break-words text-xs text-fail">刷新失败：{loadError}（保留上次成功读取的视图）</p>}

    <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,17rem)] 2xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_minmax(0,23rem)]">
      <div ref={leftRef} onScroll={event => persistSilent({ scrolls: { ...uiRef.current.scrolls, left: event.currentTarget.scrollTop } })}
        data-testid="planning-left-scroll" className="min-w-0 max-h-[72vh] overflow-y-auto rounded-lg pr-0.5 lg:max-h-[calc(100vh-15rem)]">
        <TopicPlanningSettings
          view={view} editable={editable} busy={busyAction} settingsDraft={settingsDraft} settingsDirty={settingsDirty}
          points={points} ui={ui} updateUI={updateUI}
          audienceError={audienceError} audienceNotice={audienceNotice}
          onChangeCount={setPlatformCount} onChangeDuration={setPlatformDuration} onChangeCopies={setCopies}
          onChangeTemplate={setTemplate} onChangeVoiceMode={setVoiceMode} onSaveSettings={() => void saveSettings()}
          onOpenAdjust={openAdjust} onOpenMaterials={onOpenMaterials}
          onSetAudienceMode={mode => void setAudienceMode(mode)} onToggleAssignedAudience={id => void toggleAssignedAudience(id)}
          onCreateAudience={() => void createAudience()} onStartEditAudience={startEditAudience}
          onUpdateAudience={() => void updateAudience()} onDeleteAudience={id => void deleteAudience(id)}
          onDraftChange={(patch: Partial<CustomAudienceDraft>) => updateUI({ customDraft: { ...uiRef.current.customDraft, ...patch } })}
          onEditDraftChange={(patch: Partial<CustomAudienceDraft>) => updateUI({ audienceEditDraft: { ...uiRef.current.audienceEditDraft, ...patch } })}
        />
      </div>

      <TopicPlanListColumn
        view={view} points={points} ui={ui} updateUI={updateUI} editable={editable} busyAction={busyAction}
        readyCount={readyCount} suggestionAction={suggestionAction} outcome={outcome} generating={generating}
        cancelling={cancelling} runActiveForPoll={runActiveForPoll} activeRunSource={activeRunSource}
        writeIds={writeIds} writeDisabledReason={writeDisabledReason} writeHandlerBound={Boolean(writeHandler)}
        writing={writing} writeError={writeError} writeNotice={writeNotice}
        modelLabel={modelLabel}
        onAddPlan={startAddPlan} onSelectPlan={selectPlan} onRowKeyDown={handleRowKeyDown}
        onMovePlan={(id, direction) => void movePlan(id, direction)}
        onAskDeletePlan={id => updateUI({ deleteConfirmPlanId: id })}
        onCancelDeletePlan={() => updateUI({ deleteConfirmPlanId: null })}
        onDeletePlan={id => void deletePlan(id)}
        onRunSuggestions={action => void runSuggestions(action)}
        onCancelSuggestions={() => void cancelSuggestions()}
        onFocusGap={focusGapTarget}
        onHandoffWrite={() => void handoffWrite()} listRef={middleListRef}
        onListScroll={top => persistSilent({ scrolls: { ...uiRef.current.scrolls, middle: top } })} />
      <div ref={rightRef} onScroll={event => persistSilent({ scrolls: { ...uiRef.current.scrolls, right: event.currentTarget.scrollTop } })}
        data-testid="planning-right-scroll" className="min-w-0 max-h-[72vh] overflow-y-auto rounded-lg border border-hairline bg-surface p-2 lg:max-h-[calc(100vh-15rem)]" aria-label="所选选题策划与候选实拍">
        {ui.adding
          ? <div className="space-y-2" data-testid="planning-new-plan">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">新增选题（人工策划，默认锁定）</h3>
            </div>
            <TopicPlanForm idPrefix="plan-new" draft={newDraft} view={view} points={points}
              busy={busyAction === 'plan-add'} disabled={!editable} submitLabel="保存新增选题" error={planFormError}
              onChange={patch => updateUI({ newDraft: { ...uiRef.current.newDraft, ...patch } })}
              onSubmit={() => void submitNewPlan()} onCancel={() => { updateUI({ adding: false, newDraft: emptyPlanFormDraft() }); setPlanFormError(''); }} />
          </div>
          : !selectedPlan
            ? <div data-testid="planning-detail-empty" className="space-y-1.5 p-2 text-xs leading-5 text-ink-secondary">
              <h3 className="text-sm font-semibold text-ink">选题详情</h3>
              <p>还没有选中的选题。生成选题建议或新增选题后，这里只显示该条策划（生活场景、痛点、买家问题、主卖点、事实原文与候选镜头）——不显示完整文案或预生成正文。</p>
            </div>
            : ui.editingPlanId === selectedPlan.id && editingDraft
              ? <div className="space-y-2" data-testid="planning-edit-plan">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">编辑本条选题</h3>
                  <span className="text-[11px] text-ink-secondary">只影响这一条；保存后标人工修改并锁定</span>
                </div>
                <TopicPlanForm idPrefix="plan-edit" draft={editingDraft} view={view} points={points}
                  busy={busyAction === 'plan-save'} disabled={!editable} submitLabel="保存本条修改" error={planFormError}
                  onChange={patch => changeEditDraft(selectedPlan.id, patch)}
                  onSubmit={() => void saveEditPlan(selectedPlan.id)} onCancel={() => cancelEditPlan(selectedPlan.id)} />
              </div>
              : <TopicPlanDetail plan={selectedPlan} readiness={selectedReadiness ?? topicPlanReadiness(selectedPlan)}
                  view={view} points={points} editable={editable} busy={busyAction !== null}
                  onEdit={startEditPlan} onLocateCandidate={handleLocateCandidate} />
        }
      </div>
    </div>

    <SellingPointLibrary mode="dialog" open={ui.adjustOpen} variant="controlled"
      projectId={projectId} batchId={batchId} aiModelId={aiModelId} materialRevision={materialRevision}
      readOnly={readOnly} scopeKey={`${projectId}:${batchId}:planning-controlled`}
      returnFocusSelector='[data-testid="planning-adjust-sell-points"]'
      topNotice={adjustNotice ? <p role="status" data-testid="planning-adjust-impact" className="rounded-lg border border-accent/30 bg-accent/5 p-2 text-xs text-ink">{adjustNotice}</p> : undefined}
      onClose={() => updateUI({ adjustOpen: false })}
      onSaved={handleAdjustSaved}
      onLocateMaterial={handleAdjustLocate} />
  </section>;

}
