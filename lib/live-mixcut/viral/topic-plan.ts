/**
 * 方案 C 工单 08：消费人群建议与可追溯的选题计划（`viral-topic-plan/1`）。
 *
 * 本文件只有类型、纯函数和提示词构造：不读数据库、不调用模型、不碰文件。
 * 持久化、乐观锁、模型调用与恢复见 `topic-plan-store.ts`。
 *
 * 事实边界：
 * - 商品依据只能来自当前卖点库版本里**已勾选且适用当前型号**的事实原文/限定；
 * - 画面依据只能来自 04 的确定性对照与 03 的定向证据；
 * - 人群、场景、痛点、买家问题、切入点都是策划假设，绝不写回卖点库、基础观察或商品事实。
 */
import { BatchDomainError } from '../errors.ts';
import { VIRAL_PLATFORMS, VIRAL_DEFAULT_DURATIONS, isViralPlatform, type ViralPlatform } from './platforms.ts';
import { VIRAL_WRITE_MAX_COPIES_PER_SCRIPT, VIRAL_WRITE_MAX_SCRIPTS } from './write-estimate.ts';
import { CLAIM_RULES } from './copy-check.ts';
import { CERT_WORDS, MATERIAL_WORDS, normalizeSellingPointLimits } from './selling-point-rules.ts';
import type { ViralSellingPointView } from './selling-points.ts';
import type { ViralCopyPlanLimit } from './copy-plan.ts';

export const VIRAL_TOPIC_PLAN_VERSION = 'viral-topic-plan/1' as const;
export const VIRAL_TOPIC_PLAN_DOCUMENT_VERSION = 'viral-topic-plan-document/1' as const;
export const VIRAL_TOPIC_SUGGEST_PROMPT_VERSION = 'viral-topic-suggest/1' as const;
/** 首次 + 带校验反馈的一次重试；失败保留已有计划与手改。 */
export const VIRAL_TOPIC_SUGGEST_MAX_ATTEMPTS = 2;
/** running 运行没有更新的租约时长；过期按中断处理，可在显式 POST 时继续/重试。 */
export const VIRAL_TOPIC_SUGGEST_LEASE_MS = 120_000;
export const VIRAL_TOPIC_PLAN_MAX_PLANS = VIRAL_WRITE_MAX_SCRIPTS;
export const VIRAL_TOPIC_CUSTOM_AUDIENCE_MAX_TEXT = 240;
export const VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE =
  '创作假设：依据已勾选商品事实与可用实拍推测，不代表真实消费者调研、订单、成交、使用体验或画像数据';
export const VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE =
  '运营指定的人群设定（纯文本），不是真实消费者调研、订单、成交或使用体验数据';

export type ViralTopicVoiceMode = 'mixed' | 'narration';
export type ViralTopicAudienceMode = 'auto' | 'assigned';
export interface ViralTopicSuggestionModelIdentity { id: string; name: string; model: string; }
export type ViralTopicPlanSource = 'ai' | 'manual';
export type ViralTopicAudienceOrigin = 'ai' | 'custom';
export type ViralTopicPlanAudienceSource = 'ai_auto' | 'operator_assigned' | 'custom';
export type ViralTopicEvidenceStatus = 'available' | 'text_only' | 'uncertain' | 'pending' | 'unavailable';

export const VIRAL_TOPIC_VOICE_MODE_LABELS: Readonly<Record<ViralTopicVoiceMode, string>> = {
  mixed: '原声＋配音',
  narration: '统一配音',
};
export const VIRAL_TOPIC_PLAN_SOURCE_LABELS: Readonly<Record<ViralTopicPlanSource, string>> = {
  ai: 'AI 建议',
  manual: '人工修改/新增',
};
export const VIRAL_TOPIC_AUDIENCE_SOURCE_LABELS: Readonly<Record<ViralTopicPlanAudienceSource, string>> = {
  ai_auto: 'AI 自动分配（创作假设）',
  operator_assigned: '运营指定（创作假设）',
  custom: '自定义人群（运营输入）',
};
export const VIRAL_TOPIC_EVIDENCE_STATUS_LABELS: Readonly<Record<ViralTopicEvidenceStatus, string>> = {
  available: '有实拍候选',
  text_only: '仅文字依据',
  uncertain: '待核对',
  pending: '待对照',
  unavailable: '无可用画面',
};

// ---------------------------------------------------------------------------
// 设置（条数 / 份数 / 平台 / 模板 / 声音方式 / 人群模式）
// ---------------------------------------------------------------------------

export interface ViralTopicPlanSettings {
  /** 每个平台计划几条选题（≠ 每条出几份）。 */
  platformCounts: Record<ViralPlatform, number>;
  durations: Record<ViralPlatform, number>;
  /** 每条文案出几份（1～3）；多出的份数只换镜，不重复写文案。 */
  copies: number;
  /** 运营显式指定的模板顺序；空数组表示用模板库里的可用模板自动分配。 */
  templateEntryIdsByPlatform: Partial<Record<ViralPlatform, string[]>>;
  voiceMode: ViralTopicVoiceMode;
  audienceMode: ViralTopicAudienceMode;
  /** 指定模式选中的既有人群 id（AI 建议或自定义）。空数组是合法状态，但会给出可恢复原因且不偷偷改回自动。 */
  assignedAudienceIds: string[];
}

export function emptyPlatformCounts(): Record<ViralPlatform, number> {
  return Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, 0])) as Record<ViralPlatform, number>;
}

export function defaultViralTopicPlanSettings(): ViralTopicPlanSettings {
  return {
    platformCounts: { ...emptyPlatformCounts(), [VIRAL_PLATFORMS[0]]: 1 },
    durations: { ...VIRAL_DEFAULT_DURATIONS },
    copies: 1,
    templateEntryIdsByPlatform: {},
    voiceMode: 'mixed',
    audienceMode: 'auto',
    assignedAudienceIds: [],
  };
}

export function normalizeViralTopicPlatformCounts(raw: unknown): Record<ViralPlatform, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BatchDomainError('invalid_input', '每个平台计划几条必须是按平台填写的非负整数');
  }
  const counts = emptyPlatformCounts();
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new BatchDomainError('invalid_input', '每个平台计划几条必须是非负整数');
    }
    counts[platform] = count;
  }
  const total = VIRAL_PLATFORMS.reduce((sum, platform) => sum + counts[platform], 0);
  if (total > VIRAL_TOPIC_PLAN_MAX_PLANS) {
    throw new BatchDomainError('invalid_input', `一次最多计划 ${VIRAL_TOPIC_PLAN_MAX_PLANS} 条选题，请分批`);
  }
  return counts;
}

