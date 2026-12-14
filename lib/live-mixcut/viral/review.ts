/**
 * 审脚本表（工单 08）：把配镜结果读成审表视图和整批重合度报告。
 *
 * 只读数据库：不调模型、不写库。配镜结果由 schedule.ts 落进
 * `live_mixcut_viral_scripts.arrangementJson`；确认由 confirm.ts 写现有脚本导入。
 *
 * 每一条成片对应一行 AI 脚本（一条文案的一个份次）。整批报告与「导入脚本表」的
 * 同样数字口径一致：素材重合 70% + 顺序 20%（配乐、封面还没定，按 0 算），
 * 70% 以上提醒，且不等于平台查重结果。
 */
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { readFormulaInputs, formulaScriptSessionDescendsFrom, formulaScriptSessionMatchesAny } from '../formula/import-store.ts';
import type { FormulaScriptRow } from '../formula/workbook.ts';
import { VIRAL_PLATFORMS, type ViralPlatform } from './platforms.ts';
import { readUnusedViralTemplateEntries, supplementTemplateCategory } from './templates.ts';
import { naturalCompare, parseJson } from './common.ts';
import { pairOverlap } from './overlap.ts';
import type {
  ViralCopyLine,
  ViralPlannedFilm,
  ViralPlannerFlag,
  ViralPlannerOptions,
  ViralPlannerReport,
  ViralPlannerSkip,
  ViralOverlapPair,
  ViralSharedDistributionBucket,
  ViralShotUsage,
} from './planner-types.ts';

/** 配镜结果的落库版本；结构变了就换版本号，旧结果按「需要重新配镜」处理。 */
export const VIRAL_ARRANGEMENT_VERSION = 'viral-arrangement/2';

export interface ViralArrangementModelIdentity {
  id: string;
  name: string;
  model: string;
}

/** 导入脚本表的重合度基线；口径和本批报告一样，只用来并列比较。 */
export interface ViralImportBaseline {
  filename: string;
  sessionId: string;
  /** 成片（脚本行）数。 */
  filmCount: number;
  sharedNonVoDistribution: ViralSharedDistributionBucket[];
  /** 有多少对「不同文案」的成片。 */
  sharedNonVoPairCount: number;
  maxSharedNonVo: number;
  openingKinds: number;
  maxShotUses: number;
  closestPairs: ViralOverlapPair[];
}

/** 一批配镜的公共信息，只写在一行锚点（copyIndex 最小、ordinal 最小）上。 */
export interface ViralArrangementBatch {
  /** 生成前配镜时按顺序优先处理的审稿行。 */
  priorityRowIds?: readonly string[];
  runId: string;
  model: ViralArrangementModelIdentity | null;
  scheduledAt: string;
  /** 配镜时这批脚本的身份；文案或份次变了就对不上，要重新配镜。 */
  scriptFingerprint: string;
  report: ViralPlannerReport;
  skipped: readonly ViralPlannerSkip[];
  options: Required<ViralPlannerOptions>;
  importedBaseline: ViralImportBaseline | null;
}

/** 一行 AI 脚本上的配镜结果。 */
export interface ViralArrangementRow {
  version: string;
  /** planner 里的文案 id（copy-<序号>）。 */
  scriptId: string;
  copyIndex: number;
  platform: string;
  /** 份次，从 1 数（= 数据库 ordinal + 1）。 */
  copy: number;
  templateName: string | null;
  film: ViralPlannedFilm | null;
  skip: ViralPlannerSkip | null;
  /** 改过文案、还没重新配镜的行序号；空数组表示没有。 */
  rerankLines: number[];
  /** 只写在锚点行上。 */
  batch?: ViralArrangementBatch;
}

/** 读库后的一行 AI 脚本（只含审表要用的字段）。 */
export interface ViralReadyScriptRow {
  id: string;
  platform: string;
  copyIndex: number;
  ordinal: number;
  templateName: string;
  title: string;
  bodyText: string;
  lines: ViralCopyLine[];
  /** 写稿结果里的黄灯/灰灯提示；审脚本表按这条脚本显示，带行号与原因。 */
  warnings: Array<{ code: string; message: string; level?: 'yellow' | 'gray' }>;
  updatedAt: string;
  /** 这条文案改过，需要重新配镜。 */
  needsRerank: boolean;
  arrangement: ViralArrangementRow | null;
}

