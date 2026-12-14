/**
 * 排时间：配音之后调用。用实际配音时长和有效片段，算出每个镜头取哪一截、
 * 哪里多用一点原片、哪里插补镜、结尾镜头和收尾，生成画面轨、声音轨、字幕和审片标记。
 *
 * 规矩 g 在这里；规矩 h 的检查见 validate.ts。
 */
import {
  type BatchShotUsage, type NarrationTake, type SchedulingFile, type SchedulingJudgment, type SchedulingMark, type SchedulingSlotMaterial,
  type SchedulingSpeech, type TimelineClip, type TimelinePlan, type TimelineSound, type TimelineWord, type VoicePlan,
  BORROW_MAX_US, MIN_FILLER_US, PREFERRED_MIN_SHOT_US, SCHEDULING_FPS, SCHEDULING_VERSION, SPEECH_MARGIN_US, TAIL_US,
} from './types.ts';
import { timeUsToFrameCeil, timeUsToFrameFloor, timeUsToFrameNearest } from '../../media-core/render-contract.ts';
import { hasFormulaPlacement } from '../formula/material-placement.ts';
import { filenameShotScale, isWideMaterial } from '../formula/parse.ts';
import { isVoiceOver, stripEmoji } from './text.ts';
import { visualDetailOf, showsSurfaceContact, showsVisualDetail } from '../visual-detail.ts';
import { relatedAssetIds } from './voice.ts';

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
}

interface PictureRange { inFrame: number; outFrame: number }

function usableFrames(file: SchedulingFile): PictureRange {
  const bounds = effectiveBounds(file);
  const inFrame = frameWithin(bounds.inUs, bounds.inUs, Number.POSITIVE_INFINITY);
  const outFrame = Math.max(inFrame + 1, frameWithin(bounds.outUs, 0, bounds.outUs));
  return { inFrame, outFrame };
}

