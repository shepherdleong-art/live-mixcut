'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormulaSettingsView } from '@/lib/live-mixcut/formula/settings-store';
import type { FormulaScriptReadinessView } from '@/lib/live-mixcut/formula/script-readiness';
import type { ViralDraftSelection } from '../viral/ViralDraftReview';
import { FORMULA_DEFAULT_BGM, FORMULA_MAX_OUTPUTS, formulaScriptOwnPlatform, formulaScriptPlatformReady,
  type FormulaBgmMode, type FormulaSettings } from '@/lib/live-mixcut/formula/settings';
import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { defaultFormulaProductionSettings, formulaProductionSettingsError, type FormulaProductionSettings } from '@/lib/live-mixcut/formula/production-settings';
import FormulaProductionSettingsPanel from './FormulaProductionSettingsPanel';
import FormulaExternalNarrationPanel from './FormulaExternalNarrationPanel';
import { defaultFormulaTimingSettings } from '@/lib/live-mixcut/formula/timing-settings';
import { BGM_ACCEPT_EXTENSIONS, bgmTrackCategory, rescanBgmLibraryTracks, uploadBgmLibraryFiles } from '@/lib/live-mixcut/bgm-library-client';
import {
  FORMULA_TRIAL_RULES_LABEL, generationTrialVersions, generationRequestKey,
} from '@/lib/live-mixcut/formula/trial-rules';

async function responseBody<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '请求未完成，请重试');
  return body;
}

