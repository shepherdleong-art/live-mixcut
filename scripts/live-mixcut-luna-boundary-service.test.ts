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
            range: { inSec: 0, outSec: 1.1, status: 'confident', confidence: 0.9 },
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
                  timeSec: 0, uncertaintySec: [0, 0.1], decision: 'keep_edge', confidence: 0.9,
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
  assert.equal(coarse.status, 'complete');
  assert.equal(coarse.request?.images.length, 5, '1.2 seconds at 4 fps requires five real images');
  assert.equal(coarse.request?.images.at(-1)?.timeUs, 1_100_000,
    'coarse input must end on the actual final picture');
  assert.equal(new Set(coarse.request?.images.map(image => image.sha256)).size, 5,
    'separate source frames must not be duplicated into artificial evidence');
  assert.equal(coarse.provider.capacity.source, 'conservative_application_limit');
  assert.equal(coarse.provider.capacity.imageLimit, 50);
  assert.equal(coarse.response?.metadata.responseModel, provider.model);
  assert.equal(lunaCoarseLocationFact(coarse).status, 'complete');

  const head = await stages.reviewEndpoint({
    prepared,
    edge: 'head',
    candidateUs: 0,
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
  assert.equal(head.status, 'complete');
  assert.equal(tail.status, 'complete');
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
  assert(head.request?.budget.source === 'conservative_application_limit');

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

  const after = fs.statSync(file);
  assert.equal(after.size, before.size, 'source size must remain unchanged');
  assert.equal(after.mtimeMs, before.mtimeMs, 'source mtime must remain unchanged');

  let capacityCalls = 0;
  const noCapacity = createLunaBoundaryStages({
    provider: { ...provider, imageLimit: 4 },
    complete: async () => { capacityCalls += 1; throw new Error('must not call'); },
  });
  const capacityPrepared = await noCapacity.prepareVideo({ filePath: file });
  const capacity = await noCapacity.locateCoarse({
    prepared: capacityPrepared,
    cacheDir: path.join(root, 'cache-capacity-images'),
    projectTaskScope: 'task:fixture',
    contentFingerprint: 'content-fixture',
  });
  assert.equal(capacity.status, 'failed');
  assert.equal(capacity.failure?.code, 'capacity_exceeded');
  assert.equal(capacityCalls, 0, 'capacity failure must happen before the provider call');
  assert.equal(capacity.provider.capacity.source, 'provider_declared');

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
