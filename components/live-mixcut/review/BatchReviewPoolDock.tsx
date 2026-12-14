'use client';

import ReviewThumbnail from './ReviewThumbnail';

import { memo, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import type { BatchOutputPoolAssetView } from '@/lib/live-mixcut/output-arrangement';
import {
  FORMULA_MATERIAL_FOLDERS, formulaMaterialFolderLabel, type FormulaMaterialFolderQuery,
} from '@/lib/live-mixcut/formula/material-folders';
import type { MaterialDragItem } from './types';
import { MATERIAL_DRAG_COUNT_PREFIX } from './material-drop';
import styles from './batch-unified-review.module.css';

export interface BatchReviewPoolDockProps {
  projectId: string;
  batchId: string;
  selectedPlanId: string | null;
  poolAssets: BatchOutputPoolAssetView[];
  focusedAssetId: string | null;
  onSelectFocusedAsset: (assetId: string | null) => void;
  onPreviewAsset: (asset: BatchOutputPoolAssetView | null) => void;
  onAssetImported?: () => void;
}

function BatchReviewPoolDock({
  projectId,
  selectedPlanId,
  poolAssets,
  focusedAssetId,
  onSelectFocusedAsset,
  onPreviewAsset,
  onAssetImported,
}: BatchReviewPoolDockProps) {
  const [folder, setFolder] = useState<FormulaMaterialFolderQuery>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Hover scrub state per card
  const [scrubbingAssetId, setScrubbingAssetId] = useState<string | null>(null);
  const [scrubRatio, setScrubRatio] = useState<number>(0);
  const hoverVideoRef = useRef<HTMLVideoElement | null>(null);

  const folders = useMemo(() => {
    const groups = new Map<FormulaMaterialFolderQuery, BatchOutputPoolAssetView[]>();
    groups.set('all', poolAssets);
    for (const { id } of FORMULA_MATERIAL_FOLDERS) groups.set(id, []);
    groups.set('uncategorized', []);
    for (const asset of poolAssets) {
      if (!asset.folders?.length) groups.get('uncategorized')!.push(asset);
      else for (const id of asset.folders) groups.get(id)?.push(asset);
    }
    return groups;
  }, [poolAssets]);
  const filteredAssets = folders.get(folder)!;
  const selectedAssets = useMemo(
    () => poolAssets.filter(asset => selectedIds.includes(asset.assetId)),
    [poolAssets, selectedIds],
  );
  // 拖拽按素材池当前顺序携带，落轨时按这个顺序连续插入。
  const dragItem = (asset: BatchOutputPoolAssetView): MaterialDragItem => ({
    assetId: asset.assetId,
    contentFingerprint: asset.contentFingerprint,
    displayName: asset.displayName,
    durationSec: asset.durationSec,
    thumbnailUrl: asset.thumbnailUrl,
    previewUrl: asset.previewUrl,
  });

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const formData = new FormData();
      for (let i = 0; i < files.length; i++) {
        formData.append('files', files[i]);
      }
      const response = await fetch(`/api/live-mixcut/assets/import?projectId=${encodeURIComponent(projectId)}`, {
        method: 'POST',
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || `上传失败 (${response.status})`);
      }
      if (data.assetIds?.length) {
        await onAssetImported?.();
        setFolder('all');
        setSelectedIds([]);
      }
      if (data.errors?.length) setUploadError(data.errors.map((item: { filename: string; message: string }) => `${item.filename}：${item.message}`).join('；'));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>, asset: BatchOutputPoolAssetView) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setScrubbingAssetId(asset.assetId);
    setScrubRatio(ratio);
    if (hoverVideoRef.current && Number.isFinite(hoverVideoRef.current.duration) && hoverVideoRef.current.duration > 0) {
      hoverVideoRef.current.currentTime = ratio * hoverVideoRef.current.duration;
    }
  };

  const handlePointerLeave = () => {
    setScrubbingAssetId(null);
    setScrubRatio(0);
    if (hoverVideoRef.current) {
      hoverVideoRef.current.pause();
    }
  };

  return (
    <section className={`${styles.dock} h-full`} aria-label="素材池">
      {/* v14:素材池标题 + 添加素材 */}
      <div className={styles.dockHead}>
        <h3 className="text-xs font-semibold text-ink">素材池 · 本项目</h3>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp4,.mov,.avi,.webm,video/*"
            multiple
            className="hidden"
            onChange={handleUpload}
          />
          <button
            type="button"
            className="btn-primary flex h-7 items-center gap-1 px-2.5 text-[11px]"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="plus" size={12} />
            <span>{uploading ? '导入中…' : '添加素材'}</span>
          </button>
        </div>
      </div>

      {selectedAssets.length > 0 && (
        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md bg-accent/10 px-2 py-1 text-[10px] text-accent">
          <span>已选 {selectedAssets.length} 条 · 拖任意已选卡片到时间轴，按顺序插入</span>
          <button type="button" className="shrink-0 underline" onClick={() => setSelectedIds([])}>清空</button>
        </div>
      )}

      {uploadError && (
        <div className="bg-fail/10 px-3 py-1.5 text-xs text-fail flex items-center justify-between">
          <span>{uploadError}</span>
          <button type="button" onClick={() => setUploadError(null)}>×</button>
        </div>
      )}

      <div className={styles.poolBrowser}>
        <nav aria-label="素材文件夹" className={styles.poolFolders}>
          {Array.from(folders, ([id, items]) => (
            <button key={id} type="button" aria-pressed={folder === id}
              onClick={() => {
                if (folder === id) return;
                setFolder(id);
                setSelectedIds([]);
                setScrubbingAssetId(null);
              }}>
              <Icon name={id === 'all' ? 'grid' : 'folder'} size={13} />
              <span>{formulaMaterialFolderLabel(id)}</span>
              <small>{items.length}</small>
            </button>
          ))}
        </nav>
        <div className={styles.poolGrid} key={folder} aria-label={formulaMaterialFolderLabel(folder)}>
          {filteredAssets.map((asset) => {
            const isFocused = focusedAssetId === asset.assetId;
            // v14 卡片用量:视频轨道引用总次数与涉及成片数(封面不计入,全批次口径)
            const totalUses = Object.values(asset.useCountByPlanId).reduce((sum, count) => sum + count, 0);
            const filmCount = Object.values(asset.useCountByPlanId).filter((count) => count > 0).length;
            const isCover = selectedPlanId ? asset.coverUsedByPlanIds.includes(selectedPlanId) : false;
            const isScrubbing = scrubbingAssetId === asset.assetId;
            const currentTimeSec = (asset.durationSec ?? 0) * scrubRatio;

            return (
              <article
                key={asset.assetId}
                className={`${styles.poolCard} ${isFocused ? styles.poolCardFocused : ''}`}
                draggable
                onDragStart={(e) => {
                  // 拖已选中的卡片时带上全部已选素材；拖未选中的卡片只带它自己。
                  const picked = selectedIds.includes(asset.assetId) && selectedAssets.length > 1 ? selectedAssets : [asset];
                  const items = picked.map(dragItem);
                  e.dataTransfer.setData('application/json', JSON.stringify(items));
                  // 悬停阶段读不到数据内容；把条数编码进类型名，时间轴据此给出正确的插入提示。
                  e.dataTransfer.setData(`${MATERIAL_DRAG_COUNT_PREFIX}${items.length}`, '1');
                  e.dataTransfer.effectAllowed = 'copyMove';
                }}
              >
                <div
                  className={`${styles.poolPoster} ${isScrubbing ? styles.poolPosterHover : ''}`}
                  onPointerMove={(e) => handlePointerMove(e, asset)}
                  onPointerLeave={handlePointerLeave}
                >
                  <label className="absolute right-1.5 top-1.5 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-black/60"
                    title="勾选后可与其他素材一起拖入时间轴">
                    <input
                      type="checkbox"
                      aria-label={`选择素材 ${asset.displayName}`}
                      className="h-3.5 w-3.5 cursor-pointer accent-[var(--color-accent)]"
                      checked={selectedIds.includes(asset.assetId)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSelectedIds(current => checked
                          ? [...new Set([...current, asset.assetId])]
                          : current.filter(id => id !== asset.assetId));
                      }}
                    />
                  </label>
                  {asset.thumbnailUrl ? (
                    <ReviewThumbnail src={asset.thumbnailUrl} alt={asset.displayName} draggable={false} />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[10px] text-ink-tertiary">
                      无封面
                    </div>
                  )}

                  {isScrubbing && asset.previewUrl && (
                    <video
                      ref={hoverVideoRef}
                      onLoadedMetadata={event => { event.currentTarget.currentTime = scrubRatio * event.currentTarget.duration; }}
                      src={asset.previewUrl}
                      muted
                      playsInline
                      preload="metadata"
                      className={styles.poolPosterVideo}
                    />
                  )}

                  {isScrubbing && (
                    <>
                      <div className={styles.poolPosterScrubBar}>
                        <div
                          className={styles.poolPosterScrubProgress}
                          style={{ width: `${scrubRatio * 100}%` }}
                        />
                      </div>
                      <span className={styles.poolPosterTimeTag}>
                        {Math.floor(currentTimeSec / 60)}:{(currentTimeSec % 60).toFixed(1).padStart(4, '0')}
                      </span>
                    </>
                  )}

                  <span className="absolute top-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[9px] font-medium text-white">
                    {asset.needsManualRange ? '待设有效片段'
                      : asset.usableInUs != null && asset.usableOutUs != null
                        ? `有效 ${((asset.usableOutUs - asset.usableInUs) / 1e6).toFixed(1)}s`
                        : asset.durationSec != null ? `${asset.durationSec.toFixed(1)}s` : '未知'}
                  </span>
                </div>

                <div className={styles.poolCardBody}>
                  <h4 className="truncate text-xs font-medium text-ink" title={asset.displayName}>
                    {asset.displayName}
                  </h4>

                  <div className="flex flex-wrap items-center gap-1 text-[9px] text-ink-tertiary">
                    <span>
                      已用 {totalUses} 次 · {filmCount} 条成片
                    </span>
                    {isCover && (
                      <span className="rounded-full bg-accent/10 px-1.5 py-0.2 text-accent">
                        当前封面
                      </span>
                    )}
                  </div>

                  <div className={styles.poolCardActions}>
                    <button
                      type="button"
                      className={styles.poolCardButton}
                      onClick={() => onPreviewAsset(asset)}
                    >
                      <span aria-hidden="true" className={styles.poolPlayIcon}>▶</span>预览
                    </button>
                    <button
                      type="button"
                      className={styles.poolCardButton}
                      aria-pressed={isFocused}
                      title={isFocused ? '取消时间轴上的红色高亮' : '用红色高亮时间轴中使用此素材的所有片段'}
                      onClick={() => onSelectFocusedAsset(isFocused ? null : asset.assetId)}
                    >
                      {isFocused ? '取消高亮' : '高亮定位'}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}

          {filteredAssets.length === 0 && (
            <div className="col-span-full py-12 text-center text-xs text-ink-tertiary">
              {poolAssets.length ? '这个文件夹还没有素材' : '暂无素材，可点击「添加素材」导入视频'}
            </div>
          )}
        </div>
      </div>
      <div className={styles.poolFooter}>
        <span className="text-[10px] text-ink-tertiary">悬停浏览画面 · 拖入时间轴剪辑</span>
      </div>
    </section>
  );
}

export default memo(BatchReviewPoolDock);