export function normalizeViralTopicDurations(raw: unknown): Record<ViralPlatform, number> {
  const durations = { ...VIRAL_DEFAULT_DURATIONS } as Record<ViralPlatform, number>;
  if (raw === undefined || raw === null) return durations;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BatchDomainError('invalid_input', '目标时长格式不正确');
  }
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new BatchDomainError('invalid_input', '目标时长必须是正数秒');
    durations[platform] = Math.max(5, Math.min(180, Math.round(seconds)));
  }
  return durations;
}

export function normalizeViralTopicCopies(raw: unknown): number {
  const copies = Math.floor(Number(raw));
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > VIRAL_WRITE_MAX_COPIES_PER_SCRIPT) {
    throw new BatchDomainError('invalid_input', `每条出几份只能是 1～${VIRAL_WRITE_MAX_COPIES_PER_SCRIPT}`);
  }
  return copies;
}

export function normalizeViralTopicVoiceMode(raw: unknown): ViralTopicVoiceMode {
  if (raw !== 'mixed' && raw !== 'narration') {
    throw new BatchDomainError('invalid_input', '声音方式只能是「原声＋配音」或「统一配音」');
  }
  return raw;
}

function normalizeTemplateIds(raw: unknown): Partial<Record<ViralPlatform, string[]>> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BatchDomainError('invalid_input', '模板设置格式不正确');
  }
  const result: Partial<Record<ViralPlatform, string[]>> = {};
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    if (!Array.isArray(value)) throw new BatchDomainError('invalid_input', '每个平台的模板列表必须是数组');
    const ids = Array.from(new Set(value.map(item => String(item ?? '').trim()).filter(Boolean)));
    if (ids.length) result[platform] = ids;
  }
  return result;
}

/** 把部分设置合并进当前设置；非法输入抛 BatchDomainError，不改调用方对象。 */
export function mergeViralTopicPlanSettings(current: ViralTopicPlanSettings, patch: Record<string, unknown>): ViralTopicPlanSettings {
  const next: ViralTopicPlanSettings = {
    platformCounts: { ...current.platformCounts },
    durations: { ...current.durations },
    copies: current.copies,
    templateEntryIdsByPlatform: { ...current.templateEntryIdsByPlatform },
    voiceMode: current.voiceMode,
    audienceMode: current.audienceMode,
    assignedAudienceIds: [...current.assignedAudienceIds],
  };
  if (patch.platformCounts !== undefined) next.platformCounts = normalizeViralTopicPlatformCounts(patch.platformCounts);
  if (patch.durations !== undefined) next.durations = normalizeViralTopicDurations(patch.durations);
  if (patch.copies !== undefined) next.copies = normalizeViralTopicCopies(patch.copies);
  if (patch.templateEntryIdsByPlatform !== undefined) {
    next.templateEntryIdsByPlatform = normalizeTemplateIds(patch.templateEntryIdsByPlatform);
  }
  if (patch.voiceMode !== undefined) next.voiceMode = normalizeViralTopicVoiceMode(patch.voiceMode);
  if (patch.audienceMode !== undefined) {
    if (patch.audienceMode !== 'auto' && patch.audienceMode !== 'assigned') {
      throw new BatchDomainError('invalid_input', '人群模式只能是自动分配或指定人群');
    }
    next.audienceMode = patch.audienceMode;
  }
  if (patch.assignedAudienceIds !== undefined) {
    if (!Array.isArray(patch.assignedAudienceIds)) {
      throw new BatchDomainError('invalid_input', '指定人群必须是人群 id 列表');
    }
    const ids = patch.assignedAudienceIds.map(item => String(item ?? '').trim()).filter(Boolean);
    next.assignedAudienceIds = Array.from(new Set(ids));
  }
  return next;
}

// ---------------------------------------------------------------------------
// 人群
// ---------------------------------------------------------------------------

