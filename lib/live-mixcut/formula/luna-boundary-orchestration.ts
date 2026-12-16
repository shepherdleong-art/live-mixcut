import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  LUNA_COARSE_METHOD, LUNA_ENDPOINT_METHOD,
  LUNA_ENDPOINT_CACHE_PROMPT_METHODS, LUNA_ENDPOINT_PROMPT_METHOD, LUNA_PARSER_METHOD, LUNA_SAMPLING_METHOD,
  lunaCoarseLocationFact, lunaReviewStageFact,
  type LunaCoarseStageFact, type LunaEndpointStageFact,
} from '../../media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../../media-core/luna-boundary/motion.ts';
import { withMediaLane } from '../../media-core/media-work-pool.ts';
import { FORMAL_TAIL_POLICY, INLINE_FORMAL_TAIL_METHOD, factsUseFormalTailPolicy, readInlineFormalTail,
  type InlineFormalTailObservation } from '../../media-core/luna-boundary/formal-tail.ts';
import {
  CURRENT_LUNA_FINAL_METHOD,
  isCurrentLunaFinalMethod,
} from '../../media-core/luna-boundary/final-method.ts';
import {
  failedLunaEndpointStageFact, lunaReviewEdgesNeeded, waitForLunaStage,
  type LunaBoundaryStages,
} from '../../media-core/luna-boundary/service.ts';
import type { LunaPreparedVideo } from '../../media-core/luna-boundary/probe.ts';
import { probeLunaVideoStreamTiming, type LunaVideoStreamTiming } from '../../media-core/luna-boundary/probe.ts';
import type { VideoCombinedBoundaryObservation, VideoEffectiveBoundary } from '../../media-core/adapters/video-analysis.ts';
import { MATERIAL_STEADY_EDGE_METHOD, type MaterialSteadyEdges } from '../../media-core/adapters/material-steady-edges.ts';
import {
  COMBINED_VISUAL_BOUNDARY_METHOD,
  MERGED_OPENING_POLICY,
  mergedCountdownConflictsWithVisualStart,
  readBoundaryFilmingCommands,
  readStoredVideoEffectiveBoundary,
  type VideoAutomaticBoundaryCacheIdentity,
  type VideoAutomaticBoundaryCoarseLocation,
  type VideoAutomaticBoundaryFacts,
  type VideoAutomaticBoundaryReviewStage,
} from '../../media-core/effective-boundary-policy.ts';
import { SOURCE_SPEECH_CLEAN_METHOD } from '../source-speech-clean.ts';
import { boundaryBindingInputMismatches } from './boundary-inputs.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';
import type { FormulaSourceSpeechCache } from './speech-cache.ts';
import type {
  FormulaLunaBindingDecisionRecord,
  FormulaLunaStageFact,
} from './material-luna-boundary-store.ts';
import {
  decideLunaMaterialBoundary,
  refreshVisualBoundaryAudio,
  type EffectiveBoundaryManualRange,
  type EffectiveBoundarySpeech,
  type EffectiveBoundaryVoice,
  type LunaMaterialBoundaryDecision,
} from './effective-boundary-decision.ts';
import {
  formulaLunaAsrEvidenceIdentity,
  formulaLunaAsrReference,
  formulaLunaSpeechReference,
} from './luna-asr-evidence.ts';
export { formulaLunaAsrEvidenceIdentity, formulaLunaAsrReference, formulaLunaSpeechReference } from './luna-asr-evidence.ts';

export const FORMULA_LUNA_PROJECT_SCOPE_PREFIX = 'project:';
export const FORMULA_LUNA_FINAL_METHOD = CURRENT_LUNA_FINAL_METHOD;

export function formulaLunaProjectTaskScope(projectId: string): string {
  return `${FORMULA_LUNA_PROJECT_SCOPE_PREFIX}${projectId}`;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function formulaLunaSpeech(entry: FormulaSourceSpeechCache | null | undefined,
  options: { configured: boolean; failed: boolean; hasAudio?: boolean }): EffectiveBoundarySpeech {
  if (entry?.status === 'transcribed') {
    return {
      status: 'transcribed',
      text: entry.text,
      words: entry.words.map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs })),
      reference: formulaLunaAsrReference(entry),
      commandReference: formulaLunaAsrReference(entry),
      message: null,
    };
  }
  if (entry?.status === 'no_speech') {
    return { status: 'no_speech', reference: null, message: '已检查声音，未检测到人声' };
  }
  if (entry?.status === 'no_audio_stream' || options.hasAudio === false) {
    return { status: 'no_audio_stream', reference: null, message: '没有音轨，不调用原声识别' };
  }
  if (options.failed) return { status: 'failed', reference: null, message: '原声检查失败，可重试该步骤' };
  if (!options.configured) return { status: 'unconfigured', reference: null, message: '声音未确认：原声识别未配置' };
  return { status: 'pending', reference: null, message: '声音未确认：原声识别待完成' };
}

export function formulaLunaVoice(status: 'yes' | 'no' | 'unknown',
  source: string): EffectiveBoundaryVoice {
  const mapped = source === 'vision' ? 'vision_observation'
    : source === 'manual' || source === 'planned_line' || source === 'legacy_code'
      || source === 'vision_observation' || source === 'audio' || source === 'vision_audio'
      ? source : 'unknown';
  return {
    status,
    source: mapped,
  };
}

