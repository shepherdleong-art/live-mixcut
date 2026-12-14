// Spec seams: real production UI/API edits → current arrangement/preview → real renderer → decoded media.
// Only the external provider transports in the shared fixture are controlled.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import sharp from 'sharp';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';

register('./typescript-extension-loader.mjs', import.meta.url);
const fixture = await createProductionFixture({ evidence: 'outputs/verification/07-editing' });
for (const file of ['failure.txt', 'failure.png']) fs.rmSync(path.join(fixture.evidence, file), { force: true });
process.env.LIVE_MIXCUT_DATA_ROOT = fixture.root;
process.env.CREATIVE_STUDIO_DATA_ROOT = fixture.root;
const { getDb, closeDb } = await import('../lib/db.ts');
const { renderBatchOutputVersion } = await import('../lib/live-mixcut/batch-renderer.ts');
let browser;
let page;
const renderEvidence = [];
const uiEdits = [];
const intro = 20 / 25;
function command(args) {
  const result = spawnSync(ffmpeg, args, { timeout: 60_000, maxBuffer: 12 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
function decodeAudio(file) {
  const bytes = command(['-v', 'error', '-i', file, '-map', '0:a:0', '-af', 'pan=mono|c0=c0', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
}
function tone(pcm, at, frequency) {
  const start = Math.round(at * 48_000), length = 12_000;
  let real = 0, imaginary = 0;
  for (let i = 0; i < length; i++) {
    const phase = 2 * Math.PI * frequency * i / 48_000;
    real += pcm[start + i] * Math.cos(phase);
    imaginary += pcm[start + i] * Math.sin(phase);
  }
  return 2 * Math.hypot(real, imaginary) / length;
}
async function sampleFrame(file, name) {
  const bytes = command(['-v', 'error', '-ss', String(intro + 3.1), '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  fs.writeFileSync(path.join(fixture.evidence, `${name}.png`), bytes);
  return sharp(bytes).extract({ left: 140, top: 110, width: 80, height: 80 }).stats();
}
async function setRangeWithKeys(locator, key, count = 1) {
  await locator.focus();
  for (let i = 0; i < count; i++) await locator.press(key);
}
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'EDIT07' });
  // A solid red replacement is distinguishable from the original moving test pattern.
  const replacementFile = path.join(fixture.inputsDir, 'G2_替换画面.mp4');
  mediaCommand(['-f', 'lavfi', '-i', 'color=red:s=360x480:r=24:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', replacementFile]);
  const form = new FormData();
  form.append('files', new Blob([fs.readFileSync(replacementFile)], { type: 'video/mp4' }), path.basename(replacementFile));
  const uploaded = await fetch(`${fixture.origin}/api/live-mixcut/assets/import?projectId=${context.project.id}&formulaBatchId=${context.project.batchId}`, { method: 'POST', body: form });
  assert(uploaded.ok);
  const receipt = await uploaded.json();
  assert.equal(receipt.receipts.length, 1);
  const replacementAssetId = receipt.receipts[0].assetId;
  const materialView = await fixture.request(`${context.base}/formula/material-view${context.q}`);
  await fixture.request(`${context.base}/formula/material-folders${context.q}`, {
    assetId: replacementAssetId, folders: ['hook_opening', 'experience_process'],
    expectedRevision: materialView.items.find(item => item.assetId === replacementAssetId).foldersRevision,
  }, 'PATCH');
  const rangesUrl = `${context.base}/formula/ranges${context.q}`;
  const ranges = await fixture.request(rangesUrl);
  const replacementRange = ranges.items.find(item => item.assetId === replacementAssetId);
  await fixture.request(rangesUrl, { assetId: replacementAssetId, contentFingerprint: replacementRange.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: 0, confirmed: true,
    ranges: [{ inUs: 640_000, outUs: 4_000_000 }] }, 'PUT');
  let settings = await fixture.request(`${context.base}/formula/settings${context.q}`);
  await fixture.request(`${context.base}/formula/settings${context.q}`, { expectedInputRevision: settings.inputRevision,
    expectedSettingsRevision: settings.saved.revision, scriptsSessionId: settings.scriptsSessionId,
    settings: { ...settings.saved.settings, selections: [{ key: context.key, copies: 2 }] } }, 'PUT');
  const musicFile = path.join(fixture.inputsDir, '审片配乐.wav');
  mediaCommand(['-f', 'lavfi', '-i', 'sine=frequency=1000:duration=8:sample_rate=48000', '-ac', '1', musicFile]);
  const musicForm = new FormData();
  musicForm.append('files', new Blob([fs.readFileSync(musicFile)], { type: 'audio/wav' }), path.basename(musicFile));
  const importedMusicResponse = await fetch(`${fixture.origin}/api/final-edit-bgm`, { method: 'POST', body: musicForm });
  assert(importedMusicResponse.ok, await importedMusicResponse.clone().text());
  const importedMusic = await importedMusicResponse.json();
  assert.equal(importedMusic.imported.length, 1);
  const tracks = await fixture.request('/api/live-mixcut/bgm');
  assert.equal(tracks.tracks.length, 1, 'shared music import and live library use the same independent store');
  const trackId = tracks.tracks[0].id;
  const musicMedia = await fetch(`${fixture.origin}/api/final-edit-bgm/${trackId}/file`);
  assert(musicMedia.ok && (await musicMedia.arrayBuffer()).byteLength > 44);

  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve(`packaging/runtime/chrome-headless-shell/chrome-headless-shell${process.platform === 'win32' ? '.exe' : ''}`) });
  page = await browser.newPage({ viewport: { width: 1800, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/clips?')) uiEdits.push({ url: request.url(), body: request.postDataJSON() });
  });
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  // 生成按钮在可生成状态读取完成前是可点的，但点击会被忽略；先等即时可生成汇总出现。
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await page.getByRole('button', { name: '生成', exact: true }).click();
  let workspace;
  await poll(async () => {
    workspace = await fixture.request(`${context.base}/workspace${context.q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
    return workspace.formulaGeneration?.ready === 2 && workspace.formulaGeneration.finished;
  }, 'two current V2 editable outputs', 60_000);
  const [first, second] = workspace.cards;
  const arrangementUrl = `${context.base}/outputs/${first.planId}/arrangement${context.q}`;
  const clipsUrl = `${context.base}/outputs/${first.planId}/clips${context.q}`;
  const before = await fixture.request(arrangementUrl);
  const untouched = await fixture.request(`${context.base}/outputs/${second.planId}/arrangement${context.q}`);
  async function render(name) {
    await poll(async () => {
      const currentWorkspace = await fixture.request(`${context.base}/workspace${context.q}`);
      return currentWorkspace.cards.find(card => card.planId === first.planId)?.productionReady;
    }, `${name} current edit execution check`, 30_000);
    const current = await fixture.request(arrangementUrl);
    // Public renderer seam consumes exactly the state saved by UI/API; no DB fixtures or writes.
    const result = await renderBatchOutputVersion({ db: getDb(), projectId: context.project.id, batchId: context.project.batchId,
      batchVersionId: workspace.batch.currentVersionId, planId: first.planId, outputVersionId: current.outputVersionId });
    assert.equal(result.editRevision, current.editRevision);
    assert.deepEqual(result.subtitleCues.map(cue => [cue.text, cue.startUs, cue.endUs]), current.subtitleCues.map(cue => [cue.text, cue.startUs, cue.endUs]));
    const file = path.join(fixture.evidence, `${name}.mp4`);
    fs.copyFileSync(result.videoAbsolutePath, file);
    const probe = spawnSync(ffprobe.path, ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(probe.status, 0, probe.stderr);
    const streams = JSON.parse(probe.stdout).streams;
    assert(streams.some(stream => stream.codec_type === 'video' && stream.width === 1080 && stream.height === 1440 && stream.r_frame_rate === '25/1'));
    assert(streams.some(stream => stream.codec_type === 'audio' && Number(stream.sample_rate) === 48_000));
    renderEvidence.push({ name, editRevision: result.editRevision, contractHash: result.fullRenderContractHash,
      width: result.width, height: result.height, fps: result.fps, durationUs: result.durationUs });
    return file;
  }
  const baseline = await render('before-edit');
  const baselineAudio = decodeAudio(baseline);
  await sampleFrame(baseline, 'before-edit-frame');
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  await expect(preview).toBeVisible();
  const pool = page.locator('section[aria-label="素材池"]');
  const folderNav = pool.getByRole('navigation', { name: '素材文件夹' });
  await expect(folderNav.getByRole('button', { name: /全部素材/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(folderNav.getByRole('button')).toHaveCount(10);
  for (const folder of ['钩子开头', '体验过程验证']) {
    await folderNav.getByRole('button', { name: new RegExp(folder) }).click();
    await expect(pool.locator('article').filter({ hasText: 'G2_替换画面.mp4' })).toBeVisible();
  }
  await expect(pool.locator('video')).toHaveCount(0);
  const originalBlock = timeline.locator('div[class*="clipBlock"]').filter({ hasText: 'G1_展示.mp4' }).first();
  const player = preview.locator('[data-batch-timeline-player]');
  const cut = intro + before.clips[1].timelineStartUs / 1e6;
  const seekPreview = async seconds => player.getByRole('slider', { name: '播放位置' }).evaluate((slider, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, String(value));
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, seconds);
  await seekPreview(cut + 0.4);
  await expect.poll(() => player.locator('canvas').first().evaluate(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((b, i) => i % 4 !== 3 && b > 60))).toBe(true);
  await page.evaluate(() => {
    const probe = document.createElement('canvas');
    probe.width = probe.height = 6;
    const context = probe.getContext('2d', { willReadFrequently: true });
    const trace = window.previewTrace = { running: true, blanks: [], frames: 0, colors: [] };
    const sample = () => {
      if (!trace.running) return;
      const canvas = document.querySelector('[data-batch-timeline-player] canvas');
      if (canvas && canvas.clientWidth && !document.querySelector('[data-source-monitor]')) {
        context.clearRect(0, 0, 6, 6);
        context.drawImage(canvas, 0, 0, 6, 6);
        const pixels = context.getImageData(0, 0, 6, 6).data;
        const peak = Math.max(...pixels.filter((_, i) => i % 4 !== 3));
        if (peak < 30) trace.blanks.push([trace.frames, canvas.width, canvas.height]);
        const color = pixels[0] > 195 && pixels[1] < 40 ? 'red' : pixels[1] > 85 && pixels[0] < 40 ? 'green' : 'other';
        if (trace.colors.at(-1) !== color) trace.colors.push(color);
        trace.frames++;
      }
      requestAnimationFrame(sample);
    };
    sample();
  });
  await originalBlock.dblclick();
  const sourceMonitor = page.locator('[data-source-monitor]');
  await expect(sourceMonitor).toBeVisible();
  const trimSelection = sourceMonitor.getByRole('slider', { name: '移动截取选框', exact: true });
  await setRangeWithKeys(trimSelection, 'Shift+ArrowRight', 2);
  await setRangeWithKeys(trimSelection, 'ArrowRight', 4);
  // ADR-0009：非口播且没有现场口令的素材首尾各内缩一秒，6 秒夹具的有效片段从 1 秒开始。
  await expect(trimSelection).toHaveAttribute('aria-valuenow', '1.96');
  const [trimResponse] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith(clipsUrl) && response.request().method() === 'POST'),
    sourceMonitor.getByRole('button', { name: '完成', exact: true }).click(),
  ]);
  assert(trimResponse.ok(), await trimResponse.text());
  await poll(async () => (await fixture.request(arrangementUrl)).clips[1]?.sourceStartUs === 1_960_000, 'equal-length source trim saved');
  const trimmedView = await fixture.request(arrangementUrl);
  // 导入公式保留原编号顺序；仍片仍按有效片段取 2.76 秒，等长移动后出点 = 1.96s + 2.76s。
  assert.equal(trimmedView.clips[1].sourceEndUs, 4_720_000);
  const trimmed = await render('after-trim');
  await sampleFrame(trimmed, 'after-trim-frame');
  assert.notDeepEqual(fs.readFileSync(path.join(fixture.evidence, 'after-trim-frame.png')),
    fs.readFileSync(path.join(fixture.evidence, 'before-edit-frame.png')), 'source trim changes the actually decoded moving picture');
  const replacementCard = pool.locator('article').filter({ hasText: 'G2_替换画面.mp4' });
  await expect(replacementCard).toBeVisible();
  await replacementCard.dragTo(originalBlock, { targetPosition: { x: 70, y: 20 } });
  await poll(async () => (await fixture.request(arrangementUrl)).clips[1]?.assetId === replacementAssetId, 'drag replacement persisted');
  await expect(page.getByText(/已替换为「G2_替换画面.mp4」/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.previewTrace.colors.at(-1))).toBe('red');
  // 暂停拖动播放头反复越过相邻切点，第一镜纯绿、第二镜纯红。
  const color = () => page.evaluate(() => window.previewTrace.colors.at(-1));
  for (let i = 0; i < 3; i++) {
    await seekPreview(cut - 0.08);
    await expect.poll(color).toBe('green');
    await seekPreview(cut);
    await expect.poll(color).toBe('red');
  }
  const afterReplace = await page.evaluate(() => {
    const trace = window.previewTrace;
    window.previewTrace = null;
    trace.running = false;
    return trace;
  });
  assert.deepEqual(afterReplace.blanks, [], '换片、返回成片、跨切点来回拖动期间不能出现空帧');
  assert.deepEqual(afterReplace.colors.slice(-7), ['red', 'green', 'red', 'green', 'red', 'green', 'red']);
  console.log('换片与反复拖动预览采样', afterReplace.frames, '帧，空帧', afterReplace.blanks.length);
  const replacementBlock = timeline.locator('div[class*="clipBlock"]').filter({ hasText: 'G2_替换画面.mp4' }).first();
  await replacementBlock.click();
  await inspector.getByRole('button', { name: '画面', exact: true }).click();
  await setRangeWithKeys(inspector.getByRole('slider', { name: '画面缩放', exact: true }), 'ArrowRight');
  await poll(async () => (await fixture.request(arrangementUrl)).clips[1]?.framing.scale === 1.05, 'framing edit saved');

  const narrationCue = timeline.locator('[data-subtitle-cue-id]').filter({ hasText: '轻松擦洗' }).first();
  await narrationCue.click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await inspector.locator('textarea').first().fill('审片修改后的字幕。');
  await inspector.locator('textarea').first().press('Tab');
  await poll(async () => (await fixture.request(arrangementUrl)).subtitleCues.some(cue => cue.text === '审片修改后的字幕。'), 'subtitle text edit saved');
  await inspector.getByRole('button', { name: '配音BGM', exact: true }).click();
  await setRangeWithKeys(inspector.getByRole('slider', { name: '实拍原声音量', exact: true }), 'ArrowLeft', 12);
  await inspector.getByRole('button', { name: '应用原声音量', exact: true }).click();
  await poll(async () => {
    const view = await fixture.request(arrangementUrl);
    return view.audioPlan.clips.filter(clip => clip.kind === 'source').every(clip => clip.gainDb === -12)
      && view.narration.gainDb === 0;
  }, 'source gain saved independently');
  await setRangeWithKeys(inspector.getByRole('slider', { name: '配音音量', exact: true }), 'ArrowLeft', 6);
  await inspector.getByRole('button', { name: '应用配音音量', exact: true }).click();
  await poll(async () => {
    const view = await fixture.request(arrangementUrl);
    return view.narration.gainDb === -6
      && view.audioPlan.clips.filter(clip => clip.kind === 'source').every(clip => clip.gainDb === -12);
  }, 'narration gain saved without changing source');
  await inspector.getByRole('combobox', { name: '成片背景音乐', exact: true }).selectOption(trackId);
  await inspector.getByRole('button', { name: '试听', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '停止试听', exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: '停止试听', exact: true }).click();
  await setRangeWithKeys(inspector.getByRole('slider', { name: '背景音乐音量', exact: true }), 'ArrowLeft', 4);
  await setRangeWithKeys(inspector.getByRole('slider', { name: '背景音乐淡入时间', exact: true }), 'Home');
  await setRangeWithKeys(inspector.getByRole('slider', { name: '背景音乐淡出时间', exact: true }), 'Home');
  await inspector.getByRole('checkbox', { name: '说话时压低音乐', exact: true }).uncheck();
  await inspector.getByRole('button', { name: '应用 BGM 更改', exact: true }).click();
  await poll(async () => (await fixture.request(arrangementUrl)).music.trackId === trackId, 'music edit saved');
  const edited = await fixture.request(arrangementUrl);
  assert.equal(edited.clips[1].sourceStartUs, 640_000, '拖入换片从人工有效片段入点取用');
  assert.equal(edited.clips[1].sourceEndUs, 640_000 + before.clips[1].sourceEndUs - before.clips[1].sourceStartUs);
  assert.equal(edited.clips[1].timelineStartUs, before.clips[1].timelineStartUs);
  assert.equal(edited.clips[1].timelineEndUs, before.clips[1].timelineEndUs);
  assert(edited.audioPlan.clips.filter(clip => clip.kind === 'source').every(clip => clip.gainDb === -12),
    'original speech keeps its independently saved manual gain');
  assert.equal(edited.narration.gainDb, -6, 'TTS keeps its independently saved total gain');
  assert.equal(edited.music.gainDb, -12);
  assert.equal(edited.formulaPreview.music.fileUrl.includes('sourceFingerprint='), true);
  // The public view also contains shared pool usage counts; those intentionally
  // change after replacing the first output. Compare the other output's saved state.
  const outputState = view => Object.fromEntries(['outputVersionId', 'editRevision', 'clips', 'subtitleCues',
    'subtitleStyle', 'audioPlan', 'narration', 'music', 'coverAssetId', 'coverTimeUs', 'packaging'].map(key => [key, view[key]]));
  assert.deepEqual(outputState(await fixture.request(`${context.base}/outputs/${second.planId}/arrangement${context.q}`)),
    outputState(untouched), 'the other output keeps its own clips, sounds, subtitles and saved presentation');
  const editedClip = edited.clips[1];
  const editedLengthUs = editedClip.sourceEndUs - editedClip.sourceStartUs;
  const unverifiedRange = await fetch(`${fixture.origin}${clipsUrl}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'trim', clipId: editedClip.clipId, sourceStartUs: 1_000_000, sourceEndUs: 1_000_000 + editedLengthUs,
      expectedEditRevision: edited.editRevision, expectedOutputVersionId: edited.outputVersionId }) });
  assert.equal(unverifiedRange.status, 409, 'manual replacement cannot escape its explicitly verified source window');
  assert.deepEqual(outputState(await fixture.request(arrangementUrl)), outputState(edited), 'rejected source-window edits leave the saved output intact');
  const stale = await fetch(`${fixture.origin}${clipsUrl}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'set_narration_gain', gainDb: -20, expectedEditRevision: before.editRevision, expectedOutputVersionId: before.outputVersionId }) });
  assert.equal(stale.status, 409, 'a stale window cannot overwrite saved edits');
  const finalFile = await render('after-edit');
  const finalFrame = await sampleFrame(finalFile, 'after-edit-frame');
  assert(finalFrame.channels[0].mean > 180 && finalFrame.channels[2].mean < 70, 'edited preview renders current red replacement instead of stale G1');
  const editedAudio = decodeAudio(finalFile);
  const levels = [
    { kind: 'source', at: intro + 0.5, frequency: 660, gainDb: -12, min: 0.22, max: 0.29 },
    { kind: 'narration', at: intro + 3.2, frequency: 440, gainDb: -6, min: 0.44, max: 0.57 },
  ].map(item => {
    const beforeAmplitude = tone(baselineAudio, item.at, item.frequency);
    const afterAmplitude = tone(editedAudio, item.at, item.frequency);
    const ratio = afterAmplitude / beforeAmplitude;
    assert(ratio > item.min && ratio < item.max, `${item.kind} actual decoded gain follows ${item.gainDb} dB: ${ratio}`);
    return { ...item, beforeAmplitude, afterAmplitude, ratio };
  });
  const musicAmplitude = tone(editedAudio, intro + 3.2, 1000);
  const musicEffectiveGainDb = Math.min(24, Math.max(-60,
    edited.music.gainDb + (edited.music.autoGainDb ?? 0)));
  const expectedMusicAmplitude = 0.125 * 10 ** (musicEffectiveGainDb / 20);
  assert(musicAmplitude > expectedMusicAmplitude * 0.9 && musicAmplitude < expectedMusicAmplitude * 1.1,
    `decoded output follows saved music gain plus automatic leveling: ${musicAmplitude} vs ${expectedMusicAmplitude}`);
  assert(tone(baselineAudio, intro + 3.2, 1000) < 0.001, 'old preview has no added music');
  assert.notEqual(renderEvidence[0].contractHash, renderEvidence.at(-1).contractHash, 'actual render identities distinguish edited content');
  fs.writeFileSync(path.join(fixture.evidence, 'edited-arrangement.json'), JSON.stringify(edited, null, 2));

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(preview.getByRole('button', { name: '播放', exact: true })).toBeEnabled();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()), { timeout: 15_000 }).toBeGreaterThan(4);
  await expect(preview.getByLabel('字幕：审片修改后的字幕。', { exact: true })).toBeVisible();
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  await page.screenshot({ path: path.join(fixture.evidence, 'edited-preview.png'), fullPage: true });
  await fixture.stop();
  await fixture.start();
  const reopened = await fixture.request(arrangementUrl);
  assert.equal(reopened.editRevision, edited.editRevision);
  assert.deepEqual(reopened.clips, edited.clips);
  assert.deepEqual(reopened.subtitleCues, edited.subtitleCues);
  assert.deepEqual(reopened.formulaPreview.audioTimeline, edited.formulaPreview.audioTimeline);
  assert.deepEqual(reopened.music, edited.music);
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(preview).toBeVisible();
  const oneCharCue = reopened.subtitleCues.find(cue => cue.text === '审片修改后的字幕。');
  assert(oneCharCue, 'reopened subtitle edit is available for self-check jump');
  await fixture.request(clipsUrl, { type: 'set_subtitle_cue_text', cueId: oneCharCue.id, text: '好',
    expectedEditRevision: reopened.editRevision, expectedOutputVersionId: reopened.outputVersionId });
  const oneCharView = await fixture.request(arrangementUrl);
  const oneCharCueStartSec = oneCharView.subtitleCues.find(cue => cue.id === oneCharCue.id).startUs / 1e6;
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible();
  const yellowFilter = timeline.getByRole('button', { name: /有黄色/ });
  await expect(yellowFilter).toBeVisible();
  await yellowFilter.click();
  const selfCheck = timeline.getByTestId(`self-check-findings-${first.planId}`);
  await expect(selfCheck).toBeVisible();
  await selfCheck.locator('summary').click();
  const shortCueFinding = selfCheck.locator(`[data-self-check-code="single_char_subtitle"][data-self-check-cue-id="${oneCharCue.id}"]`);
  await expect(shortCueFinding).toBeVisible();
  await shortCueFinding.click();
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()))
    .toBeCloseTo(oneCharCueStartSec + intro, 1);
  await page.screenshot({ path: path.join(fixture.evidence, 'reopened-review.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify({ projectId: context.project.id, batchId: context.project.batchId,
    planId: first.planId, untouchedPlanId: second.planId, editRevision: edited.editRevision,
    trimmedOriginalRange: [trimmedView.clips[1].sourceStartUs, trimmedView.clips[1].sourceEndUs],
    replacementRange: [edited.clips[1].sourceStartUs, edited.clips[1].sourceEndUs],
    framing: edited.clips[1].framing, subtitle: edited.subtitleCues, levels, musicAmplitude, musicEffectiveGainDb, renderEvidence,
    uiEditTypes: uiEdits.map(edit => edit.body.type), unchangedOtherOutput: true, staleEditRejected: true, unverifiedRangeRejected: true,
    selfCheckFilterJump: { tone: 'yellow', code: 'single_char_subtitle', startSec: oneCharCueStartSec },
    restartReadback: true, pageErrors, fixtureErrors: fixture.errors,
    note: 'Synthetic videos and tones; actual app UI/API, renderer and persistence, controlled external AI only. No formal publication.' }, null, 2));
  console.log(`PASS current V2 review editing UI + real renders: ${fixture.evidence}`);
} catch (error) {
  fs.writeFileSync(path.join(fixture.evidence, 'failure.txt'), `${error.stack}\n${page ? await page.locator('body').innerText() : ''}`);
  if (page) await page.screenshot({ path: path.join(fixture.evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
  closeDb();
  await fixture.close();
}
