/**
 * 05 写稿计划：先分配买家问题、主卖点、原文依据、候选动作和结尾意图，再写稿。
 *
 * 纯函数：不读数据库、不调模型、不碰文件。计划只记录写稿依据，不锁定最终镜头；
 * 最终生成仍由 formula/line-matching.ts 按最终稿重新核验候选与编号公式。
 *
 * 版本 copy-plan/1。旧运行/旧稿没有这些字段时按旧路径处理，不把缺失当成已验证。
 */
import type { ViralMaterialItem } from './material-catalog.ts';
import { isViralPlatformUsable, type ViralPlatform } from './platforms.ts';
import { tokenizeViralTemplateMatch } from './templates.ts';
import { CERT_WORDS, MATERIAL_WORDS, type ViralSellingPointLimitKind } from './selling-point-rules.ts';
import { CLAIM_RULES } from './copy-check.ts';
import { assignedVoiceParts } from './voice-quota.ts';
import type {
  ViralCopySegment,
  ViralCopySellingPoint,
  ViralCopyTemplateInput,
  ViralCopyWarning,
} from './copywriter.ts';

import { COPY_PLAN_VERSION } from './writing-version.ts';
export { COPY_PLAN_VERSION };
export type ViralCopyPlanVersion = typeof COPY_PLAN_VERSION;

/** 每条写稿要回答的一个明确买家问题。问题由卖点标题/事实派生，并标明来源。 */
export interface ViralCopyBuyerQuestion {
  id: string;
  /** 主卖点 id。 */
  pointId: string;
  /** 问题主题（卖点标题）。 */
  topic: string;
  text: string;
  /** detail=有详情页原文依据；derived=只有卖点标题/规范化事实，来源不足。 */
  source: 'detail' | 'derived';
  /** 详情页原文（证据引用），缺失时为空。 */
  evidenceQuote: string;
  /** 来源或覆盖不足的原因；完整时不出现。 */
  coverageReason?: string;
}

/** 结构化限定：保留 kind 与原文，不再压成 string 丢类型。 */
export interface ViralCopyPlanLimit {
  kind: ViralSellingPointLimitKind;
  text: string;
}

/** 一条可引用的商品原文证据。applicableModels 只从 kind=model 的限定派生。 */
export interface ViralCopyPlanEvidenceRef {
  index: number;
  pointId: string;
  title: string;
  factText: string;
  /** 详情页原文引用（旧快照只有 evidence 字段时取它）。 */
  evidenceQuote: string;
  detail: string;
  limits: ViralCopyPlanLimit[];
  applicableModels: string[];
  hasFootage: boolean | null;
  materialCodes: string[];
  source: 'detail' | 'derived';
  coverageReason?: string;
}

/** 02 动作/状态证据的写稿候选快照；缺失时不伪造。 */
export interface ViralCopyCandidateAction {
  id: string;
  materialCode: string;
  assetId: string;
  contentFingerprint: string;
  factId: string;
  kind: 'transition' | 'continuous' | 'state';
  subject: string;
  location: string | null;
  action: string | null;
  description: string;
  beforeStates: string[];
  afterStates: string[];
  startUs: number | null;
  doneUs: number | null;
  observedFromUs: number;
  endUs: number;
  evidenceTimesUs: number[];
  uncertainReasons: string[];
  evidenceVersion: string;
  usableInUs: number | null;
  usableOutUs: number | null;
}

/** 结尾意图：不是最终文案，写稿须在最后一段末句落地。 */
export interface ViralCopyEndingIntent {
  kind: 'action_cta';
  /** 需要收束的买家问题 id。 */
  questionId: string;
  textNeed: string;
  source: 'derived';
}

export interface ViralCopyCoverage {
  complete: boolean;
  reasons: string[];
}

export interface ViralCopyPlanFields {
  planVersion: ViralCopyPlanVersion;
  primaryPointId: string;
  buyerQuestion: ViralCopyBuyerQuestion;
  evidenceRefs: ViralCopyPlanEvidenceRef[];
  candidateActions: ViralCopyCandidateAction[];
  ending: ViralCopyEndingIntent;
  coverage: ViralCopyCoverage;
}

export interface ViralCopyPlanUsage {
  questionUses: Map<string, number>;
  pointUses: Map<string, number>;
  /** `${templateEntryId}#${pointId}` */
  templatePointUses: Map<string, number>;
}

export function createCopyPlanUsage(): ViralCopyPlanUsage {
  return { questionUses: new Map(), pointUses: new Map(), templatePointUses: new Map() };
}

export function questionIdForPoint(pointId: string): string {
  return `bq:${pointId}`;
}

export function normalizeCopyPlanText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

const KIND_ALIASES: Record<string, ViralSellingPointLimitKind> = {
  footnote: 'footnote', note: 'footnote', 脚注: 'footnote', 备注: 'footnote',
  model: 'model', style: 'model', variant: 'model', 型号: 'model', 款式: 'model',
  spec: 'spec', 规格: 'spec', source: 'source', 数据来源: 'source', 检测: 'source',
  other: 'other',
};

function limitKindOf(value: unknown): ViralSellingPointLimitKind {
  if (typeof value === 'string') {
    const mapped = KIND_ALIASES[value] ?? KIND_ALIASES[value.toLowerCase()];
    if (mapped) return mapped;
  }
  return 'other';
}

export function planLimitsOf(point: Pick<ViralCopySellingPoint, 'limits'>): ViralCopyPlanLimit[] {
  const result: ViralCopyPlanLimit[] = [];
  for (const raw of point.limits ?? []) {
    const text = typeof raw === 'string' ? raw.trim() : String(raw?.text ?? '').trim();
    if (!text) continue;
    const kind = typeof raw === 'string' ? 'other' : limitKindOf(raw.kind);
    if (result.some(item => item.kind === kind && item.text === text)) continue;
    result.push({ kind, text });
  }
  return result;
}

