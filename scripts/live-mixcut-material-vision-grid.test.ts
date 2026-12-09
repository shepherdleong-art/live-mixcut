import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { analyzeVideoWithVision } from '../lib/media-core/adapters/video-analysis.ts';
import { MATERIAL_VISION_GRID_METHOD, materialActionWindow, materialGridCellSize } from '../lib/media-core/adapters/material-vision-grid.ts';
import { readMaterialSteadyEdges } from '../lib/media-core/adapters/material-steady-edges.ts';
import { resolveVisionImageCapacity } from '../lib/media-core/vision-image-capacity.ts';
import { VIDEO_ACTION_MAX_FRAMES } from '../lib/media-core/adapters/video-analysis-prompt.ts';
import { mediaWorkPools } from '../lib/media-core/media-work-pool.ts';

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
  // 供应商容量表：公司网关两个视觉模型声明 50 张；未声明/外部模型走保守兜底。
  assert.deepEqual(
    resolveVisionImageCapacity({ model: 'GPT-5-6-Luna-Standard', executionScope: 'company' }),
    { maxImages: VIDEO_ACTION_MAX_FRAMES, maxEncodedBytes: 20 * 1024 * 1024 },
  );
  assert.deepEqual(
    resolveVisionImageCapacity({ model: 'DeepSeek-V4-1-Flash-OpenAi', executionScope: 'company' }),
    { maxImages: VIDEO_ACTION_MAX_FRAMES, maxEncodedBytes: 20 * 1024 * 1024 },
  );
  assert.deepEqual(
    resolveVisionImageCapacity({ model: 'Local-Vision', executionScope: 'external' }),
    { maxImages: 60, maxEncodedBytes: 20 * 1024 * 1024 },
    '未声明容量的模型不能当成无限容量',
  );

  const video = path.join(dir, 'action.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=240x160:r=25:d=9.12', '-c:v', 'libx264', '-preset', 'ultrafast', '-y', video]);
  const input = {
    filePath: video, videoJobId: 'action', providerId: 'fixture', cacheDir: dir,
    dynamicGrid: true, combinedBoundary: true,
  };
  // 默认分图也必须在 analysis 车道内完成抽帧；等待供应商时应已交还车道。
  const splitCache = path.join(dir, 'individual');
  const decodePool = mediaWorkPools.analysis;
  const originalRun = decodePool.run;
  const runInPool = originalRun.bind(decodePool);
  let holdingLane = false;
  let framesPreparedInLane = false;
  decodePool.run = <T>(task: () => Promise<T>, signal?: AbortSignal) => runInPool(async () => {
    holdingLane = true;
    try {
      const result = await task();
      framesPreparedInLane ||= fs.existsSync(path.join(splitCache, 'grid', 'f0001.jpg'));
      return result;
    } finally { holdingLane = false; }
  }, signal);
  try {
    await analyzeVideoWithVision({ ...input, cacheDir: splitCache, dynamicGrid: false }, {
      complete: async <T>(request: CompletionArgs) => {
        assert(framesPreparedInLane);
        assert.equal(holdingLane, false);
        assert.ok(request.images && request.images.length > 2);
        return { summary: '分图取证' } as T;
      },
    });
  } finally { decodePool.run = originalRun; }
  // 调用点传入的模型容量必须真正生效：超过上限时拒绝，而不是回落到固定默认。
  await assert.rejects(
    () => analyzeVideoWithVision({ ...input, imageCapacity: { maxImages: 1 } }, {
      complete: async <T>(): Promise<T> => { throw new Error('容量不足时不应调用模型'); },
    }),
    /超过所选模型 1 张容量/,
  );
  await assert.rejects(
    () => analyzeVideoWithVision({ ...input, imageCapacity: { maxEncodedBytes: 1 } }, {
      complete: async <T>(): Promise<T> => { throw new Error('容量不足时不应调用模型'); },
    }),
    /字节容量/,
  );
  const scenarios = [
    { name: 'continuous', precise: false },
    { name: 'fast', precise: true },
    { name: 'start and finish in one coarse tile', precise: true, sameWindow: true },
    { name: 'bad frame', precise: true, badReply: true },
  ];
  for (const { name, precise, sameWindow, badReply } of scenarios) {
    let calls = 0;
    let overviewBase64 = '';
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
      // 客观取证四段式与空泛词禁令：这是工单 02「细节识别增强」的验收点。
      assert.match(request.systemPrompt, /物体与结构/);
      assert.match(request.systemPrompt, /材质与部件/);
      assert.match(request.systemPrompt, /手或工具的动作/);
      assert.match(request.systemPrompt, /物理结果/);
      assert.match(request.systemPrompt, /禁止用「使用物品」「轻触」/);
      assert.match(request.systemPrompt, /格号/);
      assert.match(request.systemPrompt, /卖点库，它只是可选参考/);
      assert.match(request.userPrompt, /逐格取证/);
      assert.match(request.userPrompt, /从哪一格到哪一格发生了什么变化/);
      assert.match(request.userPrompt, /F1=0\.000 秒/);
      assert.match(request.userPrompt, /F9=9\.080 秒/);
      const overviewImage = Buffer.from(request.images![0].imageBase64, 'base64');
      overviewBase64 = request.images![0].imageBase64;
      const dimensions = await sharp(overviewImage).metadata();
      // 9 格单格 460×540、3 列 3 行：格数越少单格越大。
      assert.deepEqual([dimensions.width, dimensions.height], [1380, 1716]);
      return {
        summary: '本机生成的测试画面（F1、F2）', sellingPoints: [], coverFrames: [1], speech: { onCamera: 'no' },
        action: { seen: true, kind: precise ? 'discrete' : 'continuous', description: '测试动作（F3、F4）',
          startFrame: 3, doneFrame: sameWindow ? 3 : precise ? 5 : null, endFrame: 9, needsPreciseTiming: precise },
        effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '第一张正式' },
          end: { frame: 9, certainty: 'clear', reason: '末张正式' } },
      } as T;
    } });
    assert.equal(calls, precise ? 2 : 1, `${name}: ${JSON.stringify(analysis.action?.localRefinement)}`);
    assert.equal(analysis.imageLayout, MATERIAL_VISION_GRID_METHOD);
    // 每张宫格的像素与字节都要能落到分析结果里（验收要求记录）。
    const reports = analysis.imageReports!;
    assert.equal(reports.length, 2);
    assert.deepEqual(reports.map(report => report.kind), ['overview', 'denseTail']);
    assert.deepEqual(reports.map(report => report.label), ['全片画面宫格', '末秒密集取证宫格']);
    const overviewReport = reports[0];
    assert.deepEqual([overviewReport.cellWidth, overviewReport.cellHeight], [460, 540]);
    assert.deepEqual([overviewReport.cells, overviewReport.width, overviewReport.height], [9, 1380, 1716]);
    assert.equal(overviewReport.pixels, overviewReport.width * overviewReport.height);
    assert.equal(overviewReport.bytes, Buffer.from(overviewBase64, 'base64').length);
    assert.equal(overviewReport.quality, 83);
    assert.equal(overviewReport.cellPixels, 460 * 540);
    assert(overviewReport.pixels > 0 && overviewReport.bytes > 0);
    // 末秒验证镜头单格比旧的固定 360×420 更清晰（12 格全片宫格的档位）。
    assert.equal(materialGridCellSize({ cells: 12, kind: 'overview' }).width, 360);
    assert(reports[1].cellPixels > 360 * 420, '末秒密集宫格单格比旧固定档位更清晰');
    assert.equal(reports[1].pixels, reports[1].width * reports[1].height);
    assert(reports[1].pixels <= 2_700_000, '末秒密集宫格整张像素仍在预算内');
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
