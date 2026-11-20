import path from 'node:path';
import {
  decideLunaMaterialBoundary,
  type LunaMaterialBoundaryDecision,
} from '../lib/live-mixcut/formula/effective-boundary-decision.ts';
import {
  FINAL_EDIT_FPS,
  timeUsToFrameCeil,
  timeUsToFrameFloor,
} from '../lib/media-core/render-contract.ts';
import type {
  BoundaryAudioStatus,
  VideoAutomaticBoundaryRange,
} from '../lib/media-core/effective-boundary-policy.ts';

export const LUNA08_FROZEN_REPLAY_PATH = path.resolve(
  'docs/verification/luna-08-real-material-validation/frozen/replay-inputs.json',
);

interface FrozenReplayWord {
  text: string;
  startUs: number;
  endUs: number;
}

interface FrozenReplaySample {
  sampleId: string;
  durationUs: number;
  frameRate: number | null;
  variableFrameRate: boolean | null;
  voice: 'yes' | 'no';
  plannedLine: string | null;
  coarseRangeUs: VideoAutomaticBoundaryRange;
  startEndpointUs: number;
  endEndpointUs: number;
  speech: {
    status: BoundaryAudioStatus;
    text: string;
    words: FrozenReplayWord[];
  } | null;
  expected: {
    exactRangeUs: VideoAutomaticBoundaryRange;
    renderRangeUs: VideoAutomaticBoundaryRange;
    fullOutputFrames: number;
    route: LunaMaterialBoundaryDecision['route'];
  };
}

export interface FrozenLuna08ReplayInput {
  version: 'luna08-replay-inputs/1';
  generatedAt: string;
  sourceExperiment: string;
  samples: FrozenReplaySample[];
}

export interface Luna08ReplaySampleResult {
  sampleId: string;
  route: LunaMaterialBoundaryDecision['route'];
  reviewedRangeUs: VideoAutomaticBoundaryRange | null;
  finalRangeUs: VideoAutomaticBoundaryRange;
  renderRangeUs: VideoAutomaticBoundaryRange;
  fullOutputFrames: number;
  exactMatchesFrozen: boolean;
  renderMatchesFrozen: boolean;
  frameCountMatchesFrozen: boolean;
  routeMatchesFrozen: boolean;
  warnings: string[];
  facts: NonNullable<LunaMaterialBoundaryDecision['facts']>;
}

export interface Luna08ReplayResult {
  version: 'luna08-replay-results/1';
  sourceExperiment: string;
  modelCalls: 0;
  transcriptionCalls: 0;
  samples: Luna08ReplaySampleResult[];
}

function reference(kind: 'coarse_location' | 'start_review' | 'end_review' | 'asr',
  sampleId: string) {
  const method = kind === 'coarse_location' ? 'luna-coarse/1'
    : kind === 'asr' ? 'formula-source-speech/1' : 'luna-edge-review/1';
  return {
    kind,
    method,
    cacheKey: `luna08-frozen-${sampleId}-${kind}`,
  } as const;
}

export function countFullOutputFrames(range: VideoAutomaticBoundaryRange): number {
  return timeUsToFrameFloor(range.endUs, FINAL_EDIT_FPS)
    - timeUsToFrameCeil(range.startUs, FINAL_EDIT_FPS);
}

