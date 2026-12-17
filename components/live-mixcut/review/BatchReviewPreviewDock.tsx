'use client';

import type { ReviewPlayhead } from './review-playhead';
import BatchSourceMonitor, { type SourceMonitorSession } from './BatchSourceMonitor';
import BatchPackagingOverlay from '../BatchPackagingOverlay';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { OutputPresetId } from '@/lib/final-edit/types';
import type { BatchOutputClipEditView, BatchOutputPoolAssetView } from '@/lib/live-mixcut/output-arrangement';
import { FINAL_EDIT_FPS, FINAL_EDIT_INTRO_FRAMES } from '@/lib/media-core/render-contract';
import BatchTimelinePreview, { type BatchTimelinePreviewClip, type BatchTimelinePreviewGap, type BatchTimelinePreviewHandle, type BatchTimelinePreviewProps } from '../BatchTimelinePreview';
import FormulaOutputPreview from '../formula/FormulaOutputPreview';
import { LutVideoPlayer } from '../LutVideoPlayer';
import { useProxyPlaybackPreference } from '../proxy-playback-preference';
import type { UnifiedFilmState } from './types';
import { applyPreviewComparison, type MatchSide, type PreviewComparisonOverride } from './review-ui-state';
import styles from './batch-unified-review.module.css';

const INTRO_SEC = FINAL_EDIT_INTRO_FRAMES / FINAL_EDIT_FPS;
const FRAME_US = 1e6 / FINAL_EDIT_FPS;

// 旧编辑可能取到了只有音轨的片尾。只建议平移没有关联原声的镜头，保留长度和时间轴位置。
function pictureCorrections(view: BatchOutputClipEditView) {
  const assets = new Map(view.poolAssets.map(asset => [asset.assetId, asset]));
  return view.clips.flatMap((clip, index) => {
    const asset = assets.get(clip.assetId);
    if (!asset?.durationSec || asset.contentFingerprint !== clip.contentFingerprint || clip.locked || clip.formulaSourceId
      || view.audioPlan?.clips.some(sound => sound.linkedVideoClipId === clip.clipId)) return [];
    const end = Math.floor(Math.round(asset.durationSec * 1e6) / FRAME_US) * FRAME_US;
    const shift = clip.sourceEndUs - end;
    if (shift <= 0 || shift > clip.sourceStartUs || (clip.sourceStartUs - shift) % FRAME_US !== 0) return [];
    return [{ name: asset.displayName, number: index + 1, shift,
      edit: { type: 'trim', clipId: clip.clipId, sourceStartUs: clip.sourceStartUs - shift, sourceEndUs: end } }];
  });
}

export interface BatchReviewPreviewDockProps {
  timelinePlaybackRef: React.RefObject<BatchTimelinePreviewHandle | null>;
  packagingEditable?: boolean;
  coverPreviewRequest?: number;
  sourceSession?: SourceMonitorSession | null;
  onSourceApply?: (planId: string, edit: Record<string, unknown>, undoBasis?: BatchOutputClipEditView) => Promise<boolean>;
  projectId: string;
  batchId: string;
  outputPreset: OutputPresetId;
  previewFilm: UnifiedFilmState | null;
  previewAsset: BatchOutputPoolAssetView | null;
  onClearPreviewAsset: () => void;
  playhead: ReviewPlayhead;
  onToggleReview?: (planId: string, currentApproved: boolean) => void;
  reviewBusy?: boolean;
  reviewError?: string | null;
  poolAssets: BatchOutputPoolAssetView[];
  onRefreshPreview?: () => Promise<void>;
  /** A/B 同声预演 B：只临时替换目标片段画面来源；不改 arrangement/audioTimeline/LUT/字幕/包装，不写库。 */
  comparison?: PreviewComparisonOverride | null;
  abPreview?: { side: MatchSide; lineIndex: number; candidateDisplayName: string; candidateCode: string } | null;
}

