/**
 * 写脚本单稿化：卖点筛选缓存与分项请求统计。
 *
 * 筛选键由调用方按模板、候选卖点、素材/平台条件和模型/提示词版本共同生成；
 * 这里只保存键和结果，避免把业务条件复制进 SQL。
 */
export const LIVE_MIXCUT_SCHEMA_V23_SQL = `
CREATE TABLE IF NOT EXISTS live_mixcut_viral_point_filter_cache (
  filterKey TEXT PRIMARY KEY,
  templateFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL
);

ALTER TABLE live_mixcut_viral_write_runs
  ADD COLUMN statsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(statsJson));
`;
