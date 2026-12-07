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

/** 中文数字串（含概数）与阿拉伯数字串。概数（「七八千」）不做数值化，只做字面比较。 */
export function digitSpans(text) {
  const normalized = normalizeText(text);
  const spans = [];
  const pattern = /[\p{N}]+(?:[.,][\p{N}]+)*%?|[零〇一二两三四五六七八九十百千万亿]+/gu;
  for (const match of normalized.matchAll(pattern)) {
    const raw = match[0];
    const arabic = /^[\p{N}]/u.test(raw);
    spans.push({
      text: raw,
      index: match.index ?? 0,
      kind: arabic ? 'arabic' : 'chinese',
      /** 阿拉伯数字去千分位和多余前导零后的规范字面；中文概数保留原字面。 */
      canonical: arabic ? canonicalArabic(raw) : raw,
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
