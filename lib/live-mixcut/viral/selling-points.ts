/**
 * 卖点库：提取运行、卖点版本与勾选。
 *
 * 规格 `.scratch/爆文脚本配镜/spec.md` 第 2 节、第 8 节：
 * - 点「提取卖点」才开始花钱：切片 → 按顺序看图提取 → 去重 → 证据核验（可疑卖点复看一次）
 *   → 跨页同一商品检查 → 全局整理成核心卖点＋详解；
 * - 提取结果按版本存，重新提取生成新版本，旧版本保留；
 * - 运行记录照「分析素材」的做法：停止中止在飞请求、已完成保留、继续只补缺口、退出时标为已停止。
 *
 * 外部模型一律走 `ViralSellingPointVisionModel` 适配器，测试注入假回答，不调用真实收费模型。
 */
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { processLifecycle } from '../../process-lifecycle.ts';
import { BatchDomainError } from '../errors.ts';
import { createProviderOutputError } from '../../script-providers/error-diagnostics.ts';
import { parseJson } from './common.ts';
import { detailPageSourceFingerprint, listDetailPageImages, resolveDetailPageFilePath, type ViralDetailImageView } from './detail-page.ts';
import { VIRAL_EXTRACT_TILES_PER_CALL } from './extract-estimate.ts';
import {
  createViralExtractLimiter,
  mapViralExtractJobs,
  mapWithViralExtractRetry,
  runViralExtractRetry,
  viralExtractErrorInfo,
  type ViralExtractConcurrencyOptions,
  type ViralExtractRetryOptions,
} from './extract-retry.ts';
import {
  planDetailPageTiles, parseViralTileRef, selectViralEvidenceTiles, sliceDetailImageTiles, tileDetailImage,
  VIRAL_TILE_LIMITS, type ViralDetailTile, type ViralTilePlan,
} from './tiling.ts';
import {
  classifySellingPointRisk, dedupeSellingPointCandidates, findViralCrossProductConflict,
  isPromotionSellingPoint, normalizeSellingPointLimits, sortSellingPointLimits,
  checkSellingPointStructure, EFFICACY_WORDS, CERT_WORDS, MATERIAL_WORDS, ABSOLUTE_WORDS,
  type ViralPageIdentity, type ViralSellingPointCandidate, type ViralSellingPointLimit,
} from './selling-point-rules.ts';
import {
  VIRAL_RECHECK_MAX_BATCH, VIRAL_RECHECK_MAX_RETRIES,
  cacheEntryForViralRecheck, estimateViralRecheckBatching, isUsableViralRecheckCacheEntry,
  parseViralRecheckBatchResponse, planViralRecheckBatches, verifyViralRecheckQuote,
  viralRecheckCacheKey, type ViralRecheckBatchModelInput, type ViralRecheckCacheEntry, type ViralRecheckItemInput,
} from './recheck-batch.ts';
import {
  buildSellingPointSummary, parseStoredSellingPointSummary, validateSellingPointSummaryDraft,
} from './selling-point-summary.ts';
import type {
  ResolvedSellingPointSummaryDraft, ViralSellingPointSummary, ViralSellingPointSummaryDraft,
  ViralSellingPointSummaryGroupSource, ViralSellingPointSummaryInputGroup, ViralSellingPointTheme,
  ViralVisibleRequirement,
} from './selling-point-summary.ts';
import {
  buildSellingPointVisionContext, type SellingPointVisionContext,
} from '../formula/material-selling-point-evidence.ts';

export { VIRAL_SELLING_POINT_SUMMARY_VERSION } from './selling-point-summary.ts';
export type {
  ViralSellingPointSummary, ViralSellingPointTheme, ViralVisibleRequirement, ViralSellingPointThemeKind,
  ViralSellingPointSummaryDraft, ViralSellingPointSummaryThemeDraft, ViralSellingPointSummaryRequirementDraft,
  ViralSellingPointSummaryInputGroup,
} from './selling-point-summary.ts';

/** 每次看图调用最多带几张切片；和提取预估用同一个常量，失败重试更便宜。 */
const TILE_BATCH_SIZE = VIRAL_EXTRACT_TILES_PER_CALL;
export const VIRAL_EXTRACT_CHECKPOINT_VERSION = 1;
const TILE_PLAN_VERSION = 'viral-detail-tile-plan/1';
/** 运行租约：界面轮询靠它发现应用被强杀后遗留的「运行中」。 */
const RUN_LEASE_MS = 90_000;
const HEARTBEAT_MS = 15_000;
/** 内容或结构不合格时最多整理三次；可恢复供应商错误由提取重试器另行退避。 */
const ORGANIZE_MAX_ATTEMPTS = 3;
const ORGANIZE_BATCH_THRESHOLD = 25;
const ORGANIZE_BATCH_SIZE = 20;
/** 归纳输出不合格时最多带反馈重试三次；三次仍不合格不发布，旧版本继续可用。 */
const SUMMARY_MAX_ATTEMPTS = 3;

export interface ViralSellingPointModelIdentity {
  id: string;
  name: string;
  model: string;
  executionScope?: 'external' | 'company';
}

export interface ViralRawSellingPoint {
  title: string;
  fact: string;
  evidenceQuote: string;
  tileRefs: string[];
  limits: ViralSellingPointLimit[];
  confidence: string;
}

export interface ViralRawPageExtraction {
  productName: string;
  category: string;
  brand: string;
  points: ViralRawSellingPoint[];
}

export interface ViralPointFact {
  id: string;
  title: string;
  fact: string;
  evidenceQuote: string;
  limits: ViralSellingPointLimit[];
}

export interface ViralOrganizedPoint {
  title: string;
  detail: string;
  factIds: string[];
}

/**
 * 看图模型适配器。生产实现见 `extract-model.ts`；测试注入假回答。
 * `extract` 一次只拿一批切片（最多 6 张），返回这一批里出现的卖点。
 */
export interface ViralSellingPointVisionModel {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  /** 当前供应商运行方式；生产适配器会带上，旧测试替身可以省略。 */
  readonly executionScope?: 'external' | 'company';
  extract(input: {
    pageIndex: number;
    filename: string;
    pageWidth: number;
    pageHeight: number;
    tileCount: number;
    /** 本批第一张切片在整页里的 1-based 编号。 */
    startIndex: number;
    tiles: ViralDetailTile[];
    signal: AbortSignal;
  }): Promise<ViralRawPageExtraction>;
  /** 证据复看：只回答「这些图里有没有出现这句原文」。 */
  recheck(input: { claim: string; tiles: ViralDetailTile[]; signal: AbortSignal }): Promise<{ quote: string | null }>;
  /** 同证据小批复核（03 工单）；不具备该能力的旧适配器继续走逐条 recheck。 */
  recheckBatch?(input: ViralRecheckBatchModelInput): Promise<unknown>;
  /** 全局整理成核心卖点＋详解。 */
  organize(input: { facts: ViralPointFact[]; signal: AbortSignal; feedback?: string }): Promise<ViralOrganizedPoint[]>;
  /**
   * 跨组归纳成一句产品概括、核心卖点主题、可见画面要求和仅资料分类（只读已有文字，不读图）。
   * 旧适配器可以不提供；提供时每次提取/显式补摘要都要经过它，校验不通过不发布新版本。
   */
  summarize?(input: {
    groups: ViralSellingPointSummaryInputGroup[];
    productContext: string;
    signal: AbortSignal;
    feedback?: string;
  }): Promise<ViralSellingPointSummaryDraft>;
}

export type ViralExtractRunState = 'running' | 'completed' | 'failed' | 'cancelled';
export type ViralExtractPhase = 'tiling' | 'extract' | 'dedupe' | 'verify' | 'organize' | 'save' | 'done';

interface OrganizationProgress {
  completed: number;
  total: number;
  retries: number;
}

export interface ViralExtractProgress {
  phase: ViralExtractPhase;
  pages: { completed: number; total: number };
  tiles: { completed: number; total: number };
  /** 只计已有结论的证据和已通过校验的组。旧记录和未开始的阶段没有相应字段。 */
  verification?: { completed: number; total: number };
  organization?: OrganizationProgress;
  reusedPages: number;
  checkpointVersion?: number;
  pageResults?: Record<string, ViralRawPageExtraction>;
  batches?: Record<string, ViralExtractBatchCheckpoint>;
  reusedBatches?: number;
  /** 已完成的有明确原文结论，供取消/重启后只补未核实项（03）。 */
  rechecks?: Record<string, ViralRecheckCacheEntry>;
  recheck?: {
    groups: number;
    batches: number;
    callsWithoutBatching: number;
    callsWithBatching: number;
    maxSavedCalls: number;
    cacheHits: number;
    modelCalls: number;
    retries: number;
    unverified: number;
    elapsedMs: number;
  };
}

export interface ViralExtractBatchCheckpoint {
  pageIndex: number;
  /** 本批第一张切片在整页里的 1-based 编号。 */
  startIndex: number;
  tileCount: number;
  result: ViralRawPageExtraction;
}

export interface ViralExtractResumeView {
  available: boolean;
  runId: string | null;
  reason: string | null;
  sourceMatches: boolean;
  modelMatches: boolean;
  checkpointVersion: number | null;
}

export interface ViralExtractCounts {
  pages: number;
  tiles: number;
  modelCalls: number;
  rawPoints: number;
  dedupedPoints: number;
  suspiciousPoints: number;
  verifiedPoints: number;
  excludedPoints: number;
  usablePoints: number;
  organizedPoints: number;
}

export interface ViralExtractRunView {
  id: string;
  libraryId: string | null;
  state: ViralExtractRunState;
  phase: ViralExtractPhase | '';
  message: string | null;
  startedAt: string;
  updatedAt: string;
  callCount: number;
  model: ViralSellingPointModelIdentity | null;
  progress: ViralExtractProgress;
  counts: ViralExtractCounts;
  errors: string[];
}

export interface ViralSellingPointLibraryView {
  id: string;
  revision: number;
  status: 'draft' | 'ready' | 'failed';
  createdAt: string;
  model: ViralSellingPointModelIdentity | null;
  pointCount: number;
  report: ViralLibraryReport;
  /** 本版本的产品概括/主题/可见要求；旧库或未归纳时为 null（只读浏览，不自动补）。 */
  summary: ViralSellingPointSummary | null;
}

export interface ViralLibraryReport {
  sourceFingerprint?: string;
  pages?: Array<{ pageIndex: number; filename: string; width: number; height: number; tileCount: number; productName: string; category: string; subCategory?: string; brand: string }>;
  counts?: Partial<ViralExtractCounts>;
  pointMeta?: Record<string, {
    pageIndexes: number[];
    /** 证据定位：哪一页的哪张切片；重新切片预览证据时按它取图。 */
    evidenceRefs?: Array<{ pageIndex: number; tileRef: string }>;
    riskLevel: 'low' | 'high';
    evidenceGate: 'passed' | 'skipped' | 'failed';
  }>;
  failureReason?: string;
  /** 工单 02：跨组归纳的产品概括、主题、可见要求和资料分类；只存在于新版本。 */
  summary?: ViralSellingPointSummary;
}

export interface ViralSellingPointView {
  id: string;
  ordinal: number;
  title: string;
  /** 规范化后的中性事实句：数字与说法核对只认它和 evidence。 */
  factText: string;
  detail: string;
  evidence: string;
  limits: ViralSellingPointLimit[];
  checked: boolean;
  pageIndexes: number[];
  /** 详情页证据位置：第几页的哪张整页切片；旧记录没有时按页给空 tileRef。 */
  evidenceRefs: Array<{ pageIndex: number; tileRef: string }>;
  riskLevel: 'low' | 'high';
  evidenceGate: 'passed' | 'skipped' | 'failed';
}

export interface ViralSellingPointsView {
  /** 当前可用版本号（只算已完成的版本）；0 表示还没成功提取过。 */
  revision: number;
  images: ViralDetailImageView[];
  sourceFingerprint: string;
  libraries: ViralSellingPointLibraryView[];
  /** 选中的版本；默认最新可用版本。 */
  library: ViralSellingPointLibraryView | null;
  /** 当前选中版本的归纳摘要；旧库无摘要为 null，可正常浏览事实。 */
  summary: ViralSellingPointSummary | null;
  points: ViralSellingPointView[];
  run: ViralExtractRunView | null;
  resume: ViralExtractResumeView;
  /** Only the library this invocation actually published; null on failure/cancel. */
  publishedLibraryId?: string | null;
}

