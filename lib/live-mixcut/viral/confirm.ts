/**
 * 确认 AI 脚本（工单 08）：把配好镜的成片写成现有脚本导入会话。
 *
 * 做法和 ARCHITECTURE 第 8 节一致：在内存里用 exceljs 生成六列 xlsx
 * （序号、平台、镜头数、预估时长(s)、画面分镜(逻辑镜号组合)、脚本文案），
 * 走 `createFormulaImportSession` + `confirmFormulaImportSession`，
 * 再记一行 `live_mixcut_viral_confirmations`。下游读到的就是普通脚本行。
 *
 * 确认幂等：同一写脚本运行重复确认时直接返回已有的确认记录，不再生成新导入。
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import ExcelJS from 'exceljs';
import { BatchDomainError } from '../errors.ts';
import { confirmFormulaImportSession, createFormulaImportSession, readFormulaInputs } from '../formula/import-store.ts';
import { FORMULA_WORKBOOK_FIELDS } from '../formula/workbook-fields.ts';
import {
  readViralReadyScripts, readViralReviewView, viralScriptFingerprint, type ViralReadyScriptRow, type ViralReviewView,
} from './review.ts';
import type { ViralPlannedFilm } from './planner-types.ts';
import { scheduleViralReview } from './schedule.ts';

export interface ViralConfirmationView {
  id: string;
  runId: string;
  sessionId: string;
  revision: number;
  confirmedAt: string;
}

export interface ViralConfirmResult {
  view: ViralReviewView;
  confirmation: ViralConfirmationView;
  /** true=这次真的生成了导入；false=之前已经确认过，直接返回旧记录。 */
  created: boolean;
}

interface ConfirmationRow {
  id: string;
  runId: string;
  scriptsSessionId: string;
  revision: number;
  confirmedAt: string;
}

function existingConfirmation(db: Database.Database, projectId: string, batchId: string): ConfirmationRow | null {
  return (db.prepare(`SELECT id,runId,scriptsSessionId,revision,confirmedAt FROM live_mixcut_viral_confirmations
    WHERE projectId=? AND batchId=? ORDER BY confirmedAt DESC, rowid DESC LIMIT 1`)
    .get(projectId, batchId) as ConfirmationRow | undefined) ?? null;
}

function confirmationOf(row: ConfirmationRow): ViralConfirmationView {
  return { id: row.id, runId: row.runId, sessionId: row.scriptsSessionId, revision: row.revision, confirmedAt: row.confirmedAt };
}

