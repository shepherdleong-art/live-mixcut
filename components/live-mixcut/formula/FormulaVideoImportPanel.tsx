'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormulaMaterialIndex } from '@/lib/live-mixcut/formula/material-bindings';
import type { FormulaMaterialContent, FormulaMaterialNoteItem, FormulaMaterialNotesView, FormulaMaterialProgressView } from '@/lib/live-mixcut/formula/material-notes';
import type { FormulaMaterialView } from '@/lib/live-mixcut/formula/material-view';
import { groupFormulaVideoUploads } from '@/lib/live-mixcut/formula/video-upload';
import { fingerprintsEqual } from '@/lib/live-mixcut/fingerprint-format';

type MaterialModel = { id: string; name: string; model: string };
type NotesView = FormulaMaterialNotesView & { videoProviders?: MaterialModel[] };
const toSeconds = (us: number) => (us / 1_000_000).toFixed(1);

function needsVision(items: readonly FormulaMaterialNoteItem[], bindingIds: readonly string[]): boolean {
  const selected = new Set(bindingIds);
  return items.some(item => selected.has(item.bindingId) && !item.voiceOver && !item.analysis);
}

function participatesInGeneration(item: FormulaMaterialNoteItem): boolean {
  return Boolean(item.logicalCode) && item.inScope;
}

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
}

function CodeEditor({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (code: string) => void }) {
  const [code, setCode] = useState(value);
  return <form className="flex gap-2" onSubmit={event => { event.preventDefault(); onSave(code); }}>
    <input aria-label="素材编号" placeholder="例如 G1" value={code} maxLength={64} disabled={disabled}
      onChange={event => setCode(event.target.value)} className="w-24 rounded border border-hairline bg-surface px-2 py-1 text-ink" />
    <button type="submit" className="btn-secondary" disabled={disabled || !code.trim() || code === value}>保存</button>
  </form>;
}

function NoteEditor({ item, busy, onSave, onCancel }: { item: FormulaMaterialNoteItem; busy: boolean;
  onSave: (content: FormulaMaterialContent) => void; onCancel: () => void }) {
  const [description, setDescription] = useState(item.profile?.content.description ?? '');
  const [category, setCategory] = useState(item.profile?.content.category ?? '');
  const [sellingPoints, setSellingPoints] = useState(item.profile?.content.sellingPoints.join('，') ?? '');
  const [actions, setActions] = useState(item.profile?.content.actions.join('，') ?? '');
  const [speech, setSpeech] = useState<FormulaMaterialContent['speech']>(item.profile?.content.speech ?? 'unknown');
  const split = (value: string) => value.split(/[，,\n]/).map(value => value.trim()).filter(Boolean);
  return <form className="space-y-3 rounded-lg border border-hairline bg-surface p-3" onSubmit={event => {
    event.preventDefault(); onSave({ description, category, sellingPoints: split(sellingPoints), actions: split(actions), speech, evidence: [] });
  }}>
    <p className="text-sm font-medium text-ink">修改说明：{item.sourceName}</p>
    {Boolean(item.profile?.content.conflicts?.length) && <p className="text-sm text-fail">命名与表格有差异。请核对后填写采用的说明；保存人工说明后消除此提示，原始依据仍保留。</p>}
    <label className="block text-xs text-ink-secondary">内容说明
      <textarea aria-label="素材内容说明" value={description} maxLength={400} required disabled={busy} onChange={event => setDescription(event.target.value)}
        className="mt-1 min-h-20 w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink" />
    </label>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs text-ink-secondary">类别
        <input aria-label="素材类别" value={category} maxLength={100} disabled={busy} onChange={event => setCategory(event.target.value)} className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink" />
      </label>
      <label className="text-xs text-ink-secondary">是否包含口播
        <select aria-label="素材口播标记" value={speech} disabled={busy} onChange={event => setSpeech(event.target.value as FormulaMaterialContent['speech'])}
          className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink">
          <option value="unknown">尚不确定</option><option value="yes">有口播</option><option value="no">无口播</option>
        </select>
      </label>
      <label className="text-xs text-ink-secondary">卖点（用逗号分隔）
        <input aria-label="素材卖点" value={sellingPoints} maxLength={1440} disabled={busy} onChange={event => setSellingPoints(event.target.value)} className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink" />
      </label>
      <label className="text-xs text-ink-secondary">动作（用逗号分隔）
        <input aria-label="素材动作" value={actions} maxLength={1440} disabled={busy} onChange={event => setActions(event.target.value)} className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink" />
      </label>
    </div>
    <p className="text-xs text-ink-secondary">这里记录内容说明；实际台词、声音和动作区间会在后续制作时另行核验。</p>
    <div className="flex gap-2"><button type="submit" className="btn-primary" disabled={busy || !description.trim()}>保存素材说明</button>
      <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>取消修改</button></div>
  </form>;
}

function speechLabel(value: FormulaMaterialContent['speech']): string {
  return value === 'yes' ? '有口播（仍需核验）' : value === 'no' ? '无口播（仍需核验）' : '未确定';
}

