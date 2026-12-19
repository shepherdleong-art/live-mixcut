/**
 * 「写脚本」批次级运行控制（工单 07）。
 *
 * 负责：
 * - 开始前检查：可用素材都有画面分析、口播都有原声识别、至少勾一条卖点、模板库有可用模板；
 * - 冻结：卖点勾选、模板计划、设置（平台/条数/时长/份数）、模型身份写进这次运行；
 * - 逐条调用 copywriter.ts 的改写链，按供应商响应调速；单条失败不影响其他条，失败原因可读、可重试；
 * - 停止/继续/单条重试；应用关闭或租约过期后，重开时按「已停止」处理，继续只补没写完的；
 * - 每条 AI 脚本落 templateSnapshotJson / title / coverTitleJson / bodyText / linesJson / notesJson / callCount。
 *
 * 数据表见 schema-v10-sql.ts（写运行、AI 脚本、文风缓存），不新建表。
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { BatchDomainError } from '../errors.ts';
import { AnalysisPermitPool } from '../formula/analysis-concurrency.ts';
import { assertFormulaBatch } from '../formula/collection-store.ts';
import { alignFormulaScriptLines, lineKey } from '../formula/script-line-align.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import {
  VIRAL_PLATFORMS, VIRAL_DEFAULT_DURATIONS, isDouyinTemplateCode, isViralPlatform, isViralPlatformUsable, type ViralPlatform,
} from './platforms.ts';
import { parseJson, platformVoiceLines } from './common.ts';
import {
  createViralMaterialSnapshot, readViralMaterialCatalog,
  isViralMaterialSnapshot, LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION, type ViralMaterialItem, type ViralMaterialSnapshot,
} from './material-catalog.ts';
import { readSellingPointsView } from './selling-points.ts';
import { normalizeSellingPointLimits } from './selling-point-rules.ts';
import { readViralComparisonsView, type ViralComparisonModelIdentity } from './comparisons.ts';
import { viralFootageHintsForFacts, type ViralFactFootageHint } from './selling-point-comparison.ts';
import {
  readViralTemplateStyleCache, readViralTemplateSubCategories, recommendViralTemplates, writeViralTemplateStyleCache,
  type ViralTemplateEntryView, type ViralTemplateRecommendResult,
} from './templates.ts';
import { inferViralSubCategory } from './template-match.ts';
import { assignViralCopyFocus, copyPointsForPlatform } from './copy-focus.ts';
import {
  COPY_PLAN_VERSION, assignCopyPlanTopic, copyPlanForReview, copyPlanUsageFromCarried, questionIdForPoint,
  type ViralCopyPlanFields,
  type ViralCopyBuyerQuestion, type ViralCopyCandidateAction, type ViralCopyCoverage,
  type ViralCopyEndingIntent, type ViralCopyPlanEvidenceRef,
} from './copy-plan.ts';
import {
  COPY_MAX_CALLS, LEGACY_COPY_PROMPT_VERSION, VIRAL_COPY_PROMPT_VERSION, ViralCopyError, copiesTooSimilar,
  describeViralModelFailure, revalidateViralCopyLines, writeViralCopy, type ViralCopyWarning,
  type ViralCopyRequestKind, type ViralCopySellingPoint, type ViralCopyStyleAnalysis, type ViralCopyTemplateInput,
} from './copywriter.ts';
import {
  estimateViralWriteRun, VIRAL_WRITE_DEFAULT_CONCURRENCY, VIRAL_WRITE_MAX_CONCURRENCY,
  VIRAL_WRITE_MAX_SCRIPTS, VIRAL_WRITE_MAX_COPIES_PER_SCRIPT,
} from './write-estimate.ts';
import type { ViralCopyLine } from './planner-types.ts';
import { readViralPointFilterCache, writeViralPointFilterCache } from './point-filter-cache.ts';
import {
  assignVoiceSlots, buildPlatformVoiceSlots, deductVoiceSlots, relatedDouyinVoiceLines, voiceNotesAfterEdit, voiceOccupationsOf,
  type ViralVoiceCandidate, type ViralVoiceSlot,
} from './voice-quota.ts';

const RUN_LEASE_MS = 90_000;

// ---------------------------------------------------------------------------
// 对外类型
// ---------------------------------------------------------------------------

export interface ViralWriteSettingsInput {
  planVersion?: typeof COPY_PLAN_VERSION;
  /** 每个平台写几条；没列出的平台不写。 */
  platformCounts: Partial<Record<ViralPlatform, number>>;
  /** 每个平台的目标时长（秒）；不传用平台默认。 */
  durations?: Partial<Record<ViralPlatform, number>>;
  /** 每条文案出几份（1～3）。 */
  copies?: number;
  /** 文本模型 id（launch 前由 API 层解析成 TextJsonModel）。 */
  providerId: string;
  /** 默认 append：保留已有未删除的脚本，把新生成的追加在后面；传 replace 才另起全新一批。 */
  mode?: 'append' | 'replace';
}

export interface ViralWriteSettingsSnapshot {
  planVersion?: typeof COPY_PLAN_VERSION;
  platformCounts: Record<ViralPlatform, number>;
  durations: Record<ViralPlatform, number>;
  copies: number;
  providerId: string;
  model: { providerId: string; providerName: string; model: string };
  totalScripts: number;
}

export interface ViralWritePlanItem {
  copyIndex: number;
  platform: ViralPlatform;
  templateEntryId: string;
  templateName: string;
  templateFingerprint: string;
  focusPointId?: string;
  /**
   * 写脚本计划里预分配到的口播镜头，三种语义不能混：
   * - 有值：本条只写这一句口播，编号和台词都从这里取；
   * - null：本条没有分到名额（纯配音），不再要求口播；
   * - 字段缺失：本次改动之前创建的历史运行，回退冻结的平台口播台词清单。
   */
  voiceOver?: ViralVoiceSlot | null;
  /** 05 计划版本；旧计划没有此字段按旧结构读（不假设计划已核验）。 */
  planVersion?: typeof COPY_PLAN_VERSION;
  /** 05 主卖点（全平台轮换）；focusPointId 保留给旧抖音逻辑。 */
  primaryPointId?: string;
  buyerQuestion?: ViralCopyBuyerQuestion;
  evidenceRefs?: ViralCopyPlanEvidenceRef[];
  candidateActions?: ViralCopyCandidateAction[];
  ending?: ViralCopyEndingIntent;
  coverage?: ViralCopyCoverage;
}

interface FrozenPoint extends ViralCopySellingPoint {
  id: string;
}

export interface ViralWriteFrozenView {
  planVersion?: typeof COPY_PLAN_VERSION;
  /** 新快照的结构版本；旧运行没有时为空，按旧的事实读取。 */
  structureVersion: string | null;
  sellingPointLibraryId: string | null;
  sellingPointRevision: number;
  materialRevision: number;
  materialSnapshotVersion: string | null;
  materialSnapshotCount: number;
  voLines: string[];
  /** 每个平台能用的正式原声引用文本；老数据没有这个字段时退回 voLines。 */
  voLinesByPlatform?: Partial<Record<ViralPlatform, string[]>>;
  copies: number;
  pointCount: number;
  promptVersion: string;
  templateCount: number;
}

interface ViralWriteFrozen {
  /** 写运行冻结结构；v2 起完整保存素材与统一原声引用，v3 起冻结写稿计划字段。 */
  structureVersion?: 'viral-write-frozen/2' | 'viral-write-frozen/3';
  /** 05 写稿计划版本；旧冻结没有此字段。 */
  planVersion?: typeof COPY_PLAN_VERSION;
  sellingPointLibraryId: string | null;
  sellingPointRevision: number;
  points: FrozenPoint[];
  materialRevision: number;
  /** 票 10：启动写脚本时的完整候选与引用快照；旧运行没有此字段。 */
  materialSnapshot?: ViralMaterialSnapshot;
  voLines: string[];
  voLinesByPlatform?: Partial<Record<ViralPlatform, string[]>>;
  copies: number;
  durations: Record<string, number>;
  platformCounts: Record<string, number>;
  model: { providerId: string; providerName: string; model: string };
  promptVersion: string;
  templateSnapshots: Record<string, ViralCopyTemplateInput>;
  templateCategory?: string;
}

export interface ViralWriteCounts {
  total: number;
  ready: number;
  failed: number;
  queued: number;
  writing: number;
}

export interface ViralWriteRunError {
  copyIndex: number;
  platform: string;
  code: string;
  message: string;
}

