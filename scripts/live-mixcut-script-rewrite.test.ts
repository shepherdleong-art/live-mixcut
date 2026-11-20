import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 07：全文改稿写回脚本修订并回读。
 *
 * 真实临时 SQLite；已确认脚本先开草稿修订，保存后重开读到同一份文案和镜头；
 * 重复保存不重复移镜，旧版本保存不能覆盖新稿。不调用模型、不启动制作。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-rewrite-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','改稿');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession, readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { rewriteFormulaScriptFullText, readFormulaScriptLineMap } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const { formulaFromLines } = await import('../lib/live-mixcut/formula/script-line-align.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '改稿批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x181818 * sequence).toString(16).padStart(6, '0').slice(-6)}:s=64x96:r=25:d=2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  for (const code of ['M74', 'M67', 'M97', 'M35', 'M25']) {
    const assetId = await video();
    registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: `素材/${code}_展示_整体外观_抖音_无人出镜.mp4` });
  }

  const originalText = '这张沙发坐下去就不想起来。\n靠背支撑很到位。\n半青皮摸起来很细腻。\n扶手宽度刚刚好。\n点下方链接看看。';
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow(['4', '抖音', 5, 5, '【M74】【M67】【M97】【M35】【M25】', originalText]);
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()),
    expectedRevision: index.revision,
  });
  assert.deepEqual(session.preview.issues, [], JSON.stringify(session.preview.issues));
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });

  const confirmed = readFormulaInputs(db, 'p', batch);
  const scriptKey = (confirmed.scripts!.rows[0] as { key: string }).key;
  const firstMap = readFormulaScriptLineMap(db, 'p', batch, confirmed.scripts!.sessionId, scriptKey);
  assert.deepEqual(firstMap!.lines.map(line => line.codes.join(',')), ['M74', 'M67', 'M97', 'M35', 'M25'],
    '旧批次从文案和公式还原逐行镜头');

  // 修首句错字、删 M67、移 M35 到开头、新增一句按压皮面。
  const nextText = '扶手宽度刚刚好。\n这张沙发坐下去就不想起来了。\n半青皮摸起来很细腻。\n用手按一下皮面，回弹很慢。\n点下方链接看看。';
  const result = await rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: confirmed.scripts!.sessionId,
    scriptKey,
    text: nextText,
    expectedRevision: confirmed.revision,
    expectedDraftRevision: 0,
  });
  assert.deepEqual(result.map.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', '', 'M25']);
  assert.deepEqual(result.pendingLines.map(line => line.text), ['用手按一下皮面，回弹很慢。']);
  assert.deepEqual(result.deletedLines.map(line => line.codes.join(',')), ['M67']);
  const row = result.session.preview.rows.find(item => item.key === scriptKey) as { formula: string; codes: string[]; bodyText: string };
  assert.equal(row.bodyText, nextText, '草稿保存实际输入的文字和换行');
  assert.deepEqual(row.codes, ['M35', 'M74', 'M97', 'M25'], '编号公式随新顺序更新，新句没有旧镜头');
  assert.equal(row.formula, '【M35】【M74】【M97】【M25】');

  // 重开草稿：读到同一份映射。
  const reopened = readFormulaScriptLineMap(db, 'p', batch, result.session.id, scriptKey);
  assert.deepEqual(reopened!.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', '', 'M25']);

  // 重复保存同一稿：不重复移镜。
  const again = await rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: result.session.id, scriptKey, text: nextText,
    expectedRevision: result.session.baseRevision, expectedDraftRevision: result.session.draftRevision,
  });
  assert.deepEqual(again.map.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', '', 'M25']);
  assert.deepEqual(formulaFromLines(again.map.lines).codes, ['M35', 'M74', 'M97', 'M25']);

  // 晚到的旧版本保存：被草稿版本挡掉，不覆盖新稿。
  await assert.rejects(() => rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: result.session.id, scriptKey,
    text: '扶手宽度刚刚好。\n这张沙发坐下去就不想起来。\n半青皮摸起来很细腻。\n点下方链接看看。',
    expectedRevision: result.session.baseRevision, expectedDraftRevision: 0,
  }), /其他窗口更新|重新读取/);
  assert.deepEqual(readFormulaScriptLineMap(db, 'p', batch, again.session.id, scriptKey)!
    .lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', '', 'M25'], '新稿没有被旧请求覆盖');

  // 确认草稿后成为新的已确认脚本；旧版仍可读。
  const { confirmFormulaDraftSession } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const latest = readFormulaInputs(db, 'p', batch);
  const draft = latest.drafts.find(item => item.id === again.session.id)!;
  confirmFormulaDraftSession(db, 'p', batch, draft.id, { expectedRevision: latest.revision, expectedDraftRevision: draft.draftRevision });
  const after = readFormulaInputs(db, 'p', batch);
  const newRow = after.scripts!.rows[0] as { bodyText: string; codes: string[] };
  assert.equal(newRow.bodyText, nextText);
  assert.deepEqual(newRow.codes, ['M35', 'M74', 'M97', 'M25']);
  const oldRow = confirmed.scripts!.rows[0] as { bodyText: string; codes: string[] };
  assert.equal(oldRow.bodyText, originalText, '旧版仍能读到修改前的文案');
  assert.deepEqual(oldRow.codes, ['M74', 'M67', 'M97', 'M35', 'M25'], '旧版仍能读到修改前的镜头顺序');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests').get() as { count: number }).count, 0,
    '保存与确认改稿都不启动制作');
  console.log('script rewrite: keep/delete/move/new, reopen, repeat, stale save, confirm and old version passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
