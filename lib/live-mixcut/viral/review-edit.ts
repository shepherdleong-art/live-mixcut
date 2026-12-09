/**
 * 审脚本表里修改（工单 09）：改文案、重配一行、换镜头、删除、补写、确认后开新修订。
 *
 * 做法：
 * - 改文案只改这一条文案的所有份次（同一 copyIndex），马上重跑本地文案检查并标「需要重新配镜」；
 * - 重配一行：把这条文案改过的行交给 AI 排一次（其余行沿用 arrangementJson 里的候选），
 *   再把全批其他行作为 overrides 交给 03 的纯计算模块：重排整批但其他行固定，报告和查重同步重算；
 * - 换镜头：把手动选的镜头写成 override 重跑 planner，违反规矩照常标红，但不拦审片人；
 * - 删除：标记 status='deleted'，不进确认，再用剩下的行重算报告；
 * - 补写：沿用 07 冻结的卖点/素材/口播/去重上下文，用这次运行没用过的模板写，写完自动配镜；
 * - 确认后再改：调现有 reviseFormulaScriptImport 开新修订（草稿），旧确认版本和已开始批次不受影响。
 *
 * 外部模型只认 TextJsonModel 接口，测试注入假回答，不调用真实收费模型。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { BatchDomainError } from '../errors.ts';
import { readFormulaInputs, reviseFormulaScriptImport } from '../formula/import-store.ts';
import { estimateSeconds, modelIdentityOf, naturalCompare, parseJson, platformVoiceLines, round1, voiceLineText } from './common.ts';
import { readViralComparisonsView } from './comparisons.ts';
import { assignViralCopyFocus, copyPointsForPlatform } from './copy-focus.ts';
import { checkViralCopyLine } from './copy-check.ts';
import {
  COPY_MAX_CALLS, ViralCopyError, copiesTooSimilar, writeViralCopy,
  type ViralCopyResult, type ViralCopySellingPoint, type ViralCopyTemplateInput,
} from './copywriter.ts';
import { readViralMaterialCatalog, type ViralMaterialItem } from './material-catalog.ts';
import {
  isDouyinTemplateCode, isViralPlatform, isViralPlatformUsable, VIRAL_DEFAULT_DURATIONS, type ViralPlatform,
} from './platforms.ts';
import { planViralBatch } from './planner.ts';
import {
  VIRAL_TAIL_SEC,
  type ViralCopyLine, type ViralPlannedFilm, type ViralPlannerFlag, type ViralPlannerOptions,
  type ViralPlannerResult, type ViralScriptDraft, type ViralScriptRanking, type ViralSellingPoint,
  type ViralShotOverride,
} from './planner-types.ts';
import {
  readImportedBaseline, readViralReadyScripts, readViralReviewView, usedViralTemplateIds,
  VIRAL_ARRANGEMENT_VERSION, viralScriptFingerprint,
  type ViralArrangementBatch, type ViralArrangementModelIdentity, type ViralArrangementRow,
  type ViralReadyScriptRow, type ViralReviewView,
} from './review.ts';
import { rankViralScript } from './schedule.ts';
import { readSellingPointsView } from './selling-points.ts';
import {
  readUnusedViralTemplateEntries, readViralTemplateStyleCache, supplementTemplateCategory, writeViralTemplateStyleCache,
  type ViralTemplateEntryView,
} from './templates.ts';
import {
  assignVoiceSlots, buildPlatformVoiceSlots, deductVoiceSlots, normalizeVoiceOverLine,
  type ViralVoiceCandidate, type ViralVoiceOccupation, type ViralVoiceSlot,
} from './voice-quota.ts';

/** 一次补写最多写几条，避免在审表上一次操作太大。 */
export const VIRAL_SUPPLEMENT_MAX_COPIES = 5;

export interface ViralReviewEditResult {
  view: ViralReviewView;
  message: string;
  /** 这次为排序调用了几次模型（缓存命中不计）。 */
  calls: number;
  cachedScripts: number;
  /** 补写时新写了几条文案。 */
  written?: number;
  /** 开新修订时的新导入会话 id。 */
  revisionSessionId?: string;
}

/** 07 冻结进写脚本运行的内容；这里只读，补写沿用同一份。 */
interface FrozenWriteRun {
  points?: ViralCopySellingPoint[];
  voLines?: string[];
  /** 每个平台能用的口播台词；老数据没有时退回 voLines。 */
  voLinesByPlatform?: Partial<Record<ViralPlatform, string[]>>;
  durations?: Record<string, number>;
  copies?: number;
  platformCounts?: Record<string, number>;
  templateSnapshots?: Record<string, ViralCopyTemplateInput>;
  templateCategory?: string;
  model?: { providerId?: string; providerName?: string; model?: string };
}

interface RunContext {
  runId: string;
  frozen: FrozenWriteRun;
  rows: ViralReadyScriptRow[];
  anchor: ViralArrangementBatch | null;
  materials: ViralMaterialItem[];
  sellingPoints: ViralSellingPoint[];
  voLines: string[];
  drafts: ViralScriptDraft[];
  /** 从 arrangementJson 里还原出来的每行候选，重排时其他文案直接沿用。 */
  rankings: ViralScriptRanking[];
  voNotes: Array<{ line: string; text: string }>;
}

