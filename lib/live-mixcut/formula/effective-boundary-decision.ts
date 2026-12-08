import {
  MIN_EFFECTIVE_RANGE_FRAMES,
  alignRangeInwardToFrames,
} from '../../media-core/render-contract.ts';
import type {
  BoundaryAudioStatus,
  BoundarySpeech,
  VideoAutomaticBoundaryCacheIdentity,
  VideoAutomaticBoundaryCoarseLocation,
  VideoAutomaticBoundaryFacts,
  VideoAutomaticBoundaryRange,
  VideoAutomaticBoundaryReference,
  VideoAutomaticBoundaryReviewStage,
  VideoAutomaticBoundaryRoute,
  VideoAutomaticBoundarySpeechTypeSource,
} from '../../media-core/effective-boundary-policy.ts';
import { COMBINED_VISUAL_BOUNDARY_METHOD, MERGED_OPENING_POLICY, hasFormalTailReviewReference,
  readBoundaryFilmingCommands } from '../../media-core/effective-boundary-policy.ts';
import { FORMAL_TAIL_POLICY, INLINE_FORMAL_TAIL_METHOD } from '../../media-core/luna-boundary/formal-tail.ts';
import {
  BOUNDARY_SPEECH_HEAD_MARGIN_US,
  SOURCE_SPEECH_CLEAN_METHOD,
  cleanSourceSpeech,
  cleanedSourceSpeechRange,
} from '../source-speech-clean.ts';
import { SPEECH_MARGIN_US } from '../scheduling/types.ts';
import { AUTOMATIC_BOUNDARY_INPUTS_METHOD } from './boundary-inputs.ts';

const MANDATORY_VISUAL_INSET_US = 1_000_000;
export const MERGED_OPENING_REVIEW_REASON = '在线识别把倒数和开拍词合在一个时间块内，画面较早已进入展示，请确认人工入点';

/**
 * 入点是否再加固定一秒。
 *
 * 入点不同：模型给出明确正式起幅（`trim` 到某个正时间点，或保守合成到某个正端点）时，
 * 该点本身就是裁切答案，再加一秒会切掉正式内容。只有复核落到素材 0 秒边沿
 * （`keep_edge`，含不可再细化的极小值）时，才需要固定内缩补足开头预卷。
 */
function startInsetUs(review: VideoAutomaticBoundaryReviewStage, basisUs: number | null): number {
  if (basisUs === null || basisUs <= 0) return MANDATORY_VISUAL_INSET_US;
  return 0;
}

export interface EffectiveBoundaryManualRange {
  startUs: number;
  endUs: number;
}

export interface EffectiveBoundaryVoice {
  status: 'yes' | 'no' | 'unknown';
  source: VideoAutomaticBoundarySpeechTypeSource;
}

export interface EffectiveBoundarySpeech {
  status: BoundaryAudioStatus;
  text?: string;
  words?: Array<{ text: string; startUs: number; endUs: number }>;
  reference?: VideoAutomaticBoundaryReference | null;
  commandReference?: VideoAutomaticBoundaryReference | null;
  message?: string | null;
}

export interface DecideLunaMaterialBoundaryInput {
  manualRange?: EffectiveBoundaryManualRange | null;
  manualRangeRevision?: number | null;
  voice: EffectiveBoundaryVoice;
  plannedLine?: string | null;
  speech?: EffectiveBoundarySpeech | null;
  /**
   * Real decoded video stream. `startUs/endUs` retain source PTS for audit;
   * all evidence and output ranges use elapsed media time `0..durationUs`.
   */
  videoStream: VideoAutomaticBoundaryCacheIdentity['videoStream'];
  cacheIdentity: Omit<VideoAutomaticBoundaryCacheIdentity, 'videoStream'>;
  coarseLocation: VideoAutomaticBoundaryCoarseLocation;
  startReview: VideoAutomaticBoundaryReviewStage;
  endReview: VideoAutomaticBoundaryReviewStage;
}

export interface LunaMaterialBoundaryDecision {
  kind: 'manual' | 'automatic';
  status: 'complete' | 'needs_evidence' | 'needs_manual' | 'failed';
  route: 'manual' | VideoAutomaticBoundaryRoute;
  reviewedRangeUs: VideoAutomaticBoundaryRange | null;
  finalRangeUs: VideoAutomaticBoundaryRange | null;
  renderRangeUs: VideoAutomaticBoundaryRange | null;
  facts: VideoAutomaticBoundaryFacts | null;
  pendingReasons: string[];
  warnings: string[];
}

function validIntegerRange(range: unknown): range is EffectiveBoundaryManualRange {
  if (!range || typeof range !== 'object') return false;
  const value = range as Partial<EffectiveBoundaryManualRange>;
  return Number.isSafeInteger(value.startUs) && Number.isSafeInteger(value.endUs)
    && value.startUs! >= 0 && value.endUs! > value.startUs!;
}

/** Align an exact decision range inward to complete 25 fps output frames. */
export function alignEffectiveBoundaryRange(
  range: EffectiveBoundaryManualRange | null | undefined,
  durationUs: number,
  minFrames = MIN_EFFECTIVE_RANGE_FRAMES,
): VideoAutomaticBoundaryRange | null {
  return alignRangeInwardToFrames(validIntegerRange(range) ? range : null, durationUs, minFrames);
}

