// 工单 07 页面验收：真实生产构建里造一条缺口草稿，从制作进度直接进入检查成片，
// 跨过占位继续播放、看到台词，批量确认只包含同批就绪的那一条。
// 只替换上游模型服务；SQLite、调度、媒体和前端都是真实产物。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ launcher: 'runtime-entry',
  evidence: process.env.LIVE_MIXCUT_GAP_EVIDENCE || 'outputs/verification/07-gap-preview',
  beforeConfirmScripts({ project, draft }) {
    const dbPath = path.join(fixture.root, 'data', 'workbench.db');
    const check = new Database(dbPath, { fileMustExist: true });
    try {
      assert.equal(fs.realpathSync(check.pragma('database_list')[0].file), fs.realpathSync(dbPath));
      assert.ok(check.prepare('SELECT 1 FROM live_mixcut_productions WHERE id=?').get(project.batchId));
      // 文件名不再决定是否逐句配镜。只给隔离夹具的脚本补上配镜标记，制造真实缺口。
      const session = check.prepare("SELECT id, previewJson FROM live_mixcut_formula_import_sessions WHERE id=? AND state='draft'").get(draft.id);
      const previewData = JSON.parse(session.previewJson);
      for (const row of [...previewData.rows, ...(previewData.scriptInputs ?? [])]) {
        row.origin = 'manuscript';
        row.requiresLineMatching = true;
      }
      check.prepare('UPDATE live_mixcut_formula_import_sessions SET previewJson=? WHERE id=?').run(JSON.stringify(previewData), session.id);
    } finally { check.close(); }
  } });
