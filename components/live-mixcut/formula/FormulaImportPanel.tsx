'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { FormulaInputsView, FormulaImportSessionView } from '@/lib/live-mixcut/formula/import-store';
import FormulaVideoImportPanel from './FormulaVideoImportPanel';
import FormulaColumnMapping from './FormulaColumnMapping';
import type { FormulaSheetMapping } from '@/lib/live-mixcut/formula/workbook';
import type { FormulaScriptInput, FormulaScriptFields } from '@/lib/live-mixcut/formula/script-rows';
import FormulaScriptRowEditor from './FormulaScriptRowEditor';
import FormulaGenerationSettings from './FormulaGenerationSettings';
import FormulaScriptReviewPanel from './FormulaScriptReviewPanel';
import FormulaScriptIntakePanel from './FormulaScriptIntakePanel';
import ManualScriptDialog from './ManualScriptDialog';
import type { FormulaScriptAppendReceipt } from '@/lib/live-mixcut/formula/script-append';
import ViralDraftReview, { type ViralDraftSelection, type WritingRequest } from '../viral/ViralDraftReview';
import ViralScriptPanel, { type ViralScriptSource } from '@/components/live-mixcut/viral/ViralScriptPanel';
import TopicWriteProgressPanel from '@/components/live-mixcut/viral/TopicWriteProgressPanel';
import type { TopicWriteRequest } from '@/components/live-mixcut/viral/topic-write-bridge';
import type { ViralTopicWriteOverview } from '@/lib/live-mixcut/viral/topic-write';
import AiModelBar, { useAiModelChoice } from '@/components/live-mixcut/AiModelBar';
import type { SellingPointLibraryLocateTarget } from '@/components/live-mixcut/viral/use-selling-point-library';

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '读取失败，请重试');
  return body;
}

export interface FormulaInputSummary { batchId: string; videoSources: number; scripts: number }

