import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type Database from 'better-sqlite3';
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
} from '../lib/media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../lib/media-core/luna-boundary/motion.ts';
import { prepareLunaVideo } from '../lib/media-core/luna-boundary/probe.ts';
import type {
  LunaBoundaryStages,
  LunaCoarseStageInput,
  LunaEndpointStageInput,
} from '../lib/media-core/luna-boundary/service.ts';
import { loadFormulaLunaStageCache } from '../lib/live-mixcut/formula/material-luna-boundary-store.ts';

export type StageCalls = { prepare: number; coarse: number; head: number; tail: number };
type ReviewPlan = {
  endpointUs: number;
  status?: 'complete' | 'uncertain' | 'failed';
  holdUntil?: Promise<void>;
};
export type StagePlan = {
  coarse: { startUs: number; endUs: number };
  head: ReviewPlan;
  tail: ReviewPlan;
  mutateSourceOnCoarse?: boolean;
};

function providerSnapshot(model = 'GPT-5-6-Luna-Standard'): LunaProviderSnapshot {
  return {
    id: 'luna-workflow-fixture',
    name: 'Luna workflow fixture',
    model,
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
}

const US = 1_000_000;

function stageIdentity(input: LunaCoarseStageInput | LunaEndpointStageInput,
  edge: 'head' | 'tail' | null, provider: LunaProviderSnapshot) {
  const interval = { startUs: 0, endUs: Math.min(3 * US, input.prepared.timing.durationUs) };
  const promptInputsSha256 = createHash('sha256').update(JSON.stringify({
    sourceName: input.sourceName?.trim() || null,
    logicalCode: input.logicalCode?.trim() || null,
  })).digest('hex');
  const asrEvidenceSha256 = input.asrEvidenceIdentityJson || input.speechReference
    ? createHash('sha256').update(JSON.stringify({
      speechReference: input.speechReference ?? null,
      asrEvidenceIdentityJson: input.asrEvidenceIdentityJson ?? null,
      asrCleaningMethod: input.asrCleaningMethod ?? null,
    })).digest('hex')
    : null;
  const key = createHash('sha256').update(JSON.stringify({
    contentFingerprint: input.contentFingerprint,
    sourceName: input.sourceName,
    logicalCode: input.logicalCode,
    edge,
    provider: [provider.id, provider.model, provider.executionScope],
    timing: input.prepared.timing,
    source: input.prepared.source,
  })).digest('hex');
  return {
    method: LUNA_STAGE_CACHE_METHOD as typeof LUNA_STAGE_CACHE_METHOD,
    stage: edge === 'head' ? 'start_review' as const : edge === 'tail' ? 'end_review' as const : 'coarse' as const,
    key,
    projectTaskScope: input.projectTaskScope,
    contentFingerprint: input.contentFingerprint,
    source: { ...input.prepared.source },
    videoStream: {
      containerStartUs: input.prepared.timing.containerStartUs,
      sourceStartUs: input.prepared.timing.sourceStartUs,
      sourceEndUs: input.prepared.timing.sourceEndUs,
      durationUs: input.prepared.timing.durationUs,
      frameRate: input.prepared.timing.frameRate,
      variableFrameRate: input.prepared.timing.variableFrameRate,
      frameCount: input.prepared.timing.frameCount,
    },
    provider: {
      id: provider.id,
      model: provider.model,
      executionScope: provider.executionScope,
    },
    methods: {
      stage: edge ? LUNA_ENDPOINT_METHOD : LUNA_COARSE_METHOD,
      prompt: edge ? LUNA_ENDPOINT_PROMPT_METHOD : LUNA_COARSE_PROMPT_METHOD,
      sampling: LUNA_SAMPLING_METHOD,
      motion: edge ? LUNA_MOTION_METHOD : null,
      parser: LUNA_PARSER_METHOD,
    },
    inputs: {
      speechSha256: null,
      promptInputsSha256,
      asrEvidenceSha256,
      intervalsUs: edge ? [interval] : [interval],
      frameTimesUs: input.prepared.frames.map(frame => frame.timeUs),
      frameHashes: input.prepared.frames.map(frame => frame.frameId),
      candidateUs: 'candidateUs' in input ? input.candidateUs : null,
    },
  };
}

export function fixtureStages(db: Database.Database, calls: StageCalls, plans: Map<string, StagePlan>,
  provider = providerSnapshot()): LunaBoundaryStages {
  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    async prepareVideo(input) {
      calls.prepare += 1;
      return prepareLunaVideo({ filePath: input.filePath, signal: input.signal });
    },
    async locateCoarse(input): Promise<LunaCoarseStageFact> {
      const identity = stageIdentity(input, null, provider);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached?.stage === 'coarse') return cached;
      calls.coarse += 1;
      const sourceName = input.sourceName ?? '';
      const plan = plans.get(sourceName) ?? plans.get('*');
      if (!plan) throw new Error(`missing fixture stage plan for ${input.sourceName}`);
      if (plan.mutateSourceOnCoarse) {
        fs.appendFileSync(input.prepared.source.path, Buffer.from('source-mutated-after-prepare'));
      }
      return {
        stage: 'coarse',
        method: LUNA_COARSE_METHOD,
        status: 'complete',
        timing: input.prepared.timing,
        provider,
        evidence: {
          summary: '全片正式展示',
          cameraSegments: [],
          rangeUs: plan.coarse,
          rangeStatus: 'confident',
          inBoundary: { uncertaintyUs: { startUs: 0, endUs: 0 }, reason: '首帧', evidenceFrames: [] },
          outBoundary: { uncertaintyUs: { startUs: 0, endUs: 0 }, reason: '末帧', evidenceFrames: [] },
          limitations: [],
        },
        request: null,
        response: {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: 'coarse',
          },
          raw: { fixture: 'coarse' },
        },
        warnings: [],
        corrections: [],
        failure: null,
        cacheIdentity: identity,
      };
    },
    async reviewEndpoint(input): Promise<LunaEndpointStageFact> {
      const identity = stageIdentity(input, input.edge, provider);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached && cached.stage !== 'coarse') return cached;
      if (input.edge === 'head') calls.head += 1;
      else calls.tail += 1;
      const sourceName = input.sourceName ?? '';
      const plan = plans.get(sourceName) ?? plans.get('*');
      if (!plan) throw new Error(`missing fixture stage plan for ${input.sourceName}`);
      const edgePlan = input.edge === 'head' ? plan.head : plan.tail;
      if (edgePlan.holdUntil) await edgePlan.holdUntil;
      const durationUs = input.prepared.timing.durationUs;
      const endpointUs = Math.max(0, Math.min(durationUs, edgePlan.endpointUs));
      const windowUs = {
        startUs: Math.max(0, Math.min(endpointUs - 1_500_000, durationUs - 3_000_000)),
        endUs: Math.min(durationUs, Math.max(endpointUs + 1_500_000, 3_000_000)),
      };
      const status = edgePlan.status ?? 'complete';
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
          decision: status === 'complete' ? (input.edge === 'head' && endpointUs === 0 ? 'keep_edge' : 'trim') : 'uncertain',
          endpointUs: status === 'complete' ? endpointUs : null,
          uncertaintyUs: { startUs: endpointUs, endUs: endpointUs },
          confidence: status === 'complete' ? 0.9 : 0.3,
          reason: '正式画面端点',
          beforeEvidence: '',
          afterEvidence: '',
          evidenceFrames: [],
          riskOfDiscardingFormal: '',
          limitations: [],
        },
        motion: [],
        request: null,
        response: status === 'failed' ? null : {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: input.edge,
          },
          raw: { fixture: input.edge },
        },
        warnings: [],
        corrections: [],
        failure: status === 'failed'
          ? { code: 'invalid_response', message: 'fixture endpoint failed' }
          : null,
        cacheIdentity: identity,
      };
    },
  };
}
