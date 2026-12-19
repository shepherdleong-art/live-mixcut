/**
 * 方案 C 工单 08：消费人群建议与可追溯选题计划的持久化、乐观锁与模型生成。
 *
 * - 数据落在既有 SQLite 的独立小表 `live_mixcut_viral_topic_plans`（每任务+批次一行，
 *   文档 JSON + revision）。表由集中式 schema 层（`schema.ts` 的 v1 兼容补建）负责建好；
 *   本模块绝不执行 DDL：读接口只读（缺表按空视图），写事务在缺表时明确报错。
 * - 读接口纯只读：不写库、不建表、不调模型；显式 POST 才调用文本模型。
 * - 商品事实/画面观察/卖点库永不被本模块写入；人群、场景、痛点、买家问题与切入角度
 *   只作为计划快照与创作假设保存。
 */
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { BatchDomainError } from '../errors.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { readFormulaInputEditing } from '../formula/input-editing.ts';
import {
  VIRAL_PLATFORMS, VIRAL_DEFAULT_DURATIONS, isViralPlatform, type ViralPlatform,
} from './platforms.ts';
import {
  readSellingPointsView, type ViralSellingPointsView, type ViralSellingPointLibraryView,
} from './selling-points.ts';
import type { ViralSellingPointSummary } from './selling-point-summary.ts';
import {
  readViralCopyEvidence, type ViralCopyEvidenceView, type ViralSellingPointComparisonView,
  type ViralSellingPointComparisonMode,
  type ViralSellingPointEvidenceAssessmentItem,
} from './selling-point-comparison.ts';
import { readViralMaterialCatalog } from './material-catalog.ts';
import {
  listViralTemplateEntries, type ViralTemplateEntryView,
} from './templates.ts';
import { type ViralTopicSuggestionModelIdentity } from './topic-plan.ts';
import {
  VIRAL_TOPIC_PLAN_VERSION, VIRAL_TOPIC_PLAN_DOCUMENT_VERSION, VIRAL_TOPIC_SUGGEST_PROMPT_VERSION,
  VIRAL_TOPIC_SUGGEST_MAX_ATTEMPTS, VIRAL_TOPIC_SUGGEST_LEASE_MS, VIRAL_TOPIC_PLAN_MAX_PLANS,
  VIRAL_TOPIC_VOICE_MODE_LABELS, VIRAL_TOPIC_PLAN_SOURCE_LABELS, VIRAL_TOPIC_AUDIENCE_SOURCE_LABELS,
  VIRAL_TOPIC_EVIDENCE_STATUS_LABELS, VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE,
  VIRAL_TOPIC_CUSTOM_AUDIENCE_MAX_TEXT,
  defaultViralTopicPlanSettings, mergeViralTopicPlanSettings, normalizeViralTopicVoiceMode,
  normalizeViralTopicAudienceName, normalizeViralTopicText, normalizeViralTopicSuggestionDraft,
  checkViralTopicDraftBasics, checkViralTopicTextEvidence, findViralTopicDuplicate,
  isGenericViralTopicQuestion, viralTopicFactBasisOf, viralTopicTemplateSnapshotOf,
  emptyViralTopicSuggestionProgress,
  type ViralTopicPlanSettings, type ViralTopicVoiceMode, type ViralTopicAudienceMode,
  type ViralTopicAudienceRecord, type ViralTopicPlanAudienceSnapshot, type ViralTopicPlanAudienceSource,
  type ViralTopicPlanFactBasis, type ViralTopicPlanFootageBasis, type ViralTopicPlanCandidate,
  type ViralTopicPlanTemplateSnapshot, type ViralTopicPlanItem, type ViralTopicSuggestionRun,
  type ViralTopicSuggestionProgress,
  type ViralTopicSuggestionIssue, type ViralTopicSuggestionDraft, type ViralTopicAudienceDraft,
  type ViralTopicPlanDocument, type ViralTopicPlanSource, type ViralTopicEvidenceStatus,
  type ViralTopicPromptInput, type ViralTopicPromptPlatformFact,
  buildViralTopicSuggestionPrompt,
} from './topic-plan.ts';
import { readSharedBatchVoiceMode, syncFormulaSettingsVoiceMode } from '../batch-voice-mode.ts';

// ---------------------------------------------------------------------------
// 对外视图类型
// ---------------------------------------------------------------------------

export interface ViralTopicPlanGap {
  code: string;
  message: string;
  platform?: ViralPlatform;
  severity: 'blocking' | 'warning' | 'info';
  recoverable: boolean;
}

export interface ViralTopicPlanCounts {
  planned: number;
  byPlatform: Record<ViralPlatform, number>;
  requested: number;
  requestedByPlatform: Record<ViralPlatform, number>;
  copies: number;
  /** 按要求条数 × 每稿份数的预计产出份数（条数 ≠ 份数）。 */
  estimatedOutputs: number;
  plannedOutputs: number;
  shortfall: number;
  shortfallByPlatform: Record<ViralPlatform, number>;
}

export interface ViralTopicPlanInputs {
  inputFingerprint: string;
  libraryId: string | null;
  libraryRevision: number;
  summaryVersion: string | null;
  summaryFingerprint: string | null;
  requirementsFingerprint: string | null;
  materialRevision: number;
  materialScopeFingerprint: string | null;
  comparisonFingerprint: string | null;
  comparisonMode: ViralSellingPointComparisonMode;
  comparisonStatus: 'complete' | 'pending';
  checkedFactIds: string[];
  primaryFactIds?: string[];
  checkedFactsAllCount: number;
  excludedFacts: Array<{ factId: string; title: string; reason: string }>;
  checksFingerprint: string;
  eligibleMaterialCountByPlatform: Record<ViralPlatform, number>;
  eligibleMaterialCodesByPlatform: Record<ViralPlatform, string[]>;
}

export interface ViralTopicPlanAudienceView extends ViralTopicAudienceRecord {
  sourceLabel: string;
  hypothesisLabel: string;
  assigned: boolean;
}

export interface ViralTopicPlanItemView extends ViralTopicPlanItem {
  fresh: boolean;
  stale: boolean;
  staleReasons: string[];
  sourceLabel: string;
  audienceSourceLabel: string;
  evidenceStatusLabel: string;
  voiceModeLabel: string;
}

export interface ViralTopicPlanItemDetail {
  version: typeof VIRAL_TOPIC_PLAN_VERSION;
  projectId: string;
  batchId: string;
  revision: number;
  plan: ViralTopicPlanItemView;
}

export interface ViralTopicSuggestionRunView extends ViralTopicSuggestionRun {
  effectiveState: 'running' | 'completed' | 'failed' | 'cancelled';
  interrupted: boolean;
  recoverable: boolean;
  stale: boolean;
  staleReasons: string[];
  message: string | null;
}

export interface ViralTopicPlanView {
  version: typeof VIRAL_TOPIC_PLAN_VERSION;
  projectId: string;
  batchId: string;
  revision: number;
  editable: boolean;
  readOnlyReason: string | null;
  settings: ViralTopicPlanSettings;
  defaults: {
    platformCounts: Record<ViralPlatform, number>;
    durations: Record<ViralPlatform, number>;
    copies: number;
    voiceMode: ViralTopicVoiceMode;
    audienceMode: 'auto';
  };
  inputs: ViralTopicPlanInputs;
  audienceMode: ViralTopicAudienceMode;
  assignedAudienceIds: string[];
  audiences: {
    ai: ViralTopicPlanAudienceView[];
    custom: ViralTopicPlanAudienceView[];
    all: ViralTopicPlanAudienceView[];
    assigned: ViralTopicPlanAudienceView[];
  };
  plans: ViralTopicPlanItemView[];
  counts: ViralTopicPlanCounts;
  gaps: ViralTopicPlanGap[];
  readiness: {
    canGenerate: boolean;
    blockingReasons: string[];
    messages: string[];
  };
  suggestionRun: ViralTopicSuggestionRunView | null;
  suggestionStale: boolean;
  suggestionStaleReasons: string[];
  templatesByPlatform: Record<ViralPlatform, Array<{
    entryId: string; scriptCode: string; name: string; title: string; category: string; subCategory: string;
    platform: ViralPlatform | null;
  }>>;
  labels: {
    voiceMode: Readonly<Record<ViralTopicVoiceMode, string>>;
    planSource: Readonly<Record<ViralTopicPlanSource, string>>;
    audienceSource: Readonly<Record<ViralTopicPlanAudienceSource, string>>;
    evidenceStatus: Readonly<Record<ViralTopicEvidenceStatus, string>>;
  };
}

export interface ViralTopicPlanImpact {
  changed: string[];
  affectedPlanIds: string[];
  stalePlanIds: string[];
  notes: string[];
}

export interface ViralTopicPlanWriteSnapshot {
  version: typeof VIRAL_TOPIC_PLAN_VERSION;
  projectId: string;
  batchId: string;
  revision: number;
  frozen: true;
  plan: ViralTopicPlanItemView;
  facts: ViralTopicPlanFactBasis[];
  footage: ViralTopicPlanFootageBasis[];
  candidates: ViralTopicPlanCandidate[];
  platform: ViralPlatform;
  template: ViralTopicPlanTemplateSnapshot;
  voiceMode: ViralTopicVoiceMode;
  voiceModeLabel: string;
  audience: ViralTopicPlanAudienceSnapshot;
  copies: number;
  settings: ViralTopicPlanSettings;
  stale: boolean;
  staleReasons: string[];
}

export interface GenerateViralTopicSuggestionsInput {
  expectedRevision: number;
  replaceUnlocked?: boolean;
  /** 显式重试/补齐：跳过相同输入的完成缓存，仍不绕过运行中/过期/确认语义。 */
  retry?: boolean;
}

export interface ViralTopicSuggestionOutcome {
  view: ViralTopicPlanView;
  run: ViralTopicSuggestionRunView | null;
  reused: boolean;
  stale: boolean;
  started: boolean;
  message: string | null;
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function nowIso(): string {
  return new Date().toISOString();
}

function unique<T>(values: readonly T[]): T[] {
  return Array.from(new Set(values));
}

function emptyPlatformRecord<T>(value: T): Record<ViralPlatform, T> {
  return Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, value])) as Record<ViralPlatform, T>;
}

function assertExpectedRevision(value: unknown): number {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new BatchDomainError('invalid_input', '缺少有效的选题计划修订号');
  }
  return revision;
}

function topicTableExists(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get());
}

/** 表结构由集中的 `ensureBatchSchemaReady` / `ensureLiveMixcutV1Compat` 负责；这里只做 fail-closed 守卫。 */
function assertTopicPlanTable(db: Database.Database): void {
  if (!topicTableExists(db)) {
    throw new BatchDomainError('conflict', '选题计划存储尚未初始化：请重新打开批次并完成数据库结构校验后再试');
  }
}

function assertProject(db: Database.Database, projectId: string): void {
  const row = db.prepare('SELECT id FROM live_mixcut_projects WHERE id=?').get(projectId) as { id: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '任务不存在');
}

interface TopicPlanRow {
  projectId: string; batchId: string; revision: number; documentJson: string; createdAt: string; updatedAt: string;
}

function readTopicRow(db: Database.Database, projectId: string, batchId: string): TopicPlanRow | null {
  if (!topicTableExists(db)) return null;
  const row = db.prepare('SELECT * FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?')
    .get(projectId, batchId) as TopicPlanRow | undefined;
  return row ?? null;
}

function parseDocument(raw: string, fallbackNow: string): ViralTopicPlanDocument {
  let parsed: Partial<ViralTopicPlanDocument> | null = null;
  try { parsed = JSON.parse(raw) as Partial<ViralTopicPlanDocument>; } catch { parsed = null; }
  if (!parsed || parsed.version !== VIRAL_TOPIC_PLAN_DOCUMENT_VERSION) {
    return {
      version: VIRAL_TOPIC_PLAN_DOCUMENT_VERSION, createdAt: fallbackNow, updatedAt: fallbackNow,
      settings: defaultViralTopicPlanSettings(), audiences: [], plans: [], suggestionRun: null, suggestionCache: [],
    };
  }
  let settings = defaultViralTopicPlanSettings();
  try { settings = mergeViralTopicPlanSettings(settings, (parsed.settings as unknown as Record<string, unknown>) ?? {}); } catch { /* keep defaults */ }
  return {
    version: VIRAL_TOPIC_PLAN_DOCUMENT_VERSION,
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : fallbackNow,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallbackNow,
    settings,
    audiences: Array.isArray(parsed.audiences) ? parsed.audiences : [],
    plans: Array.isArray(parsed.plans) ? parsed.plans : [],
    suggestionRun: parsed.suggestionRun ?? null,
    suggestionCache: Array.isArray(parsed.suggestionCache) ? parsed.suggestionCache : [],
  };
}

function loadDocument(db: Database.Database, projectId: string, batchId: string, now: string):
  { doc: ViralTopicPlanDocument; revision: number; row: TopicPlanRow | null } {
  const sharedVoiceMode = readSharedBatchVoiceMode(db, projectId, batchId);
  const planningMode: ViralTopicVoiceMode = sharedVoiceMode === 'narration' ? 'narration' : 'mixed';
  const row = readTopicRow(db, projectId, batchId);
  if (!row) return { doc: { version: VIRAL_TOPIC_PLAN_DOCUMENT_VERSION, createdAt: now, updatedAt: now,
    settings: { ...defaultViralTopicPlanSettings(), voiceMode: planningMode }, audiences: [], plans: [], suggestionRun: null, suggestionCache: [] }, revision: 0, row: null };
  const doc = parseDocument(row.documentJson, row.createdAt);
  // 工单 11：声音方式与生成设置共用批次当前值。旧数据只有一侧保存过时，以较新的一侧为准。
  doc.settings = { ...doc.settings, voiceMode: planningMode };
  return { doc, revision: row.revision, row };
}

function writeDocument(db: Database.Database, projectId: string, batchId: string, row: TopicPlanRow | null,
  doc: ViralTopicPlanDocument, nextRevision: number, now: string): void {
  assertTopicPlanTable(db);
  if (row) {
    const result = db.prepare(`UPDATE live_mixcut_viral_topic_plans SET revision=?, documentJson=?, updatedAt=?
      WHERE projectId=? AND batchId=? AND revision=?`).run(nextRevision, JSON.stringify(doc), now, projectId, batchId, row.revision);
    if (result.changes !== 1) throw new BatchDomainError('conflict', '选题计划已更新，请刷新后重试');
    return;
  }
  db.prepare(`INSERT INTO live_mixcut_viral_topic_plans (projectId,batchId,revision,documentJson,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?)`).run(projectId, batchId, nextRevision, JSON.stringify(doc), doc.createdAt || now, now);
}

function assertEditable(db: Database.Database, projectId: string, batchId: string): boolean {
  assertProject(db, projectId);
  const editing = readFormulaInputEditing(db, projectId, batchId);
  if (!editing.editable) {
    throw new BatchDomainError('conflict', '当前批次输入已冻结/只读，不能修改选题计划；请先建立新的输入版本');
  }
  return editing.editable;
}

function readEditable(db: Database.Database, projectId: string, batchId: string): { editable: boolean; readOnlyReason: string | null } {
  assertProject(db, projectId);
  const editing = readFormulaInputEditing(db, projectId, batchId);
  return editing.editable ? { editable: true, readOnlyReason: null }
    : { editable: false, readOnlyReason: '当前批次输入已冻结/只读，不能修改选题计划；仍可查看已保存的选题与依据' };
}

// ---------------------------------------------------------------------------
// 上下文：当前卖点库/勾选/适用型号、确定性对照、素材与模板
// ---------------------------------------------------------------------------

interface TopicPlanContext {
  pointsView: ViralSellingPointsView;
  library: ViralSellingPointLibraryView | null;
  summary: ViralSellingPointSummary | null;
  evidence: ViralCopyEvidenceView;
  comparison: ViralSellingPointComparisonView;
  evidenceByPlatform: Record<ViralPlatform, ViralCopyEvidenceView>;
  checkedFacts: ViralTopicPlanFactBasis[];
  checkedFactsAll: ViralTopicPlanFactBasis[];
  factById: Map<string, ViralTopicPlanFactBasis>;
  checkedFactIds: Set<string>;
  checkedFactsAllIds: Set<string>;
  excludedFacts: Array<{ factId: string; title: string; reason: string }>;
  eligibleMaterialCountByPlatform: Record<ViralPlatform, number>;
  eligibleMaterialCodesByPlatform: Record<ViralPlatform, string[]>;
  templates: ViralTemplateEntryView[];
  templatesByPlatform: Record<ViralPlatform, ViralTemplateEntryView[]>;
  productName: string;
  productModelNames: string[];
  checksFingerprint: string;
  evidenceFingerprint: string;
  summaryFingerprint: string | null;
  requirementsFingerprint: string | null;
  materialScopeFingerprint: string | null;
}

const MODEL_CODE_SOURCE = '[A-Za-z]{1,8}[-_]?\\d{1,8}[A-Za-z0-9-]*';
const GENERIC_STYLE_WORDS = new Set(['通用', '标准', '基础', '普通', '常规', '所有', '全部', '全', '均', '这款', '本款', '同款', '系列', '款式', '型号', '规格', '版本', '颜色']);

function isPlaceholderProductName(name: string): boolean {
  const normalized = normalizeViralTopicText(name);
  if (!normalized || normalized.length < 2) return true;
  return ['测试产品', '测试任务', '测试', '产品', '商品', '未命名', '实拍混剪', 'test', 'sample', 'demo'].includes(normalized);
}

function styleTokensOfLimit(text: string): string[] {
  const cleaned = text.normalize('NFKC')
    .replace(/仅适用于|只适用于|适用于|仅限|仅限于|适用|限定|可选|以及|或者/g, ' ')
    .replace(/[和与及、,，/;；的为是或]/g, ' ');
  return unique(cleaned.split(/\s+/).map(token => normalizeViralTopicText(token).replace(/款$/u, ''))
    .filter(token => token.length >= 2 && !GENERIC_STYLE_WORDS.has(token)));
}

