/**
 * 实拍混剪**唯一**的库结构（v1）。由 scripts/fixtures/legacy-schema/build-lean-schema-sql.ts
 * 从 v1–v24 的历史迁移并集生成后收敛；不要手改，改生成器再重新生成。
 *
 * 与历史并集相比的变化（见 docs/adr/0012-实拍混剪数据库收敛为精简结构与单文件备份.md）：
 * - 11 张同形阶段结果表合并为 live_mixcut_stage_results（stageId 全局唯一，
 *   用 owner/restrict 触发器补回外键语义）；
 * - 删除零引用死表 live_mixcut_viral_script_edits、live_mixcut_asset_analysis_requests；
 * - 项目级 live_mixcut_luts 改为应用级 live_mixcut_lut_catalog（自定义 LUT 不再从属于任务）。
 */

/**
 * 逐句配镜结果的表结构。
 *
 * 一次生成在写库之前先按稿逐句找画面，结果按「请求 + 成片」存一份 JSON：
 * 每句的候选、核验结论、选中的素材与原片时段都留在这里，选片、进度、预览和
 * 人工补镜共用同一份真相。新装库由 v1 建表；已有库用同一份 DDL 非破坏性补建。
 */
export const LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS live_mixcut_formula_line_matches (
  planId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_generation_outputs(planId) ON DELETE RESTRICT,
  id TEXT NOT NULL UNIQUE,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
  requestId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_requests(id) ON DELETE RESTRICT,
  scriptKey TEXT NOT NULL,
  inputFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  retryKey TEXT,
  createdAt TEXT NOT NULL,
  matchesJson TEXT NOT NULL CHECK(json_valid(matchesJson))
);

CREATE INDEX IF NOT EXISTS live_mixcut_formula_line_matches_fingerprint
  ON live_mixcut_formula_line_matches(projectId, inputFingerprint);

CREATE INDEX IF NOT EXISTS live_mixcut_formula_line_matches_request
  ON live_mixcut_formula_line_matches(requestId);
`;

export const FORMULA_SPEECH_OWNER_SQL = `CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_owner BEFORE INSERT ON live_mixcut_formula_speech_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_stages WHERE id=NEW.id) OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_stages s JOIN live_mixcut_stage_results x ON x.stageId=s.id
          JOIN live_mixcut_formula_generation_requests r ON r.id=s.requestId JOIN live_mixcut_assets a ON a.projectId=r.projectId
          JOIN json_each(x.resultJson,'$.slots') slot
          WHERE s.id=NEW.selectionStageId AND s.kind='select' AND (
              json_extract(x.resultJson,'$.status')='selected'
              OR (r.rulesVersion='formula-generation/2' AND json_extract(x.resultJson,'$.status')='needs_attention'
                  AND json_array_length(x.resultJson,'$.lineGaps')>0))
            AND a.id=NEW.assetId AND a.contentFingerprint=NEW.contentFingerprint
            AND json_extract(slot.value,'$.assetId')=NEW.assetId
            AND json_extract(slot.value,'$.candidate.contentFingerprint')=NEW.contentFingerprint)
        BEGIN SELECT RAISE(ABORT, 'formula speech source owner mismatch'); END`;

/**
 * 选题计划状态表（工单 08）：每个任务+批次一行，JSON 文档 + 乐观锁 revision。
 * 新装库由 v1 建表；已有 v1 库由 topic-plan-store 首次写库时按同一份 DDL 非破坏性补建
 * （只读打开旧批次不建表、不改数据）。人群/场景/痛点/买家问题等只是计划 JSON，不写回商品事实。
 */
export const LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS live_mixcut_viral_topic_plans (
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  documentJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(documentJson)),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(projectId, batchId)
);
`;

export const LIVE_MIXCUT_SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS live_mixcut_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  productName TEXT NOT NULL,
  exportDirName TEXT NOT NULL UNIQUE,
  batchId TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);