export interface ViralTopicAudienceRecord {
  id: string;
  name: string;
  source: ViralTopicAudienceOrigin;
  /** 人群对应的生活场景（推测/运营设定，不是商品事实）。 */
  scene: string | null;
  painPoint: string | null;
  buyerQuestion: string | null;
  angle: string | null;
  primaryPointId: string | null;
  /** AI 的推理链（只依据给定事实与画面线索）；自定义人群为空。 */
  reasoning: string | null;
  uncertainties: string[];
  supportingFactIds: string[];
  isHypothesis: true;
  hypothesisNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface ViralTopicPlanAudienceSnapshot {
  id: string;
  name: string;
  origin: ViralTopicAudienceOrigin;
  source: ViralTopicPlanAudienceSource;
  isHypothesis: true;
  hypothesisNote: string;
  scene: string | null;
  painPoint: string | null;
  buyerQuestion: string | null;
  angle: string | null;
  reasoning: string | null;
  uncertainties: string[];
  /** 快照引用时人群资料的 updatedAt；用于判断资料是否已更新/删除。 */
  profileUpdatedAt: string | null;
}

// ---------------------------------------------------------------------------
// 依据：商品事实引用与画面依据独立保存
// ---------------------------------------------------------------------------

export interface ViralTopicPlanFactBasis {
  factId: string;
  title: string;
  factText: string;
  /** 详情页原文引用（旧字段名 evidence 的副本）。 */
  evidenceQuote: string;
  detail: string;
  limits: ViralCopyPlanLimit[];
  applicableModels: string[];
  libraryId: string | null;
  libraryRevision: number;
  /** 详情页切片位置；保留独立引用，方便回原页核对。 */
  evidenceRefs: Array<{ pageIndex: number; tileRef?: string }>;
  pageIndexes: number[];
  riskLevel: string | null;
  evidenceGate: string | null;
  source: 'detail' | 'derived';
  checked: true;
}

export type ViralTopicFootageBasisStatus = 'candidate' | 'review' | 'rejected' | 'pending' | 'missing' | 'info_only' | 'unmapped';

export interface ViralTopicPlanFootageBasis {
  factId: string;
  factTitle: string;
  themeId: string | null;
  themeTitle: string | null;
  themeKind: 'core' | 'info_only' | null;
  requirementId: string | null;
  requirementText: string | null;
  status: ViralTopicFootageBasisStatus;
  outcome: 'candidate' | 'review' | 'rejected' | null;
  materialCode: string | null;
  assetId: string | null;
  contentFingerprint: string | null;
  bindingId: string | null;
  fileName: string | null;
  sourceName: string | null;
  sourcePath: string | null;
  sourceKind: string | null;
  sourceHealth: string | null;
  sourceAvailable: boolean | null;
  platforms: string[];
  usableInUs: number | null;
  usableOutUs: number | null;
  usableRangeOrigin: string | null;
  rangeStatus: string | null;
  evidenceVersion: string | null;
  evidenceBindingKey: string | null;
  evidenceMethod: string | null;
  evidenceStatus: string | null;
  statusAfterRecheck: string | null;
  evidenceFrames: number[];
  evidenceTimesUs: number[];
  usableEvidenceFrames: number[];
  usableEvidenceTimesUs: number[];
  subject: string | null;
  part: string | null;
  direction: string | null;
  observedAction: string | null;
  result: string | null;
  reasons: string[];
  uncertainReasons: string[];
  supportReasons: string[];
  opposeReasons: string[];
  comparisonStatus: 'complete' | 'pending';
}

export interface ViralTopicPlanCandidate {
  factId: string;
  themeId: string;
  requirementId: string;
  requirementText: string;
  materialCode: string;
  assetId: string;
  contentFingerprint: string;
  bindingId: string;
  fileName: string;
  sourceName: string;
  sourcePath: string;
  sourceKind: string | null;
  sourceHealth: string;
  sourceAvailable: boolean;
  usableInUs: number | null;
  usableOutUs: number | null;
  usableRangeOrigin: string | null;
  rangeStatus: string | null;
  platforms: string[];
  evidenceVersion: string;
  evidenceBindingKey: string;
  evidenceMethod: string;
  evidenceFrames: number[];
  evidenceTimesUs: number[];
  usableEvidenceFrames: number[];
  usableEvidenceTimesUs: number[];
  subject: string | null;
  part: string | null;
  direction: string | null;
  observedAction: string | null;
  result: string | null;
  reasons: string[];
  supportReasons: string[];
}

export interface ViralTopicPlanTemplateSnapshot {
  entryId: string;
  scriptCode: string;
  category: string;
  subCategory: string;
  name: string;
  title: string;
  refText: string;
  structureText: string;
  structureSummary: string;
  contentFingerprint: string;
  platform: ViralPlatform | null;
}

export interface ViralTopicPlanItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  source: ViralTopicPlanSource;
  editedByOperator: boolean;
  /** 人工修改/新增、显式锁定；自动重排只动未锁定项。 */
  locked: boolean;
  platform: ViralPlatform;
  template: ViralTopicPlanTemplateSnapshot;
  voiceMode: ViralTopicVoiceMode;
  audience: ViralTopicPlanAudienceSnapshot;
  scene: string;
  painPoint: string;
  /** 具体生活决策的买家问题（不是「这款的X到底怎么样？」套话）。 */
  buyerQuestion: string;
  primaryPointId: string;
  auxiliaryPointIds: string[];
  selectedFactIds: string[];
  selectedFacts: ViralTopicPlanFactBasis[];
  howProductSolves: string;
  /** 消费者实际利益。 */
  benefit: string;
  angle: string;
  footage: ViralTopicPlanFootageBasis[];
  candidates: ViralTopicPlanCandidate[];
  evidenceStatus: ViralTopicEvidenceStatus;
  uncertainties: string[];
  boundary: {
    canClaimDemo: boolean;
    needsShoot: boolean;
    textOnlyNote: string | null;
    note: string;
  };
  snapshots: {
    libraryId: string | null;
    libraryRevision: number;
    summaryFingerprint: string | null;
    requirementsFingerprint: string | null;
    materialRevision: number;
    materialScopeFingerprint: string | null;
    inputFingerprint: string;
  };
  /** AI 生成来源；人工新增/修改为 null。 */
  generation: {
    runId: string;
    promptVersion: string;
    model: { id: string; name: string; model: string } | null;
  } | null;
}

export interface ViralTopicSuggestionProgress {
  phase: 'preparing' | 'calling_model' | 'validating' | 'merging' | 'done';
  requestedTotal: number;
  requestedByPlatform: Record<string, number>;
  generatedByPlatform: Record<string, number>;
  accepted: number;
  rejected: number;
  reusedExisting: number;
}

export interface ViralTopicSuggestionIssue {
  index?: number;
  code: string;
  message: string;
  field?: string;
  token?: string;
  question?: string;
}

export interface ViralTopicSuggestionRun {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  inputFingerprint: string;
  promptVersion: string;
  model: { id: string; name: string; model: string } | null;
  startedAt: string;
  updatedAt: string;
  leaseExpiresAt: string | null;
  progress: ViralTopicSuggestionProgress;
  counts: { requested: number; acceptedNew: number; rejected: number; reusedExisting: number };
  issues: ViralTopicSuggestionIssue[];
  message: string | null;
  generatedAt: string | null;
  partial: boolean;
  /** 本次是否显式替换未锁定 AI 选题（锁定/人工项永不替换）。 */
  replaceUnlocked: boolean;
  /** 生成开始时冻结的输入快照，用于读出时判断过期原因。 */
  snapshot: {
    libraryId: string | null;
    libraryRevision: number;
    summaryFingerprint: string | null;
    requirementsFingerprint: string | null;
    materialRevision: number;
    materialScopeFingerprint: string | null;
    settingsFingerprint: string;
    audienceFingerprint: string;
    checksFingerprint: string;
    toGenerateByPlatform: Record<string, number>;
  };
}

export interface ViralTopicPlanDocument {
  version: typeof VIRAL_TOPIC_PLAN_DOCUMENT_VERSION;
  createdAt: string;
  updatedAt: string;
  settings: ViralTopicPlanSettings;
  audiences: ViralTopicAudienceRecord[];
  plans: ViralTopicPlanItem[];
  suggestionRun: ViralTopicSuggestionRun | null;
  /** 已完成/可复用的生成请求记录（最多保留 8 条），按基础输入指纹去重。 */
  suggestionCache: Array<{
    inputFingerprint: string;
    otherPlanSignature: string;
    runId: string;
    generatedAt: string;
    acceptedNew: number;
    rejected: number;
    model: { id: string; name: string; model: string } | null;
    message: string | null;
    partial: boolean;
    counts: { requested: number; acceptedNew: number; rejected: number; reusedExisting: number };
  }>;
}

export function emptyViralTopicPlanDocument(nowIso: string): ViralTopicPlanDocument {
  return {
    version: VIRAL_TOPIC_PLAN_DOCUMENT_VERSION,
    createdAt: nowIso,
    updatedAt: nowIso,
    settings: defaultViralTopicPlanSettings(),
    audiences: [],
    plans: [],
    suggestionRun: null,
    suggestionCache: [],
  };
}

