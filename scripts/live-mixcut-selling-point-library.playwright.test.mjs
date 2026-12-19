// 工单 07 聚焦验收：共享卖点库（第一步/第二步/受控「调整卖点」同版本同勾选）、六种对照状态与口径、
// 三态组选/事实独立勾选/批量范围、保存失败回滚重试与影响范围事件、定位原素材库并返回恢复原展开/筛选/
// 滚动/平台/焦点与写稿设置、无假播放入口、待对照/空库不伪造、1280×720/1440×900 无横向溢出。
// 真实生产构建 + 隔离临时数据根 + 合成视频 + 固定假模型 HTTP（零调用）；不访问真实库/素材/收费模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-library07-'));
const evidence = path.resolve(process.env.SELLING_POINT_LIBRARY_EVIDENCE || 'docs/verification/selling-point-summary-c/after-t07/e2e');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

const fixtureCalls = [];
const fixture = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  fixtureCalls.push({ url: request.url, bytes: Buffer.concat(chunks).length });
  response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: '本测试不应调用模型' } }));
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

function makeVideo(file, color, seconds = 3) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 40_000 });
  assert.equal(made.status, 0, made.stderr);
  return file;
}

let server;
let browser;
let page;
let logs = '';
const pageErrors = [];
const requests = [];

async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`服务启动超时: ${logs}`);
}
async function stopServer() { await stopTestServer(server, origin); }

