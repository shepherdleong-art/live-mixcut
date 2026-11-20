/**
 * 全文改稿（工单 07）：把 A 版审稿里改好的整篇文案写回当前脚本修订。
 *
 * 流程沿用现有脚本修订：已确认脚本先开草稿修订，改完仍要整表确认；
 * 保存不启动制作。镜头按 `script-line-align` 对齐：改错字沿用、删句移镜、
 * 移动带镜；新增或换了卖点的句子标成待配镜，旧镜头不能算成新句已配好。
 *
 * 逐行映射按脚本修订保存，重开和后续改稿从同一份读；晚到的旧请求用修订
 * 版本挡掉，不能覆盖较新的稿。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import {
  confirmFormulaImportSession,
  editFormulaScriptRow,
  readFormulaInputs,
  reviseFormulaScriptImport,
  type FormulaImportSessionView,
} from './import-store.ts';
import { getFormulaCollection } from './collection-store.ts';
import { parseFormula } from './parse.ts';
import {
  alignFormulaScriptLines,
  formulaFromLines,
  type FormulaScriptLine,
} from './script-line-align.ts';
import type { FormulaScriptInput } from './script-rows.ts';

export interface FormulaScriptLineMap {
  scriptKey: string;
  lines: FormulaScriptLine[];
  /** 这次改稿对应的脚本修订（导入会话 id）。 */
  scriptsSessionId: string;
  updatedAt: string;
}

export interface FormulaRewriteResult {
  session: FormulaImportSessionView;
  map: FormulaScriptLineMap;
  /** 新增或换了卖点、还没有配镜的行。 */
  pendingLines: FormulaScriptLine[];
  deletedLines: FormulaScriptLine[];
  changed: boolean;
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/**
 * 读取逐行映射。没有保存过时，从已确认脚本的文案和编号公式按行还原：
 * 行数一致就一行对一段编号；行数不一致时按阅读行顺序尽量分配，缺的留空。
 */
export function readFormulaScriptLineMap(db: Database.Database, projectId: string, batchId: string,
  scriptsSessionId: string, scriptKey: string): FormulaScriptLineMap | null {
  if (hasTable(db, 'live_mixcut_formula_script_line_maps')) {
    const row = db.prepare(`SELECT linesJson,updatedAt FROM live_mixcut_formula_script_line_maps
      WHERE scriptsSessionId=? AND scriptKey=?`).get(scriptsSessionId, scriptKey) as {
        linesJson: string; updatedAt: string;
      } | undefined;
    if (row) {
      try {
        return { scriptKey, scriptsSessionId, lines: JSON.parse(row.linesJson) as FormulaScriptLine[], updatedAt: row.updatedAt };
      } catch { /* 损坏时按脚本行还原，不阻断改稿 */ }
    }
  }
  const inputs = readFormulaInputs(db, projectId, batchId);
  const row = (inputs.scripts?.rows ?? []).find(item => 'scriptNumber' in item && item.key === scriptKey);
  if (!row || !('codes' in row)) return null;
  return {
    scriptKey,
    scriptsSessionId,
    lines: deriveLinesFromScript(row.bodyText, row.codes),
    updatedAt: new Date(0).toISOString(),
  };
}

/**
 * 从文案和编号公式还原逐行镜头。
 *
 * 文案行数等于镜头数时一一对应；否则把编号按顺序平均分给各行，
 * 剩余编号落到最后一行。这是兼容读取，不用于判断新句是否已经配好。
 */
export function deriveLinesFromScript(bodyText: string, codes: readonly string[]): FormulaScriptLine[] {
  const texts = bodyText.replace(/\r\n/g, '\n').split('\n');
  const filled = texts.map((text, index) => ({
    id: `line-${index + 1}`,
    text,
    codes: [] as string[],
    // 旧批次只有整条公式，没有逐行对应；这里还原的是兼容读法，
    // 不能把同一句的换行当成「新句还没配镜」。
    pendingShot: false,
  }));
  if (!codes.length) return filled;
  if (texts.length === codes.length) {
    return filled.map((line, index) => ({ ...line, codes: [codes[index]!] }));
  }
  const perLine = Math.floor(codes.length / Math.max(1, texts.length));
  const extra = codes.length % Math.max(1, texts.length);
  let cursor = 0;
  return filled.map((line, index) => {
    const count = perLine + (index < extra ? 1 : 0);
    const slice = codes.slice(cursor, cursor + count);
    cursor += count;
    return { ...line, codes: slice };
  });
}

function writeLineMap(db: Database.Database, collectionId: string, map: FormulaScriptLineMap): void {
  db.prepare(`INSERT INTO live_mixcut_formula_script_line_maps
    (collectionId,scriptsSessionId,scriptKey,linesJson,updatedAt) VALUES (?,?,?,?,?)
    ON CONFLICT(scriptsSessionId,scriptKey) DO UPDATE SET linesJson=excluded.linesJson,updatedAt=excluded.updatedAt`)
    .run(collectionId, map.scriptsSessionId, map.scriptKey, JSON.stringify(map.lines), map.updatedAt);
}

function scriptRowOf(session: FormulaImportSessionView, scriptKey: string): FormulaScriptInput {
  const input = session.preview.scriptInputs?.find(item => item.key === scriptKey);
  if (!input) throw new BatchDomainError('not_found', '这条脚本不在当前修订里，请刷新后重试');
  if (input.blocked.length) throw new BatchDomainError('invalid_input', '这一行含计算或错误单元格，请先在 Excel 转为值后重新导入');
  return input;
}

function normalizeCodes(text: string): string[] {
  return text.split(/\s+/).filter(Boolean).map(code => parseFormula(code, 1)[0]!);
}

/**
 * 保存整篇改稿。
 *
 * `expectedDraftRevision` 是调用方读到的草稿版本；晚到的旧请求会因版本不符
 * 被拒绝。重复保存同一稿直接返回，不重复移镜。
 */
export async function rewriteFormulaScriptFullText(db: Database.Database, projectId: string, batchId: string, input: {
  scriptsSessionId: string;
  scriptKey: string;
  text: string;
  expectedRevision: number;
  expectedDraftRevision: number;
}): Promise<FormulaRewriteResult> {
  if (typeof input.text !== 'string' || !input.text.trim()) throw new BatchDomainError('invalid_input', '全文不能为空');
  if (input.text.length > 65_536) throw new BatchDomainError('invalid_input', '全文不能超过 65,536 字');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.text)) {
    throw new BatchDomainError('invalid_input', '文案里有不能保存的控制字符');
  }
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次还没有脚本资料');

  // 已确认脚本先开草稿修订；已经是草稿时直接用当前预览。
  const inputs = readFormulaInputs(db, projectId, batchId);
  let session: FormulaImportSessionView;
  if (inputs.scripts?.sessionId === input.scriptsSessionId) {
    session = await reviseFormulaScriptImport(db, projectId, batchId, input.scriptsSessionId,
      { expectedRevision: input.expectedRevision });
  } else {
    const draft = inputs.drafts.find(item => item.id === input.scriptsSessionId && item.kind === 'scripts');
    if (!draft) throw new BatchDomainError('conflict', '脚本修订已变化，请刷新后重新打开这条稿');
    session = draft;
  }
  if (session.draftRevision !== input.expectedDraftRevision) {
    throw new BatchDomainError('conflict', '这条稿已在其他窗口更新，请重新读取后再保存');
  }

  const previousMap = readFormulaScriptLineMap(db, projectId, batchId, session.id, input.scriptKey)
    ?? readFormulaScriptLineMap(db, projectId, batchId, input.scriptsSessionId, input.scriptKey);
  const row = scriptRowOf(session, input.scriptKey);
  const previous = previousMap?.lines ?? deriveLinesFromScript(row.values['脚本文案'], normalizeCodes(row.values['画面分镜(逻辑镜号组合)']));
  const aligned = alignFormulaScriptLines({ previous, nextText: input.text, idPrefix: input.scriptKey });
  const { codes, formula } = formulaFromLines(aligned.lines);
  const shotCount = String(codes.length);
  const nextSession = await editFormulaScriptRow(db, projectId, batchId, session.id, {
    expectedRevision: session.baseRevision,
    expectedDraftRevision: session.draftRevision,
    key: input.scriptKey,
    values: {
      ...row.values,
      '脚本文案': input.text,
      '画面分镜(逻辑镜号组合)': formula,
      '镜头数': shotCount,
    },
  });
  const map: FormulaScriptLineMap = {
    scriptKey: input.scriptKey,
    scriptsSessionId: nextSession.id,
    lines: aligned.lines,
    updatedAt: new Date().toISOString(),
  };
  writeLineMap(db, collection.id, map);
  return {
    session: nextSession,
    map,
    // 待配镜只认对齐时明确标出的新增/换卖点行；旧批次按整条公式还原的换行不在此列。
    pendingLines: aligned.lines.filter(line => line.pendingShot),
    deletedLines: aligned.deleted,
    changed: aligned.changes.some(change => change.kind !== 'kept'),
  };
}

