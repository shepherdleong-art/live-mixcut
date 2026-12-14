/**
 * 成片里的「缺镜句」：哪一句没有合格画面、缺少什么、落在时间轴哪一段。
 *
 * 只服务待补镜草稿：占用时间轴区间、保留台词和已完成的声音，供预览跨过它继续播；
 * 不参与正式渲染，也不冒充画面。选片阶段和排时间阶段都通过
 * `collectFormulaShotGaps` 汇总到同一份模型，后续 06/08 只接这一个入口。
 */
import type { FormulaSelection } from './selection.ts';
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';

export const FORMULA_SHOT_GAP_BLOCKER = 'formula_shot_gap_pending';

/** 配镜阶段记下的这一句需要看清的主体、细节或动作。 */
export interface FormulaLineNeedText {
  subject: string | null;
  detail: string | null;
  action: string | null;
}

/**
 * 缺镜句「缺少的画面」：优先用匹配阶段写下的 missing，
 * 其次按这一句要看清的主体/细节/动作生成；平台只作用在说明文字里。
 * 选片、排时间和进度明细共用这一处文案，避免同一个缺口三种说法。
 */
export function formulaLineMissingText(need: FormulaLineNeedText,
  options: { platform?: string | null; missing?: string | null } = {}): string | null {
  if (options.missing) return options.missing;
  const what = need.detail || need.subject || need.action;
  const scope = options.platform ? `（平台：${options.platform}）` : '';
  return what ? `缺少能看清「${what}」的画面${scope}` : `缺少能表达这一句的画面${scope}`;
}

export type FormulaShotGapStatus = 'no_candidate' | 'match_failed' | 'short_take';

/** 一句缺口在成片里的完整表达；写进 arrangement.shotGaps，界面和门禁都读它。 */
export interface FormulaShotGap {
  /** 稳定身份：同一句刷新、重开、重算后不变，供「去补镜」定位。 */
  gapId: string;
  lineIndex: number;
  /** 这句要说的台词；声音没就绪时也保留。 */
  text: string;
  status: FormulaShotGapStatus;
  /** 缺少的画面；`short_take` 时写不足的时段。 */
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
  /** 排时间阶段（工单 06）已经算好的缺口区间；选片阶段的缺口没有这一段。 */
  timelineStartUs?: number;
  timelineEndUs?: number;
}

export interface FormulaShotGapSources {
  /** 选片结果（FormulaSelection）。 */
  selection?: unknown;
  /** 排时间结果（FormulaScheduleStageResult）；兼容 `lineGaps` / `gaps` 两种字段。 */
  schedule?: unknown;
}

const STATUSES: FormulaShotGapStatus[] = ['no_candidate', 'match_failed', 'short_take'];

/** 工单 06 之前写的 `insufficient_shot` 按同一类「画面不足」读，旧记录不丢。 */
function normalizeStatus(value: unknown): FormulaShotGapStatus | null {
  if (value === 'insufficient_shot') return 'short_take';
  return isStatus(value) ? value : null;
}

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
    const status: FormulaShotGapStatus = normalizeStatus(item.status)
      ?? (item.status === 'match_failed' ? 'match_failed' : 'no_candidate');
    const startUs = Number.isSafeInteger(item.timelineStartUs) && Number(item.timelineStartUs) >= 0
      ? Number(item.timelineStartUs) : undefined;
    const endUs = Number.isSafeInteger(item.timelineEndUs) && Number(item.timelineEndUs) > (startUs ?? 0)
      ? Number(item.timelineEndUs) : undefined;
    return [{
      lineIndex: Number(lineIndex),
      text: textOf(item.text),
      status,
      missing: nullableText(item.missing),
      reason: nullableText(item.reason) ?? (status === 'match_failed' ? '匹配未完成，可重试匹配'
        : status === 'short_take' ? '画面不足，等待补镜' : '没有合格候选'),
      ...(startUs !== undefined && endUs !== undefined ? { timelineStartUs: startUs, timelineEndUs: endUs } : {}),
    }];
  });
}

/**
 * 同一句两处都有缺口时合成一条：
 * 匹配未完成优先保留（重试匹配才是正确的处理），其余以排时间的结论为准（它更接近成片），
 * 但台词、缺失画面和排时间算好的区间都要留下。
 */
function mergeGapInput(previous: FormulaShotGapInput, next: FormulaShotGapInput): FormulaShotGapInput {
  if (previous.status === 'match_failed' || next.status === 'match_failed') {
    const failed = previous.status === 'match_failed' ? previous : next;
    return { ...failed, text: failed.text || previous.text || next.text,
      missing: failed.missing ?? previous.missing ?? next.missing,
      ...(next.timelineStartUs !== undefined && next.timelineEndUs !== undefined
        ? { timelineStartUs: next.timelineStartUs, timelineEndUs: next.timelineEndUs } : {}) };
  }
  return { ...next, text: next.text || previous.text, missing: next.missing ?? previous.missing,
    ...(next.timelineStartUs !== undefined && next.timelineEndUs !== undefined
      ? { timelineStartUs: next.timelineStartUs, timelineEndUs: next.timelineEndUs } : {}) };
}

/**
 * 汇总「选片」和「排时间」两个阶段的缺镜句，同一句只留一条。
 * 排时间阶段更接近成片，同一句两边都有时以它为准（匹配未完成除外）。
 */