let browser, page;
const report = { checks: [], root: fixture.root };
try {
  await fixture.start();
  // 夹具只让含这串字的句子拿不到候选；默认关闭，不影响其他用例。
  fixture.controls.gapLineMatch = '缺口演示';
  const c = await fixture.prepareMixed({ productCode: 'GAP07', audioMode: 'narration', aiScripts: true, scriptRows: [
    [72, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
    [73, '本地验收', 2, 6, 'VO1 G1', '开场展示。\n缺口演示这句话没有画面'],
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
  // 脚本表夹具的平台列不是真实平台；逐句配镜脚本需要先选统一平台（工单 09 生成设置要求）。
  await page.locator('select').filter({ hasText: '请选择平台' }).selectOption({ label: '抖音' });
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });

  // 一条缺口草稿 + 一条就绪成片：进度摘要把缺口计入待补，不是就绪。
  const state = await (async () => {
    try {
      return await poll(async () => {
        const view = await workspace();
        const generation = view.formulaGeneration;
        if (!generation) return null;
        const gapItem = generation.items.find(item => item.shotGaps?.length);
        const readyItem = generation.items.find(item => item.status === 'ready');
        if (!gapItem || !readyItem) return null;
        // 进度在排时间结果一出来就会显示缺口；草稿版本要等落库后才可打开，
        // 所以这里等到编辑视图真的带缺口，再继续做页面验收。
        const arrangement = await fixture.request(`${c.base}/outputs/${gapItem.planId}/arrangement${c.q}`);
        return arrangement.shotGapCount ? { view, generation, gapItem, readyItem, arrangement } : null;
      }, '缺口草稿与就绪成片同时存在', 150_000);
    } catch (timeout) {
      const view = await workspace().catch(() => null);
      console.log('DEBUG_GENERATION', JSON.stringify({
        calls: fixture.calls.filter(call => ['line_matching', 'judgment', 'tts', 'tts_failed'].includes(call.kind)),
        errors: fixture.errors,
        items: view?.formulaGeneration?.items,
        cards: view?.cards?.map(card => ({ planId: card.planId, status: card.status, nextAction: card.nextAction,
          blockers: card.blockers, shotGapCount: card.shotGapCount })),
      }, null, 2));
      throw timeout;
    }
  })();
  assert.equal(state.generation.counts.needsReview, 1, '缺口条计入待补');
  assert.equal(state.generation.counts.ready, 1, '只有无缺口那条算就绪');
  const gapPlanId = state.gapItem.planId;
  const readyPlanId = state.readyItem.planId;
  const gapArrangement = state.arrangement;
  assert.equal(gapArrangement.shotGapCount, 1, '草稿的编辑视图暴露缺口');
  const gap = gapArrangement.shotGaps[0];
  assert.equal(gap.text, '缺口演示这句话没有画面');
  report.checks.push('进度把缺口条计入待补、就绪 1 条，草稿带 shotGaps');

  // 从进度明细直达第二条成片的第二句。
  const details = page.getByTestId('generation-progress-details');
  await details.locator('summary').click();
  await expect(page.getByTestId('generation-progress-counts')).toContainText('待补 1 条');
  // 等页面自己的 workspace 也读到草稿版本（此时该行从「选片」变成「待补镜」），再点入口。
  await expect(page.getByTestId(`progress-item-${gapPlanId}`)).toHaveAttribute('data-phase', '待补镜', { timeout: 60_000 });
  const handle = page.getByTestId(`handle-item-${gapPlanId}`);
  await expect(handle).toContainText('在检查成片中修改');
  await handle.click();
  await expect(page.getByTestId('batch-unified-review-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-summary')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shot-gap-summary')).toContainText('待补镜');
  await expect(page.getByTestId('shot-gap-summary')).toContainText('第 2 句');
  assert.equal(state.view.cards.find(card => card.planId === gapPlanId).seq, 2);
  assert.ok(gap.timelineStartUs > 0);
  await expect(page.getByRole('dialog', { name: '处理制作问题' })).toHaveCount(0);
  await expect(page.getByTestId(`shot-gap-${gapPlanId}`)).toHaveAttribute('data-selected-gap', 'true');
  // 缺口区间显示台词和占位状态，不是首镜缩略图或纯黑场。
  await expect(page.getByTestId('preview-shot-gap')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('preview-shot-gap')).toContainText('缺口演示这句话没有画面');
  await expect(page.getByTestId('preview-shot-gap')).toContainText('待补镜');
  await expect(page.getByTestId('preview-shot-gap')).toContainText('配音');
  report.checks.push('检查成片直达第二条的第二句，预览显示台词/句序/声音状态');

  // 播放头在缺口区间里继续走：声音照常，画面停在占位卡；走到缺口终点后占位退出。
  const playButton = page.getByRole('button', { name: '播放', exact: true });
  const position = page.getByRole('slider', { name: '播放位置' });
  const gapEndSec = gap.timelineEndUs / 1e6;
  await playButton.click();
  let advanced = false;
  for (let attempt = 0; attempt < 3 && !advanced; attempt += 1) {
    try {
      await poll(async () => {
        const value = Number(await position.inputValue());
        return value > gap.timelineStartUs / 1e6 + 1.4 && value < gapEndSec + 0.79 ? value : null;
      }, '播放头在缺口区间内继续前进', 12_000);
      advanced = true;
    } catch {
      // 人声预览轨第一次可能被先前的加载请求中断；重新点播放会重新生成一次。
      await playButton.click().catch(() => undefined);
    }
  }
  assert.ok(advanced, '播放头应在缺口区间内继续前进');
  assert.ok(Number(await position.inputValue()) > 1.4, '缺口区间里播放头仍在走，不是卡死的黑场');
  await expect(page.getByTestId('preview-shot-gap')).toBeVisible();
  report.checks.push('播放头跨过缺口继续走，占位卡和声音状态一直在');

  // 批量确认只含就绪那条：缺口条的勾选框禁用，「全选」只选 1 条。
  const gapSeq = state.view.cards.find(card => card.planId === gapPlanId).seq;
  const gapCheckbox = page.getByRole('checkbox', { name: `选择成片 ${gapSeq}`, exact: true });
  await expect(gapCheckbox).toBeDisabled();
  await page.getByRole('button', { name: /^全选/ }).click();
  await expect(page.getByRole('button', { name: /^全选/ })).toContainText('全选 (1)');
  await expect(gapCheckbox).not.toBeChecked();
  // 「待补镜」筛选列出来，且只有这一条。
  await page.getByRole('button', { name: /^待补镜 \d+$/, exact: true }).click();
  await expect(page.getByTestId(`shot-gap-badge-${gapPlanId}`)).toBeVisible();
  assert.equal(await page.locator('[data-testid^="shot-gap-badge-"]').count(), 1, '缺口筛选只剩待补镜那一条');
  report.checks.push('缺口条不可勾选，全选只含就绪条；待补镜筛选可用');

  // 刷新后读回同一份缺口草稿。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('generation-progress-details').locator('summary').click();
  await expect(page.getByTestId(`handle-item-${gapPlanId}`)).toContainText('在检查成片中修改');
  report.checks.push('刷新后重新读回同一份缺口草稿与入口');

  assert.deepEqual(errors, [], `页面不能有未捕获错误：${errors.join(' / ')}`);
  report.gap = { planId: gapPlanId, lineIndex: gap.lineIndex, text: gap.text, status: gap.status };
  report.ready = { planId: readyPlanId };
  fs.writeFileSync(path.join(fixture.evidence, 'result.json'), JSON.stringify(report, null, 2));
  console.log('缺口草稿页面验收通过：进度入口、跨占位播放、批量确认排除、刷新读回');
} finally {
  await page?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await fixture.close().catch(() => {});
}
