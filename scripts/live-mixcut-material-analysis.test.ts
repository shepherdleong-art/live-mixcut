import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

// 内存里的数据库 + 假的视觉服务：不调用任何真实模型。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-analysis-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'workbench.db'));
try {
  assert.equal(path.resolve(db.name), path.join(root, 'workbench.db'));
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','画面分析');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { readLiveMixcutAppliedVersions } = await import('../lib/live-mixcut/schema.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes, saveFormulaMaterialNote } =
    await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { formulaMaterialAnalysisGap, listFormulaMaterialAnalyses, pickFormulaUsableRange, saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  // 假视觉服务按现行方法给结果；没有 method 的是旧方法的分析。
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, []);
  assert.deepEqual(readLiveMixcutAppliedVersions(db), [1], '画面分析表在唯一精简 v1 里');

  async function video(name: string, color: string, seconds = 3) {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  const batchA = createBatchProduction(db, 'p', '第一批', undefined, { planningMode: 'formula' });
  const red = await video('red.mp4', 'red');
  const orange = await video('orange.mp4', 'orange');
  const green = await video('green.mp4', 'green');
  const purple = await video('purple.mp4', 'purple');
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: red, sourcePath: '素材/G1_正面.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: orange, sourcePath: '素材/G1_另一份.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: green, sourcePath: '素材/P2_细节.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: purple, sourcePath: '素材/VO1_口播_“这款真舒服。”.mp4' });
  const calls: string[] = [];
  const vision = { id: 'fake-vision', name: '假视觉', model: 'fake-vision/1', analyze: async (input: { assetId: string }) => {
    calls.push(input.assetId);
    return {
      method, durationUs: 3_000_000,
      summary: input.assetId === green ? '金属脚细节' : '沙发正面全景',
      sellingPoints: ['易清洁'], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 500_000, qualityScore: 0.3 }, { startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 1_000_000, description: '客厅里的沙发', labels: [], qualityScore: 0.8 }],
      folders: input.assetId === purple ? ['speech_opening'] : [],
    };
  } };
  let notes = readFormulaMaterialNotes(db, 'p', batchA);
  notes = await organizeFormulaMaterialNotes(db, 'p', batchA, { expectedRevision: notes.revision }, vision);
  // 口播镜头也补画面观察，目的是取得用途；取段仍按原声。
  assert.deepEqual([...calls].sort(), [red, orange, green, purple].sort(), '每段可用素材只分析一次，口播镜头也补视觉观察');
  assert.equal(notes.run?.succeeded, 4, '口播镜头由程序底稿完成，也算这一步做完');
  assert.equal(notes.run?.total, 4);
  assert.deepEqual(notes.run?.progress.organize, { total: 4, done: 4, failed: 0 });
  assert.deepEqual(notes.run?.progress.video, { total: 4, done: 4, failed: 0 });
  assert(notes.items.find(item => item.voiceOver)?.analysis, '口播也保存画面观察');
  assert.deepEqual(notes.items.find(item => item.voiceOver)?.folders, ['speech_opening']);
  const first = notes.items.find(item => item.source.assetId === red && item.logicalCode === 'G1')!;
  assert.equal(first.analysis?.usableInUs, 1_000_000);
  assert.equal(first.analysis?.usableOutUs, 2_000_000);
  assert.equal(first.analysis?.description, '沙发正面全景');
  assert.equal(first.profile?.provenance.analysisId, first.analysis?.id, '说明记录用的是哪次画面分析');
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, 4);

  // 同一任务新建批次：同一段素材按内容指纹复用，一次模型都不调。
  const batchB = createBatchProduction(db, 'p', '第二批', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', batchB, { assetId: red, sourcePath: '素材/G1_正面.mp4' });
  registerFormulaAssetBinding(db, 'p', batchB, { assetId: green, sourcePath: '素材/P2_细节.mp4' });
  let notesB = readFormulaMaterialNotes(db, 'p', batchB);
  notesB = await organizeFormulaMaterialNotes(db, 'p', batchB, { expectedRevision: notesB.revision }, vision);
  assert.equal(calls.length, 4, '换批次不重复分析同一段素材');
  assert.equal(notesB.run?.succeeded, 2, '复用的分析照样写成这一批的说明');
  assert(notesB.items.every(item => item.profile && item.analysis));
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batchB).missingSources, 0);

  // 文件内容变了就是新素材，要重新分析；生成前检查拦在这里，并写明还差几段。
  const batchC = createBatchProduction(db, 'p', '第三批', undefined, { planningMode: 'formula' });
  const blue = await video('blue.mp4', 'blue');
  const bindingC = registerFormulaAssetBinding(db, 'p', batchC, { assetId: blue, sourcePath: '素材/G1_新版本.mp4' });
  registerFormulaAssetBinding(db, 'p', batchC, { assetId: red, sourcePath: '素材/VO1_口播_“这款真舒服。”.mp4' });
  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '抖音', 2, 6, 'G1 VO1', '这款真舒服。'],
  ]);
  const scriptsRevision = readFormulaMaterialNotes(db, 'p', batchC).revision;
  const scripts = await createFormulaImportSession(db, 'p', batchC, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: scriptsRevision });
  confirmFormulaImportSession(db, 'p', batchC, scripts.id, { expectedRevision: scriptsRevision, excludedKeys: [] });
  const gap = formulaMaterialAnalysisGap(db, 'p', batchC);
  assert.deepEqual(gap.missingCodes, ['G1', 'VO1'],
    '旧画面结果和旧口播资料都还没有新版本化边界');
  assert.equal(gap.missingSources, 2);
  const revision = readFormulaMaterialNotes(db, 'p', batchC).revision;
  const narration = defaultFormulaProductionSettings();
  narration.audio = { mode: 'narration', tts: null }; narration.packaging = { mode: 'none', templateIds: [] };
  const settings = await saveFormulaSettings(db, 'p', batchC, { expectedInputRevision: revision, expectedSettingsRevision: 0,
    scriptsSessionId: scripts.id, settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production: narration } });
  await assert.rejects(() => createFormulaGenerationRequest(db, 'p', batchC, { requestKey: 'blocked', settingsId: settings.saved!.id,
    expectedInputRevision: revision }), /还有 2 段素材缺画面分析或有效片段（G1、VO1）.*分析素材/);
  saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: bindingC.contentFingerprint, analysis: await vision.analyze({ assetId: blue }),
    provider: { id: 'fake-vision', name: '假视觉', model: 'fake-vision/1' } });
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batchC).missingSources, 2,
    '普通画面观察不是 Luna 边界；G1 和 VO1 仍等待新边界或人工范围');
  await saveFormulaMaterialDetails(db, 'p', batchC, {
    assetId: blue, range: { expectedRevision: 0, inUs: 500_000, outUs: 2_500_000 },
  });
  await saveFormulaMaterialDetails(db, 'p', batchC, {
    assetId: red, range: { expectedRevision: 0, inUs: 500_000, outUs: 2_500_000 },
  });
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batchC).missingSources, 0,
    '人工范围可直接满足旧口播素材的边界缺口');
  const readyRevision = readFormulaSettings(db, 'p', batchC).inputRevision;
  const request = await createFormulaGenerationRequest(db, 'p', batchC, { requestKey: 'ready', settingsId: settings.saved!.id,
    expectedInputRevision: readyRevision });
  assert.equal(request.outputs.length, 1, '分析齐了才能生成');

  // 有效片段取画质最好的一段；分数一样取更长的一段。
  const rangesOf = (list: Array<{ startUs: number; endUs: number; qualityScore: number }>) => ({ summary: '', sellingPoints: [],
    semanticTags: [], qualityIssues: [], coverFrameTimesUs: [], usableRanges: list, scenes: [] });
  assert.deepEqual(pickFormulaUsableRange(await vision.analyze({ assetId: red })), { inUs: 600_000, outUs: 2_500_000 });
  assert.deepEqual(pickFormulaUsableRange(rangesOf([{ startUs: 0, endUs: 1_000_000, qualityScore: 0.5 },
    { startUs: 2_000_000, endUs: 4_000_000, qualityScore: 0.5 }])), { inUs: 2_000_000, outUs: 4_000_000 });
  assert.equal(pickFormulaUsableRange(rangesOf([])), null, '没有合法区间时不再伪造 0 秒区间');

  // 分析入口不再按选中脚本收窄：没有脚本或未被选中的素材也补资料。
  const batchF = createBatchProduction(db, 'p', '第六批', undefined, { planningMode: 'formula' });
  const navy = await video('navy.mp4', 'navy');
  const lime = await video('lime.mp4', 'lime');
  registerFormulaAssetBinding(db, 'p', batchF, { assetId: navy, sourcePath: '素材/G3_选中.mp4' });
  registerFormulaAssetBinding(db, 'p', batchF, { assetId: lime, sourcePath: '素材/P7_没选中.mp4' });
  const bookF = new ExcelJS.Workbook();
  bookF.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '抖音', 1, 3, 'G3', '这件真好看。'],
    [2, '抖音', 1, 3, 'P7', '这条不做了。'],
  ]);
  const revisionF = readFormulaMaterialNotes(db, 'p', batchF).revision;
  const scriptsF = await createFormulaImportSession(db, 'p', batchF, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await bookF.xlsx.writeBuffer()), expectedRevision: revisionF });
  confirmFormulaImportSession(db, 'p', batchF, scriptsF.id, { expectedRevision: revisionF, excludedKeys: [] });
  let notesF = readFormulaMaterialNotes(db, 'p', batchF);
  assert.deepEqual(notesF.analysisScope, { codes: null, basis: 'all-materials' }, '有没有脚本都按整池素材分析');
  const settingsF = await saveFormulaSettings(db, 'p', batchF, { expectedInputRevision: readFormulaMaterialNotes(db, 'p', batchF).revision,
    expectedSettingsRevision: 0, scriptsSessionId: scriptsF.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] } } });
  assert.equal(settingsF.saved!.settings.selections.length, 1);
  notesF = readFormulaMaterialNotes(db, 'p', batchF);
  assert.deepEqual(notesF.analysisScope, { codes: null, basis: 'all-materials' }, '选中脚本也不缩小分析入口');
  assert.equal(notesF.items.find(item => item.source.assetId === navy)?.inScope, true);
  assert.equal(notesF.items.find(item => item.source.assetId === lime)?.inScope, true, '未被选中脚本引用的素材仍在分析范围内');
  const callsF: string[] = [];
  const visionF = { id: 'scope-vision', name: '范围视觉', model: 'scope/1', analyze: async (input: { assetId: string }) => {
    callsF.push(input.assetId);
    return { method, summary: '深蓝沙发', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 0.7 }], scenes: [], folders: [] };
  } };
  notesF = await organizeFormulaMaterialNotes(db, 'p', batchF, { expectedRevision: notesF.revision }, visionF);
  assert.deepEqual([...callsF].sort(), [navy, lime].sort(), '整池素材都分析，不只选中脚本用到的编号');
  assert.equal(notesF.run?.total, 2);
  assert.equal(notesF.run?.succeeded, 2);
  assert.equal(notesF.items.find(item => item.source.assetId === lime)?.analysis !== null, true);
  assert.deepEqual(readFormulaSettings(db, 'p', batchF).materialAnalysis.missingCodes, ['G3'],
    '生成前检查仍只看要生成脚本的缺口；普通画面观察尚未形成新边界');

  // 上游偶发抖动：第一次失败、第二次成功，这条照常算分析好了，并且只算成功一次。
  const batchD = createBatchProduction(db, 'p', '第四批', undefined, { planningMode: 'formula' });
  const teal = await video('teal.mp4', 'teal');
  registerFormulaAssetBinding(db, 'p', batchD, { assetId: teal, sourcePath: '素材/P9_抖动.mp4' });
  let flakyCalls = 0;
  const flaky = { id: 'flaky-vision', name: '抖动视觉', model: 'flaky/1', analyze: async () => {
    flakyCalls += 1;
    if (flakyCalls === 1) throw new Error('upstream 503 service unavailable');
    return { method, summary: '抖动后成功', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 0.6 }], scenes: [], folders: [] };
  } };
  let notesD = readFormulaMaterialNotes(db, 'p', batchD);
  notesD = await organizeFormulaMaterialNotes(db, 'p', batchD, { expectedRevision: notesD.revision }, flaky);
  assert.equal(flakyCalls, 2, '失败一次会再试一次');
  assert.equal(notesD.run?.succeeded, 1, '重试成功后这条素材算分析好了');
  assert.deepEqual(notesD.run?.errors, [], '重试成功不留失败记录');
  assert.equal(notesD.items[0].analysis?.description, '抖动后成功');

  // 两次都失败：失败记录要写清上游原话，不能只留一句「请检查模型配置」。
  const batchE = createBatchProduction(db, 'p', '第五批', undefined, { planningMode: 'formula' });
  const brown = await video('brown.mp4', 'brown');
  registerFormulaAssetBinding(db, 'p', batchE, { assetId: brown, sourcePath: '素材/P10_必失败.mp4' });
  let brokenCalls = 0;
  const broken = { id: 'broken-vision', name: '失败视觉', model: 'broken/1', analyze: async () => {
    brokenCalls += 1;
    throw new Error('503 upstream service unavailable');
  } };
  let notesE = readFormulaMaterialNotes(db, 'p', batchE);
  notesE = await organizeFormulaMaterialNotes(db, 'p', batchE, { expectedRevision: notesE.revision }, broken);
  assert.equal(brokenCalls, 2, '非限流的瞬时失败只再试一次，不会无限重试');
  assert.equal(notesE.run?.state, 'failed');
  assert.match(notesE.run!.errors[0].message, /模型分析失败：.*503 upstream service unavailable.*/,
    '失败记录写明上游原话，才分得清限流、额度还是配置');
  assert.equal(notesE.run!.errors[0].stage, 'video');

  // 旧方法（按画质挑有效片段、从 0 秒起）的分析等同于没分析：生成前检查拦住，分析画面重做并替换旧结果。
  const batchG = createBatchProduction(db, 'p', '第七批', undefined, { planningMode: 'formula' });
  const olive = await video('olive.mp4', 'olive', 3);
  const bindingG = registerFormulaAssetBinding(db, 'p', batchG, { assetId: olive, sourcePath: '素材/P11_模特端正落座.mp4' });
  const old = saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: bindingG.contentFingerprint,
    analysis: { summary: '旧分析', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 3_000_000, qualityScore: 0.9 }], scenes: [] },
    provider: { id: 'old-vision', name: '旧视觉', model: 'old/1' } });
  assert.equal(old.usableInUs, 0);
  assert.equal(listFormulaMaterialAnalyses(db, 'p').has(bindingG.contentFingerprint), false, '旧方法的分析不算');
  const bookG = new ExcelJS.Workbook();
  bookG.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '抖音', 1, 3, 'P11', '一坐下去就很软。'],
  ]);
  const revisionG = readFormulaMaterialNotes(db, 'p', batchG).revision;
  const scriptsG = await createFormulaImportSession(db, 'p', batchG, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await bookG.xlsx.writeBuffer()), expectedRevision: revisionG });
  confirmFormulaImportSession(db, 'p', batchG, scriptsG.id, { expectedRevision: revisionG, excludedKeys: [] });
  assert.deepEqual(formulaMaterialAnalysisGap(db, 'p', batchG).missingCodes, ['P11'], '旧方法的分析要重做，生成前检查拦住');
  let notesG = readFormulaMaterialNotes(db, 'p', batchG);
  assert.equal(notesG.items[0].analysis?.legacy, true, '旧方法的分析只保留说明和缓存观察，不再当作现行边界');
  assert.deepEqual([notesG.items[0].analysis?.usableInUs, notesG.items[0].analysis?.usableOutUs], [0, 0],
    '旧方法不能继续提供有效片段');
  assert.equal(notesG.items[0].needsModel, true, '显式分析仍要补现行正片边界');
  const sourceNameG = notesG.items[0].sourceName;
  const seenNames: Array<string | null | undefined> = [];
  const actionVision = { id: 'action-vision', name: '打点视觉', model: 'action/1',
    analyze: async (input: { sourceName?: string | null }) => {
      seenNames.push(input.sourceName);
      return { method, durationUs: 3_000_000, summary: '模特坐到沙发上', sellingPoints: [], semanticTags: [], qualityIssues: [],
        coverFrameTimesUs: [], usableRanges: [{ startUs: 1_250_000, endUs: 2_875_000, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: 3_000_000, description: '开始坐下', labels: [], qualityScore: 1 }], folders: [] };
    } };
  notesG = await organizeFormulaMaterialNotes(db, 'p', batchG, { expectedRevision: notesG.revision }, actionVision);
  assert.deepEqual(seenNames, [sourceNameG], '原始文件名交给模型：它写着这段素材想拍什么');
  const replaced = notesG.items[0].analysis!;
  assert.equal(replaced.usableInUs, 1_000_000, '有效片段改用首尾一秒规则');
  assert.equal(replaced.usableOutUs, 2_000_000);
  assert.equal(replaced.durationUs, 3_000_000, '素材时长用探测到的，不用有效片段的结尾');
  assert.notEqual(replaced.id, old.id);
  assert.equal(notesG.items[0].profile?.provenance.analysisId, replaced.id);
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batchG).missingSources, 1,
    '仅重新跑旧视觉方法仍未完成 Luna 边界');
  const again = saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: bindingG.contentFingerprint,
    analysis: { ...await actionVision.analyze({}), usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }] },
    provider: { id: 'action-vision', name: '打点视觉', model: 'action/1' } });
  assert.equal(again.id, replaced.id, '同一方法的分析只留第一份');
  assert.equal(again.usableInUs, 1_000_000);

  // 一键分析：先由程序读文件名和素材表写底稿，再把画面分析按字段并进去。
  const { usableMaterialNote } = await import('../lib/live-mixcut/formula/material-content.ts');
  const { mapFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const batchH = createBatchProduction(db, 'p', '第八批', undefined, { planningMode: 'formula' });
  const sand = await video('sand.mp4', 'gold');
  const bindingH = registerFormulaAssetBinding(db, 'p', batchH, { assetId: sand, sourcePath: '素材/G5_整体外观_无人出镜_“这款真软”.mp4' });
  mapFormulaAssetBinding(db, 'p', batchH, bindingH.id, { logicalCode: 'G6', expectedRevision: getFormulaCollection(db, 'p', batchH)!.revision });
  const slate = await video('slate.mp4', 'gray');
  const otherH = registerFormulaAssetBinding(db, 'p', batchH, { assetId: slate, sourcePath: '素材/G7_细节.mp4' });
  const materialsH = new ExcelJS.Workbook();
  materialsH.addWorksheet('素材').addRows([
    ['逻辑编号', '画面描述', '卖点', '动作', '类别', '口播台词', '是否全景', '网盘路径', '下载链接'],
    ['G6', '表格：布艺沙发正面', '易清洁，耐用', '坐下', '家具', '另一句台词', '否', 'D:\\原片\\G6.mp4', 'https://files.invalid/G6'],
  ]);
  const revisionH = readFormulaMaterialNotes(db, 'p', batchH).revision;
  const materialsSessionH = await createFormulaImportSession(db, 'p', batchH, { kind: 'materials', filename: '素材.xlsx',
    bytes: Buffer.from(await materialsH.xlsx.writeBuffer()), expectedRevision: revisionH });
  confirmFormulaImportSession(db, 'p', batchH, materialsSessionH.id, { expectedRevision: revisionH, excludedKeys: [] });
  let notesH = readFormulaMaterialNotes(db, 'p', batchH);
  assert(notesH.defaultSelection.includes(bindingH.id), '默认勾选选中脚本用到的可用素材');
  assert(notesH.defaultSelection.includes(otherH.id));
  const callsH: string[] = [];
  const contextsH: Array<{ logicalCode?: string | null; materialFields?: Record<string, string> }> = [];
  const visionH = { id: 'merge-vision', name: '合并视觉', model: 'merge/1',
    analyze: async (input: { assetId: string; logicalCode?: string | null; materialFields?: Record<string, string> }) => {
    callsH.push(input.assetId);
    contextsH.push({ logicalCode: input.logicalCode, materialFields: input.materialFields });
    return { method, summary: '画面：布艺沙发正面', sellingPoints: ['易清洁', '可拆洗'], semanticTags: [], qualityIssues: [],
      coverFrameTimesUs: [], usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }],
      scenes: [{ startUs: 0, endUs: 1_000_000, description: '坐下试试', labels: [], qualityScore: 1 }],
      folders: ['selling_process'] };
  } };
  notesH = await organizeFormulaMaterialNotes(db, 'p', batchH, { expectedRevision: notesH.revision, bindingIds: [bindingH.id] }, visionH);
  assert.deepEqual(callsH, [sand], '显式选择只分析勾选的素材');
  assert.equal(notesH.items.find(item => item.bindingId === otherH.id)?.profile, null, '没勾选的素材不写说明');
  assert.equal(notesH.run?.total, 1);
  assert.deepEqual(notesH.run?.progress.organize, { total: 1, done: 1, failed: 0 });
  assert.deepEqual(notesH.run?.progress.video, { total: 1, done: 1, failed: 0 });
  const merged = notesH.items.find(item => item.bindingId === bindingH.id)!;
  assert.equal(merged.profile?.content.description, '画面：布艺沙发正面', '画面说明优先');
  assert.equal(merged.profile?.content.category, '家具', '类别来自程序底稿');
  assert.equal(merged.profile?.content.speech, 'yes', '素材表有计划台词时底稿明确为口播');
  assert.deepEqual(merged.profile?.content.sellingPoints, ['易清洁', '可拆洗', '耐用'], '画面与底稿卖点合并去重');
  assert.deepEqual(merged.profile?.content.actions, ['坐下试试', '坐下'], '画面与底稿动作合并去重');
  assert.equal(merged.profile?.content.conflicts?.length, 3, '只比对编号、口播台词、全景标记三种结构化冲突');
  assert.equal(merged.profile?.provenance.visualObservation, true);
  assert.equal(usableMaterialNote(merged), true, '画面成功后冲突只提示，不挡自动选片');
  assert(merged.profile?.content.evidence.some(item => item.source === 'material_table' && item.field === 'category'));
  assert.deepEqual(contextsH, [{ logicalCode: 'G6', materialFields: merged.source.table?.fields }]);
  assert.equal(contextsH[0].materialFields?.['网盘路径'], undefined, '文件路径不交给画面模型');
  assert.equal(contextsH[0].materialFields?.['下载链接'], undefined, '下载链接不交给画面模型');
  assert(!Object.values(contextsH[0].materialFields ?? {}).some(value => value.includes('程序整理')), '程序底稿不交给画面模型');
  notesH = await organizeFormulaMaterialNotes(db, 'p', batchH,
    { expectedRevision: notesH.revision, bindingIds: [bindingH.id] }, null);
  assert.equal(callsH.length, 1, '画面全部命中缓存时不调用模型');
  assert.equal(notesH.run?.providers.vision, null, '全缓存运行不要求视觉模型');

  // 口播也补画面观察；同时保留「只有程序底稿时冲突仍挡自动选片」的字段级规则。
  const batchI = createBatchProduction(db, 'p', '第九批', undefined, { planningMode: 'formula' });
  const khaki = await video('khaki.mp4', 'khaki');
  const bindingI = registerFormulaAssetBinding(db, 'p', batchI, { assetId: khaki, sourcePath: '素材/VO9_口播_“这句”.mp4' });
  mapFormulaAssetBinding(db, 'p', batchI, bindingI.id, { logicalCode: 'VO10', expectedRevision: getFormulaCollection(db, 'p', batchI)!.revision });
  const materialsI = new ExcelJS.Workbook();
  materialsI.addWorksheet('素材').addRows([
    ['逻辑编号', '画面描述', '口播台词'],
    ['VO10', '表格口播描述', '另一句'],
  ]);
  const revisionI = readFormulaMaterialNotes(db, 'p', batchI).revision;
  const materialsSessionI = await createFormulaImportSession(db, 'p', batchI, { kind: 'materials', filename: '素材.xlsx',
    bytes: Buffer.from(await materialsI.xlsx.writeBuffer()), expectedRevision: revisionI });
  confirmFormulaImportSession(db, 'p', batchI, materialsSessionI.id, { expectedRevision: revisionI, excludedKeys: [] });
  let notesI = readFormulaMaterialNotes(db, 'p', batchI);
  const voiceVision = { id: 'voice-vision', name: '口播视觉', model: 'voice/1', analyze: async () => ({
    method, summary: '人物对镜头说话', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }], scenes: [], folders: ['speech_opening'],
  }) };
  notesI = await organizeFormulaMaterialNotes(db, 'p', batchI, { expectedRevision: notesI.revision }, voiceVision);
  assert.equal(notesI.run?.providers.vision?.id, 'voice-vision', '纯口播也补用途所需的视觉观察');
  const observed = notesI.items.find(item => item.bindingId === bindingI.id)!;
  assert.equal(observed.profile?.provenance.visualObservation, true);
  assert(Boolean(observed.profile?.content.conflicts?.length));
  assert.equal(usableMaterialNote(observed), true, '画面成功后冲突只提示，口播也可以进入后续取用');
  assert.equal(notesI.run?.succeeded, 1);
  assert.deepEqual(notesI.run?.progress.video, { total: 1, done: 1, failed: 0 });
  const { buildFormulaMaterialDraft, formulaMaterialDraftProvenance } = await import('../lib/live-mixcut/formula/material-draft.ts');
  const draft = buildFormulaMaterialDraft({
    filename: observed.sourceName, filenameCode: observed.source.filenameCode, logicalCode: observed.logicalCode,
    voiceOver: true, voLine: observed.source.voLine, wide: observed.source.wide,
    wideExperience: observed.source.wideExperience, fields: observed.source.table?.fields ?? {},
  });
  assert.equal(usableMaterialNote({ ...observed, analysis: null,
    profile: { id: 'draft', revision: 1, inputFingerprint: observed.inputFingerprint, origin: 'ai',
      provenance: formulaMaterialDraftProvenance(), content: draft, manualFields: [] } }), false, '只有程序底稿时冲突仍挡自动选片');

  // 只人工改说明时，后续 AI 仍能补齐未人工改过的类别、卖点和动作。
  const batchJ = createBatchProduction(db, 'p', '第十批', undefined, { planningMode: 'formula' });
  const cocoa = await video('cocoa.mp4', 'saddlebrown');
  const bindingJ = registerFormulaAssetBinding(db, 'p', batchJ, { assetId: cocoa, sourcePath: '素材/G8_沙发细节.mp4' });
  const materialsJ = new ExcelJS.Workbook();
  materialsJ.addWorksheet('素材').addRows([
    ['逻辑编号', '画面描述', '类别', '卖点', '动作'],
    ['G8', '表格里的沙发细节', '家具', '表格卖点', '坐下'],
  ]);
  const revisionJ = readFormulaMaterialNotes(db, 'p', batchJ).revision;
  const materialsSessionJ = await createFormulaImportSession(db, 'p', batchJ, { kind: 'materials', filename: '素材.xlsx',
    bytes: Buffer.from(await materialsJ.xlsx.writeBuffer()), expectedRevision: revisionJ });
  confirmFormulaImportSession(db, 'p', batchJ, materialsSessionJ.id, { expectedRevision: revisionJ, excludedKeys: [] });
  const beforeDetails = readFormulaMaterialView(db, 'p', batchJ).items.find(item => item.assetId === cocoa)!;
  await saveFormulaMaterialDetails(db, 'p', batchJ, {
    assetId: cocoa,
    // 旧页提交整份内容；只有说明真的变了，其余字段不能因为同值提交被锁住。
    profile: { bindingId: bindingJ.id, expectedProfileId: null, description: '人工只改说明',
      category: beforeDetails.category, sellingPoints: beforeDetails.sellingPoints, actions: beforeDetails.actions },
  });
  const partial = readFormulaMaterialNotes(db, 'p', batchJ).items.find(item => item.bindingId === bindingJ.id)!;
  assert.deepEqual(partial.profile?.manualFields, ['description']);
  const fillVision = { id: 'fill-vision', name: '补齐视觉', model: 'fill/1', analyze: async () => ({
    method, summary: '画面里的布艺沙发', sellingPoints: ['画面卖点'], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }], scenes: [], folders: ['selling_process'],
  }) };
  const filled = await organizeFormulaMaterialNotes(db, 'p', batchJ,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', batchJ).revision, bindingIds: [bindingJ.id] }, fillVision);
  const filledItem = filled.items.find(item => item.bindingId === bindingJ.id)!;
  assert.equal(filledItem.profile?.content.description, '人工只改说明', '人工说明不被晚到 AI 覆盖');
  assert(filledItem.profile?.content.sellingPoints.includes('画面卖点'), '未人工改动的卖点可由 AI 补齐');
  assert.deepEqual(filledItem.profile?.manualFields, ['description']);
  const filledView = readFormulaMaterialView(db, 'p', batchJ).items.find(item => item.assetId === cocoa)!;
  assert.equal(filledView.description, '人工只改说明');
  assert.equal(filledView.descriptionOrigin, 'manual');
  assert(filledView.sellingPoints.includes('画面卖点'), '统一视图读取补齐后的最新 profile');

  // 旧 PATCH 入口也只锁实际改过的字段：晚到的画面结果仍能补齐其余字段。
  const beforePatch = readFormulaMaterialNotes(db, 'p', batchJ).items.find(item => item.bindingId === bindingJ.id)!;
  const patched = saveFormulaMaterialNote(db, 'p', batchJ, bindingJ.id, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batchJ).revision,
    expectedProfileId: beforePatch.profile!.id,
    content: { ...beforePatch.profile!.content, description: '旧入口只改说明', evidence: [] },
  });
  assert.deepEqual(patched.manualFields, ['description'], '旧入口不再整份锁定人工 profile');
  // 现行方法的结果默认不再被同方法覆盖；这里模拟一轮明确重做后的新画面结果。
  db.prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .run('p', beforePatch.source.contentFingerprint);
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: beforePatch.source.contentFingerprint,
    analysis: {
      method, summary: '第二轮画面说明', sellingPoints: ['第二轮画面卖点'], semanticTags: [], qualityIssues: [],
      coverFrameTimesUs: [], usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }],
      scenes: [], folders: ['selling_process'],
    },
    provider: { id: 'fill-vision', name: '补齐视觉', model: 'fill/1' },
  });
  await organizeFormulaMaterialNotes(db, 'p', batchJ,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', batchJ).revision, bindingIds: [bindingJ.id] }, fillVision);
  const afterPatch = readFormulaMaterialNotes(db, 'p', batchJ).items.find(item => item.bindingId === bindingJ.id)!;
  assert.equal(afterPatch.profile?.content.description, '旧入口只改说明', '旧入口人工说明继续保留');
  assert(afterPatch.profile?.content.sellingPoints.includes('第二轮画面卖点'), '晚到 AI 补齐未人工改动的字段');
  assert.deepEqual(afterPatch.profile?.manualFields, ['description']);
  assert.notEqual(afterPatch.profile?.id, patched.id, '补齐生成新的 AI 版本并保留人工来源');

  // 工单 07：以真实批次的整理入口和可控视觉服务验证读取路径与等待策略。
  const proxyBatch = createBatchProduction(db, 'p', '代理分析', undefined, { planningMode: 'formula' });
  const mov = await video('large.mov', 'blue');
  registerFormulaAssetBinding(db, 'p', proxyBatch, { assetId: mov, sourcePath: 'G8_蓝.mov' });
  const paths: string[] = [];
  const analyzeProxy = () => organizeFormulaMaterialNotes(db, 'p', proxyBatch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', proxyBatch).revision },
    { ...vision, analyze: async input => { paths.push(input.filePath); return vision.analyze(input); } });
  const disabled = await analyzeProxy();
  assert.deepEqual(paths, []);
  assert.match(disabled.run!.errors[0].message, /开启.*代理/);
  const { setBatchPreviewMode, getPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  setBatchPreviewMode(db, 'p', proxyBatch, 'enabled');
  const queue = await import('../lib/live-mixcut/preview-proxy/queue.ts');
  const { cancelFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const release = queue.holdPreviewProxyQueueForTests(db);
  const light = await video('direct.mp4', 'chartreuse');
  registerFormulaAssetBinding(db, 'p', proxyBatch, { assetId: light, sourcePath: 'G9_绿.mp4' });
  const running = analyzeProxy();
  try {
    for (let i = 0; i < 200; i++) {
      const view = readFormulaMaterialNotes(db, 'p', proxyBatch);
      if (view.items.some(item => item.source.assetId === light && item.analysis)
        && view.run?.progress.analysisInputs?.[mov] === 'preparing') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const current = readFormulaMaterialNotes(db, 'p', proxyBatch);
    assert.equal(current.run?.progress.analysisInputs?.[mov], 'preparing');
    assert.equal(paths.length, 1);
    assert.equal(queue.pendingPreviewProxyItems(db).length, 1);
    // Two batches waiting on a shared transcode must not block another batch with ready media.
    const second = createBatchProduction(db, 'p', '共用等待', undefined, { planningMode: 'formula' });
    registerFormulaAssetBinding(db, 'p', second, { assetId: mov, sourcePath: 'G8_蓝.mov' });
    setBatchPreviewMode(db, 'p', second, 'enabled');
    const secondRun = organizeFormulaMaterialNotes(db, 'p', second,
      { expectedRevision: readFormulaMaterialNotes(db, 'p', second).revision }, vision);
    try {
      const ready = createBatchProduction(db, 'p', '可立即分析', undefined, { planningMode: 'formula' });
      const readyAsset = await video('another.mp4', 'salmon');
      registerFormulaAssetBinding(db, 'p', ready, { assetId: readyAsset, sourcePath: 'G13_就绪.mp4' });
      const result = await organizeFormulaMaterialNotes(db, 'p', ready,
        { expectedRevision: readFormulaMaterialNotes(db, 'p', ready).revision }, vision);
      assert.equal(result.run?.state, 'completed');
      assert.ok(result.items[0].analysis);
    } finally {
      const waiting = readFormulaMaterialNotes(db, 'p', second);
      cancelFormulaMaterialAnalysis(db, 'p', second, { expectedRevision: waiting.revision, runId: waiting.run!.id });
      await secondRun;
    }
    cancelFormulaMaterialAnalysis(db, 'p', proxyBatch, { expectedRevision: current.revision, runId: current.run!.id });
    assert.equal((await running).run?.state, 'cancelled');
  } finally { release(); }
  await queue.waitForPreviewProxyQueue(db);
  assert.equal(paths.length, 1);
  paths.length = 0;
  setBatchPreviewMode(db, 'p', proxyBatch, 'skipped');
  const prepared = await analyzeProxy();
  assert.equal(queue.previewProxyStartedOrder(db).filter(id => id === mov).length, 1);
  assert.deepEqual(paths, [getPreviewProxyRow(db, 'p', mov)?.proxyPath], JSON.stringify(prepared.run?.errors));
  calls.length = 0;
  setBatchPreviewMode(db, 'p', proxyBatch, 'enabled');
  // 代理在模型调用中被替换，迟到结果不能写入任何内容缓存。
  const { registerLinkedSource, relocateLinkedSource, listAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
  const original = path.join(root, 'camera.mov');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=pink:s=320x240:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', original]);
  const linked = await registerLinkedSource(db, 'p', { filePath: original });
  registerFormulaAssetBinding(db, 'p', proxyBatch, { assetId: linked, sourcePath: 'G10_粉.mov' });
  const before = listFormulaMaterialAnalyses(db, 'p').size;
  const changedProxy = await organizeFormulaMaterialNotes(db, 'p', proxyBatch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', proxyBatch).revision },
    { ...vision, analyze: async input => {
      assert.notEqual(input.filePath, original);
      fs.writeFileSync(input.filePath, 'broken');
      return vision.analyze(input);
    } });
  assert.match(changedProxy.run!.errors[0].message, /代理已变化/);
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, before);
  paths.length = 0;
  const corrupt = await analyzeProxy();
  assert.match(corrupt.run!.errors[0].message, /代理已失效/);
  assert.deepEqual(paths, []);
  assert.equal(getPreviewProxyRow(db, 'p', linked)?.status, 'failed');
  const moved = path.join(root, 'moved.mov');
  fs.renameSync(original, moved);
  await relocateLinkedSource(db, 'p', linked, { sourceId: listAssetSources(db, linked)[0].id, newFilePath: moved });
  const { upsertPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const fingerprint = getPreviewProxyRow(db, 'p', linked)!.contentFingerprint;
  upsertPreviewProxyRow(db, { projectId: 'p', assetId: linked, source: listAssetSources(db, linked)[0],
    contentFingerprint: fingerprint, fingerprint, retry: true });
  const retried = await analyzeProxy();
  assert.deepEqual(paths, [path.join(root, 'proxy', 'moved_proxy.mp4')], JSON.stringify(retried.run?.errors));
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, before + 1);
  const swap = path.join(root, 'swap.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=0x975821:s=96x64:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', swap]);
  const swapId = await registerLinkedSource(db, 'p', { filePath: swap });
  registerFormulaAssetBinding(db, 'p', proxyBatch, { assetId: swapId, sourcePath: 'G11_换.mp4' });
  const survivor = await video('survivor.mp4', 'wheat');
  registerFormulaAssetBinding(db, 'p', proxyBatch, { assetId: survivor, sourcePath: 'G12_保留.mp4' });
  const changedOriginal = await organizeFormulaMaterialNotes(db, 'p', proxyBatch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', proxyBatch).revision },
    { ...vision, analyze: async input => {
      if (input.assetId === swapId) fs.copyFileSync(moved, swap);
      return vision.analyze(input);
    } });
  assert.ok(calls.includes(swapId));
  assert.equal(changedOriginal.run?.state, 'failed');
  assert.ok(changedOriginal.items.find(item => item.source.assetId === survivor)?.analysis);
  assert.ok(!changedOriginal.items.find(item => item.source.assetId === swapId)?.analysis);
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, before + 2);
  console.log('formula-material-analysis: 每段只分析一次、换批次复用、口播补视觉、整池范围、生成前检查、失败重试、旧方法重做与底稿合并通过');
} finally {
  const { processLifecycle } = await import('../lib/process-lifecycle.ts');
  for (const connection of processLifecycle.databases.values()) {
    try { connection.close(); } catch { /* already closed */ }
  }
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
