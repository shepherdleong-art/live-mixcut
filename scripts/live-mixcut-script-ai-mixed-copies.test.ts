import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

/**
 * 工单 05：AI 确认批次追加手写成稿后，单份限制按稿生效。
 *
 * 真实临时 SQLite；旧 AI 稿仍固定 1 份，新追加手写稿可独立设置份数。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-ai-mixed-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','AI 混批');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const {
    createFormulaImportSession, confirmFormulaImportSession, readFormulaInputs, reviseFormulaScriptImport,
  } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { readFormulaScriptReview } = await import('../lib/live-mixcut/formula/script-review.ts');
  const { readFormulaSettings, saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', 'AI 批次追加手写稿', undefined, { planningMode: 'formula' });

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('AI 脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow([1, '抖音', 1, 8, '【M1】', 'AI 确认稿正文。']);
  const aiSession = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: 'AI脚本-mixed.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: 0, scriptMetadata: { origin: 'ai_script', requiresLineMatching: true, titles: { '1': 'AI 标题' } },
  });
  confirmFormulaImportSession(db, 'p', batch, aiSession.id, {
    expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [],
  });
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES ('run-mixed','p',?,NULL,'completed','done','{}','{}','[]','{}','[]',0,NULL,?,?)`).run(batch, now, now);
  db.prepare(`INSERT INTO live_mixcut_viral_confirmations
    (id,runId,projectId,batchId,scriptsSessionId,revision,confirmedAt) VALUES ('confirm-mixed','run-mixed','p',?,?,1,?)`)
    .run(batch, aiSession.id, now);

  const aiOnly = readFormulaSettings(db, 'p', batch);
  assert.equal(aiOnly.viralConfirmed, true);
  assert.deepEqual(aiOnly.fixedCopiesOneKeys, [aiOnly.scripts[0]!.key]);

  const appended = appendFormulaScripts(db, 'p', batch, {
    requestId: 'mixed-manuscript-1',
    expectedRevision: aiOnly.inputRevision,
    scripts: [{ title: '手写新稿', bodyText: '手写第一句。\n手写第二句。' }],
  });
  const manuscriptKey = appended.appended[0]!.key;
  const mixedSettings = readFormulaSettings(db, 'p', batch);
  const aiKey = aiOnly.scripts[0]!.key;
  assert.equal(mixedSettings.scripts.length, 2);
  assert.deepEqual(mixedSettings.scripts.map(script => script.origin), ['ai_script', 'manuscript']);
  assert.deepEqual(mixedSettings.fixedCopiesOneKeys, [aiKey], '单份限制只落在旧 AI 稿，不落在新追加手写稿');
  const mixedReview = readFormulaScriptReview(db, 'p', batch);
  assert.equal(mixedReview.scripts.find(script => script.key === aiKey)!.fixedCopiesOne, true);
  assert.equal(mixedReview.scripts.find(script => script.key === manuscriptKey)!.fixedCopiesOne, false);

  const base = { bgm: { mode: 'none' as const, trackIds: [] }, production: defaultFormulaProductionSettings() };
  await assert.rejects(() => saveFormulaSettings(db, 'p', batch, {
    expectedInputRevision: mixedSettings.inputRevision,
    expectedSettingsRevision: mixedSettings.saved?.revision ?? 0,
    scriptsSessionId: mixedSettings.scriptsSessionId!,
    settings: { ...base, selections: [{ key: aiKey, copies: 2 }, { key: manuscriptKey, copies: 1 }] },
  }), /固定 1 份/, '旧 AI 稿仍不能按同号轮换多份');
  const saved = await saveFormulaSettings(db, 'p', batch, {
    expectedInputRevision: mixedSettings.inputRevision,
    expectedSettingsRevision: mixedSettings.saved?.revision ?? 0,
    scriptsSessionId: mixedSettings.scriptsSessionId!,
    settings: { ...base, selections: [{ key: aiKey, copies: 1 }, { key: manuscriptKey, copies: 2 }] },
  });
  assert.deepEqual(saved.saved!.settings.selections, [
    { key: aiKey, copies: 1 },
    { key: manuscriptKey, copies: 2 },
  ]);

  // 从混合会话继续开修订并确认：手写稿仍可多份，旧 AI 稿仍固定 1 份。
  const inputs = readFormulaInputs(db, 'p', batch);
  const revision = await reviseFormulaScriptImport(db, 'p', batch, inputs.scripts!.sessionId, {
    expectedRevision: inputs.revision,
  });
  confirmFormulaImportSession(db, 'p', batch, revision.id, {
    expectedRevision: inputs.revision, expectedDraftRevision: revision.draftRevision, excludedKeys: [],
  });
  const afterRevision = readFormulaSettings(db, 'p', batch);
  assert.equal(afterRevision.stale, true, '确认修订后旧设置需重新核对');
  assert.deepEqual(afterRevision.fixedCopiesOneKeys, [aiKey]);
  assert.equal(afterRevision.scripts.find(script => script.key === manuscriptKey)!.origin, 'manuscript');
  const resaved = await saveFormulaSettings(db, 'p', batch, {
    expectedInputRevision: afterRevision.inputRevision,
    expectedSettingsRevision: saved.saved!.revision,
    scriptsSessionId: afterRevision.scriptsSessionId!,
    settings: { ...base, selections: [{ key: aiKey, copies: 1 }, { key: manuscriptKey, copies: 3 }] },
  });
  assert.equal(resaved.saved!.settings.selections.find(item => item.key === manuscriptKey)!.copies, 3);
  console.log('script ai mixed copies: AI 稿固定 1 份、追加手写稿独立多份且修订确认后保持通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
