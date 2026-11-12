import { FINAL_EDIT_FPS } from '../media-core/render-contract.ts';

export const LEGACY_OUTPUT_FPS_MESSAGE = '这条成片是按旧帧率排的，重新排片后才能继续';

/** 未写 fps 的旧普通成片保持兼容；明确记录为其他帧率的版本只读。 */
export function outputFrameRateReadOnlyReason(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fps = (value as Record<string, unknown>).fps;
  return typeof fps === 'number' && Number.isFinite(fps) && fps !== FINAL_EDIT_FPS
    ? LEGACY_OUTPUT_FPS_MESSAGE
    : null;
}
