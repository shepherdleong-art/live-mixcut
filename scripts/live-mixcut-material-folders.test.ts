import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FormulaMaterialFolder } from '../lib/live-mixcut/formula/material-folders.ts';

/**
 * 票 04：用途文件夹的字段级持久化、去重计数、搜索、冲突、只读、
 * 重启回读，以及客户端连续切换/失败重试的统一保存契约。
 *
 * 使用真实临时 SQLite、真实 ffmpeg 媒体和真实写入函数；不调用模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-folders-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'workbench.db');
let db = new Database(dbPath);

const folderIds = (...values: string[]) => values;

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','文件夹');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction, createBatchProductionVersion, updateBatchProductionStatus } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, saveFormulaMaterialNote } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const {
    queryFormulaMaterialFolders,
    readFormulaMaterialFolderItem,
  } = await import('../lib/live-mixcut/formula/material-folder-query.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { BatchDomainError } = await import('../lib/live-mixcut/errors.ts');
  const {
    FormulaMaterialFolderSaveConflict,
    FormulaMaterialFolderSaveManager,
  } = await import('../components/live-mixcut/formula/material-folder-save.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  const batch = createBatchProduction(db, 'p', '用途验收', undefined, { planningMode: 'formula' });

  async function video(name: string, color: string): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=96x160:r=24:d=1`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file, displayName: name });
  }

  const red = await video('red.mp4', 'red');
  const blue = await video('blue.mp4', 'blue');
  const redBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '相机/G1_钩子.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '备份/IMG_0001.mp4' });
  const blueBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: blue, sourcePath: '相机/P2_体验.mp4' });

  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: redBinding.contentFingerprint,
    analysis: {
      method: VIDEO_ACTION_ANALYSIS_METHOD,
      summary: '红色车机展示',
      sellingPoints: ['红色'],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [200_000],
      usableRanges: [{ startUs: 100_000, endUs: 900_000, qualityScore: 0.9 }],
      scenes: [],
    },
    provider: { id: 'fixture', name: '验收画面', model: 'fixture/1' },
  });
  let notes = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, redBinding.id, {
    expectedRevision: notes.revision,
    expectedProfileId: null,
    content: {
      description: '金属边缘和桌面关系清楚',
      category: '外观展示',
      sellingPoints: ['金属'],
      actions: ['旋转展示'],
      speech: 'no',
      evidence: [],
    },
  });
  notes = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, blueBinding.id, {
    expectedRevision: notes.revision,
    expectedProfileId: null,
    content: {
      description: '蓝色界面里只有这个找车词',
      category: '体验展示',
      sellingPoints: [],
      actions: ['点按'],
      speech: 'no',
      evidence: [],
    },
  });
  notes = readFormulaMaterialNotes(db, 'p', batch);
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: red,
    contentFingerprint: redBinding.contentFingerprint,
    expectedInputRevision: notes.revision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '主展示', inUs: 100_000, outUs: 900_000, protected: null }],
  });
  const revisionBeforeFolders = readFormulaMaterialNotes(db, 'p', batch).revision;
  const beforeFolders = readFormulaMaterialView(db, 'p', batch);
  const redBefore = beforeFolders.items.find(item => item.assetId === red)!;
  assert.equal(redBefore.sources.length, 2, '同素材两个来源共享一条身份');
  assert.deepEqual(redBefore.folders, []);
  assert.equal(redBefore.foldersRevision, 0);
  assert.equal(redBefore.foldersOrigin, null);

  // 多用途 + 明确空用途：空集合也有版本锚点，不是“从未分类”。
  const savedRed = saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: folderIds('promo_ending', 'hook_opening', 'promo_ending'), expectedRevision: 0,
  });
  assert.deepEqual(savedRed.folders, ['hook_opening', 'promo_ending'], '去重并按稳定词表排序');
  assert.equal(savedRed.revision, 1);
  const savedBlue = saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: blue, folders: [], expectedRevision: 0,
  });
  assert.deepEqual(savedBlue.folders, []);
  assert.equal(savedBlue.revision, 1, '空用途也推进独立版本');
  assert.equal(savedBlue.origin, 'manual');
  assert.equal(readFormulaMaterialNotes(db, 'p', batch).revision, revisionBeforeFolders + 2,
    '两条人工用途写入各推进一次统一资料版本');

  let view = readFormulaMaterialView(db, 'p', batch);
  const redItem = view.items.find(item => item.assetId === red)!;
  const blueItem = view.items.find(item => item.assetId === blue)!;
  assert.deepEqual(redItem.folders, ['hook_opening', 'promo_ending']);
  assert.equal(redItem.foldersRevision, 1);
  assert.equal(redItem.foldersOrigin, 'manual');
  assert.deepEqual(blueItem.folders, []);
  assert.equal(blueItem.foldersRevision, 1);
  assert.equal(blueItem.foldersOrigin, 'manual');
  assert.equal(blueItem.description, '蓝色界面里只有这个找车词', '用途写入不改人工说明');
  assert.equal(redItem.description, '金属边缘和桌面关系清楚');
  assert.ok(redItem.analysis, '用途写入不改画面分析');
  assert.equal(redItem.usableInUs, 120_000,
    'the stored 1.00-second decision is read back at the first complete 25 fps frame');

  // 计数按身份去重，七类相加可以大于全部素材。
  const result = queryFormulaMaterialFolders(db, 'p', batch, { folder: 'all' });
  assert.equal(result.counts.all, 2);
  assert.equal(result.counts.folders.hook_opening, 1);
  assert.equal(result.counts.folders.promo_ending, 1);
  assert.equal(result.counts.folders.pain_opening, 0);
  assert.equal(result.counts.uncategorized, 1);
  const categoryTotal = Object.values(result.counts.folders).reduce((sum, value) => sum + value, 0);
  assert.equal(categoryTotal, 2);
  assert.ok(categoryTotal + result.counts.uncategorized > result.counts.all, '多用途时分类数相加大于全部素材');
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'uncategorized' }).items.map(item => item.assetId), [blue]);
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'promo_ending' }).items.map(item => item.assetId), [red]);

  // 搜索当前文件夹：原文件名和有效说明都能命中，未命中有完整空结果。
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'all', query: 'G1_钩子' }).items.map(item => item.assetId), [red]);
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'all', query: '找车词' }).items.map(item => item.assetId), [blue]);
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'promo_ending', query: '找车词' }).items, []);
  assert.equal(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'all', query: '不存在' }).total, 0);
  assert.throws(() => queryFormulaMaterialFolders(db, 'p', batch, { folder: 'unknown' }), /文件夹无效/);
  assert.throws(() => saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: folderIds('unknown'), expectedRevision: 1,
  }), /格式无效/);

  // 版本冲突拒绝写入，不碰已保存值。
  assert.throws(() => saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: folderIds('pain_opening'), expectedRevision: 0,
  }), (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  assert.deepEqual(readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === red)?.folders,
    ['hook_opening', 'promo_ending']);

  // 真实数据层上的客户端保存契约：快速切换合并到最后一拍。
  const port: import('../components/live-mixcut/formula/material-folder-save.ts').FormulaMaterialFolderSavePort = {
    read: async (assetId: string) => {
      const item = readFormulaMaterialFolderItem(db, 'p', batch, assetId);
      return { assetId, folders: item.folders, foldersRevision: item.foldersRevision, editable: item.editable };
    },
    write: async (assetId, folders: FormulaMaterialFolder[], expectedRevision) => {
      try {
        const saved = saveFormulaMaterialFolders(db, 'p', batch, {
          assetId, folders, expectedRevision,
        });
        return { ...saved, foldersRevision: saved.revision, editable: true };
      } catch (error) {
        if (error instanceof BatchDomainError && error.code === 'conflict') {
          throw new FormulaMaterialFolderSaveConflict(error.message);
        }
        throw error;
      }
    },
  };
  const manager = new FormulaMaterialFolderSaveManager(port);
  manager.initialize(queryFormulaMaterialFolders(db, 'p', batch).items.map(item => ({
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    editable: view.editable,
  })));
  manager.setFolders(red, ['pain_opening']);
  manager.setFolders(red, ['experience_process']);
  manager.setFolders(red, ['atmosphere_ending', 'promo_ending']);
  let settled = await manager.waitForIdle();
  assert.equal(settled.ok, true, JSON.stringify({ settled, snapshot: manager.getSnapshot(),
    folders: readFormulaMaterialFolderItem(db, 'p', batch, red).folders }));
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['promo_ending', 'atmosphere_ending'],
    '请求交错后最终用途等于最后选择');
  assert.equal(manager.getSnapshot().entries[red].phase, 'saved');

  // 单条失败保留待保存意图，可重试；不把乐观值冒充已落库。
  let failNext = true;
  const flakyPort: import('../components/live-mixcut/formula/material-folder-save.ts').FormulaMaterialFolderSavePort = {
    ...port,
    write: async (assetId: string, folders: FormulaMaterialFolder[], expectedRevision: number) => {
      if (failNext) {
        failNext = false;
        throw new Error('模拟写入失败');
      }
      return port.write(assetId, folders, expectedRevision);
    },
  };
  const flaky = new FormulaMaterialFolderSaveManager(flakyPort);
  flaky.initialize(queryFormulaMaterialFolders(db, 'p', batch).items.map(item => ({
    assetId: item.assetId, folders: item.folders, foldersRevision: item.foldersRevision, editable: true,
  })));
  flaky.toggle(blue, 'speech_opening', true);
  settled = await flaky.waitForIdle();
  assert.equal(settled.ok, false);
  assert.equal(flaky.hasBlockingChanges(), true);
  assert.equal(flaky.getSnapshot().entries[blue].phase, 'error');
  assert.deepEqual(flaky.getSnapshot().entries[blue].desiredFolders, ['speech_opening']);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, [], '失败后数据库仍是已确认值');
  flaky.retry(blue);
  settled = await flaky.waitForIdle();
  assert.equal(settled.ok, true);
  assert.equal(flaky.getSnapshot().entries[blue].phase, 'saved');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, ['speech_opening']);

  // 多窗口冲突：外部先写，旧 revision 被拒后重读并重放本地意图。
  const latestRed = readFormulaMaterialFolderItem(db, 'p', batch, red);
  const external = saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: ['selling_process'], expectedRevision: latestRed.foldersRevision,
  });
  assert.equal(external.revision, latestRed.foldersRevision + 1);
  manager.setFolders(red, ['pain_opening', 'promo_ending']);
  settled = await manager.waitForIdle();
  assert.equal(settled.ok, true, '冲突后自动重放成功');
  const afterConflict = readFormulaMaterialFolderItem(db, 'p', batch, red);
  assert.deepEqual(afterConflict.folders, ['pain_opening', 'promo_ending'], '本地意图不静默丢失');
  assert.equal(afterConflict.foldersRevision, external.revision + 1);

  // 说明、分析、区间与绑定数量在全部用途写入后保持不变。
  const afterView = readFormulaMaterialView(db, 'p', batch);
  const redAfter = afterView.items.find(item => item.assetId === red)!;
  assert.equal(redAfter.description, redBefore.description);
  assert.equal(redAfter.analysis?.id, redBefore.analysis?.id);
  assert.deepEqual([redAfter.usableInUs, redAfter.usableOutUs], [redBefore.usableInUs, redBefore.usableOutUs]);
  assert.equal(redAfter.sources.length, 2);
  assert.ok(readFormulaMaterialNotes(db, 'p', batch).revision > revisionBeforeFolders,
    '用途写入推进统一资料版本；说明内容本身仍按字段隔离');
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM live_mixcut_formula_asset_bindings WHERE collectionId=(SELECT id FROM live_mixcut_formula_collections WHERE projectId=? AND batchId=?)').get('p', batch) as { count: number }).count,
    3);

  // 重启回读：关库重开，已经保存的多用途与明确空用途仍在。
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  view = readFormulaMaterialView(db, 'p', batch);
  assert.deepEqual(view.items.find(item => item.assetId === red)?.folders, ['pain_opening', 'promo_ending']);
  assert.deepEqual(view.items.find(item => item.assetId === blue)?.folders, ['speech_opening']);
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'uncategorized' }).items, []);
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: blue, folders: [], expectedRevision: readFormulaMaterialFolderItem(db, 'p', batch, blue).foldersRevision,
  });
  assert.equal(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'uncategorized' }).items[0]?.assetId, blue);
  assert.equal(readFormulaMaterialFolderItem(db, 'p', batch, blue).foldersRevision, 3, '重启后空用途版本继续递增');

  // 只读批次：用途写入拒绝，读取仍保留真实状态。
  createBatchProductionVersion(db, batch, { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', batch, 'running');
  assert.throws(() => saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: red, folders: ['hook_opening'], expectedRevision: readFormulaMaterialFolderItem(db, 'p', batch, red).foldersRevision,
  }), /冻结/);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['pain_opening', 'promo_ending']);
  assert.equal(queryFormulaMaterialFolders(db, 'p', batch).counts.all, 2);

  console.log('formula-material-folders: 多用途/空用途、跨来源共享、计数去重、搜索、冲突重放、连续切换、失败重试、只读拒绝、重启回读及字段隔离通过');
} finally {
  try { db.close(); } catch { /* already closed */ }
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
}
