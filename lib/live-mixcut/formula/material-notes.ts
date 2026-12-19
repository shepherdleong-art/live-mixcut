import { processLifecycle } from '../../process-lifecycle.ts';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { prepareAnalysisInput, type AnalysisInput } from './analysis-input.ts';
import { waitWithSignal } from '../../wait-with-signal.ts';
import { originalObservation } from './analysis-clock.ts';
import { assertFormulaBatch, bumpFormulaCollectionRevision, getFormulaCollection } from './collection-store.ts';
import { getFormulaMaterialIndex } from './material-bindings.ts';
import { readFormulaInputs } from './import-store.ts';
import {
  assertVideoContentAnalysis,
  type VideoContentAnalysis, type VideoContentModel, type VideoEffectiveBoundary,
} from '../../media-core/adapters/video-analysis.ts';
import { isMaterialVisionGridLayout } from '../../media-core/adapters/material-vision-grid.ts';
import { mediaWorkPools } from '../../media-core/media-work-pool.ts';
import {
  analysisLimiterFor, currentAnalysisConcurrency, isAnalysisThrottleError, isAnalysisTransientError,
  AnalysisPermitPool, speechAnalysisProviderKey, type AnalysisConcurrencyConfig,
} from './analysis-concurrency.ts';
import { factsUseFormalTailPolicy } from '../../media-core/luna-boundary/formal-tail.ts';
import {
  factsUseMergedOpeningPolicy, readAutomaticVideoBoundaryFacts, resolveAutomaticVideoBoundary,
} from '../../media-core/effective-boundary-policy.ts';
import { dataRoot } from '../../data-root.ts';
import { sanitizeMessage } from '../../log-sanitize.ts';
import { BatchDomainError } from '../errors.ts';
import { listAssetSources, resolveSourceFilePath } from '../media-catalog.ts';
import { verifyFormulaCandidateCached, recheckFormulaCandidateCached } from './candidate-cache.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';
import { inFormulaAnalysisScope, readFormulaAnalysisScope, type FormulaAnalysisScope } from './analysis-scope.ts';
import {
  listAllFormulaMaterialAnalyses, listFormulaMaterialAnalyses, listFormulaAssetDurations, materialProfileObservation,
  saveFormulaMaterialAnalysis, saveFormulaMaterialAnalysisBoundary, saveFormulaMaterialSellingPointEvidence,
  type FormulaMaterialAnalysis,
} from './material-analysis.ts';
import { readSellingPointVisionReadiness } from '../viral/selling-points.ts';
import {
  hasSellingPointEvidenceForContext, hasSellingPointEvidenceForRequest, readMaterialSellingPointEvidenceSet,
  sellingPointVisionRequest, type SellingPointVisionRequest,
} from './material-selling-point-evidence.ts';
import { isVoiceOver } from '../scheduling/text.ts';
import { cleanSourceSpeech } from '../source-speech-clean.ts';
import { parseMaterialFilename } from './parse.ts';
import {
  buildFormulaMaterialDraft, formulaMaterialDraftProvenance, mergeFormulaMaterialContent, sameMaterialContent,
} from './material-draft.ts';
import {
  applyFormulaMaterialFolderClassification, readFormulaMaterialFolderAssignments,
  readFormulaMaterialFolderClassifications, readFormulaMaterialFolderPrediction,
} from './material-folder-store.ts';
import type { FormulaMaterialFolder, FormulaMaterialFolderClassificationView } from './material-folders.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from './material-folders.ts';
import {
  formulaSpeechCacheRange, listFormulaBoundarySpeechCaches, listFormulaSourceSpeechCaches, readFormulaSourceSpeechCache,
  saveFormulaSourceSpeechCache,
  type FormulaSourceSpeechCache,
} from './speech-cache.ts';
import { captureFormulaSpeechService, formulaSpeechServiceLabel, resolveFormulaSpeechService, type FormulaSpeechService } from './speech-provider.ts';
import { analyzeFormulaSourceSpeech } from './source-speech.ts';
import type { SpeechTranscriptionAdapter } from '../../media-core/adapters/alignment.ts';
import { readFormulaMaterialDetailAssignments } from './material-detail-store.ts';
import { readFormulaAssetRanges } from './asset-ranges.ts';
import {
  formulaMaterialPlannedLine, legacyFormulaMaterialVoice, readFormulaMaterialVoiceObservations,
  resolveFormulaMaterialVoiceType, saveFormulaMaterialSpeechEvidence,
  type FormulaMaterialSpeechReferenceSource, type FormulaMaterialVoiceObservation,
  type FormulaMaterialVoiceType, type FormulaMaterialVoiceTypeSource,
} from './material-speech-reference.ts';
import {
  formulaBoundaryFromFacts, formulaLunaAsrReference, formulaLunaVoice, runFormulaLunaBoundary,
} from './luna-boundary-orchestration.ts';
import { formulaLunaSpeechTimestampIssue } from './luna-asr-evidence.ts';
import {
  cacheableFormulaLunaStageFact,
  hasFormulaLunaStageCache, readFormulaLunaBindingDecisions, saveFormulaLunaBindingDecision,
  saveFormulaLunaStageCache,
  type FormulaLunaBindingDecisionRecord,
} from './material-luna-boundary-store.ts';
import type { LunaBoundaryStages } from '../../media-core/luna-boundary/service.ts';
import { boundaryBindingInputMismatches } from './boundary-inputs.ts';
import {
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from '../../media-core/luna-boundary/final-method.ts';

export interface FormulaMaterialContent {
  description: string; category: string; sellingPoints: string[]; actions: string[];
  speech: 'yes' | 'no' | 'unknown';
  evidence: Array<{ field: 'description' | 'category' | 'sellingPoints' | 'actions' | 'speech'; source: 'filename' | 'material_table' | 'video_frame'; quote: string }>;
  conflicts?: Array<{ filenameQuote: string; tableQuote: string; message: string }>;
}
export const FORMULA_MATERIAL_CONTENT_FIELDS = ['description', 'category', 'sellingPoints', 'actions', 'speech'] as const;
export type FormulaMaterialContentField = typeof FORMULA_MATERIAL_CONTENT_FIELDS[number];
export interface FormulaMaterialSource {
  bindingId: string; assetId: string; contentFingerprint: string; filename: string; logicalCode: string | null;
  /** 文件名里读到的编号；与生效编号不一致时是程序可核对的结构化冲突。 */
  filenameCode: string | null;
  /** 从文件名直接读出的口播台词与全景标记；程序底稿和结构化冲突都用它。 */
  voLine: string | null; wide: boolean; wideExperience: boolean;
  table: { sessionId: string; sheet: string; row: number; cells: Record<string, string>; fields: Record<string, string>;
    /** 素材表同一行的逻辑编号；与文件名不一致时只提示，不挡自动选片。 */
    logicalCode: string } | null;
}
export interface FormulaMaterialProfile {
  id: string; revision: number; inputFingerprint: string; origin: 'ai' | 'manual';
  content: FormulaMaterialContent; provenance: Record<string, unknown>;
  /** 最近一次人工修订实际覆盖的字段；旧记录没有字段清单时整份兼容锁定。 */
  manualFields: FormulaMaterialContentField[];
}
function materialProfilePromptKey(source: FormulaMaterialSource): string {
  // 口播台词和人工画面描述只影响声音/资料，不应让已有画面观察失效。
  const visualFields = Object.fromEntries(Object.entries(source.table?.fields ?? {})
    .filter(([key]) => !/口播|台词|描述/.test(key)));
  // 文件名和路径不是素材身份（ADR-0005）：同一内容换名或换目录登记时，
  // 编号和素材表字段都没变，已有画面观察必须继续可复用。
  return createHash('sha256').update(JSON.stringify([source.logicalCode, visualFields])).digest('hex');
}

export interface FormulaMaterialNoteItem {
  automaticBoundary?: VideoEffectiveBoundary | null;
  speechTimestampIssue?: string;
  bindingId: string; sourceName: string; logicalCode: string | null; excluded: boolean; available: boolean;
  /** 兼容字段：只有类型明确为口播时才是 true；unknown 表示仍需按实际观察判断。 */
  voiceOver: boolean;
  voiceType: FormulaMaterialVoiceType;
  voiceTypeSource: FormulaMaterialVoiceTypeSource;
  voiceTypeReason: string;
  /** 计划让演员说的话；优先素材表，其次旧文件名。 */
  plannedLine: string | null;
  /** 当前编号是软件分配，还是来自旧文件名；M 编号本身不表达口播类型。 */
  automaticCode: boolean;
  /** 在本次「分析素材」的范围内：默认覆盖全部可用原片，不依赖脚本或旧编号。 */
  inScope: boolean;
  inputFingerprint: string; source: FormulaMaterialSource; profile: FormulaMaterialProfile | null; stale: boolean;
  /** 这段素材的画面分析（按内容指纹存在项目下，换批次也认得）；界面只需要有效片段和描述。 */
  analysis: FormulaMaterialAnalysisView | null;
  /** 该绑定仍缺画面分析时保留最近一次失败原因，其他素材的分析不清除此项。 */
  videoAnalysisError?: string;
  /** 当前用途；人工用途（包括明确清空）优先于 AI。 */
  folders: FormulaMaterialFolder[];
  foldersRevision: number;
  foldersOrigin: 'manual' | 'ai' | null;
  /** 最近一次归类结果；manual 表示人工用途保留，AI 没有再覆盖。 */
  classification: FormulaMaterialFolderClassificationView | null;
  /** 这次显式分析是否还需要模型：缺画面，或缺可复用/可补的归类。 */
  needsModel: boolean;
  needsVideoObservation: boolean;
  /** 口播镜头的原声结果；非口播为 null。 */
  speech: FormulaMaterialSpeechView | null;
}
export interface FormulaMaterialSpeechView {
  status: 'transcribed' | 'no_speech' | 'no_audio_stream' | 'unconfigured' | 'failed' | 'pending';
  /** 实际说的话（已去掉倒数和结尾口令）。 */
  text: string | null;
  /** 文件名里的口播台词，只用来参考和避免误剪。 */
  plannedLine: string | null;
  inUs: number | null; outUs: number | null; durationUs: number | null;
  message: string | null;
  /** 口播类型与实际识别分开显示；background speech 不能冒充对镜口播。 */
  hasAudio: boolean | null;
  voiceType: FormulaMaterialVoiceType;
  voiceTypeSource: FormulaMaterialVoiceTypeSource;
  referenceSource: FormulaMaterialSpeechReferenceSource | null;
}
export type FormulaMaterialAnalysisView = Pick<FormulaMaterialAnalysis, 'id' | 'durationUs' | 'usableInUs' | 'usableOutUs' | 'description'> & {
  sellingPoints?: string[];
  /** 动作打点：只描述动作，不再决定有效片段。 */
  action: FormulaMaterialAnalysis['analysis']['action'] | null;
  /** 02：版本化动作/状态事实列表；旧分析没有时为 null/缺省，不推定为已验证。 */
  actionEvidence?: VideoContentAnalysis['actionEvidence'] | null;
  /** 正片边界依据；旧方法结果没有。incomplete 表示边界步骤未完成。 */
  boundary: VideoEffectiveBoundary | null;
  /** 全片观察实际抽出的图片时间、数量和端点覆盖；旧分析没有。 */
  frameCoverage: VideoContentAnalysis['frameCoverage'] | null;
  /** true 表示这是旧方法留下的缓存观察：说明可读，但不能当作现行有效片段。 */
  legacy: boolean;
  /** 分析给的代表帧，封面取其中间帧。 */
  coverFrameTimesUs: number[];
  /** Persisted method family; legacy values stay historical, never Luna-complete. */
  boundaryVersion: FormulaMaterialAnalysis['boundaryVersion'];
  /** Validation issues that forced a Luna fact set to fail closed. */
  boundaryIssues: string[];
};
export type FormulaMaterialStage = 'organize' | 'video' | 'review' | 'speech' | 'classify';
export type FormulaMaterialBoundaryPhase = 'coarse' | 'start_review' | 'end_review' | 'finalize';
export interface FormulaMaterialProgressCounter {
  total: number;
  done: number;
  failed: number;
  reused?: number;
}
export interface FormulaMaterialRunProgress {
  waitingOnlyForProxy?: boolean;
  analysisInputs?: Record<string, 'preparing' | 'disabled' | 'failed' | 'ready' | 'calling'>;
  organize: { total: number; done: number; failed: number };
  video: { total: number; done: number; failed: number };
  review: { total: number; done: number; failed: number };
  boundary: {
    coarse: FormulaMaterialProgressCounter;
    startReview: FormulaMaterialProgressCounter;
    endReview: FormulaMaterialProgressCounter;
    final: FormulaMaterialProgressCounter;
  };
  speech: { total: number; done: number; failed: number; noSpeech: number; noAudio: number; unconfigured: number };
  classify: { total: number; done: number; failed: number; empty: number; unknown: number; manual: number };
}
export interface FormulaMaterialOrganizeRun {
  id: string; state: 'running' | 'completed' | 'failed' | 'cancelled'; providerName: string; model: string;
  total: number; succeeded: number; skipped: number;
  errors: Array<{ bindingId: string; stage: FormulaMaterialStage; phase?: FormulaMaterialBoundaryPhase; message: string }>;
  message: string | null;
  /** 这次运行冻结的素材选择；运行开始后不能再改。 */
  bindingIds: string[];
  progress: FormulaMaterialRunProgress;
  providers: {
    vision: { id: string; name: string; model: string } | null;
    boundary: {
      id: string; name: string; model: string; executionScope: string;
    } | null;
    speech: { configured: boolean; name: string; identity: Record<string, unknown> } | null;
  };
}
export interface FormulaMaterialNotesView {
  revision: number; items: FormulaMaterialNoteItem[]; run: FormulaMaterialOrganizeRun | null;
  /** 这次「分析素材」的范围：整批可用原片。 */
  analysisScope: FormulaAnalysisScope;
  /** 默认勾选：当前全部可用、非预览原片。 */
  defaultSelection: string[];
  /** 设置里已配置的原声识别服务；不增加第二个模型下拉框。 */
  speechService: { configured: boolean; name: string };
}
const RUN_LEASE_MS = 90_000;
const VISION_TIMEOUT_MS = 3 * 60_000;
const SPEECH_TIMEOUT_MS = 10 * 60_000;
const activeAnalyses = new WeakMap<Database.Database, Map<string, AbortController>>();

/** 退避等待也要能被停止按钮打断。 */
function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 工单 05：该素材分析运行是否由当前数据库句柄在进程内实际驱动（用于区分重启遗留的孤儿运行）。 */
export function isFormulaMaterialAnalysisRunActive(db: Database.Database, runId: string): boolean {
  return Boolean(activeAnalyses.get(db)?.has(runId));
}

/**
 * 工单 05：把当前进程/数据库句柄里没有实际执行者的「运行中」素材分析标为已停止。
 * 只更新运行状态，不删除任何已保存结果、不调用模型；下次继续分析时只补未完成项。
 */
export function settleOrphanedFormulaMaterialAnalysisRuns(db: Database.Database, projectId: string, batchId: string): number {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return 0;
  const rows = db.prepare("SELECT id FROM live_mixcut_formula_material_organize_runs WHERE collectionId=? AND state='running'")
    .all(collection.id) as Array<{ id: string }>;
  let settled = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    if (activeAnalyses.get(db)?.has(row.id)) continue;
    const result = db.prepare(`UPDATE live_mixcut_formula_material_organize_runs
      SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'`)
      .run('上次分析因应用退出中断，已保存结果保留，可继续未完成项', now, row.id);
    settled += result.changes;
  }
  return settled;
}

