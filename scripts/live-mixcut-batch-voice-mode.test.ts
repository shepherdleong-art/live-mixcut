// 工单 11：选题策划与生成设置共用批次当前声音方式（同一读写来源）。
// 纯 SQLite 内存表夹具，不调模型、不碰文件、不需要生产构建。
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

const {
  readSharedBatchVoiceMode, readTopicPlanVoiceRow, readFormulaVoiceRow,
  syncTopicPlanVoiceMode, syncFormulaSettingsVoiceMode,
} = await import('../lib/live-mixcut/batch-voice-mode.ts');

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE live_mixcut_viral_topic_plans (
    projectId TEXT NOT NULL, batchId TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
    documentJson TEXT NOT NULL DEFAULT '{}', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    PRIMARY KEY(projectId, batchId)
  );
  CREATE TABLE live_mixcut_formula_collections (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL, batchId TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE live_mixcut_formula_settings (
    id TEXT PRIMARY KEY, collectionId TEXT NOT NULL, revision INTEGER NOT NULL,
    scriptsSessionId TEXT NOT NULL, contentJson TEXT NOT NULL, createdAt TEXT NOT NULL,
    UNIQUE(collectionId, revision)
  );
`);

function topicDoc(voiceMode: string) {
  return JSON.stringify({
    version: 'viral-topic-plan-document/1', settings: { voiceMode, copies: 1, platformCounts: {} },
    audiences: [], plans: [], suggestionRun: null, suggestionCache: [],
  });
}
function insertTopic(projectId: string, batchId: string, voiceMode: string, updatedAt: string) {
  db.prepare(`INSERT INTO live_mixcut_viral_topic_plans (projectId,batchId,revision,documentJson,createdAt,updatedAt)
    VALUES (?,?,1,?,?,?)`).run(projectId, batchId, topicDoc(voiceMode), updatedAt, updatedAt);
}
function insertFormulaSettings(projectId: string, batchId: string, voiceMode: string, createdAt: string) {
  const collectionId = `col-${projectId}-${batchId}`;
  db.prepare(`INSERT OR IGNORE INTO live_mixcut_formula_collections (id,projectId,batchId,revision) VALUES (?,?,?,1)`)
    .run(collectionId, projectId, batchId);
  const content = JSON.stringify({
    selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] },
    production: { outputPreset: '3x4', audio: { mode: voiceMode, tts: null },
      packaging: { mode: 'none', templateIds: [] }, cover: { mode: 'default', presetIds: [] } },
    timing: {},
  });
  const current = db.prepare('SELECT COALESCE(MAX(revision),0)+1 AS next FROM live_mixcut_formula_settings WHERE collectionId=?')
    .get(collectionId) as { next: number };
  db.prepare(`INSERT INTO live_mixcut_formula_settings (id,collectionId,revision,scriptsSessionId,contentJson,createdAt)
    VALUES (?,?,?,?,?,?)`).run(`set-${projectId}-${batchId}-${current.next}`, collectionId, current.next, 'sess-1', content, createdAt);
}

// 没有策划文档的旧批次：仍只看已保存的生成设置。
assert.equal(readSharedBatchVoiceMode(db, 'p0', 'b0'), 'mixed');
insertFormulaSettings('p0', 'b0', 'narration', '2026-12-18T10:00:00.000Z');
assert.equal(readSharedBatchVoiceMode(db, 'p0', 'b0'), 'narration', '旧批次没有策划文档时沿用生成设置');
assert.equal(readFormulaVoiceRow(db, 'p0', 'b0')?.mode, 'narration');

// 策划先保存 narration，生成设置未保存时，读共享值应是 narration（写稿/设置唯一一致）。
insertTopic('p1', 'b1', 'narration', '2026-12-18T10:00:00.000Z');
assert.equal(readSharedBatchVoiceMode(db, 'p1', 'b1'), 'narration');
assert.equal(readTopicPlanVoiceRow(db, 'p1', 'b1')?.mode, 'narration');

// 生成设置后保存 mixed（更新更晚）：共享值取较新的一侧，并把生成设置变化同步回策划文档新修订。
insertFormulaSettings('p1', 'b1', 'mixed', '2026-12-18T10:05:00.000Z');
assert.equal(readSharedBatchVoiceMode(db, 'p1', 'b1'), 'mixed', '生成设置较新时以它为准');
const beforeTopicRevision = readTopicPlanVoiceRow(db, 'p1', 'b1')!.revision;
const docBefore = db.prepare("SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId='p1' AND batchId='b1'").get() as { documentJson: string };
db.exec('BEGIN');
assert.equal(syncTopicPlanVoiceMode(db, 'p1', 'b1', 'mixed', '2026-12-18T10:06:00.000Z'), true);
db.exec('COMMIT');
const topicAfter = readTopicPlanVoiceRow(db, 'p1', 'b1')!;
assert.equal(topicAfter.mode, 'mixed');
assert.equal(topicAfter.revision, beforeTopicRevision + 1, '同步声音方式保留其余设置并推进修订');
const docAfter = JSON.parse((db.prepare("SELECT documentJson FROM live_mixcut_viral_topic_plans WHERE projectId='p1' AND batchId='b1'").get() as { documentJson: string }).documentJson);
assert.equal(docAfter.settings.copies, 1, '同步只改 voiceMode，不丢其他策划设置');
assert.deepEqual(JSON.parse(docBefore.documentJson).plans, docAfter.plans, '不改写已有选题/人工内容');
assert.equal(syncTopicPlanVoiceMode(db, 'p1', 'b1', 'mixed', '2026-12-18T10:07:00.000Z'), false, '相同值不重复推进修订');

// 策划改回 narration（更晚）：共享值变为 narration，并把新修订写回生成设置（不覆盖旧历史行）。
assert.equal(syncTopicPlanVoiceMode(db, 'p1', 'b1', 'narration', '2026-12-18T10:08:00.000Z'), true);
const beforeRows = db.prepare("SELECT s.revision,s.contentJson FROM live_mixcut_formula_settings s JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.projectId='p1' AND c.batchId='b1' ORDER BY s.revision").all() as Array<{ revision: number; contentJson: string }>;
assert.equal(beforeRows.length, 1, '同步到生成设置前保持一个历史版本');
db.exec('BEGIN');
assert.equal(syncFormulaSettingsVoiceMode(db, 'p1', 'b1', 'narration', '2026-12-18T10:09:00.000Z'), true);
db.exec('COMMIT');
const afterRows = db.prepare("SELECT s.revision,s.contentJson FROM live_mixcut_formula_settings s JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.projectId='p1' AND c.batchId='b1' ORDER BY s.revision").all() as Array<{ revision: number; contentJson: string }>;
assert.equal(afterRows.length, 2, '生成设置以新修订保存，不覆盖历史版本');
assert.equal(JSON.parse(afterRows[0]!.contentJson).production.audio.mode, 'mixed', '旧历史版本原样保留');
assert.equal(JSON.parse(afterRows[1]!.contentJson).production.audio.mode, 'narration');
assert.equal(JSON.parse(afterRows[1]!.contentJson).selections[0].key, '1:2', '同步声音方式不改选择/份数/其他设置');
assert.equal(syncFormulaSettingsVoiceMode(db, 'p1', 'b1', 'narration', '2026-12-18T10:10:00.000Z'), false, '相同值不新增修订');
assert.equal(readSharedBatchVoiceMode(db, 'p1', 'b1'), 'narration');

// 时间戳相同时优先新流程的选题策划文档。
insertTopic('p2', 'b2', 'narration', '2026-12-18T11:00:00.000Z');
insertFormulaSettings('p2', 'b2', 'mixed', '2026-12-18T11:00:00.000Z');
assert.equal(readSharedBatchVoiceMode(db, 'p2', 'b2'), 'narration');

// 旧仅原声模式：没有策划文档时兼容返回 original，不会被默认 mixed 覆盖。
insertFormulaSettings('p3', 'b3', 'original', '2026-12-18T12:00:00.000Z');
assert.equal(readSharedBatchVoiceMode(db, 'p3', 'b3'), 'original');
assert.equal(syncTopicPlanVoiceMode(db, 'p3', 'b3', 'original', '2026-12-18T12:01:00.000Z'), false, '旧 original 不写入策划声值');

db.close();
console.log('批次声音方式共享读写/同步/历史保留 通过');
