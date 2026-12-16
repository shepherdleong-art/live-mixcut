// 素材分析反馈的最小生产验收：一条成功、一条由本机假模型返回 HTTP 451。
// 不读取正式任务，不调用真实供应商。
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import ffmpeg from 'ffmpeg-static';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-analysis-feedback-'));
const evidence = path.resolve(process.env.CREATIVE_STUDIO_TEST_EVIDENCE_ROOT ?? 'outputs/verification/analysis-feedback');
fs.mkdirSync(evidence, { recursive: true });
const successName = 'G1_展示_无人出镜.mp4';
const failedName = 'G13_道具演示_无人出镜.mp4';
let releaseFailure;
const failureGate = new Promise(resolve => { releaseFailure = resolve; });
let failureRequestCount = 0;
let failureStarted = false;
let allowRecovery = false;
const calls = [];
const fixtureErrors = [];
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = content.find(part => part.type === 'text').text;
    const sourceName = text.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
    const total = Number(text.match(/给出 (\d+) 张图/)?.[1]);
    assert(total > 0);
    calls.push({ sourceName });
    if (sourceName === failedName && !allowRecovery) {
      failureStarted = true;
      failureRequestCount += 1;
      if (failureRequestCount === 1) await failureGate;
      response.writeHead(451, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: '上游内容审核拒绝' } }));
      return;
    }
    const answer = {
      summary: '合成产品展示', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrames: [], folders: [],
      action: { description: '产品展示', kind: 'continuous', startFrame: 1, endFrame: total },
      speech: { onCamera: 'no', reason: '无人出镜' },
      effectiveRange: { continuous: true,
        start: { frame: 1, certainty: 'clear', reason: '首帧已开始展示' },
        end: { frame: total, certainty: 'clear', reason: '末帧仍在展示' } },
    };
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed && !response.writableEnded) response.writeHead(500).end('fixture contract failed');
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';
let bridge;

async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function seedWriteRequirements(projectId) {
  const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  try {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES ('test-library',?,1,'test','{}','ready',?,?)`).run(projectId,
      JSON.stringify({ pages: [{ category: '沙发', subCategory: '真皮沙发', productName: '测试沙发' }] }), now);
    db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES ('test-point','test-library',0,'宽坐面','坐面宽 97 厘米','坐面宽 97 厘米','详情页原文','[]',1,?)`).run(now);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('沙发');
    sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
    sheet.addRow(['J1', '沙发', '真皮沙发', '居家展示', '这张沙发好坐吗', '你家客厅多大？这张沙发的坐面很宽。来店里坐坐。',
      '钩子>卖点>结尾', '先问再给理由', 'test-template']);
    const imported = await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '模板.xlsx' });
    assert.equal(imported.counts.usable, 1);
  } finally {
    db.close();
  }
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const owned = server;
  const exited = new Promise(resolve => owned.once('exit', resolve));
  owned.kill('SIGTERM');
  const timer = setTimeout(() => owned.kill('SIGKILL'), 15_000);
  await exited;
  clearTimeout(timer);
  assert(owned.exitCode === 0 || (process.platform === 'win32' && owned.signalCode === 'SIGTERM'));
}