function assertScheduled(view: ViralReviewView, action: string): void {
  if (view.state === 'confirmed') {
    throw new BatchDomainError('conflict', '这批脚本已确认，请点「开新修订」后再改');
  }
  if (view.state === 'needs_schedule') {
    throw new BatchDomainError('conflict', `请先配镜生成审脚本表，再${action}`);
  }
  if (view.state === 'stale') {
    throw new BatchDomainError('conflict', '配镜之后文案或份次有变化，请先重新配镜再修改');
  }
  if (view.state !== 'scheduled') {
    throw new BatchDomainError('conflict', `现在不能${action}`);
  }
}

function assertInteger(value: unknown, message: string, min = 0): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min) throw new BatchDomainError('invalid_input', message);
  return number;
}

function checkedSellingPointsOf(db: Database.Database, projectId: string): ViralSellingPoint[] {
  const pointsView = readSellingPointsView(db, projectId);
  return pointsView.points.filter(point => point.checked).map(point => ({
    id: point.id,
    title: point.title,
    factText: point.factText,
    detail: point.detail,
    checked: true,
    limits: point.limits.map(limit => ({ text: limit.text })),
  }));
}

/** 06 的口播「要你定」提示；有就交给 planner 标黄。 */
function voNotesOf(db: Database.Database, projectId: string, batchId: string): Array<{ line: string; text: string }> {
  const notes: Array<{ line: string; text: string }> = [];
  try {
    const comparisons = readViralComparisonsView(db, projectId, batchId);
    if (!comparisons.voiceLineReview.result || comparisons.voiceLineReview.stale) return notes;
    for (const line of comparisons.voiceLines) {
      if (!line.requiresDecision) continue;
      notes.push({
        line: line.line,
        text: line.suggests
          ? `这句口播暗示了卖点库里没有的说法：${line.suggests}，需要你决定`
          : '这句口播暗示了卖点库里没有的说法，需要你决定',
      });
    }
  } catch { /* 对照只是提示，不阻断修改 */ }
  return notes;
}

function buildDrafts(rows: readonly ViralReadyScriptRow[]): ViralScriptDraft[] {
  const counts = new Map<number, number>();
  for (const row of rows) counts.set(row.copyIndex, (counts.get(row.copyIndex) ?? 0) + 1);
  const drafts = new Map<number, ViralScriptDraft>();
  for (const row of rows) {
    if (drafts.has(row.copyIndex)) continue;
    drafts.set(row.copyIndex, {
      id: `copy-${row.copyIndex}`,
      templateName: row.templateName || null,
      platform: row.platform as ViralPlatform,
      copies: counts.get(row.copyIndex) ?? 1,
      lines: row.lines,
    });
  }
  return [...drafts.values()].sort((left, right) => naturalCompare(left.id, right.id));
}

/** 从已配镜的结果里还原每行的 AI 候选，重排整批时其他文案直接沿用。 */
function rankingsFromArrangements(rows: readonly ViralReadyScriptRow[]): ViralScriptRanking[] {
  const rankings = new Map<number, ViralScriptRanking>();
  for (const row of rows) {
    const film = row.arrangement?.film;
    if (!film || rankings.has(row.copyIndex)) continue;
    rankings.set(row.copyIndex, {
      scriptId: `copy-${row.copyIndex}`,
      lines: film.slots.map((slot, position) => ({ slot, lineIndex: row.lines[position]?.index ?? position }))
        .filter(item => item.slot.kind === 'shot')
        .map(item => ({
          lineIndex: item.lineIndex,
          candidates: item.slot.candidates.map(candidate => ({ code: candidate.code, score: candidate.score })),
        })),
    });
  }
  return [...rankings.values()];
}

/** 已经配出来的每行镜头写成固定位置（或手动 override）；skip 返回 true 的行留给 planner 重选。 */
function overridesFrom(rows: readonly ViralReadyScriptRow[],
  skip: (copyIndex: number, copy: number, lineIndex: number) => boolean = () => false): ViralShotOverride[] {
  const overrides: ViralShotOverride[] = [];
  for (const row of rows) {
    const film = row.arrangement?.film;
    if (!film) continue;
    for (const [position, slot] of film.slots.entries()) {
      const lineIndex = row.lines[position]?.index ?? position;
      if (skip(row.copyIndex, row.ordinal + 1, lineIndex)) continue;
      overrides.push({ scriptId: `copy-${row.copyIndex}`, copy: row.ordinal + 1, lineIndex, code: slot.code });
    }
  }
  return overrides;
}

