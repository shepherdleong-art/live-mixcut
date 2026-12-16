// 工单 08/09 页面验收：真实生产构建里造一条含两处缺口的草稿，从缺口块「补镜」进素材库、
// 调入出点、「应用到本句」，保存后自动聚焦下一处；补齐最后一处后自动续做一次，
// 刷新后从数据库读回两段人工取段。第一处缺口先用「导入素材」：坏媒体失败保留草稿，
// 成功导入的新原片只加入本句，不新建批次绑定、不改冻结输入。
// 替换上游模型服务和 Electron 选择器，SQLite、调度、媒体和前端都是真实产物。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';
import { normalizeLinkedImportContext, parseLinkedImportResponse, runLinkedImportBatch } from '../desktop/import-contract.ts';

const secret = crypto.randomUUID();
fs.mkdirSync('.cache', { recursive: true });
const fixture = await createProductionFixture({ launcher: 'runtime-entry',
  root: fs.mkdtempSync(path.resolve('.cache', 'review-')),
  beforeConfirmScripts({ project, draft }) {
    const dbPath = path.join(fixture.root, 'data', 'workbench.db');
    const check = new Database(dbPath, { fileMustExist: true });
    try {
      assert.equal(fs.realpathSync(check.pragma('database_list')[0].file), fs.realpathSync(dbPath));
      assert.ok(check.prepare('SELECT 1 FROM live_mixcut_productions WHERE id=?').get(project.batchId));
      // 文件名不再决定是否逐句配镜。只给隔离夹具的脚本补上配镜标记。
      const session = check.prepare("SELECT id, previewJson FROM live_mixcut_formula_import_sessions WHERE id=? AND state='draft'").get(draft.id);
      const previewData = JSON.parse(session.previewJson);
      for (const row of [...previewData.rows, ...(previewData.scriptInputs ?? [])]) {
        row.origin = 'manuscript';
        row.requiresLineMatching = true;
      }
      check.prepare('UPDATE live_mixcut_formula_import_sessions SET previewJson=? WHERE id=?').run(JSON.stringify(previewData), session.id);
    } finally { check.close(); }
  },
  env: { CREATIVE_STUDIO_DESKTOP: '1', CREATIVE_STUDIO_DESKTOP_SECRET: secret },
  evidence: process.env.LIVE_MIXCUT_RECOVERY_EVIDENCE || 'outputs/verification/08-manual-shot-recovery' });
