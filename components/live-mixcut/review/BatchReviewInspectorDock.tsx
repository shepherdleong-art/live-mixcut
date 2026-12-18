'use client';
import BatchPackagingEditor from '../BatchPackagingEditor';
import { humanizeBatchWarning } from '../batch-warning-text';
import { FormulaPresentationLocks } from '../formula/FormulaPresentationControls';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import type { OutputPresetId, TextStyle } from '@/lib/media-core/cover-types';
import { defaultTextStyle } from '@/lib/media-core/cover-domain';
import { NARRATION_GAIN_DB_DEFAULT, NARRATION_GAIN_DB_MAX, NARRATION_GAIN_DB_MIN } from '@/lib/media-core/audio-gain';
import type { MusicDuckingConfig } from '@/lib/media-core/music-ducking';
import type { BatchOutputClipEditView, BatchOutputPoolAssetView } from '@/lib/live-mixcut/output-arrangement';
import { VideoPlaybackRateControl } from '@/components/mixcut/VideoPlaybackRateControl';
import { ClipFramingControl } from '@/components/mixcut/ClipFramingControl';
import BatchTextStyleEditor from '../BatchTextStyleEditor';
import BatchCoverDraftPreview from '../BatchCoverDraftPreview';
import BatchCoverEditorDrawer, { type BatchCoverEditorDraft } from '../BatchCoverEditorDrawer';
import BatchCoverRecommendations from '../BatchCoverRecommendations';
import BatchReviewMatchPanel from './BatchReviewMatchPanel';
import type { InspectorTab, ReviewReturnInspectorTab, SelectionTarget, UnifiedFilmState } from './types';
import type { MatchDraft, MatchSide } from './review-ui-state';
import type { ReviewGuidanceCandidate } from '@/lib/live-mixcut/formula/review-guidance';
import type { FormulaReviewMark } from '@/lib/live-mixcut/formula/selection-summary';
import type { FormulaGenerationHistoryEntry, FormulaOutputVersionSummary } from '@/lib/live-mixcut/formula/output-versions';
import { BGM_ACCEPT_EXTENSIONS, rescanBgmLibraryTracks, uploadBgmLibraryFiles } from '@/lib/live-mixcut/bgm-library-client';
import styles from './batch-unified-review.module.css';

export interface BatchReviewInspectorDockProps {
  projectId: string;
  batchId: string;
  outputPreset: OutputPresetId;
  film: UnifiedFilmState | null;
  selection: SelectionTarget | null;
  inspectorTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  poolAssets: BatchOutputPoolAssetView[];
  onMediaEdit: (planId: string, edit: Record<string, unknown>) => Promise<boolean>;
  onJumpToCover: (planId: string) => void;
  onRefreshFilm: (planId: string) => Promise<void>;
  onMusicLibraryChanged?: () => Promise<void>;
  onRetryTask: (taskId: string) => void;
  retryBusy: boolean;
  coverEditorOpen: boolean;
  onOpenCoverEditor: () => void;
  onCloseCoverEditor: () => void;
  /** 第六入口「配镜核对」：只读核对与 A/B 同声预演；草稿由工作台统一持有并在过期时停播。 */
  matchLineIndex: number | null;
  onMatchLineChange: (lineIndex: number) => void;
  matchDraft: MatchDraft | null;
  matchNotice: string | null;
  matchBusy: boolean;
  matchReturnTab: ReviewReturnInspectorTab;
  onStartMatchAudition: (lineIndex: number, candidate: ReviewGuidanceCandidate) => void;
  onSetMatchSide: (side: MatchSide) => void;
  onReplayMatchAudition: () => void;
  onCancelMatchAudition: () => void;
  onAdoptMatchCandidate: (lineIndex: number, candidate: ReviewGuidanceCandidate) => void | Promise<unknown>;
  onReturnFromMatch: () => void;
}

