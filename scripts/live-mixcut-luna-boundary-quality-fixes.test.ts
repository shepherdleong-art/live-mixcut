import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import {
  LUNA_COARSE_METHOD,
  LUNA_COARSE_PROMPT_METHOD,
  LUNA_ENDPOINT_METHOD,
  LUNA_ENDPOINT_PROMPT_METHOD,
  LUNA_PARSER_METHOD,
  LUNA_SAMPLING_METHOD,
  LUNA_STAGE_CACHE_METHOD,
  type LunaCoarseStageFact,
  type LunaEndpointStageFact,
  type LunaProviderSnapshot,
  type LunaStageCacheIdentity,
} from '../lib/media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../lib/media-core/luna-boundary/motion.ts';
import {
  prepareLunaVideo,
  type LunaVideoTiming,
} from '../lib/media-core/luna-boundary/probe.ts';
import type {
  LunaBoundaryStages,
  LunaCoarseStageInput,
  LunaEndpointStageInput,
} from '../lib/media-core/luna-boundary/service.ts';
import {
  FORMULA_LUNA_FINAL_METHOD,
  runFormulaLunaBoundary,
} from '../lib/live-mixcut/formula/luna-boundary-orchestration.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-quality-fixes-'));
assert.equal(FORMULA_LUNA_FINAL_METHOD, 'formula-luna-binding-final/5');

const provider: LunaProviderSnapshot = {
  id: 'luna-quality-fixture',
  name: 'Luna quality fixture',
  model: 'GPT-5-6-Luna-Standard',
  executionScope: 'fixture',
  supportsImageInput: true,
  capacity: {
    source: 'provider_declared',
    imageLimit: 50,
    encodedByteLimit: 20 * 1024 * 1024,
    providerDeclaredImageLimit: 50,
    providerDeclaredEncodedByteLimit: 20 * 1024 * 1024,
  },
};

function identity(
  input: LunaCoarseStageInput | LunaEndpointStageInput,
  timing: LunaVideoTiming,
  stage: LunaStageCacheIdentity['stage'],
): LunaStageCacheIdentity {
  return {
    method: LUNA_STAGE_CACHE_METHOD,
    stage,
    key: `quality-${stage}-${input.contentFingerprint}`,
    projectTaskScope: input.projectTaskScope,
    contentFingerprint: input.contentFingerprint,
    videoStream: {
      containerStartUs: timing.containerStartUs,
      sourceStartUs: timing.sourceStartUs,
      sourceEndUs: timing.sourceEndUs,
      durationUs: timing.durationUs,
      frameRate: timing.frameRate,
      variableFrameRate: timing.variableFrameRate,
      frameCount: timing.frameCount,
    },
    provider: {
      id: provider.id,
      model: provider.model,
      executionScope: provider.executionScope,
    },
    methods: {
      stage,
      prompt: stage === 'coarse' ? LUNA_COARSE_PROMPT_METHOD : LUNA_ENDPOINT_PROMPT_METHOD,
      sampling: LUNA_SAMPLING_METHOD,
      motion: stage === 'coarse' ? null : LUNA_MOTION_METHOD,
      parser: LUNA_PARSER_METHOD,
    },
    inputs: {
      speechSha256: null,
      promptInputsSha256: 'quality-prompt-inputs',
      asrEvidenceSha256: null,
      intervalsUs: [],
      frameTimesUs: [],
      candidateUs: 'candidateUs' in input ? input.candidateUs : null,
    },
  };
}

type QualityStageOptions = {
  rangeUs: { startUs: number; endUs: number } | null;
  endpointStatus?: 'complete' | 'uncertain' | 'failed';
};

