/**
 * 文本归一化与 token 化。
 *
 * 归一规则直接复用生产实现的 `speechContent`（`lib/media-core/adapters/alignment.ts`）：
 * NFKC 全半角统一、去表情、去句读与空白、字母小写，并保留数字的小数点／正负号／百分号含义。
 * 这样「先冻结的标注」与「识别结果」按同一把尺子比较，不会因为归一规则不同制造假差错。
 *
 * 字错率的计分单位（token）：
 * - 汉字（含日文假名）每个字算 1 个 token —— 中文听写的最小可核对单位；
 * - 拉丁字母串、数字串各算 1 个 token —— 避免把 "OK" 拆成 2 个错误、把 "1.8m" 拆成 4 个；
 * - 其余字符逐个算 1 个 token。
 */
import { speechContent } from '../../../lib/media-core/adapters/alignment.ts';

/** 归一化后的可比较文本。 */
export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return speechContent(text);
}

const TOKEN_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}]+|[\p{N}]+(?:[.,][\p{N}]+)*%?|[\p{L}]+|[^\p{L}\p{N}]/gu;

/** 把归一化文本切成计分 token。 */
export function tokenize(text) {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  return normalized.match(TOKEN_PATTERN) ?? [];
}

/** 直接对原文归一化后再切 token（等价于 tokenize，语义更明确的别名）。 */
export function tokensOf(text) {
  return tokenize(text);
}

const CHINESE_DIGITS = new Set([...'零〇一二两三四五六七八九十百千万亿']);

/**
 * 数字片段（中文数字串 + 阿拉伯数字串）。
 *
 * 口径（写进报告，必须与「数字差错」同源）：
 * - 阿拉伯数字去千分位并规范化数值（`1,234` → `1234`）；
 * - 纯单字中文数字逐字映射成阿拉伯数字（`一米五` → `1`、`5`），
 *   这样「计划写 1米5、识别输出 一米五」不会被当成数字差错；
 * - 含量词单位的串（`七八千`、`一百零五`）保留字面，不做数值化 —— 概数猜成 78000 只会制造假差错；
 * - 紧跟「别 / 不」的量词串（`千万别`）是副词，不算数字片段。
 */
export function digitSpans(text) {
  const normalized = normalizeText(text);
  const spans = [];
  const pattern = /[\p{N}]+(?:[.,][\p{N}]+)*%?|[零〇一二两三四五六七八九十百千万亿]+/gu;
  for (const match of normalized.matchAll(pattern)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const arabic = /^[\p{N}]/u.test(raw);
    if (!arabic && ADVERB_UNIT.test(raw) && /[别不]/u.test(normalized.charAt(index + raw.length))) continue;
    spans.push({
      text: raw,
      index,
      kind: arabic ? 'arabic' : 'chinese',
      canonical: arabic ? canonicalArabic(raw) : canonicalChinese(raw),
    });
  }
  return spans;
}

function canonicalArabic(raw) {
  const percent = raw.endsWith('%');
  const body = percent ? raw.slice(0, -1) : raw;
  const plain = body.replace(/,/gu, '');
  const value = Number(plain);
  const text = Number.isFinite(value) ? String(value) : plain;
  return percent ? `${text}%` : text;
}

/** 单个中文数字字符 → 阿拉伯数字（用于消除「一米五 / 1米5」这种书写形式差异）。 */
const SINGLE_CHINESE_DIGIT = Object.freeze({
  零: '0', 〇: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4',
  五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
});
/** 数量单位；含这些字符的串按「量词串」保留字面，不做逐字映射。 */
const CHINESE_UNIT = /[十百千万亿]/u;
/** 「千万别 / 万不要」这类是副词，不是数量，不能算数字片段。 */
const ADVERB_UNIT = /^[十百千万亿]+$/u;

/**
 * 中文数字串的规范字面：
 * - 纯单字数字串（「一五八」）逐字映射成阿拉伯数字，消除「1米5 vs 一米五」；
 * - 含量词单位的串（「七八千」「一百零五」）保留原字面 —— 概数不做数值化，避免把「七八千」猜成 78000。
 */
function canonicalChinese(raw) {
  if (CHINESE_UNIT.test(raw)) return raw;
  let out = '';
  for (const char of raw) out += SINGLE_CHINESE_DIGIT[char] ?? char;
  return out;
}

/** 中文数字字符集里的字符（用于判断一个 token 是否属于数字）。 */
export function isChineseDigitChar(char) {
  return CHINESE_DIGITS.has(char);
}

/**
 * 专词命中：参考文本里出现的每个专词，在识别文本里按「出现次数 + 顺序」做最长公共子序列匹配。
 * 返回未匹配的专词出现列表，即「专词差错」。
 * @param {string} reference
 * @param {string} hypothesis
 * @param {readonly string[]} terms
 */
export function domainTermMismatches(reference, hypothesis, terms) {
  const ref = normalizeText(reference);
  const hyp = normalizeText(hypothesis);
  const expected = [];
  for (const term of terms) {
    const normalizedTerm = normalizeText(term);
    if (!normalizedTerm) continue;
    let from = 0;
    for (;;) {
      const at = ref.indexOf(normalizedTerm, from);
      if (at < 0) break;
      expected.push({ term, index: at });
      from = at + normalizedTerm.length;
    }
  }
  expected.sort((left, right) => left.index - right.index);
  const refSeq = expected.map(item => item.term);
  const found = [];
  let cursor = 0;
  for (const term of refSeq) {
    const at = hyp.indexOf(normalizeText(term), cursor);
    if (at >= 0) {
      found.push(term);
      cursor = at + normalizeText(term).length;
    }
  }
  const matched = lcsLength(refSeq, found);
  const missing = refSeq.length - matched;
  const matchedTerms = [];
  for (const term of found) matchedTerms.push(term);
  return {
    expectedCount: refSeq.length,
    matchedCount: matched,
    mismatchCount: Math.max(0, missing),
    expectedTerms: refSeq,
    matchedTerms,
  };
}

/** 数字差错：同样按出现顺序做 LCS。 */
export function digitMismatches(reference, hypothesis) {
  const refSeq = digitSpans(reference).map(span => span.canonical);
  const hypSeq = digitSpans(hypothesis).map(span => span.canonical);
  const matched = lcsLength(refSeq, hypSeq);
  return {
    expectedCount: refSeq.length,
    matchedCount: matched,
    mismatchCount: Math.max(0, refSeq.length - matched),
    expectedDigits: refSeq,
    recognizedDigits: hypSeq,
  };
}

/** 最长公共子序列长度（token 数量都很小，O(n·m) 足够）。 */
export function lcsLength(left, right) {
  if (!left.length || !right.length) return 0;
  let previous = new Uint32Array(right.length + 1);
  let current = new Uint32Array(right.length + 1);
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = left[i - 1] === right[j - 1]
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1]);
    }
    [previous, current] = [current, previous];
    current.fill(0);
  }
  return previous[right.length];
}
