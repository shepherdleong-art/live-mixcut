import type { LunaEndpointStageFact } from './contracts.ts';
import { parseLunaEndpointResponse } from './parsing.ts';

export const FORMAL_TAIL_POLICY = 'dense-formal-tail/1';
export const FORMAL_TAIL_EVIDENCE_GAP_US = 150_000;
export const INLINE_FORMAL_TAIL_METHOD = 'material-inline-formal-tail/1';
export const INLINE_TAIL_FRAME_OFFSET = 100_001;

export function formatInlineTailFrameId(sourceIndex: number): string {
  return `F${INLINE_TAIL_FRAME_OFFSET + sourceIndex}`;
}

export function isInlineTailFrameId(frameId: unknown): frameId is string {
  return typeof frameId === 'string' && /^F1\d{5}$/u.test(frameId);
}

export function factsUseFormalTailPolicy(
  facts: { cacheIdentity?: { methods?: { formalTail?: string } } } | null | undefined,
): boolean {
  return facts?.cacheIdentity?.methods?.formalTail === FORMAL_TAIL_POLICY;
}

export interface InlineFormalTailObservation {
  method: typeof INLINE_FORMAL_TAIL_METHOD;
  videoStartUs: number;
  durationUs: number;
  frames: Array<{ frameId: string; timeUs: number }>;
  response: unknown;
}

export function hasFormalTailFrameCoverage(frames: readonly { timeUs: number }[], durationUs: number): boolean {
  const startUs = Math.max(0, durationUs - 1_000_000);
  const last = frames.at(-1);
  return !!last && frames.length >= 2 && frames[0].timeUs >= startUs
    && frames[0].timeUs - startUs <= FORMAL_TAIL_EVIDENCE_GAP_US
    && last.timeUs <= durationUs && durationUs - last.timeUs <= FORMAL_TAIL_EVIDENCE_GAP_US
    && frames.every((frame, index) => {
      if (index === 0) return true;
      const gapUs = frame.timeUs - frames[index - 1].timeUs;
      return gapUs > 0 && gapUs <= FORMAL_TAIL_EVIDENCE_GAP_US;
    });
}

/** A clear keep-edge review must show the whole tail that the fixed inset would remove. */
export function hasVerifiedFormalTail(fact: Pick<LunaEndpointStageFact, 'status' | 'evidence' | 'edge'> & {
  timing: { durationUs: number };
  request: { images: ReadonlyArray<{ frameId: string; timeUs: number; contextOnly: boolean }> } | null;
}): boolean {
  const evidence = fact.evidence;
  const durationUs = fact.timing.durationUs;
  if (fact.edge !== 'tail' || fact.status !== 'complete' || evidence?.decision !== 'keep_edge'
    || evidence.resolution || evidence.endpointUs !== durationUs) return false;
  const startUs = Math.max(0, durationUs - 1_000_000);
  const dense = (fact.request?.images ?? []).filter(frame => !frame.contextOnly && frame.timeUs >= startUs);
  const last = dense.at(-1);
  if (!last || !hasFormalTailFrameCoverage(dense, durationUs)) return false;
  const formal = evidence.observations.find(item => item.state === 'formal'
    && item.startUs <= startUs && item.endUs >= last.timeUs);
  if (!formal || evidence.observations.some(item => item.state !== 'formal' && item.endUs > startUs)) return false;
  const cited = dense.filter(frame => formal.evidenceFrames.some(ref => ref.includes(frame.frameId)));
  return cited.length >= 2 && cited[0].timeUs <= startUs + FORMAL_TAIL_EVIDENCE_GAP_US
    && cited.at(-1)!.timeUs >= durationUs - FORMAL_TAIL_EVIDENCE_GAP_US;
}

/** Parse the saved first-round reply against the exact times and IDs sent with it. */
export function readInlineFormalTail(observation: InlineFormalTailObservation | undefined, videoStartUs: number, durationUs: number) {
  if (observation?.method !== INLINE_FORMAL_TAIL_METHOD || observation.videoStartUs !== videoStartUs
    || observation.durationUs !== durationUs || !Array.isArray(observation.frames)
    || observation.frames.some(frame => !frame || !isInlineTailFrameId(frame.frameId)
      || !Number.isSafeInteger(frame.timeUs))
    || new Set(observation.frames.map(frame => frame.frameId)).size !== observation.frames.length
    || !hasFormalTailFrameCoverage(observation.frames, durationUs)) return null;
  const windowUs = { startUs: Math.max(0, durationUs - 1_000_000), endUs: durationUs };
  const frames = observation.frames.map((frame, sourceIndex) => ({ ...frame, sourceIndex,
    contextOnly: false, sourcePtsUs: videoStartUs + frame.timeUs }));
  const parsed = parseLunaEndpointResponse(observation.response, { edge: 'tail', durationUs, frames, intervalsUs: [windowUs] });
  if (parsed.evidence?.observations.some(item => item.startUs < windowUs.startUs || item.endUs > windowUs.endUs)) return null;
  if (!hasVerifiedFormalTail({ ...parsed, edge: 'tail', timing: { durationUs }, request: { images: frames } })) return null;
  return { windowUs, reason: parsed.evidence!.reason };
}
