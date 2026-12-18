/**
 * 工单 05：一次启动并行准备、按条接续分析与最终对照的服务端统一编排层。
 *
 * 设计边界（ADR 0003/0006/0007/0009/0010/0011/0012）：
 * - 不新增数据库表/列：实际阶段仍完全复用现有持久化运行与队列
 *   （live_mixcut_viral_extract_runs、live_mixcut_formula_material_organize_runs、
 *   live_mixcut_asset_preview_proxies + preview-proxy 队列、04 确定性对照读模型）。
 * - 编排层自己的运行外壳（runId、输入版本快照、停止/重试标记、对照完成回执、
 *   worker token、媒体直放探测结果）按批次原子写入数据目录 JSON，供切页/刷新/
 *   重启后重新读取或续接；不写生产库结构。
 * - 前端轮询只读状态（GET 不触发付费阶段）；真实推进由后台 worker 完成：
 *   同一次启动同时开始任务级卖点提取与已开启的批次预览代理；卖点库与代理就绪后
 *   按条交给 organizeFormulaMaterialNotes（代理等待发生在模型额度/超时之外）。
 * - 旧 worker（token 失效/停止/输入变更）不得写入状态或推进下一阶段；
 *   停止批次只取消该批自己的分析/待处理代理请求，不取消共享 in-flight 代理。
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { dataRoot } from '../../data-root.ts';
import { probeVideoMedia } from '../../ffmpeg.ts';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import {
  readFormulaMaterialNotes, organizeFormulaMaterialNotes, cancelFormulaMaterialAnalysis,
  settleOrphanedFormulaMaterialAnalysisRuns, isFormulaMaterialAnalysisRunActive,
} from './material-notes.ts';
import { loadFormulaLunaStageCache } from './material-luna-boundary-store.ts';
import { readSellingPointsView, readSellingPointProgress, organizeSellingPointExtraction,
  cancelSellingPointExtraction, settleOrphanedSellingPointExtraction, isSellingPointExtractionRunActive,
  type ViralSellingPointVisionModel, type ViralSellingPointsView, type ViralExtractRunView,
} from '../viral/selling-points.ts';
import { resolveSellingPointModel } from '../viral/extract-model.ts';
import {
  resolveVideoContentModel, type VideoContentModel,
} from '../../media-core/adapters/video-analysis.ts';
import {
  resolveLunaBoundaryStages, type LunaBoundaryStages,
} from '../../media-core/luna-boundary/service.ts';
import {
  readViralSellingPointComparisonView, type ViralSellingPointComparisonView,
  type ViralSellingPointComparisonCounts,
} from '../viral/selling-point-comparison.ts';
import { isViralPlatform, type ViralPlatform } from '../viral/platforms.ts';
import {
  getBatchPreviewMode, getPreviewProxyRow, isProxyReadable, isDirectlyPlayable,
  choosePreviewSource, listBatchPreviewAssets, upsertPreviewProxyRow, updatePreviewProxyRow,
} from '../preview-proxy/store.ts';
import {
  ensurePreviewProxyForAnalysis, kickPreviewProxyQueue, waitForAnalysisProxy,
  isPreviewProxyGenerating, pendingPreviewProxyItems, prioritizePreviewProxy,
  enqueuePreviewProxy, cancelBatchPreviewProxies, isPreviewProxyQueueBusy,
  readPreviewProxyProgress,
} from '../preview-proxy/queue.ts';
import { listAssetSources, resolveSourceFilePath } from '../media-catalog.ts';
import { listDetailPageImages, detailPageSourceFingerprint } from '../viral/detail-page.ts';
import { onPreviewProxySettled } from './preparation-wake.ts';

export const FORMULA_PREPARATION_RUN_VERSION = 'formula-preparation-run/1' as const;

export type FormulaPreparationRunState =
  | 'preparing' | 'needs_action' | 'completed' | 'stopped' | 'interrupted' | 'failed';
export type FormulaPreparationStageKey = 'proxies' | 'extraction' | 'analysis' | 'comparison';
export type FormulaPreparationStageState =
  | 'waiting' | 'pending' | 'running' | 'completed' | 'failed' | 'stopped' | 'needs_action' | 'reused' | 'skipped';
export type FormulaPreparationRetryStage = 'extraction' | 'analysis' | 'comparison' | 'proxy';

export const FORMULA_PREPARATION_RUN_STATE_LABELS: Readonly<Record<FormulaPreparationRunState, string>> = {
  preparing: '准备中', needs_action: '需处理', completed: '已完成', stopped: '已停止', interrupted: '已中断', failed: '失败',
};
export const FORMULA_PREPARATION_STAGE_STATE_LABELS: Readonly<Record<FormulaPreparationStageState, string>> = {
  waiting: '等待', pending: '待对照', running: '运行中', completed: '已完成', failed: '失败', stopped: '已停止',
  needs_action: '需处理', reused: '已复用', skipped: '已跳过',
};
export const FORMULA_PREPARATION_STAGE_LABELS: Readonly<Record<FormulaPreparationStageKey, string>> = {
  proxies: '预览代理', extraction: '卖点提取', analysis: '素材分析', comparison: '卖点对照',
};

export interface FormulaPreparationCounts {
  total: number; done: number; failed: number; reused: number; pending: number; running: number;
}
export interface FormulaPreparationStageError {
  stage: FormulaPreparationStageKey;
  bindingId?: string; assetId?: string; logicalCode?: string | null; sourceName?: string | null;
  phase?: string | null; message: string;
}
export interface FormulaPreparationRecoveryAction {
  kind: 'retry' | 'resume' | 'enable_proxy' | 'generate_proxy' | 'retry_proxy' | 'retry_analysis' | 'retry_comparison';
  label: string;
  stage?: FormulaPreparationRetryStage;
  bindingId?: string;
  assetId?: string;
  api: 'preparation' | 'preview-proxies';
  method: 'PATCH';
  body: Record<string, unknown>;
}

export interface FormulaPreparationInputSnapshot {
  detailPageSourceFingerprint: string;
  detailImageCount: number;
  libraryId: string | null;
  libraryRevision: number;
  librarySummaryFingerprint: string | null;
  /** 素材资料集合原始修订号（含分析写入带来的递增；展示用，不用于输入变更比较）。 */
  materialRevision: number;
  materialCount: number;
  /** 素材清单（绑定身份/来源/资料字段/废片与可用状态）稳定指纹。 */
  materialListFingerprint: string;
  /** 定向分析输入（范围内绑定 + 每绑定输入指纹 + 内容指纹）稳定指纹。 */
  analysisInputFingerprint: string;
  analysisInputRevision: number;
  platform: ViralPlatform | null;
}

export interface FormulaPreparationProxyItemView {
  assetId: string;
  assetName: string;
  logicalCodes: string[];
  state: 'ready' | 'direct' | 'generating' | 'queued' | 'pending' | 'failed';
  stateLabel: string;
  progressPercent: number | null;
  reason: string | null;
  reused: boolean;
  recovery: FormulaPreparationRecoveryAction[];
}

export interface FormulaPreparationProxyStageView {
  key: 'proxies'; label: string; state: FormulaPreparationStageState; stateLabel: string; message: string;
  counts: FormulaPreparationCounts;
  mode: 'enabled' | 'skipped' | null;
  batchProxySkipped: boolean;
  current: FormulaPreparationProxyItemView | null;
  next: FormulaPreparationProxyItemView | null;
  queue: {
    order: string[];
    pending: string[];
    processing: string | null;
    globalBusy: boolean;
  };
  items: FormulaPreparationProxyItemView[];
  errors: FormulaPreparationStageError[];
  recovery: FormulaPreparationRecoveryAction[];
}

export interface FormulaPreparationExtractionStageView {
  key: 'extraction'; label: string; state: FormulaPreparationStageState; stateLabel: string; message: string;
  counts: FormulaPreparationCounts;
  runId: string | null;
  runState: string | null;
  phase: string | null;
  libraryId: string | null;
  libraryRevision: number;
  reused: boolean;
  detail: {
    pages: { completed: number; total: number };
    tiles: { completed: number; total: number };
    reusedPages: number;
    reusedBatches: number;
    modelCalls: number;
    rawPoints: number;
    points: number;
  };
  errors: FormulaPreparationStageError[];
  recovery: FormulaPreparationRecoveryAction[];
}

export interface FormulaPreparationAnalysisItemView {
  bindingId: string; assetId: string; logicalCode: string | null; sourceName: string;
  state: 'done' | 'reused' | 'running' | 'failed' | 'waiting_proxy' | 'pending';
  stateLabel: string;
  error: string | null;
  reasons: string[];
  recovery: FormulaPreparationRecoveryAction[];
}

export interface FormulaPreparationAnalysisStageView {
  key: 'analysis'; label: string; state: FormulaPreparationStageState; stateLabel: string; message: string;
  counts: FormulaPreparationCounts;
  runId: string | null;
  model: string | null;
  items: FormulaPreparationAnalysisItemView[];
  errors: FormulaPreparationStageError[];
  recovery: FormulaPreparationRecoveryAction[];
  missingProxyCount: number;
}

export interface FormulaPreparationComparisonStageView {
  key: 'comparison'; label: string; state: FormulaPreparationStageState; stateLabel: string; message: string;
  counts: FormulaPreparationCounts;
  mode: 'targeted' | 'info_only' | 'legacy' | 'no_library' | null;
  comparisonStatus: 'complete' | 'pending' | null;
  comparisonFingerprint: string | null;
  completedFingerprint: string | null;
  completedAt: string | null;
  reused: boolean;
  pendingReasons: string[];
  pendingMaterials: Array<{ assetId: string; logicalCode: string; bindingId: string; reasons: string[] }>;
  comparisonCounts: ViralSellingPointComparisonCounts | null;
  errors: FormulaPreparationStageError[];
  recovery: FormulaPreparationRecoveryAction[];
}

export interface FormulaPreparationRunView {
  runId: string;
  projectId: string; batchId: string;
  state: FormulaPreparationRunState;
  stateLabel: string;
  message: string;
  staleReason: string | null;
  createdAt: string; updatedAt: string;
  stopRequestedAt: string | null;
  workerActive: boolean;
  inputChanged: boolean;
  inputAtStart: FormulaPreparationInputSnapshot;
  inputRevisions: FormulaPreparationInputSnapshot;
  config: { providerId: string; platform: ViralPlatform | null; dynamicGrid: boolean; actionEvidence: boolean };
  stageIntents: { extraction: 'needed' | 'reuse' | 'skipped'; proxies: 'enabled' | 'skipped' | 'undecided'; analysis: 'needed' | 'skipped' };
  stages: {
    proxies: FormulaPreparationProxyStageView;
    extraction: FormulaPreparationExtractionStageView;
    analysis: FormulaPreparationAnalysisStageView;
    comparison: FormulaPreparationComparisonStageView;
  };
  counts: FormulaPreparationCounts;
  canGenerateTopics: boolean;
  canEnterTopics: boolean;
  canResume: boolean;
  canStop: boolean;
  canStart: boolean;
  canRetry: { extraction: boolean; analysis: boolean; comparison: boolean; proxy: boolean };
  canPrioritizeProxy: boolean;
  recovery: FormulaPreparationRecoveryAction[];
  attempts: { extraction: number; analysis: number; comparison: number };
  blockingReasons: string[];
}

export interface FormulaPreparationViewModel {
  version: typeof FORMULA_PREPARATION_RUN_VERSION;
  projectId: string; batchId: string;
  editable: boolean;
  inputRevisions: FormulaPreparationInputSnapshot;
  readiness: {
    hasDetailPages: boolean;
    detailImageCount: number;
    materialCount: number;
    libraryId: string | null;
    libraryRevision: number;
    hasLibrarySummary: boolean;
    canStart: boolean;
    latestRunId: string | null;
  };
  run: FormulaPreparationRunView | null;
  canGenerateTopics: boolean;
  canEnterTopics: boolean;
  message: string;
}

export interface FormulaPreparationDependencies {
  resolveSellingPointModel?: (providerId: string) => Promise<ViralSellingPointVisionModel>;
  resolveVisionModel?: (providerId: string) => Promise<VideoContentModel>;
  resolveLunaStages?: (providerId: string,
    options?: NonNullable<Parameters<typeof resolveLunaBoundaryStages>[1]>) => Promise<LunaBoundaryStages>;
  readComparison?: typeof readViralSellingPointComparisonView;
}

export interface StartFormulaPreparationInput {
  providerId: string;
  platform?: ViralPlatform | null;
  dynamicGrid?: boolean;
  actionEvidence?: boolean;
}
export interface RetryFormulaPreparationInput {
  runId: string;
  stage: FormulaPreparationRetryStage;
  bindingId?: string;
  assetId?: string;
}

// ---------------------------------------------------------------------------
// 持久化的编排外壳（按批次 JSON，不触碰 ADR 0012 精简库结构）
// ---------------------------------------------------------------------------

interface PersistedComparisonCompleted {
  fingerprint: string;
  completedAt: string;
  runId: string;
  libraryId: string | null;
  libraryRevision: number;
  platform: ViralPlatform | null;
  materialRevision: number;
  summaryFingerprint: string | null;
}
interface PersistedRecord {
  version: typeof FORMULA_PREPARATION_RUN_VERSION;
  runId: string; projectId: string; batchId: string;
  createdAt: string; updatedAt: string;
  status: FormulaPreparationRunState;
  message: string | null;
  staleReason: string | null;
  stopRequestedAt: string | null;
  workerToken: string | null;
  inputAtStart: FormulaPreparationInputSnapshot;
  inputSnapshot: FormulaPreparationInputSnapshot;
  config: { providerId: string; platform: ViralPlatform | null; dynamicGrid: boolean; actionEvidence: boolean };
  extraction: {
    mode: 'pending' | 'reuse' | 'run' | 'skipped';
    runId: string | null;
    completed: boolean;
    allowCheckpointResume: boolean;
    blockedRunId: string | null;
    lastError: string | null;
  };
  proxyReusedAtStart: string[] | null;
  analysisReusedAtStart: string[] | null;
  mediaProbe: Record<string, { contentFingerprint: string; directPlayable: boolean; checkedAt: string }>;
  analysis: { retryIds: string[]; lastRunId: string | null; lastError: string | null };
  comparison: {
    completed: PersistedComparisonCompleted | null;
    failure: { snapshotKey: string; message: string; at: string } | null;
  };
  attempts: { extraction: number; analysis: number; comparison: number };
  lastWorkerError: string | null;
}

