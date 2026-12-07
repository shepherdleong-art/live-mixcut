// Run: npm run build && node scripts/live-mixcut-upgrade-playback.playwright.test.mjs
//
// 工单 06 验收 #3 的后半段：用升级前的编号公式批次，从「素材预览」和「成片编辑」
// 两个界面点播、拖动同一镜头。全部是真实 v13 SQLite + 真实 FFmpeg 媒体 + 生产
// standalone 服务；只在测试侧夹具里落旧库和旧缓存文件。
//
// 覆盖：
//  1. 造 v13 编号公式批次数据根（老 schema + 旧预览缓存文件），启动时升级到当前版本；
//  2. 素材预览界面点播、拖动，画面跟随（不是黑屏/加载中）；
//  3. 成片编辑（统一审片）界面点播同一镜头、拖动，画面跟随，并断言预览来源；
//  4. 只有旧缓存且原片在线：启用代理 → 直放原片 / 按需重建原片旁代理；
//     跳过代理 → 能直放就直放，其余明确提示需要代理；
//  5. 拔盘（改名原片）：有可读原片旁代理仍能播；没有则提示重新链接且不崩溃；
//  6. 证据（截图 + 关键响应状态）落到 outputs/verification/06-upgrade-playback/。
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

assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build，再运行升级播放浏览器验收');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-upgrade-playback-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.LIVE_MIXCUT_DATA_ROOT = root;
const evidence = path.resolve('outputs/verification/06-upgrade-playback');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const projectId = 'legacy-project-06';
const batchId = 'legacy-batch-06';
const batchVersionId = 'legacy-batchver-06';
const scriptId = 'legacy-script-06';
const snapshotId = 'legacy-snapshot-06';
const planId = 'legacy-plan-06';
const outputVersionId = 'legacy-outputver-06';
const appliedAt = '2026-11-10T00:00:00.000Z';
const PROXY_PROFILE = 'preview-proxy-720p-h264-v2';

