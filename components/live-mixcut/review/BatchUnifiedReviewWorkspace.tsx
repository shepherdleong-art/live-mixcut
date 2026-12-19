'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BatchWorkspaceView } from '@/lib/live-mixcut/batch-workspace';
import type { BatchReviewTarget } from '@/lib/live-mixcut/review-context';
import type { BatchTimelinePreviewHandle } from '../BatchTimelinePreview';
import { FINAL_EDIT_FPS, FINAL_EDIT_INTRO_FRAMES } from '@/lib/media-core/render-contract';
import { reviewAudioClips } from './audio-tracks';
import type { OutputPresetId } from '@/lib/media-core/cover-types';
import type { BatchOutputClipEditView, BatchOutputPoolAssetView } from '@/lib/live-mixcut/output-arrangement';
import type { SourceMonitorSession } from './BatchSourceMonitor';
import BatchReviewPoolDock from './BatchReviewPoolDock';
import { createReviewPlayhead } from './review-playhead';
import BatchReviewPreviewDock from './BatchReviewPreviewDock';
import BatchReviewInspectorDock from './BatchReviewInspectorDock';
import BatchShotGapFillDock, { type ShotGapFillSession } from './BatchShotGapFillDock';
import BatchReviewTimelineDock, { type ReviewRowFilter } from './BatchReviewTimelineDock';
import type { InspectorTab, ReviewReturnInspectorTab, SelectionTarget, TimelineTool, UnifiedFilmState } from './types';
import type { ReviewGuidanceCandidate, ReviewGuidanceMarker } from '@/lib/live-mixcut/formula/review-guidance';
import {
  buildMatchDraft, guidanceCandidateKey, matchDraftCandidateKey, matchDraftExpiryReason, matchPreviewOverride,
  resolveMarkerNavigation, resolveMatchAdoption, resolvePoolRecommendation, resolveReviewShortcut,
  type MatchDraft, type MatchSide,
} from './review-ui-state';
import styles from './batch-unified-review.module.css';
import { subtitleSplitEdit } from './subtitle-edit';
import { FormulaPresentationBatchAction } from '../formula/FormulaPresentationControls';

const FPS = FINAL_EDIT_FPS;

