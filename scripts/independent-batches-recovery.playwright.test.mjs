// Real production APIs/browser, SQLite and media; only external AI uses HTTPS fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/06-recovery/batches' });
fs.rmSync(path.join(fixture.evidence, 'failure.png'), { force: true });
let browser, page;
const report = { checks: [] };
const check = (name, details = {}) => report.checks.push({ name, ...details });
const workspace = context => fixture.request(`${context.base}/workspace${context.q}`);
const tasks = context => fixture.request(`${context.base}/tasks${context.q}`);
async function generate(context, key) {
  const settings = await fixture.request(`${context.base}/formula/settings${context.q}`);
  return fixture.request(`${context.base}/formula/generation${context.q}`, {
    requestKey: key, settingsId: settings.saved.id, expectedInputRevision: settings.inputRevision,
  });
}
async function ready(context, count) {
  return poll(async () => {
    const value = await workspace(context);
    if (value.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(value.formulaGeneration));
    return value.formulaGeneration?.ready === count && value.formulaGeneration.finished ? value : null;
  }, `${count} outputs ready`, 90_000);
}
async function copy(context, name, copyInputs = true) {
  const { batch } = await fixture.request('/api/live-mixcut/batches', {
    projectId: context.project.id, sourceBatchId: context.project.batchId, name, copyInputs,
  });
  return { ...context, batchId: batch.id, base: `/api/live-mixcut/batches/${batch.id}` };
}
async function reviseBatchText(context, suffix) {
  let inputs = await fixture.request(`${context.base}/formula/imports${context.q}`);
  let draft = await fixture.request(`${context.base}/formula/imports${context.q}`, {
    action: 'revise_scripts', sessionId: inputs.scripts.sessionId, expectedRevision: inputs.revision,
  }, 'PATCH');
  for (const [index, row] of draft.preview.scriptInputs.entries()) {
    draft = await fixture.request(`${context.base}/formula/imports${context.q}`, {
      action: 'edit_script', sessionId: draft.id, expectedRevision: inputs.revision, expectedDraftRevision: draft.draftRevision,
      key: row.key, values: { ...row.values, '脚本文案': `坐得稳。\n${suffix}${index + 1}。` },
    }, 'PATCH');
  }
  await fixture.request(`${context.base}/formula/imports${context.q}`, {
    sessionId: draft.id, expectedRevision: inputs.revision, expectedDraftRevision: draft.draftRevision, excludedKeys: [],
  }, 'PUT');
  // 新规矩把有效片段结论绑定到这条脚本实际要念的台词；改稿后必须按新台词重跑
  // 一次素材分析，生成才会读到当前输入确认的边界。
  const notes = await fixture.request(`${context.base}/formula/material-notes${context.q}`);
  const analyzed = await fixture.request(`${context.base}/formula/material-notes${context.q}`, {
    expectedRevision: notes.revision, visionProviderId: context.provider.id,
  }, 'POST');
  assert.equal(analyzed.run.state, 'completed', JSON.stringify(analyzed.run));
  const settings = await fixture.request(`${context.base}/formula/settings${context.q}`);
  await fixture.request(`${context.base}/formula/settings${context.q}`, {
    expectedInputRevision: settings.inputRevision, expectedSettingsRevision: settings.saved.revision,
    scriptsSessionId: settings.scriptsSessionId, settings: settings.saved.settings,
  }, 'PUT');
}
try {
  await fixture.start();
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const context = await fixture.prepareMixed({ productCode: 'BATCH06', scriptRows: [
    [11, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
    [22, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n收纳更方便。'],
  ], copyCounts: [2, 1] });
  const generation = await generate(context, 'multiple-scripts-copies');
  assert.equal(generation.outputCount, 3);
  const completed = await ready(context, 3);
  assert.equal(completed.cards.length, 3);
  assert.deepEqual(completed.formulaGeneration.items.map(item => [item.scriptNumber, item.copyIndex]), [['11', 1], ['11', 2], ['22', 1]]);
  const originalStates = [];
  for (const card of completed.cards) {
    const arrangement = await fixture.request(`${context.base}/outputs/${card.planId}/arrangement${context.q}`);
    assert(arrangement.editable && arrangement.formulaPreview);
    assert.deepEqual(arrangement.clips.map(clip => clip.assetId), context.assets.map(asset => asset.assetId));
    originalStates.push({ planId: card.planId, outputVersionId: arrangement.outputVersionId, editRevision: arrangement.editRevision });
  }
  check('multiple scripts/copies preserve formula ownership and distinct plans', { generation, originalStates });

  const cloned = await copy(context, '复制输入验证');
  const copiedInputs = await fixture.request(`${cloned.base}/formula/imports${cloned.q}`);
  const sourceInputs = await fixture.request(`${context.base}/formula/imports${context.q}`);
  const copiedSettings = await fixture.request(`${cloned.base}/formula/settings${cloned.q}`);
  assert.deepEqual(copiedInputs.scripts.rows, sourceInputs.scripts.rows);
  assert.notEqual(copiedSettings.scriptsSessionId, context.settings.scriptsSessionId);
  assert.deepEqual(copiedSettings.saved.settings, context.settings.saved.settings);
  assert.equal((await workspace(cloned)).cards.length, 0);
  assert.equal((await tasks(cloned)).tasks.length, 0, 'copying inputs never copies production history');
  const blank = await copy(context, '空白批次验证', false);
  const blankInputs = await fixture.request(`${blank.base}/formula/imports${blank.q}`);
  assert(!blankInputs.scripts || blankInputs.scripts.rows.length === 0);
  assert.equal((await workspace(blank)).cards.length, 0);
  check('copy and blank batches isolate confirmed inputs from production history', { cloneBatchId: cloned.batchId, blankBatchId: blank.batchId });

  await page.goto(`${fixture.origin}/live-mixcut/${context.project.id}`, { waitUntil: 'networkidle' });
  // 准备素材步骤默认收起批次概览；先展开才能操作批次卡片。
  await page.getByRole('button', { name: '批次概览', exact: true }).click();
  const batchItem = page.getByTestId(`live-mixcut-batch-${cloned.batchId}`);
  await expect(batchItem).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await batchItem.getByRole('button', { name: '归档批次 复制输入验证', exact: true }).click();
  await expect(batchItem).toHaveCount(0);
  await page.getByRole('checkbox', { name: '显示已归档' }).check();
  await expect(batchItem).toBeVisible();
  await batchItem.getByRole('button', { name: '恢复批次 复制输入验证', exact: true }).click();
  await expect(batchItem.getByText('已归档', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(fixture.evidence, 'batches-restored.png'), fullPage: true });
  check('production UI archive/restore retains batches');

  await reviseBatchText(cloned, '暂停后继续');
  fixture.controls.holdJudgment = true;
  const priorJudgments = fixture.calls.filter(call => call.kind === 'judgment').length;
  await generate(cloned, 'paused-copy');
  await poll(() => fixture.calls.filter(call => call.kind === 'judgment').length > priorJudgments, 'copied batch running judgment');
  const frozen = await fixture.request(`${cloned.base}/formula/settings${cloned.q}`);
  const rejected = await fetch(`${fixture.origin}${cloned.base}/formula/settings${cloned.q}`, { method: 'PUT',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedInputRevision: frozen.inputRevision,
      expectedSettingsRevision: frozen.saved.revision, scriptsSessionId: frozen.scriptsSessionId, settings: frozen.saved.settings }) });
  assert.equal(rejected.status, 409, 'running production inputs are frozen');
  const running = await workspace(cloned);
  assert(running.formulaGeneration.items.some(item => item.phase === 'AI 判断' && item.status === 'running'));
  await fixture.request(`${cloned.base}/control${cloned.q}`, { action: 'pause' });
  await poll(async () => (await tasks(cloned)).tasks.every(task => task.status !== 'running'), 'paused attempts settle');
  fixture.controls.holdJudgment = false; fixture.controls.release();
  const paused = await workspace(cloned);
  assert.equal(paused.batch.controlState, 'paused');
  assert(paused.cards.every(card => !card.productionReady), 'late judgment replies cannot publish paused attempts');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '批次概览', exact: true }).click();
  await batchItem.getByRole('button', { name: /复制输入验证/ }).first().click();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByText('已暂停', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'paused-progress.png'), fullPage: true });
  await fixture.request(`${cloned.base}/control${cloned.q}`, { action: 'resume' });
  const resumed = await ready(cloned, 3);
  assert(!resumed.cards.some(card => originalStates.some(old => old.planId === card.planId)));
  const resumeTasks = await tasks(cloned);
  assert(resumeTasks.tasks.some(task => task.attempts.some(attempt => attempt.status === 'interrupted') && task.status === 'succeeded'));
  check('pause/resume and frozen-input rejection preserve distinct batch output identities', { batchId: cloned.batchId });

  const stopped = await copy(context, '停止与迟到结果');
  await reviseBatchText(stopped, '停止后不发布');
  fixture.controls.holdJudgment = true;
  const beforeStop = fixture.calls.filter(call => call.kind === 'judgment').length;
  await generate(stopped, 'stopped-copy');
  await poll(() => fixture.calls.filter(call => call.kind === 'judgment').length > beforeStop, 'stoppable judgment');
  await fixture.request(`${stopped.base}/control${stopped.q}`, { action: 'stop' });
  await poll(async () => (await tasks(stopped)).tasks.every(task => !['running', 'queued'].includes(task.status)), 'stopped attempts settle');
  fixture.controls.holdJudgment = false; fixture.controls.release();
  const stoppedState = await workspace(stopped);
  assert.equal(stoppedState.batch.controlState, 'stopped');
  assert(stoppedState.cards.every(card => !card.productionReady));
  const stoppedAttempts = (await tasks(stopped)).tasks.map(task => [task.id, task.attemptCount, task.status]);
  check('stop invalidates held replies and publishes no fake timeline', { batchId: stopped.batchId });

  // 新规矩在生成前就拦缺原声，改用真实配音上游失败来构造可重试的任务级失败。
  fixture.controls.failTtsMatch = '轻松擦洗';
  const failed = await fixture.prepareMixed({ productCode: 'RETRY06' });
  await generate(failed, 'failure-retry');
  const failure = await poll(async () => {
    const view = await workspace(failed);
    return view.formulaGeneration?.needsAttention === 1 ? view : null;
  }, 'actual narration error is visible');
  const item = failure.formulaGeneration.items[0];
  // 断言夹具真实注入的上游失败，而不是任何含 500 的字数/耗时。
  // 详情按设计只显示可恢复的通用提示，不泄漏上游私有诊断（见 narration.test）。
  assert(fixture.calls.some(call => call.kind === 'tts_failed' && call.text.includes('轻松擦洗')),
    `失败任务必须来自目标文案的真实配音失败：${JSON.stringify(fixture.calls.filter(call => call.kind === 'tts_failed'))}`);
  assert.equal(item.detail, '配音处理失败，请检查服务后重试',
    `任务详情必须是配音失败的可恢复提示：${item.detail}`);
  assert(item.retryTaskId);
  assert.equal(failure.cards[0].productionReady, false);
  fixture.controls.failTtsMatch = null;
  await fixture.request(`/api/live-mixcut/tasks/${item.retryTaskId}/retry${failed.q}`, {});
  const recovered = await ready(failed, 1);
  assert.equal(recovered.cards[0].planId, item.planId);
  const retry = await fixture.request(`/api/live-mixcut/tasks/${item.retryTaskId}${failed.q}`);
  assert.equal(retry.attemptCount, 2);
  assert.deepEqual(retry.attempts.map(attempt => attempt.status), ['failed', 'succeeded']);
  const foreign = await fetch(`${fixture.origin}${context.base}/workspace?projectId=${failed.project.id}`);
  assert.equal(foreign.status, 404, 'task ownership cannot cross between imported projects');
  check('visible upstream failure retries same task/plan without foreign ownership', { taskId: item.retryTaskId, planId: item.planId });

  const callsBeforeRestart = fixture.calls.length;
  await fixture.stop(); await fixture.start();
  const afterRestart = await ready(context, 3);
  assert.deepEqual(afterRestart.cards.map(card => card.planId), originalStates.map(state => state.planId));
  for (const prior of originalStates) {
    const arrangement = await fixture.request(`${context.base}/outputs/${prior.planId}/arrangement${context.q}`);
    assert.equal(arrangement.outputVersionId, prior.outputVersionId);
    assert.equal(arrangement.editRevision, prior.editRevision);
  }
  assert.deepEqual((await tasks(stopped)).tasks.map(task => [task.id, task.attemptCount, task.status]), stoppedAttempts);
  assert.equal(fixture.calls.length, callsBeforeRestart, 'restart neither repeats completed AI work nor resumes stopped tasks');
  check('restart preserves successful output revisions and stopped tasks');
  assert.deepEqual(pageErrors, []); assert.deepEqual(fixture.errors, []);
  Object.assign(report, { calls: fixture.calls, pageErrors, fixtureErrors: fixture.errors, projectId: context.project.id });
  console.log('PASS current V2 multibatch/copies, copy/blank/archive, pause/stop, retry, freeze and restart');
} catch (error) {
  report.failure = error.stack;
  if (page) await page.screenshot({ path: path.join(fixture.evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close();
  await fixture.close();
}
