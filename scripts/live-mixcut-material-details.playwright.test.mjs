// 生产构建 + 临时数据根 + 真实 SQLite/媒体；交互只走公开页面和 API。
// 版本化边界事实只写入隔离库作为持久化回读夹具；失败和跨窗口竞争仍在公开 PATCH 边界注入。
import { skipFirstPreviewProxyPrompt, closeSavedMaterialDetails } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { CURRENT_LUNA_FINAL_METHOD } from '../lib/media-core/luna-boundary/final-method.ts';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-details-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_DETAILS_EVIDENCE || 'outputs/verification/09-material-details');
fs.mkdirSync(evidence, { recursive: true });
for (const name of fs.readdirSync(evidence)) {
  if (name.endsWith('.png') || name === 'failure.txt' || name === 'result.json') fs.rmSync(path.join(evidence, name), { force: true });
}
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';
let materialNotesPosts = 0;
let bridge;
const fixtureModel = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const total = content.filter(part => part.type === 'image_url').length;
    const range = { kind: 'entire', startFrame: 1, endFrame: total,
      startEvidence: ['正式展示'], endEvidence: ['持续展示'], startReason: '', endReason: '', reason: '', audioUsed: false };
    const answer = { ...range, effectiveRange: range, summary: 'AI 判为全片的持续运镜', sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrames: [], folders: [], speech: { onCamera: 'no', reason: '画面镜头' },
      action: { description: '持续运镜', kind: 'continuous', seen: true, startFrame: 1, endFrame: total, doneFrame: null } };
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch { response.writeHead(500).end('local fixture failed'); }
});

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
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
    if (server.exitCode !== null) throw new Error(`production server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`production server startup timed out: ${logs}`);
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const owned = server;
  owned.kill('SIGTERM');
  await new Promise(resolve => {
    const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15_000);
    owned.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  assert(owned.exitCode === 0 || (process.platform === 'win32' && owned.signalCode === 'SIGTERM'));
  server = null;
}

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function seedLunaBoundary({ projectId, collectionId, assetId, bindingId, contentFingerprint,
  inputFingerprint, durationUs }) {
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  const finalRangeUs = { startUs: 1_000_000, endUs: 1_940_000 };
  const reviewedRangeUs = { startUs: 0, endUs: 2_940_000 };
  const renderRangeUs = { startUs: 1_000_000, endUs: 1_920_000 };
  const facts = {
    method: 'luna-boundary-facts/1',
    status: 'complete',
    route: 'non_speech_visual_inset',
    durationUs,
    coarseLocation: {
      status: 'complete', method: 'luna-coarse/1', rangeUs: reviewedRangeUs,
      reference: { kind: 'coarse_location', method: 'luna-coarse/1', cacheKey: 'ui-coarse' },
      message: null,
    },
    startReview: {
      status: 'complete', method: 'luna-edge-review/1', windowUs: { startUs: 0, endUs: 1_500_000 },
      endpointUs: 0,
      reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: 'ui-start' },
      message: null,
    },
    endReview: {
      status: 'complete', method: 'luna-edge-review/1', windowUs: { startUs: 1_440_000, endUs: durationUs },
      endpointUs: 2_940_000,
      reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: 'ui-end' },
      message: null,
    },
    reviewedRangeUs,
    asr: { status: 'not_applicable', reference: null, wordRangeUs: null, cleaned: null, message: null },
    commands: { start: null, end: null },
    edges: {
      start: {
        source: 'visual_review_inset', status: 'resolved', basisUs: 0, offsetUs: 1_000_000,
        finalUs: 1_000_000,
        reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: 'ui-start' },
        reason: '按画面复核入点向内保留一秒',
      },
      end: {
        source: 'visual_review_inset', status: 'resolved', basisUs: 2_940_000,
        offsetUs: -1_000_000, finalUs: 1_940_000,
        reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: 'ui-end' },
        reason: '按画面复核出点向内保留一秒',
      },
    },
    finalRangeUs,
    renderRangeUs,
    audio: {
      status: 'failed', checked: false, reference: null,
      message: '声音检查失败；视觉边界成功仍可保留并重试',
    },
    pendingReasons: [],
    warnings: [],
    failure: null,
    cacheIdentity: {
      method: CURRENT_LUNA_FINAL_METHOD,
      projectTaskScope: `project:${projectId}`,
      contentFingerprint,
      videoStream: { startUs: 0, endUs: durationUs, durationUs, frameRate: 25, variableFrameRate: false },
      provider: { id: 'luna', model: 'gpt-5-6-luna-standard', executionScope: 'hosted' },
      methods: {
        coarse: 'luna-coarse/1', startReview: 'luna-edge-review/1', endReview: 'luna-edge-review/1',
        prompt: 'luna-boundary-prompt/1', sampling: 'boundary-sampling/1',
        motion: 'boundary-motion/1', parser: 'boundary-parser/1', asr: null,
      },
    },
    bindingInputs: {
      method: 'automatic-boundary-inputs/1', speechType: 'non_speech',
      speechTypeSource: 'manual', plannedLine: null, asrCleaningMethod: null,
      manualRangeRevision: null,
    },
  };
  try {
    const analysis = db.prepare(`SELECT id,analysisJson FROM live_mixcut_formula_material_analysis
      WHERE projectId=? AND contentFingerprint=?`).get(projectId, contentFingerprint);
    assert(analysis, 'analysis fixture must exist');
    const parsed = JSON.parse(analysis.analysisJson);
    delete parsed.boundary;
    parsed.durationUs = durationUs;
    parsed.usableRanges = [{ startUs: 0, endUs: durationUs, qualityScore: 1 }];
    db.prepare(`UPDATE live_mixcut_formula_material_analysis
      SET durationUs=?,analysisJson=?,analyzedAt=? WHERE id=?`)
      .run(durationUs, JSON.stringify(parsed), new Date().toISOString(), analysis.id);
    db.prepare('DELETE FROM live_mixcut_formula_asset_ranges WHERE collectionId=? AND assetId=?')
      .run(collectionId, assetId);
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1,updatedAt=? WHERE id=?')
      .run(new Date().toISOString(), collectionId);
    db.prepare(`INSERT INTO live_mixcut_formula_luna_binding_decisions
      (id,collectionId,bindingId,contentFingerprint,inputFingerprint,revision,decisionKey,factsJson,analysisId,createdAt)
      VALUES (?,?,?,?,?,1,?,?,?,?)`)
      .run(randomUUID(), collectionId, bindingId, contentFingerprint, inputFingerprint,
        'material-details-ui-luna', JSON.stringify(facts), analysis.id, new Date().toISOString());
  } finally {
    db.close();
  }
}

const ffmpeg = (await import('ffmpeg-static')).default;
const filename = 'G1_钩子_悬念_抖快.mp4';
const videoPath = path.join(root, filename);
const generated = spawnSync(ffmpeg, ['-y',
  '-f', 'lavfi', '-i', 'testsrc2=s=160x284:r=25:d=3',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', videoPath,
], { encoding: 'utf8', timeout: 20_000 });
assert.equal(generated.status, 0, generated.stderr);

try {
  await start();
  browser = await chromium.launch({
    headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/formula/material-notes')) {
      materialNotesPosts += 1;
    }
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('DETAILS09');
  await page.getByTestId('new-live-mixcut-editor').fill('片段说明验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const notes = () => api(`${base}/material-notes?${q}`, undefined, 'GET');
  const item = async () => (await view()).items.find(candidate =>
    candidate.sources.some(source => source.sourceName === filename));

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles([videoPath]);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(1);
  const current = await item();
  assert(current);
  const bindingId = current.sources[0].bindingId;
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  const preview = page.getByTestId('material-preview');
  await expect(preview).toBeVisible();
  await expect(page.getByTestId('material-effective-range')).toContainText('尚无有效片段');
  await expect(page.getByTestId('material-boundary-status')).toContainText('尚无画面分析');
  await expect(page.getByTestId('material-boundary-pending-reasons')).toContainText('画面分析尚未完成');

  // 时间码只读；入点和出点通过拖动把手、方向键和「当前画面作为…」调整。
  await page.getByTestId('material-details-open').click();
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(dialog).toBeVisible();
  const startCode = page.getByTestId('material-range-start-timecode');
  const endCode = page.getByTestId('material-range-end-timecode');

  // 真实视频拖动：入/出点更新输入和当前画面；未保存时数据库仍为空。
  const editorPreview = page.getByTestId('material-range-preview');
  await expect.poll(() => editorPreview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  assert.equal(await page.getByTestId('material-preview').count(), 0, '打开编辑器后卸载背景播放器，避免双重声音');
  const track = page.getByTestId('material-range-track');
  await track.scrollIntoViewIfNeeded();
  const dragHandle = async (name, fraction) => {
    const handle = page.getByRole('slider', { name, exact: true });
    const box = await handle.boundingBox();
    const bounds = await track.boundingBox();
    assert(box && bounds);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  await dragHandle('拖动有效片段入点', 0.2);
  await expect(startCode).toHaveText('00:00.60');
  await expect(endCode).toHaveText('00:03.00');
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(0.6, 2);
  await dragHandle('拖动有效片段出点', 0.8);
  await expect(endCode).toHaveText('00:02.40');
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(2.36, 2);
  assert.equal((await item()).range, null, '拖动只修改草稿，不提前写数据库');
  await page.getByRole('slider', { name: '拖动有效片段入点', exact: true }).press('ArrowRight');
  await expect(startCode).toHaveText('00:00.64');
  await page.getByRole('slider', { name: '拖动有效片段入点', exact: true }).press('ArrowLeft');
  await expect(startCode).toHaveText('00:00.60');
  await page.getByRole('button', { name: '播放所选片段', exact: true }).click();
  await expect.poll(() => editorPreview.evaluate(video => video.paused)).toBe(false);
  await expect.poll(() => editorPreview.evaluate(video => video.paused), { timeout: 5_000 }).toBe(true);
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(2.36, 2);
  await page.screenshot({ path: path.join(evidence, '00-drag-preview.png'), fullPage: true });
  const editorLayout = await page.getByTestId('material-range-editor').evaluate(editor => {
    const handle = editor.querySelector('button[role="slider"]');
    const css = getComputedStyle(handle);
    return { handle: { background: css.backgroundColor, color: css.color, opacity: css.opacity,
      accent: css.getPropertyValue('--trim-accent'), disabled: handle.disabled, className: handle.className } };
  });
  assert.equal(editorLayout.handle.background, 'rgb(22, 120, 106)', '桌面壳的按钮重置不能清掉裁剪手柄背景');
  assert.equal(editorLayout.handle.color, 'rgb(255, 255, 255)');
  fs.writeFileSync(path.join(evidence, 'editor-layout.json'), JSON.stringify(editorLayout, null, 2));

  // 越界由把手自己收住；失败保留草稿，不提前写库。
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect(dialog).toHaveCount(0);
  assert.deepEqual([(await item()).range?.ranges[0]?.inUs, (await item()).range?.ranges[0]?.outUs], [600_000, 2_400_000],
    '合法草稿保存后回读到同一范围');
  await page.getByTestId('material-details-open').click();
  await expect(dialog).toBeVisible();
  await dragHandle('拖动有效片段入点', 0.1);
  await dragHandle('拖动有效片段出点', 0.95);
  await expect(startCode).toHaveText('00:00.32');
  await expect(endCode).toHaveText('00:02.84');
  await page.getByRole('button', { name: '取消修改', exact: true }).click();
  assert.deepEqual([(await item()).range?.ranges[0]?.inUs, (await item()).range?.ranges[0]?.outUs], [600_000, 2_400_000],
    '取消保留原已存值');
  await page.getByTestId('material-details-open').click();
  await expect(dialog).toBeVisible();

  // 一次合法保存覆盖片段、说明、平台、类型与编号。
  const setEdgeAt = async (edge, fraction) => {
    const handle = page.getByRole('slider', { name: edge === 'start' ? '拖动有效片段入点' : '拖动有效片段出点', exact: true });
    const box = await handle.boundingBox();
    const bounds = await track.boundingBox();
    assert(box && bounds);
    // 把手本身有宽度，指针按目标位置相对它自己的偏移拖动，避免每次都从把手中心起算。
    const targetX = bounds.x + bounds.width * fraction;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetX, bounds.y + bounds.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  await setEdgeAt('start', 0.2);
  await setEdgeAt('end', 0.8);
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工修正的画面说明');
  await page.getByLabel('素材类别', { exact: true }).fill('钩子展示');
  await page.getByLabel('素材口播标记', { exact: true }).selectOption('no');
  await page.getByLabel('平台限制 抖音', { exact: true }).uncheck();
  await page.getByLabel('平台限制 小红书', { exact: true }).check();
  await page.getByLabel('素材编号', { exact: true }).fill('G9');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => {
    const saved = await item();
    return [saved.description, saved.usableInUs, saved.usableOutUs, saved.platforms.join(','),
      saved.sources.find(source => source.bindingId === bindingId)?.logicalCode].join('|');
  }).toBe('人工修正的画面说明|600000|2400000|小红书|G9');
  let saved = await item();
  // 这次草稿与上次保存的范围相同，不会重复写一版；详情版本仍推进。
  assert.equal(saved.range.revision, 1);
  assert.equal(saved.detailsRevision, 1);
  assert.equal(saved.voiceOverOrigin, 'manual');
  assert.equal(saved.sources.every(source => source.platforms.join(',') === '小红书'), true,
    '统一资料入口与预览读取同一平台限制');
  assert.equal((await notes()).items.find(note => note.bindingId === bindingId).speech, null,
    '只改类型没有制造原声转写');
  assert.equal((await notes()).run, null, '保存资料不触发模型分析');
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.6–2\.4 秒/);
  await expect(page.getByLabel('素材预览与所属文件夹').getByText('人工修正的画面说明', { exact: true })).toBeVisible();

  // 有效片段播放按统一范围起止；“原片”仍可继续查看全片。
  await expect.poll(() => preview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(0.59);
  await preview.evaluate(video => { video.muted = true; video.currentTime = 2.38; return video.play(); });
  await expect.poll(() => preview.evaluate(video => video.paused), { timeout: 5_000 }).toBe(true);
  await page.getByTestId('material-preview-original').click();
  await preview.evaluate(video => { video.currentTime = 2.85; return video.play(); });
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeGreaterThan(2.4);
  await preview.evaluate(video => video.pause());
  await page.getByTestId('material-preview-effective').click();
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeLessThan(0.75);
  await page.screenshot({ path: path.join(evidence, '02-saved-preview.png'), fullPage: true });

  // 刷新后，预览范围、次级编辑值和公开资料读数一致。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.6–2\.4 秒/);
  await page.getByTestId('material-details-open').click();
  await expect(startCode).toHaveText('00:00.60');
  await expect(endCode).toHaveText('00:02.40');
  await expect(page.getByLabel('素材内容说明', { exact: true })).toHaveValue('人工修正的画面说明');
  await expect(page.getByLabel('素材编号', { exact: true })).toHaveValue('G9');
  await expect(page.getByLabel('平台限制 小红书', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();

  // 窄窗口仍可拖动，取消不会保存草稿。
  await page.setViewportSize({ width: 600, height: 860 });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await page.getByTestId('material-details-open').click();
  await expect(editorPreview).toBeVisible();
  await expect.poll(() => editorPreview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await track.scrollIntoViewIfNeeded();
  await dragHandle('拖动有效片段出点', 0.72);
  await expect(endCode).toHaveText('00:02.16');
  await page.screenshot({ path: path.join(evidence, '02b-narrow-editor.png'), fullPage: true });
  await page.getByRole('button', { name: '取消修改', exact: true }).click();
  assert.equal((await item()).usableOutUs, 2_400_000);
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 保存失败保留输入和数据库旧值，原地重试成功。
  await page.getByTestId('material-details-open').click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('失败后重试仍保留的说明');
  let failOnce = true;
  await page.route('**/material-details?*', async route => {
    if (route.request().method() === 'PATCH' && failOnce) {
      failOnce = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '注入资料保存失败' }) });
      return;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await expect(page.getByTestId('material-details-error')).toContainText('注入资料保存失败');
  await expect(page.getByLabel('素材内容说明', { exact: true })).toHaveValue('失败后重试仍保留的说明');
  assert.equal((await item()).description, '人工修正的画面说明', '失败时数据库没有冒充已保存');
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect(page.getByRole('dialog', { name: '片段／说明与资料修正' })).toHaveCount(0);
  await expect.poll(async () => (await item()).description).toBe('失败后重试仍保留的说明');
  await page.unroute('**/material-details?*');
  await page.screenshot({ path: path.join(evidence, '03-failure-retry.png'), fullPage: true });

  // 最近一次成功资料编辑接入 08 撤销；说明恢复，片段/平台/编号保持上一次成功值。
  await page.getByTestId('material-undo').click();
  await expect.poll(async () => (await item()).description).toBe('人工修正的画面说明');
  saved = await item();
  assert.deepEqual([saved.usableInUs, saved.usableOutUs], [600_000, 2_400_000]);
  assert.deepEqual(saved.platforms, ['小红书']);
  assert.equal(saved.sources.find(source => source.bindingId === bindingId)?.logicalCode, 'G9');
  await expect(page.getByText('已撤销最近一次资料修改', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '04-undo.png'), fullPage: true });

  // 撤销后的值刷新仍一致。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.6–2\.4 秒/);
  await page.getByTestId('material-details-open').click();
  await expect(page.getByLabel('素材内容说明', { exact: true })).toHaveValue('人工修正的画面说明');
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();

  // 跨窗口冲突：另一个窗口先保存同一说明版本；旧表单保留输入并明确冲突，不覆盖新值。
  await page.getByTestId('material-details-open').click();
  await page.getByLabel('素材内容说明', { exact: true }).fill('本窗口待保存的冲突说明');
  let conflictInjected = false;
  await page.route('**/material-details?*', async route => {
    if (route.request().method() === 'PATCH' && !conflictInjected) {
      conflictInjected = true;
      const latest = await item();
      await api(`${base}/material-details?${q}`, {
        assetId: latest.assetId,
        profile: {
          bindingId,
          expectedProfileId: latest.descriptionProfileId,
          description: '另一个窗口先保存的说明',
        },
      }, 'PATCH');
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await expect(page.getByTestId('material-details-error')).toContainText('跨窗口冲突');
  await expect(page.getByLabel('素材内容说明', { exact: true })).toHaveValue('本窗口待保存的冲突说明');
  assert.equal((await item()).description, '另一个窗口先保存的说明', '旧表单没有覆盖其他窗口的新值');
  await page.screenshot({ path: path.join(evidence, '05-conflict.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭并重新读取资料', exact: true }).click();
  await page.unroute('**/material-details?*');

  // 用户原始故障：真实 API 分析得到“持续动作覆盖全片”后，前端裁掉首尾仍保存成功。
  await new Promise(resolve => fixtureModel.listen(0, '127.0.0.1', resolve));
  const provider = await api('/api/providers/script', { name: '人工边界本机测试',
    baseUrl: `http://127.0.0.1:${fixtureModel.address().port}`, apiKey: 'local-test-only', model: 'fixture', supportsVision: true });
  const beforeAnalysis = await notes();
  await api(`${base}/material-notes?${q}`, { expectedRevision: beforeAnalysis.revision, bindingIds: [bindingId], visionProviderId: provider.id });
  await expect.poll(async () => (await item()).analysis?.boundary?.status, { timeout: 30_000 }).toBe('automatic');
  assert.deepEqual([(await item()).automaticBoundary.startUs, (await item()).automaticBoundary.endUs], [1_000_000, 2_000_000],
    'legacy analysis row keeps its historical value; ticket 05 readback below uses persisted Luna facts');
  assert.deepEqual([(await item()).usableInUs, (await item()).usableOutUs], [600_000, 2_400_000], '重新分析不覆盖已有人工片段');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await page.getByTestId('material-details-open').click();
  await dragHandle('拖动有效片段入点', 0.25);
  await dragHandle('拖动有效片段出点', 0.72);
  await expect(page.getByTestId('material-range-warning')).toContainText('人工设置优先，可以直接保存');
  await page.screenshot({ path: path.join(evidence, '06-ai-override-warning.png'), fullPage: true });
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await closeSavedMaterialDetails(page);
  await expect(dialog).toHaveCount(0);
  assert.deepEqual([(await item()).usableInUs, (await item()).usableOutUs], [760_000, 2_160_000]);

  // Ticket 05 readback: persisted Luna facts drive list, details, exact/render
  // ranges, per-edge sources and sound uncertainty without any new model call.
  const beforeSeedView = await view();
  const beforeSeedNote = (await notes()).items.find(note => note.bindingId === bindingId);
  assert(beforeSeedNote?.analysis);
  seedLunaBoundary({
    projectId,
    collectionId: beforeSeedView.collectionId,
    assetId: beforeSeedView.items.find(candidate => candidate.sources.some(source => source.bindingId === bindingId)).assetId,
    bindingId,
    contentFingerprint: beforeSeedNote.source.contentFingerprint,
    inputFingerprint: beforeSeedNote.inputFingerprint,
    durationUs: 3_000_000,
  });
  const postsBeforeReadback = materialNotesPosts;
  const revisionAfterSeed = (await view()).revision;
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toContainText('有效 1–1.92 秒');
  await expect(page.getByTestId('material-boundary-status')).toContainText('按 Luna 复核内缩一秒');
  // 版本与来源口径见 8f8570c：边界事实随首轮画面分析产出，界面统一叫「自动识别（新版）」，
  // 端点来源统一叫「AI 画面判断」；Luna 两阶段复核只在片段依据里作为具体依据出现。
  await expect(page.getByTestId('material-boundary-version')).toContainText('自动识别（新版）');
  await expect(page.getByTestId('material-boundary-start-source')).toContainText('AI 画面判断 · 已确定');
  await expect(page.getByTestId('material-boundary-end-source')).toContainText('AI 画面判断 · 已确定');
  await expect(page.getByTestId('material-boundary-reviewed-range')).toContainText('0–2.94 秒');
  await expect(page.getByTestId('material-boundary-final-range')).toContainText('1–1.94 秒');
  await expect(page.getByTestId('material-boundary-render-range')).toContainText('1–1.92 秒');
  await expect(page.getByTestId('material-boundary-audio-status')).toContainText('声音检查失败');
  await page.getByTestId('material-details-open').click();
  await expect(startCode).toHaveText('00:01.00');
  await expect(endCode).toHaveText('00:01.92');
  await expect(page.getByTestId('material-details-boundary-status')).toContainText('按 Luna 复核内缩一秒');
  await expect(page.getByTestId('material-details-boundary-final-range')).toContainText('1 – 1.94 秒');
  await expect(page.getByTestId('material-details-boundary-render-range')).toContainText('1 – 1.92 秒');
  await expect(page.getByTestId('material-details-boundary-audio-status')).toContainText('声音检查失败');
  await page.screenshot({ path: path.join(evidence, '07-luna-readback.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  assert.equal(materialNotesPosts, postsBeforeReadback, '打开、刷新和展开详情不发起新的素材分析');
  assert.equal((await view()).revision, revisionAfterSeed, '只读回读没有数据库副作用');
  assert.deepEqual(pageErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    range: (await item()).range,
    description: (await item()).description,
    platforms: (await item()).platforms,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('material-details browser: 拖动/逐帧预览/选段播放/窄屏/取消、非法范围保留、保存后预览/资料一致、刷新回读、失败重试、撤销、跨窗口冲突与 Luna 版本化事实回读通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stop().catch(() => {});
  if (fixtureModel.listening) await new Promise(resolve => fixtureModel.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
