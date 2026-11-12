import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-bgm-loudness-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));
const storageRoot = path.join(root, 'storage');
fs.mkdirSync(path.join(storageRoot, 'bgm'), { recursive: true });
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { computeFingerprintFromBuffer } = await import('../lib/live-mixcut/fingerprint.ts');
const { scanBgmTracks } = await import('../lib/media-core/bgm-catalog.ts');
const { importFinalEditBgmFiles } = await import('../lib/final-edit/bgm-import.ts');
const { checkFormulaMusicSelection } = await import('../lib/live-mixcut/formula/settings-music.ts');
const { effectiveMusicGainDb } = await import('../lib/live-mixcut/bgm-loudness.ts');

function loudnessRow(id: string) {
  return db.prepare('SELECT loudnessJson FROM final_edit_bgm_tracks WHERE id=?').get(id) as { loudnessJson: string } | undefined;
}

try {
  db.exec(`CREATE TABLE final_edit_bgm_tracks (
    id TEXT PRIMARY KEY,relativePath TEXT NOT NULL,fileFingerprint TEXT NOT NULL UNIQUE,
    durationUs INTEGER NOT NULL,format TEXT NOT NULL,loudnessJson TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL,errorMessage TEXT,scannedAt TEXT NOT NULL
  )`);
  const quietPath = path.join(storageRoot, 'bgm', 'quiet.wav');
  const loudPath = path.join(root, 'loud-import.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', "aevalsrc='0.02*sin(2*PI*440*t)':s=48000:d=2",
    '-c:a', 'pcm_s16le', '-y', quietPath]);
  await runFfmpeg(['-f', 'lavfi', '-i', "aevalsrc='0.2*sin(2*PI*440*t)':s=48000:d=2",
    '-c:a', 'pcm_s16le', '-y', loudPath]);

  const scanned = await scanBgmTracks(db, storageRoot);
  assert.equal(scanned.length, 1);
  const quietFact = JSON.parse(loudnessRow(scanned[0].id)!.loudnessJson) as Record<string, unknown>;
  assert.equal(quietFact.status, 'measured', '扫描导入的曲目必须同时测量整首响度');
  assert.equal(typeof quietFact.measuredLufs, 'number');
  assert.equal(quietFact.autoGainDb, Math.max(-20, Math.min(20, -16 - Number(quietFact.measuredLufs))));

  const imported = await importFinalEditBgmFiles({ db, storageRoot }, [{
    filename: path.basename(loudPath), mimeType: 'audio/wav', temporaryPath: loudPath, size: fs.statSync(loudPath).size,
  }]);
  assert.equal(imported.errors.length, 0, JSON.stringify(imported.errors));
  const loudId = imported.imported[0]?.id;
  assert.ok(loudId);
  const loudFact = JSON.parse(loudnessRow(loudId)!.loudnessJson) as Record<string, unknown>;
  assert.equal(loudFact.status, 'measured', '上传导入的曲目必须在入曲库时测量整首响度');
  assert.ok(Number(loudFact.measuredLufs) > Number(quietFact.measuredLufs) + 10, '不同电平的曲目必须得到不同实测响度');

  const oldBytes = fs.readFileSync(quietPath);
  const oldPath = path.join(storageRoot, 'bgm', 'old.wav');
  fs.writeFileSync(oldPath, oldBytes);
  const oldFingerprint = computeFingerprintFromBuffer(oldBytes);
  db.prepare(`INSERT INTO final_edit_bgm_tracks
    (id,relativePath,fileFingerprint,durationUs,format,loudnessJson,status,errorMessage,scannedAt)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('old', 'bgm/old.wav', oldFingerprint, 2_000_000, 'wav', '{}', 'ready', null, new Date().toISOString());
  const checked = await checkFormulaMusicSelection(db, { mode: 'manual', trackIds: ['old'] });
  assert.equal(checked[0].loudnessStatus, 'measured', '旧曲首次使用必须补测并写回曲库');
  assert.equal(typeof checked[0].measuredLufs, 'number');
  assert.notEqual(loudnessRow('old')!.loudnessJson, '{}');

  const brokenPath = path.join(storageRoot, 'bgm', 'broken.wav');
  const brokenBytes = Buffer.from('not a readable wav');
  fs.writeFileSync(brokenPath, brokenBytes);
  db.prepare(`INSERT INTO final_edit_bgm_tracks
    (id,relativePath,fileFingerprint,durationUs,format,loudnessJson,status,errorMessage,scannedAt)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('broken', 'bgm/broken.wav', computeFingerprintFromBuffer(brokenBytes),
    1_000_000, 'wav', '{}', 'ready', null, new Date().toISOString());
  const unmeasured = await checkFormulaMusicSelection(db, { mode: 'manual', trackIds: ['broken'] });
  assert.equal(unmeasured[0].loudnessStatus, 'unmeasured', '测不出响度的曲目仍可用，但必须留下不调平事实');
  assert.equal(unmeasured[0].autoGainDb, 0);

  assert.equal(effectiveMusicGainDb(-8, 3), -5, '配乐音量叠加在调平增益之上');
  assert.equal(effectiveMusicGainDb(-8, 0), -8);
  console.log('formula BGM loudness: scan import, old-track backfill and unmeasured fallback passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
