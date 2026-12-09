/**
 * 成片里的「句级缺口」：哪一句没有合格画面、缺少什么、落在时间轴哪一段。
 *
 * 只服务工作台草稿：占用时间轴区间、保留台词和已完成的声音，供预览跨过它继续播；
 * 不参与正式渲染，也不冒充画面。选片阶段和排时间阶段都通过
 * `collectFormulaShotGaps` 汇总到同一份模型，后续 06/08 只接这一个入口。
 */
import type { FormulaSelection } from './selection.ts';

export const FORMULA_SHOT_GAP_BLOCKER = 'formula_shot_gap_pending';

export type FormulaShotGapStatus = 'no_candidate' | 'match_failed' | 'insufficient_shot';

/** 一句缺口在成片里的完整表达；写进 arrangement.shotGaps，界面和门禁都读它。 */
export interface FormulaShotGap {
  /** 稳定身份：同一句刷新、重开、重算后不变，供「去补镜」定位。 */
  gapId: string;
  lineIndex: number;
  /** 这句要说的台词；声音没就绪时也保留。 */
  text: string;
  status: FormulaShotGapStatus;
  /** 缺少的画面；`insufficient_shot` 时写不足的时段。 */
  missing: string | null;
  reason: string;
  timelineStartUs: number;
  timelineEndUs: number;
  /** 相邻镜头，供占位块显示「夹在哪两个镜头之间」。 */
  prevClipId: string | null;
  nextClipId: string | null;
  /** 这一段的已有声音：原声、配音，或还没有。 */
  soundStatus: 'source' | 'narration' | 'none';
}

/** 某个阶段留下的缺口事实，只有句位和原因；时间轴位置在落成片时再算。 */
export interface FormulaShotGapInput {
  lineIndex: number;
  text: string;
  status: FormulaShotGapStatus;
  missing: string | null;
  reason: string;
}

export interface FormulaShotGapSources {
  /** 选片结果（FormulaSelection）。 */
  selection?: unknown;
  /** 排时间结果（FormulaScheduleStageResult）；兼容 `lineGaps` / `gaps` 两种字段。 */
  schedule?: unknown;
}

const STATUSES: FormulaShotGapStatus[] = ['no_candidate', 'match_failed', 'insufficient_shot'];

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isStatus(value: unknown): value is FormulaShotGapStatus {
  return typeof value === 'string' && (STATUSES as string[]).includes(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** 把一个阶段结果里的缺口条目读成统一形状；不认识的字段忽略，不让旧记录炸掉预览。 */
function gapInputsOf(value: unknown): FormulaShotGapInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const item = record(entry);
    if (!item) return [];
    const lineIndex = item.lineIndex;
    if (!Number.isSafeInteger(lineIndex) || Number(lineIndex) < 0) return [];
    const status: FormulaShotGapStatus = isStatus(item.status)
      ? item.status
      : item.status === 'match_failed' ? 'match_failed' : 'no_candidate';
    return [{
      lineIndex: Number(lineIndex),
      text: textOf(item.text),
      status,
      missing: nullableText(item.missing),
      reason: nullableText(item.reason) ?? (status === 'match_failed' ? '匹配未完成，可重试匹配' : '没有合格候选'),
    }];
  });
}

/**
 * 汇总「选片」和「排时间」两个阶段的句级缺口，同一句只留一条。
 * 排时间阶段更接近成片，同一句两边都有时以它为准。
 */
export function collectFormulaShotGaps(sources: FormulaShotGapSources): FormulaShotGapInput[] {
  const byLine = new Map<number, FormulaShotGapInput>();
  const selection = record(sources.selection);
  if (selection) {
    for (const gap of gapInputsOf(selection.lineGaps)) if (!byLine.has(gap.lineIndex)) byLine.set(gap.lineIndex, gap);
    const slots = Array.isArray(selection.slots) ? selection.slots : [];
    for (const entry of slots) {
      const slot = record(entry);
      if (!slot) continue;
      const [gap] = gapInputsOf([slot.gap]);
      if (gap && !byLine.has(gap.lineIndex)) byLine.set(gap.lineIndex, gap);
    }
  }
  const schedule = record(sources.schedule);
  if (schedule) {
    const timeline = record(schedule.timeline);
    for (const list of [schedule.lineGaps, schedule.gaps]) {
      for (const gap of gapInputsOf(list)) byLine.set(gap.lineIndex, gap);
    }
    if (timeline) for (const list of [timeline.lineGaps, timeline.gaps]) {
      for (const gap of gapInputsOf(list)) byLine.set(gap.lineIndex, gap);
    }
  }
  return [...byLine.values()].sort((left, right) => left.lineIndex - right.lineIndex);
}

