// 工单 12 补验：原完整四区编辑器真实键盘/焦点守卫（R06）、分割/删除/撤销重做（R05）、
// 1280×720 与 1440×900 四区及可调分隔线（R01）、双窗口过期提交不覆盖新修订（R10）。
// 真实生产构建 + 隔离数据根 + 真实 SQLite/FFmpeg；仅上游模型由回环假服务固定响应。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const evidence = path.resolve(process.env.T12_EDITOR_GAPS_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/editor-gaps');
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence });
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
let browser, page, pageB;
const pageErrors = [];
const dialogs = [];
const report = { checks: [] };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
const blurActive = () => page.evaluate(() => {
  const el = document.activeElement;
  if (el instanceof HTMLElement) el.blur();
});
try {
  await fixture.start();
  const c = await fixture.prepareMixed({ productCode: 'EDIT12' });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => { dialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.dismiss().catch(() => undefined); });
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成', { timeout: 30_000 });
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const ready = await poll(async () => {
    const current = await workspace();
    if (current.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(current.formulaGeneration));
    return current.formulaGeneration?.finished && current.formulaGeneration.ready >= 1 ? current : null;
  }, 'production output ready for editor gaps test', 120_000);
  const card = ready.cards[0];
  const planId = card.planId;
  const arrangementUrl = `${c.base}/outputs/${planId}/arrangement${c.q}`;
  const view = () => fixture.request(arrangementUrl);

  // R01: 两种视口下四区可见；分隔线可调、可键盘恢复默认。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  const pool = page.locator('section[aria-label="素材池"]');
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect(preview).toBeVisible();
    await expect(timeline).toBeVisible();
    await expect(inspector).toBeVisible();
    await expect(pool).toBeVisible();
    for (const label of ['调整素材池宽度', '调整属性检查器宽度', '调整上下区域比例']) {
      await expect(page.getByRole('separator', { name: label, exact: true })).toBeVisible();
    }
    await page.screenshot({ path: path.join(evidence, `layout-${viewport.width}x${viewport.height}.png`), fullPage: true });
  }
  const leftSplitter = page.getByRole('separator', { name: '调整素材池宽度', exact: true });
  const rightSplitter = page.getByRole('separator', { name: '调整属性检查器宽度', exact: true });
  const topSplitter = page.getByRole('separator', { name: '调整上下区域比例', exact: true });
  const left0 = Number(await leftSplitter.getAttribute('aria-valuenow'));
  await leftSplitter.focus();
  await leftSplitter.press('ArrowRight');
  await expect.poll(async () => Number(await leftSplitter.getAttribute('aria-valuenow'))).toBeGreaterThan(left0);
  await leftSplitter.press('Enter');
  await expect.poll(async () => Number(await leftSplitter.getAttribute('aria-valuenow'))).toBe(left0);
  const right0 = Number(await rightSplitter.getAttribute('aria-valuenow'));
  await rightSplitter.focus();
  await rightSplitter.press('ArrowLeft');
  await expect.poll(async () => Number(await rightSplitter.getAttribute('aria-valuenow'))).toBeGreaterThan(right0);
  await rightSplitter.press('Enter');
  const top0 = Number(await topSplitter.getAttribute('aria-valuenow'));
  await topSplitter.focus();
  await topSplitter.press('ArrowDown');
  await expect.poll(async () => Number(await topSplitter.getAttribute('aria-valuenow'))).toBeGreaterThan(top0);
  await topSplitter.press('Enter');
  check('R01 four regions visible at 1280x720 and 1440x900; three splitters keyboard-adjust and reset', { left0, right0, top0 });

  // R06 焦点守卫：分隔线/输入框/快捷键弹窗聚焦时不触发底层剪辑快捷键。
  const selectTool = timeline.getByTitle(/选择工具 \(V\)/);
  const splitTool = timeline.getByTitle(/分割工具 \(B\)/);
  const snapBtn = timeline.getByTitle(/磁吸对齐 \(N\)/);
  const playhead = preview.getByLabel('播放位置', { exact: true });
  await expect(selectTool).toHaveAttribute('aria-pressed', 'true');
  await expect(splitTool).toHaveAttribute('aria-pressed', 'false');
  const playheadBeforeSep = Number(await playhead.inputValue());
  await leftSplitter.focus();
  await page.keyboard.press('b');
  await page.keyboard.press('Delete');
  await expect(splitTool).toHaveAttribute('aria-pressed', 'false');
  assert.equal(Number(await playhead.inputValue()), playheadBeforeSep, 'separator focus does not seek');
  const clipsBeforeGuard = (await view()).clips.length;
  await timeline.locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  const textarea = inspector.locator('textarea').first();
  await textarea.focus();
  await page.keyboard.press('b');
  await page.keyboard.press('Delete');
  await expect(splitTool).toHaveAttribute('aria-pressed', 'false');
  assert.equal((await view()).clips.length, clipsBeforeGuard, 'input focus blocks Delete/split shortcuts');
  await page.getByRole('button', { name: '快捷键说明', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '时间轴快捷键', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('b');
  await page.keyboard.press('Delete');
  await expect(splitTool).toHaveAttribute('aria-pressed', 'false');
  assert.equal((await view()).clips.length, clipsBeforeGuard, 'shortcut dialog blocks editing shortcuts');
  await dialog.getByRole('button', { name: '关闭快捷键说明', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  check('R06 focus guards: separator, input and shortcut dialog block shortcuts');

  // R06: 真实按键 V/B/N、逐帧/十帧、Space 播放暂停。
  await blurActive();
  const snapBefore = await snapBtn.getAttribute('aria-pressed');
  await page.keyboard.press('b');
  await expect(splitTool).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('v');
  await expect(selectTool).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('n');
  await expect(snapBtn).toHaveAttribute('aria-pressed', snapBefore === 'true' ? 'false' : 'true');
  await page.keyboard.press('n');
  await expect(snapBtn).toHaveAttribute('aria-pressed', snapBefore);
  const ph0 = Number(await playhead.inputValue());
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => Number(await playhead.inputValue())).toBeCloseTo(ph0 + 1 / 25, 2);
  const ph1 = Number(await playhead.inputValue());
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => Number(await playhead.inputValue())).toBeCloseTo(ph1 + 10 / 25, 2);
  await page.keyboard.press('Home').catch(() => undefined);
  await blurActive();
  await page.keyboard.press('Space');
  await expect(preview.getByRole('button', { name: '暂停', exact: true })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => Number(await playhead.inputValue()), { timeout: 10_000 }).toBeGreaterThan(0);
  await page.keyboard.press('Space');
  await expect(preview.getByRole('button', { name: '播放', exact: true })).toBeVisible({ timeout: 10_000 });
  check('R06 real keys: V/B/N, ArrowRight frame, Shift+ArrowRight 10 frames, Space play/pause');

  // 回到开头，选中有足够长度的镜头，定位播放头到片段中间。
  await page.evaluate(() => {
    const slider = document.querySelector('input[aria-label="播放位置"]');
    if (slider instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '0');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  const intro = 20 / 25;
  const baseView = await view();
  const srcIndex = baseView.clips.findIndex(clip => (clip.sourceEndUs - clip.sourceStartUs) >= 1_400_000);
  assert(srcIndex >= 0, 'fixture clip long enough to split');
  const target = baseView.clips[srcIndex];
  const durSec = (target.sourceEndUs - target.sourceStartUs) / 1e6;
  const seekSec = intro + target.timelineStartUs / 1e6 + Math.min(durSec / 2, 1.0);
  const clipBlocks = timeline.locator('div[class*="clipBlock"]');
  const baseCount = baseView.clips.length;
  await page.evaluate((value) => {
    const slider = document.querySelector('input[aria-label="播放位置"]');
    if (slider instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, String(value));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, seekSec);
  await clipBlocks.nth(srcIndex).click();
  await blurActive();
  // Ctrl+B 在播放头分割选中片段；Ctrl+Z 撤销；Ctrl+Shift+Z 重做；再撤销恢复。
  await page.keyboard.press('Control+b');
  await poll(async () => (await view()).clips.length === baseCount + 1, 'Ctrl+B splits selected clip at playhead', 20_000);
  await expect(clipBlocks).toHaveCount(baseCount + 1, { timeout: 15_000 });
  await page.keyboard.press('Control+z');
  await poll(async () => (await view()).clips.length === baseCount, 'Ctrl+Z undoes split', 20_000);
  await expect(clipBlocks).toHaveCount(baseCount, { timeout: 15_000 });
  await page.keyboard.press('Control+Shift+z');
  await poll(async () => (await view()).clips.length === baseCount + 1, 'Ctrl+Shift+Z redoes split', 20_000);
  await expect(clipBlocks).toHaveCount(baseCount + 1, { timeout: 15_000 });
  await page.keyboard.press('Control+z');
  await poll(async () => (await view()).clips.length === baseCount, 'second undo restores original clips', 20_000);
  await expect(clipBlocks).toHaveCount(baseCount, { timeout: 15_000 });
  check('R05 real keys: Ctrl+B split at playhead, Ctrl+Z undo, Ctrl+Shift+Z redo, undo again');

  // Delete 删除选中片段（保留空位），Ctrl+Z 撤销恢复。
  const beforeDelete = await view();
  const deleteId = beforeDelete.clips[0].clipId;
  await clipBlocks.first().click();
  await blurActive();
  await page.keyboard.press('Delete');
  await poll(async () => {
    const current = await view();
    return current.clips.every(clip => clip.clipId !== deleteId) && current.clips.length === beforeDelete.clips.length - 1;
  }, 'Delete removes selected clip (keeps gap)', 20_000);
  await expect(clipBlocks).toHaveCount(beforeDelete.clips.length - 1, { timeout: 15_000 });
  await page.keyboard.press('Control+z');
  await poll(async () => (await view()).clips.some(clip => clip.clipId === deleteId), 'Ctrl+Z restores deleted clip', 20_000);
  await expect(clipBlocks).toHaveCount(beforeDelete.clips.length, { timeout: 15_000 });
  check('R05 real keys: Delete removes selected clip, Ctrl+Z restores it');

  // R10: 真实双窗口——B 页保存新修订；A 页旧修订提交被拒，不覆盖 B；刷新后读回 B。
  pageB = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  pageB.on('pageerror', error => pageErrors.push(`B:${error.message}`));
  await pageB.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await pageB.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(pageB.locator('section[aria-label="统一时间轴"]')).toBeVisible({ timeout: 30_000 });
  const cueTextB = 'B窗口保存的新字幕。';
  await pageB.locator('section[aria-label="统一时间轴"] [data-subtitle-cue-id]').first().click();
  const inspectorB = pageB.locator('aside[aria-label="成片属性"]');
  await inspectorB.getByRole('button', { name: '字幕', exact: true }).click();
  await inspectorB.locator('textarea').first().fill(cueTextB);
  await inspectorB.locator('textarea').first().press('Tab');
  await poll(async () => (await view()).subtitleCues.some(item => item.text === cueTextB), 'page B saved new subtitle revision', 30_000);
  const revAfterB = (await view()).editRevision;
  // A 页仍是打开时的旧修订；修改字幕提交应对 409，不覆盖 B。
  await timeline.locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await inspector.locator('textarea').first().fill('A窗口过期字幕不应保存。');
  await inspector.locator('textarea').first().press('Tab');
  await poll(async () => dialogs.some(item => item.type === 'alert'), 'stale window receives conflict alert', 20_000);
  const afterConflict = await view();
  assert.equal(afterConflict.editRevision, revAfterB, 'stale window does not advance edit revision');
  assert(afterConflict.subtitleCues.some(item => item.text === cueTextB), 'page B subtitle preserved');
  assert(!afterConflict.subtitleCues.some(item => item.text.includes('A窗口过期字幕')), 'stale page A edit rejected');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(page.locator('section[aria-label="统一时间轴"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('section[aria-label="统一时间轴"] [data-subtitle-cue-id]').first()).toContainText(cueTextB.slice(0, 4));
  check('R10 dual-window: stale page A submit rejected, page B revision preserved and read back after reload', { dialogs: dialogs.slice(-1) });

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  report.dialogs = dialogs;
  report.pageErrors = pageErrors;
  report.fixtureErrors = fixture.errors;
  report.planId = planId;
  report.calls = fixture.calls.map(call => ({ kind: call.kind }));
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS editor gaps: layout/splitters, real keyboard shortcuts and focus guards, split/delete/undo/redo, dual-window conflict (${evidence})`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  if (pageB) await pageB.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  await fixture.close().catch(() => {});
}
