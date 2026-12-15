// 工单 07：生产构建 + 隔离 SQLite 的正式页面全链路验收。
// 先 npm run build，再 node scripts/live-mixcut-script-intake-acceptance.playwright.test.mjs。
// 真实样表只读、正文不写入仓库；没有 P 盘时自动使用同结构合成 40 条并在报告中标记。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-intake-acceptance-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_INTAKE_ACCEPTANCE_EVIDENCE
  || 'outputs/verification/18-script-intake-acceptance');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png', 'report.json', 'server.log']) {
  fs.rmSync(path.join(evidence, name), { force: true });
}
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');
assert.ok(fs.existsSync(packagedChromium), '缺少打包 Chromium，请先运行 npm run setup:packaging');

process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const DEFAULT_REAL_SAMPLE = String.raw`P:\06 品牌部\14 X美工策划盘\【16】内容摄制组\【2】2026年\【1】项目\【6】AI项目\【5】1品多条实拍测试\XM1A-抖音合拍项目\XM1A抖音AI混剪40条脚本-标题+文案-V3-含钩子口令-反馈.xlsx`;
const realSampleInput = process.env.LIVE_MIXCUT_REAL_SAMPLE_XLSX || DEFAULT_REAL_SAMPLE;
const oracleScript = path.resolve('scripts/live-mixcut-script-intake-real-oracle.py');

const fixtureCalls = [];
const fixtureErrors = [];
const fixtureServer = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    const kind = String(prompt.kind || '');
    let answer;
    if (kind === 'formula_line_matching') {
      fixtureCalls.push({ kind, model: payload.model, prompt });
      const allowed = new Set((prompt.materials || []).map(item => item.code));
      answer = {
        lines: prompt.script.lines.map((line, index) => ({
          lineIndex: line.lineIndex,
          candidates: index === 0
            ? [{ code: 'X1', score: 9, subject: '产品', detail: '客厅展示', action: null, moment: null },
              { code: 'X2', score: 6, subject: '产品', detail: '皮面细节', action: null, moment: null }]
            : [{ code: 'X2', score: 9, subject: '产品', detail: '皮面细节', action: null, moment: null },
              { code: 'X1', score: 6, subject: '产品', detail: '客厅展示', action: null, moment: null }],
        })).map(line => ({ ...line, candidates: line.candidates.filter(item => allowed.has(item.code)) })),
      };
    } else if (kind === 'formula_judgment') {
      fixtureCalls.push({ kind, model: payload.model });
      answer = { similar: [], bestVo: null, related: [] };
    } else {
      fixtureCalls.push({ kind, model: payload.model });
      answer = {};
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed) response.writeHead(500).end('fixture failed');
  }
});
await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixtureServer.address().port}`;

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let server;
let browser;
let page;
let logs = '';
const checks = [];
const pageErrors = [];
const screenshotPaths = {};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function poll(check, description, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await check();
    if (latest) return latest;
    await sleep(200);
  }
  throw new Error(`等待超时：${description}，最后结果：${JSON.stringify(latest)}`);
}

async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`生产服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* 启动中 */ }
    await sleep(200);
  }
  throw new Error(`生产服务启动超时: ${logs}`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  await stopTestServer(server, origin).catch(() => {
    if (server?.exitCode === null) server.kill('SIGKILL');
  });
  server = null;
}

