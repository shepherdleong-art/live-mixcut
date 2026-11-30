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
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { processLifecycle } from '../../process-lifecycle.ts';
import { BatchDomainError } from '../errors.ts';
import { modelIdentityOf, parseJson } from './common.ts';
import { detailPageSourceFingerprint, listDetailPageImages, resolveDetailPageFilePath, type ViralDetailImageView } from './detail-page.ts';
import { VIRAL_EXTRACT_CONCURRENCY, VIRAL_EXTRACT_TILES_PER_CALL } from './extract-estimate.ts';
import { parseViralTileRef, selectViralEvidenceTiles, sliceDetailImageTiles, tileDetailImage, type ViralDetailTile } from './tiling.ts';
import {
  claimVerifiedByQuote, classifySellingPointRisk, dedupeSellingPointCandidates, findViralCrossProductConflict,
  isPromotionSellingPoint, normalizeSellingPointLimits, sortSellingPointLimits,
  checkSellingPointStructure, EFFICACY_WORDS, CERT_WORDS, MATERIAL_WORDS, ABSOLUTE_WORDS,
  type ViralPageIdentity, type ViralSellingPointCandidate, type ViralSellingPointLimit,
} from './selling-point-rules.ts';

/** 每次看图调用最多带几张切片；和提取预估用同一个常量，失败重试更便宜。 */
const TILE_BATCH_SIZE = VIRAL_EXTRACT_TILES_PER_CALL;
/** 运行租约：界面轮询靠它发现应用被强杀后遗留的「运行中」。 */
const RUN_LEASE_MS = 90_000;
const HEARTBEAT_MS = 15_000;
/** 卖点整理最多重试一次（参考 creative studio 的做法）。 */
const ORGANIZE_MAX_ATTEMPTS = 3;

/** 有界并发且保持输入顺序；一项失败后不再领取新工作，并等在飞工作收尾再抛出。 */
async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number,
  worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  let failed = false;
  let firstError: unknown = null;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed) {
      const index = cursor++;
      if (index >= items.length) return;
      try { results[index] = await worker(items[index], index); }
      catch (error) { if (!failed) { failed = true; firstError = error; } }
    }
  });
  await Promise.all(runners);
  if (failed) throw firstError;
  return results;
}

export interface ViralSellingPointModelIdentity {
  id: string;
  name: string;
  model: string;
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
  /** 全局整理成核心卖点＋详解。 */
  organize(input: { facts: ViralPointFact[]; signal: AbortSignal; feedback?: string }): Promise<ViralOrganizedPoint[]>;
}

export type ViralExtractRunState = 'running' | 'completed' | 'failed' | 'cancelled';
export type ViralExtractPhase = 'tiling' | 'extract' | 'dedupe' | 'verify' | 'organize' | 'save' | 'done';

export interface ViralExtractProgress {
  phase: ViralExtractPhase;
  pages: { completed: number; total: number };
  tiles: { completed: number; total: number };
  reusedPages: number;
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
  points: ViralSellingPointView[];
  run: ViralExtractRunView | null;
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
  id: string; projectId: string; libraryId: string | null; state: ViralExtractRunState; phase: string;
  settingsJson: string; progressJson: string; countsJson: string; errorsJson: string;
  callCount: number; message: string | null; startedAt: string; updatedAt: string;
}

const activeRuns = new WeakMap<Database.Database, Map<string, AbortController>>();

function nowIso(): string { return new Date().toISOString(); }

function emptyProgress(): ViralExtractProgress {
  return { phase: 'tiling', pages: { completed: 0, total: 0 }, tiles: { completed: 0, total: 0 }, reusedPages: 0 };
}
function emptyCounts(): ViralExtractCounts {
  return { pages: 0, tiles: 0, modelCalls: 0, rawPoints: 0, dedupedPoints: 0, suspiciousPoints: 0,
    verifiedPoints: 0, excludedPoints: 0, usablePoints: 0, organizedPoints: 0 };
}

function parseIdentity(value: unknown): ViralSellingPointModelIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.model !== 'string') return null;
  return { id: record.id, name: record.name, model: record.model };
}

