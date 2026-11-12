import type Database from 'better-sqlite3';
import {
  audioLoudnessFact,
  measureIntegratedLoudness,
  MIN_LOUDNESS_DURATION_US,
  noAudioLoudness,
  type AudioLoudnessFact,
  type AudioLoudnessStatus,
} from '../media-core/audio-loudness.ts';

export { AUDIO_TARGET_LUFS, AUTO_GAIN_LIMIT_DB } from '../media-core/audio-contract.ts';
export {
  audioLoudnessFact, measureIntegratedLoudness, MIN_LOUDNESS_DURATION_US, noAudioLoudness, parseIntegratedLufs,
  type AudioLoudnessFact, type AudioLoudnessStatus, type MeasureFileOptions,
} from '../media-core/audio-loudness.ts';

export interface AudioLoudnessKey {
  contentFingerprint: string;
  sourceInUs: number;
  sourceOutUs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface AudioLoudnessRow {
  contentFingerprint: string;
  sourceInUs: number;
  sourceOutUs: number;
  integratedLufs: number | null;
  status: AudioLoudnessStatus;
}

function cachedKey(key: AudioLoudnessKey): { contentFingerprint: string; sourceInUs: number; sourceOutUs: number } {
  if (!key.contentFingerprint.trim() || !Number.isSafeInteger(key.sourceInUs) || key.sourceInUs < 0
    || !Number.isSafeInteger(key.sourceOutUs) || key.sourceOutUs <= key.sourceInUs) {
    throw new Error('响度缓存的音频身份或取用区间无效');
  }
  return key;
}

export function readAudioLoudnessCache(db: Database.Database, key: AudioLoudnessKey): AudioLoudnessFact | null {
  const safe = cachedKey(key);
  const row = db.prepare(`SELECT contentFingerprint,sourceInUs,sourceOutUs,integratedLufs,status
    FROM live_mixcut_audio_loudness WHERE contentFingerprint=? AND sourceInUs=? AND sourceOutUs=?`)
    .get(safe.contentFingerprint, safe.sourceInUs, safe.sourceOutUs) as AudioLoudnessRow | undefined;
  if (!row) return null;
  return row.status === 'measured' ? audioLoudnessFact(row.integratedLufs) : noAudioLoudness(row.status);
}

export function writeAudioLoudnessCache(db: Database.Database, key: AudioLoudnessKey, fact: AudioLoudnessFact,
  now = new Date()): void {
  const safe = cachedKey(key);
  db.prepare(`INSERT INTO live_mixcut_audio_loudness
    (contentFingerprint,sourceInUs,sourceOutUs,integratedLufs,status,measuredAt)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(contentFingerprint,sourceInUs,sourceOutUs) DO UPDATE SET
      integratedLufs=excluded.integratedLufs,status=excluded.status,measuredAt=excluded.measuredAt`)
    .run(safe.contentFingerprint, safe.sourceInUs, safe.sourceOutUs,
      fact.status === 'measured' ? fact.measuredLufs : null, fact.status, now.toISOString());
}

export interface MeasureAndCacheInput extends AudioLoudnessKey {
  filePath: string;
  channels?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** 按内容指纹 + 取用区间命中；失败也缓存为“不调平”，中止不落缓存。 */
export async function measureAudioLoudnessCached(db: Database.Database, input: MeasureAndCacheInput,
  now = () => new Date()): Promise<AudioLoudnessFact> {
  const cached = readAudioLoudnessCache(db, input);
  if (cached) return cached;
  if (input.sourceOutUs - input.sourceInUs < MIN_LOUDNESS_DURATION_US) {
    const fact = noAudioLoudness('too_short');
    writeAudioLoudnessCache(db, input, fact, now());
    return fact;
  }
  let fact: AudioLoudnessFact;
  try {
    fact = audioLoudnessFact(await measureIntegratedLoudness({
      filePath: input.filePath,
      sourceInUs: input.sourceInUs,
      sourceOutUs: input.sourceOutUs,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
      channels: input.channels,
    }));
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || input.signal?.aborted)) throw error;
    fact = noAudioLoudness('unmeasured');
  }
  writeAudioLoudnessCache(db, input, fact, now());
  return fact;
}

export function combinedSpeechGainDb(autoGainDb: number, manualGainDb: number, narrationGainDb = 0): number {
  return clamp(autoGainDb + manualGainDb + narrationGainDb, -60, 24);
}
