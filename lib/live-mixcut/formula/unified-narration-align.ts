/**
 * 内部统一配音整稿合成后的纯对齐计算（无 DB、无模型、无时钟）。
 *
 * 输入原文行、TTS 返回的整段逐词时间与整段音频真实时长；按原文顺序和字符偏移
 * 把每个词恰好分给一行。数字字符逐字保留（10≠十/两），重复句只按消费顺序匹配，
 * 不做最近匹配、不按字数/平均时长估时。任何缺词、多字、错数字、跨行、倒退、
 * 越界或空行都返回结构化错误，不产出可用对齐结果。
 *
 * 行窗口固定规则：片头静音归第一行；句间与句尾停顿归前一行。窗口连续覆盖
 * [0, durationUs]；每行同时保留真实 speechStartUs/speechEndUs 供字幕、切点和自检使用。
 */

export const UNIFIED_NARRATION_VERSION = 'single-take/1' as const;
export type UnifiedNarrationVersion = typeof UNIFIED_NARRATION_VERSION;
export const UNIFIED_NARRATION_FALLBACK_VERSION = 'per-line/1' as const;
export type UnifiedNarrationFallbackVersion = typeof UNIFIED_NARRATION_FALLBACK_VERSION;
export const UNIFIED_NARRATION_ALIGN_VERSION = 'single-take-align/1' as const;
export const UNIFIED_NARRATION_PAUSE_POLICY = 'leading-to-first; inter-line-and-tail-to-previous' as const;
export const UNIFIED_NARRATION_SOUND_ID = 'narration:unified' as const;
export const UNIFIED_NARRATION_ID = 'unified' as const;

export function isUnifiedNarrationVersion(value: unknown): value is UnifiedNarrationVersion {
  return value === UNIFIED_NARRATION_VERSION;
}
export function isUnifiedNarrationFallbackVersion(value: unknown): value is UnifiedNarrationFallbackVersion {
  return value === UNIFIED_NARRATION_FALLBACK_VERSION;
}

export interface UnifiedNarrationAlignLineInput {
  lineIndex: number;
  text: string;
}
export interface UnifiedNarrationAlignWordInput {
  text: string;
  startUs: number;
  endUs: number;
}
export interface UnifiedNarrationAlignedWord {
  lineIndex: number;
  text: string;
  startUs: number;
  endUs: number;
  /** 在全部原文行规范化字符流中的偏移（从 0 起，不含标点/空白/表情）。 */
  charStart: number;
  charEnd: number;
}
export interface UnifiedNarrationAlignedLine {
  lineIndex: number;
  text: string;
  /** 本行第一/最后一个真实词的起止（整段音频内绝对微秒）。 */
  speechStartUs: number;
  speechEndUs: number;
  /** 连续覆盖 [0, durationUs] 的行窗口；停顿归属见 pausePolicy。 */
  windowStartUs: number;
  windowEndUs: number;
  words: UnifiedNarrationAlignedWord[];
}
export interface UnifiedNarrationAlignment {
  version: typeof UNIFIED_NARRATION_VERSION;
  alignmentVersion: typeof UNIFIED_NARRATION_ALIGN_VERSION;
  pausePolicy: typeof UNIFIED_NARRATION_PAUSE_POLICY;
  text: string;
  durationUs: number;
  lines: UnifiedNarrationAlignedLine[];
  /** 整段逐词列表，每个输入词恰好出现一次。 */
  words: UnifiedNarrationAlignedWord[];
}
export type UnifiedNarrationAlignErrorCode =
  | 'invalid_duration' | 'no_lines' | 'invalid_line' | 'duplicate_line' | 'empty_line'
  | 'no_words' | 'invalid_word' | 'empty_word' | 'invalid_word_time' | 'word_time_overlap'
  | 'word_out_of_bounds' | 'text_mismatch' | 'digit_mismatch' | 'cross_line_word'
  | 'extra_text' | 'missing_text';
