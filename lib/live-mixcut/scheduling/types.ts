/**
 * 排片计算：把「一条脚本怎么排成一条成片」的规矩集中在这里的纯计算模块。
 *
 * 纯计算：不读数据库、不调 AI、不调配音、不碰文件；需要的东西都由调用方作为输入给它。
 * 同一套规矩分两次调用：
 *   - assignFormulaVoice（定声音，配音之前）
 *   - arrangeFormulaTime（排时间，配音之后）
 *
 * 规矩见 docs/superpowers/specs/2026-10-28-实拍混剪新规矩-确认单.md 第 1 节；
 * 本模块照搬原型 outputs/2026-10-28-实拍混剪排片原型/实拍混剪排片原型.html 的 `Rules.assemble`。
 */
import { FINAL_EDIT_FPS } from '../../media-core/render-contract.ts';
import type { FormulaMaterialFolder } from '../formula/material-folders.ts';
import type { TakePolicy, EditorialRulesVersion, LineNeedKind } from '../editorial/action-state-policy.ts';
import type { VideoActionEvidence } from '../../media-core/action-evidence.ts';

export const SCHEDULING_VERSION = 'formula-scheduling/9' as const;

/**
 * 04：按真实词级时间规划切点的独立规则版本。只有显式传入这个版本才启用；
 * 旧输入、无可靠词、外部整篇均分、人工锁定、原声保护或缺口时保持旧行为/回退。
 */
export const CUT_FIT_VERSION = 'cut-fit/1' as const;
export type CutFitVersion = typeof CUT_FIT_VERSION;
export function isCutFitVersion(value: unknown): value is CutFitVersion {
  return value === CUT_FIT_VERSION;
}

/** 收尾：最后一句声音之后，最后一个画面多放 0.75 秒。 */
export const TAIL_US = 750_000;
/** 一行配音比镜头只长半秒以内时，这个镜头多用一点原片，不插补镜。 */
export const BORROW_MAX_US = 500_000;
/** 插入的补镜最短 1 秒，不会一闪而过。 */
export const MIN_FILLER_US = 1_000_000;
/** 自动配镜和相邻切点调整共用的理想下限，受实际有效片段约束。 */
export const PREFERRED_MIN_SHOT_US = 1_500_000;
/** 口播说话起止前后各留的固定余量。 */
export const SPEECH_MARGIN_US = 200_000;
/** 成片帧率；时间边界统一落到这一档。 */
export const SCHEDULING_FPS = FINAL_EDIT_FPS;

export interface SchedulingWord {
  text: string;
  startUs: number;
  endUs: number;
}

/** 口播镜头清洗后的原声：文字、逐字时间和说话起止。 */
export interface SchedulingSpeech {
  text: string;
  words: SchedulingWord[];
  startUs: number;
  endUs: number;
  /** 开头被剪掉的倒数/口令在源片里的结束时间；余量不能伸进去。 */
  headCutEndUs?: number | null;
  /** 结尾被剪掉的口令在源片里的开始时间；余量不能伸进去。 */
  tailCutStartUs?: number | null;
}

/** 按冻结的成片顺序统计主镜头，不受后台任务并发、重试顺序影响。 */
export interface BatchShotUsage {
  ordinal: number;
  byCode: ReadonlyMap<string, { count: number; before: number }>;
}

