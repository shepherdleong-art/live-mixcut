import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { analyzeVideoWithVision } from '../lib/media-core/adapters/video-analysis.ts';
import { MATERIAL_VISION_GRID_METHOD, materialActionWindow } from '../lib/media-core/adapters/material-vision-grid.ts';
import { readMaterialSteadyEdges } from '../lib/media-core/adapters/material-steady-edges.ts';

type CompletionArgs = Parameters<typeof import('../lib/script-providers/index.ts').completeJson>[0];
const plane = 64 ** 2;
const covered = Buffer.alloc(20 * plane, 110);
covered.fill(0, 0, 3 * plane);
covered.fill(0, 17 * plane);
const steady = readMaterialSteadyEdges(covered, 2_000_000);
assert.deepEqual(steady.head, { timeUs: 300_000, reason: 'occlusion', samples: 3 });
assert.deepEqual(steady.tail, { timeUs: 1_700_000, reason: 'occlusion', samples: 3 });
const display = Buffer.alloc(20 * plane, 110);
display.fill(130, 17 * plane, 18 * plane);
display.fill(150, 18 * plane, 19 * plane);
display.fill(170, 19 * plane);
assert.deepEqual(readMaterialSteadyEdges(display, 2_000_000).tail, { timeUs: 1_700_000, reason: 'motion', samples: 3 });
// 36 秒长素材相邻宫格间隔 > 3 秒，快动作局部窗口应收窄到密集跨度内而非直接返回空。
const longSource = Array.from({ length: 36 * 25 + 1 }, (_, i) => ({
  sourceIndex: i, sourcePtsUs: i * 40_000, timeUs: i * 40_000, frameId: `F${i + 1}`,
}));
const longCoarse = Array.from({ length: 12 }, (_, i) => ({ index: i + 1, timeUs: Math.round(i * 36_000_000 / 11) }));
const longWindow = materialActionWindow(longSource, longCoarse, 6);
assert(longWindow.length >= 2 && longWindow.length <= 12, '长镜头快动作窗口应返回合法密集帧');
assert(longWindow.every((item, i) => i === 0 || item.timeUs - longWindow[i - 1].timeUs <= 250_000));
assert(longWindow.at(-1)!.timeUs >= longCoarse[5].timeUs);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'material-vision-grid-'));
try {
  const video = path.join(dir, 'action.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=240x160:r=25:d=9.12', '-c:v', 'libx264', '-preset', 'ultrafast', '-y', video]);
  const input = {
    filePath: video, videoJobId: 'action', providerId: 'fixture', cacheDir: dir,
    dynamicGrid: true, combinedBoundary: true,
  };
  const scenarios = [
    { name: 'continuous', precise: false },
    { name: 'fast', precise: true },
    { name: 'start and finish in one coarse tile', precise: true, sameWindow: true },
    { name: 'bad frame', precise: true, badReply: true },
  ];
  for (const { name, precise, sameWindow, badReply } of scenarios) {
    let calls = 0;
    const analysis = await analyzeVideoWithVision(input, { complete: async <T>(request: CompletionArgs) => {
      calls += 1;
      if (calls === 2) {
        assert.equal(request.images?.length, 2);
        assert.match(request.userPrompt, /第一张找动作刚开始/);
        if (sameWindow) assert.equal(request.images![0].imageBase64, request.images![1].imageBase64);
        return { startFrame: 1, doneFrame: badReply ? 99 : 6 } as T;
      }
      assert.equal(request.images?.length, 2);
      assert.equal(request.images?.[1].label, '末秒密集取证宫格');
      assert.equal(request.preserveImageBytes, true);
      assert.match(request.systemPrompt, /具体人物动作、物品和使用方式/);
      assert.match(request.systemPrompt, /既有空间氛围，也展示实际使用/);
      assert.match(request.systemPrompt, /不自动成为产品卖点/);
      assert.match(request.userPrompt, /F1=0\.000 秒/);
      assert.match(request.userPrompt, /F9=9\.080 秒/);
      const dimensions = await sharp(Buffer.from(request.images![0].imageBase64, 'base64')).metadata();
      assert.deepEqual([dimensions.width, dimensions.height], [1080, 1356]);
      return {
        summary: '本机生成的测试画面', sellingPoints: [], coverFrames: [1], speech: { onCamera: 'no' },
        action: { seen: true, kind: precise ? 'discrete' : 'continuous', description: '测试动作',
          startFrame: 3, doneFrame: sameWindow ? 3 : precise ? 5 : null, endFrame: 9, needsPreciseTiming: precise },
        effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '第一张正式' },
          end: { frame: 9, certainty: 'clear', reason: '末张正式' } },
      } as T;
    } });
    assert.equal(calls, precise ? 2 : 1, `${name}: ${JSON.stringify(analysis.action?.localRefinement)}`);
    assert.equal(analysis.imageLayout, MATERIAL_VISION_GRID_METHOD);
    assert.equal(analysis.frameCoverage?.lastFrameUs, 9_080_000);
    assert.equal(analysis.combinedBoundary?.end.timeUs, 9_120_000);
    assert.equal(analysis.inlineFormalTail, undefined);
    assert.equal(analysis.action?.localRefinement?.status, precise ? badReply ? 'needs_evidence' : 'complete' : undefined);
    if (precise && !badReply) assert.equal(analysis.action?.doneUs, analysis.action?.localRefinement?.doneFramesUs[5]);
    else assert.equal(analysis.action?.doneUs, null);
  }
  console.log('动态宫格保留真实 PTS，首轮附末秒宫格，快动作按需复核并核验帧号');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