interface LibraryRow {
  id: string; projectId: string; revision: number; sourceFingerprint: string; modelJson: string;
  status: 'draft' | 'ready' | 'failed'; reportJson: string; createdAt: string;
}
interface PointRow {
  id: string; libraryId: string; ordinal: number; title: string; factText: string; detail: string; evidence: string;
  limitsJson: string; checked: number; createdAt: string;
}
interface RunRow {
  id: string; projectId: string; libraryId: string | null; state: ViralExtractRunState; phase: ViralExtractPhase | '';
  settingsJson: string; progressJson: string; countsJson: string; errorsJson: string;
  callCount: number; message: string | null; startedAt: string; updatedAt: string;
}

const activeRuns = new WeakMap<Database.Database, Map<string, AbortController>>();

function nowIso(): string { return new Date().toISOString(); }

function emptyProgress(): ViralExtractProgress {
  return { phase: 'tiling', pages: { completed: 0, total: 0 }, tiles: { completed: 0, total: 0 }, reusedPages: 0,
    checkpointVersion: VIRAL_EXTRACT_CHECKPOINT_VERSION, batches: {}, pageResults: {} };
}
function emptyCounts(): ViralExtractCounts {
  return { pages: 0, tiles: 0, modelCalls: 0, rawPoints: 0, dedupedPoints: 0, suspiciousPoints: 0,
    verifiedPoints: 0, excludedPoints: 0, usablePoints: 0, organizedPoints: 0 };
}

function emptyResume(reason = '还没有可继续的提取'): ViralExtractResumeView {
  return { available: false, runId: null, reason, sourceMatches: false, modelMatches: false, checkpointVersion: null };
}

interface PlannedPage {
  pageIndex: number;
  contentFingerprint: string;
  filename: string;
  width: number;
  height: number;
  tileCount: number;
  tilePlanFingerprint: string;
}

function pagePlanFingerprint(plan: ViralTilePlan): string {
  return createHash('sha256').update(JSON.stringify({
    version: TILE_PLAN_VERSION,
    sourceWidth: plan.sourceWidth,
    sourceHeight: plan.sourceHeight,
    tileWidth: plan.tileWidth,
    scaledHeight: plan.scaledHeight,
    tileHeight: plan.tileHeight,
    overlap: plan.overlap,
    step: plan.step,
    degraded: plan.degraded,
    slices: plan.slices,
  })).digest('hex');
}

function plannedPages(images: readonly ViralDetailImageView[]): PlannedPage[] {
  return images.map((image, pageIndex) => {
    const plan = planDetailPageTiles(image.width, image.height);
    return {
      pageIndex,
      contentFingerprint: image.contentFingerprint,
      filename: image.sourceName,
      width: image.width,
      height: image.height,
      tileCount: plan.slices.length,
      tilePlanFingerprint: pagePlanFingerprint(plan),
    };
  });
}

interface PlannedBatch {
  startIndex: number;
  tileCount: number;
}

function plannedBatches(tileCount: number): PlannedBatch[] {
  const batches: PlannedBatch[] = [];
  for (let start = 0; start < tileCount; start += TILE_BATCH_SIZE) {
    batches.push({ startIndex: start + 1, tileCount: Math.min(TILE_BATCH_SIZE, tileCount - start) });
  }
  return batches;
}

function batchKey(pageIndex: number, startIndex: number): string {
  return `${pageIndex}:${startIndex}`;
}

function batchesAsRecord(batches: ReadonlyMap<string, ViralExtractBatchCheckpoint>):
  Record<string, ViralExtractBatchCheckpoint> {
  return Object.fromEntries([...batches.entries()].sort((left, right) => {
    const page = left[1].pageIndex - right[1].pageIndex;
    return page || left[1].startIndex - right[1].startIndex;
  }));
}

function hydrateCheckpointProgress(planned: readonly PlannedPage[],
  checkpoint: ReusableExtractionCheckpoint | null): ViralExtractProgress {
  const progress = emptyProgress();
  progress.pages.total = planned.length;
  progress.tiles.total = planned.reduce((sum, page) => sum + page.tileCount, 0);
  const pageResults = checkpoint?.pageResults ?? new Map<number, ViralRawPageExtraction>();
  const batches = checkpoint?.batches ?? new Map<string, ViralExtractBatchCheckpoint>();
  for (const [pageIndex, result] of pageResults) progress.pageResults![String(pageIndex)] = result;
  progress.batches = batchesAsRecord(batches);
  progress.pages.completed = pageResults.size;
  progress.reusedPages = pageResults.size;
  progress.reusedBatches = [...batches.values()]
    .filter(batch => !pageResults.has(batch.pageIndex)).length;
  progress.tiles.completed = planned.reduce((sum, page) => {
    if (pageResults.has(page.pageIndex)) return sum + page.tileCount;
    return sum + [...batches.values()]
      .filter(batch => batch.pageIndex === page.pageIndex)
      .reduce((count, batch) => count + batch.tileCount, 0);
  }, 0);
  return progress;
}

function parseIdentity(value: unknown): ViralSellingPointModelIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.model !== 'string') return null;
  const executionScope = record.executionScope === 'external' || record.executionScope === 'company'
    ? record.executionScope : undefined;
  return { id: record.id, name: record.name, model: record.model, ...(executionScope ? { executionScope } : {}) };
}

function sellingPointModelIdentityOf(model: Pick<ViralSellingPointVisionModel, 'id' | 'name' | 'model' | 'executionScope'>):
  ViralSellingPointModelIdentity {
  return { id: model.id, name: model.name, model: model.model,
    ...(model.executionScope ? { executionScope: model.executionScope } : {}) };
}

function runFromRow(row: RunRow): ViralExtractRunView {
  const progress = parseJson<Partial<ViralExtractProgress>>(row.progressJson, {});
  const counts = parseJson<Partial<ViralExtractCounts>>(row.countsJson, {});
  const errors = parseJson<unknown>(row.errorsJson, []);
  const settings = parseJson<Record<string, unknown>>(row.settingsJson, {});
  return {
    id: row.id,
    libraryId: row.libraryId,
    state: row.state,
    phase: row.phase || '',
    message: row.message,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    callCount: row.callCount,
    model: parseIdentity(settings.model),
    progress: { phase: row.phase || progress.phase || 'tiling', pages: { completed: 0, total: 0, ...(progress.pages ?? {}) },
      tiles: { completed: 0, total: 0, ...(progress.tiles ?? {}) }, reusedPages: progress.reusedPages ?? 0,
      verification: progress.verification,
      organization: progress.organization,
      reusedBatches: progress.reusedBatches ?? 0,
      ...(progress.recheck ? { recheck: progress.recheck } : {}),
      ...(typeof progress.checkpointVersion === 'number' ? { checkpointVersion: progress.checkpointVersion } : {}) },
    counts: { ...emptyCounts(), ...counts },
    errors: Array.isArray(errors) ? errors.filter((item): item is string => typeof item === 'string') : [],
  };
}

function libraryFromRow(row: LibraryRow, pointCount: number): ViralSellingPointLibraryView {
  const model = parseIdentity(parseJson<Record<string, unknown>>(row.modelJson, {}));
  const report = parseJson<ViralLibraryReport>(row.reportJson, {});
  const summary = parseStoredSellingPointSummary(report.summary);
  if (summary) report.summary = summary;
  else delete report.summary;
  return { id: row.id, revision: row.revision, status: row.status, createdAt: row.createdAt,
    model, pointCount, report, summary };
}

function pointsOf(db: Database.Database, libraryId: string, report: ViralLibraryReport): ViralSellingPointView[] {
  const rows = db.prepare(`SELECT id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt
    FROM live_mixcut_viral_selling_points WHERE libraryId=? ORDER BY ordinal ASC, rowid ASC`).all(libraryId) as PointRow[];
  const meta = report.pointMeta ?? {};
  return rows.map(row => {
    const pointMeta = meta[row.id];
    const pageIndexes = pointMeta?.pageIndexes ?? [];
    const evidenceRefs = pointMeta?.evidenceRefs?.length ? pointMeta.evidenceRefs
      : pageIndexes.map(pageIndex => ({ pageIndex, tileRef: '' }));
    return {
      id: row.id, ordinal: row.ordinal, title: row.title, factText: row.factText, detail: row.detail, evidence: row.evidence,
      limits: sortSellingPointLimits(parseJson<ViralSellingPointLimit[]>(row.limitsJson, [])),
      checked: row.checked === 1,
      pageIndexes,
      evidenceRefs,
      riskLevel: pointMeta?.riskLevel ?? 'low',
      evidenceGate: pointMeta?.evidenceGate ?? 'skipped',
    };
  });
}

function latestReadyRevision(db: Database.Database, projectId: string): number {
  return Number((db.prepare("SELECT max(revision) AS value FROM live_mixcut_viral_selling_point_libraries WHERE projectId=? AND status='ready'")
    .get(projectId) as { value: number | null }).value ?? 0);
}

function readRunRows(db: Database.Database, projectId: string, limit = 20): RunRow[] {
  return db.prepare(`SELECT * FROM live_mixcut_viral_extract_runs WHERE projectId=?
    ORDER BY startedAt DESC, rowid DESC LIMIT ${Math.max(1, Math.min(100, limit))}`).all(projectId) as RunRow[];
}

/**
 * 应用被强杀时没人把运行标成停止；租约过期后在读取时补一次：
 * 标为已停止并删掉没存成卖点的草稿版本，重开后由用户决定是否继续。
 */
function settleInterruptedRuns(db: Database.Database, projectId: string): void {
  const threshold = new Date(Date.now() - RUN_LEASE_MS).toISOString();
  const rows = db.prepare(`SELECT * FROM live_mixcut_viral_extract_runs
    WHERE projectId=? AND state='running' AND updatedAt<?`).all(projectId, threshold) as RunRow[];
  for (const row of rows) {
    db.transaction(() => {
      const result = db.prepare(
        "UPDATE live_mixcut_viral_extract_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'",
      ).run('上次提取没有正常结束（应用可能已关闭），已标为停止；可点「继续提取」只补没完成的批次', nowIso(), row.id);
      if (result.changes === 1) discardDraftLibrary(db, row);
    }).immediate();
  }
}

