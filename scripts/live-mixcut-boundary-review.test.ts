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
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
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

  function analysisFor(rawEffectiveRange: unknown, overrides: {
    summary: string; durationUs?: number; action?: VideoContentAnalysis['action'];
    folders?: string[]; speech?: VideoContentAnalysis['speechObservation']; frameStepUs?: number | null;
  }): VideoContentAnalysis {
    const durationUs = overrides.durationUs ?? 4 * US;
    const boundary = readVideoEffectiveBoundary(rawEffectiveRange, frames, durationUs, stepUs);
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
      durationUs,
      frameStepUs: overrides.frameStepUs ?? videoActionFrameStepUs(durationUs),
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

  // 1) 局部复核窗口：只覆盖首尾，各 12 张，总数不超过全片上限。
  {
    const windows = videoBoundaryReviewWindows(60 * US);
    assert.deepEqual(windows.head, { startUs: 0, endUs: 5 * US });
    assert.deepEqual(windows.tail, { startUs: 55 * US, endUs: 60 * US });
    assert.equal(windows.headFrames, VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE);
    assert.equal(windows.tailFrames, VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE);
    assert.equal(windows.totalFrames, 24);
    assert(windows.totalFrames <= VIDEO_ACTION_MAX_FRAMES, '单次复核图片数不超过全片一次请求上限');
    // 短素材首尾各占一半，窗口不重叠。
    const short = videoBoundaryReviewWindows(4 * US);
    assert.deepEqual(short.head, { startUs: 0, endUs: 2 * US });
    assert.deepEqual(short.tail, { startUs: 2 * US, endUs: 4 * US });
    // 初判是合法部分区间时，窗口围绕初判起止，不再固定看文件首尾。
    const midPartial: VideoEffectiveBoundary = {
      status: 'partial', startUs: 6 * US, endUs: 14 * US,
      evidence: { startReason: '', endReason: '', startEvidence: [], endEvidence: [], usedAudioEvidence: false, reviewed: false },
      raw: null, corrections: [],
    };
    const mid = videoBoundaryReviewWindows(20 * US, midPartial);
    assert.deepEqual(mid.head, { startUs: 3_500_000, endUs: 8_500_000 }, '开头窗口围绕初判起点');
    assert.deepEqual(mid.tail, { startUs: 11_500_000, endUs: 16_500_000 }, '结尾窗口围绕初判终点');
    assert.equal(mid.headFrames, VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE);
    assert.equal(mid.tailFrames, VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE);
    assert.ok(mid.totalFrames <= VIDEO_BOUNDARY_REVIEW_MAX_FRAMES, '局部窗口总数不超上限');
    assert.equal(mid.head.endUs <= mid.tail.startUs, true, '两个局部窗口不能重叠');
    // 初判整段时仍看文件首尾。
    const entirePartial = videoBoundaryReviewWindows(20 * US, { ...midPartial, status: 'model_entire', startUs: 0, endUs: 20 * US });
    assert.deepEqual(entirePartial.head, { startUs: 0, endUs: 5 * US });
    assert.deepEqual(entirePartial.tail, { startUs: 15 * US, endUs: 20 * US });
  }

  // 2) 触发条件：初判整段、首尾可疑、边界缺失/非法、抽帧过疏。
  {
    const entire = readVideoEffectiveBoundary({ kind: 'entire', reason: '全程正式' }, frames, 4 * US, stepUs);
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
      frames, 4 * US, stepUs);
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir, durationUs: 4 * US, boundary: initial,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async call => {
        reviewCalls.push({ label: 'direct', images: call.images, userPrompt: call.userPrompt });
        return reviewRaw('entire', { startEvidence: ['首帧已进入正式画面'], endEvidence: ['尾帧仍正式'] });
      },
    });
    const call = reviewCalls.at(-1)!;
    // 首尾窗口在中点相接时，同一画面只发一次，所以可能是 23 张。
    assert(call.images.length >= 23 && call.images.length <= 24,
      `开头/结尾各 12 张（相接处去重后 ${call.images.length} 张）`);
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
  }

  // 4) 复核收紧：合法部分区间不扩大；初判整段可收紧成 reviewed_partial。
  {
    const media = await video('review-tighten', 4);
    const cacheDir = path.join(root, 'tighten-cache');
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '看起来全程正式' }, frames, 4 * US, stepUs);
    const windows = videoBoundaryReviewWindows(4 * US);
    const interval = windows.headIntervalUs;
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir, durationUs: 4 * US, boundary: initial,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('partial', {
        startFrame: 3, endFrame: 21,
        startEvidence: ['门框遮挡结束', '正式构图建立'], endEvidence: ['演员松懈', '镜头开始撤离'],
        startReason: '前两张仍在找构图', endReason: '正式内容已退出',
      }),
    });
    assert.equal(reviewed.status, 'reviewed_partial');
    // 帧号按实际发出的图片序号换算；首尾窗口相接处会去重一张，所以用实际帧时间而不是名义网格。
    const sentTimes = reviewed.review!.request!.frameTimesUs;
    const expectedStart = sentTimes[2];
    const expectedEnd = sentTimes[20] + Math.round(interval / 2);
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [expectedStart, expectedEnd],
      '复核帧号换算回绝对时间，终点取最后一帧和下一帧的中点');
    assert.equal(reviewed.evidence.reviewed, true);
    assert.deepEqual(reviewed.evidence.endEvidence, ['演员松懈', '镜头开始撤离']);
    assert.equal(reviewed.review?.before.status, 'model_entire');
    assert.deepEqual([reviewed.review?.after?.startUs, reviewed.review?.after?.endUs], [expectedStart, expectedEnd]);

    // 合法部分区间只允许收紧，不会被复核无依据扩成整段。
    const partialInitial = readVideoEffectiveBoundary({
      kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式'], endEvidence: ['结束'], reason: '',
    }, frames, 4 * US, stepUs);
    const notExpanded = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'tighten-cache-2'), durationUs: 4 * US, boundary: partialInitial,
      provider: { id: 'fixture', model: 'boundary-review/1' },
      complete: async () => reviewRaw('entire'),
    });
    assert.equal(notExpanded.status, 'reviewed_partial');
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
    assert.equal(reviewed.status, 'reviewed_partial');
    assert.deepEqual([reviewed.startUs, reviewed.endUs], [6 * US, 14 * US], '复核整段倾向不能扩大合法部分区间');
    const call = reviewCalls.at(-1)!;
    for (const image of call.images) {
      const match = /^图(\d+)（(\d+\.\d{2}) 秒，(开头|结尾)）$/.exec(image.label)!;
      const timeUs = Math.round(Number(match[2]) * US);
      if (match[3] === '开头') assert.ok(timeUs >= 3_500_000 && timeUs <= 8_500_000, `开头图不应离开初判起点窗口：${image.label}`);
      else assert.ok(timeUs >= 11_500_000 && timeUs <= 16_500_000, `结尾图不应离开初判终点窗口：${image.label}`);
    }
  }

  // 5) 复核无法确定：记为 incomplete，不能兜底整段。
  {
    const media = await video('review-uncertain', 4);
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '初看全程正式' }, frames, 4 * US, stepUs);
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'uncertain-cache'), durationUs: 4 * US, boundary: initial,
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
    const initial = readVideoEffectiveBoundary({ kind: 'entire', reason: '全程正式' }, frames, 12 * US, stepUs);
    const windows = videoBoundaryReviewWindows(12 * US);
    const speech: VideoBoundarySpeechContext = {
      cues: [
        { text: '好舒服', startUs: 11_400_000, endUs: 11_800_000, window: 'tail' },
      ],
      cleaned: { headCutEndUs: null, tailCutStartUs: null, removedHead: [], removedTail: [] },
    };
    const reviewed = await reviewVideoBoundaryWithVision({
      filePath: media.file, cacheDir: path.join(root, 'speech-cache'), durationUs: 12 * US, boundary: initial,
      speech, provider: { id: 'fixture', model: 'boundary-review/1' },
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
    const missingAudioFlag = readVideoBoundaryReview({ kind: 'entire' }, {
      frames: [], windows, durationUs: 12 * US, initial, speech,
    });
    assert.equal(missingAudioFlag.evidence.usedAudioEvidence, false,
      '模型没有明确返回 audioUsed=true 时不能记为使用声音证据');
    const explicitAudioFlag = readVideoBoundaryReview({ kind: 'entire', audioUsed: true }, {
      frames: [], windows, durationUs: 12 * US, initial, speech,
    });
    assert.equal(explicitAudioFlag.evidence.usedAudioEvidence, true, '模型明确 audioUsed=true 才记为声音证据');
  }

  // 当前自动工作流见 live-mixcut-automatic-boundary.test.ts；本文件只验旧快照解析与复核工具兼容。
  console.log('legacy boundary review: windows/trigger/local frames/parser/audio evidence passed');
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