function factApplicability(fact: ViralTopicPlanFactBasis, productName: string): { applicable: boolean; reason?: string } {
  const modelLimits = fact.limits.filter(limit => limit.kind === 'model').map(limit => limit.text.trim()).filter(Boolean);
  if (!modelLimits.length) return { applicable: true };
  if (isPlaceholderProductName(productName)) return { applicable: true };
  const normalizedProduct = normalizeViralTopicText(productName);
  const productCodes = new Set((productName.match(new RegExp(MODEL_CODE_SOURCE, 'g')) ?? []).map(code => normalizeViralTopicText(code)));
  let codeLimits = 0; let codeMatched = false;
  let styleLimits = 0; let styleMatched = false;
  for (const limit of modelLimits) {
    const codes = [...limit.matchAll(new RegExp(MODEL_CODE_SOURCE, 'g'))].map(match => normalizeViralTopicText(match[0])).filter(Boolean);
    if (codes.length) {
      codeLimits += 1;
      if (codes.some(code => productCodes.has(code))) codeMatched = true;
      continue;
    }
    const tokens = styleTokensOfLimit(limit);
    if (tokens.length) {
      styleLimits += 1;
      if (tokens.some(token => normalizedProduct.includes(token))) styleMatched = true;
    }
  }
  if (codeLimits > 0 && productCodes.size > 0 && !codeMatched) {
    return { applicable: false, reason: `适用型号限定「${modelLimits.join('；')}」与当前任务型号「${productName}」不符，已从选题依据中排除` };
  }
  if (codeLimits === 0 && styleLimits > 0 && !styleMatched) {
    return { applicable: false, reason: `适用款式限定「${modelLimits.join('；')}」与当前任务「${productName}」不符，已从选题依据中排除` };
  }
  return { applicable: true };
}

function collectTopicContext(db: Database.Database, projectId: string, batchId: string): TopicPlanContext {
  const pointsView = readSellingPointsView(db, projectId);
  const library = pointsView.library ?? null;
  const summary = pointsView.summary ?? null;
  const evidence = readViralCopyEvidence(db, projectId, batchId);
  const comparison = evidence.comparison;
  const projectRow = db.prepare('SELECT productName FROM live_mixcut_projects WHERE id=?').get(projectId) as { productName: string } | undefined;
  const pageProducts = (library?.report?.pages ?? []).map(page => page.productName).filter(Boolean);
  const productName = String(projectRow?.productName ?? '').trim() || pageProducts[0] || '';
  const productModelNames = unique([productName, ...pageProducts].map(name => String(name).trim()).filter(Boolean));

  const checkedFactsAll: ViralTopicPlanFactBasis[] = [];
  const checkedFacts: ViralTopicPlanFactBasis[] = [];
  const excludedFacts: Array<{ factId: string; title: string; reason: string }> = [];
  for (const point of evidence.facts) {
    const basis = viralTopicFactBasisOf(point, library?.id ?? null, library?.revision ?? 0);
    checkedFactsAll.push(basis);
    const applicable = factApplicability(basis, productName);
    if (applicable.applicable) checkedFacts.push(basis);
    else excludedFacts.push({ factId: basis.factId, title: basis.title, reason: applicable.reason ?? '不适用当前款式/型号' });
  }
  const factById = new Map(checkedFacts.map(fact => [fact.factId, fact]));
  const checkedFactIds = new Set(checkedFacts.map(fact => fact.factId));
  const checkedFactsAllIds = new Set(checkedFactsAll.map(fact => fact.factId));

  const evidenceByPlatform = emptyPlatformRecord<ViralCopyEvidenceView | null>(null) as unknown as Record<ViralPlatform, ViralCopyEvidenceView>;
  const eligibleMaterialCountByPlatform = emptyPlatformRecord(0);
  const eligibleMaterialCodesByPlatform = emptyPlatformRecord<string[]>([]);
  for (const platform of VIRAL_PLATFORMS) {
    evidenceByPlatform[platform] = readViralCopyEvidence(db, projectId, batchId, { platform });
    const catalog = readViralMaterialCatalog(db, projectId, batchId, { platform });
    eligibleMaterialCountByPlatform[platform] = catalog.items.length;
    eligibleMaterialCodesByPlatform[platform] = catalog.items.map(item => item.logicalCode);
  }

  const templates = listViralTemplateEntries(db, { status: 'usable', disabled: 'enabled', pageSize: 200 }).entries;
  const templatesByPlatform = emptyPlatformRecord<ViralTemplateEntryView[]>([]);
  for (const platform of VIRAL_PLATFORMS) {
    templatesByPlatform[platform] = templates.filter(entry => entry.platform === null || entry.platform === platform);
  }

  const checksFingerprint = sha256(checkedFacts.map(fact => ({
    factId: fact.factId, title: fact.title, factText: fact.factText, evidenceQuote: fact.evidenceQuote,
    detail: fact.detail, limits: fact.limits, applicableModels: fact.applicableModels,
  })).sort((left, right) => left.factId.localeCompare(right.factId)));
  const summaryFingerprint = comparison.summaryFingerprint ?? null;
  const requirementsFingerprint = comparison.requirementsFingerprint ?? null;
  const materialScopeFingerprint = comparison.materialScopeFingerprint ?? null;
  const evidenceFingerprint = sha256({
    version: VIRAL_TOPIC_PLAN_VERSION, projectId, batchId,
    libraryId: library?.id ?? null, libraryRevision: library?.revision ?? 0,
    summaryVersion: summary?.version ?? null, summaryFingerprint, requirementsFingerprint,
    materialRevision: evidence.materialRevision, materialScopeFingerprint,
    comparisonFingerprint: comparison.comparisonFingerprint ?? null,
    checksFingerprint,
    checkedFactIds: checkedFacts.map(fact => fact.factId).sort(),
    excludedFactIds: excludedFacts.map(fact => fact.factId).sort(),
  });

  return {
    pointsView, library, summary, evidence, comparison, evidenceByPlatform,
    checkedFacts, checkedFactsAll, factById, checkedFactIds, checkedFactsAllIds, excludedFacts,
    eligibleMaterialCountByPlatform, eligibleMaterialCodesByPlatform,
    templates, templatesByPlatform, productName, productModelNames,
    checksFingerprint, evidenceFingerprint, summaryFingerprint, requirementsFingerprint, materialScopeFingerprint,
  };
}

// ---------------------------------------------------------------------------
// 画面依据：把 04 的确定性对照折成按事实可追溯的候选/待核对/落选/待对照
// ---------------------------------------------------------------------------

function basisFromAssessment(factId: string, factTitle: string, theme: ViralSellingPointComparisonView['themes'][number],
  requirement: ViralSellingPointComparisonView['themes'][number]['requirements'][number],
  item: ViralSellingPointEvidenceAssessmentItem, outcome: 'candidate' | 'review' | 'rejected',
  comparisonStatus: 'complete' | 'pending'): ViralTopicPlanFootageBasis {
  const material = item.material;
  return {
    factId, factTitle, themeId: theme.themeId, themeTitle: theme.title, themeKind: theme.kind,
    requirementId: requirement.requirementId, requirementText: requirement.text,
    status: outcome, outcome,
    materialCode: material.logicalCode, assetId: material.assetId, contentFingerprint: material.contentFingerprint,
    bindingId: material.bindingId, fileName: material.fileName, sourceName: material.sourceName,
    sourcePath: material.sourcePath, sourceKind: material.sourceKind, sourceHealth: material.sourceHealth,
    sourceAvailable: material.available && !material.excluded,
    platforms: [...material.platforms],
    usableInUs: material.usableInUs, usableOutUs: material.usableOutUs,
    usableRangeOrigin: material.usableRangeOrigin, rangeStatus: material.rangeStatus,
    evidenceVersion: item.evidenceVersion, evidenceBindingKey: item.evidenceBindingKey, evidenceMethod: item.evidenceMethod,
    evidenceStatus: item.evidenceStatus, statusAfterRecheck: item.status,
    evidenceFrames: [...item.evidenceFrames], evidenceTimesUs: [...item.evidenceTimesUs],
    usableEvidenceFrames: [...item.usableEvidenceFrames], usableEvidenceTimesUs: [...item.usableEvidenceTimesUs],
    subject: item.subject, part: item.part, direction: item.direction, observedAction: item.observedAction,
    result: item.result, reasons: [...item.reasons], uncertainReasons: [...item.uncertainReasons],
    supportReasons: [...item.supportReasons], opposeReasons: [...item.opposeReasons], comparisonStatus,
  };
}

function basisSummary(factId: string, factTitle: string, theme: ViralSellingPointComparisonView['themes'][number],
  requirement: ViralSellingPointComparisonView['themes'][number]['requirements'][number] | null,
  status: ViralTopicPlanFootageBasis['status'], comparisonStatus: 'complete' | 'pending', reasons: readonly string[]): ViralTopicPlanFootageBasis {
  return {
    factId, factTitle, themeId: theme.themeId, themeTitle: theme.title, themeKind: theme.kind,
    requirementId: requirement?.requirementId ?? null, requirementText: requirement?.text ?? null,
    status, outcome: null, materialCode: null, assetId: null, contentFingerprint: null, bindingId: null,
    fileName: null, sourceName: null, sourcePath: null, sourceKind: null, sourceHealth: null, sourceAvailable: null,
    platforms: [], usableInUs: null, usableOutUs: null, usableRangeOrigin: null, rangeStatus: null,
    evidenceVersion: null, evidenceBindingKey: null, evidenceMethod: null, evidenceStatus: null, statusAfterRecheck: null,
    evidenceFrames: [], evidenceTimesUs: [], usableEvidenceFrames: [], usableEvidenceTimesUs: [],
    subject: null, part: null, direction: null, observedAction: null, result: null,
    reasons: [...reasons], uncertainReasons: [], supportReasons: [], opposeReasons: [], comparisonStatus,
  };
}

function basisUnmapped(factId: string, factTitle: string, comparisonStatus: 'complete' | 'pending', reason: string): ViralTopicPlanFootageBasis {
  return {
    factId, factTitle, themeId: null, themeTitle: null, themeKind: null, requirementId: null, requirementText: null,
    status: 'unmapped', outcome: null, materialCode: null, assetId: null, contentFingerprint: null, bindingId: null,
    fileName: null, sourceName: null, sourcePath: null, sourceKind: null, sourceHealth: null, sourceAvailable: null,
    platforms: [], usableInUs: null, usableOutUs: null, usableRangeOrigin: null, rangeStatus: null,
    evidenceVersion: null, evidenceBindingKey: null, evidenceMethod: null, evidenceStatus: null, statusAfterRecheck: null,
    evidenceFrames: [], evidenceTimesUs: [], usableEvidenceFrames: [], usableEvidenceTimesUs: [],
    subject: null, part: null, direction: null, observedAction: null, result: null,
    reasons: [reason], uncertainReasons: [], supportReasons: [], opposeReasons: [], comparisonStatus,
  };
}

function footageBasisForFacts(factIds: readonly string[], platform: ViralPlatform, ctx: TopicPlanContext): ViralTopicPlanFootageBasis[] {
  const out: ViralTopicPlanFootageBasis[] = [];
  const evidence = ctx.evidenceByPlatform[platform];
  const comparison = evidence?.comparison;
  const comparisonStatus: 'complete' | 'pending' = comparison?.status === 'complete' ? 'complete' : 'pending';
  for (const factId of factIds) {
    const fact = ctx.factById.get(factId);
    const factTitle = fact?.title ?? '';
    if (!comparison) {
      out.push(basisUnmapped(factId, factTitle, comparisonStatus, '暂无当前平台的卖点对照结果'));
      continue;
    }
    const themes = comparison.themes.filter(theme => theme.factIds.includes(factId)
      || theme.requirements.some(requirement => requirement.factIds.includes(factId)));
    if (!themes.length) {
      const reason = comparison.mode === 'legacy'
        ? '旧版卖点库没有归纳摘要/可见要求，无法生成确定性候选；仅可做文字策划'
        : comparison.mode === 'no_library'
          ? '还没有可用卖点库版本，无法生成候选'
          : comparison.mode === 'info_only'
            ? '当前卖点库只有资料类主题，没有可见画面要求；仅可做文字策划'
            : '这条事实所属主题因同组还有未勾选事实不进入对照，候选画面需人工核对或补拍';
      out.push(basisUnmapped(factId, factTitle, comparisonStatus, reason));
      continue;
    }
    for (const theme of themes) {
      if (theme.kind === 'info_only') {
        out.push(basisSummary(factId, factTitle, theme, null, 'info_only', comparisonStatus,
          theme.reasons.length ? theme.reasons : ['仅资料：只能文字说明，不能配演示画面']));
        continue;
      }
      if (comparison.status === 'pending' || theme.status === 'pending') {
        out.push(basisSummary(factId, factTitle, theme, null, 'pending', comparisonStatus,
          unique([...comparison.pendingReasons, ...theme.reasons]).slice(0, 6)));
        continue;
      }
      const relevantRequirements = theme.requirements.filter(requirement => requirement.factIds.length
        ? requirement.factIds.includes(factId) : theme.factIds.includes(factId));
      if (!relevantRequirements.length) {
        out.push(basisSummary(factId, factTitle, theme, null, 'unmapped', comparisonStatus,
          ['事实没有对应的可见画面要求，仅作文字依据']));
        continue;
      }
      for (const requirement of relevantRequirements) {
        for (const item of requirement.candidates) {
          out.push(basisFromAssessment(factId, factTitle, theme, requirement, item, 'candidate', comparisonStatus));
        }
        for (const item of requirement.reviewCandidates) {
          out.push(basisFromAssessment(factId, factTitle, theme, requirement, item, 'review', comparisonStatus));
        }
        for (const item of requirement.rejected) {
          out.push(basisFromAssessment(factId, factTitle, theme, requirement, item, 'rejected', comparisonStatus));
        }
        if (requirement.status === 'missing') {
          out.push(basisSummary(factId, factTitle, theme, requirement, 'missing', comparisonStatus,
            requirement.reasons.length ? requirement.reasons : ['当前批次没有找到满足该要求的可用画面']));
        }
        if (requirement.status === 'pending') {
          out.push(basisSummary(factId, factTitle, theme, requirement, 'pending', comparisonStatus,
            requirement.reasons.length ? requirement.reasons : ['待对照']));
        }
      }
    }
  }
  return out;
}

