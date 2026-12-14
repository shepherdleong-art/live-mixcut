// Current V2 through real production HTTP/browser/media; only upstream AI is substituted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';
const fixture = await createProductionFixture({ launcher: 'runtime-entry',
  evidence: process.env.LIVE_MIXCUT_STATUS_EVIDENCE || 'outputs/verification/final-review/batch-status' });
let browser, page, blockedRenderDirectory, blockedRenderParked;
const report = { checks: [], root: fixture.root, buildId: fs.readFileSync(path.join(fixture.buildRoot, '.next/BUILD_ID'), 'utf8').trim() };
const workspace = c => fixture.request(`${c.base}/workspace${c.q}`);
const batches = c => fixture.request(`/api/live-mixcut/batches${c.q}&includeArchived=1`);
async function generate(c, key) {
  const settings = await fixture.request(`${c.base}/formula/settings${c.q}`);
  return fixture.request(`${c.base}/formula/generation${c.q}`, { requestKey: key,
    settingsId: settings.saved.id, expectedInputRevision: settings.inputRevision });
}
async function copy(c, name, copyInputs = true) {
  const { batch } = await fixture.request('/api/live-mixcut/batches', { projectId: c.project.id,
    sourceBatchId: c.batchId || c.project.batchId, name, copyInputs });
  const next = { ...c, batchId: batch.id, base: `/api/live-mixcut/batches/${batch.id}` };
  if (copyInputs) {
    // 复制输入不会复制按绑定冻结的有效片段结论；新批次要先按新绑定重跑素材分析，
    // 生成才会拿到「新规则确认的有效片段」。
    const notes = await fixture.request(`${next.base}/formula/material-notes${next.q}`);
    const analyzed = await fixture.request(`${next.base}/formula/material-notes${next.q}`,
      { expectedRevision: notes.revision, visionProviderId: c.provider.id }, 'POST');
    assert.equal(analyzed.run.state, 'completed', JSON.stringify(analyzed.run));
  }
  return next;
}
// 复制输入会继承同样的文案与素材，AI 判断会命中旧缓存；要验证「暂停/停止后迟到结果
// 不发布」必须让判断真的再跑一次，所以先改稿并按新台词重跑素材分析。
async function reviseBatchText(context, suffix) {
  const inputs = await fixture.request(`${context.base}/formula/imports${context.q}`);
  let draft = await fixture.request(`${context.base}/formula/imports${context.q}`, {
    action: 'revise_scripts', sessionId: inputs.scripts.sessionId, expectedRevision: inputs.revision,
  }, 'PATCH');
  for (const [index, row] of draft.preview.scriptInputs.entries()) {
    draft = await fixture.request(`${context.base}/formula/imports${context.q}`, {
      action: 'edit_script', sessionId: draft.id, expectedRevision: inputs.revision, expectedDraftRevision: draft.draftRevision,
      key: row.key, values: { ...row.values, '脚本文案': `${row.values['脚本文案']}\n${suffix}${index + 1}。` },
    }, 'PATCH');
  }
  await fixture.request(`${context.base}/formula/imports${context.q}`, {
    sessionId: draft.id, expectedRevision: inputs.revision, expectedDraftRevision: draft.draftRevision, excludedKeys: [],
  }, 'PUT');
  const notes = await fixture.request(`${context.base}/formula/material-notes${context.q}`);
  const analyzed = await fixture.request(`${context.base}/formula/material-notes${context.q}`,
    { expectedRevision: notes.revision, visionProviderId: context.provider.id }, 'POST');
  assert.equal(analyzed.run.state, 'completed', JSON.stringify(analyzed.run));
  const settings = await fixture.request(`${context.base}/formula/settings${context.q}`);
  await fixture.request(`${context.base}/formula/settings${context.q}`, {
    expectedInputRevision: settings.inputRevision, expectedSettingsRevision: settings.saved.revision,
    scriptsSessionId: settings.scriptsSessionId, settings: settings.saved.settings,
  }, 'PUT');
}
async function consistent(c, expected) {
  const id = c.batchId || c.project.batchId;
  const list = await batches(c), view = await workspace(c);
  const detail = await fixture.request(`${c.base}${c.q}`);
  const tasks = await fixture.request(`${c.base}/tasks${c.q}`);
  for (const batch of [list.batches.find(b => b.id === id), view.batch, detail.batch, tasks.batch]) {
    assert.equal(batch.status, expected, `${id}: list/detail/workspace/tasks agree on current production`);
  }
  return view;
}
try {
  await fixture.start();
  const c = await fixture.prepareMixed({ productCode: 'STATUS' });
  const { batch: blank } = await fixture.request('/api/live-mixcut/batches', { projectId: c.project.id, name: '空白批次', copyInputs: false });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  const item = page.getByTestId(`live-mixcut-batch-${c.project.batchId}`);
  await expect(item).toContainText('待生成');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  // 生成按钮在可生成清单读完前就可见；必须等清单确认后再点，否则点击会被
  // 尚未就绪的上游检查直接忽略（不发起 generation）。
  await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  // 点一次生成后必须留在本批次的「生成设置」：此刻一条都还没就绪，跳到检查成片
  // 只会是空白页。下面同时证明页签没被轮询切走、明细默认收起。
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('generation-progress')).toBeVisible();
  await expect(page.getByTestId('generation-progress')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: path.join(fixture.evidence, 'progress-bottom.png') });
  await expect(page.getByTestId('generation-progress-counts')).toContainText('配镜');
  await expect(page.getByTestId('generation-progress-counts')).toContainText('制作');
  await expect(page.getByTestId('generation-progress-counts')).toContainText('待补');
  await expect(page.getByTestId('generation-progress-details')).toHaveJSProperty('open', false);
  await expect(page.getByRole('region', { name: '生成设置' })).toBeVisible();
  await expect(page.getByTestId('batch-unified-review-screen')).toHaveCount(0);
  // 明细展开 + 桌面窗口压到 620 高时，三个脚本页签和下方设置仍要到达：
  // 页签逐个能点，设置区能滚到最后的主按钮上（不是被压成 0 高无处可滚）。
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.getByTestId('generation-progress-details').locator('summary').click();
  await expect(page.getByTestId('generation-progress-details')).toHaveJSProperty('open', true);
  // 第二步自己必须是滚动容器：桌面宽度不能再用 overflow-hidden 把页签和设置裁掉。
  const sectionOverflow = await page.getByRole('region', { name: '实拍公式混剪输入' })
    .evaluate(el => getComputedStyle(el).overflowY);
  assert.notEqual(sectionOverflow, 'hidden', `第二步要能整段滚动：${sectionOverflow}`);
  for (const tab of ['settings', 'prepare', 'review', 'prepare', 'settings']) {
    await page.getByTestId(`script-tab-${tab}`).click();
    await expect(page.getByTestId(`script-tab-${tab}`)).toHaveAttribute('aria-pressed', 'true');
  }
  const saveSettings = page.getByRole('button', { name: '保存生成设置', exact: true });
  await saveSettings.scrollIntoViewIfNeeded();
  const saveSettingsBox = await saveSettings.boundingBox();
  assert(saveSettingsBox && saveSettingsBox.y >= 0 && saveSettingsBox.y + saveSettingsBox.height <= 620,
    `矮窗口下设置区必须能滚动到达：${JSON.stringify(saveSettingsBox)}`);
  await page.setViewportSize({ width: 1600, height: 1100 });
  report.checks.push('生成后留在生成设置，明细默认收起，矮窗口下三页签与设置区仍可到达');
  const completed = await poll(async () => { const v = await workspace(c);
    if (v.formulaGeneration?.needsAttention) throw Error(JSON.stringify(v.formulaGeneration));
    return v.formulaGeneration?.finished ? v : null;
  }, 'real V2 output ready', 90_000);
  report.completedWorkspace = { batch: completed.batch, counts: completed.counts };
  report.list = await batches(c); report.sidebar = await item.innerText();
  assert.equal(report.list.batches.find(b => b.id === c.project.batchId).status, 'completed', 'public batch list must reflect completed current V2 work');
  assert.equal(report.list.batches.find(b => b.id === blank.id).status, 'draft', 'another batch remains untouched');
  await expect(item).toContainText('已完成', { timeout: 15_000 });
  await expect(item).toContainText('已生成');
  // 就绪后也不用点步骤条：进度面板里「查看已就绪成片」直接进入有内容的预览。
  await expect(page.getByTestId('generation-progress-counts')).toContainText('就绪 1');
  await expect(page.getByTestId('review-ready-outputs')).toBeEnabled();
  await page.getByTestId('review-ready-outputs').click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible();
  await expect(page.locator('section[aria-label="成片实时预览"]')).toBeVisible();
  for (const height of [900, 620]) {
    await page.setViewportSize({ width: 1417, height });
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, 1000);
    await expect.poll(() => page.evaluate(() => {
      const toolbar = document.querySelector('body > header').getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="实拍混剪步骤"]').getBoundingClientRect();
      const review = document.querySelector('[data-testid="batch-unified-review-screen"]').getBoundingClientRect();
      return { overlap: toolbar.bottom > nav.top || nav.bottom > review.top || review.top > 65,
        overflow: review.bottom > innerHeight + 1 || scrollY > 1 };
    })).toEqual({ overlap: false, overflow: false });
  }
  await page.setViewportSize({ width: 1600, height: 1100 });
  await expect(page.getByText('成片尚未就绪，暂无可播放画面。')).toHaveCount(0);
  report.checks.push('就绪后从进度面板进入审片，预览区是有画面的成片');
  await page.reload({ waitUntil: 'networkidle' });
  await expect(item).toContainText('已完成');
  await consistent(c, 'completed');

  // A completed generation can still have fresh formal export work. The UI must
  // observe that worker and finish its own two-step publication without another click.
  const callsBeforeExport = fixture.calls.length;
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace(c)).cards[0]?.approved, 'review saved before formal export');
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择成片 1', exact: true }).check();
  const exportResponses = [];
  page.on('response', async response => {
    if (response.url().includes(`${c.base}/exports?`) && response.request().method() === 'POST')
      exportResponses.push(await response.json());
  });
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const published = await poll(async () => {
    const value = await workspace(c); const card = value.cards[0];
    assert.equal(value.batch.status, 'completed', 'formal rendering must not falsify completed generation status');
    if (card.fullRenderTask?.status === 'failed') throw Error(JSON.stringify(card.fullRenderTask));
    return card.exportStatus === 'exported' ? card : null;
  }, 'UI automatically publishes completed formal render', 15_000);
  assert(published.currentFormalArtifact?.video && published.currentFormalArtifact?.cover);
  await expect(page.getByTestId(`batch-export-preview-${published.planId}`)).toBeVisible();
  assert(exportResponses.some(result => result.items.some(item => item.status === 'render_queued')));
  assert(exportResponses.some(result => result.items.some(item => item.status === 'published')));
  assert.equal(fixture.calls.length, callsBeforeExport, 'formal export reuses real prepared media without new AI work');
  report.uiAutoPublication = { exportResponses, video: published.currentFormalArtifact.video, cover: published.currentFormalArtifact.cover };
  report.checks.push('completed generation keeps observing real formal render and automatically publishes video/cover');

  // Real filesystem fault: allow reading existing renders, deny new candidate directories.
  // A failed formal task must be observed too, while preserving the last publication.
  const priorVideoPath = path.join(fixture.root, 'storage', published.currentFormalArtifact.video.relativePath);
  const priorVideoBytes = fs.readFileSync(priorVideoPath);
  let revised = await fixture.request(`${c.base}/outputs/${published.planId}/arrangement${c.q}`);
  await fixture.request(`${c.base}/outputs/${published.planId}/clips${c.q}`, {
    type: 'set_narration_gain', gainDb: -9, expectedOutputVersionId: revised.outputVersionId,
    expectedEditRevision: revised.editRevision,
  });
  await poll(async () => (await workspace(c)).cards[0]?.approvable, 'new edit checked before fault');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace(c)).cards[0]?.approved, 'new edit approved');
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择成片 1', exact: true }).check();
  // Windows 上 chmod 不能阻止在目录里新建文件。把 renders 占成同名文件，让真实
  // 渲染在创建候选目录时得到跨平台一致的文件系统错误，而不是伪造渲染失败。
  blockedRenderDirectory = path.join(fixture.root, 'storage/live-mixcut/renders');
  blockedRenderParked = `${blockedRenderDirectory}-blocked-parked`;
  fs.renameSync(blockedRenderDirectory, blockedRenderParked);
  fs.writeFileSync(blockedRenderDirectory, 'renders path is occupied by a file');
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const formalFailure = await poll(async () => {
    const card = (await workspace(c)).cards[0]; return card.fullRenderTask?.status === 'failed' ? card : null;
  }, 'real candidate-directory permission failure', 15_000);
  await expect(page.getByText(/渲染失败，已停止自动导出/)).toBeVisible({ timeout: 10_000 });
  assert.equal(formalFailure.currentFormalArtifact.video.id, published.currentFormalArtifact.video.id);
  assert.deepEqual(fs.readFileSync(priorVideoPath), priorVideoBytes, 'failed candidate cannot replace published media');
  fs.rmSync(blockedRenderDirectory, { force: true });
  fs.renameSync(blockedRenderParked, blockedRenderDirectory);
  blockedRenderDirectory = null; blockedRenderParked = null;
  await page.getByRole('button', { name: '重试导出', exact: true }).click();
  const retriedPublication = await poll(async () => {
    const card = (await workspace(c)).cards[0];
    return card.exportStatus === 'exported' && !card.formalOutdated
      && card.currentFormalArtifact?.video.id !== published.currentFormalArtifact.video.id ? card : null;
  }, 'UI retry automatically publishes current edited render', 15_000);
  await expect(page.getByTestId(`batch-export-preview-${retriedPublication.planId}`)).toBeVisible();
  assert.equal(fixture.calls.length, callsBeforeExport);
  report.uiAutoPublication.retryVideo = retriedPublication.currentFormalArtifact.video;
  report.checks.push('formal failure is visible, preserves publication, and UI retry automatically exports the new current render');


  // A failed narration output and an independently completed output. 新规矩在生成前
  // 就拦缺原声，不能再用 ASR 失败构造任务级失败；改让其中一条文案的真实配音上游失败。
  fixture.controls.failTtsMatch = '轻松擦洗';
  const partial = await fixture.prepareMixed({ productCode: 'STATUS-PARTIAL', scriptRows: [
    [1, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
    [2, '本地验收', 1, 3, 'G1', '收纳更方便。'],
  ] });
  const otherBlank = await copy(partial, '独立空白', false);
  // 在真实界面上只点一次「生成」，从零条就绪推进到部分就绪：之后不再点任何控件，
  // 数量靠后台任务与 3 秒轮询自己涨上来。
  await page.goto(partial.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('batch-unified-review-screen')).toHaveCount(0);
  const partialView = await poll(async () => { const v = await workspace(partial);
    return v.formulaGeneration?.ready === 1 && v.formulaGeneration.needsAttention === 1
      && v.formulaGeneration.pending === 0 ? v : null;
  }, 'one completed and one real narration failure', 90_000);
  // 轮询把数量推上来后仍停在生成设置；一行数量如实分成四类，明细按需打开。
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('generation-progress-counts')).toContainText('就绪 1');
  await expect(page.getByTestId('generation-progress-counts')).toContainText('待补 1');
  await page.getByTestId('generation-progress-details').locator('summary').click();
  // 待补镜那条仍能打开处理入口；同批已就绪的照常主动审片。
  await page.getByTestId('generation-progress').getByRole('button', { name: '去处理' }).click();
  await expect(page.getByRole('dialog', { name: '处理制作问题' })).toBeVisible();
  await page.getByRole('button', { name: '关闭制作问题' }).click();
  await page.getByTestId('review-ready-outputs').click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible();
  await expect(page.getByText('成片尚未就绪，暂无可播放画面。')).toHaveCount(0);
  // 预览默认跟着第一条成片，所以这里断言已就绪那条在审片工作台里确实可确认。
  await expect(page.getByText('制作检查通过，可以预览并确认成片')).toBeVisible();
  report.checks.push('界面点一次生成后从零条就绪推进到部分就绪：停留页签、四类数量、待补入口与主动审片都在');
  await consistent(partial, 'partially_completed');
  await page.goto(partial.taskUrl, { waitUntil: 'networkidle' });
  const partialItem = page.getByTestId(`live-mixcut-batch-${partial.project.batchId}`);
  await expect(partialItem).toContainText('部分完成');
  const failed = await copy(partial, '全部失败');
  const settings = await fixture.request(`${failed.base}/formula/settings${failed.q}`);
  await fixture.request(`${failed.base}/formula/settings${failed.q}`, {
    expectedInputRevision: settings.inputRevision, expectedSettingsRevision: settings.saved.revision,
    scriptsSessionId: settings.scriptsSessionId,
    settings: { ...settings.saved.settings, selections: [settings.saved.settings.selections[0]] },
  }, 'PUT');
  await generate(failed, 'all-failed');
  await poll(async () => { const v = await workspace(failed);
    return v.formulaGeneration?.pending === 0 && v.formulaGeneration.needsAttention === 1 ? v : null;
  }, 'failed sibling reports actual failure', 90_000);
  await consistent(failed, 'failed');
  // Keep the partial batch selected: sibling status must update without navigation.
  await expect(page.getByTestId(`live-mixcut-batch-${failed.batchId}`)).toContainText('失败', { timeout: 15_000 });
  await expect(partialItem).toContainText('部分完成');
  const siblingStates = await batches(partial);
  assert.equal(siblingStates.batches.find(b => b.id === otherBlank.batchId).status, 'draft');
  await consistent(c, 'completed');
  report.checks.push('partial and total failure agree across APIs; independent blank/completed siblings are unchanged');

  // 停止批次只让没做完的工作停手：已经做好的成片仍算就绪，仍能从进度面板进去审。
  fixture.controls.failTtsMatch = null;
  const stoppedReady = await copy(failed, '停止后仍可审');
  await generate(stoppedReady, 'stopped-still-reviewable');
  await poll(async () => (await workspace(stoppedReady)).formulaGeneration?.finished, 'ready before stop', 90_000);
  await fixture.request(`${stoppedReady.base}/control${stoppedReady.q}`, { action: 'stop' });
  const stoppedReadyView = await workspace(stoppedReady);
  assert.equal(stoppedReadyView.batch.controlState, 'stopped');
  const stoppedTotal = stoppedReadyView.formulaGeneration.total;
  assert(stoppedTotal > 0);
  assert.equal(stoppedReadyView.formulaGeneration.ready, stoppedTotal, '停止不能把已经做好的成片退回制作中');
  assert.equal(stoppedReadyView.formulaGeneration.counts.ready, stoppedTotal);
  assert(stoppedReadyView.cards.every(card => !card.approvable), '停止后不再允许批量确认');
  await page.goto(stoppedReady.taskUrl, { waitUntil: 'networkidle' });
  // 准备素材会收起批次概览给图库腾宽度；先展开，再选中这条已停止的批次。
  await page.getByRole('button', { name: '批次概览' }).click();
  await page.getByTestId(`live-mixcut-batch-${stoppedReady.batchId}`).getByRole('button').first().click();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('generation-progress-counts')).toContainText(`就绪 ${stoppedTotal}`, { timeout: 30_000 });
  await expect(page.getByTestId('review-ready-outputs')).toBeEnabled();
  await page.getByTestId('review-ready-outputs').click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible();
  await expect(page.locator('section[aria-label="成片实时预览"]')).toBeVisible();
  report.checks.push('停止批次后已就绪成片仍算就绪，并能从进度面板进入有画面的审片');
  await page.goto(partial.taskUrl, { waitUntil: 'networkidle' });

  fixture.controls.failTtsMatch = null; fixture.controls.holdJudgment = true;
  const held = await copy(failed, '控制态保持');
  await reviseBatchText(held, '暂停后继续');
  const beforeJudgment = fixture.calls.filter(call => call.kind === 'judgment').length;
  await generate(held, 'held-for-control');
  await poll(() => fixture.calls.filter(call => call.kind === 'judgment').length > beforeJudgment, 'real judgment held');
  await fixture.request(`${held.base}/control${held.q}`, { action: 'pause' });
  const heldItem = page.getByTestId(`live-mixcut-batch-${held.batchId}`);
  await expect(heldItem).toContainText('已暂停', { timeout: 15_000 });
  assert.equal((await workspace(held)).batch.controlState, 'paused');
  await fixture.request(`${held.base}/control${held.q}`, { action: 'stop' });
  await expect(heldItem).toContainText('已停止', { timeout: 15_000 });
  fixture.controls.holdJudgment = false; fixture.controls.release();
  const stopped = await workspace(held);
  assert.equal(stopped.batch.controlState, 'stopped');
  assert(stopped.cards.every(card => !card.productionReady));
  await consistent(partial, 'partially_completed');
  await consistent(failed, 'failed');
  report.checks.push('pause/stop are separate control states and late replies do not complete stopped work');

  const retryId = partialView.formulaGeneration.items.find(item => item.retryTaskId)?.retryTaskId;
  assert(retryId);
  await fixture.request(`/api/live-mixcut/tasks/${retryId}/retry${partial.q}`, {});
  await poll(async () => (await workspace(partial)).formulaGeneration?.finished, 'partial failure retried to completion', 90_000);
  await consistent(partial, 'completed');
  await expect(partialItem).toContainText('已完成', { timeout: 15_000 });
  await consistent(failed, 'failed');
  report.checks.push('retry advances only its current batch from partial to completed');

  const priorVersion = (await workspace(c)).batch.currentVersionId;
  const input = await fixture.request(`${c.base}/formula/settings${c.q}`);
  await fixture.request(`${c.base}/formula/input-revisions${c.q}`, {
    expectedBatchVersionId: priorVersion, expectedInputRevision: input.inputRevision,
  });
  const editing = await consistent(c, 'completed');
  assert.equal(editing.batch.currentVersionId, priorVersion, 'opening input edits preserves the existing completed result');
  assert(editing.formulaGeneration.inputRevisionOpen);
  report.checks.push('opening an input revision keeps historical/current completed results intact');

  fixture.controls.holdJudgment = true;
  await generate(c, 'new-current-input');
  const next = await consistent(c, 'running');
  assert.notEqual(next.batch.currentVersionId, priorVersion);
  assert.equal(next.formulaGeneration.ready, 0, 'previous completed generation cannot complete the new input');
  assert(!next.cards.some(card => completed.cards.some(old => old.planId === card.planId)));
  await fixture.request(`${c.base}/control${c.q}`, { action: 'stop' });
  fixture.controls.holdJudgment = false; fixture.controls.release();
  report.checks.push('new input has independent running state and plan IDs; old completed outputs are not counted');

  const calls = fixture.calls.length;
  await fixture.stop(); await fixture.start();
  assert.equal((await workspace(c)).batch.controlState, 'stopped');
  await consistent(partial, 'completed'); await consistent(failed, 'failed');
  assert.equal((await workspace(held)).batch.controlState, 'stopped');
  assert.equal(fixture.calls.length, calls, 'restart does not repeat completed or stopped AI work');
  await page.goto(`${fixture.origin}/live-mixcut/${partial.project.id}`, { waitUntil: 'networkidle' });
  await expect(partialItem).toContainText('已完成');
  await expect(page.getByTestId(`live-mixcut-batch-${failed.batchId}`)).toContainText('失败');
  report.checks.push('real service restart preserves each aggregate and starts no duplicate work');
  assert.deepEqual(errors, []); assert.deepEqual(fixture.errors, []);
  report.checks.push('success is consistent in public list, live sidebar and reloaded sidebar; blank sibling stays draft');
  report.calls = fixture.calls; report.fixtureErrors = fixture.errors;
  console.log('PASS current V2 batch status, live/reloaded sidebar, partial/failure/control/retry/current-input isolation and restart');
} catch (e) { report.failure = e.stack; throw e; }
finally {
  if (blockedRenderDirectory) {
    fs.rmSync(blockedRenderDirectory, { force: true });
    if (blockedRenderParked && fs.existsSync(blockedRenderParked)) fs.renameSync(blockedRenderParked, blockedRenderDirectory);
  }
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  if (page) await page.screenshot({ path: path.join(fixture.evidence, 'sidebar.png'), fullPage: true }).catch(() => {});
  if (browser) await browser.close();
  await fixture.close();
}