try {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_VOLC_ASR_API_KEY: '', CREATIVE_STUDIO_VOLC_ASR_URL: '',
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  await expect.poll(async () => { try { return (await fetch(origin)).ok; } catch { return false; } },
    { timeout: 60_000 }).toBe(true);
  const provider = await json('/api/providers/script', {
    name: '分析反馈假模型', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-vision', supportsVision: true,
  });
  const { project } = await json('/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'ANALYSISFEEDBACK', editorName: '技术验收',
  });
  await seedWriteRequirements(project.id);
  const notesUrl = `/api/live-mixcut/batches/${project.batchId}/formula/material-notes?projectId=${project.id}`;
  const notes = () => json(notesUrl, undefined, 'GET');
  const videos = [];
  for (const [name, color] of [[successName, 'navy'], [failedName, 'orange']]) {
    const file = path.join(root, name);
    const generated = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=0.6`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(generated.status, 0, generated.stderr);
    videos.push(file);
  }

  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(`${origin}/live-mixcut/${project.id}`, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const importTools = page.locator('details').filter({ has: page.locator('summary', { hasText: '导入与分析 ·' }) }).first();
  const openImportTools = async () => {
    if (!await importTools.evaluate(details => details.open)) await importTools.locator('summary').first().click();
    await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeVisible();
  };
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(videos);
  await expect.poll(async () => (await notes()).items.length, { timeout: 20_000 }).toBe(2);
  // 给成功素材设定有效片段，隔离本用例的画面 451 与 Luna 边界服务。
  const rangesUrl = `/api/live-mixcut/batches/${project.batchId}/formula/ranges?projectId=${project.id}`;
  const ranges = await json(rangesUrl, undefined, 'GET');
  const successAsset = ranges.items.find(item => item.names.includes(successName));
  assert(successAsset);
  // 原路径登记延迟探测媒体。先在线打开原片，取得保存片段需要的可信时长。
  const media = await fetch(`${origin}/api/live-mixcut/assets/${successAsset.assetId}/preview?projectId=${project.id}&original=1`);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('x-preview-source'), 'original');
  await media.arrayBuffer();
  await json(rangesUrl, { assetId: successAsset.assetId, contentFingerprint: successAsset.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: 0, confirmed: true,
    ranges: [{ inUs: 0, outUs: 560_000 }] }, 'PUT');
  await page.reload({ waitUntil: 'networkidle' });
  await openImportTools();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const statusMenu = page.getByTestId('material-menu-status');
  const libraryMenu = page.getByTestId('material-menu-library');
  const statusPage = page.getByTestId('material-readiness');
  const statusRun = statusPage.getByTestId('material-readiness-last-run');
  const statusProgress = statusPage.getByTestId('material-readiness-analysis-progress');
  const analyze = statusPage.getByRole('button', { name: /补分析/ });
  const cancelAnalysis = statusPage.getByRole('button', { name: '停止本次分析', exact: true });
  await statusMenu.click();
  await expect(analyze).toHaveText('补分析待处理（1 段）');
  await expect(analyze).toBeEnabled();
  await page.screenshot({ path: path.join(evidence, 'status-analysis-action.png') });
  await libraryMenu.click();
  await openImportTools();
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await statusMenu.click();
  await expect(statusProgress).toBeVisible();
  await expect(cancelAnalysis).toBeEnabled();
  await expect.poll(async () => (await notes()).items.find(item => item.sourceName === successName)?.analysis?.id ?? null,
    { timeout: 20_000 }).not.toBeNull();
  await expect.poll(() => failureStarted, { timeout: 20_000 }).toBe(true);
  const reviewProgress = statusProgress.getByRole('progressbar', { name: '有效片段复核' });
  await expect(statusProgress).toContainText('本次范围 2 段');
  await expect(reviewProgress).toHaveJSProperty('value', 1);
  await expect(reviewProgress).toHaveJSProperty('max', 1);
  await statusProgress.getByText('各阶段进度').click();
  await expect(statusProgress.getByText('画面分析', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, 'status-analysis-running.png') });

  await libraryMenu.click();
  await openImportTools();
  const overall = page.getByTestId('material-analysis-overall');
  await expect(overall).toBeVisible();
  await expect(overall).toContainText('1 / 2');
  await expect(overall).toContainText('已完成 1 · 失败 0 · 进行中/待完成 1');
  await expect(overall.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
  await expect(overall.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '2');
  await importTools.locator('summary').first().click();
  await expect(importTools.locator('summary').first()).toContainText('1/2');
  await expect(page.getByRole('button', { name: `查看素材 ${successName}`, exact: true }).getByTestId('material-analysis-status'))
    .toHaveText('画面分析完成');
  await expect(page.getByRole('button', { name: `查看素材 ${failedName}`, exact: true }).getByTestId('material-analysis-status'))
    .toHaveText('画面分析未完成');

  await statusMenu.click();
  await expect(statusProgress).toContainText('本次范围 2 段');
  await expect(reviewProgress).toHaveJSProperty('value', 1);

  // 资料可能已从缓存全部回填，进度仍应显示有效片段复核的实际处理量。
  const progressUrl = url => url.pathname.endsWith('/formula/material-notes') && url.searchParams.get('progress') === '1';
  await page.route(progressUrl, async route => {
    const response = await route.fetch();
    const snapshot = await response.json();
    if (snapshot.run?.state === 'running') {
      snapshot.run.succeeded = snapshot.run.total;
      snapshot.run.progress.review = { total: 2, done: 1, failed: 0 };
    }
    await route.fulfill({ response, json: snapshot });
  });
  await expect(reviewProgress).toHaveJSProperty('value', 1);
  await expect(reviewProgress).toHaveJSProperty('max', 2);
  await page.unroute(progressUrl);

  await cancelAnalysis.click();
  await expect.poll(async () => (await notes()).run.state).toBe('cancelled');
  await expect(statusRun).toContainText('已停止');
  await expect(statusProgress).toBeHidden();
  releaseFailure();

  const retryItems = (await notes()).items;
  const failedRetryItem = retryItems.find(item => item.sourceName === failedName);
  assert(failedRetryItem);
  await expect(statusPage.getByTestId('material-readiness-count-ready')).toContainText('1');
  // Even when browsing the full list, the status page action targets only pending material.
  await statusPage.getByTestId('material-readiness-count-all').click();
  await expect(analyze).toHaveText('补分析待处理（1 段）');
  const retryRequest = page.waitForRequest(request =>
    request.method() === 'POST' && request.url().endsWith(`/formula/material-notes?projectId=${project.id}`));
  await analyze.click();
  assert.deepEqual((await retryRequest).postDataJSON().bindingIds, [failedRetryItem.bindingId],
    '素材状态补分析只提交待处理素材');
  await expect.poll(async () => (await notes()).run.state, { timeout: 30_000 }).toBe('failed');
  await expect(statusRun).toContainText('本次范围 1 段');
  await expect(statusRun).toContainText('未完成');
  await expect(statusRun).toContainText(/失败素材\s*1/);
  await libraryMenu.click();
  await openImportTools();
  await expect(overall).toContainText('已完成 0 · 失败 1 · 待完成 0');
  await expect(overall).toContainText('HTTP 451');
  const runDetails = page.locator('details').filter({ has: page.locator('summary', { hasText: '本次分析结果' }) }).last();
  if (!await runDetails.evaluate(details => details.open)) await runDetails.locator('summary').first().click();
  await expect(runDetails).toContainText(failedName);
  await expect(runDetails).toContainText('HTTP 451');
  await page.screenshot({ path: path.join(evidence, 'failed-visible.png'), fullPage: true });
  const failedCard = page.getByRole('button', { name: `查看素材 ${failedName}`, exact: true });
  const failedStatus = failedCard.getByTestId('material-analysis-status');
  await expect(failedStatus).toHaveText('画面分析失败');
  const failedBinding = (await notes()).items.find(item => item.sourceName === failedName);
  assert(failedBinding);
  const requestsBeforeDisable = calls.length;
  const writeUrl = `/api/live-mixcut/viral/write-runs?projectId=${project.id}&batchId=${project.batchId}`;
  const openWrite = async () => {
    await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
    await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  };
  const writeButton = page.getByRole('button', { name: '生成脚本', exact: true });
  const writeBlocked = page.getByRole('status').filter({ hasText: '还不能写脚本' });

  const failedResult = overall.getByRole('listitem').filter({ hasText: failedName });
  await expect(failedResult).toContainText('HTTP 451');
  await failedResult.getByRole('button', { name: '标为废片', exact: true }).click();
  await expect(failedStatus).toHaveText('本批次已停用');
  const disabledNotes = await notes();
  assert(!disabledNotes.defaultSelection.includes(failedBinding.bindingId));
  assert(disabledNotes.run.errors.some(error => error.bindingId === failedBinding.bindingId && error.message.includes('451')));
  await statusMenu.click();
  await expect(analyze).toHaveText('补分析待处理（0 段）');
  await expect(analyze).toBeDisabled();
  await openWrite();
  await expect(writeButton).toBeEnabled();

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(failedStatus).toHaveText('本批次已停用');
  await failedCard.click();
  await page.getByTestId('material-preview-panel').getByRole('button', { name: '恢复使用', exact: true }).click();
  await expect(failedStatus).toHaveText('画面分析失败');
  assert((await notes()).defaultSelection.includes(failedBinding.bindingId));

  await openWrite();
  await expect(writeBlocked).toContainText('G13');
  await expect(writeBlocked).toContainText(failedName);
  const comparisonGap = page.getByText(/^还差 1 段素材没分析完/);
  await expect(comparisonGap).toBeVisible();
  await writeBlocked.screenshot({ path: path.join(evidence, 'write-gap-identified.png') });
  await expect(writeButton).toBeDisabled();
  await writeBlocked.getByRole('button', { name: '标为废片', exact: true }).click();
  await expect(writeButton).toBeEnabled();
  await expect(writeBlocked).toHaveCount(0);
  await expect(comparisonGap).toHaveCount(0);
  const writer = await json(writeUrl, undefined, 'GET');
  assert.equal(writer.readiness.materialCount, 1);
  assert.equal(writer.readiness.ok, true);
  assert.equal(calls.length, requestsBeforeDisable, '停用和恢复不调用模型');
  assert(fs.existsSync(videos[1]), '停用后保留原片');

  // 恢复后人工选段、分类并刷新，画面分析失败不能从待处理消失。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await libraryMenu.click();
  await failedCard.click();
  const preview = page.getByTestId('material-preview-panel');
  await preview.getByRole('button', { name: '恢复使用', exact: true }).click();
  await expect(preview.getByRole('button', { name: '重新分析', exact: true })).toBeEnabled();
  await preview.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  const failedNote = async () => (await notes()).items.find(item => item.bindingId === failedBinding.bindingId);
  await expect.poll(async () => (await failedNote()).folders).toContain('atmosphere_ending');
  const before = await json(rangesUrl, undefined, 'GET');
  const asset = before.items.find(item => item.names.includes(failedName));
  await json(rangesUrl, { assetId: asset.assetId, contentFingerprint: asset.contentFingerprint,
    expectedInputRevision: before.inputRevision, expectedRangeRevision: 0, confirmed: true,
    ranges: [{ inUs: 0, outUs: 560_000 }] }, 'PUT');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await statusMenu.click();
  await statusPage.getByTestId('material-readiness-count-pending').click();
  const pendingCard = statusPage.getByTestId('material-readiness-item').filter({ hasText: failedName });
  await expect(pendingCard).toContainText('画面分析失败');
  await expect(pendingCard).toContainText('人工片段已保存');
  await expect(pendingCard).toContainText('HTTP 451');
  await expect(pendingCard.getByRole('button', { name: '使用全片' })).toHaveCount(0);
  await pendingCard.screenshot({ path: path.join(evidence, 'failed-manual-range.png') });
  await pendingCard.getByRole('button', { name: '调整片段', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '片段／说明与资料修正' })).toBeVisible();
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();

  allowRecovery = true;
  const singleRetry = page.waitForRequest(request =>
    request.method() === 'POST' && request.url().endsWith(`/formula/material-notes?projectId=${project.id}`));
  await pendingCard.getByRole('button', { name: '重新分析', exact: true }).click();
  assert.deepEqual((await singleRetry).postDataJSON().bindingIds, [failedBinding.bindingId]);
  await expect.poll(async () => (await failedNote()).analysis?.id, { timeout: 30_000 }).toBeTruthy();
  await expect(statusPage.getByTestId('material-readiness-count-pending')).toHaveText('待处理 0');
  await expect(pendingCard).toHaveCount(0);
  assert.equal(calls.length, requestsBeforeDisable + 1);
  assert.equal(calls.at(-1).sourceName, failedName);
  assert.deepEqual((await failedNote()).folders, ['atmosphere_ending']);
  const after = await json(rangesUrl, undefined, 'GET');
  assert.equal(after.items.find(item => item.assetId === asset.assetId).saved.ranges[0].outUs, 560_000);
  await openWrite();
  await expect(writeButton).toBeEnabled();
  assert.equal((await json(writeUrl, undefined, 'GET')).readiness.materialCount, 2);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  const finalNotes = await notes();
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    running: { completed: 1, failed: 0, pending: 1 },
    finished: { state: finalNotes.run.state, completed: finalNotes.run.succeeded, errors: finalNotes.run.errors.length },
    successCard: '画面分析完成', failedCard: '画面分析失败', calls: calls.map(call => call.sourceName),
    pageErrors, fixtureErrors,
  }, null, 2));
  console.log('PASS production material feedback: HTTP 451, disable from analysis and script setup, reload, restore, and write readiness');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  releaseFailure();
  if (browser) await browser.close();
  bridge?.cleanup();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
