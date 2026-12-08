import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { prepareLunaVideo, probeLunaVideoStreamTiming } from '../lib/media-core/luna-boundary/probe.ts';
import { createLunaBoundaryStages, type LunaStageCompletionRequest } from '../lib/media-core/luna-boundary/service.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-boundary-media-'));

try {
  const audioTail = path.join(root, 'audio-tail.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=25:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', audioTail,
  ]);
  const tailVideo = await prepareLunaVideo({ filePath: audioTail });
  assert(Math.abs(tailVideo.timing.durationUs - 4 * US) < 80_000,
    `audio tail must not extend the video stream: ${tailVideo.timing.durationUs}`);
  assert.equal(tailVideo.frames[0].timeUs, 0, 'the first decoded frame defines media-relative zero');
  assert(tailVideo.frames.at(-1)!.timeUs >= 3_900_000,
    'the real last video frame must remain visible to sampling');
  assert.equal(tailVideo.timing.firstFrameSourcePtsUs, tailVideo.frames[0].sourcePtsUs);
  assert.equal(tailVideo.timing.lastFrameSourcePtsUs, tailVideo.frames.at(-1)!.sourcePtsUs);
  const streamOnly = await probeLunaVideoStreamTiming({ filePath: audioTail });
  assert(Math.abs(streamOnly.durationUs - 4 * US) < 80_000,
    `audio tail must not extend stream-only probing: ${streamOnly.durationUs}`);

  const vfrOffset = path.join(root, 'vfr-offset.mkv');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=16',
    '-af', 'anull', '-vf', "select='lt(n,20)+not(mod(n,4))'", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-g', '12', '-pix_fmt', 'yuv420p',
    '-muxpreload', '0', '-muxdelay', '0', '-output_ts_offset', '5', '-y', vfrOffset,
  ]);
  const vfr = await prepareLunaVideo({ filePath: vfrOffset });
  assert.equal(vfr.timing.sourceStartUs, 5 * US, 'non-zero source stream start must be retained');
  assert.equal(vfr.frames[0].timeUs, 0, 'range math remains media-relative');
  assert.equal(vfr.frames[0].sourcePtsUs, 5 * US, 'actual frame PTS is retained separately');
  assert.equal(vfr.timing.variableFrameRate, true, 'irregular frame spacing must be recorded as VFR');
  assert(vfr.frames.some((frame, index) => index > 0
    && frame.sourcePtsUs - vfr.frames[index - 1].sourcePtsUs > 120_000),
  'VFR evidence must come from decoded PTS, not an inferred 0.1 second grid');

  const submitted: LunaStageCompletionRequest['images'][] = [];
  const stages = createLunaBoundaryStages({
    provider: { id: 'media-fixture', name: 'Media fixture', model: 'fixture', executionScope: 'local', imageLimit: 50 },
    complete: async request => {
      submitted.push(request.images);
      return { raw: {} };
    },
  });
  const reviewTail = (timeBase: string | null, cache: string) => stages.reviewEndpoint({
    prepared: { ...vfr, timing: { ...vfr.timing, timeBase } },
    edge: 'tail', candidateUs: vfr.timing.durationUs,
    cacheDir: path.join(root, cache), projectTaskScope: 'media:seek', contentFingerprint: 'vfr-offset',
  });
  const sought = await reviewTail(vfr.timing.timeBase, 'vfr-seek');
  const sequential = await reviewTail(null, 'vfr-sequential');
  const fallback = await reviewTail('1/2000', 'vfr-fallback');
  assert.equal(submitted.length, 3, 'seek and fallback must both produce a request');
  const firstSelected = sequential.request?.images[0];
  assert(firstSelected && firstSelected.timeUs >= 5 * US, 'the fixture must select a seekable tail window');
  assert.deepEqual(sought.request?.images, sequential.request?.images, 'seek must preserve VFR frame identities and timestamps');
  assert.deepEqual(fallback.request?.images, sequential.request?.images, 'timestamp mismatch must restore the sequential image evidence');
  assert.deepEqual(sought.cacheIdentity, sequential.cacheIdentity, 'seeking preserves the stage cache identity');
  assert.deepEqual(submitted[0], submitted[1], 'seek must preserve the exact JPEG bytes and labels');
  assert.deepEqual(submitted[2], submitted[1], 'failed seek must discard provisional images');

  const lastMarker = path.join(root, 'last-marker.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=blue:s=96x96:r=25:d=4',
    '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='eq(n,99)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', lastMarker,
  ]);
  const marker = await prepareLunaVideo({ filePath: lastMarker });
  assert.equal(marker.frames.length, 100, 'all decoded frames must be indexed for exact extraction');
  assert.equal(marker.frames.at(-1)!.timeUs, 3_960_000,
    'the final evidence time must be the actual final picture PTS');

  console.log('luna boundary media: video-stream duration, PTS, VFR and non-zero start passed');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
