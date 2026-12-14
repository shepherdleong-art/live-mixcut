'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { BatchOutputClipEditView } from '@/lib/live-mixcut/output-arrangement';
import type { FormulaShotGap } from '@/lib/live-mixcut/formula/shot-gaps';
import { formulaShotGapFillRequestKey } from '@/lib/live-mixcut/formula/shot-gap-keys';
import { FINAL_EDIT_FPS } from '@/lib/media-core/render-contract';
import { TrimEditor } from '@/components/mixcut/TrimEditor';
import { LutVideoPlayer } from '../LutVideoPlayer';
import styles from './batch-unified-review.module.css';

const FPS = FINAL_EDIT_FPS;
const FRAME_US = 1_000_000 / FPS;

export interface ShotGapFillSession {
  planId: string;
  gapId: string;
  assetId?: string;
}

export interface BatchShotGapFillDockProps {
  projectId: string;
  batchId: string;
  view: BatchOutputClipEditView;
  gap: FormulaShotGap;
  initialAssetId?: string;
  onPlayFrom: (bodySec: number) => void;
  onApply: (planId: string, edit: Record<string, unknown>) => Promise<boolean>;
  /** 导入成功后刷新成片视图，让新原片出现在素材池；失败不会走到这里。 */
  onAssetImported: (assetIds: string[]) => Promise<void>;
  onClose: () => void;
}

/**
 * 句级缺口的补镜面板：从素材库选一份可用原片（含推荐之外的项目素材）、调入出点、
 * 应用到本句。素材库确实缺所需画面时，可以在这里直接导入新原片；导入只登记项目
 * 素材和来源（冻结批次也允许），不重排其他镜头、不改生成请求。缺口时长就是这一句
 * 人声需要的画面长度，取窗等长放进缺口；声音沿用这一句已生成的配音（静音画面），
 * 保留原声的替换由服务端按完整台词核验。
 */
