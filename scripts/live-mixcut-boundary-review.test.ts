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

  let persistedReview: { bindingId: string; beforeStatus: string; afterStartUs: number; afterEndUs: number;
    audioUsed: boolean } | null = null;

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
    assert.equal(call.images.length, 24, '开头/结尾各 12 张');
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
    assert.equal(reviewed.review?.request?.images, 24);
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
    const expectedStart = windows.head.startUs + 2 * interval;
    const expectedEnd = windows.tail.startUs + 8 * interval + Math.round(interval / 2);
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
    assert.equal(item.analysis?.boundary?.review?.request?.images, 24);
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
          startFrame: 3, endFrame: 21, startEvidence: ['门框遮挡结束', '正式构图建立'],
          endEvidence: ['演员松懈', '撤镜'], startReason: '前段还在找构图', endReason: '正式内容已退出',
        }),
      });
    await analyze(binding.id, model);
    const windows = videoBoundaryReviewWindows(4 * US);
    const interval = windows.headIntervalUs;
    const expectedStart = windows.head.startUs + 2 * interval;
    const expectedEnd = windows.tail.startUs + 8 * interval + Math.round(interval / 2);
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
    assert.equal(call.images.length, 24, '长素材只在首尾各抽 12 张');
    assert.ok(call.images.length <= VIDEO_ACTION_MAX_FRAMES, '单次请求不超过全片图片上限');
    const windows = videoBoundaryReviewWindows(30 * US);
    for (const image of call.images) {
      const match = /^图(\d+)（(\d+\.\d{2}) 秒，(开头|结尾)）$/.exec(image.label)!;
      const timeUs = Math.round(Number(match[2]) * US);
      if (match[3] === '开头') assert.ok(timeUs <= windows.head.endUs, `开头图不应越过窗口：${image.label}`);
      else assert.ok(timeUs >= windows.tail.startUs && timeUs <= windows.tail.endUs, `结尾图不应越过窗口：${image.label}`);
    }
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === media.assetId)!;
    assert.equal(item.analysis?.boundary?.status, 'reviewed_entire');
    assert.equal(item.analysis?.boundary?.review?.request?.images, 24);
    assert.deepEqual(item.analysis?.boundary?.review?.request?.headWindowUs, [0, 5 * US]);
    assert.deepEqual(item.analysis?.boundary?.review?.request?.tailWindowUs, [25 * US, 30 * US]);
    assert(item.analysis?.boundary?.review?.request?.frameTimesUs.every(time =>
      time <= windows.head.endUs || time >= windows.tail.startUs), '复核请求只含首尾局部帧');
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
    const cutModel = modelFor(
      { kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '初看整段' },
      { summary: '结尾口令撤镜', durationUs: 12 * US }, {
        raw: reviewRaw('partial', {
          startFrame: 1, endFrame: 23, startEvidence: ['开头即正式内容'], endEvidence: ['演员松懈', '撤镜'],
          startReason: '首帧已进入正式画面', endReason: '口令伴随撤镜，正式内容退出', audioUsed: true,
        }),
      });
    await analyze(cutBinding.id, cutModel);
    const cutCall = reviewCalls.at(-1)!;
    assert.ok(cutCall.userPrompt.includes('「cut」'), '结尾窗口内的口令词要作为复核上下文');
    assert.ok(cutCall.userPrompt.includes('「好」'));
    assert.ok(!cutCall.userPrompt.includes('中间台词'), '首尾窗口外的正常台词不发送');
    assert.ok(cutCall.userPrompt.includes('退出正片'), '提示词要求口令与画面退出正片状态相符');
    const windows = videoBoundaryReviewWindows(12 * US);
    const expectedEnd = windows.tail.startUs + 10 * windows.tailIntervalUs + Math.round(windows.tailIntervalUs / 2);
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
      assert.equal(boundary?.review?.request?.images, 24);
      assert.deepEqual([item.analysis?.usableInUs, item.analysis?.usableOutUs],
        [persistedReview!.afterStartUs, persistedReview!.afterEndUs]);
    } finally { restartDb.close(); }
  }

  console.log('boundary review: windows/trigger/local frames/tighten/entire/speech/no-asr/failure/stop/restart passed');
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
