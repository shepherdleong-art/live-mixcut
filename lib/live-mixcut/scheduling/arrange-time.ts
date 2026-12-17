/**
 * 排时间：配音之后调用。用实际配音时长和有效片段，算出每个镜头取哪一截、
 * 哪里多用一点原片、哪里插补镜、结尾镜头和收尾，生成画面轨、声音轨、字幕和审片标记。
 *
 * 规矩 g 在这里；规矩 h 的检查见 validate.ts。
 *
 * 工单 06 起，逐句匹配的结果也带进来：
 * - 主镜头按这一句匹配到的原片时段取，不再从有效片段开头取。
 * - 补镜只用这一句的合格候选；候选用尽就报这一句的缺口，不拿无关全景或「重复用」顶上。
 * - 匹配时段与当前有效片段对不上、或动作做完那一下已不在有效片段里时，拒绝这个候选并记缺口。
 */
import {
  type BatchShotUsage, type NarrationTake, type SchedulingFile, type SchedulingJudgment, type SchedulingLineGap, type SchedulingLineTake,
  type SchedulingMark, type SchedulingSlotMaterial, type SchedulingSpeech, type SchedulingUnifiedNarration,
  type SchedulingUnifiedNarrationLine, type TimelineClip, type TimelinePlan,
  type TimelineSound, type TimelineWord, type VoicePlan,
  BORROW_MAX_US, CUT_FIT_VERSION, MIN_FILLER_US, PREFERRED_MIN_SHOT_US, SCHEDULING_FPS, SCHEDULING_VERSION, SPEECH_MARGIN_US, TAIL_US,
  type CutDecision, type CutFitVersion, hasMatchingPolicy, matchedSchedulingCandidate,
} from './types.ts';
import { timeUsToFrameCeil, timeUsToFrameFloor, timeUsToFrameNearest } from '../../media-core/render-contract.ts';
import { hasFormulaPlacement } from '../formula/material-placement.ts';
import { filenameShotScale, isWideMaterial } from '../formula/parse.ts';
import { isVoiceOver, stripEmoji } from './text.ts';
import { visualDetailOf, showsSurfaceContact, showsVisualDetail } from '../visual-detail.ts';
import { relatedAssetIds } from './voice.ts';
import { EDITORIAL_RULES_VERSION, verifyActualClip, type EditorialRulesVersion, type TakePolicy } from '../editorial/action-state-policy.ts';
import { planCutFit, type CutFitShotInput, type PlannedCut, type PlannedFiller } from './cut-fit.ts';
import {
  UNIFIED_NARRATION_ID, UNIFIED_NARRATION_SOUND_ID, UNIFIED_NARRATION_VERSION,
} from '../formula/unified-narration-align.ts';

const FRAME_US = 1_000_000 / SCHEDULING_FPS;
/** 0.75 秒收尾，在 25fps 下就近取 19 帧。 */
const TAIL_FRAMES = timeUsToFrameNearest(TAIL_US, SCHEDULING_FPS);
/** 多用原片的上限 0.5 秒，在 25fps 下向下取 12 帧。 */
const BORROW_MAX_FRAMES = timeUsToFrameFloor(BORROW_MAX_US, SCHEDULING_FPS);
/** 补镜最短 1 秒，在 25fps 下向上取 25 帧。 */
const MIN_FILLER_FRAMES = timeUsToFrameCeil(MIN_FILLER_US, SCHEDULING_FPS);
// 短于一秒半时优先移动相邻切点，能留足素材时给单镜约两秒。
const SHORT_SHOT_FRAMES = timeUsToFrameCeil(PREFERRED_MIN_SHOT_US, SCHEDULING_FPS);
const COMFORTABLE_SHOT_FRAMES = 2 * SCHEDULING_FPS;
/** 动作做完后留的余量；用户看完对比样片后定为 0.5 秒。 */
const ACTION_DONE_MARGIN_FRAMES = timeUsToFrameNearest(500_000, SCHEDULING_FPS);
const ACTION_DONE_MARGIN_US = framesToMicroseconds(ACTION_DONE_MARGIN_FRAMES);

export function microsecondsToFrames(us: number): number {
  return Math.max(0, Math.round(us / FRAME_US));
}
export function framesToMicroseconds(frames: number): number {
  return Math.round(frames * 1_000_000 / SCHEDULING_FPS);
}
/**
 * 取最近的帧边界；如果这个落点越过硬边界（素材长度、被剪掉的倒数和口令），
 * 就往里收一帧。单纯四舍五入会把出点顶到素材长度之外。
 */
function frameWithin(us: number, lowerUs: number, upperUs: number): number {
  let frame = Math.max(0, Math.round(us / FRAME_US));
  if (framesToMicroseconds(frame) < lowerUs) frame += 1;
  if (framesToMicroseconds(frame) > upperUs) frame -= 1;
  return Math.max(0, frame);
}

/**
 * One normalized bound for every source consumer. A frozen hard range is a
 * ceiling, never just a hint: usable/video duration and the hard range all
 * intersect here so no later path can reach past it by reading usableOutUs.
 */
function effectiveBounds(file: SchedulingFile): { inUs: number; outUs: number } {
  const hard = file.hardRange;
  const inUs = Math.max(0, file.usableInUs, hard?.inUs ?? 0);
  const outUs = Math.min(file.durationUs, file.usableOutUs, hard?.outUs ?? file.durationUs);
  return { inUs, outUs };
}

export interface SchedulingArrangeInput {
  batchUsage?: BatchShotUsage;
  plan: VoicePlan;
  materials: SchedulingSlotMaterial[];
  narrations: readonly NarrationTake[];
  judgment: SchedulingJudgment | null;
  /** 原脚本号和份次，用于结尾全景镜头的轮流；份次从 1 数。 */
  scriptNumber: string;
  copyIndex: number;
  /** 逐句匹配的取段与合格候选；没有时按旧规矩从整片素材池取补镜。 */
  lineTakes?: ReadonlyArray<SchedulingLineTake>;
  /** 02：显式新规则；旧输入不传保持旧行为。 */
  editorialRulesVersion?: EditorialRulesVersion;
  /**
   * 04：显式启用按关键词/动作完成点规划切点的规则版本；不传、无可靠词、人工锁定、
   * 外部整篇均分、原声保护或已有缺口时保持旧规则。
   */
  cutFitVersion?: CutFitVersion;
  /** 06：内部统一配音整稿模式的可选输入；不传走旧逐行/外部整篇。 */
  unifiedNarration?: SchedulingUnifiedNarration;
}

/** 整行窗口按 25fps 向上取帧边界，保证画面预算不短于真实声音窗口。 */
function narrationFrameCeil(us: number): number {
  return Math.max(0, Math.ceil(us / FRAME_US - 1e-6));
}

function unifiedNarrationPlanner(plan: VoicePlan, unified: SchedulingUnifiedNarration) {
  const fail = (message: string): never => { throw new Error(`整稿配音输入无效：${message}`); };
  if (!unified || unified.version !== UNIFIED_NARRATION_VERSION) fail('版本不是 single-take/1');
  if (!Number.isSafeInteger(unified.durationUs) || unified.durationUs <= 0) fail('整段音频时长无效');
  if (typeof unified.relativePath !== 'string' || !unified.relativePath.trim()) fail('缺少整段 WAV 路径');
  if (typeof unified.contentFingerprint !== 'string' || !unified.contentFingerprint.trim()) fail('缺少整段音频指纹');
  const expectedLines = plan.lines.filter(line => !line.fate);
  if (!Array.isArray(unified.lines) || unified.lines.length !== expectedLines.length) {
    fail(`行窗口数量 ${Array.isArray(unified.lines) ? unified.lines.length : 0} 与需要配音的 ${expectedLines.length} 行不一致`);
  }
  const takes = new Map<number, NarrationTake>();
  const lines = new Map<number, SchedulingUnifiedNarrationLine>();
  const flatWords: Array<{ text: string; startUs: number; endUs: number }> = [];
  let previousWindowEndUs = 0;
  for (let i = 0; i < unified.lines.length; i += 1) {
    const line = unified.lines[i], expected = expectedLines[i];
    if (!line || line.lineIndex !== expected.index) {
      fail(`第 ${i + 1} 个行窗口 lineIndex=${line?.lineIndex} 与应配音第 ${expected.index + 1} 行不一致`);
    }
    if (line.text !== expected.text) fail(`第 ${line.lineIndex + 1} 行文本与冻结文案不一致`);
    if (!Array.isArray(line.words) || !line.words.length) fail(`第 ${line.lineIndex + 1} 行没有逐词时间`);
    if (!Number.isSafeInteger(line.windowStartUs) || !Number.isSafeInteger(line.windowEndUs)
      || line.windowEndUs <= line.windowStartUs) fail(`第 ${line.lineIndex + 1} 行窗口无效`);
    if (line.windowStartUs !== previousWindowEndUs) {
      fail(`第 ${line.lineIndex + 1} 行窗口未从上一行结束 ${previousWindowEndUs} 微秒连续开始`);
    }
    if (line.windowEndUs > unified.durationUs) fail(`第 ${line.lineIndex + 1} 行窗口超过整段音频时长`);
    if (i === unified.lines.length - 1 && line.windowEndUs !== unified.durationUs) {
      fail(`最后一行的窗口结束 ${line.windowEndUs} 没有覆盖整段音频时长 ${unified.durationUs}`);
    }
    let previousEnd = Number.NEGATIVE_INFINITY;
    let firstStart: number | null = null, lastEnd: number | null = null;
    const words: Array<{ text: string; startUs: number; endUs: number }> = [];
    for (let w = 0; w < line.words.length; w += 1) {
      const word = line.words[w];
      if (!word || typeof word.text !== 'string' || !word.text.trim()) fail(`第 ${line.lineIndex + 1} 行第 ${w + 1} 个词无效`);
      if (!Number.isSafeInteger(word.startUs) || !Number.isSafeInteger(word.endUs) || word.endUs <= word.startUs) {
        fail(`第 ${line.lineIndex + 1} 行第 ${w + 1} 个词时间无效`);
      }
      if (word.startUs < line.windowStartUs || word.endUs > line.windowEndUs) {
        fail(`第 ${line.lineIndex + 1} 行第 ${w + 1} 个词超出本行窗口`);
      }
      if (word.startUs < previousEnd) fail(`第 ${line.lineIndex + 1} 行第 ${w + 1} 个词时间倒退或重叠`);
      if (w === 0) firstStart = word.startUs;
      lastEnd = word.endUs;
      previousEnd = word.endUs;
      const copy = { text: word.text, startUs: word.startUs, endUs: word.endUs };
      words.push(copy);
      flatWords.push(copy);
    }
    if (line.speechStartUs !== firstStart || line.speechEndUs !== lastEnd) {
      fail(`第 ${line.lineIndex + 1} 行 speech 起止不等于首尾真实词边界`);
    }
    if (line.speechStartUs < line.windowStartUs || line.speechEndUs > line.windowEndUs) {
      fail(`第 ${line.lineIndex + 1} 行真实语音超出本行窗口`);
    }
    const normalizedLine: SchedulingUnifiedNarrationLine = {
      lineIndex: line.lineIndex, text: line.text, speechStartUs: line.speechStartUs, speechEndUs: line.speechEndUs,
      windowStartUs: line.windowStartUs, windowEndUs: line.windowEndUs, words,
    };
    lines.set(line.lineIndex, normalizedLine);
    const startFrame = narrationFrameCeil(line.windowStartUs), endFrame = narrationFrameCeil(line.windowEndUs);
    if (endFrame <= startFrame) fail(`第 ${line.lineIndex + 1} 行窗口短于 25fps 一帧，无法可靠排画面`);
    takes.set(line.lineIndex, {
      lineIndex: line.lineIndex, text: line.text, durationUs: line.windowEndUs - line.windowStartUs,
      durationFrames: endFrame - startFrame,
      words: words.map(word => ({ text: word.text, startUs: word.startUs - line.windowStartUs, endUs: word.endUs - line.windowStartUs })),
      contentFingerprint: unified.contentFingerprint,
    });
    previousWindowEndUs = line.windowEndUs;
  }
  if (!Array.isArray(unified.words) || unified.words.length !== flatWords.length) {
    fail('逐词表与各行词窗口数量不一致');
  }
  for (let i = 0; i < flatWords.length; i += 1) {
    const expected = flatWords[i], actual = unified.words[i];
    if (!actual || actual.text !== expected.text || actual.startUs !== expected.startUs || actual.endUs !== expected.endUs) {
      fail(`第 ${i + 1} 个词在逐词表与行窗口里不一致`);
    }
  }
  return { takes, lines };
}