function manualDecision(
  input: DecideLunaMaterialBoundaryInput,
): LunaMaterialBoundaryDecision {
  const durationUs = input.videoStream.durationUs;
  const valid = validIntegerRange(input.manualRange) && input.manualRange.endUs <= durationUs;
  const renderRangeUs = valid ? alignEffectiveBoundaryRange(input.manualRange, durationUs) : null;
  if (!valid || !renderRangeUs) {
    return {
      kind: 'manual',
      status: 'needs_manual',
      route: 'manual',
      reviewedRangeUs: null,
      finalRangeUs: valid ? input.manualRange! : null,
      renderRangeUs: null,
      facts: null,
      pendingReasons: [
        valid ? `人工有效片段不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`
          : '人工有效片段超出真实视频流或起止顺序非法',
      ],
      warnings: [],
    };
  }
  return {
    kind: 'manual',
    status: 'complete',
    route: 'manual',
    reviewedRangeUs: null,
    finalRangeUs: { ...input.manualRange! },
    renderRangeUs,
    facts: null,
    pendingReasons: [],
    warnings: [],
  };
}

function audioFact(speech: EffectiveBoundarySpeech | null | undefined): VideoAutomaticBoundaryFacts['audio'] {
  const status = speech?.status ?? 'pending';
  const messages: Record<BoundaryAudioStatus, string> = {
    transcribed: '已识别声音',
    no_speech: '已检查声音，未检测到人声',
    no_audio_stream: '没有音轨；视觉边界可单独使用',
    unconfigured: '声音未确认：未配置识别，视觉结果可单独使用',
    pending: '声音未确认：识别待完成',
    failed: '声音检查失败；视觉边界成功仍可保留并重试',
    invalid_timestamps: '声音时间戳无效，不能用于边界',
  };
  return {
    status,
    checked: status === 'transcribed' || status === 'no_speech' || status === 'invalid_timestamps',
    reference: speech?.reference ?? null,
    message: speech?.message ?? messages[status],
  };
}

function asrFact(speech: EffectiveBoundarySpeech | null | undefined): VideoAutomaticBoundaryFacts['asr'] {
  const status = speech?.status ?? 'pending';
  const mapped: VideoAutomaticBoundaryFacts['asr']['status'] = status === 'transcribed' || status === 'no_speech'
    ? 'complete'
    : status === 'no_audio_stream' ? 'not_applicable' : status;
  return {
    status: mapped,
    reference: speech?.reference ?? null,
    wordRangeUs: null,
    cleaned: null,
    message: speech?.message ?? null,
  };
}

function bindingInputs(input: DecideLunaMaterialBoundaryInput): VideoAutomaticBoundaryFacts['bindingInputs'] {
  return {
    method: AUTOMATIC_BOUNDARY_INPUTS_METHOD,
    speechType: input.voice.status === 'yes' ? 'speech'
      : input.voice.status === 'no' ? 'non_speech' : 'unknown',
    speechTypeSource: input.voice.source,
    plannedLine: input.plannedLine?.trim() ? input.plannedLine : null,
    asrCleaningMethod: input.voice.status === 'yes' ? SOURCE_SPEECH_CLEAN_METHOD : null,
    manualRangeRevision: input.manualRangeRevision ?? null,
  };
}

function completeReview(
  review: VideoAutomaticBoundaryReviewStage,
  field: 'start' | 'end',
  durationUs: number,
): string | null {
  if (review.status !== 'complete') return `${field === 'start' ? '入点' : '出点'}复核未完成`;
  if (!Number.isSafeInteger(review.endpointUs)) return `${field === 'start' ? '入点' : '出点'}复核缺少合法端点`;
  if ((review.endpointUs as number) < 0 || (review.endpointUs as number) > durationUs) {
    return `${field === 'start' ? '入点' : '出点'}复核超出真实视频流`;
  }
  if (review.resolution === 'bounded_uncertainty') {
    const uncertainty = review.uncertaintyUs;
    if (!uncertainty || !Number.isSafeInteger(uncertainty.startUs) || !Number.isSafeInteger(uncertainty.endUs)
      || uncertainty.startUs < 0 || uncertainty.endUs < uncertainty.startUs || uncertainty.endUs > durationUs) {
      return `${field === 'start' ? '入点' : '出点'}保守复核缺少合法不确定区间`;
    }
    const expected = field === 'start' ? uncertainty.endUs : uncertainty.startUs;
    if (review.endpointUs !== expected) {
      return `${field === 'start' ? '入点' : '出点'}保守复核端点与不确定区间不一致`;
    }
  }
  const window = review.windowUs;
  if (!window || !Number.isSafeInteger(window.startUs) || !Number.isSafeInteger(window.endUs)
    || window.startUs < 0 || window.endUs <= window.startUs || window.endUs > durationUs
    || (review.endpointUs as number) < window.startUs || (review.endpointUs as number) > window.endUs) {
    return `${field === 'start' ? '入点' : '出点'}复核端点不在取证窗口内`;
  }
  if (!review.reference) return `${field === 'start' ? '入点' : '出点'}复核缺少证据引用`;
  if (!review.method?.trim()) return `${field === 'start' ? '入点' : '出点'}复核缺少方法版本`;
  return null;
}

