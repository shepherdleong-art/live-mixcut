import assert from 'node:assert/strict';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ evidence: 'outputs/verification/review-recheck' });
let browser, db;
try {
  await fixture.start();
  const c = await fixture.prepareMixed({ productCode: 'RECHECK', copyCounts: [2] });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  const settings = await fixture.request(`${c.base}/formula/settings${c.q}`);
  db = new Database(path.join(fixture.root, 'data', 'workbench.db'), { fileMustExist: true });
  // 在临时库复现旧版本的排时间失败，后续重试使用真实接口和调度器。
  db.exec(`CREATE TRIGGER fail_first_schedule BEFORE INSERT ON live_mixcut_stage_results
    WHEN EXISTS (SELECT 1 FROM live_mixcut_formula_schedule_stages sc
      JOIN live_mixcut_formula_stages sel ON sel.id=sc.selectionStageId
      JOIN live_mixcut_formula_generation_outputs o ON o.planId=sel.planId
      WHERE sc.id=NEW.stageId AND o.copyIndex=1)
    BEGIN SELECT RAISE(ABORT,'公式声音字幕区间无效'); END`);
  await fixture.request(`${c.base}/formula/generation${c.q}`, {
    requestKey: 'review-recheck', settingsId: settings.saved.id, expectedInputRevision: settings.inputRevision,
  });
  await poll(async () => {
    const status = (await workspace()).formulaGeneration;
    return status?.ready === 1 && status.items[0].retryTaskId;
  }, 'first copy failed, second copy ready', 60_000);
  db.exec('DROP TRIGGER fail_first_schedule');
  const before = await workspace();
  const ttsCount = fixture.calls.filter(call => call.kind === 'tts').length;
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  const page = await browser.newPage({ viewport: { width: 1500, height: 840 } });
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await page.getByTestId('generation-progress-details').locator('summary').click();
  await page.getByRole('button', { name: '去处理', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '处理制作问题' });
  await expect(dialog).toContainText('字幕时间与实际取用的声音不一致');
  await dialog.getByRole('button', { name: '重新排时间', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('generation-progress-counts')).toContainText('就绪 2', { timeout: 30_000 });
  assert.equal((await workspace()).cards[1].versionId, before.cards[1].versionId);
  assert.equal(fixture.calls.filter(call => call.kind === 'tts').length, ttsCount);
  await page.getByTestId('review-ready-outputs').click();
  const preview = page.getByRole('region', { name: '成片实时预览' });
  const confirm = preview.getByRole('button', { name: '确认这条', exact: true });
  await expect(confirm).toBeEnabled();
  const clip = page.locator('div[class*="clipBlock"]').filter({ hasText: 'G1_展示.mp4' }).first();
  await clip.dblclick();
  const monitor = page.locator('[data-source-monitor]');
  await monitor.getByRole('slider', { name: '移动截取选框' }).press('Shift+ArrowRight');
  const updates = [];
  const recordUpdates = async response => {
    if (!response.url().includes(`${c.base}/workspace?`)) return;
    const view = await response.json();
    updates.push([view.batch.status, view.cards[0].executionTask?.status, view.cards[0].approvable]);
  };
  page.on('response', recordUpdates);
  await monitor.getByRole('button', { name: '完成', exact: true }).click();
  await expect(monitor).toHaveCount(0);
  await expect.poll(() => updates.length).toBeGreaterThan(0);
  await expect(confirm).toBeDisabled();
  await expect(preview).toContainText('正在检查本次修改');
  await poll(async () => (await workspace()).cards[0].approvable, 'server rechecked first copy', 30_000);
  try {
    await expect(confirm).toBeEnabled({ timeout: 10_000 });
  } finally {
    console.log('workspace after trim', updates);
  }
  assert(updates.some(([status, , ready]) => status === 'partially_completed' && !ready));
  page.off('response', recordUpdates);
  await confirm.click();
  await poll(async () => (await workspace()).cards[0].approved, 'approve current edit');
  assert.equal((await workspace()).cards[1].approved, false);
  // 制造另一条旧版已保存的越界片段。复检失败时保留按钮，平移后自动复检。
  const second = before.cards[1];
  const url = `${c.base}/outputs/${second.planId}`;
  const v = await fixture.request(`${url}/arrangement${c.q}`);
  const length = v.clips[1].sourceEndUs - v.clips[1].sourceStartUs;
  db.prepare(`UPDATE live_mixcut_output_versions SET arrangementJson=json_set(arrangementJson,
    '$.clips[1].sourceStartUs', ?, '$.clips[1].sourceEndUs', 6240000) WHERE id=?`).run(6_240_000 - length, second.versionId);
  await fixture.request(`${url}/clips${c.q}`, { type: 'set_narration_gain', gainDb: -3,
    expectedEditRevision: v.editRevision, expectedOutputVersionId: v.outputVersionId });
  await poll(async () => (await workspace()).cards[1].executionTask?.status === 'failed', 'old trim rejected');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByRole('button', { name: '隐藏此成片' }).first().click();
  await expect(confirm).toBeDisabled();
  await preview.getByRole('button', { name: /G1_展示.mp4 前移 0.24 秒/ }).click();
  await expect(confirm).toBeEnabled({ timeout: 15_000 });
  const fixed = await fixture.request(`${url}/arrangement${c.q}`);
  assert.equal(fixed.clips[1].sourceEndUs, 6_000_000);
  assert.equal(fixed.clips[1].sourceStartUs, 6_000_000 - length);
  assert.equal((await workspace()).cards[0].approved, true);
  console.log('PASS single retry, manual trim, partial batch recheck, approval and picture recovery');
} finally {
  db?.close();
  await browser?.close();
  await fixture.close();
}
