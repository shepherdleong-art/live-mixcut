/**
 * 04 按关键词与动作完成点排切点（纯计算）。
 *
 * 只在显式规则版本（CUT_FIT_VERSION）下工作，输入全部来自冻结事实：
 * - 每句真实配音的逐字时间（NarrationTake.words）；外部整篇均分或空词表不进入规划；
 * - 逐句匹配给出的合格候选、取段窗、动作打点与 02 的 TakePolicy；
 * - 已用源区间（同一截画面不重复给无关句）。
 *
 * 产出的是一句主镜的源帧窗 [inFrame, outFrame) 与需要时的等长补镜窗：
 * - 25fps 向内对齐，始终落在 hardRange/usable/duration 与候选取段窗的交集里；
 * - 有离散动作完成点时，完成点要在关键词念完前后入画，并在动作完成后保留现有 0.5 秒余量；
 * - 有 02 policy 时，主镜/补镜的最终区间都用 verifyActualClip 复验；
 * - 只有已合格候选参与排序，完整覆盖整句的候选优先于更短的部分覆盖，绝不为了短镜头牺牲合格片段；
 * - 相邻句对同一原片都合格时，后句可以从前句出点起用同一段连续画面（源区间首尾相接，不重叠）。
 *
 * 任何一句规划不出来（无可靠词、人工锁定、策略不允许、补镜凑不齐整句）就整句不产出计划，
 * arrangeFormulaTime 对该句回到旧规则（旧规则该留缺口就留缺口）。
 */
import {
  BORROW_MAX_US, CUT_FIT_VERSION, MIN_FILLER_US, SCHEDULING_FPS, hasMatchingPolicy, matchedSchedulingCandidate,
  type CutAnchor, type NarrationTake, type SchedulingFile, type SchedulingLineTake, type SchedulingWord,
} from './types.ts';
import { timeUsToFrameCeil, timeUsToFrameFloor, timeUsToFrameNearest } from '../../media-core/render-contract.ts';
import { verifyActualClip, type TakePolicy } from '../editorial/action-state-policy.ts';

const FRAME_US = 1_000_000 / SCHEDULING_FPS;
/** 沿用 arrange-time 同一个 0.5 秒动作完成余量（不另造新时长常量）。 */
const ACTION_DONE_HOLD_FRAMES = timeUsToFrameNearest(500_000, SCHEDULING_FPS);
const ACTION_DONE_HOLD_US = Math.round(ACTION_DONE_HOLD_FRAMES * 1_000_000 / SCHEDULING_FPS);
/** 沿用现有 0.5 秒借用上限。 */
const BORROW_MAX_FRAMES = timeUsToFrameFloor(BORROW_MAX_US, SCHEDULING_FPS);
/** 沿用现有补镜最短 1 秒。 */
const MIN_FILLER_FRAMES = timeUsToFrameCeil(MIN_FILLER_US, SCHEDULING_FPS);
/** 有周期但没有动作证据可对齐时的排序罚分（不是时长规则）。 */
const UNALIGNED_PENALTY_FRAMES = 2 * SCHEDULING_FPS;

export interface CutFitFrameRange { inFrame: number; outFrame: number; }

export interface CutFitShotInput {
  /** 在 activeItems 里的下标；只有相邻下标才算相邻句。 */
  activeIndex: number;
  logicalCode: string;
  lineIndexes: readonly number[];
  /** 定声音选中的主镜文件（已与逐句 policy 合并）。 */
  primary: SchedulingFile;
  substitution?: boolean;
}

export interface PlanCutFitInput {
  shots: readonly CutFitShotInput[];
  narrations: ReadonlyMap<number, NarrationTake>;
  lineTakes: ReadonlyMap<number, SchedulingLineTake>;
  /** 02：新规则时间轴要求每个补镜也带 policy。 */
  requirePolicy?: boolean;
  /** 人工指定和原声镜头已占用的原片帧区间，包含排在本句以后的锁定镜头。 */
  reservedRanges?: ReadonlyMap<string, readonly CutFitFrameRange[]>;
}

export interface PlannedFiller {
  file: SchedulingFile;
  range: CutFitFrameRange;
  lengthFrames: number;
  anchorFrame: number | null;
  reason: string;
}

export interface PlannedCut {
  activeIndex: number;
  lineIndexes: number[];
  file: SchedulingFile;
  range: CutFitFrameRange;
  takeRange: { inUs: number; outUs: number } | null;
  anchor: (CutAnchor & { startFrame: number; endFrame: number }) | null;
  doneFrame: number | null;
  doneUs: number | null;
  holdFrames: number;
  sharedFromLine: number | null;
  borrowedFrames: number;
  alignmentErrorFrames: number;
  reason: string;
}

export interface PlannedFill {
  activeIndex: number;
  lineIndexes: number[];
  fillers: PlannedFiller[];
}

export interface CutFitPlan {
  version: typeof CUT_FIT_VERSION;
  cuts: PlannedCut[];
  fills: PlannedFill[];
}

/* ------------------------------ 时间与区间基础 ------------------------------ */

function framesToMicroseconds(frames: number): number {
  return Math.round(frames * 1_000_000 / SCHEDULING_FPS);
}

