/**
 * 写文案：按爆文模板改写（工单 07）。
 *
 * 这条链从 creative studio 的爆文改写搬来，按本功能规格第 4 节改写：
 *   模板结构拆解（缓存）→ 卖点筛选（缓存）→ 首稿（空稿/坏结构重取一次）
 *   → 照抄/同批雷同/漏口播合并为最多一次局部修补。
 *
 * 字数略偏、结尾号召偏弱、缺修改说明只进黄灯/灰灯，不再触发全文重写或判失败。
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
import { setTimeout as delay } from 'node:timers/promises';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import type { AnalysisPermitPool } from '../formula/analysis-concurrency.ts';
import type { FormulaMaterialFolder } from '../formula/material-folders.ts';
import { COPY_MAX_CALLS, type ViralCopyLine, type ViralMaterialItem, type ViralPlannerFlag, type ViralPlatform } from './planner-types.ts';
import { platformVoiceLines, voiceLineText } from './common.ts';
import { isDouyinTemplateCode, isViralPlatformUsable } from './platforms.ts';
import { assignViralCopyFocus, copyPointsForPlatform } from './copy-focus.ts';
import {
  assignedVoiceParts,
  normalizeVoiceOverLine,
  relatedDouyinVoiceLines,
  VOICE_PLACEMENT_PRIORITY,
  voicePlacementLabel,
  voiceSlotPlacementOf,
  type ViralVoicePlacement,
  type ViralVoiceSlot,
} from './voice-quota.ts';
import { splitBatchScriptSentences } from '../script-sentences.ts';
import { checkViralCopyContinuity } from './copy-continuity.ts';
import { checkViralCopyLine } from './copy-check.ts';
import {
  checkViralTopicCopy, topicWarningsOf, type ViralTopicCopyContext,
} from './topic-copy-check.ts';
import {
  checkViralCopyPlan,
  planWarningsOf,
  COPY_PLAN_VERSION,
  type ViralCopyBuyerQuestion,
  type ViralCopyCandidateAction,
  type ViralCopyCoverage,
  type ViralCopyEndingIntent,
  type ViralCopyPlanCheckResult,
  type ViralCopyPlanEvidenceRef,
  type ViralCopyPlanFields,
} from './copy-plan.ts';
import type { ViralSellingPointLimitKind } from './selling-point-rules.ts';
import {
  normalizeProviderError,
  type ProviderErrorCategory,
} from '../../script-providers/error-diagnostics.ts';

// ---------------------------------------------------------------------------
// 常量与类型
// ---------------------------------------------------------------------------

export const VIRAL_COPY_PROMPT_VERSION = 'viral-copy-v9';
export const LEGACY_COPY_PROMPT_VERSION = 'viral-copy-v8';
/** 写作目标语速：每秒 4 个字（配音估算另按 4.1 字/秒，见 planner-types.ts）。 */
export const COPY_CHARS_PER_SECOND = 4;
export const COPY_MIN_CHARS = 20;
export const COPY_CHAR_TOLERANCE = 0.15;
/** 一行的目标字数：约 18 字，超过就在逗号处切开。 */
export const COPY_LINE_TARGET_CHARS = 18;
/** 每条文案的请求硬上限：首稿、空稿重取、一次修补、一次撤口播和有限网络重试。 */
export { COPY_MAX_CALLS };
/** 首稿最多两次：第一次空/坏结构时只重取一次。 */
export const COPY_DRAFT_ATTEMPTS = 2;
/** 有效稿命中硬门禁后最多一次局部修补。 */
export const COPY_REPAIR_ATTEMPTS = 1;
/** 修补后仍不连贯时，最多再撤一次口播（改写成连贯纯配音）。 */
export const COPY_VOICE_WITHDRAW_ATTEMPTS = 1;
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
  /** 限定原文；新数据带 kind（model/spec/footnote/source/other），旧数据是纯字符串。 */
  limits?: readonly ViralCopySellingPointLimitInput[];
  /** 详情页原文证据引用（05 起从卖点库带入；旧调用方没有）。 */
  evidenceQuote?: string;
  /** 卖点库里的原文证据字段别名。 */
  evidence?: string;
  /** 适用款/型号（由 kind=model 的限定派生；缺失表示未收集到）。 */
  applicableModels?: readonly string[];
  /** 06 的结果：有没有对应镜头；null/undefined 表示还不知道。 */
  hasFootage?: boolean | null;
  /** 06 对照到的素材编号；缺失表示没有可用的对照结果。 */
  materialCodes?: readonly string[];
  /** 06 明确能对上本卖点且无待确认说法的实际原声。 */
  relatedVoiceLines?: readonly string[];
  /** 04：hasFootage/materialCodes 来自确定性画面证据（不是旧文本对照），匹配不到时不再按标题做文本兜底。 */
  footageVerified?: boolean;
  /** 04：显式画面验证状态；旧快照没有该字段时调用方按旧字段（materialCodes/hasFootage）fail-closed 推断。 */
  verificationStatus?: 'unknown' | 'verified_empty' | 'verified_candidates';
}

export interface ViralCopySellingPointLimit {
  kind?: ViralSellingPointLimitKind;
  text: string;
  words?: readonly string[];
}

export type ViralCopySellingPointLimitInput = ViralCopySellingPointLimit | string;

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
  /** 05 计划：本条主卖点（所有平台轮换用；focusPointId 保留给旧抖音逻辑）。 */
  primaryPointId?: string;
  /** 05 计划版本；copy-plan/1 才启用新检查与提示，旧调用/旧稿按旧路径。 */
  planVersion?: string;
  buyerQuestion?: ViralCopyBuyerQuestion;
  evidenceRefs?: readonly ViralCopyPlanEvidenceRef[];
  candidateActions?: readonly ViralCopyCandidateAction[];
  ending?: ViralCopyEndingIntent;
  coverage?: ViralCopyCoverage;
  /** 这个平台可用的素材清单（调用方已按平台、可用、有编号筛过）。 */
  materials: readonly ViralMaterialItem[];
  /** 全部口播台词，按序号排列。 */
  voLines: readonly string[];
  /**
   * 写脚本计划给出的口播候选，三种语义不能混：
   * - 有值：这一段原声是本条的候选，是否采用由模型按实际台词和本稿主题判断；
   * - null：本条没有分到名额，按纯配音写，不触发漏口播门禁；
   * - 未传：旧调用方，按冻结的 voLines 当候选处理。
   */
  voiceOverAssignment?: ViralVoiceSlot | null;
  /** 同模板已写好的变体（标题 + 正文前 500 字），用来避开重复。 */
  siblingVariants?: readonly { title: string; excerpt: string }[];
  /** 本批已成功文案的正文，整批判重用。 */
  batchTexts?: readonly string[];
  /** 本批已用过的标题，首稿要避开。 */
  usedTitles?: readonly string[];
  /**
   * 工单 10：按选题策划写稿时的冻结策划上下文（场景/痛点/买家问题/解法/切入角度/利益/
   * 人群/声音方式/份数/已选事实/候选/边界）。旧写稿调用不传，按旧行为。
   */
  topicPlan?: ViralTopicCopyContext;
  /** 同批已有稿件（带序号与人群），只用于让整批判重指出具体第几条/哪一句/为什么算重复。 */
  topicSiblings?: readonly { copyIndex: number; text: string; planId?: string; audienceName?: string }[];
  /** 冻结的卖点库版本与素材版本；进入准备缓存键，避免跨版本误用。 */
  sellingPointRevision?: number;
  materialRevision?: number;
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
  /** 05：这一句显式引用的证据点 id（模型输出 evidenceRefs 1-based 经映射后）。 */
  evidenceRefs?: readonly string[];
  /** 05：这一句写到的候选动作 id（来自计划 candidateActions，不伪造）。 */
  actionRefs?: readonly string[];
}

export interface ViralCopyWarning {
  code: string;
  message: string;
  /** 审脚本表手动改稿后仍需复查的行号。 */
  lineIndex?: number;
  /** 黄=建议顺手改；灰=知道即可。红问题直接判失败，不混进正常文案。 */
  level?: 'yellow' | 'gray';
}

export type ViralCopyRequestKind =
  | 'template_analysis'
  | 'point_filter'
  | 'draft'
  | 'draft_refetch'
  | 'repair'
  | 'network_retry';

export interface ViralCopyFilterCacheInput {
  key: string;
  templateFingerprint: string;
  modelIdentity: unknown;
}

export interface ViralCopyFilterCacheResult {
  pointIds: string[];
  degraded: boolean;
}

export interface ViralCopyFilterCache {
  read(input: ViralCopyFilterCacheInput): ViralCopyFilterCacheResult | null;
  write(input: ViralCopyFilterCacheInput & { result: ViralCopyFilterCacheResult }): void;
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
  /**
   * 这一条最后有没有采用预分配的原声（逐字保留）。
   * false 表示这条写了纯配音、名额没有被占用，后续脚本还可以再用这一段。
   */
  voiceOverAdopted: boolean;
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
  /** 05 计划回执：旧调用/旧稿没有这些字段。 */
  planVersion?: string;
  buyerQuestion?: ViralCopyBuyerQuestion;
  evidenceRefs?: ViralCopyPlanEvidenceRef[];
  actionRefs?: ViralCopyPlanActionReferenceView[];
  ending?: ViralCopyEndingResult;
  /** 终稿保留的非阻断计划检查（黄标），与 warnings 同一口径。 */
  planChecks?: ViralCopyWarning[];
}

export interface ViralCopyPlanActionReferenceView {
  segmentIndex: number;
  candidateId: string;
  materialCode: string;
  factId: string;
  text: string;
}

export interface ViralCopyEndingResult extends ViralCopyEndingIntent {
  /** 终稿最后一段末句（实际落地的行动引导）。 */
  text: string;
}

export type ViralCopyErrorCode =
  | 'draft_invalid'
  | 'budget_exhausted'
  | 'model_failed'
  | 'ending_missing'
  | 'residual_reference'
  | 'duplicate_copy'
  | 'vo_missing'
  | 'vo_unauthorized'
  | 'copy_break'
  | 'question_unanswered'
  | 'evidence_mismatch'
  | 'model_mismatch'
  | 'measurement_claim'
  | 'action_mismatch'
  | 'unproven_promise'
  | 'unverified_demo'
  | 'flat_spec';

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
  /** 卖点筛选缓存；键已包含模板、候选卖点、素材/平台条件与模型/提示词版本。 */
  pointFilterCache?: ViralCopyFilterCache;
  /** 同批同键准备请求去重；copy-run 用进程内 single-flight，直接调用时默认按 deps 对象去重。 */
  singleFlight?: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  /** 同一供应商的每次实发（含重试）各领一次，退避期间释放。 */
  requestPermits?: Pick<AnalysisPermitPool, 'acquire' | 'release'>;
  /** 每次真正发出模型请求时回调；重试会归到 network_retry。 */
  onRequest?: (kind: ViralCopyRequestKind) => void;
  /** 准备阶段命中缓存时回调，只用于展示，不计入实际请求总数。 */
  onPreparationCacheHit?: (kind: 'template_analysis' | 'point_filter') => void;
  /** 成功/限流信号供批量执行器即时调速。 */
  onConcurrencySignal?: (signal: 'success' | 'throttle') => void;
  /** 网络抖动重试间隔；默认有限次带抖动指数退避，测试可传 [] 关闭。 */
  retryDelaysMs?: readonly number[];
  jitter?: () => number;
  /** 单条调用上限，默认 6。 */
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
  evidenceRefs?: readonly string[]; actionRefs?: readonly string[];
}, nextIndex: () => number): void {
  const refs = {
    sellingPointIds: base.sellingPointIds,
    ...(base.evidenceRefs ? { evidenceRefs: base.evidenceRefs } : {}),
    ...(base.actionRefs ? { actionRefs: base.actionRefs } : {}),
  };
  const direct = lineIsVoiceOver(sentence, base.voLines);
  if (direct !== null) {
    lines.push({ index: nextIndex(), text: sentence, paragraph: base.paragraph,
      ...refs, isVoiceOver: true, voIndex: direct });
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
        ...refs, isVoiceOver: false, voIndex: null });
    }
    const trailing = /^[，,。.!！?？、；;]*/.exec(after)?.[0] ?? '';
    lines.push({ index: nextIndex(), text: `${vo}${trailing}`, paragraph: base.paragraph,
      ...refs, isVoiceOver: true, voIndex });
    const rest = after.slice(trailing.length);
    for (const piece of splitLongSentence(rest)) {
      if (!piece.trim()) continue;
      lines.push({ index: nextIndex(), text: piece, paragraph: base.paragraph,
        ...refs, isVoiceOver: false, voIndex: null });
    }
    return;
  }
  for (const piece of splitLongSentence(sentence)) {
    if (!piece.trim()) continue;
    lines.push({ index: nextIndex(), text: piece, paragraph: base.paragraph,
      ...refs, isVoiceOver: false, voIndex: null });
  }
}

