// Public production UI/API -> real V2 workers, imported WAV/SRT, editable output and export.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/pre-review-external-v2' });
const report = { dataRoot: fixture.root, cases: [], checks: [] };
const fingerprint = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const decode = file => {
  const result = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-vn', '-ac', '2', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
    { timeout: 90_000, maxBuffer: 24 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
};
function tones(pcm, duration, offset = 0) {
  return [[0.5, 0, 880], [0.5, 1, 550], [duration / 2 + 0.5, 0, 1320], [duration / 2 + 0.5, 1, 1760]].map(([at, channel, hz]) => {
    const start = Math.round((offset + at) * 48000), length = 9600;
    let real = 0, imaginary = 0;
    for (let i = 0; i < length; i++) {
      const sample = pcm.readFloatLE(((start + i) * 2 + channel) * 4);
      const phase = 2 * Math.PI * hz * i / 48000;
      real += sample * Math.cos(phase); imaginary += sample * Math.sin(phase);
    }
    const amplitude = 2 * Math.hypot(real, imaginary) / length;
    assert(amplitude > 0.055 && amplitude < 0.14, `${hz}Hz channel ${channel} at ${at}s retains the correct external half: ${amplitude}`);
    return { at, channel, hz, amplitude };
  });
}
let browser, page;
const pageErrors = [];
// 素材分析（prepareMixed）会给口播镜头做原声识别，那是素材分析自己的事，
// 不属于外部配音路径。记下这些调用在 fixture.calls 里的区间，最后从
// “外部配音不调模型”的断言里排除掉，其余调用仍必须全部为 0。
const analysisCallRanges = [];
const callsOutsideAnalysis = () => fixture.calls.filter(
  (_call, index) => !analysisCallRanges.some(([start, end]) => index >= start && index < end));
try {
  await fixture.start();
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  for (const [caseIndex, test] of [{ label: 'lines', duration: 4 }, { label: 'cross-line-cue', duration: 4, cross: true }, { label: 'long-filler', duration: 20 }].entries()) {
    const callsBeforeAnalysis = fixture.calls.length;
    const c = await fixture.prepareMixed({ productCode: `EXT-${test.label}`, scriptRows: [[12, '本地验收', 2, test.duration, 'VO1 G1', '坐得稳。\n轻松擦洗。']] });
    analysisCallRanges.push([callsBeforeAnalysis, fixture.calls.length]);
    const url = `${c.base}/formula/external-narration${c.q}`;
    const voice = path.join(fixture.inputsDir, `${test.label}.wav`);
    const args = [];
    for (const hz of [880, 550, 1320, 1760]) args.push('-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${test.duration / 2}:sample_rate=48000`);
    mediaCommand([...args, '-filter_complex', '[0:a][1:a]amerge=inputs=2[first];[2:a][3:a]amerge=inputs=2[second];[first][second]concat=n=2:v=0:a=1[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', voice]);
    const time = seconds => `00:00:${String(Math.floor(seconds)).padStart(2, '0')},${String(Math.round((seconds % 1) * 1000)).padStart(3, '0')}`;
    const expectedCues = test.cross
      ? [{ text: '坐得稳。\n轻松擦洗。', startUs: 125000, endUs: test.duration * 1e6 - 125000, timingSource: 'manual' }]
      : [{ text: '坐得稳。', startUs: 125000, endUs: test.duration * 5e5 - 125000, timingSource: 'manual' },
        { text: '轻松擦洗。', startUs: test.duration * 5e5 + 125000, endUs: test.duration * 1e6 - 125000, timingSource: 'manual' }];
    const srt = expectedCues.map((cue, i) => `${i + 1}\n${time(cue.startUs / 1e6)} --> ${time(cue.endUs / 1e6)}\n${cue.text}\n`).join('\n');
    let external = await fixture.request(url);
    const metadata = { scriptKey: c.key, scriptsSessionId: external.scriptsSessionId,
      expectedInputRevision: external.inputRevision, expectedNarrationRevision: 0, confirmed: true };
    const upload = async (meta = metadata, subtitles = srt) => {
      const form = new FormData(); form.append('metadata', JSON.stringify(meta));
      form.append('audio', new Blob([fs.readFileSync(voice)], { type: 'audio/wav' }), `${test.label}.wav`);
      form.append('srt', new Blob([subtitles], { type: 'application/x-subrip' }), `${test.label}.srt`);
      const response = await fetch(`${fixture.origin}${url}`, { method: 'PUT', body: form });
      return { status: response.status, value: await response.json() };
    };
    if (!caseIndex) {
      assert.equal((await upload({ ...metadata, confirmed: false })).status, 400);
      assert.equal((await upload(metadata, srt.replace('坐得稳', '错误文案'))).status, 400);
      assert.equal((await upload(metadata, srt.replace('03,875', '05,875'))).status, 400);
      assert.equal((await upload({ ...metadata, expectedInputRevision: metadata.expectedInputRevision - 1 })).status, 409);
    }
    const imported = await upload(); assert.equal(imported.status, 200, JSON.stringify(imported)); external = imported.value;
    assert.deepEqual((await upload()).value, external, 'lost-response retry is idempotent');
    await fixture.request('/api/providers/tts/vapi-qwen3-tts', { enabled: false }, 'PUT');
    await fixture.request('/api/providers/asr', { enabled: false }, 'PUT');
    const current = await fixture.request(`${c.base}/formula/settings${c.q}`);
    const saved = await fixture.request(`${c.base}/formula/settings${c.q}`, { expectedInputRevision: current.inputRevision,
      expectedSettingsRevision: current.saved.revision, scriptsSessionId: current.scriptsSessionId,
      settings: { ...current.saved.settings, production: { ...current.saved.settings.production, audio: { mode: 'narration', tts: null } } } }, 'PUT');
    let generation, generationInput;
    if (!caseIndex) {
      await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
      await page.getByTestId('script-tab-settings').click();
      await expect(page.getByRole('radio', { name: '统一配音', exact: true })).toBeChecked();
      await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
      const externalPanel = page.getByRole('region', { name: '外部配音' });
      await expect(externalPanel).toBeVisible();
      await expect(externalPanel.getByText(/^已导入：/)).toBeVisible();
      await externalPanel.locator('input[type="file"][accept*=".wav"]').setInputFiles(voice);
      await externalPanel.locator('input[type="file"][accept*=".srt"]').setInputFiles({
        name: `${test.label}.srt`, mimeType: 'application/x-subrip', buffer: Buffer.from(srt),
      });
      await externalPanel.getByRole('checkbox').check();
      const replaceExternal = externalPanel.getByRole('button', { name: /替换外部配音/ });
      await expect(replaceExternal).toBeEnabled();
      const [externalUpload] = await Promise.all([
        page.waitForResponse(value => value.url().includes('/external-narration?') && value.request().method() === 'PUT'),
        replaceExternal.click(),
      ]);
      const replacedExternal = await externalUpload.json();
      assert(externalUpload.ok(), JSON.stringify(replacedExternal));
      external = replacedExternal;
      await expect(externalPanel.getByText(/^已导入：/)).toBeVisible();
      report.checks.push('external narration can be replaced from the production settings UI');
      await page.screenshot({ path: path.join(fixture.evidence, 'external-ready-without-providers.png'), fullPage: true });
      const [response] = await Promise.all([page.waitForResponse(value => value.url().includes('/formula/generation?') && value.request().method() === 'POST'),
        (await expect(page.getByTestId('settings-readiness')).toBeVisible({ timeout: 30_000 }),
          page.getByRole('button', { name: '生成', exact: true }).click())]);
      assert(response.ok(), await response.text()); generation = await response.json(); generationInput = response.request().postDataJSON();
    } else {
      generationInput = { requestKey: `external-current-v2-${test.label}`, settingsId: saved.saved.id, expectedInputRevision: saved.inputRevision };
      generation = await fixture.request(`${c.base}/formula/generation${c.q}`, generationInput);
    }
    assert.deepEqual(await fixture.request(`${c.base}/formula/generation${c.q}`, generationInput), generation, 'same request never starts a duplicate chain');
    let workspace;
    await poll(async () => {
      workspace = await fixture.request(`${c.base}/workspace${c.q}`);
      if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
      return workspace.formulaGeneration?.ready === 1 && workspace.formulaGeneration.finished;
    }, 'current V2 confirmed external ready', 120000);
    const plan = workspace.cards[0].planId;
    const read = () => fixture.request(`${c.base}/outputs/${plan}/arrangement${c.q}`);
    const arrangement = await read();
    assert(arrangement.editable && arrangement.formulaPreview);
    assert.equal(arrangement.formulaPreview.audioTimeline.clips.length, 1, 'the whole take plays once');
    const sound = arrangement.formulaPreview.audioTimeline.clips[0];
    assert.deepEqual([sound.sourceInUs, sound.sourceOutUs, sound.timelineStartUs, sound.timelineEndUs], [0, test.duration * 1e6, 0, test.duration * 1e6]);
    assert.deepEqual(arrangement.subtitleCues.map(({ text, startUs, endUs, timingSource }) => ({ text, startUs, endUs, timingSource })), expectedCues);
    for (const clip of arrangement.clips) {
      assert.equal(clip.playbackRate, 1); assert(clip.sourceEndUs > clip.sourceStartUs);
      assert(Math.abs((clip.sourceEndUs - clip.sourceStartUs) - (clip.timelineEndUs - clip.timelineStartUs)) <= 1);
    }
    if (test.duration === 20) assert(arrangement.clips.length > 2, 'long whole audio uses real moving filler');
    const tasks = await fixture.request(`${c.base}/tasks${c.q}`);
    const results = tasks.tasks.flatMap(task => task.attempts).map(attempt => attempt.resultJson);
    const schedule = results.find(result => result?.algorithmVersion === 'formula-schedule/1');
    assert.deepEqual(schedule.timeline.clips.filter(clip => clip.kind !== 'filler').map(clip => clip.assetId),
      ['VO1', 'G1'].map(code => c.assets.find(asset => asset.filename.startsWith(code)).assetId), 'VO1 then G1 are retained around moving filler');
    const stage = results.find(result => result?.algorithmVersion === 'formula-narration-stage/2');
    assert.equal(stage.items.length, 1);
    assert.equal(stage.items[0].audio.externalNarrationId, external.items[0].saved.id);
    assert.equal(stage.items[0].audio.timingSource, 'manual');
    const response = await fetch(`${fixture.origin}${sound.url}`); assert(response.ok);
    const preview = path.join(fixture.evidence, `${test.label}-preview.wav`);
    const previewBytes = Buffer.from(await response.arrayBuffer()); fs.writeFileSync(preview, previewBytes);
    assert.equal(fingerprint(previewBytes), stage.items[0].audio.fingerprint, 'preview serves the immutable imported fingerprint');
    const pcm = decode(preview); assert.deepEqual(pcm, decode(voice), 'all stereo PCM samples retain the complete imported take');
    const previewTones = tones(pcm, test.duration);
    if (!caseIndex) {
      await page.getByRole('button', { name: '检查成片', exact: true }).click();
      const preview = page.locator('section[aria-label="成片实时预览"]');
      await expect(preview).toBeVisible();
      const playButton = preview.getByRole('button', { name: '播放', exact: true });
      const position = preview.getByLabel('播放位置', { exact: true });
      // 预览基础设施偶尔会在加载/轮询刷新时暂停一次；只要播放头没走到 2.3 秒就继续点播放。
      for (let attempt = 0; attempt < 8 && !(Number(await position.inputValue()) > 2.3); attempt += 1) {
        if (await playButton.count()) await playButton.click();
        await page.waitForTimeout(800);
      }
      await expect.poll(async () => Number(await position.inputValue()), { timeout: 20000 }).toBeGreaterThan(2.3);
      await expect(preview.getByLabel(/字幕：轻松擦洗/)).toBeVisible();
      await page.screenshot({ path: path.join(fixture.evidence, 'external-live-preview.png'), fullPage: true });
      await preview.getByRole('button', { name: '暂停', exact: true }).click();
      report.checks.push('real production UI plays the imported take and displays the second manual SRT cue');
    }
    await fixture.request(`${c.base}/outputs/${plan}/clips${c.q}`, { type: 'set_narration_gain', gainDb: -3,
      expectedOutputVersionId: arrangement.outputVersionId, expectedEditRevision: arrangement.editRevision });
    await poll(async () => {
      const view = await fixture.request(`${c.base}/workspace${c.q}`);
      const card = view.cards.find(card => card.planId === plan);
      return card.approvable && card.productionReady && card.coverTask?.status === 'succeeded';
    }, 'edited imported audio check', 90000);
    const edited = await read();
    const review = await fixture.request(`${c.base}/outputs/review${c.q}`, { decision: 'approved', items: [{ planId: plan, ...edited.reviewContext }] });
    assert.equal(review.results[0].status, 'saved');
    let published = await fixture.request(`${c.base}/exports${c.q}`, { planIds: [plan] });
    await poll(async () => {
      const state = await fixture.request(`${c.base}/workspace${c.q}`);
      const card = state.cards.find(card => card.planId === plan);
      if (card.fullRenderTask?.status === 'failed') throw new Error(JSON.stringify(card.fullRenderTask));
      return card.fullRenderTask?.status === 'succeeded';
    }, 'real external formal render', 180000);
    published = await fixture.request(`${c.base}/exports${c.q}`, { planIds: [plan] });
    assert.equal(published.items[0].status, 'published');
    const formal = (await fixture.request(`${c.base}/workspace${c.q}`)).cards[0].currentFormalArtifact;
    const media = await fetch(`${fixture.origin}${c.base}/outputs/${plan}/media${c.q}&kind=video&source=artifact&artifactId=${formal.video.id}&download=1`);
    assert(media.ok); const bytes = Buffer.from(await media.arrayBuffer());
    assert.equal(fingerprint(bytes), formal.video.checksum);
    const video = path.join(fixture.evidence, `${test.label}.mp4`); fs.writeFileSync(video, bytes);
    const exportTones = tones(decode(video), test.duration, 20 / 25);
    report.cases.push({ label: test.label, duration: test.duration, project: c.project, base: c.base, q: c.q,
      planId: plan, generation, imported: external.items[0].saved, frozenAudio: stage.items[0].audio,
      arrangement: edited, formal, previewTones, exportTones });
    console.log(`PASS external ${test.label}: UI/API V2, retained VO1/G1, complete stereo audio, manual SRT, edit and real export`);
  }
  // A changed imported file is rejected through the public V2 media resolver.
  const first = report.cases[0];
  const audioPath = path.join(fixture.root, 'storage', first.frozenAudio.relativePath);
  const originalAudio = fs.readFileSync(audioPath);
  const changedAudio = Buffer.from(originalAudio); changedAudio[changedAudio.length - 2] ^= 1;
  try {
    fs.writeFileSync(audioPath, changedAudio);
    const response = await fetch(`${fixture.origin}${first.arrangement.formulaPreview.audioTimeline.clips[0].url}`);
    assert.equal(response.status, 409, 'changed imported bytes cannot masquerade as the frozen take');
  } finally { fs.writeFileSync(audioPath, originalAudio); }
  report.checks.push('unconfirmed/wrong-text/out-of-range/stale-revision imports rejected; changed frozen media rejected');
  const beforeCalls = fixture.calls.length;
  await fixture.stop(); await fixture.start();
  for (const test of report.cases) {
    const restored = await fixture.request(`${test.base}/outputs/${test.planId}/arrangement${test.q}`);
    assert.equal(restored.outputVersionId, test.arrangement.outputVersionId);
    assert.deepEqual(restored.audioPlan, test.arrangement.audioPlan);
    assert.deepEqual(restored.subtitleCues, test.arrangement.subtitleCues);
    const workspace = await fixture.request(`${test.base}/workspace${test.q}`);
    assert.deepEqual(workspace.cards[0].currentFormalArtifact, test.formal);
  }
  assert.equal(fixture.calls.length, beforeCalls, 'restart does not regenerate imported audio');
  const externalCalls = callsOutsideAnalysis();
  assert.deepEqual(externalCalls.filter(call => ['tts', 'asr', 'alignment'].includes(call.kind)),
    [], 'importing, editing, rendering and exporting external narration never calls TTS/ASR/alignment');
  assert.deepEqual(fixture.errors, []); assert.deepEqual(pageErrors, []);
  report.checks.push('all imported identities, full audio windows, original SRT and formal publications survive restart without provider calls');
  report.calls = fixture.calls; report.pageErrors = pageErrors;
  console.log('PASS external V2 restart/dedup and zero TTS/ASR/alignment calls');
  report.externalProviderCalls = { tts: 0, asr: 0, alignment: 0 };
  // The existing ordinary narration path remains per line and still uses TTS.
  const control = await fixture.prepareMixed({ productCode: 'NORMAL-NARRATION', scriptRows: [[13, '本地验收', 2, 4, 'VO1 G1', '坐得稳。\n轻松擦洗。']] });
  await fixture.request('/api/providers/asr', { enabled: false }, 'PUT');
  const current = await fixture.request(`${control.base}/formula/settings${control.q}`);
  const saved = await fixture.request(`${control.base}/formula/settings${control.q}`, { expectedInputRevision: current.inputRevision,
    expectedSettingsRevision: current.saved.revision, scriptsSessionId: current.scriptsSessionId,
    settings: { ...current.saved.settings, production: { ...current.saved.settings.production,
      audio: { ...current.saved.settings.production.audio, mode: 'narration' } } } }, 'PUT');
  const callsBeforeControl = fixture.calls.length;
  await fixture.request(`${control.base}/formula/generation${control.q}`, {
    requestKey: 'ordinary-per-line-narration-control', settingsId: saved.saved.id, expectedInputRevision: saved.inputRevision,
  });
  let controlWorkspace;
  await poll(async () => {
    controlWorkspace = await fixture.request(`${control.base}/workspace${control.q}`);
    if (controlWorkspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(controlWorkspace.formulaGeneration));
    return controlWorkspace.formulaGeneration?.ready === 1 && controlWorkspace.formulaGeneration.finished;
  }, 'ordinary V2 TTS narration remains ready', 90000);
  const controlCalls = fixture.calls.slice(callsBeforeControl);
  assert.deepEqual(controlCalls.filter(call => call.kind === 'tts').map(call => call.text), ['坐得稳。', '轻松擦洗。']);
  assert.equal(controlCalls.filter(call => call.kind === 'asr').length, 0, 'uniform narration does not require source ASR');
  const controlArrangement = await fixture.request(`${control.base}/outputs/${controlWorkspace.cards[0].planId}/arrangement${control.q}`);
  assert.equal(controlArrangement.formulaPreview.audioTimeline.clips.length, 2);
  report.normalNarrationControl = { calls: controlCalls, arrangement: controlArrangement };
  console.log('PASS ordinary V2 narration retains two TTS lines and no source ASR dependency');

} catch (error) {
  report.error = error.stack || String(error); throw error;
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close();
  await fixture.close({ keep: true });
}