export default function BatchReviewPreviewDock({
  timelinePlaybackRef,
  packagingEditable = false,
  coverPreviewRequest = 0,
  sourceSession,
  onSourceApply,
  projectId,
  batchId,
  outputPreset,
  previewFilm,
  previewAsset,
  onClearPreviewAsset,
  playhead,
  onToggleReview,
  reviewBusy = false,
  reviewError,
  poolAssets,
  onRefreshPreview,
  comparison = null,
  abPreview = null,
}: BatchReviewPreviewDockProps) {
  const playheadSec = useSyncExternalStore(playhead.subscribe, playhead.read, playhead.read);
  const { proxyPlayback } = useProxyPlaybackPreference();
  const materialVideoRef = useRef<HTMLVideoElement | null>(null);
  // 主时间轴使用正文秒，复用播放器使用含封面的成片秒；只在这个边界换算。
  // 封面播放期间正文播放头停在 0，负值只用来保存封面内的播放位置。
  const handlePreviewSeek = useCallback((sec: number) => playhead.seek(sec - INTRO_SEC), [playhead]);

  const poolAssetsById = useMemo(
    () => new Map(poolAssets.map((asset) => [asset.assetId, asset])),
    [poolAssets]
  );
  const arrangement = previewFilm?.arrangement;
  const [proxyRevision, setProxyRevision] = useState(0);
  const proxyKey = JSON.stringify([previewFilm?.planId, proxyRevision, arrangement?.clips.map(clip => clip.assetId)]);
  type ProxyStatus = NonNullable<BatchOutputClipEditView['previewProxies']>;
  const [proxyResult, setProxyResult] = useState<{ key: string; value: ProxyStatus | null } | null>(null);
  const previewProxies = proxyResult?.key === proxyKey ? proxyResult.value : undefined;
  const checkingProxies = Boolean(previewFilm?.planId && !sourceSession && !previewAsset && previewProxies === undefined);

  // Formula URLs identify edited media. Keep the frozen LUT and refresh the URL when the proxy becomes ready.
  const formulaAssets = previewFilm?.arrangement?.formulaPreview?.assetsById;
  const previewAssetsMap = useMemo(() => {
    const map: BatchTimelinePreviewProps['assetsById'] = { ...formulaAssets };
    for (const asset of poolAssets) {
      const proxyStatus = previewProxies?.items.find(item => item.assetId === asset.assetId)?.status;
      const formula = formulaAssets?.[asset.assetId];
      map[asset.assetId] = {
        previewUrl: `${formula?.previewUrl ?? (asset.previewUrl
          ? asset.previewUrl
          : `/api/live-mixcut/assets/${encodeURIComponent(asset.assetId)}/preview?projectId=${encodeURIComponent(projectId)}`)}${
          proxyStatus === 'ready' ? '&proxyReady=1' : ''}`,
        originalUrl: formula?.originalUrl ?? `/api/live-mixcut/assets/${encodeURIComponent(asset.assetId)}/preview?projectId=${encodeURIComponent(projectId)}&original=1`,
        proxyReady: !checkingProxies && (!proxyStatus || proxyStatus === 'ready' || proxyStatus === 'direct'),
        waitingForProxy: checkingProxies || proxyStatus === 'pending' || proxyStatus === 'generating',
        lutId: asset.lutId ?? null,
        lutUrl: asset.lutId
          ? `/api/live-mixcut/luts/${encodeURIComponent(asset.lutId)}/file`
          : undefined,
      };
    }
    return map;
  }, [poolAssets, previewProxies, projectId, formulaAssets, checkingProxies]);

  const checking = !previewFilm?.approvable && previewFilm?.status === 'processing'
    && (previewFilm.executionTask?.status === 'queued' || previewFilm.executionTask?.status === 'running');
  const preparingCover = !checking && previewFilm?.status === 'processing'
    && (previewFilm.coverStatus === 'queued' || previewFilm.coverStatus === 'running');
  const failure = !previewFilm?.approvable && previewFilm?.status === 'retryable_failed'
    ? previewFilm.executionTask?.errorMessage || previewFilm.coverTask?.errorMessage : null;
  const [movingClip, setMovingClip] = useState(false);
  const corrections = useMemo(() => failure && arrangement?.editable && previewFilm?.executionTask?.status === 'failed'
    ? pictureCorrections(arrangement) : [], [arrangement, failure, previewFilm?.executionTask?.status]);
  // 临时 A/B 画面覆盖只用原始数值作依赖，播放头部 tick 不重建 clips/重启画面槽或声音。
  // 同一 audioTimeline、字幕、包装叠层与 LUT 映射继续沿用当前成片。
  const compareClipId = comparison?.clipId ?? null;
  const compareAssetId = comparison?.assetId ?? null;
  const compareStartUs = comparison?.sourceStartUs ?? 0;
  const compareEndUs = comparison?.sourceEndUs ?? 0;
  const clips = useMemo<BatchTimelinePreviewClip[]>(() => {
    const base = (arrangement?.clips ?? []).map(clip => ({
      ...clip, playbackRate: clip.playbackRate ?? 1,
    }));
    if (!compareClipId || !compareAssetId) return base;
    return applyPreviewComparison(base, {
      clipId: compareClipId, assetId: compareAssetId, sourceStartUs: compareStartUs, sourceEndUs: compareEndUs,
    });
  }, [arrangement?.clips, compareClipId, compareAssetId, compareStartUs, compareEndUs]);
  const coverUrl = (() => {
    if (!previewFilm?.coverAttemptId) return null;
    const params = new URLSearchParams({
      projectId,
      kind: 'cover',
      source: 'candidate',
      renderAttemptId: previewFilm.coverAttemptId,
    });
    return `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(previewFilm.planId)}/media?${params.toString()}`;
  })();

  const coverAsset = arrangement?.coverAssetId ? (poolAssetsById.get(arrangement.coverAssetId) ?? null) : null;

  const narrationUrl = previewFilm?.planId && arrangement?.narration?.audioRelativePath
    ? `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(previewFilm.planId)}/media?projectId=${encodeURIComponent(projectId)}&kind=narration&source=candidate`
    : null;

  const previewBgm = useMemo(() => {
    if (!arrangement?.music?.trackId) return null;
    if (arrangement.formulaPreview) {
      const music = arrangement.formulaPreview.music;
      return music ? { fileUrl: music.fileUrl, durationUs: music.durationUs, gainDb: arrangement.music.effectiveGainDb,
        fadeInSec: arrangement.music.fadeInSec, fadeOutSec: arrangement.music.fadeOutSec, ducking: arrangement.music.ducking } : null;
    }
    const track = arrangement.musicLibrary?.find((t) => t.id === arrangement.music?.trackId);
    if (!track) return null;
    return {
      fileUrl: `/api/final-edit-bgm/${encodeURIComponent(track.id)}/file`,
      gainDb: arrangement.music.effectiveGainDb,
      fadeInSec: arrangement.music.fadeInSec,
      fadeOutSec: arrangement.music.fadeOutSec,
    };
  }, [arrangement]);

  const durationSec = previewFilm?.durationSec ?? 0;
  const isPastDuration = !previewAsset && previewFilm && playheadSec > durationSec;
  const shotGaps = useMemo<BatchTimelinePreviewGap[]>(() => (arrangement?.shotGaps ?? []).map(gap => ({
    gapId: gap.gapId, lineIndex: gap.lineIndex, text: gap.text, status: gap.status, missing: gap.missing,
    timelineStartUs: gap.timelineStartUs, timelineEndUs: gap.timelineEndUs, soundStatus: gap.soundStatus,
  })), [arrangement?.shotGaps]);
  const playheadBodyUs = playheadSec * 1e6;
  const insideGap = !previewAsset && shotGaps.some(gap => playheadBodyUs >= gap.timelineStartUs && playheadBodyUs < gap.timelineEndUs);
  const activePreviewAssetId = previewFilm?.arrangement?.clips
    .find(clip => playheadSec * 1e6 >= clip.timelineStartUs && playheadSec * 1e6 < clip.timelineEndUs)?.assetId
    // 缺口区间不要退回第一条镜头的代理状态：那会把别人的缩略图当成这一句的画面。
    ?? (insideGap ? undefined : previewFilm?.arrangement?.clips[0]?.assetId);
  const activeProxy = activePreviewAssetId
    ? previewProxies?.items.find(item => item.assetId === activePreviewAssetId) ?? null
    : null;
  const proxyWaiting = Boolean(proxyPlayback && !previewAsset && activeProxy
    && (activeProxy.status === 'pending' || activeProxy.status === 'generating'));
  const prioritizeUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`;
  useEffect(() => {
    if (!previewFilm?.planId || previewAsset || sourceSession) {
      return;
    }
    const controller = new AbortController();
    void fetch(prioritizeUrl, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'prioritize-output', planId: previewFilm.planId }),
      signal: controller.signal,
    }).then(response => response.ok ? response.json() : null)
      .catch(() => null)
      .then(value => { if (!controller.signal.aborted) setProxyResult({ key: proxyKey, value }); });
    return () => controller.abort();
  }, [previewAsset, previewFilm?.planId, prioritizeUrl, sourceSession, proxyKey]);
  useEffect(() => {
    if (!proxyWaiting) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void fetch(prioritizeUrl, {
        signal: controller.signal,
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'prioritize-output', planId: previewFilm?.planId }),
      }).then(response => response.ok ? response.json() : null)
        .then(value => { if (!controller.signal.aborted && value) setProxyResult({ key: proxyKey, value }); })
        .catch(() => undefined)
        .finally(() => { if (!controller.signal.aborted) void onRefreshPreview?.(); });
    }, 1_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [onRefreshPreview, previewFilm?.planId, prioritizeUrl, proxyWaiting, proxyKey]);
  async function retryActiveProxy() {
    if (!activePreviewAssetId || !activeProxy || activeProxy.status !== 'failed') return;
    await fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'retry', assetId: activePreviewAssetId }),
    }).catch(() => undefined);
    setProxyRevision(value => value + 1);
    await onRefreshPreview?.().catch(() => undefined);
  }

  return (
    <section className={`${styles.dock} h-full`} aria-label="成片实时预览">
      <div className={styles.dockHead}>
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="truncate text-xs font-semibold text-ink">
            {previewAsset ? (
              `素材预览 · ${previewAsset.displayName}`
            ) : previewFilm ? (
              `视频预览 · ${String(previewFilm.seq).padStart(2, '0')} ${previewFilm.scriptTitle || '未命名脚本'}`
            ) : (
              '视频预览'
            )}
          </h3>
          {previewFilm && !previewAsset && (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                previewFilm.approved
                  ? 'bg-ok/10 text-ok'
                  : previewFilm.approvable
                  ? 'bg-accent/10 text-accent'
                  : 'bg-warn/20 text-warn'
              }`}
            >
              {previewFilm.approved ? '已确认' : shotGaps.length ? `待补镜 ${shotGaps.length} 处` : previewFilm.approvable ? '待检查' : checking ? '检查中' : preparingCover ? '生成封面中' : previewFilm.status === 'paused' ? '已暂停' : previewFilm.status === 'stopped' ? '已停止' : previewFilm.status === 'retryable_failed' || previewFilm.status === 'needs_attention' ? '需处理' : '处理中'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {previewAsset ? (
            <button
              type="button"
              className="btn-secondary flex h-7 items-center gap-1 px-2.5 text-xs text-accent"
              onClick={onClearPreviewAsset}
            >
              <span>返回成片 ×</span>
            </button>
          ) : (
            <span className="sr-only">共用播放头 · 播放最上层可见成片（空格键播放/暂停）</span>
          )}
        {previewFilm && !previewAsset && (previewFilm.approvable || previewFilm.reviewable) && onToggleReview && (
          <button
            type="button"
            className={`h-7 shrink-0 rounded-lg px-3 text-xs font-medium transition ${
              previewFilm.approved
                ? 'btn-secondary text-ok'
                : 'btn-primary'
            }`}
            onClick={() => onToggleReview(previewFilm.planId, previewFilm.approved)}
            disabled={reviewBusy || !previewFilm.approvable || !arrangement?.reviewContext}
            title={!previewFilm.approvable ? (failure || previewFilm.formula?.message) : undefined}
            aria-busy={reviewBusy}
          >
            {reviewBusy ? '正在保存…' : previewFilm.approved ? '✓ 已确认 · 点击撤销' : '确认这条'}
          </button>
        )}
        </div>
      </div>

      {reviewError && <p role="alert" className="shrink-0 bg-fail/10 px-3 py-2 text-xs text-fail">{reviewError}</p>}
      {!previewAsset && arrangement?.originalShotGaps && (
        <div role="status" className="flex shrink-0 items-center justify-between gap-2 bg-accent/5 px-3 py-1 text-xs">
          <span>已有镜头覆盖了待补镜区间。请核对画面，确认后仅保留空白部分。</span>
          <button type="button" className="btn-secondary shrink-0 text-xs" data-testid="accept-shot-coverage"
            disabled={!arrangement.editable || !onSourceApply || movingClip || reviewBusy}
            onClick={async () => {
              setMovingClip(true);
              try { await onSourceApply?.(arrangement.planId, { type: 'accept_shot_coverage' }, arrangement); }
              finally { setMovingClip(false); }
            }}>采用当前画面</button>
        </div>
      )}
      {!previewAsset && shotGaps.length > 0 && (
        <div role="status" data-testid="shot-gap-summary"
          className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap bg-warn/10 px-3 py-1 text-xs text-warn">
          <span title="可以跨过缺口播放，补齐后才能确认和导出。">
            待补镜 {shotGaps.length} 处 · 可从素材池拖到缺口
          </span>
          {shotGaps.map(gap => (
            <button key={gap.gapId} type="button" className="btn-secondary h-6 shrink-0 px-2 text-[11px]"
              onClick={() => handlePreviewSeek(gap.timelineStartUs / 1e6 + INTRO_SEC)}
              title={gap.text}>
              定位第 {gap.lineIndex + 1} 句
            </button>
          ))}
        </div>
      )}
      {!previewAsset && failure && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 bg-fail/10 px-3 py-2 text-xs text-fail">
        {corrections.length > 0 && arrangement && onSourceApply ? <>
          <span>有 {corrections.length} 个镜头超出原片画面。前移取段可保持时长不变。</span>
          {corrections.map(({ name, number, shift, edit }) => <button key={edit.clipId} type="button"
            className="btn-secondary h-6 px-2 text-xs" disabled={movingClip || reviewBusy}
            onClick={async () => {
              setMovingClip(true);
              try { await onSourceApply(arrangement.planId, edit, arrangement); }
              finally { setMovingClip(false); }
            }}>第 {number} 镜 {name} 前移 {(shift / 1e6).toFixed(2)} 秒</button>)}
        </> : <>暂时无法确认。{failure.replace(/^batch-render:\s*/, '')}</>}
      </div>}
      {!previewAsset && !!previewFilm?.sourceWarnings?.length && (
        <p role="status" className="shrink-0 bg-warn/10 px-3 py-2 text-xs text-warn">{previewFilm.sourceWarnings.join('；')}</p>
      )}
      {!previewAsset && proxyPlayback && previewProxies?.mode === 'skipped' && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 bg-warn/10 px-3 py-2 text-xs text-warn">
          <span>本批已跳过预览代理：可直接播放的原片照常播放；需要转码的镜头请先启用代理。</span>
          <button type="button" className="btn-secondary h-6 px-2 text-[11px]"
            onClick={() => { void fetch(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/preview-proxies?projectId=${encodeURIComponent(projectId)}`, {
              method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'set-mode', mode: 'enabled' }),
            }).then(response => {
              if (response.ok) setProxyRevision(value => value + 1);
              return onRefreshPreview?.();
            }).catch(() => undefined); }}>
            启用代理
          </button>
        </div>
      )}
      {!previewAsset && proxyPlayback && activeProxy && activeProxy.status !== 'ready' && activeProxy.status !== 'direct' && (
        <div role={activeProxy.status === 'failed' || activeProxy.status === 'offline' ? 'alert' : 'status'}
          className={`flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 text-xs ${
            activeProxy.status === 'failed' || activeProxy.status === 'offline' ? 'bg-fail/10 text-fail' : 'bg-accent/10 text-accent'
          }`}>
          {activeProxy.status === 'generating'
            ? `正在为本片转码预览代理${activeProxy.progressPercent !== null ? ` · ${activeProxy.progressPercent}%` : ''}…就绪后自动续播`
            : activeProxy.status === 'pending' ? '本片需要的预览代理已插队，等待转码…就绪后自动续播'
            : activeProxy.reason ?? '预览代理不可用'}
          {activeProxy.status === 'failed' && <button type="button" className="btn-secondary h-6 px-2 text-[11px]"
            onClick={() => void retryActiveProxy()}>重试此镜头</button>}
        </div>
      )}
      <div className={styles.previewStageArea}>
        {sourceSession && onSourceApply ? (
          <BatchSourceMonitor key={`${sourceSession.view.outputVersionId}:${sourceSession.view.editRevision}:${sourceSession.clipId}`}
            session={sourceSession} projectId={projectId} onApply={onSourceApply} onClose={onClearPreviewAsset} />
        ) : previewAsset ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-2">
            {previewAsset.previewUrl ? (
              <LutVideoPlayer
                key={`preview-asset-${previewAsset.assetId}-${proxyPlayback ? 'proxy' : 'orig'}`}
                src={
                  proxyPlayback
                    ? previewAsset.previewUrl
                    : `/api/live-mixcut/assets/${encodeURIComponent(previewAsset.assetId)}/preview?projectId=${encodeURIComponent(projectId)}&original=1`
                }
                poster={previewAsset.thumbnailUrl}
                ariaLabel={`素材预览：${previewAsset.displayName}`}
                className="flex h-full min-h-0 items-center justify-center max-w-full"
                videoRef={materialVideoRef}
                lut={
                  previewAsset.lutId
                    ? {
                        lutId: previewAsset.lutId,
                        url: `/api/live-mixcut/luts/${encodeURIComponent(previewAsset.lutId)}/file`,
                      }
                    : null
                }
              />
            ) : previewAsset.thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewAsset.thumbnailUrl}
                alt={previewAsset.displayName}
                className="max-h-full max-w-full rounded-lg object-contain"
              />
            ) : (
              <p className="text-xs text-ink-tertiary">素材无媒体预览</p>
            )}
          </div>
        ) : null}
        {!previewFilm ? !previewAsset && (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-ink-tertiary">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-40">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <p className="text-xs">全部成片已隐藏</p>
            <p className="text-[11px] opacity-75">点击时间轴任意成片左侧的眼睛图标恢复预览</p>
          </div>
        ) : !arrangement && previewFilm.formula ? (
          <FormulaOutputPreview key={`${projectId}:${batchId}:${previewFilm.planId}:${previewFilm.formula.stageId}`}
            projectId={projectId} batchId={batchId} planId={previewFilm.planId} outputPreset={outputPreset}
            playheadSec={playheadSec + INTRO_SEC} onSeek={handlePreviewSeek} />
        ) : isPastDuration ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-ink-tertiary">
            <p className="text-xs font-medium">此处没有画面</p>
            <p className="text-[11px] opacity-75">
              播放头 ({playheadSec.toFixed(1)}s) 已超出成片 {previewFilm.seq} 的正文时长 ({durationSec.toFixed(1)}s)
            </p>
          </div>
        ) : arrangement ? (
          <div className={styles.previewScreen} style={previewAsset ? { display: 'none' } : undefined}>
            {abPreview && (
              <div role="status" data-testid="ab-preview-badge" data-ab-side={abPreview.side}
                className="absolute right-2 top-2 z-30 max-w-[70%] truncate rounded-md border border-accent/50 bg-surface/95 px-2 py-1 text-[11px] font-medium text-accent shadow">
                配镜预演 · 第 {abPreview.lineIndex + 1} 句 · {abPreview.side === 'candidate'
                  ? `B 建议：${abPreview.candidateDisplayName}（${abPreview.candidateCode}）` : 'A 当前画面'} · 同声仅预览未保存
              </div>
            )}
            {arrangement.formulaPreview && <div className="absolute left-2 top-2 z-20 rounded bg-surface px-2 py-1 text-[11px] text-ink-secondary" role="status">
              {checking ? '修改已保存，正在检查本次修改。'
                : preparingCover ? '正在生成封面，完成后即可确认这条成片。'
                : failure ? '修改后会自动重新检查。' : arrangement.formulaPreview.message}
              {arrangement.formulaPreview.musicError && <p role="alert" className="text-fail">{arrangement.formulaPreview.musicError}</p>}
            </div>}
            <BatchTimelinePreview
              playbackRef={timelinePlaybackRef}
              key={`${previewFilm.planId}:${packagingEditable}:${coverPreviewRequest}`}
              overlay={arrangement.packaging?.enabled ? <BatchPackagingOverlay key={`${previewFilm.planId}:${arrangement.editRevision}`} view={arrangement} editable={packagingEditable} onSave={onSourceApply}
                src={`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(previewFilm.planId)}/packaging-preview?projectId=${encodeURIComponent(projectId)}&format=html&edit=1&revision=${arrangement.editRevision}`}
                timeSec={playheadSec + INTRO_SEC} /> : null}
              clips={clips}
              gapCues={shotGaps}
              narrationDurationUs={arrangement.narration?.durationUs}
              preserveGaps={arrangement.preserveGaps}
              audio={arrangement.audio}
              audioTimeline={arrangement.formulaPreview?.audioTimeline}
              assetsById={previewAssetsMap}
              coverUrl={coverUrl}
              coverDraft={{
                asset: coverAsset,
                timeUs: arrangement.coverTimeUs,
                title: arrangement.packaging?.enabled ? null : arrangement.coverTitle,
                framing: arrangement.coverFraming,
              }}
              subtitleCues={arrangement.subtitleCues}
              subtitleStyle={arrangement.subtitleStyle}
              narrationUrl={narrationUrl}
              narrationGainDb={arrangement.narration?.gainDb ?? 0}
              bgm={previewBgm}
              outputPreset={outputPreset}
              playheadSec={playheadSec + INTRO_SEC}
              onSeek={handlePreviewSeek}
              active={!previewAsset}
              compact={true}
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-xs text-ink-tertiary" role="status">
            {previewFilm?.formula ? <>
              <p>成片尚未就绪，暂无可播放画面。</p>
              <p>{previewFilm.formula.message}</p>
            </> : '正在载入成片安排…'}
          </div>
        )}
      </div>


    </section>
  );
}
