import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedFormulaMaterialAnalysis, seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-append-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'test.db');
const db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','追加脚本'),('other','其他项目');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { readFormulaScriptReview } = await import('../lib/live-mixcut/formula/script-review.ts');
  const { readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p', 'other']);
  const batch = createBatchProduction(db, 'p', '空批次追加', undefined, { planningMode: 'formula' });
  const first = appendFormulaScripts(db, 'p', batch, {
    requestId: 'empty-1',
    expectedRevision: 0,
    scripts: [
      { title: '同名标题', bodyText: '\r\n第一段首行  \r\n\r\n第二段\t结尾\r' },
      { title: '同名标题', bodyText: '另一篇正文。\n保留第二段。' },
    ],
  });
  assert.equal(first.requestId, 'empty-1');
  assert.equal(first.sessionId, first.scriptsSessionId);
  assert.equal(first.revision, 1);
  assert.equal(first.appendedCount, 2);
  assert.equal(first.totalCount, 2);
  assert.deepEqual(first.appended.map(item => item.scriptNumber), ['1', '2']);
  assert.deepEqual(first.appended.map(item => item.key), first.appended.map(item => item.scriptId));
  assert.notEqual(first.appended[0]!.scriptId, first.appended[1]!.scriptId);
  assert.match(first.appended[0]!.scriptId, /^manuscript:/);

  const inputs = readFormulaInputs(db, 'p', batch);
  assert.equal(inputs.revision, 1);
  assert.equal(inputs.scripts?.sessionId, first.sessionId);
  assert.equal(inputs.scripts?.rows.length, 2);
  const rows = inputs.scripts!.rows as unknown as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map(row => row.scriptId), first.appended.map(item => item.scriptId));
  assert.deepEqual(rows.map(row => row.scriptNumber), ['1', '2']);
  assert.deepEqual(rows.map(row => row.title), ['同名标题', '同名标题']);
  assert.deepEqual(rows.map(row => row.bodyText), [
    '\n第一段首行  \n\n第二段\t结尾\n',
    '另一篇正文。\n保留第二段。',
  ]);
  assert.deepEqual(rows.map(row => row.origin), ['manuscript', 'manuscript']);
  assert.deepEqual(rows.map(row => row.requiresLineMatching), [true, true]);
  assert.ok(rows.every(row => Array.isArray(row.codes) && row.codes.length === 0));
  assert.ok(rows.every(row => row.platform === undefined && row.formula === undefined));

  const review = readFormulaScriptReview(db, 'p', batch);
  assert.equal(review.stale, false);
  assert.equal(review.selection.saved, false);
  assert.deepEqual(review.selection.items, first.appended.map(item => ({ key: item.key, copies: 1 })));
  assert.equal(review.totalCopies, 2);
  const settings = readFormulaSettings(db, 'p', batch);
  assert.equal(settings.stale, false);
  assert.equal(settings.saved, null);
  assert.deepEqual(settings.scripts.map(row => row.key), first.appended.map(item => item.key));

  const retried = appendFormulaScripts(db, 'p', batch, {
    requestId: 'empty-1',
    expectedRevision: 0,
    scripts: [
      { title: '同名标题', bodyText: '\n第一段首行  \n\n第二段\t结尾\n' },
      { title: '同名标题', bodyText: '另一篇正文。\r\n保留第二段。' },
    ],
  });
  assert.deepEqual(retried, first, '同请求标识和同内容重试返回原回执');
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 2, '重试不能重复追加');
  assert.throws(() => appendFormulaScripts(db, 'p', batch, {
    requestId: 'empty-1',
    expectedRevision: 0,
    scripts: [{ title: '同名标题', bodyText: '改变了内容' }],
  }), (error: unknown) => {
    const code = (error as { code?: string }).code;
    assert.equal(code, 'conflict');
    return true;
  });
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 2, '复用请求标识改内容不能写入');

  const independent = appendFormulaScripts(db, 'p', batch, {
    requestId: 'empty-2',
    expectedRevision: 1,
    scripts: [{ title: '同名标题', bodyText: '第三篇独立录入。' }],
  });
  assert.equal(independent.revision, 2);
  assert.equal(independent.appended[0]!.scriptNumber, '3');
  assert.notEqual(independent.appended[0]!.scriptId, first.appended[0]!.scriptId);
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 3, '相同标题独立录入均保留');

  assert.throws(() => appendFormulaScripts(db, 'p', batch, {
    requestId: 'stale-1', expectedRevision: 1, scripts: [{ title: '过期', bodyText: '过期版本不写' }],
  }), /其他页面更新|资料已更新|刷新/);
  assert.equal(readFormulaInputs(db, 'p', batch).revision, 2);
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 3);
  assert.throws(() => appendFormulaScripts(db, 'other', batch, {
    requestId: 'other-project', expectedRevision: 2, scripts: [{ title: '越权', bodyText: '不能跨任务写' }],
  }), /不存在/);
  assert.throws(() => appendFormulaScripts(db, 'p', 'missing-batch', {
    requestId: 'missing-batch', expectedRevision: 0, scripts: [{ title: '缺批次', bodyText: '不能写' }],
  }), /不存在/);

  // 已有三条且保存了部分勾选、不同份数、自定义设置、改稿、逐句映射及手工指定镜头。
  const { createBatchProduction: createBatch } = await import('../lib/live-mixcut/versions.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const {
    createFormulaImportSession, confirmFormulaImportSession, editFormulaScriptRow, reviseFormulaScriptImport,
  } = await import('../lib/live-mixcut/formula/import-store.ts');
  const {
    rewriteFormulaScriptFullText, confirmFormulaDraftSession, readSavedFormulaScriptLineMap,
  } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const { saveFormulaScriptSelection, readFormulaSelectedScriptKeys } = await import('../lib/live-mixcut/formula/script-review.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { readFormulaSelectionRules, saveFormulaSelectionRules } = await import('../lib/live-mixcut/formula/selection-rules.ts');

  const existingBatch = createBatch(db, 'p', '已有三条追加', undefined, { planningMode: 'formula' });
  const assets = new Map<string, string>();
  for (const code of ['M1', 'M2', 'M3', 'M4']) {
    const assetId = `asset-${code}`;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_assets
      (id,projectId,sourceKind,locationJson,contentFingerprint,mediaKind,mediaJson,status,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(assetId, 'p', 'managed',
      JSON.stringify({ kind: 'managed', relativePath: `media/${code}.mp4` }), `fingerprint-${code}`,
      'video', JSON.stringify({ durationUs: 1_000_000, width: 64, height: 96 }), 'online', now, now);
    db.prepare(`INSERT INTO live_mixcut_asset_sources
      (id,assetId,sourceKind,locationJson,health,createdAt) VALUES (?,?,?,?,?,?)`)
      .run(`source-${code}`, assetId, 'managed', JSON.stringify({ kind: 'managed', relativePath: `media/${code}.mp4` }), 'healthy', now);
    registerFormulaAssetBinding(db, 'p', existingBatch, { assetId, sourcePath: `素材/${code}_展示_整体外观_抖音_无人出镜.mp4` });
    assets.set(code, assetId);
  }
  const materialIndex = getFormulaMaterialIndex(db, 'p', existingBatch);
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('脚本');
  worksheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  worksheet.addRow([1, '抖音', 2, 5, '【M1】【M2】', '第一稿原文\n第二句']);
  worksheet.addRow([2, '抖音', 1, 5, '【M2】', '第二稿原文']);
  worksheet.addRow([3, '抖音', 1, 5, '【M3】', '第三稿原文']);
  const imported = await createFormulaImportSession(db, 'p', existingBatch, {
    kind: 'scripts', filename: '旧三条.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: materialIndex.revision,
  });
  assert.deepEqual(imported.preview.issues, []);
  confirmFormulaImportSession(db, 'p', existingBatch, imported.id, {
    expectedRevision: materialIndex.revision, excludedKeys: [],
  });
  const rewritten = await rewriteFormulaScriptFullText(db, 'p', existingBatch, {
    scriptsSessionId: imported.id,
    scriptKey: '1:2',
    text: '第一稿原夲\n第二句',
    expectedRevision: materialIndex.revision + 1,
    expectedDraftRevision: 0,
  });
  confirmFormulaDraftSession(db, 'p', existingBatch, rewritten.session.id, {
    expectedRevision: materialIndex.revision + 1,
    expectedDraftRevision: rewritten.session.draftRevision,
    excludedKeys: [],
  });
  const oldInputs = readFormulaInputs(db, 'p', existingBatch);
  const oldSessionId = oldInputs.scripts!.sessionId;
  const oldRows = oldInputs.scripts!.rows as unknown as Array<{
    key: string; scriptId: string; scriptNumber: string; title?: string; bodyText: string; codes: string[];
  }>;
  assert.deepEqual(oldRows.map(row => row.key), ['1:2', '1:3', '1:4']);
  assert.equal(oldRows[0]!.bodyText, '第一稿原夲\n第二句');
  assert.deepEqual(oldRows[0]!.codes, ['M1', 'M2']);
  const oldLineMap = readSavedFormulaScriptLineMap(db, oldSessionId, '1:2');
  assert.ok(oldLineMap);
  assert.deepEqual(oldLineMap!.lines.map(line => line.text), ['第一稿原夲', '第二句']);

  const selected = await saveFormulaScriptSelection(db, 'p', existingBatch, {
    expectedInputRevision: oldInputs.revision,
    expectedSettingsRevision: 0,
    scriptsSessionId: oldSessionId,
    items: [{ key: oldRows[0]!.key, copies: 2 }, { key: oldRows[2]!.key, copies: 1 }],
  });
  const customSettingsInput = {
    selections: [{ key: oldRows[0]!.key, copies: 2 }, { key: oldRows[2]!.key, copies: 1 }],
    bgm: { mode: 'none' as const, trackIds: [] },
    production: {
      outputPreset: '3x4' as const,
      audio: { mode: 'mixed' as const, tts: null },
      packaging: { mode: 'none' as const, templateIds: [] },
      cover: { mode: 'default' as const, presetIds: [] },
    },
    timing: { mode: 'reference' as const, scope: 'total' as const, overrideDurationSec: null, speechMarginMs: 350 },
  };
  const customSettings = await saveFormulaSettings(db, 'p', existingBatch, {
    expectedInputRevision: oldInputs.revision,
    expectedSettingsRevision: selected.settingsRevision,
    scriptsSessionId: oldSessionId,
    settings: customSettingsInput,
  });
  assert.equal(customSettings.stale, false);
  const rulesBefore = saveFormulaSelectionRules(db, 'p', existingBatch, {
    expectedInputRevision: oldInputs.revision,
    expectedRulesRevision: 0,
    scriptsSessionId: oldSessionId,
    rules: {
      primary: [{ logicalCode: 'M1', assetId: assets.get('M1')! }],
      overrides: [{ scriptKey: oldRows[0]!.key, slotIndex: 1, logicalCode: 'M2', sourceLogicalCode: 'M4', assetId: assets.get('M4')! }],
      rotation: [],
      replacements: [],
    },
  });
  assert.equal(rulesBefore.stale, false);
  assert.equal(rulesBefore.inputRevision, oldInputs.revision + 1);

  const snapshotBefore = {
    oldSession: db.prepare('SELECT previewJson,state,confirmedRevision,excludedKeysJson FROM live_mixcut_formula_import_sessions WHERE id=?').get(oldSessionId),
    settings: db.prepare('SELECT contentJson,revision FROM live_mixcut_formula_settings WHERE scriptsSessionId=? ORDER BY revision').all(oldSessionId),
    rules: db.prepare('SELECT contentJson,revision FROM live_mixcut_formula_selection_rules WHERE scriptsSessionId=? ORDER BY revision').all(oldSessionId),
    lineMap: db.prepare('SELECT linesJson,updatedAt FROM live_mixcut_formula_script_line_maps WHERE scriptsSessionId=? AND scriptKey=?').get(oldSessionId, '1:2'),
  };

  const appendedExisting = appendFormulaScripts(db, 'p', existingBatch, {
    requestId: 'existing-append-1',
    expectedRevision: rulesBefore.inputRevision,
    scripts: [{ title: '新增标题', bodyText: '新增第一段。\n\n新增第二段。' }],
  });
  assert.equal(appendedExisting.revision, rulesBefore.inputRevision + 1);
  assert.equal(appendedExisting.appendedCount, 1);
  assert.equal(appendedExisting.totalCount, 4);
  assert.equal(appendedExisting.appended[0]!.scriptNumber, '4');
  const newSessionId = appendedExisting.sessionId;
  assert.notEqual(newSessionId, oldSessionId);

  const afterInputs = readFormulaInputs(db, 'p', existingBatch);
  const afterRows = afterInputs.scripts!.rows as unknown as Array<{
    key: string; scriptId: string; scriptNumber: string; title?: string; bodyText: string;
    origin: string; requiresLineMatching: boolean; codes: string[]; displayTitle: string;
  }>;
  assert.equal(afterRows.length, 4);
  assert.deepEqual(afterRows.slice(0, 3).map(row => row.key), oldRows.map(row => row.key));
  assert.deepEqual(afterRows.slice(0, 3).map(row => row.scriptId), oldRows.map(row => row.scriptId));
  assert.deepEqual(afterRows.slice(0, 3).map(row => row.scriptNumber), ['1', '2', '3']);
  assert.equal(afterRows[0]!.bodyText, '第一稿原夲\n第二句');
  assert.deepEqual(afterRows[0]!.codes, ['M1', 'M2']);
  assert.equal(afterRows[3]!.key, appendedExisting.appended[0]!.key);
  assert.equal(afterRows[3]!.title, '新增标题');
  assert.equal(afterRows[3]!.displayTitle, '新增标题');
  assert.equal(afterRows[3]!.bodyText, '新增第一段。\n\n新增第二段。');
  assert.equal(afterRows[3]!.origin, 'manuscript');
  assert.equal(afterRows[3]!.requiresLineMatching, true);
  assert.deepEqual(afterRows[3]!.codes, []);

  const afterReview = readFormulaScriptReview(db, 'p', existingBatch);
  assert.equal(afterReview.stale, false, '追加不能让已保存选择过期');
  assert.equal(afterReview.selection.saved, true);
  assert.deepEqual(afterReview.selection.items, [
    { key: oldRows[0]!.key, copies: 2 },
    { key: oldRows[2]!.key, copies: 1 },
  ], '旧勾选与份数不变，新增稿先不勾选');
  assert.equal(afterReview.totalCopies, 3);
  assert.equal(afterReview.scripts.length, 4);
  assert.equal(afterReview.scriptsSessionId, newSessionId);
  assert.deepEqual(readFormulaSelectedScriptKeys(db, 'p', existingBatch), {
    keys: [oldRows[0]!.key, oldRows[2]!.key],
    copies: { [oldRows[0]!.key]: 2, [oldRows[2]!.key]: 1 },
    saved: true,
  });
  const afterSettings = readFormulaSettings(db, 'p', existingBatch);
  assert.equal(afterSettings.stale, false, '生成设置与审阅读取一致且不过期');
  assert.equal(afterSettings.scriptsSessionId, newSessionId);
  assert.equal(afterSettings.scripts.length, 4);
  assert.deepEqual(afterSettings.saved?.settings, customSettingsInput);
  assert.equal(afterSettings.saved?.scriptsSessionId, newSessionId);
  assert.equal(afterSettings.saved?.revision, customSettings.saved!.revision + 1);
  assert.equal(afterReview.settingsRevision, afterSettings.saved?.revision);
  assert.equal(afterReview.inputRevision, afterInputs.revision);
  assert.equal(afterSettings.inputRevision, afterInputs.revision);

  const afterRules = readFormulaSelectionRules(db, 'p', existingBatch);
  assert.equal(afterRules.stale, false, '追加不能让手工指定镜头过期');
  assert.equal(afterRules.scriptsSessionId, newSessionId);
  assert.equal(afterRules.saved?.scriptsSessionId, newSessionId);
  assert.equal(afterRules.saved?.revision, rulesBefore.saved!.revision + 1);
  assert.deepEqual(afterRules.saved?.rules, rulesBefore.saved!.rules);
  const copiedMap = readSavedFormulaScriptLineMap(db, newSessionId, '1:2');
  assert.ok(copiedMap);
  assert.deepEqual(copiedMap!.lines, oldLineMap!.lines, '旧稿逐句映射随新会话保留');
  assert.equal(copiedMap!.updatedAt, oldLineMap!.updatedAt);
  assert.ok(readFormulaInputs(db, 'p', existingBatch).scripts?.sessionId === newSessionId);
  assert.deepEqual(
    db.prepare('SELECT previewJson,state,confirmedRevision,excludedKeysJson FROM live_mixcut_formula_import_sessions WHERE id=?').get(oldSessionId),
    snapshotBefore.oldSession, '旧已确认会话原样保留');
  assert.deepEqual(
    db.prepare('SELECT contentJson,revision FROM live_mixcut_formula_settings WHERE scriptsSessionId=? ORDER BY revision').all(oldSessionId),
    snapshotBefore.settings, '旧设置历史原样保留');
  assert.deepEqual(
    db.prepare('SELECT contentJson,revision FROM live_mixcut_formula_selection_rules WHERE scriptsSessionId=? ORDER BY revision').all(oldSessionId),
    snapshotBefore.rules, '旧人工选片历史原样保留');
  assert.deepEqual(
    db.prepare('SELECT linesJson,updatedAt FROM live_mixcut_formula_script_line_maps WHERE scriptsSessionId=? AND scriptKey=?').get(oldSessionId, '1:2'),
    snapshotBefore.lineMap, '旧逐句映射原样保留');
  const resaved = await saveFormulaScriptSelection(db, 'p', existingBatch, {
    expectedInputRevision: afterInputs.revision,
    expectedSettingsRevision: afterSettings.saved!.revision,
    scriptsSessionId: newSessionId,
    items: [
      { key: oldRows[0]!.key, copies: 2 },
      { key: oldRows[2]!.key, copies: 1 },
      { key: appendedExisting.appended[0]!.key, copies: 1 },
    ],
  });
  assert.equal(resaved.stale, false);
  assert.equal(readFormulaSettings(db, 'p', existingBatch).saved?.scriptsSessionId, newSessionId);
  assert.equal(readFormulaSelectionRules(db, 'p', existingBatch).stale, false);

  // 无已保存选择时，追加后仍是默认全选各一份。
  const unsavedBatch = createBatch(db, 'p', '未保存选择追加', undefined, { planningMode: 'formula' });
  const unsavedOld = await createFormulaImportSession(db, 'p', unsavedBatch, {
    kind: 'scripts', filename: '未保存.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()), expectedRevision: 0,
  });
  confirmFormulaImportSession(db, 'p', unsavedBatch, unsavedOld.id, { expectedRevision: 0, excludedKeys: [] });
  const unsavedAppend = appendFormulaScripts(db, 'p', unsavedBatch, {
    requestId: 'unsaved-append-1', expectedRevision: 1, scripts: [{ title: '追加稿', bodyText: '追加正文' }],
  });
  assert.equal(unsavedAppend.totalCount, 4);
  const unsavedReview = readFormulaScriptReview(db, 'p', unsavedBatch);
  const unsavedSettings = readFormulaSettings(db, 'p', unsavedBatch);
  assert.equal(unsavedReview.selection.saved, false);
  assert.equal(unsavedReview.stale, false);
  assert.equal(unsavedReview.selection.items.length, 4);
  assert.ok(unsavedReview.selection.items.every(item => item.copies === 1));
  assert.equal(unsavedSettings.saved, null);
  assert.equal(unsavedSettings.stale, false);
  assert.deepEqual(unsavedReview.selection.items.map(item => item.key), unsavedSettings.scripts.map(script => script.key));

  // 输入校验：只接收完整稿，限制条数与提交大小，失败不建集合也不写会话。
  const invalidCount = () => (db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_import_sessions s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.batchId=?`).get(validationBatch) as { count: number }).count;
  const validationBatch = createBatch(db, 'p', '追加校验', undefined, { planningMode: 'formula' });
  const expectInvalid = (run: () => unknown, message?: RegExp) => {
    assert.throws(run, (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_input');
      if (message) assert.match((error as Error).message, message);
      return true;
    });
  };
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: '', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /请求标识/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'r'.repeat(201), expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /请求标识/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'bad\u0000id', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /请求标识/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'rev-bad', expectedRevision: -1, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /资料版本/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'rev-bad', expectedRevision: 1.5, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /资料版本/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'scripts-empty', expectedRevision: 0, scripts: [],
  }), /1–10,000/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'missing-title', expectedRevision: 0, scripts: [{ bodyText: '缺标题' }],
  }), /标题格式|标题不能为空/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'missing-body', expectedRevision: 0, scripts: [{ title: '缺正文' }],
  }), /正文格式|正文不能为空/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'blank-body', expectedRevision: 0, scripts: [{ title: '标题', bodyText: ' \r\n\t ' }],
  }), /正文不能为空/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'control-title', expectedRevision: 0, scripts: [{ title: '标题\u0000', bodyText: '正文' }],
  }), /控制字符/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'long-title', expectedRevision: 0, scripts: [{ title: '题'.repeat(65_537), bodyText: '正文' }],
  }), /65,536/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'long-body', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '文'.repeat(65_537) }],
  }), /65,536/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'too-many', expectedRevision: 0,
    scripts: Array.from({ length: 10_001 }, () => ({ title: '标题', bodyText: '正文' })),
  }), /1–10,000/);
  expectInvalid(() => appendFormulaScripts(db, 'p', validationBatch, {
    requestId: 'too-large', expectedRevision: 0,
    scripts: Array.from({ length: 180 }, (_, index) => ({ title: `标题${index}`, bodyText: '字'.repeat(60_000) })),
  }), /超过 10 MiB/);
  assert.equal(readFormulaInputs(db, 'p', validationBatch).revision, 0);
  assert.equal(readFormulaInputs(db, 'p', validationBatch).scripts, null);
  assert.equal(invalidCount(), 0);

  // 当前版本还有待确认脚本预览时冲突，不动原批次。
  const pendingBatch = createBatch(db, 'p', '待确认预览', undefined, { planningMode: 'formula' });
  const pendingDraft = await createFormulaImportSession(db, 'p', pendingBatch, {
    kind: 'scripts', filename: '待确认.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()), expectedRevision: 0,
  });
  confirmFormulaImportSession(db, 'p', pendingBatch, pendingDraft.id, { expectedRevision: 0, excludedKeys: [] });
  const pendingRevision = await reviseFormulaScriptImport(db, 'p', pendingBatch, pendingDraft.id, { expectedRevision: 1 });
  assert.equal(pendingRevision.state, 'draft');
  const pendingCollectionBefore = db.prepare(`SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections
    WHERE batchId=?`).get(pendingBatch);
  assert.throws(() => appendFormulaScripts(db, 'p', pendingBatch, {
    requestId: 'pending-append', expectedRevision: 1, scripts: [{ title: '不能绕过', bodyText: '待确认预览期间不能追加' }],
  }), /待确认|预览/);
  assert.deepEqual(db.prepare(`SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections WHERE batchId=?`).get(pendingBatch),
    pendingCollectionBefore);
  assert.equal(readFormulaInputs(db, 'p', pendingBatch).scripts?.sessionId, pendingDraft.id);

  // 冻结批次拒绝新追加；已提交请求的幂等重试仍返回原回执，不产生第二个会话。
  const { createBatchProductionVersion, updateBatchProductionStatus, getBatchVersion, getBatchProduction } =
    await import('../lib/live-mixcut/versions.ts');
  const frozenBatch = createBatch(db, 'p', '冻结追加', undefined, { planningMode: 'formula' });
  const frozenAppend = appendFormulaScripts(db, 'p', frozenBatch, {
    requestId: 'before-freeze', expectedRevision: 0, scripts: [{ title: '冻结前', bodyText: '冻结前可追加' }],
  });
  createBatchProductionVersion(db, frozenBatch, { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', frozenBatch, 'running');
  assert.equal(readFormulaInputs(db, 'p', frozenBatch).editing.editable, false);
  const frozenCollectionBefore = db.prepare(`SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections WHERE batchId=?`).get(frozenBatch);
  assert.deepEqual(appendFormulaScripts(db, 'p', frozenBatch, {
    requestId: 'before-freeze', expectedRevision: 0, scripts: [{ title: '冻结前', bodyText: '冻结前可追加' }],
  }), frozenAppend, '冻结后重试已成功请求仍返回原回执');
  assert.throws(() => appendFormulaScripts(db, 'p', frozenBatch, {
    requestId: 'before-freeze', expectedRevision: 0, scripts: [{ title: '冻结前', bodyText: '改了内容' }],
  }), /同一请求标识|不同的追加内容/);
  assert.throws(() => appendFormulaScripts(db, 'p', frozenBatch, {
    requestId: 'after-freeze', expectedRevision: 1, scripts: [{ title: '冻结后', bodyText: '冻结后不能写' }],
  }), /冻结/);
  assert.deepEqual(db.prepare(`SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections WHERE batchId=?`).get(frozenBatch),
    frozenCollectionBefore);
  assert.equal(readFormulaInputs(db, 'p', frozenBatch).scripts?.rows.length, 1);

  // 中途异常整批回滚：会话、集合版本、设置和逐句映射均不留半份。
  const rollbackBatch = createBatch(db, 'p', '中途异常回滚', undefined, { planningMode: 'formula' });
  const rollbackDraft = await createFormulaImportSession(db, 'p', rollbackBatch, {
    kind: 'scripts', filename: '回滚.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()), expectedRevision: 0,
  });
  const rollbackMap = await editFormulaScriptRow(db, 'p', rollbackBatch, rollbackDraft.id, {
    expectedRevision: 0, expectedDraftRevision: 0, key: '1:2', values: rollbackDraft.preview.scriptInputs![0]!.values,
  }, {
    updatedAt: new Date().toISOString(),
    lines: [
      { id: 'line-1', text: '第一稿原文', codes: ['M1'] },
      { id: 'line-2', text: '第二句', codes: ['M2'] },
    ],
  });
  confirmFormulaImportSession(db, 'p', rollbackBatch, rollbackDraft.id, {
    expectedRevision: 0, expectedDraftRevision: rollbackMap.draftRevision, excludedKeys: [],
  });
  await saveFormulaSettings(db, 'p', rollbackBatch, {
    expectedInputRevision: 1, expectedSettingsRevision: 0, scriptsSessionId: rollbackDraft.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] } },
  });
  const rollbackSnapshot = {
    collection: db.prepare('SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections WHERE batchId=?').get(rollbackBatch),
    sessions: (db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_import_sessions s
      JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
    settings: (db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_settings s
      JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
    maps: (db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_script_line_maps m
      JOIN live_mixcut_formula_collections c ON c.id=m.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
  };
  db.exec("CREATE TRIGGER fail_append_settings BEFORE INSERT ON live_mixcut_formula_settings BEGIN SELECT RAISE(ABORT, 'fixture append failure'); END");
  assert.throws(() => appendFormulaScripts(db, 'p', rollbackBatch, {
    requestId: 'rollback-1', expectedRevision: 1, scripts: [{ title: '中途失败', bodyText: '整批回滚' }],
  }), /fixture append failure/);
  db.exec('DROP TRIGGER fail_append_settings');
  assert.deepEqual(db.prepare('SELECT revision,scriptsSessionId FROM live_mixcut_formula_collections WHERE batchId=?').get(rollbackBatch),
    rollbackSnapshot.collection);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_import_sessions s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
  rollbackSnapshot.sessions);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_settings s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
  rollbackSnapshot.settings);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_script_line_maps m
    JOIN live_mixcut_formula_collections c ON c.id=m.collectionId WHERE c.batchId=?`).get(rollbackBatch) as { count: number }).count,
  rollbackSnapshot.maps);
  assert.equal(readFormulaInputs(db, 'p', rollbackBatch).scripts?.rows.length, 3);
  const rollbackRetry = appendFormulaScripts(db, 'p', rollbackBatch, {
    requestId: 'rollback-1', expectedRevision: 1, scripts: [{ title: '中途失败', bodyText: '整批回滚' }],
  });
  assert.equal(rollbackRetry.appendedCount, 1);
  assert.equal(rollbackRetry.totalCount, 4);
  assert.deepEqual(appendFormulaScripts(db, 'p', rollbackBatch, {
    requestId: 'rollback-1', expectedRevision: 1, scripts: [{ title: '中途失败', bodyText: '整批回滚' }],
  }), rollbackRetry);
  assert.equal(readSavedFormulaScriptLineMap(db, rollbackRetry.sessionId, '1:2')?.lines.length, 2);

  // 空批次追加后的成稿会话可继续开草稿修订，修订链指向刚追加的会话。
  const reviseBatch = createBatch(db, 'p', '空批次追加后可修订', undefined, { planningMode: 'formula' });
  const reviseAppend = appendFormulaScripts(db, 'p', reviseBatch, {
    requestId: 'revise-empty-1', expectedRevision: 0,
    scripts: [{ title: '成稿一', bodyText: '成稿正文一' }, { title: '成稿二', bodyText: '成稿正文二' }],
  });
  const reopenedRevision = await reviseFormulaScriptImport(db, 'p', reviseBatch, reviseAppend.sessionId, { expectedRevision: 1 });
  assert.equal(reopenedRevision.preview.revisionOf, reviseAppend.sessionId);
  assert.equal(reopenedRevision.preview.rows.length, 2);
  assert.equal(reopenedRevision.preview.manuscripts?.length, 2);

  // 旧生成请求、输出计划和脚本快照在打开输入修订并追加后保持原样；重开可读。
  const { beginFormulaInputRevision } = await import('../lib/live-mixcut/formula/input-revision.ts');
  const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { listOutputPlans } = await import('../lib/live-mixcut/plans.ts');
  const { listScriptSnapshots } = await import('../lib/live-mixcut/scripts.ts');
  const historyBatch = createBatch(db, 'p', '保留旧历史和成片', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', historyBatch, {
    assetId: assets.get('M1')!, sourcePath: '素材/M1_展示_整体外观_抖音_无人出镜.mp4',
  });
  const historyBook = new ExcelJS.Workbook();
  const historySheet = historyBook.addWorksheet('脚本');
  historySheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  historySheet.addRow([1, '抖音', 1, 5, '【M1】', '历史成片文案']);
  const historyImport = await createFormulaImportSession(db, 'p', historyBatch, {
    kind: 'scripts', filename: '历史.xlsx', bytes: Buffer.from(await historyBook.xlsx.writeBuffer()), expectedRevision: 1,
  });
  confirmFormulaImportSession(db, 'p', historyBatch, historyImport.id, { expectedRevision: 1, excludedKeys: [] });
  const historySettings = await saveFormulaSettings(db, 'p', historyBatch, {
    expectedInputRevision: 2, expectedSettingsRevision: 0, scriptsSessionId: historyImport.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] } },
  });
  await seedFormulaMaterialAnalysis({ db }, 'p', historyBatch);
  const historyRequest = await createFormulaGenerationRequest(db, 'p', historyBatch, {
    requestKey: 'history-generation', expectedInputRevision: 2, settingsId: historySettings.saved!.id,
  });
  const historyBefore = {
    request: readFormulaGenerationRequest(db, 'p', historyBatch, historyRequest.id),
    plans: listOutputPlans(db, historyRequest.batchVersionId),
    snapshots: listScriptSnapshots(db, historyRequest.batchVersionId),
    version: getBatchVersion(db, historyBatch, historyRequest.batchVersionId),
    production: getBatchProduction(db, 'p', historyBatch),
    settingRow: db.prepare('SELECT * FROM live_mixcut_formula_settings WHERE id=?').get(historySettings.saved!.id),
    session: db.prepare('SELECT previewJson,state,confirmedRevision FROM live_mixcut_formula_import_sessions WHERE id=?').get(historyImport.id),
  };
  const historyInput = beginFormulaInputRevision(db, 'p', historyBatch, {
    expectedBatchVersionId: historyRequest.batchVersionId, expectedInputRevision: 2,
  });
  assert.equal(historyInput.editable, true);
  const historyAppend = appendFormulaScripts(db, 'p', historyBatch, {
    requestId: 'history-append-1', expectedRevision: 3,
    scripts: [{ title: '历史后追加', bodyText: '追加不碰旧成片。' }],
  });
  assert.equal(historyAppend.revision, 4);
  assert.deepEqual(readFormulaGenerationRequest(db, 'p', historyBatch, historyRequest.id), historyBefore.request,
    '旧生成请求快照不变');
  assert.deepEqual(listOutputPlans(db, historyRequest.batchVersionId), historyBefore.plans, '旧输出计划不变');
  assert.deepEqual(listScriptSnapshots(db, historyRequest.batchVersionId), historyBefore.snapshots, '旧脚本快照不变');
  assert.deepEqual(getBatchVersion(db, historyBatch, historyRequest.batchVersionId), historyBefore.version, '旧冻版不变');
  assert.deepEqual(getBatchProduction(db, 'p', historyBatch), historyBefore.production, '当前制作版本指针不变');
  assert.deepEqual(db.prepare('SELECT * FROM live_mixcut_formula_settings WHERE id=?').get(historySettings.saved!.id),
    historyBefore.settingRow, '旧设置行不变');
  assert.deepEqual(db.prepare('SELECT previewJson,state,confirmedRevision FROM live_mixcut_formula_import_sessions WHERE id=?').get(historyImport.id),
    historyBefore.session, '旧已确认会话不变');

  const reopened = new Database(dbPath);
  try {
    reopened.pragma('foreign_keys=ON');
    const reopenedInputs = readFormulaInputs(reopened, 'p', historyBatch);
    assert.equal(reopenedInputs.scripts?.sessionId, historyAppend.sessionId);
    assert.equal(reopenedInputs.scripts?.rows.length, 2);
    const reopenedReview = readFormulaScriptReview(reopened, 'p', historyBatch);
    assert.equal(reopenedReview.stale, false);
    assert.deepEqual(reopenedReview.selection.items, [{ key: '1:2', copies: 1 }]);
    assert.equal(reopenedReview.scripts[1]!.bodyText, '追加不碰旧成片。');
    assert.equal(readFormulaSettings(reopened, 'p', historyBatch).stale, false);
  } finally {
    reopened.close();
  }

  // 已有手写成稿的独立标题、正文修订与份数同样保留，新追加稿不勾选。
  const { createFormulaManuscriptSession, editFormulaManuscriptRow } = await import('../lib/live-mixcut/formula/import-store.ts');
  const manuscriptBatch = createBatch(db, 'p', '成稿追加', undefined, { planningMode: 'formula' });
  const manuscriptDraft = createFormulaManuscriptSession(db, 'p', manuscriptBatch, {
    filename: '手动添加', expectedRevision: 0,
    scripts: [{ title: '原手写标题', bodyText: '原手写正文\r\n第二段' }],
  });
  const oldManuscriptKey = manuscriptDraft.preview.manuscripts![0]!.key;
  const manuscriptEdited = editFormulaManuscriptRow(db, 'p', manuscriptBatch, manuscriptDraft.id, {
    expectedRevision: 0, expectedDraftRevision: 0, key: oldManuscriptKey,
    title: '  修订标题  ', bodyText: '修订正文\r\n\r\n保留第二段\r',
  });
  confirmFormulaImportSession(db, 'p', manuscriptBatch, manuscriptDraft.id, {
    expectedRevision: 0, expectedDraftRevision: manuscriptEdited.draftRevision, excludedKeys: [],
  });
  await saveFormulaScriptSelection(db, 'p', manuscriptBatch, {
    expectedInputRevision: 1, expectedSettingsRevision: 0, scriptsSessionId: manuscriptDraft.id,
    items: [{ key: oldManuscriptKey, copies: 3 }],
  });
  const manuscriptAppend = appendFormulaScripts(db, 'p', manuscriptBatch, {
    requestId: 'manuscript-append-1', expectedRevision: 1,
    scripts: [{ title: '新入手写稿', bodyText: '新稿正文一\r\n\r\n新稿正文二' }],
  });
  const manuscriptReview = readFormulaScriptReview(db, 'p', manuscriptBatch);
  assert.equal(manuscriptReview.stale, false);
  assert.deepEqual(manuscriptReview.selection.items, [{ key: oldManuscriptKey, copies: 3 }]);
  assert.equal(manuscriptReview.scripts[0]!.key, oldManuscriptKey);
  assert.equal(manuscriptReview.scripts[0]!.title, '  修订标题  ');
  assert.equal(manuscriptReview.scripts[0]!.bodyText, '修订正文\n\n保留第二段\n');
  assert.equal(manuscriptReview.scripts[1]!.key, manuscriptAppend.appended[0]!.key);
  assert.equal(manuscriptReview.scripts[1]!.bodyText, '新稿正文一\n\n新稿正文二');
  const manuscriptRevision = await reviseFormulaScriptImport(db, 'p', manuscriptBatch, manuscriptAppend.sessionId, {
    expectedRevision: manuscriptAppend.revision,
  });
  assert.equal(manuscriptRevision.preview.manuscripts?.length, 2);
  assert.equal(manuscriptRevision.preview.manuscripts?.[0]?.edits.length, 1, '旧手写成稿的修订记录保留');
  assert.equal(manuscriptRevision.preview.manuscripts?.[0]?.values.title, '  修订标题  ');
  assert.equal(manuscriptRevision.preview.manuscripts?.[0]?.values.bodyText, '修订正文\n\n保留第二段\n');

  const semanticBatch = createBatch(db, 'p', '非公式批次', undefined, { planningMode: 'semantic' });
  expectInvalid(() => appendFormulaScripts(db, 'p', semanticBatch, {
    requestId: 'semantic-1', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /不是实拍公式混剪/);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_collections WHERE batchId=?`).get(semanticBatch) as { count: number }).count, 0);

  seedLiveMixcutProjects(options, ['deleted-task']);
  const deletedTaskBatch = createBatch(db, 'deleted-task', '已删除任务批次', undefined, { planningMode: 'formula' });
  db.prepare('UPDATE live_mixcut_projects SET deletedAt=? WHERE id=?').run(new Date().toISOString(), 'deleted-task');
  assert.throws(() => appendFormulaScripts(db, 'deleted-task', deletedTaskBatch, {
    requestId: 'deleted-task-1', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /任务不存在|任务已删除/);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_collections WHERE batchId=?`).get(deletedTaskBatch) as { count: number }).count, 0);
  const deletedBatch = createBatch(db, 'p', '已删除批次', undefined, { planningMode: 'formula' });
  db.prepare('UPDATE live_mixcut_productions SET deletedAt=? WHERE id=?').run(new Date().toISOString(), deletedBatch);
  assert.throws(() => appendFormulaScripts(db, 'p', deletedBatch, {
    requestId: 'deleted-batch-1', expectedRevision: 0, scripts: [{ title: '标题', bodyText: '正文' }],
  }), /批次不存在/);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_collections WHERE batchId=?`).get(deletedBatch) as { count: number }).count, 0);

  const chainBatch = createBatch(db, 'p', '长追加链', undefined, { planningMode: 'formula' });
  const chainFirst = appendFormulaScripts(db, 'p', chainBatch, {
    requestId: 'chain-0', expectedRevision: 0, scripts: [{ title: '链首', bodyText: '链首正文' }],
  });
  let chainRevision = chainFirst.revision;
  let chainSessionId = chainFirst.sessionId;
  for (let index = 1; index <= 21; index += 1) {
    const next = appendFormulaScripts(db, 'p', chainBatch, {
      requestId: `chain-${index}`, expectedRevision: chainRevision,
      scripts: [{ title: `链${index}`, bodyText: `第 ${index} 次追加` }],
    });
    chainRevision = next.revision;
    chainSessionId = next.sessionId;
    assert.equal(next.totalCount, index + 1);
  }
  const { formulaScriptSessionDescendsFrom } = await import('../lib/live-mixcut/formula/import-store.ts');
  assert.equal(formulaScriptSessionDescendsFrom(db, 'p', chainBatch, chainSessionId, chainFirst.sessionId), true,
    '追加修订链超过 20 层仍能追溯到原会话');
  assert.deepEqual(readFormulaInputs(db, 'p', chainBatch).scripts?.rows.map(row => ('scriptNumber' in row ? row.scriptNumber : '')),
    Array.from({ length: 22 }, (_, index) => String(index + 1)));

  console.log('script append: 空批次追加、原文保真、稳定标识与请求幂等通过');
  console.log('script append: 旧稿修订、勾选份数、设置、逐句映射和手工指定保留通过');
  console.log('script append: 校验、冻结、待确认冲突、回滚、旧历史和重开通过');
  console.log('script append: 手写成稿修订、份数与批次类型校验通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
