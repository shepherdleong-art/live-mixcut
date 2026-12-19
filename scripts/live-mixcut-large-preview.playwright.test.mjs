// 票 07：生产构建 + 临时数据根 + 真实视频，验证大预览、连续浏览和响应式布局。
import { skipFirstPreviewProxyPrompt } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-preview-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_PREVIEW_EVIDENCE || 'outputs/verification/07-preview');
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

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env,
      ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root,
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
  await stopTestServer(server, origin);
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

async function screenshot(name) {
  await page.screenshot({ path: path.join(evidence, name), animations: 'disabled' });
}

async function assertCategoryControlsAccessible(label) {
  const viewport = page.viewportSize();
  assert(viewport, '缺少 Playwright 视口');
  for (const name of ['钩子开头', '痛点开头', '口播开头', '卖点过程验证', '体验过程验证', '促销结尾', '氛围结尾']) {
    const checkbox = page.getByRole('checkbox', { name, exact: true }).last();
    await checkbox.scrollIntoViewIfNeeded();
    await expect(checkbox).toBeVisible();
    const box = await checkbox.boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= viewport.height + 0.5,
      `${label} 下「${name}」不在可访问视口：${JSON.stringify(box)}，视口高 ${viewport.height}`);
  }
}

const ffmpeg = (await import('ffmpeg-static')).default;
const filenames = [
  'G1_钩子_悬念-抗造_抖快.mp4',
  'P2_体验过程_材质-布艺_小红书.mp4',
  'IMG_20261113_原始原片.mp4',
  'G3_卖点过程_卖点验证.mp4',
];
const colors = ['blue', 'green', 'orange', 'purple'];
const files = [];
for (const [index, filename] of filenames.entries()) {
  const file = path.join(root, filename);
  const generated = spawnSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=${colors[index]}:size=180x320:rate=25:duration=4`,
    '-f', 'lavfi', '-i', `sine=frequency=${220 + index * 110}:duration=4`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-shortest', file,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(generated.status, 0, generated.stderr);
  files.push(file);
}

const mediaResponses = [];
let bridge;
try {
  await start();
  browser = await chromium.launch({
    headless: true,
    executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', async response => {
    if (!response.url().includes('/preview?') || response.request().resourceType() !== 'media') return;
    mediaResponses.push({
      url: new URL(response.url()).pathname,
      status: response.status(),
      contentRange: response.headers()['content-range'] ?? null,
    });
  });

  await page.goto(origin, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('PREVIEW07');
  await page.getByTestId('new-live-mixcut-editor').fill('大预览验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const base = `/api/live-mixcut/batches/${project.batchId}/formula`;
  const q = `projectId=${projectId}`;
  const view = () => api(`${base}/material-view?${q}`, undefined, 'GET');
  const notes = () => api(`${base}/material-notes?${q}`, undefined, 'GET');
  const itemNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));

  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(files);
  await expect.poll(async () => (await view()).items.length, { timeout: 30_000 }).toBe(4);

  const currentNotes = await notes();
  const p2Note = currentNotes.items.find(item => item.sourceName.includes('P2_体验过程'));
  assert(p2Note);
  await api(`${base}/material-notes?${q}`, {
    bindingId: p2Note.bindingId,
    expectedRevision: currentNotes.revision,
    expectedProfileId: p2Note.profile?.id ?? null,
    content: {
      description: '体验界面里的找车动作',
      category: '体验展示',
      sellingPoints: [],
      actions: ['点按找车'],
      speech: 'no',
      evidence: [],
    },
  }, 'PATCH');

  async function setFolders(part, folders) {
    const current = await itemNamed(part);
    assert(current, `missing ${part}`);
    await api(`${base}/material-folders?${q}`, {
      assetId: current.assetId,
      folders,
      expectedRevision: current.foldersRevision,
    }, 'PATCH');
  }

  const g1 = await itemNamed('G1_钩子');
  const p2 = await itemNamed('P2_体验过程');
  const g3 = await itemNamed('G3_卖点过程');
  assert(g1 && p2 && g3);
  await setFolders('G1_钩子', ['hook_opening']);
  await setFolders('P2_体验过程', ['hook_opening', 'experience_process']);
  await setFolders('G3_卖点过程', ['promo_ending']);

  // 人工有效片段走真实 ranges API；播放器也应从入点开始并在出点自动停。
  const rangeView = await api(`${base}/ranges?${q}`, undefined, 'GET');
  const rangeItem = rangeView.items.find(item => item.assetId === g1.assetId);
  assert(rangeItem, '有效片段测试素材不在 ranges 结果中');
  await api(`${base}/ranges?${q}`, {
    assetId: g1.assetId,
    contentFingerprint: g1.contentFingerprint,
    expectedInputRevision: rangeView.inputRevision,
    expectedRangeRevision: rangeItem.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '连续浏览验收', inUs: 1_000_000, outUs: 2_200_000, protected: null }],
  }, 'PUT');
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await expect(page.getByTestId('material-preview')).toBeVisible();

  const firstCard = page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true });
  await expect(firstCard).toBeVisible();
  const firstThumbnail = firstCard.locator('img');
  await expect.poll(() => firstThumbnail.evaluate(image =>
    image.complete && image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);
  const thumbnailNaturalSize = await firstThumbnail.evaluate(image => ({
    width: image.naturalWidth,
    height: image.naturalHeight,
  }));
  assert(thumbnailNaturalSize.width < thumbnailNaturalSize.height,
    `竖屏缩略图应保留原画幅，实际 ${thumbnailNaturalSize.width}×${thumbnailNaturalSize.height}`);
  // 准备区和素材工作区上下排列，进入全高工作区后沿用原几何验收。
  await page.getByRole('button', {name: '展开素材工作区'}).click();
  const firstRow = await firstCard.boundingBox();
  const playerHeight = (await page.getByTestId('material-preview').boundingBox())?.height ?? 0;
  const folderBox = await page.getByLabel('素材用途').boundingBox();
  const previewBox = await page.getByLabel('素材预览与所属文件夹').boundingBox();
  const browserBox = await page.getByTestId('material-browser').boundingBox();
  const workspaceLayout = await page.evaluate(() => {
    const shell = document.querySelector('[data-material-workspace="1"]');
    const main = shell?.querySelector('main');
    const rect = (element) => element ? element.getBoundingClientRect().toJSON() : null;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visualViewport: window.visualViewport ? {
        width: window.visualViewport.width,
        height: window.visualViewport.height,
        offsetTop: window.visualViewport.offsetTop,
      } : null,
      documentElement: rect(document.documentElement),
      body: rect(document.body),
      shell: rect(shell),
      main: rect(main),
      bodyOverflow: getComputedStyle(document.body).overflow,
      shellPosition: shell ? getComputedStyle(shell).position : null,
      shellHeight: shell ? getComputedStyle(shell).height : null,
      shellInset: shell ? getComputedStyle(shell).inset : null,
      ancestors: shell ? Array.from((function* () {
        let element = shell.parentElement;
        while (element && element !== document.documentElement) {
          const style = getComputedStyle(element);
          yield {
            tag: element.tagName,
            className: element.className,
            rect: element.getBoundingClientRect().toJSON(),
            position: style.position,
            transform: style.transform,
            filter: style.filter,
            contain: style.contain,
            willChange: style.willChange,
          };
          element = element.parentElement;
        }
      })()) : [],
    };
  });
  assert(firstRow && firstRow.y <= 160, `首排缩略图 y=${firstRow?.y}，应不超过 160`);
  assert(playerHeight >= 500, `1440×900 播放器高 ${playerHeight}px，应至少 500px`);
  assert(folderBox && previewBox && folderBox.x < previewBox.x, '文件夹、素材网格、预览形成三栏');
  assert(browserBox && Math.abs(browserBox.y + browserBox.height - workspaceLayout.innerHeight) <= 1,
    `素材工作区应铺满视口，底部为 ${browserBox ? browserBox.y + browserBox.height : '未知'}：${JSON.stringify(workspaceLayout)}`);
  await expect(page.getByText('素材准备好后', { exact: false })).toHaveCount(0);
  await screenshot('1440x900.png');

  // 搜索只查当前文件夹，覆盖原文件名和有效说明，并明确空状态。
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  await search.fill('P2_体验过程');
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true })).toBeVisible();
  await search.fill('找车动作');
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true })).toBeVisible();
  await search.fill('不存在的关键词');
  await expect(page.getByTestId('material-empty')).toContainText('当前文件夹没有匹配素材');
  await screenshot('06-search-empty.png');
  await search.fill('');
  await expect(page.getByTestId('material-folder-all')).toContainText('4');

  // 小/中/大缩略图和列表只改变呈现，不改变素材池。
  const smallBox = await firstCard.boundingBox();
  await page.getByLabel('缩略图大小').selectOption('small');
  await expect.poll(async () => (await firstCard.boundingBox())?.width ?? 0)
    .toBeLessThan(smallBox?.width ?? 0);
  const smallWidth = (await firstCard.boundingBox())?.width ?? 0;
  await page.getByLabel('缩略图大小').selectOption('large');
  await expect.poll(async () => (await firstCard.boundingBox())?.width ?? 0)
    .toBeGreaterThan(smallWidth);
  const largeWidth = (await firstCard.boundingBox())?.width ?? 0;
  assert(smallBox && smallWidth < largeWidth, `缩略图小/大宽度应变化：${smallWidth} / ${largeWidth}`);
  await page.getByRole('button', { name: '列表视图', exact: true }).click();
  await expect(page.getByTestId('material-list')).toBeVisible();
  const listBox = await firstCard.boundingBox();
  assert(listBox && listBox.width > listBox.height, '列表模式使用横向信息行');
  await page.getByRole('button', { name: '网格视图', exact: true }).click();
  await page.getByLabel('缩略图大小').selectOption('medium');
  await expect(page.getByTestId('material-folder-all')).toContainText('4');

  // 单击播放；放大后只挂载一个播放器，并共享素材、时间和播放状态。
  await firstCard.click();
  const inlineVideo = page.getByTestId('material-preview');
  await expect(inlineVideo).toBeVisible();
  await page.waitForFunction(() => {
    const video = document.querySelector('[data-testid="material-preview"]');
    return video instanceof HTMLVideoElement && video.readyState >= 1 && !Number.isNaN(video.duration);
  });
  const videoNaturalSize = await inlineVideo.evaluate(video => ({
    width: video.videoWidth,
    height: video.videoHeight,
  }));
  assert(videoNaturalSize.width < videoNaturalSize.height,
    `竖屏预览应保留原画幅，实际 ${videoNaturalSize.width}×${videoNaturalSize.height}`);
  await expect.poll(() => inlineVideo.evaluate(video => video.paused), { timeout: 5_000 }).toBe(false);

  await expect(page.getByTestId('material-play-range')).toBeEnabled();
  await page.getByTestId('material-play-range').click();
  await expect.poll(() => inlineVideo.evaluate(video => video.currentTime)).toBeGreaterThan(0.95);
  await expect.poll(() => inlineVideo.evaluate(video => video.paused), { timeout: 5_000 }).toBe(true);
  const effectiveRangePlayback = await inlineVideo.evaluate(video => ({
    start: 1,
    end: 2.2,
    pausedAt: video.currentTime,
  }));
  assert(effectiveRangePlayback.pausedAt >= 2.1 && effectiveRangePlayback.pausedAt <= 2.45,
    `有效片段应在 2.2 秒附近暂停，实际 ${effectiveRangePlayback.pausedAt}`);
  await page.getByTestId('material-play-source').click();
  const sourcePlaybackStart = await inlineVideo.evaluate(video => video.currentTime);
  assert(sourcePlaybackStart < 0.4, `原片按钮应从片头播放，实际 ${sourcePlaybackStart}`);

  await inlineVideo.evaluate(async video => {
    video.muted = true;
    video.currentTime = 0.9;
    await video.play();
  });
  await expect.poll(() => inlineVideo.evaluate(video => video.currentTime)).toBeGreaterThan(1);
  const beforeExpand = await inlineVideo.evaluate(video => ({ time: video.currentTime, paused: video.paused }));
  await page.getByTestId('material-expand').click();
  const largeDialog = page.getByTestId('material-large-dialog');
  await expect(largeDialog).toBeVisible();
  const largeVideo = page.getByTestId('material-preview-large');
  await expect(largeVideo).toBeVisible();
  await expect(page.locator('video')).toHaveCount(1);
  await expect.poll(() => largeVideo.evaluate(video => video.currentTime)).toBeGreaterThan(beforeExpand.time - 0.35);
  await expect.poll(() => largeVideo.evaluate(video => video.paused)).toBe(beforeExpand.paused);
  await screenshot('02-large-preview.png');

  // 大预览内保存分类：播放器节点和播放位置都不变，并留下保存前后证据。
  const largeCategoryVideoElement = await largeVideo.elementHandle();
  await largeVideo.evaluate(video => { video.dataset.playbackProbe = 'large-category'; });
  const beforeLargeCategorySave = await largeVideo.evaluate(video => video.currentTime);
  const largeAtmosphere = largeDialog.getByRole('checkbox', { name: '氛围结尾', exact: true });
  await screenshot('03-category-before-save.png');
  await largeAtmosphere.check();
  await expect(page.getByTestId('material-large-folder-save-status')).toHaveText('已保存');
  const afterLargeCategorySave = await largeVideo.evaluate(video => ({
    time: video.currentTime,
    probe: video.dataset.playbackProbe,
  }));
  assert.equal(afterLargeCategorySave.probe, 'large-category');
  assert(afterLargeCategorySave.time >= beforeLargeCategorySave - 0.25,
    `大预览改分类后播放位置从 ${beforeLargeCategorySave} 退到 ${afterLargeCategorySave.time}`);
  assert(await largeVideo.evaluate((video, previous) => video === previous, largeCategoryVideoElement),
    '大预览改分类不应重建播放器节点');
  await screenshot('04-category-saved.png');

  // 空格与方向键；分类控件拥有焦点时不劫持。
  await page.getByTestId('material-large-stage').focus();
  await page.keyboard.press('Space');
  await expect.poll(() => largeVideo.evaluate(video => video.paused)).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(() => largeVideo.evaluate(video => video.paused)).toBe(false);
  const beforeNextSource = await largeVideo.getAttribute('src');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => largeVideo.getAttribute('src')).not.toBe(beforeNextSource);
  await expect(page.locator('video')).toHaveCount(1);
  const playingBeforeCategoryFocus = !(await largeVideo.evaluate(video => video.paused));
  const untouchedCategory = largeDialog.getByRole('checkbox', { name: '痛点开头', exact: true });
  await untouchedCategory.focus();
  await expect.poll(() => untouchedCategory.evaluate(input =>
    getComputedStyle(input.closest('label')).outlineStyle)).toBe('solid');
  await page.keyboard.press('Space');
  await expect(untouchedCategory).toBeFocused();
  await expect(untouchedCategory).toBeChecked();
  await expect.poll(() => largeVideo.evaluate(video => video.paused)).toBe(!playingBeforeCategoryFocus);

  // Escape 关闭大预览、保持播放位置且停止旧播放器，焦点返回放大按钮。
  const timeBeforeEscape = await largeVideo.evaluate(video => video.currentTime);
  await page.keyboard.press('Escape');
  await expect(largeDialog).toHaveCount(0);
  const restoredVideo = page.getByTestId('material-preview');
  await expect(restoredVideo).toBeVisible();
  await expect.poll(() => restoredVideo.evaluate(video => video.paused)).toBe(true);
  await expect.poll(() => restoredVideo.evaluate(video => video.currentTime)).toBeGreaterThan(timeBeforeEscape - 0.35);
  await expect(page.getByTestId('material-expand')).toBeFocused();

  // 双击卡片也进入大预览。
  const p2Card = page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true });
  await p2Card.dblclick();
  await expect(largeDialog).toBeVisible();
  await expect(page.locator('video')).toHaveCount(1);
  await page.getByTestId('material-close-large').click();
  await expect(largeDialog).toHaveCount(0);

  // 搜索框拥有焦点时，空格和方向键只编辑文字，不播放或切换素材。
  await p2Card.click();
  const shortcutGuardVideo = page.getByTestId('material-preview');
  await shortcutGuardVideo.evaluate(async video => {
    video.muted = true;
    await video.play();
  });
  await expect.poll(() => shortcutGuardVideo.evaluate(video => video.paused)).toBe(false);
  const shortcutGuardSource = await shortcutGuardVideo.getAttribute('src');
  const pausedBeforeInput = await shortcutGuardVideo.evaluate(video => video.paused);
  await search.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(search).toHaveValue(' ');
  await expect(page.getByTestId('material-preview')).toHaveAttribute('src', shortcutGuardSource);
  await expect.poll(() => shortcutGuardVideo.evaluate(video => video.paused)).toBe(pausedBeforeInput);
  await expect.poll(() => search.evaluate(input =>
    getComputedStyle(input).outlineStyle)).toBe('solid');
  await search.fill('');

  // 修改分类不重建播放器，不重置播放位置。
  await p2Card.click();
  const classifyVideo = page.getByTestId('material-preview');
  await classifyVideo.evaluate(async video => {
    video.dataset.playbackProbe = 'keep';
    video.muted = true;
    video.currentTime = 1.1;
    await video.play();
  });
  await expect.poll(() => classifyVideo.evaluate(video => video.currentTime)).toBeGreaterThan(1.2);
  const beforeFolderEdit = await classifyVideo.evaluate(video => video.currentTime);
  await screenshot('05-main-category-before-save.png');
  await page.getByRole('checkbox', { name: '卖点过程验证', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  assert.equal(await classifyVideo.evaluate(video => video.dataset.playbackProbe), 'keep');
  const afterFolderEdit = await classifyVideo.evaluate(video => video.currentTime);
  assert(afterFolderEdit >= beforeFolderEdit - 0.2, `改分类后播放位置从 ${beforeFolderEdit} 退到 ${afterFolderEdit}`);
  await expect(page.locator('video')).toHaveCount(1);
  await screenshot('06-main-category-saved.png');

  // 移出当前文件夹后保留可编辑预览，并按移出前位置继续到下一条。
  await page.getByTestId('material-folder-hook_opening').click();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true }).click();
  const movedVideo = page.getByTestId('material-preview');
  await movedVideo.evaluate(async video => {
    video.dataset.playbackProbe = 'moved';
    video.muted = true;
    video.currentTime = 0.8;
    await video.play();
  });
  await expect.poll(() => movedVideo.evaluate(video => video.currentTime)).toBeGreaterThan(0.9);
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[0]}`, exact: true })).toHaveCount(0);
  await expect(page.getByTestId('material-moved-out')).toBeVisible();
  assert.equal(await movedVideo.evaluate(video => video.dataset.playbackProbe), 'moved');
  await expect(page.locator('video')).toHaveCount(1);
  await page.getByTestId('material-next').click();
  await expect(page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true })).toBeVisible();
  await expect(page.getByTestId('material-position')).toHaveText('1 / 1');
  await expect(page.getByTestId('material-prev')).toBeDisabled();
  await expect(page.getByTestId('material-next')).toBeDisabled();

  // 当前文件夹被清空时保留可编辑预览，不跳到无关素材。
  await page.getByTestId('material-folder-promo_ending').click();
  await page.getByRole('button', { name: `查看素材 ${filenames[3]}`, exact: true }).click();
  await page.getByRole('checkbox', { name: '促销结尾', exact: true }).uncheck();
  await expect(page.getByTestId('material-empty')).toBeVisible();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await expect(page.getByTestId('material-moved-out')).toBeVisible();
  await expect(page.getByTestId('material-prev')).toBeDisabled();
  await expect(page.getByTestId('material-next')).toBeDisabled();
  await page.screenshot({ path: path.join(evidence, '07-empty-after-move.png'), animations: 'disabled' });

  // 恢复全部素材，检查不同视口的完整画面和分类可达性。
  await page.getByTestId('material-folder-all').click();
  await expect(page.getByTestId('material-folder-all')).toContainText('4');
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.waitForTimeout(250);
  await assertCategoryControlsAccessible('1440×760');
  await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
  await screenshot('1440x760.png');
  await page.getByLabel('氛围结尾', { exact: true }).last().scrollIntoViewIfNeeded();
  await screenshot('1440x760-category.png');
  await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(250);
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await assertCategoryControlsAccessible('1280×800');
  await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
  await screenshot('1280x800.png');
  await page.getByLabel('氛围结尾', { exact: true }).last().scrollIntoViewIfNeeded();
  await screenshot('1280x800-category.png');
  await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
  await page.setViewportSize({ width: 2048, height: 1075 });
  await page.waitForTimeout(250);
  const largePlayerHeight = (await page.getByTestId('material-preview').boundingBox())?.height ?? 0;
  assert(largePlayerHeight >= 500, `2048×1075 播放器高 ${largePlayerHeight}px`);
  await screenshot('2048x1075.png');

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(300);
  const mobileCard = page.getByRole('button', { name: `查看素材 ${filenames[1]}`, exact: true });
  await mobileCard.click();
  await expect(page.getByTestId('material-preview-panel')).toBeVisible();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await assertCategoryControlsAccessible('375×812');
  await page.getByTestId('material-preview-panel').evaluate(panel => { panel.scrollTop = 0; });
  await screenshot('375x812.png');
  await page.getByRole('button', { name: '关闭素材预览', exact: true }).click();
  await expect(page.locator('video')).toHaveCount(0);

  // 离开素材步骤停止媒体；返回后布局与结果保留在服务端资料。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(250);
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('material-preview')).toBeVisible();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.locator('video')).toHaveCount(0);

  assert(mediaResponses.some(item => item.status === 206 && item.contentRange), `应观察真实 Range 请求：${JSON.stringify(mediaResponses)}`);
  assert(mediaResponses.every(item => item.url.startsWith('/api/live-mixcut/assets/')), '媒体只能经真实预览接口');
  assert(!(await page.locator('body').innerHTML()).includes(root), '页面不应暴露临时数据根绝对路径');
  assert.deepEqual(pageErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    projectId,
    batchId: project.batchId,
    viewportMeasurements: {
      firstRowY: firstRow.y,
      playerHeight1440x900: playerHeight,
      playerHeight2048x1075: largePlayerHeight,
    },
    mediaNaturalSize: {
      thumbnail: thumbnailNaturalSize,
      video: videoNaturalSize,
    },
    effectiveRangePlayback,
    mediaResponses,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('large-preview browser: 首排/播放器空间、单选播放、共享时间、大预览、方向键、空格、搜索、缩略图、改分类不中断、移出保留、空结果和四档视口通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), animations: 'disabled' }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stop().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
}