function discardDraftLibrary(db: Database.Database, run: RunRow): void {
  if (!run.libraryId) return;
  const library = db.prepare('SELECT status FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(run.libraryId) as { status: string } | undefined;
  if (library?.status !== 'draft') return;
  db.prepare('DELETE FROM live_mixcut_viral_selling_point_libraries WHERE id=?').run(run.libraryId);
}

/** 工单 05：该提取运行是否由当前数据库句柄在进程内实际驱动。 */
export function isSellingPointExtractionRunActive(db: Database.Database, runId: string): boolean {
  return Boolean(activeRuns.get(db)?.has(runId));
}

/**
 * 工单 05：把当前进程/数据库句柄里没有实际执行者的「运行中」提取标为已停止。
 * 已完成的切片批次断点保留，草稿版本丢弃；显式继续时只补未完成批次。
 */
export function settleOrphanedSellingPointExtraction(db: Database.Database, projectId: string): number {
  const rows = db.prepare(`SELECT * FROM live_mixcut_viral_extract_runs
    WHERE projectId=? AND state='running'`).all(projectId) as RunRow[];
  let settled = 0;
  for (const row of rows) {
    if (activeRuns.get(db)?.has(row.id)) continue;
    db.transaction(() => {
      const result = db.prepare(`UPDATE live_mixcut_viral_extract_runs
        SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'`)
        .run('上次提取因应用退出中断，已完成的切片批次保留，可继续提取只补未完成批次', nowIso(), row.id);
      if (result.changes === 1) discardDraftLibrary(db, row);
      settled += result.changes;
    }).immediate();
  }
  return settled;
}

export function readSellingPointsView(db: Database.Database, projectId: string, libraryId?: string,
  resumeModel?: ViralSellingPointModelIdentity | null): ViralSellingPointsView {
  assertProject(db, projectId);
  settleInterruptedRuns(db, projectId);
  const images = listDetailPageImages(db, projectId);
  const revision = latestReadyRevision(db, projectId);
  const libraryRows = db.prepare(`SELECT * FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?
    ORDER BY revision DESC`).all(projectId) as LibraryRow[];
  const countRows = db.prepare(`SELECT libraryId, count(*) AS count FROM live_mixcut_viral_selling_points
    WHERE libraryId IN (SELECT id FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?) GROUP BY libraryId`)
    .all(projectId) as Array<{ libraryId: string; count: number }>;
  const counts = new Map(countRows.map(row => [row.libraryId, row.count]));
  const libraries = libraryRows.filter(row => row.status === 'ready')
    .map(row => libraryFromRow(row, counts.get(row.id) ?? 0));
  const selectedRow = libraryId
    ? libraryRows.find(row => row.id === libraryId)
    : libraryRows.find(row => row.status === 'ready') ?? null;
  if (libraryId && !selectedRow) throw new BatchDomainError('not_found', '卖点库版本不存在');
  const library = selectedRow ? libraryFromRow(selectedRow, counts.get(selectedRow.id) ?? 0) : null;
  const points = selectedRow ? pointsOf(db, selectedRow.id, library!.report) : [];
  const summary = library?.summary ?? null;
  const latestRunRow = readRunRows(db, projectId, 1)[0];
  const sourceFingerprint = detailPageSourceFingerprint(db, projectId);
  const resume = inspectResume(db, projectId, images, sourceFingerprint, resumeModel ?? null).resume;
  return {
    revision,
    images,
    sourceFingerprint,
    libraries,
    library,
    summary,
    points,
    run: latestRunRow ? runFromRow(latestRunRow) : null,
    resume,
  };
}

/** 运行中轮询只读轻量进度：不重读全部卖点和版本列表。 */
export function readSellingPointProgress(db: Database.Database, projectId: string): { revision: number; run: ViralExtractRunView | null } {
  assertProject(db, projectId);
  settleInterruptedRuns(db, projectId);
  const row = readRunRows(db, projectId, 1)[0];
  return { revision: latestReadyRevision(db, projectId), run: row ? runFromRow(row) : null };
}

function assertProject(db: Database.Database, projectId: string): void {
  const project = db.prepare('SELECT id FROM live_mixcut_projects WHERE id=? AND deletedAt IS NULL').get(projectId);
  if (!project) throw new BatchDomainError('not_found', '任务不存在');
}

function summaryGroupSourcesFromExtraction(organized: readonly ViralOrganizedPoint[],
  facts: readonly ViralPointFact[]): ViralSellingPointSummaryGroupSource[] {
  const byId = new Map(facts.map(fact => [fact.id, fact]));
  return organized.map((group, index) => {
    const members = group.factIds.map(id => byId.get(id)).filter((fact): fact is ViralPointFact => Boolean(fact));
    const limits = sortSellingPointLimits([...new Map(members.flatMap(member => member.limits)
      .map(limit => [`${limit.kind}\u0000${limit.text}`, limit] as const)).values()]);
    return {
      input: { id: `G${index + 1}`, title: group.title.trim(), factIds: members.map(member => member.id), limits },
      members: members.map(member => ({
        title: member.title, fact: member.fact, evidenceQuote: member.evidenceQuote, limits: member.limits,
      })),
    };
  });
}

function summaryProductContextOf(pages: ViralLibraryReport['pages']): string {
  return [...new Set((pages ?? []).map(page => [page.productName, page.category, page.brand].filter(Boolean).join(' '))
    .filter(Boolean))].join('\n');
}

/**
 * 调用全局归纳并逐项校验：漏项、越界、重复引用、未核验数字/功效/型号、数字冲突未并列写清，
 * 都带反馈重试；三次仍不合格抛出失败，不发布新版本。每次真实模型调用都计入调用数。
 */
async function summarizeGroupsWithModel(model: ViralSellingPointVisionModel,
  groups: readonly ViralSellingPointSummaryGroupSource[], productContext: string, signal: AbortSignal,
  limiter: ReturnType<typeof createViralExtractLimiter>, retryOptions: ViralExtractRetryOptions,
  onCall: () => void): Promise<ResolvedSellingPointSummaryDraft> {
  const summarize = model.summarize;
  if (!summarize) throw new BatchDomainError('invalid_input', '当前模型不支持卖点归纳');
  let feedback: string | undefined;
  let lastIssue = '模型没有返回可用的卖点归纳';
  for (let attempt = 1; attempt <= SUMMARY_MAX_ATTEMPTS; attempt += 1) {
    signal.throwIfAborted();
    const draft = await runViralExtractRetry(limiter, retryOptions, signal, async () => {
      try {
        return await summarize.call(model, {
          groups: groups.map(group => group.input), productContext, signal,
          ...(feedback ? { feedback } : {}),
        });
      } finally {
        onCall();
      }
    });
    const validated = validateSellingPointSummaryDraft(draft, groups, productContext);
    if (validated.ok) return validated.value;
    lastIssue = validated.issue;
    feedback = `上次输出未通过检查：${validated.issue}。请返回完整结果：只用给定组编号 G1…，每个组恰好进入一个主题；`
      + '标题/详解/产品概括/可见画面要求里的数字、材质、认证、功效和型号只能来自所属事实的原文；'
      + '核心主题必须有可见画面要求，仅资料主题不得有；同一主题内同一单位数字不一致时要并列写清各自条件或全不写。';
  }
  throw new BatchDomainError('invalid_input', `卖点归纳未通过检查：${lastIssue}`);
}

export interface StartExtractionResult {
  run: ViralExtractRunView;
  libraryId: string;
  images: ViralDetailImageView[];
  sourceFingerprint: string;
  planned: PlannedPage[];
  checkpoint: ReusableExtractionCheckpoint | null;
}

interface ReusableExtractionCheckpoint {
  runId: string;
  pageResults: Map<number, ViralRawPageExtraction>;
  batches: Map<string, ViralExtractBatchCheckpoint>;
  sourceRun: RunRow;
}

interface ResumeInspection {
  resume: ViralExtractResumeView;
  checkpoint: ReusableExtractionCheckpoint | null;
}

function modelIdentityMatches(stored: ViralSellingPointModelIdentity,
  current: ViralSellingPointModelIdentity): boolean {
  if (stored.id !== current.id || stored.model !== current.model) return false;
  if (stored.executionScope && current.executionScope
    && stored.executionScope !== current.executionScope) return false;
  return true;
}

function readPageCheckpoints(value: unknown, planned: readonly PlannedPage[]): Map<number, ViralRawPageExtraction> {
  const result = new Map<number, ViralRawPageExtraction>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const raw = value as Record<string, unknown>;
  for (const page of planned) {
    const normalized = normalizeRawPageExtraction(raw[String(page.pageIndex)]);
    if (normalized) result.set(page.pageIndex, normalized);
  }
  return result;
}

function readBatchCheckpoints(value: unknown, planned: readonly PlannedPage[]): Map<string, ViralExtractBatchCheckpoint> {
  const result = new Map<string, ViralExtractBatchCheckpoint>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const raw of Object.values(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const pageIndex = Number(record.pageIndex);
    const startIndex = Number(record.startIndex);
    const tileCount = Number(record.tileCount);
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex >= planned.length) continue;
    const expected = plannedBatches(planned[pageIndex]!.tileCount)
      .find(batch => batch.startIndex === startIndex);
    if (!expected || expected.tileCount !== tileCount) continue;
    const normalized = normalizeRawPageExtraction(record.result);
    if (!normalized) continue;
    const checkpoint: ViralExtractBatchCheckpoint = {
      pageIndex, startIndex, tileCount, result: normalized,
    };
    result.set(batchKey(pageIndex, startIndex), checkpoint);
  }
  return result;
}

/**
 * One compatibility contract for GET metadata and POST resume. Only the latest
 * run is considered; a later successful run never falls back to older failures.
 */
function inspectResume(db: Database.Database, projectId: string, images: readonly ViralDetailImageView[],
  sourceFingerprint: string, model: ViralSellingPointModelIdentity | null,
  requestedRunId?: string): ResumeInspection {
  const latest = readRunRows(db, projectId, 1)[0];
  if (!latest) return { resume: emptyResume('还没有可继续的提取'), checkpoint: null };
  const runId = latest.id;
  if (requestedRunId && requestedRunId !== latest.id) {
    return {
      resume: { ...emptyResume('只能在最近一次提取上继续；请刷新或点「重新提取卖点」'),
        runId, sourceMatches: false, modelMatches: false },
      checkpoint: null,
    };
  }
  if (latest.state !== 'failed' && latest.state !== 'cancelled') {
    const reason = latest.state === 'running' ? '正在提取卖点'
      : '最近一次提取已成功；继续会从头生成新版卖点库';
    return { resume: { ...emptyResume(reason), runId }, checkpoint: null };
  }
  if (!model) {
    return { resume: { ...emptyResume('请先选择「AI 模型」'), runId }, checkpoint: null };
  }

  const settings = parseJson<Record<string, unknown>>(latest.settingsJson, {});
  const pageSettings = Array.isArray(settings.pages) ? settings.pages as Array<Record<string, unknown>> : [];
  const planned = plannedPages(images);
  const sourceMatches = settings.sourceFingerprint === sourceFingerprint
    && pageSettings.length === planned.length
    && planned.every((page, index) => pageSettings[index]?.pageIndex === page.pageIndex
      && pageSettings[index]?.contentFingerprint === page.contentFingerprint);
  const storedModel = parseIdentity(settings.model);
  const modelMatches = Boolean(storedModel && modelIdentityMatches(storedModel, model));
  const checkpointVersion = typeof settings.checkpointVersion === 'number'
    && Number.isSafeInteger(settings.checkpointVersion) ? settings.checkpointVersion : null;
  const resumeBase: ViralExtractResumeView = {
    available: false, runId, reason: null, sourceMatches, modelMatches, checkpointVersion,
  };
  if (!sourceMatches) {
    return { resume: { ...resumeBase, reason: '详情页已更换、删除或重排，不能用旧断点继续' }, checkpoint: null };
  }
  if (!modelMatches) {
    return { resume: { ...resumeBase, reason: 'AI 模型或运行方式已变化，不能用旧断点继续' }, checkpoint: null };
  }

  const tiling = settings.tiling && typeof settings.tiling === 'object' && !Array.isArray(settings.tiling)
    ? settings.tiling as Record<string, unknown> : null;
  const progress = parseJson<Record<string, unknown>>(latest.progressJson, {});
  const versioned = checkpointVersion === VIRAL_EXTRACT_CHECKPOINT_VERSION;
  const legacy = settings.checkpointVersion === undefined && progress.checkpointVersion === undefined;
  if (!legacy && (!versioned || progress.checkpointVersion !== checkpointVersion)) {
    return { resume: { ...resumeBase, reason: '断点版本不兼容，请重新提取卖点' }, checkpoint: null };
  }
  const planMatches = planned.every((page, index) =>
    pageSettings[index]?.tilePlanFingerprint === page.tilePlanFingerprint
    && pageSettings[index]?.tileCount === page.tileCount);
  if (versioned && (!tiling || tiling.batchSize !== TILE_BATCH_SIZE || !planMatches)) {
    return { resume: { ...resumeBase, reason: '切片计划或每批张数已变化，不能用旧断点继续' }, checkpoint: null };
  }

  const pageResults = readPageCheckpoints(progress.pageResults, planned);
  const batches = versioned ? readBatchCheckpoints(progress.batches, planned) : new Map();
  if (!pageResults.size && !batches.size) {
    return { resume: { ...resumeBase, reason: '上次提取还没有完成任何可复用的切片批次' }, checkpoint: null };
  }
  return {
    resume: { ...resumeBase, available: true },
    checkpoint: { runId: latest.id, pageResults, batches, sourceRun: latest },
  };
}

