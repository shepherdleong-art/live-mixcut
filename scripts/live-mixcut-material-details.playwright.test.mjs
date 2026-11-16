// 生产构建 + 临时数据根 + 真实 SQLite/媒体；只通过公开页面和 API 验证票 09。
// 不调用外部模型；失败和跨窗口竞争只在公开 PATCH 边界注入。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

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
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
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
  await page.goto(origin, { waitUntil: 'networkidle' });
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

  await expect(page.getByLabel('选择实拍视频', { exact: true })).toBeEnabled();
  await page.getByLabel('选择实拍视频', { exact: true }).setInputFiles(videoPath);
  await expect.poll(async () => (await view()).items.length, { timeout: 20_000 }).toBe(1);
  const current = await item();
  assert(current);
  const bindingId = current.sources[0].bindingId;
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  const preview = page.getByTestId('material-preview');
  await expect(preview).toBeVisible();
  await expect(page.getByTestId('material-effective-range')).toContainText('有效 1–2 秒');
  await expect(page.getByTestId('material-boundary-status')).toContainText('首尾各裁 1 秒');

  // 非法范围：起点不小于终点在界面拒绝，超出真实时长由服务端拒绝；输入都保留，数据库不改。
  await page.getByTestId('material-details-open').click();
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await expect(dialog).toBeVisible();
  const startInput = page.getByLabel('有效片段起点（秒）', { exact: true });
  const endInput = page.getByLabel('有效片段终点（秒）', { exact: true });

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
  await expect(startInput).toHaveValue('0.6');
  await expect(endInput).toHaveValue('2');
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(0.6, 2);
  await dragHandle('拖动有效片段出点', 0.8);
  await expect(endInput).toHaveValue('2.4');
  await expect.poll(() => editorPreview.evaluate(video => video.currentTime)).toBeCloseTo(2.36, 2);
  assert.equal((await item()).range, null, '拖动只修改草稿，不提前写数据库');
  await page.getByRole('slider', { name: '拖动有效片段入点', exact: true }).press('ArrowRight');
  await expect(startInput).toHaveValue('0.64');
  await page.getByRole('slider', { name: '拖动有效片段入点', exact: true }).press('ArrowLeft');
  await expect(startInput).toHaveValue('0.6');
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

  // 空值不能被 Number('') 当成 0；失败保留输入。
  await startInput.fill('');
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await expect(page.getByTestId('material-details-error')).toContainText('请填写有效');
  await expect(startInput).toHaveValue('');
  await startInput.fill('2.5');
  await endInput.fill('1.5');
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(page.getByTestId('material-details-error')).toContainText('起点必须小于终点');
  await expect(startInput).toHaveValue('2.5');
  await expect(endInput).toHaveValue('1.5');
  assert.equal((await item()).range, null);
  await startInput.fill('0.4');
  await endInput.fill('9');
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(page.getByTestId('material-details-error')).toContainText('超出原片实际时长');
  await expect(endInput).toHaveValue('9');
  assert.equal((await item()).range, null, '非法范围没有写出界面一份、下游另一份');
  await page.screenshot({ path: path.join(evidence, '01-invalid-range.png'), fullPage: true });

  // 一次合法保存覆盖片段、说明、平台、类型与编号。
  await startInput.fill('0.4');
  await endInput.fill('2.6');
  await page.getByLabel('素材内容说明', { exact: true }).fill('人工修正的画面说明');
  await page.getByLabel('素材类别', { exact: true }).fill('钩子展示');
  await page.getByLabel('素材口播标记', { exact: true }).selectOption('no');
  await page.getByLabel('平台限制 抖音', { exact: true }).uncheck();
  await page.getByLabel('平台限制 小红书', { exact: true }).check();
  await page.getByLabel('素材编号', { exact: true }).fill('G9');
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => {
    const saved = await item();
    return [saved.description, saved.usableInUs, saved.usableOutUs, saved.platforms.join(','),
      saved.sources.find(source => source.bindingId === bindingId)?.logicalCode].join('|');
  }).toBe('人工修正的画面说明|400000|2600000|小红书|G9');
  let saved = await item();
  assert.equal(saved.range.revision, 1);
  assert.equal(saved.detailsRevision, 1);
  assert.equal(saved.voiceOverOrigin, 'manual');
  assert.equal(saved.sources.every(source => source.platforms.join(',') === '小红书'), true,
    '统一资料入口与预览读取同一平台限制');
  assert.equal((await notes()).items.find(note => note.bindingId === bindingId).speech, null,
    '只改类型没有制造原声转写');
  assert.equal((await notes()).run, null, '保存资料不触发模型分析');
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.4–2\.6 秒/);
  await expect(page.getByLabel('素材预览与所属文件夹').getByText('人工修正的画面说明', { exact: true })).toBeVisible();

  // 有效片段播放按统一范围起止；“原片”仍可继续查看全片。
  await expect.poll(() => preview.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(0.39);
  await preview.evaluate(video => { video.muted = true; video.currentTime = 2.58; return video.play(); });
  await expect.poll(() => preview.evaluate(video => video.paused), { timeout: 5_000 }).toBe(true);
  await page.getByTestId('material-preview-original').click();
  await preview.evaluate(video => { video.currentTime = 2.75; return video.play(); });
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeGreaterThan(2.6);
  await preview.evaluate(video => video.pause());
  await page.getByTestId('material-preview-effective').click();
  await expect.poll(() => preview.evaluate(video => video.currentTime)).toBeLessThan(0.5);
  await page.screenshot({ path: path.join(evidence, '02-saved-preview.png'), fullPage: true });

  // 刷新后，预览范围、次级编辑值和公开资料读数一致。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.4–2\.6 秒/);
  await page.getByTestId('material-details-open').click();
  await expect(page.getByLabel('有效片段起点（秒）', { exact: true })).toHaveValue('0.4');
  await expect(page.getByLabel('有效片段终点（秒）', { exact: true })).toHaveValue('2.6');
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
  await expect(endInput).toHaveValue('2.16');
  await page.screenshot({ path: path.join(evidence, '02b-narrow-editor.png'), fullPage: true });
  await page.getByRole('button', { name: '取消修改', exact: true }).click();
  assert.equal((await item()).usableOutUs, 2_600_000);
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
  await expect(page.getByRole('dialog', { name: '片段／说明与资料修正' })).toHaveCount(0);
  await expect.poll(async () => (await item()).description).toBe('失败后重试仍保留的说明');
  await page.unroute('**/material-details?*');
  await page.screenshot({ path: path.join(evidence, '03-failure-retry.png'), fullPage: true });

  // 最近一次成功资料编辑接入 08 撤销；说明恢复，片段/平台/编号保持上一次成功值。
  await page.getByTestId('material-undo').click();
  await expect.poll(async () => (await item()).description).toBe('人工修正的画面说明');
  saved = await item();
  assert.deepEqual([saved.usableInUs, saved.usableOutUs], [400_000, 2_600_000]);
  assert.deepEqual(saved.platforms, ['小红书']);
  assert.equal(saved.sources.find(source => source.bindingId === bindingId)?.logicalCode, 'G9');
  await expect(page.getByText('已撤销最近一次资料修改', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '04-undo.png'), fullPage: true });

  // 撤销后的值刷新仍一致。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await expect(page.getByTestId('material-effective-range')).toHaveText(/有效 0\.4–2\.6 秒/);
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
  assert.deepEqual([(await item()).automaticBoundary.startUs, (await item()).automaticBoundary.endUs], [1_000_000, 2_000_000], '3 秒原片默认只保留中间 1 秒');
  assert.deepEqual([(await item()).usableInUs, (await item()).usableOutUs], [400_000, 2_600_000], '重新分析不覆盖已有人工片段');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: `查看素材 ${filename}`, exact: true }).click();
  await page.getByTestId('material-details-open').click();
  await startInput.fill('0.8');
  await endInput.fill('2.2');
  await expect(page.getByTestId('material-range-warning')).toContainText('人工设置优先，可以直接保存');
  await page.screenshot({ path: path.join(evidence, '06-ai-override-warning.png'), fullPage: true });
  await page.getByRole('button', { name: '保存素材说明', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual([(await item()).usableInUs, (await item()).usableOutUs], [800_000, 2_200_000]);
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
  console.log('material-details browser: 拖动/逐帧预览/选段播放/窄屏/取消、非法范围保留、保存后预览/资料一致、刷新回读、失败重试、撤销与跨窗口冲突通过');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stop().catch(() => {});
  if (fixtureModel.listening) await new Promise(resolve => fixtureModel.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