export interface SchedulingFile {
  assetId: string;
  contentFingerprint: string;
  fileName: string;
  /** 生成时冻结的画面说明和动作，用于核对补镜及相邻镜头是否适合本句。 */
  visualEvidence?: string;
  /** 素材编号；补镜和替代镜头用它做标记。 */
  logicalCode?: string | null;
  durationUs: number;
  /** 允许取用的片段；口播在自动／人工硬边界内再与说话起止及余量相交。 */
  usableInUs: number;
  usableOutUs: number;
  /** 新有效片段规则的硬边界，包含人工覆盖；原声余量和片尾续放也不能越过。旧快照缺失时保持旧行为。 */
  hardRange?: { inUs: number; outUs: number };
  /** 仅口播镜头：清洗后的原声。 */
  speech: SchedulingSpeech | null;
  /** 冻结画面分析里的动作打点；非口播镜头按它决定结尾落在动作做完。 */
  action?: {
    startUs: number;
    doneUs: number | null;
    endUs: number;
    seen: boolean;
  } | null;
  /**
   * 逐句配镜给出的建议取段（工单 05 的 takeInUs/takeOutUs）。
   * 只有补镜候选带它：主镜头的取段由 `SchedulingLineTake` 按句给出。
   * 有它时取段优先落在这段里，不再从有效片段开头取。
   */
  matchRange?: { inUs: number; outUs: number } | null;
  /** 02：候选身份 = 绑定 + 观察事实/安全窗；同一原片不同动作不是同一候选。 */
  candidateId?: string;
  bindingId?: string;
  /** 02：新规则的取段证明策略；旧请求/旧文档没有。 */
  policy?: TakePolicy | null;
  /** 02：冻结的多动作/状态事实；仅辅助与回读，不替代 policy。 */
  actionEvidence?: VideoActionEvidence | null;
}

/** 取段策略只属于配镜核验过的那一个候选。 */
export function hasMatchingPolicy(file: SchedulingFile): boolean {
  return Boolean(file.candidateId && file.bindingId && file.policy?.candidateId === file.candidateId
    && file.policy.bindingId === file.bindingId);
}

/**
 * 一句文案在排时间时能用的画面：主镜头建议时段 + 本句全部合格候选。
 *
 * 来自逐句配镜结果（`FormulaLineMatch`）。补镜只能从 `candidates` 里取，
 * 不再用整片相关排序、任意全景或「都用过了就重复用」兜底。
 */
export interface SchedulingLineTake {
  lineIndex: number;
  /** 已由人工指定，排时间时不能自行平移取段。 */
  manual?: boolean;
  /** 这一句的台词，缺口说明要说清是哪句。 */
  text: string;
  /** 主镜头建议的原片时段；没有时按有效片段取（旧行为）。 */
  takeInUs: number | null;
  takeOutUs: number | null;
  /** 缺少的画面（05 的 missing 文案），缺口沿用同一句话。 */
  missing: string | null;
  /** 本句合格候选（含主镜头），按匹配时的优先次序；补镜按这个次序挑。 */
  candidates: SchedulingFile[];
  /** 02：新规则主镜头锁定的具体候选/绑定/取段证明。旧记录没有。 */
  candidateId?: string | null;
  bindingId?: string | null;
  policy?: TakePolicy | null;
  /** 04：逐句匹配的独立需求（主体/细节/动作/状态）；旧记录没有，切点规划只把它当关键词锚点线索。 */
  need?: {
    subject: string | null;
    detail: string | null;
    action: string | null;
    kind?: LineNeedKind;
    explicit?: boolean;
    location?: string | null;
    beforeStates?: string[];
    afterStates?: string[];
  } | null;
}

/** 在本句已核验的候选里找回实际文件；不能单独复制策略到另一份同号原片。 */
export function matchedSchedulingCandidate(take: SchedulingLineTake, file: SchedulingFile, substitute = false) {
  return take.candidates.find(entry => hasMatchingPolicy(entry)
    && entry.assetId === file.assetId && entry.contentFingerprint === file.contentFingerprint
    && (!file.bindingId || entry.bindingId === file.bindingId)
    && (!file.candidateId || entry.candidateId === file.candidateId)
    && ((substitute && !take.manual) || (entry.candidateId === take.candidateId
      && entry.bindingId === (take.bindingId ?? take.policy?.bindingId)
      && take.policy?.candidateId === entry.candidateId && take.policy?.bindingId === entry.bindingId)));
}