function readRunContext(db: Database.Database, projectId: string, batchId: string): RunContext {
  const { runId, rows, anchor } = readViralReadyScripts(db, projectId, batchId);
  if (!runId || !rows.length) throw new BatchDomainError('invalid_input', '还没有写好的 AI 脚本，不能修改');
  const runRow = db.prepare('SELECT state,frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(runId) as { state: string; frozenJson: string } | undefined;
  if (runRow?.state === 'running') throw new BatchDomainError('conflict', '这批脚本还在写，等写完后才能修改');
  const frozen = parseJson<FrozenWriteRun>(runRow?.frozenJson, {});
  const voLines = Array.isArray(frozen.voLines) ? frozen.voLines.filter((line): line is string => typeof line === 'string') : [];
  return {
    runId,
    frozen,
    rows,
    anchor,
    materials: readViralMaterialCatalog(db, projectId, batchId).items,
    sellingPoints: checkedSellingPointsOf(db, projectId),
    voLines,
    drafts: buildDrafts(rows),
    rankings: rankingsFromArrangements(rows),
    voNotes: voNotesOf(db, projectId, batchId),
  };
}

function rankableMaterials(materials: readonly ViralMaterialItem[], platform: ViralPlatform): ViralMaterialItem[] {
  return materials.filter(item =>
    !item.voiceOver && Boolean(item.logicalCode) && item.missing.length === 0
    && isViralPlatformUsable(item.platforms, platform),
  ).sort((left, right) => naturalCompare(left.logicalCode, right.logicalCode));
}


/** 按报告口径重算三档标记数：整批报告和界面上的数字必须同步。 */
function flagCountsOf(films: readonly ViralPlannedFilm[]): { red: number; yellow: number; gray: number } {
  const counts = { red: 0, yellow: 0, gray: 0 };
  for (const film of films) {
    for (const flag of film.flags) counts[flag.level] += 1;
    for (const slot of film.slots) for (const flag of slot.flags) counts[flag.level] += 1;
  }
  return counts;
}

function runPlan(context: RunContext, input: {
  rankings?: readonly ViralScriptRanking[];
  overrides?: readonly ViralShotOverride[];
  /** 其他位置固定沿用原镜头：不加人手标记，避免重配一行污染整批标记。 */
  fixedPicks?: readonly ViralShotOverride[];
  options?: ViralPlannerOptions;
}): ViralPlannerResult {
  return planViralBatch({
    scripts: context.drafts,
    materials: context.materials,
    rankings: input.rankings ?? context.rankings,
    sellingPoints: context.sellingPoints,
    voLines: context.voLines,
    voNotes: context.voNotes,
    overrides: input.overrides ?? [],
    fixedPicks: input.fixedPicks ?? [],
    options: input.options ?? context.anchor?.options,
  });
}

/** 把重排结果写回每行的 arrangementJson；整批报告只写在第一行（锚点）上。 */
function persistPlan(db: Database.Database, projectId: string, batchId: string, context: RunContext,
  plan: ViralPlannerResult, meta: { model: ViralArrangementModelIdentity; scheduledAt: string }): ViralReviewView {
  const { rows } = readViralReadyScripts(db, projectId, batchId);
  const fingerprint = viralScriptFingerprint(rows);
  const importedBaseline = readImportedBaseline(db, projectId, batchId);
  const anchorRowId = rows[0]?.id ?? null;
  const batch: ViralArrangementBatch = {
    runId: context.runId,
    model: meta.model,
    scheduledAt: meta.scheduledAt,
    scriptFingerprint: fingerprint,
    report: plan.report,
    skipped: plan.skipped,
    options: plan.options,
    importedBaseline,
  };
  db.transaction(() => {
    for (const row of rows) {
      const copy = row.ordinal + 1;
      const scriptId = `copy-${row.copyIndex}`;
      const film = plan.films.find(item => item.scriptId === scriptId && item.copy === copy) ?? null;
      const skip = film ? null : plan.skipped.find(item => item.scriptId === scriptId && item.copy === copy)
        ?? { scriptId, copy, lineIndex: null, reason: '这一份没有配出满足规矩的镜头，已少出' };
      const payload: ViralArrangementRow = {
        version: VIRAL_ARRANGEMENT_VERSION,
        scriptId,
        copyIndex: row.copyIndex,
        platform: row.platform,
        copy,
        templateName: row.templateName || null,
        film,
        skip,
        rerankLines: [],
        ...(row.id === anchorRowId ? { batch } : {}),
      };
      db.prepare('UPDATE live_mixcut_viral_scripts SET arrangementJson=?,needsRerank=0 WHERE id=?')
        .run(JSON.stringify(payload), row.id);
    }
  }).immediate();
  return readViralReviewView(db, projectId, batchId);
}

/** 改文案后先就地更新审表显示和标记数，让指纹和整批状态保持一致；重配由审片人再点一次。 */
function patchFilm(film: ViralPlannedFilm, position: number, text: string,
  copyFlags: readonly ViralPlannerFlag[], extraFlags: readonly ViralPlannerFlag[] = []): ViralPlannedFilm {
  const slots = film.slots.map((slot, slotPosition) => {
    if (slotPosition !== position) return slot;
    // 位置类标记（查重、平台、手动）保留；文案类标记按新文案重算。
    const placement = slot.flags.filter(flag => !['basis', 'limit', 'decide'].includes(flag.kind));
    return { ...slot, text, estimatedSeconds: estimateSeconds(text), flags: [...copyFlags, ...extraFlags, ...placement] };
  });
  return {
    ...film,
    slots,
    estimatedSeconds: round1(slots.reduce((total, slot) => total + slot.estimatedSeconds, 0) + VIRAL_TAIL_SEC),
  };
}

function refreshAnchorAfterEdit(db: Database.Database, projectId: string, batchId: string): void {
  const { rows } = readViralReadyScripts(db, projectId, batchId);
  if (!rows.length) return;
  const fingerprint = viralScriptFingerprint(rows);
  const films = rows.map(row => row.arrangement?.film).filter((film): film is ViralPlannedFilm => Boolean(film));
  const flagCounts = flagCountsOf(films);
  db.transaction(() => {
    for (const row of rows) {
      const batch = row.arrangement?.batch;
      if (!batch) continue;
      const next = { ...row.arrangement!, batch: { ...batch, scriptFingerprint: fingerprint, report: { ...batch.report, flagCounts } } };
      db.prepare('UPDATE live_mixcut_viral_scripts SET arrangementJson=? WHERE id=?').run(JSON.stringify(next), row.id);
    }
  }).immediate();
}

/** 改一行文案：同一条文案的几份一起改；马上重跑文案检查，并标「需要重新配镜」。 */
export function editViralCopyLine(db: Database.Database, projectId: string, batchId: string, input: {
  copyIndex: number; lineIndex: number; text: string;
}): ViralReviewEditResult {
  const view = readViralReviewView(db, projectId, batchId);
  assertScheduled(view, '改文案');
  const copyIndex = assertInteger(input.copyIndex, '缺少要修改的文案序号', 1);
  const lineIndex = assertInteger(input.lineIndex, '缺少要修改的行号', 0);
  const text = String(input.text ?? '').trim();
  if (!text) throw new BatchDomainError('invalid_input', '文案不能为空');
  if (text.length > 300) throw new BatchDomainError('invalid_input', '一行文案不能超过 300 字');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new BatchDomainError('invalid_input', '文案里有不能保存的控制字符');
  const { rows } = readViralReadyScripts(db, projectId, batchId);
  const targetRows = rows.filter(row => row.copyIndex === copyIndex);
  if (!targetRows.length) throw new BatchDomainError('not_found', '这条文案不存在，请刷新后重试');
  const lines = targetRows[0]!.lines;
  const position = lines.findIndex(line => line.index === lineIndex);
  if (position < 0) throw new BatchDomainError('not_found', '这一行文案不存在，请刷新后重试');
  const targetLine = lines[position]!;
  const slot = targetRows[0]!.arrangement?.film?.slots[position];
  const wasVoiceOver = targetLine.isVoiceOver || slot?.kind === 'vo';
  // 口播行允许改文案：改完按普通行重跑检查，标「需要重新配镜」；
  // 同时保留一条黄标提醒：原片台词对不上了（规格只要求标出来，不阻止改）。
  const nextLines: ViralCopyLine[] = lines.map(line => line.index === lineIndex
    ? { ...line, text, isVoiceOver: false, voIndex: null }
    : line);
  const bodyText = nextLines.map(line => line.text).join('\n');
  const sellingPoints = checkedSellingPointsOf(db, projectId);
  const copyFlags = checkViralCopyLine({ text, sellingPointIds: targetLine.sellingPointIds, sellingPoints }).flags;
  const editFlags: ViralPlannerFlag[] = wasVoiceOver
    ? [{ level: 'yellow', kind: 'decide', text: '改动了逐字口播台词，原片可能对不上；重新配镜后按普通行配画面' }]
    : [];
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const row of targetRows) {
      db.prepare(`UPDATE live_mixcut_viral_scripts SET bodyText=?,linesJson=?,needsRerank=1,updatedAt=? WHERE id=?`)
        .run(bodyText, JSON.stringify(nextLines), now, row.id);
      if (!row.arrangement) continue;
      const arrangement = row.arrangement;
      const rerankLines = [...new Set([...arrangement.rerankLines, lineIndex])].sort((left, right) => left - right);
      const next: ViralArrangementRow = {
        ...arrangement,
        film: arrangement.film ? patchFilm(arrangement.film, position, text, copyFlags, editFlags) : null,
        rerankLines,
      };
      db.prepare('UPDATE live_mixcut_viral_scripts SET arrangementJson=? WHERE id=?')
        .run(JSON.stringify(next), row.id);
    }
    refreshAnchorAfterEdit(db, projectId, batchId);
  }).immediate();
  return {
    view: readViralReviewView(db, projectId, batchId),
    message: wasVoiceOver
      ? '文案已保存；口播台词被改动，原片可能对不上，这一行需要重新配镜。'
      : '文案已保存并重新检查；这一行需要重新配镜。',
    calls: 0,
    cachedScripts: 0,
  };
}