function Chips({ label, values }: { label: string; values: readonly string[] }) {
  if (!values.length) return null;
  return <p className="text-xs text-ink-secondary">{label}：{values.join('、')}</p>;
}

/** 素材分组和平台标注读统一资料（素材表优先、文件名兼容），没有时分组为空、平台不限。 */
function MaterialTags({ group, platforms }: { group: string; platforms: readonly string[] }) {
  return <p className="break-words text-xs text-ink-secondary">
    素材分组：{group || '未标注'} · 平台标注：{platforms.length ? platforms.join('、') : '不限'}
  </p>;
}

function platformLabel(platforms: readonly string[]): string {
  return platforms.length ? platforms.join('、') : '不限';
}

/** 列表状态：预览和不可用的文件单独标出；其余按本次运行结果和底稿/画面/原声进度显示。 */
function statusOf(item: FormulaMaterialNoteItem, run: FormulaMaterialNotesView['run'] | undefined) {
  const error = run?.errors.find(entry => entry.bindingId === item.bindingId);
  if (item.excluded) return { text: '预览文件', tone: 'text-ink-tertiary' };
  if (!item.available) return { text: '文件不可用', tone: 'text-fail' };
  if (error && (error.stage === 'video' || error.stage === 'speech')) return { text: '失败', tone: 'text-fail' };
  if (item.voiceOver) {
    switch (item.speech?.status) {
      case 'transcribed': return { text: '已识别原声', tone: 'text-ok' };
      case 'no_speech': return { text: '未检测到人声', tone: 'text-warn' };
      case 'no_audio_stream': return { text: '没有音轨', tone: 'text-warn' };
      case 'unconfigured': return { text: '未配置原声识别', tone: 'text-warn' };
      case 'failed': return { text: '失败', tone: 'text-fail' };
      case 'pending': return { text: '待识别原声', tone: 'text-ink-secondary' };
      default: return item.profile ? { text: '程序整理', tone: 'text-ink-secondary' } : { text: '尚未分析', tone: 'text-ink-tertiary' };
    }
  }
  if (item.analysis && item.profile?.provenance.visualObservation === true) return { text: '已看画面', tone: 'text-ok' };
  if (item.profile?.origin === 'manual') return { text: '人工说明', tone: 'text-ink-secondary' };
  if (item.profile) return { text: '程序整理', tone: 'text-ink-secondary' };
  return { text: '尚未分析', tone: 'text-ink-tertiary' };
}

function rangeOf(item: FormulaMaterialNoteItem): string {
  if (item.voiceOver) {
    return item.speech?.inUs !== null && item.speech?.inUs !== undefined && item.speech.outUs !== null
      ? `${toSeconds(item.speech.inUs)}–${toSeconds(item.speech.outUs)}s` : '—';
  }
  if (!item.analysis) return '—';
  return `${toSeconds(item.analysis.usableInUs)}–${toSeconds(item.analysis.usableOutUs)}s`;
}

function shortResult(item: FormulaMaterialNoteItem): string {
  if (item.excluded) return '预览文件，已排除';
  if (!item.available) return '文件不可用';
  if (item.voiceOver && item.speech) {
    if (item.speech.status === 'transcribed') return `实际说：${item.speech.text || '（没有识别到文字）'}`;
    if (item.speech.status === 'no_speech') return '未检测到人声';
    if (item.speech.status === 'no_audio_stream') return '没有音轨';
    if (item.speech.status === 'unconfigured') return '未配置原声识别';
    if (item.speech.status === 'failed') return `失败：${item.speech.message ?? '原声识别失败'}`;
    if (item.speech.status === 'pending') return '待识别原声';
  }
  if (item.profile?.content.description) return item.profile.content.description;
  if (item.analysis?.description) return item.analysis.description;
  return '尚未分析';
}

function SourceDetails({ item }: { item: FormulaMaterialNoteItem }) {
  return <details className="text-xs text-ink-secondary"><summary className="cursor-pointer">查看整理依据</summary>
    <p className="mt-2 break-all">文件名：{item.sourceName}</p>
    {item.source.table && <div className="mt-2 space-y-1"><p>{item.source.table.sheet} 第 {item.source.table.row} 行（素材表编号 {item.source.table.logicalCode}）</p>
      {Object.entries(item.source.table.fields).map(([field, value]) => <p key={field} className="whitespace-pre-wrap">{field}：{value}</p>)}</div>}
    {item.profile?.content.evidence.map((evidence, i) => <p key={i} className="mt-1">{evidence.source === 'filename' ? '文件名' : evidence.source === 'video_frame' ? '画面分析' : '素材表'}引用：{evidence.quote}</p>)}
  </details>;
}

function ConflictNotes({ item, visual }: { item: FormulaMaterialNoteItem; visual: boolean }) {
  const conflicts = item.profile?.content.conflicts;
  if (!conflicts?.length) return null;
  return <>{conflicts.map((conflict, i) => <p key={i} className={visual ? 'text-xs text-warn' : 'text-xs text-fail'}>
    命名与表格有差异：{conflict.message}（文件名“{conflict.filenameQuote}”；素材表“{conflict.tableQuote}”）。
    {visual ? '画面已看过，只作提示，不挡自动选片。' : '画面还没分析，这条暂不参与自动选片。'}
  </p>)}</>;
}