interface LiveWorkerEntry {
  runId: string;
  workerToken: string;
  projectId: string;
  dbPath: string;
  controller: AbortController;
  deps?: FormulaPreparationDependencies;
  wake?: () => void;
  promise: Promise<void>;
}

const liveWorkers = new Map<string, LiveWorkerEntry>();
const extractionControllers = new Map<string, AbortController>();

function nowIso(): string { return new Date().toISOString(); }
function sha256(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function errorMessage(error: unknown, fallback = '请重试'): string {
  if (error instanceof BatchDomainError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
/** 仅把安全字符原样写入路径；其余一律转义，避免 `..`、分隔符、保留名与大小写冲突。 */
function safePathSegment(value: string): string {
  const encoded = encodeURIComponent(value).replace(/[.%~]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(encoded) ? `_${encoded}` : encoded;
}
function runsDirectory(projectId: string): string {
  return path.join(dataRoot(), 'storage', 'live-mixcut', 'preparation-runs', safePathSegment(projectId));
}
function statePath(projectId: string, batchId: string): string {
  return path.join(runsDirectory(projectId), `${safePathSegment(batchId)}.json`);
}
function runtimeKey(db: Database.Database, projectId: string, batchId: string): string {
  return `${path.resolve(db.name)}::${projectId}:${batchId}`;
}
function extractionKey(db: Database.Database, projectId: string, runId: string): string {
  return `${path.resolve(db.name)}::${projectId}:extraction:${runId}`;
}
function readRecord(projectId: string, batchId: string): PersistedRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(projectId, batchId), 'utf8')) as PersistedRecord;
    if (!parsed || parsed.version !== FORMULA_PREPARATION_RUN_VERSION
      || parsed.projectId !== projectId || parsed.batchId !== batchId || typeof parsed.runId !== 'string') return null;
    return parsed;
  } catch { return null; }
}
function writeRecord(record: PersistedRecord): void {
  const file = statePath(record.projectId, record.batchId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}
function liveEntryMatches(db: Database.Database, projectId: string, batchId: string, runId: string, token: string): LiveWorkerEntry | null {
  const entry = liveWorkers.get(runtimeKey(db, projectId, batchId));
  if (!entry || entry.runId !== runId || entry.workerToken !== token || entry.controller.signal.aborted) return null;
  return entry;
}
function mutateForWorker(db: Database.Database, projectId: string, batchId: string,
  runId: string, token: string, fn: (record: PersistedRecord) => void): PersistedRecord | null {
  if (!liveEntryMatches(db, projectId, batchId, runId, token)) return null;
  const record = readRecord(projectId, batchId);
  if (!record || record.runId !== runId || record.workerToken !== token) return null;
  fn(record);
  record.updatedAt = nowIso();
  writeRecord(record);
  return record;
}
function mutateByRun(projectId: string, batchId: string, runId: string, fn: (record: PersistedRecord) => void): PersistedRecord {
  const record = readRecord(projectId, batchId);
  if (!record) throw new BatchDomainError('not_found', '还没有开始准备素材');
  if (record.runId !== runId) throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  fn(record);
  record.updatedAt = nowIso();
  writeRecord(record);
  return record;
}
function abortExistingWorker(db: Database.Database, projectId: string, batchId: string): void {
  const key = runtimeKey(db, projectId, batchId);
  const entry = liveWorkers.get(key);
  if (entry) {
    liveWorkers.delete(key);
    entry.controller.abort();
  }
}
function wakeLiveWorker(db: Database.Database, projectId: string, assetId: string): void {
  void assetId;
  const dbPath = path.resolve(db.name);
  for (const entry of liveWorkers.values()) {
    if (entry.dbPath === dbPath && entry.projectId === projectId) entry.wake?.();
  }
}
onPreviewProxySettled((db, projectId, assetId) => { wakeLiveWorker(db, projectId, assetId); });

/** 测试：模拟进程崩溃/丢弃当前 worker（不写停止状态，只中止内存控制器并移除活动身份）。 */
export function detachFormulaPreparationWorkerForTests(db: Database.Database, projectId: string, batchId: string): void {
  const key = runtimeKey(db, projectId, batchId);
  const entry = liveWorkers.get(key);
  if (entry) {
    liveWorkers.delete(key);
    entry.controller.abort();
  }
  const dbPath = path.resolve(db.name);
  for (const [controllerKey, controller] of extractionControllers) {
    if (controllerKey.startsWith(`${dbPath}::${projectId}:`)) {
      extractionControllers.delete(controllerKey);
      controller.abort();
    }
  }
}
export function isFormulaPreparationWorkerActive(db: Database.Database, projectId: string, batchId: string, runId?: string): boolean {
  const entry = liveWorkers.get(runtimeKey(db, projectId, batchId));
  if (!entry || entry.controller.signal.aborted) return false;
  return runId === undefined || entry.runId === runId;
}

// ---------------------------------------------------------------------------
// 输入版本快照与稳定指纹
// ---------------------------------------------------------------------------

function analysisCandidates(notes: ReturnType<typeof readFormulaMaterialNotes>) {
  return notes.items.filter(item => item.inScope && item.available && !item.excluded);
}

function snapshotInputs(db: Database.Database, projectId: string, batchId: string,
  platform: ViralPlatform | null): FormulaPreparationInputSnapshot {
  const images = listDetailPageImages(db, projectId);
  const detailFp = detailPageSourceFingerprint(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const library = pointsView.library;
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const candidates = analysisCandidates(notes);
  const materialListFingerprint = sha256(notes.items
    .map(item => ({
      bindingId: item.bindingId, assetId: item.source.assetId, contentFingerprint: item.source.contentFingerprint,
      logicalCode: item.logicalCode, inputFingerprint: item.inputFingerprint,
      excluded: item.excluded, available: item.available, inScope: item.inScope,
    }))
    .sort((left, right) => left.bindingId.localeCompare(right.bindingId)));
  const analysisInputFingerprint = sha256(candidates
    .map(item => ({ bindingId: item.bindingId, inputFingerprint: item.inputFingerprint,
      contentFingerprint: item.source.contentFingerprint }))
    .sort((left, right) => left.bindingId.localeCompare(right.bindingId)));
  return {
    detailPageSourceFingerprint: detailFp,
    detailImageCount: images.length,
    libraryId: library?.id ?? null,
    libraryRevision: library?.revision ?? 0,
    librarySummaryFingerprint: library?.summary ? sha256(library.summary) : null,
    materialRevision: notes.revision,
    materialCount: candidates.length,
    materialListFingerprint,
    analysisInputFingerprint,
    analysisInputRevision: notes.revision,
    platform,
  };
}

function stableInputKey(input: FormulaPreparationInputSnapshot): string {
  return sha256({
    detailPageSourceFingerprint: input.detailPageSourceFingerprint,
    detailImageCount: input.detailImageCount,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    librarySummaryFingerprint: input.librarySummaryFingerprint,
    materialListFingerprint: input.materialListFingerprint,
    analysisInputFingerprint: input.analysisInputFingerprint,
    platform: input.platform,
  });
}
function inputsEqual(left: FormulaPreparationInputSnapshot, right: FormulaPreparationInputSnapshot): boolean {
  return stableInputKey(left) === stableInputKey(right);
}
/** 提取发布前的输入（详情页、素材清单/分析输入、平台）是否一致；不含提取自身产出的库版本变化。 */
function preLibraryInputsEqual(left: FormulaPreparationInputSnapshot, right: FormulaPreparationInputSnapshot): boolean {
  return left.detailPageSourceFingerprint === right.detailPageSourceFingerprint
    && left.detailImageCount === right.detailImageCount
    && left.materialListFingerprint === right.materialListFingerprint
    && left.analysisInputFingerprint === right.analysisInputFingerprint
    && left.platform === right.platform;
}
/** 当前卖点库是否来自当前详情页（旧库无 sourceFingerprint 字段时按兼容可用处理）。 */
function libraryMatchesDetail(db: Database.Database, projectId: string,
  library: ViralSellingPointsView['library']): boolean {
  if (!library) return false;
  const recorded = library.report?.sourceFingerprint;
  if (!recorded) return true;
  return recorded === detailPageSourceFingerprint(db, projectId);
}
function comparisonSnapshotKey(input: FormulaPreparationInputSnapshot): string {
  return sha256({
    detail: input.detailPageSourceFingerprint,
    libraryId: input.libraryId, libraryRevision: input.libraryRevision,
    summary: input.librarySummaryFingerprint, materialList: input.materialListFingerprint,
    analysisInput: input.analysisInputFingerprint, platform: input.platform,
  });
}

// ---------------------------------------------------------------------------
// 共用：素材代理/直放探测与素材分析运行错误映射
// ---------------------------------------------------------------------------

interface MediaDirectProbe { contentFingerprint: string; directPlayable: boolean; checkedAt: string }
async function probeOneMaterial(db: Database.Database, projectId: string, assetId: string,
  contentFingerprint: string): Promise<MediaDirectProbe> {
  const row = getPreviewProxyRow(db, projectId, assetId);
  if (row?.status === 'not_needed') return { contentFingerprint, directPlayable: true, checkedAt: nowIso() };
  if (isProxyReadable(row)) return { contentFingerprint, directPlayable: false, checkedAt: nowIso() };
  try {
    const source = choosePreviewSource(listAssetSources(db, assetId));
    if (!source) return { contentFingerprint, directPlayable: false, checkedAt: nowIso() };
    const filePath = resolveSourceFilePath(source.locationJson);
    const probe = await probeVideoMedia(filePath);
    return { contentFingerprint, directPlayable: isDirectlyPlayable(probe, filePath), checkedAt: nowIso() };
  } catch {
    return { contentFingerprint, directPlayable: false, checkedAt: nowIso() };
  }
}
function recordedDirect(record: PersistedRecord, assetId: string, contentFingerprint: string): boolean {
  const probe = record.mediaProbe[assetId];
  return Boolean(probe && probe.contentFingerprint === contentFingerprint && probe.directPlayable);
}

interface ParsedRunError { bindingId: string; stage: string; phase?: string; message: string }
function parseRunErrors(errorsJson: string): ParsedRunError[] {
  try {
    const parsed = JSON.parse(errorsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(item => item && typeof item === 'object').map((item: Record<string, unknown>) => ({
      bindingId: typeof item.bindingId === 'string' ? item.bindingId : '',
      stage: typeof item.stage === 'string' ? item.stage : 'video',
      ...(typeof item.phase === 'string' ? { phase: item.phase } : {}),
      message: typeof item.message === 'string' ? item.message : '素材分析失败，请重试',
    }));
  } catch { return []; }
}
function parseRunBindingIds(inputJson: string): string[] {
  try {
    const parsed = JSON.parse(inputJson) as Record<string, unknown>;
    const value = parsed?.bindingIds ?? (Array.isArray(parsed?.inputs)
      ? (parsed.inputs as Array<Record<string, unknown>>).map(item => item?.bindingId) : []);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}
interface AnalysisRunRow {
  id: string; collectionId: string; state: 'running' | 'completed' | 'failed' | 'cancelled';
  providerId: string; providerName: string; model: string; inputJson: string; errorsJson: string;
  progressJson: string; total: number; succeeded: number; skipped: number; message: string | null;
  startedAt: string; updatedAt: string;
}
function listAnalysisRuns(db: Database.Database, collectionId: string): AnalysisRunRow[] {
  return db.prepare(`SELECT id,collectionId,state,providerId,providerName,model,inputJson,errorsJson,
    progressJson,total,succeeded,skipped,message,startedAt,updatedAt
    FROM live_mixcut_formula_material_organize_runs WHERE collectionId=?
    ORDER BY startedAt DESC, rowid DESC`).all(collectionId) as AnalysisRunRow[];
}
interface AnalysisOutcome { state: 'error' | 'success'; message?: string; stage?: string; phase?: string }
function readAnalysisOutcomeMap(runs: readonly AnalysisRunRow[]): Map<string, AnalysisOutcome> {
  const outcomes = new Map<string, AnalysisOutcome>();
  for (const run of runs) {
    const bindingIds = parseRunBindingIds(run.inputJson);
    if (!bindingIds.length) continue;
    const errors = parseRunErrors(run.errorsJson);
    for (const bindingId of bindingIds) {
      if (outcomes.has(bindingId)) continue;
      const error = errors.find(item => item.bindingId === bindingId);
      outcomes.set(bindingId, error
        ? { state: 'error', message: error.message, stage: error.stage, ...(error.phase ? { phase: error.phase } : {}) }
        : { state: 'success' });
    }
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// 公共辅助
// ---------------------------------------------------------------------------

function zeroCounts(): FormulaPreparationCounts {
  return { total: 0, done: 0, failed: 0, reused: 0, pending: 0, running: 0 };
}
function countsOf(partial: Partial<FormulaPreparationCounts>): FormulaPreparationCounts {
  return { ...zeroCounts(), ...partial };
}
function stageStateLabel(state: FormulaPreparationStageState): string {
  return FORMULA_PREPARATION_STAGE_STATE_LABELS[state];
}
function retryAction(runId: string, stage: FormulaPreparationRetryStage, extra: { bindingId?: string; assetId?: string; label: string }): FormulaPreparationRecoveryAction {
  return {
    kind: stage === 'proxy' ? 'retry_proxy' : stage === 'analysis' ? 'retry_analysis' : stage === 'comparison' ? 'retry_comparison' : 'retry',
    label: extra.label, stage, ...(extra.bindingId ? { bindingId: extra.bindingId } : {}), ...(extra.assetId ? { assetId: extra.assetId } : {}),
    api: 'preparation', method: 'PATCH',
    body: { action: 'retry', runId, stage, ...(extra.bindingId ? { bindingId: extra.bindingId } : {}), ...(extra.assetId ? { assetId: extra.assetId } : {}) },
  };
}
function enableProxyAction(): FormulaPreparationRecoveryAction {
  return {
    kind: 'enable_proxy', label: '开启批量代理', api: 'preview-proxies', method: 'PATCH',
    body: { action: 'set-mode', mode: 'enabled' },
  };
}
function generateProxyAction(runId: string, assetId: string, label = '单条生成代理'): FormulaPreparationRecoveryAction {
  return {
    kind: 'generate_proxy', label, stage: 'proxy', assetId, api: 'preparation', method: 'PATCH',
    body: { action: 'retry', runId, stage: 'proxy', assetId },
  };
}
function resumeAction(runId: string): FormulaPreparationRecoveryAction {
  return {
    kind: 'resume', label: '继续准备', api: 'preparation', method: 'PATCH',
    body: { action: 'resume', runId },
  };
}
function uniqueActions(actions: readonly FormulaPreparationRecoveryAction[]): FormulaPreparationRecoveryAction[] {
  const seen = new Set<string>();
  const result: FormulaPreparationRecoveryAction[] = [];
  for (const action of actions) {
    const key = JSON.stringify([action.kind, action.stage, action.bindingId, action.assetId, action.body]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(action);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 阶段视图构建（全部来自真实持久化状态；同步纯读）
// ---------------------------------------------------------------------------

function buildProxyStage(db: Database.Database, projectId: string, batchId: string, record: PersistedRecord,
  effectiveState: FormulaPreparationRunState): FormulaPreparationProxyStageView {
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const assetMeta = new Map<string, { assetId: string; assetName: string; logicalCodes: string[]; contentFingerprint: string }>();
  for (const item of analysisCandidates(notes)) {
    const current = assetMeta.get(item.source.assetId) ?? { assetId: item.source.assetId,
      assetName: item.source.filename, logicalCodes: [], contentFingerprint: item.source.contentFingerprint };
    if (item.logicalCode && !current.logicalCodes.includes(item.logicalCode)) current.logicalCodes.push(item.logicalCode);
    assetMeta.set(item.source.assetId, current);
  }
  for (const preview of listBatchPreviewAssets(db, projectId, batchId)) {
    const current = assetMeta.get(preview.assetId) ?? { assetId: preview.assetId,
      assetName: preview.names[0] ?? preview.assetId, logicalCodes: [], contentFingerprint: preview.contentFingerprint };
    for (const name of preview.names) current.assetName = current.assetName || name;
    for (const code of preview.logicalCodes) if (!current.logicalCodes.includes(code)) current.logicalCodes.push(code);
    assetMeta.set(preview.assetId, current);
  }
  const setting = getBatchPreviewMode(db, projectId, batchId);
  const mode = setting?.mode ?? null;
  const reusedAtStart = new Set(record.proxyReusedAtStart ?? []);
  const pendingQueue = pendingPreviewProxyItems(db).filter(item => item.projectId === projectId
    && assetMeta.has(item.assetId));
  const pendingQueueIds = new Set(pendingQueue.map(item => item.assetId));
  const items: FormulaPreparationProxyItemView[] = [];
  let failedCount = 0; let doneCount = 0; let reusedCount = 0; let runningCount = 0; let pendingCount = 0;
  const errors: FormulaPreparationStageError[] = [];
  const recovery: FormulaPreparationRecoveryAction[] = [];
  const itemsByAsset = new Map<string, FormulaPreparationProxyItemView>();
  for (const meta of [...assetMeta.values()].sort((left, right) => {
    const leftCode = left.logicalCodes[0] ?? left.assetName;
    const rightCode = right.logicalCodes[0] ?? right.assetName;
    return leftCode.localeCompare(rightCode, 'en', { numeric: true }) || left.assetId.localeCompare(right.assetId);
  })) {
    const row = getPreviewProxyRow(db, projectId, meta.assetId);
    const direct = recordedDirect(record, meta.assetId, meta.contentFingerprint) || row?.status === 'not_needed';
    const readable = isProxyReadable(row);
    const generating = isPreviewProxyGenerating(db, projectId, meta.assetId);
    const queued = pendingQueueIds.has(meta.assetId);
    const failed = !generating && !readable && row?.status === 'failed';
    let state: FormulaPreparationProxyItemView['state'];
    let reason: string | null = null;
    const itemRecovery: FormulaPreparationRecoveryAction[] = [];
    if (readable) state = 'ready';
    else if (direct) state = 'direct';
    else if (failed) {
      state = 'failed';
      reason = row?.failureReason ?? '预览代理生成失败，可单条重试';
      const action = retryAction(record.runId, 'proxy', { assetId: meta.assetId, label: '重试代理' });
      itemRecovery.push(action); recovery.push(action);
    } else if (generating) state = 'generating';
    else if (queued) state = 'queued';
    else state = 'pending';
    if (!reason && state === 'pending') {
      if (mode === 'enabled') reason = '已加入等待队列，等待代理生成';
      else reason = mode === 'skipped'
        ? '已跳过批量预览代理，缺少可用的预览代理；可开启批量代理或单条生成'
        : '批次预览代理未开启，缺少可用的预览代理；可开启批量代理或单条生成';
      if (mode !== 'enabled') {
        const action = generateProxyAction(record.runId, meta.assetId);
        itemRecovery.push(action); recovery.push(action);
        recovery.push(enableProxyAction());
      }
    }
    const reused = (state === 'ready' || state === 'direct') && reusedAtStart.has(meta.assetId);
    if (state === 'ready' || state === 'direct') { doneCount += 1; if (reused) reusedCount += 1; }
    else if (state === 'failed') failedCount += 1;
    else if (state === 'generating') runningCount += 1;
    else pendingCount += 1;
    if (state === 'failed') {
      errors.push({ stage: 'proxies', assetId: meta.assetId, logicalCode: meta.logicalCodes[0] ?? null,
        sourceName: meta.assetName, message: reason ?? '预览代理生成失败' });
    }
    const label = state === 'ready' ? '已就绪' : state === 'direct' ? '可直接播放' : state === 'generating' ? '生成中'
      : state === 'queued' ? '排队中' : state === 'failed' ? '失败' : '待处理';
    const view: FormulaPreparationProxyItemView = {
      assetId: meta.assetId, assetName: meta.assetName, logicalCodes: [...meta.logicalCodes],
      state, stateLabel: label, progressPercent: state === 'generating'
        ? readPreviewProxyProgress(db, projectId, meta.assetId) : null,
      reason, reused, recovery: itemRecovery,
    };
    items.push(view); itemsByAsset.set(meta.assetId, view);
  }
  const current = items.find(item => item.state === 'generating') ?? null;
  const next = pendingQueue.length ? itemsByAsset.get(pendingQueue[0]!.assetId) ?? null : null;
  const queueOrder = pendingQueue.map(item => item.assetId);
  const total = assetMeta.size;
  const counts = countsOf({ total, done: doneCount, failed: failedCount, reused: reusedCount,
    pending: pendingCount, running: runningCount });
  let state: FormulaPreparationStageState;
  let message: string;
  if (total === 0) {
    state = 'skipped'; message = '本批没有需要预览代理的素材';
  } else if (effectiveState === 'stopped' && doneCount < total) {
    state = 'stopped'; message = '准备已停止；已有代理/直放原片保留，可继续未完成项';
  } else if (failedCount > 0) {
    state = 'failed'; message = `${failedCount} 条预览代理失败，可单条重试；其他素材继续`;
  } else if (doneCount === total) {
    if (reusedCount === total) { state = 'reused'; message = '全部素材可直接播放或已有可用预览代理，未重复生成'; }
    else { state = 'completed'; message = '预览代理已就绪'; }
  } else if (mode === 'enabled') {
    if (runningCount > 0 || queueOrder.length > 0) { state = 'running'; message = '正在按队列生成预览代理（代理全局并发 1）'; }
    else { state = 'waiting'; message = '等待预览代理进入队列'; }
  } else if (mode === 'skipped') {
    state = 'skipped';
    message = `已跳过批量预览代理：${pendingCount} 条缺少可用代理；仅用直放原片或已有代理，可按入口开启/单条生成`;
  } else {
    state = 'waiting';
    message = `批次预览代理未开启：${pendingCount} 条缺少可用代理；仅用直放原片或已有代理，可按入口开启/单条生成`;
  }
  return {
    key: 'proxies', label: FORMULA_PREPARATION_STAGE_LABELS.proxies, state, stateLabel: stageStateLabel(state), message, counts,
    mode, batchProxySkipped: mode === 'skipped', current, next,
    queue: { order: queueOrder, pending: queueOrder, processing: current?.assetId ?? null, globalBusy: isPreviewProxyQueueBusy(db) },
    items, errors, recovery: uniqueActions(recovery),
  };
}

function settledExtractionRun(db: Database.Database, projectId: string, run: ViralExtractRunView | null): ViralExtractRunView | null {
  if (!run) return null;
  if (run.state === 'running' && !isSellingPointExtractionRunActive(db, run.id)) {
    return { ...run, state: 'cancelled', message: run.message ?? '上次提取被中断，可继续提取只补没完成的批次' };
  }
  return run;
}

function buildExtractionStage(db: Database.Database, projectId: string, batchId: string, record: PersistedRecord,
  effectiveState: FormulaPreparationRunState): FormulaPreparationExtractionStageView {
  const images = listDetailPageImages(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const progress = readSellingPointProgress(db, projectId);
  const latestRun = settledExtractionRun(db, projectId, progress.run);
  const library = pointsView.library;
  const errors: FormulaPreparationStageError[] = [];
  const recovery: FormulaPreparationRecoveryAction[] = [];
  const detail = {
    pages: { completed: latestRun?.progress.pages.completed ?? 0, total: latestRun?.progress.pages.total ?? images.length },
    tiles: { completed: latestRun?.progress.tiles.completed ?? 0, total: latestRun?.progress.tiles.total ?? 0 },
    reusedPages: latestRun?.progress.reusedPages ?? 0,
    reusedBatches: latestRun?.progress.reusedBatches ?? 0,
    modelCalls: latestRun?.counts.modelCalls ?? 0,
    rawPoints: latestRun?.counts.rawPoints ?? 0,
    points: library?.pointCount ?? pointsView.points.length,
  };
  if (images.length === 0) {
    return {
      key: 'extraction', label: FORMULA_PREPARATION_STAGE_LABELS.extraction, state: 'skipped',
      stateLabel: stageStateLabel('skipped'), message: '没有导入详情页，按通用素材分析路径（不调用卖点提取）',
      counts: zeroCounts(), runId: latestRun?.id ?? null, runState: latestRun?.state ?? null, phase: latestRun?.phase ?? null,
      libraryId: null, libraryRevision: 0, reused: false, detail, errors: [], recovery: [],
    };
  }
  const runActive = Boolean(latestRun && latestRun.state === 'running' && isSellingPointExtractionRunActive(db, latestRun.id));
  const ownRunRunning = record.extraction.mode === 'run' && !record.extraction.completed
    && latestRun?.state === 'running' && record.extraction.runId === latestRun.id;
  let state: FormulaPreparationStageState;
  let message: string;
  const counts = countsOf({ total: 1 });
  let reused = false;
  const validLibrary = Boolean(library && libraryMatchesDetail(db, projectId, library));
  if (validLibrary && library) {
    if (ownRunRunning) {
      state = 'running'; counts.running = 1;
      message = '正在提取、核验并归纳卖点库';
    } else if (record.extraction.mode === 'reuse' || !record.extraction.completed) {
      state = 'reused'; reused = true; counts.done = 1; counts.reused = 1;
      message = `复用已就绪卖点库第 ${library.revision} 版（未重复调用模型）`;
    } else {
      state = 'completed'; counts.done = 1;
      message = `卖点库第 ${library.revision} 版已就绪`;
    }
  } else if (latestRun?.state === 'running' && runActive) {
    state = 'running'; counts.running = 1; message = '正在提取、核验并归纳卖点库';
  } else if (latestRun?.state === 'failed') {
    state = 'failed'; counts.failed = 1;
    message = latestRun.message ?? latestRun.errors.at(-1) ?? record.extraction.lastError ?? '提取卖点失败，可重试（只补未完成批次）';
    errors.push({ stage: 'extraction', message });
    recovery.push(retryAction(record.runId, 'extraction', { label: '重试提取' }));
  } else if (latestRun?.state === 'cancelled') {
    state = 'stopped'; counts.pending = 1;
    message = latestRun.message ?? '提取已停止，已完成批次保留，可继续提取只补未完成批次';
    recovery.push(retryAction(record.runId, 'extraction', { label: '继续提取' }));
  } else if (record.extraction.lastError) {
    state = 'failed'; counts.failed = 1; message = record.extraction.lastError;
    errors.push({ stage: 'extraction', message });
    recovery.push(retryAction(record.runId, 'extraction', { label: '重试提取' }));
  } else if (library) {
    // 已有卖点库来自旧详情页（输入在提取期间或之后变更）：旧版本保留可回看，不得冒充当前输入的库。
    state = 'waiting'; counts.pending = 1; message = '详情页已更新，等待按当前详情页重新提取卖点库';
    recovery.push(retryAction(record.runId, 'extraction', { label: '重新提取卖点' }));
  } else {
    state = 'waiting'; counts.pending = 1; message = '等待开始提取卖点';
  }
  if (effectiveState === 'stopped' && state !== 'completed' && state !== 'reused') {
    state = 'stopped';
  }
  return {
    key: 'extraction', label: FORMULA_PREPARATION_STAGE_LABELS.extraction, state, stateLabel: stageStateLabel(state),
    message, counts, runId: latestRun?.id ?? null, runState: latestRun?.state ?? null, phase: latestRun?.phase ?? null,
    libraryId: library?.id ?? null, libraryRevision: library?.revision ?? 0, reused, detail, errors, recovery,
  };
}

interface AnalysisPlan {
  candidates: ReturnType<typeof analysisCandidates>;
  readyIds: string[];
  waitingProxyItems: ReturnType<typeof analysisCandidates>;
  blockedProxyItems: Array<{ item: ReturnType<typeof analysisCandidates>[number]; reason: string }>;
  failedItems: Array<{ item: ReturnType<typeof analysisCandidates>[number]; outcome: AnalysisOutcome }>;
  runningIds: string[];
  activeRunId: string | null;
  doneCount: number; reusedCount: number; failedCount: number; runningCount: number; pendingCount: number;
  reusedIds: Set<string>;
}
function computeAnalysisPlan(db: Database.Database, projectId: string, batchId: string, record: PersistedRecord,
  notes: ReturnType<typeof readFormulaMaterialNotes>): AnalysisPlan {
  const candidates = analysisCandidates(notes);
  const collection = getFormulaCollection(db, projectId, batchId);
  const runs = collection ? listAnalysisRuns(db, collection.id) : [];
  const latestRun = runs[0] ?? null;
  const activeRun = latestRun && latestRun.state === 'running' && isFormulaMaterialAnalysisRunActive(db, latestRun.id)
    ? { id: latestRun.id, bindingIds: new Set(parseRunBindingIds(latestRun.inputJson)) } : null;
  const outcomes = readAnalysisOutcomeMap(runs);
  const mode = getBatchPreviewMode(db, projectId, batchId)?.mode ?? null;
  const retryIds = new Set(record.analysis.retryIds ?? []);
  const reusedAtStart = new Set(record.analysisReusedAtStart ?? []);
  const plan: AnalysisPlan = {
    candidates, readyIds: [], waitingProxyItems: [], blockedProxyItems: [], failedItems: [], runningIds: [],
    activeRunId: activeRun?.id ?? null, doneCount: 0, reusedCount: 0, failedCount: 0, runningCount: 0, pendingCount: 0,
    reusedIds: reusedAtStart,
  };
  const autoProxyIds: string[] = [];
  for (const item of candidates) {
    const needsWork = item.needsModel || item.needsVideoObservation;
    if (!needsWork) {
      plan.doneCount += 1;
      if (reusedAtStart.has(item.bindingId)) plan.reusedCount += 1;
      continue;
    }
    if (activeRun?.bindingIds.has(item.bindingId)) {
      plan.runningIds.push(item.bindingId); plan.runningCount += 1; continue;
    }
    const outcome = outcomes.get(item.bindingId);
    if (outcome?.state === 'error' && !retryIds.has(item.bindingId)) {
      plan.failedItems.push({ item, outcome }); plan.failedCount += 1; continue;
    }
    const row = getPreviewProxyRow(db, projectId, item.source.assetId);
    const direct = recordedDirect(record, item.source.assetId, item.source.contentFingerprint)
      || row?.status === 'not_needed';
    const mediaReady = direct || isProxyReadable(row);
    if (mediaReady) {
      plan.readyIds.push(item.bindingId);
      continue;
    }
    plan.waitingProxyItems.push(item);
    plan.pendingCount += 1;
    if (mode === 'enabled') {
      if (row?.status === 'failed') {
        plan.blockedProxyItems.push({ item, reason: `预览代理生成失败：${row.failureReason ?? '请单条重试'}` });
      } else if (!choosePreviewSource(listAssetSources(db, item.source.assetId))) {
        plan.blockedProxyItems.push({ item, reason: '素材缺少可用的正式来源，无法准备预览代理' });
      } else {
        // 已有一条可直接分析时，把正在自动准备代理的条目一并交给同一次分析运行：
        // 运行内按条等待自己的代理（不占模型并发/超时），代理就绪即开始，不等整批。
        autoProxyIds.push(item.bindingId);
      }
    } else {
      plan.blockedProxyItems.push({ item, reason: mode === 'skipped'
        ? '已跳过批量预览代理，缺少可用代理；可开启批量代理或单条生成后按条接续'
        : '批次预览代理未开启，缺少可用代理；可开启批量代理或单条生成后按条接续' });
    }
  }
  if (plan.readyIds.length > 0 && autoProxyIds.length > 0) plan.readyIds.push(...autoProxyIds);
  return plan;
}

function buildAnalysisStage(db: Database.Database, projectId: string, batchId: string, record: PersistedRecord,
  effectiveState: FormulaPreparationRunState, reusableReady: boolean, notes: ReturnType<typeof readFormulaMaterialNotes>,
  plan: AnalysisPlan): FormulaPreparationAnalysisStageView {
  const mode = getBatchPreviewMode(db, projectId, batchId)?.mode ?? null;
  const collection = getFormulaCollection(db, projectId, batchId);
  const runs = collection ? listAnalysisRuns(db, collection.id) : [];
  const latestRun = runs[0] ?? null;
  const outcomes = readAnalysisOutcomeMap(runs);
  const activeRun = plan.activeRunId ? runs.find(run => run.id === plan.activeRunId) ?? null : null;
  const activeIds = new Set(activeRun ? parseRunBindingIds(activeRun.inputJson) : []);
  const retryIds = new Set(record.analysis.retryIds ?? []);
  const items: FormulaPreparationAnalysisItemView[] = [];
  const errors: FormulaPreparationStageError[] = [];
  const recovery: FormulaPreparationRecoveryAction[] = [];
  const reusedAtStart = new Set(record.analysisReusedAtStart ?? []);
  const waitingReasons: string[] = [];
  for (const item of plan.candidates) {
    const base = { bindingId: item.bindingId, assetId: item.source.assetId, logicalCode: item.logicalCode,
      sourceName: item.source.filename };
    const needsWork = item.needsModel || item.needsVideoObservation;
    if (!needsWork) {
      const reused = reusedAtStart.has(item.bindingId);
      items.push({ ...base, state: reused ? 'reused' : 'done', stateLabel: reused ? '已复用' : '已完成',
        error: null, reasons: [], recovery: [] });
      continue;
    }
    if (activeIds.has(item.bindingId)) {
      items.push({ ...base, state: 'running', stateLabel: '分析中', error: null, reasons: [], recovery: [] });
      continue;
    }
    const outcome = outcomes.get(item.bindingId);
    if (outcome?.state === 'error' && !retryIds.has(item.bindingId)) {
      const message = outcome.message ?? '素材分析失败，请重试';
      const action = retryAction(record.runId, 'analysis', { bindingId: item.bindingId, label: '重试本条分析' });
      items.push({ ...base, state: 'failed', stateLabel: '失败', error: message, reasons: [message], recovery: [action] });
      errors.push({ stage: 'analysis', bindingId: item.bindingId, assetId: item.source.assetId,
        logicalCode: item.logicalCode, sourceName: item.source.filename, phase: outcome.stage ?? null, message });
      recovery.push(action);
      continue;
    }
    const row = getPreviewProxyRow(db, projectId, item.source.assetId);
    const direct = recordedDirect(record, item.source.assetId, item.source.contentFingerprint)
      || row?.status === 'not_needed';
    if (direct || isProxyReadable(row)) {
      items.push({ ...base, state: 'pending', stateLabel: retryIds.has(item.bindingId) ? '准备重试' : '待分析',
        error: null, reasons: retryIds.has(item.bindingId) ? ['已安排重试'] : [], recovery: [] });
      continue;
    }
    const actionList: FormulaPreparationRecoveryAction[] = [];
    const reasons: string[] = [];
    if (row?.status === 'failed') {
      const reason = `预览代理生成失败：${row.failureReason ?? '请单条重试'}`;
      reasons.push(reason);
      actionList.push(retryAction(record.runId, 'proxy', { assetId: item.source.assetId, label: '重试代理' }));
      waitingReasons.push(reason);
    } else if (mode === 'enabled') {
      reasons.push('等待预览代理就绪后按条接续分析');
    } else {
      const reason = mode === 'skipped'
        ? '已跳过批量预览代理，缺少可用预览代理；可开启批量代理或单条生成'
        : '批次预览代理未开启，缺少可用预览代理；可开启批量代理或单条生成';
      reasons.push(reason);
      waitingReasons.push(reason);
      actionList.push(generateProxyAction(record.runId, item.source.assetId));
      actionList.push(enableProxyAction());
    }
    items.push({ ...base, state: 'waiting_proxy', stateLabel: '等待代理', error: null, reasons, recovery: actionList });
    recovery.push(...actionList);
  }
  const total = plan.candidates.length;
  const counts = countsOf({
    total, done: plan.doneCount, failed: plan.failedCount, reused: plan.reusedCount,
    pending: plan.pendingCount, running: plan.runningCount,
  });
  let state: FormulaPreparationStageState;
  let message: string;
  if (total === 0) {
    state = 'skipped'; message = '没有需要分析的可用素材';
  } else if (!reusableReady) {
    state = 'waiting'; message = '等待卖点库就绪后按条分析素材';
    counts.total = total; counts.pending = total; counts.done = 0; counts.reused = 0; counts.failed = 0; counts.running = 0;
  } else if (effectiveState === 'stopped' && plan.doneCount < total) {
    state = 'stopped'; message = '准备已停止；已完成分析保留，可继续未完成项';
  } else if (plan.failedCount > 0) {
    state = 'failed'; message = `${plan.failedCount} 条素材分析失败，可单条重试；成功项保留`;
    recovery.unshift(retryAction(record.runId, 'analysis', { label: '重试失败分析' }));
  } else if (plan.doneCount === total) {
    if (plan.reusedCount === total) { state = 'reused'; message = '全部素材分析已复用当前版本结果，未重复调用模型'; }
    else { state = 'completed'; message = '素材分析已完成'; }
  } else if (plan.runningCount > 0) {
    state = 'running'; message = '正在按条分析已就绪的素材（不等全部代理完成）';
  } else if (plan.pendingCount > 0) {
    if (record.status === 'needs_action') {
      state = 'needs_action'; message = waitingReasons[0] ?? '部分素材待处理；可按入口继续';
    } else {
      state = 'waiting'; message = waitingReasons[0] ?? '等待预览代理就绪后按条接续分析';
    }
  } else {
    state = 'waiting'; message = '等待素材分析';
  }
  return {
    key: 'analysis', label: FORMULA_PREPARATION_STAGE_LABELS.analysis, state, stateLabel: stageStateLabel(state), message,
    counts, runId: latestRun?.id ?? null, model: latestRun?.model || null, items, errors,
    recovery: uniqueActions(recovery), missingProxyCount: plan.waitingProxyItems.length,
  };
}

function buildComparisonStage(db: Database.Database, projectId: string, batchId: string, record: PersistedRecord,
  effectiveState: FormulaPreparationRunState, currentInput: FormulaPreparationInputSnapshot,
  reader: typeof readViralSellingPointComparisonView): FormulaPreparationComparisonStageView {
  const images = listDetailPageImages(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const library = pointsView.library;
  const base: FormulaPreparationComparisonStageView = {
    key: 'comparison', label: FORMULA_PREPARATION_STAGE_LABELS.comparison, state: 'waiting',
    stateLabel: stageStateLabel('waiting'), message: '等待素材与卖点库就绪后自动对照', counts: zeroCounts(),
    mode: null, comparisonStatus: null, comparisonFingerprint: null, completedFingerprint: null, completedAt: null,
    reused: false, pendingReasons: [], pendingMaterials: [], comparisonCounts: null, errors: [], recovery: [],
  };
  if (images.length === 0) {
    return { ...base, state: 'skipped', stateLabel: stageStateLabel('skipped'), mode: 'no_library',
      message: '没有导入详情页，未做卖点对照（可走通用素材分析与手动脚本路径）' };
  }
  if (!library) {
    return { ...base, state: 'waiting', message: '等待卖点库就绪后自动对照' };
  }
  if (!libraryMatchesDetail(db, projectId, library)) {
    return { ...base, state: 'pending', stateLabel: stageStateLabel('pending'),
      message: '待对照：详情页已更新，等待按当前详情页重新提取卖点库' };
  }
  if (!library.summary) {
    return { ...base, state: 'skipped', stateLabel: stageStateLabel('skipped'), mode: 'legacy',
      message: '当前卖点库为旧格式（没有归纳摘要与可见画面要求），未做确定性卖点对照；可重新提取卖点后再对照' };
  }
  const mode = library.summary.themes.some(theme => theme.kind === 'core' && theme.visibleRequirements.length > 0)
    ? 'targeted' : 'info_only';
  const completed = record.comparison.completed;
  const failure = record.comparison.failure;
  const failureMatches = Boolean(failure && failure.snapshotKey === comparisonSnapshotKey(currentInput));
  if (failureMatches) {
    const message = `卖点对照失败：${failure!.message}`;
    return {
      ...base, state: 'failed', stateLabel: stageStateLabel('failed'), mode, message,
      counts: countsOf({ total: currentInput.materialCount }), errors: [{ stage: 'comparison', message }],
      recovery: [retryAction(record.runId, 'comparison', { label: '重试对照' })],
    };
  }
  let view: ViralSellingPointComparisonView;
  try {
    view = reader(db, projectId, batchId, { libraryId: library.id, platform: record.config.platform });
  } catch (error) {
    const message = `卖点对照失败：${errorMessage(error)}`;
    return {
      ...base, state: 'failed', stateLabel: stageStateLabel('failed'), mode, message,
      counts: countsOf({ total: currentInput.materialCount }), errors: [{ stage: 'comparison', message }],
      recovery: [retryAction(record.runId, 'comparison', { label: '重试对照' })],
    };
  }
  const counts = countsOf({
    total: view.counts.materials.eligible,
    done: view.counts.materials.withCurrentEvidence,
    pending: view.counts.materials.pending,
  });
  const pendingReasons = [...view.pendingReasons];
  const pendingMaterials = view.pendingMaterials.map(item => ({
    assetId: item.assetId, logicalCode: item.logicalCode, bindingId: item.bindingId, reasons: [...item.reasons],
  }));
  const receiptMatches = Boolean(completed && view.status === 'complete'
    && completed.fingerprint === view.comparisonFingerprint);
  const reusedReceipt = receiptMatches && completed!.runId !== record.runId;
  let state: FormulaPreparationStageState;
  let message: string;
  if (effectiveState === 'stopped' && !receiptMatches) {
    state = 'stopped'; message = '准备已停止；待对照结果保留，继续后自动核对';
  } else if (receiptMatches) {
    state = reusedReceipt ? 'reused' : 'completed';
    message = reusedReceipt
      ? `复用同一版本的确定性对照结果（指纹 ${completed!.fingerprint.slice(0, 12)}），未重复触发`
      : '对照已完成（画面证据确定性核对），可生成选题建议';
    if (reusedReceipt) counts.reused = counts.done;
  } else if (view.status === 'complete') {
    state = 'running'; message = '正在记录对照完成结果';
  } else {
    state = 'pending';
    message = pendingReasons.length ? `待对照：${pendingReasons.join('；')}` : '待对照：等待素材分析与卖点库就绪';
  }
  return {
    ...base, state, stateLabel: stageStateLabel(state), message, counts, mode,
    comparisonStatus: view.status, comparisonFingerprint: view.comparisonFingerprint,
    completedFingerprint: receiptMatches ? completed!.fingerprint : null,
    completedAt: receiptMatches ? completed!.completedAt : null, reused: reusedReceipt,
    pendingReasons, pendingMaterials, comparisonCounts: view.counts,
    errors: [], recovery: effectiveState === 'interrupted' ? [] : [],
  };
}

// ---------------------------------------------------------------------------
// 读取准备状态（只读；不启动阶段，不调用模型）
// ---------------------------------------------------------------------------

export function readFormulaPreparationView(db: Database.Database, projectId: string, batchId: string,
  options: { runId?: string | null; deps?: FormulaPreparationDependencies } = {}): FormulaPreparationViewModel {
  assertFormulaBatch(db, projectId, batchId, false);
  const editable = readFormulaInputEditing(db, projectId, batchId).editable;
  const record = readRecord(projectId, batchId);
  if (options.runId && record && record.runId !== options.runId) {
    throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  }
  const platform = record?.config.platform ?? null;
  const currentInput = snapshotInputs(db, projectId, batchId, platform);
  const images = listDetailPageImages(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const candidates = analysisCandidates(notes);
  const comparisonReader = options.deps?.readComparison ?? readViralSellingPointComparisonView;
  const validLibrary = Boolean(pointsView.library && libraryMatchesDetail(db, projectId, pointsView.library));
  const readiness = {
    hasDetailPages: images.length > 0,
    detailImageCount: images.length,
    materialCount: candidates.length,
    libraryId: pointsView.library?.id ?? null,
    libraryRevision: pointsView.library?.revision ?? 0,
    hasLibrarySummary: Boolean(validLibrary && pointsView.library?.summary),
    canStart: editable,
    latestRunId: record?.runId ?? null,
  };
  if (!record) {
    return {
      version: FORMULA_PREPARATION_RUN_VERSION, projectId, batchId, editable, inputRevisions: currentInput,
      readiness, run: null, canGenerateTopics: false, canEnterTopics: false,
      message: editable ? '尚未开始准备素材' : '当前批次只读，不能开始准备',
    };
  }
  const liveEntry = liveEntryMatches(db, projectId, batchId, record.runId, record.workerToken ?? '');
  const workerActive = Boolean(liveEntry);
  const inputChanged = !inputsEqual(record.inputSnapshot, currentInput);
  let effectiveState: FormulaPreparationRunState = record.status;
  if ((record.status === 'preparing' || record.status === 'needs_action') && !workerActive
    && record.status === 'preparing') effectiveState = 'interrupted';
  if (inputChanged && record.status !== 'stopped' && record.status !== 'interrupted') effectiveState = 'interrupted';
  if (record.status === 'preparing' && !workerActive) effectiveState = 'interrupted';

  const mode = getBatchPreviewMode(db, projectId, batchId)?.mode ?? null;
  const proxyStage = buildProxyStage(db, projectId, batchId, record, effectiveState);
  const extractionStage = buildExtractionStage(db, projectId, batchId, record, effectiveState);
  const plan = computeAnalysisPlan(db, projectId, batchId, record, notes);
  const analysisStage = buildAnalysisStage(db, projectId, batchId, record, effectiveState,
    images.length === 0 || validLibrary, notes, plan);
  const comparisonStage = buildComparisonStage(db, projectId, batchId, record, effectiveState, currentInput, comparisonReader);
  const comparisonReady = comparisonStage.state === 'completed' || comparisonStage.state === 'reused';
  const canGenerateTopics = comparisonReady && !inputChanged
    && (effectiveState === 'completed' || effectiveState === 'preparing');
  const canStart = editable && (effectiveState === 'stopped' || effectiveState === 'interrupted'
    || effectiveState === 'completed' || effectiveState === 'failed' || !workerActive);
  const canResume = editable && (effectiveState === 'stopped' || effectiveState === 'interrupted'
    || effectiveState === 'needs_action' || effectiveState === 'failed');
  const canStop = effectiveState === 'preparing' || effectiveState === 'needs_action';
  const canRetry = {
    extraction: editable && extractionStage.recovery.some(action => action.stage === 'extraction'),
    analysis: editable && analysisStage.counts.failed > 0,
    comparison: editable && comparisonStage.state === 'failed',
    proxy: editable && proxyStage.counts.failed > 0,
  };
  const canPrioritizeProxy = proxyStage.items.some(item => item.state === 'queued');
  const recovery: FormulaPreparationRecoveryAction[] = [];
  if (canResume && !workerActive) recovery.push(resumeAction(record.runId));
  recovery.push(...proxyStage.recovery, ...extractionStage.recovery, ...analysisStage.recovery, ...comparisonStage.recovery);
  const blockingReasons: string[] = [];
  if (inputChanged) {
    blockingReasons.push(record.status === 'stopped' ? '输入已变更；继续准备会按当前输入续接' : '输入已变更，旧运行结果不作为当前版本依据');
  }
  if (effectiveState === 'stopped') blockingReasons.push('准备已停止，不自动进入下一阶段');
  if (effectiveState === 'interrupted') blockingReasons.push('准备被中断，请点「继续」按持久化断点续跑');
  if (proxyStage.state === 'failed' || proxyStage.state === 'skipped' || proxyStage.state === 'waiting') {
    if (proxyStage.counts.pending > 0 && mode !== 'enabled') blockingReasons.push(proxyStage.message);
  }
  if (extractionStage.state === 'failed' || extractionStage.state === 'stopped') blockingReasons.push(extractionStage.message);
  if (extractionStage.state === 'waiting' || extractionStage.state === 'running') blockingReasons.push(extractionStage.message);
  if (analysisStage.state === 'failed') blockingReasons.push(analysisStage.message);
  if (comparisonStage.state !== 'completed' && comparisonStage.state !== 'reused') blockingReasons.push(comparisonStage.message);
  const stageIntents = {
    extraction: extractionStage.libraryId && (extractionStage.reused || record.extraction.mode === 'reuse')
      ? 'reuse' as const : (images.length === 0 ? 'skipped' as const : 'needed' as const),
    proxies: mode === 'enabled' ? 'enabled' as const : mode === 'skipped' ? 'skipped' as const : 'undecided' as const,
    analysis: candidates.length === 0 ? 'skipped' as const : 'needed' as const,
  };
  const stateLabel = FORMULA_PREPARATION_RUN_STATE_LABELS[effectiveState];
  let message = record.message ?? '';
  if (effectiveState === 'interrupted' && inputChanged) message = '输入已变更，本次准备已停止；请点「继续」按当前输入续接（不自动进入下一阶段）';
  else if (effectiveState === 'interrupted' && !workerActive && record.status === 'preparing') message = '上次准备被中断，已保存结果保留；请点「继续」续接未完成项';
  else if (effectiveState === 'completed' && canGenerateTopics) message = record.message ?? '准备完成，可生成选题建议';
  else if (effectiveState === 'needs_action' && !message) message = blockingReasons[0] ?? '部分项需处理';
  const run: FormulaPreparationRunView = {
    runId: record.runId, projectId, batchId, state: effectiveState, stateLabel, message,
    staleReason: inputChanged ? 'input_changed' : record.staleReason,
    createdAt: record.createdAt, updatedAt: record.updatedAt, stopRequestedAt: record.stopRequestedAt,
    workerActive, inputChanged, inputAtStart: record.inputAtStart, inputRevisions: currentInput, config: record.config,
    stageIntents, stages: { proxies: proxyStage, extraction: extractionStage, analysis: analysisStage, comparison: comparisonStage },
    counts: analysisStage.counts,
    canGenerateTopics, canEnterTopics: canGenerateTopics, canResume, canStop,
    canStart: canStart && !workerActive, canRetry, canPrioritizeProxy, recovery: uniqueActions(recovery),
    attempts: { ...record.attempts }, blockingReasons: [...new Set(blockingReasons)],
  };
  return {
    version: FORMULA_PREPARATION_RUN_VERSION, projectId, batchId, editable, inputRevisions: currentInput,
    readiness, run, canGenerateTopics, canEnterTopics: canGenerateTopics, message,
  };
}

// ---------------------------------------------------------------------------
// 后台 worker
// ---------------------------------------------------------------------------

interface WorkerContext {
  db: Database.Database;
  projectId: string;
  batchId: string;
  runId: string;
  token: string;
  controller: AbortController;
  signal: AbortSignal;
  deps?: FormulaPreparationDependencies;
}

function defaultResolveSelling(providerId: string): Promise<ViralSellingPointVisionModel> {
  return resolveSellingPointModel(providerId);
}
function defaultResolveVision(providerId: string): Promise<VideoContentModel> {
  return resolveVideoContentModel(providerId);
}
function defaultResolveLuna(db: Database.Database, projectId: string, providerId: string): Promise<LunaBoundaryStages> {
  return resolveLunaBoundaryStages(providerId, {
    loadStage: async identity => loadFormulaLunaStageCache(db, projectId, identity),
  });
}

function createWakePromise(ctx: WorkerContext): Promise<void> {
  const key = runtimeKey(ctx.db, ctx.projectId, ctx.batchId);
  return new Promise<void>(resolve => {
    const entry = liveWorkers.get(key);
    if (!entry || entry.workerToken !== ctx.token) { resolve(); return; }
    const previous = entry.wake;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (entry.wake === finish) entry.wake = undefined;
      resolve();
    };
    entry.wake = finish;
    // 旧的唤醒等待已被新的取代：立即释放，避免遗留悬挂 Promise/定时器。
    previous?.();
  });
}
/**
 * 等待在飞提取/分析时同时监视：停止、运行被替换、或输入快照变化（提取期只比较详情页/素材/平台，
 * 分析期比较完整输入）都立即标记失效并中止本 worker；提取本身不因单批停止而取消。
 */
async function raceAbortInputWatch<T>(ctx: WorkerContext, promise: Promise<T>,
  kind: 'extraction' | 'analysis'): Promise<{ aborted: true } | { aborted: false; value: T }> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  let settled = false;
  const abortPromise = new Promise<{ aborted: true }>(resolve => {
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      if (onAbort) ctx.signal.removeEventListener('abort', onAbort);
      resolve({ aborted: true });
    };
    const onChange = () => {
      if (settled) return;
      if (ctx.signal.aborted) { finish(); return; }
      const record = readRecord(ctx.projectId, ctx.batchId);
      if (!record || record.runId !== ctx.runId || record.workerToken !== ctx.token) { finish(); return; }
      const current = snapshotInputs(ctx.db, ctx.projectId, ctx.batchId, record.config.platform);
      const changed = kind === 'extraction'
        ? !preLibraryInputsEqual(record.inputSnapshot, current)
        : !inputsEqual(record.inputSnapshot, current);
      if (!changed) return;
      mutateForWorker(ctx.db, ctx.projectId, ctx.batchId, ctx.runId, ctx.token, now => {
        now.status = 'interrupted';
        now.staleReason = 'input_changed';
        now.message = '输入已变更，本次准备已停止；请点「继续」按当前输入续接（不自动进入下一阶段）';
        now.workerToken = null;
      });
      ctx.controller.abort();
      finish();
    };
    onAbort = () => finish();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    timer = setInterval(onChange, 150);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      promise.then(value => ({ aborted: false as const, value })),
      abortPromise,
    ]);
  } finally {
    settled = true;
    if (timer) clearInterval(timer);
    if (onAbort) ctx.signal.removeEventListener('abort', onAbort);
  }
}
async function raceAbortAbortable<T>(ctx: WorkerContext, promise: Promise<T>): Promise<{ aborted: true } | { aborted: false; value: T }> {
  let listener: (() => void) | undefined;
  const aborted = new Promise<{ aborted: true }>(resolve => {
    if (ctx.signal.aborted) { resolve({ aborted: true }); return; }
    listener = () => resolve({ aborted: true });
    ctx.signal.addEventListener('abort', listener, { once: true });
  });
  try {
    return await Promise.race([promise.then(value => ({ aborted: false as const, value })), aborted]);
  } finally {
    if (listener) ctx.signal.removeEventListener('abort', listener);
  }
}
function sleepAbortable(ctx: WorkerContext, ms: number): Promise<void> {
  return new Promise(resolve => {
    if (ctx.signal.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { ctx.signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
  });
}

function refreshOwnExtractionPublication(ctx: WorkerContext): PersistedRecord | null {
  const record = readRecord(ctx.projectId, ctx.batchId);
  if (!record || record.runId !== ctx.runId || record.workerToken !== ctx.token) return null;
  if (record.extraction.mode !== 'run' || !record.extraction.runId || record.extraction.completed) return record;
  const progress = readSellingPointProgress(ctx.db, ctx.projectId);
  if (!progress.run || progress.run.id !== record.extraction.runId || progress.run.state !== 'completed') return record;
  const pointsView = readSellingPointsView(ctx.db, ctx.projectId);
  if (!pointsView.library) return record;
  // 提取期间详情页/素材绑定等非库输入若已变化，旧提取回包不能当作当前输入的结果发布；
  // 交给主循环按 inputChanged 标为中断，显式继续时再复用已发布版本。
  const currentInput = snapshotInputs(ctx.db, ctx.projectId, ctx.batchId, record.config.platform);
  if (!preLibraryInputsEqual(record.inputSnapshot, currentInput)) {
    return record;
  }
  return mutateForWorker(ctx.db, ctx.projectId, ctx.batchId, ctx.runId, ctx.token, current => {
    current.extraction.completed = true;
    current.extraction.lastError = null;
    current.extraction.blockedRunId = null;
    current.inputSnapshot = currentInput;
  }) ?? record;
}

async function probeMissingMedia(ctx: WorkerContext, record: PersistedRecord): Promise<Record<string, MediaDirectProbe> | null> {
  const notes = readFormulaMaterialNotes(ctx.db, ctx.projectId, ctx.batchId);
  const candidates = analysisCandidates(notes);
  const updates: Record<string, MediaDirectProbe> = {};
  const seen = new Set<string>();
  for (const item of candidates) {
    const assetId = item.source.assetId;
    if (seen.has(assetId)) continue;
    seen.add(assetId);
    const cached = record.mediaProbe[assetId];
    if (cached && cached.contentFingerprint === item.source.contentFingerprint) continue;
    const polled = await probeOneMaterial(ctx.db, ctx.projectId, assetId, item.source.contentFingerprint);
    if (ctx.signal.aborted) return null;
    updates[assetId] = polled;
  }
  return updates;
}

function prefetchEnabledProxies(ctx: WorkerContext, record: PersistedRecord): void {
  const mode = getBatchPreviewMode(ctx.db, ctx.projectId, ctx.batchId)?.mode ?? null;
  if (mode !== 'enabled') return;
  const notes = readFormulaMaterialNotes(ctx.db, ctx.projectId, ctx.batchId);
  const candidates = analysisCandidates(notes);
  const seen = new Set<string>();
  for (const item of candidates) {
    const assetId = item.source.assetId;
    if (seen.has(assetId)) continue;
    seen.add(assetId);
    const row = getPreviewProxyRow(ctx.db, ctx.projectId, assetId);
    if (row?.status === 'failed' || isProxyReadable(row) || row?.status === 'not_needed') continue;
    if (recordedDirect(record, assetId, item.source.contentFingerprint)) continue;
    if (isPreviewProxyGenerating(ctx.db, ctx.projectId, assetId)) continue;
    const source = choosePreviewSource(listAssetSources(ctx.db, assetId));
    if (!source) continue;
    // 已由其他批次排队的同一条目也必须登记本批的 batchId（enqueue 会并入已有 pending 项），
    // 否则停止本批时会把别批仍需要的共享代理一起释放。
    ensurePreviewProxyForAnalysis(ctx.db, ctx.projectId, ctx.batchId, assetId, source, item.source.contentFingerprint);
  }
  kickPreviewProxyQueue(ctx.db);
}

/** 返回 'continue' 表示提取已满足或跳过；'wait' 表示已发起/等待共享提取。 */
async function stepExtraction(ctx: WorkerContext, deps: FormulaPreparationDependencies): Promise<'continue' | 'wait' | 'blocked' | 'exit'> {
  const { db, projectId, batchId, runId, token, signal } = ctx;
  const record = readRecord(projectId, batchId);
  if (!record || record.runId !== runId || record.workerToken !== token || signal.aborted) return 'exit';
  const images = listDetailPageImages(db, projectId);
  if (images.length === 0) {
    if (record.extraction.mode !== 'skipped') {
      const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.extraction.mode = 'skipped'; current.extraction.completed = true; current.extraction.runId = null;
      });
      if (!saved) return 'exit';
    }
    return 'continue';
  }
  const pointsView = readSellingPointsView(db, projectId);
  const progress = readSellingPointProgress(db, projectId);
  const latestRun = progress.run;
  if (latestRun?.state === 'running' && !isSellingPointExtractionRunActive(db, latestRun.id)) {
    settleOrphanedSellingPointExtraction(db, projectId);
    return 'wait';
  }
  if (pointsView.library && libraryMatchesDetail(db, projectId, pointsView.library)) {
    if (record.extraction.mode === 'run' && !record.extraction.completed && record.extraction.runId
      && latestRun?.id === record.extraction.runId && latestRun.state === 'running') {
      return 'wait';
    }
    if (record.extraction.mode !== 'run' && record.extraction.mode !== 'reuse') {
      const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.extraction.mode = 'reuse'; current.extraction.completed = true; current.extraction.lastError = null;
        current.extraction.blockedRunId = null;
      });
      if (!saved) return 'exit';
    } else if (record.extraction.mode === 'run' && !record.extraction.completed) {
      const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.extraction.completed = true; current.extraction.lastError = null; current.extraction.blockedRunId = null;
        current.inputSnapshot = snapshotInputs(db, projectId, batchId, current.config.platform);
      });
      if (!saved) return 'exit';
    }
    return 'continue';
  }
  // 没有就绪卖点库
  if (latestRun?.state === 'running') {
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      if (current.status !== 'preparing') current.status = 'preparing';
      current.extraction.mode = 'run';
      current.extraction.runId = latestRun.id;
      current.extraction.lastError = null;
    });
    if (!saved) return 'exit';
    return 'wait';
  }
  if (latestRun && (latestRun.state === 'failed' || latestRun.state === 'cancelled') && !record.extraction.allowCheckpointResume) {
    const message = latestRun.message ?? latestRun.errors.at(-1) ?? '提取卖点失败，可重试（只补未完成批次）';
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.extraction.blockedRunId = latestRun.id;
      current.extraction.lastError = message;
    });
    if (!saved) return 'exit';
    return 'blocked';
  }
  // 解析卖点模型
  let model: ViralSellingPointVisionModel;
  try {
    model = await (deps.resolveSellingPointModel ?? defaultResolveSelling)(record.config.providerId);
  } catch (error) {
    const message = errorMessage(error, '所选卖点模型未配置或不可用');
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.extraction.lastError = message;
      current.extraction.blockedRunId = latestRun?.id ?? 'model-error';
      current.extraction.allowCheckpointResume = false;
    });
    return saved ? 'blocked' : 'exit';
  }
  if (signal.aborted || !liveEntryMatches(db, projectId, batchId, runId, token)) return 'exit';
  const freshView = readSellingPointsView(db, projectId);
  if (freshView.library && libraryMatchesDetail(db, projectId, freshView.library)) return 'continue';
  const freshProgress = readSellingPointProgress(db, projectId);
  if (freshProgress.run?.state === 'running') return 'wait';
  const previousRunId = freshProgress.run?.id ?? null;
  const beforeStart = mutateForWorker(db, projectId, batchId, runId, token, current => {
    current.extraction.mode = 'run';
    current.extraction.completed = false;
    current.extraction.allowCheckpointResume = false;
    current.extraction.lastError = null;
    current.extraction.blockedRunId = null;
    current.extraction.runId = null;
    current.attempts.extraction += 1;
  });
  if (!beforeStart) return 'exit';
  const extractionController = new AbortController();
  let extractionPromise: Promise<ViralSellingPointsView>;
  try {
    // 不传 intent：已有可用断点时由既有提取逻辑自动续提（只补未完成批次），否则重新提取。
    extractionPromise = organizeSellingPointExtraction(db, projectId, {
      expectedRevision: freshView.revision, signal: extractionController.signal,
    }, model);
  } catch (error) {
    const message = errorMessage(error, '提取卖点失败');
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.extraction.lastError = message;
      current.extraction.blockedRunId = 'start-error';
      current.attempts.extraction = Math.max(0, current.attempts.extraction - 1);
    });
    return saved ? 'blocked' : 'exit';
  }
  extractionPromise.catch(() => undefined);
  let latestAfterStart: ViralExtractRunView | null = null;
  try { latestAfterStart = readSellingPointProgress(db, projectId).run; } catch { /* 忽略瞬态读取 */ }
  if (latestAfterStart && latestAfterStart.id !== previousRunId) {
    extractionControllers.set(extractionKey(db, projectId, latestAfterStart.id), extractionController);
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      if (current.extraction.mode === 'run') current.extraction.runId = latestAfterStart!.id;
    });
  }
  const raced = await raceAbortInputWatch(ctx, extractionPromise, 'extraction');
  if (latestAfterStart) extractionControllers.delete(extractionKey(db, projectId, latestAfterStart.id));
  const currentRecord = readRecord(projectId, batchId);
  if (!currentRecord || currentRecord.runId !== runId || currentRecord.workerToken !== token) return 'exit';
  if (raced.aborted) {
    // worker 被停止/替换：共享提取可能仍在运行（由停止策略决定是否取消），本批不再推进。
    return 'exit';
  }
  if (raced.value.run?.state === 'failed') {
    const message = raced.value.run.message ?? raced.value.run.errors.at(-1) ?? '提取卖点失败，可重试（只补未完成批次）';
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.extraction.lastError = message;
      current.extraction.blockedRunId = raced.value.run?.id ?? 'failed';
    });
    return saved ? 'blocked' : 'exit';
  }
  if (raced.value.run?.state === 'cancelled') {
    const message = raced.value.run.message ?? '提取已停止，可继续提取只补未完成批次';
    const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.extraction.lastError = message;
      current.extraction.blockedRunId = raced.value.run?.id ?? 'cancelled';
    });
    return saved ? 'blocked' : 'exit';
  }
  // 完成或发布新库：下一轮顶部 refreshOwnExtractionPublication 更新基线快照。
  return 'wait';
}

