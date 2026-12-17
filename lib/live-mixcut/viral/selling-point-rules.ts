/**
 * 卖点提取的本地规则：限定归一化、去重、风险分级、证据门禁、跨页同一商品判断。
 * 全部是纯函数，不读库、不调模型，单元测试直接调这里。
 */
import { parseViralTileRef } from './tiling.ts';

export type ViralSellingPointLimitKind = 'footnote' | 'model' | 'spec' | 'source' | 'other';

export interface ViralSellingPointLimit {
  kind: ViralSellingPointLimitKind;
  text: string;
}

const LIMIT_KINDS = new Set<ViralSellingPointLimitKind>(['footnote', 'model', 'spec', 'source', 'other']);
const LIMIT_KIND_ALIASES: Record<string, ViralSellingPointLimitKind> = {
  footnote: 'footnote', note: 'footnote', footnote_text: 'footnote', 脚注: 'footnote', 备注: 'footnote', disclaimer: 'footnote',
  model: 'model', style: 'model', variant: 'model', 型号: 'model', 款式: 'model', 规格: 'spec', spec: 'spec',
  source: 'source', data_source: 'source', 数据来源: 'source', 检测: 'source', test: 'source',
};

/** 模型经常只给一句限定、不给类型；按关键词归到脚注/款式/规格/数据来源。 */
function inferLimitKind(text: string): ViralSellingPointLimitKind {
  if (/^(?:脚注|备注|说明)|以实物为准|详见|活动解释权/.test(text)) return 'footnote';
  if (/数据来源|检测|测试|报告|实验室|统计|调研|销量/.test(text)) return 'source';
  // 单独的“限”会命中“限定说明”等泛称；只把明确的适用范围词升级为款式/规格限定。
  if (/仅|只适用|款式|型号|规格|颜色|尺寸|版本|专用|^限(?:于|[^定].*款)/.test(text)) return 'model';
  return 'other';
}

