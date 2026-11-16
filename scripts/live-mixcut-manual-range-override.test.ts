import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

// 模拟全片持续运镜被 AI 标成动作后，用户去掉无用首尾的真实保存链路。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-range-override-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','人工片段');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaMaterialDetails, undoFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { readVideoEffectiveBoundary, VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '编辑验收', undefined, { planningMode: 'formula' });
  const video = path.join(root, 'source.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=96x160:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', video]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: video });
  const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: '原片/M31_产品运镜.mp4' });
  const boundary = readVideoEffectiveBoundary({ kind: 'entire', startFrame: 1, endFrame: 9,
    startEvidence: ['产品展示'], endEvidence: ['持续运镜'], reason: '全片有效' },
  Array.from({ length: 9 }, (_, index) => ({ index: index + 1, timeUs: index * 500_000 })), 4_000_000, 500_000);
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: binding.contentFingerprint,
    provider: { id: 'fixture', name: '本机可控分析', model: 'fixture' },
    analysis: {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 4_000_000, summary: '持续横移展示产品',
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [], scenes: [], boundary,
      usableRanges: [{ startUs: 0, endUs: 4_000_000, qualityScore: 1 }],
      action: { description: '横移', kind: 'continuous', seen: true, startUs: 0, doneUs: null,
        endUs: 4_000_000, prepUs: null, reason: '持续展示', stepUs: 500_000 },
    },
  });
  const saved = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId, range: { expectedRevision: 0, inUs: 600_000, outUs: 3_200_000 },
  });
  assert(saved.change?.range);
  const readItem = () => readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === assetId)!;
  assert.deepEqual([readItem().usableInUs, readItem().usableOutUs], [600_000, 3_200_000],
    '人工裁掉首尾必须成功保存，AI 持续动作不能锁住整段原片');
  const second = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId, range: { expectedRevision: 1, inUs: 800_000, outUs: 2_800_000 },
  });
  assert.deepEqual([readItem().usableInUs, readItem().usableOutUs], [800_000, 2_800_000], '再次裁剪不被上次保护锁死');
  await undoFormulaMaterialDetails(db, 'p', batch, second.change!);
  assert.deepEqual([readItem().usableInUs, readItem().usableOutUs], [600_000, 3_200_000], '撤销恢复前次人工边界');
  // 兼容旧编辑器已经保存的整段自动保护；本次人工修改必须可以解除它。
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  await saveFormulaAssetRanges(db, 'p', batch, { assetId, contentFingerprint: binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialView(db, 'p', batch).revision,
    expectedRangeRevision: readItem().range!.revision, confirmed: true,
    ranges: [{ inUs: 0, outUs: 4_000_000, protected: { inUs: 0, outUs: 4_000_000 } }],
  });
  await saveFormulaMaterialDetails(db, 'p', batch, { assetId,
    range: { expectedRevision: readItem().range!.revision, inUs: 1_000_000, outUs: 2_400_000 },
  });
  assert.equal(readItem().range?.ranges[0].protected, null);
  assert.deepEqual([readItem().usableInUs, readItem().usableOutUs], [1_000_000, 2_400_000]);
  console.log('manual range override: continuous motion trim/save/read/edit/undo passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