/** 从勾选卖点生成结构化证据清单；原文不足时明确标 derived 与原因。 */
export function evidenceRefsFromPoints(points: readonly ViralCopySellingPoint[]): ViralCopyPlanEvidenceRef[] {
  return points.map((point, index) => {
    const factText = String(point.factText ?? '').trim();
    const evidenceQuote = String(point.evidenceQuote ?? point.evidence ?? '').trim();
    const detail = String(point.detail ?? '').trim();
    const limits = planLimitsOf(point);
    const applicableModels = Array.from(new Set([
      ...(point.applicableModels ?? []).map(text => String(text).trim()).filter(Boolean),
      ...limits.filter(limit => limit.kind === 'model').map(limit => limit.text),
    ]));
    const hasOriginal = Boolean(factText || evidenceQuote);
    const reasons: string[] = [];
    if (!evidenceQuote) reasons.push('缺少详情页原文引用，只有规范化事实');
    if (!factText && !evidenceQuote) reasons.push('缺少可用原文依据');
    return {
      index: index + 1,
      pointId: point.id,
      title: point.title,
      factText,
      evidenceQuote,
      detail,
      limits,
      applicableModels,
      hasFootage: point.hasFootage ?? null,
      materialCodes: [...(point.materialCodes ?? [])],
      source: hasOriginal ? 'detail' : 'derived',
      ...(reasons.length ? { coverageReason: reasons.join('；') } : {}),
    };
  });
}

/** 从卖点派生买家问题。详情页没有现成问题时标 derived，并带覆盖不足原因。 */
export function buyerQuestionForPoint(point: ViralCopySellingPoint, evidence?: ViralCopyPlanEvidenceRef): ViralCopyBuyerQuestion {
  const title = String(point.title ?? '').trim();
  const topic = title || String(point.factText ?? point.detail ?? '').trim().slice(0, 12);
  const ref = evidence ?? evidenceRefsFromPoints([point])[0]!;
  const source: 'detail' | 'derived' = ref.evidenceQuote ? 'detail' : 'derived';
  const reasons: string[] = [];
  if (!ref.evidenceQuote) reasons.push('问题由卖点派生，详情页原文引用不足');
  if (point.hasFootage === false) reasons.push('主卖点暂无实拍对照');
  return {
    id: questionIdForPoint(point.id),
    pointId: point.id,
    topic,
    text: `这款的${topic}到底怎么样？`,
    source,
    evidenceQuote: ref.evidenceQuote,
    ...(reasons.length ? { coverageReason: reasons.join('；') } : {}),
  };
}

/** 新稿从本次运行取计划，追加时继承的旧稿和补写稿从各自的回执取。 */
export function copyPlanForReview(item: Partial<ViralCopyPlanFields> | undefined,
  notes: Partial<ViralCopyPlanFields>): ViralCopyPlanFields | null {
  const source = item ?? notes;
  if (source.planVersion !== COPY_PLAN_VERSION || !source.buyerQuestion || !source.evidenceRefs
    || !source.ending || !source.coverage) return null;
  return {
    planVersion: COPY_PLAN_VERSION, primaryPointId: source.primaryPointId ?? source.buyerQuestion.pointId,
    buyerQuestion: source.buyerQuestion, evidenceRefs: source.evidenceRefs, ending: source.ending,
    coverage: source.coverage, candidateActions: source.candidateActions ?? [],
  };
}

/** 限定原文里真正用于核对适用范围的词（去掉“仅/适用/款”等泛词）。 */
function scopeTokensOf(limit: string): string[] {
  const stripped = String(limit).normalize('NFKC')
    .replace(/仅适用于|只适用于|适用于|适用|仅限于|仅限|仅|只|限定|^限|型号|款式|规格|颜色|版本|系列|产品|商品|均|都|可|请|选择|购买|前|确认|的|为|是|款|型/g, ' ');
  const named = normalizeCopyPlanText(limit);
  return stripped.split(/[、,，/和与及或]/u).map(normalizeCopyPlanText).flatMap(token => {
    // A款/B款不能丢失；“标准款”也不能只凭正文写了“执行标准”就认定适用。
    if (token && named.includes(`${token}款`) && (token.length === 1 || GENERIC_VARIANT_CORES.has(token))) {
      return [`${token}款`];
    }
    return token.length >= 2 ? [token] : [];
  });
}

function actionDescriptionOf(fact: Omit<ViralCopyCandidateAction, 'id' | 'materialCode' | 'assetId' | 'contentFingerprint' | 'evidenceVersion' | 'usableInUs' | 'usableOutUs' | 'description'>): string {
  const parts: string[] = [];
  const action = fact.action?.trim();
  if (action) parts.push(action);
  if (fact.location) parts.push(`位置：${fact.location}`);
  if (fact.beforeStates.length) parts.push(`前：${fact.beforeStates.join('/')}`);
  if (fact.afterStates.length) parts.push(`后：${fact.afterStates.join('/')}`);
  return parts.join('；') || fact.subject;
}

/**
 * 从素材的 02 动作证据生成候选动作快照。旧素材没有 actionEvidence 就返回空，
 * 不拿 actions 字符串标签或正文描述补造动作事实。
 */
export function candidateActionsFromMaterials(
  materials: readonly ViralMaterialItem[], platform: ViralPlatform, primaryPoint?: ViralCopySellingPoint,
): ViralCopyCandidateAction[] {
  const usable = materials.filter(item => isViralPlatformUsable(item.platforms, platform));
  let related: ViralMaterialItem[] | undefined;
  if (primaryPoint) {
    const codes = new Set(primaryPoint.materialCodes ?? []);
    if (codes.size) related = usable.filter(item => codes.has(item.logicalCode));
    else if (primaryPoint.footageVerified === true) {
      // 04：确定性对照已给出候选清单（为空=当前没有验证候选）。不能退回按卖点标题/编号
      // 匹配素材的文字标签，否则未勾选参数或旧候选会经由分析标签回流成写稿依据。
      related = [];
    } else {
      const named = usable.filter(item => item.sellingPoints.includes(primaryPoint.title)
        || item.sellingPoints.includes(primaryPoint.id));
      if (named.length) related = named;
    }
  }
  const actions: ViralCopyCandidateAction[] = [];
  for (const item of related ?? usable) {
    const evidence = item.actionEvidence;
    if (!evidence) continue;
    for (const fact of evidence.facts) {
      const base = {
        factId: fact.id,
        kind: fact.kind,
        subject: fact.subject,
        location: fact.location,
        action: fact.action,
        beforeStates: [...fact.beforeStates],
        afterStates: [...fact.afterStates],
        startUs: fact.startUs,
        doneUs: fact.doneUs,
        observedFromUs: fact.observedFromUs,
        endUs: fact.endUs,
        evidenceTimesUs: [...fact.evidenceTimesUs],
        uncertainReasons: [...fact.uncertainReasons],
      };
      actions.push({
        id: `${item.logicalCode}:${fact.id}`,
        materialCode: item.logicalCode,
        assetId: item.assetId,
        contentFingerprint: item.contentFingerprint,
        ...base,
        description: actionDescriptionOf(base),
        evidenceVersion: evidence.version,
        usableInUs: item.usableInUs,
        usableOutUs: item.usableOutUs,
      });
    }
  }
  return actions;
}

