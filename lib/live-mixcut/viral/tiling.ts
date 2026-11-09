/**
 * 详情页长图切片：按 tile-plan.ts 的纯计算计划裁图。
 *
 * 切片计划（尺寸、重叠、单次 50 张）在 tile-plan.ts，客户端估算也用那一份；
 * 这里只负责 sharp 裁图和证据切片选择，不把 sharp 拖进浏览器。
 */
import sharp from 'sharp';
import {
  VIRAL_TILE_LIMITS,
  planDetailPageTiles,
  type ViralTilePlan,
  type ViralTilePlanOptions,
  type ViralTileSlice,
} from './tile-plan.ts';

export { VIRAL_TILE_LIMITS, planDetailPageTiles } from './tile-plan.ts';
export type { ViralTilePlan, ViralTilePlanOptions, ViralTileSlice } from './tile-plan.ts';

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