/** 模型回答可能缺字段、混入多余字段；只保留用得上的部分，形状不对的整页算失败。 */
export function normalizeRawPageExtraction(value: unknown, maxPoints = Number.MAX_SAFE_INTEGER): ViralRawPageExtraction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const points: ViralRawSellingPoint[] = [];
  const rawPoints = Array.isArray(record.points) ? record.points
    : Array.isArray(record.sellingPoints) ? record.sellingPoints : null;
  if (!rawPoints) return null;
  const limit = Number.isSafeInteger(maxPoints) && maxPoints >= 0 ? maxPoints : rawPoints.length;
  for (const item of rawPoints.slice(0, limit)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const point = item as Record<string, unknown>;
    const title = typeof point.title === 'string' ? point.title.trim().slice(0, 120) : '';
    const fact = typeof point.fact === 'string' ? point.fact.trim().slice(0, 500)
      : typeof point.factText === 'string' ? point.factText.trim().slice(0, 500) : '';
    if (!title || !fact) continue;
    const evidenceQuote = [point.evidenceQuote, point.evidence, point.quote]
      .find((value): value is string => typeof value === 'string' && Boolean(value.trim()))?.trim().slice(0, 500) ?? '';
    const tileRefs = Array.isArray(point.tileRefs)
      ? point.tileRefs.filter((ref): ref is string => typeof ref === 'string' && Boolean(ref.trim())).map(ref => ref.trim()).slice(0, 8) : [];
    const limits = normalizeSellingPointLimits(point.limits ?? point.qualifiers ?? point.conditions);
    const confidence = typeof point.confidence === 'string' ? point.confidence.trim().slice(0, 20) : '';
    points.push({ title, fact, evidenceQuote, tileRefs, limits, confidence });
  }
  if (rawPoints.length && !points.length) return null;
  return {
    productName: typeof record.productName === 'string' ? record.productName.trim().slice(0, 120) : '',
    category: typeof record.category === 'string' ? record.category.trim().slice(0, 60) : '',
    brand: typeof record.brand === 'string' ? record.brand.trim().slice(0, 60) : '',
    points,
  };
}

export interface ExtractionOptions {
  expectedRevision: number;
  signal?: AbortSignal;
  /** Explicit client intent. Omitted keeps the legacy latest-run auto resume. */
  intent?: { mode: 'fresh' } | { mode: 'resume'; runId: string };
  /** Tests can inject deterministic jitter and zero-delay backoff. */
  retry?: ViralExtractRetryOptions;
  concurrency?: ViralExtractConcurrencyOptions;
  /** 只限制本轮证据复核模型调用（3 工单；缺省不设额外上限）。 */
  verificationBudgetCalls?: number;
  /** 同证据复核每批最多几条；缺省 6。 */
  recheckMaxBatchSize?: number;
}

/**
 * 点「提取卖点」后才调用。所有模型调用都在这里串起来：按图片顺序切片、分批看图、
 * 去重、可疑卖点复看一次、跨页同一商品检查、整理成核心卖点＋详解，最后存成新版本。
 */
