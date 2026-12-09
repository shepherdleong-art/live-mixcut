/**
 * 实拍混剪 v9：「分析素材」里口播镜头的原声识别缓存。
 *
 * 按项目、内容指纹和识别服务身份唯一：同一段内容换批次直接复用；服务配置变了
 * 自然换一条键重跑。只缓存成功、无人声、无音轨三种结果，调用失败不缓存。
 */
export const LIVE_MIXCUT_SCHEMA_V9_SQL = `
CREATE TABLE IF NOT EXISTS live_mixcut_formula_source_speech_cache (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
  contentFingerprint TEXT NOT NULL,
  serviceIdentityJson TEXT NOT NULL,
  mediaDurationUs INTEGER NOT NULL CHECK(mediaDurationUs > 0),
  status TEXT NOT NULL CHECK(status IN ('transcribed','no_speech','no_audio_stream')),
  transcriptJson TEXT NOT NULL CHECK(json_valid(transcriptJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, contentFingerprint, serviceIdentityJson)
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_source_speech_project
  ON live_mixcut_formula_source_speech_cache(projectId, contentFingerprint);
`;