/** 只给改过的那一行（这条文案）调一次排序；其他行用 fixedPicks 固定沿用原镜头，其他成片不动。 */
export async function rerankViralCopy(db: Database.Database, projectId: string, batchId: string, input: {
  copyIndex: number; model: TextJsonModel; signal?: AbortSignal;
}): Promise<ViralReviewEditResult> {
  input.signal?.throwIfAborted();
  const view = readViralReviewView(db, projectId, batchId);
  assertScheduled(view, '重新配镜');
  const copyIndex = assertInteger(input.copyIndex, '缺少要重新配镜的文案序号', 1);
  const context = readRunContext(db, projectId, batchId);
  const draft = context.drafts.find(group => group.id === `copy-${copyIndex}`);
  if (!draft) throw new BatchDomainError('not_found', '这条文案不存在，请刷新后重试');
  const targetRows = context.rows.filter(row => row.copyIndex === copyIndex);
  const rerankLines = new Set<number>();
  for (const row of targetRows) for (const index of row.arrangement?.rerankLines ?? []) rerankLines.add(index);
  if (!rerankLines.size) for (const line of draft.lines) rerankLines.add(line.index);
  const subDraft: ViralScriptDraft = { ...draft, lines: draft.lines.filter(line => rerankLines.has(line.index)) };
  const ranked = await rankViralScript(db, projectId, {
    draft: subDraft,
    materials: rankableMaterials(context.materials, draft.platform),
    voLines: platformVoiceLines(context.materials, draft.platform),
    model: input.model,
    signal: input.signal,
  });
  const base = context.rankings.find(ranking => ranking.scriptId === draft.id);
  const merged: ViralScriptRanking = {
    scriptId: draft.id,
    lines: [
      ...(base?.lines ?? []).filter(line => !rerankLines.has(line.lineIndex)),
      ...ranked.ranking.lines,
    ],
  };
  const rankings = [...context.rankings.filter(ranking => ranking.scriptId !== draft.id), merged];
  // 其余行固定沿用原镜头，但不当成手动换镜头：否则重配一行会把整批标成「手动指定」。
  const fixedPicks = overridesFrom(context.rows,
    (rowCopyIndex, _copy, lineIndex) => rowCopyIndex === copyIndex && rerankLines.has(lineIndex));
  const plan = runPlan(context, { rankings, fixedPicks });
  const next = persistPlan(db, projectId, batchId, context, plan, {
    model: modelIdentityOf(input.model),
    scheduledAt: new Date().toISOString(),
  });
  return {
    view: next,
    message: `第 ${copyIndex} 条已重新配镜，其他行不动；查重和整批报告已更新。`,
    calls: ranked.cached ? 0 : 1,
    cachedScripts: ranked.cached ? 1 : 0,
  };
}