/** 排时间阶段发现的句级缺口；和 05 选片的 `lineGaps` 同构，补上时段不足这一类。 */
export type SchedulingLineGapStatus = 'no_candidate' | 'match_failed' | 'short_take';

export interface SchedulingLineGap {
  lineIndex: number;
  /** 这一句的台词。 */
  text: string;
  /**
   * no_candidate＝这一句没有可取画面（主镜头被拒、本句候选也不够）；
   * match_failed＝逐句匹配没有给出结果；
   * short_take＝画面不足，已排的部分保留，剩下的时间轴留给补镜。
   */
  status: SchedulingLineGapStatus;
  /** 缺少的画面（主体/细节/动作），沿用 05 的 missing 文案。 */
  missing: string | null;
  /** 人话原因：哪一句、缺什么、差多少秒。 */
  reason: string;
  /** 缺口在成片时间轴上覆盖的区间；补镜页按它定位占位块。 */
  timelineStartUs: number;
  timelineEndUs: number;
}

export interface SchedulingSlotMaterial {
  /** 公式中这一处选定的文件。旧输入和额外素材池无槽位。 */
  slotIndex?: number;
  logicalCode: string;
  /** 编号去掉数字后的部分，如 S、P、VO。 */
  kind: string;
  files: SchedulingFile[];
  isVo: boolean;
  /** 口播台词（来自素材文件名）；不是口播时为 null。 */
  voLine: string | null;
  /** 全景展示：文件名同时含「整体外观」「无人出镜」。 */
  wide: boolean;
  /** 全景体验：P 镜头且文件名含「全景」。 */
  wideExperience: boolean;
  /** 冻结资料的平台限制；空数组表示不限。排片算法本身不在这一步重新解释文件名。 */
  platforms?: string[];
  /** 冻结资料的用途集合；只在结尾镜头选择时作软偏好，不改变有效片段或取段。 */
  folders?: FormulaMaterialFolder[];
}

export interface SchedulingScript {
  /** 原脚本号，如「889」。 */
  scriptNumber: string;
  /** 份次，从 1 数。 */
  copyIndex: number;
  /** 文案，按行。 */
  lines: string[];
  /** 编号公式，按公式顺序。 */
  codes: string[];
  /** 预估时长（秒）；只作显示，不参与计算。 */
  estimatedDurationSec?: number | null;
}

export interface SchedulingJudgment {
  /** AI 判断：文案哪一行和公式里哪段口播意思相近。 */
  similar: Array<{ lineIndex: number; logicalCode: string }>;
  /** 口播一段都没用上时（以及统一配音时），AI 挑的最搭的一段。 */
  bestVo: string | null;
  /** 每行文案相关的非口播素材排序（assetId 从相关到不相关）。 */
  related: Array<{ lineIndex: number; assetIds: string[] }>;
}

export interface SchedulingInput {
  script: SchedulingScript;
  /** 公式里出现的每个编号的材料；缺号给空 files。 */
  materials: SchedulingSlotMaterial[];
  /** AI 判断；没有时按「没有相近口播、没有相关排序」处理。 */
  judgment: SchedulingJudgment | null;
  /** 替换表：缺号 → 替代编号。 */
  replacements?: Readonly<Record<string, string>>;
  /** 声音方式：原声＋配音 / 统一配音。 */
  voiceMode: 'mixed' | 'narration';
  /** 审片时恢复了文案行；这些行按普通文案重新配音。 */
  restoredLines?: readonly number[];
  /** 逐句匹配的取段与合格候选；没有时按旧规矩从整片素材池取补镜。 */
  lineTakes?: ReadonlyArray<SchedulingLineTake>;
}

export type LineFate =
  | { type: 'source'; logicalCode: string; basis: 'planned' | 'similar' }
  | { type: 'narration' };

export interface VoicePlanLine {
  index: number;
  text: string;
  fate: LineFate | null;
}

