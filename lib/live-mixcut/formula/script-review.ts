/**
 * 审脚本表（工单 05）：A 版纯文字审稿与共享勾选。
 *
 * 只读视图 + 一个显式保存动作：
 * - 勾选与份数按批次和脚本修订共用一份，生成设置读同一份；
 * - 审稿页只给文字：文案、段落、换行，不出现逐句视频、缩略图、素材编号和贴合分；
 * - 未保存过设置时默认全选，有有效设置时恢复已存选择；
 * - 改全文走现有脚本修订流程（导入会话的 draft），保存不启动制作。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { getFormulaCollection } from './collection-store.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaSettings } from './settings-store.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import type { FormulaScriptRow } from './workbook.ts';
import { defaultFormulaProductionSettings } from './production-settings.ts';
import { readFormulaProductionOptions } from './production-options.ts';
import {
  formulaScriptDefaultRequiresLineMatching, formulaScriptDisplayTitle, formulaScriptFixedCopiesOne,
  type FormulaScriptOrigin,
} from './script-contract.ts';

export interface FormulaScriptReviewScript {
  key: string;
  scriptId: string;
  scriptNumber: string;
  title: string | null;
  displayTitle: string;
  origin: FormulaScriptOrigin;
  requiresLineMatching: boolean;
  fixedCopiesOne: boolean;
  platform: string | null;
  targetDurationSec: number | null;
  /** 连续全文：同一句被两个镜头拆开时也连起来读，保留用户保存的换行。 */
  bodyText: string;
  codes: string[];
  source: { sheet: string; row: number };
}

export interface FormulaScriptReviewView {
  inputRevision: number;
  scriptsSessionId: string | null;
  /** 当前脚本草稿修订（如果已经开过）；保存全文时用它做并发校验。 */
  draft: { sessionId: string; draftRevision: number } | null;
  editable: boolean;
  hasPendingScripts: boolean;
  viralConfirmed: boolean;
  stale: boolean;
  scripts: FormulaScriptReviewScript[];
  /** 当前勾选与份数；还没有保存过设置时是全选、每行 1 份。 */
  selection: { saved: boolean; items: Array<{ key: string; copies: number }> };
  totalCopies: number;
  settingsRevision: number;
}

/** 第一个已配置的配音供应商的默认音色；没有可用供应商时返回 null。 */
function firstConfiguredVoice(db: Database.Database) {
  const provider = readFormulaProductionOptions(db).voices.find(item => item.configured && item.voices.length);
  if (!provider) return null;
  return { providerId: provider.id, voice: provider.voices[0]!.id, speed: 1 };
}

function scriptView(row: FormulaScriptRow): FormulaScriptReviewScript {
  const title = typeof row.title === 'string' && row.title.trim() ? row.title : null;
  return {
    key: row.key,
    scriptId: row.scriptId ?? row.key,
    scriptNumber: row.scriptNumber,
    title,
    displayTitle: row.displayTitle || formulaScriptDisplayTitle({ title, bodyText: row.bodyText }),
    origin: row.origin ?? 'formula_table',
    requiresLineMatching: row.requiresLineMatching ?? formulaScriptDefaultRequiresLineMatching(row.origin ?? 'formula_table'),
    fixedCopiesOne: formulaScriptFixedCopiesOne(row),
    platform: row.platform ?? null,
    targetDurationSec: row.targetDurationSec ?? null,
    bodyText: row.bodyText,
    codes: row.codes,
    source: { sheet: row.source.sheet, row: row.source.row },
  };
}

/**
 * 读取审稿视图。勾选来自已保存设置；保存过但与当前脚本修订不一致时标记 stale，
 * 界面提示重新核对，而不是悄悄沿用旧选择。
 */
export function readFormulaScriptReview(db: Database.Database, projectId: string,
  batchId: string): FormulaScriptReviewView {
  const inputs = readFormulaInputs(db, projectId, batchId);
  const settings = readFormulaSettings(db, projectId, batchId);
  const confirmedSessionId = inputs.scripts?.sessionId ?? null;
  const draft = confirmedSessionId
    ? inputs.drafts.find(item => item.kind === 'scripts' && item.baseRevision === inputs.revision
      && item.preview.revisionOf === confirmedSessionId)
    : undefined;
  const scriptRows = draft
    ? draft.preview.rows.filter((row): row is FormulaScriptRow =>
      'scriptNumber' in row && !draft.excludedKeys.includes(row.key))
    : settings.scripts;
  const scripts = scriptRows.map(scriptView);
  const saved = settings.saved;
  const stale = Boolean(saved && saved.scriptsSessionId !== inputs.scripts?.sessionId);
  const items = saved && !stale
    ? saved.settings.selections.map(item => ({ key: item.key, copies: item.copies }))
    : scripts.map(script => ({ key: script.key, copies: 1 }));
  return {
    inputRevision: inputs.revision,
    scriptsSessionId: inputs.scripts?.sessionId ?? null,
    draft: draft ? { sessionId: draft.id, draftRevision: draft.draftRevision } : null,
    editable: readFormulaInputEditing(db, projectId, batchId).editable,
    hasPendingScripts: settings.hasPendingScripts,
    viralConfirmed: settings.viralConfirmed,
    stale,
    scripts,
    selection: { saved: Boolean(saved && !stale), items },
    totalCopies: items.reduce((total, item) => total + item.copies, 0),
    settingsRevision: saved?.revision ?? 0,
  };
}

