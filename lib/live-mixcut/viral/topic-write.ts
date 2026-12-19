/**
 * 工单 10：按选题策划写稿的运行引擎。
 *
 * 复用 07/05 的正式落库结构（同一 `live_mixcut_viral_write_runs` / `live_mixcut_viral_scripts`，
 * 审稿/配镜/确认/生成设置直接读同一批表）与 ADR 0011 的单稿 + 最多一次局部修补规则
 *（`writeViralCopy`）。本模块只新增「按选题计划冻结 / 逐计划状态 / 范围覆盖保护 /
 * 单条重写与撤销」这些 10 的行为；旧 `/viral/write-runs` 运行保持原样。
 *
 * 数据全部落在既有 SQLite 行的 JSON 字段（ADR 0012 不新增表）：
 * - run.frozenJson: source='topic-plan'、topicPlanRevision、计划快照、统一素材/口播快照；
 * - run.templatePlanJson: 每个新写计划项（copyIndex→planId、冻结快照、口播预分配等）；
 * - scripts.notesJson: 计划回读字段 + topicPlanId/topicInputFingerprint/manualEdited/
 *   rewritePrevious（单条重写前快照，供撤销）/attempts 等。
 */
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { assertFormulaBatch } from '../formula/collection-store.ts';
import { BatchDomainError } from '../errors.ts';
import { AnalysisPermitPool } from '../formula/analysis-concurrency.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import {
  VIRAL_DEFAULT_DURATIONS, VIRAL_PLATFORMS, isDouyinTemplateCode, isViralPlatformUsable, type ViralPlatform,
} from './platforms.ts';
import { parseJson, platformVoiceLines } from './common.ts';
import {
  createViralMaterialSnapshot, readViralMaterialCatalog, isViralMaterialSnapshot,
  type ViralMaterialItem, type ViralMaterialSnapshot,
} from './material-catalog.ts';
import {
  VIRAL_COPY_PROMPT_VERSION, COPY_MAX_CALLS, ViralCopyError, copiesTooSimilar,
  describeViralModelFailure, writeViralCopy,
  type ViralCopyResult, type ViralCopySellingPoint, type ViralCopyTemplateInput,
  type ViralCopyWarning,
} from './copywriter.ts';
import {
  COPY_PLAN_VERSION, type ViralCopyBuyerQuestion, type ViralCopyCandidateAction, type ViralCopyCoverage,
  type ViralCopyEndingIntent, type ViralCopyPlanEvidenceRef,
} from './copy-plan.ts';
import {
  VIRAL_WRITE_DEFAULT_CONCURRENCY, VIRAL_WRITE_MAX_CONCURRENCY, VIRAL_WRITE_MAX_SCRIPTS,
} from './write-estimate.ts';
import {
  assignVoiceSlots, buildPlatformVoiceSlots, deductVoiceSlots, relatedDouyinVoiceLines, voiceOccupationsOf,
  type ViralVoiceCandidate, type ViralVoiceSlot,
} from './voice-quota.ts';
import { readViralTemplateStyleCache, writeViralTemplateStyleCache } from './templates.ts';
import { readViralPointFilterCache, writeViralPointFilterCache } from './point-filter-cache.ts';
import type { ViralCopyStyleAnalysis } from './copywriter.ts';
import {
  VIRAL_TOPIC_EVIDENCE_STATUS_LABELS, VIRAL_TOPIC_PLAN_VERSION, VIRAL_TOPIC_VOICE_MODE_LABELS,
  viralTopicPlanHasTextBasis,
  type ViralTopicVoiceMode,
} from './topic-plan.ts';
import {
  readViralTopicPlanView, type ViralTopicPlanItemView, type ViralTopicPlanView, type ViralTopicPlanWriteSnapshot,
} from './topic-plan-store.ts';
import type { ViralTopicCopyContext } from './topic-copy-check.ts';

const RUN_LEASE_MS = 90_000;

// ---------------------------------------------------------------------------
// 对外类型
// ---------------------------------------------------------------------------

export type ViralTopicWriteMode = 'append' | 'replace';

export interface ViralTopicWriteStartInput {
  expectedRevision: number;
  planIds: string[];
  providerId: string;
  /** append=保留已有稿，只补缺失/失败/快照已变的计划；replace=覆盖所选计划的已有稿（需确认）。 */
  mode?: ViralTopicWriteMode;
  confirmOverwrite?: boolean;
  confirmManualOverwrite?: boolean;
}

export interface ViralTopicWritePlanItem {
  copyIndex: number;
  planId: string;
  platform: ViralPlatform;
  templateEntryId: string;
  templateName: string;
  templateFingerprint: string;
  inputFingerprint: string;
  snapshot: ViralTopicPlanWriteSnapshot;
  voiceMode: ViralTopicVoiceMode;
  voiceOver?: ViralVoiceSlot | null;
  focusPointId?: string;
  planVersion: typeof COPY_PLAN_VERSION;
  primaryPointId: string;
  buyerQuestion: ViralCopyBuyerQuestion;
  evidenceRefs: ViralCopyPlanEvidenceRef[];
  candidateActions: ViralCopyCandidateAction[];
  ending: ViralCopyEndingIntent;
  coverage: ViralCopyCoverage;
  topicContext: ViralTopicCopyContext;
  /** replace 模式：新稿成功后要隐藏（deleted=1）的旧稿 copyIndex（本次运行的序号）。 */
  replaceCopyIndexes?: number[];
  replacementRevisions?: string[];
}

export interface ViralTopicWriteFrozen {
  structureVersion: string;
  source: 'topic-plan';
  topicPlanRevision: number;
  startMode: ViralTopicWriteMode;
  planVersion: typeof COPY_PLAN_VERSION;
  sellingPointLibraryId: string | null;
  sellingPointRevision: number;
  points: Array<ViralCopySellingPoint & { id: string }>;
  materialRevision: number;
  materialSnapshot: ViralMaterialSnapshot;
  voLines: string[];
  voLinesByPlatform?: Partial<Record<ViralPlatform, string[]>>;
  copies: number;
  durations: Record<string, number>;
  platformCounts: Record<string, number>;
  model: { providerId: string; providerName: string; model: string };
  promptVersion: string;
  templateSnapshots: Record<string, ViralCopyTemplateInput>;
  templateCategory?: string;
  topicPlan: {
    revision: number;
    mode: ViralTopicWriteMode;
    requestedPlanIds: string[];
    skippedPlanIds: string[];
    planSnapshots: Record<string, ViralTopicPlanWriteSnapshot>;
  };
}

export interface ViralTopicWriteStats {
  templateAnalyses: number;
  pointFilters: number;
  drafts: number;
  draftRefetches: number;
  repairs: number;
  networkRetries: number;
  total: number;
  templateCacheHits: number;
  pointFilterCacheHits: number;
}

export interface ViralTopicWriteCounts {
  total: number;
  ready: number;
  failed: number;
  queued: number;
  writing: number;
}

export interface ViralTopicWriteRunError {
  copyIndex: number;
  platform: string;
  code: string;
  message: string;
  planId?: string;
}

export interface ViralTopicWriteRunView {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  source: 'topic-plan';
  topicPlanRevision: number | null;
  startMode: ViralTopicWriteMode | null;
  counts: ViralTopicWriteCounts;
  errors: ViralTopicWriteRunError[];
  callCount: number;
  stats: ViralTopicWriteStats;
  message: string | null;
  startedAt: string;
  updatedAt: string;
  model: { providerId?: string; providerName?: string; model?: string } | null;
  skippedPlanIds: string[];
  requestedPlanIds: string[];
  settingCopies: number;
}

export interface ViralTopicWritePlanProgress {
  copyIndex: number;
  planId: string | null;
  platform: string;
  state: 'queued' | 'writing' | 'repairing' | 'ready' | 'failed' | 'cancelled';
  label: string;
  title: string;
  firstSentence: string;
  bodyText: string;
  buyerQuestion: string;
  audienceName: string;
  templateName: string;
  voiceMode: string;
  copies: number;
  attempts: number;
  callCount: number;
  maxCalls: number;
  errorMessage: string | null;
  errorCode: string | null;
  warnings: ViralCopyWarning[];
  manualEdited: boolean;
  canUndoRewrite: boolean;
  updatedAt: string;
  inputFingerprint: string | null;
  topicPlanId: string | null;
  snapshot: ViralTopicPlanWriteSnapshot | null;
  replaceCopyIndexes: number[];
  carried: boolean;
}

export interface ViralTopicWriteOverview {
  source: 'topic-plan';
  run: ViralTopicWriteRunView | null;
  plans: ViralTopicWritePlanProgress[];
  counts: ViralTopicWriteCounts & { plans: number; plansReady: number; plansFailed: number; skipped: number };
  errors: ViralTopicWriteRunError[];
  skippedPlanIds: string[];
  topicPlanRevision: number | null;
  notice: string | null;
  reused?: boolean;
  started?: boolean;
}

// ---------------------------------------------------------------------------
// 行读取
// ---------------------------------------------------------------------------

interface RunRow {
  id: string; projectId: string; batchId: string; sellingPointLibraryId: string | null;
  state: 'running' | 'completed' | 'failed' | 'cancelled'; phase: string;
  settingsJson: string; frozenJson: string; templatePlanJson: string; countsJson: string;
  errorsJson: string; callCount: number; statsJson: string; message: string | null;
  startedAt: string; updatedAt: string;
}

interface ScriptRow {
  id: string; runId: string; projectId: string; batchId: string; templateEntryId: string | null;
  templateSnapshotJson: string; platform: string; copyIndex: number; ordinal: number;
  status: 'queued' | 'writing' | 'ready' | 'failed' | 'deleted'; title: string;
  coverTitleJson: string; bodyText: string; linesJson: string; notesJson: string;
  callCount: number; errorMessage: string | null; createdAt: string; updatedAt: string;
}

interface DraftNotes extends Partial<{
  planVersion: typeof COPY_PLAN_VERSION; primaryPointId: string; buyerQuestion: ViralCopyBuyerQuestion;
  evidenceRefs: ViralCopyPlanEvidenceRef[]; candidateActions: ViralCopyCandidateAction[];
  ending: ViralCopyEndingIntent; coverage: ViralCopyCoverage;
  note: string; warnings: ViralCopyWarning[]; planChecks: ViralCopyWarning[];
  voiceOver: ViralVoiceSlot | null; focusPointId?: string; questionId?: string;
}> {
  topicPlanId?: string;
  topicPlanRevision?: number;
  topicInputFingerprint?: string;
  attempts?: number;
  manualEdited?: boolean;
  manualEditedAt?: string;
  rewritePrevious?: RewriteSnapshot;
  [key: string]: unknown;
}

interface RewriteSnapshot {
  savedAt: string;
  title: string;
  bodyText: string;
  coverTitleJson: string;
  linesJson: string;
  notesJson: string;
  updatedAt: string;
}

function emptyCounts(): ViralTopicWriteCounts {
  return { total: 0, ready: 0, failed: 0, queued: 0, writing: 0 };
}

