import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

/**
 * 工单 05：独立标题、正文改稿与重开一致性。
 *
 * 使用真实临时 SQLite；不调用模型、不启动制作。覆盖两列成稿和手动批量追加
 * 共用的成稿会话，以及旧六列表与 AI 稿的独立标题/正文策略。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-review-edit-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'test.db');
let db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','审稿改稿');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const {
    createFormulaImportSession, createFormulaManuscriptSession, confirmFormulaImportSession,
    readFormulaInputs, reviseFormulaScriptImport,
  } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { readFormulaScriptReview } = await import('../lib/live-mixcut/formula/script-review.ts');
  const {
    rewriteFormulaScriptFullText, saveFormulaScriptTitle, confirmFormulaDraftSession, readFormulaScriptLineMap,
  } =
    await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const { previewFormulaScriptIntake } = await import('../lib/live-mixcut/formula/script-intake-preview.ts');
  const { readFormulaExternalNarrations } = await import('../lib/live-mixcut/formula/external-narration.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const batch = createBatchProduction(db, 'p', '追加成稿改稿', undefined, { planningMode: 'formula' });
  const appended = appendFormulaScripts(db, 'p', batch, {
    requestId: 'review-edit-append-1',
    expectedRevision: 0,
    scripts: [
      { title: '同名标题', bodyText: '第一段首行。\n\n第二段结尾。' },
      { title: '同名标题', bodyText: '另一篇第一段。\n另一篇第二段。' },
    ],
  });
  assert.equal(appended.appendedCount, 2);
  const firstKey = appended.appended[0]!.key;
  const before = readFormulaScriptReview(db, 'p', batch);
  assert.deepEqual(before.scripts.map(script => script.title), ['同名标题', '同名标题']);
  assert.deepEqual(before.scripts.map(script => script.displayTitle), ['同名标题', '同名标题']);
  assert.notEqual(before.scripts[0]!.scriptId, before.scripts[1]!.scriptId);
  assert.equal('scriptInputs' in appended, false);
  const collectionId = (db.prepare('SELECT id FROM live_mixcut_formula_collections WHERE batchId=?').get(batch) as { id: string }).id;
  db.prepare(`INSERT INTO live_mixcut_formula_external_narrations
    (id,collectionId,scriptsSessionId,scriptKey,revision,baseInputRevision,inputHash,contentJson,createdAt)
    VALUES (?,?,?,?,1,0,'voice-hash',?,?)`).run(
    'external-voice-1', collectionId, before.scriptsSessionId!, firstKey,
    JSON.stringify({
      formatVersion: 1, origin: 'external', text: '第一段首行。\n\n第二段结尾。',
      filename: '整篇配音.wav', srt: '1\n00:00:00,000 --> 00:00:01,000\n测试\n', audio: { id: 'voice-1' },
    }), new Date().toISOString(),
  );

  const renamed = await saveFormulaScriptTitle(db, 'p', batch, {
    scriptsSessionId: before.scriptsSessionId!,
    scriptKey: firstKey,
    title: '第一个独立标题',
    expectedRevision: before.inputRevision,
    expectedDraftRevision: 0,
  });
  assert.equal(renamed.changed, true);
  const renamedReview = readFormulaScriptReview(db, 'p', batch);
  assert.equal(renamedReview.scripts[0]!.title, '第一个独立标题');
  assert.equal(renamedReview.scripts[0]!.displayTitle, '第一个独立标题');
  assert.equal(renamedReview.scripts[0]!.scriptId, before.scripts[0]!.scriptId, '改标题不改变 scriptId');
  assert.equal(renamedReview.scripts[0]!.bodyText, '第一段首行。\n\n第二段结尾。', '只改标题不改正文');
  assert.equal(renamedReview.scripts[1]!.title, '同名标题', '同名另一篇不被连带修改');
  assert.equal(renamedReview.scripts[1]!.bodyText, '另一篇第一段。\n另一篇第二段。');
  assert.equal(renamedReview.scripts[0]!.origin, 'manuscript');
  assert.equal(renamedReview.scripts[0]!.requiresLineMatching, true);
  assert.deepEqual(renamedReview.scripts[0]!.codes, []);
  await assert.rejects(() => saveFormulaScriptTitle(db, 'p', batch, {
    scriptsSessionId: before.scriptsSessionId!,
    scriptKey: firstKey,
    title: '晚到的旧标题',
    expectedRevision: before.inputRevision,
    expectedDraftRevision: 0,
  }), /其他窗口更新|重新读取/);
  assert.equal(readFormulaScriptReview(db, 'p', batch).scripts[0]!.title, '第一个独立标题',
    '过期标题保存不能覆盖较新的草稿');

  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  assert.equal(readFormulaScriptReview(db, 'p', batch).scripts[0]!.title, '第一个独立标题',
    '标题保存草稿后重开立即读到');
  const titleDraftInputs = readFormulaInputs(db, 'p', batch);
  const titleDraft = titleDraftInputs.drafts.find(item => item.id === renamedReview.draft!.sessionId)!;
  assert.equal(titleDraft.preview.manuscripts?.[0]?.values.title, '第一个独立标题');
  assert.equal(titleDraft.preview.manuscripts?.[0]?.values.bodyText, '第一段首行。\n\n第二段结尾。');
  confirmFormulaDraftSession(db, 'p', batch, titleDraft.id, {
    expectedRevision: titleDraftInputs.revision,
    expectedDraftRevision: titleDraft.draftRevision,
  });
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const afterTitleConfirm = readFormulaScriptReview(db, 'p', batch);
  assert.equal(afterTitleConfirm.scripts[0]!.title, '第一个独立标题', '确认改标题并重开后保留标题');
  assert.equal(afterTitleConfirm.scripts[0]!.bodyText, '第一段首行。\n\n第二段结尾。');
  assert.equal(afterTitleConfirm.scripts[1]!.title, '同名标题');
  const narrationAfterTitle = readFormulaExternalNarrations(db, 'p', batch).items.find(item => item.scriptKey === firstKey)!;
  assert.equal(narrationAfterTitle.saved?.filename, '整篇配音.wav', '仅改标题并确认修订后保留已保存配音依据');
  assert.equal(narrationAfterTitle.stale, false, '正文未变时配音依据仍然有效');

  const nextBody = '改后第一段。\r\n\r\n改后第二段。';
  const rewritten = await rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: afterTitleConfirm.scriptsSessionId!,
    scriptKey: firstKey,
    text: nextBody,
    expectedRevision: afterTitleConfirm.inputRevision,
    expectedDraftRevision: 0,
  });
  assert.deepEqual(rewritten.pendingLines, [], '两字段成稿没有固定公式，新正文仍走生成时自动逐句配镜');
  const draftRow = rewritten.session.preview.rows.find(row => row.key === firstKey) as
    { bodyText?: string; title?: string; origin?: string; requiresLineMatching?: boolean; codes?: string[]; formula?: string };
  assert.equal(draftRow.bodyText, '改后第一段。\n\n改后第二段。');
  assert.equal(draftRow.title, '第一个独立标题');
  assert.equal(draftRow.origin, 'manuscript');
  assert.equal(draftRow.requiresLineMatching, true);
  assert.deepEqual(draftRow.codes, []);
  assert.equal(draftRow.formula, undefined);

  const draftReview = readFormulaScriptReview(db, 'p', batch);
  assert.equal(draftReview.scripts[0]!.bodyText, '改后第一段。\n\n改后第二段。', '保存草稿后重开审稿页即读到新正文');
  assert.equal(draftReview.scripts[0]!.title, '第一个独立标题');
  assert.equal(draftReview.scripts[1]!.bodyText, '另一篇第一段。\n另一篇第二段。', '同名另一篇不受影响');

  const draftInputs = readFormulaInputs(db, 'p', batch);
  const draft = draftInputs.drafts.find(item => item.id === rewritten.session.id)!;
  confirmFormulaDraftSession(db, 'p', batch, draft.id, {
    expectedRevision: draftInputs.revision,
    expectedDraftRevision: draft.draftRevision,
  });
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');

  const reopened = readFormulaScriptReview(db, 'p', batch);
  assert.deepEqual(reopened.scripts.map(script => script.scriptId), before.scripts.map(script => script.scriptId),
    '改稿确认并重开后保留独立 scriptId');
  assert.deepEqual(reopened.scripts.map(script => script.title), ['第一个独立标题', '同名标题']);
  assert.equal(reopened.scripts[0]!.bodyText, '改后第一段。\n\n改后第二段。');
  assert.equal(reopened.scripts[1]!.bodyText, '另一篇第一段。\n另一篇第二段。');
  assert.equal(reopened.scripts[0]!.origin, 'manuscript');
  assert.equal(reopened.scripts[0]!.requiresLineMatching, true);
  assert.deepEqual(reopened.scripts[0]!.codes, []);
  const narrationAfterBody = readFormulaExternalNarrations(db, 'p', batch).items.find(item => item.scriptKey === firstKey)!;
  assert.equal(narrationAfterBody.saved?.filename, '整篇配音.wav', '正文改稿确认后仍保留旧配音记录供核对');
  assert.equal(narrationAfterBody.stale, true, '正文改变后旧配音标为过期而不是静默丢失');

  // 同一篇两列 Excel 与手动批量追加，保存重开后标题、正文与换行一致。
  const twoColumnBook = new ExcelJS.Workbook();
  const twoColumnSheet = twoColumnBook.addWorksheet('脚本页');
  twoColumnSheet.addRow(['标题', '正文']);
  twoColumnSheet.addRow(['两列标题', '首段。\r\n\r\n第二段。']);
  const preview = await previewFormulaScriptIntake(Buffer.from(await twoColumnBook.xlsx.writeBuffer()));
  assert.equal(preview.status, 'ready');
  assert.deepEqual(preview.samples, [{ row: 2, title: '两列标题', bodyText: '首段。\n\n第二段。' }]);
  const sameManuscript = [{ title: preview.samples[0]!.title, bodyText: preview.samples[0]!.bodyText }];
  const excelBatch = createBatchProduction(db, 'p', '两列 Excel 成稿', undefined, { planningMode: 'formula' });
  const excelDraft = createFormulaManuscriptSession(db, 'p', excelBatch, {
    filename: '两列成稿.xlsx', expectedRevision: 0, scripts: sameManuscript,
  });
  confirmFormulaImportSession(db, 'p', excelBatch, excelDraft.id, { expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [] });
  const manualBatch = createBatchProduction(db, 'p', '手动批量成稿', undefined, { planningMode: 'formula' });
  appendFormulaScripts(db, 'p', manualBatch, { requestId: 'manual-same-copy', expectedRevision: 0, scripts: sameManuscript });
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const excelReview = readFormulaScriptReview(db, 'p', excelBatch).scripts[0]!;
  const manualReview = readFormulaScriptReview(db, 'p', manualBatch).scripts[0]!;
  assert.equal(excelReview.title, '两列标题');
  assert.equal(manualReview.title, '两列标题');
  assert.equal(excelReview.displayTitle, manualReview.displayTitle);
  assert.equal(excelReview.bodyText, '首段。\n\n第二段。');
  assert.equal(manualReview.bodyText, excelReview.bodyText);
  assert.equal(excelReview.origin, 'manuscript');
  assert.equal(manualReview.origin, 'manuscript');
  assert.equal(excelReview.requiresLineMatching, true);
  assert.equal(manualReview.requiresLineMatching, true);

  // 旧六列稿：标题独立可改，正文改稿仍沿用逐句对齐；旧镜头顺序与新句待配镜都保留。
  const legacyBatch = createBatchProduction(db, 'p', '旧六列表改稿', undefined, { planningMode: 'formula' });
  const legacyBook = new ExcelJS.Workbook();
  const legacySheet = legacyBook.addWorksheet('脚本');
  legacySheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  legacySheet.addRow([1, '抖音', 2, 8, '【M11】【M12】', '旧稿第一句。\n旧稿第二句。']);
  const legacySession = await createFormulaImportSession(db, 'p', legacyBatch, {
    kind: 'scripts', filename: '旧六列.xlsx', bytes: Buffer.from(await legacyBook.xlsx.writeBuffer()), expectedRevision: 0,
  });
  assert.deepEqual(legacySession.preview.issues, []);
  confirmFormulaImportSession(db, 'p', legacyBatch, legacySession.id, { expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [] });
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  await saveFormulaSettings(db, 'p', legacyBatch, {
    expectedInputRevision: 1, expectedSettingsRevision: 0, scriptsSessionId: legacySession.id,
    settings: { selections: [{ key: legacySession.preview.rows[0]!.key, copies: 3 }], bgm: { mode: 'none', trackIds: [] } },
  });
  appendFormulaScripts(db, 'p', legacyBatch, {
    expectedRevision: 1, requestId: 'mixed-revision', scripts: [{ title: '追加标题', bodyText: '追加正文' }],
  });
  const legacyBefore = readFormulaScriptReview(db, 'p', legacyBatch);
  const legacyKey = legacyBefore.scripts[0]!.key;
  assert.equal(legacyBefore.scripts[0]!.title, null);
  assert.equal(legacyBefore.scripts[0]!.displayTitle, '旧稿第一句。');
  const legacyTitle = await saveFormulaScriptTitle(db, 'p', legacyBatch, {
    scriptsSessionId: legacyBefore.scriptsSessionId!, scriptKey: legacyKey, title: '旧稿独立标题',
    expectedRevision: legacyBefore.inputRevision, expectedDraftRevision: 0,
  });
  assert.equal(legacyTitle.changed, true);
  const legacyDraftReview = readFormulaScriptReview(db, 'p', legacyBatch);
  assert.equal(legacyDraftReview.scripts[0]!.title, '旧稿独立标题');
  assert.equal(legacyDraftReview.scripts[0]!.displayTitle, '旧稿独立标题');
  assert.equal(legacyDraftReview.scripts[0]!.bodyText, '旧稿第一句。\n旧稿第二句。');
  assert.deepEqual(legacyDraftReview.scripts[0]!.codes, ['M11', 'M12']);
  assert.deepEqual(readFormulaScriptLineMap(db, 'p', legacyBatch, legacyDraftReview.draft!.sessionId, legacyKey)!
    .lines.map(line => line.codes), [['M11'], ['M12']]);
  const legacyDraft = readFormulaInputs(db, 'p', legacyBatch).drafts.find(item => item.id === legacyDraftReview.draft!.sessionId)!;
  confirmFormulaDraftSession(db, 'p', legacyBatch, legacyDraft.id, {
    expectedRevision: legacyDraft.baseRevision, expectedDraftRevision: legacyDraft.draftRevision,
  });
  const legacyAfterTitle = readFormulaScriptReview(db, 'p', legacyBatch);
  assert.deepEqual(legacyAfterTitle.scripts[1], legacyBefore.scripts[1], '改旧稿标题保留追加稿');
  assert.deepEqual(legacyAfterTitle.selection.items, [{ key: legacyKey, copies: 3 }]);
  assert.equal(legacyAfterTitle.stale, false);
  assert.equal(legacyAfterTitle.scripts[0]!.title, '旧稿独立标题');
  assert.deepEqual(legacyAfterTitle.scripts[0]!.codes, ['M11', 'M12'], '只改标题不改已有镜头/编号');
  const legacyRewrite = await rewriteFormulaScriptFullText(db, 'p', legacyBatch, {
    scriptsSessionId: legacyAfterTitle.scriptsSessionId!, scriptKey: legacyKey,
    text: '旧稿第二句。\n旧稿第一句。\n新加一句。',
    expectedRevision: legacyAfterTitle.inputRevision, expectedDraftRevision: 0,
  });
  assert.deepEqual(legacyRewrite.map.lines.map(line => line.codes.join(',')), ['M12', 'M11', '']);
  assert.deepEqual(legacyRewrite.pendingLines.map(line => line.text), ['新加一句。']);
  assert.equal((legacyRewrite.session.preview.rows[0] as { title?: string }).title, '旧稿独立标题');
  assert.equal((legacyRewrite.session.preview.rows[0] as { bodyText: string }).bodyText, '旧稿第二句。\n旧稿第一句。\n新加一句。');
  assert.equal((legacyRewrite.session.preview.rows[0] as { formula?: string }).formula, '【M12】【M11】');
  const legacyDraft2 = readFormulaInputs(db, 'p', legacyBatch).drafts[0]!;
  confirmFormulaDraftSession(db, 'p', legacyBatch, legacyDraft2.id, {
    expectedRevision: legacyDraft2.baseRevision, expectedDraftRevision: legacyDraft2.draftRevision,
  });
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const legacyReopened = readFormulaScriptReview(db, 'p', legacyBatch).scripts[0]!;
  assert.deepEqual(readFormulaScriptReview(db, 'p', legacyBatch).scripts[1], legacyBefore.scripts[1], '改旧稿正文保留追加稿');
  assert.equal(legacyReopened.title, '旧稿独立标题');
  assert.equal(legacyReopened.bodyText, '旧稿第二句。\n旧稿第一句。\n新加一句。');
  assert.deepEqual(legacyReopened.codes, ['M12', 'M11']);

  // AI 六列稿：标题单独保存，正文修订沿用对齐与待配镜，重开保留来源/标题/正文。
  const aiBatch = createBatchProduction(db, 'p', 'AI 稿修订', undefined, { planningMode: 'formula' });
  const aiBook = new ExcelJS.Workbook();
  const aiSheet = aiBook.addWorksheet('AI 脚本');
  aiSheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  aiSheet.addRow([1, '抖音', 1, 8, '【M31】', 'AI 第一句。']);
  const aiSession = await createFormulaImportSession(db, 'p', aiBatch, {
    kind: 'scripts', filename: 'AI脚本-test.xlsx', bytes: Buffer.from(await aiBook.xlsx.writeBuffer()), expectedRevision: 0,
    scriptMetadata: { origin: 'ai_script', requiresLineMatching: true, titles: { '1': 'AI 独立标题' } },
  });
  confirmFormulaImportSession(db, 'p', aiBatch, aiSession.id, { expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [] });
  const aiBefore = readFormulaScriptReview(db, 'p', aiBatch);
  assert.equal(aiBefore.scripts[0]!.origin, 'ai_script');
  assert.equal(aiBefore.scripts[0]!.title, 'AI 独立标题');
  assert.equal(aiBefore.scripts[0]!.requiresLineMatching, true);
  assert.deepEqual(aiBefore.scripts[0]!.codes, ['M31']);
  const aiTitle = await saveFormulaScriptTitle(db, 'p', aiBatch, {
    scriptsSessionId: aiBefore.scriptsSessionId!, scriptKey: aiBefore.scripts[0]!.key,
    title: 'AI 新标题', expectedRevision: aiBefore.inputRevision, expectedDraftRevision: 0,
  });
  assert.equal(aiTitle.changed, true);
  const aiDraftReview = readFormulaScriptReview(db, 'p', aiBatch);
  assert.equal(aiDraftReview.scripts[0]!.title, 'AI 新标题');
  assert.equal(aiDraftReview.scripts[0]!.bodyText, 'AI 第一句。');
  assert.equal(aiDraftReview.scripts[0]!.origin, 'ai_script');
  assert.deepEqual(aiDraftReview.scripts[0]!.codes, ['M31']);
  const aiDraft = readFormulaInputs(db, 'p', aiBatch).drafts.find(item => item.id === aiDraftReview.draft!.sessionId)!;
  confirmFormulaDraftSession(db, 'p', aiBatch, aiDraft.id, {
    expectedRevision: aiDraft.baseRevision, expectedDraftRevision: aiDraft.draftRevision,
  });
  const aiAfterTitle = readFormulaScriptReview(db, 'p', aiBatch);
  const aiRewrite = await rewriteFormulaScriptFullText(db, 'p', aiBatch, {
    scriptsSessionId: aiAfterTitle.scriptsSessionId!, scriptKey: aiAfterTitle.scripts[0]!.key,
    text: 'AI 第一句。\nAI 新句。', expectedRevision: aiAfterTitle.inputRevision, expectedDraftRevision: 0,
  });
  assert.deepEqual(aiRewrite.map.lines.map(line => line.codes.join(',')), ['M31', '']);
  assert.deepEqual(aiRewrite.pendingLines.map(line => line.text), ['AI 新句。']);
  const aiDraft2 = readFormulaInputs(db, 'p', aiBatch).drafts[0]!;
  confirmFormulaDraftSession(db, 'p', aiBatch, aiDraft2.id, {
    expectedRevision: aiDraft2.baseRevision, expectedDraftRevision: aiDraft2.draftRevision,
  });
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const aiReopened = readFormulaScriptReview(db, 'p', aiBatch).scripts[0]!;
  assert.equal(aiReopened.title, 'AI 新标题');
  assert.equal(aiReopened.bodyText, 'AI 第一句。\nAI 新句。');
  assert.equal(aiReopened.origin, 'ai_script');
  assert.equal(aiReopened.requiresLineMatching, true);
  assert.deepEqual(aiReopened.codes, ['M31']);
  // 再次开修订确认后，scriptId 与标题正文保持。
  const aiInputs = readFormulaInputs(db, 'p', aiBatch);
  const aiRevision = await reviseFormulaScriptImport(db, 'p', aiBatch, aiInputs.scripts!.sessionId, {
    expectedRevision: aiInputs.revision,
  });
  assert.equal((aiRevision.preview.rows[0] as { scriptId: string }).scriptId, aiReopened.scriptId);
  assert.equal((aiRevision.preview.rows[0] as { title?: string }).title, 'AI 新标题');
  assert.equal((aiRevision.preview.rows[0] as { bodyText: string }).bodyText, 'AI 第一句。\nAI 新句。');
  console.log('script review edit: 追加手写稿全文改稿、标题独立、自动配镜策略与重开一致通过');
} finally {
  if (db.open) db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