/**
 * 保存共享勾选与份数。
 *
 * 只改 `selections`，保留已保存的声音、包装、音乐和时长设置；AI 确认脚本
 * 每行固定 1 份。没有新增制作请求，也不会启动任务。
 */
export async function saveFormulaScriptSelection(db: Database.Database, projectId: string, batchId: string, input: {
  expectedInputRevision: number;
  expectedSettingsRevision: number;
  scriptsSessionId: string;
  items: unknown;
}): Promise<FormulaScriptReviewView> {
  const { saveFormulaSettings } = await import('./settings-store.ts');
  if (!Number.isSafeInteger(input.expectedInputRevision) || input.expectedInputRevision < 0
    || !Number.isSafeInteger(input.expectedSettingsRevision) || input.expectedSettingsRevision < 0
    || typeof input.scriptsSessionId !== 'string' || !input.scriptsSessionId) {
    throw new BatchDomainError('invalid_input', '缺少有效的资料或设置版本');
  }
  if (!Array.isArray(input.items) || input.items.length > 10_000) {
    throw new BatchDomainError('invalid_input', '脚本选择格式不正确');
  }
  const seen = new Set<string>();
  const selections = input.items.map(item => {
    const row = item as { key?: unknown; copies?: unknown } | null;
    if (!row || typeof row.key !== 'string' || !row.key || seen.has(row.key)) {
      throw new BatchDomainError('invalid_input', '脚本选择格式不正确');
    }
    seen.add(row.key);
    const copies = Number(row.copies);
    if (!Number.isSafeInteger(copies) || copies < 1) throw new BatchDomainError('invalid_input', '份数须为正整数');
    return { key: row.key, copies };
  });
  const before = readFormulaSettings(db, projectId, batchId);
  const settings = before.saved?.settings;
  // 只改勾选时，声音、音乐、包装与时长沿用已保存值；第一次保存走默认值。
  const bgm = settings?.bgm ?? { mode: 'none' as const, trackIds: [] };
  const audio = settings?.production.audio ?? defaultFormulaProductionSettings().audio;
  // 声音方式为「原声优先，其余配音」时必须有音色。第一次保存如果还没有音色，
  // 就取当前第一个已配置的配音供应商的默认音色，避免刚选好的勾选一保存
  // 就把设置写成「缺音色」而挡住生成。
  const tts = audio.tts ?? (audio.mode === 'original' ? null : firstConfiguredVoice(db));
  await saveFormulaSettings(db, projectId, batchId, {
    expectedInputRevision: input.expectedInputRevision,
    expectedSettingsRevision: input.expectedSettingsRevision,
    scriptsSessionId: input.scriptsSessionId,
    settings: {
      selections,
      ...(settings?.platform ? { platform: settings.platform } : {}),
      bgm,
      production: { ...(settings?.production ?? defaultFormulaProductionSettings()), audio: { ...audio, tts } },
      timing: settings?.timing,
    },
  });
  return readFormulaScriptReview(db, projectId, batchId);
}

/** 供生成设置读取当前勾选：没有保存过设置时按全选，不写库。 */
export function readFormulaSelectedScriptKeys(db: Database.Database, projectId: string, batchId: string): {
  keys: string[]; copies: Record<string, number>; saved: boolean;
} {
  const collection = getFormulaCollection(db, projectId, batchId);
  const row = collection && db.prepare('SELECT contentJson,scriptsSessionId FROM live_mixcut_formula_settings WHERE collectionId=? ORDER BY revision DESC LIMIT 1')
    .get(collection.id) as { contentJson: string; scriptsSessionId: string } | undefined;
  const inputs = readFormulaInputs(db, projectId, batchId);
  const scripts = (inputs.scripts?.rows ?? []).filter((row): row is FormulaScriptRow => 'scriptNumber' in row);
  if (!row || row.scriptsSessionId !== inputs.scripts?.sessionId) {
    return { keys: scripts.map(script => script.key),
      copies: Object.fromEntries(scripts.map(script => [script.key, 1])), saved: false };
  }
  try {
    const content = JSON.parse(row.contentJson) as { selections?: Array<{ key?: unknown; copies?: unknown }> };
    const items = (content.selections ?? []).flatMap(item => typeof item?.key === 'string' && Number.isSafeInteger(item.copies)
      && (item.copies as number) >= 1 ? [{ key: item.key, copies: item.copies as number }] : []);
    return { keys: items.map(item => item.key), copies: Object.fromEntries(items.map(item => [item.key, item.copies])),
      saved: true };
  } catch {
    return { keys: scripts.map(script => script.key),
      copies: Object.fromEntries(scripts.map(script => [script.key, 1])), saved: false };
  }
}