export function emptyViralTopicSuggestionProgress(platformCounts: Record<ViralPlatform, number> = emptyPlatformCounts()): ViralTopicSuggestionProgress {
  const requestedByPlatform: Record<string, number> = {};
  let requestedTotal = 0;
  for (const platform of VIRAL_PLATFORMS) {
    const count = Math.max(0, Math.floor(Number(platformCounts[platform]) || 0));
    requestedByPlatform[platform] = count;
    requestedTotal += count;
  }
  return {
    phase: 'preparing', requestedTotal, requestedByPlatform, generatedByPlatform: {},
    accepted: 0, rejected: 0, reusedExisting: 0,
  };
}

// ---------------------------------------------------------------------------
// 事实快照
// ---------------------------------------------------------------------------

export function viralTopicFactBasisOf(point: ViralSellingPointView, libraryId: string | null,
  libraryRevision: number): ViralTopicPlanFactBasis {
  const limits = normalizeSellingPointLimits(point.limits);
  const evidenceQuote = String(point.evidence ?? '').trim();
  const factText = String(point.factText ?? '').trim();
  const detail = String(point.detail ?? '').trim();
  const source: 'detail' | 'derived' = evidenceQuote || factText ? 'detail' : 'derived';
  const limitsOut: ViralCopyPlanLimit[] = limits.map(limit => ({ kind: limit.kind, text: limit.text }));
  return {
    factId: point.id,
    title: point.title,
    factText,
    evidenceQuote,
    detail,
    limits: limitsOut,
    applicableModels: limits.filter(limit => limit.kind === 'model').map(limit => limit.text),
    libraryId,
    libraryRevision,
    evidenceRefs: point.evidenceRefs.map(ref => ({ pageIndex: ref.pageIndex, tileRef: ref.tileRef })),
    pageIndexes: [...point.pageIndexes],
    riskLevel: point.riskLevel ?? null,
    evidenceGate: point.evidenceGate ?? null,
    source,
    checked: true,
  };
}

