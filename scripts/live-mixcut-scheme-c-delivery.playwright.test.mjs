// 工单 12 核心缺口：方案 C 单条「按选题写稿 → 点击生成（确认六列脚本、逐句配镜）→ 真实制作 →
// 原完整四区检查成片编辑/通过 → 正式原片渲染导出 → 返修再通过 → 新版导出与旧版归档」一条业务链路。
// 隔离数据根 + 合成 4 条画面素材（真实 FFmpeg/SQLite/渲染器）+ 回环假模型固定响应；
// 详情页卖点/模板/人群策划为合成夹具种子（其提取/对照/建议分别由 02–09 既有套件覆盖）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { spawnSync } from 'node:child_process';
import ffprobe from '@ffprobe-installer/ffprobe';
import { chromium, expect } from '@playwright/test';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

register('./typescript-extension-loader.mjs', import.meta.url);
const evidence = path.resolve(process.env.SCHEME_C_DELIVERY_EVIDENCE
  || 'docs/verification/selling-point-summary-c/after-t12/scheme-c-delivery');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence });
process.env.LIVE_MIXCUT_DATA_ROOT = fixture.root;
process.env.CREATIVE_STUDIO_DATA_ROOT = fixture.root;

let browser, page;
const pageErrors = [];
const timings = {};
const report = { checks: [], timing: timings };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
const fingerprint = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