function emptyStats(): ViralTopicWriteStats {
  return {
    templateAnalyses: 0, pointFilters: 0, drafts: 0, draftRefetches: 0, repairs: 0, networkRetries: 0,
    total: 0, templateCacheHits: 0, pointFilterCacheHits: 0,
  };
}

function statsOf(value: string): ViralTopicWriteStats {
  const parsed = parseJson<Partial<ViralTopicWriteStats>>(value, {});
  const stats = emptyStats();
  for (const key of Object.keys(stats) as Array<keyof ViralTopicWriteStats>) {
    stats[key] = Math.max(0, Math.floor(Number(parsed[key]) || 0));
  }
  stats.total = stats.templateAnalyses + stats.pointFilters + stats.drafts + stats.draftRefetches
    + stats.repairs + stats.networkRetries;
  return stats;
}

function isTopicFrozen(value: unknown): value is ViralTopicWriteFrozen {
  return Boolean(value) && typeof value === 'object'
    && (value as { source?: unknown }).source === 'topic-plan'
    && Boolean((value as { topicPlan?: unknown }).topicPlan);
}

function latestRunRow(db: Database.Database, projectId: string, batchId: string): RunRow | null {
  return (db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1`)
    .get(projectId, batchId) as RunRow | undefined) ?? null;
}

function runRowById(db: Database.Database, projectId: string, batchId: string, runId: string): RunRow {
  const row = db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE id=? AND projectId=? AND batchId=?`).get(runId, projectId, batchId) as RunRow | undefined;
  if (!row) throw new BatchDomainError('not_found', '这次写稿运行不存在');
  return row;
}

