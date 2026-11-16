import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { createLunaBoundaryStages } from '../lib/media-core/luna-boundary/service.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-packaged-data-root-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

try {
  const provider = {
    id: 'packaged-fixture',
    name: 'Packaged fixture',
    model: 'GPT-5-6-Luna-Standard',
    executionScope: 'packaged-smoke',
  };
  const file = path.join(root, 'packaged-smoke.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=0.6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file,
  ]);
  const before = fs.statSync(file);
  let reviewedImages = 0;
  const stages = createLunaBoundaryStages({
    provider,
    complete: async request => {
      reviewedImages = request.images.length;
      for (const image of request.images) {
        const metadata = await sharp(Buffer.from(image.imageBase64, 'base64')).metadata();
        assert.equal(metadata.format, 'jpeg');
        assert((metadata.width ?? 0) <= 960 && (metadata.height ?? 0) <= 960);
        assert(Math.max(metadata.width ?? 0, metadata.height ?? 0) === 960,
          'packaged extraction must honor the 960 long-edge contract');
      }
      return {
        raw: {
          summary: 'packaged smoke',
          observations: [{
            startSec: 0, endSec: 0.5, state: 'formal', motion: '',
            evidenceFrames: ['F000000', 'F000005'],
          }],
          boundary: {
            timeSec: 0, uncertaintySec: [0, 0.1], decision: 'keep_edge', confidence: 0.8,
            reason: '首帧已是正式画面', beforeEvidence: '没有更早画面',
            afterEvidence: '后续画面连续', evidenceFrames: ['F000000', 'F000001'],
            riskOfDiscardingFormal: '可能丢失起幅',
          },
          limitations: [],
        },
        metadata: { requestedModel: provider.model, responseModel: provider.model, httpStatus: 200, requestId: 'smoke' },
      };
    },
  });
  const prepared = await stages.prepareVideo({ filePath: file });
  const fact = await stages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: 0,
    cacheDir: path.join(root, 'controlled-cache'),
    projectTaskScope: 'packaged:smoke',
    contentFingerprint: 'packaged:smoke',
  });
  assert.equal(fact.status, 'complete');
  assert(reviewedImages >= 6);
  assert.equal(fact.motion.length, fact.request!.images.filter(image => !image.contextOnly).length,
    'every dense review frame must carry either measured or explicitly missing motion evidence');
  assert(fact.motion.every(entry => 'reliable' in entry && 'missingReason' in entry));
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs, 'the source video must remain read-only');

  const standaloneSync = fs.readFileSync('scripts/sync-standalone-assets.mjs', 'utf8');
  assert.match(standaloneSync, /@img/);
  assert.match(standaloneSync, /ffmpeg-static/);
  assert.match(standaloneSync, /@ffprobe-installer/);
  const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string> };
  assert(packageJson.dependencies?.sharp, 'sharp must remain a production dependency');
  assert(packageJson.dependencies?.['ffmpeg-static'], 'ffmpeg-static must remain a production dependency');

  console.log('luna boundary packaging: isolated data root, JPEG decode, extraction, motion and packaged assets passed');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
