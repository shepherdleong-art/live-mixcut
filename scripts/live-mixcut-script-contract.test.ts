import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

async function main() {
  const contract = await import('../lib/live-mixcut/formula/script-contract.ts');
  assert.deepEqual(contract.allocateFormulaScriptNumbers(['1', String(Number.MAX_SAFE_INTEGER)], 2), ['2', '3']);
  const normalized = contract.normalizeFormulaManuscriptInput({
    title: ' \t同名标题 A  ',
    bodyText: '\r\n  第一段首行  \r\n\r\n第二段\t结尾\r',
  });
  assert.equal(normalized.title, ' \t同名标题 A  ', '标题首尾空白原样保留');
  assert.equal(normalized.bodyText, '\n  第一段首行  \n\n第二段\t结尾\n', '只统一换行为 LF，不清洗首尾空白和段落');
  assert.throws(() => contract.normalizeFormulaManuscriptInput({ title: ' \r\n\t ', bodyText: '有效正文' }), /标题不能为空/);
  assert.throws(() => contract.normalizeFormulaManuscriptInput({ title: '有效标题', bodyText: ' \r\n\t ' }), /正文不能为空/);
  assert.throws(() => contract.normalizeFormulaManuscriptInput({ title: '有效标题', bodyText: '有效\u0000正文' }), /控制字符/);
  assert.throws(() => contract.normalizeFormulaManuscriptInput({ title: '标'.repeat(65_537), bodyText: '有效正文' }), /65,536/);
  assert.equal(
    contract.formulaScriptDisplayTitle({ bodyText: '  第一句。\r\n第二句。' }),
    '第一句。',
    '缺标题的历史稿可按首句显示',
  );
  console.log('script contract: 标题正文非空、空白与段落保留、LF 统一和首句回退通过');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-contract-'));
  const dbPath = path.join(root, 'test.db');
  let db = new Database(dbPath);
  try {
    db.pragma('foreign_keys=ON');
    db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','脚本契约');");
    const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
    const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
    const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
    const {
      createFormulaManuscriptSession, confirmFormulaImportSession, readFormulaInputs,
      reviseFormulaScriptImport, editFormulaManuscriptRow,
    } = await import('../lib/live-mixcut/formula/import-store.ts');
    const { readFormulaScriptReview } = await import('../lib/live-mixcut/formula/script-review.ts');
    const { readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');

    const options = { db, ...schemaUpgradeRuntimePaths(root) };
    assert.equal((await checkBatchProductionReadiness(options)).available, true);
    seedLiveMixcutProjects(options, ['p']);
    const batch = createBatchProduction(db, 'p', '成稿契约', undefined, { planningMode: 'formula' });

    const created = createFormulaManuscriptSession(db, 'p', batch, {
      filename: '手动添加',
      expectedRevision: 0,
      scripts: [
        { title: '同名标题', bodyText: '\r\n  第一段首行  \r\n\r\n第二段\t结尾\r' },
        { title: '同名标题', bodyText: '另一篇正文。\n保留第二段。' },
      ],
    });
    assert.deepEqual(created.preview.issues, []);
    assert.equal(created.preview.rows.length, 2);
    const firstRow = created.preview.rows[0] as unknown as Record<string, unknown>;
    const secondRow = created.preview.rows[1] as unknown as Record<string, unknown>;
    assert.equal(firstRow.scriptNumber, '1');
    assert.equal(secondRow.scriptNumber, '2');
    assert.match(String(firstRow.scriptId), /^manuscript:/);
    assert.notEqual(firstRow.scriptId, secondRow.scriptId, '同名稿各自拥有稳定标识');
    assert.equal(firstRow.key, firstRow.scriptId);
    assert.equal(firstRow.origin, 'manuscript');
    assert.equal(firstRow.requiresLineMatching, true);
    assert.equal(firstRow.title, '同名标题');
    assert.equal(firstRow.bodyText, '\n  第一段首行  \n\n第二段\t结尾\n');
    assert.equal(firstRow.platform, undefined, '新稿可暂缺平台');
    assert.equal(firstRow.shotCount, undefined, '新稿可暂缺镜头数');
    assert.equal(firstRow.targetDurationSec, undefined, '新稿可暂缺时长');
    assert.equal(firstRow.formula, undefined, '新稿可暂缺编号公式');
    assert.deepEqual(firstRow.codes, []);

    confirmFormulaImportSession(db, 'p', batch, created.id, {
      expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [],
    });
    db.close();
    db = new Database(dbPath);
    db.pragma('foreign_keys=ON');

    const reopened = readFormulaInputs(db, 'p', batch);
    assert.equal(reopened.scripts?.rows.length, 2, '重开可读两篇同名成稿');
    const reopenedRows = reopened.scripts!.rows as unknown as Array<Record<string, unknown>>;
    assert.deepEqual(reopenedRows.map(row => row.scriptId), [firstRow.scriptId, secondRow.scriptId]);
    assert.deepEqual(reopenedRows.map(row => row.scriptNumber), ['1', '2']);
    assert.deepEqual(reopenedRows.map(row => row.bodyText), [firstRow.bodyText, secondRow.bodyText]);
    const review = readFormulaScriptReview(db, 'p', batch);
    assert.equal(review.scripts.length, 2);
    assert.deepEqual(review.scripts.map(script => script.scriptId), [firstRow.scriptId, secondRow.scriptId]);
    assert.deepEqual(review.scripts.map(script => script.displayTitle), ['同名标题', '同名标题']);
    assert.equal(review.scripts[0]!.origin, 'manuscript');
    assert.equal(review.scripts[0]!.requiresLineMatching, true);
    const generationView = readFormulaSettings(db, 'p', batch);
    assert.equal(generationView.scripts.length, 2, '生成侧读取也包含暂缺编号的新稿');
    assert.equal(generationView.scripts[0]!.origin, 'manuscript');
    assert.equal(generationView.scripts[0]!.requiresLineMatching, true);
    assert.equal(generationView.scripts[0]!.formula, undefined);
    assert.deepEqual(generationView.scripts[0]!.codes, []);
    console.log('script contract: 无编号成稿保存、确认和重开读取通过');

    const revision = await reviseFormulaScriptImport(db, 'p', batch, reopened.scripts!.sessionId, {
      expectedRevision: reopened.revision,
    });
    const firstKey = String(firstRow.scriptId);
    const renamed = editFormulaManuscriptRow(db, 'p', batch, revision.id, {
      expectedRevision: revision.baseRevision,
      expectedDraftRevision: revision.draftRevision,
      key: firstKey,
      title: '只改第一篇的标题',
    });
    const renamedRows = renamed.preview.rows as unknown as Array<Record<string, unknown>>;
    assert.equal(renamedRows[0]!.scriptId, firstKey, '改标题不改变稿件标识');
    assert.equal(renamedRows[0]!.scriptNumber, '1');
    assert.equal(renamedRows[0]!.title, '只改第一篇的标题');
    assert.equal(renamedRows[0]!.bodyText, firstRow.bodyText, '只改标题不改变正文');
    assert.equal(renamedRows[1]!.scriptId, secondRow.scriptId, '同名稿的另一篇保持独立');
    assert.equal(renamedRows[1]!.title, '同名标题');
    assert.equal(renamedRows[1]!.bodyText, secondRow.bodyText);

    assert.throws(() => editFormulaManuscriptRow(db, 'p', batch, revision.id, {
      expectedRevision: revision.baseRevision,
      expectedDraftRevision: renamed.draftRevision,
      key: firstKey,
      title: ' \r\n ',
    }), /标题不能为空/);
    const edited = editFormulaManuscriptRow(db, 'p', batch, revision.id, {
      expectedRevision: revision.baseRevision,
      expectedDraftRevision: renamed.draftRevision,
      key: firstKey,
      bodyText: '\r\n改后第一段  \r\n\r\n改后第二段\r',
    });
    const editedRows = edited.preview.rows as unknown as Array<Record<string, unknown>>;
    assert.equal(editedRows[0]!.scriptId, firstKey);
    assert.equal(editedRows[0]!.scriptNumber, '1');
    assert.equal(editedRows[0]!.title, '只改第一篇的标题');
    assert.equal(editedRows[0]!.bodyText, '\n改后第一段  \n\n改后第二段\n');
    assert.equal(editedRows[1]!.scriptId, secondRow.scriptId);
    assert.equal(editedRows[1]!.title, '同名标题');
    assert.equal(editedRows[1]!.bodyText, secondRow.bodyText);
    assert.equal(edited.preview.manuscripts?.[0]?.edits.length, 2, '两次分别修改标题和正文均有记录');
    assert.throws(() => editFormulaManuscriptRow(db, 'p', batch, revision.id, {
      expectedRevision: revision.baseRevision,
      expectedDraftRevision: renamed.draftRevision,
      key: firstKey,
      bodyText: '旧版本写入',
    }), /预览已更新/);
    confirmFormulaImportSession(db, 'p', batch, revision.id, {
      expectedRevision: reopened.revision,
      expectedDraftRevision: edited.draftRevision,
      excludedKeys: [],
    });
    db.close();
    db = new Database(dbPath);
    db.pragma('foreign_keys=ON');
    const afterEdit = readFormulaScriptReview(db, 'p', batch);
    assert.deepEqual(afterEdit.scripts.map(script => script.scriptId), [firstKey, secondRow.scriptId]);
    assert.deepEqual(afterEdit.scripts.map(script => script.scriptNumber), ['1', '2']);
    assert.deepEqual(afterEdit.scripts.map(script => script.title), ['只改第一篇的标题', '同名标题']);
    assert.equal(afterEdit.scripts[0]!.bodyText, '\n改后第一段  \n\n改后第二段\n');
    assert.equal(afterEdit.scripts[1]!.bodyText, secondRow.bodyText);
    console.log('script contract: 同名稿独立编辑、改标题保标识与修订重开通过');

    const legacyBatch = createBatchProduction(db, 'p', '旧六列兼容', undefined, { planningMode: 'formula' });
    const { readFormulaWorkbook } = await import('../lib/live-mixcut/formula/workbook.ts');
    const { createFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
    const { normalizeFormulaScriptRow } = await import('../lib/live-mixcut/formula/script-contract.ts');
    const { matchingScripts } = await import('../lib/live-mixcut/formula/generation.ts');
    const legacyBook = new ExcelJS.Workbook();
    legacyBook.addWorksheet('脚本').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      [7, '抖音', 2, 12, '【G1】【P1】', '旧稿第一句。\n第二句。'],
    ]);
    const legacyBytes = Buffer.from(await legacyBook.xlsx.writeBuffer());
    const legacyPreview = await readFormulaWorkbook(legacyBytes, 'scripts');
    const legacyRow = legacyPreview.rows[0]!;
    assert.equal(legacyRow.origin, 'formula_table');
    assert.equal(legacyRow.requiresLineMatching, false);
    assert.equal(legacyRow.scriptId, legacyRow.key);
    assert.equal(legacyRow.displayTitle, '旧稿第一句。');
    assert.equal('title' in legacyRow, false, '旧六列表没有独立标题');
    assert.equal(legacyRow.shotCount, 2);
    assert.equal(legacyRow.targetDurationSec, 12);
    assert.deepEqual(legacyRow.codes, ['G1', 'P1']);

    const invalidBook = new ExcelJS.Workbook();
    invalidBook.addWorksheet('脚本').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      [8, '', 1, 10, 'G1', '缺平台'],
    ]);
    const invalidLegacy = await readFormulaWorkbook(Buffer.from(await invalidBook.xlsx.writeBuffer()), 'scripts');
    assert.equal(invalidLegacy.rows.length, 0);
    assert.match(invalidLegacy.issues[0]!.message, /平台和脚本文案不能为空/);

    const legacySession = await createFormulaImportSession(db, 'p', legacyBatch, {
      kind: 'scripts', filename: '旧六列.xlsx', bytes: legacyBytes, expectedRevision: 0,
    });
    const storedPreview = legacySession.preview as unknown as {
      rows: Array<Record<string, unknown>>;
      scriptInputs?: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    const stripContract = (value: Record<string, unknown>) => {
      const copy = { ...value };
      for (const key of ['scriptId', 'origin', 'requiresLineMatching', 'title', 'displayTitle', 'shotCount']) delete copy[key];
      return copy;
    };
    const historical = {
      ...storedPreview,
      rows: storedPreview.rows.map(stripContract),
      scriptInputs: storedPreview.scriptInputs?.map(stripContract),
    };
    db.prepare('UPDATE live_mixcut_formula_import_sessions SET previewJson=? WHERE id=?')
      .run(JSON.stringify(historical), legacySession.id);
    confirmFormulaImportSession(db, 'p', legacyBatch, legacySession.id, {
      expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [],
    });
    const historicalRows = readFormulaInputs(db, 'p', legacyBatch).scripts!.rows as unknown as Array<Record<string, unknown>>;
    assert.equal(historicalRows[0]!.scriptId, historicalRows[0]!.key);
    assert.equal(historicalRows[0]!.origin, 'formula_table');
    assert.equal(historicalRows[0]!.requiresLineMatching, false);
    assert.equal(historicalRows[0]!.displayTitle, '旧稿第一句。');
    assert.equal(historicalRows[0]!.bodyText, '旧稿第一句。\n第二句。');
    console.log('script contract: 旧六列校验与缺新字段历史稿兼容读取通过');

    const mixed = [
      legacyRow,
      normalizeFormulaScriptRow({
        key: 'ai-row', source: legacyRow.source, scriptNumber: '2', platform: '抖音', targetDurationSec: 15,
        bodyText: 'AI 第一句。\nAI 第二句。', originalFormula: 'G1', formula: 'G1', codes: ['G1'],
        title: 'AI 独立标题', origin: 'ai_script', requiresLineMatching: true,
      } as never),
      normalizeFormulaScriptRow({
        key: 'manuscript:row', source: { sheet: '手动添加', row: 3, cells: {} }, scriptNumber: '3',
        bodyText: '成稿第一句。\n成稿第二段。', codes: [], title: '成稿独立标题',
        origin: 'manuscript', requiresLineMatching: true,
      } as never),
    ];
    assert.deepEqual(mixed.map(row => row.origin), ['formula_table', 'ai_script', 'manuscript']);
    assert.deepEqual(mixed.map(row => row.displayTitle), ['旧稿第一句。', 'AI 独立标题', '成稿独立标题']);
    const matched = matchingScripts(db, 'p', legacyBatch, {
      settings: { scriptsSessionId: 'mixed-session' },
      sessions: [{ kind: 'scripts', id: 'mixed-session', filename: '混合成稿.xlsx' }],
      scripts: mixed,
    } as never);
    assert.deepEqual(matched[0]!.codes, ['G1', 'P1'], '旧稿保留指定编号');
    assert.equal(matched[1]!.codes, undefined, 'AI 稿按单行契约进入自动配镜');
    assert.equal(matched[2]!.codes, undefined, '无编号成稿按单行契约进入自动配镜');
    console.log('script contract: 三种来源同时读取且逐稿区分自动配镜通过');

    const numberingBatch = createBatchProduction(db, 'p', '序号不冲突', undefined, { planningMode: 'formula' });
    const firstNumbering = createFormulaManuscriptSession(db, 'p', numberingBatch, {
      expectedRevision: 0, scripts: [{ title: '标题一', bodyText: '正文一' }],
    });
    confirmFormulaImportSession(db, 'p', numberingBatch, firstNumbering.id, {
      expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [],
    });
    const nextNumbering = createFormulaManuscriptSession(db, 'p', numberingBatch, {
      expectedRevision: 1, scripts: [{ title: '标题二', bodyText: '正文二' }],
    });
    const nextNumberRow = nextNumbering.preview.rows[0] as unknown as Record<string, unknown>;
    const firstNumberRow = firstNumbering.preview.rows[0] as unknown as Record<string, unknown>;
    assert.equal(nextNumberRow.scriptNumber, '2', '再次保存的新稿序号在批次内不冲突');
    assert.notEqual(nextNumberRow.scriptId, firstNumberRow.scriptId);
    console.log('script contract: 批次内新稿序号连续且不冲突通过');
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

await main();
