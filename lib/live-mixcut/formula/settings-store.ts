import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { listBatchBgmTracks, type BatchBgmTrackView } from '../bgm.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import { readFormulaInputs, formulaScriptSessionMatchesAny } from './import-store.ts';
import type { FormulaScriptRow } from './workbook.ts';
import { isViralPlatform } from '../viral/platforms.ts';
import { parseFormulaSettings, type FormulaSettings } from './settings.ts';
import { checkFormulaMusicSelection, selectFormulaMusicPool } from './settings-music.ts';
import { parseFormulaProductionSettings, type FormulaProductionOptions } from './production-settings.ts';
import { readFormulaProductionOptions, resolveFormulaProductionResources } from './production-options.ts';
import { parseFormulaTimingSettings } from './timing-settings.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import { formulaMaterialAnalysisGap, type FormulaMaterialAnalysisGap } from './material-analysis.ts';
import { formulaVoiceoverSpeechGap, type FormulaVoiceSpeechGap } from './speech-cache.ts';
import { readFormulaScriptScope } from './analysis-scope.ts';
import { formulaScriptFixedCopiesOne } from './script-contract.ts';
import { readFormulaVoiceRow, readTopicPlanVoiceRow, readSharedBatchVoiceMode, syncTopicPlanVoiceMode } from '../batch-voice-mode.ts';

export interface FormulaSavedSettings {
  id: string; revision: number; scriptsSessionId: string; settings: FormulaSettings; totalCopies: number; createdAt: string;
}
interface DraftSettings {
  runId: string;
  revision: number;
  updatedAtById: Record<string, string>;
  settings: FormulaSettings;
}

export interface FormulaSettingsView {
  draft?: DraftSettings;
  inputRevision: number; scriptsSessionId: string | null; scripts: FormulaScriptRow[];
  hasPendingScripts: boolean; editable: boolean; stale: boolean;
  /** 工单 11：策划与生成设置共用的批次当前声音方式；未保存设置时作为默认值显示。 */
  batchVoiceMode: 'mixed' | 'narration';
  /** 已确认的 AI 脚本：每行固定 1 份，多出的份数已经是独立的脚本行。 */
  viralConfirmed: boolean;
  /** 只有这些稿固定 1 份；追加到 AI 批次的手写稿不在此列。 */
  fixedCopiesOneKeys: string[];
  saved: FormulaSavedSettings | null; tracks: BatchBgmTrackView[];
  productionOptions: FormulaProductionOptions;
  /** 缺画面分析或有效片段的素材（按编号）。 */
  materialAnalysis: FormulaMaterialAnalysisGap;
  /** 原声＋配音模式还缺口播原声区间的素材（按编号）。 */
  voiceoverSpeech: FormulaVoiceSpeechGap;
}

/**
 * 这批脚本是不是「AI 写脚本」确认来的。是的话第二步每行固定 1 份：
 * 多出的份数在确认前就已经是独立脚本行，再按同号轮换只会出几乎一样的片子。
 */
function isViralConfirmedScripts(db: Database.Database, projectId: string, batchId: string, scriptsSessionId: string | null): boolean {
  if (!scriptsSessionId) return false;
  const rows = db.prepare('SELECT scriptsSessionId FROM live_mixcut_viral_confirmations WHERE projectId=? AND batchId=?')
    .all(projectId, batchId) as Array<{ scriptsSessionId: string }>;
  // 确认 A 之后又开修订确认 B：B 是 A 的修订，也是 AI 脚本确认来的，每行同样固定 1 份。
  return formulaScriptSessionMatchesAny(db, projectId, batchId, scriptsSessionId,
    rows.map(row => row.scriptsSessionId));
}