let browser, page;
const report = { checks: [], root: fixture.root };
try {
  await fixture.start();
  fixture.controls.gapLineMatch = '缺口演示';
  const c = await fixture.prepareMixed({ productCode: 'GAP08', aiScripts: true, audioMode: 'narration', scriptRows: [
    // 镜头数必须与画面分镜的编号个数一致，否则脚本表整行会被判错、无法确认导入。
    [81, '本地验收', 1, 6, 'G1', '缺口演示第一句没有画面\n缺口演示第二句也没有画面'],
    [82, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
  ], copyCounts: [1, 1] });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const errors = [];
  const uploads = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/(assets\/import|import-media|desktop\/import-linked)\b/.test(req.url())) uploads.push(req.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 });
  await page.locator('select').filter({ hasText: '请选择平台' }).selectOption({ label: '抖音' });
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });

  // 一条含两处缺口的草稿：等编辑视图真的带两处缺口再继续页面验收。
  const state = await poll(async () => {
    const view = await workspace();
    const gapItem = view.formulaGeneration?.items.find(item => item.shotGaps?.length === 2);
    if (!gapItem) return null;
    const arrangement = await fixture.request(`${c.base}/outputs/${gapItem.planId}/arrangement${c.q}`);
    return arrangement.shotGapCount === 2 ? { view, gapItem, arrangement } : null;
  }, '两处缺口的草稿', 180_000);
  const planId = state.gapItem.planId;
  const gapLineIndexes = state.arrangement.shotGaps.map(gap => gap.lineIndex);
  assert.deepEqual(gapLineIndexes, [0, 1], `两处缺口覆盖第 1、2 句：${JSON.stringify(gapLineIndexes)}`);
  report.checks.push('同一条草稿留下两处句级缺口');

  // 直接进入时间轴，拖入保存，撤销后再测试可选的精调入口。
  const details = page.getByTestId('generation-progress-details');
  await details.locator('summary').click();
  await expect(page.getByTestId(`progress-item-${planId}`)).toHaveAttribute('data-phase', '待补镜', { timeout: 60_000 });
  await page.getByTestId(`handle-item-${planId}`).click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-summary')).toBeVisible({ timeout: 30_000 });
  const pool = page.getByRole('region', { name: '素材池' });
  await expect(pool).toBeVisible();
  const add = pool.getByRole('button', { name: '添加素材', exact: true });
  await expect(add).toHaveCount(0);
  await expect(pool.locator('input[type=file]')).toHaveCount(0);
  const dragged = page.locator('article[draggable="true"]').filter({ hasText: 'G1' }).first();
  await expect(page.getByRole('dialog', { name: '处理制作问题' })).toHaveCount(0);
  const getView = () => fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
  await dragged.dragTo(page.getByTestId(`shot-gap-${planId}`).first());
  await expect(page.getByTestId(`shot-gap-${planId}`)).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-fill-dock')).toHaveCount(0);
  await expect(dragged).toBeVisible();
  const direct = await getView();
  const firstGap = state.arrangement.shotGaps[0];
  const directClip = direct.clips.find(clip => clip.timelineStartUs === firstGap.timelineStartUs);
  const original = direct.poolAssets.find(item => item.displayName.includes('G1_展示'));
  assert.equal(directClip.assetId, original.assetId);
  assert.equal(directClip.sourceStartUs, original.usableInUs);
  assert.equal(directClip.timelineEndUs, firstGap.timelineEndUs);
  assert.deepEqual(direct.audioPlan, state.arrangement.audioPlan);
  assert.equal(direct.editRevision, state.arrangement.editRevision + 1);
  const [restoreResponse] = await Promise.all([
    page.waitForResponse(response => response.url().includes(`/outputs/${planId}/clips?`) && response.request().method() === 'POST'),
    page.getByTitle('撤销 (⌘Z)', { exact: true }).click(),
  ]);
  assert.ok(restoreResponse.ok(), await restoreResponse.text());
  await expect(page.getByTestId(`shot-gap-${planId}`)).toHaveCount(2);
  const undone = await getView();
  assert.deepEqual(undone.clips, state.arrangement.clips);
  report.checks.push('从素材池直接拖入空位即保存，沿用有效入点和原配音，撤销恢复空位');
  await page.getByTestId(`shot-gap-fill-${planId}`).first().click();
  await expect(page.getByTestId('shot-gap-fill-dock')).toBeVisible({ timeout: 30_000 });
  assert.equal((await getView()).editRevision, undone.editRevision, '打开精调不更改时间轴');
  await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 1 句');
  await expect(page.getByTestId('shot-gap-play-previous')).toBeVisible();
  report.checks.push('手动打开精调时保留台词与「从上一镜连播」入口');

  // 选一份原片、把入点往后调几帧，再「应用到本句」。
  const options = await page.getByTestId('shot-gap-asset').locator('option').allTextContents();
  const materialIndex = options.findIndex(text => text.includes('G1'));
  assert.ok(materialIndex >= 0, `素材库要列出可用原片：${options.join(' | ')}`);

  // 网页版不渲染本机上传控件；桥接不可用时也不出现导入按钮。
  await expect(page.getByTestId('shot-gap-fill-dock').locator('input[type=file]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '导入素材', exact: true })).toHaveCount(0);
  const selectedAsset = page.getByTestId('shot-gap-asset');
  const contexts = [];
  let files = [];
  await page.exposeFunction('chooseTestFiles', async context => {
    contexts.push(context);
    const ids = new Set();
    const result = await runLinkedImportBatch({
      requestId: crypto.randomUUID(), filePaths: files,
      post: async (sourcePath, _, signal) => {
        const { batchId, planId } = normalizeLinkedImportContext(context);
        const response = await fetch(fixture.origin + '/api/live-mixcut/batches/' + batchId + '/outputs/' + planId + '/import-media' + c.q, {
          method: 'POST', signal, body: JSON.stringify({ sourcePath }),
          headers: { 'content-type': 'application/json', 'x-creative-studio-desktop-secret': secret },
        });
        const receipt = parseLinkedImportResponse(await response.json());
        receipt.assetIds.forEach(id => ids.add(id));
        return receipt;
      },
    });
    return { ...result, assetIds: [...ids] };
  });
  await page.evaluate(() => { window.desktopBridge = { chooseMediaFiles: window.chooseTestFiles }; });
  await page.getByRole('button', { name: /返回成片/ }).click();
  await add.click();
  await expect(add).toBeEnabled();
  assert.deepEqual(contexts, [{ batchId: c.project.batchId, planId }]);
  assert.deepEqual((await getView()).clips, undone.clips);

  const snapshot = () => {
    const db = new Database(path.join(fixture.root, 'data', 'workbench.db'), { readonly: true, fileMustExist: true });
    try {
      return [
        db.prepare('SELECT inputJson FROM live_mixcut_formula_generation_requests ORDER BY id').all(),
        db.prepare('SELECT * FROM live_mixcut_formula_asset_bindings ORDER BY id').all(),
        db.prepare('SELECT id,revision FROM live_mixcut_formula_collections ORDER BY id').all(),
        db.prepare("SELECT id FROM live_mixcut_asset_sources WHERE sourceKind='managed' ORDER BY id").all(),
        fs.readdirSync(path.join(fixture.root, 'storage/live-mixcut/media'), { recursive: true })
          .filter(name => name.split(path.sep)[0] !== 'thumbnails').sort(),
      ];
    } finally { db.close(); }
  };
  const frozen = snapshot();
  assert.ok(frozen[0].length && frozen[1].length && frozen[2].length);
  const bad = path.join(fixture.root, '坏媒体.mp4');
  const video = path.join(fixture.root, 'X9_导入_靠包.mp4');
  const extra = path.join(fixture.root, 'R9_素材池.mp4');
  fs.writeFileSync(bad, 'invalid container');
  for (const [file, seconds] of [[extra, 5], [video, 4]]) {
    mediaCommand(['-f', 'lavfi', '-i', 'testsrc2=s=360x480:r=25:d=' + seconds, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  }
  const originals = () => [extra, video, bad].map(file => [fs.statSync(file).mtimeMs, fs.readFileSync(file)]);
  const before = originals();
  files = [extra, bad];
  await add.click();
  await expect(page.getByTestId('review-pool-import-error')).toContainText('坏媒体.mp4');
  await expect(pool.getByLabel('选择素材 R9_素材池.mp4')).toHaveCount(1);
  assert.equal((await getView()).editRevision, undone.editRevision);
  await page.getByTestId(`shot-gap-fill-${planId}`).first().click();
  await selectedAsset.selectOption(original.assetId);
  const trimSlider = page.getByRole('slider', { name: '移动截取选框' });
  await expect(trimSlider).toBeVisible({ timeout: 10_000 });
  await trimSlider.press('ArrowRight');
  const cut = await trimSlider.getAttribute('aria-valuenow');
  const choose = page.getByTestId('shot-gap-import');
  for (files of [[], [bad]]) {
    await choose.click();
    await expect(choose).toBeEnabled();
    await expect(selectedAsset).toHaveValue(original.assetId);
    await expect(trimSlider).toHaveAttribute('aria-valuenow', cut);
    await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 1 句');
    assert.deepEqual((await getView()).shotGaps, undone.shotGaps);
  }
  await expect(page.getByTestId('shot-gap-import-error')).toContainText('无法读取');
  files = [bad, video];
  await choose.click();
  await expect(page.getByTestId('shot-gap-import-notice')).toContainText('已登记');
  await expect(page.getByTestId('shot-gap-import-error')).toContainText('坏媒体.mp4');
  await expect(page.getByTestId('shot-gap-import-error')).not.toContainText(fixture.root);
  const materialValue = await selectedAsset.inputValue();
  assert.equal((await getView()).poolAssets.find(item => item.assetId === materialValue)?.displayName, path.basename(video));
  files = [video];
  await choose.click();
  await expect(choose).toBeEnabled();
  await expect(selectedAsset).toHaveValue(materialValue);
  await expect(selectedAsset.locator('option')).toHaveCount(options.length + 2);
  assert.deepEqual(contexts, Array(6).fill({ batchId: c.project.batchId, planId }));
  const registered = await getView();
  assert.deepEqual(registered.clips, undone.clips);
  assert.deepEqual(registered.shotGaps, undone.shotGaps);
  assert.equal(registered.editRevision, undone.editRevision);
  snapshot().forEach((value, i) => assert.deepEqual(value, frozen[i]));
  assert.deepEqual(originals(), before);
  report.checks.push('两处同一成片登记，取消和坏片保留取段，部分成功、重复选择不改冻结输入与编排');
  await trimSlider.focus();
  for (let step = 0; step < 5; step += 1) await trimSlider.press('ArrowRight');
  await page.getByRole('button', { name: '应用到本句', exact: true }).click();

  // 保存后立即聚焦下一处：当前缺口消失，面板换到第 2 句，人工取段已落库。
  const afterFirst = await poll(async () => {
    const arrangement = await fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
    return arrangement.shotGapCount === 1 ? arrangement : null;
  }, '第一处缺口补齐并读回', 60_000);
  assert.equal(afterFirst.shotGaps[0].lineIndex, 1, '保存后剩下一处缺口（第 2 句）');
  const firstManual = afterFirst.clips.find(clip => clip.formulaSourceId && clip.timelineStartUs === state.arrangement.shotGaps[0].timelineStartUs);
  assert.ok(firstManual, '第一处补镜写入成片片段');
  const importedAsset = afterFirst.poolAssets.find(asset => asset.assetId === firstManual.assetId);
  assert.ok(importedAsset, '补入的原片留在素材池里');
  assert.equal(firstManual.assetId, materialValue, '只有显式选中的导入原片加入本句');
  assert.ok(firstManual.sourceStartUs > 0);
  assert.equal(firstManual.timelineEndUs - firstManual.timelineStartUs,
    state.arrangement.shotGaps[0].timelineEndUs - state.arrangement.shotGaps[0].timelineStartUs, '等长放进缺口');
  await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 2 句', { timeout: 30_000 });
  report.checks.push('导入原片调入出点后应用到本句；保存后自动聚焦下一处，取段等长入缺口');

  // 前一镜已有人工取段。在补镜面板里起播，确认实际画面推进并跨回第二句占位。
  const preview = page.getByRole('region', { name: '成片实时预览' });
  // 在播放前监听解码帧，避免跨入下一句后才轮询到已暂停的视频。
  await preview.locator('video').evaluateAll(videos => {
    for (const video of videos) {
      const record = (_, frame) => {
        if (!video.paused && frame.mediaTime > 0) video.dataset.playedFrame = String(frame.mediaTime);
        else video.requestVideoFrameCallback(record);
      };
      video.requestVideoFrameCallback(record);
    }
  });
  await page.getByTestId('shot-gap-play-previous').click();
  await expect(preview.locator('[data-toggle-play]')).toHaveText('Ⅱ');
  await expect(preview.locator('video[data-played-frame]').first()).toBeAttached({ timeout: 15_000 });
  await expect(preview.getByTestId('preview-shot-gap')).toHaveAttribute('data-gap-line-index', '1');
  await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 2 句');

  // 补第二处：最后一处清零后返回成片预览，不再有待补镜提示。
  const optionsNow = await page.getByTestId('shot-gap-asset').locator('option').allTextContents();
  const g1Index = optionsNow.findIndex(text => text.includes('G1'));
  assert.ok(g1Index >= 0, `第二处仍可从素材库选片：${optionsNow.join(' | ')}`);
  await page.getByTestId('shot-gap-asset').selectOption({ index: g1Index });
  await page.getByRole('button', { name: '应用到本句', exact: true }).click();
  const afterSecond = await poll(async () => {
    const arrangement = await fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
    return arrangement.shotGapCount === 0 ? arrangement : null;
  }, '最后一处缺口补齐', 60_000);
  assert.equal(afterSecond.shotGaps.length, 0);
  assert.equal(afterSecond.clips.filter(clip => clip.formulaSourceId).length, 2, '两处缺口各保存一段人工取段');
  await expect(page.getByTestId('shot-gap-fill-dock')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-summary')).toHaveCount(0, { timeout: 30_000 });
  report.checks.push('最后一处补齐后退出补镜、成片不再显示待补镜');

  // 自动续做一次：执行检查通过并自动排封面，成片恢复可审片。
  const continued = await poll(async () => {
    const view = await workspace();
    const card = view.cards.find(item => item.planId === planId);
    return card?.productionReady && card.coverStatus === 'succeeded' ? card : null;
  }, '补齐后自动续做一次', 120_000);
  assert.equal(continued.approvable, true, '补齐后可以进入审片');
  const confirm = preview.getByRole('button', { name: '确认这条', exact: true });
  await expect(confirm).toBeEnabled({ timeout: 15_000 });
  report.checks.push('人工补齐后不刷新页面，制作检查和封面完成时确认按钮自动可用');
  report.checks.push('最后一处补齐后自动执行检查并排封面，恢复可审片');

  // 双击已保存的人工补镜，向前平移一帧，使入点越过旧核验区间。
  await page.locator('div[class*="clipBlock"]').filter({ hasText: importedAsset.displayName }).first().dblclick();
  const monitor = page.locator('[data-source-monitor]');
  const monitorTrim = monitor.getByRole('slider', { name: '移动截取选框' });
  await monitorTrim.press('ArrowLeft');
  const pendingCut = await monitorTrim.getAttribute('aria-valuenow');
  files = [extra];
  await add.click();
  await expect(page.getByTestId('review-pool-import-notice')).toContainText('素材池已刷新');
  await expect(monitorTrim).toHaveAttribute('aria-valuenow', pendingCut);
  assert.equal((await getView()).editRevision, afterSecond.editRevision);
  report.checks.push('素材池登记后未保存的取段和当前成片保持不变');
  const [trimResponse] = await Promise.all([
    page.waitForResponse(response => response.url().includes(`/outputs/${planId}/clips?`) && response.request().method() === 'POST'),
    monitor.getByRole('button', { name: '完成', exact: true }).click(),
  ]);
  assert.ok(trimResponse.ok(), await trimResponse.text());
  await expect(monitor).toHaveCount(0);
  await expect(confirm).toBeEnabled({ timeout: 30_000 });

  // 刷新后从数据库读回两段人工取段和清零的缺口。
  await page.reload({ waitUntil: 'networkidle' });
  const reloaded = await fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
  assert.equal(reloaded.shotGapCount, 0, '刷新后不再显示缺口');
  assert.equal(reloaded.clips.filter(clip => clip.formulaSourceId).length, 2, '刷新后读回两段人工取段');
  const moved = reloaded.clips.find(clip => clip.clipId === firstManual.clipId);
  assert.notEqual(moved.formulaSourceId, firstManual.formulaSourceId);
  assert.deepEqual(moved, { ...firstManual, sourceStartUs: firstManual.sourceStartUs - 40_000,
    sourceEndUs: firstManual.sourceEndUs - 40_000, formulaSourceId: moved.formulaSourceId });
  report.checks.push('双击人工补镜平移取段，完成后刷新仍保留新入出点与原时间轴位置');
  report.checks.push('刷新后读回两段人工取段与清零缺口');

  // 复现旧草稿中已铺好画面、却还存着旧占位的情况。只改隔离夹具的版本。
  const db = new Database(path.join(fixture.root, 'data', 'workbench.db'), { fileMustExist: true });
  try {
    db.prepare(`UPDATE live_mixcut_output_versions SET arrangementJson=json_set(arrangementJson,
      '$.shotGaps',json(?),'$.blockers',json('["formula_shot_gap_pending"]'),'$.productionReady',json('false')) WHERE id=?`)
      .run(JSON.stringify(state.arrangement.shotGaps), reloaded.outputVersionId);
  } finally { db.close(); }
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(page.getByTestId('accept-shot-coverage')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('preview-shot-gap')).toHaveCount(0);
  await expect(page.getByTestId(`shot-gap-${planId}`)).toHaveCount(0);
  await expect.poll(() => page.locator('[data-batch-timeline-player] canvas').first().evaluate(canvas => {
    const context = canvas.getContext('2d');
    return Boolean(context && context.getImageData(0, 0, canvas.width, canvas.height).data
      .some((v, i) => i % 4 !== 3 && v > 45));
  }), { timeout: 15_000, message: '核对已覆盖区间时播放器实际绘制出彩条原片' }).toBe(true);
  await page.screenshot({ path: path.join(fixture.evidence, 'manual-coverage.png') });
  await page.getByTestId('accept-shot-coverage').click();
  await expect(page.getByTestId('accept-shot-coverage')).toHaveCount(0);
  const accepted = await fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
  assert.equal(accepted.originalShotGaps, undefined);
  assert.deepEqual(accepted.clips, reloaded.clips);
  report.checks.push('已铺好画面的旧占位不再遮挡预览或轨道，采用画面后镜头和时间保持不变');

  // 无缺口时也从有效入点换片、追加。选择器按原片名定位，读回实际保存的取段。
  const g1 = accepted.poolAssets.find(asset => asset.displayName.includes('G1_展示'));
  assert.ok(g1?.usableInUs > 0 && g1.usableOutUs > g1.usableInUs);
  const dropG1 = async target => {
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().includes(`/outputs/${planId}/clips?`) && response.request().method() === 'POST'),
      dragged.dragTo(target),
    ]);
    assert.ok(response.ok(), await response.text());
    return fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
  };
  await expect(add).toHaveCount(0);
  const webReplacement = await dropG1(page.locator('div[class*="clipBlock"]').filter({ hasText: importedAsset.displayName }).first());
  const webClip = webReplacement.clips.find(clip => clip.clipId === firstManual.clipId);
  assert.equal(webClip.assetId, g1.assetId);
  assert.equal(webClip.sourceStartUs, g1.usableInUs);
  assert.equal(webClip.timelineEndUs, moved.timelineEndUs);
  const [undoSwap] = await Promise.all([
    page.waitForResponse(response => response.url().includes(`/outputs/${planId}/clips?`) && response.request().method() === 'POST'),
    page.getByTitle('撤销 (⌘Z)', { exact: true }).click(),
  ]);
  assert.ok(undoSwap.ok(), await undoSwap.text());
  assert.deepEqual((await getView()).clips, accepted.clips);
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await page.evaluate(() => { window.desktopBridge = { chooseMediaFiles: window.chooseTestFiles }; });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(add).toBeEnabled();
  const replaced = await dropG1(page.locator('div[class*="clipBlock"]').filter({ hasText: importedAsset.displayName }).first());
  const changedClip = replaced.clips.find(clip => clip.clipId === firstManual.clipId);
  assert.equal(changedClip.assetId, g1.assetId);
  assert.equal(changedClip.sourceStartUs, g1.usableInUs);
  assert.equal(changedClip.sourceEndUs, g1.usableInUs + moved.sourceEndUs - moved.sourceStartUs);
  assert.equal(changedClip.timelineEndUs, moved.timelineEndUs);
  await expect(page.getByText(/已替换为「G1_展示/)).toBeVisible();
  const appended = await dropG1(page.locator('div[class*="appendZone"]').first());
  const last = appended.clips.at(-1);
  assert.equal(last.assetId, g1.assetId);
  assert.equal(last.sourceStartUs, g1.usableInUs);
  assert.equal(last.sourceEndUs, Math.min(g1.usableOutUs, g1.usableInUs + 3_000_000));
  report.checks.push('无缺口成片拖入已分析素材，等长换片与追加从有效入点开始，出点不超过有效范围');

  assert.deepEqual(originals(), before);
  assert.deepEqual(snapshot(), frozen);
  assert.deepEqual(uploads, []);
  report.checks.push('网页与桌面审片均无上传请求，原片字节和修改时间不变，未新增托管文件');
  assert.deepEqual(errors, [], `页面不能有未捕获错误：${errors.join(' / ')}`);
  report.planId = planId;
  report.gapLineIndexes = gapLineIndexes;
  fs.writeFileSync(path.join(fixture.evidence, 'result.json'), JSON.stringify(report, null, 2));
  console.log('手动补镜页面验收通过：逐处保存、自动聚焦下一处、补齐后续做、刷新读回');
} finally {
  await page?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await fixture.close().catch(() => {});
}
