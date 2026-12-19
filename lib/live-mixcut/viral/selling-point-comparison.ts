/**
 * 方案 C 工单 04：版本化、确定性的卖点画面对照读模型（`viral-selling-point-comparison/1`）。
 *
 * - 依据 02 已核验摘要里的主题/可见要求/事实引用，以及 03 的逐素材定向画面证据，
 *   在本批次当前可用素材范围内（平台、废片、在线来源、有效片段/人工范围、当前绑定与原片位置、
 *   素材版本）确定性汇总每个可见要求的候选与状态。
 * - 不调用文本或视觉模型、不写库、不生成人群、不触发写稿，也不替代最终配镜：
 *   最终镜头仍由 `formula/line-matching.ts` 按有效片段、平台、人工指定等硬条件核验。
 * - 只有全部应分析的可用画面素材都有当前卖点库版本的完整定向证据，并且没有进行中的补看/重分析时，
 *   对照才算完成；否则一律 `pending`（待对照），不把未处理/无证据提前标成缺镜。
 * - 旧卖点库（没有 02 摘要）没有可见要求可逐项对照：此模型返回 `legacy` 提示，
 *   旧 `viral-comparisons/1` 的兼容文本对照只在该旧路径保留，且只作兼容展示，不升级为画面已证实。
 * - 状态中文标签稳定：pending 待对照 / matched 有镜头 / partial 部分匹配 / uncertain 待确认 /
 *   missing 缺镜 / info_only 仅资料。
 */
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ViralPlatform } from './platforms.ts';
import {
  buildViralMaterialCatalog,
  type ViralMaterialItem,
} from './material-catalog.ts';
import { readFormulaMaterialView, type FormulaMaterialView } from '../formula/material-view.ts';
import { listFormulaMaterialAnalyses } from '../formula/material-analysis.ts';
import { getFormulaCollection } from '../formula/collection-store.ts';
import {
  actionDirectionCheck, buildSellingPointVisionContext, readMaterialSellingPointEvidenceSet, reuseSellingPointObservation,
  SELLING_POINT_DOUBT_REASON_PATTERN,
  type MaterialSellingPointEvidence, type MaterialSellingPointEvidenceSet,
  type SellingPointEvidenceStatus, type SellingPointRequirementEvidence,
} from '../formula/material-selling-point-evidence.ts';
import {
  checkedSellingPointFacts, checkedSellingPointThemes, readSellingPointsView, sellingPointWriteContext,
  type ViralSellingPointsView, type ViralSellingPointView, type ViralSellingPointTheme,
} from './selling-points.ts';
import type { ViralSellingPointThemeKind, ViralVisibleRequirement } from './selling-point-summary.ts';

export const VIRAL_SELLING_POINT_COMPARISON_VERSION = 'viral-selling-point-comparison/1' as const;
export const VIRAL_COPY_EVIDENCE_VERSION = 'viral-copy-evidence/1' as const;

export type ViralSellingPointComparisonStatus =
  | 'pending' | 'matched' | 'partial' | 'uncertain' | 'missing' | 'info_only';
export type ViralSellingPointRequirementComparisonStatus = 'pending' | 'matched' | 'uncertain' | 'missing';
export type ViralSellingPointEvidenceOutcome = 'candidate' | 'review' | 'rejected';
export type ViralSellingPointComparisonMode = 'targeted' | 'info_only' | 'legacy' | 'no_library';

/** 六个展示状态的稳定中文标签（与版本绑定，不随界面文案变化）。 */
export const VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS: Readonly<Record<ViralSellingPointComparisonStatus, string>> = {
  pending: '待对照',
  matched: '有镜头',
  partial: '部分匹配',
  uncertain: '待确认',
  missing: '缺镜',
  info_only: '仅资料',
};

export const VIRAL_SELLING_POINT_REQUIREMENT_STATUS_LABELS: Readonly<Record<ViralSellingPointRequirementComparisonStatus, string>> = {
  pending: '待对照',
  matched: '已命中',
  uncertain: '待确认',
  missing: '缺镜',
};

export interface ViralSellingPointComparisonMaterial {
  assetId: string;
  contentFingerprint: string;
  logicalCode: string;
  bindingId: string;
  fileName: string;
  sourceId: string | null;
  sourceKind: string | null;
  sourceName: string;
  sourcePath: string;
  sourceHealth: string;
  available: boolean;
  excluded: boolean;
  usableInUs: number | null;
  usableOutUs: number | null;
  usableRangeOrigin: string | null;
  rangeStatus: string | null;
  platforms: ViralPlatform[];
}

/** 单条（可见要求 × 素材）的证据判定：候选/待核对/落选都可追溯到绑定、图号、原片时间和原因。 */
export interface ViralSellingPointEvidenceAssessmentItem {
  outcome: ViralSellingPointEvidenceOutcome;
  accepted: boolean;
  libraryId: string;
  libraryRevision: number;
  themeId: string;
  themeTitle: string;
  requirementId: string;
  requirementText: string;
  /** 所属主题引用的已核验事实 id（02 版本内）。 */
  factIds: string[];
  /** 该可见要求引用的已核验事实 id（非空，属于 factIds）。 */
  requirementFactIds: string[];
  material: ViralSellingPointComparisonMaterial;
  evidenceBindingKey: string;
  evidenceVersion: string;
  evidenceMethod: string;
  summaryFingerprint: string;
  requirementsFingerprint: string;
  /** 03 持久化证据的原始状态。 */
  evidenceStatus: SellingPointEvidenceStatus;
  /** 04 按当前要求重新核验后的状态（方向/部件/景别/静态操作等）。 */
  status: SellingPointEvidenceStatus;
  seen: boolean;
  subject: string | null;
  part: string | null;
  direction: string | null;
  observedAction: string | null;
  result: string | null;
  /** 1-based 证据图号；候选只保留当前有效片段内的可用图号。 */
  evidenceFrames: number[];
  /** 与 evidenceFrames 一一对应的原片微秒时间（来自 03 映射后的证据）。 */
  evidenceTimesUs: number[];
  /** 当前有效片段（人工范围或自动/口播边界）内的证据图号与时间。 */
  usableEvidenceFrames: number[];
  usableEvidenceTimesUs: number[];
  frameCount: number;
  reason: string;
  supportReasons: string[];
  opposeReasons: string[];
  uncertainReasons: string[];
  reasons: string[];
}

export interface ViralSellingPointThemeCandidate extends ViralSellingPointEvidenceAssessmentItem {
  /** 这条素材在本主题中能支持的全部可见要求（按素材身份去重后仍保留逐项追溯）。 */
  requirementIds: string[];
}

export interface ViralSellingPointCandidateMaterialSummary {
  material: ViralSellingPointComparisonMaterial;
  themeIds: string[];
  requirementIds: string[];
  evidenceBindingKeys: string[];
}

export interface ViralSellingPointRequirementComparison {
  requirementId: string;
  themeId: string;
  themeTitle: string;
  text: string;
  factIds: string[];
  status: ViralSellingPointRequirementComparisonStatus;
  statusLabel: string;
  candidateCount: number;
  reviewCount: number;
  rejectedCount: number;
  candidates: ViralSellingPointEvidenceAssessmentItem[];
  reviewCandidates: ViralSellingPointEvidenceAssessmentItem[];
  rejected: ViralSellingPointEvidenceAssessmentItem[];
  reasons: string[];
}

export interface ViralSellingPointThemeComparison {
  themeId: string;
  ordinal: number;
  title: string;
  detail: string;
  kind: ViralSellingPointThemeKind;
  status: ViralSellingPointComparisonStatus;
  statusLabel: string;
  factIds: string[];
  requirements: ViralSellingPointRequirementComparison[];
  /** 主题内候选按素材身份去重；同素材支持多条要求只出现一次，并带 requirementIds。 */
  candidates: ViralSellingPointThemeCandidate[];
  candidateMaterialCount: number;
  reviewCandidates: ViralSellingPointEvidenceAssessmentItem[];
  rejected: ViralSellingPointEvidenceAssessmentItem[];
  matchedRequirementIds: string[];
  uncertainRequirementIds: string[];
  missingRequirementIds: string[];
  reasons: string[];
}