interface TimelineClipLike {
  id?: unknown; clipId?: unknown; timelineStartUs?: unknown; timelineEndUs?: unknown; lineIndexes?: unknown;
}
interface TimelineSoundLike {
  id?: unknown; kind?: unknown; timelineStartUs?: unknown; timelineEndUs?: unknown; lineIndexes?: unknown;
}

function indexList(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((item): item is number => Number.isSafeInteger(item)) : [];
}

function timeOf(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
}

interface ResolvedPlacement {
  startUs: number;
  endUs: number;
  soundStatus: FormulaShotGap['soundStatus'];
}

/** 句位 → 时间轴区间：优先用这句自己的声音（配音/原声）位置，其次用承载它的画面。 */
function placeGap(lineIndex: number, timeline: { clips: TimelineClipLike[]; sounds: TimelineSoundLike[] } | null): ResolvedPlacement {
  if (!timeline) return { startUs: 0, endUs: 0, soundStatus: 'none' };
  const matches = (value: unknown) => indexList(value).includes(lineIndex);
  const narration = timeline.sounds.find(sound => sound.kind === 'narration' && matches(sound.lineIndexes));
  const source = timeline.sounds.find(sound => sound.kind === 'source' && matches(sound.lineIndexes));
  const sound = narration ?? source;
  if (sound) {
    const startUs = timeOf(sound.timelineStartUs);
    const endUs = timeOf(sound.timelineEndUs);
    if (startUs !== null && endUs !== null && endUs > startUs) {
      return { startUs, endUs, soundStatus: narration ? 'narration' : 'source' };
    }
  }
  const clip = timeline.clips.find(item => matches(item.lineIndexes));
  if (clip) {
    const startUs = timeOf(clip.timelineStartUs);
    const endUs = timeOf(clip.timelineEndUs);
    if (startUs !== null && endUs !== null && endUs > startUs) {
      return { startUs, endUs, soundStatus: 'none' };
    }
  }
  // 这句还没有画面也没有声音：按相邻句的边界估一个稳定区间，至少占一帧。
  const boundaryOf = (value: unknown): { start: number; end: number } | null => {
    const lines = indexList(value);
    return lines.length ? { start: Math.min(...lines), end: Math.max(...lines) } : null;
  };
  const ranges: Array<{ start: number; end: number; startUs: number; endUs: number }> = [];
  for (const entry of [...timeline.clips, ...timeline.sounds]) {
    const boundary = boundaryOf((entry as TimelineClipLike).lineIndexes);
    const startUs = timeOf((entry as TimelineClipLike).timelineStartUs);
    const endUs = timeOf((entry as TimelineClipLike).timelineEndUs);
    if (boundary && startUs !== null && endUs !== null && endUs > startUs) {
      ranges.push({ ...boundary, startUs, endUs });
    }
  }
  const before = ranges.filter(range => range.end < lineIndex).sort((left, right) => left.endUs - right.endUs).at(-1);
  const after = ranges.filter(range => range.start > lineIndex).sort((left, right) => left.startUs - right.startUs)[0];
  if (before && after && after.startUs > before.endUs) {
    return { startUs: before.endUs, endUs: after.startUs, soundStatus: 'none' };
  }
  if (before) return { startUs: before.endUs, endUs: before.endUs + 40_000, soundStatus: 'none' };
  if (after) return { startUs: Math.max(0, after.startUs - 40_000), endUs: after.startUs, soundStatus: 'none' };
  return { startUs: 0, endUs: 40_000, soundStatus: 'none' };
}

export interface FormulaShotGapTimeline {
  clips: TimelineClipLike[];
  sounds: TimelineSoundLike[];
}

