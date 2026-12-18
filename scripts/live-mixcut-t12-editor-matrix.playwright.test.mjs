// 工单 12 补验矩阵（原完整四区编辑器真实 UI）：
// R01 鼠标拖动三处分隔线/切换成片、R02 素材池搜索/文件夹/多选/推荐退出/看原片/拖入、
// R03 预览源切换（代理/原片）+ 原声/配音/配乐真实播放与配乐试听、R04 轨道显隐/波形/
// 成片多选/行筛选/区间重复/卖点包装轨真实操作、R05 鼠标修剪/拖移/分割工具/缩放/磁吸与 Alt/
// 相邻片段与撤销、R06 缩放键与焦点/Alt 守卫、R09 字幕完整样式/字体/LUT/包装锁定与恢复/
// 字幕改字不改发声、R11 红黄自检与批量审核。
// 真实生产构建 + 隔离数据根 + 真实 SQLite/FFmpeg/渲染器 + 回环假模型；不触碰生产数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

register('./typescript-extension-loader.mjs', import.meta.url);
const evidence = path.resolve(process.env.T12_EDITOR_MATRIX_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/t12-editor-matrix');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence });
const report = { checks: [], calls: [], timings: {}, evidence };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
let browser, page;
const pageErrors = [];
const dialogs = [];
const INTRO = 0.8;
const requests = [];
const clipResponses = [];
const clipRequests = [];

try {
  await fixture.start();
  const c = await fixture.prepareMixed({
    productCode: 'T12ED',
    scriptRows: [[1, '抖音', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。']],
    copyCounts: [2],
    packagingMode: 'random',
    packagingTemplateIds: ['overlay-poster', 'overlay-journal'],
  });
  const g1Receipt = c.assets.find(item => String(item.filename).includes('G1_'));
  const vo1Receipt = c.assets.find(item => String(item.filename).includes('VO1_'));
  assert(g1Receipt && vo1Receipt, `fixture receipts: ${JSON.stringify(c.assets)}`);
  const g1AssetId = g1Receipt.assetId;
  const vo1AssetId = vo1Receipt.assetId;

  // 素材文件夹：G1 归「钩子开头」「体验过程验证」，VO1 保持未分类。
  const materialView = await fixture.request(`${c.base}/formula/material-view${c.q}`);
  const g1Material = materialView.items.find(item => item.assetId === g1AssetId);
  assert(g1Material, 'material view contains G1');
  await fixture.request(`${c.base}/formula/material-folders${c.q}`, {
    assetId: g1AssetId, folders: ['hook_opening', 'experience_process'],
    expectedRevision: g1Material.foldersRevision,
  }, 'PATCH');

  // 真实导入一首配乐（独立曲库文件）。
  const musicFile = path.join(fixture.inputsDir, '矩阵配乐.wav');
  mediaCommand(['-f', 'lavfi', '-i', 'sine=frequency=1000:duration=8:sample_rate=48000', '-ac', '1', musicFile]);
  const musicForm = new FormData();
  musicForm.append('files', new Blob([fs.readFileSync(musicFile)], { type: 'audio/wav' }), path.basename(musicFile));
  const importedMusicResponse = await fetch(`${fixture.origin}/api/final-edit-bgm`, { method: 'POST', body: musicForm });
  assert(importedMusicResponse.ok, await importedMusicResponse.clone().text());
  const importedMusic = await importedMusicResponse.json();
  assert.equal(importedMusic.imported.length, 1);
  const tracks = await fixture.request('/api/live-mixcut/bgm');
  assert.equal(tracks.tracks.length, 1);
  const bgmTrackId = tracks.tracks[0].id;

  // 另导入一首 0.2s（短于 0.4s 响度测量下限）的真实配乐：用于 R11「只有黄色自检的成片」。
  const shortMusicFile = path.join(fixture.inputsDir, '矩阵短配乐.wav');
  mediaCommand(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2:sample_rate=48000', '-ac', '1', shortMusicFile]);
  const shortMusicForm = new FormData();
  shortMusicForm.append('files', new Blob([fs.readFileSync(shortMusicFile)], { type: 'audio/wav' }), path.basename(shortMusicFile));
  const importedShortMusicResponse = await fetch(`${fixture.origin}/api/final-edit-bgm`, { method: 'POST', body: shortMusicForm });
  assert(importedShortMusicResponse.ok, await importedShortMusicResponse.clone().text());
  const importedShortMusic = await importedShortMusicResponse.json();
  assert.equal(importedShortMusic.imported.length, 1);
  const tracksAfterShort = await fixture.request('/api/live-mixcut/bgm');
  assert.equal(tracksAfterShort.tracks.length, 2);
  const shortBgmTrackId = tracksAfterShort.tracks.map(track => track.id).find(id => id !== bgmTrackId);
  assert(shortBgmTrackId, 'short bgm track present in library');

  // 通过真实 LUT 资产入口导入 identity.cube（FFmpeg 真实校验并写受管文件）。
  await fixture.stop();
  process.env.LIVE_MIXCUT_DATA_ROOT = fixture.root;
  process.env.CREATIVE_STUDIO_DATA_ROOT = fixture.root;
  const { getDb, closeDb } = await import('../lib/db.ts');
  const { importLut } = await import('../lib/live-mixcut/lut-catalog.ts');
  const db = getDb();
  const lut = await importLut(db, {
    filename: 'identity.cube', mimeType: 'text/plain',
    data: Buffer.from('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n'),
  });
  closeDb();
  await fixture.start();

  browser = await chromium.launch({
    headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.dismiss().catch(() => undefined);
  });
  page.on('request', request => {
    const url = request.url();
    if (request.method() === 'POST' && url.includes('/clips?')) clipRequests.push(request.postData());
    if (url.includes('/api/live-mixcut/luts/') || url.includes('/api/final-edit-bgm/')
      || url.includes('/preview/media') || url.includes('/assets/') && url.includes('/preview')) {
      requests.push({ method: request.method(), url: url.replace(fixture.origin, '') });
    }
  });
  page.on('response', async response => {
    if (response.request().method() === 'POST' && response.url().includes('/clips?')) {
      clipResponses.push({ status: response.status(), body: await response.text().catch(() => '') });
    }
  });

  const t0 = Date.now();
  const taskUrl = `${fixture.origin}/live-mixcut/${c.project.id}`;
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成', { timeout: 30_000 });

  // R09 批次设置真实 UI：选择整批调色 LUT（通过设置页选择后生成）。
  const lutSelect = page.locator('section[aria-label="声音和包装设置"] label', { hasText: '整批调色 LUT' }).locator('select');
  await expect(lutSelect).toBeVisible();
  const lutOptions = await lutSelect.locator('option').allTextContents();
  assert(lutOptions.some(text => text.includes('identity.cube')), `LUT option present: ${JSON.stringify(lutOptions)}`);
  await lutSelect.selectOption(lut.id);
  await expect(lutSelect).toHaveValue(lut.id);

  // 生成 2 份成片（共享一条脚本）。
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const readyWorkspace = await poll(async () => {
    const current = await fixture.request(`${c.base}/workspace${c.q}`);
    if (current.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(current.formulaGeneration));
    return current.formulaGeneration?.finished && current.formulaGeneration.ready >= 2 ? current : null;
  }, 'two formula outputs ready', 120_000);
  const savedSettings = await fixture.request(`${c.base}/formula/settings${c.q}`);
  assert.equal(savedSettings.saved?.settings?.production?.lutId, lut.id, 'generation saved selected batch LUT');
  report.timings.generateMs = Date.now() - t0;
  const cards = readyWorkspace.cards;
  assert.equal(cards.length, 2);
  const plan1 = cards[0].planId;
  const plan2 = cards[1].planId;
  const view1 = () => fixture.request(`${c.base}/outputs/${plan1}/arrangement${c.q}`);
  const view2 = () => fixture.request(`${c.base}/outputs/${plan2}/arrangement${c.q}`);
  const arr1 = await view1();
  assert(arr1.clips.length === 2, 'two clips generated');
  assert(arr1.poolAssets.find(asset => asset.assetId === g1AssetId)?.lutId === lut.id, 'batch LUT applied to pool view');
  assert(arr1.packaging?.enabled === true, 'packaging enabled from batch setting');
  report.lut = { id: lut.id, option: lutOptions.find(text => text.includes('identity.cube')) };

  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  const pool = page.locator('section[aria-label="素材池"]');
  const player = preview.locator('[data-batch-timeline-player]');
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(player).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => requests.some(item => item.url.includes(`/api/live-mixcut/luts/${lut.id}/file`)), {
    message: 'preview requests managed LUT file', timeout: 20_000,
  }).toBe(true);
  check('R09 batch LUT selected in generation settings; generated pool assets carry frozen LUT; preview requests managed LUT file', {
    lutId: lut.id, option: report.lut.option,
  });

  const clipBlocks = timeline.locator('div[class*="clipBlock"]');
  const filmRows = timeline.locator('div[class*="filmRow"]');
  const previewPlayerVideos = player.locator('video');

  // ============================ R01 布局 ============================
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect(preview).toBeVisible();
    await expect(timeline).toBeVisible();
    await expect(inspector).toBeVisible();
    await expect(pool).toBeVisible();
    await expect(filmRows).toHaveCount(2);
    await page.screenshot({ path: path.join(evidence, `layout-${viewport.width}x${viewport.height}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const splitterBoxes = {};
  for (const [label, dx, dy] of [['调整素材池宽度', 40, 0], ['调整属性检查器宽度', -40, 0], ['调整上下区域比例', 0, 36]]) {
    const splitter = page.getByRole('separator', { name: label, exact: true });
    const before = Number(await splitter.getAttribute('aria-valuenow'));
    const box = await splitter.boundingBox();
    assert(box, `${label} box`);
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(80, box.height / 2));
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + Math.min(80, box.height / 2) + dy, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Number(await splitter.getAttribute('aria-valuenow'))).not.toBe(before);
    const after = Number(await splitter.getAttribute('aria-valuenow'));
    if (label === '调整素材池宽度') assert(after > before, 'left splitter wider');
    if (label === '调整属性检查器宽度') assert(after > before, 'right splitter wider (drag left)');
    if (label === '调整上下区域比例') assert(after > before, 'upper area taller (drag down)');
    // 双击恢复默认。
    await splitter.dblclick();
    await expect.poll(async () => Number(await splitter.getAttribute('aria-valuenow'))).toBe(before);
    for (const region of [preview, timeline, inspector, pool]) await expect(region).toBeVisible();
    splitterBoxes[label] = { before, after };
  }
  // 切换成片：点第二条成片行再切回第一条。
  await filmRows.nth(1).click();
  await expect(inspector).toContainText('成片 02', { timeout: 10_000 });
  await filmRows.nth(0).click();
  await expect(inspector).toContainText('成片 01', { timeout: 10_000 });
  check('R01 four regions visible at 1280x720 and 1440x900; three splitters mouse-dragged and double-click reset; film row switch 01<->02', { splitterBoxes });

  // ============================ R02 素材池 ============================
  await expect(pool.locator('article')).toHaveCount(2);
  // 搜索与清空。
  const search = pool.getByRole('searchbox', { name: '搜索素材' });
  await search.fill('G1');
  await expect(pool.locator('article')).toHaveCount(1);
  await expect(pool.locator('article')).toContainText('G1_展示.mp4');
  await pool.getByRole('button', { name: '清空素材搜索' }).click();
  await expect(pool.locator('article')).toHaveCount(2);
  // 文件夹筛选。
  const folderNav = pool.getByRole('navigation', { name: '素材文件夹' });
  await folderNav.getByRole('button', { name: /钩子开头/ }).click();
  await expect(pool.locator('article')).toHaveCount(1);
  await expect(pool.locator('article')).toContainText('G1_展示.mp4');
  await expect(folderNav.getByRole('button', { name: /钩子开头/ })).toHaveAttribute('aria-pressed', 'true');
  await folderNav.getByRole('button', { name: /体验过程验证/ }).click();
  await expect(pool.locator('article')).toHaveCount(1);
  await folderNav.getByRole('button', { name: /全部素材/ }).click();
  await expect(pool.locator('article')).toHaveCount(2);
  // 多选 UI + 勾选后拖入时间轴（按已选顺序连续插入）。
  const vo1Check = pool.getByRole('checkbox', { name: /^选择素材 VO1_/ });
  const g1Check = pool.getByRole('checkbox', { name: /^选择素材 G1_/ });
  await vo1Check.check();
  await g1Check.check();
  await expect(pool).toContainText('已选 2 条');
  const beforeMultiDrag = await view1();
  const g1Card = pool.locator('article').filter({ hasText: 'G1_展示.mp4' });
  const vo1Card = pool.locator('article').filter({ hasText: 'VO1_' });
  // 拖已选卡片到第一条成片的「+追加」落点，按已选顺序连续插入。
  const appendZone = timeline.locator('[class*="appendZone"]').first();
  await g1Card.dragTo(appendZone, { targetPosition: { x: 20, y: 12 } });
  await poll(async () => (await view1()).clips.length === beforeMultiDrag.clips.length + 2, 'multi drag inserts two clips', 30_000);
  await expect(pool).toContainText('已选 2 条', { timeout: 5_000 });
  const afterMultiDrag = await view1();
  assert.equal(afterMultiDrag.clips.length, beforeMultiDrag.clips.length + 2);
  assert(afterMultiDrag.clips.some(clip => clip.assetId === vo1AssetId) && afterMultiDrag.clips.some(clip => clip.assetId === g1AssetId));
  await expect(timeline).toContainText('已按顺序插入 2 条素材', { timeout: 10_000 });
  // 撤销两次拖入（每次插入一步撤销）；或继续后面统一撤销。
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('Control+z');
  await poll(async () => (await view1()).clips.length === beforeMultiDrag.clips.length + 1, 'first inserted clip undone', 20_000);
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => (await view1()).clips.length === beforeMultiDrag.clips.length, 'second inserted clip undone', 20_000);
  // 清空多选。
  await pool.getByRole('button', { name: '清空', exact: true }).click();
  await expect(pool).not.toContainText('已选 2 条');
  // 智能推荐：退出推荐后保留搜索与选中项。
  await clipBlocks.filter({ hasText: 'G1_展示.mp4' }).first().click();
  await vo1Check.check();
  await search.fill('G1');
  await pool.getByTestId('pool-mode-recommended').click();
  await expect(pool.getByTestId('pool-recommendation-banner')).toBeVisible();
  await expect(pool.getByTestId('pool-recommendation-banner')).toContainText('第 2 句');
  await expect(pool.locator('article')).toHaveCount(1);
  await expect(pool.getByTestId('pool-rec-badge')).toBeVisible();
  await pool.getByTestId('pool-recommendation-show-all').click();
  await expect(pool.getByTestId('pool-mode-all')).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toHaveValue('G1');
  await expect(pool.locator('article')).toHaveCount(1);
  await pool.getByRole('button', { name: '清空素材搜索' }).click();
  await expect(pool.locator('article')).toHaveCount(2);
  await expect(vo1Check).toBeChecked();
  await pool.getByRole('button', { name: '清空', exact: true }).click();
  await expect(vo1Check).not.toBeChecked();
  // 看原片：切到原片偏好后点素材预览。
  const proxyGroup = player.getByRole('group', { name: '预览源切换' });
  await proxyGroup.getByRole('button', { name: '原片', exact: true }).click();
  await vo1Card.getByRole('button', { name: '预览', exact: true }).click();
  await expect(preview).toContainText('素材预览 · VO1_');
  const assetPreviewVideo = preview.locator('video[aria-label^="素材预览："]');
  await expect(assetPreviewVideo).toHaveAttribute('src', /\/api\/live-mixcut\/assets\/.*preview\?.*original=1/, { timeout: 10_000 });
  await expect.poll(() => assetPreviewVideo.evaluate(video => video.readyState)).toBeGreaterThan(0);
  await preview.getByRole('button', { name: '返回成片 ×' }).click();
  await expect(preview).toContainText('视频预览 · 01');
  await proxyGroup.getByRole('button', { name: '代理', exact: true }).click();
  check('R02 pool: search, folder filter, multi-select + drag 2 into timeline (undo), recommendation exit preserves search & checks, original asset preview + return');

  // ============================ R03 播放 ============================
  // 预览源切换：默认代理 preferProxy=1，切原片不带 preferProxy，再切回代理。
  const srcsProxy = await previewPlayerVideos.evaluateAll(videos => videos.map(video => video.getAttribute('src')));
  assert(srcsProxy.filter(Boolean).length > 0 && srcsProxy.filter(Boolean).every(src => src.includes('preferProxy=1')), `proxy srcs: ${JSON.stringify(srcsProxy)}`);
  await proxyGroup.getByRole('button', { name: '原片', exact: true }).click();
  await expect.poll(async () => (await previewPlayerVideos.evaluateAll(videos => videos.map(video => video.getAttribute('src'))))
    .filter(Boolean).every(src => !src.includes('preferProxy=1'))).toBe(true);
  // 原片模式实际渲染非空画面。
  const sampleCanvas = () => player.locator('canvas').first().evaluate(canvas => {
    const probe = document.createElement('canvas');
    probe.width = probe.height = 8;
    const ctx = probe.getContext('2d');
    ctx.drawImage(canvas, 0, 0, 8, 8);
    const data = ctx.getImageData(0, 0, 8, 8).data;
    let peak = 0;
    for (let i = 0; i < data.length; i += 4) peak = Math.max(peak, data[i], data[i + 1], data[i + 2]);
    return peak;
  });
  const seekTo = async bodySec => {
    const slider = player.getByRole('slider', { name: '播放位置', exact: true });
    await slider.evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(value));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, INTRO + bodySec);
  };
  await seekTo(1.0);
  await expect.poll(sampleCanvas, { timeout: 15_000 }).toBeGreaterThan(20);
  const playBtn = player.getByRole('button', { name: '播放', exact: true });
  const pauseBtn = player.getByRole('button', { name: '暂停', exact: true });
  await playBtn.click();
  await expect(pauseBtn).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => player.getByRole('slider', { name: '播放位置', exact: true }).inputValue(), { timeout: 10_000 })
    .not.toBe(String(INTRO + 1.0));
  await pauseBtn.click();
  await expect(playBtn).toBeVisible({ timeout: 10_000 });
  await proxyGroup.getByRole('button', { name: '代理', exact: true }).click();
  await expect.poll(async () => (await previewPlayerVideos.evaluateAll(videos => videos.map(video => video.getAttribute('src'))))
    .filter(Boolean).some(src => src.includes('preferProxy=1'))).toBe(true);
  // 代理模式播放推进，画面非空。
  await seekTo(0.9);
  await expect.poll(sampleCanvas, { timeout: 15_000 }).toBeGreaterThan(20);
  const proxyStart = Number(await player.getByRole('slider', { name: '播放位置', exact: true }).inputValue());
  await playBtn.click();
  await expect(pauseBtn).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => Number(await player.getByRole('slider', { name: '播放位置', exact: true }).inputValue()), { timeout: 10_000 })
    .toBeGreaterThan(proxyStart + 0.25);
  await pauseBtn.click();
  await expect(playBtn).toBeVisible({ timeout: 10_000 });
  check('R03 preview source preference: proxy -> original -> proxy switches real video src; both modes render non-empty canvas and advance playhead', { srcsProxy });

  // 配乐试听与 BGM 应用；人声/配乐/原声在统一预览中真实play（audio元素推进）。
  await inspector.getByRole('button', { name: '配音BGM', exact: true }).click();
  const musicSelect = inspector.getByRole('combobox', { name: '成片背景音乐', exact: true });
  await musicSelect.selectOption(bgmTrackId);
  const auditionBtn = inspector.getByRole('button', { name: '试听', exact: true });
  await expect(auditionBtn).toBeVisible();
  await auditionBtn.click();
  await expect(inspector.getByRole('button', { name: '停止试听', exact: true })).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => requests.some(item => item.url.includes(`/api/final-edit-bgm/${bgmTrackId}/file`)), { timeout: 10_000 }).toBe(true);
  await inspector.getByRole('button', { name: '停止试听', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '试听', exact: true })).toBeVisible({ timeout: 10_000 });
  await inspector.getByRole('button', { name: '应用 BGM 更改', exact: true }).click();
  await poll(async () => (await view1()).music.trackId === bgmTrackId, 'BGM track saved', 20_000);
  // 播放预览：人声/原声通过实际音频元素播放，BGM 元素推进。
  const anyPlayingAudio = () => page.evaluate(() => {
    const audios = [...document.querySelectorAll('audio')];
    return audios.some(audio => audio.src && !audio.paused && audio.currentTime > 0.1);
  });
  const audioSnapshot = () => page.evaluate(() => [...document.querySelectorAll('audio')]
    .filter(audio => audio.src).map(audio => ({
      src: audio.src.replace(/^https?:\/\/[^/]+/, ''), paused: audio.paused, t: audio.currentTime, volume: audio.volume,
    })));
  await seekTo(0.3);
  await playBtn.click();
  await expect(pauseBtn).toBeVisible({ timeout: 10_000 });
  await expect.poll(anyPlayingAudio, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(500);
  const audioAtSource = await audioSnapshot();
  await pauseBtn.click();
  await expect(playBtn).toBeVisible({ timeout: 10_000 });
  await seekTo(3.2);
  await playBtn.click();
  await expect(pauseBtn).toBeVisible({ timeout: 10_000 });
  await expect.poll(anyPlayingAudio, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(500);
  const audioAtNarration = await audioSnapshot();
  await pauseBtn.click();
  await expect(playBtn).toBeVisible({ timeout: 10_000 });
  const distinctAudioSources = [...new Set([...audioAtSource, ...audioAtNarration].map(audio => audio.src))];
  assert(distinctAudioSources.length >= 2, `voice and music audio sources both present: ${JSON.stringify({ audioAtSource, audioAtNarration })}`);
  assert(audioAtSource.some(audio => !audio.paused && audio.t > 0.1), 'source/narration voice audio playing at source segment');
  assert(audioAtNarration.some(audio => !audio.paused && audio.t > 0.1), 'voice/music audio playing at narration segment');
  // 音量：背景音乐 -12 / 配音 -6 保存（不擅改原声 0）。
  const setRange = async (locator, value) => locator.evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await setRange(inspector.getByRole('slider', { name: '背景音乐音量', exact: true }), -12);
  await inspector.getByRole('button', { name: '应用 BGM 更改', exact: true }).click();
  await poll(async () => (await view1()).music.gainDb === -12, 'BGM gain saved', 20_000);
  await setRange(inspector.getByRole('slider', { name: '配音音量', exact: true }), -6);
  await inspector.getByRole('button', { name: '应用配音音量', exact: true }).click();
  await poll(async () => (await view1()).narration.gainDb === -6, 'narration gain saved', 20_000);
  const gainView = await view1();
  assert.equal(gainView.music.gainDb, -12);
  assert.equal(gainView.narration.gainDb, -6);
  check('R03 audition: BGM audition request/stop, preview playback advances real audio for source/narration + BGM; BGM gain -12 and narration -6 saved', { audioAtSource, audioAtNarration });

  // ============================ R04 多轨 ============================
  const film1Row = filmRows.nth(0);
  const film2Row = filmRows.nth(1);
  // 成片显隐（眼睛）与「显示全部轨道」恢复；隐藏第一条后预览切到第二条可见成片。
  await expect(timeline.getByRole('button', { name: '隐藏此成片', exact: true })).toHaveCount(2);
  await timeline.getByRole('button', { name: '隐藏此成片', exact: true }).first().click();
  await expect(timeline.getByRole('button', { name: '显示此成片', exact: true })).toHaveCount(1);
  await expect(preview).toContainText('视频预览 · 02', { timeout: 15_000 });
  await timeline.getByRole('button', { name: '显示全部轨道', exact: true }).click();
  await expect(timeline.getByRole('button', { name: '隐藏此成片', exact: true })).toHaveCount(2);
  await expect(preview).toContainText('视频预览 · 01', { timeout: 15_000 });
  // 波形真实加载（SVG path），含原声/配音/BGM 轨。
  await expect.poll(async () => film1Row.locator('[data-waveform-status="ready"] svg path').count(), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(3);
  await film2Row.scrollIntoViewIfNeeded();
  await expect.poll(async () => film2Row.locator('[data-waveform-status="ready"] svg path').count(), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(2);
  const waveformStatuses = await timeline.locator('[data-waveform-status]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-waveform-status')));
  const audioTrackLabels = await timeline.locator('[role="group"][aria-label$="轨道"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  assert(audioTrackLabels.includes('原声轨道') && audioTrackLabels.includes('配音轨道') && audioTrackLabels.includes('背景音乐轨道'),
    `audio track labels: ${JSON.stringify(audioTrackLabels)}`);
  // 成片多选：全选 2 条，清空后再单选一条。
  await timeline.getByRole('button', { name: '全选 (2)', exact: true }).click();
  await expect(timeline.getByRole('checkbox', { name: '选择成片 1', exact: true })).toBeChecked();
  await expect(timeline.getByRole('checkbox', { name: '选择成片 2', exact: true })).toBeChecked();
  await expect(timeline.getByRole('button', { name: /通过已选\s*[（(]2[）)]/ })).toBeEnabled();
  await timeline.getByRole('checkbox', { name: '选择成片 2', exact: true }).uncheck();
  await timeline.getByRole('checkbox', { name: '选择成片 1', exact: true }).uncheck();
  // 成片行筛选。
  await timeline.getByRole('button', { name: '已确认 0', exact: true }).click();
  await expect(filmRows).toHaveCount(0);
  await expect(timeline).toContainText('还没有已确认的成片');
  await timeline.getByRole('button', { name: '待检查 2', exact: true }).click();
  await expect(filmRows).toHaveCount(2);
  await timeline.getByRole('button', { name: '全部 2', exact: true }).click();
  await expect(filmRows).toHaveCount(2);
  // 区间重复检查：多份成片共用素材即命中，聚焦提示与重复徽标可见。
  await timeline.getByRole('button', { name: '区间重复', exact: true }).click();
  await expect(timeline.getByRole('button', { name: '区间重复', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(timeline.locator('[class*="focusbar"]')).toContainText('共用在');
  await expect(timeline.locator('[class*="focusbar"]')).toContainText('复用');
  await expect(timeline.locator('[class*="clipRepeatBadge"]').first()).toBeVisible();
  await timeline.getByRole('button', { name: '全部 2', exact: true }).click();
  // 卖点包装轨道：＋卖点、双击改字、拖动移动、拖右端修剪、再加一条并删除。
  const packTrack = film1Row.getByLabel('卖点包装轨道');
  await expect(packTrack).toBeVisible();
  const addPoint = packTrack.getByRole('button', { name: '＋卖点', exact: true });
  await addPoint.click();
  await poll(async () => (await view1()).packaging?.pointCues?.length === 1, 'packaging point cue added', 20_000);
  const firstCue = packTrack.locator('[data-point-cue]').first();
  await expect(firstCue).toContainText('新卖点');
  await firstCue.dblclick();
  const pointInput = packTrack.getByRole('textbox', { name: '卖点文字', exact: true });
  await expect(pointInput).toBeVisible();
  await pointInput.fill('矩阵包装卖点');
  await pointInput.press('Enter');
  await poll(async () => (await view1()).packaging?.pointCues?.[0]?.text === '矩阵包装卖点', 'packaging cue text renamed', 20_000);
  await expect(packTrack).toHaveAttribute('aria-busy', 'false', { timeout: 10_000 });
  await page.waitForTimeout(500);
  const cueBeforeMove = (await view1()).packaging.pointCues[0];
  const chipBox = await firstCue.boundingBox();
  assert(chipBox, 'packaging chip box');
  await page.mouse.move(chipBox.x + chipBox.width / 2, chipBox.y + chipBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(chipBox.x + chipBox.width / 2 - 42, chipBox.y + chipBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await poll(async () => (await view1()).packaging.pointCues[0].startSec < cueBeforeMove.startSec, 'packaging cue moved left by mouse', 20_000);
  await expect(packTrack).toHaveAttribute('aria-busy', 'false', { timeout: 10_000 });
  await page.waitForTimeout(400);
  const cueAfterMove = (await view1()).packaging.pointCues[0];
  assert(Math.abs((cueAfterMove.endSec - cueAfterMove.startSec) - (cueBeforeMove.endSec - cueBeforeMove.startSec)) < 1e-6,
    'move keeps cue length');
  const rightHandle = packTrack.getByLabel('修剪卖点结束').first();
  const handleBox = await rightHandle.boundingBox();
  assert(handleBox, 'packaging right handle box');
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 - 18, handleBox.y + handleBox.height / 2, { steps: 6 });
  await page.mouse.up();
  await poll(async () => (await view1()).packaging.pointCues[0].endSec < cueAfterMove.endSec, 'packaging cue end trimmed by mouse', 20_000);
  await addPoint.click();
  await poll(async () => (await view1()).packaging?.pointCues?.length === 2, 'second packaging point added', 20_000);
  // 新增后轨道按 revision 重挂载，点第二条卖点选中再删除。
  await packTrack.locator('[data-point-cue]').nth(1).click();
  await expect(packTrack.getByRole('button', { name: '删除卖点', exact: true })).toBeVisible({ timeout: 10_000 });
  await packTrack.getByRole('button', { name: '删除卖点', exact: true }).click();
  await poll(async () => (await view1()).packaging?.pointCues?.length === 1, 'packaging point deleted', 20_000);
  const cueAfterTrim = (await view1()).packaging.pointCues[0];
  check('R04 tracks: film eye hide/switch preview/restore all; real waveform SVG ready; film multi-select; row filters; interval repeat check; packaging track add/rename/drag/trim/delete', {
    waveformStatuses, audioTrackLabels, cueAfterTrim,
  });

  // ============================ R05 鼠标剪辑 / 缩放 / 磁吸 ============================
  // 缩放键盘 +/-（空白焦点）与输入框守卫（R06）。
  const zoomSlider = timeline.getByRole('slider', { name: '时间轴缩放', exact: true });
  await expect(zoomSlider).toHaveValue('60');
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('+');
  await expect(zoomSlider).toHaveValue('70');
  await page.keyboard.press('-');
  await expect(zoomSlider).toHaveValue('60');
  await search.focus();
  await page.keyboard.press('+');
  await expect(zoomSlider).toHaveValue('60');
  await expect(search).toHaveValue('+');
  await pool.getByRole('button', { name: '清空素材搜索' }).click();
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  // Alt 临时关闭不改工具/磁吸开关。
  const snapBtn = timeline.getByTitle(/磁吸对齐 \(N\)/);
  const selectToolBtn = timeline.getByTitle(/选择工具 \(V\)/);
  const splitToolBtn = timeline.getByTitle(/分割工具 \(B\)/);
  const snapInitial = await snapBtn.getAttribute('aria-pressed');
  await page.keyboard.press('Alt+n');
  await expect(snapBtn).toHaveAttribute('aria-pressed', snapInitial);
  await page.keyboard.press('Alt+b');
  await expect(splitToolBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(selectToolBtn).toHaveAttribute('aria-pressed', 'true');

  const clip1Before = (await view1()).clips.find(clip => clip.assetId === g1AssetId);
  assert(clip1Before, 'G1 clip exists');
  const g1Block = film1Row.locator('div[class*="clipBlock"]').filter({ hasText: 'G1_展示.mp4' }).first();
  await expect(g1Block).toBeVisible();
  // 鼠标拖右端修剪出点（真实 pointer 拖拽 + 保存回读）。
  const rightTrim = g1Block.locator('[class*="trimHandleRight"]');
  const trimBox = await rightTrim.boundingBox();
  assert(trimBox, 'trim handle box');
  await page.mouse.move(trimBox.x + trimBox.width / 2 + 3, trimBox.y + trimBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(trimBox.x + trimBox.width / 2 + 27, trimBox.y + trimBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await poll(async () => {
    const clip = (await view1()).clips.find(item => item.clipId === clip1Before.clipId);
    return clip && clip.sourceEndUs > clip1Before.sourceEndUs && clip.timelineStartUs === clip1Before.timelineStartUs;
  }, 'mouse trim extends G1 source/timeline end', 20_000);
  const trimmedClip = (await view1()).clips.find(item => item.clipId === clip1Before.clipId);
  const trimmedEnd = trimmedClip.timelineEndUs;
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => {
    const clip = (await view1()).clips.find(item => item.clipId === clip1Before.clipId);
    return clip.sourceEndUs === clip1Before.sourceEndUs && clip.sourceStartUs === clip1Before.sourceStartUs;
  }, 'Ctrl+Z restores mouse trim', 20_000);
  // 制造间隙：在 G1 中部 Ctrl+B 分割 → 删除右半（保留空位）→ 把左半向右拖入空位（成功保存）→
  // 依次撤销移动、删除、分割，回到原始两条相邻片段。
  const beforeGapSplit = (await view1()).clips.length;
  await seekTo(4.2);
  await page.waitForTimeout(300);
  await g1Block.click();
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('Control+b');
  await poll(async () => (await view1()).clips.length === beforeGapSplit + 1, 'Ctrl+B splits G1 for gap setup', 20_000);
  // 分割后保留原 id 的左半与新建 manual id 的右半；等 DOM 真的出现两块后再点右半删除。
  const g1Halves = film1Row.locator('div[class*="clipBlock"]').filter({ hasText: 'G1_展示.mp4' });
  await expect(g1Halves).toHaveCount(2, { timeout: 15_000 });
  const rightHalfBox = await g1Halves.last().boundingBox();
  assert(rightHalfBox, 'right G1 half box');
  await page.mouse.click(rightHalfBox.x + rightHalfBox.width / 2, rightHalfBox.y + rightHalfBox.height / 2);
  await page.waitForTimeout(600);
  await expect(film1Row.locator('div[class*="clipBlockSelected"]')).toHaveCount(1);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('Delete');
  await poll(async () => (await view1()).clips.length === beforeGapSplit, 'Delete removes right G1 half leaving a gap', 20_000);
  await page.waitForTimeout(500);
  const g1BoxBody = await g1Block.boundingBox();
  assert(g1BoxBody, 'clip body box');
  const bodyX = g1BoxBody.x + g1BoxBody.width / 2;
  const bodyY = g1BoxBody.y + g1BoxBody.height / 2;
  const clipBeforeMove = (await view1()).clips.find(item => item.assetId === g1AssetId);
  assert(clipBeforeMove, 'G1 left half exists');
  await page.mouse.move(bodyX, bodyY);
  await page.mouse.down();
  await page.mouse.move(bodyX + 30, bodyY, { steps: 8 });
  await page.mouse.up();
  await poll(async () => {
    const clip = (await view1()).clips.find(item => item.clipId === clipBeforeMove.clipId);
    return clip.timelineStartUs > clipBeforeMove.timelineStartUs && clip.sourceStartUs === clipBeforeMove.sourceStartUs
      && clip.sourceEndUs === clipBeforeMove.sourceEndUs;
  }, 'mouse move shifts G1 into gap and keeps source range', 20_000);
  const movedClip = (await view1()).clips.find(item => item.clipId === clipBeforeMove.clipId);
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => {
    const clip = (await view1()).clips.find(item => item.clipId === clipBeforeMove.clipId);
    return clip.timelineStartUs === clipBeforeMove.timelineStartUs;
  }, 'Ctrl+Z restores moved G1 position', 20_000);
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => (await view1()).clips.length === beforeGapSplit + 1, 'Ctrl+Z restores deleted G1 right half', 20_000);
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => (await view1()).clips.length === beforeGapSplit, 'Ctrl+Z undoes gap setup split', 20_000);
  await page.waitForTimeout(600);
  await seekTo(0);
  // Escape 取消进行中的拖动，不落数据。
  await page.mouse.move(bodyX, bodyY);
  await page.mouse.down();
  await page.mouse.move(bodyX + 45, bodyY, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.move(bodyX + 90, bodyY, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  assert.equal((await view1()).clips.find(item => item.clipId === clip1Before.clipId).timelineStartUs,
    clip1Before.timelineStartUs, 'Escape cancels drag before save');
  // 相邻片段：把 G1 拖过前一片段中心会破坏原声/配音对应，服务端 409 拒绝并提示，时间轴保持原状。
  const beforeConflict = await view1();
  const dialogCountBefore = dialogs.length;
  await page.mouse.move(bodyX, bodyY);
  await page.mouse.down();
  await page.mouse.move(bodyX - 220, bodyY, { steps: 14 });
  await page.mouse.up();
  await poll(async () => dialogs.slice(dialogCountBefore).some(dialog => dialog.type === 'alert' && dialog.message.includes('原声与配音发生重叠')),
    'adjacent conflicting reorder rejected with alert', 15_000);
  await page.waitForTimeout(600);
  const afterConflict = await view1();
  assert.deepEqual(afterConflict.clips.map(clip => [clip.clipId, clip.timelineStartUs, clip.timelineEndUs]),
    beforeConflict.clips.map(clip => [clip.clipId, clip.timelineStartUs, clip.timelineEndUs]),
    'rejected conflicting reorder preserves all clip positions');
  // 分割工具：点击片段内部切开；再撤销恢复。
  await splitToolBtn.click();
  await expect(splitToolBtn).toHaveAttribute('aria-pressed', 'true');
  const splitClickBox = await g1Block.boundingBox();
  assert(splitClickBox, 'split click box');
  const beforeSplitCount = (await view1()).clips.length;
  await page.mouse.click(splitClickBox.x + splitClickBox.width / 2, splitClickBox.y + splitClickBox.height / 2);
  await poll(async () => (await view1()).clips.length === beforeSplitCount + 1, 'split tool click splits clip', 20_000);
  await selectToolBtn.click();
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await poll(async () => (await view1()).clips.length === beforeSplitCount, 'Ctrl+Z undoes split tool cut', 20_000);

  // 磁吸与 Alt 临时关闭：拖播放头到相邻切点附近 3px。
  await page.waitForTimeout(500);
  await seekTo(0);
  await page.waitForTimeout(300);
  const playheadHandle = timeline.locator('[class*="globalPlayheadHandle"]');
  const handleBox0 = await playheadHandle.boundingBox();
  assert(handleBox0, 'playhead handle box');
  const startHX = handleBox0.x + handleBox0.width / 2;
  const startHY = handleBox0.y + Math.min(10, handleBox0.height / 2);
  const candidateSec = Math.min(...(await view1()).clips.map(clip => clip.timelineStartUs).filter(sec => sec > 0)) / 1e6;
  assert(candidateSec > 0, 'clip boundary candidate exists');
  const zoomPx = 60;
  const rulerBox = await timeline.locator('[class*="rulerTrack"]').first().boundingBox();
  assert(rulerBox, 'timeline ruler box');
  const snapTargetX = rulerBox.x + candidateSec * zoomPx - 3;
  await page.mouse.move(startHX, startHY);
  await page.mouse.down();
  await page.mouse.move(snapTargetX, startHY, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const snappedValue = Number(await player.getByRole('slider', { name: '播放位置', exact: true }).inputValue()) - INTRO;
  assert(Math.abs(snappedValue - candidateSec) < 0.025, `snap playhead to ${candidateSec}s, got ${snappedValue}`);
  // Alt 临时关闭磁吸：落在 +3px（≈ +0.05s）而不吸附。
  await seekTo(0);
  await page.waitForTimeout(300);
  const handleBoxAlt = await playheadHandle.boundingBox();
  assert(handleBoxAlt, 'playhead handle box alt');
  const altHX = handleBoxAlt.x + handleBoxAlt.width / 2;
  const altHY = handleBoxAlt.y + Math.min(10, handleBoxAlt.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.move(altHX, altHY);
  await page.mouse.down();
  await page.mouse.move(snapTargetX, altHY, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForTimeout(300);
  const unsnappedValue = Number(await player.getByRole('slider', { name: '播放位置', exact: true }).inputValue()) - INTRO;
  assert(Math.abs(unsnappedValue - (candidateSec - 3 / zoomPx)) < 0.03 && Math.abs(unsnappedValue - candidateSec) > 0.02,
    `Alt drag bypasses snap: expected ~${candidateSec - 3 / zoomPx}, got ${unsnappedValue}`);
  await seekTo(0);
  check('R05/R06 mouse editing: trim handle, track-drop gap clip + mouse move into gap + undo, Escape cancel, conflicting adjacent reorder rejected with state preserved, split tool + undo, zoom +/- keys with input guard, Alt guard, playhead snap & Alt snap-off', {
    trimmedEnd, snappedValue, unsnappedValue,
    movedStart: { before: clipBeforeMove.timelineStartUs, after: movedClip.timelineStartUs },
    conflictingReorder: { dialogs: dialogs.slice(dialogCountBefore), clipsPreserved: afterConflict.clips.map(clip => clip.clipId) },
  });

  // ============================ R09 属性（字幕样式/字体、包装锁定与恢复、改字不改发声） ============================
  // 刷新一次：验证此前所有保存的编辑在刷新后回读。
  const beforeReload = await view1();
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(filmRows).toHaveCount(2);
  const afterReload = await view1();
  for (const key of ['editRevision', 'clips', 'subtitleCues', 'audioPlan', 'narration', 'music', 'packaging']) {
    assert.deepEqual(afterReload[key], beforeReload[key], `${key} read back after reload`);
  }
  // 选第一条成片第一句字幕，修改完整字幕样式与字体。
  const defaultStyleBefore = (await view1()).subtitleStyle;
  const cue1 = film1Row.locator('[data-subtitle-cue-id]').first();
  await cue1.click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await expect(inspector).toContainText('批次默认');
  const fontTrigger = inspector.getByRole('button', { name: '字幕样式字体', exact: true });
  const oldFontLabel = (await fontTrigger.innerText()).trim();
  await fontTrigger.click();
  const fontDialog = page.getByRole('dialog', { name: '字幕样式字体选择', exact: true });
  await expect(fontDialog).toBeVisible({ timeout: 10_000 });
  const fontOption = fontDialog.locator('button[data-font-control="select"]:not([disabled]):not([aria-label*="（当前）"])').first();
  const fontOptionAvailable = await fontOption.isVisible().catch(() => false);
  let pickedFont = null;
  if (fontOptionAvailable) {
    pickedFont = await fontOption.getAttribute('aria-label');
    await fontOption.click();
    await expect.poll(async () => (await fontTrigger.innerText()).trim(), { timeout: 10_000 }).not.toBe(oldFontLabel);
  }
  if (await fontDialog.isVisible().catch(() => false)) await page.keyboard.press('Escape');
  const setColor = async (locator, value) => locator.evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await setRange(inspector.getByRole('slider', { name: '字号', exact: true }), 44);
  await setRange(inspector.getByRole('slider', { name: '缩放', exact: true }), 1.15);
  await setRange(inspector.getByRole('slider', { name: '横向位置', exact: true }), 0.42);
  await setRange(inspector.getByRole('slider', { name: '纵向位置', exact: true }), 0.76);
  await setRange(inspector.getByRole('slider', { name: '文字框宽度', exact: true }), 880);
  await setColor(inspector.getByLabel('字幕样式文字颜色', { exact: true }), '#ffee00');
  await inspector.getByRole('combobox', { name: '字幕样式对齐', exact: true }).selectOption('right');
  await inspector.getByRole('checkbox', { name: '字幕样式斜体', exact: true }).check();
  const strokeCheck = inspector.getByRole('checkbox', { name: '字幕样式描边', exact: true });
  if (!(await strokeCheck.isChecked())) await strokeCheck.check();
  await setColor(inspector.getByLabel('字幕样式描边颜色', { exact: true }), '#112233');
  await setRange(inspector.getByRole('slider', { name: '粗细', exact: true }), 5);
  const shadowCheck = inspector.getByRole('checkbox', { name: '字幕样式阴影', exact: true });
  if (!(await shadowCheck.isChecked())) await shadowCheck.check();
  await setColor(inspector.getByLabel('字幕样式阴影颜色', { exact: true }), '#223344');
  await setRange(inspector.getByRole('slider', { name: '不透明度', exact: true }), 0.5);
  await setRange(inspector.getByRole('slider', { name: '模糊', exact: true }), 4);
  await setRange(inspector.getByRole('slider', { name: '距离', exact: true }), 8);
  await setRange(inspector.getByRole('slider', { name: '角度', exact: true }), 60);
  await inspector.getByRole('button', { name: '应用字幕样式', exact: true }).click();
  await poll(async () => (await view1()).subtitleStyleOverride === true, 'subtitle style override saved', 25_000);
  const styled = (await view1()).subtitleStyle;
  assert.equal(styled.fontSizePx, 44);
  assert.equal(styled.scale, 1.15);
  assert.equal(styled.x, 0.42);
  assert.equal(styled.y, 0.76);
  assert.equal(styled.boxWidthPx, 880);
  assert.equal(String(styled.color).toLowerCase(), '#ffee00');
  assert.equal(styled.align, 'right');
  assert.equal(styled.italic, true);
  assert.equal(styled.stroke.enabled, true);
  assert.equal(String(styled.stroke.color).toLowerCase(), '#112233');
  assert.equal(styled.stroke.widthPx, 5);
  assert.equal(styled.shadow.enabled, true);
  assert.equal(String(styled.shadow.color).toLowerCase(), '#223344');
  assert.equal(styled.shadow.opacity, 0.5);
  assert.equal(styled.shadow.blurPx, 4);
  assert.equal(styled.shadow.distancePx, 8);
  assert.equal(styled.shadow.angleDeg, 60);
  if (pickedFont) assert.notEqual(styled.fontFamily, defaultStyleBefore.fontFamily, `font changed to ${pickedFont}`);
  const film2AfterStyle = await view2();
  assert.equal(film2AfterStyle.subtitleStyleOverride, false, 'single film style override does not affect other film');
  // 刷新后样式保留并显示「本片覆盖」，然后恢复批次默认。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await filmRows.nth(0).locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await expect(inspector).toContainText('本片覆盖');
  assert.equal(Number(await inspector.getByRole('slider', { name: '字号', exact: true }).inputValue()), 44);
  await inspector.getByRole('button', { name: '恢复批次默认', exact: true }).click();
  await poll(async () => (await view1()).subtitleStyleOverride === false, 'subtitle style reset to batch default', 25_000);
  await expect(inspector).toContainText('批次默认');
  check('R09 subtitle style: full fields + real font picker change saved; per-film override read back after reload; other film untouched; restore batch default', {
    savedFont: styled.fontFamily, pickedFont, oldFontLabel,
  });

  // 单条包装覆盖 -> 自动锁定 -> 批量重新分配跳过锁定项/解锁后恢复。
  await inspector.getByRole('button', { name: '包装', exact: true }).click();
  // 回归：锁定区与包装编辑器是同级组件，必须各自唯一；曾因两组件共享同一 React key
  // 导致每次提交泄漏一个新的 fieldset（多个同名「锁定包装」checkbox、旧闭包修订号）。
  await expect(inspector.locator('fieldset').filter({ hasText: '保留这条的效果' })).toHaveCount(1);
  await expect(inspector.getByRole('checkbox', { name: '锁定包装', exact: true })).toHaveCount(1);
  await expect(inspector.getByRole('checkbox', { name: '锁定封面', exact: true })).toHaveCount(1);
  const pkgBefore = (await view1()).packaging;
  const pkgTitles = { 'overlay-poster': 'f1 花字种草', 'overlay-journal': 'f2 手账拼贴', 'overlay-minimal': 'f3 极简高级', 'overlay-variety': 'f4 综艺撕纸' };
  const alternateTemplate = pkgBefore.template === 'overlay-poster' ? 'overlay-journal' : 'overlay-poster';
  const film2PkgBefore = (await view2()).packaging;
  await inspector.getByRole('radio').filter({ hasText: pkgTitles[alternateTemplate] }).click();
  await poll(async () => (await view1()).packaging.template === alternateTemplate, 'single film packaging template changed', 25_000);
  assert.equal((await view1()).presentationLocks.packaging, true, 'manual packaging change locks packaging');
  assert.equal((await view2()).packaging.template, film2PkgBefore.template, 'single film packaging change does not affect other film');
  // 模板切换触发多次重新提交后，锁定区仍只有一个（不泄漏重复 fieldset）。
  await expect(inspector.locator('fieldset').filter({ hasText: '保留这条的效果' })).toHaveCount(1);
  await expect(inspector.getByRole('checkbox', { name: '锁定包装', exact: true })).toHaveCount(1);
  await expect(inspector.getByRole('checkbox', { name: '锁定封面', exact: true })).toHaveCount(1);
  const lockPackaging = inspector.getByRole('checkbox', { name: '锁定包装', exact: true });
  await expect(lockPackaging).toBeChecked();
  // 锁定状态下批量重新分配：film1 包装被跳过不变，film2 未锁定包装重新分配。
  // 注意：film1 只锁了包装、封面仍未锁，因此服务端可只重分配封面并推进 editRevision；
  // 断言锁定部分（packaging 配置与锁定位）逐字不变，其余变化只能落在封面/呈现上。
  const film1BeforeReassign = await view1();
  await expect(inspector.getByRole('button', { name: '恢复默认文案', exact: true })).toBeVisible();
  // 用页面顶部的批量重分配入口（同一工作区）。
  const batchReassign = page.getByRole('button', { name: /本批重新分配未锁定项/ });
  await expect(batchReassign).toBeVisible();
  await batchReassign.click();
  await poll(async () => (await view2()).packaging.template !== film2PkgBefore.template, 'unlocked film2 packaging reassigned', 25_000);
  const film1AfterReassign = await view1();
  assert.equal(film1AfterReassign.packaging.template, alternateTemplate, 'locked film1 packaging skipped by batch reassign');
  assert.deepEqual(film1AfterReassign.packaging, film1BeforeReassign.packaging, 'locked film1 packaging config byte-identical after reassign');
  assert.equal(film1AfterReassign.presentationLocks.packaging, true, 'film1 packaging lock persists after reassign');
  const film2AfterReassign = (await view2()).packaging.template;
  // 两项都锁：整条被跳过，editRevision 不再变化，而另一条未锁成片仍被重新分配。
  const lockCover = inspector.getByRole('checkbox', { name: '锁定封面', exact: true });
  if (!(await lockCover.isChecked())) await lockCover.check();
  await poll(async () => (await view1()).presentationLocks.cover === true, 'cover lock set for film1', 20_000);
  await page.waitForTimeout(500);
  const fullyLockedBefore = await view1();
  await batchReassign.click();
  await poll(async () => (await view2()).packaging.template !== film2AfterReassign, 'film2 reassigned again while film1 fully locked', 25_000);
  const fullyLockedAfter = await view1();
  assert.equal(fullyLockedAfter.editRevision, fullyLockedBefore.editRevision, 'fully locked film1 untouched (editRevision unchanged) by batch reassign');
  assert.deepEqual(fullyLockedAfter.packaging, fullyLockedBefore.packaging, 'fully locked film1 packaging unchanged');
  // 解锁后再批量重分配：film1 包装被换回另一模板。
  await lockPackaging.uncheck();
  await poll(async () => (await view1()).presentationLocks.packaging === false, 'packaging lock released', 20_000);
  await page.waitForTimeout(400);
  await batchReassign.click();
  await poll(async () => (await view1()).packaging.template !== alternateTemplate, 'unlocked film1 packaging reassigned to batch alternate', 25_000);
  // 等检查器收到重分配后的新视图（模板 radio 回读 + 新修订），再点单条保存，避免拿旧 editRevision。
  await expect(inspector.getByRole('radio').filter({ hasText: pkgTitles[pkgBefore.template] }))
    .toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
  await page.waitForTimeout(400);
  // 恢复默认文案（清空单条 varsOverrides）。
  // 注意：arrangement 视图会把批次默认文案合并进 varsOverrides，空对象读回来也非空；
  // 因此先用同一 set_packaging 编辑端点写入一条真实的单条文案覆盖，再点界面「恢复默认文案」验证覆盖被清掉。
  const defaultsBeforeRestore = (await view1()).packaging.varsOverrides;
  const seedView = await view1();
  const seededConfig = { ...seedView.packaging, varsOverrides: { ...defaultsBeforeRestore, point1: '矩阵临时覆盖卖点' } };
  const seededResult = await fixture.request(`${c.base}/outputs/${plan1}/clips${c.q}`, {
    type: 'set_packaging', config: seededConfig, reextract: false,
    expectedEditRevision: seedView.editRevision, expectedOutputVersionId: seedView.outputVersionId,
  }, 'POST');
  assert.equal(seededResult.changed, true, 'seeded single-film packaging var override');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(filmRows).toHaveCount(2);
  const afterSeedView = await view1();
  assert.equal(afterSeedView.packaging.varsOverrides.point1, '矩阵临时覆盖卖点', 'seeded override visible in arrangement view');
  await inspector.getByRole('button', { name: '包装', exact: true }).click();
  const restoreCopyBtn = inspector.getByRole('button', { name: '恢复默认文案', exact: true });
  await expect(restoreCopyBtn).toBeVisible();
  await restoreCopyBtn.click();
  await poll(async () => (await view1()).packaging.varsOverrides?.point1 === defaultsBeforeRestore.point1, 'packaging vars restored to default', 25_000);
  assert.notEqual((await view1()).packaging.varsOverrides.point1, '矩阵临时覆盖卖点', 'single-film vars override cleared by restore-default-copy');
  check('R09 packaging: batch random assignment, single-film template override auto-locks, batch reassign skips locked film and updates unlocked film, unlock reassigns, restore default copy', {
    pkgBefore: pkgBefore.template, film2PkgBefore: film2PkgBefore.template, alternateTemplate,
  });

  // 字幕改字不擅改发声：改第一句字幕为「三二一坐得稳」（无句号，触发红色自检口令），
  // 同时对比全部音频事实、TTS 调用数与朗读 URL 不变。
  await filmRows.nth(0).locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  const audioBefore = await view1();
  const ttsCallsBefore = fixture.calls.filter(call => call.kind === 'tts').length;
  const textarea = inspector.locator('textarea').first();
  await textarea.fill('三二一坐得稳');
  await textarea.press('Tab');
  await poll(async () => (await view1()).subtitleCues[0].text === '三二一坐得稳', 'subtitle text edit saved', 25_000);
  const audioAfter = await view1();
  for (const key of ['audioPlan', 'narration', 'music']) {
    assert.deepEqual(audioAfter[key], audioBefore[key], `${key} unchanged by subtitle text edit`);
  }
  // formulaPreview.audioTimeline 的 revisionId 是 outputVersionId:editRevision:N 缓存键，随本次编辑推进；
  // 实际发声内容（voiceTrack.contentHash/url、clips 的媒体/区间/增益、bodyDurationUs）必须逐字不变。
  const audioTimelineContent = timelineValue => {
    if (!timelineValue) return timelineValue;
    const content = { ...timelineValue };
    delete content.revisionId;
    return content;
  };
  assert.deepEqual(audioTimelineContent(audioAfter.formulaPreview.audioTimeline),
    audioTimelineContent(audioBefore.formulaPreview.audioTimeline),
    'formulaPreview.audioTimeline content (source/narration voice hashes, clips, gains, durations) unchanged by subtitle text edit');
  assert.notEqual(audioAfter.formulaPreview.audioTimeline.revisionId, audioBefore.formulaPreview.audioTimeline.revisionId,
    'audioTimeline revision key advances with editRevision only');
  assert.equal(audioAfter.formulaPreview.audioTimeline.voiceTrack.contentHash,
    audioBefore.formulaPreview.audioTimeline.voiceTrack.contentHash, 'voice track content hash unchanged');
  assert.equal(fixture.calls.filter(call => call.kind === 'tts').length, ttsCallsBefore, 'no TTS re-synthesis triggered by subtitle text edit');
  await poll(async () => (await view1()).reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'red' && issue.code === 'source_clapper'),
    'red self-check source_clapper appears after clapper subtitle edit', 20_000);
  const redIssues = (await view1()).reviewContext.issues.filter(issue => issue.kind === 'self_check' && issue.tone === 'red');
  check('R09 subtitle text edit does not change audio: deep-equal audioPlan/narration/music/formulaPreview.audioTimeline, no new TTS calls; red self-check source_clapper surfaced', {
    audioPlanClips: audioAfter.audioPlan?.clips?.length, audioTimelineClips: audioAfter.formulaPreview?.audioTimeline?.clips?.length,
    ttsCallsBefore, redIssues: redIssues.map(issue => ({ code: issue.code, message: issue.message, tone: issue.tone })),
  });

  // ============================ R11 审核/红黄自检 ============================
  // 第二份成片：先把字幕改成单字「床」验证黄色 single_char_subtitle 呈现（该条只有一条字幕，
  // 单字同时会撞上「末尾单字口令」的红色清洗规则），随后恢复原字幕清掉红色，
  // 再用一首 0.2s 短配乐（短于 0.4s 响度测量下限）触发只属于黄色的 unleveled_music，得到「无红有黄」的成片。
  await filmRows.nth(1).click();
  await expect(inspector).toContainText('成片 02', { timeout: 10_000 });
  const film2OriginalCue = (await view2()).subtitleCues[0].text;
  assert(film2OriginalCue.length > 1, 'film2 original cue text captured');
  await filmRows.nth(1).locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await inspector.locator('textarea').first().fill('床');
  await page.waitForTimeout(300);
  await inspector.locator('textarea').first().press('Tab');
  await poll(async () => {
    const arr = await view2();
    return arr.subtitleCues[0].text === '床' && arr.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'yellow' && issue.code === 'single_char_subtitle');
  }, 'yellow self-check single_char_subtitle on film2', 25_000);
  // 恢复原字幕（真实 UI 改回并失焦保存），红色口令提示与单字黄标应消失。
  await inspector.locator('textarea').first().fill(film2OriginalCue);
  await page.waitForTimeout(300);
  await inspector.locator('textarea').first().press('Tab');
  let restoreCheck = null;
  for (let attempt = 0; attempt < 50; attempt++) {
    const arr = await view2();
    restoreCheck = { text: arr.subtitleCues[0].text, issues: arr.reviewContext?.issues?.map(issue => ({ kind: issue.kind, tone: issue.tone, code: issue.code })) };
    if (arr.subtitleCues[0].text === film2OriginalCue
      && !arr.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'red')
      && !arr.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.code === 'single_char_subtitle')) break;
    await page.waitForTimeout(500);
  }
  assert.equal(restoreCheck.text, film2OriginalCue, 'film2 subtitle restored to original text');
  assert.equal(restoreCheck.issues.some(issue => issue.kind === 'self_check' && issue.tone === 'red'), false, `film2 red cleared after revert: ${JSON.stringify(restoreCheck.issues)}`);
  assert.equal(restoreCheck.issues.some(issue => issue.kind === 'self_check' && issue.code === 'single_char_subtitle'), false, 'film2 single-char yellow cleared after revert');
  // 仅黄色：选 0.2s 短配乐并应用 → 响度 too_short → yellow unleveled_music，无红色自检。
  await inspector.getByRole('button', { name: '配音BGM', exact: true }).click();
  await inspector.getByRole('combobox', { name: '成片背景音乐', exact: true }).selectOption(shortBgmTrackId);
  await inspector.getByRole('button', { name: '应用 BGM 更改', exact: true }).click();
  await poll(async () => {
    const arr = await view2();
    return arr.music.trackId === shortBgmTrackId
      && arr.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'yellow' && issue.code === 'unleveled_music')
      && !arr.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'red');
  }, 'film2 yellow-only unleveled_music from too-short BGM, no red', 30_000);
  const film2Review = await view2();
  assert.equal(film2Review.reviewContext?.issues?.some(issue => issue.kind === 'self_check' && issue.tone === 'red'), false,
    `film2 yellow-only review has no red self-check: ${JSON.stringify(film2Review.reviewContext?.issues)}`);
  // 红/黄行筛选出现且各定位一条。
  const redFilter = timeline.getByRole('button', { name: /^有红色 / });
  const yellowFilter = timeline.getByRole('button', { name: /^有黄色 / });
  await expect(redFilter).toBeVisible();
  await expect(yellowFilter).toBeVisible();
  await redFilter.click();
  await expect(filmRows).toHaveCount(1);
  await yellowFilter.click();
  await expect(filmRows).toHaveCount(1);
  await timeline.getByRole('button', { name: '全部 2', exact: true }).click();
  await expect(filmRows).toHaveCount(2);
  // 批量全选通过：红色成片不参加批量通过，无红色的第二条（即使有黄色）仍通过。
  await timeline.getByRole('button', { name: '全选 (2)', exact: true }).click();
  await timeline.getByRole('button', { name: /通过已选\s*[（(]2[）)]/ }).click();
  await poll(async () => {
    const cards = (await fixture.request(`${c.base}/workspace${c.q}`)).cards;
    return cards.find(card => card.planId === plan2)?.approved === true;
  }, 'film2 (yellow) approved while red film1 excluded from batch', 25_000);
  assert.equal((await fixture.request(`${c.base}/workspace${c.q}`)).cards.find(card => card.planId === plan1)?.approved, false,
    'red film1 not approved by batch select-all');
  await expect(page.locator('body')).toContainText('有 1 个红色自检项，未参加批量通过', { timeout: 10_000 });
  // 单独点红色成片的「确认这条」弹原生确认并明示红色自检；取消后不通过。
  await filmRows.nth(0).click();
  await expect(inspector).toContainText('成片 01', { timeout: 10_000 });
  await preview.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => dialogs.some(dialog => dialog.type === 'confirm' && dialog.message.includes('红色自检项')), 'single red approval requires explicit confirm', 15_000);
  await page.waitForTimeout(500);
  const reviewCards = (await fixture.request(`${c.base}/workspace${c.q}`)).cards;
  assert.equal(reviewCards.find(card => card.planId === plan1)?.approved, false, 'dismissed red confirm leaves film1 unapproved');
  assert.equal(reviewCards.find(card => card.planId === plan2)?.approved, true, 'other film remains independently approved');
  check('R11 review/self-check: red source_clapper + yellow single_char_subtitle surfaced and cleared on revert; yellow-only unleveled_music from too-short BGM; red/yellow row filters work; batch select-all approves yellow film2 but rejects red film1 with explicit message; single red confirm dialog presented and dismissed', {
    redIssues: redIssues.map(issue => issue.code), yellowIssues: ['single_char_subtitle', 'unleveled_music'],
    film2FinalIssues: (await view2()).reviewContext?.issues?.map(issue => ({ kind: issue.kind, tone: issue.tone, code: issue.code })),
    dialogs: dialogs.slice(-3),
  });

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  report.calls = fixture.calls.map(call => ({ kind: call.kind }));
  report.pageErrors = pageErrors;
  report.dialogs = dialogs;
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log('PASS editor matrix part 1', JSON.stringify({ evidence, checks: report.checks.length }));
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\nDIALOGS=${JSON.stringify(dialogs)}\nCLIP_RESPONSES=${JSON.stringify(clipResponses)}\nCLIP_REQUESTS=${JSON.stringify(clipRequests)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await fixture.close().catch(() => {});
}