export interface ViralReadyScripts {
  runId: string | null;
  rows: ViralReadyScriptRow[];
  anchor: ViralArrangementBatch | null;
}

interface RunRow {
  id: string;
  state: string;
  startedAt: string;
}

interface ScriptRow {
  id: string;
  platform: string;
  copyIndex: number;
  ordinal: number;
  templateSnapshotJson: string;
  title: string;
  bodyText: string;
  linesJson: string;
  notesJson: string;
  arrangementJson: string;
  needsRerank: number;
  updatedAt: string;
}

interface ConfirmationRow {
  id: string;
  runId: string;
  scriptsSessionId: string;
  revision: number;
  confirmedAt: string;
}

export interface ViralReviewSlotView {
  /** 行在成片里的位置，从 0 数（界面显示行号用）。 */
  index: number;
  /** 这条文案里这一行的序号（改文案、换镜头时传给 API）。 */
  lineIndex: number;
  text: string;
  paragraph: string;
  /** 这一行引用的卖点编号。 */
  sellingPointIds: readonly string[];
  /** 引用的卖点标题（从卖点库读）；找不到时退回编号。 */
  sellingPointTitles: readonly string[];
  kind: 'vo' | 'shot';
  code: string;
  group: string;
  description: string;
  fileName: string;
  assetId: string;
  /** 有效片段时长（秒）；不知道时为 null。 */
  usableSeconds: number | null;
  estimatedSeconds: number;
  /** 贴合分；口播行和备用镜头为 null。 */
  score: number | null;
  /** AI 排序名次，从 1 数；口播行和备用镜头为 null。 */
  rank: number | null;
  pick: string;
  flags: readonly ViralPlannerFlag[];
  candidates: ViralPlannedFilm['slots'][number]['candidates'];
  thumbnailUrl: string;
  previewUrl: string;
}

export interface ViralReviewFilmView {
  id: string;
  scriptId: string;
  copyIndex: number;
  ordinal: number;
  /** 份次，从 1 数。 */
  copy: number;
  platform: string;
  templateName: string | null;
  status: 'planned' | 'skipped';
  formula: string;
  codes: readonly string[];
  estimatedSeconds: number;
  avgFit: number | null;
  flags: readonly ViralPlannerFlag[];
  slots: readonly ViralReviewSlotView[];
  /** 改过文案、还没重新配镜。 */
  needsRerank: boolean;
  /** 少出的原因；只有 skipped 有。 */
  skipReason: string | null;
  skipLineIndex: number | null;
}

export interface ViralReviewEditOptions {
  /** 现在可以改文案、换镜头、删除和补写。 */
  canEdit: boolean;
  /** 已经确认，可以开新修订再改。 */
  canRevise: boolean;
  /** 待重新配镜的文案序号。 */
  rerankCopyIndexes: number[];
  /** 补写可以选的平台（这次运行设置里写过的平台）。 */
  platforms: ViralPlatform[];
  /** 每条文案出几份（补写沿用）。 */
  copies: number;
  /** 这次运行还没用过、符合各平台和品类的模板数。 */
  unusedTemplatesByPlatform: Partial<Record<ViralPlatform, number>>;
}

export interface ViralReviewConfirmationView {
  id: string;
  runId: string;
  sessionId: string;
  revision: number;
  confirmedAt: string;
}

/** 写稿留下的黄/灰提示；带文案序号，审脚本表按原文案显示。 */
export interface ViralReviewWarning {
  copyIndex: number;
  ordinal: number;
  code: string;
  message: string;
  level: 'yellow' | 'gray';
}

export interface ViralReviewView {
  runId: string | null;
  /** empty=还没写好的脚本；needs_schedule=要配镜；scheduled=可审；stale=脚本变了要重配；confirmed=已确认。 */
  state: 'empty' | 'needs_schedule' | 'scheduled' | 'stale' | 'confirmed';
  /** 已写好的脚本行数（含多份次）。 */
  readyScriptCount: number;
  /** 已写好的文案条数（按 copyIndex 数）。 */
  readyCopyCount: number;
  scheduledAt: string | null;
  model: ViralArrangementModelIdentity | null;
  films: ViralReviewFilmView[];
  report: ViralPlannerReport | null;
  importedBaseline: ViralImportBaseline | null;
  confirmation: ViralReviewConfirmationView | null;
  /** 写稿验稿留下的黄/灰提示（含「口播＋后文」断裂与撤口播说明）。 */
  warnings: ViralReviewWarning[];
  canSchedule: boolean;
  canConfirm: boolean;
  /** 审表上的修改入口和能力；刚写好还没配镜时为 null。 */
  edit: ViralReviewEditOptions | null;
  message: string;
}