function qualityStages(
  calls: { coarse: number; head: number; tail: number },
  options: QualityStageOptions,
): LunaBoundaryStages {
  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    async prepareVideo(input) {
      return prepareLunaVideo({ filePath: input.filePath, signal: input.signal });
    },
    async locateCoarse(input): Promise<LunaCoarseStageFact> {
      calls.coarse += 1;
      const cacheIdentity = identity(input, input.prepared.timing, 'coarse');
      return {
        stage: 'coarse',
        method: LUNA_COARSE_METHOD,
        status: 'uncertain',
        timing: input.prepared.timing,
        provider,
        evidence: {
          summary: '门后推进，尾部仍为正式画面',
          cameraSegments: [],
          rangeUs: options.rangeUs,
          rangeStatus: 'uncertain',
          inBoundary: { uncertaintyUs: { startUs: 2_200_000, endUs: 2_500_000 }, reason: '门框遮挡', evidenceFrames: [] },
          outBoundary: { uncertaintyUs: { startUs: 8_800_000, endUs: 8_936_667 }, reason: '尾部仍推进', evidenceFrames: [] },
          limitations: ['开头建立段不确定'],
        },
        request: null,
        response: {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: 'quality-coarse',
          },
          raw: { fixture: 'quality-coarse' },
        },
        warnings: ['模型粗定位状态为 uncertain，范围仅作为临时候选；必须由入点/出点复核决定最终边界'],
        corrections: [],
        failure: null,
        cacheIdentity,
      };
    },
    async reviewEndpoint(input): Promise<LunaEndpointStageFact> {
      if (input.edge === 'head') calls.head += 1;
      else calls.tail += 1;
      const status = options.endpointStatus ?? 'complete';
      const durationUs = input.prepared.timing.durationUs;
      const endpointUs = input.edge === 'head' ? 0 : 8_800_000;
      const windowUs = input.edge === 'head'
        ? { startUs: 0, endUs: Math.min(3 * US, durationUs) }
        : { startUs: Math.max(0, durationUs - 3 * US), endUs: durationUs };
      return {
        stage: input.edge === 'head' ? 'head_review' : 'end_review',
        edge: input.edge,
        method: LUNA_ENDPOINT_METHOD,
        status,
        timing: input.prepared.timing,
        provider,
        candidateUs: input.candidateUs,
        inspectedIntervalsUs: [windowUs],
        windowUs,
        evidence: {
          summary: '端点复核',
          observations: [],
          decision: status === 'complete' ? (input.edge === 'head' ? 'keep_edge' : 'trim') : 'uncertain',
          endpointUs: status === 'complete' ? endpointUs : null,
          uncertaintyUs: { startUs: endpointUs, endUs: endpointUs },
          confidence: status === 'complete' ? 0.9 : 0.3,
          reason: status === 'complete' ? '正式画面端点' : '端点仍不确定',
          beforeEvidence: status === 'complete' ? '此前画面' : '',
          afterEvidence: status === 'complete' ? '此后画面' : '',
          evidenceFrames: [],
          riskOfDiscardingFormal: '',
          limitations: [],
        },
        motion: [],
        request: null,
        response: {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: `quality-${input.edge}`,
          },
          raw: { fixture: input.edge },
        },
        warnings: status === 'uncertain' ? ['端点不确定'] : [],
        corrections: [],
        failure: status === 'failed'
          ? { code: 'invalid_response', message: 'fixture endpoint failed' }
          : null,
        cacheIdentity: identity(input, input.prepared.timing,
          input.edge === 'head' ? 'start_review' : 'end_review'),
      };
    },
  };
}

async function analyze(filePath: string, options: QualityStageOptions) {
  const calls = { coarse: 0, head: 0, tail: 0 };
  const stages = qualityStages(calls, options);
  const controller = new AbortController();
  const result = await runFormulaLunaBoundary({
    projectId: 'quality-project',
    contentFingerprint: 'quality-content',
    inputFingerprint: 'quality-input',
    sourceName: 'S03.mp4',
    logicalCode: 'S03',
    plannedLine: null,
    durationUs: 9 * US,
    filePath,
    candidate: { media: { fps: 25 } } as never,
    manualRange: null,
    manualRangeRevision: null,
    manualRangeIssue: null,
    voice: { status: 'no', source: 'manual' },
    speechEntry: null,
    speechConfigured: false,
    speechFailed: false,
    stages,
    existingDecision: null,
    cacheDir: path.join(root, 'cache'),
    signal: controller.signal,
    callStage: operation => operation(controller.signal),
    assertActive: () => {},
    assertCurrent: () => {},
    cachedStageExists: () => false,
  });
  assert.equal(result.decision.facts?.durationUs, 9 * US, 'fixture timing');
  return { calls, result };
}

try {
  const file = path.join(root, 'S03.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=green:s=64x64:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file,
  ]);

  const provisional = await analyze(file, {
    rangeUs: { startUs: 2_252_000, endUs: 8_936_667 },
  });
  assert.deepEqual([provisional.calls.coarse, provisional.calls.head, provisional.calls.tail], [1, 1, 1],
    'an uncertain coarse range with valid endpoints must be used only to target both reviews');
  assert.equal(provisional.result.coarse?.stage === 'coarse'
    ? provisional.result.coarse.evidence?.rangeStatus : null, 'uncertain');
  assert.deepEqual(provisional.result.decision.facts?.coarseLocation.rangeUs,
    { startUs: 2_252_000, endUs: 8_936_667 });
  assert.equal(provisional.result.decision.facts?.coarseLocation.status, 'pending');
  assert.equal(provisional.result.decision.facts?.coarseLocation.rangeStatus, 'uncertain');
  assert.equal(provisional.result.decision.status, 'complete');
  assert.deepEqual(provisional.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 7_800_000 });

  const uncertainEndpoints = await analyze(file, {
    rangeUs: { startUs: 2_252_000, endUs: 8_936_667 },
    endpointStatus: 'uncertain',
  });
  assert.deepEqual([uncertainEndpoints.calls.head, uncertainEndpoints.calls.tail], [1, 1]);
  assert.equal(uncertainEndpoints.result.decision.status, 'needs_evidence',
    'an uncertain coarse fact may never become the final boundary when endpoint reviews do not resolve');
  assert.equal(uncertainEndpoints.result.decision.finalRangeUs, null);

  const missingRange = await analyze(file, { rangeUs: null });
  assert.deepEqual([missingRange.calls.coarse, missingRange.calls.head, missingRange.calls.tail], [1, 0, 0],
    'a coarse fact without a usable range must not trigger or substitute endpoint reviews');
  assert.equal(missingRange.result.decision.status, 'needs_evidence');
  assert.equal(missingRange.result.decision.finalRangeUs, null);

  console.log('luna boundary quality fixes: provisional targeting and redundant head trim passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
