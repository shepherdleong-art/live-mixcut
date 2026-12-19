/**
 * 配镜与文案检查的纯计算模块：输入输出类型。
 *
 * 这里只有类型和常量，不读数据库、不调模型、不碰文件。
 * 08（配镜、审脚本表、确认）直接 import 这些类型，字段名和 ARCHITECTURE.md
 * 里约定的跨任务类型保持一致。
 */

// 平台和素材清单的正式定义在 02 的模块里；这里复用并转出去，08 只认这一处。
import type { ViralMaterialItem } from './material-catalog.ts';
import type { ViralPlatform } from './platforms.ts';

export type { ViralMaterialItem } from './material-catalog.ts';
export type { ViralPlatform } from './platforms.ts';

/** 写稿请求上限与准备脚本页的费用估算共用。 */
export const COPY_MAX_CALLS = 6;

/** 口播台词的语速（字/秒），来自 ps866 实测；估算配音时长用。 */
export const VIRAL_CHARS_PER_SEC = 4.1;
/** 配音最多比有效片段长这么多秒，再长就要插补镜。 */
export const VIRAL_FILLER_TOLERANCE_SEC = 0.5;
/** 成片最后收尾的固定时长（秒）。 */
export const VIRAL_TAIL_SEC = 0.75;
/** 规矩默认值：不同文案两两最多共用几个非口播镜头。 */
export const VIRAL_DEFAULT_CAP = 1;
/** 规矩默认值：每行先在前几个够贴的镜头里挑。 */
export const VIRAL_DEFAULT_TOP_K = 5;
/** 规矩默认值：够贴 = 分数不低于本行第一名的百分之几。 */
export const VIRAL_DEFAULT_MIN_FIT_PCT = 50;

/** 一条文案行；形状同 07 产出的 ViralCopyLine。 */
export interface ViralCopyLine {
  index: number;
  text: string;
  /** 段落标签：hook、pain、selling_point、cta 等。 */
  paragraph: string;
  /** 这一行引用的卖点编号。 */
  sellingPointIds: readonly string[];
  /** 05：这一行显式引用的证据点（缺省按 sellingPointIds 认）。 */
  evidenceRefs?: readonly string[];
  /** 05：这一行写到的候选动作 id（计划 candidateActions.id）。 */
  actionRefs?: readonly string[];
  /** 是不是逐字写着某句口播台词。 */
  isVoiceOver: boolean;
  /** 台词序号；对应输入里的 voLines。没有就按正文和素材台词比对。 */
  voIndex: number | null;
}

/** 一条 AI 脚本（文案）；多出的份数由 copies 表示。 */
export interface ViralScriptDraft {
  id: string;
  templateName?: string | null;
  platform: ViralPlatform;
  copies: number;
  /** 未删除行的原始份次，从 1 数；删除某份后其余份次仍沿用原号。 */
  copyNumbers?: readonly number[];
  lines: readonly ViralCopyLine[];
}

/** AI 排序里的一个候选镜头。 */
export interface ViralRankedCandidate {
  code: string;
  /** 0～10 分，分数越高越贴。 */
  score: number;
}

/** 一行的 AI 相关度排序。 */
export interface ViralLineRanking {
  lineIndex: number;
  /** 按分数从高到低；配镜时还会按分数重新排序，重复编号只算一次。 */
  candidates: readonly ViralRankedCandidate[];
}

/** 一条文案的 AI 相关度排序。 */
export interface ViralScriptRanking {
  scriptId: string;
  lines: readonly ViralLineRanking[];
}

/** 卖点的限定条件（带判断关键词的写法）。 */
export interface ViralSellingPointLimit {
  /** 给剪辑师看的限定原文。 */
  text: string;
  /** 判断这一行有没有用到这条事实的关键词；空数组表示引用了这条卖点就算用到。 */
  words?: readonly string[];
}

/**
 * 限定条件。调用方可以直接给原文（字符串），文案检查会从原文里取数字和单位
 * 当关键词；也可以给 { text, words } 自己指定关键词。
 */
