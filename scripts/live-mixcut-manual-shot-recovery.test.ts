/**
 * 工单 08：从素材库手动补镜并自动续做。
 *
 * 从「一次生成」的真实入口验收：一条成片有两处句级缺口，剪辑师逐处补镜，
 * 每次保存立即写入当前 outputVersion（画面 + 人工核验记录），退出重读仍在；
 * 最后一处补齐后只排一次执行检查，不重跑选片/排时间、不产生重复成片。
 * 数据库、媒体文件和渲染都是真的，模型全部注入假的，不调用任何收费服务。
 */
import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-shot-recovery-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
let db = new Database(path.join(root, 'test.db'));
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
  const { setBatchPlanReviews } = await import('../lib/live-mixcut/review.ts');
  const { orchestrateBatchExport } = await import('../lib/live-mixcut/export-orchestrator.ts');
  const { applyFormulaShotGapFill } = await import('../lib/live-mixcut/formula/manual-shot-recovery.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','手动补镜');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const voice = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', voice]);

  const shortVoice = path.join(root, 'short-voice.wav');
  await runFfmpeg(['-i', voice, '-t', '0.32', '-y', shortVoice]);

  /** 造一条 4 秒的纯色原片并登记为项目素材；返回 assetId。 */
  const material = async (name: string, color: string) => {
    const file = path.join(root, `${name}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  };
  const assetIds: string[] = [];
  const colors = ['red', 'blue', 'green', 'yellow', 'white'] as const;
  for (const [index, color] of colors.entries()) assetIds.push(await material(`G${index + 1}`, color));

  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [12, '抖音', 3, 6, 'G1 G2 G3', '这里有一个特别的开场动作\n坐得稳。\n很稳当。'],
    [34, '抖音', 2, 6, 'G4 G5', '客厅更显大\n很结实。'],
  ]);
  const batchId = createBatchProduction(db, 'p', '两处缺口逐处补', undefined, { planningMode: 'formula' });
  const bindings = ['G1_近景_材质.mp4', 'G2_中景_使用.mp4', 'G3_全景_空间.mp4', 'G4_特写_细节.mp4', 'G5_近景_动作.mp4'];
  for (const [index, sourcePath] of bindings.entries()) {
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: assetIds[index]!, sourcePath });
  }
  await seedFormulaMaterialAnalysis({ db }, 'p', batchId);
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: 'AI脚本-验收.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: 5,
    scriptMetadata: { origin: 'manuscript', requiresLineMatching: true } });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: 5, excludedKeys: [] });
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
  production.packaging = { mode: 'none', templateIds: [] };
  const settings = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: 6, expectedSettingsRevision: 0, scriptsSessionId: imported.id,
    settings: { selections: [{ key: '1:2', copies: 1 }, { key: '1:3', copies: 1 }],
      bgm: { mode: 'none', trackIds: [] }, production },
  });
  /** 逐句配镜：脚本 12 的第 1、3 句没有候选（两处缺口），其余按编号配齐。 */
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
        if (text.includes('很稳当')) return [];
        if (text.includes('显大')) return ['G4'];
        return ['G5'];
      };
      return { lines: body.script.lines.map(line => {
        const code = preferred(line.text)[0];
        return { lineIndex: line.lineIndex, candidates: code && available.has(code) ? [{ code, score: 9 }] : [] };
      }) };
    },
  };
  const judgingStates: string[] = [];
  const judgmentModel = { id: 'fixture', name: '测试判断', model: 'fixture-judgment',
    async complete() {
      const progress = getBatchWorkspace(db, 'p', batchId).formulaGeneration;
      const item = progress?.items.find(item => item.scriptNumber === '12');
      if (item) judgingStates.push(item.phase + '/' + item.status);
      return { similar: [], bestVo: null, related: [] };
    } };
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      const body = JSON.parse(String(init!.body)) as { input: string };
      assert.ok(body.input.trim());
      return Response.json({ output: { audio: { data: fs.readFileSync(body.input.includes('开场动作') ? shortVoice : voice).toString('base64') } } });
    }
    if (init?.body instanceof FormData && init.body.has('prompt')) {
      const text = String(init.body.get('prompt'));
      return Response.json({ words: [{ word: text.replace(/[。！？，]/g, ''), start: 0.1, end: text.includes('开场动作') ? 0.28 : 0.9 }] });
    }
    return Response.json({ text: '', words: [] });
  };
  const executor = createFormulaStageExecutor(async () => judgmentModel);
  const renderExecutor = createBatchRenderExecutor();
  const drain = async (workerId: string) => {
    for (let round = 0; round < 16; round += 1) {
      await runPendingOnce({ db, workerId, concurrency: 1, executors: [executor, renderExecutor], log: () => {} });
    }
  };
  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'shot-recovery', settingsId: settings.saved!.id, expectedInputRevision: 6,
    rulesVersion: 'formula-generation/2', matchModel: gapMatchModel,
  });
  const plan = request.outputs.find(output => output.scriptNumber === '12')!;
  const readyPlan = request.outputs.find(output => output.scriptNumber === '34')!;
  await drain('shot-recovery');
  assert.ok(judgingStates.includes('AI 判断/running'), `选片缺画面仍继续制作，不应要求指定替代原片：${judgingStates}`);

  const view = () => getBatchOutputArrangementView(db, 'p', batchId, plan.planId);
  const versionCount = () => (db.prepare('SELECT COUNT(*) AS n FROM live_mixcut_output_versions WHERE planId=?')
    .get(plan.planId) as { n: number }).n;
  const checkRows = () => (db.prepare(`SELECT COUNT(*) AS n FROM live_mixcut_formula_schedule_execution_checks WHERE outputVersionId=?`)
    .get(view().outputVersionId) as { n: number }).n;
  const poolOf = (assetId: string) => view().poolAssets.find(asset => asset.assetId === assetId)!;

  // 一、草稿有两处缺口：第 1、3 句；第 2 句是已确认镜头，补镜不能挪动它。
  const initial = view();
  assert.ok(initial.outputVersionId);
  assert.equal(initial.shotGaps.length, 2, '同一条成片留下两处句级缺口');
  const first = initial.shotGaps.find(gap => gap.lineIndex === 0)!;
  const second = initial.shotGaps.find(gap => gap.lineIndex === 2)!;
  const middle = initial.clips.find(clip => clip.timelineStartUs === first.timelineEndUs)!;
  assert.ok(first && second && middle);
  assert.equal(checkRows(), 0, '缺口草稿不提前排执行检查');
  const versionsBefore = versionCount();
  // 旧判断把候选的运镜描述填入 moment，已冻结的缺口草稿也能只读重新核验并推荐。
  db.exec('SAVEPOINT prior_judgment');
  try {
    const oldCandidates = ['G2', 'G1'].map(code =>
      ({ code, score: 9, subject: '产品', detail: null, action: null, moment: '镜头平移' }));
    db.prepare(`UPDATE live_mixcut_formula_line_matches SET matchesJson =
      json_set(matchesJson, '$.judgment[0].candidates', json(?)) WHERE planId=?`)
      .run(JSON.stringify(oldCandidates), plan.planId);
    const suggested = view();
    assert.equal(suggested.gapSuggestions?.[first.gapId]?.assetId, assetIds[0], '推荐未用过的本句候选');
    assert.equal(suggested.gapSuggestions?.[second.gapId], undefined, '不借其他句的候选填空');
    assert.deepEqual(suggested.clips, initial.clips, '读取推荐不修改时间轴');
  } finally { db.exec('ROLLBACK TO prior_judgment; RELEASE prior_judgment'); }

  /** 项目素材库里的原片：补镜允许推荐之外的原片。 */
  const unrecommended = await material('X7_自选', 'cyan');
  const audible = path.join(root, 'X8_原声.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=magenta:s=64x64:r=25:d=4', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=4',
    '-c:a', 'aac', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest', '-y', audible]);
  const audibleId = await registerManagedCopy(db, 'p', { sourcePath: audible });
  const frameCount = (us: number) => Math.round(us * 25 / 1_000_000);
  const { formulaShotGapFillRequestKey } = await import('../lib/live-mixcut/formula/shot-gap-keys.ts');
  const fill = (gap: { gapId: string; timelineStartUs: number; timelineEndUs: number }, assetId: string, options: {
    inUs?: number; outUs?: number; sound?: 'mute' | 'source'; segments?: unknown[]; speechConfirmed?: boolean;
    requestKey?: string; assetContentFingerprint?: string; expectedEditRevision?: number; expectedOutputVersionId?: string;
  } = {}) => {
    const asset = poolOf(assetId);
    const gapLengthUs = options.outUs === undefined ? gap.timelineEndUs - gap.timelineStartUs : options.outUs - (options.inUs ?? 0);
    return applyFormulaShotGapFill(db, 'p', batchId, plan.planId, {
      type: 'apply_shot_gap', gapId: gap.gapId, assetId,
      // 请求标识带这次应用的素材与区间：同一缺口换素材/换区间重补不会被当成同一次请求。
      requestKey: options.requestKey ?? formulaShotGapFillRequestKey({ gapId: gap.gapId, assetId,
        inUs: options.inUs ?? 0, outUs: options.outUs ?? gapLengthUs, sound: options.sound ?? 'mute' }),
      expectedOutputVersionId: options.expectedOutputVersionId ?? view().outputVersionId!,
      expectedEditRevision: options.expectedEditRevision ?? view().editRevision,
      media: { contentFingerprint: options.assetContentFingerprint ?? asset.contentFingerprint,
        inUs: options.inUs ?? 0, outUs: options.outUs ?? gapLengthUs,
        protected: null, sound: options.sound ?? 'mute', segments: options.segments ?? [],
        confirmed: true, ...(options.sound === 'source' ? { speechConfirmed: options.speechConfirmed ?? true } : {}) },
    });
  };

  // 二、不合格的补镜整体拒绝，不写半成品：越界、短于缺口、原声半句。
  const fs0 = frameCount(first.timelineEndUs - first.timelineStartUs);
  assert.equal(fs0, 8, '首句留下 8 帧缺口');
  await assert.rejects(() => fill(second, assetIds[4]!, { inUs: 1_520_000, outUs: 2_520_000 }),
    /可用|有效片段|范围/, '入出点落在人工有效片段之外要拒绝');
  await assert.rejects(() => fill(first, assetIds[4]!, { inUs: 0, outUs: 9_000_000 }), /区间|时长/,
    '超出原片时长的区间要拒绝');
  await assert.rejects(() => fill(first, unrecommended, { inUs: 0, outUs: 280_000 }), /还差|短/,
    '画面比缺口短时要说明还差多少秒，不能拉伸或静帧补足');
  await assert.rejects(() => fill(first, audibleId, { sound: 'source', inUs: 0, outUs: 1_000_000,
    segments: [{ text: '半句话。', startUs: 500_000, endUs: 1_400_000 }] }), /台词|完整|区间/,
    '保留原声必须完整包含已核对的台词，不能只替换半句');
  assert.equal(view().editRevision, initial.editRevision, '被拒绝的补镜不推进修订');
  assert.equal(view().shotGaps.length, 2, '被拒绝的补镜不留下半成品');
  assert.equal(view().clips.length, initial.clips.length);

  // 三、补第一处：推荐之外的原片也能应用；按 8 帧缺口的实际长度保存。
  const middleBefore = { ...middle };
  const firstResult = await fill(first, unrecommended, { inUs: 0, outUs: 320_000 });
  assert.equal(firstResult.changed, true);
  assert.equal(firstResult.gapCount, 1);
  assert.equal(firstResult.nextGapId, second.gapId, '保存后聚焦下一处缺口');
  const afterFirst = view();
  assert.equal(afterFirst.shotGaps.length, 1);
  assert.equal(afterFirst.shotGaps[0]!.gapId, second.gapId);
  assert.equal(afterFirst.clips.length, initial.clips.length + 1);
  const filled = afterFirst.clips.find(clip => clip.timelineStartUs === first.timelineStartUs)!;
  assert.equal(filled.timelineEndUs, first.timelineEndUs, '等长放进缺口，不用静帧/重复帧补足');
  assert.deepEqual([filled.sourceStartUs, filled.sourceEndUs], [0, first.timelineEndUs - first.timelineStartUs],
    '8 帧人工取段按原长保存，不越到下一句');
  assert.equal(filled.assetId, unrecommended);
  assert.ok(filled.formulaSourceId, '人工补镜写成可追溯的核验记录');
  const middleAfter = afterFirst.clips.find(clip => clip.clipId === middleBefore.clipId)!;
  assert.deepEqual([middleAfter.timelineStartUs, middleAfter.timelineEndUs, middleAfter.sourceStartUs, middleAfter.sourceEndUs],
    [middleBefore.timelineStartUs, middleBefore.timelineEndUs, middleBefore.sourceStartUs, middleBefore.sourceEndUs],
    '补镜不重排本条其他已确认镜头');
  const proofTable = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='live_mixcut_formula_schedule_manual_media'").get() ? 'live_mixcut_formula_schedule_manual_media' : 'live_mixcut_formula_manual_media');
  const proofs = (db.prepare(`SELECT COUNT(*) AS n FROM ${proofTable} WHERE outputVersionId=?`).get(afterFirst.outputVersionId) as { n: number }).n;
  assert.equal(proofs, 1, '每次应用立即写入人工核验记录');
  assert.equal(checkRows(), 0, '还有一处缺口时不排执行检查');
  assert.equal(versionCount(), versionsBefore, '补镜不产生重复成片版本');

  // 四、退出重进：关库重开后读回同一条人工取段和剩余缺口。
  db.close();
  db = new Database(path.join(root, 'test.db'));
  db.pragma('foreign_keys=ON');
  assert.equal((await checkBatchProductionReadiness({ ...options, db })).available, true);
  seedLiveMixcutProjects({ ...options, db }, ['p']);
  const reloaded = view();
  assert.equal(reloaded.shotGaps.length, 1);
  assert.equal(reloaded.shotGaps[0]!.gapId, second.gapId);
  const reloadedFilled = reloaded.clips.find(clip => clip.timelineStartUs === first.timelineStartUs)!;
  assert.equal(reloadedFilled.assetId, unrecommended);
  assert.equal(reloadedFilled.formulaSourceId, filled.formulaSourceId, '刷新、退出、重启后读回同一条人工取段');

  // 五、补最后一处（用新素材原声替换本句配音），只排一次执行检查，不重复出片。
  const revisionBeforeSecond = view().editRevision;
  const versionBeforeSecond = view().outputVersionId!;
  const beforeSecondFill = view();
  // 旧草稿中，时间轴上的手动操作已铺满第一句，但旧占位还在。回读保护画面，确认只清已覆盖部分。
  {
    const { uncoveredShotGaps } = await import('../lib/live-mixcut/formula/shot-gaps.ts');
    const { applyBatchOutputClipEdit } = await import('../lib/live-mixcut/output-arrangement.ts');
    const sample = { ...first, timelineStartUs: 6_080_000, timelineEndUs: 9_320_000 };
    const spans = [
      { clipId: 'c1', timelineStartUs: 5_440_000, timelineEndUs: 9_285_000 },
      { clipId: 'c2', timelineStartUs: 9_285_000, timelineEndUs: 11_840_000 },
    ];
    assert.deepEqual(uncoveredShotGaps([sample], spans), [], '两个相接的镜头覆盖原占位');
    const parts = uncoveredShotGaps([sample], [{ clipId: 'insert', timelineStartUs: 7_000_000, timelineEndUs: 8_000_000 }]);
    assert.deepEqual(parts.map(g => [g.timelineStartUs, g.timelineEndUs]),
      [[6_080_000, 7_000_000], [8_000_000, 9_320_000]]);
    assert.notEqual(parts[0]!.gapId, parts[1]!.gapId);
    db.exec('SAVEPOINT stale_gap');
    try {
      db.prepare("UPDATE live_mixcut_output_versions SET arrangementJson=json_set(arrangementJson,'$.shotGaps',json(?)) WHERE id=?")
        .run(JSON.stringify([first, second]), versionBeforeSecond);
      assert.deepEqual(view().shotGaps.map(g => g.gapId), [second.gapId]);
      assert.equal(view().originalShotGaps?.length, 2, '预览不直接修改已保存缺口');
      const accept = () => applyBatchOutputClipEdit(db, 'p', batchId, plan.planId, {
        type: 'accept_shot_coverage', expectedOutputVersionId: versionBeforeSecond, expectedEditRevision: revisionBeforeSecond,
      });
      assert.equal(accept().changed, true);
      assert.throws(accept, /成片已被修改/);
      assert.equal(view().originalShotGaps, undefined);
      assert.deepEqual(view().shotGaps.map(g => g.gapId), [second.gapId]);
      assert.deepEqual(view().clips, beforeSecondFill.clips);
      assert.equal(checkRows(), 0, '另一句仍有缺口时不启动执行检查');
    } finally { db.exec('ROLLBACK TO stale_gap; RELEASE stale_gap'); }
  }
  const secondRequest = { sound: 'source' as const, inUs: 0, outUs: 2_000_000,
    segments: [{ text: '很稳当。', startUs: 100_000, endUs: 800_000 }],
    expectedEditRevision: revisionBeforeSecond, expectedOutputVersionId: versionBeforeSecond };
  const secondResult = await fill(second, audibleId, secondRequest);
  assert.equal(secondResult.changed, true);
  assert.equal(secondResult.gapCount, 0);
  assert.equal(secondResult.nextGapId, null);
  const afterSecond = view();
  const arrangementBlockers = () => (JSON.parse((db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
    .get(view().outputVersionId) as { arrangementJson: string }).arrangementJson) as { blockers: string[] }).blockers;
  assert.equal(afterSecond.shotGaps.length, 0, '最后缺口清零后移除 shotGaps');
  const frozenManual = afterSecond.poolAssets.find(item => item.assetId === assetIds[4])!;
  assert.deepEqual([frozenManual.usableRangeOrigin, frozenManual.usableInUs, frozenManual.usableOutUs],
    ['manual', 0, 1_000_000], '已无缺口的成片仍向素材池提供人工有效片段');
  const { applyFormulaManualClipEdit } = await import('../lib/live-mixcut/formula/manual-clip-edit.ts');
  await assert.rejects(() => applyFormulaManualClipEdit(db, 'p', batchId, plan.planId, {
    type: 'insert', afterClipId: afterSecond.clips.at(-1)!.clipId, requestKey: 'outside-effective',
    assetId: frozenManual.assetId, expectedEditRevision: afterSecond.editRevision,
    expectedOutputVersionId: afterSecond.outputVersionId!,
    media: { fromPool: true, contentFingerprint: frozenManual.contentFingerprint, inUs: 0, outUs: 2_000_000,
      protected: null, sound: 'mute', segments: [], confirmed: true },
  }), /超出有效片段/);
  assert.equal(arrangementBlockers().includes('formula_shot_gap_pending'), false, '补齐后移除 formula_shot_gap_pending');
  assert.equal(arrangementBlockers().includes('formula_execution_pending'), true, '执行检查仍待做');
  assert.equal(checkRows(), 1, '最后一处补齐只排一次执行检查');
  const checking = getBatchWorkspace(db, 'p', batchId);
  assert.equal(checking.formulaGeneration?.pending, 1, '补齐后未完成的制作检查必须继续刷新');
  assert.equal(checking.formulaGeneration?.items.find(item => item.planId === plan.planId)?.shotGaps, undefined);
  const outputVersionId = afterSecond.outputVersionId!;
  const secondClip = afterSecond.clips.find(clip => clip.timelineStartUs === second.timelineStartUs)!;
  assert.equal(secondClip.timelineEndUs, second.timelineEndUs);
  assert.equal(secondClip.assetId, audibleId);
  // 同一次请求重放：返回 replayed，不再推进修订、不重复成片版本。
  const replay = await fill(second, audibleId, secondRequest);
  assert.equal(replay.replayed, true);
  assert.equal(replay.editRevision, afterSecond.editRevision);
  assert.equal(view().clips.length, afterSecond.clips.length);
  assert.equal(checkRows(), 1, '重复请求不重复排执行检查');
  assert.equal(versionCount(), versionsBefore, '重复点击不产生重复成片');
  // 迟到的旧修订请求被拒绝，不覆盖人工决定。
  await assert.rejects(() => fill(second, audibleId, { expectedEditRevision: initial.editRevision,
    requestKey: 'shot-gap:late', sound: 'mute' }), /已修改|刷新|缺口/);
  assert.equal(view().clips.find(clip => clip.timelineStartUs === second.timelineStartUs)!.assetId, audibleId);

  // 六、自动续做：执行检查通过、封面就绪后照常审片并导出，人工区间进入渲染契约。
  await drain('shot-recovery-after-fill');
  const card = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === plan.planId)!;
  assert.equal(card.productionReady, true, JSON.stringify(card.blockers));
  assert.equal(card.approvable, true);
  const readyCard = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === readyPlan.planId)!;
  assert.equal(readyCard.approvable, true, '同批其他成片不受补镜影响');
  const reviewResult = setBatchPlanReviews(db, 'p', batchId, { decision: 'approved', items: [{ planId: plan.planId, ...view().reviewContext! }] }).results[0];
  assert.equal(reviewResult.status, 'saved');
  await orchestrateBatchExport(db, 'p', batchId, [plan.planId], { wakeScheduler: () => {} });
  await drain('shot-recovery-export');
  assert.equal((await orchestrateBatchExport(db, 'p', batchId, [plan.planId], { wakeScheduler: () => {} })).items[0].status, 'published');
  assert.equal(outputVersionId, view().outputVersionId, '导出不产生新成片版本，也不重排');
  const formal = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === plan.planId)!.currentFormalArtifact!;
  assert.ok(formal.video.relativePath);
  const introSec = 20 / 25;
  const rawFrame = path.join(root, 'frame.rgb');
  await runFfmpeg(['-ss', String(introSec + first.timelineStartUs / 1e6 + 0.2), '-i', path.join(root, 'storage', formal.video.relativePath),
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-y', rawFrame]);
  const bytes = fs.readFileSync(rawFrame);
  const pixel = [bytes[Math.floor(bytes.length / 2)], bytes[Math.floor(bytes.length / 2) + 1], bytes[Math.floor(bytes.length / 2) + 2]];
  assert.ok(pixel[1] > 120 && pixel[2] > 120 && pixel[0] < 100,
    `正式导出在补镜位置应看到人工选中的青色画面，实际 RGB ${pixel.join(',')}`);
  const contractText = JSON.stringify(view().formulaPreview);
  assert.ok(contractText.includes(unrecommended), '人工补镜进入预览/渲染读取的成片契约');

  // 六b 补镜请求标识 = 缺口 id + 这次应用的素材与区间：
  // 同一处缺口撤销后可以换素材重补；同参重复提交仍是同一个请求。
  {
    const { applyBatchOutputClipEdit } = await import('../lib/live-mixcut/output-arrangement.ts');
    const proofCount = () => (db.prepare(`SELECT COUNT(*) AS n FROM ${proofTable} WHERE outputVersionId=?`)
      .get(view().outputVersionId) as { n: number }).n;
    const restore = (snapshot: typeof beforeSecondFill) => applyBatchOutputClipEdit(db, 'p', batchId, plan.planId, {
      type: 'restore_arrangement', expectedOutputVersionId: view().outputVersionId!,
      expectedEditRevision: view().editRevision,
      snapshot: { clips: snapshot.clips, packaging: snapshot.packaging,
        ...(snapshot.audioPlan !== undefined ? { audioPlan: snapshot.audioPlan, outputVersionId: snapshot.outputVersionId } : {}),
        preserveGaps: snapshot.preserveGaps, shotGaps: snapshot.shotGaps,
        subtitleOverride: snapshot.subtitleOverride, subtitleCues: snapshot.subtitleCues,
        subtitleStyle: snapshot.subtitleStyle, subtitleStyleOverride: snapshot.subtitleStyleOverride,
        coverAssetId: snapshot.coverAssetId, coverTimeUs: snapshot.coverTimeUs, coverFraming: snapshot.coverFraming,
        coverTitle: snapshot.coverTitle, coverTitleOverride: snapshot.coverTitleOverride,
        musicTrackId: snapshot.music.trackId, musicGainDb: snapshot.music.gainDb,
        musicFadeInSec: snapshot.music.fadeInSec, musicFadeOutSec: snapshot.music.fadeOutSec,
        narrationGainDb: snapshot.narration.gainDb },
    });
    const keyA = formulaShotGapFillRequestKey({ gapId: second.gapId, assetId: unrecommended,
      inUs: 0, outUs: 1_000_000, sound: 'mute' });
    const keyB = formulaShotGapFillRequestKey({ gapId: second.gapId, assetId: audibleId,
      inUs: 520_000, outUs: 1_520_000, sound: 'mute' });
    assert.notEqual(keyA, keyB, '同一缺口换素材/换区间是不同的补镜请求');
    assert.equal(keyA, formulaShotGapFillRequestKey({ gapId: second.gapId, assetId: unrecommended,
      inUs: 0, outUs: 1_000_000, sound: 'mute' }), '同参重复提交还是同一个请求');

    // 旧写法只带缺口 id：撤销后换素材重补会被当成「同一次请求改了素材」而拒绝。
    const legacyKey = `shot-gap:${second.gapId}`;
    restore(beforeSecondFill);
    assert.equal(view().shotGaps[0]!.gapId, second.gapId, '撤销最后一处补镜后缺口回来');
    await fill(second, unrecommended, { inUs: 0, outUs: 1_000_000, requestKey: legacyKey });
    restore(beforeSecondFill);
    await assert.rejects(() => fill(second, audibleId, { inUs: 520_000, outUs: 1_520_000, requestKey: legacyKey }),
      /素材|区间|请求/, '旧 key 换素材重补会被拒绝（这就是要修的问题）');
    assert.equal(view().shotGaps[0]!.gapId, second.gapId, '被拒绝的补镜不留半成品');

    // 新写法：同一缺口 A → 撤销 → B 成功，且 B 的素材与入出点读得回来。
    await fill(second, unrecommended, { inUs: 0, outUs: 1_000_000, requestKey: keyA });
    assert.equal(view().shotGaps.length, 0);
    restore(beforeSecondFill);
    const beforeB = { revision: view().editRevision, versions: versionCount(), proofs: proofCount() };
    await fill(second, audibleId, { inUs: 520_000, outUs: 1_520_000, requestKey: keyB });
    const afterB = view();
    assert.equal(afterB.shotGaps.length, 0, '换素材重补成功，缺口被补齐');
    const filledB = afterB.clips.find(clip => clip.assetId === audibleId
      && clip.timelineStartUs === second.timelineStartUs)!;
    assert.ok(filledB, '新素材落在同一处缺口');
    assert.deepEqual([filledB.sourceStartUs, filledB.sourceEndUs], [520_000, 1_520_000], '新的入出点原样保存');
    assert.equal(afterB.editRevision, beforeB.revision + 1, '换素材重补只推进一次修订');
    assert.equal(versionCount(), beforeB.versions, '换素材重补不产生新成片版本');
    assert.equal(proofCount(), beforeB.proofs + 1, '换素材重补只写一条核验记录');

    // 同一请求重复提交：replayed，不重复落 proof、不再推进修订、不重复出片。
    // 参数与修订号和首次提交完全一致（双击时客户端就是这样重发的）。
    const proofCountAfterB = proofCount();
    const replay = await fill(second, audibleId, { inUs: 520_000, outUs: 1_520_000, requestKey: keyB,
      expectedEditRevision: beforeB.revision });
    assert.equal(replay.replayed, true, '同参重复提交按重放处理');
    assert.equal(view().editRevision, afterB.editRevision, '重复提交不再推进修订');
    assert.equal(proofCount(), proofCountAfterB, '重复提交不重复写核验记录');
    assert.equal(versionCount(), beforeB.versions, '重复提交不产生重复成片');
    const replayClip = view().clips.find(clip => clip.assetId === audibleId
      && clip.timelineStartUs === second.timelineStartUs)!;
    assert.deepEqual([replayClip.sourceStartUs, replayClip.sourceEndUs], [520_000, 1_520_000]);

    // 双击已补镜的画面，在素材预览中等长移动取段后应用。
    const { applyFormulaManualTrim } = await import('../lib/live-mixcut/formula/manual-clip-edit.ts');
    const trim = {
      type: 'trim' as const, clipId: replayClip.clipId, sourceStartUs: 1_200_000, sourceEndUs: 2_200_000,
      expectedOutputVersionId: afterB.outputVersionId!, expectedEditRevision: afterB.editRevision,
    };
    assert.throws(() => applyBatchOutputClipEdit(db, 'p', batchId, plan.planId, trim), /核验记录/);
    await assert.rejects(() => applyFormulaManualTrim(db, 'p', batchId, plan.planId,
      { ...trim, sourceStartUs: 3_200_000, sourceEndUs: 4_200_000 }), /越界/);
    assert.equal(proofCount(), proofCountAfterB);
    await applyFormulaManualTrim(db, 'p', batchId, plan.planId, trim);
    const saved = view();
    const trimmed = saved.clips.find(clip => clip.clipId === replayClip.clipId)!;
    assert.deepEqual([trimmed.sourceStartUs, trimmed.sourceEndUs], [1_200_000, 2_200_000]);
    assert.notEqual(trimmed.formulaSourceId, replayClip.formulaSourceId);
    assert.deepEqual(trimmed, { ...replayClip, sourceStartUs: trim.sourceStartUs,
      sourceEndUs: trim.sourceEndUs, formulaSourceId: trimmed.formulaSourceId });
    assert.deepEqual(saved.audioPlan, afterB.audioPlan);
    assert.equal(saved.editRevision, afterB.editRevision + 1);
    await assert.rejects(() => applyFormulaManualTrim(db, 'p', batchId, plan.planId, trim), /已被修改/);
    restore(afterB);
    assert.deepEqual(view().clips, afterB.clips);
    restore(saved);
    assert.deepEqual(view().clips, saved.clips);
    assert.equal(proofCount(), proofCountAfterB + 1);
  }

  // 七、混合模式回归：缺口句与其他句合到同一镜头项时，两种声音方式都能产出缺口草稿。
  const { arrangeFormulaTime, SCHEDULING_VERSION, validateFormulaShortFilm } = await import('../lib/live-mixcut/scheduling/index.ts');
  const schedulingFile = (assetId: string, outUs: number) => ({
    assetId, contentFingerprint: `fp-${assetId}`, fileName: `${assetId}.mp4`, logicalCode: assetId,
    durationUs: 10_000_000, usableInUs: 0, usableOutUs: outUs, speech: null,
  });
  const s1 = schedulingFile('S1', 3_000_000);
  const s2 = schedulingFile('S2', 6_000_000);
  const materials = [
    { logicalCode: 'S1', kind: 'S', files: [s1], isVo: false, voLine: null, wide: false, wideExperience: false },
    { logicalCode: 'S2', kind: 'S', files: [s2], isVo: false, voLine: null, wide: false, wideExperience: false },
  ];
  for (const mode of ['mixed', 'narration'] as const) {
    const planValue = {
      algorithmVersion: SCHEDULING_VERSION, mode,
      lines: [{ index: 0, text: '第 1 句。', fate: null }, { index: 1, text: '第 2 句。', fate: null },
        { index: 2, text: '第 3 句。', fate: null }],
      items: [
        { kind: 'shot' as const, slotIndex: 0, logicalCode: 'S1', file: s1, lineIndexes: [0, 1], dropped: false, substitution: null },
        { kind: 'shot' as const, slotIndex: 1, logicalCode: 'S2', file: s2, lineIndexes: [2], dropped: false, substitution: null },
      ],
      voUsage: [], unusedSlots: [], missingCodes: [], movedLast: false, warnings: [],
    };
    const timeline = arrangeFormulaTime({ plan: planValue, materials, judgment: null, scriptNumber: '1', copyIndex: 1,
      narrations: [2, 2, 2].map((seconds, lineIndex) => ({ lineIndex, text: `第 ${lineIndex + 1} 句。`,
        durationUs: seconds * 1_000_000, words: [] })),
      lineTakes: [
        { lineIndex: 0, text: '第 1 句。', takeInUs: 0, takeOutUs: 3_000_000, missing: null, candidates: [s1] },
        { lineIndex: 1, text: '第 2 句。', takeInUs: null, takeOutUs: null, missing: null, candidates: [] },
        { lineIndex: 2, text: '第 3 句。', takeInUs: 0, takeOutUs: 6_000_000, missing: null, candidates: [s2] },
      ] });
    assert.equal(timeline.lineGaps.some(gap => gap.lineIndex === 1), true,
      `${mode}：缺口句与其他句合到同一镜头项时仍要记这一句的缺口`);
    assert.deepEqual(validateFormulaShortFilm({ plan: planValue, timeline, materials }), [],
      `${mode}：缺口草稿不能被误判成「声音超过最后一段画面」`);
  }

  // 八、按条重试匹配不能清空人工补镜：人工优先（ADR-0007），且只产生一次新链。
  {
    const { retryFormulaLineMatching } = await import('../lib/live-mixcut/formula/line-matching-retry.ts');
    const currentView = view();
    // 重试后人工画面以「已验证的普通镜头」保留：按素材与取用区间核对它还在。
    const fillAssets = [unrecommended, audibleId];
    const manualOf = (target: typeof currentView) => target.clips.filter(clip => fillAssets.includes(clip.assetId))
      .map(clip => ({ assetId: clip.assetId, timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
        sourceInUs: clip.sourceStartUs, sourceOutUs: clip.sourceEndUs }))
      .sort((left, right) => left.timelineStartUs - right.timelineStartUs);
    const manualBefore = manualOf(currentView);
    assert.equal(manualBefore.length, 2, '重试前这条有两个人工补镜片段');
    const selectStages = () => (db.prepare("SELECT COUNT(*) AS n FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
      .get(plan.planId) as { n: number }).n;
    const stagesBefore = selectStages();
    const versionsBeforeRetry = versionCount();
    // 重试这次给所有句子都返回了候选：自动结果本可以顶掉人工补镜，人工决定仍要优先。
    const retryKeepsManualModel = { id: 'fixture-line-match', name: '重试配镜', model: 'fixture-line-match/2',
      async complete(input: { userPrompt: string }) {
        const body = JSON.parse(input.userPrompt) as {
          script: { lines: Array<{ lineIndex: number; text: string }> };
          materials: Array<{ code: string }>;
        };
        const available = new Set(body.materials.map(item => item.code));
        const preferred = (text: string): string => text.includes('开场动作') ? 'G1'
          : text.includes('坐得稳') ? 'G2' : text.includes('很稳当') ? 'G3' : 'G4';
        return { lines: body.script.lines.map(line => {
          const code = preferred(line.text);
          return { lineIndex: line.lineIndex, candidates: available.has(code) ? [{ code, score: 9 }] : [] };
        }) };
      },
    };
    const retried = await retryFormulaLineMatching(db, 'p', batchId, plan.planId,
      { requestKey: 'retry-keeps-manual', model: retryKeepsManualModel as never });
    assert.ok(retried.lines.every(line => line.status === 'matched'), '新版模型应实际为原缺口返回候选，以验证人工取段仍优先');
    assert.equal(retried.queued, true, '重试排了新的选片链');
    const replayed = await retryFormulaLineMatching(db, 'p', batchId, plan.planId,
      { requestKey: 'retry-keeps-manual', model: retryKeepsManualModel as never });
    assert.equal(replayed.queued, false, '重复点击重试不产生第二条链');
    await drain('retry-keeps-manual');

    const afterRetry = view();
    assert.notEqual(afterRetry.outputVersionId, currentView.outputVersionId, '重试匹配落了一条新成片版本');
    assert.equal(versionCount(), versionsBeforeRetry + 1, '重试匹配只产生一次新链');
    assert.equal(selectStages(), stagesBefore + 1, '重试匹配只写一条新的选片链');
    assert.equal(JSON.stringify(manualOf(afterRetry)), JSON.stringify(manualBefore),
      `人工片段的素材与入出点跨重试保留：重试把句子从缺口变成有候选也不能覆盖人工决定；`
      + `actual=${JSON.stringify(manualOf(afterRetry))} expected=${JSON.stringify(manualBefore)}`);
    for (const assetId of fillAssets) {
      const arrangement = JSON.parse((db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
        .get(afterRetry.outputVersionId!) as { arrangementJson: string }).arrangementJson) as {
        formula: { videoSources: Array<{ assetId: string; contentFingerprint: string }> } };
      assert.ok(arrangement.formula.videoSources.some(source => source.assetId === assetId),
        '人工补镜的素材进入新版本的成片依据，预览与导出仍能核验它');
    }
    assert.equal(afterRetry.shotGaps.length, 0, '人工补镜已覆盖的句子不再报缺口');
  }

  fs.mkdirSync(path.resolve('outputs/live-mixcut-manual-shot-recovery'), { recursive: true });
  fs.writeFileSync(path.resolve('outputs/live-mixcut-manual-shot-recovery/summary.json'), JSON.stringify({
    status: 'passed', gaps: 2, firstFillPersistedAfterRestart: true, secondFillSingleCheck: true,
    noDuplicateVersions: true, otherClipsUnchanged: true, manualRangeEnteredExport: true,
    mixedModeDraft: true,
  }, null, 2));
  console.log('手动补镜：逐处保存、重开读回、补齐后只续做一次、正式导出可见人工画面 全部通过');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  (await import('../lib/db.ts')).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
