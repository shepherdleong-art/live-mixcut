import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pts-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
try {
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const original = path.join(root, 'original.mov');
  const proxy = path.join(root, 'proxy.mp4');
  async function make(file: string, source: boolean, duration = 12) {
    await runFfmpeg(['-f','lavfi','-i', 'color=' + (source ? 'red' : 'blue') + ':s=96x64:r=50:d=' + duration,
      '-f','lavfi','-i','sine=frequency=' + (source ? 440 : 880) + ':sample_rate=48000:duration=' + duration,
      '-vf', source ? 'setpts=PTS+100' : "settb=1/25000,setpts='if(eq(N,1),999,PTS)'",
      '-enc_time_base:v','1:25000','-fps_mode','passthrough','-video_track_timescale','25000',
      '-c:v','libx264','-c:a','aac','-y',file]);
  }
  await make(original, true);
  await make(proxy, false);
  const { analysisClock, OriginalTimingError } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
  await assert.rejects(analysisClock(path.join(root, 'missing.mov'), proxy), OriginalTimingError);
  const clock = await analysisClock(original, proxy);
  assert.equal(clock.evidence.frames, 600);
  assert.equal(clock.evidence.maxDeltaUs, 19_960);
  const { originalObservation } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
  const mapped = originalObservation({ summary: '', sellingPoints: [], semanticTags: [], qualityIssues: [],
    usableRanges: [], coverFrameTimesUs: [39960], scenes: [{ startUs: 39960, endUs: 40000,
      description: '', labels: [], qualityScore: 1 }] }, clock);
  assert.deepEqual(mapped.coverFrameTimesUs, [20000]);
  assert.equal(mapped.scenes[0].startUs, 20000);
  assert.equal(clock.evidence.originalStartUs, 2_000_000);
  assert.equal(clock.toOriginal(39_960), 20_000);
  assert.equal(clock.toOriginal(40_000), 40_000);
  assert.equal(clock.toOriginal(11_980_000), 11_980_000);
  await make(proxy, false, 11);
  await assert.rejects(analysisClock(original, proxy), /时间映射/);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