function automaticDecision(
  input: DecideLunaMaterialBoundaryInput,
  base: Pick<LunaMaterialBoundaryDecision, 'status' | 'route' | 'reviewedRangeUs' | 'finalRangeUs'
    | 'renderRangeUs' | 'pendingReasons' | 'warnings'>,
  factsOverrides: Pick<VideoAutomaticBoundaryFacts, 'coarseLocation' | 'startReview' | 'endReview'
    | 'asr' | 'commands' | 'edges' | 'audio' | 'failure'>,
): LunaMaterialBoundaryDecision {
  const facts: VideoAutomaticBoundaryFacts = {
    method: 'luna-boundary-facts/1',
    status: base.status,
    route: base.route as VideoAutomaticBoundaryRoute,
    durationUs: input.videoStream.durationUs,
    coarseLocation: factsOverrides.coarseLocation,
    startReview: factsOverrides.startReview,
    endReview: factsOverrides.endReview,
    reviewedRangeUs: base.reviewedRangeUs,
    asr: factsOverrides.asr,
    commands: factsOverrides.commands,
    edges: factsOverrides.edges,
    finalRangeUs: base.finalRangeUs,
    renderRangeUs: base.renderRangeUs,
    audio: factsOverrides.audio,
    pendingReasons: base.pendingReasons,
    warnings: base.warnings,
    failure: factsOverrides.failure,
    cacheIdentity: { ...input.cacheIdentity, videoStream: { ...input.videoStream } },
    bindingInputs: bindingInputs(input),
  };
  return {
    kind: 'automatic',
    ...base,
    facts,
  };
}

function pendingEdge(
  reason: string,
  field: 'start' | 'end',
): VideoAutomaticBoundaryFacts['edges']['start'] {
  return {
    source: 'visual_review_inset',
    status: 'pending',
    basisUs: null,
    offsetUs: field === 'start' ? 1_000_000 : -1_000_000,
    finalUs: null,
    reference: null,
    reason,
  };
}

function coarseLocationIssue(
  coarse: DecideLunaMaterialBoundaryInput['coarseLocation'],
  durationUs: number,
): string | null {
  const range = coarse.rangeUs;
  const usableStatus = coarse.status === 'complete'
    || coarse.status === 'pending' && coarse.rangeStatus === 'uncertain';
  if (!usableStatus || !range
    || !Number.isSafeInteger(range.startUs) || !Number.isSafeInteger(range.endUs)
    || range.startUs < 0 || range.endUs <= range.startUs || range.endUs > durationUs
    || !coarse.method?.trim() || !coarse.reference) {
    if (coarse.message?.trim()) return coarse.message.trim();
    return coarse.method === COMBINED_VISUAL_BOUNDARY_METHOD
      ? '缺少连续有效片段的画面证据' : '缺少完整 Luna 粗定位证据';
  }
  return null;
}

function coarseLocationWarning(
  coarse: DecideLunaMaterialBoundaryInput['coarseLocation'],
): string | null {
  return coarse.status === 'pending' && coarse.rangeStatus === 'uncertain' && coarse.rangeUs
    ? coarse.message ?? 'Luna 粗定位状态不确定；范围仅用于定位端点复核，不直接作为最终边界'
    : null;
}

function visualStartBasis(review: VideoAutomaticBoundaryReviewStage): {
  basisUs: number | null;
  warning: string | null;
} {
  const endpointUs = Number.isSafeInteger(review.endpointUs) ? review.endpointUs : null;
  // 入点偏移只在复核落到素材 0 秒边沿时才是固定一秒，因此这里保留模型给出的
  // 正式起幅本身，不再把它折叠回 0 秒；折叠会让不足一秒的细化被重复内缩。
  return { basisUs: endpointUs, warning: null };
}

function boundedReviewWarnings(
  review: VideoAutomaticBoundaryReviewStage,
  field: 'start' | 'end',
): string[] {
  if (review.resolution !== 'bounded_uncertainty' && review.resolution !== 'observed_formal_edge') return [];
  if (review.message?.trim()) return [review.message];
  const range = review.uncertaintyUs;
  const interval = range ? `${(range.startUs / 1_000_000).toFixed(3)}–${(range.endUs / 1_000_000).toFixed(3)}s` : '';
  return [`${field === 'start' ? '入点' : '出点'}复核不确定；已按相邻清晰状态保守合成端点${interval ? `（${interval}）` : ''}`];
}

function reviewEdgeReason(
  review: VideoAutomaticBoundaryReviewStage,
  field: 'start' | 'end',
  insetUs = MANDATORY_VISUAL_INSET_US,
): string {
  if (field === 'end' && insetUs === 0) return review.method === INLINE_FORMAL_TAIL_METHOD
    ? '首轮密集画面确认正式拍摄持续至视频流末尾，保留片尾'
    : '密集复核确认正式拍摄持续至视频流末尾，保留片尾';
  if (review.resolution === 'bounded_uncertainty') {
    return field === 'start'
      ? `入点复核不确定，按不确定区间后侧的正式状态起点保守取段${insetUs ? `，再向内保留 ${insetUs / 1_000_000} 秒` : '，作为正式起点'}`
      : '出点复核不确定，按不确定区间前侧的正式状态终点保守取段，再向内保留 1 秒';
  }
  if (review.resolution === 'observed_formal_edge') {
    return field === 'start'
      ? `入点复核未给稳定数值，按观察到的 formal 状态起点保守取段${insetUs ? `，再向内保留 ${insetUs / 1_000_000} 秒` : '，作为正式起点'}`
      : '出点复核未给稳定数值，按观察到的 formal 状态终点保守取段，再向内保留 1 秒';
  }
  if (review.method === COMBINED_VISUAL_BOUNDARY_METHOD) {
    return field === 'start'
      ? (insetUs ? '按画面分析入点向内保留 1 秒' : '按画面分析确定正式起幅')
      : '按画面分析出点向内保留 1 秒';
  }
  return field === 'start'
    ? (insetUs ? `按 Luna 复核入点向内保留 ${insetUs / 1_000_000} 秒` : '按 Luna 复核入点直接取正式起幅，不再叠加内缩')
    : '按 Luna 复核出点向内保留 1 秒';
}