function frameWithin(us: number, lowerUs: number, upperUs: number): number {
  let frame = Math.max(0, Math.round(us / FRAME_US));
  if (framesToMicroseconds(frame) < lowerUs) frame += 1;
  if (framesToMicroseconds(frame) > upperUs) frame -= 1;
  return Math.max(0, frame);
}

function effectiveBounds(file: SchedulingFile): { inUs: number; outUs: number } {
  const hard = file.hardRange;
  const inUs = Math.max(0, file.usableInUs, hard?.inUs ?? 0);
  const outUs = Math.min(file.durationUs, file.usableOutUs, hard?.outUs ?? file.durationUs);
  return { inUs, outUs };
}

/** 与 arrange-time 的 usableFrames 同一口径：向内对齐到完整帧。 */
export function cutFitUsableFrames(file: SchedulingFile): CutFitFrameRange {
  const bounds = effectiveBounds(file);
  const inFrame = frameWithin(bounds.inUs, bounds.inUs, Number.POSITIVE_INFINITY);
  const outFrame = Math.max(inFrame + 1, frameWithin(bounds.outUs, 0, bounds.outUs));
  return { inFrame, outFrame };
}

function mergeFrameRanges(ranges: readonly CutFitFrameRange[]): CutFitFrameRange[] {
  const sorted = ranges.filter(item => item.outFrame > item.inFrame)
    .sort((left, right) => left.inFrame - right.inFrame).map(item => ({ ...item }));
  const merged: CutFitFrameRange[] = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && item.inFrame <= last.outFrame) last.outFrame = Math.max(last.outFrame, item.outFrame);
    else merged.push(item);
  }
  return merged;
}

function intersectFrameRanges(left: CutFitFrameRange, right: CutFitFrameRange): CutFitFrameRange | null {
  const inFrame = Math.max(left.inFrame, right.inFrame);
  const outFrame = Math.min(left.outFrame, right.outFrame);
  return outFrame > inFrame ? { inFrame, outFrame } : null;
}

function subtractFrameRanges(base: CutFitFrameRange, cuts: readonly CutFitFrameRange[]): CutFitFrameRange[] {
  const result: CutFitFrameRange[] = [];
  let cursor = base.inFrame;
  for (const cut of mergeFrameRanges(cuts)) {
    if (cut.outFrame <= cursor) continue;
    if (cut.inFrame >= base.outFrame) break;
    if (cut.inFrame > cursor) result.push({ inFrame: cursor, outFrame: Math.min(base.outFrame, cut.inFrame) });
    cursor = Math.max(cursor, cut.outFrame);
    if (cursor >= base.outFrame) break;
  }
  if (cursor < base.outFrame) result.push({ inFrame: cursor, outFrame: base.outFrame });
  return result;
}

function overlapsAny(range: CutFitFrameRange, others: readonly CutFitFrameRange[]): boolean {
  return others.some(item => item.inFrame < range.outFrame && item.outFrame > range.inFrame);
}

function policyFrameWindows(windows: ReadonlyArray<{ inUs: number; outUs: number }>,
  usable: CutFitFrameRange): CutFitFrameRange[] {
  return mergeFrameRanges(windows.map(item => ({
    inFrame: Math.max(usable.inFrame, timeUsToFrameCeil(item.inUs, SCHEDULING_FPS)),
    outFrame: Math.min(usable.outFrame, timeUsToFrameFloor(item.outUs, SCHEDULING_FPS)),
  })).filter(item => item.outFrame > item.inFrame));
}

/* ------------------------------ 词级锚点 ------------------------------ */

function normalizedChars(text: string): string[] {
  return [...text].filter(ch => /[\u3400-\u9fffA-Za-z0-9]/.test(ch));
}

interface CharTime { ch: string; startUs: number; endUs: number; }

/** 把逐字时间按顺序映回台词正文（去标点/空白）；对不上就返回 null，不猜时间。 */
function mapCharTimes(words: readonly SchedulingWord[], text: string, durationUs: number): CharTime[] | null {
  if (!words.length) return null;
  let previousStart = -Infinity;
  for (const word of words) {
    if (!Number.isFinite(word.startUs) || !Number.isFinite(word.endUs) || word.startUs < 0
      || word.endUs <= word.startUs || word.startUs < previousStart || word.endUs > durationUs + 1) return null;
    previousStart = word.startUs;
  }
  const target = normalizedChars(text);
  if (!target.length) return null;
  const mapped: CharTime[] = [];
  let position = 0;
  for (const word of words) {
    const chars = normalizedChars(word.text);
    if (!chars.length) continue;
    for (let index = 0; index < chars.length; index += 1) {
      if (position >= target.length || target[position] !== chars[index]) return null;
      mapped.push({
        ch: chars[index],
        startUs: word.startUs + (word.endUs - word.startUs) * index / chars.length,
        endUs: word.startUs + (word.endUs - word.startUs) * (index + 1) / chars.length,
      });
      position += 1;
    }
  }
  return position === target.length ? mapped : null;
}