export interface ViralSellingPointComparisonCounts {
  themes: {
    total: number;
    /** 含可见要求、计入覆盖率分母的主题数（仅资料不计入）。 */
    visible: number;
    matched: number;
    partial: number;
    uncertain: number;
    missing: number;
    pending: number;
    infoOnly: number;
  };
  requirements: {
    total: number;
    /** 可见要求数（需求口径分母；所有可见要求都计入）。 */
    visible: number;
    matched: number;
    uncertain: number;
    missing: number;
    pending: number;
  };
  materials: {
    /** 本批次在当前平台范围内应分析的可用画面素材数。 */
    eligible: number;
    withCurrentEvidence: number;
    pending: number;
    /** 按（要求 × 素材身份）去重后的可用候选条数。 */
    requirementCandidateCount: number;
    /** 跨要求、跨主题按素材身份去重后的候选素材数。 */
    distinctCandidateMaterials: number;
  };
}

export interface ViralSellingPointComparisonScope {
  version: typeof VIRAL_SELLING_POINT_COMPARISON_VERSION;
  batchId: string;
  platform: ViralPlatform | null;
  platformFiltered: boolean;
  libraryId: string | null;
  libraryRevision: number;
  materialRevision: number;
  totalThemes: number;
  visibleThemes: number;
  infoOnlyThemes: number;
  totalRequirements: number;
  visibleRequirements: number;
  eligibleMaterialCount: number;
  materialScopeFingerprint: string;
  /** 人可读的范围与分母口径说明；覆盖率和计数都按这里的口径。 */
  scopeNote: string;
}

export interface ViralSellingPointPendingMaterial {
  assetId: string;
  contentFingerprint: string;
  logicalCode: string;
  bindingId: string;
  fileName: string;
  reasons: string[];
}

export interface ViralSellingPointComparisonView {
  version: typeof VIRAL_SELLING_POINT_COMPARISON_VERSION;
  mode: ViralSellingPointComparisonMode;
  /** complete=当前范围内应分析素材都有当前版本完整定向证据；pending=待对照。 */
  status: 'complete' | 'pending';
  libraryId: string | null;
  libraryRevision: number;
  summaryVersion: string | null;
  summaryFingerprint: string | null;
  requirementsFingerprint: string | null;
  batchId: string;
  platform: ViralPlatform | null;
  materialRevision: number;
  materialScopeFingerprint: string;
  comparisonFingerprint: string;
  analysisRunning: boolean;
  pendingReasons: string[];
  pendingMaterials: ViralSellingPointPendingMaterial[];
  scope: ViralSellingPointComparisonScope;
  counts: ViralSellingPointComparisonCounts;
  themes: ViralSellingPointThemeComparison[];
  requirements: ViralSellingPointRequirementComparison[];
  /** 全部（要求 × 素材身份）的可用候选，未按主题去重；用于逐项追溯。 */
  candidates: ViralSellingPointEvidenceAssessmentItem[];
  /** 跨要求/主题按素材身份去重的候选素材。 */
  candidateMaterials: ViralSellingPointCandidateMaterialSummary[];
}

export interface ViralCopyEvidenceView {
  version: typeof VIRAL_COPY_EVIDENCE_VERSION;
  libraryId: string | null;
  libraryRevision: number;
  platform: ViralPlatform | null;
  materialRevision: number;
  /** 只含已勾选事实（带原文、限定、证据位置）；返回副本。 */
  facts: ViralSellingPointView[];
  /** 只含引用事实全部已勾选的主题；部分勾选主题整组不返回。 */
  themes: ViralSellingPointTheme[];
  /** 仅当本版本全部事实已勾选才返回产品概括。 */
  productSummary: string | null;
  /** 当前平台/批次/卖点库版本的确定性对照读模型（可能仍为 pending）。 */
  comparison: ViralSellingPointComparisonView;
  /** 只来自完全勾选主题的可用候选（按素材身份去重后的清单 + 逐项候选）。 */
  candidates: ViralSellingPointEvidenceAssessmentItem[];
  candidateMaterials: ViralSellingPointCandidateMaterialSummary[];
  usableThemes: Array<{
    themeId: string;
    title: string;
    status: ViralSellingPointComparisonStatus;
    statusLabel: string;
    factIds: string[];
    requirementIds: string[];
    candidateMaterialCount: number;
  }>;
  pendingReasons: string[];
}

/**
 * 画面依据的显式标记：调用方不用再靠「hasFootage=null + materialCodes=[] + footageVerified=true」猜语义。
 * - unknown：尚未完成对照、只有待核对/待对照/仅资料主题，或事实未被确定性命中；
 * - verified_empty：确定性对照已完成且确认没有可用候选（缺镜）；
 * - verified_candidates：确定性对照给出了可用候选（materialCodes 非空）。
 */
export type ViralFactFootageVerificationStatus = 'unknown' | 'verified_empty' | 'verified_candidates';

export interface ViralFactFootageHint {
  hasFootage: boolean | null;
  materialCodes?: string[];
  /** true 表示来自确定性对照：只认 verified 候选，匹配不到时不按卖点标题做文本兜底。 */
  footageVerified?: boolean;
  /** 显式标记（新快照必带）；旧快照没有该字段时调用方按旧字段 fail-closed 推断。 */
  verificationStatus?: ViralFactFootageVerificationStatus;
}

interface ActionConcept { label: string; terms: readonly string[] }

const ACTION_CONCEPTS: readonly ActionConcept[] = [
  { label: '放入/放回', terms: ['放入', '放进', '装入', '塞入', '放到', '放回', '放置', '放在', '摆上', '摆好', '收纳'] },
  { label: '取出/拿走', terms: ['取出', '拿出', '取走', '拿走', '抽出', '掏出', '拿开', '取下'] },
  { label: '打开/合上', terms: ['拉开', '打开', '推开', '开启', '拉合', '合上', '关上', '关闭', '闭合', '拉拢', '推合'] },
  { label: '坐下/起身', terms: ['坐下', '坐入', '落座', '坐到', '坐上', '起身', '站起', '站起来', '起立', '离开座位'] },
  { label: '按压/回弹', terms: ['按压', '按一下', '按下', '挤压', '回弹'] },
  { label: '轻抚/触摸', terms: ['轻抚', '抚摸', '轻摸', '轻触', '摩挲'] },
  { label: '叩击/敲打', terms: ['叩击', '敲击', '拍打', '捶打', '敲打', '叩打', '重拍'] },
  { label: '擦拭/清洁', terms: ['擦拭', '清洁', '扫地', '拖地', '清扫'] },
  { label: '拉动/推拉', terms: ['拉动', '推拉', '拉出', '推入', '拖动', '推动'] },
  { label: '掀开/铺叠/挂起', terms: ['掀起', '掀开', '铺上', '铺开', '折叠', '叠好', '挂上', '摘下', '悬挂'] },
  { label: '测试/验证', terms: ['测试', '检测', '实测', '承重', '防水', '抗污', '耐磨', '跌落', '冲击', '踩踏'] },
  { label: '倚靠/承托', terms: ['向后靠', '倚靠', '靠着', '靠背承托', '靠上去', '坐靠'] },
  { label: '操作/演示', terms: ['使用', '操作', '演示', '体验', '试用'] },
  { label: '拆卸/安装', terms: ['拆下', '拆开', '拆卸', '卸下', '安装', '装上', '套上', '拆洗'] },
];

/** 只在画面文字里明确说明“静态展示/未拍动作”时用来识别静态画面；有“手/正在”等主动动作线索时不适用。 */
const STATIC_ONLY_PATTERN = /静态|静置|静止|仅展示|仅摆放|仅外观|未(?:见|拍到|看到|出现)(?:任何)?(?:动作|操作|演示|测试|使用)|没有(?:拍到|看到|出现)(?:任何)?(?:动作|操作|演示|测试|使用)|无(?:动作|操作)|(?:画面|图中)?(?:只有|仅有|只见)(?:产品|床|沙发|家具|物品|绘本)?(?:静态|静置|摆放|展示)/;

