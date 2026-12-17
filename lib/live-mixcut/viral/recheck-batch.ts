/**
 * 03 工单：同证据卖点复核的分批规划、缓存身份与逐项核验（纯计算）。
 *
 * 模型只负责逐项看同一组详情页切片并返回原文；是否通过由本模块逐条判断。
 * 不同页、不同款式/限定、不同切片计划或不同实际切片集合绝不合并。
 */
import { createHash } from 'node:crypto';
import type { ViralDetailTile } from './tiling.ts';
import {
  CERT_WORDS, MATERIAL_WORDS, type ViralSellingPointLimit,
} from './selling-point-rules.ts';

export const VIRAL_RECHECK_RULES_VERSION = 'viral-evidence-recheck/2' as const;
export const VIRAL_RECHECK_BATCH_VERSION = 'viral-evidence-recheck-batch/1' as const;
export const VIRAL_RECHECK_MAX_BATCH = 6;
export const VIRAL_RECHECK_MAX_RETRIES = 1;

export interface ViralRecheckModelIdentity {
  id: string;
  name?: string;
  model: string;
  executionScope?: 'external' | 'company';
}

export interface ViralRecheckItemInput {
  /** 原候选在本次提取中的下标；响应 itemId 使用它跨批次回到原条目。 */
  index: number;
  pageIndex: number;
  pageContentFingerprint: string;
  tilePlanFingerprint: string;
  productName?: string;
  applicableModels?: readonly string[];
  claim: string;
  fact: string;
  limits: readonly ViralSellingPointLimit[];
  tileRefs?: readonly string[];
  /** 实际送去复核的切片（已按证据范围选好）。 */
  tiles: readonly ViralDetailTile[];
}

export interface ViralRecheckBatchItem extends ViralRecheckItemInput {
  itemId: string;
  styleSignature: string;
  cacheKey: string;
}

export interface ViralRecheckBatchPlan {
  version: typeof VIRAL_RECHECK_BATCH_VERSION;
  /** 同页、同证据计划、同实际切片、同款式与同限定的组。 */
  groupKey: string;
  batchKey: string;
  items: ViralRecheckBatchItem[];
  tiles: ViralDetailTile[];
}

export interface ViralRecheckBatchStats {
  items: number;
  groups: number;
  batches: number;
  callsWithoutBatching: number;
  callsWithBatching: number;
  maxSavedCalls: number;
  largestBatch: number;
  largestGroup: number;
}

export interface ViralRecheckBatchModelInput {
  items: Array<{
    itemId: string;
    claim: string;
    fact: string;
    limits: ViralSellingPointLimit[];
  }>;
  /** 同组共享；一次 batch 只传这一组切片。 */
  tiles: ViralDetailTile[];
  signal: AbortSignal;
}

export interface ViralRecheckBatchResultItem {
  itemId: string;
  quote: string | null;
}

export interface ViralRecheckBatchParseResult {
  results: Map<string, ViralRecheckBatchResultItem>;
  missing: string[];
  conflicts: string[];
  invalid: string[];
}

export interface ViralRecheckCacheEntry {
  cacheKey: string;
  rulesVersion: typeof VIRAL_RECHECK_RULES_VERSION;
  quote: string | null;
  accepted: boolean;
  issues: string[];
  checkedAt: string;
}