/** 供模型/展示使用的事实文字联合（不含标题，避免标题当参数依据）。 */
export function viralTopicFactEvidenceText(fact: ViralTopicPlanFactBasis): string {
  const original = fact.factText || fact.detail;
  return [original, fact.evidenceQuote, ...fact.limits.map(limit => limit.text), ...fact.applicableModels]
    .filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// 模板 / 对话式设置校验辅助
// ---------------------------------------------------------------------------

export function viralTopicTemplateSnapshotOf(entry: {
  id: string; scriptCode: string; category: string; subCategory: string; name: string; title: string;
  refText: string; structureText: string; structureSummary: string; platform: ViralPlatform | null;
}, contentFingerprint: string): ViralTopicPlanTemplateSnapshot {
  return {
    entryId: entry.id, scriptCode: entry.scriptCode, category: entry.category, subCategory: entry.subCategory,
    name: entry.name, title: entry.title, refText: entry.refText, structureText: entry.structureText,
    structureSummary: entry.structureSummary, contentFingerprint, platform: entry.platform,
  };
}

// ---------------------------------------------------------------------------
// 人群/问题/重复校验
// ---------------------------------------------------------------------------

export function normalizeViralTopicText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

const GENERIC_QUESTION_RE = /^(?:这款|这款产品|这个产品|这个|这件|本款|该款)?的?.{0,30}(?:到底)?(?:怎么样|如何|好不好|值不值)[？?]?$/;
const QUESTION_LIFE_CUE = /[？?]|怎么|如何|哪里|哪儿|哪种|哪个|能不能|可不可以|是否|要不要|为什么|为啥|多少|多久|吗|呢|值不值|该不该/;

/** 「这款的X到底怎么样？」这类把卖点标题套进通用问句的写法不是具体生活决策。 */
export function isGenericViralTopicQuestion(text: string): boolean {
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (GENERIC_QUESTION_RE.test(raw)) return true;
  return !QUESTION_LIFE_CUE.test(raw);
}

export function normalizeViralTopicAudienceName(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim().slice(0, 80);
}

const AUDIENCE_GENERIC_SUFFIXES = ['家庭', '家长', '用户', '人群', '群体', '一族', '族', '者', '的人', '们'];

function audienceNameCores(name: string): string[] {
  const normalized = normalizeViralTopicText(name);
  if (!normalized) return [];
  const cores = new Set<string>([normalized]);
  for (const suffix of AUDIENCE_GENERIC_SUFFIXES) {
    const token = normalizeViralTopicText(suffix);
    if (token && normalized.endsWith(token) && normalized.length - token.length >= 2) {
      cores.add(normalized.slice(0, normalized.length - token.length));
    }
  }
  return [...cores];
}

function stripAudienceNames(text: string, names: readonly string[]): string {
  let result = normalizeViralTopicText(text);
  const tokens = new Set<string>();
  for (const name of names) {
    for (const token of audienceNameCores(name)) if (token.length >= 2) tokens.add(token);
  }
  for (const token of [...tokens].sort((left, right) => right.length - left.length)) {
    result = result.split(token).join('');
  }
  return result;
}

export function viralTopicSemanticSignature(input: {
  audience?: { name?: string | null; scene?: string | null; painPoint?: string | null } | null;
  scene?: string | null;
  painPoint?: string | null;
  buyerQuestion?: string | null;
  angle?: string | null;
}, extraAudienceNames: readonly string[] = []): string {
  const names = [...extraAudienceNames];
  if (input.audience?.name) names.push(String(input.audience.name));
  return ['scene', 'painPoint', 'buyerQuestion', 'angle'].map(field =>
    stripAudienceNames(String((input as Record<string, unknown>)[field] ?? ''), names)).join('|');
}

function bigramDice(left: string, right: string): number {
  if (!left || !right) return left === right ? 1 : 0;
  if (left === right) return 1;
  const grams = (value: string): Set<string> => {
    const result = new Set<string>();
    for (let index = 0; index < value.length - 1; index += 1) result.add(value.slice(index, index + 2));
    return result;
  };
  const a = grams(left);
  const b = grams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/**
 * 两个选题是否只是换了称呼（或几乎同一套场景/痛点/问题/角度）。
 * 比较前剥掉两方人群名称及常见称呼后缀；同一主卖点也应给出真正不同的生活场景。
 */
export function viralTopicPlansTooSimilar(left: {
  audience?: { name?: string | null } | null;
  scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null;
}, right: {
  audience?: { name?: string | null } | null;
  scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null;
}): boolean {
  const names = [String(left.audience?.name ?? ''), String(right.audience?.name ?? '')].filter(Boolean);
  const leftText = viralTopicSemanticSignature(left, names);
  const rightText = viralTopicSemanticSignature(right, names);
  const leftParts = leftText.split('|');
  const rightParts = rightText.split('|');
  if (leftText === rightText) return true;
  // 场景和痛点都相同（即便问题/角度换了说法）也属于同一生活决策，不算新的消费人群选题。
  if (leftParts[0] && leftParts[0] === rightParts[0] && leftParts[1] && leftParts[1] === rightParts[1]) return true;
  // 问题与切入角度都几乎一致。
  if (leftParts[2] && bigramDice(leftParts[2], rightParts[2]) >= 0.86
    && leftParts[3] && bigramDice(leftParts[3], rightParts[3]) >= 0.86) return true;
  return bigramDice(leftText, rightText) >= 0.9;
}

export function findViralTopicDuplicate(plan: {
  id?: string;
  audience?: { name?: string | null } | null;
  scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null;
}, others: readonly {
  id?: string;
  audience?: { name?: string | null } | null;
  scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null;
}[]): { id: string | null; index: number } | null {
  for (let index = 0; index < others.length; index += 1) {
    const other = others[index]!;
    if (plan.id && other.id && plan.id === other.id) continue;
    if (viralTopicPlansTooSimilar(plan, other)) return { id: other.id ?? null, index };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 文本证据校验（数字/材质/认证/功效/极限词/实测/型号/演示）
// ---------------------------------------------------------------------------

const UNIT_WORDS: Array<[string, RegExp]> = [
  ['平方米', /^平方米/], ['平方厘米', /^平方厘米/], ['立方厘米', /^立方厘米/],
  ['厘米', /^(?:厘米|cm)/i], ['毫米', /^(?:毫米|mm)/i], ['公里', /^(?:公里|km)/i],
  ['千克', /^(?:千克|公斤|kg)/i], ['克', /^(?:克|g)(?![a-z])/i], ['毫升', /^(?:毫升|ml)/i],
  ['升', /^(?:升|l)(?![a-z])/i], ['小时', /^小时/], ['分钟', /^分钟/], ['个月', /^个月/],
  ['万次', /^万次/], ['万元', /^万元/], ['万', /^万/], ['年', /^年/], ['天', /^天/],
  ['次', /^次/], ['倍', /^倍/], ['斤', /^斤/], ['级', /^级/], ['秒', /^秒/], ['岁', /^岁/],
  ['%', /^(?:%|％|percent)/i], ['℃', /^(?:℃|°c)/i],
];

function unitKeyOf(unit: string): string {
  const key = unit.toLowerCase();
  if (key === '厘米' || key === 'cm') return 'cm';
  if (key === '毫米' || key === 'mm') return 'mm';
  if (key === '公斤' || key === '千克' || key === 'kg') return 'kg';
  if (key === '克' || key === 'g') return 'g';
  if (key === '万次') return '万次';
  return key;
}

function quantityPairsOf(text: string): Array<{ number: string; unit: string | null }> {
  const normalized = String(text ?? '').normalize('NFKC');
  const result: Array<{ number: string; unit: string | null }> = [];
  for (const match of normalized.matchAll(/\d+(?:\.\d+)?/g)) {
    const at = (match.index ?? 0) + match[0].length;
    const tail = normalized.slice(at).replace(/^\s+/, '');
    const unit = UNIT_WORDS.find(([, re]) => re.test(tail))?.[0] ?? null;
    result.push({ number: match[0], unit });
  }
  return result;
}

const MEASUREMENT_RE = /现场实测|现场测量|现场测试|现场验证|现场量|当场测|当场量|我量了|我量过|我测了|我测过|实测过|测出来|量出来|亲测|实测数据|实际测量|用尺子量|拿尺子量|卡尺量|实测|测量|测试/g;
const DEMO_CLAIM_RE = /实拍|画面中|画面里|镜头里|镜头中|镜头展示|视频里|演示了?|亲测|实测|测试过|已验证|验证过|实验证明|拍到|拍到了|清楚地看到|能看出(?:.*)(?:动作|过程)/;
const MODEL_CODE_RE = /[A-Za-z]{1,8}[-_]?\d{1,8}[A-Za-z0-9-]*/g;
const DEMO_ACTION_RE = /放进|放入|放回|放下|放好|放上|放到|放在|取出|拿出|拿起|拿走|拿开|取下|移走|打开|关上|合上|拉开|推上|盖上|掀开|装入|抽出|推入|拉出|升起|降下|铺上|叠好|抱起|搬起|擦掉|擦净|放|取|拿|推|拉|收|挂|盖|掀|搬|抬|翻|插|拔|拧|按|叠/;

export interface ViralTopicTextEvidenceIssue {
  code: 'unsupported_number' | 'unsupported_unit' | 'unsupported_claim' | 'unsupported_measurement' | 'unsupported_model' | 'unsupported_demo';
  field: string;
  token: string;
  message: string;
}

export interface ViralTopicTextEvidenceInput {
  fields: ReadonlyArray<{ field: string; text: string }>;
  facts: readonly ViralTopicPlanFactBasis[];
  verifiedCandidates: readonly ViralTopicPlanCandidate[];
  productModelNames: readonly string[];
}

/**
 * 纯文本核对：计划里的数字/单位、材质/认证/功效/极限说法、现场实测口吻、具体型号与「已实拍/演示」说法
 * 必须能由所选已勾选事实（原文/限定）或确定性命中候选画面支持；找不到就给出可定位的问题。
 */
export function checkViralTopicTextEvidence(input: ViralTopicTextEvidenceInput): ViralTopicTextEvidenceIssue[] {
  const issues: ViralTopicTextEvidenceIssue[] = [];
  const seen = new Set<string>();
  const push = (issue: ViralTopicTextEvidenceIssue) => {
    const key = `${issue.code}\u0000${issue.field}\u0000${issue.token}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(issue);
  };
  const combined = input.facts.map(fact => viralTopicFactEvidenceText(fact)).join('\n');
  const combinedCanonical = normalizeViralTopicText(combined);
  const combinedQuantities = quantityPairsOf(combined);
  const combinedNumbers = new Set(combinedQuantities.map(item => item.number));
  const combinedModels = new Set((combined.match(MODEL_CODE_RE) ?? []).map(code => normalizeViralTopicText(code)));
  const productModels = new Set(input.productModelNames.flatMap(name => {
    const normalized = normalizeViralTopicText(name);
    return [normalized, ...(name.match(MODEL_CODE_RE) ?? []).map(code => normalizeViralTopicText(code))];
  }).filter(Boolean));
  const candidateText = input.verifiedCandidates
    .map(candidate => [candidate.requirementText, candidate.observedAction, candidate.direction, candidate.result, candidate.subject]
      .filter(Boolean).join(' ')).join('\n');
  const candidateCanonical = normalizeViralTopicText(candidateText);

  for (const { field, text: raw } of input.fields) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    for (const quantity of quantityPairsOf(text)) {
      if (!combinedNumbers.has(quantity.number)) {
        push({ code: 'unsupported_number', field, token: quantity.number,
          message: `数字「${quantity.number}」在所选已勾选事实原文里找不到，不能自己推算或写未证实的参数` });
        continue;
      }
      if (quantity.unit) {
        const compatible = combinedQuantities.some(item => item.number === quantity.number && item.unit !== null
          && unitKeyOf(item.unit) === unitKeyOf(quantity.unit!));
        if (!compatible) {
          push({ code: 'unsupported_unit', field, token: `${quantity.number}${quantity.unit}`,
            message: `数字「${quantity.number}」的单位「${quantity.unit}」在所选事实原文里找不到` });
        }
      }
    }
    for (const rule of CLAIM_RULES) {
      const re = new RegExp(rule.re.source, 'g');
      for (const match of text.matchAll(re)) {
        const term = match[0];
        if (!term) continue;
        if (!combinedCanonical.includes(normalizeViralTopicText(term))) {
          push({ code: 'unsupported_claim', field, token: term,
            message: `说法「${term}」在所选已勾选事实原文里找不到，详情页没写就不能说` });
        }
      }
    }
    for (const pattern of [MATERIAL_WORDS, CERT_WORDS]) {
      const re = new RegExp(pattern.source, 'g');
      for (const match of text.matchAll(re)) {
        const term = match[0];
        if (!term) continue;
        if (!combinedCanonical.includes(normalizeViralTopicText(term))) {
          push({ code: 'unsupported_claim', field, token: term,
            message: `材质/认证说法「${term}」在所选已勾选事实原文里找不到` });
        }
      }
    }
    const measurementRe = new RegExp(MEASUREMENT_RE.source, 'g');
    for (const match of text.matchAll(measurementRe)) {
      const term = match[0];
      if (!term) continue;
      if (!combinedCanonical.includes(normalizeViralTopicText(term))) {
        push({ code: 'unsupported_measurement', field, token: term,
          message: `把原文参数写成了「${term}」：所选事实原文没有这个现场实测/验证说法，实拍画面不能证明测量结果` });
      }
    }
    for (const match of text.matchAll(MODEL_CODE_RE)) {
      const code = match[0];
      const normalizedCode = normalizeViralTopicText(code);
      if (combinedModels.has(normalizedCode) || productModels.has(normalizedCode)) continue;
      if (code.length < 3 || !/\d/.test(code)) continue;
      push({ code: 'unsupported_model', field, token: code,
        message: `型号/代码「${code}」不在所选事实原文或当前任务型号里，不能套用另一款参数` });
    }
    if (DEMO_CLAIM_RE.test(text)) {
      const actions = [...new Set(text.matchAll(new RegExp(DEMO_ACTION_RE.source, 'g')).map(match => match[0]))];
      if (!input.verifiedCandidates.length) {
        push({ code: 'unsupported_demo', field, token: actions[0] ?? text.slice(0, 12),
          message: '没有已验证候选画面，却把操作/演示/测试写成已拍到或已证实；应改为不确定、补拍或仅文字说明' });
      } else if (actions.length && !actions.some(action => candidateCanonical.includes(normalizeViralTopicText(action)))) {
        push({ code: 'unsupported_demo', field, token: actions[0]!,
          message: `画面候选没有显示「${actions[0]}」这个操作，不能把它写成已实拍演示` });
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 模型输出归一化与基础结构校验
// ---------------------------------------------------------------------------

export interface ViralTopicAudienceDraft {
  key: string;
  name: string;
  scene: string;
  painPoint: string;
  buyerQuestion: string;
  angle: string;
  reasoning: string;
  uncertainties: string[];
  primaryPointId: string | null;
}

export interface ViralTopicSuggestionDraft {
  index: number;
  platform: ViralPlatform | null;
  audienceKey: string | null;
  audienceId: string | null;
  templateEntryId: string | null;
  scene: string;
  painPoint: string;
  buyerQuestion: string;
  primaryPointId: string;
  auxiliaryPointIds: string[];
  selectedFactIds: string[];
  howProductSolves: string;
  benefit: string;
  angle: string;
  candidateMaterialCodes: string[];
  uncertainties: string[];
}

export interface ViralTopicSuggestionDraftSet {
  audiences: ViralTopicAudienceDraft[];
  plans: ViralTopicSuggestionDraft[];
}

function textOf(value: unknown, max = 600): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function stringListOf(value: unknown, maxItems = 40): string[] {
  const values = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
  const result: string[] = [];
  for (const item of values) {
    const text = textOf(item, 200);
    if (text && !result.includes(text)) result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function firstText(record: Record<string, unknown>, keys: readonly string[], max = 600): string {
  for (const key of keys) {
    const text = textOf(record[key], max);
    if (text) return text;
  }
  return '';
}

function firstList(record: Record<string, unknown>, keys: readonly string[]): string[] {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) {
      const list = stringListOf(record[key]);
      if (list.length) return list;
    }
  }
  return [];
}

function normalizePlatformAlias(raw: unknown): ViralPlatform | null {
  const text = String(raw ?? '').normalize('NFKC').trim();
  if (isViralPlatform(text)) return text;
  if (text === '淘宝' || text === '淘宝信息流' || text === 'taobao') return '淘宝信息流';
  if (text === '抖快' || text === '抖音' || text === 'douyin') return '抖音';
  if (text === '小红书' || text === 'xhs') return '小红书';
  if (text === '详情页' || text === '商品详情页') return '详情页';
  return null;
}

/** 宽容读取模型 JSON（字段别名）；结构是否合规由调用方按当前事实/画面/人群上下文校验。 */
export function normalizeViralTopicSuggestionDraft(raw: unknown): ViralTopicSuggestionDraftSet {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { audiences: [], plans: [] };
  const record = value as Record<string, unknown>;
  const rawAudiences = Array.isArray(record.audiences) ? record.audiences
    : Array.isArray(record.people) ? record.people : [];
  const rawPlans = Array.isArray(record.plans) ? record.plans
    : Array.isArray(record.topics) ? record.topics : Array.isArray(record.items) ? record.items : [];
  const audiences: ViralTopicAudienceDraft[] = [];
  for (let index = 0; index < rawAudiences.length; index += 1) {
    const item = rawAudiences[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    audiences.push({
      key: firstText(row, ['key', 'id', 'audienceKey', 'ref'], 80) || `a${index + 1}`,
      name: firstText(row, ['name', 'audience', 'label', 'title'], 80),
      scene: firstText(row, ['scene', 'situation', 'lifeScene', 'context'], 300),
      painPoint: firstText(row, ['painPoint', 'pain', 'pain_points', 'worry', 'trouble'], 300),
      buyerQuestion: firstText(row, ['buyerQuestion', 'question', 'decisionQuestion'], 300),
      angle: firstText(row, ['angle', 'approach', 'hook'], 300),
      reasoning: firstText(row, ['reasoning', 'reason', 'chain', 'basis'], 500),
      uncertainties: stringListOf(row.uncertainties ?? row.uncertainty ?? row.risks, 12),
      primaryPointId: firstText(row, ['primaryPointId', 'primaryPoint', 'factId']) || null,
    });
  }
  const plans: ViralTopicSuggestionDraft[] = [];
  for (let index = 0; index < rawPlans.length; index += 1) {
    const item = rawPlans[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const platform = normalizePlatformAlias(row.platform);
    const rawAudienceId = firstText(row, ['audienceId', 'audience_id'], 120);
    const rawAudienceKey = firstText(row, ['audienceKey', 'audience_key', 'audienceRef'], 120);
    plans.push({
      index,
      platform,
      audienceKey: rawAudienceKey || null,
      audienceId: rawAudienceId || null,
      templateEntryId: firstText(row, ['templateEntryId', 'templateId', 'template_id'], 120) || null,
      scene: firstText(row, ['scene', 'situation', 'lifeScene'], 400),
      painPoint: firstText(row, ['painPoint', 'pain', 'worry', 'trouble'], 400),
      buyerQuestion: firstText(row, ['buyerQuestion', 'question', 'decisionQuestion'], 400),
      primaryPointId: firstText(row, ['primaryPointId', 'primaryPoint', 'primaryFactId', 'factId'], 120),
      auxiliaryPointIds: firstList(row, ['auxiliaryPointIds', 'auxiliaryPointId', 'secondaryPointIds', 'auxPointIds']),
      selectedFactIds: firstList(row, ['selectedFactIds', 'evidenceFactIds', 'factIds', 'supportingFactIds']),
      howProductSolves: firstText(row, ['howProductSolves', 'solution', 'productSolution', 'solve'], 400),
      benefit: firstText(row, ['benefit', 'consumerBenefit', 'userBenefit', 'actualBenefit'], 400),
      angle: firstText(row, ['angle', 'approach', 'hook', 'entry'], 400),
      candidateMaterialCodes: firstList(row, ['candidateMaterialCodes', 'materialCodes', 'candidateCodes', 'codes']),
      uncertainties: stringListOf(row.uncertainties ?? row.uncertainty ?? row.risks, 16),
    });
  }
  return { audiences, plans };
}

export interface ViralTopicDraftContext {
  checkedFactIds: ReadonlySet<string>;
  assignedAudienceIds: readonly string[];
  audienceMode: ViralTopicAudienceMode;
}

/** 结构/必填/通用问句检查；事实存在性与文本证据由调用方继续核对。 */
export function checkViralTopicDraftBasics(draft: ViralTopicSuggestionDraft, ctx: ViralTopicDraftContext): ViralTopicSuggestionIssue[] {
  const issues: ViralTopicSuggestionIssue[] = [];
  const push = (code: string, message: string, field?: string) => issues.push({ index: draft.index, code, message, ...(field ? { field } : {}) });
  if (!draft.platform) {
    push('invalid_platform', `第 ${draft.index + 1} 条选题的平台不是淘宝信息流、抖音、小红书或详情页`, 'platform');
  }
  if (ctx.audienceMode === 'assigned') {
    if (!draft.audienceId || !ctx.assignedAudienceIds.includes(draft.audienceId)) {
      push('audience_not_assigned', `第 ${draft.index + 1} 条选题必须使用指定集合里的人群（audienceId）`, 'audienceId');
    }
  } else if (!draft.audienceKey) {
    push('audience_missing', `第 ${draft.index + 1} 条选题缺少 AI 人群引用（audienceKey）`, 'audienceKey');
  }
  const required: Array<[keyof ViralTopicSuggestionDraft, string, number]> = [
    ['scene', '生活场景', 4], ['painPoint', '具体痛点', 4], ['buyerQuestion', '买家问题', 6],
    ['howProductSolves', '产品如何解决', 4], ['benefit', '消费者实际利益', 2], ['angle', '切入角度', 2],
  ];
  for (const [field, label, min] of required) {
    const value = String(draft[field] ?? '').trim();
    if (value.length < min) push('missing_field', `第 ${draft.index + 1} 条选题的${label}为空或太泛（至少 ${min} 个字）`, field);
  }
  if (draft.buyerQuestion && isGenericViralTopicQuestion(draft.buyerQuestion)) {
    push('generic_question', `第 ${draft.index + 1} 条选题的买家问题是通用问句「${draft.buyerQuestion}」，要改成具体生活决策问题`, 'buyerQuestion');
  }
  if (!draft.primaryPointId || !ctx.checkedFactIds.has(draft.primaryPointId)) {
    push('primary_fact_unavailable', `第 ${draft.index + 1} 条选题的主卖点不在当前已勾选且适用的事实里`, 'primaryPointId');
  }
  for (const id of draft.auxiliaryPointIds) {
    if (!ctx.checkedFactIds.has(id)) push('aux_fact_unavailable', `第 ${draft.index + 1} 条选题的辅助卖点「${id}」不在已勾选事实里`, 'auxiliaryPointIds');
    if (id === draft.primaryPointId) push('aux_fact_is_primary', `第 ${draft.index + 1} 条选题把主卖点重复写进辅助卖点`, 'auxiliaryPointIds');
  }
  if (!draft.selectedFactIds.length) {
    push('selected_facts_missing', `第 ${draft.index + 1} 条选题没有声明选中事实引用`, 'selectedFactIds');
  } else {
    for (const id of draft.selectedFactIds) {
      if (!ctx.checkedFactIds.has(id)) push('selected_fact_unavailable', `第 ${draft.index + 1} 条选题引用了未勾选/不适用/不存在的事实「${id}」`, 'selectedFactIds');
    }
    if (draft.primaryPointId && !draft.selectedFactIds.includes(draft.primaryPointId)) {
      push('selected_facts_missing_primary', `第 ${draft.index + 1} 条选题的选中事实引用必须包含主卖点`, 'selectedFactIds');
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 提示词（只做规划，不写完整正文；生产代码不硬编码任何产品/人群/样例/固定条数）
// ---------------------------------------------------------------------------

export interface ViralTopicPromptPlatformFact {
  status: string;
  candidates: Array<{
    materialCode: string;
    requirementId: string;
    requirementText: string;
    observedAction: string | null;
    direction: string | null;
    result: string | null;
    usableInUs: number | null;
    usableOutUs: number | null;
    uncertainReasons: string[];
  }>;
  pendingReasons: string[];
  reasons: string[];
}

export interface ViralTopicPromptInput {
  taskProductName: string;
  facts: Array<{
    id: string;
    title: string;
    factText: string;
    evidenceQuote: string;
    detail: string;
    limits: Array<{ kind: string; text: string }>;
    applicableModels: string[];
    footageByPlatform: Record<string, ViralTopicPromptPlatformFact>;
  }>;
  platformRequests: Array<{
    platform: ViralPlatform;
    missingCount: number;
    requestedCount: number;
    templates: Array<{ entryId: string; scriptCode: string; name: string; title: string }>;
  }>;
  audienceMode: ViralTopicAudienceMode;
  assignedAudiences: Array<{
    id: string; name: string; scene: string | null; painPoint: string | null;
    buyerQuestion: string | null; angle: string | null; primaryPointId: string | null;
  }>;
  existingPlans: Array<{
    id: string; platform: ViralPlatform; audienceName: string; scene: string; painPoint: string;
    buyerQuestion: string; angle: string; primaryPointId: string;
  }>;
  voiceMode: ViralTopicVoiceMode;
  validationFeedback?: string[];
  externalUserRequest?: string;
}

export function buildViralTopicSuggestionPrompt(input: ViralTopicPromptInput): { systemPrompt: string; userPrompt: string } {
  const platformNames = VIRAL_PLATFORMS.join('、');
  const systemPrompt = [
    '你是短视频实拍混剪的选题策划助手。只做「消费人群 + 选题计划」策划，不写完整脚本文案，不配镜，不生成编号公式。',
    '硬性边界：',
    `1. 商品依据只能来自用户消息 facts 里的已勾选事实原文、限定和适用型号；禁止编造或改写参数、数字、型号、材质、认证、功效、绝对化说法、测试/实测结果，禁止把另一款/另一平台的参数套用过来。`,
    '2. 画面依据只能来自 facts[].footageByPlatform 里确定性对照给出的候选/待确认/待核对/缺镜/仅资料结论。只有 status=candidate 的素材可以写成有对应候选画面；状态为 uncertain/missing/pending/info_only 时必须在 uncertainties 说明缺口，不得把未发生的操作、演示、测试写成已拍到或已证实。',
    '3. 人群只是创作假设：不是真实消费者调研、订单、成交、投放画像或使用体验数据；不得从出镜者外貌推断身份、年龄、职业、家庭关系；不得编造某位用户的使用经历。',
    '4. 每个计划必须回答一个具体的日常生活决策问题（例如在具体场景下「往哪儿放/怎么收/明晚怎么办」），禁止把卖点标题套进「这款的X到底怎么样？」这类通用问句。',
    '5. 场景、痛点、买家问题、切入角度必须真正不同：同一主卖点可以对应不同消费人群，但不得只替换人群称呼而重复同一场景/痛点/问题/角度；也要避开 existingPlans 里已有的人群-痛点-问题-角度组合（含其他平台和追加前已有选题）。',
    '6. 数量宁少勿凑：每个平台最多输出 missingCount 条；不能产出足够多真正不同的选题时直接少给，由程序报告缺口，不要复制或换称呼凑数。',
    '7. 人群模式：audienceMode=assigned 时只能从 assignedAudiences 选择，并在每条 plan 里写 audienceId；audienceMode=auto 时不得引用外部不存在的人群，应自行提出人群并放在顶层 audiences，每条 plan 用 audienceKey 引用；AI 人群只作可修改的创作假设。',
    `8. 平台只能是：${platformNames}。输出必须是严格 JSON 对象，不要 Markdown 代码块或解释文字。`,
    '9. 主卖点无可用实拍证据时，计划仍可标为文字策划：在 uncertainties 写清缺什么、需要补拍/核实或只做文字说明，不得虚构演示。',
  ].join('\n');
  const outputContract = {
    audiences: [{
      key: 'a1（auto 模式用于 plan.audienceKey 引用）',
      name: '人群名称（创作假设，不得声称真实调研数据）',
      scene: '该人群的具体生活场景',
      painPoint: '该人群的具体痛点/购买顾虑',
      buyerQuestion: '具体生活决策问题',
      angle: '建议切入角度',
      reasoning: '推理链：只引用给定事实/画面依据到场景与顾虑',
      uncertainties: ['推测与不确定处'],
    }],
    plans: [{
      platform: '平台名称（中文全称）',
      audienceKey: 'auto 模式引用 audiences[].key',
      audienceId: 'assigned 模式引用 assignedAudiences[].id',
      templateEntryId: '可选的平台可用模板 entryId（省略由程序分配）',
      scene: '具体生活场景',
      painPoint: '具体痛点/购买顾虑',
      buyerQuestion: '具体生活决策问题',
      primaryPointId: '主卖点事实 id（必须来自已勾选事实）',
      auxiliaryPointIds: ['可选辅助卖点事实 id'],
      selectedFactIds: ['选中事实引用 id（含主卖点）'],
      howProductSolves: '产品如何解决（只写事实能支持的）',
      benefit: '消费者实际利益',
      angle: '文案切入角度',
      candidateMaterialCodes: ['只可选 footageByPlatform 里 status=candidate 的编号'],
      uncertainties: ['证据缺口/不可用边界/不确定处'],
    }],
  };
  const userPayload = {
    task: 'plan_viral_topics',
    instructions: [
      '根据 facts、footageByPlatform、platformRequests、audienceMode/assignedAudiences 与 existingPlans 产出不同人群/场景的选题计划。',
      '选中的每条事实必须是当前已勾选且适用型号的事实；未列入 facts 的事实、标题、参数、其他型号不得出现。',
      '不确定、缺镜、仅资料或待对照时，用 uncertainties 写清缺口，不要虚构画面、演示或测试。',
      '不要输出完整脚本正文、编号公式或逐句配镜。',
    ],
    outputContract,
    ...input,
    ...(input.validationFeedback?.length ? {
      validationFeedback: [
        '上一次输出未通过本地校验，请修正后重新输出完整 JSON：',
        ...input.validationFeedback,
      ],
    } : {}),
  };
  return { systemPrompt, userPrompt: JSON.stringify(userPayload) };
}
