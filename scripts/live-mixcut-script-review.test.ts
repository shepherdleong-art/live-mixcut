import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 05：审脚本表与共享勾选。
 *
 * 真实临时 SQLite；只验证文字视图、默认全选、已存设置恢复、跨修订失效，
 * 以及保存勾选不启动制作。不调用任何模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-review-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','审稿');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { readFormulaScriptReview, saveFormulaScriptSelection } = await import('../lib/live-mixcut/formula/script-review.ts');
  const { readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '审稿批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x202020 * sequence).toString(16).padStart(6, '0').slice(-6)}:s=64x96:r=25:d=2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  for (let index = 1; index <= 3; index += 1) {
    const assetId = await video();
    registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: `素材/M${index}_展示_整体外观_抖音_无人出镜.mp4` });
  }

  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  // 同一句被两个镜头拆开时，读稿要连成一段；用户保存的换行保留。
  sheet.addRow(['1', '抖音', 2, 5, '【M1】【M2】', '第一段前半句，\n后半句接上。\n\n第二段另起。']);
  sheet.addRow(['2', '抖音', 1, 5, '【M3】', '第二条脚本。']);
  sheet.addRow(['3', '抖音', 1, 5, '【M1】', '第三条脚本。']);
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()),
    expectedRevision: index.revision,
  });
  assert.deepEqual(session.preview.issues, [], JSON.stringify(session.preview.issues));
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });

  // 首次没有保存过设置：默认全选、每行 1 份；审稿只给文字。
  const first = readFormulaScriptReview(db, 'p', batch);
  assert.equal(first.selection.saved, false);
  assert.equal(first.selection.items.length, 3, '默认全选');
  assert.equal(first.totalCopies, 3);
  assert.equal(first.scripts.length, 3);
  assert.equal(first.scripts[0]!.bodyText.includes('\n\n第二段另起。'), true, '保存的段落和换行原样读回');
  assert.equal(first.scripts[0]!.bodyText.includes('第一段前半句，\n后半句接上。'), true, '跨两个镜头的一句连续读');
  assert.equal('slots' in first.scripts[0]!, false, '审稿视图不带逐句配镜');

  // 保存共享勾选：只勾 1 和 3，不启动制作。
  const saved = await saveFormulaScriptSelection(db, 'p', batch, {
    expectedInputRevision: first.inputRevision,
    expectedSettingsRevision: first.settingsRevision,
    scriptsSessionId: first.scriptsSessionId!,
    items: [{ key: first.scripts[0]!.key, copies: 1 }, { key: first.scripts[2]!.key, copies: 1 }],
  });
  assert.equal(saved.selection.saved, true);
  assert.equal(saved.selection.items.length, 2);
  assert.equal(saved.totalCopies, 2);
  const settings = readFormulaSettings(db, 'p', batch);
  assert.equal(settings.saved?.settings.selections.length, 2, '生成设置读到同一份选择');
  assert.equal((db.prepare("SELECT count(*) AS count FROM live_mixcut_formula_generation_requests").get() as { count: number }).count, 0,
    '保存选择不创建制作请求');

  // 跨窗口/旧版本：用过期设置版本保存必须冲突。
  await assert.rejects(() => saveFormulaScriptSelection(db, 'p', batch, {
    expectedInputRevision: first.inputRevision,
    expectedSettingsRevision: first.settingsRevision,
    scriptsSessionId: first.scriptsSessionId!,
    items: [{ key: first.scripts[0]!.key, copies: 1 }],
  }), /设置已在其他页面更新|资料或人工选片已更新|更新/);

  // 只开草稿修订时，旧选择仍对应已确认脚本；确认新修订后才标记过期。
  const { reviseFormulaScriptImport, confirmFormulaImportSession: confirmRevision, readFormulaInputs } =
    await import('../lib/live-mixcut/formula/import-store.ts');
  const inputsNow = readFormulaInputs(db, 'p', batch);
  const draft = await reviseFormulaScriptImport(db, 'p', batch, inputsNow.scripts!.sessionId, { expectedRevision: inputsNow.revision });
  const duringDraft = readFormulaScriptReview(db, 'p', batch);
  assert.equal(duringDraft.stale, false, '草稿修订尚未确认，旧选择仍然有效');
  assert.equal(duringDraft.hasPendingScripts, true, '有待确认修订要提示');
  const refreshed = readFormulaInputs(db, 'p', batch);
  confirmRevision(db, 'p', batch, draft.id, { expectedRevision: refreshed.revision, expectedDraftRevision: draft.draftRevision, excludedKeys: [] });
  const afterRevision = readFormulaScriptReview(db, 'p', batch);
  assert.equal(afterRevision.stale, true, '确认新修订后旧选择标记过期');
  assert.equal(afterRevision.selection.items.length, 3, '过期时按当前脚本临时全选');
  console.log('script review: text-only view, default select-all, shared selection, revision staleness passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
