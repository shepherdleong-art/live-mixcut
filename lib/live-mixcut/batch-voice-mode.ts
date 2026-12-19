/**
 * 工单 11：选题策划与生成设置共用的批次当前声音方式（同一读写来源）。
 *
 * 不新增表/列：选题策划的 `live_mixcut_viral_topic_plans.documentJson.settings.voiceMode`
 * 与生成设置的 `live_mixcut_formula_settings.contentJson.production.audio.mode` 都是既有
 * 版本化 JSON。任一侧保存时同步另一侧并比较更新时间，读取时以较新的一侧为准，
 * 避免两个界面各读一份互相覆盖的旧值；没有选题策划文档的旧批次仍只看生成设置。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from './errors.ts';

export type SharedBatchVoiceMode = 'mixed' | 'narration';

interface TopicVoiceRow { revision: number; updatedAt: string; mode: string | null }
interface FormulaVoiceRow { revision: number; createdAt: string; mode: string | null }

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function validPlanningVoiceMode(value: unknown): value is SharedBatchVoiceMode {
  return value === 'mixed' || value === 'narration';
}

export function readTopicPlanVoiceRow(db: Database.Database, projectId: string, batchId: string): TopicVoiceRow | null {
  if (!tableExists(db, 'live_mixcut_viral_topic_plans')) return null;
  const row = db.prepare(`SELECT revision,updatedAt,documentJson FROM live_mixcut_viral_topic_plans
    WHERE projectId=? AND batchId=?`).get(projectId, batchId) as { revision: number; updatedAt: string; documentJson: string } | undefined;
  if (!row) return null;
  let mode: string | null = null;
  try {
    const parsed = JSON.parse(row.documentJson) as { settings?: { voiceMode?: unknown } };
    if (validPlanningVoiceMode(parsed?.settings?.voiceMode)) mode = parsed.settings.voiceMode;
  } catch { /* 损坏文档保持 null，不据它改设置 */ }
  return { revision: row.revision, updatedAt: row.updatedAt, mode };
}

export function readFormulaVoiceRow(db: Database.Database, projectId: string, batchId: string): FormulaVoiceRow | null {
  if (!tableExists(db, 'live_mixcut_formula_settings') || !tableExists(db, 'live_mixcut_formula_collections')) return null;
  const row = db.prepare(`SELECT s.revision,s.createdAt,s.contentJson FROM live_mixcut_formula_settings s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId
    WHERE c.projectId=? AND c.batchId=? ORDER BY s.revision DESC LIMIT 1`).get(projectId, batchId) as
    { revision: number; createdAt: string; contentJson: string } | undefined;
  if (!row) return null;
  let mode: string | null = null;
  try {
    const parsed = JSON.parse(row.contentJson) as { production?: { audio?: { mode?: unknown } } };
    const value = parsed?.production?.audio?.mode;
    if (value === 'mixed' || value === 'narration' || value === 'original') mode = value;
  } catch { /* 损坏设置保持 null */ }
  return { revision: row.revision, createdAt: row.createdAt, mode };
}

/**
 * 批次当前声音方式。两份都存在且不一致时取更新时间较新的一份；时间相同优先选题策划
 * （它是新流程的日常入口）。只有旧『只用原声』且无策划文档时返回它供旧设置兼容读取。
 */
export function readSharedBatchVoiceMode(db: Database.Database, projectId: string, batchId: string): 'mixed' | 'narration' | 'original' {
  const topic = readTopicPlanVoiceRow(db, projectId, batchId);
  const formula = readFormulaVoiceRow(db, projectId, batchId);
  if (topic?.mode && formula?.mode) {
    const topicTime = Date.parse(topic.updatedAt);
    const formulaTime = Date.parse(formula.createdAt);
    if (Number.isFinite(formulaTime) && Number.isFinite(topicTime) && formulaTime > topicTime) {
      return formula.mode as 'mixed' | 'narration' | 'original';
    }
    return topic.mode as SharedBatchVoiceMode;
  }
  if (topic?.mode) return topic.mode as SharedBatchVoiceMode;
  if (formula?.mode) return formula.mode as 'mixed' | 'narration' | 'original';
  return 'mixed';
}

/** 把生成设置保存的新声音方式写回已存在的选题策划文档（保留其余设置与人工内容）。 */
export function syncTopicPlanVoiceMode(db: Database.Database, projectId: string, batchId: string,
  mode: 'mixed' | 'narration' | 'original', now: string): boolean {
  if (mode !== 'mixed' && mode !== 'narration') return false;
  if (!tableExists(db, 'live_mixcut_viral_topic_plans')) return false;
  const row = db.prepare(`SELECT revision,documentJson FROM live_mixcut_viral_topic_plans
    WHERE projectId=? AND batchId=?`).get(projectId, batchId) as { revision: number; documentJson: string } | undefined;
  if (!row) return false;
  let doc: Record<string, unknown>;
  try { doc = JSON.parse(row.documentJson) as Record<string, unknown>; }
  catch { return false; }
  const settings = doc.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings)
    ? doc.settings as Record<string, unknown> : null;
  if (!settings || settings.voiceMode === mode) return false;
  settings.voiceMode = mode;
  doc.settings = settings;
  doc.updatedAt = now;
  const result = db.prepare(`UPDATE live_mixcut_viral_topic_plans SET revision=revision+1,documentJson=?,updatedAt=?
    WHERE projectId=? AND batchId=? AND revision=?`).run(JSON.stringify(doc), now, projectId, batchId, row.revision);
  if (result.changes !== 1) throw new BatchDomainError('conflict', '选题策划设置已更新，请重新读取后保存声音方式');
  return true;
}

/** 把选题策划保存的新声音方式写回最新一条已保存的生成设置（新修订，不改写历史版本）。 */
export function syncFormulaSettingsVoiceMode(db: Database.Database, projectId: string, batchId: string,
  mode: 'mixed' | 'narration', now: string): boolean {
  if (!tableExists(db, 'live_mixcut_formula_settings') || !tableExists(db, 'live_mixcut_formula_collections')) return false;
  const row = db.prepare(`SELECT s.id,s.collectionId,s.revision,s.scriptsSessionId,s.contentJson FROM live_mixcut_formula_settings s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId
    WHERE c.projectId=? AND c.batchId=? ORDER BY s.revision DESC LIMIT 1`).get(projectId, batchId) as
    { id: string; collectionId: string; revision: number; scriptsSessionId: string; contentJson: string } | undefined;
  if (!row) return false;
  let content: Record<string, unknown>;
  try { content = JSON.parse(row.contentJson) as Record<string, unknown>; }
  catch { return false; }
  const production = content.production && typeof content.production === 'object' && !Array.isArray(content.production)
    ? content.production as Record<string, unknown> : null;
  const audio = production?.audio && typeof production.audio === 'object' && !Array.isArray(production.audio)
    ? production.audio as Record<string, unknown> : null;
  if (!production || !audio || audio.mode === mode) return false;
  audio.mode = mode;
  production.audio = audio;
  content.production = production;
  db.prepare(`INSERT INTO live_mixcut_formula_settings
    (id,collectionId,revision,scriptsSessionId,contentJson,createdAt) VALUES (?,?,?,?,?,?)`)
    .run(randomUUID(), row.collectionId, row.revision + 1, row.scriptsSessionId, JSON.stringify(content), now);
  return true;
}