function summarizeMissingByCode(
  gap: Pick<FormulaSettingsView['materialAnalysis'], 'missingByCode' | 'reasonsByCode'> | undefined,
  selectedCodes: ReadonlySet<string>,
  fallback: string,
) {
  const missingByCode = gap?.missingByCode ?? {};
  const codes = [...selectedCodes].filter(code => (missingByCode[code] ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const messages = codes.slice(0, 6).map(code => {
    const reasons = [...new Set(gap?.reasonsByCode?.[code])];
    return `${code} · ${reasons.length ? reasons.join('；') : fallback}`;
  });
  if (codes.length > 6) messages.push(`另有 ${codes.length - 6} 个素材编号待处理`);
  return { sources: codes.reduce((count, code) => count + missingByCode[code], 0), summary: messages.join('；') };
}

function productionFromView(next: FormulaSettingsView): ReturnType<typeof defaultFormulaProductionSettings> {
  const savedProduction = next.draft?.settings.production ?? next.saved?.settings.production;
  if (savedProduction) return { ...savedProduction, cover: { mode: 'default', presetIds: [] } };
  const base = defaultFormulaProductionSettings();
  return { ...base, audio: { ...base.audio, mode: next.batchVoiceMode === 'narration' ? 'narration' : 'mixed' } };
}

/** 已保存的共享勾选/份数；签名带保存修订，供另一页签显式保存后回来时识别。 */
function selectionFromView(next: FormulaSettingsView) {
  const previous = next.saved && !next.stale
    ? next.saved.settings.selections : next.scripts.map(row => ({ key: row.key, copies: 1 }));
  const counts = new Map(previous.map(item => [item.key, item.copies]));
  const fixed = new Set(next.fixedCopiesOneKeys);
  return {
    keys: [...new Set(previous.map(item => item.key))],
    copies: Object.fromEntries(next.scripts.map(row => [row.key, fixed.has(row.key) ? '1'
      : String(counts.get(row.key) ?? 1)])),
    signature: JSON.stringify({ stale: next.stale, revision: next.saved?.revision ?? null,
      items: previous.map(item => [item.key, item.copies]).sort() }),
  };
}

type FormulaAudioSettings = FormulaProductionSettings['audio'];

/**
 * 生成设置快照：用于和已保存设置逐字段比较「是否尚未保存」。
 * 只包含会随保存/生成落库的选择（试验开关不随设置保存，不计入）。
 * 认稿确认（viralDraft）也是选择的一部分：保存 / 生成后由核稿流程确认并保存为正式勾选。
 */
function settingsSignatureOf(input: {
  selections: ReadonlyArray<{ key: string; copies: number | string }>;
  platform: string;
  music: FormulaSettings['bgm'];
  production: FormulaProductionSettings;
  viralDraft?: ViralDraftSelection | null;
  fixedCopiesOneKeys: ReadonlySet<string>;
}): string {
  const draft = input.viralDraft ?? null;
  const selections = draft
    ? [...new Set(draft.scriptIds)].sort().map(key => [key, 1] as const)
    : input.selections
      .map(item => [item.key, input.fixedCopiesOneKeys.has(item.key) ? 1 : Number(item.copies)] as const)
      .sort((left, right) => left[0].localeCompare(right[0]));
  return JSON.stringify({
    draft: draft ? { runId: draft.runId, scriptIds: [...new Set(draft.scriptIds)].sort(), updatedAtById: draft.updatedAtById, ready: draft.ready } : null,
    selections,
    platform: input.platform,
    music: input.music,
    production: input.production,
  });
}

function audioImpactText(from: FormulaAudioSettings, to: FormulaAudioSettings, selectedCount: number, externalNarration: boolean): string {
  const parts: string[] = [];
  if (from.mode !== to.mode) {
    if (to.mode === 'narration') {
      parts.push(`声音方式已改为「统一配音」：所选 ${selectedCount} 条脚本的原声口播将静音改由配音，已审正文保留不改；需重新配镜、配音、排时间并重新审核。`);
    } else if (to.mode === 'mixed') {
      parts.push(`声音方式已改为「原声＋配音」：所选 ${selectedCount} 条脚本需按新方式核对口播、重新配镜、配音、排时间并重新审核，已审正文保留不改。`);
    } else {
      parts.push(`声音方式已改为「${to.mode}」：所选 ${selectedCount} 条脚本需重新配镜、配音、排时间并重新审核，已审正文保留不改。`);
    }
  }
  if (JSON.stringify(from.tts) !== JSON.stringify(to.tts) && to.mode !== 'original') {
    parts.push(`配音音色/语速已变更：所选 ${selectedCount} 条脚本将重新合成配音并重排时间；已审文案、镜头、字幕与包装保留，需重新审核。`);
  }
  if (externalNarration && to.mode === 'narration' && from.mode !== 'narration') {
    parts.push('已导入整篇外部录音：所选脚本统一使用外部配音，口播镜头静音只作画面；不改稿，按新方式重新配镜/排时间并重新审核。');
  }
  return parts.join(' ');
}

export default function FormulaGenerationSettings({ aiModelId, projectId, batchId, inputRevision, pendingImport, disabled, onEdit, onGenerated, onInputChanged, onAdjustSelection, onOpenMaterial, selectionRevision = 0, viralDraft, onViralDraftSaved }: {
  projectId: string; batchId: string; inputRevision: number; pendingImport: boolean; disabled: boolean; onEdit: (key: string) => void;
  onGenerated: () => Promise<void>; onInputChanged: () => Promise<void>;
  /** 回审脚本表调整勾选；文案只在审稿处完整编辑。 */
  onAdjustSelection?: () => void;
  /** 从缺口跳到具体素材处理（工单 09）；返回后保留本次勾选与未保存设置。 */
  onOpenMaterial?: (assetId: string, code: string) => void;
  /** 共享勾选在其他页签被改过；只刷新勾选与份数，保留未保存的声音、包装和时长。 */
  selectionRevision?: number;
  aiModelId: string;
  viralDraft: ViralDraftSelection | null;
  onViralDraftSaved: () => void;
}) {
  const [view, setView] = useState<FormulaSettingsView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [platform, setPlatform] = useState<ViralPlatform | ''>('');
  const [music, setMusic] = useState<FormulaSettings['bgm']>({ ...FORMULA_DEFAULT_BGM });
  const [musicCategory, setMusicCategory] = useState('__all__');
  const [musicQuery, setMusicQuery] = useState('');
  const [production, setProduction] = useState(defaultFormulaProductionSettings);
  const [busy, setBusy] = useState(false);
  // 新规则试验开关：默认关闭，只随本次新生成请求体发送；不写进已保存设置，旧设置/旧请求回读仍为未启用。
  const [trialEditorial, setTrialEditorial] = useState(false);
  const [trialCutFit, setTrialCutFit] = useState(false);
  const [trialUnified, setTrialUnified] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [hasExternalNarration, setHasExternalNarration] = useState(false);
  const [readiness, setReadiness] = useState<FormulaScriptReadinessView | null>(null);
  const [readinessError, setReadinessError] = useState('');
  const musicInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/settings?projectId=${encodeURIComponent(projectId)}`
    + (viralDraft?.runId ? `&draftRunId=${encodeURIComponent(viralDraft.runId)}` : '');
  const readinessUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-readiness?projectId=${encodeURIComponent(projectId)}`;
  const useExternalNarration = !viralDraft && hasExternalNarration;
  const canTryUnified = !useExternalNarration && production.audio.mode === 'narration';
  const effectiveProduction = useExternalNarration && production.audio.mode !== 'narration'
    ? { ...production, audio: { ...production.audio, mode: 'narration' as const } }
    : production;
  // 已保存快照来自视图里服务端保存的设置；未保存/过期/没有保存记录都没有干净快照。
  const savedFixedCopiesOne = new Set(view?.fixedCopiesOneKeys ?? []);
  const savedSignature = view?.draft && viralDraft
    ? settingsSignatureOf({
        selections: [], viralDraft: { runId: view.draft.runId, scriptIds: Object.keys(view.draft.updatedAtById),
          updatedAtById: view.draft.updatedAtById, ready: true },
        platform: view.draft.settings.platform ?? '', music: view.draft.settings.bgm,
        production: productionFromView(view), fixedCopiesOneKeys: savedFixedCopiesOne,
      })
    : view?.saved && !view.stale
    ? settingsSignatureOf({
        selections: view.saved.settings.selections,
        platform: view.saved.settings.platform ?? '',
        music: view.saved.settings.bgm,
        production: productionFromView(view),
        fixedCopiesOneKeys: savedFixedCopiesOne,
      })
    : '';
  const localSignature = settingsSignatureOf({
    selections: [...selected].map(key => ({ key, copies: copies[key] ?? 1 })),
    platform,
    music,
    production: effectiveProduction,
    viralDraft,
    fixedCopiesOneKeys: savedFixedCopiesOne,
  });
  const dirty = !savedSignature || localSignature !== savedSignature;
  const handleExternalAudioChange = useCallback((hasExternalAudio: boolean) => {
    setHasExternalNarration(hasExternalAudio);
  }, []);
  const serverSelectionRef = useRef('');
  const apply = useCallback((next: FormulaSettingsView, preserveLocal = false) => {
    setView(next);
    const selection = selectionFromView(next);
    if (preserveLocal) {
      // 往返处理素材会让输入版本变化；正在调整、尚未保存的声音、包装和时长
      // 必须留在界面上，只刷新素材就绪和版本号。另一页签已保存的新勾选仍要同步。
      if (selection.signature !== serverSelectionRef.current) {
        serverSelectionRef.current = selection.signature;
        setSelected(new Set(selection.keys));
        setCopies(selection.copies);
      }
      return;
    }
    serverSelectionRef.current = selection.signature;
    setSelected(new Set(selection.keys));
    setCopies(selection.copies);
    setPlatform(next.draft?.settings.platform ?? (next.saved && !next.stale ? next.saved.settings.platform ?? '' : ''));
    setMusic(next.draft?.settings.bgm ?? next.saved?.settings.bgm ?? { ...FORMULA_DEFAULT_BGM });
    // 包装与封面是一体的：封面跟随包装模板，不再单独保存封面预设。
    setProduction(productionFromView(next));
  }, []);
  // 未保存标记放进 ref，输入版本变化时不因为闭包旧值丢掉本地改动。
  const dirtyRef = useRef(dirty);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  const lastInputRevision = useRef<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const previousRevision = lastInputRevision.current;
    lastInputRevision.current = inputRevision;
    const preserve = previousRevision !== null && previousRevision !== inputRevision && dirtyRef.current;
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(responseBody<FormulaSettingsView>).then(next => {
      if (!controller.signal.aborted) apply(next, preserve);
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    return () => controller.abort();
  }, [url, inputRevision, apply]);

  // 审脚本表改了勾选后只同步选择；声音、包装、时长等未保存改动保持原样。
  const lastSelectionRevision = useRef(selectionRevision);
  useEffect(() => {
    if (lastSelectionRevision.current === selectionRevision) return;
    lastSelectionRevision.current = selectionRevision;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(url, { cache: 'no-store', signal: controller.signal }).then(responseBody<FormulaSettingsView>).then(next => {
        if (controller.signal.aborted) return;
        setView(next);
        const selection = selectionFromView(next);
        if (!dirtyRef.current) {
          serverSelectionRef.current = selection.signature;
          setSelected(new Set(selection.keys));
          setCopies(selection.copies);
          setPlatform(next.draft?.settings.platform ?? (next.saved && !next.stale ? next.saved.settings.platform ?? '' : ''));
          setMusic(next.draft?.settings.bgm ?? next.saved?.settings.bgm ?? { ...FORMULA_DEFAULT_BGM });
          setProduction(productionFromView(next));
        } else if (selection.signature !== serverSelectionRef.current) {
          // 审脚本表/「只选可生成」等页签已保存新的勾选或份数：必须同步过来，
          // 但本页未保存的声音、包装、平台和时长设置继续保留。
          serverSelectionRef.current = selection.signature;
          setSelected(new Set(selection.keys));
          setCopies(selection.copies);
        } else {
          // 未保存的勾选/份数与声音包装设置一样保留；脚本列表若删除了旧键，只剔除失效项。
          const validKeys = new Set(next.scripts.map(row => row.key));
          setSelected(current => new Set([...current].filter(key => validKeys.has(key))));
          setCopies(current => Object.fromEntries(next.scripts.map(row => [row.key,
            row.key in current ? current[row.key]! : next.fixedCopiesOneKeys.includes(row.key) ? '1' : '1'])));
        }
      }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [selectionRevision, url]);

  // 即时勾选要覆盖刚才在界面上的改动：每次都把当前勾选传给只读判断，不只看已保存结果。
  const selectedKeyList = [...selected].sort().join(',');
  // 音色也是「界面当前选择」：刚选、还没保存时不能因为已存设置里没有就挡住生成。
  const voiceChosen = Boolean(effectiveProduction.audio.tts?.providerId && effectiveProduction.audio.tts?.voice);
  const hasViralDraft = Boolean(viralDraft);
  useEffect(() => {
    if (hasViralDraft) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const query = [...selected].map(key => `key=${encodeURIComponent(key)}`).join('&');
      const voiceQuery = voiceChosen ? '&voice=1' : '';
      const platformQuery = `&platform=${encodeURIComponent(platform)}`;
      void fetch(`${readinessUrl}${query ? `&${query}` : ''}${voiceQuery}${platformQuery}`, { cache: 'no-store', signal: controller.signal })
        .then(responseBody<FormulaScriptReadinessView>)
        .then(next => { if (!controller.signal.aborted) { setReadiness(next); setReadinessError(''); } })
        .catch(err => { if (!controller.signal.aborted) setReadinessError(err instanceof Error ? err.message : '读取脚本可生成状态失败'); });
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 勾选内容由 selectedKeyList 代表，避免每次渲染重取
  }, [readinessUrl, selectedKeyList, inputRevision, voiceChosen, hasViralDraft, platform]);

  async function onlyReady() {
    if (!view || !view.scriptsSessionId || busy) return;
    const keys = [...selected];
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await responseBody<{ kept: string[]; removed: string[]; message: string }>(await fetch(
        readinessUrl.replace('/script-readiness?', '/script-readiness?'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'only_ready', selected: keys,
            expectedInputRevision: view.inputRevision, expectedSettingsRevision: view.saved?.revision ?? 0,
            scriptsSessionId: view.scriptsSessionId }),
        }));
      // 只调整勾选：保留下来的脚本沿用原份数，声音与包装不动。
      setSelected(new Set(result.kept));
      setMessage(result.message);
      const query = result.kept.map(key => `key=${encodeURIComponent(key)}`).join('&');
      setReadiness(await responseBody<FormulaScriptReadinessView>(await fetch(
        `${readinessUrl}${query ? `&${query}` : ''}${voiceChosen ? '&voice=1' : ''}&platform=${encodeURIComponent(platform)}`,
        { cache: 'no-store' })));
    } catch (err) { setError(err instanceof Error ? err.message : '没有可一键保留的脚本'); }
    finally { setBusy(false); }
  }

  async function reload() {
    setBusy(true); setError(''); setMessage('');
    try { apply(await responseBody<FormulaSettingsView>(await fetch(url, { cache: 'no-store' }))); }
    catch (err) { setError(err instanceof Error ? err.message : '读取失败'); }
    finally { setBusy(false); }
  }
  async function persistSettings(base: FormulaSettingsView, selections?: Array<{ key: string; copies: number }>): Promise<FormulaSettingsView> {
    if (!base.scriptsSessionId) throw new Error('请先确认脚本和生成设置。');
    const fixed = new Set(base.fixedCopiesOneKeys);
    const chosen = selections ?? base.scripts.filter(row => selected.has(row.key)).map(row => ({
      key: row.key, copies: fixed.has(row.key) ? 1 : Number(copies[row.key]),
    }));
    return responseBody<FormulaSettingsView>(await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedInputRevision: base.inputRevision, expectedSettingsRevision: base.saved?.revision ?? 0,
        scriptsSessionId: base.scriptsSessionId, settings: { selections: chosen, platform: platform || null,
          bgm: music, production: effectiveProduction, timing: defaultFormulaTimingSettings() } }) }));
  }
  async function save() {
    if (!view || busy || submitting.current || (!viralDraft && !view.scriptsSessionId)) return;
    submitting.current = true;
    setBusy(true); setError(''); setMessage('');
    try {
      const beforeAudio: FormulaAudioSettings = view.draft?.settings.production.audio ?? view.saved?.settings.production.audio
        ?? { mode: view.batchVoiceMode, tts: null };
      if (viralDraft) {
        if (!viralDraft.ready) throw new Error('所选已审稿有空白正文或标题，请先补全并保存。');
        const saved = await responseBody<FormulaSettingsView>(await fetch(url, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId: viralDraft.runId, updatedAtById: viralDraft.updatedAtById,
            expectedInputRevision: view.inputRevision, expectedDraftRevision: view.draft?.revision ?? 0,
            settings: { selections: viralDraft.scriptIds.map(key => ({ key, copies: 1 })), platform: platform || null,
              bgm: music, production: effectiveProduction, timing: defaultFormulaTimingSettings() } }),
        }));
        apply(saved);
        const afterAudio = saved.draft?.settings.production.audio ?? effectiveProduction.audio;
        const impact = audioImpactText(beforeAudio, afterAudio, viralDraft.scriptIds.length, hasExternalNarration);
        setMessage(`设置已保存，尚未开始制作。${impact}`);
      } else {
        const next = await persistSettings(view);
        apply(next);
        const afterAudio = next.saved?.settings.production.audio ?? effectiveProduction.audio;
        const impact = audioImpactText(beforeAudio, afterAudio, next.saved?.settings.selections.length ?? selected.size, hasExternalNarration);
        setMessage(`设置已保存，尚未开始制作。${impact}`);
      }
    } catch (err) { setError(err instanceof Error ? err.message : '设置未保存'); }
    finally { setBusy(false); submitting.current = false; }
  }

  async function prepareDraftSettings(draft: ViralDraftSelection): Promise<FormulaSettingsView> {
    const query = new URLSearchParams({ projectId, batchId, prepare: '1' });
    const result = await responseBody<{ confirmation: { sessionId: string }; scriptNumbers: string[] }>(await fetch(
      `/api/live-mixcut/viral/review/confirm?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: draft.runId, scriptIds: draft.scriptIds, updatedAtById: draft.updatedAtById, providerId: aiModelId }),
      }));
    const current = await responseBody<FormulaSettingsView>(await fetch(url, { cache: 'no-store' }));
    const numbers = new Set(result.scriptNumbers);
    const selections = current.scripts.filter(row => numbers.has(row.scriptNumber)).map(row => ({ key: row.key, copies: 1 }));
    if (current.scriptsSessionId !== result.confirmation.sessionId || selections.length !== draft.scriptIds.length) {
      throw new Error('脚本表已更新，请返回审脚本表重新核对选择。');
    }
    const saved = await persistSettings(current, selections);
    onViralDraftSaved();
    await onInputChanged();
    return saved;
  }

  async function generate() {
    if (locked || invalidSettings || generateBlocked || submitting.current || !view) return;
    submitting.current = true; setBusy(true); setError(''); setMessage('');
    try {
      // 旧设置若还保留独立封面预设，按新的“封面跟随包装”规则重新保存。
      const coverFollowsPackaging = view.saved?.settings.production.cover.mode === 'default';
      const productionNeedsSave = useExternalNarration && view.saved?.settings.production.audio.mode !== 'narration';
      const needsSave = dirty || !view.saved || !coverFollowsPackaging || productionNeedsSave;
      if (viralDraft) setMessage('正在按勾选的脚本逐句配镜…');
      const saved = viralDraft ? await prepareDraftSettings(viralDraft) : needsSave ? await persistSettings(view) : view;
      apply(saved);
      if (!saved.saved) throw new Error('生成设置尚未保存，请重试。');
      const versions = generationTrialVersions({ editorial: trialEditorial, cutFit: trialCutFit,
        unified: trialUnified && canTryUnified, mode: saved.saved.settings.production.audio.mode, external: useExternalNarration });
      await responseBody(await fetch(url.replace('/settings?', '/generation?'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settingsId: saved.saved.id, expectedInputRevision: saved.inputRevision,
          requestKey: generationRequestKey(`generate:${saved.saved.id}:${saved.inputRevision}`, versions),
          ...versions }) }));
      setView({ ...saved, editable: false }); setMessage('已开始制作。可在进度中查看明细，成片就绪后可进入审片。');
      await onGenerated();
    } catch (err) { setMessage(''); setError(err instanceof Error ? err.message : '制作未能开始，请重试。'); }
    finally { setBusy(false); submitting.current = false; }
  }
  async function scanMusic() {
    if (busy || disabled) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const nextTracks = await rescanBgmLibraryTracks();
      setView(current => current ? { ...current, tracks: nextTracks } : current);
      setMessage(`曲库已刷新，共 ${nextTracks.length} 首；当前脚本选择和份数保留。`);
    } catch (err) { setError(err instanceof Error ? err.message : '曲库扫描失败'); }
    finally { setBusy(false); }
  }
  async function addMusic(files: File[]) {
    if (!files.length || busy || disabled) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await uploadBgmLibraryFiles(files);
      setView(current => current ? { ...current, tracks: result.tracks } : current);
      setMessage(`已导入 ${result.imported.length} 首，已复用 ${result.reused.length} 首，失败 ${result.errors.length} 首（曲库共 ${result.tracks.length} 首）。当前脚本、份数和音乐选择保留。`);
      setError(result.errors.map(item => `${item.filename}：${item.message}`).join('\n'));
    } catch (err) { setError(err instanceof Error ? err.message : '音乐导入未完成，请重试。'); }
    finally { setBusy(false); }
  }
  function changeMode(mode: FormulaBgmMode) {
    setMusic({ mode, trackIds: [] }); setMessage('');
  }

  const pendingScripts = !viralDraft && (pendingImport || view?.hasPendingScripts);
  const locked = disabled || busy || !view || !view.editable || view.inputRevision !== inputRevision || pendingScripts;
  const fixedCopiesOne = new Set(view?.fixedCopiesOneKeys ?? []);
  const invalidCopies = !viralDraft && [...selected].some(key => !fixedCopiesOne.has(key)
    && (!Number.isSafeInteger(Number(copies[key])) || Number(copies[key]) < 1));
  const selectedCount = viralDraft?.scriptIds.length ?? selected.size;
  const total = viralDraft?.scriptIds.length ?? [...selected].reduce((sum, key) =>
    sum + (fixedCopiesOne.has(key) ? 1 : Number(copies[key]) || 0), 0);
  const hasScripts = viralDraft ? selectedCount > 0 : !!view?.scripts.length;
  const tracks = view?.tracks ?? [];
  const musicCategories = (() => {
    const counts = new Map<string, number>();
    for (const track of tracks) {
      const cat = bgmTrackCategory(track.relativePath) || '__uncategorized__';
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const entries = [...counts.entries()].sort((a, b) => {
      if (a[0] === '__uncategorized__') return 1;
      if (b[0] === '__uncategorized__') return -1;
      return a[0].localeCompare(b[0], 'zh-Hans-CN');
    });
    return entries.length > 1 || (entries.length === 1 && entries[0]![0] !== '__uncategorized__') ? entries : [];
  })();
  const filteredTracks = tracks.filter(track => {
    if (musicCategory !== '__all__') {
      const cat = bgmTrackCategory(track.relativePath) || '__uncategorized__';
      if (cat !== musicCategory) return false;
    }
    const keyword = musicQuery.trim().toLowerCase();
    if (!keyword) return true;
    return track.filename.toLowerCase().includes(keyword) || track.relativePath.toLowerCase().includes(keyword);
  });
  const productionError = view ? formulaProductionSettingsError(effectiveProduction, view.productionOptions) : '';
  const externalNarrationError = useExternalNarration && effectiveProduction.audio.mode !== 'narration'
    ? '这些脚本已有整篇外部配音，请使用“统一配音”后再生成。'
    : '';
  const savedAudio: FormulaAudioSettings = view?.draft?.settings.production.audio ?? view?.saved?.settings.production.audio
    ?? { mode: view?.batchVoiceMode ?? 'mixed', tts: null };
  const audioImpact = view && (audioImpactText(savedAudio, effectiveProduction.audio, selectedCount, hasExternalNarration))
    || '';
  const missingTracks = music.trackIds.some(id => !tracks.some(track => track.id === id));
  const musicError = music.mode === 'auto' && !tracks.length ? '曲库为空，请先导入音乐或改为不加音乐。'
    : music.mode === 'manual' && !music.trackIds.length ? '请至少选择一首音乐，或改为不加音乐。'
      : music.mode === 'manual' && missingTracks ? '有已选音乐不在当前曲库，请重新选择或改为不加音乐。' : '';
  const selectedScripts = viralDraft ? [] : (view?.scripts ?? []).filter(row => selected.has(row.key));
  const missingPlatform = selectedScripts.some(row => !formulaScriptPlatformReady(row));
  const platformError = missingPlatform && !platform
    ? '所选脚本缺少平台，请在生成设置中统一选择平台后再生成。' : '';
  const invalidSettings = (!viralDraft && !view?.scriptsSessionId) || !selectedCount || invalidCopies || total > FORMULA_MAX_OUTPUTS
    || !!musicError || !!productionError || !!externalNarrationError || !!platformError;
  const selectedCodes = new Set(selectedScripts.flatMap(row => row.codes));
  const analysisMissing = summarizeMissingByCode(view?.materialAnalysis, selectedCodes, '缺少画面分析或有效片段');
  const analysisBlocked = analysisMissing.sources > 0;
  // 口播区间：声音方式为「原声＋配音」时缺了就拦；统一配音只把口播当画面用，不拦。
  const speechMissing = summarizeMissingByCode(view?.voiceoverSpeech, selectedCodes, '没有可用的口播原声区间');
  const speechBlocked = effectiveProduction.audio.mode === 'mixed' && speechMissing.sources > 0;
  // 逐条状态以即时勾选为准；读取完成前退回原有素材检查，不让按钮提前放行。
  const readyCount = readiness?.counts.ready ?? 0;
  const blockedCount = readiness?.counts.blocked ?? 0;
  const allSelectedReady = Boolean(readiness) && readiness!.counts.selected > 0 && blockedCount === 0;
  const globalBlocked = Boolean(readiness?.globalIssues.length);
  const canOnlyReady = Boolean(readiness) && readyCount > 0 && blockedCount > 0 && !globalBlocked;
  // 就绪结果还没回来时不能放行「生成」：generate() 会静默返回，点了像没反应。
  const generateBlocked = viralDraft ? !viralDraft.ready
    : !readiness || analysisBlocked || speechBlocked || globalBlocked || !allSelectedReady || !!platformError;

  return <section className="card space-y-4 p-4" aria-label="生成设置">
    <div><h2 className="text-base font-semibold text-ink">选择脚本与生成设置</h2>
      <p className="mt-1 text-sm text-ink-secondary">点「生成」会保存当前设置并开始制作。每批最多制作 1,000 条成片。</p></div>
    {error && <p role="alert" className="whitespace-pre-wrap text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message.startsWith('设置已保存，尚未开始制作。')
      ? <><span>设置已保存，尚未开始制作。</span>{message.slice('设置已保存，尚未开始制作。'.length)}</> : message}</p>}
    {!view ? <p className="text-sm text-ink-secondary">正在读取生成设置…</p> : <>
      {!view.editable && <p className="text-sm text-ink-secondary">当前批次已开始制作，设置只读。</p>}
      {!viralDraft && view.stale && <p role="status" className="text-sm text-warn">脚本已更新，请按当前脚本重新选择并保存设置。</p>}
      {pendingScripts && <p className="text-sm text-ink-secondary">请先确认上方的脚本预览，再设置份数和音乐；此前已保存的设置仍保留。</p>}
      {!viralDraft && !view.scripts.length && <p className="text-sm text-ink-secondary">确认脚本表后，即可选择脚本和份数。</p>}
      {!viralDraft && view.viralConfirmed && <p className="text-sm text-ink-secondary">AI 稿每行固定 1 份；追加的手写成稿仍可单独设置份数。旧稿没有匹配结果的细节句会从已分析素材中重新选镜，保留手动指定。</p>}
      {!pendingScripts && (viralDraft || hasScripts) && <>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-ink" data-testid="settings-selection-summary">已选 {selectedCount} 条脚本，共 {total} 份</p>
          {onAdjustSelection && <button type="button" className="btn-secondary" disabled={busy} onClick={onAdjustSelection}>调整选择</button>}
          <span className="text-xs text-ink-tertiary">完整文案只在「审脚本表」里编辑。</span>
        </div>
        {(invalidCopies || total > FORMULA_MAX_OUTPUTS || !selectedCount) && <p className="text-sm text-fail">
          {!selectedCount ? '请至少选择一条脚本。' : invalidCopies ? '份数须为正整数，请检查已选脚本。' : '已超过每批 1,000 份，请减少份数或拆批。'}
        </p>}
        {!viralDraft && <details className="rounded-lg border border-hairline p-3">
          <summary className="cursor-pointer text-sm text-ink-secondary">查看所选脚本与份数</summary>
          <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b border-hairline text-ink-secondary"><th className="p-2">序号</th><th className="p-2">平台</th><th className="p-2">份数</th><th className="p-2">操作</th></tr></thead>
            <tbody>{view.scripts.filter(row => selected.has(row.key)).map(row => <tr key={row.key} className="border-b border-hairline align-top text-ink">
              <td className="p-2">{row.scriptNumber}</td>
              <td className="p-2">{formulaScriptPlatformReady(row)
                ? formulaScriptOwnPlatform(row.platform) ?? `${row.platform}（不限）`
                : platform ? `${platform}（统一）` : '待选择'}</td>
              <td className="p-2"><input type="number" min={1} max={FORMULA_MAX_OUTPUTS} step={1} aria-label={`脚本 ${row.scriptNumber} 份数`} value={fixedCopiesOne.has(row.key) ? '1' : copies[row.key] ?? '1'} disabled={locked || fixedCopiesOne.has(row.key)}
                onChange={event => { setCopies(previous => ({ ...previous, [row.key]: event.target.value })); setMessage(''); }} className="w-20 rounded-lg border border-hairline bg-surface p-2 text-ink disabled:opacity-40" /></td>
              <td className="p-2"><button type="button" className="btn-secondary whitespace-nowrap" disabled={locked} onClick={() => onEdit(row.key)}>修改脚本 {row.scriptNumber}</button></td>
            </tr>)}
            {!selected.size && <tr><td colSpan={4} className="p-3 text-sm text-ink-secondary">还没有勾选脚本。点「调整选择」回审脚本表。</td></tr>}
            </tbody>
          </table>
          </div>
        </details>}
      </>}
      {!viralDraft && !pendingScripts && hasScripts && (missingPlatform || platform) && <section aria-label="统一平台设置"
        className="space-y-2 rounded-lg border border-hairline p-3">
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor={`formula-platform-${batchId}`} className="text-sm font-medium text-ink">统一平台</label>
          <select id={`formula-platform-${batchId}`} data-testid="settings-platform-select" aria-label="统一平台"
            className="input-field max-w-56" value={platform} disabled={locked}
            onChange={event => { setPlatform(event.target.value as ViralPlatform | ''); setMessage(''); }}>
            <option value="">请选择平台</option>
            {VIRAL_PLATFORMS.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <p className="text-xs text-ink-secondary">缺少平台的新稿统一使用这个平台；已有有效平台的旧稿保持原平台，不会被覆盖。</p>
        {platformError && <p role="alert" className="text-sm text-fail">{platformError}</p>}
      </section>}
      <FormulaProductionSettingsPanel value={effectiveProduction} options={view.productionOptions} disabled={locked || !hasScripts} groupId={batchId}
        forceNarration={useExternalNarration}
        onChange={next => { setProduction(next); setMessage(''); }} />
      {audioImpact && <p role="status" data-testid="voice-mode-impact"
        className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-xs leading-relaxed text-warn">{audioImpact}</p>}
      <section aria-label="背景音乐" className="space-y-2 border-t border-hairline pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium text-ink">背景音乐（配乐）</h3>
            <p className="text-xs text-ink-secondary">当前共享曲库共 {tracks.length} 首可用配乐。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input ref={musicInput} type="file" multiple accept={BGM_ACCEPT_EXTENSIONS} aria-label="导入背景音乐文件" className="hidden" onChange={event => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void addMusic(files);
            }} />
            <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => musicInput.current?.click()}>导入音乐</button>
            <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => void scanMusic()}>重新扫描曲库</button>
          </div>
        </div>
        <p className="text-xs text-ink-tertiary">支持 MP3、WAV、M4A、AAC、FLAC、OGG（导入后全工作台共用）；如需指定本机或共享盘目录自动整库抓取，可在顶部「辅助 AI 设置 → 配乐曲库」配置路径。</p>
        <fieldset disabled={locked || !hasScripts} className="space-y-2 pt-1">
          <legend className="sr-only">背景音乐分配方式</legend>
          <div className="flex flex-wrap gap-4">{([['none', '不加音乐'], ['auto', '自动分配'], ['manual', '手动选音乐']] as const).map(([mode, label]) => <label key={mode} className="flex items-center gap-2 text-sm text-ink">
            <input type="radio" name={`formula-bgm-${batchId}`} checked={music.mode === mode} onChange={() => changeMode(mode)} />{label}
          </label>)}</div>
          {music.mode === 'none' ? <p className="text-xs text-ink-secondary">不添加背景音乐。原声和配音由声音设置决定；需要时可随时切换为自动分配或手动选音乐。</p> : <>
            <p className="text-xs text-ink-secondary">{music.mode === 'auto' ? '从当前可用曲库自动分配；开始制作时会核验并保存候选曲目。' : '从下面勾选的音乐中分配。'}</p>
            {music.mode === 'manual' && <>
              {tracks.length > 0 && <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  {tracks.length > 10 && <input type="search" aria-label="筛选可选音乐" value={musicQuery}
                    onChange={event => setMusicQuery(event.target.value)} placeholder="搜索曲名或风格…"
                    className="input-field h-8 w-48 text-xs" />}
                  <button type="button" className="btn-secondary" onClick={() => {
                    const merged = [...new Set([...music.trackIds, ...filteredTracks.map(track => track.id)])];
                    setMusic({ mode: 'manual', trackIds: merged }); setMessage('');
                  }}>全选当前列表（{filteredTracks.length}）</button>
                  <button type="button" className="btn-secondary" onClick={() => { setMusic({ mode: 'manual', trackIds: [] }); setMessage(''); }}>清空音乐选择</button>
                  <span className="text-xs text-ink-tertiary">已选 {music.trackIds.length} 首</span>
                </div>
                {musicCategories.length > 0 && <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => setMusicCategory('__all__')}
                    className={`rounded-full border px-2 py-0.5 text-xs ${musicCategory === '__all__' ? 'border-accent bg-accent-tint/15 font-medium text-ink' : 'border-hairline text-ink-secondary'}`}>
                    全部 ({tracks.length})
                  </button>
                  {musicCategories.map(([cat, count]) => <button key={cat} type="button" onClick={() => setMusicCategory(cat)}
                    className={`rounded-full border px-2 py-0.5 text-xs ${musicCategory === cat ? 'border-accent bg-accent-tint/15 font-medium text-ink' : 'border-hairline text-ink-secondary'}`}>
                    {cat === '__uncategorized__' ? '未分类' : cat} ({count})
                  </button>)}
                </div>}
              </div>}
              <div className="max-h-56 space-y-2 overflow-auto rounded-lg border border-hairline p-2">{filteredTracks.slice(0, 200).map(track => {
                const cat = bgmTrackCategory(track.relativePath);
                return <label key={track.id} className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" aria-label={`选择音乐 ${track.filename}`} checked={music.trackIds.includes(track.id)} onChange={event => {
                    setMusic(previous => ({ mode: 'manual', trackIds: event.target.checked ? [...previous.trackIds, track.id] : previous.trackIds.filter(id => id !== track.id) })); setMessage('');
                  }} /><span className="truncate">{track.filename}</span>
                  <span className="shrink-0 text-xs text-ink-tertiary">{cat ? `${cat} · ` : ''}{Math.round(track.durationUs / 1_000_000)} 秒</span>
                </label>;
              })}
              {filteredTracks.length > 200 && <p className="text-xs text-ink-tertiary">当前显示前 200 首，请按分类或关键词缩小范围。</p>}
              </div>
            </>}
          </>}
          {musicError && <p className="text-sm text-fail">{musicError}</p>}
        </fieldset>
      </section>
      {!viralDraft && <FormulaExternalNarrationPanel projectId={projectId} batchId={batchId}
        selectedScriptKeys={[...selected]} scriptsSessionId={view.scriptsSessionId} disabled={locked || !view.scripts.length}
        onInputChanged={onInputChanged} onHasExternalAudioChange={handleExternalAudioChange} />}
      {productionError && <p className="text-sm text-fail">{productionError}</p>}
      {externalNarrationError && <p className="text-sm text-fail">{externalNarrationError}</p>}
      {!viralDraft && readinessError && <p role="alert" className="text-sm text-fail">{readinessError}</p>}
      {!viralDraft && readiness && readiness.globalIssues.length > 0 && <ul role="status" className="space-y-1 text-sm text-warn"
        data-testid="settings-global-issues">
        {readiness.globalIssues.map((issue, index) => <li key={index}>{issue}</li>)}
      </ul>}
      {!viralDraft && readiness && readiness.counts.selected > 0 && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3"
        data-testid="settings-readiness">
        <p className="text-sm text-ink" data-testid="settings-readiness-summary">
          当前勾选 {readiness.counts.selected} 条 · 共 {readiness.counts.selectedCopies} 份 ·
          可生成 {readiness.counts.ready} 条{readiness.counts.blocked ? ` · 有缺口 ${readiness.counts.blocked} 条` : ''}
        </p>
        {readiness.counts.blocked > 0 && <ul className="space-y-1 text-xs">
          {readiness.scripts.filter(script => script.state === 'blocked').map(script => <li key={script.key}
            className="rounded border border-hairline bg-surface p-2" data-testid="settings-blocked-script">
            <p className="text-sm text-ink">脚本 {script.scriptNumber}
              {script.scriptReasons.length ? <span className="ml-1 text-warn">{script.scriptReasons.join('；')}</span> : null}
            </p>
            {script.gaps.map(gap => <p key={`${script.key}:${gap.code}`} className="mt-1 text-ink-secondary">
              {gap.code} · {gap.kind === 'speech_pending' && gap.reasons.length
                ? gap.reasons.join('；')
                : [gap.label, gap.reasons.join('；')].filter(Boolean).join('：')}
              {gap.assetIds.length > 0 && onOpenMaterial && <button type="button" className="ml-2 text-accent underline"
                disabled={locked} onClick={() => onOpenMaterial(gap.assetIds[0]!, gap.code)}>
                去处理这段素材
              </button>}
              {!gap.assetIds.length && onAdjustSelection && <button type="button" className="ml-2 text-accent underline"
                onClick={onAdjustSelection}>回审脚本表改稿</button>}
            </p>)}
          </li>)}
        </ul>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary" data-testid="settings-only-ready"
            disabled={locked || !canOnlyReady} onClick={() => void onlyReady()}>
            只选可生成的 {readyCount} 条
          </button>
          {onAdjustSelection && <button type="button" className="btn-secondary" onClick={onAdjustSelection}>调整选择</button>}
          {readiness.counts.blocked > 0 && readiness.counts.ready === 0 && <span className="text-xs text-warn">
            所选全部有缺口，保留原勾选；请先处理上面列出的素材或改稿。
          </span>}
        </div>
        <p className="text-xs text-ink-tertiary">
          缺口段数按绑定计；同一段素材被多条脚本引用只算一次（当前 {readiness.missingSources} 段，影响 {readiness.affectedScripts} 条脚本）。
        </p>
      </div>}
      {analysisBlocked && <p role="status" className="text-sm text-warn">{analysisMissing.summary}。</p>}
      {speechBlocked && <p role="status" className="text-sm text-warn">{speechMissing.summary}。</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={locked || invalidSettings || generateBlocked} onClick={() => void generate()}>{busy ? '处理中…' : '生成'}</button>
        <button type="button" className="btn-secondary" disabled={locked || invalidSettings || (Boolean(viralDraft) && !viralDraft!.ready)} onClick={() => void save()}>保存生成设置</button>
        <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => void reload()}>重新读取设置</button>
        <span className="text-xs text-ink-secondary">{dirty ? '当前设置尚未保存' : '设置已保存'}</span>
      </div>
      <fieldset disabled={locked} className="space-y-1 rounded-lg border border-hairline bg-surface-subtle p-3">
        <legend className="text-sm text-ink">{FORMULA_TRIAL_RULES_LABEL}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-ink">
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="trial-new-rules-toggle" checked={trialEditorial}
              onChange={event => setTrialEditorial(event.target.checked)} />动作与状态核验
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="trial-cut-fit-toggle" checked={trialCutFit}
              onChange={event => setTrialCutFit(event.target.checked)} />切点对齐
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="trial-unified-narration-toggle" disabled={!canTryUnified}
              checked={trialUnified && canTryUnified} onChange={event => setTrialUnified(event.target.checked)} />整稿配音
          </label>
        </div>
        <p className="text-xs text-ink-secondary">试验选项不随设置保存。整稿配音仅适用于未导入整篇录音的「统一配音」。</p>
      </fieldset>
    </>}
  </section>;
}