/** 从这一行的候选里换一个镜头：写成 override 重跑 planner，违规标红但不拦。 */
export function swapViralShot(db: Database.Database, projectId: string, batchId: string, input: {
  copyIndex: number; ordinal: number; lineIndex: number; code: string;
}): ViralReviewEditResult {
  const view = readViralReviewView(db, projectId, batchId);
  assertScheduled(view, '换镜头');
  const copyIndex = assertInteger(input.copyIndex, '缺少要换镜头的文案序号', 1);
  const ordinal = assertInteger(input.ordinal, '缺少要换镜头的份次', 0);
  const lineIndex = assertInteger(input.lineIndex, '缺少要换镜头的行号', 0);
  const code = String(input.code ?? '').trim().toUpperCase();
  if (!code) throw new BatchDomainError('invalid_input', '缺少要换的镜头编号');
  const context = readRunContext(db, projectId, batchId);
  const row = context.rows.find(item => item.copyIndex === copyIndex && item.ordinal === ordinal);
  const film = row?.arrangement?.film;
  if (!row || !film) throw new BatchDomainError('not_found', '这一份成片不存在或没有配镜结果，请刷新后重试');
  const position = row.lines.findIndex(line => line.index === lineIndex);
  if (position < 0) throw new BatchDomainError('not_found', '这一行不存在，请刷新后重试');
  const slot = film.slots[position];
  if (!slot) throw new BatchDomainError('not_found', '这一行不存在，请刷新后重试');
  if (slot.kind !== 'shot') throw new BatchDomainError('invalid_input', '口播行按文件名台词选原声，不能手动换镜头');
  const material = context.materials.find(item => item.logicalCode === code && !item.voiceOver);
  if (!material) throw new BatchDomainError('invalid_input', '这个镜头编号不在本批素材里');
  // 只有用户换的那一行算手动换镜头；其余行固定沿用原镜头，不加人手标记。
  const fixedPicks = overridesFrom(context.rows,
    (rowCopyIndex, copy, index) => rowCopyIndex === copyIndex && copy === ordinal + 1 && index === lineIndex);
  const overrides = [{ scriptId: `copy-${copyIndex}`, copy: ordinal + 1, lineIndex, code }];
  const plan = runPlan(context, { overrides, fixedPicks });
  const next = persistPlan(db, projectId, batchId, context, plan, {
    model: context.anchor?.model ?? { id: '', name: '', model: '' },
    scheduledAt: context.anchor?.scheduledAt ?? new Date().toISOString(),
  });
  const filmAfter = next.films.find(item => item.copyIndex === copyIndex && item.copy === ordinal + 1);
  // 换的镜头可能让后面的行撞车（同一成片里重复），所以整条成片的位置类红标都算违规。
  const violated = filmAfter
    ? [...filmAfter.flags, ...filmAfter.slots.flatMap(slot => slot.flags)]
      .filter(flag => flag.level === 'red' && ['dup', 'rule', 'platform', 'fit', 'manual'].includes(flag.kind))
    : [];
  return {
    view: next,
    message: violated.length
      ? `镜头已换成 ${code}，但违反规矩：${violated.map(flag => flag.text).join('；')}。已标红，不拦你审片。`
      : `镜头已换成 ${code}，查重和整批报告已更新。`,
    calls: 0,
    cachedScripts: 0,
  };
}