const RAW_REVIEW_REASON_PATTERN = /相反|反方向|方向不符|表述冲突|部件不符|部位不符|景别不符|主体不符|不是同一|另一款|不同款|遮挡|看不清|无法确认|不确定|存疑|静态/;

const DRAWER_LOCATIONS = ['床头柜', '地柜', '茶几', '电视柜', '斗柜', '衣柜', '鞋柜', '餐边柜', '书柜', '浴室柜', '储物柜'] as const;

const WHOLE_PATTERN = /整体|全景|全貌|全身|整床|整套|搭配效果|整体效果|整体外观|整体搭配/;
const LOCAL_PART_PATTERN = /木腿|床腿|桌腿|柜腿|立柱|床脚|木纹|局部|特写|细节|近景|近看|一角|边角/;

/** 常见部件词与同义写法；只在要求与画面证据各自出现部件且完全不重合时判部件不符（保守、fail-closed）。 */
const PART_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['抽屉', /抽屉/],
  ['柜门', /柜门|门板/],
  ['层板', /层板|搁板/],
  ['台面', /台面/],
  ['桌腿/柜腿', /桌腿|柜腿/],
  ['床腿/木腿', /床腿|木腿|床脚|立柱/],
  ['床头', /床头(?!柜)/],
  ['床尾', /床尾/],
  ['排骨架', /排骨架/],
  ['床板', /床板/],
  ['床垫', /床垫/],
  ['靠背', /靠背/],
  ['扶手', /扶手/],
  ['坐垫', /坐垫/],
  ['靠枕', /靠枕|抱枕/],
  ['软包', /软包/],
  ['拉链', /拉链/],
  ['面料', /面料|布套|皮面/],
  ['木纹', /木纹/],
  ['框架', /框架|床架|底框/],
  ['床头柜', /床头柜/],
  ['地柜', /地柜/],
  ['茶几', /茶几/],
];

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function actionConceptsIn(text: string): ActionConcept[] {
  return ACTION_CONCEPTS.filter(concept => concept.terms.some(term => text.includes(term)));
}

function drawerLocationsIn(text: string): string[] {
  const found: string[] = [];
  for (const location of DRAWER_LOCATIONS) {
    const pattern = new RegExp(`${location}[^，。；,;]{0,6}抽屉|抽屉[^，。；,;]{0,6}${location}`);
    if (pattern.test(text)) found.push(location);
  }
  return found;
}

function partKeysIn(text: string): string[] {
  const keys: string[] = [];
  for (const [key, pattern] of PART_PATTERNS) {
    if (pattern.test(text)) keys.push(key);
  }
  return keys;
}

function partOrScopeConflicts(requirementText: string, raw: SellingPointRequirementEvidence): string[] {
  const evidenceText = [raw.subject, raw.part, raw.observedAction, raw.direction, raw.result, raw.reason]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join('；');
  const conflicts: string[] = [];
  const requestDrawers = drawerLocationsIn(requirementText);
  const evidenceDrawers = drawerLocationsIn(evidenceText);
  if (requestDrawers.length && evidenceDrawers.length
    && !requestDrawers.some(location => evidenceDrawers.includes(location))) {
    conflicts.push(`部件不符：要求「${requestDrawers[0]}抽屉」，画面证据是「${evidenceDrawers[0]}抽屉」，不同位置的抽屉不能互相替代`);
  }
  const requestWhole = WHOLE_PATTERN.test(requirementText);
  const evidenceWhole = WHOLE_PATTERN.test(evidenceText);
  const evidenceLocal = evidenceText.match(LOCAL_PART_PATTERN);
  if (requestWhole && evidenceLocal && !evidenceWhole) {
    conflicts.push(`景别/主体不符：要求整体画面，画面证据只描述局部「${evidenceLocal[0]}」，局部特写不能当整体搭配`);
  }
  const requestParts = partKeysIn(requirementText);
  const evidenceParts = partKeysIn(evidenceText);
  if (requestParts.length && evidenceParts.length && !requestParts.some(part => evidenceParts.includes(part))) {
    conflicts.push(`部件不符：要求「${requestParts[0]}」，画面证据是「${evidenceParts[0]}」，不能互相替代`);
  }
  return conflicts;
}

interface EvidenceAssessment {
  outcome: ViralSellingPointEvidenceOutcome;
  status: SellingPointEvidenceStatus;
  usableFrames: number[];
  usableTimes: number[];
  evidenceFrames: number[];
  evidenceTimesUs: number[];
  supportReasons: string[];
  opposeReasons: string[];
  uncertainReasons: string[];
  reasons: string[];
}

/**
 * 对 03 已持久化的单条证据按当前要求重新做确定性核验：
 * 不信任仅凭状态 supported 的结论；方向相反、部件/景别不符、静态展示充当操作/测试均不能成为候选。
 */
function assessRequirementEvidence(requirementText: string,
  raw: SellingPointRequirementEvidence, material: ViralSellingPointComparisonMaterial): EvidenceAssessment {
  const rawStatus = raw.status;
  let status: SellingPointEvidenceStatus = rawStatus;
  let conflict = false;
  const conflictReasons: string[] = [];
  const doubtReasons: string[] = [];
  const supportReasons: string[] = [];

  if (rawStatus === 'supported' || rawStatus === 'partial') {
    if (raw.uncertainReasons.length) {
      doubtReasons.push(...raw.uncertainReasons);
      status = 'uncertain';
    }
    if (SELLING_POINT_DOUBT_REASON_PATTERN.test(raw.reason)) {
      const message = `证据说明含遮挡/方向/不符等疑点：${raw.reason}`;
      if (!doubtReasons.includes(message)) doubtReasons.push(message);
      status = 'uncertain';
    }
  }

  const observedText = [raw.observedAction, raw.direction, raw.result]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join('；');
  const direction = actionDirectionCheck(requirementText, observedText);
  if (direction) {
    if (direction.kind === 'contradiction') {
      conflict = true;
      if (!conflictReasons.includes(direction.reason)) conflictReasons.push(direction.reason);
    } else if (rawStatus === 'supported' || rawStatus === 'partial') {
      status = 'uncertain';
      if (!doubtReasons.includes(direction.reason)) doubtReasons.push(direction.reason);
    } else if (rawStatus === 'uncertain') {
      if (!doubtReasons.includes(direction.reason)) doubtReasons.push(direction.reason);
    }
  }

  if (rawStatus === 'supported' || rawStatus === 'partial' || rawStatus === 'uncertain') {
    const concepts = actionConceptsIn(requirementText);
    if (concepts.length) {
      const staticOnly = STATIC_ONLY_PATTERN.test(observedText) && !/手|正在|一手|双手/.test(raw.observedAction ?? '');
      const matched = concepts.some(concept => concept.terms.some(term => observedText.includes(term)));
      if (staticOnly || !matched) {
        if (!conflict) status = 'uncertain';
        const labels = concepts.map(concept => concept.label).join('、');
        const message = staticOnly
          ? `要求可见动作/操作或测试（${labels}），画面仅静态展示或摆放（「${observedText || '无动作描述'}」）；静态画面不能证明做过操作或测试`
          : `要求可见动作/操作或测试（${labels}），画面证据未显示对应动作（「${observedText || '无动作描述'}」）`;
        if (!doubtReasons.includes(message)) doubtReasons.push(message);
      }
    }
    const partConflicts = partOrScopeConflicts(requirementText, raw);
    for (const reason of partConflicts) {
      conflict = true;
      if (!conflictReasons.includes(reason)) conflictReasons.push(reason);
    }
  }

  const usableFrames: number[] = [];
  const usableTimes: number[] = [];
  raw.evidenceFrames.forEach((frame, index) => {
    const time = raw.evidenceTimesUs[index];
    if (typeof time === 'number' && material.usableInUs !== null && material.usableOutUs !== null
      && time >= material.usableInUs && time < material.usableOutUs) {
      usableFrames.push(frame);
      usableTimes.push(time);
    }
  });

  let outcome: ViralSellingPointEvidenceOutcome;
  const rangeText = material.usableInUs !== null && material.usableOutUs !== null
    ? `${(material.usableInUs / 1_000_000).toFixed(2)}–${(material.usableOutUs / 1_000_000).toFixed(2)} 秒` : '未知';
  if (conflict) {
    outcome = 'review';
    status = 'unsupported';
  } else if (status === 'uncertain' || status === 'partial') {
    outcome = 'review';
  } else if (status === 'supported') {
    if (!usableFrames.length) {
      outcome = 'rejected';
      const message = `证据图号/原片时间不在当前有效片段内（${rangeText}）：图号 ${raw.evidenceFrames.join('、') || '无'}`;
      conflictReasons.push(message);
    } else {
      outcome = 'candidate';
      status = 'supported';
      supportReasons.push(raw.reason || `画面证据支持：${observedText || '有可追溯证据图号'}`);
    }
  } else {
    // 03 因方向相反/冲突降为 unsupported 的证据仍然是“有候选但方向/部位冲突”→待确认，而不是直接缺镜。
    if (RAW_REVIEW_REASON_PATTERN.test(raw.reason)) {
      outcome = 'review';
      if (!doubtReasons.includes(raw.reason)) doubtReasons.push(raw.reason);
    } else {
      outcome = 'rejected';
      if (raw.reason && !conflictReasons.includes(raw.reason)) conflictReasons.push(raw.reason);
    }
  }

  const uncertainReasons = unique([...raw.uncertainReasons, ...doubtReasons]);
  const opposeReasons = unique(conflictReasons);
  const reasons = outcome === 'candidate'
    ? unique(supportReasons)
    : unique([...opposeReasons, ...uncertainReasons, ...(raw.reason ? [raw.reason] : [])]);
  return {
    outcome,
    status,
    usableFrames,
    usableTimes,
    evidenceFrames: outcome === 'candidate' ? usableFrames : [...raw.evidenceFrames],
    evidenceTimesUs: outcome === 'candidate' ? usableTimes : [...raw.evidenceTimesUs],
    supportReasons,
    opposeReasons,
    uncertainReasons,
    reasons: reasons.length ? reasons : [outcome === 'candidate' ? '画面证据支持该要求' : '画面证据不支持该要求'],
  };
}

