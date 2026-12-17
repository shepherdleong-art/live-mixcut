'use client';

import type { CoverRecommendationResult } from '@/lib/live-mixcut/formula/cover-recommendations';

export interface CoverRecommendationChoice {
  assetId: string;
  timeUs: number;
}

interface BatchCoverRecommendationsProps {
  recommendations?: CoverRecommendationResult | null;
  currentAssetId?: string | null;
  currentTimeUs?: number;
  disabled?: boolean;
  compact?: boolean;
  onChoose?: (choice: CoverRecommendationChoice) => void;
}

/**
 * 只读推荐列表。选择只把候选带入既有封面精调草稿，不直接写库、不改标题/构图。
 * 产品边缘、遮挡和标题安全不在纯启发式判断范围内，必须人工看目标画幅预览。
 */
export default function BatchCoverRecommendations({
  recommendations,
  currentAssetId,
  currentTimeUs,
  disabled = false,
  compact = false,
  onChoose,
}: BatchCoverRecommendationsProps) {
  const available = (recommendations?.candidates ?? []).filter(candidate => candidate.available && candidate.timeUs != null);
  const shown = available.slice(0, compact ? 3 : 5);
  const emptyMessage = recommendations == null
    ? '当前版本未提供封面推荐，仍可手动选择素材、截帧、标题与构图'
    : recommendations.unavailableReason || '暂无可靠推荐，仍可手动选择素材、截帧、标题与构图';

  return (
    <section
      aria-label="推荐全景与推荐封面（只读参考）"
      data-testid="cover-recommendations"
      className={`space-y-2 rounded-lg border border-hairline bg-surface-subtle ${compact ? 'p-2' : 'p-3'}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-ink">推荐全景 / 推荐封面</h3>
        <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-[10px] text-ink-tertiary">只读参考</span>
      </div>

      {shown.length > 0 ? (
        <ul className="space-y-1.5">
          {shown.map(candidate => {
            const timeUs = candidate.timeUs as number;
            const current = candidate.assetId === currentAssetId && timeUs === currentTimeUs;
            return (
              <li key={candidate.assetId}>
                <button
                  type="button"
                  disabled={disabled || !onChoose}
                  aria-label={`将推荐封面「${candidate.displayName}」带入精调，建议截帧 ${(timeUs / 1_000_000).toFixed(2)} 秒`}
                  title="带入封面精调草稿，尚未保存"
                  className="w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-left transition-colors hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => onChoose?.({ assetId: candidate.assetId, timeUs })}
                >
                  <span className="flex items-start justify-between gap-2">
                    <strong className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink">{candidate.displayName}</strong>
                    {current && <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">当前</span>}
                  </span>
                  <span className="mt-0.5 block text-[10px] text-ink-secondary">
                    建议截帧 {(timeUs / 1_000_000).toFixed(2)}s · 带入精调后仍需人工确认应用
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-ink-tertiary">{candidate.reason}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p role="status" data-testid="cover-recommendations-empty" className={`${compact ? 'text-[10px]' : 'text-xs'} leading-relaxed text-ink-secondary`}>
          {emptyMessage}。可直接使用“封面精调”手动选择素材、截帧、标题与构图。
        </p>
      )}

      {available.length > shown.length && (
        <p className="text-[10px] leading-relaxed text-ink-tertiary">
          仅展示前 {shown.length} 个候选；其余素材仍可在“封面精调”里手动选择。
        </p>
      )}
      <p className="text-[10px] leading-relaxed text-ink-tertiary">
        仅按已有全景／整体外观标注、画面描述与成片使用排序，不代表产品边缘、遮挡或标题安全已通过检查；请在目标画幅中人工核对。
      </p>
    </section>
  );
}
