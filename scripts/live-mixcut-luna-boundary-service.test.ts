import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import {
  LUNA_ENDPOINT_METHOD, LUNA_ENDPOINT_PROMPT_METHOD, LUNA_PARSER_METHOD,
  lunaCoarseLocationFact,
  lunaReviewStageFact,
  lunaStageFactReusable,
  type LunaCoarseStageFact,
  type LunaSpeechReference,
} from '../lib/media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../lib/media-core/luna-boundary/motion.ts';
import {
  createLunaBoundaryStages,
  type LunaStageCompletionRequest,
} from '../lib/media-core/luna-boundary/service.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-boundary-service-'));
const provider = {
  id: 'luna-fixture',
  name: 'Luna fixture',
  model: 'GPT-5-6-Luna-Standard',
  executionScope: 'fixture',
};
const speech: LunaSpeechReference = {
  status: 'transcribed',
  text: 'ASR_REFERENCE_SENTINEL',
  words: [{ text: 'ASR_REFERENCE_SENTINEL', startUs: 200_000, endUs: 700_000 }],
};
const abortError = () => Object.assign(new Error('aborted by test'), { name: 'AbortError' });

try {
  const file = path.join(root, 'fixture.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file,
  ]);
  const before = fs.statSync(file);
  const calls: LunaStageCompletionRequest[] = [];
  const stages = createLunaBoundaryStages({
    provider,
    complete: async request => {
      calls.push(request);
      const last = request.stage === 'coarse' ? 'F000011' : 'F000011';
      const raw = request.stage === 'coarse'
        ? {
            summary: '全片展示',
            cameraSegments: [{
              startSec: 0, endSec: 1.1, state: 'formal', motion: '平稳',
              evidenceFrames: ['F000000', 'F000011'],
            }],
            range: { inSec: 0, outSec: 1.1, status: 'confident', confidence: '0.9' },
            inBoundary: { uncertaintySec: [0, 0.1], reason: '首帧构图成立', evidenceFrames: ['F000000'] },
            outBoundary: { uncertaintySec: [1, 1.1], reason: '末帧仍有正式画面', evidenceFrames: ['F000011'] },
            limitations: [],
          }
        : {
            summary: request.stage === 'head_review' ? '入点从首帧开始' : '出点保留到 1.1 秒',
            observations: [{
              startSec: 0, endSec: 1.1, state: 'formal', motion: '平稳展示',
              evidenceFrames: ['F000000', 'F000011'],
            }],
            boundary: request.stage === 'head_review'
              ? {
                  timeSec: 0, uncertaintySec: [0, 0.1], decision: 'keep_edge',
                  reason: '首帧已是正式画面', beforeEvidence: '没有更早画面',
                  afterEvidence: '后续构图连续', evidenceFrames: ['F000000', 'F000001'],
                  riskOfDiscardingFormal: '截掉可能丢失起幅',
                }
              : {
                  timeSec: 1.1, uncertaintySec: [1.0, 1.2], decision: 'trim', confidence: 0.88,
                  reason: '1.1 秒后退出正式状态', beforeEvidence: '1.0 秒仍在展示',
                  afterEvidence: '1.1 秒为最后可保留画面', evidenceFrames: ['F000010', last],
                  riskOfDiscardingFormal: '过早会损失落幅',
                },
            limitations: [],
          };
      return {
        raw,
        metadata: {
          requestedModel: provider.model,
          responseModel: provider.model,
          httpStatus: 200,
          requestId: `request-${request.stage}`,
        },
      };
    },
    assertProvider: async () => {},
  });
  const prepared = await stages.prepareVideo({ filePath: file });
  const coarse = await stages.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-coarse'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(coarse.status, 'complete', coarse.failure?.message);
  assert(coarse.evidence?.rangeUs, 'a misformatted confidence score must leave an intact review candidate');
  assert.equal(coarse.request?.images.length, 5, '1.2 seconds at 4 fps requires five real images');
  assert.equal(coarse.request?.images.at(-1)?.timeUs, 1_100_000,
    'coarse input must end on the actual final picture');
  assert.equal(new Set(coarse.request?.images.map(image => image.sha256)).size, 5,
    'separate source frames must not be duplicated into artificial evidence');
  assert.equal(coarse.provider.capacity.source, 'conservative_application_limit');
  assert.equal(coarse.provider.capacity.imageLimit, 60);
  assert.equal(coarse.response?.metadata.responseModel, provider.model);
  assert.equal(lunaCoarseLocationFact(coarse).status, 'complete');

  const head = await stages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: coarse.evidence.rangeUs.startUs,
    cacheDir: path.join(root, 'cache-head'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  const tail = await stages.reviewEndpoint({
    prepared,
    edge: 'tail',
    candidateUs: prepared.timing.durationUs,
    cacheDir: path.join(root, 'cache-tail'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(calls.length, 3);
  assert.equal(head.status, 'complete', head.failure?.message);
  assert.equal(tail.status, 'complete');
  assert.equal(head.evidence?.confidence, null, 'a missing score must not invent a value or block endpoint evidence');
  assert.equal(tail.evidence?.confidence, 0.88, 'valid review confidence remains available for inspection');
  assert.equal(head.method, LUNA_ENDPOINT_METHOD);
  assert.equal(head.cacheIdentity?.stage, 'start_review');
  assert.equal(tail.cacheIdentity?.stage, 'end_review');
  assert.equal(head.cacheIdentity?.methods.prompt, LUNA_ENDPOINT_PROMPT_METHOD);
  assert.equal(head.cacheIdentity?.methods.motion, LUNA_MOTION_METHOD);
  assert.equal(head.cacheIdentity?.methods.parser, LUNA_PARSER_METHOD);
  assert.equal(head.cacheIdentity?.inputs.promptInputsSha256.length, 64);
  assert.equal(head.cacheIdentity?.inputs.asrEvidenceSha256?.length, 64);
  assert.notEqual(head.cacheIdentity?.key, tail.cacheIdentity?.key,
    'independent endpoint evidence must have independent cache identity');
  assert.doesNotMatch(calls[1].userPrompt, /粗定位|出点：/, 'head request must not receive coarse or tail answers');
  assert.doesNotMatch(calls[2].userPrompt, /粗定位|入点：/, 'tail request must not receive coarse or head answers');
  assert.match(calls[1].userPrompt, /ASR 文本参考，不是实听/);
  assert.match(calls[1].userPrompt, /你没有听到音频/);
  assert.match(calls[1].userPrompt, /ASR_REFERENCE_SENTINEL/);
  assert(head.motion.length >= 9, 'dense review must carry per-transition motion evidence');
  assert(head.motion.every(item => typeof item.reliable === 'boolean'));
  assert(head.motion.every(item => item.reliable || item.missingReason !== null
    || item.dxPercentWidth === null));
  assert.equal(lunaReviewStageFact(head).endpointUs, 0);
  assert.equal(lunaReviewStageFact(tail).endpointUs, 1_100_000);
  assert.equal(head.request?.budget.imageCount, head.request?.images.length);
  assert.equal(head.request?.budget.source === 'conservative_application_limit', true);
  // 供应商没有声明输出上限时保持保守默认，不能凭空放大。
  assert.equal(calls[0].maxTokens, 8192, 'undeclared output budget must stay at the conservative default');
  assert.equal(stages.provider.maxTokens, null, 'undeclared output budget must not be invented on the snapshot');

  // 推理型模型（公司 DeepSeek 一类）的思考过程也占输出 Token：供应商声明了更大的
  // 输出上限时按它来，否则粗定位会在 8192 就被截断，连 JSON 都拿不到。
  const declaredBudgetCalls: LunaStageCompletionRequest[] = [];
  const declaredBudgetStages = createLunaBoundaryStages({
    provider: { ...provider, maxTokens: 16_384 },
    complete: async request => {
      declaredBudgetCalls.push(request);
      return {
        raw: request.stage === 'coarse'
          ? {
              summary: '全片展示',
              cameraSegments: [{ startSec: 0, endSec: 1.1, state: 'formal', motion: '平稳', evidenceFrames: [0, 11] }],
              range: { inSec: 0, outSec: 1.1, status: 'confident', confidence: 0.9 },
              inBoundary: { uncertaintySec: [0, 0.1], reason: '首帧构图成立', evidenceFrames: [0] },
              outBoundary: { uncertaintySec: [1, 1.1], reason: '末帧仍有正式画面', evidenceFrames: [11] },
              limitations: [],
            }
          : {
              summary: '入点从首帧开始',
              observations: [{ startSec: 0, endSec: 1.1, state: 'formal', motion: '平稳展示', evidenceFrames: [0, 11] }],
              boundary: {
                timeSec: 0, uncertaintySec: [0, 0.1], decision: 'keep_edge', reason: '首帧已是正式画面',
                beforeEvidence: '没有更早画面', afterEvidence: '后续构图连续', evidenceFrames: [0, 1],
                riskOfDiscardingFormal: '截掉可能丢失起幅',
              },
              limitations: [],
            },
        metadata: {
          requestedModel: provider.model,
          responseModel: provider.model,
          httpStatus: 200,
          requestId: `request-${request.stage}`,
        },
      };
    },
    assertProvider: async () => {},
  });
  assert.equal(declaredBudgetStages.provider.maxTokens, 16_384,
    'provider-declared output budget must reach the stage snapshot');
  const declaredCoarse = await declaredBudgetStages.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-declared-budget'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(declaredCoarse.status, 'complete', declaredCoarse.failure?.message);
  assert.equal(declaredBudgetCalls[0].maxTokens, 16_384,
    'the coarse request must use the declared budget instead of truncating at the conservative default');

  let previousPromptProviderCalls = 0;
  const previousPrompt = 'luna-edge-prompt/4';
  const compatibleStages = createLunaBoundaryStages({
    provider,
    loadStage: async identity => identity.methods.prompt === previousPrompt && identity.stage === 'start_review'
      ? { ...head, request: head.request && { ...head.request, method: previousPrompt }, cacheIdentity: identity } : null,
    complete: async () => {
      previousPromptProviderCalls += 1;
      throw new Error('compatible endpoint review should hit its existing cache');
    },
  });
  const cachedHead = await compatibleStages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: coarse.evidence.rangeUs.startUs,
    cacheDir: path.join(root, 'cache-previous-prompt'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(cachedHead.status, 'complete');
  assert.equal(cachedHead.cacheIdentity?.methods.prompt, previousPrompt);
  assert.equal(previousPromptProviderCalls, 0);

  const changedSpeech = await stages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: 0,
    cacheDir: path.join(root, 'cache-head-changed-speech'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: { ...speech, text: 'CHANGED_ASR_REFERENCE' },
  });
  assert(changedSpeech.cacheIdentity?.key);
  assert.notEqual(changedSpeech.cacheIdentity?.key, head.cacheIdentity?.key,
    'ASR evidence version/content must participate in stage cache identity');

  const changedPrompt = await stages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: 0,
    cacheDir: path.join(root, 'cache-head-changed-prompt'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
    sourceName: 'different-name.mp4',
    logicalCode: 'G99',
    asrEvidenceIdentityJson: '{"service":"fixture"}',
    asrCleaningMethod: 'source-speech-clean/1',
  });
  assert.notEqual(changedPrompt.cacheIdentity?.inputs.promptInputsSha256,
    head.cacheIdentity?.inputs.promptInputsSha256,
    'prompt-relevant source labels are part of the cache key');
  assert.notEqual(changedPrompt.cacheIdentity?.inputs.asrEvidenceSha256,
    head.cacheIdentity?.inputs.asrEvidenceSha256,
    'ASR service and cleaning identity are part of the cache key');

  let cachedProviderCalls = 0;
  const cachedStages = createLunaBoundaryStages({
    provider,
    loadStage: async identity => identity.key === coarse.cacheIdentity?.key ? coarse : null,
    complete: async () => {
      cachedProviderCalls += 1;
      throw new Error('cache hit must not call the provider');
    },
  });
  const cachedPrepared = await cachedStages.prepareVideo({ filePath: file });
  const cachedCoarse = await cachedStages.locateCoarse({
    prepared: cachedPrepared,
    cacheDir: path.join(root, 'cache-coarse-hit'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(cachedCoarse.cacheIdentity?.key, coarse.cacheIdentity?.key);
  assert.equal(cachedProviderCalls, 0, 'a real stage-cache hit skips provider completion');
  assert.equal(Object.hasOwn(coarse.cacheIdentity ?? {}, 'source'), false,
    'content cache identity must not include source path, size or mtime');

  const provisionalCoarse = {
    ...coarse,
    status: 'uncertain' as const,
    evidence: {
      ...coarse.evidence!,
      rangeStatus: 'uncertain' as const,
      rangeUs: { startUs: 0, endUs: 1_100_000 },
    },
    warnings: ['模型粗定位状态为 uncertain，范围仅作为临时候选；必须由入点/出点复核决定最终边界'],
  };
  let provisionalProviderCalls = 0;
  const provisionalStages = createLunaBoundaryStages({
    provider,
    loadStage: async identity => identity.key === provisionalCoarse.cacheIdentity?.key
      ? provisionalCoarse : null,
    complete: async () => {
      provisionalProviderCalls += 1;
      throw new Error('provisional coarse cache hit must not call the provider');
    },
  });
  const provisionalPrepared = await provisionalStages.prepareVideo({ filePath: file });
  const provisionalCached = await provisionalStages.locateCoarse({
    prepared: provisionalPrepared,
    cacheDir: path.join(root, 'cache-provisional-hit'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(provisionalCached.status, 'uncertain');
  assert.deepEqual(provisionalCached.evidence?.rangeUs, { startUs: 0, endUs: 1_100_000 });
  assert.equal(provisionalProviderCalls, 0,
    'a structurally valid provisional coarse fact must be reusable without a provider call');

  const replacementPath = path.join(root, 'same-content-different-source.bin');
  fs.writeFileSync(replacementPath, 'not a video: a cache hit must not invoke ffmpeg');
  const replacementPrepared = structuredClone(cachedPrepared);
  const replacementStat = fs.statSync(replacementPath);
  replacementPrepared.source = {
    path: replacementPath,
    size: replacementStat.size,
    mtimeMs: replacementStat.mtimeMs,
  };
  let replacementProviderCalls = 0;
  const replacementStages = createLunaBoundaryStages({
    provider,
    loadStage: async identity => identity.contentFingerprint === 'content-fixture' ? coarse : null,
    complete: async () => {
      replacementProviderCalls += 1;
      throw new Error('cache hit must not call the provider');
    },
  });
  const replacementHit = await replacementStages.locateCoarse({
    prepared: replacementPrepared,
    cacheDir: path.join(root, 'cache-coarse-replacement'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(replacementHit.status, 'complete',
    'a cache hit must be resolved before extracting frames from the current source binding');
  assert.equal(replacementHit.cacheIdentity?.key, coarse.cacheIdentity?.key,
    'the same content and timing keep the same stage key across source paths');
  assert.equal(replacementProviderCalls, 0);

  const proxyCoarse = await stages.locateCoarse({
    prepared: { ...prepared, analysisProfile: 'preview-720p-test' },
    cacheDir: path.join(root, 'cache-proxy-profile'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    speechReference: speech,
  });
  assert.equal(proxyCoarse.cacheIdentity?.inputs.analysisProfile, 'preview-720p-test');
  assert.notEqual(proxyCoarse.cacheIdentity?.key, coarse.cacheIdentity?.key,
    'a proxy profile change must not be reported as evidence from the previous input');

  const markerFile = path.join(root, 'last-marker.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=blue:s=96x96:r=25:d=4',
    '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='eq(n,99)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', markerFile,
  ]);
  let markerRequest: LunaStageCompletionRequest | null = null;
  const markerStages = createLunaBoundaryStages({
    provider,
    complete: async request => {
      markerRequest = request;
      return {
        raw: {
          summary: '尾部标记',
          cameraSegments: [{ startSec: 0, endSec: 3.9, state: 'formal', motion: '', evidenceFrames: ['F000000', 'F000099'] }],
          range: { inSec: 0, outSec: 3.9, status: 'confident', confidence: 0.9 },
          inBoundary: { uncertaintySec: [0, 0], reason: '首帧', evidenceFrames: ['F000000'] },
          outBoundary: { uncertaintySec: [3.8, 4], reason: '末帧', evidenceFrames: ['F000099'] },
          limitations: [],
        },
        metadata: { requestedModel: provider.model, responseModel: provider.model, httpStatus: 200, requestId: 'marker' },
      };
    },
  });
  const markerPrepared = await markerStages.prepareVideo({ filePath: markerFile });
  const markerFact = await markerStages.locateCoarse({
    prepared: markerPrepared,
    cacheDir: path.join(root, 'cache-marker'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-marker',
  });
  assert.equal(markerFact.status, 'complete');
  assert(markerRequest !== null);
  const markerImages = (markerRequest as LunaStageCompletionRequest).images;
  const lastImage = markerImages.at(-1)!;
  const lastStats = await sharp(Buffer.from(lastImage.imageBase64, 'base64')).stats();
  assert(lastStats.channels[0].mean > 200 && lastStats.channels[2].mean < 50,
    'the coarse tail image must be the real red final picture, not a duplicated blue frame');

  const budgetedTailStages = createLunaBoundaryStages({
    provider: { ...provider, imageLimit: 32 },
    complete: async request => {
      assert.equal(request.images.length, 32, 'the provider must receive at most its declared image count');
      assert.match(request.images[0].label, /^F000000 /);
      assert.match(request.images.at(-1)!.label, /^F000099 /);
      const paired = request.images.find(image => image.label.includes('上图'));
      assert(paired, 'packed parts must identify the location and frame ID of each picture');
      const size = await sharp(Buffer.from(paired.imageBase64, 'base64')).metadata();
      const single = await sharp(Buffer.from(request.images[0].imageBase64, 'base64')).metadata();
      assert.equal(size.width, single.width);
      assert.equal(size.height, single.height * 2, 'each packed panel retains its extracted dimensions');
      return {
        raw: {
          summary: '末帧复核', observations: [], limitations: [],
          boundary: {
            timeSec: 4, uncertaintySec: [4, 4], decision: 'keep_edge', confidence: 0.9,
            reason: '结束在素材末尾', beforeEvidence: '此前为正式画面', afterEvidence: '达到末帧',
            evidenceFrames: ['F000099'], riskOfDiscardingFormal: '',
          },
        },
        metadata: { requestedModel: provider.model, responseModel: provider.model, httpStatus: 200, requestId: 'edge-budget' },
      };
    },
  });
  const budgetedTail = await budgetedTailStages.reviewEndpoint({
    prepared: markerPrepared,
    edge: 'tail',
    candidateUs: 1_500_000,
    cacheDir: path.join(root, 'cache-review-budget'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-marker',
  });
  assert.equal(budgetedTail.status, 'complete', budgetedTail.failure?.message);
  assert.equal(budgetedTail.request?.budget.imageCount, 32);
  assert.equal(budgetedTail.request?.images.length, 40);
  assert.deepEqual(budgetedTail.request?.imageParts?.flatMap(part => part.frameIds),
    budgetedTail.request?.images.map(image => image.frameId), 'submission audit preserves every sampled frame in order');
  assert.deepEqual(budgetedTail.inspectedIntervalsUs, [{ startUs: 0, endUs: 4_000_000 }]);

  const after = fs.statSync(file);
  assert.equal(after.size, before.size, 'source size must remain unchanged');
  assert.equal(after.mtimeMs, before.mtimeMs, 'source mtime must remain unchanged');

  // A long original still gets 4 fps coverage through its actual final frame.
  const longFile = path.join(root, 'long.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=10:d=19.7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', longFile,
  ]);
  const longRequests: LunaStageCompletionRequest[] = [];
  const longResponseOrder: number[] = [];
  let releaseHead!: () => void;
  const tailResponded = new Promise<void>(resolve => { releaseHead = resolve; });
  const readLabel = (value: string) => {
    const [, id, seconds] = value.match(/^(F\d+) \| 判断用素材相对时间 ([\d.]+)s/) ?? [];
    assert(id && seconds, value);
    return { id, time: Number(seconds) };
  };
  function coarseReply(request: LunaStageCompletionRequest, usable = true) {
    const start = readLabel(request.images[0].label);
    const end = readLabel(request.images.at(-1)!.label);
    return {
      raw: {
        summary: '分段正式展示',
        cameraSegments: [{ startSec: start.time, endSec: end.time, state: usable ? 'formal' : 'setup',
          motion: '稳定', evidenceFrames: [start.id, end.id] }],
        range: { inSec: start.time, outSec: end.time, status: usable ? 'confident' : 'no_usable' },
        inBoundary: { uncertaintySec: [start.time, start.time], reason: '开头构图成立', evidenceFrames: [start.id] },
        outBoundary: { uncertaintySec: [end.time, end.time], reason: '末尾构图成立', evidenceFrames: [end.id] },
      },
      metadata: { responseModel: provider.model },
    };
  }
  let cachedLong: LunaCoarseStageFact | null = null;
  const longStages = createLunaBoundaryStages({
    provider: { ...provider, imageLimit: 50 },
    loadStage: async identity => cachedLong?.cacheIdentity?.key === identity.key ? cachedLong : null,
    complete: async request => {
      longRequests.push(request);
      assert(request.images.length <= 50);
      const start = readLabel(request.images[0].label);
      if (start.time === 0) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([tailResponded, new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error('the tail window must run while the head window is active')), 5_000);
          })]);
        } finally {
          clearTimeout(deadline);
        }
      }
      longResponseOrder.push(start.time);
      releaseHead();
      return coarseReply(request);
    },
  });
  const longPrepared = await longStages.prepareVideo({ filePath: longFile });
  const longInput = {
    prepared: longPrepared,
    cacheDir: path.join(root, 'cache-long'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-long',
  };
  let scheduledRequests = 0;
  const longCoarse = await longStages.locateCoarse({
    ...longInput,
    callRequest: operation => {
      scheduledRequests++;
      return operation(new AbortController().signal);
    },
  });
  assert.equal(longCoarse.status, 'complete', longCoarse.failure?.message);
  const longLabels = longRequests.flatMap(request => request.images.map(image => image.label));
  assert.equal(longRequests.length, 2);
  assert.equal(scheduledRequests, longRequests.length, 'each window has its own request handling');
  assert.equal(longLabels.length, 79);
  assert.equal(new Set(longLabels).size, 79);
  assert.match(longLabels[0], /0\.000s/);
  assert.match(longLabels.at(-1)!, /19\.600s/);
  assert.deepEqual(longCoarse.evidence?.rangeUs, { startUs: 0, endUs: 19_600_000 });
  assert.deepEqual(longResponseOrder, [10, 0]);
  assert.deepEqual(longCoarse.evidence?.cameraSegments.map(segment => segment.startUs), [0, 10_000_000]);
  assert.deepEqual(longCoarse.evidence?.inBoundary.evidenceFrames, ['F000000']);
  assert.deepEqual(longCoarse.evidence?.outBoundary.evidenceFrames, ['F000196']);
  assert.deepEqual(longCoarse.windows?.map(window => window.request.intervalsUs[0].startUs), [0, 10_000_000]);
  assert.equal(longCoarse.windows?.length, 2, 'every request retains its evidence separately');
  assert.equal(longCoarse.provider.capacity.source, 'provider_declared');
  cachedLong = longCoarse;
  assert.equal((await longStages.locateCoarse(longInput)).status, 'complete');
  assert.equal(longRequests.length, 2, 'a completed long clip is reusable as a whole');

  const middleStarted = Promise.withResolvers<void>();
  const releaseLateWindow = Promise.withResolvers<void>();
  const requestStarts: number[] = [];
  let siblingAborted = false;
  let failFirstWindow = true;
  let cachedWithGap: LunaCoarseStageFact | null = null;
  const threeWindowStages = createLunaBoundaryStages({
    provider: { ...provider, imageLimit: 30 },
    loadStage: async identity => cachedWithGap?.cacheIdentity?.key === identity.key ? cachedWithGap : null,
    complete: async request => {
      const { time } = readLabel(request.images[0].label);
      requestStarts.push(time);
      assert(request.images.length <= 30);
      if (failFirstWindow && time === 0) {
        await middleStarted.promise;
        throw new Error('first window fixture HTTP failure');
      }
      if (failFirstWindow && time === 6.7) {
        request.signal?.addEventListener('abort', () => { siblingAborted = true; }, { once: true });
        middleStarted.resolve();
        await releaseLateWindow.promise; // Simulate a provider that returns a reply after cancellation.
      }
      return coarseReply(request, time !== 6.7);
    },
  });
  const threeWindowInput = { ...longInput, cacheDir: path.join(root, 'cache-three-windows') };
  const failureWatchdog = setTimeout(() => middleStarted.reject(new Error('middle window never started')), 10_000);
  try {
    const failed = await threeWindowStages.locateCoarse(threeWindowInput);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failure?.code, 'provider_failed');
    assert.match(failed.failure?.message ?? '', /0–6\.7 秒：first window fixture HTTP failure/);
    assert.deepEqual(requestStarts, [0, 6.7], 'failure prevents later windows from starting');
    assert.equal(siblingAborted, true);
    assert.equal(failed.evidence, null);
    assert.equal(lunaStageFactReusable(failed), false);
    releaseLateWindow.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert(failed.windows?.every(window => window.response === null), 'late reply may not mutate failure evidence');
  } finally {
    clearTimeout(failureWatchdog);
    releaseLateWindow.resolve();
  }
  failFirstWindow = false;
  requestStarts.length = 0;
  const withGap = await threeWindowStages.locateCoarse(threeWindowInput);
  assert.deepEqual(requestStarts, [0, 6.7, 13.5]);
  assert.equal(withGap.status, 'uncertain');
  assert.equal(withGap.evidence?.rangeUs, null);
  assert.deepEqual(withGap.evidence?.cameraSegments.map(segment => segment.state), ['formal', 'setup', 'formal']);
  assert.deepEqual(withGap.evidence?.inBoundary.evidenceFrames, ['F000000']);
  assert.deepEqual(withGap.evidence?.outBoundary.evidenceFrames, ['F000196']);
  assert(withGap.warnings.some(warning => warning.includes('正式画面中间有不可用区段')));
  const gapFact = lunaCoarseLocationFact(withGap);
  assert.equal(gapFact.status, 'pending');
  assert.equal(gapFact.rangeUs, null);
  assert(withGap.cacheIdentity);
  assert.equal(gapFact.reference?.cacheKey, withGap.cacheIdentity.key,
    'an explicit middle gap preserves the three successful windows for inspection');
  cachedWithGap = withGap;
  const reusedGap = await threeWindowStages.locateCoarse(threeWindowInput);
  assert.deepEqual(reusedGap.windows, withGap.windows);
  assert.deepEqual(requestStarts, [0, 6.7, 13.5], 'the gap is reusable without sending the same requests again');

  const blockedCacheDir = path.join(root, 'blocked-coarse-cache');
  fs.writeFileSync(blockedCacheDir, 'not a directory');
  const extractionFailure = await threeWindowStages.locateCoarse({
    ...threeWindowInput, cacheDir: blockedCacheDir, contentFingerprint: 'cannot-extract-window',
  });
  assert.equal(extractionFailure.status, 'failed');
  assert.match(extractionFailure.failure?.message ?? '', /Luna 粗定位 0–6\.7 秒/);
  assert.equal(lunaStageFactReusable(extractionFailure), false);
  assert.deepEqual(requestStarts, [0, 6.7, 13.5], 'a failed extraction sends no window request');

  let byteCalls = 0;
  const noBytes = createLunaBoundaryStages({
    provider,
    maxEncodedBytes: 10,
    complete: async () => { byteCalls += 1; throw new Error('must not call'); },
  });
  const bytePrepared = await noBytes.prepareVideo({ filePath: file });
  const byteFailure = await noBytes.locateCoarse({
    prepared: bytePrepared,
    cacheDir: path.join(root, 'cache-capacity-bytes'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(byteFailure.status, 'failed');
  assert.equal(byteFailure.failure?.code, 'capacity_exceeded');
  assert.equal(byteCalls, 0);
  assert((byteFailure.request?.budget.encodedBytes ?? 0) > 10,
    'byte capacity failure must retain the observed input size for diagnosis');

  let unsupportedCalls = 0;
  const unsupported = createLunaBoundaryStages({
    provider: { ...provider, supportsImageInput: false },
    complete: async () => { unsupportedCalls += 1; throw new Error('must not call'); },
  });
  const unsupportedFact = await unsupported.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-unsupported'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(unsupportedFact.status, 'failed');
  assert.equal(unsupportedFact.failure?.code, 'unsupported_image_input');
  assert.equal(unsupportedCalls, 0);

  let driftCalls = 0;
  const drift = createLunaBoundaryStages({
    provider,
    assertProvider: async () => { throw new Error('configured model changed'); },
    complete: async () => { driftCalls += 1; throw new Error('must not call'); },
  });
  const driftFact = await drift.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-drift'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(driftFact.status, 'failed');
  assert.equal(driftFact.failure?.code, 'provider_changed');
  assert.equal(driftCalls, 0);

  const mismatched = createLunaBoundaryStages({
    provider,
    complete: async () => ({
      raw: {
        summary: 'mismatch',
        cameraSegments: [{ startSec: 0, endSec: 1, state: 'formal', motion: '', evidenceFrames: ['F000000'] }],
        range: { inSec: 0, outSec: 1, status: 'confident', confidence: 0.9 },
        inBoundary: { uncertaintySec: [0, 0], reason: '首帧', evidenceFrames: ['F000000'] },
        outBoundary: { uncertaintySec: [1, 1.1], reason: '尾部', evidenceFrames: ['F000011'] },
        limitations: [],
      },
      metadata: { requestedModel: provider.model, responseModel: 'other-model', httpStatus: 200, requestId: 'x' },
    }),
  });
  const mismatch = await mismatched.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-mismatch'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(mismatch.status, 'failed');
  assert.equal(mismatch.failure?.code, 'provider_identity_mismatch');
  assert.equal(mismatch.response?.metadata.responseModel, 'other-model',
    'raw response identity must remain visible without fallback');

  const identityRaw = {
    summary: 'identity fixture',
    cameraSegments: [{ startSec: 0, endSec: 1, state: 'formal', motion: '', evidenceFrames: ['F000000'] }],
    range: { inSec: 0, outSec: 1, status: 'confident', confidence: 0.9 },
    inBoundary: { uncertaintySec: [0, 0], reason: '首帧', evidenceFrames: ['F000000'] },
    outBoundary: { uncertaintySec: [1, 1.1], reason: '尾部', evidenceFrames: ['F000011'] },
    limitations: [],
  };
  const canonicalAlias = createLunaBoundaryStages({
    provider,
    complete: async () => ({
      raw: identityRaw,
      metadata: {
        requestedModel: provider.model, responseModel: 'gpt-5.6-luna-standard',
        httpStatus: 200, requestId: 'canonical-alias',
      },
    }),
  });
  const canonicalFact = await canonicalAlias.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-canonical-alias'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(canonicalFact.status, 'complete',
    'case and separator-only model canonicalization is accepted as the same configured model');

  const declaredAlias = createLunaBoundaryStages({
    provider: { ...provider, modelAliases: ['luna-standard-rollout'] },
    complete: async () => ({
      raw: identityRaw,
      metadata: {
        requestedModel: provider.model, responseModel: 'luna-standard-rollout',
        httpStatus: 200, requestId: 'declared-alias',
      },
    }),
  });
  const declaredFact = await declaredAlias.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-declared-alias'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(declaredFact.status, 'complete',
    'only an explicitly declared alias may stand in for the configured model');

  const missingIdentity = createLunaBoundaryStages({
    provider,
    complete: async () => ({
      raw: identityRaw,
      metadata: {
        requestedModel: provider.model, responseModel: null,
        httpStatus: 200, requestId: 'missing-identity',
      },
    }),
  });
  const missing = await missingIdentity.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-missing-identity'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.failure?.code, 'provider_identity_mismatch',
    'a protocol that cannot prove the response model fails closed');

  let providerStarted!: () => void;
  const started = new Promise<void>(resolve => { providerStarted = resolve; });
  const abortStages = createLunaBoundaryStages({
    provider,
    complete: async request => {
      providerStarted();
      return new Promise((_, reject) => {
        request.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      });
    },
  });
  const controller = new AbortController();
  const pending = abortStages.locateCoarse({
    prepared,
    cacheDir: path.join(root, 'cache-abort'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    signal: controller.signal,
  });
  await started;
  controller.abort();
  await assert.rejects(pending, (error: unknown) => error instanceof Error && error.name === 'AbortError');
  assert.equal(fs.existsSync(path.join(root, 'cache-abort', 'luna-coarse')), false,
    'aborting a stage must remove its uncommitted image workspace');

  const reviewAbort = new AbortController();
  reviewAbort.abort();
  await assert.rejects(abortStages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: 0,
    cacheDir: path.join(root, 'cache-review-abort'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
    signal: reviewAbort.signal,
  }), (error: unknown) => error instanceof Error && error.name === 'AbortError');

  console.log('luna boundary service: stages, isolation, capacity, identity, motion and abort passed');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
