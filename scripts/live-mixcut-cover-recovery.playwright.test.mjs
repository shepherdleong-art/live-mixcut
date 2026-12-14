import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

// 旧成片文案修复。模拟冻结脚本文案提示，其余编辑、封面和状态都使用隔离的真实服务。
const fixture = await createProductionFixture({ evidence: 'outputs/verification/cover-recovery' });
let browser;
try {
  await fixture.start();
  const c = await fixture.prepareMixed({ productCode: 'COVER' });
  const settingsUrl = `${c.base}/formula/settings${c.q}`;
  const settings = await fixture.request(settingsUrl);
  const saved = settings.saved.settings;
  saved.production.packaging = { mode: 'uniform', templateIds: ['overlay-journal'] };
  await fixture.request(settingsUrl, { settings: saved, expectedSettingsRevision: settings.saved.revision,
    scriptsSessionId: settings.scriptsSessionId, expectedInputRevision: settings.inputRevision }, 'PUT');
  const next = await fixture.request(settingsUrl);
  await fixture.request(`${c.base}/formula/generation${c.q}`, { requestKey: 'cover-recovery',
    settingsId: next.saved.id, expectedInputRevision: next.inputRevision });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  const ready = () => poll(async () => {
    const card = (await workspace()).cards[0];
    if (card?.coverStatus === 'failed') throw new Error(card.coverTask.errorMessage);
    return card?.approvable ? card : null;
  }, '封面可确认', 90_000);
  const card = await ready();
  const url = `${c.base}/outputs/${card.planId}/arrangement${c.q}`;
  const before = await fixture.request(url);
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  const page = await browser.newPage({ viewport: { width: 1560, height: 960 } });
  const title = { primary: '这张床怎么选', secondary: '看看床头的细节' };
  await page.route('**/arrangement?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), scriptCoverTitle: title } });
  });
  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByLabel('成片属性', { exact: true }).getByRole('button', { name: '封面', exact: true }).click();
  const drawer = page.getByTestId('batch-cover-editor-drawer');
  await drawer.getByRole('button', { name: '使用本条脚本文案' }).click();
  const frame = drawer.frameLocator('iframe[title="包装版式编辑"]');
  await expect(frame.locator('[data-point-id="cover:title"]')).toContainText(title.primary, { timeout: 20_000 });
  const slider = drawer.getByLabel('封面截帧时间');
  await slider.press('End');
  const duration = before.poolAssets.find(item => item.assetId === before.coverAssetId).durationSec;
  assert.ok(Number(await slider.inputValue()) <= duration - 0.04 + 1e-6);
  assert.equal((await fixture.request(url)).editRevision, before.editRevision);
  await drawer.getByRole('button', { name: '应用封面' }).click();
  await expect(drawer).toHaveCount(0, { timeout: 20_000 });
  const after = await fixture.request(url);
  assert.equal(after.packaging.varsOverrides.title, title.primary);
  assert.equal(after.packaging.varsOverrides.subtitle, title.secondary);
  assert.deepEqual(after.clips, before.clips);
  assert.deepEqual(after.packaging.pointCues, before.packaging.pointCues);
  await ready();
  console.log('封面脚本文案、片尾截帧、应用后检查和正片不变验证通过');
} finally {
  await browser?.close();
  await fixture.close();
}