/** 动作/结果词表：按最长匹配取；只用来定位关键词在真实配音里的词级时刻。 */
const CUT_KEYWORDS: readonly string[] = [
  '放进去', '放下来', '放上去', '拿下来', '拿起来', '收起来', '收进去', '坐下来', '躺下来',
  '放回', '放好', '放稳', '放下', '放进', '放入', '摆在', '摆好', '摆正', '摆上',
  '收好', '收起', '收进', '收纳', '拿起', '拿出', '拿来', '取下', '取出', '取回',
  '拉开', '拉出', '拉回', '拉上', '打开', '合上', '关上', '关好', '盖上', '盖好',
  '坐稳', '坐下', '靠好', '靠上', '靠入', '躺下', '躺在', '立稳', '立好', '立住',
  '挂好', '挂上', '插好', '插上', '插进', '插入', '撕开', '撕下', '擦掉', '擦净',
  '贴好', '贴上', '搬开', '搬走', '装好', '装进', '装上', '塞进', '塞入', '铺好',
  '铺开', '展开', '翻开', '翻看', '放', '摆', '收', '拿', '取', '拉', '推', '打',
  '关', '盖', '坐', '靠', '躺', '立', '挂', '插', '撕', '擦', '贴', '搬', '装',
  '塞', '铺', '翻', '看', '读', '摸', '按', '压',
];
const RESULT_TAILS = '好稳进下回完齐正上住平满妥入到去';

/**
 * 取本句用来对齐动作完成点的关键词锚点（真实词级时间，相对本句配音开头）。
 * 优先 need.action 在正文里的出现（可带结果补语），否则用动作/结果词表里的结果词；
 * 没有可对齐的词返回 null（该句回旧规则）。
 */
export function cutAnchorOf(text: string, words: readonly SchedulingWord[], durationUs: number,
  actionHint?: string | null): CutAnchor | null {
  const chars = mapCharTimes(words, text, durationUs);
  if (!chars) return null;
  const normalized = chars.map(item => item.ch).join('');
  const make = (start: number, end: number): CutAnchor => ({
    text: normalized.slice(start, end), startUs: Math.round(chars[start].startUs), endUs: Math.round(chars[end - 1].endUs),
  });
  const hint = actionHint ? normalizedChars(actionHint).join('') : '';
  if (hint) {
    let best: { start: number; end: number } | null = null;
    let from = 0;
    while (from <= normalized.length - hint.length) {
      const at = normalized.indexOf(hint, from);
      if (at < 0) break;
      let end = at + hint.length;
      // 动作词后紧跟的结果补语（放→放好/放进去）一起算完成点。
      while (end < normalized.length && end - at < hint.length + 2 && RESULT_TAILS.includes(normalized[end])) end += 1;
      best = { start: at, end };
      from = at + 1;
    }
    if (best) return make(best.start, best.end);
  }
  let chosen: { start: number; end: number; score: number } | null = null;
  for (let start = 0; start < normalized.length; start += 1) {
    for (const keyword of CUT_KEYWORDS) {
      if (!normalized.startsWith(keyword, start)) continue;
      const end = start + keyword.length;
      const isResult = keyword.length > 1 && RESULT_TAILS.includes(keyword[keyword.length - 1]);
      // 结果词优先；同档取靠后出现的（一句话里最后说到的动作/结果才是本句落点）。
      const score = (isResult ? 1_000 : 0) + keyword.length * 10 + start * 0.001;
      if (!chosen || score >= chosen.score) chosen = { start, end, score };
      break;
    }
  }
  return chosen ? make(chosen.start, chosen.end) : null;
}

/* ------------------------------ 主镜窗选择 ------------------------------ */

interface WindowChoice {
  range: CutFitFrameRange;
  full: boolean;
  borrowedFrames: number;
  alignmentError: number;
  referenceFrame: number | null;
  doneFrame: number | null;
  doneUs: number | null;
  reason: string;
}

interface WindowOptions {
  targetFrames: number;
  takeRange: { inUs: number; outUs: number } | null;
  anchorEndFrame: number | null;
  used: readonly CutFitFrameRange[];
  fixedStart?: number | null;
}

/**
 * 本句所选候选的离散动作完成点：优先用 02 policy 绑定的那条事实（同一原片有取/放多个动作时
 * 不能拿 file.action 的旧单动作兜错），旧请求没有 policy 时才回退 file.action。
 */
function discreteDoneUsOf(file: SchedulingFile, policy: TakePolicy | null): number | null {
  if (policy) {
    const facts = file.actionEvidence?.facts ?? [];
    const matched = policy.factIds.length
      ? facts.find(fact => policy.factIds.includes(fact.id)) ?? null
      : null;
    if (matched) {
      return matched.kind === 'transition' && matched.doneUs !== null && matched.startUs !== null
        && matched.doneUs > matched.startUs ? matched.doneUs : null;
    }
    // 旧冻结没有保留 actionEvidence.facts 时，才回退 file.action（legacy 兼容）；不改写 policy 安全窗约束。
  }
  const action = file.action;
  return action && action.seen && action.doneUs !== null && action.doneUs > action.startUs ? action.doneUs : null;
}

function discreteDoneFrame(file: SchedulingFile, policy: TakePolicy | null,
  usable: CutFitFrameRange): { doneUs: number | null; doneFrame: number | null; marginFrame: number | null } {
  const doneUs = discreteDoneUsOf(file, policy);
  if (doneUs === null) return { doneUs: null, doneFrame: null, marginFrame: null };
  if (doneUs < framesToMicroseconds(usable.inFrame) || doneUs > framesToMicroseconds(usable.outFrame)) {
    return { doneUs, doneFrame: null, marginFrame: null };
  }
  return {
    doneUs,
    doneFrame: Math.min(usable.outFrame, timeUsToFrameNearest(doneUs, SCHEDULING_FPS)),
    marginFrame: Math.min(usable.outFrame, timeUsToFrameNearest(doneUs + ACTION_DONE_HOLD_US, SCHEDULING_FPS)),
  };
}

