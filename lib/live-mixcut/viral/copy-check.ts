/**
 * 本地文案检查：数字、说法、卖点勾选、限定、口播「要你定」。
 *
 * 纯函数：不读数据库、不调模型、不碰文件。规矩的输入只有这一行的文案、
 * 引用的卖点和勾选状态，输出红黄灰三档标记。
 */
import type {
  ViralCopyCheckInput,
  ViralCopyCheckResult,
  ViralPlannerFlag,
  ViralSellingPoint,
  ViralSellingPointLimitInput,
} from './planner-types.ts';
import { CLAIM_RULES, quantityKeywordsOf } from './copy-rules.ts';

// 说法清单与单位/数字规则统一在 copy-rules.ts；这里继续导出以兼容既有调用方。
export { CLAIM_RULES };

const normalize = (value: string): string => String(value ?? '').normalize('NFKC').toLowerCase();
/** 卖点原文：优先 factText，老数据没有时退回 detail。标题只是标签，不算依据。 */
const originalText = (point: ViralSellingPoint): string =>
  String(point.factText ?? '').trim() || String(point.detail ?? '').trim();
const numbersIn = (text: string): string[] => normalize(text).match(/\d+(?:\.\d+)?/g) ?? [];

/** 限定有两种写法：直接给原文，或给 { text, words }。 */
const limitOf = (limit: ViralSellingPointLimitInput): { text: string; words: readonly string[] } =>
  typeof limit === 'string' ? { text: limit, words: quantityKeywordsOf(limit) } : { text: limit.text, words: limit.words ?? [] };

/**
 * 检查一行文案。
 * - 数字：只认这一行引用的卖点原文；没引用就认全部勾选卖点；推算的数字找不到。
 * - 说法：功效、材质、认证、极限词必须能在勾选卖点原文找到。
 * - 引用的卖点被勾掉：标红「要重写」，不再逐个报数字。
 * - 用到带限定的那片事实：标黄并显示限定。
 * - 口播台词行的「要你定」说明：标黄。
 */
export function checkViralCopyLine(input: ViralCopyCheckInput): ViralCopyCheckResult {
  const text = String(input.text ?? '').normalize('NFKC');
  if (!text.trim()) return { flags: [] };

  const points = input.sellingPoints ?? [];
  const checkedPoints = points.filter(point => point.checked);
  const referencedIds = Array.from(new Set(input.sellingPointIds ?? []));
  const referenced = referencedIds
    .map(id => points.find(point => point.id === id))
    .filter((point): point is ViralSellingPoint => point !== undefined);
  const missingRefs = referencedIds.filter(id => !referenced.some(point => point.id === id));
  const uncheckedRefs = referenced.filter(point => !point.checked);
  const flags: ViralPlannerFlag[] = [];

  // 引用的卖点被勾掉或找不到：这一行反正要重写，不再逐个报数字。
  if (uncheckedRefs.length) {
    flags.push({
      level: 'red',
      kind: 'basis',
      text: `用到的卖点「${uncheckedRefs.map(point => point.title).join('、')}」已勾掉，这一行要重写`,
    });
  }
  if (missingRefs.length) {
    flags.push({
      level: 'red',
      kind: 'basis',
      text: `引用的卖点「${missingRefs.join('、')}」不在卖点库里，这一行要重写`,
    });
  }
  const needsRewrite = uncheckedRefs.length > 0 || missingRefs.length > 0;

  // 数字：有引用只认引用的卖点，没有引用认全部勾选卖点。
  if (!needsRewrite) {
    const scope = referenced.length ? referenced : checkedPoints;
    const known = new Set(scope.flatMap(point => numbersIn(originalText(point))));
    const unknown = Array.from(new Set(numbersIn(text))).filter(number => !known.has(number));
    for (const number of unknown) {
      flags.push({
        level: 'red',
        kind: 'basis',
        text: `数字「${number}」在${referenced.length ? '它引用的卖点' : '勾选的卖点'}里找不到，不能自己推算`,
      });
    }
  }

  // 说法：功效、材质、认证、极限词必须能在勾选卖点原文里找到。
  for (const rule of CLAIM_RULES) {
    if (!rule.re.test(text)) continue;
    if (checkedPoints.some(point => rule.re.test(originalText(point)))) continue;
    flags.push({ level: 'red', kind: 'basis', text: `详情页没写「${rule.label}」` });
  }

  // 限定：这一行真的写到了那条事实才提醒；没给关键词的限定，只有引用了那条卖点才提醒。
  const seenLimits = new Set<string>();
  for (const point of checkedPoints) {
    for (const limit of point.limits ?? []) {
      const parsed = limitOf(limit);
      const hit = parsed.words.length
        ? parsed.words.some(word => text.includes(String(word).normalize('NFKC')))
        : referenced.includes(point);
      if (!hit || seenLimits.has(parsed.text)) continue;
      seenLimits.add(parsed.text);
      flags.push({ level: 'yellow', kind: 'limit', text: `限定：${parsed.text}` });
    }
  }

  // 口播台词行的「要你定」说明。
  const note = String(input.voNote ?? '').trim();
  if (note) flags.push({ level: 'yellow', kind: 'decide', text: `口播要你定：${note}` });

  return { flags };
}