export async function organizeSellingPointExtraction(db: Database.Database, projectId: string,
  input: ExtractionOptions, model: ViralSellingPointVisionModel | null): Promise<ViralSellingPointsView> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续提取卖点');
  input.signal?.throwIfAborted();
  const identity = model ? sellingPointModelIdentityOf(model) : null;
  const started = db.transaction((): StartExtractionResult => {
    assertProject(db, projectId);
    const view = readSellingPointsView(db, projectId, undefined, identity);
    if (view.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '详情页或卖点库已更新，请刷新后重试');
    if (view.run?.state === 'running') throw new BatchDomainError('conflict', '正在提取卖点，请等待完成或先停止');
    if (!view.images.length) throw new BatchDomainError('invalid_input', '请先导入详情页图片');
    if (!model) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
    if (input.intent && input.intent.mode !== 'fresh' && input.intent.mode !== 'resume') {
      throw new BatchDomainError('invalid_input', '提取意图无效');
    }
    if (input.intent?.mode === 'resume'
      && (typeof input.intent.runId !== 'string' || !input.intent.runId)) {
      throw new BatchDomainError('invalid_input', '继续提取缺少运行编号');
    }
    const planned = plannedPages(view.images);
    let checkpoint: ReusableExtractionCheckpoint | null = null;
    if (input.intent?.mode === 'resume') {
      const inspection = inspectResume(db, projectId, view.images, view.sourceFingerprint, identity, input.intent.runId);
      if (!inspection.checkpoint || !inspection.resume.available || inspection.resume.runId !== input.intent.runId) {
        throw new BatchDomainError('conflict',
          `不能继续提取：${inspection.resume.reason ?? '断点已失效'}。请刷新或点「重新提取卖点」`);
      }
      checkpoint = inspection.checkpoint;
    } else if (!input.intent) {
      const inspection = inspectResume(db, projectId, view.images, view.sourceFingerprint, identity);
      if (inspection.checkpoint && inspection.resume.available) checkpoint = inspection.checkpoint;
    }
    const revision = Number((db.prepare('SELECT max(revision) AS value FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?')
      .get(projectId) as { value: number | null }).value ?? 0) + 1;
    const libraryId = randomUUID();
    const createdAt = nowIso();
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,'draft','{}',?)`)
      .run(libraryId, projectId, revision, view.sourceFingerprint, JSON.stringify(identity), createdAt);
    const progress = hydrateCheckpointProgress(planned, checkpoint);
    const runId = randomUUID();
    db.prepare(`INSERT INTO live_mixcut_viral_extract_runs
      (id,projectId,libraryId,state,phase,settingsJson,progressJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
      VALUES (?,?,?,'running','tiling',?,?,?,'[]',0,NULL,?,?)`).run(runId, projectId, libraryId,
      JSON.stringify({
        checkpointVersion: VIRAL_EXTRACT_CHECKPOINT_VERSION,
        sourceFingerprint: view.sourceFingerprint,
        model: identity,
        tiling: {
          version: TILE_PLAN_VERSION,
          batchSize: TILE_BATCH_SIZE,
          maxTilesPerPage: VIRAL_TILE_LIMITS.maxTilesPerPage,
        },
        pages: planned.map(page => ({
          pageIndex: page.pageIndex,
          contentFingerprint: page.contentFingerprint,
          filename: page.filename,
          width: page.width,
          height: page.height,
          tileCount: page.tileCount,
          tilePlanFingerprint: page.tilePlanFingerprint,
        })),
        ...(checkpoint ? { reuseRunId: checkpoint.runId } : {}),
      }),
      JSON.stringify(progress), JSON.stringify(emptyCounts()), createdAt, createdAt);
    return { run: runFromRow(db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as RunRow),
      libraryId, images: view.images, sourceFingerprint: view.sourceFingerprint, planned, checkpoint };
  }).immediate();
  return runExtraction(db, projectId, started, model!, input.signal, input.retry, input.concurrency, input);
}

async function runExtraction(db: Database.Database, projectId: string, started: StartExtractionResult,
  model: ViralSellingPointVisionModel, outerSignal?: AbortSignal, retryOptions: ViralExtractRetryOptions = {},
  concurrencyOptions: ViralExtractConcurrencyOptions = {},
  verificationOptions: Pick<ExtractionOptions, 'verificationBudgetCalls' | 'recheckMaxBatchSize'> = {}): Promise<ViralSellingPointsView> {
  const runId = started.run.id;
  const controller = new AbortController();
  const controllers = activeRuns.get(db) ?? new Map<string, AbortController>();
  activeRuns.set(db, controllers);
  controllers.set(runId, controller);
  processLifecycle.requestControllers.add(controller);
  const signal = AbortSignal.any([controller.signal, ...(outerSignal ? [outerSignal] : [])]);
  // pageResults + 每批检查点一起落库；续提只补缺失批次。
  const progress = hydrateCheckpointProgress(started.planned, started.checkpoint);
  const counts = emptyCounts();
  const errors: string[] = [];
  const pageResults = new Map<number, ViralRawPageExtraction>(started.checkpoint?.pageResults ?? []);
  const batches = new Map<string, ViralExtractBatchCheckpoint>(started.checkpoint?.batches ?? []);
  // 03 工单：上一轮已核实且原文明确的条目按稳定身份复用；缺项/无效格式不落缓存。
  const recheckCache = new Map<string, ViralRecheckCacheEntry>();
  if (started.checkpoint) {
    const previousProgress = parseJson<Partial<ViralExtractProgress>>(started.checkpoint.sourceRun.progressJson, {});
    for (const [key, value] of Object.entries(previousProgress.rechecks ?? {})) {
      if (isUsableViralRecheckCacheEntry(value, key)) recheckCache.set(key, value);
    }
  }
  const syncRecheckProgress = () => {
    if (recheckCache.size) progress.rechecks = Object.fromEntries(recheckCache);
    else delete progress.rechecks;
  };
  const pageIdentities: ViralPageIdentity[] = [];
  const pageInfo = new Map<number, { pageIndex: number; filename: string; width: number; height: number; tileCount: number }>();
  const limiter = createViralExtractLimiter(concurrencyOptions);
  let phase: ViralExtractPhase = 'tiling';

  const updateRun = () => {
    progress.phase = phase;
    const result = db.prepare(`UPDATE live_mixcut_viral_extract_runs SET phase=?,progressJson=?,countsJson=?,errorsJson=?,
      callCount=?,message=NULL,updatedAt=? WHERE id=? AND state='running'`).run(
      phase, JSON.stringify(progress), JSON.stringify(counts), JSON.stringify(errors),
      counts.modelCalls, nowIso(), runId);
    if (result.changes !== 1) {
      throw new BatchDomainError('conflict', '这次提取已停止或失效，请刷新后继续未完成项');
    }
  };
  const assertRunActive = () => {
    const row = db.prepare('SELECT state,updatedAt FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as
      { state: string; updatedAt: string } | undefined;
    if (!row || row.state !== 'running' || Date.now() - Date.parse(row.updatedAt) > RUN_LEASE_MS) {
      throw new BatchDomainError('conflict', '这次提取已停止或失效，请刷新后继续未完成项');
    }
  };
  const heartbeat = setInterval(() => {
    const result = db.prepare("UPDATE live_mixcut_viral_extract_runs SET updatedAt=? WHERE id=? AND state='running'")
      .run(nowIso(), runId);
    if (result.changes !== 1) clearInterval(heartbeat);
  }, HEARTBEAT_MS);
  const refreshCheckpointProgress = () => {
    progress.batches = batchesAsRecord(batches);
    progress.pageResults = Object.fromEntries([...pageResults.entries()]
      .sort((left, right) => left[0] - right[0]));
    progress.pages.completed = pageResults.size;
    progress.tiles.completed = started.planned.reduce((sum, page) => {
      if (pageResults.has(page.pageIndex)) return sum + page.tileCount;
      return sum + [...batches.values()]
        .filter(batch => batch.pageIndex === page.pageIndex)
        .reduce((count, batch) => count + batch.tileCount, 0);
    }, 0);
  };
  const composePageIfReady = (pageIndex: number): ViralRawPageExtraction | null => {
    if (pageResults.has(pageIndex)) return pageResults.get(pageIndex)!;
    const planned = started.planned[pageIndex]!;
    const expected = plannedBatches(planned.tileCount);
    const pageBatches = expected.map(batch => batches.get(batchKey(pageIndex, batch.startIndex)));
    if (pageBatches.some(batch => !batch)) return null;
    const merged = pageBatches.reduce<ViralRawPageExtraction | null>(
      (current, batch) => mergePageExtraction(current, batch!.result), null,
    ) ?? { productName: '', category: '', brand: '', points: [] };
    pageResults.set(pageIndex, merged);
    return merged;
  };
  const recordBatchSuccess = (pageIndex: number, startIndex: number, tileCount: number,
    result: ViralRawPageExtraction) => {
    const checkpoint: ViralExtractBatchCheckpoint = { pageIndex, startIndex, tileCount, result };
    batches.set(batchKey(pageIndex, startIndex), checkpoint);
    composePageIfReady(pageIndex);
    refreshCheckpointProgress();
    updateRun();
  };
  let finished: ViralExtractRunState = 'failed';
  let finishMessage: string | null = null;
  try {
    // 第一步：切片。长图按宽 1024、约 1024 高、12% 重叠切；超过 50 张自动加大切片高度。
    phase = 'tiling';
    const pageTiles = new Map<number, ViralDetailTile[]>();
    for (let pageIndex = 0; pageIndex < started.images.length; pageIndex += 1) {
      signal.throwIfAborted();
      assertRunActive();
      const image = started.images[pageIndex]!;
      const tiled = await tileDetailImage(resolveDetailPageFilePath(image.storagePath));
      const planned = started.planned[pageIndex]!;
      if (pagePlanFingerprint(tiled.plan) !== planned.tilePlanFingerprint
        || tiled.tiles.length !== planned.tileCount) {
        throw new BatchDomainError('conflict', '详情页切片计划已变化，请刷新后重新提取卖点');
      }
      const tiles = tiled.tiles.map(tile => ({ ...tile, index: tile.index }));
      pageTiles.set(pageIndex, tiles);
      pageInfo.set(pageIndex, { pageIndex, filename: image.sourceName, width: tiled.width, height: tiled.height, tileCount: tiles.length });
      counts.pages += 1;
      counts.tiles += tiles.length;
      updateRun();
    }

    // 第二步：按图片顺序看图提取。已有的页面直接复用，不重复调模型。
    phase = 'extract';
    updateRun();
    for (let pageIndex = 0; pageIndex < started.images.length; pageIndex += 1) {
      signal.throwIfAborted();
      assertRunActive();
      const info = pageInfo.get(pageIndex)!;
      const tiles = pageTiles.get(pageIndex)!;
      composePageIfReady(pageIndex);
      if (!pageResults.has(pageIndex)) {
        const pendingBatches = plannedBatches(tiles.length)
          .filter(batch => !batches.has(batchKey(pageIndex, batch.startIndex)))
          .map(batch => ({
            startIndex: batch.startIndex,
            tileCount: batch.tileCount,
            tiles: tiles.slice(batch.startIndex - 1, batch.startIndex - 1 + batch.tileCount),
          }));
        // 同一页内的切片批次互不依赖；动态并发，合并时仍按切片原顺序。
        await mapWithViralExtractRetry(pendingBatches, limiter, retryOptions, signal, async batch => {
          signal.throwIfAborted();
          assertRunActive();
          try {
            const raw = await model.extract({
              pageIndex, filename: info.filename, pageWidth: info.width, pageHeight: info.height,
              tileCount: tiles.length, startIndex: batch.startIndex, tiles: batch.tiles, signal,
            });
            const normalized = normalizeRawPageExtraction(raw);
            if (!normalized) throw createProviderOutputError({ kind: 'invalid_json', providerName: model.name });
            recordBatchSuccess(pageIndex, batch.startIndex, batch.tileCount, normalized);
            return normalized;
          } finally {
            counts.modelCalls += 1;
            updateRun();
          }
        });
      }
      const page = composePageIfReady(pageIndex);
      if (!page) throw new BatchDomainError('conflict', '详情页批次进度不完整，请刷新后重新提取卖点');
      pageIdentities.push({ pageIndex, filename: info.filename, productName: page.productName, category: page.category, brand: page.brand });
      refreshCheckpointProgress();
      updateRun();
    }
    counts.rawPoints = [...pageResults.values()].reduce((sum, page) => sum + page.points.length, 0);

    // 第三步：跨页同一商品检查。疑似不同商品就直接拦下，不继续花钱整理。
    const conflict = findViralCrossProductConflict(pageIdentities);
    if (conflict) {
      finished = 'failed';
      finishMessage = `第 ${conflict.first.pageIndex + 1} 张详情页（${conflict.first.productName}）与第 `
        + `${conflict.second.pageIndex + 1} 张详情页（${conflict.second.productName}）疑似不同商品，已停止提取；`
        + '请只保留同一件商品的详情页后重试';
      errors.push(finishMessage);
      throw new BatchDomainError('invalid_input', finishMessage);
    }

    // 第四步：跨页去重，保留先出现的那条。
    phase = 'dedupe';
    const flattened: ViralSellingPointCandidate[] = [];
    for (let pageIndex = 0; pageIndex < started.images.length; pageIndex += 1) {
      const page = pageResults.get(pageIndex)!;
      for (const point of page.points) {
        flattened.push({ ...point, detail: '', limits: sortSellingPointLimits(point.limits), riskLevel: classifySellingPointRisk(point), pageIndex });
      }
    }
    const deduped = dedupeSellingPointCandidates(flattened);
    counts.dedupedPoints = deduped.points.length;
    updateRun();

    // 第五步：证据核验。结构不完整、促销价格直接排除；带数字/材质/认证/功效的可疑卖点复看一次。
    phase = 'verify';
    const pageTileCounts = started.images.map((_, index) => pageTiles.get(index)?.length ?? 0);
    const eligible: Array<ViralSellingPointCandidate & { evidenceGate: 'passed' | 'skipped' }> = [];
    const pointMeta: ViralLibraryReport['pointMeta'] = {};
    type VerificationResult = {
      point: (ViralSellingPointCandidate & { evidenceGate: 'passed' | 'skipped' }) | null;
      error: string | null;
    };
    // 可疑卖点各自只复看自己的证据，互不依赖；并发执行，入选与错误仍按原候选顺序入账。
    const verificationResults: VerificationResult[] = deduped.points.map((point): VerificationResult => {
      const structural = checkSellingPointStructure({ ...point, tileRefs: point.tileRefs },
        { pageCount: started.images.length, pageTileCounts });
      if (!structural.ok) {
        counts.excludedPoints += 1;
        return { point: null, error: `「${point.title}」证据不足，已排除：${structural.issues.join('；')}` };
      }
      if (isPromotionSellingPoint(point)) {
        counts.excludedPoints += 1;
        return { point: null, error: `「${point.title}」是价格或促销信息，已排除` };
      }
      if (point.riskLevel !== 'high') return { point: { ...point, evidenceGate: 'skipped' }, error: null };
      counts.suspiciousPoints += 1;
      return { point: null, error: null };
    });
    const suspiciousIndexes = deduped.points
      .map((point, index) => point.riskLevel === 'high' && !verificationResults[index]!.error ? index : -1)
      .filter(index => index >= 0);
    const verification = { completed: 0, total: suspiciousIndexes.length };
    progress.verification = verification;
    updateRun();
    const verificationRetry = { ...retryOptions, retryAmbiguousCompany400: true };
    type VerificationEntry = {
      index: number;
      point: ViralSellingPointCandidate;
      tiles: ViralDetailTile[];
      input: ViralRecheckItemInput;
      cacheKey: string;
    };
    const entryModel = { id: model.id, name: model.name, model: model.model,
      ...(model.executionScope ? { executionScope: model.executionScope } : {}) };
    const recheckInputs: ViralRecheckItemInput[] = suspiciousIndexes.map(index => {
      const point = deduped.points[index]!;
      const tiles = selectViralEvidenceTiles(pageTiles.get(point.pageIndex) ?? [], point.tileRefs);
      const planned = started.planned[point.pageIndex]!;
      const productName = pageIdentities.find(identity => identity.pageIndex === point.pageIndex)?.productName ?? '';
      return {
        index, pageIndex: point.pageIndex, pageContentFingerprint: planned.contentFingerprint,
        tilePlanFingerprint: planned.tilePlanFingerprint, productName,
        claim: point.evidenceQuote || point.fact, fact: point.fact, limits: point.limits,
        tileRefs: point.tileRefs, tiles,
      };
    });
    const batchCapability = typeof model.recheckBatch === 'function';
    const plannedBatching = estimateViralRecheckBatching(recheckInputs, { maxBatchSize: verificationOptions.recheckMaxBatchSize ?? VIRAL_RECHECK_MAX_BATCH });
    const recheckStats = {
      groups: plannedBatching.groups, batches: plannedBatching.batches,
      callsWithoutBatching: plannedBatching.callsWithoutBatching,
      callsWithBatching: batchCapability ? plannedBatching.callsWithBatching : plannedBatching.callsWithoutBatching,
      maxSavedCalls: batchCapability ? plannedBatching.maxSavedCalls : 0,
      cacheHits: 0, modelCalls: 0, retries: 0, unverified: 0, elapsedMs: 0,
    };
    progress.recheck = recheckStats;
    const entries: VerificationEntry[] = recheckInputs.map(inputItem => {
      const point = deduped.points[inputItem.index]!;
      return {
        index: inputItem.index, point, tiles: selectViralEvidenceTiles(pageTiles.get(point.pageIndex) ?? [], point.tileRefs),
        input: inputItem, cacheKey: viralRecheckCacheKey(inputItem, entryModel),
      };
    });
    const settleVerification = (entry: VerificationEntry, outcome: {
      accepted: boolean; quote?: string | null; issues?: readonly string[];
      reason?: string | null; explicit: boolean; cacheable: boolean; unverified?: boolean;
    }) => {
      if (outcome.cacheable && outcome.explicit) {
        const record = cacheEntryForViralRecheck({
          cacheKey: entry.cacheKey, quote: outcome.quote ?? null, accepted: outcome.accepted,
          issues: outcome.issues ?? [],
        });
        if (record) {
          recheckCache.set(entry.cacheKey, record);
          syncRecheckProgress();
        }
      }
      if (outcome.accepted) {
        counts.verifiedPoints += 1;
        verificationResults[entry.index] = { point: { ...entry.point, evidenceGate: 'passed' }, error: null };
      } else {
        counts.excludedPoints += 1;
        const reason = outcome.reason ?? outcome.issues?.[0] ?? null;
        verificationResults[entry.index] = { point: null, error: outcome.unverified
          ? `「${entry.point.title}」复核未完成，未核实项已排除：${reason ?? '模型没有返回可核验的逐项结果'}`
          : outcome.quote === null
            ? `「${entry.point.title}」复看后没有在详情页找到原文依据，已排除`
            : `「${entry.point.title}」复看证据未通过：${reason ?? '原文与主张或限定不一致'}，已排除` };
      }
      verification.completed += 1;
      updateRun();
    };
    const markUnverified = (entry: VerificationEntry, reason: string) => {
      recheckStats.unverified += 1;
      settleVerification(entry, { accepted: false, explicit: false, cacheable: false, unverified: true, reason });
    };
    const maxVerificationCalls = typeof verificationOptions.verificationBudgetCalls === 'number'
      && Number.isFinite(verificationOptions.verificationBudgetCalls) && verificationOptions.verificationBudgetCalls >= 0
      ? Math.floor(verificationOptions.verificationBudgetCalls) : Number.POSITIVE_INFINITY;
    let verificationCalls = 0;
    let pendingEntries: VerificationEntry[] = [];
    for (const entry of entries) {
      const cached = recheckCache.get(entry.cacheKey);
      if (cached && isUsableViralRecheckCacheEntry(cached, entry.cacheKey)) {
        recheckStats.cacheHits += 1;
        settleVerification(entry, {
          accepted: cached.accepted, quote: cached.quote, issues: cached.issues,
          reason: cached.issues[0] ?? (cached.quote === null ? '复看后没有在详情页找到原文依据' : '复看证据未通过'),
          explicit: true, cacheable: false,
        });
      } else pendingEntries.push(entry);
    }
    if (pendingEntries.length && model.recheckBatch) {
      const groups = planViralRecheckBatches({
        items: pendingEntries.map(entry => entry.input), model: entryModel,
        maxBatchSize: verificationOptions.recheckMaxBatchSize ?? VIRAL_RECHECK_MAX_BATCH,
      });
      const byIndex = new Map(pendingEntries.map(entry => [entry.index, entry]));
      await mapViralExtractJobs(groups, limiter, verificationRetry, signal, async (group, request) => {
        let unresolved = group.items.map(item => byIndex.get(item.index)).filter((entry): entry is VerificationEntry => Boolean(entry));
        let attempts = 0;
        for (let round = 0; round <= VIRAL_RECHECK_MAX_RETRIES && unresolved.length; round += 1) {
          // 网络退避只能重发当前尚未核实的条目。领取并发额度后再扣本次调用预算。
          const items = unresolved.map(entry => ({ itemId: `r${entry.index}`, claim: entry.input.claim,
            fact: entry.input.fact, limits: [...entry.input.limits] }));
          const response = await request(async requestSignal => {
            assertRunActive();
            if (verificationCalls >= maxVerificationCalls) return null;
            verificationCalls += 1;
            if (attempts++ > 0) recheckStats.retries += 1;
            const startedAt = performance.now();
            try {
              return { raw: await model.recheckBatch!({ items, tiles: group.tiles, signal: requestSignal }) };
            } finally {
              recheckStats.elapsedMs += Math.round(performance.now() - startedAt);
              counts.modelCalls += 1;
              recheckStats.modelCalls += 1;
              updateRun();
            }
          });
          if (!response) {
            for (const entry of unresolved) markUnverified(entry, '复核调用预算已用尽');
            return true;
          }
          const parsed = parseViralRecheckBatchResponse(response.raw, items.map(item => item.itemId));
          const retry: VerificationEntry[] = [];
          for (const entry of unresolved) {
            const responseItem = parsed.results.get(`r${entry.index}`);
            if (!responseItem) { retry.push(entry); continue; }
            const validation = responseItem.quote === null
              ? { accepted: false, issues: ['模型未找到原文'], reason: '复看后没有在详情页找到原文依据' }
              : verifyViralRecheckQuote({
                claim: entry.input.claim, fact: entry.input.fact, limits: entry.input.limits,
                applicableModels: entry.input.applicableModels, quote: responseItem.quote,
              });
            settleVerification(entry, { accepted: validation.accepted, quote: responseItem.quote,
              issues: validation.issues, reason: validation.reason, explicit: true, cacheable: true });
          }
          unresolved = retry;
        }
        for (const entry of unresolved) markUnverified(entry, '重试后仍未返回不冲突的逐项原文');
        return true;
      });
      pendingEntries = [];
    }
    // 旧适配器没有批量能力时仍逐条复看，沿用原有并发、退避与重试语义。
    if (pendingEntries.length) {
      await mapWithViralExtractRetry(pendingEntries, limiter, verificationRetry, signal, async entry => {
        signal.throwIfAborted();
        assertRunActive();
        if (verificationCalls >= maxVerificationCalls) {
          markUnverified(entry, '复核调用预算已用尽');
          return true;
        }
        verificationCalls += 1;
        let verdict: { quote: string | null } | undefined;
        const startedAt = performance.now();
        try {
          verdict = await model.recheck({ claim: entry.input.claim, tiles: entry.tiles, signal });
        } finally {
          recheckStats.elapsedMs += Math.round(performance.now() - startedAt);
          counts.modelCalls += 1;
          recheckStats.modelCalls += 1;
          updateRun();
        }
        const quote = verdict && Object.prototype.hasOwnProperty.call(verdict, 'quote') ? verdict.quote : undefined;
        if (quote === undefined) { markUnverified(entry, '模型没有返回逐字原文'); return true; }
        const validation = quote === null
          ? { accepted: false, issues: ['模型未找到原文'], reason: '复看后没有在详情页找到原文依据' }
          : verifyViralRecheckQuote({
            claim: entry.input.claim, fact: entry.input.fact, limits: entry.input.limits,
            applicableModels: entry.input.applicableModels, quote,
          });
        settleVerification(entry, { accepted: validation.accepted, quote, issues: validation.issues,
          reason: validation.reason, explicit: true, cacheable: true });
        return true;
      });
    }
    for (const result of verificationResults) {
      if (result.point) eligible.push(result.point);
      else if (result.error) errors.push(result.error);
    }
    updateRun();
    counts.usablePoints = eligible.length;
    if (!eligible.length) {
      finished = 'failed';
      finishMessage = counts.rawPoints
        ? '没有从详情页提取到可用卖点：' + summarizeExclusions(errors, counts)
        : '没有从详情页提取到卖点：模型没有识别出任何卖点，请换图或换模型重试';
      errors.push(finishMessage);
      throw new BatchDomainError('invalid_input', finishMessage);
    }

    // 第六步：全局整理成「核心卖点＋详解」。每条事实必须且只能归属一组。
    phase = 'organize';
    const facts: ViralPointFact[] = eligible.map((point, index) => ({
      id: `F${index + 1}`, title: point.title, fact: point.fact,
      evidenceQuote: point.evidenceQuote, limits: point.limits,
    }));
    const productContext = [...new Set(pageIdentities.map(item => [item.productName, item.category, item.brand].filter(Boolean).join(' ')).filter(Boolean))].join('\n');
    const organized = await organizeFacts(model, facts, signal, productContext, limiter, retryOptions, (status, calls) => {
      progress.organization = status;
      counts.modelCalls += calls;
      updateRun();
    });
    signal.throwIfAborted();
    let resolvedSummary: ResolvedSellingPointSummaryDraft | null = null;
    if (typeof model.summarize === 'function') {
      const summaryGroups = summaryGroupSourcesFromExtraction(organized, facts);
      resolvedSummary = await summarizeGroupsWithModel(model, summaryGroups, productContext, signal, limiter, retryOptions,
        () => {
          counts.modelCalls += 1;
          updateRun();
        });
      signal.throwIfAborted();
    }
    for (const [index, point] of eligible.entries()) {
      const factId = facts[index]!.id;
      const groupIndex = organized.findIndex(group => group.factIds.includes(factId));
      const existing = pointMeta![`group-${groupIndex}`] ?? {
        pageIndexes: [], evidenceRefs: [], riskLevel: point.riskLevel, evidenceGate: point.evidenceGate,
      };
      const pageIndexes = [...new Set([...existing.pageIndexes, point.pageIndex])].sort((left, right) => left - right);
      const refs = point.tileRefs.length ? point.tileRefs.map(tileRef => ({ pageIndex: point.pageIndex, tileRef }))
        : [{ pageIndex: point.pageIndex, tileRef: '' }];
      const evidenceRefs = [...new Map([...(existing.evidenceRefs ?? []), ...refs]
        .map(ref => [`${ref.pageIndex}\u0000${ref.tileRef}`, ref] as const)).values()];
      pointMeta![`group-${groupIndex}`] = { pageIndexes, evidenceRefs,
        riskLevel: point.riskLevel === 'high' ? 'high' : existing.riskLevel, evidenceGate: point.evidenceGate };
    }

    // 第七步：存成新版本。旧版本保留，已写好的脚本可以追溯当时用的卖点。
    phase = 'save';
    updateRun();
    const libraryId = started.libraryId;
    const savedPoints = savePoints(db, projectId, libraryId, organized, eligible, pageIdentities, pageTiles, pageInfo,
      started.sourceFingerprint, sellingPointModelIdentityOf(model), counts, pointMeta);
    let summary: ViralSellingPointSummary | null = null;
    if (resolvedSummary) {
      if (savedPoints.length !== organized.length) {
        throw new BatchDomainError('conflict', '卖点整理结果与事实数量不一致，未发布卖点库');
      }
      summary = buildSellingPointSummary(resolvedSummary, savedPoints.map(saved => [saved.id]), {
        model: sellingPointModelIdentityOf(model), generatedAt: nowIso(),
      });
    }
    counts.organizedPoints = savedPoints.length;
    counts.usablePoints = eligible.length;
    const report: ViralLibraryReport = {
      sourceFingerprint: started.sourceFingerprint,
      pages: pageIdentities.map(identity => {
        const info = pageInfo.get(identity.pageIndex)!;
        return { pageIndex: identity.pageIndex, filename: info.filename, width: info.width, height: info.height,
          tileCount: info.tileCount, productName: identity.productName, category: identity.category, brand: identity.brand };
      }),
      counts: { ...counts },
      pointMeta,
      ...(summary ? { summary } : {}),
    };
    db.transaction(() => {
      const libraryUpdate = db.prepare(
        "UPDATE live_mixcut_viral_selling_point_libraries SET status='ready',reportJson=? WHERE id=? AND status='draft'",
      ).run(JSON.stringify(report), libraryId);
      if (libraryUpdate.changes !== 1) {
        throw new BatchDomainError('conflict', '这次提取已停止或失效，未发布卖点库');
      }
      progress.phase = 'done';
      const progressUpdate = db.prepare(`UPDATE live_mixcut_viral_extract_runs
        SET phase='done',progressJson=?,countsJson=?,errorsJson=?,callCount=?,updatedAt=?
        WHERE id=? AND state='running'`).run(
        JSON.stringify(progress), JSON.stringify(counts), JSON.stringify(errors), counts.modelCalls, nowIso(), runId,
      );
      if (progressUpdate.changes !== 1) {
        throw new BatchDomainError('conflict', '这次提取已停止或失效，未完成发布');
      }
      const runUpdate = db.prepare(`UPDATE live_mixcut_viral_extract_runs
        SET state='completed',phase='done',message=?,updatedAt=? WHERE id=? AND state='running'`)
        .run(savedPoints.length ? `已提取 ${savedPoints.length} 条卖点` : null, nowIso(), runId);
      if (runUpdate.changes !== 1) {
        throw new BatchDomainError('conflict', '这次提取已停止或失效，未完成发布');
      }
    }).immediate();
    finished = 'completed';
    return { ...readSellingPointsView(db, projectId, libraryId, sellingPointModelIdentityOf(model)),
      publishedLibraryId: libraryId };
  } catch (error) {
    if (finished === 'completed') throw error;
    const currentRow = db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as RunRow | undefined;
    if (currentRow && currentRow.state !== 'running') {
      finished = currentRow.state;
      finishMessage = currentRow.message;
      return { ...readSellingPointsView(db, projectId, undefined, sellingPointModelIdentityOf(model)),
        publishedLibraryId: null };
    }
    const info = viralExtractErrorInfo(error, signal);
    const aborted = signal.aborted || info.providerError?.category === 'cancelled';
    finished = aborted ? 'cancelled' : 'failed';
    finishMessage = aborted
      ? '本次提取已停止，已完成的切片批次保留，可点「继续提取」只补没完成的批次'
      : info.message;
    if (!errors.includes(finishMessage)) errors.push(finishMessage);
    db.transaction(() => {
      const result = db.prepare(`UPDATE live_mixcut_viral_extract_runs
        SET state=?,phase=?,progressJson=?,countsJson=?,errorsJson=?,callCount=?,message=?,updatedAt=?
        WHERE id=? AND state='running'`).run(
        finished, phase, JSON.stringify(progress), JSON.stringify(counts), JSON.stringify(errors),
        counts.modelCalls, finishMessage, nowIso(), runId,
      );
      if (result.changes === 1) {
        discardDraftLibrary(db, db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as RunRow);
      }
    }).immediate();
    return { ...readSellingPointsView(db, projectId, undefined, sellingPointModelIdentityOf(model)),
      publishedLibraryId: null };
  } finally {
    clearInterval(heartbeat);
    controllers.delete(runId);
    processLifecycle.requestControllers.delete(controller);
  }
}

/** 同一页分几批看图时按字段合并：身份信息取首个非空，卖点按批次顺序追加。 */
function mergePageExtraction(left: ViralRawPageExtraction | null, right: ViralRawPageExtraction): ViralRawPageExtraction {
  if (!left) return right;
  return {
    productName: left.productName || right.productName,
    category: left.category || right.category,
    brand: left.brand || right.brand,
    points: [...left.points, ...right.points],
  };
}

function summarizeExclusions(errors: string[], counts: ViralExtractCounts): string {
  const missingEvidence = errors.filter(item => item.includes('证据不足')).length;
  const promotion = errors.filter(item => item.includes('价格或促销')).length;
  const unverified = errors.filter(item => item.includes('复看后')).length;
  const parts: string[] = [];
  if (missingEvidence) parts.push(`${missingEvidence} 条缺少原文依据或定位`);
  if (unverified) parts.push(`${unverified} 条复看后没找到原文`);
  if (promotion) parts.push(`${promotion} 条是价格或促销信息`);
  if (!parts.length) parts.push(`共 ${counts.dedupedPoints} 条候选都没有通过证据核验`);
  return parts.join('，') + '。可以换更清晰的详情页图或换模型重试';
}

function hasOrganizedFields(group: ViralOrganizedPoint): boolean {
  return Boolean(group && typeof group.title === 'string' && group.title.trim()
    && typeof group.detail === 'string' && group.detail.trim()
    && Array.isArray(group.factIds) && group.factIds.length);
}

/** 整理输出逐条核对：事实必须全部且只归属一次；详解里的数字和高风险说法必须能在事实原文里找到。 */
function validateOrganized(organized: ViralOrganizedPoint[], facts: ViralPointFact[], productContext = ''): string | null {
  if (!Array.isArray(organized) || !organized.length) return '卖点整理缺少非空 sellingPoints 分组数组';
  const factIds = new Set(facts.map(fact => fact.id));
  const used = new Set<string>();
  for (const group of organized) {
    if (!hasOrganizedFields(group)) return '卖点整理每组都需要标题 title、详解 detail 和非空支撑事实编号 factIds';
    const members = group.factIds.map(id => facts.find(fact => fact.id === id));
    if (members.some(member => !member)) return '卖点整理引用了未知事实';
    for (const id of group.factIds) {
      if (used.has(id)) return '卖点整理重复引用了同一条事实';
      used.add(id);
    }
    // 商品名/型号/品牌是页面的身份信息，不是卖点承诺；允许整理时写进标题和详解。
    const basis = [productContext, ...members.map(member => `${member!.fact}\n${member!.evidenceQuote}`)].join('\n');
    const detail = `${group.title}\n${group.detail}`;
    for (const match of detail.matchAll(/\d+(?:\.\d+)?/g)) {
      if (!basis.includes(match[0])) return `卖点「${group.title}」详解里的数字「${match[0]}」在详情页原文里找不到`;
    }
    for (const match of detail.matchAll(new RegExp([MATERIAL_WORDS, CERT_WORDS, EFFICACY_WORDS, ABSOLUTE_WORDS].map(pattern => pattern.source).join('|'), 'g'))) {
      if (!basis.includes(match[0])) return `卖点「${group.title}」详解里的说法「${match[0]}」在详情页原文里找不到`;
    }
  }
  const missing = facts.filter(fact => !used.has(fact.id)).map(fact => fact.id);
  if (missing.length) return `卖点整理遗漏了事实：${missing.join('、')}`;
  if (used.size !== factIds.size) return '卖点整理引用的事实数量不对';
  return null;
}

/** 最后兜底：模型三次都写了没有依据的数字/说法时，保留分组，把越界详解换回事实句。 */
function repairOrganized(organized: ViralOrganizedPoint[], facts: ViralPointFact[], productContext: string): ViralOrganizedPoint[] | null {
  const factById = new Map(facts.map(fact => [fact.id, fact]));
  const used = new Set<string>();
  const unsupported = (text: string, basis: string): boolean => {
    for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) if (!basis.includes(match[0])) return true;
    for (const match of text.matchAll(new RegExp([MATERIAL_WORDS, CERT_WORDS, EFFICACY_WORDS, ABSOLUTE_WORDS].map(pattern => pattern.source).join('|'), 'g'))) {
      if (!basis.includes(match[0])) return true;
    }
    return false;
  };
  const repaired: ViralOrganizedPoint[] = [];
  for (const group of organized) {
    const members = group.factIds.map(id => factById.get(id)).filter((fact): fact is ViralPointFact => Boolean(fact) && !used.has(fact!.id));
    if (!members.length) continue;
    for (const member of members) used.add(member.id);
    const basis = [productContext, ...members.map(member => `${member.fact}\n${member.evidenceQuote}`)].join('\n');
    let title = group.title.trim();
    if (!title || unsupported(title, basis)) title = members[0]!.title.trim() || members[0]!.fact.slice(0, 40);
    let detail = group.detail.trim();
    if (!detail || unsupported(`${title}\n${detail}`, basis)) detail = members.map(member => member.fact).join('；');
    repaired.push({ title, detail, factIds: members.map(member => member.id) });
  }
  for (const fact of facts) {
    if (used.has(fact.id)) continue;
    used.add(fact.id);
    repaired.push({ title: fact.title.trim() || fact.fact.slice(0, 40), detail: fact.fact, factIds: [fact.id] });
  }
  return validateOrganized(repaired, facts, productContext) ? null : repaired;
}

function splitFactsIntoBatches(facts: ViralPointFact[], batchCount: number): ViralPointFact[][] {
  const count = Math.max(1, Math.min(facts.length, Math.floor(batchCount)));
  const baseSize = Math.floor(facts.length / count);
  const remainder = facts.length % count;
  const batches: ViralPointFact[][] = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const size = baseSize + (index < remainder ? 1 : 0);
    batches.push(facts.slice(offset, offset + size));
    offset += size;
  }
  return batches;
}

function isOrganizeOutputLimited(error: unknown): boolean {
  const info = viralExtractErrorInfo(error);
  return info.providerError?.category === 'reasoning_only'
    || info.providerError?.category === 'output_truncated';
}

function organizeOutputLimitedFailure(error: unknown): BatchDomainError {
  const info = viralExtractErrorInfo(error);
  return new BatchDomainError('invalid_input',
    `卖点整理分批后仍输出受限：${info.message}。已停止整理，未发布卖点库`);
}

async function organizeFacts(model: ViralSellingPointVisionModel, facts: ViralPointFact[],
  signal: AbortSignal, productContext: string, limiter: ReturnType<typeof createViralExtractLimiter>,
  retryOptions: ViralExtractRetryOptions, report: (status: OrganizationProgress, calls: number) => void,
): Promise<ViralOrganizedPoint[]> {
  const organize = async (batchCount: number) => {
    const batches = splitFactsIntoBatches(facts, batchCount);
    const status = { completed: 0, total: batches.length, retries: 0 };
    report(status, 0);
    const groups = await mapViralExtractJobs(batches, limiter, retryOptions, signal, async (batch, request) => {
      let attempts = 0;
      const result = await organizeFactSet(batch, productContext, feedback => request(async dispatchSignal => {
        if (attempts++ > 0) {
          status.retries += 1;
          report(status, 0);
        }
        try {
          return await model.organize({ facts: batch, signal: dispatchSignal, ...(feedback ? { feedback } : {}) });
        } finally {
          report(status, 1);
        }
      }));
      status.completed += 1;
      report(status, 0);
      return result;
    });
    // 各组独立校验。按原始分组顺序合并后再检查全部事实恰好归属一次。
    if (groups.length === 1) return groups[0]!;
    const merged = groups.flat();
    const problem = validateOrganized(merged, facts, productContext);
    if (!problem) return merged;
    const repaired = repairOrganized(merged, facts, productContext);
    if (repaired) return repaired;
    throw new BatchDomainError('invalid_input', `分批卖点整理未通过检查：${problem}`);
  };

  let batchCount = Math.ceil(facts.length / ORGANIZE_BATCH_SIZE);
  if (facts.length <= ORGANIZE_BATCH_THRESHOLD) {
    try {
      return await organize(1);
    } catch (error) {
      if (signal.aborted || !isOrganizeOutputLimited(error)) throw error;
      if (facts.length <= 1) throw organizeOutputLimitedFailure(error);
      batchCount = 2;
    }
  }
  try {
    return await organize(batchCount);
  } catch (error) {
    if (!signal.aborted && isOrganizeOutputLimited(error)) throw organizeOutputLimitedFailure(error);
    throw error;
  }
}

async function organizeFactSet(facts: ViralPointFact[], productContext: string,
  generate: (feedback?: string) => Promise<ViralOrganizedPoint[]>): Promise<ViralOrganizedPoint[]> {
  let feedback: string | undefined;
  let lastError = '卖点整理没有通过检查';
  let lastOrganized: ViralOrganizedPoint[] | null = null;
  for (let attempt = 1; attempt <= ORGANIZE_MAX_ATTEMPTS; attempt += 1) {
    const organized = await generate(feedback);
    lastOrganized = organized;
    const problem = validateOrganized(organized, facts, productContext);
    if (!problem) return organized;
    lastError = problem;
    feedback = `上次输出未通过检查：${problem}。详解只能复述 factText/evidenceQuote 里已有的数字和说法，`
      + '不要写图片里看到但事实里没有的参数；请保留已正确归属的事实，只修复问题；返回完整结果，所有事实编号恰好出现一次。';
  }
  // 三次都不合格时保留模型分组、把越界详解换回事实句：宁可详解朴素，也不让 30 次看图调用白跑。
  const groups = Array.isArray(lastOrganized) ? lastOrganized.filter(hasOrganizedFields) : [];
  const repaired = groups.length ? repairOrganized(groups, facts, productContext) : null;
  if (repaired) return repaired;
  throw new BatchDomainError('invalid_input', `卖点整理未通过检查：${lastError}`);
}

function savePoints(db: Database.Database, projectId: string, libraryId: string, organized: ViralOrganizedPoint[],
  eligible: Array<ViralSellingPointCandidate & { evidenceGate: 'passed' | 'skipped' }>, pageIdentities: ViralPageIdentity[],
  _pageTiles: Map<number, ViralDetailTile[]>,
  _pageInfo: Map<number, { pageIndex: number; filename: string; width: number; height: number; tileCount: number }>,
  _sourceFingerprint: string, _model: ViralSellingPointModelIdentity,
  _counts: ViralExtractCounts, pointMeta: ViralLibraryReport['pointMeta']): Array<{ id: string }> {
  const factIndex = new Map<string, ViralSellingPointCandidate & { evidenceGate: 'passed' | 'skipped' }>();
  eligible.forEach((point, index) => factIndex.set(`F${index + 1}`, point));
  const createdAt = nowIso();
  const saved: Array<{ id: string }> = [];
  db.transaction(() => {
    const insert = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,1,?)`);
    organized.forEach((group, ordinal) => {
      const members = group.factIds.map(id => factIndex.get(id)!).filter(Boolean);
      if (!members.length) return;
      const limits = sortSellingPointLimits([...new Map(members.flatMap(member => member.limits)
        .map(limit => [`${limit.kind}\u0000${limit.text}`, limit] as const)).values()]);
      const evidence = [...new Set(members.map(member => member.evidenceQuote).filter(Boolean))].join('\n');
      // 卖点原文是组内事实句并集：数字、部位、型号/颜色限定都保留，供文案检查对照。
      const factText = [...new Set(members.map(member => member.fact).filter(Boolean))].join('\n');
      const id = randomUUID();
      insert.run(id, libraryId, ordinal, group.title.trim().slice(0, 200), factText,
        group.detail.trim().slice(0, 2000), evidence, JSON.stringify(limits), createdAt);
      saved.push({ id });
      const pageIndexes = [...new Set(members.map(member => member.pageIndex))].sort((left, right) => left - right);
      if (pointMeta) {
        pointMeta[id] = pointMeta[`group-${ordinal}`] ?? {
          pageIndexes,
          evidenceRefs: members.flatMap(member => member.tileRefs.length
            ? member.tileRefs.map(tileRef => ({ pageIndex: member.pageIndex, tileRef }))
            : [{ pageIndex: member.pageIndex, tileRef: '' }]),
          riskLevel: members.some(member => member.riskLevel === 'high') ? 'high' : 'low',
          evidenceGate: members.every(member => member.evidenceGate === 'passed') ? 'passed' : 'skipped',
        };
        delete pointMeta[`group-${ordinal}`];
      }
    });
  }).immediate();
  return saved;
}

