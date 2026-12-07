'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormulaSettingsView } from '@/lib/live-mixcut/formula/settings-store';
import type { FormulaScriptReadinessView } from '@/lib/live-mixcut/formula/script-readiness';
import { FORMULA_DEFAULT_BGM, FORMULA_MAX_OUTPUTS, type FormulaBgmMode, type FormulaSettings } from '@/lib/live-mixcut/formula/settings';
import { defaultFormulaProductionSettings, formulaProductionSettingsError } from '@/lib/live-mixcut/formula/production-settings';
import FormulaProductionSettingsPanel from './FormulaProductionSettingsPanel';
import FormulaExternalNarrationPanel from './FormulaExternalNarrationPanel';
import { defaultFormulaTimingSettings, parseFormulaTimingSettings, type FormulaTimingSettings } from '@/lib/live-mixcut/formula/timing-settings';
import { FINAL_EDIT_FPS, FINAL_EDIT_INTRO_DURATION_US } from '@/lib/media-core/render-contract';

async function responseBody<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '请求未完成，请重试');
  return body;
}

function summarizeMissingByCode(missingByCode: Record<string, number>, selectedCodes: ReadonlySet<string>) {
  const codes = [...selectedCodes].filter(code => (missingByCode[code] ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return { sources: codes.reduce((count, code) => count + missingByCode[code], 0), codes };
}

export default function FormulaGenerationSettings({ projectId, batchId, inputRevision, pendingImport, disabled, onEdit, onGenerated, onInputChanged, onAdjustSelection, onOpenMaterial, selectionRevision = 0 }: {
  projectId: string; batchId: string; inputRevision: number; pendingImport: boolean; disabled: boolean; onEdit: (key: string) => void;
  onGenerated: () => Promise<void>; onInputChanged: () => Promise<void>;
  /** 回审脚本表调整勾选；文案只在审稿处完整编辑。 */
  onAdjustSelection?: () => void;
  /** 从缺口跳到具体素材处理（工单 09）；返回后保留本次勾选与未保存设置。 */
  onOpenMaterial?: (assetId: string, code: string) => void;
  /** 共享勾选在其他页签被改过；只刷新勾选与份数，保留未保存的声音、包装和时长。 */
  selectionRevision?: number;
}) {
  const [view, setView] = useState<FormulaSettingsView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [music, setMusic] = useState<FormulaSettings['bgm']>({ ...FORMULA_DEFAULT_BGM });
  const [production, setProduction] = useState(defaultFormulaProductionSettings);
  const [timing, setTiming] = useState(defaultFormulaTimingSettings);
  const [durationText, setDurationText] = useState('');
  const [marginText, setMarginText] = useState('200');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [hasExternalNarration, setHasExternalNarration] = useState(false);
  const [readiness, setReadiness] = useState<FormulaScriptReadinessView | null>(null);
  const [readinessError, setReadinessError] = useState('');
  const musicInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/settings?projectId=${encodeURIComponent(projectId)}`;
  const readinessUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-readiness?projectId=${encodeURIComponent(projectId)}`;
  const effectiveProduction = hasExternalNarration && production.audio.mode !== 'narration'
    ? { ...production, audio: { ...production.audio, mode: 'narration' as const } }
    : production;
  const handleExternalAudioChange = useCallback((hasExternalAudio: boolean) => {
    setHasExternalNarration(hasExternalAudio);
    if (hasExternalAudio) setDirty(true);
  }, []);
  const apply = useCallback((next: FormulaSettingsView, preserveLocal = false) => {
    setView(next);
    if (preserveLocal) {
      // 往返处理素材会让输入版本变化；正在调整、尚未保存的声音、包装和时长
      // 必须留在界面上，只刷新素材就绪和版本号。
      setError(''); setMessage('');
      return;
    }
    const previous = next.saved && !next.stale ? next.saved.settings.selections : next.scripts.map(row => ({ key: row.key, copies: 1 }));
    setSelected(new Set(previous.map(item => item.key)));
    const counts = new Map(previous.map(item => [item.key, item.copies]));
    // 已确认的 AI 脚本每行固定 1 份；多出的份数在确认前已经是独立脚本行。
    setCopies(Object.fromEntries(next.scripts.map(row => [row.key, next.viralConfirmed ? '1' : String(counts.get(row.key) ?? 1)])));
    setMusic(next.saved?.settings.bgm ?? { ...FORMULA_DEFAULT_BGM });
    // 包装与封面是一体的：封面跟随包装模板，不再单独保存封面预设。
    const savedProduction = next.saved?.settings.production;
    setProduction(savedProduction ? { ...savedProduction, cover: { mode: 'default', presetIds: [] } } : defaultFormulaProductionSettings());
    const savedTiming = next.saved?.settings.timing ?? defaultFormulaTimingSettings();
    setTiming(savedTiming); setDurationText(savedTiming.overrideDurationSec === null ? '' : String(savedTiming.overrideDurationSec));
    setMarginText(String(savedTiming.speechMarginMs));
    setDirty(!next.saved || next.stale); setError(''); setMessage('');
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
        const previous = next.saved && !next.stale
          ? next.saved.settings.selections : next.scripts.map(row => ({ key: row.key, copies: 1 }));
        setSelected(new Set(previous.map(item => item.key)));
        const counts = new Map(previous.map(item => [item.key, item.copies]));
        setCopies(Object.fromEntries(next.scripts.map(row => [row.key, next.viralConfirmed ? '1'
          : String(counts.get(row.key) ?? 1)])));
        setDirty(true);
      }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [selectionRevision, url]);

  // 即时勾选要覆盖刚才在界面上的改动：每次都把当前勾选传给只读判断，不只看已保存结果。
  const selectedKeyList = [...selected].sort().join(',');
  // 音色也是「界面当前选择」：刚选、还没保存时不能因为已存设置里没有就挡住生成。
  const voiceChosen = Boolean(effectiveProduction.audio.tts?.providerId && effectiveProduction.audio.tts?.voice);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const query = [...selected].map(key => `key=${encodeURIComponent(key)}`).join('&');
      const voiceQuery = voiceChosen ? '&voice=1' : '';
      void fetch(`${readinessUrl}${query ? `&${query}` : ''}${voiceQuery}`, { cache: 'no-store', signal: controller.signal })
        .then(responseBody<FormulaScriptReadinessView>)
        .then(next => { if (!controller.signal.aborted) { setReadiness(next); setReadinessError(''); } })
        .catch(err => { if (!controller.signal.aborted) setReadinessError(err instanceof Error ? err.message : '读取脚本可生成状态失败'); });
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 勾选内容由 selectedKeyList 代表，避免每次渲染重取
  }, [readinessUrl, selectedKeyList, inputRevision, voiceChosen]);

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
      setDirty(true);
      setMessage(result.message);
      const query = result.kept.map(key => `key=${encodeURIComponent(key)}`).join('&');
      setReadiness(await responseBody<FormulaScriptReadinessView>(await fetch(
        `${readinessUrl}${query ? `&${query}` : ''}${voiceChosen ? '&voice=1' : ''}`, { cache: 'no-store' })));
    } catch (err) { setError(err instanceof Error ? err.message : '没有可一键保留的脚本'); }
    finally { setBusy(false); }
  }

  async function reload() {
    setBusy(true); setError('');
    try { apply(await responseBody<FormulaSettingsView>(await fetch(url, { cache: 'no-store' }))); }
    catch (err) { setError(err instanceof Error ? err.message : '读取失败'); }
    finally { setBusy(false); }
  }
  async function persistSettings(): Promise<FormulaSettingsView> {
    if (!view?.scriptsSessionId || !validTiming) throw new Error('请先确认脚本和生成设置。');
    return responseBody<FormulaSettingsView>(await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedInputRevision: view.inputRevision, expectedSettingsRevision: view.saved?.revision ?? 0,
        scriptsSessionId: view.scriptsSessionId, settings: { selections: view.scripts.filter(row => selected.has(row.key)).map(row => ({ key: row.key, copies: Number(copies[row.key]) })), bgm: music, production: effectiveProduction, timing: validTiming } }) }));
  }
  async function save() {
    if (!view || !view.scriptsSessionId || busy || !validTiming || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(''); setMessage('');
    try {
      const next = await persistSettings();
      apply(next); setMessage('设置已保存，尚未开始制作。');
    } catch (err) { setError(err instanceof Error ? err.message : '设置未保存'); }
    finally { setBusy(false); submitting.current = false; }
  }
  async function generate() {
    if (locked || invalidSettings || analysisBlocked || speechBlocked || globalBlocked || !allSelectedReady
      || submitting.current || !view) return;
    submitting.current = true; setBusy(true); setError(''); setMessage('');
    try {
      // 旧设置若还保留独立封面预设，按新的“封面跟随包装”规则重新保存。
      const coverFollowsPackaging = view.saved?.settings.production.cover.mode === 'default';
      const productionNeedsSave = hasExternalNarration && view.saved?.settings.production.audio.mode !== 'narration';
      const saved = dirty || !view.saved || !coverFollowsPackaging || productionNeedsSave ? await persistSettings() : view;
      apply(saved);
      if (!saved.saved) throw new Error('生成设置尚未保存，请重试。');
      await responseBody(await fetch(url.replace('/settings?', '/generation?'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settingsId: saved.saved.id, expectedInputRevision: saved.inputRevision,
          requestKey: `generate:${saved.saved.id}:${saved.inputRevision}` }) }));
      setView({ ...saved, editable: false }); setMessage('已开始制作，正在打开检查成片。');
      await onGenerated();
    } catch (err) { setError(err instanceof Error ? err.message : '制作未能开始，请重试。'); }
    finally { setBusy(false); submitting.current = false; }
  }
  async function scanMusic() {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await responseBody<{ tracks: FormulaSettingsView['tracks'] }>(await fetch('/api/live-mixcut/bgm', {
        method: 'POST', headers: { 'x-creative-studio-action': 'rescan' },
      }));
      setView(current => current ? { ...current, tracks: result.tracks } : current);
      setMessage(`曲库已刷新，共 ${result.tracks.length} 首；当前脚本选择和份数保留。`);
    } catch (err) { setError(err instanceof Error ? err.message : '曲库扫描失败'); }
    finally { setBusy(false); }
  }
  async function addMusic(files: File[]) {
    if (!files.length || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      if (files.length > 100) throw new Error('单次最多添加 100 个音乐文件，请分批添加。');
      const oversized = files.find(file => file.size > 256 * 1024 * 1024);
      if (oversized) throw new Error(`“${oversized.name}”超过单文件 256 MB 限制。`);
      if (files.reduce((size, file) => size + file.size, 0) > 512 * 1024 * 1024) {
        throw new Error('单次上传总大小不能超过 512 MB，请分批添加。');
      }
      const form = new FormData();
      for (const file of files) form.append('files', file);
      // 沿用已有的公共曲库上传接口；只更新可选曲目，不替用户修改当前批次的音乐选择。
      const response = await fetch('/api/final-edit-bgm', { method: 'POST', body: form });
      const result = await response.json() as {
        imported?: unknown[]; reused?: unknown[]; errors?: Array<{ filename: string; message: string }>;
        tracks?: FormulaSettingsView['tracks']; message?: string;
      };
      if ((!response.ok && response.status !== 422) || !result.imported || !result.reused || !result.errors || !result.tracks) {
        throw new Error(result.message || '音乐添加未完成，请重试。');
      }
      setView(current => current ? { ...current, tracks: result.tracks! } : current);
      setMessage(`已添加 ${result.imported.length} 首，已复用 ${result.reused.length} 首，失败 ${result.errors.length} 首。当前脚本、份数和音乐选择保留；手动模式请勾选要使用的曲目。`);
      setError(result.errors.map(item => `${item.filename}：${item.message}`).join('\n'));
    } catch (err) { setError(err instanceof Error ? err.message : '音乐添加未完成，请重试。'); }
    finally { setBusy(false); }
  }
  function changeMode(mode: FormulaBgmMode) {
    setMusic({ mode, trackIds: [] }); setDirty(true); setMessage('');
  }

  const locked = disabled || busy || !view || !view.editable || view.inputRevision !== inputRevision || pendingImport || view.hasPendingScripts;
  const invalidCopies = [...selected].some(key => !Number.isSafeInteger(Number(copies[key])) || Number(copies[key]) < 1);
  const total = [...selected].reduce((sum, key) => sum + (Number(copies[key]) || 0), 0);
  const tracks = view?.tracks ?? [];
  const productionError = view ? formulaProductionSettingsError(effectiveProduction, view.productionOptions) : '';
  const externalNarrationError = hasExternalNarration && effectiveProduction.audio.mode !== 'narration'
    ? '这些脚本已有整篇外部配音，请使用“统一配音”后再生成。'
    : '';
  let validTiming: FormulaTimingSettings | null = null;
  let timingError = '';
  try {
    validTiming = parseFormulaTimingSettings({ ...timing, overrideDurationSec: durationText.trim() ? Number(durationText) : null,
      speechMarginMs: marginText.trim() ? Number(marginText) : Number.NaN });
  } catch (error) { timingError = error instanceof Error ? error.message : '请检查时长设置'; }
  const missingTracks = music.trackIds.some(id => !tracks.some(track => track.id === id));
  const musicError = music.mode === 'auto' && !tracks.length ? '曲库为空，请添加音乐或改为不加音乐。'
    : music.mode === 'manual' && !music.trackIds.length ? '请至少选择一首音乐，或改为不加音乐。'
      : music.mode === 'manual' && missingTracks ? '有已选音乐不在当前曲库，请重新选择或改为不加音乐。' : '';
  const invalidSettings = !view?.scriptsSessionId || !selected.size || invalidCopies || total > FORMULA_MAX_OUTPUTS || !!musicError || !!productionError || !!externalNarrationError || !!timingError;
  const selectedCodes = new Set((view?.scripts ?? []).filter(row => selected.has(row.key)).flatMap(row => row.codes));
  // 生成前检查：这次选中的脚本用到的素材必须都分析过画面。
  const analysisMissing = summarizeMissingByCode(view?.materialAnalysis?.missingByCode ?? {}, selectedCodes);
  const analysisBlocked = analysisMissing.sources > 0;
  // 口播区间：声音方式为「原声＋配音」时缺了就拦；统一配音只把口播当画面用，不拦。
  const speechMissing = summarizeMissingByCode(view?.voiceoverSpeech?.missingByCode ?? {}, selectedCodes);
  const speechBlocked = effectiveProduction.audio.mode === 'mixed' && speechMissing.sources > 0;
  // 逐条状态以即时勾选为准；读取完成前退回原有素材检查，不让按钮提前放行。
  const readyCount = readiness?.counts.ready ?? 0;
  const blockedCount = readiness?.counts.blocked ?? 0;
  const allSelectedReady = Boolean(readiness) && readiness!.counts.selected > 0 && blockedCount === 0;
  const globalBlocked = Boolean(readiness?.globalIssues.length);
  const canOnlyReady = Boolean(readiness) && readyCount > 0 && blockedCount > 0 && !globalBlocked;
  // 就绪结果还没回来时不能放行「生成」：generate() 会静默返回，点了像没反应。
  const generateBlocked = !readiness || analysisBlocked || speechBlocked || globalBlocked || !allSelectedReady;

  return <section className="card space-y-4 p-4" aria-label="生成设置">
    <div><h2 className="text-base font-semibold text-ink">选择脚本与生成设置</h2>
      <p className="mt-1 text-sm text-ink-secondary">选好后点「生成」，会保存当前设置并开始制作；也可以只保存，稍后再做。每批最多制作 1,000 条成片。</p></div>
    {error && <p role="alert" className="whitespace-pre-wrap text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    {!view ? <p className="text-sm text-ink-secondary">正在读取生成设置…</p> : <>
      {!view.editable && <p className="text-sm text-ink-secondary">当前批次已开始制作，设置只读。</p>}
      {view.stale && <p role="status" className="text-sm text-warn">脚本已更新，请按当前脚本重新选择并保存设置。</p>}
      {(pendingImport || view.hasPendingScripts) && <p className="text-sm text-ink-secondary">请先确认上方的脚本预览，再设置份数和音乐；此前已保存的设置仍保留。</p>}
      {!view.scripts.length && <p className="text-sm text-ink-secondary">确认脚本表后，即可选择脚本和份数。</p>}
      {view.viralConfirmed && <p className="text-sm text-ink-secondary">AI 脚本每行固定 1 份：多出的份数已经是独立的脚本行，不会再按同号轮换。</p>}
      {!pendingImport && !view.hasPendingScripts && view.scripts.length > 0 && <>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-ink" data-testid="settings-selection-summary">已选 {selected.size} 条脚本，共 {total} 份</p>
          {onAdjustSelection && <button type="button" className="btn-secondary" onClick={onAdjustSelection}>调整选择</button>}
          <span className="text-xs text-ink-tertiary">完整文案只在「审脚本表」里编辑。</span>
        </div>
        {(invalidCopies || total > FORMULA_MAX_OUTPUTS || !selected.size) && <p className="text-sm text-fail">
          {!selected.size ? '请至少选择一条脚本。' : invalidCopies ? '份数须为正整数，请检查已选脚本。' : '已超过每批 1,000 份，请减少份数或拆批。'}
        </p>}
        <details className="rounded-lg border border-hairline p-3">
          <summary className="cursor-pointer text-sm text-ink-secondary">查看所选脚本与份数</summary>
          <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b border-hairline text-ink-secondary"><th className="p-2">序号</th><th className="p-2">平台</th><th className="p-2">份数</th><th className="p-2">操作</th></tr></thead>
            <tbody>{view.scripts.filter(row => selected.has(row.key)).map(row => <tr key={row.key} className="border-b border-hairline align-top text-ink">
              <td className="p-2">{row.scriptNumber}</td>
              <td className="p-2">{row.platform}</td>
              <td className="p-2"><input type="number" min={1} max={FORMULA_MAX_OUTPUTS} step={1} aria-label={`脚本 ${row.scriptNumber} 份数`} value={view.viralConfirmed ? '1' : copies[row.key] ?? '1'} disabled={locked || view.viralConfirmed}
                onChange={event => { setCopies(previous => ({ ...previous, [row.key]: event.target.value })); setDirty(true); setMessage(''); }} className="w-20 rounded-lg border border-hairline bg-surface p-2 text-ink disabled:opacity-40" /></td>
              <td className="p-2"><button type="button" className="btn-secondary whitespace-nowrap" disabled={locked} onClick={() => onEdit(row.key)}>修改脚本 {row.scriptNumber}</button></td>
            </tr>)}
            {!selected.size && <tr><td colSpan={4} className="p-3 text-sm text-ink-secondary">还没有勾选脚本。点「调整选择」回审脚本表。</td></tr>}
            </tbody>
          </table>
          </div>
        </details>
      </>}
      <FormulaProductionSettingsPanel value={effectiveProduction} options={view.productionOptions} disabled={locked || !view.scripts.length} groupId={batchId}
        forceNarration={hasExternalNarration}
        onChange={next => { setProduction(next); setDirty(true); setMessage(''); }} />
      <fieldset disabled={locked || !view.scripts.length} className="space-y-2">
        <legend className="mb-2 text-sm font-medium text-ink">背景音乐</legend>
        <div className="flex flex-wrap gap-4">{([['none', '不加音乐'], ['auto', '自动分配'], ['manual', '手动选音乐']] as const).map(([mode, label]) => <label key={mode} className="flex items-center gap-2 text-sm text-ink">
          <input type="radio" name={`formula-bgm-${batchId}`} checked={music.mode === mode} onChange={() => changeMode(mode)} />{label}
        </label>)}</div>
        {music.mode === 'none' ? <p className="text-xs text-ink-secondary">不添加背景音乐。原声和配音由声音设置决定。</p> : <>
          <p className="text-xs text-ink-secondary">{music.mode === 'auto' ? '从当前可用曲库自动分配；开始制作时会核验并保存候选曲目。' : '从下面勾选的音乐中分配。'}共 {tracks.length} 首可选音乐。</p>
          <input ref={musicInput} type="file" multiple accept=".mp3,.wav,.m4a,.aac,.flac,.ogg" aria-label="添加背景音乐文件" className="hidden" onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            void addMusic(files);
          }} />
          <button type="button" className="btn-secondary mr-2" onClick={() => musicInput.current?.click()}>添加音乐</button>
          <button type="button" className="btn-secondary" onClick={() => void scanMusic()}>重新扫描曲库</button>
          <p className="text-xs text-ink-tertiary">支持 MP3、WAV、M4A、AAC、FLAC、OGG。每次最多 100 个文件，单文件 256 MB，合计 512 MB。</p>
          {music.mode === 'manual' && <>
            <button type="button" className="btn-secondary ml-2" onClick={() => { setMusic({ mode: 'manual', trackIds: [] }); setDirty(true); setMessage(''); }}>清空音乐选择</button>
            <div className="max-h-48 space-y-2 overflow-auto">{tracks.map(track => <label key={track.id} className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" aria-label={`选择音乐 ${track.filename}`} checked={music.trackIds.includes(track.id)} onChange={event => {
                setMusic(previous => ({ mode: 'manual', trackIds: event.target.checked ? [...previous.trackIds, track.id] : previous.trackIds.filter(id => id !== track.id) })); setDirty(true); setMessage('');
              }} />{track.filename} · {Math.round(track.durationUs / 1_000_000)} 秒
            </label>)}</div>
          </>}
        </>}
        {musicError && <p className="text-sm text-fail">{musicError}</p>}
      </fieldset>
      <fieldset aria-label="成片时长" disabled={locked || !view.scripts.length} className="space-y-3">
        <legend className="mb-2 text-sm font-medium text-ink">成片时长</legend>
        <label className="block space-y-1 text-sm text-ink"><span>时长规则</span>
          <select aria-label="时长规则" value={timing.mode} className="w-full rounded-lg border border-hairline bg-surface p-2"
            onChange={event => { setTiming(previous => ({ ...previous, mode: event.target.value as FormulaTimingSettings['mode'] })); setDirty(true); setMessage(''); }}>
            <option value="reference">尽量接近目标，保留完整内容</option><option value="strict_max">不能超过目标时长</option><option value="fixed">必须达到指定时长</option>
          </select>
        </label>
        <p className="text-xs text-ink-secondary">{timing.mode === 'reference' ? '素材或台词不适合目标时长时，保留完整内容，并显示实际片长与差距。'
          : '无法同时保留完整台词和满足时长时，会提示处理；不会加速台词、截断声音或循环画面凑时长。'}</p>
        <div className="flex flex-wrap gap-3">
          <label className="flex-1 space-y-1 text-sm text-ink"><span>目标秒数</span><input aria-label="目标秒数" type="number" step="any" min="0.001"
            placeholder="留空，按每条 Excel 时长" value={durationText} className="w-full rounded-lg border border-hairline bg-surface p-2"
            onChange={event => { setDurationText(event.target.value); setDirty(true); setMessage(''); }} /></label>
          <label className="flex-1 space-y-1 text-sm text-ink"><span>计时范围</span><select aria-label="计时范围" value={timing.scope}
            className="w-full rounded-lg border border-hairline bg-surface p-2" onChange={event => { setTiming(previous => ({ ...previous, scope: event.target.value as FormulaTimingSettings['scope'] })); setDirty(true); setMessage(''); }}>
            <option value="total">整条成片（含封面）</option><option value="body">正文（不含封面）</option>
          </select></label>
        </div>
        <p className="text-xs text-ink-secondary">目标留空时分别使用脚本表里的时长。封面固定 {(FINAL_EDIT_INTRO_DURATION_US / 1_000_000).toFixed(1)} 秒，成片按 {FINAL_EDIT_FPS} 帧/秒取整。</p>
        <label className="block space-y-1 text-sm text-ink"><span>原声前后各保留（毫秒）</span><input aria-label="原声前后保留毫秒" type="number" min={0} max={2000} step={1}
          value={marginText} className="ml-2 w-24 rounded-lg border border-hairline bg-surface p-2"
          onChange={event => { setMarginText(event.target.value); setDirty(true); setMessage(''); }} /></label>
        <p className="text-xs text-ink-secondary">默认各留 200 毫秒，可填 0～2000。仅在原片可用范围内保留，不删句子中间的停顿。</p>
        {timingError && <p role="alert" className="text-sm text-fail">{timingError}</p>}
      </fieldset>
      <FormulaExternalNarrationPanel projectId={projectId} batchId={batchId}
        selectedScriptKeys={[...selected]} scriptsSessionId={view.scriptsSessionId} disabled={locked || !view.scripts.length}
        onInputChanged={onInputChanged} onHasExternalAudioChange={handleExternalAudioChange} />
      {productionError && <p className="text-sm text-fail">{productionError}</p>}
      {externalNarrationError && <p className="text-sm text-fail">{externalNarrationError}</p>}
      {readinessError && <p role="alert" className="text-sm text-fail">{readinessError}</p>}
      {readiness && readiness.globalIssues.length > 0 && <ul role="status" className="space-y-1 text-sm text-warn"
        data-testid="settings-global-issues">
        {readiness.globalIssues.map((issue, index) => <li key={index}>{issue}</li>)}
      </ul>}
      {readiness && readiness.counts.selected > 0 && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3"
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
              {gap.code} · {gap.label}：{gap.reasons.join('；')}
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
      {analysisBlocked && <p role="status" className="text-sm text-warn">还有 {analysisMissing.sources} 段素材没分析画面
        （{analysisMissing.codes.slice(0, 6).join('、')}{analysisMissing.codes.length > 6 ? ' 等' : ''}），请先在第一步点「分析素材」，再回来生成。</p>}
      {speechBlocked && <p role="status" className="text-sm text-warn">声音方式为「原声＋配音」时，还有 {speechMissing.sources} 段口播没有有效原声区间
        （{speechMissing.codes.slice(0, 6).join('、')}{speechMissing.codes.length > 6 ? ' 等' : ''}），请先在第一步点「分析素材」；声音方式改为「统一配音」则不需要原声区间。</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={locked || invalidSettings || generateBlocked} onClick={() => void generate()}>{busy ? '处理中…' : '生成'}</button>
        <button type="button" className="btn-secondary" disabled={locked || invalidSettings} onClick={() => void save()}>保存生成设置</button>
        <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => void reload()}>重新读取设置</button>
        <span className="text-xs text-ink-secondary">{dirty ? '当前设置尚未保存' : '设置已保存'}</span>
      </div>
    </>}
  </section>;
}