/** 删除某一份或整条文案：标记 deleted，不进确认；用剩下的行重算报告。 */
export function deleteViralCopy(db: Database.Database, projectId: string, batchId: string, input: {
  copyIndex: number; ordinal?: number;
}): ViralReviewEditResult {
  const view = readViralReviewView(db, projectId, batchId);
  assertScheduled(view, '删除文案');
  const copyIndex = assertInteger(input.copyIndex, '缺少要删除的文案序号', 1);
  const ordinal = input.ordinal === undefined || input.ordinal === null ? undefined
    : assertInteger(input.ordinal, '份次格式不正确', 0);
  const { rows } = readViralReadyScripts(db, projectId, batchId);
  const targets = rows.filter(row => row.copyIndex === copyIndex && (ordinal === undefined || row.ordinal === ordinal));
  if (!targets.length) throw new BatchDomainError('not_found', '要删除的文案或份次不存在，请刷新后重试');
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const row of targets) {
      db.prepare(`UPDATE live_mixcut_viral_scripts SET status='deleted',deleted=1,needsRerank=0,updatedAt=? WHERE id=?`)
        .run(now, row.id);
    }
  }).immediate();
  const remaining = readViralReadyScripts(db, projectId, batchId);
  if (!remaining.rows.length) {
    return {
      view: readViralReviewView(db, projectId, batchId),
      message: ordinal === undefined ? `已删除第 ${copyIndex} 条文案。` : `已删除第 ${copyIndex} 条第 ${ordinal + 1} 份。`,
      calls: 0,
      cachedScripts: 0,
    };
  }
  const context = readRunContext(db, projectId, batchId);
  const plan = runPlan(context, { fixedPicks: overridesFrom(context.rows) });
  const next = persistPlan(db, projectId, batchId, context, plan, {
    model: context.anchor?.model ?? { id: '', name: '', model: '' },
    scheduledAt: context.anchor?.scheduledAt ?? new Date().toISOString(),
  });
  return {
    view: next,
    message: ordinal === undefined
      ? `已删除第 ${copyIndex} 条文案，查重和整批报告已重算。`
      : `已删除第 ${copyIndex} 条第 ${ordinal + 1} 份，查重和整批报告已重算。`,
    calls: 0,
    cachedScripts: 0,
  };
}

