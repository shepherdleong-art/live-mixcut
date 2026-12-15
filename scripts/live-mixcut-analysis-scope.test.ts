import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-analysis-scope-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO projects (id,name) VALUES ('p','分析范围');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, setFormulaMaterialDisabled } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { readFormulaScriptScope } = await import('../lib/live-mixcut/formula/analysis-scope.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batchId = createBatchProduction(db, 'p', '同平台两篇自动稿', undefined, { planningMode: 'formula' });
  const appended = appendFormulaScripts(db, 'p', batchId, {
    requestId: 'scope-two-same-platform',
    expectedRevision: 0,
    scripts: [
      { title: '同平台稿一', bodyText: '第一句新稿正文。' },
      { title: '同平台稿二', bodyText: '第二句新稿正文。' },
    ],
  });
  await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: appended.revision,
    expectedSettingsRevision: 0,
    scriptsSessionId: appended.scriptsSessionId,
    settings: {
      selections: appended.appended.map(item => ({ key: item.key, copies: 1 })),
      platform: '小红书',
      bgm: { mode: 'none', trackIds: [] },
    },
  });

  let sequence = 0;
  async function addMaterial(code: string, platform: '小红书' | '抖音', disabled = false) {
    sequence += 1;
    const source = path.join(root, `source-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${sequence === 1 ? 'red' : 'blue'}:s=64x64:r=25:d=2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', source]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: source });
    registerFormulaAssetBinding(db, 'p', batchId, {
      assetId, sourcePath: `实拍/${code}_展示_细节_${platform}_无人出镜.mp4`,
    });
    if (disabled) setFormulaMaterialDisabled(db, 'p', batchId, assetId, true);
  }
  await addMaterial('X1', '小红书');
  await addMaterial('D1', '抖音');
  await addMaterial('D2', '抖音', true);

  const scripts = readFormulaSettings(db, 'p', batchId).scripts;
  assert.equal(scripts.length, 2);
  assert(scripts.every(script => script.requiresLineMatching));
  const scope = readFormulaScriptScope(db, 'p', batchId, scripts);
  assert.deepEqual([...(scope.codes ?? [])].sort(), ['X1'],
    '两篇自动稿同用小红书时，只收小红书候选编号；不能因平台去重数小于稿数而退回整批素材');
  assert.equal(scope.basis, 'selected-scripts');
  console.log('analysis scope: 两篇同平台自动稿逐稿校验，其他平台坏素材不进入候选范围');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
