/**
 * 实拍混剪 v16：自动归类的尝试与结果。
 *
 * 用途归属仍只写 v14 的 folder_sets/folders；这里保存这次归类看到的是原始画面
 * 还是已有观察缓存、词表外值、失败原因和依据，便于区分「空用途」与「归类失败」。
 * 人工用途在 folder_sets.origin='manual' 上判断，这里不复制人工状态。
 */
export const LIVE_MIXCUT_SCHEMA_V16_SQL = `
CREATE TABLE live_mixcut_formula_material_folder_classifications (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('assigned', 'empty', 'unknown', 'invalid', 'failed')),
  source TEXT NOT NULL CHECK(source IN ('vision', 'cached_observation')),
  foldersJson TEXT NOT NULL,
  rejectedJson TEXT NOT NULL,
  reason TEXT,
  analysisId TEXT,
  contentFingerprint TEXT NOT NULL,
  providerId TEXT,
  providerName TEXT,
  model TEXT,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(collectionId, assetId)
);

CREATE INDEX idx_live_mixcut_formula_material_folder_classifications_status
  ON live_mixcut_formula_material_folder_classifications(collectionId, status);
`;
