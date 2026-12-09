/**
 * 实拍混剪 v17：原始口播类型观察与统一原声引用。
 *
 * 口播类型、实际原声和素材说明分开保存：文字观察不能冒充音频事实，
 * 修改文件夹或计划台词也不会改写已有识别结果。两张表都按「资料集合＋素材身份」
 * 追加版本，最新一版是当前读数，旧版保留供追溯。
 */
export const LIVE_MIXCUT_SCHEMA_V17_SQL = `
CREATE TABLE live_mixcut_formula_material_voice_versions (
  id TEXT PRIMARY KEY,
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  status TEXT NOT NULL CHECK(status IN ('yes', 'no', 'unknown')),
  source TEXT NOT NULL CHECK(source IN ('planned_line', 'legacy_code', 'vision', 'audio', 'vision_audio')),
  reason TEXT NOT NULL,
  hasAudio INTEGER CHECK(hasAudio IS NULL OR hasAudio IN (0, 1)),
  analysisId TEXT,
  contentFingerprint TEXT NOT NULL,
  inputFingerprint TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  UNIQUE(collectionId, assetId, revision)
);

CREATE INDEX idx_live_mixcut_formula_material_voice_latest
  ON live_mixcut_formula_material_voice_versions(collectionId, assetId, revision DESC);

CREATE TRIGGER live_mixcut_formula_material_voice_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_voice_versions
  BEGIN SELECT RAISE(ABORT, 'formula material voice version immutable'); END;

CREATE TABLE live_mixcut_formula_material_speech_references (
  id TEXT PRIMARY KEY,
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  available INTEGER NOT NULL CHECK(available IN (0, 1)),
  source TEXT CHECK(source IS NULL OR source IN ('planned_line', 'source_speech')),
  referenceText TEXT,
  plannedLine TEXT,
  actualText TEXT,
  inUs INTEGER,
  outUs INTEGER,
  mediaDurationUs INTEGER,
  voiceStatus TEXT CHECK(voiceStatus IS NULL OR voiceStatus IN ('yes', 'no', 'unknown')),
  speechCacheId TEXT,
  serviceIdentityJson TEXT,
  contentFingerprint TEXT NOT NULL,
  algorithmVersion TEXT NOT NULL,
  inputFingerprint TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  UNIQUE(collectionId, assetId, revision),
  CHECK(available = 0 OR (
    source IS NOT NULL AND referenceText IS NOT NULL AND inUs IS NOT NULL AND outUs IS NOT NULL
    AND mediaDurationUs IS NOT NULL AND voiceStatus IS NOT NULL
  ))
);

CREATE INDEX idx_live_mixcut_formula_material_speech_reference_latest
  ON live_mixcut_formula_material_speech_references(collectionId, assetId, revision DESC);

CREATE TRIGGER live_mixcut_formula_material_speech_reference_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_speech_references
  BEGIN SELECT RAISE(ABORT, 'formula material speech reference immutable'); END;
`;