function decisionForSample(sample: FrozenReplaySample): LunaMaterialBoundaryDecision {
  const durationUs = sample.durationUs;
  const startWindowUs = {
    startUs: 0,
    endUs: Math.min(durationUs, Math.max(3_000_000, sample.startEndpointUs + 1_500_000)),
  };
  const endWindowUs = {
    startUs: Math.max(0, Math.min(sample.endEndpointUs - 1_500_000, durationUs - 3_000_000)),
    endUs: durationUs,
  };
  const speech = sample.speech ? {
    ...sample.speech,
    reference: reference('asr', sample.sampleId),
  } : null;
  return decideLunaMaterialBoundary({
    manualRange: null,
    manualRangeRevision: null,
    voice: {
      status: sample.voice,
      source: 'vision_observation',
    },
    plannedLine: sample.plannedLine,
    speech,
    videoStream: {
      startUs: 0,
      endUs: durationUs,
      durationUs,
      frameRate: sample.frameRate,
      variableFrameRate: sample.variableFrameRate,
    },
    cacheIdentity: {
      method: 'automatic-boundary-evidence/1',
      projectTaskScope: 'project:luna08-frozen-replay',
      contentFingerprint: `luna08:${sample.sampleId}`,
      provider: {
        id: 'frozen-experiment',
        model: 'GPT-5-6-Luna-Standard',
        executionScope: 'company',
      },
      methods: {
        coarse: 'luna-coarse/1',
        startReview: 'luna-edge-review/1',
        endReview: 'luna-edge-review/1',
        prompt: 'luna-coarse-prompt/1+luna-edge-prompt/1',
        sampling: 'luna-boundary-sampling/1',
        motion: 'luna-motion-block-ransac-partial-affine/1',
        parser: 'luna-boundary-parser/1',
        asr: sample.speech ? 'formula-source-speech/1+source-speech-clean/1' : null,
      },
    },
    coarseLocation: {
      status: 'complete',
      method: 'luna-coarse/1',
      rangeUs: sample.coarseRangeUs,
      reference: reference('coarse_location', sample.sampleId),
      message: null,
    },
    startReview: sample.voice === 'no' ? {
      status: 'complete',
      method: 'luna-edge-review/1',
      windowUs: startWindowUs,
      endpointUs: sample.startEndpointUs,
      reference: reference('start_review', sample.sampleId),
      message: null,
    } : {
      status: 'not_required',
      method: null,
      windowUs: null,
      endpointUs: null,
      reference: null,
      message: '口播由 ASR 清洗取段',
    },
    endReview: sample.voice === 'no' ? {
      status: 'complete',
      method: 'luna-edge-review/1',
      windowUs: endWindowUs,
      endpointUs: sample.endEndpointUs,
      reference: reference('end_review', sample.sampleId),
      message: null,
    } : {
      status: 'not_required',
      method: null,
      windowUs: null,
      endpointUs: null,
      reference: null,
      message: '口播由 ASR 清洗取段',
    },
  });
}

function rangeKey(range: VideoAutomaticBoundaryRange | null): string {
  return range ? `${range.startUs}:${range.endUs}` : 'null';
}

export function replayLuna08FrozenSamples(input: FrozenLuna08ReplayInput): Luna08ReplayResult {
  if (input.version !== 'luna08-replay-inputs/1') {
    throw new Error(`unsupported Luna 08 replay input version: ${String(input.version)}`);
  }
  const samples = input.samples.map((sample): Luna08ReplaySampleResult => {
    const decision = decisionForSample(sample);
    if (decision.status !== 'complete' || !decision.facts
      || !decision.finalRangeUs || !decision.renderRangeUs) {
      throw new Error(`${sample.sampleId} replay was not complete: ${decision.pendingReasons.join('; ')}`);
    }
    const fullOutputFrames = countFullOutputFrames(decision.renderRangeUs);
    const exactMatchesFrozen = rangeKey(decision.finalRangeUs) === rangeKey(sample.expected.exactRangeUs);
    const renderMatchesFrozen = rangeKey(decision.renderRangeUs) === rangeKey(sample.expected.renderRangeUs);
    const frameCountMatchesFrozen = fullOutputFrames === sample.expected.fullOutputFrames;
    const routeMatchesFrozen = decision.route === sample.expected.route;
    if (!exactMatchesFrozen || !renderMatchesFrozen || !frameCountMatchesFrozen || !routeMatchesFrozen) {
      throw new Error(`${sample.sampleId} replay diverged: ${JSON.stringify({
        actual: {
          route: decision.route,
          exactRangeUs: decision.finalRangeUs,
          renderRangeUs: decision.renderRangeUs,
          fullOutputFrames,
        },
        expected: sample.expected,
      })}`);
    }
    return {
      sampleId: sample.sampleId,
      route: decision.route,
      reviewedRangeUs: decision.reviewedRangeUs,
      finalRangeUs: decision.finalRangeUs,
      renderRangeUs: decision.renderRangeUs,
      fullOutputFrames,
      exactMatchesFrozen,
      renderMatchesFrozen,
      frameCountMatchesFrozen,
      routeMatchesFrozen,
      warnings: [...decision.warnings],
      facts: decision.facts,
    };
  });
  return {
    version: 'luna08-replay-results/1',
    sourceExperiment: input.sourceExperiment,
    modelCalls: 0,
    transcriptionCalls: 0,
    samples,
  };
}