export interface ViralSellingPointEvidenceView {
  point: { id: string; title: string; factText: string; detail: string; evidence: string };
  tiles: Array<{ pageIndex: number; tileIndex: number; tileRef: string; mimeType: string; imageBase64: string }>;
}

/**
 * 证据预览：按记录里的 pageIndex + tileRef 从原图重新切片，不把整页切片存成文件。
 * 每条引用取「精确切片 + 相邻各一张」给人工对照，最多 6 张。
 */
export async function readSellingPointEvidenceTiles(db: Database.Database, projectId: string, input: {
  libraryId: string; pointId: string; maxTiles?: number;
}): Promise<ViralSellingPointEvidenceView> {
  const view = readSellingPointsView(db, projectId, input.libraryId);
  const point = view.points.find(item => item.id === input.pointId);
  if (!point) throw new BatchDomainError('not_found', '卖点不存在');
  const report = view.library?.report;
  const meta = report?.pointMeta?.[point.id];
  const pageTileCounts = new Map<number, number>((report?.pages ?? []).map(page => [page.pageIndex, page.tileCount]));
  const refs = meta?.evidenceRefs?.length ? meta.evidenceRefs
    : (meta?.pageIndexes ?? []).map(pageIndex => ({ pageIndex, tileRef: '' }));
  const wantedByPage = new Map<number, Set<number>>();
  for (const ref of refs) {
    const count = pageTileCounts.get(ref.pageIndex) ?? 0;
    if (!count) continue;
    const center = parseViralTileRef(ref.tileRef) ?? 0;
    const indexes = wantedByPage.get(ref.pageIndex) ?? new Set<number>();
    for (let offset = center - 1; offset <= center + 1; offset += 1) {
      if (offset >= 0 && offset < count) indexes.add(offset);
    }
    wantedByPage.set(ref.pageIndex, indexes);
  }
  const maxTiles = Math.min(12, Math.max(1, input.maxTiles ?? 6));
  const tiles: ViralSellingPointEvidenceView['tiles'] = [];
  for (const [pageIndex, indexes] of [...wantedByPage.entries()].sort((left, right) => left[0] - right[0])) {
    if (tiles.length >= maxTiles) break;
    const image = view.images[pageIndex];
    if (!image) continue;
    const selected = [...indexes].sort((left, right) => left - right).slice(0, maxTiles - tiles.length);
    const sliced = await sliceDetailImageTiles(resolveDetailPageFilePath(image.storagePath), selected.map(index => index + 1));
    for (const tile of sliced.tiles) {
      if (tiles.length >= maxTiles) break;
      tiles.push({ pageIndex, tileIndex: tile.index, tileRef: `tile_${tile.index}`, mimeType: tile.mimeType, imageBase64: tile.imageBase64 });
    }
  }
  if (!tiles.length) throw new BatchDomainError('not_found', '这条卖点没有可定位的详情页切片');
  return { point: { id: point.id, title: point.title, factText: point.factText, detail: point.detail, evidence: point.evidence }, tiles };
}

