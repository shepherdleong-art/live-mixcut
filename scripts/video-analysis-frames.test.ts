import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as module from 'node:module';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { videoActionFrameStepUs, VIDEO_ACTION_MAX_FRAMES } from '../lib/media-core/adapters/video-analysis-prompt.ts';
import { withImageLabels } from '../lib/script-providers/openai-compatible.ts';
import { safeProviderErrorHint } from '../lib/script-providers/error-diagnostics.ts';

// Only replace the external model: exercise the real probe, frame extraction, image reading
// and request assembly without credentials/DB. The fake model records each request.
type Request = { systemPrompt: string; userPrompt: string; images: Array<{ imageBase64: string; label?: string }> };
const shared = globalThis as unknown as { videoAnalysisRequests: Request[]; videoAnalysisReply: unknown };
shared.videoAnalysisRequests = [];
shared.videoAnalysisReply = {};
const { registerHooks } = module as unknown as {
  registerHooks(hooks: { resolve: (specifier: string, context: unknown,
    next: (specifier: string, context: unknown) => { url: string }) => { url: string; shortCircuit?: boolean } }): { deregister(): void };
};
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === '../../script-providers/index.ts') return {
    url: `data:text/javascript,${encodeURIComponent('export async function completeJson(request) { globalThis.videoAnalysisRequests.push(request); return globalThis.videoAnalysisReply; }')}`,
    shortCircuit: true,
  };
  return next(specifier, context);
} });
const { analyzeVideoWithVision, readVideoActionMarks, readVideoCombinedBoundary, VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-analysis-frames-'));

async function check(filePath: string, name: string, sourceName = `${name}.mp4`,
  context?: { logicalCode?: string; materialFields?: Record<string, string> }) {
  const cacheDir = path.join(root, name);
  const result = await analyzeVideoWithVision({ filePath, videoJobId: name, providerId: 'offline-fixture', cacheDir, sourceName, ...context });
  const request = shared.videoAnalysisRequests.at(-1)!;
  assert(request.images.length > 0);
  const stepUs = result.action!.stepUs;
  // 每张图前面带编号和实际抽出的时间；时间必须来自本次真实抽出的图片。
  const times = request.images.map((image, i) => {
    const match = /^图(\d+)（(\d+\.\d{2}) 秒）$/.exec(image.label!);
    assert(match, `图片标签要带编号和实际时间：${image.label}`);
    assert.equal(Number(match![1]), i + 1);
    return Math.round(Number(match![2]) * 1_000_000);
  });
  for (const [i, image] of request.images.entries()) {
    const bytes = Buffer.from(image.imageBase64, 'base64');
    assert.equal((await sharp(bytes).metadata()).format, 'jpeg');
  }
  for (let i = 1; i < times.length; i += 1) assert(times[i] > times[i - 1], '实际图片时间必须递增');
  const coverage = result.frameCoverage;
  assert(coverage, '分析必须保存端点覆盖事实');
  assert.equal(coverage!.frameCount, request.images.length, '覆盖记录的数量要和实际图片一致');
  assert.equal(coverage!.frameTimesUs.length, request.images.length, '覆盖记录保存每张实际图片时间');
  assert.deepEqual(coverage!.frameTimesUs, [...coverage!.frameTimesUs].sort((left, right) => left - right));
  // 提示词标签保留两位小数；覆盖记录保存微秒，两者应能相互核对。
  assert(Math.abs(coverage!.firstFrameUs - times[0]) <= 10_000, '首帧时间要和第一张实际图片一致');
  assert(Math.abs(coverage!.lastFrameUs - times.at(-1)!) <= 10_000, '末帧时间要和最后一张实际图片一致');
  assert.equal(coverage!.coversFirst, true, '首个可解码画面要被实际抽出');
  assert.equal(coverage!.coversLast, true, '最后可解码画面要被实际抽出');
  assert(times.at(-1)! >= result.durationUs! - 100_000, '最后一张图片要落在文件末尾附近');
  assert.deepEqual(coverage!.problems, []);
  assert(request.userPrompt.includes(`素材文件名：${sourceName}`), '文件名要交给模型');
  assert(request.userPrompt.includes('真正开始的那一下'), '剪辑规矩要交给模型');
  assert(request.userPrompt.includes(`给出 ${request.images.length} 张图`));
  // 有效片段由程序按人工范围、口播 ASR、现场口令与 Luna 复核确定；画面观察只提供内容与动作。
  assert(request.userPrompt.includes('不要判断或返回有效片段边界'),
    '画面分析不再让模型决定有效片段');
  assert(request.userPrompt.includes('动作打点') && request.userPrompt.includes('不决定有效片段'),
    '动作打点与有效片段继续分开');
  assert.equal(result.method, VIDEO_ACTION_ANALYSIS_METHOD);
  return { request, result, stepUs, times };
}

try {
  // 帧编号换成时间：图 3 开始、图 6 是最后能用的一张（取它和下一张的中点）、图 1～2 是铺垫。
  shared.videoAnalysisReply = { summary: '模特坐到沙发上', sellingPoints: ['坐感'], semanticTags: ['中景'], qualityIssues: [],
    coverFrames: [2, 99],
    effectiveRange: { kind: 'partial', startFrame: 3, endFrame: 6, startEvidence: ['身体开始下沉'], endEvidence: ['坐定'],
      startReason: '正式表演开始', endReason: '动作完成', reason: '图3～图6是正式内容' },
    action: { description: '开始坐下', seen: true, kind: 'discrete', startFrame: 3, doneFrame: 5, endFrame: 6,
      prepFrames: [1, 2], reason: '图3身体开始下沉' } };
  const normalPath = path.join(root, 'normal.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=96x128:r=24:d=2',
    '-c:v', 'libx264', '-y', normalPath], { timeoutMs: 20_000 });
  const normal = await check(normalPath, 'normal', 'P1_人物使用-体验_模特正面中景端正落座.mp4',
    { logicalCode: 'P1', materialFields: { 画面描述: '模特端正落座', 卖点: '高回弹' } });
  assert(normal.request.userPrompt.includes('素材编号：P1'));
  assert(normal.request.userPrompt.includes('素材表 画面描述：模特端正落座'));
  assert(normal.request.userPrompt.includes('素材表 卖点：高回弹'));
  assert(!normal.request.userPrompt.includes('程序整理'), '程序底稿不能进入画面提示词');
  assert.equal(normal.stepUs, 250_000);
  assert.equal(normal.request.images.length, 9, '2 秒素材每 0.25 秒一张，并补上真实最后一张');
  assert(Math.abs(normal.result.frameCoverage!.lastDecodableUs! - normal.times.at(-1)!) <= 10_000,
    '最后可解码画面就是实际抽出的末帧');
  assert(normal.result.frameCoverage!.maxGapUs <= normal.stepUs, '相邻实际图片间隔不能比全片抽帧更疏');
  assert.equal(normal.result.durationUs, 2_000_000);
  assert.deepEqual(normal.result.usableRanges, [], '2 秒样本裁剪后为空，需手动设置');
  assert.equal(normal.result.boundary?.status, 'incomplete');
  assert.equal(normal.result.boundary?.policy?.method, 'filming-commands/1');
  assert(!normal.request.userPrompt.includes('effectiveRange'), '视觉请求不再判断有效片段');
  assert.deepEqual(normal.result.action, { description: '开始坐下', seen: true, kind: 'discrete', startUs: 500_000,
    doneUs: 1_000_000, endUs: 1_375_000, prepUs: [0, 250_000], reason: '图3身体开始下沉', stepUs: 250_000 });
  assert.deepEqual(normal.result.coverFrameTimesUs, [250_000], '不存在的帧编号不认');
  assert.equal(normal.result.scenes[0].description, '开始坐下');
  assert.equal(normal.result.summary, '模特坐到沙发上');

  const reply = {
    continuous: true,
    start: { frame: 3, certainty: 'clear', reason: '开始落座' },
    end: { frame: 9, certainty: 'uncertain', reason: '结尾状态不清' },
  };
  shared.videoAnalysisReply = { summary: '模特坐到沙发上', folders: ['experience_process'], effectiveRange: reply };
  const requestsBeforeCombined = shared.videoAnalysisRequests.length;
  const combined = await analyzeVideoWithVision({ filePath: normalPath, videoJobId: 'combined', providerId: 'offline-fixture',
    cacheDir: path.join(root, 'combined'), combinedBoundary: true });
  assert.equal(shared.videoAnalysisRequests.length, requestsBeforeCombined + 1);
  assert.match(shared.videoAnalysisRequests.at(-1)!.userPrompt, /effectiveRange\.start\.frame/);
  assert.match(shared.videoAnalysisRequests.at(-1)!.userPrompt, /"folders"/);
  assert.deepEqual(combined.folders, ['experience_process']);
  assert.equal(combined.combinedBoundary?.continuous, true);
  const coverage = combined.frameCoverage!;
  assert.deepEqual(combined.combinedBoundary?.start, { timeUs: coverage.frameTimesUs[2], certainty: 'clear', reason: '开始落座' });
  assert.deepEqual(combined.combinedBoundary?.end, { timeUs: 2_000_000, certainty: 'uncertain', reason: '结尾状态不清' });
  const combinedFrames = coverage.frameTimesUs.map((timeUs, index) => ({ timeUs, index: index + 1 }));
  const badEdge = readVideoCombinedBoundary({ ...reply, end: { frame: 99, certainty: 'clear', reason: '未知帧' } },
    combinedFrames, 2_000_000, coverage);
  assert.equal(badEdge.start.certainty, 'clear');
  assert.equal(badEdge.end.timeUs, null);
  assert.equal(badEdge.end.certainty, 'uncertain');
  assert.equal(readVideoCombinedBoundary(undefined, combinedFrames, 2_000_000, coverage).continuous, null);

  // 音轨比画面长 1 秒：素材时长按视频流算，不能按容器时长把结尾撑到没有画面的位置。
  shared.videoAnalysisReply = { summary: '蓝色画面', action: {},
    effectiveRange: { kind: 'entire', startFrame: 1, endFrame: 1, startEvidence: [], endEvidence: [], reason: '整段正式内容' } };
  const tailPath = path.join(root, 'audio-tail.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=96x128:r=24:d=5.041667',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '6.0',
    '-c:v', 'libx264', '-c:a', 'aac', '-y', tailPath], { timeoutMs: 20_000 });
  const tail = await check(tailPath, 'audio-tail');
  assert.equal(tail.result.durationUs, 5_041_667, '素材时长按视频流算，不按更长的音轨');
  assert(tail.request.images.length >= 20 && tail.request.images.length <= 50);
  assert(tail.times.at(-1)! >= tail.result.durationUs! - 100_000, '容器比画面长时仍要看到最后一张画面');
  assert.equal(tail.result.frameCoverage?.coversLast, true, '音轨更长时仍要覆盖最后可解码画面');
  // 边界由 Luna 事实层决定；这里只验证视频流时长与末尾覆盖，不把模型答复当边界。
  assert.equal(tail.result.boundary?.status, 'automatic');

  // 模型没有返回 effectiveRange：不能静默补成全片。
  shared.videoAnalysisReply = { summary: '没有正片边界' };
  const missingPath = path.join(root, 'missing-boundary.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=yellow:s=96x128:r=24:d=1',
    '-c:v', 'libx264', '-y', missingPath], { timeoutMs: 20_000 });
  const missing = await check(missingPath, 'missing-boundary');
  assert.equal(missing.result.boundary?.status, 'incomplete');
  assert.equal(missing.result.boundary?.startUs, null);
  assert.deepEqual(missing.result.usableRanges, [], '缺字段不得回退整段');

  // 单帧短片也有一张图。
  const shortPath = path.join(root, 'one-frame.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=96x128:r=24', '-frames:v', '1',
    '-c:v', 'libx264', '-y', shortPath], { timeoutMs: 20_000 });
  const short = await check(shortPath, 'one-frame');
  assert.equal(short.request.images.length, 1);
  assert.equal(short.request.images[0].label, '图1（0.00 秒）');

  // 上游最多接受 50 张图；末尾端点占一张，因此按 49 个间隔计算，不能发出 51 张。
  assert.equal(VIDEO_ACTION_MAX_FRAMES, 50);
  assert.equal(videoActionFrameStepUs(12_250_000), 300_000);
  assert.equal(videoActionFrameStepUs(12_500_000), 300_000);
  assert.equal(videoActionFrameStepUs(12_750_000), 300_000);
  assert.equal(videoActionFrameStepUs(27_800_000), 600_000);
  assert.equal(videoActionFrameStepUs(43_200_000), 900_000);
  assert.equal(videoActionFrameStepUs(30_000_000), 650_000);
  assert.equal(safeProviderErrorHint(JSON.stringify({ error: {
    message: 'Too many images in request: 51, maximum allowed: 50.', type: 'invalid_request_error', param: '', code: '0',
  } })), '单次请求图片超过模型上限（51 / 50 张）');
  assert.equal(safeProviderErrorHint(JSON.stringify({ error: {
    message: 'litellm.BadRequestError: OpenAIException - Too many images in request: 51, maximum allowed: 50. Model Group=fixture',
  } })), '单次请求图片超过模型上限（51 / 50 张）');
  const longPath = path.join(root, 'long.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=gray:s=64x64:r=24:d=30',
    '-c:v', 'libx264', '-y', longPath], { timeoutMs: 30_000 });
  const long = await check(longPath, 'long');
  assert.equal(long.stepUs, 650_000);
  assert(long.request.images.length <= VIDEO_ACTION_MAX_FRAMES && long.request.images.length >= 47);
  assert(long.times.at(-1)! >= 29_900_000, '30 秒素材最后一张仍要接近真实结尾');

  // 打点读不懂时的退路。
  const frames = Array.from({ length: 8 }, (_, i) => ({ index: i + 1, timeUs: i * 250_000 }));
  const marks = (raw: unknown) => readVideoActionMarks(raw, frames, 2_000_000, 250_000);
  assert.equal(marks({ startFrame: 0, prepFrames: [1, 2] }).startUs, 500_000, '开始帧不认：从铺垫之后算起');
  assert.equal(marks({ startFrame: 9 }).startUs, 0, '开始帧不认、也没铺垫：从头算');
  assert.equal(marks({ startFrame: 4, endFrame: 8 }).endUs, 2_000_000, '最后一张都能用：用到素材结尾');
  assert.equal(marks({ startFrame: 6, endFrame: 3 }).endUs, 2_000_000, '结尾在开始之前不认');
  assert.equal(marks({ startFrame: 4, doneFrame: 2 }).doneUs, null);
  assert.equal(marks({ kind: 'continuous', seen: false }).kind, 'continuous');
  assert.equal(marks({ kind: 'continuous', seen: false }).seen, false);
  assert.equal(marks({ prepFrames: [3, 1] }).prepUs, null);

  // 供应商请求里，每张图前面先放它的编号文字。
  assert.deepEqual(withImageLabels([{ mimeType: 'image/jpeg', imageBase64: 'a', label: '图1（0.00 秒）' },
    { mimeType: 'image/jpeg', imageBase64: 'b' }], text => `text:${text}`, image => `image:${image.imageBase64}`),
  ['text:图1（0.00 秒）', 'image:a', 'image:b']);

  // 没有画面：在调用模型之前就失败；旧目录里的图片不能冒充这次抽出的帧。
  const audioPath = path.join(root, 'no-video.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '1',
    '-c:a', 'aac', '-y', audioPath], { timeoutMs: 20_000 });
  const staleDir = path.join(root, 'stale');
  fs.mkdirSync(staleDir);
  const stale = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'blue' } }).jpeg().toBuffer();
  for (const name of ['f0001.jpg', 'f0002.jpg', '0.jpg']) fs.writeFileSync(path.join(staleDir, name), stale);
  const before = shared.videoAnalysisRequests.length;
  await assert.rejects(analyzeVideoWithVision({ filePath: audioPath, videoJobId: 'no-video', providerId: 'offline-fixture',
    cacheDir: staleDir }), /素材画面抽取失败|ffmpeg/i, 'missing video must fail before the model, even with stale cache files');
  assert.equal(shared.videoAnalysisRequests.length, before, '没有画面就不调模型');
  assert(!fs.existsSync(path.join(staleDir, 'f0001.jpg')), 'stale frame cannot masquerade as fresh extraction');

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(analyzeVideoWithVision({ filePath: normalPath, videoJobId: 'cancel', providerId: 'offline-fixture',
    cacheDir: path.join(root, 'cancel'), signal: controller.signal }), { name: 'AbortError' });

  // Optional real local asset; no file is copied or changed, no model request is sent.
  if (process.env.VIDEO_ANALYSIS_FIXTURE) await check(process.env.VIDEO_ANALYSIS_FIXTURE, 'real-asset');
  console.log('video analysis action frame tests passed');
} finally {
  hook.deregister();
  fs.rmSync(root, { recursive: true, force: true });
}