export default function FormulaImportPanel({ projectId, batchId, step, onSummary, onGenerated, onInputRevised, onEnterScripts, onOpenMaterials, progress, readOnly: outerReadOnly }: {
  projectId: string; batchId: string; step: 0 | 1 | 2; onSummary: (summary: FormulaInputSummary) => void;
  onGenerated: () => Promise<void>; onInputRevised: () => Promise<void>;
  /** 「进入脚本」只是导航，不检查播放、浏览或人工修改。 */
  onEnterScripts: () => void;
  /** 从生成设置跳到准备素材处理缺口；只是导航。 */
  onOpenMaterials: () => void;
  progress?: ReactNode; readOnly: boolean;
}) {
  const [inputs, setInputs] = useState<FormulaInputsView | null>(null);
  const [session, setSession] = useState<FormulaImportSessionView | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [excludeErrors, setExcludeErrors] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  // 工单 07：卖点库点击候选/证据 → 第一步原素材库定位并选中；返回时恢复卖点库原状态与焦点。
  const [libraryLocate, setLibraryLocate] = useState<{ assetId: string; logicalCode: string; fileName: string; nonce: number; source: 'preparation' | 'scripts' | 'control' } | null>(null);
  const [libraryReturnNonce, setLibraryReturnNonce] = useState(0);
  const libraryLocateNonce = useRef(0);
  const libraryLocateSource = useRef<'preparation' | 'scripts' | 'control'>('scripts');
  const handleLibraryLocate = useCallback((target: SellingPointLibraryLocateTarget, source: 'preparation' | 'scripts' | 'control') => {
    libraryLocateNonce.current += 1;
    libraryLocateSource.current = source;
    setLibraryLocate({ assetId: target.assetId, logicalCode: target.logicalCode, fileName: target.fileName, nonce: libraryLocateNonce.current, source });
    onOpenMaterials();
  }, [onOpenMaterials]);
  const handleReturnToLibrary = useCallback(() => {
    const source = libraryLocateSource.current;
    setLibraryLocate(null);
    setLibraryReturnNonce(value => value + 1);
    // 第一步内嵌卖点库定位后留在第一步；第二步/受控面板定位后回第二步原位置。
    if (source !== 'preparation') onEnterScripts();
  }, [onEnterScripts]);
  const [replaceAcknowledged, setReplaceAcknowledged] = useState(false);
  // 实拍混剪共用的一个「AI 模型」（工单 13）：分析素材、识别表头、提卖点、对照、写文案、配镜、改文案都用它。
  const aiModel = useAiModelChoice();
  const aiModelId = aiModel.modelId;
  // 哪些步骤正在跑：有一个在跑就不能换模型，停了才能换。
  const [modelLocks, setModelLocks] = useState<ReadonlySet<string>>(() => new Set());
  const setModelLock = useCallback((source: string, locked: boolean) => setModelLocks(current => {
    if (current.has(source) === locked) return current;
    const next = new Set(current);
    if (locked) next.add(source); else next.delete(source);
    return next;
  }), []);
  const [aiRequested, setAiRequested] = useState(false);
  const [stoppingAi, setStoppingAi] = useState(false);
  const [chosenSource, setScriptSource] = useState<ViralScriptSource | null>(null);
  const scriptSource = chosenSource ?? (session || inputs?.scripts ? 'import' : 'viral');
  const [writing, setWriting] = useState<WritingRequest | null>(null);
  const [viralDraft, setViralDraft] = useState<ViralDraftSelection | null>(null);
  // 工单 10：按选题写稿的进度/确认范围/完成提示（不伪造进度，只按服务端回包）。
  const [topicWriteBanner, setTopicWriteBanner] = useState('');
  const [topicWritePending, setTopicWritePending] = useState(false);
  const [topicWriteRefresh, setTopicWriteRefresh] = useState(0);
  const [topicConfirm, setTopicConfirm] = useState<{
    request: TopicWriteRequest;
    existing: Array<{ copyIndex: number; planId: string | null; title: string; buyerQuestion: string;
      audienceName: string; manualEdited: boolean; state: string }>;
    manualCount: number;
    resolve: (choice: { mode: 'append' | 'replace'; confirmManual: boolean } | null) => void;
  } | null>(null);
  const [topicConfirmMode, setTopicConfirmMode] = useState<'append' | 'replace'>('append');
  const [topicConfirmManual, setTopicConfirmManual] = useState(false);
  const draftFormId = 'draft-settings-' + batchId;
  // 「脚本与口播」内部三个页签：准备脚本 / 审脚本表 / 生成设置。
  const [scriptTab, setScriptTab] = useState<'prepare' | 'review' | 'settings'>('prepare');
  const batchIdRef = useRef(batchId);
  const scriptTabRef = useRef(scriptTab);
  const stepRef = useRef(step);
  useEffect(() => { batchIdRef.current = batchId; }, [batchId]);
  useEffect(() => { scriptTabRef.current = scriptTab; }, [scriptTab]);
  useEffect(() => { stepRef.current = step; }, [step]);
  // 切回生成设置时重新读取共享勾选：页签保持挂载，不能沿用上次进入时的旧选择。
  const [scriptsVisited, setScriptsVisited] = useState(false);
  if (step === 1 && !scriptsVisited) setScriptsVisited(true);
  const [settingsNonce, setSettingsNonce] = useState(0);
  const settingsPane = useRef<HTMLDivElement>(null);
  // 审稿页保持挂载；切回来时重新读取，另一页签刚保存的勾选和修订版本要接上。
  const [reviewNonce, setReviewNonce] = useState(0);
  const [prepareNonce, setPrepareNonce] = useState(0);
  const [reviewSelectionDirty, setReviewSelectionDirty] = useState(false);
  const [reviewFocus, setReviewFocus] = useState<{ key: string; nonce: number } | null>(null);
  const openReview = useCallback(() => {
    setReviewNonce(value => value + 1);
    setScriptTab('review');
  }, []);
  /**
   * 工单 10：绑定给 09 策划页「AI 写脚本」的真实写稿入口。
   * 仅点击才 POST；冻结当前选题修订/快照/模型/份数；不给正文、不预生成。
   * 已有稿时先弹确认范围（保留或覆盖所选计划；人工修改需额外确认）；
   * 完成且仍在准备脚本页时才自动进入审脚本表，用户已离开/切批只提示不抢焦点。
   */
  const runTopicWrite = useCallback(async (request: TopicWriteRequest,
    plan: { mode: 'append' | 'replace'; confirmManual: boolean }): Promise<string> => {
    if (!aiModelId) throw new Error('请先选择「AI 模型」再写稿');
    setTopicWritePending(true); setTopicWriteRefresh(value => value + 1); setError(''); setMessage('');
    try {
      const query = new URLSearchParams({ projectId, batchId });
      const response = await fetch(`/api/live-mixcut/viral/topic-plan/write-runs?${query}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          planIds: request.planIds, expectedRevision: request.revision, providerId: aiModelId,
          mode: plan.mode,
          ...(plan.mode === 'replace' ? { confirmOverwrite: true } : {}),
          ...(plan.mode === 'replace' && plan.confirmManual ? { confirmManualOverwrite: true } : {}),
        }),
      });
      const body = await response.json().catch(() => ({})) as ViralTopicWriteOverview & { message?: string };
      if (!response.ok) throw new Error(body.message || '按选题写稿失败，请重试');
      const overview = body;
      const executed = overview.run?.state ?? null;
      const ready = overview.counts?.plansReady ?? 0;
      const failed = overview.counts?.plansFailed ?? 0;
      const stillHere = batchIdRef.current === request.batchId && stepRef.current === 1 && scriptTabRef.current === 'prepare';
      const auto = executed === 'completed' && ready > 0;
      if (auto && stillHere) {
        setScriptSource('viral'); setTopicWriteBanner('');
        openReview();
        setMessage(overview.notice || `已写好 ${ready} 条${failed ? `，${failed} 条失败可单条重试` : ''}；已进入审脚本表。`);
        return `已把 ${request.planIds.length} 条选题计划写稿完成（成功 ${ready}${failed ? ` / 失败 ${failed} 可单条重试` : ''}）；已自动打开「审脚本表」。`;
      }
      const summary = overview.notice ? `${overview.notice} ` : '';
      setTopicWriteBanner(`${summary}${auto ? `写稿完成：成功 ${ready} 条${failed ? `，失败 ${failed} 条可重试` : ''}。`
        : executed === 'cancelled' ? '写稿已停止，已写好的保留，可继续或重试。'
          : executed === 'failed' ? `写稿全部失败（${failed} 条），已保留旧稿与计划，可重试失败项。`
            : `写稿状态：${executed ?? '未知'}。`} 可查看「审脚本表」或写稿进度。`);
      return auto ? `写稿完成（成功 ${ready} 条）；已提示可查看「审脚本表」（当前已离开准备脚本，不强跳页面）。`
        : executed === 'cancelled' ? '写稿已停止（未强跳页面）；已写好的保留，可继续写。'
          : executed === 'failed' ? `写稿失败（${failed} 条，可在写稿进度中重试失败项）。`
            : `已提交 ${request.planIds.length} 条选题计划写稿（${executed ?? '完成'}）。`;
    } finally {
      setTopicWritePending(false);
      setTopicWriteRefresh(value => value + 1);
    }
  }, [projectId, batchId, aiModelId, openReview]);
  const handleTopicWriteScripts = useCallback(async (request: TopicWriteRequest): Promise<string> => {
    if (request.projectId !== projectId || request.batchId !== batchId) {
      throw new Error('写稿请求与当前批次不一致，已忽略');
    }
    if (!request.planIds.length) throw new Error('没有已就绪的选题计划可写稿');
    if (!aiModelId) throw new Error('请先选择「AI 模型」再写稿');
    let existing: Array<{ copyIndex: number; planId: string | null; title: string; buyerQuestion: string;
      audienceName: string; manualEdited: boolean; state: string }> = [];
    try {
      const query = new URLSearchParams({ projectId, batchId });
      const response = await fetch(`/api/live-mixcut/viral/topic-plan/write-runs?${query}`, { cache: 'no-store' });
      if (response.ok) {
        const overview = await response.json() as ViralTopicWriteOverview;
        existing = (overview.plans ?? [])
          .filter(plan => plan.state === 'ready' && plan.planId && request.planIds.includes(plan.planId))
          .map(plan => ({ copyIndex: plan.copyIndex, planId: plan.planId, title: plan.title,
            buyerQuestion: plan.buyerQuestion, audienceName: plan.audienceName,
            manualEdited: plan.manualEdited, state: plan.state }));
      }
    } catch { /* 读取已有稿失败按无已有稿处理；POST 后端仍会做覆盖保护 */ }
    if (!existing.length) return await runTopicWrite(request, { mode: 'append', confirmManual: false });
    const manualCount = existing.filter(item => item.manualEdited).length;
    setTopicConfirmMode('append'); setTopicConfirmManual(false);
    const choice = await new Promise<{ mode: 'append' | 'replace'; confirmManual: boolean } | null>(resolve => {
      setTopicConfirm({ request, existing, manualCount, resolve });
    });
    if (!choice) return '已取消本次写稿（保留全部已有稿与计划选择，未调用模型）。';
    return await runTopicWrite(request, choice);
  }, [projectId, batchId, aiModelId, runTopicWrite]);
  useEffect(() => {
    if (!topicConfirm) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      const current = topicConfirm;
      setTopicConfirm(null);
      current.resolve(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [topicConfirm]);
  /**
   * 从生成设置跳去处理素材时记住回来要读哪条稿。
   * 处理完返回仍打开生成设置，勾选和未保存设置都还在。
   */
  const [pendingReturn, setPendingReturn] = useState<{ assetId: string; code: string; scriptKey: string | null } | null>(null);
  /** 从生成设置跳去素材处理时，回来要落回生成设置页签。 */
  const [returnToSettings, setReturnToSettings] = useState(false);
  const aiController = useRef<AbortController | null>(null);
  useEffect(() => () => aiController.current?.abort(), []);
  const [editing, setEditing] = useState<{ session: FormulaImportSessionView; row: FormulaScriptInput } | null>(null);
  const openingInput = useRef(false);
  const readOnly = inputs ? !inputs.editing.editable : outerReadOnly;
  const controlsBusy = busy || stoppingAi || !!editing || readOnly;
  const kind = 'scripts';
  const label = '脚本表';
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/imports?projectId=${encodeURIComponent(projectId)}`;
  const load = useCallback(async (signal?: AbortSignal) => {
    const value = await read<FormulaInputsView>(await fetch(url, { cache: 'no-store', signal }));
    if (signal?.aborted) return;
    setInputs(value);
    setSession(value.drafts.find(item => item.kind === kind && item.baseRevision === value.revision) ?? null);
    onSummary({ batchId, videoSources: value.videoSourceCount, scripts: value.scripts?.rows.length ?? 0 });
  }, [url, kind, batchId, onSummary]);
  const refreshRevision = useCallback(async () => {
    const value = await read<FormulaInputsView>(await fetch(url, { cache: 'no-store' }));
    setInputs(value);
    setSession(value.drafts.find(item => item.kind === kind && item.baseRevision === value.revision) ?? null);
    onSummary({ batchId, videoSources: value.videoSourceCount, scripts: value.scripts?.rows.length ?? 0 });
    return value.revision;
  }, [url, kind, batchId, onSummary]);
  const handleAppendSuccess = useCallback(async (receipt: FormulaScriptAppendReceipt) => {
    setManualOpen(false);
    setScriptSource('import');
    setReplaceAcknowledged(false);
    setError('');
    setMessage(`已添加 ${receipt.appendedCount} 条到审脚本表，当前共 ${receipt.totalCount} 条。`);
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次统计刷新失败，请重新打开批次查看。');
    }
    openReview();
  }, [load, openReview]);
  const openPrepare = useCallback(() => {
    setPrepareNonce(value => value + 1);
    setScriptTab('prepare');
    // 审稿页保存的是服务端草稿修订；切到准备脚本时刷新，才能看到待确认整表。
    void load().catch(err => setError(err instanceof Error ? err.message : '读取资料失败'));
  }, [load]);
  const openSettings = useCallback(() => {
    setSettingsNonce(value => value + 1);
    setScriptTab('settings');
    // 素材用途等设置可能已更新资料版本，进入生成设置时同步当前版本。
    void load().catch(err => setError(err instanceof Error ? err.message : '读取资料失败'));
  }, [load]);
  // 从素材处理回来时落回生成设置。
  useEffect(() => {
    if (step !== 1 || !returnToSettings) return;
    const timer = window.setTimeout(() => { openSettings(); setReturnToSettings(false); }, 0);
    return () => window.clearTimeout(timer);
  }, [step, returnToSettings, openSettings]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(read<FormulaInputsView>).then(value => {
      if (controller.signal.aborted) return;
      setInputs(value);
      setSession(value.drafts.find(item => item.kind === kind && item.baseRevision === value.revision) ?? null);
      onSummary({ batchId, videoSources: value.videoSourceCount, scripts: value.scripts?.rows.length ?? 0 });
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取失败'); });
    return () => controller.abort();
  }, [url, kind, batchId, onSummary]);
  // 面板跨两步保持挂载：进入第二步时重新读取资料，刚导入或确认的脚本能立刻出现。
  const lastStep = useRef<0 | 1 | 2 | null>(null);
  useEffect(() => {
    const previous = lastStep.current;
    lastStep.current = step;
    if (previous === null || previous === step || step === 2 || (previous !== 2 && step !== 1)) return;
    const controller = new AbortController();
    void load(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [step, load]);
  const aiRunning = session?.extraction?.state === 'running';
  useEffect(() => {
    if (!aiRunning && !aiRequested) return;
    const controller = new AbortController();
    const timer = setInterval(() => { void load(controller.signal).catch(() => {}); }, 2000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [aiRunning, aiRequested, load]);

  async function beginInputRevision() {
    if (openingInput.current || busy || !inputs?.editing.canRevise || !inputs.editing.batchVersionId) return;
    openingInput.current = true; setBusy(true); setError(''); setMessage('');
    try {
      await read(await fetch(url.replace('/imports?', '/input-revisions?'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedBatchVersionId: inputs.editing.batchVersionId, expectedInputRevision: inputs.revision }) }));
      await load();
      await onInputRevised();
      setMessage('现在可以修改素材、脚本和制作设置。改好后在第二步点「生成」，才开始新一轮制作。');
    } catch (err) { setError(err instanceof Error ? err.message : '未能打开修改，请重试'); }
    finally { openingInput.current = false; setBusy(false); }
  }

  async function preview(file: File) {
    if (busy || !inputs) return;
    setBusy(true); setError(''); setMessage(''); setExcludeErrors(false); setShowAll(false); setReplaceAcknowledged(false);
    try {
      const next = await read<FormulaImportSessionView>(await fetch(`${url}&kind=${kind}&revision=${inputs.revision}&filename=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: file,
      }));
      setSession(next);
      setMessage(next.preview.mapping.length === next.preview.sheets.length
        ? `表头已对上，已直接读入 ${next.preview.rowCount} 行原表内容；核对后确认导入，不用识别。`
        : '表头对不上：可以选模型识别，也可以手动选择列。读取原表本身不会调用 AI。');
    } catch (err) { setError(err instanceof Error ? err.message : '读取失败'); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!session || busy) return;
    if ((inputs?.scripts?.rows.length ?? 0) > 0 && !replaceAcknowledged) return;
    setBusy(true); setError('');
    try {
      const receipt = await read<{ importedRows: number }>(await fetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, expectedRevision: session.baseRevision,
          expectedDraftRevision: session.draftRevision,
          excludedKeys: [...new Set([...(session.excludedKeys ?? []), ...(excludeErrors ? session.preview.issues.map(issue => issue.key) : [])])] }),
      }));
      await load();
      setReplaceAcknowledged(false);
      setMessage(`已保存 ${receipt.importedRows} 条${label}资料，刷新或重新打开批次后仍可查看。`);
    } catch (err) { setError(err instanceof Error ? err.message : '确认失败'); }
    finally { setBusy(false); }
  }

  async function modify(action: 'mapping' | 'ai', mapping?: FormulaSheetMapping[]) {
    if (!session || busy) return;
    setBusy(true); setError(''); setMessage(''); setExcludeErrors(false);
    try { await updatePreview(session, action, mapping); }
    finally { setBusy(false); }
  }

  async function updatePreview(current: FormulaImportSessionView, action: 'mapping' | 'ai', mapping?: FormulaSheetMapping[]) {
    const controller = action === 'ai' ? new AbortController() : null;
    if (controller) aiController.current = controller;
    setAiRequested(action === 'ai');
    try {
      const next = await read<FormulaImportSessionView>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        signal: controller?.signal,
        body: JSON.stringify({ action, sessionId: current.id, expectedRevision: current.baseRevision,
          expectedDraftRevision: current.draftRevision, mapping, providerId: aiModelId }) }));
      if (controller?.signal.aborted) return;
      setSession(next);
      setMessage(action === 'ai' ? `AI 已识别列对应，已逐行检查 ${next.preview.rowCount} 行原始资料。` : '已保存列对应，预览已更新。');
    } catch (err) {
      if (controller?.signal.aborted) return;
      setError(err instanceof Error ? err.message : '识别或修改失败');
      await load().catch(() => {});
    } finally {
      if (!controller || aiController.current === controller) {
        aiController.current = null;
        setAiRequested(false);
      }
    }
  }

  async function stopRecognition() {
    if (!session || stoppingAi) return;
    setStoppingAi(true); setError('');
    aiController.current?.abort();
    aiController.current = null; setAiRequested(false);
    try {
      // 识别开始时服务端会推进修订，先读取最新身份再取消，刷新页面后也能停止。
      const latest = await read<FormulaInputsView>(await fetch(url, { cache: 'no-store' }));
      const current = latest.drafts.find(item => item.id === session.id);
      if (current?.extraction?.state === 'running') {
        await read(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel_ai', sessionId: current.id, expectedRevision: current.baseRevision,
            expectedDraftRevision: current.draftRevision }) }));
      }
      await load();
      setMessage('已停止识别，预览保留。需要时再点「重新用 AI 识别」。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败，请重试');
      await load().catch(() => {});
    } finally { setStoppingAi(false); setBusy(false); }
  }

  async function openScript(key?: string) {
    if (!inputs || controlsBusy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      let current = session;
      if (key && !current) {
        const manuscript = inputs.scripts?.rows.find(row => 'scriptNumber' in row
          && (row.key === key || row.scriptId === key) && row.origin === 'manuscript');
        if (manuscript) {
          setReviewFocus({ key: manuscript.key, nonce: Date.now() });
          setScriptSource('import');
          openReview();
          setMessage('手写成稿请在「审脚本表」中直接修改独立标题和完整正文。');
          return;
        }
      }
      if (!current) {
        current = await read<FormulaImportSessionView>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'revise_scripts', sessionId: inputs.scripts?.sessionId, expectedRevision: inputs.revision }) }));
        setSession(current); setExcludeErrors(false);
      }
      if (key) {
        const row = current.preview.scriptInputs?.find(item => item.key === key);
        if (!row) {
          const manuscript = current.preview.manuscripts?.find(item => item.key === key || item.scriptId === key);
          if (manuscript) {
            setReviewFocus({ key: manuscript.key, nonce: Date.now() });
            setScriptSource('import');
            openReview();
            setMessage('手写成稿请在「审脚本表」中直接修改独立标题和完整正文。');
            return;
          }
          throw new Error('此旧预览缺少可编辑的原表字段，请重新选择工作簿。');
        }
        setEditing({ session: current, row });
      } else setMessage('已打开脚本修订，原来确认的资料会保留到此次整表确认。');
    } catch (err) { setError(err instanceof Error ? err.message : '无法打开脚本修改'); }
    finally { setBusy(false); }
  }

  async function saveScript(values: FormulaScriptFields) {
    if (!editing || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const current = editing.session;
      const next = await read<FormulaImportSessionView>(await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'edit_script', sessionId: current.id, key: editing.row.key, values,
          expectedRevision: current.baseRevision, expectedDraftRevision: current.draftRevision }) }));
      setSession(next); setEditing(null); setExcludeErrors(false);
      setMessage(next.preview.issues.length ? '修改已保存到预览，下方问题仍需处理后整表确认。' : '修改已保存到预览，请确认整表后使用。');
    } catch (err) { setError(err instanceof Error ? err.message : '修改未保存'); }
    finally { setBusy(false); }
  }

  const saved = inputs?.[kind];
  const rows = session ? session.preview.rows.filter(row => !session.excludedKeys?.includes(row.key)) : saved?.rows ?? [];
  const unresolvedIssues = session?.preview.issues.filter(issue => !session.excludedKeys?.includes(issue.key)) ?? [];
  const scriptInputs = new Map(session?.preview.scriptInputs?.map(row => [row.key, row]));
  // 表头全部对上时直接读入，不显示识别入口；只有对不上才让用户选模型。
  const headersRead = Boolean(session?.preview.sheets.length && session.preview.mapping.length === session.preview.sheets.length);
  const needsMapping = Boolean(session && !headersRead);
  const aiLocked = modelLocks.size > 0 || aiRunning || aiRequested || stoppingAi;
  const confirmedReview = <FormulaScriptReviewPanel settingsFormId={draftFormId} projectId={projectId} batchId={batchId}
        revisionKey={`${inputs?.revision ?? 0}:${inputs?.scripts?.sessionId ?? ''}:${reviewNonce}`} readOnly={readOnly}
        aiModelId={aiModelId}
        onSelectionDirtyChange={setReviewSelectionDirty} focusScriptKey={reviewFocus}
        onOpenSettings={openSettings} onPrepareScripts={() => setScriptTab('prepare')}
        onEditFullText={script => {
          const key = inputs?.scripts?.rows.find(row => 'scriptNumber' in row && row.scriptNumber === script.scriptNumber)?.key;
          if (key) { setScriptSource('import'); setScriptTab('prepare'); void openScript(key); }
        }} />;
  const workspaceNotice = <>
    {readOnly && <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-subtle p-2">
      <p className="text-xs text-ink-secondary">这次制作的输入已锁定。点「修改输入」可调整素材、脚本、音色和包装；旧成片与导出包会保留。</p>
      {inputs?.editing.canRevise && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void beginInputRevision()}>
        {busy ? '正在打开…' : '修改输入'}
      </button>}
    </div>}
    {inputs?.editing.revisionId && <p role="status" className="mb-2 rounded-lg border border-hairline bg-surface-subtle p-2 text-xs text-ink">
      正在修改下一轮制作的输入。第二步点「生成」后才用新输入重新制作。
    </p>}
    {error && <p role="alert" className="mb-2 text-xs text-fail">{error}</p>}
    {message && <p role="status" className="mb-2 text-xs text-ok">{message}</p>}
  </>;
  return (
    <section hidden={step === 2} className={step === 2 ? 'hidden' : step === 0 ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
      : 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4'} aria-label="实拍公式混剪输入">
      {step === 1 && readOnly && <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-1">
        <p className="text-xs text-ink-secondary">本轮输入已锁定。修改输入会保留已有成片和导出包。</p>
        {inputs?.editing.canRevise && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void beginInputRevision()}>
          {busy ? '正在打开…' : '修改输入'}
        </button>}
      </div>}
      {step === 1 && inputs?.editing.revisionId && <p role="status" className="rounded-xl border border-hairline bg-surface-subtle p-3 text-sm text-ink">
        正在修改下一轮制作的输入。上一次成片仍可查看；第二步点「生成」后，使用新输入重新制作。
      </p>}
      {step === 1 && busy && <p role="status" className="text-sm text-ink-secondary">正在处理…</p>}
      {step === 1 && error && <p role="alert" className="text-sm text-fail">{error}</p>}
      {step === 1 && message && <p role="status" className="text-sm text-ok">{message}</p>}
      {step === 1 && topicWriteBanner && <div role="status" data-testid="topic-write-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/5 p-2 text-xs text-ink">
        <span className="break-words">{topicWriteBanner}</span>
        <button type="button" className="btn-secondary text-xs" data-testid="topic-write-banner-open"
          onClick={() => { setScriptSource('viral'); openReview(); }}>查看审脚本表</button>
      </div>}
      {topicWritePending && <p role="status" data-testid="topic-write-submitting"
        className="shrink-0 rounded-lg border border-accent/30 bg-accent/5 p-2 text-xs text-ink">
        正在按选题写稿：进度与逐计划状态来自服务端（切页或刷新不会重发请求，也不会重复计费）。
      </p>}

      {step === 1 && scriptTab !== 'settings' && <AiModelBar choice={aiModel} locked={aiLocked} compact />}
      {/* 两步都保持挂载：从生成设置跳到素材处理再回来，未保存的勾选和设置仍在。 */}
      <div hidden={step !== 0}
        className={step === 0 ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        {inputs ? (
        <FormulaVideoImportPanel stepActive={step === 0} projectId={projectId} batchId={batchId} inputRevision={inputs.revision} readOnly={readOnly} onChanged={load}
          onEnterScripts={onEnterScripts}
          aiModelId={aiModelId} onModelLock={setModelLock} notice={workspaceNotice}
          inputEditing={inputs.editing} onReviseInput={beginInputRevision} revising={busy}
          openAssetRequest={pendingReturn ? { assetId: pendingReturn.assetId, nonce: 1 } : null}
          locateRequest={libraryLocate}
          returnNonce={libraryReturnNonce}
          onReturnToLibrary={handleReturnToLibrary}
          onLocateMaterial={handleLibraryLocate}
          aiControls={<AiModelBar choice={aiModel} locked={aiLocked} />} />
        ) : <div className="m-4 text-sm text-ink-secondary">正在读取素材资料…</div>}
      </div>
      <nav hidden={step !== 1} aria-label="脚本与口播页签" className={step === 1
        ? 'grid shrink-0 grid-cols-3 gap-1 rounded-xl border border-hairline bg-surface p-1' : 'hidden'}
        data-testid="script-tabs">
        {([
          ['prepare', '准备脚本', '卖点、平台与条数'],
          ['review', '审脚本表', '通读、改稿、勾选'],
          ['settings', '生成设置', '声音、包装、生成'],
        ] as const).map(([value, label, hint]) => <button key={value} type="button"
          data-testid={`script-tab-${value}`} aria-pressed={scriptTab === value}
          onClick={() => {
            if (value === 'settings') {
              const form = document.getElementById(draftFormId);
              if (scriptTab === 'review' && form instanceof HTMLFormElement) form.requestSubmit();
              else if (scriptSource === 'viral' && (viralDraft || writing?.pending)) openReview();
              else openSettings();
            }
            else if (value === 'review') openReview();
            else openPrepare();
          }}
          className={`flex min-w-0 flex-col items-start rounded-lg px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${scriptTab === value
            ? 'bg-accent/10 text-accent ring-1 ring-inset ring-accent/30' : 'text-ink-secondary hover:bg-surface-subtle'}`}>
          <span className="text-sm font-medium">{label}</span>
          <span className="hidden text-xs text-ink-secondary sm:block">{hint}</span>
        </button>)}
      </nav>
      {step === 1 && scriptTab !== 'review' && reviewSelectionDirty && <p role="status"
        data-testid="review-unsaved-selection-hint"
        className="rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-warn">
        审脚本表还有尚未保存的勾选或份数；切换页签不会清空它们，返回「审脚本表」后可继续保存。
      </p>}
      <div hidden={step !== 1 || scriptTab !== 'prepare'} data-formula-step-scroll="1" className={step === 1 && scriptTab === 'prepare' ? 'min-h-0 flex-1 overflow-y-auto px-1 pb-4' : 'hidden'}>
      <div className="mx-auto w-full max-w-[90rem]">
      {scriptsVisited && <ViralScriptPanel active={step === 1 && scriptTab === 'prepare'} navigation={{
        onOpenReview: openReview, reviewRevision: scriptTab === 'prepare' ? prepareNonce : 0,
        onWriteStart: previousId => { setWriting({ previousId, pending: true }); setScriptSource('viral'); openReview(); },
        onWriteEnd: error => setWriting(current => current && { ...current, pending: false, error }),
      }} projectId={projectId} batchId={batchId} source={scriptSource} onSourceChange={setScriptSource} readOnly={readOnly}
        materialRevision={inputs?.revision ?? 0} onInputChanged={load} aiModelId={aiModelId} onModelLock={setModelLock} onOpenMaterials={onOpenMaterials}
        onLocateMaterial={handleLibraryLocate} returnNonce={libraryReturnNonce}
        onWriteScripts={handleTopicWriteScripts}
        manualAddBusy={!inputs || busy}
        onManualAdd={() => {
          if (readOnly || !inputs || busy) return;
          setError('');
          setMessage('');
          setManualOpen(true);
        }}
        importView={<>
        <FormulaScriptIntakePanel projectId={projectId} batchId={batchId} expectedRevision={inputs?.revision ?? 0}
          readOnly={readOnly} disabled={!inputs || busy} onRefreshRevision={refreshRevision} onAppended={handleAppendSuccess} />
        <div className="card space-y-3 p-4">
        <h2 className="text-base font-semibold text-ink">按原编号公式导入（旧六列表）</h2>
        <p className="text-sm text-ink-secondary">保留原表序号、平台、镜头数、预估时长和编号公式。此入口与上方两列追加分开；确认旧表后会替换当前批次已有脚本表及已保存的勾选和份数。</p>
        <div className="rounded-lg border border-warn/30 bg-warn/5 p-3 text-xs leading-5 text-warn">
          <p className="font-medium">旧六列表用于保留原编号公式；确认后会替换当前批次已有脚本表、勾选和份数，不会与旧稿合并。</p>
          <p className="mt-1">只追加标题和文案两列成稿时，请使用上方「导入脚本表」或「＋ 手动添加脚本」。</p>
        </div>
        {needsMapping && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary" disabled={controlsBusy || aiRunning || aiRequested || !aiModelId} onClick={() => void modify('ai')}>
            {aiRunning || aiRequested ? 'AI 正在识别…' : session?.extraction ? '重新用 AI 识别' : '用 AI 识别表头'}
          </button>
          {(aiRunning || aiRequested || stoppingAi) && <button type="button" className="btn-secondary" disabled={stoppingAi} onClick={() => void stopRecognition()}>
            {stoppingAi ? '正在停止…' : '停止识别'}
          </button>}
          {!aiModelId && <span className="text-xs text-warn">先在页面最上面选「AI 模型」。</span>}
        </div>}
        <p className="text-xs text-ink-secondary">{headersRead
          ? '表头已对上，原表已按列名直接读入，不用识别。'
          : needsMapping ? '表头对不上：用 AI 识别（用页面最上面的「AI 模型」），或手动选择列。读取原表本身不会调用 AI。' : '先导入脚本表；表头对得上就直接读入，不用识别。'}</p>
        <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink focus-within:ring-2 focus-within:ring-accent ${controlsBusy || !inputs ? 'opacity-50' : 'hover:bg-surface-subtle'}`}>
          <span>选择{label}（XLSX）</span>
          <input type="file" accept=".xlsx" aria-label={`选择${label}`} disabled={controlsBusy || !inputs}
            onChange={event => { const file = event.target.files?.[0]; if (file) void preview(file); event.target.value = ''; }}
            className="sr-only" />
        </label>
        <p className="text-xs text-ink-tertiary">每个工作簿不超过 10 MiB、10,000 行、50 列。表头对得上就直接读入；对不上才需要识别或手动选择列。</p>
        {saved && <p className="text-sm text-ink-secondary">已保存：{saved.filename} · {saved.rows.length} 条{saved.excludedKeys.length ? ` · 已排除 ${saved.excludedKeys.length} 行` : ''}</p>}
        {saved && !session && <button type="button" className="btn-secondary" disabled={controlsBusy} onClick={() => void openScript()}>修改已保存脚本</button>}
      </div>
      {session && <div className="card space-y-3 p-4">
        <p className="text-sm font-medium text-ink">待确认：{session.filename} · 共 {session.preview.rowCount} 行，可导入 {rows.length} 行</p>
        <p className="text-xs text-ink-secondary">{headersRead
          ? '表头对得上，已直接按列名读入；AI 没有参与，也不会收到表格内容。'
          : 'AI 仅接收表头和前 20 行文字样本，用于判断列对应；全部资料由程序读取原表。没有模型时可直接手动选择列。'}</p>
        {session.extraction && <p role="status" className={`text-sm ${session.extraction.state === 'failed' ? 'text-fail' : 'text-ink-secondary'}`}>
          {session.extraction.manualOverride ? session.extraction.message : session.extraction.state === 'running' ? `正在识别表头：${session.extraction.completedSheets} / ${session.extraction.totalSheets} 个工作表`
            : session.extraction.state === 'completed' ? `已由 ${session.extraction.providerName} 识别列对应；${session.preview.issues.length ? '下方错误行仍需处理。' : '原表内容及后续手工修改均已保留。'}`
              : session.extraction.message}
        </p>}
        <FormulaColumnMapping key={`${session.id}:${session.draftRevision}`} session={session} busy={controlsBusy} onApply={mapping => void modify('mapping', mapping)} />
        {session.excludedKeys?.length > 0 && <p className="text-sm text-ink-secondary">保留此前排除的 {session.excludedKeys.length} 行；修正其中一行并保存后，该行会重新参加整表检查。</p>}
        {session.preview.issues.length > 0 && <>
          <ul className="max-h-48 space-y-1 overflow-auto text-sm text-fail">
            {session.preview.issues.map(issue => <li key={issue.key}>{issue.sheet} 第 {issue.row} 行：{issue.message}
              {session.excludedKeys?.includes(issue.key) && <span>（此前已排除）</span>}
              {step === 1 && scriptInputs.has(issue.key) && !scriptInputs.get(issue.key)!.blocked.length && <button type="button" className="btn-secondary ml-2" disabled={controlsBusy} onClick={() => void openScript(issue.key)}>修正第 {issue.row} 行</button>}
            </li>)}
          </ul>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={excludeErrors} disabled={controlsBusy} onChange={event => setExcludeErrors(event.target.checked)} />
            明确排除以上错误行，只导入其余资料
          </label>
        </>}
        {saved && saved.rows.length > 0 && <div className="space-y-2 rounded-lg border border-warn/30 bg-warn/5 p-3 text-sm text-warn">
          <p>确认后将替换当前批次已有 {saved.rows.length} 条脚本，并重置已保存的勾选和份数；旧稿不会合并保留。</p>
          <label className="flex items-start gap-2 text-ink">
            <input type="checkbox" className="mt-1" checked={replaceAcknowledged} disabled={controlsBusy}
              onChange={event => setReplaceAcknowledged(event.target.checked)} />
            <span>我已知晓：确认后替换当前批次已有脚本、勾选和份数</span>
          </label>
        </div>}
        <button type="button" className="btn-primary" disabled={controlsBusy || aiRunning || !rows.length || (unresolvedIssues.length > 0 && !excludeErrors) || (Boolean(saved?.rows.length) && !replaceAcknowledged)} onClick={() => void confirm()}>
          确认导入 {rows.length} 条
        </button>
      </div>}
      {editing && <FormulaScriptRowEditor key={`${editing.session.id}:${editing.session.draftRevision}:${editing.row.key}`} input={editing.row} busy={busy} onSave={values => void saveScript(values)} onClose={() => setEditing(null)} />}
      {session && rows.length > 0 && <div className="card overflow-x-auto p-4">
        <p className="mb-3 text-sm text-ink-secondary">导入预览 · {showAll ? rows.length : Math.min(rows.length, 20)} / {rows.length} 条</p>
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b border-hairline text-ink-secondary"><th className="p-2">编号</th><th className="p-2">内容</th><th className="p-2">来源</th></tr></thead>
          <tbody>{(showAll ? rows : rows.slice(0, 20)).map(row => <tr key={row.key} className="border-b border-hairline align-top text-ink">
            <td className="p-2">{'logicalCode' in row ? row.logicalCode : row.scriptNumber}</td>
            <td className="p-2">{'logicalCode' in row ? row.fields['画面描述'] : <><p>{row.codes.join(' → ')}</p><p className="mt-1 whitespace-pre-wrap text-ink-secondary">{row.bodyText}</p><p className="mt-1 text-xs text-ink-tertiary">{row.platform} · 目标 {row.targetDurationSec} 秒</p></>}</td>
            <td className="p-2 text-xs text-ink-tertiary">{row.source.sheet} 第 {row.source.row} 行
              {'scriptNumber' in row && <button type="button" className="btn-secondary mt-2" disabled={controlsBusy} onClick={() => void openScript(row.key)}>修改脚本 {row.scriptNumber}</button>}
              {!!scriptInputs.get(row.key)?.edits.length && <p className="mt-1">已手工修改</p>}
            </td>
          </tr>)}</tbody>
        </table>
        {rows.length > 20 && <button type="button" className="btn-secondary mt-3" onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : `查看全部 ${rows.length} 条`}</button>}
      </div>}
        </>} />}
        {scriptSource === 'viral' && <TopicWriteProgressPanel projectId={projectId} batchId={batchId}
          aiModelId={aiModelId} active={step === 1 && scriptTab === 'prepare'}
          refreshNonce={topicWriteRefresh} onOpenReview={openReview} />}
      </div></div>
      <div hidden={step !== 1 || scriptTab !== 'review'} className={step === 1 && scriptTab === 'review' ? 'flex flex-col md:min-h-0 md:flex-1 md:overflow-hidden' : 'hidden'}>
      {scriptsVisited && (scriptSource === 'viral' ? <ViralDraftReview projectId={projectId} batchId={batchId}
        readOnly={readOnly} aiModelId={aiModelId} writing={writing} active={step === 1 && scriptTab === 'review'}
        formId={draftFormId} onDraftState={setViralDraft} onOpenSettings={openSettings} onModelLock={setModelLock}
        onPrepare={openPrepare} confirmedReview={confirmedReview} /> : confirmedReview)}
      </div>
      {step === 1 && pendingReturn && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/5 p-3"
        data-testid="pending-material-return">
        <p className="text-sm text-ink">
          正在处理缺口素材 {pendingReturn.code}；保存或确认后回到生成设置，当前勾选和未保存的设置都还在。
        </p>
        <button type="button" className="btn-secondary" data-testid="return-to-settings"
          onClick={() => { setPendingReturn(null); setReturnToSettings(false); openSettings(); }}>返回生成设置</button>
      </div>}
      {step === 0 && pendingReturn && <div className="shrink-0 px-3 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/5 p-3"
          data-testid="pending-material-return">
          <p className="text-sm text-ink">
            正在处理缺口素材 {pendingReturn.code}；保存或确认后点这里回生成设置，当前勾选和未保存的设置都还在。
          </p>
          <button type="button" className="btn-secondary" data-testid="return-to-settings"
            onClick={() => { setPendingReturn(null); setReturnToSettings(false); onEnterScripts(); openSettings(); }}>
            处理完，返回生成设置
          </button>
        </div>
      </div>}
      {/* 设置独立滚动，制作进度留在下方，轮询不改变用户的阅读位置。 */}
      <div ref={settingsPane} hidden={step !== 1 || scriptTab !== 'settings'} className={step === 1 && scriptTab === 'settings' ? 'min-h-32 flex-1 space-y-4 overflow-y-auto pb-2' : 'hidden'}>
      {settingsNonce > 0 && inputs && <FormulaGenerationSettings aiModelId={aiModelId} projectId={projectId} batchId={batchId} inputRevision={inputs.revision}
        selectionRevision={settingsNonce}
        viralDraft={scriptSource === 'viral' ? viralDraft : null}
        onViralDraftSaved={() => setViralDraft(null)}
        onAdjustSelection={openReview}
        onOpenMaterial={(assetId, code) => {
          setPendingReturn({ assetId, code, scriptKey: null });
          setReturnToSettings(true);
          onOpenMaterials();
        }}
        pendingImport={scriptSource === 'import' && !!session} disabled={controlsBusy} onEdit={key => { setScriptSource('import'); setScriptTab('prepare'); void openScript(key); }} onInputChanged={load} onGenerated={async () => {
          await onGenerated();
          // 进度出现后设置区变矮，只在首次提交时把底部按钮留在进度上方。
          requestAnimationFrame(() => {
            const pane = settingsPane.current;
            if (pane && !pane.hidden) pane.scrollTop = pane.scrollHeight;
          });
        }} />}
      </div>
      {manualOpen && inputs && !readOnly && <ManualScriptDialog projectId={projectId} batchId={batchId}
        expectedRevision={inputs.revision} readOnly={readOnly}
        onRefreshRevision={refreshRevision} onCancel={() => setManualOpen(false)} onAppended={handleAppendSuccess} />}
      {topicConfirm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
        <div role="dialog" aria-modal="true" aria-labelledby="topic-write-confirm-title" data-testid="topic-write-confirm"
          className="w-full max-w-xl space-y-2 rounded-xl border border-hairline bg-surface p-4 shadow-xl">
          <h2 id="topic-write-confirm-title" className="text-base font-semibold text-ink">确认本次写稿范围</h2>
          <p className="text-xs text-ink-secondary">
            所选 {topicConfirm.request.planIds.length} 条选题中已有以下稿件。请明确保留旧稿还是覆盖所选计划的已有稿；
            取消不删稿、不改勾选、不调用模型。
          </p>
          <ul className="max-h-44 space-y-1 overflow-y-auto text-xs" data-testid="topic-write-confirm-existing">
            {topicConfirm.existing.map(item => <li key={`${item.copyIndex}-${item.planId}`} data-testid={`topic-write-confirm-item-${item.copyIndex}`}>
              第 {item.copyIndex} 条 · {item.audienceName || '未绑定人群'} · {item.buyerQuestion || '（无问题）'}
              · 标题「{item.title || '（空）'}」{item.manualEdited ? ' · 已人工修改' : ''}
            </li>)}
          </ul>
          <fieldset className="space-y-1 text-xs">
            <legend className="text-sm font-medium text-ink">覆盖范围</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="topic-write-overwrite-mode" value="append" autoFocus
                data-testid="topic-write-mode-append" checked={topicConfirmMode === 'append'}
                onChange={() => setTopicConfirmMode('append')} />
              <span><b>保留全部已有稿，只补缺失/失败/已改的计划</b><br />
                相同输入已完成的稿不重复请求模型、不计费；计划快照改过的追加新稿，不覆盖人工修改。</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="topic-write-overwrite-mode" value="replace"
                data-testid="topic-write-mode-replace" checked={topicConfirmMode === 'replace'}
                onChange={() => setTopicConfirmMode('replace')} />
              <span><b>覆盖所选计划的已有稿（新稿成功后替换旧稿）</b><br />
                失败或取消时旧稿保留；只影响所选计划，不重置其他计划/稿件。</span>
            </label>
          </fieldset>
          {topicConfirmMode === 'replace' && topicConfirm.manualCount > 0 && <label
            className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
            <input type="checkbox" data-testid="topic-write-confirm-manual" checked={topicConfirmManual}
              onChange={event => setTopicConfirmManual(event.target.checked)} />
            <span>我已知晓：所选计划中有 {topicConfirm.manualCount} 条稿件被人工修改过，覆盖会替换这些人工修改。</span>
          </label>}
          {topicConfirmMode === 'replace' && topicConfirm.manualCount > 0 && !topicConfirmManual && <p
            className="text-xs text-warn" data-testid="topic-write-manual-hint">覆盖人工修改的稿件前需要勾选确认。</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" className="btn-secondary" data-testid="topic-write-confirm-cancel"
              onClick={() => { const current = topicConfirm; setTopicConfirm(null); current.resolve(null); }}>取消</button>
            <button type="button" className="btn-primary" data-testid="topic-write-confirm-ok"
              disabled={topicConfirmMode === 'replace' && topicConfirm.manualCount > 0 && !topicConfirmManual}
              onClick={() => {
                const current = topicConfirm;
                const choice = { mode: topicConfirmMode, confirmManual: topicConfirmMode === 'replace' && topicConfirmManual };
                setTopicConfirm(null);
                current.resolve(choice);
              }}>确认并开始写稿</button>
          </div>
        </div>
      </div>}
      {step === 1 && progress}
    </section>
  );
}