interface PictureRange { inFrame: number; outFrame: number }
interface TakeSelection { range: PictureRange | null; reason: string | null }

function usableFrames(file: SchedulingFile): PictureRange {
  const bounds = effectiveBounds(file);
  const inFrame = frameWithin(bounds.inUs, bounds.inUs, Number.POSITIVE_INFINITY);
  const outFrame = Math.max(inFrame + 1, frameWithin(bounds.outUs, 0, bounds.outUs));
  return { inFrame, outFrame };
}

/**
 * 非口播镜头的取段：有匹配时段时优先落在这段里，并保证覆盖动作做完后的 0.5 秒；
 * 没有匹配时段时沿用旧规矩（从有效片段开头取，或按动作做完倒推）。
 *
 * 返回 null 表示这个候选当前取不到这一句需要的画面，上层要记缺口，
 * 不能退回到片段开头（那会变成空镜）。
 */
function mergeFrameRanges(ranges: readonly PictureRange[]): PictureRange[] {
  const sorted = [...ranges].filter(item => item.outFrame > item.inFrame)
    .sort((left, right) => left.inFrame - right.inFrame).map(item => ({ ...item }));
  const merged: PictureRange[] = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && item.inFrame <= last.outFrame) last.outFrame = Math.max(last.outFrame, item.outFrame);
    else merged.push(item);
  }
  return merged;
}