function commands(speech: EffectiveBoundarySpeech | null | undefined, durationUs: number, plannedLine: string | null) {
  return speech?.status === 'transcribed' && speech.text && speech.words?.length
    ? readBoundaryFilmingCommands({ status: 'transcribed', text: speech.text, words: speech.words },
      durationUs, plannedLine ?? '')
    : { valid: true, start: null, end: null };
}

function notRequiredCoarse(reason: string): VideoAutomaticBoundaryCoarseLocation {
  return { status: 'not_required', method: null, rangeUs: null, rangeStatus: null, reference: null, message: reason };
}

function notRequiredReview(reason: string): VideoAutomaticBoundaryReviewStage {
  return { status: 'not_required', method: null, windowUs: null, endpointUs: null, reference: null, message: reason };
}

function failedCoarse(message: string): VideoAutomaticBoundaryCoarseLocation {
  return { status: 'failed', method: LUNA_COARSE_METHOD, rangeUs: null, rangeStatus: null, reference: null, message };
}

function failedReview(message: string): VideoAutomaticBoundaryReviewStage {
  return { status: 'failed', method: LUNA_ENDPOINT_METHOD, windowUs: null, endpointUs: null, reference: null, message };
}

function boundaryProvider(input: {
  stages: LunaBoundaryStages | null;
  existing: FormulaLunaBindingDecisionRecord | null;
  speech: FormulaSourceSpeechCache | null | undefined;
  visualRequired: boolean;
}): VideoAutomaticBoundaryCacheIdentity['provider'] {
  if (input.visualRequired && input.stages) {
    return {
      id: input.stages.provider.id,
      model: input.stages.provider.model,
      executionScope: input.stages.provider.executionScope,
    };
  }
  if (!input.visualRequired && input.speech?.transcriptionIdentity) {
    return {
      id: `asr:${input.speech.transcriptionIdentity.adapterVersion}`,
      model: input.speech.transcriptionIdentity.model,
      executionScope: 'local',
    };
  }
  return input.existing?.facts.cacheIdentity.provider
    ?? { id: 'none', model: 'none', executionScope: 'local' };
}

export function formulaLunaDecisionKey(input: {
  contentFingerprint: string;
  inputFingerprint: string;
  plannedLine: string | null;
  voice: EffectiveBoundaryVoice;
  manualRange: EffectiveBoundaryManualRange | null;
  manualRangeRevision: number | null;
  speech: FormulaSourceSpeechCache | null | undefined;
  provider: VideoAutomaticBoundaryCacheIdentity['provider'];
  videoStream: VideoAutomaticBoundaryCacheIdentity['videoStream'];
  combinedObservationKey?: string;
  preserveFormalTail?: boolean;
  mergedOpeningConflict?: boolean;
  coarse?: FormulaLunaStageFact | null;
  start?: FormulaLunaStageFact | null;
  end?: FormulaLunaStageFact | null;
}): string {
  return hash({
    method: FORMULA_LUNA_FINAL_METHOD,
    contentFingerprint: input.contentFingerprint,
    inputFingerprint: input.inputFingerprint,
    plannedLine: input.plannedLine,
    voice: input.voice,
    manualRange: input.manualRange,
    manualRangeRevision: input.manualRangeRevision,
    asrEvidence: formulaLunaAsrEvidenceIdentity(input.speech),
    provider: input.provider,
    videoStream: input.videoStream,
    ...(input.combinedObservationKey ? { combinedObservationKey: input.combinedObservationKey } : {}),
    ...(input.preserveFormalTail ? { formalTail: FORMAL_TAIL_POLICY } : {}),
    ...(input.mergedOpeningConflict ? { opening: MERGED_OPENING_POLICY } : {}),
    stages: [input.coarse, input.start, input.end].map(fact => fact?.cacheIdentity
      ? { stage: fact.cacheIdentity.stage, key: fact.cacheIdentity.key, status: fact.status }
      : null),
  });
}

export function formulaBoundaryFromFacts(facts: VideoAutomaticBoundaryFacts): VideoEffectiveBoundary {
  return readStoredVideoEffectiveBoundary({
    automaticFacts: facts,
    status: facts.status === 'complete' ? 'automatic' : 'incomplete',
    startUs: facts.renderRangeUs?.startUs ?? null,
    endUs: facts.renderRangeUs?.endUs ?? null,
    raw: null,
    corrections: facts.warnings,
  })!;
}