/** 停止提取：先落库让旧会话失效，再中止在飞请求；已看完的页面留在运行记录里。 */
export function cancelSellingPointExtraction(db: Database.Database, projectId: string,
  input: {
    expectedRevision: number; runId: string;
    modelIdentity?: ViralSellingPointModelIdentity | null;
  }): ViralSellingPointsView {
  db.transaction(() => {
    assertProject(db, projectId);
    const view = readSellingPointsView(db, projectId);
    if (view.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    const run = db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=? AND projectId=?').get(input.runId, projectId) as RunRow | undefined;
    if (!run) throw new BatchDomainError('not_found', '这次提取不存在');
    const result = db.prepare(
      "UPDATE live_mixcut_viral_extract_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'",
    ).run('本次提取已停止，已完成的切片批次保留，可点「继续提取」只补没完成的批次', nowIso(), input.runId);
    if (result.changes !== 1) throw new BatchDomainError('conflict', '这次提取已经结束，请刷新查看');
    discardDraftLibrary(db, run);
  }).immediate();
  activeRuns.get(db)?.get(input.runId)?.abort();
  return readSellingPointsView(db, projectId, undefined, input.modelIdentity ?? null);
}

/** 勾选保存到卖点库。写脚本时冻结勾选由 07 做，这里只负责保存。 */
export function updateSellingPointChecks(db: Database.Database, projectId: string, input: {
  libraryId: string; expectedRevision: number; checks: Array<{ pointId: string; checked: boolean }>;
  modelIdentity?: ViralSellingPointModelIdentity | null;
}): ViralSellingPointsView {
  if (!Array.isArray(input.checks) || !input.checks.length) throw new BatchDomainError('invalid_input', '请选择要修改的卖点');
  db.transaction(() => {
    assertProject(db, projectId);
    const library = db.prepare('SELECT * FROM live_mixcut_viral_selling_point_libraries WHERE id=? AND projectId=?')
      .get(input.libraryId, projectId) as LibraryRow | undefined;
    if (!library) throw new BatchDomainError('not_found', '卖点库版本不存在');
    const latestReady = db.prepare(`SELECT id, revision FROM live_mixcut_viral_selling_point_libraries
      WHERE projectId=? AND status='ready' ORDER BY revision DESC LIMIT 1`)
      .get(projectId) as { id: string; revision: number } | undefined;
    if (!latestReady || latestReady.id !== library.id) {
      throw new BatchDomainError('conflict', '历史版本只读：请切回最新版本后修改勾选，历史版本不改变当前写稿输入');
    }
    if (latestReadyRevision(db, projectId) !== input.expectedRevision) {
      throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    }
    const update = db.prepare('UPDATE live_mixcut_viral_selling_points SET checked=? WHERE id=? AND libraryId=?');
    for (const check of input.checks) {
      if (!check || typeof check.pointId !== 'string' || typeof check.checked !== 'boolean') {
        throw new BatchDomainError('invalid_input', '卖点勾选格式无效');
      }
      const result = update.run(check.checked ? 1 : 0, check.pointId, library.id);
      if (!result.changes) throw new BatchDomainError('not_found', '卖点不存在或不属于这个版本');
    }
  }).immediate();
  return readSellingPointsView(db, projectId, input.libraryId, input.modelIdentity ?? null);
}

/**
 * 写稿/选题可安全消费的已勾选事实：只返回 checked 的独立事实，带原文、限定、限定类型和证据位置。
 * 返回副本，调用方改返回值不会反写卖点库；未勾选事实不会因主题标题/详解/产品概括回流。
 */
export function checkedSellingPointFacts(view: Pick<ViralSellingPointsView, 'points'>): ViralSellingPointView[] {
  return view.points.filter(point => point.checked).map(point => ({
    ...point,
    limits: point.limits.map(limit => ({ ...limit })),
    evidenceRefs: point.evidenceRefs.map(ref => ({ ...ref })),
  }));
}

/**
 * 写稿可消费的主题：只有其引用的全部事实都已勾选才算完全选中并返回。
 * 部分勾选的主题整组不进入写稿上下文，避免未勾选同组事实被摘要标题/详解/可见要求带回。
 */
export function checkedSellingPointThemes(view: Pick<ViralSellingPointsView, 'points' | 'summary'>): ViralSellingPointTheme[] {
  const summary = view.summary;
  if (!summary) return [];
  const pointById = new Map(view.points.map(point => [point.id, point]));
  return summary.themes
    .filter(theme => theme.factIds.length > 0 && theme.factIds.every(factId => pointById.get(factId)?.checked === true))
    .map(theme => ({
      ...theme,
      factIds: [...theme.factIds],
      visibleRequirements: theme.visibleRequirements.map(requirement => ({
        ...requirement, factIds: [...requirement.factIds],
      })),
    }));
}

export interface ViralSellingPointWriteContext {
  /** 只含已勾选事实；每条独立带限定、原文和证据位置。 */
  facts: ViralSellingPointView[];
  /** 只含全部引用事实都已勾选的主题；部分勾选主题整组不进入写稿上下文。 */
  themes: ViralSellingPointTheme[];
  /** 仅当本版本全部事实都已勾选时返回产品概括，避免一句话概括提到未勾选细节。 */
  productSummary: string | null;
}

/** 供 04/08 写稿与选题读取的唯一安全入口；只读、无副作用，不回写商品事实或摘要。 */
export function sellingPointWriteContext(view: Pick<ViralSellingPointsView, 'points' | 'summary'>): ViralSellingPointWriteContext {
  const facts = checkedSellingPointFacts(view);
  const themes = checkedSellingPointThemes(view);
  const allChecked = view.points.length > 0 && facts.length === view.points.length;
  return { facts, themes, productSummary: allChecked ? view.summary?.productSummary ?? null : null };
}

/** 03 首轮视觉请求用：扁平列出所有可追溯的可见画面要求（带所属主题和事实引用）。 */
export function listSellingPointVisibleRequirements(summary: ViralSellingPointSummary | null | undefined):
Array<ViralVisibleRequirement & { themeId: string; themeTitle: string }> {
  return (summary?.themes ?? []).flatMap(theme => theme.visibleRequirements.map(requirement => ({
    id: requirement.id, text: requirement.text, factIds: [...requirement.factIds],
    themeId: theme.id, themeTitle: theme.title,
  })));
}

export type SellingPointVisionReadiness =
  | { state: 'generic'; reason: string }
  | { state: 'targeted'; context: SellingPointVisionContext }
  | { state: 'waiting'; reason: string };

/**
 * 工单 03：素材首轮画面分析该走哪条路。
 * - 已就绪并核验的卖点库且有可见画面要求 → 方案 C 定向首轮（10 张独立分图 + 逐项证据）；
 * - 无详情页、旧卖点库无摘要、或只有资料类主题 → 保持原通用分析路径（旧观察可读）；
 * - 详情页已有但卖点库尚未就绪（提取/核验/归纳中或失败/尚未开始）→ 等待，不抢跑、不占用视觉模型额度。
 */
export function readSellingPointVisionReadiness(db: Database.Database, projectId: string): SellingPointVisionReadiness {
  const view = readSellingPointsView(db, projectId);
  if (view.library) {
    if (view.summary) {
      const context = buildSellingPointVisionContext({
        libraryId: view.library.id, libraryRevision: view.library.revision, summary: view.summary,
      });
      if (context.requirements.length > 0) return { state: 'targeted', context };
      return { state: 'generic', reason: '当前卖点库只有资料类主题，没有可见画面要求' };
    }
    return { state: 'generic', reason: '当前卖点库是旧格式（没有归纳摘要），按原通用路径分析，不伪造定向结论' };
  }
  if (view.images.length > 0) {
    return {
      state: 'waiting',
      reason: view.run?.state === 'running'
        ? '卖点库仍在提取、核验与归纳中，本批素材暂不调用画面模型；请等待卖点就绪后继续分析'
        : '卖点库尚未就绪（详情页已有但还没有已核验并归纳的卖点库），本批素材暂不调用画面模型；请先完成卖点库后重试',
    };
  }
  return { state: 'generic', reason: '任务没有详情页，按原路径做通用分析' };
}

export interface SummarizeSellingPointLibraryOptions {
  libraryId: string;
  expectedRevision: number;
  signal?: AbortSignal;
  retry?: ViralExtractRetryOptions;
}

/**
 * 显式给已有版本补/换跨组归纳（只读已有事实文字，不重读详情页图片、不重提卖点）。
 * - 只改目标版本的 reportJson.summary，不触碰 live_mixcut_viral_selling_points 的 factText/limits/checked；
 * - 失败（模型异常、超时、中断、三次校验不过）时数据库完全不变，旧的摘要/勾选/事实继续可用；
 * - 从不被 readSellingPointsView 自动调用，必须由调用方在用户明确操作时发起。
 */
export async function summarizeSellingPointLibrary(db: Database.Database, projectId: string,
  input: SummarizeSellingPointLibraryOptions, model: ViralSellingPointVisionModel | null): Promise<ViralSellingPointsView> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续归纳卖点');
  const identity = model ? sellingPointModelIdentityOf(model) : null;
  assertProject(db, projectId);
  if (!model || typeof model.summarize !== 'function') {
    throw new BatchDomainError('invalid_input', '请选择支持卖点归纳的 AI 模型');
  }
  input.signal?.throwIfAborted();
  const viewBefore = readSellingPointsView(db, projectId, input.libraryId, identity);
  if (viewBefore.revision !== input.expectedRevision) {
    throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
  }
  const library = viewBefore.library;
  if (!library || library.status !== 'ready') throw new BatchDomainError('conflict', '卖点库尚未就绪，不能归纳卖点');
  const points = viewBefore.points;
  if (!points.length) throw new BatchDomainError('invalid_input', '卖点库还没有可归纳的事实');
  const originalReportJson = (db.prepare(
    'SELECT reportJson FROM live_mixcut_viral_selling_point_libraries WHERE id=? AND projectId=?',
  ).get(input.libraryId, projectId) as { reportJson: string }).reportJson;
  const productContext = summaryProductContextOf(library.report.pages);
  const groups: ViralSellingPointSummaryGroupSource[] = points.map((point, index) => ({
    input: { id: `G${index + 1}`, title: point.title, factIds: [`F${index + 1}`], limits: point.limits },
    members: [{
      title: point.title, fact: point.factText || point.detail, evidenceQuote: point.evidence, limits: point.limits,
    }],
  }));
  const signal = input.signal ?? new AbortController().signal;
  const resolved = await summarizeGroupsWithModel(model, groups, productContext, signal,
    createViralExtractLimiter(), input.retry ?? {}, () => {});
  const summary = buildSellingPointSummary(resolved, points.map(point => [point.id]), {
    model: identity, generatedAt: nowIso(),
  });
  db.transaction(() => {
    assertProject(db, projectId);
    const current = db.prepare(
      `SELECT reportJson, status FROM live_mixcut_viral_selling_point_libraries WHERE id=? AND projectId=?`,
    ).get(input.libraryId, projectId) as { reportJson: string; status: string } | undefined;
    if (!current || current.status !== 'ready') throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    if (latestReadyRevision(db, projectId) !== input.expectedRevision) {
      throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    }
    if (current.reportJson !== originalReportJson) {
      throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    }
    const report = parseJson<ViralLibraryReport>(current.reportJson, {});
    report.summary = summary;
    const result = db.prepare(
      `UPDATE live_mixcut_viral_selling_point_libraries SET reportJson=? WHERE id=? AND projectId=? AND status='ready'`,
    ).run(JSON.stringify(report), input.libraryId, projectId);
    if (result.changes !== 1) throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
  }).immediate();
  return readSellingPointsView(db, projectId, input.libraryId, identity);
}
