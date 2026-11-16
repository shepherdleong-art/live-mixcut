/**
 * 「提取卖点」开始前的预估：按详情页张数和切出来的切片数估算看图调用次数和大概时间。
 *
 * 纯函数、不依赖 sharp 和数据库，客户端可以直接 import（切片计划来自 tile-plan.ts）。
 * 口径按规格：提卖点约 10～20 次看图调用；这里按每 6 张切片 1 次提取 + 证据核验/整理估算区间。
 */
import { planDetailPageTiles } from './tile-plan.ts';

/** 和 selling-points.ts 的 TILE_BATCH_SIZE 一致：每次看图调用最多带 6 张切片。 */
export const VIRAL_EXTRACT_TILES_PER_CALL = 6;
/** 看图提取与证据复看的共享并发上限；沿用 creative studio 的 4 路做法。 */
export const VIRAL_EXTRACT_CONCURRENCY = 4;
/** 每次看图调用按 20 秒估（含排队）。 */
export const VIRAL_EXTRACT_SECONDS_PER_CALL = 20;
export const VIRAL_EXTRACT_ESTIMATE_VERSION = 'viral-extract-estimate/1';

export interface ViralExtractEstimatePage {
  width: number;
  height: number;
}

export interface ViralExtractEstimate {
  pageCount: number;
  /** 所有详情页按切片计划切出来的总张数。 */
  tileCount: number;
  /** 看图调用次数区间（提取 + 证据核验 + 整理）。 */
  callsMin: number;
  callsMax: number;
  secondsMin: number;
  secondsMax: number;
  /** 给界面直接显示的一句话。 */
  text: string;
}

/** 估算「提取卖点」的看图调用和耗时；没有详情页时返回 0。 */
export function estimateViralSellingPointExtraction(
  pages: readonly ViralExtractEstimatePage[],
): ViralExtractEstimate {
  let pageCount = 0;
  let tileCount = 0;
  let extractCalls = 0;
  for (const page of pages) {
    // 尺寸不合法的图片在导入时就会被拦；这里防御性跳过，不影响其他页的估算。
    try {
      const plan = planDetailPageTiles(page.width, page.height);
      pageCount += 1;
      tileCount += plan.slices.length;
      extractCalls += Math.max(1, Math.ceil(plan.slices.length / VIRAL_EXTRACT_TILES_PER_CALL));
    } catch {
      // 跳过尺寸无效的页。
    }
  }
  if (!pageCount) {
    return {
      pageCount: 0, tileCount: 0, callsMin: 0, callsMax: 0, secondsMin: 0, secondsMax: 0,
      text: '还没有详情页，先导入详情页再提取。',
    };
  }
  // 提取之外还有：可疑卖点的证据复看（每页 0～2 次）和最后的整理（1～2 次）。
  const callsMin = extractCalls + Math.max(1, Math.ceil(extractCalls * 0.3));
  const callsMax = extractCalls + Math.max(2, Math.ceil(extractCalls * 1.2));
  // 独立看图/复看最多 4 路并发；整理与跨页阶段仍串行，因此这里只作粗略区间。
  const secondsMin = Math.ceil(callsMin / VIRAL_EXTRACT_CONCURRENCY) * VIRAL_EXTRACT_SECONDS_PER_CALL;
  const secondsMax = Math.ceil(callsMax / VIRAL_EXTRACT_CONCURRENCY) * VIRAL_EXTRACT_SECONDS_PER_CALL;
  const minutesMin = Math.max(1, Math.round(secondsMin / 60));
  const minutesMax = Math.max(minutesMin, Math.round(secondsMax / 60));
  return {
    pageCount,
    tileCount,
    callsMin,
    callsMax,
    secondsMin,
    secondsMax,
    text: `预计看图调用 ${callsMin}～${callsMax} 次，大约 ${minutesMin}～${minutesMax} 分钟。`,
  };
}