/** 同批旧稿已占用的问题/主卖点（按未删除稿件的 notes 读回；老稿只有 focusPointId）。 */
export function copyPlanUsageFromCarried(carried: ReadonlyArray<{
  platform: string;
  templateEntryId: string | null;
  notes?: { questionId?: unknown; primaryPointId?: unknown; focusPointId?: unknown };
}>): ViralCopyPlanUsage {
  const usage = createCopyPlanUsage();
  for (const group of carried) {
    const notes = group.notes ?? {};
    const pointId = typeof notes.primaryPointId === 'string' && notes.primaryPointId
      ? notes.primaryPointId
      : typeof notes.focusPointId === 'string' && notes.focusPointId ? notes.focusPointId : null;
    const questionId = typeof notes.questionId === 'string' && notes.questionId
      ? notes.questionId
      : pointId ? questionIdForPoint(pointId) : null;
    if (questionId) usage.questionUses.set(questionId, (usage.questionUses.get(questionId) ?? 0) + 1);
    if (pointId) {
      usage.pointUses.set(pointId, (usage.pointUses.get(pointId) ?? 0) + 1);
      if (group.templateEntryId) {
        const key = `${group.templateEntryId}#${pointId}`;
        usage.templatePointUses.set(key, (usage.templatePointUses.get(key) ?? 0) + 1);
      }
    }
  }
  return usage;
}

/**
 * 为一条写稿分配主卖点/买家问题，并生成证据、候选动作和结尾意图。
 * 顺序：优先未用的问题 → 少用的主卖点 → 同模板少用 → 有镜头/模板相关度，结果可复现。
 */
export function assignCopyPlanTopic(input: {
  platform: ViralPlatform;
  template: ViralCopyTemplateInput;
  points: readonly ViralCopySellingPoint[];
  materials: readonly ViralMaterialItem[];
  usage: ViralCopyPlanUsage;
}): ViralCopyPlanFields {
  const { platform, template, points, materials, usage } = input;
  const evidenceRefs = evidenceRefsFromPoints(points);
  const titled = points.map((point, order) => ({ point, evidence: evidenceRefs[order]!, order }))
    .filter(item => Boolean(item.point.title.trim() || item.point.factText?.trim()));
  if (!titled.length) throw new Error('至少勾选一条有内容的卖点才能分配买家问题');
  // 有镜头的卖点在同等问题/卖点用量下优先；没有镜头的是覆盖不足的现实选择，不能因此永远只重复同一条。
  const candidates = titled.map(item => ({
    ...item,
    footageRank: item.point.hasFootage === true ? 0 : item.point.hasFootage === false ? 2 : 1,
  }));
  const templateTokens = tokenizeViralTemplateMatch(`${template.title} ${template.refText}`);
  const hits = (tokens: Set<string>) => [...tokens].filter(token => templateTokens.has(token)).length;
  const ranked = candidates.map(item => {
    const point = item.point;
    const questionId = questionIdForPoint(point.id);
    return {
      ...item,
      questionId,
      relevance: hits(tokenizeViralTemplateMatch(point.title)) * 3
        + hits(tokenizeViralTemplateMatch(point.factText ?? '')),
    };
  }).sort((left, right) =>
    (usage.questionUses.get(left.questionId) ?? 0) - (usage.questionUses.get(right.questionId) ?? 0)
    || (usage.pointUses.get(left.point.id) ?? 0) - (usage.pointUses.get(right.point.id) ?? 0)
    || left.footageRank - right.footageRank
    || (usage.templatePointUses.get(`${template.id ?? ''}#${left.point.id}`) ?? 0)
      - (usage.templatePointUses.get(`${template.id ?? ''}#${right.point.id}`) ?? 0)
    || right.relevance - left.relevance
    || left.order - right.order);
  const selected = ranked[0]!;
  const point = selected.point;
  const question = buyerQuestionForPoint(point, selected.evidence);
  if (template.id) {
    const key = `${template.id}#${point.id}`;
    usage.templatePointUses.set(key, (usage.templatePointUses.get(key) ?? 0) + 1);
  }
  usage.pointUses.set(point.id, (usage.pointUses.get(point.id) ?? 0) + 1);
  usage.questionUses.set(question.id, (usage.questionUses.get(question.id) ?? 0) + 1);
  const candidateActions = candidateActionsFromMaterials(materials, platform, point);
  const coverageReasons: string[] = [];
  if (question.coverageReason) coverageReasons.push(question.coverageReason);
  if (selected.evidence.coverageReason && !coverageReasons.includes(selected.evidence.coverageReason)) {
    coverageReasons.push(selected.evidence.coverageReason);
  }
  for (const ref of evidenceRefs) {
    if (ref.source !== 'detail' && ref.pointId !== point.id) {
      coverageReasons.push(`卖点「${ref.title}」来源不足：${ref.coverageReason ?? '缺少原文'}`);
    }
  }
  if (!candidateActions.length) {
    coverageReasons.push('候选动作为空：素材分析没有可用的 02 动作证据，不能声称拍到了某项动作或结果');
  } else if (candidateActions.every(action => action.uncertainReasons.length > 0)) {
    coverageReasons.push('候选动作都带有不确定原因，需人工核对，不能当已验证动作强写');
  }
  const ending: ViralCopyEndingIntent = {
    kind: 'action_cta',
    questionId: question.id,
    textNeed: `最后一段末句收束「${question.text}」并给一句明确行动引导（如点击下方链接查看/入手）。`,
    source: 'derived',
  };
  return {
    planVersion: COPY_PLAN_VERSION,
    primaryPointId: point.id,
    buyerQuestion: question,
    evidenceRefs,
    candidateActions,
    ending,
    coverage: { complete: coverageReasons.length === 0, reasons: coverageReasons },
  };
}