async function apiJson(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

// ---------------------------------------------------------------------------
// 隔离夹具：真实 SQLite + 合成视频 + 04 确定性对照所需的 03 证据（绑定键/指纹/图号/原片时间）。
let seeded;
let seedDb;
try {
  const { getDb } = await import('../lib/db.ts');
  const db = seedDb = getDb();
  db.pragma('foreign_keys=ON');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  assert.equal(readiness.available, true, `实拍混剪表结构未就绪：${JSON.stringify(readiness)}`);
  const { createLiveMixcutProject } = await import('../lib/live-mixcut/projects.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis, saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    buildSellingPointVisionContext, MATERIAL_SELLING_POINT_VISION_METHOD,
    MATERIAL_SELLING_POINT_EVIDENCE_VERSION, MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION,
  } = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');

  const project = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'LIB07', editorName: '技术验收' });
  const batchId = project.batchId;
  const pendingBatchId = createBatchProduction(db, project.id, '待对照批次', undefined, { planningMode: 'formula' });
  const emptyProject = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'LIB07EMPTY', editorName: '技术验收' });

  const inputDir = path.join(root, 'inputs');
  const register = async (fileName, color, sourcePath, targetBatchId) => {
    const file = makeVideo(path.join(inputDir, fileName), color);
    const assetId = await registerManagedCopy(db, project.id, { sourcePath: file });
    const binding = registerFormulaAssetBinding(db, project.id, targetBatchId, { assetId, sourcePath });
    return { assetId, binding };
  };
  const m01 = await register('m01.mp4', 'red', '素材/M01_产品卖点展示_桌面置物_全平台_单人出镜.mp4', batchId);
  const m02 = await register('m02.mp4', 'green', '素材/M02_产品卖点展示_加厚桌板_全平台_无人出镜.mp4', batchId);
  const m03 = await register('m03.mp4', 'blue', '素材/M03_产品卖点展示_抽屉特写_全平台_无人出镜.mp4', batchId);
  const m04 = await register('m04.mp4', 'yellow', '素材/M04_产品卖点展示_未分析画面_全平台_无人出镜.mp4', pendingBatchId);

  function saveAnalysis(fingerprint, description) {
    saveFormulaMaterialAnalysis(db, project.id, {
      contentFingerprint: fingerprint,
      analysis: {
        method: VIDEO_ACTION_ANALYSIS_METHOD, durationUs: 3_000_000, summary: description,
        sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
        scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      },
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision' },
    });
  }
  saveAnalysis(m01.binding.contentFingerprint, '手把书本放到桌面');
  saveAnalysis(m02.binding.contentFingerprint, '展示桌板厚度和圆润边角');
  saveAnalysis(m03.binding.contentFingerprint, '拉开抽屉，内部被手遮挡');

  const libraryId = randomUUID();
  const factIds = { f1: randomUUID(), f2: randomUUID(), f3: randomUUID(), f4: randomUUID(), f5: randomUUID(), f6: randomUUID() };
  const limits = {
    f1: [{ kind: 'spec', text: '桌面宽 60 cm' }],
    f2: [{ kind: 'model', text: '仅 T900 标准款' }],
    f3: [], f4: [{ kind: 'spec', text: '抽屉内径 38 cm' }], f5: [],
    f6: [{ kind: 'source', text: '检测报告编号 T-01' }],
  };
  const factMeta = {
    f1: { title: '桌面可放书本', factText: '桌面边缘平整，可放书本', detail: '桌面平整，可临时放书。', evidence: '桌面边缘平整，可放书本。', checked: 1, tile: 'tile_1' },
    f2: { title: '加厚桌板', factText: '桌板厚 18 毫米', detail: '桌板加厚 18 毫米。', evidence: '桌板厚 18mm，封边处理。', checked: 1, tile: 'tile_2' },
    f3: { title: '圆润边角', factText: '边角圆润处理', detail: '边角圆润处理。', evidence: '边角圆润处理。', checked: 0, tile: 'tile_3' },
    f4: { title: '抽屉收纳', factText: '抽屉可收纳文具', detail: '抽屉空间可放文具。', evidence: '抽屉可收纳文具。', checked: 0, tile: 'tile_4' },
    f5: { title: '桌沿防撞', factText: '桌沿做了防撞处理', detail: '桌沿防撞。', evidence: '桌沿做了防撞处理。', checked: 1, tile: 'tile_5' },
    f6: { title: 'E0 级板材与尺寸', factText: '采用 E0 级板材', detail: 'E0 级板材，规格以详情页为准。', evidence: '采用 E0 级板材，宽 120 cm。', checked: 0, tile: 'tile_6' },
  };
  const summary = {
    version: 'viral-selling-point-summary/1',
    productSummary: '这款书桌用加厚桌板和圆润边角，桌面可放书本，抽屉可收纳文具。',
    generatedAt: new Date().toISOString(), model: null,
    themes: [
      { id: 'th-put', ordinal: 0, title: '桌面可放书本', detail: '桌面边缘平整，可临时放书和文具。', kind: 'core', factIds: [factIds.f1],
        visibleRequirements: [
          { id: 'req-put', text: '手把书本放到桌面', factIds: [factIds.f1] },
          { id: 'req-take', text: '手从桌面取走书本', factIds: [factIds.f1] },
        ] },
      { id: 'th-board', ordinal: 1, title: '加厚桌板与圆润边角', detail: '桌板加厚，边角圆润。', kind: 'core', factIds: [factIds.f2, factIds.f3],
        visibleRequirements: [
          { id: 'req-thick', text: '看到桌板厚度和封边', factIds: [factIds.f2] },
          { id: 'req-round', text: '看到圆润边角特写', factIds: [factIds.f3] },
        ] },
      { id: 'th-drawer', ordinal: 2, title: '抽屉收纳文具', detail: '抽屉可放文具。', kind: 'core', factIds: [factIds.f4],
        visibleRequirements: [{ id: 'req-drawer', text: '拉开抽屉放入文具', factIds: [factIds.f4] }] },
      { id: 'th-edge', ordinal: 3, title: '桌沿防撞设计', detail: '桌沿做了防撞处理。', kind: 'core', factIds: [factIds.f5],
        visibleRequirements: [{ id: 'req-edge', text: '手按压桌沿展示防撞', factIds: [factIds.f5] }] },
      { id: 'th-info', ordinal: 4, title: '板材认证与规格资料', detail: 'E0 级板材与尺寸资料，仅文字依据。', kind: 'info_only', factIds: [factIds.f6], visibleRequirements: [] },
    ],
  };

  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
    .run(libraryId, project.id, 1, 'fixture-source-fp-1',
      JSON.stringify({ id: 'fixture-vision', name: '假卖点视觉', model: 'fixture-vision' }), 'ready',
      JSON.stringify({ sourceFingerprint: 'fixture-source-fp-1', summary,
        pointMeta: Object.fromEntries(Object.entries(factIds).map(([key, id]) => [id, {
          pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: factMeta[key].tile }],
          riskLevel: key === 'f2' ? 'high' : 'low', evidenceGate: 'passed',
        }])) }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const [index, key] of ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].entries()) {
    const meta = factMeta[key];
    insertPoint.run(factIds[key], libraryId, index, meta.title, meta.factText, meta.detail, meta.evidence,
      JSON.stringify(limits[key]), meta.checked, now);
  }

  // 工单 07 聚焦 e2e 补充：历史版本只读/不串（两版就绪库）与旧库无摘要兼容（reportJson 无 summary）。
  const historyProject = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'LIB07HIST', editorName: '技术验收' });
  const legacyProject = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'LIB07LEGACY', editorName: '技术验收' });
  const historyLibrary = { rev1: randomUUID(), rev2: randomUUID(), fact1: randomUUID(), fact2: randomUUID() };
  const legacy = { libraryId: randomUUID(), factId: randomUUID() };
  const insertLibrary = db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`);
  const versionReport = (productSummary, factId, label) => ({
    sourceFingerprint: '',
    summary: {
      version: 'viral-selling-point-summary/1', productSummary, generatedAt: now, model: null,
      themes: [{ id: 'th-hist', ordinal: 0, title: `版本主题 ${label}`, detail: `版本主题详解 ${label}`, kind: 'core',
        factIds: [factId], visibleRequirements: [{ id: 'req-hist', text: `看到版本动作 ${label}`, factIds: [factId] }] }],
    },
    pointMeta: { [factId]: { pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }], riskLevel: 'low', evidenceGate: 'passed' } },
  });
  const modelJson = JSON.stringify({ id: 'fixture-vision', name: '假卖点视觉', model: 'fixture-vision' });
  insertLibrary.run(historyLibrary.rev1, historyProject.id, 1, 'history-fp-1', modelJson, 'ready',
    JSON.stringify(versionReport('历史版本概括', historyLibrary.fact1, '一')), now);
  insertLibrary.run(historyLibrary.rev2, historyProject.id, 2, 'history-fp-2', modelJson, 'ready',
    JSON.stringify(versionReport('最新版本概括', historyLibrary.fact2, '二')), now);
  insertPoint.run(historyLibrary.fact1, historyLibrary.rev1, 0, '历史版事实一', '历史原文一', '历史详解一', '历史详情页原文一',
    JSON.stringify([{ kind: 'model', text: '仅历史款' }]), 1, now);
  insertPoint.run(historyLibrary.fact2, historyLibrary.rev2, 0, '最新版事实二', '最新原文二', '最新详解二', '最新详情页原文二',
    JSON.stringify([]), 0, now);
  insertLibrary.run(legacy.libraryId, legacyProject.id, 1, 'legacy-fp', modelJson, 'ready',
    JSON.stringify({ sourceFingerprint: 'legacy-fp' }), now);
  insertPoint.run(legacy.factId, legacy.libraryId, 0, '旧库兼容事实', '旧库事实原文', '旧库详解文本', '旧库详情页原文',
    JSON.stringify([{ kind: 'spec', text: '旧库限定规格' }]), 0, now);

  // 03 定向证据：entry 覆盖全部 6 项可见要求（避免缺失要求被当成证据不完整/待核对）。
  const context = buildSellingPointVisionContext({ libraryId, libraryRevision: 1, summary });
  const frameTimesUs = [300_000, 600_000, 900_000, 1_200_000, 1_500_000, 1_800_000, 2_100_000, 2_400_000, 2_700_000, 3_000_000];
  const unsupported = (requirementId, reason) => {
    const req = context.requirements.find(item => item.id === requirementId);
    return { requirementId: req.id, themeId: req.themeId, requirementText: req.text, status: 'unsupported', seen: false,
      evidenceFrames: [], subject: null, part: null, direction: null, observedAction: null, result: null, reason, uncertainReasons: [] };
  };
  const supported = (requirementId, spec) => {
    const req = context.requirements.find(item => item.id === requirementId);
    return { requirementId: req.id, themeId: req.themeId, requirementText: req.text, status: 'supported', seen: true,
      evidenceFrames: spec.frames, subject: spec.subject, part: spec.part, direction: spec.direction,
      observedAction: spec.action, result: spec.result, reason: spec.reason, uncertainReasons: [] };
  };
  const evidenceSet = (assetCode, requirementBuilder) => {
    const entry = {
      version: MATERIAL_SELLING_POINT_EVIDENCE_VERSION, method: MATERIAL_SELLING_POINT_VISION_METHOD,
      bindingKey: `seed-binding-${assetCode}`, libraryId, libraryRevision: 1,
      summaryVersion: context.summaryVersion, summaryFingerprint: context.summaryFingerprint,
      requirementsFingerprint: context.requirementsFingerprint,
      model: { providerId: 'fixture-vision', model: 'fixture-vision', configFingerprint: 'seed-config' },
      frameCount: frameTimesUs.length, frameTimesUs,
      requirements: context.requirements.map(requirement => requirementBuilder(requirement.id)),
      issues: [],
    };
    return { version: MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, entries: [entry] };
  };
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m01.binding.contentFingerprint,
    set: evidenceSet('M01', id => id === 'req-put'
      ? supported(id, { frames: [3, 4], subject: '手', part: '桌面', direction: '放到桌面', action: '把书本放到桌面',
        result: '书本落在桌面', reason: '画面看到手把书本放到桌面' })
      : unsupported(id, '画面未显示该要求')) });
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m02.binding.contentFingerprint,
    set: evidenceSet('M02', id => id === 'req-thick'
      ? supported(id, { frames: [3, 4], subject: '桌板', part: '桌板边缘', direction: null, action: '展示桌板厚度',
        result: '桌板厚 18 毫米', reason: '看到桌板厚度和封边' })
      : id === 'req-round'
        ? supported(id, { frames: [5, 6], subject: '桌板', part: '边角', direction: null, action: '展示圆角',
          result: '圆角处理', reason: '看到圆润边角' })
        : unsupported(id, '画面未显示该要求')) });
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m03.binding.contentFingerprint,
    set: evidenceSet('M03', id => id === 'req-drawer'
      ? { requirementId: id, themeId: 'th-drawer', requirementText: '拉开抽屉放入文具', status: 'uncertain', seen: true,
        evidenceFrames: [6, 7], subject: '抽屉', part: '抽屉内部', direction: null, observedAction: '拉开抽屉',
        result: null, reason: '抽屉被手遮挡，看不清内部', uncertainReasons: ['抽屉被遮挡，看不清内部'] }
      : unsupported(id, '画面未显示该要求')) });

  seeded = {
    project, batchId, pendingBatchId, emptyProject, libraryId, factIds, summary,
    assets: { m01: m01.assetId, m02: m02.assetId, m03: m03.assetId, m04: m04.assetId },
    history: { projectId: historyProject.id, ...historyLibrary },
    legacy: { projectId: legacyProject.id, ...legacy },
  };
  db.close();
  // 重新加载模块缓存计数无关；服务进程从磁盘读同一隔离根。
  console.log(`seeded library fixture: project=${project.id} batch=${batchId} pending=${pendingBatchId} empty=${emptyProject.id}`);
} catch (error) {
  try { seedDb?.close(); } catch { /* 保留原始夹具错误 */ }
  seedDb = null;
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 不掩盖原始夹具错误 */ }
  throw error;
}

const factIds = seeded.factIds;
const q = `projectId=${encodeURIComponent(seeded.project.id)}`;
const pointsUrl = `/api/live-mixcut/viral/selling-points?${q}`;
const readPoints = async () => apiJson(`${pointsUrl}&libraryId=${encodeURIComponent(seeded.libraryId)}`, undefined, 'GET');
const apiChecks = async (expected, checks) => {
  const next = await apiJson(pointsUrl, { action: 'checks', libraryId: seeded.libraryId, expectedRevision: expected, checks }, 'PATCH');
  return next;
};
const apiFacts = async () => {
  const view = await readPoints();
  return Object.fromEntries(view.points.map(point => [point.id, point.checked]));
};

let currentRouteFailure = null;
try {
  await startServer();
  const provider = await apiJson('/api/providers/script', {
    name: '验收假模型', baseUrl: fixtureOrigin, apiKey: 'fixture-key', model: 'fixture-vision', supportsVision: true,
  });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    try { requests.push({ method: request.method(), path: new URL(request.url()).pathname, url: request.url() }); } catch { /* ignore */ }
  });

  const taskUrl = `${origin}/live-mixcut/${seeded.project.id}`;
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.__libraryImpacts = [];
    window.addEventListener('live-mixcut:selling-point-checks-saved', event => { window.__libraryImpacts.push(event.detail); });
  });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);

  const lib = () => page.getByTestId('selling-point-library');
  const themeToggle = (id, scope = page) => scope.getByTestId(`library-theme-toggle-${id}`);
  const themeCheckbox = (id, scope = page) => scope.getByTestId(`library-theme-checkbox-${id}`);
  const themeStatus = (id, scope = page) => scope.getByTestId(`library-theme-status-${id}`);
  const factCheckbox = (id, scope = page) => scope.getByTestId(`library-fact-checkbox-${id}`);
  const factToggle = (id, scope = page) => scope.getByTestId(`library-fact-toggle-${id}`);
  const reqToggle = (id, scope = page) => scope.getByTestId(`library-requirement-toggle-${id}`);
  const reqLocate = (reqId, code, scope = page) => scope.getByTestId(`library-locate-${reqId}-${code}`);
  const openIfNeeded = async toggle => {
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  };
  const closeIfNeeded = async toggle => {
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  };
  const gotoScripts = async () => {
    await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
    await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
    await expect(page.getByTestId('script-tab-prepare')).toHaveAttribute('aria-pressed', 'true');
  };
  const gotoPrepare = async () => {
    await page.getByRole('button', { name: '准备素材', exact: true }).click();
    await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  };
  const waitComparisonComplete = async (scope = page) => {
    await expect(scope.getByTestId('selling-point-comparison-state')).toHaveText('对照已完成', { timeout: 20_000 });
  };
  const refreshLibrary = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('live-mixcut:selling-points-changed')));
    await expect.poll(async () => (await readPoints()).revision).toBe(1);
  };

  // 1) 第二步「准备脚本」共享卖点库：产品概括、核心卖点主题、六态/计数、三态勾选、仅资料分组。
  await gotoScripts();
  await expect(lib()).toBeVisible();
  await waitComparisonComplete();
  await expect(page.getByTestId('selling-point-product-summary')).toHaveText(seeded.summary.productSummary);
  await expect(page.getByTestId('selling-point-summary-meta')).toContainText('第 1 版摘要 · 核心卖点 4 个 · 仅资料 1 个 · 已勾选 3/6 项事实');
  const countsText = await page.getByTestId('selling-point-comparison-counts').innerText();
  assert.match(countsText, /核心主题 4 个（待对照 0 \/ 有镜头 1 \/ 部分匹配 1 \/ 待确认 1 \/ 缺镜 1）/);
  assert.match(countsText, /仅资料 1 个（不计入覆盖率与缺镜分母）/);
  assert.match(countsText, /要求 6 项（已命中 3 \/ 待确认 1 \/ 缺镜 2 \/ 待对照 0）/);
  assert.match(countsText, /可用画面素材 3 段；候选素材去重 2 段（要求×素材候选 3 项）/);
  const scopeText = await page.getByTestId('selling-point-scope-note').innerText();
  assert.match(scopeText, /共 5 个主题/);
  assert.match(scopeText, /1 个仅资料（不计入分母）/);
  assert.match(scopeText, /全部平台平台可用/);
  assert.match(scopeText, /候选素材去重后 2 段/);
  for (const [id, label] of [['th-put', '部分匹配'], ['th-board', '有镜头'], ['th-drawer', '待确认'], ['th-edge', '缺镜'], ['th-info', '仅资料']]) {
    await expect(themeStatus(id)).toHaveText(label);
  }
  assert.deepEqual(await page.evaluate(() => Object.fromEntries(
    [...document.querySelectorAll('[data-testid^="library-filter-count-"]')].map(element => [
      element.getAttribute('data-testid').replace('library-filter-count-', ''), element.textContent,
    ]))), { all: '5', pending: '0', matched: '1', partial: '1', uncertain: '1', missing: '1', info_only: '1' });
  // 三态：部分勾选的主题为 indeterminate，不是全选/未选；全选/未选正确。
  const triState = await page.evaluate(() => Object.fromEntries(['th-put', 'th-board', 'th-drawer', 'th-edge', 'th-info'].map(id => {
    const element = document.querySelector(`[data-testid="library-theme-checkbox-${id}"]`);
    return [id, { checked: element.checked, indeterminate: element.indeterminate, state: element.getAttribute('data-state'),
      label: element.getAttribute('aria-label') }];
  })));
  assert.equal(triState['th-put'].checked, true);
  assert.equal(triState['th-put'].state, 'all');
  assert.match(triState['th-put'].label, /1\/1 项已选，全选/);
  assert.equal(triState['th-board'].checked, false);
  assert.equal(triState['th-board'].indeterminate, true);
  assert.equal(triState['th-board'].state, 'some');
  assert.match(triState['th-board'].label, /1\/2 项已选，部分勾选/);
  assert.equal(triState['th-drawer'].state, 'none');
  assert.match(triState['th-drawer'].label, /0\/1 项已选，未选/);
  // 仅资料独立分组，不混入核心主题列表；库内没有假播放入口。
  await expect(lib().getByTestId('selling-point-info-only')).toContainText('仅资料（不参与画面覆盖率与缺镜分母；不单独立题）');
  await expect(lib().getByRole('list', { name: '仅资料主题列表' }).getByTestId('library-theme-th-info')).toBeVisible();
  await expect(lib().getByRole('list', { name: '核心卖点主题' }).getByTestId('library-theme-th-info')).toHaveCount(0);
  assert.equal(await lib().locator('video').count(), 0, '卖点库不提供假播放入口');

  // 2) 展开：主题详解、各事实、限定/型号、原文、切片证据；逐项要求与候选追溯；缺镜/待确认/仅资料原因，无假入口。
  await openIfNeeded(themeToggle('th-board'));
  await expect(page.getByTestId('library-theme-th-board')).toContainText('桌板加厚，边角圆润。');
  await expect(page.getByTestId('library-theme-th-board')).toContainText('限定 1 条');
  await openIfNeeded(factToggle(factIds.f2));
  await expect(factCheckbox(factIds.f2)).toBeChecked();
  await expect(factCheckbox(factIds.f3)).not.toBeChecked();
  await expect(page.getByTestId(`library-fact-${factIds.f2}`)).toContainText('桌板加厚 18 毫米。');
  await page.getByTestId(`library-fact-${factIds.f2}`).getByRole('button', { name: '看依据和限定', exact: true }).click();
  const f2Row = page.getByTestId(`library-fact-${factIds.f2}`);
  await expect(f2Row).toContainText('适用款式：仅 T900 标准款');
  await expect(f2Row).toContainText('卖点原文');
  await expect(f2Row).toContainText('桌板厚 18 毫米');
  await expect(f2Row).toContainText('详情页原文');
  await expect(f2Row).toContainText('桌板厚 18mm，封边处理。');
  await expect(f2Row).toContainText('证据切片');
  await expect(f2Row).toContainText('第 1 页 tile_2');
  await expect(page.getByTestId('library-theme-candidate-count-th-board')).toContainText('命中素材 1 段（去重）');
  await openIfNeeded(reqToggle('req-thick'));
  await expect(themeStatus('th-board')).toHaveText('有镜头');
  await expect(page.getByTestId('library-requirement-req-thick')).toContainText('已命中');
  const cand02 = page.getByTestId('library-candidate-req-thick-M02');
  await expect(cand02).toContainText('图号 图3、图4');
  await expect(cand02).toContainText('原片时间 0.9s、1.2s');
  await expect(cand02).toContainText('主体 桌板 · 部位 桌板边缘 · 方向 — · 动作 展示桌板厚度 · 结果 桌板厚 18 毫米');
  await expect(cand02).toContainText('原因：看到桌板厚度和封边');
  await expect(reqLocate('req-thick', 'M02')).toBeVisible();
  await openIfNeeded(reqToggle('req-round'));
  await expect(reqLocate('req-round', 'M02')).toBeVisible();

  await openIfNeeded(themeToggle('th-put'));
  await expect(themeStatus('th-put')).toHaveText('部分匹配');
  await openIfNeeded(reqToggle('req-put'));
  await expect(page.getByTestId('library-requirement-req-put')).toContainText('已命中');
  await expect(page.getByTestId('library-candidate-req-put-M01')).toContainText('主体 手 · 部位 桌面 · 方向 放到桌面 · 动作 把书本放到桌面 · 结果 书本落在桌面');
  await expect(reqLocate('req-put', 'M01')).toBeVisible();
  await openIfNeeded(reqToggle('req-take'));
  const reqTake = page.getByTestId('library-requirement-req-take');
  await expect(reqTake).toContainText('缺镜');
  await expect(reqTake).toContainText('缺镜：本批暂未找到满足这条要求的可用画面');
  await expect(reqTake.locator('[data-testid^="library-locate-"]')).toHaveCount(0, '缺镜不提供可播放/定位假入口');
  await reqTake.locator('summary').click();
  await expect(reqTake).toContainText('M01');
  await expect(reqTake).toContainText('画面未显示该要求');

  await openIfNeeded(themeToggle('th-drawer'));
  await openIfNeeded(reqToggle('req-drawer'));
  await expect(themeStatus('th-drawer')).toHaveText('待确认');
  const reqDrawer = page.getByTestId('library-requirement-req-drawer');
  await expect(reqDrawer).toContainText('待确认');
  await expect(reqDrawer).toContainText('待核对素材 M03');
  await expect(reqDrawer).toContainText('待核对原因：抽屉被遮挡，看不清内部');
  await expect(reqDrawer).toContainText('不提供假播放');
  await expect(reqDrawer.locator('[data-testid^="library-locate-"]')).toHaveCount(0, '待确认不提供假播放入口');
  await expect(reqDrawer.locator('video')).toHaveCount(0);

  await openIfNeeded(themeToggle('th-edge'));
  await openIfNeeded(reqToggle('req-edge'));
  await expect(themeStatus('th-edge')).toHaveText('缺镜');
  const reqEdge = page.getByTestId('library-requirement-req-edge');
  await expect(reqEdge).toContainText('缺镜：本批暂未找到满足这条要求的可用画面');
  await expect(reqEdge).toContainText('此状态不提供播放入口');
  await expect(reqEdge.locator('[data-testid^="library-locate-"]')).toHaveCount(0);

  await openIfNeeded(themeToggle('th-info'));
  await expect(page.getByTestId('library-theme-th-info')).toContainText('仅资料：只作文字依据，不要求实拍验证，不计入画面覆盖率或缺镜分母');
  await expect(page.getByTestId('library-theme-th-info')).toContainText('不伪造六态或播放入口');
  await expect(factCheckbox(factIds.f6)).toBeVisible();
  await expect(page.getByTestId('library-theme-th-info').locator('[data-testid^="library-locate-"]')).toHaveCount(0);

  // 3) 六态筛选与搜索：状态过滤、计数、无结果说明。
  await page.getByTestId('library-filter-uncertain').click();
  await expect(page.getByTestId('library-filter-uncertain')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('library-theme-th-drawer')).toBeVisible();
  await expect(page.getByTestId('library-theme-th-put')).toHaveCount(0);
  await page.getByTestId('library-filter-info_only').click();
  await expect(page.getByTestId('library-theme-th-info')).toBeVisible();
  await expect(page.getByTestId('library-theme-th-put')).toHaveCount(0);
  await page.getByTestId('library-filter-missing').click();
  await expect(page.getByTestId('library-theme-th-edge')).toBeVisible();
  await page.getByTestId('library-filter-pending').click();
  await expect(page.getByTestId('selling-point-filter-empty')).toContainText('当前筛选「待对照」下没有主题');
  await page.getByTestId('library-filter-all').click();
  await page.getByLabel('搜索卖点库').fill('抽屉');
  await expect(page.getByTestId('library-theme-th-drawer')).toBeVisible();
  await expect(page.getByTestId('library-theme-th-put')).toHaveCount(0);
  await page.getByLabel('搜索卖点库').fill('');
  await expect(page.getByTestId('library-theme-th-put')).toBeVisible();

  // 4) 保存失败（409 冲突）→ 回滚/重载 + 错误 + 重试；成功触发范围化影响事件。
  await page.evaluate(() => { window.__libraryImpacts = []; });
  currentRouteFailure = { status: 409, message: '卖点库已更新，请刷新后重试' };
  await page.route('**/api/live-mixcut/viral/selling-points?*', async route => {
    if (route.request().method() === 'PATCH' && currentRouteFailure) {
      const failure = currentRouteFailure;
      currentRouteFailure = null;
      await route.fulfill({ status: failure.status, contentType: 'application/json', body: JSON.stringify({ message: failure.message }) });
    } else await route.continue();
  });
  await factCheckbox(factIds.f3).click();
  await expect(page.getByTestId('selling-point-save-error')).toBeVisible();
  await expect(page.getByTestId('selling-point-save-error')).toContainText('卖点库已更新，请刷新后重试');
  await expect(page.getByTestId('selling-point-save-retry')).toBeVisible();
  await expect.poll(async () => (await apiFacts())[factIds.f3]).toBe(false);
  await expect(factCheckbox(factIds.f3)).not.toBeChecked();
  await expect.poll(async () => page.evaluate(id => {
    const element = document.querySelector(`[data-testid="library-theme-checkbox-${id}"]`);
    return element ? element.indeterminate : null;
  }, 'th-board')).toBe(true);
  assert.equal((await page.evaluate(() => window.__libraryImpacts.length)), 0, '失败不触发成功影响事件');
  await page.getByTestId('selling-point-save-retry').click();
  await expect.poll(async () => (await apiFacts())[factIds.f3]).toBe(true);
  await expect(factCheckbox(factIds.f3)).toBeChecked();
  await expect(page.getByTestId('selling-point-save-error')).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => window.__libraryImpacts.length)).toBe(1);
  const impactF3 = await page.evaluate(() => window.__libraryImpacts[0]);
  assert.equal(impactF3.kind, 'checks');
  assert.equal(impactF3.libraryId, seeded.libraryId);
  assert.equal(impactF3.libraryRevision, 1);
  assert.equal(impactF3.revision, 1);
  assert.equal(impactF3.changedFacts.length, 1);
  assert.equal(impactF3.changedFacts[0].pointId, factIds.f3);
  assert.equal(impactF3.changedFacts[0].title, '圆润边角');
  assert.equal(impactF3.changedFacts[0].checked, true);
  assert.equal(impactF3.changedFacts[0].previousChecked, false);
  assert.ok(impactF3.affectedThemeIds.includes('th-board'));
  assert.ok(impactF3.affectedRequirementIds.includes('req-thick'));
  assert.ok(impactF3.affectedRequirementIds.includes('req-round'));
  assert.ok(impactF3.candidateMaterialCodes.includes('M02'));
  assert.equal(impactF3.triggersReanalysis, false);
  assert.equal(impactF3.triggersReextraction, false);
  assert.equal(impactF3.triggersWriting, false);
  assert.match(impactF3.reason, /不重新分析素材、不重新提取卖点、不自动写稿/);
  assert.match(impactF3.reason, /其余选题、人工稿与其他计划保持原样/);
  assert.equal(impactF3.checkedFactCount, 4);
  assert.equal(impactF3.totalFactCount, 6);
  await page.unroute('**/api/live-mixcut/viral/selling-points?*');
  // 恢复部分勾选：取消 f3，主题回到半选。
  await factCheckbox(factIds.f3).click();
  await expect.poll(async () => (await apiFacts())[factIds.f3]).toBe(false);
  await expect.poll(async () => page.evaluate(id => {
    const element = document.querySelector(`[data-testid="library-theme-checkbox-${id}"]`);
    return element ? { checked: element.checked, indeterminate: element.indeterminate } : null;
  }, 'th-board')).toEqual({ checked: false, indeterminate: true });
  // 客户端 PATCH 响应到达后才派发影响事件；先等这轮影响落定再清空，避免上一条迟到事件串入下段计数。
  await expect.poll(async () => page.evaluate(() => window.__libraryImpacts.length)).toBe(2);

  // 5) 主题组勾选：父组只改本组可选事实，不串其他组；部分勾选保持半选。
  await page.evaluate(() => { window.__libraryImpacts = []; });
  const beforeGroup = await apiFacts();
  await themeCheckbox('th-drawer').click();
  await expect.poll(async () => (await apiFacts())[factIds.f4]).toBe(true);
  await expect(themeCheckbox('th-drawer')).toBeChecked();
  await expect.poll(async () => themeCheckbox('th-drawer').evaluate(element => element.indeterminate)).toBe(false);
  const afterGroup = await apiFacts();
  for (const id of [factIds.f1, factIds.f2, factIds.f3, factIds.f5, factIds.f6]) {
    assert.equal(afterGroup[id], beforeGroup[id], `主题组勾选不应改动其他事实 ${id}`);
  }
  await expect.poll(async () => page.evaluate(() => window.__libraryImpacts.length)).toBe(1);
  const impactGroup = await page.evaluate(() => window.__libraryImpacts[0]);
  assert.deepEqual(impactGroup.changedFacts.map(item => item.pointId), [factIds.f4]);
  assert.deepEqual(impactGroup.affectedThemeIds, ['th-drawer']);
  assert.match(impactGroup.scope, /主题：抽屉收纳文具/);
  await themeCheckbox('th-drawer').click();
  await expect.poll(async () => (await apiFacts())[factIds.f4]).toBe(false);
  await expect(themeCheckbox('th-drawer')).not.toBeChecked();

  // 6) 批量范围：全部核心卖点（排除仅资料）/ 当前筛选 / 已展开主题 / 仅资料，并展示作用数量。
  const restoreInitial = async () => {
    await apiChecks(1, [
      { pointId: factIds.f1, checked: true }, { pointId: factIds.f2, checked: true }, { pointId: factIds.f3, checked: false },
      { pointId: factIds.f4, checked: false }, { pointId: factIds.f5, checked: true }, { pointId: factIds.f6, checked: false },
    ]);
    await refreshLibrary();
    await page.waitForTimeout(120);
  };
  await restoreInitial();
  await page.evaluate(() => { window.__libraryImpacts = []; });
  const coreToggle = page.getByTestId('selling-point-core-toggle');
  await expect(coreToggle).toHaveText('全选核心卖点（5 项事实）');
  await expect(page.getByTestId('selling-point-batch-hint')).toContainText('排除仅资料 1 项与不可选事实');
  await expect(page.getByTestId('selling-point-batch-hint')).toContainText('不重析素材、不重提卖点、不自动写稿');
  await coreToggle.click();
  await expect.poll(async () => {
    const facts = await apiFacts();
    return [facts[factIds.f1], facts[factIds.f2], facts[factIds.f3], facts[factIds.f4], facts[factIds.f5], facts[factIds.f6]];
  }).toEqual([true, true, true, true, true, false]);
  await expect(coreToggle).toHaveText('清空核心卖点（5 项事实）');
  await expect(themeCheckbox('th-info')).not.toBeChecked();
  await expect.poll(async () => page.evaluate(() => window.__libraryImpacts.length)).toBe(1);
  const impactCore = await page.evaluate(() => window.__libraryImpacts[0]);
  assert.deepEqual(impactCore.changedFacts.map(item => item.pointId).sort(), [factIds.f3, factIds.f4].sort(), '只发送变化的两项核心事实');
  assert.match(impactCore.scope, /全部核心卖点/);
  assert.ok(impactCore.affectedThemeIds.includes('th-board'));
  assert.ok(impactCore.affectedThemeIds.includes('th-drawer'));
  await coreToggle.click();
  await expect.poll(async () => {
    const facts = await apiFacts();
    return [facts[factIds.f1], facts[factIds.f2], facts[factIds.f3], facts[factIds.f4], facts[factIds.f5], facts[factIds.f6]];
  }).toEqual([false, false, false, false, false, false]);
  await restoreInitial();

  // 当前筛选（部分匹配 -> th-put 的 1 项事实）
  await page.getByTestId('library-filter-partial').click();
  await page.getByLabel('批量勾选范围').selectOption('filtered');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('将作用于 1 项事实');
  await expect(page.getByTestId('selling-point-scope-check')).toContainText('全选该范围（1 项事实）');
  await page.getByTestId('selling-point-scope-uncheck').click();
  await expect.poll(async () => (await apiFacts())[factIds.f1]).toBe(false);
  assert.equal((await apiFacts())[factIds.f2], true, '当前筛选范围只动 th-put 的 f1');
  await page.getByTestId('selling-point-scope-check').click();
  await expect.poll(async () => (await apiFacts())[factIds.f1]).toBe(true);
  await page.getByTestId('library-filter-all').click();
  await restoreInitial();

  // 已展开主题（收起其他主题，仅保留 th-board/th-drawer -> f2/f3/f4 三项）
  for (const id of ['th-put', 'th-edge', 'th-info']) await closeIfNeeded(themeToggle(id));
  await openIfNeeded(themeToggle('th-board'));
  await openIfNeeded(themeToggle('th-drawer'));
  await page.getByLabel('批量勾选范围').selectOption('expanded');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('将作用于 3 项事实');
  await page.getByTestId('selling-point-scope-uncheck').click();
  await expect.poll(async () => {
    const facts = await apiFacts();
    return [facts[factIds.f1], facts[factIds.f2], facts[factIds.f3], facts[factIds.f4], facts[factIds.f5], facts[factIds.f6]];
  }).toEqual([true, false, false, false, true, false]);
  await page.getByTestId('selling-point-scope-check').click();
  await expect.poll(async () => {
    const facts = await apiFacts();
    return [facts[factIds.f2], facts[factIds.f3], facts[factIds.f4]];
  }).toEqual([true, true, true]);
  await restoreInitial();
  // 仅资料范围：只动 f6，不混入核心全选
  await openIfNeeded(themeToggle('th-info'));
  // 最终审查修复（finding 2）：仅资料主题也展开时，「已展开核心主题」仍只含核心主题（3 项），不含 f6；
  // 描述数量与实际作用范围一致，且明确排除仅资料；仅资料范围仍可独立勾选。
  await expect(themeToggle('th-info')).toHaveAttribute('aria-label', /仅资料主题/);
  await page.getByLabel('批量勾选范围').selectOption('expanded');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('将作用于 3 项事实');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('排除仅资料 1 项');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('已展开的仅资料主题 1 个不计入');
  await expect(page.getByTestId('selling-point-scope-check')).toContainText('全选该范围（3 项事实）');
  await expect(page.getByTestId('selling-point-info-only')).toContainText('展开也不计入「已展开核心主题」批量范围');
  await page.getByLabel('批量勾选范围').selectOption('info_only');
  await expect(page.getByTestId('selling-point-scope-current')).toContainText('将作用于 1 项事实');
  await page.getByTestId('selling-point-scope-check').click();
  await expect.poll(async () => (await apiFacts())[factIds.f6]).toBe(true);
  await expect.poll(async () => {
    const facts = await apiFacts();
    return [facts[factIds.f1], facts[factIds.f2], facts[factIds.f3], facts[factIds.f4], facts[factIds.f5]];
  }).toEqual([true, true, false, false, true], '仅资料批量不混入核心卖点全选');
  await page.getByTestId('selling-point-scope-uncheck').click();
  await expect.poll(async () => (await apiFacts())[factIds.f6]).toBe(false);
  await page.getByLabel('批量勾选范围').selectOption('core');
  await restoreInitial();

  // 7) 第一步与第二步同版本同勾选；改后互相回读。
  await gotoPrepare();
  await expect(page.getByTestId('selling-point-product-summary')).toHaveText(seeded.summary.productSummary);
  await expect(page.getByTestId('selling-point-summary-meta')).toContainText('已勾选 3/6 项事实');
  await expect(page.getByLabel('卖点库版本', { exact: true })).toHaveValue(seeded.libraryId);
  const prepLib = page.getByTestId('selling-point-library');
  await openIfNeeded(themeToggle('th-put', prepLib));
  await expect(factCheckbox(factIds.f1, prepLib)).toBeChecked();
  await factCheckbox(factIds.f1, prepLib).click();
  await expect.poll(async () => (await apiFacts())[factIds.f1]).toBe(false);
  // 切第二步回读：看到未勾选；在第二步改回勾选。
  await gotoScripts();
  await openIfNeeded(themeToggle('th-put'));
  await expect(factCheckbox(factIds.f1)).not.toBeChecked();
  await factCheckbox(factIds.f1).click();
  await expect.poll(async () => (await apiFacts())[factIds.f1]).toBe(true);
  await gotoPrepare();
  await openIfNeeded(themeToggle('th-put', prepLib));
  await expect(factCheckbox(factIds.f1, prepLib)).toBeChecked();
  // 在第一步素材库设置会隐藏目标的筛选（搜索+文件夹），稍后由定位自动清除并提示。
  const materialSearch = page.getByLabel('搜索当前文件夹', { exact: true });
  await page.getByTestId('material-folder-hook_opening').click();
  await materialSearch.fill('不存在');
  await expect(page.getByTestId('material-result-count')).toContainText('0');

  // 8) 第二步：设置写稿参数 → 调整卖点库筛选/展开/滚动/平台 → 定位 M01 → 清除素材筛选并选中 → 返回恢复。
  await gotoScripts();
  const writePlatform = page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true });
  if (!(await writePlatform.isChecked())) await writePlatform.check();
  await page.getByLabel('淘宝信息流 写几条', { exact: true }).fill('2');
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('2');
  await page.getByLabel('对照平台', { exact: true }).selectOption('淘宝信息流');
  await page.getByLabel('搜索卖点库').fill('桌');
  await waitComparisonComplete();
  for (const id of ['th-put', 'th-board', 'th-edge']) await openIfNeeded(themeToggle(id));
  await openIfNeeded(reqToggle('req-put'));
  await openIfNeeded(reqToggle('req-thick'));
  await openIfNeeded(factToggle(factIds.f2));
  const listScroll = page.getByTestId('selling-point-list-scroll');
  const scrollMetrics = await listScroll.evaluate(element => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
  assert(scrollMetrics.scrollHeight > scrollMetrics.clientHeight, `展开后列表应可滚动: ${JSON.stringify(scrollMetrics)}`);
  await listScroll.evaluate(element => { element.scrollTop = Math.min(140, element.scrollHeight - element.clientHeight); });
  await page.waitForTimeout(80);
  const savedScrollTop = await listScroll.evaluate(element => element.scrollTop);
  assert(savedScrollTop > 0, '记录定位前列表滚动位置');
  await reqLocate('req-put', 'M01').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('library-locate-banner')).toContainText('M01');
  await expect(page.getByTestId('material-locate-notice')).toContainText('已定位并选中素材 M01');
  await expect(page.getByTestId('material-locate-notice')).toContainText('搜索「不存在」');
  await expect(page.getByTestId('material-locate-notice')).toContainText('素材文件夹「钩子开头」');
  await expect(page.getByLabel('搜索当前文件夹', { exact: true })).toHaveValue('');
  await expect(page.getByTestId('material-folder-all')).toHaveAttribute('aria-current', 'page');
  const m01Card = page.getByTestId(`material-card-${seeded.assets.m01}`);
  await expect(m01Card).toHaveAttribute('aria-pressed', 'true');
  await expect(m01Card).toBeFocused();
  const previewPanel = page.getByTestId('material-preview-panel');
  await expect(previewPanel).toContainText('M01');
  await expect(previewPanel.getByTestId('material-effective-range')).toContainText('有效 0.6–2.5 秒');
  assert((await previewPanel.locator('video').count()) >= 1, '原素材库详情保留真实预览播放器');
  await page.screenshot({ path: path.join(evidence, '01-located-material.png') });
  await page.getByTestId('return-to-selling-points').click();
  await expect(page.getByTestId('script-tab-prepare')).toHaveAttribute('aria-pressed', 'true');
  await expect(lib()).toBeVisible();
  await expect(page.getByLabel('搜索卖点库')).toHaveValue('桌');
  await expect(page.getByLabel('对照平台', { exact: true })).toHaveValue('淘宝信息流');
  await expect(page.getByTestId('library-filter-all')).toHaveAttribute('aria-pressed', 'true');
  for (const id of ['th-put', 'th-board', 'th-edge']) await expect(themeToggle(id)).toHaveAttribute('aria-expanded', 'true');
  await expect(reqToggle('req-put')).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(200);
  const restoredScrollTop = await listScroll.evaluate(element => element.scrollTop);
  assert(Math.abs(restoredScrollTop - savedScrollTop) <= 2,
    `返回后应恢复列表滚动 ${savedScrollTop}，实际 ${restoredScrollTop}`);
  const restoredFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? '');
  assert.equal(restoredFocus, `locate:th-put:req-put:${seeded.assets.m01}`, '返回后焦点回到原定位按钮');
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('2', '写稿平台/条数设置不被卖点库定位破坏');
  await page.screenshot({ path: path.join(evidence, '02-returned-step2.png') });

  // 第一步内嵌卖点库定位后返回留在第一步并恢复焦点。
  await gotoPrepare();
  await openIfNeeded(themeToggle('th-board', prepLib));
  await openIfNeeded(reqToggle('req-thick', prepLib));
  await reqLocate('req-thick', 'M02', prepLib).click();
  await expect(page.getByTestId('material-locate-notice')).toContainText('已定位并选中素材 M02');
  const m02Card = page.getByTestId(`material-card-${seeded.assets.m02}`);
  await expect(m02Card).toHaveAttribute('aria-pressed', 'true');
  await expect(m02Card).toBeFocused();
  await page.getByTestId('return-to-selling-points').click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await expect(page.getByTestId('script-tab-prepare')).toBeHidden();
  await expect(themeToggle('th-board', prepLib)).toHaveAttribute('aria-expanded', 'true');
  await expect(reqToggle('req-thick', prepLib)).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? ''),
    `locate:th-board:req-thick:${seeded.assets.m02}`, '第一步返回后焦点回到原定位按钮');

  // 9) 受控「调整卖点」：键盘打开/焦点进入、定位素材、返回重开并恢复状态、Escape/按钮关闭焦点回原处。
  await gotoScripts();
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('2');
  const adjustButton = page.getByTestId('selling-point-adjust-open');
  await adjustButton.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByTestId('selling-point-library-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('role', 'dialog');
  await expect(dialog).toHaveAttribute('aria-label', '调整卖点');
  await expect(dialog.getByTestId('selling-point-library-close')).toBeFocused();
  const focusInsideDialog = await page.evaluate(() => {
    const dialogEl = document.querySelector('[data-testid="selling-point-library-dialog"]');
    return Boolean(dialogEl && document.activeElement && dialogEl.contains(document.activeElement));
  });
  assert.equal(focusInsideDialog, true, '打开受控面板后焦点进入对话框');
  await expect(dialog.getByTestId('selling-point-product-summary')).toHaveText(seeded.summary.productSummary);
  await expect(dialog.getByLabel('卖点库版本', { exact: true })).toHaveValue(seeded.libraryId);
  await waitComparisonComplete(dialog);
  await openIfNeeded(themeToggle('th-board', dialog));
  await openIfNeeded(reqToggle('req-thick', dialog));
  await dialog.getByTestId('library-filter-matched').click();
  await dialog.getByLabel('对照平台', { exact: true }).selectOption('淘宝信息流');
  await expect(dialog.getByTestId('library-theme-th-board')).toBeVisible();
  await expect(themeToggle('th-board', dialog)).toHaveAttribute('aria-expanded', 'true');
  await openIfNeeded(reqToggle('req-thick', dialog));
  await reqLocate('req-thick', 'M02', dialog).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await expect(page.getByTestId('material-locate-notice')).toContainText('已定位并选中素材 M02');
  // 故意让对照晚于卖点库和弹窗首帧，覆盖原定位按钮还未挂载就消费焦点的问题。
  const comparisonRoute = '**/api/live-mixcut/viral/comparisons?*';
  await page.route(comparisonRoute, async route => {
    await new Promise(resolve => setTimeout(resolve, 450));
    await route.continue();
  });
  await page.getByTestId('return-to-selling-points').click();
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByLabel('对照平台', { exact: true })).toHaveValue('淘宝信息流');
  await expect(dialog.getByTestId('library-filter-matched')).toHaveAttribute('aria-pressed', 'true');
  await expect(themeToggle('th-board', dialog)).toHaveAttribute('aria-expanded', 'true');
  await expect(reqToggle('req-thick', dialog)).toHaveAttribute('aria-expanded', 'true');
  await waitComparisonComplete(dialog);
  // 工单 09 后第二步顶部新增策划面板，返回重开 dialog 的卖点库数据与焦点恢复是异步的；等待真实恢复完成而不是固定 200ms。
  await expect.poll(async () => await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? ''),
    { timeout: 5000 }).toBe(`locate:th-board:req-thick:${seeded.assets.m02}`);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? ''),
    `locate:th-board:req-thick:${seeded.assets.m02}`, '受控面板返回重开后焦点回到原定位按钮');
  await page.unroute(comparisonRoute);
  await page.screenshot({ path: path.join(evidence, '03-controlled-dialog-return.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(adjustButton).toBeFocused();
  await expect(page.getByLabel('淘宝信息流 写几条', { exact: true })).toHaveValue('2', '受控面板关闭不丢写稿设置');
  await adjustButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('selling-point-library-close').click();
  await expect(dialog).toHaveCount(0);
  await expect(adjustButton).toBeFocused();

  // 10) 待对照批次：同版本库未完成对照时统一显示待对照，不提前标缺镜/完成、无候选假入口。
  await page.getByTestId(`live-mixcut-batch-${seeded.pendingBatchId}`).getByRole('button').first().click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await gotoScripts();
  await expect(page.getByTestId('selling-point-comparison-state')).toHaveText('待对照', { timeout: 20_000 });
  const pendingCounts = await page.getByTestId('selling-point-comparison-counts').innerText();
  assert.match(pendingCounts, /核心主题 4 个（待对照 4 \/ 有镜头 0 \/ 部分匹配 0 \/ 待确认 0 \/ 缺镜 0）/);
  assert.match(pendingCounts, /仅资料 1 个/);
  await expect(page.getByTestId('selling-point-pending-reasons')).toContainText('缺当前卖点库第 1 版的完整定向证据');
  assert.equal(await page.getByTestId('library-filter-count-missing').innerText(), '0');
  await expect(themeStatus('th-put')).toHaveText('待对照');
  await expect(themeStatus('th-info')).toHaveText('仅资料');
  await openIfNeeded(themeToggle('th-put'));
  await openIfNeeded(reqToggle('req-put'));
  await expect(page.getByTestId('library-requirement-req-put')).toContainText('待对照');
  await expect(page.getByTestId('library-requirement-req-put')).toContainText('待对照：对照尚未完成');
  assert.equal(await lib().locator('[data-testid^="library-locate-"]').count(), 0, '待对照不提供候选/假播放入口');
  assert.equal(await lib().locator('video').count(), 0);

  // 10b) 历史版本只读回看：旧版只读、不串最新勾选；历史写接口 409 拒绝；切回最新可改。
  await page.goto(`${origin}/live-mixcut/${seeded.history.projectId}`, { waitUntil: 'networkidle' });
  await gotoScripts();
  await expect(lib()).toBeVisible();
  await expect(page.getByLabel('卖点库版本', { exact: true })).toHaveValue(seeded.history.rev2);
  await openIfNeeded(themeToggle('th-hist'));
  const histLatest = page.getByTestId(`library-fact-checkbox-${seeded.history.fact2}`);
  await expect(histLatest).toBeVisible();
  await expect(histLatest).not.toBeChecked();
  await expect(page.getByTestId(`library-fact-checkbox-${seeded.history.fact1}`)).toHaveCount(0);
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(seeded.history.rev1);
  await expect(page.getByTestId('selling-point-history-notice')).toContainText('正在查看第 1 版（历史版本）·只读');
  await expect(page.getByLabel('卖点库版本', { exact: true })).toHaveValue(seeded.history.rev1);
  await openIfNeeded(themeToggle('th-hist'));
  const histOld = page.getByTestId(`library-fact-checkbox-${seeded.history.fact1}`);
  await expect(histOld).toBeChecked();
  await expect(histOld).toBeDisabled();
  await expect(page.getByTestId('library-theme-checkbox-th-hist')).toBeDisabled();
  await expect(page.getByTestId('selling-point-core-toggle')).toBeDisabled();
  await expect(page.getByTestId('selling-point-scope-check')).toBeDisabled();
  await expect(page.getByTestId(`library-fact-checkbox-${seeded.history.fact2}`)).toHaveCount(0);
  // 绕过 UI 直写历史版本也冲突拒绝，且旧版/最新勾选均不串。
  const historyQ = `projectId=${encodeURIComponent(seeded.history.projectId)}`;
  const rejected = await fetch(`${origin}/api/live-mixcut/viral/selling-points?${historyQ}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'checks', libraryId: seeded.history.rev1, expectedRevision: 2,
      checks: [{ pointId: seeded.history.fact1, checked: false }] }),
  });
  assert.equal(rejected.status, 409, '历史版本勾选写接口应冲突拒绝');
  assert.match((await rejected.json()).message, /历史版本|只读|最新/);
  const histLatestView = await apiJson(`/api/live-mixcut/viral/selling-points?${historyQ}`, undefined, 'GET');
  assert.equal(histLatestView.library.id, seeded.history.rev2);
  assert.equal(histLatestView.points.find(point => point.id === seeded.history.fact2).checked, false, '最新版勾选不被历史写入影响');
  const histOldBefore = await apiJson(`/api/live-mixcut/viral/selling-points?${historyQ}&libraryId=${seeded.history.rev1}`, undefined, 'GET');
  assert.equal(histOldBefore.points.find(point => point.id === seeded.history.fact1).checked, true, '旧版勾选保持原样');
  await page.getByLabel('卖点库版本', { exact: true }).selectOption(seeded.history.rev2);
  await expect(page.getByTestId('selling-point-history-notice')).toHaveCount(0);
  await openIfNeeded(themeToggle('th-hist'));
  await expect(histLatest).not.toBeChecked();
  await histLatest.click();
  await expect.poll(async () => {
    const view = await apiJson(`/api/live-mixcut/viral/selling-points?${historyQ}`, undefined, 'GET');
    return view.points.find(point => point.id === seeded.history.fact2).checked;
  }).toBe(true);
  const histOldAfter = await apiJson(`/api/live-mixcut/viral/selling-points?${historyQ}&libraryId=${seeded.history.rev1}`, undefined, 'GET');
  assert.equal(histOldAfter.points.find(point => point.id === seeded.history.fact1).checked, true, '最新版写入不串到历史版');
  assert.equal(histOldAfter.points.length, 1, '历史版只显示自身版本事实');

  // 10c) 旧库无摘要兼容：不伪造六态/候选，仍可展开看详解/依据/限定并勾选。
  await page.goto(`${origin}/live-mixcut/${seeded.legacy.projectId}`, { waitUntil: 'networkidle' });
  await gotoScripts();
  await expect(lib()).toBeVisible();
  await expect(lib()).toContainText('当前版本是旧格式（没有归纳摘要与可见画面要求），不生成六种对照状态');
  await expect(page.getByTestId('selling-point-comparison-scope')).toHaveCount(0);
  await expect(page.getByTestId('selling-point-product-summary')).toHaveCount(0);
  await expect(page.getByTestId('selling-point-info-only')).toHaveCount(0);
  await expect(lib().locator('[data-testid^="library-theme-"]')).toHaveCount(0);
  await expect(lib().locator('video')).toHaveCount(0);
  await expect(lib().locator('[data-testid^="library-locate-"]')).toHaveCount(0);
  const legacyToggle = page.getByRole('button', { name: /旧库兼容事实/ });
  await expect(legacyToggle).toHaveAttribute('aria-expanded', 'false');
  await legacyToggle.click();
  await expect(page.getByText('旧库详解文本', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '看依据和限定', exact: true }).click();
  await expect(page.getByText('旧库事实原文', { exact: true })).toBeVisible();
  await expect(page.getByText('旧库详情页原文', { exact: true })).toBeVisible();
  await expect(page.getByText('适用规格：旧库限定规格', { exact: true })).toBeVisible();
  const legacyCheck = page.getByRole('checkbox', { name: '勾选卖点 旧库兼容事实', exact: true });
  await expect(legacyCheck).not.toBeChecked();
  await legacyCheck.click();
  await expect.poll(async () => {
    const view = await apiJson(`/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(seeded.legacy.projectId)}`, undefined, 'GET');
    return view.points[0].checked;
  }).toBe(true);
  assert.equal(await lib().locator('video').count(), 0);

  // 11) 无卖点库任务：说明原因，不伪造六态/候选。
  await page.goto(`${origin}/live-mixcut/${seeded.emptyProject.id}`, { waitUntil: 'networkidle' });
  await gotoScripts();
  await expect(page.getByTestId('selling-point-library-empty')).toContainText('还没有可用的卖点库版本');
  await expect(page.getByTestId('selling-point-library-empty')).toContainText('导入脚本表');
  assert.equal(await page.getByTestId('selling-point-comparison-scope').count(), 0);
  assert.equal(await page.getByTestId('library-filter-partial').count(), 0);
  assert.equal(await lib().locator('video').count(), 0);

  // 12) 1280×720 与 1440×900：主操作可见、无横向溢出（共享库与受控面板）。
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  // 离开再回任务会恢复上一选中批次；第一步收起批次概览，先进第二步再从侧栏切回主批次。
  await gotoScripts();
  await page.getByTestId(`live-mixcut-batch-${seeded.batchId}`).getByRole('button').first().click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await gotoScripts();
  await waitComparisonComplete();
  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    // 长面板逐项滚入视口核实主操作可达、不被裁切或遮挡（不要求同屏全部同时可见）。
    for (const target of [
      page.getByRole('heading', { name: '卖点清单', exact: true }),
      page.getByTestId('library-filter-partial'),
      page.getByTestId('selling-point-core-toggle'),
      themeToggle('th-put'),
      themeCheckbox('th-put'),
    ]) {
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeInViewport({ ratio: 1 });
    }
    const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth,
      library: (() => { const element = document.querySelector('[data-testid="selling-point-library"]'); return element ? { scroll: element.scrollWidth, client: element.clientWidth } : null; })() }));
    assert(overflow.doc <= overflow.win + 1, `${width}×${height} 页面横向溢出 ${JSON.stringify(overflow)}`);
    assert(overflow.library && overflow.library.scroll <= overflow.library.client + 1, `${width}×${height} 卖点库横向溢出 ${JSON.stringify(overflow)}`);
    await page.screenshot({ path: path.join(evidence, `ui-${width}x${height}.png`) });
    await page.getByTestId('selling-point-adjust-open').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('selling-point-library-close')).toBeInViewport({ ratio: 1 });
    const dialogOverflow = await dialog.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    assert(dialogOverflow.scroll <= dialogOverflow.client + 1, `${width}×${height} 受控面板横向溢出 ${JSON.stringify(dialogOverflow)}`);
    await page.screenshot({ path: path.join(evidence, `dialog-${width}x${height}.png`) });
    await dialog.getByTestId('selling-point-library-close').click();
    await expect(dialog).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // 13) 勾选不触发重析/重提/写稿/模型调用；只 PATCH 当前版本勾选。
  assert.equal(fixtureCalls.length, 0, `不应调用模型：${JSON.stringify(fixtureCalls)}`);
  const forbiddenRequests = requests.filter(item => item.method !== 'GET' && !(
    item.path === '/api/live-mixcut/viral/selling-points' && item.method === 'PATCH'
  ) && (item.path.includes('/formula/preparation')
    || item.path.includes('/formula/material-notes')
    || item.path.includes('/viral/write-runs')
    || item.path.includes('/formula/material-details')
    || (item.path === '/api/live-mixcut/viral/selling-points' && item.method === 'POST')
    || (item.path === '/api/live-mixcut/viral/comparisons' && item.method !== 'GET')));
  assert.deepEqual(forbiddenRequests, [], `勾选/浏览不应触发重析/重提/写稿：${JSON.stringify(forbiddenRequests)}`);
  const checkPatches = requests.filter(item => item.path === '/api/live-mixcut/viral/selling-points' && item.method === 'PATCH');
  assert(checkPatches.length >= 8, `应有多次勾选 PATCH，实际 ${checkPatches.length}`);
  assert.deepEqual(pageErrors, [], '页面没有未处理异常');
  const finalFacts = await apiFacts();
  assert.deepEqual(Object.keys(finalFacts).sort(), Object.values(factIds).sort());
  assert.equal(finalFacts[factIds.f1], true);
  assert.equal(finalFacts[factIds.f2], true);
  assert.equal(finalFacts[factIds.f3], false);
  assert.equal(finalFacts[factIds.f4], false);
  assert.equal(finalFacts[factIds.f5], true);
  assert.equal(finalFacts[factIds.f6], false);

  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId: seeded.project.id, batchId: seeded.batchId, pendingBatchId: seeded.pendingBatchId,
    libraryId: seeded.libraryId, factIds,
    impacts: await page.evaluate(() => window.__libraryImpacts),
    fixtureCalls, checkPatchCount: checkPatches.length, requestCount: requests.length,
    pageErrors, viewports: ['1280x720', '1440x900'],
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('PASS 07 shared selling point library: same version+checks across steps, six states/counts, tri-state/batch scopes, rollback+retry+impact, locate/return restore, controlled dialog, pending/no-library, 1280/1440 no overflow, zero model calls');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    const body = await page.locator('body').innerText().catch(() => '');
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\n\nBODY:\n${body}\n\nLOGS:\n${logs}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopServer().catch(() => {});
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