/** 非口播镜头的取段：有明确做完时间时落在做完后的余量，否则从有效片段开头取。 */
function actionFrames(file: SchedulingFile, desiredFrames: number): PictureRange {
  const usable = usableFrames(file);
  const action = file.action;
  if (!action?.seen || action.doneUs === null || action.doneUs <= action.startUs) {
    return { inFrame: usable.inFrame,
      outFrame: Math.min(usable.outFrame, usable.inFrame + Math.max(1, desiredFrames)) };
  }
  const doneFrame = Math.min(usable.outFrame,
    frameWithin(action.doneUs + framesToMicroseconds(ACTION_DONE_MARGIN_FRAMES), usable.inFrame, usable.outFrame));
  const inFrame = Math.max(usable.inFrame, doneFrame - Math.max(1, desiredFrames));
  return { inFrame, outFrame: Math.min(usable.outFrame, inFrame + Math.max(1, desiredFrames)) };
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

/** 在相邻切点之间调配时长。口播隔开两组画面，配音和字幕始终按原时刻播放。 */
function balanceShortShots(clips: TimelineClip[], files: readonly SchedulingFile[], protectedLines: ReadonlySet<number>): void {
  const locked = (clip: TimelineClip) => clip.kind === 'vo' || clip.lineIndexes.some(line => protectedLines.has(line));
  const lengths = clips.map(clip => clip.timelineEndFrame - clip.timelineStartFrame);
  const protectedMinimum = clips.map((clip, index) => {
    const file = files[index];
    if (!file.hardRange) return 1;
    return Math.max(1, timeUsToFrameFloor(file.hardRange.outUs, SCHEDULING_FPS)
      - microsecondsToFrames(clip.sourceInUs));
  });
  for (const [index, clip] of clips.entries()) {
    const file = files[index];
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
        if (files[i].hardRange) {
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
    lengths[index] = proposed;
    for (const donor of donors) lengths[donor.index] -= donor.frames;
  }

  let cursor = 0;
  for (const [i, clip] of clips.entries()) {
    const length = lengths[i];
    if (length !== clip.timelineEndFrame - clip.timelineStartFrame) {
      const range = actionFrames(files[i], length);
      clip.sourceInUs = framesToMicroseconds(range.inFrame);
      clip.sourceOutUs = framesToMicroseconds(range.outFrame);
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
 */
export function arrangeFormulaTime(input: SchedulingArrangeInput): TimelinePlan {
  const { plan, materials, narrations, judgment } = input;
  const takes = new Map(narrations.map(take => [take.lineIndex, take]));
  const missing = plan.lines.filter(line => !line.fate && !takes.has(line.index));
  if (missing.length) throw new Error(`排时间缺少第 ${missing.map(line => line.index + 1).join('、')} 行的配音`);
  const badDuration = plan.lines.filter(line => !line.fate && !(takes.get(line.index)!.durationUs > 0));
  if (badDuration.length) throw new Error(`第 ${badDuration.map(line => line.index + 1).join('、')} 行的配音时长无效`);

  const clips: TimelineClip[] = [];
  const sounds: TimelineSound[] = [];
  const words: TimelineWord[] = [];
  const marks: SchedulingMark[] = [];
  const warnings: string[] = [];
  const unused: Array<{ logicalCode: string; reason: string }> = plan.unusedSlots.map(slot => ({ logicalCode: slot.logicalCode, reason: slot.reason }));
  const seed = numericSeed(input.scriptNumber, input.copyIndex);
  const nonVoPool = materials.filter(material => !material.isVo).flatMap(material => material.files)
    .filter(file => {
      const range = usableFrames(file);
      return range.outFrame > range.inFrame;
    });
  const filesByClip: SchedulingFile[] = [];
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
  /** 配音占几帧：向上取整，保证画面窗口不短于声音本身。 */
  const narrationFrames = (durationUs: number): number => Math.max(1, Math.ceil(durationUs / FRAME_US - 1e-6));
  const lineDurationFrames = (lineIndexes: readonly number[]) => lineIndexes
    .reduce((total, index) => total + narrationFrames(takes.get(index)!.durationUs), 0);

  function pushedClip(clip: Omit<TimelineClip, 'timelineStartFrame' | 'timelineEndFrame' | 'timelineStartUs' | 'timelineEndUs'>,
    lengthFrames: number, file: SchedulingFile): void {
    const start = cursor;
    filesByClip.push(file);
    clips.push({ ...clip, timelineStartFrame: start, timelineEndFrame: start + lengthFrames,
      timelineStartUs: framesToMicroseconds(start), timelineEndUs: framesToMicroseconds(start + lengthFrames) });
    cursor += lengthFrames;
  }

  function speakLines(lineIndexes: readonly number[], startFrame: number): number {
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
      lineIndexes: [...covers], slotIndex: item.slotIndex }, length, file);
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

  /** 补画面：只补「声音比画面长的这一段」，不重复算整句；每段补镜至少 1 秒。 */
  function fill(frames: number, lineIndexes: readonly number[], cause: 'overflow' | 'gap' | 'ending',
    choose: (excluded: ReadonlySet<string>) => SchedulingFile | null): void {
    let remain = frames;
    let guard = 0;
    // 有效片段短于 1 秒的素材不能拿来补镜；记住它们，让挑选换下一段。
    const tooShort = new Set<string>();
    while (remain > 0 && guard < 10_000) {
      guard += 1;
      const file = choose(tooShort);
      if (!file) break;
      const selected = actionFrames(file, Math.max(remain, MIN_FILLER_FRAMES));
      const length = selected.outFrame - selected.inFrame;
      if (length < MIN_FILLER_FRAMES) { tooShort.add(file.assetId); continue; }
      used.add(file.assetId);
      pushedClip({ id: `clip:${clips.length}`, kind: 'filler', logicalCode: file.logicalCode ?? file.fileName, assetId: file.assetId,
        contentFingerprint: file.contentFingerprint, fileName: file.fileName,
        sourceInUs: framesToMicroseconds(selected.inFrame), sourceOutUs: framesToMicroseconds(selected.outFrame),
        lineIndexes: [...lineIndexes], fillerCause: cause }, length, file);
      marks.push({ type: 'filler', cause, lineIndexes: [...lineIndexes] });
      remain -= length;
    }
    if (remain > 0) {
      const detail = detailOf(lineIndexes);
      if (detail) throw new Error(`「${lineIndexes.map(i => plan.lines[i].text).join('')}」缺少足够长的${detail.label}近景，请补充素材或调整文案`);
      throw new Error('可用画面不足，无法在不出现静帧的情况下读完这句声音');
    }
  }

  let pictureLead = 0;
  for (const [index, item] of activeItems.entries()) {
    if (item.kind === 'shot') {
      const file = item.file;
      const narrationStart = cursor + pictureLead;
      const need = pictureLead + lineDurationFrames(item.lineIndexes);
      pictureLead = 0;
      const selected = actionFrames(file, need);
      let length = selected.outFrame - selected.inFrame;
      const short = need - length;
      // 多用原片也只能在有效片段以内，不能为了补半秒伸进正片结束后的口令、松懈或撤镜。
      const usableOutFrame = timeUsToFrameFloor(effectiveBounds(file).outUs, SCHEDULING_FPS);
      const spareTail = usableOutFrame - selected.outFrame;
      if (short > 0 && short <= BORROW_MAX_FRAMES && spareTail >= short) {
        length = need;
        warnings.push(`${item.logicalCode} 的配音只比有效片段长 ${(short / SCHEDULING_FPS).toFixed(1)} 秒：这个镜头多用一点原片，不插补镜`);
      }
      const remaining = need - length;
      const next = activeItems[index + 1];
      // 只有不足一秒的尾差才让下一镜提前；超过一秒必须插真实补镜，
      // 否则长配音的尾部会被下一镜偷走时长。
      if (remaining > 0 && remaining < MIN_FILLER_FRAMES && next?.kind === 'shot' && fitsLine(next.file, item.lineIndexes)) {
        const range = usableFrames(next.file);
        if (range.outFrame - range.inFrame >= remaining + lineDurationFrames(next.lineIndexes)) {
          pictureLead = remaining;
        }
      }
      pushedClip({ id: `clip:${clips.length}`, kind: item.substitution ? 'substitute' : 'shot', logicalCode: item.logicalCode,
        assetId: file.assetId, contentFingerprint: file.contentFingerprint, fileName: file.fileName,
        sourceInUs: framesToMicroseconds(selected.inFrame), sourceOutUs: framesToMicroseconds(selected.inFrame + length),
        lineIndexes: [...item.lineIndexes], substitution: item.substitution }, length, file);
      if (item.substitution) {
        marks.push({ type: 'substitute', replacedCode: item.substitution.replacedCode,
          from: item.substitution.from, assetId: item.substitution.file.assetId });
      }
      speakLines(item.lineIndexes, narrationStart);
      if (remaining > 0 && !pictureLead) {
        fill(remaining, item.lineIndexes, 'overflow', !next && labelled && !detailOf(item.lineIndexes) ? endingChooser() : chooserFor(item.lineIndexes, true));
      }
    } else if (item.kind === 'vo') {
      pushSourceItem(item);
    } else if (item.kind === 'insert') {
      const soundEnd = speakLines(item.lineIndexes, cursor);
      fill(lineDurationFrames(item.lineIndexes), item.lineIndexes, 'gap', chooserFor(item.lineIndexes));
      cursor = Math.max(cursor, soundEnd);
    } else {
      const soundEnd = speakLines(item.lineIndexes, cursor);
      fill(lineDurationFrames(item.lineIndexes), item.lineIndexes, 'ending', detailOf(item.lineIndexes) ? chooserFor(item.lineIndexes) : endingChooser());
      cursor = Math.max(cursor, soundEnd);
    }
  }

  if (clips.length) {
    // 收尾：最后一句声音之后画面总共留约 0.75 秒。末镜放不下这部分时，
    // 先用真实结尾镜头补足，绝不为凑收尾把画面停在末帧。
    const lastSpeechEndFrame = sounds.reduce((max, sound) => Math.max(max, sound.timelineEndFrame), 0);
    const tailNeeded = Math.max(0, lastSpeechEndFrame + TAIL_FRAMES - cursor);
    const last = clips[clips.length - 1];
    const lastFile = filesByClip.at(-1);
    if (tailNeeded > 0 && lastFile) {
      // 口播镜头最多放到被剪掉的倒数和口令之前；其余素材只认有效片段结尾。
      const limitUs = last.kind === 'vo'
        ? Math.min(effectiveBounds(lastFile).outUs,
          lastFile.speech?.tailCutStartUs ?? lastFile.durationUs,
          // 原声随画面联动。避开下一句话后，不能再为收尾把它接回来。
          lastFile.speech?.words.some(word => word.startUs >= last.sourceOutUs) ? last.sourceOutUs : lastFile.durationUs)
        : effectiveBounds(lastFile).outUs;
      const available = timeUsToFrameFloor(limitUs, SCHEDULING_FPS) - microsecondsToFrames(last.sourceOutUs);
      const take = Math.max(0, Math.min(tailNeeded, available));
      if (take > 0) {
        last.sourceOutUs = framesToMicroseconds(microsecondsToFrames(last.sourceOutUs) + take);
        last.timelineEndFrame += take;
        last.timelineEndUs = framesToMicroseconds(last.timelineEndFrame);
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
    if (remain > 1 && lastFile && !lastIsExtraEnding && activeItems.length > 0 && lastScheduled?.lineIndexes.length) {
      try {
        fill(remain, [], 'ending', tailChooser());
      } catch (error) {
        // 收尾是软要求：只吞「可用画面不足」这类已知软失败，其余错误必须继续抛出。
        if (!(error instanceof Error) || !error.message.includes('可用画面不足')) throw error;
        warnings.push('没有可用的结尾画面，收尾停在最后一句声音结束处，不追加静帧或黑场');
      }
    }
  }

  balanceShortShots(clips, filesByClip, new Set(details.keys()));
  for (const [index, clip] of clips.entries()) {
    if (clip.kind === 'vo') continue;
    // 相邻切点和片尾时长确定后，只平移源区间，保持画面时长、声音和字幕时刻不变。
    const file = filesByClip[index];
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
    clips, sounds, words, marks, unused,
    totalFrames: cursor,
    totalDurationUs: framesToMicroseconds(cursor),
    speechEndUs: framesToMicroseconds(speechEndFrame),
    warnings: [...plan.warnings, ...warnings],
  };
}