function baseTakeRange(usable: CutFitFrameRange, takeRange: { inUs: number; outUs: number } | null): CutFitFrameRange | null {
  if (!takeRange) return { ...usable };
  const inFrame = Math.max(usable.inFrame, timeUsToFrameCeil(takeRange.inUs, SCHEDULING_FPS));
  const outFrame = Math.min(usable.outFrame, timeUsToFrameFloor(takeRange.outUs, SCHEDULING_FPS));
  return outFrame > inFrame ? { inFrame, outFrame } : null;
}

function selectPrimaryWindow(file: SchedulingFile, policy: TakePolicy | null, options: WindowOptions): WindowChoice | null {
  const usable = cutFitUsableFrames(file);
  if (usable.outFrame <= usable.inFrame) return null;
  const base = baseTakeRange(usable, options.takeRange);
  if (!base) return null;
  const { doneUs, doneFrame, marginFrame } = discreteDoneFrame(file, policy, usable);
  if (doneUs !== null && (doneFrame === null || marginFrame === null)) return null;
  if (doneFrame !== null && (doneFrame < base.inFrame || doneFrame > base.outFrame)) return null;

  let segments: CutFitFrameRange[] = [base];
  if (policy) {
    const allowed = mergeFrameRanges(policy.allowedWindowsUs.map(item => ({
      inFrame: Math.max(usable.inFrame, timeUsToFrameCeil(item.inUs, SCHEDULING_FPS)),
      outFrame: Math.min(usable.outFrame, timeUsToFrameFloor(item.outUs, SCHEDULING_FPS)),
    })).filter(item => item.outFrame > item.inFrame));
    const forbidden = policyFrameWindows(policy.forbiddenUs, usable);
    segments = allowed.map(item => intersectFrameRanges(item, base))
      .filter((item): item is CutFitFrameRange => item !== null)
      .flatMap(item => subtractFrameRanges(item, forbidden));
  }
  segments = segments.flatMap(item => subtractFrameRanges(item, options.used));
  if (!segments.length) return null;

  const desired = Math.max(1, options.targetFrames);
  const required = policy?.requiredEvidenceUs ?? [];
  const reqFloorIn = required.map(item => timeUsToFrameFloor(item.inUs, SCHEDULING_FPS));
  const reqCeilOut = required.map(item => timeUsToFrameCeil(item.outUs, SCHEDULING_FPS));
  const referenceFrame = doneFrame !== null ? doneFrame
    : (required.length ? timeUsToFrameFloor(required[0].inUs, SCHEDULING_FPS) : null);
  const anchorEnd = options.anchorEndFrame;
  let best: WindowChoice | null = null;

  const betterChoice = (left: WindowChoice, right: WindowChoice | null): boolean => {
    if (!right) return true;
    if (left.full !== right.full) return left.full;
    if (left.alignmentError !== right.alignmentError) return left.alignmentError < right.alignmentError;
    const lenLeft = left.range.outFrame - left.range.inFrame;
    const lenRight = right.range.outFrame - right.range.inFrame;
    if (lenLeft !== lenRight) return lenLeft > lenRight;
    if (left.borrowedFrames !== right.borrowedFrames) return left.borrowedFrames < right.borrowedFrames;
    return left.range.inFrame < right.range.inFrame;
  };

  const consider = (start: number, end: number, full: boolean, borrowedFrames: number): void => {
    if (end <= start) return;
    if (end - start > desired) return;
    if (doneFrame !== null && marginFrame !== null) {
      if (start > doneFrame || end < marginFrame) return;
    }
    for (let index = 0; index < required.length; index += 1) {
      if (start > reqFloorIn[index] || end < reqCeilOut[index]) return;
    }
    if (policy) {
      const checked = verifyActualClip(policy, {
        inUs: framesToMicroseconds(start), outUs: framesToMicroseconds(end),
      }, 'primary');
      if (!checked.ok) return;
    }
    let alignmentError: number;
    if (anchorEnd !== null) {
      if (referenceFrame === null) alignmentError = UNALIGNED_PENALTY_FRAMES;
      else {
        const delta = (referenceFrame - start) - anchorEnd;
        // 完成点比关键词晚出现罚两倍：宁可动作略早于词尾落地，也不要词说完了动作还没做完。
        alignmentError = Math.abs(delta) + (delta > 0 ? delta : 0);
      }
    } else alignmentError = 0;
    const choice: WindowChoice = {
      range: { inFrame: start, outFrame: end }, full, borrowedFrames, alignmentError,
      referenceFrame, doneFrame, doneUs,
      reason: doneFrame !== null && anchorEnd !== null && referenceFrame !== null
        ? `完成点落在源第 ${referenceFrame} 帧，按词尾偏移 ${anchorEnd} 帧对齐（偏差 ${(referenceFrame - start) - anchorEnd} 帧）`
        : (required.length ? '覆盖本句必要动作/状态证据' : '在候选有效窗内取段'),
    };
    if (betterChoice(choice, best)) best = choice;
  };

  for (const segment of segments) {
    const len = segment.outFrame - segment.inFrame;
    if (len < 1) continue;
    let targetStart = segment.inFrame;
    if (referenceFrame !== null && anchorEnd !== null) targetStart = referenceFrame - anchorEnd;
    else if (required.length) targetStart = reqFloorIn[0];
    if (options.fixedStart != null) {
      const start = options.fixedStart;
      if (start < segment.inFrame || start + desired > segment.outFrame) continue;
      consider(start, start + desired, true, 0);
      continue;
    }
    let lo = segment.inFrame;
    let hi = segment.outFrame - desired;
    if (doneFrame !== null && marginFrame !== null) lo = Math.max(lo, marginFrame - desired);
    if (required.length) {
      hi = Math.min(hi, Math.min(...reqFloorIn));
      lo = Math.max(lo, Math.max(...reqCeilOut) - desired);
    }
    if (lo <= hi) {
      const clamped = Math.min(hi, Math.max(lo, targetStart));
      if (hi - lo <= 400) {
        for (let start = lo; start <= hi; start += 1) consider(start, start + desired, true, 0);
      } else {
        consider(clamped, clamped + desired, true, 0);
        consider(lo, lo + desired, true, 0);
        consider(hi, hi + desired, true, 0);
        for (let offset = 1; offset <= 60; offset += 1) {
          for (const start of [clamped - offset, clamped + offset]) {
            if (start >= lo && start <= hi) consider(start, start + desired, true, 0);
          }
        }
      }
      continue;
    }
    // 片段装不下整句：尽量从对齐点或起点多取，余下由同句合格候选补镜。始终留在当前自由片段内。
    if (doneFrame !== null && marginFrame !== null && (segment.inFrame > doneFrame || segment.outFrame < marginFrame)) continue;
    let start = Math.min(segment.outFrame - 1, Math.max(segment.inFrame, targetStart));
    if (doneFrame !== null) start = Math.max(segment.inFrame, Math.min(start, doneFrame));
    let end = Math.min(segment.outFrame, Math.max(start + 1, start + desired));
    if (doneFrame !== null && marginFrame !== null) end = Math.max(end, Math.min(segment.outFrame, marginFrame));
    if (required.length) {
      const reqMaxStart = Math.min(...reqFloorIn);
      const reqMinOut = Math.max(...reqCeilOut);
      if (segment.inFrame > reqMaxStart || segment.outFrame < reqMinOut) continue;
      start = Math.max(segment.inFrame, Math.min(start, reqMaxStart));
      end = Math.max(end, Math.min(segment.outFrame, reqMinOut));
      end = Math.min(end, segment.outFrame, start + desired);
    }
    if (end > start) {
      if (end - start > desired) end = start + desired;
      consider(start, end, end - start === desired, 0);
      // 现有 0.5 秒借用：只延出点、且不碰已用区间/禁入区，仍通过 policy 最终复验。
      const short = desired - (end - start);
      if (short > 0 && short <= BORROW_MAX_FRAMES) {
        const extended = end + short;
        if (extended <= usable.outFrame && !overlapsAny({ inFrame: end, outFrame: extended }, options.used)) {
          consider(start, extended, true, short);
        }
      }
    }
  }
  return best;
}