export interface ViralWriteRunView {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  settings: ViralWriteSettingsSnapshot | null;
  frozen: ViralWriteFrozenView | null;
  plan: ViralWritePlanItem[];
  counts: ViralWriteCounts;
  errors: ViralWriteRunError[];
  callCount: number;
  stats: ViralWriteRequestStats;
  message: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface ViralWriteRequestStats {
  templateAnalyses: number;
  pointFilters: number;
  drafts: number;
  draftRefetches: number;
  repairs: number;
  networkRetries: number;
  /** 实际发出的请求总数；恒等于前六项之和。 */
  total: number;
  templateCacheHits: number;
  pointFilterCacheHits: number;
}

export interface ViralWriteScriptView {
  id: string;
  copyIndex: number;
  ordinal: number;
  platform: string;
  status: 'queued' | 'writing' | 'ready' | 'failed' | 'deleted';
  title: string;
  coverTitleParts: { primary: string; secondary: string };
  bodyText: string;
  lines: ViralCopyLine[];
  note: string;
  warnings: Array<{ code: string; message: string; level?: 'yellow' | 'gray' }>;
  callCount: number;
  errorMessage: string | null;
  template: { entryId: string | null; scriptCode: string; name: string; title: string };
  createdAt: string;
  updatedAt: string;
}

export interface ViralWriteReadiness {
  ok: boolean;
  messages: string[];
  setupMessages: string[];
  materialGaps: Array<Pick<ViralMaterialItem, 'assetId' | 'logicalCode' | 'fileName' | 'missing'>>;
  materialCount: number;
  missingAnalysis: number;
  missingSpeech: number;
  checkedPoints: number;
  usableTemplates: number;
  voiceLineCount: number;
}

export interface ViralWriteOverview {
  readiness: ViralWriteReadiness;
  sellingPoints: {
    libraryId: string | null;
    revision: number;
    total: number;
    checked: number;
    points: Array<{ id: string; title: string; checked: boolean; hasFootage: boolean | null }>;
  };
  templates: { usableCount: number; message: string | null };
  material: {
    revision: number;
    total: number;
    groups: Array<{ group: string; count: number }>;
    voiceLines: string[];
  };
  /** 界面默认值：还没选平台时用第一个平台写 1 条。 */
  defaults: { platformCounts: Record<string, number>; durations: Record<string, number>; copies: number };
  run: ViralWriteRunView | null;
  scripts: ViralWriteScriptView[];
}

// ---------------------------------------------------------------------------
// 行读取与 JSON 解析
// ---------------------------------------------------------------------------

interface RunRow {
  id: string; projectId: string; batchId: string; sellingPointLibraryId: string | null;
  state: 'running' | 'completed' | 'failed' | 'cancelled'; phase: string;
  settingsJson: string; frozenJson: string; templatePlanJson: string; countsJson: string;
  errorsJson: string; callCount: number; statsJson: string; message: string | null; startedAt: string; updatedAt: string;
}

interface ScriptRow {
  id: string; runId: string; projectId: string; batchId: string; templateEntryId: string | null;
  templateSnapshotJson: string; platform: string; copyIndex: number; ordinal: number;
  status: 'queued' | 'writing' | 'ready' | 'failed' | 'deleted'; title: string;
  coverTitleJson: string; bodyText: string; linesJson: string; notesJson: string;
  callCount: number; errorMessage: string | null; createdAt: string; updatedAt: string;
}

function emptyCounts(): ViralWriteCounts {
  return { total: 0, ready: 0, failed: 0, queued: 0, writing: 0 };
}

export function emptyViralWriteRequestStats(): ViralWriteRequestStats {
  return {
    templateAnalyses: 0,
    pointFilters: 0,
    drafts: 0,
    draftRefetches: 0,
    repairs: 0,
    networkRetries: 0,
    total: 0,
    templateCacheHits: 0,
    pointFilterCacheHits: 0,
  };
}

function requestStatsOf(value: string): ViralWriteRequestStats {
  const parsed = parseJson<Partial<ViralWriteRequestStats>>(value, {});
  const stats = emptyViralWriteRequestStats();
  for (const key of Object.keys(stats) as Array<keyof ViralWriteRequestStats>) {
    stats[key] = Math.max(0, Math.floor(Number(parsed[key]) || 0));
  }
  stats.total = stats.templateAnalyses + stats.pointFilters + stats.drafts
    + stats.draftRefetches + stats.repairs + stats.networkRetries;
  return stats;
}

function runFromRow(row: RunRow): ViralWriteRunView {
  const settings = parseJson<ViralWriteSettingsSnapshot | null>(row.settingsJson, null);
  const frozen = parseJson<Partial<ViralWriteFrozen>>(row.frozenJson, {});
  const plan = parseJson<ViralWritePlanItem[]>(row.templatePlanJson, []);
  const errors = parseJson<ViralWriteRunError[]>(row.errorsJson, []);
  return {
    id: row.id,
    state: row.state,
    phase: row.phase,
    settings,
    frozen: {
      structureVersion: typeof frozen.structureVersion === 'string' ? frozen.structureVersion : null,
      ...(frozen.planVersion ? { planVersion: frozen.planVersion } : {}),
      sellingPointLibraryId: frozen.sellingPointLibraryId ?? null,
      sellingPointRevision: Number(frozen.sellingPointRevision ?? 0),
      materialRevision: Number(frozen.materialRevision ?? 0),
      materialSnapshotVersion: frozen.materialSnapshot?.structureVersion ?? null,
      materialSnapshotCount: frozen.materialSnapshot?.items.length ?? 0,
      voLines: Array.isArray(frozen.voLines) ? frozen.voLines : [],
      voLinesByPlatform: frozen.voLinesByPlatform,
      copies: Number(frozen.copies ?? 1),
      pointCount: Array.isArray(frozen.points) ? frozen.points.length : 0,
      promptVersion: String(frozen.promptVersion ?? ''),
      templateCount: Object.keys(frozen.templateSnapshots ?? {}).length,
    },
    plan,
    counts: parseJson<ViralWriteCounts>(row.countsJson, emptyCounts()),
    errors: Array.isArray(errors) ? errors : [],
    callCount: Number(row.callCount ?? 0),
    stats: requestStatsOf(row.statsJson ?? '{}'),
    message: row.message,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
  };
}

function scriptFromRow(row: ScriptRow): ViralWriteScriptView {
  const snapshot = parseJson<Partial<ViralCopyTemplateInput>>(row.templateSnapshotJson, {});
  return {
    id: row.id,
    copyIndex: row.copyIndex,
    ordinal: row.ordinal,
    platform: row.platform,
    status: row.status,
    title: row.title,
    coverTitleParts: parseJson<{ primary: string; secondary: string }>(row.coverTitleJson,
      { primary: '', secondary: '' }),
    bodyText: row.bodyText,
    lines: parseJson<ViralCopyLine[]>(row.linesJson, []),
    note: parseJson<{ note?: string }>(row.notesJson, {}).note ?? '',
    warnings: parseJson<{ warnings?: Array<{ code: string; message: string }> }>(row.notesJson, {}).warnings ?? [],
    callCount: Number(row.callCount ?? 0),
    errorMessage: row.errorMessage,
    template: {
      entryId: row.templateEntryId,
      scriptCode: snapshot.scriptCode ?? '',
      name: String(snapshot.name ?? ''),
      title: String(snapshot.title ?? ''),
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function latestRunRow(db: Database.Database, projectId: string, batchId: string): RunRow | null {
  return (db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1`)
    .get(projectId, batchId) as RunRow | undefined) ?? null;
}

function runRowById(db: Database.Database, projectId: string, batchId: string, runId: string): RunRow {
  const row = db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE id=? AND projectId=? AND batchId=?`).get(runId, projectId, batchId) as RunRow | undefined;
  if (!row) throw new BatchDomainError('not_found', '这次写脚本运行不存在');
  return row;
}

/** 上次运行没正常结束（应用关闭、进程被杀、租约过期）：标为已停止，把写到一半的份次放回排队。 */
function settleInterruptedRun(db: Database.Database, projectId: string, batchId: string): void {
  const threshold = new Date(Date.now() - RUN_LEASE_MS).toISOString();
  const rows = db.prepare(`SELECT * FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? AND state='running' AND updatedAt<?`)
    .all(projectId, batchId, threshold) as RunRow[];
  for (const row of rows) {
    db.transaction(() => {
      db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'`)
        .run('上次写脚本没有正常结束（应用可能已关闭），已标为停止；可点「继续写」只补没写完的', new Date().toISOString(), row.id);
      db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=? WHERE runId=? AND status='writing'`)
        .run(new Date().toISOString(), row.id);
    }).immediate();
  }
}

// ---------------------------------------------------------------------------
// 开始前检查与冻结
// ---------------------------------------------------------------------------

interface SetupContext {
  materials: ViralMaterialItem[];
  materialRevision: number;
  pointsView: ReturnType<typeof readSellingPointsView>;
  checkedPoints: ViralCopySellingPoint[];
  templateCategory: string;
  recommendationsByPlatform: ReadonlyMap<ViralPlatform, ViralTemplateRecommendResult>;
  usableTemplates: number;
  templateMessage: string | null;
  /** 全部正式口播引用（跨平台并集），用于整批判重和界面显示。 */
  voLines: string[];
  /** 每个平台能用的正式口播引用（计划台词或实际原声），写文案时按平台给。 */
  voLinesByPlatform: Partial<Record<ViralPlatform, string[]>>;
}

function collectSetup(db: Database.Database, projectId: string, batchId: string,
  modelIdentity: ViralComparisonModelIdentity | null = null, platforms: readonly ViralPlatform[] = []): SetupContext {
  const catalog = readViralMaterialCatalog(db, projectId, batchId);
  const pointsView = readSellingPointsView(db, projectId);
  // 06 的卖点↔镜头对照结果（按卖点库和素材内容缓存）：有结果时告诉提示词哪些卖点没镜头。
  let footageByPoint: Map<string, string[]> | undefined;
  let footageHints: Map<string, ViralFactFootageHint> | undefined;
  let targetedFootage = false;
  const relatedVoiceLines = new Map<string, string[]>();
  try {
    const comparisons = readViralComparisonsView(db, projectId, batchId, { model: modelIdentity });
    const comparison = comparisons.sellingPointComparison;
    if (comparison.mode === 'targeted' || comparison.mode === 'info_only') {
      // 方案 C：有 02 摘要/03 定向证据时只认确定性对照；旧文本模型匹配结果不得回流为写稿依据。
      targetedFootage = true;
      footageHints = comparison.mode === 'targeted' ? viralFootageHintsForFacts(pointsView, comparison) : undefined;
    } else if (comparisons.sellingPointMaterials.result && !comparisons.sellingPointMaterials.stale) {
      if (modelIdentity) {
        footageByPoint = new Map(comparisons.sellingPointMaterials.result.matches.map(match =>
          [match.pointId, match.materialCodes]));
      }
    }
    if (comparisons.voiceLineReview.result && !comparisons.voiceLineReview.stale) {
      for (const { line, pointId, requiresDecision } of comparisons.voiceLineReview.result.lines) {
        if (!pointId || requiresDecision) continue;
        const lines = relatedVoiceLines.get(pointId) ?? [];
        lines.push(line);
        relatedVoiceLines.set(pointId, lines);
      }
    }
  } catch {
    // 对照结果只是提示词的加分项；读不到就按「不知道有没有镜头」继续，不阻断写文案。
  }
  const checkedPoints: ViralCopySellingPoint[] = pointsView.points.filter(point => point.checked)
    .map(point => {
      const limits = normalizeSellingPointLimits(point.limits);
      const hint = footageHints?.get(point.id);
      const hasFootage = targetedFootage
        ? hint?.hasFootage ?? null
        : footageByPoint ? Boolean(footageByPoint.get(point.id)?.length) : null;
      const materialCodes = targetedFootage
        ? [...(hint?.materialCodes ?? [])]
        : footageByPoint ? footageByPoint.get(point.id) ?? [] : undefined;
      return {
      id: point.id,
      title: point.title,
      factText: point.factText,
      detail: point.detail,
      // 05：保留详情页原文引用（evidenceQuote）与结构化限定 kind/text，不再压平成字符串。
      evidenceQuote: point.evidence,
      evidence: point.evidence,
      limits: limits.map(limit => ({ kind: limit.kind, text: limit.text })),
      applicableModels: limits.filter(limit => limit.kind === 'model').map(limit => limit.text),
      hasFootage,
      materialCodes,
      ...(targetedFootage ? { footageVerified: true } : {}),
      ...(hint?.verificationStatus ? { verificationStatus: hint.verificationStatus } : {}),
      relatedVoiceLines: relatedVoiceLines.get(point.id),
      };
    });
  const reportPages = pointsView.library?.report?.pages ?? [];
  const category = reportPages[0]?.category ?? '';
  const productName = reportPages.map(page => page.productName).find(Boolean) ?? '';
  const reportedSubCategory = reportPages.map(page => page.subCategory).find(Boolean) ?? '';
  const templateTexts = checkedPoints.map(point => `${point.title} ${point.factText ?? ''} ${point.detail ?? ''}`);
  const recommend = (platform?: ViralPlatform) => {
    const templateSubCategories = category ? readViralTemplateSubCategories(db, { category, platform }) : [];
    const subCategory = inferViralSubCategory({
      category, reportedSubCategory, productName, sellingPointTexts: templateTexts, templateSubCategories,
    }) ?? '';
    return recommendViralTemplates(db, {
      category, subCategory, platform, sellingPointTexts: templateTexts, limit: VIRAL_WRITE_MAX_SCRIPTS,
    });
  };
  const recommendations = recommend();
  const recommendationsByPlatform = new Map(platforms.map(platform => [platform, recommend(platform)]));
  // 口播引用按平台分：只标了别的平台的口播不能拿来要求这个平台逐字写。
  // 有计划台词时引用计划台词，没有时引用清洗后的实际原声（票 06 同一份引用）。
  const voLines: string[] = [];
  const voLinesByPlatform: Partial<Record<ViralPlatform, string[]>> = {};
  for (const platform of VIRAL_PLATFORMS) {
    const lines = platformVoiceLines(catalog.items, platform);
    for (const line of lines) if (!voLines.includes(line)) voLines.push(line);
    voLinesByPlatform[platform] = lines;
  }
  return {
    materials: catalog.items,
    materialRevision: catalog.revision,
    pointsView,
    checkedPoints,
    templateCategory: category,
    recommendationsByPlatform,
    usableTemplates: recommendations.usableCount,
    templateMessage: recommendations.message,
    voLines,
    voLinesByPlatform,
  };
}

function readinessOf(setup: SetupContext): ViralWriteReadiness {
  // 以真实缺口为准，而不是只看口播布尔值：类型待确认、但还没有可用原声引用的
  // 素材也必须拦住写脚本，否则它会静默落成没有逐字引用的文案。
  const missingAnalysisItems = setup.materials.filter(item =>
    item.missing.some(reason => reason.includes('画面分析')));
  const missingSpeechItems = setup.materials.filter(item =>
    item.missing.some(reason => reason.includes('原声识别')));
  const missingAnalysis = missingAnalysisItems.length;
  const missingSpeech = missingSpeechItems.length;
  const locate = (items: typeof setup.materials) => {
    const names = items.slice(0, 5).map(item => `${item.logicalCode}（${item.fileName}）`).join('、');
    return `${names}${items.length > 5 ? ` 等 ${items.length} 段` : ''}`;
  };
  const setupMessages: string[] = [];
  if (!setup.materials.length) setupMessages.push('当前素材池还没有可用素材，请先在「准备素材」导入并分析正式视频');
  if (!setup.checkedPoints.length) setupMessages.push('至少勾选一条卖点才能写脚本');
  if (!setup.usableTemplates) setupMessages.push(setup.templateMessage ?? '模板库没有可用且未停用的模板，请先在设置里导入');
  const messages: string[] = [...setupMessages];
  if (missingAnalysis) messages.push(`还有 ${missingAnalysis} 段可用素材缺画面分析：${locate(missingAnalysisItems)}，请先「分析素材」`);
  if (missingSpeech) messages.push(`还有 ${missingSpeech} 句口播缺原声识别结果：${locate(missingSpeechItems)}，请先「分析素材」`);
  const byAsset = new Map([...missingAnalysisItems, ...missingSpeechItems].map(item => [item.assetId, item]));
  return {
    ok: messages.length === 0,
    messages,
    setupMessages,
    materialGaps: Array.from(byAsset.values(), ({ assetId, logicalCode, fileName, missing }) =>
      ({ assetId, logicalCode, fileName, missing })),
    materialCount: setup.materials.length,
    missingAnalysis,
    missingSpeech,
    checkedPoints: setup.checkedPoints.length,
    usableTemplates: setup.usableTemplates,
    voiceLineCount: setup.voLines.length,
  };
}

/** 正式启动时检查每个所选平台都有可用素材。 */
function platformMessages(setup: SetupContext,
  platformCounts: Record<ViralPlatform, number>): string[] {
  const messages: string[] = [];
  for (const platform of VIRAL_PLATFORMS) {
    if (platformCounts[platform] <= 0) continue;
    if (!setup.materials.some(item => isViralPlatformUsable(item.platforms, platform))) {
      messages.push(`「${platform}」没有可用素材，请先在「准备素材」导入并分析，或检查素材的平台限制`);
    }
    const templates = setup.recommendationsByPlatform.get(platform);
    if (setup.usableTemplates > 0 && !templates?.recommendations.length) {
      messages.push(`「${platform}」${templates?.message ?? '没有可用的爆文模板'}`);
    }
  }
  return messages;
}

function normalizePlatformCounts(input: Partial<Record<ViralPlatform, number>>): Record<ViralPlatform, number> {
  const counts = Object.fromEntries(VIRAL_PLATFORMS.map(platform => [platform, 0])) as Record<ViralPlatform, number>;
  for (const [platform, value] of Object.entries(input ?? {})) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const count = Math.floor(Number(value) || 0);
    if (count < 0 || !Number.isSafeInteger(count)) throw new BatchDomainError('invalid_input', '每个平台写几条必须是非负整数');
    counts[platform] = count;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (total < 1) throw new BatchDomainError('invalid_input', '请至少选一个平台，并写 1 条以上');
  if (total > VIRAL_WRITE_MAX_SCRIPTS) {
    throw new BatchDomainError('invalid_input', `一次最多写 ${VIRAL_WRITE_MAX_SCRIPTS} 条，请分批写`);
  }
  return counts;
}

function normalizeDurations(input: Partial<Record<ViralPlatform, number>> | undefined,
  platformCounts: Record<ViralPlatform, number>): Record<ViralPlatform, number> {
  const durations = { ...VIRAL_DEFAULT_DURATIONS } as Record<ViralPlatform, number>;
  for (const [platform, value] of Object.entries(input ?? {})) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new BatchDomainError('invalid_input', '目标时长必须是正数秒');
    durations[platform] = Math.max(5, Math.min(180, Math.round(seconds)));
  }
  for (const platform of VIRAL_PLATFORMS) {
    if (platformCounts[platform] > 0 && !durations[platform]) {
      throw new BatchDomainError('invalid_input', `「${platform}」缺少目标时长`);
    }
  }
  return durations;
}

function normalizeCopies(input: number | undefined): number {
  const copies = Math.floor(Number(input ?? 1));
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > VIRAL_WRITE_MAX_COPIES_PER_SCRIPT) {
    throw new BatchDomainError('invalid_input', `每条出几份只能是 1～${VIRAL_WRITE_MAX_COPIES_PER_SCRIPT}`);
  }
  return copies;
}

function recordRequest(db: Database.Database, runId: string, kind: ViralCopyRequestKind): void {
  db.transaction(() => {
    const row = db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string } | undefined;
    if (!row) return;
    const stats = requestStatsOf(row.statsJson);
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

function recordPreparationCacheHit(
  db: Database.Database,
  runId: string,
  kind: 'template_analysis' | 'point_filter',
): void {
  db.transaction(() => {
    const row = db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string } | undefined;
    if (!row) return;
    const stats = requestStatsOf(row.statsJson);
    if (kind === 'template_analysis') stats.templateCacheHits += 1;
    else stats.pointFilterCacheHits += 1;
    db.prepare('UPDATE live_mixcut_viral_write_runs SET statsJson=? WHERE id=?').run(JSON.stringify(stats), runId);
  }).immediate();
}

interface CarriedCopyGroup {
  platform: string;
  templateEntryId: string | null;
  focusPointId?: string;
  /** 05：旧稿 notes 回读的主卖点/买家问题；老稿只有 focusPointId 也折算成问题占用。 */
  primaryPointId?: string;
  questionId?: string;
  rows: ScriptRow[];
}

function readCarriedCopies(db: Database.Database, projectId: string, batchId: string): CarriedCopyGroup[] {
  const previous = latestRunRow(db, projectId, batchId);
  if (!previous) return [];
  const rows = db.prepare(`SELECT * FROM live_mixcut_viral_scripts
    WHERE runId=? AND projectId=? AND batchId=? AND status='ready' AND deleted=0
    ORDER BY copyIndex ASC, ordinal ASC, id ASC`).all(previous.id, projectId, batchId) as ScriptRow[];
  const groups = new Map<number, CarriedCopyGroup>();
  for (const row of rows) {
    let group = groups.get(row.copyIndex);
    if (!group) {
      const notes = parseJson<{ focusPointId?: unknown; primaryPointId?: unknown; questionId?: unknown }>(row.notesJson, {});
      const focusPointId = typeof notes.focusPointId === 'string' && notes.focusPointId ? notes.focusPointId : undefined;
      const primaryPointId = typeof notes.primaryPointId === 'string' && notes.primaryPointId
        ? notes.primaryPointId : focusPointId;
      const questionId = typeof notes.questionId === 'string' && notes.questionId
        ? notes.questionId : primaryPointId ? questionIdForPoint(primaryPointId) : undefined;
      group = {
        platform: row.platform,
        templateEntryId: row.templateEntryId,
        focusPointId,
        primaryPointId,
        questionId,
        rows: [],
      };
      groups.set(row.copyIndex, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

function buildPlan(platformCounts: Record<ViralPlatform, number>,
  setup: SetupContext, carried: readonly CarriedCopyGroup[], planVersion?: typeof COPY_PLAN_VERSION): {
    plan: ViralWritePlanItem[];
    templateSnapshots: Record<string, ViralCopyTemplateInput>;
  } {
  const plan: ViralWritePlanItem[] = [];
  const templateSnapshots: Record<string, ViralCopyTemplateInput> = {};
  const usesByTemplate = new Map<string, number>();
  const platformUsesByPlatform = new Map<string, Map<string, number>>();
  const focusUses = new Map<string, number>();
  const planUsage = planVersion && copyPlanUsageFromCarried(carried.map(group => ({
    platform: group.platform, templateEntryId: group.templateEntryId,
    notes: { questionId: group.questionId, primaryPointId: group.primaryPointId, focusPointId: group.focusPointId },
  })));
  for (const group of carried) {
    if (!planUsage && group.platform === '抖音' && group.focusPointId) {
      focusUses.set(group.focusPointId, (focusUses.get(group.focusPointId) ?? 0) + 1);
    }
    if (group.templateEntryId) {
      usesByTemplate.set(group.templateEntryId, (usesByTemplate.get(group.templateEntryId) ?? 0) + 1);
      let perPlatform = platformUsesByPlatform.get(group.platform);
      if (!perPlatform) {
        perPlatform = new Map();
        platformUsesByPlatform.set(group.platform, perPlatform);
      }
      perPlatform.set(group.templateEntryId, (perPlatform.get(group.templateEntryId) ?? 0) + 1);
    }
  }
  const baseIndex = carried.length;
  for (const [platform, { recommendations }] of setup.recommendationsByPlatform) {
    const platformUses = platformUsesByPlatform.get(platform) ?? new Map<string, number>();
    // 05：所有平台都按平台可用的镜头结果轮换主卖点/买家问题，不再只给抖音分配。
    const checkedPoints = copyPointsForPlatform(setup.checkedPoints, setup.materials, platform);
    for (let index = 0; index < platformCounts[platform]; index += 1) {
      // 先用完本平台的候选，再重复；同平台用量相同的普通模板优先挑全批用得少的。
      const { entry } = recommendations.reduce((best, item) => {
        const platformOrder = (platformUses.get(item.entry.id) ?? 0) - (platformUses.get(best.entry.id) ?? 0);
        const kindOrder = Number(best.entry.platform === platform) - Number(item.entry.platform === platform);
        const batchOrder = (usesByTemplate.get(item.entry.id) ?? 0) - (usesByTemplate.get(best.entry.id) ?? 0);
        return (platformOrder || kindOrder || batchOrder) < 0 ? item : best;
      });
      for (const uses of [platformUses, usesByTemplate]) uses.set(entry.id, (uses.get(entry.id) ?? 0) + 1);
      const template = templateSnapshots[entry.id] ??= templateSnapshotOf(entry);
      const planFields = planUsage && assignCopyPlanTopic({
        platform, template, points: checkedPoints, materials: setup.materials, usage: planUsage,
      });
      const focusPointId = platform === '抖音' && isDouyinTemplateCode(entry.scriptCode)
        ? planFields?.primaryPointId ?? assignViralCopyFocus(checkedPoints, template, focusUses) : undefined;
      plan.push({
        copyIndex: baseIndex + plan.length + 1,
        platform,
        templateEntryId: entry.id,
        templateName: entry.name,
        templateFingerprint: entry.contentFingerprint,
        focusPointId,
        ...planFields,
      });
    }
  }
  return { plan, templateSnapshots };
}

function templateSnapshotOf(entry: ViralTemplateEntryView): ViralCopyTemplateInput {
  return {
    id: entry.id,
    scriptCode: entry.scriptCode,
    category: entry.category,
    subCategory: entry.subCategory,
    name: entry.name,
    title: entry.title,
    refText: entry.refText,
    structureText: entry.structureText,
    structureSummary: entry.structureSummary,
    contentFingerprint: entry.contentFingerprint,
  };
}

// ---------------------------------------------------------------------------
// 口播名额预分配：启动事务里一次算完写进计划，执行时每条只读自己的计划项
// ---------------------------------------------------------------------------

/**
 * 按平台建名额池、扣掉旧稿占用，再按计划项顺序给每条脚本至多 1 个名额。
 *
 * 在启动事务里一次算完并随计划持久化：并发执行时各条只读自己的计划项，
 * 不会两条同平台脚本同时抢到同一个编号。没有合适名额的计划项写成 null（纯配音），
 * 旧运行的计划项则保持字段缺失，继续走冻结口播清单的兼容路径。
 */
function preallocatePlanVoiceOvers(plan: ViralWritePlanItem[], input: {
  materials: readonly ViralMaterialItem[];
  checkedPoints: readonly ViralCopySellingPoint[];
  templateSnapshots: Record<string, ViralCopyTemplateInput>;
  carried: readonly CarriedCopyGroup[];
}): void {
  const platforms = [...new Set(plan.map(item => item.platform))];
  for (const platform of platforms) {
    const materials = input.materials.filter(item => isViralPlatformUsable(item.platforms, platform));
    const slots = buildPlatformVoiceSlots(materials, platform);
    const occupied = voiceOccupationsOf(input.carried
      .filter(group => group.platform === platform)
      .map(group => group.rows[0]!), slots);
    const remaining = deductVoiceSlots(slots, occupied);
    const items = plan.filter(item => item.platform === platform);
    const candidates: ViralVoiceCandidate[] = items.map(item => {
      const template = input.templateSnapshots[item.templateEntryId];
      const douyin = isDouyinTemplateCode(template?.scriptCode);
      const point = douyin && item.focusPointId
        ? input.checkedPoints.find(entry => entry.id === item.focusPointId) : undefined;
      return {
        douyin,
        focusPointId: item.focusPointId,
        matchedVoiceLines: point
          ? relatedDouyinVoiceLines(slots.map(slot => slot.line), materials, point.relatedVoiceLines) : undefined,
      };
    });
    const assignments = assignVoiceSlots(remaining, candidates);
    items.forEach((item, index) => { item.voiceOver = assignments[index] ?? null; });
  }
}

// ---------------------------------------------------------------------------
// 读总览 / 读进度
// ---------------------------------------------------------------------------

export function readViralWriteOverview(db: Database.Database, projectId: string, batchId: string): ViralWriteOverview {
  settleInterruptedRun(db, projectId, batchId);
  const setup = collectSetup(db, projectId, batchId);
  const runRow = latestRunRow(db, projectId, batchId);
  const run = runRow ? runFromRow(runRow) : null;
  const scripts = runRow
    ? (db.prepare(`SELECT * FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0
        ORDER BY copyIndex, ordinal`).all(runRow.id) as ScriptRow[]).map(scriptFromRow)
    : [];
  const groups = new Map<string, number>();
  for (const item of setup.materials) {
    if (item.voiceOver) continue;
    const group = item.group || '未分组';
    groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const pointsView = setup.pointsView;
  return {
    readiness: readinessOf(setup),
    sellingPoints: {
      libraryId: pointsView.library?.id ?? null,
      revision: pointsView.library?.revision ?? pointsView.revision,
      total: pointsView.points.length,
      checked: setup.checkedPoints.length,
      points: pointsView.points.slice(0, 200).map(point => ({
        id: point.id, title: point.title, checked: point.checked,
        hasFootage: null,
      })),
    },
    templates: { usableCount: setup.usableTemplates, message: setup.templateMessage },
    material: {
      revision: setup.materialRevision,
      total: setup.materials.length,
      groups: [...groups.entries()].map(([group, count]) => ({ group, count })).sort((left, right) => left.group.localeCompare(right.group, 'zh')),
      voiceLines: setup.voLines.slice(0, 30),
    },
    defaults: {
      platformCounts: { [VIRAL_PLATFORMS[0]]: 1 },
      durations: { ...VIRAL_DEFAULT_DURATIONS },
      copies: 1,
    },
    run,
    scripts,
  };
}

/** 运行中轮询用的轻量进度：只读运行和脚本状态，不重算素材/卖点/模板。 */
export function readViralWriteProgress(db: Database.Database, projectId: string, batchId: string): ViralWriteOverview['run'] {
  settleInterruptedRun(db, projectId, batchId);
  const row = latestRunRow(db, projectId, batchId);
  return row ? runFromRow(row) : null;
}

/** 审稿时只读本次运行的文字和状态，轮询无需重算素材或加载镜头候选。 */
export function readViralDraftReview(db: Database.Database, projectId: string, batchId: string) {
  const run = readViralWriteProgress(db, projectId, batchId);
  const runRow = run ? db.prepare('SELECT frozenJson,templatePlanJson,settingsJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(run.id) as { frozenJson: string; templatePlanJson: string; settingsJson: string } | undefined : undefined;
  const frozenMeta = runRow ? parseJson<{ source?: string; topicPlanRevision?: number }>(runRow.frozenJson, {}) : {};
  const rows = run ? db.prepare(`SELECT id,copyIndex,ordinal,platform,status,title,bodyText,notesJson,errorMessage,callCount,updatedAt
    FROM live_mixcut_viral_scripts WHERE runId=? AND deleted=0 ORDER BY copyIndex,ordinal`).all(run.id) as
    Array<Pick<ViralWriteScriptView, 'id' | 'copyIndex' | 'ordinal' | 'platform'
      | 'status' | 'title' | 'bodyText' | 'errorMessage' | 'updatedAt'> & { notesJson: string; callCount: number }> : [];
  const scripts = rows.map(({ notesJson, callCount, ...row }) => {
    const notes = parseJson<DraftNotes & { manualEdited?: boolean; canUndoRewrite?: boolean }>(notesJson, {});
    return {
      ...row,
      callCount: Number(callCount ?? 0),
      warnings: parseJson<{ warnings?: ViralWriteScriptView['warnings'] }>(notesJson, {}).warnings ?? [],
      manualEdited: notes.manualEdited === true,
      canUndoRewrite: Boolean((notes as { rewritePrevious?: unknown }).rewritePrevious),
      topicPlanId: typeof notes.topicPlanId === 'string' ? notes.topicPlanId : null,
      topicPlanRevision: typeof notes.topicPlanRevision === 'number' ? notes.topicPlanRevision : null,
      attempts: Number(notes.attempts ?? 0) || 0,
    };
  });
  const confirmed = Boolean(run && db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(run.id));
  return {
    run: run && { id: run.id, state: run.state, counts: run.counts, stats: run.stats, callCount: run.callCount,
      message: run.message },
    scripts,
    confirmed,
    savedDraftIds: runRow ? parseJson<{ generationDraft?: { updatedAtById: Record<string, string> } }>(
      runRow.settingsJson, {}).generationDraft?.updatedAtById : undefined,
    source: frozenMeta.source === 'topic-plan' ? 'topic-plan' as const : null,
    topicPlanRevision: typeof frozenMeta.topicPlanRevision === 'number' ? frozenMeta.topicPlanRevision : null,
  };
}

type DraftNotes = Partial<ViralCopyPlanFields> & {
  voiceOver?: ViralVoiceSlot | null;
  warnings?: ViralCopyWarning[];
  planChecks?: ViralCopyWarning[];
  manualEdited?: boolean;
  manualEditedAt?: string;
  topicPlanId?: string;
  topicPlanRevision?: number;
  topicInputFingerprint?: string;
  attempts?: number;
  rewritePrevious?: unknown;
};

/** 保存待确认的全文，同一条文案的份次共用正文与配镜输入。 */
export function editViralDraft(db: Database.Database, projectId: string, batchId: string, input: {
  runId: string; scriptId: string; expectedUpdatedAt: string; text: string; title?: string;
}): ReturnType<typeof readViralDraftReview> {
  const text = input.text.replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new BatchDomainError('invalid_input', '脚本文案不能为空');
  if (text.length > 32_767) throw new BatchDomainError('invalid_input', '脚本文案不能超过 32,767 字');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    throw new BatchDomainError('invalid_input', '文案里有不能保存的控制字符');
  }
  const nextTitle = input.title === undefined ? undefined : input.title.replace(/\r\n?/g, '\n').trim();
  if (nextTitle !== undefined) {
    if (!nextTitle) throw new BatchDomainError('invalid_input', '标题不能为空');
    if (nextTitle.length > 200) throw new BatchDomainError('invalid_input', '标题不能超过 200 字');
    if (/[\u0000-\u001f]/.test(nextTitle)) throw new BatchDomainError('invalid_input', '标题里有不能保存的控制字符');
  }
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const run = latestRunRow(db, projectId, batchId);
    if (run?.id !== input.runId) throw new BatchDomainError('conflict', '写作批次已更新，请重新打开审脚本表');
    if (run.state === 'running') throw new BatchDomainError('conflict', '这批脚本还在写，等写完后再修改');
    if (db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(run.id)) {
      throw new BatchDomainError('conflict', '脚本已确认，请刷新后在审脚本表修改');
    }
    const target = db.prepare(`SELECT copyIndex,title,bodyText,linesJson,updatedAt FROM live_mixcut_viral_scripts
      WHERE id=? AND runId=? AND status='ready' AND deleted=0`).get(input.scriptId, run.id) as
      Pick<ScriptRow, 'copyIndex' | 'title' | 'bodyText' | 'linesJson' | 'updatedAt'> | undefined;
    if (!target) throw new BatchDomainError('not_found', '这条稿已不在当前审脚本表，请刷新后重试');
    if (text === target.bodyText && (nextTitle === undefined || nextTitle === target.title)) return;
    if (target.updatedAt !== input.expectedUpdatedAt) {
      throw new BatchDomainError('conflict', '这条稿已在其他窗口更新，请刷新后重新编辑');
    }

    const previous = parseJson<ViralCopyLine[]>(target.linesJson, []);
    const { changes } = alignFormulaScriptLines({ nextText: text,
      previous: previous.map((line, index) => ({ id: String(index), text: line.text, codes: [] })) });
    const editedLineIndexes: number[] = [];
    const lines: ViralCopyLine[] = changes.filter(change => change.kind !== 'deleted' && change.text.trim())
      .map((change, position) => {
        const prior = change.previous ? previous[Number(change.previous.id)] : undefined;
        const sameWords = !!prior && lineKey(change.text) === lineKey(prior.text);
        if (prior?.text !== change.text || prior?.index !== position + 1) editedLineIndexes.push(position + 1);
        return {
          index: position + 1,
          text: change.text.trim(),
          paragraph: prior?.paragraph ?? '',
          sellingPointIds: prior?.sellingPointIds ?? [],
          isVoiceOver: sameWords && !!prior.isVoiceOver,
          voIndex: sameWords ? prior.voIndex : null,
          ...(prior?.evidenceRefs ? { evidenceRefs: prior.evidenceRefs } : {}),
          // 对齐到原句的修改继续对照原证据检查方向，新增句没有原引用。
          ...(prior?.actionRefs ? { actionRefs: prior.actionRefs } : {}),
        };
      });
    const updatedAt = new Date(Math.max(Date.now(), (Date.parse(target.updatedAt) || 0) + 1)).toISOString();
    if (lines.length < previous.length) editedLineIndexes.push(lines.length);
    const copies = db.prepare(`SELECT id,notesJson,platform FROM live_mixcut_viral_scripts
      WHERE runId=? AND copyIndex=? AND status='ready' AND deleted=0`).all(run.id, target.copyIndex) as
      Pick<ScriptRow, 'id' | 'notesJson' | 'platform'>[];
    const update = db.prepare('UPDATE live_mixcut_viral_scripts SET title=?,bodyText=?,linesJson=?,notesJson=?,updatedAt=? WHERE id=?');
    const linesJson = JSON.stringify(lines);
    const planItem = parseJson<ViralWritePlanItem[]>(run.templatePlanJson, []).find(item => item.copyIndex === target.copyIndex);
    const notes = parseJson<DraftNotes>(copies[0]!.notesJson, {});
    const plan = copyPlanForReview(planItem, notes);
    // 另一处修改不能清掉尚未修复的口播提醒。移动的行已由上面的对齐结果包含。
    for (const warning of notes.planChecks ?? []) {
      if (warning.code === 'draft_edit' && warning.lineIndex !== undefined) editedLineIndexes.push(warning.lineIndex);
    }
    const frozen = plan ? parseJson<Partial<ViralWriteFrozen>>(run.frozenJson, {}) : null;
    const platform = copies[0]!.platform as ViralPlatform;
    const checked = plan && revalidateViralCopyLines({
      lines, editedLineIndexes, plan, previousBodyText: target.bodyText,
      assignedVoiceLine: notes.voiceOver?.line, knownVoiceLines: frozen?.voLinesByPlatform?.[platform] ?? frozen?.voLines,
    });
    for (const row of copies) {
      let notesJson = voiceNotesAfterEdit(row.notesJson, text);
      // 人工修改（正文或标题）标记随稿持久化：后续重新写稿/覆盖范围保护据此识别手改稿。
      notesJson = JSON.stringify({
        ...parseJson<DraftNotes>(notesJson, {}), manualEdited: true, manualEditedAt: updatedAt,
      });
      if (checked) {
        const current = parseJson<DraftNotes>(notesJson, {});
        const oldCodes = new Set(current.planChecks?.map(warning => warning.code));
        const retained = (current.warnings ?? []).filter(warning =>
          !oldCodes.has(warning.code) && warning.code !== 'weak_cta' && warning.code !== 'copy_continuity_repaired');
        const planChecks = [...checked.planBlocking, ...checked.planWarnings];
        for (const { lineIndex, flag, fromPlan } of checked.flags) {
          if (!fromPlan) {
            planChecks.push({ code: 'draft_edit', lineIndex, level: 'yellow', message: `第 ${lineIndex} 行：${flag.text}` });
          }
        }
        notesJson = JSON.stringify({ ...current, planChecks, warnings: [...retained, ...planChecks],
          actionRefs: checked.actionRefs, ending: { ...current.ending, text: lines.at(-1)?.text ?? '' } });
      }
      update.run(nextTitle ?? target.title, text, linesJson, notesJson, updatedAt, row.id);
    }
  }).immediate();
  return readViralDraftReview(db, projectId, batchId);
}

/** 手动删除审脚本表里的一条脚本；删掉后不再参与后续生成，也不会被自动带入下一轮追加。 */
export function deleteViralDraft(db: Database.Database, projectId: string, batchId: string, input: {
  runId: string; scriptId: string;
}): ReturnType<typeof readViralDraftReview> {
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const run = latestRunRow(db, projectId, batchId);
    if (run?.id !== input.runId) throw new BatchDomainError('conflict', '写作批次已更新，请重新打开审脚本表');
    if (run.state === 'running') throw new BatchDomainError('conflict', '这批脚本还在写，等写完或停止后再删除');
    if (db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(run.id)) {
      throw new BatchDomainError('conflict', '脚本已确认，请刷新后查看审脚本表');
    }
    const target = db.prepare(`SELECT id,copyIndex,status FROM live_mixcut_viral_scripts
      WHERE id=? AND runId=? AND deleted=0`).get(input.scriptId, run.id) as
      Pick<ScriptRow, 'id' | 'copyIndex' | 'status'> | undefined;
    if (!target) throw new BatchDomainError('not_found', '这条稿已不在当前审脚本表，请刷新后重试');
    if (target.status === 'writing') throw new BatchDomainError('conflict', '这条脚本正在写，请先停止再删除');

    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_scripts SET deleted=1,status='deleted',updatedAt=?
      WHERE id=? AND runId=?`).run(now, target.id, run.id);
    const remainingFailed = db.prepare(`SELECT 1 FROM live_mixcut_viral_scripts
      WHERE runId=? AND copyIndex=? AND deleted=0 AND status='failed' LIMIT 1`).get(run.id, target.copyIndex);
    const errors = remainingFailed
      ? parseJson<ViralWriteRunError[]>(run.errorsJson, [])
      : parseJson<ViralWriteRunError[]>(run.errorsJson, []).filter(error => error.copyIndex !== target.copyIndex);
    const counts = recomputeCounts(db, run.id);
    const message = counts.total === 0
      ? '当前没有脚本，返回准备脚本可以重新生成'
      : counts.failed > 0
        ? `已保留 ${counts.ready} 条，${counts.failed} 条失败，可单条重试或删除`
        : counts.queued > 0
          ? `已保留 ${counts.ready} 条，还有 ${counts.queued} 条排队未写`
          : `已保留 ${counts.ready} 条脚本`;
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET countsJson=?,errorsJson=?,message=?,updatedAt=?
      WHERE id=?`).run(JSON.stringify(counts), JSON.stringify(errors), message, now, run.id);
  }).immediate();
  return readViralDraftReview(db, projectId, batchId);
}

/** 手动清空当前审脚本表里全部未确认脚本。 */
export function clearViralDrafts(db: Database.Database, projectId: string, batchId: string, input: {
  runId: string;
}): ReturnType<typeof readViralDraftReview> {
  db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const run = latestRunRow(db, projectId, batchId);
    if (run?.id !== input.runId) throw new BatchDomainError('conflict', '写作批次已更新，请重新打开审脚本表');
    if (run.state === 'running') throw new BatchDomainError('conflict', '这批脚本还在写，等写完或停止后再清空');
    if (db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(run.id)) {
      throw new BatchDomainError('conflict', '脚本已确认，不能直接清空');
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_scripts SET deleted=1,status='deleted',updatedAt=?
      WHERE runId=? AND deleted=0`).run(now, run.id);
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET countsJson=?,errorsJson='[]',message=?,updatedAt=?
      WHERE id=?`).run(JSON.stringify(emptyCounts()), '已清空本批脚本，返回准备脚本可以重新生成', now, run.id);
  }).immediate();
  return readViralDraftReview(db, projectId, batchId);
}

// ---------------------------------------------------------------------------
// 开始 / 停止 / 继续 / 重试
// ---------------------------------------------------------------------------

interface ActiveRun {
  controller: AbortController;
  promise: Promise<void>;
}

const activeRuns = new WeakMap<Database.Database, Map<string, ActiveRun>>();

function activeMap(db: Database.Database): Map<string, ActiveRun> {
  let map = activeRuns.get(db);
  if (!map) { map = new Map(); activeRuns.set(db, map); }
  return map;
}

function assertNoRunningRun(db: Database.Database, projectId: string, batchId: string): void {
  const threshold = new Date(Date.now() - RUN_LEASE_MS).toISOString();
  const row = db.prepare(`SELECT id FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? AND state='running' AND updatedAt>? LIMIT 1`)
    .get(projectId, batchId, threshold) as { id: string } | undefined;
  if (row) throw new BatchDomainError('conflict', '这个批次正在写脚本，请等待完成或先停止');
}

function insertRun(db: Database.Database, projectId: string, batchId: string, input: {
  planVersion?: typeof COPY_PLAN_VERSION;
  setup: SetupContext; platformCounts: Record<ViralPlatform, number>; durations: Record<ViralPlatform, number>;
  copies: number; model: TextJsonModel; providerId: string; plan: ViralWritePlanItem[];
  templateSnapshots: Record<string, ViralCopyTemplateInput>; carried: readonly CarriedCopyGroup[];
}): string {
  const runId = randomUUID();
  const now = new Date().toISOString();
  const settings: ViralWriteSettingsSnapshot = {
    ...(input.planVersion ? { planVersion: input.planVersion } : {}),
    platformCounts: input.platformCounts,
    durations: input.durations,
    copies: input.copies,
    providerId: input.providerId,
    model: { providerId: input.model.id, providerName: input.model.name, model: input.model.model },
    totalScripts: input.carried.length + input.plan.length,
  };
  const { templateSnapshots } = input;
  const frozen: ViralWriteFrozen = {
    structureVersion: input.planVersion ? 'viral-write-frozen/3' : 'viral-write-frozen/2',
    ...(input.planVersion ? { planVersion: input.planVersion } : {}),
    sellingPointLibraryId: input.setup.pointsView.library?.id ?? null,
    sellingPointRevision: input.setup.pointsView.library?.revision ?? input.setup.pointsView.revision,
    points: input.setup.checkedPoints.map(point => {
      if (input.planVersion) return { ...point };
      const { id, title, factText, detail, limits, hasFootage, materialCodes, relatedVoiceLines } = point;
      return { id, title, factText, detail, hasFootage, materialCodes, relatedVoiceLines,
        limits: limits?.map(limit => typeof limit === 'string' ? limit : limit.text) };
    }),
    materialRevision: input.setup.materialRevision,
    materialSnapshot: createViralMaterialSnapshot({
      revision: input.setup.materialRevision,
      platform: null,
      items: input.setup.materials,
    }, new Date(now), input.planVersion ? undefined : LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION),
    voLines: input.setup.voLines,
    voLinesByPlatform: input.setup.voLinesByPlatform,
    copies: input.copies,
    durations: input.durations,
    platformCounts: input.platformCounts,
    model: { providerId: input.model.id, providerName: input.model.name, model: input.model.model },
    promptVersion: input.planVersion ? VIRAL_COPY_PROMPT_VERSION : LEGACY_COPY_PROMPT_VERSION,
    templateSnapshots,
    templateCategory: input.setup.templateCategory,
  };
  const counts: ViralWriteCounts = {
    total: input.carried.length + input.plan.length,
    ready: input.carried.length,
    failed: 0,
    queued: input.plan.length,
    writing: 0,
  };
  db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,
     countsJson,errorsJson,callCount,statsJson,message,startedAt,updatedAt)
    VALUES (?,?,?,?,'running','queued',?,?,?,?,'[]',0,'{}',NULL,?,?)`).run(
    runId, projectId, batchId, frozen.sellingPointLibraryId,
    JSON.stringify(settings), JSON.stringify(frozen), JSON.stringify(input.plan),
    JSON.stringify(counts), now, now,
  );
  const insertCarried = db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,arrangementJson,needsRerank,deleted,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,'ready',?,?,?,?,?,?,NULL,'{}',0,0,?,?)`);
  input.carried.forEach((group, groupIndex) => {
    const copyIndex = groupIndex + 1;
    for (const row of group.rows) {
      insertCarried.run(
        randomUUID(), runId, projectId, batchId, row.templateEntryId, row.templateSnapshotJson,
        row.platform, copyIndex, row.ordinal, row.title, row.coverTitleJson, row.bodyText,
        row.linesJson, row.notesJson, row.callCount, row.createdAt, row.updatedAt,
      );
    }
  });
  const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,'queued','','{"primary":"","secondary":""}','','[]','{}',0,NULL,?,?)`);
  for (const item of input.plan) {
    const template = templateSnapshots[item.templateEntryId];
    for (let ordinal = 0; ordinal < input.copies; ordinal += 1) {
      insertScript.run(randomUUID(), runId, projectId, batchId, item.templateEntryId,
        JSON.stringify(template ?? {}), item.platform, item.copyIndex, ordinal, now, now);
    }
  }
  return runId;
}

/** 开始一次批次级运行：前置检查 → 冻结 → 继承未删除的已有脚本并追加新排队行 → 开始写，等全部结束再返回。 */
export async function startViralWriteRun(db: Database.Database, projectId: string, batchId: string,
  input: ViralWriteSettingsInput, model: TextJsonModel, signal?: AbortSignal): Promise<ViralWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  signal?.throwIfAborted();
  if (input.planVersion !== undefined && input.planVersion !== COPY_PLAN_VERSION) {
    throw new BatchDomainError('invalid_input', '不支持的写稿计划版本');
  }
  const platformCounts = normalizePlatformCounts(input.platformCounts);
  const copies = normalizeCopies(input.copies);
  const durations = normalizeDurations(input.durations, platformCounts);
  const platforms = VIRAL_PLATFORMS.filter(platform => platformCounts[platform] > 0);
  const mode = input.mode === 'replace' ? 'replace' : 'append';
  const runId = db.transaction(() => {
    const setup = collectSetup(db, projectId, batchId,
      { id: model.id, name: model.name, model: model.model }, platforms);
    const messages = [...readinessOf(setup).messages, ...platformMessages(setup, platformCounts)];
    if (messages.length) throw new BatchDomainError('invalid_input', messages.join('；'));
    assertNoRunningRun(db, projectId, batchId);
    const carried = mode === 'append' ? readCarriedCopies(db, projectId, batchId) : [];
    const { plan, templateSnapshots } = buildPlan(platformCounts, setup, carried, input.planVersion);
    preallocatePlanVoiceOvers(plan, { materials: setup.materials, checkedPoints: setup.checkedPoints,
      templateSnapshots, carried });
    return insertRun(db, projectId, batchId, { setup, platformCounts, durations, copies, model,
      providerId: input.providerId, plan, templateSnapshots, carried, planVersion: input.planVersion });
  }).immediate();

  await executeRun(db, projectId, batchId, runId, model, signal);
  return readViralWriteOverview(db, projectId, batchId);
}

export function cancelViralWriteRun(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }): ViralWriteOverview {
  db.transaction(() => {
    const run = runRowById(db, projectId, batchId, input.runId);
    if (run.state !== 'running') throw new BatchDomainError('conflict', '这次运行已经结束，不用停止');
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='cancelled',message=?,updatedAt=?
      WHERE id=? AND state='running'`)
      .run('已停止，已写好的保留；点「继续写」只补没写完的', now, run.id);
    db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=?
      WHERE runId=? AND status='writing' AND deleted=0`).run(now, run.id);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
      .run(JSON.stringify(recomputeCounts(db, run.id)), run.id);
  }).immediate();
  activeMap(db).get(input.runId)?.controller.abort(new Error('写脚本已停止'));
  return readViralWriteOverview(db, projectId, batchId);
}