async function launchAnalysisRun(ctx: WorkerContext, readyIds: readonly string[], freshNotes: ReturnType<typeof readFormulaMaterialNotes>,
  visionRuntime: { model: VideoContentModel; stages: LunaBoundaryStages }): Promise<'continue' | 'exit' | 'retry'> {
  const { db, projectId, batchId, runId, token, signal } = ctx;
  const record = readRecord(projectId, batchId);
  if (!record || record.runId !== runId || record.workerToken !== token) return 'exit';
  const readySet = new Set(readyIds);
  const before = mutateForWorker(db, projectId, batchId, runId, token, current => {
    current.status = 'preparing';
    current.message = '正在按条分析已就绪的素材';
    current.analysis.lastError = null;
    current.attempts.analysis += 1;
    current.analysis.retryIds = current.analysis.retryIds.filter(id => !readySet.has(id));
  });
  if (!before) return 'exit';
  const promise = organizeFormulaMaterialNotes(db, projectId, batchId, {
    expectedRevision: freshNotes.revision,
    bindingIds: [...readyIds],
    signal,
    dynamicGrid: record.config.dynamicGrid,
    actionEvidence: record.config.actionEvidence,
    lunaBoundary: { stages: visionRuntime.stages },
  }, visionRuntime.model);
  promise.then(() => undefined).catch(() => undefined);
  try {
    const collection = getFormulaCollection(db, projectId, batchId);
    if (collection) {
      const latestRun = db.prepare(`SELECT id FROM live_mixcut_formula_material_organize_runs
        WHERE collectionId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1`).get(collection.id) as { id: string } | undefined;
      if (latestRun) {
        mutateForWorker(db, projectId, batchId, runId, token, current => { current.analysis.lastRunId = latestRun.id; });
      }
    }
  } catch { /* 运行编号只用于展示 */ }
  const raced = await raceAbortInputWatch(ctx, promise, 'analysis');
  const after = readRecord(projectId, batchId);
  if (!after || after.runId !== runId || after.workerToken !== token) return 'exit';
  if (raced.aborted) return 'exit';
  const settled = await Promise.resolve(promise).then(() => null).catch((error: unknown) => error);
  if (settled) {
    if (signal.aborted) return 'exit';
    if (settled instanceof BatchDomainError && settled.code === 'conflict') {
      // 并发分析或乐观修订冲突：短暂等待后重新读取；若输入变更则由顶部中断。
      await sleepAbortable(ctx, 50);
      return 'retry';
    }
    const message = errorMessage(settled, '素材分析失败，请重试');
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.analysis.lastError = message;
      current.lastWorkerError = message;
    });
    return 'retry';
  }
  return 'continue';
}

