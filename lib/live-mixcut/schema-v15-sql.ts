/**
 * 实拍混剪 v15：素材身份级的人工资料修正。
 *
 * 平台限制和镜头类型以「资料集合＋素材身份」为生效范围，同一素材的多个来源
 * 共享人工值；没有人工行时继续读取素材表、文件名或分析事实。每次修改追加
 * 新 revision，撤销也追加新 revision，不就地改写已有记录。
 */
export const LIVE_MIXCUT_SCHEMA_V15_SQL = `
CREATE TABLE live_mixcut_formula_material_detail_versions (
  id TEXT PRIMARY KEY,
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  platformsJson TEXT CHECK(platformsJson IS NULL OR json_valid(platformsJson)),
  voiceOver INTEGER CHECK(voiceOver IS NULL OR voiceOver IN (0, 1)),
  origin TEXT NOT NULL CHECK(origin = 'manual'),
  createdAt TEXT NOT NULL,
  UNIQUE(collectionId, assetId, revision)
);

CREATE INDEX idx_live_mixcut_formula_material_detail_latest
  ON live_mixcut_formula_material_detail_versions(collectionId, assetId, revision DESC);

CREATE TRIGGER live_mixcut_formula_material_detail_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_detail_versions
  BEGIN SELECT RAISE(ABORT, 'formula material detail version immutable'); END;
`;