/* ------------------------------ 补镜窗规划 ------------------------------ */

function continuationSegments(file: SchedulingFile, policy: TakePolicy | null,
  used: readonly CutFitFrameRange[]): CutFitFrameRange[] {
  const usable = cutFitUsableFrames(file);
  if (usable.outFrame <= usable.inFrame) return [];
  let segments: CutFitFrameRange[];
  if (policy) {
    const allowed = mergeFrameRanges(policy.allowedWindowsUs.map(item => ({
      inFrame: Math.max(usable.inFrame, timeUsToFrameCeil(item.inUs, SCHEDULING_FPS)),
      outFrame: Math.min(usable.outFrame, timeUsToFrameFloor(item.outUs, SCHEDULING_FPS)),
    })).filter(item => item.outFrame > item.inFrame));
    const forbidden = policyFrameWindows(policy.forbiddenUs, usable);
    segments = allowed.flatMap(item => subtractFrameRanges(item, forbidden));
  } else {
    const base = baseTakeRange(usable, file.matchRange ?? null);
    segments = base ? [base] : [];
  }
  return segments.flatMap(item => subtractFrameRanges(item, used));
}

interface FillerCandidate { file: SchedulingFile; order: number; }

function planFillersFor(remainingFrames: number, candidates: readonly FillerCandidate[],
  usedRanges: Map<string, CutFitFrameRange[]>, requirePolicy: boolean): PlannedFiller[] | null {
  let remaining = remainingFrames;
  const fillers: PlannedFiller[] = [];
  for (const candidate of candidates) {
    if (remaining <= 0) break;
    const file = candidate.file;
    const policy = file.policy ?? null;
    if ((requirePolicy || policy) && !hasMatchingPolicy(file)) continue;
    const usable = cutFitUsableFrames(file);
    if (usable.outFrame <= usable.inFrame) continue;
    const { doneUs, doneFrame, marginFrame } = discreteDoneFrame(file, policy, usable);
    const hasAction = doneUs !== null;
    if (hasAction && (doneFrame === null || marginFrame === null)) continue;
    if (hasAction) {
      // 与主镜同一资格：动作必须落在候选取段窗内。
      const base = baseTakeRange(usable, file.matchRange ?? null);
      if (!base || doneFrame! < base.inFrame || doneFrame! > base.outFrame) continue;
    }
    const anchorFrame = policy && policy.requiredEvidenceUs.length
      ? timeUsToFrameFloor(policy.requiredEvidenceUs[0].inUs, SCHEDULING_FPS)
      : (doneFrame ?? null);
    for (let round = 0; round < 16 && remaining > 0; round += 1) {
      const used = usedRanges.get(file.assetId) ?? [];
      const segments = continuationSegments(file, policy, used)
        .filter(segment => segment.outFrame - segment.inFrame >= MIN_FILLER_FRAMES);
      if (!segments.length) break;
      // 含动作完成/证据的片段优先，其次更长、更早的片段。
      const ranked = [...segments].sort((left, right) => {
        const leftHas = anchorFrame !== null && left.inFrame <= anchorFrame && left.outFrame > anchorFrame ? 1 : 0;
        const rightHas = anchorFrame !== null && right.inFrame <= anchorFrame && right.outFrame > anchorFrame ? 1 : 0;
        return rightHas - leftHas || (right.outFrame - right.inFrame) - (left.outFrame - left.inFrame)
          || left.inFrame - right.inFrame;
      });
      let placed: PlannedFiller | null = null;
      for (const segment of ranked) {
        const segLen = segment.outFrame - segment.inFrame;
        if (remaining <= segLen) {
          if (remaining < MIN_FILLER_FRAMES) break;
          const starts = anchorFrame !== null
            ? [Math.min(segment.outFrame - remaining, Math.max(segment.inFrame, anchorFrame)), segment.inFrame]
            : [segment.inFrame];
          for (const start of new Set(starts)) {
            const range = { inFrame: start, outFrame: start + remaining };
            if (hasAction && range.outFrame < marginFrame!) continue;
            if (policy && !verifyActualClip(policy, {
              inUs: framesToMicroseconds(range.inFrame), outUs: framesToMicroseconds(range.outFrame),
            }, 'continuation').ok) continue;
            placed = { file, range, lengthFrames: remaining, anchorFrame, reason: '同句合格候选补镜（延续结果/证据）' };
            break;
          }
        } else {
          let takeLen = segLen;
          if (remaining - takeLen < MIN_FILLER_FRAMES) {
            takeLen = remaining - MIN_FILLER_FRAMES;
            if (takeLen < MIN_FILLER_FRAMES) continue;
          }
          const starts = anchorFrame !== null
            ? [Math.min(segment.outFrame - takeLen, Math.max(segment.inFrame, anchorFrame)), segment.inFrame]
            : [segment.inFrame];
          for (const start of new Set(starts)) {
            const range = { inFrame: start, outFrame: start + takeLen };
            if (hasAction && range.outFrame < marginFrame!) continue;
            if (policy && !verifyActualClip(policy, {
              inUs: framesToMicroseconds(range.inFrame), outUs: framesToMicroseconds(range.outFrame),
            }, 'continuation').ok) continue;
            placed = { file, range, lengthFrames: takeLen, anchorFrame, reason: '同句合格候选补镜（延续结果/证据）' };
            break;
          }
        }
        if (placed) break;
      }
      if (!placed) break;
      fillers.push(placed);
      remaining -= placed.lengthFrames;
      const nextUsed = usedRanges.get(file.assetId) ?? [];
      nextUsed.push({ ...placed.range });
      usedRanges.set(file.assetId, nextUsed);
    }
  }
  return remaining > 0 ? null : fillers;
}

