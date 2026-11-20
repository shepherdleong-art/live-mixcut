/** 人工停用按资料集合和素材身份保存，同素材的多个来源共享该状态。 */
export const LIVE_MIXCUT_SCHEMA_V20_SQL = `
CREATE TABLE live_mixcut_formula_disabled_materials (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  PRIMARY KEY(collectionId, assetId)
);
`;
