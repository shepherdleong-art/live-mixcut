import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { assertNoStorageSymlink } from './storage-path.ts';
import {
  audioLoudnessFact,
  measureIntegratedLoudness,
  noAudioLoudness,
  type AudioLoudnessFact,
  type AudioLoudnessStatus,
} from './audio-loudness.ts';

export interface BgmLoudnessFact extends AudioLoudnessFact {
  measuredAt: string | null;
}

export interface BgmLoudnessFields {
  measuredLufs?: number | null;
  autoGainDb?: number;
  autoGainLimited?: boolean;
  loudnessStatus?: AudioLoudnessStatus;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function readBgmLoudness(value: unknown): BgmLoudnessFact | null {
  let raw = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) as unknown; } catch { return null; }
  }
  const object = record(raw);
  if (!object) return null;
  const status = object.status;
  if (status === 'measured') {
    if (typeof object.measuredLufs !== 'number' || !Number.isFinite(object.measuredLufs)) return null;
    return { ...audioLoudnessFact(object.measuredLufs),
      measuredAt: typeof object.measuredAt === 'string' ? object.measuredAt : null };
  }
  if (status === 'too_short' || status === 'unmeasured') {
    return { ...noAudioLoudness(status), measuredAt: typeof object.measuredAt === 'string' ? object.measuredAt : null };
  }
  return null;
}

export function serializeBgmLoudness(fact: AudioLoudnessFact, now = new Date()): string {
  return JSON.stringify({ ...fact, measuredAt: now.toISOString() });
}

export function bgmLoudnessFields(fact: BgmLoudnessFact | null): BgmLoudnessFields {
  return fact ? {
    measuredLufs: fact.measuredLufs,
    autoGainDb: fact.autoGainDb,
    autoGainLimited: fact.autoGainLimited,
    loudnessStatus: fact.status,
  } : {};
}

export function bgmTableHasLoudnessColumn(db: Database.Database): boolean {
  try {
    return (db.prepare('PRAGMA table_info(final_edit_bgm_tracks)').all() as Array<{ name?: unknown }>)
      .some(column => column.name === 'loudnessJson');
  } catch {
    return false;
  }
}

export function readBgmLoudnessForTrack(db: Database.Database, trackId: string): BgmLoudnessFact | null {
  if (!bgmTableHasLoudnessColumn(db)) return null;
  try {
    const row = db.prepare('SELECT loudnessJson FROM final_edit_bgm_tracks WHERE id=?').get(trackId) as
      { loudnessJson?: unknown } | undefined;
    return readBgmLoudness(row?.loudnessJson);
  } catch {
    return null;
  }
}

export interface PersistBgmLoudnessTrackInput {
  id: string;
  relativePath: string;
  fileFingerprint: string;
  durationUs: number;
  format: string;
  loudness: BgmLoudnessFact | null;
  scannedAt?: string;
}

/** 曲库索引的唯一写入形状；旧测试库没有响度列时仍写兼容字段。 */
export function persistBgmLoudnessTrack(db: Database.Database, input: PersistBgmLoudnessTrackInput): void {
  const scannedAt = input.scannedAt ?? new Date().toISOString();
  if (bgmTableHasLoudnessColumn(db)) {
    const loudness = input.loudness ?? { ...noAudioLoudness('unmeasured'), measuredAt: scannedAt };
    db.prepare(`INSERT INTO final_edit_bgm_tracks
      (id, relativePath, fileFingerprint, durationUs, format, loudnessJson, status, errorMessage, scannedAt)
      VALUES (?, ?, ?, ?, ?, ?, 'ready', NULL, ?)
      ON CONFLICT(fileFingerprint) DO UPDATE SET
        relativePath=excluded.relativePath,
        durationUs=excluded.durationUs,
        format=excluded.format,
        loudnessJson=excluded.loudnessJson,
        status='ready',
        errorMessage=NULL,
        scannedAt=excluded.scannedAt`).run(
      input.id, input.relativePath, input.fileFingerprint, input.durationUs, input.format,
      serializeBgmLoudness(loudness), scannedAt,
    );
    return;
  }
  db.prepare(`INSERT INTO final_edit_bgm_tracks
    (id, relativePath, fileFingerprint, durationUs, format, status, errorMessage, scannedAt)
    VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?)
    ON CONFLICT(fileFingerprint) DO UPDATE SET
      relativePath=excluded.relativePath,
      durationUs=excluded.durationUs,
      format=excluded.format,
      status='ready',
      errorMessage=NULL,
      scannedAt=excluded.scannedAt`).run(
    input.id, input.relativePath, input.fileFingerprint, input.durationUs, input.format, scannedAt,
  );
}

export function updateBgmLoudnessForTrack(db: Database.Database, trackId: string, fact: BgmLoudnessFact): void {
  if (!bgmTableHasLoudnessColumn(db)) return;
  db.prepare('UPDATE final_edit_bgm_tracks SET loudnessJson=? WHERE id=?')
    .run(JSON.stringify({ ...fact, status: fact.status, measuredAt: fact.measuredAt ?? new Date().toISOString() }), trackId);
}

export async function measureBgmLoudness(filePath: string, durationUs: number, signal?: AbortSignal): Promise<BgmLoudnessFact> {
  let fact: AudioLoudnessFact;
  try {
    fact = audioLoudnessFact(await measureIntegratedLoudness({
      filePath, sourceInUs: 0, sourceOutUs: Math.max(0, Math.round(durationUs)), signal,
    }));
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || signal?.aborted)) throw error;
    fact = noAudioLoudness('unmeasured');
  }
  return { ...fact, measuredAt: new Date().toISOString() };
}

/** 已有曲目首次被生成或审片选用时，补测整首并写回曲库。 */
export async function ensureBgmLoudnessForTrack(db: Database.Database, trackId: string, filePath: string,
  durationUs: number, signal?: AbortSignal): Promise<BgmLoudnessFact | null> {
  const existing = readBgmLoudnessForTrack(db, trackId);
  if (existing) return existing;
  const fact = await measureBgmLoudness(filePath, durationUs, signal);
  updateBgmLoudnessForTrack(db, trackId, fact);
  return fact;
}

export async function ensureBgmTrackLoudness(db: Database.Database, storageRoot: string, trackId: string,
  signal?: AbortSignal): Promise<BgmLoudnessFact | null> {
  const existing = readBgmLoudnessForTrack(db, trackId);
  if (existing) return existing;
  let row: { relativePath: string; durationUs: number } | undefined;
  try {
    row = db.prepare("SELECT relativePath,durationUs FROM final_edit_bgm_tracks WHERE id=? AND status='ready'")
      .get(trackId) as { relativePath: string; durationUs: number } | undefined;
  } catch {
    return null;
  }
  if (!row || !row.relativePath.replaceAll('\\', '/').startsWith('bgm/') || row.durationUs <= 0) return null;
  let filePath: string;
  try {
    filePath = path.resolve(storageRoot, row.relativePath);
    assertNoStorageSymlink(storageRoot, row.relativePath);
    if (!fs.lstatSync(filePath).isFile()) return null;
  } catch {
    return null;
  }
  return ensureBgmLoudnessForTrack(db, trackId, filePath, row.durationUs, signal);
}

/** “调平后比人声轻多少”与调平增益相加；结果仍受混音增益范围约束。 */
export function effectiveMusicGainDb(manualGainDb: number, autoGainDb = 0): number {
  const manual = Number.isFinite(manualGainDb) ? manualGainDb : 0;
  const auto = Number.isFinite(autoGainDb) ? autoGainDb : 0;
  return Math.min(24, Math.max(-60, manual + auto));
}
