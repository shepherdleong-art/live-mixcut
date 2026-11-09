/**
 * 详情页长图切片：宽 1024、约 1024 高、上下重叠 12%。
 *
 * 切片计划是纯函数，不读文件、不碰模型，方便单独测；真正的像素裁剪另走 sharp。
 * 规格：`.scratch/爆文脚本配镜/spec.md` 第 2 节（单次超过 50 张时自动加大切片高度）。
 */
import sharp from 'sharp';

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

export interface ViralDetailTile {
  /** 整页内的 1-based 切片编号，模型引用切片时用这个编号。 */
  index: number;
  mimeType: 'image/jpeg';
  imageBase64: string;
  width: number;
  height: number;
  top: number;
}

/** 按计划里的某一片裁图；超大长图不物化整页缩放结果，峰值内存只与单片相关。 */
async function renderTile(filePath: string, sourceWidth: number, sourceHeight: number,
  plan: ViralTilePlan, slice: ViralTileSlice): Promise<ViralDetailTile> {
  const ratio = sourceHeight / plan.scaledHeight;
  const sourceTop = Math.max(0, Math.min(sourceHeight - 1, Math.floor(slice.top * ratio)));
  const sourceBottom = Math.max(sourceTop + 1, Math.min(sourceHeight, Math.ceil((slice.top + slice.height) * ratio)));
  const buffer = await sharp(filePath)
    .extract({ left: 0, top: sourceTop, width: sourceWidth, height: sourceBottom - sourceTop })
    .resize({ width: plan.tileWidth, height: slice.height, fit: 'fill' })
    .jpeg({ quality: VIRAL_TILE_LIMITS.jpegQuality })
    .toBuffer();
  return {
    index: slice.index + 1,
    mimeType: 'image/jpeg',
    imageBase64: buffer.toString('base64'),
    width: plan.tileWidth,
    height: slice.height,
    top: slice.top,
  };
}

/**
 * 按切片计划裁出 JPEG。超大长图不物化整页缩放结果，而是每片从源图裁剪后缩放，
 * 峰值内存只与单片相关（参考 creative studio 的条带管线）。
 */
export async function tileDetailImage(filePath: string, options: ViralTilePlanOptions = {}): Promise<{
  width: number;
  height: number;
  plan: ViralTilePlan;
  tiles: ViralDetailTile[];
}> {
  const metadata = await sharp(filePath).metadata();
  const width = Number(metadata.width);
  const height = Number(metadata.height);
  if (!width || !height) throw new Error('无法读取详情页图片尺寸，请确认文件未损坏');
  const plan = planDetailPageTiles(width, height, options);
  const tiles: ViralDetailTile[] = [];
  for (const slice of plan.slices) tiles.push(await renderTile(filePath, width, height, plan, slice));
  return { width, height, plan, tiles };
}

/**
 * 只重切指定的几片（证据预览用）：不把整页 42 张切片都算一遍、更不落盘。
 * 编号是整页的 1-based 切片编号，越界编号直接忽略。
 */
export async function sliceDetailImageTiles(filePath: string, tileIndexes: readonly number[], options: ViralTilePlanOptions = {}): Promise<{
  width: number; height: number; plan: ViralTilePlan; tiles: ViralDetailTile[];
}> {
  const metadata = await sharp(filePath).metadata();
  const width = Number(metadata.width);
  const height = Number(metadata.height);
  if (!width || !height) throw new Error('无法读取详情页图片尺寸，请确认文件未损坏');
  const plan = planDetailPageTiles(width, height, options);
  const wanted = [...new Set(tileIndexes)].filter(index => index >= 1 && index <= plan.slices.length).sort((left, right) => left - right);
  const tiles: ViralDetailTile[] = [];
  for (const index of wanted) tiles.push(await renderTile(filePath, width, height, plan, plan.slices[index - 1]!));
  return { width, height, plan, tiles };
}

/** 模型按 prompt 约定回 1-based 的「第几张」或 `tile_N`；解析失败时返回 null，不猜。 */
export function parseViralTileRef(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value >= 1 ? value - 1 : null;
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(?:tile[_-]?)?([1-9]\d*)$/i);
  if (!match) return null;
  return Number.parseInt(match[1]!, 10) - 1;
}

/** 证据复看只看卖点提到的切片和相邻各一片，避免一次请求带上整页几十张图。 */
export function selectViralEvidenceTiles(tiles: readonly ViralDetailTile[], tileRefs: readonly string[], radius = 1): ViralDetailTile[] {
  const wanted = new Set<number>();
  for (const ref of tileRefs) {
    const index = parseViralTileRef(ref);
    if (index === null) continue;
    for (let offset = index - radius; offset <= index + radius; offset += 1) {
      if (offset >= 0 && offset < tiles.length) wanted.add(offset);
    }
  }
  if (!wanted.size && tiles.length) wanted.add(0);
  return [...wanted].sort((left, right) => left - right).map(index => tiles[index]!);
}
