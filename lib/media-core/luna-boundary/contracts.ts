import type {
  VideoAutomaticBoundaryCoarseLocation,
  VideoAutomaticBoundaryReviewStage,
} from '../effective-boundary-policy.ts';
import type { LunaVideoTiming } from './probe.ts';
import type { LunaPreparedFrame, LunaRangeUs, LunaReviewEdge } from './sampling.ts';
import type { LunaMotionMeasurement } from './motion.ts';
import { FORMAL_TAIL_EVIDENCE_GAP_US, hasVerifiedFormalTail } from './formal-tail.ts';
import {
  VISION_CONSERVATIVE_MAX_ENCODED_BYTES,
  VISION_CONSERVATIVE_MAX_IMAGES,
} from '../vision-image-capacity.ts';

export const LUNA_COARSE_METHOD = 'luna-coarse/1';
export const LUNA_ENDPOINT_METHOD = 'luna-edge-review/1';
export const LUNA_SAMPLING_METHOD = 'luna-boundary-sampling/1';
export const LUNA_COARSE_PROMPT_METHOD = 'luna-coarse-prompt/1';
export const LUNA_COARSE_WINDOW_PROMPT_METHOD = 'luna-coarse-window-prompt/1';
export const LUNA_ENDPOINT_PROMPT_METHOD = 'luna-edge-prompt/7';
// Paired images carry the same frames and timestamps. Previously validated reviews remain compatible.
export const LUNA_ENDPOINT_CACHE_PROMPT_METHODS: readonly string[] = [
  LUNA_ENDPOINT_PROMPT_METHOD, 'luna-edge-prompt/6', 'luna-edge-prompt/5', 'luna-edge-prompt/4',
];
export const LUNA_PARSER_METHOD = 'luna-boundary-parser/6';
export const LUNA_STAGE_CACHE_METHOD = 'luna-stage-cache/1';

/** 未声明容量的模型使用保守的单次请求图片上限（与宫格分析共用同一份容量常量）。 */
export const LUNA_CONSERVATIVE_MAX_IMAGES = VISION_CONSERVATIVE_MAX_IMAGES;
export const LUNA_CONSERVATIVE_MAX_ENCODED_BYTES = VISION_CONSERVATIVE_MAX_ENCODED_BYTES;

export interface LunaSpeechReference {
  status: string;
  text: string;
  words: Array<{ text: string; startUs: number; endUs: number }>;
}

export interface LunaProviderSnapshot {
  id: string;
  name: string;
  model: string;
  /** Explicit aliases the operator has declared equivalent to `model`. */
  modelAliases?: string[];
  executionScope: string;
  supportsImageInput: boolean;
  /** 供应商声明的输出上限；推理型模型靠它留出思考 Token 的余量。未声明时不参与估算。 */
  maxTokens?: number | null;
  capacity: {
    source: 'provider_declared' | 'conservative_application_limit';
    imageLimit: number;
    encodedByteLimit: number;
    providerDeclaredImageLimit: number | null;
    providerDeclaredEncodedByteLimit: number | null;
  };
}

export interface LunaResponseMetadata {
  requestedModel: string | null;
  responseModel: string | null;
  httpStatus: number | null;
  requestId: string | null;
}

export interface LunaRequestImage {
  index: number;
  frameId: string;
  timeUs: number;
  sourcePtsUs: number;
  contextOnly: boolean;
  label: string;
  sha256: string;
  encodedBytes: number;
  cacheName: string;
}

export interface LunaStageBudgetEvidence {
  maxImages: number;
  maxEncodedBytes: number;
  imageCount: number;
  encodedBytes: number;
  base64Bytes: number;
  estimatedJsonBytes: number;
  source: LunaProviderSnapshot['capacity']['source'];
}

export interface LunaStageRequestEvidence {
  method: string;
  systemPrompt: string;
  userPrompt: string;
  promptSha256: string;
  images: LunaRequestImage[];
  /** Mapping from submitted image parts to the original frames when some parts contain two panels. */
  imageParts?: Array<{ frameIds: string[]; label: string; sha256: string; encodedBytes: number }>;
  intervalsUs: LunaRangeUs[];
  budget: LunaStageBudgetEvidence;
}