function materialTraceOf(item: ViralMaterialItem): ViralSellingPointComparisonMaterial {
  return {
    assetId: item.assetId,
    contentFingerprint: item.contentFingerprint,
    logicalCode: item.logicalCode,
    bindingId: item.bindingId ?? '',
    fileName: item.fileName,
    sourceId: item.sourceId ?? null,
    sourceKind: item.sourceKind ?? null,
    sourceName: item.sourceName ?? item.fileName,
    sourcePath: item.sourcePath ?? '',
    sourceHealth: item.sourceHealth ?? 'unknown',
    available: item.sourceAvailable ?? true,
    excluded: false,
    usableInUs: item.usableInUs,
    usableOutUs: item.usableOutUs,
    usableRangeOrigin: item.usableRangeOrigin ?? null,
    rangeStatus: item.rangeStatus ?? null,
    platforms: [...item.platforms],
  };
}

function materialKey(material: Pick<ViralSellingPointComparisonMaterial, 'assetId' | 'contentFingerprint'>): string {
  return `${material.assetId}#${material.contentFingerprint}`;
}

function pickCurrentEvidence(set: MaterialSellingPointEvidenceSet | null,
  context: ReturnType<typeof buildSellingPointVisionContext>): MaterialSellingPointEvidence | null {
  if (!set) return null;
  let found: MaterialSellingPointEvidence | null = null;
  for (const entry of set.entries) {
    if (entry.libraryId !== context.libraryId || entry.libraryRevision !== context.libraryRevision) continue;
    if (entry.summaryVersion !== context.summaryVersion || entry.summaryFingerprint !== context.summaryFingerprint
      || entry.requirementsFingerprint !== context.requirementsFingerprint) continue;
    if (entry.frameCount !== entry.frameTimesUs.length || entry.frameCount < 1) continue;
    const covers = context.requirements.every(requirement =>
      entry.requirements.some(item => item.requirementId === requirement.id && item.requirementText === requirement.text));
    if (!covers) continue;
    // 同一内容/同一版本可能先后用不同模型重取；集合按追加顺序保存，取最新一条匹配当前上下文的证据。
    found = entry;
  }
  return found ?? reuseSellingPointObservation(set, context);
}

function isBatchAnalysisRunning(db: Database.Database, projectId: string, batchId: string): boolean {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return false;
  const row = db.prepare(`SELECT state, updatedAt FROM live_mixcut_formula_material_organize_runs
    WHERE collectionId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1`).get(collection.id) as
    { state: string; updatedAt: string } | undefined;
  if (row?.state !== 'running') return false;
  const updatedAt = Date.parse(row.updatedAt);
  return Number.isFinite(updatedAt) && Date.now() - updatedAt <= 90_000;
}

export interface ReadViralSellingPointComparisonOptions {
  libraryId?: string | null;
  platform?: ViralPlatform | null;
  /** 调用方已读过时可复用，避免重复读卖点库/素材视图；不传则自行读取。 */
  pointsView?: ViralSellingPointsView;
  materialView?: FormulaMaterialView;
}

export interface BuildViralSellingPointComparisonInput {
  batchId: string;
  libraryId: string;
  libraryRevision: number;
  summary: NonNullable<ViralSellingPointsView['summary']>;
  platform: ViralPlatform | null;
  materialRevision: number;
  catalogItems: readonly ViralMaterialItem[];
  evidenceByFingerprint: ReadonlyMap<string, MaterialSellingPointEvidenceSet | null>;
  analysisRunning: boolean;
}

function emptyCounts(): ViralSellingPointComparisonCounts {
  return {
    themes: { total: 0, visible: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, pending: 0, infoOnly: 0 },
    requirements: { total: 0, visible: 0, matched: 0, uncertain: 0, missing: 0, pending: 0 },
    materials: { eligible: 0, withCurrentEvidence: 0, pending: 0, requirementCandidateCount: 0, distinctCandidateMaterials: 0 },
  };
}

function buildUnavailableView(input: {
  mode: 'legacy' | 'no_library';
  batchId: string;
  platform: ViralPlatform | null;
  libraryId: string | null;
  libraryRevision: number;
  reason: string;
}): ViralSellingPointComparisonView {
  const scope: ViralSellingPointComparisonScope = {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    batchId: input.batchId,
    platform: input.platform,
    platformFiltered: input.platform !== null,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    materialRevision: 0,
    totalThemes: 0,
    visibleThemes: 0,
    infoOnlyThemes: 0,
    totalRequirements: 0,
    visibleRequirements: 0,
    eligibleMaterialCount: 0,
    materialScopeFingerprint: sha256({ mode: input.mode, batchId: input.batchId, platform: input.platform }),
    scopeNote: input.reason,
  };
  return {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    mode: input.mode,
    status: 'pending',
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    summaryVersion: null,
    summaryFingerprint: null,
    requirementsFingerprint: null,
    batchId: input.batchId,
    platform: input.platform,
    materialRevision: 0,
    materialScopeFingerprint: scope.materialScopeFingerprint,
    comparisonFingerprint: sha256({ version: VIRAL_SELLING_POINT_COMPARISON_VERSION, mode: input.mode,
      libraryId: input.libraryId, libraryRevision: input.libraryRevision, batchId: input.batchId, platform: input.platform }),
    analysisRunning: false,
    pendingReasons: [input.reason],
    pendingMaterials: [],
    scope,
    counts: emptyCounts(),
    themes: [],
    requirements: [],
    candidates: [],
    candidateMaterials: [],
  };
}