/** 继续：只补没写完（排队）的文案，已写好的和失败的都不动。 */
export async function continueViralWriteRun(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string }, model: TextJsonModel, signal?: AbortSignal): Promise<ViralWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  runRowById(db, projectId, batchId, input.runId);
  const queued = db.prepare(`SELECT DISTINCT copyIndex FROM live_mixcut_viral_scripts
    WHERE runId=? AND status='queued' AND deleted=0 ORDER BY copyIndex`).all(input.runId) as Array<{ copyIndex: number }>;
  if (!queued.length) throw new BatchDomainError('invalid_input', '没有没写完的文案；失败的请用「重试」');
  db.transaction(() => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
      WHERE id=?`).run(now, input.runId);
  }).immediate();
  await executeRun(db, projectId, batchId, input.runId, model, signal,
    queued.map(row => row.copyIndex));
  return readViralWriteOverview(db, projectId, batchId);
}

/** 单条重试：把这一条的所有份次放回排队，只重写这一条。 */
export async function retryViralCopy(db: Database.Database, projectId: string, batchId: string,
  input: { runId: string; copyIndex: number }, model: TextJsonModel, signal?: AbortSignal): Promise<ViralWriteOverview> {
  if (processLifecycle.shuttingDown) throw new BatchDomainError('conflict', '实拍服务正在退出，请重启后继续');
  const run = runRowById(db, projectId, batchId, input.runId);
  const rows = db.prepare(`SELECT id,status FROM live_mixcut_viral_scripts WHERE runId=? AND copyIndex=? AND deleted=0`)
    .all(run.id, input.copyIndex) as Array<{ id: string; status: string }>;
  if (!rows.length) throw new BatchDomainError('not_found', '这条文案不存在');
  if (rows.some(row => row.status === 'writing')) throw new BatchDomainError('conflict', '这条文案正在写，请稍等');
  db.transaction(() => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',errorMessage=NULL,updatedAt=?
      WHERE runId=? AND copyIndex=? AND deleted=0`).run(now, run.id, input.copyIndex);
    // 重试也把运行状态拉回 running，界面才有进度可看。
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
      WHERE id=?`).run(now, run.id);
    const errors = parseJson<ViralWriteRunError[]>(run.errorsJson, [])
      .filter(error => error.copyIndex !== input.copyIndex);
    db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=? WHERE id=?')
      .run(JSON.stringify(errors), run.id);
  }).immediate();
  await executeRun(db, projectId, batchId, run.id, model, signal, [input.copyIndex]);
  return readViralWriteOverview(db, projectId, batchId);
}

// ---------------------------------------------------------------------------
// 执行：按供应商自适应并发；单条失败不影响其他条；停止时把写到一半放回排队
// ---------------------------------------------------------------------------

class AdaptiveCopyLimiter {
  limit: number;
  private successStreak = 0;
  // 写一条文案会等待共享准备结果或退避。只有真正发出的请求占用请求名额。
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

const providerLimiters = new Map<string, AdaptiveCopyLimiter>();

function limiterForProvider(providerId: string): AdaptiveCopyLimiter {
  let limiter = providerLimiters.get(providerId);
  if (!limiter) {
    limiter = new AdaptiveCopyLimiter(VIRAL_WRITE_DEFAULT_CONCURRENCY);
    providerLimiters.set(providerId, limiter);
  }
  return limiter;
}

export function currentViralWriteConcurrency(providerId: string): number {
  return providerLimiters.get(providerId)?.limit ?? VIRAL_WRITE_DEFAULT_CONCURRENCY;
}

async function runAdaptivePool<T>(
  items: readonly T[],
  scriptPermits: AnalysisPermitPool,
  signal: AbortSignal,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(items.length, VIRAL_WRITE_MAX_CONCURRENCY) }, async () => {
    while (true) {
      await scriptPermits.acquire(signal);
      if (cursor >= items.length) {
        scriptPermits.release();
        return;
      }
      const item = items[cursor];
      cursor += 1;
      try {
        await worker(item);
      } finally {
        scriptPermits.release();
      }
    }
  });
  // 在飞请求也收尾后才能解除运行锁，避免取消后的旧回调改写续写状态。
  const settled = await Promise.allSettled(runners);
  const failure = settled.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /abort|停止/i.test(error.message));
}

function recomputeCounts(db: Database.Database, runId: string): ViralWriteCounts {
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

interface CopyTask {
  copyIndex: number;
  planItem: ViralWritePlanItem;
  template: ViralCopyTemplateInput;
}

function taskOf(run: ViralWriteFrozen, planItem: ViralWritePlanItem): CopyTask {
  const template = run.templateSnapshots?.[planItem.templateEntryId];
  if (!template) throw new BatchDomainError('invalid_input', '模板快照缺失，这次运行无法继续，请重新开始');
  return { copyIndex: planItem.copyIndex, planItem, template };
}

async function executeRun(db: Database.Database, projectId: string, batchId: string, runId: string,
  model: TextJsonModel, externalSignal?: AbortSignal, onlyCopyIndexes?: number[]): Promise<void> {
  const existing = activeMap(db).get(runId);
  if (existing) { await existing.promise; return; }
  const controller = new AbortController();
  const signal = externalSignal
    ? AbortSignal.any([controller.signal, externalSignal])
    : controller.signal;
  processLifecycle.requestControllers.add(controller);
  const promise = (async () => {
    const heartbeat = setInterval(() => {
      db.prepare(`UPDATE live_mixcut_viral_write_runs SET updatedAt=? WHERE id=? AND state='running'`)
        .run(new Date().toISOString(), runId);
    }, 20_000);
    try {
      const runRow = db.prepare('SELECT * FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as RunRow;
      const frozen = parseJson<ViralWriteFrozen>(runRow.frozenJson, {} as ViralWriteFrozen);
      const plan = parseJson<ViralWritePlanItem[]>(runRow.templatePlanJson, []);
      const allowed = onlyCopyIndexes ? new Set(onlyCopyIndexes) : null;
      // 只写排队中的文案；已写好的、失败的不动。
      const queuedRows = db.prepare(`SELECT copyIndex FROM live_mixcut_viral_scripts
        WHERE runId=? AND status='queued' AND deleted=0 GROUP BY copyIndex ORDER BY copyIndex`)
        .all(runId) as Array<{ copyIndex: number }>;
      const queued = new Set(queuedRows.map(row => row.copyIndex));
      const tasks = plan.filter(item => queued.has(item.copyIndex)
        && (!allowed || allowed.has(item.copyIndex)))
        .map(item => taskOf(frozen, item));

      db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='running',phase='writing',message=NULL,updatedAt=?
        WHERE id=? AND state IN ('running','cancelled','failed','completed')`).run(new Date().toISOString(), runId);

      const frozenMaterialSnapshot = isViralMaterialSnapshot(frozen.materialSnapshot)
        ? frozen.materialSnapshot : null;
      const materialsByPlatform = new Map<ViralPlatform, ViralMaterialItem[]>();
      const materialsFor = (platform: ViralPlatform): ViralMaterialItem[] => {
        let items = materialsByPlatform.get(platform);
        if (!items) {
          items = frozenMaterialSnapshot
            ? frozenMaterialSnapshot.items.filter(item => isViralPlatformUsable(item.platforms, platform))
            // v1 运行的旧快照没有完整素材事实，只能沿用当时的兼容读取路径。
            : readViralMaterialCatalog(db, projectId, batchId, { platform }).items;
          materialsByPlatform.set(platform, items);
        }
        return items;
      };
      const styleCache = {
        read: (cacheInput: { templateFingerprint: string; modelIdentity: unknown }) =>
          readViralTemplateStyleCache<ViralCopyStyleAnalysis>(db, cacheInput.templateFingerprint,
            cacheInput.modelIdentity)?.analysis ?? null,
        write: (cacheInput: { templateFingerprint: string; modelIdentity: unknown; analysis: ViralCopyStyleAnalysis }) => {
          writeViralTemplateStyleCache(db, cacheInput);
        },
      };
      const pointFilterCache = {
        read: (cacheInput: { key: string; templateFingerprint: string; modelIdentity: unknown }) =>
          readViralPointFilterCache(db, cacheInput),
        write: (cacheInput: { key: string; templateFingerprint: string; modelIdentity: unknown;
          result: { pointIds: string[]; degraded: boolean } }) => {
          writeViralPointFilterCache(db, cacheInput);
        },
      };
      const preparationFlights = new Map<string, Promise<unknown>>();
      const singleFlight = <T>(key: string, task: () => Promise<T>): Promise<T> => {
        const existing = preparationFlights.get(key);
        if (existing) return existing as Promise<T>;
        const pending = task().finally(() => preparationFlights.delete(key));
        preparationFlights.set(key, pending);
        return pending;
      };
      const limiter = limiterForProvider(model.id);
      // 整批判重：本批已成功文案的正文；并发时提交前还会再查一次，避免两条同时写出去。
      const readyRows = db.prepare(`SELECT copyIndex,bodyText,title,templateEntryId FROM live_mixcut_viral_scripts
        WHERE runId=? AND status='ready' AND ordinal=0 AND deleted=0`).all(runId) as Array<{ copyIndex: number; bodyText: string; title: string; templateEntryId: string | null }>;
      const batchTexts = readyRows.map(row => row.bodyText).filter(Boolean);
      const usedTitles = readyRows.map(row => row.title).filter(Boolean);

      await runAdaptivePool(tasks, limiter.scripts, signal, async (task) => {
        if (signal.aborted) throw signal.reason ?? new Error('aborted');
        const { copyIndex, planItem, template } = task;
        const platform = planItem.platform;
        const now = new Date().toISOString();
        db.prepare(`UPDATE live_mixcut_viral_scripts SET status='writing',updatedAt=?
          WHERE runId=? AND copyIndex=? AND deleted=0`).run(now, runId, copyIndex);
        db.prepare('UPDATE live_mixcut_viral_write_runs SET countsJson=? WHERE id=?')
          .run(JSON.stringify(recomputeCounts(db, runId)), runId);
        try {
          const result = await writeViralCopy({
            template,
            platform,
            durationSec: Number(frozen.durations?.[platform] ?? VIRAL_DEFAULT_DURATIONS[platform]),
            sellingPoints: frozen.points ?? [],
            focusPointId: planItem.focusPointId,
            ...(planItem.planVersion === COPY_PLAN_VERSION ? {
              planVersion: planItem.planVersion,
              primaryPointId: planItem.primaryPointId,
              buyerQuestion: planItem.buyerQuestion,
              evidenceRefs: planItem.evidenceRefs,
              candidateActions: planItem.candidateActions,
              ending: planItem.ending,
              coverage: planItem.coverage,
            } : {}),
            materials: materialsFor(platform),
            voLines: frozen.voLinesByPlatform?.[platform] ?? frozen.voLines ?? [],
            // 计划项里存了预分配就只按这一句写（null = 纯配音）；旧运行没有字段则继续按冻结清单。
            ...(Object.prototype.hasOwnProperty.call(planItem, 'voiceOver')
              ? { voiceOverAssignment: planItem.voiceOver ?? null }
              : {}),
            sellingPointRevision: frozen.sellingPointRevision,
            materialRevision: frozen.materialRevision,
            batchTexts: [...batchTexts],
            usedTitles: [...usedTitles],
            // 同一模板的多条是变体：把已写好的同模板文案给首稿，要求换钩子、开头、主卖点和结尾。
            siblingVariants: readyRows
              .filter(row => row.templateEntryId === planItem.templateEntryId && row.bodyText)
              .map(row => ({ title: row.title, excerpt: row.bodyText.slice(0, 500) })),
          }, {
            model,
            signal,
            styleCache,
            pointFilterCache,
            singleFlight,
            requestPermits: limiter.requests,
            onRequest: kind => recordRequest(db, runId, kind),
            onPreparationCacheHit: kind => recordPreparationCacheHit(db, runId, kind),
            onConcurrencySignal: status => {
              if (status === 'throttle') limiter.throttle();
              else limiter.success();
            },
            maxCalls: COPY_MAX_CALLS,
          });
          // 并发窗口里另外两条可能刚写完：提交前再查一次整批判重，绝不让两条太像的文案同时落库。
          if (batchTexts.some(existing => copiesTooSimilar(result.bodyText, existing, frozen.voLines ?? []))) {
            throw new ViralCopyError('duplicate_copy', '这条文案和本批已有文案太像，请重试', result.callCount);
          }
          const updatedAt = new Date().toISOString();
          const noteJson = JSON.stringify({
            note: result.note,
            warnings: result.warnings,
            noteMissing: result.noteMissing,
            style: result.style,
            charCount: result.charCount,
            targetChars: result.targetChars,
            focusPointId: planItem.focusPointId,
            // 记下这条实际占用的口播编号，后续追加和补写据此精确扣减；没有采用就记 null（名额释放）。
            // 旧运行没有预分配字段，保持不写，让后面的占用按正文逐字匹配。
            ...(planItem.voiceOver === undefined ? {}
              : { voiceOver: result.voiceOverAdopted ? planItem.voiceOver : null }),
            // 05：计划回读——问题/主卖点/证据/动作/结尾/检查结果随稿落 notesJson；旧运行缺这些字段仍按旧结构读。
            ...(result.planVersion ? {
              planVersion: result.planVersion,
              primaryPointId: planItem.primaryPointId,
              questionId: result.buyerQuestion?.id,
              buyerQuestion: result.buyerQuestion,
              evidenceRefs: result.evidenceRefs,
              // 追加运行不复制原 templatePlanJson，随稿保留引用过的动作供后续改稿核对。
              candidateActions: planItem.candidateActions?.filter(action => result.actionRefs?.some(ref => ref.candidateId === action.id)),
              actionRefs: result.actionRefs,
              ending: result.ending,
              planChecks: result.planChecks ?? [],
              ...(planItem.coverage ? { coverage: planItem.coverage } : {}),
            } : {}),
          });
          db.prepare(`UPDATE live_mixcut_viral_scripts SET status='ready',title=?,coverTitleJson=?,bodyText=?,
            linesJson=?,notesJson=?,callCount=?,errorMessage=NULL,updatedAt=?
            WHERE runId=? AND copyIndex=? AND deleted=0`).run(
            result.title, JSON.stringify(result.coverTitleParts), result.bodyText, JSON.stringify(result.lines),
            noteJson, 0, updatedAt, runId, copyIndex,
          );
          // 调用次数记在第一份上，其他份次是同一文案、不额外调用。
          db.prepare(`UPDATE live_mixcut_viral_scripts SET callCount=? WHERE runId=? AND copyIndex=? AND ordinal=0 AND deleted=0`)
            .run(result.callCount, runId, copyIndex);
          batchTexts.push(result.bodyText);
          usedTitles.push(result.title);
          readyRows.push({ copyIndex, bodyText: result.bodyText, title: result.title, templateEntryId: planItem.templateEntryId });
          const errors = parseJson<ViralWriteRunError[]>(
            (db.prepare('SELECT errorsJson FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as { errorsJson: string }).errorsJson, [])
            .filter(error => error.copyIndex !== copyIndex);
          db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=?,countsJson=? WHERE id=?').run(
            JSON.stringify(errors), JSON.stringify(recomputeCounts(db, runId)), runId,
          );
        } catch (error) {
          if (signal.aborted || isAbortError(error)) {
            // 停止：写到一半的放回排队，继续时重写这一条。
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',updatedAt=?
              WHERE runId=? AND copyIndex=? AND status='writing' AND deleted=0`).run(new Date().toISOString(), runId, copyIndex);
            throw error;
          }
          if (error instanceof ViralCopyError) {
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,callCount=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(error.message, error.callCount, new Date().toISOString(), runId, copyIndex);
            recordError(db, runId, copyIndex, platform, error.code, error.message);
          } else if (error instanceof BatchDomainError) {
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(error.message, new Date().toISOString(), runId, copyIndex);
            recordError(db, runId, copyIndex, platform, error.code, error.message);
          } else {
            const message = describeViralModelFailure(model, error);
            db.prepare(`UPDATE live_mixcut_viral_scripts SET status='failed',errorMessage=?,updatedAt=?
              WHERE runId=? AND copyIndex=? AND deleted=0`).run(message, new Date().toISOString(), runId, copyIndex);
            recordError(db, runId, copyIndex, platform, 'model_failed', message);
          }
        }
      });
      // 正常跑完：按行的真实状态收尾。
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
          ? `写脚本失败：${error.message}`
          : `写脚本失败：${describeViralModelFailure(model, error)}`;
        db.prepare(`UPDATE live_mixcut_viral_write_runs SET state='failed',message=?,countsJson=?,updatedAt=?
          WHERE id=? AND state='running'`).run(
          message,
          JSON.stringify(recomputeCounts(db, runId)), new Date().toISOString(), runId,
        );
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
    const counts = recomputeCounts(db, runId);
    const now = new Date().toISOString();
    const stats = requestStatsOf((db.prepare('SELECT statsJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(runId) as { statsJson: string }).statsJson);
    const statsText = `实际请求 ${stats.total} 次（首稿 ${stats.drafts}、空稿重取 ${stats.draftRefetches}、`
      + `修补 ${stats.repairs}、模板拆解 ${stats.templateAnalyses}、卖点筛选 ${stats.pointFilters}、`
      + `网络重试 ${stats.networkRetries}）`;
    const message = counts.failed > 0
      ? `已写完 ${counts.ready} 条，${counts.failed} 条失败，可单条重试；${counts.queued + counts.writing} 条还没写。${statsText}`
      : `已写完 ${counts.ready} 条。${statsText}`;
    const state: ViralWriteRunView['state'] = counts.ready > 0 || counts.failed === 0 ? 'completed' : 'failed';
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET state=?,phase='done',countsJson=?,message=?,updatedAt=?
      WHERE id=? AND state='running'`).run(state, JSON.stringify(counts), message, now, runId);
  })().finally(() => {
    activeMap(db).delete(runId);
    processLifecycle.requestControllers.delete(controller);
  });
  activeMap(db).set(runId, { controller, promise });
  try {
    await promise;
  } finally {
    activeMap(db).delete(runId);
  }
}

function recordError(db: Database.Database, runId: string, copyIndex: number, platform: string,
  code: string, message: string): void {
  const row = db.prepare('SELECT errorsJson FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as { errorsJson: string } | undefined;
  if (!row) return;
  const errors = parseJson<ViralWriteRunError[]>(row.errorsJson, [])
    .filter(error => error.copyIndex !== copyIndex);
  errors.push({ copyIndex, platform, code, message });
  errors.sort((left, right) => left.copyIndex - right.copyIndex);
  db.prepare('UPDATE live_mixcut_viral_write_runs SET errorsJson=? WHERE id=?').run(JSON.stringify(errors), runId);
}

/** 给 API 用的预估：直接按设置算调用次数和大概时间。 */
export function estimateViralWriteSettings(input: {
  platformCounts: Partial<Record<ViralPlatform, number>>;
  copies?: number;
  providerConcurrency?: number;
  coldTemplateCount?: number;
  coldPointFilterCount?: number;
}) {
  return estimateViralWriteRun({
    platformCounts: input.platformCounts,
    copies: input.copies ?? 1,
    providerConcurrency: input.providerConcurrency,
    coldTemplateCount: input.coldTemplateCount,
    coldPointFilterCount: input.coldPointFilterCount,
  });
}