export interface LunaStageCacheIdentity {
  method: typeof LUNA_STAGE_CACHE_METHOD;
  stage: 'coarse' | 'start_review' | 'end_review';
  key: string;
  projectTaskScope: string;
  contentFingerprint: string;
  /** Legacy rows only. New content cache keys never include source path, size or mtime. */
  source?: {
    path: string;
    size: number;
    mtimeMs: number;
  };
  videoStream: {
    containerStartUs: number | null;
    sourceStartUs: number;
    sourceEndUs: number;
    durationUs: number;
    frameRate: number | null;
    variableFrameRate: boolean;
    frameCount: number;
  };
  provider: {
    id: string;
    model: string;
    executionScope: string;
  };
  methods: {
    stage: string;
    prompt: string;
    sampling: string;
    motion: string | null;
    parser: string;
  };
  inputs: {
    analysisProfile?: string;
    speechSha256: string | null;
    /** Prompt-relevant source labels are cached even when the image inputs are identical. */
    promptInputsSha256: string;
    /** ASR cache/service identity and cleaning method, not only raw transcript text. */
    asrEvidenceSha256: string | null;
    intervalsUs: LunaRangeUs[];
    frameTimesUs: number[];
    /** Actual source PTS for the selected frames; frame bytes belong to contentFingerprint. */
    frameSourcePtsUs?: number[];
    /** Panel count for each submitted part, in frame order. Omitted when each part is a single frame. */
    imageGroupSizes?: number[];
    /** Legacy rows only. New keys are built before JPEG extraction. */
    frameHashes?: string[];
    candidateUs: number | null;
  };
}

export interface LunaStageFailure {
  code:
    | 'aborted'
    | 'capacity_exceeded'
    | 'unsupported_image_input'
    | 'provider_changed'
    | 'provider_identity_mismatch'
    | 'media_probe_failed'
    | 'frame_extraction_failed'
    | 'image_read_failed'
    | 'provider_failed'
    | 'invalid_response'
    | 'invalid_time'
    | 'missing_evidence'
    | 'invalid_evidence';
  message: string;
}

export interface LunaStageResponseEvidence {
  metadata: LunaResponseMetadata;
  raw: unknown;
}

export interface LunaBoundaryObservation {
  startUs: number;
  endUs: number;
  state: 'setup' | 'formal' | 'release' | 'uncertain';
  motion: string;
  evidenceFrames: string[];
}

export interface LunaBoundaryEdgeObservation {
  uncertaintyUs: LunaRangeUs;
  reason: string;
  evidenceFrames: string[];
}

export interface LunaCoarseEvidence {
  summary: string;
  cameraSegments: LunaBoundaryObservation[];
  rangeUs: LunaRangeUs | null;
  rangeStatus: 'confident' | 'uncertain' | 'no_usable';
  /** A validated no-usable window separates the first and last candidates. */
  continuity?: 'internal_gap';
  inBoundary: LunaBoundaryEdgeObservation;
  outBoundary: LunaBoundaryEdgeObservation;
  limitations: string[];
}

export interface LunaCoarseStageFact {
  stage: 'coarse';
  method: typeof LUNA_COARSE_METHOD;
  status: 'complete' | 'uncertain' | 'failed';
  timing: LunaVideoTiming;
  provider: LunaProviderSnapshot;
  evidence: LunaCoarseEvidence | null;
  request: LunaStageRequestEvidence | null;
  response: LunaStageResponseEvidence | null;
  /** Each actual request and response when the whole clip needs multiple requests. */
  windows?: Array<{
    request: LunaStageRequestEvidence;
    response: LunaStageResponseEvidence | null;
  }>;
  warnings: string[];
  corrections: string[];
  failure: LunaStageFailure | null;
  cacheIdentity: LunaStageCacheIdentity | null;
}

export interface LunaEndpointEvidence {
  summary: string;
  observations: LunaBoundaryObservation[];
  decision: 'trim' | 'keep_edge' | 'uncertain';
  endpointUs: number | null;
  uncertaintyUs: LunaRangeUs;
  /** A conservative endpoint derived from clear observations bracketing an uncertain interval. */
  resolution?: 'bounded_uncertainty' | 'observed_formal_edge';
  /** Narrower interval actually covered by the uncertain observation; raw uncertaintyUs remains the model report. */
  observedUncertaintyUs?: LunaRangeUs;
  /** Model-reported score for inspection. Missing and malformed scores are null. */
  confidence: number | null;
  reason: string;
  beforeEvidence: string;
  afterEvidence: string;
  evidenceFrames: string[];
  riskOfDiscardingFormal: string;
  limitations: string[];
}

export interface LunaMotionEvidence extends LunaMotionMeasurement {
  frameId: string;
  fromFrameId: string | null;
  timeGapUs: number | null;
}

export interface LunaEndpointStageFact {
  stage: 'head_review' | 'end_review';
  edge: LunaReviewEdge;
  method: typeof LUNA_ENDPOINT_METHOD;
  status: 'complete' | 'uncertain' | 'failed';
  timing: LunaVideoTiming;
  provider: LunaProviderSnapshot;
  candidateUs: number;
  inspectedIntervalsUs: LunaRangeUs[];
  windowUs: LunaRangeUs | null;
  evidence: LunaEndpointEvidence | null;
  motion: LunaMotionEvidence[];
  request: LunaStageRequestEvidence | null;
  response: LunaStageResponseEvidence | null;
  warnings: string[];
  corrections: string[];
  failure: LunaStageFailure | null;
  cacheIdentity: LunaStageCacheIdentity | null;
}

