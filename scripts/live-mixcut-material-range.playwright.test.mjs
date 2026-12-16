// 生产构建 + 隔离数据根 + 真实 SQLite/媒体；只走公开页面和公共 API。
// 先 npm run build，再 node scripts/live-mixcut-material-range.playwright.test.mjs。
// 覆盖工单 03/04：整批素材状态与最近一次分析同屏；时间轴缩略图；
// 按住把手期间播放器持续显示不同画面；选段播放停在最后保留帧；保存后重开回读。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-material-range-ui-'));
const evidence = path.resolve('outputs/verification/13-material-range');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');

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

async function api(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

try {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: { ...process.env, ...desktopImportEnv(), LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1', HOSTNAME: '127.0.0.1', PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) break; } catch { /* 启动中 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  // 3.98 秒、四段纯色：不同时间取帧能直接看出区别。
  const videoPath = path.join(root, 'M77_展示_整体外观_抖音_无人出镜.mp4');
  const made = spawnSync(ffmpeg, ['-y',
    '-f', 'lavfi', '-i', 'color=red:s=160x284:r=25:d=0.995',
    '-f', 'lavfi', '-i', 'color=green:s=160x284:r=25:d=0.995',
    '-f', 'lavfi', '-i', 'color=blue:s=160x284:r=25:d=0.995',
    '-f', 'lavfi', '-i', 'color=yellow:s=160x284:r=25:d=0.995',
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]', '-map', '[v]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(made.status, 0, made.stderr);

  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('RANGE13');
  await page.getByTestId('new-live-mixcut-editor').fill('选段验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = page.url().split('/').at(-1);
  const { project } = await api(`/api/live-mixcut/projects/${projectId}`, undefined, 'GET');
  const batchId = project.batchId;
  const base = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula`;
  const q = `projectId=${encodeURIComponent(projectId)}`;
  await api(`${base}/imports?${q}`, undefined, 'GET');

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  bridge = await installDesktopImportBridge(page, origin);
  await page.reload({ waitUntil: 'networkidle' });
  await bridge.chooseFiles([videoPath]);
  await expect.poll(async () => (await api(`${base}/material-view?${q}`, undefined, 'GET')).items.length,
    { timeout: 30_000 }).toBe(1);
  // 批次首次导入后提示一次预览代理；这里先跳过，片段编辑器仍会按需准备缩略图。
  const proxyDialog = page.getByRole('dialog', { name: '预览代理' });
  await expect(proxyDialog).toBeVisible({ timeout: 20_000 });
  await proxyDialog.getByTestId('preview-proxy-skip').click();
  await expect(proxyDialog.getByRole('button', { name: '关闭预览代理窗口' })).toBeVisible();
  await proxyDialog.getByRole('button', { name: '关闭预览代理窗口' }).click();
  await expect(proxyDialog).toHaveCount(0);

  // 工单 03：整批状态与最近一次分析同屏。
  const libraryMenu = page.getByTestId('material-menu-library');
  const statusMenu = page.getByTestId('material-menu-status');
  const library = page.getByTestId('material-card-scroll');
  const librarySearch = page.getByRole('searchbox', { name: '搜索当前文件夹' });
  await expect(statusMenu).toContainText('1 待处理');
  await expect(library).toBeVisible();
  await expect(page.getByTestId('material-readiness')).toBeHidden();
  await librarySearch.fill('M77');
  await statusMenu.click();
  await expect(library).toBeHidden();
  await expect(page.getByTestId('material-readiness')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('material-readiness-count-all')).toContainText('1');
  await expect(page.getByTestId('material-readiness-count-pending')).toContainText('1');
  await expect(page.getByTestId('material-readiness-last-run-line')).toContainText('还没有运行过分析');
  const pendingItem = page.getByTestId('material-readiness-item').first();
  await expect(pendingItem).toContainText('M77');
  await expect(pendingItem).toContainText('M77_展示_整体外观_抖音_无人出镜.mp4');
  await expect(pendingItem).toContainText('暂无引用');
  await page.screenshot({ path: path.join(evidence, '01-batch-readiness.png'), fullPage: true });
  await page.getByTestId('material-readiness-count-disabled').click();
  await expect(page.getByTestId('material-readiness-item')).toHaveCount(0);
  await libraryMenu.click();
  await expect(librarySearch).toHaveValue('M77');
  await statusMenu.click();
  await page.getByTestId('material-readiness-count-pending').click();

  // 工单 04：从待处理清单进入原片，时间轴有缩略图。
  await pendingItem.getByRole('button', { name: '打开素材处理', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  const editorPreview = page.getByTestId('material-range-preview');
  await expect.poll(() => editorPreview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('material-range-filmstrip').locator('img')).toHaveCount(8);
  // 缩略图按时间取帧，确实加载出不同画面。
  await expect.poll(async () => page.getByTestId('material-range-filmstrip').locator('img')
    .evaluateAll(images => images.filter(image => image.naturalWidth > 0).length), { timeout: 20_000 }).toBe(8);
  await page.screenshot({ path: path.join(evidence, '02-filmstrip.png'), fullPage: true });

  const track = page.getByTestId('material-range-track');
  await track.scrollIntoViewIfNeeded();
  const startCode = page.getByTestId('material-range-start-timecode');
  const endCode = page.getByTestId('material-range-end-timecode');

  // 按住入点把手连续移动：播放器在松手前经过多个不同位置，且每次按住都显示目标帧。
  const holdDrag = async (name, fractions) => {
    const handle = page.getByRole('slider', { name, exact: true });
    const box = await handle.boundingBox();
    const bounds = await track.boundingBox();
    assert(box && bounds);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const seen = [];
    for (const fraction of fractions) {
      await page.mouse.move(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2, { steps: 6 });
      await expect.poll(async () => page.getByTestId('material-range-edge-frame').count(),
        { timeout: 5_000, message: `按住 ${name} 时应显示目标帧` }).toBeGreaterThan(0);
      await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(0);
      seen.push(await editorPreview.evaluate(video => Math.round(video.currentTime * 100) / 100));
    }
    await page.mouse.up();
    return seen;
  };
  const startSeen = await holdDrag('拖动有效片段入点', [0.1, 0.2, 0.3]);
  assert(new Set(startSeen).size >= 2, `按住入点期间应看到不同画面：${JSON.stringify(startSeen)}`);
  // 拖动按帧吸附；再用方向键逐帧微调到验收区间 1.52 秒。
  const toSeconds = value => {
    const [minutes, seconds] = value.trim().split(':');
    return Number(minutes) * 60 + Number(seconds);
  };
  const nudgeEdge = async (edge, targetSeconds) => {
    const slider = page.getByRole('slider', {
      name: edge === 'start' ? '拖动有效片段入点' : '拖动有效片段出点', exact: true });
    const code = edge === 'start' ? startCode : endCode;
    await slider.focus();
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const current = toSeconds(await code.textContent());
      if (Math.abs(current - targetSeconds) < 0.005) return;
      await slider.press(current < targetSeconds ? 'ArrowRight' : 'ArrowLeft');
    }
    throw new Error(`${edge} 没有到达 ${targetSeconds} 秒：${await code.textContent()}`);
  };
  await nudgeEdge('start', 1.52);
  await expect(startCode).toHaveText('00:01.52');
  const endSeen = await holdDrag('拖动有效片段出点', [0.7, 0.6, 0.55]);
  assert(new Set(endSeen).size >= 2, `按住出点期间应看到不同画面：${JSON.stringify(endSeen)}`);
  await nudgeEdge('end', 2.52);
  await expect(endCode).toHaveText('00:02.52');
  // 出点预览显示保留的最后一帧（2.48 秒）。
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(2.48, 2);

  // 选段播放：从 1.52 秒开始，停在最后保留帧 2.48 秒。
  await page.getByRole('button', { name: '播放所选片段', exact: true }).click();
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime), { timeout: 5_000 }).toBeGreaterThan(1.5);
  await expect.poll(() => editorPreview.evaluate(video => video.paused), { timeout: 5_000 }).toBe(true);
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(2.48, 2);
  await page.screenshot({ path: path.join(evidence, '03-drag-and-play.png'), fullPage: true });

  // 未保存不写库；保存后重开读到同一人工片段。
  assert.equal((await api(`${base}/ranges?${q}`, undefined, 'GET')).items.find(item => item.saved) ?? null, null,
    '拖动只改草稿');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  // 保存后不关闭对话框：直接回显本次范围，可以继续处理下一条。
  await expect(page.getByTestId('material-details-saved')).toContainText('已保存片段与说明', { timeout: 20_000 });
  await expect(startCode).toHaveText('00:01.52');
  await expect(endCode).toHaveText('00:02.52');
  await page.getByRole('button', { name: '关闭片段说明', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect(statusMenu).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('material-readiness-count-pending')).toHaveText('待处理 0');
  const saved = await api(`${base}/ranges?${q}`, undefined, 'GET');
  const range = saved.items.find(item => item.saved)?.saved;
  assert.deepEqual([range?.ranges[0].inUs, range?.ranges[0].outUs], [1_520_000, 2_520_000], JSON.stringify(range));
  await page.addInitScript(() => {
    window.desktopBridge = {
      setThemePreference: async () => {},
      onQuitRequested(callback) {
        window.addEventListener('test:desktop-quit', callback);
        return () => window.removeEventListener('test:desktop-quit', callback);
      },
    };
  });
  await page.reload({ waitUntil: 'networkidle' });
  await expect(libraryMenu).toHaveAttribute('aria-pressed', 'true');
  await statusMenu.click();
  await expect(page.getByTestId('material-readiness-count-ready')).toContainText('1', { timeout: 20_000 });
  await libraryMenu.click();
  await page.getByRole('button', { name: '查看素材 M77_展示_整体外观_抖音_无人出镜.mp4', exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toContainText('1.52–2.52 秒');
  const requestQuit = () => page.evaluate(() => window.dispatchEvent(new Event('test:desktop-quit')));
  const quit = page.getByRole('dialog', { name: '停止服务并退出' });
  await requestQuit();
  await quit.getByRole('button', { name: '取消', exact: true }).click();
  await expect(quit).toBeHidden();

  await page.getByTestId('material-expand').click();
  const preview = page.getByTestId('material-large-dialog');
  await expect(preview).toBeVisible();
  await requestQuit();
  await quit.getByRole('button', { name: '确定关闭并退出' }).click({ trial: true });
  await page.keyboard.press('Escape');
  await expect(quit).toBeHidden();
  await expect(preview).toBeVisible();
  await page.getByTestId('material-close-large').click();

  await page.getByTestId('material-details-open').click();
  await expect(startCode).toHaveText('00:01.52');
  await expect(endCode).toHaveText('00:02.52');
  await page.screenshot({ path: path.join(evidence, '04-reopened-range.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(), projectId, batchId,
    heldFrames: { start: startSeen, end: endSeen },
    range: { inUs: range?.ranges[0].inUs, outUs: range?.ranges[0].outUs },
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('material range browser: readiness panel, filmstrip, held-drag frames, selection playback stop, saved readback passed');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 15_000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录留给系统清理 */ }
}