function DetailBody({ item, onEdit, busy }: { item: FormulaMaterialNoteItem; onEdit: () => void; busy: boolean }) {
  if (item.excluded) return <p className="text-sm text-ink-secondary">预览或代理文件，已排除，不参与分析。</p>;
  if (!item.available) return <p className="text-sm text-fail">文件不可用，请重新导入原文件后再分析。</p>;
  const profile = item.profile;
  const visual = profile?.provenance.visualObservation === true;
  return <div className="space-y-2">
    <p className="text-xs text-ink-secondary">
      {profile?.origin === 'manual' ? '人工说明'
        : visual ? 'AI 画面分析 · 基于实际抽帧'
          : profile ? '程序整理 · 基于文件名与素材表' : item.analysis ? '已分析画面，说明待写入' : '尚未分析'}
      {item.stale ? ' · 来源资料已变化，请核对' : ''}
    </p>
    {item.analysis && <p className="text-xs text-ink-secondary">有效片段：{toSeconds(item.analysis.usableInUs)} – {toSeconds(item.analysis.usableOutUs)} 秒
      （素材全长 {toSeconds(item.analysis.durationUs)} 秒）</p>}
    {profile ? <>
      <p className="whitespace-pre-wrap text-sm text-ink">{profile.content.description}</p>
      <ConflictNotes item={item} visual={visual} />
      <p className="text-xs text-ink-secondary">类别：{profile.content.category || '未确定'} · 口播：{speechLabel(profile.content.speech)}</p>
      <Chips label="卖点" values={profile.content.sellingPoints} />
      <Chips label="动作" values={profile.content.actions} />
    </> : <p className="text-xs text-ink-secondary">点「分析素材」后，程序先读文件名和素材表，再让画面模型看非口播素材，补上有效片段和画面说明；也可以手动填写说明。</p>}
    <p className="text-xs text-ink-secondary">
      {profile?.content.conflicts?.length ? '命名与表格的差异只做提示，需要人工核对。' : '程序只比对编号、口播台词和全景标记；文字描述的差异需人工核对。'}
    </p>
    <SourceDetails item={item} />
    {!item.excluded && <button type="button" className="btn-secondary" disabled={busy} onClick={onEdit}>修改说明</button>}
  </div>;
}

/** 口播镜头：实际说了什么、有效区间和文件名台词；程序底稿可展开查看。 */
function SpeechBody({ item, onEdit, busy, serviceName }: {
  item: FormulaMaterialNoteItem; onEdit: () => void; busy: boolean; serviceName: string;
}) {
  if (item.excluded) return <p className="text-sm text-ink-secondary">预览或代理文件，已排除，不参与分析。</p>;
  if (!item.available) return <p className="text-sm text-fail">文件不可用，请重新导入原文件后再分析。</p>;
  const speech = item.speech;
  const profile = item.profile;
  const transcript = speech?.status === 'transcribed';
  return <div className="space-y-2">
    <p className="text-xs text-ink-secondary">口播镜头 · {serviceName} · 实际说话优先{item.stale ? ' · 来源资料已变化，请核对' : ''}</p>
    {transcript ? <>
      <p className="text-sm text-ink">实际说：{speech.text || '（没有识别到文字）'}</p>
      {speech.inUs !== null && speech.outUs !== null && <p className="text-xs text-ink-secondary">
        有效片段：{toSeconds(speech.inUs)} – {toSeconds(speech.outUs)} 秒（含前后 0.2 秒；素材全长 {speech.durationUs ? toSeconds(speech.durationUs) : '—'} 秒）</p>}
      <p className="text-xs text-ink-secondary">按实际原声取区间，不看画面。</p>
    </> : speech?.status === 'no_speech' ? <p className="text-sm text-warn">未检测到人声；生成时按无口播处理。</p>
      : speech?.status === 'no_audio_stream' ? <p className="text-sm text-warn">这段素材没有音轨，无法识别原声。</p>
        : speech?.status === 'unconfigured' ? <p className="text-sm text-warn">未配置原声识别，入出点待生成时确定；其他素材照常分析。</p>
          : speech?.status === 'failed' ? <p className="text-sm text-fail">原声识别失败：{speech.message ?? '请重试'}</p>
            : <p className="text-sm text-ink-secondary">还没识别原声；点「分析素材」后会补上实际说的内容和有效区间。</p>}
    <p className="text-xs text-ink-secondary">文件名台词：{speech?.plannedLine || '无'}（仅参考，不用来改识别文本）</p>
    <ConflictNotes item={item} visual={profile?.origin === 'manual'} />
    {profile && <details className="text-xs text-ink-secondary"><summary className="cursor-pointer">查看文件名与素材表整理</summary>
      <p className="mt-2 whitespace-pre-wrap">{profile.content.description}</p>
      <p className="mt-1">类别：{profile.content.category || '未确定'} · 口播：{speechLabel(profile.content.speech)}</p>
    </details>}
    <SourceDetails item={item} />
    <p className="text-xs text-ink-secondary">程序只比对编号、口播台词和全景标记；文字描述的差异需人工核对。</p>
    {!item.excluded && <button type="button" className="btn-secondary" disabled={busy} onClick={onEdit}>修改说明</button>}
  </div>;
}

