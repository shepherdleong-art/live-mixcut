import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { VIRAL_PLATFORMS, isViralPlatform, type ViralPlatform } from '../viral/platforms.ts';

export interface FormulaMaterialDetailAssignment {
  revision: number;
  /** null 表示未人工覆盖，继续使用来源资料。 */
  platforms: ViralPlatform[] | null;
  /** null 表示未人工覆盖，继续按编号/分析事实判断。 */
  voiceOver: boolean | null;
  updatedAt: string;
}

interface DetailRow {
  revision: number;
  platformsJson: string | null;
  voiceOver: number | null;
  createdAt: string;
}

function parsePlatforms(value: string | null): ViralPlatform[] | null {
  if (value === null) return null;
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed) || parsed.some(item => !isViralPlatform(item))) {
    throw new Error('素材平台人工值无效');
  }
  const selected = new Set(parsed);
  return VIRAL_PLATFORMS.filter(platform => selected.has(platform));
}

/** 只返回每个「资料集合＋素材身份」的最新人工版本；旧版本保留供追溯。 */
export function readFormulaMaterialDetailAssignments(
  db: Database.Database,
  collectionId: string,
  assetIds: readonly string[],
): Map<string, FormulaMaterialDetailAssignment> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT assetId, revision, platformsJson, voiceOver, createdAt
    FROM live_mixcut_formula_material_detail_versions
    WHERE collectionId=? AND assetId IN (${placeholders})
      AND NOT EXISTS (
        SELECT 1 FROM live_mixcut_formula_material_detail_versions newer
        WHERE newer.collectionId=live_mixcut_formula_material_detail_versions.collectionId
          AND newer.assetId=live_mixcut_formula_material_detail_versions.assetId
          AND newer.revision>live_mixcut_formula_material_detail_versions.revision
      )`).all(collectionId, ...ids) as Array<DetailRow & { assetId: string }>;
  return new Map(rows.map(row => [row.assetId, {
    revision: row.revision,
    platforms: parsePlatforms(row.platformsJson),
    voiceOver: row.voiceOver === null ? null : row.voiceOver === 1,
    updatedAt: row.createdAt,
  }]));
}

export function readFormulaMaterialDetailAssignment(
  db: Database.Database,
  collectionId: string,
  assetId: string,
): FormulaMaterialDetailAssignment | null {
  return readFormulaMaterialDetailAssignments(db, collectionId, [assetId]).get(assetId) ?? null;
}

export function normalizeFormulaMaterialPlatforms(values: readonly unknown[]): ViralPlatform[] {
  if (values.some(value => !isViralPlatform(value))) throw new Error('素材平台包含未知值');
  const selected = new Set(values as ViralPlatform[]);
  return VIRAL_PLATFORMS.filter(platform => selected.has(platform));
}

/** 写入一条新人工版本；调用方必须已经完成字段版本核对并在同一事务内调用。 */
export function appendFormulaMaterialDetailAssignment(
  db: Database.Database,
  collectionId: string,
  assetId: string,
  revision: number,
  value: { platforms: ViralPlatform[] | null; voiceOver: boolean | null },
  now = new Date(),
): FormulaMaterialDetailAssignment {
  const createdAt = now.toISOString();
  db.prepare(`INSERT INTO live_mixcut_formula_material_detail_versions
    (id,collectionId,assetId,revision,platformsJson,voiceOver,origin,createdAt)
    VALUES (?,?,?,?,?,?, 'manual', ?)`)
    .run(randomUUID(), collectionId, assetId, revision,
      value.platforms === null ? null : JSON.stringify(value.platforms),
      value.voiceOver === null ? null : value.voiceOver ? 1 : 0,
      createdAt);
  return {
    revision,
    platforms: value.platforms === null ? null : [...value.platforms],
    voiceOver: value.voiceOver,
    updatedAt: createdAt,
  };
}
