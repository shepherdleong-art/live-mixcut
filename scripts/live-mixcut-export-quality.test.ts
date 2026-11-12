import assert from 'node:assert/strict';
import {
  AUDIO_TARGET_LUFS,
  RENDER_LOUDNESS_TOLERANCE_LUFS,
  renderedLoudnessNeedsAttention,
} from '../lib/media-core/audio-contract.ts';
import { createExportVideoRunner } from '../lib/media-core/export-video-encoder.ts';

const previousEncoder = process.env.CREATIVE_STUDIO_EXPORT_ENCODER;
try {
  process.env.CREATIVE_STUDIO_EXPORT_ENCODER = 'cpu';
  const calls: string[][] = [];
  const runCpu = createExportVideoRunner({
    resolvePath: () => '/fixture/ffmpeg',
    run: async args => { calls.push(args); },
  });
  assert.equal(await runCpu(['-i', 'input.mp4', 'output.mp4']), 'libx264');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('-c:v') && calls[0].includes('libx264'));
  assert.equal(calls[0][calls[0].indexOf('-crf') + 1], '20', 'CPU 正式导出必须使用 CRF 20');
  assert.equal(calls[0].includes('23'), false, 'CPU 正式导出不能继续使用 CRF 23');

  assert.equal(AUDIO_TARGET_LUFS, -16);
  assert.equal(RENDER_LOUDNESS_TOLERANCE_LUFS, 2);
  assert.equal(renderedLoudnessNeedsAttention({ integratedLufs: -18.01, status: 'measured',
    targetLufs: -16, measuredAt: '2026-11-12T00:00:00.000Z' }), true, '偏离目标超过 2 LUFS 要标黄');
  assert.equal(renderedLoudnessNeedsAttention({ integratedLufs: -18, status: 'measured',
    targetLufs: -16, measuredAt: '2026-11-12T00:00:00.000Z' }), false, '正好 2 LUFS 不标黄');
  assert.equal(renderedLoudnessNeedsAttention({ integratedLufs: -13.99, status: 'measured',
    targetLufs: -16, measuredAt: '2026-11-12T00:00:00.000Z' }), true);
  assert.equal(renderedLoudnessNeedsAttention({ integratedLufs: null, status: 'unmeasured',
    targetLufs: -16, measuredAt: '2026-11-12T00:00:00.000Z' }), false, '测不出不能假装偏离');
  console.log('export quality: CPU CRF 20 and rendered loudness threshold passed');
} finally {
  if (previousEncoder === undefined) delete process.env.CREATIVE_STUDIO_EXPORT_ENCODER;
  else process.env.CREATIVE_STUDIO_EXPORT_ENCODER = previousEncoder;
}