// ---------------------------------------------------------------------------
// 本地纯检查：问题是否回答、数字/材质/适用款是否只引原文、是否把参数写成现场实测、
// 动作/对象/状态是否和候选动作一致、结尾是否落地。
// 规则保守：只在有明确冲突时判硬问题；不确定的只给黄标。
// ---------------------------------------------------------------------------

export type ViralCopyPlanIssueCode =
  | 'question_unanswered'
  | 'evidence_mismatch'
  | 'model_mismatch'
  | 'measurement_claim'
  | 'action_mismatch'
  | 'ending_missing'
  | 'action_unverified'
  | 'model_scope_missing'
  | 'coverage_insufficient';

export interface ViralCopyPlanIssue {
  code: ViralCopyPlanIssueCode;
  /** blocking=修补后仍不通过判失败；repairable=送入一次修补，仍不通过转黄标；advisory=直接黄标。 */
  severity: 'blocking' | 'repairable' | 'advisory';
  message: string;
  segmentIndexes?: number[];
  hits?: string[];
}

export interface ViralCopyCheckEnding {
  text?: string;
  type?: string;
}

export interface ViralCopyPlanCheckInput {
  plan: Pick<ViralCopyPlanFields, 'buyerQuestion' | 'evidenceRefs' | 'candidateActions' | 'coverage' | 'ending'>;
  segments: readonly ViralCopySegment[];
  draftQuestion?: string | { id?: string; text?: string } | null;
  draftEnding?: string | ViralCopyCheckEnding | null;
  /** 平台已知/已采用的真实口播台词：整段就是照抄原声时不做写稿事实核对（口播引用另由原门禁校验）。 */
  exemptVoiceLines?: readonly string[];
}

export interface ViralCopyPlanActionReference {
  /** 从 0 数的段落下标。 */
  segmentIndex: number;
  candidateId: string;
  materialCode: string;
  factId: string;
}

export interface ViralCopyPlanCheckResult {
  issues: ViralCopyPlanIssue[];
  /** 终稿里实际引用的候选动作（可写入 notes 回读）。 */
  actionRefs: ViralCopyPlanActionReference[];
}

const GENERIC_VARIANT_CORES = new Set([
  '这', '那', '哪', '每', '各', '本', '该', '单', '同', '旧', '新', '多', '几', '两', '三', '全', '所有', '各种',
  '任何', '某一', '基础', '普通', '常规', '升级', '高配', '低配', '加厚', '加长', '加大', '小', '大', '中', '窄', '宽',
  '通用', '专用', '基本', '标准', '特别', '定制', '固定', '活动', '赠品', '样品', '旧式', '新款', '旧款', '这个', '那个',
]);

const GENERIC_VARIANT_WORDS = new Set([
  '款式', '型号', '规格', '版本', '颜色', '配色', '色号', '色系', '版型', '样式', '系列', '类型',
]);

const UNIT_WORDS: Array<[string, RegExp]> = [
  ['平方米', /^平方米/], ['平方厘米', /^平方厘米/], ['立方厘米', /^立方厘米/],
  ['厘米', /^(?:厘米|cm)/i], ['毫米', /^(?:毫米|mm)/i], ['公里', /^(?:公里|km)/i],
  ['千克', /^(?:千克|公斤|kg)/i], ['克', /^(?:克|g)(?![a-z])/i], ['毫升', /^(?:毫升|ml)/i],
  ['升', /^(?:升|l)(?![a-z])/i], ['小时', /^小时/], ['分钟', /^分钟/], ['个月', /^个月/],
  ['万次', /^万次/], ['万元', /^万元/], ['万元', /^万块/], ['万', /^万/], ['亿', /^亿/],
  ['千', /^千/], ['百', /^百/], ['米', /^(?:米|m)(?![a-z]|\/)/i], ['年', /^年/], ['天', /^天/],
  ['次', /^次/], ['倍', /^倍/], ['斤', /^斤/], ['级', /^级/], ['秒', /^秒/], ['岁', /^岁/],
  ['%', /^(?:%|％|percent)/i], ['℃', /^(?:℃|°c)/i],
];

function unitKeyOf(unit: string): string {
  const key = unit.toLowerCase();
  if (key === '厘米' || key === 'cm') return 'cm';
  if (key === '毫米' || key === 'mm') return 'mm';
  if (key === '公里' || key === 'km') return 'km';
  if (key === '千克' || key === '公斤' || key === 'kg') return 'kg';
  if (key === '克' || key === 'g') return 'g';
  if (key === '毫升' || key === 'ml') return 'ml';
  if (key === '升' || key === 'l') return 'l';
  if (key === '米' || key === 'm') return 'm';
  if (key === '％' || key === '%') return '%';
  if (key === '℃' || key === '°c') return '℃';
  return unit;
}

/** 抽出「数字 + 相邻单位」；只做本地提示/核对，不推断原文没有的数值。 */
function quantityPairsOf(text: string): Array<{ number: string; unit: string | null }> {
  const normalized = String(text ?? '').normalize('NFKC');
  const result: Array<{ number: string; unit: string | null }> = [];
  const pattern = /\d+(?:\.\d+)?/g;
  for (const match of normalized.matchAll(pattern)) {
    const at = (match.index ?? 0) + match[0].length;
    const tail = normalized.slice(at).replace(/^\s+/, '');
    const unit = UNIT_WORDS.find(([, re]) => re.test(tail))?.[0] ?? null;
    result.push({ number: match[0], unit });
  }
  return result;
}

const MEASUREMENT_RE = /现场实测|现场测量|现场测试|现场验证|现场量|当场测|当场量|我量了|我量过|我测了|我测过|实测过|测出来|量出来|亲测|实测数据|实际测量|用尺子量|拿尺子量|卡尺量|实测|测量|测试/g;

