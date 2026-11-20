/** 全文改稿的逐行镜头映射：按脚本修订保存，重开和后续改稿都从同一份读。 */
export const LIVE_MIXCUT_SCHEMA_V21_SQL = `
CREATE TABLE live_mixcut_formula_script_line_maps (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  scriptsSessionId TEXT NOT NULL,
  scriptKey TEXT NOT NULL,
  linesJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(scriptsSessionId, scriptKey)
);

CREATE INDEX idx_live_mixcut_formula_script_line_maps_session
  ON live_mixcut_formula_script_line_maps(collectionId, scriptsSessionId);
`;
