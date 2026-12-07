import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 票 13：真实 v13 旧库升级到 v17。
 *
 * 旧数据直接按 v13 结构写入临时 SQLite，随后走生产 readiness/备份/锁/审计迁移。
 * 素材与导出文件都是本机真实文件；升级期间禁止任何 fetch，迁移只验收历史可读性，
 * 不补造新用途，也不分析、重排或改写旧成片。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-migration-compat-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousAsrKey = process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
const previousAsrUrl = process.env.CREATIVE_STUDIO_VOLC_ASR_URL;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
const db = new Database(path.join(root, 'workbench.db'));
const originalFetch = globalThis.fetch;

function fileHash(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

try {
  db.pragma('foreign_keys=ON');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { LIVE_MIXCUT_MIGRATIONS } = await import('../lib/live-mixcut/schema.ts');
  const { parseMaterialFilename } = await import('../lib/live-mixcut/formula/parse.ts');
  const { getFormulaMaterialIndex, refreshFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { selectFormulaScript } = await import('../lib/live-mixcut/formula/script-selection.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { readFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const {
    formulaGenerationMaterialSnapshot, isVoiceOverForGeneration, materialKindForGeneration,
    plannedLineForGeneration,
  } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const {
    createBatchProductionVersion, listProjectBatchProductions, setBatchProductionArchived, updateBatchProductionStatus,
  } = await import('../lib/live-mixcut/versions.ts');

  const latestSchemaVersion = LIVE_MIXCUT_MIGRATIONS.at(-1)!.version;
  const appliedAt = '2026-11-10T00:00:00.000Z';
  db.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  for (const migration of LIVE_MIXCUT_MIGRATIONS.filter(item => item.version <= 13)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO live_mixcut_schema_migrations (version,appliedAt) VALUES (?,?)')
      .run(migration.version, appliedAt);
  }
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_mixcut_formula_material_detail_versions'").get(), undefined);

  db.prepare(`INSERT INTO live_mixcut_projects
    (id,name,productName,exportDirName,batchId,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?)`)
    .run('p', '旧任务', '旧产品', 'legacy-task', 'batch-old', appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_productions
    (id,projectId,name,createdAt,updatedAt,status,currentVersionId,progressJson,controlState,archivedAt,planningMode)
    VALUES (?,?,?,?,?,'draft',?,?, 'running',NULL,'formula')`)
    .run('batch-old', 'p', '旧批次', appliedAt, appliedAt, 'pv-old', '{"kept":true}');

  const mediaDir = path.join(root, 'storage', 'live-mixcut', 'media', 'p');
  fs.mkdirSync(mediaDir, { recursive: true });
  const assets = new Map<string, {
    assetId: string; fingerprint: string; sourcePath: string; managedPath: string; rawHash: string; managedHash: string;
  }>();

  async function seedAsset(assetId: string, color: string): Promise<{
    assetId: string; fingerprint: string; sourcePath: string; managedPath: string; rawHash: string; managedHash: string;
  }> {
    const rawPath = path.join(root, `${assetId}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=1.2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', rawPath]);
    const managedPath = path.join(mediaDir, `${assetId}.mp4`);
    fs.copyFileSync(rawPath, managedPath);
    const rawHash = fileHash(rawPath);
    const managedHash = fileHash(managedPath);
    assert.equal(rawHash, managedHash);
    const fingerprint = `sha256:${rawHash}`;
    const locationJson = JSON.stringify({
      kind: 'managed',
      relativePath: path.relative(root, managedPath).replaceAll(path.sep, '/'),
    });
    db.prepare(`INSERT INTO live_mixcut_assets
      (id,projectId,sourceKind,locationJson,contentFingerprint,mediaKind,mediaJson,status,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,'{"durationUs":1200000,"width":64,"height":64}','online',?,?)`)
      .run(assetId, 'p', 'managed', locationJson, fingerprint, 'video', appliedAt, appliedAt);
    db.prepare(`INSERT INTO live_mixcut_asset_sources
      (id,assetId,sourceKind,locationJson,health,createdAt,lastVerifiedIdentityJson)
      VALUES (?,?,?,?,'healthy',?,NULL)`)
      .run(`source-${assetId}`, assetId, 'managed', locationJson, appliedAt);
    const record = { assetId, fingerprint, sourcePath: managedPath, managedPath, rawHash, managedHash };
    assets.set(assetId, record);
    return record;
  }

  const red = await seedAsset('asset-red', 'red');
  const blue = await seedAsset('asset-blue', 'blue');
  const yellow = await seedAsset('asset-yellow', 'gold');
  const green = await seedAsset('asset-green', 'green');
  const purple = await seedAsset('asset-purple', 'purple');

  const materialFields = {
    '逻辑编号': 'G1',
    '画面描述': '表格里的牛皮正面',
    '素材分组': '材质-头层牛皮',
    '平台标注': '抖快-淘宝信息流',
    '口播台词': '老计划台词',
    '类型': '口播',
    '是否全景': '否',
  };
  const materialRow = {
    key: '1:2',
    source: { sheet: '素材', row: 2, cells: {
      '逻辑编号': 'A2', '画面描述': 'B2', '素材分组': 'C2', '平台标注': 'D2',
      '口播台词': 'E2', '类型': 'F2', '是否全景': 'G2',
    } },
    logicalCode: 'G1',
    fields: materialFields,
  };
  const missingMaterialRow = {
    key: '1:3',
    source: { sheet: '素材', row: 3, cells: { '逻辑编号': 'A3', '画面描述': 'B3' } },
    logicalCode: 'G99',
    fields: { '逻辑编号': 'G99', '画面描述': '旧表里的缺号', '素材分组': '旧分组', '平台标注': '全平台' },
  };
  const scriptsRow = {
    key: '1:2',
    source: { sheet: '脚本', row: 2, cells: {
      '序号': 'A2', '平台': 'B2', '镜头数': 'C2', '预估时长(s)': 'D2',
      '画面分镜(逻辑镜号组合)': 'E2', '脚本文案': 'F2',
    } },
    scriptNumber: '1', platform: '抖音', targetDurationSec: 15,
    bodyText: '这款坐着真舒服。', originalFormula: 'G1 VO7 P3 S14 G99',
    formula: 'G1 VO7 P3 S14 G99', codes: ['G1', 'VO7', 'P3', 'S14', 'G99'],
  };
  const materialsPreview = {
    kind: 'materials', fingerprint: 'legacy-materials-fingerprint', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '素材', rowCount: 3, columnCount: 7, samples: [] }],
    rowCount: 2, rows: [materialRow, missingMaterialRow], issues: [],
  };
  const scriptsPreview = {
    kind: 'scripts', fingerprint: 'legacy-scripts-fingerprint', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '脚本', rowCount: 2, columnCount: 6, samples: [] }],
    rowCount: 1, rows: [scriptsRow], issues: [], scriptInputs: [],
  };
  db.prepare(`INSERT INTO live_mixcut_formula_collections
    (id,projectId,batchId,revision,materialsSessionId,scriptsSessionId,createdAt,updatedAt)
    VALUES (?,?,?,?,NULL,NULL,?,?)`)
    .run('collection-old', 'p', 'batch-old', 5, appliedAt, appliedAt);
  const insertSession = db.prepare(`INSERT INTO live_mixcut_formula_import_sessions
    (id,collectionId,kind,fingerprint,filename,baseRevision,previewJson,state,excludedKeysJson,
     confirmedRevision,createdAt,workbookBytes,draftRevision,extractionJson)
    VALUES (?,?,?,?,?,?,?,'confirmed','[]',?,?,NULL,0,NULL)`);
  insertSession.run('materials-old', 'collection-old', 'materials', materialsPreview.fingerprint,
    '旧素材.xlsx', 4, JSON.stringify(materialsPreview), 4, appliedAt);
  insertSession.run('scripts-old', 'collection-old', 'scripts', scriptsPreview.fingerprint,
    '旧脚本.xlsx', 5, JSON.stringify(scriptsPreview), 5, appliedAt);
  db.prepare('UPDATE live_mixcut_formula_collections SET materialsSessionId=?,scriptsSessionId=? WHERE id=?')
    .run('materials-old', 'scripts-old', 'collection-old');

  interface SeededBinding {
    id: string; assetId: string; fingerprint: string; sourceName: string; logicalCode: string;
  }
  const bindings = new Map<string, SeededBinding>();
  function seedBinding(id: string, assetId: string, sourceName: string, createdAt: string): SeededBinding {
    const parsed = parseMaterialFilename(sourceName);
    const asset = assets.get(assetId)!;
    db.prepare(`INSERT INTO live_mixcut_formula_asset_bindings
      (id,collectionId,assetId,contentFingerprint,sourceName,sourcePath,detectedCode,logicalCode,excludedReason,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,NULL,?,?)`)
      .run(id, 'collection-old', assetId, asset.fingerprint, sourceName, `旧素材/${sourceName}`,
        parsed.logicalCode, parsed.logicalCode ?? '', createdAt, createdAt);
    const binding = { id, assetId, fingerprint: asset.fingerprint, sourceName, logicalCode: parsed.logicalCode ?? '' };
    bindings.set(id, binding);
    return binding;
  }
  const redG1 = seedBinding('binding-red-g1', 'asset-red',
    'G1_正面展示_材质-牛皮_小红书.mp4', '2026-11-10T00:00:00.000Z');
  const redG10 = seedBinding('binding-red-g10', 'asset-red',
    'G10_旧别名_材质-牛皮_全平台.mp4', '2026-11-10T00:00:02.000Z');
  seedBinding('binding-blue-g1', 'asset-blue', 'G1_另一份_材质-科技布_详情页.mp4', '2026-11-10T00:00:03.000Z');
  seedBinding('binding-yellow-vo7', 'asset-yellow',
    'VO7_口播_单人出镜_“这款坐着真舒服。”_全平台.mp4', '2026-11-10T00:00:04.000Z');
  seedBinding('binding-green-p3', 'asset-green', 'P3_全景_整体外观_有人出镜_全平台.mp4', '2026-11-10T00:00:05.000Z');
  seedBinding('binding-purple-s14', 'asset-purple', 'S14_整体外观_无人出镜_全平台.mp4', '2026-11-10T00:00:06.000Z');

  function sourceRecord(binding: SeededBinding, table: Record<string, unknown> | null): Record<string, unknown> {
    const parsed = parseMaterialFilename(binding.sourceName);
    // 与 readFormulaMaterialNotes 当年的输入指纹构造保持一致：只留内容判断字段。
    const legacyTable = table && 'fields' in table
      ? (() => {
        const fields = Object.fromEntries(Object.entries(table.fields as Record<string, string>)
          .filter(([key]) => /描述|台词|动作|卖点|花字|类别|场景|分类|用途|口播|景别|运镜|平台|全景/.test(key)
            && !/路径|链接|文件/.test(key)));
        return {
          sessionId: table.sessionId,
          sheet: table.sheet,
          row: table.row,
          cells: Object.fromEntries(Object.keys(fields).map(key => [key, (table.cells as Record<string, string>)[key]])),
          fields,
          logicalCode: table.logicalCode,
        };
      })()
      : table;
    return {
      bindingId: binding.id,
      assetId: binding.assetId,
      contentFingerprint: binding.fingerprint,
      filename: binding.sourceName,
      logicalCode: binding.logicalCode,
      filenameCode: parsed.logicalCode,
      voLine: parsed.voLine,
      wide: parsed.wide,
      wideExperience: parsed.wideExperience,
      table: legacyTable,
    };
  }
  const definition = {
    sessionId: 'materials-old',
    sheet: materialRow.source.sheet,
    row: materialRow.source.row,
    cells: Object.fromEntries(Object.keys(materialFields).map(key => [key, materialRow.source.cells[key as keyof typeof materialRow.source.cells]])),
    fields: materialFields,
    logicalCode: 'G1',
  };
  const redG1Source = sourceRecord(redG1, definition);
  const redG10Source = sourceRecord(redG10, null);
  const insertProfile = db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
    (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,?,?,?,?, 'manual',?,?)`);
  function insertManualProfile(id: string, binding: SeededBinding, source: Record<string, unknown>,
    revision: number, description: string, createdAt: string): void {
    const content = {
      description,
      category: '材质展示',
      sellingPoints: ['牛皮'],
      actions: ['翻转展示'],
      speech: 'no',
      evidence: [],
    };
    insertProfile.run(id, 'collection-old', binding.id, revision,
      createHash('sha256').update(JSON.stringify(source)).digest('hex'),
      JSON.stringify(source), JSON.stringify(content), JSON.stringify({ basis: 'manual' }), createdAt);
  }
  insertManualProfile('profile-g1-v1', redG1, redG1Source, 1, '旧人工说明 v1', '2026-11-10T00:00:00.000Z');
  insertManualProfile('profile-g1-v2', redG1, redG1Source, 2, '旧人工说明 v2（G1）', '2026-11-10T00:00:01.000Z');
  insertManualProfile('profile-g10-v1', redG10, redG10Source, 1, '最近人工修订（G10）', '2026-11-10T00:00:02.000Z');

  db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
    (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
    VALUES (?,?,?,?,?,?,?)`)
    .run('range-red', 'collection-old', 'asset-red', red.fingerprint, 1,
      JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 1_200_000,
        ranges: [{ id: 'old-range-id', label: '旧人工片段', inUs: 100_000, outUs: 1_100_000, protected: null }] }),
      '2026-11-10T00:01:00.000Z');

  const analysisJson = {
    method: 'action-frames/1', summary: '旧画面分析', sellingPoints: ['金属脚'], semanticTags: [],
    qualityIssues: [], coverFrameTimesUs: [200_000],
    usableRanges: [{ startUs: 100_000, endUs: 1_100_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 1_200_000, description: '旧场景', labels: [], qualityScore: 0.8 }],
  };
  db.prepare(`INSERT INTO live_mixcut_formula_material_analysis
    (id,projectId,contentFingerprint,durationUs,usableInUs,usableOutUs,description,providerId,providerName,model,analysisJson,analyzedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('analysis-red', 'p', red.fingerprint, 1_200_000, 100_000, 1_100_000, '旧画面分析',
      'fixture-vision', '旧画面模型', 'fixture/1', JSON.stringify(analysisJson), '2026-11-10T00:01:10.000Z');

  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true);
  const speechIdentityJson = JSON.stringify(speechService.identity);
  db.prepare(`INSERT INTO live_mixcut_formula_source_speech_cache
    (id,projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt)
    VALUES (?,?,?,?,?,'transcribed',?,?)`)
    .run('speech-yellow', 'p', yellow.fingerprint, speechIdentityJson, 1_200_000,
      JSON.stringify({
        text: '这款坐着真舒服',
        words: [
          { text: '这款', startUs: 100_000, endUs: 300_000 },
          { text: '坐着', startUs: 300_000, endUs: 500_000 },
          { text: '真', startUs: 500_000, endUs: 700_000 },
          { text: '舒服', startUs: 700_000, endUs: 900_000 },
        ],
        transcriptionIdentity: speechService.identity,
      }), '2026-11-10T00:01:20.000Z');

  db.prepare(`INSERT INTO live_mixcut_formula_settings
    (id,collectionId,revision,scriptsSessionId,contentJson,createdAt)
    VALUES (?,?,?,?,?,?)`)
    .run('settings-old', 'collection-old', 1, 'scripts-old',
      JSON.stringify({ selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] } }),
      '2026-11-10T00:02:00.000Z');
  db.prepare(`INSERT INTO live_mixcut_production_versions
    (id,batchId,versionNumber,copyCount,defaultsJson,createdAt,inputState,frozenAt,planningMode)
    VALUES (?,?,?,?,?,?,'draft',NULL,'formula')`)
    .run('pv-old', 'batch-old', 1, 1, '{}', '2026-11-10T00:02:00.000Z');

  const scriptCodes = ['G1', 'VO7', 'P3', 'S14', 'G99'];
  const indexBefore = getFormulaMaterialIndex(db, 'p', 'batch-old');
  const selectionBindings = (index: typeof indexBefore) => index.bindings.map(binding => ({
    assetId: binding.assetId, contentFingerprint: binding.contentFingerprint, fileName: binding.sourceName,
    logicalCode: binding.logicalCode, available: binding.available, excludedReason: binding.excludedReason,
  }));
  const selectionBefore = selectFormulaScript({
    scriptNumber: '1', copyIndex: 1, codes: scriptCodes, bindings: selectionBindings(indexBefore),
  });
  const frozenInput = {
    formatVersion: 1,
    algorithmVersion: 'formula-input/1',
    collectionId: 'collection-old',
    inputRevision: 5,
    previousBatchVersionId: null,
    settings: { id: 'settings-old', revision: 1 },
    scripts: [scriptsRow],
    sessions: [materialsPreview, scriptsPreview],
    materialIndex: indexBefore,
    materialNotes: [{ bindingId: 'binding-red-g1', frozenDescription: '冻结时的旧人工说明' }],
    selectionRules: null,
    assetRanges: [{ assetId: 'asset-red', ranges: [{ inUs: 100_000, outUs: 1_100_000 }] }],
    manualSpeech: [{ assetId: 'asset-yellow', mode: 'automatic' }],
    replacementHints: null,
    externalNarrations: [],
    mediaSources: [{ assetId: 'asset-red', sources: [{ id: 'source-asset-red' }] }],
  };
  db.prepare(`INSERT INTO live_mixcut_formula_generation_requests
    (id,projectId,batchId,collectionId,batchVersionId,settingsId,inputRevision,requestKey,seed,inputJson,createdAt,rulesVersion)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('request-old', 'p', 'batch-old', 'collection-old', 'pv-old', 'settings-old', 5,
      'legacy-request', 'legacy-seed', JSON.stringify(frozenInput), '2026-11-10T00:03:00.000Z',
      'formula-generation/1');

  const exportDir = path.join(root, 'storage', 'live-mixcut', 'exports', 'legacy-task', '成片');
  fs.mkdirSync(exportDir, { recursive: true });
  const oldExportVideo = path.join(exportDir, '旧成片.mp4');
  const oldExportSheet = path.join(exportDir, '旧清单.csv');
  fs.writeFileSync(oldExportVideo, Buffer.from('legacy-video-bytes'));
  fs.writeFileSync(oldExportSheet, Buffer.from('legacy-manifest'));
  const exportHashes = { video: fileHash(oldExportVideo), manifest: fileHash(oldExportSheet) };
  const sourceHashes = Object.fromEntries([red, blue, yellow, green, purple].map(asset => [
    asset.assetId, { raw: asset.rawHash, managed: asset.managedHash },
  ]));
  const productionBefore = db.prepare(`SELECT id,status,currentVersionId,progressJson,controlState,archivedAt,planningMode
    FROM live_mixcut_productions WHERE id='batch-old'`).get();
  const preservedCounts = () => Object.fromEntries(Object.entries({
    assets: 'live_mixcut_assets',
    sources: 'live_mixcut_asset_sources',
    bindings: 'live_mixcut_formula_asset_bindings',
    profiles: 'live_mixcut_formula_material_profiles',
    ranges: 'live_mixcut_formula_asset_ranges',
    analyses: 'live_mixcut_formula_material_analysis',
    speechCaches: 'live_mixcut_formula_source_speech_cache',
    settings: 'live_mixcut_formula_settings',
    requests: 'live_mixcut_formula_generation_requests',
    versions: 'live_mixcut_production_versions',
    tasks: 'live_mixcut_tasks',
    folderSets: 'live_mixcut_formula_material_folder_sets',
    details: 'live_mixcut_formula_material_detail_versions',
    classifications: 'live_mixcut_formula_material_folder_classifications',
    voices: 'live_mixcut_formula_material_voice_versions',
    references: 'live_mixcut_formula_material_speech_references',
  }).map(([key, table]) => {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    return [key, exists
      ? (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count
      : 0];
  }));
  const countsBefore = preservedCounts();

  let modelCalls = 0;
  globalThis.fetch = (async () => {
    modelCalls += 1;
    throw new Error('迁移不得调用模型或外部服务');
  }) as typeof fetch;
  let upgraded;
  try {
    upgraded = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(upgraded.available, true, JSON.stringify(upgraded));
  assert.equal(upgraded.schemaState, 'ready');
  assert.equal(upgraded.targetVersion, latestSchemaVersion);
  assert.deepEqual(upgraded.appliedVersions, [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  assert.equal(modelCalls, 0, '升级不调用任何模型或网络');

  assert.deepEqual(db.prepare(`SELECT id,status,currentVersionId,progressJson,controlState,archivedAt,planningMode
    FROM live_mixcut_productions WHERE id='batch-old'`).get(), productionBefore, '升级不改批次状态、进度或当前版本');
  const countsAfter = preservedCounts();
  for (const key of ['assets', 'sources', 'bindings', 'profiles', 'ranges', 'analyses', 'speechCaches',
    'settings', 'requests', 'versions', 'tasks'] as const) {
    assert.equal(countsAfter[key], countsBefore[key], `升级不改 ${key}`);
  }
  assert.equal(countsBefore.folderSets, 0, '旧库升级前没有用途表');
  for (const key of ['folderSets', 'details', 'classifications', 'voices', 'references'] as const) {
    assert.equal(countsAfter[key], 0, `升级只为 ${key} 建表，不凭空补造新资料`);
  }
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_stage_cache`)
    .get() as { count: number }).count, 0, 'v19 stage cache starts empty');
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_binding_decisions`)
    .get() as { count: number }).count, 0, 'v19 binding facts start empty');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_disabled_materials')
    .get() as { count: number }).count, 0, 'v20 不自动停用旧素材');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_viral_point_filter_cache')
    .get() as { count: number }).count, 0, 'v23 卖点筛选缓存从空开始');
  for (const retired of ['live_mixcut_proxy_requests', 'live_mixcut_proxy_cache_items', 'live_mixcut_semantic_matrices']) {
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(retired), undefined,
      `v24 必须删除旧表 ${retired}`);
  }
  assert.equal((db.prepare(`PRAGMA table_info(live_mixcut_viral_write_runs)`).all() as Array<{ name: string }>)
    .some(column => column.name === 'statsJson'), true, 'v23 写运行增加分项请求统计列');
  assert.equal(fileHash(oldExportVideo), exportHashes.video, '旧成片文件不变');
  assert.equal(fileHash(oldExportSheet), exportHashes.manifest, '旧导出清单不变');
  for (const asset of [red, blue, yellow, green, purple]) {
    assert.deepEqual([fileHash(asset.sourcePath), fileHash(asset.managedPath)],
      [sourceHashes[asset.assetId].raw, sourceHashes[asset.assetId].managed], `源文件 ${asset.assetId} 不变`);
  }

  const refreshed = await refreshFormulaMaterialIndex(db, 'p', 'batch-old');
  assert.equal(refreshed.bindings.every(binding => binding.available), true, '升级后实际受管副本仍可用');
  const indexAfter = getFormulaMaterialIndex(db, 'p', 'batch-old');
  const selectionAfter = selectFormulaScript({
    scriptNumber: '1', copyIndex: 1, codes: scriptCodes, bindings: selectionBindings(indexAfter),
  });
  assert.deepEqual(selectionAfter, selectionBefore, '升级前后旧公式选出的编号、文件和轮换一致');
  assert.equal(selectionAfter.codes.find(code => code.logicalCode === 'G1')?.files.length, 2, '同号多文件保留');
  assert.equal(selectionAfter.codes.find(code => code.logicalCode === 'G99')?.missing, true, '缺号仍明确缺失');
  assert.equal(selectionAfter.codes.find(code => code.logicalCode === 'P3')?.wideExperience, true, '旧全景体验保留');
  assert.equal(selectionAfter.codes.find(code => code.logicalCode === 'S14')?.wide, true, '旧整体外观保留');
  assert.equal(selectionAfter.codes.find(code => code.logicalCode === 'VO7')?.plannedLine, '这款坐着真舒服。');

  const notes = readFormulaMaterialNotes(db, 'p', 'batch-old');
  assert.equal(notes.items.find(item => item.bindingId === 'binding-red-g1')?.stale, false);
  assert.equal(notes.items.find(item => item.bindingId === 'binding-red-g10')?.stale, false);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_material_profiles
    WHERE collectionId='collection-old' AND bindingId='binding-red-g1'`).get() as { count: number }).count,
  2, '同一绑定的人工修订历史保留');
  assert.deepEqual(Object.fromEntries((db.prepare(`SELECT id,contentJson FROM live_mixcut_formula_material_profiles
    WHERE id IN ('profile-g1-v1','profile-g1-v2','profile-g10-v1')`).all() as Array<{ id: string; contentJson: string }>)
    .map(row => [row.id, JSON.parse(row.contentJson).description])), {
    'profile-g1-v1': '旧人工说明 v1',
    'profile-g1-v2': '旧人工说明 v2（G1）',
    'profile-g10-v1': '最近人工修订（G10）',
  }, '旧版本正文原样保留');

  const view = readFormulaMaterialView(db, 'p', 'batch-old');
  const redItem = view.items.find(item => item.assetId === 'asset-red')!;
  assert.equal(view.items.length, 5, '按素材身份去重');
  assert.equal(redItem.sources.length, 2);
  assert.deepEqual(redItem.codes.map(code => code.logicalCode), ['G1', 'G10']);
  assert.equal(redItem.description, '最近人工修订（G10）', '同素材多绑定人工值取最近修订');
  assert.equal(redItem.descriptionBindingId, 'binding-red-g10');
  assert.equal(redItem.descriptionOrigin, 'manual');
  assert.equal(redItem.group, '材质-头层牛皮', '素材表分组升级后可读');
  assert.deepEqual(redItem.platforms, ['淘宝信息流', '抖音'], '素材表多平台升级后可读');
  assert.equal(redItem.plannedLine, '老计划台词', '计划台词升级后可读');
  assert.equal(redItem.voiceType, 'yes');
  assert.equal(redItem.voiceTypeSource, 'planned_line');
  assert.deepEqual([redItem.usableInUs, redItem.usableOutUs], [120_000, 1_080_000],
    '人工有效片段升级后按 25 fps 向内对齐完整帧');
  assert.equal(redItem.range?.ranges[0].label, '旧人工片段');
  assert.equal(redItem.analysis?.description, '旧画面分析', 'v3 画面缓存升级后可读');
  const sourceView = redItem.sources.find(source => source.bindingId === 'binding-red-g1')!;
  assert.equal(sourceView.filename.group, '材质-牛皮', '旧文件名口径仍保留为来源事实');
  assert.deepEqual(sourceView.filename.platforms, ['小红书']);
  assert.deepEqual(redItem.codes.find(code => code.logicalCode === 'G1')?.candidateAssetIds.toSorted(),
    selectionAfter.codes.find(code => code.logicalCode === 'G1')?.files.map(file => file.assetId).toSorted());

  const yellowItem = view.items.find(item => item.assetId === 'asset-yellow')!;
  assert.equal(yellowItem.plannedLine, '这款坐着真舒服。');
  assert.equal(yellowItem.sources[0].speech?.status, 'transcribed', 'v9 原声缓存升级后可读');
  assert.equal(yellowItem.sources[0].speech?.text, '这款坐着真舒服');
  assert(yellowItem.sources[0].speech?.inUs !== null && yellowItem.sources[0].speech?.outUs !== null);
  assert.equal(readFormulaSourceSpeechCache(db, 'p', yellow.fingerprint, speechIdentityJson)?.status, 'transcribed');
  assert.equal(view.items.find(item => item.assetId === 'asset-green')?.wideExperience, true);
  assert.equal(view.items.find(item => item.assetId === 'asset-purple')?.wide, true);
  assert.equal(view.codes.find(code => code.logicalCode === 'G99')?.status, 'missing_file');

  const frozenRequest = readFormulaGenerationRequest(db, 'p', 'batch-old', 'request-old');
  assert.equal(frozenRequest.rulesVersion, 'formula-generation/1');
  assert.deepEqual(frozenRequest.input, frozenInput, '旧冻结请求逐字回读，不合并今天的资料');
  assert.equal(formulaGenerationMaterialSnapshot(frozenRequest), null, '旧请求继续走无结构快照的兼容读法');
  assert.equal(plannedLineForGeneration(frozenRequest, 'asset-yellow'), '这款坐着真舒服。',
    '旧请求仍从冻结绑定读计划台词');
  assert.equal(isVoiceOverForGeneration(frozenRequest, 'G1', 'asset-red'), false,
    '旧请求仍按冻结编号语义判断，不被今天的结构化类型改写');
  assert.equal(materialKindForGeneration(frozenRequest, 'S14', 'asset-purple'), 'S',
    '旧请求保留旧编号类别解码');

  globalThis.fetch = (async () => {
    modelCalls += 1;
    throw new Error('重复升级不得调用模型或外部服务');
  }) as typeof fetch;
  let repeated;
  try {
    repeated = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(repeated.available, true);
  assert.equal(repeated.schemaState, 'current');
  assert.deepEqual(repeated.appliedVersions, LIVE_MIXCUT_MIGRATIONS.map(migration => migration.version),
    '已是最新时只回读升级记录，不再应用迁移');
  assert.equal(modelCalls, 0);
  assert.deepEqual(preservedCounts(), countsAfter, '重复安全检查不重复分配身份、编号或用途');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_schema_migrations WHERE version=?')
    .get(latestSchemaVersion) as { count: number }).count, 1);
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_asset_bindings').get() as { count: number }).count,
    countsBefore.bindings);
  assert.equal(getFormulaMaterialIndex(db, 'p', 'batch-old').bindings.find(binding => binding.id === 'binding-red-g1')?.logicalCode,
    'G1', '重复升级不改人工编号');

  createBatchProductionVersion(db, 'batch-old', { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', 'batch-old', 'running');
  assert.throws(() => saveFormulaMaterialFolders(db, 'p', 'batch-old', {
    assetId: 'asset-red', expectedRevision: 0, folders: ['hook_opening'],
  }), /冻结/, '只读批次拒绝新增用途');
  assert.equal(readFormulaMaterialView(db, 'p', 'batch-old').items.length, 5, '只读批次仍可浏览旧资料');

  setBatchProductionArchived(db, 'p', 'batch-old', true);
  assert.deepEqual(listProjectBatchProductions(db, 'p'), []);
  assert.equal(listProjectBatchProductions(db, 'p', { includeArchived: true }).length, 1);
  assert.equal(readFormulaMaterialView(db, 'p', 'batch-old').items.length, 5, '归档批次仍可只读回读');
  setBatchProductionArchived(db, 'p', 'batch-old', false);
  assert.equal(listProjectBatchProductions(db, 'p').length, 1, '恢复归档不改资料与身份');

  assert.equal(fileHash(oldExportVideo), exportHashes.video);
  assert.equal(fileHash(oldExportSheet), exportHashes.manifest);
  console.log('live-mixcut migration compatibility: v13→v17, old G/P/S/VO, aliases, platform/group, same-code files, missing code, latest manual note, range, cache, frozen request, idempotence, read-only and archive passed');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousAsrKey === undefined) delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  else process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = previousAsrKey;
  if (previousAsrUrl === undefined) delete process.env.CREATIVE_STUDIO_VOLC_ASR_URL;
  else process.env.CREATIVE_STUDIO_VOLC_ASR_URL = previousAsrUrl;
  fs.rmSync(root, { recursive: true, force: true });
}
