import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-audio-loudness-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { readLiveMixcutAppliedVersions } = await import('../lib/live-mixcut/schema.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const {
  AUDIO_TARGET_LUFS, AUTO_GAIN_LIMIT_DB, MIN_LOUDNESS_DURATION_US,
  audioLoudnessFact, combinedSpeechGainDb, measureAudioLoudnessCached,
  parseIntegratedLufs, readAudioLoudnessCache,
} = await import('../lib/live-mixcut/audio-loudness.ts');

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO projects VALUES ('p','响度');");
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  assert.deepEqual(readLiveMixcutAppliedVersions(db), [1]);

  assert.deepEqual(audioLoudnessFact(-26), { measuredLufs: -26, autoGainDb: 10, autoGainLimited: false, status: 'measured' });
  assert.deepEqual(audioLoudnessFact(-50), { measuredLufs: -50, autoGainDb: 20, autoGainLimited: true, status: 'measured' });
  assert.deepEqual(audioLoudnessFact(-2), { measuredLufs: -2, autoGainDb: -14, autoGainLimited: false, status: 'measured' });
  assert.equal(AUDIO_TARGET_LUFS, -16);
  assert.equal(AUTO_GAIN_LIMIT_DB, 20);
  assert.equal(combinedSpeechGainDb(10, -6, 0), 4);
  assert.equal(combinedSpeechGainDb(20, 10, 10), 24);
  assert.equal(parseIntegratedLufs('Integrated loudness:\n  I:         -23.4 LUFS\n  Threshold: -33.4 LUFS'), -23.4);
  assert.equal(parseIntegratedLufs('Integrated loudness:\n  I: -inf LUFS'), null);

  const quietFile = path.join(root, 'quiet.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', "aevalsrc='if(lt(t,1.5),0.005*sin(2*PI*440*t),0.05*sin(2*PI*440*t))':s=48000:d=3",
    '-c:a', 'pcm' + '_s16le', '-y', quietFile]);
  const quietKey = { contentFingerprint: 'fixture:quiet', sourceInUs: 200_000, sourceOutUs: 1_200_000 };
  const quiet = await measureAudioLoudnessCached(db, { ...quietKey, filePath: quietFile, channels: 1 });
  assert.equal(quiet.status, 'measured');
  assert.ok(quiet.measuredLufs !== null && quiet.measuredLufs < -30, `quiet source must be quiet, got ${quiet.measuredLufs}`);
  const cached = await measureAudioLoudnessCached(db, { ...quietKey, filePath: path.join(root, 'does-not-exist.wav'), channels: 1 });
  assert.deepEqual(cached, quiet, 'same fingerprint and range must hit cache without reopening the file');

  const loudKey = { contentFingerprint: 'fixture:quiet', sourceInUs: 1_700_000, sourceOutUs: 2_700_000 };
  const loud = await measureAudioLoudnessCached(db, { ...loudKey, filePath: quietFile, channels: 1 });
  assert.equal(loud.status, 'measured');
  assert.ok(loud.measuredLufs !== null && quiet.measuredLufs !== null && loud.measuredLufs > quiet.measuredLufs + 10,
    'changing the used range must measure the new section');
  assert.equal(readAudioLoudnessCache(db, quietKey)?.status, 'measured');
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM live_mixcut_audio_loudness').get() as { count: number }).count, 2);

  const short = await measureAudioLoudnessCached(db, {
    contentFingerprint: 'fixture:short', sourceInUs: 0, sourceOutUs: MIN_LOUDNESS_DURATION_US - 1,
    filePath: path.join(root, 'does-not-exist.wav'),
  });
  assert.deepEqual(short, { measuredLufs: null, autoGainDb: 0, autoGainLimited: false, status: 'too_short' });
  const unmeasured = await measureAudioLoudnessCached(db, {
    contentFingerprint: 'fixture:bad', sourceInUs: 0, sourceOutUs: 1_000_000,
    filePath: path.join(root, 'does-not-exist.wav'),
  });
  assert.deepEqual(unmeasured, { measuredLufs: null, autoGainDb: 0, autoGainLimited: false, status: 'unmeasured' });
  console.log('formula audio loudness: fixed gain, cache, short and unmeasured branches passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
