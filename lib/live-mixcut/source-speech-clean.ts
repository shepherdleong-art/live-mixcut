/**
 * 口播原声清洗：剪掉开头的倒数（「三二一开始」「321 走」）和结尾的口令（「OK」「来」）。
 * 台词本身以这些字开头或结尾时不误剪。
 *
 * 纯函数：输入识别文字和逐字时间，输出清洗后的文字、逐字时间、说话起止和被剪掉的部分。
 */
import type { SchedulingSpeech, SchedulingWord } from './scheduling/types.ts';
import { SPEECH_MARGIN_US } from './scheduling/types.ts';
import { normalizeSpeechText } from './scheduling/text.ts';

export const SOURCE_SPEECH_CLEAN_METHOD = 'source-speech-clean/1' as const;

/**
 * 有效片段口播入点额外保留的开场气口。
 *
 * 人工标注显示：正式台词第一个词前通常还有 0.4–0.55 秒的气口／预卷，
 * 只留 0.2 秒会把入点切在句子起音上。该余量只用于有效片段，排片仍用 0.2 秒。
 */
export const BOUNDARY_SPEECH_HEAD_MARGIN_US = 500_000;

export interface SourceSpeechInput {
  text: string;
  words: SchedulingWord[];
  /** 口播台词（素材文件名里 “ ” 中间的字）。 */
  plannedLine?: string | null;
}

export interface CleanedSourceSpeech extends SchedulingSpeech {
  removedHead: string[];
  removedTail: string[];
  /** 所有内容都像倒数/口令时，清洗器保留原文而不是返回空；边界决策必须拒绝它。 */
  removedAll: boolean;
}

const COUNTDOWN = /^(?:好|好的)?(三二一|一二三|321|123|二一|21)(开始|走|开|来|zou|go|start)?/i;
const CLAPPER = /^(OK|好|好的|可以|行|停|停机|来|看|开始|准备|预备|走|zou|go|start|cut|卡|卡了|咔|咔了|哦)$/i;
/** 倒数后单独成句的「开」也是口令。 */
const POST_COUNTDOWN_CLAPPER = /^开$/;
/** 结尾口令可以由多个词连写成一句；不把「看」算进去，避免误剪「好看」。 */
const CLAPPER_PHRASE_PARTS = ['start', 'cut', 'OK', '好的', '可以', '开始', '准备', '预备', '停机', '卡了', '咔了', '停', '来', '好', '行', '走', 'zou', 'go', '卡', '咔', '哦']
  .sort((left, right) => right.length - left.length);
const PUNCTUATION = /[\p{P}\p{S}\s]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

export function isSourceSpeechCountdown(text: string): boolean {
  const plain = normalizeSpeechText(text);
  return COUNTDOWN.exec(plain)?.[0] === plain;
}

function isWordChar(char: string): boolean {
  return WORD_CHAR.test(char) && !PUNCTUATION.test(char);
}

function isClapperPhrase(text: string): boolean {
  let rest = text;
  while (rest) {
    const part = CLAPPER_PHRASE_PARTS.find(candidate => rest.toLowerCase().startsWith(candidate.toLowerCase()));
    if (!part) return false;
    rest = rest.slice(part.length);
  }
  return text.length > 0;
}

interface Sentence { from: number; to: number }

/** 按标点把识别文字切成小句；位置用「去掉标点后的字符序号」表示。 */
export function splitSpeechSentences(text: string, plainLength: number): Sentence[] {
  const sentences: Sentence[] = [];
  let plain = 0;
  let start = 0;
  for (const char of text) {
    if (!isWordChar(char)) {
      if (plain > start) sentences.push({ from: start, to: plain });
      start = plain;
      continue;
    }
    plain += char.length;
  }
  if (plain > start) sentences.push({ from: start, to: plain });
  // 识别文字和逐字时间对不上时不做小句切分，避免切错位置。
  if (plain !== plainLength) return [];
  return sentences;
}

function wordIndexAt(words: readonly SchedulingWord[], plainIndex: number): number {
  let offset = 0;
  for (let index = 0; index < words.length; index += 1) {
    const length = words[index].text.length;
    if (plainIndex < offset + length) return index;
    offset += length;
  }
  return words.length;
}

function protectedHead(text: string, planned: string): boolean {
  return Boolean(planned) && planned.toLowerCase().startsWith(text.toLowerCase());
}

function protectedTail(text: string, planned: string): boolean {
  return Boolean(planned) && planned.toLowerCase().endsWith(text.toLowerCase());
}