function visualTailOffsetUs(input: DecideLunaMaterialBoundaryInput): number {
  return input.cacheIdentity.methods.formalTail === FORMAL_TAIL_POLICY && input.endReview.keepFormalTail
    && input.endReview.endpointUs === input.videoStream.durationUs
    && hasFormalTailReviewReference(input.endReview, input.coarseLocation.reference)
    ? 0 : -MANDATORY_VISUAL_INSET_US;
}

function visualDecision(input: DecideLunaMaterialBoundaryInput): LunaMaterialBoundaryDecision {
  const durationUs = input.videoStream.durationUs;
  const warnings = audioWarning(input.speech);
  warnings.push(...boundedReviewWarnings(input.startReview, 'start'));
  warnings.push(...boundedReviewWarnings(input.endReview, 'end'));
  const startIssue = completeReview(input.startReview, 'start', durationUs);
  const endIssue = completeReview(input.endReview, 'end', durationUs);
  const coarseIssue = coarseLocationIssue(input.coarseLocation, durationUs);
  const provisionalWarning = coarseLocationWarning(input.coarseLocation);
  if (provisionalWarning) warnings.push(provisionalWarning);
  const startVisual = startIssue || coarseIssue ? null : visualStartBasis(input.startReview);
  if (startVisual?.warning) warnings.push(startVisual.warning);
  const reviewedEvidence = startIssue || endIssue || coarseIssue ? null : {
    startUs: startVisual!.basisUs!,
    endUs: input.endReview.endpointUs!,
  };
  const reviewedRangeUs = reviewedEvidence && reviewedEvidence.endUs > reviewedEvidence.startUs
    ? reviewedEvidence : null;
  const startInset = startInsetUs(input.startReview, reviewedRangeUs?.startUs ?? null);
  const tailOffsetUs = visualTailOffsetUs(input);
  const finalCandidateUs = reviewedRangeUs ? {
    startUs: reviewedRangeUs.startUs + startInset,
    endUs: reviewedRangeUs.endUs + tailOffsetUs,
  } : null;
  const finalRangeUs = finalCandidateUs && finalCandidateUs.startUs >= 0
    && finalCandidateUs.endUs <= durationUs && finalCandidateUs.endUs > finalCandidateUs.startUs
    ? finalCandidateUs : null;
  const renderRangeUs = finalRangeUs ? alignEffectiveBoundaryRange(finalRangeUs, durationUs) : null;
  const reasons = [coarseIssue, startIssue, endIssue].filter((item): item is string => Boolean(item));
  if (!finalRangeUs) {
    const evidenceComplete = !coarseIssue && !startIssue && !endIssue;
    const hasInteriorGap = input.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD
      && input.coarseLocation.rangeStatus === 'no_usable';
    return automaticDecision(input, {
      status: evidenceComplete || hasInteriorGap ? 'needs_manual' : 'needs_evidence',
      route: 'non_speech_visual_inset',
      reviewedRangeUs,
      finalRangeUs: null,
      renderRangeUs: null,
      pendingReasons: reasons.length ? reasons
        : ['Luna 复核端点反向、零宽或内缩后越过真实视频流；需手动设置'],
      warnings,
    }, {
      coarseLocation: input.coarseLocation,
      startReview: input.startReview,
      endReview: input.endReview,
      asr: asrFact(input.speech),
      commands: { start: null, end: null },
      edges: {
        start: { ...pendingEdge(startIssue ?? '等待端点合成', 'start'), reference: input.startReview.reference },
        end: { ...pendingEdge(endIssue ?? '等待端点合成', 'end'), reference: input.endReview.reference },
      },
      audio: audioFact(input.speech),
      failure: null,
    });
  }
  if (!renderRangeUs) {
    return automaticDecision(input, {
      status: 'needs_manual',
      route: 'non_speech_visual_inset',
      reviewedRangeUs,
      finalRangeUs,
      renderRangeUs: null,
      pendingReasons: [`画面复核内缩后不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧或范围顺序非法`],
      warnings,
    }, {
      coarseLocation: input.coarseLocation,
      startReview: input.startReview,
      endReview: input.endReview,
      asr: asrFact(input.speech),
      commands: { start: null, end: null },
      edges: {
        start: {
          source: 'visual_review_inset', status: 'resolved', basisUs: reviewedRangeUs!.startUs,
          offsetUs: startInset, finalUs: finalRangeUs.startUs, reference: input.startReview.reference,
          reason: reviewEdgeReason(input.startReview, 'start', startInset),
        },
        end: {
          source: 'visual_review_inset', status: 'resolved', basisUs: reviewedRangeUs!.endUs,
          offsetUs: tailOffsetUs, finalUs: finalRangeUs.endUs, reference: input.endReview.reference,
          reason: reviewEdgeReason(input.endReview, 'end', Math.abs(tailOffsetUs)),
        },
      },
      audio: audioFact(input.speech),
      failure: null,
    });
  }
  return automaticDecision(input, {
    status: 'complete',
    route: 'non_speech_visual_inset',
    reviewedRangeUs,
    finalRangeUs,
    renderRangeUs,
    pendingReasons: [],
    warnings,
  }, {
    coarseLocation: input.coarseLocation,
    startReview: input.startReview,
    endReview: input.endReview,
    asr: asrFact(input.speech),
    commands: { start: null, end: null },
    edges: {
      start: {
        source: 'visual_review_inset', status: 'resolved', basisUs: reviewedRangeUs!.startUs,
          offsetUs: startInset, finalUs: finalRangeUs.startUs, reference: input.startReview.reference,
          reason: reviewEdgeReason(input.startReview, 'start', startInset),
      },
      end: {
        source: 'visual_review_inset', status: 'resolved', basisUs: reviewedRangeUs!.endUs,
        offsetUs: tailOffsetUs, finalUs: finalRangeUs.endUs, reference: input.endReview.reference,
        reason: reviewEdgeReason(input.endReview, 'end', Math.abs(tailOffsetUs)),
      },
    },
    audio: audioFact(input.speech),
    failure: null,
  });
}