async function runWorker(db: Database.Database, projectId: string, batchId: string, runId: string, token: string,
  controller: AbortController, deps?: FormulaPreparationDependencies): Promise<void> {
  const ctx: WorkerContext = { db, projectId, batchId, runId, token, controller, signal: controller.signal, deps };
  const resolvedDeps: FormulaPreparationDependencies = deps ?? {};
  let visionRuntime: { model: VideoContentModel; stages: LunaBoundaryStages } | null = null;
  let visionRuntimeError: string | null = null;
  const ensureVisionRuntime = async (): Promise<{ model: VideoContentModel; stages: LunaBoundaryStages } | 'exit' | { error: string }> => {
    if (visionRuntime) return visionRuntime;
    if (visionRuntimeError) return { error: visionRuntimeError };
    const record = readRecord(projectId, batchId);
    if (!record || record.runId !== runId || record.workerToken !== token) return 'exit';
    try {
      const model = await (resolvedDeps.resolveVisionModel ?? defaultResolveVision)(record.config.providerId);
      const stages = resolvedDeps.resolveLunaStages
        ? await resolvedDeps.resolveLunaStages(record.config.providerId)
        : await defaultResolveLuna(db, projectId, record.config.providerId);
      visionRuntime = { model, stages };
      return visionRuntime;
    } catch (error) {
      visionRuntimeError = errorMessage(error, '所选画面分析模型未配置或不可用');
      return { error: visionRuntimeError };
    }
  };
  try {
    while (!ctx.signal.aborted) {
      if (!liveEntryMatches(db, projectId, batchId, runId, token)) return;
      let record = readRecord(projectId, batchId);
      if (!record || record.runId !== runId || record.workerToken !== token) return;
      if (record.status !== 'preparing' && record.status !== 'needs_action') return;
      record = refreshOwnExtractionPublication(ctx) ?? record;
      if (!record || record.runId !== runId || record.workerToken !== token) return;
      if (record.extraction.mode === 'run' && record.extraction.runId) {
        const progress = readSellingPointProgress(db, projectId);
        if (progress.run && progress.run.id === record.extraction.runId && progress.run.state === 'completed') {
          record = refreshOwnExtractionPublication(ctx) ?? record;
        }
      }
      const currentInput = snapshotInputs(db, projectId, batchId, record.config.platform);
      if (!inputsEqual(record.inputSnapshot, currentInput)) {
        mutateForWorker(db, projectId, batchId, runId, token, current => {
          current.status = 'interrupted';
          current.staleReason = 'input_changed';
          current.message = '输入已变更，本次准备已停止；请点「继续」按当前输入续接（不自动进入下一阶段）';
          current.workerToken = null;
        });
        return;
      }
      // 探测素材是否可直放 / 是否需要代理（持久化到编排记录供同步读取视图使用）
      const probeUpdates = await probeMissingMedia(ctx, record);
      if (probeUpdates === null || ctx.signal.aborted) return;
      if (Object.keys(probeUpdates).length) {
        const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
          current.mediaProbe = { ...current.mediaProbe, ...probeUpdates };
        });
        if (!saved) return;
        record = saved;
      }
      // 记录开始时已满足直放/代理的素材（用于「已复用」计数）；只捕获一次。
      if (record.proxyReusedAtStart === null) {
        const notes = readFormulaMaterialNotes(db, projectId, batchId);
        const assets = new Map<string, string>();
        for (const item of analysisCandidates(notes)) assets.set(item.source.assetId, item.source.contentFingerprint);
        const reused: string[] = [];
        for (const [assetId, contentFingerprint] of assets) {
          const row = getPreviewProxyRow(db, projectId, assetId);
          if (recordedDirect(record, assetId, contentFingerprint) || row?.status === 'not_needed' || isProxyReadable(row)) {
            reused.push(assetId);
          }
        }
        const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
          current.proxyReusedAtStart = reused.sort();
        });
        if (!saved) return;
        record = saved;
      }
      if (record.analysisReusedAtStart === null) {
        const notes = readFormulaMaterialNotes(db, projectId, batchId);
        const reused = analysisCandidates(notes)
          .filter(item => !item.needsModel && !item.needsVideoObservation)
          .map(item => item.bindingId).sort();
        const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
          current.analysisReusedAtStart = reused;
        });
        if (!saved) return;
        record = saved;
      }
      // 已开启批量代理：与卖点提取并行入队代理（不等提取完成）
      prefetchEnabledProxies(ctx, record);
      // 卖点提取（等待共享/自有提取运行时不会阻塞代理队列）
      const extractionOutcome = await stepExtraction(ctx, resolvedDeps);
      if (extractionOutcome === 'exit') return;
      record = readRecord(projectId, batchId);
      if (!record || record.runId !== runId || record.workerToken !== token) return;
      if (extractionOutcome === 'blocked') {
        mutateForWorker(db, projectId, batchId, runId, token, current => {
          current.status = 'needs_action';
          current.lastWorkerError = current.extraction.lastError ?? '提取卖点未完成';
          current.message = current.extraction.lastError ?? '提取卖点未完成，可重试提取（只补未完成批次）';
        });
        return;
      }
      if (extractionOutcome === 'wait') {
        const wake = createWakePromise(ctx);
        await raceAbortAbortable(ctx, waitForAnyExtractionOrDelay(ctx, wake, 100));
        if (ctx.signal.aborted) return;
        continue;
      }
      // 提取已满足（或没有详情页）
      // 素材分析与比较
      const analysisLoopOutcome = await runAnalysisAndComparison(ctx, resolvedDeps, ensureVisionRuntime,
        () => readRecord(projectId, batchId));
      if (analysisLoopOutcome === 'exit') return;
      if (analysisLoopOutcome === 'wait' || analysisLoopOutcome === 'retry' || analysisLoopOutcome === 'continue') {
        await sleepAbortable(ctx, 80);
        continue;
      }
    }
  } catch (error) {
    if (ctx.signal.aborted) return;
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'failed';
      current.lastWorkerError = errorMessage(error, '准备编排中断');
      current.message = `准备编排中断：${errorMessage(error, '请重试')}`;
    });
  } finally {
    const key = runtimeKey(db, projectId, batchId);
    const entry = liveWorkers.get(key);
    if (entry && entry.workerToken === token) liveWorkers.delete(key);
  }
}