const ACTION_VERBS = [
  '放进', '放入', '放回', '放下', '放好', '放上', '放到', '放在', '取出', '拿出', '拿起', '拿走', '拿开',
  '取下', '拿下', '移走', '移开', '收回', '收走', '收起', '打开', '关上', '合上', '拉开', '推开', '拉上',
  '盖上', '掀开', '挂上', '摘下', '装入', '倒入', '抽出', '推入', '拉出', '拉起', '升起', '降下', '铺上',
  '铺开', '叠好', '叠起', '抱起', '搬起', '擦掉', '擦净', '放', '取', '拿', '推', '拉', '收', '挂', '盖',
  '掀', '搬', '抬', '翻', '插', '拔', '拧', '按', '叠',
].sort((left, right) => right.length - left.length);

const OPPOSITE_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  放进: ['取出', '拿出', '抽出', '移出', '拿开', '拿走'],
  放入: ['取出', '拿出', '抽出', '移出', '拿开', '拿走'],
  放回: ['拿出', '拿开', '取下', '取走', '移走', '拿走'],
  放下: ['拿起', '抱起', '举起', '抬起', '搬起'],
  放好: ['拿走', '移开', '打翻', '弄乱'],
  放上: ['取下', '拿下', '搬走', '拿走'],
  放到: ['拿走', '移走', '取走'],
  放在: ['拿走', '移走', '取走'],
  取出: ['放进', '放入', '装入', '放回'],
  拿出: ['放进', '放入', '装入', '放回'],
  拿起: ['放下', '放回', '放好'],
  拿走: ['放回', '放下', '放上', '放进', '放到', '放在'],
  拿开: ['放回', '放好', '放上'],
  取下: ['放上', '挂上', '装上'],
  挂上: ['摘下', '取下'],
  摘下: ['挂上'],
  打开: ['关上', '合上'],
  关上: ['打开', '拉开'],
  合上: ['打开', '拉开'],
  拉开: ['推上', '关上', '合上'],
  推开: ['拉上'],
  盖上: ['掀开', '打开'],
  掀开: ['盖上'],
  装入: ['取出', '拿出'],
  抽出: ['装入', '放进'],
  推入: ['拉出', '抽出'],
  拉出: ['推入'],
  升起: ['降下'],
  降下: ['升起'],
  铺上: ['掀开', '收起'],
  放: ['取', '拿', '收'],
  取: ['放', '收'],
  拿: ['放'],
  推: ['拉'],
  拉: ['推'],
  收: ['放'],
  挂: ['取', '摘', '拿'],
  盖: ['掀'],
};

const OBJECT_GROUPS: ReadonlyArray<readonly string[]> = [
  ['绘本', '书', '书本', '图书'],
  ['被子', '床单', '被褥'],
  ['行李箱', '箱子', '拉杆箱'],
  ['衣服', '衣物'],
  ['杂志', '期刊'],
  ['枕头', '枕'],
  ['手机', '电话'],
  ['遥控器', '遥控'],
  ['杯子', '水杯', '茶杯'],
  ['鞋', '鞋子', '拖鞋'],
  ['玩具', '积木'],
  ['毛巾', '抹布'],
];
const OBJECT_TERMS = OBJECT_GROUPS.flat().sort((left, right) => right.length - left.length);

function objectGroupOf(text: string): readonly string[] | undefined {
  return OBJECT_GROUPS.find(group => group.some(term => text.includes(term)));
}