export function readFormulaSettings(db: Database.Database, projectId: string, batchId: string): FormulaSettingsView {  const inputs = readFormulaInputs(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  const record = collection && db.prepare(`SELECT id,revision,scriptsSessionId,contentJson,createdAt FROM live_mixcut_formula_settings
    WHERE collectionId=? ORDER BY revision DESC LIMIT 1`).get(collection.id) as {
      id: string; revision: number; scriptsSessionId: string; contentJson: string; createdAt: string;
    } | undefined;
  const stored = record ? JSON.parse(record.contentJson) as FormulaSettings : null;
  const settings = stored ? {
    ...stored,
    production: parseFormulaProductionSettings(stored.production), timing: parseFormulaTimingSettings(stored.timing),
  } : null;
  const topicVoice = readTopicPlanVoiceRow(db, projectId, batchId);
  const formulaVoice = readFormulaVoiceRow(db, projectId, batchId);
  const topicIsCurrent = Boolean(topicVoice?.mode) && (!formulaVoice
    || !Number.isFinite(Date.parse(topicVoice!.updatedAt)) || !Number.isFinite(Date.parse(formulaVoice.createdAt))
    || Date.parse(topicVoice!.updatedAt) >= Date.parse(formulaVoice.createdAt));
  if (settings && topicVoice?.mode && topicIsCurrent) {
    settings.production = { ...settings.production,
      audio: { ...settings.production.audio, mode: topicVoice.mode as 'mixed' | 'narration' } };
  }
  const sharedVoice = readSharedBatchVoiceMode(db, projectId, batchId);
  const batchVoiceMode: 'mixed' | 'narration' = sharedVoice === 'narration' ? 'narration' : 'mixed';
  if (settings && !isViralPlatform(settings.platform)) delete settings.platform;
  const saved = record && settings ? { id: record.id, revision: record.revision, scriptsSessionId: record.scriptsSessionId,
    settings, totalCopies: settings.selections.reduce((total, item) => total + item.copies, 0), createdAt: record.createdAt } : null;
  const editable = readFormulaInputEditing(db, projectId, batchId).editable;
  const scripts = (inputs.scripts?.rows ?? []).filter((row): row is FormulaScriptRow => 'scriptNumber' in row);
  const fixedCopiesOneKeys = scripts.filter(formulaScriptFixedCopiesOne).map(script => script.key);
  // 待分析数按这次选中的脚本算，和生成前检查一致；还没选脚本时退回全部脚本。
  const scope = readFormulaScriptScope(db, projectId, batchId, scripts);
  return { inputRevision: inputs.revision, scriptsSessionId: inputs.scripts?.sessionId ?? null,
    batchVoiceMode,
    scripts, editable, viralConfirmed: isViralConfirmedScripts(db, projectId, batchId, inputs.scripts?.sessionId ?? null),
    fixedCopiesOneKeys,
    hasPendingScripts: inputs.drafts.some(draft => draft.kind === 'scripts' && draft.baseRevision === inputs.revision),
    stale: !!saved && saved.scriptsSessionId !== inputs.scripts?.sessionId,
    saved, tracks: listBatchBgmTracks(db), productionOptions: readFormulaProductionOptions(db),
    materialAnalysis: scope.codes ? formulaMaterialAnalysisGap(db, projectId, batchId, scope.codes)
      : formulaMaterialAnalysisGap(db, projectId, batchId),
    voiceoverSpeech: scope.codes ? formulaVoiceoverSpeechGap(db, projectId, batchId, scope.codes)
      : formulaVoiceoverSpeechGap(db, projectId, batchId) };
}

// 确认脚本表之前没有 scriptsSessionId。按写稿运行保存草稿设置，不能用预配镜制造会话。
export function readDraftSettings(db: Database.Database, projectId: string, batchId: string): DraftSettings | undefined {
  const row = db.prepare(`SELECT r.id,r.settingsJson FROM live_mixcut_viral_write_runs r
    WHERE projectId=? AND batchId=? ORDER BY startedAt DESC,rowid DESC LIMIT 1`).get(projectId, batchId) as
    { id: string; settingsJson: string } | undefined;
  if (!row) return;
  const draft = JSON.parse(row.settingsJson).generationDraft as DraftSettings | undefined;
  if (!draft || draft.runId !== row.id) return;
  const topic = readTopicPlanVoiceRow(db, projectId, batchId);
  if ((topic?.mode === 'mixed' || topic?.mode === 'narration') && draft.settings.production.audio.mode !== 'original') draft.settings.production.audio.mode = topic.mode;
  return draft;
}

export async function saveDraftSettings(db: Database.Database, projectId: string, batchId: string, input: {
  runId: string; expectedInputRevision: number; expectedDraftRevision: number;
  updatedAtById: Record<string, string>; settings: unknown;
}, signal?: AbortSignal): Promise<FormulaSettingsView> {
  const check = () => {
    assertFormulaBatch(db, projectId, batchId, true);
    const latest = db.prepare(`SELECT id,state FROM live_mixcut_viral_write_runs
      WHERE projectId=? AND batchId=? ORDER BY startedAt DESC,rowid DESC LIMIT 1`).get(projectId, batchId) as
      { id: string; state: string } | undefined;
    if (!latest || latest.id !== input.runId || latest.state === 'running'
      || db.prepare('SELECT 1 FROM live_mixcut_viral_confirmations WHERE runId=?').get(latest.id)
      || readFormulaInputs(db, projectId, batchId).revision !== input.expectedInputRevision
      || (readDraftSettings(db, projectId, batchId)?.revision ?? 0) !== input.expectedDraftRevision) {
      throw new BatchDomainError('conflict', '脚本或生成设置已更新，请重新读取后保存');
    }
    const rows = db.prepare(`SELECT id,updatedAt FROM live_mixcut_viral_scripts
      WHERE runId=? AND status='ready' AND deleted=0`).all(latest.id) as { id: string; updatedAt: string }[];
    let settings: FormulaSettings;
    try { settings = parseFormulaSettings(input.settings, rows.map(row => row.id)); }
    catch (error) { throw new BatchDomainError('invalid_input', error instanceof Error ? error.message : '生成设置无效'); }
    const updatedAtById: Record<string, string> = {};
    const byId = new Map(rows.map(row => [row.id, row.updatedAt]));
    for (const { key, copies } of settings.selections) {
      if (copies !== 1 || byId.get(key) !== input.updatedAtById?.[key]) {
        throw new BatchDomainError('conflict', '所选脚本已更新，请返回审脚本表重新核对');
      }
      updatedAtById[key] = byId.get(key)!;
    }
    return { settings, updatedAtById, runId: latest.id, revision: input.expectedDraftRevision + 1 };
  };
  const { settings } = check();
  const music = await checkFormulaMusicSelection(db, settings.bgm, signal);
  signal?.throwIfAborted();
  return db.transaction(() => {
    const draft = check();
    resolveFormulaProductionResources(db, settings.production);
    if (JSON.stringify(selectFormulaMusicPool(db, settings.bgm)) !== JSON.stringify(music)) {
      throw new BatchDomainError('conflict', '曲库已变化，请重新保存设置');
    }
    db.prepare(`UPDATE live_mixcut_viral_write_runs SET settingsJson=json_set(settingsJson,'$.generationDraft',json(?))
      WHERE id=?`).run(JSON.stringify(draft), draft.runId);
    syncTopicPlanVoiceMode(db, projectId, batchId, settings.production.audio.mode, new Date().toISOString());
    return { ...readFormulaSettings(db, projectId, batchId), draft };
  }).immediate();
}

export async function saveFormulaSettings(db: Database.Database, projectId: string, batchId: string, input: {
  expectedInputRevision: number; expectedSettingsRevision: number; scriptsSessionId: string; settings: unknown; signal?: AbortSignal;
}): Promise<FormulaSettingsView> {
  if (!Number.isSafeInteger(input.expectedInputRevision) || input.expectedInputRevision < 0
    || !Number.isSafeInteger(input.expectedSettingsRevision) || input.expectedSettingsRevision < 0
    || typeof input.scriptsSessionId !== 'string' || !input.scriptsSessionId) throw new BatchDomainError('invalid_input', '缺少有效的资料或设置版本');
  const readExpected = () => {
    assertFormulaBatch(db, projectId, batchId, true);
    const current = readFormulaSettings(db, projectId, batchId);
    if (current.inputRevision !== input.expectedInputRevision || current.scriptsSessionId !== input.scriptsSessionId) throw new BatchDomainError('conflict', '脚本或素材已更新，请刷新并重新核对选择');
    if (current.hasPendingScripts) throw new BatchDomainError('conflict', '有待确认的脚本预览，请先确认整表再保存生成设置');
    return current;
  };
  const before = readExpected();
  let settings: FormulaSettings;
  try {
    // 旧客户端只修改脚本/音乐时，保留已经保存的声音、包装与时长设置。
    const incoming = input.settings && typeof input.settings === 'object' && !Array.isArray(input.settings)
      ? { ...input.settings, platform: 'platform' in input.settings ? input.settings.platform : before.saved?.settings.platform,
        production: 'production' in input.settings ? input.settings.production : before.saved?.settings.production,
        timing: 'timing' in input.settings ? input.settings.timing : before.saved?.settings.timing } : input.settings;
    settings = parseFormulaSettings(incoming, before.scripts.map(script => script.key), before.saved?.settings.production.lutId);
  }
  catch (error) { throw new BatchDomainError('invalid_input', error instanceof Error ? error.message : '生成设置无效'); }
  const fixedCopiesOne = new Set(before.fixedCopiesOneKeys);
  if (settings.selections.some(item => fixedCopiesOne.has(item.key) && item.copies !== 1)) {
    throw new BatchDomainError('invalid_input', 'AI 脚本每行固定 1 份：多出的份数已经是独立脚本行，不能再按同号轮换');
  }
  const contentJson = JSON.stringify(settings);
  const checkedProduction = resolveFormulaProductionResources(db, settings.production);
  const checkedMusic = await checkFormulaMusicSelection(db, settings.bgm, input.signal);
  input.signal?.throwIfAborted();
  return db.transaction(() => {
    const current = readExpected();
    if (JSON.stringify(resolveFormulaProductionResources(db, settings.production)) !== JSON.stringify(checkedProduction)) {
      throw new BatchDomainError('conflict', '核验期间调色 LUT、声音或封面预设已变化，请重新核对并保存');
    }
    if (JSON.stringify(selectFormulaMusicPool(db, settings.bgm)) !== JSON.stringify(checkedMusic)) throw new BatchDomainError('conflict', '核验期间曲库已变化，请重新保存设置');
    const revision = current.saved?.revision ?? 0;
    const syncNow = new Date().toISOString();
    if (current.saved?.scriptsSessionId === input.scriptsSessionId && JSON.stringify(current.saved.settings) === contentJson
      && (revision === input.expectedSettingsRevision || revision === input.expectedSettingsRevision + 1)) {
      syncTopicPlanVoiceMode(db, projectId, batchId, settings.production.audio.mode, syncNow);
      return readFormulaSettings(db, projectId, batchId);
    }
    if (revision !== input.expectedSettingsRevision) throw new BatchDomainError('conflict', '设置已在其他页面更新，请重新读取后保存');
    const collection = getFormulaCollection(db, projectId, batchId)!;
    db.prepare(`INSERT INTO live_mixcut_formula_settings (id,collectionId,revision,scriptsSessionId,contentJson,createdAt) VALUES (?,?,?,?,?,?)`)
      .run(randomUUID(), collection.id, revision + 1, input.scriptsSessionId, contentJson, new Date().toISOString());
    syncTopicPlanVoiceMode(db, projectId, batchId, settings.production.audio.mode, syncNow);
    return readFormulaSettings(db, projectId, batchId);
  }).immediate();
}