export interface SchedulingSubstitution {
  replacedCode: string;
  from: 'replacement-table' | 'same-kind' | 'wide' | 'wide-experience' | 'other' | 'line-candidate';
  file: SchedulingFile;
}

export type VoicePlanItem =
  | { kind: 'shot'; slotIndex: number; logicalCode: string; file: SchedulingFile; lineIndexes: number[];
      dropped: boolean; substitution: SchedulingSubstitution | null }
  | { kind: 'vo'; slotIndex: number; logicalCode: string; file: SchedulingFile; role: 'anchor' | 'similar' | 'picked' }
  | { kind: 'insert'; lineIndexes: number[] }
  | { kind: 'ending'; lineIndexes: number[] };

export interface VoicePlan {
  algorithmVersion: typeof SCHEDULING_VERSION;
  mode: 'mixed' | 'narration';
  lines: VoicePlanLine[];
  items: VoicePlanItem[];
  /** 公式里每段口播的用途；没列到的就是不用的。 */
  voUsage: Array<{ slotIndex: number; logicalCode: string; role: 'anchor' | 'similar' | 'picked' | 'muted'; coversLines: number[] }>;
  unusedSlots: Array<{ slotIndex: number; logicalCode: string; reason: string }>;
  missingCodes: string[];
  movedLast: boolean;
  warnings: string[];
}

export interface NarrationTake {
  lineIndex: number;
  text: string;
  durationUs: number;
  /** 整稿排片用：该行在 25fps 时间轴上占的整帧数；旧逐行输入没有此字段时按 durationUs 向上取整。 */
  durationFrames?: number;
  /** 逐字时间，相对这段配音音频的开头。 */
  words: SchedulingWord[];
  /** 配音音频的内容指纹（用于下游核验）；没有就按文字和时长生成。 */
  contentFingerprint?: string | null;
  /** 配音音频的存储相对路径（渲染要用）。 */
  relativePath?: string | null;
}

/** 06：内部统一配音整稿合成后的单行窗口（绝对微秒，整段 WAV 从 0 开始）。 */
export interface SchedulingUnifiedNarrationLine {
  lineIndex: number;
  text: string;
  speechStartUs: number;
  speechEndUs: number;
  windowStartUs: number;
  windowEndUs: number;
  words: SchedulingWord[];
}

/**
 * 06：显式启用 single-take 时的整稿配音输入。整段只播一次 whole WAV，
 * 行窗口连续覆盖 [0,durationUs]；行预算、缺口、字幕与切点都读这份真实时间。
 */
export interface SchedulingUnifiedNarration {
  version: 'single-take/1';
  durationUs: number;
  relativePath: string;
  contentFingerprint: string;
  words: SchedulingWord[];
  lines: SchedulingUnifiedNarrationLine[];
}

export interface TimelineClip {
  id: string;
  kind: 'shot' | 'vo' | 'substitute' | 'filler';
  logicalCode: string;
  assetId: string;
  contentFingerprint: string;
  fileName: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartFrame: number;
  timelineEndFrame: number;
  timelineStartUs: number;
  timelineEndUs: number;
  /** 这段画面承载的文案行（原声覆盖的文案行记在对应 vo 上）。 */
  lineIndexes: number[];
  /** 公式里的镜头序号。补镜无槽位，旧时间轴只有原声镜头记录。 */
  slotIndex?: number;
  /** 补镜原因；只有 filler 有。 */
  fillerCause?: 'overflow' | 'gap' | 'ending';
  substitution?: SchedulingSubstitution | null;
  /** 02：最终实际取段的证明（候选身份、主镜/延续角色与策略）；旧版本成片没有。 */
  editorialProof?: { candidateId: string; role: 'primary' | 'continuation'; policy: TakePolicy;
    assetId?: string; contentFingerprint?: string };
  /** 最终实际使用的原片绑定，和公式槽位分开保存。 */
  bindingId?: string;
}

