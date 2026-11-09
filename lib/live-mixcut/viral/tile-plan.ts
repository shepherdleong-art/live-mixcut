/**
 * 详情页长图切片计划：宽 1024、约 1024 高、上下重叠 12%。
 *
 * 只做纯计算，不 import sharp，也不读文件；客户端估算「提取卖点」的调用次数时
 * 可以直接 import 这里。真正的像素裁剪在 tiling.ts。
 */

export const VIRAL_TILE_LIMITS = {
  /** 切片宽度：详情页按 1024 宽读，太宽会糊、太窄看不清小字。 */
  maxTileWidth: 1024,
  /** 基础切片高度；切片总数超过单次上限时按比例加大。 */
  baseTileHeight: 1024,
  /** 上下重叠比例：保证跨切片的一句话不被切断。 */
  verticalOverlapRatio: 0.12,
  /** 单次提取最多带多少张切片（供应商硬限制 50）。 */
  maxTilesPerPage: 50,
  /** 加大切片高度的尝试次数；超过说明图片太长，应拆成多张导入。 */
  maxHeightAttempts: 6,
  /** 切片统一转 JPEG，控制体积。 */
  jpegQuality: 82,
} as const;

export interface ViralTileSlice {
  /** 从 0 开始、按从上到下顺序。 */
  index: number;
  /** 在缩放后页面坐标系里的上边距。 */
  top: number;
  height: number;
}

export interface ViralTilePlan {
  /** 缩放后的宽度（不大于源图宽）。 */
  tileWidth: number;
  /** 缩放后的整页高度。 */
  scaledHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  tileHeight: number;
  overlap: number;
  step: number;
  slices: ViralTileSlice[];
  /** 是否因为超过单次张数上限加大了切片高度。 */
  degraded: boolean;
}

export interface ViralTilePlanOptions {
  maxTileWidth?: number;
  baseTileHeight?: number;
  verticalOverlapRatio?: number;
  maxTilesPerPage?: number;
}

const positive = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`详情页图片尺寸无效：${label}`);
  return Math.floor(value);
};

function overlapOf(tileHeight: number, ratio: number): number {
  return Math.max(0, Math.min(tileHeight - 1, Math.round(tileHeight * ratio)));
}

function sliceCount(scaledHeight: number, tileHeight: number, overlap: number): number {
  const step = Math.max(1, tileHeight - overlap);
  return Math.max(1, Math.ceil(Math.max(1, scaledHeight - overlap) / step));
}

/**
 * 计算切片计划。缩放规则与导入时记录的原图宽高一致：宽取 `min(maxTileWidth, 源宽)`，
 * 高按同比例缩放，因此长图和窄图都不会被拉变形。
 */
export function planDetailPageTiles(sourceWidth: number, sourceHeight: number, options: ViralTilePlanOptions = {}): ViralTilePlan {
  const width = positive(sourceWidth, '宽度');
  const height = positive(sourceHeight, '高度');
  const limits = {
    maxTileWidth: options.maxTileWidth ?? VIRAL_TILE_LIMITS.maxTileWidth,
    baseTileHeight: options.baseTileHeight ?? VIRAL_TILE_LIMITS.baseTileHeight,
    verticalOverlapRatio: options.verticalOverlapRatio ?? VIRAL_TILE_LIMITS.verticalOverlapRatio,
    maxTilesPerPage: options.maxTilesPerPage ?? VIRAL_TILE_LIMITS.maxTilesPerPage,
  };
  const tileWidth = Math.max(1, Math.min(limits.maxTileWidth, width));
  const scaledHeight = Math.max(1, Math.round(tileWidth * height / width));
  let tileHeight = Math.max(1, limits.baseTileHeight);
  for (let attempt = 0; attempt < VIRAL_TILE_LIMITS.maxHeightAttempts; attempt += 1) {
    const overlap = overlapOf(tileHeight, limits.verticalOverlapRatio);
    const count = sliceCount(scaledHeight, tileHeight, overlap);
    if (count <= limits.maxTilesPerPage || tileHeight >= scaledHeight) {
      return buildPlan({ width, height, tileWidth, scaledHeight, tileHeight, overlap, count, degraded: tileHeight > limits.baseTileHeight });
    }
    tileHeight = Math.round(tileHeight * 1.35);
  }
  throw new Error(`详情页 ${width}×${height} 即使加大切片高度仍超过单次 ${limits.maxTilesPerPage} 张，请拆成多张图片后重试`);
}

function buildPlan(input: {
  width: number; height: number; tileWidth: number; scaledHeight: number;
  tileHeight: number; overlap: number; count: number; degraded: boolean;
}): ViralTilePlan {
  const step = Math.max(1, input.tileHeight - input.overlap);
  const slices: ViralTileSlice[] = [];
  for (let index = 0; index < input.count; index += 1) {
    const top = Math.min(Math.max(0, index * step), Math.max(0, input.scaledHeight - input.tileHeight));
    slices.push({ index, top, height: Math.min(input.tileHeight, input.scaledHeight - top) });
  }
  return {
    sourceWidth: input.width,
    sourceHeight: input.height,
    tileWidth: input.tileWidth,
    scaledHeight: input.scaledHeight,
    tileHeight: input.tileHeight,
    overlap: input.overlap,
    step,
    slices,
    degraded: input.degraded,
  };
}