export interface LunaParsedCoarseResponse {
  status: 'complete' | 'uncertain' | 'failed';
  evidence: LunaCoarseEvidence | null;
  warnings: string[];
  corrections: string[];
  failure: LunaStageFailure | null;
}

export interface LunaParsedEndpointResponse {
  status: 'complete' | 'uncertain' | 'failed';
  evidence: LunaEndpointEvidence | null;
  warnings: string[];
  corrections: string[];
  failure: LunaStageFailure | null;
}

export interface LunaReviewParseContext {
  edge: LunaReviewEdge;
  durationUs: number;
  frames: ReadonlyArray<LunaPreparedFrame & { contextOnly: boolean }>;
  intervalsUs: readonly LunaRangeUs[];
}

/** Facts that may be persisted and safely cited by a cache reference. */
export function lunaStageFactReusable(fact: LunaCoarseStageFact | LunaEndpointStageFact): boolean {
  if (!fact.cacheIdentity) return false;
  if (fact.status === 'complete') return true;
  if (fact.stage === 'coarse') {
    const range = fact.evidence?.rangeUs;
    if (fact.status !== 'uncertain' || fact.evidence?.rangeStatus !== 'uncertain') return false;
    if (fact.evidence.continuity === 'internal_gap' && range === null) {
      return !fact.failure && Array.isArray(fact.windows) && fact.windows.length >= 3
        && fact.windows.every(window => window?.response?.raw !== null && window?.response?.raw !== undefined);
    }
    return Boolean(range && Number.isSafeInteger(range.startUs) && Number.isSafeInteger(range.endUs)
      && range.startUs >= 0 && range.endUs > range.startUs && range.endUs <= fact.timing.durationUs);
  }
  return fact.status === 'uncertain'
    && Boolean(fact.evidence && fact.response?.raw !== null && fact.response?.raw !== undefined);
}

/** Convert the service result into ticket 01's versioned coarse-location fact. */
export function lunaCoarseLocationFact(fact: LunaCoarseStageFact): VideoAutomaticBoundaryCoarseLocation {
  const status = fact.status === 'complete' ? 'complete'
    : fact.status === 'uncertain' ? 'pending' : 'failed';
  const rangeStatus = fact.evidence?.rangeStatus ?? null;
  const candidateUsable = fact.status === 'complete'
    || fact.status === 'uncertain' && rangeStatus === 'uncertain';
  return {
    status,
    method: fact.method,
    rangeUs: candidateUsable ? fact.evidence?.rangeUs ?? null : null,
    rangeStatus,
    reference: lunaStageFactReusable(fact) && fact.cacheIdentity ? {
      kind: 'coarse_location',
      method: fact.method,
      cacheKey: fact.cacheIdentity.key,
    } : null,
    message: fact.failure?.message ?? (fact.warnings.join('；') || null),
  };
}

/** Convert one endpoint result into ticket 01's versioned review-stage fact. */
export function lunaReviewStageFact(fact: LunaEndpointStageFact, preserveFormalTail = false): VideoAutomaticBoundaryReviewStage {
  const endpointUs = fact.status === 'complete' ? fact.evidence?.endpointUs ?? null : null;
  const aboutLastFrames = preserveFormalTail && fact.edge === 'tail' && endpointUs !== null
    && fact.timing.durationUs - endpointUs <= FORMAL_TAIL_EVIDENCE_GAP_US;
  const keepFormalTail = aboutLastFrames && hasVerifiedFormalTail(fact);
  const observesRelease = aboutLastFrames && endpointUs < fact.timing.durationUs && fact.evidence?.decision === 'trim'
    && fact.evidence.observations.some(item => item.state === 'release'
      && Math.abs(item.startUs - endpointUs) <= FORMAL_TAIL_EVIDENCE_GAP_US);
  if (aboutLastFrames && !keepFormalTail && !observesRelease) {
    return { status: 'uncertain', method: fact.method, windowUs: fact.windowUs, endpointUs: null,
      reference: null, message: '片尾仍缺少可核查的连续展示或动作证据，请确认有效片段' };
  }
  const status = fact.status === 'complete' ? 'complete'
    : fact.status === 'uncertain' ? 'uncertain' : 'failed';
  return {
    status,
    method: fact.method,
    windowUs: fact.windowUs,
    endpointUs,
    ...(keepFormalTail ? { keepFormalTail: true as const } : {}),
    uncertaintyUs: fact.evidence?.observedUncertaintyUs ?? fact.evidence?.uncertaintyUs ?? null,
    resolution: fact.evidence?.resolution === 'bounded_uncertainty'
      ? 'bounded_uncertainty'
      : fact.evidence?.resolution === 'observed_formal_edge' ? 'observed_formal_edge' : null,
    reference: lunaStageFactReusable(fact) && fact.cacheIdentity ? {
      kind: fact.edge === 'head' ? 'start_review' : 'end_review',
      method: fact.method,
      cacheKey: fact.cacheIdentity.key,
    } : null,
    message: fact.failure?.message ?? (fact.warnings.join('；') || null),
  };
}