function runFromRow(row: RunRow): ViralExtractRunView {
  const progress = parseJson<Partial<ViralExtractProgress>>(row.progressJson, {});
  const counts = parseJson<Partial<ViralExtractCounts>>(row.countsJson, {});
  const errors = parseJson<unknown>(row.errorsJson, []);
  const settings = parseJson<Record<string, unknown>>(row.settingsJson, {});
  return {
    id: row.id,
    state: row.state,
    phase: (row.phase || '') as ViralExtractPhase | '',
    message: row.message,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    callCount: row.callCount,
    model: parseIdentity(settings.model),
    progress: { phase: progress.phase ?? 'tiling', pages: { completed: 0, total: 0, ...(progress.pages ?? {}) },
      tiles: { completed: 0, total: 0, ...(progress.tiles ?? {}) }, reusedPages: progress.reusedPages ?? 0 },
    counts: { ...emptyCounts(), ...counts },
    errors: Array.isArray(errors) ? errors.filter((item): item is string => typeof item === 'string') : [],
  };
}

function libraryFromRow(row: LibraryRow, pointCount: number): ViralSellingPointLibraryView {
  const model = parseIdentity(parseJson<Record<string, unknown>>(row.modelJson, {}));
  return { id: row.id, revision: row.revision, status: row.status, createdAt: row.createdAt,
    model, pointCount, report: parseJson<ViralLibraryReport>(row.reportJson, {}) };
}

function pointsOf(db: Database.Database, libraryId: string, report: ViralLibraryReport): ViralSellingPointView[] {
  const rows = db.prepare(`SELECT id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt
    FROM live_mixcut_viral_selling_points WHERE libraryId=? ORDER BY ordinal ASC, rowid ASC`).all(libraryId) as PointRow[];
  const meta = report.pointMeta ?? {};
  return rows.map(row => {
    const pointMeta = meta[row.id];
    return {
      id: row.id, ordinal: row.ordinal, title: row.title, factText: row.factText, detail: row.detail, evidence: row.evidence,
      limits: sortSellingPointLimits(parseJson<ViralSellingPointLimit[]>(row.limitsJson, [])),
      checked: row.checked === 1,
      pageIndexes: pointMeta?.pageIndexes ?? [],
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
      db.prepare("UPDATE live_mixcut_viral_extract_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'")
        .run('上次提取没有正常结束（应用可能已关闭），已标为停止；可点「继续提取」只补没完成的页面', nowIso(), row.id);
      discardDraftLibrary(db, row);
    }).immediate();
  }
}