/** 长公共子串长度（规范化后）：用于判断回答是否复述/引用了原文事实。 */
function longestCommonRun(left: string, right: string): number {
  if (!left || !right) return 0;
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

const ENDING_ACTION = /链接|点[击下]|了解|看看|试试|挑选|比较|咨询|下单|拍下|入手|带回家|冲|上车|领|购买|加购|收藏/;

/** 去掉问句后剩下的肯定陈述（回答不能只是把问题再问一遍）。 */
function assertiveTextOf(text: string): string {
  return String(text ?? '').split(/(?<=[。！？!?；;])|\n/).map(part => part.trim())
    .filter(part => part && !/[？?]$/.test(part)).join('');
}

function nonQuestionSentence(text: string): string {
  const parts = String(text ?? '').split(/\n|(?<=[。！？!?])/).map(part => part.trim()).filter(Boolean);
  return parts.at(-1) ?? '';
}

export function endingLineSatisfied(text: string): boolean {
  return ENDING_ACTION.test(String(text ?? ''));
}

/** 只豁免与切行实际采用的原声一致的部分。前后配音需要独立保留并核对。 */
function narrationOnly(text: string, voiceLines: readonly string[]): string {
  for (const line of voiceLines) {
    if (!line) continue;
    const parts = assignedVoiceParts(text, line);
    if (parts.some(part => part.assigned)) {
      text = parts.filter(part => !part.assigned).map(part => part.text).join('。');
    }
  }
  return text.normalize('NFKC');
}

function evidenceScopes(ref: ViralCopyPlanEvidenceRef): string[] {
  const explicit = ref.applicableModels.flatMap(scopeTokensOf);
  if (explicit.length) return explicit;
  // 旧回执可能只在引文开头保留了款名。
  const names = new Set<string>();
  for (const source of [ref.title, ref.factText, ref.evidenceQuote]) {
    for (const match of source.matchAll(/(?:^|[，,。；;、\s])(?:仅适用于|仅限|限)?([\p{Script=Han}a-zA-Z0-9]{1,8}款)/gu)) {
      if (!/^(这|那|哪|一|每|同|多|本|该)款$/.test(match[1]!)) names.add(normalizeCopyPlanText(match[1]!));
    }
  }
  return [...names];
}

/** 详情页可能同时列多款。按明确的款式拆开比较句，每款只查自己的证据。 */
function scopedClaims(text: string, cited: ViralCopyPlanEvidenceRef[], scopes: Map<string, string[]>) {
  const names = [...new Set([...scopes.values()].flat())];
  const mentions = (part: string) => {
    const normalized = normalizeCopyPlanText(part);
    const hits = names.filter(name => normalized.includes(name));
    return hits.filter(name => !hits.some(other => other !== name && other.includes(name)));
  };
  const spoken = mentions(text);
  if (!spoken.length) return [{ text, cited }];
  const parts = spoken.length > 1 ? text.split(/(?<=[，,。！？；;!?])/u) : [text];
  let current = spoken;
  return parts.flatMap(part => {
    const here = mentions(part);
    if (here.length) current = here;
    // “两款都…”的同一断言须在每款下分别成立，不能合并各款的数字集合。
    return current.map(name => ({ text: part, cited: cited.filter(ref => scopes.get(ref.pointId)?.includes(name)) }));
  });
}

function checkEvidence(text: string, cited: ViralCopyPlanEvidenceRef[], index: number,
  pushIssue: (issue: ViralCopyPlanIssue) => void) {
  const combined = cited.map(ref => [ref.factText, ref.evidenceQuote, ...ref.applicableModels, ...ref.limits.map(limit => limit.text)]
    .filter(Boolean).join('\n')).join('\n');
  const combinedCanonical = normalizeCopyPlanText(combined);

  const lineQuantities = quantityPairsOf(text);
  const hasNumber = lineQuantities.length > 0;
  const hasMaterial = new RegExp(MATERIAL_WORDS.source, 'g').test(text)
    || new RegExp(CERT_WORDS.source, 'g').test(text);
  const matchedClaimTerms: string[] = [];
  for (const rule of CLAIM_RULES) {
    const re = new RegExp(rule.re.source, 'g');
    for (const match of text.matchAll(re)) if (match[0]) matchedClaimTerms.push(match[0]);
  }
  const hasClaim = matchedClaimTerms.length > 0;
  const needsOriginal = hasNumber || hasMaterial || hasClaim;

  if (!cited.length) {
    if (needsOriginal) {
      pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
        message: '这一句写了数字/材质/功效说法，但没有引用任何一条原文证据，不能核对',
        segmentIndexes: [index] });
    }
  } else {
    // 数字 + 单位：必须能在所引原文（factText / evidenceQuote / limits）里找到同一个数和单位。
    if (hasNumber) {
      const sourceQuantities = quantityPairsOf(combined);
      const sourceNumbers = new Set(sourceQuantities.map(item => item.number));
      for (const quantity of lineQuantities) {
        if (!sourceNumbers.has(quantity.number)) {
          pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
            message: `数字「${quantity.number}」在所引原文里找不到，不能自己推算或改数`,
            segmentIndexes: [index], hits: [quantity.number] });
          continue;
        }
        if (quantity.unit) {
          const lineUnit = quantity.unit;
          const compatible = sourceQuantities.filter(item => item.number === quantity.number
            && item.unit !== null && unitKeyOf(item.unit) === unitKeyOf(lineUnit));
          if (!compatible.length) {
            pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
              message: `数字「${quantity.number}」的单位「${quantity.unit}」在所引原文里找不到`,
              segmentIndexes: [index], hits: [`${quantity.number}${quantity.unit}`] });
          }
        }
      }
    }
    // 材质/认证词：所引原文必须出现同一个词。
    const materialTerms = new Set<string>();
    for (const pattern of [MATERIAL_WORDS, CERT_WORDS]) {
      const re = new RegExp(pattern.source, 'g');
      for (const match of text.matchAll(re)) if (match[0]) materialTerms.add(match[0]);
    }
    for (const term of materialTerms) {
      if (!combinedCanonical.includes(normalizeCopyPlanText(term))) {
        pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
          message: `材质/认证说法「${term}」在所引原文里找不到`, segmentIndexes: [index], hits: [term] });
      }
    }
    // 功效/极限说法：规则命中的具体说法必须在所引原文里出现。
    for (const term of new Set(matchedClaimTerms)) {
      if (!combinedCanonical.includes(normalizeCopyPlanText(term))) {
        pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
          message: `说法「${term}」在所引原文里找不到，详情页没写就不能说`, segmentIndexes: [index], hits: [term] });
      }
    }
    // 适用款/型号：写了某个具体款式/型号/配色，必须在所引原文里出现；不得套用另一款的参数。
    const mentionRe = /([\p{Script=Han}A-Za-z0-9]{1,10})(款|型号|配色|色)/gu;
    for (const match of text.matchAll(mentionRe)) {
      const mention = match[0];
      if (GENERIC_VARIANT_WORDS.has(mention)) continue;
      const rawCore = mention.replace(/(?:配色|颜色|色|款|型号|版本)$/u, '');
      // 去掉紧贴在款式名前的泛词（仅/只/适用/支持/可以/这是…），避免把整句前缀当款式名。
      const core = rawCore.replace(
        /^(?:(?:仅|只|都|也|和|与|及|的|了|在|是|对|把|给|用|选|买|看|说|这|那|每|各|全|更|很|就|才|又|还|可|以|能|需|要|别|不|无|非|适|合|支|持|兼|容|限|于|所|有|全|部|任|何|其|他|另|还|以)+)/u,
        '',
      ).replace(/(?:配色|颜色|色|款|型号|版本)$/u, '');
      if (core.length < 2 || GENERIC_VARIANT_CORES.has(core)) continue;
      const normalizedCore = normalizeCopyPlanText(core);
      const suffixMatch = normalizedCore.length > 4
        ? Array.from({ length: Math.min(4, normalizedCore.length - 1) }, (_, offset) => 2 + offset)
          .some(length => combinedCanonical.includes(normalizedCore.slice(-length)))
        : false;
      if (!combinedCanonical.includes(normalizedCore) && !suffixMatch
        && !combinedCanonical.includes(normalizeCopyPlanText(mention))) {
        const supported = cited.flatMap(ref => ref.applicableModels).filter(Boolean);
        pushIssue({ code: 'model_mismatch', severity: 'blocking',
          message: `写了「${mention}」，但所引原文${supported.length ? `只支持「${Array.from(new Set(supported)).join('；')}」` : '没有这个适用款/型号'}`,
          segmentIndexes: [index], hits: [mention] });
      }
    }
    // 有适用款限定的参数/材质/功效：同句要说明范围（黄标，不硬拦）。
    const scopeLimits = cited.flatMap(ref => ref.applicableModels).filter(Boolean);
    if (needsOriginal && scopeLimits.length) {
      const textCanonical = normalizeCopyPlanText(text);
      const mentionedScope = scopeLimits.some(limit => {
        const tokens = scopeTokensOf(limit);
        return tokens.length > 0 && tokens.some(token => textCanonical.includes(token));
      });
      if (!mentionedScope) {
        pushIssue({ code: 'model_scope_missing', severity: 'advisory',
          message: `这条参数/材质有适用款限制（${Array.from(new Set(scopeLimits)).join('；')}），同一句没有说明适用范围，请人工核对`,
          segmentIndexes: [index], hits: scopeLimits });
      }
    }
  }

  // 把详情页原文参数说成现场实测/验证：原文没有这个说法就是编造过程。
  // 真实采用且逐字一致的口播原声是固定原文，不能按改写口吻判它编造；纯配音/改写句仍拦。
  const measurementRe = new RegExp(MEASUREMENT_RE.source, 'g');
  for (const match of text.matchAll(measurementRe)) {
    const term = match[0];
    if (!term) continue;
    if (!combinedCanonical.includes(normalizeCopyPlanText(term))) {
      pushIssue({ code: 'measurement_claim', severity: 'blocking',
        message: `把原文参数写成了「${term}」：所引原文没有这个现场实测/验证说法，实拍外形不能证明测量结果`,
        segmentIndexes: [index], hits: [term] });
    }
  }
}