function sameBindingInputs(input: FormulaLunaBoundaryInput,
  existing: FormulaLunaBindingDecisionRecord, durationUs: number, visualRequired: boolean,
  combinedObservationKey?: string, preserveFormalTail = false): boolean {
  const facts = existing.facts;
  if (!isCurrentLunaFinalMethod(facts.cacheIdentity.method)) return false;
  if (existing.contentFingerprint !== input.contentFingerprint) return false;
  if (existing.inputFingerprint !== input.inputFingerprint) return false;
  const speechType = input.voice.status === 'yes' ? 'speech'
    : input.voice.status === 'no' ? 'non_speech' : 'unknown';
  const speechTypeSource = formulaLunaVoice(input.voice.status, input.voice.source).source;
  const asrReference = formulaLunaAsrReference(input.speechEntry);
  if (boundaryBindingInputMismatches(facts, {
    speechType,
    speechTypeSource,
    plannedLine: input.plannedLine,
    asrReference,
    manualRangeRevision: input.manualRangeRevision,
  }).length) return false;
  const methods = facts.cacheIdentity.methods;
  const expectedProvider = visualRequired
    ? methods.prompt === COMBINED_VISUAL_BOUNDARY_METHOD ? input.combinedObservation?.provider : input.stages?.provider
    : input.speechEntry?.status === 'transcribed' && input.speechEntry.transcriptionIdentity
      ? { id: `asr:${input.speechEntry.transcriptionIdentity.adapterVersion}`, model: input.speechEntry.transcriptionIdentity.model,
        executionScope: 'local' }
      : { id: 'none', model: 'none', executionScope: 'local' };
  if (expectedProvider && (facts.cacheIdentity.provider.id !== expectedProvider.id
    || facts.cacheIdentity.provider.model !== expectedProvider.model
    || facts.cacheIdentity.provider.executionScope !== expectedProvider.executionScope)) return false;
  if (facts.cacheIdentity.videoStream.durationUs !== durationUs) return false;
  if (factsUseFormalTailPolicy(facts) !== preserveFormalTail) return false;
  if (visualRequired) {
    const combined = facts.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD;
    if (combined && (!combinedObservationKey
      || combinedObservationKey !== facts.coarseLocation.reference?.cacheKey)) return false;
    const prompt = methods.prompt ?? '';
    if (!LUNA_ENDPOINT_CACHE_PROMPT_METHODS.includes(prompt)
      && !(combined && prompt === COMBINED_VISUAL_BOUNDARY_METHOD)) return false;
    if (methods.sampling !== LUNA_SAMPLING_METHOD
      || methods.parser !== LUNA_PARSER_METHOD) return false;
    const expectedCoarse = facts.coarseLocation.status === 'not_required' ? null
      : combined ? COMBINED_VISUAL_BOUNDARY_METHOD : LUNA_COARSE_METHOD;
    if (methods.coarse !== expectedCoarse) return false;
    for (const [review, method] of [[facts.startReview, methods.startReview], [facts.endReview, methods.endReview]] as const) {
      const combinedReview = review.method === COMBINED_VISUAL_BOUNDARY_METHOD
        || (review === facts.endReview && review.method === INLINE_FORMAL_TAIL_METHOD && review.keepFormalTail === true);
      const expected = review.status === 'not_required' ? null
        : combined && combinedReview ? review.method : LUNA_ENDPOINT_METHOD;
      if (method !== expected) return false;
    }
    if (methods.motion !== null && methods.motion !== LUNA_MOTION_METHOD) return false;
  } else if (methods.prompt !== null || methods.sampling !== null
    || methods.motion !== null || methods.parser !== null
    || methods.coarse !== null || methods.startReview !== null || methods.endReview !== null) {
    return false;
  }
  const expectedAsr = input.speechEntry?.status === 'transcribed'
    ? `${SOURCE_SPEECH_CLEAN_METHOD}+${input.speechEntry.transcriptionIdentity?.adapterVersion ?? 'manual'}` : null;
  if (methods.asr !== expectedAsr) return false;
  return true;
}

export interface FormulaLunaBoundaryInput {
  projectId: string;
  contentFingerprint: string;
  inputFingerprint: string;
  sourceName: string;
  logicalCode: string | null;
  plannedLine: string | null;
  durationUs: number;
  filePath: string;
  reviewInput?: () => import('./analysis-input.ts').AnalysisInput | undefined;
  resolveReviewPath?: () => Promise<string>;
  candidate: FormulaVerifiedCandidate;
  manualRange: EffectiveBoundaryManualRange | null;
  manualRangeRevision: number | null;
  manualRangeIssue: string | null;
  voice: EffectiveBoundaryVoice;
  speechEntry: FormulaSourceSpeechCache | null | undefined;
  speechConfigured: boolean;
  speechFailed: boolean;
  combinedObservation?: {
    analysisId: string;
    boundary: VideoCombinedBoundaryObservation;
    provider: VideoAutomaticBoundaryCacheIdentity['provider'];
    steadyEdges?: MaterialSteadyEdges;
    inlineFormalTail?: InlineFormalTailObservation;
  };
  allowFormalTail?: boolean;
  detectMergedOpeningConflict?: boolean;
  reviewRequestId?: string;
  stages: LunaBoundaryStages | null;
  existingDecision: FormulaLunaBindingDecisionRecord | null;
  cacheDir: string;
  signal: AbortSignal;
  callStage: <T>(operation: (stageSignal: AbortSignal) => Promise<T>,
    windowSignal?: AbortSignal, onTerminalFailure?: (error: unknown) => void) => Promise<T>;
  prepareTimeoutMs?: number;
  assertActive: () => void;
  assertCurrent: () => void;
  cachedStageExists: (fact: FormulaLunaStageFact) => boolean;
  onStage?: (fact: FormulaLunaStageFact, reused: boolean) => void;
}

export interface FormulaLunaBoundaryResult {
  decision: LunaMaterialBoundaryDecision;
  decisionKey: string;
  reused: boolean;
  prepared: LunaPreparedVideo | null;
  coarse: FormulaLunaStageFact | null;
  start: FormulaLunaStageFact | null;
  end: FormulaLunaStageFact | null;
  visualRequired: boolean;
  reusedStages: { coarse: boolean; start: boolean; end: boolean };
}