function speechGapDecision(
  input: DecideLunaMaterialBoundaryInput,
  status: 'needs_evidence' | 'needs_manual',
  reason: string,
): LunaMaterialBoundaryDecision {
  const failed = input.speech?.status === 'failed';
  const asr: VideoAutomaticBoundaryFacts['asr'] = {
    ...asrFact(input.speech),
    status: input.speech?.status === 'invalid_timestamps' ? 'invalid_timestamps'
      : input.speech?.status === 'failed' ? 'failed'
        : input.speech?.status === 'unconfigured' ? 'unconfigured'
          : input.speech?.status === 'no_audio_stream' ? 'not_applicable'
            : input.speech?.status === 'transcribed' || input.speech?.status === 'no_speech' ? 'complete'
              : 'pending',
    message: reason,
  };
  return automaticDecision(input, {
    status,
    route: 'speech_asr',
    reviewedRangeUs: null,
    finalRangeUs: null,
    renderRangeUs: null,
    pendingReasons: [reason],
    warnings: [],
  }, {
    coarseLocation: input.coarseLocation,
    startReview: input.startReview,
    endReview: input.endReview,
    asr,
    commands: { start: null, end: null },
    edges: { start: pendingEdge(reason, 'start'), end: pendingEdge(reason, 'end') },
    audio: audioFact(input.speech),
    failure: failed ? { stage: 'asr', code: 'asr_failed', message: reason } : null,
  });
}