export default function BatchReviewInspectorDock({
  projectId,
  batchId,
  outputPreset,
  film,
  selection,
  inspectorTab,
  onTabChange,
  poolAssets,
  onMediaEdit,
  onRefreshFilm,
  onMusicLibraryChanged,
  onRetryTask,
  retryBusy,
  onJumpToCover,
  coverEditorOpen,
  onOpenCoverEditor,
  onCloseCoverEditor,
  matchLineIndex,
  onMatchLineChange,
  matchDraft,
  matchNotice,
  matchBusy,
  matchReturnTab,
  onStartMatchAudition,
  onSetMatchSide,
  onReplayMatchAudition,
  onCancelMatchAudition,
  onAdoptMatchCandidate,
  onReturnFromMatch,
}: BatchReviewInspectorDockProps) {
  const arrangement = film?.arrangement;
  const planId = film?.planId;

  // 「恢复这一行」：恢复后这条成片会出新版本，旧标记先在本页隐藏，等工作台刷新。
  const [restoringLine, setRestoringLine] = useState<number | null>(null);
  const [restoredLine, setRestoredLine] = useState<number | null>(null);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [restoreError, setRestoreError] = useState('');
  const [prevRestorePlanId, setPrevRestorePlanId] = useState<string | null>(null);
  // 版本历史：改稿后再次生成会得到新版本；这里只读列出，供逐句核对新旧两版。
  const [versions, setVersions] = useState<FormulaOutputVersionSummary[]>([]);
  const [generations, setGenerations] = useState<FormulaGenerationHistoryEntry[]>([]);
  const [versionError, setVersionError] = useState('');
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  if ((planId ?? null) !== prevRestorePlanId) {
    setPrevRestorePlanId(planId ?? null);
    setRestoringLine(null);
    setRestoredLine(null);
    setRestoreMessage('');
    setRestoreError('');
  }
  const visibleMarks = (film?.formula?.reviewMarks ?? []).filter(mark =>
    !(mark.kind === 'skipped-line' && mark.lineIndex !== undefined && mark.lineIndex === restoredLine));

  useEffect(() => {
    if (!planId || !arrangement?.outputVersionId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/output-versions`
        + `?projectId=${encodeURIComponent(projectId)}&planId=${encodeURIComponent(planId)}`,
      { cache: 'no-store', signal: controller.signal })
        .then(async response => {
          const body = await response.json() as FormulaOutputVersionSummary[] | { message?: string };
          if (!response.ok) throw new Error((body as { message?: string }).message || '无法读取版本');
          if (!controller.signal.aborted) {
            setVersions(body as FormulaOutputVersionSummary[]);
            setVersionError('');
          }
        })
        .catch(err => { if (!controller.signal.aborted) setVersionError(err instanceof Error ? err.message : '无法读取版本'); });
      // 同一脚本改稿后再生成属于新的批次输入版本；单独取历次生成，供分别核对新旧两版。
      void fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/output-versions`
        + `?projectId=${encodeURIComponent(projectId)}&planId=${encodeURIComponent(planId)}&history=1`,
      { cache: 'no-store', signal: controller.signal })
        .then(async response => {
          const body = await response.json() as FormulaGenerationHistoryEntry[] | { message?: string };
          if (!response.ok) throw new Error((body as { message?: string }).message || '无法读取历次生成');
          if (!controller.signal.aborted) setGenerations(body as FormulaGenerationHistoryEntry[]);
        })
        .catch(() => { /* 历史失败不挡当前版本的核对 */ });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [planId, arrangement?.outputVersionId, batchId, projectId]);
  const shownVersion = versions.find(version => version.id === (selectedVersionId ?? arrangement?.outputVersionId)) ?? null;

  const handleRestoreLine = async (mark: FormulaReviewMark) => {
    if (!planId || mark.lineIndex === undefined || !arrangement?.outputVersionId) return;
    setRestoringLine(mark.lineIndex);
    setRestoreError('');
    setRestoreMessage('');
    try {
      const response = await fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/outputs/`
        + `${encodeURIComponent(planId)}/restore-line?projectId=${encodeURIComponent(projectId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lineIndex: mark.lineIndex, expectedOutputVersionId: arrangement.outputVersionId }),
      });
      const data = await response.json().catch(() => ({})) as { status?: string; message?: string };
      if (!response.ok) throw new Error(data.message || '恢复这一行失败');
      setRestoredLine(mark.lineIndex);
      setRestoreMessage(data.status === 'already_restored' ? '这一行已经恢复过，正在重新排时间。'
        : '已恢复这一行，正在补配音并重新排时间；完成后会回到待审。');
      await onRefreshFilm(planId);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : '恢复这一行失败');
    } finally {
      setRestoringLine(null);
    }
  };

  // Selected Clip
  const selectedClip = (arrangement?.clips && selection?.clipId)
    ? (arrangement.clips.find((c) => c.clipId === selection.clipId) ?? null)
    : null;

  // Selected Subtitle Cue
  const selectedCue = (arrangement?.subtitleCues && selection?.cueId)
    ? (arrangement.subtitleCues.find((c) => c.id === selection.cueId) ?? null)
    : null;

  const [prevCueId, setPrevCueId] = useState<string | null>(null);
  const [cueTextDraft, setCueTextDraft] = useState('');
  if (selectedCue && selectedCue.id !== prevCueId) {
    setPrevCueId(selectedCue.id);
    setCueTextDraft(selectedCue.text);
  }

  // Subtitle Style draft
  const defaultStyle = useMemo(
    () => defaultTextStyle('subtitle', outputPreset === '16x9' ? 1920 : 1080),
    [outputPreset]
  );
  const [prevSubPlanId, setPrevSubPlanId] = useState<string | null>(null);
  const [subtitleStyleDraft, setSubtitleStyleDraft] = useState<TextStyle | null>(null);
  if ((planId ?? null) !== prevSubPlanId) {
    setPrevSubPlanId(planId ?? null);
    setSubtitleStyleDraft(arrangement?.subtitleStyleOverride ? arrangement.subtitleStyle : null);
  }

  const effectiveSubtitleStyle = subtitleStyleDraft ?? arrangement?.subtitleStyle ?? defaultStyle;
  const subtitleStyleChanged =
    JSON.stringify(effectiveSubtitleStyle) !== JSON.stringify(arrangement?.subtitleStyle ?? defaultStyle);
  const canResetSubtitleStyle = !!arrangement?.subtitleStyleOverride;

  // Cover Drawer state
  const poolAssetsById = useMemo(() => new Map(poolAssets.map((a) => [a.assetId, a])), [poolAssets]);
  const coverAsset = arrangement?.coverAssetId ? (poolAssetsById.get(arrangement.coverAssetId) ?? null) : null;
  // 推荐只把候选带入既有封面精调草稿；人工当前封面仍由 arrangement 决定，未应用前不改。
  const [coverEditorSeed, setCoverEditorSeed] = useState<{ assetId: string; timeUs: number } | null>(null);
  const [prevCoverSeedPlanId, setPrevCoverSeedPlanId] = useState<string | null>(null);
  if ((planId ?? null) !== prevCoverSeedPlanId) {
    setPrevCoverSeedPlanId(planId ?? null);
    setCoverEditorSeed(null);
  }

  // 实拍原声与配音分别调节，避免两类声音被迫使用同一增益。
  const sourceClips = arrangement?.audioPlan?.clips.filter(clip => clip.kind === 'source') ?? [];
  const sourceGainDb = sourceClips[0]?.gainDb ?? NARRATION_GAIN_DB_DEFAULT;
  const sourceGainKey = JSON.stringify([planId ?? null, arrangement?.outputVersionId, sourceGainDb]);
  const [prevSourceGainKey, setPrevSourceGainKey] = useState<string | null>(null);
  const [sourceGainDraft, setSourceGainDraft] = useState(NARRATION_GAIN_DB_DEFAULT);
  if (sourceGainKey !== prevSourceGainKey) {
    setPrevSourceGainKey(sourceGainKey);
    setSourceGainDraft(sourceGainDb);
  }
  const sourceGainChanged = sourceGainDraft !== sourceGainDb;

  // Narration Gain Draft：同一条成片重新进入/刷新或导出后版本更新时也要回读已保存的配音增益，
  // 只在计划号变化时同步会把旧草稿（或 0）带回来，下一次应用会覆盖手工值。
  const narrationGainDb = arrangement?.narration?.gainDb ?? NARRATION_GAIN_DB_DEFAULT;
  const narrationGainKey = JSON.stringify([planId ?? null, arrangement?.outputVersionId ?? null, narrationGainDb]);
  const [prevNarrationGainKey, setPrevNarrationGainKey] = useState<string | null>(null);
  const [narrationGainDraft, setNarrationGainDraft] = useState(NARRATION_GAIN_DB_DEFAULT);
  if (narrationGainKey !== prevNarrationGainKey) {
    setPrevNarrationGainKey(narrationGainKey);
    setNarrationGainDraft(narrationGainDb);
  }
  const narrationGainChanged = narrationGainDraft !== narrationGainDb;

  // BGM draft
  const [musicSaving, setMusicSaving] = useState(false);
  const [musicLibraryBusy, setMusicLibraryBusy] = useState(false);
  const [musicLibraryMessage, setMusicLibraryMessage] = useState('');
  const [musicLibraryError, setMusicLibraryError] = useState('');
  const [musicFilter, setMusicFilter] = useState('');
  const musicFileInputRef = useRef<HTMLInputElement | null>(null);
  const [prevMusicKey, setPrevMusicKey] = useState<string | null>(null);
  const musicKey = JSON.stringify([planId ?? null, arrangement?.outputVersionId, arrangement?.music]);
  const [musicDraft, setMusicDraft] = useState<{ trackId: string | null; gainDb: number; fadeInSec: number; fadeOutSec: number; ducking?: MusicDuckingConfig }>({
    trackId: null as string | null,
    gainDb: -8,
    fadeInSec: 1,
    fadeOutSec: 1.5,
  });
  if (musicKey !== prevMusicKey) {
    setPrevMusicKey(musicKey);
    if (arrangement?.music) {
      setMusicDraft({
        trackId: arrangement.music.trackId ?? null,
        gainDb: arrangement.music.gainDb ?? -8,
        fadeInSec: arrangement.music.fadeInSec ?? 1,
        fadeOutSec: arrangement.music.fadeOutSec ?? 1.5,
        ...(arrangement.music.ducking ? { ducking: { ...arrangement.music.ducking } } : {}),
      });
    }
  }

  const musicDefaults: BatchOutputClipEditView['batchMusicDefaults'] = arrangement?.batchMusicDefaults ?? { gainDb: -8, fadeInSec: 1, fadeOutSec: 1.5 };
  const savedMusicDraft = arrangement?.music ? {
    trackId: arrangement.music.trackId,
    gainDb: arrangement.music.gainDb,
    fadeInSec: arrangement.music.fadeInSec,
    fadeOutSec: arrangement.music.fadeOutSec,
    ...(arrangement.music.ducking ? { ducking: arrangement.music.ducking } : {}),
  } : musicDefaults;
  const musicDraftChanged = JSON.stringify(musicDraft) !== JSON.stringify(savedMusicDraft);
  const musicParamsMatchDefaults = musicDraft.gainDb === musicDefaults.gainDb
    && musicDraft.fadeInSec === musicDefaults.fadeInSec && musicDraft.fadeOutSec === musicDefaults.fadeOutSec
    && JSON.stringify(musicDraft.ducking) === JSON.stringify(musicDefaults.ducking);

  // Audio audition
  const [auditioning, setAuditioning] = useState(false);
  const [auditionError, setAuditionError] = useState('');
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);

  const refreshMusicLibrary = async () => {
    if (onMusicLibraryChanged) await onMusicLibraryChanged();
    else if (planId) await onRefreshFilm(planId);
  };

  const handleImportMusic = async (files: File[]) => {
    if (!files.length || musicLibraryBusy) return;
    setMusicLibraryBusy(true);
    setMusicLibraryMessage('');
    setMusicLibraryError('');
    try {
      const result = await uploadBgmLibraryFiles(files);
      await refreshMusicLibrary();
      if (!musicDraft.trackId && result.firstSuccessfulTrackId) {
        setMusicDraft((current) => ({ ...current, trackId: result.firstSuccessfulTrackId }));
      }
      setMusicLibraryMessage(
        `已导入 ${result.imported.length} 首，复用 ${result.reused.length} 首（曲库共 ${result.tracks.length} 首）。`,
      );
      if (result.errors.length) {
        setMusicLibraryError(result.errors.map((item) => `${item.filename}：${item.message}`).join('\n'));
      }
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : '音乐导入未完成，请重试。');
    } finally {
      setMusicLibraryBusy(false);
    }
  };

  const handleRescanMusic = async () => {
    if (musicLibraryBusy) return;
    setMusicLibraryBusy(true);
    setMusicLibraryMessage('');
    setMusicLibraryError('');
    try {
      const nextTracks = await rescanBgmLibraryTracks();
      await refreshMusicLibrary();
      setMusicLibraryMessage(`曲库已刷新，共 ${nextTracks.length} 首。`);
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : '曲库扫描失败，请重试。');
    } finally {
      setMusicLibraryBusy(false);
    }
  };

  const toggleAudition = (trackId: string) => {
    if (auditioning) {
      auditionAudioRef.current?.pause();
      setAuditioning(false);
    } else {
      if (!auditionAudioRef.current) auditionAudioRef.current = new Audio();
      const saved = arrangement?.formulaPreview && arrangement.music.trackId === trackId;
      const url = saved ? arrangement.formulaPreview?.music?.fileUrl : `/api/final-edit-bgm/${encodeURIComponent(trackId)}/file`;
      if (!url) { setAuditionError('音乐来源无法读取，请重新选择。'); return; }
      setAuditionError('');
      auditionAudioRef.current.src = url;
      auditionAudioRef.current.play().catch(() => { setAuditionError('音乐试听失败，请检查文件或重新选曲。'); setAuditioning(false); });
      auditionAudioRef.current.onended = () => setAuditioning(false);
      setAuditioning(true);
    }
  };

  useEffect(() => {
    return () => {
      auditionAudioRef.current?.pause();
      auditionAudioRef.current = null;
    };
  }, []);

  if (!film) {
    return (
      <aside className={`${styles.dock} h-full`} aria-label="成片属性">
        <div className={styles.dockHead}>
          <div className="min-w-0">
            <h3 className="truncate text-xs font-semibold text-ink">成片属性</h3>
          </div>
        </div>
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-tertiary">
          请在下方时间轴选择一条已就绪成片
        </div>
      </aside>
    );
  }

  if (!arrangement) {
    return (
      <aside className={`${styles.dock} h-full`} aria-label="成片属性">
        <div className={styles.dockHead}>
          <div className="min-w-0">
            <h3 className="truncate text-xs font-semibold text-ink">
              成片 {String(film.seq).padStart(2, '0')} · {film.scriptTitle || '未命名脚本'}
            </h3>
            <p className="text-[10px] text-ink-tertiary">这条成片还没有可编辑的画面、字幕和声音</p>
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-3 overflow-auto p-4 text-sm text-ink-secondary">
          <p>{film.reviewable ? '正在读取成片编辑数据…' : film.blockers.length
            ? '制作受阻，时间轴尚未生成。处理以下问题后才能自动排入素材。'
            : '正在准备画面和声音，完成后自动生成时间轴。'}</p>
          {film.blockers.map((message, index) => <p key={index} role="alert" className="text-fail">{message}</p>)}
          {film.formula?.retryTaskId && <button type="button" className="btn-secondary" disabled={retryBusy}
            onClick={() => onRetryTask(film.formula!.retryTaskId!)}>重试此步骤</button>}
          {film.blockers.length > 0 && <p className="text-xs">需要调整素材、脚本或配音时，请回「脚本与口播」点「修改输入」。</p>}
        </div>
      </aside>
    );
  }

  return (
    <aside className={`${styles.dock} h-full`} aria-label="成片属性">
      <div className={styles.dockHead}>
        <div className="min-w-0">
          <h3 className="truncate text-xs font-semibold text-ink">
            成片 {String(film.seq).padStart(2, '0')} · {film.scriptTitle || '未命名脚本'}
          </h3>
          <p className="text-[10px] text-ink-tertiary">修改只作用于当前成片</p>
        </div>
      </div>

      <div className={styles.inspectorTabs}>
        <button type="button" className={`${styles.inspectorTabBtn} ${inspectorTab === 'packaging' ? styles.inspectorTabActive : ''}`} onClick={() => onTabChange('packaging')}>包装</button>
        <button
          type="button"
          className={`${styles.inspectorTabBtn} ${inspectorTab === 'subtitle' ? styles.inspectorTabActive : ''}`}
          onClick={() => onTabChange('subtitle')}
        >
          字幕
        </button>
        <button
          type="button"
          className={`${styles.inspectorTabBtn} ${inspectorTab === 'picture' ? styles.inspectorTabActive : ''}`}
          onClick={() => onTabChange('picture')}
        >
          画面
        </button>
        <button
          type="button"
          className={`${styles.inspectorTabBtn} ${inspectorTab === 'cover' ? styles.inspectorTabActive : ''}`}
          onClick={() => { setCoverEditorSeed(null); onTabChange('cover'); onOpenCoverEditor(); }}
        >
          封面
        </button>
        <button
          type="button"
          className={`${styles.inspectorTabBtn} ${inspectorTab === 'audio' ? styles.inspectorTabActive : ''}`}
          onClick={() => onTabChange('audio')}
        >
          配音BGM
        </button>
        <button
          type="button"
          className={`${styles.inspectorTabBtn} ${inspectorTab === 'match' ? styles.inspectorTabActive : ''}`}
          data-testid="inspector-tab-match"
          title="配镜核对（仅主动打开或点击问题标记时进入；不丢其它页签草稿）"
          onClick={() => onTabChange('match')}
        >
          配镜核对
        </button>
      </div>

      <div className={styles.inspectorScroll}>
        {generations.length > 1 && <details className="mb-3 rounded-lg border border-hairline p-2 text-xs text-ink-secondary"
          data-testid="generation-history">
          <summary className="cursor-pointer font-medium text-ink">
            历次生成（{generations.length}）· 改稿后再生成会各留一版
          </summary>
          <ul className="mt-2 space-y-1">
            {generations.map(entry => <li key={`${entry.batchVersionId}:${entry.planId}`}
              className={`rounded border p-2 ${entry.current ? 'border-accent bg-accent/5' : 'border-hairline bg-surface'}`}>
              <p className="text-ink">第 {entry.batchVersionNumber} 次输入版本
                {entry.current ? '（当前）' : ''} · 脚本 {entry.scriptNumber} 第 {entry.copyIndex} 份</p>
              <p className="mt-1">镜头：{entry.clips.map(clip => clip.formulaSourceId
                ?? clip.assetId.slice(0, 8)).join(' → ') || '尚未生成画面'}</p>
              {entry.subtitleCues.length > 0 && <p className="mt-1 text-ink-secondary">
                文案：{entry.subtitleCues.map(cue => cue.text).join(' / ')}
              </p>}
              {!entry.current && <p className="mt-1 text-ink-tertiary">旧版保留；切到那一版可对照修改前的画面和文案。</p>}
            </li>)}
          </ul>
        </details>}
        {(versions.length > 0 || versionError) && <details className="mb-3 rounded-lg border border-hairline p-2 text-xs text-ink-secondary"
          data-testid="output-version-history">
          <summary className="cursor-pointer font-medium text-ink">
            生成版本（{versions.length}）
            {versions.length > 1 ? ' · 可分别核对前后两版' : ''}
          </summary>
          {versionError ? <p role="alert" className="mt-2 text-fail">{versionError}</p> : <>
            <ul className="mt-2 space-y-1">
              {versions.map(version => <li key={version.id}>
                <button type="button" onClick={() => setSelectedVersionId(version.id)}
                  aria-pressed={(selectedVersionId ?? arrangement.outputVersionId) === version.id}
                  className={`w-full rounded border px-2 py-1 text-left ${(selectedVersionId ?? arrangement.outputVersionId) === version.id
                    ? 'border-accent bg-accent/5 text-ink' : 'border-hairline bg-surface text-ink-secondary'}`}>
                  第 {version.versionNumber} 版{version.current ? '（当前）' : ''} · {version.clips.length} 段画面
                  · {new Date(version.createdAt).toLocaleString('zh-CN')}
                </button>
              </li>)}
            </ul>
            {shownVersion && <div className="mt-2 space-y-1 rounded bg-surface-subtle p-2" data-testid="output-version-detail">
              <p className="text-ink">{shownVersion.message}</p>
              <p>镜头顺序：{shownVersion.clips.map(clip => clip.assetId.slice(0, 6)).join(' → ') || '无'}</p>
              {shownVersion.subtitleCues.length > 0 && <div>
                <p className="text-ink">这一版文案（按字幕位置）：</p>
                <ul className="mt-1 space-y-0.5">
                  {shownVersion.subtitleCues.map(cue => <li key={cue.id}
                    className="cursor-pointer text-ink-secondary underline-offset-2 hover:underline"
                    title={`${(cue.startUs / 1_000_000).toFixed(2)}–${(cue.endUs / 1_000_000).toFixed(2)} 秒`}>
                    {cue.text}
                  </li>)}
                </ul>
              </div>}
              {!shownVersion.current && <p className="text-warn">
                这是旧版；播放和逐句核对仍以当前时间轴为准。旧版画面和文案保留，可对照修改前后的差异。
              </p>}
            </div>}
          </>}
        </details>}
        {!!film?.formula?.reviewMarks?.length && <details open className="mb-3 rounded-lg border border-warn/40 bg-warn/5 p-2 text-xs text-ink-secondary" data-testid="formula-review-marks">
          <summary className="cursor-pointer font-medium text-ink">AI 改过的地方（{visibleMarks.length}）</summary>
          <ul className="mt-2 space-y-1">
            {visibleMarks.map((mark, index) => <li key={index} className="text-warn" data-mark-kind={mark.kind}>
              <span>{mark.message}</span>
              {mark.restorable && mark.lineIndex !== undefined && <button type="button"
                className="ml-2 rounded border border-hairline bg-surface px-1.5 py-0.5 text-ink-secondary hover:text-ink disabled:opacity-50"
                disabled={restoringLine !== null} onClick={() => void handleRestoreLine(mark)}>
                {restoringLine === mark.lineIndex ? '正在恢复…' : '恢复这一行'}
              </button>}
            </li>)}
          </ul>
          {(restoreMessage || restoreError) && <p className={`mt-2 ${restoreError ? 'text-fail' : 'text-ink-secondary'}`}>{restoreError || restoreMessage}</p>}
        </details>}
        {!!arrangement.reviewContext?.issues.length && <details className="mb-3 rounded-lg border border-line p-2 text-xs text-ink-secondary" data-testid="batch-review-issues">
          <summary className="cursor-pointer font-medium text-ink">本次确认包含的提醒（{arrangement.reviewContext.issues.length}）</summary>
          <ul className="mt-2 space-y-2">
            {arrangement.reviewContext.issues.map((issue, index) => <li key={index}
              data-issue-kind={issue.kind} data-self-check-tone={issue.tone ?? undefined}>
              <p className={issue.kind === 'blocker' || issue.kind === 'audio'
                || (issue.kind === 'self_check' && issue.tone === 'red') ? 'text-fail' : 'text-warn'}>{humanizeBatchWarning(issue.message)}</p>
              {issue.details?.map((detail, detailIndex) => <p key={detailIndex} className="mt-1">{detail}</p>)}
            </li>)}
          </ul>
        </details>}
        {/* 第六入口：配镜核对（只读依据 + A/B 临时预演；手动编辑照常可用） */}
        {inspectorTab === 'match' && (
          <BatchReviewMatchPanel
            film={film}
            selection={selection}
            explicitLineIndex={matchLineIndex}
            onSelectLine={onMatchLineChange}
            matchDraft={matchDraft}
            notice={matchNotice}
            busy={matchBusy}
            returnTab={matchReturnTab}
            onReturnTab={onReturnFromMatch}
            onStartAudition={onStartMatchAudition}
            onSetSide={onSetMatchSide}
            onReplay={onReplayMatchAudition}
            onCancelAudition={onCancelMatchAudition}
            onAdopt={onAdoptMatchCandidate}
          />
        )}
        {(inspectorTab === 'packaging' || inspectorTab === 'cover') && <FormulaPresentationLocks
          key={`locks:${film.planId}:${arrangement.outputVersionId}`} view={arrangement} onEdit={onMediaEdit} />}
        {inspectorTab === 'packaging' && <BatchPackagingEditor key={`editor:${film.planId}:${arrangement.outputVersionId}`} view={arrangement} onJumpToCover={() => onJumpToCover(film.planId)}
          onSave={(config, reextract) => onMediaEdit(film.planId, { type: 'set_packaging', config, reextract, expectedEditRevision: arrangement.editRevision, expectedOutputVersionId: arrangement.outputVersionId })} />}
        {/* TAB 1: 字幕 */}
        {inspectorTab === 'subtitle' && (
          <div className="space-y-4">
            {selectedCue && (
              <div className="rounded-xl bg-surface-subtle p-3 space-y-2 border border-hairline">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-ink">当前字幕文字</span>
                  <span className="text-[10px] tabular-nums text-ink-tertiary">
                    {(selectedCue.startUs / 1e6).toFixed(1)}s – {(selectedCue.endUs / 1e6).toFixed(1)}s
                  </span>
                </div>
                <textarea
                  className="w-full rounded-lg border border-hairline bg-surface p-2 text-xs leading-relaxed text-ink focus:outline-none focus:ring-1 focus:ring-accent"
                  rows={2}
                  value={cueTextDraft}
                  onChange={(e) => setCueTextDraft(e.target.value)}
                  onBlur={() => {
                    if (cueTextDraft !== selectedCue.text) {
                      void onMediaEdit(film.planId, {
                        type: 'set_subtitle_cue_text',
                        cueId: selectedCue.id,
                        text: cueTextDraft,
                      }).then(() => onRefreshFilm(film.planId));
                    }
                  }}
                />
                <p className="text-[10px] text-ink-tertiary">改字幕文字不改口播音频。</p>
              </div>
            )}

            <div className="rounded-xl bg-surface-subtle p-3 space-y-3 border border-hairline">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">字幕样式</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] ${arrangement.subtitleStyleOverride ? 'bg-warn/15 text-warn' : 'bg-ok/10 text-ok'}`}>
                  {arrangement.subtitleStyleOverride ? '本片覆盖' : '批次默认'}
                </span>
              </div>

              <BatchTextStyleEditor
                label="字幕样式"
                value={effectiveSubtitleStyle}
                outputWidth={outputPreset === '16x9' ? 1920 : 1080}
                onChange={setSubtitleStyleDraft}
              />

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-hairline">
                <button
                  type="button"
                  className="btn-secondary h-7 px-2.5 text-xs"
                  disabled={!canResetSubtitleStyle}
                  onClick={() => {
                    void onMediaEdit(film.planId, { type: 'set_subtitle_style', style: null }).then(() => {
                      setSubtitleStyleDraft(null);
                      onRefreshFilm(film.planId);
                    });
                  }}
                >
                  恢复批次默认
                </button>
                <button
                  type="button"
                  className="btn-primary h-7 px-2.5 text-xs"
                  disabled={!subtitleStyleChanged}
                  onClick={() => {
                    void onMediaEdit(film.planId, {
                      type: 'set_subtitle_style',
                      style: effectiveSubtitleStyle,
                    }).then(() => onRefreshFilm(film.planId));
                  }}
                >
                  应用字幕样式
                </button>
              </div>

              {arrangement.subtitleOverride && (
                <button
                  type="button"
                  className="btn-secondary h-7 w-full text-xs"
                  onClick={() => {
                    void onMediaEdit(film.planId, { type: 'restore_automatic_subtitles' }).then(() =>
                      onRefreshFilm(film.planId)
                    );
                  }}
                >
                  恢复自动字幕
                </button>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: 画面 */}
        {inspectorTab === 'picture' && (
          <div className="space-y-4">
            {selectedClip ? (
              <>
                <VideoPlaybackRateControl
                  key={`speed:${selectedClip.clipId}`}
                  value={selectedClip.playbackRate ?? 1}
                  disabled={false}
                  onCommit={async (playbackRate) => {
                    const ok = await onMediaEdit(film.planId, {
                      type: 'set_clip_playback_rate',
                      clipId: selectedClip.clipId,
                      playbackRate,
                    });
                    if (ok) await onRefreshFilm(film.planId);
                    return ok;
                  }}
                />

                <ClipFramingControl
                  key={`framing:${selectedClip.clipId}`}
                  clip={{ framing: selectedClip.framing ?? { scale: 1, offsetX: 0, offsetY: 0 } }}
                  disabled={false}
                  onPreview={() => {}}
                  onCommit={(framing) => {
                    void onMediaEdit(film.planId, {
                      type: 'set_clip_framing',
                      clipId: selectedClip.clipId,
                      framing,
                    }).then(() => onRefreshFilm(film.planId));
                  }}
                />
              </>
            ) : (
              <div className="rounded-xl bg-surface-subtle p-6 text-center text-xs text-ink-tertiary">
                请在时间轴点击一个视频片段来调节其倍速与画面构图
              </div>
            )}
          </div>
        )}

        {/* TAB 3: 封面 */}
        {inspectorTab === 'cover' && (
          <div className="rounded-xl bg-surface-subtle p-3 space-y-3 border border-hairline">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">视频封面设置</span>
              <span className="text-[10px] text-ink-tertiary">点击精调</span>
            </div>

            <div className="flex items-center gap-3">
              <div className="w-20 shrink-0">
                <BatchCoverDraftPreview
                  asset={coverAsset}
                  timeUs={arrangement.coverTimeUs}
                  title={arrangement.packaging?.enabled ? null : arrangement.coverTitle}
                  framing={arrangement.coverFraming}
                  outputPreset={outputPreset}
                />
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate text-xs font-medium text-ink" title={coverAsset?.displayName}>
                  {coverAsset?.displayName || '尚未选择封面素材'}
                </p>
                <p className="text-[10px] text-ink-tertiary">
                  {coverAsset ? `截帧 ${(arrangement.coverTimeUs / 1e6).toFixed(2)}s` : '选择视频片段作为封面'}
                </p>
                <button
                  type="button"
                  className="btn-secondary mt-1 inline-flex h-7 items-center gap-1 px-2.5 text-xs text-accent"
                  onClick={() => { setCoverEditorSeed(null); onOpenCoverEditor(); }}
                >
                  <span>封面精调</span>
                  <Icon name="chevron-right" size={11} />
                </button>
              </div>
            </div>

            <BatchCoverRecommendations
              recommendations={arrangement.coverRecommendations}
              currentAssetId={arrangement.coverAssetId}
              currentTimeUs={arrangement.coverTimeUs}
              disabled={!arrangement.editable}
              onChoose={(choice) => {
                setCoverEditorSeed(choice);
                onOpenCoverEditor();
              }}
            />

            <BatchCoverEditorDrawer
              key={film.planId}
              active={coverEditorOpen}
              assets={poolAssets}
              initialAssetId={coverEditorSeed?.assetId ?? arrangement.coverAssetId}
              initialTimeUs={coverEditorSeed?.timeUs ?? arrangement.coverTimeUs}
              title={arrangement.coverTitle}
              scriptCoverTitle={arrangement.scriptCoverTitle}
              framing={arrangement.coverFraming}
              outputPreset={outputPreset}
              recommendations={arrangement.coverRecommendations}
              packaging={arrangement.packaging}
              packagingPreviewUrl={`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(film.planId)}/packaging-preview?projectId=${encodeURIComponent(projectId)}`}
              version={arrangement.outputVersionId ? { editRevision: arrangement.editRevision, outputVersionId: arrangement.outputVersionId } : undefined}
              busy={!arrangement.editable}
              onClose={() => { setCoverEditorSeed(null); onCloseCoverEditor(); }}
              onApply={async (draft: BatchCoverEditorDraft) => {
                const ok = await onMediaEdit(film.planId, {
                  type: 'set_cover',
                  assetId: draft.assetId,
                  timeUs: draft.timeUs,
                  framing: draft.framing,
                  title: !draft.packaging?.enabled || draft.titleEdited ? draft.title : undefined,
                  packaging: draft.packaging,
                  expectedEditRevision: draft.expectedEditRevision,
                  expectedOutputVersionId: draft.expectedOutputVersionId,
                });
                if (ok) await onRefreshFilm(film.planId);
                return ok;
              }}
            />
          </div>
        )}

        {/* TAB 4: 配音与 BGM */}
        {inspectorTab === 'audio' && (
          <div className="space-y-4">
            {sourceClips.length > 0 && <div className="rounded-xl bg-surface-subtle p-3 space-y-2 border border-hairline">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">实拍原声音量</span>
                <span className="text-[10px] tabular-nums text-ink-secondary">{sourceGainDraft.toFixed(0)} dB</span>
              </div>
              <p className="text-[10px] text-ink-tertiary">只调整当前成片的实拍原声响度，不影响配音。</p>
              <input
                type="range"
                aria-label="实拍原声音量"
                min={NARRATION_GAIN_DB_MIN}
                max={NARRATION_GAIN_DB_MAX}
                step={1}
                value={sourceGainDraft}
                onChange={(e) => setSourceGainDraft(Number(e.target.value))}
                className="w-full accent-accent"
              />
              <div className="flex items-center justify-end gap-2 pt-1">
                <button type="button" className="btn-secondary h-7 px-2 text-xs" disabled={!sourceGainChanged}
                  onClick={() => setSourceGainDraft(NARRATION_GAIN_DB_DEFAULT)}>恢复默认</button>
                <button type="button" className="btn-primary h-7 px-2 text-xs" aria-label="应用原声音量" disabled={!sourceGainChanged}
                  onClick={() => {
                    void onMediaEdit(film.planId, { type: 'set_source_gain', gainDb: sourceGainDraft }).then(() => onRefreshFilm(film.planId));
                  }}>应用音量</button>
              </div>
            </div>}

            {/* 配音音量 */}
            <div className="rounded-xl bg-surface-subtle p-3 space-y-2 border border-hairline">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">配音音量</span>
                <span className="text-[10px] tabular-nums text-ink-secondary">{narrationGainDraft.toFixed(0)} dB</span>
              </div>
              <p className="text-[10px] text-ink-tertiary">只调整当前成片的配音响度，不影响实拍原声。</p>
              <input
                type="range"
                aria-label="配音音量"
                min={NARRATION_GAIN_DB_MIN}
                max={NARRATION_GAIN_DB_MAX}
                step={1}
                value={narrationGainDraft}
                onChange={(e) => setNarrationGainDraft(Number(e.target.value))}
                className="w-full accent-accent"
              />
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  className="btn-secondary h-7 px-2 text-xs"
                  disabled={!narrationGainChanged}
                  onClick={() => setNarrationGainDraft(NARRATION_GAIN_DB_DEFAULT)}
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  className="btn-primary h-7 px-2 text-xs"
                  aria-label="应用配音音量"
                  disabled={!narrationGainChanged}
                  onClick={() => {
                    void onMediaEdit(film.planId, {
                      type: 'set_narration_gain',
                      gainDb: narrationGainDraft,
                    }).then(() => onRefreshFilm(film.planId));
                  }}
                >
                  应用音量
                </button>
              </div>
            </div>

            {/* 成片背景音乐 */}
            <fieldset disabled={musicSaving || musicLibraryBusy} aria-busy={musicSaving || musicLibraryBusy} className="min-w-0 rounded-xl bg-surface-subtle p-3 space-y-3 border border-hairline">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">成片背景音乐</span>
                <span className="text-[10px] text-ink-tertiary">曲库 {arrangement.musicLibrary?.length ?? 0} 首 · 单条可覆盖</span>
              </div>

              {(arrangement.musicLibrary?.length ?? 0) > 15 && (
                <input
                  type="search"
                  aria-label="筛选背景音乐"
                  value={musicFilter}
                  onChange={(e) => setMusicFilter(e.target.value)}
                  placeholder="搜索曲名或风格…"
                  className="h-7 w-full rounded-lg border border-hairline bg-surface px-2 text-xs text-ink focus:outline-none"
                />
              )}

              <div className="flex items-center gap-2">
                <select
                  aria-label="成片背景音乐"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-hairline bg-surface px-2 text-xs text-ink focus:outline-none"
                  value={musicDraft.trackId ?? ''}
                  onChange={(e) => {
                    auditionAudioRef.current?.pause(); setAuditioning(false); setAuditionError('');
                    setMusicDraft((c) => ({ ...c, trackId: e.target.value || null }));
                  }}
                >
                  <option value="">关闭 BGM</option>
                  {arrangement.musicLibrary
                    ?.filter((t) => {
                      const kw = musicFilter.trim().toLowerCase();
                      return !kw || t.id === musicDraft.trackId || t.filename.toLowerCase().includes(kw);
                    })
                    .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.filename} · {(t.durationUs / 1e6).toFixed(1)}s
                    </option>
                  ))}
                </select>

                {musicDraft.trackId && (
                  <button
                    type="button"
                    className="btn-secondary h-8 px-2.5 text-xs"
                    onClick={() => toggleAudition(musicDraft.trackId!)}
                  >
                    {auditioning ? '停止试听' : '试听'}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={musicFileInputRef}
                  type="file"
                  multiple
                  accept={BGM_ACCEPT_EXTENSIONS}
                  aria-label="导入成片背景音乐文件"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.currentTarget.files ?? []);
                    e.currentTarget.value = '';
                    void handleImportMusic(files);
                  }}
                />
                <button
                  type="button"
                  className="btn-secondary h-7 px-2 text-xs"
                  onClick={() => musicFileInputRef.current?.click()}
                >
                  {musicLibraryBusy ? '处理中…' : '导入音乐'}
                </button>
                <button
                  type="button"
                  className="btn-secondary h-7 px-2 text-xs"
                  onClick={() => void handleRescanMusic()}
                >
                  刷新曲库
                </button>
                {!arrangement.musicLibrary?.length && (
                  <span className="text-[10px] text-ink-tertiary">曲库为空，请先导入音频文件</span>
                )}
              </div>
              {musicLibraryMessage && <p role="status" className="text-[11px] text-ok">{musicLibraryMessage}</p>}
              {musicLibraryError && <p role="alert" className="whitespace-pre-wrap text-[11px] text-fail">{musicLibraryError}</p>}

              {auditionError && <p role="alert" className="text-xs text-fail">{auditionError}</p>}
              {musicDraft.trackId && (
                <div className="space-y-2">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-ink-secondary">
                      <span>音乐音量</span>
                      <span className="tabular-nums">{musicDraft.gainDb.toFixed(0)} dB</span>
                    </div>
                    <input
                      type="range"
                      min={-60}
                      max={0}
                      step={1}
                      value={musicDraft.gainDb}
                      aria-label="背景音乐音量"
                      onChange={(e) => setMusicDraft((c) => ({ ...c, gainDb: Number(e.target.value) }))}
                      className="w-full accent-accent"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-ink-secondary">
                        <span>淡入</span>
                        <span>{musicDraft.fadeInSec.toFixed(1)}s</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={30}
                        step={0.1}
                        value={musicDraft.fadeInSec}
                        aria-label="背景音乐淡入时间"
                        onChange={(e) => setMusicDraft((c) => ({ ...c, fadeInSec: Number(e.target.value) }))}
                        className="w-full accent-accent"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-ink-secondary">
                        <span>淡出</span>
                        <span>{musicDraft.fadeOutSec.toFixed(1)}s</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={30}
                        step={0.1}
                        value={musicDraft.fadeOutSec}
                        aria-label="背景音乐淡出时间"
                        onChange={(e) => setMusicDraft((c) => ({ ...c, fadeOutSec: Number(e.target.value) }))}
                        className="w-full accent-accent"
                      />
                    </div>
                  </div>
                  {musicDraft.ducking && <div className="space-y-2 border-t border-hairline pt-2">
                    <label className="flex items-center gap-2 text-xs text-ink">
                      <input type="checkbox" className="accent-accent" checked={musicDraft.ducking.enabled}
                        onChange={event => setMusicDraft(current => ({ ...current, ducking: { ...current.ducking!, enabled: event.target.checked } }))} />
                      说话时压低音乐
                    </label>
                    <p className="text-[10px] text-ink-secondary">原声和配音都生效。应用后播放成片试听，右侧“试听”只播放曲目。</p>
                    <div className="grid grid-cols-3 gap-2">
                      {([
                        ['reductionDb', '再降低 dB', 24, 1], ['attackMs', '压低 ms', 2000, 10], ['releaseMs', '恢复 ms', 5000, 10],
                      ] as const).map(([key, label, max, step]) => <label key={key} className="space-y-1 text-[10px] text-ink-secondary">
                        <span>{label}</span>
                        <input type="number" aria-label={`音乐${label}`} min={0} max={max} step={step}
                          disabled={!musicDraft.ducking!.enabled} value={musicDraft.ducking![key]}
                          className="h-7 w-full rounded border border-hairline bg-surface px-1 text-xs text-ink disabled:opacity-50"
                          onChange={event => setMusicDraft(current => ({ ...current, ducking: { ...current.ducking!, [key]: Number(event.target.value) } }))} />
                      </label>)}
                    </div>
                  </div>}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-hairline">
                <button
                  type="button"
                  className="btn-secondary h-7 px-2 text-xs"
                  disabled={musicParamsMatchDefaults}
                  onClick={() => setMusicDraft((c) => ({ ...c, ...musicDefaults }))}
                >
                  恢复批次默认
                </button>
                <button
                  type="button"
                  className="btn-primary h-7 px-2 text-xs"
                  disabled={!musicDraftChanged}
                  onClick={async () => {
                    if (musicSaving) return;
                    setMusicSaving(true);
                    try {
                      const saved = await onMediaEdit(film.planId, {
                        type: 'set_music',
                        trackId: musicDraft.trackId,
                        gainDb: musicDraft.gainDb,
                        fadeInSec: musicDraft.fadeInSec,
                        fadeOutSec: musicDraft.fadeOutSec,
                        ...(musicDraft.ducking ? { ducking: musicDraft.ducking } : {}),
                      });
                      if (saved) await onRefreshFilm(film.planId);
                    } finally { setMusicSaving(false); }
                  }}
                >
                  {musicSaving ? '保存中…' : '应用 BGM 更改'}
                </button>
              </div>
            </fieldset>
          </div>
        )}
      </div>
    </aside>
  );
}
