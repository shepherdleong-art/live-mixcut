// Agreed spec seam: real production UI/API → workers → paired delivery files/CSV.
// Only external AI HTTPS transports are controlled; no application route/DB seeds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/09-export' });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(fixture.evidence, name), { force: true });
let browser, page, heldArchive;
const report = { dataRoot: fixture.root, checks: [], publications: [], uiExportResponses: [] };
const pageErrors = [];
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
const fingerprint = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const workspace = c => fixture.request(`${c.base}/workspace${c.q}`);
const view = (c, plan) => fixture.request(`${c.base}/outputs/${plan}/arrangement${c.q}`);
const publish = (c, planIds) => fixture.request(`${c.base}/exports${c.q}`, { planIds });
async function edit(c, plan, command) {
  const before = await view(c, plan);
  return fixture.request(`${c.base}/outputs/${plan}/clips${c.q}`, { ...command,
    expectedOutputVersionId: before.outputVersionId, expectedEditRevision: before.editRevision });
}
async function ready(c, count) {
  return poll(async () => {
    const current = await workspace(c);
    if (current.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(current.formulaGeneration));
    return current.formulaGeneration?.ready === count && current.formulaGeneration.finished ? current : null;
  }, 'current V2 production ready', 120_000);
}
async function checked(c, plan) {
  return poll(async () => {
    const card = (await workspace(c)).cards.find(item => item.planId === plan);
    return card?.approvable && card.productionReady && card.coverTask?.status === 'succeeded' ? card : null;
  }, 'latest edit and cover checks ready', 90_000);
}
async function approve(c, plan) {
  await checked(c, plan);
  const current = await view(c, plan);
  const response = await fixture.request(`${c.base}/outputs/review${c.q}`, {
    decision: 'approved', items: [{ planId: plan, ...current.reviewContext }],
  });
  assert.equal(response.results[0].status, 'saved');
  return current;
}
async function renderReady(c, plan) {
  await poll(async () => {
    const card = (await workspace(c)).cards.find(item => item.planId === plan);
    if (card.fullRenderTask?.status === 'failed') throw new Error(JSON.stringify(card.fullRenderTask));
    return card.fullRenderTask?.status === 'succeeded';
  }, 'actual formal render', 10 * 60_000);
}
async function publishComplete(c, plan) {
  let result = await publish(c, [plan]);
  if (['render_queued', 'rendering'].includes(result.items[0].status)) {
    await renderReady(c, plan);
    result = await publish(c, [plan]);
  }
  assert.equal(result.items[0].status, 'published', JSON.stringify(result));
  assert(!result.manifestError, result.manifestError);
  return result.items[0];
}
function media(args) {
  const result = spawnSync(ffmpeg, ['-v', 'error', ...args], { timeout: 90_000, maxBuffer: 24 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr?.toString() || String(result.error));
  return result.stdout;
}
function parseCsv(text) {
  const rows = [], row = []; let cell = '', quoted = false;
  text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && char === ',') { row.push(cell); cell = ''; }
    else if (!quoted && char === '\n') { row.push(cell.replace(/\r$/, '')); rows.push([...row]); row.length = 0; cell = ''; }
    else cell += char;
  }
  assert.equal(quoted, false, 'CSV quotation is complete');
  return rows;
}
async function verifyPublication(c, plan, item, name, expectedNarrationGain, expectedSubtitle) {
  const card = (await workspace(c)).cards.find(entry => entry.planId === plan);
  assert.equal(card.exportStatus, 'exported'); assert.equal(card.formalOutdated, false);
  const formal = card.currentFormalArtifact;
  assert.equal(formal.video.id, item.videoArtifactId);
  assert.equal(formal.cover.id, item.coverArtifactId);
  assert.equal(formal.cover.relativePath, formal.video.relativePath.replace(/\.mp4$/, '-封面.jpg'));
  const files = {};
  for (const [kind, artifact] of [['video', formal.video], ['cover', formal.cover]]) {
    const response = await fetch(`${fixture.origin}${c.base}/outputs/${plan}/media${c.q}&kind=${kind}&source=artifact&artifactId=${formal.video.id}&download=1`);
    assert(response.ok, `${kind}: ${response.status}`);
    assert.equal(response.headers.get('x-batch-production-ready'), '1');
    assert(response.headers.get('content-disposition').includes('attachment'));
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(fingerprint(bytes), artifact.checksum, 'downloaded bytes match registered render checksum');
    const file = path.join(fixture.evidence, `${name}.${kind === 'video' ? 'mp4' : 'jpg'}`);
    fs.writeFileSync(file, bytes); files[kind] = file;
    assert.equal(fingerprint(fs.readFileSync(path.join(fixture.root, 'storage', artifact.relativePath))), artifact.checksum);
  }
  const current = await view(c, plan);
  fs.writeFileSync(path.join(fixture.evidence, `${name}-current.json`), JSON.stringify(current, null, 2));
  const probe = spawnSync(ffprobe.path, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', files.video], { encoding: 'utf8', timeout: 90_000 });
  assert.equal(probe.status, 0, probe.stderr);
  const streams = JSON.parse(probe.stdout).streams;
  const video = streams.find(stream => stream.codec_type === 'video');
  const expectedFrames = 20 + Math.round(current.visualDurationUs * 25 / 1_000_000);
  assert.equal(video.width, 1080); assert.equal(video.height, 1440); assert.equal(video.r_frame_rate, '25/1');
  assert.equal(Number(video.nb_read_frames), expectedFrames);
  assert.equal(streams.find(stream => stream.codec_type === 'audio').sample_rate, '48000');
  const coverFrame = media(['-ss', String(10 / 25), '-i', files.video, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  fs.writeFileSync(path.join(fixture.evidence, `${name}-cover-frame.png`), coverFrame);
  const coverPixels = await sharp(files.cover).removeAlpha().raw().toBuffer();
  const framePixels = await sharp(coverFrame).removeAlpha().raw().toBuffer();
  assert.equal(coverPixels.length, framePixels.length);
  const meanDifference = coverPixels.reduce((sum, value, i) => sum + Math.abs(value - framePixels[i]), 0) / coverPixels.length;
  assert(meanDifference < 12, `paired cover matches actual video intro: ${meanDifference}`);
  assert((await sharp(files.cover).stats()).channels.some(channel => channel.stdev > 10), 'cover contains actual packaging');
  assert.equal(current.narration.gainDb, expectedNarrationGain);
  const effectiveGainFor = (kind, atUs) => {
    const sound = current.audioPlan.clips.find(clip => clip.kind === kind
      && clip.timelineStartUs <= atUs && clip.timelineEndUs > atUs);
    assert(sound, `${kind} sound covers ${atUs}us`);
    return Math.min(24, Math.max(-60,
      (sound.autoGainDb ?? 0) + sound.gainDb + (kind === 'narration' ? current.narration.gainDb : 0)));
  };
  const pcmBytes = media(['-i', files.video, '-map', '0:a:0', '-af', 'pan=mono|c0=c0', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  const pcm = Float32Array.from({ length: pcmBytes.length / 4 }, (_, i) => pcmBytes.readFloatLE(i * 4));
  const tones = [{ kind: 'source', at: 20 / 25 + 0.5, hz: 660 }, { kind: 'narration', at: 20 / 25 + 3.2, hz: 440 }].map(({ kind, at, hz }) => {
    let real = 0, imaginary = 0, power = 0; const start = Math.round(at * 48_000), length = 12_000;
    for (let i = 0; i < length; i++) { const sample = pcm[start + i], phase = 2 * Math.PI * hz * i / 48_000;
      real += sample * Math.cos(phase); imaginary += sample * Math.sin(phase); power += sample ** 2; }
    const amplitude = 2 * Math.hypot(real, imaginary) / length, rms = Math.sqrt(power / length);
    const expectedGain = effectiveGainFor(kind, Math.round((at - 20 / 25) * 1_000_000));
    const expected = 0.125 * 10 ** (expectedGain / 20);
    assert(amplitude > expected * 0.85 && amplitude < expected * 1.15,
      `real ${hz}Hz audio follows auto + manual ${expectedGain}dB: ${amplitude}`);
    return { kind, at, hz, expectedGain, amplitude, rms };
  });
  // 导入公式保留原编号顺序；仍片仍按有效片段取 2.76 秒，等长移动后出点 = 1.0s + 2.76s。
  assert.deepEqual(current.clips.map(clip => [clip.sourceStartUs, clip.sourceEndUs]), [[80_000, 2_920_000], [1_000_000, 3_760_000]]);
  assert.equal(current.subtitleCues[1].text, expectedSubtitle);
  assert.deepEqual(current.subtitleCues.map(cue => [cue.startUs, cue.endUs]), [[170_000, 2_670_000], [2_940_000, 4_740_000]]);
  const firstClipFrames = Math.round((current.clips[0].timelineEndUs - current.clips[0].timelineStartUs) * 25 / 1_000_000);
  const bodyFrame = media(['-i', files.video, '-vf', `select=eq(n\\,${20 + firstClipFrames + 5})`, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  fs.writeFileSync(path.join(fixture.evidence, `${name}-body.png`), bodyFrame);
  // A fixture returns real source frames; equal-length G1 trim must appear in formal output.
  const source = media(['-i', c.inputFiles[1],
    '-frames:v', '1', '-vf', 'select=eq(n\\,36),scale=1080:1440', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  const center = { left: 400, top: 720, width: 280, height: 250 };
  const actualPixels = await sharp(bodyFrame).extract(center).removeAlpha().raw().toBuffer();
  const sourcePixels = await sharp(source).extract(center).removeAlpha().raw().toBuffer();
  const sourceDifference = actualPixels.reduce((sum, value, i) => sum + Math.abs(value - sourcePixels[i]), 0) / actualPixels.length;
  assert(sourceDifference < 18, `decoded formal video uses edited source interval: ${sourceDifference}`);
  const tasks = await fixture.request(`${c.base}/tasks${c.q}`);
  const candidate = tasks.tasks.flatMap(task => task.attempts).map(attempt => attempt.resultJson)
    .find(result => result?.videoChecksum === formal.video.checksum && result?.coverChecksum === formal.cover.checksum);
  assert(candidate, 'public tasks expose the exact frozen render paired with published artifacts');
  assert.equal(candidate.videoChecksum, formal.video.checksum); assert.equal(candidate.coverChecksum, formal.cover.checksum);
  assert.equal(candidate.editRevision, current.editRevision);
  assert.deepEqual(candidate.formulaIdentity, { version: 1, scriptNumber: '12', copyIndex: 1, packagingCode: 'f3' });
  const publication = { name, batchId: c.batchId ?? c.project.batchId, planId: plan, outputVersionId: current.outputVersionId,
    editRevision: current.editRevision, fullRenderContractHash: candidate.fullRenderContractHash, formal, tones,
    meanCoverDifference: meanDifference, sourceDifference, subtitleCues: current.subtitleCues, sourceRanges: current.clips,
    packaging: current.packaging, coverTimeUs: current.coverTimeUs, coverFraming: current.coverFraming };
  report.publications.push(publication);
  return publication;
}
function assertManifest(folder, expectedVideo, expectedCover, publication) {
  const csv = fs.readFileSync(path.join(folder, '清单.csv'), 'utf8');
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2, 'one current identity; archived and unapproved outputs are excluded');
  const values = Object.fromEntries(rows[0].map((header, i) => [header, rows[1][i]]));
  assert.equal(values['原脚本号'], '12'); assert.equal(values['份次'], '1');
  assert.equal(values['视频文件'], expectedVideo); assert.equal(values['封面文件'], expectedCover);
  assert.equal(values['视频校验值'], publication.formal.video.checksum); assert.equal(values['封面校验值'], publication.formal.cover.checksum);
  assert.equal(values['渲染身份'], publication.fullRenderContractHash);
  assert.equal(Number(values['编辑修订']), publication.editRevision);
  assert.equal(JSON.parse(values['实际用片及源区间'])[1].sourceStartUs, 1_000_000);
  assert.equal(JSON.parse(values['字幕'])[1].text, publication.subtitleCues[1].text);
  assert.equal(JSON.parse(values['包装']).varsOverrides.title, '正式导出验收');
  assert.equal(csv.includes('旧版'), false); assert.equal(csv.includes('脚本141'), false);
  return values;
}
async function configureEdited(c, plan, subtitle, gain) {
  const initial = await view(c, plan);
  // 等长移动：逐句配镜选出的取段长度可能不同（现在是 2 秒），出点按原时长推。
  const clip = initial.clips[1];
  const lengthUs = clip.sourceEndUs - clip.sourceStartUs;
  await edit(c, plan, { type: 'trim', clipId: clip.clipId, sourceStartUs: 1_000_000, sourceEndUs: 1_000_000 + lengthUs });
  await edit(c, plan, { type: 'set_narration_gain', gainDb: gain });
  await edit(c, plan, { type: 'set_subtitle_cue_text', cueId: initial.subtitleCues[1].id, text: subtitle });
  const current = await view(c, plan);
  await edit(c, plan, { type: 'set_cover', assetId: current.clips[0].assetId, timeUs: 500_000,
    framing: { scale: 1.2, offsetX: 0.12, offsetY: 0 }, packaging: { ...current.packaging, enabled: true, template: 'overlay-minimal',
      varsOverrides: { title: '正式导出验收', subtitle: '最新审片与包装', point1: '轻松擦洗', point2: '', point3: '' },
      pointCuesMode: 'timed', pointCues: [{ id: 'export09', text: '轻松擦洗', startSec: 1.1, endSec: 5.6 }] } });
  await checked(c, plan);
}
try {
  await fixture.start();
  const first = await fixture.prepareMixed({ productCode: 'EXPORT09', scriptRows: [
    [12, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
    [141, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
  ] });
  report.project = first.project;
  fixture.controls.holdJudgment = true;
  const generation = await fixture.request(`${first.base}/formula/generation${first.q}`, {
    settingsId: first.settings.saved.id, expectedInputRevision: first.settings.inputRevision, requestKey: 'export09-first',
  });
  await poll(() => fixture.controls.pendingJudgments.length > 0, 'real production judgment pending');
  const pending = await workspace(first);
  assert(pending.cards.length === 2);
  const unfinished = await publish(first, pending.cards.map(card => card.planId));
  assert(unfinished.items.every(item => item.status === 'skipped'));
  assert(pending.cards.every(card => !card.currentFormalArtifact));
  check('unfinished production cannot publish', { result: unfinished });
  fixture.controls.holdJudgment = false; fixture.controls.release();
  const completed = await ready(first, 2);
  const [firstCard, unapprovedCard] = completed.cards;
  const firstPlan = firstCard.planId;
  await configureEdited(first, firstPlan, '第一轮审片后的字幕。', -6);
  const unapproved = await publish(first, [firstPlan, unapprovedCard.planId]);
  assert(unapproved.items.every(item => item.status === 'skipped'));
  assert.equal(fs.existsSync(path.join(fixture.root, 'storage/live-mixcut/exports', first.project.exportDirName, '成片')), false);
  check('ready but unapproved latest edits cannot publish', { result: unapproved });

  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1760, height: 1150 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', async response => { if (response.url().includes('/exports?') && response.request().method() === 'POST')
    report.uiExportResponses.push(await response.json()); });
  await page.goto(first.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()), { timeout: 15_000 }).toBeGreaterThan(4);
  await expect(preview.getByLabel('字幕：第一轮审片后的字幕。', { exact: true })).toBeVisible();
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  await page.screenshot({ path: path.join(fixture.evidence, 'latest-edited-review.png'), fullPage: true });
  await page.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace(first)).cards.find(card => card.planId === firstPlan)?.approved, 'UI current review saved');
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await page.getByRole('checkbox', { name: `选择成片 ${firstCard.seq}`, exact: true }).check();
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  await poll(async () => (await workspace(first)).cards.find(card => card.planId === firstPlan)?.exportStatus === 'exported', 'UI render and auto-publication', 10 * 60_000);
  await expect(page.getByTestId(`batch-export-preview-${firstPlan}`)).toBeVisible();
  const publishedWorkspaceCard = (await workspace(first)).cards.find(card => card.planId === firstPlan);
  assert.equal(publishedWorkspaceCard.renderedLoudness?.status, 'measured');
  assert.equal(typeof publishedWorkspaceCard.renderedLoudness?.integratedLufs, 'number');
  await expect(page.getByTestId(`batch-export-loudness-${firstPlan}`)).toContainText('LUFS');
  const player = page.getByTestId(`batch-export-preview-${firstPlan}`);
  await player.evaluate(video => video.play());
  await expect.poll(() => player.evaluate(video => video.currentTime), { timeout: 10_000 }).toBeGreaterThan(4);
  await player.evaluate(video => video.pause());
  await page.screenshot({ path: path.join(fixture.evidence, 'first-formal-export.png'), fullPage: true });
  const uiPublished = report.uiExportResponses.flatMap(response => response.items).find(item => item.status === 'published');
  assert(uiPublished, 'real UI queued render and automatically published completed current output');
  const v1 = await verifyPublication(first, firstPlan, uiPublished, 'v1', -6, '第一轮审片后的字幕。');
  const folder = path.dirname(path.join(fixture.root, 'storage', v1.formal.video.relativePath));
  report.exportFolder = folder;
  assert(path.basename(v1.formal.video.relativePath).endsWith('-脚本12-第01份-f3.mp4'));
  assertManifest(folder, path.basename(v1.formal.video.relativePath), path.basename(v1.formal.cover.relativePath), v1);
  assert.equal((await publish(first, [firstPlan])).items[0].status, 'already_published');
  assert(!(await workspace(first)).cards.find(card => card.planId === unapprovedCard.planId).currentFormalArtifact);
  check('UI exports playable latest reviewed media, paired cover and exact CSV', { generation });

  const { batch } = await fixture.request('/api/live-mixcut/batches', { projectId: first.project.id,
    sourceBatchId: first.project.batchId, copyInputs: true, name: '第二批正式交付' });
  const second = { ...first, batchId: batch.id, base: `/api/live-mixcut/batches/${batch.id}` };
  report.secondBatchId = batch.id;
  const settings = await fixture.request(`${second.base}/formula/settings${second.q}`);
  const saved = await fixture.request(`${second.base}/formula/settings${second.q}`, { expectedInputRevision: settings.inputRevision,
    expectedSettingsRevision: settings.saved.revision, scriptsSessionId: settings.scriptsSessionId,
    settings: { ...settings.saved.settings, selections: [{ key: first.key, copies: 1 }] } }, 'PUT');
  await fixture.request(`${second.base}/formula/generation${second.q}`, { settingsId: saved.saved.id,
    expectedInputRevision: saved.inputRevision, requestKey: 'export09-second' });
  const secondWorkspace = await ready(second, 1);
  const secondPlan = secondWorkspace.cards[0].planId;
  await configureEdited(second, secondPlan, '第二批最新审片字幕。', -6);
  await approve(second, secondPlan);
  const v2Item = await publishComplete(second, secondPlan);
  const v2 = await verifyPublication(second, secondPlan, v2Item, 'v2', -6, '第二批最新审片字幕。');
  assert.equal(path.dirname(v2.formal.video.relativePath), path.dirname(v1.formal.video.relativePath));
  assert(path.basename(v2.formal.video.relativePath).endsWith('-脚本12-第01份-f3-v2.mp4'));
  const archivedFirst = (await workspace(first)).cards.find(card => card.planId === firstPlan).currentFormalArtifact;
  assert(archivedFirst.video.relativePath.replace(/\\/g, '/').includes('/旧版/'));
  assert(archivedFirst.cover.relativePath.replace(/\\/g, '/').includes('/旧版/'));
  assert.equal(archivedFirst.video.checksum, v1.formal.video.checksum);
  const oldDownload = await fetch(`${fixture.origin}${first.base}/outputs/${firstPlan}/media${first.q}&kind=video&source=artifact&artifactId=${v1.formal.video.id}`);
  assert(oldDownload.ok);
  assert.equal(fingerprint(Buffer.from(await oldDownload.arrayBuffer())), v1.formal.video.checksum);
  assertManifest(folder, path.basename(v2.formal.video.relativePath), path.basename(v2.formal.cover.relativePath), v2);
  check('cross-batch same frozen identity advances v2 and moves both prior artifact paths', { archivedFirst });

  await edit(second, secondPlan, { type: 'set_narration_gain', gainDb: -9 });
  const beforeV3 = await view(second, secondPlan);
  await edit(second, secondPlan, { type: 'set_subtitle_cue_text', cueId: beforeV3.subtitleCues[1].id, text: '第三版已审片并正式交付。' });
  assert((await workspace(second)).cards[0].formalOutdated);
  const stale = await publish(second, [secondPlan]);
  assert.equal(stale.items[0].status, 'skipped');
  assert.equal((await workspace(second)).cards[0].currentFormalArtifact.video.id, v2.formal.video.id);
  await checked(second, secondPlan);
  assert.equal((await publish(second, [secondPlan])).items[0].status, 'skipped', 'completed checks cannot substitute for current review');
  await approve(second, secondPlan);
  const queued = await publish(second, [secondPlan]);
  assert.equal(queued.items[0].status, 'render_queued');
  await renderReady(second, secondPlan);
  const csvBeforeFailure = fs.readFileSync(path.join(folder, '清单.csv'));
  const filesBeforeFailure = fs.readdirSync(folder).sort();
  const archiveDir = path.join(path.dirname(folder), '旧版');
  heldArchive = `${archiveDir}.owned-acceptance-backup`;
  fs.renameSync(archiveDir, heldArchive);
  fs.writeFileSync(archiveDir, 'Owned test fault: archive destination temporarily cannot be a directory.');
  const failure = await publish(second, [secondPlan]);
  assert.equal(failure.items[0].status, 'skipped', JSON.stringify(failure));
  assert.match(failure.items[0].reason, /ENOTDIR|directory|目录/i);
  assert.deepEqual(fs.readFileSync(path.join(folder, '清单.csv')), csvBeforeFailure);
  assert.deepEqual(fs.readdirSync(folder).sort(), filesBeforeFailure, 'failed publication leaves no pair, lock or temporary success files');
  assert.equal((await workspace(second)).cards[0].currentFormalArtifact.video.id, v2.formal.video.id);
  assert.equal(fingerprint(fs.readFileSync(path.join(fixture.root, 'storage', v2.formal.video.relativePath))), v2.formal.video.checksum);
  fs.unlinkSync(archiveDir); fs.renameSync(heldArchive, archiveDir); heldArchive = null;
  check('unapproved/stale edits and filesystem delivery failure preserve current pair and manifest', { stale, failure });
  const v3Item = await publishComplete(second, secondPlan);
  const v3 = await verifyPublication(second, secondPlan, v3Item, 'v3', -9, '第三版已审片并正式交付。');
  assert(path.basename(v3.formal.video.relativePath).endsWith('-脚本12-第01份-f3-v3.mp4'));
  const archiveFiles = fs.readdirSync(archiveDir).sort();
  assert.equal(archiveFiles.length, 4, 'v1 and v2 each archive one video and one paired cover');
  for (const publication of [v1, v2]) for (const kind of ['video', 'cover']) {
    const archivedPath = path.join(archiveDir, path.basename(publication.formal[kind].relativePath));
    assert.equal(fingerprint(fs.readFileSync(archivedPath)), publication.formal[kind].checksum);
  }
  assertManifest(folder, path.basename(v3.formal.video.relativePath), path.basename(v3.formal.cover.relativePath), v3);
  const filesBeforeRepeat = fs.readdirSync(folder).sort();
  assert.equal((await publish(second, [secondPlan])).items[0].status, 'already_published');
  assert.deepEqual(fs.readdirSync(folder).sort(), filesBeforeRepeat, 'unchanged retry never creates v4');
  fs.copyFileSync(path.join(folder, '清单.csv'), path.join(fixture.evidence, '清单.csv'));
  report.final = { batchId: batch.id, planId: secondPlan, outputVersionId: v3.outputVersionId,
    exportFolder: folder, archiveFiles, currentFiles: filesBeforeRepeat, currentArtifact: v3.formal };
  check('retry publishes v3, preserves old pair checksums and updates only current CSV');
  const callsBeforeRestart = fixture.calls.length;
  await fixture.stop(); await fixture.start();
  const reopened = (await workspace(second)).cards[0];
  assert.deepEqual(reopened.currentFormalArtifact, v3.formal); assert.equal(reopened.formalOutdated, false);
  assert.equal((await publish(second, [secondPlan])).items[0].status, 'already_published');
  assert.equal(fixture.calls.length, callsBeforeRestart, 'restart does not repeat model synthesis');
  await page.goto(`${fixture.origin}/live-mixcut/${first.project.id}`, { waitUntil: 'networkidle' });
  const overviewToggle = page.getByRole('button', { name: '批次概览', exact: true });
  if (await overviewToggle.getAttribute('aria-expanded') === 'false') await overviewToggle.click();
  const batchButton = page.getByTestId(`live-mixcut-batch-${batch.id}`).getByRole('button', { name: /第二批正式交付/ }).first();
  await batchButton.click();
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  const finalPlayer = page.getByTestId(`batch-export-preview-${secondPlan}`);
  await expect(finalPlayer).toBeVisible();
  await finalPlayer.evaluate(video => video.play());
  await expect.poll(() => finalPlayer.evaluate(video => video.currentTime), { timeout: 10_000 }).toBeGreaterThan(4);
  await finalPlayer.evaluate(video => video.pause());
  await page.screenshot({ path: path.join(fixture.evidence, 'reopened-v3-formal-export.png'), fullPage: true });
  const coverLink = page.getByRole('link', { name: '下载当前正式版封面', exact: true });
  const coverResponse = await fetch(new URL(await coverLink.getAttribute('href'), fixture.origin));
  assert(coverResponse.ok); assert.equal(fingerprint(Buffer.from(await coverResponse.arrayBuffer())), v3.formal.cover.checksum);
  assert.deepEqual(fixture.errors, []); assert.deepEqual(pageErrors, []);
  check('restart reads exact current pair; real export player advances and UI cover download matches');
  report.fixtureCalls = fixture.calls; report.pageErrors = pageErrors; report.fixtureErrors = fixture.errors;
  report.nativeFinder = 'pending parent native Mac acceptance; browser HTTP is not native UI evidence';
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS real current V2 formal export/version/archive: ${fixture.evidence}\nDATASET=${fixture.root}\nEXPORT=${folder}`);
} catch (error) {
  fs.writeFileSync(path.join(fixture.evidence, 'partial-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(fixture.evidence, 'failure.txt'), `${error.stack}\n${page ? await page.locator('body').innerText().catch(() => '') : ''}`);
  await page?.screenshot({ path: path.join(fixture.evidence, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (heldArchive) { const original = heldArchive.replace(/\.owned-acceptance-backup$/, ''); fs.rmSync(original, { force: true }); fs.renameSync(heldArchive, original); }
  await browser?.close();
  await fixture.close();
}