/** 模型可能回字符串、`{kind,text}` 或中文字段；统一成稳定的限定列表。 */
export function normalizeSellingPointLimits(raw: unknown): ViralSellingPointLimit[] {
  const values = Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw];
  const result: ViralSellingPointLimit[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    let text = '';
    let kind: ViralSellingPointLimitKind | null = null;
    if (typeof value === 'string') {
      text = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      text = typeof record.text === 'string' ? record.text
        : typeof record.limit === 'string' ? record.limit
          : typeof record.description === 'string' ? record.description
            : typeof record.note === 'string' ? record.note : '';
      const rawKind = [record.kind, record.type, record.category].find(item => typeof item === 'string') as string | undefined;
      if (rawKind) kind = LIMIT_KINDS.has(rawKind as ViralSellingPointLimitKind)
        ? rawKind as ViralSellingPointLimitKind : LIMIT_KIND_ALIASES[rawKind.toLowerCase()] ?? null;
    }
    text = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) continue;
    if (kind === null || kind === 'other') {
      const inferred = inferLimitKind(text);
      if (kind === null || inferred !== 'other') kind = inferred;
    }
    const key = `${kind}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ kind: kind ?? 'other', text });
    if (result.length >= 8) break;
  }
  return result;
}

const PROMOTION_WORDS = /促销|限时|优惠|赠品|折扣|秒杀|包邮|满减|特价|销量|热卖|爆款|好评|回购|立减|拼团/;
const PRICE_PATTERN = /(?:¥|￥|\b\d+(?:\.\d+)?\s*(?:元|块|折|%|％)\b)/;

/** 价格、促销、销量是时效信息，不写进卖点。 */
export function isPromotionSellingPoint(point: { title: string; fact: string }): boolean {
  const text = `${point.title} ${point.fact}`;
  return PROMOTION_WORDS.test(text) || PRICE_PATTERN.test(text);
}

export const MATERIAL_WORDS = /真皮|实木|棉麻|铝合金|不锈钢|岩板|金属|玻璃|陶瓷|尼龙|橡胶|钛|碳纤维|食品级|环保材质/;
export const CERT_WORDS = /认证|证书|国标|标准|检测报告|专利|质检|CE|RoHS|FDA|CCC|ISO/;
export const EFFICACY_WORDS = /有效|显著|改善|解决|提升|降低|修复|抑菌|防水|防污|耐磨|抗压|承重|保鲜|省电|节能/;
export const ABSOLUTE_WORDS = /最|第一|唯一|绝对|百分百|100%|永久|彻底|全能|顶级|最强/;

/** 带数字、材质、认证、功效或绝对化说法的卖点要复看一次证据，其余不花这一次钱。 */
export function classifySellingPointRisk(point: { title: string; fact: string }): 'low' | 'high' {
  const text = `${point.title} ${point.fact}`;
  return /\d/.test(text) || MATERIAL_WORDS.test(text) || CERT_WORDS.test(text) || EFFICACY_WORDS.test(text) || ABSOLUTE_WORDS.test(text)
    ? 'high' : 'low';
}

export interface ViralSellingPointCandidate {
  title: string;
  fact: string;
  detail: string;
  evidenceQuote: string;
  tileRefs: string[];
  limits: ViralSellingPointLimit[];
  confidence: string;
  riskLevel: 'low' | 'high';
  pageIndex: number;
}

/** 证据结构门禁：标题、事实、原文依据、页码、切片引用都在范围内才算可用。 */
export function checkSellingPointStructure(point: Pick<ViralSellingPointCandidate, 'title' | 'fact' | 'evidenceQuote' | 'tileRefs' | 'pageIndex'>,
  options: { pageCount?: number; pageTileCounts?: number[] } = {}): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!point.title.trim()) issues.push('缺少卖点标题');
  if (!point.fact.trim()) issues.push('缺少卖点事实');
  if (!point.evidenceQuote.trim()) issues.push('缺少详情页原文依据');
  if (!Number.isInteger(point.pageIndex) || point.pageIndex < 0) issues.push('缺少来源页');
  else if (typeof options.pageCount === 'number' && point.pageIndex >= options.pageCount) issues.push('来源页超出范围');
  for (const ref of point.tileRefs) {
    const index = parseViralTileRef(ref);
    if (index === null) { issues.push('切片引用无效'); break; }
    const count = options.pageTileCounts?.[point.pageIndex];
    if (typeof count === 'number' && index >= count) { issues.push('切片引用超出范围'); break; }
  }
  return { ok: issues.length === 0, issues };
}

function normalizeForCompare(value: string): string {
  return value.normalize('NFKC').replace(/[\s\u3000\p{P}]+/gu, '').toLowerCase();
}

/** 复看结果必须逐字包含主张，模型只回「像」的内容不算证据。 */
export function claimVerifiedByQuote(claim: string, quote: string | null | undefined): boolean {
  if (!claim.trim() || !quote?.trim()) return false;
  return normalizeForCompare(quote).includes(normalizeForCompare(claim));
}

function bigrams(value: string): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index + 1 < value.length; index += 1) result.add(value.slice(index, index + 2));
  return result;
}

function similarity(left: string, right: string): number {
  const a = bigrams(left);
  const b = bigrams(right);
  if (!a.size || !b.size) return left === right ? 1 : 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

const COLOR_TERMS = ['栗棕', '焦糖', '奶油', '摩卡', '原木', '胡桃', '米白', '米色', '奶白', '黑色', '白色', '灰色', '深灰', '浅灰', '棕色', '蓝色', '绿色', '粉色', '咖色', '卡其'];
const PART_TERMS = ['靠背', '腰托', '扶手', '座包', '坐垫', '座垫', '头枕', '脚凳', '框架', '内芯', '填充', '外罩', '面料', '接触面', '底部', '腿部', '门板', '抽屉', '层板', '台面', '柜体'];

function digitsOf(value: string): string[] {
  return (value.normalize('NFKC').match(/\d+(?:\.\d+)?/g) ?? []).sort();
}

function termsOf(value: string, terms: string[]): string[] {
  return [...new Set(terms.filter(term => value.includes(term)))].sort();
}

/** 同一部位的不同叫法先统一，免得「坐垫」和「座垫」被当成两个部位而拒绝合并。 */
function normalizePartText(value: string): string {
  return value.replace(/坐垫|座包|坐包/g, '座垫').replace(/脚踏/g, '脚凳').replace(/头靠/g, '头枕');
}

/** 标题或事实高度相似、但数字/颜色/部位不同，是两条独立事实，不能合并。 */
export function isNearDuplicateSellingPoint(left: { title: string; fact: string }, right: { title: string; fact: string }, threshold = 0.8): boolean {
  const leftText = `${left.title} ${left.fact}`.normalize('NFKC');
  const rightText = `${right.title} ${right.fact}`.normalize('NFKC');
  if (digitsOf(leftText).join(',') !== digitsOf(rightText).join(',')) return false;
  if (termsOf(leftText, COLOR_TERMS).join(',') !== termsOf(rightText, COLOR_TERMS).join(',')) return false;
  if (termsOf(normalizePartText(leftText), PART_TERMS).join(',') !== termsOf(normalizePartText(rightText), PART_TERMS).join(',')) return false;
  const leftTitle = normalizeForCompare(left.title);
  const rightTitle = normalizeForCompare(right.title);
  if (leftTitle && rightTitle && similarity(leftTitle, rightTitle) >= threshold) return true;
  const leftFact = normalizeForCompare(left.fact);
  const rightFact = normalizeForCompare(right.fact);
  if (!leftFact || !rightFact) return false;
  const shorter = leftFact.length <= rightFact.length ? leftFact : rightFact;
  const longer = leftFact.length <= rightFact.length ? rightFact : leftFact;
  if (shorter.length >= 4 && longer.includes(shorter)) return true;
  return similarity(leftFact, rightFact) >= threshold;
}

/** 去重保留先出现的那条（详情页从上到下），后面的重复项直接丢弃。 */
export function dedupeSellingPointCandidates(points: ViralSellingPointCandidate[]): { points: ViralSellingPointCandidate[]; removed: number } {
  const result: ViralSellingPointCandidate[] = [];
  for (const point of points) {
    if (result.some(candidate => isNearDuplicateSellingPoint(candidate, point))) continue;
    result.push(point);
  }
  return { points: result, removed: points.length - result.length };
}

export interface ViralPageIdentity {
  pageIndex: number;
  productName: string;
  category: string;
  brand: string;
  filename?: string;
}

export interface ViralPageIdentityComparison {
  pageIndexes: [number, number];
  verdict: 'same' | 'unknown' | 'conflict';
  reason: string;
}

const CATEGORY_WORDS = /沙发床|沙发|软床|床框架|床架|床|餐边柜|电视柜|衣柜|书柜|柜子|餐桌|书桌|办公桌|桌子|茶几|边几|餐椅|椅子|凳子/g;
const GENERIC_WORDS = /家用|现代|简约|复古|多功能|电动|气动|升降|折叠|真皮|实木|布艺|科技布|棉麻|软包|储物|组合|单人|双人|三人|四人|框架|系列|款式|产品|商品|详情|细节|展示/g;

function normalizeIdentity(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function modelTokens(name: string): string[] {
  return [...name.normalize('NFKC').toLowerCase().matchAll(/(?<![a-z0-9])([a-z]{1,8})[\s_-]*(\d{2,8})(?:[-_\s]*([a-z]\d{0,3}))?(?![a-z0-9])/g)]
    .filter(match => !['iso', 'gb', 'gbt', 'qb', 'qbt'].includes(match[1]!))
    .map(match => `${match[1]}${match[2]}${match[3] || ''}`);
}

function productKinds(name: string): string[] {
  return [['sofa', /沙发/], ['bed', /床/], ['chair', /椅|凳/], ['table', /桌|茶几|边几/], ['cabinet', /柜|书架|置物架/]]
    .filter(([, pattern]) => (pattern as RegExp).test(name)).map(([kind]) => String(kind));
}

function specificName(name: string): string {
  return name.replace(CATEGORY_WORDS, '').replace(GENERIC_WORDS, '');
}

function numberedDetailPageFilename(filename?: string): { stem: string; page: number } | null {
  const match = filename?.normalize('NFKC').trim().toLowerCase().match(/^(.*\S)[\s_-]+(\d+)\.(?:jpe?g|png|webp)$/);
  return match ? { stem: match[1]!, page: Number(match[2]) } : null;
}

/**
 * 比较两页是不是同一件商品：先看明确型号/品类冲突，再看具体名称是否兼容。
 * 名称缺失，或同组分页仅识别出不同标题时，返回 unknown。
 */
export function compareViralPageIdentities(a: ViralPageIdentity, b: ViralPageIdentity): ViralPageIdentityComparison {
  const result = (verdict: ViralPageIdentityComparison['verdict'], reason: string): ViralPageIdentityComparison =>
    ({ pageIndexes: [a.pageIndex, b.pageIndex], verdict, reason });
  const nameA = normalizeIdentity(a.productName);
  const nameB = normalizeIdentity(b.productName);
  if (!nameA || !nameB) return result('unknown', 'missing_product_name');
  const modelsA = modelTokens(a.productName);
  const modelsB = modelTokens(b.productName);
  const sharedModel = modelsA.some(left => modelsB.some(right => left.slice(0, 3) === right.slice(0, 3)));
  if (modelsA.length && modelsB.length && !sharedModel) return result('conflict', 'different_explicit_models');
  if (nameA === nameB) return result('same', 'same_product_name');
  const kindsA = productKinds(nameA);
  const kindsB = productKinds(nameB);
  if (kindsA.length && kindsB.length && !kindsA.some(kind => kindsB.includes(kind))) return result('conflict', 'different_product_kinds');
  if (sharedModel) return result('same', 'shared_explicit_model');
  const specificA = specificName(nameA);
  const specificB = specificName(nameB);
  if (!specificA || !specificB) return result('unknown', 'generic_or_incomplete_name');
  if (isSameProductName(specificA, specificB)) return result('same', 'compatible_specific_names');
  // 同组分页可能只显示部件或局部标题，图中文字的名称差异不足以判定冲突。
  const numberedA = numberedDetailPageFilename(a.filename);
  const numberedB = numberedDetailPageFilename(b.filename);
  if (numberedA && numberedB && numberedA.stem === numberedB.stem && numberedA.page !== numberedB.page) {
    return result('unknown', 'shared_numbered_filename');
  }
  return result('conflict', 'different_specific_names');
}

function isSameProductName(a: string, b: string): boolean {
  if (!a || !b || a === b || a.includes(b) || b.includes(a)) return true;
  const bigA = bigrams(a);
  const bigB = bigrams(b);
  if (!bigA.size || !bigB.size) return false;
  let shared = 0;
  for (const gram of bigA) if (bigB.has(gram)) shared += 1;
  return (2 * shared) / (bigA.size + bigB.size) >= 0.6;
}

/** 返回第一对确认为不同商品的页；命名不清、只有一个商品名时不拦。 */
export function findViralCrossProductConflict(identities: ViralPageIdentity[]): { first: ViralPageIdentity; second: ViralPageIdentity; reason: string } | null {
  const named = identities.filter(identity => normalizeIdentity(identity.productName));
  for (let left = 0; left < named.length; left += 1) {
    for (let right = left + 1; right < named.length; right += 1) {
      const comparison = compareViralPageIdentities(named[left]!, named[right]!);
      if (comparison.verdict === 'conflict') return { first: named[left]!, second: named[right]!, reason: comparison.reason };
    }
  }
  return null;
}

/** 限定条件的展示顺序：脚注、款式/规格、数据来源、其他。 */
export function sortSellingPointLimits(limits: ViralSellingPointLimit[]): ViralSellingPointLimit[] {
  const order: Record<ViralSellingPointLimitKind, number> = { footnote: 0, model: 1, spec: 2, source: 3, other: 4 };
  return [...limits].sort((left, right) => order[left.kind] - order[right.kind]);
}