/** 在已抽出的逐字引用之外查找已知台词 key 的独立出现：完全落在已分配台词引用内的出现不算。 */
function independentVoiceHits(text: string, assignedLine: string | null, keys: readonly string[]): Set<string> {
  const hits = new Set<string>();
  let spoken = '';
  const quotes: Array<{ start: number; end: number }> = [];
  for (const part of assignedVoiceParts(text, assignedLine)) {
    const start = spoken.length;
    spoken += normalizeVoiceOverLine(part.text);
    if (part.assigned) quotes.push({ start, end: spoken.length });
  }
  for (const key of keys) {
    for (let at = spoken.indexOf(key); at >= 0; at = spoken.indexOf(key, at + 1)) {
      if (quotes.some(quote => quote.start <= at && at + key.length <= quote.end)) continue;
      hits.add(key);
      break;
    }
  }
  return hits;
}

/** 按句切行：一行约 18 字；段落标签转成配镜用的段落；口播台词整句不切。 */
export function splitCopiesIntoLines(
  segments: readonly Pick<ViralCopySegment, 'label' | 'text' | 'sellingPointIds' | 'evidenceRefs' | 'actionRefs'>[],
  voLines: readonly string[],
  assignment?: ViralVoiceSlot | null,
): ViralCopyLine[] {
  const lines: ViralCopyLine[] = [];
  let index = 0;
  const nextIndex = () => { index += 1; return index; };
  const assignedKey = normalizeVoiceOverLine(assignment?.line ?? '');
  const assignedIndex = assignedKey ? voLines.findIndex(line => normalizeVoiceOverLine(line) === assignedKey) : -1;
  for (const segment of segments) {
    const paragraph = mapParagraphLabel(segment.label);
    const sellingPointIds = [...segment.sellingPointIds];
    const refs = {
      ...(segment.evidenceRefs ? { evidenceRefs: [...segment.evidenceRefs] } : {}),
      ...(segment.actionRefs ? { actionRefs: [...segment.actionRefs] } : {}),
    };
    if (assignment !== undefined) {
      for (const part of assignedVoiceParts(segment.text, assignment?.line ?? null)) {
        for (const text of part.assigned ? [part.text] : splitLongSentence(part.text)) {
          lines.push({ index: nextIndex(), text, paragraph, sellingPointIds, ...refs,
            isVoiceOver: part.assigned, voIndex: part.assigned && assignedIndex >= 0 ? assignedIndex : null });
        }
      }
      continue;
    }
    const base = { paragraph, sellingPointIds, voLines, ...refs };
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
  /** 05：显式证据引用（1-based，对应本题 evidenceRefs）；null=旧稿没有给。 */
  evidenceRefs: number[] | null;
  /** 05：显式候选动作 id；null=旧稿没有给。 */
  actionRefs: string[] | null;
}

interface ParsedDraft {
  title: string;
  coverPrimary: string;
  coverSecondary: string;
  note: string;
  segments: ParsedSegment[];
  /** 有口播候选时模型的选择：true=采用这一句，false=改用连贯纯配音，null=没声明（按正文判断）。 */
  voiceOverUsed: boolean | null;
  /** 模型给出的采用/不采用理由；只用于审表提示，不写进正文。 */
  voiceOverReason: string;
  /** 05 可选结构化字段；旧稿没有时为 null。 */
  question: { id: string; text: string } | null;
  ending: { type: string; text: string } | null;
}

const META_SEGMENT = /修改说明|改写说明|字数统计|以上为|已修改|说明：/;

/** 严格解析首稿/修复稿；结构不对或 refs 越界返回 null（调用方按失败处理）。 */
function parseDraft(value: unknown, whitelistLength: number, evidenceLength = whitelistLength,
  planRequested = false): ParsedDraft | null {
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
    let evidenceRefs: number[] | null = null;
    if (Array.isArray(item.evidenceRefs)) {
      evidenceRefs = [];
      for (const ref of item.evidenceRefs) {
        const number = typeof ref === 'number' ? ref : Number(ref);
        if (!Number.isSafeInteger(number) || number < 1 || number > evidenceLength) continue;
        if (!evidenceRefs.includes(number)) evidenceRefs.push(number);
      }
    }
    let actionRefs: string[] | null = null;
    if (Array.isArray(item.actionRefs)) {
      actionRefs = [];
      for (const ref of item.actionRefs) {
        const id = typeof ref === 'string' ? ref.trim() : '';
        if (!id || actionRefs.includes(id)) continue;
        actionRefs.push(id);
        if (actionRefs.length >= 8) break;
      }
    }
    if (META_SEGMENT.test(label)) {
      if (!note) note = text;
      continue;
    }
    // 新计划请求的模型必须给每段返回 evidenceRefs/actionRefs 数组（可为空）；漏字段是模型不合规，
    // 不能当成旧格式去降级为黄标。旧运行/旧冻结稿不走 planRequested，保持原样。
    if (planRequested && (evidenceRefs === null || actionRefs === null)) return null;
    segments.push({ label, text, refs, evidenceRefs, actionRefs });
  }
  if (!segments.length) return null;
  const decision = cleanText(body.voiceOverDecision).toLowerCase();
  const voiceOverUsed = ['skip', '不采用', '不用', '放弃'].includes(decision) ? false
    : ['adopt', '采用', '用'].includes(decision) ? true : null;
  const rawQuestion = body.buyerQuestion;
  const questionObject = plainObject(rawQuestion);
  const question = questionObject
    ? { id: cleanText(questionObject.id), text: cleanText(questionObject.text ?? questionObject.question) }
    : cleanText(rawQuestion) ? { id: '', text: cleanText(rawQuestion) } : null;
  const rawEnding = body.ending;
  const endingObject = plainObject(rawEnding);
  const ending = endingObject
    ? { type: cleanText(endingObject.type ?? endingObject.kind), text: cleanText(endingObject.text ?? endingObject.line ?? endingObject.sentence) }
    : cleanText(rawEnding) ? { type: '', text: cleanText(rawEnding) } : null;
  if (planRequested) {
    // 新计划约定字段：买家问题 id/text、结尾 type/text 都必须是模型实际返回的内容。
    if (!question?.id || !question?.text || !ending?.type || !ending?.text) return null;
  }
  return { title, coverPrimary, coverSecondary, note, segments, voiceOverUsed,
    voiceOverReason: cleanText(body.voiceOverReason),
    question: question && (question.id || question.text) ? question : null,
    ending: ending && (ending.type || ending.text) ? ending : null };
}

function toSegments(parsed: ParsedSegment[], whitelistIds: readonly string[],
  evidenceIds: readonly string[] = whitelistIds): ViralCopySegment[] {
  return parsed.map(segment => ({
    label: segment.label,
    text: segment.text,
    sellingPointIds: segment.refs.map(ref => whitelistIds[ref - 1]).filter(Boolean),
    ...(segment.evidenceRefs !== null
      ? { evidenceRefs: segment.evidenceRefs.map(ref => evidenceIds[ref - 1]).filter((id): id is string => Boolean(id)) }
      : {}),
    ...(segment.actionRefs !== null && segment.actionRefs.length ? { actionRefs: segment.actionRefs } : {}),
  }));
}