/**
 * 新句配镜结果写回（工单 08 使用）：只接受仍属于同一脚本修订的行，
 * 旧修订的迟到结果不能覆盖新稿。
 */
export function applyFormulaLineShot(db: Database.Database, projectId: string, batchId: string, input: {
  scriptsSessionId: string; scriptKey: string; lineId: string; codes: readonly string[];
}): FormulaScriptLineMap {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次还没有脚本资料');
  const map = readFormulaScriptLineMap(db, projectId, batchId, input.scriptsSessionId, input.scriptKey);
  if (!map) throw new BatchDomainError('conflict', '这条稿已更新，请重新读取后再配镜');
  const target = map.lines.find(line => line.id === input.lineId);
  if (!target) throw new BatchDomainError('conflict', '这一行已变化，旧配镜结果已丢弃');
  const next: FormulaScriptLineMap = {
    ...map,
    lines: map.lines.map(line => line.id === input.lineId
      ? { ...line, codes: [...input.codes], pendingShot: false } : line),
    updatedAt: new Date().toISOString(),
  };
  writeLineMap(db, collection.id, next);
  return next;
}

/** 草稿整表确认；确认前不生成，也不启动制作。 */
export async function confirmFormulaDraftSession(db: Database.Database, projectId: string, batchId: string,
  sessionId: string, input: { expectedRevision: number; expectedDraftRevision: number; excludedKeys?: string[] }) {
  const receipt = confirmFormulaImportSession(db, projectId, batchId, sessionId, {
    expectedRevision: input.expectedRevision,
    expectedDraftRevision: input.expectedDraftRevision,
    excludedKeys: input.excludedKeys ?? [],
  });
  return receipt;
}

/** 新建行 id，供外部预览或补写使用。 */
export function formulaLineId(scriptKey: string, index: number): string {
  return `${scriptKey}-new-${index}-${randomUUID().slice(0, 8)}`;
}