function buildInfoOnlyView(input: {
  batchId: string;
  libraryId: string;
  libraryRevision: number;
  summary: NonNullable<ViralSellingPointsView['summary']>;
  platform: ViralPlatform | null;
  materialRevision: number;
  catalogItems: readonly ViralMaterialItem[];
}): ViralSellingPointComparisonView {
  const scopeFingerprint = sha256({ version: VIRAL_SELLING_POINT_COMPARISON_VERSION, mode: 'info_only',
    batchId: input.batchId, platform: input.platform, libraryId: input.libraryId, libraryRevision: input.libraryRevision,
    materialRevision: input.materialRevision,
    materials: input.catalogItems.map(item => materialTraceOf(item)) });
  const themes: ViralSellingPointThemeComparison[] = input.summary.themes.map(theme => ({
    themeId: theme.id,
    ordinal: theme.ordinal,
    title: theme.title,
    detail: theme.detail,
    kind: theme.kind,
    status: 'info_only',
    statusLabel: VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS.info_only,
    factIds: [...theme.factIds],
    requirements: [],
    candidates: [],
    candidateMaterialCount: 0,
    reviewCandidates: [],
    rejected: [],
    matchedRequirementIds: [],
    uncertainRequirementIds: [],
    missingRequirementIds: [],
    reasons: ['仅资料：只作文字依据，不进入画面覆盖率或缺镜分母'],
  }));
  const counts = emptyCounts();
  counts.themes.total = themes.length;
  counts.themes.infoOnly = themes.length;
  counts.materials.eligible = input.catalogItems.length;
  const scope: ViralSellingPointComparisonScope = {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    batchId: input.batchId,
    platform: input.platform,
    platformFiltered: input.platform !== null,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    materialRevision: input.materialRevision,
    totalThemes: themes.length,
    visibleThemes: 0,
    infoOnlyThemes: themes.length,
    totalRequirements: 0,
    visibleRequirements: 0,
    eligibleMaterialCount: input.catalogItems.length,
    materialScopeFingerprint: scopeFingerprint,
    scopeNote: `共 ${themes.length} 个主题，全部为仅资料（不计入覆盖率或缺镜分母）；没有可见画面要求需要对照。`,
  };
  return {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    mode: 'info_only',
    status: 'complete',
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    summaryVersion: input.summary.version,
    summaryFingerprint: null,
    requirementsFingerprint: null,
    batchId: input.batchId,
    platform: input.platform,
    materialRevision: input.materialRevision,
    materialScopeFingerprint: scopeFingerprint,
    comparisonFingerprint: sha256({ scope: scopeFingerprint, mode: 'info_only' }),
    analysisRunning: false,
    pendingReasons: [],
    pendingMaterials: [],
    scope,
    counts,
    themes,
    requirements: [],
    candidates: [],
    candidateMaterials: [],
  };
}