export interface TimelineSound {
  id: string;
  kind: 'source' | 'narration';
  /** source 对应公式镜头 slotIndex；narration 对应文案行。 */
  slotIndex: number | null;
  lineIndexes: number[];
  logicalCode: string | null;
  assetId: string | null;
  contentFingerprint: string;
  fileName: string | null;
  text: string;
  timelineStartFrame: number;
  timelineEndFrame: number;
  timelineStartUs: number;
  timelineEndUs: number;
  sourceInUs: number;
  sourceOutUs: number;
  /** 配音音频的存储相对路径；只有 narration 有。 */
  relativePath?: string | null;
  timingSource?: 'manual';
  externalNarrationId?: string;
  /** 06：single-take 整稿配音的整段身份；旧逐行/外部整篇没有此字段。 */
  narrationId?: string;
  unifiedNarrationVersion?: 'single-take/1';
  /** 整稿配音的逐句时间窗（含停顿，原始时间轴微秒，出点排他）。 */
  lineWindows?: Array<{ lineIndex: number; timelineStartUs: number; timelineEndUs: number }>;
}

export interface TimelineWord {
  soundId: string;
  text: string;
  startUs: number;
  endUs: number;
}

/** 04：词级锚点：关键词在台词里的真实发声起止（相对本句配音音频开头）。 */
export interface CutAnchor {
  text: string;
  startUs: number;
  endUs: number;
}

/** 04：一句主镜在切点规划里的选择理由，供审片定位实际源窗与词级锚点。 */
export interface CutDecision {
  lineIndexes: number[];
  logicalCode: string;
  assetId: string;
  candidateId: string | null;
  bindingId?: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartFrame: number;
  timelineEndFrame: number;
  anchor: { text: string; startUs: number; endUs: number } | null;
  doneUs: number | null;
  /** 动作完成后保留的可见余量帧数（沿用现有 0.5 秒余量）。 */
  holdFrames: number;
  /** 与上一句共用同一原片连续画面时，上一句的行号；没有就是 null。 */
  sharedFromLine: number | null;
  /** 为补足配音多用原片的帧数（沿用现有 0.5 秒借用规则）。 */
  borrowedFrames: number;
  reason: string;
}

export type SchedulingMark =
  | { type: 'skipped-line'; lineIndex: number; logicalCode: string; basis: 'planned' | 'similar' }
  | { type: 'substitute'; replacedCode: string; from: SchedulingSubstitution['from']; assetId: string }
  | { type: 'filler'; cause: 'overflow' | 'gap' | 'ending'; lineIndexes: number[] }
  | { type: 'last-line-moved' }
  | { type: 'unused-shot'; logicalCode: string; reason: string }
  | { type: 'unused-vo'; logicalCode: string; reason: string }
  | { type: 'muted-vo'; logicalCode: string };

export interface TimelinePlan {
  algorithmVersion: typeof SCHEDULING_VERSION;
  mode: 'mixed' | 'narration';
  fps: typeof SCHEDULING_FPS;
  clips: TimelineClip[];
  sounds: TimelineSound[];
  words: TimelineWord[];
  marks: SchedulingMark[];
  /** 公式里没用上的镜头和原因。 */
  unused: Array<{ logicalCode: string; reason: string }>;
  totalFrames: number;
  totalDurationUs: number;
  /** 最后一句声音结束的位置；收尾从它开始算。 */
  speechEndUs: number;
  /** 排时间阶段发现的句级缺口；有缺口时这些句位在时间轴上是空的，由补镜页接手。 */
  lineGaps: SchedulingLineGap[];
  warnings: string[];
  /** 02：新规则排出的时间轴（validate 要求每段非口播画面都有最终取段证明）；旧成片没有。 */
  editorialRulesVersion?: EditorialRulesVersion;
  /** 04：只有实际启用切点规划并至少排出一镜时才带；全量回退旧规矩时保持旧输出形状。 */
  cutFitVersion?: CutFitVersion;
  cutDecisions?: CutDecision[];
}
