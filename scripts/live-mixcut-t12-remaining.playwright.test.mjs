// 工单 12 收口（真实生产构建 + 隔离数据根 + 真实 SQLite/FFmpeg/渲染器/回环假模型）：
// R07 配镜核对提示→A/B 同声预演（不写库）→取消恢复→明确采用仅换目标画面→刷新回读→撤销/重做→陈旧采用被拒；
// R10 另一条成片仍在后台配镜（fixture 仅挂起匹配标记的那一条）期间，工作台持续轮询更新，字幕草稿焦点/滚动/选区不丢，
// 继续输入并保存不冲突、不覆盖；随后释放后台任务两条都就绪；
// R12 缺产品名 UI 阻塞、原片离线正式导出被预检拒绝且无产物、恢复后真实多选 2 条正式渲染导出
// （视频/配对封面/清单/命名/下载/成品文件夹/ffprobe），返修一条后旧版归档且另一条不受影响。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

register('./typescript-extension-loader.mjs', import.meta.url);
const evidence = path.resolve(process.env.T12_REMAINING_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/t12-remaining');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

const fixture = await createProductionFixture({
  launcher: 'runtime-entry', evidence,
  // 隔离夹具：导入表确认前把两行标为需要逐句配镜的新稿（origin/requiresLineMatching），
  // 等价于两列新稿路径；生成请求据此走真实的 formula-line-matching/2 自由配镜（全部素材候选）。
  beforeConfirmScripts({ draft }) {
    const check = new Database(path.join(fixture.root, 'data', 'workbench.db'), { fileMustExist: true });
    try {
      const session = check.prepare("SELECT id, previewJson FROM live_mixcut_formula_import_sessions WHERE id=? AND state='draft'").get(draft.id);
      const preview = JSON.parse(session.previewJson);
      for (const row of [...preview.rows, ...(preview.scriptInputs ?? [])]) {
        row.origin = 'manuscript';
        row.requiresLineMatching = true;
      }
      check.prepare('UPDATE live_mixcut_formula_import_sessions SET previewJson=? WHERE id=?')
        .run(JSON.stringify(preview), session.id);
    } finally { check.close(); }
  },
});
process.env.LIVE_MIXCUT_DATA_ROOT = fixture.root;
process.env.CREATIVE_STUDIO_DATA_ROOT = fixture.root;
const report = { checks: [], timings: {}, calls: [], evidence };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
const fingerprint = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const dbPath = () => path.join(fixture.root, 'data', 'workbench.db');
let browser, page;
const pageErrors = [];
const dialogs = [];
let acceptDialogs = true;
const workspacePolls = [];

try {
  await fixture.start();
  // 初始生成：第二条脚本的独立 TTS 句先真实失败（第一条照常就绪）；随后在隔离夹具中
  // 显式重试这条失败任务并挂起它的 TTS，制造“另一条制作进度在后台运行”的真实时序。
  const c = await fixture.prepareMixed({
    productCode: 'T12REM',
    audioMode: 'narration',
    packagingMode: 'none',
    scriptRows: [
      [1, '抖音', 2, 8, 'VO1 G1', '坐得稳。\n轻松擦洗。'],
      [2, '抖音', 2, 8, 'VO1 G1', '挂得牢。\n擦得亮。'],
    ],
    copyCounts: [1, 1],
  });
  // 额外两条真实合成画面：给逐句配镜制造“当前片之外的合格替代候选”。
  for (const [name, color] of [['G2_展示.mp4', '0x2b8a8a'], ['G3_展示.mp4', '0x8a8a2b']]) {
    const file = path.join(fixture.inputsDir, name);
    mediaCommand(['-f', 'lavfi', '-i', `color=${color}:s=360x480:r=24:d=6`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
    const form = new FormData();
    form.append('files', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), name);
    const upload = await fetch(`${fixture.origin}/api/live-mixcut/assets/import?projectId=${encodeURIComponent(c.project.id)}&formulaBatchId=${encodeURIComponent(c.project.batchId)}`, { method: 'POST', body: form });
    const receipt = await upload.json();
    assert(upload.ok && receipt.assetIds.length === 1 && !receipt.errors.length, JSON.stringify(receipt));
  }
  let notes = await fixture.request(`${c.base}/formula/material-notes${c.q}`);
  notes = await fixture.request(`${c.base}/formula/material-notes${c.q}`, {
    expectedRevision: notes.revision, visionProviderId: c.provider.id,
  });
  assert.equal(notes.run.state, 'completed', JSON.stringify(notes.run));
  assert.deepEqual(notes.items.map(item => item.logicalCode).sort(), ['G1', 'G2', 'G3', 'VO1']);

  browser = await chromium.launch({
    headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', async dialog => {
    dialogs.push({ type: dialog.type(), message: dialog.message(), accepted: acceptDialogs });
    if (acceptDialogs) await dialog.accept().catch(() => undefined);
    else await dialog.dismiss().catch(() => undefined);
  });
  page.on('response', response => {
    if (response.request().method() === 'GET' && response.url().includes('/workspace?')) {
      workspacePolls.push({ at: Date.now(), status: response.status() });
    }
  });
  const workspace = () => fixture.request(`${c.base}/workspace${c.q}`);
  const arrangementUrl = planId => `${c.base}/outputs/${planId}/arrangement${c.q}`;

  await page.goto(c.taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 2 条', { timeout: 30_000 });
  // 工单 02–04 的“动作与状态核验”试验规则：逐句配镜走 v2，才有可一键采用的等长候选。
  await page.getByTestId('trial-new-rules-toggle').check();
  await expect(page.getByTestId('trial-new-rules-toggle')).toBeChecked();
  fixture.controls.failTtsMatch = '擦得亮';
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });

  const partial = await poll(async () => {
    const view = await workspace();
    const ready = view.cards.filter(card => card.approvable);
    const failed = view.cards.filter(card => !card.approvable);
    if (ready.length !== 1 || failed.length !== 1) return null;
    const failedItem = view.formulaGeneration?.items?.find(item => item.planId === failed[0].planId);
    if (!failedItem?.retryTaskId || failedItem.status !== 'needs_attention') return null;
    if (view.formulaGeneration?.finished) return null;
    return view;
  }, 'one formula film ready while the other failed its own TTS step', 180_000);
  const planA = partial.cards.find(card => card.approvable).planId;
  const planB = partial.cards.find(card => !card.approvable).planId;
  assert.notEqual(planA, planB);
  const viewA = () => fixture.request(arrangementUrl(planA));
  const viewB = () => fixture.request(arrangementUrl(planB));
  report.failedBeforeRetry = {
    ready: planA, failed: planB,
    failedItem: partial.formulaGeneration.items.find(item => item.planId === planB),
  };
  check('R10 setup: film A ready while film B fails only its own TTS line and stays retryable', { planA, planB });

  // 进入完整四区编辑器并明确选中已就绪的第一条成片（第二条失败草稿仍在时间轴列为可审片草稿）。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(preview).toBeVisible();
  await expect(inspector).toBeVisible();
  const filmRows = timeline.locator('div[class*="filmRow"]');
  await filmRows.first().click();
  await expect(inspector).toContainText('成片 01', { timeout: 15_000 });

  // ============================ R07 配镜提示 / A-B 预演 / 采用 / 撤销重做 / 陈旧拒绝 ============================
  const before = await viewA();
  assert.equal(before.guidance?.status, 'available', JSON.stringify(before.guidance));
  const choice = before.guidance.lines.map(line => {
    if (line.currentClips.length !== 1) return null;
    const clip = line.currentClips[0];
    const candidate = line.candidates.find(item => item.applyable && item.decision === 'eligible'
      && item.assetId !== clip.assetId && item.takeInUs !== null && item.takeOutUs !== null);
    return candidate ? { lineIndex: line.lineIndex, clip, candidate } : null;
  }).find(Boolean);
  assert(choice, `need an applyable alternate candidate: ${JSON.stringify(before.guidance.lines.map(line => ({
    lineIndex: line.lineIndex, target: line.target,
    candidates: line.candidates.map(item => ({
      code: item.code, assetId: item.assetId, decision: item.decision, applyable: item.applyable,
      reason: item.notApplyableReason, selected: item.selected, takeInUs: item.takeInUs, takeOutUs: item.takeOutUs,
    })),
  })))}`);
  report.r07 = { planId: planA, lineIndex: choice.lineIndex, targetClipId: choice.clip.clipId,
    fromAssetId: choice.clip.assetId, toAssetId: choice.candidate.assetId, toCode: choice.candidate.code,
    takeInUs: choice.candidate.takeInUs, takeOutUs: choice.candidate.takeOutUs,
    candidates: before.guidance.lines.find(line => line.lineIndex === choice.lineIndex).candidates.length };

  const openMatchPanel = async lineIndex => {
    await inspector.getByTestId('inspector-tab-match').click();
    await expect(inspector.getByTestId('match-panel')).toBeVisible({ timeout: 20_000 });
    await inspector.getByTestId('match-line-select').selectOption(String(lineIndex));
  };
  const candidateKey = candidate => candidate.candidateId
    ? `id:${candidate.candidateId}`
    : `asset:${candidate.assetId}|code:${candidate.code}|in:${candidate.takeInUs ?? 'null'}|out:${candidate.takeOutUs ?? 'null'}`;
  const candidateRow = candidate => inspector.locator(`[data-testid="match-candidate"][data-candidate-key="${candidateKey(candidate)}"]`);
  await openMatchPanel(choice.lineIndex);
  await expect(inspector.getByTestId('match-line-summary')).toContainText('第 1 句');
  await expect(inspector.getByTestId('match-target-reason')).toContainText('只允许等长合格候选替换目标画面');
  const row = candidateRow(choice.candidate);
  await expect(row).toBeVisible();
  await expect(row.getByTestId('match-audition-candidate')).toBeEnabled();
  await row.getByTestId('match-audition-candidate').click();
  await expect(inspector.getByTestId('match-ab-controls')).toBeVisible({ timeout: 20_000 });
  const badge = preview.getByTestId('ab-preview-badge');
  await expect(badge).toBeVisible({ timeout: 15_000 });
  await expect(badge).toContainText('配镜预演');
  await expect(badge).toContainText('同声仅预览未保存');
  await inspector.getByTestId('match-ab-side-current').click();
  await expect(badge).toHaveAttribute('data-ab-side', 'current');
  await expect(badge).toContainText('A 当前画面');
  await inspector.getByTestId('match-ab-side-candidate').click();
  await expect(badge).toHaveAttribute('data-ab-side', 'candidate');
  await expect(badge).toContainText(`B 建议：`);
  await expect(badge).toContainText(choice.candidate.code);
  const duringPreview = await viewA();
  assert.equal(duringPreview.editRevision, before.editRevision, 'A/B preview does not write editRevision');
  assert.deepEqual(duringPreview.clips, before.clips, 'A/B preview does not write clips');
  assert.deepEqual(duringPreview.audioPlan, before.audioPlan, 'A/B preview does not write audio');
  await page.screenshot({ path: path.join(evidence, '01-r07-ab-audition-no-write.png'), fullPage: true });
  // 取消：停播、提示已恢复、不落库。
  await inspector.getByTestId('match-ab-cancel').click();
  await expect(inspector.getByTestId('match-ab-controls')).toHaveCount(0);
  await expect(inspector.getByTestId('match-notice')).toContainText('已取消试听');
  await expect(inspector.getByTestId('match-notice')).toContainText('未保存');
  const afterCancel = await viewA();
  assert.equal(afterCancel.editRevision, before.editRevision, 'cancel leaves revision unchanged');
  assert.deepEqual(afterCancel.clips, before.clips, 'cancel leaves clips unchanged');
  check('R07 preview: locate line/candidate, A/B audition shows temporary preview only (no write), cancel restores without writing', report.r07);

  // 明确采用：只替换目标片段；人声/字幕/其他轨/其它片段保持。
  await row.getByTestId('match-audition-candidate').click();
  await expect(inspector.getByTestId('match-ab-controls')).toBeVisible({ timeout: 20_000 });
  await expect(badge).toHaveAttribute('data-ab-side', 'candidate');
  await inspector.getByTestId('match-ab-adopt').click();
  const adopted = await poll(async () => {
    const current = await viewA();
    const target = current.clips.find(clip => clip.clipId === choice.clip.clipId);
    return target?.assetId === choice.candidate.assetId ? current : null;
  }, 'adopted candidate replaces only the target clip', 30_000);
  await expect(inspector.getByTestId('match-ab-controls')).toHaveCount(0);
  await expect(inspector.getByTestId('match-notice')).toContainText('已采用为当前画面');
  const adoptedTarget = adopted.clips.find(clip => clip.clipId === choice.clip.clipId);
  assert.equal(adoptedTarget.assetId, choice.candidate.assetId);
  assert.equal(adoptedTarget.sourceStartUs, choice.candidate.takeInUs);
  assert.equal(adoptedTarget.sourceEndUs, choice.candidate.takeOutUs);
  assert.equal(adoptedTarget.timelineStartUs, choice.clip.timelineStartUs, 'target timeline position unchanged');
  assert.equal(adoptedTarget.timelineEndUs, choice.clip.timelineEndUs, 'target timeline duration unchanged');
  const otherClipsBefore = before.clips.filter(clip => clip.clipId !== choice.clip.clipId);
  const otherClipsAfter = adopted.clips.filter(clip => clip.clipId !== choice.clip.clipId);
  assert.deepEqual(otherClipsAfter, otherClipsBefore, 'all other clips untouched');
  assert.deepEqual(adopted.audioPlan, before.audioPlan, 'audio plan (narration/music/source) untouched');
  assert.deepEqual(adopted.narration, before.narration, 'narration untouched');
  assert.deepEqual(adopted.music, before.music, 'music untouched');
  assert.deepEqual(adopted.subtitleCues, before.subtitleCues, 'subtitle cues untouched');
  assert.deepEqual(adopted.packaging, before.packaging, 'packaging untouched');
  assert.equal(adopted.editRevision, before.editRevision + 1, 'single revision advance');
  const adoptedLine = adopted.guidance.lines.find(line => line.lineIndex === choice.lineIndex);
  assert.equal(adoptedLine.modified, true, 'guidance reports target line modified');
  assert.equal(adoptedLine.currentClips[0].assetId, choice.candidate.assetId);
  await page.screenshot({ path: path.join(evidence, '02-r07-adopted-target-only.png'), fullPage: true });
  check('R07 adopt: only the target clip changes to the equal-length candidate; narration/music/subtitles/other clips/packaging unchanged', {
    editRevisionBefore: before.editRevision, editRevisionAfter: adopted.editRevision,
  });

  // 撤销/重做：真实键盘 Ctrl+Z / Ctrl+Shift+Z（必须在同页内存撤销栈中，先于刷新做）。
  await timeline.click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Control+z');
  const undone = await poll(async () => {
    const current = await viewA();
    const target = current.clips.find(clip => clip.clipId === choice.clip.clipId);
    return target?.assetId === choice.clip.assetId ? current : null;
  }, 'undo restores prior target clip', 30_000);
  await expect(inspector.getByTestId('match-current-clips')).toContainText(
    String(choice.clip.displayName || choice.clip.assetId), { timeout: 15_000 });
  assert.deepEqual(undone.audioPlan, adopted.audioPlan, 'undo keeps audio plan');
  assert.deepEqual(undone.subtitleCues, adopted.subtitleCues, 'undo keeps subtitles');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+Shift+z');
  const redone = await poll(async () => {
    const current = await viewA();
    const target = current.clips.find(clip => clip.clipId === choice.clip.clipId);
    return target?.assetId === choice.candidate.assetId ? current : null;
  }, 'redo restores adopted target clip', 30_000);
  await expect(inspector.getByTestId('match-current-clips')).toContainText(
    String(choice.candidate.displayName || choice.candidate.assetId), { timeout: 15_000 });
  assert.deepEqual(redone.audioPlan, adopted.audioPlan, 'redo keeps audio plan');
  assert.deepEqual(redone.subtitleCues, adopted.subtitleCues, 'redo keeps subtitles');
  report.r07.undoEditRevision = undone.editRevision;
  report.r07.redoEditRevision = redone.editRevision;
  check('R07 undo/redo: Ctrl+Z restores the previous target clip and Ctrl+Shift+Z reapplies it without touching other tracks');

  // 刷新回读：重新载入后仍是重做后的采用结果（撤销栈不跨刷新，但已保存画面仍在）。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await filmRows.first().click();
  await openMatchPanel(choice.lineIndex);
  await expect(inspector.getByTestId('match-line-summary')).toContainText('已有改动');
  await expect(inspector.getByTestId('match-current-clips')).toContainText(String(choice.candidate.displayName || choice.candidate.assetId));
  const reloaded = await viewA();
  for (const key of ['editRevision', 'clips', 'audioPlan', 'narration', 'subtitleCues', 'music']) {
    assert.deepEqual(reloaded[key], redone[key], `${key} read back after reload`);
  }
  check('R07 refresh: adopted target clip and all preserved tracks read back after full page reload');

  // 陈旧建议被拒绝：先在当前修订上打开另一候选的 A/B 预演，再经真实 API 修改配音增益推进修订；
  // 旧预演/采用不得覆盖新修订（UI 轮询判定过期停播，或采用提交被 409 拒绝，两者都只提示不写入）。
  const staleBase = await viewA();
  const currentTarget = staleBase.clips.find(clip => clip.clipId === choice.clip.clipId);
  const staleCandidate = staleBase.guidance.lines.find(line => line.lineIndex === choice.lineIndex)
    .candidates.find(item => item.applyable && item.assetId !== currentTarget.assetId
      && item.takeInUs !== null && item.takeOutUs !== null);
  assert(staleCandidate, 'another alternate candidate exists for stale test');
  const staleRow = candidateRow(staleCandidate);
  await expect(staleRow).toBeVisible();
  await staleRow.getByTestId('match-audition-candidate').click();
  await expect(inspector.getByTestId('match-ab-controls')).toBeVisible({ timeout: 20_000 });
  await fixture.request(`${c.base}/outputs/${planA}/clips${c.q}`, {
    type: 'set_narration_gain', gainDb: -3,
    expectedEditRevision: staleBase.editRevision, expectedOutputVersionId: staleBase.outputVersionId,
  }, 'POST');
  const external = await viewA();
  assert.equal(external.narration.gainDb, -3, 'external edit advanced the arrangement');
  assert(external.editRevision > staleBase.editRevision);
  const adoptButton = inspector.getByTestId('match-ab-adopt');
  if (await adoptButton.isVisible().catch(() => false) && await adoptButton.isEnabled().catch(() => false)) {
    await adoptButton.click().catch(() => undefined);
  }
  await expect(inspector.getByTestId('match-notice')).toContainText(/采用失败|预演已停止|成片已变化|重新打开/, { timeout: 20_000 });
  const afterStale = await viewA();
  assert.equal(afterStale.clips.find(clip => clip.clipId === choice.clip.clipId).assetId,
    choice.candidate.assetId, 'stale suggestion does not overwrite the target clip');
  assert.notEqual(afterStale.clips.find(clip => clip.clipId === choice.clip.clipId).assetId,
    staleCandidate.assetId, 'stale alternate not applied');
  assert.equal(afterStale.narration.gainDb, -3, 'newer external revision preserved');
  assert(afterStale.editRevision >= external.editRevision);
  // 刷新后读到的是外部新修订（-3dB 与已采用画面），旧建议不残留。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  const refreshed = await viewA();
  assert.equal(refreshed.narration.gainDb, -3);
  assert.equal(refreshed.clips.find(clip => clip.clipId === choice.clip.clipId).assetId, choice.candidate.assetId);
  await expect(inspector.getByTestId('match-notice')).toHaveCount(0);
  check('R07 stale suggestion rejected: a newer revision stops/rejects the old audition without overwriting it; refresh reads the newer edit', {
    externalEditRevision: external.editRevision, finalEditRevision: afterStale.editRevision,
    notice: await inspector.getByTestId('match-notice').textContent().catch(() => null),
  });

  // ============================ R10 后台制作进度更新期间继续编辑 ============================
  // 此时第二条成片因自己的 TTS 句失败待重试；经真实任务重试接口重新排队，并在隔离夹具中挂起这次 TTS，
  // 让另一条制作进度确实在后台运行（进度面板/工作区轮询持续更新）。
  const retryBefore = await workspace();
  const failedItem = retryBefore.formulaGeneration?.items?.find(item => item.planId === planB);
  assert.equal(failedItem?.status, 'needs_attention', JSON.stringify(failedItem));
  assert(failedItem.retryTaskId, 'failed film B exposes a retry task');
  fixture.controls.failTtsMatch = null;
  fixture.controls.holdTtsMatch = '擦得亮';
  const retryResponse = await fixture.request(
    `/api/live-mixcut/tasks/${encodeURIComponent(failedItem.retryTaskId)}/retry?projectId=${encodeURIComponent(c.project.id)}`,
    {}, 'POST');
  assert.equal(retryResponse.status, 'queued');
  const retryHeld = await poll(async () => {
    const current = await workspace();
    const item = current.formulaGeneration?.items?.find(entry => entry.planId === planB);
    return item?.status === 'running' && fixture.controls.pendingTts.length >= 1 ? { current, item } : null;
  }, 'film B retry TTS runs in background and is held', 30_000);
  assert.equal(retryHeld.current.cards.find(card => card.planId === planA).approvable, true);
  // 重新载入审片页取得后台重试进度；workspace 每 3 秒轮询直至该后台任务结束。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await filmRows.first().click();
  await expect(inspector).toContainText('成片 01', { timeout: 15_000 });
  await filmRows.nth(0).locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  const cue = filmRows.nth(0).locator('[data-subtitle-cue-id]').first();
  await expect(cue).toHaveAttribute('data-selected', 'true');
  const textarea = inspector.locator('textarea').first();
  await expect(textarea).toBeVisible();
  // 等字体/首屏布局稳定后再记录滚动基线，避免浏览器首屏字体回流造成的假位移。
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForTimeout(700);
  const draftText = '后台进度更新期间继续手改也不丢焦点与选区。';
  const finalText = `${draftText}（继续写完）`;
  await textarea.click();
  await textarea.fill(draftText);
  const scroll = inspector.locator('[class*="inspectorScroll"]').first();
  await scroll.evaluate(element => { element.scrollTop = Math.min(80, Math.max(0, element.scrollHeight - element.clientHeight)); });
  await page.waitForTimeout(250);
  const scrollBefore = await scroll.evaluate(element => element.scrollTop);
  const revisionBeforeSave = (await viewA()).editRevision;
  const pollsBefore = workspacePolls.length;
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  await poll(() => workspacePolls.length >= pollsBefore + 2, 'at least two background workspace polls while editing', 20_000);
  const backgroundDuringEdit = await workspace();
  assert.equal(backgroundDuringEdit.formulaGeneration?.items?.find(item => item.planId === planB)?.status, 'running',
    'other film production retry is really running during the edit');
  assert(fixture.controls.pendingTts.length >= 1, 'background retry TTS is still in flight during the polls');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'focus stays in subtitle draft');
  assert.equal(await textarea.inputValue(), draftText, 'unsaved draft survives background workspace polls');
  assert.equal(await scroll.evaluate(element => element.scrollTop), scrollBefore, 'inspector scroll position preserved');
  await expect(cue).toHaveAttribute('data-selected', 'true');
  const beforeBlur = await viewA();
  assert.equal(beforeBlur.editRevision, revisionBeforeSave, 'no revision change before blur/save');
  assert.equal(beforeBlur.subtitleCues.some(item => item.text === draftText), false, 'draft not saved yet');
  // 在轮询之后继续输入，再失焦保存。
  await textarea.pressSequentially('（继续写完）');
  await expect(textarea).toHaveValue(finalText);
  await textarea.press('Tab');
  const savedAfterPolls = await poll(async () => {
    const current = await viewA();
    return current.subtitleCues.some(item => item.text === finalText) ? current : null;
  }, 'continued subtitle draft saved after background polls', 30_000);
  assert.equal(savedAfterPolls.editRevision, revisionBeforeSave + 1, 'exactly one conflict-free save');
  assert.deepEqual(savedAfterPolls.audioPlan, beforeBlur.audioPlan, 'subtitle text save keeps audio plan');
  assert.deepEqual(savedAfterPolls.narration, beforeBlur.narration, 'subtitle text save keeps narration');
  assert.equal(savedAfterPolls.clips.find(clip => clip.clipId === choice.clip.clipId).assetId,
    choice.candidate.assetId, 'previous adopted clip remains');
  assert.deepEqual(dialogs, [], 'no conflict dialog during background-poll editing');
  report.r10 = { workspacePolls: workspacePolls.length, scrollBefore, draftText, finalText,
    editRevisionBeforeSave: revisionBeforeSave, editRevisionSaved: savedAfterPolls.editRevision,
    backgroundItem: backgroundDuringEdit.formulaGeneration?.items?.find(item => item.planId === planB),
    pendingTts: fixture.controls.pendingTts.length };
  await page.screenshot({ path: path.join(evidence, '03-r10-edited-during-background-progress.png'), fullPage: true });
  check('R10 background progress: while film B real TTS retry is running and workspace polls twice, subtitle draft keeps focus/scroll/selection, continues typing and saves once without conflict or overwrite', report.r10);

  // 释放后台挂起的 TTS 重试：第二条完成并可进入同一批编辑器。
  fixture.controls.holdTtsMatch = null;
  fixture.controls.release();
  const bothReady = await poll(async () => {
    const current = await workspace();
    if (!current.formulaGeneration?.finished) return null;
    const cards = current.cards.filter(card => card.approvable);
    return cards.length === 2 ? current : null;
  }, 'released film B retry completes; both films ready', 180_000);
  report.released = { bothReady: bothReady.cards.map(card => card.planId), pendingTts: fixture.controls.pendingTts.length };
  check('R10 release: held film B TTS retry completes after release; both films are ready in the same batch', { planB });

  // ============================ R12 审核通过 + 缺产品名/原片离线阻塞 + 多选正式导出 ============================
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await expect(filmRows).toHaveCount(2);
  const cardsWithSeq = (await workspace()).cards;
  const seqA = cardsWithSeq.find(card => card.planId === planA).seq;
  const seqB = cardsWithSeq.find(card => card.planId === planB).seq;
  const rowFor = planId => filmRows.nth((cardsWithSeq.find(card => card.planId === planId).seq - 1));
  const approve = async planId => {
    await rowFor(planId).click();
    await expect(preview.getByRole('button', { name: '确认这条', exact: true })).toBeEnabled({ timeout: 30_000 });
    await preview.getByRole('button', { name: '确认这条', exact: true }).click();
    await poll(async () => (await workspace()).cards.find(card => card.planId === planId)?.approved,
      `film ${planId} approved`, 30_000);
  };
  await approve(planA);
  await approve(planB);
  const approvedWorkspace = await workspace();
  assert(approvedWorkspace.cards.every(card => card.exportEligible), 'both approved films exportEligible');
  const dialogsBeforeExport = dialogs.length;
  report.approved = { seqA, seqB, dialogsBeforeExport };

  // 缺产品名：在隔离库造空产品名旧数据，刷新真实导出页 → 按钮禁用 + 明确提示（不发起导出）。
  const originalProject = await fixture.request(`/api/live-mixcut/projects/${c.project.id}`, undefined, 'GET');
  const originalProductName = originalProject.project?.productName ?? originalProject.productName ?? 'T12REM';
  const updateProductName = value => {
    const db = new Database(dbPath());
    try {
      db.pragma('busy_timeout = 5000');
      db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run(value, c.project.id);
    } finally { db.close(); }
  };
  updateProductName('');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await expect(page.getByText('还差一步：本项目还没有产品名。')).toBeVisible({ timeout: 20_000 });
  const missingNameButton = page.getByRole('button', { name: '请先填写产品名', exact: true });
  await expect(missingNameButton).toBeVisible();
  await expect(missingNameButton).toBeDisabled();
  await page.screenshot({ path: path.join(evidence, '04-r12-missing-product-name-blocked.png'), fullPage: true });
  report.missingProductName = { productNameInDb: '', buttonDisabled: true, alert: '还差一步：本项目还没有产品名。' };
  check('R12 missing product name (isolated legacy row): export step disables formal export and shows explicit fix-product-name alert');
  updateProductName(originalProductName);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true })).toBeVisible({ timeout: 20_000 });

  // 原片离线阻塞：临时移走第二条成片使用的受管原片 → 选中它正式导出应被预检拒绝且不产生产物。
  const arrangementB = await viewB();
  const usedB = [...new Set([...arrangementB.clips.map(clip => clip.assetId), arrangementB.cover?.assetId].filter(Boolean))];
  const lookupDb = new Database(dbPath(), { readonly: true });
  let offlineSource = null;
  try {
    for (const assetId of usedB) {
      const rows = lookupDb.prepare('SELECT assetId, locationJson FROM live_mixcut_asset_sources WHERE assetId=?').all(assetId);
      for (const row of rows) {
        const location = JSON.parse(row.locationJson);
        const absolute = location.absolutePath ?? (location.relativePath ? path.join(fixture.root, location.relativePath) : null);
        if (absolute && fs.existsSync(absolute)) { offlineSource = { assetId, location, absolute }; break; }
      }
      if (offlineSource) break;
    }
  } finally { lookupDb.close(); }
  assert(offlineSource, `managed original source found for plan B: ${JSON.stringify(usedB)}`);
  const offlineBackup = `${offlineSource.absolute}.t12-offline`;
  fs.renameSync(offlineSource.absolute, offlineBackup);
  let exportDirBefore = null;
  try {
    await page.getByRole('checkbox', { name: `选择成片 ${seqB}`, exact: true }).check();
    await expect(page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true })).not.toBeChecked();
    await expect(page.getByRole('button', { name: '正式导出选中项（1）', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
    await expect(page.getByText('找不到原始素材文件').first()).toBeVisible({ timeout: 30_000 });
    const afterOffline = await workspace();
    const cardB = afterOffline.cards.find(card => card.planId === planB);
    assert.equal(cardB.exportStatus, 'not_exported', 'offline source prevents formal export');
    assert.equal(cardB.currentFormalArtifact, null, 'no formal artifact published for offline source');
    const exportsRoot = path.join(fixture.root, 'storage', 'live-mixcut', 'exports');
    if (fs.existsSync(exportsRoot)) {
      exportDirBefore = fs.readdirSync(exportsRoot);
      assert.equal(exportDirBefore.length, 0, 'no output directory created by blocked offline export');
    }
    report.offline = { assetId: offlineSource.assetId, offlineMessage: '找不到原始素材文件',
      exportStatus: cardB.exportStatus, exportsRootEntries: exportDirBefore ?? [] };
    await page.screenshot({ path: path.join(evidence, '05-r12-offline-original-blocked.png'), fullPage: true });
    check('R12 original source offline: formal export is rejected by preflight (visible \"找不到原始素材文件\"), no artifact/folder is produced', report.offline);
  } finally {
    if (fs.existsSync(offlineBackup)) fs.renameSync(offlineBackup, offlineSource.absolute);
  }
  assert(fs.existsSync(offlineSource.absolute), 'original source restored');

  // 恢复原片后：真实勾选 2 条 → 正式导出 → 两条都走真实原片渲染。
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true }).check();
  await page.getByRole('checkbox', { name: `选择成片 ${seqB}`, exact: true }).check();
  const multiExportButton = page.getByRole('button', { name: '正式导出选中项（2）', exact: true });
  await expect(multiExportButton).toBeEnabled();
  const exportStart = Date.now();
  await multiExportButton.click();
  const exportedCards = await poll(async () => {
    const current = await workspace();
    const cards = current.cards.filter(card => card.planId === planA || card.planId === planB);
    if (cards.some(card => card.fullRenderTask?.status === 'failed')) throw new Error(JSON.stringify(cards));
    return cards.length === 2 && cards.every(card => card.exportStatus === 'exported' && card.currentFormalArtifact && !card.formalOutdated)
      ? cards : null;
  }, 'two selected films formally exported with real renders', 10 * 60_000);
  report.timings.multiFormalExportMs = Date.now() - exportStart;
  const artifactA = exportedCards.find(card => card.planId === planA).currentFormalArtifact;
  const artifactB = exportedCards.find(card => card.planId === planB).currentFormalArtifact;
  const videoA = path.join(fixture.root, 'storage', artifactA.video.relativePath);
  const videoB = path.join(fixture.root, 'storage', artifactB.video.relativePath);
  const coverA = path.join(fixture.root, 'storage', artifactA.cover.relativePath);
  const coverB = path.join(fixture.root, 'storage', artifactB.cover.relativePath);
  const exportDir = path.dirname(videoA);
  assert.equal(path.dirname(videoB), exportDir, 'both selected films export into the same export folder');
  for (const [label, artifact, videoFile, coverFile] of [['A', artifactA, videoA, coverA], ['B', artifactB, videoB, coverB]]) {
    assert(fs.existsSync(videoFile), `${label} formal video exists`);
    assert(fs.existsSync(coverFile), `${label} paired cover exists`);
    assert.equal(fingerprint(fs.readFileSync(videoFile)), artifact.video.checksum, `${label} video checksum matches file`);
    assert.equal(fingerprint(fs.readFileSync(coverFile)), artifact.cover.checksum, `${label} cover checksum matches file`);
    assert.equal(artifact.cover.relativePath.replace(/\\/g, '/'), artifact.video.relativePath.replace(/\.mp4$/, '-封面.jpg').replace(/\\/g, '/'), `${label} cover path pairs with video`);
  }
  const nameA = path.basename(videoA);
  const nameB = path.basename(videoB);
  assert.notEqual(nameA, nameB, 'multi-select output names are distinct');
  for (const name of [nameA, nameB]) {
    assert(/^T12REM-.*脚本\d+-第01份-无包装\.mp4$/.test(name), `formal name carries product model/script/copy/packaging: ${name}`);
  }
  assert.notEqual(artifactA.video.checksum, artifactB.video.checksum, 'two films rendered distinct media');
  const probeOne = (videoFile, arrangement) => {
    const probe = spawnSync(ffprobe.path, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', videoFile],
      { encoding: 'utf8', timeout: 90_000 });
    assert.equal(probe.status, 0, probe.stderr);
    const streams = JSON.parse(probe.stdout).streams;
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    assert.equal(video.width, 1080); assert.equal(video.height, 1440); assert.equal(video.r_frame_rate, '25/1');
    assert.equal(Number(video.nb_read_frames), 20 + Math.round(arrangement.visualDurationUs * 25 / 1_000_000));
    assert.equal(audio.sample_rate, '48000');
    return { frames: Number(video.nb_read_frames), width: video.width, height: video.height, fps: video.r_frame_rate, sampleRate: audio.sample_rate };
  };
  const probeA = probeOne(videoA, await viewA());
  const probeB = probeOne(videoB, await viewB());
  const manifest = fs.readFileSync(path.join(exportDir, '清单.csv'), 'utf8');
  for (const [name, artifact] of [[nameA, artifactA], [nameB, artifactB]]) {
    const coverName = path.basename(artifact.cover.relativePath);
    assert(manifest.includes(name), `manifest lists ${name}`);
    assert(manifest.includes(coverName), `manifest lists ${coverName}`);
    assert(manifest.includes(artifact.video.checksum), `manifest records checksum for ${name}`);
  }
  fs.copyFileSync(path.join(exportDir, '清单.csv'), path.join(evidence, 'multi-manifest.csv'));
  // 成品文件夹 UI 与下载链接（浏览器模式说明不打开本地文件夹，线上可下载）。
  const folderRelative = `storage/${path.dirname(artifactA.video.relativePath).replace(/\\/g, '/')}`;
  await expect(page.getByText('已导出到成品文件夹')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(folderRelative, { exact: false }).first()).toBeVisible();
  await expect(page.getByText('浏览器里打不开本地文件夹', { exact: false })).toBeVisible();
  const videoLinks = page.getByRole('link', { name: '下载当前正式版视频', exact: true });
  const coverLinks = page.getByRole('link', { name: '下载当前正式版封面', exact: true });
  await expect(videoLinks).toHaveCount(2);
  await expect(coverLinks).toHaveCount(2);
  const downloadedVideoChecksums = new Set();
  for (let index = 0; index < 2; index += 1) {
    const href = await videoLinks.nth(index).getAttribute('href');
    assert(href && href.includes('download=1'), `video download link ${href}`);
    const response = await fetch(new URL(href, fixture.origin));
    assert(response.ok, `video download HTTP ${response.status}`);
    downloadedVideoChecksums.add(fingerprint(Buffer.from(await response.arrayBuffer())));
  }
  assert.deepEqual(downloadedVideoChecksums, new Set([artifactA.video.checksum, artifactB.video.checksum]), 'UI download links return both formal videos byte-exact');
  const downloadedCoverChecksums = new Set();
  for (let index = 0; index < 2; index += 1) {
    const href = await coverLinks.nth(index).getAttribute('href');
    assert(href && href.includes('download=1'), `cover download link ${href}`);
    const response = await fetch(new URL(href, fixture.origin));
    assert(response.ok, `cover download HTTP ${response.status}`);
    downloadedCoverChecksums.add(fingerprint(Buffer.from(await response.arrayBuffer())));
  }
  assert.deepEqual(downloadedCoverChecksums, new Set([artifactA.cover.checksum, artifactB.cover.checksum]), 'UI cover download links return both covers byte-exact');
  await page.screenshot({ path: path.join(evidence, '06-r12-multi-select-formal-export.png'), fullPage: true });
  report.multiExport = { exportDir: path.relative(fixture.root, exportDir).replace(/\\/g, '/'), folderRelative,
    planA: { name: nameA, checksum: artifactA.video.checksum, cover: path.basename(coverA), probe: probeA },
    planB: { name: nameB, checksum: artifactB.video.checksum, cover: path.basename(coverB), probe: probeB },
    manifestLines: manifest.split(/\r?\n/).length };
  check('R12 multi-select >1 formal export: both films rendered from originals and published in one UI action with paired covers, manifest, naming, folder UI, downloads and ffprobe-playable output', report.multiExport);

  // 返修其中一条 → 重新审核 → 只重导这条：旧正式版归档，另一条不受影响，清单只列两条当前正式版。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(timeline).toBeVisible({ timeout: 30_000 });
  await rowFor(planA).click();
  await rowFor(planA).locator('[data-subtitle-cue-id]').first().click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  const repairText = '方案C多选导出后返修字幕。';
  await inspector.locator('textarea').first().fill(repairText);
  await inspector.locator('textarea').first().press('Tab');
  await poll(async () => (await viewA()).subtitleCues.some(item => item.text === repairText), 'film A repair saved', 30_000);
  const outdated = (await workspace()).cards.find(card => card.planId === planA);
  assert.equal(outdated.formalOutdated, true, 'repaired film marks formal outdated');
  assert.equal(outdated.approved, false, 'repair requires re-approval');
  assert.equal(outdated.currentFormalArtifact.video.checksum, artifactA.video.checksum, 'old formal version still available');
  await approve(planA);
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole('checkbox', { name: `选择成片 ${seqA}`, exact: true }).check();
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const repairedCards = await poll(async () => {
    const current = await workspace();
    const cards = current.cards.filter(card => card.planId === planA || card.planId === planB);
    if (cards.some(card => card.fullRenderTask?.status === 'failed')) throw new Error(JSON.stringify(cards));
    const cardA = cards.find(card => card.planId === planA);
    const cardB = cards.find(card => card.planId === planB);
    return cardA?.exportStatus === 'exported' && cardA.formalOutdated === false
      && cardA.currentFormalArtifact?.video.checksum !== artifactA.video.checksum
      && cardB?.currentFormalArtifact?.video.checksum === artifactB.video.checksum ? cards : null;
  }, 'repaired film A re-exported as new formal version while film B artifact unchanged', 10 * 60_000);
  const repairedA = repairedCards.find(card => card.planId === planA).currentFormalArtifact;
  const videoA2 = path.join(fixture.root, 'storage', repairedA.video.relativePath);
  assert.equal(path.dirname(videoA2), exportDir, 'repaired version stays in the same export folder');
  assert.notEqual(path.basename(videoA2), nameA);
  assert.equal(fingerprint(fs.readFileSync(videoA2)), repairedA.video.checksum);
  const probeA2 = probeOne(videoA2, await viewA());
  // 归档目录与「成片」同级（导出根下的 旧版/，见 export-paths / scheme-c-delivery）。
  const archiveDir = path.join(path.dirname(exportDir), '旧版');
  const archiveNames = fs.readdirSync(archiveDir).sort();
  assert.deepEqual(archiveNames, [path.basename(coverA), nameA].sort(), 'prior formal pair archived in 旧版');
  assert.equal(fingerprint(fs.readFileSync(path.join(archiveDir, nameA))), artifactA.video.checksum, 'archived prior video bytes preserved');
  assert.equal(fingerprint(fs.readFileSync(path.join(archiveDir, path.basename(coverA)))), artifactA.cover.checksum, 'archived prior cover bytes preserved');
  assert(fs.existsSync(videoB) && fingerprint(fs.readFileSync(videoB)) === artifactB.video.checksum, 'other film B output untouched');
  const manifest2 = fs.readFileSync(path.join(exportDir, '清单.csv'), 'utf8');
  assert(manifest2.includes(path.basename(videoA2)) && manifest2.includes(repairedA.video.checksum), 'manifest advances film A to v2');
  assert(manifest2.includes(nameB) && manifest2.includes(artifactB.video.checksum), 'manifest keeps film B current artifact');
  assert.equal(manifest2.includes(nameA), false, 'manifest drops replaced film A v1 name');
  fs.copyFileSync(path.join(exportDir, '清单.csv'), path.join(evidence, 'multi-manifest-after-repair.csv'));
  await page.screenshot({ path: path.join(evidence, '07-r12-v2-archive-other-film-kept.png'), fullPage: true });
  report.repairExport = { previousName: nameA, newName: path.basename(videoA2), newChecksum: repairedA.video.checksum,
    probe: probeA2, archived: archiveNames, otherFilmName: nameB, otherFilmChecksum: artifactB.video.checksum };
  check('R12 repair one of multi-exported films: old pair archived under 旧版 and preserved byte-exact, new formal version replaces it in manifest, other film artifact untouched', report.repairExport);

  report.calls = fixture.calls.map(call => ({ kind: call.kind, model: call.model }));
  report.callCounts = Object.fromEntries([...new Set(fixture.calls.map(call => call.kind))]
    .map(kind => [kind, fixture.calls.filter(call => call.kind === kind).length]));
  report.dialogs = dialogs;
  report.pageErrors = pageErrors;
  report.fixtureErrors = fixture.errors;
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  assert(dialogs.every(dialog => dialog.type === 'confirm' && dialog.accepted),
    `only accepted native confirm dialogs are allowed (approval warnings): ${JSON.stringify(dialogs)}`);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS t12 remaining (R07/R10/R12): ${evidence}`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n--- report ---\n${JSON.stringify(report, null, 2)}\n--- body ---\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await fixture.close().catch(() => {});
}