/** 确定性对照的纯计算入口：输入全部来自已读出的当前视图与已持久化证据，不做 I/O。 */
export function buildViralSellingPointComparison(input: BuildViralSellingPointComparisonInput): ViralSellingPointComparisonView {
  const { summary, platform } = input;
  const context = buildSellingPointVisionContext({
    libraryId: input.libraryId, libraryRevision: input.libraryRevision, summary,
  });
  const visibleThemesCount = summary.themes.filter(theme => theme.kind === 'core' && theme.visibleRequirements.length > 0).length;
  if (!context.requirements.length) {
    return buildInfoOnlyView({
      batchId: input.batchId, libraryId: input.libraryId, libraryRevision: input.libraryRevision,
      summary, platform, materialRevision: input.materialRevision, catalogItems: input.catalogItems,
    });
  }

  // 画面候选只取可用画面素材；口播镜头（含明确 voiceType=yes 的）不是画面演示候选。
  const visualItems = input.catalogItems.filter(item => !item.voiceOver && item.voiceType !== 'yes');
  const pendingMaterials: ViralSellingPointPendingMaterial[] = [];
  const ready = new Map<string, { item: ViralMaterialItem; material: ViralSellingPointComparisonMaterial; entry: MaterialSellingPointEvidence }>();
  for (const item of visualItems) {
    const material = materialTraceOf(item);
    const reasons: string[] = [];
    if (item.missing.some(reason => reason.includes('画面分析'))) reasons.push('缺画面分析');
    if (item.usableInUs === null || item.usableOutUs === null || item.usableOutUs <= item.usableInUs) {
      reasons.push('有效片段未就绪');
    }
    let entry: MaterialSellingPointEvidence | null = null;
    if (!reasons.includes('缺画面分析')) {
      const set = input.evidenceByFingerprint.get(item.contentFingerprint) ?? null;
      entry = pickCurrentEvidence(set, context);
      if (!entry) reasons.push(`缺当前卖点库第 ${input.libraryRevision} 版的完整定向证据`);
    }
    if (reasons.length || !entry) {
      pendingMaterials.push({
        assetId: item.assetId, contentFingerprint: item.contentFingerprint, logicalCode: item.logicalCode,
        bindingId: material.bindingId, fileName: item.fileName, reasons,
      });
    } else {
      ready.set(materialKey(material), { item, material, entry });
    }
  }
  const pendingReasons: string[] = [];
  if (!visualItems.length) {
    pendingReasons.push('本批没有可对照的可用画面素材（口播、废片、离线或平台不可用的素材不参与）');
  }
  if (pendingMaterials.length) {
    pendingReasons.push(`还有 ${pendingMaterials.length} 条可用画面素材缺当前卖点库第 ${input.libraryRevision} 版的完整定向证据`);
  }
  if (input.analysisRunning) {
    pendingReasons.push('素材正在补看或重分析中，完成后再确认对照结果');
  }
  const complete = pendingReasons.length === 0 && pendingMaterials.length === 0;

  const materialsSorted = [...input.catalogItems]
    .sort((left, right) => left.logicalCode.localeCompare(right.logicalCode, 'en', { numeric: true })
      || left.assetId.localeCompare(right.assetId));
  const scopePayload = {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    batchId: input.batchId,
    platform,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    summaryVersion: summary.version,
    summaryFingerprint: context.summaryFingerprint,
    requirementsFingerprint: context.requirementsFingerprint,
    materials: materialsSorted.map(item => materialTraceOf(item)),
    analysisRunning: input.analysisRunning,
  };
  const materialScopeFingerprint = sha256(scopePayload);
  const evidencePayload = [...ready.values()]
    .sort((left, right) => left.material.logicalCode.localeCompare(right.material.logicalCode, 'en', { numeric: true })
      || left.material.assetId.localeCompare(right.material.assetId))
    .map(({ entry }) => ({
      contentFingerprint: entry.bindingKey,
      version: entry.version,
      method: entry.method,
      model: entry.model,
      frameCount: entry.frameCount,
      frameTimesUs: entry.frameTimesUs,
      requirements: entry.requirements.map(requirement => ({
        requirementId: requirement.requirementId, status: requirement.status, seen: requirement.seen,
        evidenceFrames: requirement.evidenceFrames, evidenceTimesUs: requirement.evidenceTimesUs,
        subject: requirement.subject, part: requirement.part, direction: requirement.direction,
        observedAction: requirement.observedAction, result: requirement.result, reason: requirement.reason,
        uncertainReasons: requirement.uncertainReasons,
      })),
    }));
  const evidenceFingerprint = sha256(evidencePayload);
  const comparisonFingerprint = sha256({
    scope: materialScopeFingerprint, evidence: evidenceFingerprint, status: complete ? 'complete' : 'pending',
    pendingReasons, pendingMaterials,
  });

  const makeItem = (theme: { id: string; title: string; factIds: string[] },
    requirement: ViralVisibleRequirement, material: ViralSellingPointComparisonMaterial,
    entry: MaterialSellingPointEvidence, raw: SellingPointRequirementEvidence | null): ViralSellingPointEvidenceAssessmentItem => {
    const base = {
      libraryId: input.libraryId, libraryRevision: input.libraryRevision,
      themeId: theme.id, themeTitle: theme.title, requirementId: requirement.id, requirementText: requirement.text,
      factIds: [...theme.factIds], requirementFactIds: [...requirement.factIds],
      material,
      evidenceBindingKey: entry.bindingKey, evidenceVersion: entry.version, evidenceMethod: entry.method,
      summaryFingerprint: entry.summaryFingerprint, requirementsFingerprint: entry.requirementsFingerprint,
      frameCount: entry.frameCount,
    };
    if (!raw) {
      return {
        ...base, outcome: 'review', accepted: false,
        evidenceStatus: 'uncertain', status: 'uncertain', seen: false,
        subject: null, part: null, direction: null, observedAction: null, result: null,
        evidenceFrames: [], evidenceTimesUs: [], usableEvidenceFrames: [], usableEvidenceTimesUs: [],
        reason: '定向证据中缺少这条可见要求的记录，按待确认处理',
        supportReasons: [], opposeReasons: [], uncertainReasons: ['定向证据不完整'],
        reasons: ['定向证据中缺少这条可见要求的记录，按待确认处理'],
      };
    }
    const assessment = assessRequirementEvidence(requirement.text, raw, material);
    return {
      ...base,
      outcome: assessment.outcome,
      accepted: assessment.outcome === 'candidate',
      evidenceStatus: raw.status,
      status: assessment.status,
      seen: raw.seen,
      subject: raw.subject, part: raw.part, direction: raw.direction,
      observedAction: raw.observedAction, result: raw.result,
      evidenceFrames: assessment.evidenceFrames, evidenceTimesUs: assessment.evidenceTimesUs,
      usableEvidenceFrames: assessment.usableFrames, usableEvidenceTimesUs: assessment.usableTimes,
      reason: raw.reason,
      supportReasons: assessment.supportReasons, opposeReasons: assessment.opposeReasons,
      uncertainReasons: assessment.uncertainReasons, reasons: assessment.reasons,
    };
  };

  const pendingReasonList = [...pendingReasons];
  if (pendingMaterials.length) {
    pendingReasonList.push(...unique(pendingMaterials.flatMap(item => item.reasons)));
  }

  const themes: ViralSellingPointThemeComparison[] = summary.themes.map(theme => {
    if (theme.kind === 'info_only' || !theme.visibleRequirements.length) {
      return {
        themeId: theme.id, ordinal: theme.ordinal, title: theme.title, detail: theme.detail, kind: theme.kind,
        status: 'info_only', statusLabel: VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS.info_only,
        factIds: [...theme.factIds], requirements: [], candidates: [], candidateMaterialCount: 0,
        reviewCandidates: [], rejected: [], matchedRequirementIds: [], uncertainRequirementIds: [],
        missingRequirementIds: [], reasons: ['仅资料：只作文字依据，不进入画面覆盖率或缺镜分母'],
      };
    }
    if (!complete) {
      const requirements: ViralSellingPointRequirementComparison[] = theme.visibleRequirements.map(requirement => ({
        requirementId: requirement.id, themeId: theme.id, themeTitle: theme.title, text: requirement.text,
        factIds: [...requirement.factIds],
        status: 'pending', statusLabel: VIRAL_SELLING_POINT_REQUIREMENT_STATUS_LABELS.pending,
        candidateCount: 0, reviewCount: 0, rejectedCount: 0,
        candidates: [], reviewCandidates: [], rejected: [],
        reasons: pendingReasonList.length ? pendingReasonList : ['对照尚未完成'],
      }));
      return {
        themeId: theme.id, ordinal: theme.ordinal, title: theme.title, detail: theme.detail, kind: theme.kind,
        status: 'pending', statusLabel: VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS.pending,
        factIds: [...theme.factIds], requirements, candidates: [], candidateMaterialCount: 0,
        reviewCandidates: [], rejected: [], matchedRequirementIds: [], uncertainRequirementIds: [],
        missingRequirementIds: [],
        reasons: pendingReasonList.length ? pendingReasonList : ['对照尚未完成'],
      };
    }
    const requirements: ViralSellingPointRequirementComparison[] = theme.visibleRequirements.map(requirement => {
      const items: ViralSellingPointEvidenceAssessmentItem[] = [];
      for (const [key, { material, entry }] of ready) {
        void key;
        const raw = entry.requirements.find(item => item.requirementId === requirement.id
          && item.requirementText === requirement.text) ?? null;
        items.push(makeItem(theme, requirement, material, entry, raw));
      }
      // 同素材身份在单条要求内只保留一条（ready 本身按素材身份唯一；此处再按身份去重防未来扩展重复）。
      const byMaterial = new Map<string, ViralSellingPointEvidenceAssessmentItem>();
      for (const item of items) {
        const key = materialKey(item.material);
        if (!byMaterial.has(key)) byMaterial.set(key, item);
      }
      const deduped = [...byMaterial.values()].sort((left, right) =>
        left.material.logicalCode.localeCompare(right.material.logicalCode, 'en', { numeric: true })
        || left.material.assetId.localeCompare(right.material.assetId));
      const candidates = deduped.filter(item => item.outcome === 'candidate');
      const reviewCandidates = deduped.filter(item => item.outcome === 'review');
      const rejected = deduped.filter(item => item.outcome === 'rejected');
      let status: ViralSellingPointRequirementComparisonStatus;
      if (reviewCandidates.length) status = 'uncertain';
      else if (candidates.length) status = 'matched';
      else status = 'missing';
      const reasons = status === 'matched'
        ? [`${candidates.length} 条可用素材有当前版本支持证据`]
        : status === 'uncertain'
          ? unique(reviewCandidates.flatMap(item => item.reasons)).slice(0, 12)
          : unique(rejected.flatMap(item => item.reasons)).slice(0, 8).length
            ? unique(rejected.flatMap(item => item.reasons)).slice(0, 8)
            : ['本批可用画面素材均未看到该要求'];
      return {
        requirementId: requirement.id, themeId: theme.id, themeTitle: theme.title, text: requirement.text,
        factIds: [...requirement.factIds],
        status, statusLabel: VIRAL_SELLING_POINT_REQUIREMENT_STATUS_LABELS[status],
        candidateCount: candidates.length, reviewCount: reviewCandidates.length, rejectedCount: rejected.length,
        candidates, reviewCandidates, rejected, reasons,
      };
    });
    const candidateMap = new Map<string, ViralSellingPointThemeCandidate>();
    for (const requirement of requirements) {
      for (const candidate of requirement.candidates) {
        const key = materialKey(candidate.material);
        const existing = candidateMap.get(key);
        if (existing) {
          if (!existing.requirementIds.includes(requirement.requirementId)) existing.requirementIds.push(requirement.requirementId);
        } else {
          candidateMap.set(key, { ...candidate, requirementIds: [requirement.requirementId] });
        }
      }
    }
    const candidates = [...candidateMap.values()].sort((left, right) =>
      left.material.logicalCode.localeCompare(right.material.logicalCode, 'en', { numeric: true })
      || left.material.assetId.localeCompare(right.material.assetId));
    const reviewCandidates = requirements.flatMap(requirement => requirement.reviewCandidates);
    const rejected = requirements.flatMap(requirement => requirement.rejected);
    const matchedRequirementIds = requirements.filter(item => item.status === 'matched').map(item => item.requirementId);
    const uncertainRequirementIds = requirements.filter(item => item.status === 'uncertain').map(item => item.requirementId);
    const missingRequirementIds = requirements.filter(item => item.status === 'missing').map(item => item.requirementId);
    let status: ViralSellingPointComparisonStatus;
    if (uncertainRequirementIds.length) status = 'uncertain';
    else if (!missingRequirementIds.length && matchedRequirementIds.length === requirements.length) status = 'matched';
    else if (matchedRequirementIds.length) status = 'partial';
    else status = 'missing';
    const reasons = status === 'uncertain'
      ? requirements.filter(item => item.status === 'uncertain').flatMap(item => item.reasons).slice(0, 12)
      : status === 'matched'
        ? [`全部 ${requirements.length} 项可见要求均有可用画面证据`]
        : status === 'partial'
          ? [`已满足 ${matchedRequirementIds.length}/${requirements.length} 项可见要求，缺：${missingRequirementIds
            .map(id => requirements.find(item => item.requirementId === id)?.text ?? id).join('、')}`]
          : [`全部 ${requirements.length} 项可见要求均未找到可用画面`];
    return {
      themeId: theme.id, ordinal: theme.ordinal, title: theme.title, detail: theme.detail, kind: theme.kind,
      status, statusLabel: VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS[status],
      factIds: [...theme.factIds], requirements, candidates, candidateMaterialCount: candidates.length,
      reviewCandidates, rejected, matchedRequirementIds, uncertainRequirementIds, missingRequirementIds, reasons,
    };
  });

  const requirements = themes.flatMap(theme => theme.requirements);
  const candidates = requirements.flatMap(requirement => requirement.candidates);
  const candidateMaterialMap = new Map<string, ViralSellingPointCandidateMaterialSummary>();
  for (const candidate of candidates) {
    const key = materialKey(candidate.material);
    const existing = candidateMaterialMap.get(key);
    if (existing) {
      if (!existing.themeIds.includes(candidate.themeId)) existing.themeIds.push(candidate.themeId);
      if (!existing.requirementIds.includes(candidate.requirementId)) existing.requirementIds.push(candidate.requirementId);
      if (!existing.evidenceBindingKeys.includes(candidate.evidenceBindingKey)) {
        existing.evidenceBindingKeys.push(candidate.evidenceBindingKey);
      }
    } else {
      candidateMaterialMap.set(key, {
        material: candidate.material, themeIds: [candidate.themeId],
        requirementIds: [candidate.requirementId], evidenceBindingKeys: [candidate.evidenceBindingKey],
      });
    }
  }
  const candidateMaterials = [...candidateMaterialMap.values()].sort((left, right) =>
    left.material.logicalCode.localeCompare(right.material.logicalCode, 'en', { numeric: true })
    || left.material.assetId.localeCompare(right.material.assetId));

  const counts = emptyCounts();
  counts.themes.total = themes.length;
  counts.themes.visible = visibleThemesCount;
  for (const theme of themes) {
    if (theme.status === 'info_only') { counts.themes.infoOnly += 1; continue; }
    if (theme.status === 'matched') counts.themes.matched += 1;
    else if (theme.status === 'partial') counts.themes.partial += 1;
    else if (theme.status === 'uncertain') counts.themes.uncertain += 1;
    else if (theme.status === 'missing') counts.themes.missing += 1;
    else counts.themes.pending += 1;
  }
  counts.requirements.total = context.requirements.length;
  counts.requirements.visible = context.requirements.length;
  for (const requirement of requirements) {
    if (requirement.status === 'matched') counts.requirements.matched += 1;
    else if (requirement.status === 'uncertain') counts.requirements.uncertain += 1;
    else if (requirement.status === 'missing') counts.requirements.missing += 1;
    else counts.requirements.pending += 1;
  }
  counts.materials.eligible = visualItems.length;
  counts.materials.withCurrentEvidence = ready.size;
  counts.materials.pending = pendingMaterials.length;
  counts.materials.requirementCandidateCount = candidates.length;
  counts.materials.distinctCandidateMaterials = candidateMaterials.length;

  const visibleThemeCount = themes.filter(theme => theme.kind === 'core' && theme.requirements.length > 0).length;
  const infoOnlyThemeCount = themes.length - visibleThemeCount;
  const scope: ViralSellingPointComparisonScope = {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    batchId: input.batchId,
    platform,
    platformFiltered: platform !== null,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    materialRevision: input.materialRevision,
    totalThemes: themes.length,
    visibleThemes: visibleThemeCount,
    infoOnlyThemes: infoOnlyThemeCount,
    totalRequirements: context.requirements.length,
    visibleRequirements: context.requirements.length,
    eligibleMaterialCount: visualItems.length,
    materialScopeFingerprint,
    scopeNote: `共 ${themes.length} 个主题，其中 ${visibleThemeCount} 个含可见要求（计入覆盖率分母），`
      + `${infoOnlyThemeCount} 个仅资料（不计入分母）；可见要求 ${context.requirements.length} 项为需求分母；`
      + `候选按素材身份去重；范围：${platform ?? '全部平台平台可用'}；废片、离线、无有效片段或平台不符素材不进入候选。`,
  };
  return {
    version: VIRAL_SELLING_POINT_COMPARISON_VERSION,
    mode: 'targeted',
    status: complete ? 'complete' : 'pending',
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    summaryVersion: summary.version,
    summaryFingerprint: context.summaryFingerprint,
    requirementsFingerprint: context.requirementsFingerprint,
    batchId: input.batchId,
    platform,
    materialRevision: input.materialRevision,
    materialScopeFingerprint,
    comparisonFingerprint,
    analysisRunning: input.analysisRunning,
    pendingReasons: pendingReasonList,
    pendingMaterials,
    scope,
    counts,
    themes,
    requirements,
    candidates,
    candidateMaterials,
  };
}