export default function BatchShotGapFillDock({ projectId, batchId, view, gap, initialAssetId, onPlayFrom, onApply, onAssetImported, onClose }: BatchShotGapFillDockProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const available = useMemo(() => view.poolAssets.filter(asset => !asset.excluded), [view.poolAssets]);
  const suggested = view.gapSuggestions?.[gap.gapId];
  const [assetId, setAssetId] = useState<string>(initialAssetId ?? suggested?.assetId ?? available[0]?.assetId ?? '');
  const asset = available.find(item => item.assetId === assetId) ?? null;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  // 切换素材时在渲染期同步重置：不把 setState 放进 effect，避免级联渲染。
  const [selectionState, setSelectionState] = useState({ assetId, durationSec: asset?.durationSec ?? 0 });
  if (selectionState.assetId !== assetId) {
    setSelectionState({ assetId, durationSec: asset?.durationSec ?? 0 });
    setError('');
    setNotice('');
  }
  const durationSec = selectionState.durationSec;
  const setDurationSec = (sec: number) => setSelectionState({ assetId, durationSec: sec });

  // 缺口时长按帧取整：等于这一句人声需要的画面长度，也是补镜片段的等长时间。
  const gapFrames = Math.max(1, Math.round((gap.timelineEndUs - gap.timelineStartUs) / FRAME_US));
  const gapLengthUs = Math.round(gapFrames * FRAME_US);
  // 人工有效片段/自动边界（可在推荐之外的原片上缺省）：入出点必须落在里面。
  const usableInFrames = asset?.usableInUs != null ? Math.ceil(asset.usableInUs * FPS / 1_000_000) : 0;
  const usableOutFrames = asset?.usableOutUs != null
    ? Math.floor(asset.usableOutUs * FPS / 1_000_000)
    : (durationSec > 0 ? Math.floor(durationSec * FPS) : asset?.durationSec ? Math.floor(asset.durationSec * FPS) : 0);
  const sourceFrames = Math.max(1, usableOutFrames);
  const tooShort = sourceFrames - usableInFrames < gapFrames;
  const firstFrame = suggested?.assetId === assetId
    ? Math.max(usableInFrames, Math.min(sourceFrames - gapFrames, Math.round(suggested.inUs / FRAME_US)))
    : usableInFrames;
  const editable = view.editable && Boolean(asset) && !tooShort && !saving && !importing;
  const usableOutUs = asset?.usableOutUs ?? (durationSec > 0 ? Math.round(durationSec * 1e6) : null);

  const pendingSeekRef = useRef<number | null>(firstFrame / FPS);
  const flushSeek = () => {
    const video = videoRef.current;
    const target = pendingSeekRef.current;
    if (!video || target === null || video.readyState === 0 || video.seeking) return;
    pendingSeekRef.current = null;
    if (Math.abs(video.currentTime - target) > 1e-6) video.currentTime = target;
  };
  useEffect(() => {
    const video = videoRef.current;
    const onSeeked = () => flushSeek();
    video?.addEventListener('seeked', onSeeked);
    return () => video?.removeEventListener('seeked', onSeeked);
  }, [assetId]);

  /** 从前一镜起点连播；首句缺镜时从缺口自身起播。 */
  const playFromPreviousShot = () => {
    const previous = view.clips.filter(clip => clip.timelineEndUs <= gap.timelineStartUs)
      .sort((left, right) => left.timelineEndUs - right.timelineEndUs).at(-1);
    onPlayFrom((previous?.timelineStartUs ?? gap.timelineStartUs) / 1e6);
  };

  /**
   * 导入新原片：走现有浏览器上传（落成项目托管副本）。失败只逐条提示可照做的原因，
   * 当前草稿、缺口位置、素材选择和取窗都不改；成功后刷新成片视图并选中新原片。
   */
  const importAssets = async (files?: FileList | null) => {
    if (importing || saving || (files && !files.length)) return;
    const bridge = window.desktopBridge;
    if (!files && !bridge) { fileInputRef.current?.click(); return; }
    setImporting(true);
    setImportError('');
    setImportNotice('');
    try {
      if (!files && bridge) {
        const result = await bridge.chooseMediaFiles({ batchId, planId: view.planId });
        if (result.failed.length) setImportError(result.failed.map(item => `${item.name}：${item.message}`).join('；'));
        if (result.assetIds?.length) {
          await onAssetImported(result.assetIds);
          setAssetId(result.assetIds[0]);
          setImportNotice(`已登记 ${result.assetIds.length} 份原片，可预览并应用到本句。`);
        }
        return;
      }
      if (!files) return;
      const formData = new FormData();
      for (let index = 0; index < files.length; index += 1) formData.append('files', files[index]);
      const response = await fetch(
        `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/outputs/${encodeURIComponent(view.planId)}/import-media?projectId=${encodeURIComponent(projectId)}`,
        { method: 'POST', body: formData },
      );
      const data = await response.json().catch(() => ({})) as {
        assetIds?: string[]; errors?: Array<{ filename: string; message: string }>; message?: string;
      };
      if (!response.ok) throw new Error(data.message || `导入失败 (${response.status})`);
      const importedIds = Array.isArray(data.assetIds) ? data.assetIds : [];
      if (data.errors?.length) {
        setImportError(data.errors.map(item => `${item.filename}：${item.message}`).join('；'));
      }
      if (importedIds.length) {
        await onAssetImported(importedIds);
        setAssetId(importedIds[0]);
        setImportNotice(`已导入 ${importedIds.length} 份原片，可直接预览并应用到本句。`);
      }
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : '原片导入失败，请确认文件可正常读取');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const apply = async (startFrame: number): Promise<boolean> => {
    if (!asset || saving) return false;
    setSaving(true);
    setError('');
    setNotice('');
    const inUs = Math.round(startFrame * FRAME_US);
    try {
      const saved = await onApply(view.planId, {
        type: 'apply_shot_gap', gapId: gap.gapId, assetId: asset.assetId,
        // 请求标识带上这次应用的素材和区间：同一处缺口换素材/换区间重补是新的请求，
        // 撤销后可以重新补；同一份素材和区间重复点击仍是同一个请求，不重复落库、不重复出片。
        requestKey: formulaShotGapFillRequestKey({ gapId: gap.gapId, assetId: asset.assetId,
          inUs, outUs: inUs + gapLengthUs, sound: 'mute' }),
        formulaMedia: {
          contentFingerprint: asset.contentFingerprint,
          inUs, outUs: inUs + gapLengthUs, protected: null,
          sound: 'mute', segments: [], confirmed: true,
        },
      });
      if (!saved) { setError('补镜未保存，请重试；若成片已更新，请返回后重新打开。'); return false; }
      setNotice('已保存这处补镜，正在定位下一处缺口…');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '补镜未保存，请重试');
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`${styles.dock} flex h-full min-h-0 flex-col`} aria-label="从素材库补镜" data-testid="shot-gap-fill-dock">
      <div className={styles.dockHead}>
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-xs font-semibold text-ink">补镜 · 第 {gap.lineIndex + 1} 句</h3>
          <span className="rounded-full bg-warn/20 px-2 py-0.5 text-[10px] text-warn">待补镜</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" data-testid="shot-gap-play-previous"
            onClick={playFromPreviousShot} title="从前一镜头起点播放，核对前后衔接">
            从上一镜连播
          </button>
          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={onClose}>返回成片 ×</button>
        </div>
      </div>

      <div className="shrink-0 px-3 pb-1 text-xs text-ink-secondary" role="status">
        <p className="truncate" title={gap.text}>台词：{gap.text || '这一句还没有可用画面'}</p>
        <p className="mt-0.5 text-ink-tertiary">
          缺口需要 {(gapLengthUs / 1e6).toFixed(2)} 秒画面。{suggested ? '已找到本句可用的候选，请先预览。' : gap.missing ? `${gap.missing}。` : ''}
          声音沿用这一句已生成的配音，补镜画面不重排其他已确认镜头。
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
        <label className="flex min-w-0 items-center gap-1.5 text-ink-secondary">
          素材库
          <select data-testid="shot-gap-asset" className="h-7 max-w-[240px] rounded border border-hairline bg-surface px-2 text-xs text-ink"
            value={assetId} onChange={event => setAssetId(event.target.value)} disabled={!available.length || saving || importing}>
            {available.length === 0 && <option value="">本项目没有可用原片</option>}
            {available.map(item => (
              <option key={item.assetId} value={item.assetId}>
                {suggested?.assetId === item.assetId ? '本句推荐 · ' : ''}{item.displayName}{item.durationSec ? ` · ${item.durationSec.toFixed(1)}s` : ''}
              </option>
            ))}
          </select>
        </label>
        <input ref={fileInputRef} type="file" accept=".mp4,.mov,.avi,.webm,video/*" multiple
          className="hidden" data-testid="shot-gap-import-input"
          onChange={event => { if (event.target.files?.length) void importAssets(event.target.files); }} />
        <button type="button" className="btn-secondary h-7 px-2.5 text-xs" data-testid="shot-gap-import"
          disabled={importing || saving || !view.editable}
          title="素材库缺所需画面时，导入新原片并立即用于这一句"
          onClick={() => { void importAssets(); }}>
          {importing ? '导入中…' : '导入素材'}
        </button>
        <span className="text-ink-tertiary">
          {asset ? `原片 ${durationSec > 0 ? durationSec.toFixed(1) : '?'} 秒` : '请选择一份原片'}
          {asset?.usableInUs != null && asset.usableOutUs != null
            ? ` · 可用 ${(asset.usableInUs / 1e6).toFixed(1)}–${(asset.usableOutUs / 1e6).toFixed(1)} 秒`
            : ''}
        </span>
      </div>
      {importNotice && <p role="status" className="shrink-0 px-3 pb-1 text-xs text-ok" data-testid="shot-gap-import-notice">{importNotice}</p>}
      {importError && <p role="alert" className="shrink-0 px-3 pb-1 text-xs text-fail" data-testid="shot-gap-import-error">{importError}</p>}

      <div className="min-h-0 flex-1 px-2">
        {asset ? (
          <div className="flex h-full min-h-0 flex-col gap-1">
            <div className="min-h-0 flex-1">
              <LutVideoPlayer
                key={`shot-gap-video-${asset.assetId}`}
                src={asset.previewUrl || `/api/live-mixcut/assets/${encodeURIComponent(asset.assetId)}/preview?projectId=${encodeURIComponent(projectId)}`}
                videoRef={videoRef}
                ariaLabel={`补镜素材：${asset.displayName}`}
                className="h-full w-full"
                poster={asset.thumbnailUrl}
                lut={asset.lutId ? { lutId: asset.lutId, url: `/api/live-mixcut/luts/${encodeURIComponent(asset.lutId)}/file` } : null}
                onLoadedMetadata={event => { setDurationSec(event.currentTarget.duration); flushSeek(); }}
                onError={() => setError('源视频加载失败，请检查素材是否可用或换一份原片')}
              />
            </div>
            {tooShort ? (
              <p role="alert" className="shrink-0 px-2 text-xs text-fail" data-testid="shot-gap-too-short">
                这份原片的可用范围比缺口短 {(gapLengthUs / 1e6 - (sourceFrames - usableInFrames) / FPS).toFixed(1)} 秒，请换一份更长的原片。
              </p>
            ) : (
              <TrimEditor key={`trim-${asset.assetId}`} compact
                clip={{ sourceInFrame: firstFrame, sourceOutFrame: firstFrame + gapFrames }} clipIndex={gap.lineIndex}
                asset={{ durationUs: usableOutUs ?? Math.round(Math.max(durationSec, 0) * 1e6), thumbnailUrl: asset.thumbnailUrl }}
                disabled={!editable} commitLabel="应用到本句" commitDisabled={!editable}
                onPreview={sec => { pendingSeekRef.current = sec; videoRef.current?.pause(); flushSeek(); }}
                onClose={() => undefined}
                onCommit={startFrame => apply(startFrame)} />
            )}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-ink-tertiary">
            素材库还没有可用原片。点上方「导入素材」直接导入新原片（冻结批次也允许），再来补这一句。
          </div>
        )}
      </div>
      {notice && <p role="status" className="shrink-0 px-3 pb-2 text-xs text-ok" data-testid="shot-gap-fill-notice">{notice}</p>}
      {error && <p role="alert" className="shrink-0 px-3 pb-2 text-xs text-fail" data-testid="shot-gap-fill-error">{error}</p>}
    </section>
  );
}
