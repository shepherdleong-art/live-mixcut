/**
 * 实拍混剪 v19：Luna 两阶段边界的事实缓存。
 *
 * 底层图片／粗定位／端点证据只绑定内容身份和完整阶段输入，因此按
 * project + content + stage + cacheKey 复用；最终范围还受计划台词、口播身份和
 * 人工范围修订影响，必须按 collection + binding 单独保存。两张表都追加版本，
 * 历史结果保留给追溯，失败和取消结果不写入。
 */
export const LIVE_MIXCUT_SCHEMA_V19_SQL = `
CREATE TABLE live_mixcut_formula_luna_stage_cache (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  projectTaskScope TEXT NOT NULL,
  contentFingerprint TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('coarse', 'start_review', 'end_review')),
  cacheKey TEXT NOT NULL,
  identityJson TEXT NOT NULL CHECK(json_valid(identityJson)),
  factJson TEXT NOT NULL CHECK(json_valid(factJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, projectTaskScope, contentFingerprint, stage, cacheKey)
);

CREATE INDEX idx_live_mixcut_formula_luna_stage_lookup
  ON live_mixcut_formula_luna_stage_cache(
    projectId, projectTaskScope, contentFingerprint, stage, cacheKey
  );

CREATE TRIGGER live_mixcut_formula_luna_stage_cache_immutable
BEFORE UPDATE ON live_mixcut_formula_luna_stage_cache
BEGIN SELECT RAISE(ABORT, 'formula luna stage cache immutable'); END;

CREATE TABLE live_mixcut_formula_luna_binding_decisions (
  id TEXT PRIMARY KEY,
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  bindingId TEXT NOT NULL REFERENCES live_mixcut_formula_asset_bindings(id) ON DELETE CASCADE,
  contentFingerprint TEXT NOT NULL,
  inputFingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  decisionKey TEXT NOT NULL,
  factsJson TEXT NOT NULL CHECK(json_valid(factsJson)),
  analysisId TEXT,
  createdAt TEXT NOT NULL,
  UNIQUE(collectionId, bindingId, revision)
);

CREATE INDEX idx_live_mixcut_formula_luna_binding_latest
  ON live_mixcut_formula_luna_binding_decisions(collectionId, bindingId, revision DESC);

CREATE TRIGGER live_mixcut_formula_luna_binding_decision_immutable
BEFORE UPDATE ON live_mixcut_formula_luna_binding_decisions
BEGIN SELECT RAISE(ABORT, 'formula luna binding decision immutable'); END;
`;