function candidatesFromBasis(basis: readonly ViralTopicPlanFootageBasis[]): ViralTopicPlanCandidate[] {
  const result: ViralTopicPlanCandidate[] = [];
  const seen = new Set<string>();
  for (const item of basis) {
    if (item.status !== 'candidate' || !item.materialCode || !item.assetId || !item.contentFingerprint
      || !item.bindingId || item.fileName === null || item.sourcePath === null || item.sourceHealth === null) continue;
    const key = `${item.factId}|${item.requirementId ?? ''}|${item.materialCode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      factId: item.factId, themeId: item.themeId ?? '', requirementId: item.requirementId ?? '',
      requirementText: item.requirementText ?? '', materialCode: item.materialCode, assetId: item.assetId,
      contentFingerprint: item.contentFingerprint, bindingId: item.bindingId, fileName: item.fileName,
      sourceName: item.sourceName ?? item.fileName, sourcePath: item.sourcePath, sourceKind: item.sourceKind,
      sourceHealth: item.sourceHealth, sourceAvailable: item.sourceAvailable === true,
      usableInUs: item.usableInUs, usableOutUs: item.usableOutUs, usableRangeOrigin: item.usableRangeOrigin,
      rangeStatus: item.rangeStatus, platforms: [...item.platforms], evidenceVersion: item.evidenceVersion ?? '',
      evidenceBindingKey: item.evidenceBindingKey ?? '', evidenceMethod: item.evidenceMethod ?? '',
      evidenceFrames: [...item.evidenceFrames], evidenceTimesUs: [...item.evidenceTimesUs],
      usableEvidenceFrames: [...item.usableEvidenceFrames], usableEvidenceTimesUs: [...item.usableEvidenceTimesUs],
      subject: item.subject, part: item.part, direction: item.direction, observedAction: item.observedAction,
      result: item.result, reasons: [...item.reasons], supportReasons: [...item.supportReasons],
    });
  }
  return result;
}

function promptFootageForFact(factId: string, platform: ViralPlatform, ctx: TopicPlanContext): ViralTopicPromptPlatformFact {
  const basis = footageBasisForFacts([factId], platform, ctx);
  const candidates = candidatesFromBasis(basis);
  const status = candidates.length ? 'candidate'
    : basis.some(item => item.status === 'review') ? 'review'
      : basis.some(item => item.status === 'pending') ? 'pending'
        : basis.some(item => item.status === 'missing') ? 'missing'
          : basis.some(item => item.status === 'info_only') ? 'info_only' : 'unmapped';
  return {
    status,
    candidates: candidates.slice(0, 12).map(candidate => ({
      materialCode: candidate.materialCode, requirementId: candidate.requirementId,
      requirementText: candidate.requirementText, observedAction: candidate.observedAction,
      direction: candidate.direction, result: candidate.result,
      usableInUs: candidate.usableInUs, usableOutUs: candidate.usableOutUs,
      uncertainReasons: [],
    })),
    pendingReasons: unique([...basis.flatMap(item => item.reasons), ...basis.flatMap(item => item.uncertainReasons)]).slice(0, 8),
    reasons: unique(basis.flatMap(item => item.reasons)).slice(0, 8),
  };
}

// ---------------------------------------------------------------------------
// 候选/依据/新鲜度与缺口
// ---------------------------------------------------------------------------

interface EvidenceForFacts {
  facts: ViralTopicPlanFactBasis[];
  footage: ViralTopicPlanFootageBasis[];
  candidates: ViralTopicPlanCandidate[];
  evidenceStatus: ViralTopicEvidenceStatus;
  uncertainties: string[];
  boundary: ViralTopicPlanItem['boundary'];
}

function evidenceForFacts(factIds: readonly string[], platform: ViralPlatform, ctx: TopicPlanContext): EvidenceForFacts {
  const facts = factIds.map(id => ctx.factById.get(id)).filter((fact): fact is ViralTopicPlanFactBasis => Boolean(fact));
  const footage = footageBasisForFacts(factIds, platform, ctx);
  const candidates = candidatesFromBasis(footage);
  const hasCandidate = candidates.length > 0;
  const hasReview = footage.some(item => item.status === 'review');
  const hasPending = footage.some(item => item.status === 'pending');
  const hasMissing = footage.some(item => item.status === 'missing');
  const hasInfoOnly = footage.some(item => item.status === 'info_only');
  const hasUnmapped = footage.some(item => item.status === 'unmapped');
  let evidenceStatus: ViralTopicEvidenceStatus;
  if (hasCandidate) evidenceStatus = 'available';
  else if (hasPending) evidenceStatus = 'pending';
  else if (hasReview) evidenceStatus = 'uncertain';
  else if (hasMissing) evidenceStatus = 'unavailable';
  else if (hasInfoOnly || hasUnmapped) evidenceStatus = 'text_only';
  else evidenceStatus = 'text_only';
  const uncertainties: string[] = [];
  for (const item of footage) {
    if (item.status === 'review') {
      uncertainties.push(`待核对画面「${item.themeTitle ?? ''}${item.requirementText ? ` · ${item.requirementText}` : ''}」${item.requirementText ? '' : ''}：${item.uncertainReasons.concat(item.reasons).slice(0, 2).join('；') || '证据不足'}（候选 ${item.materialCode ?? '未知'} 须人工核对，不能当已验证演示）`);
    } else if (item.status === 'pending') {
      uncertainties.push(`待对照：${item.reasons.slice(0, 2).join('；') || '当前还没有该卖点版本的完整定向画面证据'}`);
    } else if (item.status === 'missing') {
      uncertainties.push(`缺镜：${item.themeTitle ?? '主题'}${item.requirementText ? ` · ${item.requirementText}` : ''} 当前批次没有找到合适画面，需补拍或改题`);
    } else if (item.status === 'info_only') {
      uncertainties.push(`仅资料：${item.themeTitle ?? '该主题'}只能文字说明，不能配演示画面`);
    } else if (item.status === 'unmapped') {
      uncertainties.push(item.reasons[0] ?? '没有确定性候选画面依据');
    }
  }
  const deduped = unique(uncertainties);
  const canClaimDemo = hasCandidate;
  const needsShoot = !hasCandidate && (hasMissing || hasReview);
  let textOnlyNote: string | null = null;
  if (!hasCandidate) {
    textOnlyNote = hasPending
      ? '当前画面依据待对照：可先写仅文字选题，待对照完成后再核对候选镜头'
      : hasReview
        ? '候选画面对应点待核对，不能写成已实拍演示；可先做文字说明或核实候选后再写'
        : hasMissing
          ? '该主卖点在当前平台缺镜：可改为仅文字说明、补拍或换题'
          : hasInfoOnly || hasUnmapped
            ? '只有文字/资料依据：可写文字说明，不能配演示画面'
            : '暂无可用画面依据：仅可做文字说明或补拍';
  }
  return {
    facts, footage, candidates, evidenceStatus, uncertainties: deduped, boundary: {
      canClaimDemo, needsShoot, textOnlyNote,
      note: hasCandidate
        ? (hasReview ? '已有已验证候选，但另有待核对项；只把候选对应的画面写成实拍依据' : '有已验证候选画面；只能按候选要求的方向/对象描述')
        : (textOnlyNote ?? '仅文字依据'),
    },
  };
}

function planAudienceSnapshotOf(record: ViralTopicAudienceRecord, source: ViralTopicPlanAudienceSource): ViralTopicPlanAudienceSnapshot {
  return {
    id: record.id, name: record.name, origin: record.source,
    source, isHypothesis: true,
    hypothesisNote: record.source === 'custom' ? VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE : VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE,
    scene: record.scene, painPoint: record.painPoint, buyerQuestion: record.buyerQuestion, angle: record.angle,
    reasoning: record.reasoning, uncertainties: [...record.uncertainties], profileUpdatedAt: record.updatedAt,
  };
}

function audienceSourceFor(record: ViralTopicAudienceRecord, settings: ViralTopicPlanSettings,
  explicit: 'auto' | 'assigned' | 'manual' = 'auto'): ViralTopicPlanAudienceSource {
  if (record.source === 'custom') return 'custom';
  if (explicit === 'manual' || explicit === 'assigned' || settings.audienceMode === 'assigned') return 'operator_assigned';
  return 'ai_auto';
}

// ---------------------------------------------------------------------------
// 生成/编辑共用：从草稿构建计划条目（确定性校验在调用前完成基础部分）
// ---------------------------------------------------------------------------

interface BuildTopicPlanInput {
  draft: ViralTopicSuggestionDraft;
  ctx: TopicPlanContext;
  settings: ViralTopicPlanSettings;
  platform: ViralPlatform;
  template: ViralTopicPlanTemplateSnapshot;
  voiceMode: ViralTopicVoiceMode;
  audience: ViralTopicPlanAudienceSnapshot;
  source: ViralTopicPlanSource;
  editedByOperator: boolean;
  locked: boolean;
  generation: ViralTopicPlanItem['generation'];
  id?: string;
  now: string;
  createdAt?: string;
}

function buildTopicPlanItem(input: BuildTopicPlanInput): ViralTopicPlanItem {
  const { draft, ctx, platform } = input;
  const selectedFactIds = unique([draft.primaryPointId, ...draft.auxiliaryPointIds, ...draft.selectedFactIds]
    .filter(Boolean));
  const evidence = evidenceForFacts(selectedFactIds, platform, ctx);
  const allowedCandidateCodes = new Set(evidence.candidates.map(candidate => candidate.materialCode));
  let candidates = evidence.candidates;
  if (draft.candidateMaterialCodes.length) {
    const requested = new Set(draft.candidateMaterialCodes);
    const filtered = evidence.candidates.filter(candidate => requested.has(candidate.materialCode));
    candidates = filtered;
    const invalidCodes = draft.candidateMaterialCodes.filter(code => !allowedCandidateCodes.has(code));
    if (invalidCodes.length) {
      throw new BatchDomainError('conflict', `候选素材编号「${invalidCodes.join('、')}」不是当前平台/卖点的已验证候选`);
    }
  }
  const uncertainties = unique([...draft.uncertainties, ...evidence.uncertainties]);
  const evidenceStatus: ViralTopicEvidenceStatus = evidence.evidenceStatus;
  return {
    id: input.id ?? `tp_${randomUUID()}`,
    createdAt: input.createdAt ?? input.now,
    updatedAt: input.now,
    source: input.source,
    editedByOperator: input.editedByOperator,
    locked: input.locked,
    platform,
    template: input.template,
    voiceMode: input.voiceMode,
    audience: input.audience,
    scene: draft.scene.trim(),
    painPoint: draft.painPoint.trim(),
    buyerQuestion: draft.buyerQuestion.trim(),
    primaryPointId: draft.primaryPointId,
    auxiliaryPointIds: unique(draft.auxiliaryPointIds.filter(id => id && id !== draft.primaryPointId)),
    selectedFactIds,
    selectedFacts: evidence.facts,
    howProductSolves: draft.howProductSolves.trim(),
    benefit: draft.benefit.trim(),
    angle: draft.angle.trim(),
    footage: evidence.footage,
    candidates,
    evidenceStatus,
    uncertainties,
    boundary: evidence.boundary,
    snapshots: {
      libraryId: ctx.library?.id ?? null,
      libraryRevision: ctx.library?.revision ?? 0,
      summaryFingerprint: ctx.summaryFingerprint,
      requirementsFingerprint: ctx.requirementsFingerprint,
      materialRevision: ctx.evidence.materialRevision,
      materialScopeFingerprint: ctx.materialScopeFingerprint,
      inputFingerprint: ctx.evidenceFingerprint,
    },
    generation: input.generation,
  };
}

// ---------------------------------------------------------------------------
// 指纹
// ---------------------------------------------------------------------------

export function viralTopicSettingsFingerprint(settings: ViralTopicPlanSettings): string {
  const platformCounts = Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, settings.platformCounts[platform] ?? 0]));
  const durations = Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, settings.durations[platform] ?? VIRAL_DEFAULT_DURATIONS[platform]]));
  const templates = Object.fromEntries(VIRAL_PLATFORMS.flatMap(platform => {
    const ids = settings.templateEntryIdsByPlatform[platform];
    return ids?.length ? [[platform, [...ids]]] : [];
  }));
  return sha256({
    platformCounts, durations, copies: settings.copies, templateEntryIdsByPlatform: templates,
    voiceMode: settings.voiceMode, audienceMode: settings.audienceMode,
    assignedAudienceIds: [...settings.assignedAudienceIds],
  });
}

function audienceFingerprintOf(audiences: readonly ViralTopicAudienceRecord[], settings: ViralTopicPlanSettings): string {
  const byId = new Map(audiences.map(record => [record.id, record]));
  const assigned = settings.audienceMode === 'assigned'
    ? settings.assignedAudienceIds.map(id => byId.get(id)).filter((record): record is ViralTopicAudienceRecord => Boolean(record))
      .map(record => ({
        id: record.id, name: record.name, source: record.source, scene: record.scene, painPoint: record.painPoint,
        buyerQuestion: record.buyerQuestion, angle: record.angle, primaryPointId: record.primaryPointId,
        updatedAt: record.updatedAt,
      }))
    : [];
  return sha256({ audienceMode: settings.audienceMode, assigned });
}

function runInputFingerprint(ctx: TopicPlanContext, settings: ViralTopicPlanSettings,
  audiences: readonly ViralTopicAudienceRecord[], model: ViralTopicSuggestionModelIdentity | null, promptVersion: string,
  replaceUnlocked = false): string {
  return sha256({
    evidence: ctx.evidenceFingerprint,
    settings: viralTopicSettingsFingerprint(settings),
    audiences: audienceFingerprintOf(audiences, settings),
    model: model ? { id: model.id, name: model.name, model: model.model } : null,
    promptVersion,
    replaceUnlocked,
  });
}

function otherPlanSignature(plans: readonly ViralTopicPlanItem[], excludeRunId: string | null): string {
  const kept = plans.filter(plan => !(excludeRunId && plan.generation?.runId === excludeRunId && !plan.editedByOperator));
  return sha256(kept.map(plan => ({
    id: plan.id, platform: plan.platform, scene: plan.scene, painPoint: plan.painPoint,
    buyerQuestion: plan.buyerQuestion, angle: plan.angle, primaryPointId: plan.primaryPointId,
    audienceId: plan.audience.id, audienceName: plan.audience.name, locked: plan.locked,
    source: plan.source, editedByOperator: plan.editedByOperator, updatedAt: plan.updatedAt,
  })));
}

// ---------------------------------------------------------------------------
// 缺口、就绪与新鲜度
// ---------------------------------------------------------------------------

function computeGaps(ctx: TopicPlanContext, settings: ViralTopicPlanSettings, plans: readonly ViralTopicPlanItem[]): ViralTopicPlanGap[] {
  const gaps: ViralTopicPlanGap[] = [];
  const push = (gap: ViralTopicPlanGap) => { if (!gaps.some(existing => existing.code === gap.code && existing.message === gap.message)) gaps.push(gap); };
  if (!ctx.library) {
    push({
      code: 'no_selling_point_library', severity: 'blocking', recoverable: true,
      message: '当前任务还没有可用的卖点库版本：请先在「准备素材」导入详情页并提取卖点；或继续走导入脚本表/手动脚本路径（不依赖选题建议）',
    });
  } else if (!ctx.summary) {
    push({
      code: 'legacy_library_text_only', severity: 'info', recoverable: true,
      message: '当前卖点库版本是旧格式（没有归纳摘要与可见画面要求）：可生成文字选题，但没有确定性画面候选；需要画面对照时请重新提取/归纳卖点库',
    });
  }
  if (ctx.excludedFacts.length) {
    push({
      code: 'facts_excluded_by_model', severity: 'info', recoverable: true,
      message: `有 ${ctx.excludedFacts.length} 条已勾选事实因不适用当前款式/型号不进入选题依据：${ctx.excludedFacts.slice(0, 3).map(fact => `${fact.title}（${fact.reason}）`).join('；')}`,
    });
  }
  if (ctx.checkedFacts.length && !ctx.checkedFacts.some(fact => isPrimaryFact(ctx, fact.factId))) {
    push({ code: 'no_primary_fact', severity: 'blocking', recoverable: true,
      message: '仅资料不能独立立题，请至少勾选一项适用的核心卖点' });
  }
  const checkedCount = ctx.checkedFacts.filter(fact => fact.title.trim() || fact.factText.trim()).length;
  if (ctx.library && checkedCount === 0) {
    push({
      code: 'no_checked_facts', severity: 'blocking', recoverable: true,
      message: ctx.checkedFactsAll.length
        ? '已勾选的事实都不适用当前款式/型号或没有原文内容：请回卖点库勾选至少一条适用且可用的卖点事实'
        : '还没有已勾选且适用当前型号的卖点事实：请先在卖点库勾选至少一条可用事实',
    });
  }
  const requestedByPlatform = emptyPlatformRecord(0);
  let requestedTotal = 0;
  for (const platform of VIRAL_PLATFORMS) {
    const count = Math.max(0, Math.floor(Number(settings.platformCounts[platform]) || 0));
    requestedByPlatform[platform] = count;
    requestedTotal += count;
  }
  if (requestedTotal === 0) {
    push({
      code: 'no_platform_counts', severity: 'blocking', recoverable: true,
      message: '还没有选择平台或计划条数：请至少为一个平台设置 1 条以上计划条数（计划条数 ≠ 每条几份）',
    });
  }
  for (const platform of VIRAL_PLATFORMS) {
    if (requestedByPlatform[platform] <= 0) continue;
    const templates = allowedTemplatesForPlatform(platform, settings, ctx);
    if (!templates.length) {
      push({
        code: `no_templates:${platform}`, platform, severity: 'blocking', recoverable: true,
        message: `模板库没有可用于「${platform}」的可用且未停用模板：请先到模板设置导入可用爆文模板，或调整平台`,
      });
    }
    if (ctx.eligibleMaterialCountByPlatform[platform] === 0) {
      push({
        code: `no_materials:${platform}`, platform, severity: 'warning', recoverable: true,
        message: `「${platform}」当前没有可用实拍素材（已过滤废片、离线来源与平台限制）：可先做仅文字/补拍选题，或到准备素材补充该平台可用素材`,
      });
    }
  }
  if (settings.audienceMode === 'assigned' && settings.assignedAudienceIds.length === 0) {
    push({
      code: 'empty_assigned_audiences', severity: 'blocking', recoverable: true,
      message: '当前是指定人群模式，但没有选择任何人群：请选择至少一个已有人群/自定义人群，或切回「自动分配」；系统不会偷偷改回自动模式',
    });
  }
  const plansByPlatform = emptyPlatformRecord(0);
  for (const plan of plans) plansByPlatform[plan.platform] += 1;
  const shortfallByPlatform = emptyPlatformRecord(0);
  let shortfall = 0;
  for (const platform of VIRAL_PLATFORMS) {
    const missing = Math.max(0, requestedByPlatform[platform] - plansByPlatform[platform]);
    shortfallByPlatform[platform] = missing;
    shortfall += missing;
  }
  if (shortfall > 0) {
    const detail = VIRAL_PLATFORMS.filter(platform => shortfallByPlatform[platform] > 0)
      .map(platform => `${platform}还差 ${shortfallByPlatform[platform]} 条`).join('、');
    push({
      code: 'shortfall', severity: 'info', recoverable: true,
      message: `计划条数还差 ${shortfall} 条（${detail}）：可点「生成选题建议」补齐，或调整卖点/人群/条数后只写已就绪的 ${plans.length} 条`,
    });
  }
  for (const platform of VIRAL_PLATFORMS) {
    if (plansByPlatform[platform] > requestedByPlatform[platform]) {
      push({
        code: `over_plan:${platform}`, platform, severity: 'info', recoverable: true,
        message: `「${platform}」已有 ${plansByPlatform[platform]} 条选题，超过计划条数 ${requestedByPlatform[platform]} 条；多出的选题仍保留，可选择删除或调高计划条数`,
      });
    }
  }
  return gaps;
}

function allowedTemplatesForPlatform(platform: ViralPlatform, settings: ViralTopicPlanSettings, ctx: TopicPlanContext): ViralTemplateEntryView[] {
  const selected = settings.templateEntryIdsByPlatform[platform];
  const allowed = ctx.templatesByPlatform[platform];
  if (!selected?.length) return allowed;
  const byId = new Map(ctx.templates.map(entry => [entry.id, entry]));
  const picked: ViralTemplateEntryView[] = [];
  for (const id of selected) {
    const entry = byId.get(id);
    if (!entry) continue;
    if (entry.platform !== null && entry.platform !== platform) continue;
    picked.push(entry);
  }
  return picked.length ? picked : allowed;
}

function planStaleReasons(plan: ViralTopicPlanItem, ctx: TopicPlanContext, settings: ViralTopicPlanSettings,
  audiences: readonly ViralTopicAudienceRecord[], allPlans: readonly ViralTopicPlanItem[]): string[] {
  const reasons: string[] = [];
  const push = (reason: string) => { if (reason && !reasons.includes(reason)) reasons.push(reason); };
  if (plan.snapshots.libraryId !== (ctx.library?.id ?? null) || plan.snapshots.libraryRevision !== (ctx.library?.revision ?? 0)) {
    push(`卖点库版本已更新（原 v${plan.snapshots.libraryRevision}，当前 v${ctx.library?.revision ?? 0}）；原事实引用保留在快照中`);
  }
  if (ctx.checkedFactIds.has(plan.primaryPointId) && !isPrimaryFact(ctx, plan.primaryPointId)) {
    push('主卖点属于仅资料，不能独立立题，请改选核心卖点');
  }
  // 全批指纹只用来决定是否复核。勾选无关事实、其他平台改动不应阻止本条写稿。
  if (plan.snapshots.inputFingerprint !== ctx.evidenceFingerprint
    && plan.snapshots.libraryRevision === (ctx.library?.revision ?? 0)
    && plan.selectedFactIds.every(id => ctx.checkedFactIds.has(id))) {
    const current = evidenceForFacts(plan.selectedFactIds, plan.platform, ctx);
    if (sha256(current.footage) !== sha256(plan.footage) || sha256(current.facts) !== sha256(plan.selectedFacts)) {
      push('卖点对照/画面证据已更新；候选画面需复核，计划快照保留');
    }
  }
  for (const factId of plan.selectedFactIds) {
    if (ctx.checkedFactIds.has(factId)) continue;
    const excluded = ctx.excludedFacts.find(fact => fact.factId === factId);
    if (excluded) push(`所选事实「${excluded.title}」不再适用当前款式/型号：${excluded.reason}`);
    else if (ctx.checkedFactsAllIds.has(factId)) push(`所选事实「${ctx.factById.get(factId)?.title ?? factId}」不再适用当前款式/型号或已不在当前卖点库版本`);
    else push(`所选事实「${plan.selectedFacts.find(fact => fact.factId === factId)?.title ?? factId}」已取消勾选或不在当前卖点库版本`);
  }
  const platformCount = settings.platformCounts[plan.platform] ?? 0;
  if (platformCount === 0) push(`平台「${plan.platform}」计划条数已设为 0；原选题保留`);
  else {
    const samePlatform = allPlans.filter(item => item.platform === plan.platform);
    const index = samePlatform.findIndex(item => item.id === plan.id);
    if (index >= platformCount) push(`平台「${plan.platform}」计划条数为 ${platformCount} 条，本选题超出该数量；仍保留并标出`);
  }
  const selectedTemplateIds = settings.templateEntryIdsByPlatform[plan.platform];
  if (selectedTemplateIds?.length && !selectedTemplateIds.includes(plan.template.entryId)) {
    push('模板设置已变更；本选题保留创建时的模板快照，不静默重排');
  }
  if (plan.voiceMode !== settings.voiceMode) {
    push(`声音方式已改为「${VIRAL_TOPIC_VOICE_MODE_LABELS[settings.voiceMode]}」；本选题保留创建时的声音方式快照「${VIRAL_TOPIC_VOICE_MODE_LABELS[plan.voiceMode]}」`);
  }
  if (settings.audienceMode === 'assigned' && !settings.assignedAudienceIds.includes(plan.audience.id)) {
    push('所用人群不在当前指定集合里；本选题保留原人群快照');
  }
  if (!plan.audience.id.startsWith('manual:')) {
    const current = audiences.find(record => record.id === plan.audience.id);
    if (!current) push(`所用${plan.audience.origin === 'custom' ? '自定义' : 'AI'}人群已删除；本选题保留当时的人群快照`);
    else if (plan.audience.profileUpdatedAt && current.updatedAt !== plan.audience.profileUpdatedAt) {
      push('所用人群资料已更新；本选题保留创建时的人群快照，未自动改写其他选题');
    }
  }
  return reasons;
}

function runStaleReasons(run: ViralTopicSuggestionRun, ctx: TopicPlanContext, settings: ViralTopicPlanSettings,
  doc: ViralTopicPlanDocument): string[] {
  const reasons: string[] = [];
  const snap = run.snapshot;
  if (snap.libraryId !== (ctx.library?.id ?? null) || snap.libraryRevision !== (ctx.library?.revision ?? 0)) reasons.push('卖点库版本已更新');
  if (snap.summaryFingerprint !== (ctx.summaryFingerprint ?? null) || snap.requirementsFingerprint !== (ctx.requirementsFingerprint ?? null)) {
    reasons.push('卖点摘要/可见要求已更新');
  }
  if (snap.materialRevision !== ctx.evidence.materialRevision || snap.materialScopeFingerprint !== (ctx.materialScopeFingerprint ?? null)) {
    reasons.push('素材版本或平台范围已更新');
  }
  if (snap.checksFingerprint !== ctx.checksFingerprint) reasons.push('已勾选事实或适用型号范围已变化');
  if (snap.settingsFingerprint !== viralTopicSettingsFingerprint(settings)) reasons.push('平台/条数/份数/模板/声音方式/人群模式设置已变化');
  if (snap.audienceFingerprint !== audienceFingerprintOf(doc.audiences, settings)) reasons.push('指定人群集合或其资料已变化');
  return reasons;
}

// ---------------------------------------------------------------------------
// 读视图
// ---------------------------------------------------------------------------

function decorateRun(run: ViralTopicSuggestionRun | null, ctx: TopicPlanContext, settings: ViralTopicPlanSettings,
  doc: ViralTopicPlanDocument, now: string): ViralTopicSuggestionRunView | null {
  if (!run) return null;
  const staleReasons = runStaleReasons(run, ctx, settings, doc);
  const leaseExpired = run.state === 'running' && (!run.leaseExpiresAt || run.leaseExpiresAt <= now);
  const effectiveState: ViralTopicSuggestionRunView['effectiveState'] = leaseExpired ? 'failed' : run.state;
  const interrupted = leaseExpired;
  const baseMessage = interrupted
    ? '上次生成选题建议没有正常结束（已中断）；已有计划与人工修改保留，可显式重试'
    : run.message;
  const stale = staleReasons.length > 0;
  return {
    ...run,
    state: run.state,
    effectiveState,
    interrupted,
    recoverable: effectiveState !== 'completed' || stale,
    stale,
    staleReasons,
    message: stale && !baseMessage ? `当前建议基于旧输入：${staleReasons.join('；')}；已有计划与人工修改保留，可显式重新生成` : baseMessage,
  };
}

function buildView(db: Database.Database, projectId: string, batchId: string): ViralTopicPlanView {
  const now = nowIso();
  const editing = readEditable(db, projectId, batchId);
  const { doc, revision } = loadDocument(db, projectId, batchId, now);
  const settings = doc.settings;
  const ctx = collectTopicContext(db, projectId, batchId);
  const gaps = computeGaps(ctx, settings, doc.plans);
  const blockingReasons = gaps.filter(gap => gap.severity === 'blocking').map(gap => gap.message);
  const plansByPlatform = emptyPlatformRecord(0);
  for (const plan of doc.plans) plansByPlatform[plan.platform] += 1;
  const requestedByPlatform = emptyPlatformRecord(0);
  let requestedTotal = 0;
  const shortfallByPlatform = emptyPlatformRecord(0);
  let shortfall = 0;
  for (const platform of VIRAL_PLATFORMS) {
    const count = Math.max(0, Math.floor(Number(settings.platformCounts[platform]) || 0));
    requestedByPlatform[platform] = count;
    requestedTotal += count;
    shortfallByPlatform[platform] = Math.max(0, count - plansByPlatform[platform]);
    shortfall += shortfallByPlatform[platform];
  }
  const audiences: ViralTopicPlanAudienceView[] = doc.audiences.map(record => ({
    ...record,
    scene: record.scene, painPoint: record.painPoint, buyerQuestion: record.buyerQuestion, angle: record.angle,
    uncertainties: [...record.uncertainties], supportingFactIds: [...record.supportingFactIds],
    sourceLabel: record.source === 'custom' ? '自定义人群（运营输入）' : 'AI 建议（创作假设）',
    hypothesisLabel: record.source === 'custom' ? VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE : VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE,
    assigned: settings.audienceMode === 'assigned' && settings.assignedAudienceIds.includes(record.id),
  }));
  const planViews: ViralTopicPlanItemView[] = doc.plans.map(plan => {
    const staleReasons = planStaleReasons(plan, ctx, settings, doc.audiences, doc.plans);
    return {
      ...plan,
      fresh: staleReasons.length === 0,
      stale: staleReasons.length > 0,
      staleReasons,
      sourceLabel: VIRAL_TOPIC_PLAN_SOURCE_LABELS[plan.source],
      audienceSourceLabel: VIRAL_TOPIC_AUDIENCE_SOURCE_LABELS[plan.audience.source],
      evidenceStatusLabel: VIRAL_TOPIC_EVIDENCE_STATUS_LABELS[plan.evidenceStatus],
      voiceModeLabel: VIRAL_TOPIC_VOICE_MODE_LABELS[plan.voiceMode],
    };
  });
  const run = decorateRun(doc.suggestionRun, ctx, settings, doc, now);
  const suggestionStale = run?.stale ?? false;
  const suggestionStaleReasons = run?.staleReasons ?? [];
  const templatesByPlatform = emptyPlatformRecord<Array<{
    entryId: string; scriptCode: string; name: string; title: string; category: string; subCategory: string;
    platform: ViralPlatform | null;
  }>>([]);
  // 供策划设置选择：列出该平台全部可用且未停用的模板（不因当前已指定某个模板而收窄成只剩它）。
  for (const platform of VIRAL_PLATFORMS) {
    templatesByPlatform[platform] = ctx.templatesByPlatform[platform]
      .map(entry => ({
        entryId: entry.id, scriptCode: entry.scriptCode, name: entry.name, title: entry.title,
        category: entry.category, subCategory: entry.subCategory, platform: entry.platform,
      }));
  }
  return {
    version: VIRAL_TOPIC_PLAN_VERSION, projectId, batchId, revision,
    editable: editing.editable, readOnlyReason: editing.readOnlyReason,
    settings, defaults: {
      platformCounts: defaultViralTopicPlanSettings().platformCounts,
      durations: defaultViralTopicPlanSettings().durations,
      copies: defaultViralTopicPlanSettings().copies,
      voiceMode: defaultViralTopicPlanSettings().voiceMode,
      audienceMode: 'auto',
    },
    inputs: {
      inputFingerprint: ctx.evidenceFingerprint,
      libraryId: ctx.library?.id ?? null,
      libraryRevision: ctx.library?.revision ?? 0,
      summaryVersion: ctx.summary?.version ?? null,
      summaryFingerprint: ctx.summaryFingerprint,
      requirementsFingerprint: ctx.requirementsFingerprint,
      materialRevision: ctx.evidence.materialRevision,
      materialScopeFingerprint: ctx.materialScopeFingerprint,
      comparisonFingerprint: ctx.comparison.comparisonFingerprint ?? null,
      comparisonMode: ctx.comparison.mode,
      comparisonStatus: ctx.comparison.status,
      checkedFactIds: ctx.checkedFacts.map(fact => fact.factId),
      primaryFactIds: ctx.checkedFacts.map(fact => fact.factId).filter(id => isPrimaryFact(ctx, id)),
      checkedFactsAllCount: ctx.checkedFactsAll.length,
      excludedFacts: ctx.excludedFacts.map(fact => ({ ...fact })),
      checksFingerprint: ctx.checksFingerprint,
      eligibleMaterialCountByPlatform: { ...ctx.eligibleMaterialCountByPlatform },
      eligibleMaterialCodesByPlatform: Object.fromEntries(
        VIRAL_PLATFORMS.map(platform => [platform, [...ctx.eligibleMaterialCodesByPlatform[platform]]]),
      ) as Record<ViralPlatform, string[]>,
    },
    audienceMode: settings.audienceMode,
    assignedAudienceIds: [...settings.assignedAudienceIds],
    audiences: {
      ai: audiences.filter(audience => audience.source === 'ai'),
      custom: audiences.filter(audience => audience.source === 'custom'),
      all: audiences,
      assigned: audiences.filter(audience => audience.assigned),
    },
    plans: planViews,
    counts: {
      planned: doc.plans.length,
      byPlatform: plansByPlatform,
      requested: requestedTotal,
      requestedByPlatform,
      copies: settings.copies,
      estimatedOutputs: requestedTotal * settings.copies,
      plannedOutputs: doc.plans.length * settings.copies,
      shortfall,
      shortfallByPlatform,
    },
    gaps,
    readiness: {
      canGenerate: blockingReasons.length === 0 && ctx.library !== null,
      blockingReasons,
      messages: gaps.map(gap => gap.message),
    },
    suggestionRun: run,
    suggestionStale,
    suggestionStaleReasons,
    templatesByPlatform,
    labels: {
      voiceMode: VIRAL_TOPIC_VOICE_MODE_LABELS,
      planSource: VIRAL_TOPIC_PLAN_SOURCE_LABELS,
      audienceSource: VIRAL_TOPIC_AUDIENCE_SOURCE_LABELS,
      evidenceStatus: VIRAL_TOPIC_EVIDENCE_STATUS_LABELS,
    },
  };
}

export function readViralTopicPlanView(db: Database.Database, projectId: string, batchId: string): ViralTopicPlanView {
  return buildView(db, projectId, batchId);
}

export function readViralTopicPlanItemDetail(db: Database.Database, projectId: string, batchId: string, planId: string): ViralTopicPlanItemDetail {
  const view = buildView(db, projectId, batchId);
  const plan = view.plans.find(item => item.id === planId);
  if (!plan) throw new BatchDomainError('not_found', '选题不存在或已删除');
  return { version: VIRAL_TOPIC_PLAN_VERSION, projectId, batchId, revision: view.revision, plan };
}

export function readViralTopicPlanItem(db: Database.Database, projectId: string, batchId: string, planId: string): ViralTopicPlanItemView {
  return readViralTopicPlanItemDetail(db, projectId, batchId, planId).plan;
}

/**
 * 工单 10 写稿用只读冻结快照：计划、所选事实引用（原文/限定/证据位置）、画面依据与候选、
 * 模板/声音方式/人群快照都按条目保存；不改写卖点库/基础观察，也不代替写稿运行。
 */
export function readViralTopicPlanWriteSnapshot(db: Database.Database, projectId: string, batchId: string,
  planId: string): ViralTopicPlanWriteSnapshot {
  const view = readViralTopicPlanView(db, projectId, batchId);
  const plan = view.plans.find(item => item.id === planId);
  if (!plan) throw new BatchDomainError('not_found', '选题不存在或已删除');
  return {
    version: VIRAL_TOPIC_PLAN_VERSION, projectId, batchId, revision: view.revision, frozen: true,
    plan, facts: plan.selectedFacts, footage: plan.footage, candidates: plan.candidates,
    platform: plan.platform, template: plan.template, voiceMode: plan.voiceMode,
    voiceModeLabel: VIRAL_TOPIC_VOICE_MODE_LABELS[plan.voiceMode], audience: plan.audience,
    copies: view.settings.copies, settings: view.settings, stale: plan.stale, staleReasons: plan.staleReasons,
  };
}

// ---------------------------------------------------------------------------
// 写事务助手
// ---------------------------------------------------------------------------

function commitDocument(db: Database.Database, projectId: string, batchId: string, expectedRevision: number,
  mutator: (input: { doc: ViralTopicPlanDocument; row: TopicPlanRow | null; revision: number; now: string; ctx: TopicPlanContext }) => void | string): {
    view: ViralTopicPlanView; revision: number;
  } {
  const expected = assertExpectedRevision(expectedRevision);
  const now = nowIso();
  db.transaction(() => {
    assertEditable(db, projectId, batchId);
    assertTopicPlanTable(db);
    const loaded = loadDocument(db, projectId, batchId, now);
    if (loaded.revision !== expected) {
      throw new BatchDomainError('conflict', `选题计划已更新（当前修订 ${loaded.revision}），请刷新后重试`);
    }
    const ctx = collectTopicContext(db, projectId, batchId);
    const outcome = mutator({ ...loaded, now, ctx });
    if (typeof outcome === 'string') throw new BatchDomainError('invalid_input', outcome);
    loaded.doc.updatedAt = now;
    writeDocument(db, projectId, batchId, loaded.row, loaded.doc, expected + 1, now);
  }).immediate();
  const view = buildView(db, projectId, batchId);
  return { view, revision: view.revision };
}

function staleIdsOf(view: ViralTopicPlanView): string[] {
  return view.plans.filter(plan => plan.stale).map(plan => plan.id);
}

/**
 * 写稿/审稿后改声音方式的影响范围（只读查询，不改写正文或人工修改）：
 * 列出受影响脚本条数、原声口播句数和需重新配镜/配音/排时间/审核的范围。
 */
function voiceModeImpactNote(db: Database.Database, projectId: string, batchId: string,
  before: ViralTopicVoiceMode, after: ViralTopicVoiceMode, planIds: readonly string[]): string {
  const label = VIRAL_TOPIC_VOICE_MODE_LABELS[after];
  const run = db.prepare(`SELECT id FROM live_mixcut_viral_write_runs WHERE projectId=? AND batchId=?
    ORDER BY startedAt DESC, rowid DESC LIMIT 1`).get(projectId, batchId) as { id: string } | undefined;
  let scripts = 0; let voicedScripts = 0; let voiceLines = 0;
  if (run && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_scripts'").get()) {
    const affected = new Set(planIds);
    const rows = db.prepare(`SELECT linesJson,notesJson FROM live_mixcut_viral_scripts
      WHERE runId=? AND status='ready' AND deleted=0`).all(run.id) as Array<{ linesJson: string; notesJson: string }>;
    for (const row of rows) {
      let planId: string | null = null;
      try { planId = (JSON.parse(String(row.notesJson || '{}')) as { topicPlanId?: unknown }).topicPlanId as string | null; }
      catch { planId = null; }
      if (!planId || (affected.size && !affected.has(planId))) continue;
      scripts += 1;
      let lines: unknown[] = [];
      try { const parsed = JSON.parse(String(row.linesJson || '[]')); if (Array.isArray(parsed)) lines = parsed; }
      catch { lines = []; }
      let count = 0;
      for (const raw of lines) {
        if (!raw || typeof raw !== 'object') continue;
        const line = raw as { isVoiceOver?: unknown; voIndex?: unknown };
        if (line.isVoiceOver === true || (typeof line.voIndex === 'number' && Number.isFinite(line.voIndex))) count += 1;
      }
      if (count) voicedScripts += 1;
      voiceLines += count;
    }
  }
  if (!scripts) {
    return `声音方式已改为「${label}」：尚未写稿，后续写稿与生成按新值执行；已有选题保留创建时声音快照并标待核对，不静默改写文案`;
  }
  if (after === 'narration') {
    return `声音方式已改为「${label}」：受影响已写脚本 ${scripts} 条（含原声口播 ${voicedScripts} 条 / ${voiceLines} 句）。已审正文保留不改；这些口播镜头将静音改由配音，需按新方式重新配镜、配音、排时间并重新审核`;
  }
  return `声音方式已改为「${label}」：受影响已写脚本 ${scripts} 条（当前按统一配音写稿，其中原声口播 ${voiceLines} 句）。已审正文保留不改；需按新方式核对口播、重新配镜、配音、排时间并重新审核，必要时回到审脚本表修订`;
}

// ---------------------------------------------------------------------------
// 设置与自动/指定人群
// ---------------------------------------------------------------------------

export function updateViralTopicPlanSettings(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; patch: Record<string, unknown>;
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact } {
  const patch = { ...input.patch };
  const beforeVoiceMode = readSharedBatchVoiceMode(db, projectId, batchId);
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx }) => {
    const nextSettings = mergeViralTopicPlanSettings(doc.settings, patch);
    // 模板 id 必须存在于当前可用且未停用的模板里，并适用于该平台。
    for (const platform of VIRAL_PLATFORMS) {
      const ids = nextSettings.templateEntryIdsByPlatform[platform];
      if (!ids?.length) continue;
      const usable = new Map(ctx.templates.map(entry => [entry.id, entry]));
      for (const id of ids) {
        const entry = usable.get(id);
        if (!entry) throw new BatchDomainError('invalid_input', `模板「${id}」不在当前可用且未停用的模板库里`);
        if (entry.platform !== null && entry.platform !== platform) {
          throw new BatchDomainError('invalid_input', `模板「${entry.name || id}」只适用于「${entry.platform}」，不能用于「${platform}」`);
        }
      }
    }
    if (patch.assignedAudienceIds !== undefined) {
      const known = new Set(doc.audiences.map(record => record.id));
      for (const id of nextSettings.assignedAudienceIds) {
        if (!known.has(id)) throw new BatchDomainError('invalid_input', `人群「${id}」不存在或已删除；请刷新后重新选择`);
      }
    }
    doc.settings = nextSettings;
  });

  const changed = Object.keys(patch);
  const view = result.view;
  const stalePlanIds = staleIdsOf(view);
  const voiceChanged = patch.voiceMode !== undefined && view.settings.voiceMode !== beforeVoiceMode;
  if (view.settings.voiceMode === 'mixed' || view.settings.voiceMode === 'narration') {
    try {
      syncFormulaSettingsVoiceMode(db, projectId, batchId, view.settings.voiceMode, new Date().toISOString());
    } catch (error) {
      if (error instanceof BatchDomainError) throw error;
      throw new BatchDomainError('conflict', '生成设置的声音方式同步失败，请重新读取设置后重试');
    }
  }
  const notes = ['只更新设置与过期/待核对提示；没有自动重排、改写已有选题文本、候选画面或人工修改'];
  if (voiceChanged) {
    notes.push(voiceModeImpactNote(db, projectId, batchId, beforeVoiceMode === 'narration' ? 'narration' : 'mixed',
      view.settings.voiceMode, stalePlanIds));
  }
  return {
    view,
    impact: { changed, affectedPlanIds: stalePlanIds, stalePlanIds, notes },
  };
}

export function setViralTopicPlanAudienceMode(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; mode: 'auto' | 'assigned'; audienceIds?: string[];
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact } {
  if (input.mode !== 'auto' && input.mode !== 'assigned') {
    throw new BatchDomainError('invalid_input', '人群模式只能是自动分配或指定人群');
  }
  if (input.audienceIds !== undefined && !Array.isArray(input.audienceIds)) {
    throw new BatchDomainError('invalid_input', '指定人群必须是人群 id 列表');
  }
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc }) => {
    const known = new Set(doc.audiences.map(record => record.id));
    const ids = input.audienceIds === undefined ? doc.settings.assignedAudienceIds : unique(input.audienceIds.map(id => String(id ?? '').trim()).filter(Boolean));
    for (const id of ids) {
      if (!known.has(id)) throw new BatchDomainError('invalid_input', `人群「${id}」不存在或已删除；请刷新后重新选择`);
    }
    doc.settings = { ...doc.settings, audienceMode: input.mode, assignedAudienceIds: ids };
  });
  const view = result.view;
  const stalePlanIds = staleIdsOf(view);
  const notes = input.mode === 'assigned'
    ? (view.settings.assignedAudienceIds.length === 0
      ? ['已设为指定人群模式但集合为空；生成建议会给出可操作原因且不会偷偷改回自动分配', '已有选题与人工修改保持原快照']
      : ['指定模式只用选中的人群 id；已有选题保持原人群快照并按需要标出过期提示，不自动重排或改写'])
    : ['自动模式无需预填人群：生成时由 AI 按已勾选事实与可用实拍分配不同人群；已有选题与人工修改保持原快照，不自动重排'];
  return {
    view,
    impact: { changed: ['audienceMode', ...(input.audienceIds !== undefined ? ['assignedAudienceIds'] : [])],
      affectedPlanIds: stalePlanIds, stalePlanIds, notes },
  };
}

// ---------------------------------------------------------------------------
// 自定义人群 CRUD（纯文本；不回写事实层）
// ---------------------------------------------------------------------------

function customAudienceText(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/\r\n?/g, '\n').trim();
  if (text.length > VIRAL_TOPIC_CUSTOM_AUDIENCE_MAX_TEXT) {
    throw new BatchDomainError('invalid_input', `${label}最多 ${VIRAL_TOPIC_CUSTOM_AUDIENCE_MAX_TEXT} 个字符`);
  }
  return text || null;
}

function assertUniqueAudienceName(doc: ViralTopicPlanDocument, name: string, excludeId?: string): void {
  const normalized = normalizeViralTopicAudienceName(name);
  if (doc.audiences.some(record => record.id !== excludeId && normalizeViralTopicAudienceName(record.name) === normalized)) {
    throw new BatchDomainError('invalid_input', `已有人群同名「${name}」：请换一个人群名称`);
  }
}

function isPrimaryFact(ctx: TopicPlanContext, factId: string): boolean {
  return ctx.checkedFactIds.has(factId)
    && !ctx.summary?.themes.some(theme => theme.kind === 'info_only' && theme.factIds.includes(factId));
}

function assertCheckedPrimaryPoint(ctx: TopicPlanContext, primaryPointId: string | null): void {
  if (!primaryPointId) return;
  if (!isPrimaryFact(ctx, primaryPointId)) {
    throw new BatchDomainError('invalid_input', '主卖点必须是当前已勾选且适用当前型号的卖点事实，或留空');
  }
}

export function createViralCustomAudience(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number;
  name: string;
  scene?: string;
  painPoint?: string;
  buyerQuestion?: string;
  angle?: string;
  primaryPointId?: string | null;
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; audience: ViralTopicPlanAudienceView } {
  let audienceId = '';
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx, now }) => {
    const name = normalizeViralTopicAudienceName(input.name);
    if (!name) throw new BatchDomainError('invalid_input', '人群名称不能为空');
    if (name.length > 80) throw new BatchDomainError('invalid_input', '人群名称最多 80 个字符');
    assertUniqueAudienceName(doc, name);
    const scene = customAudienceText(input.scene, '人群场景');
    const painPoint = customAudienceText(input.painPoint, '人群痛点');
    const buyerQuestion = customAudienceText(input.buyerQuestion, '人群买家问题');
    const angle = customAudienceText(input.angle, '人群切入角度');
    if (buyerQuestion && isGenericViralTopicQuestion(buyerQuestion)) {
      throw new BatchDomainError('invalid_input', '人群买家问题要写成具体生活决策问题，不要用「这款的X到底怎么样？」套话');
    }
    const primaryPointId = typeof input.primaryPointId === 'string' && input.primaryPointId.trim() ? input.primaryPointId.trim() : null;
    assertCheckedPrimaryPoint(ctx, primaryPointId);
    audienceId = `aud_${randomUUID()}`;
    doc.audiences.push({
      id: audienceId, name, source: 'custom', scene, painPoint, buyerQuestion, angle,
      primaryPointId, reasoning: null, uncertainties: [],
      supportingFactIds: primaryPointId ? [primaryPointId] : [],
      isHypothesis: true, hypothesisNote: VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE, createdAt: now, updatedAt: now,
    });
  });
  const view = result.view;
  const stalePlanIds = staleIdsOf(view);
  return {
    view,
    impact: {
      changed: ['customAudiences'],
      affectedPlanIds: stalePlanIds, stalePlanIds,
      notes: ['新增自定义人群只进入可选用人群列表；不会改写已有选题，也不会自动切换指定集合或其他选题'],
    },
    audience: view.audiences.custom.find(audience => audience.id === audienceId)!,
  };
}

export function updateViralCustomAudience(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number;
  audienceId: string;
  patch: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null; primaryPointId?: string | null };
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; audience: ViralTopicPlanAudienceView } {
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx, now }) => {
    const record = doc.audiences.find(item => item.id === input.audienceId && item.source === 'custom');
    if (!record) throw new BatchDomainError('not_found', '自定义人群不存在或已删除');
    const patch = input.patch ?? {};
    if (patch.name !== undefined) {
      const name = normalizeViralTopicAudienceName(patch.name);
      if (!name) throw new BatchDomainError('invalid_input', '人群名称不能为空');
      if (name.length > 80) throw new BatchDomainError('invalid_input', '人群名称最多 80 个字符');
      assertUniqueAudienceName(doc, name, record.id);
      record.name = name;
    }
    if (patch.scene !== undefined) record.scene = customAudienceText(patch.scene, '人群场景');
    if (patch.painPoint !== undefined) record.painPoint = customAudienceText(patch.painPoint, '人群痛点');
    if (patch.buyerQuestion !== undefined) {
      const question = customAudienceText(patch.buyerQuestion, '人群买家问题');
      if (question && isGenericViralTopicQuestion(question)) {
        throw new BatchDomainError('invalid_input', '人群买家问题要写成具体生活决策问题，不要用「这款的X到底怎么样？」套话');
      }
      record.buyerQuestion = question;
    }
    if (patch.angle !== undefined) record.angle = customAudienceText(patch.angle, '人群切入角度');
    if (patch.primaryPointId !== undefined) {
      const pointId = typeof patch.primaryPointId === 'string' && patch.primaryPointId.trim() ? patch.primaryPointId.trim() : null;
      if (pointId && !ctx.checkedFactIds.has(pointId)) {
        throw new BatchDomainError('invalid_input', '主卖点必须是当前已勾选且适用当前型号的卖点事实，或留空');
      }
      record.primaryPointId = pointId;
      record.supportingFactIds = pointId ? [pointId] : [];
    }
    record.updatedAt = now;
  });
  const view = result.view;
  const affectedPlanIds = view.plans.filter(plan => plan.audience.id === input.audienceId).map(plan => plan.id);
  const stalePlanIds = staleIdsOf(view);
  return {
    view,
    impact: {
      changed: ['customAudience'],
      affectedPlanIds, stalePlanIds,
      notes: [`只更新该自定义人群；引用它的 ${affectedPlanIds.length} 条选题保留创建时快照并标待核对，不重置人工稿或其他选题`],
    },
    audience: view.audiences.custom.find(audience => audience.id === input.audienceId)!,
  };
}

export function deleteViralCustomAudience(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; audienceId: string;
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; audienceId: string; removedFromAssigned: boolean } {
  let removedFromAssigned = false;
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc }) => {
    const record = doc.audiences.find(item => item.id === input.audienceId && item.source === 'custom');
    if (!record) throw new BatchDomainError('not_found', '自定义人群不存在或已删除');
    doc.audiences = doc.audiences.filter(item => item.id !== input.audienceId);
    removedFromAssigned = doc.settings.assignedAudienceIds.includes(input.audienceId);
    doc.settings = { ...doc.settings, assignedAudienceIds: doc.settings.assignedAudienceIds.filter(id => id !== input.audienceId) };
  });
  const view = result.view;
  const affectedPlanIds = view.plans.filter(plan => plan.audience.id === input.audienceId).map(plan => plan.id);
  const stalePlanIds = staleIdsOf(view);
  return {
    view, audienceId: input.audienceId, removedFromAssigned,
    impact: {
      changed: ['customAudiences', ...(removedFromAssigned ? ['assignedAudienceIds'] : [])],
      affectedPlanIds, stalePlanIds,
      notes: [`已删除自定义人群；引用它的 ${affectedPlanIds.length} 条选题保留当时快照并标待核对，${removedFromAssigned ? '同时从指定人群集合移除；' : ''}其他人群/选题/候选不变`],
    },
  };
}

// ---------------------------------------------------------------------------
// 选题条目：新增 / 修改 / 删除
// ---------------------------------------------------------------------------

interface ResolvedAudience {
  snapshot: ViralTopicPlanAudienceSnapshot;
  nameForDuplicate: string;
}

function resolveAudienceForManual(doc: ViralTopicPlanDocument, settings: ViralTopicPlanSettings,
  input: { audienceId?: string; audience?: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null } }): ResolvedAudience {
  if (input.audienceId) {
    const record = doc.audiences.find(item => item.id === input.audienceId);
    if (!record) throw new BatchDomainError('not_found', '所选人群不存在或已删除');
    return { snapshot: planAudienceSnapshotOf(record, audienceSourceFor(record, settings, 'manual')), nameForDuplicate: record.name };
  }
  const inline = input.audience;
  const name = normalizeViralTopicAudienceName(inline?.name);
  if (!name) throw new BatchDomainError('invalid_input', '请选择人群或填写自定义人群名称');
  if (name.length > 80) throw new BatchDomainError('invalid_input', '人群名称最多 80 个字符');
  const matched = doc.audiences.find(record => normalizeViralTopicAudienceName(record.name) === name);
  if (matched) return { snapshot: planAudienceSnapshotOf(matched, audienceSourceFor(matched, settings, 'manual')), nameForDuplicate: matched.name };
  const snapshot: ViralTopicPlanAudienceSnapshot = {
    id: `manual:${randomUUID()}`, name, origin: 'custom', source: 'custom', isHypothesis: true,
    hypothesisNote: VIRAL_TOPIC_CUSTOM_AUDIENCE_NOTE,
    scene: customAudienceText(inline?.scene, '人群场景'), painPoint: customAudienceText(inline?.painPoint, '人群痛点'),
    buyerQuestion: customAudienceText(inline?.buyerQuestion, '人群买家问题'),
    angle: customAudienceText(inline?.angle, '人群切入角度'), reasoning: null, uncertainties: [], profileUpdatedAt: null,
  };
  return { snapshot, nameForDuplicate: name };
}

function manualDraftFromInput(input: {
  platform: string; scene: string; painPoint: string; buyerQuestion: string; primaryPointId: string;
  auxiliaryPointIds?: string[]; selectedFactIds?: string[]; howProductSolves: string; benefit: string;
  angle: string; candidateMaterialCodes?: string[]; uncertainties?: string[];
  templateEntryId?: string | null;
}, index: number): ViralTopicSuggestionDraft {
  const primaryPointId = String(input.primaryPointId ?? '').trim();
  const auxiliaryPointIds = unique((input.auxiliaryPointIds ?? []).map(value => String(value ?? '').trim()).filter(Boolean))
    .filter(id => id !== primaryPointId);
  const selectedRaw = unique((input.selectedFactIds ?? []).map(value => String(value ?? '').trim()).filter(Boolean));
  const selectedFactIds = selectedRaw.length ? unique([primaryPointId, ...auxiliaryPointIds, ...selectedRaw].filter(Boolean)) : [primaryPointId, ...auxiliaryPointIds].filter(Boolean);
  return {
    index, platform: isViralPlatform(input.platform) ? input.platform : null, audienceKey: null, audienceId: null,
    templateEntryId: typeof input.templateEntryId === 'string' && input.templateEntryId ? input.templateEntryId : null,
    scene: String(input.scene ?? ''), painPoint: String(input.painPoint ?? ''), buyerQuestion: String(input.buyerQuestion ?? ''),
    primaryPointId, auxiliaryPointIds, selectedFactIds,
    howProductSolves: String(input.howProductSolves ?? ''), benefit: String(input.benefit ?? ''), angle: String(input.angle ?? ''),
    candidateMaterialCodes: unique((input.candidateMaterialCodes ?? []).map(value => String(value ?? '').trim()).filter(Boolean)),
    uncertainties: unique((input.uncertainties ?? []).map(value => String(value ?? '').trim()).filter(Boolean)),
  };
}

function validateDraftPlan(draft: ViralTopicSuggestionDraft, options: {
  ctx: TopicPlanContext;
  settings: ViralTopicPlanSettings;
  audiences: readonly ViralTopicAudienceRecord[];
  existingPlans: readonly ViralTopicPlanItem[];
  mode: 'generated' | 'manual';
  resolvedAudience?: ResolvedAudience | null;
  audienceModeCheck?: boolean;
}): { issues: ViralTopicSuggestionIssue[]; resolvedAudience: ResolvedAudience | null; templateEntry: ViralTemplateEntryView | null } {
  const { ctx, settings, existingPlans } = options;
  const issues: ViralTopicSuggestionIssue[] = [];
  const add = (code: string, message: string, field?: string) => {
    if (!issues.some(issue => issue.code === code && issue.message === message)) issues.push({ index: draft.index, code, message, ...(field ? { field } : {}) });
  };
  const primaryPointId = draft.primaryPointId.trim();
  const auxiliaryPointIds = unique(draft.auxiliaryPointIds.map(id => id.trim()).filter(Boolean)).filter(id => id !== primaryPointId);
  const selectedRaw = unique(draft.selectedFactIds.map(id => id.trim()).filter(Boolean));
  const normalized: ViralTopicSuggestionDraft = {
    ...draft,
    primaryPointId, auxiliaryPointIds,
    selectedFactIds: selectedRaw.length ? unique([primaryPointId, ...auxiliaryPointIds, ...selectedRaw].filter(Boolean)) : [primaryPointId, ...auxiliaryPointIds].filter(Boolean),
  };
  const manualOrAssigned = options.mode === 'manual' || settings.audienceMode === 'assigned' || Boolean(options.resolvedAudience);
  const normalizedForBasics: ViralTopicSuggestionDraft = manualOrAssigned && options.resolvedAudience
    ? { ...normalized, audienceId: options.resolvedAudience.snapshot.id } : normalized;
  const basics = checkViralTopicDraftBasics(normalizedForBasics, {
    checkedFactIds: ctx.checkedFactIds,
    assignedAudienceIds: manualOrAssigned && options.resolvedAudience
      ? [options.resolvedAudience.snapshot.id] : settings.assignedAudienceIds,
    audienceMode: manualOrAssigned ? 'assigned' : 'auto',
  });
  for (const issue of basics) add(issue.code, issue.message, issue.field);
  if (!normalized.platform) return { issues, resolvedAudience: options.resolvedAudience ?? null, templateEntry: null };

  // 模板：显式给出时必须在当前平台可用模板内；省略则调用方分配。
  let templateEntry: ViralTemplateEntryView | null = null;
  const allowedTemplates = allowedTemplatesForPlatform(normalized.platform, settings, ctx);
  if (normalized.templateEntryId) {
    templateEntry = allowedTemplates.find(entry => entry.id === normalized.templateEntryId) ?? null;
    if (!templateEntry) add('invalid_template', `模板「${normalized.templateEntryId}」不是「${normalized.platform}」当前可用的模板`, 'templateEntryId');
  }
  if (!allowedTemplates.length) add('no_templates', `「${normalized.platform}」没有可用且未停用的模板`, 'platform');

  // 主要依据：只允许已勾选且适用当前型号的事实。
  const selectionsValid = normalized.primaryPointId && ctx.factById.has(normalized.primaryPointId)
    && normalized.auxiliaryPointIds.every(id => ctx.factById.has(id))
    && normalized.selectedFactIds.every(id => ctx.factById.has(id));
  if (!selectionsValid) return { issues, resolvedAudience: options.resolvedAudience ?? null, templateEntry };

  if (!isPrimaryFact(ctx, normalized.primaryPointId)) {
    add('primary_fact_unavailable', '仅资料不能独立立题，请改选核心卖点', 'primaryPointId');
  }
  const evidence = evidenceForFacts(normalized.selectedFactIds, normalized.platform, ctx);
  const allowedCandidateCodes = new Set(evidence.candidates.map(candidate => candidate.materialCode));
  if (normalized.candidateMaterialCodes.length) {
    for (const code of normalized.candidateMaterialCodes) {
      if (!allowedCandidateCodes.has(code)) {
        add('unsupported_candidate', `候选素材「${code}」不是当前平台/卖点对照的已验证候选`, 'candidateMaterialCodes');
      }
    }
  }
  const verifiedCandidates = normalized.candidateMaterialCodes.length
    ? evidence.candidates.filter(candidate => normalized.candidateMaterialCodes.includes(candidate.materialCode))
    : evidence.candidates;

  const fields: Array<{ field: string; text: string }> = [
    { field: 'scene', text: normalized.scene }, { field: 'painPoint', text: normalized.painPoint },
    { field: 'buyerQuestion', text: normalized.buyerQuestion }, { field: 'howProductSolves', text: normalized.howProductSolves },
    { field: 'benefit', text: normalized.benefit }, { field: 'angle', text: normalized.angle },
  ];
  if (options.resolvedAudience) {
    fields.push(
      { field: 'audience.name', text: options.resolvedAudience.snapshot.name },
      { field: 'audience.scene', text: options.resolvedAudience.snapshot.scene ?? '' },
      { field: 'audience.painPoint', text: options.resolvedAudience.snapshot.painPoint ?? '' },
      { field: 'audience.buyerQuestion', text: options.resolvedAudience.snapshot.buyerQuestion ?? '' },
      { field: 'audience.angle', text: options.resolvedAudience.snapshot.angle ?? '' },
    );
  }
  for (const issue of checkViralTopicTextEvidence({
    fields, facts: evidence.facts, verifiedCandidates, productModelNames: ctx.productModelNames,
  })) {
    add(issue.code, issue.message, issue.field);
  }

  // 只换称呼/同一人群-痛点-问题-角度：与已有计划和本批已接受计划比较。
  const audienceName = options.resolvedAudience?.nameForDuplicate ?? '';
  const duplicate = findViralTopicDuplicate({
    audience: audienceName ? { name: audienceName } : null,
    scene: normalized.scene, painPoint: normalized.painPoint,
    buyerQuestion: normalized.buyerQuestion, angle: normalized.angle,
  }, existingPlans);
  if (duplicate) {
    add('duplicate_topic', `第 ${draft.index + 1} 条选题与已有选题${duplicate.id ? `「${duplicate.id}」` : ''}只换称呼或重复同一场景/痛点/问题/角度；同一主卖点也要给出不同的生活场景与切入角度`);
  }
  return { issues, resolvedAudience: options.resolvedAudience ?? null, templateEntry };
}

function pickTemplate(platform: ViralPlatform, settings: ViralTopicPlanSettings, ctx: TopicPlanContext,
  usedCounts: Map<string, number>): ViralTemplateEntryView | null {
  const allowed = allowedTemplatesForPlatform(platform, settings, ctx);
  if (!allowed.length) return null;
  let best: ViralTemplateEntryView | null = null;
  let bestUsed = Number.POSITIVE_INFINITY;
  for (const entry of allowed) {
    const used = usedCounts.get(entry.id) ?? 0;
    if (used < bestUsed) { best = entry; bestUsed = used; }
  }
  return best;
}

function bumpMap(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function addViralTopicPlan(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number;
  plan: {
    platform: string; audienceId?: string;
    audience?: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null };
    templateEntryId?: string | null; voiceMode?: string;
    scene: string; painPoint: string; buyerQuestion: string; primaryPointId: string;
    auxiliaryPointIds?: string[]; selectedFactIds?: string[]; howProductSolves: string; benefit: string; angle: string;
    candidateMaterialCodes?: string[]; uncertainties?: string[];
    locked?: boolean;
  };
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; plan: ViralTopicPlanItemView } {
  let createdId = '';
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx, now }) => {
    const raw = input.plan;
    if (!raw || typeof raw !== 'object') throw new BatchDomainError('invalid_input', '缺少要新增的选题内容');
    if (!isViralPlatform(raw.platform)) throw new BatchDomainError('invalid_input', '平台只能是淘宝信息流、抖音、小红书或详情页');
    if ((doc.settings.platformCounts[raw.platform] ?? 0) <= 0) {
      throw new BatchDomainError('invalid_input', `「${raw.platform}」计划条数为 0：请先在设置中把该平台计划条数设为 1 条以上再新增选题`);
    }
    if (doc.plans.length >= VIRAL_TOPIC_PLAN_MAX_PLANS) {
      throw new BatchDomainError('invalid_input', `一次最多计划 ${VIRAL_TOPIC_PLAN_MAX_PLANS} 条选题`);
    }
    const resolvedAudience = resolveAudienceForManual(doc, doc.settings, raw);
    const draft = manualDraftFromInput(raw, doc.plans.length);
    draft.templateEntryId = raw.templateEntryId ? String(raw.templateEntryId) : null;
    const voiceMode = raw.voiceMode === undefined ? doc.settings.voiceMode : normalizeViralTopicVoiceMode(raw.voiceMode);
    const validation = validateDraftPlan(draft, {
      ctx, settings: doc.settings, audiences: doc.audiences, existingPlans: doc.plans, mode: 'manual', resolvedAudience,
    });
    if (validation.issues.length) throw new BatchDomainError('invalid_input', validation.issues.map(issue => issue.message).join('；'));
    const usedCounts = new Map<string, number>();
    for (const plan of doc.plans) bumpMap(usedCounts, plan.template.entryId);
    const templateEntry = draft.templateEntryId ? validation.templateEntry : pickTemplate(draft.platform!, doc.settings, ctx, usedCounts);
    if (!templateEntry) throw new BatchDomainError('conflict', `「${draft.platform}」没有可用的爆文模板，请先到模板设置导入`);
    const plan = buildTopicPlanItem({
      draft, ctx, settings: doc.settings, platform: draft.platform!, template: viralTopicTemplateSnapshotOf(templateEntry, templateEntry.contentFingerprint),
      voiceMode, audience: resolvedAudience.snapshot, source: 'manual', editedByOperator: true,
      locked: raw.locked === undefined ? true : raw.locked === true, generation: null, now,
    });
    doc.plans.push(plan);
    createdId = plan.id;
  });
  const view = result.view;
  const plan = view.plans.find(item => item.id === createdId)!;
  const stalePlanIds = staleIdsOf(view);
  return {
    view, plan,
    impact: {
      changed: ['plans'], affectedPlanIds: [createdId], stalePlanIds,
      notes: ['人工新增仅追加这一条选题；其他选题/候选/人工修改不重排，已有锁定与手动选择保持'],
    },
  };
}

export interface ViralTopicPlanUpdatePatch {
  platform?: string;
  audienceId?: string;
  audience?: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null };
  scene?: string; painPoint?: string; buyerQuestion?: string;
  primaryPointId?: string; auxiliaryPointIds?: string[]; selectedFactIds?: string[];
  howProductSolves?: string; benefit?: string; angle?: string;
  candidateMaterialCodes?: string[]; uncertainties?: string[];
  templateEntryId?: string | null; voiceMode?: string;
  locked?: boolean;
}

export function updateViralTopicPlanItem(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; planId: string; patch: ViralTopicPlanUpdatePatch;
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; plan: ViralTopicPlanItemView } {
  let updatedId = input.planId;
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx, now }) => {
    const index = doc.plans.findIndex(item => item.id === input.planId);
    if (index < 0) throw new BatchDomainError('not_found', '选题不存在或已删除');
    const current = doc.plans[index]!;
    const patch = input.patch ?? {};
    const nextPlatform = patch.platform !== undefined ? patch.platform : current.platform;
    if (!isViralPlatform(nextPlatform)) throw new BatchDomainError('invalid_input', '平台只能是淘宝信息流、抖音、小红书或详情页');
    if (nextPlatform !== current.platform && (doc.settings.platformCounts[nextPlatform] ?? 0) <= 0) {
      throw new BatchDomainError('invalid_input', `「${nextPlatform}」计划条数为 0：请先在设置中把该平台计划条数设为 1 条以上`);
    }
    // 人群：仅修改人群/切入角度时保留主卖点、仍适用的候选与其他选题。
    let audience: ViralTopicPlanAudienceSnapshot = current.audience;
    let audienceNameForDup = current.audience.name;
    if (patch.audienceId !== undefined) {
      const resolved = resolveAudienceForManual(doc, doc.settings, { audienceId: patch.audienceId });
      audience = resolved.snapshot; audienceNameForDup = resolved.nameForDuplicate;
    } else if (patch.audience !== undefined) {
      const resolved = resolveAudienceForManual(doc, doc.settings, { audience: patch.audience });
      audience = resolved.snapshot; audienceNameForDup = resolved.nameForDuplicate;
    }
    const baseDraft: ViralTopicSuggestionDraft = {
      index: index, platform: nextPlatform,
      audienceKey: null, audienceId: audience.id, templateEntryId: null,
      scene: patch.scene !== undefined ? String(patch.scene) : current.scene,
      painPoint: patch.painPoint !== undefined ? String(patch.painPoint) : current.painPoint,
      buyerQuestion: patch.buyerQuestion !== undefined ? String(patch.buyerQuestion) : current.buyerQuestion,
      primaryPointId: patch.primaryPointId !== undefined ? String(patch.primaryPointId) : current.primaryPointId,
      auxiliaryPointIds: patch.auxiliaryPointIds !== undefined ? patch.auxiliaryPointIds.map(id => String(id)) : [...current.auxiliaryPointIds],
      selectedFactIds: patch.selectedFactIds !== undefined ? patch.selectedFactIds.map(id => String(id)) : [...current.selectedFactIds],
      howProductSolves: patch.howProductSolves !== undefined ? String(patch.howProductSolves) : current.howProductSolves,
      benefit: patch.benefit !== undefined ? String(patch.benefit) : current.benefit,
      angle: patch.angle !== undefined ? String(patch.angle) : current.angle,
      candidateMaterialCodes: patch.candidateMaterialCodes !== undefined ? patch.candidateMaterialCodes.map(String) : [],
      uncertainties: patch.uncertainties !== undefined ? patch.uncertainties.map(String) : [...current.uncertainties],
    };
    const voiceMode = patch.voiceMode !== undefined ? normalizeViralTopicVoiceMode(patch.voiceMode) : current.voiceMode;
    let template: ViralTopicPlanTemplateSnapshot = current.template;
    if (patch.templateEntryId !== undefined || nextPlatform !== current.platform) {
      const allowed = allowedTemplatesForPlatform(nextPlatform, doc.settings, ctx);
      let entry: ViralTemplateEntryView | null = null;
      if (patch.templateEntryId) {
        entry = allowed.find(item => item.id === patch.templateEntryId) ?? null;
        if (!entry) throw new BatchDomainError('invalid_input', `模板「${patch.templateEntryId}」不是「${nextPlatform}」当前可用的模板`);
      } else if (nextPlatform !== current.platform) {
        entry = pickTemplate(nextPlatform, doc.settings, ctx, new Map([[current.template.entryId, 1]]));
      } else {
        entry = ctx.templates.find(item => item.id === patch.templateEntryId) ?? null;
      }
      if (entry) template = viralTopicTemplateSnapshotOf(entry, entry.contentFingerprint);
    }
    const resolvedAudience: ResolvedAudience = { snapshot: audience, nameForDuplicate: audienceNameForDup };
    const otherPlans = doc.plans.filter(plan => plan.id !== current.id);
    const validation = validateDraftPlan(baseDraft, {
      ctx, settings: doc.settings, audiences: doc.audiences, existingPlans: otherPlans, mode: 'manual', resolvedAudience,
    });
    if (validation.issues.length) throw new BatchDomainError('invalid_input', validation.issues.map(issue => issue.message).join('；'));
    if (patch.templateEntryId && validation.templateEntry) {
      template = viralTopicTemplateSnapshotOf(validation.templateEntry, validation.templateEntry.contentFingerprint);
    }
    const next = buildTopicPlanItem({
      draft: baseDraft, ctx, settings: doc.settings, platform: nextPlatform, template, voiceMode, audience,
      source: 'manual', editedByOperator: true,
      locked: patch.locked === undefined ? true : patch.locked === true,
      generation: current.generation, id: current.id, now, createdAt: current.createdAt,
    });
    doc.plans[index] = next;
    updatedId = next.id;
  });
  const view = result.view;
  const plan = view.plans.find(item => item.id === updatedId)!;
  const stalePlanIds = staleIdsOf(view);
  return {
    view, plan,
    impact: {
      changed: ['plan'], affectedPlanIds: [updatedId], stalePlanIds,
      notes: ['只更新这一条选题；其主卖点/仍适用的候选与其他选题、人工修改保持不重排'],
    },
  };
}

export function deleteViralTopicPlanItem(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; planId: string;
}): { view: ViralTopicPlanView; impact: ViralTopicPlanImpact; planId: string } {
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc }) => {
    const index = doc.plans.findIndex(item => item.id === input.planId);
    if (index < 0) throw new BatchDomainError('not_found', '选题不存在或已删除');
    doc.plans.splice(index, 1);
  });
  const view = result.view;
  const stalePlanIds = staleIdsOf(view);
  return {
    view, planId: input.planId,
    impact: {
      changed: ['plans'], affectedPlanIds: [input.planId], stalePlanIds,
      notes: ['只删除指定选题；其他选题、候选、人工修改与锁定项保持不变，不自动重排或补位'],
    },
  };
}

// ---------------------------------------------------------------------------
// 显式重排 / 批量调整（范围明确；锁定/人工项给出冲突提示且不改）
// ---------------------------------------------------------------------------

export interface ViralTopicBulkConflict { planId: string; reason: string; }

export interface ViralTopicBulkResult {
  view: ViralTopicPlanView;
  impact: ViralTopicPlanImpact;
  conflicts: ViralTopicBulkConflict[];
  affectedPlanIds: string[];
}

export function bulkViralTopicPlans(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number;
  action: 'reorder' | 'apply_settings' | 'reassign_audiences';
  scope?: 'unlocked' | 'planIds';
  planIds?: string[];
  order?: string[];
  audienceIds?: string[];
  audienceAssignments?: Array<{ planId: string; audienceId: string }>;
}): ViralTopicBulkResult {
  const conflicts: ViralTopicBulkConflict[] = [];
  let affectedPlanIds: string[] = [];
  let changed: string[] = [];
  const notes: string[] = [];
  const result = commitDocument(db, projectId, batchId, input.expectedRevision, ({ doc, ctx, now }) => {
    const scopeIds: string[] = input.scope === 'planIds'
      ? unique((input.planIds ?? input.audienceAssignments?.map(item => item.planId) ?? input.order ?? []).map(id => String(id)))
      : [];
    if (input.scope === 'planIds' && !scopeIds.length) {
      throw new BatchDomainError('invalid_input', '批量调整必须明确范围：请提供要调整的 planIds');
    }
    for (const id of scopeIds) {
      if (!doc.plans.some(plan => plan.id === id)) throw new BatchDomainError('not_found', `选题「${id}」不存在或已删除`);
    }
    const inScope = (plan: ViralTopicPlanItem): boolean =>
      input.scope === 'planIds' ? scopeIds.includes(plan.id) : true;
    const isEligible = (plan: ViralTopicPlanItem): boolean => !plan.locked && !plan.editedByOperator && plan.source === 'ai';

    if (input.action === 'reorder') {
      changed = ['planOrder'];
      // 显式重排顺序（全部或指定范围）；锁定/人工项保持原位并给冲突提示。
      const order = input.order ?? [];
      if (!order.length) {
        // 没有给顺序时按平台分组稳定重排未锁定项，锁定项保持原位。
        affectedPlanIds = [];
      } else {
        if (new Set(order).size !== order.length || order.length !== doc.plans.length
          || order.some(id => !doc.plans.some(plan => plan.id === id))) {
          throw new BatchDomainError('invalid_input', '重排顺序必须恰好包含当前全部选题 id，且不重复');
        }
        const byId = new Map(doc.plans.map(plan => [plan.id, plan]));
        for (const plan of doc.plans) {
          if (!isEligible(plan)) {
            const before = doc.plans.findIndex(item => item.id === plan.id);
            const after = order.indexOf(plan.id);
            if (before !== after) conflicts.push({ planId: plan.id, reason: '已锁定/人工修改的选题保持原位，不参与自动重排' });
          }
        }
        const nextOrder: ViralTopicPlanItem[] = new Array(doc.plans.length);
        const lockedPositions = new Map<number, ViralTopicPlanItem>();
        doc.plans.forEach((plan, index) => { if (!isEligible(plan)) lockedPositions.set(index, plan); });
        for (const [index, plan] of lockedPositions) nextOrder[index] = plan;
        const movable = order.map(id => byId.get(id)!).filter(plan => isEligible(plan));
        let cursor = 0;
        for (let index = 0; index < nextOrder.length; index += 1) {
          if (nextOrder[index]) continue;
          nextOrder[index] = movable[cursor++]!;
        }
        const beforeIds = doc.plans.map(plan => plan.id);
        doc.plans = nextOrder;
        affectedPlanIds = doc.plans.filter((plan, index) => beforeIds[index] !== plan.id).map(plan => plan.id);
        if (!affectedPlanIds.length) notes.push('顺序未变化');
      }
    } else if (input.action === 'apply_settings') {
      changed = ['template', 'voiceMode'];
      const usedCounts = new Map<string, number>();
      for (const plan of doc.plans) bumpMap(usedCounts, plan.template.entryId);
      for (let index = 0; index < doc.plans.length; index += 1) {
        const plan = doc.plans[index]!;
        if (!inScope(plan)) continue;
        if (!isEligible(plan)) {
          conflicts.push({ planId: plan.id, reason: '已锁定/人工修改的选题不改模板或声音方式快照' });
          continue;
        }
        let template = plan.template;
        if (plan.template.entryId !== doc.settings.templateEntryIdsByPlatform[plan.platform]?.[0]) {
          const allowed = allowedTemplatesForPlatform(plan.platform, doc.settings, ctx);
          if (doc.settings.templateEntryIdsByPlatform[plan.platform]?.length) {
            const entry = allowed[0];
            if (!entry) { conflicts.push({ planId: plan.id, reason: `「${plan.platform}」没有可用模板` }); continue; }
            template = viralTopicTemplateSnapshotOf(entry, entry.contentFingerprint);
          } else if (plan.voiceMode === doc.settings.voiceMode) {
            continue;
          }
        }
        const draft: ViralTopicSuggestionDraft = {
          index, platform: plan.platform, audienceKey: null, audienceId: plan.audience.id,
          templateEntryId: template.entryId, scene: plan.scene, painPoint: plan.painPoint,
          buyerQuestion: plan.buyerQuestion, primaryPointId: plan.primaryPointId,
          auxiliaryPointIds: [...plan.auxiliaryPointIds], selectedFactIds: [...plan.selectedFactIds],
          howProductSolves: plan.howProductSolves, benefit: plan.benefit, angle: plan.angle,
          candidateMaterialCodes: [],
          uncertainties: [...plan.uncertainties],
        };
        doc.plans[index] = buildTopicPlanItem({
          draft, ctx, settings: doc.settings, platform: plan.platform, template,
          voiceMode: doc.settings.voiceMode, audience: plan.audience, source: plan.source,
          editedByOperator: plan.editedByOperator, locked: plan.locked, generation: plan.generation,
          id: plan.id, now, createdAt: plan.createdAt,
        });
        affectedPlanIds.push(plan.id);
      }
      notes.push('批量应用设置只更新未锁定 AI 选题的模板/声音方式快照；锁定、人工修改与候选内容保持；其他选题不重排');
    } else if (input.action === 'reassign_audiences') {
      changed = ['audience'];
      const audienceById = new Map(doc.audiences.map(record => [record.id, record]));
      const globalIds = unique((input.audienceIds ?? []).map(id => String(id)));
      for (const id of globalIds) if (!audienceById.has(id)) throw new BatchDomainError('invalid_input', `人群「${id}」不存在或已删除`);
      const targets = input.audienceAssignments?.length ? input.audienceAssignments
        : doc.plans.filter(inScope).map((plan, index) => ({ planId: plan.id, audienceId: globalIds[index % Math.max(1, globalIds.length)] ?? '' }));
      if (!targets.length) throw new BatchDomainError('invalid_input', '请提供要重排的人群分配（audienceAssignments）或 audienceIds');
      for (const target of targets) {
        const plan = doc.plans.find(item => item.id === target.planId);
        if (!plan) throw new BatchDomainError('not_found', `选题「${target.planId}」不存在或已删除`);
        if (!inScope(plan)) continue;
        if (!isEligible(plan)) {
          conflicts.push({ planId: plan.id, reason: '已锁定/人工修改的选题不参与人群重排' });
          continue;
        }
        const record = audienceById.get(target.audienceId);
        if (!record) throw new BatchDomainError('invalid_input', `人群「${target.audienceId}」不存在或已删除`);
        if (!record.scene || !record.painPoint || !record.buyerQuestion || !record.angle) {
          conflicts.push({ planId: plan.id, reason: `人群「${record.name}」缺少场景/痛点/买家问题/切入角度，重排不能只换称呼；请补充人群资料或重新生成选题建议` });
          continue;
        }
        const snapshot = planAudienceSnapshotOf(record, audienceSourceFor(record, doc.settings, 'assigned'));
        const draft: ViralTopicSuggestionDraft = {
          index: doc.plans.indexOf(plan), platform: plan.platform, audienceKey: null, audienceId: record.id,
          templateEntryId: plan.template.entryId, scene: record.scene, painPoint: record.painPoint,
          buyerQuestion: record.buyerQuestion, primaryPointId: plan.primaryPointId,
          auxiliaryPointIds: [...plan.auxiliaryPointIds], selectedFactIds: [...plan.selectedFactIds],
          howProductSolves: plan.howProductSolves, benefit: plan.benefit, angle: record.angle,
          candidateMaterialCodes: [],
          uncertainties: [...plan.uncertainties],
        };
        const otherPlans = doc.plans.filter(item => item.id !== plan.id);
        const validation = validateDraftPlan(draft, {
          ctx, settings: doc.settings, audiences: doc.audiences, existingPlans: otherPlans, mode: 'generated',
          resolvedAudience: { snapshot, nameForDuplicate: record.name },
        });
        if (validation.issues.length) {
          conflicts.push({ planId: plan.id, reason: validation.issues.map(issue => issue.message).join('；') });
          continue;
        }
        const evidence = evidenceForFacts(draft.selectedFactIds, plan.platform, ctx);
        const next: ViralTopicPlanItem = {
          ...plan, updatedAt: now, audience: snapshot,
          scene: record.scene, painPoint: record.painPoint, buyerQuestion: record.buyerQuestion, angle: record.angle,
          selectedFacts: evidence.facts, footage: evidence.footage, candidates: evidence.candidates,
          evidenceStatus: evidence.evidenceStatus, uncertainties: unique([...plan.uncertainties, ...evidence.uncertainties]),
          boundary: evidence.boundary,
          snapshots: {
            libraryId: ctx.library?.id ?? null, libraryRevision: ctx.library?.revision ?? 0,
            summaryFingerprint: ctx.summaryFingerprint, requirementsFingerprint: ctx.requirementsFingerprint,
            materialRevision: ctx.evidence.materialRevision, materialScopeFingerprint: ctx.materialScopeFingerprint,
            inputFingerprint: ctx.evidenceFingerprint,
          },
        };
        doc.plans[doc.plans.indexOf(plan)] = next;
        affectedPlanIds.push(plan.id);
      }
      notes.push('显式重排只改未锁定 AI 选题的人群/场景/痛点/问题/角度；主卖点与仍适用的候选保留，锁定与人工修改项出冲突提示且不改');
    } else {
      throw new BatchDomainError('invalid_input', '不支持的批量调整动作');
    }
    doc.updatedAt = now;
  });
  const view = result.view;
  const stalePlanIds = staleIdsOf(view);
  if (!notes.length) notes.push('已按明确范围处理；未列出的选题、人工修改与候选保持不变');
  return {
    view, conflicts, affectedPlanIds,
    impact: { changed, affectedPlanIds, stalePlanIds, notes },
  };
}

// ---------------------------------------------------------------------------
// 生成选题建议（显式 POST 才调用文本模型；同输入幂等复用）
// ---------------------------------------------------------------------------

function modelIdentityOf(model: TextJsonModel): ViralTopicSuggestionModelIdentity {
  return { id: model.id, name: model.name, model: model.model };
}

function targetCountsOf(settings: ViralTopicPlanSettings): Record<ViralPlatform, number> {
  const counts = emptyPlatformRecord(0);
  for (const platform of VIRAL_PLATFORMS) counts[platform] = Math.max(0, Math.floor(Number(settings.platformCounts[platform]) || 0));
  return counts;
}

function synthesizedReuseRun(entry: ViralTopicPlanDocument['suggestionCache'][number], ctx: TopicPlanContext,
  settings: ViralTopicPlanSettings, doc: ViralTopicPlanDocument, promptVersion: string): ViralTopicSuggestionRun {
  const requestedByPlatform = targetCountsOf(settings);
  const requestedTotal = VIRAL_PLATFORMS.reduce((sum, platform) => sum + requestedByPlatform[platform], 0);
  return {
    id: entry.runId, state: 'completed', inputFingerprint: entry.inputFingerprint, promptVersion,
    model: entry.model, startedAt: entry.generatedAt, updatedAt: entry.generatedAt, leaseExpiresAt: null,
    progress: {
      phase: 'done', requestedTotal, requestedByPlatform, generatedByPlatform: {},
      accepted: entry.counts.acceptedNew, rejected: entry.rejected, reusedExisting: entry.counts.reusedExisting,
    },
    counts: entry.counts, issues: [], message: entry.message, generatedAt: entry.generatedAt,
    partial: entry.partial, replaceUnlocked: false,
    snapshot: {
      libraryId: ctx.library?.id ?? null, libraryRevision: ctx.library?.revision ?? 0,
      summaryFingerprint: ctx.summaryFingerprint, requirementsFingerprint: ctx.requirementsFingerprint,
      materialRevision: ctx.evidence.materialRevision, materialScopeFingerprint: ctx.materialScopeFingerprint,
      settingsFingerprint: viralTopicSettingsFingerprint(settings),
      audienceFingerprint: audienceFingerprintOf(doc.audiences, settings),
      checksFingerprint: ctx.checksFingerprint, toGenerateByPlatform: {},
    },
  };
}

function buildPromptInput(ctx: TopicPlanContext, settings: ViralTopicPlanSettings, doc: ViralTopicPlanDocument,
  toGenerateByPlatform: Record<ViralPlatform, number>, replaceUnlocked: boolean): ViralTopicPromptInput {
  const requestedPlatforms = VIRAL_PLATFORMS.filter(platform => (settings.platformCounts[platform] ?? 0) > 0);
  const keptForPrompt = replaceUnlocked
    ? doc.plans.filter(plan => plan.locked || plan.editedByOperator || plan.source === 'manual')
    : doc.plans;
  return {
    taskProductName: ctx.productName,
    facts: ctx.checkedFacts.map(fact => ({
      id: fact.factId, title: fact.title, factText: fact.factText, evidenceQuote: fact.evidenceQuote,
      detail: fact.detail, limits: fact.limits, applicableModels: fact.applicableModels,
      footageByPlatform: Object.fromEntries(requestedPlatforms.map(platform => [
        platform, promptFootageForFact(fact.factId, platform, ctx),
      ])),
    })),
    platformRequests: requestedPlatforms.map(platform => ({
      platform, requestedCount: settings.platformCounts[platform] ?? 0,
      missingCount: toGenerateByPlatform[platform] ?? 0,
      templates: allowedTemplatesForPlatform(platform, settings, ctx).slice(0, 24).map(entry => ({
        entryId: entry.id, scriptCode: entry.scriptCode, name: entry.name, title: entry.title,
      })),
    })),
    audienceMode: settings.audienceMode,
    assignedAudiences: settings.audienceMode === 'assigned'
      ? settings.assignedAudienceIds.map(id => doc.audiences.find(record => record.id === id))
        .filter((record): record is ViralTopicAudienceRecord => Boolean(record))
        .map(record => ({
          id: record.id, name: record.name, scene: record.scene, painPoint: record.painPoint,
          buyerQuestion: record.buyerQuestion, angle: record.angle, primaryPointId: record.primaryPointId,
        }))
      : [],
    existingPlans: keptForPrompt.map(plan => ({
      id: plan.id, platform: plan.platform, audienceName: plan.audience.name, scene: plan.scene,
      painPoint: plan.painPoint, buyerQuestion: plan.buyerQuestion, angle: plan.angle, primaryPointId: plan.primaryPointId,
    })),
    voiceMode: settings.voiceMode,
  };
}

function feedbackOf(issues: readonly ViralTopicSuggestionIssue[]): string[] {
  return unique(issues.map(issue => issue.message)).slice(0, 12);
}

interface ValidatedAttempt {
  accepted: ViralTopicPlanItem[];
  rejected: Array<{ index: number; question: string; issues: ViralTopicSuggestionIssue[] }>;
  issues: ViralTopicSuggestionIssue[];
}

function normalizeViralTopicTopicAudienceKey(name: string, scene: string, painPoint: string): string {
  return `${normalizeViralTopicText(name)}|${normalizeViralTopicText(scene)}|${normalizeViralTopicText(painPoint)}`;
}

function materializeDraftAudience(audience: ViralTopicAudienceDraft, index: number,
  docAudiences: readonly ViralTopicAudienceRecord[], now: string): { record: ViralTopicAudienceRecord | null; issues: ViralTopicSuggestionIssue[] } {
  const issues: ViralTopicSuggestionIssue[] = [];
  const name = normalizeViralTopicAudienceName(audience.name);
  if (!name) issues.push({ index, code: 'audience_missing_name', message: `第 ${index + 1} 条选题的 AI 人群缺少名称`, field: 'audience.name' });
  if (!audience.scene.trim() && !audience.painPoint.trim()) {
    issues.push({ index, code: 'audience_incomplete', message: `第 ${index + 1} 条选题的 AI 人群缺少生活场景与痛点，不能只给一个称呼`, field: 'audience.scene' });
  }
  if (issues.length) return { record: null, issues };
  const key = normalizeViralTopicTopicAudienceKey(name, audience.scene, audience.painPoint);
  const existing = docAudiences.find(record => record.source === 'ai'
    && normalizeViralTopicTopicAudienceKey(record.name, record.scene ?? '', record.painPoint ?? '') === key);
  const fields = {
    name, scene: audience.scene || null, painPoint: audience.painPoint || null,
    buyerQuestion: audience.buyerQuestion || null, angle: audience.angle || null,
    reasoning: audience.reasoning || null, uncertainties: [...audience.uncertainties],
  };
  if (existing) {
    const unchanged = existing.name === fields.name && existing.scene === fields.scene && existing.painPoint === fields.painPoint
      && existing.buyerQuestion === fields.buyerQuestion && existing.angle === fields.angle && existing.reasoning === fields.reasoning;
    return { record: unchanged ? existing : { ...existing, ...fields, updatedAt: now }, issues };
  }
  const id = `aud_ai_${sha256(key).slice(0, 24)}`;
  const previous = docAudiences.find(record => record.id === id);
  if (previous) return { record: { ...previous, ...fields, updatedAt: now }, issues };
  return {
    record: {
      id, ...fields, source: 'ai', primaryPointId: audience.primaryPointId || null,
      supportingFactIds: audience.primaryPointId ? [audience.primaryPointId] : [],
      isHypothesis: true, hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE,
      createdAt: now, updatedAt: now,
    },
    issues,
  };
}

function validateAttempt(drafts: ReturnType<typeof normalizeViralTopicSuggestionDraft>, input: {
  ctx: TopicPlanContext; doc: ViralTopicPlanDocument; settings: ViralTopicPlanSettings;
  toGenerateByPlatform: Record<ViralPlatform, number>; replaceUnlocked: boolean; run: ViralTopicSuggestionRun;
  now: string;
}): ValidatedAttempt {
  const { ctx, doc, settings, toGenerateByPlatform, replaceUnlocked, run, now } = input;
  const accepted: ViralTopicPlanItem[] = [];
  const rejected: ValidatedAttempt['rejected'] = [];
  const rejectedIssues: ViralTopicSuggestionIssue[] = [];
  const acceptedByPlatform = emptyPlatformRecord(0);
  const existingForDup: ViralTopicPlanItem[] = replaceUnlocked
    ? doc.plans.filter(plan => plan.locked || plan.editedByOperator || plan.source === 'manual')
    : [...doc.plans];
  const usedCounts = new Map<string, number>();
  for (const plan of doc.plans) bumpMap(usedCounts, plan.template.entryId);
  const audiencesByKey = new Map<string, ViralTopicAudienceDraft>();
  for (const audience of drafts.audiences) audiencesByKey.set(audience.key, audience);

  for (const draft of drafts.plans) {
    const index = draft.index;
    const issues: ViralTopicSuggestionIssue[] = [];
    const reject = () => {
      rejected.push({ index, question: draft.buyerQuestion, issues });
      rejectedIssues.push(...issues);
    };
    let resolvedAudience: ResolvedAudience | null = null;
    const platformOk = Boolean(draft.platform && (toGenerateByPlatform[draft.platform] ?? 0) > 0);
    if (!draft.platform) {
      issues.push({ index, code: 'invalid_platform', message: `第 ${index + 1} 条选题缺少合法平台（淘宝信息流/抖音/小红书/详情页）`, field: 'platform' });
    } else if (!platformOk) {
      issues.push({ index, code: 'platform_not_requested', message: `第 ${index + 1} 条选题的平台「${draft.platform}」不在本次需要补齐的范围内`, field: 'platform' });
    } else if (acceptedByPlatform[draft.platform] >= (toGenerateByPlatform[draft.platform] ?? 0)) {
      issues.push({ index, code: 'over_requested', message: `第 ${index + 1} 条选题超出「${draft.platform}」请求条数：不凑数，已跳过`, field: 'platform' });
    }
    if (platformOk) {
      if (settings.audienceMode === 'assigned') {
        if (draft.audienceId && settings.assignedAudienceIds.includes(draft.audienceId)) {
          const record = doc.audiences.find(item => item.id === draft.audienceId);
          if (record) {
            resolvedAudience = {
              snapshot: planAudienceSnapshotOf(record, audienceSourceFor(record, settings, 'assigned')),
              nameForDuplicate: record.name,
            };
          }
        }
        if (!resolvedAudience) {
          issues.push({ index, code: 'audience_not_assigned', message: `第 ${index + 1} 条选题必须使用指定集合里的人群（audienceId）`, field: 'audienceId' });
        }
      } else {
        const audience = draft.audienceKey ? audiencesByKey.get(draft.audienceKey) : undefined;
        if (!audience) {
          issues.push({ index, code: 'audience_missing', message: `第 ${index + 1} 条选题引用了不存在的 AI 人群 key「${draft.audienceKey ?? '空'}」`, field: 'audienceKey' });
        } else {
          const materialized = materializeDraftAudience(audience, index, doc.audiences, now);
          issues.push(...materialized.issues);
          if (audience.primaryPointId && !isPrimaryFact(ctx, audience.primaryPointId)) {
            issues.push({ index, code: 'audience_fact_unavailable', message: `第 ${index + 1} 条选题的 AI 人群引用了未勾选/不适用的事实「${audience.primaryPointId}」`, field: 'audience.primaryPointId' });
          }
          if (materialized.record) {
            resolvedAudience = {
              snapshot: planAudienceSnapshotOf(materialized.record, 'ai_auto'),
              nameForDuplicate: materialized.record.name,
            };
          }
        }
      }
    }
    if (issues.length) { reject(); continue; }
    const validation = validateDraftPlan(draft, {
      ctx, settings, audiences: doc.audiences, existingPlans: [...existingForDup, ...accepted],
      mode: 'generated', resolvedAudience,
    });
    issues.push(...validation.issues);
    if (issues.length) { reject(); continue; }
    const platform = draft.platform!;
    const templateEntry = draft.templateEntryId ? validation.templateEntry : pickTemplate(platform, settings, ctx, usedCounts);
    if (!templateEntry) {
      issues.push({ index, code: 'no_templates', message: `「${platform}」没有可用模板`, field: 'templateEntryId' });
      reject();
      continue;
    }
    const selectedFactIds = draft.selectedFactIds.length
      ? draft.selectedFactIds : unique([draft.primaryPointId, ...draft.auxiliaryPointIds].filter(Boolean));
    const plan = buildTopicPlanItem({
      draft: {
        ...draft, selectedFactIds,
        auxiliaryPointIds: draft.auxiliaryPointIds.filter(id => id && id !== draft.primaryPointId),
      },
      ctx, settings, platform,
      template: viralTopicTemplateSnapshotOf(templateEntry, templateEntry.contentFingerprint),
      voiceMode: settings.voiceMode, audience: resolvedAudience!.snapshot,
      source: 'ai', editedByOperator: false, locked: false,
      generation: { runId: run.id, promptVersion: run.promptVersion, model: run.model }, now,
    });
    accepted.push(plan);
    acceptedByPlatform[platform] += 1;
    bumpMap(usedCounts, templateEntry.id);
  }
  return { accepted, rejected, issues: rejectedIssues };
}

const activeAborts = new WeakMap<Database.Database, Map<string, AbortController>>();
function abortMapOf(db: Database.Database): Map<string, AbortController> {
  let map = activeAborts.get(db);
  if (!map) { map = new Map(); activeAborts.set(db, map); }
  return map;
}

type BeginGeneration =
  | { kind: 'reuse'; doc: ViralTopicPlanDocument; revision: number; run: ViralTopicSuggestionRun }
  | { kind: 'running'; doc: ViralTopicPlanDocument; revision: number; run: ViralTopicSuggestionRun }
  | { kind: 'noop'; doc: ViralTopicPlanDocument; revision: number; run: ViralTopicSuggestionRun; message: string }
  | {
      kind: 'started'; doc: ViralTopicPlanDocument; revision: number; run: ViralTopicSuggestionRun;
      ctx: TopicPlanContext; toGenerateByPlatform: Record<ViralPlatform, number>; promptInput: ViralTopicPromptInput;
    };

export async function generateViralTopicSuggestions(db: Database.Database, projectId: string, batchId: string,
  input: GenerateViralTopicSuggestionsInput, model: TextJsonModel, signal?: AbortSignal): Promise<ViralTopicSuggestionOutcome> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后再生成选题建议');
  const expected = assertExpectedRevision(input.expectedRevision);
  const modelIdentity = modelIdentityOf(model);
  const promptVersion = VIRAL_TOPIC_SUGGEST_PROMPT_VERSION;
  const replaceUnlocked = input.replaceUnlocked === true;
  const beginNow = nowIso();

  const begin = db.transaction((): BeginGeneration => {
    assertEditable(db, projectId, batchId);
    assertTopicPlanTable(db);
    const loaded = loadDocument(db, projectId, batchId, beginNow);
    if (loaded.revision !== expected) {
      throw new BatchDomainError('conflict', `选题计划已更新（当前修订 ${loaded.revision}），请刷新后重试`);
    }
    const doc = loaded.doc;
    const settings = doc.settings;
    const ctx = collectTopicContext(db, projectId, batchId);
    const currentInput = runInputFingerprint(ctx, settings, doc.audiences, modelIdentity, promptVersion, replaceUnlocked);

    const existing = doc.suggestionRun;
    if (existing && existing.state === 'running' && existing.inputFingerprint === currentInput
      && existing.leaseExpiresAt && existing.leaseExpiresAt > beginNow) {
      return { kind: 'running', doc, revision: loaded.revision, run: existing };
    }
    if (input.retry !== true) {
      for (let index = doc.suggestionCache.length - 1; index >= 0; index -= 1) {
        const entry = doc.suggestionCache[index]!;
        if (entry.inputFingerprint !== currentInput) continue;
        if (entry.otherPlanSignature !== otherPlanSignature(doc.plans, entry.runId)) continue;
        return { kind: 'reuse', doc, revision: loaded.revision, run: synthesizedReuseRun(entry, ctx, settings, doc, promptVersion) };
      }
    }

    const gaps = computeGaps(ctx, settings, doc.plans);
    const blocking = gaps.filter(gap => gap.severity === 'blocking').map(gap => gap.message);
    if (blocking.length) throw new BatchDomainError('conflict', blocking.join('；'));

    const kept = replaceUnlocked
      ? doc.plans.filter(plan => plan.locked || plan.editedByOperator || plan.source === 'manual')
      : doc.plans;
    const toGenerateByPlatform = emptyPlatformRecord(0);
    let totalToGenerate = 0;
    for (const platform of VIRAL_PLATFORMS) {
      const requested = Math.max(0, Math.floor(Number(settings.platformCounts[platform]) || 0));
      toGenerateByPlatform[platform] = Math.max(0, requested - kept.filter(plan => plan.platform === platform).length);
      totalToGenerate += toGenerateByPlatform[platform];
    }
    const requestedByPlatform = targetCountsOf(settings);
    const requestedTotal = VIRAL_PLATFORMS.reduce((sum, platform) => sum + requestedByPlatform[platform], 0);
    const baseSnapshot = {
      libraryId: ctx.library?.id ?? null, libraryRevision: ctx.library?.revision ?? 0,
      summaryFingerprint: ctx.summaryFingerprint, requirementsFingerprint: ctx.requirementsFingerprint,
      materialRevision: ctx.evidence.materialRevision, materialScopeFingerprint: ctx.materialScopeFingerprint,
      settingsFingerprint: viralTopicSettingsFingerprint(settings),
      audienceFingerprint: audienceFingerprintOf(doc.audiences, settings),
      checksFingerprint: ctx.checksFingerprint, toGenerateByPlatform: { ...toGenerateByPlatform },
    };
    const progressBase = emptyViralTopicSuggestionProgress(settings.platformCounts);
    if (totalToGenerate === 0) {
      const run: ViralTopicSuggestionRun = {
        id: `tpgen_${randomUUID()}`, state: 'completed', inputFingerprint: currentInput, promptVersion,
        model: modelIdentity, startedAt: beginNow, updatedAt: beginNow, leaseExpiresAt: null,
        progress: { ...progressBase, phase: 'done', accepted: 0 },
        counts: { requested: requestedTotal, acceptedNew: 0, rejected: 0, reusedExisting: kept.length },
        issues: [],
        message: '当前计划条数已满足：未调用模型生成新选题。如需重新生成未锁定 AI 选题，请显式替换未锁定；调整平台条数后可再生成',
        generatedAt: beginNow, partial: false, replaceUnlocked, snapshot: baseSnapshot,
      };
      doc.suggestionRun = run;
      doc.updatedAt = beginNow;
      writeDocument(db, projectId, batchId, loaded.row, doc, loaded.revision + 1, beginNow);
      return { kind: 'noop', doc, revision: loaded.revision + 1, run, message: run.message! };
    }
    const promptInput = buildPromptInput(ctx, settings, doc, toGenerateByPlatform, replaceUnlocked);
    const run: ViralTopicSuggestionRun = {
      id: `tpgen_${randomUUID()}`, state: 'running', inputFingerprint: currentInput, promptVersion,
      model: modelIdentity, startedAt: beginNow, updatedAt: beginNow,
      leaseExpiresAt: new Date(Date.now() + VIRAL_TOPIC_SUGGEST_LEASE_MS).toISOString(),
      progress: { ...progressBase, phase: 'preparing' },
      counts: { requested: requestedTotal, acceptedNew: 0, rejected: 0, reusedExisting: kept.length },
      issues: [], message: null, generatedAt: null, partial: false, replaceUnlocked, snapshot: baseSnapshot,
    };
    doc.suggestionRun = run;
    doc.updatedAt = beginNow;
    writeDocument(db, projectId, batchId, loaded.row, doc, loaded.revision + 1, beginNow);
    return { kind: 'started', doc, revision: loaded.revision + 1, run, ctx, toGenerateByPlatform, promptInput };
  }).immediate();

  if (begin.kind === 'reuse') {
    const view = buildView(db, projectId, batchId);
    const ctxNow = collectTopicContext(db, projectId, batchId);
    const run = decorateRun(begin.run, ctxNow, view.settings, begin.doc, nowIso());
    return { view, run, reused: true, stale: false, started: false, message: '复用同一输入的已有选题建议：未重复调用模型' };
  }
  if (begin.kind === 'running') {
    const view = buildView(db, projectId, batchId);
    const ctxNow = collectTopicContext(db, projectId, batchId);
    return { view, run: decorateRun(begin.run, ctxNow, view.settings, begin.doc, nowIso()), reused: false, stale: false, started: false, message: '已有同一输入的生成正在进行：不重复调用模型' };
  }
  if (begin.kind === 'noop') {
    const view = buildView(db, projectId, batchId);
    return { view, run: view.suggestionRun, reused: false, stale: false, started: false, message: begin.message };
  }

  const { run, ctx, toGenerateByPlatform, promptInput, doc: startDoc } = begin;
  let ownedRevision = begin.revision;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason); else signal?.addEventListener('abort', onOuterAbort, { once: true });
  const active = abortMapOf(db);
  active.set(run.id, controller);

  const updateProgress = (patch: Partial<ViralTopicSuggestionProgress>): boolean => {
    const now = nowIso();
    try {
      const nextRevision = db.transaction(() => {
        const loaded = loadDocument(db, projectId, batchId, now);
        const current = loaded.doc.suggestionRun;
        if (!current || current.id !== run.id || current.state !== 'running') return null;
        loaded.doc.suggestionRun = { ...current, progress: { ...current.progress, ...patch }, updatedAt: now };
        loaded.doc.updatedAt = now;
        writeDocument(db, projectId, batchId, loaded.row, loaded.doc, loaded.revision + 1, now);
        return loaded.revision + 1;
      }).immediate();
      if (nextRevision === null) return false;
      ownedRevision = nextRevision;
      return true;
    } catch {
      return true;
    }
  };

  const settleFailure = (state: 'failed' | 'cancelled', message: string, issues: ViralTopicSuggestionIssue[] = []): void => {
    const now = nowIso();
    try {
      db.transaction(() => {
        assertTopicPlanTable(db);
        const loaded = loadDocument(db, projectId, batchId, now);
        const current = loaded.doc.suggestionRun;
        if (!current || current.id !== run.id || current.state !== 'running') return;
        loaded.doc.suggestionRun = {
          ...current, state, message, issues: issues.length ? issues : current.issues,
          updatedAt: now, leaseExpiresAt: null, progress: { ...current.progress, phase: 'done' },
        };
        loaded.doc.updatedAt = now;
        writeDocument(db, projectId, batchId, loaded.row, loaded.doc, loaded.revision + 1, now);
      }).immediate();
    } catch { /* 失败原因仍由调用方返回 */ }
  };

  let feedback: string[] = [];
  let lastIssues: ViralTopicSuggestionIssue[] = [];
  try {
    for (let attempt = 0; attempt < VIRAL_TOPIC_SUGGEST_MAX_ATTEMPTS; attempt += 1) {
      if (controller.signal.aborted) throw new Error('生成选题建议已停止');
      if (!updateProgress({ phase: 'calling_model' })) {
        const view = buildView(db, projectId, batchId);
        return { view, run: view.suggestionRun, reused: false, stale: true, started: true, message: view.suggestionRun?.message ?? '这次生成已被替换或停止' };
      }
      const prompt = buildViralTopicSuggestionPrompt({
        ...promptInput,
        ...(attempt > 0 && feedback.length ? { validationFeedback: feedback } : {}),
      });
      const raw = await model.complete({ systemPrompt: prompt.systemPrompt, userPrompt: prompt.userPrompt, signal: controller.signal });
      if (controller.signal.aborted) throw new Error('生成选题建议已停止');
      if (!updateProgress({ phase: 'validating' })) {
        const view = buildView(db, projectId, batchId);
        return { view, run: view.suggestionRun, reused: false, stale: true, started: true, message: view.suggestionRun?.message ?? '这次生成已被替换或停止' };
      }
      const drafts = normalizeViralTopicSuggestionDraft(raw);
      const attemptNow = nowIso();
      const validated = validateAttempt(drafts, {
        ctx, doc: startDoc, settings: startDoc.settings, toGenerateByPlatform, replaceUnlocked, run, now: attemptNow,
      });
      lastIssues = validated.issues;
      if (validated.accepted.length === 0) {
        feedback = feedbackOf(validated.issues);
        if (!feedback.length) feedback = ['没有输出符合 outputContract 的选题计划；请返回 JSON 对象'];
        if (attempt === VIRAL_TOPIC_SUGGEST_MAX_ATTEMPTS - 1) {
          const reason = feedback.slice(0, 4).join('；');
          settleFailure('failed', `生成选题建议未通过检查：${reason}；已有计划与人工修改保留，可重试`, validated.issues);
          const view = buildView(db, projectId, batchId);
          return { view, run: view.suggestionRun, reused: false, stale: false, started: true, message: view.suggestionRun?.message ?? reason };
        }
        continue;
      }
      const settleNow = nowIso();
      const committed = db.transaction(() => {
        assertTopicPlanTable(db);
        const loaded = loadDocument(db, projectId, batchId, settleNow);
        const currentRun = loaded.doc.suggestionRun;
        if (!currentRun || currentRun.id !== run.id || currentRun.state !== 'running') return { kind: 'superseded' as const };
        const freshCtx = collectTopicContext(db, projectId, batchId);
        const freshInput = runInputFingerprint(freshCtx, loaded.doc.settings, loaded.doc.audiences, modelIdentity, promptVersion, replaceUnlocked);
        if (loaded.revision !== ownedRevision || freshInput !== run.inputFingerprint) {
          const staleNow = nowIso();
          loaded.doc.suggestionRun = {
            ...currentRun, state: 'failed', updatedAt: staleNow, leaseExpiresAt: null,
            message: '输入或计划在生成期间已更新：本次结果已过期并丢弃；已有计划与人工修改保留，可重新生成',
            issues: validated.issues, progress: { ...currentRun.progress, phase: 'done' },
          };
          loaded.doc.updatedAt = staleNow;
          writeDocument(db, projectId, batchId, loaded.row, loaded.doc, loaded.revision + 1, staleNow);
          return { kind: 'stale' as const };
        }
        const replaceable = (plan: ViralTopicPlanItem): boolean => plan.source === 'ai' && !plan.locked && !plan.editedByOperator
          && (loaded.doc.settings.platformCounts[plan.platform] ?? 0) > 0;
        const basePlans = replaceUnlocked ? loaded.doc.plans.filter(plan => !replaceable(plan)) : [...loaded.doc.plans];
        loaded.doc.plans = [...basePlans, ...validated.accepted];
        const byId = new Map(loaded.doc.audiences.map(record => [record.id, record]));
        for (const plan of validated.accepted) {
          const snapshot = plan.audience;
          const existing = byId.get(snapshot.id);
          if (snapshot.origin === 'custom' && existing) continue;
          const base: ViralTopicAudienceRecord = existing ?? {
            id: snapshot.id, name: snapshot.name, source: 'ai', scene: snapshot.scene, painPoint: snapshot.painPoint,
            buyerQuestion: snapshot.buyerQuestion, angle: snapshot.angle, primaryPointId: null,
            reasoning: snapshot.reasoning, uncertainties: [...snapshot.uncertainties], supportingFactIds: [],
            isHypothesis: true, hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE,
            createdAt: settleNow, updatedAt: settleNow,
          };
          byId.set(snapshot.id, {
            ...base, name: snapshot.name, scene: snapshot.scene, painPoint: snapshot.painPoint,
            buyerQuestion: snapshot.buyerQuestion, angle: snapshot.angle, reasoning: snapshot.reasoning,
            uncertainties: [...snapshot.uncertainties], updatedAt: snapshot.profileUpdatedAt ?? settleNow,
          });
        }
        loaded.doc.audiences = [...byId.values()];
        const targetByPlatform = targetCountsOf(loaded.doc.settings);
        const missing = VIRAL_PLATFORMS.reduce((sum, platform) => sum + (toGenerateByPlatform[platform] ?? 0), 0);
        const acceptedNew = validated.accepted.length;
        const rejectedCount = validated.rejected.length;
        const partial = acceptedNew < missing || rejectedCount > 0;
        const issues = validated.issues.slice(0, 20);
        const reasonText = feedbackOf(validated.issues).slice(0, 4).join('；');
        const message = partial
          ? `已生成 ${acceptedNew} 条选题建议（本次可补 ${missing} 条，还差 ${Math.max(0, missing - acceptedNew)} 条）：未凑数${reasonText ? `；${reasonText}` : ''}。可调整卖点/人群/条数，或只写已就绪选题`
          : `已生成 ${acceptedNew} 条选题建议`;
        const generatedByPlatform: Record<string, number> = {};
        for (const platform of VIRAL_PLATFORMS) generatedByPlatform[platform] = validated.accepted.filter(plan => plan.platform === platform).length;
        const finished: ViralTopicSuggestionRun = {
          ...currentRun, state: 'completed', updatedAt: settleNow, leaseExpiresAt: null, generatedAt: settleNow,
          progress: {
            ...currentRun.progress, phase: 'done', requestedByPlatform: targetByPlatform, generatedByPlatform,
            accepted: acceptedNew, rejected: rejectedCount, reusedExisting: loaded.doc.plans.length - acceptedNew,
          },
          counts: { requested: VIRAL_PLATFORMS.reduce((sum, platform) => sum + targetByPlatform[platform], 0), acceptedNew, rejected: rejectedCount, reusedExisting: loaded.doc.plans.length - acceptedNew },
          issues, message, partial,
        };
        loaded.doc.suggestionRun = finished;
        loaded.doc.suggestionCache = [...loaded.doc.suggestionCache.slice(-7), {
          inputFingerprint: run.inputFingerprint,
          otherPlanSignature: otherPlanSignature(loaded.doc.plans, run.id),
          runId: run.id, generatedAt: settleNow, acceptedNew, rejected: rejectedCount,
          model: modelIdentity, message, partial, counts: finished.counts,
        }];
        loaded.doc.updatedAt = settleNow;
        writeDocument(db, projectId, batchId, loaded.row, loaded.doc, loaded.revision + 1, settleNow);
        return { kind: 'committed' as const, message };
      }).immediate();
      const view = buildView(db, projectId, batchId);
      return {
        view, run: view.suggestionRun, reused: false, stale: committed.kind !== 'committed', started: true,
        message: committed.kind === 'committed' ? committed.message : (view.suggestionRun?.message ?? '本次结果未写入当前计划'),
      };
    }
    const view = buildView(db, projectId, batchId);
    return { view, run: view.suggestionRun, reused: false, stale: false, started: true, message: view.suggestionRun?.message ?? null };
  } catch (error) {
    const cancelled = controller.signal.aborted || (error instanceof Error && /已停止|abort/i.test(error.message));
    const reason = error instanceof Error ? error.message.slice(0, 300) : '模型调用失败';
    settleFailure(cancelled ? 'cancelled' : 'failed',
      cancelled ? '已停止生成选题建议：已有计划与人工修改保留，可显式重试' : `生成选题建议失败：${reason}；已有计划与人工修改保留，可重试`,
      lastIssues);
    const view = buildView(db, projectId, batchId);
    return { view, run: view.suggestionRun, reused: false, stale: false, started: true, message: view.suggestionRun?.message ?? reason };
  } finally {
    active.delete(run.id);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

export function cancelViralTopicSuggestionRun(db: Database.Database, projectId: string, batchId: string, input: {
  expectedRevision: number; runId: string;
}): { view: ViralTopicPlanView; cancelled: boolean; run: ViralTopicSuggestionRunView | null } {
  const expected = assertExpectedRevision(input.expectedRevision);
  const now = nowIso();
  db.transaction(() => {
    assertProject(db, projectId);
    if (!topicTableExists(db)) throw new BatchDomainError('not_found', '这次生成不存在或已结束');
    const loaded = loadDocument(db, projectId, batchId, now);
    if (loaded.revision !== expected) throw new BatchDomainError('conflict', `选题计划已更新（当前修订 ${loaded.revision}），请刷新后重试`);
    const run = loaded.doc.suggestionRun;
    if (!run || run.id !== input.runId) throw new BatchDomainError('not_found', '这次生成不存在或已结束，请刷新查看');
    if (run.state !== 'running') throw new BatchDomainError('conflict', '这次生成已经结束，请刷新查看');
    loaded.doc.suggestionRun = {
      ...run, state: 'cancelled', updatedAt: now, leaseExpiresAt: null,
      message: '已停止生成选题建议：已有计划与人工修改保留，可显式重试', progress: { ...run.progress, phase: 'done' },
    };
    loaded.doc.updatedAt = now;
    writeDocument(db, projectId, batchId, loaded.row, loaded.doc, loaded.revision + 1, now);
  }).immediate();
  abortMapOf(db).get(input.runId)?.abort(new Error('用户已停止生成选题建议'));
  const view = buildView(db, projectId, batchId);
  return { view, cancelled: true, run: view.suggestionRun };
}