async function apiJson(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function formulaUrls(ctx) {
  const base = `/api/live-mixcut/batches/${encodeURIComponent(ctx.batchId)}/formula`;
  const query = `?projectId=${encodeURIComponent(ctx.projectId)}`;
  return { base, query };
}

const readInputs = ctx => apiJson(`${formulaUrls(ctx).base}/imports${formulaUrls(ctx).query}`, undefined, 'GET');
const readReview = ctx => apiJson(`${formulaUrls(ctx).base}/script-review${formulaUrls(ctx).query}`, undefined, 'GET');

async function workbookBuffer(build) {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function xlsxFile(buffer, name) {
  return {
    name,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  };
}

async function uploadSample(buffer, name) {
  await page.getByTestId('script-intake-file').setInputFiles(xlsxFile(buffer, name));
}

async function openNewProject(projectCode, editor) {
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill(projectCode);
  await page.getByTestId('new-live-mixcut-editor').fill(editor);
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await apiJson(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('radio', { name: '导入脚本表', exact: true })).toBeVisible({ timeout: 20_000 });
  return { taskUrl, projectId, batchId: project.batchId };
}

async function enterScripts(ctx, tab) {
  await page.goto(ctx.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  if (tab) await page.getByTestId(`script-tab-${tab}`).click();
}

function syntheticSampleRows() {
  const titles = Array.from({ length: 40 }, (_, index) => `样表合成标题${String(index + 1).padStart(2, '0')}`);
  const rows = titles.map((title, index) => {
    const number = String(index + 1).padStart(2, '0');
    const lines = Array.from({ length: 4 + (index % 6) }, (_, line) =>
      `第${line + 1}段${number}：保留原文标点、空格与段落。`);
    const hasPrefix = index < 16 || (index >= 18 && index < 28);
    const bodyLines = hasPrefix
      ? [`${title}｜标题前缀原句保留`, ...lines]
      : lines;
    return { title, bodyText: bodyLines.join('\n'), hasTitlePrefix: hasPrefix };
  });
  // 保证 40 条中 26 条正文以标题开头，且第 2 行有前缀、第 18 行无前缀。
  let prefixCount = rows.filter(row => row.hasTitlePrefix).length;
  for (let index = 0; index < rows.length && prefixCount < 26; index += 1) {
    if (index === 16 || rows[index].hasTitlePrefix) continue;
    rows[index] = {
      ...rows[index],
      bodyText: `${rows[index].title}｜标题前缀原句保留\n${rows[index].bodyText}`,
      hasTitlePrefix: true,
    };
    prefixCount += 1;
  }
  return rows;
}

async function loadAcceptanceSample() {
  try {
    if (!fs.existsSync(realSampleInput)) throw new Error('真实样表路径不可访问');
    const oracleRun = spawnSync('python', [oracleScript, realSampleInput], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      timeout: 30_000,
    });
    if (oracleRun.status !== 0) {
      throw new Error((oracleRun.stderr || oracleRun.error?.message || 'oracle failed').trim().slice(0, 200));
    }
    const oracle = JSON.parse(oracleRun.stdout);
    if (oracle.rowCount !== 40) throw new Error(`oracle rowCount=${oracle.rowCount}`);
    const buffer = fs.readFileSync(realSampleInput);
    return {
      mode: 'real', status: 'available', path: realSampleInput, fileName: path.basename(realSampleInput),
      buffer, oracle, fallbackReason: null,
    };
  } catch (error) {
    const rows = syntheticSampleRows();
    const buffer = await workbookBuffer(workbook => {
      const sheet = workbook.addWorksheet('40条抖音脚本');
      sheet.addRow(['序号', '视频标题', '脚本文案', '文案反馈', '生成口令']);
      rows.forEach((row, index) => sheet.addRow([
        index + 1, row.title, row.bodyText, `合成反馈干扰${index + 1}`,
        `合成生成口令干扰长列${'稳定干扰'.repeat(35)}${index + 1}`,
      ]));
      workbook.addWorksheet('说明页').addRows([['合成回退表，不参与脚本识别'], ['备注', '说明']]);
    });
    const oracleRows = rows.map((row, index) => ({
      row: index + 2, title: row.title, bodyText: row.bodyText.replace(/\r\n?/g, '\n'),
    }));
    return {
      mode: 'synthetic', status: 'unavailable', path: null, fileName: '合成回退-40条.xlsx', buffer,
      oracle: {
        sheet: '40条抖音脚本', rows: oracleRows,
        titlePrefixCount: rows.filter(row => row.hasTitlePrefix).length,
        row2: { hasTitlePrefix: rows[0].hasTitlePrefix },
        row18: { hasTitlePrefix: rows[16].hasTitlePrefix },
      },
      fallbackReason: error instanceof Error ? error.message : String(error),
    };
  }
}

function compareWithOracle(scripts, oracleRows) {
  let titleDiffs = 0;
  let bodyDiffs = 0;
  let orderDiffs = 0;
  let prefixDiffs = 0;
  for (let index = 0; index < 40; index += 1) {
    const actual = scripts[index];
    const expected = oracleRows[index];
    if (!actual || actual.title !== expected.title) titleDiffs += 1;
    if (!actual || actual.bodyText !== expected.bodyText) bodyDiffs += 1;
    if (!actual || actual.scriptNumber !== String(index + 1)) orderDiffs += 1;
    if (actual && expected) {
      const expectedCount = expected.bodyText.split(expected.title).length - 1;
      const actualCount = actual.bodyText.split(expected.title).length - 1;
      if (expectedCount !== actualCount) prefixDiffs += 1;
    }
  }
  return { comparedRows: 40, titleDiffs, bodyDiffs, orderDiffs, prefixDiffs,
    diffCount: titleDiffs + bodyDiffs + orderDiffs + prefixDiffs };
}

async function seedMixedBatch(projectId, batchId, provider) {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  try {
    db.pragma('foreign_keys=ON');
    db.prepare(`UPDATE final_edit_tts_providers SET baseUrl=?, apiKey=?, enabled=1
      WHERE id='vapi-qwen3-tts'`).run('https://127.0.0.1:1', 'fixture-local-key');
    const { runFfmpeg } = await import('../lib/ffmpeg.ts');
    const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
    const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
    const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
    const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } =
      await import('../lib/live-mixcut/formula/material-notes.ts');
    const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
    const specs = [
      { code: 'D1', platform: '抖音', summary: '抖音专属客厅场景展示', color: '0x335577', withAudio: false },
      { code: 'D2', platform: '抖音', summary: '抖音专属坐感展示', color: '0x557733', withAudio: false },
      { code: 'X1', platform: '小红书', summary: '小红书专属客厅场景展示', color: '0x775533', withAudio: false },
      { code: 'X2', platform: '小红书', summary: '小红书专属皮面细节展示', color: '0x336677', withAudio: false },
    ];
    const bindings = [];
    for (const spec of specs) {
      const file = path.join(root, `${spec.code}-acceptance.mp4`);
      await runFfmpeg(['-f', 'lavfi', '-i', `color=${spec.color}:s=96x96:r=25:d=4`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
      const assetId = await registerManagedCopy(db, projectId, { sourcePath: file });
      const binding = registerFormulaAssetBinding(db, projectId, batchId, {
        assetId,
        sourcePath: `素材/${spec.code}_展示_材质-验收_${spec.platform}_无人出镜.mp4`,
      });
      bindings.push({ ...spec, binding, assetId });
    }
    const notesBefore = readFormulaMaterialNotes(db, projectId, batchId);
    await organizeFormulaMaterialNotes(db, projectId, batchId, {
      expectedRevision: notesBefore.revision,
      bindingIds: bindings.map(item => item.binding.id),
    }, {
      id: provider.id, name: provider.name, model: provider.model,
      analyze: async ({ sourceName }) => {
        const spec = bindings.find(item => (sourceName || '').includes(item.code));
        assert(spec, `素材分析来源无法匹配：${sourceName}`);
        return {
          method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 4_000_000, summary: spec.summary,
          sellingPoints: [], semanticTags: ['验收'], qualityIssues: [], coverFrameTimesUs: [300_000],
          usableRanges: [{ startUs: 0, endUs: 4_000_000, qualityScore: 0.95 }],
          scenes: [{ startUs: 0, endUs: 4_000_000, description: spec.summary, labels: [], qualityScore: 0.95 }],
        };
      },
    });
    const collection = getFormulaCollection(db, projectId, batchId);
    assert(collection, '混合批次素材集合未创建');
    const insertRange = db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
      (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`);
    for (const item of bindings) {
      insertRange.run(randomUUID(), collection.id, item.assetId, item.binding.contentFingerprint,
        JSON.stringify({
          origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
          ranges: [{ id: randomUUID(), label: '验收有效片段', inUs: 0, outUs: 2_000_000, protected: null }],
        }), new Date().toISOString());
    }
  } finally {
    try { (await import('../lib/db.ts')).closeDb(); } catch { /* 未打开全局库 */ }
    db.close();
  }
}

function mixedLegacyWorkbook() {
  return workbookBuffer(workbook => {
    workbook.addWorksheet('旧六列').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      [10, '抖音', 2, 8, '【D1】【D2】', '旧稿抖音第一句\n旧稿抖音第二句'],
    ]);
  });
}

function mixedManuscriptWorkbook() {
  return workbookBuffer(workbook => {
    workbook.addWorksheet('混合新稿').addRows([
      ['标题', '文案', '钩子', '文案反馈', '生成口令'],
      ['混合手写稿一', '新稿第一句：客厅不大也能放下\n新稿第二句：皮面擦一擦就干净',
        '钩子独有标记T07', '反馈独有标记T07', '口令独有标记T07'],
      ['未选新稿T07', '未选稿第一句\n未选稿第二句',
        '钩子独有标记T07', '反馈独有标记T07', '口令独有标记T07'],
    ]);
  });
}

try {
  await startServer();
  const provider = await apiJson('/api/providers/script', {
    name: '验收可复现配镜模型', baseUrl: fixtureOrigin, apiKey: 'fixture-local-key',
    model: 'fixture-acceptance/1', maxTokens: 16384, supportsVision: true, enabled: true,
    executionScope: 'external',
  });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  page.on('pageerror', error => pageErrors.push(error.message));

  const batchA = await openNewProject('INTAKE07A', '样表导入与重开');
  const batchB = await openNewProject('INTAKE07B', '手动批量旧稿状态');
  const batchC = await openNewProject('INTAKE07C', '混合批次配镜');

  await stopServer();
  await seedMixedBatch(batchC.projectId, batchC.batchId, provider);
  await startServer();

  // A：真实样表（或不可访问时的同结构合成表）40 条 → 保存 → 手动追加 1 条 → 重启重开逐行核对。
  const sample = await loadAcceptanceSample();
  await enterScripts(batchA);
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  await uploadSample(sample.buffer, sample.fileName);
  await expect(page.getByTestId('script-intake-mapping-summary'))
    .toContainText(`工作表：${sample.oracle.sheet}`, { timeout: 20_000 });
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 40 条');
  await page.getByTestId('script-intake-mapping-summary').scrollIntoViewIfNeeded();
  screenshotPaths.samplePreview = `01-${sample.mode}-xlsx-preview.png`;
  await page.screenshot({ path: path.join(evidence, screenshotPaths.samplePreview), fullPage: false });
  await page.getByTestId('script-intake-confirm').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('script-review-list-count')).toContainText('40 条');
  await page.getByTestId('script-tab-prepare').click();
  await page.getByRole('button', { name: '＋ 手动添加脚本', exact: true }).click();
  const manualDialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await expect(manualDialog).toBeVisible();
  await manualDialog.getByTestId('manual-title').fill('验收手添01');
  await manualDialog.getByTestId('manual-body').fill('验收手添正文第一段\n\n验收手添正文第二段');
  await manualDialog.getByTestId('manual-script-submit').click();
  await expect(manualDialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const afterManual = await readReview(batchA);
  assert.equal(afterManual.scripts.length, 41);
  const beforeReopenCompare = compareWithOracle(afterManual.scripts, sample.oracle.rows);
  assert.equal(beforeReopenCompare.diffCount, 0, JSON.stringify(beforeReopenCompare));
  assert.equal(afterManual.scripts[40].title, '验收手添01');
  assert.equal(afterManual.scripts[40].bodyText, '验收手添正文第一段\n\n验收手添正文第二段');
  screenshotPaths.afterManual = '02-import-40-plus-manual.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.afterManual), fullPage: false });

  await stopServer();
  await startServer();
  await enterScripts(batchA, 'review');
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const reopened = await readReview(batchA);
  assert.equal(reopened.scripts.length, 41);
  const reopenedCompare = compareWithOracle(reopened.scripts, sample.oracle.rows);
  assert.equal(reopenedCompare.diffCount, 0, JSON.stringify(reopenedCompare));
  const row2 = reopened.scripts[0];
  const row18 = reopened.scripts[16];
  assert.equal(row2.bodyText.startsWith(row2.title), true, '第 2 行应保留标题前缀');
  assert.equal(row2.bodyText.split(row2.title).length - 1,
    sample.oracle.rows[0].bodyText.split(sample.oracle.rows[0].title).length - 1,
  '第 2 行标题前缀次数不得变化');
  assert.equal(row18.bodyText.startsWith(row18.title), false, '第 18 行正文不应有标题前缀');
  assert.equal(sample.oracle.row2.hasTitlePrefix, true);
  assert.equal(sample.oracle.row18.hasTitlePrefix, false);
  assert.equal(reopened.scripts[40].title, '验收手添01');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('验收手添01');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('验收手添正文第一段');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('');
  screenshotPaths.reopen = '03-reopen-diff0.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.reopen), fullPage: false });
  checks.push(`${sample.mode === 'real' ? '真实样表' : '合成回退'} 40 条导入、手动追加 1 条、重启重开逐行 0 差异`);

  // B：另建批次先手动批量（响应丢失后原请求重试）→ 再导表；检查取消、勾选、份数、改稿、搜索与刷新。
  await enterScripts(batchB);
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  const probeBytes = await workbookBuffer(workbook => {
    workbook.addWorksheet('取消探针页').addRows([['标题', '文案'], ['取消探针标题', '取消探针正文']]);
  });
  await uploadSample(probeBytes, '取消探针.xlsx');
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 1 条', { timeout: 15_000 });
  await page.getByTestId('script-intake-cancel').click();
  await expect(page.getByTestId('script-intake-mapping-summary')).toHaveCount(0);
  assert.equal((await readInputs(batchB)).revision, 0, '取消 Excel 预览不写批次');

  const manualOpen = page.getByRole('button', { name: '＋ 手动添加脚本', exact: true });
  await manualOpen.click();
  const dialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('manual-script-quantity').fill('3');
  await dialog.getByTestId('manual-script-apply').click();
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(3);
  const manualRows = [
    ['手批标题01', '手批正文01\n手批正文01第二段'],
    ['手批标题02', '手批正文02\n手批正文02第二段'],
    ['手批标题03', '手批正文03\n手批正文03第二段'],
  ];
  for (let index = 0; index < manualRows.length; index += 1) {
    await dialog.getByTestId('manual-title').fill(manualRows[index][0]);
    await dialog.getByTestId('manual-body').fill(manualRows[index][1]);
    if (index < manualRows.length - 1) await dialog.getByTestId('manual-script-next').click();
  }
  await expect(dialog.getByTestId('manual-script-summary')).toContainText('已填 3 / 3 条');
  const appendRequests = [];
  const appendRoute = async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    appendRequests.push(route.request().postDataJSON());
    if (appendRequests.length === 1) {
      const response = await route.fetch();
      assert.equal(response.ok(), true, '首次提交在服务端已成功落库');
      await route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ message: '模拟保存响应丢失' }) });
    } else {
      await route.continue();
    }
  };
  await page.route(/\/formula\/script-append\?/, appendRoute);
  await dialog.getByTestId('manual-script-submit').click();
  await expect(dialog.getByTestId('manual-submit-error')).toContainText('模拟保存响应丢失', { timeout: 15_000 });
  await expect(dialog.locator('[data-testid^="manual-draft-"]')).toHaveCount(3);
  assert.equal((await readInputs(batchB)).scripts.rows.length, 3, '失败响应后服务端只落库一整批');
  screenshotPaths.manualFailure = '04-manual-failure-retained.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.manualFailure), fullPage: false });
  await dialog.getByTestId('manual-script-submit').click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await page.unroute(/\/formula\/script-append\?/, appendRoute);
  assert.equal(appendRequests.length, 2);
  assert.equal(appendRequests[0].requestId, appendRequests[1].requestId);
  assert.equal(appendRequests[0].expectedRevision, appendRequests[1].expectedRevision);
  assert.equal((await readInputs(batchB)).scripts.rows.length, 3, '同请求重试不重复追加');

  await page.getByTestId('script-tab-prepare').click();
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  const appendBook = await workbookBuffer(workbook => {
    workbook.addWorksheet('后续追加页').addRows([
      ['发布标题', '正文'],
      ['Excel后加标题01', 'Excel正文01\n第二段'],
      ['Excel后加标题02', 'Excel正文02\n第二段'],
    ]);
  });
  await uploadSample(appendBook, '手动后追加.xlsx');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：后续追加页', { timeout: 15_000 });
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 2 条');
  await page.getByTestId('script-intake-confirm').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const afterExcel = await readReview(batchB);
  assert.equal(afterExcel.scripts.length, 5);
  assert.deepEqual(afterExcel.scripts.slice(0, 3).map(row => [row.title, row.bodyText]),
    manualRows.map(row => [row[0], row[1]]));
  assert.deepEqual(afterExcel.scripts.slice(3).map(row => row.title), ['Excel后加标题01', 'Excel后加标题02']);
  screenshotPaths.manualThenExcel = '05-manual-batch-then-excel.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.manualThenExcel), fullPage: false });

  await page.getByTestId('script-review-list-title-1').click();
  await page.getByLabel('修改脚本 1 独立标题', { exact: true }).fill('手批标题01改');
  await page.getByRole('button', { name: '保存标题', exact: true }).click();
  await expect(page.getByText(/标题已单独保存/)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '修改这条全文', exact: true }).click();
  await page.getByLabel('修改脚本 1 全文', { exact: true }).fill('手批正文01改稿第一段\n\n手批正文01改稿第二段');
  await page.getByRole('button', { name: '保存全文', exact: true }).click();
  await expect(page.getByText(/正文会在生成时按自动逐句配镜处理/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('script-review-title')).toHaveText('手批标题01改');
  await expect(page.getByTestId('script-review-fulltext')).toHaveText('手批正文01改稿第一段\n\n手批正文01改稿第二段');
  screenshotPaths.batchBEdited = '06-batchB-edited.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.batchBEdited), fullPage: false });

  const draftView = await readReview(batchB);
  assert(draftView.draft, '改稿应形成待确认修订');
  const originalIds = draftView.scripts.map(row => row.scriptId);
  await apiJson(`${formulaUrls(batchB).base}/script-rewrite${formulaUrls(batchB).query}`, {
    action: 'confirm', sessionId: draftView.draft.sessionId, expectedRevision: draftView.inputRevision,
    expectedDraftRevision: draftView.draft.draftRevision, excludedKeys: [],
  }, 'POST');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const refreshed = await readReview(batchB);
  assert.deepEqual(refreshed.scripts.map(row => row.scriptId), originalIds);
  assert.equal(refreshed.scripts.length, 5);
  assert.equal(refreshed.scripts[0].title, '手批标题01改');
  assert.equal(refreshed.scripts[0].bodyText, '手批正文01改稿第一段\n\n手批正文01改稿第二段');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('手批标题01改');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('手批正文01改稿第一段');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('手批正文03');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('手批正文03');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('');
  await page.getByTestId('script-review-check-2').uncheck();
  await page.getByTestId('script-review-check-4').uncheck();
  await page.getByTestId('script-review-check-5').uncheck();
  await page.getByLabel('脚本 1 份数', { exact: true }).fill('2');
  await page.getByLabel('脚本 3 份数', { exact: true }).fill('3');
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 2 条选择，共 5 份/)).toBeVisible({ timeout: 15_000 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('script-tabs')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const refreshedSelection = await readReview(batchB);
  assert.deepEqual(refreshedSelection.selection.items.map(item => item.copies).sort(), [2, 3]);
  await expect(page.getByTestId('script-review-check-1')).toBeChecked();
  await expect(page.getByTestId('script-review-check-2')).not.toBeChecked();
  await expect(page.getByTestId('script-review-check-3')).toBeChecked();
  await expect(page.getByLabel('脚本 1 份数', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('脚本 3 份数', { exact: true })).toHaveValue('3');
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('手批标题01改');
  await expect(page.getByTestId('script-review-list').locator('[data-script-key]')).toHaveCount(1);
  await expect(page.getByTestId('script-review-fulltext')).toContainText('手批正文01改稿第一段');
  screenshotPaths.batchBRefreshed = '07-batchB-refreshed-selection.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.batchBRefreshed), fullPage: false });
  await page.getByLabel('按标题或文案搜索', { exact: true }).fill('');
  checks.push('另建批次手动批量后导表、取消、响应丢失重试、勾选/份数、改稿、搜索与刷新');

  // C：混合批次（旧六列公式稿 + 两列新稿），走生成设置缺平台统一选择、真实生成请求与逐句配镜。
  await enterScripts(batchC);
  await page.getByRole('radio', { name: '导入脚本表', exact: true }).check();
  const legacyBytes = await mixedLegacyWorkbook();
  await page.getByLabel('选择脚本表', { exact: true }).setInputFiles(xlsxFile(legacyBytes, '旧稿抖音.xlsx'));
  await expect(page.getByText(/待确认：旧稿抖音\.xlsx/)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '确认导入 1 条', exact: true }).click();
  await expect(page.getByText('已保存 1 条脚本表资料，刷新或重新打开批次后仍可查看。', { exact: true }).filter({ visible: true }))
    .toBeVisible({ timeout: 15_000 });
  const afterLegacy = await readInputs(batchC);
  assert.equal(afterLegacy.scripts.rows.length, 1);
  assert.equal(afterLegacy.scripts.rows[0].platform, '抖音');
  assert.deepEqual(afterLegacy.scripts.rows[0].codes, ['D1', 'D2']);
  screenshotPaths.mixedLegacy = '08-mixed-legacy-import.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.mixedLegacy), fullPage: false });

  await uploadSample(await mixedManuscriptWorkbook(), '混合新稿.xlsx');
  await expect(page.getByTestId('script-intake-mapping-summary')).toContainText('工作表：混合新稿', { timeout: 15_000 });
  await expect(page.getByTestId('script-intake-counts')).toContainText('可导入 2 条');
  await page.getByTestId('script-intake-confirm').click();
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  const mixedInputs = await readInputs(batchC);
  assert.equal(mixedInputs.scripts.rows.length, 3);
  const legacyRow = mixedInputs.scripts.rows.find(row => row.scriptNumber === '10');
  const selectedNewRow = mixedInputs.scripts.rows.find(row => row.title === '混合手写稿一');
  const unselectedNewRow = mixedInputs.scripts.rows.find(row => row.title === '未选新稿T07');
  assert(legacyRow && selectedNewRow && unselectedNewRow);
  assert.equal(legacyRow.origin, 'formula_table');
  assert.equal(legacyRow.requiresLineMatching, false);
  assert.equal(selectedNewRow.origin, 'manuscript');
  assert.equal(selectedNewRow.requiresLineMatching, true);
  screenshotPaths.mixedManuscripts = '09-mixed-manuscripts-imported.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.mixedManuscripts), fullPage: false });

  await page.getByTestId(`script-review-check-${legacyRow.scriptNumber}`).check();
  await page.getByTestId(`script-review-check-${selectedNewRow.scriptNumber}`).check();
  await page.getByTestId(`script-review-check-${unselectedNewRow.scriptNumber}`).uncheck();
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 2 条选择，共 2 份/)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('script-review-to-settings').click();
  const platformSelect = page.getByTestId('settings-platform-select');
  await expect(platformSelect).toBeVisible({ timeout: 20_000 });
  await expect(platformSelect).toHaveValue('');
  const missingPlatformAlert = page.getByRole('alert').filter({ hasText: '所选脚本缺少平台，请在生成设置中统一选择平台后再生成。' });
  await expect(missingPlatformAlert).toBeVisible({ timeout: 15_000 });
  const generateButton = page.getByRole('button', { name: '生成', exact: true });
  await expect(generateButton).toBeDisabled();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('当前勾选 2 条', { timeout: 15_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('有缺口 1 条');
  await page.getByText('查看所选脚本与份数', { exact: true }).click();
  const selectedTable = page.locator('details').filter({ hasText: '查看所选脚本与份数' });
  await expect(selectedTable).toContainText('抖音');
  await expect(selectedTable).toContainText('待选择');
  screenshotPaths.mixedPlatformMissing = '10-mixed-platform-missing.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.mixedPlatformMissing), fullPage: false });
  const beforeSelection = await readReview(batchC);
  const newBefore = beforeSelection.scripts.find(row => row.title === '混合手写稿一');
  assert.equal(newBefore.platform || '', '', '新稿保存时仍缺平台');

  await platformSelect.selectOption('小红书');
  await expect(missingPlatformAlert).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 2 条', { timeout: 15_000 });
  await expect(page.getByTestId('settings-readiness-summary')).not.toContainText('有缺口');
  await page.getByLabel('公式配音供应商', { exact: true }).selectOption('vapi-qwen3-tts');
  await expect(page.getByLabel('公式配音音色', { exact: true })).toBeVisible();
  await expect(page.getByTestId('settings-global-issues')).toHaveCount(0, { timeout: 15_000 });
  await expect(generateButton).toBeEnabled({ timeout: 15_000 });
  await expect(selectedTable).toContainText('小红书（统一）');
  await expect(selectedTable).toContainText('抖音');
  screenshotPaths.mixedPlatformSelected = '11-mixed-platform-selected.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.mixedPlatformSelected), fullPage: false });

  const generationResponsePromise = page.waitForResponse(response =>
    response.url().includes('/formula/generation?') && response.request().method() === 'POST');
  await generateButton.click();
  const generationResponse = await generationResponsePromise;
  const generationBody = await generationResponse.json();
  assert.equal(generationResponse.status(), 200, JSON.stringify(generationBody));
  assert.equal(generationBody.outputCount, 2);
  const requestId = generationBody.requestId;
  await expect(page.getByText('已开始制作。可在进度中查看明细，成片就绪后可进入审片。', { exact: true }))
    .toBeVisible({ timeout: 20_000 });
  screenshotPaths.mixedGeneration = '12-mixed-generation-started.png';
  await page.screenshot({ path: path.join(evidence, screenshotPaths.mixedGeneration), fullPage: false });

  const dbFile = path.join(root, 'data', 'workbench.db');
  const matchedState = await poll(() => {
    const db = new Database(dbFile);
    try {
      const requestRow = db.prepare('SELECT id,inputJson FROM live_mixcut_formula_generation_requests WHERE id=?').get(requestId);
      if (!requestRow) return null;
      const outputs = db.prepare(`SELECT o.planId,o.scriptKey,o.scriptNumber,o.copyIndex,o.slotsJson
        FROM live_mixcut_formula_generation_outputs o JOIN live_mixcut_output_plans p ON p.id=o.planId
        WHERE o.requestId=? ORDER BY p.seq`).all(requestId);
      const matches = db.prepare(`SELECT planId,matchesJson,modelIdentityJson
        FROM live_mixcut_formula_line_matches WHERE requestId=?`).all(requestId);
      const stages = db.prepare(`SELECT s.planId, r.resultJson FROM live_mixcut_formula_stages s
        LEFT JOIN live_mixcut_stage_results r ON r.stageId=s.id
        WHERE s.requestId=? AND s.kind='select'`).all(requestId);
      const selections = stages.filter(row => row.resultJson)
        .map(row => ({ planId: row.planId, status: JSON.parse(row.resultJson).status }));
      if (outputs.length < 2 || matches.length < 2 || selections.length < 2) return null;
      return { requestRow, outputs, matches, selections };
    } finally {
      db.close();
    }
  }, '混合批次后台逐句配镜与选片结果', 60_000);

  const frozenInput = JSON.parse(matchedState.requestRow.inputJson);
  assert.equal(frozenInput.settings.settings.platform, '小红书');
  assert.equal(frozenInput.scripts.length, 2);
  const frozenOld = frozenInput.scripts.find(row => row.key === legacyRow.key);
  const frozenNew = frozenInput.scripts.find(row => row.key === selectedNewRow.key);
  assert(frozenOld && frozenNew);
  assert.equal(frozenOld.platform, '抖音');
  assert.equal(frozenOld.requiresLineMatching, false);
  assert.equal(frozenNew.platform, '小红书');
  assert.equal(frozenNew.requiresLineMatching, true);
  assert.equal(JSON.stringify(frozenInput.scripts).includes('未选新稿T07'), false);
  assert.equal(JSON.stringify(frozenInput.scripts).includes('旧稿抖音第一句'), true);
  const oldOutput = matchedState.outputs.find(row => row.scriptKey === legacyRow.key);
  const newOutput = matchedState.outputs.find(row => row.scriptKey === selectedNewRow.key);
  assert(oldOutput && newOutput);
  const oldMatch = matchedState.matches.find(row => row.planId === oldOutput.planId);
  const newMatch = matchedState.matches.find(row => row.planId === newOutput.planId);
  assert(oldMatch && newMatch);
  const oldDocument = JSON.parse(oldMatch.matchesJson);
  const newDocument = JSON.parse(newMatch.matchesJson);
  assert.deepEqual(oldDocument.lines.map(line => line.code), ['D1', 'D2']);
  assert.equal(oldMatch.modelIdentityJson, null, '旧公式稿不进入逐句配镜模型');
  assert.deepEqual(newDocument.lines.map(line => line.code), ['X1', 'X2']);
  assert.deepEqual(newDocument.lines.map(line => line.status), ['matched', 'matched']);
  const newModel = JSON.parse(newMatch.modelIdentityJson);
  assert.equal(newModel.id, provider.id);
  assert.equal(newModel.model, provider.model);
  const selectionByPlan = new Map(matchedState.selections.map(item => [item.planId, item.status]));
  assert.equal(selectionByPlan.get(oldOutput.planId), 'selected');
  assert.equal(selectionByPlan.get(newOutput.planId), 'selected');
  const lineCalls = fixtureCalls.filter(call => call.kind === 'formula_line_matching');
  assert.equal(lineCalls.length, 1, '只有勾选的两字段新稿调用逐句配镜模型');
  const prompt = lineCalls[0].prompt;
  assert.equal(prompt.script.platform, '小红书');
  assert.deepEqual(prompt.script.lines.map(line => line.text),
    ['新稿第一句：客厅不大也能放下', '新稿第二句：皮面擦一擦就干净']);
  assert.deepEqual(prompt.materials.map(item => item.code).sort(), ['X1', 'X2']);
  assert.equal(JSON.stringify(prompt).includes('混合手写稿一'), false, '独立标题不得进入配镜提示');
  assert.equal(JSON.stringify(prompt).includes('未选新稿T07'), false, '未选稿不参与配镜');
  assert.equal(JSON.stringify(prompt).includes('旧稿抖音第一句'), false, '旧公式稿不进入逐句配镜');
  for (const marker of ['钩子独有标记T07', '反馈独有标记T07', '口令独有标记T07']) {
    assert.equal(JSON.stringify(prompt).includes(marker), false, `${marker}不得进入配镜提示`);
  }
  assert.deepEqual(fixtureErrors, []);
  checks.push('混合批次旧公式保留 D1/D2，新稿统一平台小红书进入逐句配镜得 X1/X2，未选稿与干扰列不入请求');

  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    environment: { platform: process.platform, release: os.release(), node: process.version },
    sample: {
      mode: sample.mode, status: sample.status, accessible: sample.mode === 'real',
      fileName: sample.mode === 'real' ? sample.fileName : sample.fileName, fallbackReason: sample.fallbackReason,
      rowCount: sample.oracle.rowCount, titlePrefixCount: sample.oracle.titlePrefixCount,
      row2HasTitlePrefix: sample.oracle.row2.hasTitlePrefix, row18HasTitlePrefix: sample.oracle.row18.hasTitlePrefix,
      beforeReopen: beforeReopenCompare, afterReopen: reopenedCompare,
      row2PrefixOccurrences: row2.bodyText.split(row2.title).length - 1,
      row18StartsWithTitle: row18.bodyText.startsWith(row18.title),
    },
    batches: { sample: batchA, manualThenExcel: batchB, mixed: batchC },
    ui: {
      counts: { afterExcel: 40, afterManual: 41, manualBatch: 3, manualThenExcel: 5, mixed: 3 },
      manualRetry: { requests: appendRequests.length,
        sameRequestId: appendRequests[0]?.requestId === appendRequests[1]?.requestId },
      batchB: { editedTitlePreserved: refreshed.scripts[0].title === '手批标题01改',
        selectionItems: refreshedSelection.selection.items },
      mixedPlatform: { before: 'missing', selected: '小红书', oldFormulaPlatform: '抖音' },
    },
    mixedGeneration: {
      requestId, outputCount: generationBody.outputCount,
      frozenPlatforms: { batch: frozenInput.settings.settings.platform,
        legacy: frozenOld.platform, manuscript: frozenNew.platform },
      oldFormula: { codes: oldDocument.lines.map(line => line.code),
        modelIdentity: oldMatch.modelIdentityJson ? JSON.parse(oldMatch.modelIdentityJson) : null,
        selection: selectionByPlan.get(oldOutput.planId) },
      manuscript: { codes: newDocument.lines.map(line => line.code),
        statuses: newDocument.lines.map(line => line.status), modelIdentity: newModel,
        selection: selectionByPlan.get(newOutput.planId) },
      lineMatchingModelCalls: lineCalls.length,
      modelPrompt: { platform: prompt.script.platform, lineCount: prompt.script.lines.length,
        materialCodes: prompt.materials.map(item => item.code).sort() },
    },
    checks, screenshotPaths, fixtureErrors, pageErrors,
    evidenceDir: evidence,
  }, null, 2));
  console.log(`PASS script intake acceptance UI: ${checks.length} 组全链路验收通过 (${sample.mode} sample)`);
  for (const check of checks) console.log(`- ${check}`);
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopServer();
  fixtureServer.closeAllConnections();
  await new Promise(resolve => fixtureServer.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 留给系统清理 */ }
}
