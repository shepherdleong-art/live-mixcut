/**
 * 实拍混剪 v18：用途词表扩展为八类（新增 atmosphere_opening）。
 *
 * 历史迁移保持不动。SQLite 不能修改 CHECK 约束，所以重建 folders 表并原样
 * 搬移既有行；folder_sets、素材身份、人工修订和旧快照都不变。归类记录增加
 * method，旧行默认 'folders/1'，显式分析时只据此补判，不会阻止启动或读取。
 */
export const LIVE_MIXCUT_SCHEMA_V18_SQL = `
CREATE TABLE live_mixcut_formula_material_folders_v18 (
  collectionId TEXT NOT NULL,
  assetId TEXT NOT NULL,
  folder TEXT NOT NULL CHECK(folder IN (
    'hook_opening',
    'pain_opening',
    'speech_opening',
    'atmosphere_opening',
    'selling_process',
    'experience_process',
    'promo_ending',
    'atmosphere_ending'
  )),
  revision INTEGER NOT NULL CHECK(revision > 0),
  updatedAt TEXT NOT NULL,
  UNIQUE(collectionId, assetId, folder),
  FOREIGN KEY(collectionId, assetId)
    REFERENCES live_mixcut_formula_material_folder_sets(collectionId, assetId)
    ON DELETE CASCADE
);

INSERT INTO live_mixcut_formula_material_folders_v18
  (collectionId, assetId, folder, revision, updatedAt)
SELECT collectionId, assetId, folder, revision, updatedAt
FROM live_mixcut_formula_material_folders;

DROP TABLE live_mixcut_formula_material_folders;

ALTER TABLE live_mixcut_formula_material_folders_v18
  RENAME TO live_mixcut_formula_material_folders;

CREATE INDEX idx_live_mixcut_formula_material_folders_folder
  ON live_mixcut_formula_material_folders(collectionId, folder, assetId);

ALTER TABLE live_mixcut_formula_material_folder_classifications
  ADD COLUMN method TEXT NOT NULL DEFAULT 'folders/1';
`;
