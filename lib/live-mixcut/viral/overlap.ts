/**
 * 成片重合度：素材重合 70% + 顺序 20%。
 *
 * 配镜报告（planner）和导入脚本表的基线（review）都用这一份公式，避免各写一套口径。
 * 配乐 5% 和封面底图 5% 在审脚本表时还没定，调用方按 0 算。
 * 纯函数：不读库、不碰文件。
 */

/** 素材重合权重（共用编号数 ÷ 较短成片的镜头数）。 */
export const VIRAL_OVERLAP_MATERIAL_WEIGHT = 0.7;
/** 顺序权重（最长公共子序列 ÷ 较短成片的镜头数）。 */
export const VIRAL_OVERLAP_ORDER_WEIGHT = 0.2;

/** 两个编号序列的最长公共子序列长度。 */
export function longestCommonSubsequence(left: readonly string[], right: readonly string[]): number {
  const row = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j += 1) {
      const previous = row[j]!;
      row[j] = left[i - 1] === right[j - 1] ? diagonal + 1 : Math.max(row[j]!, row[j - 1]!);
      diagonal = previous;
    }
  }
  return row[right.length]!;
}

/** 左边有多少个编号也出现在右边（同编号在左边出现几次就算几个）。 */
export function sharedCodeCount(left: readonly string[], right: readonly string[]): number {
  const rightSet = new Set(right);
  return left.filter(code => rightSet.has(code)).length;
}

export interface ViralPairOverlap {
  /** 重合度百分比，四舍五入到整数。 */
  overlapPct: number;
  /** 共用编号数（含重复出现）。 */
  sharedCodes: number;
  /** 较短那一条的镜头数；空成片为 0。 */
  shortestLength: number;
  materialPct: number;
  orderPct: number;
}

/** 一对成片的素材重合和顺序重合；口径与现有脚本表的基线一致。 */
export function pairOverlap(leftCodes: readonly string[], rightCodes: readonly string[]): ViralPairOverlap {
  const shortestLength = Math.min(leftCodes.length, rightCodes.length);
  const sharedCodes = sharedCodeCount(leftCodes, rightCodes);
  const materialPct = shortestLength ? sharedCodes / shortestLength : 0;
  const orderPct = shortestLength ? longestCommonSubsequence(leftCodes, rightCodes) / shortestLength : 0;
  return {
    overlapPct: Math.round(
      (VIRAL_OVERLAP_MATERIAL_WEIGHT * materialPct + VIRAL_OVERLAP_ORDER_WEIGHT * orderPct) * 100,
    ),
    sharedCodes,
    shortestLength,
    materialPct,
    orderPct,
  };
}

/** 重合度达到多少就提醒审片人（配乐、封面按 0 算的情况下）。 */
export const VIRAL_OVERLAP_WARN_PCT = 70;