function scriptRowsOfRun(db: Database.Database, runId: string): ScriptRow[] {
  return db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0
    ORDER BY copyIndex ASC, ordinal ASC, id ASC`).all(runId) as ScriptRow[];
}

/** 最近一次写稿运行是否来自选题策划写稿（旧写稿返回 false）。 */
export function isViralTopicWriteRun(db: Database.Database, projectId: string, batchId: string): boolean {
  const row = latestRunRow(db, projectId, batchId);
  if (!row) return false;
  return isTopicFrozen(parseJson<unknown>(row.frozenJson, null));
}

/** 上次运行没正常结束（应用关闭/租约过期）：标为已停止，写到一半的份次放回排队。 */
function settleInterruptedRuns(db: Database.Database, projectId: string, batchId: string): void {
  const threshold = new Date(Date.now() - RUN_LEASE_MS).toISOString();
  const rows = db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? AND state='running' AND updatedAt<?`).all(projectId, batchId, threshold) as RunRow[];
  for (const row of rows) {
    db.transaction(() => {
      db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'`)
        .run('上次写稿没有正常结束（应用可能已关闭），已标为停止；可点「继续写」只补没写完的', new Date().toISOString(), row.id);
      db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=? WHERE runId=? AND status='writing'`)
        .run(new Date().toISOString(), row.id);
      db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
        .run(JSON.stringify(recomputeCounts(db, row.id)), row.id);
    }).immediate();
  }
}

function assertNoRunningRun(db: Database.Database, projectId: string, batchId: string): void {
  const threshold = new Date(Date.now() - RUN_LEASE_MS).toISOString();
  const row = db.prepare(`SELECT id FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? AND state='running' AND updatedAt>? LIMIT 1`)
    .get(projectId, batchId, threshold) as { id: string } | undefined;
  if (row) throw new BatchDomainError('conflict', '这个批次正在写脚本，请等待完成或先停止');
}

function recomputeCounts(db: Database.Database, runId: string): ViralTopicWriteCounts {
  const rows = db.prepare(`SELECT copyIndex,status FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0`)
    .all(runId) as Array<{ copyIndex: number; status: string }>;
  const byCopy = new Map<number, string[]>();
  for (const row of rows) {
    const list = byCopy.get(row.copyIndex) ?? [];
    list.push(row.status);
    byCopy.set(row.copyIndex, list);
  }
  const counts = emptyCounts();
  counts.total = byCopy.size;
  for (const statuses of byCopy.values()) {
    if (statuses.every(status => status === 'ready')) counts.ready += 1;
    else if (statuses.some(status => status === 'failed')) counts.failed += 1;
    else if (statuses.some(status => status === 'writing')) counts.writing += 1;
    else counts.queued += 1;
  }
  return counts;
}

function recordRequest(db: Database.Database, runId: string, kind: string): void {
  db.transaction(() => {
    const row = db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string } | undefined;
    if (!row) return;
    const stats = statsOf(row.statsJson);
    if (kind === 'template_analysis') stats.templateAnalyses += 1;
    else if (kind === 'point_filter') stats.pointFilters += 1;
    else if (kind === 'draft') stats.drafts += 1;
    else if (kind === 'draft_refetch') stats.draftRefetches += 1;
    else if (kind === 'repair') stats.repairs += 1;
    else stats.networkRetries += 1;
    stats.total += 1;
    db.prepare('UPDATE live_mixcut_viral_write_runs SET statsJson=?,callCount=callCount+1 WHERE id=?')
      .run(JSON.stringify(stats), runId);
  }).immediate();
}

function recordPreparationCacheHit(db: Database.Database, runId: string, kind: 'template_analysis' | 'point_filter'): void {
  db.transaction(() => {
    const row = db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string } | undefined;
    if (!row) return;
    const stats = statsOf(row.statsJson);
    if (kind === 'template_analysis') stats.templateCacheHits += 1;
    else stats.pointFilterCacheHits += 1;
    db.prepare('UPDATE live_mixcut_viral_write_runs SET statsJson=? WHERE id=?').run(JSON.stringify(stats), runId);
  }).immediate();
}

function recordError(db: Database.Database, runId: string, copyIndex: number, platform: string,
  code: string, message: string, planId?: string): void {
  const row = db.prepare('SELECT errorsJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(runId) as { errorsJson: string } | undefined;
  if (!row) return;
  const errors = parseJson<ViralTopicWriteRunError[]>(row.errorsJson, []).filter(error => error.copyIndex !== copyIndex);
  errors.push({ copyIndex, platform, code, message, ...(planId ? { planId } : {}) });
  errors.sort((left, right) => left.copyIndex - right.copyIndex);
  db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=? WHERE id=?').run(JSON.stringify(errors), runId);
}

// ---------------------------------------------------------------------------
// 快照 → 写稿上下文 / 键
// ---------------------------------------------------------------------------

function templateOfSnapshot(snapshot: ViralTopicPlanWriteSnapshot): ViralCopyTemplateInput {
  const template = snapshot.plan.template;
  return {
    id: template.entryId, scriptCode: template.scriptCode, category: template.category,
    subCategory: template.subCategory, name: template.name, title: template.title,
    refText: template.refText, structureText: template.structureText,
    structureSummary: template.structureSummary, contentFingerprint: template.contentFingerprint,
  };
}

function topicContextOf(snapshot: ViralTopicPlanWriteSnapshot): ViralTopicCopyContext {
  const plan = snapshot.plan;
  return {
    planId: plan.id, planRevision: snapshot.revision, planSource: plan.source, platform: plan.platform,
    scene: plan.scene, painPoint: plan.painPoint, buyerQuestion: plan.buyerQuestion, angle: plan.angle,
    howProductSolves: plan.howProductSolves, benefit: plan.benefit,
    primaryPointId: plan.primaryPointId,
    primaryPointTitle: plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId)?.title
      ?? plan.selectedFacts[0]?.title ?? plan.primaryPointId,
    auxiliaryPoints: plan.auxiliaryPointIds.map(id => {
      const fact = plan.selectedFacts.find(item => item.factId === id);
      return { id, title: fact?.title ?? id, factText: fact?.factText ?? '' };
    }),
    audience: {
      id: plan.audience.id, name: plan.audience.name, origin: plan.audience.origin,
      source: plan.audience.source, isHypothesis: plan.audience.isHypothesis,
      hypothesisNote: plan.audience.hypothesisNote,
    },
    voiceMode: plan.voiceMode, voiceModeLabel: snapshot.voiceModeLabel || VIRAL_TOPIC_VOICE_MODE_LABELS[plan.voiceMode],
    copies: snapshot.copies, uncertainties: [...plan.uncertainties],
    boundary: { ...plan.boundary }, evidenceStatus: plan.evidenceStatus,
    staleReasons: [...snapshot.staleReasons],
    facts: plan.selectedFacts.map(fact => ({
      factId: fact.factId, title: fact.title, factText: fact.factText, evidenceQuote: fact.evidenceQuote,
      detail: fact.detail, limits: fact.limits.map(limit => ({ kind: limit.kind, text: limit.text })),
      applicableModels: [...fact.applicableModels], evidenceRefs: fact.evidenceRefs.map(ref => ({ ...ref })),
      source: fact.source,
    })),
    candidates: plan.candidates.map(candidate => ({
      materialCode: candidate.materialCode, factId: candidate.factId, requirementText: candidate.requirementText,
      subject: candidate.subject, part: candidate.part, direction: candidate.direction,
      observedAction: candidate.observedAction, result: candidate.result,
      usableInUs: candidate.usableInUs, usableOutUs: candidate.usableOutUs,
      evidenceFrames: [...candidate.evidenceFrames], evidenceTimesUs: [...candidate.evidenceTimesUs],
      supportReasons: [...candidate.supportReasons], reasons: [...candidate.reasons],
    })),
  };
}

function pointsOfSnapshot(snapshot: ViralTopicPlanWriteSnapshot): Array<ViralCopySellingPoint & { id: string }> {
  const plan = snapshot.plan;
  const allCandidates = plan.candidates;
  return plan.selectedFacts.map(fact => {
    const candidates = allCandidates.filter(candidate => candidate.factId === fact.factId);
    return {
      id: fact.factId,
      title: fact.title,
      factText: fact.factText,
      detail: fact.detail,
      evidenceQuote: fact.evidenceQuote,
      evidence: fact.evidenceQuote,
      limits: fact.limits.map(limit => ({ kind: limit.kind, text: limit.text })),
      applicableModels: [...fact.applicableModels],
      hasFootage: candidates.length ? true : null,
      materialCodes: [...new Set(candidates.map(candidate => candidate.materialCode))],
      footageVerified: allCandidates.length > 0,
      verificationStatus: candidates.length ? 'verified_candidates' : 'unknown',
    };
  });
}

function evidenceRefsOfSnapshot(snapshot: ViralTopicPlanWriteSnapshot): ViralCopyPlanEvidenceRef[] {
  const plan = snapshot.plan;
  return plan.selectedFacts.map((fact, index) => {
    const candidates = plan.candidates.filter(candidate => candidate.factId === fact.factId);
    const hasOriginal = Boolean(String(fact.factText ?? '').trim() || String(fact.evidenceQuote ?? '').trim());
    return {
      index: index + 1, pointId: fact.factId, title: fact.title, factText: fact.factText ?? '',
      evidenceQuote: fact.evidenceQuote ?? '', detail: fact.detail ?? '',
      limits: fact.limits.map(limit => ({ kind: limit.kind, text: limit.text })),
      applicableModels: [...fact.applicableModels],
      hasFootage: candidates.length ? true : null,
      materialCodes: [...new Set(candidates.map(candidate => candidate.materialCode))],
      verificationStatus: candidates.length ? 'verified_candidates' : 'unknown',
      source: hasOriginal ? (fact.source === 'derived' ? 'derived' : 'detail') : 'derived',
    };
  });
}

function candidateActionsOfSnapshot(snapshot: ViralTopicPlanWriteSnapshot): ViralCopyCandidateAction[] {
  const plan = snapshot.plan;
  return plan.candidates.map((candidate, index) => {
    const id = `tp:${candidate.materialCode}:${index + 1}`;
    const actionText = candidate.observedAction ?? '';
    const kind: ViralCopyCandidateAction['kind'] = /(放进|放入|放回|拿起|取出|拿出|推开|拉开|盖上|掀开|放到|放在)/.test(actionText)
      ? 'transition' : 'state';
    const description = [actionText, candidate.direction, candidate.result, candidate.requirementText]
      .filter(Boolean).join('；');
    return {
      id, materialCode: candidate.materialCode, assetId: candidate.assetId,
      contentFingerprint: candidate.contentFingerprint, factId: candidate.factId, kind,
      subject: candidate.subject ?? candidate.requirementText, location: candidate.part,
      action: candidate.observedAction, description,
      beforeStates: [], afterStates: [], startUs: null, doneUs: null,
      observedFromUs: candidate.usableInUs ?? 0, endUs: candidate.usableOutUs ?? 0,
      evidenceTimesUs: [...candidate.evidenceTimesUs], uncertainReasons: [...candidate.reasons],
      evidenceVersion: 'topic-plan-candidate/1',
      usableInUs: candidate.usableInUs, usableOutUs: candidate.usableOutUs,
    };
  });
}

/** 每条计划输入指纹：改一条计划只改它的指纹，其他计划同输入不重复计费。 */
export function viralTopicDraftFingerprint(snapshot: ViralTopicPlanWriteSnapshot,
  model: { id: string; model: string }): string {
  const plan = snapshot.plan;
  const durationSec = Number(snapshot.settings?.durations?.[plan.platform] ?? VIRAL_DEFAULT_DURATIONS[plan.platform]);
  const canonical = {
    version: 'viral-topic-draft-input/1',
    promptVersion: VIRAL_COPY_PROMPT_VERSION,
    planId: plan.id, source: plan.source, platform: plan.platform,
    template: plan.template, voiceMode: plan.voiceMode,
    audience: plan.audience, scene: plan.scene, painPoint: plan.painPoint,
    buyerQuestion: plan.buyerQuestion, angle: plan.angle, primaryPointId: plan.primaryPointId,
    auxiliaryPointIds: plan.auxiliaryPointIds, selectedFactIds: plan.selectedFactIds,
    facts: plan.selectedFacts.map(fact => ({
      factId: fact.factId, title: fact.title, factText: fact.factText, evidenceQuote: fact.evidenceQuote,
      detail: fact.detail, limits: fact.limits, applicableModels: fact.applicableModels,
      libraryId: fact.libraryId, libraryRevision: fact.libraryRevision, source: fact.source,
      evidenceRefs: fact.evidenceRefs,
    })),
    howProductSolves: plan.howProductSolves, benefit: plan.benefit,
    candidates: plan.candidates.map(candidate => ({
      materialCode: candidate.materialCode, factId: candidate.factId, requirementText: candidate.requirementText,
      subject: candidate.subject, part: candidate.part, direction: candidate.direction,
      observedAction: candidate.observedAction, result: candidate.result,
      usableInUs: candidate.usableInUs, usableOutUs: candidate.usableOutUs,
      evidenceFrames: candidate.evidenceFrames, evidenceTimesUs: candidate.evidenceTimesUs,
      reasons: candidate.reasons,
    })),
    evidenceStatus: plan.evidenceStatus, uncertainties: plan.uncertainties, boundary: plan.boundary,
    stale: snapshot.stale, staleReasons: snapshot.staleReasons,
    durationSec,
    model: { id: model.id, model: model.model },
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function snapshotFromViewPlan(view: ViralTopicPlanView, plan: ViralTopicPlanItemView): ViralTopicPlanWriteSnapshot {
  return {
    version: VIRAL_TOPIC_PLAN_VERSION, projectId: view.projectId, batchId: view.batchId,
    revision: view.revision, frozen: true, plan, facts: plan.selectedFacts, footage: plan.footage,
    candidates: plan.candidates, platform: plan.platform, template: plan.template, voiceMode: plan.voiceMode,
    voiceModeLabel: view.labels.voiceMode[plan.voiceMode] ?? VIRAL_TOPIC_VOICE_MODE_LABELS[plan.voiceMode],
    audience: plan.audience, copies: view.settings.copies, settings: view.settings,
    stale: plan.stale, staleReasons: plan.staleReasons,
  };
}

function buildPlanItemFields(snapshot: ViralTopicPlanWriteSnapshot, model: { id: string; model: string },
  context: ViralTopicCopyContext): Omit<ViralTopicWritePlanItem, 'copyIndex' | 'voiceOver' | 'replaceCopyIndexes'> {
  const plan = snapshot.plan;
  const evidenceRefs = evidenceRefsOfSnapshot(snapshot);
  const primaryFact = plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId) ?? plan.selectedFacts[0];
  const buyerQuestion: ViralCopyBuyerQuestion = {
    id: `tq:${plan.id}`, pointId: plan.primaryPointId, topic: primaryFact?.title ?? plan.primaryPointId,
    text: plan.buyerQuestion,
    source: primaryFact?.source === 'detail' ? 'detail' : 'derived',
    evidenceQuote: primaryFact?.evidenceQuote ?? '',
  };
  const template = templateOfSnapshot(snapshot);
  return {
    planId: plan.id, platform: plan.platform, templateEntryId: template.id ?? plan.template.entryId,
    templateName: template.name, templateFingerprint: template.contentFingerprint ?? '',
    inputFingerprint: viralTopicDraftFingerprint(snapshot, model), snapshot,
    voiceMode: plan.voiceMode, focusPointId: isDouyinTemplateCode(template.scriptCode) ? plan.primaryPointId : undefined,
    planVersion: COPY_PLAN_VERSION, primaryPointId: plan.primaryPointId, buyerQuestion,
    evidenceRefs, candidateActions: candidateActionsOfSnapshot(snapshot),
    ending: { kind: 'action_cta', questionId: buyerQuestion.id, textNeed: '最后一段末句给出明确行动引导', source: 'derived' },
    coverage: { complete: !plan.uncertainties.length && !snapshot.stale, reasons: [...plan.uncertainties, ...snapshot.staleReasons] },
    topicContext: context,
  };
}

/** 组装传给正式写稿器的输入（真实请求携带完整策划依据）。 */
function copyInputForItem(input: {
  item: ViralTopicWritePlanItem;
  frozen: ViralTopicWriteFrozen;
  materials: readonly ViralMaterialItem[];
  batchTexts: readonly string[];
  usedTitles: readonly string[];
  siblingVariants: readonly { title: string; excerpt: string }[];
  topicSiblings: readonly { copyIndex: number; text: string; planId?: string; audienceName?: string }[];
}) {
  const { item, frozen } = input;
  const template = templateOfSnapshot(item.snapshot);
  const platformMaterials = input.materials.filter(material => isViralPlatformUsable(material.platforms, item.platform));
  return {
    template, platform: item.platform,
    durationSec: Number(frozen.durations?.[item.platform] ?? VIRAL_DEFAULT_DURATIONS[item.platform]),
    sellingPoints: pointsOfSnapshot(item.snapshot),
    focusPointId: item.primaryPointId, primaryPointId: item.primaryPointId,
    planVersion: COPY_PLAN_VERSION, buyerQuestion: item.buyerQuestion, evidenceRefs: item.evidenceRefs,
    candidateActions: item.candidateActions, ending: item.ending, coverage: item.coverage,
    materials: platformMaterials,
    voLines: frozen.voLinesByPlatform?.[item.platform] ?? frozen.voLines ?? [],
    voiceOverAssignment: item.voiceMode === 'narration' ? null : (item.voiceOver ?? null),
    siblingVariants: input.siblingVariants, batchTexts: input.batchTexts, usedTitles: input.usedTitles,
    topicPlan: item.topicContext, topicSiblings: input.topicSiblings,
    sellingPointRevision: frozen.sellingPointRevision, materialRevision: frozen.materialRevision,
  };
}

function firstSentenceOf(text: string): string {
  const first = String(text ?? '').split(/\n|[。！？!?]/).map(part => part.trim()).find(Boolean) ?? '';
  return first.slice(0, 48);
}

function stripRewritePrevious(notesJson: string): string {
  const notes = parseJson<DraftNotes>(notesJson, {});
  if (!notes || typeof notes !== 'object') return '{}';
  delete (notes as Record<string, unknown>).rewritePrevious;
  return JSON.stringify(notes);
}

// ---------------------------------------------------------------------------
// 读总览 / 逐计划进度
// ---------------------------------------------------------------------------

export function readViralTopicWriteOverview(db: Database.Database, projectId: string, batchId: string): ViralTopicWriteOverview {
  settleInterruptedRuns(db, projectId, batchId);
  const row = latestRunRow(db, projectId, batchId);
  const empty: ViralTopicWriteOverview = {
    source: 'topic-plan', run: null, plans: [],
    counts: { ...emptyCounts(), plans: 0, plansReady: 0, plansFailed: 0, skipped: 0 },
    errors: [], skippedPlanIds: [], topicPlanRevision: null, notice: null,
  };
  if (!row) return empty;
  const frozenParsed = parseJson<unknown>(row.frozenJson, null);
  if (!isTopicFrozen(frozenParsed)) return empty;
  const frozen = frozenParsed;
  const items = parseJson<ViralTopicWritePlanItem[]>(row.templatePlanJson, []);
  const rows = scriptRowsOfRun(db, row.id);
  const errors = parseJson<ViralTopicWriteRunError[]>(row.errorsJson, []);
  const counts = parseJson<ViralTopicWriteCounts>(row.countsJson, emptyCounts());
  const stats = statsOf(row.statsJson);
  const snapshotMap: Record<string, ViralTopicPlanWriteSnapshot> = frozen.topicPlan?.planSnapshots ?? {};
  const itemByCopy = new Map(items.map(item => [item.copyIndex, item]));
  const groups = new Map<number, ScriptRow[]>();
  for (const script of rows) {
    const list = groups.get(script.copyIndex) ?? [];
    list.push(script);
    groups.set(script.copyIndex, list);
  }
  const plans: ViralTopicWritePlanProgress[] = [...groups.entries()].sort(([a], [b]) => a - b).map(([copyIndex, groupScripts]) => {
    const first = groupScripts[0]!;
    const notes = parseJson<DraftNotes>(first.notesJson, {});
    const item = itemByCopy.get(copyIndex);
    const planId = item?.planId ?? (typeof notes.topicPlanId === 'string' ? notes.topicPlanId : null);
    const revision = item?.snapshot.revision ?? (typeof notes.topicPlanRevision === 'number' ? notes.topicPlanRevision : null);
    const snapshot = item?.snapshot ?? (planId && revision !== null ? snapshotMap[`${planId}@${revision}`] ?? null : null);
    const statuses = groupScripts.map(script => script.status);
    let state: ViralTopicWritePlanProgress['state'];
    if (statuses.some(status => status === 'writing')) {
      state = notes.repairing === true ? 'repairing' : 'writing';
    } else if (statuses.every(status => status === 'ready')) {
      state = 'ready';
    } else if (statuses.some(status => status === 'failed')) {
      state = 'failed';
    } else if (row.state === 'cancelled') {
      state = 'cancelled';
    } else {
      state = 'queued';
    }
    const labels: Record<ViralTopicWritePlanProgress['state'], string> = {
      queued: row.state === 'cancelled' ? '已停止（待继续）' : '等待写稿',
      writing: '正在写稿', repairing: '正在局部修补', ready: '已写好', failed: '写作失败', cancelled: '已停止',
    };
    const error = errors.find(entry => entry.copyIndex === copyIndex) ?? null;
    const progress: ViralTopicWritePlanProgress = {
      copyIndex, planId, platform: first.platform, state, label: labels[state],
      title: first.title, firstSentence: firstSentenceOf(first.bodyText), bodyText: first.bodyText,
      buyerQuestion: snapshot?.plan.buyerQuestion ?? item?.buyerQuestion?.text ?? notes.buyerQuestion?.text ?? '',
      audienceName: snapshot?.plan.audience?.name ?? '',
      templateName: snapshot?.template?.name ?? item?.templateName ?? '',
      voiceMode: snapshot?.voiceModeLabel ?? '', copies: groupScripts.length,
      attempts: Math.max(0, Number(notes.attempts ?? 0)),
      callCount: Math.max(...groupScripts.map(script => Number(script.callCount) || 0)),
      maxCalls: COPY_MAX_CALLS,
      errorMessage: first.errorMessage ?? error?.message ?? null, errorCode: error?.code ?? null,
      warnings: Array.isArray(notes.warnings) ? notes.warnings : [],
      manualEdited: notes.manualEdited === true,
      canUndoRewrite: Boolean(notes.rewritePrevious),
      updatedAt: first.updatedAt, inputFingerprint: item?.inputFingerprint ?? (typeof notes.topicInputFingerprint === 'string' ? notes.topicInputFingerprint : null),
      topicPlanId: planId, snapshot, replaceCopyIndexes: item?.replaceCopyIndexes ?? [],
      carried: !item,
    };
    return progress;
  });
  const skippedPlanIds = frozen.topicPlan?.skippedPlanIds ?? [];
  const run: ViralTopicWriteRunView = {
    id: row.id, state: row.state, phase: row.phase, source: 'topic-plan',
    topicPlanRevision: frozen.topicPlanRevision ?? null, startMode: frozen.startMode ?? null,
    counts, errors, callCount: Number(row.callCount ?? 0), stats, message: row.message,
    startedAt: row.startedAt, updatedAt: row.updatedAt, model: frozen.model ?? null,
    skippedPlanIds, requestedPlanIds: frozen.topicPlan?.requestedPlanIds ?? Array.from(new Set(plans.map(plan => plan.planId).filter((id): id is string => Boolean(id)))),
    settingCopies: Number(frozen.copies ?? 1),
  };
  return {
    source: 'topic-plan', run, plans, counts: {
      ...counts, plans: plans.length,
      plansReady: plans.filter(plan => plan.state === 'ready').length,
      plansFailed: plans.filter(plan => plan.state === 'failed').length,
      skipped: skippedPlanIds.length,
    },
    errors, skippedPlanIds, topicPlanRevision: frozen.topicPlanRevision ?? null, notice: null,
  };
}

// ---------------------------------------------------------------------------
// 开始写稿（冻结选题 / 覆盖范围保护 / 幂等跳过）
// ---------------------------------------------------------------------------

interface CarriedGroup {
  oldCopyIndex: number;
  newCopyIndex: number;
  planId: string | null;
  platform: string;
  rows: ScriptRow[];
  manualEdited: boolean;
  inputFingerprint: string | null;
}

function groupCarriedRows(rows: readonly ScriptRow[]): CarriedGroup[] {
  const groups = new Map<number, ScriptRow[]>();
  for (const row of rows) {
    const list = groups.get(row.copyIndex) ?? [];
    list.push(row);
    groups.set(row.copyIndex, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([oldCopyIndex, groupRows]) => {
    const sorted = [...groupRows].sort((a, b) => a.ordinal - b.ordinal);
    const notes = parseJson<DraftNotes>(sorted[0]!.notesJson, {});
    return {
      oldCopyIndex, newCopyIndex: 0, planId: typeof notes.topicPlanId === 'string' && notes.topicPlanId ? notes.topicPlanId : null,
      platform: sorted[0]!.platform, rows: sorted, manualEdited: notes.manualEdited === true,
      inputFingerprint: typeof notes.topicInputFingerprint === 'string' && notes.topicInputFingerprint ? notes.topicInputFingerprint : null,
    };
  });
}

function preallocateTopicVoiceOvers(items: ViralTopicWritePlanItem[], carried: readonly CarriedGroup[],
  materials: readonly ViralMaterialItem[]): void {
  const platforms = [...new Set(items.map(item => item.platform))];
  for (const platform of platforms) {
    const platformMaterials = materials.filter(material => isViralPlatformUsable(material.platforms, platform));
    const slots = buildPlatformVoiceSlots(platformMaterials, platform);
    const occupied = voiceOccupationsOf(carried.filter(group => group.platform === platform)
      .map(group => group.rows[0]!), slots);
    const remaining = deductVoiceSlots(slots, occupied);
    const platformItems = items.filter(item => item.platform === platform);
    const mixed = platformItems.filter(item => item.voiceMode !== 'narration');
    const candidates: ViralVoiceCandidate[] = mixed.map(item => {
      const douyin = isDouyinTemplateCode(item.snapshot.template.scriptCode);
      const point = douyin && item.focusPointId
        ? pointsOfSnapshot(item.snapshot).find(entry => entry.id === item.focusPointId) : undefined;
      return {
        douyin, focusPointId: item.focusPointId,
        matchedVoiceLines: point
          ? relatedDouyinVoiceLines(slots.map(slot => slot.line), platformMaterials, point.relatedVoiceLines) : undefined,
      };
    });
    const assignments = assignVoiceSlots(remaining, candidates);
    mixed.forEach((item, index) => { item.voiceOver = assignments[index] ?? null; });
    for (const item of platformItems) {
      if (item.voiceMode === 'narration') item.voiceOver = null;
    }
  }
}

function normalizePlanIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length) throw new BatchDomainError('invalid_input', '没有要写的选题计划');
  const ids: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !value.trim()) throw new BatchDomainError('invalid_input', '选题计划标识格式不正确');
    if (!ids.includes(value)) ids.push(value);
  }
  if (ids.length > VIRAL_WRITE_MAX_SCRIPTS) {
    throw new BatchDomainError('invalid_input', `一次最多写 ${VIRAL_WRITE_MAX_SCRIPTS} 条，请分批写`);
  }
  return ids;
}

/**
 * 点击「AI 写脚本」后：校验当前策划修订与计划就绪 → 冻结每条计划快照 → 按范围/输入指纹
 * 决定保留/跳过/覆盖 → 落库并执行。返回写稿总览。
 */
export async function startViralTopicWriteRun(db: Database.Database, projectId: string, batchId: string,
  rawInput: Partial<ViralTopicWriteStartInput>, model: TextJsonModel, signal?: AbortSignal): Promise<ViralTopicWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  const planIds = normalizePlanIds(rawInput.planIds);
  const expectedRevision = Number(rawInput.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new BatchDomainError('invalid_input', '缺少当前选题策划修订号');
  }
  const mode: ViralTopicWriteMode = rawInput.mode === 'replace' ? 'replace' : 'append';

  const created = db.transaction((): { runId: string | null; reused: boolean; notice: string } => {
    assertFormulaBatch(db, projectId, batchId, true);
    const view = readViralTopicPlanView(db, projectId, batchId);
    if (view.revision !== expectedRevision) {
      throw new BatchDomainError('conflict', `选题策划已更新（当前修订 ${view.revision}），请刷新确认后再写稿`);
    }
    const snapshots: ViralTopicPlanWriteSnapshot[] = [];
    for (const planId of planIds) {
      const plan = view.plans.find(item => item.id === planId);
      if (!plan) throw new BatchDomainError('not_found', '选题已不存在或已删除，请刷新选题列表后再写稿');
      if (plan.stale) {
        throw new BatchDomainError('conflict',
          `选题「${plan.buyerQuestion}」的依据已更新/过期（${plan.staleReasons.join('；') || '需重新核对'}），请返回准备脚本复核后再写稿`);
      }
      // 有已核验文字事实时，缺镜/待核对/待对照也可以按「仅文字依据」写稿（不携带候选演示、不编造演示）；
      // 只有连文字事实依据都不足时才在这里拦截。
      if (!viralTopicPlanHasTextBasis(plan)) {
        throw new BatchDomainError('conflict',
          `选题「${plan.buyerQuestion}」缺少可用的文字事实依据（${VIRAL_TOPIC_EVIDENCE_STATUS_LABELS[plan.evidenceStatus] ?? plan.evidenceStatus}），不能写稿；请调整卖点、补拍或核实候选画面后再试`);
      }
      if (!String(plan.buyerQuestion ?? '').trim()) {
        throw new BatchDomainError('conflict', '选题缺少具体买家问题，请返回准备脚本补全后再写稿');
      }
      if (!plan.selectedFacts.length) {
        throw new BatchDomainError('conflict', '选题没有已选事实依据，不能写稿');
      }
      if (!plan.template?.refText || !plan.template?.name || !plan.template?.title) {
        throw new BatchDomainError('conflict', '选题的爆文模板快照不完整，请返回准备脚本重新选择模板');
      }
      snapshots.push(snapshotFromViewPlan(view, plan));
    }
    assertNoRunningRun(db, projectId, batchId);

    const previous = latestRunRow(db, projectId, batchId);
    const prevAll = previous ? db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0
      ORDER BY copyIndex ASC, ordinal ASC, id ASC`).all(previous.id) as ScriptRow[] : [];
    const prevReady = prevAll.filter(row => row.status === 'ready');
    const prevFrozen = previous ? parseJson<unknown>(previous.frozenJson, null) : null;
    const carriedGroups = groupCarriedRows(prevReady);
    carriedGroups.forEach((group, index) => { group.newCopyIndex = index + 1; });
    const carriedByPlan = new Map<string, CarriedGroup[]>();
    for (const group of carriedGroups) {
      if (!group.planId) continue;
      const list = carriedByPlan.get(group.planId) ?? [];
      list.push(group);
      carriedByPlan.set(group.planId, list);
    }

    const modelIdentity = { id: model.id, model: model.model };
    const newItems: ViralTopicWritePlanItem[] = [];
    const skippedPlanIds: string[] = [];
    let addedCopies = 0;
    const manualProtected: string[] = [];
    const overwriteTargets: string[] = [];

    for (const [index, snapshot] of snapshots.entries()) {
      const planId = planIds[index]!;
      const fingerprint = viralTopicDraftFingerprint(snapshot, modelIdentity);
      const existing = carriedByPlan.get(planId) ?? [];
      if (mode === 'append') {
        const match = existing.find(group => group.inputFingerprint === fingerprint);
        if (match) {
          // 份数只影响取镜。保留已审过的每份，追加缺少的份次，不再请求首稿。
          const source = match.rows[0]!;
          let ordinal = Math.max(...match.rows.map(row => row.ordinal));
          while (match.rows.length < snapshot.copies) {
            match.rows.push({ ...source, ordinal: ++ordinal });
            addedCopies++;
          }
          skippedPlanIds.push(planId);
          continue;
        }
      } else {
        if (existing.length) {
          overwriteTargets.push(snapshot.plan.buyerQuestion);
          if (existing.some(group => group.manualEdited)) manualProtected.push(snapshot.plan.buyerQuestion);
        }
      }
      const context = topicContextOf(snapshot);
      const fields = buildPlanItemFields(snapshot, modelIdentity, context);
      const copyIndex = carriedGroups.length + newItems.length + 1;
      const item: ViralTopicWritePlanItem = {
        copyIndex, ...fields,
        ...(mode === 'replace' && existing.length
          ? {
              replaceCopyIndexes: existing.map(group => group.newCopyIndex),
              replacementRevisions: existing.flatMap(group => group.rows.map(row =>
                replacementRevision(group.newCopyIndex, row))).sort(),
            } : {}),
      };
      newItems.push(item);
    }

    if (mode === 'replace' && overwriteTargets.length && !rawInput.confirmOverwrite) {
      throw new BatchDomainError('conflict',
        `覆盖所选计划的已有稿需要确认：将覆盖以下已有稿「${overwriteTargets.slice(0, 6).join('」「')}」`
        + `${overwriteTargets.length > 6 ? ` 等 ${overwriteTargets.length} 条` : ''}。请确认覆盖范围后再写稿`);
    }
    if (mode === 'replace' && manualProtected.length && !rawInput.confirmManualOverwrite) {
      throw new BatchDomainError('conflict',
        `以下已有稿件有人工修改，覆盖会替换人工修改，需要明确确认：${manualProtected.slice(0, 6).join('；')}`
        + `${manualProtected.length > 6 ? ` 等 ${manualProtected.length} 条` : ''}`);
    }

    if (!newItems.length && !addedCopies) {
      return {
        runId: null, reused: true,
        notice: `所选 ${planIds.length} 条选题均已有相同输入的已完成稿件，本次未重复请求模型（未计费）。`,
      };
    }

    // ---- 冻结素材/口播/模板快照（仍落同一正式表结构） ----
    const catalog = readViralMaterialCatalog(db, projectId, batchId);
    const allMaterials = catalog.items;
    const materialRevision = Number(catalog.revision ?? 0);
    const materialSnapshot = createViralMaterialSnapshot({ revision: materialRevision, platform: null, items: allMaterials }, new Date());
    preallocateTopicVoiceOvers(newItems, carriedGroups, allMaterials);

    const voLines: string[] = [];
    const voLinesByPlatform: Partial<Record<ViralPlatform, string[]>> = {};
    for (const platform of VIRAL_PLATFORMS) {
      const lines = platformVoiceLines(allMaterials, platform);
      for (const line of lines) if (!voLines.includes(line)) voLines.push(line);
      voLinesByPlatform[platform] = lines;
    }

    const templateSnapshots: Record<string, ViralCopyTemplateInput> = {};
    for (const item of newItems) templateSnapshots[item.templateEntryId] = templateOfSnapshot(item.snapshot);
    for (const group of carriedGroups) {
      for (const row of group.rows) {
        if (!row.templateEntryId || templateSnapshots[row.templateEntryId]) continue;
        templateSnapshots[row.templateEntryId] = parseJson<ViralCopyTemplateInput>(row.templateSnapshotJson, {
          name: '', title: '', refText: '',
        });
      }
    }
    const pointsById = new Map<string, ViralCopySellingPoint & { id: string }>();
    const prevPoints = prevFrozen && typeof prevFrozen === 'object'
      ? (prevFrozen as { points?: unknown }).points : null;
    if (Array.isArray(prevPoints)) {
      for (const raw of prevPoints) {
        if (!raw || typeof raw !== 'object') continue;
        const point = raw as ViralCopySellingPoint & { id?: unknown };
        if (typeof point.id === 'string' && point.id) pointsById.set(point.id, { ...point, id: point.id });
      }
    }
    for (const group of carriedGroups) {
      const notes = parseJson<DraftNotes>(group.rows[0]!.notesJson, {});
      for (const ref of notes.evidenceRefs ?? []) {
        if (!ref || typeof ref.pointId !== 'string' || pointsById.has(ref.pointId)) continue;
        pointsById.set(ref.pointId, {
          id: ref.pointId, title: ref.title, factText: ref.factText, detail: ref.detail,
          evidenceQuote: ref.evidenceQuote, evidence: ref.evidenceQuote, limits: ref.limits,
          applicableModels: ref.applicableModels, hasFootage: ref.hasFootage ?? null,
          materialCodes: ref.materialCodes, footageVerified: true,
          verificationStatus: ref.verificationStatus ?? 'unknown',
        });
      }
    }
    for (const item of newItems) for (const point of pointsOfSnapshot(item.snapshot)) pointsById.set(point.id, point);

    const planSnapshots: Record<string, ViralTopicPlanWriteSnapshot> = {};
    if (prevFrozen && typeof prevFrozen === 'object') {
      const prior = (prevFrozen as { topicPlan?: { planSnapshots?: unknown } }).topicPlan;
      if (prior && prior.planSnapshots && typeof prior.planSnapshots === 'object') {
        Object.assign(planSnapshots, prior.planSnapshots as Record<string, ViralTopicPlanWriteSnapshot>);
      }
    }
    for (const snapshot of snapshots) planSnapshots[`${snapshot.plan.id}@${snapshot.revision}`] = snapshot;

    const settingsCopies = Math.max(1, Number(view.settings.copies) || 1);
    const durations: Record<string, number> = {
      ...VIRAL_DEFAULT_DURATIONS, ...(view.settings.durations ?? {}),
    };
    const latestSnapshot = snapshots[0]!;
    const modelInfo = { providerId: model.id, providerName: model.name, model: model.model };
    const frozen: ViralTopicWriteFrozen = {
      structureVersion: 'viral-write-frozen/3',
      source: 'topic-plan', topicPlanRevision: view.revision, startMode: mode,
      planVersion: COPY_PLAN_VERSION,
      sellingPointLibraryId: view.inputs?.libraryId ?? null,
      sellingPointRevision: Number(view.inputs?.libraryRevision ?? 0),
      points: [...pointsById.values()],
      materialRevision,
      materialSnapshot,
      voLines, voLinesByPlatform,
      copies: settingsCopies,
      durations,
      platformCounts: {
        ...Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, 0])),
        ...Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform,
          newItems.filter(item => item.platform === platform).length + carriedGroups.filter(group => group.platform === platform).length])),
      },
      model: modelInfo,
      promptVersion: VIRAL_COPY_PROMPT_VERSION,
      templateSnapshots,
      templateCategory: latestSnapshot.plan.template.category || '',
      topicPlan: {
        revision: view.revision, mode, requestedPlanIds: [...planIds], skippedPlanIds: [...skippedPlanIds],
        planSnapshots,
      },
    };
    const runId = randomUUID();
    const now = new Date().toISOString();
    const totalGroups = carriedGroups.length + newItems.length;
    const settings = {
      planVersion: COPY_PLAN_VERSION, source: 'topic-plan', topicPlanRevision: view.revision,
      platformCounts: frozen.platformCounts, durations, copies: settingsCopies,
      providerId: model.id, model: modelInfo, totalScripts: totalGroups,
    };
    const counts: ViralTopicWriteCounts = {
      total: totalGroups, ready: carriedGroups.length, failed: 0, queued: newItems.length, writing: 0,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_write_runs
      (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,
       countsJson,errorsJson,callCount,statsJson,message,startedAt,updatedAt)
      VALUES (?,?,?,?,'running','queued',?,?,?,?,'[]',0,'{}',NULL,?,?)`).run(
      runId, projectId, batchId, frozen.sellingPointLibraryId,
      JSON.stringify(settings), JSON.stringify(frozen), JSON.stringify(newItems),
      JSON.stringify(counts), now, now,
    );
    const insertCarried = db.prepare(`INSERT INTO live_mixcut_viral_scripts
      (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
       title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,arrangementJson,needsRerank,deleted,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,'ready',?,?,?,?,?,?,NULL,'{}',0,0,?,?)`);
    for (const group of carriedGroups) {
      for (const row of group.rows) {
        insertCarried.run(randomUUID(), runId, projectId, batchId, row.templateEntryId, row.templateSnapshotJson,
          row.platform, group.newCopyIndex, row.ordinal, row.title, row.coverTitleJson, row.bodyText,
          row.linesJson, row.notesJson, row.callCount, row.createdAt ?? now, row.updatedAt ?? now);
      }
    }
    const insertQueued = db.prepare(`INSERT INTO live_mixcut_viral_scripts
      (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
       title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,arrangementJson,needsRerank,deleted,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,'queued','','{"primary":"","secondary":""}','','[]',?,0,NULL,'{}',0,0,?,?)`);
    for (const item of newItems) {
      const template = templateSnapshots[item.templateEntryId] ?? {};
      const copies = Math.max(1, Number(item.snapshot.copies) || settingsCopies);
      for (let ordinal = 0; ordinal < copies; ordinal += 1) {
        const initialNotes = JSON.stringify({
          topicPlanId: item.planId, topicPlanRevision: item.snapshot.revision,
          topicInputFingerprint: item.inputFingerprint, attempts: 0,
        });
        insertQueued.run(randomUUID(), runId, projectId, batchId, item.templateEntryId,
          JSON.stringify(template), item.platform, item.copyIndex, ordinal, initialNotes, now, now);
      }
    }
    return {
      runId, reused: false,
      notice: !newItems.length ? `已沿用原文补齐 ${addedCopies} 份，未重复请求模型。` : `已开始按 ${newItems.length} 条选题写稿${skippedPlanIds.length ? `（另有 ${skippedPlanIds.length} 条相同输入已有稿，未重复计费）` : ''}。`,
    };
  }).immediate();

  if (created.runId) {
    await executeTopicRun(db, projectId, batchId, created.runId, model);
  }
  const overview = readViralTopicWriteOverview(db, projectId, batchId);
  return { ...overview, reused: created.reused, started: Boolean(created.runId), notice: created.notice };
}

// ---------------------------------------------------------------------------
// 执行：自适应并发 + 单稿/一次局部修补（复用 writeViralCopy）
// ---------------------------------------------------------------------------

class TopicAdaptiveLimiter {
  limit: number;
  private successStreak = 0;
  readonly scripts = new AnalysisPermitPool(() => this.limit);
  readonly requests = new AnalysisPermitPool(() => this.limit);
  constructor(initial = VIRAL_WRITE_DEFAULT_CONCURRENCY) {
    this.limit = Math.max(1, Math.min(VIRAL_WRITE_MAX_CONCURRENCY, initial));
  }
  success(): void {
    this.successStreak += 1;
    if (this.successStreak >= 4 && this.limit < VIRAL_WRITE_MAX_CONCURRENCY) {
      this.limit += 1;
      this.successStreak = 0;
      this.requests.pump();
      this.scripts.pump();
    }
  }
  throttle(): void {
    this.successStreak = 0;
    this.limit = Math.max(1, Math.floor(this.limit / 2));
  }
}

const providerLimiters = new Map<string, TopicAdaptiveLimiter>();
function limiterForProvider(providerId: string): TopicAdaptiveLimiter {
  let limiter = providerLimiters.get(providerId);
  if (!limiter) {
    limiter = new TopicAdaptiveLimiter(VIRAL_WRITE_DEFAULT_CONCURRENCY);
    providerLimiters.set(providerId, limiter);
  }
  return limiter;
}

interface ActiveRun { controller: AbortController; promise: Promise<void> }
const activeRuns = new WeakMap<Database.Database, Map<string, ActiveRun>>();
function activeMap(db: Database.Database): Map<string, ActiveRun> {
  let map = activeRuns.get(db);
  if (!map) { map = new Map(); activeRuns.set(db, map); }
  return map;
}

async function runAdaptivePool<T>(items: readonly T[], scriptPermits: AnalysisPermitPool,
  signal: AbortSignal, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, items.length), VIRAL_WRITE_MAX_CONCURRENCY) }, async () => {
    while (true) {
      await scriptPermits.acquire(signal);
      if (cursor >= items.length) { scriptPermits.release(); return; }
      const item = items[cursor]!;
      cursor += 1;
      try { await worker(item); } finally { scriptPermits.release(); }
    }
  });
  const settled = await Promise.allSettled(runners);
  const failure = settled.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /abort|停止/i.test(error.message));
}

interface CopyDepsExtra {
  styleCache: {
    read: (input: { templateFingerprint: string; modelIdentity: unknown }) => ViralCopyStyleAnalysis | null;
    write: (input: { templateFingerprint: string; modelIdentity: unknown; analysis: ViralCopyStyleAnalysis }) => void;
  };
  pointFilterCache: {
    read: (input: { key: string; templateFingerprint: string; modelIdentity: unknown }) =>
      { pointIds: string[]; degraded: boolean } | null;
    write: (input: { key: string; templateFingerprint: string; modelIdentity: unknown;
      result: { pointIds: string[]; degraded: boolean } }) => void;
  };
  singleFlight: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  limiter: TopicAdaptiveLimiter;
}

function depsForRun(db: Database.Database, runId: string, model: TextJsonModel, limiter: TopicAdaptiveLimiter): CopyDepsExtra {
  return {
    styleCache: {
      read: cacheInput => readViralTemplateStyleCache<ViralCopyStyleAnalysis>(db, cacheInput.templateFingerprint,
        cacheInput.modelIdentity)?.analysis ?? null,
      write: cacheInput => { writeViralTemplateStyleCache(db, cacheInput); },
    },
    pointFilterCache: {
      read: cacheInput => readViralPointFilterCache(db, cacheInput),
      write: cacheInput => { writeViralPointFilterCache(db, cacheInput); },
    },
    singleFlight: (() => {
      const flights = new Map<string, Promise<unknown>>();
      return <T>(key: string, task: () => Promise<T>): Promise<T> => {
        const existing = flights.get(key);
        if (existing) return existing as Promise<T>;
        const pending = task().finally(() => flights.delete(key));
        flights.set(key, pending);
        return pending;
      };
    })(),
    limiter,
  };
}

function topicNotesOf(item: ViralTopicWritePlanItem, result: ViralCopyResult, attempts: number): DraftNotes {
  return {
    note: result.note, warnings: result.warnings, noteMissing: result.noteMissing, style: result.style,
    charCount: result.charCount, targetChars: result.targetChars, focusPointId: item.focusPointId,
    voiceOver: result.voiceOverAdopted ? item.voiceOver ?? null : null,
    planVersion: COPY_PLAN_VERSION, primaryPointId: item.primaryPointId,
    questionId: result.buyerQuestion?.id, buyerQuestion: result.buyerQuestion, evidenceRefs: result.evidenceRefs,
    candidateActions: item.candidateActions, actionRefs: result.actionRefs, ending: result.ending,
    planChecks: result.planChecks ?? [], coverage: item.coverage,
    topicPlanId: item.planId, topicPlanRevision: item.snapshot.revision,
    topicInputFingerprint: item.inputFingerprint, attempts, manualEdited: false,
  };
}

function buildSiblings(rows: readonly ScriptRow[], frozen: ViralTopicWriteFrozen, itemsByCopy: Map<number, ViralTopicWritePlanItem>,
  excludeCopyIndex?: number): { copyIndex: number; text: string; planId?: string; audienceName?: string }[] {
  const seen = new Set<number>();
  const result: { copyIndex: number; text: string; planId?: string; audienceName?: string }[] = [];
  for (const row of rows) {
    if (row.copyIndex === excludeCopyIndex || seen.has(row.copyIndex)) continue;
    if (row.status !== 'ready' || !row.bodyText) continue;
    seen.add(row.copyIndex);
    const item = itemsByCopy.get(row.copyIndex);
    const notes = parseJson<DraftNotes>(row.notesJson, {});
    const planId = item?.planId ?? (typeof notes.topicPlanId === 'string' ? notes.topicPlanId : undefined);
    const snapshot = item?.snapshot ?? (planId && typeof notes.topicPlanRevision === 'number'
      ? frozen.topicPlan?.planSnapshots?.[`${planId}@${notes.topicPlanRevision}`] : undefined);
    result.push({ copyIndex: row.copyIndex, text: row.bodyText, ...(planId ? { planId } : {}),
      ...(snapshot?.plan.audience?.name ? { audienceName: snapshot.plan.audience.name } : {}) });
  }
  return result;
}

function replacementRevision(index: number, row: Pick<ScriptRow, 'ordinal' | 'updatedAt'>): string {
  return `${index}/${row.ordinal}/${row.updatedAt}`;
}

function assertReplacementUnchanged(db: Database.Database, runId: string, item: ViralTopicWritePlanItem) {
  if (!item.replaceCopyIndexes?.length) return;
  const rows = db.prepare(`SELECT ordinal,updatedAt FROM live_mixcut_viral_scripts
    WHERE runId=? AND copyIndex=? AND deleted=0 AND status='ready'`);
  const actual = item.replaceCopyIndexes.flatMap(index =>
    (rows.all(runId, index) as Pick<ScriptRow, 'ordinal' | 'updatedAt'>[])
      .map(row => replacementRevision(index, row))).sort();
  if (!item.replacementRevisions || JSON.stringify(actual) !== JSON.stringify(item.replacementRevisions)) {
    throw new BatchDomainError('conflict', '旧稿已更新或删除，已保留当前修改。请返回准备脚本重新确认覆盖范围。');
  }
}

async function executeTopicRun(db: Database.Database, projectId: string, batchId: string, runId: string,
  model: TextJsonModel, onlyCopyIndexes?: number[]): Promise<void> {
  const existing = activeMap(db).get(runId);
  if (existing) { await existing.promise; return; }
  const controller = new AbortController();
  const signal = controller.signal;
  processLifecycle.requestControllers.add(controller);
  const promise = (async () => {
    const heartbeat = setInterval(() => {
      db.prepare(`UPDATE live_mixcut_viral_write_runs SET updatedAt=? WHERE id=? AND state='running'`)
        .run(new Date().toISOString(), runId);
    }, 20_000);
    try {
      const runRow = db.prepare('SELECT * FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as RunRow;
      const frozenRaw = parseJson<unknown>(runRow.frozenJson, null);
      if (!isTopicFrozen(frozenRaw)) throw new BatchDomainError('conflict', '这次运行不是选题策划写稿');
      const frozen = frozenRaw;
      const items = parseJson<ViralTopicWritePlanItem[]>(runRow.templatePlanJson, []);
      const itemsByCopy = new Map(items.map(item => [item.copyIndex, item]));
      const allowed = onlyCopyIndexes ? new Set(onlyCopyIndexes) : null;
      const queued = (db.prepare(`SELECT DISTINCT copyIndex FROM live_mixcut_viral_scripts
        WHERE runId=? AND status='queued' AND deleted=0 ORDER BY copyIndex`).all(runId) as Array<{ copyIndex: number }>)
        .map(row => row.copyIndex).filter(copyIndex => !allowed || allowed.has(copyIndex));
      const tasks = items.filter(item => queued.includes(item.copyIndex));

      db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
        WHERE id=? AND state IN ('running','cancelled','failed','completed')`).run(new Date().toISOString(), runId);

      const snapshotMaterials = isViralMaterialSnapshot(frozen.materialSnapshot) ? frozen.materialSnapshot.items : [];
      const allMaterials = snapshotMaterials;
      const replacedCopyIndexes = new Set(items.flatMap(item => item.replaceCopyIndexes ?? []));
      const carriedReadyAll = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0
        AND status='ready' ORDER BY copyIndex, ordinal`).all(runId) as ScriptRow[];
      // 明确 replace 要覆盖的旧稿不作为本次新稿的雷同/标题参照（成功后它们会被移出审表）。
      const carriedReady = carriedReadyAll.filter(row => !replacedCopyIndexes.has(row.copyIndex));
      const batchTexts: string[] = [];
      const usedTitles: string[] = [];
      const readySeen = new Set<number>();
      const readyInfo = new Map<number, { templateEntryId: string | null; title: string; bodyText: string }>();
      const siblingRows = [...carriedReady];
      for (const row of carriedReady) {
        if (readySeen.has(row.copyIndex)) continue;
        readySeen.add(row.copyIndex);
        batchTexts.push(row.bodyText);
        if (row.title) usedTitles.push(row.title);
        readyInfo.set(row.copyIndex, { templateEntryId: row.templateEntryId, title: row.title, bodyText: row.bodyText });
      }
      let topicSiblings = buildSiblings(siblingRows, frozen, itemsByCopy);
      const limiter = limiterForProvider(model.id);
      const extra = depsForRun(db, runId, model, limiter);

      await runAdaptivePool(tasks, limiter.scripts, signal, async (item) => {
        if (signal.aborted) throw signal.reason ?? new Error('aborted');
        const { copyIndex, platform } = item;
        const now = new Date().toISOString();
        const currentRows = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND copyIndex=? AND deleted=0`)
          .all(runId, copyIndex) as ScriptRow[];
        const priorNotes = parseJson<DraftNotes>(currentRows[0]?.notesJson ?? '{}', {});
        const attempts = (Number(priorNotes.attempts) || 0) + 1;
        const updatedNotes = JSON.stringify({ ...priorNotes, attempts, repairing: false });
        db.prepare(`UPDATE live_mixcut_viral_scripts SET status='writing',notesJson=?,updatedAt=?
          WHERE runId=? AND copyIndex=? AND deleted=0`).run(updatedNotes, now, runId, copyIndex);
        db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
          .run(JSON.stringify(recomputeCounts(db, runId)), runId);
        try {
          assertReplacementUnchanged(db, runId, item);
          const siblingVariants = [...readyInfo.entries()]
            .filter(([index, entry]) => index !== copyIndex && entry.templateEntryId === item.templateEntryId)
            .map(([, entry]) => entry)
            .map(entry => ({ title: entry.title, excerpt: entry.bodyText.slice(0, 500) }));
          const input = copyInputForItem({
            item, frozen, materials: allMaterials, batchTexts: [...batchTexts], usedTitles: [...usedTitles],
            siblingVariants, topicSiblings,
          });
          const result = await writeViralCopy(input, {
            model, signal,
            styleCache: extra.styleCache, pointFilterCache: extra.pointFilterCache, singleFlight: extra.singleFlight,
            requestPermits: limiter.requests,
            onRequest: kind => {
              recordRequest(db, runId, kind);
              if (kind === 'repair') db.prepare(`UPDATE live_mixcut_viral_scripts
                SET notesJson=json_set(notesJson,'$.repairing',json('true'))
                WHERE runId=? AND copyIndex=? AND status='writing' AND deleted=0`).run(runId, copyIndex);
            },
            onPreparationCacheHit: kind => recordPreparationCacheHit(db, runId, kind),
            onConcurrencySignal: status => { if (status === 'throttle') limiter.throttle(); else limiter.success(); },
            maxCalls: COPY_MAX_CALLS,
          });
          if (signal.aborted) throw signal.reason ?? new Error('写脚本已停止');
          if (batchTexts.some(existing => copiesTooSimilar(result.bodyText, existing, frozen.voLines ?? []))) {
            throw new ViralCopyError('duplicate_copy',
              '和本批已有文案高度雷同（并发提交前复查）：只换人群称呼或开头不够，请按本题场景、痛点写不同回答', result.callCount);
          }
          const notes = topicNotesOf(item, result, attempts);
          const finishedAt = new Date().toISOString();
          const update = db.prepare(`UPDATE live_mixcut_viral_scripts SET status='ready',title=?,coverTitleJson=?,bodyText=?,
            linesJson=?,notesJson=?,callCount=?,errorMessage=NULL,updatedAt=?
            WHERE runId=? AND copyIndex=? AND deleted=0`);
          db.transaction(() => {
            assertFormulaBatch(db, projectId, batchId, true);
            assertReplacementUnchanged(db, runId, item);
            if (!update.run(result.title, JSON.stringify(result.coverTitleParts), result.bodyText, JSON.stringify(result.lines),
              JSON.stringify(notes), result.callCount, finishedAt, runId, copyIndex).changes) {
              throw new BatchDomainError('conflict', '本条写稿已取消，旧稿已保留');
            }
            if (item.replaceCopyIndexes?.length) {
              const deleteOld = db.prepare(`UPDATE live_mixcut_viral_scripts SET deleted=1,status='deleted',updatedAt=?
                WHERE runId=? AND copyIndex=? AND deleted=0`);
              for (const replaceIndex of item.replaceCopyIndexes) deleteOld.run(finishedAt, runId, replaceIndex);
            }
          }).immediate();
          batchTexts.push(result.bodyText);
          usedTitles.push(result.title);
          readySeen.add(copyIndex);
          readyInfo.set(copyIndex, { templateEntryId: item.templateEntryId, title: result.title, bodyText: result.bodyText });
          topicSiblings = [...topicSiblings, {
            copyIndex, text: result.bodyText, planId: item.planId, audienceName: item.snapshot.plan.audience?.name,
          }];
          const errors = parseJson<ViralTopicWriteRunError[]>(
            (db.prepare('SELECT errorsJson FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as { errorsJson: string }).errorsJson, [])
            .filter(error => error.copyIndex !== copyIndex);
          db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=?,countsJson=? WHERE id=?').run(
            JSON.stringify(errors), JSON.stringify(recomputeCounts(db, runId)), runId,
          );
        } catch (error) {
          if (signal.aborted || isAbortError(error)) {
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=?
              WHERE runId=? AND copyIndex=? AND status='writing' AND deleted=0`).run(new Date().toISOString(), runId, copyIndex);
            throw error;
          }
          const failTime = new Date().toISOString();
          if (error instanceof ViralCopyError) {
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,callCount=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(error.message, error.callCount, failTime, runId, copyIndex);
            recordError(db, runId, copyIndex, platform, error.code, error.message, item.planId);
          } else if (error instanceof BatchDomainError) {
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(error.message, failTime, runId, copyIndex);
            recordError(db, runId, copyIndex, platform, error.code, error.message, item.planId);
          } else {
            const message = describeViralModelFailure(model, error);
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(message, failTime, runId, copyIndex);
            recordError(db, runId, copyIndex, platform, 'model_failed', message, item.planId);
          }
          db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
            .run(JSON.stringify(recomputeCounts(db, runId)), runId);
        }
      });
      db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
        .run(JSON.stringify(recomputeCounts(db, runId)), runId);
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        const now = new Date().toISOString();
        db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=?
          WHERE runId=? AND status='writing' AND deleted=0`).run(now, runId);
        db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
          .run(JSON.stringify(recomputeCounts(db, runId)), runId);
        db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='cancelled',updatedAt=?
          WHERE id=? AND state='running'`).run(now, runId);
        return;
      }
      if (db.prepare('SELECT 1 FROM live_mixcut_viral_scripts WHERE runId=? LIMIT 1').get(runId)) {
        const message = error instanceof ViralCopyError || error instanceof BatchDomainError
          ? `写稿失败：${error.message}` : `写稿失败：${describeViralModelFailure(model, error)}`;
        db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='failed',message=?,countsJson=?,updatedAt=?
          WHERE id=? AND state='running'`).run(message, JSON.stringify(recomputeCounts(db, runId)), new Date().toISOString(), runId);
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
    const counts = recomputeCounts(db, runId);
    const now = new Date().toISOString();
    const stats = statsOf((db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string }).statsJson);
    const statsText = `实际请求 ${stats.total} 次（首稿 ${stats.drafts}、空稿重取 ${stats.draftRefetches}、`
      + `修补 ${stats.repairs}、模板拆解 ${stats.templateAnalyses}、卖点筛选 ${stats.pointFilters}、`
      + `网络重试 ${stats.networkRetries}）`;
    const message = counts.failed > 0
      ? `已写完 ${counts.ready} 条，${counts.failed} 条失败，可单条重试或重试全部失败项；${counts.queued + counts.writing} 条还没写。${statsText}`
      : `已写完 ${counts.ready} 条。${statsText}`;
    const state: 'completed' | 'failed' = counts.ready > 0 || counts.failed === 0 ? 'completed' : 'failed';
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state=?,phase='done',countsJson=?,message=?,updatedAt=?
      WHERE id=? AND state='running'`).run(state, JSON.stringify(counts), message, now, runId);
  })().finally(() => {
    activeMap(db).delete(runId);
    processLifecycle.requestControllers.delete(controller);
  });
  activeMap(db).set(runId, { controller, promise });
  try { await promise; } finally { activeMap(db).delete(runId); }
}

// ---------------------------------------------------------------------------
// 停止 / 继续 / 单条重试 / 全部失败重试
// ---------------------------------------------------------------------------

export function cancelViralTopicWriteRun(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }): ViralTopicWriteOverview {
  db.transaction(() => {
    const run = runRowById(db, projectId, batchId, input.runId);
    if (run.state !== 'running') throw new BatchDomainError('conflict', '这次运行已经结束，不用停止');
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='cancelled',message=?,updatedAt=?
      WHERE id=? AND state='running'`).run('已停止，已写好的保留；点「继续写」只补没写完的', now, run.id);
    db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=?
      WHERE runId=? AND status='writing' AND deleted=0`).run(now, run.id);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
      .run(JSON.stringify(recomputeCounts(db, run.id)), run.id);
  }).immediate();
  activeMap(db).get(input.runId)?.controller.abort(new Error('写脚本已停止'));
  return readViralTopicWriteOverview(db, projectId, batchId);
}

export async function continueViralTopicWriteRun(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }, model: TextJsonModel, signal?: AbortSignal): Promise<ViralTopicWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  assertRewritableRun(db, projectId, batchId, input.runId);
  const queued = db.prepare(`SELECT DISTINCT copyIndex FROM live_mixcut_viral_scripts
    WHERE runId=? AND status='queued' AND deleted=0 ORDER BY copyIndex`).all(input.runId) as Array<{ copyIndex: number }>;
  if (!queued.length) throw new BatchDomainError('invalid_input', '没有没写完的文案；失败的请用「重试」');
  db.transaction(() => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
      WHERE id=?`).run(now, input.runId);
  }).immediate();
  await executeTopicRun(db, projectId, batchId, input.runId, model, queued.map(row => row.copyIndex));
  return readViralTopicWriteOverview(db, projectId, batchId);
}