function discardDraftLibrary(db: Database.Database, run: RunRow): void {
  if (!run.libraryId) return;
  const library = db.prepare('SELECT status FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(run.libraryId) as { status: string } | undefined;
  if (library?.status !== 'draft') return;
  db.prepare('DELETE FROM live_mixcut_viral_selling_point_libraries WHERE id=?').run(run.libraryId);
}

export function readSellingPointsView(db: Database.Database, projectId: string, libraryId?: string): ViralSellingPointsView {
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
  const latestRunRow = readRunRows(db, projectId, 1)[0];
  return {
    revision,
    images,
    sourceFingerprint: detailPageSourceFingerprint(db, projectId),
    libraries,
    library,
    points,
    run: latestRunRow ? runFromRow(latestRunRow) : null,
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

export interface StartExtractionResult {
  run: ViralExtractRunView;
  libraryId: string;
  images: ViralDetailImageView[];
  sourceFingerprint: string;
}

interface ReusablePages {
  pages: Map<number, ViralRawPageExtraction>;
  runId: string;
}

/**
 * 找出可以接着用的上一次提取：来源图、模型、每页内容都没变时，
 * 已经看完的页面直接复用，只补没完成的页面（「继续只补缺口」）。
 */
function findReusablePages(db: Database.Database, projectId: string, sourceFingerprint: string,
  model: ViralSellingPointModelIdentity, images: ViralDetailImageView[]): ReusablePages | null {
  const rows = readRunRows(db, projectId, 20);
  for (const row of rows) {
    if (row.state !== 'cancelled' && row.state !== 'failed') continue;
    const settings = parseJson<Record<string, unknown>>(row.settingsJson, {});
    if (settings.sourceFingerprint !== sourceFingerprint) continue;
    const identity = parseIdentity(settings.model);
    if (!identity || identity.id !== model.id || identity.model !== model.model) continue;
    const pageSettings = Array.isArray(settings.pages) ? settings.pages as Array<Record<string, unknown>> : [];
    const currentPages = images.map((image, index) => ({ pageIndex: index, contentFingerprint: image.contentFingerprint }));
    if (pageSettings.length !== currentPages.length) continue;
    if (!currentPages.every((page, index) => pageSettings[index]?.contentFingerprint === page.contentFingerprint)) continue;
    const progress = parseJson<Record<string, unknown>>(row.progressJson, {});
    const raw = progress.pageResults && typeof progress.pageResults === 'object' ? progress.pageResults as Record<string, unknown> : {};
    const pages = new Map<number, ViralRawPageExtraction>();
    for (const page of currentPages) {
      const value = raw[String(page.pageIndex)];
      const normalized = normalizeRawPageExtraction(value);
      if (normalized) pages.set(page.pageIndex, normalized);
    }
    if (!pages.size) continue;
    return { pages, runId: row.id };
  }
  return null;
}

/** 模型回答可能缺字段、混入多余字段；只保留用得上的部分，形状不对的整页算失败。 */
export function normalizeRawPageExtraction(value: unknown): ViralRawPageExtraction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const points: ViralRawSellingPoint[] = [];
  const rawPoints = Array.isArray(record.points) ? record.points
    : Array.isArray(record.sellingPoints) ? record.sellingPoints : [];
  for (const item of rawPoints.slice(0, 40)) {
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
}

/**
 * 点「提取卖点」后才调用。所有模型调用都在这里串起来：按图片顺序切片、分批看图、
 * 去重、可疑卖点复看一次、跨页同一商品检查、整理成核心卖点＋详解，最后存成新版本。
 */
export async function organizeSellingPointExtraction(db: Database.Database, projectId: string,
  input: ExtractionOptions, model: ViralSellingPointVisionModel | null): Promise<ViralSellingPointsView> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续提取卖点');
  input.signal?.throwIfAborted();
  const identity = model ? modelIdentityOf(model) : null;
  const started = db.transaction((): StartExtractionResult => {
    assertProject(db, projectId);
    const view = readSellingPointsView(db, projectId);
    if (view.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '详情页或卖点库已更新，请刷新后重试');
    if (view.run?.state === 'running') throw new BatchDomainError('conflict', '正在提取卖点，请等待完成或先停止');
    if (!view.images.length) throw new BatchDomainError('invalid_input', '请先导入详情页图片');
    if (!model) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
    const revision = Number((db.prepare('SELECT max(revision) AS value FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?')
      .get(projectId) as { value: number | null }).value ?? 0) + 1;
    const libraryId = randomUUID();
    const createdAt = nowIso();
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,'draft','{}',?)`)
      .run(libraryId, projectId, revision, view.sourceFingerprint, JSON.stringify(identity), createdAt);
    const reused = findReusablePages(db, projectId, view.sourceFingerprint, identity!, view.images);
    const progress = emptyProgress();
    progress.pages.total = view.images.length;
    progress.reusedPages = reused?.pages.size ?? 0;
    const runId = randomUUID();
    db.prepare(`INSERT INTO live_mixcut_viral_extract_runs
      (id,projectId,libraryId,state,phase,settingsJson,progressJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
      VALUES (?,?,?,'running','tiling',?,?,?,'[]',0,NULL,?,?)`).run(runId, projectId, libraryId,
      JSON.stringify({ sourceFingerprint: view.sourceFingerprint, model: identity,
        pages: view.images.map((image, index) => ({ pageIndex: index, contentFingerprint: image.contentFingerprint, filename: image.sourceName })),
        ...(reused ? { reuseRunId: reused.runId } : {}) }),
      JSON.stringify(progress), JSON.stringify(emptyCounts()), createdAt, createdAt);
    return { run: runFromRow(db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as RunRow),
      libraryId, images: view.images, sourceFingerprint: view.sourceFingerprint };
  }).immediate();
  return runExtraction(db, projectId, started, model!, input.signal);
}

async function runExtraction(db: Database.Database, projectId: string, started: StartExtractionResult,
  model: ViralSellingPointVisionModel, outerSignal?: AbortSignal): Promise<ViralSellingPointsView> {
  const runId = started.run.id;
  const controller = new AbortController();
  const controllers = activeRuns.get(db) ?? new Map<string, AbortController>();
  activeRuns.set(db, controllers);
  controllers.set(runId, controller);
  processLifecycle.requestControllers.add(controller);
  const signal = AbortSignal.any([controller.signal, ...(outerSignal ? [outerSignal] : [])]);
  // pageResults 跟着 progressJson 一起落库：停止后继续时只补没看完的页面。
  const progress: ViralExtractProgress & { pageResults?: Record<string, ViralRawPageExtraction> } = emptyProgress();
  const counts = emptyCounts();
  const errors: string[] = [];
  const pageResults = new Map<number, ViralRawPageExtraction>();
  const pageIdentities: ViralPageIdentity[] = [];
  const pageInfo = new Map<number, { pageIndex: number; filename: string; width: number; height: number; tileCount: number }>();
  // 复用上一次停止时已看完的页面；模型调用次数不重复计。
  const reusable = findReusablePages(db, projectId, started.sourceFingerprint, modelIdentityOf(model), started.images);
  if (reusable) for (const [pageIndex, raw] of reusable.pages) pageResults.set(pageIndex, raw);
  progress.pages.total = started.images.length;
  progress.reusedPages = pageResults.size;
  let phase: ViralExtractPhase = 'tiling';

  const updateRun = (state?: ViralExtractRunState, message?: string | null) => {
    const stopped = state !== undefined;
    db.prepare(`UPDATE live_mixcut_viral_extract_runs SET state=?,phase=?,progressJson=?,countsJson=?,errorsJson=?,
      callCount=?,message=?,updatedAt=? WHERE id=?`).run(
      stopped ? state! : 'running', phase, JSON.stringify(progress), JSON.stringify(counts), JSON.stringify(errors),
      counts.modelCalls, message !== undefined ? message : null, nowIso(), runId);
  };
  const assertRunActive = () => {
    const row = db.prepare('SELECT state,updatedAt FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as
      { state: string; updatedAt: string } | undefined;
    if (!row || row.state !== 'running' || Date.now() - Date.parse(row.updatedAt) > RUN_LEASE_MS) {
      throw new BatchDomainError('conflict', '这次提取已停止或失效，请刷新后继续未完成项');
    }
  };
  const heartbeat = setInterval(() => {
    db.prepare("UPDATE live_mixcut_viral_extract_runs SET updatedAt=? WHERE id=? AND state='running'").run(nowIso(), runId);
  }, HEARTBEAT_MS);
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
      const tiles = tiled.tiles.map(tile => ({ ...tile, index: tile.index }));
      pageTiles.set(pageIndex, tiles);
      pageInfo.set(pageIndex, { pageIndex, filename: image.sourceName, width: tiled.width, height: tiled.height, tileCount: tiles.length });
      counts.pages += 1;
      counts.tiles += tiles.length;
      progress.tiles.total += tiles.length;
      progress.tiles.completed += tiles.length;
      progress.pages.completed = pageIndex + 1;
      updateRun();
    }

    // 第二步：按图片顺序看图提取。已有的页面直接复用，不重复调模型。
    phase = 'extract';
    progress.pages.completed = 0;
    for (let pageIndex = 0; pageIndex < started.images.length; pageIndex += 1) {
      signal.throwIfAborted();
      assertRunActive();
      const info = pageInfo.get(pageIndex)!;
      const tiles = pageTiles.get(pageIndex)!;
      if (!pageResults.has(pageIndex)) {
        const batches: Array<{ startIndex: number; tiles: ViralDetailTile[] }> = [];
        for (let startIndex = 0; startIndex < tiles.length; startIndex += TILE_BATCH_SIZE) {
          batches.push({ startIndex, tiles: tiles.slice(startIndex, startIndex + TILE_BATCH_SIZE) });
        }
        // 同一页内的切片批次互不依赖；4 路并发，合并时仍按切片原顺序。
        const rawBatches = await mapWithConcurrency(batches, VIRAL_EXTRACT_CONCURRENCY, async batch => {
          signal.throwIfAborted();
          assertRunActive();
          const raw = await model.extract({
            pageIndex, filename: info.filename, pageWidth: info.width, pageHeight: info.height,
            tileCount: tiles.length, startIndex: batch.startIndex + 1, tiles: batch.tiles, signal,
          });
          counts.modelCalls += 1;
          updateRun();
          return normalizeRawPageExtraction(raw) ?? { productName: '', category: '', brand: '', points: [] };
        });
        const merged = rawBatches.reduce<ViralRawPageExtraction | null>(
          (current, raw) => mergePageExtraction(current, raw), null,
        );
        pageResults.set(pageIndex, merged ?? { productName: '', category: '', brand: '', points: [] });
      }
      const page = pageResults.get(pageIndex)!;
      pageIdentities.push({ pageIndex, filename: info.filename, productName: page.productName, category: page.category, brand: page.brand });
      progress.pages.completed += 1;
      progress.pageResults = Object.fromEntries(pageResults);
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
      updateRun('failed', finishMessage);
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
    const verificationResults = await mapWithConcurrency<ViralSellingPointCandidate, VerificationResult>(
      deduped.points, VIRAL_EXTRACT_CONCURRENCY, async point => {
        signal.throwIfAborted();
        assertRunActive();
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
        const tiles = selectViralEvidenceTiles(pageTiles.get(point.pageIndex) ?? [], point.tileRefs);
        const claim = point.evidenceQuote || point.fact;
        let verdict: { quote: string | null } | null = null;
        try {
          verdict = await model.recheck({ claim, tiles, signal });
        } catch (error) {
          if (signal.aborted) throw error;
          // 单条复看失败只跳过这一条，不把整轮已完成的提取拖垮。
          counts.excludedPoints += 1;
          const detail = error instanceof Error ? error.message.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
          return { point: null,
            error: `「${point.title}」证据复看失败，已跳过${detail ? `：${detail}` : ''}` };
        } finally {
          counts.modelCalls += 1;
          updateRun();
        }
        if (claimVerifiedByQuote(claim, verdict?.quote)) {
          counts.verifiedPoints += 1;
          return { point: { ...point, evidenceGate: 'passed' }, error: null };
        }
        counts.excludedPoints += 1;
        return { point: null, error: `「${point.title}」复看后没有在详情页找到原文依据，已排除` };
      },
    );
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
      updateRun('failed', finishMessage);
      throw new BatchDomainError('invalid_input', finishMessage);
    }

    // 第六步：全局整理成「核心卖点＋详解」。每条事实必须且只能归属一组。
    phase = 'organize';
    const facts: ViralPointFact[] = eligible.map((point, index) => ({
      id: `F${index + 1}`, title: point.title, fact: point.fact,
      evidenceQuote: point.evidenceQuote, limits: point.limits,
    }));
    const productContext = [...new Set(pageIdentities.map(item => [item.productName, item.category, item.brand].filter(Boolean).join(' ')).filter(Boolean))].join('\n');
    const organized = await organizeFacts(model, facts, signal, (call: number) => {
      counts.modelCalls += call;
      updateRun();
    }, productContext);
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
    const libraryId = started.libraryId;
    const savedPoints = savePoints(db, projectId, libraryId, organized, eligible, pageIdentities, pageTiles, pageInfo,
      started.sourceFingerprint, modelIdentityOf(model), counts, pointMeta);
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
    };
    db.transaction(() => {
      db.prepare("UPDATE live_mixcut_viral_selling_point_libraries SET status='ready',reportJson=? WHERE id=? AND status='draft'")
        .run(JSON.stringify(report), libraryId);
      progress.phase = 'done';
      updateRun();
      db.prepare(`UPDATE live_mixcut_viral_extract_runs SET state='completed',phase='done',message=?,updatedAt=? WHERE id=? AND state='running'`)
        .run(savedPoints.length ? `已提取 ${savedPoints.length} 条卖点` : null, nowIso(), runId);
    }).immediate();
    finished = 'completed';
    return readSellingPointsView(db, projectId, libraryId);
  } catch (error) {
    if (finished === 'completed') throw error;
    const aborted = signal.aborted || (error instanceof Error && error.name === 'AbortError');
    finished = aborted ? 'cancelled' : 'failed';
    const detail = error instanceof Error ? error.message.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    finishMessage = aborted
      ? '本次提取已停止，已看完的页面保留，可点「继续提取」只补没完成的页面'
      : error instanceof BatchDomainError ? error.message
        : detail ? `本次提取中断：${detail}` : '本次提取中断，请重试';
    if (!errors.includes(finishMessage)) errors.push(finishMessage);
    db.transaction(() => {
      updateRun(finished, finishMessage);
      discardDraftLibrary(db, db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as RunRow);
    }).immediate();
    return readSellingPointsView(db, projectId);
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

/** 整理输出逐条核对：事实必须全部且只归属一次；详解里的数字和高风险说法必须能在事实原文里找到。 */
function validateOrganized(organized: ViralOrganizedPoint[], facts: ViralPointFact[], productContext = ''): string | null {
  if (!Array.isArray(organized) || !organized.length) return '卖点整理没有返回结果';
  const factIds = new Set(facts.map(fact => fact.id));
  const used = new Set<string>();
  for (const group of organized) {
    if (!group || typeof group.title !== 'string' || !group.title.trim()
      || typeof group.detail !== 'string' || !group.detail.trim()
      || !Array.isArray(group.factIds) || !group.factIds.length) return '卖点整理缺少标题、详解或支撑事实';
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

async function organizeFacts(model: ViralSellingPointVisionModel, facts: ViralPointFact[],
  signal: AbortSignal, onCall: (delta: number) => void, productContext = ''): Promise<ViralOrganizedPoint[]> {
  let feedback: string | undefined;
  let lastError = '卖点整理没有通过检查';
  let lastOrganized: ViralOrganizedPoint[] | null = null;
  for (let attempt = 1; attempt <= ORGANIZE_MAX_ATTEMPTS; attempt += 1) {
    signal.throwIfAborted();
    try {
      const organized = await model.organize({ facts, signal, ...(feedback ? { feedback } : {}) });
      onCall(1);
      lastOrganized = organized;
      const problem = validateOrganized(organized, facts, productContext);
      if (!problem) return organized;
      lastError = problem;
      feedback = `上次输出未通过检查：${problem}。详解只能复述 factText/evidenceQuote 里已有的数字和说法，`
        + '不要写图片里看到但事实里没有的参数；请保留已正确归属的事实，只修复问题；返回完整结果，所有事实编号恰好出现一次。';
    } catch (error) {
      if (signal.aborted) throw error;
      onCall(1);
      // 模型偶尔返回空结果或形状不对；把原因回喂后再试一次，不中断整轮长图提取。
      const detail = error instanceof Error ? error.message.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
      lastError = detail || lastError;
      feedback = `上次整理没有返回可用结果${detail ? `（${detail}）` : ''}。请按 sellingPoints:[{title,detail,factIds:["F1","F2"]}] 返回完整结果。`;
    }
  }
  // 三次都不合格时保留模型分组、把越界详解换回事实句：宁可详解朴素，也不让 30 次看图调用白跑。
  const repaired = lastOrganized ? repairOrganized(lastOrganized, facts, productContext) : null;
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
      insert.run(id, libraryId, ordinal, group.title.trim().slice(0, 200), factText.slice(0, 2000),
        group.detail.trim().slice(0, 2000), evidence.slice(0, 2000), JSON.stringify(limits), createdAt);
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
  input: { expectedRevision: number; runId: string }): ViralSellingPointsView {
  db.transaction(() => {
    assertProject(db, projectId);
    const view = readSellingPointsView(db, projectId);
    if (view.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '卖点库已更新，请刷新后重试');
    const run = db.prepare('SELECT * FROM live_mixcut_viral_extract_runs WHERE id=? AND projectId=?').get(input.runId, projectId) as RunRow | undefined;
    if (!run) throw new BatchDomainError('not_found', '这次提取不存在');
    db.prepare("UPDATE live_mixcut_viral_extract_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'")
      .run('本次提取已停止，已看完的页面保留，可点「继续提取」只补没完成的页面', nowIso(), input.runId);
    discardDraftLibrary(db, run);
  }).immediate();
  activeRuns.get(db)?.get(input.runId)?.abort();
  return readSellingPointsView(db, projectId);
}

/** 勾选保存到卖点库。写脚本时冻结勾选由 07 做，这里只负责保存。 */
export function updateSellingPointChecks(db: Database.Database, projectId: string, input: {
  libraryId: string; expectedRevision: number; checks: Array<{ pointId: string; checked: boolean }>;
}): ViralSellingPointsView {
  if (!Array.isArray(input.checks) || !input.checks.length) throw new BatchDomainError('invalid_input', '请选择要修改的卖点');
  db.transaction(() => {
    assertProject(db, projectId);
    const library = db.prepare('SELECT * FROM live_mixcut_viral_selling_point_libraries WHERE id=? AND projectId=?')
      .get(input.libraryId, projectId) as LibraryRow | undefined;
    if (!library) throw new BatchDomainError('not_found', '卖点库版本不存在');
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
  return readSellingPointsView(db, projectId, input.libraryId);
}