function failureDecision(input: FormulaLunaBoundaryInput, message: string,
  factsProvider: () => VideoAutomaticBoundaryCacheIdentity['provider'],
  streamTiming?: LunaVideoStreamTiming | null): FormulaLunaBoundaryResult {
  const speech = formulaLunaSpeech(input.speechEntry, {
    configured: input.speechConfigured,
    failed: input.speechFailed,
    hasAudio: input.candidate.media.hasAudio,
  });
  const provider = factsProvider();
  const videoStream = streamTiming ? {
    startUs: streamTiming.sourceStartUs,
    endUs: streamTiming.sourceEndUs,
    durationUs: streamTiming.durationUs,
    frameRate: streamTiming.frameRate,
    variableFrameRate: streamTiming.variableFrameRate,
  } : {
    startUs: 0,
    endUs: input.durationUs,
    durationUs: input.durationUs,
    frameRate: input.candidate.media.fps || null,
    variableFrameRate: null,
  };
  const cacheIdentity = {
    method: FORMULA_LUNA_FINAL_METHOD,
    projectTaskScope: formulaLunaProjectTaskScope(input.projectId),
    contentFingerprint: input.contentFingerprint,
    videoStream,
    provider,
    methods: {
      coarse: null, startReview: null, endReview: null, prompt: null,
      sampling: null, motion: null, parser: null, asr: speech.status === 'transcribed' ? SOURCE_SPEECH_CLEAN_METHOD : null,
    },
  };
  const coarseLocation = failedCoarse(message);
  const decision = decideLunaMaterialBoundary({
    manualRange: null,
    manualRangeRevision: input.manualRangeRevision,
    voice: input.voice,
    plannedLine: input.plannedLine,
    speech,
    videoStream: cacheIdentity.videoStream,
    cacheIdentity,
    coarseLocation,
    startReview: failedReview(message),
    endReview: failedReview(message),
  });
  return {
    decision,
    decisionKey: formulaLunaDecisionKey({
      contentFingerprint: input.contentFingerprint,
      inputFingerprint: input.inputFingerprint,
      plannedLine: input.plannedLine,
      voice: input.voice,
      manualRange: input.manualRange,
      manualRangeRevision: input.manualRangeRevision,
      speech: input.speechEntry,
      provider,
      videoStream: cacheIdentity.videoStream,
    }),
    reused: false,
    prepared: null,
    coarse: null,
    start: null,
    end: null,
    visualRequired: true,
    reusedStages: { coarse: false, start: false, end: false },
  };
}

function retryableRateLimit(fact: FormulaLunaStageFact): boolean {
  if (fact.status !== 'failed') return false;
  const message = fact.failure?.message ?? '';
  return /(^|\D)429(\D|$)|rate.?limit|too many requests|限流/i.test(message);
}

function combinedVisualStages(observation: NonNullable<FormulaLunaBoundaryInput['combinedObservation']>,
  timing: LunaVideoStreamTiming, preserveFormalTail: boolean, explicitReview: boolean): {
  coarse: VideoAutomaticBoundaryCoarseLocation;
  start: VideoAutomaticBoundaryReviewStage | null;
  end: VideoAutomaticBoundaryReviewStage | null;
} {
  const { boundary, analysisId } = observation;
  const { durationUs } = timing;
  const steady = observation.steadyEdges?.method === MATERIAL_STEADY_EDGE_METHOD ? observation.steadyEdges : null;
  const firstRoundTail = preserveFormalTail && boundary.continuous === true
    && boundary.end.certainty === 'clear' && boundary.end.timeUs === durationUs && boundary.end.reason.trim()
    ? readInlineFormalTail(observation.inlineFormalTail, timing.sourceStartUs, durationUs) : null;
  const method = COMBINED_VISUAL_BOUNDARY_METHOD;
  const reference = { kind: 'visual_analysis' as const, method,
    cacheKey: hash([analysisId, observation.provider, boundary, ...(steady ? [steady] : []),
      ...(firstRoundTail ? [observation.inlineFormalTail] : [])]) };
  const point = (timeUs: number | null | undefined) => typeof timeUs === 'number' && Number.isSafeInteger(timeUs)
    && timeUs >= 0 && timeUs <= durationUs ? timeUs : null;
  const startUs = point(boundary.start?.timeUs);
  const endUs = point(boundary.end?.timeUs);
  const resolved = (side: 'start' | 'end', endpointUs: number | null): VideoAutomaticBoundaryReviewStage | null => {
    const edge = boundary[side];
    if (endpointUs === null || !edge?.reason?.trim()) return null;
    if (side === 'end' && preserveFormalTail && endpointUs === durationUs) {
      return firstRoundTail && !explicitReview ? { status: 'complete', method: INLINE_FORMAL_TAIL_METHOD, endpointUs,
        keepFormalTail: true, reference: { ...reference, method: INLINE_FORMAL_TAIL_METHOD },
        windowUs: firstRoundTail.windowUs, message: firstRoundTail.reason } : null;
    }
    const local = side === 'start' ? steady?.head : steady?.tail;
    const localUs = point(local?.timeUs);
    const agrees = boundary.continuous === true && (edge.certainty === 'clear' || edge.sparseClaim === true)
      && local?.reason === 'occlusion' && local.samples >= 3 && localUs !== null && localUs > 0 && localUs < durationUs
      && endpointUs > 0 && endpointUs < durationUs && Math.abs(endpointUs - localUs) <= 350_000;
    if (agrees) return { status: 'complete', method, endpointUs: localUs, reference,
      windowUs: { startUs: 0, endUs: durationUs }, message: '本机连续黑场边缘与宫格观察一致。' + edge.reason };
    if (edge.certainty !== 'clear') return null;
    return { status: 'complete', method, endpointUs, reference,
      windowUs: { startUs: 0, endUs: durationUs }, message: edge.reason };
  };
  const start = resolved('start', startUs);
  const end = resolved('end', endUs);
  const reversed = (startUs ?? 0) >= (endUs ?? durationUs);
  const rangeUs = {
    startUs: start?.endpointUs ?? (reversed ? 0 : startUs ?? 0),
    endUs: end?.endpointUs ?? (steady?.tail?.reason === 'motion' && point(steady.tail.timeUs) !== null
      ? steady.tail.timeUs : reversed ? durationUs : endUs ?? durationUs),
  };
  if (boundary.continuous !== true || rangeUs.endUs <= rangeUs.startUs) {
    return {
      coarse: { status: 'pending', method, rangeUs: null, reference,
        rangeStatus: boundary.continuous === false ? 'no_usable' : 'uncertain',
        message: boundary.continuous === false ? '画面分析发现中间有不可用画面，需手动设置连续的有效片段'
          : '画面分析缺少连续有效片段的依据' },
      start, end,
    };
  }
  return {
    coarse: { status: 'complete', method, rangeUs, reference,
      rangeStatus: start && end ? 'confident' : 'uncertain', message: null },
    start, end,
  };
}