/** 生成六列脚本表：每条成片一行，按文案序号、份次顺序。 */
async function buildScriptsWorkbook(planned: Array<{ row: ViralReadyScriptRow; film: ViralPlannedFilm }>): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('AI 脚本');
  sheet.addRow([...FORMULA_WORKBOOK_FIELDS.scripts]);
  planned.forEach((item, index) => {
    sheet.addRow([
      index + 1,
      item.row.platform,
      item.film.slots.length,
      Math.max(1, Math.round(item.film.estimatedSeconds)),
      item.film.formula,
      item.row.bodyText,
    ]);
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * 确认这批 AI 脚本。要求已经配镜（审脚本表存在）；未确认前第二步没有脚本输入，
 * 确认后 `readFormulaInputs().scripts` 就是这份六列脚本表。
 */
export async function confirmViralScripts(db: Database.Database, projectId: string, batchId: string, expectedRunId?: string,
  expectedSelection?: readonly string[]): Promise<ViralConfirmResult> {
  const { runId, rows, anchor } = readViralReadyScripts(db, projectId, batchId);
  if (expectedRunId && runId !== expectedRunId) {
    throw new BatchDomainError('conflict', '写作批次已更新，请重新打开审脚本表。');
  }
  if (!runId || !rows.length) {
    throw new BatchDomainError('invalid_input', '还没有写好的 AI 脚本，不能确认');
  }
  const prior = existingConfirmation(db, projectId, batchId);
  if (expectedSelection && !isDeepStrictEqual(anchor?.priorityRowIds, expectedSelection)) {
    throw new BatchDomainError('conflict', '勾选的脚本已变化，请重新生成');
  }
  // 只对「这一次写脚本运行」幂等；后来另写的一批要重新确认。
  if (prior && prior.runId === runId) {
    const view = readViralReviewView(db, projectId, batchId);
    // 修订确认后下游已经换成新会话；确认视图跟着当前下游，不把旧记录改掉。
    return { view, confirmation: view.confirmation ?? confirmationOf(prior), created: false };
  }
  const view = readViralReviewView(db, projectId, batchId);
  if (view.state === 'needs_schedule' || view.state === 'stale') {
    throw new BatchDomainError('conflict', '请先配镜生成审脚本表，再确认');
  }
  if (view.state === 'empty') {
    throw new BatchDomainError('invalid_input', '还没有写好的 AI 脚本，不能确认');
  }
  const planned: Array<{ row: ViralReadyScriptRow; film: ViralPlannedFilm }> = [];
  for (const row of rows) {
    const film = row.arrangement?.film;
    if (film) planned.push({ row, film });
  }
  planned.sort((left, right) => left.row.copyIndex - right.row.copyIndex || left.row.ordinal - right.row.ordinal);
  if (!planned.length) {
    throw new BatchDomainError('conflict', '这批没有排满规矩的成片，全部少出，不能确认');
  }
  const emptyText = planned.find(item => !item.row.bodyText.trim());
  if (emptyText) {
    throw new BatchDomainError('conflict', `第 ${emptyText.row.copyIndex} 条第 ${emptyText.row.ordinal + 1} 份的脚本文案为空，不能确认`);
  }
  const inputs = readFormulaInputs(db, projectId, batchId);
  const fingerprint = viralScriptFingerprint(rows);
  const bytes = await buildScriptsWorkbook(planned);
  const session = await createFormulaImportSession(db, projectId, batchId, {
    kind: 'scripts',
    filename: `AI脚本-${runId.slice(0, 8)}.xlsx`,
    bytes,
    expectedRevision: inputs.revision,
    scriptMetadata: {
      origin: 'ai_script',
      requiresLineMatching: true,
      titles: Object.fromEntries(planned.map((item, index) => [String(index + 1), item.row.title])),
    },
  });
  if (session.preview.issues.length) {
    const first = session.preview.issues[0]!;
    throw new BatchDomainError('conflict', `AI 脚本表有 ${session.preview.issues.length} 行不合格：${first.message}`);
  }
  return db.transaction(() => {
    const existing = existingConfirmation(db, projectId, batchId);
    const current = readViralReadyScripts(db, projectId, batchId);
    if (!isDeepStrictEqual(current.anchor?.priorityRowIds, anchor?.priorityRowIds)) {
      throw new BatchDomainError('conflict', '确认期间勾选的脚本已变化，请重新生成');
    }
    if (existing?.runId === runId) {
      const view = readViralReviewView(db, projectId, batchId);
      return { view, confirmation: view.confirmation ?? confirmationOf(existing), created: false };
    }
    if (current.runId !== runId || viralScriptFingerprint(current.rows) !== fingerprint) {
      throw new BatchDomainError('conflict', '确认期间脚本已更新，请重新审稿');
    }
    let receipt: { sessionId: string; revision: number };
    try {
      receipt = confirmFormulaImportSession(db, projectId, batchId, session.id, {
        expectedRevision: inputs.revision, excludedKeys: [],
      });
    } catch (error) {
      if (error instanceof BatchDomainError) throw error;
      throw new BatchDomainError('conflict', error instanceof Error ? error.message : '确认脚本表失败，请重试');
    }
    const confirmation: ViralConfirmationView = {
      id: randomUUID(), runId, sessionId: session.id, revision: receipt.revision, confirmedAt: new Date().toISOString(),
    };
    db.prepare(`INSERT INTO live_mixcut_viral_confirmations
      (id,runId,projectId,batchId,scriptsSessionId,revision,confirmedAt)
      VALUES (?,?,?,?,?,?,?)`)
      .run(confirmation.id, runId, projectId, batchId, session.id, confirmation.revision, confirmation.confirmedAt);
    return { view: readViralReviewView(db, projectId, batchId), confirmation, created: true };
  }).immediate();
}

/** 生成开始时，将审稿勾选映射为下游已经使用的编号公式和脚本序号。 */
export async function prepareViralDraftGeneration(db: Database.Database, projectId: string, batchId: string, input: {
  runId: string; scriptIds: string[]; updatedAtById?: Record<string, string>; model: TextJsonModel; signal?: AbortSignal;
}): Promise<{ confirmation: ViralConfirmationView; scriptNumbers: string[] }> {
  const { runId, rows } = readViralReadyScripts(db, projectId, batchId);
  if (!runId || runId !== input.runId) throw new BatchDomainError('conflict', '写作批次已更新，请重新核对脚本');
  const ids = new Set(input.scriptIds);
  const selected = rows.filter(row => ids.has(row.id));
  if (!ids.size || selected.length !== ids.size) throw new BatchDomainError('conflict', '所选脚本已变化，请返回审脚本表重新勾选');
  if (input.updatedAtById && selected.some(row => input.updatedAtById![row.id] !== row.updatedAt)) {
    throw new BatchDomainError('conflict', '所选脚本已在其他窗口更新，请返回审脚本表重新核对');
  }
  const emptyBody = selected.find(row => !String(row.bodyText ?? '').trim());
  if (emptyBody) {
    throw new BatchDomainError('conflict',
      `第 ${emptyBody.copyIndex} 条脚本文案为空，请先补全并保存，再进入生成设置`);
  }
  const emptyTitle = selected.find(row => !String(row.title ?? '').trim());
  if (emptyTitle) {
    throw new BatchDomainError('conflict',
      `第 ${emptyTitle.copyIndex} 条脚本标题为空，请先补全并保存，再进入生成设置`);
  }
  let review = readViralReviewView(db, projectId, batchId);
  const priorityRowIds = [...ids];
  // 旧的预排可能只有备用编号。完整匹配可按稿件、素材与模型命中缓存。
  if (review.canSchedule || review.state === 'scheduled') {
    review = await scheduleViralReview(db, projectId, batchId, {
      expectedRunId: runId, priorityRowIds, model: input.model, signal: input.signal,
    });
  }
  const key = (row: { copyIndex: number; ordinal: number }) => `${row.copyIndex}/${row.ordinal}`;
  const selectedKeys = new Set(selected.map(key));
  const planned = review.films.filter(film => film.status === 'planned');
  const scriptNumbers = planned.flatMap((film, index) => selectedKeys.has(key(film)) ? [String(index + 1)] : []);
  if (scriptNumbers.length !== selected.length) {
    const missing = review.films.filter(film => film.status === 'skipped' && selectedKeys.has(key(film)));
    const reasons = missing.map(film => `第 ${film.copyIndex} 条第 ${film.copy} 份：${film.skipReason || '没有足够的可用镜头'}`);
    throw new BatchDomainError('conflict', ['有脚本缺少可用镜头，请补充素材或返回审脚本表调整勾选。', ...reasons].join('\n'));
  }
  input.signal?.throwIfAborted();
  const result = await confirmViralScripts(db, projectId, batchId, runId,
    review.state === 'confirmed' ? undefined : priorityRowIds);
  return { confirmation: result.confirmation, scriptNumbers };
}