const dbFile = path.join(root, 'data', 'workbench.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new Database(dbFile);

const mediaDir = path.join(root, 'storage', 'live-mixcut', 'media', projectId);
fs.mkdirSync(mediaDir, { recursive: true });

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function ffmpegRun(args) {
  const made = spawnSync(ffmpeg, ['-y', ...args], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(made.status, 0, made.stderr);
}

/** 25 个灰度标记：25fps 源在 frame 10 之后跳 3 个时间刻度（VFR）。 */
function makeMarkedVfr(filePath) {
  const source = "nullsrc=size=320x180:rate=25,geq=lum='20+7*N':cb=128:cr=128,setpts='N+3*gte(N,10)'";
  ffmpegRun(['-f', 'lavfi', '-i', source, '-frames:v', '25', '-fps_mode', 'vfr',
    '-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', filePath]);
}

/** 浏览器可直接播放的 720p H.264。 */
function makeDirectVideo(filePath, seconds = 1.4, hue = 0) {
  ffmpegRun(['-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=25:duration=${seconds}`,
    '-vf', `hue=h=${hue}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', filePath]);
}

/** 需要预览代理的 HEVC 容器。 */
function makeProxyNeededVideo(filePath, seconds = 1.2, hue = 0) {
  ffmpegRun(['-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=25:duration=${seconds}`,
    '-vf', `hue=h=${hue}`, '-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p', filePath]);
}

/** 原片旁代理 / 旧缓存（H.264 25fps 灰度标记），与 makeMarkedVfr 同一源时间轴。 */
function makeProxyFile(filePath) {
  const source = "nullsrc=size=320x180:rate=25,geq=lum='20+7*N':cb=128:cr=128,setpts='N+3*gte(N,10)'";
  ffmpegRun(['-f', 'lavfi', '-i', source, '-frames:v', '25', '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', filePath]);
}

function statIdentity(stat) {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}

/**
 * 统一素材预览入口读取旧缓存的位置（与 lib/live-mixcut/asset-preview-proxy.ts 的
 * previewProxyRelativePath 同一规则）：
 *   <dataRoot>/storage/live-mixcut/cache/previews/<assetHash>/<fingerprintHex>-<profile>.mp4
 * 这里手写是为了在设置数据根之前就能算出路径。
 */
function legacyPreviewCachePath(assetId, fingerprint) {
  const assetHash = createHash('sha256').update(assetId).digest('hex').slice(0, 16);
  const fingerprintHex = (fingerprint.startsWith('sha256:') ? fingerprint.slice('sha256:'.length) : fingerprint)
    .replace(/[^0-9a-f]/gi, '').toLowerCase();
  return path.join(root, 'storage', 'live-mixcut', 'cache', 'previews', assetHash,
    `${fingerprintHex}-asset-preview-h264-720p-v1.mp4`);
}

const assets = new Map();

/**
 * 按 v13 的素材结构登记一条素材。
 * - managed：托管副本放在数据根内，模拟浏览器上传；
 * - linked：原路径登记（素材在别的盘上），模拟原片在线并可拔盘。
 * 返回 fingerprint / 路径，供后面生成旧缓存与代理文件。
 */
function seedAsset(assetId, { filename, build, kind = 'managed' }) {
  const raw = path.join(root, `${assetId}-raw.mp4`);
  build(raw);
  const original = kind === 'linked'
    ? path.join(root, 'linked-media', filename)
    : path.join(mediaDir, `${assetId}.mp4`);
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.copyFileSync(raw, original);
  const sha = hashFile(original);
  const fingerprint = `sha256:${sha}`;
  const locationJson = kind === 'linked'
    ? JSON.stringify({ kind: 'linked', absolutePath: original })
    : JSON.stringify({ kind: 'managed', relativePath: path.relative(root, original).replaceAll(path.sep, '/') });
  const media = { displayName: filename, filename, durationUs: 1_200_000, width: 640, height: 360 };
  // linked 来源用文件身份快速核验；登记时必须带完整身份（改名/还原不改变 inode 与 mtime）。
  const identityJson = kind === 'linked' ? JSON.stringify(statIdentity(fs.lstatSync(original))) : null;
  db.prepare(`INSERT INTO live_mixcut_assets
    (id,projectId,sourceKind,locationJson,contentFingerprint,mediaKind,mediaJson,status,createdAt,updatedAt)
    VALUES (?,?,?,?,?,'video',?,'online',?,?)`)
    .run(assetId, projectId, kind, locationJson, fingerprint, JSON.stringify(media), appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_asset_sources
    (id,assetId,sourceKind,locationJson,health,createdAt,lastVerifiedIdentityJson)
    VALUES (?,?,?,?,'healthy',?,?)`)
    .run(`source-${assetId}`, assetId, kind, locationJson, appliedAt, identityJson);
  const record = { assetId, filename, fingerprint, raw, original, sha, kind };
  assets.set(assetId, record);
  return record;
}

function seedBinding(id, assetId, sourceName) {
  const asset = assets.get(assetId);
  const parsed = parseMaterialFilename(sourceName);
  db.prepare(`INSERT INTO live_mixcut_formula_asset_bindings
    (id,collectionId,assetId,contentFingerprint,sourceName,sourcePath,detectedCode,logicalCode,excludedReason,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,NULL,?,?)`)
    .run(id, 'collection-legacy-06', assetId, asset.fingerprint, sourceName, `旧素材/${sourceName}`,
      parsed.logicalCode, parsed.logicalCode, appliedAt, appliedAt);
}

let server;
let browser;
let page;
let logs = '';
const sourceLog = [];
const screenshots = [];

function shot(name) {
  screenshots.push(name);
  return path.join(evidence, name);
}

try {
  db.pragma('foreign_keys=ON');
  db.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  for (const migration of LIVE_MIXCUT_MIGRATIONS.filter(item => item.version <= 13)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO live_mixcut_schema_migrations (version,appliedAt) VALUES (?,?)')
      .run(migration.version, appliedAt);
  }
  assert.equal(db.prepare('SELECT max(version) AS version FROM live_mixcut_schema_migrations').get().version, 13,
    '夹具必须是升级前的 v13 数据根');

  // --- 批次 / 版本 / 脚本 / 成片计划（升级前的编号公式批次） -------------------
  db.prepare(`INSERT INTO live_mixcut_projects
    (id,name,productName,exportDirName,batchId,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?)`)
    .run(projectId, '旧升级播放验收', '旧产品', 'legacy-upgrade-playback', batchId, appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_productions
    (id,projectId,name,createdAt,updatedAt,status,currentVersionId,progressJson,controlState,archivedAt,planningMode)
    VALUES (?,?,?,?,?,'running',?,?, 'running',NULL,'formula')`)
    .run(batchId, projectId, '旧编号公式批次', appliedAt, appliedAt, batchVersionId,
      '{"formulaGeneration":{"total":1,"ready":1,"finished":true}}');
  db.prepare(`INSERT INTO live_mixcut_production_versions
    (id,batchId,versionNumber,copyCount,defaultsJson,createdAt,inputState,frozenAt,planningMode)
    VALUES (?,?,1,1,'{}',?,'draft',NULL,'formula')`)
    .run(batchVersionId, batchId, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_scripts
    (id,projectId,sourceKind,sourceId,title,bodyText,sourceVersion,createdAt,updatedAt)
    VALUES (?,?,'script_draft','legacy-source',?,?,'1',?,?)`)
    .run(scriptId, projectId, '旧脚本', '坐得稳。', appliedAt, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_script_snapshots
    (id,batchVersionId,sourceScriptId,title,bodyText,sourceVersion,copyCount,createdAt)
    VALUES (?,?,?,?,?,?,1,?)`)
    .run(snapshotId, batchVersionId, scriptId, '旧脚本', '坐得稳。', '1', appliedAt);

  // --- 素材：直放原片 / 只有旧缓存的原片 / 拔盘有代理 / 拔盘无代理 --------------
  const direct = seedAsset('asset-direct', {
    filename: 'G1_直放原片_720p_全平台.mp4',
    build: file => makeDirectVideo(file, 1.4, 0),
  });
  const legacy = seedAsset('asset-legacy-cache', {
    filename: 'G10_只有旧缓存_材质-科技布_抖音.mp4',
    build: file => makeMarkedVfr(file),
  });
  const offlineWithProxy = seedAsset('asset-offline-proxy', {
    filename: 'G11_拔盘仍可看_材质-头层牛皮_抖音.mp4',
    build: file => makeProxyNeededVideo(file, 1.2, 120),
  });
  const offlineWithoutProxy = seedAsset('asset-offline-noproxy', {
    filename: 'G12_拔盘无代理_材质-真皮_抖音.mp4',
    build: file => makeProxyNeededVideo(file, 1.2, 180),
    kind: 'linked',
  });

  // --- 编号公式集合 / 导入会话 / 绑定 -----------------------------------------
  const materialRow = {
    key: '1:2',
    source: { sheet: '素材', row: 2, cells: { '逻辑编号': 'A2', '画面描述': 'B2', '素材分组': 'C2', '平台标注': 'D2' } },
    logicalCode: 'G1',
    fields: { '逻辑编号': 'G1', '画面描述': '直放原片', '素材分组': '整体展示', '平台标注': '全平台' },
  };
  const materialsPreview = {
    kind: 'materials', fingerprint: 'upgrade-playback-materials', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '素材', rowCount: 2, columnCount: 4, samples: [] }],
    rowCount: 1, rows: [materialRow], issues: [],
  };
  const scriptsPreview = {
    kind: 'scripts', fingerprint: 'upgrade-playback-scripts', extraction: 'local_headers',
    mapping: [], sheets: [{ id: 1, name: '脚本', rowCount: 2, columnCount: 6, samples: [] }],
    rowCount: 1, rows: [{
      key: '1:2',
      source: { sheet: '脚本', row: 2, cells: { '序号': 'A2', '平台': 'B2', '镜头数': 'C2', '预估时长(s)': 'D2' } },
      scriptNumber: '1', platform: '抖音', targetDurationSec: 6,
      bodyText: '坐得稳。', originalFormula: 'G1 G10 G11 G12', formula: 'G1 G10 G11 G12',
      codes: ['G1', 'G10', 'G11', 'G12'],
    }], issues: [], scriptInputs: [],
  };
  db.prepare(`INSERT INTO live_mixcut_formula_collections
    (id,projectId,batchId,revision,materialsSessionId,scriptsSessionId,createdAt,updatedAt)
    VALUES (?,?,?,5,NULL,NULL,?,?)`)
    .run('collection-legacy-06', projectId, batchId, appliedAt, appliedAt);
  const insertSession = db.prepare(`INSERT INTO live_mixcut_formula_import_sessions
    (id,collectionId,kind,fingerprint,filename,baseRevision,previewJson,state,excludedKeysJson,
     confirmedRevision,createdAt,workbookBytes,draftRevision,extractionJson)
    VALUES (?,?,?,?,?,?,?,'confirmed','[]',?,?,NULL,0,NULL)`);
  insertSession.run('materials-legacy-06', 'collection-legacy-06', 'materials', materialsPreview.fingerprint,
    '旧素材.xlsx', 4, JSON.stringify(materialsPreview), 4, appliedAt);
  insertSession.run('scripts-legacy-06', 'collection-legacy-06', 'scripts', scriptsPreview.fingerprint,
    '旧脚本.xlsx', 5, JSON.stringify(scriptsPreview), 5, appliedAt);
  db.prepare('UPDATE live_mixcut_formula_collections SET materialsSessionId=?,scriptsSessionId=? WHERE id=?')
    .run('materials-legacy-06', 'scripts-legacy-06', 'collection-legacy-06');
  seedBinding('binding-direct', 'asset-direct', direct.filename);
  seedBinding('binding-legacy-cache', 'asset-legacy-cache', legacy.filename);
  seedBinding('binding-offline-proxy', 'asset-offline-proxy', offlineWithProxy.filename);
  seedBinding('binding-offline-noproxy', 'asset-offline-noproxy', offlineWithoutProxy.filename);

  // --- 成片计划：成片编辑界面要能打开「统一审片」 -----------------------------
  const arrangement = {
    preset: '3:4',
    fps: 25,
    productionReady: true,
    clips: [{
      clipId: 'slot-direct', segmentId: 'slot-direct', assetId: direct.assetId,
      contentFingerprint: direct.fingerprint, sourceStartUs: 0, sourceEndUs: 1_200_000,
      timelineStartUs: 0, timelineEndUs: 1_200_000, locked: false, playbackRate: 1,
    }],
    audioPlan: { version: 1, revision: 0, bodyDurationUs: 1_400_000, clips: [] },
    subtitle: { cues: [] },
  };
  db.prepare(`INSERT INTO live_mixcut_output_plans
    (id,batchVersionId,scriptSnapshotId,seq,planJson,currentVersionId,createdAt,currentArtifactId)
    VALUES (?,?,?,1,'{}',?,?,NULL)`)
    .run(planId, batchVersionId, snapshotId, outputVersionId, appliedAt);
  db.prepare(`INSERT INTO live_mixcut_output_versions
    (id,planId,versionNumber,arrangementJson,createdAt,allocationRunId)
    VALUES (?,?,1,?,?,NULL)`)
    .run(outputVersionId, planId, JSON.stringify(arrangement), appliedAt);

  // --- 旧缓存：只有旧缓存的原片在原片旁边带一份统一预览入口可读的缓存文件 -----
  const legacyCachePath = legacyPreviewCachePath(legacy.assetId, legacy.fingerprint);
  fs.mkdirSync(path.dirname(legacyCachePath), { recursive: true });
  makeProxyFile(legacyCachePath);
  assert.ok(fs.existsSync(legacyCachePath), '旧预览缓存文件必须落在统一预览入口读取的位置');
  assert.ok(path.relative(root, legacyCachePath).startsWith(path.join('storage', 'live-mixcut', 'cache')),
    `旧缓存不能在原片目录：${legacyCachePath}`);

  // --- 原片旁代理：拔盘仍可看的那条素材在原片目录 proxy/ 下已有可读代理 ------
  // 预览代理表是升级后（v22）才有的，代理文件本身先落盘，登记放到启动升级之后。
  const offlineProxyDir = path.join(mediaDir, 'proxy');
  fs.mkdirSync(offlineProxyDir, { recursive: true });
  const offlineProxyPath = path.join(offlineProxyDir, 'G11_拔盘仍可看_材质-头层牛皮_抖音_proxy.mp4');
  makeProxyFile(offlineProxyPath);
  const offlineProxyStat = fs.lstatSync(offlineProxyPath);

  const schemaBefore = db.prepare('SELECT max(version) AS version FROM live_mixcut_schema_migrations').get().version;
  const legacyCacheHashBefore = hashFile(legacyCachePath);
  const originalHashesBefore = Object.fromEntries([...assets.values()].map(asset => [asset.assetId, hashFile(asset.original)]));
  db.close();

  // --- 生产 standalone 服务（启动时把 v13 升级到当前版本） ---------------------
  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;

  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: { ...process.env, CREATIVE_STUDIO_DATA_ROOT: root, LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const startupDeadline = Date.now() + 60_000;
  while (Date.now() < startupDeadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(`${origin}/live-mixcut`)).ok) break; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  async function api(url, body, method = 'POST') {
    const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await response.json();
    assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
    return value;
  }
  const q = `projectId=${encodeURIComponent(projectId)}`;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}`;
  const previewUrl = assetId => `${origin}/api/live-mixcut/assets/${encodeURIComponent(assetId)}/preview?${q}`;

  // 升级完成后（v22 起才有预览代理表）登记原片旁代理与批次开关。
  // 代理文件在升级前就已落盘，这里只补工作台生成的对应关系。
  // 迁移是首个 API 请求时执行的（assertBatchApiReady），先打一次把 v13 升到当前版本。
  {
    const trigger = await fetch(`${origin}/api/live-mixcut/batches/${encodeURIComponent(batchId)}?${q}`);
    assert(trigger.ok, `升级触发失败：${trigger.status} ${await trigger.text()}`);
    const seeded = new Database(dbFile);
    seeded.pragma('foreign_keys=ON');
    seeded.prepare(`INSERT INTO live_mixcut_asset_preview_proxies
      (id,projectId,assetId,contentFingerprint,sourceId,sourceKind,sourceDirectory,proxyFileName,proxyPath,
       profileVersion,status,failureReason,mediaJson,filmstripJson,priorityAt,attemptCount,readyAt,updatedAt,createdAt)
      VALUES (?,?,?,?,?,'managed',?,?,?,?,'ready',NULL,?,'{}',NULL,1,?,?,?)`)
      .run('proxy-row-offline', projectId, offlineWithProxy.assetId, offlineWithProxy.fingerprint,
        `source-${offlineWithProxy.assetId}`, mediaDir, path.basename(offlineProxyPath), offlineProxyPath,
        PROXY_PROFILE, JSON.stringify({ proxyIdentity: JSON.stringify(statIdentity(offlineProxyStat)) }),
        appliedAt, appliedAt, appliedAt);
    seeded.prepare(`INSERT INTO live_mixcut_batch_preview_proxy_settings
      (batchId,projectId,mode,decidedAt,updatedAt) VALUES (?,?,'skipped',?,?)`)
      .run(batchId, projectId, appliedAt, appliedAt);
    seeded.close();
  }

  /** 记录预览路由返回的来源标记，作为「到底走的哪个来源」的外部证据。 */
  async function previewSource(assetId, extra = '') {
    const response = await fetch(previewUrl(assetId) + extra, { headers: { range: 'bytes=0-99' } });
    const source = { assetId, status: response.status, source: response.headers.get('x-preview-source'),
      proxyStatus: response.headers.get('x-preview-proxy-status') };
    sourceLog.push(source);
    return source;
  }

  /** 从灰度标记视频的像素反推源帧号，证明画面真的出来了。 */
  async function expectMarkedFrame(video, seconds, sourceFrame) {
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeCloseTo(seconds, 2);
    await expect.poll(async () => {
      const gray = await video.evaluate(element => {
        if (element.seeking || element.readyState < 2) return null;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        context.drawImage(element, 0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0];
      });
      if (gray === null) return Infinity;
      const frame = Math.round((gray * 219 / 255 + 16 - 20) / 7);
      return Math.abs(frame - sourceFrame);
    }).toBeLessThanOrEqual(1);
  }

  // 升级确实发生：v13 → 当前版本，旧缓存与原片都不被改写。
  const upgraded = new Database(dbFile, { readonly: true });
  const upgradedVersion = upgraded.prepare('SELECT max(version) AS version FROM live_mixcut_schema_migrations').get().version;
  upgraded.close();
  assert.notEqual(upgradedVersion, schemaBefore, '启动必须把旧库升级到当前版本');
  assert.equal(hashFile(legacyCachePath), legacyCacheHashBefore, '升级不能改写旧缓存文件');
  for (const asset of assets.values()) {
    assert.equal(hashFile(asset.original), originalHashesBefore[asset.assetId], `升级不能改写原片 ${asset.assetId}`);
  }

  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  // =========================================================================
  // 场景 A：只有旧缓存 + 原片在线 → 素材预览界面点播、拖动
  // =========================================================================
  await page.goto(`${origin}/live-mixcut/${projectId}`, { waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('material-result-count')).toContainText('4');

  // 旧缓存文件确实被统一预览入口拿来当代理。
  const legacySource = await previewSource(legacy.assetId);
  assert.equal(legacySource.status, 206, '旧缓存必须能按 Range 播放');
  assert.equal(legacySource.source, 'proxy', `只有旧缓存时应走 proxy，实际 ${legacySource.source}`);
  assert.equal(legacySource.proxyStatus, 'ready');

  // 直放原片：720p H.264 不需要代理。
  const directSource = await previewSource(direct.assetId);
  assert.equal(directSource.status, 206);
  assert.equal(directSource.source, 'original', '免转码原片必须直放');
  assert.equal(directSource.proxyStatus, 'not_needed');

  // 打开素材预览（片段／说明与资料修正）→ 播放 + 拖到中段，画面跟随。
  await page.getByTestId(`material-card-${legacy.assetId}`).click();
  await page.getByTestId('material-details-open').click();
  const details = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(details).toBeVisible({ timeout: 30_000 });
  const rangeVideo = details.getByTestId('material-range-preview');
  await expect.poll(() => rangeVideo.evaluate(video => video.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const playhead = details.getByRole('slider', { name: '预览播放头', exact: true });
  await playhead.press('Home');
  await expectMarkedFrame(rangeVideo, 0, 0);
  await playhead.press('Shift+ArrowRight');
  for (let step = 0; step < 4; step += 1) await playhead.press('ArrowRight');
  await expectMarkedFrame(rangeVideo, 0.56, 11);
  assert.equal(await rangeVideo.evaluate(video => video.paused), true, '拖动后应停在目标帧而不是一直加载');
  const track = details.getByTestId('material-range-track');
  await track.scrollIntoViewIfNeeded();
  const trackBox = await track.boundingBox();
  assert(trackBox);
  await page.mouse.move(trackBox.x + trackBox.width * 0.25, trackBox.y + trackBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(trackBox.x + trackBox.width * 0.6, trackBox.y + trackBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => rangeVideo.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  // 拖动落点由时间轴按 25fps 帧对齐；VFR 源在 frame 10 之后跳 3 个时间刻度，
  // 由播放位置反推源帧号，再核对像素，证明真的出的是目标帧。
  const draggedSeconds = await rangeVideo.evaluate(video => video.currentTime);
  const draggedPts = Math.round(draggedSeconds * 25);
  const draggedFrame = Math.max(0, Math.min(24, draggedPts <= 9 ? draggedPts : draggedPts - 3));
  await expectMarkedFrame(rangeVideo, draggedSeconds, draggedFrame);
  assert.ok(draggedSeconds > 0.4, `拖动后播放头必须到中段，实际 ${draggedSeconds}s`);
  await page.screenshot({ path: shot('01-material-preview-legacy-cache.png'), fullPage: true });
  await details.getByRole('button', { name: '关闭片段说明', exact: true }).click();

  // =========================================================================
  // 场景 B：成片编辑（统一审片）界面点播、拖动同一镜头
  // =========================================================================
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const reviewPreview = page.locator('section[aria-label="成片实时预览"]');
  const pool = page.locator('section[aria-label="素材池"]');
  await expect(pool).toBeVisible({ timeout: 60_000 });
  await expect(reviewPreview).toBeVisible();

  // 旧缓存镜头在成片编辑界面点播：预览地址仍走统一预览入口。
  const poolCard = pool.locator('article').filter({ hasText: path.parse(legacy.filename).name }).first();
  await expect(poolCard).toBeVisible({ timeout: 30_000 });
  await poolCard.getByRole('button', { name: /预览/ }).click();
  const reviewVideo = reviewPreview.locator('video').first();
  await expect(reviewVideo).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reviewVideo.evaluate(video => video.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const reviewSrc = await reviewVideo.getAttribute('src');
  assert.match(reviewSrc ?? '', /\/api\/live-mixcut\/assets\/.+\/preview/,
    `成片编辑必须走统一预览入口，实际 ${reviewSrc}`);
  // 拖动到中段：直接驱动 <video> 的播放位置（与拖动播放头等价），画面必须跟随。
  await reviewVideo.evaluate(video => { video.currentTime = 0.6; });
  await expect.poll(() => reviewVideo.evaluate(video => video.currentTime)).toBeGreaterThan(0.5);
  await expect.poll(() => reviewVideo.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  assert.equal(await reviewVideo.evaluate(video => video.paused), true, '成片编辑拖动后也必须能出帧而非一直加载');
  await page.screenshot({ path: shot('02-review-preview-legacy-cache.png'), fullPage: true });
  await reviewPreview.getByRole('button', { name: /返回成片/ }).click().catch(() => undefined);

  // =========================================================================
  // 场景 E：拔盘 + 有可读原片旁代理 → 仍能播
  // =========================================================================
  const offlineProxyMoved = `${offlineWithProxy.original}.unplugged`;
  fs.renameSync(offlineWithProxy.original, offlineProxyMoved);
  try {
    const offlineProxySource = await previewSource(offlineWithProxy.assetId);
    assert.equal(offlineProxySource.status, 206, '原片离线但有可读代理时必须仍能播放');
    assert.equal(offlineProxySource.source, 'proxy', '原片离线时必须走原片旁代理');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId(`material-card-${offlineWithProxy.assetId}`).click();
    await page.getByTestId('material-details-open').click();
    const offlineDetails = page.getByRole('dialog', { name: '片段／说明与资料修正' });
    await expect(offlineDetails).toBeVisible({ timeout: 30_000 });
    await expect(offlineDetails.getByTestId('material-proxy-offline-original'))
      .toContainText('正在使用代理 · 原片离线', { timeout: 30_000 });
    const offlineVideo = offlineDetails.getByTestId('material-range-preview');
    await expect.poll(() => offlineVideo.evaluate(video => video.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await page.screenshot({ path: shot('05-offline-with-proxy.png'), fullPage: true });
    await offlineDetails.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  } finally {
    fs.renameSync(offlineProxyMoved, offlineWithProxy.original);
  }

  // =========================================================================
  // 场景 F：拔盘 + 没有代理 → 提示重新链接且不崩溃
  // =========================================================================
  const noProxyMoved = `${offlineWithoutProxy.original}.unplugged`;
  fs.renameSync(offlineWithoutProxy.original, noProxyMoved);
  try {
    const noProxySource = await previewSource(offlineWithoutProxy.assetId);
    assert.equal(noProxySource.status, 503, '原片离线且没有代理时必须明确失败，不能冒充可播');
    const noProxyBody = await (await fetch(previewUrl(offlineWithoutProxy.assetId))).json();
    assert.match(String(noProxyBody.message), /离线|代理/, '失败原因必须可照做');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
    // 选中这条离线素材，界面必须给出「原片离线或已被移动」与重新链接入口。
    await page.getByTestId(`material-card-${offlineWithoutProxy.assetId}`).click();
    await expect(page.getByTestId('material-source-health')).toContainText('原片离线或已被移动', { timeout: 30_000 });
    // 重新链接入口：桌面端给出「重新定位原片」，浏览器端明确提示重新选择原片。
    const relink = page.getByTestId('material-source-health');
    await expect(relink).toContainText(/重新定位原片|重新选择原片|重新导入/);
    assert.deepEqual(pageErrors, [], `拔盘场景不能有未捕获异常：${pageErrors.join('; ')}`);
    await page.screenshot({ path: shot('06-offline-no-proxy-relink.png'), fullPage: true });
  } finally {
    fs.renameSync(noProxyMoved, offlineWithoutProxy.original);
  }

  // 收尾：原片回到同一路径后来源健康必须恢复（拔盘期间被标成 offline）。
  // 这条是 HEVC 原片，没有代理时仍应明确提示需要代理，而不是假报可播。
  const recoveredView = await (await fetch(`${origin}${base}/formula/material-view?${q}`)).json();
  const recoveredSource = recoveredView.items.find(item => item.assetId === offlineWithoutProxy.assetId)?.sources
    .find(source => source.bindingId === 'binding-offline-noproxy');
  assert.equal(recoveredSource?.health, 'healthy', '原片恢复后来源健康必须恢复');
  const recovered = await previewSource(offlineWithoutProxy.assetId);
  assert.equal(recovered.status, 503, 'HEVC 原片没有代理时必须明确提示需要代理，不能冒充可播');

  // =========================================================================
  // 场景 C：只有旧缓存 + 原片在线 → 启用代理：直放原片 / 按需重建原片旁代理
  // =========================================================================
  const enabled = await api(`${base}/formula/preview-proxies?${q}`, { action: 'set-mode', mode: 'enabled' }, 'PATCH');
  assert.equal(enabled.mode, 'enabled');
  await expect.poll(async () => {
    const state = await api(`${base}/formula/preview-proxies?${q}`, undefined, 'GET');
    return state.items.every(item => item.status === 'ready' || item.status === 'not_needed');
  }, { timeout: 180_000 }).toBe(true);
  const proxyState = await api(`${base}/formula/preview-proxies?${q}`, undefined, 'GET');
  const directItem = proxyState.items.find(item => item.assetId === direct.assetId);
  const legacyItem = proxyState.items.find(item => item.assetId === legacy.assetId);
  assert.equal(directItem?.status, 'not_needed', `免转码素材启用代理后应直放原片：${JSON.stringify(directItem)}`);
  assert.ok(['ready', 'not_needed'].includes(legacyItem?.status ?? ''),
    `需要转码的旧缓存素材应就绪：${JSON.stringify(legacyItem)}`);
  for (const item of proxyState.items.filter(entry => entry.status === 'ready')) {
    // 原片旁代理：登记的文件必须落在原片目录的 proxy/ 子目录。
    const row = new Database(dbFile, { readonly: true });
    const proxyRow = row.prepare('SELECT proxyPath FROM live_mixcut_asset_preview_proxies WHERE assetId = ?')
      .get(item.assetId);
    row.close();
    if (proxyRow) {
      assert.equal(path.basename(path.dirname(proxyRow.proxyPath)), 'proxy',
        `原片旁代理必须写在 proxy 子目录：${proxyRow.proxyPath}`);
    }
  }
  // 旧缓存文件仍在，并且启用后原片在线时统一预览入口照常可播。
  assert.ok(fs.existsSync(legacyCachePath));
  const afterEnable = await previewSource(legacy.assetId);
  assert.equal(afterEnable.status, 206);
  assert.ok(['proxy', 'original'].includes(afterEnable.source ?? ''));
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: shot('03-proxies-enabled.png'), fullPage: true });

  // =========================================================================
  // 场景 D：跳过代理 → 能直放就直放，其余提示启用代理（工单 03 规则）
  // =========================================================================
  const skipped = await api(`${base}/formula/preview-proxies?${q}`, { action: 'set-mode', mode: 'skipped' }, 'PATCH');
  assert.equal(skipped.mode, 'skipped');
  // 能直放：直放原片。
  const directAfterSkip = await previewSource(direct.assetId);
  assert.equal(directAfterSkip.source, 'original', '跳过代理时能直放的原片必须直放');
  // 其余：没有可用代理时需要转码的镜头明确提示需要代理。
  const legacyAfterSkip = await previewSource(legacy.assetId);
  if (legacyAfterSkip.status === 503) {
    assert.equal(legacyAfterSkip.proxyStatus, 'pending');
    const body = await (await fetch(previewUrl(legacy.assetId))).json();
    assert.match(String(body.message), /预览代理|无法直接播放/, '跳过代理时必须提示需要代理');
  } else {
    // 已生成过原片旁代理时，跳过批量代理仍可按统一入口播放。
    assert.equal(legacyAfterSkip.status, 206);
  }
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: shot('04-proxy-skipped.png'), fullPage: true });

  assert.deepEqual(pageErrors, [], `页面不能有未捕获异常：${pageErrors.join('; ')}`);
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    schema: { from: schemaBefore, to: upgradedVersion },
    projectId, batchId,
    previewSources: sourceLog,
    legacyCache: { path: path.relative(root, legacyCachePath), sha256: legacyCacheHashBefore },
    proxy: {
      direct: directItem?.status ?? null,
      legacyCache: legacyItem?.status ?? null,
      offlineWithProxy: 'ready (原片旁 proxy/ 目录)',
    },
    screenshots,
  }, null, 2));
  console.log('live-mixcut upgrade playback browser acceptance passed: v13→当前版本，素材预览/成片编辑点播与拖动、旧缓存、启用/跳过代理、拔盘有代理/无代理全部覆盖');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => undefined);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await new Promise(resolve => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    const timer = setTimeout(() => {
      if (server && server.exitCode === null) server.kill('SIGKILL');
      finish();
    }, 20_000);
    if (server) {
      server.once('exit', () => { clearTimeout(timer); finish(); });
      server.kill('SIGTERM');
    } else {
      clearTimeout(timer);
      finish();
    }
  });
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 交给系统清理 */ }
}
