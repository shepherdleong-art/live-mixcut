import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { reviewVideoBoundaryWithVision, readVideoEffectiveBoundary, videoBoundaryReviewNeeded, markVideoBoundaryReviewFailed } from '../lib/media-core/adapters/video-analysis.ts';

// 0 秒图必须是实际第一帧；默认 fps 舍入会把首个采样桶中间的帧标作 0 秒。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-frame-timing-'));
try {
  for (const fps of [25, 60]) {
    const file = path.join(root, 'head-marker.mp4');
    await runFfmpeg(['-f', 'lavfi', '-i', `color=blue:s=96x96:r=${fps}:d=4`,
      '-vf', `drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='eq(n,0)+eq(n,${fps * 4 - 1})'`, '-c:v', 'libx264', '-y', file]);
    const initial = readVideoEffectiveBoundary({ kind: 'entire', startReason: 'ANCHOR_HEAD', endReason: 'ANCHOR_TAIL' },
      [{ index: 1, timeUs: 0 }, { index: 2, timeUs: 3_750_000 }], 4_000_000, 250_000);
    const reviewed = await reviewVideoBoundaryWithVision({ filePath: file, cacheDir: path.join(root, 'frames'),
      durationUs: 4_000_000, boundary: initial, provider: { id: 'fixture', model: 'fixture' },
      complete: async request => {
        assert.match(request.images[0].label, /0\.00 秒/);
        const stats = await sharp(Buffer.from(request.images[0].imageBase64, 'base64')).stats();
        assert(stats.channels[0].mean > 200 && stats.channels[2].mean < 50,
          '标为 0 秒的复核图必须保留红色首帧，不能偷换成之后的蓝色画面');
        const last = await sharp(Buffer.from(request.images.at(-1)!.imageBase64, 'base64')).stats();
        assert(last.channels[0].mean > 200 && last.channels[2].mean < 50,
          '首尾复核必须覆盖真实末帧，不能停在最后一个采样间隔之前');
        assert(!request.userPrompt.includes('ANCHOR_HEAD') && !request.userPrompt.includes('ANCHOR_TAIL'),
          '全片有效的初判理由不能作为复核的既定事实重复灌入');
        return { kind: 'entire', startFrame: 1, endFrame: request.images.length,
          startEvidence: ['首帧'], endEvidence: ['尾帧'], startReason: '', endReason: '', reason: '', audioUsed: false };
      },
    });
    assert.equal(videoBoundaryReviewNeeded({ boundary: reviewed }), false);
    assert.equal(videoBoundaryReviewNeeded({ boundary: { ...reviewed, review: { ...reviewed.review!, method: 'boundary-review/1' } } }),
      true, '旧复核只在用户显式分析时需要升级，不能永久命中旧的全片判断');
    assert.equal(videoBoundaryReviewNeeded({ boundary: markVideoBoundaryReviewFailed(reviewed, '暂时失败') }), true,
      '升级复核失败后仍允许再次显式重试，不被旧 reviewed_entire 状态吞掉');
  }
  console.log('boundary frame timing: actual first frame and independent review passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