function parseArrangement(value: string, confirmed: boolean): ViralArrangementRow | null {
  const parsed = parseJson<Partial<ViralArrangementRow> | null>(value, null);
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.version !== VIRAL_ARRANGEMENT_VERSION && !(confirmed && parsed.version === 'viral-arrangement/1')) return null;
  if (typeof parsed.copyIndex !== 'number' || typeof parsed.copy !== 'number') return null;
  if (parsed.film !== null && parsed.film !== undefined && typeof parsed.film !== 'object') return null;
  return {
    version: parsed.version,
    scriptId: String(parsed.scriptId ?? ''),
    copyIndex: Number(parsed.copyIndex),
    platform: String(parsed.platform ?? ''),
    copy: Number(parsed.copy ?? 0),
    templateName: parsed.templateName ?? null,
    film: (parsed.film as ViralPlannedFilm | null) ?? null,
    skip: (parsed.skip as ViralPlannerSkip | null) ?? null,
    rerankLines: Array.isArray(parsed.rerankLines)
      ? parsed.rerankLines.filter((value): value is number => Number.isSafeInteger(value) && value >= 0) : [],
    batch: parsed.batch,
  };
}

/** 这次写脚本运行冻结的卖点库里的标题；审表每行显示「卖点依据」用。 */
function sellingPointTitlesOf(db: Database.Database, runId: string): Map<string, string> {
  const run = db.prepare('SELECT sellingPointLibraryId,frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(runId) as { sellingPointLibraryId: string | null; frozenJson: string } | undefined;
  const frozen = parseJson<{ sellingPointLibraryId?: string | null }>(run?.frozenJson, {});
  const libraryId = run?.sellingPointLibraryId ?? frozen.sellingPointLibraryId ?? null;
  if (!libraryId) return new Map();
  const rows = db.prepare('SELECT id,title FROM live_mixcut_viral_selling_points WHERE libraryId=?')
    .all(libraryId) as Array<{ id: string; title: string }>;
  return new Map(rows.map(row => [row.id, row.title]));
}

/** 这批脚本的身份：文案、份次、平台或更新时间变了就要重新配镜。 */
export function viralScriptFingerprint(rows: readonly ViralReadyScriptRow[]): string {
  const canonical = rows
    .map(row => ({ id: row.id, copyIndex: row.copyIndex, ordinal: row.ordinal, platform: row.platform,
      updatedAt: row.updatedAt, bodyText: row.bodyText }))
    .sort((left, right) => left.copyIndex - right.copyIndex || left.ordinal - right.ordinal || left.id.localeCompare(right.id));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function latestRun(db: Database.Database, projectId: string, batchId: string): RunRow | null {
  return (db.prepare(`SELECT id,state,startedAt FROM live_mixcut_viral_write_runs
    WHERE projectId=? AND batchId=? ORDER BY startedAt DESC, rowid DESC LIMIT 1`)
    .get(projectId, batchId) as RunRow | undefined) ?? null;
}

/** 读最近一次写脚本运行里所有已写好的脚本行（不含失败、排队、已删除）。 */
export function readViralReadyScripts(db: Database.Database, projectId: string, batchId: string): ViralReadyScripts {
  const run = latestRun(db, projectId, batchId);
  if (!run) return { runId: null, rows: [], anchor: null };
  const confirmed = Boolean(db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(run.id));
  const rows = db.prepare(`SELECT id,platform,copyIndex,ordinal,templateSnapshotJson,title,bodyText,linesJson,
    notesJson,arrangementJson,needsRerank,updatedAt
    FROM live_mixcut_viral_scripts
    WHERE runId=? AND projectId=? AND batchId=? AND status='ready' AND deleted=0
    ORDER BY copyIndex ASC, ordinal ASC, id ASC`).all(run.id, projectId, batchId) as ScriptRow[];
  let anchor: ViralArrangementBatch | null = null;
  const prepared = rows.map(row => {
    const snapshot = parseJson<{ name?: string }>(row.templateSnapshotJson, {});
    const arrangement = parseArrangement(row.arrangementJson, confirmed);
    if (!anchor && arrangement?.batch) anchor = arrangement.batch;
    const notes = parseJson<{ warnings?: unknown }>(row.notesJson, {});
    const warnings = Array.isArray(notes.warnings)
      ? notes.warnings.filter((item): item is { code: string; message: string; level?: 'yellow' | 'gray' } =>
        Boolean(item) && typeof item === 'object'
        && typeof (item as { code?: unknown }).code === 'string'
        && typeof (item as { message?: unknown }).message === 'string')
        .map(item => ({ code: item.code, message: item.message, level: item.level }))
      : [];
    return {
      id: row.id,
      platform: row.platform,
      copyIndex: row.copyIndex,
      ordinal: row.ordinal,
      templateName: String(snapshot.name ?? ''),
      title: String(row.title ?? ''),
      bodyText: row.bodyText,
      lines: parseJson<ViralCopyLine[]>(row.linesJson, []),
      warnings,
      updatedAt: row.updatedAt,
      needsRerank: Boolean(row.needsRerank),
      arrangement,
    } satisfies ViralReadyScriptRow;
  });
  return { runId: run.id, rows: prepared, anchor };
}

/** 下游现在确认的是哪份脚本；读取失败（还没导入过）时退 0 版。 */
function downstreamScriptsOf(db: Database.Database, projectId: string, batchId: string): {
  sessionId: string | null;
  revision: number;
} {
  try {
    const inputs = readFormulaInputs(db, projectId, batchId);
    return { sessionId: inputs.scripts?.sessionId ?? null, revision: inputs.revision };
  } catch {
    return { sessionId: null, revision: 0 };
  }
}

/**
 * 当前确认记录。
 *
 * 确认 A 之后又开修订并确认 B 时，下游的 scriptsSessionId 已经指向 B，
 * 但确认表那一行仍指向 A（旧确认记录不改写）。这时按修订链把显示和后续操作
 * 指到 B，旧记录和 A 的成片保持原样；没有后代时仍返回原记录。
 */
function confirmationOf(db: Database.Database, projectId: string, batchId: string): ViralReviewConfirmationView | null {
  const row = db.prepare(`SELECT id,runId,scriptsSessionId,revision,confirmedAt FROM live_mixcut_viral_confirmations
    WHERE projectId=? AND batchId=? ORDER BY confirmedAt DESC, rowid DESC LIMIT 1`)
    .get(projectId, batchId) as ConfirmationRow | undefined;
  if (!row) return null;
  const downstream = downstreamScriptsOf(db, projectId, batchId);
  if (downstream.sessionId && downstream.sessionId !== row.scriptsSessionId
    && formulaScriptSessionDescendsFrom(db, projectId, batchId, downstream.sessionId, row.scriptsSessionId)) {
    return {
      id: row.id, runId: row.runId, sessionId: downstream.sessionId,
      revision: downstream.revision, confirmedAt: row.confirmedAt,
    };
  }
  return { id: row.id, runId: row.runId, sessionId: row.scriptsSessionId, revision: row.revision, confirmedAt: row.confirmedAt };
}

function slotView(slot: ViralPlannedFilm['slots'][number], projectId: string, lineIndex: number,
  sellingPointTitles: ReadonlyMap<string, string>): ViralReviewSlotView {
  const assetId = slot.material.assetId;
  return {
    index: slot.index,
    lineIndex,
    text: slot.text,
    paragraph: slot.paragraph,
    sellingPointIds: slot.sellingPointIds,
    sellingPointTitles: slot.sellingPointIds.map(id => sellingPointTitles.get(id) ?? id),
    kind: slot.kind,
    code: slot.code,
    group: slot.material.group,
    description: slot.material.description,
    fileName: slot.material.fileName,
    assetId,
    usableSeconds: slot.usableSeconds,
    estimatedSeconds: slot.estimatedSeconds,
    score: slot.score,
    rank: slot.rank,
    pick: slot.pick,
    flags: slot.flags,
    candidates: slot.candidates,
    thumbnailUrl: `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/thumbnail?projectId=${encodeURIComponent(projectId)}`,
    previewUrl: `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/preview?projectId=${encodeURIComponent(projectId)}`,
  };
}

function filmView(row: ViralReadyScriptRow, projectId: string,
  sellingPointTitles: ReadonlyMap<string, string>): ViralReviewFilmView | null {
  const arrangement = row.arrangement;
  if (!arrangement) return null;
  if (!arrangement.film) {
    return {
      id: `skip-${row.copyIndex}-${row.ordinal + 1}`,
      scriptId: arrangement.scriptId,
      copyIndex: row.copyIndex,
      ordinal: row.ordinal,
      copy: row.ordinal + 1,
      platform: row.platform,
      templateName: row.templateName || arrangement.templateName,
      status: 'skipped',
      formula: '',
      codes: [],
      estimatedSeconds: 0,
      avgFit: null,
      flags: [],
      slots: [],
      needsRerank: row.needsRerank,
      skipReason: arrangement.skip?.reason ?? '这一份没有配出满足规矩的镜头，已少出',
      skipLineIndex: arrangement.skip?.lineIndex ?? null,
    };
  }
  const film = arrangement.film;
  return {
    id: film.id,
    scriptId: film.scriptId,
    copyIndex: row.copyIndex,
    ordinal: row.ordinal,
    copy: film.copy,
    platform: film.platform,
    templateName: film.templateName ?? row.templateName ?? null,
    status: 'planned',
    formula: film.formula,
    codes: film.codes,
    estimatedSeconds: film.estimatedSeconds,
    avgFit: film.avgFit,
    flags: film.flags,
    slots: film.slots.map(slot => slotView(slot, projectId, row.lines[slot.index]?.index ?? slot.index, sellingPointTitles)),
    needsRerank: row.needsRerank,
    skipReason: null,
    skipLineIndex: null,
  };
}

// ---------------------------------------------------------------------------
// 导入脚本表的同样数字（口径和 planner 的 buildReport 一致）
// ---------------------------------------------------------------------------

const isVoiceOverCode = (code: string): boolean => /^VO/i.test(String(code));

/** 把导入的脚本表折成和本批报告同口径的数字。 */
export function summarizeFormulaScripts(
  rows: readonly FormulaScriptRow[],
  filename: string,
  sessionId: string,
): ViralImportBaseline {
  const buckets: ViralSharedDistributionBucket[] = [0, 1, 2, 3].map(shared => ({ shared, count: 0, pct: 0 }));
  let pairCount = 0;
  let maxSharedNonVo = 0;
  const closestPairs: ViralOverlapPair[] = [];
  const usage = new Map<string, number>();
  for (const row of rows) {
    for (const code of row.codes) {
      if (isVoiceOverCode(code)) continue;
      usage.set(code, (usage.get(code) ?? 0) + 1);
    }
  }
  for (let a = 0; a < rows.length; a += 1) {
    for (let b = a + 1; b < rows.length; b += 1) {
      const left = rows[a]!;
      const right = rows[b]!;
      const leftNonVo = new Set(left.codes.filter(code => !isVoiceOverCode(code)));
      const rightNonVo = new Set(right.codes.filter(code => !isVoiceOverCode(code)));
      let sharedNonVo = 0;
      for (const code of leftNonVo) if (rightNonVo.has(code)) sharedNonVo += 1;
      pairCount += 1;
      buckets[Math.min(sharedNonVo, 3)]!.count += 1;
      maxSharedNonVo = Math.max(maxSharedNonVo, sharedNonVo);
      // 重合度公式在 overlap.ts 里只写一次；本批报告和这份基线用同一份口径。
      const overlap = pairOverlap(left.codes, right.codes);
      closestPairs.push({
        a: `第 ${left.scriptNumber} 条`,
        b: `第 ${right.scriptNumber} 条`,
        sameScript: false,
        overlapPct: overlap.overlapPct,
        sharedNonVo,
      });
    }
  }
  for (const bucket of buckets) bucket.pct = pairCount ? Math.round((bucket.count / pairCount) * 1000) / 10 : 0;
  const shotUsage: ViralShotUsage[] = [...usage.entries()]
    .map(([code, uses]) => ({ code, uses }))
    .sort((left, right) => right.uses - left.uses || naturalCompare(left.code, right.code));
  return {
    filename,
    sessionId,
    filmCount: rows.length,
    sharedNonVoDistribution: buckets,
    sharedNonVoPairCount: pairCount,
    maxSharedNonVo,
    openingKinds: new Set(rows.map(row => row.codes[0]).filter((code): code is string => !!code)).size,
    maxShotUses: shotUsage[0]?.uses ?? 0,
    closestPairs: [...closestPairs]
      .sort((left, right) => right.overlapPct - left.overlapPct || naturalCompare(left.a, right.a) || naturalCompare(left.b, right.b))
      .slice(0, 5),
  };
}

/** 当前批次已确认的导入脚本表（如果这份就是 AI 脚本确认出来的，不算基线）。 */
export function readImportedBaseline(db: Database.Database, projectId: string, batchId: string): ViralImportBaseline | null {
  let inputs;
  try {
    inputs = readFormulaInputs(db, projectId, batchId);
  } catch {
    return null;
  }
  const scripts = inputs.scripts;
  if (!scripts) return null;
  const ownSessions = db.prepare(`SELECT scriptsSessionId FROM live_mixcut_viral_confirmations
    WHERE projectId=? AND batchId=?`).all(projectId, batchId) as Array<{ scriptsSessionId: string }>;
  // 确认 A 之后又开修订确认 B 时，B 也是 AI 脚本自己确认出来的，不算外部基线。
  if (formulaScriptSessionMatchesAny(db, projectId, batchId, scripts.sessionId,
    ownSessions.map(row => row.scriptsSessionId))) return null;
  const rows = scripts.rows.filter((row): row is FormulaScriptRow => 'scriptNumber' in row);
  if (!rows.length) return null;
  return summarizeFormulaScripts(rows, scripts.filename, scripts.sessionId);
}


/** 这次运行已经用过（写成功或删掉了）的模板；补写只能用没出现过的。 */
export function usedViralTemplateIds(db: Database.Database, runId: string): Set<string> {
  const rows = db.prepare(`SELECT DISTINCT templateEntryId FROM live_mixcut_viral_scripts
    WHERE runId=? AND templateEntryId IS NOT NULL AND status IN ('ready','deleted')`).all(runId) as Array<{ templateEntryId: string }>;
  return new Set(rows.map(row => row.templateEntryId));
}

/** 审表上的编辑能力：哪些能改、补写能用哪些平台、有没有没用过的模板。 */
function editOptionsOf(db: Database.Database, projectId: string, batchId: string,
  state: ViralReviewView['state'], rows: readonly ViralReadyScriptRow[],
  confirmation: ViralReviewConfirmationView | null, anchor: ViralArrangementBatch | null): ViralReviewEditOptions | null {
  if (state !== 'scheduled' && state !== 'confirmed') return null;
  const runId = anchor?.runId ?? null;
  let frozen: Record<string, unknown> & Parameters<typeof supplementTemplateCategory>[0] = {};
  if (runId) {
    const row = db.prepare('SELECT frozenJson FROM live_mixcut_viral_write_runs WHERE id=?').get(runId) as { frozenJson: string } | undefined;
    frozen = parseJson(row?.frozenJson, {});
  }
  const counts = frozen.platformCounts && typeof frozen.platformCounts === 'object'
    ? frozen.platformCounts as Record<string, unknown> : {};
  const platforms = VIRAL_PLATFORMS.filter(platform => Number(counts[platform] ?? 0) > 0);
  const fallbackPlatforms = [...new Set(rows.map(row => row.platform).filter(isViralPlatformValue))];
  const allowedPlatforms = platforms.length ? platforms : fallbackPlatforms;
  const copiesSetting = Number(frozen.copies ?? 0);
  const maxOrdinal = rows.reduce((max, row) => Math.max(max, row.ordinal + 1), 1);
  const unusedTemplatesByPlatform: ViralReviewEditOptions['unusedTemplatesByPlatform'] = {};
  if (runId) {
    const used = usedViralTemplateIds(db, runId);
    const category = supplementTemplateCategory(frozen);
    for (const platform of allowedPlatforms) {
      unusedTemplatesByPlatform[platform] = readUnusedViralTemplateEntries(db, used, platform, category).length;
    }
  }
  return {
    canEdit: state === 'scheduled',
    canRevise: state === 'confirmed' && Boolean(confirmation),
    rerankCopyIndexes: [...new Set(rows.filter(row => row.needsRerank).map(row => row.copyIndex))].sort((a, b) => a - b),
    platforms: allowedPlatforms,
    copies: Number.isSafeInteger(copiesSetting) && copiesSetting > 0 ? copiesSetting : maxOrdinal,
    unusedTemplatesByPlatform,
  };
}

function isViralPlatformValue(value: string): value is ViralPlatform {
  return (VIRAL_PLATFORMS as readonly string[]).includes(value);
}

/**
 * 审脚本表视图。`state` 告诉界面：
 * - empty：还没有写好的脚本；
 * - needs_schedule：写好了但还没配镜；
 * - stale：配镜之后文案或份次变了，要重新配镜；
 * - scheduled：可以审、可以确认；
 * - confirmed：已经确认进现有脚本导入了。
 */
export function readViralReviewView(db: Database.Database, projectId: string, batchId: string): ViralReviewView {
  const { runId, rows, anchor } = readViralReadyScripts(db, projectId, batchId);
  const confirmation = confirmationOf(db, projectId, batchId);
  // 只有在「这一次写脚本运行」上确认过才算已确认；后来另写了一批，要重新配镜和确认。
  const currentConfirmation = confirmation && runId && confirmation.runId === runId ? confirmation : null;
  const readyCopyCount = new Set(rows.map(row => row.copyIndex)).size;
  const hasArrangement = rows.length > 0 && rows.every(row => Boolean(row.arrangement));
  const stale = Boolean(anchor) && anchor!.scriptFingerprint !== viralScriptFingerprint(rows);
  const state: ViralReviewView['state'] = !rows.length
    ? 'empty'
    : currentConfirmation
      ? 'confirmed'
      : !hasArrangement || !anchor
        ? 'needs_schedule'
        : stale
          ? 'stale'
          : 'scheduled';
  const sellingPointTitles = runId ? sellingPointTitlesOf(db, runId) : new Map<string, string>();
  const films = rows.map(row => filmView(row, projectId, sellingPointTitles))
    .filter((film): film is ViralReviewFilmView => Boolean(film));
  const warnings: ViralReviewWarning[] = [];
  const seenWarnings = new Set<string>();
  for (const row of rows) {
    for (const warning of row.warnings) {
      const key = `${row.copyIndex}#${warning.code}#${warning.message}`;
      if (seenWarnings.has(key)) continue;
      seenWarnings.add(key);
      warnings.push({
        copyIndex: row.copyIndex,
        ordinal: row.ordinal,
        code: warning.code,
        message: warning.message,
        level: warning.level ?? 'yellow',
      });
    }
  }
  const needsRerank = rows.some(row => row.needsRerank);
  const baseMessage = state === 'empty'
    ? '还没有写好的脚本。先在「写脚本」里写一批，再回来配镜。'
    : state === 'needs_schedule'
      ? `已写好 ${readyCopyCount} 条文案（${rows.length} 行），还没有配镜。选好模型后点「开始配镜」，程序会给每行排出镜头并生成审脚本表。`
      : state === 'stale'
        ? '配镜之后文案或份次有变化，请重新配镜再确认。'
        : state === 'confirmed'
          ? '已确认。第二步的「脚本与口播」会列出这些脚本，可以照常选片、定声音和包装。'
          : `已配镜：${films.filter(film => film.status === 'planned').length} 条成片，${films.filter(film => film.status === 'skipped').length} 份少出。`;
  const message = needsRerank
    ? `${baseMessage}有文案改过还没重新配镜；可以确认，确认后按当前镜头生成。`
    : baseMessage;
  return {
    runId,
    state,
    readyScriptCount: rows.length,
    readyCopyCount,
    scheduledAt: anchor?.scheduledAt ?? null,
    model: anchor?.model ?? null,
    films,
    report: anchor?.report ?? null,
    importedBaseline: anchor?.importedBaseline ?? null,
    confirmation: currentConfirmation,
    warnings,
    canSchedule: rows.length > 0 && !currentConfirmation && (state === 'needs_schedule' || state === 'stale'),
    // 需要重新配镜只做提示（规格只要求标记），不阻止确认：确认后按当前镜头生成。
    canConfirm: state === 'scheduled' && films.some(film => film.status === 'planned'),
    edit: editOptionsOf(db, projectId, batchId, state, rows, currentConfirmation, anchor),
    message,
  };
}