CREATE TABLE IF NOT EXISTS live_mixcut_productions (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        name TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', currentVersionId TEXT, progressJson TEXT NOT NULL DEFAULT '{}', deletedAt TEXT, controlState TEXT NOT NULL DEFAULT 'running'
        CHECK(controlState IN ('running', 'paused', 'stopped')), archivedAt TEXT, planningMode TEXT NOT NULL DEFAULT 'semantic'
        CHECK(planningMode IN ('semantic','formula')),
        FOREIGN KEY(projectId) REFERENCES live_mixcut_projects(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_assets (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        sourceKind TEXT NOT NULL CHECK(sourceKind IN ('linked', 'managed')),
        locationJson TEXT NOT NULL,
        contentFingerprint TEXT NOT NULL,
        mediaKind TEXT NOT NULL CHECK(mediaKind IN ('video', 'image')),
        mediaJson TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK(status IN ('online', 'offline', 'archived')),
        currentAnalysisId TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE(projectId, contentFingerprint),
        FOREIGN KEY(projectId) REFERENCES live_mixcut_projects(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_asset_analysis (
        id TEXT PRIMARY KEY,
        assetId TEXT NOT NULL,
        analyzerVersion TEXT NOT NULL,
        providerId TEXT NOT NULL,
        model TEXT NOT NULL,
        analysisJson TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK(status IN ('ready', 'failed')),
        errorCode TEXT,
        errorMessage TEXT,
        analyzedAt TEXT,
        createdAt TEXT NOT NULL,
        FOREIGN KEY(assetId) REFERENCES live_mixcut_assets(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_production_versions (
        id TEXT PRIMARY KEY,
        batchId TEXT NOT NULL,
        versionNumber INTEGER NOT NULL,
        copyCount INTEGER NOT NULL,
        defaultsJson TEXT NOT NULL DEFAULT '{}',
        createdAt TEXT NOT NULL, inputState TEXT NOT NULL DEFAULT 'frozen'
        CHECK(inputState IN ('draft', 'frozen')), frozenAt TEXT, currentAllocationRunId TEXT
        REFERENCES live_mixcut_allocation_runs(id) ON DELETE SET NULL, planningMode TEXT NOT NULL DEFAULT 'semantic'
        CHECK(planningMode IN ('semantic','formula')),
        UNIQUE(batchId, versionNumber),
        FOREIGN KEY(batchId) REFERENCES live_mixcut_productions(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_asset_pool_items (
        id TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        assetId TEXT NOT NULL,
        analysisId TEXT NOT NULL,
        selectionState TEXT NOT NULL DEFAULT 'selected',
        createdAt TEXT NOT NULL, colorJson TEXT NOT NULL DEFAULT '{"lutId":null}',
        UNIQUE(batchVersionId, assetId),
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE,
        FOREIGN KEY(assetId) REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        FOREIGN KEY(analysisId) REFERENCES live_mixcut_asset_analysis(id) ON DELETE RESTRICT
      );

CREATE TABLE IF NOT EXISTS live_mixcut_scripts (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        sourceKind TEXT NOT NULL CHECK(sourceKind IN ('script_draft', 'external')),
        sourceId TEXT NOT NULL,
        title TEXT NOT NULL,
        bodyText TEXT NOT NULL,
        sourceVersion TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL, ownerBatchVersionId TEXT
        REFERENCES live_mixcut_production_versions(id) ON DELETE RESTRICT, externalSourceId TEXT, coverTitleJson TEXT NOT NULL DEFAULT '{}', shotSetId TEXT NOT NULL DEFAULT '', contentRevision TEXT NOT NULL DEFAULT '', sourceAvailable INTEGER NOT NULL DEFAULT 1 CHECK(sourceAvailable IN (0, 1)), catalogManaged INTEGER NOT NULL DEFAULT 0 CHECK(catalogManaged IN (0, 1)), targetDurationSec INTEGER NOT NULL DEFAULT 15, narrationConfigJson TEXT NOT NULL DEFAULT '{}', catalogDeleted INTEGER NOT NULL DEFAULT 0 CHECK(catalogDeleted IN (0, 1)), scriptCode TEXT NOT NULL DEFAULT '',
        UNIQUE(projectId, sourceId),
        FOREIGN KEY(projectId) REFERENCES live_mixcut_projects(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_script_snapshots (
        id TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        sourceScriptId TEXT NOT NULL,
        title TEXT NOT NULL,
        bodyText TEXT NOT NULL,
        sourceVersion TEXT NOT NULL,
        copyCount INTEGER NOT NULL,
        createdAt TEXT NOT NULL, coverTitleJson TEXT NOT NULL DEFAULT '{}', shotSetId TEXT NOT NULL DEFAULT '', contentRevision TEXT NOT NULL DEFAULT '', targetDurationSec INTEGER NOT NULL DEFAULT 15, narrationConfigJson TEXT NOT NULL DEFAULT '{}', scriptCode TEXT NOT NULL DEFAULT '',
        UNIQUE(batchVersionId, sourceScriptId),
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE,
        FOREIGN KEY(sourceScriptId) REFERENCES live_mixcut_scripts(id) ON DELETE RESTRICT
      );

CREATE TABLE IF NOT EXISTS live_mixcut_output_plans (
        id TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        scriptSnapshotId TEXT NOT NULL,
        seq INTEGER NOT NULL,
        planJson TEXT NOT NULL DEFAULT '{}',
        currentVersionId TEXT,
        createdAt TEXT NOT NULL, currentArtifactId TEXT,
        UNIQUE(batchVersionId, seq),
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE,
        FOREIGN KEY(scriptSnapshotId) REFERENCES live_mixcut_script_snapshots(id) ON DELETE RESTRICT
      );

CREATE TABLE IF NOT EXISTS live_mixcut_output_versions (
        id TEXT PRIMARY KEY,
        planId TEXT NOT NULL,
        versionNumber INTEGER NOT NULL,
        arrangementJson TEXT NOT NULL DEFAULT '{}',
        createdAt TEXT NOT NULL, allocationRunId TEXT
        REFERENCES live_mixcut_allocation_runs(id) ON DELETE RESTRICT,
        UNIQUE(planId, versionNumber),
        FOREIGN KEY(planId) REFERENCES live_mixcut_output_plans(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS "live_mixcut_artifacts" (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        batchId TEXT NOT NULL,
        batchVersionId TEXT NOT NULL,
        outputPlanId TEXT NOT NULL,
        outputVersionId TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('video', 'cover')),
        relativePath TEXT NOT NULL,
        checksum TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        UNIQUE(outputPlanId, relativePath),
        FOREIGN KEY(projectId) REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
        FOREIGN KEY(batchId) REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE RESTRICT,
        FOREIGN KEY(outputPlanId) REFERENCES live_mixcut_output_plans(id) ON DELETE RESTRICT,
        FOREIGN KEY(outputVersionId) REFERENCES live_mixcut_output_versions(id) ON DELETE RESTRICT
      );

CREATE TABLE IF NOT EXISTS live_mixcut_asset_sources (
        id TEXT PRIMARY KEY,
        assetId TEXT NOT NULL,
        sourceKind TEXT NOT NULL CHECK(sourceKind IN ('module4', 'managed', 'linked')),
        locationJson TEXT NOT NULL,
        health TEXT NOT NULL DEFAULT 'healthy' CHECK(health IN ('healthy', 'offline', 'changed')),
        createdAt TEXT NOT NULL, lastVerifiedIdentityJson TEXT,
        UNIQUE(assetId, sourceKind, locationJson),
        FOREIGN KEY(assetId) REFERENCES live_mixcut_assets(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_allocation_runs (
        id TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        ruleVersion TEXT NOT NULL,
        seed TEXT NOT NULL,
        inputFingerprint TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed'
          CHECK(status IN ('completed', 'partial', 'blocked', 'failed')),
        resultJson TEXT NOT NULL DEFAULT '{}',
        createdAt TEXT NOT NULL,
        UNIQUE(batchVersionId, ruleVersion, seed, inputFingerprint),
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_asset_exclusions (
        id TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        assetId TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL,
        UNIQUE(batchVersionId, assetId),
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE,
        FOREIGN KEY(assetId) REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT
      );

CREATE TABLE IF NOT EXISTS live_mixcut_script_narrations (
        scriptSnapshotId TEXT PRIMARY KEY,
        batchVersionId TEXT NOT NULL,
        narrationJson TEXT NOT NULL,
        audioRelativePath TEXT NOT NULL,
        audioFingerprint TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        FOREIGN KEY(scriptSnapshotId) REFERENCES live_mixcut_script_snapshots(id) ON DELETE CASCADE,
        FOREIGN KEY(batchVersionId) REFERENCES live_mixcut_production_versions(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_collections (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
        batchId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
        materialsSessionId TEXT REFERENCES live_mixcut_formula_import_sessions(id) ON DELETE RESTRICT,
        scriptsSessionId TEXT REFERENCES live_mixcut_formula_import_sessions(id) ON DELETE RESTRICT,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_import_sessions (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        kind TEXT NOT NULL CHECK(kind IN ('materials','scripts')),
        fingerprint TEXT NOT NULL,
        filename TEXT NOT NULL,
        baseRevision INTEGER NOT NULL CHECK(baseRevision >= 0),
        previewJson TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','confirmed')),
        excludedKeysJson TEXT NOT NULL DEFAULT '[]',
        confirmedRevision INTEGER,
        createdAt TEXT NOT NULL, workbookBytes BLOB, draftRevision INTEGER NOT NULL DEFAULT 0 CHECK(draftRevision >= 0), extractionJson TEXT,
        UNIQUE(collectionId, kind, fingerprint, baseRevision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_asset_bindings (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        contentFingerprint TEXT NOT NULL,
        sourceName TEXT NOT NULL,
        sourcePath TEXT NOT NULL,
        detectedCode TEXT,
        logicalCode TEXT,
        excludedReason TEXT CHECK(excludedReason IS NULL OR excludedReason='preview'),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE(collectionId, assetId, sourcePath)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_profiles (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        bindingId TEXT NOT NULL REFERENCES live_mixcut_formula_asset_bindings(id) ON DELETE RESTRICT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        inputFingerprint TEXT NOT NULL, sourceJson TEXT NOT NULL, contentJson TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('ai','manual')),
        provenanceJson TEXT NOT NULL, createdAt TEXT NOT NULL,
        UNIQUE(bindingId, revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_organize_runs (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        providerId TEXT NOT NULL, providerName TEXT NOT NULL, model TEXT NOT NULL, promptVersion TEXT NOT NULL,
        inputJson TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('running','completed','failed','cancelled')),
        total INTEGER NOT NULL CHECK(total >= 0), succeeded INTEGER NOT NULL DEFAULT 0 CHECK(succeeded >= 0),
        skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped >= 0), errorsJson TEXT NOT NULL DEFAULT '[]',
        message TEXT, startedAt TEXT NOT NULL, updatedAt TEXT NOT NULL
      , progressJson TEXT NOT NULL DEFAULT '{}', providersJson TEXT NOT NULL DEFAULT '{}');

CREATE TABLE IF NOT EXISTS live_mixcut_formula_settings (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        scriptsSessionId TEXT NOT NULL REFERENCES live_mixcut_formula_import_sessions(id) ON DELETE RESTRICT,
        contentJson TEXT NOT NULL CHECK(json_valid(contentJson)), createdAt TEXT NOT NULL,
        UNIQUE(collectionId, revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_generation_requests (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
        batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        batchVersionId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_production_versions(id) ON DELETE RESTRICT,
        settingsId TEXT NOT NULL REFERENCES live_mixcut_formula_settings(id) ON DELETE RESTRICT,
        inputRevision INTEGER NOT NULL CHECK(inputRevision >= 0),
        requestKey TEXT NOT NULL, seed TEXT NOT NULL,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)), createdAt TEXT NOT NULL, rulesVersion TEXT NOT NULL DEFAULT 'formula-generation/1',
        UNIQUE(projectId, batchId, requestKey)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_generation_outputs (
        planId TEXT PRIMARY KEY REFERENCES live_mixcut_output_plans(id) ON DELETE RESTRICT,
        requestId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_requests(id) ON DELETE RESTRICT,
        scriptKey TEXT NOT NULL, scriptNumber TEXT NOT NULL,
        copyIndex INTEGER NOT NULL CHECK(copyIndex > 0),
        slotsJson TEXT NOT NULL CHECK(json_valid(slotsJson)),
        UNIQUE(requestId, scriptKey, copyIndex)
      );

${LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL}

CREATE TABLE IF NOT EXISTS "live_mixcut_tasks" (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        batchId TEXT,
        workType TEXT NOT NULL CHECK(workType IN ('asset_prepare', 'render', 'proxy_generate', 'narration', 'semantic_score', 'formula_stage')),
        targetKind TEXT NOT NULL,
        targetId TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
        requestKey TEXT,
        expectedState TEXT NOT NULL DEFAULT 'running' CHECK(expectedState IN ('running', 'paused', 'stopped')),
        progressJson TEXT NOT NULL DEFAULT '{}',
        attemptCount INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        FOREIGN KEY(projectId) REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
        FOREIGN KEY(batchId) REFERENCES live_mixcut_productions(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS "live_mixcut_task_attempts" (
        id TEXT PRIMARY KEY,
        taskId TEXT NOT NULL,
        attemptNumber INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
        progressJson TEXT NOT NULL DEFAULT '{}',
        resultJson TEXT,
        errorCode TEXT,
        errorMessage TEXT,
        claimedBy TEXT,
        leaseExpiresAt TEXT,
        heartbeatAt TEXT,
        adapterVersion TEXT,
        remoteTaskId TEXT,
        startedAt TEXT NOT NULL,
        finishedAt TEXT,
        createdAt TEXT NOT NULL,
        UNIQUE(taskId, attemptNumber),
        FOREIGN KEY(taskId) REFERENCES "live_mixcut_tasks"(id) ON DELETE CASCADE
      );

CREATE TABLE IF NOT EXISTS live_mixcut_stage_results (
  stageId TEXT PRIMARY KEY,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_stages (
        id TEXT PRIMARY KEY,
        requestId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_requests(id) ON DELETE RESTRICT,
        planId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_outputs(planId) ON DELETE RESTRICT,
        kind TEXT NOT NULL CHECK(kind IN ('select')),
        revision INTEGER NOT NULL CHECK(revision > 0), createdAt TEXT NOT NULL,
        UNIQUE(planId,kind,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_selection_rules (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        scriptsSessionId TEXT REFERENCES live_mixcut_formula_import_sessions(id) ON DELETE RESTRICT,
        contentJson TEXT NOT NULL CHECK(json_valid(contentJson)), createdAt TEXT NOT NULL, formatVersion INTEGER NOT NULL DEFAULT 1
        CHECK(formatVersion IN (1,2)),
        UNIQUE(collectionId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_asset_ranges (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        contentFingerprint TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        contentJson TEXT NOT NULL CHECK(json_valid(contentJson)), createdAt TEXT NOT NULL,
        UNIQUE(collectionId,assetId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_reselections (
        stageId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
        baseStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
        planId TEXT NOT NULL REFERENCES live_mixcut_formula_generation_outputs(planId) ON DELETE RESTRICT,
        requestKey TEXT NOT NULL, seed TEXT NOT NULL,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
        previousOutputVersionId TEXT REFERENCES live_mixcut_output_versions(id) ON DELETE RESTRICT,
        previousEditRevision INTEGER NOT NULL CHECK(previousEditRevision >= 0),
        UNIQUE(planId,requestKey)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_speech_stages (
        id TEXT PRIMARY KEY,
        selectionStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
        assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        contentFingerprint TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)), createdAt TEXT NOT NULL,
        UNIQUE(selectionStageId,assetId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_audio_mapping_stages (
        id TEXT PRIMARY KEY,
        selectionStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)), createdAt TEXT NOT NULL,
        UNIQUE(selectionStageId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_narration_stages (
        id TEXT PRIMARY KEY,
        audioMappingStageId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_formula_audio_mapping_stages(id) ON DELETE RESTRICT,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)), createdAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_timeline_stages (
        id TEXT PRIMARY KEY,
        audioMappingStageId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_formula_audio_mapping_stages(id) ON DELETE RESTRICT,
        narrationStageId TEXT REFERENCES live_mixcut_formula_narration_stages(id) ON DELETE RESTRICT,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)), createdAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_output_versions (
        timelineStageId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_timeline_stages(id) ON DELETE RESTRICT,
        outputVersionId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_output_versions(id) ON DELETE RESTRICT,
        createdAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_execution_checks (
        id TEXT PRIMARY KEY,
        outputVersionId TEXT NOT NULL REFERENCES live_mixcut_formula_output_versions(outputVersionId) ON DELETE RESTRICT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        inputKey TEXT NOT NULL,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
        createdAt TEXT NOT NULL,
        UNIQUE(outputVersionId,inputKey), UNIQUE(outputVersionId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_input_revisions (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
        batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE RESTRICT,
        baseBatchVersionId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_production_versions(id) ON DELETE RESTRICT,
        baseInputRevision INTEGER NOT NULL CHECK(baseInputRevision >= 0),
        openedRevision INTEGER NOT NULL CHECK(openedRevision=baseInputRevision+1),
        createdAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_manual_speech (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        contentFingerprint TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>0),
        baseInputRevision INTEGER NOT NULL CHECK(baseInputRevision>=0),
        contentJson TEXT NOT NULL CHECK(json_valid(contentJson)),
        createdAt TEXT NOT NULL,
        UNIQUE(collectionId,assetId,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_manual_audio_inputs (
        stageId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_reselections(stageId) ON DELETE RESTRICT,
        baseMappingStageId TEXT NOT NULL REFERENCES live_mixcut_formula_audio_mapping_stages(id) ON DELETE RESTRICT,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
        createdAt TEXT NOT NULL
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_replacement_hints (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        baseInputRevision INTEGER NOT NULL CHECK(baseInputRevision>=0),
        filename TEXT NOT NULL, fingerprint TEXT NOT NULL,
        hintsJson TEXT NOT NULL CHECK(json_valid(hintsJson)),
        createdAt TEXT NOT NULL,
        UNIQUE(collectionId,baseInputRevision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_manual_media (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
        outputVersionId TEXT NOT NULL REFERENCES live_mixcut_formula_output_versions(outputVersionId) ON DELETE RESTRICT,
        assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
        requestKey TEXT NOT NULL,
        inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
        proofJson TEXT NOT NULL CHECK(json_valid(proofJson)),
        createdAt TEXT NOT NULL,
        UNIQUE(outputVersionId,requestKey)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_formula_external_narrations (
        id TEXT PRIMARY KEY,
        collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE RESTRICT,
        scriptsSessionId TEXT NOT NULL REFERENCES live_mixcut_formula_import_sessions(id) ON DELETE RESTRICT,
        scriptKey TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>0),
        baseInputRevision INTEGER NOT NULL CHECK(baseInputRevision>=0),
        inputHash TEXT NOT NULL,
        contentJson TEXT NOT NULL CHECK(json_valid(contentJson)),
        createdAt TEXT NOT NULL,
        UNIQUE(collectionId,scriptsSessionId,scriptKey,revision)
      );

CREATE TABLE IF NOT EXISTS live_mixcut_asr_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  baseUrl TEXT NOT NULL,
  apiKey TEXT NOT NULL DEFAULT '',
  keyEnv TEXT NOT NULL DEFAULT '',
  resourceId TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  isBuiltin INTEGER NOT NULL DEFAULT 1,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_analysis (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  contentFingerprint TEXT NOT NULL,
  durationUs INTEGER NOT NULL,
  usableInUs INTEGER NOT NULL,
  usableOutUs INTEGER NOT NULL,
  description TEXT NOT NULL,
  providerId TEXT NOT NULL,
  providerName TEXT NOT NULL,
  model TEXT NOT NULL,
  analysisJson TEXT NOT NULL,
  analyzedAt TEXT NOT NULL,
  UNIQUE(projectId, contentFingerprint)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_judgments (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  contentFingerprint TEXT NOT NULL,
  providerId TEXT NOT NULL,
  providerName TEXT NOT NULL,
  model TEXT NOT NULL,
  promptVersion TEXT NOT NULL,
  judgmentJson TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, contentFingerprint)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_judgment_stages (
  id TEXT PRIMARY KEY,
  selectionStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(selectionStageId, revision)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_voice_stages (
  id TEXT PRIMARY KEY,
  selectionStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
  judgmentStageId TEXT NOT NULL REFERENCES live_mixcut_formula_judgment_stages(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(selectionStageId, revision)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_voice_narration_stages (
  id TEXT PRIMARY KEY,
  voiceStageId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_formula_voice_stages(id) ON DELETE RESTRICT,
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_schedule_stages (
  id TEXT PRIMARY KEY,
  selectionStageId TEXT NOT NULL REFERENCES live_mixcut_formula_stages(id) ON DELETE RESTRICT,
  voiceStageId TEXT NOT NULL REFERENCES live_mixcut_formula_voice_stages(id) ON DELETE RESTRICT,
  narrationStageId TEXT REFERENCES live_mixcut_formula_voice_narration_stages(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(selectionStageId, revision)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_schedule_output_versions (
  scheduleStageId TEXT PRIMARY KEY REFERENCES live_mixcut_formula_schedule_stages(id) ON DELETE RESTRICT,
  outputVersionId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_output_versions(id) ON DELETE RESTRICT,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_schedule_execution_checks (
  id TEXT PRIMARY KEY,
  outputVersionId TEXT NOT NULL REFERENCES live_mixcut_formula_schedule_output_versions(outputVersionId) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  inputKey TEXT NOT NULL,
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(outputVersionId,inputKey), UNIQUE(outputVersionId,revision)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_schedule_manual_media (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE RESTRICT,
  outputVersionId TEXT NOT NULL REFERENCES live_mixcut_formula_schedule_output_versions(outputVersionId) ON DELETE RESTRICT,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE RESTRICT,
  requestKey TEXT NOT NULL,
  inputJson TEXT NOT NULL CHECK(json_valid(inputJson)),
  proofJson TEXT NOT NULL CHECK(json_valid(proofJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(outputVersionId,requestKey)
);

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

CREATE TABLE IF NOT EXISTS live_mixcut_viral_template_libraries (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL UNIQUE CHECK(revision > 0),
  sourceFilename TEXT NOT NULL,
  sourceFingerprint TEXT NOT NULL,
  reportJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(reportJson)),
  importedAt TEXT NOT NULL
);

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
  createdAt TEXT NOT NULL, scriptCode TEXT NOT NULL DEFAULT '',
  UNIQUE(libraryId, sourceRow)
);

CREATE TABLE IF NOT EXISTS live_mixcut_viral_template_style_cache (
  id TEXT PRIMARY KEY,
  templateFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  analysisJson TEXT NOT NULL CHECK(json_valid(analysisJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(templateFingerprint, modelIdentityJson)
);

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

CREATE TABLE IF NOT EXISTS live_mixcut_viral_selling_points (
  id TEXT PRIMARY KEY,
  libraryId TEXT NOT NULL REFERENCES live_mixcut_viral_selling_point_libraries(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  limitsJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(limitsJson)),
  checked INTEGER NOT NULL DEFAULT 1 CHECK(checked IN (0, 1)),
  createdAt TEXT NOT NULL, factText TEXT NOT NULL DEFAULT '',
  UNIQUE(libraryId, ordinal)
);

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
, statsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(statsJson)));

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

CREATE TABLE IF NOT EXISTS live_mixcut_viral_rankings (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  inputFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL,
  UNIQUE(projectId, inputFingerprint, modelIdentityJson)
);

CREATE TABLE IF NOT EXISTS live_mixcut_viral_confirmations (
  id TEXT PRIMARY KEY,
  runId TEXT NOT NULL UNIQUE REFERENCES live_mixcut_viral_write_runs(id) ON DELETE RESTRICT,
  projectId TEXT NOT NULL REFERENCES live_mixcut_projects(id) ON DELETE CASCADE,
  batchId TEXT NOT NULL REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  scriptsSessionId TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  confirmedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_audio_loudness (
  contentFingerprint TEXT NOT NULL,
  sourceInUs INTEGER NOT NULL CHECK(sourceInUs >= 0),
  sourceOutUs INTEGER NOT NULL CHECK(sourceOutUs > sourceInUs),
  integratedLufs REAL,
  status TEXT NOT NULL CHECK(status IN ('measured', 'too_short', 'unmeasured')),
  measuredAt TEXT NOT NULL,
  PRIMARY KEY(contentFingerprint, sourceInUs, sourceOutUs)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_folder_sets (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  updatedAt TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('manual', 'ai')),
  PRIMARY KEY(collectionId, assetId)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_detail_versions (
  id TEXT PRIMARY KEY,
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  platformsJson TEXT CHECK(platformsJson IS NULL OR json_valid(platformsJson)),
  voiceOver INTEGER CHECK(voiceOver IS NULL OR voiceOver IN (0, 1)),
  origin TEXT NOT NULL CHECK(origin = 'manual'),
  createdAt TEXT NOT NULL,
  UNIQUE(collectionId, assetId, revision)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_folder_classifications (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('assigned', 'empty', 'unknown', 'invalid', 'failed')),
  source TEXT NOT NULL CHECK(source IN ('vision', 'cached_observation')),
  foldersJson TEXT NOT NULL,
  rejectedJson TEXT NOT NULL,
  reason TEXT,
  analysisId TEXT,
  contentFingerprint TEXT NOT NULL,
  providerId TEXT,
  providerName TEXT,
  model TEXT,
  updatedAt TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'folders/1',
  PRIMARY KEY(collectionId, assetId)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_voice_versions (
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

CREATE TABLE IF NOT EXISTS live_mixcut_formula_material_speech_references (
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

CREATE TABLE IF NOT EXISTS "live_mixcut_formula_material_folders" (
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

CREATE TABLE IF NOT EXISTS live_mixcut_formula_luna_stage_cache (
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

CREATE TABLE IF NOT EXISTS live_mixcut_formula_luna_binding_decisions (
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

CREATE TABLE IF NOT EXISTS live_mixcut_formula_disabled_materials (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  assetId TEXT NOT NULL REFERENCES live_mixcut_assets(id) ON DELETE CASCADE,
  PRIMARY KEY(collectionId, assetId)
);

CREATE TABLE IF NOT EXISTS live_mixcut_formula_script_line_maps (
  collectionId TEXT NOT NULL REFERENCES live_mixcut_formula_collections(id) ON DELETE CASCADE,
  scriptsSessionId TEXT NOT NULL,
  scriptKey TEXT NOT NULL,
  linesJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY(scriptsSessionId, scriptKey)
);

CREATE TABLE IF NOT EXISTS live_mixcut_batch_preview_proxy_settings (
  batchId TEXT PRIMARY KEY REFERENCES live_mixcut_productions(id) ON DELETE CASCADE,
  projectId TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('enabled', 'skipped')),
  decidedAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_asset_preview_proxies (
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

CREATE TABLE IF NOT EXISTS live_mixcut_asset_filmstrips (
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

CREATE TABLE IF NOT EXISTS live_mixcut_viral_point_filter_cache (
  filterKey TEXT PRIMARY KEY,
  templateFingerprint TEXT NOT NULL,
  modelIdentityJson TEXT NOT NULL,
  resultJson TEXT NOT NULL CHECK(json_valid(resultJson)),
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_mixcut_lut_catalog (
  id TEXT PRIMARY KEY,
  contentFingerprint TEXT NOT NULL UNIQUE,
  displayName TEXT NOT NULL,
  relativePath TEXT NOT NULL UNIQUE,
  fileSizeBytes INTEGER CHECK(fileSizeBytes IS NULL OR fileSizeBytes > 0),
  verifiedAt TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

${LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL};

CREATE INDEX IF NOT EXISTS idx_live_mixcut_productions_project
        ON live_mixcut_productions(projectId, updatedAt);

CREATE UNIQUE INDEX IF NOT EXISTS idx_live_mixcut_assets_identity
        ON live_mixcut_assets(projectId, contentFingerprint);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_assets_project
        ON live_mixcut_assets(projectId, updatedAt);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_asset_analysis_asset
        ON live_mixcut_asset_analysis(assetId, createdAt);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_production_versions_batch
        ON live_mixcut_production_versions(batchId, versionNumber);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_asset_pool_items_version
        ON live_mixcut_asset_pool_items(batchVersionId, assetId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_script_snapshots_version
        ON live_mixcut_script_snapshots(batchVersionId, sourceScriptId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_output_plans_version
        ON live_mixcut_output_plans(batchVersionId, seq);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_output_versions_plan
        ON live_mixcut_output_versions(planId, versionNumber);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_artifacts_plan ON live_mixcut_artifacts(outputPlanId, createdAt);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_scripts_owner_version
        ON live_mixcut_scripts(ownerBatchVersionId, createdAt);

CREATE UNIQUE INDEX IF NOT EXISTS idx_live_mixcut_external_scripts_source
        ON live_mixcut_scripts(ownerBatchVersionId, externalSourceId)
        WHERE sourceKind = 'external';

CREATE INDEX IF NOT EXISTS idx_live_mixcut_asset_sources_asset
        ON live_mixcut_asset_sources(assetId, createdAt);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_allocation_runs_version
        ON live_mixcut_allocation_runs(batchVersionId, createdAt, id);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_versions_current_allocation
        ON live_mixcut_production_versions(currentAllocationRunId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_asset_exclusions_version
        ON live_mixcut_asset_exclusions(batchVersionId, assetId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_output_versions_allocation
        ON live_mixcut_output_versions(allocationRunId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_script_narrations_version
        ON live_mixcut_script_narrations(batchVersionId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_collections_project ON live_mixcut_formula_collections(projectId, batchId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_bindings_code ON live_mixcut_formula_asset_bindings(collectionId, logicalCode);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_profiles_collection ON live_mixcut_formula_material_profiles(collectionId, bindingId, revision DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_runs_collection ON live_mixcut_formula_material_organize_runs(collectionId, startedAt DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_tasks_batch
        ON live_mixcut_tasks(batchId, status, createdAt);

CREATE UNIQUE INDEX IF NOT EXISTS idx_live_mixcut_tasks_request_key
        ON live_mixcut_tasks(requestKey) WHERE requestKey IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_live_mixcut_task_attempts_task
        ON live_mixcut_task_attempts(taskId, attemptNumber);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_source_speech_project
  ON live_mixcut_formula_source_speech_cache(projectId, contentFingerprint);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_template_entries_library
  ON live_mixcut_viral_template_entries(libraryId, status, category, subCategory);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_detail_images_project
  ON live_mixcut_viral_detail_images(projectId, sortOrder);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_selling_points_library
  ON live_mixcut_viral_selling_points(libraryId, ordinal);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_extract_runs_project
  ON live_mixcut_viral_extract_runs(projectId, startedAt DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_write_runs_batch
  ON live_mixcut_viral_write_runs(batchId, startedAt DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_viral_scripts_batch
  ON live_mixcut_viral_scripts(batchId, platform, ordinal, copyIndex);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_audio_loudness_measured
  ON live_mixcut_audio_loudness(measuredAt);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_detail_latest
  ON live_mixcut_formula_material_detail_versions(collectionId, assetId, revision DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_folder_classifications_status
  ON live_mixcut_formula_material_folder_classifications(collectionId, status);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_voice_latest
  ON live_mixcut_formula_material_voice_versions(collectionId, assetId, revision DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_speech_reference_latest
  ON live_mixcut_formula_material_speech_references(collectionId, assetId, revision DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_material_folders_folder
  ON live_mixcut_formula_material_folders(collectionId, folder, assetId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_luna_stage_lookup
  ON live_mixcut_formula_luna_stage_cache(
    projectId, projectTaskScope, contentFingerprint, stage, cacheKey
  );

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_luna_binding_latest
  ON live_mixcut_formula_luna_binding_decisions(collectionId, bindingId, revision DESC);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_formula_script_line_maps_session
  ON live_mixcut_formula_script_line_maps(collectionId, scriptsSessionId);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_asset_preview_proxies_path
  ON live_mixcut_asset_preview_proxies(proxyPath);

CREATE INDEX IF NOT EXISTS idx_live_mixcut_lut_catalog_status
  ON live_mixcut_lut_catalog(status, createdAt);

CREATE VIEW IF NOT EXISTS live_mixcut_formula_execution_stages AS
  SELECT id,requestId,planId,kind,revision,id AS selectionStageId,NULL AS assetId FROM live_mixcut_formula_stages
  UNION ALL
  SELECT a.id,s.requestId,s.planId,'source_speech',a.revision,s.id,a.assetId
    FROM live_mixcut_formula_speech_stages a JOIN live_mixcut_formula_stages s ON s.id=a.selectionStageId
  UNION ALL
  SELECT a.id,s.requestId,s.planId,'audio_mapping',a.revision,s.id,NULL
    FROM live_mixcut_formula_audio_mapping_stages a JOIN live_mixcut_formula_stages s ON s.id=a.selectionStageId
  UNION ALL
  SELECT n.id,s.requestId,s.planId,'narration',a.revision,s.id,NULL
    FROM live_mixcut_formula_narration_stages n JOIN live_mixcut_formula_audio_mapping_stages a ON a.id=n.audioMappingStageId
    JOIN live_mixcut_formula_stages s ON s.id=a.selectionStageId
  UNION ALL
  SELECT t.id,s.requestId,s.planId,'timeline',a.revision,s.id,NULL
    FROM live_mixcut_formula_timeline_stages t JOIN live_mixcut_formula_audio_mapping_stages a ON a.id=t.audioMappingStageId
    JOIN live_mixcut_formula_stages s ON s.id=a.selectionStageId
  UNION ALL
  SELECT e.id,s.requestId,s.planId,'execution',e.revision,s.id,NULL
    FROM live_mixcut_formula_execution_checks e JOIN live_mixcut_formula_output_versions f ON f.outputVersionId=e.outputVersionId
    JOIN live_mixcut_formula_timeline_stages t ON t.id=f.timelineStageId
    JOIN live_mixcut_formula_audio_mapping_stages a ON a.id=t.audioMappingStageId JOIN live_mixcut_formula_stages s ON s.id=a.selectionStageId
  UNION ALL
  SELECT j.id,s.requestId,s.planId,'judgment',j.revision,s.id,NULL
    FROM live_mixcut_formula_judgment_stages j JOIN live_mixcut_formula_stages s ON s.id=j.selectionStageId
  UNION ALL
  SELECT v.id,s.requestId,s.planId,'voice',v.revision,s.id,NULL
    FROM live_mixcut_formula_voice_stages v JOIN live_mixcut_formula_stages s ON s.id=v.selectionStageId
  UNION ALL
  SELECT n.id,s.requestId,s.planId,'voice_narration',v.revision,s.id,NULL
    FROM live_mixcut_formula_voice_narration_stages n JOIN live_mixcut_formula_voice_stages v ON v.id=n.voiceStageId
    JOIN live_mixcut_formula_stages s ON s.id=v.selectionStageId
  UNION ALL
  SELECT sc.id,s.requestId,s.planId,'schedule',sc.revision,s.id,NULL
    FROM live_mixcut_formula_schedule_stages sc JOIN live_mixcut_formula_stages s ON s.id=sc.selectionStageId
  UNION ALL
  SELECT e.id,s.requestId,s.planId,'execution',e.revision,s.id,NULL
    FROM live_mixcut_formula_schedule_execution_checks e
    JOIN live_mixcut_formula_schedule_output_versions f ON f.outputVersionId=e.outputVersionId
    JOIN live_mixcut_formula_schedule_stages sc ON sc.id=f.scheduleStageId
    JOIN live_mixcut_formula_stages s ON s.id=sc.selectionStageId;

CREATE VIEW IF NOT EXISTS live_mixcut_formula_output_lineage AS
  SELECT f.outputVersionId,f.timelineStageId AS sourceStageId,'timeline' AS sourceKind,s.planId,s.selectionStageId,s.requestId,
    t.narrationStageId AS narrationStageId
  FROM live_mixcut_formula_output_versions f
  JOIN live_mixcut_formula_execution_stages s ON s.id=f.timelineStageId
  JOIN live_mixcut_formula_timeline_stages t ON t.id=f.timelineStageId
  UNION ALL
  SELECT f.outputVersionId,f.scheduleStageId,'schedule',s2.planId,s.selectionStageId,s2.requestId,s.narrationStageId
  FROM live_mixcut_formula_schedule_output_versions f
  JOIN live_mixcut_formula_schedule_stages s ON s.id=f.scheduleStageId
  JOIN live_mixcut_formula_stages s2 ON s2.id=s.selectionStageId;

CREATE VIEW IF NOT EXISTS live_mixcut_formula_execution_lineage AS
  SELECT e.id,e.outputVersionId,e.inputKey,e.revision,s.planId,s.selectionStageId,s.requestId,'timeline' AS sourceKind
  FROM live_mixcut_formula_execution_checks e JOIN live_mixcut_formula_execution_stages s ON s.id=e.id
  UNION ALL
  SELECT e.id,e.outputVersionId,e.inputKey,e.revision,s2.planId,s.selectionStageId,s2.requestId,'schedule'
  FROM live_mixcut_formula_schedule_execution_checks e
  JOIN live_mixcut_formula_schedule_output_versions f ON f.outputVersionId=e.outputVersionId
  JOIN live_mixcut_formula_schedule_stages s ON s.id=f.scheduleStageId
  JOIN live_mixcut_formula_stages s2 ON s2.id=s.selectionStageId;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_mode_immutable BEFORE UPDATE OF planningMode ON live_mixcut_productions
        WHEN OLD.planningMode <> NEW.planningMode
        BEGIN SELECT RAISE(ABORT, 'batch planning mode is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_version_mode_immutable BEFORE UPDATE OF planningMode ON live_mixcut_production_versions
        WHEN OLD.planningMode <> NEW.planningMode
        BEGIN SELECT RAISE(ABORT, 'batch version planning mode is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_version_mode_matches BEFORE INSERT ON live_mixcut_production_versions
        WHEN NEW.planningMode <> (SELECT planningMode FROM live_mixcut_productions WHERE id = NEW.batchId)
        BEGIN SELECT RAISE(ABORT, 'batch version planning mode mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_confirmed_import_immutable BEFORE UPDATE ON live_mixcut_formula_import_sessions
        WHEN OLD.state = 'confirmed'
        BEGIN SELECT RAISE(ABORT, 'confirmed formula import is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_collection_owner BEFORE INSERT ON live_mixcut_formula_collections
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_productions WHERE id=NEW.batchId AND projectId=NEW.projectId AND planningMode='formula')
        BEGIN SELECT RAISE(ABORT, 'formula collection owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_collection_owner_immutable BEFORE UPDATE OF projectId, batchId ON live_mixcut_formula_collections
        WHEN OLD.projectId<>NEW.projectId OR OLD.batchId<>NEW.batchId
        BEGIN SELECT RAISE(ABORT, 'formula collection owner immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_binding_owner BEFORE INSERT ON live_mixcut_formula_asset_bindings
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_collections c JOIN live_mixcut_assets a ON a.projectId=c.projectId
          WHERE c.id=NEW.collectionId AND a.id=NEW.assetId AND a.contentFingerprint=NEW.contentFingerprint)
        BEGIN SELECT RAISE(ABORT, 'formula asset owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_binding_identity_immutable BEFORE UPDATE OF collectionId, assetId, contentFingerprint, sourceName, sourcePath, detectedCode, excludedReason ON live_mixcut_formula_asset_bindings
        BEGIN SELECT RAISE(ABORT, 'formula source identity immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_material_profile_owner BEFORE INSERT ON live_mixcut_formula_material_profiles
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_asset_bindings b WHERE b.id=NEW.bindingId AND b.collectionId=NEW.collectionId)
        BEGIN SELECT RAISE(ABORT, 'formula material profile owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_material_profile_immutable BEFORE UPDATE ON live_mixcut_formula_material_profiles
        BEGIN SELECT RAISE(ABORT, 'formula material profile immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_settings_owner BEFORE INSERT ON live_mixcut_formula_settings
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_import_sessions s WHERE s.id=NEW.scriptsSessionId
          AND s.collectionId=NEW.collectionId AND s.kind='scripts' AND s.state='confirmed')
        BEGIN SELECT RAISE(ABORT, 'formula settings script owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_settings_immutable BEFORE UPDATE ON live_mixcut_formula_settings
        BEGIN SELECT RAISE(ABORT, 'formula settings immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_generation_owner BEFORE INSERT ON live_mixcut_formula_generation_requests
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_collections c
          JOIN live_mixcut_formula_settings s ON s.collectionId=c.id
          JOIN live_mixcut_production_versions v ON v.batchId=c.batchId AND v.planningMode='formula'
          WHERE c.id=NEW.collectionId AND c.projectId=NEW.projectId AND c.batchId=NEW.batchId
            AND s.id=NEW.settingsId AND v.id=NEW.batchVersionId)
        BEGIN SELECT RAISE(ABORT, 'formula generation owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_generation_output_owner BEFORE INSERT ON live_mixcut_formula_generation_outputs
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_generation_requests r
          JOIN live_mixcut_output_plans p ON p.batchVersionId=r.batchVersionId
          WHERE r.id=NEW.requestId AND p.id=NEW.planId)
        BEGIN SELECT RAISE(ABORT, 'formula generation output owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_generation_immutable BEFORE UPDATE ON live_mixcut_formula_generation_requests
        BEGIN SELECT RAISE(ABORT, 'formula generation input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_generation_output_immutable BEFORE UPDATE ON live_mixcut_formula_generation_outputs
        BEGIN SELECT RAISE(ABORT, 'formula generation output identity immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_stage_owner BEFORE INSERT ON live_mixcut_formula_stages
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_generation_outputs o WHERE o.planId=NEW.planId AND o.requestId=NEW.requestId)
        BEGIN SELECT RAISE(ABORT, 'formula stage owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_stage_immutable BEFORE UPDATE ON live_mixcut_formula_stages
        BEGIN SELECT RAISE(ABORT, 'formula stage immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_task_identity BEFORE UPDATE OF projectId,batchId,workType,targetKind,targetId ON live_mixcut_tasks
        WHEN (OLD.workType='formula_stage' OR NEW.workType='formula_stage') AND
          (OLD.projectId<>NEW.projectId OR OLD.batchId IS NOT NEW.batchId OR OLD.workType<>NEW.workType
            OR OLD.targetKind<>NEW.targetKind OR OLD.targetId<>NEW.targetId)
        BEGIN SELECT RAISE(ABORT, 'formula task identity immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_rules_owner BEFORE INSERT ON live_mixcut_formula_selection_rules
        WHEN NEW.scriptsSessionId IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_import_sessions s WHERE s.id=NEW.scriptsSessionId
            AND s.collectionId=NEW.collectionId AND s.kind='scripts' AND s.state='confirmed')
        BEGIN SELECT RAISE(ABORT, 'formula selection rules owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_rules_immutable BEFORE UPDATE ON live_mixcut_formula_selection_rules
        BEGIN SELECT RAISE(ABORT, 'formula selection rules immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_range_owner BEFORE INSERT ON live_mixcut_formula_asset_ranges
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_collections c JOIN live_mixcut_assets a ON a.projectId=c.projectId
          JOIN live_mixcut_formula_asset_bindings f ON f.collectionId=c.id AND f.assetId=a.id
          WHERE c.id=NEW.collectionId AND a.id=NEW.assetId AND a.contentFingerprint=NEW.contentFingerprint
            AND f.contentFingerprint=NEW.contentFingerprint AND f.excludedReason IS NULL AND f.logicalCode IS NOT NULL)
        BEGIN SELECT RAISE(ABORT, 'formula range owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_range_immutable BEFORE UPDATE ON live_mixcut_formula_asset_ranges
        BEGIN SELECT RAISE(ABORT, 'formula range immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_reselection_owner BEFORE INSERT ON live_mixcut_formula_reselections
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_stages s JOIN live_mixcut_formula_stages b
          ON b.id=NEW.baseStageId AND b.planId=s.planId AND b.requestId=s.requestId AND b.kind=s.kind
          WHERE s.id=NEW.stageId AND s.planId=NEW.planId AND s.kind='select' AND s.revision=b.revision+1)
          OR (NEW.previousOutputVersionId IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM live_mixcut_output_versions v WHERE v.id=NEW.previousOutputVersionId AND v.planId=NEW.planId))
        BEGIN SELECT RAISE(ABORT, 'formula reselection owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_reselection_immutable BEFORE UPDATE ON live_mixcut_formula_reselections
        BEGIN SELECT RAISE(ABORT, 'formula reselection input immutable'); END;

${FORMULA_SPEECH_OWNER_SQL};

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_select_id_unique BEFORE INSERT ON live_mixcut_formula_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_speech_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_immutable BEFORE UPDATE ON live_mixcut_formula_speech_stages
        BEGIN SELECT RAISE(ABORT, 'formula speech input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_task_owner BEFORE INSERT ON live_mixcut_tasks
        WHEN NEW.workType='formula_stage' AND (NEW.targetKind<>'formula_stage' OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_execution_stages s JOIN live_mixcut_formula_generation_requests r ON r.id=s.requestId
          WHERE s.id=NEW.targetId AND r.projectId=NEW.projectId AND r.batchId=NEW.batchId))
        BEGIN SELECT RAISE(ABORT, 'formula task owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_audio_mapping_owner BEFORE INSERT ON live_mixcut_formula_audio_mapping_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_stages WHERE id=NEW.id) OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_stages s JOIN live_mixcut_stage_results x ON x.stageId=s.id
          WHERE s.id=NEW.selectionStageId AND s.kind='select' AND json_extract(x.resultJson,'$.status')='selected')
        BEGIN SELECT RAISE(ABORT, 'formula audio mapping owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_audio_mapping_input_immutable BEFORE UPDATE ON live_mixcut_formula_audio_mapping_stages
        BEGIN SELECT RAISE(ABORT, 'formula audio mapping input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_select_audio_identity BEFORE INSERT ON live_mixcut_formula_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_audio_mapping_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_audio_identity BEFORE INSERT ON live_mixcut_formula_speech_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_audio_mapping_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_narration_owner BEFORE INSERT ON live_mixcut_formula_narration_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_stages WHERE id=NEW.id) OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_stage_results x WHERE x.stageId=NEW.audioMappingStageId
            AND json_extract(x.resultJson,'$.status')='mapped')
        BEGIN SELECT RAISE(ABORT, 'formula narration owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_narration_input_immutable BEFORE UPDATE ON live_mixcut_formula_narration_stages
        BEGIN SELECT RAISE(ABORT, 'formula narration input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_select_narration_identity BEFORE INSERT ON live_mixcut_formula_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_narration_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_narration_identity BEFORE INSERT ON live_mixcut_formula_speech_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_narration_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_mapping_narration_identity BEFORE INSERT ON live_mixcut_formula_audio_mapping_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_narration_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_timeline_owner BEFORE INSERT ON live_mixcut_formula_timeline_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_stages WHERE id=NEW.id) OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_stage_results x WHERE x.stageId=NEW.audioMappingStageId
            AND json_extract(x.resultJson,'$.status')='mapped'
            AND ((json_array_length(x.resultJson,'$.narrations')=0 AND NEW.narrationStageId IS NULL)
              OR (json_array_length(x.resultJson,'$.narrations')>0 AND EXISTS (
                SELECT 1 FROM live_mixcut_formula_narration_stages n JOIN live_mixcut_stage_results v ON v.stageId=n.id
                WHERE n.id=NEW.narrationStageId AND n.audioMappingStageId=NEW.audioMappingStageId AND json_extract(v.resultJson,'$.status')='ready'))))
        BEGIN SELECT RAISE(ABORT, 'formula timeline owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_timeline_input_immutable BEFORE UPDATE ON live_mixcut_formula_timeline_stages
        BEGIN SELECT RAISE(ABORT, 'formula timeline input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_select_timeline_identity BEFORE INSERT ON live_mixcut_formula_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_timeline_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_timeline_identity BEFORE INSERT ON live_mixcut_formula_speech_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_timeline_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_mapping_timeline_identity BEFORE INSERT ON live_mixcut_formula_audio_mapping_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_timeline_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_narration_timeline_identity BEFORE INSERT ON live_mixcut_formula_narration_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_timeline_stages WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_output_owner BEFORE INSERT ON live_mixcut_formula_output_versions
        WHEN NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_execution_stages s JOIN live_mixcut_stage_results x ON x.stageId=s.id
          JOIN live_mixcut_output_versions v ON v.planId=s.planId
          WHERE s.id=NEW.timelineStageId AND s.kind='timeline' AND v.id=NEW.outputVersionId
            AND json_extract(x.resultJson,'$.status')='planned'
            AND json_extract(v.arrangementJson,'$.formula.timelineStageId')=s.id
            AND json_extract(v.arrangementJson,'$.formula.selectionStageId')=s.selectionStageId
            AND json_extract(v.arrangementJson,'$.formula.version')=1
            AND json_extract(v.arrangementJson,'$.audioPlan.version')=1)
        BEGIN SELECT RAISE(ABORT, 'formula output owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_output_link_immutable BEFORE UPDATE ON live_mixcut_formula_output_versions
        BEGIN SELECT RAISE(ABORT, 'formula output link immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_output_basis_immutable BEFORE UPDATE OF arrangementJson ON live_mixcut_output_versions
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_output_versions WHERE outputVersionId=OLD.id)
          AND json_extract(NEW.arrangementJson,'$.formula') IS NOT json_extract(OLD.arrangementJson,'$.formula')
        BEGIN SELECT RAISE(ABORT, 'formula output basis immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_execution_check_owner BEFORE INSERT ON live_mixcut_formula_execution_checks
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_stages WHERE id=NEW.id) OR NOT EXISTS (
          SELECT 1 FROM live_mixcut_formula_output_versions f JOIN live_mixcut_output_versions o ON o.id=f.outputVersionId
          WHERE f.outputVersionId=NEW.outputVersionId
            AND json_extract(NEW.inputJson,'$.formula')=json_extract(o.arrangementJson,'$.formula'))
        BEGIN SELECT RAISE(ABORT, 'formula execution check owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_execution_check_immutable BEFORE UPDATE ON live_mixcut_formula_execution_checks
        BEGIN SELECT RAISE(ABORT, 'formula execution check immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_select_execution_identity BEFORE INSERT ON live_mixcut_formula_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_speech_execution_identity BEFORE INSERT ON live_mixcut_formula_speech_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_mapping_execution_identity BEFORE INSERT ON live_mixcut_formula_audio_mapping_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_narration_execution_identity BEFORE INSERT ON live_mixcut_formula_narration_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_timeline_execution_identity BEFORE INSERT ON live_mixcut_formula_timeline_stages
        WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'formula stage identity collision'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_input_revision_owner BEFORE INSERT ON live_mixcut_formula_input_revisions
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_productions b
          JOIN live_mixcut_production_versions v ON v.id=NEW.baseBatchVersionId AND v.batchId=b.id
          JOIN live_mixcut_formula_collections c ON c.batchId=b.id AND c.projectId=b.projectId
          JOIN live_mixcut_formula_generation_requests r ON r.batchVersionId=v.id AND r.batchId=b.id AND r.projectId=b.projectId
          WHERE b.id=NEW.batchId AND b.projectId=NEW.projectId AND b.deletedAt IS NULL AND b.planningMode='formula'
            AND b.currentVersionId=v.id AND v.inputState='frozen' AND c.revision=NEW.openedRevision)
        BEGIN SELECT RAISE(ABORT, 'formula input revision owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_input_revision_immutable BEFORE UPDATE ON live_mixcut_formula_input_revisions
        BEGIN SELECT RAISE(ABORT, 'formula input revision immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_speech_owner BEFORE INSERT ON live_mixcut_formula_manual_speech
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_collections c JOIN live_mixcut_assets a ON a.projectId=c.projectId
          JOIN live_mixcut_formula_asset_bindings f ON f.collectionId=c.id AND f.assetId=a.id
          WHERE c.id=NEW.collectionId AND a.id=NEW.assetId AND a.contentFingerprint=NEW.contentFingerprint
            AND c.revision=NEW.baseInputRevision AND f.contentFingerprint=NEW.contentFingerprint
            AND f.excludedReason IS NULL AND f.logicalCode IS NOT NULL)
        BEGIN SELECT RAISE(ABORT, 'formula manual speech owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_speech_immutable BEFORE UPDATE ON live_mixcut_formula_manual_speech
        BEGIN SELECT RAISE(ABORT, 'formula manual speech immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_audio_owner BEFORE INSERT ON live_mixcut_formula_manual_audio_inputs
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_reselections r
          JOIN live_mixcut_formula_audio_mapping_stages a ON a.selectionStageId=r.baseStageId
          WHERE r.stageId=NEW.stageId AND a.id=NEW.baseMappingStageId)
        BEGIN SELECT RAISE(ABORT, 'formula manual audio owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_audio_immutable BEFORE UPDATE ON live_mixcut_formula_manual_audio_inputs
        BEGIN SELECT RAISE(ABORT, 'formula manual audio input immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_replacement_hints_immutable BEFORE UPDATE ON live_mixcut_formula_replacement_hints
        BEGIN SELECT RAISE(ABORT, 'formula replacement hints immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_media_owner BEFORE INSERT ON live_mixcut_formula_manual_media
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_output_versions f
          JOIN live_mixcut_formula_execution_stages e ON e.id=f.timelineStageId
          JOIN live_mixcut_formula_generation_requests g ON g.id=e.requestId
          JOIN live_mixcut_assets a ON a.id=NEW.assetId AND a.projectId=g.projectId
          WHERE f.outputVersionId=NEW.outputVersionId AND g.projectId=NEW.projectId)
        BEGIN SELECT RAISE(ABORT, 'formula manual media owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_manual_media_immutable BEFORE UPDATE ON live_mixcut_formula_manual_media
        BEGIN SELECT RAISE(ABORT, 'formula manual media immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_external_narrations_owner BEFORE INSERT ON live_mixcut_formula_external_narrations
        WHEN NOT EXISTS (SELECT 1 FROM live_mixcut_formula_import_sessions s
          WHERE s.id=NEW.scriptsSessionId AND s.collectionId=NEW.collectionId AND s.kind='scripts' AND s.state='confirmed')
        BEGIN SELECT RAISE(ABORT, 'formula external narration owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_external_narrations_immutable BEFORE UPDATE ON live_mixcut_formula_external_narrations
        BEGIN SELECT RAISE(ABORT, 'formula external narration immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_judgment_stage_immutable BEFORE UPDATE ON live_mixcut_formula_judgment_stages
BEGIN SELECT RAISE(ABORT, 'formula judgment stage is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_voice_stage_immutable BEFORE UPDATE ON live_mixcut_formula_voice_stages
BEGIN SELECT RAISE(ABORT, 'formula voice stage is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_voice_narration_stage_immutable BEFORE UPDATE ON live_mixcut_formula_voice_narration_stages
BEGIN SELECT RAISE(ABORT, 'formula voice narration stage is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_owner BEFORE INSERT ON live_mixcut_formula_schedule_stages
WHEN NOT EXISTS (
  SELECT 1 FROM live_mixcut_formula_voice_stages v
  JOIN live_mixcut_formula_stages sel ON sel.id=v.selectionStageId
  WHERE v.id=NEW.voiceStageId AND v.selectionStageId=NEW.selectionStageId
    AND (NEW.narrationStageId IS NULL OR EXISTS (
      SELECT 1 FROM live_mixcut_formula_voice_narration_stages n
      WHERE n.id=NEW.narrationStageId AND n.voiceStageId=v.id)))
BEGIN SELECT RAISE(ABORT, 'formula schedule owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_input_immutable BEFORE UPDATE ON live_mixcut_formula_schedule_stages
BEGIN SELECT RAISE(ABORT, 'formula schedule stage is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_output_owner BEFORE INSERT ON live_mixcut_formula_schedule_output_versions
WHEN NOT EXISTS (
  SELECT 1 FROM live_mixcut_stage_results x
  JOIN live_mixcut_formula_schedule_stages s ON s.id=x.stageId
  JOIN live_mixcut_formula_stages sel ON sel.id=s.selectionStageId
  JOIN live_mixcut_output_versions v ON v.planId=sel.planId
  WHERE s.id=NEW.scheduleStageId AND v.id=NEW.outputVersionId
    AND json_extract(x.resultJson,'$.status')='planned'
    AND json_extract(v.arrangementJson,'$.formula.timelineStageId')=s.id
    AND json_extract(v.arrangementJson,'$.formula.selectionStageId')=s.selectionStageId
    AND json_extract(v.arrangementJson,'$.formula.version')=1
    AND json_extract(v.arrangementJson,'$.audioPlan.version')=1)
BEGIN SELECT RAISE(ABORT, 'formula schedule output owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_output_link_immutable BEFORE UPDATE ON live_mixcut_formula_schedule_output_versions
BEGIN SELECT RAISE(ABORT, 'formula schedule output link is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_execution_check_owner BEFORE INSERT ON live_mixcut_formula_schedule_execution_checks
WHEN NOT EXISTS (
  SELECT 1 FROM live_mixcut_formula_schedule_output_versions f
  JOIN live_mixcut_output_versions o ON o.id=f.outputVersionId
  WHERE f.outputVersionId=NEW.outputVersionId
    AND json_extract(NEW.inputJson,'$.formula')=json_extract(o.arrangementJson,'$.formula'))
BEGIN SELECT RAISE(ABORT, 'formula schedule execution check owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_execution_check_immutable BEFORE UPDATE ON live_mixcut_formula_schedule_execution_checks
BEGIN SELECT RAISE(ABORT, 'formula schedule execution check is immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_manual_media_owner BEFORE INSERT ON live_mixcut_formula_schedule_manual_media
WHEN NOT EXISTS (
  SELECT 1 FROM live_mixcut_formula_schedule_output_versions f
  JOIN live_mixcut_formula_schedule_stages s ON s.id=f.scheduleStageId
  JOIN live_mixcut_formula_stages sel ON sel.id=s.selectionStageId
  JOIN live_mixcut_formula_generation_requests g ON g.id=sel.requestId
  JOIN live_mixcut_assets a ON a.id=NEW.assetId AND a.projectId=g.projectId
  WHERE f.outputVersionId=NEW.outputVersionId AND g.projectId=NEW.projectId)
BEGIN SELECT RAISE(ABORT, 'formula schedule manual media owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_schedule_manual_media_immutable BEFORE UPDATE ON live_mixcut_formula_schedule_manual_media
BEGIN SELECT RAISE(ABORT, 'formula schedule manual media immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_material_detail_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_detail_versions
  BEGIN SELECT RAISE(ABORT, 'formula material detail version immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_material_voice_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_voice_versions
  BEGIN SELECT RAISE(ABORT, 'formula material voice version immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_material_speech_reference_immutable
  BEFORE UPDATE ON live_mixcut_formula_material_speech_references
  BEGIN SELECT RAISE(ABORT, 'formula material speech reference immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_luna_stage_cache_immutable
BEFORE UPDATE ON live_mixcut_formula_luna_stage_cache
BEGIN SELECT RAISE(ABORT, 'formula luna stage cache immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_formula_luna_binding_decision_immutable
BEFORE UPDATE ON live_mixcut_formula_luna_binding_decisions
BEGIN SELECT RAISE(ABORT, 'formula luna binding decision immutable'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_stage_result_owner
  BEFORE INSERT ON live_mixcut_stage_results
  WHEN NOT (EXISTS (SELECT 1 FROM live_mixcut_formula_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_speech_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_audio_mapping_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_narration_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_timeline_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_judgment_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_voice_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_voice_narration_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_execution_checks WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_schedule_stages WHERE id=NEW.stageId)
    OR EXISTS (SELECT 1 FROM live_mixcut_formula_schedule_execution_checks WHERE id=NEW.stageId))
  BEGIN SELECT RAISE(ABORT, 'stage result owner mismatch'); END;

CREATE TRIGGER IF NOT EXISTS live_mixcut_stage_result_immutable
  BEFORE UPDATE ON live_mixcut_stage_results
  BEGIN SELECT RAISE(ABORT, 'stage result immutable'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_speech_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_speech_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_audio_mapping_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_audio_mapping_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_narration_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_narration_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_timeline_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_timeline_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_judgment_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_judgment_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_voice_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_voice_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_voice_narration_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_voice_narration_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_execution_checks_restrict
  BEFORE DELETE ON live_mixcut_formula_execution_checks WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_schedule_stages_restrict
  BEFORE DELETE ON live_mixcut_formula_schedule_stages WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;

CREATE TRIGGER IF NOT EXISTS
  live_mixcut_stage_result_formula_schedule_execution_checks_restrict
  BEFORE DELETE ON live_mixcut_formula_schedule_execution_checks WHEN EXISTS (SELECT 1 FROM live_mixcut_stage_results WHERE stageId=OLD.id)
  BEGIN SELECT RAISE(ABORT, 'stage result still referenced'); END;
`;
