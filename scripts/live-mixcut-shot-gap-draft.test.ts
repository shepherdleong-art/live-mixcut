/**
 * 工单 07：缺口草稿可预览，同批其他成片照常审片和导出。
 *
 * 从「一次生成」的真实入口验收：一条成片在逐句配镜或排时间阶段留下缺口，
 * 也要继续走定声音、配音、排时间，落成一条可在工作台打开的工作台草稿；
 * 同批另一条完整成片照常可审片、可确认、可导出。模型全部注入假的，
 * 数据库和媒体文件是真的，不调用任何收费服务。
 */
import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-shot-gap-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const db = new Database(path.join(root, 'test.db'));
const originalFetch = globalThis.fetch;
try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { createBatchRenderExecutor } = await import('../lib/live-mixcut/batch-render-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchWorkspace } = await import('../lib/live-mixcut/batch-workspace.ts');
  const { getBatchOutputArrangementView } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { readFormulaPreview } = await import('../lib/live-mixcut/formula/preview.ts');
  const { confirmBatchReviews } = await import('../lib/live-mixcut/review-confirmation.ts');
  const { orchestrateBatchExport } = await import('../lib/live-mixcut/export-orchestrator.ts');
  const { retryFormulaLineMatching } = await import('../lib/live-mixcut/formula/line-matching-retry.ts');
  const { collectFormulaShotGaps } = await import('../lib/live-mixcut/formula/shot-gaps.ts');
  const { readFormulaOutputVersions } = await import('../lib/live-mixcut/formula/output-versions.ts');
  const { readFormulaSelection } = await import('../lib/live-mixcut/formula/selection-store.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','缺口草稿');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const voice = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', voice]);
  const colors = ['red', 'blue', 'green', 'yellow'] as const;
  const assetIds: string[] = [];
  for (const [index, color] of colors.entries()) {
    const file = path.join(root, `material-${index}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    assetIds.push(await registerManagedCopy(db, 'p', { sourcePath: file }));
  }

  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [12, '抖音', 2, 6, 'G1 G2', '这里有一个特别的开场动作\n坐得稳。'],
    [34, '抖音', 2, 6, 'G3 G4', '客厅更显大\n很结实。'],
  ]);
  const createBatch = async (name: string) => {
    const batchId = createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' });
    const files = ['G1_近景_材质.mp4', 'G2_中景_使用.mp4', 'G3_全景_空间.mp4', 'G4_特写_细节.mp4'];
    for (const [index, sourcePath] of files.entries()) {
      registerFormulaAssetBinding(db, 'p', batchId, { assetId: assetIds[index]!, sourcePath });
    }
    await seedFormulaMaterialAnalysis({ db }, 'p', batchId);
    const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: 'AI脚本-验收.xlsx',
      bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: 4,
      scriptMetadata: { origin: 'manuscript', requiresLineMatching: true } });
    confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: 4, excludedKeys: [] });
    const production = defaultFormulaProductionSettings();
    production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
    production.packaging = { mode: 'none', templateIds: [] };
    const settings = await saveFormulaSettings(db, 'p', batchId, {
      expectedInputRevision: 5, expectedSettingsRevision: 0, scriptsSessionId: imported.id,
      settings: { selections: [{ key: '1:2', copies: 1 }, { key: '1:3', copies: 1 }],
        bgm: { mode: 'none', trackIds: [] }, production },
    });
    return { batchId, settingsId: settings.saved!.id };
  };

  /** 逐句配镜：脚本 12 的第一句没有候选（缺口），其余按编号配齐。 */
  const gapMatchModel = {
    id: 'fixture-line-match', name: '测试逐句配镜', model: 'fixture-line-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number; text: string }> };
        materials: Array<{ code: string }>;
      };
      const available = new Set(body.materials.map(item => item.code));
      const preferred = (text: string): string[] => {
        if (text.includes('开场动作')) return [];
        if (text.includes('坐得稳')) return ['G2'];
        if (text.includes('显大')) return ['G3'];
        return ['G4'];
      };
      return { lines: body.script.lines.map(line => {
        const code = preferred(line.text)[0];
        return { lineIndex: line.lineIndex, candidates: code && available.has(code) ? [{ code, score: 9 }] : [] };
      }) };
    },
  };
  const judgmentModel = { id: 'fixture', name: '测试判断', model: 'fixture-judgment',
    async complete() { return { similar: [], bestVo: null, related: [] }; } };

  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      const body = JSON.parse(String(init!.body)) as { input: string };
      assert.ok(body.input.trim());
      return Response.json({ output: { audio: { data: fs.readFileSync(voice).toString('base64') } } });
    }
    if (init?.body instanceof FormData && init.body.has('prompt')) {
      const text = String(init.body.get('prompt'));
      return Response.json({ words: [{ word: text.replace(/[。！？，]/g, ''), start: 0.1, end: 0.9 }] });
    }
    return Response.json({ text: '', words: [] });
  };
  const executor = createFormulaStageExecutor(async () => judgmentModel);
  const renderExecutor = createBatchRenderExecutor();
  const drain = async (workerId: string) => {
    for (let round = 0; round < 12; round += 1) {
      await runPendingOnce({ db, workerId, concurrency: 1, executors: [executor, renderExecutor], log: () => {} });
    }
  };

  const batch = await createBatch('一条缺口一条就绪');
  const request = await createFormulaGenerationRequest(db, 'p', batch.batchId, {
    requestKey: 'shot-gap-first', settingsId: batch.settingsId, expectedInputRevision: 5,
    rulesVersion: 'formula-generation/2', matchModel: gapMatchModel,
  });
  const gapPlan = request.outputs.find(output => output.scriptNumber === '12')!;
  const readyPlan = request.outputs.find(output => output.scriptNumber === '34')!;
  await drain('shot-gap-first');

  // 一、缺口成片不再停在「没有成片版本」：落成可打开的工作台草稿。
  const gapView = getBatchOutputArrangementView(db, 'p', batch.batchId, gapPlan.planId);
  assert.ok(gapView.outputVersionId, '有缺口也要产生工作台草稿版本，不能停在没有成片');
  assert.equal(gapView.editable, true, '草稿可预览编辑，缺口不能关闭编辑');
  assert.equal(gapView.shotGaps.length, 1, '缺口句进入 arrangement.shotGaps');
  const gap = gapView.shotGaps[0]!;
  assert.equal(gap.lineIndex, 0);
  assert.equal(gap.status, 'no_candidate');
  assert.equal(gap.text, '这里有一个特别的开场动作');
  assert.match(String(gap.missing), /缺少能表达/);
  assert.ok(Number.isInteger(gap.timelineStartUs) && Number.isInteger(gap.timelineEndUs)
    && gap.timelineEndUs > gap.timelineStartUs, '缺口有稳定的时间轴区间');
  assert.equal(gap.soundStatus, 'narration', '缺口句已完成配音时保留声音状态');
  assert.ok(gapView.shotGapCount === 1);
  const gapArrangement = JSON.parse((db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
    .get(gapView.outputVersionId) as { arrangementJson: string }).arrangementJson) as {
    productionReady: boolean; blockers: string[]; shotGaps: unknown[];
    clips: Array<{ timelineStartUs: number; timelineEndUs: number }>;
  };
  assert.equal(gapArrangement.productionReady, false, '缺口草稿不能标成制作就绪');
  assert.ok(gapArrangement.blockers.includes('formula_shot_gap_pending'), 'blockers 明确登记待补镜');
  assert.equal(gapArrangement.shotGaps.length, 1);
  assert.equal(gapArrangement.clips.some(clip => Math.abs(clip.timelineStartUs - gap.timelineStartUs) < 1), false,
    '缺口句不塞一条假画面，时间轴留出占位区间');
  // 草稿投影：画面与占位块首尾相接，盖满 [0, visualDurationUs)，不能出现既无画面又无占位的空洞。
  const coverage = [
    ...gapArrangement.clips.map(clip => ({ startUs: clip.timelineStartUs, endUs: clip.timelineEndUs })),
    ...gapView.shotGaps.map(item => ({ startUs: item.timelineStartUs, endUs: item.timelineEndUs })),
  ].sort((left, right) => left.startUs - right.startUs);
  assert.equal(coverage[0]!.startUs, 0, '草稿从 0 开始就要有画面或占位');
  for (const [index, segment] of coverage.entries()) {
    assert.ok(segment.endUs > segment.startUs, `第 ${index + 1} 段不能是 0 长空档`);
    if (index > 0) {
      assert.equal(segment.startUs, coverage[index - 1]!.endUs,
        `第 ${index} 段与第 ${index + 1} 段必须首尾相接（实际 ${coverage[index - 1]!.endUs} → ${segment.startUs}）`);
    }
  }
  assert.equal(coverage.at(-1)!.endUs, gapView.visualDurationUs,
    '草稿可见时长要盖住画面与占位块的最后一段');
  // 版本摘要直接写清「还有 N 处缺口」。
  const versions = readFormulaOutputVersions(db, 'p', batch.batchId, gapPlan.planId);
  assert.match(versions[0]!.message, /还有 1 处缺口/);
  assert.equal(versions[0]!.shotGaps.length, 1);
  // 同批另一条没有缺口：照常排时间、通过检查和封面。
  const readyView = getBatchOutputArrangementView(db, 'p', batch.batchId, readyPlan.planId);
  assert.ok(readyView.outputVersionId, '缺口条不阻塞同批另一条');
  assert.equal(readyView.shotGaps.length, 0);
  assert.equal(readyView.editable, true);

  // 二、预览投影能读回草稿与缺口；刷新后从数据库读回同一份。
  const preview = readFormulaPreview(db, 'p', batch.batchId, gapPlan.planId);
  assert.equal(preview.status, 'ready', '缺口草稿也有可播放的预览投影');
  assert.ok(preview.preview, '预览不能退回纯文案');
  assert.equal(preview.preview!.shotGaps.length, 1);
  assert.equal(preview.preview!.shotGaps[0]!.gapId, gap.gapId);
  assert.ok(preview.preview!.audioTimeline.clips.some(clip => clip.kind === 'narration'
    && clip.timelineStartUs <= gap.timelineStartUs && clip.timelineEndUs >= gap.timelineEndUs),
    '缺口区间里有已完成的配音，播放能跨过缺口继续走');
  const previewAgain = readFormulaPreview(db, 'p', batch.batchId, gapPlan.planId);
  assert.deepEqual(previewAgain.preview!.shotGaps, preview.preview!.shotGaps, '刷新/重开读回同一份缺口');

  // 三、工作台把「可打开草稿」与「可审片 / 可批量确认 / 可正式导出」分开。
  const workspace = getBatchWorkspace(db, 'p', batch.batchId);
  const gapCard = workspace.cards.find(card => card.planId === gapPlan.planId)!;
  const readyCard = workspace.cards.find(card => card.planId === readyPlan.planId)!;
  assert.equal(gapCard.reviewable, true, '缺口条可以打开草稿预览');
  assert.equal(gapCard.shotGapCount, 1);
  assert.equal(gapCard.approvable, false, '缺口条不计入可审片');
  assert.equal(gapCard.reviewReady, false);
  assert.match(String(gapCard.nextAction), /待补镜/);
  assert.equal(readyCard.approvable, true, '同批已就绪成片仍可独立确认');
  assert.equal(readyCard.shotGapCount, 0);
  const progress = workspace.formulaGeneration!;
  assert.equal(progress.counts.ready, 1, '进度只把就绪那条算就绪');
  assert.equal(progress.counts.needsReview, 1, '缺口条计入待补');
  const gapItem = progress.items.find(item => item.planId === gapPlan.planId)!;
  assert.equal(gapItem.status, 'needs_attention');
  assert.match(gapItem.detail, /缺镜/);
  assert.deepEqual(gapItem.shotGaps?.map(item => [item.lineIndex, item.gapId]),
    [[gap.lineIndex, gap.gapId]], '进度明细带缺口句，供「去补镜」定位');
  assert.equal(gapItem.retryMatching, false, '真缺镜不是匹配未完成');

  // 四、批量确认和正式导出排除缺口条，并写清原因；同批就绪条照常。
  const targetOf = (planId: string) => {
    const context = getBatchOutputArrangementView(db, 'p', batch.batchId, planId).reviewContext!;
    assert.ok(context);
    return { planId, outputVersionId: context.outputVersionId, editRevision: context.editRevision,
      issueSetHash: context.issueSetHash };
  };
  const gapTarget = targetOf(gapPlan.planId);
  const readyTarget = targetOf(readyPlan.planId);
  const reviewed = confirmBatchReviews(db, 'p', batch.batchId, { items: [gapTarget, readyTarget], decision: 'approved' });
  const gapResult = reviewed.results.find(result => result.planId === gapPlan.planId)!;
  const readyResult = reviewed.results.find(result => result.planId === readyPlan.planId)!;
  assert.equal(gapResult.status, 'not_ready', '含缺口的成片不参加批量确认');
  assert.match(String(gapResult.message), /待补镜/);
  assert.equal(readyResult.status, 'saved', '同批就绪成片仍能独立确认');
  const exported = await orchestrateBatchExport(db, 'p', batch.batchId, [gapPlan.planId, readyPlan.planId],
    { wakeScheduler: () => {} });
  const gapExport = exported.items.find(item => item.planId === gapPlan.planId)!;
  const readyExport = exported.items.find(item => item.planId === readyPlan.planId)!;
  assert.equal(gapExport.status, 'skipped', '含缺口的成片被正式导出排除');
  assert.match(String(gapExport.reason), /待补镜/);
  assert.ok(readyExport.status === 'render_queued' || readyExport.status === 'rendering',
    `同批就绪成片仍能独立导出，实际 ${readyExport.status}`);

  // 五、匹配未完成：显示「匹配未完成」并可只重试这一条；旧草稿保留。
  const failedBatch = await createBatch('匹配未完成');
  const failingModel = { id: 'fixture', name: '失败匹配', model: 'fixture-failing',
    async complete() { throw new Error('fixture timeout'); } };
  const failedRequest = await createFormulaGenerationRequest(db, 'p', failedBatch.batchId, {
    requestKey: 'shot-gap-match-failed', settingsId: failedBatch.settingsId, expectedInputRevision: 5,
    rulesVersion: 'formula-generation/2', matchModel: failingModel,
  });
  const failedPlan = failedRequest.outputs.find(output => output.scriptNumber === '12')!;
  await drain('shot-gap-match-failed');
  const failedSelection = readFormulaSelection(db, 'p', failedBatch.batchId, failedPlan.planId)!;
  assert.equal(failedSelection.status, 'needs_attention');
  assert.ok(failedSelection.lineGaps?.every(item => item.status === 'match_failed'));
  const failedProgress = getBatchWorkspace(db, 'p', failedBatch.batchId).formulaGeneration!;
  const failedItem = failedProgress.items.find(item => item.planId === failedPlan.planId)!;
  assert.equal(failedItem.status, 'needs_attention');
  assert.match(failedItem.detail, /匹配未完成（可重试）/);
  assert.equal(failedItem.retryMatching, true, '匹配未完成给按条重试入口');
  const failedView = getBatchOutputArrangementView(db, 'p', failedBatch.batchId, failedPlan.planId);
  assert.ok(failedView.outputVersionId, '受影响的草稿仍从同一入口打开');
  assert.ok(failedView.shotGaps.length >= 2);
  assert.ok(failedView.shotGaps.every(item => item.status === 'match_failed'));
  assert.equal(failedView.shotGaps.every(item => item.text.trim().length > 0), true, '没有声音时仍保留台词');
  const retryMatchModel = { id: 'fixture-line-match', name: '测试逐句配镜重试', model: 'fixture-line-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number; text: string }> };
        materials: Array<{ code: string }>;
      };
      const available = new Set(body.materials.map(item => item.code));
      const preferred = (text: string): string => text.includes('开场动作') ? 'G1'
        : text.includes('坐得稳') ? 'G2' : text.includes('显大') ? 'G3' : 'G4';
      return { lines: body.script.lines.map(line => {
        const code = preferred(line.text);
        return { lineIndex: line.lineIndex, candidates: available.has(code) ? [{ code, score: 9 }] : [] };
      }) };
    },
  };
  const retried = await retryFormulaLineMatching(db, 'p', failedBatch.batchId, failedPlan.planId,
    { requestKey: 'retry-once', model: retryMatchModel as never });
  assert.equal(retried.queued, true);
  assert.ok(retried.revision >= 2, '重试写入新的匹配修订');
  await drain('shot-gap-match-retried');
  const afterRetryView = getBatchOutputArrangementView(db, 'p', failedBatch.batchId, failedPlan.planId);
  assert.equal(afterRetryView.shotGaps.length, 0, '重试匹配补齐后缺口清零');

  // 五之二、02 新规则：显式冻结规则版本 + 候选短 ID + 三态证据；不确定句留缺口草稿，同批另一条照常就绪。
  {
    const { saveFormulaActionEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
    const { readFormulaLineMatch } = await import('../lib/live-mixcut/formula/line-match-store.ts');
    const { EDITORIAL_RULES_VERSION } = await import('../lib/live-mixcut/editorial/action-state-policy.ts');
    const editorialBatch = await createBatch('02 不确定缺口与就绪并存');
    const bindings = db.prepare(`SELECT b.logicalCode, b.contentFingerprint, b.assetId
      FROM live_mixcut_formula_asset_bindings b JOIN live_mixcut_formula_collections c ON c.id=b.collectionId
      WHERE c.batchId=? ORDER BY b.logicalCode`).all(editorialBatch.batchId) as
      Array<{ logicalCode: string; contentFingerprint: string; assetId: string }>;
    const evidenceOf = (id: string, location: string, states: string[]) => ({
      version: 'video-action-evidence/1' as const, method: 'fixture-vision/1',
      modelIdentity: { providerId: 'fixture', model: 'fixture-vision' },
      facts: [{ id, kind: 'state' as const, subject: '模特', location, action: null,
        beforeStates: [], afterStates: states, startUs: null, doneUs: null,
        observedFromUs: 0, endUs: 1_000_000, evidenceTimesUs: [200_000, 800_000], uncertainReasons: [] }],
    });
    for (const binding of bindings) {
      if (binding.logicalCode === 'G1') saveFormulaActionEvidence(db, 'p', { contentFingerprint: binding.contentFingerprint,
        evidence: evidenceOf('g1-state', '沙发', ['站着']) });
      if (binding.logicalCode === 'G2') saveFormulaActionEvidence(db, 'p', { contentFingerprint: binding.contentFingerprint,
        evidence: evidenceOf('g2-state', '沙发', ['坐稳']) });
    }
    const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
    const evView = readFormulaMaterialView(db, 'p', editorialBatch.batchId);
    assert.equal(evView.items.find(item => item.codes.some(code => code.logicalCode === 'G1'))?.analysis?.actionEvidence?.facts[0]?.id,
      'g1-state', '新规则证据进入素材视图');
    let editorialCalls = 0;
    const editorialMatchModel = { id: 'fixture-line-match', name: '02 新规则配镜', model: 'fixture-line-match/2',
      async complete(input: { userPrompt: string }) {
        editorialCalls += 1;
        const body = JSON.parse(input.userPrompt) as {
          script: { lines: Array<{ lineIndex: number; text: string }> };
          candidates: Array<{ candidateId: string; code: string; factId: string | null }>;
        };
        assert.equal(body.candidates.some(item => item.code === 'G1' && item.factId === 'g1-state'), true,
          '候选清单带版本化事实 ID');
        const pick = (code: string) => body.candidates.find(item => item.code === code);
        return { lines: body.script.lines.map(line => {
          if (line.text.includes('开场动作')) return { lineIndex: line.lineIndex,
            need: { kind: 'transition', explicit: true, subject: '模特', action: '坐下', location: '沙发',
              beforeStates: ['站着'], afterStates: ['坐稳'] },
            candidates: [{ candidateId: pick('G1')!.candidateId, score: 9, matchedFactIds: [pick('G1')!.factId!] }] };
          if (line.text.includes('坐得稳')) return { lineIndex: line.lineIndex,
            need: { kind: 'state', explicit: true, subject: '模特', location: '沙发', afterStates: ['坐稳'] },
            candidates: [{ candidateId: pick('G2')!.candidateId, score: 8, matchedFactIds: [pick('G2')!.factId!] }] };
          const first = body.candidates[line.lineIndex % body.candidates.length]!;
          return { lineIndex: line.lineIndex,
            need: { kind: 'display', explicit: false, subject: null, detail: null, action: null, location: null,
              beforeStates: [], afterStates: [] },
            candidates: [{ candidateId: first.candidateId, score: 8, matchedFactIds: [] }] };
        }) };
      } };
    const editorialRequest = await createFormulaGenerationRequest(db, 'p', editorialBatch.batchId, {
      requestKey: 'shot-gap-editorial-v2', settingsId: editorialBatch.settingsId, expectedInputRevision: 5,
      rulesVersion: 'formula-generation/2', matchModel: editorialMatchModel as never,
      editorialRulesVersion: EDITORIAL_RULES_VERSION as never,
    });
    assert.equal(editorialCalls, 2, '按稿一次配镜：两条脚本各调一次模型，不补证未要求动作的句子');
    const gapPlan2 = editorialRequest.outputs.find(output => output.scriptNumber === '12')!;
    const readyPlan2 = editorialRequest.outputs.find(output => output.scriptNumber === '34')!;
    const gapDoc2 = readFormulaLineMatch(db, gapPlan2.planId)!.document;
    const readyDoc2 = readFormulaLineMatch(db, readyPlan2.planId)!.document;
    assert.equal(gapDoc2.structureVersion, 'formula-line-matching/2');
    assert.equal(gapDoc2.editorialRulesVersion, 'action-state-evidence/1');
    assert.equal(gapDoc2.lines[0]!.status, 'no_candidate');
    assert.equal(gapDoc2.lines[0]!.candidates[0]!.decision, 'uncertain', '方向/类别不符的状态事实不冒充动作证据');
    assert.equal(gapDoc2.lines[1]!.status, 'matched');
    assert.equal(gapDoc2.lines[1]!.policy!.needKind, 'state');
    assert.ok((gapDoc2.metrics?.uncertain ?? 0) >= 1, '复核量：不确定单列计数');
    assert.equal(readyDoc2.lines.every(line => line.status === 'matched'), true);
    await drain('shot-gap-editorial-v2');
    const gapView2 = getBatchOutputArrangementView(db, 'p', editorialBatch.batchId, gapPlan2.planId);
    assert.ok(gapView2.outputVersionId);
    assert.equal(gapView2.editable, true);
    assert.equal(gapView2.shotGaps.length, 1);
    assert.equal(gapView2.shotGaps[0]!.status, 'no_candidate');
    assert.equal(gapView2.shotGaps[0]!.lineIndex, 0);
    const readyView2 = getBatchOutputArrangementView(db, 'p', editorialBatch.batchId, readyPlan2.planId);
    assert.ok(readyView2.outputVersionId);
    assert.equal(readyView2.shotGaps.length, 0, '同批非缺口条继续按新规则完成排时间与检查');
    assert.equal(JSON.parse((db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
      .get(readyView2.outputVersionId) as { arrangementJson: string }).arrangementJson).productionReady, true);
  }

  // 六、排时间阶段的缺口也走同一套模型（工单 06 的 lineGaps 字段）。
  const merged = collectFormulaShotGaps({
    selection: { lineGaps: [{ lineIndex: 1, text: '坐得稳。', status: 'no_candidate', missing: '缺少能表达这一句的画面', reason: '没有合格候选' }] },
    schedule: { status: 'planned', lineGaps: [{ lineIndex: 2, text: '很结实。', status: 'short_take',
      missing: '可用画面不足', reason: '补镜后仍短 0.4 秒', timelineStartUs: 1_000_000, timelineEndUs: 1_500_000 }] },
  });
  assert.deepEqual(merged.map(item => [item.lineIndex, item.status, item.text]),
    [[1, 'no_candidate', '坐得稳。'], [2, 'short_take', '很结实。']],
    '选片和排时间两个阶段的缺口汇总到同一条缺口链路，按句序去重');
  assert.equal(merged[1]!.timelineStartUs, 1_000_000, '排时间已经算好的缺口区间原样带进草稿');
  assert.equal(merged[1]!.timelineEndUs, 1_500_000);

  console.log('缺口草稿：可预览、不阻塞同批、排除确认导出、匹配未完成可重试 全部通过');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
}