export async function retryViralTopicWriteCopy(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string; copyIndex: number }, model: TextJsonModel, signal?: AbortSignal): Promise<ViralTopicWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  const run = assertRewritableRun(db, projectId, batchId, input.runId);
  const rows = db.prepare(`SELECT id,status,notesJson FROM live_mixcut_viral_scripts
    WHERE runId=? AND copyIndex=? AND deleted=0`).all(run.id, input.copyIndex) as Array<Pick<ScriptRow, 'id' | 'status' | 'notesJson'>>;
  if (!rows.length) throw new BatchDomainError('not_found', '这条文案不存在');
  if (rows.some(row => row.status === 'writing')) throw new BatchDomainError('conflict', '这条文案正在写，请稍等');
  if (rows.every(row => row.status === 'ready')) {
    throw new BatchDomainError('conflict', '这条已经写好，不需要重试；如需重写请用「重写本条」');
  }
  db.transaction(() => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',errorMessage=NULL,updatedAt=?
      WHERE runId=? AND copyIndex=? AND deleted=0`).run(now, run.id, input.copyIndex);
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
      WHERE id=?`).run(now, run.id);
    const errors = parseJson<ViralTopicWriteRunError[]>(run.errorsJson, [])
      .filter(error => error.copyIndex !== input.copyIndex);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=? WHERE id=?').run(JSON.stringify(errors), run.id);
  }).immediate();
  await executeTopicRun(db, projectId, batchId, run.id, model, [input.copyIndex]);
  return readViralTopicWriteOverview(db, projectId, batchId);
}

