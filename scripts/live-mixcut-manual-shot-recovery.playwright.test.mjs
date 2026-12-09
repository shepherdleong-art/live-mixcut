// 工单 08 页面验收：真实生产构建里造一条含两处缺口的草稿，从缺口块「补镜」进素材库、
// 调入出点、「应用到本句」，保存后自动聚焦下一处；补齐最后一处后自动续做一次，
// 刷新后从数据库读回两段人工取段。只替换上游模型服务，SQLite、调度、媒体和前端都是真实产物。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ launcher: 'runtime-entry',
  evidence: process.env.LIVE_MIXCUT_RECOVERY_EVIDENCE || 'outputs/verification/08-manual-shot-recovery' });
let browser, page;
const report = { checks: [], root: fixture.root };
try {
  await fixture.start();
  fixture.controls.gapLineMatch = '缺口演示';
  const c = await fixture.prepareMixed({ productCode: 'GAP08', audioMode: 'narration', scriptRows: [
    [81, '本地验收', 2, 6, 'G1', '缺口演示第一句没有画面\n缺口演示第二句也没有画面'],
    [82, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
  ], copyCounts: [1, 1] });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 });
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

  // 从进度「去补镜」直达缺口句，再从缺口块进入素材库补镜。
  const details = page.getByTestId('generation-progress-details');
  await details.locator('summary').click();
  await expect(page.getByTestId(`progress-item-${planId}`)).toHaveAttribute('data-phase', '待补镜', { timeout: 60_000 });
  await page.getByTestId(`handle-item-${planId}`).click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-summary')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`shot-gap-fill-${planId}`).first().click();
  await expect(page.getByTestId('shot-gap-fill-dock')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 1 句');
  await expect(page.getByTestId('shot-gap-play-previous')).toBeVisible();
  report.checks.push('缺口块「补镜」打开素材库补镜面板，保留台词与「从上一镜连播」入口');

  // 选一份原片、把入点往后调几帧，再「应用到本句」。
  const options = await page.getByTestId('shot-gap-asset').locator('option').allTextContents();
  const materialIndex = options.findIndex(text => text.includes('G1'));
  assert.ok(materialIndex >= 0, `素材库要列出可用原片：${options.join(' | ')}`);
  await page.getByTestId('shot-gap-asset').selectOption({ index: materialIndex });
  const trimSlider = page.getByRole('slider', { name: '移动截取选框' });
  await expect(trimSlider).toBeVisible({ timeout: 10_000 });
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
  assert.ok(firstManual.sourceStartUs > 0, `调入出点后不能从原片开头取用：${firstManual.sourceStartUs}`);
  assert.equal(firstManual.timelineEndUs - firstManual.timelineStartUs,
    state.arrangement.shotGaps[0].timelineEndUs - state.arrangement.shotGaps[0].timelineStartUs, '等长放进缺口');
  await expect(page.getByTestId('shot-gap-fill-dock')).toContainText('第 2 句', { timeout: 30_000 });
  report.checks.push('选片、调入出点、应用到本句；保存后自动聚焦下一处，取段等长入缺口');

  // 补第二处：最后一处清零后返回成片预览，不再有待补镜提示。
  await page.getByTestId('shot-gap-asset').selectOption({ index: materialIndex });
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
  report.checks.push('最后一处补齐后自动执行检查并排封面，恢复可审片');

  // 刷新后从数据库读回两段人工取段和清零的缺口。
  await page.reload({ waitUntil: 'networkidle' });
  const reloaded = await fixture.request(`${c.base}/outputs/${planId}/arrangement${c.q}`);
  assert.equal(reloaded.shotGapCount, 0, '刷新后不再显示缺口');
  assert.equal(reloaded.clips.filter(clip => clip.formulaSourceId).length, 2, '刷新后读回两段人工取段');
  report.checks.push('刷新后读回两段人工取段与清零缺口');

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
