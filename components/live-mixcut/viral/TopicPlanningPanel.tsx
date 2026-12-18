'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import type {
  ViralTopicPlanAudienceView, ViralTopicPlanGap, ViralTopicPlanImpact, ViralTopicPlanItemView,
  ViralTopicPlanView, ViralTopicSuggestionRunView,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import SellingPointLibrary from './SellingPointLibrary';
import TopicPlanForm from './TopicPlanForm';
import {
  buildTopicWriteRequest, formatFingerprint, formatFrameList, formatTimeList, planningReadyCount,
  suggestionPhaseLabel, topicPlanReadiness, topicSuggestionAction, topicWritePlanIds,
  type TopicPlanReadiness, type TopicSuggestionAction,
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
type FormulaSettingsLite = {
  inputRevision: number; scriptsSessionId: string | null;
  saved: { revision: number; scriptsSessionId: string; settings: Record<string, unknown> } | null;
};
interface FormulaAudioState {
  mode: 'mixed' | 'narration';
  revision: number;
  inputRevision: number;
  scriptsSessionId: string;
  settings: Record<string, unknown>;
}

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

function readinessClass(state: TopicPlanReadiness['state']): string {
  switch (state) {
    case 'ready':
    case 'text_only': return 'border-ok/40 bg-ok/10 text-ok';
    case 'stale':
    case 'uncertain':
    case 'pending': return 'border-warn/40 bg-warn/10 text-warn';
    default: return 'border-fail/40 bg-fail/10 text-fail';
  }
}

function runStateLabel(run: ViralTopicSuggestionRunView): string {
  if (run.interrupted) return '已中断（可重试）';
  switch (run.effectiveState) {
    case 'running': return '正在生成';
    case 'completed': return run.partial ? '已完成（有缺口）' : '已完成';
    case 'failed': return '生成失败';
    case 'cancelled': return '已停止';
    default: return run.effectiveState;
  }
}

function gapSeverityLabel(gap: ViralTopicPlanGap): string {
  return gap.severity === 'blocking' ? '阻塞' : gap.severity === 'warning' ? '警告' : '提示';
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
  const formulaSettingsUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/settings?projectId=${encodeURIComponent(projectId)}`;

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
  const [formulaAudio, setFormulaAudio] = useState<FormulaAudioState | null>(null);
  const [, setHandlerVersion] = useState(0);
  const [ui, setUi] = useState<PlanningUIState>(() => readPlanningUI(projectId, batchId));
  const uiRef = useRef(ui);
  const loadSeq = useRef(0);
  const latestRevisionRef = useRef<number>(0);
  const initialFormulaCheck = useRef(false);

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

  // 生成设置已保存时，读取同一批次的声音方式（只读 GET，不写库、不调模型）。
  useEffect(() => {
    const controller = new AbortController();
    void fetch(formulaSettingsUrl, { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() as Promise<FormulaSettingsLite> : null)
      .then((data: FormulaSettingsLite | null) => {
        if (controller.signal.aborted || !data?.saved?.scriptsSessionId) return;
        const production = data.saved.settings?.production as { audio?: { mode?: unknown } } | undefined;
        const mode = production?.audio?.mode;
        if (mode === 'mixed' || mode === 'narration') {
          setFormulaAudio({
            mode, revision: data.saved.revision, inputRevision: data.inputRevision,
            scriptsSessionId: data.saved.scriptsSessionId, settings: data.saved.settings,
          });
        }
      })
      .catch(() => { /* 生成设置尚未建立时，策划用自己的已保存设置值 */ });
    return () => controller.abort();
  }, [formulaSettingsUrl]);

  // 若已保存的生成设置声音方式与策划当前值不同，把生成设置的值显示在左栏草稿并提示保存同步。
  useEffect(() => {
    if (!formulaAudio || !view || initialFormulaCheck.current) return;
    const draft = draftRef.current;
    if (!draft) return;
    initialFormulaCheck.current = true;
    if (canonicalSettingsDraft(draft) === canonicalSettingsDraft(settingsDraftOf(view.settings))
      && draft.voiceMode !== formulaAudio.mode) {
      const next = { ...draft, voiceMode: formulaAudio.mode };
      draftRef.current = next;
      setSettingsDraft(next);
      setNotice(`生成设置当前声音方式为「${view.labels.voiceMode[formulaAudio.mode]}」，已显示在策划左栏；请保存选题设置以同步。`);
    }
  }, [formulaAudio, view]);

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
      let message = `设置已保存。${impactText(result.impact)}`.trim();
      // 已保存过生成设置时，声音方式与「生成设置」共用：同步写回同一批次的生成设置（不调模型、不改文案）。
      const audio = formulaAudio;
      if (audio && audio.mode !== draft.voiceMode) {
        try {
          const production = (audio.settings.production ?? {}) as Record<string, unknown>;
          const audioSetting = (production.audio ?? {}) as Record<string, unknown>;
          const saved = await apiJson<FormulaSettingsLite>(formulaSettingsUrl, {
            method: 'PUT', headers: jsonHeaders(),
            body: JSON.stringify({
              expectedInputRevision: audio.inputRevision,
              expectedSettingsRevision: audio.revision,
              scriptsSessionId: audio.scriptsSessionId,
              settings: Object.assign({}, audio.settings, {
                production: Object.assign({}, production, {
                  audio: Object.assign({}, audioSetting, { mode: draft.voiceMode }),
                }),
              }),
            }),
          });
          if (saved.saved) {
            const nextProduction = (saved.saved.settings.production ?? {}) as { audio?: { mode?: unknown } };
            const mode = nextProduction.audio?.mode;
            if (mode === 'mixed' || mode === 'narration') {
              setFormulaAudio({
                mode, revision: saved.saved.revision, inputRevision: saved.inputRevision,
                scriptsSessionId: saved.saved.scriptsSessionId, settings: saved.saved.settings,
              });
            }
          }
          message += ` 已同步生成设置的声音方式为「${result.view.labels.voiceMode[draft.voiceMode]}」。`;
        } catch (error) {
          message += ` 声音方式已保存到选题设置，但同步生成设置失败：${errMsg(error)}`;
        }
      }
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
  }, [settingsUrl, formulaSettingsUrl, formulaAudio, editable, busyAction, applyView, load, setConflict]);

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
    const primaryPointId = selected?.primaryPointId ?? current.inputs.checkedFactIds[0] ?? '';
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

      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-hairline bg-surface p-2 lg:max-h-[calc(100vh-15rem)]" data-testid="planning-column-plans" aria-label="选题安排">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <h3 className="text-sm font-semibold text-ink">选题安排</h3>
          <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid="planning-add-plan"
            disabled={!editable || busyAction !== null || ui.adding || view.inputs.checkedFactIds.length === 0}
            title={view.inputs.checkedFactIds.length === 0 ? '没有已勾选且适用的事实：请先调整卖点' : '新增一条人工选题（默认锁定）'}
            onClick={startAddPlan}>＋ 新增选题</button>
        </div>
        <p className="break-words text-xs text-ink-secondary" data-testid="planning-counts">
          共 <b className="font-medium text-ink">{view.plans.length}</b> 条选题 · 已就绪 <b className="font-medium text-ink">{readyCount}</b> 条
          {' · '}目标 {view.counts.requested} 条{view.counts.shortfall > 0 ? `（还差 ${view.counts.shortfall} 条）` : ''}
          {' · '}每稿 {view.counts.copies} 份（目标预计 {view.counts.estimatedOutputs} 份 / 当前计划 {view.counts.plannedOutputs} 份）
        </p>
        {view.plans.length === 0 && <div data-testid="planning-empty-state" className="space-y-1.5 rounded-lg border border-dashed border-hairline bg-surface-subtle p-3 text-xs leading-5 text-ink-secondary">
          <p className="text-sm font-medium text-ink">还没有选题建议</p>
          <p className="break-words" data-testid="planning-empty-scope">
            将使用：卖点库{view.inputs.libraryRevision > 0 ? `第 ${view.inputs.libraryRevision} 版` : '（暂无可用版本）'} · 已勾选适用事实 {view.inputs.checkedFactIds.length} 项
            {view.inputs.excludedFacts.length ? ` · 不适用当前型号 ${view.inputs.excludedFacts.length} 项` : ''} · 模型 {modelLabel || '未选择'}
            {' · '}已完成对照 {view.inputs.comparisonStatus === 'complete' ? '是' : '否'}
          </p>
          <p className="break-words">
            只有点击下方「生成选题建议」才会调用模型。生成只提出人群、生活场景、痛点、买家问题、主辅卖点与候选画面依据（创作假设，不是调研数据），
            不写正文、不配镜、不生成编号公式，也不自动进入审稿。
          </p>
          {!view.inputs.libraryId && <p className="break-words text-warn" data-testid="planning-no-library-note">
            当前任务还没有可用的卖点库版本：可先回「准备素材」导入详情页并提取卖点；或改用「导入脚本表」「＋ 手动添加脚本」（旧路径不依赖选题策划）。
          </p>}
        </div>}
        <ul ref={middleListRef} onScroll={event => persistSilent({ scrolls: { ...uiRef.current.scrolls, middle: event.currentTarget.scrollTop } })}
          aria-label="选题计划列表" data-testid="planning-plan-list" className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5 focus:outline-none">
          {view.plans.map((plan, index) => {
            const readiness = topicPlanReadiness(plan);
            const selected = plan.id === ui.selectedPlanId;
            return <li key={plan.id} data-testid={`plan-row-wrap-${plan.id}`} className="min-w-0">
              <div className={`min-w-0 rounded-lg border p-2 ${selected ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-hairline bg-surface'}`}>
                <button type="button" aria-pressed={selected} data-testid={`plan-row-${plan.id}`} data-focus-key={`plan-row:${plan.id}`}
                  onClick={() => selectPlan(plan.id)} onKeyDown={event => handleRowKeyDown(event, index)}
                  className="block w-full min-w-0 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  <span className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-ink tabular-nums">#{index + 1}</span>
                    <span className={`rounded-full border px-1.5 py-0.5 ${readinessClass(readiness.state)}`} data-testid={`plan-row-readiness-${plan.id}`}>{readiness.label}</span>
                    {plan.locked && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">已锁定</span>}
                    {plan.editedByOperator && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">人工修改</span>}
                    {plan.platform && <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary">{plan.platform}</span>}
                  </span>
                  <span className="mt-1 block break-words text-sm font-medium text-ink">{plan.buyerQuestion}</span>
                  <span className="mt-0.5 block break-words text-xs text-ink-secondary" data-testid={`plan-row-audience-${plan.id}`}>
                    {plan.audience.name} · {plan.audienceSourceLabel ?? view.labels.audienceSource[plan.audience.source]}
                  </span>
                  <span className="mt-0.5 block break-words text-xs text-ink-secondary">
                    主卖点 {plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId)?.title
                      ?? points.find(point => point.id === plan.primaryPointId)?.title ?? plan.primaryPointId}
                    {' · '}候选 {plan.candidates.length} 段
                    {plan.auxiliaryPointIds.length ? ` · 辅助卖点 ${plan.auxiliaryPointIds.length} 个` : ''}
                  </span>
                  {readiness.reasons.length > 0 && <span className="mt-0.5 block break-words text-[11px] text-warn" data-testid={`plan-row-reasons-${plan.id}`}>
                    {readiness.ready ? '不确定：' : '原因：'}{readiness.reasons.slice(0, 2).join('；')}
                  </span>}
                </button>
                <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-hairline pt-1.5 text-[11px]">
                  <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-move-up-${plan.id}`}
                    aria-label={`上移第 ${index + 1} 条选题`} disabled={!editable || busyAction !== null || index === 0}
                    title={plan.locked || plan.source === 'manual' ? '已锁定/人工修改项不参与自动重排；显式上移会提示冲突' : '上移一位（显式重排，仅未锁定 AI 项可移动）'}
                    onClick={() => void movePlan(plan.id, -1)}>上移</button>
                  <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-move-down-${plan.id}`}
                    aria-label={`下移第 ${index + 1} 条选题`} disabled={!editable || busyAction !== null || index === view.plans.length - 1}
                    title={plan.locked || plan.source === 'manual' ? '已锁定/人工修改项不参与自动重排；显式下移会提示冲突' : '下移一位（显式重排，仅未锁定 AI 项可移动）'}
                    onClick={() => void movePlan(plan.id, 1)}>下移</button>
                  <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-delete-${plan.id}`}
                    disabled={!editable || busyAction !== null || ui.deleteConfirmPlanId === plan.id}
                    onClick={() => updateUI({ deleteConfirmPlanId: plan.id })}>删除</button>
                  {ui.deleteConfirmPlanId === plan.id && <>
                    <span className="text-warn">确认删除？</span>
                    <button type="button" className="btn-secondary px-2 py-0.5 text-[11px] text-fail" data-testid={`plan-delete-confirm-${plan.id}`}
                      disabled={!editable || busyAction !== null} onClick={() => void deletePlan(plan.id)}>确认删除</button>
                    <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`plan-delete-cancel-${plan.id}`}
                      onClick={() => updateUI({ deleteConfirmPlanId: null })}>取消</button>
                  </>}
                  <span className="ml-auto text-ink-tertiary">{plan.sourceLabel ?? view.labels.planSource[plan.source]}{plan.locked ? ' · 不参与自动重排' : ''}</span>
                </div>
              </div>
            </li>;
          })}
        </ul>
        {view.gaps.length > 0 && <div data-testid="planning-gaps" aria-label="选题缺口与补救" className="max-h-28 shrink-0 space-y-1 overflow-y-auto rounded-lg border border-warn/30 bg-warn/5 p-1.5 text-[11px] text-ink-secondary">
          {view.gaps.map((gap, index) => {
            const actionable = ['no_checked_facts', 'facts_excluded_by_model', 'empty_assigned_audiences', 'no_platform_counts', 'no_selling_point_library'].includes(gap.code) || gap.code.startsWith('no_templates') || gap.code.startsWith('no_materials');
            return <p key={`${gap.code}:${index}`} className="break-words" data-gap-code={gap.code} data-severity={gap.severity}>
              <span className="mr-1 rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[10px]">{gapSeverityLabel(gap)}</span>
              {gap.message}
              {actionable && <button type="button" className="ml-1 text-[11px] text-accent hover:underline" data-testid={`planning-gap-action-${index}`}
                onClick={() => focusGapTarget(gap)}>
                {gap.code === 'no_checked_facts' || gap.code === 'facts_excluded_by_model' ? '调整卖点'
                  : gap.code === 'empty_assigned_audiences' ? '去选择人群'
                    : gap.code === 'no_platform_counts' ? '去设置条数'
                      : gap.code.startsWith('no_templates') ? '检查模板'
                        : '回准备素材'}
              </button>}
            </p>;
          })}
        </div>}
        <div className="shrink-0 space-y-1.5 border-t border-hairline pt-1.5" data-testid="planning-suggestion-controls">
          <div className="flex flex-wrap items-center gap-2">
            {suggestionAction && ['generate', 'retry', 'fill', 'replace'].includes(suggestionAction.kind)
              ? <button type="button" className="btn-primary text-xs" data-testid="planning-suggest-action"
                disabled={busyAction !== null} onClick={() => void runSuggestions(suggestionAction)}>{suggestionAction.label}</button>
              : <button type="button" className="btn-secondary text-xs" data-testid="planning-suggest-action" disabled
                title={suggestionAction?.reason || '正在生成选题建议'}>{suggestionAction?.label || '生成选题建议'}</button>}
            {runActiveForPoll && <button type="button" className="btn-secondary text-xs" data-testid="planning-cancel-suggestions"
              disabled={cancelling} onClick={() => void cancelSuggestions()}>{cancelling ? '正在停止…' : '取消生成'}</button>}
            {view.plans.length > 0 && <label className="flex min-w-0 items-start gap-1 break-words text-[11px] text-ink-secondary">
              <input type="checkbox" data-testid="planning-replace-unlocked" checked={ui.replaceChecked}
                disabled={!editable || busyAction !== null || generating}
                onChange={event => updateUI({ replaceChecked: event.target.checked })} />
              替换未锁定的 AI 选题（保留人工修改与锁定项）
            </label>}
          </div>
          {suggestionAction && suggestionAction.reason && <p data-testid="planning-suggest-blocked-reason" className="break-words text-[11px] leading-4 text-warn">
            {suggestionAction.reason}
          </p>}
          {outcome && <p role={outcome.kind === 'error' ? 'alert' : 'status'} data-testid="planning-suggestion-outcome"
            className={`break-words rounded-lg border p-1.5 text-[11px] ${outcome.kind === 'error' || outcome.kind === 'stale' ? 'border-warn/40 bg-warn/5 text-warn' : 'border-hairline bg-surface-subtle text-ink-secondary'}`}>
            {outcome.kind === 'reused' ? '复用已有建议（未重复调用模型）：' : outcome.kind === 'stale' ? '回包过期，未写入当前计划：' : outcome.kind === 'error' ? '生成失败：' : ''}{outcome.message}
          </p>}
          {(generating || activeRunSource) && <div role="region" aria-label="选题建议生成进度" data-testid="planning-suggestion-run"
            className="space-y-1 rounded-lg border border-accent/30 bg-accent/5 p-1.5 text-[11px] text-ink-secondary">
            {activeRunSource
              ? <div className="flex flex-wrap items-center gap-2">
                <span role="status" data-testid="planning-run-state" className="font-medium text-ink">{generating && !runPoll ? '正在提交生成请求…' : runStateLabel(activeRunSource)}</span>
                <span data-testid="planning-run-phase">阶段：{generating && !runPoll ? '等待服务端进度' : suggestionPhaseLabel(activeRunSource.progress.phase)}</span>
              </div>
              : <p role="status" data-testid="planning-run-state" className="font-medium text-ink">正在提交生成请求并等待服务端进度…</p>}
            {activeRunSource && <>
              <div role="progressbar" aria-label="选题建议生成进度" aria-valuemin={0} aria-valuemax={Math.max(1, activeRunSource.progress.requestedTotal)}
                aria-valuenow={Math.min(activeRunSource.progress.requestedTotal, activeRunSource.progress.accepted + activeRunSource.progress.rejected)}
                aria-valuetext={`${suggestionPhaseLabel(activeRunSource.progress.phase)}：请求 ${activeRunSource.progress.requestedTotal} 条，已接受 ${activeRunSource.progress.accepted} 条，拒绝 ${activeRunSource.progress.rejected} 条`}
                className="h-1.5 overflow-hidden rounded bg-surface">
                <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round((Math.min(activeRunSource.progress.requestedTotal, activeRunSource.progress.accepted + activeRunSource.progress.rejected) / Math.max(1, activeRunSource.progress.requestedTotal)) * 100))}%` }} />
              </div>
              <p data-testid="planning-run-counts" className="break-words tabular-nums">
                请求 {activeRunSource.progress.requestedTotal} 条 · 已接受 {activeRunSource.progress.accepted} 条 · 拒绝 {activeRunSource.progress.rejected} 条 · 复用已有 {activeRunSource.progress.reusedExisting} 条
                {activeRunSource.model ? ` · 模型 ${activeRunSource.model.name}` : ''}
              </p>
            </>}
            {activeRunSource?.message && <p data-testid="planning-run-message" className="break-words">{activeRunSource.message}</p>}
            {activeRunSource && activeRunSource.issues.length > 0 && <ul data-testid="planning-run-issues" className="max-h-24 space-y-0.5 overflow-y-auto text-warn">
              {activeRunSource.issues.slice(0, 8).map((issue, index) => <li key={`${issue.code}:${index}`} className="break-words">
                {typeof issue.index === 'number' ? `第 ${issue.index + 1} 条：` : ''}{issue.message}{issue.field ? `（${issue.field}）` : ''}
              </li>)}
            </ul>}
          </div>}
          {!activeRunSource && view.suggestionRun && (
            <div data-testid="planning-suggestion-summary" className="space-y-1 rounded-lg border border-hairline bg-surface-subtle p-1.5 text-[11px] text-ink-secondary">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium text-ink" data-testid="planning-run-state">{runStateLabel(view.suggestionRun)}</span>
                <span>阶段：{suggestionPhaseLabel(view.suggestionRun.progress.phase)}</span>
                <span>已接受 {view.suggestionRun.progress.accepted} 条 · 拒绝 {view.suggestionRun.progress.rejected} 条</span>
              </p>
              {view.suggestionRun.message && <p data-testid="planning-run-message" className="break-words">{view.suggestionRun.message}</p>}
              {view.suggestionRun.issues.length > 0 && <ul data-testid="planning-run-issues" className="max-h-24 space-y-0.5 overflow-y-auto text-warn">
                {view.suggestionRun.issues.slice(0, 8).map((issue, index) => <li key={`${issue.code}:${index}`} className="break-words">
                  {typeof issue.index === 'number' ? `第 ${issue.index + 1} 条：` : ''}{issue.message}
                </li>)}
              </ul>}
              {(view.suggestionStale || view.suggestionRun.stale) && <p data-testid="planning-suggestion-stale" className="break-words text-warn">
                选题建议基于旧输入或旧设置：{(view.suggestionStaleReasons.length ? view.suggestionStaleReasons : view.suggestionRun.staleReasons).join('；')}。已有计划与人工修改保留；可调整设置或显式重新生成。
              </p>}
            </div>
          )}
        </div>
        <div className="shrink-0 space-y-1.5 border-t border-hairline pt-1.5" data-testid="planning-write-footer">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[11px] text-ink-secondary">AI 写脚本范围
              <select aria-label="AI 写脚本范围" data-testid="planning-write-scope" value={ui.writeScope}
                disabled={!editable || generating || runActive || busyAction !== null}
                onChange={event => updateUI({ writeScope: event.target.value === 'selected' ? 'selected' : 'ready' })}
                className="rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink">
                <option value="ready">全部已就绪选题（{readyCount} 条）</option>
                <option value="selected">仅当前选中选题{selectedPlan && selectedReadiness?.ready ? '（已就绪）' : '（未就绪，不可写）'}</option>
              </select>
            </label>
            <button type="button" className="btn-primary text-xs" data-testid="planning-write-script"
              disabled={Boolean(writeDisabledReason) || writing} title={writeDisabledReason || `交接 ${writeIds.length} 条已就绪选题计划给写稿入口`}
              onClick={() => void handoffWrite()}>{writing ? '正在交接…' : 'AI 写脚本'}</button>
            <span className="min-w-0 break-words text-[11px] text-ink-secondary" data-testid="planning-write-hint">
              将交接 {writeIds.length} 条已就绪计划 · 写稿入口{writeHandler ? '已绑定' : '未绑定（工单 10）'} · 本页不出正文
            </span>
          </div>
          {writeDisabledReason && <p data-testid="planning-write-disabled-reason" className="break-words text-[11px] leading-4 text-ink-secondary">{writeDisabledReason}</p>}
          {writeError && <p role="alert" data-testid="planning-write-error" className="break-words text-[11px] text-fail">{writeError}</p>}
          {writeNotice && <p role="status" data-testid="planning-write-notice" className="break-words text-[11px] text-ok">{writeNotice}</p>}
        </div>
      </div>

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
              : renderPlanDetail(selectedPlan, selectedReadiness ?? topicPlanReadiness(selectedPlan))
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

  function renderPlanDetail(plan: ViralTopicPlanItemView, readiness: TopicPlanReadiness) {
    const planIndex = view!.plans.findIndex(item => item.id === plan.id);
    const primaryTitle = plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId)?.title
      ?? points.find(point => point.id === plan.primaryPointId)?.title ?? plan.primaryPointId;
    const auxiliaryTitles = plan.auxiliaryPointIds.map(id => plan.selectedFacts.find(fact => fact.factId === id)?.title
      ?? points.find(point => point.id === id)?.title ?? id);
    const originLabel = plan.audienceSourceLabel ?? view!.labels.audienceSource[plan.audience.source];
    return <div className="min-w-0 space-y-2.5" data-testid="planning-detail" data-plan-id={plan.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">选题详情 · 第 {planIndex + 1} 条</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className={`rounded-full border px-1.5 py-0.5 ${readinessClass(readiness.state)}`} data-testid="planning-detail-readiness">{readiness.label}</span>
            <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">{plan.sourceLabel ?? view!.labels.planSource[plan.source]}</span>
            {plan.locked && <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">已锁定</span>}
            {plan.editedByOperator && <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">人工修改</span>}
          </p>
        </div>
        <button type="button" className="btn-secondary text-xs" data-testid="planning-edit-open" data-focus-key={`plan-edit-open:${plan.id}`}
          disabled={!editable || busyAction !== null} onClick={() => startEditPlan(plan)}>编辑本条</button>
      </div>
      {plan.stale && <div role="note" data-testid="planning-detail-stale" className="space-y-0.5 rounded-lg border border-warn/40 bg-warn/5 p-2 text-[11px] text-warn">
        <p className="font-medium">本条依据已过期/待核对（快照保留，不自动改写）：</p>
        <ul className="list-disc space-y-0.5 pl-4">{plan.staleReasons.map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
      </div>}
      {!readiness.ready && <div role="note" data-testid="planning-detail-blocked-reason" className="rounded-lg border border-warn/40 bg-warn/5 p-2 text-[11px] text-warn">
        <p className="font-medium">未就绪原因（不纳入「全部已就绪」写稿范围）：</p>
        <ul className="mt-0.5 list-disc space-y-0.5 pl-4">{(readiness.reasons.length ? readiness.reasons : ['依据不足']).slice(0, 6).map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
      </div>}
      <dl className="grid gap-x-3 gap-y-1.5 text-xs sm:grid-cols-[5.5em_minmax(0,1fr)]">
        <dt className="text-ink-tertiary">买家问题</dt>
        <dd className="min-w-0 break-words font-medium text-ink" data-testid="planning-detail-question">{plan.buyerQuestion}</dd>
        <dt className="text-ink-tertiary">生活场景</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-scene">{plan.scene}</dd>
        <dt className="text-ink-tertiary">痛点/顾虑</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-pain">{plan.painPoint}</dd>
        <dt className="text-ink-tertiary">切入角度</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-angle">{plan.angle}</dd>
        <dt className="text-ink-tertiary">目标人群</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-audience">{plan.audience.name} · {originLabel}</dd>
        <dt className="text-ink-tertiary">主卖点</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-primary">{primaryTitle}</dd>
        <dt className="text-ink-tertiary">辅助卖点</dt>
        <dd className="min-w-0 break-words text-ink-secondary">{auxiliaryTitles.length ? auxiliaryTitles.join('、') : '—'}</dd>
        <dt className="text-ink-tertiary">如何解决</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-solves">{plan.howProductSolves}</dd>
        <dt className="text-ink-tertiary">消费者利益</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-benefit">{plan.benefit}</dd>
        <dt className="text-ink-tertiary">平台/模板</dt>
        <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-template">{plan.platform} · {plan.template.name || plan.template.scriptCode} · {plan.template.title} · 声音 {plan.voiceModeLabel ?? view!.labels.voiceMode[plan.voiceMode]}</dd>
      </dl>

      <details className="rounded-lg border border-hairline bg-surface-subtle p-2 text-xs" data-testid="planning-audience-basis" open>
        <summary className="cursor-pointer font-medium text-ink">人群依据（商品原文事实 → 卖点 → 实拍依据 → 推测 → 不确定）</summary>
        <ol className="mt-1.5 space-y-1.5 pl-4 text-[11px] leading-4 text-ink-secondary" style={{ listStyle: 'decimal' }}>
          <li><span className="font-medium text-ink">商品原文事实：</span>
            {plan.selectedFacts.length > 0
              ? plan.selectedFacts.map(fact => fact.evidenceQuote || fact.factText).filter(Boolean).join('；')
              : '—'}
          </li>
          <li><span className="font-medium text-ink">卖点：</span>{primaryTitle}</li>
          <li><span className="font-medium text-ink">实拍依据：</span>
            {plan.candidates.length > 0 ? plan.candidates.map(candidate => candidate.materialCode).join('、') : '暂无已验证候选画面'}
            {plan.footage.some(item => item.status === 'review') ? '；另有待核对画面' : ''}
            {plan.footage.some(item => item.status === 'pending') ? '；部分要求待对照' : ''}
          </li>
          <li><span className="font-medium text-ink">推测（创作假设，不是调研/订单/使用经历）：</span>
            {plan.audience.name} · {plan.audience.reasoning || `${plan.scene}；${plan.painPoint}`}
          </li>
          <li><span className="font-medium text-ink">不确定：</span>
            {plan.audience.uncertainties.length || plan.uncertainties.length
              ? [...new Set([...plan.audience.uncertainties, ...plan.uncertainties])].join('；')
              : '—'}
          </li>
        </ol>
        <p className="mt-1.5 break-words text-[11px] text-ink-tertiary">{plan.audience.hypothesisNote}</p>
        {plan.audience.uncertainties.length > 0 && <p className="mt-0.5 break-words text-[11px] text-warn">人群不确定项：{plan.audience.uncertainties.join('；')}</p>}
      </details>

      <section className="space-y-1.5" aria-label="选中事实与原文依据">
        <h4 className="text-xs font-semibold text-ink">选中事实与原文依据（{plan.selectedFacts.length} 条）</h4>
        {plan.selectedFacts.length === 0 && <p className="text-[11px] text-ink-secondary">没有事实引用（快照可能来自旧数据）。</p>}
        <ul className="space-y-1.5" data-testid="planning-selected-facts">
          {plan.selectedFacts.map(fact => <li key={fact.factId} className="rounded-lg border border-hairline bg-surface-subtle p-2 text-[11px] leading-4 text-ink-secondary" data-testid={`planning-fact-${fact.factId}`}>
            <p className="font-medium text-ink">{fact.title}
              {fact.factId === plan.primaryPointId && <span className="ml-1 rounded-full border border-accent/40 bg-accent/5 px-1.5 py-0.5 text-[10px] text-accent">主卖点</span>}
            </p>
            <p className="mt-0.5 break-words">卖点事实：{fact.factText || '—'}</p>
            {fact.detail && <p className="mt-0.5 break-words">说明：{fact.detail}</p>}
            <p className="mt-0.5 break-words">商品原文依据：{fact.evidenceQuote || '—'}</p>
            {fact.limits.length > 0 && <ul className="mt-0.5 space-y-0.5 text-warn">
              {fact.limits.map((limit, index) => <li key={index} className="break-words">限定：{limit.text}</li>)}
            </ul>}
            {fact.evidenceRefs.length > 0 && <p className="mt-0.5 break-words text-ink-tertiary">详情页位置：{fact.evidenceRefs.map(ref => `第 ${(ref.pageIndex ?? 0) + 1} 页${ref.tileRef ? ` ${ref.tileRef}` : ''}`).join('、')}</p>}
            <p className="mt-0.5 break-words text-ink-tertiary">来源：卖点库第 {fact.libraryRevision} 版{fact.evidenceGate ? ` · 核验 ${fact.evidenceGate}` : ''}{fact.riskLevel ? ` · 风险 ${fact.riskLevel}` : ''}</p>
          </li>)}
        </ul>
      </section>

      <section className="space-y-1.5" aria-label="候选实拍与限制风险">
        <h4 className="text-xs font-semibold text-ink">候选实拍（{plan.candidates.length} 段，仅配镜线索，不是最终配镜）</h4>
        {plan.candidates.length === 0 && <p className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-[11px] leading-4 text-ink-secondary" data-testid="planning-candidates-empty">
          暂无已验证候选镜头。{plan.boundary.textOnlyNote || plan.boundary.note}
        </p>}
        {plan.candidates.map((candidate, index) => <div key={`${candidate.assetId}:${candidate.requirementId}:${candidate.materialCode}`} className="rounded-lg border border-hairline bg-surface-subtle p-2 text-[11px] leading-4 text-ink-secondary" data-testid={`planning-candidate-${candidate.materialCode}-${index}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{candidate.materialCode}</span>
            <span className="break-all text-ink-secondary">{candidate.fileName}</span>
            <span className="rounded-full border border-ok/40 bg-ok/10 px-1.5 py-0.5 text-[10px] text-ok">已验证候选</span>
            {onLocateMaterial && <button type="button" className="btn-secondary ml-auto px-2 py-0.5 text-[11px]"
              data-testid={`planning-candidate-locate-${candidate.materialCode}-${index}`}
              data-focus-key={`plan-candidate:${plan.id}:${candidate.materialCode}:${index}`}
              onClick={() => handleLocateCandidate(plan, candidate, index)}>看镜头 / 回素材库核对</button>}
          </div>
          <p className="mt-1 break-words">图号 {formatFrameList(candidate.evidenceFrames)} · 原片时间 {formatTimeList(candidate.evidenceTimesUs)}
            {candidate.usableEvidenceFrames.length ? ` · 有效片段内可用图号 ${formatFrameList(candidate.usableEvidenceFrames)}（${formatTimeList(candidate.usableEvidenceTimesUs)}）` : ''}
          </p>
          <p className="mt-0.5 break-words">主体 {candidate.subject || '—'} · 部位 {candidate.part || '—'} · 方向 {candidate.direction || '—'} · 动作 {candidate.observedAction || '—'} · 结果 {candidate.result || '—'}</p>
          <p className="mt-0.5 break-words">支持：{candidate.supportReasons.join('；') || '—'}；原因：{candidate.reasons.join('；') || '—'}</p>
          <p className="mt-0.5 break-words text-ink-tertiary">来源：{candidate.sourceName} · {candidate.sourceHealth}{candidate.sourcePath ? ` · ${candidate.sourcePath}` : ''} · 平台 {candidate.platforms.join('、') || '—'} · 证据版本 {candidate.evidenceVersion}</p>
        </div>)}
        {plan.footage.filter(item => item.status !== 'candidate' && item.status !== 'rejected').length > 0 && <div className="space-y-1 rounded-lg border border-hairline bg-surface p-2 text-[11px] text-ink-secondary" data-testid="planning-footage-gaps">
          <p className="font-medium text-ink">未形成候选的依据 / 风险</p>
          <ul className="space-y-1">
            {plan.footage.filter(item => item.status !== 'candidate' && item.status !== 'rejected').map((item, index) => <li key={`${item.factId}:${item.requirementId ?? 'none'}:${item.materialCode ?? 'none'}:${index}`} className="break-words">
              <span className="rounded-full border border-hairline px-1.5 py-0.5 text-[10px]">{item.status === 'review' ? '待核对' : item.status === 'missing' ? '缺镜' : item.status === 'pending' ? '待对照' : item.status === 'info_only' ? '仅资料' : item.status === 'unmapped' ? '未映射' : item.status}</span>
              {' '}{item.requirementText ? `${item.requirementText}：` : ''}{[...item.uncertainReasons, ...item.reasons, ...item.opposeReasons].filter(Boolean).slice(0, 3).join('；') || '证据不足或尚未对照'}
              {item.requirementId ? `${item.requirementId} · ` : ''}{item.factTitle || ''}
            </li>)}
          </ul>
        </div>}
        <div className="rounded-lg border border-hairline bg-surface p-2 text-[11px] leading-4 text-ink-secondary" data-testid="planning-boundary">
          <p><span className="font-medium text-ink">可讲范围：</span>{plan.boundary.canClaimDemo ? '已有候选画面，可按候选要求的主体/方向/动作说明；未命中或不确定的部分不冒充已拍。' : (plan.boundary.textOnlyNote || '不能声称已实拍演示，仅可写有事实依据的文字说明或补拍。')}</p>
          <p className="mt-0.5"><span className="font-medium text-ink">边界说明：</span>{plan.boundary.note}</p>
          {plan.boundary.needsShoot && <p className="mt-0.5 text-warn">需要补拍或核实对应画面，不能写成已演示。</p>}
          {plan.uncertainties.length > 0 && <div className="mt-0.5">
            <p className="font-medium text-ink">不确定项：</p>
            <ul className="list-disc space-y-0.5 pl-4">{plan.uncertainties.slice(0, 8).map((item, index) => <li key={index} className="break-words">{item}</li>)}</ul>
          </div>}
        </div>
        <details className="rounded-lg border border-hairline bg-surface p-2 text-[11px] text-ink-secondary" data-testid="planning-source-version">
          <summary className="cursor-pointer font-medium text-ink">来源与版本</summary>
          <dl className="mt-1 grid gap-x-2 gap-y-0.5 sm:grid-cols-[6em_minmax(0,1fr)]">
            <dt className="text-ink-tertiary">卖点库</dt><dd className="break-all">{plan.snapshots.libraryId ?? '—'}（第 {plan.snapshots.libraryRevision} 版）</dd>
            <dt className="text-ink-tertiary">素材修订</dt><dd>{plan.snapshots.materialRevision} · 范围指纹 {formatFingerprint(plan.snapshots.materialScopeFingerprint)}</dd>
            <dt className="text-ink-tertiary">输入指纹</dt><dd className="break-all">{formatFingerprint(plan.snapshots.inputFingerprint)}</dd>
            <dt className="text-ink-tertiary">摘要/要求</dt><dd className="break-all">{formatFingerprint(plan.snapshots.summaryFingerprint)} / {formatFingerprint(plan.snapshots.requirementsFingerprint)}</dd>
            <dt className="text-ink-tertiary">生成来源</dt><dd className="break-words">{plan.generation ? `AI 建议 · 运行 ${plan.generation.runId} · 提示词 ${plan.generation.promptVersion}${plan.generation.model ? ` · 模型 ${plan.generation.model.name}` : ''}` : '人工新增/修改'}</dd>
            <dt className="text-ink-tertiary">更新</dt><dd className="break-all">{plan.updatedAt}</dd>
          </dl>
        </details>
      </section>
    </div>;
  }
}
