/**
 * 自动挑模板的子类目匹配（P3）：用产品名和卖点事实对照模板库里的子类目。
 *
 * 例：产品名/卖点里出现「真皮」，模板库有「真皮沙发」「功能沙发」时，优先「真皮沙发」。
 * 纯函数、不读库；候选子类目由调用方从模板库查出来传进来。
 */

function normalize(value: string): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** 两个字符串的最长公共子串长度；只用于短子类目和一段文本的匹配。 */
function longestCommonSubstringLength(left: string, right: string): number {
  if (!left.length || !right.length) return 0;
  let best = 0;
  let previous = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (let j = 1; j <= right.length; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        current[j] = previous[j - 1]! + 1;
        if (current[j]! > best) best = current[j]!;
      }
    }
    previous = current;
  }
  return best;
}

export interface ViralSubCategoryMatchInput {
  /** 产品类目（如「沙发」）；匹配时先去掉类目词，避免所有子类目都因为「沙发」两个字命中。 */
  category?: string;
  /** 详情页报告里已经提取到的子类目；有且能对上模板库时直接用。 */
  reportedSubCategory?: string;
  /** 详情页报告里的产品名。 */
  productName?: string;
  /** 卖点标题、事实句和详细说法。 */
  sellingPointTexts?: readonly string[];
  /** 模板库里可用的子类目（同一类目下的）。 */
  templateSubCategories: readonly string[];
}

/**
 * 推断用哪个子类目去挑模板；匹配不到返回 null（调用方退回类目级）。
 *
 * 规则：先认报告里已有的子类目；否则用产品名 + 卖点事实和每个候选子类目求最长公共子串，
 * 至少连续两个字符才算相关，取相关度最高的；同分时优先更长的子类目（更具体）。
 */
export function inferViralSubCategory(input: ViralSubCategoryMatchInput): string | null {
  const candidates = Array.from(new Set(input.templateSubCategories.map(item => String(item ?? '').trim()).filter(Boolean)));
  if (!candidates.length) return null;
  const reported = normalize(input.reportedSubCategory ?? '');
  if (reported) {
    const exact = candidates.find(candidate => normalize(candidate) === reported);
    if (exact) return exact;
  }
  let haystack = normalize([input.productName ?? '', ...(input.sellingPointTexts ?? [])].join(' '));
  const category = normalize(input.category ?? '');
  // 类目词（「沙发」）不能当子类目依据，否则「真皮沙发」「功能沙发」都会命中。
  if (category) haystack = haystack.split(category).join('');
  if (!haystack) return null;
  let best: { candidate: string; score: number } | null = null;
  for (const candidate of candidates) {
    const normalizedCandidate = normalize(candidate);
    if (!normalizedCandidate) continue;
    const score = haystack.includes(normalizedCandidate)
      ? 1000 + normalizedCandidate.length
      : longestCommonSubstringLength(normalizedCandidate, haystack);
    if (score < 2) continue;
    if (!best || score > best.score || (score === best.score && normalizedCandidate.length > normalize(best.candidate).length)) {
      best = { candidate, score };
    }
  }
  return best?.candidate ?? null;
}
