'use client';

import ReviewThumbnail from './ReviewThumbnail';

import { memo, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useReviewImport } from './useReviewImport';
import type { BatchOutputPoolAssetView } from '@/lib/live-mixcut/output-arrangement';
import {
  FORMULA_MATERIAL_FOLDERS, formulaMaterialFolderLabel, type FormulaMaterialFolderQuery,
} from '@/lib/live-mixcut/formula/material-folders';
import type { MaterialDragItem } from './types';
import { MATERIAL_DRAG_COUNT_PREFIX } from './material-drop';
import {
  filterPoolAssetsBySearch, poolDecisionLabel, sortPoolAssetsByRecommendation,
  type PoolRecommendationState, type PoolViewMode,
} from './review-ui-state';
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
  /** 父组件按当前选中镜头/缺镜句投影的智能推荐；缺失/不可用时仍可全部浏览和手动剪辑。 */
  recommendation?: PoolRecommendationState | null;
}

function BatchReviewPoolDock({
  batchId,
  selectedPlanId,
  poolAssets,
  focusedAssetId,
  onSelectFocusedAsset,
  onPreviewAsset,
  onAssetImported,
  recommendation,
}: BatchReviewPoolDockProps) {
  const { desktop, importing, importError, setImportError, importNotice, setImportNotice, choose } =
    useReviewImport(batchId, selectedPlanId);
  const [folder, setFolder] = useState<FormulaMaterialFolderQuery>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // 智能推荐是局部展示模式：只改变当前列表的排序/标记，独立于文件夹、搜索与多选。
  const [viewMode, setViewMode] = useState<PoolViewMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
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
  const folderAssets = folders.get(folder)!;
  const recommendationContext = recommendation?.status === 'ready' ? recommendation.context : null;
  // 搜索/文件夹始终只筛选展示，切换推荐不清空它们；推荐模式只对当前筛选结果排序并加标记。
  const searchedAssets = useMemo(
    () => filterPoolAssetsBySearch(folderAssets, searchQuery, recommendationContext?.codesByAssetId),
    [folderAssets, searchQuery, recommendationContext],
  );
  const displayedAssets = useMemo(
    () => (viewMode === 'recommended' ? sortPoolAssetsByRecommendation(searchedAssets, recommendationContext) : searchedAssets),
    [viewMode, searchedAssets, recommendationContext],
  );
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

  const addMaterial = () => choose(async () => {
    await onAssetImported?.();
    setFolder('all');
    setImportNotice('素材池已刷新。');
  });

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
        {desktop && <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-primary flex h-7 items-center gap-1 px-2.5 text-[11px]"
            disabled={importing || !batchId?.trim() || !selectedPlanId?.trim()}
            aria-label="添加素材"
            onClick={() => { void addMaterial(); }}
          >
            <Icon name="plus" size={12} />
            <span>{importing ? '选择中…' : '添加素材'}</span>
          </button>
        </div>}
      </div>

      {selectedAssets.length > 0 && (
        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md bg-accent/10 px-2 py-1 text-[10px] text-accent">
          <span>已选 {selectedAssets.length} 条 · 拖任意已选卡片到时间轴，按顺序插入</span>
          <button type="button" className="shrink-0 underline" onClick={() => setSelectedIds([])}>清空</button>
        </div>
      )}

      {importNotice && (
        <p role="status" data-testid="review-pool-import-notice"
          className="bg-ok/10 px-3 py-1.5 text-xs text-ok">{importNotice}</p>
      )}
      {importError && (
        <div role="alert" data-testid="review-pool-import-error"
          className="bg-fail/10 px-3 py-1.5 text-xs text-fail flex items-center justify-between">
          <span>{importError}</span>
          <button type="button" aria-label="关闭添加素材错误" onClick={() => setImportError('')}>×</button>
        </div>
      )}

      <div className="flex shrink-0 flex-col gap-1.5 border-b border-hairline px-2.5 py-2">
        <div className="flex items-center gap-1" role="group" aria-label="素材池视图">
          <button
            type="button"
            data-testid="pool-mode-recommended"
            aria-pressed={viewMode === 'recommended'}
            className={`h-6 rounded-md px-2 text-[11px] font-medium transition ${viewMode === 'recommended'
              ? 'bg-accent/15 text-accent' : 'bg-surface-subtle text-ink-secondary hover:text-ink'}`}
            onClick={() => setViewMode('recommended')}
            title="选中镜头或缺镜句后查看推荐排序/理由；不限制手动选择，也不改搜索、文件夹或多选"
          >
            智能推荐
          </button>
          <button
            type="button"
            data-testid="pool-mode-all"
            aria-pressed={viewMode === 'all'}
            className={`h-6 rounded-md px-2 text-[11px] font-medium transition ${viewMode === 'all'
              ? 'bg-accent/15 text-accent' : 'bg-surface-subtle text-ink-secondary hover:text-ink'}`}
            onClick={() => setViewMode('all')}
            title="切回全部素材原顺序；搜索、文件夹与多选保持不变"
          >
            全部素材
          </button>
          <span className="ml-auto truncate text-[10px] text-ink-tertiary" title="推荐只在展示层排序与标记，合格判断来自本版配镜依据">
            {viewMode === 'recommended' ? '仅排序/标记' : `${displayedAssets.length}/${folderAssets.length}`}
          </span>
        </div>
        <div className="relative">
          <input
            type="search"
            aria-label="搜索素材"
            data-testid="pool-search"
            placeholder="搜索素材名称 / 编号 / M 编号"
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setSearchQuery('');
              }
            }}
            className="h-7 w-full rounded-lg border border-hairline bg-surface px-2 pr-7 text-xs text-ink focus:outline-none focus:ring-1 focus:ring-accent"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清空素材搜索"
              className="absolute right-1 top-0.5 h-6 px-1.5 text-xs text-ink-tertiary hover:text-ink"
              onClick={() => setSearchQuery('')}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {viewMode === 'recommended' && (
        <div data-testid="pool-recommendation-banner" role="status"
          className="shrink-0 border-b border-hairline bg-surface-subtle px-2.5 py-2 text-[10px] leading-snug text-ink-secondary">
          {recommendation?.status === 'ready' ? (
            <>
              <p className="truncate font-medium text-ink" title={recommendation.context.text}>
                第 {recommendation.context.lineIndex + 1} 句 · {recommendation.context.text || '（本句没有原文）'}
              </p>
              <p className="mt-0.5">
                要求：{recommendation.context.need.action || recommendation.context.need.subject || '见配镜核对'}
                {' · '}合格素材 {recommendation.context.recommendedAssetIds.length} 个
                {recommendation.context.recommendedAssetIds.length > 0 && (
                  <span> · 其中可同声采用 {Object.values(recommendation.context.entriesByAssetId).filter(entry => entry.recommended && entry.applyable).length} 个</span>
                )}
              </p>
              {recommendation.context.recommendedAssetIds.length === 0 ? (
                <p className="mt-0.5 text-warn" data-testid="pool-recommendation-empty">
                  本句暂无合格推荐（候选均已落选或证据不确定）；仍可全部浏览、预览、拖入或换镜，点「全部素材」返回原顺序。
                </p>
              ) : (
                <p className="mt-0.5 text-ink-tertiary">已把合格候选排在前面并标注理由/分数/建议取段；也可切回全部素材按原顺序手动挑选。</p>
              )}
            </>
          ) : recommendation?.status === 'no-candidates' ? (
            <>
              <p className="font-medium text-ink">第 {recommendation.lineIndex + 1} 句 · {recommendation.text || '（本句没有原文）'}</p>
              <p className="mt-0.5 text-warn" data-testid="pool-recommendation-empty">{recommendation.reason}</p>
            </>
          ) : recommendation?.status === 'unavailable' ? (
            <p className="text-warn" data-testid="pool-recommendation-unavailable">{recommendation.reason}</p>
          ) : (
            <p className="text-ink-secondary" data-testid="pool-recommendation-empty">
              {recommendation?.reason ?? '暂无智能推荐信息；仍可浏览全部素材并手动剪辑。'}
            </p>
          )}
          <button
            type="button"
            data-testid="pool-recommendation-show-all"
            className="mt-1 text-accent underline"
            onClick={() => setViewMode('all')}
          >
            查看全部素材（切回原顺序）
          </button>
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
        <div className={styles.poolGrid} key={folder} aria-label={formulaMaterialFolderLabel(folder)}
          data-view-mode={viewMode} data-search-query={searchQuery}>
          {displayedAssets.map((asset) => {
            const recEntry = viewMode === 'recommended' ? recommendationContext?.entriesByAssetId[asset.assetId] : undefined;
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

                  {recEntry && (
                    <div data-testid="pool-rec-badge" data-rec-decision={recEntry.decision} data-rec-asset-id={asset.assetId}
                      className="rounded-md border border-hairline bg-surface-subtle/60 px-1.5 py-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${recEntry.decision === 'eligible'
                          ? 'bg-ok/10 text-ok' : recEntry.decision === 'uncertain' ? 'bg-warn/15 text-warn' : 'bg-fail/10 text-fail'}`}>
                          {poolDecisionLabel(recEntry.decision)} · {recEntry.score} 分
                        </span>
                        {recEntry.takeInUs !== null && recEntry.takeOutUs !== null && (
                          <span className="text-[9px] tabular-nums text-ink-secondary">
                            建议 {(recEntry.takeInUs / 1e6).toFixed(1)}–{(recEntry.takeOutUs / 1e6).toFixed(1)}s
                          </span>
                        )}
                        {recEntry.selected && <span className="rounded-full bg-accent/10 px-1.5 py-0.5 text-[9px] text-accent">本版原选</span>}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[9px] leading-snug text-ink-tertiary"
                        title={[recEntry.reason, recEntry.notApplyableReason].filter(Boolean).join(' · ') || undefined}>
                        {recEntry.reason ?? (recEntry.recommended ? '通过本句核验' : '未通过本句核验')}
                        {recEntry.notApplyableReason && recEntry.notApplyableReason !== recEntry.reason
                          ? ` · 不可一键应用：${recEntry.notApplyableReason}` : ''}
                      </p>
                    </div>
                  )}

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

          {displayedAssets.length === 0 && (
            <div className="col-span-full py-12 text-center text-xs text-ink-tertiary" data-testid="review-pool-empty">
              {searchQuery.trim() && folderAssets.length > 0
                ? `没有匹配「${searchQuery.trim()}」的素材。搜索只筛选展示，清空搜索或切回全部素材可恢复；多选与文件夹不变。`
                : poolAssets.length
                  ? '这个文件夹还没有素材'
                  : desktop
                    ? '暂无素材，可点击「添加素材」从本机选择原片（不复制原片）'
                    : '暂无素材，请在桌面端添加实拍视频。'}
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