function subtractFrameRanges(base: PictureRange, cuts: readonly PictureRange[]): PictureRange[] {
  const result: PictureRange[] = [];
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

/**
 * 02：按策略的安全窗/禁入区间选最终帧区间。
 * 主镜必须覆盖 required 证据；延续段只要求落在安全窗且不碰禁入/已用区间。
 */
function policyTakeRange(file: SchedulingFile, policy: TakePolicy, desiredFrames: number,
  role: 'primary' | 'continuation', usedFrames: readonly PictureRange[]):
  { range: PictureRange | null; reason: string | null } {
  const usable = usableFrames(file);
  const toFrames = (window: { inUs: number; outUs: number }): PictureRange | null => {
    const inFrame = Math.max(usable.inFrame, timeUsToFrameCeil(window.inUs, SCHEDULING_FPS));
    const outFrame = Math.min(usable.outFrame, timeUsToFrameFloor(window.outUs, SCHEDULING_FPS));
    return outFrame > inFrame ? { inFrame, outFrame } : null;
  };
  const allowedFrames = mergeFrameRanges(policy.allowedWindowsUs.map(toFrames)
    .filter((range): range is PictureRange => range !== null));
  const forbiddenFrames = mergeFrameRanges(policy.forbiddenUs.map(toFrames)
    .filter((range): range is PictureRange => range !== null));
  if (!allowedFrames.length) return { range: null, reason: '本句取段策略没有可用的安全窗' };
  const cuts = mergeFrameRanges([...usedFrames, ...forbiddenFrames]);
  const segments: PictureRange[] = [];
  for (const allowed of allowedFrames) segments.push(...subtractFrameRanges(allowed, cuts));
  if (!segments.length) return { range: null, reason: '本句安全窗内的画面已经被用过或属于禁入的反向动作' };
  const desired = Math.max(1, desiredFrames);
  let failure: string | null = null;
  const verify = (range: PictureRange, clipRole: 'primary' | 'continuation'): string | null => {
    const check = verifyActualClip(policy, {
      inUs: framesToMicroseconds(range.inFrame), outUs: framesToMicroseconds(range.outFrame),
    }, clipRole);
    if (check.ok) return null;
    return check.violations[0]?.message ?? '实际取段未通过证据复验';
  };
  if (role === 'continuation') {
    const ordered = [...segments].sort((left, right) => (right.outFrame - right.inFrame) - (left.outFrame - left.inFrame));
    for (const segment of ordered) {
      const length = Math.min(desired, segment.outFrame - segment.inFrame);
      if (length < 1) continue;
      const range = { inFrame: segment.inFrame, outFrame: segment.inFrame + length };
      const problem = verify(range, 'continuation');
      if (!problem) return { range, reason: null };
      failure ??= problem;
    }
    return { range: null, reason: failure ?? '没有可用的安全延续画面' };
  }
  for (const segment of segments) {
    const length = Math.min(desired, segment.outFrame - segment.inFrame);
    if (length < 1) continue;
    const maxStart = segment.outFrame - length;
    const preferred = new Set<number>();
    for (const required of policy.requiredEvidenceUs) {
      const target = timeUsToFrameFloor(required.inUs, SCHEDULING_FPS);
      for (const offset of [0, -1, 1]) {
        preferred.add(Math.min(maxStart, Math.max(segment.inFrame, target + offset)));
      }
    }
    preferred.add(segment.inFrame);
    preferred.add(maxStart);
    for (const start of [...preferred].sort((a, b) => a - b)) {
      const range = { inFrame: start, outFrame: start + length };
      const problem = verify(range, 'primary');
      if (!problem) return { range, reason: null };
      failure ??= problem;
    }
    // 兜底逐帧扫描（证据点与帧边界不齐时仍能选出合法起点）。
    if (maxStart - segment.inFrame <= 4000) {
      for (let start = segment.inFrame; start <= maxStart; start += 1) {
        if (preferred.has(start)) continue;
        const range = { inFrame: start, outFrame: start + length };
        const problem = verify(range, 'primary');
        if (!problem) return { range, reason: null };
        failure ??= problem;
      }
    }
  }
  return { range: null, reason: failure ?? '本句安全窗内没有能覆盖动作/状态证据的取段' };
}

function selectTakeFrames(file: SchedulingFile, desiredFrames: number,
  takeRange?: { inUs: number; outUs: number } | null): TakeSelection {
  const usable = usableFrames(file);
  const desired = Math.max(1, desiredFrames);
  if (file.policy) {
    const selected = policyTakeRange(file, file.policy, desired, 'primary', []);
    return { range: selected.range, reason: selected.reason };
  }
  const take = takeRange ?? file.matchRange ?? null;
  const action = file.action;
  const hasAction = Boolean(action?.seen && action.doneUs !== null && action.doneUs > action.startUs);
  const doneUs = hasAction ? action!.doneUs! : null;

  // 旧规矩：没有逐句匹配时段，仍按有效片段和动作打点取段；动作越界就夹进有效片段。
  if (!take) {
    if (!hasAction || doneUs === null) {
      return { range: { inFrame: usable.inFrame,
        outFrame: Math.min(usable.outFrame, usable.inFrame + desired) }, reason: null };
    }
    const doneFrame = Math.min(usable.outFrame,
      frameWithin(doneUs + ACTION_DONE_MARGIN_US, usable.inFrame, usable.outFrame));
    const inFrame = Math.max(usable.inFrame, doneFrame - desired);
    return { range: { inFrame, outFrame: Math.min(usable.outFrame, inFrame + desired) }, reason: null };
  }

  // 有匹配时段：先确认动作做完那一下仍落在当前有效片段里，再看匹配时段与有效片段的交集。
  if (hasAction && doneUs !== null) {
    if (doneUs < framesToMicroseconds(usable.inFrame) || doneUs > framesToMicroseconds(usable.outFrame)) {
      return { range: null, reason: '动作打点不在当前有效片段里，剪不进本句需要的动作' };
    }
  }
  const takeInFrame = Math.max(usable.inFrame, timeUsToFrameCeil(take.inUs, SCHEDULING_FPS));
  const takeOutFrame = Math.min(usable.outFrame, timeUsToFrameFloor(take.outUs, SCHEDULING_FPS));
  if (takeOutFrame <= takeInFrame) {
    return { range: null, reason: '匹配到的时段不在当前有效片段里' };
  }
  if (!hasAction || doneUs === null) {
    return { range: { inFrame: takeInFrame,
      outFrame: Math.max(takeInFrame + 1, Math.min(takeOutFrame, takeInFrame + desired)) }, reason: null };
  }
  const doneFrame = Math.min(usable.outFrame, timeUsToFrameNearest(doneUs, SCHEDULING_FPS));
  if (takeOutFrame < doneFrame) return { range: null, reason: '匹配到的时段没有覆盖动作做完' };
  if (takeInFrame > doneFrame) return { range: null, reason: '匹配到的时段晚于动作做完，看不到动作' };
  const marginFrame = Math.min(usable.outFrame,
    timeUsToFrameNearest(doneUs + ACTION_DONE_MARGIN_US, SCHEDULING_FPS));
  const endFrame = Math.min(marginFrame, takeOutFrame);
  const inFrame = Math.max(takeInFrame, endFrame - desired);
  return { range: { inFrame, outFrame: Math.max(inFrame + 1, Math.min(takeOutFrame, inFrame + desired)) }, reason: null };
}

/**
 * 本句候选里还没剪进去的那一段：同一份原片的不同时段可以继续给这一句补镜，
 * 但绝不重复已经用过的同一截画面（那才是「都用过了就重复用」）。
 * 没有足够长的空闲段就返回 null，由上层换下一个候选或记缺口。
 */
function freeTakeFrames(file: SchedulingFile, desiredFrames: number,
  usedFrames: readonly PictureRange[]): PictureRange | null {
  const usable = usableFrames(file);
  const take = file.matchRange ?? null;
  let inFrame = usable.inFrame;
  let outFrame = usable.outFrame;
  if (take) {
    inFrame = Math.max(usable.inFrame, timeUsToFrameCeil(take.inUs, SCHEDULING_FPS));
    outFrame = Math.min(usable.outFrame, timeUsToFrameFloor(take.outUs, SCHEDULING_FPS));
  }
  if (outFrame - inFrame < MIN_FILLER_FRAMES) return null;
  const occupied = [...usedFrames].sort((left, right) => left.inFrame - right.inFrame);
  const free: PictureRange[] = [];
  let cursorFrame = inFrame;
  for (const segment of occupied) {
    if (segment.outFrame <= cursorFrame) continue;
    const freeEnd = Math.min(outFrame, segment.inFrame);
    if (freeEnd - cursorFrame >= MIN_FILLER_FRAMES) free.push({ inFrame: cursorFrame, outFrame: freeEnd });
    cursorFrame = Math.max(cursorFrame, segment.outFrame);
    if (cursorFrame >= outFrame) break;
  }
  if (outFrame - cursorFrame >= MIN_FILLER_FRAMES) free.push({ inFrame: cursorFrame, outFrame });
  if (!free.length) return null;
  // 先用最长的一段；补镜不够这一句剩余长度时，上层会接着换候选。
  const best = free.sort((left, right) => (right.outFrame - right.inFrame) - (left.outFrame - left.inFrame))[0];
  return { inFrame: best.inFrame, outFrame: Math.min(best.outFrame, best.inFrame + Math.max(1, desiredFrames)) };
}

/** 口播的有效片段：说话起止前后各留 0.2 秒，余量不能伸进被剪掉的倒数和口令。 */
export function voiceUsableRange(file: SchedulingFile): { inUs: number; outUs: number } {
  const speech: SchedulingSpeech | null = file.speech;
  const bounds = effectiveBounds(file);
  if (!speech) return bounds;
  const headLimit = speech.headCutEndUs ?? 0;
  const tailLimit = speech.tailCutStartUs ?? file.durationUs;
  const inUs = Math.max(bounds.inUs, headLimit, speech.startUs - SPEECH_MARGIN_US);
  const outUs = Math.min(bounds.outUs, tailLimit, speech.endUs + SPEECH_MARGIN_US);
  if (outUs <= inUs) {
    return {
      inUs: Math.max(bounds.inUs, speech.startUs),
      outUs: Math.min(bounds.outUs, speech.endUs),
    };
  }
  return { inUs, outUs };
}

export function voiceFrames(file: SchedulingFile): PictureRange {
  const bounds = effectiveBounds(file);
  const range = voiceUsableRange(file);
  const speech = file.speech;
  const headLimit = Math.max(speech?.headCutEndUs ?? 0, bounds.inUs);
  const tailLimit = Math.min(bounds.outUs, speech?.tailCutStartUs ?? file.durationUs);
  const inFrame = frameWithin(Math.max(bounds.inUs, range.inUs), headLimit, Number.POSITIVE_INFINITY);
  let outFrame = Math.max(inFrame + 1, frameWithin(Math.min(tailLimit, range.outUs), 0, tailLimit));
  // 有效片段在停顿后只留下下一句话的半个字。把音画一起收回到上句的正常尾部余量。
  const endUs = framesToMicroseconds(outFrame);
  const words = speech?.words ?? [];
  const clippedIndex = words.findIndex(word => word.startUs < endUs && word.endUs > endUs);
  const previous = words[clippedIndex - 1];
  if (previous && previous.endUs > framesToMicroseconds(inFrame)
    && previous.endUs + SPEECH_MARGIN_US <= words[clippedIndex].startUs) {
    outFrame = frameWithin(previous.endUs + SPEECH_MARGIN_US, previous.endUs, words[clippedIndex].startUs);
  }
  return { inFrame, outFrame };
}

/** 一段画面在时间轴上对应的素材和取段；短镜头调配后要按同一段重算。 */
interface ClipSource {
  file: SchedulingFile;
  take: { inUs: number; outUs: number } | null;
}

/** 在相邻切点之间调配时长。口播隔开两组画面，配音和字幕始终按原时刻播放。 */
function balanceShortShots(clips: TimelineClip[], sources: readonly ClipSource[], protectedLines: ReadonlySet<number>): void {
  const locked = (clip: TimelineClip) => clip.kind === 'vo' || clip.lineIndexes.some(line => protectedLines.has(line));
  const lengths = clips.map(clip => clip.timelineEndFrame - clip.timelineStartFrame);
  const protectedMinimum = clips.map((clip, index) => {
    const file = sources[index].file;
    if (!file.hardRange) return 1;
    return Math.max(1, timeUsToFrameFloor(file.hardRange.outUs, SCHEDULING_FPS)
      - microsecondsToFrames(clip.sourceInUs));
  });
  for (const [index, clip] of clips.entries()) {
    const file = sources[index].file;
    if (lengths[index] >= SHORT_SHOT_FRAMES || locked(clip)) continue;
    const range = usableFrames(file);
    const target = Math.min(COMFORTABLE_SHOT_FRAMES, range.outFrame - range.inFrame);
    if (target < SHORT_SHOT_FRAMES) continue;

    // 连续几句都很短时，可以移动多个切点。只向左右各约四秒内的镜头借时长。
    const donors: { index: number; frames: number }[] = [];
    let proposed = lengths[index];
    for (const step of [-1, 1]) {
      let between = 0;
      for (let i = index + step; clips[i] && between <= 2 * COMFORTABLE_SHOT_FRAMES; i += step) {
        if (locked(clips[i])) break;
        // 冻结/手动区间是硬上限，不是可供借时长的池子：绝不能把镜头
        // 缩短到用户明确确认的区间以下。
        if (sources[i].file.hardRange) {
          between += lengths[i];
          continue;
        }
        const min = Math.max(SHORT_SHOT_FRAMES, protectedMinimum[i]);
        const extra = Math.min(SHORT_SHOT_FRAMES - proposed, lengths[i] - min);
        if (extra > 0) {
          donors.push({ index: i, frames: extra });
          proposed += extra;
        }
        between += lengths[i];
        if (proposed >= SHORT_SHOT_FRAMES) break;
      }
      if (proposed >= SHORT_SHOT_FRAMES) break;
    }
    if (proposed < SHORT_SHOT_FRAMES) continue;
    // 先试着把时长分过去；如果这段匹配时段承载不了新时长（补镜段常常只有一秒），
    // 就撤回这次调配，绝不让时间线长度和原片取用长度对不上。
    const previousLength = lengths[index];
    const donorLengths = donors.map(donor => lengths[donor.index]);
    lengths[index] = proposed;
    for (const donor of donors) lengths[donor.index] -= donor.frames;
    const verified = selectTakeFrames(file, proposed, sources[index].take).range;
    if (!verified || verified.outFrame - verified.inFrame !== proposed) {
      lengths[index] = previousLength;
      donors.forEach((donor, donorIndex) => { lengths[donor.index] = donorLengths[donorIndex]; });
    }
  }

  let cursor = 0;
  for (const [i, clip] of clips.entries()) {
    const length = lengths[i];
    if (length !== clip.timelineEndFrame - clip.timelineStartFrame) {
      // 用同一段匹配时段重算，不能因为调配时长又退回有效片段开头。
      const selected = selectTakeFrames(sources[i].file, length, sources[i].take).range;
      if (selected) {
        clip.sourceInUs = framesToMicroseconds(selected.inFrame);
        clip.sourceOutUs = framesToMicroseconds(selected.outFrame);
      }
    }
    clip.timelineStartFrame = cursor;
    clip.timelineEndFrame = cursor + length;
    clip.timelineStartUs = framesToMicroseconds(cursor);
    clip.timelineEndUs = framesToMicroseconds(cursor + length);
    cursor += length;
  }
}

function numericSeed(scriptNumber: string, copyIndex: number): number {
  const matched = /^\d+/.exec(String(scriptNumber).trim());
  return (matched ? Number(matched[0]) : 0) + Math.max(0, copyIndex - 1);
}

function rotate<T>(items: readonly T[], seed: number): T[] {
  if (!items.length) return [];
  const offset = ((seed % items.length) + items.length) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

function soundWords(sound: TimelineSound, speech: SchedulingSpeech): TimelineWord[] {
  return speech.words
    .filter(word => word.endUs > sound.sourceInUs && word.startUs < sound.sourceOutUs)
    .map(word => ({
      soundId: sound.id,
      text: word.text,
      startUs: sound.timelineStartUs + Math.max(0, word.startUs - sound.sourceInUs),
      endUs: sound.timelineStartUs + Math.min(sound.sourceOutUs, word.endUs) - sound.sourceInUs,
    }));
}

/**
 * 把定声音的结果排成时间轴。配音时长必须齐全；缺了直接报错，由调用方把这条成片标成失败。
 *
 * 逐句匹配带来时段和候选时：主镜头按匹配时段取，补镜只从本句合格候选取；
 * 候选用尽留下句级缺口（`lineGaps`），声音照常保留，其他句子照常排。
 */
export function arrangeFormulaTime(input: SchedulingArrangeInput): TimelinePlan {
  const { plan, materials, narrations, judgment } = input;
  const unified = input.unifiedNarration ?? null;
  const unifiedPlan = unified ? unifiedNarrationPlanner(plan, unified) : null;
  const takes = unifiedPlan ? unifiedPlan.takes : new Map(narrations.map(take => [take.lineIndex, take]));
  const unifiedLines = unifiedPlan?.lines ?? null;
  if (!unified) {
    const missing = plan.lines.filter(line => !line.fate && !takes.has(line.index));
    if (missing.length) throw new Error(`排时间缺少第 ${missing.map(line => line.index + 1).join('、')} 行的配音`);
    const badDuration = plan.lines.filter(line => !line.fate && !(takes.get(line.index)!.durationUs > 0));
    if (badDuration.length) throw new Error(`第 ${badDuration.map(line => line.index + 1).join('、')} 行的配音时长无效`);
  }

  const clips: TimelineClip[] = [];
  const sounds: TimelineSound[] = [];
  const words: TimelineWord[] = [];
  const marks: SchedulingMark[] = [];
  const warnings: string[] = [];
  const lineGaps: SchedulingLineGap[] = [];
  const unused: Array<{ logicalCode: string; reason: string }> = plan.unusedSlots.map(slot => ({ logicalCode: slot.logicalCode, reason: slot.reason }));
  const seed = numericSeed(input.scriptNumber, input.copyIndex);
  const usesLineTakes = Boolean(input.lineTakes?.length);
  const editorialRules = input.editorialRulesVersion === EDITORIAL_RULES_VERSION
    || (input.lineTakes ?? []).some(take => Boolean(take.policy)
      || take.candidates.some(file => Boolean(file.policy)));
  const lineTakes = new Map<number, SchedulingLineTake>();
  for (const take of input.lineTakes ?? []) {
    if (!editorialRules) { lineTakes.set(take.lineIndex, take); continue; }
    const candidates = take.candidates.filter(file => hasMatchingPolicy(file)
      && (!take.manual || file.candidateId === take.candidateId));
    lineTakes.set(take.lineIndex, { ...take, candidates });
  }

  // 定声音可能移动句位或使用替代镜头。只取本句候选对象，不能把别的文件的策略贴到当前文件上。
  function primaryForShot(item: Extract<VoicePlan['items'][number], { kind: 'shot' }>): SchedulingFile | null {
    if (!editorialRules) return item.file;
    for (const index of item.lineIndexes) {
      const take = lineTakes.get(index);
      if (!take) continue;
      const candidate = matchedSchedulingCandidate(take, item.file, Boolean(item.substitution));
      if (candidate) return candidate;
    }
    return null;
  }
  const nonVoPool = materials.filter(material => !material.isVo).flatMap(material => material.files)
    .filter(file => {
      const range = usableFrames(file);
      return range.outFrame > range.inFrame;
    });
  const clipSources: ClipSource[] = [];
  const labelled = materials.some(material => material.files.some(file => filenameShotScale(file.fileName) !== null));
  // 全景池同样只取有合法有效片段的文件：用途是软偏好，不能把无效片段带进成片。
  const usable = (files: typeof materials[number]['files']) =>
    files.filter(file => usableFrames(file).outFrame > usableFrames(file).inFrame);
  const widePool = rotate(usable(materials.filter(material => material.wide).flatMap(material => material.files)), seed);
  const wideExperiencePool = rotate(usable(materials
    .filter(material => material.wideExperience).flatMap(material => material.files)), seed);
  // 结尾用途是软偏好：只用非口播素材，且仍受 used、有效片段和后面的重复兜底约束。
  const endingPool = rotate(usable(materials
    .filter(material => !material.isVo && hasFormulaPlacement(material.folders, 'ending'))
    .flatMap(material => material.files)), seed);
  // 明确只用于开头的素材不是中立的备用结尾：冻结的素材视图说明它属于
  // 片头，不能仅仅因为它没进公式就被选去当片尾。
  const openingOnlyIds = new Set(materials
    .filter(material => !material.isVo && hasFormulaPlacement(material.folders, 'opening')
      && !hasFormulaPlacement(material.folders, 'ending'))
    .flatMap(material => material.files.map(file => file.assetId)));
  const used = new Set<string>();
  // 每个素材已经剪进成片的取用段：补镜可以接着用同一份原片没剪过的部分，
  // 但不会重复同一截画面。
  const usedRanges = new Map<string, PictureRange[]>();
  const preventReuse = editorialRules || (usesLineTakes && input.cutFitVersion === CUT_FIT_VERSION);
  const occupied = (assetId: string, range: PictureRange) => usedRanges.get(assetId)?.some(previous =>
    previous.inFrame < range.outFrame && range.inFrame < previous.outFrame) ?? false;
  function freeExtension(assetId: string, outFrame: number, requested: number): number {
    if (!preventReuse) return requested;
    let available = requested;
    for (const range of usedRanges.get(assetId) ?? []) {
      if (range.outFrame > outFrame) available = Math.min(available, Math.max(0, range.inFrame - outFrame));
    }
    return available;
  }
  const activeItems = plan.items.filter(item => item.kind !== 'shot' || !item.dropped);
  for (const item of activeItems) {
    if (item.kind === 'shot' && !item.dropped) used.add(item.file.assetId);
    if (item.kind === 'vo') used.add(item.file.assetId);
  }

  // 公式里没用上的非口播镜头（从公式靠后的开始）拿来做结尾镜头。
  const spare = plan.items
    .filter((item): item is Extract<typeof item, { kind: 'shot' }> => item.kind === 'shot' && item.dropped)
    .map(item => item.file).reverse();

  let cursor = 0;
  let unifiedSoundEmitted = false;
  let unifiedLineCount = 0;
  /** 配音占几帧：向上取整，保证画面窗口不短于声音本身。 */
  const narrationFrames = (durationUs: number): number => Math.max(1, Math.ceil(durationUs / FRAME_US - 1e-6));
  const lineDurationFrames = (lineIndexes: readonly number[]) => {
    if (unifiedLines) {
      return lineIndexes.reduce((total, index) => {
        const line = unifiedLines.get(index);
        if (!line) throw new Error(`整稿配音缺少第 ${index + 1} 行窗口`);
        return total + (narrationFrameCeil(line.windowEndUs) - narrationFrameCeil(line.windowStartUs));
      }, 0);
    }
    return lineIndexes.reduce((total, index) => total + narrationFrames(takes.get(index)!.durationUs), 0);
  };

  /** 这一句是不是逐句匹配带进来的（有匹配记录时，补镜只能用本句候选）。 */
  function strictLines(lineIndexes: readonly number[]): boolean {
    return usesLineTakes && lineIndexes.some(index => lineTakes.has(index));
  }

  /** 这一句匹配出的主镜头取段；没有匹配记录时返回 null，沿用旧取段规矩。 */
  function takeOf(lineIndexes: readonly number[]): { inUs: number; outUs: number } | null {
    if (!usesLineTakes) return null;
    for (const index of lineIndexes) {
      const take = lineTakes.get(index);
      if (!take) continue;
      if (take.takeInUs === null || take.takeOutUs === null) continue;
      return { inUs: take.takeInUs, outUs: take.takeOutUs };
    }
    return null;
  }

  /** 补镜挑选：只用这一句的合格候选，按匹配时的优先次序；已剪过的画面由取段判断排除。 */
  function lineCandidateChooser(lineIndexes: readonly number[]): (excluded: ReadonlySet<string>) => SchedulingFile | null {
    const files: SchedulingFile[] = [];
    const seen = new Set<string>();
    for (const index of lineIndexes) {
      for (const candidate of lineTakes.get(index)?.candidates ?? []) {
        const key = candidate.candidateId ?? candidate.assetId;
        if (seen.has(key)) continue;
        seen.add(key);
        files.push(candidate);
      }
    }
    return excluded => files.find(candidate => !excluded.has(candidate.candidateId ?? candidate.assetId)) ?? null;
  }

  /** 一句（或一段文案）在时间轴上每行配音各占哪一段，用来准确记缺口。 */
  function lineWindowsOf(lineIndexes: readonly number[], startFrame: number): Array<{ lineIndex: number; startFrame: number; endFrame: number }> {
    if (unifiedLines) {
      return lineIndexes.flatMap(lineIndex => {
        const line = unifiedLines.get(lineIndex);
        return line ? [{ lineIndex, startFrame: narrationFrameCeil(line.windowStartUs), endFrame: narrationFrameCeil(line.windowEndUs) }] : [];
      });
    }
    let position = startFrame;
    const result: Array<{ lineIndex: number; startFrame: number; endFrame: number }> = [];
    for (const lineIndex of lineIndexes) {
      const take = takes.get(lineIndex);
      if (!take) continue;
      const length = narrationFrames(take.durationUs);
      result.push({ lineIndex, startFrame: position, endFrame: position + length });
      position += length;
    }
    return result;
  }

  function lineTextOf(lineIndex: number): string {
    return lineTakes.get(lineIndex)?.text ?? plan.lines[lineIndex]?.text ?? '';
  }

  function missingOf(lineIndex: number): string | null {
    return lineTakes.get(lineIndex)?.missing ?? null;
  }

  /**
   * 记这一句的缺口：从 `pictureEndFrame` 起没有画面，到每行配音结束。
   * 同一句已有缺口时把区间并大，避免重复弹两条。
   */
  function recordLineGaps(lineIndexes: readonly number[], voiceStartFrame: number, pictureEndFrame: number,
    status: SchedulingLineGap['status'], prefix: string): void {
    for (const window of lineWindowsOf(lineIndexes, voiceStartFrame)) {
      if (window.endFrame <= pictureEndFrame) continue;
      const gapStart = Math.max(window.startFrame, pictureEndFrame);
      if (gapStart >= window.endFrame) continue;
      const seconds = ((window.endFrame - gapStart) / SCHEDULING_FPS).toFixed(1);
      // 缺口前已经排上的这一段是本句的有用画面，不是缺口：占位块要写明保留了多少秒，
      // 否则界面和预览会以为整句都没有画面。
      const keptSeconds = (gapStart - window.startFrame) / SCHEDULING_FPS;
      const keptNote = keptSeconds > 0 ? `；占位前 ${keptSeconds.toFixed(1)} 秒是本句已取到的合格画面` : '';
      const missing = missingOf(window.lineIndex);
      const timelineStartUs = framesToMicroseconds(gapStart);
      const timelineEndUs = framesToMicroseconds(window.endFrame);
      const existing = lineGaps.find(gap => gap.lineIndex === window.lineIndex);
      if (existing) {
        existing.timelineStartUs = Math.min(existing.timelineStartUs, timelineStartUs);
        existing.timelineEndUs = Math.max(existing.timelineEndUs, timelineEndUs);
        continue;
      }
      lineGaps.push({
        lineIndex: window.lineIndex,
        text: lineTextOf(window.lineIndex),
        status,
        missing,
        reason: `${prefix}第 ${window.lineIndex + 1} 句「${lineTextOf(window.lineIndex)}」还缺 ${seconds} 秒画面`
          + (missing ? `（${missing}）` : '') + keptNote,
        timelineStartUs,
        timelineEndUs,
      });
    }
  }

  function pushedClip(clip: Omit<TimelineClip, 'timelineStartFrame' | 'timelineEndFrame' | 'timelineStartUs' | 'timelineEndUs'>,
    lengthFrames: number, file: SchedulingFile, take: { inUs: number; outUs: number } | null,
    proof?: TimelineClip['editorialProof']): void {
    const start = cursor;
    clipSources.push({ file, take });
    clips.push({ ...clip, ...(file.bindingId ? { bindingId: file.bindingId } : {}),
      ...(proof ? { editorialProof: { ...proof, assetId: file.assetId, contentFingerprint: file.contentFingerprint } } : {}),
      timelineStartFrame: start, timelineEndFrame: start + lengthFrames,
      timelineStartUs: framesToMicroseconds(start), timelineEndUs: framesToMicroseconds(start + lengthFrames) });
    const ranges = usedRanges.get(file.assetId) ?? [];
    ranges.push({ inFrame: microsecondsToFrames(clip.sourceInUs), outFrame: microsecondsToFrames(clip.sourceOutUs) });
    usedRanges.set(file.assetId, ranges);
    cursor += lengthFrames;
  }

  /** 两条取段路径共用同一份最终校验、公式槽位和实际替代记录。 */
  function pushShot(item: Extract<VoicePlan['items'][number], { kind: 'shot' }>, file: SchedulingFile,
    range: PictureRange, take: SchedulingFile['matchRange']): TimelineClip {
    const sourceInUs = framesToMicroseconds(range.inFrame);
    const sourceOutUs = framesToMicroseconds(range.outFrame);
    if (file.policy) {
      const check = verifyActualClip(file.policy, { inUs: sourceInUs, outUs: sourceOutUs }, 'primary');
      if (!check.ok) throw new Error(`主镜头最终取段未通过证据复验：${check.violations.map(v => v.message).join('；')}`);
    }
    const changed = file.assetId !== item.file.assetId
      || (item.file.bindingId && item.file.bindingId !== file.bindingId);
    const substitution = changed
      ? { replacedCode: item.logicalCode, from: 'line-candidate' as const, file }
      : item.substitution && { ...item.substitution, file };
    pushedClip({ id: `clip:${clips.length}`, kind: substitution ? 'substitute' : 'shot', logicalCode: item.logicalCode,
      ...(editorialRules ? { slotIndex: item.slotIndex } : {}),
      assetId: file.assetId, contentFingerprint: file.contentFingerprint, fileName: file.fileName,
      sourceInUs, sourceOutUs, lineIndexes: [...item.lineIndexes], substitution },
      range.outFrame - range.inFrame, file, take ?? null, file.policy ? {
        candidateId: file.policy.candidateId, role: 'primary', policy: file.policy,
      } : undefined);
    if (substitution) marks.push({ type: 'substitute', replacedCode: substitution.replacedCode,
      from: substitution.from, assetId: file.assetId });
    return clips[clips.length - 1];
  }

  function speakLines(lineIndexes: readonly number[], startFrame: number): number {
    if (unified && unifiedLines) {
      if (!lineIndexes.length) return startFrame;
      let expectedStart = startFrame;
      for (const lineIndex of lineIndexes) {
        const line = unifiedLines.get(lineIndex);
        if (!line) throw new Error(`整稿配音缺少第 ${lineIndex + 1} 行窗口`);
        const windowStart = narrationFrameCeil(line.windowStartUs), windowEnd = narrationFrameCeil(line.windowEndUs);
        if (windowStart !== expectedStart) {
          throw new Error(`整稿配音行窗口与画面时间不一致：第 ${lineIndex + 1} 行应从第 ${windowStart} 帧开始，实际为第 ${expectedStart} 帧`);
        }
        expectedStart = windowEnd;
      }
      if (!unifiedSoundEmitted) {
        const totalFrames = narrationFrameCeil(unified.durationUs);
        const sound: TimelineSound = {
          id: UNIFIED_NARRATION_SOUND_ID, kind: 'narration', slotIndex: null,
          lineIndexes: unified.lines.map(line => line.lineIndex),
          lineWindows: unified.lines.map(line => ({
            lineIndex: line.lineIndex, timelineStartUs: line.windowStartUs, timelineEndUs: line.windowEndUs,
          })),
          narrationId: UNIFIED_NARRATION_ID, unifiedNarrationVersion: UNIFIED_NARRATION_VERSION,
          logicalCode: null, assetId: null, contentFingerprint: unified.contentFingerprint,
          fileName: null, text: stripEmoji(unified.lines.map(line => line.text).join('\n')),
          timelineStartFrame: 0, timelineEndFrame: totalFrames, timelineStartUs: 0, timelineEndUs: unified.durationUs,
          sourceInUs: 0, sourceOutUs: unified.durationUs, relativePath: unified.relativePath,
        };
        sounds.push(sound);
        for (const word of unified.words) {
          words.push({ soundId: sound.id, text: word.text, startUs: word.startUs, endUs: word.endUs });
        }
        unifiedSoundEmitted = true;
      }
      unifiedLineCount += lineIndexes.length;
      return expectedStart;
    }
    let position = startFrame;
    for (const lineIndex of lineIndexes) {
      const take = takes.get(lineIndex)!;
      const length = narrationFrames(take.durationUs);
      const text = stripEmoji(take.text || plan.lines[lineIndex].text);
      // 配音的长短是音频文件自己的真实毫秒数，画面才按整帧走。声音终点跟着真实长度写，
      // 否则取整差半帧（最多 20 毫秒）会让成片校验以为「原片长度和时间线长度对不上」，
      // 而渲染本来也是按真实长度削音频、按起点延时的。
      const timelineStartUs = framesToMicroseconds(position);
      const sound: TimelineSound = {
        id: `narration:${lineIndex}`, kind: 'narration', slotIndex: null, lineIndexes: [lineIndex],
        logicalCode: null, assetId: null,
        contentFingerprint: take.contentFingerprint ?? `${take.durationUs}:${text}`,
        fileName: null, text,
        timelineStartFrame: position, timelineEndFrame: position + length,
        timelineStartUs, timelineEndUs: timelineStartUs + take.durationUs,
        sourceInUs: 0, sourceOutUs: take.durationUs, relativePath: take.relativePath ?? null,
      };
      sounds.push(sound);
      for (const word of take.words) {
        words.push({ soundId: sound.id, text: word.text,
          startUs: sound.timelineStartUs + Math.max(0, word.startUs),
          endUs: sound.timelineStartUs + Math.max(0, word.endUs) });
      }
      position += length;
    }
    return position;
  }

  function pushSourceItem(item: Extract<VoicePlan['items'][number], { kind: 'vo' }>): void {
    const file = item.file;
    const range = voiceFrames(file);
    const length = Math.max(1, range.outFrame - range.inFrame);
    const start = cursor;
    const covers = plan.voUsage.find(usage => usage.slotIndex === item.slotIndex)?.coversLines ?? [];
    pushedClip({ id: `clip:${clips.length}`, kind: 'vo', logicalCode: item.logicalCode, assetId: file.assetId,
      contentFingerprint: file.contentFingerprint, fileName: file.fileName,
      sourceInUs: framesToMicroseconds(range.inFrame), sourceOutUs: framesToMicroseconds(range.outFrame),
      lineIndexes: [...covers], slotIndex: item.slotIndex }, length, file, null);
    const speech = file.speech!;
    const sound: TimelineSound = {
      id: `source:${item.slotIndex}`, kind: 'source', slotIndex: item.slotIndex, lineIndexes: [...covers],
      logicalCode: item.logicalCode, assetId: file.assetId, contentFingerprint: file.contentFingerprint,
      fileName: file.fileName, text: stripEmoji(speech.text),
      timelineStartFrame: start, timelineEndFrame: start + length,
      timelineStartUs: framesToMicroseconds(start), timelineEndUs: framesToMicroseconds(start + length),
      sourceInUs: framesToMicroseconds(range.inFrame), sourceOutUs: framesToMicroseconds(range.outFrame),
    };
    const audible = soundWords(sound, speech);
    if (audible.length !== speech.words.length) sound.text = stripEmoji(audible.map(word => word.text).join(''));
    if (speech.words.some(word => word.startUs < sound.sourceInUs || word.endUs > sound.sourceOutUs)) {
      warnings.push(`${item.logicalCode}（${file.fileName}）的原声识别结果超出有效片段，已按实际取段排字幕，请试听首尾。`);
    }
    sounds.push(sound);
    words.push(...audible);
  }

  // 只在有冻结画面说明的时间线上按细节约束补镜，旧的无分析输入保持原取法。
  const details = new Map<number, NonNullable<ReturnType<typeof visualDetailOf>>>();
  if (nonVoPool.some(file => file.visualEvidence)) {
    for (const line of plan.lines) {
      const detail = visualDetailOf(line.text);
      if (detail) details.set(line.index, detail);
    }
  }
  const detailOf = (indexes: readonly number[]) => details.get(indexes.find(i => details.has(i)) ?? -1);
  // 定声音时保存的主镜头没有排时间时补入的画面说明。按原片身份取回，才能判断下一镜能否提前接入。
  const evidence = new Map(nonVoPool.map(file => [file.assetId, [file.visualEvidence, file.fileName].join(' ')]));
  const fitsLine = (file: SchedulingFile, indexes: readonly number[]) => {
    const detail = detailOf(indexes);
    return !detail || showsVisualDetail(detail, evidence.get(file.assetId) ?? file.fileName);
  };
  const batchCount = (file: SchedulingFile) => input.batchUsage?.byCode.get(file.logicalCode ?? '')?.count ?? 0;
  const ordinal = input.batchUsage?.ordinal ?? 0;

  // 已有明确动作落点时保留取法。普通展示共用原片时，在有效范围内均匀铺开取段。
  function spreadTake(file: SchedulingFile, range: PictureRange, filler = false): PictureRange {
    const action = file.action;
    if (action?.seen && action.doneUs !== null && action.doneUs > action.startUs) return range;
    const usage = input.batchUsage?.byCode.get(file.logicalCode ?? '');
    const count = (usage?.count ?? 0) + Number(filler);
    const position = filler ? count - 1 : usage?.before ?? 0;
    if (count < 2 || position === 0) return range;
    const slack = usableFrames(file).outFrame - range.outFrame;
    const offset = Math.floor(slack * position / (count - 1));
    return { inFrame: range.inFrame + offset, outFrame: range.outFrame + offset };
  }

  function chooserFor(lineIndexes: readonly number[], overflow = false): (excluded: ReadonlySet<string>) => SchedulingFile | null {
    const ranking = new Map(relatedAssetIds(judgment, lineIndexes).map((assetId, index) => [assetId, index]));
    const detail = detailOf(lineIndexes);
    // 已经看到皮面后，可接手部接触皮革的补镜。明确讲纹理时仍只用能看清纹理的镜头。
    const pool = nonVoPool.filter(file => fitsLine(file, lineIndexes)
      || (overflow && detail?.label === '皮面' && showsSurfaceContact(evidence.get(file.assetId) ?? '')));
    // 普通文案保留模型相关排序；细节句的候选已经逐份核验画面，可以先比较是否用过。
    const ranked = pool.filter(file => {
      const range = usableFrames(file);
      return range.outFrame - range.inFrame >= MIN_FILLER_FRAMES;
    }).sort((a, b) => (ranking.get(a.assetId) ?? ranking.size) - (ranking.get(b.assetId) ?? ranking.size));
    return excluded => {
      const available = ranked.filter(file => !excluded.has(file.assetId));
      if (!available.length) return null;
      const last = clips.at(-1)?.assetId;
      const alternatives = available.filter(file => file.assetId !== last);
      const choices = (alternatives.length ? alternatives : available).sort((a, b) =>
        (!detail ? Number(ranking.has(b.assetId)) - Number(ranking.has(a.assetId)) : 0)
        || Number(used.has(a.assetId)) - Number(used.has(b.assetId))
        || batchCount(a) - batchCount(b)
        || Number(ranking.has(b.assetId)) - Number(ranking.has(a.assetId)));
      const first = choices[0];
      // 同一批多条稿的候选列表可能完全相同。在同档候选间按冻结成片次序轮换。
      const peers = choices.filter(file => used.has(file.assetId) === used.has(first.assetId)
        && batchCount(file) === batchCount(first) && ranking.has(file.assetId) === ranking.has(first.assetId));
      return peers[ordinal % peers.length];
    };
  }

  function byBatchUsage(files: SchedulingFile[]): SchedulingFile[] {
    return input.batchUsage ? [...files].sort((a, b) => batchCount(a) - batchCount(b)) : files;
  }

  function endingChooser(): (excluded: ReadonlySet<string>) => SchedulingFile | null {
    // 片尾：符合结尾用途且满足硬条件的非口播素材 → 公式里没用上的镜头 →
    // 全景展示 → 全景体验，都用过了就重复用。没有结尾用途时后三类保持原顺序。
    // 首选池都短得不能当画面时，才退回其余非口播素材，保证片尾仍有画面。
    // 同一文件可能同时属于多个池子；按第一次出现的优先级去重，避免重复项抬高被抽中概率。
    const wideFiles = new Set([...widePool, ...wideExperiencePool].map(file => file.assetId));
    const endingEligible = (file: SchedulingFile) => !labelled || isWideMaterial(file.fileName, wideFiles.has(file.assetId));
    const preferred = [...new Map([...endingPool, ...spare, ...widePool, ...wideExperiencePool]
      .filter(file => !openingOnlyIds.has(file.assetId) || endingPool.some(candidate => candidate.assetId === file.assetId))
      .filter(endingEligible)
      .map(file => [file.assetId, file] as const)).values()];
    const fallback = nonVoPool.filter(file => !openingOnlyIds.has(file.assetId) && endingEligible(file));
    const pools = [byBatchUsage(preferred), byBatchUsage(rotate(fallback, ordinal))];
    let index = 0;
    return (excluded) => {
      for (const pool of pools) {
        if (!pool.length) continue;
        for (let step = 0; step < pool.length; step += 1) {
          const file = pool[(index + step) % pool.length];
          if (!used.has(file.assetId) && !excluded.has(file.assetId)) { index = (index + step + 1) % pool.length; return file; }
        }
        // 这个池子没有没用过的了：首选池就重复用；首选池全都不够长才换下一个池。
        const usable = pool.filter(file => !excluded.has(file.assetId));
        if (usable.length) {
          const repeat = usable[index % usable.length];
          index = (index + 1) % usable.length;
          return repeat;
        }
      }
      return null;
    };
  }

  /** 片尾可以用另一个没用过的结尾/全景镜头，但绝不重复最后一镜。 */
  function tailChooser(): (excluded: ReadonlySet<string>) => SchedulingFile | null {
    const preferred = [...endingPool, ...spare, ...widePool, ...wideExperiencePool]
      .filter(file => !used.has(file.assetId) && !openingOnlyIds.has(file.assetId));
    const fallback = nonVoPool.filter(file => !used.has(file.assetId) && !openingOnlyIds.has(file.assetId));
    const ordered = byBatchUsage([...new Set([...preferred, ...rotate(fallback, ordinal)])]);
    return excluded => ordered.find(file => !excluded.has(file.assetId)) ?? null;
  }

  /**
   * 补画面：只补「声音比画面长的这一段」，不重复算整句；每段补镜至少 1 秒。
   * 返回还没补上的帧数。逐句匹配的句子补不上由上层记缺口；旧规矩仍直接报错。
   */
  function fill(frames: number, lineIndexes: readonly number[], cause: 'overflow' | 'gap' | 'ending',
    choose: (excluded: ReadonlySet<string>) => SchedulingFile | null,
    options: { allowGap: boolean; reuseFreeRanges?: boolean; firstRole?: 'primary' | 'continuation';
      requirePolicy?: boolean }): number {
    let remain = frames;
    let guard = 0;
    let firstRemaining = true;
    // 有效片段短于 1 秒（或已经剪完）的素材不能拿来补镜；记住它们，让挑选换下一段。
    const tooShort = new Set<string>();
    while (remain > 0 && guard < 10_000) {
      guard += 1;
      const file = choose(tooShort);
      if (!file) break;
      const key = file.candidateId ?? file.assetId;
      const policy = file.policy ?? null;
      if ((options.requirePolicy || editorialRules) && !policy) { tooShort.add(key); continue; }
      const role: 'primary' | 'continuation' = firstRemaining && options.firstRole === 'primary' ? 'primary' : 'continuation';
      if (policy && role === 'continuation' && options.firstRole === 'continuation' && remain < MIN_FILLER_FRAMES) break;
      const desired = Math.max(remain, MIN_FILLER_FRAMES);
      let selected: PictureRange | null;
      if (policy && options.reuseFreeRanges) {
        const picked = policyTakeRange(file, policy, desired, role, usedRanges.get(file.assetId) ?? []);
        selected = picked.range;
      } else if (options.reuseFreeRanges) {
        // 本句候选可以用同一份原片里还没剪过的时段，但绝不重复已用画面。
        selected = freeTakeFrames(file, desired, usedRanges.get(file.assetId) ?? []);
      } else {
        // 旧阶段结果没有逐句候选：沿用原来的素材池挑选规矩。
        selected = selectTakeFrames(file, desired, file.matchRange).range;
      }
      if (!selected) { tooShort.add(key); continue; }
      const length = selected.outFrame - selected.inFrame;
      if (length < MIN_FILLER_FRAMES) { tooShort.add(key); continue; }
      used.add(file.assetId);
      firstRemaining = false;
      pushedClip({ id: `clip:${clips.length}`, kind: 'filler', logicalCode: file.logicalCode ?? file.fileName, assetId: file.assetId,
        contentFingerprint: file.contentFingerprint, fileName: file.fileName,
        sourceInUs: framesToMicroseconds(selected.inFrame), sourceOutUs: framesToMicroseconds(selected.outFrame),
        lineIndexes: [...lineIndexes], fillerCause: cause }, length, file,
        { inUs: framesToMicroseconds(selected.inFrame), outUs: framesToMicroseconds(selected.outFrame) },
        policy ? { candidateId: file.candidateId ?? policy.candidateId, role, policy } : undefined);
      marks.push({ type: 'filler', cause, lineIndexes: [...lineIndexes] });
      remain -= length;
    }
    if (remain > 0 && !options.allowGap) {
      const detail = detailOf(lineIndexes);
      if (detail) throw new Error(`「${lineIndexes.map(i => plan.lines[i].text).join('')}」缺少足够长的${detail.label}近景，请补充素材或调整文案`);
      throw new Error('可用画面不足，无法在不出现静帧的情况下读完这句声音');
    }
    return Math.max(0, remain);
  }

  /**
   * 补画面并按「这一句是否有逐句匹配记录」决定缺口规矩：
   * 有匹配记录时只补本句合格候选、补不上就留缺口；历史数据仍按旧规矩直接报错。
   * 返回还没补上的帧数。
   */
  function fillByMatchingRule(frames: number, lineIndexes: readonly number[], cause: 'overflow' | 'gap' | 'ending',
    fallbackChooser: () => (excluded: ReadonlySet<string>) => SchedulingFile | null,
    firstRole: 'primary' | 'continuation' = 'primary'): number {
    return strictLines(lineIndexes)
      ? fill(frames, lineIndexes, cause, lineCandidateChooser(lineIndexes), { allowGap: true, reuseFreeRanges: true,
        firstRole, requirePolicy: editorialRules })
      : fill(frames, lineIndexes, cause, fallbackChooser(), { allowGap: false });
  }

  // 先按正常取段规则算出锁定镜头的真实占用。即使人工镜头在后，也不能被前面的自动镜头抢走。
  const reservations = new Map<number, { assetId: string; range: PictureRange }>();
  if (preventReuse) {
    for (const [index, item] of activeItems.entries()) {
      let range: PictureRange | null;
      if (item.kind === 'vo') range = voiceFrames(item.file);
      else if (item.kind === 'shot' && item.lineIndexes.some(i => lineTakes.get(i)?.manual)) {
        const file = primaryForShot(item);
        if (!file) continue;
        const desired = lineDurationFrames(item.lineIndexes);
        const take = takeOf(item.lineIndexes);
        range = selectTakeFrames(file, desired, take).range;
        // 人工给出的区间能完整承载本句时，优先锁住它的入点，不能默认移回安全窗起点。
        if (take && file.policy) {
          const inFrame = timeUsToFrameCeil(take.inUs, SCHEDULING_FPS);
          const outFrame = inFrame + desired;
          const usable = usableFrames(file);
          if (inFrame >= usable.inFrame && outFrame <= usable.outFrame
            && outFrame <= timeUsToFrameFloor(take.outUs, SCHEDULING_FPS)
            && verifyActualClip(file.policy, { inUs: framesToMicroseconds(inFrame),
              outUs: framesToMicroseconds(outFrame) }, 'primary').ok) range = { inFrame, outFrame };
        }
      } else continue;
      if (!range) continue;
      const { assetId } = item.file;
      reservations.set(index, { assetId, range });
      usedRanges.set(assetId, [...(usedRanges.get(assetId) ?? []), range]);
    }
  }

  // 04：显式切点规则版本先按真实词级时间与冻结动作/证据事实算完整句主镜窗；规划不出的句子落回旧规则。
  const cutDecisions: CutDecision[] = [];
  const plannedCuts = new Map<number, PlannedCut>();
  const plannedFillers = new Map<number, PlannedFiller[]>();
  if (input.cutFitVersion === CUT_FIT_VERSION && usesLineTakes) {
    const shots: CutFitShotInput[] = [];
    for (const [activeIndex, item] of activeItems.entries()) {
      if (item.kind !== 'shot') continue;
      const primary = primaryForShot(item);
      if (!primary) continue;
      shots.push({ activeIndex, logicalCode: item.logicalCode, lineIndexes: item.lineIndexes, primary,
        ...(item.substitution ? { substitution: true } : {}) });
    }
    const cutPlan = planCutFit({ shots, narrations: takes, lineTakes, requirePolicy: editorialRules, reservedRanges: usedRanges });
    for (const cut of cutPlan.cuts) plannedCuts.set(cut.activeIndex, cut);
    for (const fill of cutPlan.fills) plannedFillers.set(fill.activeIndex, fill.fillers);
  }

  let pictureLead = 0;
  for (const [index, item] of activeItems.entries()) {
    const reservation = reservations.get(index);
    if (reservation) {
      const { assetId, range } = reservation;
      usedRanges.set(assetId, usedRanges.get(assetId)!.filter(other => other !== range));
    }
    if (item.kind === 'shot') {
      const file = item.file;
      const narrationStart = cursor + pictureLead;
      const need = pictureLead + lineDurationFrames(item.lineIndexes);
      pictureLead = 0;
      const cut = plannedCuts.get(index);
      // 前句可能未进入切点规划、回退或临时补镜。落轨时以真实占用再次核对。
      if (cut && !occupied(cut.file.assetId, cut.range)) {
        // 04：规划好的主镜/同句补镜按最终源窗帧直接落轨，声音仍从原配音起点读出。
        const mainFile = cut.file;
        const selected = cut.range;
        const length = selected.outFrame - selected.inFrame;
        const decisionClip = pushShot(item, mainFile, selected, cut.takeRange);
        cutDecisions.push({
          lineIndexes: [...item.lineIndexes], logicalCode: item.logicalCode, assetId: mainFile.assetId,
          candidateId: mainFile.candidateId ?? mainFile.policy?.candidateId ?? null,
          ...(mainFile.bindingId ? { bindingId: mainFile.bindingId } : {}),
          sourceInUs: decisionClip.sourceInUs, sourceOutUs: decisionClip.sourceOutUs,
          timelineStartFrame: decisionClip.timelineStartFrame, timelineEndFrame: decisionClip.timelineEndFrame,
          anchor: cut.anchor ? { text: cut.anchor.text, startUs: cut.anchor.startUs, endUs: cut.anchor.endUs } : null,
          doneUs: cut.doneUs, holdFrames: cut.holdFrames, sharedFromLine: cut.sharedFromLine,
          borrowedFrames: cut.borrowedFrames, reason: cut.reason,
        });
        const soundEnd = speakLines(item.lineIndexes, narrationStart);
        let remaining = need - length;
        for (const filler of plannedFillers.get(index) ?? []) {
          if (remaining <= 0) break;
          const fillerPolicy = filler.file.policy ?? null;
          const fillerCheck = fillerPolicy ? verifyActualClip(fillerPolicy, {
            inUs: framesToMicroseconds(filler.range.inFrame), outUs: framesToMicroseconds(filler.range.outFrame),
          }, 'continuation') : null;
          if ((fillerCheck && !fillerCheck.ok) || occupied(filler.file.assetId, filler.range)) break;
          const fillerLength = filler.range.outFrame - filler.range.inFrame;
          pushedClip({ id: `clip:${clips.length}`, kind: 'filler', logicalCode: filler.file.logicalCode ?? filler.file.fileName,
            assetId: filler.file.assetId, contentFingerprint: filler.file.contentFingerprint, fileName: filler.file.fileName,
            sourceInUs: framesToMicroseconds(filler.range.inFrame), sourceOutUs: framesToMicroseconds(filler.range.outFrame),
            lineIndexes: [...item.lineIndexes], fillerCause: 'overflow' }, fillerLength, filler.file, null,
            fillerPolicy ? { candidateId: filler.file.candidateId ?? fillerPolicy.candidateId, role: 'continuation' as const, policy: fillerPolicy } : undefined);
          marks.push({ type: 'filler', cause: 'overflow', lineIndexes: [...item.lineIndexes] });
          remaining -= fillerLength;
        }
        if (remaining > 0) {
          const next = activeItems[index + 1];
          const uncovered = fillByMatchingRule(remaining, item.lineIndexes, 'overflow',
            () => (!next && labelled && !detailOf(item.lineIndexes) ? endingChooser() : chooserFor(item.lineIndexes, true)), 'continuation');
          if (uncovered > 0) {
            recordLineGaps(item.lineIndexes, narrationStart, cursor, 'short_take', '本句合格候选也用尽了；');
            cursor = Math.max(cursor, soundEnd);
          }
        }
        continue;
      }
      const take = takeOf(item.lineIndexes);
      const strict = strictLines(item.lineIndexes);
      // 02：主镜头按本句锁定候选的冻结策略取段（文件来自定声音，策略来自匹配结果）。
      const primary = primaryForShot(item);
      let mainFile = primary ?? file;
      let selection: TakeSelection = !primary
        ? { range: null, reason: '新规则候选缺少最终取段证明策略，不能直接使用' }
        : reservation ? { range: reservation.range, reason: null } : selectTakeFrames(mainFile, need, take);
      if (selection.range && preventReuse && occupied(mainFile.assetId, selection.range)) {
        const used = usedRanges.get(mainFile.assetId)!;
        if (reservation) selection = { range: null, reason: '人工取段与另一锁定镜头重复' };
        else if (mainFile.policy) selection = policyTakeRange(mainFile, mainFile.policy, need, 'primary', used);
        else selection = { range: freeTakeFrames(take ? { ...mainFile, matchRange: take } : mainFile, need, used),
          reason: '主镜头时段已被本片使用，不能重复同一截画面' };
      }
      // 主镜不可用时，第一份能覆盖必要证据的本句备选仍承担公式槽位，后续才是补镜。
      if (!selection.range && editorialRules && !item.lineIndexes.some(i => lineTakes.get(i)?.manual)) {
        for (const candidate of item.lineIndexes.flatMap(i => lineTakes.get(i)?.candidates ?? [])) {
          if (!candidate.policy || candidate.speech || candidate === primary) continue;
          const alternative = policyTakeRange(candidate, candidate.policy, need, 'primary', usedRanges.get(candidate.assetId) ?? []);
          if (!alternative.range) continue;
          mainFile = candidate;
          selection = alternative;
          break;
        }
      }
      if (!selection.range) {
        // 这个候选在主镜头位置取不到本句的画面：按「主镜头不能用」处理，
        // 先试本句合格候选补齐整句；补不上就记缺口，声音照常保留。
        const soundStart = narrationStart;
        let covered = 0;
        if (strict && !editorialRules && !reservation) {
          covered = need - fillByMatchingRule(need, item.lineIndexes, 'overflow', () => lineCandidateChooser(item.lineIndexes), 'primary');
        }
        const soundEnd = speakLines(item.lineIndexes, soundStart);
        if (strict) {
          const reason = selection.reason ?? '匹配时段取不到画面';
          warnings.push(`第 ${item.lineIndexes.map(lineIndex => lineIndex + 1).join('、')} 句的主镜头不能用：${reason}`);
          recordLineGaps(item.lineIndexes, soundStart, soundStart + covered, 'no_candidate', `${reason}；`);
        }
        cursor = Math.max(cursor, soundEnd);
        continue;
      }
      let selected = selection.range;
      // 只有同一份素材可用时，优先从本句合格区间内另取完整的一段。
      // 保留人工指定、动作完成点和原声，不为避重制造新的缺口。
      const priorRanges = usedRanges.get(mainFile.assetId);
      if (strict && !preventReuse && priorRanges && occupied(mainFile.assetId, selected)
        && !item.lineIndexes.some(i => lineTakes.get(i)?.manual)
        && !(mainFile.action?.seen && mainFile.action.doneUs != null) && !mainFile.speech) {
        const free = freeTakeFrames(take ? { ...mainFile, matchRange: take } : mainFile, need, priorRanges);
        if (free && free.outFrame - free.inFrame === need) selected = free;
      }
      let length = selected.outFrame - selected.inFrame;
      const short = need - length;
      // 多用原片也只能在有效片段以内，不能为了补半秒伸进正片结束后的口令、松懈或撤镜。
      const usableOutFrame = timeUsToFrameFloor(effectiveBounds(mainFile).outUs, SCHEDULING_FPS);
      const spareTail = usableOutFrame - selected.outFrame;
      if (short > 0 && short <= BORROW_MAX_FRAMES && spareTail >= short) {
        let extension = freeExtension(mainFile.assetId, selected.outFrame, short);
        if (mainFile.policy) {
          // 02：0.5 秒借用也不能越出安全窗或碰进反向动作；只延到合法上限，余下交补镜/缺口。
          while (extension > 0) {
            const check = verifyActualClip(mainFile.policy, {
              inUs: framesToMicroseconds(selected.inFrame), outUs: framesToMicroseconds(selected.outFrame + extension),
            }, 'primary');
            if (check.ok) break;
            extension -= 1;
          }
        }
        if (extension > 0) {
          length += extension;
          warnings.push(`${item.logicalCode} 的配音只比有效片段长 ${(short / SCHEDULING_FPS).toFixed(1)} 秒：这个镜头多用一点原片，不插补镜`);
        }
      }
      const remaining = need - length;
      const next = activeItems[index + 1];
      // 只有不足一秒的尾差才让下一镜提前；超过一秒必须插真实补镜，
      // 否则长配音的尾部会被下一镜偷走时长。
      if (!strict && remaining > 0 && remaining < MIN_FILLER_FRAMES && next?.kind === 'shot' && fitsLine(next.file, item.lineIndexes)) {
        const range = usableFrames(next.file);
        if (range.outFrame - range.inFrame >= remaining + lineDurationFrames(next.lineIndexes)) {
          pictureLead = remaining;
        }
      }
      pushShot(item, mainFile, { inFrame: selected.inFrame, outFrame: selected.inFrame + length },
        mainFile === primary ? take : mainFile.matchRange);
      const soundEnd = speakLines(item.lineIndexes, narrationStart);
      if (remaining > 0 && !pictureLead) {
        const uncovered = fillByMatchingRule(remaining, item.lineIndexes, 'overflow',
          () => (!next && labelled && !detailOf(item.lineIndexes) ? endingChooser() : chooserFor(item.lineIndexes, true)), 'continuation');
        if (uncovered > 0) {
          recordLineGaps(item.lineIndexes, narrationStart, cursor, 'short_take', '本句合格候选也用尽了；');
          // 有缺口时画面停在缺口前，但声音照常读完；后面的画面从声音结束处继续，不能叠在下句声音上。
          cursor = Math.max(cursor, soundEnd);
        }
      }
    } else if (item.kind === 'vo') {
      pushSourceItem(item);
    } else if (item.kind === 'insert') {
      const soundStart = cursor;
      const soundEnd = speakLines(item.lineIndexes, soundStart);
      const remaining = fillByMatchingRule(lineDurationFrames(item.lineIndexes), item.lineIndexes, 'gap',
        () => chooserFor(item.lineIndexes));
      if (remaining > 0) recordLineGaps(item.lineIndexes, soundStart, cursor, 'no_candidate', '本句没有合格画面；');
      cursor = Math.max(cursor, soundEnd);
    } else {
      const soundStart = cursor;
      const soundEnd = speakLines(item.lineIndexes, soundStart);
      const remaining = fillByMatchingRule(lineDurationFrames(item.lineIndexes), item.lineIndexes, 'ending',
        () => detailOf(item.lineIndexes) ? chooserFor(item.lineIndexes) : endingChooser());
      if (remaining > 0) recordLineGaps(item.lineIndexes, soundStart, cursor, 'no_candidate', '本句没有合格画面；');
      cursor = Math.max(cursor, soundEnd);
    }
  }

  if (unified && (!unifiedSoundEmitted || unifiedLineCount !== unified.lines.length)) {
    throw new Error(`整稿配音没有完整排入所有行窗口：排入 ${unifiedLineCount}/${unified.lines.length} 行`);
  }

  // 末句留空时，最后一段画面停在缺口之前。不能延长它来做收尾，
  // 否则会侵占缺口并把 cursor 回退到配音结束之前。
  if (clips.at(-1)?.timelineEndFrame === cursor) {
    // 新规则收尾只延用最后一镜自己的合法余量，不跨句取镜或重复已用画面。
    const lastSpeechEndFrame = sounds.reduce((max, sound) => Math.max(max, sound.timelineEndFrame), 0);
    const tailNeeded = Math.max(0, lastSpeechEndFrame + TAIL_FRAMES - cursor);
    const last = clips[clips.length - 1];
    const lastSource = clipSources.at(-1);
    const lastFile = lastSource?.file;
    if (tailNeeded > 0 && lastFile) {
      // 口播镜头最多放到被剪掉的倒数和口令之前；其余素材只认有效片段结尾。
      // 匹配时段是这一句要的取段，收尾也不能越过它：超出去可能是另一段画面。
      const limitUs = last.kind === 'vo'
        ? Math.min(effectiveBounds(lastFile).outUs,
          lastFile.speech?.tailCutStartUs ?? lastFile.durationUs,
          // 原声随画面联动。避开下一句话后，不能再为收尾把它接回来。
          lastFile.speech?.words.some(word => word.startUs >= last.sourceOutUs) ? last.sourceOutUs : lastFile.durationUs)
        : last.editorialProof
          ? effectiveBounds(lastFile).outUs
          : Math.min(effectiveBounds(lastFile).outUs, lastSource?.take?.outUs ?? Number.POSITIVE_INFINITY);
      const available = timeUsToFrameFloor(limitUs, SCHEDULING_FPS) - microsecondsToFrames(last.sourceOutUs);
      let take = freeExtension(lastFile.assetId, microsecondsToFrames(last.sourceOutUs),
        Math.max(0, Math.min(tailNeeded, available)));
      if (take > 0 && last.editorialProof) {
        // 02：片尾延长同样按最终实际区间复验；只取仍在安全窗且不碰禁入区间的上限。
        const previousOutFrame = microsecondsToFrames(last.sourceOutUs);
        let legal = take;
        while (legal > 0) {
          const check = verifyActualClip(last.editorialProof.policy, {
            inUs: last.sourceInUs, outUs: framesToMicroseconds(previousOutFrame + legal),
          }, last.editorialProof.role);
          if (check.ok) break;
          legal -= 1;
        }
        take = legal;
      }
      if (take > 0) {
        const previousOutFrame = microsecondsToFrames(last.sourceOutUs);
        last.sourceOutUs = framesToMicroseconds(previousOutFrame + take);
        last.timelineEndFrame += take;
        last.timelineEndUs = framesToMicroseconds(last.timelineEndFrame);
        // cutDecisions 记录配音预算内的规划，包含收尾的实际取段只更新在 clip 上。
        // 收尾多放的这一段也算用过，补镜不能重复同一截画面。
        const ranges = usedRanges.get(lastFile.assetId) ?? [];
        ranges.push({ inFrame: previousOutFrame, outFrame: microsecondsToFrames(last.sourceOutUs) });
        usedRanges.set(lastFile.assetId, ranges);
        cursor = last.timelineEndFrame;
      }
    }
    const remain = Math.max(0, lastSpeechEndFrame + TAIL_FRAMES - cursor);
    const lastScheduled = clips.at(-1);
    const scheduledLast = activeItems.at(-1);
    const lastIsExtraEnding = scheduledLast?.kind === 'ending'
      && lastScheduled?.fillerCause === 'ending';
    // 有明确边界的镜头本身就是完整的最后一幅画面；还需要收尾时，
    // 优先用没用过的结尾镜头，绝不重复这一镜。
    // 末镜已覆盖人声且收尾只差一帧时，避免再硬切一整秒。
    if (!preventReuse && remain > 1 && lastFile && !lastIsExtraEnding && activeItems.length > 0 && lastScheduled?.lineIndexes.length) {
      try {
        fill(remain, [], 'ending', tailChooser(), { allowGap: false });
      } catch (error) {
        // 收尾是软要求：只吞「可用画面不足」这类已知软失败，其余错误必须继续抛出。
        if (!(error instanceof Error) || !error.message.includes('可用画面不足')) throw error;
        warnings.push('没有可用的结尾画面，收尾停在最后一句声音结束处，不追加静帧或黑场');
      }
    }
  }

  // 有句级缺口时不重整短镜头：缺口是有意留白（这句声音照常播、等人工补镜），
  // 重整会把后面的画面整体前移、把缺口悄悄填掉，检查随后会误报「声音超过最后一段画面」。
  // 缺口补齐由工作台人工决定，补齐后也不会重跑排时间。
  // 逐句配镜的切点与台词对应，跨句借时长会让下一句的画面提前。
  if (!usesLineTakes && !lineGaps.length) balanceShortShots(clips, clipSources, new Set(details.keys()));
  for (const [index, clip] of clips.entries()) {
    // 逐句候选已按匹配区间、人工取段和已用画面排定，不能再平移。
    if (clip.kind === 'vo' || usesLineTakes || editorialRules) continue;
    // 相邻切点和片尾时长确定后，只平移源区间，保持画面时长、声音和字幕时刻不变。
    const file = clipSources[index].file;
    const action = file.action;
    const detail = detailOf(clip.lineIndexes);
    const take = spreadTake(file, {
      inFrame: microsecondsToFrames(clip.sourceInUs), outFrame: microsecondsToFrames(clip.sourceOutUs),
    }, clip.kind === 'filler');
    // 连续触摸没有做完时刻。尽量让手在这句开始时就入画，不能因错开取段移出动作范围。
    if (action?.seen && action.doneUs === null && action.endUs > action.startUs
      && (detail?.label === '手触皮面' || detail?.label === '按压皮面')
      && fitsLine(file, clip.lineIndexes)) {
      const bounds = usableFrames(file);
      const length = take.outFrame - take.inFrame;
      const start = timeUsToFrameCeil(action.startUs, SCHEDULING_FPS);
      const end = timeUsToFrameFloor(action.endUs, SCHEDULING_FPS);
      if (start < bounds.outFrame && end > bounds.inFrame) {
        take.inFrame = Math.max(bounds.inFrame, Math.min(start, bounds.outFrame - length));
        take.outFrame = take.inFrame + length;
      }
    }
    clip.sourceInUs = framesToMicroseconds(take.inFrame);
    clip.sourceOutUs = framesToMicroseconds(take.outFrame);
  }
  // 整稿只有一条声音。按排时间时相同的整帧行窗口归属画面，避免非整帧分界同时命中两句。
  const pictureWindows = unified
    ? lineWindowsOf(unified.lines.map(line => line.lineIndex), 0)
    : null;
  for (const clip of clips) {
    if (clip.kind === 'vo') continue;
    if (pictureWindows) {
      clip.lineIndexes = pictureWindows.filter(window =>
        window.startFrame < clip.timelineEndFrame && window.endFrame > clip.timelineStartFrame)
        .map(window => window.lineIndex);
      continue;
    }
    clip.lineIndexes = [...new Set(sounds.filter(sound => sound.kind === 'narration'
      && sound.timelineStartUs < clip.timelineEndUs && sound.timelineEndUs > clip.timelineStartUs)
      .flatMap(sound => sound.lineIndexes))];
  }

  for (const line of plan.lines) {
    if (line.fate?.type === 'source') {
      marks.push({ type: 'skipped-line', lineIndex: line.index, logicalCode: line.fate.logicalCode, basis: line.fate.basis });
    }
  }
  if (plan.movedLast) marks.push({ type: 'last-line-moved' });
  for (const usage of plan.voUsage) {
    if (usage.role === 'muted') marks.push({ type: 'muted-vo', logicalCode: usage.logicalCode });
  }
  for (const slot of plan.unusedSlots) {
    const isVo = materials.find(material => material.logicalCode === slot.logicalCode)?.isVo
      ?? isVoiceOver(slot.logicalCode);
    marks.push({ type: isVo ? 'unused-vo' : 'unused-shot',
      logicalCode: slot.logicalCode, reason: slot.reason });
  }

  const speechEndFrame = sounds.reduce((max, sound) => Math.max(max, sound.timelineEndFrame), 0);
  return {
    algorithmVersion: SCHEDULING_VERSION,
    mode: plan.mode,
    fps: SCHEDULING_FPS,
    clips, sounds, words, marks, unused, lineGaps,
    totalFrames: cursor,
    totalDurationUs: framesToMicroseconds(cursor),
    speechEndUs: unified ? sounds.reduce((maximum, sound) => Math.max(maximum, sound.timelineEndUs), 0) : framesToMicroseconds(speechEndFrame),
    warnings: [...plan.warnings, ...warnings],
    ...(editorialRules ? { editorialRulesVersion: EDITORIAL_RULES_VERSION } : {}),
    ...(cutDecisions.length ? { cutFitVersion: CUT_FIT_VERSION, cutDecisions } : {}),
  };
}