/**
 * 只读读取当前批次的确定性卖点对照。不写库、不调用模型、不触发写稿。
 * - 没有卖点库 → mode=no_library；旧卖点库无摘要 → mode=legacy（走旧兼容路径）；
 * - 摘要只有仅资料 → mode=info_only、complete；
 * - 有可见要求 → mode=targeted，按当前素材范围与 03 证据确定性汇总；未齐备时为 pending。
 */
export function readViralSellingPointComparisonView(db: Database.Database, projectId: string, batchId: string,
  options: ReadViralSellingPointComparisonOptions = {}): ViralSellingPointComparisonView {
  const platform = options.platform ?? null;
  const pointsView = options.pointsView ?? readSellingPointsView(db, projectId, options.libraryId ?? undefined);
  const library = pointsView.library;
  if (!library) {
    return buildUnavailableView({
      mode: 'no_library', batchId, platform, libraryId: null, libraryRevision: pointsView.revision,
      reason: '这个任务还没有可用的卖点库版本，暂不能按卖点逐项对照画面',
    });
  }
  const summary = pointsView.summary;
  if (!summary) {
    return buildUnavailableView({
      mode: 'legacy', batchId, platform, libraryId: library.id, libraryRevision: library.revision,
      reason: '当前卖点库版本是旧格式（没有归纳摘要与可见画面要求），没有可逐项对照的可见要求；沿用旧兼容对照',
    });
  }
  const materialView = options.materialView ?? readFormulaMaterialView(db, projectId, batchId);
  const catalog = buildViralMaterialCatalog(materialView, platform);
  const context = buildSellingPointVisionContext({
    libraryId: library.id, libraryRevision: library.revision, summary,
  });
  if (!context.requirements.length) {
    return buildInfoOnlyView({
      batchId, libraryId: library.id, libraryRevision: library.revision, summary, platform,
      materialRevision: materialView.revision, catalogItems: catalog.items,
    });
  }
  const analyses = listFormulaMaterialAnalyses(db, projectId);
  const evidenceByFingerprint = new Map<string, MaterialSellingPointEvidenceSet | null>();
  for (const [fingerprint, analysis] of analyses) {
    evidenceByFingerprint.set(fingerprint, readMaterialSellingPointEvidenceSet(analysis.analysis.sellingPointEvidence));
  }
  const analysisRunning = isBatchAnalysisRunning(db, projectId, batchId);
  return buildViralSellingPointComparison({
    batchId,
    libraryId: library.id,
    libraryRevision: library.revision,
    summary,
    platform,
    materialRevision: materialView.revision,
    catalogItems: catalog.items,
    evidenceByFingerprint,
    analysisRunning,
  });
}

/**
 * 08/写稿前置只读依据：只返回已勾选事实、完全勾选主题与来自这些主题的确定性候选；
 * 部分勾选时未选事实/其所在主题的标题、详解、要求、候选全部不返回（取消的参数不能由摘要/组标题/旧候选回流）。
 * 旧脚本/旧证据保持其冻结快照，不由本函数改写。
 */
