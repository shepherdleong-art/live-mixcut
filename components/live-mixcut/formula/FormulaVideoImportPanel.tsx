'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { FormulaMaterialIndex } from '@/lib/live-mixcut/formula/material-bindings';
import type { FormulaMaterialNoteItem, FormulaMaterialNotesView, FormulaMaterialProgressView } from '@/lib/live-mixcut/formula/material-notes';
import type { FormulaMaterialView } from '@/lib/live-mixcut/formula/material-view';
import type { DesktopBridge, LinkedImportProgress } from '@/desktop/bridge-types';
import { groupFormulaVideoUploads, isPreviewProxyUpload } from '@/lib/live-mixcut/formula/video-upload';
import { fingerprintsEqual } from '@/lib/live-mixcut/fingerprint-format';
import FormulaMaterialBrowser from './FormulaMaterialBrowser';
import FormulaMaterialReadinessPanel from './FormulaMaterialReadinessPanel';
import PreviewProxyDialog from './PreviewProxyDialog';
import browserStyles from './formula-material-browser.module.css';
import { useFormulaMaterialUsage } from './use-material-usage';

type MaterialModel = { id: string; name: string; model: string };
type NotesView = FormulaMaterialNotesView & { videoProviders?: MaterialModel[] };

// 桌面桥接是外部环境事实，不是 React 状态；浏览器永远返回 null。
const subscribeDesktopBridge = () => () => {};
const readDesktopBridge = (): DesktopBridge | null => (
  typeof window === 'undefined'
    ? null
    : (window as Window & { desktopBridge?: DesktopBridge }).desktopBridge ?? null
);
const readServerDesktopBridge = (): DesktopBridge | null => null;

function needsVision(items: readonly FormulaMaterialNoteItem[], bindingIds: readonly string[]): boolean {
  const selected = new Set(bindingIds);
  return items.some(item => selected.has(item.bindingId) && item.needsModel);
}

function isContentReviewRejection(message: string): boolean {
  return /HTTP\s*451|内容审核拒绝/i.test(message);
}

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
}

