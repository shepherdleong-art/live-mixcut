// Run: npm run build && node scripts/live-mixcut-upgrade-compatibility.playwright.test.mjs
// 正式构建 + 真实 v13 SQLite/媒体/旧导出：启动时升级到 v17，再从旧批次浏览与回读。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';
import { LIVE_MIXCUT_MIGRATIONS } from '../lib/live-mixcut/schema.ts';
import { parseMaterialFilename } from '../lib/live-mixcut/formula/parse.ts';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build，再运行升级兼容浏览器验收');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-upgrade-browser-'));
const evidence = path.resolve('outputs/verification/13-upgrade-compat');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const projectId = 'legacy-project-13';
const batchId = 'legacy-batch-13';
const appliedAt = '2026-11-10T00:00:00.000Z';
const dbFile = path.join(root, 'data', 'workbench.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new Database(dbFile);

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function media(name, color, seconds = 1.2) {
  const file = path.join(root, name);
  const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(generated.status, 0, generated.stderr);
  return file;
}

const sources = new Map();
function seedAsset(assetId, filename, color) {
  const raw = media(`${assetId}.mp4`, color);
  const relativePath = `storage/live-mixcut/media/${projectId}/${assetId}.mp4`;
  const managed = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.copyFileSync(raw, managed);
  const sha = hashFile(managed);
  const fingerprint = `sha256:${sha}`;
  const locationJson = JSON.stringify({ kind: 'managed', relativePath });
  db.prepare(`INSERT INTO live_mixcut_assets
    (id,projectId,sourceKind,locationJson,contentFingerprint,mediaKind,mediaJson,status,createdAt,updatedAt)
    VALUES (?,?,?,?,?,'video','{"durationUs":1200000,"width":64,"height":64}','online',?,?)`)
    .run(assetId, projectId, 'managed', locationJson, fingerprint, appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_asset_sources
    (id,assetId,sourceKind,locationJson,health,createdAt,lastVerifiedIdentityJson)
    VALUES (?,?,?,?,'healthy',?,NULL)`).run(`source-${assetId}`, assetId, 'managed', locationJson, appliedAt);
  const record = { assetId, filename, fingerprint, raw, managed, sha };
  sources.set(assetId, record);
  return record;
}

try {
  db.pragma('foreign_keys=ON');
  db.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  for (const migration of LIVE_MIXCUT_MIGRATIONS.filter(item => item.version <= 13)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO live_mixcut_schema_migrations (version,appliedAt) VALUES (?,?)')
      .run(migration.version, appliedAt);
  }
  assert.equal(db.prepare('SELECT max(version) AS version FROM live_mixcut_schema_migrations').get().version, 13);

  db.prepare(`INSERT INTO live_mixcut_projects
    (id,name,productName,exportDirName,batchId,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)`)
    .run(projectId, '旧任务升级验收', '旧产品', 'legacy-task', batchId, appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_productions
    (id,projectId,name,createdAt,updatedAt,status,currentVersionId,progressJson,controlState,archivedAt,planningMode)
    VALUES (?,?,?,?,?,'draft',?,?, 'running',NULL,'formula')`)
    .run(batchId, projectId, '旧批次', appliedAt, appliedAt, 'pv-legacy',
      '{"kept":true,"completed":3,"total":4}');
  db.prepare(`INSERT INTO live_mixcut_production_versions
    (id,batchId,versionNumber,copyCount,defaultsJson,createdAt,inputState,frozenAt,planningMode)
    VALUES (?,?,1,1,'{}',?,'draft',NULL,'formula')`).run('pv-legacy', batchId, appliedAt);

  seedAsset('asset-red', 'G1_正面展示_材质-牛皮_小红书.mp4', 'red');
  seedAsset('asset-blue', 'G1_另一份_材质-科技布_详情页.mp4', 'blue');
  seedAsset('asset-yellow', 'VO7_口播_单人出镜_“这款坐着真舒服。”_全平台.mp4', 'gold');
  seedAsset('asset-green', 'P3_全景_整体外观_有人出镜_全平台.mp4', 'green');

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
  const p3Row = {
    key: '1:3',
    source: { sheet: '素材', row: 3, cells: {
      '逻辑编号': 'A3', '画面描述': 'B3', '素材分组': 'C3', '平台标注': 'D3', '是否全景': 'E3',
    } },
    logicalCode: 'P3',
    fields: { '逻辑编号': 'P3', '画面描述': '全景客厅', '素材分组': '场景-客厅', '平台标注': '小红书', '是否全景': '是' },
  };
  const scriptRow = {
    key: '1:2',
    source: { sheet: '脚本', row: 2, cells: {
      '序号': 'A2', '平台': 'B2', '镜头数': 'C2', '预估时长(s)': 'D2',
      '画面分镜(逻辑镜号组合)': 'E2', '脚本文案': 'F2',
    } },
    scriptNumber: '1', platform: '抖音', targetDurationSec: 9,
    bodyText: '这款坐着真舒服。', originalFormula: 'G1 VO7 P3', formula: 'G1 VO7 P3',
    codes: ['G1', 'VO7', 'P3'],
  };
  const materialsPreview = {
    kind: 'materials', fingerprint: 'legacy-materials-13', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '素材', rowCount: 3, columnCount: 7, samples: [] }],
    rowCount: 2, rows: [materialRow, p3Row], issues: [],
  };
  const scriptsPreview = {
    kind: 'scripts', fingerprint: 'legacy-scripts-13', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '脚本', rowCount: 2, columnCount: 6, samples: [] }],
    rowCount: 1, rows: [scriptRow], issues: [], scriptInputs: [],
  };
  db.prepare(`INSERT INTO live_mixcut_formula_collections
    (id,projectId,batchId,revision,materialsSessionId,scriptsSessionId,createdAt,updatedAt)
    VALUES (?,?,?,5,NULL,NULL,?,?)`).run('collection-legacy', projectId, batchId, appliedAt, appliedAt);
  const insertSession = db.prepare(`INSERT INTO live_mixcut_formula_import_sessions
    (id,collectionId,kind,fingerprint,filename,baseRevision,previewJson,state,excludedKeysJson,
     confirmedRevision,createdAt,workbookBytes,draftRevision,extractionJson)
    VALUES (?,?,?,?,?,?,?,'confirmed','[]',?,?,NULL,0,NULL)`);
  insertSession.run('materials-legacy', 'collection-legacy', 'materials', materialsPreview.fingerprint,
    '旧素材.xlsx', 4, JSON.stringify(materialsPreview), 4, appliedAt);
  insertSession.run('scripts-legacy', 'collection-legacy', 'scripts', scriptsPreview.fingerprint,
    '旧脚本.xlsx', 5, JSON.stringify(scriptsPreview), 5, appliedAt);
  db.prepare('UPDATE live_mixcut_formula_collections SET materialsSessionId=?,scriptsSessionId=? WHERE id=?')
    .run('materials-legacy', 'scripts-legacy', 'collection-legacy');

  const bindings = new Map();
  function seedBinding(id, assetId, createdAt, filename = sources.get(assetId).filename) {
    const asset = sources.get(assetId);
    const parsed = parseMaterialFilename(filename);
    db.prepare(`INSERT INTO live_mixcut_formula_asset_bindings
      (id,collectionId,assetId,contentFingerprint,sourceName,sourcePath,detectedCode,logicalCode,excludedReason,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,NULL,?,?)`)
      .run(id, 'collection-legacy', assetId, asset.fingerprint, filename, `旧素材/${filename}`,
        parsed.logicalCode, parsed.logicalCode, createdAt, createdAt);
    const record = { id, assetId, filename, fingerprint: asset.fingerprint, logicalCode: parsed.logicalCode };
    bindings.set(id, record);
    return record;
  }
  const redG1 = seedBinding('binding-red-g1', 'asset-red', '2026-11-10T00:00:00.000Z');
  const redG10 = seedBinding('binding-red-g10', 'asset-red', '2026-11-10T00:00:02.000Z',
    'G10_旧别名_材质-牛皮_全平台.mp4');
  seedBinding('binding-blue-g1', 'asset-blue', '2026-11-10T00:00:03.000Z');
  seedBinding('binding-yellow-vo7', 'asset-yellow', '2026-11-10T00:00:04.000Z');
  seedBinding('binding-green-p3', 'asset-green', '2026-11-10T00:00:05.000Z');

  function legacySource(binding, definition) {
    const parsed = parseMaterialFilename(binding.filename);
    let table = null;
    if (definition && 'fields' in definition) {
      const fields = Object.fromEntries(Object.entries(definition.fields)
        .filter(([key]) => /描述|台词|动作|卖点|花字|类别|场景|分类|用途|口播|景别|运镜|平台|全景/.test(key)
          && !/路径|链接|文件/.test(key)));
      table = {
        sessionId: definition.sessionId,
        sheet: definition.sheet,
        row: definition.row,
        cells: Object.fromEntries(Object.keys(fields).map(key => [key, definition.cells[key]])),
        fields,
        logicalCode: definition.logicalCode,
      };
    }
    return {
      bindingId: binding.id, assetId: binding.assetId, contentFingerprint: binding.fingerprint,
      filename: binding.filename, logicalCode: binding.logicalCode, filenameCode: parsed.logicalCode,
      voLine: parsed.voLine, wide: parsed.wide, wideExperience: parsed.wideExperience, table,
    };
  }
  const definition = {
    sessionId: 'materials-legacy', sheet: '素材', row: 2,
    cells: Object.fromEntries(Object.keys(materialFields).map(key => [key, materialRow.source.cells[key]])),
    fields: materialFields, logicalCode: 'G1',
  };
  const insertProfile = db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
    (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,?,?,?,?,'manual',?,?)`);
  function seedManualProfile(id, binding, source, revision, description, createdAt) {
    const content = {
      description, category: '材质展示', sellingPoints: ['牛皮'], actions: ['翻转展示'], speech: 'no', evidence: [],
    };
    insertProfile.run(id, 'collection-legacy', binding.id, revision,
      createHash('sha256').update(JSON.stringify(source)).digest('hex'), JSON.stringify(source),
      JSON.stringify(content), JSON.stringify({ basis: 'manual' }), createdAt);
  }
  const redG1Source = legacySource(redG1, definition);
  seedManualProfile('profile-red-g1-v1', redG1, redG1Source, 1, '旧人工说明 v1', '2026-11-10T00:00:00.000Z');
  seedManualProfile('profile-red-g1-v2', redG1, redG1Source, 2, '旧人工说明 v2（G1）', '2026-11-10T00:00:01.000Z');
  seedManualProfile('profile-red-g10-v1', redG10, legacySource(redG10, null), 1,
    '最近人工修订（G10）', '2026-11-10T00:00:02.000Z');

  db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
    (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
    VALUES (?,?,?,?,1,?,?)`).run('range-red', 'collection-legacy', 'asset-red', sources.get('asset-red').fingerprint,
    JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 1_200_000,
      ranges: [{ id: 'old-range-id', label: '旧人工片段', inUs: 100_000, outUs: 1_100_000, protected: null }] }),
    '2026-11-10T00:01:00.000Z');
  db.prepare(`INSERT INTO live_mixcut_formula_material_analysis
    (id,projectId,contentFingerprint,durationUs,usableInUs,usableOutUs,description,providerId,providerName,model,analysisJson,analyzedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('analysis-red', projectId, sources.get('asset-red').fingerprint,
    1_200_000, 100_000, 1_100_000, '旧画面分析', 'fixture-vision', '旧画面模型', 'fixture/1',
    JSON.stringify({
      method: 'action-frames/1', summary: '旧画面分析', sellingPoints: ['金属脚'], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [200_000],
      usableRanges: [{ startUs: 100_000, endUs: 1_100_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 1_200_000, description: '旧场景', labels: [], qualityScore: 0.8 }],
    }), '2026-11-10T00:01:10.000Z');

  const exportDir = path.join(root, 'storage', 'live-mixcut', 'exports', 'legacy-task', '成片');
  fs.mkdirSync(exportDir, { recursive: true });
  const oldVideo = path.join(exportDir, '旧成片.mp4');
  const oldManifest = path.join(exportDir, '旧清单.csv');
  fs.writeFileSync(oldVideo, Buffer.from('legacy-video-bytes'));
  fs.writeFileSync(oldManifest, Buffer.from('legacy-manifest'));
  const exportHashes = { video: hashFile(oldVideo), manifest: hashFile(oldManifest) };
  const sourceHashes = Object.fromEntries([...sources.values()].map(asset => [asset.assetId, asset.sha]));
  const productionBefore = db.prepare(`SELECT id,status,currentVersionId,progressJson,controlState,archivedAt,planningMode
    FROM live_mixcut_productions WHERE id=?`).get(batchId);
  const countsBefore = Object.fromEntries(['assets', 'asset_sources', 'formula_asset_bindings',
    'formula_material_profiles', 'formula_asset_ranges', 'formula_material_analysis',
    'formula_settings', 'formula_generation_requests', 'production_versions',
    'formula_material_folder_sets', 'formula_material_detail_versions',
    'formula_material_folder_classifications', 'formula_material_voice_versions',
    'formula_material_speech_references', 'formula_material_organize_runs'].map(key => {
      const table = `live_mixcut_${key}`;
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      return [key, exists ? db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count : 0];
    }));
  db.close();

  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let server;
  let browser;
  let logs = '';
  async function start() {
    server = spawn(process.execPath, ['server.js'], {
      cwd: path.resolve('.next/standalone'),
      env: { ...process.env, CREATIVE_STUDIO_DATA_ROOT: root, LIVE_MIXCUT_DATA_ROOT: root,
        CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', NEXT_TELEMETRY_DISABLED: '1',
        HOSTNAME: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', chunk => { logs += chunk; });
    server.stderr.on('data', chunk => { logs += chunk; });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (server.exitCode !== null) throw new Error(`正式应用退出 ${server.exitCode}: ${logs}`);
      try { if ((await fetch(`${origin}/live-mixcut`)).ok) return; } catch { /* startup */ }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`正式应用启动超时: ${logs}`);
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const owned = server;
    owned.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 20_000);
      owned.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    server = undefined;
  }
  async function getJson(url) {
    const response = await fetch(`${origin}${url}`);
    const value = await response.json();
    assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
    return value;
  }
  function openDb() {
    const opened = new Database(dbFile, { readonly: true });
    opened.pragma('foreign_keys=ON');
    return opened;
  }

  try {
    await start();
    browser = await chromium.launch({ headless: true,
      executablePath: packagedChromium });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    async function openOldBatch() {
      await page.goto(`${origin}/live-mixcut/${projectId}`, { waitUntil: 'networkidle' });
      await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('material-result-count')).toContainText('4');
    }

    await openOldBatch();
    await expect(page.locator('[data-testid^="material-card-asset-"]')).toHaveCount(4);
    console.log('PASS 升级后打开旧批次素材文件夹，4 个素材身份全部可浏览');

    const materialView = await getJson(`/api/live-mixcut/batches/${batchId}/formula/material-view?projectId=${projectId}`);
    const red = materialView.items.find(item => item.assetId === 'asset-red');
    assert(red, '旧素材身份仍存在');
    assert.deepEqual(red.codes.map(code => code.logicalCode).sort(), ['G1', 'G10'], '旧编号别名保留');
    assert.equal(red.description, '最近人工修订（G10）', '同素材多绑定取最近人工修订');
    assert.equal(red.descriptionOrigin, 'manual');
    assert.equal(red.group, '材质-头层牛皮', '素材分组可回读');
    assert.deepEqual(red.platforms.sort(), ['抖音', '淘宝信息流'].sort(), '多平台可回读');
    assert.equal(red.plannedLine, '老计划台词', '计划口播台词可回读');
    // 人工有效片段按 25fps 输出帧向内对齐：100000→120000，1100000→1080000。
    assert.deepEqual([red.usableInUs, red.usableOutUs], [120_000, 1_080_000], '人工有效片段按输出帧向内对齐后可回读');
    assert.equal(red.analysis?.description, '旧画面分析', '旧画面缓存可回读');
    const viewYellow = materialView.items.find(item => item.assetId === 'asset-yellow');
    assert.equal(viewYellow?.plannedLine, '这款坐着真舒服。', '旧 VO 文件名台词进入统一资料');
    assert.equal(materialView.items.find(item => item.assetId === 'asset-green')?.wideExperience, true, '旧 P 全景体验保留');
    assert.equal(materialView.items.find(item => item.assetId === 'asset-green')?.wide, false,
      '有人出镜的旧 P 镜头只保留全景体验，不误记为无人全景展示');
    const g1 = materialView.codes.find(code => code.logicalCode === 'G1');
    assert.equal(g1?.candidateAssetIds.length, 2, '同号多文件仍保留');
    console.log('PASS 旧编号、别名、分组、平台、台词、有效片段与缓存经公开接口回读');

    const index = await getJson(`/api/live-mixcut/batches/${batchId}/formula/materials?projectId=${projectId}`);
    assert.equal(index.bindings.length, 5);
    assert.equal(index.bindings.find(binding => binding.id === 'binding-red-g1')?.logicalCode, 'G1');
    assert.equal(index.bindings.find(binding => binding.id === 'binding-red-g10')?.logicalCode, 'G10', '旧别名仍可寻址');

    await page.getByTestId('material-card-asset-red').click();
    await expect(page.getByTestId('material-details-open')).toBeEnabled();
    await page.getByTestId('material-details-open').click();
    await expect(page.getByTestId('material-planned-line')).toContainText('老计划台词');
    await expect(page.getByLabel('素材内容说明')).toHaveValue('最近人工修订（G10）');
    // 有效片段改用时间轴编辑器回读：人工入点 0.1s / 出点 1.1s（25fps 时间码）。
    await expect(page.getByTestId('material-range-editor')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('material-range-start-timecode')).toHaveText('00:00.10');
    await expect(page.getByTestId('material-range-end-timecode')).toHaveText('00:01.10');
    await expect(page.getByRole('checkbox', { name: '平台限制 淘宝信息流' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '平台限制 抖音' })).toBeChecked();
    await page.screenshot({ path: path.join(evidence, '01-old-material-details.png'), fullPage: true });
    console.log('PASS 旧批次素材页显示人工说明、有效片段、平台与计划台词');

    const upgraded = openDb();
    assert.deepEqual((upgraded.prepare('SELECT version FROM live_mixcut_schema_migrations ORDER BY version')
      .all()).map(row => row.version), LIVE_MIXCUT_MIGRATIONS.map(migration => migration.version));
    assert.deepEqual(upgraded.prepare(`SELECT id,status,currentVersionId,progressJson,controlState,archivedAt,planningMode
      FROM live_mixcut_productions WHERE id=?`).get(batchId), productionBefore, '升级与浏览不改批次状态、进度或版本');
    for (const [key, count] of Object.entries(countsBefore)) {
      assert.equal(upgraded.prepare(`SELECT count(*) AS count FROM live_mixcut_${key}`).get().count, count,
        `浏览不新增 ${key}`);
    }
    assert.equal(upgraded.prepare('SELECT count(*) AS count FROM live_mixcut_formula_material_organize_runs').get().count, 0,
      '打开旧批次不触发分析运行');
    upgraded.close();
    assert.equal(hashFile(oldVideo), exportHashes.video, '旧成片不变');
    assert.equal(hashFile(oldManifest), exportHashes.manifest, '旧导出清单不变');
    for (const asset of sources.values()) assert.equal(hashFile(asset.managed), sourceHashes[asset.assetId], `源文件 ${asset.assetId} 不变`);
    await page.getByRole('button', { name: '关闭片段说明' }).click();
    await page.screenshot({ path: path.join(evidence, '02-old-material-browser.png'), fullPage: true });

    await stop();
    await start();
    await openOldBatch();
    const afterRestart = await getJson(`/api/live-mixcut/batches/${batchId}/formula/material-view?projectId=${projectId}`);
    assert.equal(afterRestart.items.find(item => item.assetId === 'asset-red')?.description, '最近人工修订（G10）',
      '重启后人工说明仍可回读');
    const repeated = openDb();
    assert.equal(repeated.prepare('SELECT count(*) AS count FROM live_mixcut_schema_migrations WHERE version=17').get().count, 1,
      '重复启动不重复应用迁移');
    assert.equal(repeated.prepare('SELECT count(*) AS count FROM live_mixcut_formula_asset_bindings').get().count,
      countsBefore.formula_asset_bindings, '重复启动不重复分配编号或绑定');
    assert.equal(repeated.prepare('SELECT count(*) AS count FROM live_mixcut_formula_material_folder_sets').get().count,
      countsBefore.formula_material_folder_sets, '浏览不补造用途');
    repeated.close();
    await page.screenshot({ path: path.join(evidence, '03-after-restart.png'), fullPage: true });
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
      schema: { from: 13, to: 17, repeatedApplied: 1 },
      identities: 4, bindings: 5, aliases: ['G1', 'G10'], modelCalls: 0,
      exportHashes, sourceHashes: Object.fromEntries([...sources.values()].map(asset => [asset.assetId, asset.sha])),
      display: { description: red.description, group: red.group, platforms: red.platforms,
        plannedLine: red.plannedLine, usableInUs: red.usableInUs, usableOutUs: red.usableOutUs },
    }, null, 2));
    console.log('live-mixcut upgrade compatibility browser acceptance passed');
  } catch (error) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), error instanceof Error ? error.stack ?? error.message : String(error));
    try {
      const pages = browser?.contexts().flatMap(context => context.pages()) ?? [];
      if (pages[0]) await pages[0].screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true });
    } catch { /* evidence best effort */ }
    throw error;
  } finally {
    if (browser) await browser.close();
    await stop();
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