// 简化的等待：共享提取运行时每 100ms 复查一次状态；wake 事件可提前唤醒（例如队列通知）。
async function waitForAnyExtractionOrDelay(ctx: WorkerContext, wake: Promise<void>, ms: number): Promise<void> {
  await Promise.race([wake, sleepAbortable(ctx, ms)]);
}

/** 处理素材分析与对照阶段；返回 wait 表示等待代理/队列后继续，retry 表示可立即重试，exit 表示本 worker 结束。 */
async function runAnalysisAndComparison(
  ctx: WorkerContext,
  deps: FormulaPreparationDependencies,
  ensureVisionRuntime: () => Promise<{ model: VideoContentModel; stages: LunaBoundaryStages } | 'exit' | { error: string }>,
  readCurrent: () => PersistedRecord | null,
): Promise<'continue' | 'wait' | 'retry' | 'exit'> {
  const { db, projectId, batchId, runId, token, signal } = ctx;
  const record = readCurrent();
  if (!record || record.runId !== runId || record.workerToken !== token) return 'exit';
  // 先清理孤儿分析运行（进程退出遗留），只改运行状态，不动已保存结果。
  settleOrphanedFormulaMaterialAnalysisRuns(db, projectId, batchId);
  let notes = readFormulaMaterialNotes(db, projectId, batchId);
  let plan = computeAnalysisPlan(db, projectId, batchId, record, notes);
  if (plan.activeRunId) {
    // 同批已有外部分析运行在跑：等待它结束，不重复排队。
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'preparing'; current.message = '等待当前素材分析运行结束';
    });
    return 'wait';
  }
  if (plan.readyIds.length > 0) {
    const runtime = await ensureVisionRuntime();
    if (runtime === 'exit') return 'exit';
    if ('error' in runtime) {
      const saved = mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.analysis.lastError = runtime.error;
        current.lastWorkerError = runtime.error;
        current.status = 'needs_action';
        current.message = runtime.error;
      });
      return saved ? 'exit' : 'exit';
    }
    // 读最新的 notes 再发起，避免乐观修订冲突。
    notes = readFormulaMaterialNotes(db, projectId, batchId);
    plan = computeAnalysisPlan(db, projectId, batchId, record, notes);
    if (plan.readyIds.length > 0) {
      const outcome = await launchAnalysisRun(ctx, plan.readyIds, notes, runtime);
      return outcome;
    }
  }
  if (plan.waitingProxyItems.length > 0) {
    const mode = getBatchPreviewMode(db, projectId, batchId)?.mode ?? null;
    // 尝试让已开启批量代理的等待条进入队列（幂等，不重复排队）。
    prefetchEnabledProxies(ctx, record);
    const recordNow = readCurrent();
    if (!recordNow || recordNow.runId !== runId || recordNow.workerToken !== token) return 'exit';
    const blocked = plan.blockedProxyItems;
    const autoWait = plan.waitingProxyItems.length - blocked.length;
    if (recordNow.status !== 'needs_action') {
      mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.status = 'preparing';
        current.message = mode === 'enabled'
          ? '预览代理按队列逐条生成，就绪后立即接续对应素材分析'
          : '缺少可用预览代理；仅使用直放原片或已有代理，等待开启批量代理或单条生成';
      });
    }
    if (autoWait <= 0) {
      // 没有自动推进的代理：标为需处理并等待外部动作（开启代理/单条生成）通知。
      mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.status = 'needs_action';
        current.message = blocked[0]?.reason ?? '缺少可用预览代理，可开启批量代理或单条生成后接续';
        current.lastWorkerError = null;
      });
      const wake = createWakePromise(ctx);
      await raceAbortAbortable(ctx, wake);
      return 'wait';
    }
    // 有自动排队中的代理：等待任一代理完成/失败或外部唤醒/短轮询。
    const queuedIds = plan.waitingProxyItems
      .map(item => item.source.assetId)
      .filter(assetId => isPreviewProxyGenerating(db, projectId, assetId)
        || pendingPreviewProxyItems(db).some(item => item.projectId === projectId && item.assetId === assetId));
    const wake = createWakePromise(ctx);
    const waits: Array<Promise<unknown>> = [raceAbortAbortable(ctx, wake)];
    for (const assetId of queuedIds) waits.push(raceAbortAbortable(ctx, waitForAnalysisProxy(db, assetId)));
    const raced = await Promise.race([
      Promise.race(waits).then(() => 'event' as const),
      sleepAbortable(ctx, queuedIds.length ? 2_000 : 150).then(() => 'tick' as const),
    ]);
    void raced;
    if (signal.aborted) return 'exit';
    return 'wait';
  }
  if (plan.failedItems.length > 0) {
    const first = plan.failedItems[0]!;
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'needs_action';
      current.message = `${plan.failedItems.length} 条素材分析失败，可单条重试；成功项保留`;
      current.lastWorkerError = first.outcome.message ?? '素材分析失败';
    });
    return 'exit';
  }
  // 所有候选已完成：执行自动对照（确定性读模型，不调用任何付费模型）
  const pointsView = readSellingPointsView(db, projectId);
  const images = listDetailPageImages(db, projectId);
  if (images.length === 0) {
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'completed';
      current.message = '准备完成（仅通用素材分析；没有详情页，未做卖点对照，不自动生成选题）';
    });
    return 'exit';
  }
  if (!pointsView.library || !libraryMatchesDetail(db, projectId, pointsView.library)) return 'wait';
  if (!pointsView.library.summary) {
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'completed';
      current.message = '准备完成；当前卖点库为旧格式（无归纳摘要），未做确定性卖点对照，可重新提取卖点后再对照';
    });
    return 'exit';
  }
  const reader = deps.readComparison ?? readViralSellingPointComparisonView;
  let comparisonView: ViralSellingPointComparisonView;
  try {
    comparisonView = reader(db, projectId, batchId, { libraryId: pointsView.library.id, platform: record.config.platform });
  } catch (error) {
    const message = errorMessage(error, '卖点对照失败，请重试');
    const snapshotKey = comparisonSnapshotKey(snapshotInputs(db, projectId, batchId, record.config.platform));
    mutateForWorker(db, projectId, batchId, runId, token, current => {
      current.status = 'needs_action';
      current.comparison.failure = { snapshotKey, message, at: nowIso() };
      current.attempts.comparison += 1;
      current.lastWorkerError = message;
      current.message = `卖点对照失败：${message}`;
    });
    return 'exit';
  }
  if (comparisonView.status === 'complete') {
    const existing = record.comparison.completed;
    const fingerprint = comparisonView.comparisonFingerprint;
    if (existing && existing.fingerprint === fingerprint) {
      mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.status = 'completed'; current.comparison.failure = null;
        current.lastWorkerError = null;
        current.message = '准备完成，可生成选题建议';
      });
    } else {
      mutateForWorker(db, projectId, batchId, runId, token, current => {
        current.status = 'completed'; current.comparison.failure = null; current.lastWorkerError = null;
        current.comparison.completed = {
          fingerprint, completedAt: nowIso(), runId, libraryId: pointsView.library!.id,
          libraryRevision: pointsView.library!.revision, platform: current.config.platform,
          materialRevision: comparisonView.materialRevision, summaryFingerprint: comparisonView.summaryFingerprint,
        };
        current.attempts.comparison += 1;
        current.message = '准备完成，可生成选题建议';
      });
    }
    return 'exit';
  }
  // 待对照：不提前标缺镜；需要用户处理缺失素材/片段/画面证据
  mutateForWorker(db, projectId, batchId, runId, token, current => {
    current.status = 'needs_action';
    current.message = `待对照：${comparisonView.pendingReasons.join('；') || '等待素材与卖点库就绪'}`;
    current.lastWorkerError = null;
  });
  return 'exit';
}