/* ------------------------------ 整片规划 ------------------------------ */

interface CandidateEntry {
  file: SchedulingFile;
  takeRange: { inUs: number; outUs: number } | null;
  order: number;
  primary: boolean;
}

function candidatesForShot(shot: CutFitShotInput, lineTakes: ReadonlyMap<number, SchedulingLineTake>,
  requirePolicy: boolean): CandidateEntry[] {
  let primaryTake: { inUs: number; outUs: number } | null = null;
  for (const lineIndex of shot.lineIndexes) {
    const take = lineTakes.get(lineIndex);
    if (take && take.takeInUs !== null && take.takeOutUs !== null) {
      primaryTake = { inUs: take.takeInUs, outUs: take.takeOutUs };
      break;
    }
  }
  const entries = new Map<string, CandidateEntry>();
  const add = (file: SchedulingFile, isPrimary: boolean): void => {
    // 口播/原声保护镜头不参与自动移切点：保留旧规则的原声取段与保护余量。
    if (file.speech || ((requirePolicy || file.policy) && !hasMatchingPolicy(file))) return;
    const key = file.candidateId ?? file.assetId;
    const existing = entries.get(key);
    if (existing) {
      // 同一候选身份以带 policy 的候选对象为准（保留来源/策略，不改变身份）。
      if (!existing.file.policy && file.policy) existing.file = { ...existing.file, ...file };
      if (isPrimary && primaryTake) existing.takeRange = primaryTake;
      return;
    }
    const takeRange = isPrimary ? (primaryTake ?? file.matchRange ?? null) : (file.matchRange ?? null);
    entries.set(key, { file, takeRange, order: entries.size, primary: isPrimary });
  };
  if (requirePolicy || shot.primary.policy) {
    for (const index of shot.lineIndexes) {
      const take = lineTakes.get(index);
      const primary = take && matchedSchedulingCandidate(take, shot.primary, shot.substitution);
      if (primary) add(primary, !shot.substitution);
    }
  } else add(shot.primary, true);
  for (const lineIndex of shot.lineIndexes) {
    const take = lineTakes.get(lineIndex);
    if (!take) continue;
    for (const candidate of take.candidates) add(candidate, false);
  }
  return [...entries.values()];
}

