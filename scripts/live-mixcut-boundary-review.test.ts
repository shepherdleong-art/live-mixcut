import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 票 03：首尾局部复核与现场口令证据。
 *
 * 真实 SQLite、真实 ffmpeg 媒体；视觉模型是可控制替身，复核抽帧、提示词、解析、
 * 落库和进度都走生产代码。不调用任何真实收费模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-boundary-review-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
process.env.FINAL_EDIT_ALIGNMENT_MODEL = 'fixture-whisper';
const db = new Database(path.join(root, 'boundary-review.db'));
const US = 1_000_000;

try {
  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','边界复核');`);
  const { runFfmpeg, probeDurationSec } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, readFormulaMaterialProgress, organizeFormulaMaterialNotes, cancelFormulaMaterialAnalysis } =
    await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { formulaMaterialAnalysisGap, pickFormulaUsableRange, readFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { captureFormulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
  const {
    readVideoEffectiveBoundary, readVideoBoundaryReview, reviewVideoBoundaryWithVision, videoActionFrameStepUs,
    videoBoundaryReviewNeeded, videoBoundaryReviewWindows, videoEffectiveUsableRanges,
    VIDEO_ACTION_MAX_FRAMES, VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE, VIDEO_BOUNDARY_REVIEW_MAX_FRAMES,
    VIDEO_BOUNDARY_ANALYSIS_METHOD,
  } = await import('../lib/media-core/adapters/video-analysis.ts');
  type VideoBoundarySpeechContext = import('../lib/media-core/adapters/video-analysis.ts').VideoBoundarySpeechContext;
  type VideoEffectiveBoundary = import('../lib/media-core/adapters/video-analysis.ts').VideoEffectiveBoundary;
  type VideoFrameCoverage = import('../lib/media-core/adapters/video-analysis.ts').VideoFrameCoverage;
  type VideoContentAnalysis = import('../lib/media-core/adapters/video-analysis.ts').VideoContentAnalysis;
  type VideoContentModel = import('../lib/media-core/adapters/video-analysis.ts').VideoContentModel;

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  let colorSeed = 0x203040;
  async function video(name: string, seconds: number): Promise<{ assetId: string; file: string }> {
    colorSeed = (colorSeed + 0x111111) & 0xffffff;
    const file = path.join(root, `${name}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=25:d=${seconds}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return { assetId: await registerManagedCopy(db, 'p', { sourcePath: file }), file };
  }

  const batch = createBatchProduction(db, 'p', '复核批次', undefined, { planningMode: 'formula' });
  const stepUs = 250_000;
  const frames = Array.from({ length: 17 }, (_, index) => ({ index: index + 1, timeUs: index * stepUs }));

  /** 按全片抽帧规则生成这次实际观察的图片：网格 + 真实末帧。 */
  function fullFrames(durationUs: number, step = videoActionFrameStepUs(durationUs)) {
    const times: number[] = [];
    for (let timeUs = 0; timeUs < durationUs; timeUs += step) times.push(timeUs);
    const lastDecodable = durationUs - 40_000;
    if (!times.length || lastDecodable > times[times.length - 1]) times.push(lastDecodable);
    return times.map((timeUs, index) => ({ index: index + 1, timeUs }));
  }

  function coverageFor(observed: readonly { timeUs: number }[], step = stepUs,
    overrides: Partial<VideoFrameCoverage> = {}): VideoFrameCoverage {
    const firstFrameUs = observed[0]?.timeUs ?? 0;
    const lastFrameUs = observed[observed.length - 1]?.timeUs ?? 0;
    const gaps = observed.slice(1).map((frame, index) => frame.timeUs - observed[index].timeUs);
    return {
      frameCount: observed.length,
      firstFrameUs,
      lastFrameUs,
      frameTimesUs: observed.map(frame => frame.timeUs),
      firstDecodableUs: firstFrameUs,
      lastDecodableUs: lastFrameUs,
      coversFirst: true,
      coversLast: true,
      stepUs: step,
      maxGapUs: gaps.length ? Math.max(...gaps) : 0,
      problems: [],
      ...overrides,
    };
  }

  function analysisFor(rawEffectiveRange: unknown, overrides: {
    summary: string; durationUs?: number; action?: VideoContentAnalysis['action'];
    folders?: string[]; speech?: VideoContentAnalysis['speechObservation']; frameStepUs?: number | null;
    coverage?: VideoFrameCoverage;
  }): VideoContentAnalysis {
    const durationUs = overrides.durationUs ?? 4 * US;
    const frameStepUs = overrides.frameStepUs ?? videoActionFrameStepUs(durationUs);
    const observed = fullFrames(durationUs, frameStepUs);
    const coverage = overrides.coverage ?? coverageFor(observed, frameStepUs);
    const boundary = readVideoEffectiveBoundary(rawEffectiveRange, observed, durationUs, frameStepUs, coverage);
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
      durationUs,
      frameStepUs,
      frameCoverage: coverage,
      summary: overrides.summary,
      sellingPoints: [],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [],
      usableRanges: videoEffectiveUsableRanges(boundary),
      scenes: [{ startUs: 0, endUs: durationUs, description: overrides.summary, labels: [], qualityScore: 1 }],
      boundary,
      ...(overrides.action ? { action: overrides.action } : {}),
      folders: overrides.folders ?? [],
      ...(overrides.speech ? { speech: overrides.speech } : {}),
    };
  }

  const reviewCalls: Array<{
    label: string; images: Array<{ mimeType: string; imageBase64: string; label: string }>;
    userPrompt: string;
  }> = [];
  const analyzeCalls: string[] = [];

  function reviewRaw(kind: 'entire' | 'partial' | 'uncertain', extras: Record<string, unknown> = {}) {
    return {
      kind,
      startFrame: undefined, endFrame: undefined,
      startEvidence: [], endEvidence: [], startReason: '', endReason: '',
      reason: '复核判断', audioUsed: false, ...extras,
    };
  }

  function speechContext(
    cues: VideoBoundarySpeechContext['cues'],
    cleaned: Partial<NonNullable<VideoBoundarySpeechContext['cleaned']>> = {},
  ): VideoBoundarySpeechContext {
    return {
      cues,
      cleaned: {
        headCutEndUs: null, tailCutStartUs: null, removedHead: [], removedTail: [], ...cleaned,
      },
    };
  }

  /** 可控制视觉模型：analyze 直接给初判；reviewBoundary 走真实局部抽帧和解析。 */
  function modelFor(rawEffectiveRange: unknown, overrides: Parameters<typeof analysisFor>[1], review: {
    raw?: unknown; label?: string; beforeComplete?: () => Promise<void>; failWith?: Error;
  } = {}): VideoContentModel & { analyzeCalls: number; reviewCalls: number } {
    let analyzeCount = 0;
    let reviewCount = 0;
    const model: VideoContentModel & { analyzeCalls: number; reviewCalls: number } = {
      id: `boundary-review-${Math.random()}`, name: '边界复核视觉', model: 'boundary-review/1',
      get analyzeCalls() { return analyzeCount; },
      get reviewCalls() { return reviewCount; },
      analyze: async () => { analyzeCount += 1; analyzeCalls.push(overrides.summary); return analysisFor(rawEffectiveRange, overrides); },
      reviewBoundary: async input => {
        reviewCount += 1;
        if (review.beforeComplete) await review.beforeComplete();
        if (review.failWith) throw review.failWith;
        return reviewVideoBoundaryWithVision({
          ...input,
          frameStepUs: videoActionFrameStepUs(input.durationUs),
          provider: { id: `review-provider-${reviewCount}`, model: 'boundary-review/1' },
          complete: async call => {
            reviewCalls.push({ label: review.label ?? overrides.summary, images: call.images, userPrompt: call.userPrompt });
            return review.raw ?? reviewRaw('entire');
          },
        });
      },
    };
    return model;
  }

  async function analyze(bindingId: string, model: VideoContentModel) {
    const revision = readFormulaMaterialNotes(db, 'p', batch).revision;
    return organizeFormulaMaterialNotes(db, 'p', batch, { expectedRevision: revision, bindingIds: [bindingId] }, model);
  }

  function seedSpeech(assetId: string, contentFingerprint: string, durationUs: number,
    words: Array<{ text: string; startUs: number; endUs: number }>): void {
    const identity = captureFormulaSpeechService();
    saveFormulaSourceSpeechCache(db, 'p', {
      contentFingerprint, serviceIdentityJson: JSON.stringify(identity.identity),
      result: {
        algorithmVersion: 'formula-source-speech/1', executionReady: false,
        assetId, contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
        mediaDurationUs: durationUs, reviewStatus: 'pending', text: words.map(word => word.text).join(''),
        words, audioStreamIndex: 0, transcriptionIdentity: identity.identity, cleaned: null,
      },
    });
  }

  async function waitFor(condition: () => boolean, label: string, timeoutMs = 20_000): Promise<void> {
    const startedAt = Date.now();
    while (!condition()) {
      if (Date.now() - startedAt > timeoutMs) throw new Error(`等待超时：${label}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  let persistedReview: { bindingId: string; beforeStatus: string; afterStartUs: number; afterEndUs: number;
    audioUsed: boolean } | null = null;

  // 1) 局部复核窗口：只覆盖首尾，间隔不比全片初判更疏，总数不超过全片上限。
  {
    const windows = videoBoundaryReviewWindows(60 * US);
    const step60 = videoActionFrameStepUs(60 * US);
    assert.deepEqual(windows.head, { startUs: 0, endUs: 5 * US });
    assert.deepEqual(windows.tail, { startUs: 55 * US, endUs: 60 * US });
    assert.equal(windows.headFrames, Math.max(12, Math.ceil(5 * US / step60)));
    assert.equal(windows.tailFrames, Math.max(12, Math.ceil(5 * US / step60)));
    assert.ok(windows.headIntervalUs <= step60, '开头复核间隔不能比全片初判更疏');
    assert.ok(windows.tailIntervalUs <= step60, '结尾复核间隔不能比全片初判更疏');
    assert.ok(windows.totalFrames <= VIDEO_ACTION_MAX_FRAMES, '单次复核图片数不超过全片一次请求上限');
    // 短视频首尾加密到 0.1 秒一张，窗口不重叠；轻微晃动/回拉不能被放粗漏掉。
    const short = videoBoundaryReviewWindows(4 * US);
    assert.deepEqual(short.head, { startUs: 0, endUs: 2 * US });
    assert.deepEqual(short.tail, { startUs: 2 * US, endUs: 4 * US });
    assert.equal(short.headFrames, 20, '2 秒窗口按 0.1 秒间隔需要 20 张');
    assert.equal(short.headIntervalUs, 100_000);
    assert.ok(short.totalFrames <= VIDEO_ACTION_MAX_FRAMES, '短视频首尾合计不超过 50 张');
    const m12 = videoBoundaryReviewWindows(10_090_000, null, videoActionFrameStepUs(10_090_000));
    assert.deepEqual(m12.tail, { startUs: 7_690_000, endUs: 10_090_000 });
    assert.equal(m12.tailIntervalUs, 100_000, '10 秒素材尾部要加密到 0.1 秒一张');
    assert.equal(m12.tailFrames, 24, '2.4 秒窗口按 0.1 秒间隔抽 24 张');
    assert.ok(m12.totalFrames <= VIDEO_ACTION_MAX_FRAMES, '短视频首尾合计不超过 50 张');
    // 初判是合法部分区间时，窗口围绕初判起止，不再固定看文件首尾。
    const midPartial: VideoEffectiveBoundary = {
      status: 'partial', startUs: 6 * US, endUs: 14 * US,
      evidence: { startReason: '', endReason: '', startEvidence: [], endEvidence: [], usedAudioEvidence: false, reviewed: false },
      raw: null, corrections: [],
    };
    const mid = videoBoundaryReviewWindows(20 * US, midPartial);
    assert.deepEqual(mid.head, { startUs: 3_500_000, endUs: 8_500_000 }, '开头窗口围绕初判起点');
    assert.deepEqual(mid.tail, { startUs: 11_500_000, endUs: 16_500_000 }, '结尾窗口围绕初判终点');
    assert.ok(mid.headIntervalUs <= videoActionFrameStepUs(20 * US), '中段窗口间隔不大于全片初判');
    assert.ok(mid.tailIntervalUs <= videoActionFrameStepUs(20 * US));
    assert.ok(mid.totalFrames <= VIDEO_BOUNDARY_REVIEW_MAX_FRAMES, '局部窗口总数不超上限');
    assert.equal(mid.head.endUs <= mid.tail.startUs, true, '两个局部窗口不能重叠');
    // 初判整段时仍看文件首尾。
    const entirePartial = videoBoundaryReviewWindows(20 * US, { ...midPartial, status: 'model_entire', startUs: 0, endUs: 20 * US });
    assert.deepEqual(entirePartial.head, { startUs: 0, endUs: 5 * US });
    assert.deepEqual(entirePartial.tail, { startUs: 15 * US, endUs: 20 * US });
  }

  // 2) 触发条件：初判整段、首尾可疑、边界缺失/非法、抽帧过疏。
  {
    const entire = readVideoEffectiveBoundary({ kind: 'entire', reason: '全程正式' }, frames, 4 * US, stepUs,
      coverageFor(frames));
    assert.equal(videoBoundaryReviewNeeded({ boundary: entire, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '初判整段必须复核');
    const cleanPartial = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 5, endFrame: 13,
      startEvidence: ['产品完整入画'], endEvidence: ['正式表达完成'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: cleanPartial, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '普通部分区间不重复花钱');
    const normalSpeech = speechContext([
      { text: '好舒服', startUs: 3_400_000, endUs: 3_800_000, window: 'tail' },
    ]);
    assert.equal(videoBoundaryReviewNeeded({ boundary: cleanPartial, durationUs: 4 * US, frameStepUs: stepUs,
      speech: normalSpeech }), false, '正常台词不能触发复核');
    const commandSpeech = speechContext([
      { text: 'cut', startUs: 3_500_000, endUs: 3_700_000, window: 'tail' },
    ]);
    assert.equal(videoBoundaryReviewNeeded({ boundary: cleanPartial, durationUs: 4 * US, frameStepUs: stepUs,
      speech: commandSpeech }), true, '首尾出现口令要复核');
    assert.equal(videoBoundaryReviewNeeded({ boundary: cleanPartial, durationUs: 4 * US, frameStepUs: stepUs,
      speech: speechContext([], { removedHead: ['再来'], removedTail: ['好'] }) }), true,
    '清洗事实里的首尾口令也要复核');
    const occluded = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 5, endFrame: 13,
      startEvidence: ['门框遮挡结束'], endEvidence: ['正式内容结束'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: occluded, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '首尾有调整/遮挡迹象要复核');
    const tailClapper = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 2, endFrame: 13,
      startEvidence: ['构图已稳定'], endEvidence: ['演员松懈', '镜头撤离'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: tailClapper, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '首尾有口令/松懈/撤镜迹象要复核');
    const newSuspicious = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 2, endFrame: 13,
      startEvidence: ['镜头下移', '虚焦'], endEvidence: ['走出画面'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: newSuspicious, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '画面退出/遮挡/曝光等首尾可疑迹象要复核');
    const motionSuspicious = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 3, endFrame: 13,
      startEvidence: ['开头起手晃动'], endEvidence: ['收尾反向回拉开始'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: motionSuspicious, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '起手晃动和反向回拉的初判要复核');
    const roundTripPartial = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 3, endFrame: 13,
      startEvidence: ['构图稳定'], endEvidence: ['连贯正式往返运镜，未见退出'], reason: '',
    }, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: roundTripPartial, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '正式往返运镜不能被关键词机械触发裁切');
    const missing = readVideoEffectiveBoundary(undefined, frames, 4 * US, stepUs);
    assert.equal(videoBoundaryReviewNeeded({ boundary: missing, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '边界缺失或非法要复核');
    assert.equal(videoBoundaryReviewNeeded({ boundary: entire, durationUs: 4 * US, frameStepUs: stepUs }), true);
    const reviewed = { ...entire, status: 'reviewed_entire' as const,
      evidence: { ...entire.evidence, reviewed: true } };
    assert.equal(videoBoundaryReviewNeeded({ boundary: reviewed, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '已复核过的边界不再重复复核');
    const sparse = { ...cleanPartial };
    assert.equal(videoBoundaryReviewNeeded({ boundary: sparse, durationUs: 60 * US,
      frameStepUs: videoActionFrameStepUs(60 * US) }), true, '全片抽帧过疏要复核');
  }

  // 3) 真实媒体 + 可控模型：复核只发局部图片，带上绝对时间；确认整段。
  {
    const media = await video('review-entire', 4);
    const cacheDir = path.join(root, 'review-cache');
    const initial = readVideoEffectiveBoundary(
      { kind: 'entire', startEvidence: ['构图已就位'], endEvidence: ['表达完成'], reason: '全程正式展示' },
      frames, 4 * US, stepUs, coverageFor(frames));
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir, durationUs: 4 * US, boundary: initial, frameStepUs: stepUs,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async call => {
        reviewCalls.push({ label: 'direct', images: call.images, userPrompt: call.userPrompt });
        return reviewRaw('entire', { startEvidence: ['首帧已进入正式画面'], endEvidence: ['尾帧仍正式'] });
      },
    });
    const call = reviewCalls.at(-1)!;
    const windows = videoBoundaryReviewWindows(4 * US, null, stepUs);
    assert.equal(call.images.length, windows.headFrames + windows.tailFrames + 1,
      '首尾网格图加一张真实末帧，不再固定每边 12 张');
    assert(call.images.length <= VIDEO_ACTION_MAX_FRAMES);
    for (const [index, image] of call.images.entries()) {
      assert.match(image.label, /^图\d+（\d+\.\d{2} 秒，(开头|结尾)）$/);
      const position = Number(/^图(\d+)/.exec(image.label)![1]);
      assert.equal(position, index + 1);
      assert.equal(Buffer.from(image.imageBase64, 'base64').subarray(0, 2).toString('hex'), 'ffd8',
        '发送的是真实抽出的 JPEG');
    }
    assert.equal(reviewed.status, 'reviewed_entire');
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [0, 4 * US]);
    assert.equal(reviewed.evidence.reviewed, true);
    assert.equal(reviewed.evidence.usedAudioEvidence, false);
    assert.equal(reviewed.review?.status, 'reviewed');
    assert.equal(reviewed.review?.kind, 'entire');
    assert.equal(reviewed.review?.before.status, 'model_entire');
    assert.deepEqual([reviewed.review?.after?.startUs, reviewed.review?.after?.endUs], [0, 4 * US]);
    assert.equal(reviewed.review?.request?.images, call.images.length);
    assert.deepEqual(reviewed.review?.request?.headWindowUs, [0, 2 * US]);
    assert.deepEqual(reviewed.review?.request?.tailWindowUs, [2 * US, 4 * US]);
    assert.equal(reviewed.review?.request?.providerId, 'fixture');
    assert(reviewed.review?.request?.frameTimesUs.every(time => time >= 0 && time <= 4 * US));
    // 实际抽出的图片时间必须覆盖真实首尾，不能拿窗口起止冒充已观察画面。
    assert.equal(reviewed.review?.request?.frameTimesUs[0], 0);
    assert(reviewed.review?.request?.frameTimesUs.at(-1)! >= 3_900_000, '复核请求必须包含真实末帧');
    for (let index = 1; index < (reviewed.review?.request?.frameTimesUs.length ?? 0); index += 1) {
      assert(reviewed.review!.request!.frameTimesUs[index] > reviewed.review!.request!.frameTimesUs[index - 1],
        '复核图片时间必须递增');
    }
    assert(reviewed.review?.request?.coverage, '复核记录必须保存端点覆盖事实');
    assert.equal(reviewed.review?.request?.coverage?.coversFirst, true);
    assert.equal(reviewed.review?.request?.coverage?.coversLast, true);
    assert.equal(reviewed.review?.request?.coverage?.frameCount, call.images.length);
    assert.deepEqual(reviewed.review?.request?.coverage?.frameTimesUs, reviewed.review?.request?.frameTimesUs,
      '端点覆盖记录和实际请求使用同一组图片时间');
    assert.equal(reviewed.review?.request?.coverage?.lastFrameUs! >= 3_900_000, true);
    assert.deepEqual(reviewed.review?.request?.coverage?.problems, []);
    // 票 03：复核提示词必须带运动边界口径，静态证据不足时要明确 uncertain。
    assert.match(call.userPrompt, /主体可见/, '开头不能只看主体是否可见');
    assert.match(call.userPrompt, /非预期晃动/, '复核要判断起手晃动是否稳定');
    assert.match(call.userPrompt, /起手晃动|找构图/, '轻微起手晃动和找构图不算正片');
    assert.match(call.userPrompt, /推近|横移/, '正常有意运镜不能被误裁');
    assert.match(call.userPrompt, /收手式反向|反向回拉/, '收尾反向回拉会结束正片');
    assert.match(call.userPrompt, /撤镜/, '撤镜是结束证据');
    assert.match(call.userPrompt, /同一场景或产品/, '同一场景/产品可见只是连续性证据');
    assert.match(call.userPrompt, /正式往返/, '正式往返运镜可以保留');
    assert.match(call.userPrompt, /uncertain/, '静态证据不足要返回 uncertain');
  }

  // 4) 复核收紧：合法部分区间不扩大；初判整段可收紧成 reviewed_partial。
  {
    const media = await video('review-tighten', 4);
    const cacheDir = path.join(root, 'tighten-cache');
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '看起来全程正式' }, frames, 4 * US, stepUs,
      coverageFor(frames));
    const windows = videoBoundaryReviewWindows(4 * US, null, stepUs);
    const interval = windows.headIntervalUs;
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir, durationUs: 4 * US, boundary: initial, frameStepUs: stepUs,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('partial', {
        startFrame: 3, endFrame: windows.headFrames + 7,
        startEvidence: ['门框遮挡结束', '正式构图建立'], endEvidence: ['演员松懈', '镜头开始撤离'],
        startReason: '前两张仍在找构图', endReason: '正式内容已退出',
      }),
    });
    assert.equal(reviewed.status, 'reviewed_partial', JSON.stringify(reviewed.corrections));
    const expectedStart = windows.head.startUs + 2 * interval;
    // 结尾第 7 张和下一张的中点；终点不能越过下一张已观察帧。
    const expectedEnd = Math.round((windows.tail.startUs + 6 * interval + windows.tail.startUs + 7 * interval) / 2);
    assert.equal(expectedEnd, 2_650_000);
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [expectedStart, expectedEnd],
      '复核帧号换算回绝对时间，终点取最后一帧和下一帧的中点');
    assert.equal(reviewed.evidence.reviewed, true);
    assert.deepEqual(reviewed.evidence.endEvidence, ['演员松懈', '镜头开始撤离']);
    assert.equal(reviewed.review?.before.status, 'model_entire');
    assert.deepEqual([reviewed.review?.after?.startUs, reviewed.review?.after?.endUs], [expectedStart, expectedEnd]);
    assert.equal(reviewed.review?.request?.coverage?.coversLast, true, '复核记录保留真实首尾覆盖');

    // 合法部分区间只允许收紧，不会被复核无依据扩成整段。
    const partialInitial = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式'], endEvidence: ['结束'], reason: '',
    }, frames, 4 * US, stepUs);
    const notExpanded = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'tighten-cache-2'), durationUs: 4 * US, boundary: partialInitial,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('entire'),
    });
    assert.equal(notExpanded.status, 'reviewed_partial', JSON.stringify(notExpanded.corrections));
    assert.deepEqual([notExpanded.startUs, notExpanded.endUs], [partialInitial.startUs, partialInitial.endUs],
      '复核倾向整段也不能扩大合法部分区间');
    assert.equal(notExpanded.review?.kind, 'entire');
  }

  // 4b) 初判合法部分区间：复核窗口围绕初判起止，而不是文件首尾。
  {
    const media = await video('review-mid-partial', 20);
    const initial: VideoEffectiveBoundary = {
      status: 'partial', startUs: 6 * US, endUs: 14 * US,
      evidence: { startReason: '正式内容开始', endReason: '正式内容结束', startEvidence: ['正式构图'], endEvidence: ['表达完成'], usedAudioEvidence: false, reviewed: false },
      raw: { kind: 'partial' }, corrections: [],
    };
    let capturedPrompt = '';
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'mid-partial-cache'), durationUs: 20 * US, boundary: initial,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async call => {
        capturedPrompt = call.userPrompt;
        reviewCalls.push({ label: 'mid-partial', images: call.images, userPrompt: call.userPrompt });
        return reviewRaw('entire');
      },
    });
    assert.deepEqual(reviewed.review?.request?.headWindowUs, [3_500_000, 8_500_000],
      '中段部分区间的复核开头窗口必须覆盖初判起点');
    assert.deepEqual(reviewed.review?.request?.tailWindowUs, [11_500_000, 16_500_000],
      '中段部分区间的复核结尾窗口必须覆盖初判终点');
    assert.match(capturedPrompt, /围绕初判起点/, '提示词要说明窗口围绕初判起止');
    assert.equal(reviewed.status, 'reviewed_partial', JSON.stringify(reviewed.corrections));
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [6 * US, 14 * US], '复核整段倾向不能扩大合法部分区间');
    const call = reviewCalls.at(-1)!;
    for (const image of call.images) {
      const match = /^图(\d+)（(\d+\.\d{2}) 秒，(开头|结尾)）$/.exec(image.label)!;
      const timeUs = Math.round(Number(match[2]) * US);
      // fps 网格从 0 秒对齐，第一张可能早于窗口不到一个间隔；仍是真实相邻画面。
      if (match[3] === '开头') assert.ok(timeUs >= 3_500_000 - reviewed.review!.request!.coverage!.stepUs - 1_000
        && timeUs <= 8_500_000, `开头图不应离开初判起点窗口：${image.label}`);
      else assert.ok(timeUs >= 11_500_000
        && timeUs <= 16_500_000 + reviewed.review!.request!.coverage!.stepUs + 1_000,
        `结尾图不应离开初判终点窗口：${image.label}`);
    }
  }

  // 4c) 票 03：开头起手晃动后稳定、尾部反向回拉收紧、正式往返保留、静态证据不足不确定。
  {
    const media = await video('review-motion-boundary', 4);
    const initial = readVideoEffectiveBoundary(
      { kind: 'entire', startEvidence: ['看起来全程正式'], endEvidence: ['看起来全程正式'], reason: '初看整段' },
      frames, 4 * US, stepUs, coverageFor(frames));
    const motionWindows = videoBoundaryReviewWindows(4 * US, null, stepUs);
    const motionReviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'motion-cache'), durationUs: 4 * US, boundary: initial,
      frameStepUs: stepUs, provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('partial', {
        startFrame: 11, endFrame: motionWindows.headFrames + 10,
        startEvidence: ['前 1 秒有轻微但可感知的起手晃动', '晃动稳定、构图就位后正片开始'],
        endEvidence: ['收尾出现收手式反向回拉', '终点落在回拉开始之前'],
        startReason: '开头起手晃动稳定后开始', endReason: '收尾反向回拉开始前结束',
      }),
    });
    assert.equal(motionReviewed.status, 'reviewed_partial');
    assert.equal(motionReviewed.startUs, US, '开头晃动稳定后才进入正片');
    assert.ok(motionReviewed.endUs! < 4 * US, '终点落在反向回拉开始前，不保留到文件结尾');
    assert.match(motionReviewed.evidence.startReason, /晃动稳定/);
    assert.match(motionReviewed.evidence.endReason, /回拉/);
    assert.deepEqual(motionReviewed.evidence.startEvidence,
      ['前 1 秒有轻微但可感知的起手晃动', '晃动稳定、构图就位后正片开始']);
    assert.deepEqual(motionReviewed.evidence.endEvidence,
      ['收尾出现收手式反向回拉', '终点落在回拉开始之前']);
    assert.equal(motionReviewed.review?.request?.coverage?.coversFirst, true);
    assert.equal(motionReviewed.review?.request?.coverage?.coversLast, true);

    // 连贯正式往返运镜不是废片：复核仍可确认整段，不能机械裁掉所有方向变化。
    const roundTrip = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'round-trip-cache'), durationUs: 4 * US, boundary: initial,
      frameStepUs: stepUs, provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('entire', {
        startEvidence: ['首帧构图稳定，正式运镜已建立'],
        endEvidence: ['连贯正式往返运镜持续到末帧，未见收手或撤镜'],
        startReason: '开场稳定', endReason: '正式往返运镜仍在进行',
      }),
    });
    assert.equal(roundTrip.status, 'reviewed_entire');
    assert.deepEqual([roundTrip.startUs, roundTrip.endUs], [0, 4 * US], '正式往返运镜不被机械裁切');
    assert.match(roundTrip.evidence.endEvidence.join(' '), /正式往返/);

    // 静态图无法判断轻微晃动时明确 uncertain，不能声称稳定或整段正式。
    const uncertain = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'motion-uncertain-cache'), durationUs: 4 * US, boundary: initial,
      frameStepUs: stepUs, provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('uncertain', { reason: '静态图分辨不出开头轻微晃动是否已经稳定' }),
    });
    assert.equal(uncertain.status, 'incomplete');
    assert.equal(uncertain.review?.status, 'uncertain');
    assert.match(uncertain.review?.reason ?? '', /静态图/);
    assert.equal(uncertain.evidence.reviewed, false);
    assert.deepEqual(videoEffectiveUsableRanges(uncertain), [], '证据不足不产生整段兜底');
  }

  // 5) 复核无法确定：记为 incomplete，不能兜底整段。
  {
    const media = await video('review-uncertain', 4);
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '初看全程正式' }, frames, 4 * US, stepUs,
      coverageFor(frames));
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'uncertain-cache'), durationUs: 4 * US, boundary: initial, frameStepUs: stepUs,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('uncertain', { reason: '首尾画面看不清' }),
    });
    assert.equal(reviewed.status, 'incomplete');
    assert.equal(reviewed.startUs, null);
    assert.equal(reviewed.endUs, null);
    assert.equal(reviewed.review?.status, 'uncertain');
    assert.equal(reviewed.evidence.reviewed, false);
    assert.deepEqual(videoEffectiveUsableRanges(reviewed), [], '复核无法确定绝不兜底整段');
    assert.equal(initial.status, 'model_entire', '复核不修改调用方传入的初判对象');
  }

  // 6) 口令上下文只包含首尾窗口内的词；正常「好舒服」不会由程序单关键词裁切。
  {
    const media = await video('review-speech', 12);
    const observed = fullFrames(12 * US);
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '全程正式' }, observed, 12 * US, stepUs,
      coverageFor(observed));
    const windows = videoBoundaryReviewWindows(12 * US, null, stepUs);
    const speech: VideoBoundarySpeechContext = {
      cues: [
        { text: '好舒服', startUs: 11_400_000, endUs: 11_800_000, window: 'tail' },
      ],
      cleaned: { headCutEndUs: null, tailCutStartUs: null, removedHead: [], removedTail: [] },
    };
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'speech-cache'), durationUs: 12 * US, boundary: initial,
      speech, frameStepUs: stepUs, provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async call => {
        reviewCalls.push({ label: 'speech', images: call.images, userPrompt: call.userPrompt });
        return reviewRaw('entire', { audioUsed: true });
      },
    });
    const call = reviewCalls.at(-1)!;
    assert(call.userPrompt.includes('好舒服'), '首尾窗口内的词要作为复核上下文');
    assert(call.userPrompt.includes('11.40'), '词的时间要交给模型');
    assert(call.userPrompt.includes('11.80'));
    assert(call.userPrompt.includes('画面'), '口令必须和画面退出正片状态一起判断');
    assert(!call.userPrompt.includes('中间台词'), '不在首尾窗口的词不发送');
    assert.equal(reviewed.status, 'reviewed_entire');
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [0, 12 * US], '正常「好舒服」不裁切');
    assert.equal(reviewed.evidence.usedAudioEvidence, true);
    assert.equal(reviewed.review?.audio.used, true);
    assert.equal(reviewed.review?.audio.cueCount, 1);
    assert.equal(reviewed.review?.request?.headWindowUs[1], windows.head.endUs);
    // 只有模型明确 audioUsed=true 才记为使用声音证据；缺失/非 true 一律 false。
    const directFrames = [
      { index: 1, timeUs: 0, edge: 'head' as const },
      { index: 2, timeUs: 12 * US, edge: 'tail' as const },
    ];
    const directCoverage = coverageFor(directFrames, stepUs);
    const missingAudioFlag = readVideoBoundaryReview({ kind: 'entire' }, {
      frames: directFrames, windows, durationUs: 12 * US, initial, speech, coverage: directCoverage,
    });
    assert.equal(missingAudioFlag.evidence.usedAudioEvidence, false,
      '模型没有明确返回 audioUsed=true 时不能记为使用声音证据');
    const explicitAudioFlag = readVideoBoundaryReview({ kind: 'entire', audioUsed: true }, {
      frames: directFrames, windows, durationUs: 12 * US, initial, speech, coverage: directCoverage,
    });
    assert.equal(explicitAudioFlag.evidence.usedAudioEvidence, true, '模型明确 audioUsed=true 才记为声音证据');
  }

  // 7) 同一次「分析素材」内自动复核：确认整段 → reviewed_entire，进度分阶段。
  {
    const media = await video('run-entire', 4);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/M21_复核确认整段.mp4' });
    const model = modelFor(
      { kind: 'entire', startEvidence: ['构图已就位'], endEvidence: ['表达完成'], reason: '全程正式' },
      { summary: '复核确认整段', durationUs: 4 * US });
    const notes = await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(item.analysis?.boundary?.status, 'reviewed_entire');
    assert.deepEqual([item.usableInUs, item.usableOutUs], [0, 4 * US]);
    assert.equal(item.analysis?.boundary?.evidence.reviewed, true);
    assert.equal(item.analysis?.boundary?.review?.status, 'reviewed');
    assert.equal(item.analysis?.boundary?.review?.before.status, 'model_entire');
    assert.deepEqual([item.analysis?.boundary?.review?.after?.startUs, item.analysis?.boundary?.review?.after?.endUs], [0, 4 * US]);
    assert.equal(item.analysis?.boundary?.review?.audio.used, false);
    const runWindows = videoBoundaryReviewWindows(4 * US, null, stepUs);
    assert.equal(item.analysis?.boundary?.review?.request?.images, runWindows.headFrames + runWindows.tailFrames + 1);
    assert.equal(item.analysis?.frameCoverage?.coversFirst, true, '分析记录保存全片首帧覆盖');
    assert.equal(item.analysis?.frameCoverage?.coversLast, true, '分析记录保存全片末帧覆盖');
    assert.equal(item.analysis?.boundary?.review?.request?.coverage?.coversLast, true);
    assert.equal(model.analyzeCalls, 1);
    assert.equal(model.reviewCalls, 1);
    assert.deepEqual(notes.run?.progress.video, { total: 1, done: 1, failed: 0 });
    assert.deepEqual(notes.run?.progress.review, { total: 1, done: 1, failed: 0 });
    assert.equal(notes.run?.state, 'completed');
    assert.deepEqual(notes.run?.errors, []);
    // 无音轨：视觉边界照常完成，声音证据明确为 false。
    assert.equal(notes.items.find(candidate => candidate.bindingId === binding.id)?.speech?.status, 'no_audio_stream');
    assert.equal(item.analysis?.boundary?.evidence.usedAudioEvidence, false);
    // 再次显式分析只补缺口：已复核的不再调用模型。
    const repeat = await analyze(binding.id, model);
    assert.equal(model.analyzeCalls, 1, '已完成的画面不重复分析');
    assert.equal(model.reviewCalls, 1, '已复核的边界不重复复核');
    assert.equal(repeat.run?.progress.video.total, 0);
    assert.equal(repeat.run?.progress.review.total, 0);
  }

  // 8) 初判整段 + 复核收紧 → reviewed_partial；排时间消费收紧后的边界。
  {
    const media = await video('run-tighten', 4);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/G22_复核收紧.mp4' });
    const model = modelFor(
      { kind: 'entire', startEvidence: ['看起来全程正式'], endEvidence: ['看起来全程正式'], reason: '粗看整段' },
      { summary: '复核收紧起点终点', durationUs: 4 * US }, {
        raw: reviewRaw('partial', {
          startFrame: 3, endFrame: videoBoundaryReviewWindows(4 * US, null, stepUs).headFrames + 7,
          startEvidence: ['门框遮挡结束', '正式构图建立'],
          endEvidence: ['演员松懈', '撤镜'], startReason: '前段还在找构图', endReason: '正式内容已退出',
        }),
      });
    await analyze(binding.id, model);
    const windows = videoBoundaryReviewWindows(4 * US, null, stepUs);
    const interval = windows.headIntervalUs;
    const expectedStart = windows.head.startUs + 2 * interval;
    // 结尾第 7 张和下一张的中点；终点不能越过下一张已观察帧。
    const expectedEnd = Math.round((windows.tail.startUs + 6 * interval + windows.tail.startUs + 7 * interval) / 2);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(item.analysis?.boundary?.status, 'reviewed_partial');
    assert.deepEqual([item.usableInUs, item.usableOutUs], [expectedStart, expectedEnd]);
    assert.equal(item.analysis?.boundary?.review?.before.status, 'model_entire');
    assert.deepEqual([item.analysis?.boundary?.review?.after?.startUs, item.analysis?.boundary?.review?.after?.endUs],
      [expectedStart, expectedEnd]);
    assert.deepEqual(pickFormulaUsableRange(readFormulaMaterialAnalysis(db, 'p', binding.contentFingerprint)!.analysis),
      { inUs: expectedStart, outUs: expectedEnd });
    assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G22']).missingSources, 0);

    // 生成快照和排时间读取收紧后的边界。
    const snapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
    const request = { input: { materialSnapshot: snapshot } } as never;
    const selection = { slots: [{ slotId: 'slot-1', logicalCode: 'G22', assetId: media.assetId }] } as never;
    const materials = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map());
    const file = materials.find(material => material.logicalCode === 'G22')!.files[0]!;
    assert.deepEqual([file.usableInUs, file.usableOutUs], [expectedStart, expectedEnd], '排时间使用收紧后的边界');
    const plan = assignFormulaVoice({
      script: { scriptNumber: '1', copyIndex: 1, lines: ['这一行读两秒。'], codes: ['G22'] },
      materials, judgment: null, voiceMode: 'mixed',
    });
    const timeline = arrangeFormulaTime({
      plan, materials, judgment: null, scriptNumber: '1', copyIndex: 1,
      narrations: [{ lineIndex: 0, text: '这一行读两秒。', durationUs: 2 * US, words: [] }],
    });
    const clip = timeline.clips.find(candidate => candidate.assetId === media.assetId)!;
    // 排时间按 25fps 帧网格取整；起点允许半个输出帧的取整误差，但必须已经用上收紧后的边界。
    assert.ok(clip.sourceInUs >= expectedStart - 20_000, `镜头开头不能越过收紧后的起点，实际 ${clip.sourceInUs}`);
    assert.ok(clip.sourceOutUs <= expectedEnd, `镜头结尾不能越过收紧后的终点，实际 ${clip.sourceOutUs}`);
    persistedReview = { bindingId: binding.id, beforeStatus: 'model_entire',
      afterStartUs: expectedStart, afterEndUs: expectedEnd, audioUsed: false };
  }

  // 9) 长素材/抽帧过疏进入复核：只请求首尾局部图片，记录数量和时间范围，不超上限。
  {
    const media = await video('run-sparse', 30);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/G23_长素材稀疏.mp4' });
    const model = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '粗看整段' },
      { summary: '长素材整段', durationUs: 30 * US, frameStepUs: videoActionFrameStepUs(30 * US) });
    await analyze(binding.id, model);
    const call = reviewCalls.at(-1)!;
    assert.equal(call.label, '长素材整段');
    const windows = videoBoundaryReviewWindows(30 * US, null, videoActionFrameStepUs(30 * US));
    assert.equal(call.images.length, windows.headFrames + windows.tailFrames + 1,
      '长素材按全片抽帧间隔看首尾，并补一张真实末帧');
    assert.ok(call.images.length <= VIDEO_ACTION_MAX_FRAMES, '单次请求不超过全片图片上限');
    for (const image of call.images) {
      const match = /^图(\d+)（(\d+\.\d{2}) 秒，(开头|结尾)）$/.exec(image.label)!;
      const timeUs = Math.round(Number(match[2]) * US);
      if (match[3] === '开头') assert.ok(timeUs <= windows.head.endUs, `开头图不应越过窗口：${image.label}`);
      else assert.ok(timeUs >= windows.tail.startUs && timeUs <= windows.tail.endUs, `结尾图不应越过窗口：${image.label}`);
    }
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(item.analysis?.boundary?.status, 'reviewed_entire');
    assert.equal(item.analysis?.boundary?.review?.request?.images, call.images.length);
    assert.deepEqual(item.analysis?.boundary?.review?.request?.headWindowUs, [0, 5 * US]);
    assert.deepEqual(item.analysis?.boundary?.review?.request?.tailWindowUs, [25 * US, 30 * US]);
    assert(item.analysis?.boundary?.review?.request?.frameTimesUs.every(time =>
      time <= windows.head.endUs || time >= windows.tail.startUs), '复核请求只含首尾局部帧');
    assert(item.analysis?.boundary?.review?.request?.frameTimesUs.at(-1)! >= 29_900_000,
      '长素材复核也要看到真实末帧，而不是只到 29.4 秒');
    assert.equal(model.analyzeCalls, 1);
    assert.equal(model.reviewCalls, 1);
  }

  // 10) 结尾 cut/好 + 松懈/撤镜 → 终点不越界；正常「好舒服」且画面仍在正片 → 不裁。
  {
    const cutMedia = await video('run-cue-cut', 12);
    const cutBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: cutMedia.assetId, sourcePath: '素材/G24_结尾口令撤镜.mp4' });
    seedSpeech(cutMedia.assetId, cutBinding.contentFingerprint, 12 * US, [
      { text: '中间台词', startUs: 6_000_000, endUs: 6_400_000 },
      { text: 'cut', startUs: 10_900_000, endUs: 11_100_000 },
      { text: '好', startUs: 11_300_000, endUs: 11_500_000 },
    ]);
    const cutWindows = videoBoundaryReviewWindows(12 * US, null, stepUs);
    const cutModel = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '结尾口令撤镜', durationUs: 12 * US }, {
        raw: reviewRaw('partial', {
          startFrame: 1, endFrame: cutWindows.headFrames + 17,
          startEvidence: ['开头即正式内容'], endEvidence: ['演员松懈', '撤镜'],
          startReason: '首帧已进入正式画面', endReason: '口令伴随撤镜，正式内容退出', audioUsed: true,
        }),
      });
    await analyze(cutBinding.id, cutModel);
    const cutCall = reviewCalls.at(-1)!;
    assert.ok(cutCall.userPrompt.includes('「cut」'), '结尾窗口内的口令词要作为复核上下文');
    assert.ok(cutCall.userPrompt.includes('「好」'));
    assert.ok(!cutCall.userPrompt.includes('中间台词'), '首尾窗口外的正常台词不发送');
    assert.ok(cutCall.userPrompt.includes('退出正片'), '提示词要求口令与画面退出正片状态相符');
    const windows = videoBoundaryReviewWindows(12 * US, null, stepUs);
    // 结尾第 17 张和下一张的中点；终点取中点，不能写到 12 秒。
    const expectedEnd = Math.round((windows.tail.startUs + 16 * windows.tailIntervalUs
      + windows.tail.startUs + 17 * windows.tailIntervalUs) / 2);
    const cutItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === cutMedia.assetId)!;
    assert.equal(cutItem.analysis?.boundary?.status, 'reviewed_partial');
    assert.ok(cutItem.usableOutUs! < 12 * US, '终点不越过正片结束到文件结尾');
    assert.equal(cutItem.usableOutUs, expectedEnd);
    assert.equal(cutItem.analysis?.boundary?.evidence.usedAudioEvidence, true);
    assert.equal(cutItem.analysis?.boundary?.review?.audio.cueCount, 2);
    assert.deepEqual(cutItem.analysis?.boundary?.review?.evidence.endEvidence, ['演员松懈', '撤镜']);
    assert.ok(cutItem.analysis?.boundary?.review?.evidence.endReason.includes('正式内容退出'));

    const fineMedia = await video('run-cue-fine', 12);
    const fineBinding = registerFormulaAssetBinding(db, 'p', batch, { assetId: fineMedia.assetId, sourcePath: '素材/G25_正常好舒服.mp4' });
    seedSpeech(fineMedia.assetId, fineBinding.contentFingerprint, 12 * US, [
      { text: '好舒服', startUs: 11_400_000, endUs: 11_800_000 },
    ]);
    const fineModel = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '正常好舒服', durationUs: 12 * US }, { raw: reviewRaw('entire', { audioUsed: true }) });
    await analyze(fineBinding.id, fineModel);
    const fineItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === fineMedia.assetId)!;
    assert.equal(fineItem.analysis?.boundary?.status, 'reviewed_entire');
    assert.deepEqual([fineItem.usableInUs, fineItem.usableOutUs], [0, 12 * US], '正常「好舒服」且画面仍在正片时不裁切');
    assert.equal(fineItem.analysis?.boundary?.evidence.usedAudioEvidence, true);
    assert.match(reviewCalls.at(-1)!.userPrompt, /好舒服/);
  }

  // 11) 未配置 ASR：视觉边界照常完成，明确 marked usedAudioEvidence=false。
  {
    const media = await video('run-no-asr', 4);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/M26_未配置原声.mp4' });
    const savedEnv = {
      base: process.env.FINAL_EDIT_ALIGNMENT_BASE_URL, key: process.env.FINAL_EDIT_ALIGNMENT_API_KEY,
      model: process.env.FINAL_EDIT_ALIGNMENT_MODEL, volc: process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY,
    };
    delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
    delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
    delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
    delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
    try {
      const model = modelFor(
        { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
        { summary: '未配置原声', durationUs: 4 * US });
      const notes = await analyze(binding.id, model);
      const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
      assert.equal(notes.speechService.configured, false);
      assert.equal(item.analysis?.boundary?.status, 'reviewed_entire', '无 ASR 时视觉边界照常完成');
      assert.equal(item.analysis?.boundary?.evidence.usedAudioEvidence, false);
      assert.equal(item.analysis?.boundary?.review?.audio.used, false);
      assert.equal(item.analysis?.boundary?.review?.audio.cueCount, 0, '不虚构口令');
      assert.equal(notes.run?.progress.speech.unconfigured, 1);
      assert.equal(notes.run?.progress.review.done, 1);
    } finally {
      if (savedEnv.base !== undefined) process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = savedEnv.base;
      if (savedEnv.key !== undefined) process.env.FINAL_EDIT_ALIGNMENT_API_KEY = savedEnv.key;
      if (savedEnv.model !== undefined) process.env.FINAL_EDIT_ALIGNMENT_MODEL = savedEnv.model;
      if (savedEnv.volc !== undefined) process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = savedEnv.volc;
    }
  }

  // 12) 复核失败：只记这一条，不删已成功的说明/用途/原声/初步边界；重试只补复核缺口。
  {
    const media = await video('run-review-fail', 4);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/M27_复核失败重试.mp4' });
    const failModel = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '复核失败但初步资料保留', durationUs: 4 * US }, { failWith: new Error('复核服务暂时不可用') });
    const failedNotes = await analyze(binding.id, failModel);
    const failedItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(failedItem.analysis?.boundary?.status, 'model_entire', '复核失败保留初步边界');
    assert.equal(failedItem.analysis?.boundary?.evidence.reviewed, false);
    assert.equal(failedItem.analysis?.boundary?.review?.status, 'failed');
    assert.match(failedItem.analysis?.boundary?.review?.message ?? '', /复核服务暂时不可用/);
    assert.equal(failedItem.description, '复核失败但初步资料保留', '画面说明保留');
    const failedDetail = failedNotes.items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(failedDetail.profile?.content.description, '复核失败但初步资料保留');
    assert.equal(failedDetail.speech?.status, 'no_audio_stream', '原声资料保留');
    assert(failedNotes.run?.errors.some(error => error.stage === 'review' && /复核服务暂时不可用/.test(error.message)),
      '复核失败只记这一条');
    assert.equal(failedNotes.run?.progress.review.failed, 1);
    assert.equal(failedNotes.run?.state, 'failed');
    assert.deepEqual(failedItem.folders, [], '用途资料保留');

    // 重试：不重新看全片，只补复核。
    const retryModel = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '不应重新分析', durationUs: 4 * US }, { raw: reviewRaw('entire') });
    const retried = await analyze(binding.id, retryModel);
    const retriedItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(retriedItem.analysis?.boundary?.status, 'reviewed_entire');
    assert.equal(retriedItem.analysis?.boundary?.review?.status, 'reviewed');
    assert.equal(retryModel.analyzeCalls, 0, '初判已成功，重试不重复看全片');
    assert.equal(retryModel.reviewCalls, 1);
    assert.equal(retried.run?.progress.video.total, 0);
    assert.equal(retried.run?.progress.review.total, 1);
    assert.equal(retried.run?.progress.review.done, 1);
    assert.equal(retried.run?.state, 'completed');
  }

  // 13) 停止/迟到：复核结果只在该运行仍有效时落库；已成功资料保留。
  {
    const media = await video('run-review-stop', 4);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: media.assetId, sourcePath: '素材/M28_复核停止迟到.mp4' });
    let releaseReview!: () => void;
    const gate = new Promise<void>(resolve => { releaseReview = resolve; });
    let reviewStarted = false;
    const model = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '复核停止迟到', durationUs: 4 * US },
      { beforeComplete: async () => { reviewStarted = true; await gate; } });
    const revision = readFormulaMaterialNotes(db, 'p', batch).revision;
    const runPromise = organizeFormulaMaterialNotes(db, 'p', batch,
      { expectedRevision: revision, bindingIds: [binding.id] }, model);
    await waitFor(() => reviewStarted, '首尾复核开始');
    const progress = readFormulaMaterialProgress(db, 'p', batch);
    assert.equal(progress.run?.state, 'running');
    const cancelRevision = readFormulaMaterialNotes(db, 'p', batch).revision;
    const cancelled = cancelFormulaMaterialAnalysis(db, 'p', batch,
      { expectedRevision: cancelRevision, runId: progress.run!.id });
    assert.equal(cancelled.run?.state, 'cancelled');
    releaseReview();
    await runPromise;

    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(item.analysis?.boundary?.status, 'model_entire', '停止后迟到响应不落库成已复核');
    assert.equal(item.analysis?.boundary?.evidence.reviewed, false);
    assert.notEqual(item.analysis?.boundary?.review?.status, 'reviewed');
    const notes = readFormulaMaterialNotes(db, 'p', batch);
    const detail = notes.items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(notes.run?.state, 'cancelled');
    assert.equal(detail.profile?.content.description, '复核停止迟到', '已成功的画面说明保留');
    assert.equal(detail.speech?.status, 'no_audio_stream', '已成功的原声结论保留');
  }

  // 14) 重启回读：复核前后边界、依据和声音证据都在 analysisJson 里。
  {
    assert(persistedReview, '前面应已有复核结果');
    const restartDb = new Database(path.join(root, 'boundary-review.db'));
    try {
      const notes = readFormulaMaterialNotes(restartDb, 'p', batch);
      const item = notes.items.find(candidate => candidate.bindingId === persistedReview!.bindingId)!;
      const boundary = item.analysis?.boundary;
      assert.equal(boundary?.status, 'reviewed_partial');
      assert.equal(boundary?.review?.before.status, persistedReview!.beforeStatus);
      assert.deepEqual([boundary?.review?.after?.startUs, boundary?.review?.after?.endUs],
        [persistedReview!.afterStartUs, persistedReview!.afterEndUs]);
      assert.equal(boundary?.review?.audio.used, persistedReview!.audioUsed);
      assert.equal(boundary?.evidence.reviewed, true);
      assert.deepEqual(boundary?.review?.evidence.endEvidence, ['演员松懈', '撤镜']);
      assert.equal(boundary?.review?.request?.images, 41, '短视频首尾各 20 张 + 真实末帧');
      assert.equal(boundary?.review?.request?.coverage?.coversFirst, true, '重启后仍能追溯复核首帧覆盖');
      assert.equal(boundary?.review?.request?.coverage?.coversLast, true, '重启后仍能追溯复核末帧覆盖');
      assert.deepEqual([item.analysis?.usableInUs, item.analysis?.usableOutUs],
        [persistedReview!.afterStartUs, persistedReview!.afterEndUs]);
    } finally { restartDb.close(); }
  }

  // 15) M12 类：10 秒素材尾部必须看到真实结尾；端点缺失不能输出整段，部分区间不能扩到 durationUs。
  {
    const media = await video('m12-tail-evidence', 10.09);
    const durationUs = Math.round(await probeDurationSec(media.file) * US);
    const reviewStepUs = videoActionFrameStepUs(durationUs);
    const windows = videoBoundaryReviewWindows(durationUs, null, reviewStepUs);
    const observed = fullFrames(durationUs, reviewStepUs);
    const initial = readVideoEffectiveBoundary(
      { kind: 'entire', startEvidence: ['构图已就位'], endEvidence: ['表达完成'], reason: '初看整段' },
      observed, durationUs, reviewStepUs, coverageFor(observed, reviewStepUs));
    assert.equal(initial.status, 'model_entire');
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'm12-cache'), durationUs, boundary: initial,
      frameStepUs: reviewStepUs,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async call => {
        reviewCalls.push({ label: 'm12', images: call.images, userPrompt: call.userPrompt });
        return reviewRaw('entire', { startEvidence: ['首帧已进入正式画面'], endEvidence: ['末帧仍正式'] });
      },
    });
    const request = reviewed.review!.request!;
    const tailTimes = request.frameTimesUs.filter(time => time >= windows.tail.startUs);
    assert(tailTimes.length >= 24, '尾部复核加密到 0.1 秒，抽够 24 张');
    assert(tailTimes.at(-1)! >= durationUs - 100_000, `尾部证据必须看到真实结尾，实际 ${tailTimes.at(-1)}`);
    assert(tailTimes.at(-1)! > 9_900_000, '不能只抽到 9.26 秒就宣称整段');
    assert.equal(windows.tailIntervalUs, 100_000);
    assert.equal(request.coverage?.coversLast, true);
    assert.equal(request.coverage?.lastDecodableUs! >= durationUs - 100_000, true);
    assert.equal(reviewed.status, 'reviewed_entire');
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [0, durationUs]);

    // 模拟旧的固定 12 张尾部证据：最后一张只到 9.71 秒，不能写完整文件范围。
    const headTimes = Array.from({ length: 12 }, (_, index) => index * 420_000);
    // 旧的固定 12 张尾部窗口从文件末尾前 5 秒开始，最后一张只到 9.71 秒。
    const oldTailTimes = Array.from({ length: 12 }, (_, index) => durationUs - 5_000_000 + index * 420_000);
    const truncated = [...headTimes, ...oldTailTimes].map((timeUs, index) => ({
      index: index + 1, timeUs, edge: index < 12 ? 'head' as const : 'tail' as const,
    }));
    const truncatedCoverage: VideoFrameCoverage = {
      ...coverageFor(truncated, 420_000),
      firstDecodableUs: 0,
      lastDecodableUs: durationUs - 50_000,
      coversFirst: true,
      coversLast: false,
    };
    const incomplete = readVideoBoundaryReview({ kind: 'entire' }, {
      frames: truncated, windows, durationUs, initial, coverage: truncatedCoverage,
    });
    assert.equal(incomplete.status, 'incomplete');
    assert.equal(incomplete.startUs, null);
    assert.equal(incomplete.endUs, null, '端点没覆盖时不能把区间扩到 durationUs');
    assert(incomplete.corrections.some(item => /未覆盖|端点|首尾/.test(item)),
      `要留下端点未覆盖的可核对原因，实际 ${JSON.stringify(incomplete.corrections)}`);
    assert.deepEqual(videoEffectiveUsableRanges(incomplete), []);

    // 合法 partial：endFrame 是这次最后一张、但没有看到文件末尾 → 终点停在该帧，不写 durationUs。
    const partial = readVideoBoundaryReview({ kind: 'partial', startFrame: 1, endFrame: truncated.length }, {
      frames: truncated, windows, durationUs, initial, coverage: truncatedCoverage,
    });
    assert.equal(partial.status, 'reviewed_partial');
    assert.equal(partial.endUs, oldTailTimes.at(-1), '不能越过最后一张实际观察画面');
    assert(partial.endUs! < durationUs, '没有看到文件末尾就不能写 durationUs');

    // 时间戳与张数对不上 → 未完成，不能信任帧号。
    const mismatched = readVideoBoundaryReview({ kind: 'partial', startFrame: 1, endFrame: 10 }, {
      frames: truncated, windows, durationUs, initial,
      coverage: { ...truncatedCoverage, frameCount: truncated.length - 1 },
    });
    assert.equal(mismatched.status, 'incomplete');
    assert(mismatched.corrections.some(item => /不一致/.test(item)));

    // 复核返回非法帧号 → 这次复核失败，保留调用方的初步边界，不伪造区间。
    assert.throws(() => readVideoBoundaryReview({ kind: 'partial', startFrame: 999, endFrame: 2 }, {
      frames: truncated, windows, durationUs, initial, coverage: truncatedCoverage,
    }), /起止帧号无效/);
  }

  console.log('boundary review: windows/trigger/local frames/tighten/entire/speech/no-asr/failure/stop/restart/m12 passed');
} finally {
  db.close();
  const lifecycle = (globalThis as typeof globalThis & {
    __liveMixcutProcessLifecycle?: { databases: Map<string, Database.Database> };
  }).__liveMixcutProcessLifecycle;
  for (const database of lifecycle?.databases.values() ?? []) {
    try { database.close(); } catch { /* 已关闭 */ }
  }
  lifecycle?.databases.clear();
  fs.rmSync(root, { recursive: true, force: true });
}
