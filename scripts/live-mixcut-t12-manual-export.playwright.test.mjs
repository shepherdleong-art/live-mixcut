// 工单 12 收口（真实生产构建 + 隔离数据根 + 真实 SQLite/FFmpeg/渲染器 + 回环假模型 + 假桌面选择桥）：
// R15-A 无详情页手动稿同链：真实首页新建任务 → 选择视频导入（假桌面桥，真实登记/视觉分析/仅分析素材，
//   不触发卖点提取）→ 真实 UI 手动添加脚本 → 审脚本表保存选择 → 生成设置（抖音/统一配音/音色/不加包装）
//   → 真实正式生成 → 完整四区编辑器改字幕并确认通过 → 正式导出原片视频/封面/清单/ffprobe。
// R15-B 统一配音显式回退：整稿配音（整稿一次合成）失败后绝不自动回退；取消确认不发送回退请求；
//   确认后才只回退这一条为逐行配音并重新就绪，设置保持统一配音/供应商不变。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { spawnSync } from 'node:child_process';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';

register('./typescript-extension-loader.mjs', import.meta.url);
const evidence = path.resolve(process.env.T12_MANUAL_EXPORT_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/t12-manual-export');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence, env: desktopImportEnv() });
process.env.LIVE_MIXCUT_DATA_ROOT = fixture.root;
process.env.CREATIVE_STUDIO_DATA_ROOT = fixture.root;
const report = { checks: [], timings: {}, evidence };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
const fingerprint = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
let browser, page, bridge;
const pageErrors = [];
const dialogs = [];
const fallbackRequests = [];
let dialogPolicy = 'accept';

try {
  await fixture.start();
  const provider = await fixture.request('/api/providers/script', {
    name: '手动稿正式导出验收模型', type: 'openai-compatible', apiStyle: 'openai-compatible',
    baseUrl: fixture.fixtureOrigin, apiKey: '{{SECRET_9a3f2b1c}}', model: 'fixture-model', maxTokens: 16384,
    supportsVision: true, enabled: true, executionScope: 'external',
  });
  await fixture.request('/api/providers/tts/vapi-qwen3-tts', {
    baseUrl: fixture.fixtureOrigin, apiKey: '{{SECRET_9a3f2b1c}}', enabled: true, costPerThousandCharacters: 0,
  }, 'PUT');
  await fixture.request('/api/providers/asr', {
    baseUrl: `${fixture.fixtureOrigin}/asr`, apiKey: '{{SECRET_9a3f2b1c}}', resourceId: 'volc.seedasr.auc',
    model: 'bigmodel', enabled: true,
  }, 'PUT');

  const sourceVideo = path.join(fixture.inputsDir, 'G1_无详情页原片.mp4');
  mediaCommand(['-f', 'lavfi', '-i', 'color=0x2b8a8a:s=360x480:r=24:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=6:sample_rate=48000',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sourceVideo]);

  browser = await chromium.launch({
    headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => {
    dialogs.push({ type: dialog.type(), message: dialog.message(), accepted: dialogPolicy === 'accept' });
    if (dialogPolicy === 'accept') await dialog.accept().catch(() => undefined);
    else await dialog.dismiss().catch(() => undefined);
  });
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/narration-fallback')) fallbackRequests.push(request.url());
  });
  bridge = await installDesktopImportBridge(page, fixture.origin);

  // ============================ R15-A 无详情页手动稿 → 正式导出 ============================
  await page.goto(fixture.origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('T12MAN');
  await page.getByTestId('new-live-mixcut-editor').fill('手动稿正式导出');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const projectDetail = await fixture.request(`/api/live-mixcut/projects/${encodeURIComponent(projectId)}`, undefined, 'GET');
  const batchId = projectDetail.project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}`;
  const q = `?projectId=${encodeURIComponent(projectId)}`;
  const modelSelect = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(modelSelect).toBeVisible({ timeout: 20_000 });
  await modelSelect.selectOption(provider.id);
  await expect(modelSelect).toHaveValue(provider.id);
  report.manual = { projectId, batchId };
  const extractCallsBefore = fixture.calls.filter(call => call.kind === 'extract').length;
  const draftCallsBefore = fixture.calls.filter(call => call.kind === 'draft').length;
  const rankingCallsBefore = fixture.calls.filter(call => call.kind === 'ranking').length;

  // 真实 UI 导入原片（假桌面桥调用生产 /api/desktop/import-linked）；拒绝批量代理；仅分析素材。
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeVisible({ timeout: 30_000 });
  await bridge.chooseFiles([sourceVideo]);
  await expect(page.getByText('本次登记 1 个原片，已存在 0 个，失败 0 个。', { exact: true })).toBeVisible({ timeout: 25_000 });
  const proxyDialog = page.getByRole('dialog', { name: '预览代理' });
  await expect(proxyDialog).toBeVisible({ timeout: 25_000 });
  await proxyDialog.getByTestId('preview-proxy-skip').click();
  await expect(proxyDialog.getByText('本批次已跳过批量代理', { exact: true })).toBeVisible();
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).click();
  await expect(proxyDialog).toHaveCount(0);
  await expect(page.getByTestId('formula-preparation-readiness')).toContainText(/本批素材\s*1\s*条/, { timeout: 20_000 });
  const startAnalysis = page.getByTestId('formula-preparation-start');
  await expect(startAnalysis).toHaveText('仅分析素材');
  await expect(startAnalysis).toBeEnabled();
  await startAnalysis.click();
  const preparationUrl = `${base}/formula/preparation${q}`;
  const preparation = await poll(async () => {
    const view = await fixture.request(preparationUrl);
    return view.run?.state === 'completed' ? view : null;
  }, 'no-detail-page 仅分析素材 completed', 120_000);
  assert.equal(preparation.run.stages.extraction.state, 'skipped', '仅分析素材 skips selling-point extraction');
  assert.equal(fixture.calls.filter(call => call.kind === 'extract').length, extractCallsBefore, 'no detail-page extraction model call');
  assert(fixture.calls.some(call => call.kind === 'vision'), 'video visual analysis really called the fixture model');
  await expect(page.getByTestId('preparation-enter-scripts')).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(evidence, '01-r15-no-detail-analysis-done.png'), fullPage: true });
  await page.getByTestId('preparation-enter-scripts').click();
  await expect(page.getByTestId('script-tab-prepare')).toBeVisible({ timeout: 20_000 });
  check('R15-A no-detail-page path: real UI new task + desktop-bridge video import + 仅分析素材 completes vision analysis, skips selling-point extraction, enters manual/import script UI', {
    projectId, batchId, extraction: preparation.run.stages.extraction.state,
  });

  // 真实 UI 手动添加脚本 → 自动进入审脚本表 → 核对文字 → 保存选择。
  await page.getByRole('button', { name: '＋ 手动添加脚本', exact: true }).click();
  const manualDialog = page.getByRole('dialog', { name: '手动添加脚本', exact: true });
  await expect(manualDialog).toBeVisible();
  await manualDialog.getByTestId('manual-title').fill('无详情页手动稿');
  await manualDialog.getByTestId('manual-body').fill('无详情页手动稿单句。');
  await manualDialog.getByTestId('manual-script-submit').click();
  await expect(manualDialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('script-review-panel')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('script-review-list-count')).toContainText('1 条');
  await expect(page.getByTestId('script-review-title')).toHaveText('无详情页手动稿');
  await expect(page.getByTestId('script-review-fulltext')).toContainText('无详情页手动稿单句。');
  const check1 = page.getByTestId('script-review-check-1');
  if (!(await check1.isChecked())) await check1.check();
  await page.getByTestId('script-review-save-selection').click();
  await expect(page.getByText(/已保存 1 条选择/)).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(evidence, '02-r15-review-manual-script.png'), fullPage: true });
  check('R15-A manual script: real UI 手动添加脚本 adds one script to the review table; text/title read back and selection saved');

  // 生成设置：统一平台（脚本无平台列）/统一配音/配音供应商与音色/不加包装 → 生成。
  await page.getByTestId('script-review-to-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toBeVisible({ timeout: 30_000 });
  const platformSelect = page.getByTestId('settings-platform-select');
  if (await platformSelect.isVisible().catch(() => false)) {
    await platformSelect.selectOption({ label: '抖音' });
  }
  const narrationRadio = page.getByRole('radio', { name: '统一配音', exact: true });
  if (!(await narrationRadio.isChecked())) await narrationRadio.check();
  await page.getByLabel('公式配音供应商', { exact: true }).selectOption('vapi-qwen3-tts');
  await expect(page.getByLabel('公式配音音色', { exact: true })).toHaveValue('Cherry');
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled({ timeout: 30_000 });
  const generateStart = Date.now();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });
  const workspace = () => fixture.request(`${base}/workspace${q}`);
  const ready = await poll(async () => {
    const current = await workspace();
    if (current.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(current.formulaGeneration));
    return current.formulaGeneration?.finished && current.formulaGeneration.ready === 1 ? current : null;
  }, 'manual-script formal generation ready', 180_000);
  report.timings.manualGenerateMs = Date.now() - generateStart;
  const manualCard = ready.cards[0];
  const manualPlanId = manualCard.planId;
  const manualArrangementUrl = `${base}/outputs/${manualPlanId}/arrangement${q}`;
  assert.equal(fixture.calls.filter(call => call.kind === 'draft').length, draftCallsBefore, 'manual script path never calls AI draft writing');
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, rankingCallsBefore, 'manual path has no viral ranking call');
  assert(fixture.calls.filter(call => call.kind === 'line_matching').length >= 1, 'real line matching ran for manual script');
  assert(fixture.calls.filter(call => call.kind === 'tts').length >= 1, 'real TTS ran for the manual narrative line');
  assert.deepEqual(fixture.errors, []);
  check('R15-A generation: saved settings (抖音/统一配音/音色/不加包装) drive real formula generation to one approvable film without AI draft/ranking calls', {
    planId: manualPlanId, generateMs: report.timings.manualGenerateMs,
  });

  // 完整四区编辑器：改字幕（不改发声）→ 确认通过。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  const pool = page.locator('section[aria-label="素材池"]');
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(timeline).toBeVisible();
  await expect(inspector).toBeVisible();
  await expect(pool).toBeVisible();
  const filmRows = timeline.locator('div[class*="filmRow"]');
  await expect(filmRows).toHaveCount(1);
  const beforeEdit = await fixture.request(manualArrangementUrl);
  await filmRows.first().locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  const manualSubtitle = '无详情页手动稿审片改字，准备正式导出。';
  await inspector.locator('textarea').first().fill(manualSubtitle);
  await inspector.locator('textarea').first().press('Tab');
  const afterEdit = await poll(async () => {
    const current = await fixture.request(manualArrangementUrl);
    return current.subtitleCues.some(cue => cue.text === manualSubtitle) ? current : null;
  }, 'manual script subtitle edit saved in full editor', 30_000);
  assert.deepEqual(afterEdit.audioPlan, beforeEdit.audioPlan, 'subtitle edit does not alter narration/audio');
  await page.screenshot({ path: path.join(evidence, '03-r15-manual-four-region-editor.png'), fullPage: true });
  await preview.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace()).cards.find(card => card.planId === manualPlanId)?.approved,
    'manual film approved', 30_000);
  check('R15-A editor: first generated film opens in the full four-region editor; subtitle edit persists without changing audio; 确认这条 approves');

  // 正式导出：真实原片渲染、配对封面、命名、清单、ffprobe 可播放。
  const exportStart = Date.now();
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await page.getByRole('checkbox', { name: `选择成片 ${manualCard.seq}`, exact: true }).check();
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const exportedCard = await poll(async () => {
    const current = await workspace();
    const card = current.cards.find(item => item.planId === manualPlanId);
    if (card?.fullRenderTask?.status === 'failed') throw new Error(JSON.stringify(card.fullRenderTask));
    return card?.exportStatus === 'exported' && card.currentFormalArtifact && !card.formalOutdated ? card : null;
  }, 'manual-script film formally exported', 10 * 60_000);
  report.timings.manualFormalExportMs = Date.now() - exportStart;
  const artifact = exportedCard.currentFormalArtifact;
  const videoFile = path.join(fixture.root, 'storage', artifact.video.relativePath);
  const coverFile = path.join(fixture.root, 'storage', artifact.cover.relativePath);
  assert(fs.existsSync(videoFile) && fs.existsSync(coverFile), 'formal video and paired cover exist');
  assert.equal(fingerprint(fs.readFileSync(videoFile)), artifact.video.checksum);
  assert.equal(fingerprint(fs.readFileSync(coverFile)), artifact.cover.checksum);
  assert.match(path.basename(artifact.video.relativePath), /^T12MAN-.*脚本1-第01份-无包装\.mp4$/);
  assert.equal(artifact.cover.relativePath.replace(/\\/g, '/'), artifact.video.relativePath.replace(/\.mp4$/, '-封面.jpg').replace(/\\/g, '/'));
  const probe = spawnSync(ffprobe.path, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', videoFile],
    { encoding: 'utf8', timeout: 90_000 });
  assert.equal(probe.status, 0, probe.stderr);
  const streams = JSON.parse(probe.stdout).streams;
  const probeVideo = streams.find(stream => stream.codec_type === 'video');
  const probeAudio = streams.find(stream => stream.codec_type === 'audio');
  assert.equal(probeVideo.width, 1080); assert.equal(probeVideo.height, 1440);
  assert.equal(probeVideo.r_frame_rate, '25/1');
  assert.equal(Number(probeVideo.nb_read_frames), 20 + Math.round(afterEdit.visualDurationUs * 25 / 1_000_000));
  assert.equal(probeAudio.sample_rate, '48000');
  const exportDir = path.dirname(videoFile);
  const manifest = fs.readFileSync(path.join(exportDir, '清单.csv'), 'utf8');
  assert(manifest.includes(path.basename(artifact.video.relativePath)), 'manifest lists formal video');
  assert(manifest.includes(path.basename(artifact.cover.relativePath)), 'manifest lists paired cover');
  assert(manifest.includes(artifact.video.checksum), 'manifest records checksum');
  fs.copyFileSync(path.join(exportDir, '清单.csv'), path.join(evidence, 'manual-manifest.csv'));
  fs.writeFileSync(path.join(evidence, 'manual-formal.json'), JSON.stringify({
    formal: artifact, probe: probeVideo, audioSampleRate: probeAudio.sample_rate,
    subtitleCues: afterEdit.subtitleCues, settingsReadiness: 'manual', planId: manualPlanId,
  }, null, 2));
  await expect(page.getByTestId(`batch-export-preview-${manualPlanId}`)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(evidence, '04-r15-manual-formal-export.png'), fullPage: true });
  report.manual.export = {
    planId: manualPlanId, relativePath: artifact.video.relativePath, coverPath: artifact.cover.relativePath,
    checksum: artifact.video.checksum, frames: Number(probeVideo.nb_read_frames),
    container: path.basename(exportDir), generateMs: report.timings.manualGenerateMs,
    exportMs: report.timings.manualFormalExportMs,
  };
  check('R15-A formal export: real original-source render publishes playable 1080x1440/25fps/48kHz video + paired cover + manifest for the no-detail-page manual script', report.manual.export);

  // ============================ R15-B 统一配音显式回退（最终构建） ============================
  const c2 = await fixture.prepareMixed({
    productCode: 'T12FB', audioMode: 'narration', packagingMode: 'none',
    scriptRows: [[1, '抖音', 2, 6, 'VO1 G1', '整稿第一句。\n整稿第二句。']], copyCounts: [1],
  });
  fixture.controls.failTtsMatch = '\n';
  await page.goto(c2.taskUrl, { waitUntil: 'networkidle' });
  const modelSelect2 = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await expect(modelSelect2).toBeVisible({ timeout: 20_000 });
  await modelSelect2.selectOption(c2.provider.id);
  await expect(modelSelect2).toHaveValue(c2.provider.id);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条', { timeout: 30_000 });
  const unifiedToggle = page.getByTestId('trial-unified-narration-toggle');
  await expect(unifiedToggle).toBeEnabled({ timeout: 20_000 });
  if (!(await unifiedToggle.isChecked())) await unifiedToggle.check();
  await expect(unifiedToggle).toBeChecked();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });
  const workspace2 = () => fixture.request(`${c2.base}/workspace${c2.q}`);
  const waiting = await poll(async () => {
    const current = await workspace2();
    const item = current.formulaGeneration?.items?.[0];
    const card = current.cards?.[0];
    if (item?.phase === '生成配音' && item.status === 'needs_attention'
      && item.canFallbackNarration === true && card && !card.approvable) return { current, item, card };
    return null;
  }, 'unified narration failed and waits for explicit fallback', 120_000);
  const fallbackPlanId = waiting.card.planId;
  report.fallback = { planId: fallbackPlanId, initialPhase: waiting.item.phase, initialDetail: waiting.item.detail };
  const fallbackButton = page.getByTestId(`fallback-narration-${fallbackPlanId}`);
  // 失败后先等待片刻：没有自动回退、没有回退请求、成片仍未就绪。
  await page.getByTestId('generation-progress-details').locator('summary').click();
  await expect(fallbackButton).toBeVisible({ timeout: 15_000 });
  await expect(fallbackButton).toBeEnabled();
  await page.waitForTimeout(2500);
  assert.equal(fallbackRequests.length, 0, 'unified narration failure does not auto-fallback');
  const afterWait = await workspace2();
  assert.equal(afterWait.cards[0].approvable, false, 'film stays unready until explicit fallback');
  assert.equal(afterWait.formulaGeneration?.finished, false);
  // 第一次取消原生确认：不发请求、仍失败待处理。
  const dialogsBeforeFallback = dialogs.length;
  dialogPolicy = 'dismiss';
  await fallbackButton.click();
  await expect.poll(() => dialogs.length, { timeout: 10_000 }).toBeGreaterThan(dialogsBeforeFallback);
  assert.match(dialogs.at(-1).message, /只回退这一条成片为逐行配音，不自动重试统一配音/);
  assert.equal(dialogs.at(-1).accepted, false);
  await page.waitForTimeout(800);
  assert.equal(fallbackRequests.length, 0, 'dismissed confirm sends no fallback request');
  const afterDismiss = await workspace2();
  assert.equal(afterDismiss.cards[0].approvable, false, 'dismissed confirm leaves film unready');
  assert.equal(afterDismiss.formulaGeneration?.items[0]?.needsAttention ?? true, true);
  await page.screenshot({ path: path.join(evidence, '05-r15-fallback-confirm-cancel.png'), fullPage: true });
  // 第二次确认：放行逐行 TTS 后显式回退并重新就绪。
  fixture.controls.failTtsMatch = null;
  dialogPolicy = 'accept';
  await fallbackButton.click();
  await expect.poll(() => dialogs.length, { timeout: 15_000 }).toBeGreaterThan(dialogsBeforeFallback + 1);
  const fallbackReady = await poll(async () => {
    const current = await workspace2();
    return current.formulaGeneration?.finished && current.formulaGeneration.ready === 1
      && current.cards[0]?.approvable ? current : null;
  }, 'explicit narration fallback completes per-line and becomes ready', 180_000);
  assert.equal(fallbackRequests.length, 1, 'accepted confirm sends exactly one fallback request');
  assert.equal(dialogs.at(-1).accepted, true);
  assert.match(dialogs.at(-1).message, /只回退这一条成片为逐行配音，不自动重试统一配音/);
  const fallbackCalls = fixture.calls;
  const failedTts = fallbackCalls.filter(call => call.kind === 'tts_failed');
  assert.equal(failedTts.length, 1, 'only the unified single-take TTS attempt failed');
  assert(failedTts[0].text.includes('\n'), 'unified attempt sent joined full text');
  const perLineTts = fallbackCalls.filter(call => call.kind === 'tts' && call.text !== '');
  for (const line of ['整稿第一句。', '整稿第二句。']) {
    assert(perLineTts.some(call => call.text === line), `explicit fallback synthesized per-line text: ${line}`);
  }
  const settingsAfter = await fixture.request(`${c2.base}/formula/settings${c2.q}`);
  assert.equal(settingsAfter.saved.settings.production.audio.mode, 'narration', 'fallback does not alter saved 统一配音 mode');
  assert.equal(settingsAfter.saved.settings.production.audio.tts.providerId, 'vapi-qwen3-tts', 'fallback keeps saved TTS provider');
  assert.equal(settingsAfter.saved.settings.production.audio.tts.voice, 'Cherry', 'fallback keeps saved TTS voice');
  // 回退结果进入完整四区编辑器。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(filmRows).toHaveCount(1);
  await page.screenshot({ path: path.join(evidence, '06-r15-fallback-per-line-ready.png'), fullPage: true });
  report.fallback.result = {
    dialogs: dialogs.filter(dialog => /回退这一条成片/.test(dialog.message)),
    fallbackRequests: fallbackRequests.length, failedTtsAttempts: failedTts.length,
    perLineTtsCalls: perLineTts.length, ready: fallbackReady.formulaGeneration.ready,
    savedAudioMode: settingsAfter.saved.settings.production.audio.mode,
  };
  check('R15-B unified narration explicit fallback: failure never auto-falls-back; cancel confirm sends nothing; accepted confirm falls back this film to per-line TTS and becomes ready while saved 统一配音 settings stay intact', report.fallback.result);

  report.calls = fixture.calls.map(call => ({ kind: call.kind, model: call.model }));
  report.callCounts = Object.fromEntries([...new Set(fixture.calls.map(call => call.kind))]
    .map(kind => [kind, fixture.calls.filter(call => call.kind === kind).length]));
  report.pageErrors = pageErrors;
  report.fixtureErrors = fixture.errors;
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS t12 manual export (R15 A+B): ${evidence}`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n--- report ---\n${JSON.stringify(report, null, 2)}\n--- body ---\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  bridge?.cleanup();
  if (browser) await browser.close().catch(() => {});
  await fixture.close().catch(() => {});
}