function plainSpeech(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

function speechDecision(input: DecideLunaMaterialBoundaryInput): LunaMaterialBoundaryDecision {
  const speech = input.speech;
  if (!speech) return speechGapDecision(input, 'needs_evidence', '口播缺少 ASR 结果');
  if (speech.status === 'failed') return speechGapDecision(input, 'needs_evidence', '原声识别失败，需补实际台词时间，可重试');
  if (speech.status === 'invalid_timestamps') {
    return speechGapDecision(input, 'needs_evidence', 'ASR 时间戳非法，不能推断口播范围');
  }
  if (speech.status === 'unconfigured') return speechGapDecision(input, 'needs_evidence', 'ASR 未配置，口播范围待补');
  if (speech.status === 'pending') return speechGapDecision(input, 'needs_evidence', 'ASR 尚未完成，口播范围待补');
  if (speech.status === 'no_audio_stream') return speechGapDecision(input, 'needs_evidence', '口播没有音轨，缺少实际台词时间');
  if (speech.status === 'no_speech') return speechGapDecision(input, 'needs_evidence', '已确认口播但没有正式 ASR 台词');

  const durationUs = input.videoStream.durationUs;
  const words = speech.words ?? [];
  const invalid = words.length === 0 || words.some((word, index) =>
    typeof word.text !== 'string' || !word.text || !Number.isSafeInteger(word.startUs)
      || !Number.isSafeInteger(word.endUs) || word.startUs < 0 || word.endUs <= word.startUs
      || word.endUs > durationUs || (index > 0 && word.startUs < words[index - 1].endUs));
  if (invalid) {
    return speechGapDecision({
      ...input,
      speech: { ...speech, status: 'invalid_timestamps' },
    }, 'needs_evidence', 'ASR 词级时间缺失、越界或顺序非法');
  }
  if (typeof speech.text !== 'string' || plainSpeech(speech.text) !== plainSpeech(words.map(word => word.text).join(''))) {
    return speechGapDecision({
      ...input,
      speech: { ...speech, status: 'invalid_timestamps' },
    }, 'needs_evidence', 'ASR 原文与词级时间对不上，不能裁切口播');
  }
  const cleaned = cleanSourceSpeech({ text: speech.text, words, plannedLine: input.plannedLine ?? null });
  if (cleaned.removedAll) return speechGapDecision(input, 'needs_manual', '清洗后没有正式台词，只剩倒数或口令');
  const range = cleanedSourceSpeechRange(cleaned, { startUs: 0, endUs: durationUs }, {
    headUs: BOUNDARY_SPEECH_HEAD_MARGIN_US,
    tailUs: SPEECH_MARGIN_US,
  });
  if (!range) return speechGapDecision(input, 'needs_evidence', '清洗后没有可用的正式台词范围');
  if (!speech.reference) return speechGapDecision(input, 'needs_evidence', '口播 ASR 结果缺少证据引用');

  const finalRangeUs = { startUs: range.inUs, endUs: range.outUs };
  const renderRangeUs = alignEffectiveBoundaryRange(finalRangeUs, durationUs);
  const asr: VideoAutomaticBoundaryFacts['asr'] = {
    status: 'complete',
    reference: speech.reference,
    wordRangeUs: { startUs: cleaned.startUs, endUs: cleaned.endUs },
    cleaned: {
      text: cleaned.text,
      wordRangeUs: { startUs: cleaned.startUs, endUs: cleaned.endUs },
      removedHead: [...cleaned.removedHead],
      removedTail: [...cleaned.removedTail],
      headCutEndUs: cleaned.headCutEndUs ?? null,
      tailCutStartUs: cleaned.tailCutStartUs ?? null,
    },
    message: null,
  };
  const reviewedRangeUs = { startUs: cleaned.startUs, endUs: cleaned.endUs };
  const warnings: string[] = [];
  const visualRange = input.coarseLocation.status === 'complete' ? input.coarseLocation.rangeUs : null;
  if (visualRange && (reviewedRangeUs.startUs < visualRange.startUs || reviewedRangeUs.endUs > visualRange.endUs)) {
    warnings.push('ASR 正式台词与已有 Luna 视觉范围冲突；保留 ASR 台词，不用视觉结果截断字词');
  }
  const edges: VideoAutomaticBoundaryFacts['edges'] = {
    start: {
      source: 'asr_cleaned', status: 'resolved', basisUs: cleaned.startUs,
      offsetUs: BOUNDARY_SPEECH_HEAD_MARGIN_US,
      finalUs: finalRangeUs.startUs, reference: speech.reference,
      reason: `正式台词起点前保留 ${BOUNDARY_SPEECH_HEAD_MARGIN_US / 1_000_000} 秒开场气口`,
    },
    end: {
      source: 'asr_cleaned', status: 'resolved', basisUs: cleaned.endUs, offsetUs: -SPEECH_MARGIN_US,
      finalUs: finalRangeUs.endUs, reference: speech.reference,
      reason: `正式台词终点后保留 ${SPEECH_MARGIN_US / 1_000_000} 秒`,
    },
  };
  if (!renderRangeUs) {
    return automaticDecision(input, {
      status: 'needs_manual',
      route: 'speech_asr',
      reviewedRangeUs,
      finalRangeUs,
      renderRangeUs: null,
      pendingReasons: [`口播范围不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧或顺序非法`],
      warnings,
    }, {
      coarseLocation: input.coarseLocation,
      startReview: input.startReview,
      endReview: input.endReview,
      asr,
      commands: { start: null, end: null },
      edges,
      audio: audioFact(speech),
      failure: null,
    });
  }
  return automaticDecision(input, {
    status: 'complete',
    route: 'speech_asr',
    reviewedRangeUs,
    finalRangeUs,
    renderRangeUs,
    pendingReasons: [],
    warnings,
  }, {
    coarseLocation: input.coarseLocation,
    startReview: input.startReview,
    endReview: input.endReview,
    asr,
    commands: { start: null, end: null },
    edges,
    audio: audioFact(speech),
    failure: null,
  });
}

function audioWarning(speech: EffectiveBoundarySpeech | null | undefined): string[] {
  if (!speech || speech.status === 'no_audio_stream' || speech.status === 'no_speech'
    || speech.status === 'transcribed') return [];
  const messages: Record<Exclude<BoundaryAudioStatus, 'no_audio_stream' | 'no_speech' | 'transcribed'>, string> = {
    pending: '声音未确认：ASR 待完成',
    unconfigured: '声音未确认：ASR 未配置',
    failed: '声音未确认：ASR 失败，视觉边界保留并可重试',
    invalid_timestamps: '声音未确认：ASR 时间戳非法',
  };
  return [messages[speech.status]];
}

export function refreshVisualBoundaryAudio(facts: VideoAutomaticBoundaryFacts,
  speech: EffectiveBoundarySpeech): VideoAutomaticBoundaryFacts {
  const previousWarnings = audioWarning({ status: facts.audio.status });
  return {
    ...facts,
    asr: asrFact(speech),
    audio: audioFact(speech),
    warnings: [...audioWarning(speech), ...facts.warnings.filter(warning => !previousWarnings.includes(warning))],
  };
}

function commandReference(speech: EffectiveBoundarySpeech | null | undefined): VideoAutomaticBoundaryReference | null {
  if (speech?.commandReference) return speech.commandReference;
  if (!speech?.reference) return null;
  return { ...speech.reference, kind: 'filming_command' };
}

function nonSpeechDecision(input: DecideLunaMaterialBoundaryInput): LunaMaterialBoundaryDecision {
  const durationUs = input.videoStream.durationUs;
  const warnings = audioWarning(input.speech);
  warnings.push(...boundedReviewWarnings(input.startReview, 'start'));
  warnings.push(...boundedReviewWarnings(input.endReview, 'end'));
  let commandRead: ReturnType<typeof readBoundaryFilmingCommands> = { valid: true, start: null, end: null };
  if (input.speech?.status === 'transcribed' && input.speech.words?.length && input.speech.text) {
    const boundarySpeech: BoundarySpeech = {
      status: 'transcribed',
      text: input.speech.text,
      words: input.speech.words,
    };
    commandRead = readBoundaryFilmingCommands(boundarySpeech, durationUs, input.plannedLine ?? '');
    if (!commandRead.valid) warnings.push('ASR 时间戳非法，未采用拍摄口令');
  } else if (input.speech?.status === 'invalid_timestamps') {
    commandRead = { valid: false, start: null, end: null };
  }
  const reference = commandReference(input.speech);
  const startCommand = commandRead.valid && commandRead.start && reference
    ? { ...commandRead.start, reference } : null;
  const endCommand = commandRead.valid && commandRead.end && reference
    ? { ...commandRead.end, reference } : null;
  const startVisualIssue = completeReview(input.startReview, 'start', durationUs);
  const endVisualIssue = completeReview(input.endReview, 'end', durationUs);
  const coarseIssue = coarseLocationIssue(input.coarseLocation, durationUs);
  const needStartVisual = !startCommand;
  const needEndVisual = !endCommand;
  const startIssue = needStartVisual ? (coarseIssue ?? startVisualIssue) : null;
  const endIssue = needEndVisual ? (coarseIssue ?? endVisualIssue) : null;
  const provisionalWarning = needStartVisual || needEndVisual
    ? coarseLocationWarning(input.coarseLocation) : null;
  if (provisionalWarning) warnings.push(provisionalWarning);
  const startVisual = !startIssue && needStartVisual ? visualStartBasis(input.startReview) : null;
  if (startVisual?.warning) warnings.push(startVisual.warning);

  if (startCommand && input.startReview.status === 'complete' && Number.isSafeInteger(input.startReview.endpointUs)
    && Math.abs(input.startReview.endpointUs! - startCommand.endUs) > 40_000) {
    warnings.push(`开拍口令「${startCommand.text}」与入点视觉复核冲突；按口令结束处取段`);
  }
  if (endCommand && input.endReview.status === 'complete' && Number.isSafeInteger(input.endReview.endpointUs)
    && Math.abs(input.endReview.endpointUs! - endCommand.startUs) > 40_000) {
    warnings.push(`停拍口令「${endCommand.text}」与出点视觉复核冲突；按口令开始处取段`);
  }

  const startBasisUs = startCommand?.endUs ?? (needStartVisual ? startVisual?.basisUs ?? null : null);
  const endBasisUs = endCommand?.startUs
    ?? (needEndVisual && Number.isSafeInteger(input.endReview.endpointUs) ? input.endReview.endpointUs : null);
  const reviewedCandidateUs = startBasisUs !== null && endBasisUs !== null
    ? { startUs: startBasisUs, endUs: endBasisUs } : null;
  const reviewedRangeUs = reviewedCandidateUs
    && reviewedCandidateUs.startUs >= 0
    && reviewedCandidateUs.endUs <= durationUs
    && reviewedCandidateUs.endUs > reviewedCandidateUs.startUs
    ? reviewedCandidateUs : null;
  const startInset = startCommand
    ? 0
    : startInsetUs(input.startReview, startVisual?.basisUs ?? input.startReview.endpointUs ?? null);
  const tailOffsetUs = visualTailOffsetUs(input);
  const finalRangeUs = reviewedRangeUs ? {
    startUs: startCommand ? startBasisUs! : startBasisUs! + startInset,
    endUs: endCommand ? endBasisUs! : endBasisUs! + tailOffsetUs,
  } : null;
  const ordered = finalRangeUs && finalRangeUs.startUs >= 0 && finalRangeUs.endUs <= durationUs
    && finalRangeUs.endUs > finalRangeUs.startUs;
  const boundedFinal = ordered ? finalRangeUs : null;
  const renderRangeUs = boundedFinal ? alignEffectiveBoundaryRange(boundedFinal, durationUs) : null;
  const route: VideoAutomaticBoundaryRoute = startCommand && endCommand ? 'non_speech_commands'
    : startCommand || endCommand ? 'non_speech_mixed_commands' : 'non_speech_visual_inset';
  const reasons = [...new Set([startIssue, endIssue].filter((item): item is string => Boolean(item)))];

  const startEdge: VideoAutomaticBoundaryFacts['edges']['start'] = startCommand ? {
    source: 'filming_command', status: 'resolved', basisUs: startCommand.endUs, offsetUs: 0,
    finalUs: finalRangeUs?.startUs ?? null, reference: startCommand.reference,
    reason: `开拍口令「${startCommand.text}」结束后开始`,
  } : {
    source: 'visual_review_inset',
    status: startIssue ? 'pending' : 'resolved',
    basisUs: startVisual?.basisUs ?? input.startReview.endpointUs,
    offsetUs: startInset,
    finalUs: startIssue ? null : finalRangeUs?.startUs ?? null,
    reference: input.startReview.reference,
    reason: startIssue ?? reviewEdgeReason(input.startReview, 'start', startInset),
  };
  const endEdge: VideoAutomaticBoundaryFacts['edges']['end'] = endCommand ? {
    source: 'filming_command', status: 'resolved', basisUs: endCommand.startUs, offsetUs: 0,
    finalUs: finalRangeUs?.endUs ?? null, reference: endCommand.reference,
    reason: `停拍口令「${endCommand.text}」开始前结束`,
  } : {
    source: 'visual_review_inset',
    status: endIssue ? 'pending' : 'resolved',
    basisUs: input.endReview.endpointUs,
    offsetUs: endIssue ? -MANDATORY_VISUAL_INSET_US : tailOffsetUs,
    finalUs: endIssue ? null : finalRangeUs?.endUs ?? null,
    reference: input.endReview.reference,
    reason: endIssue ?? reviewEdgeReason(input.endReview, 'end', Math.abs(tailOffsetUs)),
  };
  const factsBase = {
    coarseLocation: needStartVisual || needEndVisual ? input.coarseLocation : {
      ...input.coarseLocation,
    },
    startReview: input.startReview,
    endReview: input.endReview,
    asr: asrFact(input.speech),
    commands: { start: startCommand, end: endCommand },
    edges: { start: startEdge, end: endEdge },
    audio: audioFact(input.speech),
    failure: null,
  };

  if (input.cacheIdentity.methods.opening === MERGED_OPENING_POLICY && startCommand) {
    return automaticDecision(input, {
      status: 'needs_manual', route, reviewedRangeUs: null, finalRangeUs: null, renderRangeUs: null,
      pendingReasons: [MERGED_OPENING_REVIEW_REASON], warnings,
    }, { ...factsBase, edges: {
      start: { ...startEdge, status: 'pending', finalUs: null, reason: MERGED_OPENING_REVIEW_REASON },
      end: { ...endEdge, finalUs: null },
    } });
  }

  if (!reviewedRangeUs) {
    const evidenceComplete = !startIssue && !endIssue;
    const hasInteriorGap = input.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD
      && input.coarseLocation.rangeStatus === 'no_usable';
    return automaticDecision(input, {
      status: evidenceComplete || hasInteriorGap ? 'needs_manual' : 'needs_evidence',
      route,
      reviewedRangeUs: null,
      finalRangeUs: null,
      renderRangeUs: null,
      pendingReasons: reasons.length ? reasons
        : evidenceComplete ? ['逐端证据合成后的范围顺序非法或超出真实视频流；不扩大范围']
          : ['缺少决定该端边界的证据'],
      warnings,
    }, factsBase);
  }
  if (!boundedFinal) {
    return automaticDecision(input, {
      status: 'needs_manual',
      route,
      reviewedRangeUs,
      finalRangeUs: null,
      renderRangeUs: null,
      pendingReasons: ['逐端证据合成后的范围顺序非法或超出真实视频流；不扩大范围'],
      warnings,
    }, factsBase);
  }
  if (!renderRangeUs) {
    return automaticDecision(input, {
      status: 'needs_manual',
      route,
      reviewedRangeUs,
      finalRangeUs: boundedFinal,
      renderRangeUs: null,
      pendingReasons: [`逐端证据合成后不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`],
      warnings,
    }, factsBase);
  }
  return automaticDecision(input, {
    status: 'complete',
    route,
    reviewedRangeUs,
    finalRangeUs: boundedFinal,
    renderRangeUs,
    pendingReasons: [],
    warnings,
  }, factsBase);
}

function unknownVoiceDecision(input: DecideLunaMaterialBoundaryInput): LunaMaterialBoundaryDecision {
  const reason = '口播身份不明确：需补画面观察或人工确认后重新计算';
  return automaticDecision(input, {
    status: 'needs_evidence',
    route: 'unknown',
    reviewedRangeUs: null,
    finalRangeUs: null,
    renderRangeUs: null,
    pendingReasons: [reason],
    warnings: [],
  }, {
    coarseLocation: input.coarseLocation,
    startReview: input.startReview,
    endReview: input.endReview,
    asr: asrFact(input.speech),
    commands: { start: null, end: null },
    edges: { start: pendingEdge(reason, 'start'), end: pendingEdge(reason, 'end') },
    audio: audioFact(input.speech),
    failure: null,
  });
}

/**
 * The single deterministic seam for Luna material effective boundaries.
 * Manual ranges are returned as-is as the decision fact, while rendering always
 * consumes the separately aligned `renderRangeUs`.
 */
export function decideLunaMaterialBoundary(
  input: DecideLunaMaterialBoundaryInput,
): LunaMaterialBoundaryDecision {
  if (input.manualRange) return manualDecision(input);
  if (input.voice.status === 'unknown') return unknownVoiceDecision(input);
  if (input.voice.status === 'no') {
    const commands = input.speech?.status === 'transcribed' && input.speech.words?.length && input.speech.text
      ? readBoundaryFilmingCommands({
        status: 'transcribed', text: input.speech.text, words: input.speech.words,
      }, input.videoStream.durationUs, input.plannedLine ?? '')
      : null;
    if (commands && !commands.valid) {
      return visualDecision({
        ...input,
        speech: { ...input.speech!, status: 'invalid_timestamps' },
      });
    }
    return commands?.start || commands?.end ? nonSpeechDecision(input) : visualDecision(input);
  }
  return speechDecision(input);
}