function fillerCandidatesForShot(shot: CutFitShotInput, lineTakes: ReadonlyMap<number, SchedulingLineTake>,
  primary: SchedulingFile): FillerCandidate[] {
  const entries = new Map<string, FillerCandidate>();
  const add = (file: SchedulingFile): void => {
    if (file.speech) return;
    const key = file.candidateId ?? file.assetId;
    const existing = entries.get(key);
    if (existing) {
      if (!existing.file.policy && file.policy) existing.file = { ...existing.file, ...file };
      return;
    }
    entries.set(key, { file, order: entries.size });
  };
  for (const lineIndex of shot.lineIndexes) {
    for (const candidate of lineTakes.get(lineIndex)?.candidates ?? []) add(candidate);
  }
  add(primary);
  return [...entries.values()];
}

function reliableNarration(narration: NarrationTake | undefined, text: string): narration is NarrationTake {
  if (!narration || !(narration.durationUs > 0) || !narration.words?.length) return false;
  return mapCharTimes(narration.words, text, narration.durationUs) !== null;
}

function narrationFrames(durationUs: number): number {
  return Math.max(1, Math.ceil(durationUs / FRAME_US - 1e-6));
}

/**
 * 纯规划入口：给 activeItems 里每个 shot 算出最终主镜窗与同句补镜窗。
 * 规划不出来的句子不出现在 cuts 里（arrangeFormulaTime 对该句走旧规则）。
 */