function bodyTextOf(segments: readonly ViralCopySegment[], lines: readonly ViralCopyLine[]): string {
  return lines.map(line => line.text).join('\n');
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

function fitsDouyinStructure(segments: readonly ViralCopySegment[], beats: readonly string[]): boolean {
  return segments.length === beats.length && segments.every((segment, index) => segment.label === beats[index]);
}

/**
 * 本条的口播分配语义：
 * - assigned：计划里预分配到了 1 个口播镜头；
 * - pure：显式没有名额（纯配音）；
 * - compat：没传预分配字段的旧调用方。
 */
type VoiceAssignmentMode = 'assigned' | 'pure' | 'compat';

function voiceAssignmentModeOf(input: ViralCopyInput): VoiceAssignmentMode {
  if (input.voiceOverAssignment === undefined) return 'compat';
  return input.voiceOverAssignment ? 'assigned' : 'pure';
}

/** 位置提示换成给模型的写作指导；素材文件夹是软偏好，不是硬位置锁。 */
function voicePlacementGuideOf(placement: ViralVoicePlacement): string {
  switch (placement) {
    case 'opening': return '这句口播适合开头：第 1 段直接以它起头，或把它自然融进开场，不要另写配音钩子。';
    case 'ending': return '这句口播适合结尾：放在最后一段的结尾句，再接一句行动引导。';
    case 'middle': return '这句口播适合中段：放在正文中部卖点展开处，和主卖点演示接起来。';
    default: return '这句口播位置不限：按台词语义放在最合适的段落。';
  }
}

/**
 * 每句已知口播台词的位置分类，键是判重用的归一化台词。
 */
function voicePlacementByLine(materials: readonly ViralMaterialItem[]): Map<string, ViralVoicePlacement> {
  const byLine = new Map<string, ViralVoicePlacement>();
  const remember = (line: string, placement: ViralVoicePlacement) => {
    const key = normalizeVoiceOverLine(line);
    if (!key) return;
    const current = byLine.get(key);
    if (current === undefined || VOICE_PLACEMENT_PRIORITY[placement] < VOICE_PLACEMENT_PRIORITY[current]) {
      byLine.set(key, placement);
    }
  };
  for (const item of materials) {
    if (!item.voiceOver) continue;
    const line = voiceLineText(item);
    if (line) remember(line, voiceSlotPlacementOf(item.folders));
  }
  return byLine;
}

interface DouyinVoiceRule {
  /** 本平台全部已知口播台词，已归一化；出现这里面没分配给本条的任何一句就不合格。 */
  available: ReadonlySet<string>;
  /** 分配给本条的口播台词，已归一化。 */
  allowed: ReadonlySet<string>;
  /** 每句已知台词的位置分类。 */
  placements: ReadonlyMap<string, ViralVoicePlacement>;
}

/**
 * 抖音口播校验：整篇最多逐字引用 1 句已分配给本条的原声，不许重复，也不许偷用别的口播。
 *
 * 位置只在没有显式预分配的兼容模式下保留中段限制：中段类和未分类不得放在第 1 段、
 * 也不得是最后一段的末句。开头类、结尾类不再做位置判定——素材文件夹是强引导的
 * 软偏好，放在哪一段都合规；显式预分配的那一句本来就不受位置限制。
 */
function fitsDouyinVoice(segments: readonly ViralCopySegment[], rule: DouyinVoiceRule): boolean {
  let used = false;
  for (const [index, segment] of segments.entries()) {
    const text = normalizeVoiceOverLine(segment.text);
    const ending = index === segments.length - 1
      ? normalizeVoiceOverLine(splitBatchScriptSentences(segment.text).at(-1)?.textWithPunctuation ?? '') : '';
    for (const line of rule.available) {
      const at = text.indexOf(line);
      if (at < 0) continue;
      if (used || !rule.allowed.has(line) || text.indexOf(line, at + line.length) >= 0) return false;
      const placement = rule.placements.get(line) ?? 'any';
      const atFirst = index === 0;
      const atLastSentence = index === segments.length - 1 && ending.includes(line);
      if ((placement === 'middle' || placement === 'any') && (atFirst || atLastSentence)) return false;
      used = true;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// 提示词：首稿、字数修正、去 AI 味、朗读、结尾、残留、判重、说明
// ---------------------------------------------------------------------------

function numberedSellingPoints(points: readonly ViralCopySellingPoint[]): Array<Record<string, unknown>> {
  return points.map((point, index) => ({
    index: index + 1,
    title: point.title,
    text: [point.factText, point.detail].filter(Boolean).join('；') || point.title,
    factText: point.factText ?? '',
    ...(point.evidenceQuote || point.evidence
      ? { evidenceQuote: String(point.evidenceQuote ?? point.evidence ?? '') } : {}),
    hasFootage: point.hasFootage ?? null,
    limits: point.limits ?? [],
    ...(point.applicableModels?.length ? { applicableModels: [...point.applicableModels] } : {}),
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

/**
 * 这一句口播的素材文件夹与位置提示：有显式预分配名额时以名额为准，
 * 没预分配时退回素材自身的文件夹。文件夹只是位置偏好，不是硬位置锁。
 */
function voicePlacementOfItem(
  item: ViralMaterialItem,
  assignment: ViralVoiceSlot | null,
): { folders: FormulaMaterialFolder[]; placement: ViralVoicePlacement } {
  const folders = [...(assignment?.folders ?? item.folders ?? [])];
  return { folders, placement: assignment?.placement ?? voiceSlotPlacementOf(folders) };
}

/** 口播清单：带上素材文件夹和位置提示，让模型知道这句适合放哪一段。 */
function voiceOverList(materials: readonly ViralMaterialItem[],
  assignment: ViralVoiceSlot | null): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const lines: Array<Record<string, unknown>> = [];
  for (const item of materials) {
    const text = voiceLineText(item);
    if (!text) continue;
    const source = item.voiceReference?.source ?? 'planned_line';
    const key = `${item.assetId}#${item.logicalCode}#${source}#${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { folders, placement } = voicePlacementOfItem(item, assignment);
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
      folders,
      placement,
      placementLabel: voicePlacementLabel(placement),
    });
  }
  return lines;
}

/** 原声事实上下文：计划台词与实际原声分开显示，方便模型理解节奏，不另编台词。 */
function voiceOverReference(materials: readonly ViralMaterialItem[],
  assignment: ViralVoiceSlot | null): Array<Record<string, unknown>> {
  return materials
    .filter(item => item.voiceOver && (item.voiceReference || item.speechText))
    .map(item => {
      const { folders, placement } = voicePlacementOfItem(item, assignment);
      return {
        logicalCode: item.logicalCode,
        lineSource: item.voiceReference?.source ?? 'planned_line',
        referenceText: item.voiceReference?.text ?? item.voLine,
        plannedLine: item.voiceReference?.plannedLine ?? item.voLine,
        actualText: item.voiceReference?.actualText ?? item.speechText,
        speechText: item.voiceReference?.actualText ?? item.speechText,
        inUs: item.voiceReference?.inUs ?? item.usableInUs,
        outUs: item.voiceReference?.outUs ?? item.usableOutUs,
        platforms: item.platforms,
        folders,
        placement,
        placementLabel: voicePlacementLabel(placement),
      };
    });
}

interface MaterialRuleOptions {
  hasFootageInfo: boolean;
  hasVoiceLines: boolean;
  mode: VoiceAssignmentMode;
  douyin: boolean;
  assignment: ViralVoiceSlot | null;
}

/** 抖音首段规则：按位置提示改写，删掉和开头口播冲突的「开头必须用配音写新钩子」。 */
function douyinSegmentRule(assignment: ViralVoiceSlot | null): string {
  const first = assignment?.placement === 'opening'
    ? '第一段直接以给定的口播台词起头，或把它自然融进开场；如果这句原声接不上本稿主题，就按纯配音写开场，不要硬塞。其余句子沿用参考开头的手法换成新的具体句子。'
    : '第一段沿用参考开头的手法，换成新的具体句子；引用的口播台词适合开头时，第 1 段可以直接以它起头，不要另写配音钩子；接不上就不要引用。';
  const placement = assignment
    ? `本条那一句口播的位置提示是${voicePlacementLabel(assignment.placement)}：${voicePlacementGuideOf(assignment.placement)}`
    : '';
  return `${first}${placement}每个 requiredSegmentLabels 按顺序写一段，原样填进 label，不改名、不合并、不新增。对话模板保留来回对话，递进模板保留递进关系。正文不读标题、镜头备注和说话人标记。最后一段的末句带明确行动。`;
}

function materialRules(options: MaterialRuleOptions): string[] {
  const { hasFootageInfo, hasVoiceLines, mode, douyin, assignment } = options;
  const usesVoiceLines = mode !== 'pure' && hasVoiceLines;
  const voiceRules: string[] = [];
  if (mode === 'pure') {
    voiceRules.push('本条没有分到口播镜头：整篇写成纯配音文案，每句配本平台的实拍画面；不要写本平台任何一句已知口播台词，也不要编造演员原声。');
  } else if (assignment) {
    voiceRules.push(`voiceOverAssignment 是一个候选，不是必须填满的名额：先读 actualText（演员实际说的话）和本条主卖点，判断这段原声能不能自然接上本稿主题和所在段落。`);
    voiceRules.push(`能接上才采用：采用时全篇逐字引用 line 一次（「${assignment.line}」），位置提示是${voicePlacementLabel(assignment.placement)}：${voicePlacementGuideOf(assignment.placement)}接不上就整篇写成连贯配音，不要为了用口播硬塞另一个话题，并在 voiceOverDecision 写 skip。`);
    voiceRules.push('位置提示只是采用后的安放偏好；写完读一遍「口播＋紧接的后文」：提问要有人回答，陈述要有解释或演示。');
    voiceRules.push('本平台其他口播台词一句都不要写。');
  } else if (!hasVoiceLines) {
    voiceRules.push('整篇写成配音文案，每句配本平台的实拍画面，不要编造演员原声。');
  } else if (douyin) {
    voiceRules.push('整篇配音也可以。voiceOverLines 是候选原声：能自然接上本稿主卖点才引用，全篇最多一句、只引用一次。开头类可用作开场，结尾类可用作收尾，这两类只需符合段落语义。中段类与未分类只引用和主卖点对上的原声，放在正文展开处，避开首段和最后一段的末句。接不上就不要引用，写连贯纯配音。');
  } else {
    voiceRules.push('voiceOverLines 是候选原声：先看它实际在说什么，能接上本稿主卖点才逐字引用其中最多一句；接不上就整篇写成连贯配音，不要为了凑口播硬塞另一个话题。');
  }
  if (usesVoiceLines) {
    voiceRules.push(
      'voiceOverLines 是原片真实引用：决定引用后逐字照抄 line，不要改字、不要加语气词、不要换标点。lineSource=planned_line 是计划台词，lineSource=source_speech 是没有预写台词时的实际原声；两种都不受「不念型号」约束。',
      'voiceOverReference 把计划台词和实际原声分开列出，用来核对来源、语气和节奏：actualText 是演员实际说的话，判断这段原声适不适合本稿看它；不要另外编造台词，也不要把实际原声改写成计划台词。',
    );
  }
  voiceRules.push('folders 与 placement 是素材文件夹给出的位置偏好：优先按它安排这句口播所在的段落；放在段内靠后、或与前后句自然衔接都可以，不因此判不合格。folders 不能证明产品效果、材质、价格或数字承诺，宣传依据仍只来自卖点和详情页原文。');
  return [
    '写的时候要看素材：主卖点只能从下面素材清单能拍到的内容里挑，写出来的每一句尽量有画面配。',
    ...(hasFootageInfo ? ['主卖点只从标了「有镜头」的卖点里挑；标了「无镜头」的卖点一条文案最多带一句。'] : []),
    '素材拍到了、但详情页卖点原文没写的效果，只写动作、不写结果和承诺（写「钥匙刮一刮，你自己看」，不写「防刮」「不留痕」）。',
    '数字只用卖点原文里出现过的，不自己推算（比如不要写「比常规高 9 厘米」）。',
    '产品参数和检测结果有适用款式时，在同一句说明范围。',
    ...voiceRules,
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

function isCopyPlanActive(input: Pick<ViralCopyInput, 'planVersion' | 'buyerQuestion' | 'evidenceRefs'>): boolean {
  return input.planVersion === COPY_PLAN_VERSION && Boolean(input.buyerQuestion) && Boolean(input.evidenceRefs?.length);
}

function draftOutputFormat(voiceOverCandidate = false, planActive = false): Record<string, unknown> {
  return {
    title: '标题 4～16 字，写具体卖点或场景',
    coverTitleParts: { primary: '封面主标题 4～12 字', secondary: '封面副标题 4～10 字，只回答主标题提出的那个问题' },
    note: '修改说明 3～5 句：换了哪些卖点/参数、人群换成什么、痛点精简到几个、保留模板什么结构',
    ...(planActive ? {
      buyerQuestion: { id: '照抄本题 buyerQuestion.id', text: '照抄本题 buyerQuestion.text，写稿必须回答这个问题' },
      ending: { type: 'cta', text: '把最后一段末句的行动引导照抄到这里，必须是正文里真实出现的那句' },
    } : {}),
    ...(voiceOverCandidate ? {
      voiceOverDecision: 'adopt=采用这段原声，正文逐字引用一次；skip=不采用，整篇写成连贯纯配音',
      voiceOverReason: '一句话说明为什么采用或不采用，不写进正文',
    } : {}),
    segments: [{ label: '纯段名，不带【】', text: '这一段的文案正文', refs: ['用到的卖点编号，1-based，至少一段非空'],
      ...(planActive ? {
        evidenceRefs: ['这一句引用的证据编号，1-based，对应 buyerQuestion/evidenceRefs；数字、材质、功效、适用款只许从这里引原文'],
        actionRefs: ['这一句写到的候选动作 id，只能照抄 actionCandidates 里的 id（如 M1:a1）；没写具体动作就留空数组'],
      } : {}) }],
  };
}

/** 工单 10：按选题策划写稿的硬约束（真实请求携带完整策划依据，不硬编码任何样例）。 */
function topicDraftRules(topic: ViralTopicCopyContext): string[] {
  const rules = [
    `本题策划必须落到稿子里：生活场景「${topic.scene}」、痛点「${topic.painPoint}」、买家问题「${topic.buyerQuestion}」、切入角度「${topic.angle}」、产品怎么解决「${topic.howProductSolves}」、实际利益「${topic.benefit}」。`,
    `主卖点是「${topic.primaryPointTitle}」（${topic.primaryPointId}）${topic.auxiliaryPoints.length ? `；辅助卖点：${topic.auxiliaryPoints.map(point => `${point.title}（${point.factText}）`).join('；')}` : ''}。围绕主卖点写，不换题、不写成别的问题。`,
    `人群是「${topic.audience.name}」（${topic.audience.isHypothesis ? '创作假设，不是真实顾客调研/订单/体验，不得写成真实用户证言或从外貌猜身份' : '运营指定人群设定，不冒充真实消费者调研'}）。`,
    '不同人群/不同计划必须真正写不同的场景、痛点、问题和回答内容；不能只替换人群称呼或只改第一句开头，其余段落照抄。允许用非痛点开场，但正文要落到本题场景和具体回答。',
    '不能承诺详情页原文没有保证的效果：禁止「一定…」「保证…」「绝对…」「绝不会…」等必然结果或“实测/亲测/测出来”口吻；实拍只能描述看见的动作与外形。',
    `声音方式：${topic.voiceModeLabel}（${topic.voiceMode === 'narration' ? '本条写统一配音，不采用原声口播' : '本条可按原规则判断是否采用至多一句原声，接不上就写连贯纯配音'}）。每稿份数 ${topic.copies}：正文只写一套完整文案，多份由程序在制作阶段按原规则换镜，不要写多条。`,
  ];
  if (!topic.boundary.canClaimDemo || topic.evidenceStatus === 'text_only' || topic.evidenceStatus === 'unavailable') {
    rules.push(`本题按「仅文字依据、无实拍演示」写稿：没有已验证的实拍演示（${topic.boundary.textOnlyNote || topic.evidenceStatus}），不得写成「实拍演示/镜头里看到/画面里…」；${topic.boundary.note || '只按文字依据说明'}。`);
  }
  if (topic.uncertainties.length) rules.push(`待核对/不确定项：${topic.uncertainties.join('；')}。不能写成已证实结论。`);
  return rules;
}

function buildDraftPrompt(input: ViralCopyInput, styleGuide: string, points: readonly ViralCopySellingPoint[],
  focusPointNumber: number | null, douyinBeats: readonly string[] | undefined): Record<string, unknown> {
  const douyin = Boolean(douyinBeats);
  const mode = voiceAssignmentModeOf(input);
  const assignment = input.voiceOverAssignment ?? null;
  const planActive = isCopyPlanActive(input);
  const targetChars = targetCharsForDuration(input.durationSec);
  const hasFootageInfo = points.some(point => point.hasFootage !== null && point.hasFootage !== undefined);
  // 纯配音不把本平台口播原声交给模型，免得它顺手写进正文；旧调用方保持原样。
  const platformVoiceMaterials = input.materials.filter(item =>
    item.voiceOver && isViralPlatformUsable(item.platforms, input.platform));
  // 计划台词和实际原声都可能出现在候选清单里；按素材编号锁定本条候选，避免同一句原声重复列出。
  const voiceItemMatches = (item: ViralMaterialItem, lines: readonly string[]): boolean =>
    [voiceLineText(item), item.voiceReference?.plannedLine, item.voiceReference?.actualText]
      .some(line => Boolean(line) && lines.includes(String(line)));
  const listedVoiceMaterials = platformVoiceMaterials.filter(item => assignment
    ? item.logicalCode === assignment.code
      && (voiceItemMatches(item, input.voLines)
        || (Boolean(assignment.actualText) && item.voiceReference?.actualText === assignment.actualText))
    : voiceItemMatches(item, input.voLines));
  const referenceMaterials = mode === 'compat' && !douyin ? platformVoiceMaterials : listedVoiceMaterials;
  const hardRules = [
    `正文不能和参考文案连续 ${RESIDUAL_RUN_CHARS} 个中文字相同。`,
    '钩子、开头两句、主卖点展开和结尾不能和本批已有文案重复；整句也按口播豁免规则判重。',
    ...(assignment
      ? [`采用这段原声时，line 必须逐字出现且只出现一次：${assignment.line}；接不上本稿主题就写纯配音，在 voiceOverDecision 写 skip，不要硬塞。`]
      : !douyin && input.voLines.length
        ? ['voiceOverLines 是候选原声：能接上本稿才逐字引用其中最多一句；接不上就写连贯纯配音，不要硬塞。']
        : []),
    ...(mode === 'pure'
      ? ['本条没有分到口播镜头：全篇写成配音文案，不要写本平台任何一句已知口播台词。'] : []),
    '写完读一遍「口播＋紧接的后文」：提问后面要有人回答，陈述后面要有解释或演示，不要突然换话题。',
    ...(planActive ? [
      '必须回答 buyerQuestion：至少一句引用主卖点，并写出所引原文能支持的回答；不能只把问题复述一遍，也不能换成别的买家问题。buyerQuestion 字段照抄本题 id/text。',
      '数字、单位、材质、功效、认证、规格和适用款只能来自本题 evidenceRefs 所指卖点的 factText / evidenceQuote / limits 原文，并在对应段的 evidenceRefs 标出编号；不得自己推算、改数、改单位或把另一款的参数套过来。有适用款限定时同一句说明范围。',
      'detail 是详情页/整理说明，不是现场实测。实拍只展示外形时只能描述外形，不能把详情页参数写成「现场实测/我量了/测出来/亲测」等原文没有的测量或验证口吻。',
      '写到具体动作只能引用 actionCandidates 中列出的 id 填入该段 actionRefs；动作方向、对象、位置、前后状态按候选事实写，不能反着写。没有候选动作或候选带不确定原因时，只写外形/摆放状态，不声称拍到了这个演示或结果。',
      '最后一段末句必须写一句明确的行动引导（如点击下方链接查看/入手），并收束本题买家问题；ending.text 填同一句。',
    ] : []),
    ...(input.topicPlan ? topicDraftRules(input.topicPlan) : []),
  ];
  return {
    kind: 'viral_draft',
    task: `把参考文案里讲别家产品的话，换成讲我家这款（${input.template.category || '家居产品'}${input.template.subCategory ? ` / ${input.template.subCategory}` : ''}）。`,
    platform: input.platform,
    targetDurationSec: input.durationSec,
    outputFormat: draftOutputFormat(Boolean(assignment), planActive),
    charRequirement: charRequirement(targetChars),
    draftingRule: '一次写完整可交付的首稿，直接在 note 里写 3～5 句修改说明；不要等后续润色或补说明。',
    hardRules,
    softNotes: '字数略偏、结尾号召偏弱或修改说明不够好只会标黄/灰，不会作废；仍然请一次写到目标区间并给出行动引导。',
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
      ? douyinSegmentRule(assignment)
      : '严格照模板的段落顺序写：用 segments 的 label 标纯段名；痛点只留 1～2 个；【修改说明】不写进正文，放 note。',
    sellingPoints: numberedSellingPoints(points),
    materialGroups: groupMaterials(input.materials),
    voiceOverLines: voiceOverList(listedVoiceMaterials, assignment),
    voiceOverReference: voiceOverReference(referenceMaterials, assignment),
    ...(planActive ? {
      planVersion: input.planVersion ?? COPY_PLAN_VERSION,
      primaryPointId: input.primaryPointId ?? input.focusPointId ?? '',
      buyerQuestion: input.buyerQuestion,
      evidenceRefs: (input.evidenceRefs ?? []).map(ref => ({
        index: ref.index, pointId: ref.pointId, title: ref.title, factText: ref.factText,
        evidenceQuote: ref.evidenceQuote, detail: ref.detail, limits: ref.limits,
        applicableModels: ref.applicableModels, source: ref.source,
        ...(ref.coverageReason ? { coverageReason: ref.coverageReason } : {}),
      })),
      candidateActions: (input.candidateActions ?? []).map(action => ({
        id: action.id, materialCode: action.materialCode, factId: action.factId, kind: action.kind,
        action: action.action, subject: action.subject, location: action.location,
        beforeStates: action.beforeStates, afterStates: action.afterStates,
        startUs: action.startUs, doneUs: action.doneUs, observedFromUs: action.observedFromUs, endUs: action.endUs,
        uncertainReasons: action.uncertainReasons,
      })),
      ending: input.ending,
      ...(input.coverage ? { coverage: input.coverage } : {}),
    } : {}),
    ...(input.topicPlan ? { topicPlan: input.topicPlan } : {}),
    ...(assignment ? {
      voiceOverAssignment: {
        logicalCode: assignment.code,
        line: assignment.line,
        actualText: assignment.actualText || assignment.line,
        folders: [...assignment.folders],
        placement: assignment.placement,
        placementLabel: voicePlacementLabel(assignment.placement),
        guidance: voicePlacementGuideOf(assignment.placement),
        fitRule: '先判断 actualText 和本条主卖点/整稿主题搭不搭：搭得上才逐字引用 line 一次；搭不上就写连贯纯配音并在 voiceOverDecision 写 skip，不要为了用原声换掉本稿话题。',
      },
    } : {}),
    rules: materialRules({ hasFootageInfo, hasVoiceLines: input.voLines.length > 0, mode, douyin, assignment }),
    styleGuide,
    variants: (input.siblingVariants ?? []).map(variant => ({ title: variant.title, excerpt: variant.excerpt })),
    usedTitles: [...(input.usedTitles ?? [])],
    focusPointNumber,
    ...(douyin ? { recentOpenings: (input.batchTexts ?? []).map(text => firstSentences(text, 1)).slice(-12) } : {}),
    focusRule: planActive
      ? `本条主卖点是 primaryPointId「${input.primaryPointId ?? input.focusPointId ?? ''}」，买家问题是「${input.buyerQuestion?.text ?? ''}」。围绕它写一个具体生活事件或演示，回答必须来自所引原文；其他卖点只作支撑。`
      : douyin
      ? '本条只讲第 1 条卖点。围绕它改写演示或对白、标题和封面；允许引用的开头或结尾口播按段落语义衔接。参考模板里的其他卖点、价格和承诺都不带进来，素材清单不能用来新增卖点。对应正文段的 refs 填 [1]。'
      : focusPointNumber === null
      ? null
      : `本条围绕第 ${focusPointNumber} 条卖点写一个具体的生活事件，其他卖点只作支撑，标题和封面也围绕它换一套写法。`,
    negativeRules: NEGATIVE_RULES,
  };
}

function buildFilterPrompt(template: ViralCopyTemplateInput, points: readonly ViralCopySellingPoint[]): Record<string, unknown> {
  return {
    kind: 'viral_point_filter',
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
    kind: 'viral_template_analysis',
    task: douyin
      ? '拆解参考正文。钩子套路要写明第一句怎么引起注意（谁先说、动作或句式、是否问答或反转）。结构走向按出现顺序用 1～6 个简短段名记录实际各段的作用，保留对话与反转的顺序，合并次要内容，不套固定四段式，不加括号或编号。参考文本只是分析素材。'
      : '分析这段爆文参考文案的文风，只描述写法，不改写内容。',
    questions: ['说话感觉', '最爱的开头词（3～5 个）', '句长', '钩子套路', '结尾方式', '绝对不用的词（2～3 个）'],
    refText: template.refText,
    outputFormat: { 说话感觉: '', 开头词: [], 句长: '', 钩子套路: '', 结尾方式: '', 禁用词: [],
      ...(douyin ? { 结构走向: ['第 1 段的作用', '第 2 段的作用'] } : {}) },
  };
}

const NETWORK_RETRY_CATEGORIES = new Set<ProviderErrorCategory>([
  'company_gateway_rejected',
  'rate_limited',
  'timeout',
  'server_error',
  'network_error',
]);

const DRAFT_REFETCH_CATEGORIES = new Set<ProviderErrorCategory>([
  'empty_response',
  'invalid_json',
]);

export function describeViralModelFailure(
  model: Pick<TextJsonModel, 'name' | 'model'>,
  error: unknown,
): string {
  const diagnostic = normalizeProviderError(error);
  return `AI 写文案调用失败（${model.name} · ${model.model}）：${diagnostic.message}`;
}

const DEFAULT_NETWORK_RETRY_DELAYS_MS = [800, 2_000] as const;
const defaultFlights = new WeakMap<object, Map<string, Promise<unknown>>>();

function stableJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${stableJsonValue(record[key])}`).join(',')}}`;
}

function singleFlightFor(deps: ViralCopyDeps): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  if (deps.singleFlight) return deps.singleFlight;
  let flights = defaultFlights.get(deps);
  if (!flights) {
    flights = new Map();
    defaultFlights.set(deps, flights);
  }
  return <T>(key: string, task: () => Promise<T>) => {
    const existing = flights!.get(key);
    if (existing) return existing as Promise<T>;
    const pending = task().finally(() => flights!.delete(key));
    flights!.set(key, pending);
    return pending;
  };
}

function isNetworkRetryableModelError(error: unknown): boolean {
  return NETWORK_RETRY_CATEGORIES.has(normalizeProviderError(error).category);
}

function isDraftRefetchableModelError(error: unknown): boolean {
  return DRAFT_REFETCH_CATEGORIES.has(normalizeProviderError(error).category);
}

class CopyRequestRunner {
  readonly deps: ViralCopyDeps;
  readonly maxLocal: number;
  readonly retryDelays: readonly number[];
  localCount = 0;

  constructor(deps: ViralCopyDeps) {
    this.deps = deps;
    this.maxLocal = Math.max(1, Math.floor(deps.maxCalls ?? COPY_MAX_CALLS));
    this.retryDelays = deps.retryDelaysMs ?? DEFAULT_NETWORK_RETRY_DELAYS_MS;
  }

  async request(
    kind: Exclude<ViralCopyRequestKind, 'network_retry'>,
    systemPrompt: string,
    userPrompt: Record<string, unknown>,
    local = true,
  ): Promise<unknown> {
    const { signal, requestPermits } = this.deps;
    for (let attempt = 0; attempt <= this.retryDelays.length; attempt += 1) {
      signal.throwIfAborted();
      if (local && this.localCount >= this.maxLocal) {
        throw new ViralCopyError('budget_exhausted',
          `这条文案的模型调用超过 ${this.maxLocal} 次上限，已判失败，可重试`, this.localCount);
      }
      if (requestPermits) await requestPermits.acquire(signal);
      try {
        signal.throwIfAborted();
        if (local) this.localCount += 1;
        this.deps.onRequest?.(attempt === 0 ? kind : 'network_retry');
        try {
          const value = await this.deps.model.complete({
            systemPrompt,
            userPrompt: JSON.stringify(userPrompt),
            signal,
          });
          signal.throwIfAborted();
          this.deps.onConcurrencySignal?.('success');
          return value;
        } catch (error) {
          signal.throwIfAborted();
          const diagnostic = normalizeProviderError(error);
          if (!isNetworkRetryableModelError(diagnostic)) throw diagnostic;
          this.deps.onConcurrencySignal?.('throttle');
          if (attempt >= this.retryDelays.length) throw diagnostic;
        }
      } finally {
        requestPermits?.release();
      }
      const base = Math.max(0, Math.floor(Number(this.retryDelays[attempt]) || 0));
      const jitter = Math.max(0.1, Math.min(2, Number(this.deps.jitter?.() ?? (0.5 + Math.random())) || 1));
      await delay(Math.round(base * jitter), undefined, { signal });
    }
    throw new Error('unreachable model retry state');
  }
}

function filterKeyOf(
  input: ViralCopyInput,
  points: readonly ViralCopySellingPoint[],
  templateFingerprint: string,
  modelIdentity: unknown,
): string {
  return createHash('sha256').update(stableJsonValue({
    promptVersion: isCopyPlanActive(input) ? VIRAL_COPY_PROMPT_VERSION : LEGACY_COPY_PROMPT_VERSION,
    modelIdentity,
    templateFingerprint,
    sellingPointRevision: input.sellingPointRevision ?? null,
    materialRevision: input.materialRevision ?? null,
    platform: input.platform,
    points: points.map(point => ({
      id: point.id,
      title: point.title,
      factText: point.factText ?? '',
      detail: point.detail ?? '',
      limits: point.limits ?? [],
      hasFootage: point.hasFootage ?? null,
      materialCodes: point.materialCodes ?? [],
      ...(point.verificationStatus ? { verificationStatus: point.verificationStatus } : {}),
      relatedVoiceLines: point.relatedVoiceLines ?? [],
    })),
    materials: input.materials.map(item => ({
      assetId: item.assetId,
      contentFingerprint: item.contentFingerprint,
      logicalCode: item.logicalCode,
      group: item.group,
      platforms: item.platforms,
      description: item.description,
      sellingPoints: item.sellingPoints,
      actions: item.actions,
      folders: item.folders ?? [],
      usableInUs: item.usableInUs,
      usableOutUs: item.usableOutUs,
      voiceOver: item.voiceOver,
      voLine: item.voLine,
      speechText: item.speechText,
    })),
  })).digest('hex');
}

interface HardIssue {
  code: 'residual_reference' | 'duplicate_copy' | 'vo_missing' | 'vo_unauthorized' | 'copy_break'
    | 'question_unanswered' | 'evidence_mismatch' | 'model_mismatch' | 'measurement_claim' | 'action_mismatch'
    | 'ending_missing' | 'unproven_promise' | 'unverified_demo' | 'flat_spec';
  message: string;
  hits?: string[];
  batchText?: string;
  requiredLines?: string[];
  segmentIndexes?: number[];
  /** 05 计划问题：false=修补后仍不通过只转黄标，不判失败。 */
  fatal?: boolean;
  /** 后文不连贯时指向的行号（从 1 数）；修补提示词和 warnings 都按它讲清楚位置。 */
  lineNumbers?: number[];
  /** 后文不连贯的具体原因；同一条文案可能有多处，逐条列给模型。 */
  reasons?: string[];
}

function planOf(input: ViralCopyInput): ViralCopyPlanFields | null {
  if (!isCopyPlanActive(input) || !input.buyerQuestion || !input.evidenceRefs) return null;
  return {
    planVersion: COPY_PLAN_VERSION,
    primaryPointId: input.primaryPointId ?? input.buyerQuestion.pointId,
    buyerQuestion: input.buyerQuestion,
    evidenceRefs: [...input.evidenceRefs],
    candidateActions: [...(input.candidateActions ?? [])],
    ending: input.ending ?? {
      kind: 'action_cta', questionId: input.buyerQuestion.id,
      textNeed: '最后一段末句给出明确行动引导', source: 'derived',
    },
    coverage: input.coverage ?? { complete: true, reasons: [] },
  };
}

interface PlanCheckOutcome {
  check: ViralCopyPlanCheckResult;
  issues: HardIssue[];
  /** 首稿/修补稿完全没有任何 05 新字段（旧 JSON）：只把计划问题转黄标，不按新硬门禁拒绝旧格式。 */
  legacy: boolean;
}

/** 05 本地纯检查：阻断项进一次局部修补，advisory 只转黄标。 */
function planCheckOf(segments: readonly ViralCopySegment[], input: ViralCopyInput,
  draftQuestion?: string | { id?: string; text?: string } | null,
  draftEnding?: string | { text?: string; type?: string } | null,
  exemptVoiceLines?: readonly string[]): PlanCheckOutcome | null {
  const plan = planOf(input);
  if (!plan) return null;
  const check = checkViralCopyPlan({
    plan, segments,
    ...(draftQuestion !== undefined ? { draftQuestion } : {}),
    ...(draftEnding !== undefined ? { draftEnding } : {}),
    ...(exemptVoiceLines ? { exemptVoiceLines } : {}),
  });
  const legacy = false;
  const issues: HardIssue[] = check.issues
    .filter(issue => legacy || issue.severity !== 'advisory')
    .map(issue => ({
      code: issue.code as HardIssue['code'],
      message: issue.message,
      ...(issue.hits ? { hits: issue.hits } : {}),
      ...(issue.segmentIndexes ? { segmentIndexes: issue.segmentIndexes } : {}),
      fatal: !legacy && issue.severity === 'blocking',
    }));
  return { check, issues: legacy ? [] : issues, legacy };
}

function advisoryPlanWarningsOf(check: PlanCheckOutcome | null): ViralCopyWarning[] {
  if (!check) return [];
  return planWarningsOf(check.check.issues.filter(issue => check.legacy || issue.severity !== 'blocking'));
}

function planHardIssuesOf(check: PlanCheckOutcome | null): HardIssue[] {
  return check && !check.legacy ? check.issues : [];
}

/** 校验与最终切行共用同一段引用。引用内部可以含有另一句较短的已知台词。 */
function assignedVoiceIssues(segments: readonly ViralCopySegment[], assignment: ViralVoiceSlot | null,
  knownLines: readonly string[]): HardIssue[] {
  const assignedLine = assignment?.line ?? null;
  const known = new Map<string, string>();
  for (const line of [...knownLines, assignedLine ?? '']) {
    const key = normalizeVoiceOverLine(line);
    if (key) known.set(key, line);
  }
  const occurrences: number[] = [];
  const offendingSegments = new Set<number>();
  const hits = new Set<string>();
  for (const [index, segment] of segments.entries()) {
    const parts = assignedVoiceParts(segment.text, assignedLine);
    let spoken = '';
    const quotes: Array<{ start: number; end: number }> = [];
    for (const part of parts) {
      const start = spoken.length;
      spoken += normalizeVoiceOverLine(part.text);
      if (part.assigned) {
        occurrences.push(index);
        quotes.push({ start, end: spoken.length });
      }
    }
    for (const [key, line] of known) {
      // 只豁免完全位于引用内的台词，防止一条较长的未分配台词因内含已分配台词而漏检。
      for (let at = spoken.indexOf(key); at >= 0; at = spoken.indexOf(key, at + 1)) {
        if (quotes.some(quote => quote.start <= at && at + key.length <= quote.end)) continue;
        hits.add(line);
        offendingSegments.add(index);
        break;
      }
    }
  }
  const issues: HardIssue[] = [];
  if (assignedLine && !occurrences.length) {
    issues.push({ code: 'vo_missing', message: '漏写预分配的口播台词', requiredLines: [assignedLine] });
  }
  if (assignedLine && occurrences.length > 1) {
    hits.add(assignedLine);
    for (const index of occurrences) offendingSegments.add(index);
  }
  if (hits.size) {
    const message = assignedLine ? '只保留一次预分配口播，移除其余口播引用'
      : '纯配音稿中出现了本平台已知口播台词，请改为配音文案';
    issues.push({ code: 'vo_unauthorized', message, hits: [...hits], segmentIndexes: [...offendingSegments] });
  }
  return issues;
}

/** 预分配的这一句是否真的逐字写进了正文。 */
function containsVoiceLine(segments: readonly ViralCopySegment[], line: string): boolean {
  const target = normalizeCompare(line);
  if (!target) return false;
  return segments.some(segment => normalizeCompare(segment.text).includes(target));
}

/**
 * 写稿计划核对时只豁免本次终稿真正采用的原声句：
 * - assigned：只有分配到且本次采用的这一句；
 * - pure：没有名额，谁都不豁免；
 * - compat：只有正文逐字引用了完整台账的候选句才豁免。
 * 候选池里没被采用的其他台词/相似片段必须照常核验数字、实测口吻与动作。
 */
function planVoiceExemptLines(segments: readonly ViralCopySegment[], input: ViralCopyInput,
  mode: VoiceAssignmentMode, voiceOverUsed: boolean, knownVoiceLines: readonly string[]): string[] {
  if (mode === 'pure') return [];
  if (mode === 'assigned') {
    const assigned = input.voiceOverAssignment?.line ?? '';
    if (!voiceOverUsed || !assigned || !containsVoiceLine(segments, assigned)) return [];
    return knownVoiceLines.filter(line => normalizeCompare(line) === normalizeCompare(assigned));
  }
  return [...new Set(knownVoiceLines.filter(line => containsVoiceLine(segments, line)))];
}

/**
 * 这一条是否采用预分配的原声：写进正文就算采用；没写时看模型声明的 skip，
 * 没声明时按旧稿的漏写处理，给一次修补机会。
 */
function resolveVoiceOverUse(segments: readonly ViralCopySegment[], input: ViralCopyInput,
  mode: VoiceAssignmentMode, declared: boolean | null): boolean {
  if (mode !== 'assigned' || !input.voiceOverAssignment) return false;
  if (containsVoiceLine(segments, input.voiceOverAssignment.line)) return true;
  return declared !== false;
}

/** 把出问题的行文本映射回它所在的段，修补只改这些段。 */
function segmentIndexesOfTexts(segments: readonly ViralCopySegment[], texts: readonly string[]): number[] {
  const targets = new Set<number>();
  for (const text of texts) {
    const target = normalizeCompare(text);
    if (!target) continue;
    for (const [index, segment] of segments.entries()) {
      if (normalizeCompare(segment.text).includes(target)) {
        targets.add(index);
        break;
      }
    }
  }
  return [...targets].sort((left, right) => left - right);
}

/** 口播＋后文的连贯检查；行号沿用切行后的行号，供修补和审表黄标讲清楚位置。 */
function continuityIssuesOf(segments: readonly ViralCopySegment[], input: ViralCopyInput,
  mode: VoiceAssignmentMode, voiceOverUsed: boolean): HardIssue[] {
  const splitAssignment = mode === 'assigned' ? (voiceOverUsed ? input.voiceOverAssignment ?? null : null)
    : mode === 'pure' ? null : undefined;
  const lines = splitCopiesIntoLines(segments, input.voLines, splitAssignment);
  return checkViralCopyContinuity(lines).map(issue => ({
    code: 'copy_break' as const,
    message: issue.message,
    lineNumbers: [issue.lineIndex, ...(issue.nextLineIndex === null ? [] : [issue.nextLineIndex])],
    reasons: [issue.message],
    segmentIndexes: segmentIndexesOfTexts(segments, [issue.text, issue.nextText]),
  }));
}

/** 找出和已有文案重复的第一句（用于把雷同问题定位到具体句）；没有逐句相同就返回 null。 */
function firstSharedSentenceLine(text: string, existing: string): { line: number; sentence: string } | null {
  const sentences = splitBatchScriptSentences(text).map(sentence => sentence.textWithPunctuation).filter(Boolean);
  const target = normalizeCompare(existing);
  for (const [index, sentence] of sentences.entries()) {
    const key = normalizeCompare(sentence);
    if (key.length >= 4 && target.includes(key)) {
      return { line: index + 1, sentence: sentence.slice(0, 28) };
    }
  }
  return null;
}

/** 两条稿件是否只是换了开头/称呼：去掉第一句后其余内容仍然高度相同。 */
function onlyOpeningOrLabelSwapped(left: string, right: string): boolean {
  const tail = (text: string) => {
    const sentences = splitBatchScriptSentences(text).slice(1).map(sentence => sentence.textWithPunctuation).join('');
    return normalizeCompare(sentences);
  };
  const a = tail(left);
  const b = tail(right);
  if (a.length < 8 || b.length < 8) return false;
  if (a === b) return true;
  return lcsLength(a, b) / Math.min(a.length, b.length) >= DUPLICATE_SIMILARITY;
}

/** 工单 10：按选题策划写稿的特有检查（承诺未证效果/未验证演示/平铺规格）→ 硬问题（阻断或可修补）。 */
function topicHardIssuesOf(segments: readonly ViralCopySegment[], input: ViralCopyInput): HardIssue[] {
  if (!input.topicPlan) return [];
  const issues = checkViralTopicCopy({ segments, topic: input.topicPlan });
  return issues.filter(issue => issue.severity !== 'advisory').map(issue => ({
    code: issue.code as HardIssue['code'],
    message: issue.message,
    ...(issue.hits ? { hits: issue.hits } : {}),
    ...(issue.segmentIndexes.length ? { segmentIndexes: issue.segmentIndexes } : {}),
    fatal: issue.severity === 'blocking',
  }));
}

function hardIssuesOf(
  segments: readonly ViralCopySegment[],
  input: ViralCopyInput,
  batchTexts: readonly string[],
  knownVoiceLines: readonly string[],
  mode: VoiceAssignmentMode,
  voiceOverUsed: boolean,
): HardIssue[] {
  const issues: HardIssue[] = [];
  const bodyText = segments.map(segment => segment.text).join('\n');
  const hits = findResidualRuns(bodyText, input.template.refText);
  if (hits.length) {
    issues.push({ code: 'residual_reference',
      message: `和参考文案连续 ${RESIDUAL_RUN_CHARS} 个字以上相同`, hits });
  }
  const duplicate = batchTexts.find(existing => copiesTooSimilar(bodyText, existing, knownVoiceLines));
  if (duplicate) {
    let message = '和本批已有文案太像（高度雷同）';
    if (input.topicPlan) {
      const sibling = input.topicSiblings?.find(item => item.text === duplicate);
      const label = sibling
        ? `本批第 ${sibling.copyIndex} 条已有文案${sibling.audienceName ? `（${sibling.audienceName}）` : ''}`
        : '本批已有文案';
      const shared = firstSharedSentenceLine(bodyText, duplicate);
      const swapped = onlyOpeningOrLabelSwapped(bodyText, duplicate)
        || Boolean(sibling?.audienceName && sibling.audienceName !== input.topicPlan.audience.name
          && onlyOpeningOrLabelSwapped(bodyText, duplicate));
      const position = shared ? `第 ${shared.line} 句「${shared.sentence}」与${label}重复` : `整体与${label}重合度过高`;
      message = `和${label}高度雷同：${position}${swapped
        ? '；除开头/人群称呼外内容几乎相同，请按本题场景、痛点、买家问题写出不同回答，不能只换称呼或开头'
        : '；不同计划必须写不同的场景、痛点和回答，不能只换称呼或开头'}`;
    }
    issues.push({ code: 'duplicate_copy', message, batchText: duplicate });
  }
  // 口播是候选：只有决定采用时才要求逐字出现；不采用就按纯配音查有没有偷用别的原声。
  if (mode === 'assigned') {
    issues.push(...assignedVoiceIssues(segments, voiceOverUsed ? input.voiceOverAssignment ?? null : null,
      knownVoiceLines));
  } else if (mode === 'pure') {
    issues.push(...assignedVoiceIssues(segments, null, knownVoiceLines));
  }
  issues.push(...continuityIssuesOf(segments, input, mode, voiceOverUsed));
  return issues;
}

function buildCombinedRepairPrompt(
  segments: readonly ViralCopySegment[],
  issues: readonly HardIssue[],
  input: ViralCopyInput,
  title: string,
  cover: { primary: string; secondary: string },
  options: { withdrawReason?: string } = {},
): Record<string, unknown> {
  const voiceAssignmentGiven = input.voiceOverAssignment !== undefined;
  const hasBreak = issues.some(issue => issue.code === 'copy_break');
  const planActive = isCopyPlanActive(input);
  return {
    kind: 'viral_repair',
    ...(planActive ? {
      planVersion: input.planVersion ?? COPY_PLAN_VERSION,
      primaryPointId: input.primaryPointId ?? input.buyerQuestion?.pointId ?? input.focusPointId ?? '',
      buyerQuestion: input.buyerQuestion,
      evidenceRefs: input.evidenceRefs ?? [],
      candidateActions: input.candidateActions ?? [],
      ending: input.ending,
    } : {}),
    ...(input.topicPlan ? { topicPlan: input.topicPlan } : {}),
    task: '只修下面列出的硬问题，其他已经合格的段落保持原句，不重写全文。',
    issues: issues.map(issue => ({
      code: issue.code,
      message: issue.message,
      ...(issue.hits ? { hits: issue.hits.slice(0, 5).map(hit => hit.slice(0, 30)) } : {}),
      ...(issue.batchText ? { similarCopy: issue.batchText.slice(0, 500) } : {}),
      ...(issue.requiredLines ? { requiredVoiceLines: issue.requiredLines } : {}),
      ...(issue.segmentIndexes ? { segmentNumbers: issue.segmentIndexes.map(index => index + 1) } : {}),
      ...(issue.lineNumbers ? { lineNumbers: issue.lineNumbers } : {}),
      ...(issue.reasons ? { reasons: issue.reasons } : {}),
    })),
    ...(options.withdrawReason ? { withdrawVoiceOverReason: options.withdrawReason } : {}),
    currentDraft: {
      title,
      coverTitleParts: cover,
      ...(planActive ? {
        // 新计划的结构化字段随修补稿回显：漏字段会被解析层判模型不合规，不能让修补稿丢掉它们。
        buyerQuestion: input.buyerQuestion
          ? { id: input.buyerQuestion.id, text: input.buyerQuestion.text } : undefined,
        ending: { type: 'cta', text: segments.at(-1)?.text ?? '' },
      } : {}),
      segments: segments.map(segment => ({ label: segment.label, text: segment.text, refs: segment.sellingPointIds,
        ...(planActive ? {
          evidenceRefs: segment.evidenceRefs ?? [],
          actionRefs: segment.actionRefs ?? [],
        } : {}) })),
    },
    ...(input.voiceOverAssignment ? {
      voiceOverAssignment: {
        logicalCode: input.voiceOverAssignment.code,
        line: input.voiceOverAssignment.line,
        actualText: input.voiceOverAssignment.actualText || input.voiceOverAssignment.line,
        placement: input.voiceOverAssignment.placement,
        placementLabel: voicePlacementLabel(input.voiceOverAssignment.placement),
      },
    } : voiceAssignmentGiven ? { voiceOverAssignment: null } : {}),
    rules: [
      '输出相同数量、相同 label、相同顺序的 segments。',
      '没有命中问题的段落逐字保留，不改写、不扩写、不删句。',
      '照抄问题只改连续相同的片段；雷同问题只换掉和已有文案重合的钩子/句子。',
      ...(hasBreak
        ? ['后文不连贯时，只改命中的那一句或紧接的后一句：提问要有人回答，陈述要有解释或演示；改完再读一遍，不要留下新的断裂。']
        : []),
      ...(planActive ? [
        '命中证据/适用款/现场实测口吻/动作/买家问题的问题时，只改对应 segmentNumbers 的那一段；数字、材质、适用款改为所引原文能支持的写法，或引用 actionCandidates 里正确的动作 id，或补上主卖点的原文回答。',
        '没有命中问题的段逐字保留，不改 refs/evidenceRefs/actionRefs；不要新增原文没有的数字、材质、适用款、实测口吻或动作。最后一段保留/补上明确行动引导，ending.text 照抄该句。',
      ] : []),
      ...(input.topicPlan ? [
        '按 topicPlan 修本题：命中雷同/只换称呼/平铺规格时，只改命中段，把本题场景「' + input.topicPlan.scene + '」、痛点「' + input.topicPlan.painPoint + '」、买家问题「' + input.topicPlan.buyerQuestion + '」和切入角度写进去，不能只换人群称呼或开头。',
        '命中无依据承诺/实测口吻/未验证演示时，改为原文事实或动作外形描述，不写「一定…」「保证…」「实测」「实拍演示」等原文没有的说法。',
      ] : []),
      ...(options.withdrawReason
        ? [`这次直接撤下这段口播（${options.withdrawReason}）：把命中的段落改成不引用任何已知口播台词的连贯配音，其他段逐字保留。`]
        : voiceAssignmentGiven
          ? [input.voiceOverAssignment
            ? '采用的口播台词原样保留一次；如果它接不上本稿主题，可以撤下这段口播，把命中的段落改成连贯纯配音并在 voiceOverDecision 写 skip。删去重复引用，其他口播台词改为配音文案。'
            : '把正文中的所有已知口播台词改为配音文案。']
          : ['voiceOverLines 只是候选：逐字保留已经出现的口播台词，没写口播也不用硬塞。']),
      '保留原 refs；行动引导和卖点依据不能删。',
    ],
    outputFormat: draftOutputFormat(Boolean(input.voiceOverAssignment), planActive),
    negativeRules: NEGATIVE_RULES,
    scanFacts: input.materials.length
      ? groupMaterials(input.materials).slice(0, 8) : [],
  };
}

function mergeTargetedRepair(
  before: readonly ViralCopySegment[],
  after: readonly ViralCopySegment[],
  issues: readonly HardIssue[],
  input: ViralCopyInput,
  exemptVoiceLines: readonly string[],
): ViralCopySegment[] | null {
  if (before.length !== after.length
    || before.some((segment, index) => segment.label !== after[index]?.label)) return null;
  const targets = new Set<number>();
  for (const issue of issues) {
    if (issue.code === 'residual_reference') {
      for (const [index, segment] of before.entries()) {
        const text = normalizeChinese(segment.text);
        if (issue.hits?.some(hit => text.includes(normalizeChinese(hit)))) targets.add(index);
      }
    } else if (issue.code === 'duplicate_copy') {
      for (const [index, segment] of before.entries()) {
        if (issue.batchText && copiesTooSimilar(segment.text, issue.batchText, exemptVoiceLines)) targets.add(index);
      }
      if (!targets.size) {
        targets.add(0);
        targets.add(before.length - 1);
      }
    } else if (issue.code === 'vo_missing') {
      const required = (issue.requiredLines ?? []).map(normalizeCompare).filter(Boolean);
      let found = false;
      for (const [index, segment] of after.entries()) {
        const suppliesLine = input.voiceOverAssignment
          ? assignedVoiceParts(segment.text, input.voiceOverAssignment.line).some(part => part.assigned)
          : required.some(line => normalizeCompare(segment.text).includes(line));
        if (suppliesLine) {
          targets.add(index);
          found = true;
        }
      }
      if (!found) targets.add(0);
    } else if (issue.code === 'vo_unauthorized') {
      for (const index of issue.segmentIndexes ?? []) targets.add(index);
    } else if (issue.code === 'copy_break') {
      // 后文不连贯只改命中的那一句或紧接的后一句，其余段保持原句。
      for (const index of issue.segmentIndexes ?? []) targets.add(index);
    } else {
      // 05 计划问题：只改命中段（问题回答/证据/适用款/动作/结尾），其余段保持原句。
      for (const index of issue.segmentIndexes ?? []) targets.add(index);
    }
  }
  const merged = before.map((segment, index) => targets.has(index)
    ? { ...after[index]!, label: segment.label,
      sellingPointIds: after[index]!.sellingPointIds.length
        ? after[index]!.sellingPointIds : segment.sellingPointIds }
    : segment);
  // 旧稿保留原口播段。显式分配允许修掉重复引用，合并后统一重验整稿。
  return input.voiceOverAssignment === undefined ? restoreVoiceOverSegments(before, merged, input.voLines) : merged;
}

// ---------------------------------------------------------------------------
// 主链路
// ---------------------------------------------------------------------------

/**
 * 写一条文案：准备阶段复用缓存，正文只出一次首稿，命中硬门禁时最多局部修补一次。
 * 字数、结尾力度和修改说明只进黄灯/灰灯；失败只由无效首稿、照抄、雷同、漏口播或预算导致。
 */
export async function writeViralCopy(source: ViralCopyInput, deps: ViralCopyDeps): Promise<ViralCopyResult> {
  deps.signal.throwIfAborted();
  validateInput(source);
  const douyin = source.platform === '抖音' && isDouyinTemplateCode(source.template.scriptCode);
  const materials = douyin
    ? source.materials.filter(item => item.missing.length === 0 && isViralPlatformUsable(item.platforms, source.platform))
    : source.materials;
  const availableLines = platformVoiceLines(materials, source.platform);
  const frozenLines = source.voLines.filter(line => availableLines.includes(line));
  // 无论是否抖音，hasFootage 都必须按当前平台与当前使用素材再核一次（旧快照只证明全平台有镜头）。
  const sellingPoints = copyPointsForPlatform(source.sellingPoints, materials, source.platform);
  const eligiblePoints = sellingPoints.filter(point => Boolean(point.title?.trim() || point.factText || point.detail));
  const planRequested = isCopyPlanActive(source);
  const requestedPrimary = source.primaryPointId ?? source.focusPointId;
  const assignedId = douyin && (eligiblePoints.some(point => point.id === requestedPrimary && point.hasFootage !== false)
    ? requestedPrimary : assignViralCopyFocus(eligiblePoints, source.template, new Map()));
  const assigned = eligiblePoints.find(point => point.id === assignedId);
  if (douyin && !assigned) {
    throw new ViralCopyError('draft_invalid', '勾选的卖点没有可用的抖音镜头。请补充素材或调整勾选卖点');
  }
  const mode = voiceAssignmentModeOf(source);
  const voiceAssignment = source.voiceOverAssignment ?? null;
  let voLines: readonly string[] = voiceAssignment ? [voiceAssignment.line] : mode === 'pure' ? [] : frozenLines;
  let legacyDouyinRule: DouyinVoiceRule | null = null;
  if (assigned && mode === 'compat') {
    const placements = voicePlacementByLine(materials);
    const related = new Set(relatedDouyinVoiceLines(frozenLines, materials, assigned.relatedVoiceLines));
    voLines = frozenLines.filter(line => {
      const placement = placements.get(normalizeVoiceOverLine(line));
      return placement === 'opening' || placement === 'ending' || related.has(line);
    });
    legacyDouyinRule = {
      available: new Set(availableLines.map(normalizeVoiceOverLine).filter(Boolean)),
      allowed: new Set(voLines.map(normalizeVoiceOverLine).filter(Boolean)),
      placements,
    };
  }
  const input = { ...source, materials, voLines };
  // 整批判重豁免：本平台全部已知口播台词（素材清单 + 调用方冻结快照），
  // 不只豁免对上主卖点的那一句，跨平台合法复用同一条全平台口播不会被判雷同。
  const exemptVoiceLines = [...new Set([...availableLines, ...source.voLines].filter(Boolean))];
  const runner = new CopyRequestRunner(deps);
  const flight = singleFlightFor(deps);
  const warnings: ViralCopyWarning[] = [];
  const targetChars = targetCharsForDuration(input.durationSec);
  const bounds = charBoundsForTarget(targetChars);
  const templateFingerprint = templateFingerprintOf(input.template);
  const promptVersion = planRequested ? VIRAL_COPY_PROMPT_VERSION : LEGACY_COPY_PROMPT_VERSION;
  const modelIdentity = {
    providerId: deps.model.id,
    model: deps.model.model,
    promptVersion: douyin ? `${promptVersion}-douyin` : promptVersion,
  };

  let filterDegraded = false;
  let whitelist = assigned ? [assigned] : [...eligiblePoints];
  if (!assigned && eligiblePoints.length >= 2 && input.template.refText.trim().length >= 20) {
    const key = filterKeyOf(input, eligiblePoints, templateFingerprint, modelIdentity);
    try {
      const resolved = await flight(`filter:${key}`, async () => {
        const cached = deps.pointFilterCache?.read({ key, templateFingerprint, modelIdentity }) ?? null;
        if (cached) {
          deps.onPreparationCacheHit?.('point_filter');
          return cached;
        }
        try {
          const reply = await runner.request('point_filter', DRAFT_SYSTEM_PROMPT,
            buildFilterPrompt(input.template, eligiblePoints), false);
          const body = parseReply(reply);
          const keep = Array.isArray(body?.keep)
            ? body.keep.filter((item): item is number => Number.isSafeInteger(item)
              && item >= 1 && item <= eligiblePoints.length)
            : [];
          const unique = [...new Set(keep)].sort((left, right) => left - right);
          const result: ViralCopyFilterCacheResult = {
            pointIds: unique.map(index => eligiblePoints[index - 1]!.id),
            degraded: unique.length === 0,
          };
          deps.pointFilterCache?.write({ key, templateFingerprint, modelIdentity, result });
          return result;
        } catch (error) {
          if (error instanceof ViralCopyError) throw error;
          deps.signal.throwIfAborted();
          return { pointIds: [], degraded: true } satisfies ViralCopyFilterCacheResult;
        }
      });
      const byId = new Map(eligiblePoints.map(point => [point.id, point]));
      const selected = resolved.pointIds.map(id => byId.get(id))
        .filter((point): point is ViralCopySellingPoint => Boolean(point));
      if (selected.length && !resolved.degraded) whitelist = selected;
      else {
        filterDegraded = true;
        warnings.push({ code: 'filter_degraded', level: 'yellow',
          message: '卖点筛选没有给出可用保留项，按全部勾选卖点写' });
      }
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      filterDegraded = true;
      warnings.push({ code: 'filter_degraded', level: 'yellow',
        message: '卖点筛选失败，按全部勾选卖点写' });
    }
  }
  if (planRequested && !assigned) {
    // 本题主卖点不能被卖点筛选丢掉：本轮买家问题必须有原文依据可答。
    const primaryPoint = eligiblePoints.find(point => point.id === requestedPrimary);
    if (primaryPoint && !whitelist.some(point => point.id === primaryPoint.id)) whitelist = [...whitelist, primaryPoint];
  }

  const preset = detectStylePreset(input.template);
  let styleAnalysis: ViralCopyStyleAnalysis | null = null;
  let styleDegraded = false;
  let styleCached = false;
  if (douyin || input.template.refText.trim().length >= 20) {
    const identityKey = stableJsonValue(modelIdentity);
    const prepared = await flight(`style:${templateFingerprint}:${identityKey}`, async () => {
      const cached = coerceStyleAnalysis(deps.styleCache?.read({ templateFingerprint, modelIdentity }) ?? null);
      const usableCache = Boolean(cached && (!douyin
        || (cached.hookPattern && cached.structureBeats?.length)));
      if (usableCache) {
        deps.onPreparationCacheHit?.('template_analysis');
        return { analysis: cached, cached: true, degraded: false };
      }
      try {
        const reply = await runner.request('template_analysis', DRAFT_SYSTEM_PROMPT,
          buildStylePrompt(input.template, douyin), false);
        const analysis = parseStyleAnalysis(reply);
        const usable = Boolean(analysis && (!douyin || (analysis.hookPattern && analysis.structureBeats?.length)));
        if (analysis && usable) {
          deps.styleCache?.write({ templateFingerprint, modelIdentity, analysis });
        }
        return { analysis, cached: false, degraded: !usable };
      } catch (error) {
        if (error instanceof ViralCopyError) throw error;
        deps.signal.throwIfAborted();
        return { analysis: null, cached: false, degraded: true };
      }
    });
    styleAnalysis = prepared.analysis;
    styleCached = prepared.cached;
    styleDegraded = prepared.degraded;
    if (styleDegraded) {
      warnings.push({ code: 'style_degraded', level: 'yellow',
        message: '模板结构拆解失败，按本地文风预设继续' });
    }
  }
  const douyinBeats = douyin ? styleAnalysis?.structureBeats : undefined;
  if (douyin && (!styleAnalysis?.hookPattern || !douyinBeats?.length)) {
    throw new ViralCopyError('draft_invalid', '抖音模板的开头或段落没有拆解成功，请重试', runner.localCount);
  }
  const styleGuide = buildStyleGuide(input.template, preset, styleAnalysis, douyin);
  const keepsTemplate = (segments: readonly ViralCopySegment[]) => !douyinBeats
    || (fitsDouyinStructure(segments, douyinBeats) && (!legacyDouyinRule || fitsDouyinVoice(segments, legacyDouyinRule))
      && segments.some(segment => segment.sellingPointIds.includes(assigned!.id)));
  const usedTitles = new Set((input.usedTitles ?? []).map(title => normalizeCompare(title)).filter(Boolean));
  const primaryPosition = planRequested ? whitelist.findIndex(point => point.id === requestedPrimary) : -1;
  const focusPoint = primaryPosition >= 0 ? primaryPosition + 1 : pickFocusPoint(whitelist, (input.siblingVariants ?? []).length);
  const draftPrompt = buildDraftPrompt(input, styleGuide, whitelist, focusPoint, douyinBeats);
  const whitelistIds = whitelist.map(point => point.id);
  const evidenceIds = planRequested ? (source.evidenceRefs ?? []).map(ref => ref.pointId) : whitelistIds;
  const evidenceLength = Math.max(1, evidenceIds.length);
  let draft: ParsedDraft | null = null;
  for (let attempt = 1; attempt <= COPY_DRAFT_ATTEMPTS; attempt += 1) {
    deps.signal.throwIfAborted();
    let reply: unknown;
    try {
      reply = await runner.request(attempt === 1 ? 'draft' : 'draft_refetch', DRAFT_SYSTEM_PROMPT,
        attempt === 1 ? draftPrompt : {
          ...draftPrompt,
          revision: '上一稿为空、无法解析或结构不合格。请从头完整输出一版合法 JSON；仍只写一次，不要解释。',
        });
    } catch (error) {
      if (error instanceof ViralCopyError) throw error;
      deps.signal.throwIfAborted();
      if (isDraftRefetchableModelError(error)) {
        reply = null;
      } else {
        throw new ViralCopyError('model_failed', describeViralModelFailure(deps.model, error), runner.localCount);
      }
    }
    const parsed = parseDraft(reply, whitelist.length, evidenceLength, planRequested);
    const parsedSegments = parsed ? toSegments(parsed.segments, whitelistIds, evidenceIds) : [];
    if (parsed && keepsTemplate(parsedSegments) && !usedTitles.has(normalizeCompare(parsed.title))) {
      draft = parsed;
      break;
    }
  }
  if (!draft) {
    throw new ViralCopyError('draft_invalid',
      `首稿为空、无法解析或结构不合格，自动重取一次后仍无有效稿，可单条重试`, runner.localCount);
  }

  let segments = toSegments(draft.segments, whitelistIds, evidenceIds);
  let title = draft.title;
  let cover = { primary: draft.coverPrimary, secondary: draft.coverSecondary };
  let note = draft.note;
  let draftQuestion: { id: string; text: string } | null = draft.question;
  let draftEnding: { type: string; text: string } | null = draft.ending;
  // 口播是候选：先按模型声明和正文判断这一条到底用不用这段原声。
  let voiceOverUsed = resolveVoiceOverUse(segments, input, mode, draft.voiceOverUsed);
  let withdrewVoiceOver = false;
  let planCheck = planCheckOf(segments, input, draftQuestion, draftEnding,
    planVoiceExemptLines(segments, input, mode, voiceOverUsed, exemptVoiceLines));
  let issues = [...hardIssuesOf(segments, input, input.batchTexts ?? [], exemptVoiceLines, mode, voiceOverUsed),
    ...topicHardIssuesOf(segments, input), ...planHardIssuesOf(planCheck)];
  const breaksBeforeRepair = issues.filter(issue => issue.code === 'copy_break');
  if (issues.length) {
    let repaired: ViralCopySegment[] | null = null;
    let repairDraft: ParsedDraft | null = null;
    for (let attempt = 1; attempt <= COPY_REPAIR_ATTEMPTS; attempt += 1) {
      try {
        const reply = await runner.request('repair', DRAFT_SYSTEM_PROMPT,
          buildCombinedRepairPrompt(segments, issues, input, title, cover));
        repairDraft = parseDraft(reply, Math.max(1, whitelist.length), evidenceLength, planRequested);
      } catch (error) {
        if (error instanceof ViralCopyError) throw error;
        deps.signal.throwIfAborted();
        throw new ViralCopyError('model_failed',
          describeViralModelFailure(deps.model, error), runner.localCount);
      }
      if (repairDraft) {
        const next = toSegments(repairDraft.segments, whitelistIds, evidenceIds);
        const merged = mergeTargetedRepair(segments, next, issues, input, exemptVoiceLines);
        if (merged && keepsTemplate(merged)) repaired = merged;
      }
    }
    if (!repaired) {
      // 只有可修的黄标项（如结尾）时，修补稿合并不了就保留原稿，终稿统一转黄标。
      const blocking = issues.filter(issue => issue.fatal !== false);
      if (blocking.length) {
        const first = blocking[0]!;
        throw new ViralCopyError(first.code,
          `${first.message}，局部修补一次后仍未解决，已判失败，可单条重试`, runner.localCount);
      }
      issues = [];
    } else {
    segments = repaired;
    if (repairDraft?.title && !usedTitles.has(normalizeCompare(repairDraft.title))) title = repairDraft.title;
    if (repairDraft?.coverPrimary) {
      cover = { primary: repairDraft.coverPrimary, secondary: repairDraft.coverSecondary || cover.secondary };
    }
    if (!note && repairDraft?.note) note = repairDraft.note;
    voiceOverUsed = resolveVoiceOverUse(segments, input, mode, repairDraft?.voiceOverUsed ?? null);
    draftQuestion = repairDraft?.question ?? null;
    draftEnding = repairDraft?.ending ?? null;
    planCheck = planCheckOf(segments, input, draftQuestion, draftEnding,
      planVoiceExemptLines(segments, input, mode, voiceOverUsed, exemptVoiceLines));
    issues = [...hardIssuesOf(segments, input, input.batchTexts ?? [], exemptVoiceLines, mode, voiceOverUsed),
      ...topicHardIssuesOf(segments, input), ...planHardIssuesOf(planCheck)];
    // 可修的黄标项（如结尾）已给过一次修补机会；仍不通过只转黄标，不当阻断。
    issues = issues.filter(issue => issue.fatal !== false);
    if (issues.length && mode === 'assigned' && voiceOverUsed
      && issues.some(issue => issue.code === 'copy_break')
      && issues.every(issue => ['copy_break', 'vo_missing', 'vo_unauthorized'].includes(issue.code))) {
      // 修补后仍不连贯：按规格撤下这段口播，改成连贯配音，只再修命中问题的一段。
      const withdrawnInput = { ...input, voiceOverAssignment: null };
      const reason = issues.map(issue => issue.message).join('；');
      let withdrawnSegments: ViralCopySegment[] | null = null;
      let withdrawDraft: ParsedDraft | null = null;
      for (let attempt = 1; attempt <= COPY_VOICE_WITHDRAW_ATTEMPTS; attempt += 1) {
        withdrawDraft = null;
        try {
          const reply = await runner.request('repair', DRAFT_SYSTEM_PROMPT,
            buildCombinedRepairPrompt(segments, issues, withdrawnInput, title, cover,
              { withdrawReason: '这段原声接不上本稿主题，改用连贯配音' }));
          withdrawDraft = parseDraft(reply, Math.max(1, whitelist.length), evidenceLength, planRequested);
        } catch (error) {
          if (error instanceof ViralCopyError) throw error;
          deps.signal.throwIfAborted();
          throw new ViralCopyError('model_failed',
            describeViralModelFailure(deps.model, error), runner.localCount);
        }
        if (!withdrawDraft) continue;
        const next = toSegments(withdrawDraft.segments, whitelistIds, evidenceIds);
        const merged = mergeTargetedRepair(segments, next, issues, withdrawnInput, exemptVoiceLines);
        if (merged && keepsTemplate(merged)) {
          withdrawnSegments = merged;
          if (withdrawDraft.title && !usedTitles.has(normalizeCompare(withdrawDraft.title))) title = withdrawDraft.title;
          if (withdrawDraft.coverPrimary) {
            cover = { primary: withdrawDraft.coverPrimary, secondary: withdrawDraft.coverSecondary || cover.secondary };
          }
          break;
        }
      }
      if (withdrawnSegments) {
        segments = withdrawnSegments;
        voiceOverUsed = false;
        withdrewVoiceOver = true;
        draftQuestion = withdrawDraft?.question ?? draftQuestion;
        draftEnding = withdrawDraft?.ending ?? draftEnding;
        warnings.push({ code: 'vo_withdrawn', level: 'yellow',
          message: `口播与后文接不上（${reason}），已撤下这段原声改成连贯配音；这个名额没有占用，后续脚本可以再用。` });
        planCheck = planCheckOf(segments, withdrawnInput, draftQuestion, draftEnding,
          planVoiceExemptLines(segments, withdrawnInput, 'pure', false, exemptVoiceLines));
        issues = [...hardIssuesOf(segments, withdrawnInput, input.batchTexts ?? [], exemptVoiceLines, 'pure', false),
          ...topicHardIssuesOf(segments, withdrawnInput), ...planHardIssuesOf(planCheck)].filter(issue => issue.fatal !== false);
      }
    }
    if (issues.length) {
      const first = issues[0];
      throw new ViralCopyError(first.code,
        `${first.message}，局部修补一次后仍未解决，已判失败，可单条重试`, runner.localCount);
    }
    }
  }
  if (breaksBeforeRepair.length && !withdrewVoiceOver) {
    const lineNumbers = [...new Set(breaksBeforeRepair.flatMap(issue => issue.lineNumbers ?? []))];
    warnings.push({ code: 'copy_continuity_repaired', level: 'yellow',
      message: `第 ${lineNumbers.join('、')} 行「口播＋后文」原来接不上（${breaksBeforeRepair
        .map(issue => issue.message).join('；')}），已局部改写后接上。` });
  } else if (!breaksBeforeRepair.length && !withdrewVoiceOver && mode === 'assigned' && !voiceOverUsed) {
    warnings.push({ code: 'vo_not_used', level: 'yellow',
      message: `这段原声没有采用：${draft.voiceOverReason || '接不上本稿主题'}；本条写的是连贯配音，名额不作占用，后续脚本可以再用。` });
  }

  const voLinesForSplit = source.voiceOverAssignment === undefined ? frozenLines : source.voLines;
  const splitAssignment: ViralVoiceSlot | null | undefined = mode === 'assigned'
    ? (voiceOverUsed ? source.voiceOverAssignment ?? null : null)
    : mode === 'pure' ? null : undefined;
  const lines = splitCopiesIntoLines(segments, voLinesForSplit, splitAssignment);
  const bodyText = bodyTextOf(segments, lines);
  const charCount = segments.reduce((sum, segment) => sum + cnLength(segment.text), 0);
  if (charCount < bounds.min || charCount > bounds.max) {
    warnings.push({ code: 'length_out_of_range', level: 'yellow',
      message: `终稿约 ${charCount} 字，目标 ${bounds.min}～${bounds.max} 字，审表时顺手微调` });
  }
  const lastText = splitBatchScriptSentences(segments.at(-1)?.text ?? '').at(-1)?.textWithPunctuation ?? '';
  if (!ctaLineSatisfied({ text: lastText })) {
    warnings.push({ code: 'weak_cta', level: 'yellow',
      message: '结尾号召力度偏弱，审表时可顺手补一句行动引导' });
  }
  const noteMissing = !note.trim();
  if (noteMissing) {
    warnings.push({ code: 'note_missing', level: 'gray',
      message: '没有生成修改说明，不影响使用' });
  }
  const finalPlan = planRequested ? planCheckOf(segments, input, draftQuestion, draftEnding,
    planVoiceExemptLines(segments, input, mode, voiceOverUsed, exemptVoiceLines)) : null;
  const planWarnings = advisoryPlanWarningsOf(finalPlan);
  for (const warning of planWarnings) {
    if (!warnings.some(existing => existing.code === warning.code && existing.message === warning.message)) {
      warnings.push(warning);
    }
  }
  if (input.topicPlan) {
    const topicWarnings = topicWarningsOf(checkViralTopicCopy({ segments, topic: input.topicPlan }));
    for (const warning of topicWarnings) {
      if (!warnings.some(existing => existing.code === warning.code && existing.message === warning.message)) {
        warnings.push({ code: warning.code, message: warning.message, level: 'yellow' });
      }
    }
  }
  const plan = planRequested ? planOf(input) : null;
  const finalEnding: ViralCopyEndingResult | undefined = plan
    ? { ...plan.ending,
      text: splitBatchScriptSentences(segments.at(-1)?.text ?? '').at(-1)?.textWithPunctuation ?? '' }
    : undefined;

  // 采用与否是写稿结果的一部分：copy-run 按它决定要不要记这个名额的占用。
  const voiceOverAdopted = mode === 'assigned' ? voiceOverUsed
    : mode === 'compat' ? voLines.some(line => containsVoiceLine(segments, line)) : false;
  return {
    title,
    coverTitleParts: cover,
    segments,
    lines,
    bodyText,
    note,
    noteMissing,
    warnings,
    callCount: runner.localCount,
    voiceOverAdopted,
    targetChars,
    charCount,
    targetDurationSec: input.durationSec,
    whitelistPointIds: whitelist.map(point => point.id),
    filterDegraded,
    style: { preset: preset.key, presetName: preset.name, analysis: styleAnalysis,
      degraded: styleDegraded, cached: styleCached },
    ...(plan && finalPlan && finalEnding ? {
      planVersion: COPY_PLAN_VERSION,
      buyerQuestion: plan.buyerQuestion,
      evidenceRefs: plan.evidenceRefs,
      actionRefs: finalPlan.check.actionRefs.map(ref => ({
        ...ref, text: segments[ref.segmentIndex]?.text ?? '',
      })),
      ending: finalEnding,
      planChecks: planWarnings,
    } : {}),
  };
}

// ---------------------------------------------------------------------------
// 05 改稿重验（纯函数）：只重查受影响行与邻句、本条计划与口播占用，不识别素材。
// ---------------------------------------------------------------------------

export interface ViralCopyRevalidateInput {
  lines: readonly ViralCopyLine[];
  /** 改动行号（1-based，同 ViralCopyLine.index）。邻句会自动加入受影响范围。 */
  editedLineIndexes: readonly number[];
  /** 本条冻结计划；旧稿没有计划时为 null/缺省，只跑旧检查。 */
  plan?: Pick<ViralCopyPlanFields, 'primaryPointId' | 'buyerQuestion' | 'evidenceRefs'
    | 'candidateActions' | 'ending' | 'coverage'> | null;
  /** 勾选卖点（只读文案检查用，不读库）。 */
  sellingPoints?: readonly ViralCopySellingPoint[];
  /** 本平台已知口播台词（冻结清单），用于真实引用/未分配偷用检查。 */
  knownVoiceLines?: readonly string[];
  /** 本条已采用的原声台词（来自写稿 notes 的原分配）；null/缺省表示本条未占口播。 */
  assignedVoiceLine?: string | null;
  /** 改前正文：用于判断原分配的口播是否因改动被释放。 */
  previousBodyText?: string;
}

export interface ViralCopyRevalidateFlag {
  fromPlan?: boolean;
  lineIndex: number;
  flag: ViralPlannerFlag;
}

export interface ViralCopyRevalidateResult {
  actionRefs: NonNullable<ViralCopyResult['actionRefs']>;
  affectedLineIndexes: number[];
  flags: ViralCopyRevalidateFlag[];
  planWarnings: ViralCopyWarning[];
  planBlocking: ViralCopyWarning[];
  voice: {
    adopted: boolean;
    released: boolean;
    missing: boolean;
    duplicate: boolean;
    unauthorizedLines: string[];
  };
  /** 有红/黄问题就提示需要重新核对/配镜；确认为本行必重排由审表另行处理。 */
  needsReplan: boolean;
}

export function revalidateViralCopyLines(input: ViralCopyRevalidateInput): ViralCopyRevalidateResult {
  const lines = [...input.lines].sort((left, right) => left.index - right.index);
  const edited = new Set(input.editedLineIndexes);
  const affected = new Set<number>();
  for (const line of lines) {
    if (edited.has(line.index) || edited.has(line.index - 1) || edited.has(line.index + 1)) {
      affected.add(line.index);
    }
  }
  const affectedLineIndexes = [...affected].sort((left, right) => left - right);
  const flags: ViralCopyRevalidateFlag[] = [];
  const planWarnings: ViralCopyWarning[] = [];
  const planBlocking: ViralCopyWarning[] = [];
  const actionRefs: ViralCopyRevalidateResult['actionRefs'] = [];

  if (input.sellingPoints) {
    for (const line of lines) {
      if (!affected.has(line.index)) continue;
      const result = checkViralCopyLine({ text: line.text, sellingPointIds: line.sellingPointIds,
        sellingPoints: input.sellingPoints.map(point => ({ ...point, checked: true })) });
      for (const flag of result.flags) flags.push({ lineIndex: line.index, flag });
    }
  }

  if (input.plan) {
    const segments: ViralCopySegment[] = lines.map(line => ({
      label: line.paragraph || '正文',
      text: line.text,
      sellingPointIds: line.sellingPointIds,
      ...(line.evidenceRefs ? { evidenceRefs: line.evidenceRefs } : {}),
      ...(line.actionRefs ? { actionRefs: line.actionRefs } : {}),
    }));
    // 05 改稿重验只把「本条已分配且正文逐字引用」的原声句当真实口播豁免；
    // 候选池里其他已知台词（即便正文出现）不是已采用原声，照常核验并由未分配检查报红。
    const assignedVoice = input.assignedVoiceLine ?? '';
    const trustedVoice = assignedVoice && containsVoiceLine(segments, assignedVoice) ? [assignedVoice] : [];
    const check = checkViralCopyPlan({ plan: input.plan, segments,
      ...(trustedVoice.length ? { exemptVoiceLines: trustedVoice } : {}) });
    for (const ref of check.actionRefs) actionRefs.push({ ...ref, text: segments[ref.segmentIndex]!.text });
    for (const issue of check.issues) {
      const warning = planWarningsOf([issue])[0]!;
      if (issue.severity === 'blocking') planBlocking.push({ ...warning, level: 'yellow' });
      else planWarnings.push(warning);
      if (issue.severity === 'advisory') continue;
      const targets = issue.segmentIndexes?.length ? issue.segmentIndexes : [0];
      for (const segmentIndex of targets) {
        const line = lines[segmentIndex];
        if (!line) continue;
        flags.push({ fromPlan: true, lineIndex: line.index, flag: {
          level: issue.severity === 'blocking' ? 'red' : 'yellow',
          kind: issue.code === 'evidence_mismatch' || issue.code === 'model_mismatch' ? 'basis'
            : issue.code === 'model_scope_missing' ? 'limit' : 'rule',
          text: `写稿计划：${issue.message}`,
        } });
      }
    }
  }

  // 口播＋后文连续性：只报触及受影响行/邻句的问题（lineIndex 或紧接后一句在范围内）。
  const continuity = checkViralCopyContinuity(lines);
  for (const issue of continuity) {
    const touches = affected.has(issue.lineIndex)
      || (issue.nextLineIndex !== null && affected.has(issue.nextLineIndex));
    if (!touches) continue;
    flags.push({ lineIndex: issue.lineIndex, flag: {
      level: 'red', kind: 'rule', text: `连续性问题：${issue.message}`,
    } });
  }

  // 口播真实引用与名额释放/占用：只做本地文本核对。
  const known = (input.knownVoiceLines ?? []).map(line => ({ line, key: normalizeVoiceOverLine(line) })).filter(item => item.key);
  const assigned = normalizeVoiceOverLine(input.assignedVoiceLine ?? '');
  const lineTexts = lines.map(line => normalizeVoiceOverLine(line.text));
  const body = lineTexts.join('');
  const countOccurrences = (haystack: string, needle: string) => {
    if (!needle) return 0;
    let count = 0;
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) count += 1;
    return count;
  };
  const assignedCount = assigned ? countOccurrences(body, assigned) : 0;
  const adopted = Boolean(assigned) && assignedCount > 0;
  const duplicate = Boolean(assigned) && assignedCount > 1;
  const previous = normalizeVoiceOverLine(input.previousBodyText ?? '');
  const released = Boolean(assigned) && previous.includes(assigned) && !adopted;
  // 未分配台词：只有「不在已分配长句逐字引用内」的独立出现才算偷用；
  // 短已知台词被已分配长句包含时，正文里那次出现只是同一次原声，不重复报红。
  const knownKeys = known.filter(item => item.key !== assigned).map(item => item.key);
  const unauthorizedKeys = new Set<string>();
  for (const line of lines) {
    for (const key of independentVoiceHits(line.text, input.assignedVoiceLine ?? null, knownKeys)) unauthorizedKeys.add(key);
  }
  const unauthorized = known.filter(item => unauthorizedKeys.has(item.key)).map(item => item.line);
  for (const [index, lineText] of lineTexts.entries()) {
    const line = lines[index]!;
    if (!affected.has(line.index)) continue;
    if (duplicate && lineText.includes(assigned)) {
      flags.push({ lineIndex: line.index, flag: {
        level: 'red', kind: 'rule', text: '同一句已分配口播在正文里出现多次，只保留一次',
      } });
    }
    const stolen = independentVoiceHits(line.text, input.assignedVoiceLine ?? null, knownKeys).size > 0;
    if (stolen) {
      flags.push({ lineIndex: line.index, flag: {
        level: 'red', kind: 'rule', text: '这一句出现了本平台已知但未分配给本条的口播台词，请改回配音文案',
      } });
    }
  }
  return {
    affectedLineIndexes,
    actionRefs,
    flags,
    planWarnings,
    planBlocking,
    voice: {
      adopted,
      released,
      missing: Boolean(assigned) && assignedCount === 0 && !released,
      duplicate,
      unauthorizedLines: unauthorized,
    },
    needsReplan: flags.some(item => item.flag.level === 'red') || planBlocking.length > 0,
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
