import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bgm-source-sync-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

const db = new Database(path.join(root, 'test.db'));
const storageRoot = path.join(root, 'storage');
fs.mkdirSync(path.join(storageRoot, 'bgm'), { recursive: true });

const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const {
  readBgmSourceDir,
  saveBgmSourceDir,
  startBgmSourceSync,
  resetBgmSourceSyncStateForTests,
} = await import('../lib/live-mixcut/bgm-source-sync.ts');
const { listBatchBgmTracks } = await import('../lib/live-mixcut/bgm.ts');
const { bgmTrackCategory } = await import('../lib/live-mixcut/bgm-library-client.ts');

async function makeWav(filePath: string, freq: number) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await runFfmpeg([
    '-f', 'lavfi', '-i', `aevalsrc='0.1*sin(2*PI*${freq}*t)':s=48000:d=1.5`,
    '-c:a', 'pcm_s16le', '-y', filePath,
  ]);
}

try {
  db.exec(`CREATE TABLE final_edit_bgm_tracks (
    id TEXT PRIMARY KEY, relativePath TEXT NOT NULL, fileFingerprint TEXT NOT NULL UNIQUE,
    durationUs INTEGER NOT NULL, format TEXT NOT NULL, loudnessJson TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL, errorMessage TEXT, scannedAt TEXT NOT NULL
  )`);

  // 1. 路径校验：拒绝相对路径、不存在路径、内部 storage/bgm 路径
  assert.throws(() => saveBgmSourceDir('relative/path'), /绝对路径/);
  assert.throws(() => saveBgmSourceDir(path.join(root, 'does-not-exist')), /找不到文件夹/);
  assert.throws(() => saveBgmSourceDir(path.join(storageRoot, 'bgm')), /内部曲库/);

  // 2. 创建带多层风格目录的模拟共享盘曲库
  const sourceDir = path.join(root, 'external-music');
  await makeWav(path.join(sourceDir, '史诗震撼', '201_album', 'epic-one.wav'), 440);
  await makeWav(path.join(sourceDir, '活泼活力', 'upbeat-two.wav'), 660);
  fs.writeFileSync(path.join(sourceDir, '史诗震撼', 'readme.txt'), 'ignored');
  fs.writeFileSync(path.join(sourceDir, '.hidden.wav'), 'ignored');

  // 支持带双引号的路径（Windows「复制文件地址」常见格式）
  const saved = saveBgmSourceDir(`"${sourceDir}"`);
  assert.equal(saved, path.resolve(sourceDir));
  assert.equal(readBgmSourceDir(), path.resolve(sourceDir));

  // 3. 首次抓取：递归导入 2 首并保留顶层风格分类 + 测量响度
  const firstRun = startBgmSourceSync(saved, { db, storageRoot });
  const firstResult = await firstRun.promise;
  assert.equal(firstResult.state, 'completed', JSON.stringify(firstResult));
  assert.equal(firstResult.total, 2);
  assert.equal(firstResult.imported, 2);
  assert.equal(firstResult.skipped, 0);
  assert.equal(firstResult.failed, 0);

  const tracksAfterFirst = listBatchBgmTracks(db);
  assert.equal(tracksAfterFirst.length, 2);
  const categories = tracksAfterFirst.map((t) => bgmTrackCategory(t.relativePath)).sort();
  assert.deepEqual(categories, ['史诗震撼', '活泼活力']);

  const loudnessRows = db.prepare('SELECT loudnessJson FROM final_edit_bgm_tracks').all() as Array<{ loudnessJson: string }>;
  for (const row of loudnessRows) {
    assert.equal(JSON.parse(row.loudnessJson).status, 'measured');
  }

  // 4. 二次增量同步：未变动文件全部命中缓存快速跳过
  const secondRun = startBgmSourceSync(saved, { db, storageRoot });
  const secondResult = await secondRun.promise;
  assert.equal(secondResult.state, 'completed');
  assert.equal(secondResult.total, 2);
  assert.equal(secondResult.imported, 0);
  assert.equal(secondResult.skipped, 2);

  // 5. 新增一首新歌 + 一首重复内容副本：仅导入新歌、复用副本、跳过旧歌
  await makeWav(path.join(sourceDir, '温馨童趣', 'warm-three.wav'), 880);
  fs.copyFileSync(
    path.join(sourceDir, '活泼活力', 'upbeat-two.wav'),
    path.join(sourceDir, '温馨童趣', 'upbeat-copy.wav'),
  );
  const thirdRun = startBgmSourceSync(saved, { db, storageRoot });
  const thirdResult = await thirdRun.promise;
  assert.equal(thirdResult.state, 'completed');
  assert.equal(thirdResult.total, 4);
  assert.equal(thirdResult.imported, 1);
  assert.equal(thirdResult.reused, 1);
  assert.equal(thirdResult.skipped, 2);
  assert.equal(listBatchBgmTracks(db).length, 3);

  // 6. 清除路径后，已入库曲目保留
  assert.equal(saveBgmSourceDir(null), null);
  assert.equal(readBgmSourceDir(), null);
  assert.equal(listBatchBgmTracks(db).length, 3);

  console.log('bgm-source-sync: recursive crawl, category retention, loudness, incremental skip and dedup passed');
} finally {
  resetBgmSourceSyncStateForTests();
  db.close();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