export default function FormulaVideoImportPanel({ projectId, batchId, stepActive, inputRevision, readOnly, onChanged, onEnterScripts, aiModelId, onModelLock, aiControls, notice, openAssetRequest, inputEditing, onReviseInput, revising }: {
  projectId: string; batchId: string; stepActive: boolean; inputRevision: number; readOnly: boolean; onChanged: () => Promise<void>;
  onEnterScripts: () => void;
  /** 页面最上面选的「AI 模型」（工单 13），画面分析用它；空字符串表示还没选。 */
  aiModelId: string;
  /** 分析进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
  /** 与「导入与分析」放在同一紧凑展开区，避免额外占一行挤压素材画面。 */
  aiControls?: ReactNode;
  /** 锁定、修改输入等页面级提示。 */
  notice?: ReactNode;
  /** 从生成设置的缺口跳过来时要打开的素材；只负责选中并展开现有编辑器。 */
  openAssetRequest?: { assetId: string; nonce: number } | null;
  /** 输入已锁定时，素材状态页直接提供「修改下一轮输入」。 */
  inputEditing?: { editable: boolean; canRevise: boolean; revisionId: string | null };
  onReviseInput?: () => Promise<void> | void;
  revising?: boolean;
}) {
  const [index, setIndex] = useState<FormulaMaterialIndex | null>(null);
  const [notes, setNotes] = useState<NotesView | null>(null);
  const [view, setView] = useState<FormulaMaterialView | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const desktopBridge = useSyncExternalStore(subscribeDesktopBridge, readDesktopBridge, readServerDesktopBridge);
  const [linkedBusy, setLinkedBusy] = useState(false);
  const [linkedProgress, setLinkedProgress] = useState<LinkedImportProgress | null>(null);
  const [linkedRequestId, setLinkedRequestId] = useState<string | null>(null);
  const [linkedResult, setLinkedResult] = useState<{ imported: number; skipped: number; failed: Array<{ name: string; message: string }> } | null>(null);
  const [error, setError] = useState('');
  const [analysisError, setAnalysisError] = useState('');
  const [reviewError, setReviewError] = useState<{ bindingId: string; message: string } | null>(null);
  const [progress, setProgress] = useState('');
  const [failures, setFailures] = useState<Array<{ file: File; message: string }>>([]);
  const [showAllErrors, setShowAllErrors] = useState(false);
  const [dynamicGrid, setDynamicGrid] = useState(false);
  const [detailAssetId, setDetailAssetId] = useState<string | null>(null);
  const [proxyDialog, setProxyDialog] = useState<{ open: boolean; firstRun: boolean }>({ open: false, firstRun: false });
  const [openDetailsRequest, setOpenDetailsRequest] = useState<{ assetId: string; nonce: number } | null>(null);
  // 外部（生成设置）要求打开某段素材：选中并展开片段／说明编辑器。
  const externalOpenNonce = openAssetRequest?.nonce ?? 0;
  useEffect(() => {
    if (!openAssetRequest?.assetId) return;
    // 延后一拍发起，避免在 effect 体内同步写状态造成级联渲染。
    const timer = window.setTimeout(() => {
      setDetailAssetId(openAssetRequest.assetId);
      setOpenDetailsRequest({ assetId: openAssetRequest.assetId, nonce: externalOpenNonce });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openAssetRequest?.assetId, externalOpenNonce]);
  const [stopping, setStopping] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const organizeRef = useRef<AbortController | null>(null);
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
    return next;
  }, [notesUrl]);
  const loadView = useCallback(async (signal?: AbortSignal) => {
    const next = await read<FormulaMaterialView>(await fetch(viewUrl, { cache: 'no-store', signal }));
    if (!signal?.aborted) {
      setView(next);
      setDetailAssetId(current => current && next.items.some(item => item.assetId === current)
        ? current : next.items[0]?.assetId ?? null);
    }
    return next;
  }, [viewUrl]);
  /** 片段/说明保存或撤销后，统一刷新编号索引、说明和预览读数。 */
  const reloadDetails = useCallback(async () => {
    await Promise.all([loadIndex(), loadNotes(), loadView()]);
    await onChanged();
  }, [loadIndex, loadNotes, loadView, onChanged]);
  const materialUsage = useFormulaMaterialUsage(projectId, batchId, reloadDetails);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(materialsUrl, { cache: 'no-store', signal: controller.signal }).then(read<FormulaMaterialIndex>)
      .then(value => { if (!controller.signal.aborted) setIndex(value); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    void fetch(notesUrl, { cache: 'no-store', signal: controller.signal }).then(read<NotesView>)
      .then(value => { if (!controller.signal.aborted) setNotes(value); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    void fetch(viewUrl, { cache: 'no-store', signal: controller.signal }).then(read<FormulaMaterialView>)
      .then(value => { if (!controller.signal.aborted) {
        setView(value);
        setDetailAssetId(current => current && value.items.some(item => item.assetId === current)
          ? current : value.items[0]?.assetId ?? null);
      } })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    return () => controller.abort();
  }, [materialsUrl, notesUrl, viewUrl, inputRevision]);
  const running = notes?.run?.state === 'running';
  const items = notes?.items ?? [];
  const importBusy = busy || linkedBusy;
  const analysisBindingIds = notes?.defaultSelection ?? [];
  const models = notes?.videoProviders;
  const selectedModelId = models?.some(model => model.id === aiModelId) ? aiModelId : '';
  const requiresModel = items.some(item => analysisBindingIds.includes(item.bindingId) && item.needsModel);
  const detailViewItem = view?.items.find(item => item.assetId === detailAssetId) ?? null;
  const detailCandidates = detailViewItem
    ? items.filter(item => detailViewItem.sources.some(source => source.bindingId === item.bindingId)) : [];
  const detail = detailCandidates.find(item => item.bindingId === detailViewItem?.descriptionBindingId)
    ?? detailCandidates.find(item => item.profile) ?? detailCandidates[0] ?? null;
  const errors = notes?.run?.errors ?? [];
  const errorGroups = [...errors.reduce((groups, error) => {
    const key = JSON.stringify([error.stage, error.phase ?? null, error.message]);
    const current = groups.get(key);
    if (current) current.bindingIds.push(error.bindingId);
    else groups.set(key, { stage: error.stage, message: error.message, bindingIds: [error.bindingId] });
    return groups;
  }, new Map<string, { stage: string; phase?: string; message: string; bindingIds: string[] }>()).values()];
  const visibleErrorGroups = showAllErrors ? errorGroups : errorGroups.slice(0, 5);
  const failedAnalysisBindingIds = new Set(errors.filter(error =>
    error.stage === 'video' || error.stage === 'speech' || error.stage === 'review')
    .map(error => error.bindingId));
  const overallTotal = notes?.run?.total ?? 0;
  const overallCompleted = Math.min(overallTotal, notes?.run?.succeeded ?? 0);
  const overallFailed = Math.min(overallTotal, failedAnalysisBindingIds.size);
  const overallPending = Math.max(0, overallTotal - overallCompleted - overallFailed);
  const noteByBinding = new Map(items.map(item => [item.bindingId, item]));
  const failedMaterials = new Map<string, { note: FormulaMaterialNoteItem; message: string }>();
  const materialById = new Map(view?.items.map(item => [item.assetId, item]));
  for (const failure of errors) {
    const note = noteByBinding.get(failure.bindingId);
    if (!note) continue;
    const current = failedMaterials.get(note.source.assetId);
    if (!current || isContentReviewRejection(failure.message)) {
      failedMaterials.set(note.source.assetId, { note, message: failure.message });
    }
  }
  const analysisStatusByAsset = Object.fromEntries((view?.items ?? []).map(item => {
    const related = item.sources.map(source => noteByBinding.get(source.bindingId))
      .filter((note): note is FormulaMaterialNoteItem => Boolean(note));
    const status = item.analysis ? 'completed' as const
      : related.some(note => note.videoAnalysisError || failedAnalysisBindingIds.has(note.bindingId)) ? 'failed' as const : 'pending' as const;
    return [item.assetId, status];
  }));
  const contentReviewRejected = errors.some(error => isContentReviewRejection(error.message));

  // 分析进行中时锁住「AI 模型」；卸载时放开。
  const modelLocked = running || organizing;
  useEffect(() => { onModelLock?.('material-analysis', modelLocked); }, [modelLocked, onModelLock]);
  useEffect(() => () => onModelLock?.('material-analysis', false), [onModelLock]);

  const organize = useCallback(async (modelId: string, requestedBindingIds?: string[], reviewBoundaryOnly = false) => {
    if (organizeRef.current || readOnly) return;
    const controller = new AbortController();
    organizeRef.current = controller;
    sawRunning.current = false;
    setOrganizing(true); setError(''); setAnalysisError('');
    const reviewBindingId = reviewBoundaryOnly ? requestedBindingIds?.[0] : undefined;
    if (reviewBindingId) setReviewError(null);
    try {
      const current = await loadNotes(controller.signal);
      controller.signal.throwIfAborted();
      if (current.run?.state === 'running') return;
      const bindingIds = requestedBindingIds ?? current.defaultSelection;
      if (!bindingIds.length) return;
      const requiresVision = reviewBoundaryOnly || needsVision(current.items, bindingIds);
      if (requiresVision && !current.videoProviders?.some(model => model.id === modelId)) {
        throw new Error('请选择可用的画面分析模型');
      }
      const next = await read<NotesView>(await fetch(notesUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ expectedRevision: current.revision, bindingIds, visionProviderId: requiresVision ? modelId : null,
          dynamicGrid, reviewBoundaryOnly }) }));
      controller.signal.throwIfAborted();
      setNotes({ ...next, videoProviders: current.videoProviders });
      await loadView();
      await onChanged();
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : '分析失败';
        if (reviewBindingId) setReviewError({ bindingId: reviewBindingId, message });
        else setAnalysisError(message);
      }
      await loadNotes().catch(() => {});
    } finally { if (organizeRef.current === controller) { organizeRef.current = null; setOrganizing(false); } }
  }, [notesUrl, readOnly, onChanged, loadNotes, loadView, dynamicGrid]);

  async function stopOrganize(): Promise<boolean> {
    if (stopping) return false;
    setStopping(true); setError(''); setAnalysisError('');
    organizeRef.current?.abort();
    try {
      const latest = await loadNotes();
      if (latest.run?.state === 'running') {
        const next = await read<NotesView>(await fetch(notesUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', runId: latest.run.id, expectedRevision: latest.revision }) }));
        setNotes({ ...next, videoProviders: latest.videoProviders });
      }
      // 停止不是丢弃：已完成的分析与归类要立即回填到文件夹列表和计数。
      await loadView();
      return true;
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : '停止失败，请重试');
      return false;
    } finally { setStopping(false); }
  }
  useEffect(() => {
    if (!running && !organizing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | null = null;
    let lastResultViewKey = '';
    const tick = async () => {
      try {
        // 运行中只取轻量进度；结束后再取一次完整素材列表。
        const progress = await read<FormulaMaterialProgressView>(await fetch(`${notesUrl}&progress=1`, { cache: 'no-store', signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (progress.run?.state === 'running') sawRunning.current = true;
        const nextRun = progress.run;
        if (nextRun) {
          setNotes(current => current ? { ...current, run: {
            providerName: '', model: '', bindingIds: [], providers: { vision: null, boundary: null, speech: null },
            ...current.run, ...nextRun,
          } } : current);
          // 每完成一条就回填文件夹计数和列表；切文件夹、改用途仍只走本地 API。
          const resultViewKey = `${nextRun.succeeded}:${nextRun.progress.video.done}:`
            + `${nextRun.progress.review.done}:`
            + `${nextRun.progress.boundary?.final.done ?? 0}:`
            + `${nextRun.progress.classify.done}:${nextRun.state}`;
          if (resultViewKey !== lastResultViewKey) {
            lastResultViewKey = resultViewKey;
            await loadView();
          }
        }
        // 只在新运行真的跑过之后再收尾，避免第一次轮询读到上一条已完成的记录。
        if (sawRunning.current && progress.run && progress.run.state !== 'running') {
          if (timer) clearInterval(timer);
          timer = null;
          await loadNotes();
          await loadView();
        }
      } catch { /* 下一拍再试 */ }
    };
    timer = setInterval(() => { void tick(); }, 1500);
    return () => { if (timer) clearInterval(timer); controller.abort(); };
  }, [running, organizing, notesUrl, loadNotes, loadView]);
  useEffect(() => () => { controllerRef.current?.abort(); organizeRef.current?.abort(); }, []);

  // 原生桥接只在桌面壳里存在；浏览器继续用文件输入回退。
  useEffect(() => {
    const onLinkedProgress = (event: Event): void => {
      const detail = (event as CustomEvent<LinkedImportProgress>).detail;
      if (!detail || typeof detail.name !== 'string' || !Number.isInteger(detail.completed)) return;
      setLinkedProgress(detail);
      setLinkedRequestId(detail.requestId);
    };
    window.addEventListener('creative-studio:linked-import-progress', onLinkedProgress);
    return () => window.removeEventListener('creative-studio:linked-import-progress', onLinkedProgress);
  }, []);

  /**
   * 桌面原路径登记：路径只由原生选择器产生，主进程逐条调用受桌面密钥保护的
   * 回环接口。这里只显示 basename 和逐条状态，不在渲染进程拼本机路径。
   */
  async function importLinkedSelection(kind: 'files' | 'folder') {
    const bridge = desktopBridge;
    if (!bridge || linkedBusy || readOnly) return;
    setLinkedBusy(true); setError(''); setLinkedResult(null); setLinkedProgress(null); setLinkedRequestId(null); setProgress('');
    try {
      const result = kind === 'files'
        ? await bridge.chooseMediaFiles({ batchId })
        : await bridge.chooseFolder({ batchId });
      if (!result) return; // 取消文件夹选择
      const failed = result.failed.map(item => ({ name: item.name, message: item.message }));
      setLinkedResult({ imported: result.imported, skipped: result.skipped, failed });
      setProgress(`本次登记 ${result.imported} 个原片，已存在 ${result.skipped} 个，失败 ${failed.length} 个。`);
      if (result.total > 0) {
        await Promise.all([loadIndex(), loadNotes(), loadView()]);
        await onChanged();
        if (result.imported > 0) void maybePromptPreviewProxy();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '原片登记失败');
    } finally {
      setLinkedBusy(false);
    }
  }

  /**
   * 批次首次导入成功后提示一次「开启 / 暂时跳过」代理。
   * 已经决定过的批次（含分多次导入）不再弹窗；从素材页仍可重新打开。
   */
  async function maybePromptPreviewProxy(): Promise<void> {
    try {
      const response = await fetch(
        `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`,
        { cache: 'no-store' },
      );
      if (!response.ok) return;
      const state = await response.json() as { mode: string | null };
      if (state.mode === null) setProxyDialog({ open: true, firstRun: true });
    } catch {
      // 提示失败不影响导入本身；用户仍可从素材页打开代理窗口。
    }
  }

  async function upload(files: File[]) {
    if (!index || controllerRef.current) return;
    // 工作台生成的预览代理与未完成文件不是正式素材，重新选择整个文件夹时跳过。
    const formal = files.filter(file => !isPreviewProxyUpload(file));
    if (!formal.length) {
      setProgress('所选文件都是工作台生成的预览代理，已跳过。');
      return;
    }
    files = formal;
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
        await Promise.all([loadIndex(), loadNotes(), loadView()]);
        await onChanged();
        if (imported > 0) void maybePromptPreviewProxy();
      }
      catch (err) { setError(err instanceof Error ? err.message : '刷新失败'); }
    }
  }

  const missing = index?.codes.filter(code => code.status !== 'available' && (code.defined || code.referencedBy.length)) ?? [];
  const runProgress = notes?.run?.progress;
  const stage = (label: string, value: { total: number; done: number; failed: number; reused?: number } | undefined) => value && value.total > 0
    ? <div className="space-y-1"><div className="flex justify-between text-xs text-ink-secondary"><span>{label}</span><span>{value.done} / {value.total}{value.reused ? ` · 复用 ${value.reused}` : ''}{value.failed ? ` · ${value.failed} 条失败` : ''}</span></div>
      <div className="h-1.5 overflow-hidden rounded bg-surface-subtle"><span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round(value.done / value.total * 100))}%` }} /></div></div>
    : null;
  const stageProgress = <>
    {stage('本地整理', runProgress?.organize)}
    {stage('画面分析', runProgress?.video)}
    {stage('原声与拍摄口令', runProgress?.speech)}
    {stage('自动归类', runProgress?.classify)}
    {stage('Luna 粗定位', runProgress?.boundary?.coarse)}
    {stage('入点复核', runProgress?.boundary?.startReview)}
    {stage('出点复核', runProgress?.boundary?.endReview)}
    {stage('有效片段计算', runProgress?.boundary?.final ?? runProgress?.review)}
  </>;
  const runText = notes?.run
    ? running ? '正在分析' : notes.run.state === 'completed' ? '完成' : notes.run.state === 'cancelled' ? '已停止'
      : notes.run.succeeded > 0 ? '部分完成' : '未完成'
    : '';
  const usageControl = (assetId: string) => {
    const item = materialById.get(assetId);
    if (!item || !item.sources.some(source => source.excludedReason !== 'preview')) return null;
    return <div className="space-y-1">
      <button type="button" className="btn-secondary text-xs"
        title={item.disabled ? '让这段原片重新参与本批次，原有的分析与人工片段都保留' : '本批次不再取用这段原片；原片、分析和人工片段都保留'}
        disabled={readOnly || !view?.editable || Boolean(modelLocked || importBusy || materialUsage.savingAssetId)}
        onClick={() => void materialUsage.setDisabled(assetId, !item.disabled)}>
        {materialUsage.savingAssetId === assetId ? '保存中…' : item.disabled ? '恢复使用' : '标为废片'}
      </button>
      {materialUsage.error?.assetId === assetId && <p role="alert" className="text-xs text-fail">{materialUsage.error.message}</p>}
    </div>;
  };
  const analysisBlockedReason = readOnly ? '批次输入已锁定'
    : importBusy ? '正在导入素材'
    : materialUsage.savingAssetId !== null ? '正在保存素材状态'
    : !notes ? '正在读取素材资料…'
    : '';
  const analyzeBlockedReason = analysisBlockedReason
    || (!analysisBindingIds.length ? '没有可分析的素材'
    : requiresModel && !selectedModelId ? '请在「导入与分析」选择 AI 模型'
    : '');
  const analyzeDisabled = Boolean(analyzeBlockedReason) || modelLocked || stopping;
  const reviewEligible = detail?.available && !detail.excluded && !detail.needsVideoObservation
    && !detailViewItem?.voiceOver && detailViewItem?.rangeStatus !== 'current' && !detailViewItem?.manualRangeIssue;
  const reviewFailure = detail && (reviewError?.bindingId === detail.bindingId ? reviewError.message
    : errors.find(item => item.bindingId === detail.bindingId && item.stage === 'review')?.message);
  const boundaryReviewControl = detail?.videoAnalysisError && detail.available && !detail.excluded ? <>
    <button type="button" className="btn-secondary text-xs"
      disabled={Boolean(analysisBlockedReason) || modelLocked || stopping || !selectedModelId}
      title={analysisBlockedReason || (!selectedModelId ? '请先选择 AI 模型' : '仅重新分析当前素材，保留人工片段和分类')}
      onClick={() => void organize(selectedModelId, [detail.bindingId])}>重新分析</button>
    <p className="basis-full break-words text-xs text-fail">{detail.videoAnalysisError}</p>
  </> : reviewEligible && <>
    <button type="button" className="btn-secondary text-xs" disabled={readOnly || modelLocked || stopping || !selectedModelId}
      title={selectedModelId ? undefined : '请在「导入与分析」选择 AI 模型'}
      onClick={() => void organize(selectedModelId, [detail.bindingId], true)}>复核此素材有效片段</button>
    {reviewFailure && <p role="alert" className="basis-full text-xs text-fail">{reviewFailure}</p>}
  </>;
  const startAnalysis = () => { if (notes) void organize(selectedModelId); };
  const toolsPanel = <details open={items.length === 0} className={browserStyles.toolsDetails}>
    <summary>导入与分析 · {items.length} 个来源{modelLocked ? ` · ${overallCompleted}/${overallTotal}` : ''}</summary>
    <div className={browserStyles.toolsPopover}>
      {notice}
      <h2 className="sr-only">素材文件夹与画面分析</h2>
      <p className="text-xs leading-5 text-ink-secondary">导入原始视频后按八类用途浏览；分类勾选即保存，不移动或重命名原文件。没有编号的素材自动获得软件编号，全部可用原片默认参与画面分析和自动归类，口播取段仍按实际原声。</p>
      <fieldset disabled={readOnly} className="contents">{aiControls}</fieldset>
      <fieldset disabled={readOnly} className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface px-2 py-1.5">
        <p className="text-xs font-medium text-ink">导入素材</p>
        <div className="flex flex-wrap gap-2">
          {desktopBridge ? <>
            <button type="button" className="btn-secondary" disabled={importBusy || !index} onClick={() => void importLinkedSelection('files')}>选择视频</button>
            <button type="button" className="btn-secondary" disabled={importBusy || !index} onClick={() => void importLinkedSelection('folder')}>选择文件夹</button>
          </> : <>
            <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus-within:ring-2 focus-within:ring-accent ${importBusy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择视频</span>
              <input className="sr-only" type="file" multiple accept=".mp4,.mov,.avi,.webm" aria-label="选择实拍视频" disabled={importBusy || !index}
                onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
            </label>
            <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus-within:ring-2 focus-within:ring-accent ${importBusy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择文件夹</span>
              <input className="sr-only" type="file" multiple {...{ webkitdirectory: '' }} aria-label="选择实拍文件夹" disabled={importBusy || !index}
                onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
            </label>
          </>}
        </div>
        <p className="w-full text-xs leading-5 text-ink-secondary">{desktopBridge
          ? '默认登记原片路径。开启预览代理后，代理保存在原片文件夹的 proxy 子目录。'
          : '网页导入会将视频复制到工作台数据目录。开启预览代理后，代理保存在托管副本旁的 proxy 子目录。'}</p>
        {desktopBridge && linkedProgress && <p role="status" className="text-xs text-ink-secondary">
          {linkedProgress.status === 'processing'
            ? `正在登记 ${linkedProgress.name}（第 ${linkedProgress.completed + 1} / ${linkedProgress.total} 条）`
            : linkedProgress.status === 'imported'
              ? `已登记原片 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`
              : linkedProgress.status === 'skipped'
                ? `已存在 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`
                : `登记失败 ${linkedProgress.completed} / ${linkedProgress.total}：${linkedProgress.name}`}
        </p>}
        {progress && <p role="status" className="text-xs text-ink-secondary">{progress}</p>}
        {linkedBusy && linkedRequestId && <button type="button" className="btn-secondary"
          onClick={() => { void desktopBridge?.cancelLinkedImport(linkedRequestId); }}>停止本次导入</button>}
        {uploading && <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.abort()}>停止本次导入</button>}
        {desktopBridge ? <details className="w-full text-xs text-ink-secondary"><summary className="cursor-pointer">托管复制（会把文件复制到工作台）</summary>
          <div className="mt-1 flex flex-wrap gap-2">
            <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus-within:ring-2 focus-within:ring-accent ${importBusy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择视频并复制</span>
              <input className="sr-only" type="file" multiple accept=".mp4,.mov,.avi,.webm" aria-label="选择实拍视频并托管复制" disabled={importBusy || !index}
                onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
            </label>
            <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus-within:ring-2 focus-within:ring-accent ${importBusy || !index ? 'opacity-50' : 'hover:bg-surface-subtle'}`}><span>选择文件夹并复制</span>
              <input className="sr-only" type="file" multiple {...{ webkitdirectory: '' }} aria-label="选择实拍文件夹并托管复制" disabled={importBusy || !index}
                onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
            </label>
          </div>
          <p className="mt-1 max-w-xl">这条备选会把原片复制到工作台托管；单文件不超过 256 MiB，每次请求不超过 100 个文件、512 MiB。关闭页面后可重新选择原文件夹，已保存且内容相同的文件会跳过。</p>
        </details> : <details className="ml-auto text-xs text-ink-secondary"><summary className="cursor-pointer">格式与重复导入</summary>
          <p className="mt-1 max-w-xl">单文件不超过 256 MiB；每次请求不超过 100 个文件、512 MiB。关闭页面后可重新选择原文件夹，已保存且内容相同的文件会跳过。同内容的新来源不重复算一条素材；同名但内容不同会分别保存。</p>
        </details>}
        {linkedResult && linkedResult.failed.length > 0 && <ul className="max-h-28 w-full overflow-auto text-xs text-fail">
          {linkedResult.failed.map((item, i) => <li key={i}>{item.name}：{item.message}</li>)}
        </ul>}
        {failures.length > 0 && <div className="space-y-2">
          <ul className="max-h-28 w-full overflow-auto text-xs text-fail">{failures.map((item, i) => <li key={i}>{item.file.webkitRelativePath || item.file.name}：{item.message}</li>)}</ul>
          <button type="button" className="btn-secondary" disabled={importBusy} onClick={() => void upload(failures.map(item => item.file))}>重试未完成文件</button>
        </div>}
      </fieldset>
      {error && <p role="alert" className="mt-2 text-sm text-fail">{error}</p>}
      {analysisError && <p role="alert" className="mt-2 text-sm text-fail">{analysisError}</p>}
      <div className="mt-2 space-y-2 rounded-lg border border-hairline bg-surface px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {running || organizing
            ? <button type="button" className="btn-secondary" disabled={readOnly || stopping} onClick={() => void stopOrganize()}>{stopping ? '正在停止…' : '停止本次分析'}</button>
            : <button type="button" className="btn-primary" disabled={analyzeDisabled}
              onClick={startAnalysis}>分析素材</button>}
          <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary" title="对本次新分析的素材发送全片宫格图（可核验片尾时附末秒密集宫格）">
            <input type="checkbox" checked={dynamicGrid} disabled={readOnly || running || organizing}
              onChange={event => setDynamicGrid(event.target.checked)} />
            宫格分析（试用）
          </label>
          <span className="text-xs text-ink-secondary">{analysisBindingIds.length} 段{runText ? ` · ${runText}` : ''}</span>
          {notes?.speechService && <span className={`text-xs ${notes.speechService.configured ? 'text-ink-tertiary' : 'text-warn'}`}>
            原声：{notes.speechService.name} · {notes.speechService.configured ? '已配置' : '未配置'}
          </span>}
          <details className="ml-auto text-xs text-ink-secondary"><summary className="cursor-pointer">分析范围与重试</summary>
            <p className="mt-1 max-w-xl">默认分析当前全部可用原片，没有脚本或编号也会分析；文件夹浏览和多窗口改动不影响正在进行的分析。停止或失败后再次点「分析素材」只补没完成的项，已缓存的不重复调模型。</p>
          </details>
        </div>
        {notes?.run && <div className="space-y-1.5" data-testid="material-analysis-overall">
          <div className="flex justify-between gap-3 text-xs text-ink-secondary">
            <span>{running || organizing ? '整体分析进度' : '本次整体结果'}</span>
            <span className="font-medium text-ink">{overallCompleted} / {overallTotal}</span>
          </div>
          <div className="h-2 overflow-hidden rounded bg-surface-subtle" role="progressbar" aria-label="素材分析整体进度"
            aria-valuemin={0} aria-valuemax={overallTotal} aria-valuenow={overallCompleted}>
            <span className={`block h-full ${overallFailed ? 'bg-warn' : 'bg-accent'}`}
              style={{ width: `${overallTotal ? Math.min(100, Math.round(overallCompleted / overallTotal * 100)) : 0}%` }} />
          </div>
          <p className="text-xs text-ink-secondary" aria-live="polite">
            已完成 {overallCompleted} · 失败 {overallFailed} · {running || organizing ? '进行中/待完成' : '待完成'} {overallPending}
          </p>
          {contentReviewRejected && <p className="text-xs text-warn">有素材被上游内容审核拒绝（HTTP 451）。</p>}
          {failedMaterials.size > 0 && <>
            <p className="text-xs text-ink-secondary">可把失败素材标为废片，用其余素材继续生产。只影响本批次，原片保留。</p>
            <ul className="max-h-44 space-y-1 overflow-y-auto text-xs">
              {[...failedMaterials].map(([assetId, { note, message }]) => <li key={assetId} className="flex flex-wrap items-center justify-between gap-1 border-t border-hairline pt-1">
                <div className="min-w-0 break-all">
                  <p>{note.logicalCode && `${note.logicalCode} · `}{note.sourceName}
                    {materialById.get(assetId)?.disabled && <span className="text-warn"> · 废片</span>}
                  </p>
                  <p className="text-ink-secondary">{message}</p>
                </div>
                {usageControl(assetId)}
              </li>)}
            </ul>
          </>}
        </div>}
        {requiresModel && !selectedModelId && <p className="text-xs text-warn">要分析画面或按已有观察补归类，先在「AI 模型」里选一个支持视觉理解的模型；也可以先导入视频并手动填写说明。</p>}
        {notes?.run && <details open={running} className="space-y-2 text-xs text-ink-secondary">
          <summary className="cursor-pointer">本次分析结果{notes.run.message ? `：${runText} ${notes.run.message}` : `：${runText}`}</summary>
          <div className="mt-2 space-y-2">
            {stageProgress}
            {errors.length > 0 && <div className="space-y-2">
              <p className="text-xs text-fail">失败 {errors.length} 条，按阶段和原因分组：</p>
              <ul className="space-y-1 text-xs text-fail">{visibleErrorGroups.map((group, i) => <li key={i}>
                <p>{group.stage === 'organize' ? '整理' : group.stage === 'video' ? '画面'
                  : group.stage === 'review' ? group.phase === 'coarse' ? 'Luna 粗定位'
                    : group.phase === 'start_review' ? '入点复核'
                      : group.phase === 'end_review' ? '出点复核' : '有效片段'
                  : group.stage === 'classify' ? '自动归类' : '口播'}：{group.message}（{group.bindingIds.length} 条）</p>
                <p className="break-all text-ink-tertiary">{group.bindingIds.map(id => notes.items.find(note => note.bindingId === id)?.sourceName ?? id).join('、')}</p>
              </li>)}</ul>
              {errorGroups.length > 5 && <button type="button" className="btn-secondary" onClick={() => setShowAllErrors(value => !value)}>{showAllErrors ? '收起失败原因' : `展开全部 ${errorGroups.length} 组`}</button>}
            </div>}
          </div>
        </details>}
      </div>
      {missing.length > 0 && <details className="mt-2 text-sm text-ink-secondary"><summary>有 {missing.length} 个编号需要补资料或文件</summary>
        <ul className="mt-2 max-h-48 overflow-auto">{missing.map(code => <li key={code.logicalCode}>{code.logicalCode}：{code.defined ? '有素材资料，但没有可用视频' : '编号未定义，也没有可用视频'}{code.referencedBy.length ? `，影响 ${code.referencedBy.length} 条脚本` : ''}</li>)}</ul>
      </details>}
    </div>
  </details>;

  return <section className="flex h-full min-h-0 flex-col overflow-hidden" aria-label="实拍视频导入与分析素材">
    {stepActive && proxyDialog.open && <PreviewProxyDialog projectId={projectId} batchId={batchId} firstRun={proxyDialog.firstRun} readOnly={readOnly}
      onClose={() => setProxyDialog({ open: false, firstRun: false })} />}
    <FormulaMaterialReadinessPanel key={batchId} projectId={projectId} batchId={batchId}
      revisionKey={`${view?.revision ?? 0}:${notes?.revision ?? 0}:${notes?.run?.id ?? ''}:${notes?.run?.state ?? ''}:${notes?.run?.succeeded ?? 0}:${errors.length}`}
      disabled={readOnly || !view?.editable}
      onMaterialsChanged={reloadDetails}
      onOpenPreviewProxies={() => setProxyDialog({ open: true, firstRun: false })}
      inputEditing={inputEditing}
      onReviseInput={onReviseInput}
      revising={revising}
      analysis={{
        run: notes?.run ?? null,
        active: running || organizing || stopping,
        stopping,
        blockedReason: analysisBlockedReason,
        needsModelSelection: bindingIds => !selectedModelId && needsVision(items, bindingIds),
        error: analysisError,
        stages: stageProgress,
        onStart: bindingIds => { if (notes) void organize(selectedModelId, bindingIds); },
        onStop: readOnly ? undefined : stopOrganize,
      }}
      onOpenAsset={assetId => {
        setDetailAssetId(assetId);
        setOpenDetailsRequest(current => ({ assetId, nonce: (current?.nonce ?? 0) + 1 }));
      }}>
      {statusPanel => view ? <FormulaMaterialBrowser
        projectId={projectId} batchId={batchId} view={view} readOnly={readOnly} stepActive={stepActive}
        proxyDialogOpen={proxyDialog.open}
        onEnterScripts={onEnterScripts} analysisStatusByAsset={analysisStatusByAsset}
        selectedAssetId={detailAssetId} onSelectAsset={setDetailAssetId}
        sidebarFooter={toolsPanel} statusPanel={statusPanel}
        usageControl={detailViewItem ? usageControl(detailViewItem.assetId) : null}
        boundaryReviewControl={boundaryReviewControl}
        detailNote={detail}
        onReloadDetails={reloadDetails}
        openDetailsRequest={openDetailsRequest}
      /> : statusPanel ?? <p className="p-4 text-sm text-ink-secondary">正在读取素材资料…</p>}
    </FormulaMaterialReadinessPanel>
  </section>;
}