const BLOCKING_PLAN_CODES = new Set<ViralCopyPlanIssueCode>([
  'question_unanswered', 'evidence_mismatch', 'model_mismatch', 'measurement_claim', 'action_mismatch',
]);

/**
 * 本地检查一份带计划字段的终稿/改稿。
 * `segments` 的 sellingPointIds 是卖点 id；evidenceRefs 可选（显式引用的证据卖点 id）；
 * actionRefs 可选（候选动作 id，如 M1:a1）。
 */
export function checkViralCopyPlan(input: ViralCopyPlanCheckInput): ViralCopyPlanCheckResult {
  const { plan, segments } = input;
  const issues: ViralCopyPlanIssue[] = [];
  const actionRefs: ViralCopyPlanActionReference[] = [];
  const evidenceById = new Map(plan.evidenceRefs.map(ref => [ref.pointId, ref]));
  const scopes = new Map(plan.evidenceRefs.map(ref => [ref.pointId, evidenceScopes(ref)]));
  const actionsById = new Map(plan.candidateActions.map(action => [action.id, action]));
  const primary = plan.buyerQuestion;
  const pushIssue = (issue: ViralCopyPlanIssue) => {
    if (!issues.some(existing => existing.code === issue.code && existing.message === issue.message
      && JSON.stringify(existing.segmentIndexes ?? []) === JSON.stringify(issue.segmentIndexes ?? []))) {
      issues.push(issue);
    }
  };

  // 1) 回答的是不是本题的买家问题。
  if (input.draftQuestion !== undefined && input.draftQuestion !== null) {
    const given = input.draftQuestion;
    const givenId = typeof given === 'string' ? '' : String(given.id ?? '').trim();
    const givenText = typeof given === 'string' ? given.trim() : String(given.text ?? '').trim();
    const idMismatch = Boolean(givenId && givenId !== primary.id);
    const textMismatch = Boolean(givenText && normalizeCopyPlanText(givenText) !== normalizeCopyPlanText(primary.text)
      && !normalizeCopyPlanText(givenText).includes(normalizeCopyPlanText(primary.topic)));
    if (idMismatch || textMismatch) {
      const answering = segments.map((segment, index) => ({ segment, index }))
        .filter(item => item.segment.sellingPointIds.includes(primary.pointId)).map(item => item.index);
      pushIssue({ code: 'question_unanswered', severity: 'blocking',
        message: `首稿写的买家问题不是本题「${primary.text}」，必须围绕 ${primary.id} 回答`,
        segmentIndexes: answering.length ? answering.slice(0, 1) : [0], hits: [primary.topic] });
    }
  }
  const primaryEvidence = evidenceById.get(primary.pointId);
  const primaryOriginal = normalizeCopyPlanText(
    `${primaryEvidence?.factText ?? ''}\n${primaryEvidence?.evidenceQuote ?? ''}\n${primaryEvidence?.title ?? primary.topic}`);
  const primaryTopic = normalizeCopyPlanText(primary.topic);
  const answeredAt: number[] = [];
  for (const [index, segment] of segments.entries()) {
    const asserted = normalizeCopyPlanText(assertiveTextOf(segment.text));
    if (!asserted) continue;
    const citesPrimary = segment.sellingPointIds.includes(primary.pointId)
      || (segment.evidenceRefs ?? []).includes(primary.pointId);
    const mentionsTopic = primaryTopic.length >= 2 && asserted.includes(primaryTopic);
    const sharesOriginal = longestCommonRun(asserted, primaryOriginal) >= 4;
    if ((citesPrimary && (sharesOriginal || mentionsTopic)) || (mentionsTopic && sharesOriginal)) answeredAt.push(index);
  }
  if (!answeredAt.length) {
    const candidates = segments.map((segment, index) => ({ segment, index }))
      .filter(item => item.segment.sellingPointIds.includes(primary.pointId)).map(item => item.index);
    pushIssue({ code: 'question_unanswered', severity: 'blocking',
      message: `没有回答本题买家问题「${primary.text}」：至少一句引用主卖点，并写出原文能支持的回答，不能只复述问题`,
      segmentIndexes: candidates.length ? [candidates[0]!] : [0], hits: [primary.topic] });
  }

  // 2) 逐段核对原文依据、适用款、现场实测口吻和动作。
  for (const [index, segment] of segments.entries()) {
    const text = narrationOnly(segment.text, input.exemptVoiceLines ?? []);
    const citedIds = Array.from(new Set(segment.evidenceRefs?.length ? segment.evidenceRefs : segment.sellingPointIds));
    const missing = segment.evidenceRefs?.filter(id => !evidenceById.has(id)) ?? [];
    if (missing.length) {
      pushIssue({ code: 'evidence_mismatch', severity: 'blocking',
        message: `这一句引用了不在本题证据清单里的卖点：${missing.join('、')}`, segmentIndexes: [index] });
    }
    const cited = citedIds.map(id => evidenceById.get(id)).filter((ref): ref is NonNullable<typeof ref> => Boolean(ref));
    if (!normalizeCopyPlanText(text)) continue;
    for (const claim of scopedClaims(text, cited, scopes)) {
      if (cited.length && !claim.cited.length) {
        pushIssue({ code: 'model_mismatch', severity: 'blocking', segmentIndexes: [index],
          message: `「${claim.text}」所指款式与所引卖点的适用款不一致` });
      }
      checkEvidence(claim.text, claim.cited, index, pushIssue);
    }

    // 动作：显式引用的候选动作必须存在；动作方向/对象/前后状态不得和事实相反。
    const segmentActionIds = segment.actionRefs ?? [];
    let validReferenceCount = 0;
    for (const actionId of segmentActionIds) {
      const action = actionsById.get(actionId);
      if (!action) {
        pushIssue({ code: 'action_mismatch', severity: 'blocking',
          message: `actionRefs 引用了不在本题候选动作里的「${actionId}」，不能写没给的演示`,
          segmentIndexes: [index], hits: [actionId] });
        continue;
      }
      validReferenceCount += 1;
      actionRefs.push({ segmentIndex: index, candidateId: action.id,
        materialCode: action.materialCode, factId: action.factId });
      if (action.uncertainReasons.length) {
        pushIssue({ code: 'action_unverified', severity: 'advisory',
          message: `候选动作 ${action.id} 带有不确定原因（${action.uncertainReasons.join('；')}），不能当已验证动作强写`,
          segmentIndexes: [index], hits: [action.id] });
      }
      const actionText = String(action.action ?? '');
      const factVerbs = ACTION_VERBS.filter(verb => actionText.includes(verb));
      for (const verb of factVerbs) {
        const opposite = OPPOSITE_ACTIONS[verb] ?? [];
        const hitOpposite = opposite.find(other => text.includes(other) && !text.includes(verb));
        if (hitOpposite) {
          pushIssue({ code: 'action_mismatch', severity: 'blocking',
            message: `动作方向不符：文字写了「${hitOpposite}」，但候选动作 ${action.id} 是「${action.action ?? action.subject}」`,
            segmentIndexes: [index], hits: [verb, hitOpposite] });
          break;
        }
      }
      const lineCanonical = normalizeCopyPlanText(text);
      for (const state of action.beforeStates) {
        const normalizedState = normalizeCopyPlanText(state);
        if (normalizedState.length >= 2 && lineCanonical.includes(normalizedState)
          && !action.afterStates.some(after => normalizeCopyPlanText(after) === normalizedState)) {
          pushIssue({ code: 'action_mismatch', severity: 'blocking',
            message: `前后状态不符：文字写了动作前的状态「${state}」，但候选动作 ${action.id} 之后应为「${action.afterStates.join('/') || '已变化'}」`,
            segmentIndexes: [index], hits: [state] });
          break;
        }
      }
      for (const state of action.afterStates) {
        if (state.length < 2) continue;
        if (new RegExp(`(?:还没|尚未|没有|没|未)${state.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text)) {
          pushIssue({ code: 'action_mismatch', severity: 'blocking',
            message: `前后状态不符：文字说还没有「${state}」，但候选动作 ${action.id} 之后是「${state}」`,
            segmentIndexes: [index], hits: [state] });
          break;
        }
      }
      const factObject = objectGroupOf(action.subject);
      if (factObject) {
        const lineHasFactObject = factObject.some(term => text.includes(term));
        const other = OBJECT_GROUPS.find(group => group !== factObject && group.some(term => text.includes(term)));
        if (!lineHasFactObject && other) {
          const otherTerm = other.find(term => text.includes(term))!;
          pushIssue({ code: 'action_mismatch', severity: 'blocking',
            message: `动作对象不符：文字写了「${otherTerm}」，但候选动作 ${action.id} 的对象是「${action.subject}」`,
            segmentIndexes: [index], hits: [otherTerm, action.subject] });
        }
      }
    }
    if (!validReferenceCount) {
      const hasObject = OBJECT_TERMS.some(term => text.includes(term));
      const hasVerb = ACTION_VERBS.some(verb => text.includes(verb));
      if (hasObject && hasVerb) {
        pushIssue({ code: 'action_unverified', severity: 'advisory',
          message: '这一句写了具体动作，但没有引用候选动作 id，不能确认拍到了这个方向/对象',
          segmentIndexes: [index] });
      }
    }
  }

  // 3) 结尾：最后一段末句要有明确行动引导；声明的结尾句必须真的在末尾。
  const lastIndex = segments.length - 1;
  const lastText = lastIndex >= 0 ? String(segments[lastIndex]!.text ?? '') : '';
  const lastSentence = nonQuestionSentence(lastText);
  const endingGiven = input.draftEnding;
  const declaredEnding = typeof endingGiven === 'string' ? endingGiven.trim()
    : endingGiven && typeof endingGiven === 'object' ? String(endingGiven.text ?? '').trim() : '';
  const declaredMissing = Boolean(declaredEnding) && !normalizeCopyPlanText(lastText).includes(normalizeCopyPlanText(declaredEnding));
  const endingUnsatisfied = !lastText.trim() || !endingLineSatisfied(lastSentence || lastText);
  if (declaredMissing || endingUnsatisfied) {
    pushIssue({ code: 'ending_missing', severity: 'repairable',
      message: declaredMissing
        ? `声明的结尾「${declaredEnding}」没有出现在最后一段`
        : `缺结尾：最后一段末句没有明确的行动引导（${plan.ending.textNeed}）`,
      segmentIndexes: lastIndex >= 0 ? [lastIndex] : [],
      hits: declaredEnding ? [declaredEnding] : [] });
  }

  // 4) 覆盖不足：直接黄标说明原因。
  if (plan.coverage && !plan.coverage.complete && plan.coverage.reasons.length) {
    pushIssue({ code: 'coverage_insufficient', severity: 'advisory',
      message: `覆盖不足：${plan.coverage.reasons.join('；')}` });
  }

  return { issues, actionRefs };
}

/** 把计划问题转成写稿警告（黄标）；用于终稿 warnings/planChecks 与审表回读。 */
export function planWarningsOf(issues: readonly ViralCopyPlanIssue[]): ViralCopyWarning[] {
  return issues.map(issue => ({
    code: issue.code,
    level: 'yellow' as const,
    message: `${issue.segmentIndexes?.length ? `第 ${issue.segmentIndexes.map(index => index + 1).join('、')} 段：` : ''}${issue.message}`,
  }));
}

export function isBlockingPlanIssue(issue: ViralCopyPlanIssue): boolean {
  return BLOCKING_PLAN_CODES.has(issue.code);
}
