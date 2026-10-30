// Current V2 through real production HTTP/browser/media; only upstream AI is substituted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
const fixture = await createProductionFixture({ launcher: 'runtime-entry',
  evidence: process.env.LIVE_MIXCUT_STATUS_EVIDENCE || 'outputs/verification/final-review/batch-status' });
let browser, page;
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
  return { ...c, batchId: batch.id, base: `/api/live-mixcut/batches/${batch.id}` };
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
  browser = await chromium.launch({ headless: true, executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  const item = page.getByTestId(`live-mixcut-batch-${c.project.batchId}`);
  await expect(item).toContainText('待生成');
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '生成', exact: true }).click();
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
  await page.reload({ waitUntil: 'networkidle' });
  await expect(item).toContainText('已完成');
  await consistent(c, 'completed');

  // A failed original-speech output and an independently completed narration output.
  fixture.controls.failAsr = true;
  const partial = await fixture.prepareMixed({ productCode: 'STATUS-PARTIAL', scriptRows: [
    [1, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
    [2, '本地验收', 1, 3, 'G1', '收纳更方便。'],
  ] });
  const otherBlank = await copy(partial, '独立空白', false);
  await generate(partial, 'partial-failure');
  const partialView = await poll(async () => { const v = await workspace(partial);
    return v.formulaGeneration?.ready === 1 && v.formulaGeneration.needsAttention === 1
      && v.formulaGeneration.pending === 0 ? v : null;
  }, 'one completed and one real ASR failure', 90_000);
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

  fixture.controls.failAsr = false; fixture.controls.holdJudgment = true;
  const held = await copy(failed, '控制态保持');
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
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  if (page) await page.screenshot({ path: path.join(fixture.evidence, 'sidebar.png'), fullPage: true }).catch(() => {});
  if (browser) await browser.close();
  await fixture.close();
}
