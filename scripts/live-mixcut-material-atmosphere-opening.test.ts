import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 票 01：八类用途、追加迁移与旧归类补判。
 *
 * 真实临时 SQLite、真实 ffmpeg 媒体、可控归类替身；不调用模型服务。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-atmosphere-opening-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'workbench.db');
const db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','八类用途');");

  const { LIVE_MIXCUT_MIGRATIONS } = await import('../lib/live-mixcut/schema.ts');
  // 先造一个只升级到 v17 的旧库，验证追加迁移保留旧用途。
  db.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  db.transaction(() => {
    for (const migration of LIVE_MIXCUT_MIGRATIONS.filter(item => item.version <= 17)) {
      db.exec(migration.sql);
      db.prepare('INSERT INTO live_mixcut_schema_migrations (version, appliedAt) VALUES (?, ?)')
        .run(migration.version, new Date().toISOString());
    }
  }).immediate();
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { queryFormulaMaterialFolders, readFormulaMaterialFolderItem } = await import('../lib/live-mixcut/formula/material-folder-query.ts');
  const {
    FORMULA_MATERIAL_FOLDER_IDS, FORMULA_MATERIAL_FOLDER_METHOD, formulaMaterialFolderPrompt,
  } = await import('../lib/live-mixcut/formula/material-folders.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');

  assert.equal(FORMULA_MATERIAL_FOLDER_METHOD, 'folders/2');
  assert.deepEqual(FORMULA_MATERIAL_FOLDER_IDS, [
    'hook_opening', 'pain_opening', 'speech_opening', 'atmosphere_opening',
    'selling_process', 'experience_process', 'promo_ending', 'atmosphere_ending',
  ]);
  assert.match(formulaMaterialFolderPrompt(), /atmosphere_opening（氛围开头）/);
  assert.doesNotMatch(formulaMaterialFolderPrompt(), /空镜开头/);

  // 先在 v17 旧库写入旧七类用途、绑定和归类记录，再升级，验证迁移原样保留。
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '八类用途验收', undefined, { planningMode: 'formula' });
  const { ensureFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const collection = ensureFormulaCollection(db, 'p', batch);

  async function video(name: string, color: string): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=96x160:r=24:d=1`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file, displayName: name });
  }

  const red = await video('red.mp4', 'red');
  const blue = await video('blue.mp4', 'blue');
  const redBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '相机/G1_氛围.mp4' });
  const blueBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: blue, sourcePath: '相机/G2_体验.mp4' });
  assert.ok(blueBinding.logicalCode);

  // 旧七类用途数据（含氛围结尾）写入 v17 库。
  db.prepare(`INSERT INTO live_mixcut_formula_material_folder_sets (collectionId,assetId,revision,updatedAt,origin)
    VALUES (?,?,?,?, 'ai')`).run(collection.id, red, 1, new Date().toISOString());
  db.prepare(`INSERT INTO live_mixcut_formula_material_folders (collectionId,assetId,folder,revision,updatedAt)
    VALUES (?,?,?,?,?)`).run(collection.id, red, 'atmosphere_ending', 1, new Date().toISOString());
  db.prepare(`INSERT INTO live_mixcut_formula_material_folder_classifications
    (collectionId,assetId,status,source,foldersJson,rejectedJson,reason,contentFingerprint,updatedAt)
    VALUES (?,?,'assigned','vision','["atmosphere_ending"]','[]','旧词表',?,?)`)
    .run(collection.id, red, redBinding.contentFingerprint, new Date().toISOString());

  const readiness = await checkBatchProductionReadiness(options);
  assert.equal(readiness.available, true);
  const oldMethod = db.prepare(`SELECT method FROM live_mixcut_formula_material_folder_classifications
    WHERE collectionId=? AND assetId=?`).get(collection.id, red) as { method: string };
  assert.equal(oldMethod.method, 'folders/1');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['atmosphere_ending'],
    'v18 重建 folders 表后旧用途原样保留');
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_asset_bindings`).get() as { count: number }).count, 2,
    '绑定在迁移后保留');

  // 新用途可以人工保存，且不会把氛围结尾复制成氛围开头。
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: ['atmosphere_opening', 'atmosphere_ending'],
    expectedRevision: readFormulaMaterialFolderItem(db, 'p', batch, red).foldersRevision,
  });
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders,
    ['atmosphere_opening', 'atmosphere_ending']);
  const counts = queryFormulaMaterialFolders(db, 'p', batch).counts;
  assert.equal(counts.all, 2);
  assert.equal(counts.folders.atmosphere_opening, 1);
  assert.equal(counts.folders.atmosphere_ending, 1);

  // 多用途同一条素材只算一次；未分类入口仍可用。
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: blue, folders: ['atmosphere_opening', 'selling_process'],
    expectedRevision: readFormulaMaterialFolderItem(db, 'p', batch, blue).foldersRevision,
  });
  const after = queryFormulaMaterialFolders(db, 'p', batch);
  assert.equal(after.counts.all, 2);
  assert.equal(after.counts.folders.atmosphere_opening, 2);
  assert.equal(after.counts.folders.selling_process, 1);
  assert.equal(after.counts.uncategorized, 0);

  // 旧归类方法不算完成：显式分析只做缓存文字归类，不重新抽帧/看画面。
  const analysis = {
    method: VIDEO_ACTION_ANALYSIS_METHOD,
    durationUs: 1_000_000,
    usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }],
    summary: '普通产品整体展示', sellingPoints: [], semanticTags: [], qualityIssues: [],
    coverFrameTimesUs: [500_000], scenes: [], folders: ['atmosphere_ending'], foldersMethod: 'folders/1',
  };
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: redBinding.contentFingerprint, analysis,
    provider: { id: 'fixture', name: '验收画面', model: 'fixture/1' },
  });
  // 人工用途优先，但旧稀疏观察仍需一次显式 Luna 边界运行。
  const manualBefore = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === redBinding.id)!;
  assert.equal(manualBefore.needsModel, true);
  let analyzeCalls = 0;
  let classifyCalls = 0;
  const model = {
    id: 'fixture', name: '验收归类', model: 'fixture/1',
    analyze: async () => { analyzeCalls += 1; throw new Error('不应为缓存补归类重新抽帧'); },
    classify: async () => { classifyCalls += 1; return { folders: ['atmosphere_opening'], reason: '整体展示适合平和开场' }; },
  };
  await organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision,
    bindingIds: [redBinding.id],
  }, model as never);
  assert.equal(analyzeCalls, 0, '缓存归类不应重新抽帧');
  assert.equal(classifyCalls, 0, '人工用途不调用模型');

  // 清除人工用途后，旧方法归类按新词表补判。
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: [], expectedRevision: readFormulaMaterialFolderItem(db, 'p', batch, red).foldersRevision,
  });
  // 人工清空仍是人工用途；用直接写库模拟“从未人工改过”的旧 AI 归类。
  db.prepare(`DELETE FROM live_mixcut_formula_material_folder_sets WHERE collectionId=? AND assetId=?`).run(collection.id, red);
  db.prepare(`DELETE FROM live_mixcut_formula_material_folders WHERE collectionId=? AND assetId=?`).run(collection.id, red);
  db.prepare(`INSERT INTO live_mixcut_formula_material_folder_classifications
    (collectionId,assetId,status,source,foldersJson,rejectedJson,reason,contentFingerprint,updatedAt,method)
    VALUES (?,?,'assigned','vision','["atmosphere_ending"]','[]','旧词表',?,?,'folders/1')
    ON CONFLICT(collectionId,assetId) DO UPDATE SET method='folders/1'`)
    .run(collection.id, red, redBinding.contentFingerprint, new Date().toISOString());
  const pending = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === redBinding.id)!;
  assert.equal(pending.needsModel, true, '旧词表结果不算完成');
  await organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision,
    bindingIds: [redBinding.id],
  }, model as never);
  assert.equal(analyzeCalls, 0);
  assert.equal(classifyCalls, 1, '旧词表只发起一次文字归类');
  const upgraded = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === redBinding.id)!;
  assert.deepEqual(upgraded.folders, ['atmosphere_opening']);
  assert.equal(upgraded.classification?.method, FORMULA_MATERIAL_FOLDER_METHOD);
  assert.equal(upgraded.classification?.source, 'cached_observation');

  console.log('formula-atmosphere-opening: v18 迁移保留旧用途、八类计数去重、人工优先、旧词表仅缓存补归类通过');
} finally {
  const { processLifecycle } = await import('../lib/process-lifecycle.ts');
  for (const connection of processLifecycle.databases.values()) {
    try { connection.close(); } catch { /* already closed */ }
  }
  try { db.close(); } catch { /* already closed */ }
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
}