function templateInputOf(entry: ViralTemplateEntryView): ViralCopyTemplateInput {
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

/** 写脚本运行里的份数和平台；补写沿用冻结设置。 */
function copiesOf(frozen: FrozenWriteRun, rows: readonly ViralReadyScriptRow[]): number {
  const copies = Math.floor(Number(frozen.copies ?? 0));
  if (Number.isSafeInteger(copies) && copies >= 1) return Math.min(3, copies);
  return Math.max(1, ...rows.map(row => row.ordinal + 1));
}

function runCountsJson(db: Database.Database, runId: string): string {
  const rows = db.prepare(`SELECT copyIndex,status FROM live_mixcut_viral_scripts WHERE runId=?`)
    .all(runId) as Array<{ copyIndex: number; status: string }>;
  const byCopy = new Map<number, string[]>();
  for (const row of rows) {
    const list = byCopy.get(row.copyIndex) ?? [];
    list.push(row.status);
    byCopy.set(row.copyIndex, list);
  }
  const counts = { total: byCopy.size, ready: 0, failed: 0, queued: 0, writing: 0 };
  for (const statuses of byCopy.values()) {
    if (statuses.every(status => status === 'ready')) counts.ready += 1;
    else if (statuses.some(status => status === 'failed')) counts.failed += 1;
    else if (statuses.some(status => status === 'writing')) counts.writing += 1;
    else counts.queued += 1;
  }
  return JSON.stringify(counts);
}

/**
 * 当前运行未删除脚本已经占用的口播名额。
 *
 * 有落库 `notesJson.voiceOver.code/line` 时按记录精确扣减；明确记为 null 的是纯配音，
 * 不占名额。历史旧稿没有记录时按正文里逐字出现的那句口播台词归一化匹配
 * （口径和批量写脚本启动时一致，删稿即释放）。
 */
function voiceOccupationsOfRun(db: Database.Database, runId: string, platform: string,
  slots: readonly ViralVoiceSlot[]): ViralVoiceOccupation[] {
  const rows = db.prepare(`SELECT notesJson,linesJson,bodyText FROM live_mixcut_viral_scripts
    WHERE runId=? AND platform=? AND status='ready' AND deleted=0`).all(runId, platform) as
    Array<{ notesJson: string; linesJson: string; bodyText: string }>;
  const occupied: ViralVoiceOccupation[] = [];
  for (const row of rows) {
    const notes = parseJson<{ voiceOver?: unknown }>(row.notesJson, {});
    if (Object.prototype.hasOwnProperty.call(notes, 'voiceOver')) {
      const value = notes.voiceOver;
      if (!value || typeof value !== 'object') continue;
      const code = typeof (value as { code?: unknown }).code === 'string'
        ? (value as { code: string }).code : null;
      const line = typeof (value as { line?: unknown }).line === 'string'
        ? (value as { line: string }).line : null;
      if (code || line) occupied.push({ code, line });
      continue;
    }
    const texts = [row.bodyText, ...parseJson<Array<{ text?: string }>>(row.linesJson, [])
      .map(line => line.text ?? '')].map(normalizeVoiceOverLine).filter(Boolean);
    for (const slot of slots) {
      const target = normalizeVoiceOverLine(slot.line);
      if (target && texts.some(text => text.includes(target))) occupied.push({ line: slot.line });
    }
  }
  return occupied;
}

/** 抖音主卖点匹配的口播台词：判断方式同单稿写文案的 relatedDouyinVoiceLines。 */
function relatedDouyinVoiceLines(lines: readonly string[], materials: readonly ViralMaterialItem[],
  point: ViralCopySellingPoint | undefined): string[] {
  if (!point) return [];
  const reviewed = new Set((point.relatedVoiceLines ?? []).map(normalizeVoiceOverLine).filter(Boolean));
  if (!reviewed.size) return [];
  return lines.filter(line => {
    const reference = normalizeVoiceOverLine(line);
    if (!reference || !reviewed.has(reference)) return false;
    return materials.every(item => {
      if (!item.voiceOver || normalizeVoiceOverLine(voiceLineText(item) ?? '') !== reference) return true;
      const actual = item.voiceReference?.actualText || item.speechText || line;
      return normalizeVoiceOverLine(actual) === reference;
    });
  });
}

/**
 * 补写几条：用这次运行没用过的模板，走 07 的写法（冻结的卖点/素材/口播/去重上下文），
 * 写完自动配镜。整批已有的文案会作为判重上下文，写出来太像就判失败。
 */
export async function supplementViralCopies(db: Database.Database, projectId: string, batchId: string, input: {
  platform: ViralPlatform; count: number; model: TextJsonModel; signal?: AbortSignal;
}): Promise<ViralReviewEditResult> {
  input.signal?.throwIfAborted();
  const view = readViralReviewView(db, projectId, batchId);
  assertScheduled(view, '补写');
  if (!view.edit) throw new BatchDomainError('conflict', '现在不能补写');
  if (view.edit.rerankCopyIndexes.length) {
    throw new BatchDomainError('conflict', '有文案改过还没重新配镜，请先重新配镜再补写');
  }
  if (!isViralPlatform(input.platform)) throw new BatchDomainError('invalid_input', '不认识的平台');
  if (!view.edit.platforms.includes(input.platform)) {
    throw new BatchDomainError('invalid_input', `这个平台不在这次写脚本的设置里：${input.platform}`);
  }
  const count = assertInteger(input.count, '补写条数必须是正整数', 1);
  if (count > VIRAL_SUPPLEMENT_MAX_COPIES) {
    throw new BatchDomainError('invalid_input', `一次最多补写 ${VIRAL_SUPPLEMENT_MAX_COPIES} 条`);
  }
  const context = readRunContext(db, projectId, batchId);
  const used = usedViralTemplateIds(db, context.runId);
  const candidates = readUnusedViralTemplateEntries(db, used, input.platform, supplementTemplateCategory(context.frozen));
  if (candidates.length < count) {
    throw new BatchDomainError('invalid_input',
      `这次运行还有 ${candidates.length} 个没用过的可用模板，不够补写 ${count} 条；请先在设置里导入模板`);
  }
  const chosen = candidates.slice(0, count);
  const materials = readViralMaterialCatalog(db, projectId, batchId, { platform: input.platform }).items;
  const points = context.frozen.points ?? [];
  const platformPoints = input.platform === '抖音' ? copyPointsForPlatform(points, materials, input.platform) : points;
  const batchTexts = context.rows.filter(row => row.ordinal === 0 && row.bodyText.trim()).map(row => row.bodyText);
  const usedTitles = context.rows.filter(row => row.ordinal === 0 && row.title.trim()).map(row => row.title);
  const styleCache = {
    read: (cacheInput: { templateFingerprint: string; modelIdentity: unknown }) =>
      readViralTemplateStyleCache<ViralCopyResult['style']['analysis']>(db, cacheInput.templateFingerprint,
        cacheInput.modelIdentity)?.analysis ?? null,
    write: (cacheInput: { templateFingerprint: string; modelIdentity: unknown; analysis: ViralCopyResult['style']['analysis'] }) => {
      writeViralTemplateStyleCache(db, cacheInput);
    },
  };
  const focusUses = new Map<string, number>();
  const focusCounts = db.prepare(`SELECT json_extract(notesJson, '$.focusPointId') AS id, count(*) AS used
    FROM live_mixcut_viral_scripts WHERE runId=? AND ordinal=0 AND status='ready'
    GROUP BY 1`).all(context.runId) as Array<{ id: string | null; used: number }>;
  for (const { id, used: count } of focusCounts) if (id) focusUses.set(id, count);
  // 补写先扣掉当前运行未删除脚本已占用的名额；删稿后占用自动消失、名额重新可用。
  const voiceSlots = buildPlatformVoiceSlots(materials, input.platform);
  let remainingVoiceSlots = deductVoiceSlots(voiceSlots,
    voiceOccupationsOfRun(db, context.runId, input.platform, voiceSlots));
  const results: Array<{
    entry: ViralTemplateEntryView; result: ViralCopyResult; focusPointId?: string;
    voiceOver: ViralVoiceSlot | null;
  }> = [];
  for (const entry of chosen) {
    input.signal?.throwIfAborted();
    const template = templateInputOf(entry);
    const focusPointId = entry.platform === '抖音'
      ? assignViralCopyFocus(platformPoints, template, focusUses) : undefined;
    const douyin = isDouyinTemplateCode(entry.scriptCode);
    const point = douyin && focusPointId
      ? platformPoints.find(candidate => candidate.id === focusPointId) : undefined;
    const candidate: ViralVoiceCandidate = {
      douyin,
      focusPointId,
      matchedVoiceLines: point
        ? relatedDouyinVoiceLines(voiceSlots.map(slot => slot.line), materials, point) : undefined,
    };
    // 每条补写脚本最多领 1 个名额；用完就按纯配音写，不影响别的脚本。
    const voiceOver = assignVoiceSlots(remainingVoiceSlots, [candidate])[0] ?? null;
    if (voiceOver) remainingVoiceSlots = remainingVoiceSlots.filter(slot => slot.code !== voiceOver.code);
    const result = await writeViralCopy({
      template,
      platform: input.platform,
      durationSec: Number(context.frozen.durations?.[input.platform] ?? VIRAL_DEFAULT_DURATIONS[input.platform]),
      sellingPoints: points,
      focusPointId,
      materials,
      voLines: context.frozen.voLinesByPlatform?.[input.platform] ?? context.voLines,
      voiceOverAssignment: voiceOver,
      batchTexts: [...batchTexts],
      usedTitles: [...usedTitles],
      siblingVariants: [],
    }, {
      model: input.model,
      signal: input.signal ?? new AbortController().signal,
      styleCache,
      maxCalls: COPY_MAX_CALLS,
    });
    // 整批判重：和已写好的文案太像就不收，不让这一批查重变差。
    if (batchTexts.some(existing => copiesTooSimilar(result.bodyText, existing, context.voLines))) {
      throw new ViralCopyError('duplicate_copy', '补写的文案和本批已有文案太像，请重试', result.callCount);
    }
    batchTexts.push(result.bodyText);
    usedTitles.push(result.title);
    results.push({ entry, result, focusPointId, voiceOver });
  }
  const copies = copiesOf(context.frozen, context.rows);
  // 删掉的份次还占着 (runId, ordinal, copyIndex) 唯一键，编号要按整个运行取，不能只看还没删的行。
  const maxCopyIndex = Number((db.prepare('SELECT max(copyIndex) AS value FROM live_mixcut_viral_scripts WHERE runId=?')
    .get(context.runId) as { value: number | null }).value ?? 0);
  const nextCopyIndex = maxCopyIndex + 1;
  const inserted: number[] = [];
  const now = new Date().toISOString();
  const totalCalls = results.reduce((sum, item) => sum + item.result.callCount, 0);
  db.transaction(() => {
    results.forEach((item, index) => {
      const copyIndex = nextCopyIndex + index;
      inserted.push(copyIndex);
      const notesJson = JSON.stringify({
        note: item.result.note, warnings: item.result.warnings, noteMissing: item.result.noteMissing,
        style: item.result.style, charCount: item.result.charCount, targetChars: item.result.targetChars,
        focusPointId: item.focusPointId,
        voiceOver: item.voiceOver,
      });
      for (let ordinal = 0; ordinal < copies; ordinal += 1) {
        db.prepare(`INSERT INTO live_mixcut_viral_scripts
          (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
           title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
          VALUES (?,?,?,?,?,?,?,?,?,'ready',?,?,?,?,?,?,NULL,?,?)`).run(
          randomUUID(), context.runId, projectId, batchId, item.entry.id, JSON.stringify(templateInputOf(item.entry)),
          input.platform, copyIndex, ordinal, item.result.title, JSON.stringify(item.result.coverTitleParts),
          item.result.bodyText, JSON.stringify(item.result.lines), notesJson, ordinal === 0 ? item.result.callCount : 0, now, now,
        );
      }
    });
    db.prepare('UPDATE live_mixcut_viral_write_runs SET callCount=callCount+?,countsJson=?,updatedAt=? WHERE id=?')
      .run(totalCalls, runCountsJson(db, context.runId), now, context.runId);
  }).immediate();

  // 写完自动配镜：已有成片全部固定，只给新补的几条排镜头。
  const after = readRunContext(db, projectId, batchId);
  const rankings = [...after.rankings];
  let calls = 0;
  let cachedScripts = 0;
  for (const copyIndex of inserted) {
    const draft = after.drafts.find(group => group.id === `copy-${copyIndex}`);
    if (!draft) continue;
    const ranked = await rankViralScript(db, projectId, {
      draft,
      materials: rankableMaterials(after.materials, draft.platform),
      voLines: platformVoiceLines(after.materials, draft.platform),
      model: input.model,
      signal: input.signal,
    });
    if (ranked.cached) cachedScripts += 1; else calls += 1;
    rankings.push(ranked.ranking);
  }
  const plan = runPlan(after, { rankings, fixedPicks: overridesFrom(after.rows) });
  const next = persistPlan(db, projectId, batchId, after, plan, {
    model: modelIdentityOf(input.model),
    scheduledAt: new Date().toISOString(),
  });
  return {
    view: next,
    message: `已补写 ${results.length} 条（${results.map(item => item.entry.name).join('、')}），并自动配好镜头。`,
    calls,
    cachedScripts,
    written: results.length,
  };
}

/** 确认后再改：开新修订（草稿），旧确认版本和已经开始的批次不受影响。 */
export async function reviseConfirmedViralScripts(db: Database.Database, projectId: string, batchId: string): Promise<ViralReviewEditResult> {
  const view = readViralReviewView(db, projectId, batchId);
  if (view.state !== 'confirmed' || !view.confirmation) {
    throw new BatchDomainError('conflict', '这批脚本还没确认，不需要开新修订');
  }
  const inputs = readFormulaInputs(db, projectId, batchId);
  const draft = await reviseFormulaScriptImport(db, projectId, batchId, view.confirmation.sessionId, {
    expectedRevision: inputs.revision,
  });
  return {
    view: readViralReviewView(db, projectId, batchId),
    message: '已开新修订（草稿）。到「导入脚本表」里核对并确认新修订；已经开始的批次仍用它当时的版本。',
    calls: 0,
    cachedScripts: 0,
    revisionSessionId: draft.id,
  };
}