export default function FormulaVideoImportPanel({ projectId, batchId, inputRevision, readOnly, onChanged, aiModelId, onModelLock }: {
  projectId: string; batchId: string; inputRevision: number; readOnly: boolean; onChanged: () => Promise<void>;
  /** 页面最上面选的「AI 模型」（工单 13），画面分析用它；空字符串表示还没选。 */
  aiModelId: string;
  /** 分析进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
}) {
  const [index, setIndex] = useState<FormulaMaterialIndex | null>(null);
  const [notes, setNotes] = useState<NotesView | null>(null);
  const [view, setView] = useState<FormulaMaterialView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [failures, setFailures] = useState<Array<{ file: File; message: string }>>([]);
  const [showAll, setShowAll] = useState(false);
  const [showAllErrors, setShowAllErrors] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ item: FormulaMaterialNoteItem; revision: number } | null>(null);
  const [stopping, setStopping] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const organizeRef = useRef<AbortController | null>(null);
  const selectionInitialized = useRef(false);
  const sawRunning = useRef(false);
  const materialsUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/materials?projectId=${encodeURIComponent(projectId)}`;
  const notesUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-notes?projectId=${encodeURIComponent(projectId)}`;
  const viewUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-view?projectId=${encodeURIComponent(projectId)}`;
  const loadIndex = useCallback(async (signal?: AbortSignal) => {
    const next = await read<FormulaMaterialIndex>(await fetch(materialsUrl, { cache: 'no-store', signal }));
    setIndex(next); return next;
  }, [materialsUrl]);
  const loadNotes = useCallback(async (signal?: AbortSignal) => {
    const next = await read<NotesView>(await fetch(notesUrl, { cache: 'no-store', signal }));
    if (signal?.aborted) return next;
    setNotes(next);
    if (!selectionInitialized.current) {
      selectionInitialized.current = true;
      setSelected(new Set(next.defaultSelection));
      setDetailId(current => current ?? next.items[0]?.bindingId ?? null);
    } else {
      // 刷新时去掉已经不存在的来源；新导入的默认素材在导入完成后单独并入。
      setSelected(current => {
        const ids = new Set(next.items.map(item => item.bindingId));
        return new Set([...current].filter(id => ids.has(id)));
      });
    }
    return next;
  }, [notesUrl]);
  const loadView = useCallback(async (signal?: AbortSignal) => {
    const next = await read<FormulaMaterialView>(await fetch(viewUrl, { cache: 'no-store', signal }));
    if (!signal?.aborted) setView(next);
    return next;
  }, [viewUrl]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(materialsUrl, { cache: 'no-store', signal: controller.signal }).then(read<FormulaMaterialIndex>)
      .then(value => { if (!controller.signal.aborted) setIndex(value); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    void fetch(notesUrl, { cache: 'no-store', signal: controller.signal }).then(read<NotesView>)
      .then(value => { if (!controller.signal.aborted) { setNotes(value);
        if (!selectionInitialized.current) { selectionInitialized.current = true; setSelected(new Set(value.defaultSelection));
          setDetailId(value.items[0]?.bindingId ?? null); } } })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    void fetch(viewUrl, { cache: 'no-store', signal: controller.signal }).then(read<FormulaMaterialView>)
      .then(value => { if (!controller.signal.aborted) setView(value); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    return () => controller.abort();
  }, [materialsUrl, notesUrl, viewUrl, inputRevision]);
  const running = notes?.run?.state === 'running';
  const frozen = running || organizing || readOnly;
  const items = notes?.items ?? [];
  const selectedItems = items.filter(item => selected.has(item.bindingId));
  const visualCount = selectedItems.filter(item => !item.voiceOver).length;
  const speechCount = selectedItems.filter(item => item.voiceOver).length;
  const models = notes?.videoProviders;
  const selectedModelId = models?.some(model => model.id === aiModelId) ? aiModelId : '';
  const requiresVision = selectedItems.some(item => !item.voiceOver && !item.analysis);
  const detail = items.find(item => item.bindingId === detailId) ?? items[0] ?? null;
  const detailViewItem = detail ? view?.items.find(item => item.sources.some(source => source.bindingId === detail.bindingId)) ?? null : null;
  const visible = showAll ? items : items.slice(0, 20);
  const errors = notes?.run?.errors ?? [];
  const errorGroups = [...errors.reduce((groups, error) => {
    const key = JSON.stringify([error.stage, error.message]);
    const current = groups.get(key);
    if (current) current.bindingIds.push(error.bindingId);
    else groups.set(key, { stage: error.stage, message: error.message, bindingIds: [error.bindingId] });
    return groups;
  }, new Map<string, { stage: string; message: string; bindingIds: string[] }>()).values()];
  const visibleErrorGroups = showAllErrors ? errorGroups : errorGroups.slice(0, 5);

  // 分析进行中时锁住「AI 模型」；卸载时放开。
  const modelLocked = running || organizing;
  useEffect(() => { onModelLock?.('material-analysis', modelLocked); }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('material-analysis', false), [onModelLock]);

  function toggle(bindingId: string, checked: boolean) {
    setSelected(current => {
      const next = new Set(current);
      if (checked) next.add(bindingId); else next.delete(bindingId);
      return next;
    });
  }

  const organize = useCallback(async (current: NotesView, bindingIds: string[], modelId: string) => {
    const requiresVision = needsVision(current.items, bindingIds);
    if (organizeRef.current || readOnly || (requiresVision && !current.videoProviders?.some(model => model.id === modelId)) || !bindingIds.length) return;
    const controller = new AbortController();
    organizeRef.current = controller;
    sawRunning.current = false;
    setOrganizing(true); setError('');
    try {
      const next = await read<NotesView>(await fetch(notesUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ expectedRevision: current.revision, bindingIds, visionProviderId: requiresVision ? modelId : null }) }));
      controller.signal.throwIfAborted();
      setNotes({ ...next, videoProviders: current.videoProviders });
      await onChanged();
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '分析失败');
      await loadNotes().catch(() => {});
    } finally { if (organizeRef.current === controller) { organizeRef.current = null; setOrganizing(false); } }
  }, [notesUrl, readOnly, onChanged, loadNotes]);

  async function stopOrganize(): Promise<boolean> {
    if (stopping) return false;
    setStopping(true); setError('');
    organizeRef.current?.abort();
    try {
      const latest = await loadNotes();
      if (latest.run?.state === 'running') {
        const next = await read<NotesView>(await fetch(notesUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', runId: latest.run.id, expectedRevision: latest.revision }) }));
        setNotes({ ...next, videoProviders: latest.videoProviders });
      }
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败，请重试');
      return false;
    } finally { setStopping(false); }
  }
  useEffect(() => {
    if (!running && !organizing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = async () => {
      try {
        // 运行中只取轻量进度；结束后再取一次完整素材列表。
        const progress = await read<FormulaMaterialProgressView>(await fetch(`${notesUrl}&progress=1`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (progress.run?.state === 'running') sawRunning.current = true;
        if (progress.run) {
          setNotes(current => current?.run ? { ...current, run: { ...current.run, ...progress.run } } : current);
        }
        // 只在新运行真的跑过之后再收尾，避免第一次轮询读到上一条已完成的记录。
        if (sawRunning.current && progress.run && progress.run.state !== 'running') {
          if (timer) clearInterval(timer);
          timer = null;
          await loadNotes();
        }
      } catch { /* 下一拍再试 */ }
    };
    timer = setInterval(() => { void tick(); }, 1500);
    return () => { if (timer) clearInterval(timer); controller.abort(); };
  }, [running, organizing, notesUrl, loadNotes]);
  useEffect(() => () => { controllerRef.current?.abort(); organizeRef.current?.abort(); }, []);

  async function upload(files: File[]) {
    if (!index || controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true); setUploading(true); setError(''); setFailures([]);
    const groups = groupFormulaVideoUploads(files);
    const remaining = new Set(groups.batches.flat());
    const failed = [...groups.rejected];
    let imported = 0;
    let reused = 0;
    try {
      // 重新选择文件夹后按内容指纹和相对来源核对；同名/同大小不能冒充同一文件。
      const current = await loadIndex(controller.signal);
      for (const group of groups.batches) {
        controller.signal.throwIfAborted();
        const pending: File[] = [];
        for (const file of group) {
          setProgress(`核对文件 ${imported + reused + pending.length + 1} / ${files.length}：${file.name}`);
          const sourcePath = file.webkitRelativePath || file.name;
          const known = current.bindings.filter(item => item.sourcePath === sourcePath && item.available);
          let present = false;
          if (known.length) {
            const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
            const fingerprint = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
            present = known.some(item => fingerprintsEqual(item.contentFingerprint, fingerprint));
          }
          controller.signal.throwIfAborted();
          if (present) { reused++; remaining.delete(file); } else pending.push(file);
        }
        if (!pending.length) continue;
        const data = new FormData();
        for (const file of pending) data.append('files', file, file.name);
        data.append('sourcePaths', JSON.stringify(pending.map(file => file.webkitRelativePath || file.name)));
        setProgress(`正在复制并核验 ${pending.length} 个视频，已完成 ${imported + reused} / ${files.length}`);
        try {
          const result = await read<{ receipts: Array<{ index: number; bindingId?: string }>; errors: Array<{ index: number; message: string }> }>(await fetch(
            `/api/live-mixcut/assets/import?projectId=${encodeURIComponent(projectId)}&formulaBatchId=${encodeURIComponent(batchId)}`,
            { method: 'POST', body: data, signal: controller.signal },
          ));
          pending.forEach((file, position) => {
            if (result.receipts?.some(receipt => receipt.index === position && receipt.bindingId)) { imported++; remaining.delete(file); }
            else { failed.push({ file, message: result.errors?.find(item => item.index === position)?.message ?? '没有收到导入回执，请重试' }); remaining.delete(file); }
          });
        } catch (err) {
          if (controller.signal.aborted) throw err;
          for (const file of pending) { failed.push({ file, message: err instanceof Error ? err.message : '上传失败' }); remaining.delete(file); }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      for (const file of remaining) failed.push({ file, message: controller.signal.aborted ? '已停止，重新导入时会核对是否已保存' : '尚未完成，请重试' });
      setFailures(failed);
      setProgress(`本次导入 ${imported} 个，已存在 ${reused} 个，未完成 ${failed.length} 个。`);
      controllerRef.current = null;
      setBusy(false);
      setUploading(false);
      try {
        const [, next] = await Promise.all([loadIndex(), loadNotes(), loadView()]);
        const selectable = new Set(next.items.filter(item => item.available && !item.excluded).map(item => item.bindingId));
        setSelected(current => new Set([...current, ...next.defaultSelection.filter(id => selectable.has(id))]));
        await onChanged();
      }
      catch (err) { setError(err instanceof Error ? err.message : '刷新失败'); }
    }
  }

  async function saveCode(bindingId: string, logicalCode: string) {
    if (busy || !index) return;
    setBusy(true); setError('');
    try {
      setIndex(await read<FormulaMaterialIndex>(await fetch(materialsUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bindingId, logicalCode, expectedRevision: index.revision }) })));
      await loadNotes().catch(() => {});
      await loadView().catch(() => {});
      await onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : '编号保存失败'); }
    finally { setBusy(false); }
  }

  async function saveNote(content: FormulaMaterialContent) {
    if (!editing || busy) return;
    setBusy(true); setError('');
    try {
      const next = await read<NotesView>(await fetch(notesUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bindingId: editing.item.bindingId, expectedRevision: editing.revision,
          expectedProfileId: editing.item.profile?.id ?? null, content }) }));
      setNotes({ ...next, videoProviders: notes?.videoProviders }); setEditing(null);
      await loadView().catch(() => {});
      await onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : '保存失败'); }
    finally { setBusy(false); }
  }

  const missing = index?.codes.filter(code => code.status !== 'available' && (code.defined || code.referencedBy.length)) ?? [];
  const runProgress = notes?.run?.progress;
  const stage = (label: string, value: { total: number; done: number; failed: number } | undefined) => value && value.total > 0
    ? <div className="space-y-1"><div className="flex justify-between text-xs text-ink-secondary"><span>{label}</span><span>{value.done} / {value.total}{value.failed ? ` · ${value.failed} 条失败` : ''}</span></div>
      <div className="h-1.5 overflow-hidden rounded bg-surface-subtle"><span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round(value.done / value.total * 100))}%` }} /></div></div>
    : null;
  const runText = notes?.run
    ? running ? '正在分析' : notes.run.state === 'completed' ? '完成' : notes.run.state === 'cancelled' ? '已停止'
      : notes.run.succeeded > 0 ? '部分完成' : '未完成'
    : '';
  return <div className="card space-y-3 p-4" aria-label="实拍视频导入与分析素材">
    <div><h2 className="text-base font-semibold text-ink">导入素材与分析画面</h2>
      <p className="mt-1 text-sm text-ink-secondary">选择视频或整个文件夹，系统会保留原文件名和来源路径；没有编号的素材自动获得软件编号，不需要手工改名。旧文件名里的编号、素材分组、平台标注、口播台词和全景标记仍作为兼容资料读取。导入不会调用 AI，也不移动或重命名原文件。勾选素材、选好画面模型，点一次「分析素材」：程序先整理已有资料，再让画面模型看非口播素材。口播镜头不看画面。</p></div>
    <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <p className="text-sm font-medium text-ink">导入素材</p>
      <div className="flex flex-wrap gap-4">
        <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink focus-within:ring-2 focus-within:ring-accent ${busy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择视频</span>
          <input className="sr-only" type="file" multiple accept=".mp4,.mov,.avi,.webm" aria-label="选择实拍视频" disabled={busy || !index}
            onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
        </label>
        <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink focus-within:ring-2 focus-within:ring-accent ${busy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择文件夹</span>
          <input className="sr-only" type="file" multiple {...{ webkitdirectory: '' }} aria-label="选择实拍文件夹" disabled={busy || !index}
            onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
        </label>
      </div>
      <p className="text-xs text-ink-tertiary">单文件不超过 256 MiB；每次请求不超过 100 个文件、512 MiB。关闭页面后可重新选择原文件夹，已保存且内容相同的文件会跳过。同内容的新来源不重复算一条素材；同名但内容不同会分别保存。同一编号的几份文件会全部列出，生成时按脚本号轮流使用。</p>
      {progress && <p role="status" className="text-sm text-ink-secondary">{progress}</p>}
      {uploading && <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.abort()}>停止本次导入</button>}
      {failures.length > 0 && <div className="space-y-2">
        <ul className="max-h-40 overflow-auto text-sm text-fail">{failures.map((item, i) => <li key={i}>{item.file.webkitRelativePath || item.file.name}：{item.message}</li>)}</ul>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void upload(failures.map(item => item.file))}>重试未完成文件</button>
      </div>}
    </div>
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    <div className="space-y-3 rounded-lg border border-hairline bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink">
        <strong>已选 {selectedItems.length} 段</strong>
        {view && <span className="text-xs text-ink-secondary">{view.items.length} 条素材 · {items.length} 个来源</span>}
        <span className="text-xs text-ink-secondary">画面 {visualCount} · 口播 {speechCount}</span>
        <span className="flex-1" />
        <button type="button" className="btn-secondary" disabled={frozen || !items.length}
          onClick={() => setSelected(new Set(items.filter(item => item.available && !item.excluded).map(item => item.bindingId)))}>全选所有素材</button>
        <button type="button" className="btn-secondary" disabled={frozen || !selectedItems.length} onClick={() => setSelected(new Set())}>取消全选</button>
        <button type="button" className="btn-secondary" disabled={frozen} onClick={() => setSelected(new Set(notes?.defaultSelection ?? []))}>恢复默认</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-secondary">画面分析用页面最上面的「AI 模型」</span>
        <span className="text-xs text-ink-secondary">文件名整理：程序直接读 · 不调用模型、不花钱</span>
        {notes?.speechService && <span className={`text-xs ${notes.speechService.configured ? 'text-ink-secondary' : 'text-warn'}`}>
          原声识别：{notes.speechService.name} · {notes.speechService.configured ? '已配置' : '未配置'}
        </span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {running || organizing
          ? <button type="button" className="btn-secondary" disabled={stopping} onClick={() => void stopOrganize()}>{stopping ? '正在停止…' : '停止本次分析'}</button>
          : <button type="button" className="btn-primary" disabled={readOnly || !selectedItems.length || (requiresVision && !selectedModelId) || !!editing || busy}
            onClick={() => { if (notes) void organize(notes, selectedItems.map(item => item.bindingId), selectedModelId); }}>分析素材</button>}
        <span className="text-xs text-ink-secondary">{selectedItems.length} 段{runText ? ` · ${runText}` : ''}</span>
      </div>
      <p className="text-xs text-ink-secondary">默认只分析选中脚本用到的素材；勾选可以覆盖，只影响这次分析，生成前检查仍按脚本要求。运行开始后选择会冻结。停止或失败后再次点「分析素材」只补没完成的项，已缓存的不重复调模型。</p>
      {requiresVision && !selectedModelId && <p className="text-xs text-warn">要分析画面，先在页面最上面选「AI 模型」；也可以先导入视频并手动填写说明。</p>}
      {notes?.run && <div className="space-y-2">
        {stage('第 1 步 整理（本地）', runProgress?.organize)}
        {stage('第 2 步 画面', runProgress?.video)}
        {stage('第 2 步 口播', runProgress?.speech)}
        {errors.length > 0 && <div className="space-y-2">
          <p className="text-xs text-fail">失败 {errors.length} 条，按阶段和原因分组：</p>
          <ul className="space-y-1 text-xs text-fail">{visibleErrorGroups.map((group, i) => <li key={i}>
            <p>{group.stage === 'organize' ? '整理' : group.stage === 'video' ? '画面' : '口播'}：{group.message}（{group.bindingIds.length} 条）</p>
            <p className="break-all text-ink-tertiary">{group.bindingIds.map(id => notes.items.find(note => note.bindingId === id)?.sourceName ?? id).join('、')}</p>
          </li>)}</ul>
          {errorGroups.length > 5 && <button type="button" className="btn-secondary" onClick={() => setShowAllErrors(value => !value)}>{showAllErrors ? '收起失败原因' : `展开全部 ${errorGroups.length} 组`}</button>}
        </div>}
        {notes.run.message && !running && <p role="status" className="text-sm text-ink-secondary">{runText}：{notes.run.message}</p>}
      </div>}
    </div>
    {items.length > 0 && <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.85fr)]">
      <section className="min-w-0 space-y-2">
        <div className="overflow-auto rounded-lg border border-hairline">
          <table className="w-full table-fixed text-left text-xs">
            <thead className="bg-surface-subtle text-ink-secondary">
              <tr><th className="w-8 p-2" /><th className="p-2">画面说明 / 原文件名</th><th className="w-12 p-2">类型</th>
                <th className="w-20 p-2">分组</th><th className="w-20 p-2">平台</th>
                <th className="w-16 p-2">状态</th><th className="w-16 p-2">有效片段</th></tr>
            </thead>
            <tbody>{visible.map(item => {
              const status = statusOf(item, notes?.run);
              const active = detail?.bindingId === item.bindingId;
              const viewItem = view?.items.find(entry => entry.sources.some(source => source.bindingId === item.bindingId));
              const viewSource = viewItem?.sources.find(source => source.bindingId === item.bindingId);
              return <tr key={item.bindingId} onClick={() => setDetailId(item.bindingId)}
                className={`cursor-pointer border-t border-hairline align-top ${active ? 'bg-surface-subtle' : 'hover:bg-surface-subtle'} ${item.excluded ? 'opacity-60' : ''}`}>
                <td className="p-2" onClick={event => event.stopPropagation()}>
                  <input type="checkbox" aria-label={`选择 ${item.sourceName}`} checked={selected.has(item.bindingId)}
                    disabled={frozen || item.excluded || !item.available} onChange={event => toggle(item.bindingId, event.target.checked)} />
                </td>
                <td className="p-2">
                  <p className="break-words text-sm text-ink" title={shortResult(item)}>{shortResult(item)}</p>
                  <p className="mt-1 break-all text-[11px] text-ink-secondary" title={item.sourceName}>{item.sourceName}</p>
                  <p className="mt-1 text-[10px] text-ink-tertiary">{participatesInGeneration(item) ? '参与生成' : '不参与生成'}</p>
                </td>
                <td className="p-2 text-ink-secondary">{item.voiceOver ? '口播' : '画面'}</td>
                <td className="break-all p-2 text-ink-secondary" title={viewSource?.group || undefined}>{viewSource?.group || '—'}</td>
                <td className="break-all p-2 text-ink-secondary">{platformLabel(viewSource?.platforms ?? [])}</td>
                <td className={`p-2 ${status.tone}`}>{status.text}</td>
                <td className="whitespace-nowrap p-2 text-ink-secondary">{rangeOf(item)}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {items.length > 20 && <button type="button" className="btn-secondary" onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : `查看全部 ${items.length} 个来源`}</button>}
        {!items.length && <p className="text-sm text-ink-secondary">还没有素材。先用上面的「选择视频」或「选择文件夹」导入。</p>}
        {missing.length > 0 && <details className="text-sm text-ink-secondary"><summary>有 {missing.length} 个编号需要补资料或文件</summary>
          <ul className="mt-2 max-h-48 overflow-auto">{missing.map(code => <li key={code.logicalCode}>{code.logicalCode}：{code.defined ? '有素材资料，但没有可用视频' : '编号未定义，也没有可用视频'}{code.referencedBy.length ? `，影响 ${code.referencedBy.length} 条脚本` : ''}</li>)}</ul>
        </details>}
      </section>
      <aside className="min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start">
        {detail && <>
          {detail.available && !detail.excluded
            ? <video key={detail.source.assetId} controls preload="metadata" className="aspect-video w-full rounded-lg bg-black"
              src={`/api/live-mixcut/assets/${encodeURIComponent(detail.source.assetId)}/preview?projectId=${encodeURIComponent(projectId)}`} />
            : <div className="flex aspect-video w-full items-center justify-center rounded-lg border border-hairline bg-surface-subtle text-xs text-ink-tertiary">
              {detail.excluded ? '预览文件，已排除' : '文件不可用'}</div>}
          <div><p className="break-all text-sm font-medium text-ink" title={detail.sourceName}>原文件名：{detail.sourceName}</p>
            <p className="mt-1 break-all text-xs text-ink-secondary">来源：{detailViewItem?.sources.find(source => source.bindingId === detail.bindingId)?.sourcePath ?? detail.sourceName}</p>
            <p className="mt-1 text-xs text-ink-secondary">软件编号：{detail.logicalCode ?? '待分配'} · {detail.voiceOver ? '口播镜头' : '非口播镜头'}
              {detail.analysis ? ` · ${toSeconds(detail.analysis.durationUs)} 秒` : ''} · {statusOf(detail, notes?.run).text}</p>
            <MaterialTags group={detailViewItem?.sources.find(source => source.bindingId === detail.bindingId)?.group ?? ''}
              platforms={detailViewItem?.sources.find(source => source.bindingId === detail.bindingId)?.platforms ?? []} />
            {detailViewItem && detailViewItem.sources.length > 1 && <p className="text-xs text-ink-secondary">
              同一素材有 {detailViewItem.sources.length} 个来源，编号：{[...new Set(detailViewItem.sources.map(source => source.logicalCode).filter(Boolean))].join('、') || '未编号'}
            </p>}</div>
          <div className="flex flex-wrap items-center gap-2">
            <CodeEditor key={`${detail.bindingId}:${detail.logicalCode}`} value={detail.logicalCode ?? ''} disabled={busy || frozen}
              onSave={code => void saveCode(detail.bindingId, code)} />
            <span className="text-xs text-ink-tertiary">{participatesInGeneration(detail) ? '参与生成' : '不参与生成'}</span>
          </div>
          {editing?.item.bindingId === detail.bindingId
            ? <NoteEditor key={detail.bindingId} item={editing.item} busy={busy} onSave={content => void saveNote(content)} onCancel={() => setEditing(null)} />
            : detail.voiceOver
              ? <SpeechBody item={detail} busy={busy} serviceName={notes?.speechService?.name ?? '原声识别'}
                onEdit={() => { if (notes) setEditing({ item: detail, revision: notes.revision }); }} />
              : <DetailBody item={detail} busy={busy} onEdit={() => { if (notes) setEditing({ item: detail, revision: notes.revision }); }} />}
        </>}
      </aside>
    </div>}
  </div>;
}