export function readViralCopyEvidence(db: Database.Database, projectId: string, batchId: string,
  options: { platform?: ViralPlatform | null; libraryId?: string | null } = {}): ViralCopyEvidenceView {
  const platform = options.platform ?? null;
  const pointsView = readSellingPointsView(db, projectId, options.libraryId ?? undefined);
  const library = pointsView.library;
  const writeContext = sellingPointWriteContext(pointsView);
  const materialView = readFormulaMaterialView(db, projectId, batchId);
  const fullComparison = readViralSellingPointComparisonView(db, projectId, batchId, {
    libraryId: options.libraryId ?? null, platform, pointsView, materialView,
  });
  const checkedThemeIds = new Set(writeContext.themes.map(theme => theme.id));
  const checkedThemes = fullComparison.themes.filter(theme => checkedThemeIds.has(theme.themeId));
  const checkedRequirements = checkedThemes.flatMap(theme => theme.requirements);
  const candidates = checkedRequirements.flatMap(requirement => requirement.candidates);
  const candidateMaterialMap = new Map<string, ViralSellingPointCandidateMaterialSummary>();
  for (const candidate of candidates) {
    const key = materialKey(candidate.material);
    const existing = candidateMaterialMap.get(key);
    if (existing) {
      if (!existing.themeIds.includes(candidate.themeId)) existing.themeIds.push(candidate.themeId);
      if (!existing.requirementIds.includes(candidate.requirementId)) existing.requirementIds.push(candidate.requirementId);
      if (!existing.evidenceBindingKeys.includes(candidate.evidenceBindingKey)) {
        existing.evidenceBindingKeys.push(candidate.evidenceBindingKey);
      }
    } else {
      candidateMaterialMap.set(key, {
        material: candidate.material, themeIds: [candidate.themeId],
        requirementIds: [candidate.requirementId], evidenceBindingKeys: [candidate.evidenceBindingKey],
      });
    }
  }
  const candidateMaterials = [...candidateMaterialMap.values()].sort((left, right) =>
    left.material.logicalCode.localeCompare(right.material.logicalCode, 'en', { numeric: true })
    || left.material.assetId.localeCompare(right.material.assetId));
  const themeCounts = { total: checkedThemes.length, visible: 0, matched: 0, partial: 0, uncertain: 0, missing: 0, pending: 0, infoOnly: 0 };
  for (const theme of checkedThemes) {
    if (theme.status === 'info_only') { themeCounts.infoOnly += 1; continue; }
    themeCounts.visible += 1;
    if (theme.status === 'matched') themeCounts.matched += 1;
    else if (theme.status === 'partial') themeCounts.partial += 1;
    else if (theme.status === 'uncertain') themeCounts.uncertain += 1;
    else if (theme.status === 'missing') themeCounts.missing += 1;
    else themeCounts.pending += 1;
  }
  const requirementCounts = { total: checkedRequirements.length, visible: checkedRequirements.length,
    matched: 0, uncertain: 0, missing: 0, pending: 0 };
  for (const requirement of checkedRequirements) {
    if (requirement.status === 'matched') requirementCounts.matched += 1;
    else if (requirement.status === 'uncertain') requirementCounts.uncertain += 1;
    else if (requirement.status === 'missing') requirementCounts.missing += 1;
    else requirementCounts.pending += 1;
  }
  const scopedScope: ViralSellingPointComparisonScope = {
    ...fullComparison.scope,
    totalThemes: themeCounts.total,
    visibleThemes: themeCounts.visible,
    infoOnlyThemes: themeCounts.infoOnly,
    totalRequirements: requirementCounts.total,
    visibleRequirements: requirementCounts.visible,
    scopeNote: `写稿依据范围：仅已完全勾选的主题 ${themeCounts.total} 个（含可见要求 ${themeCounts.visible} 个、`
      + `仅资料 ${themeCounts.infoOnly} 个）与可见要求 ${requirementCounts.total} 项；`
      + `未勾选或部分勾选主题的标题、要求、候选不进入本视图；候选按素材身份去重。`,
  };
  const comparison: ViralSellingPointComparisonView = {
    ...fullComparison,
    themes: checkedThemes,
    requirements: checkedRequirements,
    candidates,
    candidateMaterials,
    scope: scopedScope,
    counts: {
      themes: themeCounts,
      requirements: requirementCounts,
      materials: {
        ...fullComparison.counts.materials,
        requirementCandidateCount: candidates.length,
        distinctCandidateMaterials: candidateMaterials.length,
      },
    },
  };
  const usableThemes = checkedThemes.map(theme => ({
    themeId: theme.themeId,
    title: theme.title,
    status: theme.status,
    statusLabel: theme.statusLabel,
    factIds: [...theme.factIds],
    requirementIds: theme.requirements.map(requirement => requirement.requirementId),
    candidateMaterialCount: theme.candidateMaterialCount,
  }));
  return {
    version: VIRAL_COPY_EVIDENCE_VERSION,
    libraryId: library?.id ?? null,
    libraryRevision: library?.revision ?? pointsView.revision,
    platform,
    materialRevision: materialView.revision,
    facts: checkedSellingPointFacts(pointsView),
    themes: writeContext.themes,
    productSummary: writeContext.productSummary,
    comparison,
    candidates,
    candidateMaterials,
    usableThemes,
    pendingReasons: fullComparison.pendingReasons,
  };
}

/**
 * 写稿计划用：把确定性对照折算成每个已勾选事实的 `hasFootage/materialCodes` 提示。
 * 只对“引用事实全部已勾选”的主题给出候选；部分勾选主题不把组内标题/要求/候选带回。
 * 未完成对照或只有待确认证据时返回 null（未知），不冒充缺镜；旧格式/无摘要不启用本提示。
 */
export function viralFootageHintsForFacts(
  view: Pick<ViralSellingPointsView, 'points' | 'summary'>,
  comparison: ViralSellingPointComparisonView,
): Map<string, ViralFactFootageHint> {
  const result = new Map<string, ViralFactFootageHint>();
  if (comparison.mode === 'legacy' || comparison.mode === 'no_library') return result;
  const checkedThemeIds = new Set(checkedSellingPointThemes(view).map(theme => theme.id));
  for (const point of view.points) {
    result.set(point.id, { hasFootage: null, materialCodes: [], footageVerified: true, verificationStatus: 'unknown' });
  }
  if (comparison.status !== 'complete') return result;
  const states = new Map<string, { codes: Set<string>; missing: boolean; ambiguous: boolean }>();
  const stateOf = (factId: string) => {
    let state = states.get(factId);
    if (!state) { state = { codes: new Set<string>(), missing: false, ambiguous: false }; states.set(factId, state); }
    return state;
  };
  for (const theme of comparison.themes) {
    if (theme.kind === 'info_only') continue;
    if (!checkedThemeIds.has(theme.themeId)) continue;
    const resolvedFacts = new Set<string>();
    for (const requirement of theme.requirements) {
      const factIds = requirement.factIds.length ? requirement.factIds : theme.factIds;
      if (requirement.status === 'matched') {
        const codes = unique(requirement.candidates.map(candidate => candidate.material.logicalCode));
        for (const factId of factIds) {
          if (!result.has(factId)) continue;
          const state = stateOf(factId);
          if (codes.length) for (const code of codes) state.codes.add(code);
          else state.ambiguous = true;
          if (codes.length) state.missing = false;
          resolvedFacts.add(factId);
        }
      } else if (requirement.status === 'missing') {
        for (const factId of factIds) {
          if (!result.has(factId)) continue;
          const state = stateOf(factId);
          if (state.codes.size === 0) state.missing = true;
          resolvedFacts.add(factId);
        }
      } else {
        // uncertain/pending：证据未定，保持 unknown，不当作缺镜也不当作有候选。
        for (const factId of factIds) if (result.has(factId)) stateOf(factId).ambiguous = true;
      }
    }
    const themeCodes = unique(theme.candidates.map(candidate => candidate.material.logicalCode));
    for (const factId of theme.factIds) {
      if (!result.has(factId)) continue;
      if (resolvedFacts.has(factId)) continue;
      if (theme.status === 'matched' || theme.status === 'partial') {
        if (themeCodes.length) {
          const state = stateOf(factId);
          for (const code of themeCodes) state.codes.add(code);
          state.missing = false;
        } else stateOf(factId).ambiguous = true;
      } else if (theme.status === 'missing') {
        const state = stateOf(factId);
        if (state.codes.size === 0) state.missing = true;
      } else {
        stateOf(factId).ambiguous = true;
      }
    }
  }
  for (const point of view.points) {
    const state = states.get(point.id);
    const codes = state ? [...state.codes] : [];
    if (codes.length) {
      result.set(point.id, { hasFootage: true, materialCodes: codes, footageVerified: true, verificationStatus: 'verified_candidates' });
    } else if (state?.missing && !state.ambiguous) {
      result.set(point.id, { hasFootage: false, materialCodes: [], footageVerified: true, verificationStatus: 'verified_empty' });
    } else {
      result.set(point.id, { hasFootage: null, materialCodes: [], footageVerified: true, verificationStatus: 'unknown' });
    }
  }
  return result;
}