export async function retryFailedViralTopicWrites(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }, model: TextJsonModel, signal?: AbortSignal): Promise<ViralTopicWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  const run = assertRewritableRun(db, projectId, batchId, input.runId);
  const failed = db.prepare(`SELECT DISTINCT copyIndex FROM live_mixcut_viral_scripts
    WHERE runId=? AND status='failed' AND deleted=0 ORDER BY copyIndex`).all(run.id) as Array<{ copyIndex: number }>;
  if (!failed.length) throw new BatchDomainError('invalid_input', '没有失败的稿件需要重试');
  const indexes = failed.map(row => row.copyIndex);
  db.transaction(() => {
    const now = new Date().toISOString();
    for (const copyIndex of indexes) {
      db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',errorMessage=NULL,updatedAt=?
        WHERE runId=? AND copyIndex=? AND deleted=0`).run(now, run.id, copyIndex);
    }
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?,
      errorsJson='[]' WHERE id=?`).run(now, run.id);
  }).immediate();
  await executeTopicRun(db, projectId, batchId, run.id, model, indexes);
  return readViralTopicWriteOverview(db, projectId, batchId);
}

// ---------------------------------------------------------------------------
// 单条重写与撤销（基于同一冻结快照；乐观锁；只影响该条；失败保留旧稿）
// ---------------------------------------------------------------------------

