import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FormulaMaterialFolder } from '../lib/live-mixcut/formula/material-folders.ts';

/**
 * 票 08：真实临时 SQLite、真实 ffmpeg 媒体上的批量用途事务与字段级撤销。
 * 不调用模型，不读写原始媒体内容以外的业务字段。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-bulk-undo-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'workbench.db');
let db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','批量撤销');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const {
    createBatchProduction,
    createBatchProductionVersion,
    updateBatchProductionStatus,
  } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const {
    readFormulaMaterialNotes,
    saveFormulaMaterialNote,
  } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const {
    queryFormulaMaterialFolders,
    readFormulaMaterialFolderItem,
  } = await import('../lib/live-mixcut/formula/material-folder-query.ts');
  const {
    saveFormulaMaterialFolders,
    saveFormulaMaterialFolderBatch,
    undoFormulaMaterialFolderChanges,
  } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { BatchDomainError } = await import('../lib/live-mixcut/errors.ts');
  const {
    FormulaMaterialFolderSaveConflict,
    FormulaMaterialFolderSaveManager,
  } = await import('../components/live-mixcut/formula/material-folder-save.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  const batch = createBatchProduction(db, 'p', '批量撤销验收', undefined, { planningMode: 'formula' });

  async function video(name: string, color: string): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=96x160:r=24:d=1`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file, displayName: name });
  }

  const red = await video('red.mp4', 'red');
  const blue = await video('blue.mp4', 'blue');
  const green = await video('green.mp4', 'green');
  const orange = await video('orange.mp4', 'orange');
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '相机/G1_钩子.mp4' });
  const blueBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: blue, sourcePath: '相机/P2_痛点.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: green, sourcePath: '相机/IMG_0003.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: orange, sourcePath: '备份/O4_卖点.mp4' });

  const notes = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, blueBinding.id, {
    expectedRevision: notes.revision,
    expectedProfileId: null,
    content: {
      description: '蓝色界面人工说明',
      category: '体验展示',
      sellingPoints: [],
      actions: ['点按'],
      speech: 'no',
      evidence: [],
    },
  });

  const initial: Array<[string, string[]]> = [
    [red, ['hook_opening']],
    [blue, ['pain_opening', 'promo_ending']],
    [green, []],
    [orange, ['selling_process']],
  ];
  for (const [assetId, folders] of initial) {
    saveFormulaMaterialFolders(db, 'p', batch, { assetId, folders, expectedRevision: 0 });
  }
  const revisionOf = (assetId: string) => readFormulaMaterialFolderItem(db, 'p', batch, assetId).foldersRevision;

  const firstBatch = saveFormulaMaterialFolderBatch(db, 'p', batch, {
    items: [red, blue, green].map(assetId => ({
      assetId,
      folders: ['speech_opening', 'promo_ending'],
      expectedRevision: revisionOf(assetId),
    })),
  });
  assert.equal(firstBatch.items.length, 3);
  assert(firstBatch.items.every(item => item.changed));
  assert.deepEqual(firstBatch.items.find(item => item.assetId === red)?.beforeFolders, ['hook_opening']);
  assert.deepEqual(firstBatch.items.find(item => item.assetId === blue)?.beforeFolders,
    ['pain_opening', 'promo_ending']);
  assert.deepEqual(firstBatch.items.find(item => item.assetId === green)?.beforeFolders, []);
  let view = readFormulaMaterialView(db, 'p', batch);
  for (const assetId of [red, blue, green]) {
    assert.deepEqual(view.items.find(item => item.assetId === assetId)?.folders,
      ['speech_opening', 'promo_ending']);
  }
  assert.deepEqual(view.items.find(item => item.assetId === orange)?.folders, ['selling_process'],
    '未选素材完全不变');
  const counts = queryFormulaMaterialFolders(db, 'p', batch).counts;
  assert.equal(counts.all, 4);
  assert.equal(counts.folders.speech_opening, 3);
  assert.equal(counts.folders.promo_ending, 3);
  assert.equal(counts.folders.selling_process, 1);
  assert.equal(counts.folders.hook_opening, 0);
  assert.equal(counts.uncategorized, 0);

  // 撤销前新增分析和新素材；撤销只处理后值仍等于该批保存结果的这三个用途字段。
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: blueBinding.contentFingerprint,
    analysis: {
      method: VIDEO_ACTION_ANALYSIS_METHOD,
      summary: '撤销后必须保留的新画面分析',
      sellingPoints: ['蓝色'],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [200_000],
      usableRanges: [{ startUs: 100_000, endUs: 900_000, qualityScore: 0.9 }],
      scenes: [],
    },
    provider: { id: 'fixture', name: '验收画面', model: 'fixture/1' },
  });
  const yellow = await video('yellow.mp4', 'yellow');
  registerFormulaAssetBinding(db, 'p', batch, { assetId: yellow, sourcePath: '相机/IMG_0005.mp4' });
  const undoChanges = firstBatch.items.map(item => ({
    assetId: item.assetId,
    beforeFolders: item.beforeFolders,
    afterFolders: item.folders,
    expectedRevision: item.foldersRevision,
  }));
  const orangeRevision = revisionOf(orange);
  const undoResult = undoFormulaMaterialFolderChanges(db, 'p', batch, undoChanges);
  assert.equal(undoResult.items.length, 3);
  assert(undoResult.items.every(item => item.changed));
  view = readFormulaMaterialView(db, 'p', batch);
  assert.deepEqual(view.items.find(item => item.assetId === red)?.folders, ['hook_opening']);
  assert.deepEqual(view.items.find(item => item.assetId === blue)?.folders, ['pain_opening', 'promo_ending']);
  assert.deepEqual(view.items.find(item => item.assetId === green)?.folders, []);
  assert.deepEqual(view.items.find(item => item.assetId === orange)?.folders, ['selling_process']);
  assert.equal(revisionOf(orange), orangeRevision, '未受影响素材版本不变');
  assert.equal(view.items.length, 5, '后来导入素材仍在');
  assert.deepEqual(view.items.find(item => item.assetId === yellow)?.folders, [], '新导入素材不被快照回滚');
  assert.match(view.items.find(item => item.assetId === blue)?.analysis?.description ?? '', /撤销后必须保留的新画面分析/);
  assert.equal(view.items.find(item => item.assetId === blue)?.description, '蓝色界面人工说明',
    '撤销不回滚人工说明');

  // 空集合是有效批量目标，全部进入未分类。
  saveFormulaMaterialFolderBatch(db, 'p', batch, {
    items: [red, blue, green].map(assetId => ({
      assetId,
      folders: [],
      expectedRevision: revisionOf(assetId),
    })),
  });
  assert.deepEqual(queryFormulaMaterialFolders(db, 'p', batch, { folder: 'uncategorized' })
    .items.map(item => item.assetId).sort(), [blue, green, red, yellow].sort());

  // 数据库触发器在第三项写入时失败：前两项也必须回滚，版本与业务值全部不变。
  const beforeFailure = new Map([red, blue, green].map(assetId => {
    const item = readFormulaMaterialFolderItem(db, 'p', batch, assetId);
    return [assetId, { folders: item.folders, revision: item.foldersRevision }];
  }));
  db.exec(`CREATE TRIGGER fail_bulk_insert BEFORE INSERT ON live_mixcut_formula_material_folders
    WHEN NEW.assetId='${green}' AND NEW.folder='pain_opening'
    BEGIN SELECT RAISE(ABORT, 'injected bulk failure'); END;`);
  const retryItems = [red, blue, green].map(assetId => ({
    assetId,
    folders: ['pain_opening'] as FormulaMaterialFolder[],
    expectedRevision: revisionOf(assetId),
  }));
  assert.throws(() => saveFormulaMaterialFolderBatch(db, 'p', batch, { items: retryItems }), /injected bulk failure/);
  for (const assetId of [red, blue, green]) {
    const item = readFormulaMaterialFolderItem(db, 'p', batch, assetId);
    assert.deepEqual({ folders: item.folders, revision: item.foldersRevision }, beforeFailure.get(assetId));
  }
  db.exec('DROP TRIGGER fail_bulk_insert');
  const retried = saveFormulaMaterialFolderBatch(db, 'p', batch, { items: retryItems });
  assert.equal(retried.items.length, 3);
  for (const assetId of [red, blue, green]) {
    assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, assetId).folders, ['pain_opening']);
  }

  // 批量保存成功后另一窗口修改同一字段：撤销整批拒绝，已检查的前项也不能被部分恢复。
  const secondBatch = saveFormulaMaterialFolderBatch(db, 'p', batch, {
    items: [red, blue].map(assetId => ({
      assetId,
      folders: ['experience_process'],
      expectedRevision: revisionOf(assetId),
    })),
  });
  const secondUndo = secondBatch.items.map(item => ({
    assetId: item.assetId,
    beforeFolders: item.beforeFolders,
    afterFolders: item.folders,
    expectedRevision: item.foldersRevision,
  }));
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: blue,
    folders: ['atmosphere_ending'],
    expectedRevision: revisionOf(blue),
  });
  assert.throws(() => undoFormulaMaterialFolderChanges(db, 'p', batch, secondUndo),
    (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['experience_process'],
    '冲突时未回滚其他已检查素材');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, ['atmosphere_ending'],
    '不覆盖其他窗口更新');

  // 批量提交只要有一项版本过期就整批冲突，先检查的素材也不能写入。
  const staleBlueRevision = secondUndo.find(change => change.assetId === blue)!.expectedRevision;
  assert.throws(() => saveFormulaMaterialFolderBatch(db, 'p', batch, {
    items: [
      { assetId: red, folders: ['hook_opening'], expectedRevision: revisionOf(red) },
      { assetId: blue, folders: ['hook_opening'], expectedRevision: staleBlueRevision },
    ],
  }), (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['experience_process']);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, ['atmosphere_ending']);

  // 04 的客户端契约扩展到批量与撤销：失败保留同一意图，重试全成；单条也登记撤销。
  const port: import('../components/live-mixcut/formula/material-folder-save.ts').FormulaMaterialFolderSavePort = {
    read: async assetId => {
      const item = readFormulaMaterialFolderItem(db, 'p', batch, assetId);
      return {
        assetId,
        folders: item.folders,
        foldersRevision: item.foldersRevision,
        editable: item.editable,
      };
    },
    write: async (assetId, folders, expectedRevision) => {
      try {
        const saved = saveFormulaMaterialFolders(db, 'p', batch, { assetId, folders, expectedRevision });
        return { ...saved, foldersRevision: saved.revision, editable: true };
      } catch (error) {
        if (error instanceof BatchDomainError && error.code === 'conflict') {
          throw new FormulaMaterialFolderSaveConflict(error.message);
        }
        throw error;
      }
    },
    writeBatch: async items => {
      try {
        return saveFormulaMaterialFolderBatch(db, 'p', batch, { items });
      } catch (error) {
        if (error instanceof BatchDomainError && error.code === 'conflict') {
          throw new FormulaMaterialFolderSaveConflict(error.message);
        }
        throw error;
      }
    },
    undo: async changes => {
      try {
        return undoFormulaMaterialFolderChanges(db, 'p', batch, changes);
      } catch (error) {
        if (error instanceof BatchDomainError && error.code === 'conflict') {
          throw new FormulaMaterialFolderSaveConflict(error.message);
        }
        throw error;
      }
    },
  };
  const manager = new FormulaMaterialFolderSaveManager(port);
  const managerView = readFormulaMaterialView(db, 'p', batch);
  manager.initialize(managerView.items.map(item => ({
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    editable: managerView.editable,
  })));
  manager.setFolders(orange, ['hook_opening', 'promo_ending']);
  assert.equal((await manager.waitForIdle()).ok, true);
  assert.equal(manager.getSnapshot().undo?.kind, 'single');
  assert.equal((await manager.undo()).ok, true);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, orange).folders, ['selling_process']);

  // 单条保存自动重放冲突后，撤销应恢复重放时实际覆盖的服务端值，而不是更早的陈旧值。
  let conflictInjected = false;
  const conflictManager = new FormulaMaterialFolderSaveManager({
    ...port,
    write: async (assetId, folders, expectedRevision) => {
      if (!conflictInjected) {
        conflictInjected = true;
        const current = readFormulaMaterialFolderItem(db, 'p', batch, assetId);
        saveFormulaMaterialFolders(db, 'p', batch, {
          assetId,
          folders: ['atmosphere_ending'],
          expectedRevision: current.foldersRevision,
        });
        throw new FormulaMaterialFolderSaveConflict('模拟保存前另一窗口更新');
      }
      return port.write(assetId, folders, expectedRevision);
    },
  });
  const conflictView = readFormulaMaterialView(db, 'p', batch);
  conflictManager.initialize(conflictView.items.map(item => ({
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    editable: conflictView.editable,
  })));
  conflictManager.setFolders(red, ['hook_opening']);
  assert.equal((await conflictManager.waitForIdle()).ok, true);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['hook_opening']);
  assert.equal((await conflictManager.undo()).ok, true);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['atmosphere_ending'],
    '撤销恢复本地重放时覆盖的当前值');

  let failBatchOnce = true;
  const flaky = new FormulaMaterialFolderSaveManager({
    ...port,
    writeBatch: async items => {
      if (failBatchOnce) {
        failBatchOnce = false;
        throw new Error('模拟整批写入失败');
      }
      return port.writeBatch!(items);
    },
  });
  const flakyView = readFormulaMaterialView(db, 'p', batch);
  flaky.initialize(flakyView.items.map(item => ({
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    editable: flakyView.editable,
  })));
  const beforeManagerFailure = [red, blue].map(assetId => readFormulaMaterialFolderItem(db, 'p', batch, assetId));
  const failedBatch = await flaky.commitBatch([red, blue], ['speech_opening']);
  assert.equal(failedBatch.ok, false);
  assert.equal(flaky.getSnapshot().batch?.phase, 'error');
  assert.equal(flaky.hasBlockingChanges(), true);
  for (const before of beforeManagerFailure) {
    const after = readFormulaMaterialFolderItem(db, 'p', batch, before.assetId);
    assert.deepEqual(after.folders, before.folders);
    assert.equal(after.foldersRevision, before.foldersRevision);
  }
  assert.equal((await flaky.retryBatch()).ok, true);
  assert.equal(flaky.getSnapshot().undo?.kind, 'batch');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['speech_opening']);

  // 整批写入未完成时，写脚本前的 waitForIdle 也必须等待，不能拿旧分类启动。
  let releaseBatch!: () => void;
  let batchStarted!: () => void;
  const batchGate = new Promise<void>(resolve => { releaseBatch = resolve; });
  const batchEntered = new Promise<void>(resolve => { batchStarted = resolve; });
  const delayedBatch = new FormulaMaterialFolderSaveManager({
    ...port,
    writeBatch: async items => {
      batchStarted();
      await batchGate;
      return port.writeBatch!(items);
    },
  });
  const delayedView = readFormulaMaterialView(db, 'p', batch);
  delayedBatch.initialize(delayedView.items.map(item => ({
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    editable: delayedView.editable,
  })));
  const delayedWrite = delayedBatch.commitBatch([red, blue], ['speech_opening']);
  await batchEntered;
  assert.equal(delayedBatch.hasBlockingChanges(), true);
  assert.equal(delayedBatch.getSnapshot().state, 'saving');
  assert.equal(delayedBatch.getSnapshot().pendingChanges, 2);
  let idleResolved = false;
  const delayedIdle = delayedBatch.waitForIdle().then(result => {
    idleResolved = true;
    return result;
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(idleResolved, false, '批量写入完成前 waitForIdle 不提前返回');
  releaseBatch();
  assert.equal((await delayedWrite).ok, true);
  assert.equal((await delayedIdle).ok, true);
  assert.equal(delayedBatch.hasBlockingChanges(), false);

  // 批量成功、外部改同字段后撤销：客户端收到明确冲突，不回滚其他素材。
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: blue,
    folders: ['atmosphere_ending'],
    expectedRevision: revisionOf(blue),
  });
  const undoConflict = await flaky.undo();
  assert.equal(undoConflict.ok, false);
  assert.equal(flaky.getSnapshot().undo?.phase, 'error');
  assert.equal(flaky.getSnapshot().undo?.conflict, true);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['speech_opening']);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, ['atmosphere_ending']);
  flaky.dismissUndo();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(flaky.getSnapshot().undo, null);

  // 只读批次拒绝批量与撤销，读取仍保留真实值。
  const readonlyUndo = [{
    assetId: red,
    beforeFolders: ['pain_opening' as const],
    afterFolders: ['speech_opening' as const],
    expectedRevision: revisionOf(red),
  }];
  createBatchProductionVersion(db, batch, { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', batch, 'running');
  const beforeReadonly = readFormulaMaterialFolderItem(db, 'p', batch, red);
  assert.throws(() => saveFormulaMaterialFolderBatch(db, 'p', batch, {
    items: [{ assetId: red, folders: ['hook_opening'], expectedRevision: beforeReadonly.foldersRevision }],
  }), /冻结/);
  assert.throws(() => undoFormulaMaterialFolderChanges(db, 'p', batch, readonlyUndo.map(change => ({
    ...change,
    beforeFolders: [...change.beforeFolders],
    afterFolders: [...change.afterFolders],
  }))), /冻结/);
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, red).folders, ['speech_opening']);

  // 重启只是回读已确认业务值；撤销栈按规格无需跨重启保留。
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  assert.deepEqual(readFormulaMaterialFolderItem(db, 'p', batch, blue).folders, ['atmosphere_ending']);
  assert.equal(readFormulaMaterialView(db, 'p', batch).items.length, 5);

  console.log('formula-material-bulk-undo: 批量全成/全败、未选不变、空集合、计数、撤销前后值、新分析/新素材保留、跨窗口冲突、只读拒绝与重启回读通过');
} finally {
  try { db.close(); } catch { /* already closed */ }
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
}