/**
 * 把缺口事实落成成片里的占位块：补上时间轴区间和相邻镜头。
 * `keptClipIds` 是草稿里真正留下的画面；被缺口句换掉的假画面不在其中。
 */
export function resolveFormulaShotGaps(gaps: readonly FormulaShotGapInput[],
  timeline: FormulaShotGapTimeline | null, keptClipIds?: ReadonlySet<string>): FormulaShotGap[] {
  const kept = (timeline?.clips ?? []).filter(clip => !keptClipIds || keptClipIds.has(String(clip.clipId ?? clip.id)));
  const clips = kept.flatMap(clip => {
    const clipId = clip.clipId ?? clip.id;
    const startUs = timeOf(clip.timelineStartUs);
    const endUs = timeOf(clip.timelineEndUs);
    return typeof clipId === 'string' && startUs !== null && endUs !== null
      ? [{ clipId, startUs, endUs }] : [];
  }).sort((left, right) => left.startUs - right.startUs);
  return gaps.map(input => {
    const placement = placeGap(input.lineIndex, timeline);
    const previous = clips.filter(clip => clip.endUs <= placement.startUs).at(-1) ?? null;
    const next = clips.find(clip => clip.startUs >= placement.endUs) ?? null;
    return {
      gapId: `gap:${input.lineIndex}`,
      lineIndex: input.lineIndex,
      text: input.text,
      status: input.status,
      missing: input.missing,
      reason: input.reason,
      timelineStartUs: placement.startUs,
      timelineEndUs: Math.max(placement.endUs, placement.startUs + 40_000),
      prevClipId: previous?.clipId ?? null,
      nextClipId: next?.clipId ?? null,
      soundStatus: placement.soundStatus,
    };
  });
}

/**
 * 草稿画面：把只为缺口句安排的假画面/补镜整段拿掉，留出真实空位。
 * 承载其他句子的镜头保持原样，不挪动后面的时间。
 */
export function withoutFormulaShotGapClips<T extends { lineIndexes?: number[] }>(clips: readonly T[],
  gaps: readonly FormulaShotGapInput[]): { clips: T[]; droppedIds: Set<string> } {
  const gapLines = new Set(gaps.map(gap => gap.lineIndex));
  const droppedIds = new Set<string>();
  const kept = clips.filter(clip => {
    const lines = clip.lineIndexes ?? [];
    if (!lines.length || !lines.every(line => gapLines.has(line))) return true;
    droppedIds.add(String((clip as { id?: string; clipId?: string }).clipId ?? (clip as { id?: string }).id ?? ''));
    return false;
  });
  return { clips: kept, droppedIds };
}

/** 从 arrangement.shotGaps 容错读取；旧版本没有这个字段时返回空数组。 */
export function readFormulaShotGaps(value: unknown): FormulaShotGap[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const item = record(entry);
    if (!item) return [];
    const lineIndex = item.lineIndex;
    if (!Number.isSafeInteger(lineIndex) || Number(lineIndex) < 0) return [];
    const startUs = timeOf(item.timelineStartUs);
    const endUs = timeOf(item.timelineEndUs);
    if (startUs === null || endUs === null) return [];
    return [{
      gapId: nullableText(item.gapId) ?? `gap:${Number(lineIndex)}`,
      lineIndex: Number(lineIndex),
      text: textOf(item.text),
      status: isStatus(item.status) ? item.status : 'no_candidate',
      missing: nullableText(item.missing),
      reason: textOf(item.reason),
      timelineStartUs: startUs,
      timelineEndUs: Math.max(endUs, startUs),
      prevClipId: nullableText(item.prevClipId),
      nextClipId: nullableText(item.nextClipId),
      soundStatus: item.soundStatus === 'source' || item.soundStatus === 'narration' ? item.soundStatus : 'none',
    }];
  });
}

export function arrangementShotGaps(value: Record<string, unknown> | null | undefined): FormulaShotGap[] {
  return readFormulaShotGaps(value?.shotGaps);
}

/** 只有「缺口句」而没有别的待处理问题时，选片链可以继续往下走。 */
export function selectionHasOnlyShotGaps(selection: FormulaSelection | null): boolean {
  if (!selection || selection.status !== 'needs_attention') return selection?.status === 'selected';
  return Boolean(selection.lineGaps?.length);
}
