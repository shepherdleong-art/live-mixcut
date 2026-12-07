// Real production UI + APIs, a fresh application database and the retained render seam.
// Only external AI responses are controlled by the existing HTTPS fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const evidence = path.resolve('outputs/verification/08-packaging');
const fixture = await createProductionFixture({ evidence });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
const templates = [
  ['overlay-poster', 'f1 花字种草'], ['overlay-journal', 'f2 手账拼贴'],
  ['overlay-minimal', 'f3 极简高级'], ['overlay-variety', 'f4 综艺撕纸'],
];
let browser;
let page;
const pageErrors = [];
const reports = [];
function media(args) {
  const result = spawnSync(ffmpeg, ['-y', ...args], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'PACK08' });
  const callsAfterPreparation = fixture.calls.length;
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1720, height: 1150 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  const random = page.getByRole('radio', { name: '随机分配包装', exact: true });
  const save = page.getByRole('button', { name: '保存生成设置', exact: true });
  const savedCandidates = [];
  async function saveSettings(expected) {
    const responsePromise = page.waitForResponse(response => response.url().includes('/formula/settings?') && response.request().method() === 'PUT');
    await save.click();
    const response = await responsePromise;
    assert(response.ok(), await response.text());
    const settings = await fixture.request(`${context.base}/formula/settings${context.q}`);
    assert.deepEqual([...settings.saved.settings.production.packaging.templateIds].sort(), [...expected].sort());
    savedCandidates.push(settings.saved.settings.production.packaging);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
    await page.getByTestId('script-tab-settings').click();
  }
  await random.check();
  for (const [, name] of templates) await expect(page.getByRole('checkbox', { name, exact: true })).toBeChecked();
  await saveSettings(templates.map(([id]) => id));
  await expect(random).toBeChecked();
  await page.getByRole('checkbox', { name: templates[3][1], exact: true }).uncheck();
  await page.getByRole('checkbox', { name: templates[2][1], exact: true }).uncheck();
  await saveSettings(templates.slice(0, 2).map(([id]) => id));
  await page.getByRole('checkbox', { name: templates[1][1], exact: true }).uncheck();
  await saveSettings([templates[0][0]]);
  await expect(random).toBeChecked();
  await page.getByRole('checkbox', { name: templates[0][1], exact: true }).uncheck();
  await expect(save).toBeDisabled();
  await page.getByRole('radio', { name: '整批统一包装', exact: true }).check();
  await page.getByRole('radio', { name: templates[2][1], exact: true }).check();
  await saveSettings(['overlay-minimal']);
  assert.equal(fixture.calls.length, callsAfterPreparation,
    `saving/reloading packaging does not start model calls: ${JSON.stringify(fixture.calls)}`);
  await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: '生成', exact: true }).click();
  let workspace;
  await poll(async () => {
    workspace = await fixture.request(`${context.base}/workspace${context.q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
    return workspace.formulaGeneration?.ready === 1 && workspace.formulaGeneration.finished;
  }, 'current V2 output ready for packaging', 90_000);
  const card = workspace.cards[0];
  const outputBase = `${context.base}/outputs/${card.planId}`;
  const read = () => fixture.request(`${outputBase}/arrangement${context.q}`);
  const edit = async command => {
    const before = await read();
    return fixture.request(`${outputBase}/clips${context.q}`, { ...command,
      expectedEditRevision: before.editRevision, expectedOutputVersionId: before.outputVersionId });
  };
  let arrangement = await read();
  assert(arrangement.audioPlan && arrangement.formulaPreview && arrangement.outputVersionId);
  assert.equal(arrangement.packaging.template, 'overlay-minimal');
  assert.equal(arrangement.packaging.enabled, true);
  const frozen = structuredClone(arrangement.packaging);
  await page.reload({ waitUntil: 'networkidle' });
  assert.deepEqual((await read()).packaging, frozen, 'assigned packaging stays fixed on reload');
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByRole('button', { name: '包装', exact: true }).click();
  const editor = page.locator('section[aria-label="视频包装设置"]');
  await expect(editor.getByRole('radio', { name: 'f3 极简高级', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: path.join(evidence, 'production-packaging.png'), fullPage: true });
  await page.getByLabel('成片属性', { exact: true }).getByRole('button', { name: '封面', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '精调封面', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('缩放', { exact: true }).fill('1.2');
  await dialog.getByLabel('水平位置', { exact: true }).fill('0.12');
  await dialog.getByLabel('封面截帧时间', { exact: true }).fill('0.52');
  const fontList = await fixture.request('/api/packaging/system-fonts');
  const font = fontList.fonts.find(item => item.supportsCn);
  assert(font, 'Mac system font catalogue includes a Chinese font');
  const draftEditor = dialog.locator('section[aria-label="视频包装设置"]');
  await draftEditor.getByRole('button', { name: '模板原生字体', exact: true }).first().click();
  await draftEditor.getByRole('searchbox', { name: '搜索字体名称', exact: true }).fill(font.family);
  const fontName = font.nameZh ? `${font.nameZh}（${font.family}）` : font.family;
  await draftEditor.getByTitle(fontName, { exact: true }).first().click();
  await expect(draftEditor.getByRole('button', { name: font.family, exact: true })).toBeVisible();
  const frame = dialog.frameLocator('iframe[title="包装版式编辑"]');
  await expect(frame.locator('[data-point-id="cover:title"]')).toBeVisible();
  await frame.locator('[data-point-id="cover:title"]').dblclick();
  await page.getByPlaceholder('留空则该元素不显示', { exact: true }).fill('包装技术验收');
  await page.getByPlaceholder('留空则该元素不显示', { exact: true }).press('Enter');
  await expect(frame.locator('[data-point-id="cover:title"]')).toContainText('包装技术验收');
  await page.screenshot({ path: path.join(evidence, 'cover-font-draft.png'), fullPage: true });
  assert.deepEqual((await read()).packaging, frozen, 'unapplied cover draft does not mutate current output');
  await dialog.getByRole('button', { name: '应用封面', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  arrangement = await read();
  assert.equal(arrangement.coverTimeUs, 520_000);
  assert.deepEqual(arrangement.coverFraming, { scale: 1.2, offsetX: 0.12, offsetY: 0 });
  assert.equal(arrangement.packaging.varsOverrides.title, '包装技术验收');
  assert.equal(arrangement.packaging.titleFont.family, font.family);
  assert(arrangement.packaging.titleFont.file.startsWith('user-title-'));
  await edit({ type: 'set_packaging', config: { ...arrangement.packaging,
    varsOverrides: { ...arrangement.packaging.varsOverrides, subtitle: '独立实拍应用', point1: '轻松擦洗', point2: '坐得稳', point3: '' },
    pointCues: [{ id: 'pack08-cue', text: '轻松擦洗', startSec: 1.1, endSec: 5.6 }], pointCuesMode: 'timed' } });
  const saved = await read();
  await fixture.stop();
  await fixture.start();
  assert.deepEqual((await read()).packaging, saved.packaging, 'font, copy, cues and template survive actual service restart');
  assert.deepEqual((await read()).coverFraming, saved.coverFraming);
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await page.getByRole('button', { name: '包装', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'restarted-packaging.png'), fullPage: true });
  for (const [template] of templates) {
    arrangement = await read();
    await edit({ type: 'set_packaging', config: { ...arrangement.packaging, template } });
    arrangement = await read();
    const preview = await fixture.request(`${outputBase}/packaging-preview${context.q}`);
    assert.deepEqual(preview.config, arrangement.packaging, 'public preview reads saved packaging');
    assert.equal(preview.vars.title, '包装技术验收');
    assert.equal(preview.config.titleFont.file, saved.packaging.titleFont.file);
    const htmlResponse = await fetch(`${fixture.origin}${outputBase}/packaging-preview${context.q}&format=html`);
    assert(htmlResponse.ok);
    const html = await htmlResponse.text();
    assert(html.includes('包装技术验收') && html.includes(saved.packaging.titleFont.file));
    const childScript = `
      import fs from 'node:fs';
      import { getDb, closeDb } from './lib/db.ts';
      import { renderBatchOutputVersion } from './lib/live-mixcut/batch-renderer.ts';
      import { disposePackagingStaticRenderer } from './lib/media-core/packaging-static-render.ts';
      const input = JSON.parse(process.env.PACK08_RENDER_INPUT);
      try {
        const result = await renderBatchOutputVersion({ db: getDb(), ...input });
        fs.writeFileSync(process.env.PACK08_RENDER_REPORT, JSON.stringify(result));
      } finally {
        // 生产应用是长驻进程，包装用的常驻浏览器要在进程退出前主动释放；
        // 否则这个一次性渲染子进程渲染完成后仍会挂住不退出（spawnSync 超时）。
        await disposePackagingStaticRenderer();
        closeDb();
      }
    `;
    const renderReport = path.join(evidence, `${template}-render.json`);
    const rendered = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: path.resolve('.'),
      env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: fixture.root, CREATIVE_STUDIO_DATA_ROOT: fixture.root,
        CREATIVE_STUDIO_PACKAGING_DIR: path.resolve('packaging'),
        PACK08_RENDER_INPUT: JSON.stringify({ projectId: context.project.id, batchId: context.project.batchId,
          batchVersionId: workspace.batch.currentVersionId, planId: card.planId, outputVersionId: arrangement.outputVersionId }),
        PACK08_RENDER_REPORT: renderReport }, encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 });
    fs.writeFileSync(path.join(evidence, `${template}-render.log`), rendered.stdout + rendered.stderr);
    assert.equal(rendered.status, 0, rendered.stderr || rendered.stdout || String(rendered.error));
    const result = JSON.parse(fs.readFileSync(renderReport, 'utf8'));
    assert.equal(result.width, 1080); assert.equal(result.height, 1440); assert.equal(result.fps, 25);
    const video = path.join(evidence, `${template}.mp4`);
    const cover = path.join(evidence, `${template}.jpg`);
    fs.copyFileSync(result.videoAbsolutePath, video);
    fs.copyFileSync(result.coverAbsolutePath, cover);
    const counted = spawnSync(ffprobe.path, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', video], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(counted.status, 0, counted.stderr);
    const streams = JSON.parse(counted.stdout).streams;
    const videoStream = streams.find(stream => stream.codec_type === 'video');
    const audioStream = streams.find(stream => stream.codec_type === 'audio');
    assert.equal(videoStream.width, 1080); assert.equal(videoStream.height, 1440);
    assert.equal(videoStream.r_frame_rate, '25/1');
    // 帧数来自编排侧独立来源：/arrangement 的正片画面时长 + 固定 20 帧片头。
    // 不能拿 result.durationUs 反推——被测结果不能自证帧数。
    const introFrames = 20;
    const fps = 25;
    const bodyFrames = Math.round(arrangement.visualDurationUs * fps / 1e6);
    const expectedFrames = introFrames + bodyFrames;
    assert.equal(Number(videoStream.nb_read_frames), expectedFrames,
      `编排目标 ${expectedFrames} 帧（${introFrames} 帧片头 + ${bodyFrames} 帧正片）与容器帧数不一致`);
    assert.equal(Math.round(result.durationUs), Math.round(expectedFrames * 1e6 / fps),
      `渲染结果时长必须与编排目标一致（${result.durationUs}us）`);
    assert(Math.abs(Number(videoStream.duration) - expectedFrames / fps) < 0.05,
      `容器时长必须与编排目标一致（${videoStream.duration}s vs ${expectedFrames / fps}s）`);
    assert.equal(audioStream.sample_rate, '48000');
    media(['-ss', '0.4', '-i', video, '-frames:v', '1', path.join(evidence, `${template}-cover-frame.png`)]);
    media(['-ss', '1.5', '-i', video, '-frames:v', '1', path.join(evidence, `${template}-body.png`)]);
    const stats = await sharp(cover).stats();
    assert(stats.channels.some(channel => channel.stdev > 10), 'uniform green cover must visibly contain the packaging');
    const bodyStats = await sharp(path.join(evidence, `${template}-body.png`)).extract({ left: 0, top: 0, width: 1080, height: 1000 }).stats();
    assert(bodyStats.channels.some(channel => channel.stdev > 10), 'body packaging appears over the uniform source without relying on bottom subtitles');
    reports.push({ template, width: result.width, height: result.height, fps: result.fps,
      frames: Number(videoStream.nb_read_frames), durationUs: result.durationUs,
      packaging: arrangement.packaging, coverTimeUs: arrangement.coverTimeUs, coverFraming: arrangement.coverFraming,
      videoChecksum: result.videoChecksum, coverChecksum: result.coverChecksum, audio: { codec: audioStream.codec_name, sampleRate: audioStream.sample_rate } });
    console.log(`PASS current V2 ${template}: 1080x1440 / 25fps / ${expectedFrames} frames with real cover, font and body packaging`);
  }
  assert.deepEqual(fixture.errors, []);
  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(evidence, 'summary.json'), JSON.stringify({ projectId: context.project.id,
    batchId: context.project.batchId, planId: card.planId, dataRoot: fixture.root, savedCandidates,
    assigned: frozen, font: { family: font.family, file: saved.packaging.titleFont.file }, reports,
    calls: fixture.calls, fixtureErrors: fixture.errors, pageErrors }, null, 2));
  console.log(`PASS production UI packaging, cover/font draft, persistence and four actual renders: ${evidence}`);
} catch (error) {
  fs.writeFileSync(path.join(evidence, 'failure.txt'), error.stack || String(error));
  if (page) await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await fixture.close();
}
