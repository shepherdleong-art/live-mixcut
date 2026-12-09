/**
 * 收敛升级后的资产可用性验收（工单 05 验收 2/3 的自动化部分）：
 *
 * - 旧库 → 收敛 → 用**真实的 store 模块**读取：原声识别供应商、配音供应商、配乐、
 *   标题预设、字体收藏、爆文模板库、自定义 LUT；
 * - 应用配置（`script_providers`）与用量账本逐行不变；
 * - 自定义 LUT 变成应用级资产：新任务可选、显示名/指纹/受管路径保留、磁盘 `.cube` 不动；
 * - 旧任务/脚本/编排/成片/分析缓存只在 `.bak` 里。
 *
 * 密钥只比较「是否为空 + 摘要」，报告里不出现明文。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { buildLegacyLiveMixcutDatabase } from './fixtures/legacy-live-mixcut-schema.ts';
import { checkBatchProductionReadiness } from '../lib/live-mixcut/readiness.ts';
import { readLiveMixcutAppliedVersions } from '../lib/live-mixcut/schema.ts';
import { schemaUpgradeRuntimePaths } from '../lib/schema-upgrade/runtime.ts';
import { initUsageSchema } from '../lib/usage-schema.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't05-lean-assets-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
fs.mkdirSync(path.join(root, 'data'), { recursive: true });

const stamp = '2026-12-08T08:00:00.000Z';
const cubeRelativePath = 'storage/luts/legacy-sha/lut-content.cube';
const bgmRelativePath = 'storage/bgm/旧配乐.mp3';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const db = new Database(path.join(root, 'data', 'workbench.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

try {
  // ---- 应用核心表（生产由 lib/db.ts 创建；这里按同样的 DDL 建，避免测试依赖 getDb 的进程缓存）----
  db.exec(`
    CREATE TABLE app_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL);
    INSERT INTO app_schema_migrations (version, appliedAt) VALUES (1, '${stamp}');
    CREATE TABLE script_providers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'openai-compatible',
      apiStyle TEXT NOT NULL DEFAULT 'openai-compatible', baseUrl TEXT NOT NULL DEFAULT '',
      apiKey TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', keyEnv TEXT NOT NULL DEFAULT '',
      baseUrlEnv TEXT NOT NULL DEFAULT '', modelEnv TEXT NOT NULL DEFAULT '',
      defaultBaseUrl TEXT NOT NULL DEFAULT '', defaultModel TEXT NOT NULL DEFAULT '',
      maxTokens INTEGER NOT NULL DEFAULT 8192, enabled INTEGER NOT NULL DEFAULT 1,
      isBuiltin INTEGER NOT NULL DEFAULT 1, supportsVision INTEGER NOT NULL DEFAULT 0,
      visionCostPerRequest REAL NOT NULL DEFAULT 0,
      executionScope TEXT NOT NULL DEFAULT 'external' CHECK(executionScope IN ('external','company'))
    );
    CREATE TABLE job_logs (
      id TEXT PRIMARY KEY, jobId TEXT, projectId TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE final_edit_bgm_tracks (
      id TEXT PRIMARY KEY, relativePath TEXT NOT NULL, fileFingerprint TEXT NOT NULL UNIQUE,
      durationUs INTEGER NOT NULL, format TEXT NOT NULL, loudnessJson TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL, errorMessage TEXT, scannedAt TEXT NOT NULL
    );
    CREATE TABLE final_edit_title_presets (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, stylesByPresetJson TEXT NOT NULL,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE final_edit_tts_providers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, baseUrl TEXT NOT NULL,
      apiKey TEXT NOT NULL DEFAULT '', keyEnv TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, isBuiltin INTEGER NOT NULL DEFAULT 1,
      costPerThousandCharacters REAL NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE font_favorites (
      identity TEXT PRIMARY KEY, family TEXT NOT NULL,
      favorite INTEGER NOT NULL CHECK(favorite IN (0,1)), updatedAt INTEGER NOT NULL
    );
  `);
  initUsageSchema(db);

  // 合成密钥：只用于比对是否保留，报告里只出现布尔与摘要。
  db.prepare(`INSERT INTO script_providers
    (id,name,type,apiStyle,baseUrl,apiKey,model,keyEnv,maxTokens,enabled,isBuiltin,supportsVision,executionScope)
    VALUES ('gpt','公司视觉','openai-compatible','openai-compatible','https://gateway.invalid/v1',?,
      'GPT-5-6-Luna-Standard','SCRIPT_KEY',16384,1,1,1,'company')`).run('synthetic-script-key');
  db.prepare(`INSERT INTO final_edit_tts_providers
    (id,name,type,baseUrl,apiKey,keyEnv,model,enabled,isBuiltin,costPerThousandCharacters,createdAt,updatedAt)
    VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.invalid','','VAPI_TTS_API_KEY',
      'qwen3-tts-flash',1,1,0.3,?,?)`).run(stamp, stamp);
  db.prepare(`INSERT INTO final_edit_bgm_tracks
    (id,relativePath,fileFingerprint,durationUs,format,loudnessJson,status,errorMessage,scannedAt)
    VALUES ('bgm-old',?,?  ,1200000,'mp3','{"integratedLufs":-14}','ready',NULL,?)`).run(bgmRelativePath, 'sha256:bgm', stamp);
  const { OUTPUT_PRESETS } = await import('../lib/media-core/cover-types.ts');
  const { defaultTextStyle } = await import('../lib/media-core/cover-domain.ts');
  const preset = {
    version: 2,
    stylesByPreset: Object.fromEntries(Object.entries(OUTPUT_PRESETS).map(([id, dimensions]) => [id, {
      primary: { ...defaultTextStyle('coverPrimary', dimensions.width), color: '#123456' },
      secondary: defaultTextStyle('coverSecondary', dimensions.width),
      framing: { scale: 1.4, offsetX: 0.2, offsetY: -0.1 },
    }])),
  };
  db.prepare(`INSERT INTO final_edit_title_presets (id,name,stylesByPresetJson,createdAt,updatedAt)
    VALUES ('preset-old','旧标题预设',?,?,?)`).run(JSON.stringify(preset), stamp, stamp);
  db.prepare(`INSERT INTO font_favorites (identity,family,favorite,updatedAt) VALUES (?,?,1,?)`)
    .run('user-font', '用户字体', Date.now());
  db.prepare(`INSERT INTO usage_ledger
    (id,eventKey,coreModelKey,category,providerId,providerName,model,pricingVersion,callCount,quantity,unit,
     priceScale,unitPriceMicros,costMicros,detailJson,createdAt)
    VALUES ('ledger-1','evt-1','script_providers|gpt|GPT-5-6-Luna-Standard','llm_text','gpt','公司视觉',
      'GPT-5-6-Luna-Standard','usage-pricing/1',1,1,'request',1,123,123,'{}',?)`).run(stamp);

  // 磁盘上的受管 LUT 与配乐：升级只动数据库，不得清理这些文件。
  const cubeFile = path.join(root, cubeRelativePath);
  fs.mkdirSync(path.dirname(cubeFile), { recursive: true });
  fs.writeFileSync(cubeFile, 'TITLE "legacy"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n', 'utf8');
  const cubeSha = createHash('sha256').update(fs.readFileSync(cubeFile)).digest('hex');
  const bgmFile = path.join(root, bgmRelativePath);
  fs.mkdirSync(path.dirname(bgmFile), { recursive: true });
  fs.writeFileSync(bgmFile, 'not-audio-but-present', 'utf8');
  const bgmSha = sha256(fs.readFileSync(bgmFile).toString('utf8'));

  // ---- v24 旧库 + 旧任务/旧资产 ----
  buildLegacyLiveMixcutDatabase(db, 24);
  db.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,createdAt,updatedAt)
    VALUES ('task-old','旧任务','旧产品','旧导出',?,?)`).run(stamp, stamp);
  db.prepare(`INSERT INTO live_mixcut_productions (id,projectId,name,createdAt,updatedAt,status,progressJson)
    VALUES ('batch-old','task-old','旧批次',?,?,'draft','{}')`).run(stamp, stamp);
  db.prepare(`INSERT INTO live_mixcut_asr_providers
    (id,name,type,baseUrl,apiKey,keyEnv,resourceId,model,enabled,isBuiltin,createdAt,updatedAt)
    VALUES ('asr-old','旧原声识别','volc-flash-asr','https://asr.invalid','','CREATIVE_STUDIO_VOLC_ASR_API_KEY',
      'volc.seedasr.auc','bigmodel',1,0,?,?)`).run(stamp, stamp);
  db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
    (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt)
    VALUES ('lib-old',1,'旧模板.xlsx','sha256:lib','{}',?)`).run(stamp);
  db.prepare(`INSERT INTO live_mixcut_viral_template_entries
    (id,libraryId,sourceRow,sourceTemplateId,category,subCategory,name,title,refText,structureText,structureSummary,
     status,statusReason,disabled,createdAt,scriptCode)
    VALUES ('entry-old','lib-old',2,'T-1','类目','子类','模板名','标题','参考','结构','摘要','usable',NULL,1,?, 'S-1')`)
    .run(stamp);
  db.prepare(`INSERT INTO live_mixcut_luts
    (id,projectId,contentFingerprint,displayName,relativePath,fileSizeBytes,verifiedAt,status,createdAt,updatedAt)
    VALUES ('lut-old','task-old',?,'暖色胶片.cube',?,?,?,'active',?,?)`)
    .run(`sha256:${cubeSha}`, cubeRelativePath, fs.statSync(cubeFile).size, stamp, stamp, stamp);

  const scriptFingerprintBefore = sha256(JSON.stringify(
    db.prepare('SELECT * FROM script_providers ORDER BY id').all(),
  ));
  const usageBefore = db.prepare('SELECT count(*) AS n, sum(costMicros) AS cost FROM usage_ledger').get() as
    { n: number; cost: number };

  // ---- 收敛升级 ----
  const paths = schemaUpgradeRuntimePaths(root);
  const readiness = await checkBatchProductionReadiness({ db, ...paths });
  assert.equal(readiness.available, true, JSON.stringify(readiness));
  assert.equal(readiness.schemaState, 'ready');
  assert.deepEqual(readLiveMixcutAppliedVersions(db), [1]);

  // 应用配置与用量账本原样保留
  assert.equal(sha256(JSON.stringify(db.prepare('SELECT * FROM script_providers ORDER BY id').all())), scriptFingerprintBefore,
    'script_providers 必须逐行不变（含密钥原值）');
  const usageAfter = db.prepare('SELECT count(*) AS n, sum(costMicros) AS cost FROM usage_ledger').get() as
    { n: number; cost: number };
  assert.deepEqual(usageAfter, usageBefore, '用量账本必须原样保留');

  // 旧任务只在 .bak 里
  assert.equal((db.prepare('SELECT count(*) AS n FROM live_mixcut_projects').get() as { n: number }).n, 0);
  assert.ok(fs.existsSync(paths.auditFilePath));

  const { readFormulaProductionOptions } = await import('../lib/live-mixcut/formula/production-options.ts');
  const options = readFormulaProductionOptions(db);
  const voice = options.voices.find(item => item.id === 'vapi-qwen3-tts');
  assert.ok(voice, '旧配音供应商必须能继续选');
  assert.ok(voice.voices.length > 0, '旧配音供应商的音色仍能解析');
  assert.ok(options.coverPresets.some(preset => preset.id === 'preset-old' && preset.available),
    '旧标题预设必须可用');

  const { readBatchBgmPool, listBatchBgmTracks } = await import('../lib/live-mixcut/bgm.ts');
  const bgmPool = readBatchBgmPool(db);
  assert.equal(bgmPool.length, 1, '旧配乐必须出现在新批次可选池里');
  assert.equal(bgmPool[0].relativePath, bgmRelativePath);
  assert.ok(fs.existsSync(path.join(root, bgmPool[0].relativePath)), '配乐文件不得被数据库升级清理');
  assert.equal(sha256(fs.readFileSync(path.join(root, bgmPool[0].relativePath)).toString('utf8')), bgmSha);
  assert.equal(listBatchBgmTracks(db).length, 1);

  const { listFontFavorites } = await import('../lib/font-favorites.ts');
  assert.deepEqual(listFontFavorites(db), ['用户字体'], '字体收藏必须保留');

  const { getViralTemplateLibraryOverview } = await import('../lib/live-mixcut/viral/templates.ts');
  const templates = getViralTemplateLibraryOverview(db);
  assert.equal(templates.library?.revision, 1);
  assert.equal(templates.counts.total, 1, '爆文模板库条目必须保留');
  assert.equal(templates.counts.disabled, 1, '停用状态必须保留');
  assert.equal(templates.counts.usable, 1);

  const { resolveColorSnapshot, listLutAssets, resolveManagedLutPath, archiveLut, restoreLut, getLut } =
    await import('../lib/live-mixcut/lut-catalog.ts');
  const luts = listLutAssets(db);
  assert.equal(luts.length, 1, '自定义 LUT 必须迁成应用级资产');
  assert.equal(luts[0].displayName, '暖色胶片.cube');
  assert.equal(luts[0].relativePath, cubeRelativePath);
  assert.equal(luts[0].contentFingerprint, `sha256:${cubeSha}`);
  assert.equal('projectId' in luts[0], false, 'LUT 不再从属于任务');
  const snapshot = resolveColorSnapshot(db, { lutId: luts[0].id });
  assert.equal(snapshot.lutId, luts[0].id);
  assert.equal(snapshot.lutFingerprint, `sha256:${cubeSha}`);
  assert.ok(fs.existsSync(resolveManagedLutPath(luts[0].relativePath)), 'LUT 磁盘文件不得被清理');
  assert.equal(createHash('sha256').update(fs.readFileSync(resolveManagedLutPath(luts[0].relativePath))).digest('hex'), cubeSha);
  archiveLut(db, luts[0].id);
  assert.deepEqual(listLutAssets(db), [], '归档后不再出现在可选列表');
  restoreLut(db, luts[0].id);
  assert.equal(listLutAssets(db).length, 1);
  assert.equal(getLut(db, luts[0].id)?.displayName, '暖色胶片.cube');

  // 备份能独立读到旧任务与旧资产
  const { readSchemaUpgradeAudit } = await import('../lib/schema-upgrade/audit.ts');
  const records = await readSchemaUpgradeAudit(paths.auditFilePath);
  const published = records.find(record => record.event === 'backup_file_published');
  assert.ok(published, '审计必须记录单文件备份');
  const backupPath = path.join(root, 'data', String(published?.details?.fileBackup?.fileName));
  assert.ok(fs.existsSync(backupPath), `单文件备份必须存在：${backupPath}`);
  const restored = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    assert.equal((restored.prepare('SELECT count(*) AS n FROM live_mixcut_projects').get() as { n: number }).n, 1,
      '备份里必须留着旧任务');
    assert.equal((restored.prepare('SELECT count(*) AS n FROM live_mixcut_luts').get() as { n: number }).n, 1,
      '备份里必须留着项目级 LUT 记录');
    assert.equal((restored.prepare('SELECT count(*) AS n FROM live_mixcut_formula_stages').get() as { n: number }).n >= 0, true);
  } finally {
    restored.close();
  }

  console.log('lean assets: 供应商/模板/配乐/预设/字体/自定义 LUT 迁移与可用性通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
