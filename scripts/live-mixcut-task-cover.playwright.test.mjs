import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ evidence: 'outputs/verification/task-card-cover' });
let browser;
try {
  await fixture.start();
  const create = async productCode => (await fixture.request('/api/live-mixcut/projects',
    { storeCode: 'K店', productCode, editorName: '验收' })).project;
  const task = await create('CARD1');
  const empty = await create('CARD2');
  const list = async () => (await fixture.request('/api/live-mixcut/projects')).projects;
  assert.ok((await list()).every(item => item.coverUrl === null));
  const importVideo = async (name, color) => {
    const source = path.join(fixture.inputsDir, name);
    mediaCommand(['-f', 'lavfi', '-i', `color=${color}:s=360x640:r=25:d=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
    const body = new FormData();
    body.append('files', new Blob([fs.readFileSync(source)], { type: 'video/mp4' }), name);
    const response = await fetch(`${fixture.origin}/api/live-mixcut/assets/import?projectId=${task.id}&formulaBatchId=${task.batchId}`,
      { method: 'POST', body });
    assert.ok(response.ok, await response.clone().text());
    return (await response.json()).receipts[0].assetId;
  };
  const first = await importVideo('Z1.mp4', 'red');
  await importVideo('A1.mp4', 'blue');
  const projects = await list();
  const cover = projects.find(item => item.id === task.id).coverUrl;
  assert.ok(cover.includes(`/assets/${first}/thumbnail?`), '按导入顺序选片，后导入的 A1 不能覆盖首份 Z1');
  assert.equal(projects.find(item => item.id === empty.id).coverUrl, null);
  const response = await fetch(fixture.origin + cover);
  assert.equal(response.status, 200, response.ok ? undefined : await response.text());
  assert.equal(response.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await response.arrayBuffer());
  const { format, width, height } = await sharp(bytes).metadata();
  assert.deepEqual([format, width, height], ['webp', 480, 360]);
  assert.ok((await sharp(bytes).stats()).channels[0].mean > 220);
  const cache = path.join(fixture.root, 'storage/live-mixcut/media/thumbnails');
  const cached = fs.readdirSync(cache, { recursive: true }).find(file => file.endsWith('-task-480.webp'));
  const written = fs.statSync(path.join(cache, cached)).mtimeMs;
  const jpeg = await fetch(fixture.origin + cover.replace('fit=task', 'fit=source'));
  assert.equal(jpeg.headers.get('content-type'), 'image/jpeg');
  await jpeg.arrayBuffer();
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.goto(fixture.origin + '/live-mixcut');
  const card = page.getByTestId(`live-mixcut-item-${task.id}`);
  await expect(card.locator('img')).toHaveJSProperty('naturalWidth', 480);
  await expect(page.getByTestId(`live-mixcut-item-${empty.id}`).locator('img')).toHaveCount(0);
  assert.equal(fs.statSync(path.join(cache, cached)).mtimeMs, written);
  await page.screenshot({ path: path.join(fixture.evidence, 'cards.png') });
  await card.getByRole('link').click();
  await page.waitForURL(`**/live-mixcut/${task.id}`);
  console.log('任务卡片首个视频、480×360 WebP、缓存复用、JPEG 隔离、空任务和打开任务通过');
} finally {
  await browser?.close();
  await fixture.close();
}
