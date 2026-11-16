// 单条混剪与批量成片共用的成片契约：25fps、开头 20 帧封面片头。
// 常量沿用 FINAL_EDIT_ 前缀，避免改动 30+ 处既有引用；语义上属于两侧共用。
export const FINAL_EDIT_FPS = 25 as const;
export const FINAL_EDIT_INTRO_FRAMES = 20 as const;
export const FINAL_EDIT_INTRO_DURATION_US = 800_000;
export const MIN_EFFECTIVE_RANGE_FRAMES = 13 as const;

export interface RenderAlignedRange {
  startUs: number;
  endUs: number;
}

export function timeUsToFrameFloor(timeUs: number, fps: number = FINAL_EDIT_FPS): number {
  return Math.floor(Math.max(0, timeUs) * fps / 1_000_000);
}

export function timeUsToFrameCeil(timeUs: number, fps: number = FINAL_EDIT_FPS): number {
  return Math.ceil(Math.max(0, timeUs) * fps / 1_000_000);
}

export function timeUsToFrameNearest(timeUs: number, fps: number = FINAL_EDIT_FPS): number {
  return Math.round(Math.max(0, timeUs) * fps / 1_000_000);
}

/**
 * 素材可用的最大出点帧（含）。生成与校验必须共用这一个定义——之前 audio-first
 * 生成用 Math.ceil、编辑期校验用 Math.floor，恒差一帧，贴死边界的 clip 从生成
 * 那一刻起就永久不可编辑（素材删除/替换全部被拒）。
 * 统一到 floor：floor 是素材真实存在的最后一个完整帧，放宽到 ceil 会让 ffmpeg
 * 在末尾取到不存在的帧。
 */
export function sourceFrameLimit(durationUs: number, fps: number = FINAL_EDIT_FPS): number {
  return Math.floor(Math.max(0, durationUs) * fps / 1_000_000);
}

/**
 * Align an exact material decision range inward to complete output frames.
 * Returns null when the range is invalid, out of the real video stream, or has
 * fewer than the minimum number of complete frames.
 */
export function alignRangeInwardToFrames(
  range: RenderAlignedRange | null | undefined,
  durationUs: number,
  minFrames: number = MIN_EFFECTIVE_RANGE_FRAMES,
): RenderAlignedRange | null {
  if (!range || !Number.isSafeInteger(range.startUs) || !Number.isSafeInteger(range.endUs)
    || range.startUs < 0 || range.endUs <= range.startUs || range.endUs > durationUs
    || !Number.isSafeInteger(durationUs) || durationUs <= 0) return null;
  const startFrame = timeUsToFrameCeil(range.startUs, FINAL_EDIT_FPS);
  const endFrame = timeUsToFrameFloor(range.endUs, FINAL_EDIT_FPS);
  if (endFrame - startFrame < minFrames) return null;
  return {
    startUs: Math.round(startFrame * 1_000_000 / FINAL_EDIT_FPS),
    endUs: Math.round(endFrame * 1_000_000 / FINAL_EDIT_FPS),
  };
}