/** 撤销/重做历史项:记录受影响成片与编辑前后的整包快照(回放走后端 restore_arrangement)。 */
interface EditHistoryEntry {
  planId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

/** 从编辑器数据视图派生后端 restore_arrangement 快照(只含可编辑字段)。 */
function buildRestoreSnapshot(view: BatchOutputClipEditView): Record<string, unknown> {
  return {
    clips: view.clips,
    packaging: view.packaging,
    ...(view.presentationLocks ? { presentationLocks: view.presentationLocks } : {}),
    ...(view.audio !== undefined ? { audio: view.audio } : {}),
    ...(view.audioPlan !== undefined ? { audioPlan: view.audioPlan, outputVersionId: view.outputVersionId } : {}),
    preserveGaps: view.preserveGaps === true,
    shotGaps: view.originalShotGaps ?? view.shotGaps,
    subtitleOverride: view.subtitleOverride,
    subtitleCues: view.subtitleCues,
    subtitleStyle: view.subtitleStyle,
    subtitleStyleOverride: view.subtitleStyleOverride,
    coverAssetId: view.coverAssetId,
    coverTimeUs: view.coverTimeUs,
    coverFraming: view.coverFraming,
    coverTitle: view.coverTitle,
    coverTitleOverride: view.coverTitleOverride,
    musicTrackId: view.music.trackId,
    musicSourceFingerprint: view.formulaPreview?.music?.sourceFingerprint,
    musicDucking: view.music.ducking,
    musicGainDb: view.music.gainDb,
    musicFadeInSec: view.music.fadeInSec,
    musicFadeOutSec: view.music.fadeOutSec,
    narrationGainDb: view.narration.gainDb,
  };
}

export interface BatchUnifiedReviewWorkspaceProps {
  projectId: string;
  batchId: string;
  workspace: BatchWorkspaceView;
  outputPreset: OutputPresetId;
  selectedPlanIds: string[];
  onTogglePlan: (planId: string, checked: boolean) => void;
  onSelectAll: () => void;
  /** 按明确成片集合审核;预览区「确认这条」只作用于正在预览的那一条。 */
  onReviewPlans: (items: BatchReviewTarget[], decision: 'approved' | 'rework' | 'cancelled') => Promise<boolean>;
  onReallocate: (planId: string) => void;
  onRetryNarration: (taskId: string) => void;
  onRetryRender: (taskId: string) => void;
  /** 从制作进度点「去处理」时聚焦的成片与属性页。 */
  focusPlanId?: string | null;
  focusInspectorTab?: InspectorTab | null;
  focusNonce?: number;
  /** 从进度「去补镜」直达某一句：定位缺口块并把播放头放到缺口起点。 */
  focusGapLineIndex?: number | null;
  focusGapId?: string | null;
  /** Phase E 单条任务重试/重分配的进行中标记(`narration:<id>` / `render:<id>` / planId)。 */
  phaseEBusy: string | null;
  onOutputChanged?: () => void;
}

const DEFAULT_LEFT = 250;
const DEFAULT_RIGHT = 300;
const DEFAULT_UPPER_PCT = 44; // 为两条带波形的音轨留出完整默认高度
const MIN_UPPER = 200;
const MIN_TIMELINE = 240;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export default function BatchUnifiedReviewWorkspace({
  projectId,
  batchId,
  workspace,
  outputPreset,
  selectedPlanIds,
  onTogglePlan,
  onSelectAll,
  onReviewPlans,
  onReallocate,
  onRetryNarration,
  onRetryRender,
  focusPlanId,
  focusInspectorTab,
  focusNonce,
  focusGapLineIndex,
  focusGapId,
  phaseEBusy,
  onOutputChanged,
}: BatchUnifiedReviewWorkspaceProps) {
  // Splitter panel sizes
  const [leftWidth, setLeftWidth] = useState<number | null>(null);
  const [rightWidth, setRightWidth] = useState<number | null>(null);
  const [upperHeightPct, setUpperHeightPct] = useState(DEFAULT_UPPER_PCT);
  const [resizing, setResizing] = useState<'left' | 'right' | 'top' | null>(null);

  const workbenchRef = useRef<HTMLDivElement>(null);
  const [workbenchSize, setWorkbenchSize] = useState({ width: 1000, height: 694 });
  useEffect(() => {
    const element = workbenchRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setWorkbenchSize({ width: entry.borderBoxSize[0].inlineSize, height: entry.borderBoxSize[0].blockSize });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Grid padding (16px) and gaps (8px each) are excluded from the usable tracks.
  const columnsWidth = workbenchSize.width - 32;
  const rowsHeight = Math.max(MIN_UPPER + MIN_TIMELINE, workbenchSize.height - 24);
  // 宽窗口的新增空间也分给素材与属性；手动拖动后保留用户设定。
  const defaultLeft = clamp(columnsWidth * 0.26, DEFAULT_LEFT, 480);
  const defaultRight = clamp(columnsWidth * 0.2, DEFAULT_RIGHT, 380);
  const actualRight = clamp(rightWidth ?? defaultRight, 280, columnsWidth - 220 - 280);
  const actualLeft = clamp(leftWidth ?? defaultLeft, 220, columnsWidth - actualRight - 280);
  const upperHeight = clamp(rowsHeight * upperHeightPct / 100, MIN_UPPER, rowsHeight - MIN_TIMELINE);

  // Playhead and playback
  const [playhead] = useState(createReviewPlayhead);
  const timelinePlaybackRef = useRef<BatchTimelinePreviewHandle | null>(null);
  const auditionNonceRef = useRef(0);

  // Tools & modes
  const [tool, setTool] = useState<TimelineTool>('select');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>(focusInspectorTab ?? 'subtitle');
  const [coverEditorOpen, setCoverEditorOpen] = useState(false);

  // 06 配镜核对 / A-B 同声预演：草稿只活在前端，唯一写入走既有 handleMediaEdit。
  const [matchReturnTab, setMatchReturnTab] = useState<ReviewReturnInspectorTab>(() => (
    focusInspectorTab && focusInspectorTab !== 'match' ? focusInspectorTab : 'subtitle'
  ));
  const [matchLineIndex, setMatchLineIndex] = useState<number | null>(null);
  const [matchDraft, setMatchDraft] = useState<MatchDraft | null>(null);
  const [matchNotice, setMatchNotice] = useState<string | null>(null);
  const [matchBusy, setMatchBusy] = useState(false);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);

  // Selection：默认打开第一条可编辑成片，避免先落到仍需处理的卡片上。
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(() => (
    focusPlanId ?? workspace.cards.find(card => card.reviewable)?.planId ?? workspace.cards[0]?.planId ?? null
  ));
  // 渲染期同步外部聚焦请求，避免在 effect 里级联 setState。
  const [prevFocusNonce, setPrevFocusNonce] = useState(focusNonce);
  if (focusNonce !== prevFocusNonce) {
    setPrevFocusNonce(focusNonce);
    if (focusPlanId) {
      setSelectedPlanId(focusPlanId);
      if (focusInspectorTab) setInspectorTab(focusInspectorTab);
    }
  }
  const [selection, setSelection] = useState<SelectionTarget | null>(null);
  const [focusedAssetId, setFocusedAssetId] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<BatchOutputPoolAssetView | null>(null);

  const [sourceSession, setSourceSession] = useState<SourceMonitorSession | null>(null);
  // 「补镜」模式：从缺口块进入素材库选片、调入出点、应用到本句；保存后自动聚焦下一处。
  const [gapFill, setGapFill] = useState<ShotGapFillSession | null>(null);

  // Arrangements cache: planId -> BatchOutputClipEditView
  // 修改后的制作检查会改变提醒集合。只有在该版检查完成后读到的核对信息才可用于审核。
  const [arrangements, setArrangements] = useState<Record<string,
    BatchOutputClipEditView & { checkedCoverAttempt?: string | null }>>({});
  // Eye visibility map: planId -> boolean (default true)
  const [eyeMap, setEyeMap] = useState<Record<string, boolean>>({});
  // 统一预览只播放最上面的可见轨。定位后面的缺口时，让对应成片成为最上层。
  const selectGap = useCallback((planId: string, gapId: string) => {
    setSelectedPlanId(planId);
    setSelection({ planId, kind: 'gap', gapId });
    setPreviewAsset(null);
    setSourceSession(null);
    setEyeMap(current => {
      const next = { ...current };
      for (const card of workspace.cards) {
        next[card.planId] = card.planId === planId;
        if (card.planId === planId) break;
      }
      return next;
    });
  }, [workspace.cards]);
  const reviewPendingRef = useRef(false);
  const [reviewPending, setReviewPending] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  // Undo / Redo history:撤销/重做把快照整包回放到后端(restore_arrangement),
  // 由后端走正式修订/冲突门禁——前端本地状态不再作为"已保存"的事实来源。
  const [undoStack, setUndoStack] = useState<EditHistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<EditHistoryEntry[]>([]);

  // 后台批量读取可能比正在编辑的条目晚返回，不能覆盖新修订或抢先显示尚未写入撤销栈的内容。
  const loadSequence = useRef(new Map<string, number>());
  const editingPlans = useRef(new Map<string, number>());
  const [pendingEdits, setPendingEdits] = useState(0);
  const queuedHistory = useRef<Array<'undo' | 'redo'>>([]);
  const beginEdit = useCallback((planId: string) => {
    loadSequence.current.set(planId, (loadSequence.current.get(planId) ?? 0) + 1);
    const pending = editingPlans.current;
    pending.set(planId, (pending.get(planId) ?? 0) + 1);
    setPendingEdits(count => count + 1);
    return () => {
      const left = (pending.get(planId) ?? 1) - 1;
      if (left) pending.set(planId, left);
      else pending.delete(planId);
      setPendingEdits(count => count - 1);
    };
  }, []);

  // Fetch arrangements for all films
  const loadAllArrangements = useCallback(async () => {
    const cards = workspace.cards.filter(card => !editingPlans.current.has(card.planId));
    const plans = cards.map(card => card.planId);
    const sequences = new Map(plans.map(id => [id, (loadSequence.current.get(id) ?? 0) + 1]));
    for (const [id, sequence] of sequences) loadSequence.current.set(id, sequence);
    if (plans.length === 0) return;

    try {
      const results = await Promise.all(
        cards.map(async (card) => {
          const { planId } = card;
          const res = await fetch(
            `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(
              planId
            )}/arrangement?projectId=${encodeURIComponent(projectId)}`,
            { cache: 'no-store' }
          );
          if (!res.ok) return null;
          const data = (await res.json()) as BatchOutputClipEditView;
          return { planId, data: { ...data,
            checkedCoverAttempt: card.approvable && card.versionId === data.outputVersionId ? card.coverAttemptId : undefined,
          } };
        })
      );

      const fresh = results.filter(item => item && loadSequence.current.get(item.planId) === sequences.get(item.planId));
      setArrangements((curr) => {
        const next = { ...curr };
        for (const item of fresh) {
          if (item) next[item.planId] = item.data;
        }
        return next;
      });
    } catch {
      // Ignore background fetch error
    }
  }, [batchId, projectId, workspace.cards]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAllArrangements();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadAllArrangements]);

  // Load single film arrangement; returns the refreshed view (null on failure)
  const refreshFilmArrangement = useCallback(
    async (planId: string): Promise<BatchOutputClipEditView | null> => {
      try {
        const res = await fetch(
          `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(
            planId
          )}/arrangement?projectId=${encodeURIComponent(projectId)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as BatchOutputClipEditView;
        setArrangements((curr) => ({ ...curr, [planId]: data }));
        onOutputChanged?.();
        return data;
      } catch {
        return null;
      }
    },
    [batchId, onOutputChanged, projectId]
  );

  /** 某处补镜保存后：当前缺口从成片里消失时，自动聚焦下一处；最后一处补齐则返回成片。 */
  const advanceAfterGapFill = useCallback((planId: string, view: BatchOutputClipEditView) => {
    const next = view.shotGaps[0];
    if (next) {
      setSelection({ planId, kind: 'gap', gapId: next.gapId });
      setGapFill({ planId, gapId: next.gapId });
      playhead.seek(next.timelineStartUs / 1e6);
      return;
    }
    setGapFill(null);
    setSelection(null);
  }, [playhead]);

  // Submit an edit to a film's arrangement via REST API;成功后记录撤销历史
  const handleMediaEdit = useCallback(
    async (planId: string, edit: Record<string, unknown>, undoBasis?: BatchOutputClipEditView): Promise<boolean> => {
      const finish = beginEdit(planId);
      const beforeView = undoBasis ?? arrangements[planId] ?? null;
      try {
        const response = await fetch(
          `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(planId)}/clips?projectId=${encodeURIComponent(projectId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...(beforeView?.audioPlan ? { expectedEditRevision: beforeView.editRevision,
              expectedOutputVersionId: beforeView.outputVersionId } : {}), ...edit, projectId }),
          }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.message || '编辑失败');
        }
        const afterView = await refreshFilmArrangement(planId);
        if (edit.formulaMedia && !afterView) throw new Error('尚未读到保存后的成片');
        if (edit.formulaMedia && beforeView && afterView && (afterView.outputVersionId !== beforeView.outputVersionId
          || afterView.editRevision !== beforeView.editRevision + 1)) {
          throw new Error('这次保存已完成，但成片又有更新，请返回成片核对');
        }
        if ((data.changed || (edit.formulaMedia && data.replayed)) && beforeView && afterView) {
          setUndoStack((stack) => [
            ...stack.slice(-20),
            {
              planId,
              before: buildRestoreSnapshot(beforeView),
              after: buildRestoreSnapshot(afterView),
            },
          ]);
          setRedoStack([]);
        }
        // 拖放后留在刚放入的画面，只有主动打开精调面板时才连续切到下一句。
        if (edit.type === 'apply_shot_gap' && afterView) {
          if (gapFill) advanceAfterGapFill(planId, afterView);
          else {
            const added = afterView.clips.find(clip => !beforeView?.clips.some(old => old.clipId === clip.clipId));
            if (added) setSelection({ planId, kind: 'clip', clipId: added.clipId });
          }
        }
        return true;
      } catch (err) {
        queuedHistory.current = [];
        if (edit.formulaMedia || edit.reverifyManualRange) throw err;
        alert(err instanceof Error ? err.message : '操作失败');
        return false;
      } finally {
        finish();
      }
    },
    [arrangements, batchId, projectId, refreshFilmArrangement, advanceAfterGapFill, gapFill, beginEdit]
  );

  // Replay a restore snapshot to the backend (undo/redo shared path)
  const postRestoreSnapshot = useCallback(
    async (planId: string, snapshot: Record<string, unknown>): Promise<'ok' | 'conflict' | 'error'> => {
      const current = arrangements[planId];
      const finish = beginEdit(planId);
      try {
        const response = await fetch(
          `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(planId)}/clips?projectId=${encodeURIComponent(projectId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              projectId,
              type: 'restore_arrangement',
              snapshot,
              ...(current ? { expectedEditRevision: current.editRevision, expectedOutputVersionId: current.outputVersionId } : {}),
            }),
          }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          queuedHistory.current = [];
          if (data.code === 'conflict') return 'conflict';
          throw new Error(data.message || '撤销/重做失败');
        }
        if (!await refreshFilmArrangement(planId)) throw new Error('未读到撤销或重做后的成片，请刷新后重试');
        return 'ok';
      } catch (err) {
        queuedHistory.current = [];
        alert(err instanceof Error ? err.message : '操作失败');
        return 'error';
      } finally {
        finish();
      }
    },
    [arrangements, batchId, projectId, refreshFilmArrangement, beginEdit]
  );

  const previewPoolAsset = useCallback((asset: BatchOutputPoolAssetView | null) => {
    setSourceSession(null);
    setGapFill(null);
    setPreviewAsset(asset);
  }, []);

  // Pool assets: aggregate from all loaded arrangements
  const poolAssets = useMemo(() => {
    const assetMap = new Map<string, BatchOutputPoolAssetView>();
    for (const view of Object.values(arrangements)) {
      if (!view?.poolAssets) continue;
      for (const asset of view.poolAssets) {
        if (!assetMap.has(asset.assetId)) {
          assetMap.set(asset.assetId, asset);
        } else {
          // Merge use counts
          const existing = assetMap.get(asset.assetId)!;
          const mergedCounts = { ...existing.useCountByPlanId, ...asset.useCountByPlanId };
          const mergedCoverPlans = Array.from(new Set([...existing.coverUsedByPlanIds, ...asset.coverUsedByPlanIds]));
          assetMap.set(asset.assetId, {
            ...existing,
            useCountByPlanId: mergedCounts,
            coverUsedByPlanIds: mergedCoverPlans,
          });
        }
      }
    }
    return Array.from(assetMap.values());
  }, [arrangements]);

  // Unified film states
  const films: UnifiedFilmState[] = useMemo(() => {
    return workspace.cards.map((card) => {
      const loaded = arrangements[card.planId];
      // 公式选片完成时尚无成片版本；接口返回的空编辑视图不是可播放的时间轴。
      const arrangement = loaded?.outputVersionId === card.versionId && (!card.formula || !!card.versionId) ? loaded : null;
      const lastClipEndSec = arrangement?.clips?.at(-1)?.timelineEndUs ? arrangement.clips.at(-1)!.timelineEndUs / 1e6 : 0;
      const narrationSec = arrangement?.narration?.durationUs ? arrangement.narration.durationUs / 1e6 : 0;
      const durationSec = arrangement?.audioPlan ? arrangement.audioPlan.bodyDurationUs / 1e6 : !arrangement && card.formula?.bodyDurationUs
        ? card.formula.bodyDurationUs / 1e6 : Math.max(lastClipEndSec, narrationSec, 5);

      return {
        planId: card.planId,
        formula: card.formula,
        seq: card.seq,
        scriptTitle: card.scriptTitle || '未命名脚本',
        status: card.status,
        approved: card.approved,
        approvable: card.approvable && !!arrangement?.reviewContext
          && arrangement.checkedCoverAttempt === card.coverAttemptId,
        reviewable: card.reviewable,
        formalOutdated: card.formalOutdated,
        coverAttemptId: card.coverAttemptId,
        coverStatus: card.coverStatus,
        durationSec,
        arrangement,
        visible: eyeMap[card.planId] ?? true,
        warnings: card.warnings,
        sourceWarnings: arrangement?.sourceWarnings ?? card.sourceWarnings,
        sourceConflictAssetIds: arrangement?.sourceConflictAssetIds ?? card.sourceConflictAssetIds,
        sourceConflictGroups: arrangement ? arrangement.sourceConflictGroups : card.sourceConflictGroups,
        blockers: card.blockers,
        narrationTask: card.narrationTask,
        executionTask: card.executionTask,
        coverTask: card.coverTask,
        fullRenderTask: card.fullRenderTask,
        subtitleOverride: card.subtitleOverride,
      };
    });
  }, [workspace.cards, arrangements, eyeMap]);

  const latestFilmsRef = useRef(films);
  useEffect(() => { latestFilmsRef.current = films; }, [films]);

  // 「去补镜」聚焦：等这条草稿的编辑视图读回来，再定位缺口块并跳到缺口起点。
  const appliedGapRef = useRef('');
  useEffect(() => {
    if (!focusPlanId || focusGapLineIndex == null) return;
    const view = arrangements[focusPlanId];
    if (!view) return;
    const gap = view.shotGaps.find(item => item.gapId === focusGapId)
      ?? view.shotGaps.find(item => item.lineIndex === focusGapLineIndex);
    if (!gap) return;
    const key = `${focusPlanId}:${gap.gapId}:${focusNonce}`;
    if (appliedGapRef.current === key) return;
    appliedGapRef.current = key;
    selectGap(focusPlanId, gap.gapId);
    playhead.seek(gap.timelineStartUs / 1e6);
  }, [arrangements, focusPlanId, focusGapId, focusGapLineIndex, focusNonce, playhead, selectGap]);

  const [coverPreviewRequest, setCoverPreviewRequest] = useState(0);

  /** 打开某处缺口的补镜面板：选中缺口块并把播放头放到缺口起点。 */
  const openGapFill = useCallback((planId: string, gapId: string, assetId?: string) => {
    const gap = arrangements[planId]?.shotGaps.find(item => item.gapId === gapId);
    selectGap(planId, gapId);
    setGapFill({ planId, gapId, assetId });
    if (gap) playhead.seek(gap.timelineStartUs / 1e6);
  }, [arrangements, playhead, selectGap]);

  // Preview film: the FIRST film in `films` where visible === true
  const previewFilm = useMemo(() => {
    if (gapFill) return films.find(film => film.planId === gapFill.planId) ?? null;
    // 配镜核对/A-B 预演与包装编辑同：明确预览当前选中成片，避免眼睛默认全部可见时预览到第一条。
    if (inspectorTab === 'match') return films.find(f => f.planId === selectedPlanId) ?? films.find(f => f.visible) ?? null;
    if (inspectorTab === 'packaging') return films.find(f => f.planId === selectedPlanId) ?? films.find(f => f.visible) ?? null;
    return films.find((f) => f.visible) ?? null;
  }, [films, inspectorTab, selectedPlanId, gapFill]);

  // Selected film for inspector
  const activeFilm = useMemo(() => {
    return films.find((f) => f.planId === selectedPlanId) ?? films[0] ?? null;
  }, [films, selectedPlanId]);

  // 补镜面板读当前成片的缺口快照；保存刷新后这里会自动换成下一处。
  const gapFillView = gapFill ? arrangements[gapFill.planId] ?? null : null;
  const gapFillGap = gapFillView?.shotGaps.find(item => item.gapId === gapFill!.gapId) ?? null;

  // 06：素材池智能推荐上下文（只读 guidance；切换推荐不清空搜索/文件夹/多选）。
  const poolRecommendation = useMemo(
    () => resolvePoolRecommendation(activeFilm?.arrangement?.guidance, selection, selectedPlanId, matchLineIndex),
    [activeFilm, selection, selectedPlanId, matchLineIndex],
  );
  // 草稿必须仍属于当前这一版/这一修订；否则停播并提示重新打开，绝不让旧候选覆盖新编辑。
  const draftArrangement = matchDraft
    ? films.find(film => film.planId === matchDraft.planId)?.arrangement ?? arrangements[matchDraft.planId] ?? null
    : null;
  const draftFresh = matchDraft ? matchDraftExpiryReason(matchDraft, draftArrangement) === null : false;
  const previewComparison = matchDraft && draftFresh ? matchPreviewOverride(matchDraft) : null;
  const abPreview = matchDraft && draftFresh ? {
    side: matchDraft.side, lineIndex: matchDraft.lineIndex,
    candidateDisplayName: matchDraft.candidateDisplayName, candidateCode: matchDraft.candidateCode,
  } : null;

  useEffect(() => {
    if (!matchDraft) return;
    const arrangement = films.find(film => film.planId === matchDraft.planId)?.arrangement ?? arrangements[matchDraft.planId] ?? null;
    const reason = matchDraftExpiryReason(matchDraft, arrangement);
    if (!reason) return;
    auditionNonceRef.current += 1;
    timelinePlaybackRef.current?.pause?.();
    const timer = window.setTimeout(() => {
      setMatchDraft(null);
      setMatchNotice(`A/B 预演已停止：${reason}`);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [matchDraft, films, arrangements]);

  /** 取消 A/B 试听：停播、丢弃临时草稿，并可恢复打开前的播放头与选区（不产生编辑/历史）。 */
  const cancelMatchAudition = useCallback((restore = true, notice: string | null = null) => {
    auditionNonceRef.current += 1;
    timelinePlaybackRef.current?.pause?.();
    setMatchDraft(null);
    if (restore && matchDraft) {
      setSelectedPlanId(matchDraft.planId);
      playhead.seek(matchDraft.savedPlayheadSec);
      setSelection(matchDraft.savedSelection ? { ...matchDraft.savedSelection } : null);
    }
    setMatchNotice(notice);
  }, [matchDraft, playhead]);

  /** 从右侧「返回原页签」：取消预演并恢复播放头/选区，草稿仍在原页签父状态中。 */
  const returnFromMatch = useCallback(() => {
    auditionNonceRef.current += 1;
    timelinePlaybackRef.current?.pause?.();
    if (matchDraft) {
      setSelectedPlanId(matchDraft.planId);
      playhead.seek(matchDraft.savedPlayheadSec);
      setSelection(matchDraft.savedSelection ? { ...matchDraft.savedSelection } : null);
    }
    setMatchDraft(null);
    setMatchNotice(null);
    setInspectorTab(matchReturnTab);
  }, [matchDraft, matchReturnTab, playhead]);

  /** 右侧页签切换：进入配镜核对不重置其它页签草稿；离开时取消预演并恢复，不写库。 */
  const handleInspectorTabChange = useCallback((tab: InspectorTab) => {
    if (tab === inspectorTab) return;
    if (inspectorTab === 'match') {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      if (matchDraft) {
        setSelectedPlanId(matchDraft.planId);
        playhead.seek(matchDraft.savedPlayheadSec);
        setSelection(matchDraft.savedSelection ? { ...matchDraft.savedSelection } : null);
      }
      setMatchDraft(null);
      setMatchNotice(null);
    }
    if (tab === 'match') {
      if (inspectorTab !== 'match') setMatchReturnTab(inspectorTab as ReviewReturnInspectorTab);
      setPreviewAsset(null);
      setSourceSession(null);
      setMatchNotice(null);
    } else {
      setMatchReturnTab(tab);
    }
    setInspectorTab(tab);
  }, [inspectorTab, matchDraft, playhead]);

  /** 点击时间轴问题标记：统一选中成片、定位缺口/片段/字幕/音频、seek 到问题时段并进入配镜核对。 */
  const openGuidanceMarker = useCallback((planId: string, marker: ReviewGuidanceMarker) => {
    const film = films.find(item => item.planId === planId);
    const arrangement = film?.arrangement ?? null;
    if (!arrangement) return;
    const nav = resolveMarkerNavigation(planId, marker, arrangement, arrangement.guidance ?? null);
    auditionNonceRef.current += 1;
    timelinePlaybackRef.current?.pause?.();
    setMatchDraft(null);
    setMatchNotice(null);
    setPreviewAsset(null);
    setSourceSession(null);
    if (inspectorTab !== 'match') setMatchReturnTab(inspectorTab as ReviewReturnInspectorTab);
    setSelectedPlanId(planId);
    setEyeMap(current => ({ ...current, [planId]: true }));
    if (nav.selection?.kind === 'gap' && nav.selection.gapId) {
      selectGap(planId, nav.selection.gapId);
    } else {
      setSelection(nav.selection);
    }
    if (nav.seekSec !== null) playhead.seek(nav.seekSec);
    setMatchLineIndex(nav.lineIndex);
    setInspectorTab('match');
  }, [films, inspectorTab, playhead, selectGap]);

  /** 时间轴改选片段/缺口：结束当前临时预演（不写、不恢复旧选区），并让核对句回落新选区。 */
  const handleTimelineSelectTarget = useCallback((target: SelectionTarget | null) => {
    if (matchDraft) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(null);
    }
    setMatchLineIndex(null);
    if (target?.kind === 'gap' && target.gapId) selectGap(target.planId, target.gapId);
    else setSelection(target);
  }, [matchDraft, selectGap]);

  const handleTimelineSelectFilm = useCallback((planId: string) => {
    if (planId === selectedPlanId) return;
    if (matchDraft) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(null);
    }
    setMatchLineIndex(null);
    setSelectedPlanId(planId);
  }, [matchDraft, selectedPlanId]);

  /** 从当前句/候选生成临时 MatchDraft 并开始同声 A/B 预演（只改画面来源，不写库）。 */
  const startMatchAudition = useCallback((lineIndex: number, candidate: ReviewGuidanceCandidate) => {
    const arrangement = activeFilm?.arrangement ?? null;
    if (!arrangement) return;
    // 同一段预演里改选另一候选时，仍以最初打开前的播放头/选区为取消恢复点。
    const built = buildMatchDraft(arrangement, {
      lineIndex, candidate,
      savedPlayheadSec: matchDraft ? matchDraft.savedPlayheadSec : playhead.read(),
      savedSelection: matchDraft ? matchDraft.savedSelection : (selection ? { ...selection } : null),
      returnTab: inspectorTab === 'match' ? matchReturnTab : (inspectorTab as ReviewReturnInspectorTab),
    });
    if (!built.ok) { setMatchNotice(built.reason); return; }
    auditionNonceRef.current += 1;
    const nonce = auditionNonceRef.current;
    timelinePlaybackRef.current?.pause?.();
    setPreviewAsset(null);
    setSourceSession(null);
    setMatchNotice(null);
    setMatchLineIndex(lineIndex);
    setMatchDraft(built.draft);
    const line = arrangement.guidance?.lines.find(item => item.lineIndex === lineIndex);
    const targetClip = line?.currentClips.find(item => item.clipId === built.draft.targetClipId);
    const startSec = Math.max(0, (targetClip?.timelineStartUs ?? 0) / 1e6);
    setSelectedPlanId(arrangement.planId);
    playhead.seek(startSec);
    requestAnimationFrame(() => {
      if (auditionNonceRef.current !== nonce) return;
      timelinePlaybackRef.current?.playFrom(startSec + FINAL_EDIT_INTRO_FRAMES / FPS);
    });
  }, [activeFilm, inspectorTab, matchDraft, matchReturnTab, playhead, selection]);

  const setMatchSide = useCallback((side: MatchSide) => {
    if (!matchDraft) return;
    const arrangement = films.find(film => film.planId === matchDraft.planId)?.arrangement ?? arrangements[matchDraft.planId] ?? null;
    const reason = matchDraftExpiryReason(matchDraft, arrangement);
    if (reason) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(`A/B 预演已停止：${reason}`);
      return;
    }
    setMatchDraft({ ...matchDraft, side });
  }, [matchDraft, films, arrangements]);

  const replayMatchAudition = useCallback(() => {
    if (!matchDraft) return;
    const arrangement = films.find(film => film.planId === matchDraft.planId)?.arrangement ?? arrangements[matchDraft.planId] ?? null;
    const reason = matchDraftExpiryReason(matchDraft, arrangement);
    if (reason || !arrangement) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(`A/B 预演已停止：${reason || '成片已变化，请重新打开推荐。'}`);
      return;
    }
    const line = arrangement.guidance?.lines.find(item => item.lineIndex === matchDraft.lineIndex);
    const targetClip = line?.currentClips.find(item => item.clipId === matchDraft.targetClipId);
    if (!targetClip) return;
    const startSec = Math.max(0, targetClip.timelineStartUs / 1e6);
    auditionNonceRef.current += 1;
    const nonce = auditionNonceRef.current;
    timelinePlaybackRef.current?.pause?.();
    setSelectedPlanId(matchDraft.planId);
    playhead.seek(startSec);
    requestAnimationFrame(() => {
      if (auditionNonceRef.current !== nonce) return;
      timelinePlaybackRef.current?.playFrom(startSec + FINAL_EDIT_INTRO_FRAMES / FPS);
    });
  }, [matchDraft, films, arrangements, playhead]);

  /**
   * 采用当前 A/B 候选：再次校验 draft token 与当前 arrangement/guidance 一致、
   * 目标为配音/静音等长且候选仍 applyable，然后只走既有 handleMediaEdit（replace+formulaMedia）。
   * 任何失败/过期都只停播并提示重新打开，不保留半编辑或旁路撤销栈。
   */
  const adoptMatchCandidate = useCallback(async (lineIndex: number, candidate: ReviewGuidanceCandidate) => {
    if (matchBusy) return;
    if (!matchDraft) { setMatchNotice('请先点「试听对比」核对同一段人声，再采用。'); return; }
    const arrangementDraft = matchDraft;
    const arrangement = films.find(film => film.planId === arrangementDraft.planId)?.arrangement ?? arrangements[arrangementDraft.planId] ?? null;
    const resolved = resolveMatchAdoption(arrangementDraft, arrangement);
    if (!resolved.ok) {
      if (resolved.code !== 'not-applyable') {
        auditionNonceRef.current += 1;
        timelinePlaybackRef.current?.pause?.();
        setMatchDraft(null);
      }
      setMatchNotice(resolved.reason);
      return;
    }
    if (resolved.line.lineIndex !== lineIndex || guidanceCandidateKey(candidate) !== matchDraftCandidateKey(arrangementDraft)) {
      setMatchNotice('当前对比的不是这条候选，请重新点「试听对比」后再采用。');
      return;
    }
    if (resolved.target.kind !== 'narration' && resolved.target.kind !== 'silent') {
      setMatchNotice('只有配音画面或静音画面可等长同声采用，请人工核对。');
      return;
    }
    const resolvedCandidate = resolved.candidate;
    if (resolvedCandidate.takeInUs === null || resolvedCandidate.takeOutUs === null) {
      setMatchNotice('候选没有可用的建议取段，不开放一键采用。');
      return;
    }
    const targetClip = resolved.line.currentClips.find(clip => clip.clipId === arrangementDraft.targetClipId);
    if (!targetClip || targetClip.protectedSource || (targetClip.playbackRate ?? 1) !== 1) {
      setMatchNotice('目标片段保留受保护原声或已变速，不开放一键采用，请人工核对。');
      return;
    }
    const draftPlanId = arrangementDraft.planId;
    auditionNonceRef.current += 1;
    timelinePlaybackRef.current?.pause?.();
    setMatchDraft(null);
    setMatchBusy(true);
    try {
      const edit = {
        type: 'replace',
        clipId: arrangementDraft.targetClipId,
        assetId: resolvedCandidate.assetId,
        requestKey: `review-guidance:${crypto.randomUUID()}`,
        expectedEditRevision: resolved.arrangement.editRevision,
        expectedOutputVersionId: resolved.arrangement.outputVersionId,
        formulaMedia: {
          contentFingerprint: resolvedCandidate.contentFingerprint,
          recommendation: { lineIndex, candidateId: resolvedCandidate.candidateId,
            matchRevision: arrangementDraft.revisionKey.matchRevision,
            matchFingerprint: arrangementDraft.revisionKey.matchFingerprint },
          inUs: resolvedCandidate.takeInUs,
          outUs: resolvedCandidate.takeOutUs,
          fromPool: true,
          protected: null,
          sound: 'mute',
          segments: [],
          confirmed: true,
        },
      };
      const saved = await handleMediaEdit(resolved.arrangement.planId, edit, resolved.arrangement);
      if (!saved) throw new Error('采用未保存');
      setMatchNotice('已采用为当前画面：仅替换目标片段，人声、字幕、包装和其它镜头未改；可用撤销/重做。');
    } catch (error) {
      timelinePlaybackRef.current?.pause?.();
      try { await refreshFilmArrangement(draftPlanId); } catch { /* 保留原始失败提示 */ }
      setMatchNotice(`采用失败：${error instanceof Error ? error.message : '未知错误'}。未保存本次采用，请重新打开推荐核对。`);
    } finally {
      setMatchBusy(false);
    }
  }, [matchBusy, matchDraft, films, arrangements, handleMediaEdit, refreshFilmArrangement]);

  // Toggle eye visibility for a film
  const handleToggleEye = useCallback((planId: string) => {
    setEyeMap((curr) => ({
      ...curr,
      [planId]: !(curr[planId] ?? true),
    }));
  }, []);

  const submitDisplayedReviews = async (planIds: string[], decision: 'approved' | 'rework' | 'cancelled') => {
    const items: BatchReviewTarget[] = [];
    for (const planId of planIds) {
      const film = films.find(item => item.planId === planId);
      const context = film?.arrangement?.reviewContext;
      if (decision === 'approved' && !film?.approvable) {
        setReviewError('正在同步本次修改的检查结果，请核对最新提醒后再确认。');
        return false;
      }
      if (!context) {
        setReviewError('部分成片还没读完，请等待加载完成或刷新后再确认。');
        return false;
      }
      // Use the displayed view. Fetching fresh context here would approve unseen edits.
      items.push({ planId, outputVersionId: context.outputVersionId, editRevision: context.editRevision, issueSetHash: context.issueSetHash });
    }
    return onReviewPlans(items, decision);
  };

  const confirmSingleRedApproval = (planIds: string[]): boolean => {
    if (planIds.length !== 1) return true;
    const red = (films.find(film => film.planId === planIds[0])?.arrangement?.reviewContext?.issues ?? [])
      .filter(issue => issue.kind === 'self_check' && issue.tone === 'red');
    return !red.length || window.confirm(`这条成片有 ${red.length} 个红色自检项：\n\n${red.map(issue => `• ${issue.message}`).join('\n')}\n\n仍要通过吗？`);
  };

  const handleBatchReview = async (decision: 'approved' | 'rework' | 'cancelled') => {
    if (reviewPendingRef.current || phaseEBusy !== null || editingPlans.current.size) return;
    if (decision === 'approved' && !confirmSingleRedApproval(selectedPlanIds)) return;
    reviewPendingRef.current = true;
    setReviewPending(true);
    setReviewError(null);
    try {
      await submitDisplayedReviews(selectedPlanIds, decision);
    } finally {
      reviewPendingRef.current = false;
      setReviewPending(false);
    }
  };

  const handleToggleReview = async (planId: string, currentApproved: boolean) => {
    if (reviewPendingRef.current || phaseEBusy !== null || editingPlans.current.size) return;
    if (!currentApproved && !confirmSingleRedApproval([planId])) return;
    reviewPendingRef.current = true;
    setReviewPending(true);
    setReviewError(null);
    try {
      const saved = await submitDisplayedReviews([planId], currentApproved ? 'cancelled' : 'approved');
      if (!saved) {
        setReviewError('审核未保存，请查看页面上方提示后重试。');
        return;
      }
      if (currentApproved) return;
      // 只在本次单条确认成功后推进；不改变多选导出集合或其他行的眼睛。
      setEyeMap((current) => ({ ...current, [planId]: false }));
      const nextFilm = latestFilmsRef.current.find((film) => film.planId !== planId && film.visible);
      setSelectedPlanId(nextFilm?.planId ?? planId);
      setSelection(null);
      setPreviewAsset(null);
      playhead.seek(0);
    } catch {
      setReviewError('审核未保存，请重试。');
    } finally {
      reviewPendingRef.current = false;
      setReviewPending(false);
    }
  };

  // Splitter pointer drag handlers
  const handleSplitterPointerDown = (type: 'left' | 'right' | 'top', e: React.PointerEvent) => {
    e.preventDefault();
    setResizing(type);

    const startX = e.clientX;
    const startY = e.clientY;
    const initLeft = actualLeft;
    const initRight = actualRight;
    const initUpper = upperHeight;

    const onMove = (moveEvent: PointerEvent) => {
      if (type === 'left') {
        const delta = moveEvent.clientX - startX;
        setLeftWidth(clamp(initLeft + delta, 220, columnsWidth - actualRight - 280));
      } else if (type === 'right') {
        const delta = startX - moveEvent.clientX;
        setRightWidth(clamp(initRight + delta, 280, columnsWidth - actualLeft - 280));
      } else if (type === 'top') {
        const deltaY = moveEvent.clientY - startY;
        setUpperHeightPct(clamp(initUpper + deltaY, MIN_UPPER, rowsHeight - MIN_TIMELINE) / rowsHeight * 100);
      }
    };

    const onUp = () => {
      setResizing(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  // Undo / Redo:把编辑前(后)快照回放到后端,由后端完成正式修订与审核清理;
  // 冲突(期间发生了更新的正式编辑)时不覆盖新修订,历史整体作废。
  const handleUndo = useCallback(async () => {
    const entry = undoStack[undoStack.length - 1];
    if (!entry) return;
    if (matchDraft) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(null);
    }
    const outcome = await postRestoreSnapshot(entry.planId, entry.before);
    if (outcome === 'ok') {
      setUndoStack((s) => s.slice(0, -1));
      setRedoStack((s) => [...s, entry]);
    } else if (outcome === 'conflict') {
      setUndoStack([]);
      setRedoStack([]);
      alert('这条成片已有更新的正式编辑，撤销被拒绝。已按最新状态刷新，历史已重置。');
    }
  }, [undoStack, postRestoreSnapshot, matchDraft]);

  const handleRedo = useCallback(async () => {
    const entry = redoStack[redoStack.length - 1];
    if (!entry) return;
    if (matchDraft) {
      auditionNonceRef.current += 1;
      timelinePlaybackRef.current?.pause?.();
      setMatchDraft(null);
      setMatchNotice(null);
    }
    const outcome = await postRestoreSnapshot(entry.planId, entry.after);
    if (outcome === 'ok') {
      setRedoStack((s) => s.slice(0, -1));
      setUndoStack((s) => [...s, entry]);
    } else if (outcome === 'conflict') {
      setUndoStack([]);
      setRedoStack([]);
      alert('这条成片已有更新的正式编辑，重做被拒绝。已按最新状态刷新，历史已重置。');
    }
  }, [redoStack, postRestoreSnapshot, matchDraft]);

  // 真实保存和读取最新修订之间到达的快捷键，应在历史栈提交后再消费。
  useEffect(() => {
    if (pendingEdits || !queuedHistory.current.length) return;
    const timer = window.setTimeout(() => {
      if (editingPlans.current.size) return;
      const command = queuedHistory.current.shift();
      if (command === 'undo') void handleUndo();
      if (command === 'redo') void handleRedo();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingEdits, handleUndo, handleRedo]);

  // Global Keyboard Shortcuts (PRD T-06)：纯函数守卫输入框、封面编辑、原片监看、弹窗、分区手柄与配镜/A-B 预演。
  useLayoutEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const action = resolveReviewShortcut({
        key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey,
        tagName: target?.tagName ?? null, isContentEditable: target?.isContentEditable === true,
        inDialog: Boolean(target?.closest?.('[role="dialog"], [aria-modal="true"]')),
        inSeparator: Boolean(target?.closest?.('[role="separator"]')),
        coverEditorOpen, sourceSessionOpen: Boolean(sourceSession), shortcutsDialogOpen,
        matchPanelOpen: inspectorTab === 'match', matchPreviewOpen: Boolean(matchDraft),
        defaultPrevented: e.defaultPrevented, isComposing: e.isComposing,
      });
      if (!action) return;
      if (action.type === 'escape') {
        setPreviewAsset(null);
        setFocusedAssetId(null);
        return;
      }
      e.preventDefault();

      if (action.type === 'toggle-play') {
        // Space triggers play/pause in BatchTimelinePreview
        const playBtn = document.querySelector<HTMLButtonElement>('[data-toggle-play]');
        playBtn?.click();
      } else if (action.type === 'tool') {
        setTool(action.tool);
      } else if (action.type === 'toggle-snap') {
        setSnapEnabled((s) => !s);
      } else if (action.type === 'delete-selection') {
        if (selectedPlanId) {
          if (selection?.kind === 'clip' && selection.clipId) {
            void handleMediaEdit(selectedPlanId, { type: 'delete', clipId: selection.clipId });
            setSelection(null);
          } else if (selection?.kind === 'subtitle' && selection.cueId) {
            void handleMediaEdit(selectedPlanId, { type: 'delete_subtitle_cue', cueId: selection.cueId });
            setSelection(null);
          } else if (selection?.kind === 'audio' && selection.track && selection.clipId) {
            void handleMediaEdit(selectedPlanId, {
              type: 'delete_audio_clip',
              track: selection.track,
              clipId: selection.clipId,
            });
            setSelection(null);
          }
        }
      } else if (action.type === 'undo' || action.type === 'redo') {
        if (pendingEdits || editingPlans.current.size) {
          if (!e.repeat) queuedHistory.current.push(action.type);
        } else if (action.type === 'undo') void handleUndo();
        else void handleRedo();
      } else if (action.type === 'seek-frames') {
        playhead.seek(Math.max(0, playhead.read() + action.deltaFrames / FPS));
      } else if (action.type === 'split-at-playhead') {
        if (selectedPlanId) {
          const film = films.find((f) => f.planId === selectedPlanId);
          if (selection?.kind === 'clip' && selection.clipId) {
            const clip = film?.arrangement?.clips.find((c) => c.clipId === selection.clipId);
            if (clip) {
              const offsetUs = Math.round((playhead.read() - clip.timelineStartUs / 1e6) * 1e6);
              if (offsetUs >= 500_000 && clip.sourceEndUs - clip.sourceStartUs - offsetUs >= 500_000) {
                void handleMediaEdit(selectedPlanId, {
                  type: 'split',
                  clipId: clip.clipId,
                  offsetUs,
                });
              }
            }
          } else if (selection?.kind === 'subtitle' && selection.cueId && film?.arrangement?.editable) {
            const cue = film.arrangement.subtitleCues.find(c => c.id === selection.cueId);
            const edit = cue ? subtitleSplitEdit(cue, Math.round(playhead.read() * 1e6)) : null;
            if (edit) void handleMediaEdit(selectedPlanId, edit);
          } else if (selection?.kind === 'audio' && selection.track && selection.clipId && film?.arrangement) {
            const trackClips = reviewAudioClips(
              film.arrangement,
              selection.track,
              film.arrangement.narration?.durationUs ?? film.durationSec * 1e6
            );
            const audioClip = trackClips.find((c) => c.id === selection.clipId);
            const atUs = Math.round(playhead.read() * 1e6);
            if (audioClip && atUs - audioClip.timelineStartUs >= 500_000 && audioClip.timelineEndUs - atUs >= 500_000) {
              void handleMediaEdit(selectedPlanId, {
                type: 'split_audio_clip',
                track: selection.track,
                clipId: audioClip.id,
                atUs,
              });
            }
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [coverEditorOpen, sourceSession, selection, selectedPlanId, films, playhead, handleMediaEdit, handleUndo, handleRedo,
    inspectorTab, matchDraft, shortcutsDialogOpen, pendingEdits]);

  const approvedCount = films.filter((f) => f.approved).length;

  // v14 时间轴行筛选:全部 / 待检查 / 已确认 / 区间重复(只影响行展示,不改数据与眼睛)
  const [rowFilter, setRowFilter] = useState<ReviewRowFilter>('all');

  // v14「显示全部轨道」:一键恢复所有眼睛可见性
  const handleShowAll = useCallback(() => {
    setEyeMap((curr) => {
      const next = { ...curr };
      for (const card of workspace.cards) next[card.planId] = true;
      return next;
    });
  }, [workspace.cards]);

  return (
    <div className={styles.reviewContainer}>
      {/* 导出统一在第 4 步进行；检查页只保留审核数量。 */}
      <header className={styles.reviewHeader}>
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 className="sr-only">批量剪辑 · 统一审片</h2>
          <p className="truncate text-xs text-ink-secondary hidden lg:inline">
            拖动分隔线调整各区大小，双击恢复默认。共用播放头，只播放最上层可见成片。
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {films.some(film => film.formula) && <FormulaPresentationBatchAction key={batchId}
            views={films.flatMap(film => film.arrangement ? [film.arrangement] : [])}
            loading={workspace.cards.some(card => card.formula && card.versionId && arrangements[card.planId]?.outputVersionId !== card.versionId)}
            onEdit={handleMediaEdit} />}
          <div className="text-xs text-ink-secondary flex items-center gap-1">
            <span>已确认</span>
            <strong className="text-sm font-semibold text-ink">{approvedCount}</strong>
            <span>/ {films.length}</span>
          </div>

        </div>
      </header>

      {/* Main 4-zone Workbench */}
      <div
        ref={workbenchRef}
        className={styles.reviewWorkbench}
        style={{
          gridTemplateColumns: `${actualLeft}px minmax(280px, 1fr) ${actualRight}px`,
          gridTemplateRows: `${upperHeight}px minmax(${MIN_TIMELINE}px, 1fr)`,
        }}
      >
        {/* Zone 1: Material Pool Dock (Upper Left) */}
        <div style={{ gridColumn: 1, gridRow: 1 }} className="min-h-0 min-w-0">
          {gapFillView && gapFillGap ? (
            <BatchShotGapFillDock
              key={`${gapFillView.outputVersionId}:${gapFillGap.gapId}:${gapFill?.assetId ?? ''}`}
              initialAssetId={gapFill?.assetId}
              projectId={projectId}
              batchId={batchId}
              view={gapFillView}
              gap={gapFillGap}
              onPlayFrom={bodySec => timelinePlaybackRef.current?.playFrom(bodySec + FINAL_EDIT_INTRO_FRAMES / FPS)}
              onApply={handleMediaEdit}
              onAssetImported={async () => { await refreshFilmArrangement(gapFill!.planId); }}
              onClose={() => setGapFill(null)}
            />
          ) : (
            <BatchReviewPoolDock
              projectId={projectId}
              batchId={batchId}
              selectedPlanId={selectedPlanId}
              poolAssets={poolAssets}
              focusedAssetId={focusedAssetId}
              onSelectFocusedAsset={setFocusedAssetId}
              onPreviewAsset={previewPoolAsset}
              onAssetImported={loadAllArrangements}
              recommendation={poolRecommendation}
            />
          )}
        </div>

        {/* Zone 2: Video Preview Dock (Upper Middle) */}
        <div style={{ gridColumn: 2, gridRow: 1 }} className="min-h-0 min-w-0">
          <BatchReviewPreviewDock
            timelinePlaybackRef={timelinePlaybackRef}
            projectId={projectId}
            batchId={batchId}
            outputPreset={previewFilm?.arrangement?.outputPreset ?? outputPreset}
            previewFilm={previewFilm}
            previewAsset={sourceSession?.asset ?? previewAsset}
            sourceSession={sourceSession}
            onSourceApply={handleMediaEdit}
            packagingEditable={inspectorTab === 'packaging'}
            coverPreviewRequest={coverPreviewRequest}
            onClearPreviewAsset={() => { setPreviewAsset(null); setSourceSession(null); }}
            playhead={playhead}
            poolAssets={poolAssets}
            onToggleReview={handleToggleReview}
            reviewBusy={reviewPending || pendingEdits > 0 || phaseEBusy !== null}
            reviewError={reviewError}
            onRefreshPreview={async () => { if (previewFilm?.planId) await refreshFilmArrangement(previewFilm.planId); }}
            comparison={previewComparison}
            abPreview={abPreview}
          />
        </div>

        {/* Zone 3: Inspector Dock (Right, spanning rows 1 & 2) */}
        <div style={{ gridColumn: 3, gridRow: '1 / 3' }} className="min-h-0 min-w-0">
          <BatchReviewInspectorDock
            onRetryTask={onRetryRender}
            retryBusy={phaseEBusy !== null}
            onJumpToCover={planId => { setSelectedPlanId(planId); setPreviewAsset(null); setSourceSession(null); playhead.seek(-10 / FPS); setCoverPreviewRequest(value => value + 1); }}
            projectId={projectId}
            batchId={batchId}
            outputPreset={activeFilm?.arrangement?.outputPreset ?? outputPreset}
            film={activeFilm}
            selection={selection}
            inspectorTab={inspectorTab}
            coverEditorOpen={coverEditorOpen}
            onOpenCoverEditor={() => {
              setPreviewAsset(null); setSourceSession(null); playhead.seek(-10 / FPS);
              setCoverPreviewRequest(value => value + 1); setCoverEditorOpen(true);
            }}
            onCloseCoverEditor={() => setCoverEditorOpen(false)}
            onTabChange={handleInspectorTabChange}
            matchLineIndex={matchLineIndex}
            onMatchLineChange={(lineIndex) => {
              if (matchDraft) {
                auditionNonceRef.current += 1;
                timelinePlaybackRef.current?.pause?.();
                setSelectedPlanId(matchDraft.planId);
                playhead.seek(matchDraft.savedPlayheadSec);
                setSelection(matchDraft.savedSelection ? { ...matchDraft.savedSelection } : null);
                setMatchDraft(null);
              }
              setMatchNotice(null);
              setMatchLineIndex(lineIndex);
            }}
            matchDraft={matchDraft}
            matchNotice={matchNotice}
            matchBusy={matchBusy}
            matchReturnTab={matchReturnTab}
            onStartMatchAudition={startMatchAudition}
            onSetMatchSide={setMatchSide}
            onReplayMatchAudition={replayMatchAudition}
            onCancelMatchAudition={() => cancelMatchAudition(true, '已取消试听：播放头与选区已恢复，未保存任何修改。')}
            onAdoptMatchCandidate={adoptMatchCandidate}
            onReturnFromMatch={returnFromMatch}
            poolAssets={poolAssets}
            onMediaEdit={handleMediaEdit}
            onRefreshFilm={async (planId) => {
              await refreshFilmArrangement(planId);
            }}
            onMusicLibraryChanged={loadAllArrangements}
          />
        </div>

        {/* Zone 4: Unified Timeline Dock (Bottom, spanning columns 1 & 2) */}
        <div style={{ gridColumn: '1 / 3', gridRow: 2 }} className="min-h-0 min-w-0">
          <BatchReviewTimelineDock
            projectId={projectId}
            batchId={batchId}
            films={films}
            selectedPlanId={selectedPlanId}
            onSelectFilm={handleTimelineSelectFilm}
            selection={selection}
            onSelectTarget={handleTimelineSelectTarget}
            focusedAssetId={focusedAssetId}
            onSelectFocusedAsset={setFocusedAssetId}
            playhead={playhead}
            tool={tool}
            onToolChange={setTool}
            snapEnabled={snapEnabled}
            onToggleSnap={() => setSnapEnabled((s) => !s)}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canUndo={!pendingEdits && undoStack.length > 0}
            canRedo={!pendingEdits && redoStack.length > 0}
            poolAssets={poolAssets}
            onToggleEye={handleToggleEye}
            onTogglePlanSelect={(planId, checked) => onTogglePlan(planId, checked)}
            selectedPlanIds={selectedPlanIds}
            onSelectAll={onSelectAll}
            onReview={(decision) => void handleBatchReview(decision)}
            rowFilter={rowFilter}
            onRowFilterChange={setRowFilter}
            onShowAll={handleShowAll}
            batchControlState={workspace.batch.controlState}
            phaseEBusy={reviewPending || pendingEdits > 0 ? 'review:pending' : phaseEBusy}
            onReallocate={onReallocate}
            onRetryNarration={onRetryNarration}
            onRetryRender={onRetryRender}
            onMediaEdit={handleMediaEdit}
            onRefreshFilm={(planId) => refreshFilmArrangement(planId)}
            onFillGap={(planId, gapId, assetId) => {
              if (matchDraft) {
                auditionNonceRef.current += 1;
                timelinePlaybackRef.current?.pause?.();
                setMatchDraft(null);
                setMatchNotice(null);
              }
              setMatchLineIndex(null);
              openGapFill(planId, gapId, assetId);
            }}
            onOpenGuidanceMarker={openGuidanceMarker}
            shortcutsDialogOpen={shortcutsDialogOpen}
            onShortcutsDialogOpenChange={setShortcutsDialogOpen}
            onOpenSource={(planId, clipId) => {
              const view = arrangements[planId];
              const clip = view?.clips.find(item => item.clipId === clipId);
              const asset = clip && poolAssets.find(item => item.assetId === clip.assetId);
              if (!view || !asset) return;
              if (matchDraft) {
                auditionNonceRef.current += 1;
                timelinePlaybackRef.current?.pause?.();
                setMatchDraft(null);
                setMatchNotice(null);
              }
              setMatchLineIndex(null);
              setSelectedPlanId(planId); setSelection({ planId, kind: 'clip', clipId });
              setGapFill(null);
              setPreviewAsset(null); setSourceSession({ view: structuredClone(view), clipId, asset });
            }}
            onOpenCoverEditor={(planId) => {
              if (matchDraft) {
                auditionNonceRef.current += 1;
                timelinePlaybackRef.current?.pause?.();
                setMatchDraft(null);
                setMatchNotice(null);
              }
              setMatchLineIndex(null);
              setSelectedPlanId(planId);
              setInspectorTab('cover');
              setMatchReturnTab('cover');
              setPreviewAsset(null); setSourceSession(null); playhead.seek(-10 / FPS);
              setCoverPreviewRequest(value => value + 1);
              setCoverEditorOpen(true);
            }}
          />
        </div>

        {/* Left Splitter */}
        <div
          tabIndex={0}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整素材池宽度"
          aria-valuemin={220}
          aria-valuemax={columnsWidth - actualRight - 280}
          aria-valuenow={actualLeft}
          className={`${styles.splitter} ${styles.splitterCol} ${resizing === 'left' ? styles.splitterDragging : ''}`}
          style={{ left: actualLeft + 8, height: upperHeight }}
          onPointerDown={(e) => handleSplitterPointerDown('left', e)}
          onDoubleClick={() => setLeftWidth(null)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); setLeftWidth(clamp(actualLeft - 12, 220, columnsWidth - actualRight - 280)); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); setLeftWidth(clamp(actualLeft + 12, 220, columnsWidth - actualRight - 280)); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setLeftWidth(null); }
          }}
        />

        {/* Right Splitter */}
        <div
          tabIndex={0}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整属性检查器宽度"
          aria-valuemin={280}
          aria-valuemax={columnsWidth - actualLeft - 280}
          aria-valuenow={actualRight}
          className={`${styles.splitter} ${styles.splitterCol} ${resizing === 'right' ? styles.splitterDragging : ''}`}
          style={{ right: actualRight + 8, top: 8, bottom: 8 }}
          onPointerDown={(e) => handleSplitterPointerDown('right', e)}
          onDoubleClick={() => setRightWidth(null)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); setRightWidth(clamp(actualRight + 12, 280, columnsWidth - actualLeft - 280)); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); setRightWidth(clamp(actualRight - 12, 280, columnsWidth - actualLeft - 280)); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setRightWidth(null); }
          }}
        />

        {/* Top Horizontal Splitter */}
        <div
          tabIndex={0}
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整上下区域比例"
          aria-valuemin={Math.round(MIN_UPPER / rowsHeight * 100)}
          aria-valuemax={Math.round((rowsHeight - MIN_TIMELINE) / rowsHeight * 100)}
          aria-valuenow={Math.round(upperHeight / rowsHeight * 100)}
          className={`${styles.splitter} ${styles.splitterRow} ${resizing === 'top' ? styles.splitterDragging : ''}`}
          style={{
            top: upperHeight + 8,
            width: `calc(100% - ${actualRight + 24}px)`,
          }}
          onPointerDown={(e) => handleSplitterPointerDown('top', e)}
          onDoubleClick={() => setUpperHeightPct(DEFAULT_UPPER_PCT)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setUpperHeightPct(clamp(upperHeight - 16, MIN_UPPER, rowsHeight - MIN_TIMELINE) / rowsHeight * 100); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setUpperHeightPct(clamp(upperHeight + 16, MIN_UPPER, rowsHeight - MIN_TIMELINE) / rowsHeight * 100); }
            else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setUpperHeightPct(DEFAULT_UPPER_PCT); }
          }}
        />
      </div>

    </div>
  );
}
