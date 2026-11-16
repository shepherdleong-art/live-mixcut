import type {
  VideoAutomaticBoundaryBindingInputs,
  VideoAutomaticBoundaryFacts,
  VideoAutomaticBoundaryReference,
  VideoAutomaticBoundarySpeechTypeSource,
} from '../../media-core/effective-boundary-policy.ts';

export const AUTOMATIC_BOUNDARY_INPUTS_METHOD = 'automatic-boundary-inputs/2';

export interface CurrentBoundaryBindingInputs {
  speechType: VideoAutomaticBoundaryBindingInputs['speechType'];
  speechTypeSource: VideoAutomaticBoundarySpeechTypeSource;
  plannedLine: string | null;
  asrReference: VideoAutomaticBoundaryReference | null;
  manualRangeRevision: number | null;
}

/** /1 collapsed planned-line evidence into legacy_code; new facts keep both separately. */
export function boundaryVoiceSourceMatches(
  stored: VideoAutomaticBoundarySpeechTypeSource,
  current: VideoAutomaticBoundarySpeechTypeSource,
): boolean {
  return stored === current || (stored === 'legacy_code' && current === 'planned_line');
}

export function boundaryBindingInputMismatches(
  facts: VideoAutomaticBoundaryFacts,
  current: CurrentBoundaryBindingInputs,
): string[] {
  const reasons: string[] = [];
  if (!['automatic-boundary-inputs/1', AUTOMATIC_BOUNDARY_INPUTS_METHOD]
    .includes(facts.bindingInputs.method)) {
    reasons.push('边界输入方法版本已变化，需要重新计算');
  }
  if (facts.bindingInputs.speechType !== current.speechType
    || !boundaryVoiceSourceMatches(facts.bindingInputs.speechTypeSource, current.speechTypeSource)) {
    reasons.push('口播身份已变化，需要重新计算 Luna 边界');
  }
  if (facts.bindingInputs.plannedLine !== current.plannedLine) {
    reasons.push('计划台词已变化，需要重新计算 Luna 边界');
  }
  if (facts.bindingInputs.manualRangeRevision !== current.manualRangeRevision) {
    reasons.push('人工有效片段修订已变化，需要重新计算');
  }
  if ((facts.asr.reference?.cacheKey ?? null) !== (current.asrReference?.cacheKey ?? null)
    || (facts.asr.reference?.method ?? null) !== (current.asrReference?.method ?? null)) {
    reasons.push('ASR 证据版本已变化，需要重新计算');
  }
  return reasons;
}