function launchWorker(db: Database.Database, projectId: string, batchId: string, runId: string, token: string,
  deps?: FormulaPreparationDependencies): void {
  const key = runtimeKey(db, projectId, batchId);
  const existing = liveWorkers.get(key);
  if (existing) { existing.controller.abort(); liveWorkers.delete(key); }
  const controller = new AbortController();
  const entry: LiveWorkerEntry = {
    runId, workerToken: token, projectId, dbPath: path.resolve(db.name), controller, deps, promise: Promise.resolve(),
  };
  liveWorkers.set(key, entry);
  entry.promise = runWorker(db, projectId, batchId, runId, token, controller, deps)
    .catch(() => undefined)
    .finally(() => { if (liveWorkers.get(key) === entry) liveWorkers.delete(key); });
}

// ---------------------------------------------------------------------------
// 控制动作：开始 / 停止 / 继续 / 重试 / 优先下一条代理
// ---------------------------------------------------------------------------

function validateStartInput(input: StartFormulaPreparationInput): void {
  if (!input || typeof input !== 'object') throw new BatchDomainError('invalid_input', '准备参数无效');
  if (typeof input.providerId !== 'string' || !input.providerId.trim()) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  if (input.platform !== undefined && input.platform !== null && !isViralPlatform(input.platform)) {
    throw new BatchDomainError('invalid_input', '投放平台无效');
  }
  if (input.dynamicGrid !== undefined && typeof input.dynamicGrid !== 'boolean') throw new BatchDomainError('invalid_input', '宫格分析设置格式无效');
  if (input.actionEvidence !== undefined && typeof input.actionEvidence !== 'boolean') throw new BatchDomainError('invalid_input', '动作证据设置格式无效');
}