export type ViralSellingPointLimitInput = string | ViralSellingPointLimit;

/**
 * 卖点库的一条卖点；只有勾选的卖点算依据。
 *
 * 「卖点原文」统一叫 factText（05 的卖点表里存规范化事实句）；
 * 老数据没有 factText 时退回 detail。
 */
export interface ViralSellingPoint {
  id: string;
  title: string;
  /** 卖点原文/规范化事实句；数字和说法检查认这里。 */
  factText?: string;
  /** 详细说法；factText 没有时退回这里。 */
  detail?: string;
  checked: boolean;
  limits?: readonly ViralSellingPointLimitInput[];
}

/** 口播台词行的「要你定」说明。 */
export interface ViralVoNote {
  /** 对应的口播台词原句。 */
  line: string;
  /** 要剪辑师决定什么。 */
  text: string;
}

/** 审脚本表时手动换的镜头。 */
export interface ViralShotOverride {
  scriptId: string;
  /** 份次，从 1 数。 */
  copy: number;
  lineIndex: number;
  code: string;
}

/** 规矩参数；都有默认值。 */
export interface ViralPlannerOptions {
  /** 不同文案两两最多共用几个非口播镜头，默认 1。 */
  cap?: number;
  /** 每行先在前几个够贴的镜头里挑，默认 5。 */
  topK?: number;
  /** 够贴的门槛（占第一名分数的百分比），默认 50；0 表示不设门槛。 */
  minFitPct?: number;
}

/** 配镜的输入。 */
export interface ViralPlannerInput {
  scripts: readonly ViralScriptDraft[];
  materials: readonly ViralMaterialItem[];
  rankings: readonly ViralScriptRanking[];
  sellingPoints: readonly ViralSellingPoint[];
  /** 口播台词序号对应的原句；行上的 voIndex 从 0 数。 */
  voLines?: readonly string[];
  voNotes?: readonly ViralVoNote[];
  /** 审表里手动换的镜头：照用并标红黄，算「人手改过」。 */
  overrides?: readonly ViralShotOverride[];
  /**
   * 重配某几行时，其余行固定沿用原镜头：照用但不加人手标记，也不当手动换镜头，
   * 避免重配一行把整批标成「手动指定」。
   */
  fixedPicks?: readonly ViralShotOverride[];
  /** 按勾选顺序排列的成片 id（文案 id 加份次），输出仍按原文案序号与份次排序。 */
  priorityFilmIds?: readonly string[];
  options?: ViralPlannerOptions;
}

/** 标记三档：红=必须处理，黄=要看，灰=知道就行。 */
export type ViralPlannerFlagLevel = 'red' | 'yellow' | 'gray';
/** 标记来源，方便审表筛选。 */
export type ViralPlannerFlagKind = 'rule' | 'fit' | 'dup' | 'platform' | 'manual' | 'filler' | 'basis' | 'limit' | 'decide';

export interface ViralPlannerFlag {
  level: ViralPlannerFlagLevel;
  kind: ViralPlannerFlagKind;
  text: string;
}

/** 这一行是怎么选出来的。 */
export type ViralPickReason = 'vo' | 'top' | 'beyond' | 'weak' | 'relaxed' | 'manual' | 'fixed' | 'fallback';

/** 给审表用的候选镜头（前 10 个）。 */
export interface ViralCandidate {
  code: string;
  score: number;
  /** AI 排序里的名次，从 1 数。 */
  rank: number;
  group: string;
  wide: boolean;
  wideExperience: boolean;
}

