/**
 * 写文案：按爆文模板改写（工单 07）。
 *
 * 这条链从 creative studio 的爆文改写搬来，按本功能规格第 4 节改写：
 *   卖点筛选 → 文风分析（按模板缓存）→ 首稿（最多 2 次）→ 字数修正 → 去 AI 味
 *   → 朗读顺畅检查 → 终检字数 → 结尾检查（硬门禁）→ 参考文案残留检查（硬门禁）
 *   → 整批判重（硬门禁）→ 口播台词兜底 → 修改说明。
 *
 * 本文件只做纯逻辑：提示词、严格解析、本地检查、切行和文案保护。
 * 模型通过 `ViralCopyDeps.model` 注入，文风缓存通过 `styleCache` 注入，
 * 不读数据库、不解析真实 provider；运行记录和并发在 copy-run.ts 里。
 *
 * 两个字数口径不要混：
 * - 写作目标：正文每秒 4 个字（COPY_CHARS_PER_SECOND），15 秒 = 60 字；标题不配音、不算字数；
 * - 配音估算：每秒 4.1 个字（03 的 VIRAL_CHARS_PER_SEC），只用于配镜和审表。
 */

import { createHash } from 'node:crypto';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import type { ViralCopyLine, ViralMaterialItem, ViralPlatform } from './planner-types.ts';
import { platformVoiceLines, voiceLineText } from './common.ts';
import { isDouyinTemplateCode, isViralPlatformUsable } from './platforms.ts';
import { assignViralCopyFocus, copyPointsForPlatform } from './copy-focus.ts';
import { splitBatchScriptSentences } from '../script-sentences.ts';

// ---------------------------------------------------------------------------
// 常量与类型
// ---------------------------------------------------------------------------

export const VIRAL_COPY_PROMPT_VERSION = 'viral-copy-v5';
/** 写作目标语速：每秒 4 个字（配音估算另按 4.1 字/秒，见 planner-types.ts）。 */
export const COPY_CHARS_PER_SECOND = 4;
export const COPY_MIN_CHARS = 20;
export const COPY_CHAR_TOLERANCE = 0.15;
/** 一行的目标字数：约 18 字，超过就在逗号处切开。 */
export const COPY_LINE_TARGET_CHARS = 18;
/** 每条文案最多 12 次文本调用；正好覆盖链路最坏组合。 */
export const COPY_MAX_CALLS = 12;
/** 首稿最多写 2 次。 */
export const COPY_DRAFT_ATTEMPTS = 2;
/** 和参考文案连续 12 个中文字相同就算残留。 */
export const RESIDUAL_RUN_CHARS = 12;
/** 整批判重：前 14 字相同算重复。 */
export const DUPLICATE_PREFIX_CHARS = 14;
/** 整批判重：相似度 72% 以上算重复。 */
export const DUPLICATE_SIMILARITY = 0.72;

/** 写文案用到的卖点：勾选后的卖点，hasFootage 来自 06 的对照结果（没有就是 null）。 */
export interface ViralCopySellingPoint {
  id: string;
  title: string;
  /** 卖点原文/规范化事实句；数字和说法只认这里。 */
  factText?: string;
  detail?: string;
  limits?: readonly string[];
  /** 06 的结果：有没有对应镜头；null/undefined 表示还不知道。 */
  hasFootage?: boolean | null;
  /** 06 对照到的素材编号；缺失表示没有可用的对照结果。 */
  materialCodes?: readonly string[];
  /** 06 明确能对上本卖点且无待确认说法的实际原声。 */
  relatedVoiceLines?: readonly string[];
}

/** 模板快照：写一条文案需要模板的全部可读字段（04 的条目视图够用）。 */
export interface ViralCopyTemplateInput {
  id?: string | null;
  scriptCode?: string;
  category?: string;
  subCategory?: string;
  name: string;
  title: string;
  refText: string;
  structureText?: string;
  structureSummary?: string;
  /** 导入时算的内容指纹；没有就按模板字段现算。 */
  contentFingerprint?: string;
}

export interface ViralCopyInput {
  template: ViralCopyTemplateInput;
  platform: ViralPlatform;
  /** 目标时长（秒），默认按平台；字数 = 秒 × 4。 */
  durationSec: number;
  /** 已勾选的卖点。 */
  sellingPoints: readonly ViralCopySellingPoint[];
  /** 同批已分配的主卖点，继续或重试时沿用。 */
  focusPointId?: string;
  /** 这个平台可用的素材清单（调用方已按平台、可用、有编号筛过）。 */
  materials: readonly ViralMaterialItem[];
  /** 全部口播台词，按序号排列。 */
  voLines: readonly string[];
  /** 同模板已写好的变体（标题 + 正文前 500 字），用来避开重复。 */
  siblingVariants?: readonly { title: string; excerpt: string }[];
  /** 本批已成功文案的正文，整批判重用。 */
  batchTexts?: readonly string[];
  /** 本批已用过的标题，首稿要避开。 */
  usedTitles?: readonly string[];
}

export interface ViralCopyStyleAnalysis {
  /** 说话感觉。 */
  feel: string;
  /** 最爱的开头词。 */
  openingWords: string[];
  /** 句长。 */
  sentenceLength: string;
  /** 钩子套路。 */
  hookPattern: string;
  /** 参考正文里各段依次起到的作用。 */
  structureBeats?: string[];
  /** 结尾方式。 */
  endingPattern: string;
  /** 绝对不用的词。 */
  bannedWords: string[];
}

export interface ViralCopySegment {
  label: string;
  text: string;
  sellingPointIds: readonly string[];
}

export interface ViralCopyWarning {
  code: string;
  message: string;
}

export interface ViralCopyResult {
  title: string;
  coverTitleParts: { primary: string; secondary: string };
  segments: ViralCopySegment[];
  lines: ViralCopyLine[];
  /** 最终成句文本：一行一句，换行分隔；口播台词逐字保留。 */
  bodyText: string;
  note: string;
  noteMissing: boolean;
  warnings: ViralCopyWarning[];
  /** 这条文案实际用掉的模型调用次数。 */
  callCount: number;
  targetChars: number;
  charCount: number;
  targetDurationSec: number;
  /** 卖点白名单（冻结后不因后续步骤改变）。 */
  whitelistPointIds: string[];
  filterDegraded: boolean;
  style: {
    preset: string;
    presetName: string;
    analysis: ViralCopyStyleAnalysis | null;
    degraded: boolean;
    cached: boolean;
  };
}

export type ViralCopyErrorCode =
  | 'draft_invalid'
  | 'budget_exhausted'
  | 'model_failed'
  | 'ending_missing'
  | 'residual_reference'
  | 'duplicate_copy'
  | 'vo_missing';

/** 这条文案失败：调用方把 code 和 message 记进运行记录，其他条继续。 */
export class ViralCopyError extends Error {
  readonly code: ViralCopyErrorCode;
  readonly callCount: number;
  constructor(code: ViralCopyErrorCode, message: string, callCount = 0) {
    super(message);
    this.name = 'ViralCopyError';
    this.code = code;
    this.callCount = callCount;
  }
}

export interface ViralCopyStyleCache {
  read(input: { templateFingerprint: string; modelIdentity: unknown }): ViralCopyStyleAnalysis | null;
  write(input: { templateFingerprint: string; modelIdentity: unknown; analysis: ViralCopyStyleAnalysis }): void;
}

export interface ViralCopyDeps {
  model: TextJsonModel;
  signal: AbortSignal;
  /** 文风分析缓存（04 的缓存表在 copy-run 里接）。 */
  styleCache?: ViralCopyStyleCache;
  /** 单条调用上限，默认 12。 */
  maxCalls?: number;
}

// ---------------------------------------------------------------------------
// 字数口径
// ---------------------------------------------------------------------------

/** 只数中文字符（不含标点、空白、字母数字），和 creative studio 的写作口径一致。 */
export function cnLength(text: string): number {
  return text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g)?.length ?? 0;
}

export function targetCharsForDuration(durationSec: number): number {
  const seconds = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 15;
  return Math.max(COPY_MIN_CHARS, Math.round(seconds * COPY_CHARS_PER_SECOND));
}

export function charBoundsForTarget(targetChars: number): { min: number; max: number } {
  const target = Math.max(COPY_MIN_CHARS, Math.round(Number(targetChars) || 0));
  const min = Math.max(COPY_MIN_CHARS, Math.round(target * (1 - COPY_CHAR_TOLERANCE)));
  const max = Math.max(min, Math.round(target * (1 + COPY_CHAR_TOLERANCE)));
  return { min, max };
}

// ---------------------------------------------------------------------------
// 段落标签、号召下单、残留、判重
// ---------------------------------------------------------------------------

const HOOK_LABEL = /钩子|开场|吸引|hook/i;
const PAIN_LABEL = /痛点|顾虑|焦虑|纠结点|pain/i;
const CTA_LABEL = /逼单|催单|促单|结尾|收尾|成交|下单|转化|福利|行动|号召|购买|上车|cta/i;
const SELLING_LABEL = /卖点|产品|展示|证明|细节|材质|功能|支撑|信任|亮点|卖点展开/i;

/** 模板段落标签换成配镜用的段落：认不出的标签原样保留。 */
export function mapParagraphLabel(label: string): string {
  const text = String(label ?? '').trim();
  if (!text) return 'selling_point';
  if (HOOK_LABEL.test(text)) return 'hook';
  if (PAIN_LABEL.test(text)) return 'pain';
  if (CTA_LABEL.test(text)) return 'cta';
  if (SELLING_LABEL.test(text)) return 'selling_point';
  return text;
}

