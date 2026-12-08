/**
 * 实拍混剪 v14：素材文件夹（用途）与字段级版本。
 *
 * folder_sets 是每个「资料集合＋素材身份」的版本锚点，空集合也需要它来表达
 * 「人工明确清空」；folders 只存实际选中的七类用途。两表都和素材说明、
 * 画面分析完全分开，修改用途不会把整份资料标成人工。
 */
export const LIVE_MIXCUT_SCHEMA_V14_SQL = `
CREATE TABLE live_mixcut_formula_material_folder_sets (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  updatedAt TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('manual', 'ai')),
  PRIMARY KEY(collectionId, assetId)
);

CREATE TABLE live_mixcut_formula_material_folders (
  collectionId TEXT NOT NULL,
  assetId TEXT NOT NULL,
  folder TEXT NOT NULL CHECK(folder IN (
    'hook_opening',
    'pain_opening',
    'speech_opening',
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

CREATE INDEX idx_live_mixcut_formula_material_folders_folder
  ON live_mixcut_formula_material_folders(collectionId, folder, assetId);
`;