export function cleanSourceSpeech(input: SourceSpeechInput): CleanedSourceSpeech {
  const words = input.words.filter(word => word.text.length > 0);
  const plain = words.map(word => word.text).join('');
  const planned = normalizeSpeechText(input.plannedLine ?? '');
  const sentences = splitSpeechSentences(input.text, plain.length);
  const unchanged = (): CleanedSourceSpeech => ({
    text: input.text, words: [...words], removedHead: [], removedTail: [],
    startUs: words[0]?.startUs ?? 0, endUs: words.at(-1)?.endUs ?? 0,
    headCutEndUs: null, tailCutStartUs: null, removedAll: false,
  });
  if (!words.length || !sentences.length) return unchanged();

  const removedHead: string[] = [];
  const removedTail: string[] = [];
  let headWordEnd = 0;
  let tailWordStart = words.length;
  let sawCountdown = false;

  // 开头最多去掉 6 小句连续倒数或口令，直到第一句正常台词。
  for (let index = 0; index < Math.min(6, sentences.length); index += 1) {
    const sentence = sentences[index];
    const content = plain.slice(sentence.from, sentence.to);
    const countdown = COUNTDOWN.exec(content);
    if (countdown && !protectedHead(countdown[0], planned)) {
      sawCountdown = true;
      if (countdown[0].length === content.length) {
        headWordEnd = wordIndexAt(words, sentence.to);
        removedHead.push(content);
        continue;
      }
      // 倒数和台词连成一句时，只去掉倒数那几个字。
      headWordEnd = wordIndexAt(words, sentence.from + countdown[0].length);
      removedHead.push(countdown[0]);
    } else if ((CLAPPER.test(content) || (sawCountdown && POST_COUNTDOWN_CLAPPER.test(content)))
      && !protectedHead(content, planned)) {
      headWordEnd = wordIndexAt(words, sentence.to);
      removedHead.push(content);
      continue;
    } else if (COUNTDOWN.test(content)) {
      break;
    }
    break;
  }

  // 结尾最多去掉 2 小句口令，以及只有一个字的小句。
  for (let index = sentences.length - 1; index >= Math.max(0, sentences.length - 2); index -= 1) {
    const sentence = sentences[index];
    if (sentence.to <= headWordEnd) break;
    const content = plain.slice(sentence.from, sentence.to);
    const clapper = CLAPPER.test(content) || isClapperPhrase(content) || content.length === 1;
    if (!clapper || protectedTail(content, planned)) break;
    tailWordStart = wordIndexAt(words, sentence.from);
    removedTail.unshift(content);
  }

  if (tailWordStart <= headWordEnd) {
    return {
      ...unchanged(),
      removedAll: removedHead.length > 0 || removedTail.length > 0,
    };
  }
  const kept = words.slice(headWordEnd, tailWordStart);
  if (!kept.length) return unchanged();
  return {
    text: kept.map(word => word.text).join(''),
    words: kept,
    startUs: kept[0].startUs,
    endUs: kept.at(-1)!.endUs,
    headCutEndUs: headWordEnd > 0 ? words[headWordEnd - 1].endUs : null,
    tailCutStartUs: tailWordStart < words.length ? words[tailWordStart].startUs : null,
    removedHead,
    removedTail,
    removedAll: false,
  };
}

/** Apply the existing 0.2 s speech margin and cleaned clapper limits inside real video bounds. */
export function cleanedSourceSpeechRange(
  cleaned: CleanedSourceSpeech,
  bounds: { startUs: number; endUs: number },
  margins: { headUs?: number; tailUs?: number } = {},
): { inUs: number; outUs: number } | null {
  if (cleaned.removedAll || !cleaned.words.length
    || !Number.isSafeInteger(bounds.startUs) || !Number.isSafeInteger(bounds.endUs)
    || bounds.startUs < 0 || bounds.endUs <= bounds.startUs) return null;
  const headMarginUs = margins.headUs ?? SPEECH_MARGIN_US;
  const tailMarginUs = margins.tailUs ?? SPEECH_MARGIN_US;
  if (!Number.isSafeInteger(headMarginUs) || headMarginUs < 0
    || !Number.isSafeInteger(tailMarginUs) || tailMarginUs < 0) return null;
  const headLimit = cleaned.headCutEndUs ?? bounds.startUs;
  const tailLimit = cleaned.tailCutStartUs ?? bounds.endUs;
  const inUs = Math.max(bounds.startUs, headLimit, cleaned.startUs - headMarginUs);
  const outUs = Math.min(bounds.endUs, tailLimit, cleaned.endUs + tailMarginUs);
  return outUs > inUs ? { inUs, outUs } : null;
}