export async function startFormulaPreparation(db: Database.Database, projectId: string, batchId: string,
  input: StartFormulaPreparationInput, deps?: FormulaPreparationDependencies): Promise<FormulaPreparationViewModel> {
  validateStartInput(input);
  assertFormulaBatch(db, projectId, batchId, true);
  const existing = readRecord(projectId, batchId);
  if (existing && (existing.status === 'preparing'
    || (existing.status === 'needs_action' && liveEntryMatches(db, projectId, batchId, existing.runId, existing.workerToken ?? '')))) {
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }
  const platform = input.platform ?? null;
  const snapshot = snapshotInputs(db, projectId, batchId, platform);
  const images = listDetailPageImages(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const validLibrary = Boolean(pointsView.library && libraryMatchesDetail(db, projectId, pointsView.library));
  const extractionMode: PersistedRecord['extraction']['mode'] = images.length === 0 ? 'skipped'
    : validLibrary ? 'reuse' : 'pending';
  const token = randomUUID();
  const record: PersistedRecord = {
    version: FORMULA_PREPARATION_RUN_VERSION,
    runId: randomUUID(), projectId, batchId, createdAt: nowIso(), updatedAt: nowIso(),
    status: 'preparing', message: '正在准备素材（提取卖点、预览代理与素材分析）',
    staleReason: null, stopRequestedAt: null, workerToken: token,
    inputAtStart: snapshot, inputSnapshot: snapshot,
    config: {
      providerId: input.providerId, platform,
      dynamicGrid: Boolean(input.dynamicGrid), actionEvidence: Boolean(input.actionEvidence),
    },
    extraction: {
      mode: extractionMode, runId: null, completed: extractionMode === 'reuse' || extractionMode === 'skipped',
      allowCheckpointResume: images.length > 0 && !validLibrary, blockedRunId: null, lastError: null,
    },
    proxyReusedAtStart: null, analysisReusedAtStart: null, mediaProbe: {},
    analysis: { retryIds: [], lastRunId: null, lastError: null },
    comparison: { completed: existing?.comparison?.completed ? { ...existing.comparison.completed } : null, failure: null },
    attempts: { extraction: 0, analysis: 0, comparison: 0 },
    lastWorkerError: null,
  };
  abortExistingWorker(db, projectId, batchId);
  writeRecord(record);
  launchWorker(db, projectId, batchId, record.runId, token, deps);
  return readFormulaPreparationView(db, projectId, batchId, { deps });
}

function extractLatestRunningAnalysisRunId(db: Database.Database, projectId: string, batchId: string): string | null {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return null;
  const row = db.prepare(`SELECT id FROM live_mixcut_formula_material_organize_runs
    WHERE collectionId=? AND state='running' ORDER BY startedAt DESC, rowid DESC LIMIT 1`).get(collection.id) as { id: string } | undefined;
  return row?.id ?? null;
}

function otherActivePreparationsNeedExtraction(db: Database.Database, projectId: string, batchId: string): boolean {
  try {
    const dir = runsDirectory(projectId);
    if (!fs.existsSync(dir)) return false;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as PersistedRecord;
        if (!record || record.batchId === batchId || record.version !== FORMULA_PREPARATION_RUN_VERSION) continue;
        if (record.status !== 'preparing') continue;
        if (record.extraction.mode === 'skipped' || record.extraction.mode === 'reuse' || record.extraction.completed) continue;
        return true;
      } catch { /* ignore corrupt */ }
    }
  } catch { /* ignore */ }
  return false;
}