function emptyProgress(): FormulaMaterialRunProgress {
  const boundaryCounter = (): FormulaMaterialProgressCounter => ({ total: 0, done: 0, failed: 0, reused: 0 });
  return { organize: { total: 0, done: 0, failed: 0 }, video: { total: 0, done: 0, failed: 0 },
    review: { total: 0, done: 0, failed: 0 },
    boundary: {
      coarse: boundaryCounter(),
      startReview: boundaryCounter(),
      endReview: boundaryCounter(),
      final: boundaryCounter(),
    },
    speech: { total: 0, done: 0, failed: 0, noSpeech: 0, noAudio: 0, unconfigured: 0 },
    classify: { total: 0, done: 0, failed: 0, empty: 0, unknown: 0, manual: 0 } };
}

function parseProgress(value: string): FormulaMaterialRunProgress {
  try {
    const parsed = JSON.parse(value) as Partial<FormulaMaterialRunProgress> | null;
    const base = emptyProgress();
    return {
      analysisInputs: parsed?.analysisInputs,
      organize: { ...base.organize, ...(parsed?.organize ?? {}) },
      video: { ...base.video, ...(parsed?.video ?? {}) },
      review: { ...base.review, ...(parsed?.review ?? {}) },
      boundary: {
        coarse: { ...base.boundary.coarse, ...(parsed?.boundary?.coarse ?? {}) },
        startReview: { ...base.boundary.startReview, ...(parsed?.boundary?.startReview ?? {}) },
        endReview: { ...base.boundary.endReview, ...(parsed?.boundary?.endReview ?? {}) },
        final: { ...base.boundary.final, ...(parsed?.boundary?.final ?? {}) },
      },
      speech: { ...base.speech, ...(parsed?.speech ?? {}) },
      classify: { ...base.classify, ...(parsed?.classify ?? {}) },
    };
  } catch { return emptyProgress(); }
}

/** 先持久化使旧会话失效，其他进程及不响应中止的模型也不能发布迟到结果。 */
export function cancelFormulaMaterialAnalysis(db: Database.Database, projectId: string, batchId: string,
  input: { expectedRevision: number; runId: string }): FormulaMaterialNotesView {
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    if (notes.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '素材资料已更新，请刷新后重试');
    const collection = getFormulaCollection(db, projectId, batchId);
    const run = collection && db.prepare('SELECT id FROM live_mixcut_formula_material_organize_runs WHERE id=? AND collectionId=?')
      .get(input.runId, collection.id);
    if (!run) throw new BatchDomainError('not_found', '这次素材理解不存在');
    db.prepare("UPDATE live_mixcut_formula_material_organize_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'")
      .run('本次分析已停止，已保存结果保留，可继续未完成项', new Date().toISOString(), input.runId);
  }).immediate();
  activeAnalyses.get(db)?.get(input.runId)?.abort();
  return readFormulaMaterialNotes(db, projectId, batchId);
}

function timeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} 分钟` : `${Math.max(1, Math.round(timeoutMs / 1_000))} 秒`;
}

/**
 * 失败原因要能分辨是限流、额度还是配置问题。保留脱敏后的上游原话；
 * 业务错误已经写着可读原因，原样返回。
 */
function describeAnalysisFailure(error: unknown, timeoutMs = VISION_TIMEOUT_MS): string {
  if (error instanceof BatchDomainError) return error.message;
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `画面分析超过 ${timeoutLabel(timeoutMs)}，已跳过这一条`;
  }
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const detail = sanitizeMessage(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
  return detail ? `模型分析失败：${detail}` : '模型分析失败，请检查模型配置后重试';
}

function describeSpeechFailure(error: unknown, timeoutMs = SPEECH_TIMEOUT_MS): string {
  if (error instanceof BatchDomainError) return error.message;
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `原声识别超过 ${timeoutLabel(timeoutMs)}，已跳过这一条`;
  }
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const detail = sanitizeMessage(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
  return detail ? `原声识别失败：${detail}` : '原声识别失败，请检查服务后重试';
}

function describeClassificationFailure(error: unknown, timeoutMs = VISION_TIMEOUT_MS): string {
  if (error instanceof BatchDomainError) return error.message;
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `自动归类超过 ${timeoutLabel(timeoutMs)}，可重试`;
  }
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const detail = sanitizeMessage(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
  return detail ? `自动归类失败：${detail}` : '自动归类失败，请重试';
}


interface ProfileRow {
  id: string; bindingId: string; revision: number; inputFingerprint: string; origin: 'ai' | 'manual'; contentJson: string; provenanceJson: string;
}
interface RunRow {
  id: string; state: FormulaMaterialOrganizeRun['state']; providerId: string; providerName: string; model: string; promptVersion: string;
  inputJson: string; total: number; succeeded: number; skipped: number; errorsJson: string; message: string | null;
  progressJson: string; providersJson: string; updatedAt: string;
}

export function manualFieldsFromProvenance(origin: 'ai' | 'manual',
  provenance: Record<string, unknown>): FormulaMaterialContentField[] {
  if (Array.isArray(provenance.manualFields)) {
    const recorded = provenance.manualFields.filter((field): field is FormulaMaterialContentField =>
      typeof field === 'string' && (FORMULA_MATERIAL_CONTENT_FIELDS as readonly string[]).includes(field));
    return FORMULA_MATERIAL_CONTENT_FIELDS.filter(field => recorded.includes(field));
  }
  // 旧版本的人工 profile 没有字段清单：保持原来的整份人工保护，不能擅自解锁。
  return origin === 'manual' ? [...FORMULA_MATERIAL_CONTENT_FIELDS] : [];
}

/**
 * AI 结果按字段并入人工 profile：只保留人工真正改过的字段，其余字段和依据
 * 允许后续分析补齐。没有字段清单的旧人工 profile 会保留整份人工值。
 */
function mergeAiContentWithManual(current: FormulaMaterialContent | null,
  next: FormulaMaterialContent, manualFields: readonly FormulaMaterialContentField[]): FormulaMaterialContent {
  const locked = new Set(manualFields);
  if (!current || !locked.size) return next;
  const content = { ...next };
  const evidence: FormulaMaterialContent['evidence'] = [];
  const addEvidence = (item: FormulaMaterialContent['evidence'][number]) => {
    if (evidence.length >= 24 || evidence.some(existing =>
      existing.field === item.field && existing.source === item.source && existing.quote === item.quote)) return;
    evidence.push(item);
  };
  for (const field of FORMULA_MATERIAL_CONTENT_FIELDS) {
    if (!locked.has(field)) continue;
    if (field === 'description') content.description = current.description;
    else if (field === 'category') content.category = current.category;
    else if (field === 'sellingPoints') content.sellingPoints = [...current.sellingPoints];
    else if (field === 'actions') content.actions = [...current.actions];
    else content.speech = current.speech;
    for (const evidenceItem of current.evidence.filter(item => item.field === field)) addEvidence(evidenceItem);
  }
  for (const evidenceItem of next.evidence.filter(item => !locked.has(item.field))) addEvidence(evidenceItem);
  content.evidence = evidence;
  content.conflicts = next.conflicts ?? current.conflicts ?? [];
  return content;
}

export function readFormulaMaterialNotes(db: Database.Database, projectId: string, batchId: string): FormulaMaterialNotesView {
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const inputs = readFormulaInputs(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  const scope = readFormulaAnalysisScope();
  const runRow = collection ? db.prepare('SELECT * FROM live_mixcut_formula_material_organize_runs WHERE collectionId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1')
    .get(collection.id) as RunRow | undefined : undefined;
  const run: FormulaMaterialOrganizeRun | null = runRow ? runFromRow(runRow) : null;
  if (run?.state === 'running' && Date.now() - Date.parse(runRow!.updatedAt) > RUN_LEASE_MS) {
    run.state = 'failed'; run.message = '上次分析已超时或中断，可继续分析未完成项';
  }
  const profiles = collection ? db.prepare('SELECT * FROM live_mixcut_formula_material_profiles WHERE collectionId=? ORDER BY revision DESC').all(collection.id) as ProfileRow[] : [];
  const analyses = listFormulaMaterialAnalyses(db, projectId);
  const sellingPointReadiness = collection ? readSellingPointVisionReadiness(db, projectId) : null;
  const targetedVisionContext = sellingPointReadiness?.state === 'targeted' ? sellingPointReadiness.context : null;
  // 旧缓存没有提示词身份。同一原片登记过多个来源时，不能确定旧回答属于哪个编号。
  const hasLegacyObservations = [...analyses.values()].some(entry => !entry.profilePromptKey && !entry.profileVariants);
  const legacyAliases = new Set(hasLegacyObservations ? (db.prepare(`SELECT b.assetId FROM live_mixcut_formula_asset_bindings b
    JOIN live_mixcut_assets a ON a.id=b.assetId WHERE a.projectId=? GROUP BY b.assetId HAVING count(*)>1`)
    .all(projectId) as { assetId: string }[]).map(row => row.assetId) : []);
  const bindingDecisions = collection
    ? readFormulaLunaBindingDecisions(db, collection.id, index.bindings.map(binding => binding.id))
    : new Map<string, FormulaLunaBindingDecisionRecord>();
  const assetRanges = collection ? readFormulaAssetRanges(db, projectId, batchId) : null;
  const durations = listFormulaAssetDurations(db, projectId);
  // 旧方法的分析仍保留说明和缓存观察，但有效片段必须按现行边界方法补齐。
  const allAnalyses = listAllFormulaMaterialAnalyses(db, projectId);
  const assetIds = [...new Set(index.bindings.map(binding => binding.assetId))];
  const folderAssignments = collection
    ? readFormulaMaterialFolderAssignments(db, collection.id, assetIds)
    : new Map();
  const folderClassifications = collection
    ? readFormulaMaterialFolderClassifications(db, collection.id, assetIds)
    : new Map();
  const speechService = captureFormulaSpeechService();
  const speechCaches = speechService.configured
    ? listFormulaSourceSpeechCaches(db, projectId, JSON.stringify(speechService.identity))
    : new Map<string, FormulaSourceSpeechCache>();
  const boundaryCaches = listFormulaBoundarySpeechCaches(db, projectId,
    speechService.configured ? JSON.stringify(speechService.identity) : undefined);
  const current = new Map<string, FormulaMaterialProfile>();
  const firstRecordedInput = new Map<string, string>();
  for (const row of profiles) {
    // 按修订倒序读取。重试写入的新底稿不能让旧观察重新匹配已变更的输入。
    if (hasLegacyObservations) firstRecordedInput.set(row.bindingId, row.inputFingerprint);
    if (!current.has(row.bindingId)) {
      const provenance = JSON.parse(row.provenanceJson) as Record<string, unknown>;
      current.set(row.bindingId, { id: row.id, revision: row.revision,
        inputFingerprint: row.inputFingerprint, origin: row.origin, content: JSON.parse(row.contentJson), provenance,
        manualFields: manualFieldsFromProvenance(row.origin, provenance) });
    }
  }
  const definitions = new Map((inputs.materials?.rows ?? []).flatMap(row => 'logicalCode' in row ? [[row.logicalCode, row] as const] : []));
  const detailAssignments = collection
    ? readFormulaMaterialDetailAssignments(db, collection.id, index.bindings.map(binding => binding.assetId))
    : new Map();
  const voiceObservations = collection
    ? readFormulaMaterialVoiceObservations(db, collection.id, assetIds)
    : new Map<string, FormulaMaterialVoiceObservation>();
  const items: FormulaMaterialNoteItem[] = index.bindings.map(binding => {
    const definition = binding.logicalCode ? definitions.get(binding.logicalCode) : undefined;
    // 只提供内容判断需要的字段；原表中的盘符路径、下载链接等不发给模型。
    const fields = definition ? Object.fromEntries(Object.entries(definition.fields).filter(([key]) =>
      /描述|台词|动作|卖点|花字|类别|场景|分类|用途|口播|景别|运镜|平台|全景/.test(key) && !/路径|链接|文件/.test(key))) : {};
    const source: FormulaMaterialSource = { bindingId: binding.id, assetId: binding.assetId, contentFingerprint: binding.contentFingerprint,
      filename: binding.sourceName, logicalCode: binding.logicalCode,
      filenameCode: parseMaterialFilename(binding.sourceName).logicalCode,
      voLine: binding.voLine, wide: binding.wide, wideExperience: binding.wideExperience,
      table: definition ? { sessionId: inputs.materials!.sessionId, sheet: definition.source.sheet, row: definition.source.row,
        cells: Object.fromEntries(Object.keys(fields).map(key => [key, definition.source.cells[key]])), fields,
        logicalCode: definition.logicalCode } : null };
    const inputFingerprint = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    const profile = current.get(binding.id) ?? null;
    const storedAnalysis = analyses.get(binding.contentFingerprint) ?? null;
    const legacyInput = firstRecordedInput.get(binding.id);
    const profileObservation = materialProfileObservation(storedAnalysis ?? undefined, materialProfilePromptKey(source),
      !legacyAliases.has(binding.assetId) && (!legacyInput || legacyInput === inputFingerprint));
    const missingTargetedEvidence = Boolean(targetedVisionContext && storedAnalysis
      && !hasSellingPointEvidenceForContext(storedAnalysis.analysis.sellingPointEvidence, targetedVisionContext));
    const observation = storedAnalysis ?? allAnalyses.get(binding.contentFingerprint);
    const folderAssignment = folderAssignments.get(binding.assetId);
    const folderClassification = folderClassifications.get(binding.assetId);
    const plannedLine = formulaMaterialPlannedLine(binding.voLine, fields);
    const boundaryCache = boundaryCaches.get(binding.contentFingerprint);
    const durationUs = durations.get(binding.assetId) ?? observation?.durationUs ?? boundaryCache?.mediaDurationUs ?? 0;
    // Only current observations supply their own range. Binding decisions have an independent version.
    let automaticBoundary = storedAnalysis?.analysis.boundary ?? null;
    let boundaryVersion = observation?.boundaryVersion ?? null;
    let boundaryIssues = observation?.boundaryIssues ?? [];
    const legacyVoice = legacyFormulaMaterialVoice({
      detectedCode: binding.detectedCode,
      plannedLine,
      fields,
    });
    const resolvedVoice = resolveFormulaMaterialVoiceType({
      manual: detailAssignments.get(binding.assetId)?.voiceOver,
      legacy: legacyVoice,
      observed: voiceObservations.get(binding.assetId),
    });
    const voiceOver = resolvedVoice.status === 'yes';
    const manualRange = assetRanges?.items.find(candidate => candidate.assetId === binding.assetId)?.saved;
    const validManualRange = Boolean(manualRange
      && manualRange.contentFingerprint === binding.contentFingerprint
      && manualRange.ranges.length === 1);
    const bindingDecision = bindingDecisions.get(binding.id);
    if (bindingDecision
      && bindingDecision.contentFingerprint === binding.contentFingerprint
      && bindingDecision.inputFingerprint === inputFingerprint) {
      const facts = bindingDecision.facts;
      const expectedSpeechType = resolvedVoice.status === 'yes' ? 'speech'
        : resolvedVoice.status === 'no' ? 'non_speech' : 'unknown';
      const expectedSpeechSource = formulaLunaVoice(resolvedVoice.status, resolvedVoice.source).source;
      const asrReference = formulaLunaAsrReference(boundaryCache);
      const methodIssue = lunaFinalMethodIssue(facts.cacheIdentity.method);
      const staleReasons = [
        ...(methodIssue ? [methodIssue] : []),
        ...boundaryBindingInputMismatches(facts, {
        speechType: expectedSpeechType,
        speechTypeSource: expectedSpeechSource,
        plannedLine,
        asrReference,
        manualRangeRevision: validManualRange ? manualRange!.revision : null,
        }),
      ];
      const effectiveFacts = staleReasons.length ? {
        ...facts,
        status: 'needs_evidence' as const,
        renderRangeUs: null,
        pendingReasons: [...facts.pendingReasons, ...staleReasons],
      } : facts;
      automaticBoundary = formulaBoundaryFromFacts(effectiveFacts);
      boundaryVersion = 'luna_boundary_facts';
      boundaryIssues = [
        ...(methodIssue ? [methodIssue] : []),
        ...readAutomaticVideoBoundaryFacts({ automaticFacts: facts }).issues,
      ];
    }
    const lunaFacts = automaticBoundary?.automaticFacts;
    // 只有当前用途词表产生的 folders 才能在本地直接归类；旧词表要重新判断。
    const analysisHasFolders = Boolean(storedAnalysis && storedAnalysis.analysis.foldersMethod === FORMULA_MATERIAL_FOLDER_METHOD
      && Object.prototype.hasOwnProperty.call(storedAnalysis.analysis, 'folders'));
    const classificationTerminal = folderClassification
      && ['assigned', 'empty', 'unknown'].includes(folderClassification.status)
      && folderClassification.method === FORMULA_MATERIAL_FOLDER_METHOD;
    // New Luna facts are required unless a valid manual range or a terminal
    // needs_manual result already resolves this binding.
    const boundaryTerminal = validManualRange
      || lunaFacts?.status === 'complete' && isCurrentLunaFinalMethod(lunaFacts.cacheIdentity.method)
      || lunaFacts?.status === 'needs_manual'
      || lunaFacts?.status === 'needs_evidence' && lunaFacts.route === 'unknown';
    const boundaryNeedsModel = !boundaryTerminal && resolvedVoice.status !== 'yes';
    const needsModel = !profileObservation
      || Boolean(!folderAssignment || folderAssignment.origin !== 'manual')
      && !classificationTerminal
      && (!analysisHasFolders || folderClassification?.status === 'invalid' || folderClassification?.status === 'failed')
      || boundaryNeedsModel || missingTargetedEvidence;
    const classification: FormulaMaterialFolderClassificationView | null = folderAssignment?.origin === 'manual'
      ? {
        status: 'manual',
        folders: folderAssignment.folders,
        rejected: [],
        reason: '人工用途优先，AI 不再覆盖',
        method: folderClassification?.method ?? FORMULA_MATERIAL_FOLDER_METHOD,
        source: folderClassification?.source ?? 'vision',
        analysisId: folderClassification?.analysisId ?? storedAnalysis?.id ?? null,
        provider: folderClassification?.provider ?? null,
        updatedAt: folderAssignment.updatedAt ?? folderClassification?.updatedAt ?? '',
      }
      : folderClassification ?? null;
    return { bindingId: binding.id, sourceName: binding.sourceName, logicalCode: binding.logicalCode,
      excluded: Boolean(binding.excludedReason), available: binding.available,
      voiceOver,
      inScope: inFormulaAnalysisScope(), automaticBoundary,
      speechTimestampIssue: formulaLunaSpeechTimestampIssue(lunaFacts, boundaryCache) ?? undefined,
      inputFingerprint, source, profile,
      stale: Boolean(profile && profile.inputFingerprint !== inputFingerprint),
      analysis: observation ? { id: observation.id, durationUs,
        usableInUs: automaticBoundary ? automaticBoundary.startUs ?? 0 : storedAnalysis?.usableInUs ?? 0,
        usableOutUs: automaticBoundary ? automaticBoundary.endUs ?? 0 : storedAnalysis?.usableOutUs ?? 0,
        description: storedAnalysis ? profileObservation?.description ?? '' : observation.description,
        sellingPoints: profileObservation?.analysis.sellingPoints,
        action: (storedAnalysis ? profileObservation?.analysis.action : observation.analysis.action) ?? null,
        // 02：版本化证据按内容指纹共享，不因换绑定/人工字段失效，也不依赖旧 profile 的提示词身份。
        actionEvidence: (storedAnalysis?.analysis.actionEvidence ?? observation?.analysis.actionEvidence) ?? null,
        boundary: automaticBoundary, boundaryVersion, boundaryIssues,
        frameCoverage: storedAnalysis?.analysis.frameCoverage ?? null,
        legacy: !storedAnalysis, coverFrameTimesUs: observation.analysis.coverFrameTimesUs ?? [] } : null,
      folders: folderAssignment?.folders ?? [],
      foldersRevision: folderAssignment?.revision ?? 0,
      foldersOrigin: folderAssignment?.origin ?? null,
      classification,
      needsModel, needsVideoObservation: !profileObservation || missingTargetedEvidence,
      voiceType: resolvedVoice.status,
      voiceTypeSource: resolvedVoice.source,
      voiceTypeReason: resolvedVoice.reason,
      plannedLine,
      automaticCode: binding.detectedCode === null && /^M\d+$/i.test(binding.logicalCode ?? ''),
      speech: materialSpeechView(binding.id, plannedLine, speechService,
        speechCaches.get(binding.contentFingerprint), run?.errors ?? [], {
          status: resolvedVoice.status, source: resolvedVoice.source, reason: resolvedVoice.reason,
        }),
    };
  });
  // 单条补分析后最近一次运行只覆盖该条。按本批次绑定回读失败记录，已有画面结果的直接跳过。
  if (collection && run) {
    const missing = new Map(items.filter(item => !item.analysis && !item.excluded && item.available)
      .map(item => [item.bindingId, item]));
    if (missing.size) {
      const failures = db.prepare(`SELECT errorsJson FROM live_mixcut_formula_material_organize_runs
        WHERE collectionId=? AND errorsJson <> '[]' ORDER BY startedAt DESC, rowid DESC`);
      for (const row of failures.iterate(collection.id) as Iterable<{ errorsJson: string }>) {
        for (const error of parseRunErrors(row.errorsJson)) {
          if (error.stage !== 'video') continue;
          const item = missing.get(error.bindingId);
          if (!item) continue;
          item.videoAnalysisError = error.message || '画面分析未完成，请重新分析';
          missing.delete(error.bindingId);
        }
        if (!missing.size) break;
      }
    }
  }
  return { revision: index.revision, run, analysisScope: scope, items,
    defaultSelection: items.filter(item => item.inScope && item.available && !item.excluded).map(item => item.bindingId),
    speechService: { configured: speechService.configured, name: formulaSpeechServiceLabel(speechService) } };
}

function materialSpeechView(bindingId: string, plannedLine: string | null, service: FormulaSpeechService,
  entry: FormulaSourceSpeechCache | undefined, errors: FormulaMaterialOrganizeRun['errors'],
  voice: { status: FormulaMaterialVoiceType; source: FormulaMaterialVoiceTypeSource; reason: string },
): FormulaMaterialSpeechView | null {
  const error = errors.find(item => item.stage === 'speech' && item.bindingId === bindingId);
  // An explicit non-voice correction is a routing fact, not a request to show
  // the material as spoken content. Keep legacy/background sound inspection
  // visible for compatibility, but honor the manual decision.
  if (voice.status === 'no' && voice.source === 'manual') return null;
  // 旧资料已明确为非口播且没有实际原声时，不显示第二个空原声区；
  // 原始素材的类型未知仍明确显示「待判断」，不能把空状态误当成非口播。
  if (voice.status === 'no' && !entry && !error) return null;
  const range = entry?.status === 'transcribed' ? formulaSpeechCacheRange(entry, plannedLine) : null;
  const referenceSource: FormulaMaterialSpeechReferenceSource | null = range && voice.status !== 'no'
    ? plannedLine ? 'planned_line' : 'source_speech' : null;
  const base = { text: null, plannedLine, inUs: null, outUs: null, durationUs: entry?.mediaDurationUs ?? null,
    hasAudio: entry ? entry.status !== 'no_audio_stream' : null,
    voiceType: voice.status, voiceTypeSource: voice.source, referenceSource };
  if (!service.configured) return { ...base, status: 'unconfigured', message: '未配置原声识别，无法确认现场口令' };
  if (entry) {
    if (entry.status === 'no_speech') return { ...base, status: 'no_speech', message: '未检测到人声' };
    if (entry.status === 'no_audio_stream') return { ...base, status: 'no_audio_stream', message: '没有音轨' };
    if (range) return { ...base, status: 'transcribed', text: range.text, inUs: range.inUs, outUs: range.outUs, message: null };
    return { ...base, status: 'no_speech', message: '未检测到人声' };
  }
  return { ...base, status: error ? 'failed' : 'pending', message: error?.message ?? null };
}

function parseRunErrors(errorsJson: string): FormulaMaterialOrganizeRun['errors'] {
  try {
    const parsed = JSON.parse(errorsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(item => ({ bindingId: String(item?.bindingId ?? ''),
      stage: ['organize', 'video', 'review', 'speech', 'classify'].includes(item?.stage) ? item.stage : 'video',
      ...(typeof item?.phase === 'string'
        && ['coarse', 'start_review', 'end_review', 'finalize'].includes(item.phase) ? { phase: item.phase } : {}),
      message: String(item?.message ?? '') }));
  } catch { return []; }
}

function runFromRow(row: RunRow): FormulaMaterialOrganizeRun {
  const errors = parseRunErrors(row.errorsJson);
  let bindingIds: string[] = [];
  let providers: FormulaMaterialOrganizeRun['providers'] = { vision: null, boundary: null, speech: null };
  try {
    const input = JSON.parse(row.inputJson);
    if (Array.isArray(input)) bindingIds = input.flatMap(item => typeof item?.bindingId === 'string' ? [item.bindingId] : []);
    else if (Array.isArray(input?.bindingIds)) bindingIds = input.bindingIds.filter((id: unknown) => typeof id === 'string');
  } catch { bindingIds = []; }
  try {
    const parsed = JSON.parse(row.providersJson);
    if (parsed?.vision && typeof parsed.vision.id === 'string') providers = { ...providers, vision: parsed.vision };
    if (parsed?.boundary && typeof parsed.boundary.id === 'string') providers = { ...providers, boundary: parsed.boundary };
    if (parsed?.speech && typeof parsed.speech.name === 'string') providers = { ...providers, speech: parsed.speech };
  } catch { providers = { vision: null, boundary: null, speech: null }; }
  const progress = parseProgress(row.progressJson);
  if (!progress.organize.total && row.total) progress.organize = { total: row.total, done: row.succeeded, failed: errors.filter(item => item.stage === 'organize').length };
  return { id: row.id, state: row.state, providerName: row.providerName, model: row.model,
    total: row.total, succeeded: row.succeeded, skipped: row.skipped, errors, message: row.message,
    bindingIds, progress, providers };
}

export interface FormulaMaterialProgressView {
  revision: number;
  run: {
    id: string; state: FormulaMaterialOrganizeRun['state']; total: number; succeeded: number; skipped: number;
    progress: FormulaMaterialRunProgress; errors: FormulaMaterialOrganizeRun['errors'];
    message: string | null; updatedAt: string;
    /** 当前这个供应商的在线调用并发额度（自适应结果）；验收和列表展示用。 */
    concurrency: number;
  } | null;
}

/** 运行中轮询只读这条轻量进度：计数、失败摘要和状态，不重读素材、说明和画面分析。 */
export function readFormulaMaterialProgress(db: Database.Database, projectId: string, batchId: string): FormulaMaterialProgressView {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return { revision: 0, run: null };
  const row = db.prepare('SELECT * FROM live_mixcut_formula_material_organize_runs WHERE collectionId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1')
    .get(collection.id) as RunRow | undefined;
  if (!row) return { revision: collection.revision, run: null };
  const run = runFromRow(row);
  if (run.state === 'running' && Date.now() - Date.parse(row.updatedAt) > RUN_LEASE_MS) {
    run.state = 'failed'; run.message = '上次分析已超时或中断，可继续分析未完成项';
  }
  const speechEndpoint = run.providers.speech?.identity?.endpointHash;
  const providerKey = row.providerId || run.providers.boundary?.id
    || (run.providers.speech?.configured && typeof speechEndpoint === 'string' ? speechAnalysisProviderKey(speechEndpoint) : '');
  return { revision: collection.revision, run: { id: run.id, state: run.state, total: run.total, succeeded: run.succeeded,
    skipped: run.skipped, progress: run.progress, errors: run.errors, message: run.message, updatedAt: row.updatedAt,
    concurrency: currentAnalysisConcurrency(providerKey) } };
}

interface CommitEntry {
  bindingId: string; inputFingerprint: string; expectedProfileId: string | null;
  content: FormulaMaterialContent; provenance: Record<string, unknown>;
}

/**
 * 选好素材与画面模型、显式开始后才调用。第一步由程序本地整理文件名和素材表，
 * 不调模型；第二步对缺画面（包括口播）或只有旧观察缓存、需补归类的素材调用模型，
 * 结果与底稿按字段合并。
 */
export async function organizeFormulaMaterialNotes(db: Database.Database, projectId: string, batchId: string,
  input: { expectedRevision: number; signal?: AbortSignal; bindingIds?: string[]; rateLimitDelaysMs?: number[];
    /** 只给测试和显式配置用：覆盖自适应并发的起始/上限/恢复窗口。 */
    analysisConcurrency?: Partial<AnalysisConcurrencyConfig>;
    visionTimeoutMs?: number; speechTimeoutMs?: number; boundaryTimeoutMs?: number;
    dynamicGrid?: boolean;
    /** opt-in：向视觉分析额外请求版本化动作/状态事实列表。 */
    actionEvidence?: boolean;
    reviewBoundaryOnly?: boolean;
    /** Route opts into the Luna two-stage decision inside this same explicit run. */
    lunaBoundary?: { stages: LunaBoundaryStages | null } },
  model: VideoContentModel | null,
): Promise<FormulaMaterialNotesView> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续分析');
  input.signal?.throwIfAborted();
  if (input.bindingIds !== undefined && (!Array.isArray(input.bindingIds)
    || input.bindingIds.some(id => typeof id !== 'string') || new Set(input.bindingIds).size !== input.bindingIds.length)) {
    throw new BatchDomainError('invalid_input', '素材选择格式无效');
  }
  const promptVersion = 'formula-material-combined/4';
  const started = db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const view = readFormulaMaterialNotes(db, projectId, batchId);
    if (view.revision !== input.expectedRevision) throw new BatchDomainError('conflict', '素材资料已更新，请刷新后重试');
    if (view.run?.state === 'running') throw new BatchDomainError('conflict', '此批次正在分析素材，请等待完成');
    const collection = getFormulaCollection(db, projectId, batchId);
    const selectable = new Map(view.items.filter(item => !item.excluded && item.available).map(item => [item.bindingId, item]));
    const requested = input.bindingIds ?? view.defaultSelection;
    if (!requested.length) throw new BatchDomainError('invalid_input', '请先导入可用的正式视频');
    for (const bindingId of requested) {
      if (!selectable.has(bindingId)) throw new BatchDomainError('invalid_input', '选中的素材已不可用或不存在，请刷新后重新选择');
    }
    const candidates = requested.map(bindingId => selectable.get(bindingId)!);
    if (input.reviewBoundaryOnly && (!input.lunaBoundary?.stages || candidates.length !== 1 || candidates[0].needsVideoObservation)) {
      throw new BatchDomainError('invalid_input', '只可复核一条已有画面分析的素材，请先确认模型和素材');
    }
    if (!collection) throw new BatchDomainError('invalid_input', '请先导入可用的正式视频');
    const analyses = listFormulaMaterialAnalyses(db, projectId);
    const sellingPointReadiness = readSellingPointVisionReadiness(db, projectId);
    const targetedContext = sellingPointReadiness.state === 'targeted' ? sellingPointReadiness.context : null;
    const targetedRequest: SellingPointVisionRequest | null = targetedContext && model
      ? sellingPointVisionRequest(targetedContext, model) : null;
    const bindingDecisions = readFormulaLunaBindingDecisions(db, collection.id,
      candidates.map(item => item.bindingId));
    const assetRanges = readFormulaAssetRanges(db, projectId, batchId);
    const candidateAssetIds = [...new Set(candidates.map(item => item.source.assetId))];
    const folderAssignments = readFormulaMaterialFolderAssignments(db, collection.id, candidateAssetIds);
    const folderClassifications = readFormulaMaterialFolderClassifications(db, collection.id, candidateAssetIds);
    // 只补缺失的画面观察；已就绪卖点库但缺当前库版本/模型/配置定向证据的也要重取一次。
    const targetedRefreshIds = new Set<string>();
    if (targetedContext) {
      for (const item of candidates) {
        if (item.needsVideoObservation) continue;
        const row = analyses.get(item.source.contentFingerprint);
        const matched = targetedRequest && row
          ? hasSellingPointEvidenceForRequest(row.analysis.sellingPointEvidence, targetedRequest) : false;
        if (!matched) targetedRefreshIds.add(item.bindingId);
      }
    }
    const pendingVideo = candidates.filter(item => item.needsVideoObservation || targetedRefreshIds.has(item.bindingId));
    // 归类缺口：没有人工用途、也没有当前词表版本的完成归类；旧版本要按已有观察重判。
    const pendingClassification = input.reviewBoundaryOnly ? [] : candidates.filter(item => {
      const assignment = folderAssignments.get(item.source.assetId);
      if (assignment?.origin === 'manual') return false;
      const record = folderClassifications.get(item.source.assetId);
      if (record && ['assigned', 'empty', 'unknown'].includes(record.status)
        && record.method === FORMULA_MATERIAL_FOLDER_METHOD) return false;
      const analysis = analyses.get(item.source.contentFingerprint);
      const hasCachedFolders = Boolean(analysis
        && analysis.analysis.foldersMethod === FORMULA_MATERIAL_FOLDER_METHOD
        && Object.prototype.hasOwnProperty.call(analysis.analysis, 'folders'));
      // 当前词表的新分析本身带用途且从未归类过：第一步可本地落库，不需要额外模型。
      return !(analysis && !record && hasCachedFolders);
    });
    const needsClassifier = pendingClassification.some(item => !item.needsVideoObservation);
    // 工单 03：代理就绪但卖点库尚未就绪时不抢跑、不发起任何模型调用（也不占用额度）。
    if (sellingPointReadiness.state === 'waiting' && (pendingVideo.length > 0 || needsClassifier)) {
      throw new BatchDomainError('conflict', sellingPointReadiness.reason);
    }
    // 非口播也可能录到画外拍摄口令。复用同服务缓存；无音轨不调用识别服务。
    const speechService = captureFormulaSpeechService();
    const speechIdentityJson = JSON.stringify(speechService.identity);
    const speechCaches = speechService.configured
      ? listFormulaSourceSpeechCaches(db, projectId, speechIdentityJson) : new Map<string, FormulaSourceSpeechCache>();
    const speechCandidates = input.reviewBoundaryOnly ? [] : candidates;
    const pendingSpeech = speechService.configured
      ? speechCandidates.filter(item => !speechCaches.has(item.source.contentFingerprint)) : [];
    if (!model && pendingVideo.length) {
      throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
    }
    if (model && needsClassifier && !model.classify) {
      throw new BatchDomainError('invalid_input', '所选模型不支持按已有观察补归类，请换一个支持画面理解的模型');
    }
    const visionModel = (pendingVideo.length || needsClassifier) ? model : null;
    if (visionModel) {
      const active = db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_material_organize_runs
        WHERE state='running' AND providerId=? AND updatedAt>?
          AND json_extract(progressJson, '$.waitingOnlyForProxy') IS NOT 1`)
        .get(visionModel.id, new Date(Date.now() - RUN_LEASE_MS).toISOString()) as { count: number };
      if (active.count >= 2) throw new BatchDomainError('conflict', '此模型已有两批素材在分析，请稍后重试');
    }
    const progress = emptyProgress();
    progress.organize.total = input.reviewBoundaryOnly ? 0 : candidates.length;
    progress.video.total = pendingVideo.length;
    progress.classify.total = input.reviewBoundaryOnly ? 0 : candidates.length;
    progress.speech.total = pendingSpeech.length;
    progress.speech.unconfigured = speechService.configured ? 0 : speechCandidates.length;
    const providers = {
      vision: visionModel ? { id: visionModel.id, name: visionModel.name, model: visionModel.model } : null,
      boundary: input.lunaBoundary?.stages ? {
        id: input.lunaBoundary.stages.provider.id,
        name: input.lunaBoundary.stages.provider.name,
        model: input.lunaBoundary.stages.provider.model,
        executionScope: input.lunaBoundary.stages.provider.executionScope,
      } : null,
      speech: { configured: speechService.configured, name: formulaSpeechServiceLabel(speechService), identity: speechService.identity as Record<string, unknown> },
    };
    const id = randomUUID();
    const now = new Date().toISOString();
    const frozenInputs = candidates.map(item => ({
      bindingId: item.bindingId,
      assetId: item.source.assetId,
      contentFingerprint: item.source.contentFingerprint,
      inputFingerprint: item.inputFingerprint,
    }));
    db.prepare(`INSERT INTO live_mixcut_formula_material_organize_runs
      (id,collectionId,providerId,providerName,model,promptVersion,inputJson,state,total,skipped,progressJson,providersJson,startedAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,'running',?,?,?,?,?,?)`).run(id, collection.id, visionModel?.id ?? '', visionModel?.name ?? '', visionModel?.model ?? '', promptVersion,
      JSON.stringify({ inputRevision: collection.revision, bindingIds: frozenInputs.map(item => item.bindingId),
        inputs: frozenInputs, vision: providers.vision, speech: providers.speech,
        ...(input.dynamicGrid ? { dynamicGrid: true } : {}), ...(input.reviewBoundaryOnly ? { reviewBoundaryOnly: true } : {}) }),
      candidates.length, candidates.length - pendingVideo.length, JSON.stringify(progress), JSON.stringify(providers), now, now);
    return { id, collectionId: collection.id, collectionRevision: collection.revision,
      candidates, pendingVideo, pendingClassification, pendingSpeech,
      analyses, folderAssignments, folderClassifications, speechService, visionModel,
      speechIdentityJson, speechCaches, progress, bindingDecisions, assetRanges,
      targetedContext, targetedRequest, targetedRefreshIds,
      skipped: candidates.length - pendingVideo.length };
  }).immediate();
  const controller = new AbortController();
  const controllers = activeAnalyses.get(db) ?? new Map<string, AbortController>();
  activeAnalyses.set(db, controllers);
  controllers.set(started.id, controller);
  processLifecycle.requestControllers.add(controller);
  const signal = AbortSignal.any([controller.signal, ...(input.signal ? [input.signal] : [])]);
  const errors: FormulaMaterialOrganizeRun['errors'] = [];
  const done = new Set<string>();
  const preparationFailures = new Set<string>();
  function markPreparationFailed(bindingId: string): void {
    preparationFailures.add(bindingId);
    done.delete(bindingId);
  }
  function markPreparationDone(bindingId: string): void {
    if (!preparationFailures.has(bindingId)) done.add(bindingId);
  }
  const classificationCounted = new Set<string>();
  const supersededItems = new Set<string>();
  let currentInputRevision = started.collectionRevision;
  let currentInputFingerprints = new Map(started.candidates.map(item => [item.bindingId, item.inputFingerprint]));
  let skipped = started.skipped;
  const evidenceAnalyses = new Map(started.analyses);
  const evidenceSpeechCaches = new Map(started.speechCaches);
  const boundarySpeechCaches = listFormulaBoundarySpeechCaches(db, projectId,
    started.speechService.configured ? started.speechIdentityJson : undefined);
  // 同一素材多个旧来源时，选资料最完整的一个作为计划台词与兼容编号口径。
  const canonicalCandidateByAsset = new Map<string, FormulaMaterialNoteItem>();
  const candidateRank = (item: FormulaMaterialNoteItem): number => {
    if (item.source.table && formulaMaterialPlannedLine(null, item.source.table.fields)) return 4;
    if (item.plannedLine) return 3;
    if (isVoiceOver(item.source.filenameCode ?? '')) return 2;
    if (item.source.table) return 1;
    return 0;
  };
  for (const item of started.candidates) {
    const current = canonicalCandidateByAsset.get(item.source.assetId);
    if (!current || candidateRank(item) > candidateRank(current)) {
      canonicalCandidateByAsset.set(item.source.assetId, item);
    }
  }
  function refreshCurrentInputFingerprints(): void {
    const collection = getFormulaCollection(db, projectId, batchId);
    if (!collection || collection.revision === currentInputRevision) return;
    // 资料集合版本变化时重读输入；用途或归类也会推进版本，但内容指纹没变时不会误判为过期。
    const latest = readFormulaMaterialNotes(db, projectId, batchId);
    currentInputFingerprints = new Map(latest.items.map(item => [item.bindingId, item.inputFingerprint]));
    currentInputRevision = collection.revision;
  }
  function inputIsCurrent(item: FormulaMaterialNoteItem): boolean {
    refreshCurrentInputFingerprints();
    return currentInputFingerprints.get(item.bindingId) === item.inputFingerprint;
  }
  function markSuperseded(item: FormulaMaterialNoteItem): void {
    if (supersededItems.has(item.bindingId)) return;
    supersededItems.add(item.bindingId);
    skipped += 1;
  }
  function assertRunActive() {
    assertFormulaBatch(db, projectId, batchId, true);
    const row = db.prepare('SELECT state,updatedAt FROM live_mixcut_formula_material_organize_runs WHERE id=?').get(started.id) as { state: string; updatedAt: string };
    if (row.state !== 'running' || Date.now() - Date.parse(row.updatedAt) > RUN_LEASE_MS) throw new BatchDomainError('conflict', '这次分析已失效，请刷新后继续未完成项');
  }
  function assertInputCurrent(item: FormulaMaterialNoteItem): void {
    assertRunActive();
    if (!inputIsCurrent(item)) throw new BatchDomainError('conflict', '素材输入已变更，本次结果已丢弃');
  }
  /**
   * 类型观察和统一原声引用按素材身份独立保存。每完成一次画面或原声就刷新一次，
   * 这样停止、重试和迟到响应都不依赖整轮结束后的大提交。
   */
  function finalizeAssetEvidence(assetId: string): void {
    if (signal.aborted) return;
    const item = canonicalCandidateByAsset.get(assetId);
    if (!item || !inputIsCurrent(item)) return;
    const analysis = evidenceAnalyses.get(item.source.contentFingerprint);
    const cache = evidenceSpeechCaches.get(item.source.contentFingerprint) ?? null;
    // 没有新画面、也没有音轨结论时不凭空写「待分析」；旧的非口播兼容资料不能被空结果冲掉。
    if (!analysis && !cache) return;
    const plannedLine = item.plannedLine;
    const legacy = legacyFormulaMaterialVoice({
      detectedCode: item.source.filenameCode,
      plannedLine,
      fields: item.source.table?.fields,
    });
    const visual = analysis?.analysis.speechObservation;
    const visualStatus = visual?.onCamera ?? 'unknown';
    let status: FormulaMaterialVoiceType;
    let source: 'planned_line' | 'legacy_code' | 'vision' | 'audio' | 'vision_audio';
    let reason: string;
    if (legacy.status === 'yes') {
      status = 'yes';
      source = legacy.source;
      reason = legacy.reason;
    } else if (visualStatus === 'yes') {
      status = 'yes';
      source = cache ? 'vision_audio' : 'vision';
      reason = visual?.reason || '画面中人物明确对镜头说话';
    } else if (visualStatus === 'no') {
      status = 'no';
      source = cache ? 'vision_audio' : 'vision';
      reason = visual?.reason || '画面没有对镜说话；背景人声不视为口播';
    } else if (cache?.status === 'no_audio_stream') {
      status = 'no';
      source = analysis ? 'vision_audio' : 'audio';
      reason = '原片没有音轨且画面未见对镜说话，按非口播镜头处理';
    } else if (cache?.status === 'no_speech') {
      status = 'no';
      source = analysis ? 'vision_audio' : 'audio';
      reason = '原片未检测到人声且画面未见对镜说话，按非口播镜头处理';
    } else if (cache?.status === 'transcribed') {
      const cleaned = cache.words.length > 0
        ? cleanSourceSpeech({ text: cache.text, words: cache.words, plannedLine })
        : null;
      if (cleaned?.removedAll) {
        status = 'no';
        source = analysis ? 'vision_audio' : 'audio';
        reason = '音轨只有拍摄现场口令、没有口播台词，按非口播镜头处理';
      } else {
        status = 'unknown';
        source = 'audio';
        reason = '检测到实际人声，但画面不能确认是否对镜说话';
      }
    } else {
      status = 'unknown';
      source = analysis ? 'vision' : 'audio';
      reason = visual?.reason || '没有足够的画面或原声证据判断口播类型';
    }
    const hasAudio = cache ? cache.status !== 'no_audio_stream' : null;
    const manual = readFormulaMaterialDetailAssignments(
      db, started.collectionId, [item.source.assetId],
    ).get(item.source.assetId)?.voiceOver;
    const effective = resolveFormulaMaterialVoiceType({
      manual,
      legacy,
      observed: { status, source, reason, hasAudio, analysisId: analysis?.id ?? null } as FormulaMaterialVoiceObservation,
    });
    const transcribedCache = cache?.status === 'transcribed' ? cache : null;
    const range = transcribedCache ? formulaSpeechCacheRange(transcribedCache, plannedLine) : null;
    const reference = range && effective.status !== 'no' ? {
      source: plannedLine ? 'planned_line' as const : 'source_speech' as const,
      text: plannedLine ?? range.text,
      plannedLine,
      actualText: range.text,
      inUs: range.inUs,
      outUs: range.outUs,
      mediaDurationUs: transcribedCache!.mediaDurationUs,
      voiceStatus: effective.status,
      speechCacheId: transcribedCache!.id,
      serviceIdentityJson: started.speechIdentityJson,
    } : null;
    saveFormulaMaterialSpeechEvidence(db, {
      collectionId: started.collectionId,
      assetId: item.source.assetId,
      contentFingerprint: item.source.contentFingerprint,
      voice: { status, source, reason, hasAudio, analysisId: analysis?.id ?? null },
      reference,
      assertActive: assertRunActive,
    });
  }
  function writeProgress() {
    db.prepare("UPDATE live_mixcut_formula_material_organize_runs SET progressJson=?,succeeded=?,skipped=?,errorsJson=?,updatedAt=? WHERE id=? AND state='running'")
      .run(JSON.stringify(started.progress), done.size, skipped, JSON.stringify(errors), new Date().toISOString(), started.id);
  }
  function manualFolder(item: FormulaMaterialNoteItem): boolean {
    return started.folderAssignments.get(item.source.assetId)?.origin === 'manual';
  }
  function classificationAlreadyDone(item: FormulaMaterialNoteItem): boolean {
    const record = started.folderClassifications.get(item.source.assetId);
    return Boolean(record && ['assigned', 'empty', 'unknown'].includes(record.status)
      && record.method === FORMULA_MATERIAL_FOLDER_METHOD);
  }
  function classifyFromRaw(item: FormulaMaterialNoteItem, raw: unknown,
    source: 'vision' | 'cached_observation', analysisId: string | null): void {
    const prediction = readFormulaMaterialFolderPrediction(raw);
    const applied = applyFormulaMaterialFolderClassification(db, projectId, batchId, {
      assetId: item.source.assetId,
      prediction,
      source,
      analysisId,
      contentFingerprint: item.source.contentFingerprint,
      provider: started.visionModel
        ? { id: started.visionModel.id, name: started.visionModel.name, model: started.visionModel.model }
        : null,
      assertActive: () => assertInputCurrent(item),
    });
    if (applied.protectedByManual) {
      if (!classificationCounted.has(item.bindingId)) {
        classificationCounted.add(item.bindingId);
        started.progress.classify.done += 1;
        started.progress.classify.manual += 1;
      }
      return;
    }
    if (prediction.status === 'invalid') {
      started.progress.classify.failed += 1;
      errors.push({ bindingId: item.bindingId, stage: 'classify', message: prediction.reason });
      return;
    }
    if (!classificationCounted.has(item.bindingId)) {
      classificationCounted.add(item.bindingId);
      started.progress.classify.done += 1;
      if (prediction.status === 'empty') started.progress.classify.empty += 1;
      if (prediction.status === 'unknown') started.progress.classify.unknown += 1;
    }
  }
  function recordClassificationFailure(item: FormulaMaterialNoteItem, message: string,
    source: 'vision' | 'cached_observation', analysisId: string | null): void {
    const applied = applyFormulaMaterialFolderClassification(db, projectId, batchId, {
      assetId: item.source.assetId,
      prediction: { status: 'failed', folders: [], rejected: [], reason: message },
      source,
      analysisId,
      contentFingerprint: item.source.contentFingerprint,
      provider: started.visionModel
        ? { id: started.visionModel.id, name: started.visionModel.name, model: started.visionModel.model }
        : null,
      assertActive: () => assertInputCurrent(item),
    });
    if (applied.protectedByManual) {
      if (!classificationCounted.has(item.bindingId)) {
        classificationCounted.add(item.bindingId);
        started.progress.classify.done += 1;
        started.progress.classify.manual += 1;
      }
      return;
    }
    started.progress.classify.failed += 1;
    errors.push({ bindingId: item.bindingId, stage: 'classify', message });
  }
  function update(state: FormulaMaterialOrganizeRun['state'], message: string | null = null) {
    db.prepare("UPDATE live_mixcut_formula_material_organize_runs SET state=?,succeeded=?,skipped=?,errorsJson=?,progressJson=?,message=?,updatedAt=? WHERE id=? AND state='running'")
      .run(state, done.size, skipped, JSON.stringify(errors), JSON.stringify(started.progress), message, new Date().toISOString(), started.id);
  }
  /** 写说明前重新读一次当前版本：人工字段永远不被覆盖，旧请求也盖不掉新结果。 */
  const candidateById = new Map(started.candidates.map(item => [item.bindingId, item]));
  function commit(entries: readonly CommitEntry[]): { saved: number; superseded: number } {
    return db.transaction(() => {
      signal.throwIfAborted();
      assertRunActive();
      let saved = 0;
      let superseded = 0;
      const latest = db.prepare(`SELECT p.id,p.origin,p.contentJson,p.provenanceJson FROM live_mixcut_formula_material_profiles p
        WHERE p.bindingId=? ORDER BY p.revision DESC LIMIT 1`);
      const insert = db.prepare(`INSERT INTO live_mixcut_formula_material_profiles (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      const maxRevision = db.prepare('SELECT max(revision) AS revision FROM live_mixcut_formula_material_profiles WHERE bindingId=?');
      for (const entry of entries) {
        const item = candidateById.get(entry.bindingId)!;
        if (!inputIsCurrent(item)) { markSuperseded(item); continue; }
        const current = latest.get(entry.bindingId) as {
          id: string; origin: 'ai' | 'manual'; contentJson: string; provenanceJson: string;
        } | undefined;
        if ((current?.id ?? null) !== entry.expectedProfileId) { superseded++; continue; }
        const currentProvenance = current
          ? JSON.parse(current.provenanceJson) as Record<string, unknown> : {};
        const manualFields = current
          ? manualFieldsFromProvenance(current.origin, currentProvenance) : [];
        const currentContent = current
          ? JSON.parse(current.contentJson) as FormulaMaterialContent : null;
        const content = mergeAiContentWithManual(currentContent, entry.content, manualFields);
        if (sameMaterialContent(currentContent, content)) continue;
        const revision = Number((maxRevision.get(entry.bindingId) as { revision: number | null }).revision ?? 0) + 1;
        insert.run(randomUUID(), started.collectionId, entry.bindingId, revision, entry.inputFingerprint,
          JSON.stringify(item.source), JSON.stringify(content), 'ai',
          JSON.stringify({
            ...entry.provenance,
            ...(manualFields.length ? { manualFields } : {}),
          }), new Date().toISOString());
        saved++;
      }
      skipped += superseded;
      if (saved > 0) bumpFormulaCollectionRevision(db, started.collectionId);
      return { saved, superseded };
    }).immediate();
  }
  // 抽帧/视觉调用可能超过一次租约周期；停止仍由请求信号及提交前检查共同约束。
  const heartbeat = setInterval(() => {
    db.prepare("UPDATE live_mixcut_formula_material_organize_runs SET updatedAt=? WHERE id=? AND state='running'")
      .run(new Date().toISOString(), started.id);
  }, 20_000);
  try {
    // 第一步：程序本地整理文件名和素材表。瞬时完成，不占模型并发，也不花钱。
    const drafts = new Map<string, FormulaMaterialContent>();
    const localEntries: CommitEntry[] = [];
    const pendingSpeechIds = new Set(started.pendingSpeech.map(item => item.bindingId));
    for (const item of input.reviewBoundaryOnly ? [] : started.candidates) {
      const draft = buildFormulaMaterialDraft({
        filename: item.source.filename, filenameCode: item.source.filenameCode, logicalCode: item.source.logicalCode,
        voiceOver: item.voiceOver, voiceType: item.voiceType,
        voLine: item.source.voLine, wide: item.source.wide, wideExperience: item.source.wideExperience,
        fields: item.source.table?.fields ?? {},
      });
      drafts.set(item.bindingId, draft);
      started.progress.organize.done += 1;
      // 用途是独立字段：先复用已有结果；新分析里带着用途时在这里直接落库，
      // 不需要为了归类再读一遍媒体或再点一个按钮。
      if (manualFolder(item)) {
        classificationCounted.add(item.bindingId);
        started.progress.classify.done += 1;
        started.progress.classify.manual += 1;
      } else if (classificationAlreadyDone(item)) {
        classificationCounted.add(item.bindingId);
        started.progress.classify.done += 1;
      } else {
        const cached = started.analyses.get(item.source.contentFingerprint);
        // 上次归类已明确失败或用了旧词表时，不在本地重放旧值；交给工作池里的文字
        // 补归类重试，避免一条失败记两次，也让“重试”真的调用模型。
        if (cached && !started.folderClassifications.has(item.source.assetId)
          && cached.analysis.foldersMethod === FORMULA_MATERIAL_FOLDER_METHOD
          && Object.prototype.hasOwnProperty.call(cached.analysis, 'folders')) {
          classifyFromRaw(item, cached.analysis.folders, 'cached_observation', cached.id);
        }
      }
      const analysis = item.needsVideoObservation ? undefined : materialProfileObservation(
        started.analyses.get(item.source.contentFingerprint), materialProfilePromptKey(item.source), true);
      const nextContent = analysis ? mergeFormulaMaterialContent(draft, analysis.analysis) : draft;
      const content = mergeAiContentWithManual(
        item.profile?.content ?? null,
        nextContent,
        item.profile?.manualFields ?? [],
      );
      const visual = Boolean(analysis);
      const currentVisual = item.profile?.provenance.visualObservation === true;
      const changed = !item.profile || item.profile.inputFingerprint !== item.inputFingerprint
        || currentVisual !== visual || !sameMaterialContent(item.profile.content, content);
      if (changed) responseEntries(localEntries, item, content, analysis, visual);
      // 画面已经看过的素材在这里补齐说明，不需要再调模型。
      // 口播还要等原声结果；未配置识别服务时按底稿直接算完成。
      if (visual || (item.voiceOver && !pendingSpeechIds.has(item.bindingId))) markPreparationDone(item.bindingId);
    }
    if (localEntries.length) commit(localEntries);
    // 已在缓存里的画面和原声也要能在本轮暂停/停止后作为独立事实读取。
    if (!input.reviewBoundaryOnly) for (const assetId of canonicalCandidateByAsset.keys()) finalizeAssetEvidence(assetId);
    writeProgress();
    // 第一步刚写过底稿；第二步入账要以底稿的新版本为准，否则会被当成旧结果跳过。
    const profileAfterDraft = new Map<string, string | null>();
    const latestProfile = db.prepare('SELECT id FROM live_mixcut_formula_material_profiles WHERE bindingId=? ORDER BY revision DESC LIMIT 1');
    for (const item of started.pendingVideo) {
      profileAfterDraft.set(item.bindingId, (latestProfile.get(item.bindingId) as { id: string } | undefined)?.id ?? null);
    }
    function responseEntries(list: CommitEntry[], item: FormulaMaterialNoteItem,
      content: FormulaMaterialContent, analysis: FormulaMaterialAnalysis | undefined, visual: boolean) {
      list.push({ bindingId: item.bindingId, inputFingerprint: item.inputFingerprint,
        expectedProfileId: item.profile?.id ?? null, content,
        provenance: visual && analysis ? { providerId: analysis.providerId, providerName: analysis.providerName,
          model: analysis.model, basis: 'video_frames', visualObservation: true, timingAssessed: false,
          analysisId: analysis.id, draftVersion: 'formula-material-draft/1' } : formulaMaterialDraftProvenance() });
    }

    // 第二步：非口播素材看画面。在线调用按实际供应商自适应：起步 4 路，连续成功升到
    // 配置上限（默认 12），遇限流/超时减半并带抖动退避。本机解码的并发上限在
    // material-vision-grid 的 analysis 媒体车道里单独控制。
    const limiterOverrides = input.analysisConcurrency || input.rateLimitDelaysMs
      ? { ...(input.analysisConcurrency ?? {}),
        ...(input.rateLimitDelaysMs ? { rateLimitDelaysMs: input.rateLimitDelaysMs } : {}) }
      : undefined;
    const boundaryProviderId = input.lunaBoundary?.stages?.provider.id;
    const speechProviderKey = speechAnalysisProviderKey(started.speechService.identity.endpointHash);
    const providerKeys = new Set([started.visionModel?.id, boundaryProviderId,
      started.pendingSpeech.length ? speechProviderKey : undefined].filter((key): key is string => Boolean(key)));
    const runLimiters = Array.from(providerKeys, key => analysisLimiterFor(key, limiterOverrides));
    const workLimit = () => runLimiters.length ? Math.max(...runLimiters.map(limiter => limiter.limit)) : mediaWorkPools.analysis.limit;
    // 一个素材会同时派发多个端点或粗定位窗口。不同供应商各自限流，也要遵守批内在飞总数。
    const runPermits = runLimiters.length > 1 ? new AnalysisPermitPool(workLimit) : null;
    const commitQueue: CommitEntry[] = [];
    const flushCommits = () => {
      if (!commitQueue.length) return;
      commit(commitQueue.splice(0));
    };
    async function callWithRateLimit<T>(providerKey: string, itemSignal: AbortSignal, operation: () => Promise<T>,
      retryTransient: boolean, onTerminalFailure?: (error: unknown) => void): Promise<T> {
      const limiter = analysisLimiterFor(providerKey);
      let rateLimitAttempt = 0;
      let transientRetried = false;
      for (;;) {
        itemSignal.throwIfAborted();
        if (runPermits) await runPermits.acquire(itemSignal);
        let providerAcquired = false;
        let delay: number | null = null;
        try {
          await limiter.acquire(itemSignal);
          providerAcquired = true;
          itemSignal.throwIfAborted();
          const value = await operation();
          limiter.success();
          return value;
        } catch (error) {
          if (itemSignal.aborted) {
            onTerminalFailure?.(itemSignal.reason);
            throw itemSignal.reason;
          }
          const throttled = isAnalysisThrottleError(error);
          if (throttled) {
            limiter.throttle();
            if (rateLimitAttempt < limiter.rateLimitDelaysMs.length) delay = limiter.backoffMs(rateLimitAttempt++);
          }
          // 5xx/网络中断这类瞬时错误只补试一次，不降速（否则一条 500 会让整批减半）。
          if (delay === null && retryTransient && !throttled && !transientRetried && isAnalysisTransientError(error)) {
            transientRetried = true;
            delay = 1_500;
          }
          if (delay === null) {
            // Cancel sibling waiters before releasing the failed window's permit.
            onTerminalFailure?.(error);
            throw error;
          }
        } finally {
          if (providerAcquired) limiter.release();
          runPermits?.release();
        }
        await sleepUnlessAborted(delay, itemSignal);
        itemSignal.throwIfAborted();
      }
    }
    const applyVideoObservation = (item: FormulaMaterialNoteItem, saved: FormulaMaterialAnalysis, timeoutMs: number) => {
      // 画面观察按内容保存，素材说明和进度仍分别记录。
      markPreparationDone(item.bindingId);
      try {
        // 模型漏掉 folders 是格式错误，不是「明确没有用途」。
        const shared = evidenceAnalyses.get(item.source.contentFingerprint)!;
        classifyFromRaw(item, shared.analysis.folders, 'vision', shared.id);
      } catch (error) {
        signal.throwIfAborted();
        if (!inputIsCurrent(item)) { markSuperseded(item); return; }
        started.progress.classify.failed += 1;
        errors.push({ bindingId: item.bindingId, stage: 'classify', message: describeClassificationFailure(error, timeoutMs) });
      }
      const content = mergeFormulaMaterialContent(drafts.get(item.bindingId)!, saved.analysis);
      commitQueue.push({ bindingId: item.bindingId, inputFingerprint: item.inputFingerprint,
        expectedProfileId: profileAfterDraft.get(item.bindingId) ?? null, content,
        provenance: { providerId: saved.providerId, providerName: saved.providerName, model: saved.model, basis: 'video_frames',
          visualObservation: true, timingAssessed: false, analysisId: saved.id, draftVersion: 'formula-material-draft/1' } });
      // 单写队列：累计几条再批量提交，避免每条都重读素材。
      if (commitQueue.length >= 8) flushCommits();
      finalizeAssetEvidence(item.source.assetId);
      started.progress.video.done += 1;
    };
    // 按素材共享验证和等待。只有已经进入转码队列的等待者让出本批工作窗口。
    const inputs = new Map<string, Promise<AnalysisInput>>();
    const states: NonNullable<FormulaMaterialRunProgress['analysisInputs']> = {};
    started.progress.analysisInputs = states;
    const calls = new Map<string, number>();
    async function withInputCall<T>(id: string, operation: () => Promise<T>) {
      assertRunActive();
      calls.set(id, (calls.get(id) ?? 0) + 1);
      states[id] = 'calling';
      writeProgress();
      try { return await operation(); }
      finally {
        const remaining = calls.get(id)! - 1;
        calls.set(id, remaining);
        if (!remaining && states[id] === 'calling') states[id] = 'ready';
        writeProgress();
      }
    }
    // One proxy preparation can suspend several independent work items.
    const proxyWaiters = new Map<string, number>();
    let waiting = 0;
    let wake: (() => void) | undefined;
    async function analysisInput(candidate: FormulaVerifiedCandidate) {
      const id = candidate.assetId;
      try {
        let pending = inputs.get(id);
        if (!pending) {
          states[id] = 'preparing';
          writeProgress();
          pending = prepareAnalysisInput(db, projectId, batchId, candidate, signal, {
            disabled() { states[id] = 'disabled'; },
            waiting(delta) {
              if (delta > 0) {
                proxyWaiters.set(id, 1);
                waiting++;
                wake?.();
              } else {
                waiting -= proxyWaiters.get(id) ?? 0;
                proxyWaiters.delete(id);
                if (started.progress.waitingOnlyForProxy) {
                  delete started.progress.waitingOnlyForProxy;
                  writeProgress();
                }
              }
            },
          });
          inputs.set(id, pending);
        } else if (proxyWaiters.has(id)) {
          proxyWaiters.set(id, proxyWaiters.get(id)! + 1);
          waiting++;
          wake?.();
        }
        const result = await pending;
        assertRunActive();
        result.check();
        if (!calls.get(id)) states[id] = 'ready';
        return result;
      } catch (error) {
        if (states[id] !== 'disabled') states[id] = 'failed';
        throw error;
      } finally { writeProgress(); }
    }
    const analyzeVideo = async (item: FormulaMaterialNoteItem) => {
      const timeoutMs = input.visionTimeoutMs ?? VISION_TIMEOUT_MS;
      const visionModel = started.visionModel;
      const targetedContext = started.targetedContext;
      const targetedRequest = started.targetedRequest;
      let candidate: FormulaVerifiedCandidate | null = null;
      const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      try {
        if (!visionModel) throw new BatchDomainError('invalid_input', '请选择支持画面理解的模型');
        assertRunActive();
        candidate = await waitWithSignal(verifyFormulaCandidateCached(db, projectId, item.source.assetId, item.source.contentFingerprint,
          listAssetSources(db, item.source.assetId).map(source => ({ id: source.id, location: source.locationJson })), signal, { fast: true }), itemSignal);
        if (!candidate) throw new BatchDomainError('invalid_input', '原片无法核验，请检查素材后重试');
        const fingerprint = item.source.contentFingerprint;
        const promptKey = materialProfilePromptKey(item.source);
        const sharedRow = evidenceAnalyses.get(fingerprint);
        const shared = materialProfileObservation(sharedRow, promptKey);
        // 定向结论严格绑定卖点库版本/摘要需求指纹 + 模型/配置：换模型、换容量/配置或需求变化都不能复用旧结论。
        const targetedSatisfied = !targetedContext || Boolean(targetedRequest && sharedRow
          && hasSellingPointEvidenceForRequest(sharedRow.analysis.sellingPointEvidence, targetedRequest));
        if (shared && targetedSatisfied) {
          assertRunActive();
          if (!inputIsCurrent(item)) { markSuperseded(item); return; }
          recheckFormulaCandidateCached(db, projectId, candidate);
          applyVideoObservation(item, shared, timeoutMs);
          return;
        }
        const cacheDir = path.join(dataRoot(), 'storage', 'live-mixcut', 'analysis', started.id, item.bindingId);
        try {
          const media = await analysisInput(candidate);
          // 文件名和素材表写着这段素材想拍什么；托管副本的路径看不出来。
          const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
          const { filePath } = media;
          const observed = await callWithRateLimit(visionModel.id, itemSignal, () => {
            media.check();
            return withInputCall(item.source.assetId, () => visionModel.analyze({
              filePath, assetId: item.source.assetId, cacheDir, signal: itemSignal,
              sourceName: item.source.filename, logicalCode: item.source.logicalCode, materialFields: item.source.table?.fields ?? {},
              combinedBoundary: Boolean(input.lunaBoundary),
              dynamicGrid: input.dynamicGrid,
              actionEvidence: input.actionEvidence,
              ...(targetedRequest ? { sellingPointVision: targetedRequest } : {}),
            }));
          }, true);
          media.check();
          assertVideoContentAnalysis(observed);
          if (targetedRequest) {
            const observedSet = readMaterialSellingPointEvidenceSet(observed.sellingPointEvidence);
            if (!observedSet || !hasSellingPointEvidenceForRequest(observedSet, targetedRequest)) {
              throw new Error('所选画面模型未返回本次卖点库要求的逐项画面证据，请重试或更换模型');
            }
          }
          const durationUs = media.clock?.timing.durationUs ?? candidate.media.videoDurationUs ?? candidate.media.durationUs;
          const boundary = resolveAutomaticVideoBoundary({ durationUs,
            speech: boundarySpeechCaches.get(fingerprint), plannedLine: item.plannedLine,
            audioStatus: started.speechService.configured ? 'pending' : 'unconfigured' });
          const analysis = { ...originalObservation(observed, media.clock), analysisEvidence: media.evidence, durationUs, boundary,
            usableRanges: boundary.startUs !== null && boundary.endUs !== null
              ? [{ startUs: boundary.startUs, endUs: boundary.endUs, qualityScore: 1 }] : [] };
          itemSignal.throwIfAborted();
          assertRunActive();
          // 先按内容存下分析结果：说明写入失败也不用来回重花模型费。
          let saved = saveFormulaMaterialAnalysis(db, projectId, {
            contentFingerprint: fingerprint, analysis, profilePromptKey: promptKey,
            provider: { id: visionModel.id, name: visionModel.name, model: visionModel.model },
          });
          if (targetedRequest) {
            const mappedSet = readMaterialSellingPointEvidenceSet(analysis.sellingPointEvidence);
            if (!mappedSet || !hasSellingPointEvidenceForRequest(mappedSet, targetedRequest)) {
              throw new Error('画面分析的卖点证据无法映射回原片时间，请重试');
            }
            saved = saveFormulaMaterialSellingPointEvidence(db, projectId, { contentFingerprint: fingerprint, set: mappedSet });
          }
          evidenceAnalyses.set(fingerprint, saved);
          if (!inputIsCurrent(item)) { markSuperseded(item); return; }
          recheckFormulaCandidateCached(db, projectId, candidate);
          applyVideoObservation(item, materialProfileObservation(saved, promptKey)!, timeoutMs);
        } finally { fs.rmSync(cacheDir, { recursive: true, force: true }); }
      } catch (error) {
        signal.throwIfAborted();
        if (errors.length > 500) throw new BatchDomainError('conflict', '失败项过多，已停止本次分析');
        // 记住上游给的原话，才分得清是限流、额度还是模型配置。消息已脱敏，不含密钥和签名。
        errors.push({ bindingId: item.bindingId, stage: 'video', message: describeAnalysisFailure(error, timeoutMs) });
        started.progress.video.failed += 1;
        markPreparationFailed(item.bindingId);
      } finally { writeProgress(); }
    };
    const analyzeCachedClassification = async (item: FormulaMaterialNoteItem) => {
      const timeoutMs = input.visionTimeoutMs ?? VISION_TIMEOUT_MS;
      const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const analysis = materialProfileObservation(started.analyses.get(item.source.contentFingerprint),
        materialProfilePromptKey(item.source), !item.needsVideoObservation);
      try {
        if (!analysis) throw new BatchDomainError('conflict', '这段素材还没有可复用的画面观察，请重新分析');
        assertRunActive();
        const visionModel = started.visionModel;
        const classify = visionModel?.classify;
        if (!visionModel || !classify) throw new BatchDomainError('invalid_input', '所选模型不支持按已有观察补归类');
        // 同一轮口播任务可能先完成；补归类读当前缓存，不拿启动时的旧快照。
        const speechEntry = started.speechService.configured
          ? readFormulaSourceSpeechCache(db, projectId, item.source.contentFingerprint, started.speechIdentityJson)
            ?? started.speechCaches.get(item.source.contentFingerprint)
          : undefined;
        const speechRange = speechEntry?.status === 'transcribed'
          ? formulaSpeechCacheRange(speechEntry, item.plannedLine) : null;
        const result = await callWithRateLimit(visionModel.id, itemSignal, () => classify({
          signal: itemSignal,
          sourceName: item.source.filename,
          logicalCode: item.source.logicalCode,
          materialFields: item.source.table?.fields ?? {},
          summary: analysis.analysis.summary,
          scenes: analysis.analysis.scenes.map(scene => scene.description).filter(Boolean),
          sellingPoints: analysis.analysis.sellingPoints,
          semanticTags: analysis.analysis.semanticTags,
          actionDescription: analysis.analysis.action?.description ?? null,
          speechText: speechRange?.text ?? (speechEntry?.status === 'transcribed' ? speechEntry.text : null),
        }), true);
        signal.throwIfAborted();
        assertRunActive();
        if (!result || typeof result !== 'object') throw new Error('自动归类没有返回 JSON');
        classifyFromRaw(item, result.folders, 'cached_observation', analysis.id);
      } catch (error) {
        signal.throwIfAborted();
        if (!inputIsCurrent(item)) {
          markSuperseded(item);
          return;
        }
        const message = describeClassificationFailure(error, timeoutMs);
        try {
          recordClassificationFailure(item, message, 'cached_observation', analysis?.id ?? null);
        } catch (recordError) {
          signal.throwIfAborted();
          if (!inputIsCurrent(item)) {
            markSuperseded(item);
            return;
          }
          started.progress.classify.failed += 1;
          errors.push({ bindingId: item.bindingId, stage: 'classify', message: describeClassificationFailure(recordError, timeoutMs) });
        }
      } finally { writeProgress(); }
    };
    const analyzeSpeech = async (items: FormulaMaterialNoteItem[]) => {
      const timeoutMs = input.speechTimeoutMs ?? SPEECH_TIMEOUT_MS;
      const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const currentBindings = () => items.filter(item => {
        if (inputIsCurrent(item)) return true;
        markSuperseded(item);
        return false;
      });
      try {
        assertRunActive();
        const item = currentBindings()[0];
        if (!item) return;
        const candidate = await waitWithSignal(verifyFormulaCandidateCached(db, projectId, item.source.assetId, item.source.contentFingerprint,
          listAssetSources(db, item.source.assetId).map(source => ({ id: source.id, location: source.locationJson })), signal, { fast: true }), itemSignal);
        if (!candidate) throw new BatchDomainError('invalid_input', '原片无法核验，请检查素材后重试');
        const media = candidate.media.hasAudio ? await analysisInput(candidate) : null;
        const speechSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        const speechService = resolveFormulaSpeechService(started.speechService);
        const controlledSpeechService: SpeechTranscriptionAdapter = {
          ...speechService,
          transcribe: transcribeInput => callWithRateLimit(speechProviderKey, speechSignal, () => {
            media?.check();
            return withInputCall(item.source.assetId,
              () => speechService.transcribe({ ...transcribeInput, retryDelaysMs: [] }));
          }, false),
        };
        const result = await analyzeFormulaSourceSpeech(db, projectId, {
          assetId: item.source.assetId, contentFingerprint: item.source.contentFingerprint,
          sources: [{ id: candidate.sourceId, location: candidate.location }],
          // 这里只取得同内容共用的原始转写，绑定的计划台词在读取转写时分别清洗。
          candidate, media, batchId,
        }, controlledSpeechService, speechSignal);
        media?.check();
        signal.throwIfAborted();
        // 停止、重试或输入变化后，即使上游 HTTP 不响应中止，迟到结果也不能写缓存或引用。
        assertRunActive();
        const current = currentBindings();
        if (!current.length) return;
        if (result.status === 'needs_attention') {
          if (result.reason === 'service_unavailable') {
            // 识别服务没配置不算失败；标出来，其他素材照常跑。
            started.progress.speech.unconfigured += current.length;
            started.progress.speech.done += current.length;
            for (const binding of current) markPreparationDone(binding.bindingId);
            return;
          }
          for (const binding of current) {
            errors.push({ bindingId: binding.bindingId, stage: 'speech', message: result.message });
            markPreparationFailed(binding.bindingId);
          }
          started.progress.speech.failed += current.length;
          return;
        }
        const savedCache = saveFormulaSourceSpeechCache(db, projectId, { contentFingerprint: item.source.contentFingerprint,
          serviceIdentityJson: started.speechIdentityJson, result });
        if (savedCache) {
          evidenceSpeechCaches.set(item.source.contentFingerprint, savedCache);
          boundarySpeechCaches.set(item.source.contentFingerprint, savedCache);
        }
        for (const assetId of new Set(current.map(binding => binding.source.assetId))) finalizeAssetEvidence(assetId);
        if (result.status === 'no_speech') started.progress.speech.noSpeech += current.length;
        if (result.status === 'no_audio_stream') started.progress.speech.noAudio += current.length;
        started.progress.speech.done += current.length;
        for (const binding of current) markPreparationDone(binding.bindingId);
      } catch (error) {
        signal.throwIfAborted();
        for (const binding of currentBindings()) {
          if (errors.length > 500) throw new BatchDomainError('conflict', '失败项过多，已停止本次分析');
          errors.push({ bindingId: binding.bindingId, stage: 'speech', message: describeSpeechFailure(error, timeoutMs) });
          started.progress.speech.failed += 1;
          markPreparationFailed(binding.bindingId);
        }
      } finally { writeProgress(); }
    };
    // 声音、口令和画面观察完成后，在同一个显式运行内做 Luna 分流与逐阶段提交。
    const applyAutomaticBoundary = async (item: FormulaMaterialNoteItem) => {
      const entry = evidenceAnalyses.get(item.source.contentFingerprint);
      if (!entry) return;
      if (!input.lunaBoundary) {
        // Direct legacy callers that do not opt into the production Luna route
        // keep their frozen pre-ticket behavior. The public analysis endpoint
        // always supplies lunaBoundary, including `{ stages: null }` for cached
        // or ASR-only work, and never enters this branch.
        const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(input.visionTimeoutMs ?? VISION_TIMEOUT_MS)]);
        try {
          assertRunActive();
          if (!inputIsCurrent(item)) { markSuperseded(item); return; }
          const candidate = await waitWithSignal(verifyFormulaCandidateCached(db, projectId, item.source.assetId,
            item.source.contentFingerprint, listAssetSources(db, item.source.assetId)
              .map(source => ({ id: source.id, location: source.locationJson })), signal, { fast: true }), itemSignal);
          signal.throwIfAborted();
          assertRunActive();
          if (!inputIsCurrent(item)) { markSuperseded(item); return; }
          if (!candidate) throw new BatchDomainError('invalid_input', '原片无法核验，请检查素材后重试');
          recheckFormulaCandidateCached(db, projectId, candidate);
          const boundary = resolveAutomaticVideoBoundary({
            durationUs: candidate.media.durationUs,
            speech: boundarySpeechCaches.get(item.source.contentFingerprint),
            plannedLine: item.plannedLine,
            audioStatus: errors.some(error => error.bindingId === item.bindingId && error.stage === 'speech')
              ? 'failed' : started.speechService.configured ? 'pending' : 'unconfigured',
          });
          const saved = saveFormulaMaterialAnalysisBoundary(db, projectId, {
            contentFingerprint: item.source.contentFingerprint,
            boundary,
            durationUs: candidate.media.durationUs,
          });
          evidenceAnalyses.set(item.source.contentFingerprint, saved);
          started.progress.review.done += 1;
        } catch (error) {
          signal.throwIfAborted();
          assertRunActive();
          if (!inputIsCurrent(item)) { markSuperseded(item); return; }
          errors.push({ bindingId: item.bindingId, stage: 'review', message: error instanceof BatchDomainError
            ? error.message : '有效片段计算失败，请重试' });
          started.progress.review.failed += 1;
        } finally { writeProgress(); }
        return;
      }
      const manualSnapshot = () => {
        const view = readFormulaAssetRanges(db, projectId, batchId);
        const saved = view.items.find(candidate => candidate.assetId === item.source.assetId)?.saved ?? null;
        if (!saved) return { range: null, revision: null, issue: null };
        if (saved.contentFingerprint !== item.source.contentFingerprint) {
          return { range: null, revision: saved.revision, issue: '人工有效片段属于旧内容，请重新确认' };
        }
        if (saved.ranges.length !== 1) {
          return { range: null, revision: saved.revision, issue: '本版只支持一个连续人工有效片段，请重新设置' };
        }
        return {
          range: { startUs: saved.ranges[0].inUs, endUs: saved.ranges[0].outUs },
          revision: saved.revision,
          issue: null,
        };
      };
      const voiceSnapshot = () => {
        const legacy = legacyFormulaMaterialVoice({
          detectedCode: item.source.filenameCode,
          plannedLine: item.plannedLine,
          fields: item.source.table?.fields,
        });
        const manual = readFormulaMaterialDetailAssignments(
          db, started.collectionId, [item.source.assetId],
        ).get(item.source.assetId)?.voiceOver;
        const observed = readFormulaMaterialVoiceObservations(
          db, started.collectionId, [item.source.assetId],
        ).get(item.source.assetId);
        return resolveFormulaMaterialVoiceType({ manual, legacy, observed });
      };
      const manualStart = manualSnapshot();
      const voiceStart = voiceSnapshot();
      const decisionStart = started.bindingDecisions.get(item.bindingId) ?? null;
      const verifySignal = AbortSignal.any([signal, AbortSignal.timeout(input.boundaryTimeoutMs ?? VISION_TIMEOUT_MS)]);
      try {
        assertRunActive();
        if (!inputIsCurrent(item)) { markSuperseded(item); return; }
        const candidate = await waitWithSignal(verifyFormulaCandidateCached(db, projectId, item.source.assetId,
          item.source.contentFingerprint, listAssetSources(db, item.source.assetId)
            .map(source => ({ id: source.id, location: source.locationJson })), signal, { fast: true }), verifySignal);
        signal.throwIfAborted();
        assertRunActive();
        if (!inputIsCurrent(item)) { markSuperseded(item); return; }
        if (!candidate) throw new BatchDomainError('invalid_input', '原片无法核验，请检查素材后重试');
        recheckFormulaCandidateCached(db, projectId, candidate);
        const speechEntry = boundarySpeechCaches.get(item.source.contentFingerprint) ?? null;
        const speechFailed = errors.some(error => error.bindingId === item.bindingId && error.stage === 'speech');
        const observation = materialProfileObservation(entry, materialProfilePromptKey(item.source), true);
        const isGridTrial = isMaterialVisionGridLayout(observation?.analysis.imageLayout)
          || factsUseMergedOpeningPolicy(decisionStart?.facts);
        const allowFormalTail = Boolean(input.reviewBoundaryOnly || isGridTrial
          || factsUseFormalTailPolicy(decisionStart?.facts));
        let reviewMedia: Awaited<ReturnType<typeof analysisInput>> | undefined;
        const result = await runFormulaLunaBoundary({
          reviewInput: () => reviewMedia,
          resolveReviewPath: async () => {
            reviewMedia = await analysisInput(candidate);
            return reviewMedia.filePath;
          },
          projectId,
          contentFingerprint: item.source.contentFingerprint,
          inputFingerprint: item.inputFingerprint,
          sourceName: item.source.filename,
          logicalCode: item.source.logicalCode,
          plannedLine: item.plannedLine,
          durationUs: candidate.media.durationUs,
          filePath: resolveSourceFilePath(candidate.location),
          candidate,
          manualRange: manualStart.range,
          manualRangeRevision: manualStart.revision,
          manualRangeIssue: manualStart.issue,
          voice: formulaLunaVoice(voiceStart.status, voiceStart.source),
          speechEntry,
          speechConfigured: started.speechService.configured,
          speechFailed,
          allowFormalTail,
          detectMergedOpeningConflict: isGridTrial,
          reviewRequestId: input.reviewBoundaryOnly ? started.id : undefined,
          combinedObservation: observation?.analysis.combinedBoundary
            ? {
              analysisId: observation.id,
              boundary: observation.analysis.combinedBoundary,
              steadyEdges: observation.analysis.steadyEdges,
              inlineFormalTail: observation.analysis.inlineFormalTail,
              provider: { id: observation.providerId, model: observation.model, executionScope: 'material_analysis' },
            } : undefined,
          stages: input.lunaBoundary?.stages ?? null,
          existingDecision: decisionStart,
          cacheDir: path.join(dataRoot(), 'storage', 'live-mixcut', 'analysis', started.id,
            'luna', item.bindingId),
          signal,
          callStage: (operation, windowSignal, onTerminalFailure) => {
            if (!boundaryProviderId) throw new BatchDomainError('invalid_input', '有效片段复核缺少画面供应商');
            const stageSignal = AbortSignal.any([windowSignal ?? signal, AbortSignal.timeout(
              input.boundaryTimeoutMs ?? VISION_TIMEOUT_MS)]);
            return callWithRateLimit(boundaryProviderId, stageSignal, () => {
              reviewMedia?.check();
              return withInputCall(item.source.assetId, () => operation(stageSignal));
            }, true, onTerminalFailure);
          },
          prepareTimeoutMs: input.boundaryTimeoutMs ?? VISION_TIMEOUT_MS,
          assertActive: assertRunActive,
          assertCurrent: () => {
            reviewMedia?.check();
            if (!inputIsCurrent(item)) throw new BatchDomainError('conflict', '素材输入已变更，本次边界结果已丢弃');
            const latestManual = manualSnapshot();
            if (latestManual.revision !== manualStart.revision
              || latestManual.issue !== manualStart.issue
              || JSON.stringify(latestManual.range) !== JSON.stringify(manualStart.range)) {
              throw new BatchDomainError('conflict', '人工有效片段已更新，本次自动边界结果未保存');
            }
            const latestVoice = voiceSnapshot();
            if (JSON.stringify(latestVoice) !== JSON.stringify(voiceStart)) {
              throw new BatchDomainError('conflict', '口播身份已更新，本次自动边界结果未保存');
            }
          },
          cachedStageExists: fact => Boolean(fact.cacheIdentity
            && hasFormulaLunaStageCache(db, projectId, fact.cacheIdentity)),
          onStage: (fact, reused) => {
            signal.throwIfAborted();
            assertRunActive();
            if (!inputIsCurrent(item)) throw new BatchDomainError('conflict', '素材输入已变更，本次阶段结果已丢弃');
            const cacheable = cacheableFormulaLunaStageFact(fact);
            if (cacheable) saveFormulaLunaStageCache(db, projectId, fact, {
              assertActive: assertRunActive,
              assertCurrent: () => {
                if (!inputIsCurrent(item)) {
                  throw new BatchDomainError('conflict', '素材输入已变更，本次阶段结果已丢弃');
                }
              },
            });
            const key = fact.stage === 'coarse' ? 'coarse'
              : fact.stage === 'head_review' ? 'startReview' : 'endReview';
            const counter = started.progress.boundary[key];
            counter.total += 1;
            if (cacheable) {
              counter.done += 1;
              if (reused) counter.reused = (counter.reused ?? 0) + 1;
            } else {
              counter.failed += 1;
              errors.push({
                bindingId: item.bindingId, stage: 'review',
                phase: key === 'coarse' ? 'coarse' : key === 'startReview' ? 'start_review' : 'end_review',
                message: fact.failure?.message ?? 'Luna 边界阶段失败，可重试',
              });
            }
            writeProgress();
          },
        });
        signal.throwIfAborted();
        assertRunActive();
        const latestManual = manualSnapshot();
        if (latestManual.revision !== manualStart.revision
          || latestManual.issue !== manualStart.issue
          || JSON.stringify(latestManual.range) !== JSON.stringify(manualStart.range)) {
          markSuperseded(item);
          return;
        }
        if (JSON.stringify(voiceSnapshot()) !== JSON.stringify(voiceStart)) {
          markSuperseded(item);
          return;
        }
        if (!inputIsCurrent(item)) { markSuperseded(item); return; }
        recheckFormulaCandidateCached(db, projectId, candidate);
        if (!result.coarse && !result.start && !result.end) {
          for (const [key, reused] of [
            ['coarse', result.reusedStages.coarse],
            ['startReview', result.reusedStages.start],
            ['endReview', result.reusedStages.end],
          ] as const) {
            if (!reused) continue;
            const counter = started.progress.boundary[key];
            counter.total += 1;
            counter.done += 1;
            counter.reused = (counter.reused ?? 0) + 1;
          }
        }
        const final = started.progress.boundary.final;
        final.total += 1;
        if (result.decision.status === 'failed') final.failed += 1;
        else final.done += 1;
        if (result.reused) final.reused = (final.reused ?? 0) + 1;
        const keepPrior = Boolean(input.reviewBoundaryOnly && result.decision.status !== 'complete'
          && decisionStart?.facts.status === 'complete');
        if (result.decision.facts && !keepPrior) {
          const saved = saveFormulaLunaBindingDecision(db, {
            projectId, batchId, collectionId: started.collectionId,
            bindingId: item.bindingId, contentFingerprint: item.source.contentFingerprint,
            inputFingerprint: item.inputFingerprint, decisionKey: result.decisionKey,
            facts: result.decision.facts, analysisId: entry.id,
            assertActive: assertRunActive,
            assertCurrent: () => {
              if (!inputIsCurrent(item)) throw new BatchDomainError('conflict', '素材输入已变更，本次边界结果已丢弃');
              const latest = manualSnapshot();
              if (latest.revision !== manualStart.revision
                || latest.issue !== manualStart.issue
                || JSON.stringify(latest.range) !== JSON.stringify(manualStart.range)) {
                throw new BatchDomainError('conflict', '人工有效片段已更新，本次自动边界结果未保存');
              }
              if (JSON.stringify(voiceSnapshot()) !== JSON.stringify(voiceStart)) {
                throw new BatchDomainError('conflict', '口播身份已更新，本次自动边界结果未保存');
              }
            },
          });
          if (saved) started.bindingDecisions.set(item.bindingId, saved);
        }
        if (input.reviewBoundaryOnly && result.decision.status !== 'complete' && result.decision.status !== 'failed') {
          errors.push({ bindingId: item.bindingId, stage: 'review', phase: 'finalize',
            message: result.decision.pendingReasons.join('；') || '本次复核没有确认新的有效片段' });
        }
        if (input.reviewBoundaryOnly && result.decision.status === 'complete') markPreparationDone(item.bindingId);
        if (result.decision.status === 'failed') {
          errors.push({ bindingId: item.bindingId, stage: 'review', phase: 'finalize',
            message: result.decision.facts?.failure?.message ?? '有效片段最终计算失败，请重试' });
        }
        started.progress.review.done += 1;
      } catch (error) {
        signal.throwIfAborted();
        assertRunActive();
        if (!inputIsCurrent(item)) { markSuperseded(item); return; }
        if (error instanceof BatchDomainError && error.code === 'conflict') {
          markSuperseded(item);
          return;
        }
        started.progress.boundary.final.total += 1;
        started.progress.boundary.final.failed += 1;
        errors.push({ bindingId: item.bindingId, stage: 'review', phase: 'finalize',
          message: error instanceof BatchDomainError ? error.message : '有效片段计算失败，请重试' });
        started.progress.review.failed += 1;
      } finally {
        fs.rmSync(path.join(dataRoot(), 'storage', 'live-mixcut', 'analysis', started.id,
          'luna', item.bindingId), { recursive: true, force: true });
        writeProgress();
      }
    };
    type AnalysisWork = { kind: 'video' | 'classify' | 'boundary'; item: FormulaMaterialNoteItem }
      | { kind: 'speech'; items: FormulaMaterialNoteItem[] };
    const pendingVideoIds = new Set(started.pendingVideo.map(item => item.bindingId));
    const cachedClassificationIds = new Set(started.pendingClassification
      .filter(item => Boolean(started.visionModel?.classify)
        && !item.needsVideoObservation && !classificationCounted.has(item.bindingId))
      .map(item => item.bindingId));
    const work: AnalysisWork[] = [];
    const boundaryWork: AnalysisWork[] = [];
    const boundaryQueued = new Set<string>();
    const bindingsByContent = new Map<string, FormulaMaterialNoteItem[]>();
    const speechByContent = new Map<string, FormulaMaterialNoteItem[]>();
    function queueBoundary(item: FormulaMaterialNoteItem): void {
      const id = item.bindingId;
      if (signal.aborted || (!input.lunaBoundary && pendingVideoIds.has(id)) || pendingSpeechIds.has(id)
        || boundaryQueued.has(id) || !evidenceAnalyses.has(item.source.contentFingerprint)) return;
      boundaryQueued.add(id);
      boundaryWork.push({ kind: 'boundary', item });
      started.progress.review.total += 1;
    }
    // 画面观察和原始转写按内容就绪，等待这些依据的各绑定分别计算有效片段。
    // 补归类沿用同一个工作池，但不会阻挡有效片段。
    for (const item of started.candidates) {
      const fingerprint = item.source.contentFingerprint;
      const bindings = bindingsByContent.get(fingerprint);
      if (bindings) bindings.push(item);
      else bindingsByContent.set(fingerprint, [item]);
      if (pendingVideoIds.has(item.bindingId)) work.push({ kind: 'video', item });
      if (pendingSpeechIds.has(item.bindingId)) {
        const speechItems = speechByContent.get(fingerprint);
        if (speechItems) speechItems.push(item);
        else {
          const items = [item];
          speechByContent.set(fingerprint, items);
          work.push({ kind: 'speech', items });
        }
      }
      if (cachedClassificationIds.has(item.bindingId)) work.push({ kind: 'classify', item });
      queueBoundary(item);
    }
    writeProgress();
    let cursor = 0;
    let boundaryCursor = 0;
    async function runWork(next: AnalysisWork) {
      if (next.kind === 'boundary') return await applyAutomaticBoundary(next.item);
      if (next.kind === 'classify') return await analyzeCachedClassification(next.item);
      if (next.kind === 'video') {
        await analyzeVideo(next.item);
        pendingVideoIds.delete(next.item.bindingId);
        for (const binding of bindingsByContent.get(next.item.source.contentFingerprint) ?? []) {
          queueBoundary(binding);
        }
      } else if (next.kind === 'speech') {
        await analyzeSpeech(next.items);
        for (const binding of next.items) {
          pendingSpeechIds.delete(binding.bindingId);
          queueBoundary(binding);
        }
      }
      writeProgress();
    }
    const active = new Set<Promise<void>>();
    try {
      // 每项结束后重新取就绪任务，一份共享转写也可以同时唤起多个编号。
      // 批内准备窗口跟随可用供应商，实际出网时分别领取对应供应商的共享额度。
      while (!signal.aborted) {
        while (active.size - waiting < workLimit() && (boundaryCursor < boundaryWork.length || cursor < work.length)) {
          const next = boundaryCursor < boundaryWork.length ? boundaryWork[boundaryCursor++] : work[cursor++];
          const task = runWork(next).finally(() => active.delete(task));
          active.add(task);
        }
        if (!active.size) break;
        // Keep the run lease, but release its admission slot while every worker awaits the proxy queue.
        if (waiting === active.size && !started.progress.waitingOnlyForProxy) {
          started.progress.waitingOnlyForProxy = true;
          writeProgress();
        }
        const queued = new Promise<void>(resolve => { wake = resolve; });
        await Promise.race([...active, queued]);
        wake = undefined;
      }
      signal.throwIfAborted();
    } finally {
      await Promise.allSettled(active);
    }
    flushCommits();
    update(errors.length ? 'failed' : 'completed', errors.length ? '部分素材尚未分析完成，可继续未完成项' : null);
  } catch (error) {
    update(signal.aborted ? 'cancelled' : 'failed', signal.aborted ? '本次分析已停止，已保存结果保留，可继续未完成项'
      : error instanceof BatchDomainError ? error.message : '本次分析中断，已保存结果保留');
  } finally { clearInterval(heartbeat); controllers.delete(started.id); processLifecycle.requestControllers.delete(controller); }
  return readFormulaMaterialNotes(db, projectId, batchId);
}

export function validateFormulaMaterialContent(value: unknown, source: FormulaMaterialSource, requireEvidence: boolean, visual = false): FormulaMaterialContent {
  const invalid = () => new BatchDomainError('invalid_input', '素材内容格式或引用依据无效，请修改后重试');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['description', 'category', 'sellingPoints', 'actions', 'speech', 'evidence', 'conflicts'].includes(key))) throw invalid();
  const text = (key: string, max: number) => {
    const result = row[key];
    if (typeof result !== 'string' || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(result)) throw invalid();
    return result.trim();
  };
  const list = (key: string) => {
    const result = row[key];
    if (!Array.isArray(result) || result.length > 12 || result.some(item => typeof item !== 'string' || !item.trim() || item.length > 120)) throw invalid();
    return [...new Set((result as string[]).map(item => item.trim()))];
  };
  const description = text('description', 400);
  const category = text('category', 100);
  if (!description || typeof row.speech !== 'string' || !['yes', 'no', 'unknown'].includes(row.speech) || !Array.isArray(row.evidence) || row.evidence.length > 24) throw invalid();
  const sources = [source.filename, ...Object.values(source.table?.fields ?? {}),
    ...(source.table?.logicalCode ? [source.table.logicalCode] : []), ...(source.logicalCode ? [source.logicalCode] : [])];
  const evidence: FormulaMaterialContent['evidence'] = row.evidence.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const entry = value as Record<string, unknown>;
    const allowed = visual ? ['video_frame', 'filename', 'material_table'] : ['filename', 'material_table'];
    if (typeof entry.field !== 'string' || !['description','category','sellingPoints','actions','speech'].includes(entry.field)
      || typeof entry.source !== 'string' || !allowed.includes(entry.source) || typeof entry.quote !== 'string' || !entry.quote.trim() || entry.quote.length > 300) throw invalid();
    if (entry.source !== 'video_frame' && !sources.some(text => text.includes(entry.quote as string))) throw invalid();
    return { field: entry.field as FormulaMaterialContent['evidence'][number]['field'], source: entry.source as FormulaMaterialContent['evidence'][number]['source'], quote: entry.quote };
  });
  const rawConflicts = row.conflicts ?? [];
  if (!Array.isArray(rawConflicts) || rawConflicts.length > 6) throw invalid();
  const conflicts: NonNullable<FormulaMaterialContent['conflicts']> = rawConflicts.map(value => {
    if (!value || typeof value !== 'object') throw invalid();
    const item = value as Record<string, unknown>;
    if (typeof item.filenameQuote !== 'string' || !item.filenameQuote || item.filenameQuote.length > 300 || !source.filename.includes(item.filenameQuote)
      || typeof item.tableQuote !== 'string' || !item.tableQuote || item.tableQuote.length > 300
      || ![...Object.values(source.table?.fields ?? {}), ...(source.table?.logicalCode ? [source.table.logicalCode] : []),
        ...(source.logicalCode ? [source.logicalCode] : [])].some(text => text.includes(item.tableQuote as string))
      || typeof item.message !== 'string' || !item.message.trim() || item.message.length > 240) throw invalid();
    return { filenameQuote: item.filenameQuote, tableQuote: item.tableQuote, message: item.message.trim() };
  });
  const content = { description, category, sellingPoints: list('sellingPoints'), actions: list('actions'), speech: row.speech as FormulaMaterialContent['speech'], evidence, conflicts };
  if (requireEvidence) {
    for (const field of ['description','category','sellingPoints','actions','speech'] as const) {
      const hasValue = field === 'speech' ? content.speech !== 'unknown' : Boolean(content[field].length);
      if (hasValue && !evidence.some(item => item.field === field)) throw invalid();
    }
  }
  return content;
}

function appendProfile(db: Database.Database, collectionId: string, item: FormulaMaterialNoteItem, content: FormulaMaterialContent,
  origin: 'ai' | 'manual', provenance: Record<string, unknown>): FormulaMaterialProfile {
  const id = randomUUID();
  const revision = (item.profile?.revision ?? 0) + 1;
  db.prepare(`INSERT INTO live_mixcut_formula_material_profiles (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, collectionId, item.bindingId, revision, item.inputFingerprint, JSON.stringify(item.source), JSON.stringify(content), origin, JSON.stringify(provenance), new Date().toISOString());
  return { id, revision, inputFingerprint: item.inputFingerprint, origin, content, provenance,
    manualFields: manualFieldsFromProvenance(origin, provenance) };
}

export function saveFormulaMaterialNote(db: Database.Database, projectId: string, batchId: string, bindingId: string, input: {
  expectedRevision: number; expectedProfileId: string | null; content: FormulaMaterialContent;
}): FormulaMaterialProfile {
  return db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const view = readFormulaMaterialNotes(db, projectId, batchId);
    const item = view.items.find(item => item.bindingId === bindingId);
    if (!item) throw new BatchDomainError('not_found', '素材来源不存在');
    if (view.revision !== input.expectedRevision || (item.profile?.id ?? null) !== input.expectedProfileId) throw new BatchDomainError('conflict', '素材资料已更新，请刷新后重试');
    const collection = getFormulaCollection(db, projectId, batchId)!;
    const content = validateFormulaMaterialContent(input.content, item.source, false);
    const manualFields = new Set<FormulaMaterialContentField>(item.profile?.manualFields ?? []);
    for (const field of FORMULA_MATERIAL_CONTENT_FIELDS) {
      if (!item.profile || JSON.stringify(content[field]) !== JSON.stringify(item.profile.content[field])) {
        manualFields.add(field);
      }
    }
    const result = appendProfile(db, collection.id, item, content, 'manual', {
      previousProfileId: item.profile?.id ?? null,
      basis: 'manual',
      manualFields: FORMULA_MATERIAL_CONTENT_FIELDS.filter(field => manualFields.has(field)),
    });
    bumpFormulaCollectionRevision(db, collection.id);
    // 原表/编号来源修订不变；本条说明的 profileId 已推进，旧页保存会在上面被拒绝。
    return result;
  }).immediate();
}
