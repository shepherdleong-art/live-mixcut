/** 人声和正式导出的共同响度目标。 */
export const AUDIO_TARGET_LUFS = -16;
/** 自动调平允许的固定增益上限。 */
export const AUTO_GAIN_LIMIT_DB = 20;
/** 正式渲染后整体响度偏离目标超过该值时，只在导出页标黄。 */
export const RENDER_LOUDNESS_TOLERANCE_LUFS = 2;

export interface RenderedLoudnessFact {
  integratedLufs: number | null;
  status: 'measured' | 'unmeasured';
  targetLufs: number;
  measuredAt: string;
}

export function renderedLoudnessNeedsAttention(value: RenderedLoudnessFact | null | undefined): boolean {
  return value?.status === 'measured'
    && value.integratedLufs !== null
    && Math.abs(value.integratedLufs - value.targetLufs) > RENDER_LOUDNESS_TOLERANCE_LUFS;
}