export interface UnifiedNarrationAlignError {
  code: UnifiedNarrationAlignErrorCode;
  message: string;
  lineIndex?: number;
  wordIndex?: number;
  previousWordIndex?: number;
  toLineIndex?: number;
  charOffset?: number;
  expected?: string;
  actual?: string;
}
export type UnifiedNarrationAlignResult =
  | { ok: true; alignment: UnifiedNarrationAlignment }
  | { ok: false; error: UnifiedNarrationAlignError };

export interface UnifiedNarrationAlignInput {
  lines: readonly UnifiedNarrationAlignLineInput[];
  words: readonly UnifiedNarrationAlignWordInput[];
  durationUs: number;
}

const PUNCTUATION = /[\s，。！？；：、!?;:…“”‘’"'（）()【】\[\]]/u;
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/u;
const DIGIT = /\p{N}/u;
const NUMERIC_LIKE = /[\p{N}零〇一二三四五六七八九十百千万亿两]/u;

function canonicalEntries(text: string): Array<{ char: string; offset: number; numericSeparator: boolean }> {
  const candidates: Array<{ char: string; offset: number; numericSeparator: boolean }> = [];
  const raw = Array.from(text);
  for (let index = 0; index < raw.length; index += 1) {
    const original = raw[index];
    if (EMOJI.test(original) || /\s/u.test(original)) continue;
    for (const normalized of Array.from(original.normalize('NFKC'))) {
      if (EMOJI.test(normalized) || /\s/u.test(normalized) || PUNCTUATION.test(normalized)) continue;
      const numericSeparator = normalized === '.' || normalized === ',';
      candidates.push({ char: numericSeparator ? normalized : normalized.toLowerCase(), offset: index, numericSeparator });
    }
  }
  // 与 speechContent 一致：只保留数字之间的 . 或 ,；其他句读/空白不参与对齐。
  return candidates.filter((entry, index) => {
    if (!entry.numericSeparator) return true;
    const previous = candidates[index - 1], next = candidates[index + 1];
    return Boolean(previous && next && DIGIT.test(previous.char) && DIGIT.test(next.char));
  });
}

function lineLabel(lineIndex: number): string {
  return `第 ${lineIndex + 1} 行（lineIndex ${lineIndex}）`;
}
function wordLabel(wordIndex: number): string {
  return `第 ${wordIndex + 1} 个词（wordIndex ${wordIndex}）`;
}
function fail(error: UnifiedNarrationAlignError): { ok: false; error: UnifiedNarrationAlignError } {
  return { ok: false, error };
}

export function alignUnifiedNarration(input: UnifiedNarrationAlignInput): UnifiedNarrationAlignResult {
  if (!Number.isSafeInteger(input.durationUs) || input.durationUs <= 0) {
    return fail({ code: 'invalid_duration', message: `整段音频时长无效：需要正整数微秒，实际为 ${String(input.durationUs)}` });
  }
  const durationUs = input.durationUs;
  if (!Array.isArray(input.lines) || !input.lines.length) {
    return fail({ code: 'no_lines', message: '整稿对齐缺少原文行，至少需要一行文案' });
  }
  const target: Array<{ char: string; lineIndex: number; lineOffset: number }> = [];
  const lineMap = new Map<number, { text: string; charCount: number }>();
  let previousLineIndex = -1;
  for (let linePosition = 0; linePosition < input.lines.length; linePosition += 1) {
    const line = input.lines[linePosition];
    if (!line || !Number.isSafeInteger(line.lineIndex) || line.lineIndex < 0) {
      return fail({ code: 'invalid_line', lineIndex: line?.lineIndex, message: `第 ${linePosition + 1} 条原文行缺少有效的非负递增行号` });
    }
    if (typeof line.text !== 'string') {
      return fail({ code: 'invalid_line', lineIndex: line.lineIndex, message: `${lineLabel(line.lineIndex)}缺少文本` });
    }
    if (lineMap.has(line.lineIndex)) {
      return fail({ code: 'duplicate_line', lineIndex: line.lineIndex, message: `原文行号重复：${lineLabel(line.lineIndex)}` });
    }
    if (line.lineIndex <= previousLineIndex) {
      return fail({ code: 'invalid_line', lineIndex: line.lineIndex, message: `原文行必须按行号递增给出：${lineLabel(line.lineIndex)}` });
    }
    previousLineIndex = line.lineIndex;
    const entries = canonicalEntries(line.text);
    if (!entries.length) {
      return fail({ code: 'empty_line', lineIndex: line.lineIndex, message: `${lineLabel(line.lineIndex)}没有可对齐的朗读字符（空行、只有标点/空白）` });
    }
    lineMap.set(line.lineIndex, { text: line.text, charCount: entries.length });
    for (const entry of entries) target.push({ char: entry.char, lineIndex: line.lineIndex, lineOffset: entry.offset });
  }
  if (!Array.isArray(input.words) || !input.words.length) {
    return fail({ code: 'no_words', message: '整稿对齐缺少逐词时间，不能按字数或平均时长猜行时间' });
  }
  const assigned: UnifiedNarrationAlignedWord[] = [];
  const byLine = new Map<number, UnifiedNarrationAlignedWord[]>();
  for (const lineIndex of lineMap.keys()) byLine.set(lineIndex, []);
  let cursor = 0;
  let previousEndUs = 0;
  for (let wordIndex = 0; wordIndex < input.words.length; wordIndex += 1) {
    const word = input.words[wordIndex];
    if (!word || typeof word.text !== 'string') {
      return fail({ code: 'invalid_word', wordIndex, message: `${wordLabel(wordIndex)}缺少文本` });
    }
    if (!Number.isSafeInteger(word.startUs) || !Number.isSafeInteger(word.endUs) || word.endUs <= word.startUs) {
      return fail({ code: 'invalid_word_time', wordIndex, message: `${wordLabel(wordIndex)}“${word.text}”的起止时间无效：需为微秒整数且结束晚于开始` });
    }
    if (word.startUs < 0 || word.endUs > durationUs) {
      return fail({ code: 'word_out_of_bounds', wordIndex, lineIndex: target[Math.min(cursor, target.length - 1)]?.lineIndex,
        message: `${wordLabel(wordIndex)}“${word.text}”时间越界：${word.startUs}–${word.endUs} 微秒不在整段音频 [0, ${durationUs}] 内` });
    }
    if (wordIndex > 0 && word.startUs < previousEndUs) {
      return fail({ code: 'word_time_overlap', wordIndex, previousWordIndex: wordIndex - 1,
        lineIndex: assigned[wordIndex - 1]?.lineIndex,
        message: `${wordLabel(wordIndex)}“${word.text}”开始于 ${word.startUs} 微秒，早于${wordLabel(wordIndex - 1)}的结束 ${previousEndUs} 微秒（时间倒退或重叠）` });
    }
    previousEndUs = word.endUs;
    const chars = canonicalEntries(word.text).map(entry => entry.char);
    if (!chars.length) {
      return fail({ code: 'empty_word', wordIndex, message: `${wordLabel(wordIndex)}“${word.text}”只有标点或空白，没有可分配的原文文字` });
    }
    if (cursor >= target.length) {
      return fail({ code: 'extra_text', wordIndex, lineIndex: input.lines.at(-1)!.lineIndex,
        message: `${wordLabel(wordIndex)}“${word.text}”多出原文：原文已经全部对齐完，仍有多余的词` });
    }
    const firstTarget = target[cursor];
    for (let index = 0; index < chars.length; index += 1) {
      const position = cursor + index;
      if (position >= target.length) {
        return fail({ code: 'extra_text', wordIndex, lineIndex: firstTarget.lineIndex,
          message: `${wordLabel(wordIndex)}“${word.text}”多出原文：原文末尾缺少与之对应的字符` });
      }
      const expected = target[position], actual = chars[index];
      if (expected.char !== actual) {
        const numeric = NUMERIC_LIKE.test(expected.char) || NUMERIC_LIKE.test(actual);
        const detail = numeric
          ? `数字不一致：原文是“${expected.char}”，逐词返回“${actual}”（不允许同音/近义数字或“10”与“十/两”互相替代）`
          : `文字不一致：原文是“${expected.char}”，逐词返回“${actual}”`;
        return fail({
          code: numeric ? 'digit_mismatch' : 'text_mismatch', lineIndex: expected.lineIndex, wordIndex,
          charOffset: target[position].lineOffset, expected: expected.char, actual,
          message: `${lineLabel(expected.lineIndex)}第 ${position - target.findIndex(item => item.lineIndex === expected.lineIndex) + 1} 个字符：${wordLabel(wordIndex)}“${word.text}”${detail}`,
        });
      }
    }
    const lastTarget = target[cursor + chars.length - 1];
    if (lastTarget.lineIndex !== firstTarget.lineIndex) {
      return fail({ code: 'cross_line_word', lineIndex: firstTarget.lineIndex, toLineIndex: lastTarget.lineIndex, wordIndex,
        message: `${wordLabel(wordIndex)}“${word.text}”跨越了${lineLabel(firstTarget.lineIndex)}与${lineLabel(lastTarget.lineIndex)}的行边界；逐词不能跨行` });
    }
    const item: UnifiedNarrationAlignedWord = {
      lineIndex: firstTarget.lineIndex, text: word.text, startUs: word.startUs, endUs: word.endUs,
      charStart: cursor, charEnd: cursor + chars.length,
    };
    assigned.push(item);
    byLine.get(firstTarget.lineIndex)!.push(item);
    cursor += chars.length;
  }
  if (cursor < target.length) {
    const missing = target[cursor];
    return fail({
      code: 'missing_text', lineIndex: missing.lineIndex, charOffset: missing.lineOffset,
      expected: missing.char,
      message: `${lineLabel(missing.lineIndex)}第 ${cursor - target.findIndex(item => item.lineIndex === missing.lineIndex) + 1} 个字符“${missing.char}”没有对应词：整稿逐词时间缺字，不能猜时间`,
    });
  }
  const lines: UnifiedNarrationAlignedLine[] = [];
  const orderedLineIndexes = [...lineMap.keys()];
  for (let index = 0; index < orderedLineIndexes.length; index += 1) {
    const lineIndex = orderedLineIndexes[index];
    const meta = lineMap.get(lineIndex)!;
    const words = byLine.get(lineIndex)!;
    if (!words.length) {
      return fail({ code: 'empty_line', lineIndex, message: `${lineLabel(lineIndex)}没有分配到任何词，不能生成空行对齐结果` });
    }
    const speechStartUs = words[0].startUs;
    const speechEndUs = words[words.length - 1].endUs;
    const next = index + 1 < orderedLineIndexes.length ? orderedLineIndexes[index + 1] : null;
    const windowStartUs = index === 0 ? 0 : speechStartUs;
    const windowEndUs = next === null ? durationUs : byLine.get(next)![0].startUs;
    if (windowEndUs < speechEndUs || windowEndUs <= windowStartUs) {
      return fail({ code: 'word_time_overlap', lineIndex, wordIndex: assigned.indexOf(words[words.length - 1]),
        message: `${lineLabel(lineIndex)}的窗口与真实词时间矛盾：${windowStartUs}–${windowEndUs} 微秒没有覆盖到 ${speechStartUs}–${speechEndUs}` });
    }
    lines.push({ lineIndex, text: meta.text, speechStartUs, speechEndUs, windowStartUs, windowEndUs, words: words.map(word => ({ ...word })) });
  }
  return {
    ok: true,
    alignment: {
      version: UNIFIED_NARRATION_VERSION, alignmentVersion: UNIFIED_NARRATION_ALIGN_VERSION,
      pausePolicy: UNIFIED_NARRATION_PAUSE_POLICY,
      text: input.lines.map(line => line.text).join('\n'), durationUs,
      lines, words: assigned.map(word => ({ ...word })),
    },
  };
}
