import type Database from 'better-sqlite3';
import { stableViralTemplateModelIdentity } from './templates.ts';

export interface ViralPointFilterCacheResult {
  pointIds: string[];
  degraded: boolean;
}

export interface ViralPointFilterCacheInput {
  key: string;
  templateFingerprint: string;
  modelIdentity: unknown;
}

export function readViralPointFilterCache(
  db: Database.Database,
  input: ViralPointFilterCacheInput,
): ViralPointFilterCacheResult | null {
  const row = db.prepare(`SELECT resultJson FROM live_mixcut_viral_point_filter_cache WHERE filterKey=?`)
    .get(input.key) as { resultJson: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.resultJson) as Partial<ViralPointFilterCacheResult>;
    if (!Array.isArray(parsed.pointIds) || typeof parsed.degraded !== 'boolean') return null;
    return {
      pointIds: parsed.pointIds.filter((value): value is string => typeof value === 'string' && Boolean(value)),
      degraded: parsed.degraded,
    };
  } catch {
    return null;
  }
}

export function writeViralPointFilterCache(
  db: Database.Database,
  input: ViralPointFilterCacheInput & { result: ViralPointFilterCacheResult; now?: () => Date },
): void {
  db.prepare(`INSERT INTO live_mixcut_viral_point_filter_cache
    (filterKey,templateFingerprint,modelIdentityJson,resultJson,createdAt)
    VALUES (?,?,?,?,?)
    ON CONFLICT(filterKey) DO NOTHING`).run(
    input.key,
    input.templateFingerprint,
    stableViralTemplateModelIdentity(input.modelIdentity),
    JSON.stringify(input.result),
    (input.now ?? (() => new Date()))().toISOString(),
  );
}
