import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
/** A23/A35: saved generation settings must reach each editable output, using its actual audio timings. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { spawnSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-output-packaging-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
process.env.CREATIVE_STUDIO_PACKAGING_DIR = path.resolve('packaging');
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
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchOutputArrangementView, applyBatchOutputClipEdit } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { defaultTextStyle } = await import('../lib/media-core/cover-domain.ts');
  const { OUTPUT_PRESETS } = await import('../lib/media-core/cover-types.ts');
  const { runFfmpeg, resolveFfprobePath } = await import('../lib/ffmpeg.ts');
  const { readFormulaTimeline } = await import('../lib/live-mixcut/formula/timeline-store.ts');
  const { materializeFormulaOutput } = await import('../lib/live-mixcut/formula/output-store.ts');
  const { initialFormulaPresentation } = await import('../lib/live-mixcut/formula/output-presentation.ts');
  const { PACKAGING_TEMPLATE_IDS } = await import('../lib/media-core/packaging-vars.ts');
  const { setBatchPlanReviews, readBatchPlanReview } = await import('../lib/live-mixcut/review.ts');
  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT,productName TEXT,sellingPointsJson TEXT,productCode TEXT);
    INSERT INTO projects VALUES ('p','包装验收','实拍椅','[{"title":"轻松擦洗"}]','TEST');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);
    CREATE TABLE final_edit_title_presets (id TEXT PRIMARY KEY,name TEXT,stylesByPresetJson TEXT);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run('实拍椅', 'p');
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  db.exec('CREATE TABLE final_edit_bgm_tracks (id TEXT PRIMARY KEY,relativePath TEXT,fileFingerprint TEXT,durationUs INTEGER,status TEXT)');
  const preset = { version: 2, stylesByPreset: Object.fromEntries(Object.entries(OUTPUT_PRESETS).map(([id, dimensions]) => [id, {
    primary: { ...defaultTextStyle('coverPrimary', dimensions.width), color: '#123456' },
    secondary: defaultTextStyle('coverSecondary', dimensions.width), framing: { scale: 1.4, offsetX: 0.2, offsetY: -0.1 },
  }])) };
  db.prepare('INSERT INTO final_edit_title_presets VALUES (?,?,?)').run('cover-one', '偏右构图', JSON.stringify(preset));
  const file = path.join(root, 'source.mp4'), voice = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=64x64:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', voice]);
  globalThis.fetch = async url => String(url).endsWith('/audio/speech')
    ? Response.json({ output: { audio: { data: fs.readFileSync(voice).toString('base64') } } })
    : Response.json({ words: [{ word: '轻松擦洗', start: 0.1, end: 0.9 }] });
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
  // 独立封面回归：补三份冻结素材（整体外观/全景体验/单人全景），已有分析带代表帧。
  // 它们只进入冻结素材池，不改脚本公式；默认选封面与只读推荐都从同一批事实计算。
  const wideOverallFile = path.join(root, 'wide-overall.mp4');
  const wideExperienceFile = path.join(root, 'wide-experience.mp4');
  const wideSingleFile = path.join(root, 'wide-single.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=64x64:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', wideOverallFile]);
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=64x64:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', wideExperienceFile]);
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=yellow:s=64x64:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', wideSingleFile]);
  const wideOverallAssetId = await registerManagedCopy(db, 'p', { sourcePath: wideOverallFile });
  const wideExperienceAssetId = await registerManagedCopy(db, 'p', { sourcePath: wideExperienceFile });
  const wideSingleAssetId = await registerManagedCopy(db, 'p', { sourcePath: wideSingleFile });
  const batchId = createBatchProduction(db, 'p', '统一包装和封面', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: 'G1_静物.mp4' });
  registerFormulaAssetBinding(db, 'p', batchId, { assetId: wideOverallAssetId, sourcePath: 'S1_整体外观_全平台_无人出镜.mp4' });
  registerFormulaAssetBinding(db, 'p', batchId, { assetId: wideExperienceAssetId, sourcePath: 'P2_全景_全平台_无人出镜.mp4' });
  registerFormulaAssetBinding(db, 'p', batchId, { assetId: wideSingleAssetId, sourcePath: 'P4_全景_全平台_单人出镜.mp4' });
  await seedFormulaMaterialAnalysis({ db }, 'p', batchId);
  const setCoverFrames = (id: string, frames: number[]) => {
    const fingerprint = (db.prepare('SELECT contentFingerprint FROM live_mixcut_assets WHERE id=?').get(id) as { contentFingerprint: string }).contentFingerprint;
    db.prepare(`UPDATE live_mixcut_formula_material_analysis
      SET analysisJson=json_set(analysisJson, '$.coverFrameTimesUs', json(?)) WHERE projectId='p' AND contentFingerprint=?`)
      .run(JSON.stringify(frames), fingerprint);
  };
  setCoverFrames(wideOverallAssetId, [0, 420_000, 1_100_000]);
  setCoverFrames(wideExperienceAssetId, [360_000]);
  setCoverFrames(wideSingleAssetId, [500_000]);
  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'], [12, '抖音', 1, 16, 'G1', '轻松擦洗。'],
  ]);
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: 4 });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: 4, excludedKeys: [] });
  const production = defaultFormulaProductionSettings();
  // This render contract explicitly exercises 9:16, independent of the UI default.
  production.outputPreset = '9x16';
  production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
  production.packaging = { mode: 'uniform', templateIds: ['overlay-minimal'] };
  production.cover = { mode: 'uniform', presetIds: ['cover-one'] };
  const settings = await saveFormulaSettings(db, 'p', batchId, { expectedInputRevision: 5, expectedSettingsRevision: 0,
    scriptsSessionId: imported.id, settings: { selections: [{ key: '1:2', copies: 2 }], bgm: { mode: 'none', trackIds: [] }, production } });
  const request = await createFormulaGenerationRequest(db, 'p', batchId, { requestKey: 'packaging', settingsId: settings.saved!.id, expectedInputRevision: 5 });
  // A queued request must not pick up a later edit to the project or preset library.
  db.prepare('DELETE FROM final_edit_title_presets WHERE id=?').run('cover-one');
  db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run('后来改名', 'p');
  await runPendingOnce({ db, workerId: 'packaging', concurrency: 2, executors: [createFormulaStageExecutor()], log: () => {} });
  const views = request.outputs.map(output => getBatchOutputArrangementView(db, 'p', batchId, output.planId));
  assert(views.every(view => view.outputVersionId), '排片完成后应有可编辑成片');
  for (const view of views) {
    assert.equal(view.packaging?.enabled, true, '生成成片必须采用第二步已选中的包装');
    assert.equal(view.packaging.template, 'overlay-minimal');
    assert.equal(view.packaging.varsOverrides?.title, '实拍椅');
    assert.deepEqual(view.coverFraming, { scale: 1.4, offsetX: 0.2, offsetY: -0.1 }, '采用生成时冻结的预设构图');
    assert.equal(view.coverTitle?.styles.primary.color, '#123456', '保存预设完整样式供关闭包装时使用');
    assert.equal(view.outputPreset, '9x16');
    assert.equal(view.coverAssetId, wideOverallAssetId, '默认封面仍按原 heuristic 选整体外观');
    assert.equal(view.coverTimeUs, 420_000, '默认封面仍取分析首个正数建议帧');
    const recommendations = view.coverRecommendations;
    assert(recommendations, 'arrangement GET carries read-only cover recommendations');
    const available = recommendations.candidates.filter(candidate => candidate.available);
    assert.deepEqual(available.slice(0, 2).map(candidate => candidate.assetId), [wideOverallAssetId, wideExperienceAssetId]);
    assert.equal(available[0]?.timeUs, 420_000);
    assert.match(available[0]?.reason ?? '', /整体外观/);
    assert.equal(available[1]?.timeUs, 360_000);
    assert.match(available[1]?.reason ?? '', /全景体验/);
    const single = recommendations.candidates.find(candidate => candidate.assetId === wideSingleAssetId);
    assert.equal(single?.available, true);
    assert.match(single?.reason ?? '', /单人／人物使用标注，降权/);
    assert(available.indexOf(single!) > available.indexOf(available[1]!), '单人全景体验排在干净整体外观/体验之后');
    const noFrame = recommendations.candidates.find(candidate => candidate.assetId === assetId);
    assert.equal(noFrame?.available, false, '无建议帧的在用素材不能被冒充可靠推荐');
    assert.equal(noFrame?.timeUs, null);
    assert.match(noFrame?.unavailableReason ?? '', /没有可用的封面建议帧/);
  }
  const readOnly = getBatchOutputArrangementView(db, 'p', batchId, views[1].planId);
  assert.deepEqual(readOnly.coverRecommendations, views[1].coverRecommendations, '只读读取不改写推荐顺序或时间');
  assert.deepEqual(readOnly.reviewContext, views[1].reviewContext, '推荐不进入审核上下文');
  assert.equal(readOnly.reviewContext?.issueSetHash, views[1].reviewContext?.issueSetHash);
  db.exec('SAVEPOINT cover_recommendation_manual');
  try {
    applyBatchOutputClipEdit(db, 'p', batchId, views[1].planId, { type: 'set_cover', assetId, timeUs: 500_000,
      framing: { scale: 1.5, offsetX: 0.1, offsetY: 0 },
      title: { ...views[1].coverTitle!, primary: '人工封面标题' },
      expectedEditRevision: views[1].editRevision, expectedOutputVersionId: views[1].outputVersionId! });
    const manual = getBatchOutputArrangementView(db, 'p', batchId, views[1].planId);
    assert.equal(manual.coverAssetId, assetId, '人工挑选的封面不被推荐覆盖');
    assert.equal(manual.coverTimeUs, 500_000);
    assert.equal(manual.coverTitle?.primary, '人工封面标题');
    assert.deepEqual(manual.coverFraming, { scale: 1.5, offsetX: 0.1, offsetY: 0 });
    assert.deepEqual(manual.coverRecommendations, views[1].coverRecommendations, '推荐列表本身只读且不随人工封面回滚');
    assert.equal(manual.outputPreset, '9x16', '推荐和人工封面都不改目标画幅');
    assert.equal(manual.reviewContext?.editRevision, views[1].editRevision + 1, '人工封面仍走既有编辑/重检门禁');
  } finally {
    db.exec('ROLLBACK TO cover_recommendation_manual; RELEASE cover_recommendation_manual');
  }
  applyBatchOutputClipEdit(db, 'p', batchId, views[0].planId, { type: 'move_audio_clip', track: 'narration',
    clipId: views[0].audioPlan!.clips[0].id, timelineStartUs: 1_000_000,
    expectedEditRevision: views[0].editRevision, expectedOutputVersionId: views[0].outputVersionId! });
  const moved = getBatchOutputArrangementView(db, 'p', batchId, views[0].planId);
  assert.deepEqual(getBatchOutputArrangementView(db, 'p', batchId, views[1].planId), views[1], '修改一份不能影响同脚本其他份');
  const timeline = readFormulaTimeline(db, 'p', batchId, views[0].planId);
  assert.equal(materializeFormulaOutput(db, 'p', batchId, timeline.stageId!, request), moved.outputVersionId);
  assert.deepEqual(getBatchOutputArrangementView(db, 'p', batchId, views[0].planId), moved, '恢复或重试不能重抽样式、花字标识或覆盖编辑');

  // A23's allocation seam uses fixed identities/seed, independent of UUIDs, worker order and database storage.
  assert(timeline.result?.status === 'planned');
  const plannedTimeline = timeline.result;
  const withTitles = structuredClone(request);
  const third = withTitles.outputs[0];
  third.scriptKey = '1:4';
  third.scriptNumber = '3';
  withTitles.input.presentationProject = {
    packagingTitle: '全实木床', packagingSubtitle: '全实木床',
    sellingPoints: ['全实木床', '加高床头', '齐边设计', '大板直拼'],
    coverTitles: { '3': { primary: '全实木床', secondary: '靠着看书更舒服' } },
  };
  const text = initialFormulaPresentation(withTitles, third.planId, 'timeline-fixture', plannedTimeline).packaging.varsOverrides;
  assert.equal(text?.subtitle, '靠着看书更舒服', '第三条脚本使用第三条文案，不能把表头算进脚本序号');
  assert.deepEqual([text?.point1, text?.point2, text?.point3], ['加高床头', '齐边设计', '大板直拼']);
  const { renderBatchOutputCover } = await import('../lib/live-mixcut/batch-renderer.ts');
  const edge = views[1];
  db.exec('SAVEPOINT cover_edge');
  applyBatchOutputClipEdit(db, 'p', batchId, edge.planId, { type: 'set_cover', assetId, timeUs: 1_999_999,
    expectedEditRevision: edge.editRevision, expectedOutputVersionId: edge.outputVersionId! });
  const edgeCover = await renderBatchOutputCover({ db, projectId: 'p', batchId, planId: edge.planId,
    batchVersionId: request.batchVersionId, outputVersionId: edge.outputVersionId! });
  assert.equal((await sharp(edgeCover.coverAbsolutePath).metadata()).format, 'jpeg', '旧版片尾前一微秒仍能生成封面');
  db.exec('ROLLBACK TO cover_edge; RELEASE cover_edge');
  const randomRequest = structuredClone(request);
  randomRequest.seed = 'fixed-presentation-acceptance';
  randomRequest.outputs = Array.from({ length: 16 }, (_, index) => ({ ...request.outputs[0], planId: `output-${index}`, copyIndex: index + 1 }));
  randomRequest.input.settings.settings.production.packaging = { mode: 'random', templateIds: [...PACKAGING_TEMPLATE_IDS] };
  randomRequest.input.settings.settings.production.cover = { mode: 'random', presetIds: ['cover-one', 'cover-two'] };
  const secondPreset = structuredClone(randomRequest.input.productionResources.covers[0]);
  secondPreset.id = 'cover-two'; secondPreset.name = '偏左构图';
  secondPreset.preset.stylesByPreset[production.outputPreset].framing = { scale: 1.8, offsetX: -0.3, offsetY: 0.1 };
  randomRequest.input.productionResources.covers.push(secondPreset);
  const allocation = randomRequest.outputs.map(output => initialFormulaPresentation(randomRequest, output.planId, 'timeline-fixture', plannedTimeline));
  assert.equal(new Set(allocation.map(item => item.packaging.template)).size, 4, '同脚本多份可独立采用四种已选包装');
  assert.equal(new Set(allocation.map(item => item.formulaPresentation.presetId)).size, 2, '同脚本多份可独立采用不同封面');
  for (const [index, output] of [...randomRequest.outputs.entries()].reverse()) {
    assert.deepEqual(initialFormulaPresentation(randomRequest, output.planId, 'timeline-fixture', timeline.result), allocation[index], '领取顺序和重试不能改变结果');
  }
  randomRequest.input.settings.settings.production.packaging = { mode: 'none', templateIds: [] };
  const noPackaging = initialFormulaPresentation(randomRequest, 'output-0', 'timeline-fixture', timeline.result);
  assert.equal(noPackaging.packaging.enabled, false);
  assert.deepEqual(noPackaging.cover, allocation[0].cover, '关闭包装仍应用封面，包装和封面分别分配');
  randomRequest.input.settings.settings.production.cover = { mode: 'default', presetIds: [] };
  assert.equal(initialFormulaPresentation(randomRequest, 'output-0', 'timeline-fixture', timeline.result).formulaPresentation.presetId, null);
  console.log('formula packaging: uniform/random/off, independent frozen covers, retry/edit isolation and actual audio cue timing passed');

  const currentPresentation = () => getBatchOutputArrangementView(db, 'p', batchId, views[0].planId);
  const beforeLock = currentPresentation();
  assert(!beforeLock.reviewContext?.issues.some(issue => issue.kind === 'range'),
    'the fixture explicitly confirms the new-rule range, so pending-range review is not fabricated');
  assert.throws(() => setBatchPlanReviews(db, 'p', batchId, { planIds: [beforeLock.planId], decision: 'approved' }), /所见版本|提醒信息/,
    '公式批次不接受缺少所见版本的旧确认调用');
  assert.equal(setBatchPlanReviews(db, 'p', batchId, { items: [{ planId: beforeLock.planId, ...beforeLock.reviewContext! }], decision: 'approved' }).results[0].status,
    'not_ready', '选片和声音已有草稿也不能绕过完整制作检查');
  assert.equal(setBatchPlanReviews(db, 'p', batchId, { items: [{ planId: beforeLock.planId, ...beforeLock.reviewContext! }], decision: 'rework' }).results[0].status, 'saved');
  const locked = applyBatchOutputClipEdit(db, 'p', batchId, beforeLock.planId, {
    type: 'set_presentation_lock', target: 'packaging', locked: true,
    expectedEditRevision: beforeLock.editRevision, expectedOutputVersionId: beforeLock.outputVersionId!,
  });
  assert.equal(locked.visualChanged, false, '锁定只保护后续分配，不改变画面或声音');
  assert.equal(locked.reviewCleared, false);
  assert.equal(readBatchPlanReview(db, 'p', batchId, beforeLock.planId).decision, 'rework');
  assert.equal(locked.editRevision, beforeLock.editRevision + 1, '旧窗口不能覆盖新的锁定');
  assert.deepEqual(currentPresentation().presentationLocks, { packaging: true, cover: false });
  assert.deepEqual(currentPresentation().packaging, beforeLock.packaging);
  assert.deepEqual(currentPresentation().audioPlan, beforeLock.audioPlan);
  const undoLock = applyBatchOutputClipEdit(db, 'p', batchId, beforeLock.planId, { type: 'restore_arrangement',
    expectedEditRevision: currentPresentation().editRevision, expectedOutputVersionId: beforeLock.outputVersionId!,
    snapshot: { ...beforeLock, musicTrackId: beforeLock.music.trackId, musicGainDb: beforeLock.music.gainDb,
      musicFadeInSec: beforeLock.music.fadeInSec, musicFadeOutSec: beforeLock.music.fadeOutSec,
      musicDucking: beforeLock.music.ducking, narrationGainDb: beforeLock.narration.gainDb } });
  for (const key of ['clips', 'audioPlan', 'music', 'packaging', 'coverTitle', 'coverFraming'] as const) {
    assert.deepEqual(currentPresentation()[key], beforeLock[key], `只撤销锁定不改 ${key}`);
  }
  assert.equal(undoLock.visualChanged, false, '只撤销锁定同样不改变成片内容');
  assert.equal(undoLock.reviewCleared, false);
  assert.deepEqual(currentPresentation().presentationLocks, { packaging: false, cover: false });
  assert.equal(readBatchPlanReview(db, 'p', batchId, beforeLock.planId).decision, 'rework');
  assert.throws(() => applyBatchOutputClipEdit(db, 'p', batchId, beforeLock.planId, {
    type: 'set_presentation_lock', target: 'packaging', locked: false,
    expectedEditRevision: beforeLock.editRevision, expectedOutputVersionId: beforeLock.outputVersionId!,
  }), /修改|修订/, '过期窗口不能取消锁定');
  const presentationEdit = (command: Parameters<typeof applyBatchOutputClipEdit>[4]) => {
    const current = currentPresentation();
    return applyBatchOutputClipEdit(db, 'p', batchId, current.planId, {
      expectedEditRevision: current.editRevision, expectedOutputVersionId: current.outputVersionId!, ...command,
    });
  };
  presentationEdit({ type: 'set_packaging', config: { ...currentPresentation().packaging!, template: 'overlay-journal',
    varsOverrides: { ...currentPresentation().packaging!.varsOverrides, title: '手动标题' } },
    expectedEditRevision: currentPresentation().editRevision, expectedOutputVersionId: currentPresentation().outputVersionId! });
  presentationEdit({ type: 'set_cover', assetId, timeUs: 500_000, framing: { scale: 1.8, offsetX: 0, offsetY: 0 },
    title: { ...currentPresentation().coverTitle!, primary: '手动封面标题' } });
  const manual = currentPresentation();
  assert.deepEqual(manual.presentationLocks, { packaging: true, cover: true }, '手动修改自动保护对应部分');
  assert.equal(presentationEdit({ type: 'reassign_presentation' }).changed, false, '已锁定两部分的成片全部跳过');
  assert.deepEqual(currentPresentation(), manual);
  presentationEdit({ type: 'set_presentation_lock', target: 'cover', locked: false });
  assert.equal(setBatchPlanReviews(db, 'p', batchId, { items: [{ planId: beforeLock.planId, ...currentPresentation().reviewContext! }], decision: 'rework' }).results[0].status, 'saved');
  const redistributed = presentationEdit({ type: 'reassign_presentation' });
  assert.equal(redistributed.visualChanged, true);
  assert.equal(redistributed.reviewCleared, true);
  assert.equal(readBatchPlanReview(db, 'p', batchId, beforeLock.planId).decision, null);
  assert.deepEqual(currentPresentation().packaging, manual.packaging, '重新分配封面不能改锁定的包装');
  assert.deepEqual(currentPresentation().coverFraming, { scale: 1.4, offsetX: 0.2, offsetY: -0.1 });
  assert.equal(currentPresentation().coverTitle?.primary, '手动封面标题', '重新分配样式不改手写文字');
  assert.equal(currentPresentation().coverTimeUs, 500_000, '重新分配预设不改选好的封面帧');
  presentationEdit({ type: 'set_presentation_lock', target: 'packaging', locked: false });
  presentationEdit({ type: 'reassign_presentation' });
  const reassigned = currentPresentation();
  assert.equal(reassigned.packaging?.template, 'overlay-minimal', '只从原冻结候选重新分配');
  assert.equal(reassigned.packaging.varsOverrides?.title, '手动标题');
  assert.deepEqual(reassigned.packaging.pointCues, manual.packaging?.pointCues, '重分配样式不重新提取或改花字时序');
  assert.deepEqual(reassigned.clips, manual.clips);
  assert.deepEqual(reassigned.audioPlan, manual.audioPlan);
  const siblingAfterManualCover = getBatchOutputArrangementView(db, 'p', batchId, views[1].planId);
  assert.deepEqual(siblingAfterManualCover.coverRecommendations, views[1].coverRecommendations, '改另一条成片的封面不改变推荐列表');
  assert.deepEqual({ ...siblingAfterManualCover, poolAssets: undefined }, { ...views[1], poolAssets: undefined },
    '修改一条成片的封面不改变同脚本另一份成片内容');
  assert.deepEqual(siblingAfterManualCover.poolAssets.find(asset => asset.assetId === wideOverallAssetId)?.coverUsedByPlanIds,
    [views[1].planId], '另一条成片仍使用自己的默认封面；批量池占用标记如实反映另一条的人工封面');
  presentationEdit({ type: 'restore_arrangement', snapshot: { ...manual,
    musicTrackId: manual.music.trackId, musicGainDb: manual.music.gainDb, musicFadeInSec: manual.music.fadeInSec,
    musicFadeOutSec: manual.music.fadeOutSec, musicDucking: manual.music.ducking, narrationGainDb: manual.narration.gainDb } });
  assert.deepEqual(currentPresentation().packaging, manual.packaging, '撤销恢复手改包装');
  assert.deepEqual(currentPresentation().coverTitle, manual.coverTitle);
  assert.deepEqual(currentPresentation().coverFraming, manual.coverFraming);
  assert.deepEqual(currentPresentation().presentationLocks, manual.presentationLocks, '整包撤销同时恢复锁定状态');

  // Exercise explicit random reassignment through saved requests and the public output edit/read boundary.
  db.prepare('INSERT INTO final_edit_title_presets VALUES (?,?,?)').run('cover-one', '偏右构图', JSON.stringify(preset));
  db.prepare('INSERT INTO final_edit_title_presets VALUES (?,?,?)').run(secondPreset.id, secondPreset.name, JSON.stringify(secondPreset.preset));
  const randomBatch = createBatchProduction(db, 'p', '随机重分配', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', randomBatch, { assetId, sourcePath: 'G1_静物.mp4' });
  await seedFormulaMaterialAnalysis({ db }, 'p', randomBatch);
  const randomImport = await createFormulaImportSession(db, 'p', randomBatch, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: 1 });
  confirmFormulaImportSession(db, 'p', randomBatch, randomImport.id, { expectedRevision: 1, excludedKeys: [] });
  const randomSettings = await saveFormulaSettings(db, 'p', randomBatch, { expectedInputRevision: 2, expectedSettingsRevision: 0,
    scriptsSessionId: randomImport.id, settings: { selections: [{ key: '1:2', copies: 2 }], bgm: { mode: 'none', trackIds: [] },
      production: { ...production, packaging: { mode: 'random', templateIds: [...PACKAGING_TEMPLATE_IDS] },
        cover: { mode: 'random', presetIds: ['cover-one', 'cover-two'] } } } });
  const randomSaved = await createFormulaGenerationRequest(db, 'p', randomBatch, { requestKey: 'random-presentation',
    settingsId: randomSettings.saved!.id, expectedInputRevision: 2 });
  db.prepare('DELETE FROM final_edit_title_presets').run();
  await runPendingOnce({ db, workerId: 'random-presentation', concurrency: 2, executors: [createFormulaStageExecutor()], log: () => {} });
  for (const output of randomSaved.outputs) {
    const original = getBatchOutputArrangementView(db, 'p', randomBatch, output.planId);
    db.prepare("UPDATE live_mixcut_output_versions SET arrangementJson=json_remove(arrangementJson,'$.presentationLocks') WHERE id=?")
      .run(original.outputVersionId); // legacy, never edited: still eligible for explicit allocation
    const before = getBatchOutputArrangementView(db, 'p', randomBatch, output.planId);
    const command = { type: 'reassign_presentation' as const, expectedEditRevision: before.editRevision,
      expectedOutputVersionId: before.outputVersionId! };
    applyBatchOutputClipEdit(db, 'p', randomBatch, output.planId, command);
    const after = getBatchOutputArrangementView(db, 'p', randomBatch, output.planId);
    assert.deepEqual(after.presentationLocks, { packaging: false, cover: false }, '旧未编辑成片重新分配后仍保持未锁定');
    assert.notEqual(after.packaging?.template, before.packaging?.template, '多个候选时显式重分配换一种模板');
    assert.notDeepEqual(after.coverFraming, before.coverFraming, '只有两个预设时换到另一种已冻结构图');
    assert.deepEqual(after.packaging?.pointCues, before.packaging?.pointCues);
    assert.deepEqual(after.audioPlan, before.audioPlan);
    assert.throws(() => applyBatchOutputClipEdit(db, 'p', randomBatch, output.planId, command), /修改|修订/, '重复旧请求不能再抽一次');
    assert.deepEqual(getBatchOutputArrangementView(db, 'p', randomBatch, output.planId), after, '重复读取不重新分配');
    assert.throws(() => applyBatchOutputClipEdit(db, 'another-project', randomBatch, output.planId, {
      ...command, expectedEditRevision: after.editRevision }), /不存在/);
    process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '0';
    assert.equal(setBatchPlanReviews(db, 'p', randomBatch, { items: [{ planId: output.planId, ...after.reviewContext! }], decision: 'rework' }).results[0].status,
      'saved', '独立应用的返工确认不受原宿主可选功能开关影响');
    assert.equal(getBatchOutputArrangementView(db, 'p', randomBatch, output.planId).editable, true);
    process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
    applyBatchOutputClipEdit(db, 'p', randomBatch, output.planId, { type: 'restore_arrangement',
      expectedEditRevision: after.editRevision, expectedOutputVersionId: after.outputVersionId!,
      snapshot: { ...before, musicTrackId: before.music.trackId, musicGainDb: before.music.gainDb,
        musicFadeInSec: before.music.fadeInSec, musicFadeOutSec: before.music.fadeOutSec,
        musicDucking: before.music.ducking, narrationGainDb: before.narration.gainDb } });
    const undone = getBatchOutputArrangementView(db, 'p', randomBatch, output.planId);
    applyBatchOutputClipEdit(db, 'p', randomBatch, output.planId, { ...command, expectedEditRevision: undone.editRevision });
    assert.notDeepEqual(getBatchOutputArrangementView(db, 'p', randomBatch, output.planId).coverFraming, undone.coverFraming,
      '撤销后再重分配应按当前实际封面选择另一预设，不能按旧分配标记判断');
  }
  console.log('formula presentation: locks, manual protection, independent reassignment, undo, frozen pools and stale/off/scope rejection passed');
  // A legacy edited output has no lock fields. Treat it conservatively until the user explicitly unlocks it.
  const legacyPlan = randomSaved.outputs[0].planId;
  const legacyBefore = getBatchOutputArrangementView(db, 'p', randomBatch, legacyPlan);
  db.prepare("UPDATE live_mixcut_output_versions SET arrangementJson=json_remove(arrangementJson,'$.presentationLocks') WHERE id=?")
    .run(legacyBefore.outputVersionId);
  const legacy = getBatchOutputArrangementView(db, 'p', randomBatch, legacyPlan);
  assert.deepEqual(legacy.presentationLocks, { packaging: true, cover: true }, '旧成片已有编辑时默认保护，不推断用户是否只改过声音');
  assert.equal(applyBatchOutputClipEdit(db, 'p', randomBatch, legacyPlan, { type: 'reassign_presentation',
    expectedEditRevision: legacy.editRevision, expectedOutputVersionId: legacy.outputVersionId! }).changed, false);

  // 3:4 独立封面：推荐是只读展示，真实渲染只看冻结封面输入；单封面与成片片头同源。
  {
    const { renderBatchOutputVersion, renderBatchOutputCover } = await import('../lib/live-mixcut/batch-renderer.ts');
    const { resolveCoverContractHash } = await import('../lib/live-mixcut/cover-contract.ts');
    db.exec('SAVEPOINT cover_3x4_render');
    try {
      const outputVersionId = views[1].outputVersionId!;
      const stored = db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?').get(outputVersionId) as { arrangementJson: string };
      const arrangement34 = JSON.parse(stored.arrangementJson) as Record<string, unknown>;
      arrangement34.preset = '3:4';
      arrangement34.cover = { ...(arrangement34.cover as Record<string, unknown>), framing: { scale: 1.25, offsetX: 0.12, offsetY: -0.08 } };
      db.prepare('UPDATE live_mixcut_output_versions SET arrangementJson=? WHERE id=?').run(JSON.stringify(arrangement34), outputVersionId);
      const view34 = getBatchOutputArrangementView(db, 'p', batchId, views[1].planId);
      assert.equal(view34.outputPreset, '3x4');
      assert.equal(view34.coverAssetId, wideOverallAssetId);
      assert.equal(view34.coverTimeUs, 420_000);
      assert.deepEqual(view34.coverFraming, { scale: 1.25, offsetX: 0.12, offsetY: -0.08 });
      assert.deepEqual(view34.clips, views[1].clips, '推荐与换画幅不重写正片片段');
      assert.deepEqual(view34.audioPlan, views[1].audioPlan, '推荐与换画幅不重写声音计划');
      const hash34 = resolveCoverContractHash(db, outputVersionId);
      const result = await renderBatchOutputVersion({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
        planId: views[1].planId, outputVersionId });
      assert.deepEqual([result.width, result.height, result.preset], [1080, 1440, '3:4']);
      const coverMeta = await sharp(result.coverAbsolutePath).metadata();
      assert.deepEqual([coverMeta.format, coverMeta.width, coverMeta.height], ['jpeg', 1080, 1440]);
      const coverStats = await sharp(result.coverAbsolutePath).stats();
      assert(coverStats.channels.some(channel => channel.stdev > 10), '3:4 封面实际渲染包装/标题，不是纯色底图');
      const standalone = await renderBatchOutputCover({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
        planId: views[1].planId, outputVersionId });
      assert.equal(standalone.coverContractHash, hash34);
      const standaloneMeta = await sharp(standalone.coverAbsolutePath).metadata();
      assert.deepEqual([standaloneMeta.format, standaloneMeta.width, standaloneMeta.height], ['jpeg', 1080, 1440]);
      const [videoCoverPixels, standalonePixels] = await Promise.all([
        sharp(result.coverAbsolutePath).removeAlpha().raw().toBuffer(),
        sharp(standalone.coverAbsolutePath).removeAlpha().raw().toBuffer(),
      ]);
      assert.deepEqual(standalonePixels, videoCoverPixels, '3:4 单独封面必须与成片片头像素一致，包含标题、构图和4%安全区之外的完整画面');
      const standaloneAgain = await renderBatchOutputCover({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
        planId: views[1].planId, outputVersionId });
      assert.equal(standaloneAgain.coverContractHash, hash34, '未改封面输入时封面契约哈希稳定');
      assert.equal(standaloneAgain.coverChecksum, standalone.coverChecksum, '未改封面输入时只重渲染同一封面像素');
      assert.deepEqual(await sharp(standaloneAgain.coverAbsolutePath).removeAlpha().raw().toBuffer(), standalonePixels);
      assert.equal(resolveCoverContractHash(db, outputVersionId), hash34, '渲染封面不改写封面输入或契约');
      assert.equal(getBatchOutputArrangementView(db, 'p', batchId, views[1].planId).outputPreset, '3x4', '只渲染封面不改 outputPreset');
    } finally {
      db.exec('ROLLBACK TO cover_3x4_render; RELEASE cover_3x4_render');
    }
  }

  if (process.argv.includes('--render') || process.argv.includes('--cover-only')) {
    const { renderBatchOutputVersion, renderBatchOutputCover } = await import('../lib/live-mixcut/batch-renderer.ts');
    const evidence = path.resolve('outputs/formula-output-packaging');
    fs.mkdirSync(evidence, { recursive: true });
    const renderView = () => getBatchOutputArrangementView(db, 'p', batchId, views[1].planId);
    const reports = [];
    const coverOnly = process.argv.includes('--cover-only');
    for (const template of PACKAGING_TEMPLATE_IDS) {
      if (coverOnly && template !== 'overlay-minimal') continue;
      const before = renderView();
      applyBatchOutputClipEdit(db, 'p', batchId, before.planId, { type: 'set_packaging',
        config: { ...before.packaging!, template }, expectedEditRevision: before.editRevision, expectedOutputVersionId: before.outputVersionId! });
      const current = renderView();
      if (coverOnly) {
        const standalone = await renderBatchOutputCover({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
          planId: current.planId, outputVersionId: current.outputVersionId! });
        const output = path.join(evidence, 'standalone-minimal.jpg');
        fs.copyFileSync(standalone.coverAbsolutePath, output);
        const titleStats = await sharp(output).extract({ left: 67, top: 160, width: 400, height: 80 }).stats();
        assert(titleStats.channels.some(channel => channel.stdev > 10), '单独封面必须在标题区域实际渲染包装主标题');
        console.log(`standalone cover: packaging title and frozen framing rendered at ${standalone.coverAbsolutePath}`);
        continue;
      }
      const result = await renderBatchOutputVersion({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
        planId: current.planId, outputVersionId: current.outputVersionId! });
      assert.equal(result.width, 1080); assert.equal(result.height, 1920); assert.equal(result.fps, 25);
      assert.equal(result.productionReady, template === 'overlay-minimal',
        '只有恢复到已检查的原始包装契约才保留就绪状态；其他模板不能冒充原检查结果');
      const countFile = path.join(root, 'frames.json'), errorFile = path.join(root, 'frames.stderr');
      const stdout = fs.openSync(countFile, 'w'), stderr = fs.openSync(errorFile, 'w');
      try {
        const counted = spawnSync(resolveFfprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
          '-show_entries', 'stream=nb_read_frames', '-of', 'json', result.videoAbsolutePath],
        { stdio: ['ignore', stdout, stderr], windowsHide: true, timeout: 60_000 });
        assert.equal(counted.status, 0, fs.readFileSync(errorFile, 'utf8'));
      } finally { fs.closeSync(stdout); fs.closeSync(stderr); }
      const frames = Number(JSON.parse(fs.readFileSync(countFile, 'utf8')).streams[0].nb_read_frames);
      assert.equal(frames, 70, '两秒正文与20帧封面，包装不延长底片');
      const coverStats = await sharp(result.coverAbsolutePath).stats();
      assert(coverStats.channels.some(channel => channel.stdev > 10), '纯蓝底片上必须实际合成包装内容');
      const standaloneCover = await renderBatchOutputCover({ db, projectId: 'p', batchId, batchVersionId: request.batchVersionId,
        planId: current.planId, outputVersionId: current.outputVersionId! });
      const [expectedPixels, standalonePixels] = await Promise.all([
        sharp(result.coverAbsolutePath).removeAlpha().raw().toBuffer(),
        sharp(standaloneCover.coverAbsolutePath).removeAlpha().raw().toBuffer(),
      ]);
      assert.deepEqual(standalonePixels, expectedPixels, '单独导出封面必须与成片片头保持相同构图和包装标题');
      fs.copyFileSync(result.videoAbsolutePath, path.join(evidence, `${template}.mp4`));
      fs.copyFileSync(result.coverAbsolutePath, path.join(evidence, `${template}.jpg`));
      await runFfmpeg(['-y', '-ss', '1.4', '-i', result.videoAbsolutePath, '-frames:v', '1', path.join(evidence, `${template}-body.png`)]);
      reports.push({ template, width: result.width, height: result.height, fps: result.fps, frames, durationUs: result.durationUs,
        videoChecksum: result.videoChecksum, coverChecksum: result.coverChecksum, packaging: current.packaging, framing: current.coverFraming });
      console.log(`${template}: generated formula output rendered with packaging and cover at 1080x1920 / 25fps`);
    }
    if (!coverOnly) fs.writeFileSync(path.join(evidence, 'summary.json'), JSON.stringify(reports, null, 2));
  }
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  const { closeDb } = await import('../lib/db.ts');
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
