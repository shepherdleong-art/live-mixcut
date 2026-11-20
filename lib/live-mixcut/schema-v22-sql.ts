/**
 * 批次预览代理：按批次记住是否开启，按原片记录代理与时间轴缩略图的位置和状态。
 *
 * 代理本身落在原片（或托管副本）旁的 `proxy` 子目录，数据库只登记工作台生成
 * 的对应关系与准备状态；重新扫描素材目录时据此排除代理和未完成文件。
 */
export const LIVE_MIXCUT_SCHEMA_V22_SQL = `
CREATE TABLE live_mixcut_batch_preview_proxy_settings (
  batchId TEXT PRIMARY KEY REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  projectId TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('enabled', 'skipped')),
  decidedAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE live_mixcut_asset_preview_proxies (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL,
  assetId TEXT NOT NULL,
  contentFingerprint TEXT NOT NULL,
  sourceId TEXT NOT NULL,
  sourceKind TEXT NOT NULL CHECK(sourceKind IN ('linked', 'managed')),
  sourceDirectory TEXT NOT NULL,
  proxyFileName TEXT NOT NULL,
  proxyPath TEXT NOT NULL,
  profileVersion TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'generating', 'ready', 'not_needed', 'failed')),
  failureReason TEXT,
  mediaJson TEXT NOT NULL DEFAULT '{}',
  filmstripJson TEXT NOT NULL DEFAULT '{}',
  priorityAt TEXT,
  attemptCount INTEGER NOT NULL DEFAULT 0,
  readyAt TEXT,
  updatedAt TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, assetId, profileVersion)
);

CREATE INDEX idx_live_mixcut_asset_preview_proxies_path
  ON live_mixcut_asset_preview_proxies(proxyPath);

-- 时间轴缩略图与代理开关解耦：跳过批量代理时，片段编辑器仍需要能拖动看画面。
CREATE TABLE live_mixcut_asset_filmstrips (
  projectId TEXT NOT NULL,
  assetId TEXT NOT NULL,
  contentFingerprint TEXT NOT NULL,
  mediaPath TEXT NOT NULL,
  durationUs INTEGER NOT NULL,
  profileVersion TEXT NOT NULL,
  entriesJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(projectId, assetId)
);
`;