try {
  await fixture.start();
  // 1) 真实项目/模型配置/4 条合成画面素材登记与分析（真实 HTTP、SQLite、FFmpeg 与视觉假模型）。
  const prepareStart = Date.now();
  const { project } = await fixture.request('/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'SCHEME12', editorName: '技术验收' });
  const base = `/api/live-mixcut/batches/${encodeURIComponent(project.batchId)}`;
  const q = `?projectId=${encodeURIComponent(project.id)}`;
  const provider = await fixture.request('/api/providers/script', {
    name: '方案C交付验收模型', type: 'openai-compatible', apiStyle: 'openai-compatible',
    baseUrl: fixture.fixtureOrigin, apiKey: '{{SECRET_2c4f9a1b}}', model: 'fixture-model', maxTokens: 16384,
    supportsVision: true, enabled: true, executionScope: 'external' });
  await fixture.request('/api/providers/tts/vapi-qwen3-tts', {
    baseUrl: fixture.fixtureOrigin, apiKey: '{{SECRET_7d1e3b5a}}', enabled: true, costPerThousandCharacters: 0 }, 'PUT');
  await fixture.request('/api/providers/asr', {
    baseUrl: `${fixture.fixtureOrigin}/asr`, apiKey: '{{SECRET_7d1e3b5a}}', resourceId: 'volc.seedasr.auc',
    model: 'bigmodel', enabled: true }, 'PUT');
  const assetFiles = [];
  const colors = ['0x8a2b2b', '0x2b8a2b', '0x2b2b8a', '0x8a8a2b'];
  for (let index = 1; index <= 4; index += 1) {
    const file = path.join(fixture.inputsDir, `G${index}_展示.mp4`);
    mediaCommand(['-f', 'lavfi', '-i', `color=${colors[index - 1]}:s=360x480:r=24:d=6`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
    assetFiles.push(file);
  }
  const form = new FormData();
  for (const file of assetFiles) form.append('files', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file));
  const upload = await fetch(`${fixture.origin}/api/live-mixcut/assets/import?projectId=${encodeURIComponent(project.id)}&formulaBatchId=${encodeURIComponent(project.batchId)}`, { method: 'POST', body: form });
  const receipt = await upload.json();
  assert(upload.ok && receipt.assetIds.length === 4 && !receipt.errors.length, JSON.stringify(receipt));
  let notes = await fixture.request(`${base}/formula/material-notes${q}`);
  notes = await fixture.request(`${base}/formula/material-notes${q}`, { expectedRevision: notes.revision, visionProviderId: provider.id });
  assert.equal(notes.run.state, 'completed', JSON.stringify(notes.run));
  assert.deepEqual(notes.items.map(item => item.logicalCode).sort(), ['G1', 'G2', 'G3', 'G4']);
  timings.prepareMaterialsMs = Date.now() - prepareStart;

  // 2) 合成种子：卖点库/模板/单条人群选题策划（本段前置提取/对照/建议由 02–09 套件实测）。
  await fixture.stop();
  const { getDb, closeDb } = await import('../lib/db.ts');
  const { defaultViralTopicPlanSettings, VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE } = await import('../lib/live-mixcut/viral/topic-plan.ts');
  const { readViralTopicPlanView } = await import('../lib/live-mixcut/viral/topic-plan-store.ts');
  const db = getDb();
  try {
    db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run('XQ15A 云朵床', project.id);
    const now = new Date().toISOString();
    const libId = 'lib-scheme12';
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,1,'fp-scheme12','{}','ready',?,?)`)
      .run(libId, project.id, JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1,
        productName: 'XQ15A 云朵床', category: '家具', subCategory: '床', brand: '测试' }] }), now);
    const facts = [
      { id: 'sf1', title: '床头置物', factText: '床头置物板可放绘本', detail: '床头置物板可放绘本',
        limits: [{ kind: 'model', text: '仅适用云朵款' }], checked: 1 },
      { id: 'sf2', title: '胡桃楸木', factText: '床架采用胡桃楸木', detail: '床架采用胡桃楸木', limits: [], checked: 0 },
      { id: 'sf3', title: '承重', factText: '承重 500 斤', detail: '承重 500 斤', limits: [], checked: 0 },
    ];
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    facts.forEach((fact, index) => insertPoint.run(fact.id, libId, index, fact.title, fact.factText, fact.detail,
      `详情页原文：${fact.factText}`, JSON.stringify(fact.limits), fact.checked, now));
    db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
      (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES ('tpl-lib-scheme12',1,'模板.xlsx','tpl-fp-scheme12','{}',?)`).run(now);
    db.prepare(`INSERT INTO live_mixcut_viral_template_entries
      (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,structureText,structureSummary,status,disabled,createdAt)
      VALUES ('tpl-scheme12','tpl-lib-scheme12',1,'tpl-src-scheme12','J1','床','床头置物','床边收纳开场','床头放书的日常开场',
        '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。','钩子>痛点>卖点>逼单','先问再答','usable',0,?)`).run(now);
    const baseView = readViralTopicPlanView(db, project.id, project.batchId);
    const templateRow = db.prepare("SELECT * FROM live_mixcut_viral_template_entries WHERE id='tpl-scheme12'").get();
    const template = {
      entryId: 'tpl-scheme12', scriptCode: templateRow.scriptCode, category: templateRow.category, subCategory: templateRow.subCategory,
      name: templateRow.name, title: templateRow.title, refText: templateRow.refText, structureText: templateRow.structureText,
      structureSummary: templateRow.structureSummary, contentFingerprint: 'tpl-fp-tpl-scheme12', platform: '淘宝信息流',
    };
    const factBasis = {
      factId: 'sf1', title: '床头置物', factText: '床头置物板可放绘本', evidenceQuote: '详情页原文：床头置物板可放绘本',
      detail: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }], applicableModels: ['仅适用云朵款'],
      libraryId: libId, libraryRevision: 1, evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_sf1' }], pageIndexes: [0],
      riskLevel: 'low', evidenceGate: 'passed', source: 'detail', checked: true,
    };
    const aud = { id: 'aud-scheme12-1', name: '亲子共读家庭', scene: '孩子刚睡着，家长手里还拿着绘本',
      painPoint: '起身去书桌收书怕惊动孩子', buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？',
      angle: '从合上书到放回床头的动作切入' };
    const audienceRecord = {
      id: aud.id, name: aud.name, source: 'ai', scene: aud.scene, painPoint: aud.painPoint, buyerQuestion: aud.buyerQuestion,
      angle: aud.angle, primaryPointId: 'sf1', reasoning: '依据已勾选事实与实拍动作推测', uncertainties: [],
      supportingFactIds: ['sf1'], isHypothesis: true, hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, createdAt: now, updatedAt: now,
    };
    const plan = {
      id: 'tp_scheme12_1', createdAt: now, updatedAt: now, source: 'ai', editedByOperator: false, locked: false,
      platform: '淘宝信息流', template, voiceMode: 'narration',
      audience: { id: aud.id, name: aud.name, origin: 'ai', source: 'ai_auto', isHypothesis: true,
        hypothesisNote: VIRAL_TOPIC_AUDIENCE_HYPOTHESIS_NOTE, scene: aud.scene, painPoint: aud.painPoint,
        buyerQuestion: aud.buyerQuestion, angle: aud.angle, reasoning: '依据已勾选事实与实拍动作推测',
        uncertainties: [], profileUpdatedAt: now },
      scene: aud.scene, painPoint: aud.painPoint, buyerQuestion: aud.buyerQuestion, angle: aud.angle,
      primaryPointId: 'sf1', auxiliaryPointIds: [], selectedFactIds: ['sf1'], selectedFacts: [factBasis],
      howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
      footage: [], candidates: [], evidenceStatus: 'text_only', uncertainties: ['没有已验证的实拍演示，仅按文字依据说明'],
      boundary: { canClaimDemo: false, needsShoot: true, textOnlyNote: '本稿只有文字依据，没有已验证实拍演示', note: '只按文字依据说明' },
      snapshots: {
        libraryId: baseView.inputs.libraryId, libraryRevision: baseView.inputs.libraryRevision,
        summaryFingerprint: baseView.inputs.summaryFingerprint, requirementsFingerprint: baseView.inputs.requirementsFingerprint,
        materialRevision: baseView.inputs.materialRevision, materialScopeFingerprint: baseView.inputs.materialScopeFingerprint,
        inputFingerprint: baseView.inputs.inputFingerprint,
      },
      generation: null,
    };
    const settings = { ...defaultViralTopicPlanSettings(),
      platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 }, copies: 1, voiceMode: 'narration' };
    const document = { version: 'viral-topic-plan-document/1', createdAt: now, updatedAt: now, settings,
      audiences: [audienceRecord], plans: [plan], suggestionRun: null, suggestionCache: [] };
    db.prepare(`INSERT INTO live_mixcut_viral_topic_plans (projectId,batchId,revision,documentJson,createdAt,updatedAt)
      VALUES (?,?,1,?,?,?)`).run(project.id, project.batchId, JSON.stringify(document), now, now);
    const seededView = readViralTopicPlanView(db, project.id, project.batchId);
    assert.equal(seededView.plans.length, 1);
    assert.equal(seededView.plans[0].stale, false, JSON.stringify(seededView.plans[0].staleReasons));
  } finally {
    closeDb();
    db.close();
  }
  await fixture.start();
  report.project = { projectId: project.id, batchId: project.batchId, providerId: provider.id };

  // 3) 真实页面：AI 写脚本 → 审脚本表 → 去生成设置（保存生成设置）→ 生成。
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  const taskUrl = `${fixture.origin}/live-mixcut/${project.id}`;
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  const planning = page.getByTestId('topic-planning-panel');
  await expect(planning).toBeVisible({ timeout: 20_000 });
  await expect(planning.getByTestId('planning-plan-list').getByRole('listitem')).toHaveCount(1);
  await expect(planning.getByTestId('planning-write-hint')).toContainText('1 条已就绪计划');
  const draftCallsAtStart = fixture.calls.filter(call => call.kind === 'draft').length;
  assert.equal(draftCallsAtStart, 0, '挂载/选择模型不得自动写稿');

  const writeStart = Date.now();
  await planning.getByTestId('planning-write-script').click();
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 });
  timings.topicWriteMs = Date.now() - writeStart;
  await expect(page.getByTestId('draft-review')).toBeVisible();
  await expect(page.getByTestId('draft-fulltext')).not.toBeEmpty();
  const draftCalls = fixture.calls.filter(call => call.kind === 'draft');
  assert.equal(draftCalls.length, 1, '单条策划只调用一次首稿');
  const draftPromptText = JSON.stringify(draftCalls[0].prompt);
  assert(draftPromptText.includes('孩子刚睡着，家长手里还拿着绘本'), '真实写稿请求带入本题场景');
  assert(draftPromptText.includes('起身去书桌收书怕惊动孩子'), '真实写稿请求带入本题痛点');
  assert(draftPromptText.includes('孩子刚睡着，手里的绘本怎么就近收好？'), '真实写稿请求带入买家问题');
  assert.equal(draftPromptText.includes('承重 500 斤'), false, '未勾选事实不进入写稿请求');
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, 0, '写稿与打开审稿表不调用排序模型');

  // 审稿表只审文字；直接进入生成设置（交接）。
  assert.equal(await page.getByTestId('draft-review').locator('video').count(), 0);
  await page.getByTestId('draft-to-settings').click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条脚本');
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, 0, '进入生成设置本身不调用排序模型');
  await page.screenshot({ path: path.join(evidence, '01-settings-handoff.png'), fullPage: true });

  // 草稿设置单独保存，不能提前消耗模型或把审稿锁死。
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  const beforeGenerate = await fixture.request(`${base}/formula/settings${q}`);
  assert.equal(beforeGenerate.scriptsSessionId, null);
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, 0, '仅保存不配镜');
  await page.getByRole('button', { name: '重新读取设置', exact: true }).click();
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible();

  // 声音方式共享为统一配音；在真实设置面板选择配音供应商并去掉包装。
  const narrationRadio = page.getByRole('radio', { name: '统一配音', exact: true });
  if (!(await narrationRadio.isChecked())) await narrationRadio.check();
  await page.getByLabel('公式配音供应商', { exact: true }).selectOption('vapi-qwen3-tts');
  await expect(page.getByLabel('公式配音音色', { exact: true })).toHaveValue('Cherry');
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条脚本');
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled({ timeout: 30_000 });
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, 0, '调整设置不调用排序模型');

  const generationStart = Date.now();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 30_000 });
  await poll(async () => {
    const view = await fixture.request(`${base}/formula/settings${q}`);
    return view.saved && view.saved.settings.selections.length === 1;
  }, 'saved formula settings after viral draft handoff', 30_000);
  assert.equal(fixture.calls.filter(call => call.kind === 'ranking').length, 1, '点击生成后只排序配镜一次');
  const review = await fixture.request(`/api/live-mixcut/viral/review?projectId=${encodeURIComponent(project.id)}&batchId=${encodeURIComponent(project.batchId)}`);
  assert.equal(review.state, 'confirmed', JSON.stringify(review));
  assert(review.films.some(film => film.status === 'planned'), '方案 C 单条成片已规划');

  const workspace = () => fixture.request(`${base}/workspace${q}`);
  const arrangementUrl = planId => `${base}/outputs/${planId}/arrangement${q}`;
  const ready = await poll(async () => {
    const current = await workspace();
    if (current.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(current.formulaGeneration));
    return current.formulaGeneration?.ready === 1 && current.formulaGeneration.finished ? current : null;
  }, 'scheme C current production ready', 180_000);
  timings.generationMs = Date.now() - generationStart;
  const card = ready.cards[0];
  const planId = card.planId;
  const arrangement = await fixture.request(arrangementUrl(planId));
  report.generation = { planId, seq: card.seq, clips: arrangement.clips.length, subtitleCues: arrangement.subtitleCues.length,
    visualDurationUs: arrangement.visualDurationUs };
  check('scheme C write → settings handoff → real generation ready', { planId });

  // 4) 原完整四区检查成片：真实播放、字幕改字、配音音量保存、通过。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  const timeline = page.locator('section[aria-label="统一时间轴"]');
  const inspector = page.locator('aside[aria-label="成片属性"]');
  const pool = page.locator('section[aria-label="素材池"]');
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(timeline).toBeVisible();
  await expect(inspector).toBeVisible();
  await expect(pool).toBeVisible();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(async () => Number(await preview.getByLabel('播放位置', { exact: true }).inputValue()), { timeout: 20_000 }).toBeGreaterThan(1);
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, '02-review-four-regions.png'), fullPage: true });

  const newSubtitle = '方案C审片修改后的字幕。';
  const cue = timeline.locator('[data-subtitle-cue-id]').first();
  await cue.click();
  await inspector.getByRole('button', { name: '字幕', exact: true }).click();
  await inspector.locator('textarea').first().fill(newSubtitle);
  await inspector.locator('textarea').first().press('Tab');
  await poll(async () => (await fixture.request(arrangementUrl(planId))).subtitleCues.some(item => item.text === newSubtitle),
    'subtitle edit saved through real UI', 30_000);
  await inspector.getByRole('button', { name: '配音BGM', exact: true }).click();
  const narrSlider = inspector.getByRole('slider', { name: '配音音量', exact: true });
  await narrSlider.focus();
  for (let i = 0; i < 6; i += 1) await narrSlider.press('ArrowLeft');
  await inspector.getByRole('button', { name: '应用配音音量', exact: true }).click();
  await poll(async () => (await fixture.request(arrangementUrl(planId))).narration.gainDb === -6, 'narration gain saved -6dB', 30_000);
  const edited = await fixture.request(arrangementUrl(planId));
  assert(edited.subtitleCues.some(item => item.text === newSubtitle));
  assert.equal(edited.narration.gainDb, -6);
  check('real four-region editor edits subtitle + narration gain and persists');

  // 5) 通过 → 正式导出（原片真实渲染 + 自动发布）→ 校验文件/封面/命名/清单。
  await page.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace()).cards.find(item => item.planId === planId)?.approved, 'current review approved', 30_000);
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  const seq = (await workspace()).cards.find(item => item.planId === planId).seq;
  await page.getByRole('checkbox', { name: `选择成片 ${seq}`, exact: true }).check();
  const exportStart = Date.now();
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const exported = await poll(async () => {
    const current = await workspace();
    const currentCard = current.cards.find(item => item.planId === planId);
    if (currentCard?.exportStatus === 'exported') return currentCard;
    if (currentCard?.fullRenderTask?.status === 'failed') throw new Error(JSON.stringify(currentCard.fullRenderTask));
    return null;
  }, 'real formal export published', 10 * 60_000);
  timings.formalExportMs = Date.now() - exportStart;
  await expect(page.getByTestId(`batch-export-preview-${planId}`)).toBeVisible({ timeout: 30_000 });
  const formal1 = exported.currentFormalArtifact;
  assert(formal1, 'formal artifact published');
  assert.equal(exported.formalOutdated, false);
  assert.match(path.basename(formal1.video.relativePath), /-脚本1-第01份-无包装\.mp4$/);
  assert.equal(formal1.cover.relativePath.replace(/\\/g, '/'), formal1.video.relativePath.replace(/\.mp4$/, '-封面.jpg').replace(/\\/g, '/'));
  const videoFile1 = path.join(fixture.root, 'storage', formal1.video.relativePath);
  const coverFile1 = path.join(fixture.root, 'storage', formal1.cover.relativePath);
  assert.equal(fingerprint(fs.readFileSync(videoFile1)), formal1.video.checksum, 'formal video checksum matches actual file');
  assert.equal(fingerprint(fs.readFileSync(coverFile1)), formal1.cover.checksum, 'formal cover checksum matches actual file');
  const probe = spawnSync(ffprobe.path, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', videoFile1], { encoding: 'utf8', timeout: 90_000 });
  assert.equal(probe.status, 0, probe.stderr);
  const probeStreams = JSON.parse(probe.stdout).streams;
  const probeVideo = probeStreams.find(stream => stream.codec_type === 'video');
  const probeAudio = probeStreams.find(stream => stream.codec_type === 'audio');
  assert.equal(probeVideo.width, 1080); assert.equal(probeVideo.height, 1440); assert.equal(probeVideo.r_frame_rate, '25/1');
  assert.equal(Number(probeVideo.nb_read_frames), 20 + Math.round(arrangement.visualDurationUs * 25 / 1_000_000));
  assert.equal(probeAudio.sample_rate, '48000');
  const exportDir1 = path.dirname(videoFile1);
  const csv1 = fs.readFileSync(path.join(exportDir1, '清单.csv'), 'utf8');
  assert(csv1.includes(path.basename(formal1.video.relativePath)), 'manifest lists current formal video');
  assert(csv1.includes(path.basename(formal1.cover.relativePath)), 'manifest lists paired cover');
  assert(csv1.includes(formal1.video.checksum), 'manifest records current video checksum');
  fs.copyFileSync(path.join(exportDir1, '清单.csv'), path.join(evidence, 'v1-manifest.csv'));
  fs.writeFileSync(path.join(evidence, 'v1-formal.json'), JSON.stringify({ formal: formal1, probe: probeVideo, audioSampleRate: probeAudio.sample_rate }, null, 2));
  report.v1 = { relativePath: formal1.video.relativePath, coverPath: formal1.cover.relativePath, checksum: formal1.video.checksum,
    frames: Number(probeVideo.nb_read_frames), container: path.basename(exportDir1) };
  check('UI formal export renders playable original-source video + paired cover + manifest', { folder: path.basename(exportDir1) });

  // 6) 返修：再改声音 → 标「未导出」且旧正式版仍在 → 再审核通过 → 新版导出 v2 并归档 v1。
  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await inspector.getByRole('button', { name: '配音BGM', exact: true }).click();
  const narrSlider2 = inspector.getByRole('slider', { name: '配音音量', exact: true });
  await narrSlider2.focus();
  for (let i = 0; i < 3; i += 1) await narrSlider2.press('ArrowLeft');
  await inspector.getByRole('button', { name: '应用配音音量', exact: true }).click();
  await poll(async () => (await fixture.request(arrangementUrl(planId))).narration.gainDb === -9, 'repair gain saved -9dB', 30_000);
  const afterRepair = (await workspace()).cards.find(item => item.planId === planId);
  assert.equal(afterRepair.formalOutdated, true, 'current edit marks formal outdated');
  assert.equal(afterRepair.currentFormalArtifact.video.checksum, formal1.video.checksum, 'old formal version still available before re-export');
  assert.equal(afterRepair.approved, false, 'new edit requires re-approval');
  await page.getByRole('button', { name: '确认这条', exact: true }).click();
  await poll(async () => (await workspace()).cards.find(item => item.planId === planId)?.approved, 're-approved after repair', 30_000);
  await page.getByRole('button', { name: '导出成片', exact: true }).click();
  await page.getByRole('checkbox', { name: `选择成片 ${seq}`, exact: true }).check();
  await page.getByRole('button', { name: '正式导出选中项（1）', exact: true }).click();
  const exported2 = await poll(async () => {
    const current = await workspace();
    const currentCard = current.cards.find(item => item.planId === planId);
    if (currentCard?.exportStatus === 'exported' && currentCard.formalOutdated === false) return currentCard;
    if (currentCard?.fullRenderTask?.status === 'failed') throw new Error(JSON.stringify(currentCard.fullRenderTask));
    return null;
  }, 'v2 formal export published after repair', 10 * 60_000);
  const formal2 = exported2.currentFormalArtifact;
  assert.notEqual(formal2.video.checksum, formal1.video.checksum, 'repaired v2 renders different formal media');
  assert.match(path.basename(formal2.video.relativePath), /-脚本1-第01份-无包装-v2\.mp4$/);
  assert.equal(path.dirname(path.join(fixture.root, 'storage', formal2.video.relativePath)), exportDir1);
  const videoFile2 = path.join(fixture.root, 'storage', formal2.video.relativePath);
  assert.equal(fingerprint(fs.readFileSync(videoFile2)), formal2.video.checksum);
  const archiveDir = path.join(path.dirname(exportDir1), '旧版');
  const archiveNames = fs.readdirSync(archiveDir).sort();
  assert.deepEqual(archiveNames, [path.basename(formal1.cover.relativePath), path.basename(formal1.video.relativePath)].sort());
  assert.equal(fingerprint(fs.readFileSync(path.join(archiveDir, path.basename(formal1.video.relativePath)))), formal1.video.checksum);
  const csv2 = fs.readFileSync(path.join(exportDir1, '清单.csv'), 'utf8');
  assert(csv2.includes(path.basename(formal2.video.relativePath)) && !csv2.includes(path.basename(formal1.video.relativePath)),
    'manifest advances to v2 only');
  fs.copyFileSync(path.join(exportDir1, '清单.csv'), path.join(evidence, 'v2-manifest.csv'));
  report.v2 = { relativePath: formal2.video.relativePath, checksum: formal2.video.checksum, archived: archiveNames };
  await page.screenshot({ path: path.join(evidence, '03-v2-formal-export.png'), fullPage: true });
  check('repair → re-approve → v2 formal export archives v1 and updates manifest');

  // 7) 不重复导出：内容未变时再次发布返回 already_published，不产生 v3。
  const repeat = await fixture.request(`${base}/exports${q}`, { planIds: [planId] });
  assert.equal(repeat.items[0].status, 'already_published');
  assert.equal((await workspace()).cards.find(item => item.planId === planId).currentFormalArtifact.video.checksum, formal2.video.checksum);

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixture.errors, []);
  report.calls = fixture.calls.map(call => ({ kind: call.kind, model: call.model }));
  report.callCounts = Object.fromEntries([...new Set(fixture.calls.map(call => call.kind))]
    .map(kind => [kind, fixture.calls.filter(call => call.kind === kind).length]));
  report.pageErrors = pageErrors;
  report.fixtureErrors = fixture.errors;
  report.elapsedMs = timings.topicWriteMs + timings.prepareMaterialsMs;
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS scheme C delivery chain: write → settings handoff → generation → review edit → approve → formal export → repair → v2 export (${evidence})`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n${await page.locator('body').innerText().catch(() => '')}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await fixture.close().catch(() => {});
}