export function collectFormulaShotGaps(sources: FormulaShotGapSources): FormulaShotGapInput[] {
  const byLine = new Map<number, FormulaShotGapInput>();
  const add = (gap: FormulaShotGapInput) => {
    const previous = byLine.get(gap.lineIndex);
    byLine.set(gap.lineIndex, previous ? mergeGapInput(previous, gap) : gap);
  };
  const selection = record(sources.selection);
  if (selection) {
    for (const gap of gapInputsOf(selection.lineGaps)) add(gap);
    const slots = Array.isArray(selection.slots) ? selection.slots : [];
    for (const entry of slots) {
      const slot = record(entry);
      if (!slot) continue;
      const [gap] = gapInputsOf([slot.gap]);
      if (gap) add(gap);
    }
  }
  const schedule = record(sources.schedule);
  if (schedule) {
    const timeline = record(schedule.timeline);
    for (const list of [schedule.lineGaps, schedule.gaps]) {
      for (const gap of gapInputsOf(list)) add(gap);
    }
    if (timeline) for (const list of [timeline.lineGaps, timeline.gaps]) {
      for (const gap of gapInputsOf(list)) add(gap);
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
    // 排时间阶段（06）已经算好的缺口区间优先：那一段就是成片里有意留白的区间。
    const startUs = input.timelineStartUs ?? placement.startUs;
    const endUs = Math.max(input.timelineEndUs ?? placement.endUs, startUs + 40_000);
    const previous = clips.filter(clip => clip.endUs <= startUs).at(-1) ?? null;
    const next = clips.find(clip => clip.startUs >= endUs) ?? null;
    return {
      gapId: `gap:${input.lineIndex}`,
      lineIndex: input.lineIndex,
      text: input.text,
      status: input.status,
      missing: input.missing,
      reason: input.reason,
      timelineStartUs: startUs,
      timelineEndUs: endUs,
      prevClipId: previous?.clipId ?? null,
      nextClipId: next?.clipId ?? null,
      soundStatus: placement.soundStatus,
    };
  });
}

/**
 * 草稿画面：把只在缺口区间里的假画面/补镜拿掉，留出真实空位给占位块。
 *
 * 缺口前已经排上的合格片段（例如这一句只有 1.2 秒合格画面、人声 4 秒）是有效画面，
 * 必须保留：占位块只覆盖缺口区间本身。整段拿掉会留下既无画面又无占位的空洞——
 * 预览、时间线、字幕和声音就空一段。承载其他句子的镜头保持原样，不挪动后面的时间。
 *
 * 选片阶段的缺口还没有算好时间轴区间时，仍按原行为把这一句的画面整段拿掉：
 * 那时候没有「缺口前有效画面」的位置可参照。
 */
export function withoutFormulaShotGapClips<T extends { lineIndexes?: number[]; timelineStartUs?: number; timelineEndUs?: number }>(
  clips: readonly T[], gaps: readonly FormulaShotGapInput[]): { clips: T[]; droppedIds: Set<string> } {
  const gapByLine = new Map(gaps.map(gap => [gap.lineIndex, gap]));
  const droppedIds = new Set<string>();
  const kept = clips.filter(clip => {
    const lines = clip.lineIndexes ?? [];
    if (!lines.length || !lines.every(line => gapByLine.has(line))) return true;
    // 缺口句的镜头：结束在缺口开始之前的才算「缺口前的有效画面」。
    const starts = lines.map(line => gapByLine.get(line)!.timelineStartUs)
      .filter((value): value is number => typeof value === 'number');
    const clipStart = clip.timelineStartUs;
    const clipEnd = clip.timelineEndUs;
    if (starts.length && typeof clipStart === 'number' && typeof clipEnd === 'number') {
      if (clipEnd <= Math.min(...starts)) return true;
    }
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
      status: normalizeStatus(item.status) ?? 'no_candidate',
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

/** 编辑可能移动了旧占位相邻的镜头。按输出帧扣除已有画面，只在真正空白的位置画占位。
 * 没有变化时返回原数组。读取本身不解除确认和导出限制。 */
export function uncoveredShotGaps(gaps: FormulaShotGap[], clips: readonly {
  clipId: string; timelineStartUs: number; timelineEndUs: number;
}[]): FormulaShotGap[] {
  if (!gaps.length || !clips.length) return gaps;
  const align = (us: number) => Math.round(Math.round(us * FINAL_EDIT_FPS / 1e6) * 1e6 / FINAL_EDIT_FPS);
  const spans = clips.map(clip => ({
    id: clip.clipId, start: align(clip.timelineStartUs), end: align(clip.timelineEndUs),
  })).filter(span => span.end > span.start).sort((a, b) => a.start - b.start);
  const result: FormulaShotGap[] = [];
  let changed = false;
  for (const gap of gaps) {
    let cursor = align(gap.timelineStartUs);
    const end = align(gap.timelineEndUs);
    const covered = spans.filter(span => span.start < end && span.end > cursor);
    if (!covered.length || cursor >= end) { result.push(gap); continue; }
    changed = true;
    let first = true;
    const append = (stop: number) => {
      if (stop <= cursor) return;
      result.push({
        ...gap, gapId: first ? gap.gapId : `${gap.gapId}:at:${cursor}`,
        timelineStartUs: cursor, timelineEndUs: stop,
        prevClipId: spans.findLast(span => span.end <= cursor)?.id ?? null,
        nextClipId: spans.find(span => span.start >= stop)?.id ?? null,
      });
      first = false;
    };
    for (const span of covered) {
      append(span.start);
      cursor = Math.max(cursor, span.end);
    }
    append(end);
  }
  return changed ? result : gaps;
}

/** 只有「缺口句」而没有别的待处理问题时，选片链可以继续往下走。 */
export function selectionHasOnlyShotGaps(selection: FormulaSelection | null): boolean {
  if (!selection || selection.status !== 'needs_attention') return selection?.status === 'selected';
  return Boolean(selection.lineGaps?.length);
}
