'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ViralExtractRunView } from '@/lib/live-mixcut/viral/selling-points';
import { estimateViralSellingPointExtraction } from '@/lib/live-mixcut/viral/extract-estimate';
import ViralVoiceLinesPanel from './ViralVoiceLinesPanel';
import DetailPageSection from './DetailPageSection';
import WriteScriptPanel, { type ScriptWriteNavigation } from './WriteScriptPanel';
import SellingPointLibrary, { SellingPointLibraryView } from './SellingPointLibrary';
import TopicPlanningPanel from './TopicPlanningPanel';
import type { TopicWriteHandler } from './topic-write-bridge';
import {
  useSellingPointLibrary, type SellingPointLibraryLocateTarget,
} from './use-selling-point-library';

const PHASE_LABELS: Record<ViralExtractRunView['phase'], string> = {
  '': '正在准备提取', tiling: '正在切分详情页', extract: '正在读取详情页', dedupe: '正在合并重复卖点',
  verify: '正在核验证据', organize: '正在整理卖点', save: '正在保存卖点库', done: '卖点已保存',
};

function ExtractionProgress({ run }: { run: ViralExtractRunView }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(run.startedAt)) / 1000));
  const { pages, tiles, verification, organization, reusedPages, reusedBatches } = run.progress;
  const stages = [
    { name: '读取详情页', count: tiles, unit: '片', active: ['tiling', 'extract', 'dedupe'].includes(run.phase) },
    { name: '证据核验', count: verification, unit: '条', active: run.phase === 'verify' },
    { name: '整理卖点', count: organization, unit: '组', active: run.phase === 'organize' },
  ];
  return <div role="group" aria-label="卖点提取进度" className="space-y-3">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-secondary tabular-nums">
      <span className="text-sm font-medium text-ink">{PHASE_LABELS[run.phase]}</span>
      <span>已用 {Math.floor(seconds / 60)} 分 {seconds % 60} 秒</span>
      <span>模型调用 {run.callCount} 次</span>
      {Boolean(organization?.retries) && <span>整理重试 {organization?.retries} 次</span>}
    </div>
    <div className="grid grid-cols-3 gap-3">
      {stages.map(({ name, count, unit, active }) => {
        const label = count?.total ? `${count.completed}/${count.total} ${unit}`
          : count && unit === '条' ? '无需核验' : active ? '处理中' : '待处理';
        const fraction = count?.total ? Math.min(1, count.completed / count.total) : count ? 1 : 0;
        return <div key={name} className="min-w-0">
          <div className="mb-1.5 flex flex-wrap justify-between gap-x-1 text-xs tabular-nums">
            <span className={active ? 'font-medium text-accent' : 'text-ink-secondary'}>{name}</span>
            <span className="text-ink-secondary">{label}</span>
          </div>
          <div role="progressbar" aria-label={name} aria-valuetext={label} aria-valuemin={0}
            aria-valuemax={count?.total || 1} aria-valuenow={count?.total ? count.completed : fraction}
            className="h-1.5 overflow-hidden rounded bg-surface-subtle">
            <span className="block h-full rounded bg-accent transition-[width]" style={{ width: `${fraction * 100}%` }} />
          </div>
        </div>;
      })}
    </div>
    <p className="text-xs text-ink-secondary">
      已读取 {pages.completed}/{pages.total} 页
      {reusedPages ? ` · 复用已完成的 ${reusedPages} 页` : ''}
      {reusedBatches ? ` · 复用已完成 ${reusedBatches} 个切片批次` : ''}
      {run.counts.usablePoints ? ` · 共 ${run.counts.usablePoints} 条候选事实` : ''}
      {run.phase === 'organize' && ' · 全部组通过校验后保存卖点'}
    </p>
  </div>;
}

/**
 * 卖点清单与口播台词（工单 05、06、07、13）。
 *
 * 视图与勾选来自共享 `SellingPointLibraryView` / `useSellingPointLibrary`；第一步「准备素材」与
 * 第二步「准备脚本」读同一份版本化卖点库与勾选。第一步保留详情页单独提取控制；第二步保留
 * 「准备脚本」旧布局与「调整卖点」受控入口；09 三栏策划可直接复用 `SellingPointLibrary`。
 */
