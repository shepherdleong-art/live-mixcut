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

/** 渲染任务结果是持久化 JSON；只接受字段完整的 measured / unmeasured 两种事实。 */
export function parseRenderedLoudnessFact(value: unknown): RenderedLoudnessFact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (status !== 'measured' && status !== 'unmeasured') return null;
  if (status === 'measured' && (typeof record.integratedLufs !== 'number' || !Number.isFinite(record.integratedLufs))) return null;
  if (status === 'unmeasured' && record.integratedLufs !== null) return null;
  if (typeof record.targetLufs !== 'number' || !Number.isFinite(record.targetLufs)
    || typeof record.measuredAt !== 'string' || !record.measuredAt.trim()) return null;
  return {
    integratedLufs: record.integratedLufs as number | null,
    status,
    targetLufs: record.targetLufs,
    measuredAt: record.measuredAt,
  };
}

export function renderedLoudnessNeedsAttention(value: RenderedLoudnessFact | null | undefined): boolean {
  return value?.status === 'measured'
    && value.integratedLufs !== null
    && Math.abs(value.integratedLufs - value.targetLufs) > RENDER_LOUDNESS_TOLERANCE_LUFS;
}
