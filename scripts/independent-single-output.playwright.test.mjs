// Run after npm run build. Only external AI is controlled; app APIs are real.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';

const fixture = await createProductionFixture();
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(fixture.evidence, name), { force: true });
let browser;
let page;
try {
  await fixture.start();
  browser = await chromium.launch({ headless: true, executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(fixture.origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('AUDIO05');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('radio', { name: '原声优先，其余配音', exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: '只用真人原声', exact: true })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '统一配音', exact: true })).toBeVisible();
  const context = await fixture.prepareMixed();
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByRole('radio', { name: '原声优先，其余配音', exact: true })).toBeChecked();
  assert.deepEqual(fixture.calls.map(call => call.kind), ['columns', 'vision'], 'only explicitly started analysis has run');
  fixture.controls.holdJudgment = true;
  const [generated] = await Promise.all([
    page.waitForResponse(response => response.url().includes('/formula/generation?') && response.request().method() === 'POST'),
    page.getByRole('button', { name: '生成', exact: true }).click(),
  ]);
  assert(generated.ok(), await generated.text());
  const generation = await generated.json();
  assert.equal(generation.outputCount, 1);
  await poll(() => fixture.calls.some(call => call.kind === 'judgment'), 'real source ASR and judgment', 30_000);
  const frozen = await fixture.request(`${context.base}/formula/imports${context.q}`);
  assert.equal(frozen.editing.editable, false, 'generation freezes confirmed inputs');
  const frozenEdit = await fetch(`${fixture.origin}${context.base}/formula/settings${context.q}`, { method: 'PUT',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedInputRevision: frozen.revision,
      expectedSettingsRevision: context.settings.saved.revision, scriptsSessionId: context.settings.scriptsSessionId,
      settings: context.settings.saved.settings }) });
  assert.equal(frozenEdit.status, 409, 'frozen production inputs cannot be changed');
  await expect(page.getByText(/AI 判断/).first()).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'production-progress.png'), fullPage: true });
  fixture.controls.holdJudgment = false;
  fixture.controls.release();
  let workspace;
  await poll(async () => {
    workspace = await fixture.request(`${context.base}/workspace${context.q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(`production failed: ${JSON.stringify(workspace.formulaGeneration)}`);
    return workspace.formulaGeneration?.ready === 1 && workspace.formulaGeneration.finished;
  }, 'current V2 output ready', 60_000);
  assert.equal(workspace.cards.length, 1);
  const card = workspace.cards[0];
  assert(card.productionReady && card.approvable && card.reviewable);
  const arrangement = await fixture.request(`${context.base}/outputs/${card.planId}/arrangement${context.q}`);
  fs.writeFileSync(path.join(fixture.evidence, 'arrangement.json'), JSON.stringify(arrangement, null, 2));
  assert(arrangement.editable && arrangement.formulaPreview, 'current V2 supplies an editable preview');
  assert.equal(arrangement.clips.length, 2);
  assert.equal(arrangement.visualDurationUs, 5_500_000, '2.75s source + 2s narration + existing 0.75s live tail');
  const voAsset = context.assets.find(item => item.filename.startsWith('VO1')).assetId;
  const stillAsset = context.assets.find(item => item.filename.startsWith('G1')).assetId;
  assert.deepEqual(arrangement.clips.map(clip => clip.assetId), [voAsset, stillAsset], 'formula order is retained');
  assert.deepEqual(arrangement.clips.map(clip => [clip.sourceStartUs, clip.sourceEndUs, clip.timelineStartUs, clip.timelineEndUs]),
    [[125_000, 2_875_000, 0, 2_750_000], [0, 2_750_000, 2_750_000, 5_500_000]], 'known source and timing example stays frame-aligned without slowing or freezing');
  assert(arrangement.clips[0].sourceStartUs >= 0 && arrangement.clips[0].sourceEndUs <= 4_000_000);
  assert(arrangement.clips[1].sourceStartUs >= 0 && arrangement.clips[1].sourceEndUs <= 6_000_000);
  assert(arrangement.subtitleCues.some(cue => cue.text.includes('坐得稳')));
  assert(arrangement.subtitleCues.some(cue => cue.text.includes('轻松擦洗')));
  assert.deepEqual(arrangement.subtitleCues.map(cue => [cue.startUs, cue.endUs, cue.text]),
    [[125_000, 2_625_000, '坐得稳'], [2_850_000, 4_650_000, '轻松擦洗。']], 'subtitle times follow the corresponding recognized and aligned audio');
  assert.deepEqual(fixture.calls.filter(call => call.kind === 'tts').map(call => call.text), ['轻松擦洗。'], 'the source-covered line is never synthesized twice');
  assert.equal(fixture.calls.filter(call => call.kind === 'asr').length, 1);
  assert.equal(fixture.calls.filter(call => call.kind === 'judgment').length, 1);
  assert.equal(fixture.calls.filter(call => call.kind === 'alignment').length, 1);
  const audioClips = arrangement.formulaPreview.audioTimeline.clips;
  assert.deepEqual(audioClips.map(clip => [clip.kind, clip.timelineStartUs, clip.timelineEndUs]),
    [['source', 0, 2_750_000], ['narration', 2_750_000, 4_750_000]]);
  assert.equal(arrangement.audioPlan.clips[0].linkedVideoClipId, arrangement.clips[0].clipId);
  const decodedAudio = [];
  for (const [index, clip] of audioClips.entries()) {
    const response = await fetch(`${fixture.origin}${clip.url}`);
    assert(response.ok, `${clip.kind} preview audio is served by the real app`);
    const file = path.join(fixture.evidence, `${clip.kind}-preview-media.${clip.kind === 'source' ? 'mp4' : 'wav'}`);
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    const probed = spawnSync(ffprobe.path, ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(probed.status, 0, probed.stderr);
    const audio = JSON.parse(probed.stdout).streams.find(stream => stream.codec_type === 'audio');
    assert(audio && Number(audio.sample_rate) === 48_000);
    const decoded = spawnSync(ffmpeg, ['-i', file, '-ss', '0.5', '-t', '1', '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
      { maxBuffer: 4 * 1024 * 1024, timeout: 20_000 });
    assert.equal(decoded.status, 0, decoded.stderr?.toString());
    const samples = new Float32Array(decoded.stdout.buffer, decoded.stdout.byteOffset, decoded.stdout.length / 4);
    let squares = 0, crossings = 0;
    for (let i = 0; i < samples.length; i++) { squares += samples[i] ** 2; if (i && samples[i - 1] < 0 && samples[i] >= 0) crossings++; }
    const rms = Math.sqrt(squares / samples.length);
    const frequency = crossings * 48_000 / samples.length;
    assert(rms > 0.02 && rms < 0.5, 'preview carries actual audible media, not a silence placeholder');
    assert(Math.abs(frequency - [660, 440][index]) < 5, 'source and generated narration remain the right audio sources');
    decodedAudio.push({ kind: clip.kind, sampleRate: Number(audio.sample_rate), rms, frequency });
  }
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  await expect(preview).toBeVisible();
  await expect(preview.getByRole('button', { name: '播放', exact: true })).toBeEnabled();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()), { timeout: 15_000 }).toBeGreaterThan(1.1);
  await expect(preview.getByLabel(/字幕：坐得稳/)).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'mixed-preview.png'), fullPage: true });
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()), { timeout: 15_000 }).toBeGreaterThan(3.8);
  await expect(preview.getByLabel(/字幕：轻松擦洗/)).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'narration-preview.png'), fullPage: true });
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  await fixture.stop();
  await fixture.start();
  const restarted = await fixture.request(`${context.base}/outputs/${card.planId}/arrangement${context.q}`);
  assert.equal(restarted.outputVersionId, arrangement.outputVersionId);
  assert.deepEqual(restarted.formulaPreview.audioTimeline, arrangement.formulaPreview.audioTimeline);
  assert.equal(fixture.calls.filter(call => call.kind === 'tts').length, 1, 'completed narration is not regenerated on restart');
  await page.goto(context.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(page.locator('section[aria-label="成片实时预览"]')).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'restarted-preview.png'), fullPage: true });
  fixture.controls.failAsr = true;
  const failedContext = await fixture.prepareMixed({ productCode: 'FAIL05' });
  await page.goto(failedContext.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  let failedWorkspace;
  await poll(async () => {
    failedWorkspace = await fixture.request(`${failedContext.base}/workspace${failedContext.q}`);
    return failedWorkspace.formulaGeneration?.needsAttention === 1;
  }, 'actual recognition failure becomes visible', 30_000);
  assert.equal(failedWorkspace.formulaGeneration.ready, 0);
  assert(failedWorkspace.formulaGeneration.items[0].detail.includes('45000001'), 'safe upstream reason remains actionable');
  assert(failedWorkspace.cards.every(item => !item.productionReady && !item.reviewable), 'failure cannot publish a fake timeline');
  const failedArrangement = await fixture.request(`${failedContext.base}/outputs/${failedWorkspace.formulaGeneration.items[0].planId}/arrangement${failedContext.q}`);
  assert.equal(failedArrangement.outputVersionId, null);
  assert.equal(failedArrangement.editable, false);
  assert.deepEqual(failedArrangement.clips, []);
  assert(!failedArrangement.formulaPreview, 'an ASR failure has no preview to pretend it succeeded');
  await expect(page.getByText(/45000001/).first()).toBeVisible();
  await page.screenshot({ path: path.join(fixture.evidence, 'recognition-failure.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify({ root: fixture.root, taskUrl: context.taskUrl,
    projectId: context.project.id, batchId: context.project.batchId, planId: card.planId, outputVersionId: arrangement.outputVersionId,
    generation, decodedAudio, restartReadback: true, failureProjectId: failedContext.project.id,
    failure: failedWorkspace.formulaGeneration.items[0], calls: fixture.calls, pageErrors, fixtureErrors: fixture.errors,
    note: 'Synthetic video and audible tones, controlled ASR/LLM/TTS only; production app, media and persistence are real.' }, null, 2));
  console.log(`current V2 production preview passed; dataset=${fixture.root}`);
} catch (error) {
  fs.writeFileSync(path.join(fixture.evidence, 'failure.txt'), `${error.stack}\n${page ? await page.locator('body').innerText() : ''}`);
  if (page) await page.screenshot({ path: path.join(fixture.evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.close();
}
