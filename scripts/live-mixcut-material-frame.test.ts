import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 工单 04：时间轴逐帧取样。
 *
 * 真实临时 SQLite 与真实 ffmpeg；只验证帧图按内容与时间缓存、取样落在原片内，
 * 以及不同时间得到不同画面。不调用任何模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-frame-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));
const US = 1_000_000;

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','帧图');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { materializeProjectAssetFrame } = await import('../lib/live-mixcut/project-asset-media.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  createBatchProduction(db, 'p', '帧图批次', undefined, { planningMode: 'formula' });

  // 每半秒换一种颜色的 4 秒短片：不同时间的帧图内容必须不同。
  const video = path.join(root, 'frames.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=160x284:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=green:s=160x284:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=blue:s=160x284:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=yellow:s=160x284:r=25:d=1',
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]', '-map', '[v]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', video]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: video });

  const first = await materializeProjectAssetFrame(db, 'p', assetId, 250_000);
  assert(fs.existsSync(first.absolutePath), '第一帧应写到受控缓存');
  assert.equal(first.timeUs, 250_000);
  const again = await materializeProjectAssetFrame(db, 'p', assetId, 260_000);
  assert.equal(again.absolutePath, first.absolutePath, '同一 50 毫秒取样点复用缓存');
  const later = await materializeProjectAssetFrame(db, 'p', assetId, 2_500_000);
  assert.notEqual(later.absolutePath, first.absolutePath, '不同时间取不同帧');
  assert(fs.statSync(first.absolutePath).size > 0);
  assert(fs.statSync(later.absolutePath).size > 0);
  assert.notDeepEqual(fs.readFileSync(first.absolutePath), fs.readFileSync(later.absolutePath),
    '红段与蓝段的画面内容必须不同');
  // 超出原片时长时向内收，不生成不存在的帧。
  const beyond = await materializeProjectAssetFrame(db, 'p', assetId, 60 * US);
  assert(beyond.timeUs < 4 * US, `超出原片的取样应收在片内，实际 ${beyond.timeUs}`);
  assert(fs.existsSync(beyond.absolutePath));
  console.log('material frame: cache by content/time, distinct frames, in-bounds clamp passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
