import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-linked-card-'));
process.env.LIVE_MIXCUT_DATA_ROOT = process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'test.db'));
try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createLiveMixcutProject, listLiveMixcutProjects } = await import('../lib/live-mixcut/projects.ts');
  const { registerLinkedFile, listAssetSources, matchesLinkedFileIdentity, verifyAssetSources,
    statMatchesIdentityJson } = await import('../lib/live-mixcut/media-catalog.ts');
  const { materializeProjectAssetThumbnail, matchesProjectAssetFileIdentity } =
    await import('../lib/live-mixcut/project-asset-media.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  db.pragma('foreign_keys=ON');
  assert.ok((await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) })).available);
  const project = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'CARD', editorName: '测试' });
  const file = path.join(root, 'C001.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=64x64:r=25:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  const id = await registerLinkedFile(db, project.id, file, 'C001.mp4');
  const cover = () => listLiveMixcutProjects(db)[0].coverUrl;
  const url = cover();
  assert.ok(url?.includes(id));
  const thumbnail = () => materializeProjectAssetThumbnail(db, project.id, id, 'task');
  const cached = await thumbnail();
  const originalImage = fs.readFileSync(cached.absolutePath);
  const cachedAt = fs.statSync(cached.absolutePath).mtimeMs;
  const stat = fs.lstatSync(file);
  const source = () => listAssetSources(db, id)[0];
  const identity = JSON.parse(source().lastVerifiedIdentityJson!);
  const earlier = { ...identity, ctimeMs: identity.ctimeMs - 60_000 };
  const update = db.prepare('UPDATE live_mixcut_asset_sources SET lastVerifiedIdentityJson=? WHERE assetId=?');
  // 模拟只改变属性的 Windows 原片。测试本身不更改已登记的文件。
  update.run(JSON.stringify(earlier), id);
  assert.equal(statMatchesIdentityJson(stat, JSON.stringify(earlier)), false, '通用身份核验仍严格比较 ctime');
  assert.equal(matchesProjectAssetFileIdentity(stat, earlier), false, '同一次读取前后仍核对 ctime');
  if (process.platform === 'win32') {
    assert.equal(matchesLinkedFileIdentity(stat, source()), true, '仅 ctime 变化不能让原路径登记失效');
    await verifyAssetSources(db, id);
    assert.equal(source().health, 'healthy');
    assert.equal(cover(), url);
    const current = await thumbnail();
    assert.equal(current.absolutePath, cached.absolutePath);
    assert.deepEqual(fs.readFileSync(current.absolutePath), originalImage);
    assert.equal(fs.statSync(current.absolutePath).mtimeMs, cachedAt);
    assert.equal(await registerLinkedFile(db, project.id, file, 'C001.mp4'), id);
    db.prepare("UPDATE live_mixcut_asset_sources SET health='changed' WHERE assetId=?").run(id);
    db.prepare("UPDATE live_mixcut_assets SET status='offline' WHERE id=?").run(id);
    assert.equal(cover(), null);
    await verifyAssetSources(db, id);
    assert.equal(cover(), url, '复核恢复已误判离线的旧任务，保留原封面地址');
  } else {
    assert.equal(matchesLinkedFileIdentity(stat, source()), false);
  }
  for (const key of ['dev', 'ino', 'size', 'mtimeMs']) {
    update.run(JSON.stringify({ ...earlier, [key]: identity[key] + 1024 }), id);
    assert.equal(matchesLinkedFileIdentity(stat, source()), false, key);
  }
  await assert.rejects(thumbnail(), /素材内容已变化/);
  assert.equal(source().health, 'changed');
  assert.equal(cover(), null);
  assert.deepEqual(fs.lstatSync(file).mtimeMs, stat.mtimeMs);
  console.log('原路径登记身份、误判恢复、任务卡片缓存和实际变更拦截通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