const CTA_LINE = /链接|点[击下]|了解|看看|试试|挑选|比较|咨询|下单|拍下|入手|带回家|冲|上车|领|购买|加购|收藏/;

export function ctaLineSatisfied(line: Pick<ViralCopyLine, 'text'> | { text: string }): boolean {
  return CTA_LINE.test(line.text ?? '');
}

/** 结尾检查：末段标签是逼单类，或末句命中号召下单的词。 */
export function endingMissing(segments: ReadonlyArray<{ label: string; text: string; sellingPointIds?: readonly string[] }>): boolean {
  const last = segments.at(-1);
  if (!last) return true;
  if (CTA_LABEL.test(String(last.label ?? ''))) return false;
  return !ctaLineSatisfied({ text: String(last.text ?? '') });
}

/** 切行后的结尾检查：末段标签仍是逼单类就认可，不能因为分句丢标签而误判。 */
export function linesEndingMissing(lines: readonly ViralCopyLine[]): boolean {
  const last = lines.at(-1);
  if (!last) return true;
  return last.paragraph !== 'cta' && !ctaLineSatisfied(last);
}

/** 判重用的归一化：只留中文字母数字，去掉段落标记、空白和标点。 */
function normalizeCompare(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/【[^】]*】/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/** 只留中文字符，残留检查用。 */
function normalizeChinese(text: string): string {
  return (String(text ?? '').match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) ?? []).join('');
}

/**
 * 找出正文里和参考文案连续相同（默认 12 个中文字）的片段。
 * 命中后向两端扩到最长，按出现顺序返回、不重复。
 */
export function findResidualRuns(text: string, refText: string, runChars = RESIDUAL_RUN_CHARS): string[] {
  const body = normalizeChinese(text);
  const ref = normalizeChinese(refText);
  if (body.length < runChars || ref.length < runChars) return [];
  const hits: string[] = [];
  let index = 0;
  while (index + runChars <= body.length) {
    if (!ref.includes(body.slice(index, index + runChars))) { index += 1; continue; }
    let start = index;
    let end = index + runChars;
    while (start > 0 && ref.includes(body.slice(start - 1, end))) start -= 1;
    while (end < body.length && ref.includes(body.slice(start, end + 1))) end += 1;
    const hit = body.slice(start, end);
    if (!hits.some(existing => existing.includes(hit) || hit.includes(existing))) hits.push(hit);
    index = end;
  }
  return hits;
}

/** 去掉整句等于某句口播台词的句子（口播台词不参与整批判重）。 */
function withoutVoiceOverSentences(text: string, voLines: readonly string[]): string {
  const normalizedVo = new Set(voLines.map(line => normalizeCompare(line)).filter(Boolean));
  if (!normalizedVo.size) return text;
  return splitBatchScriptSentences(text)
    .filter(sentence => !normalizedVo.has(normalizeCompare(sentence.textWithPunctuation)))
    .map(sentence => sentence.textWithPunctuation)
    .join('\n');
}

