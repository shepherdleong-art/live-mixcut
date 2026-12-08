/**
 * 实拍混剪 v10：「AI 写脚本：爆文改写 + 逐行配镜」的共享数据结构（2026-11-09）。
 *
 * 这是规格 `.scratch/爆文脚本配镜/spec.md` 第 10 节列出的全部落库对象，先由基础提交一次建好，
 * 免得每个任务各加一个迁移版本、互相冲突。各任务只读写自己范围内的表；后续如果确实要改结构，
 * 再按任务预留的版本号追加迁移（04→v11、05→v12、06→v13、07→v14、08→v15、09→v16）。
 *
 * 分层与规格一致：
 * - 应用级：爆文模板库版本、模板条目、文风分析缓存；
 * - 任务级：详情页图片、卖点库版本、卖点、提取运行、两组对照缓存；
 * - 批次级：写脚本运行、AI 脚本、配镜排序缓存、编辑记录、确认记录。
 * 确认后仍然写进现有的脚本导入记录（live_mixcut_formula_import_sessions），不另起一套给下游读。
 */
export const LIVE_MIXCUT_SCHEMA_V10_SQL = `
-- 应用级：爆文模板库按版本存，当前版本 = 最大 revision。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_template_libraries (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL UNIQUE CHECK(revision > 0),
  sourceFilename TEXT NOT NULL,
  sourceFingerprint TEXT NOT NULL,
  reportJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(reportJson)),
  importedAt TEXT NOT NULL
);

-- 模板条目：列名沿用 creative studio；status 由导入时判定，disabled 由用户停用。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_template_entries (
  id TEXT PRIMARY KEY,
  libraryId TEXT NOT NULL REFERENCES live_mixcut_viral_template_libraries(id) ON DELETE CASCADE,
  sourceRow INTEGER NOT NULL CHECK(sourceRow > 0),
  sourceTemplateId TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  subCategory TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  refText TEXT NOT NULL DEFAULT '',
  structureText TEXT NOT NULL DEFAULT '',
  structureSummary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('usable', 'unusable', 'needs_check')),
  statusReason TEXT,
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0, 1)),
  createdAt TEXT NOT NULL,
  UNIQUE(libraryId, sourceRow)
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_template_entries_library
  ON live_mixcut_viral_template_entries(libraryId, status, category, subCategory);

-- 文风分析按「模板内容指纹 + 模型身份」缓存，同一模板第二次写不再调用模型。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_template_style_cache (
  id TEXT PRIMARY KEY,
  templateFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  analysisJson TEXT NOT NULL CHECK(json_valid(analysisJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(templateFingerprint, modelIdentityJson)
);

-- 任务级：详情页图片按导入顺序读；换批次复用，同一内容只存一份。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_detail_images (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  sourceName TEXT NOT NULL,
  storagePath TEXT NOT NULL,
  contentFingerprint TEXT NOT NULL,
  width INTEGER NOT NULL CHECK(width > 0),
  height INTEGER NOT NULL CHECK(height > 0),
  sortOrder INTEGER NOT NULL CHECK(sortOrder >= 0),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, contentFingerprint)
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_detail_images_project
  ON live_mixcut_viral_detail_images(projectId, sortOrder);

-- 任务级：卖点库按版本存；重新提取生成新版本，旧版本保留给已写好的脚本追溯。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_selling_point_libraries (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  sourceFingerprint TEXT NOT NULL,
  modelJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(modelJson)),
  status TEXT NOT NULL CHECK(status IN ('draft', 'ready', 'failed')),
  reportJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(reportJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, revision)
);

-- 卖点：标题、详细说法、详情页原文依据、限定条件、用户勾选。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_selling_points (
  id TEXT PRIMARY KEY,
  libraryId TEXT NOT NULL REFERENCES live_mixcut_viral_selling_point_libraries(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  limitsJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(limitsJson)),
  checked INTEGER NOT NULL DEFAULT 1 CHECK(checked IN (0, 1)),
  createdAt TEXT NOT NULL,
  UNIQUE(libraryId, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_selling_points_library
  ON live_mixcut_viral_selling_points(libraryId, ordinal);

-- 任务级：「提取卖点」的运行记录：状态、阶段、计数、失败原因、模型身份和调用次数。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_extract_runs (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  libraryId TEXT REFERENCES live_mixcut_viral_selling_point_libraries(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK(state IN ('running', 'completed', 'failed', 'cancelled')),
  phase TEXT NOT NULL DEFAULT '',
  settingsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settingsJson)),
  progressJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progressJson)),
  countsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(countsJson)),
  errorsJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(errorsJson)),
  callCount INTEGER NOT NULL DEFAULT 0 CHECK(callCount >= 0),
  message TEXT,
  startedAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_extract_runs_project
  ON live_mixcut_viral_extract_runs(projectId, startedAt DESC);

-- 任务级：卖点对照素材、口播台词对照卖点库的缓存。输入或模型变了自然换一条键。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_comparisons (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('selling_point_materials', 'voice_line_review')),
  libraryId TEXT NOT NULL REFERENCES live_mixcut_viral_selling_point_libraries(id) ON DELETE CASCADE,
  inputFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(kind, libraryId, inputFingerprint, modelIdentityJson)
);

-- 批次级：一次「写脚本」运行的设置快照、冻结的卖点勾选与模板计划、阶段、计数和调用次数。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_write_runs (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  sellingPointLibraryId TEXT REFERENCES live_mixcut_viral_selling_point_libraries(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK(state IN ('running', 'completed', 'failed', 'cancelled')),
  phase TEXT NOT NULL DEFAULT '',
  settingsJson TEXT NOT NULL CHECK(json_valid(settingsJson)),
  frozenJson TEXT NOT NULL CHECK(json_valid(frozenJson)),
  templatePlanJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(templatePlanJson)),
  countsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(countsJson)),
  errorsJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(errorsJson)),
  callCount INTEGER NOT NULL DEFAULT 0 CHECK(callCount >= 0),
  message TEXT,
  startedAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_write_runs_batch
  ON live_mixcut_viral_write_runs(batchId, startedAt DESC);

-- 批次级：一条 AI 脚本 = 一条文案的一个份次；文案相同、编号公式不同时是两行。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_scripts (
  id TEXT PRIMARY KEY,
  runId TEXT NOT NULL REFERENCES live_mixcut_viral_write_runs(id) ON DELETE CASCADE,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  templateEntryId TEXT,
  templateSnapshotJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(templateSnapshotJson)),
  platform TEXT NOT NULL,
  copyIndex INTEGER NOT NULL CHECK(copyIndex > 0),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  status TEXT NOT NULL CHECK(status IN ('queued', 'writing', 'ready', 'failed', 'deleted')),
  title TEXT NOT NULL DEFAULT '',
  coverTitleJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(coverTitleJson)),
  bodyText TEXT NOT NULL DEFAULT '',
  linesJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(linesJson)),
  notesJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(notesJson)),
  callCount INTEGER NOT NULL DEFAULT 0 CHECK(callCount >= 0),
  errorMessage TEXT,
  arrangementJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(arrangementJson)),
  needsRerank INTEGER NOT NULL DEFAULT 0 CHECK(needsRerank IN (0, 1)),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  UNIQUE(runId, ordinal, copyIndex)
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_scripts_batch
  ON live_mixcut_viral_scripts(batchId, platform, ordinal, copyIndex);

-- 批次级：每行相关度排序的缓存；文案和素材都没变时不再调用模型。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_rankings (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  inputFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, inputFingerprint, modelIdentityJson)
);

-- 批次级：审脚本表里的编辑记录（改文案、换镜头、删除、补写、开修订）。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_script_edits (
  id TEXT PRIMARY KEY,
  scriptId TEXT NOT NULL REFERENCES live_mixcut_viral_scripts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detailJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detailJson)),
  createdAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_script_edits_script
  ON live_mixcut_viral_script_edits(scriptId, createdAt);

-- 批次级：确认记录。确认后这批 AI 脚本写进现有脚本导入会话（scriptsSessionId），下游照旧读。
CREATE TABLE IF NOT EXISTS live_mixcut_viral_confirmations (
  id TEXT PRIMARY KEY,
  runId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_viral_write_runs(id) ON DELETE RESTRICT,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  scriptsSessionId TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  confirmedAt TEXT NOT NULL
);
`;