/**
 * Run one material's boundary inside the existing explicit-analysis run.
 * Cache hits never call the provider; each endpoint can succeed or fail independently.
 */
export async function runFormulaLunaBoundary(input: FormulaLunaBoundaryInput): Promise<FormulaLunaBoundaryResult> {
  input.signal.throwIfAborted();
  input.assertActive();
  input.assertCurrent();
  const speech = formulaLunaSpeech(input.speechEntry, {
    configured: input.speechConfigured,
    failed: input.speechFailed,
    hasAudio: input.candidate.media.hasAudio,
  });
  function prepareLocally<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = input.prepareTimeoutMs === undefined ? input.signal
      : AbortSignal.any([input.signal, AbortSignal.timeout(input.prepareTimeoutMs)]);
    return withMediaLane('analysis', () => waitForLunaStage(operation(signal), signal), signal);
  }
  let streamTiming: LunaVideoStreamTiming;
  try {
    streamTiming = await prepareLocally(signal => probeLunaVideoStreamTiming({ filePath: input.filePath, signal }));
  } catch (error) {
    input.signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    return failureDecision(input, `Luna 视频流时长核验失败：${message}`, () => boundaryProvider({
      stages: input.stages, existing: input.existingDecision, speech: input.speechEntry, visualRequired: false,
    }));
  }
  if (input.manualRange) {
    const provider = boundaryProvider({
      stages: input.stages, existing: input.existingDecision, speech: input.speechEntry, visualRequired: false,
    });
    const videoStream = {
      startUs: streamTiming.sourceStartUs,
      endUs: streamTiming.sourceEndUs,
      durationUs: streamTiming.durationUs,
      frameRate: streamTiming.frameRate,
      variableFrameRate: streamTiming.variableFrameRate,
    };
    const cacheIdentity = {
      method: FORMULA_LUNA_FINAL_METHOD,
      projectTaskScope: formulaLunaProjectTaskScope(input.projectId),
      contentFingerprint: input.contentFingerprint,
      videoStream,
      provider,
      methods: {
        coarse: null, startReview: null, endReview: null, prompt: null,
        sampling: null, motion: null, parser: null,
        asr: speech.status === 'transcribed' ? SOURCE_SPEECH_CLEAN_METHOD : null,
      },
    };
    const decision = decideLunaMaterialBoundary({
      manualRange: input.manualRange,
      manualRangeRevision: input.manualRangeRevision,
      voice: input.voice,
      plannedLine: input.plannedLine,
      speech,
      videoStream,
      cacheIdentity,
      coarseLocation: notRequiredCoarse('人工有效片段优先，不调用 Luna'),
      startReview: notRequiredReview('人工有效片段优先'),
      endReview: notRequiredReview('人工有效片段优先'),
    });
    return {
      decision,
      decisionKey: formulaLunaDecisionKey({
        contentFingerprint: input.contentFingerprint, inputFingerprint: input.inputFingerprint,
        plannedLine: input.plannedLine, voice: input.voice, manualRange: input.manualRange,
        manualRangeRevision: input.manualRangeRevision, speech: input.speechEntry, provider, videoStream,
      }),
      reused: false,
      prepared: null,
      coarse: null,
      start: null,
      end: null,
      visualRequired: false,
      reusedStages: { coarse: false, start: false, end: false },
    };
  }
  if (input.manualRangeIssue) {
    return failureDecision(input, input.manualRangeIssue, () => boundaryProvider({
      stages: input.stages, existing: input.existingDecision, speech: input.speechEntry, visualRequired: false,
    }), streamTiming);
  }

  const commandRead = commands(speech, streamTiming.durationUs, input.plannedLine);
  const strictCommands = commandRead.valid ? commandRead : { valid: false, start: null, end: null };
  const firstVisual = input.combinedObservation?.boundary;
  const mergedOpeningConflict = Boolean(input.detectMergedOpeningConflict && input.voice.status === 'no'
    && firstVisual?.method === COMBINED_VISUAL_BOUNDARY_METHOD && firstVisual.continuous === true
    && firstVisual.start.certainty === 'clear' && firstVisual.start.reason.trim()
    && mergedCountdownConflictsWithVisualStart(strictCommands.start, speech.words ?? [], firstVisual.start.timeUs));
  const edgesNeeded = input.voice.status === 'no'
    ? lunaReviewEdgesNeeded({
      startCommandControlled: Boolean(strictCommands.start),
      endCommandControlled: Boolean(strictCommands.end),
    })
    : [];
  const visualRequired = input.voice.status === 'no'
    && (!strictCommands.valid || (!strictCommands.start || !strictCommands.end));
  const tailKeepEnabled = Boolean(input.allowFormalTail && edgesNeeded.includes('tail'));
  const combinedVisual = visualRequired && input.combinedObservation?.boundary.method === COMBINED_VISUAL_BOUNDARY_METHOD
    ? combinedVisualStages(input.combinedObservation, streamTiming, tailKeepEnabled, Boolean(input.reviewRequestId)) : null;
  // 画面观察既没有连续有效片段、也没有明确内部废片、也没有任何一端的明确依据时，
  // 它不能替代 Luna 逐阶段复核；否则这一条素材会既没有粗定位、也没有端点复核。
  // 只要它给出了范围、明确内部废片（no_usable）或某一端的明确结论，就按它的证据分流（含 needs_manual）。
  const combined = combinedVisual
    && (combinedVisual.coarse.rangeUs || combinedVisual.coarse.rangeStatus === 'no_usable'
      || combinedVisual.start || combinedVisual.end)
    ? combinedVisual : null;
  const edgesToReview = !combined ? edgesNeeded
    : combined.coarse.rangeStatus === 'no_usable' ? []
    : input.reviewRequestId ? edgesNeeded
    : edgesNeeded.filter(edge => edge === 'head' ? !combined.start : !combined.end);
  const combinedOnlyProvider = combined && edgesToReview.length === 0 ? input.combinedObservation?.provider : undefined;
  const existing = input.existingDecision;
  const facts = existing?.facts;
  const audioChanged = Boolean(facts && speech.status !== 'transcribed' && facts.audio.status !== speech.status);
  // 旧结果没有原声缓存（失败、待处理或未配置）时，状态变化不改变已完成的视觉请求输入。
  const refreshLocalAudio = !input.speechEntry && facts?.route === 'non_speech_visual_inset'
    && ['failed', 'pending', 'unconfigured'].includes(facts.audio.status);
  if (!input.reviewRequestId && existing && facts && (facts.status === 'complete' || facts.status === 'needs_manual')
    && (facts.cacheIdentity.methods.opening === MERGED_OPENING_POLICY) === mergedOpeningConflict
    && (!audioChanged || refreshLocalAudio)
    && sameBindingInputs(input, existing, streamTiming.durationUs, visualRequired,
      combined?.coarse.reference?.cacheKey, tailKeepEnabled)) {
    const currentFacts = audioChanged ? refreshVisualBoundaryAudio(facts, speech) : facts;
    const decision: LunaMaterialBoundaryDecision = {
      kind: 'automatic',
      status: facts.status,
      route: facts.route,
      reviewedRangeUs: facts.reviewedRangeUs,
      finalRangeUs: facts.finalRangeUs,
      renderRangeUs: facts.renderRangeUs,
      facts: currentFacts,
      pendingReasons: [...currentFacts.pendingReasons],
      warnings: [...currentFacts.warnings],
    };
    return {
      decision,
      decisionKey: existing.decisionKey,
      reused: !audioChanged,
      prepared: null,
      coarse: null,
      start: null,
      end: null,
      visualRequired,
      reusedStages: {
        coarse: facts.coarseLocation.method === LUNA_COARSE_METHOD && (facts.coarseLocation.status === 'complete'
          || facts.coarseLocation.status === 'pending'
            && facts.coarseLocation.rangeStatus === 'uncertain'
            && Boolean(facts.coarseLocation.rangeUs)),
        start: facts.startReview.status === 'complete' && facts.startReview.method === LUNA_ENDPOINT_METHOD,
        end: facts.endReview.status === 'complete' && facts.endReview.method === LUNA_ENDPOINT_METHOD,
      },
    };
  }

  let reviewPath = input.filePath;
  let prepared: LunaPreparedVideo | null = null;
  let preparationIssue: string | null = null;
  const assertSourceUnchanged = () => {
    if (!prepared) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(reviewPath);
    } catch {
      throw new Error('原片在 Luna 分析期间已不可用，本次边界结果未保存');
    }
    if (stat.size !== prepared.source.size || stat.mtimeMs !== prepared.source.mtimeMs) {
      throw new Error('原片在 Luna 分析期间发生变化，本次边界结果未保存');
    }
  };
  if (visualRequired && (!combined || edgesToReview.length > 0)) {
    if (!input.stages && !combined) {
      return failureDecision(input, '缺少 Luna 画面复核服务；请选择支持图片输入的模型后重试',
        () => boundaryProvider({ stages: null, existing: input.existingDecision, speech: input.speechEntry, visualRequired: true }),
        streamTiming);
    }
    const stages = input.stages;
    if (stages) {
      reviewPath = await input.resolveReviewPath?.() ?? input.filePath;
      try {
        prepared = await prepareLocally(signal => stages.prepareVideo({ filePath: reviewPath, signal }));
        const review = input.reviewInput?.();
        const clock = review?.clock;
        if (clock) {
          // Keep proxy packet PTS and time base for seeking, label model frames on the original timeline.
          if (prepared.frames.length !== clock.evidence.frames) throw new Error('复核帧时间映射不完整，请重新准备代理');
          prepared = { ...prepared, analysisProfile: review.evidence.profile,
            timing: { ...prepared.timing, durationUs: clock.timing.durationUs },
            frames: prepared.frames.map(frame => ({ ...frame, timeUs: clock.toOriginal(frame.timeUs) })) };
        }
      } catch (error) {
        prepared = null;
        input.signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        preparationIssue = `Luna 原片时间核验失败：${message}`;
        if (!combined) return failureDecision(input, preparationIssue,
          () => boundaryProvider({ stages, existing: input.existingDecision, speech: input.speechEntry, visualRequired: true }),
          streamTiming);
      }
      input.signal.throwIfAborted();
      input.assertActive();
      input.assertCurrent();
      assertSourceUnchanged();
    } else {
      preparationIssue = '缺少 Luna 端点复核服务；请选择支持图片输入的模型后重试';
    }
  }

  let coarseFact: LunaCoarseStageFact | null = null;
  let startFact: LunaEndpointStageFact | null = null;
  let endFact: LunaEndpointStageFact | null = null;
  const reusedStages = { coarse: false, start: false, end: false };
  const speechReference = formulaLunaSpeechReference(input.speechEntry);
  const asrEvidenceIdentityJson = formulaLunaAsrEvidenceIdentity(input.speechEntry);

  async function invokeStage<T extends FormulaLunaStageFact>(
    operation: (stageSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    let last: T | null = null;
    try {
      return await input.callStage(async stageSignal => {
        const fact = await waitForLunaStage(operation(stageSignal), stageSignal);
        assertSourceUnchanged();
        last = fact;
        if (retryableRateLimit(fact)) {
          throw new Error(fact.failure?.message ?? 'Luna 阶段触发限流');
        }
        return fact;
      });
    } catch (error) {
      input.signal.throwIfAborted();
      if (last) return last;
      throw error;
    }
  }

  if (visualRequired && prepared && input.stages) {
    const stageInput = {
      prepared,
      cacheDir: input.cacheDir,
      projectTaskScope: formulaLunaProjectTaskScope(input.projectId),
      contentFingerprint: input.contentFingerprint,
      sourceName: input.sourceName,
      logicalCode: input.logicalCode,
      speechReference,
      asrEvidenceIdentityJson,
      asrCleaningMethod: input.speechEntry ? SOURCE_SPEECH_CLEAN_METHOD : null,
    };
    const stages = input.stages;
    if (!combined) {
      const coarse = stages.schedulesCoarseRequests
        ? await waitForLunaStage(stages.locateCoarse({
          ...stageInput,
          signal: input.signal,
          callRequest: (operation, windowSignal, onTerminalFailure) => input.callStage(
            stageSignal => waitForLunaStage(operation(stageSignal), stageSignal), windowSignal, onTerminalFailure,
          ),
        }), input.signal)
        : await invokeStage(stageSignal => stages.locateCoarse({ ...stageInput, signal: stageSignal }));
      if (coarse.stage !== 'coarse') throw new Error('Luna 粗定位返回了错误的阶段类型');
      coarseFact = coarse;
      input.signal.throwIfAborted();
      input.assertActive();
      input.assertCurrent();
      assertSourceUnchanged();
      reusedStages.coarse = input.cachedStageExists(coarseFact);
      input.onStage?.(coarseFact, reusedStages.coarse);
    }

    const coarseRange = combined?.coarse.rangeUs ?? coarseFact?.evidence?.rangeUs;
    if (coarseRange) {
      // The caller can clean up the binding's frame directory once both workers settle.
      const reviews = await Promise.allSettled(edgesToReview.map(async edge => {
        const reviewInput = {
          ...stageInput,
          edge,
          candidateUs: edge === 'head' ? coarseRange.startUs : coarseRange.endUs,
          reviewRequestId: input.reviewRequestId,
        };
        let fact: LunaEndpointStageFact;
        try {
          fact = await invokeStage(stageSignal => stages.reviewEndpoint({ ...reviewInput, signal: stageSignal }));
        } catch (error) {
          const failure = error instanceof Error && error.name === 'TimeoutError'
            ? new Error('Luna 端点复核超时，可重试', { cause: error }) : error;
          fact = failedLunaEndpointStageFact(reviewInput, stages.provider, failure);
        }
        input.signal.throwIfAborted();
        input.assertActive();
        input.assertCurrent();
        assertSourceUnchanged();
        const reused = input.cachedStageExists(fact);
        input.onStage?.(fact, reused);
        return { edge, fact, reused };
      }));
      for (const review of reviews) {
        if (review.status === 'rejected') throw review.reason;
        const { edge, fact, reused } = review.value;
        if (edge === 'head') startFact = fact;
        else endFact = fact;
        reusedStages[edge === 'head' ? 'start' : 'end'] = reused;
      }
    }
  }

  assertSourceUnchanged();
  const provider = combinedOnlyProvider ?? boundaryProvider({
    stages: input.stages,
    existing: input.existingDecision,
    speech: input.speechEntry,
    visualRequired,
  });
  const videoStream = prepared && !input.reviewInput?.()?.clock ? {
    startUs: prepared.timing.sourceStartUs,
    endUs: prepared.timing.sourceEndUs,
    durationUs: prepared.timing.durationUs,
    frameRate: prepared.timing.frameRate,
    variableFrameRate: prepared.timing.variableFrameRate,
  } : {
    startUs: streamTiming.sourceStartUs,
    endUs: streamTiming.sourceEndUs,
    durationUs: streamTiming.durationUs,
    frameRate: streamTiming.frameRate,
    variableFrameRate: streamTiming.variableFrameRate,
  };
  const priorVisualCoarse = !visualRequired && input.voice.status === 'yes'
    && input.existingDecision?.facts.coarseLocation.status === 'complete'
    ? input.existingDecision.facts.coarseLocation : null;
  const coarseLocation = visualRequired
    ? combined?.coarse ?? (coarseFact ? lunaCoarseLocationFact(coarseFact) : failedCoarse('Luna 粗定位未返回结果'))
    : priorVisualCoarse ?? notRequiredCoarse(input.voice.status === 'no'
      ? '两端均由完整现场口令确定，跳过画面粗定位'
      : '当前分流不需要 Luna 视觉阶段');
  const missingReview = (message: string): VideoAutomaticBoundaryReviewStage => combined?.coarse.message
    ? { status: 'pending', method: null, windowUs: null, endpointUs: null, reference: null,
      message: combined.coarse.message }
    : failedReview(preparationIssue ?? message);
  const startReview = edgesNeeded.includes('head')
    ? (input.reviewRequestId ? null : combined?.start) ?? (startFact ? lunaReviewStageFact(startFact) : missingReview('入点复核未返回结果'))
    : notRequiredReview(strictCommands.start
      ? '开拍口令已确定入点'
      : '当前分流不需要入点视觉复核');
  const endReview = edgesNeeded.includes('tail')
    ? (input.reviewRequestId ? null : combined?.end) ?? (endFact ? lunaReviewStageFact(endFact, tailKeepEnabled) : missingReview('出点复核未返回结果'))
    : notRequiredReview(strictCommands.end
      ? '停拍口令已确定出点'
      : '当前分流不需要出点视觉复核');
  const cacheIdentity: VideoAutomaticBoundaryCacheIdentity = {
    method: FORMULA_LUNA_FINAL_METHOD,
    projectTaskScope: formulaLunaProjectTaskScope(input.projectId),
    contentFingerprint: input.contentFingerprint,
    reviewEvidence: input.reviewInput?.()?.evidence,
    videoStream,
    provider,
    methods: {
      coarse: combined?.coarse.method ?? coarseFact?.method ?? null,
      startReview: startReview.status === 'complete' ? startReview.method : startFact?.method ?? null,
      endReview: endReview.status === 'complete' ? endReview.method : endFact?.method ?? null,
      prompt: !visualRequired ? null : combined && edgesToReview.length === 0
        ? COMBINED_VISUAL_BOUNDARY_METHOD : LUNA_ENDPOINT_PROMPT_METHOD,
      sampling: visualRequired ? LUNA_SAMPLING_METHOD : null,
      motion: startFact || endFact ? LUNA_MOTION_METHOD : null,
      parser: visualRequired ? LUNA_PARSER_METHOD : null,
      asr: speech.status === 'transcribed' ? `${SOURCE_SPEECH_CLEAN_METHOD}+${input.speechEntry?.transcriptionIdentity?.adapterVersion ?? 'manual'}` : null,
      ...(tailKeepEnabled ? { formalTail: FORMAL_TAIL_POLICY } : {}),
      ...(mergedOpeningConflict ? { opening: MERGED_OPENING_POLICY } : {}),
    },
  };
  const decision = decideLunaMaterialBoundary({
    manualRange: input.manualRange,
    manualRangeRevision: input.manualRangeRevision,
    voice: input.voice,
    plannedLine: input.plannedLine,
    speech,
    videoStream,
    cacheIdentity,
    coarseLocation,
    startReview,
    endReview,
  });
  const decisionKey = formulaLunaDecisionKey({
    contentFingerprint: input.contentFingerprint,
    inputFingerprint: input.inputFingerprint,
    plannedLine: input.plannedLine,
    voice: input.voice,
    manualRange: input.manualRange,
    manualRangeRevision: input.manualRangeRevision,
    speech: input.speechEntry,
    provider,
    videoStream,
    combinedObservationKey: combined?.coarse.reference?.cacheKey,
    preserveFormalTail: tailKeepEnabled,
    mergedOpeningConflict,
    coarse: coarseFact,
    start: startFact,
    end: endFact,
  });
  return {
    decision,
    decisionKey,
    reused: false,
    prepared,
    coarse: coarseFact,
    start: startFact,
    end: endFact,
    visualRequired,
    reusedStages,
  };
}