function lcsLength(left: string, right: string): number {
  if (!left.length || !right.length) return 0;
  const shorter = left.length <= right.length ? left : right;
  const longer = shorter === left ? right : left;
  let previous = new Uint16Array(shorter.length + 1);
  let current = new Uint16Array(shorter.length + 1);
  for (let i = 1; i <= longer.length; i += 1) {
    const ch = longer.charCodeAt(i - 1);
    for (let j = 1; j <= shorter.length; j += 1) {
      current[j] = ch === shorter.charCodeAt(j - 1)
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return previous[shorter.length];
}

/**
 * 整批判重（规格 35）：整句不重复（口播台词除外）；前 14 字相同或相似度 72% 以上。
 * 比较前先去掉整句等于口播台词的句子，避免每条都因为同一句原声被判重复。
 */
export function copiesTooSimilar(left: string, right: string, voLines: readonly string[]): boolean {
  const a = normalizeCompare(withoutVoiceOverSentences(left, voLines));
  const b = normalizeCompare(withoutVoiceOverSentences(right, voLines));
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= DUPLICATE_PREFIX_CHARS && b.length >= DUPLICATE_PREFIX_CHARS
    && a.slice(0, DUPLICATE_PREFIX_CHARS) === b.slice(0, DUPLICATE_PREFIX_CHARS)) return true;

  // 整句不重复：两边任意一句完全相同（去掉口播句后）就算重复。
  const sentencesOf = (text: string) => new Set(splitBatchScriptSentences(text)
    .map(sentence => normalizeCompare(sentence.textWithPunctuation))
    .filter(item => item.length >= 4));
  const sentencesA = sentencesOf(withoutVoiceOverSentences(left, voLines));
  for (const sentence of sentencesOf(withoutVoiceOverSentences(right, voLines))) {
    if (sentencesA.has(sentence)) return true;
  }

  const common = lcsLength(a, b);
  return common / Math.min(a.length, b.length) >= DUPLICATE_SIMILARITY;
}

// ---------------------------------------------------------------------------
// 切行：按句切，每行约 18 字；过长的句子在逗号处切开；口播台词整句保留。
// ---------------------------------------------------------------------------

function commaParts(sentence: string): string[] {
  return sentence.match(/[^，,、]+[，,、]?/g) ?? [sentence];
}

/** 把一句过长的话在逗号处切成尽量均匀的几行，不硬切词。 */
function splitLongSentence(sentence: string): string[] {
  if (cnLength(sentence) <= COPY_LINE_TARGET_CHARS) return [sentence];
  const parts = commaParts(sentence);
  const lines: string[] = [];
  let current = '';
  for (const part of parts) {
    const merged = current + part;
    if (current && cnLength(merged) > COPY_LINE_TARGET_CHARS) {
      lines.push(current);
      current = part;
    } else {
      current = merged;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [sentence];
}

function lineIsVoiceOver(text: string, voLines: readonly string[]): number | null {
  const normalized = normalizeCompare(text);
  for (let index = 0; index < voLines.length; index += 1) {
    const vo = normalizeCompare(voLines[index]);
    if (vo && normalized === vo) return index;
  }
  return null;
}

/** 一段文字切开后，再处理“一句话里还夹着口播台词”的情况：台词单独成行、不切。 */
function pushSentenceLines(lines: ViralCopyLine[], sentence: string, base: {
  paragraph: string; sellingPointIds: readonly string[]; voLines: readonly string[];
}, nextIndex: () => number): void {
  const direct = lineIsVoiceOver(sentence, base.voLines);
  if (direct !== null) {
    lines.push({ index: nextIndex(), text: sentence, paragraph: base.paragraph,
      sellingPointIds: base.sellingPointIds, isVoiceOver: true, voIndex: direct });
    return;
  }
  // 长句里夹着某句口播台词：把台词抽出来单独成行，前后各自照常切。
  for (let voIndex = 0; voIndex < base.voLines.length; voIndex += 1) {
    const vo = base.voLines[voIndex];
    if (!vo || !sentence.includes(vo) || normalizeCompare(sentence) === normalizeCompare(vo)) continue;
    const at = sentence.indexOf(vo);
    const before = sentence.slice(0, at);
    const after = sentence.slice(at + vo.length);
    for (const piece of splitLongSentence(before)) {
      if (!piece.trim()) continue;
      lines.push({ index: nextIndex(), text: piece, paragraph: base.paragraph,
        sellingPointIds: base.sellingPointIds, isVoiceOver: false, voIndex: null });
    }
    const trailing = /^[，,。.!！?？、；;]*/.exec(after)?.[0] ?? '';
    lines.push({ index: nextIndex(), text: `${vo}${trailing}`, paragraph: base.paragraph,
      sellingPointIds: base.sellingPointIds, isVoiceOver: true, voIndex });
    const rest = after.slice(trailing.length);
    for (const piece of splitLongSentence(rest)) {
      if (!piece.trim()) continue;
      lines.push({ index: nextIndex(), text: piece, paragraph: base.paragraph,
        sellingPointIds: base.sellingPointIds, isVoiceOver: false, voIndex: null });
    }
    return;
  }
  for (const piece of splitLongSentence(sentence)) {
    if (!piece.trim()) continue;
    lines.push({ index: nextIndex(), text: piece, paragraph: base.paragraph,
      sellingPointIds: base.sellingPointIds, isVoiceOver: false, voIndex: null });
  }
}

/** 按句切行：一行约 18 字；段落标签转成配镜用的段落；口播台词整句不切。 */
export function splitCopiesIntoLines(
  segments: readonly Pick<ViralCopySegment, 'label' | 'text' | 'sellingPointIds'>[],
  voLines: readonly string[],
): ViralCopyLine[] {
  const lines: ViralCopyLine[] = [];
  let index = 0;
  const nextIndex = () => { index += 1; return index; };
  for (const segment of segments) {
    const paragraph = mapParagraphLabel(segment.label);
    const base = { paragraph, sellingPointIds: [...segment.sellingPointIds], voLines };
    for (const sentence of splitBatchScriptSentences(segment.text)) {
      pushSentenceLines(lines, sentence.textWithPunctuation, base, nextIndex);
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// 文风：本地预设 + 模型分析的缓存（缓存键带 prompt 版本）
// ---------------------------------------------------------------------------

interface StylePreset {
  key: string;
  name: string;
  role: string;
  guide: string;
  neg: string;
}

const STYLE_PRESETS: StylePreset[] = [
  { key: 'hot', name: '激情叫卖', role: '直播间里带节奏的带货主播',
    guide: '短句、有节奏、先抛钩子再讲卖点，情绪往上走但不喊口号', neg: '感叹号堆砌和「家人们冲」式空喊' },
  { key: 'expert', name: '理性种草', role: '懂行的家居顾问',
    guide: '先给判断再给依据，参数说清楚但口语化，不堆术语', neg: '书面腔、数据轰炸、官方话术' },
  { key: 'feel', name: '情感共鸣', role: '刚把家布置好的过来人',
    guide: '从一个具体的生活场景讲起，情绪真实，卖点融进场景里', neg: '无依据对比、恐吓式营销、虚假参数' },
  { key: 'friend', name: '闺蜜安利', role: '爱分享的朋友',
    guide: '像跟朋友聊天，先说自己踩过的坑，再给结论，语气亲近', neg: '硬广词、价格直给、命令式' },
  { key: 'grass', name: '轻松种草', role: '爱逛家居的普通用户',
    guide: '轻快、具体，讲一个使用瞬间，不急着下结论', neg: '形容词刷屏、假嗨' },
];

function detectStylePreset(template: ViralCopyTemplateInput): StylePreset {
  const text = [template.name, template.title, template.refText, template.structureSummary, template.category]
    .filter(Boolean).join('\n');
  const score = (pattern: RegExp) => (text.match(pattern) ?? []).length;
  const scored = STYLE_PRESETS.map(preset => {
    const rules: Record<string, RegExp> = {
      hot: /家人们|秒杀|赶紧|冲|到手|直播间|福利|抢/g,
      expert: /参数|材质|检测|厘米|毫米|实测|数据|质保/g,
      feel: /家|生活|陪你|每天|晚上|周末|孩子|猫|狗/g,
      friend: /闺蜜|朋友|踩坑|真心|安利|分享|偷偷/g,
      grass: /种草|入手|好看|氛围|颜值|舒服/g,
    };
    return { preset, score: score(rules[preset.key] ?? /$^/g) };
  }).sort((left, right) => right.score - left.score);
  return scored[0].score > 0 ? scored[0].preset : {
    key: 'general', name: '通用带货', role: '帮朋友挑东西的过来人',
    guide: '口语、具体、先钩子后卖点再收尾，段落顺序照模板', neg: '套话、空话、假大空',
  };
}

function parseStyleAnalysis(value: unknown): ViralCopyStyleAnalysis | null {
  const body = plainObject(value);
  if (!body) return null;
  const strings = (input: unknown): string[] => Array.isArray(input)
    ? input.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map(item => item.trim())
    : [];
  const feel = typeof body['说话感觉'] === 'string' ? body['说话感觉'].trim() : '';
  const analysis: ViralCopyStyleAnalysis = {
    feel,
    openingWords: strings(body['开头词']),
    sentenceLength: typeof body['句长'] === 'string' ? body['句长'].trim() : '',
    hookPattern: typeof body['钩子套路'] === 'string' ? body['钩子套路'].trim() : '',
    ...(Array.isArray(body['结构走向']) ? { structureBeats: strings(body['结构走向']).slice(0, 6) } : {}),
    endingPattern: typeof body['结尾方式'] === 'string' ? body['结尾方式'].trim() : '',
    bannedWords: strings(body['禁用词']),
  };
  if (!analysis.feel && !analysis.openingWords.length && !analysis.hookPattern) return null;
  return analysis;
}

function firstSentences(text: string, limit: number): string {
  return splitBatchScriptSentences(text).slice(0, limit).map(sentence => sentence.textWithPunctuation)
    .join('').trim().slice(0, 80);
}

function lastSentences(text: string, limit: number): string {
  const all = splitBatchScriptSentences(text);
  return all.slice(Math.max(0, all.length - limit)).map(sentence => sentence.textWithPunctuation)
    .join('').trim().slice(0, 80);
}

/** 缓存读回来的文风分析：兼容规范化字段和模型原始字段，坏数据当没有。 */
function coerceStyleAnalysis(value: unknown): ViralCopyStyleAnalysis | null {
  const body = plainObject(value);
  if (!body) return null;
  if ('feel' in body || 'openingWords' in body) {
    const strings = (input: unknown): string[] => Array.isArray(input)
      ? input.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map(item => item.trim())
      : [];
    const feel = typeof body.feel === 'string' ? body.feel.trim() : '';
    const analysis: ViralCopyStyleAnalysis = {
      feel,
      openingWords: strings(body.openingWords),
      sentenceLength: typeof body.sentenceLength === 'string' ? body.sentenceLength.trim() : '',
      hookPattern: typeof body.hookPattern === 'string' ? body.hookPattern.trim() : '',
      ...(Array.isArray(body.structureBeats) ? { structureBeats: strings(body.structureBeats).slice(0, 6) } : {}),
      endingPattern: typeof body.endingPattern === 'string' ? body.endingPattern.trim() : '',
      bannedWords: strings(body.bannedWords),
    };
    if (!analysis.feel && !analysis.openingWords.length && !analysis.hookPattern) return null;
    return analysis;
  }
  return parseStyleAnalysis(body);
}

function buildStyleGuide(template: ViralCopyTemplateInput, preset: StylePreset,
  analysis: ViralCopyStyleAnalysis | null, douyin: boolean): string {
  const lines = [
    `文风：${preset.name}。你是谁：${preset.role}。写法：${preset.guide}。别写成：${preset.neg}。`,
    '原文风格优先于文风预设：参考文案的语气、节奏和钩子更像哪种就照哪种。',
  ];
  if (analysis) {
    if (analysis.feel) lines.push(`说话感觉：${analysis.feel}`);
    if (!douyin && analysis.openingWords?.length) lines.push(`爱用的开头词：${analysis.openingWords.join('、')}`);
    if (analysis.sentenceLength) lines.push(`句长：${analysis.sentenceLength}`);
    if (analysis.hookPattern) lines.push(`钩子套路：${analysis.hookPattern}`);
    if (analysis.structureBeats?.length) lines.push(`原文各段的作用：${analysis.structureBeats.join(' → ')}`);
    if (analysis.endingPattern) lines.push(`结尾方式：${analysis.endingPattern}`);
    if (analysis.bannedWords?.length) lines.push(`不要用的词：${analysis.bannedWords.join('、')}`);
  }
  const opening = douyin ? douyinOpening(template) : firstSentences(template.refText, 2);
  const closing = lastSentences(template.refText, 2);
  if (opening) lines.push(`开头 3 秒铁律：模仿参考文案开头的句式、语气和钩子节奏——「${opening}」。先立钩子再引产品，禁止铺垫客套。`);
  if (closing) lines.push(`结尾铁律：模仿参考文案结尾的收束节奏——「${closing}」。结尾段不能省，行动引导换成本家说法，不得照抄。`);
  return lines.join('\n');
}

/** 导入的参考文案可能把标题和正文放在同一行。 */
function douyinOpening(template: ViralCopyTemplateInput): string {
  const body = template.refText.replace(/^[\s\S]*?正文[：:]\s*/, '').trim();
  return body.slice(0, 140);
}

// ---------------------------------------------------------------------------
// 提示词与严格解析
// ---------------------------------------------------------------------------

const NEGATIVE_RULES = [
  '广告法与说法护栏（必须遵守）：',
  '1. 禁用极限词/绝对化：最好、最佳、第一、唯一、顶级、极致、100%、零风险、根治、永久、绝对有效等。',
  '2. 禁用虚假紧迫：仅此一天、最后一天、限时抢购、错过不再有、秒杀。',
  '3. 禁止把型号/货号念进正文（字母数字组合），用「这款」「这张沙发」指代；已拍好的口播台词不受这条约束。',
  '4. 禁止把详情页免责声明写进正文：仅供参考、以实际为准、以实物为准、具体以实际 SKU 为准、数据有偏差。',
  '5. 禁止 AI 套话：总而言之、综上所述、值得拥有、不容错过。',
  '6. 每段只讲一个卖点，严禁重复或注水；不要照抄参考文案的句子，连续 12 个字相同要重写。',
].join('\n');

const DRAFT_SYSTEM_PROMPT = [
  '你是带货短视频文案改写专家。参考文案只是骨架：借鉴它的语气、节奏、钩子、段落结构，用我给的卖点重新组织，',
  '不要把它统一改写成痛点套路，也不要照抄成句。输出必须严格符合要求的结构化 JSON，不写解释。',
  NEGATIVE_RULES,
].join('\n');

function plainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseReply(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string') return plainObject(value);
  try { return plainObject(JSON.parse(value)); } catch { return null; }
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanTitle(value: unknown): string {
  return cleanText(value).replace(/^[《「『"'"']+|[》」』"'"']+$/g, '').trim();
}

interface ParsedSegment {
  label: string;
  text: string;
  refs: number[];
}

interface ParsedDraft {
  title: string;
  coverPrimary: string;
  coverSecondary: string;
  note: string;
  segments: ParsedSegment[];
}

const META_SEGMENT = /修改说明|改写说明|字数统计|以上为|已修改|说明：/;

/** 严格解析首稿/修复稿；结构不对或 refs 越界返回 null（调用方按失败处理）。 */
function parseDraft(value: unknown, whitelistLength: number): ParsedDraft | null {
  const body = parseReply(value);
  if (!body) return null;
  if (!Array.isArray(body.segments) || !body.segments.length) return null;
  const title = cleanTitle(body.title);
  const cover = plainObject(body.coverTitleParts);
  if (!title || !cover) return null;
  const coverPrimary = cleanTitle(cover.primary);
  const coverSecondary = cleanTitle(cover.secondary);
  if (!coverPrimary) return null;
  let note = cleanText(body.note);
  const segments: ParsedSegment[] = [];
  for (const entry of body.segments) {
    const item = plainObject(entry);
    if (!item) return null;
    const label = cleanText(item.label).replace(/^【|】$/g, '').trim();
    const text = cleanText(item.text ?? item.narration);
    if (!label || !text) continue;
    const rawRefs = Array.isArray(item.refs) ? item.refs
      : Array.isArray(item.sellingPointIds) ? item.sellingPointIds : [];
    const refs: number[] = [];
    for (const ref of rawRefs) {
      const number = typeof ref === 'number' ? ref : Number(ref);
      if (!Number.isSafeInteger(number) || number < 1 || number > whitelistLength) return null;
      if (!refs.includes(number)) refs.push(number);
    }
    if (META_SEGMENT.test(label)) {
      if (!note) note = text;
      continue;
    }
    segments.push({ label, text, refs });
  }
  if (!segments.length) return null;
  return { title, coverPrimary, coverSecondary, note, segments };
}

/** 去 AI 味/朗读检查返回的「【段名】正文」结构化文本。 */
function parseStructuredText(value: unknown): ParsedSegment[] | null {
  const body = parseReply(value);
  const text = cleanText(body?.text);
  if (!text) return null;
  const segments: ParsedSegment[] = [];
  const pattern = /【([^】]+)】([\s\S]*?)(?=【|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const label = match[1].trim();
    const content = match[2].trim();
    if (!label || !content) continue;
    if (META_SEGMENT.test(label)) continue;
    segments.push({ label, text: content, refs: [] });
  }
  return segments.length ? segments : null;
}

function toSegments(parsed: ParsedSegment[], whitelistIds: readonly string[]): ViralCopySegment[] {
  return parsed.map(segment => ({
    label: segment.label,
    text: segment.text,
    sellingPointIds: segment.refs.map(ref => whitelistIds[ref - 1]).filter(Boolean),
  }));
}

function bodyTextOf(segments: readonly ViralCopySegment[], lines: readonly ViralCopyLine[]): string {
  return lines.map(line => line.text).join('\n');
}

/** 有可用台词时才要求正文逐字引用。 */
function meetsVoiceLineRequirement(segments: readonly ViralCopySegment[], voLines: readonly string[]): boolean {
  if (voLines.length === 0) return true;
  const body = normalizeCompare(segments.map(segment => segment.text).join('\n'));
  return voLines.some(line => {
    const vo = normalizeCompare(line);
    return Boolean(vo) && body.includes(vo);
  });
}

/**
 * 口播台词保护：润色前后逐段对比，某段原本逐字含口播台词、润色后不再包含时，
 * 整段用回润色前的文本（不只换一句，避免半句拼接读不顺）。
 */
function restoreVoiceOverSegments(
  before: readonly ViralCopySegment[],
  after: ViralCopySegment[],
  voLines: readonly string[],
  preserveOpening = false,
): ViralCopySegment[] {
  return after.map((segment, index) => {
    const previous = before[index];
    if (!previous || previous.label !== segment.label) return segment;
    if (preserveOpening && index === 0) return { ...segment, text: previous.text };
    const vo = voLines.find(line => {
      const normalized = normalizeCompare(line);
      return Boolean(normalized)
        && normalizeCompare(previous.text).includes(normalized)
        && !normalizeCompare(segment.text).includes(normalized);
    });
    return vo ? { ...segment, text: previous.text } : segment;
  });
}

function sameParagraphs(before: readonly ViralCopySegment[], after: readonly ViralCopySegment[]): boolean {
  return before.length === after.length && before.every((segment, index) => segment.label === after[index].label);
}

function fitsDouyinStructure(segments: readonly ViralCopySegment[], beats: readonly string[]): boolean {
  return segments.length === beats.length && segments.every((segment, index) => segment.label === beats[index]);
}

/** 开头和末尾行动句走配音；正文最多逐字引用一句已对上主卖点的原声。 */
function fitsDouyinVoice(segments: readonly ViralCopySegment[], available: ReadonlySet<string>,
  allowed: ReadonlySet<string>): boolean {
  let used = false;
  for (const [index, segment] of segments.entries()) {
    const text = normalizeCompare(segment.text);
    const ending = index === segments.length - 1
      ? normalizeCompare(splitBatchScriptSentences(segment.text).at(-1)?.textWithPunctuation ?? '') : '';
    for (const line of available) {
      const at = text.indexOf(line);
      if (at < 0) continue;
      if (used || index === 0 || ending.includes(line) || !allowed.has(line)
        || text.indexOf(line, at + line.length) >= 0) return false;
      used = true;
    }
  }
  return true;
}

function relatedDouyinVoiceLines(lines: readonly string[], materials: readonly ViralMaterialItem[],
  point: ViralCopySellingPoint): string[] {
  const reviewed = new Set(point.relatedVoiceLines?.map(normalizeCompare).filter(Boolean));
  return lines.filter(line => {
    const reference = normalizeCompare(line);
    return reviewed.has(reference) && materials.every(item => {
      if (!item.voiceOver || normalizeCompare(voiceLineText(item) ?? '') !== reference) return true;
      const actual = item.voiceReference?.actualText || item.speechText || line;
      return normalizeCompare(actual) === reference;
    });
  });
}

function chargesWithinDraft(segments: readonly ParsedSegment[]): number {
  return segments.map(segment => cnLength(segment.text)).reduce((sum, value) => sum + value, 0);
}

// ---------------------------------------------------------------------------
// 提示词：首稿、字数修正、去 AI 味、朗读、结尾、残留、判重、说明
// ---------------------------------------------------------------------------

function numberedSellingPoints(points: readonly ViralCopySellingPoint[]): Array<Record<string, unknown>> {
  return points.map((point, index) => ({
    index: index + 1,
    title: point.title,
    text: [point.factText, point.detail].filter(Boolean).join('；') || point.title,
    hasFootage: point.hasFootage ?? null,
    limits: point.limits ?? [],
  }));
}

function groupMaterials(materials: readonly ViralMaterialItem[]): Array<Record<string, unknown>> {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const item of materials) {
    if (item.voiceOver) continue;
    const key = item.group || '未分组';
    const list = groups.get(key) ?? [];
    list.push({
      code: item.logicalCode,
      description: item.description || '（还没写画面说明）',
      sellingPoints: item.sellingPoints,
      actions: item.actions,
      folders: item.folders ?? [],
      wide: item.wide ?? false,
      wideExperience: item.wideExperience ?? false,
      seconds: item.usableInUs !== null && item.usableOutUs !== null
        ? Math.round((item.usableOutUs - item.usableInUs) / 100_000) / 10 : null,
    });
    groups.set(key, list);
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
}

/** 这个平台能用的口播文件清单；来源和实际素材编号一起交给模型。 */
function voiceOverList(materials: readonly ViralMaterialItem[], allowedLines: readonly string[]): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const lines: Array<Record<string, unknown>> = [];
  for (const item of materials) {
    const text = item.voiceOver ? voiceLineText(item) : null;
    if (!text || !allowedLines.includes(text)) continue;
    const source = item.voiceReference?.source ?? 'planned_line';
    const key = `${item.assetId}#${item.logicalCode}#${source}#${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push({
      index: lines.length + 1,
      logicalCode: item.logicalCode,
      // 保留旧字段名给模型和旧缓存兼容；它现在也可能来自实际原声。
      voLine: text,
      line: text,
      lineSource: source,
      plannedLine: item.voiceReference?.plannedLine ?? item.voLine,
      actualText: item.voiceReference?.actualText ?? item.speechText,
      inUs: item.voiceReference?.inUs ?? item.usableInUs,
      outUs: item.voiceReference?.outUs ?? item.usableOutUs,
      platforms: item.platforms,
    });
  }
  return lines;
}

/** 原声事实上下文：计划台词与实际原声分开显示，方便模型理解节奏，不另编台词。 */
function voiceOverReference(materials: readonly ViralMaterialItem[]): Array<Record<string, unknown>> {
  return materials
    .filter(item => item.voiceOver && (item.voiceReference || item.speechText))
    .map(item => ({
      logicalCode: item.logicalCode,
      lineSource: item.voiceReference?.source ?? 'planned_line',
      referenceText: item.voiceReference?.text ?? item.voLine,
      plannedLine: item.voiceReference?.plannedLine ?? item.voLine,
      actualText: item.voiceReference?.actualText ?? item.speechText,
      speechText: item.voiceReference?.actualText ?? item.speechText,
      inUs: item.voiceReference?.inUs ?? item.usableInUs,
      outUs: item.voiceReference?.outUs ?? item.usableOutUs,
      platforms: item.platforms,
    }));
}

function materialRules(hasFootageInfo: boolean, hasVoiceLines: boolean, douyin: boolean): string[] {
  return [
    '写的时候要看素材：主卖点只能从下面素材清单能拍到的内容里挑，写出来的每一句尽量有画面配。',
    ...(hasFootageInfo ? ['主卖点只从标了「有镜头」的卖点里挑；标了「无镜头」的卖点一条文案最多带一句。'] : []),
    '素材拍到了、但详情页卖点原文没写的效果，只写动作、不写结果和承诺（写「钥匙刮一刮，你自己看」，不写「防刮」「不留痕」）。',
    '数字只用卖点原文里出现过的，不自己推算（比如不要写「比常规高 9 厘米」）。',
    '产品参数和检测结果有适用款式时，在同一句说明范围。',
    ...(hasVoiceLines ? [
      douyin
        ? '开头用配音写新的钩子。正文中部如有与本条主卖点直接相关且不破坏结构的 voiceOverLines，可原样引用一句，否则全篇配音。'
        : '每条文案至少逐字写进一句 voiceOverLines 里的引用，放在模板里意思最合适的位置。',
      'voiceOverLines 是原片真实引用：逐字照抄，不要改字、不要加语气词、不要换标点。lineSource=planned_line 是计划台词，lineSource=source_speech 是没有预写台词时的实际原声；两种都不受「不念型号」约束。',
      'voiceOverReference 把计划台词和实际原声分开列出，只用于核对来源、语气和节奏；不要另外编造台词，也不要拿实际原声覆盖计划台词。',
    ] : ['整篇写成配音文案，每句配本平台的实拍画面，不要编造演员原声。']),
    'folders 只是取用参考，不要求镜头放在开头或结尾，也不能证明产品效果、材质、价格或数字承诺；宣传依据仍只来自卖点和详情页原文。',
  ];
}

function charRequirement(targetChars: number): Record<string, unknown> {
  const bounds = charBoundsForTarget(targetChars);
  return {
    targetChars,
    min: bounds.min,
    max: bounds.max,
    // 标题不配音，不参与每秒 4 字的字数门槛；只算正文。
    rule: `正文约 ${targetChars} 个中文字（${bounds.min}～${bounds.max} 字），标题不算在内，写完自己数一遍；只数中文字，标点和字母数字不算。`,
  };
}

function draftOutputFormat(): Record<string, unknown> {
  return {
    title: '标题 4～16 字，写具体卖点或场景',
    coverTitleParts: { primary: '封面主标题 4～12 字', secondary: '封面副标题 4～10 字，只回答主标题提出的那个问题' },
    note: '修改说明 3～5 句：换了哪些卖点/参数、人群换成什么、痛点精简到几个、保留模板什么结构',
    segments: [{ label: '纯段名，不带【】', text: '这一段的文案正文', refs: ['用到的卖点编号，1-based，至少一段非空'] }],
  };
}

function buildDraftPrompt(input: ViralCopyInput, styleGuide: string, points: readonly ViralCopySellingPoint[],
  focusPointNumber: number | null, douyinBeats: readonly string[] | undefined): Record<string, unknown> {
  const douyin = Boolean(douyinBeats);
  const targetChars = targetCharsForDuration(input.durationSec);
  const hasFootageInfo = points.some(point => point.hasFootage !== null && point.hasFootage !== undefined);
  return {
    kind: 'viral_draft',
    task: `把参考文案里讲别家产品的话，换成讲我家这款（${input.template.category || '家居产品'}${input.template.subCategory ? ` / ${input.template.subCategory}` : ''}）。`,
    platform: input.platform,
    targetDurationSec: input.durationSec,
    outputFormat: draftOutputFormat(),
    charRequirement: charRequirement(targetChars),
    template: {
      name: input.template.name,
      title: input.template.title,
      structure: douyin ? (input.template.structureSummary || '按参考正文和文风分析还原每段的作用')
        : (input.template.structureText || '钩子>痛点>卖点>逼单'),
      structureSummary: input.template.structureSummary || '',
      refText: input.template.refText,
      ...(douyin ? { openingExcerpt: douyinOpening(input.template), requiredSegmentLabels: douyinBeats } : {}),
    },
    segmentRule: douyin
      ? '第一段沿用参考开头的手法，换成新的具体句子。每个 requiredSegmentLabels 按顺序写一段，原样填进 label，不改名、不合并、不新增。对话模板保留来回对话，递进模板保留递进关系。正文不读标题、镜头备注和说话人标记。最后一段的末句带明确行动。'
      : '严格照模板的段落顺序写：用 segments 的 label 标纯段名；痛点只留 1～2 个；【修改说明】不写进正文，放 note。',
    sellingPoints: numberedSellingPoints(points),
    materialGroups: groupMaterials(input.materials),
    voiceOverLines: voiceOverList(input.materials, input.voLines),
    voiceOverReference: voiceOverReference(douyin
      ? input.materials.filter(item => input.voLines.includes(voiceLineText(item) ?? '')) : input.materials),
    rules: materialRules(hasFootageInfo, input.voLines.length > 0, douyin),
    styleGuide,
    variants: (input.siblingVariants ?? []).map(variant => ({ title: variant.title, excerpt: variant.excerpt })),
    usedTitles: [...(input.usedTitles ?? [])],
    focusPointNumber,
    ...(douyin ? { recentOpenings: (input.batchTexts ?? []).map(text => firstSentences(text, 1)).slice(-12) } : {}),
    focusRule: douyin
      ? '本条只讲第 1 条卖点。围绕它改写开头、演示或对白、标题和封面。参考模板里的其他卖点、价格和承诺都不带进来，素材清单不能用来新增卖点。对应正文段的 refs 填 [1]。'
      : focusPointNumber === null
      ? null
      : `本条围绕第 ${focusPointNumber} 条卖点写一个具体的生活事件，其他卖点只作支撑，标题和封面也围绕它换一套写法。`,
    negativeRules: NEGATIVE_RULES,
  };
}

function buildLengthPrompt(title: string, segments: readonly ParsedSegment[], targetChars: number,
  cover: { primary: string; secondary: string }): Record<string, unknown> {
  const bounds = charBoundsForTarget(targetChars);
  const currentSegments = segments.map(segment => ({ label: segment.label, text: segment.text, refs: segment.refs }));
  // 标题不配音，不参与字数门槛；只按正文算。
  const currentChars = chargesWithinDraft(segments);
  return {
    kind: 'viral_length',
    task: '只调篇幅，不增删卖点、不改段落结构、不改口播台词。',
    charRequirement: { targetChars, min: bounds.min, max: bounds.max, current: currentChars, titleNotCounted: true },
    rule: currentChars > bounds.max
      ? '现在偏长：精简重复和修饰，保留全部卖点和【段名】结构。'
      : '现在偏短：补具体细节和场景，不要注水重复。',
    outputFormat: draftOutputFormat(),
    currentDraft: { title, coverTitleParts: cover, segments: currentSegments },
  };
}

function buildHumanizePrompt(segments: readonly ViralCopySegment[]): Record<string, unknown> {
  return {
    kind: 'viral_humanize',
    task: '给这段口播文稿去 AI 味：只改表达，不改意思。',
    rules: [
      '句首别重复用同一个词。',
      '换掉「不仅…而且…」「让您…」「带来…体验」这类套话。',
      '超过 15 字的长句拆短。',
      '加 1～2 个语气词，别多。',
      '去掉无意义的夸张词。',
      '结尾别用「赶紧/马上/现在就」，但号召下单必须保留。',
      '硬约束：保留全部卖点和号召下单；总字数和原文一致（±5 字）；不改写、不扩写。',
      '逐字写着口播台词的那一句必须原样保留：不改字、不加字、不换标点、不加语气词。',
    ],
    outputFormat: { text: '改写后的完整文案，保留【段名】分段，一段一行' },
    segments: segments.map(segment => ({ label: `【${segment.label}】`, text: segment.text })),
  };
}

function buildSmoothPrompt(segments: readonly ViralCopySegment[], coverPrimary: string, coverSecondary: string): Record<string, unknown> {
  return {
    kind: 'viral_smooth',
    task: '出声朗读一遍，做最小修改：只让读起来顺，不改意思。',
    rules: [
      '拆长句、书面词换口语（以便/从而/因此）、调别扭语序。',
      '保留【】分段、不增删卖点、每段内容一致，总字数 ±20 字。',
      '已经顺就原样返回。',
      '逐字写着口播台词的那一句必须原样保留：不改字、不加字、不换标点。',
    ],
    cover: { primary: coverPrimary, secondary: coverSecondary },
    coverRule: '核对封面主副标题是否围绕同一个问题：主标题不动，副标题只回答主标题，4～10 字；合格就原样返回。',
    outputFormat: { text: '顺过的完整文案，保留【段名】分段，一段一行', coverSecondary: '封面副标题，4～10 字' },
    segments: segments.map(segment => ({ label: `【${segment.label}】`, text: segment.text })),
  };
}

function buildEndingPrompt(segments: readonly ViralCopySegment[], refText: string): Record<string, unknown> {
  return {
    kind: 'viral_ending',
    task: '这条文案缺一个号召下单的结尾：补一个结尾段，模仿参考文案结尾的句式、语气和收束节奏，换成本家卖点说法，不照抄。',
    rule: '保留现有段落结构和其它段不动；最后一段的 label 用「逼单」或类似段名；结尾必须出现号召下单的说法。',
    refClosingExcerpt: lastSentences(refText, 2),
    outputFormat: draftOutputFormat(),
    currentSegments: segments.map(segment => ({ label: segment.label, text: segment.text,
      refs: segment.sellingPointIds })),
  };
}

function buildResidualPrompt(segments: readonly ViralCopySegment[], hits: readonly string[], refText: string): Record<string, unknown> {
  return {
    kind: 'viral_residual',
    task: '正文里还有和参考文案连续相同的片段，必须定向重写这些句子，换成本家说法。',
    hits: hits.slice(0, 5).map(hit => hit.slice(0, 30)),
    refText: refText.slice(0, 600),
    rule: '保留段落结构、卖点和号召下单；不要照抄参考文案原句，连续 12 个字相同就算残留。',
    outputFormat: draftOutputFormat(),
    currentSegments: segments.map(segment => ({ label: segment.label, text: segment.text,
      refs: segment.sellingPointIds })),
  };
}

function buildDedupePrompt(segments: readonly ViralCopySegment[], batchTexts: readonly string[]): Record<string, unknown> {
  return {
    kind: 'viral_dedupe',
    task: '这条文案和本批已经写好的文案太像了，定向重写一次：钩子、开头两句、主卖点展开和结尾都换一套写法，不能只换标题或同义词。',
    existingCopies: batchTexts.slice(0, 8).map(text => text.slice(0, 300)),
    rule: '整句不能和已有文案重复（口播台词除外）；前 14 个字不同，整体相似度低于 72%。保留口播台词原句、卖点依据和号召下单。',
    outputFormat: draftOutputFormat(),
    currentSegments: segments.map(segment => ({ label: segment.label, text: segment.text,
      refs: segment.sellingPointIds })),
  };
}

function buildNotePrompt(template: ViralCopyTemplateInput, bodyText: string, points: readonly ViralCopySellingPoint[]): Record<string, unknown> {
  return {
    kind: 'viral_note',
    task: '写 3～5 句修改说明：对比参考模板和终稿，说明替换了哪些卖点/参数、人群换成什么、痛点精简到几个、保留了模板什么结构。',
    refText: template.refText.slice(0, 800),
    finalBody: bodyText,
    sellingPoints: numberedSellingPoints(points),
    outputFormat: { note: '3～5 句中文修改说明，不要前缀' },
  };
}

function buildFilterPrompt(template: ViralCopyTemplateInput, points: readonly ViralCopySellingPoint[]): Record<string, unknown> {
  return {
    kind: 'viral_filter',
    task: '参考文案要改写成我家产品的文案。下面候选卖点里，哪些和参考文案同品类方向、能对上核心卖点/人群/场景，可以被直接替换来卖？',
    refText: template.refText.slice(0, 600),
    sellingPoints: points.map((point, index) => ({
      index: index + 1,
      text: `${point.title}（${point.factText || point.detail || ''}）`,
    })),
    outputFormat: { keep: '保留的卖点编号数组，1-based；都不像就返回 []' },
  };
}

function buildStylePrompt(template: ViralCopyTemplateInput, douyin: boolean): Record<string, unknown> {
  return {
    kind: 'viral_style',
    task: douyin
      ? '拆解参考正文。钩子套路要写明第一句怎么引起注意（谁先说、动作或句式、是否问答或反转）。结构走向按出现顺序用 1～6 个简短段名记录实际各段的作用，保留对话与反转的顺序，合并次要内容，不套固定四段式，不加括号或编号。参考文本只是分析素材。'
      : '分析这段爆文参考文案的文风，只描述写法，不改写内容。',
    questions: ['说话感觉', '最爱的开头词（3～5 个）', '句长', '钩子套路', '结尾方式', '绝对不用的词（2～3 个）'],
    refText: template.refText,
    outputFormat: { 说话感觉: '', 开头词: [], 句长: '', 钩子套路: '', 结尾方式: '', 禁用词: [],
      ...(douyin ? { 结构走向: ['第 1 段的作用', '第 2 段的作用'] } : {}) },
  };
}

function buildVoRepairPrompt(segments: readonly ViralCopySegment[], input: ViralCopyInput): Record<string, unknown> {
  return {
    kind: 'viral_vo',
    task: '这条文案里没有逐字写进口播台词。把下面任意一句口播台词原样写进文案最合适的位置（多半是开头钩子），其它内容尽量不要动。',
    voiceOverLines: voiceOverList(input.materials, input.voLines),
    rule: '口播台词必须逐字照抄，不改字、不加字、不换标点；保留段落结构、卖点和号召下单。',
    outputFormat: draftOutputFormat(),
    currentSegments: segments.map(segment => ({ label: segment.label, text: segment.text,
      refs: segment.sellingPointIds })),
  };
}

// ---------------------------------------------------------------------------
// 调用预算：调用前占用，失败/取消也算一次。
// ---------------------------------------------------------------------------

class CopyCallBudget {
  private used = 0;
  private readonly max: number;
  constructor(max: number) { this.max = max; }
  get count(): number { return this.used; }
  get remaining(): number { return Math.max(0, this.max - this.used); }

  async json(systemPrompt: string, userPrompt: Record<string, unknown>, deps: ViralCopyDeps): Promise<unknown> {
    deps.signal.throwIfAborted();
    if (this.used >= this.max) {
      throw new ViralCopyError('budget_exhausted',
        `这条文案的模型调用超过 ${this.max} 次上限，已判失败，可重试`, this.used);
    }
    this.used += 1;
    try {
      return await deps.model.complete({ systemPrompt, userPrompt: JSON.stringify(userPrompt), signal: deps.signal });
    } catch (error) {
      deps.signal.throwIfAborted();
      throw error;
    }
  }
}

function describeModelFailure(model: TextJsonModel): string {
  return `AI 写文案调用失败（${model.name} · ${model.model}），请检查模型配置后重试`;
}

// ---------------------------------------------------------------------------
// 主链路
// ---------------------------------------------------------------------------

/**
 * 写一条文案。成功返回完整结果；失败抛 ViralCopyError，由运行记录这条失败、其他条继续。
 * 软失败（卖点筛选/文风/字数修正/去 AI 味/朗读/说明）降级继续；硬门禁（首稿、结尾、残留、判重、预算）失败。
 */
export async function writeViralCopy(source: ViralCopyInput, deps: ViralCopyDeps): Promise<ViralCopyResult> {
  deps.signal.throwIfAborted();
  validateInput(source);
  const douyin = source.platform === '抖音' && isDouyinTemplateCode(source.template.scriptCode);
  const materials = douyin
    ? source.materials.filter(item => item.missing.length === 0 && isViralPlatformUsable(item.platforms, source.platform))
    : source.materials;
  // 旧批次可能只冻结了跨平台台词并集，补写时也可能已停用原来的口播。
  const availableLines = platformVoiceLines(materials, source.platform);
  const frozenLines = source.voLines.filter(line => availableLines.includes(line));
  const sellingPoints = douyin ? copyPointsForPlatform(source.sellingPoints, materials, source.platform) : source.sellingPoints;
  const eligiblePoints = sellingPoints.filter(point => Boolean(point.title?.trim() || point.factText || point.detail));
  const assignedId = douyin && (eligiblePoints.some(point => point.id === source.focusPointId && point.hasFootage !== false)
    ? source.focusPointId : assignViralCopyFocus(eligiblePoints, source.template, new Map()));
  const assigned = eligiblePoints.find(point => point.id === assignedId);
  if (douyin && !assigned) {
    throw new ViralCopyError('draft_invalid', '勾选的卖点没有可用的抖音镜头。请补充素材或调整勾选卖点');
  }
  const voLines = assigned ? relatedDouyinVoiceLines(frozenLines, materials, assigned) : frozenLines;
  const input = { ...source, materials, voLines };
  const requiredVoiceLines = douyin ? [] : voLines;
  const knownVoiceLines = new Set(availableLines.map(normalizeCompare).filter(Boolean));
  const allowedVoiceLines = new Set(voLines.map(normalizeCompare).filter(Boolean));
  const keepsVoiceRules = (segments: readonly ViralCopySegment[]) => !douyin
    || fitsDouyinVoice(segments, knownVoiceLines, allowedVoiceLines);
  const budget = new CopyCallBudget(Math.max(1, Math.floor(deps.maxCalls ?? COPY_MAX_CALLS)));
  const warnings: ViralCopyWarning[] = [];
  const targetChars = targetCharsForDuration(input.durationSec);
  const bounds = charBoundsForTarget(targetChars);

  // 1. 卖点筛选：至少 2 条且参考文案够长才问；失败/空结果保留全部合格卖点（不能因筛选失手丢卖点）。
  let filterDegraded = false;
  let whitelist = assigned ? [assigned] : [...eligiblePoints];
  if (!assigned && eligiblePoints.length >= 2 && input.template.refText.trim().length >= 20) {
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT, buildFilterPrompt(input.template, eligiblePoints), deps);
      const body = parseReply(reply);
      const keep = Array.isArray(body?.keep)
        ? body.keep.filter((item): item is number => Number.isSafeInteger(item) && item >= 1 && item <= eligiblePoints.length)
        : [];
      const unique = [...new Set(keep)];
      if (unique.length) {
        whitelist = unique.sort((left, right) => left - right).map(index => eligiblePoints[index - 1]);
      } else {
        filterDegraded = true;
        warnings.push({ code: 'filter_degraded', message: '卖点筛选没有给出保留项，按全部勾选卖点写' });
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      filterDegraded = true;
      warnings.push({ code: 'filter_degraded', message: '卖点筛选失败，按全部勾选卖点写' });
    }
  }

  // 2. 文风分析：按模板内容指纹 + 模型身份（含 prompt 版本）缓存；命中不再调用模型。
  const preset = detectStylePreset(input.template);
  const templateFingerprint = templateFingerprintOf(input.template);
  const modelIdentity = {
    providerId: deps.model.id, model: deps.model.model,
    promptVersion: douyin ? `${VIRAL_COPY_PROMPT_VERSION}-douyin` : VIRAL_COPY_PROMPT_VERSION,
  };
  let styleAnalysis: ViralCopyStyleAnalysis | null = null;
  let styleDegraded = false;
  let styleCached = false;
  if (douyin || input.template.refText.trim().length >= 20) {
    const cached = deps.styleCache?.read({ templateFingerprint, modelIdentity }) ?? null;
    styleAnalysis = coerceStyleAnalysis(cached);
    styleCached = Boolean(styleAnalysis && (!douyin || (styleAnalysis.hookPattern && styleAnalysis.structureBeats?.length)));
    if (!styleCached) {
      try {
        const reply = await budget.json(DRAFT_SYSTEM_PROMPT, buildStylePrompt(input.template, douyin), deps);
        styleAnalysis = parseStyleAnalysis(reply);
        if (styleAnalysis && (!douyin || (styleAnalysis.hookPattern && styleAnalysis.structureBeats?.length))) {
          deps.styleCache?.write({ templateFingerprint, modelIdentity, analysis: styleAnalysis });
        }
        else styleDegraded = true;
      } catch (error) {
        if (error instanceof ViralCopyError) throw error;
        deps.signal.throwIfAborted();
        styleDegraded = true;
        warnings.push({ code: 'style_degraded', message: '文风分析失败，按本地文风预设继续' });
      }
    }
  }
  const douyinBeats = douyin ? styleAnalysis?.structureBeats : undefined;
  if (douyin && (!styleAnalysis?.hookPattern || !douyinBeats?.length)) {
    throw new ViralCopyError('draft_invalid', '抖音模板的开头或段落没有拆解成功，请重试', budget.count);
  }
  const styleGuide = buildStyleGuide(input.template, preset, styleAnalysis, douyin);
  const keepsTemplate = (segments: readonly ViralCopySegment[]) => !douyinBeats
    || (fitsDouyinStructure(segments, douyinBeats) && keepsVoiceRules(segments)
      && segments.some(segment => segment.sellingPointIds.includes(assigned!.id)));
  const lastSentence = (text: string) => splitBatchScriptSentences(text).at(-1)?.textWithPunctuation ?? '';
  const hasEndingGap = (segments: readonly ViralCopySegment[]) => douyin
    ? !ctaLineSatisfied({ text: lastSentence(segments.at(-1)?.text ?? '') })
    : endingMissing(segments);

  // 3. 首稿最多 2 次；检查结构、卖点引用、标题及本平台可用的口播台词。
  const usedTitles = new Set((input.usedTitles ?? []).map(title => normalizeCompare(title)).filter(Boolean));
  // 同模板写变体时按兄弟变体数轮换主卖点，保证钩子、主卖点和结尾不是只换几个词。
  const focusPoint = pickFocusPoint(whitelist, (input.siblingVariants ?? []).length);
  const draftPrompt = buildDraftPrompt(input, styleGuide, whitelist, focusPoint, douyinBeats);
  let draft: ParsedDraft | null = null;
  for (let attempt = 1; attempt <= COPY_DRAFT_ATTEMPTS; attempt += 1) {
    deps.signal.throwIfAborted();
    let reply: unknown;
    try {
      reply = await budget.json(DRAFT_SYSTEM_PROMPT, douyin && attempt > 1
        ? { ...draftPrompt, revision: '按 requiredSegmentLabels 的顺序逐段写，开头用新的配音钩子。只可在正文引用与主卖点关联的原声，主卖点对应段填写 refs: [1]。' }
        : draftPrompt, deps);
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      throw new ViralCopyError('model_failed', describeModelFailure(deps.model), budget.count);
    }
    const parsed = parseDraft(reply, whitelist.length);
    const parsedSegments = parsed ? toSegments(parsed.segments, whitelist.map(point => point.id)) : [];
    if (parsed && meetsVoiceLineRequirement(parsedSegments, requiredVoiceLines) && keepsTemplate(parsedSegments)
      && !usedTitles.has(normalizeCompare(parsed.title))) {
      draft = parsed;
      break;
    }
    if (parsed) {
      warnings.push({ code: 'draft_rejected',
        message: attempt === 1 ? '首稿未通过校验，重写一次' : '首稿仍不合格' });
    }
  }
  if (!draft) {
    throw new ViralCopyError('draft_invalid',
      `首稿连续 ${COPY_DRAFT_ATTEMPTS} 次未通过校验，请检查段落、卖点引用、标题${douyin ? '和原声引用' : requiredVoiceLines.length ? '和口播台词' : ''}后重试`, budget.count);
  }

  // 4/7. 字数修正：首稿后一次；润色后再做一次终检。
  let segments = toSegments(draft.segments, whitelist.map(point => point.id));
  let title = draft.title;
  let cover = { primary: draft.coverPrimary, secondary: draft.coverSecondary };
  let charCount = chargesWithinDraft(draft.segments);
  if (charCount < bounds.min || charCount > bounds.max) {
    const fixed = await repairLength({ title, cover, segments, targetChars, budget, deps, voLines: input.voLines, warnings, preserveOpening: douyin });
    if (fixed && keepsTemplate(fixed.segments)) {
      ({ title, cover, segments } = fixed);
      charCount = segments.reduce((sum, segment) => sum + cnLength(segment.text), 0);
    }
  }

  // 5. 去 AI 味：只改表达；失败或段落结构变了保留原稿。
  segments = await polish({ segments, kind: 'humanize', budget, deps, warnings,
    code: 'humanize_degraded', label: '去 AI 味', voLines: input.voLines, cover, preserveOpening: douyin, keepsTemplate });

  // 6. 朗读顺畅检查：最小修改；段数变了或改动过大保留原稿。
  segments = await polish({ segments, kind: 'smooth', budget, deps, warnings,
    code: 'smooth_degraded', label: '朗读检查', voLines: input.voLines, cover, preserveOpening: douyin, keepsTemplate });

  // 7. 终检字数。
  charCount = segments.reduce((sum, segment) => sum + cnLength(segment.text), 0);
  if (charCount < bounds.min || charCount > bounds.max) {
    const fixed = await repairLength({ title, cover, segments, targetChars, budget, deps, voLines: input.voLines, warnings, preserveOpening: douyin });
    if (fixed && keepsTemplate(fixed.segments)) {
      ({ title, cover, segments } = fixed);
    }
  }

  // 8. 结尾检查：硬门禁。改一次仍缺 → 这条失败（规格 33：最后一行必须是号召下单）。
  if (hasEndingGap(segments)) {
    let repaired: ViralCopySegment[] | null = null;
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT, buildEndingPrompt(segments, input.template.refText), deps);
      const parsed = parseDraft(reply, Math.max(1, whitelist.length));
      if (parsed) {
        const next = toSegments(parsed.segments, whitelist.map(point => point.id));
        if (douyin) {
          // 结尾修复只取行动句，保留模板改写后的各段和主卖点。
          const closing = lastSentence(next.at(-1)?.text ?? '');
          if (ctaLineSatisfied({ text: closing })) {
            const last = segments.at(-1)!;
            repaired = [...segments.slice(0, -1), { ...last, text: `${last.text}\n${closing}` }];
          }
        } else {
          repaired = restoreVoiceOverSegments(segments, next, input.voLines);
          if (parsed.title) title = parsed.title;
          if (parsed.coverPrimary) cover = { primary: parsed.coverPrimary, secondary: parsed.coverSecondary };
        }
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      warnings.push({ code: 'ending_fix_skipped', message: '结尾修复调用失败' });
    }
    if (!repaired || hasEndingGap(repaired) || !keepsTemplate(repaired)) {
      throw new ViralCopyError('ending_missing', '文案结尾没有号召下单，定向修复后仍缺失，已判失败，可重试', budget.count);
    }
    segments = repaired;
  }

  // 9. 参考文案残留：连续 12 个中文字相同 → 定向重写一次；仍残留 → 这条失败。
  const douyinRewrite = douyin ? {
    templateGuide: styleGuide,
    focusPoint: assigned ? numberedSellingPoints([assigned])[0] : null,
    structureRule: '保留现有每一段的 label 和顺序，开头沿用参考模板的手法，用新词改写。不可把原片口播放在开头。所有事实只来自本条主卖点。',
  } : {};
  const rewriteIsValid = (next: ViralCopySegment[]) => !douyin
    || (keepsTemplate(next) && !hasEndingGap(next));
  let bodyText = segments.map(segment => segment.text).join('\n');
  let residual = findResidualRuns(bodyText, input.template.refText);
  if (residual.length) {
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT,
        { ...buildResidualPrompt(segments, residual, input.template.refText), ...douyinRewrite }, deps);
      const parsed = parseDraft(reply, Math.max(1, whitelist.length));
      if (parsed) {
        const next = restoreVoiceOverSegments(segments, toSegments(parsed.segments, whitelist.map(point => point.id)), input.voLines);
        if (rewriteIsValid(next)) {
          segments = next;
          if (parsed.title) title = parsed.title;
          if (parsed.coverPrimary) cover = { primary: parsed.coverPrimary, secondary: parsed.coverSecondary };
          bodyText = segments.map(segment => segment.text).join('\n');
          residual = findResidualRuns(bodyText, input.template.refText);
        }
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      warnings.push({ code: 'residual_fix_skipped', message: '残留重写调用失败' });
    }
    if (residual.length) {
      throw new ViralCopyError('residual_reference',
        `文案和参考文案仍有连续相同片段（${residual[0].slice(0, 12)}…），重写后仍残留，已判失败，可重试`, budget.count);
    }
  }

  // 10. 整批判重：和本批已成功文案比；整句不重复（口播除外）、前 14 字或相似度 72%。
  bodyText = segments.map(segment => segment.text).join('\n');
  const batchTexts = (input.batchTexts ?? []).filter(Boolean);
  if (batchTexts.some(existing => copiesTooSimilar(bodyText, existing, input.voLines))) {
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT, { ...buildDedupePrompt(segments, batchTexts), ...douyinRewrite }, deps);
      const parsed = parseDraft(reply, Math.max(1, whitelist.length));
      if (parsed) {
        const next = restoreVoiceOverSegments(segments, toSegments(parsed.segments, whitelist.map(point => point.id)), input.voLines);
        if (rewriteIsValid(next)) {
          segments = next;
          if (parsed.title) title = parsed.title;
          if (parsed.coverPrimary) cover = { primary: parsed.coverPrimary, secondary: parsed.coverSecondary };
          bodyText = segments.map(segment => segment.text).join('\n');
        }
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      warnings.push({ code: 'dedupe_fix_skipped', message: '整批判重重写调用失败' });
    }
    const stillSimilar = batchTexts.some(existing => copiesTooSimilar(bodyText, existing, input.voLines));
    const stillResidual = findResidualRuns(bodyText, input.template.refText).length > 0;
    if (stillSimilar || stillResidual) {
      throw new ViralCopyError('duplicate_copy',
        stillSimilar
          ? '这条文案和本批已有文案太像，定向重写后仍重复，已判失败，可重试'
          : '定向重写后又和参考文案连续相同，已判失败，可重试', budget.count);
    }
  }

  // 本平台有可用台词且正文漏写时才补写。
  if (!meetsVoiceLineRequirement(segments, requiredVoiceLines)) {
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT, buildVoRepairPrompt(segments, input), deps);
      const parsed = parseDraft(reply, Math.max(1, whitelist.length));
      if (parsed) {
        const next = toSegments(parsed.segments, whitelist.map(point => point.id));
        segments = restoreVoiceOverSegments(segments, next, input.voLines);
        bodyText = segments.map(segment => segment.text).join('\n');
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      warnings.push({ code: 'vo_fix_skipped', message: '补口播台词的调用失败' });
    }
    if (!meetsVoiceLineRequirement(segments, requiredVoiceLines)) {
      throw new ViralCopyError('vo_missing', '文案里没有逐字写进口播台词，补写后仍没有，已判失败，可重试', budget.count);
    }
  }

  // 11. 修改说明：首稿 note 非空就用；为空补一次；失败只标缺说明。
  let note = draft.note;
  let noteMissing = false;
  if (!note) {
    try {
      const reply = await budget.json(DRAFT_SYSTEM_PROMPT,
        buildNotePrompt(input.template, bodyText, whitelist), deps);
      const body = parseReply(reply);
      note = cleanText(body?.note).replace(/^修改说明[:：]\s*/, '');
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      note = '';
    }
    if (!note) {
      noteMissing = true;
      warnings.push({ code: 'note_missing', message: '没有生成修改说明，不影响使用' });
    }
  }

  // 切行：按句切成一行一句，最后一行必须是号召下单。
  const lines = splitCopiesIntoLines(segments, frozenLines);
  if (!keepsTemplate(segments)) {
    throw new ViralCopyError('draft_invalid', '终稿的段落顺序、主卖点或原声引用不符合抖音模板，请重试', budget.count);
  }
  if (linesEndingMissing(lines) || (douyin && !ctaLineSatisfied(lines.at(-1)!))) {
    throw new ViralCopyError('ending_missing', '切行后最后一行不是号召下单，已判失败，可重试', budget.count);
  }
  bodyText = bodyTextOf(segments, lines);
  charCount = segments.reduce((sum, segment) => sum + cnLength(segment.text), 0);
  if (charCount < bounds.min || charCount > bounds.max) {
    warnings.push({ code: 'length_out_of_range',
      message: `终稿约 ${charCount} 字，目标 ${bounds.min}～${bounds.max} 字，审表时留意` });
  }

  return {
    title,
    coverTitleParts: cover,
    segments,
    lines,
    bodyText,
    note,
    noteMissing,
    warnings,
    callCount: budget.count,
    targetChars,
    charCount,
    targetDurationSec: input.durationSec,
    whitelistPointIds: whitelist.map(point => point.id),
    filterDegraded,
    style: { preset: preset.key, presetName: preset.name, analysis: styleAnalysis,
      degraded: styleDegraded, cached: styleCached },
  };
}

// ---------------------------------------------------------------------------
// 链路里的可复用小步骤
// ---------------------------------------------------------------------------

function validateInput(input: ViralCopyInput): void {
  if (!input.template?.refText || typeof input.template.refText !== 'string') {
    throw new ViralCopyError('model_failed', '缺少爆文模板的参考文案，无法改写', 0);
  }
  if (!input.template.title || !input.template.name) {
    throw new ViralCopyError('model_failed', '爆文模板缺少名称或标题，无法改写', 0);
  }
  if (!Number.isFinite(input.durationSec) || input.durationSec <= 0) {
    throw new ViralCopyError('model_failed', '目标时长必须是正数秒', 0);
  }
  if (!Array.isArray(input.materials)) throw new ViralCopyError('model_failed', '缺少本平台可用素材清单', 0);
  if (!Array.isArray(input.voLines)) throw new ViralCopyError('model_failed', '缺少口播台词清单', 0);
}

/** 同一个模板写多条时挑一个主卖点：按兄弟变体数轮换，可复现。 */
function pickFocusPoint(points: readonly ViralCopySellingPoint[], variantCount: number): number | null {
  if (!points.length) return null;
  return (Math.max(0, Math.floor(variantCount)) % points.length) + 1;
}

function templateFingerprintOf(template: ViralCopyTemplateInput): string {
  if (template.contentFingerprint?.trim()) return template.contentFingerprint.trim();
  return createHash('sha256').update(JSON.stringify({
    category: template.category ?? '', subCategory: template.subCategory ?? '',
    name: template.name, title: template.title, refText: template.refText,
    structureText: template.structureText ?? '', structureSummary: template.structureSummary ?? '',
  })).digest('hex');
}

/** 字数修正：成功返回新稿；失败保留原稿并记 warning。 */
async function repairLength(input: {
  title: string;
  cover: { primary: string; secondary: string };
  segments: ViralCopySegment[];
  targetChars: number;
  budget: CopyCallBudget;
  deps: ViralCopyDeps;
  voLines: readonly string[];
  warnings: ViralCopyWarning[];
  preserveOpening: boolean;
}): Promise<{ title: string; cover: { primary: string; secondary: string }; segments: ViralCopySegment[] } | null> {
  try {
    const prompt = buildLengthPrompt(input.title,
      input.segments.map(segment => ({ label: segment.label, text: segment.text, refs: [] })),
      input.targetChars, input.cover);
    if (input.budget.remaining <= 0) {
      input.warnings.push({ code: 'length_fix_skipped', message: '字数修正超出调用预算，保留原稿' });
      return null;
    }
    const reply = await input.budget.json(DRAFT_SYSTEM_PROMPT, prompt, input.deps);
    const parsed = parseDraft(reply, Number.MAX_SAFE_INTEGER);
    if (!parsed) {
      input.warnings.push({ code: 'length_fix_skipped', message: '字数修正返回结构不正确，保留原稿' });
      return null;
    }
    const next = toSegments(parsed.segments, []);
    if (input.preserveOpening && !sameParagraphs(input.segments, next)) {
      input.warnings.push({ code: 'length_fix_skipped', message: '字数修正改动了模板段落，保留原稿' });
      return null;
    }
    const segments = restoreVoiceOverSegments(input.segments,
      next, input.voLines, input.preserveOpening)
      .map((segment, index) => ({ ...segment,
        sellingPointIds: input.segments[index]?.sellingPointIds ?? [] }));
    return {
      title: parsed.title || input.title,
      cover: { primary: parsed.coverPrimary || input.cover.primary,
        secondary: parsed.coverSecondary || input.cover.secondary },
      segments,
    };
  } catch (error) {
    if (error instanceof ViralCopyError) throw error;
    input.deps.signal.throwIfAborted();
    input.warnings.push({ code: 'length_fix_skipped', message: '字数修正调用失败，保留原稿' });
    return null;
  }
}

type PolishKind = 'humanize' | 'smooth';

/** 去 AI 味 / 朗读顺畅：只接受段数一致的返回；口播台词被改动时按段恢复原句。 */
async function polish(input: {
  segments: ViralCopySegment[];
  kind: PolishKind;
  budget: CopyCallBudget;
  deps: ViralCopyDeps;
  warnings: ViralCopyWarning[];
  code: string;
  label: string;
  voLines: readonly string[];
  cover: { primary: string; secondary: string };
  preserveOpening: boolean;
  keepsTemplate: (segments: readonly ViralCopySegment[]) => boolean;
}): Promise<ViralCopySegment[]> {
  if (input.budget.remaining <= 0) {
    input.warnings.push({ code: input.code, message: `调用预算用尽，跳过了${input.label}` });
    return input.segments;
  }
  try {
    const prompt = input.kind === 'humanize'
      ? buildHumanizePrompt(input.segments)
      : buildSmoothPrompt(input.segments, input.cover.primary, input.cover.secondary);
    const reply = await input.budget.json(DRAFT_SYSTEM_PROMPT, prompt, input.deps);
    const parsed = parseStructuredText(reply);
    if (!parsed || parsed.length !== input.segments.length
      || (input.preserveOpening && !parsed.every((segment, index) => segment.label === input.segments[index].label))) {
      input.warnings.push({ code: input.code, message: `${input.label}改变了段落结构，保留原稿` });
      return input.segments;
    }
    const before = cnLength(input.segments.map(segment => segment.text).join(''));
    const after = cnLength(parsed.map(segment => segment.text).join(''));
    if (input.kind === 'smooth' && Math.abs(after - before) > 20) {
      input.warnings.push({ code: input.code, message: `${input.label}改动过大，保留原稿` });
      return input.segments;
    }
    const next = parsed.map((segment, index) => ({
      label: input.segments[index].label,
      text: segment.text,
      sellingPointIds: input.segments[index].sellingPointIds,
    }));
    const restored = restoreVoiceOverSegments(input.segments, next, input.voLines, input.preserveOpening);
    if (!input.keepsTemplate(restored)) {
      input.warnings.push({ code: input.code, message: `${input.label}改动了模板或原声引用，保留原稿` });
      return input.segments;
    }
    return restored;
  } catch (error) {
    if (error instanceof ViralCopyError) throw error;
    input.deps.signal.throwIfAborted();
    input.warnings.push({ code: input.code, message: `${input.label}调用失败，保留原稿` });
    return input.segments;
  }
}