export function planCutFit(input: PlanCutFitInput): CutFitPlan {
  const requirePolicy = Boolean(input.requirePolicy);
  const planned: Array<{ shot: CutFitShotInput; cut: PlannedCut; need: number; remaining: number }> = [];
  const usedRanges = new Map<string, CutFitFrameRange[]>();
  for (const [assetId, ranges] of input.reservedRanges ?? []) usedRanges.set(assetId, [...ranges]);
  const addUsed = (assetId: string, range: CutFitFrameRange): void => {
    const ranges = usedRanges.get(assetId) ?? [];
    ranges.push({ ...range });
    usedRanges.set(assetId, ranges);
  };

  for (const shot of input.shots) {
    if (!shot.lineIndexes.length) continue;
    if (shot.primary.speech) continue;
    let reliable = true;
    let shotFrames = 0;
    let anchor: (CutAnchor & { startFrame: number; endFrame: number }) | null = null;
    for (const lineIndex of shot.lineIndexes) {
      const take = input.lineTakes.get(lineIndex);
      const narration = input.narrations.get(lineIndex);
      if (!take || take.manual || !narration || !reliableNarration(narration, take.text || narration.text)) {
        reliable = false;
        break;
      }
      const lineAnchor = cutAnchorOf(take.text || narration.text, narration.words, narration.durationUs, take.need?.action ?? null);
      if (lineAnchor && !anchor) anchor = { ...lineAnchor, startFrame: shotFrames + timeUsToFrameNearest(lineAnchor.startUs, SCHEDULING_FPS),
        endFrame: shotFrames + timeUsToFrameNearest(lineAnchor.endUs, SCHEDULING_FPS) };
      shotFrames += narration.durationFrames ?? narrationFrames(narration.durationUs);
    }
    if (!reliable || !anchor) continue;
    const entries = candidatesForShot(shot, input.lineTakes, requirePolicy);
    if (!entries.length) continue;
    const prev = planned.at(-1);
    const adjacentPrev = prev && prev.shot.activeIndex + 1 === shot.activeIndex ? prev : null;
    const prevFullyByMain = adjacentPrev
      ? adjacentPrev.remaining === 0 && prev!.cut.range.outFrame - prev!.cut.range.inFrame === prev!.need : false;

    interface Ranked { entry: CandidateEntry; window: WindowChoice; sharedFromLine: number | null; }
    const betterRanked = (left: Ranked, right: Ranked | null): boolean => {
      if (!right) return true;
      if (left.window.full !== right.window.full) return left.window.full;
      if (left.window.alignmentError !== right.window.alignmentError) {
        return left.window.alignmentError < right.window.alignmentError;
      }
      if (left.entry.order !== right.entry.order) return left.entry.order < right.entry.order;
      if (!left.window.full) {
        const leftLen = left.window.range.outFrame - left.window.range.inFrame;
        const rightLen = right.window.range.outFrame - right.window.range.inFrame;
        if (leftLen !== rightLen) return leftLen > rightLen;
      }
      if (left.window.borrowedFrames !== right.window.borrowedFrames) {
        return left.window.borrowedFrames < right.window.borrowedFrames;
      }
      return left.window.range.inFrame < right.window.range.inFrame;
    };

    let independent: Ranked | null = null;
    for (const entry of entries) {
      const window = selectPrimaryWindow(entry.file, entry.file.policy ?? null, {
        targetFrames: shotFrames, takeRange: entry.takeRange, anchorEndFrame: anchor.endFrame,
        used: usedRanges.get(entry.file.assetId) ?? [],
      });
      if (!window) continue;
      const ranked: Ranked = { entry, window, sharedFromLine: null };
      // 部分覆盖后余下的尾差不足一秒时既不能合法补镜、也不能交给旧规矩拼凑；该候选不作主镜。
      if (!window.full) {
        const remaining = shotFrames - (window.range.outFrame - window.range.inFrame);
        if (remaining > 0 && remaining < MIN_FILLER_FRAMES) continue;
      }
      if (betterRanked(ranked, independent)) independent = ranked;
    }

    // 相邻句连续画面：前句已由主镜完整覆盖，后句从前句出点起用同一原片连续画面。
    let shared: Ranked | null = null;
    if (adjacentPrev && prevFullyByMain && adjacentPrev.cut.file.assetId) {
      for (const entry of entries) {
        if (entry.file.assetId !== adjacentPrev.cut.file.assetId) continue;
        const window = selectPrimaryWindow(entry.file, entry.file.policy ?? null, {
          targetFrames: shotFrames, takeRange: entry.takeRange, anchorEndFrame: anchor.endFrame,
          used: (usedRanges.get(entry.file.assetId) ?? []).filter(range =>
            range.inFrame !== adjacentPrev.cut.range.inFrame || range.outFrame !== adjacentPrev.cut.range.outFrame),
          fixedStart: adjacentPrev.cut.range.outFrame,
        });
        if (!window || !window.full) continue;
        const ranked: Ranked = { entry, window, sharedFromLine: adjacentPrev.cut.lineIndexes[0] ?? null };
        if (!shared || window.alignmentError < shared.window.alignmentError
          || (window.alignmentError === shared.window.alignmentError && entry.order < shared.entry.order)) shared = ranked;
      }
    }
    let chosen: Ranked | null = independent;
    if (shared && (independent === null || !independent.window.full
      || shared.window.alignmentError <= independent.window.alignmentError + ACTION_DONE_HOLD_FRAMES)) {
      chosen = shared;
    }
    if (!chosen) continue;
    const range = chosen.window.range;
    const length = range.outFrame - range.inFrame;
    const remaining = shotFrames - length;
    // 尾差不足一秒又没有连续后句可接时，交给旧规则（旧规可能补镜或留缺口），不制造新的半秒补镜。
    if (remaining > 0 && remaining < MIN_FILLER_FRAMES) continue;
    const reasonParts: string[] = [];
    if (chosen.sharedFromLine !== null) reasonParts.push(`与第 ${chosen.sharedFromLine + 1} 句共用同一原片连续画面（从上一句出点接入）`);
    else if (chosen.window.doneFrame !== null && anchor) reasonParts.push(`按「${anchor.text}」对齐动作完成点`);
    else if (chosen.entry.file.policy?.requiredEvidenceUs.length) reasonParts.push('覆盖动作/状态证据窗');
    else reasonParts.push('有效窗内取段');
    if (chosen.window.doneFrame !== null) reasonParts.push(`完成后保留 ${ACTION_DONE_HOLD_FRAMES} 帧（0.5 秒余量）`);
    if (chosen.window.borrowedFrames > 0) reasonParts.push(`沿用 0.5 秒借用补足 ${chosen.window.borrowedFrames} 帧`);
    if (!chosen.window.full) reasonParts.push(`主镜先取 ${length}/${shotFrames} 帧，余下由同句合格候选补镜`);
    const cut: PlannedCut = {
      activeIndex: shot.activeIndex, lineIndexes: [...shot.lineIndexes], file: chosen.entry.file, range,
      takeRange: chosen.entry.takeRange, anchor, doneFrame: chosen.window.doneFrame, doneUs: chosen.window.doneUs,
      holdFrames: ACTION_DONE_HOLD_FRAMES, sharedFromLine: chosen.sharedFromLine,
      borrowedFrames: chosen.window.borrowedFrames, alignmentErrorFrames: chosen.window.alignmentError,
      reason: reasonParts.join('；'),
    };
    addUsed(chosen.entry.file.assetId, range);
    planned.push({ shot, cut, need: shotFrames, remaining });
  }

  // 等所有主镜落定后再规划同句补镜，补镜不重复任何已用主镜/补镜源区间。
  const fills: PlannedFill[] = [];
  const valid: typeof planned = [];
  for (const record of planned) {
    if (record.remaining > 0) {
      const candidates = fillerCandidatesForShot(record.shot, input.lineTakes, record.cut.file);
      const fillers = planFillersFor(record.remaining, candidates, usedRanges, requirePolicy);
      if (!fillers) {
        // 这一句回旧规则；后面的独立/连续计划不变，只清掉来自它的共享说明由运行时顺序自然处理。
        record.cut.sharedFromLine = null;
        for (const later of planned) if (later.cut.sharedFromLine !== null && later.shot.activeIndex === record.shot.activeIndex + 1) {
          later.cut.sharedFromLine = null;
          later.cut.reason = `${later.cut.reason}；前一镜回旧规则后不再声明连续共用`;
        }
        continue;
      }
      if (fillers.length) fills.push({ activeIndex: record.shot.activeIndex, lineIndexes: [...record.shot.lineIndexes], fillers });
    }
    valid.push(record);
  }
  return { version: CUT_FIT_VERSION, cuts: valid.map(item => item.cut), fills };
}