export default function SellingPointPanel({
  projectId, batchId, materialRevision, readOnly, aiModelId, onModelLock, onMaterialChanged,
  onOpenMaterials, onLocateMaterial, returnNonce, navigation, variant = 'scripts', preparationTop, active = true,
  onWriteScripts,
}: {
  /** scripts：第二步写稿（不含详情页管理/提取控制）；preparation：第一步准备素材里的卖点库与详情页单独提取。 */
  variant?: 'scripts' | 'preparation';
  /** 当前页签是否处于激活状态；停用时保留 controller 状态（模块 store）但不输出 DOM，避免隐藏页重复可访问内容。 */
  active?: boolean;
  /** 第一步：由「准备素材」传入的统一开始/进度区，渲染在详情页卡片之前。 */
  preparationTop?: ReactNode;
  navigation?: ScriptWriteNavigation;
  projectId: string; batchId: string; materialRevision: number; readOnly: boolean;
  /** 页面最上面选的「AI 模型」；空字符串表示还没选。 */
  aiModelId: string;
  onModelLock?: (source: string, locked: boolean) => void;
  onMaterialChanged?: () => void | Promise<void>;
  onOpenMaterials: () => void;
  onLocateMaterial?: (target: SellingPointLibraryLocateTarget, source: 'preparation' | 'scripts' | 'control') => void;
  /** 从素材库返回后递增：若此前在受控「调整卖点」面板里，则重新打开并恢复原状态/焦点。 */
  returnNonce?: number;
  /** 工单 10 的真实写稿交接；未提供且无注册桥时，策划底部「AI 写脚本」明确禁用并显示原因。 */
  onWriteScripts?: TopicWriteHandler;
}) {
  const preparationMode = variant === 'preparation';
  const scopeKey = `${projectId}:${batchId}:${variant}`;
  const controller = useSellingPointLibrary({
    projectId, batchId, aiModelId, materialRevision, readOnly, active,
    scopeKey, onModelLock, onMaterialChanged,
  });
  const resultSection = useRef<HTMLDivElement>(null);
  const revealResult = useRef(false);
  const [controlledOpen, setControlledOpen] = useState(false);
  const reopenControlledRef = useRef(false);
  const lastReturnNonce = useRef(returnNonce ?? 0);

  // 离开本页签时收起受控面板（状态保留，返回可由 returnNonce 重新打开）。
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 页签停用时收起受控面板，保留返回重开标记
    if (!active) setControlledOpen(false);
  }, [active]);

  useEffect(() => {
    const next = returnNonce ?? 0;
    if (next === lastReturnNonce.current) return;
    lastReturnNonce.current = next;
    if (reopenControlledRef.current) {
      reopenControlledRef.current = false;
      window.setTimeout(() => setControlledOpen(true), 0);
    }
  }, [returnNonce]);

  useEffect(() => {
    if (controller.running || controller.extracting) revealResult.current = true;
    else if (revealResult.current) {
      revealResult.current = false;
      const section = resultSection.current;
      if (section?.getClientRects().length) {
        section.focus({ preventScroll: true });
        const scrollOptions = { block: 'start', container: 'nearest' } as const;
        section.scrollIntoView(scrollOptions);
      }
    }
  }, [controller.running, controller.extracting]);

  if (!active) return null;

  const comparingAfterExtraction = controller.extracting && controller.run?.state === 'completed'
    && controller.run.libraryId !== controller.library?.id;
  const extractionStatus = comparingAfterExtraction ? '卖点已保存，正在对照素材和口播…'
    : controller.running && controller.run ? PHASE_LABELS[controller.run.phase] : '正在准备提取…';

  const topNotice = <>
    {controller.error && <p role="alert" className="text-sm text-fail">{controller.error}</p>}
    {controller.failure && !controller.extracting && !controller.running && <div role="alert" className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm text-ink">
      <p className="font-semibold">卖点提取未完成{controller.library && controller.viewingLatest ? `，仍可使用第 ${controller.library.revision} 版的 ${controller.points.length} 条卖点` : ''}</p>
      <p className="mt-1 break-words">{controller.failure}</p>
    </div>}
    {controller.run?.state === 'cancelled' && !controller.extracting && <p role="status" className="text-sm text-warn">已停止提取，已完成的切片批次保留。</p>}
    {controller.run && controller.running && <ExtractionProgress key={controller.run.id} run={controller.run} />}
    {controller.extracting && !controller.running && <p className="text-sm text-ink-secondary">{extractionStatus}</p>}
  </>;

  const extractionAction = controller.running
    ? <button type="button" className="btn-secondary" disabled={controller.stopping} onClick={() => void controller.stopExtraction()}>
      {controller.stopping ? '正在停止…' : '停止提取'}
    </button>
    : <>
      {controller.resumeAvailable && <button type="button" className="btn-primary" disabled={controller.extractionDisabled}
        onClick={() => void controller.startExtraction('resume')}>{controller.extracting ? '提取中…' : '继续提取'}</button>}
      <button type="button" className={controller.resumeAvailable || controller.library ? 'btn-secondary' : 'btn-primary'}
        disabled={controller.extractionDisabled}
        onClick={() => void controller.startExtraction('fresh')}>
        {controller.extracting ? '提取中…' : controller.library || controller.resumeAvailable ? '重新提取卖点' : '提取卖点'}
      </button>
    </>;

  const detailController = preparationMode ? <DetailPageSection projectId={projectId}
    readOnly={readOnly || controller.extracting || controller.running}
    onChanged={controller.setSourceFingerprint} resultVersion={controller.revision}
    action={extractionAction}>
    {controller.view?.images.length ? <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
      <span>{controller.view.images.length} 张详情页</span>
      {controller.running || controller.extracting
        ? <span role="status">{extractionStatus}</span>
        : <span data-testid="viral-extract-estimate">{estimateViralSellingPointExtraction(controller.view.images).text}</span>}
      {!aiModelId && <span className="text-warn">先在页面最上面选「AI 模型」。</span>}
      {!controller.viewingLatest && <span>请先在卖点清单切回当前版本，再重新提取。</span>}
      {controller.viewingLatest && controller.pagesChanged && !controller.extracting && !controller.running && <span className="text-warn">详情页已更新，点「重新提取卖点」可用当前图片生成新版卖点。</span>}
      {controller.view?.run?.state === 'failed' || controller.view?.run?.state === 'cancelled' ? <>
        {controller.view.resume.reason && !controller.running && !controller.extracting && !controller.resumeAvailable && <span>{controller.view.resume.reason}</span>}
      </> : null}
    </div> : null}
  </DetailPageSection> : null;

  const checkedIds = controller.points.filter(point => point.checked).map(point => point.id);
  const writeSelection = controller.library && controller.viewingLatest ? [controller.library.id, ...checkedIds].join('|') : '';
  const selectionReady = Boolean(controller.library && controller.viewingLatest && checkedIds.length
    && !controller.busy && !controller.running && !controller.extracting);
  const writingPanel = !preparationMode && navigation ? <WriteScriptPanel {...navigation} projectId={projectId} batchId={batchId}
    readOnly={readOnly} sellingPointSelection={writeSelection} selectionReady={selectionReady}
    materialRevision={materialRevision} aiModelId={aiModelId} onModelLock={onModelLock}
    onOpenMaterials={onOpenMaterials} onMaterialUsageChanged={onMaterialChanged} /> : null;

  return <>
    {preparationMode && preparationTop}
    {detailController}
    {!preparationMode && <TopicPlanningPanel
      projectId={projectId} batchId={batchId} readOnly={readOnly} aiModelId={aiModelId}
      materialRevision={materialRevision} returnNonce={returnNonce}
      points={controller.points.map(({ id, title, checked }) => ({ id, title, checked }))}
      onLocateMaterial={(target, source) => onLocateMaterial?.(target, source)}
      onOpenMaterials={onOpenMaterials}
      onWriteScripts={onWriteScripts} />}
    <div ref={resultSection} tabIndex={-1} role="region" aria-label="卖点与脚本" className="scroll-mt-3 space-y-2 focus:outline-none">
      {preparationMode
        ? <SellingPointLibraryView controller={controller} variant="preparation" active={active} readOnly={readOnly}
          aiModelId={aiModelId} topNotice={topNotice} returnSignal={returnNonce}
          onLocateMaterial={target => onLocateMaterial?.(target, 'preparation')} />
        : <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)]">
          <SellingPointLibraryView controller={controller} variant="scripts" active={active} readOnly={readOnly}
            aiModelId={aiModelId} topNotice={topNotice} returnSignal={returnNonce}
            headerAction={<button type="button" className="btn-secondary" data-testid="selling-point-adjust-open"
              onClick={() => setControlledOpen(true)}>调整卖点</button>}
            onLocateMaterial={target => onLocateMaterial?.(target, 'scripts')} />
          {writingPanel}
        </div>}
    </div>

    {!preparationMode && <>
      <ViralVoiceLinesPanel projectId={projectId} groups={controller.voiceGroups} readOnly={readOnly}
        loadError={controller.comparisonLoadError} onCorrect={controller.correctVoiceTake} />
      <SellingPointLibrary mode="dialog" open={controlledOpen} variant="controlled"
        projectId={projectId} batchId={batchId} aiModelId={aiModelId} materialRevision={materialRevision}
        readOnly={readOnly} scopeKey={`${projectId}:${batchId}:controlled`}
        returnFocusSelector='[data-testid="selling-point-adjust-open"]'
        onClose={() => setControlledOpen(false)}
        onLocateMaterial={target => {
          reopenControlledRef.current = true;
          setControlledOpen(false);
          onLocateMaterial?.(target, 'control');
        }} />
    </>}
  </>;
}