export function stopFormulaPreparation(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }): FormulaPreparationViewModel {
  assertFormulaBatch(db, projectId, batchId, true);
  if (typeof input?.runId !== 'string' || !input.runId) throw new BatchDomainError('invalid_input', '缺少准备运行编号');
  const record = readRecord(projectId, batchId);
  if (!record) throw new BatchDomainError('not_found', '还没有开始准备素材');
  if (record.runId !== input.runId) throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  if (record.status === 'stopped' && !liveEntryMatches(db, projectId, batchId, record.runId, record.workerToken ?? '')) {
    return readFormulaPreparationView(db, projectId, batchId);
  }
  // 已完成的运行不再被「停止」降级（结果已就绪、可继续生成选题）；停止仅作用于仍在准备/可处理的运行。
  if (record.status === 'completed') {
    return readFormulaPreparationView(db, projectId, batchId);
  }
  const runId = record.runId;
  // 1) 先落库停止并清空 worker token：旧 worker 的所有后续写入/阶段推进立刻失效。
  mutateByRun(projectId, batchId, runId, current => {
    current.status = 'stopped';
    current.workerToken = null;
    current.stopRequestedAt = nowIso();
    current.staleReason = null;
    current.message = '已停止准备；已完成结果保留，可继续未完成项（不会自动进入下一阶段）';
  });
  // 2) 停止本批次自己的素材分析运行（不取消其他批次的分析）。
  try {
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const runningRunId = extractLatestRunningAnalysisRunId(db, projectId, batchId);
    if (runningRunId) cancelFormulaMaterialAnalysis(db, projectId, batchId, { expectedRevision: notes.revision, runId: runningRunId });
  } catch { /* 运行可能已结束 */ }
  // 3) 释放本批次尚在排队的代理请求；已在飞的共享转码不取消，继续服务其他批次。
  try { cancelBatchPreviewProxies(db, projectId, batchId); } catch { /* ignore */ }
  // 4) 任务级卖点提取仅在由本准备发起且没有其他活动准备依赖时取消。
  try {
    const progress = readSellingPointProgress(db, projectId);
    if (progress.run?.state === 'running'
      && record.extraction.mode === 'run' && record.extraction.runId === progress.run.id
      && !otherActivePreparationsNeedExtraction(db, projectId, batchId)) {
      cancelSellingPointExtraction(db, projectId, {
        expectedRevision: readSellingPointsView(db, projectId).revision,
        runId: progress.run.id, modelIdentity: progress.run.model ?? null,
      });
    }
  } catch { /* 提取可能已经结束 */ }
  // 5) 中止内存 worker（其内部等待/信号关闭；代理队列不受影响）。
  abortExistingWorker(db, projectId, batchId);
  return readFormulaPreparationView(db, projectId, batchId);
}

export async function resumeFormulaPreparation(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }, deps?: FormulaPreparationDependencies): Promise<FormulaPreparationViewModel> {
  assertFormulaBatch(db, projectId, batchId, true);
  if (typeof input?.runId !== 'string' || !input.runId) throw new BatchDomainError('invalid_input', '缺少准备运行编号');
  const record = readRecord(projectId, batchId);
  if (!record) throw new BatchDomainError('not_found', '还没有开始准备素材');
  if (record.runId !== input.runId) throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  const currentInput = snapshotInputs(db, projectId, batchId, record.config.platform);
  const liveEntry = liveEntryMatches(db, projectId, batchId, record.runId, record.workerToken ?? '');
  if (record.status === 'completed' && !liveEntry && inputsEqual(record.inputSnapshot, currentInput)) {
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }
  if (record.status === 'preparing' && liveEntry && inputsEqual(record.inputSnapshot, currentInput)) {
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }
  const images = listDetailPageImages(db, projectId);
  const pointsViewForResume = readSellingPointsView(db, projectId);
  const validLibrary = Boolean(pointsViewForResume.library
    && libraryMatchesDetail(db, projectId, pointsViewForResume.library));
  const token = randomUUID();
  abortExistingWorker(db, projectId, batchId);
  mutateByRun(projectId, batchId, input.runId, current => {
    current.status = 'preparing';
    current.workerToken = token;
    current.stopRequestedAt = null;
    current.staleReason = null;
    current.message = '继续准备素材';
    current.lastWorkerError = null;
    current.inputSnapshot = currentInput;
    current.extraction.allowCheckpointResume = images.length > 0 && !validLibrary;
    current.extraction.lastError = null;
    current.extraction.blockedRunId = null;
    current.analysis.lastError = null;
    current.comparison.failure = null;
  });
  launchWorker(db, projectId, batchId, input.runId, token, deps);
  return readFormulaPreparationView(db, projectId, batchId, { deps });
}

export async function retryFormulaPreparation(db: Database.Database, projectId: string, batchId: string,
  input: RetryFormulaPreparationInput, deps?: FormulaPreparationDependencies): Promise<FormulaPreparationViewModel> {
  assertFormulaBatch(db, projectId, batchId, true);
  if (!input || typeof input.runId !== 'string' || !input.runId) throw new BatchDomainError('invalid_input', '缺少准备运行编号');
  const record = readRecord(projectId, batchId);
  if (!record) throw new BatchDomainError('not_found', '还没有开始准备素材');
  if (record.runId !== input.runId) throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  const stage = input.stage;
  if (stage !== 'extraction' && stage !== 'analysis' && stage !== 'comparison' && stage !== 'proxy') {
    throw new BatchDomainError('invalid_input', '不支持的准备重试阶段');
  }
  const currentInput = snapshotInputs(db, projectId, batchId, record.config.platform);
  const images = listDetailPageImages(db, projectId);
  const pointsView = readSellingPointsView(db, projectId);
  const launchAfterMutation = (token?: string, nextDeps?: FormulaPreparationDependencies) => {
    const effectiveToken = token ?? randomUUID();
    if (token === undefined) {
      mutateByRun(projectId, batchId, input.runId, current => {
        current.status = 'preparing';
        current.workerToken = effectiveToken;
        current.stopRequestedAt = null;
        current.staleReason = null;
        current.message = '继续准备素材';
        current.lastWorkerError = null;
        current.inputSnapshot = currentInput;
      });
    }
    abortExistingWorker(db, projectId, batchId);
    launchWorker(db, projectId, batchId, input.runId, effectiveToken, nextDeps ?? deps);
  };

  if (stage === 'proxy') {
    if (input.assetId !== undefined && (typeof input.assetId !== 'string' || !input.assetId)) {
      throw new BatchDomainError('invalid_input', '缺少要重试的预览代理素材');
    }
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const candidates = analysisCandidates(notes);
    const targetAssets = input.assetId
      ? candidates.filter(item => item.source.assetId === input.assetId)
      : candidates.filter(item => getPreviewProxyRow(db, projectId, item.source.assetId)?.status === 'failed');
    if (input.assetId && !targetAssets.length) throw new BatchDomainError('not_found', '素材不在当前批次或不可用');
    if (!targetAssets.length) throw new BatchDomainError('conflict', '没有需要重试的预览代理');
    let changed = false;
    const byAsset = new Map<string, (typeof candidates)[number]>();
    for (const item of targetAssets) if (!byAsset.has(item.source.assetId)) byAsset.set(item.source.assetId, item);
    for (const [assetId, item] of byAsset) {
      const existing = getPreviewProxyRow(db, projectId, assetId);
      if (existing && (isProxyReadable(existing) || existing.status === 'not_needed' || isPreviewProxyGenerating(db, projectId, assetId))) continue;
      const source = choosePreviewSource(listAssetSources(db, assetId));
      if (!source) throw new BatchDomainError('not_found', '这条素材没有可用的正式来源');
      const row = upsertPreviewProxyRow(db, {
        projectId, assetId, contentFingerprint: item.source.contentFingerprint, source,
        fingerprint: item.source.contentFingerprint.replace(/^sha256:/, ''), retry: true,
      });
      updatePreviewProxyRow(db, row.id, { status: 'pending', failureReason: null, priorityAt: nowIso() });
      enqueuePreviewProxy(db, projectId, assetId, { front: true });
      kickPreviewProxyQueue(db);
      changed = true;
    }
    // 若当前没有活动 worker（例如失败后已退出/已停止），显式重试代理后恢复 worker 以在代理完成时接续。
    const live = liveEntryMatches(db, projectId, batchId, record.runId, record.workerToken ?? '');
    if (changed && !live) {
      launchAfterMutation();
    } else if (live && record.status === 'stopped') {
      launchAfterMutation();
    }
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }

  if (stage === 'extraction') {
    if (images.length === 0) throw new BatchDomainError('invalid_input', '请先导入详情页图片');
    if (pointsView.library && libraryMatchesDetail(db, projectId, pointsView.library) && !record.extraction.lastError) {
      throw new BatchDomainError('conflict', '卖点库已就绪，无需重试提取');
    }
    const progress = readSellingPointProgress(db, projectId);
    if (progress.run?.state === 'running') throw new BatchDomainError('conflict', '正在提取卖点，请稍候');
    abortExistingWorker(db, projectId, batchId);
    const token = randomUUID();
    mutateByRun(projectId, batchId, input.runId, current => {
      current.status = 'preparing';
      current.workerToken = token;
      current.stopRequestedAt = null;
      current.staleReason = null;
      current.message = '重试提取卖点（只补未完成批次）';
      current.lastWorkerError = null;
      current.inputSnapshot = currentInput;
      current.extraction.mode = 'pending';
      current.extraction.completed = false;
      current.extraction.allowCheckpointResume = true;
      current.extraction.blockedRunId = null;
      current.extraction.lastError = null;
      current.extraction.runId = null;
    });
    launchWorker(db, projectId, batchId, input.runId, token, deps);
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }

  if (stage === 'analysis') {
    if (input.bindingId !== undefined && (typeof input.bindingId !== 'string' || !input.bindingId)) {
      throw new BatchDomainError('invalid_input', '缺少要重试的分析素材');
    }
    if (images.length > 0 && !(pointsView.library && libraryMatchesDetail(db, projectId, pointsView.library))) {
      throw new BatchDomainError('conflict', '卖点库尚未就绪或已过期，请先完成卖点提取再重试素材分析');
    }
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const candidates = analysisCandidates(notes);
    const collection = getFormulaCollection(db, projectId, batchId);
    const runs = collection ? listAnalysisRuns(db, collection.id) : [];
    const outcomes = readAnalysisOutcomeMap(runs);
    const targetIds: string[] = [];
    if (input.bindingId) {
      const item = candidates.find(candidate => candidate.bindingId === input.bindingId);
      if (!item) throw new BatchDomainError('not_found', '素材不在当前批次或不可用');
      const needsWork = item.needsModel || item.needsVideoObservation;
      if (!needsWork) throw new BatchDomainError('conflict', '这条素材分析已完成，无需重试');
      targetIds.push(item.bindingId);
    } else {
      for (const item of candidates) {
        if (!(item.needsModel || item.needsVideoObservation)) continue;
        if (outcomes.get(item.bindingId)?.state === 'error') targetIds.push(item.bindingId);
      }
      if (!targetIds.length) throw new BatchDomainError('conflict', '当前没有需要重试的素材分析');
    }
    abortExistingWorker(db, projectId, batchId);
    const token = randomUUID();
    mutateByRun(projectId, batchId, input.runId, current => {
      current.status = 'preparing';
      current.workerToken = token;
      current.stopRequestedAt = null;
      current.staleReason = null;
      current.message = input.bindingId ? '重试本条素材分析' : '重试失败的素材分析';
      current.lastWorkerError = null;
      current.inputSnapshot = currentInput;
      current.analysis.lastError = null;
      current.analysis.retryIds = [...new Set([...current.analysis.retryIds, ...targetIds])];
    });
    launchWorker(db, projectId, batchId, input.runId, token, deps);
    return readFormulaPreparationView(db, projectId, batchId, { deps });
  }

  // stage === 'comparison'
  if (!pointsView.library) throw new BatchDomainError('conflict', '还没有可用的卖点库，暂不能重试对照');
  if (!libraryMatchesDetail(db, projectId, pointsView.library)) {
    throw new BatchDomainError('conflict', '详情页已更新，请先重新提取卖点库后再对照');
  }
  if (!pointsView.library.summary) throw new BatchDomainError('invalid_input', '当前卖点库是旧格式（没有归纳摘要），不能重试确定性对照');
  const reader = deps?.readComparison ?? readViralSellingPointComparisonView;
  let mismatch = false;
  try {
    const view = reader(db, projectId, batchId, { libraryId: pointsView.library.id, platform: record.config.platform });
    const existing = record.comparison.completed;
    if (view.status === 'complete' && existing && existing.fingerprint === view.comparisonFingerprint && !record.comparison.failure) {
      mismatch = false;
      // 已完成且无失败：幂等返回，不重复计次/不触发模型。
      mutateByRun(projectId, batchId, input.runId, current => { current.comparison.failure = null; });
      return readFormulaPreparationView(db, projectId, batchId, { deps });
    }
    mismatch = true;
  } catch { mismatch = true; }
  void mismatch;
  abortExistingWorker(db, projectId, batchId);
  const token = randomUUID();
  mutateByRun(projectId, batchId, input.runId, current => {
    current.status = 'preparing';
    current.workerToken = token;
    current.stopRequestedAt = null;
    current.staleReason = null;
    current.message = '重试卖点对照';
    current.lastWorkerError = null;
    current.inputSnapshot = currentInput;
    current.comparison.failure = null;
  });
  launchWorker(db, projectId, batchId, input.runId, token, deps);
  return readFormulaPreparationView(db, projectId, batchId, { deps });
}

export function prioritizeFormulaPreparationProxy(db: Database.Database, projectId: string, batchId: string,
  input: { runId?: string; assetId: string }): FormulaPreparationViewModel {
  assertFormulaBatch(db, projectId, batchId, true);
  if (typeof input?.assetId !== 'string' || !input.assetId) throw new BatchDomainError('invalid_input', '请选择要优先处理的素材');
  const record = readRecord(projectId, batchId);
  if (input.runId && record && input.runId !== record.runId) {
    throw new BatchDomainError('conflict', '准备运行已被新的运行替代，请刷新后重试');
  }
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const belongs = analysisCandidates(notes).some(item => item.source.assetId === input.assetId)
    || listBatchPreviewAssets(db, projectId, batchId).some(item => item.assetId === input.assetId);
  if (!belongs) throw new BatchDomainError('not_found', '素材不在当前批次');
  const row = getPreviewProxyRow(db, projectId, input.assetId);
  if (row?.status === 'pending' && prioritizePreviewProxy(db, projectId, input.assetId)) {
    updatePreviewProxyRow(db, row.id, { priorityAt: nowIso() });
    kickPreviewProxyQueue(db);
  }
  return readFormulaPreparationView(db, projectId, batchId);
}