/** 一条成片里的一行。 */
export interface ViralPlannedSlot {
  index: number;
  text: string;
  paragraph: string;
  sellingPointIds: readonly string[];
  kind: 'vo' | 'shot';
  /** 选中的素材编号；配不到镜头就不会生成这条成片，所以这里一定有值。 */
  code: string;
  /** 选中的素材；审表显示编号、分组、画面描述、有效片段用。 */
  material: ViralMaterialItem;
  /** 贴合分；口播行和没有 AI 排序的备用镜头为 null。 */
  score: number | null;
  /** AI 排序里的名次，从 1 数；口播行和备用镜头为 null。 */
  rank: number | null;
  pick: ViralPickReason;
  /** 配音估算时长（秒）。 */
  estimatedSeconds: number;
  /** 有效片段时长（秒）；不知道时为 null。 */
  usableSeconds: number | null;
  candidates: readonly ViralCandidate[];
  flags: readonly ViralPlannerFlag[];
}

/** 一条成片。 */
export interface ViralPlannedFilm {
  /** 成片编号，形如 A-1（文案编号-份次）。 */
  id: string;
  scriptId: string;
  scriptIndex: number;
  templateName: string | null;
  platform: ViralPlatform;
  /** 份次，从 1 数。 */
  copy: number;
  /** 编号公式，按行顺序用空格连接，如「G1 VO1 S3」。 */
  formula: string;
  codes: readonly string[];
  slots: readonly ViralPlannedSlot[];
  flags: readonly ViralPlannerFlag[];
  /** 整条成片的预估时长（秒）= 各行之和 + 收尾。 */
  estimatedSeconds: number;
  /** 非口播行的平均贴合分；没有非口播行时为 null。 */
  avgFit: number | null;
}

/** 排不满规矩、少出的一份。 */
export interface ViralPlannerSkip {
  scriptId: string;
  copy: number;
  /** 卡在哪一行（从 0 数）；整条卡住时为 null。 */
  lineIndex: number | null;
  reason: string;
}

/** 一对成片的相似度。 */
export interface ViralOverlapPair {
  a: string;
  b: string;
  sameScript: boolean;
  /** 重合度百分比，按素材重合 70% + 顺序 20% 算。 */
  overlapPct: number;
  sharedNonVo: number;
}

/** 单个镜头的使用次数。 */
export interface ViralShotUsage {
  code: string;
  uses: number;
}

/** 不同文案两两共用非口播镜头的分布；shared=3 表示 3 个及以上。 */
export interface ViralSharedDistributionBucket {
  shared: number;
  count: number;
  pct: number;
}

/** 整批报告。 */
export interface ViralPlannerReport {
  filmCount: number;
  scriptCount: number;
  sharedNonVoDistribution: readonly ViralSharedDistributionBucket[];
  /** 有多少对「不同文案」的成片。 */
  sharedNonVoPairCount: number;
  maxSharedNonVo: number;
  /** 超过查重上限的对数（放宽查重或手动换镜头造成）。 */
  capViolations: number;
  /** 同一文案的几份共用超过一半的对数。 */
  sameScriptViolations: number;
  openingKinds: number;
  maxShotUses: number;
  shotUsage: readonly ViralShotUsage[];
  closestPairs: readonly ViralOverlapPair[];
  /** 重合度 70% 以上的提醒。 */
  overlapWarnings: readonly string[];
  /** 重合度口径说明（配乐、封面按 0 算，且不等于平台查重结果）。 */
  overlapNotes: readonly string[];
  flagCounts: { red: number; yellow: number; gray: number };
}

/** 配镜结果。 */
export interface ViralPlannerResult {
  options: Required<ViralPlannerOptions>;
  films: readonly ViralPlannedFilm[];
  skipped: readonly ViralPlannerSkip[];
  report: ViralPlannerReport;
}

/** 文案检查的输入。 */
export interface ViralCopyCheckInput {
  text: string;
  /** 这一行引用的卖点编号；空数组表示只认全部勾选卖点的原文。 */
  sellingPointIds?: readonly string[];
  sellingPoints: readonly ViralSellingPoint[];
  /** 口播台词行的「要你定」说明。 */
  voNote?: string | null;
}

/** 文案检查的结果。 */
export interface ViralCopyCheckResult {
  flags: readonly ViralPlannerFlag[];
}