function assertRewritableRun(db: Database.Database, projectId: string, batchId: string, runId: string): RunRow {
  assertFormulaBatch(db, projectId, batchId, true);
  const latest = latestRunRow(db, projectId, batchId);
  if (!latest || latest.id !== runId) throw new BatchDomainError('conflict', '写作批次已更新，请刷新审脚本表后重试');
  if (latest.state === 'running') throw new BatchDomainError('conflict', '这批脚本还在写，等写完或停止后再修改');
  if (db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(latest.id)) {
    throw new BatchDomainError('conflict', '脚本已确认，请刷新后在审脚本表修改');
  }
  return latest;
}

export async function rewriteViralTopicDraft(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string; scriptId: string; expectedUpdatedAt: string }, model: TextJsonModel,
  signal?: AbortSignal): Promise<ViralTopicWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  const run = assertRewritableRun(db, projectId, batchId, input.runId);
  const frozenRaw = parseJson<unknown>(run.frozenJson, null);
  if (!isTopicFrozen(frozenRaw)) {
    throw new BatchDomainError('conflict', '这条稿不是按选题策划写的旧稿，缺少冻结策划快照，不能单条重写');
  }
  const frozen = frozenRaw;
  const target = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE id=? AND runId=? AND deleted=0`)
    .get(input.scriptId, run.id) as ScriptRow | undefined;
  if (!target) throw new BatchDomainError('not_found', '这条稿已不在当前审脚本表，请刷新后重试');
  if (target.status !== 'ready') throw new BatchDomainError('conflict', '只有已写好的稿件可以重写；失败的请用「重试这一条」');
  const groupRows = db.prepare(`SELECT * FROM live_mixcut_viral_scripts
    WHERE runId=? AND copyIndex=? AND deleted=0 ORDER BY ordinal ASC`).all(run.id, target.copyIndex) as ScriptRow[];
  const canonical = groupRows.find(row => row.ordinal === 0) ?? groupRows[0]!;
  if (canonical.updatedAt !== input.expectedUpdatedAt) {
    throw new BatchDomainError('conflict', '这条稿已在其他窗口更新，请刷新后重新编辑');
  }
  const items = parseJson<ViralTopicWritePlanItem[]>(run.templatePlanJson, []);
  let item = items.find(entry => entry.copyIndex === canonical.copyIndex);
  if (!item) {
    // 追加时只排队新选题，旧稿必须按原修订找回计划，不得取同一选题的最新快照。
    const notes = parseJson<DraftNotes>(canonical.notesJson, {});
    const snapshot = frozen.topicPlan.planSnapshots?.[`${notes.topicPlanId}@${notes.topicPlanRevision}`];
    if (snapshot) {
      item = { ...buildPlanItemFields(snapshot, model, topicContextOf(snapshot)), copyIndex: canonical.copyIndex,
        voiceOver: notes.voiceOver, inputFingerprint: notes.topicInputFingerprint ?? viralTopicDraftFingerprint(snapshot, model) };
    }
  }
  if (!item) throw new BatchDomainError('conflict', '这条稿缺少冻结的选题快照，不能单条重写；请返回准备脚本重新写稿');
  const allRows = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0
    ORDER BY copyIndex, ordinal`).all(run.id) as ScriptRow[];
  const itemsByCopy = new Map(items.map(entry => [entry.copyIndex, entry]));
  const readyOthers = allRows.filter(row => row.status === 'ready' && row.copyIndex !== canonical.copyIndex);
  const batchTexts: string[] = [];
  const usedTitles: string[] = [];
  const seen = new Set<number>();
  for (const row of readyOthers) {
    if (seen.has(row.copyIndex)) continue;
    seen.add(row.copyIndex);
    batchTexts.push(row.bodyText);
    if (row.title) usedTitles.push(row.title);
  }
  const topicSiblings = buildSiblings(readyOthers, frozen, itemsByCopy, canonical.copyIndex);
  const siblingVariants = readyOthers.filter(row => row.templateEntryId === item.templateEntryId)
    .map(row => ({ title: row.title, excerpt: row.bodyText.slice(0, 500) }));
  const snapshotMaterials = isViralMaterialSnapshot(frozen.materialSnapshot) ? frozen.materialSnapshot.items : [];
  const limiter = limiterForProvider(model.id);
  const extra = depsForRun(db, run.id, model, limiter);
  const rewriteController = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([signal, rewriteController.signal]) : rewriteController.signal;
  let result: ViralCopyResult;
  try {
    const copyInput = copyInputForItem({
      item: { ...item, voiceOver: item.voiceMode === 'narration' ? null : (item.voiceOver ?? null) },
      frozen, materials: snapshotMaterials, batchTexts, usedTitles, siblingVariants, topicSiblings,
    });
    result = await writeViralCopy(copyInput, {
      model, signal: combinedSignal,
      styleCache: extra.styleCache, pointFilterCache: extra.pointFilterCache, singleFlight: extra.singleFlight,
      requestPermits: limiter.requests,
      onRequest: kind => recordRequest(db, run.id, kind),
      onPreparationCacheHit: kind => recordPreparationCacheHit(db, run.id, kind),
      onConcurrencySignal: status => { if (status === 'throttle') limiter.throttle(); else limiter.success(); },
      maxCalls: COPY_MAX_CALLS,
    });
  } catch (error) {
    const message = error instanceof ViralCopyError || error instanceof BatchDomainError
      ? error.message : describeViralModelFailure(model, error);
    throw new BatchDomainError('invalid_input', `重写失败，旧稿已保留：${message}`);
  }
  db.transaction(() => {
    const latest = assertRewritableRun(db, projectId, batchId, run.id);
    const freshTarget = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE id=? AND runId=? AND deleted=0`)
      .get(canonical.id, latest.id) as ScriptRow | undefined;
    if (!freshTarget || freshTarget.updatedAt !== input.expectedUpdatedAt) {
      throw new BatchDomainError('conflict', '重写期间这条稿已在其他窗口更新，请刷新后重新操作');
    }
    const priorNotes = parseJson<DraftNotes>(canonical.notesJson, {});
    const now = new Date(Math.max(Date.now(), (Date.parse(canonical.updatedAt) || 0) + 1)).toISOString();
    const previous: RewriteSnapshot = {
      savedAt: now, title: canonical.title, bodyText: canonical.bodyText,
      coverTitleJson: canonical.coverTitleJson, linesJson: canonical.linesJson,
      notesJson: stripRewritePrevious(canonical.notesJson), updatedAt: canonical.updatedAt,
    };
    const notes: DraftNotes = {
      ...topicNotesOf(item, result, Math.max(1, Number(priorNotes.attempts) || 1)),
      manualEdited: priorNotes.manualEdited === true,
      ...(priorNotes.manualEditedAt ? { manualEditedAt: priorNotes.manualEditedAt } : {}),
      rewritePrevious: previous,
    };
    db.prepare(`UPDATE live_mixcut_viral_scripts SET status='ready',title=?,coverTitleJson=?,bodyText=?,linesJson=?,
      notesJson=?,errorMessage=NULL,updatedAt=? WHERE runId=? AND copyIndex=? AND deleted=0`)
      .run(result.title, JSON.stringify(result.coverTitleParts), result.bodyText, JSON.stringify(result.lines),
        JSON.stringify(notes), now, run.id, canonical.copyIndex);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET updatedAt=? WHERE id=?').run(now, run.id);
  }).immediate();
  return { ...readViralTopicWriteOverview(db, projectId, batchId), notice: '已重写这一条；可点「撤销本次重写」恢复重写前的文本和标题。' };
}

export function undoViralTopicDraftRewrite(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string; scriptId: string; expectedUpdatedAt: string }): ViralTopicWriteOverview {
  db.transaction(() => {
    const run = assertRewritableRun(db, projectId, batchId, input.runId);
    const target = db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE id=? AND runId=? AND deleted=0`)
      .get(input.scriptId, run.id) as ScriptRow | undefined;
    if (!target) throw new BatchDomainError('not_found', '这条稿已不在当前审脚本表，请刷新后重试');
    if (target.status !== 'ready') throw new BatchDomainError('conflict', '只有已写好的稿件可以撤销重写');
    const groupRows = db.prepare(`SELECT * FROM live_mixcut_viral_scripts
      WHERE runId=? AND copyIndex=? AND deleted=0 ORDER BY ordinal ASC`).all(run.id, target.copyIndex) as ScriptRow[];
    const canonical = groupRows.find(row => row.ordinal === 0) ?? groupRows[0]!;
    if (canonical.updatedAt !== input.expectedUpdatedAt) {
      throw new BatchDomainError('conflict', '这条稿已在其他窗口更新，请刷新后重试');
    }
    const notes = parseJson<DraftNotes>(canonical.notesJson, {});
    const previous = notes.rewritePrevious;
    if (!previous) throw new BatchDomainError('conflict', '没有可撤销的重写（可能已撤销或不是重写产生的稿件）');
    const now = new Date(Math.max(Date.now(), (Date.parse(canonical.updatedAt) || 0) + 1)).toISOString();
    db.prepare(`UPDATE live_mixcut_viral_scripts SET title=?,coverTitleJson=?,bodyText=?,linesJson=?,notesJson=?,
      errorMessage=NULL,updatedAt=? WHERE runId=? AND copyIndex=? AND deleted=0`)
      .run(previous.title, previous.coverTitleJson, previous.bodyText, previous.linesJson, previous.notesJson,
        now, run.id, canonical.copyIndex);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET updatedAt=? WHERE id=?').run(now, run.id);
  }).immediate();
  return { ...readViralTopicWriteOverview(db, projectId, batchId), notice: '已撤销本次重写，恢复重写前保存的文本与标题。' };
}
