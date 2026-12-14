import { FINAL_EDIT_FPS } from '../../../lib/media-core/render-contract.ts';
import type { BatchOutputPoolAssetView } from '../../../lib/live-mixcut/output-arrangement.ts';

type ClipPosition = { clipId: string; timelineStartUs: number; timelineEndUs: number };

export interface MaterialDropTarget {
  planId: string;
  type: 'replace' | 'insert' | 'append';
  clipId?: string;
  afterClipId?: string | null;
  timelineStartUs?: number;
}

/** 悬停阶段浏览器不允许读取拖拽数据，素材池把条数编码在自定义 MIME 类型名里。 */
export const MATERIAL_DRAG_COUNT_PREFIX = 'application/x-live-mixcut-count-';
/** 插入片段最短 0.5 秒；默认取用 3 秒。 */
export const MATERIAL_DROP_MIN_US = 500_000;
export const MATERIAL_DROP_MAX_US = 3_000_000;

/** 空白视频轨道的坐标已经扣除轨道左侧位置（含水平滚动）。 */
export function materialDropInGap(clips: ClipPosition[], offsetPx: number, zoom: number) {
  const frame = Math.round(Math.max(0, offsetPx) / zoom * FINAL_EDIT_FPS);
  const timelineStartUs = Math.round(frame * 1_000_000 / FINAL_EDIT_FPS);
  if (clips.some(clip => timelineStartUs >= clip.timelineStartUs && timelineStartUs < clip.timelineEndUs)) return null;
  const previous = clips.filter(clip => clip.timelineEndUs <= timelineStartUs).at(-1);
  return {
    type: clips.some(clip => clip.timelineStartUs > timelineStartUs) ? 'insert' as const : 'append' as const,
    afterClipId: previous?.clipId ?? null,
    timelineStartUs,
  };
}

/** 从拖拽 MIME 类型里读出本次素材条数；未携带时按单条处理。 */
export function materialDragCount(types: readonly string[]): number {
  for (const type of types) {
    const match = /^application\/x-live-mixcut-count-(\d+)$/u.exec(type);
    if (match) return Math.min(50, Math.max(1, Number(match[1])));
  }
  return 1;
}

/**
 * 多条素材落到片段上只能插入；返回该片段前的插入锚点。
 * 替换/插入/追加三种落点共用同一份锚点计算。
 */
export function materialInsertAnchor(clips: ClipPosition[], target: MaterialDropTarget) {
  if (target.type === 'replace' && target.clipId) {
    const index = clips.findIndex(clip => clip.clipId === target.clipId);
    const clip = clips[index];
    if (!clip) return null;
    return { afterClipId: clips[index - 1]?.clipId ?? null, timelineStartUs: clip.timelineStartUs };
  }
  if (target.type === 'append' && target.timelineStartUs === undefined) {
    return { afterClipId: clips.at(-1)?.clipId ?? null, timelineStartUs: undefined };
  }
  return {
    afterClipId: target.afterClipId ?? (target.type === 'append' ? clips.at(-1)?.clipId ?? null : null),
    timelineStartUs: target.timelineStartUs,
  };
}

/** 插入默认取 3 秒且不超过素材本身，按成片帧率对齐；不足 0.5 秒时由调用方拒绝。 */
export function materialInsertDurationUs(durationSec: number | null): number {
  const assetUs = durationSec != null && Number.isFinite(durationSec)
    ? Math.floor(durationSec * 1_000_000) : MATERIAL_DROP_MAX_US;
  const frames = Math.floor(Math.min(MATERIAL_DROP_MAX_US, assetUs) * FINAL_EDIT_FPS / 1_000_000);
  return Math.round(frames * 1_000_000 / FINAL_EDIT_FPS);
}

/** 换片保留原镜头取用时长，插入最多三秒。新导入且未分析的素材仍可从原片开头取。 */
type DropAsset = Pick<BatchOutputPoolAssetView,
  'displayName' | 'durationSec' | 'usableInUs' | 'usableOutUs' | 'needsManualRange'>;

function dropBounds(asset: DropAsset) {
  const name = `「${asset.displayName}」`;
  if (asset.needsManualRange || (asset.usableInUs == null) !== (asset.usableOutUs == null)) {
    throw new Error(`${name}还没有确定有效片段，请先手动设置或更换素材。`);
  }
  const frameUs = 1_000_000 / FINAL_EDIT_FPS;
  const inUs = Math.ceil((asset.usableInUs ?? 0) / frameUs) * frameUs;
  const durationUs = asset.durationSec == null ? Infinity : Math.round(asset.durationSec * 1_000_000);
  const limit = Math.floor(Math.min(asset.usableOutUs ?? Infinity, durationUs) / frameUs) * frameUs;
  const available = Math.max(0, limit - inUs);
  return { name, inUs, available };
}

/** 句子缺口按两端各自对齐的帧数填入，短于普通片段的尾差也能精确补齐。 */
export function materialGapRange(asset: DropAsset, gap: { timelineStartUs: number; timelineEndUs: number }) {
  const { name, inUs, available } = dropBounds(asset);
  const frameUs = 1_000_000 / FINAL_EDIT_FPS;
  const frames = Math.round(gap.timelineEndUs / frameUs) - Math.round(gap.timelineStartUs / frameUs);
  if (frames < 1) throw new Error('这个空位不足一帧，请调整相邻画面。');
  const length = frames * frameUs;
  if (length > available) {
    throw new Error(`${name}有效片段还差 ${((length - available) / 1e6).toFixed(2)} 秒，请换更长的素材。`);
  }
  return { inUs, outUs: inUs + length };
}

export function materialDropRange(asset: DropAsset, replaceLengthUs?: number) {
  const { name, inUs, available } = dropBounds(asset);
  if (replaceLengthUs !== undefined && replaceLengthUs > available) {
    throw new Error(`${name}有效片段只有 ${(available / 1e6).toFixed(2)} 秒，换片需要 ${(replaceLengthUs / 1e6).toFixed(2)} 秒，请换更长的素材。`);
  }
  const length = replaceLengthUs ?? Math.min(available, materialInsertDurationUs(asset.durationSec));
  if (length < MATERIAL_DROP_MIN_US) throw new Error(`${name}有效片段不足 0.5 秒，无法放入时间轴。`);
  return { inUs, outUs: inUs + length };
}
