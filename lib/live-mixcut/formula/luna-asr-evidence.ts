import { createHash } from 'node:crypto';
import type { LunaSpeechReference } from '../../media-core/luna-boundary/contracts.ts';
import type { VideoAutomaticBoundaryFacts, VideoAutomaticBoundaryReference } from '../../media-core/effective-boundary-policy.ts';
import { SOURCE_SPEECH_CLEAN_METHOD } from '../source-speech-clean.ts';
import type { FormulaSourceSpeechCache } from './speech-cache.ts';

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function formulaLunaSpeechReference(
  entry: FormulaSourceSpeechCache | null | undefined,
): LunaSpeechReference | null {
  if (!entry || entry.status !== 'transcribed') return null;
  return {
    status: entry.status,
    text: entry.text,
    words: entry.words.map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs })),
  };
}

export function formulaLunaAsrEvidenceIdentity(entry: FormulaSourceSpeechCache | null | undefined): string | null {
  return entry ? JSON.stringify({
    id: entry.id,
    contentFingerprint: entry.contentFingerprint,
    serviceIdentityJson: entry.serviceIdentityJson,
    status: entry.status,
    transcriptionIdentity: entry.transcriptionIdentity,
    createdAt: entry.createdAt,
    cleaningMethod: SOURCE_SPEECH_CLEAN_METHOD,
  }) : null;
}

export function formulaLunaAsrReference(
  entry: FormulaSourceSpeechCache | null | undefined,
): VideoAutomaticBoundaryReference | null {
  if (!entry || entry.status !== 'transcribed') return null;
  return {
    kind: 'asr',
    method: `${SOURCE_SPEECH_CLEAN_METHOD}+${entry.transcriptionIdentity?.adapterVersion ?? entry.status}`,
    cacheKey: hash(formulaLunaAsrEvidenceIdentity(entry)),
  };
}

export function formulaLunaAsrReferenceMatches(
  entry: FormulaSourceSpeechCache,
  reference: VideoAutomaticBoundaryReference | null | undefined,
): boolean {
  if (!reference || reference.kind !== 'asr') return false;
  const actual = formulaLunaAsrReference(entry);
  return Boolean(actual && actual.cacheKey === reference.cacheKey && actual.method === reference.method);
}

/** 旧边界记录只写了「时间非法」，用它引用的同一份识别结果补足具体原因。 */
export function formulaLunaSpeechTimestampIssue(
  facts: VideoAutomaticBoundaryFacts | null | undefined,
  entry: FormulaSourceSpeechCache | null | undefined,
): string | null {
  if (facts?.route !== 'speech_asr' || facts.asr.status !== 'invalid_timestamps'
    || !entry || !formulaLunaAsrReferenceMatches(entry, facts.asr.reference)) return null;
  return entry.words.some(word => Number.isSafeInteger(word.endUs) && word.endUs > facts.durationUs)
    ? '原声时间戳超出画面时长'
    : null;
}