export interface ViralRecheckValidation {
  accepted: boolean;
  issues: string[];
  reason: string | null;
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stableText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function canonicalEvidenceText(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：！？,;:!?()（）\[\]【】{}<>《》"“”'‘’]/g, '')
    .replace(/[–—−]/g, '-')
    .replace(/平方厘米|平方毫米|立方米|平方米|厘米|毫米|公斤|千克|公里|毫升|小时|分钟|英寸|米|克/g, unit => ({
      '平方厘米': 'cm²', '平方毫米': 'mm²', '立方米': 'm³', '平方米': 'm²', '厘米': 'cm', '毫米': 'mm',
      '公斤': 'kg', '千克': 'kg', '公里': 'km', '毫升': 'ml', '小时': 'h', '分钟': 'min', '英寸': 'in',
      '米': 'm', '克': 'g',
    }[unit] ?? unit));
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function normalizedLimit(limit: ViralSellingPointLimit): string {
  return `${limit.kind}:${canonicalEvidenceText(limit.text)}`;
}

/** 复核只使用已经归类的限定；不要再次按关键词改写 other/footnote 的类型。 */
function recheckLimits(limits: readonly ViralSellingPointLimit[] | undefined): ViralSellingPointLimit[] {
  const kinds = new Set(['footnote', 'model', 'spec', 'source', 'other']);
  const seen = new Set<string>();
  const result: ViralSellingPointLimit[] = [];
  for (const limit of limits ?? []) {
    if (!limit || !kinds.has(limit.kind) || typeof limit.text !== 'string') continue;
    const text = limit.text.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) continue;
    const key = `${limit.kind}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ kind: limit.kind, text });
  }
  return result;
}

/**
 * 款式身份只认显式字段与限定，不把 claim 里的不同卖点数字误当款式；
 * 这样同款同证据的多条卖点才可能合批。不同颜色/尺寸/长度/型号的限定签名不同。
 */
export function viralRecheckStyleSignature(input: Pick<ViralRecheckItemInput,
  'applicableModels' | 'limits' | 'productName'>): string {
  const limits = recheckLimits(input.limits);
  return sha256({
    productName: canonicalEvidenceText(input.productName ?? ''),
    applicableModels: [...new Set((input.applicableModels ?? []).map(canonicalEvidenceText).filter(Boolean))].sort(),
    limits: [...new Set(limits.map(normalizedLimit))].sort(),
  });
}

function tileSignature(tiles: readonly ViralDetailTile[]): string {
  return tiles.map(tile => `${tile.index}:${tile.width}x${tile.height}:${tile.top}`).join('|');
}

export function viralRecheckGroupKey(input: ViralRecheckItemInput): string {
  return sha256({
    version: VIRAL_RECHECK_BATCH_VERSION,
    pageIndex: input.pageIndex,
    pageContentFingerprint: input.pageContentFingerprint,
    tilePlanFingerprint: input.tilePlanFingerprint,
    tileSignature: tileSignature(input.tiles),
    styleSignature: viralRecheckStyleSignature(input),
  });
}

/**
 * 逐项缓存身份：包含模型/运行方式、详情图内容、切片计划与实际切片、复核规则、
 * 款式限定、claim/fact 与 limits。缺任一项都可能串用其他结论，所以全部入键。
 */
export function viralRecheckCacheKey(input: ViralRecheckItemInput, model: ViralRecheckModelIdentity | null): string {
  const limits = recheckLimits(input.limits);
  return sha256({
    version: VIRAL_RECHECK_RULES_VERSION,
    model: model ? { id: model.id, model: model.model, executionScope: model.executionScope ?? 'unspecified' } : null,
    groupKey: viralRecheckGroupKey(input),
    claim: canonicalEvidenceText(input.claim),
    fact: canonicalEvidenceText(input.fact),
    limits: [...new Set(limits.map(normalizedLimit))].sort(),
  });
}

/**
 * 先按同证据/同款/同限定分组，再按批大小拆批；组序和批内序保持原候选顺序。
 */
export function planViralRecheckBatches(input: {
  items: readonly ViralRecheckItemInput[];
  model: ViralRecheckModelIdentity | null;
  maxBatchSize?: number;
}): ViralRecheckBatchPlan[] {
  const maxBatchSize = Number.isSafeInteger(input.maxBatchSize) && (input.maxBatchSize ?? 0) > 0
    ? input.maxBatchSize as number : VIRAL_RECHECK_MAX_BATCH;
  const groups = new Map<string, ViralRecheckItemInput[]>();
  for (const item of input.items) {
    const key = viralRecheckGroupKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const plans: ViralRecheckBatchPlan[] = [];
  for (const [groupKey, group] of groups) {
    for (let offset = 0; offset < group.length; offset += maxBatchSize) {
      const slice = group.slice(offset, offset + maxBatchSize);
      const items: ViralRecheckBatchItem[] = slice.map(item => ({
        ...item,
        applicableModels: [...(item.applicableModels ?? [])],
        limits: recheckLimits(item.limits),
        tileRefs: [...(item.tileRefs ?? [])],
        tiles: [...item.tiles],
        itemId: `r${item.index}`,
        styleSignature: viralRecheckStyleSignature(item),
        cacheKey: viralRecheckCacheKey(item, input.model),
      }));
      plans.push({
        version: VIRAL_RECHECK_BATCH_VERSION,
        groupKey,
        batchKey: sha256([groupKey, offset, maxBatchSize]),
        items,
        tiles: [...slice[0]!.tiles],
      });
    }
  }
  return plans;
}

export function estimateViralRecheckBatching(items: readonly ViralRecheckItemInput[],
  options: { maxBatchSize?: number } = {}): ViralRecheckBatchStats {
  const grouped = new Map<string, ViralRecheckItemInput[]>();
  for (const item of items) {
    const key = viralRecheckGroupKey(item);
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  }
  const maxBatchSize = Number.isSafeInteger(options.maxBatchSize) && (options.maxBatchSize ?? 0) > 0
    ? options.maxBatchSize as number : VIRAL_RECHECK_MAX_BATCH;
  const groups = [...grouped.values()];
  const batches = groups.reduce((sum, group) => sum + Math.ceil(group.length / maxBatchSize), 0);
  return {
    items: items.length,
    groups: groups.length,
    batches,
    callsWithoutBatching: items.length,
    callsWithBatching: batches,
    maxSavedCalls: Math.max(0, items.length - batches),
    largestBatch: Math.max(0, ...groups.map(group => Math.min(group.length, maxBatchSize))),
    largestGroup: Math.max(0, ...groups.map(group => group.length)),
  };
}

/**
 * 解析模型每项独立回答。缺项、重复冲突、格式错单独列出，由调用方只重试这些项。
 * quote 为字符串或显式 null；字段缺失算缺项，不猜成通过或拒绝。
 */
export function parseViralRecheckBatchResponse(raw: unknown,
  expectedItemIds: readonly string[]): ViralRecheckBatchParseResult {
  const expected = new Set(expectedItemIds);
  const found = new Map<string, ViralRecheckBatchResultItem>();
  const conflicts = new Set<string>();
  const invalid = new Set<string>();
  const body = plainObject(raw);
  const list = Array.isArray(raw) ? raw : body
    ? [body.items, body.results, body.checks, body.answers].find(value => Array.isArray(value))
    : null;
  if (!Array.isArray(list)) {
    // 单条批次兼容旧的 {quote} 回答形状；多条批次绝不把一份回答摊给多项。
    const single = plainObject(raw);
    if (expected.size === 1 && single && Object.prototype.hasOwnProperty.call(single, 'quote')) {
      const itemId = [...expected][0]!;
      if (single.quote === null) return { results: new Map([[itemId, { itemId, quote: null }]]), missing: [], conflicts: [], invalid: [] };
      if (typeof single.quote === 'string' && single.quote.trim()) {
        return { results: new Map([[itemId, { itemId, quote: single.quote.trim() }]]), missing: [], conflicts: [], invalid: [] };
      }
      return { results: new Map(), missing: [], conflicts: [], invalid: [itemId] };
    }
    return { results: found, missing: [...expected], conflicts: [], invalid: [...expected] };
  }
  for (const entry of list) {
    const item = plainObject(entry);
    if (!item) continue;
    const itemId = typeof item.itemId === 'string' ? item.itemId.trim()
      : typeof item.id === 'string' ? item.id.trim() : '';
    if (!itemId || !expected.has(itemId)) continue;
    const rawQuote = 'quote' in item ? item.quote
      : 'evidenceQuote' in item ? item.evidenceQuote : undefined;
    if (rawQuote === undefined) { invalid.add(itemId); continue; }
    if (rawQuote !== null && typeof rawQuote !== 'string') { invalid.add(itemId); continue; }
    const quote = rawQuote === null ? null : (rawQuote as string).trim();
    if (quote === '') { invalid.add(itemId); continue; }
    const existing = found.get(itemId);
    if (existing && existing.quote !== quote) { conflicts.add(itemId); continue; }
    found.set(itemId, { itemId, quote });
  }
  for (const id of conflicts) found.delete(id);
  for (const id of invalid) found.delete(id);
  const missing = [...expected].filter(id => !found.has(id) && !conflicts.has(id) && !invalid.has(id));
  return { results: found, missing, conflicts: [...conflicts], invalid: [...invalid] };
}

const UNIT_ALIASES: Record<string, string> = {
  '平方厘米': 'cm²', '平方毫米': 'mm²', '平方米': 'm²', '立方米': 'm³',
  '厘米': 'cm', '毫米': 'mm', '公斤': 'kg', '千克': 'kg', '公里': 'km',
  '毫升': 'ml', '小时': 'h', '分钟': 'min', '英寸': 'in',
  '克': 'g', '斤': '斤', '升': 'l', '米': 'm', '寸': '寸', '天': '天', '年': '年', '倍': '倍',
  '㎡': 'm²', 'm2': 'm²', 'cm2': 'cm²', 'mm2': 'mm²', 'cm3': 'cm³', 'm3': 'm³',
  'kg': 'kg', 'mg': 'mg', 'ml': 'ml', 'cm': 'cm', 'mm': 'mm', 'km': 'km', 'm': 'm', 'g': 'g', 'l': 'l', 'h': 'h', 'min': 'min', 'in': 'in',
  '℃': '℃', '°c': '℃', '%': '%', '％': '%', '元': '元', '档': '档', '层': '层', '个': '个', '件': '件', '条': '条', '人': '人', '座': '座', '位': '位',
};
const QUANTITY_PATTERN = /(?<![\d.])(\d+(?:\.\d+)?)(?![\d.])\s*(平方厘米|平方毫米|立方米|平方米|厘米|毫米|公斤|千克|公里|毫升|小时|分钟|英寸|cm²|mm²|cm³|m²|m³|℃|°c|kg|mg|ml|cm|mm|km|min|㎡|m2|cm2|mm2|cm3|m3|元|克|斤|升|米|寸|天|年|倍|档|层|个|件|条|位|座|人|英寸|%|％|g|l|h|m|in)?/gi;

interface QuantityToken { rawNumber: string; number: string; unit: string | null; index: number; end: number }

function canonicalNumber(raw: string): string {
  const [whole, fraction = ''] = raw.split('.');
  const left = (whole ?? '').replace(/^0+(?=\d)/, '') || '0';
  const right = fraction.replace(/0+$/, '');
  return right ? `${left}.${right}` : left;
}

function quantitiesOf(text: string): QuantityToken[] {
  const normalized = text.normalize('NFKC');
  const result: QuantityToken[] = [];
  QUANTITY_PATTERN.lastIndex = 0;
  for (const match of normalized.matchAll(QUANTITY_PATTERN)) {
    const rawNumber = match[1]!;
    const rawUnit = match[2]?.toLowerCase();
    result.push({
      rawNumber,
      number: canonicalNumber(rawNumber),
      unit: rawUnit ? UNIT_ALIASES[rawUnit] ?? UNIT_ALIASES[rawUnit.toLowerCase()] ?? rawUnit.toLowerCase() : null,
      index: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    });
  }
  return result;
}

const NEGATION_PHRASES = /不含|不包括|不支持|不适用|不可|不能|不会|无需|无须|没有|未配备|不是|并非|禁止|勿|不得|不透光|不防水|不耐磨|不易|不粘|不超过|不低于|不大于|不小于|最多|至少/g;
const NEGATION_TERMS = ['不含', '不包括', '不支持', '不适用', '不可', '不能', '不会', '无需', '无须', '没有', '未配备', '不是', '并非', '禁止', '勿', '不得', '不透光', '不防水', '不耐磨', '不易', '不粘', '不超过', '不低于', '不大于', '不小于', '最多', '至少'];

function negationsOf(canonical: string): string[] {
  NEGATION_PHRASES.lastIndex = 0;
  return [...new Set((canonical.match(NEGATION_PHRASES) ?? []).map(value => value.toLowerCase()))];
}

function canonicalSourceContains(quote: string, source: string): boolean {
  return quote.includes(source);
}

const COLOR_TERMS = ['栗棕', '焦糖', '奶油白', '奶油', '摩卡', '原木', '胡桃', '米白', '米色', '奶白', '黑色', '白色', '灰色', '深灰', '浅灰', '棕色', '蓝色', '绿色', '粉色', '咖色', '卡其', '红色', '黄色', '紫色', '杏色', '橘色', '橙色'];
const GENERIC_LIMIT_WORDS = /只适用于|仅适用于|适用于|适用|仅限|^限于?|型号|款式|规格|版本|颜色|尺寸|长度|宽度|高度|容量|范围|可选|以及|或者|参与|统计|和|与|及|的|为|是|款|系列|产品|商品|说明|注意|配置|大小|长|宽|高/g;
const MODEL_CODE_PATTERN = /[a-z]{1,8}\s*[-_]?\s*\d{1,8}[a-z0-9-]*/gi;

function limitMustTokens(text: string): { modelCodes: string[]; colors: string[]; quantities: QuantityToken[]; fallback: string | null } {
  const normalized = text.normalize('NFKC');
  const lower = normalized.toLowerCase();
  const modelCodes = [...new Set((lower.match(MODEL_CODE_PATTERN) ?? []).map(value => value.replace(/\s+/g, '')))];
  const colors = COLOR_TERMS.filter(color => normalized.includes(color));
  const quantities = quantitiesOf(normalized);
  const stripped = canonicalEvidenceText(normalized.replace(GENERIC_LIMIT_WORDS, ' '));
  return { modelCodes, colors, quantities, fallback: !modelCodes.length && !colors.length && !quantities.length && stripped.length >= 2 ? stripped : null };
}

function validateApplicationLimits(input: { limits: readonly ViralSellingPointLimit[]; applicableModels?: readonly string[];
  quoteCanonical: string; sourceQuantityKeys: Set<string> }): string[] {
  const issues: string[] = [];
  for (const model of input.applicableModels ?? []) {
    const token = canonicalEvidenceText(model);
    if (token && !input.quoteCanonical.includes(token)) issues.push(`款式限定未获原文支持：${model}`);
  }
  for (const limit of recheckLimits(input.limits)) {
    // 脚注/来源保留在缓存与分组身份里；款式/规格限定是必须逐项核验的硬条件。
    if (limit.kind !== 'model' && limit.kind !== 'spec') continue;
    const must = limitMustTokens(limit.text);
    for (const code of must.modelCodes) {
      if (!input.quoteCanonical.includes(canonicalEvidenceText(code))) issues.push(`限定型号未获原文支持：${limit.text}`);
    }
    for (const color of must.colors) {
      if (!input.quoteCanonical.includes(canonicalEvidenceText(color))) issues.push(`限定颜色未获原文支持：${limit.text}`);
    }
    if (must.fallback && !input.quoteCanonical.includes(must.fallback)) {
      issues.push(`限定条件未获原文支持：${limit.text}`);
    }
  }
  return issues;
}

/**
 * 逐条证据核验：不是整批一个布尔，也不只看 claim 是否被包含。
 * - 小数点和单位归一后保留数值精度；12.5 不能借 125 通过。
 * - 数字与单位、材质/认证、适用款式的型号/颜色/数量限定分别核对。
 * - 否定词必须随原文保留，且不能把被否定的原文当作肯定主张的证据。
 */
export function verifyViralRecheckQuote(input: {
  claim: string;
  fact?: string | null;
  limits?: readonly ViralSellingPointLimit[];
  applicableModels?: readonly string[];
  quote: string | null | undefined;
}): ViralRecheckValidation {
  const issues: string[] = [];
  const source = input.claim.trim() || (input.fact ?? '').trim();
  if (!source) issues.push('缺少待核实主张');
  if (!input.quote?.trim()) return { accepted: false, issues: [...issues, '模型没有返回逐字原文'], reason: '复看后没有在详情页找到原文依据' };
  const quoteCanonical = canonicalEvidenceText(input.quote);
  const claimCanonical = canonicalEvidenceText(source);
  if (!canonicalSourceContains(quoteCanonical, claimCanonical)) issues.push('返回原文不包含完整主张');

  // claim 是初提引文，fact 是实际交给写稿的归纳。允许改述，但不能改数字、材质或否定。
  const fact = input.fact?.trim() ?? '';
  const factCanonical = canonicalEvidenceText(fact);
  const statements = fact && factCanonical !== claimCanonical ? [source, fact] : [source];
  const sourceQuantities = statements.flatMap(quantitiesOf);
  const quoteQuantities = quantitiesOf(input.quote);
  for (const quantity of sourceQuantities) {
    const matching = quoteQuantities.filter(candidate => candidate.number === quantity.number);
    if (!matching.length) { issues.push(`数字未获原文支持：${quantity.rawNumber}`); continue; }
    if (quantity.unit) {
      const unitMatched = matching.some(candidate => candidate.unit === quantity.unit);
      if (!unitMatched) issues.push(`单位未获原文支持：${quantity.rawNumber}${quantity.unit}`);
    }
  }
  const sourceNegations = negationsOf(claimCanonical);
  const factNegations = negationsOf(factCanonical);
  if (fact && (sourceNegations.some(term => !factNegations.includes(term))
    || factNegations.some(term => !sourceNegations.includes(term)))) {
    issues.push('卖点事实与初提引文的否定或数量限定不一致');
  }
  const quoteNegations = negationsOf(quoteCanonical);
  for (const negation of sourceNegations) {
    if (!quoteNegations.includes(negation)) issues.push(`否定限定未获原文支持：${negation}`);
  }
  // 「不含12cm」不能当作主张「12cm」的肯定证据：在主张/数字出现位置前检查否定前缀。
  const inspectPrefixNegation = (needleCanonical: string, needleHasNegation: boolean) => {
    if (needleHasNegation || !needleCanonical) return;
    let from = 0;
    while (from < quoteCanonical.length) {
      const at = quoteCanonical.indexOf(needleCanonical, from);
      if (at < 0) break;
      const prefix = quoteCanonical.slice(Math.max(0, at - 5), at);
      const boundary = prefix + needleCanonical.slice(0, 8);
      const nearby = [...boundary.matchAll(new RegExp(NEGATION_PHRASES.source, 'g'))];
      const blocked = nearby.some(match => {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        // 否定词可以完全在主张之前（不含 12cm），也可以跨进主张开头（不含 = 不 + 含12cm）。
        return start < prefix.length && end >= prefix.length;
      });
      if (blocked) {
        issues.push(`原文在主张前带有否定词：${prefix}${needleCanonical}`);
        break;
      }
      from = at + Math.max(1, needleCanonical.length);
    }
  };
  inspectPrefixNegation(claimCanonical, negationsOf(claimCanonical).length > 0);

  if (factCanonical && factCanonical !== claimCanonical) {
    inspectPrefixNegation(factCanonical, factNegations.length > 0);
  }
  const materialText = statements.join('\n');
  for (const pattern of [MATERIAL_WORDS, CERT_WORDS]) {
    const regex = new RegExp(pattern.source, 'g');
    for (const term of new Set(materialText.match(regex) ?? [])) {
      if (!quoteCanonical.includes(canonicalEvidenceText(term))) issues.push(`材质/认证未获原文支持：${term}`);
    }
  }
  issues.push(...validateApplicationLimits({
    limits: input.limits ?? [],
    applicableModels: input.applicableModels,
    quoteCanonical,
    sourceQuantityKeys: new Set(quoteQuantities.map(quantity => `${quantity.number}|${quantity.unit ?? ''}`)),
  }));

  // 规格限定里的数字与单位也要在返回原文里出现；与主张自身的数量分开核对。
  for (const limit of recheckLimits(input.limits)) {
    if (limit.kind !== 'model' && limit.kind !== 'spec') continue;
    for (const quantity of quantitiesOf(limit.text)) {
      const matching = quoteQuantities.filter(candidate => candidate.number === quantity.number);
      if (!matching.length) issues.push(`限定数字未获原文支持：${limit.text}`);
      else if (quantity.unit && !matching.some(candidate => candidate.unit === quantity.unit)) issues.push(`限定单位未获原文支持：${limit.text}`);
    }
  }
  const unique = [...new Set(issues)];
  return { accepted: unique.length === 0, issues: unique,
    reason: unique.length ? `复看原文与主张/限定不一致：${unique[0]}` : null };
}

/** 兼容旧函数的严格版：仍以 params 顺序作为签名，具体原因由 verifyViralRecheckQuote 给出。 */
export function validateViralRecheckResult(input: {
  claim: string;
  fact?: string | null;
  limits?: readonly ViralSellingPointLimit[];
  applicableModels?: readonly string[];
  quote: string | null | undefined;
}): ViralRecheckValidation {
  return verifyViralRecheckQuote(input);
}

/** 只缓存有明确最终依据的结论；缺项/格式错/预算不足必须保持未核实。 */
export function cacheEntryForViralRecheck(input: {
  cacheKey: string;
  quote: string | null;
  accepted: boolean;
  issues?: readonly string[];
  checkedAt?: string;
}): ViralRecheckCacheEntry | null {
  if (!input.cacheKey || (input.quote === null && input.accepted)) return null;
  return {
    cacheKey: input.cacheKey,
    rulesVersion: VIRAL_RECHECK_RULES_VERSION,
    quote: input.quote,
    accepted: input.accepted,
    issues: [...(input.issues ?? [])],
    checkedAt: input.checkedAt ?? new Date().toISOString(),
  };
}

export function isUsableViralRecheckCacheEntry(value: unknown, cacheKey: string): value is ViralRecheckCacheEntry {
  const entry = plainObject(value);
  return Boolean(entry && entry.cacheKey === cacheKey && entry.rulesVersion === VIRAL_RECHECK_RULES_VERSION
    && typeof entry.accepted === 'boolean' && (entry.quote === null || typeof entry.quote === 'string')
    && Array.isArray(entry.issues) && entry.issues.every(issue => typeof issue === 'string'));
}

/** 给报告/离线统计用的单行摘要，不记录切片图片或用户原文。 */
export function viralRecheckStatsSummary(stats: ViralRecheckBatchStats): string {
  return `${stats.items} 条可疑卖点分为 ${stats.groups} 组、${stats.batches} 批：逐条 ${stats.callsWithoutBatching} 次，合批上限 ${stats.callsWithBatching} 次，最多节省 ${stats.maxSavedCalls} 次`;
}
