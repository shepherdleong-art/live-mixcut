/**
 * 规矩 h：每条成片都要满足的五条。返回人话的违规说明，空数组表示全部通过。
 * 只读排片结果，不改任何东西。
 *
 * 工单 06：句级缺口是「有意留白」——声音照常播、这一句暂时没有画面。
 * 校验要认得出缺口区间，不能把它当成画面缝隙、静帧或声音越界；
 * 缺口之外的规矩一条都不放宽。
 */
import { SCHEDULING_FPS, type SchedulingSlotMaterial, type TimelinePlan, type VoicePlan } from './types.ts';
import { EDITORIAL_RULES_VERSION, verifyActualClip } from '../editorial/action-state-policy.ts';

const FRAME_US = 1_000_000 / SCHEDULING_FPS;
const framesOf = (us: number): number => Math.max(0, Math.round(us / FRAME_US));

export interface ValidateInput {
  plan: VoicePlan;
  timeline: TimelinePlan;
  /** 给了就顺带检查画面是否落在素材文件范围内。 */
  materials?: readonly SchedulingSlotMaterial[];
}

export function validateFormulaShortFilm(input: ValidateInput): string[] {
  const { plan, timeline } = input;
  const problems: string[] = [];
  // 旧记录可能没有这个字段：没有就按「没有缺口」处理。
  // 相邻缺口先并成连续区间：一句的画面缺口可能被前一句的缺口切成两段。
  const mergedGaps: Array<{ start: number; end: number }> = [];
  for (const gap of (timeline.lineGaps ?? []).map(item => ({
    start: framesOf(item.timelineStartUs),
    end: Math.max(framesOf(item.timelineStartUs), framesOf(item.timelineEndUs)),
    lineIndex: item.lineIndex,
  })).sort((left, right) => left.start - right.start)) {
    const last = mergedGaps.at(-1);
    if (last && gap.start <= last.end) {
      last.end = Math.max(last.end, gap.end);
      continue;
    }
    mergedGaps.push({ start: gap.start, end: gap.end });
  }
  const inGap = (from: number, to: number): boolean =>
    mergedGaps.some(gap => gap.start <= from && gap.end >= to);
  const gapLines = new Set((timeline.lineGaps ?? []).map(gap => gap.lineIndex));

  // 1. 文案每一行要么被原声覆盖，要么配音读一次；不漏，不重。
  const narrated = new Map<number, number>();
  for (const sound of timeline.sounds) {
    if (sound.kind !== 'narration') continue;
    for (const lineIndex of sound.lineIndexes) narrated.set(lineIndex, (narrated.get(lineIndex) ?? 0) + 1);
  }
  for (const line of plan.lines) {
    if (line.fate?.type === 'source') {
      if (narrated.has(line.index)) problems.push(`第 ${line.index + 1} 行已被原声覆盖，却又配了音`);
    } else if ((narrated.get(line.index) ?? 0) !== 1) {
      problems.push(`第 ${line.index + 1} 行没有配音（或配了 ${narrated.get(line.index) ?? 0} 次）`);
    }
  }

  // 2. 每段画面都在素材文件范围内；没有静帧、倒放或变速。
  const files = (input.materials ?? []).flatMap(material => material.files);
  const editorialTimeline = timeline.editorialRulesVersion === EDITORIAL_RULES_VERSION
    || timeline.clips.some(clip => Boolean(clip.editorialProof));
  const used = new Map<string, TimelinePlan['clips']>();
  let previousEnd = 0;
  for (const clip of timeline.clips) {
    if (editorialTimeline || timeline.cutFitVersion) {
      const previous = used.get(clip.assetId) ?? [];
      const duplicate = previous.find(other => other.sourceInUs < clip.sourceOutUs && clip.sourceInUs < other.sourceOutUs);
      if (duplicate) problems.push(`画面 ${clip.id} 和 ${duplicate.id} 重复取用同一截原片 ${clip.fileName}`);
      previous.push(clip);
      used.set(clip.assetId, previous);
    }
    // 缺口区间允许画面断开：这是这一句暂时没有画面，不是切点出错。
    if (clip.timelineStartFrame !== previousEnd && !inGap(previousEnd, clip.timelineStartFrame)) {
      problems.push(`画面 ${clip.id} 与上一段之间有缝隙或重叠`);
    }
    if (clip.timelineEndFrame <= clip.timelineStartFrame) problems.push(`画面 ${clip.id} 没有长度（静帧）`);
    if (clip.sourceOutUs <= clip.sourceInUs) problems.push(`画面 ${clip.id} 的取用区间倒放或为空`);
    // 时间线占的帧数必须等于取用的原片帧数；多出来或少掉就是变速（渲染会按比例改播放速度）。
    const sourceFrames = framesOf(clip.sourceOutUs) - framesOf(clip.sourceInUs);
    if (sourceFrames !== clip.timelineEndFrame - clip.timelineStartFrame) {
      problems.push(`画面 ${clip.id} 在变速：原片取 ${sourceFrames} 帧，时间线占 ${clip.timelineEndFrame - clip.timelineStartFrame} 帧`);
    }
    const file = files.find(entry => entry.assetId === clip.assetId
      && (!clip.bindingId || entry.bindingId === clip.bindingId));
    if (file && (clip.sourceInUs < 0 || clip.sourceOutUs > file.durationUs)) {
      problems.push(`画面 ${clip.id} 超出素材 ${file.fileName} 的范围`);
    }
    if (file?.hardRange && (clip.sourceInUs < file.hardRange.inUs || clip.sourceOutUs > file.hardRange.outUs)) {
      problems.push(`画面 ${clip.id} 超出冻结有效片段 ${file.fileName} 的硬边界`);
    }
    // 02：新规则按最终实际区间复验证据策略（主镜覆盖证据、补镜/尾延只进安全窗、禁入反向动作）。
    if (clip.editorialProof) {
      const proof = clip.editorialProof;
      if (proof.candidateId !== proof.policy.candidateId || clip.bindingId !== proof.policy.bindingId
        || proof.assetId !== clip.assetId || proof.contentFingerprint !== clip.contentFingerprint
        || (file && file.contentFingerprint !== clip.contentFingerprint)) {
        problems.push(`画面 ${clip.id} 的候选身份、原片或绑定与取段证明不一致`);
      }
      const checked = verifyActualClip(proof.policy, { inUs: clip.sourceInUs, outUs: clip.sourceOutUs }, proof.role);
      for (const violation of checked.violations) {
        problems.push(`画面 ${clip.id} 未通过最终取段复验：${violation.message}`);
      }
    } else if (editorialTimeline && clip.kind !== 'vo') {
      problems.push(`画面 ${clip.id} 缺少新规则的最终取段证明，不能推定已验证`);
    }
    previousEnd = clip.timelineEndFrame;
  }
  const pictureEnd = timeline.clips.at(-1)?.timelineEndFrame ?? 0;
  for (const sound of timeline.sounds) {
    // 缺口句的声音后面本来就没有画面（等补镜），不能当成静帧错误；
    // 缺口以外的地方声音仍不能超过最后一段画面。
    if (sound.timelineEndFrame > pictureEnd && !inGap(pictureEnd, sound.timelineEndFrame)) {
      problems.push(`声音 ${sound.id} 超过最后一段画面，成片会出现静帧或黑场`);
    }
  }

  // 声音按脚本文案顺序走；画面顺序由公式决定。两种顺序不能互相覆盖。
  const lineStarts = timeline.sounds
    .flatMap(sound => sound.lineIndexes.map(lineIndex => ({ lineIndex, start: sound.timelineStartFrame })))
    .sort((left, right) => left.lineIndex - right.lineIndex);
  for (let index = 1; index < lineStarts.length; index += 1) {
    if (lineStarts[index].start < lineStarts[index - 1].start) {
      problems.push(`声音没有按脚本文案顺序：第 ${lineStarts[index].lineIndex + 1} 行在第 ${lineStarts[index - 1].lineIndex + 1} 行之前播放`);
    }
  }

  // 3. 原声和配音不重叠。
  const sounds = [...timeline.sounds].sort((left, right) => left.timelineStartFrame - right.timelineStartFrame);
  for (let index = 1; index < sounds.length; index += 1) {
    if (sounds[index].timelineStartFrame < sounds[index - 1].timelineEndFrame) {
      problems.push(`${sounds[index - 1].id} 和 ${sounds[index].id} 的声音叠在一起`);
    }
  }

  // 4. 公式镜头严格按公式顺序（用不上的跳过）；补镜只插在镜头之间或片尾。
  //    整句缺镜的公式镜头没有画面，比对时跳过；部分有画面的仍要按顺序对上。
  const formulaClips = timeline.clips.filter(clip => clip.kind !== 'filler');
  const formulaItems = plan.items.filter((item): item is Extract<VoicePlan['items'][number], { kind: 'shot' | 'vo' }> =>
    (item.kind === 'shot' && !item.dropped) || item.kind === 'vo');
  const gapOnly = (item: Extract<VoicePlan['items'][number], { kind: 'shot' | 'vo' }>): boolean =>
    item.kind === 'shot' && item.lineIndexes.length > 0
      && item.lineIndexes.every(lineIndex => gapLines.has(lineIndex));
  let itemIndex = 0;
  for (const clip of formulaClips) {
    while (itemIndex < formulaItems.length && (formulaItems[itemIndex].logicalCode !== clip.logicalCode
      || (clip.slotIndex !== undefined && formulaItems[itemIndex].slotIndex !== clip.slotIndex))) {
      const item = formulaItems[itemIndex];
      if (!gapOnly(item)) {
        problems.push(`第 ${itemIndex + 1} 段画面应为 ${item.logicalCode}，实际是 ${clip.logicalCode}`);
      }
      itemIndex += 1;
    }
    if (itemIndex >= formulaItems.length) {
      problems.push(`画面里多出公式之外的镜头 ${clip.logicalCode}`);
      break;
    }
    itemIndex += 1;
  }
  for (; itemIndex < formulaItems.length; itemIndex += 1) {
    const item = formulaItems[itemIndex];
    if (gapOnly(item)) continue;
    problems.push(`公式镜头 ${item.logicalCode} 没有出现在画面里`);
  }

  // 5. 需要配音的文案最后一行，是成片最后一句声音。
  const lastLine = plan.lines[plan.lines.length - 1];
  if (lastLine && !lastLine.fate) {
    const lastSound = sounds[sounds.length - 1];
    if (!lastSound || lastSound.kind !== 'narration' || !lastSound.lineIndexes.includes(lastLine.index)) {
      problems.push(`需要配音的文案最后一行（第 ${lastLine.index + 1} 行）不是成片最后一句声音`);
    }
  }

  return problems;
}
