// 卖点对照素材与口播对照卖点库的阶段测试：真实 SQLite、真实素材文件，文本模型一律用假回答。
// 覆盖：对照结果与编号过滤、缓存命中不调用、卖点库换版本/素材分析变化要重新对照、
// 素材没分析完时跳过、模型失败不缓存、自动对照作为「提取卖点」运行的最后一步。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { TextJsonModel } from '../lib/media-core/adapters/text-json.ts';
import type {
  ViralSellingPointVisionModel, ViralRawPageExtraction, ViralPointFact, ViralOrganizedPoint,
} from '../lib/live-mixcut/viral/selling-points.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-comparisons-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
// 原声识别服务只需要一个固定身份；测试不发起任何识别请求。
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','对照');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  const comparisons = await import('../lib/live-mixcut/viral/comparisons.ts');
  const sellingPoints = await import('../lib/live-mixcut/viral/selling-points.ts');
  const catalogModule = await import('../lib/live-mixcut/viral/material-catalog.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { importDetailPageImage } = await import('../lib/live-mixcut/viral/detail-page.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const sharp = (await import('sharp')).default;

  // 1. 素材：三条有画面分析的镜头 + 三条口播（两两同一句台词，用来验证去重）。
  async function video(name: string, color: string, seconds = 1) {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  const red = await video('red.mp4', 'red');
  const orange = await video('orange.mp4', 'orange');
  const purple = await video('purple.mp4', 'purple');
  const brown = await video('brown.mp4', 'brown');
  const green = await video('green.mp4', 'green');
  const teal = await video('teal.mp4', 'teal');
  const pink = await video('pink.mp4', 'pink');
  const batch = createBatchProduction(db, 'p', '对照批次', undefined, { planningMode: 'formula' });
  const g1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: red,
    sourcePath: '素材/G1_钩子镜头_悬念-抗造_抖快-淘宝信息流_单人出镜_手按坐垫.mp4' });
  const p3 = registerFormulaAssetBinding(db, 'p', batch, { assetId: orange,
    sourcePath: '素材/P3_产品卖点展示_全景_详情页_单人出镜.mp4' });
  const s5 = registerFormulaAssetBinding(db, 'p', batch, { assetId: green,
    sourcePath: '素材/S5_产品卖点展示_整体外观_全平台_无人出镜.mp4' });
  const vo1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: purple,
    sourcePath: '素材/VO1_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“养猫三年，我终于敢买真皮沙发了。”.mp4' });
  const vo2 = registerFormulaAssetBinding(db, 'p', batch, { assetId: brown,
    sourcePath: '素材/VO2_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“买皮沙发踩过坑的，先别划走。”.mp4' });
  const vo3 = registerFormulaAssetBinding(db, 'p', batch, { assetId: teal,
    sourcePath: '素材/VO3_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“买皮沙发踩过坑的，先别划走。”.mp4' });

  function analysisOf(description: string) {
    return {
      method, durationUs: 3_000_000, summary: description,
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      folders: [],
    };
  }
  const saveAnalysis = (fingerprint: string, description: string) => saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: fingerprint, analysis: analysisOf(description),
    provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision' },
  });
  saveAnalysis(g1.contentFingerprint, '手按坐垫，坐垫回弹');
  saveAnalysis(p3.contentFingerprint, '全景展示沙发整体');
  saveAnalysis(s5.contentFingerprint, '无人出镜，全景外观');

  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true, '测试环境里的原声识别服务已配置');
  const saveSpeech = (assetId: string, fingerprint: string, text: string,
    words: Array<{ text: string; startUs: number; endUs: number }>) => saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: fingerprint, serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId,
      contentFingerprint: fingerprint, status: 'transcribed', sourceId: 'fixture-source',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text,
      words, audioStreamIndex: 0, transcriptionIdentity: null },
  });
  // 开头倒数和结尾口令会被清洗掉，口播台词以实际说的话为准。
  saveSpeech(purple, vo1.contentFingerprint, '三二一开始。养猫三年，我终于敢买真皮沙发了。OK.', [
    { text: '三二一开始', startUs: 0, endUs: 1_200_000 },
    { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
    { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 },
    { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 },
  ]);
  saveSpeech(brown, vo2.contentFingerprint, '买皮沙发踩过坑的，先别划走。', [
    { text: '买皮沙发踩过坑的', startUs: 1_200_000, endUs: 3_000_000 },
    { text: '先别划走', startUs: 3_000_000, endUs: 4_000_000 },
  ]);
  saveSpeech(teal, vo3.contentFingerprint, '买皮沙发踩过坑的先别划走', [
    { text: '买皮沙发踩过坑的', startUs: 1_200_000, endUs: 3_000_000 },
    { text: '先别划走', startUs: 3_000_000, endUs: 4_000_000 },
  ]);
  // 统一视图的原声引用由分析入口写入；这里只补口播镜头的画面观察，不重跑已分析镜头。
  const speechVision = {
    id: 'fixture-vision', name: '假画面', model: 'fixture-vision',
    analyze: async () => analysisOf('人物对镜头说话'),
  };
  await organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision,
    bindingIds: [vo1.id, vo2.id, vo3.id],
  }, speechVision);

  // 批次 2：素材还没分析完；批次 3：一段素材都没有。
  const missingBatch = createBatchProduction(db, 'p', '没分析完', undefined, { planningMode: 'formula' });
  // 用一段没有画面分析的独立素材（已分析的镜头会按同指纹复用缓存）。
  const pending = registerFormulaAssetBinding(db, 'p', missingBatch, { assetId: pink,
    sourcePath: '素材/G2_钩子镜头_悬念-承重_小红书_单人出镜.mp4' });
  assert.equal(pending.logicalCode, 'G2');
  const emptyBatch = createBatchProduction(db, 'p', '没有素材', undefined, { planningMode: 'formula' });

  const catalog = catalogModule.readViralMaterialCatalog(db, 'p', batch);
  assert.deepEqual(catalog.items.map(item => item.logicalCode).sort(), ['G1', 'P3', 'S5', 'VO1', 'VO2', 'VO3']);
  assert.deepEqual(catalog.items.find(item => item.logicalCode === 'VO1')?.speechText,
    '养猫三年我终于敢买真皮沙发了', '清洗开头倒数和结尾口令');

  // 2. 卖点库：跑两次提取，得到第 1 版和第 2 版（都从详情页真实提取）。
  const pageImage = await sharp({ create: { width: 1200, height: 2000, channels: 3, background: '#c33' } })
    .jpeg({ quality: 70 }).toBuffer();
  await importDetailPageImage(db, 'p', { sourceName: '详情-1.jpg', bytes: pageImage });
  const rawPage: ViralRawPageExtraction = { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [
    { title: '坐垫填充', fact: '坐垫填充更厚实', evidenceQuote: '坐垫填充升级，更厚实', tileRefs: ['tile_1'],
      limits: [], confidence: 'low' },
    { title: '实木框架', fact: '框架采用实木', evidenceQuote: '框架采用实木', tileRefs: ['tile_2'],
      limits: [], confidence: 'low' },
    { title: '头层牛皮', fact: '接触面选用头层牛皮', evidenceQuote: '接触面选用头层牛皮', tileRefs: ['tile_1'],
      limits: [], confidence: 'low' },
  ] };
  const groupedTitles = ['坐垫填充', '实木框架', '头层牛皮'];
  const vision: ViralSellingPointVisionModel = {
    id: 'fake-selling-vision', name: '假卖点视觉', model: 'fake-selling/1',
    extract: async ({ startIndex }) => startIndex === 1 ? rawPage
      : { productName: '', category: '', brand: '', points: [] },
    recheck: async ({ claim }) => ({ quote: claim }),
    organize: async ({ facts }: { facts: ViralPointFact[] }): Promise<ViralOrganizedPoint[]> =>
      facts.map((fact, index) => ({ title: groupedTitles[index]!, detail: fact.fact, factIds: [fact.id] })),
  };
  const view1 = await sellingPoints.organizeSellingPointExtraction(db, 'p', { expectedRevision: 0 }, vision);
  assert.equal(view1.revision, 1);
  assert.equal(view1.points.length, 3);
  const library1 = view1.library!;
  const pointIds1 = view1.points.map(point => point.id);
  const view2 = await sellingPoints.organizeSellingPointExtraction(db, 'p', { expectedRevision: 1 }, vision);
  assert.equal(view2.revision, 2);
  const library2 = view2.library!;
  const pointIds2 = view2.points.map(point => point.id);

  // 3. 假文本模型：按 task 回答，记录每次调用的提示词。
  interface Prompt { task: string; sellingPoints?: Array<{ pointId: string; title: string; factText?: string }>; materials?: Array<Record<string, unknown>>; voiceLines?: Array<{ line: string }>; [key: string]: unknown }
  const calls: Prompt[] = [];
  const replies: unknown[] = [];
  const failures: Error[] = [];
  const modelIdentity = { id: 'fake-text', name: '假文本', model: 'fake-text/1' };
  const textModel = {
    ...modelIdentity,
    async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      calls.push(JSON.parse(userPrompt) as Prompt);
      const failure = failures.shift();
      if (failure) throw failure;
      if (!replies.length) throw new Error('没有准备假回答');
      return replies.shift();
    },
  } satisfies TextJsonModel;
  const fixedModel = { id: 'fake-text', name: '假文本', model: 'fake-text/1' };

  // 4. 还没对照时：能看见卖点、补拍参考、全部口播台词，但没有缓存结果。
  let view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(view.libraryId, library1.id);
  assert.equal(view.ready, true);
  assert.equal(view.blockedReason, null);
  assert.equal(view.points.length, 3);
  assert.deepEqual(view.points.map(point => point.count), [0, 0, 0]);
  assert.equal(view.needsFootage.length, 3);
  assert.deepEqual(view.voiceLines.map(line => line.line),
    ['养猫三年我终于敢买真皮沙发了', '买皮沙发踩过坑的先别划走'], '口播台词去重，speechText 为主');
  assert.equal(view.voiceLines[0]?.plannedLine, '养猫三年，我终于敢买真皮沙发了。');
  assert.equal(view.sellingPointMaterials.result, null);
  assert.equal(view.voiceLineReview.result, null);
  assert.equal(view.sellingPointMaterials.stale, false);
  assert.equal(view.message, '');

  // 5. 卖点对照素材：一次模型调用；只保留真实存在的非口播编号，按卖点库顺序。
  replies.push({ matches: [
    { pointId: 'SP3', materialCodes: ['S5'] },
    { pointId: 'SP1', materialCodes: ['G1', 'P3', 'G1', 'G9', 'VO1', 'P3'] },
    { pointId: 'SP9', materialCodes: ['G1'] },
  ] });
  const materialRun = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.task, 'compare_selling_points_with_materials');
  assert.deepEqual(calls[0]?.sellingPoints?.map(point => point.pointId), ['SP1', 'SP2', 'SP3']);
  assert(calls[0]?.sellingPoints?.every(point => typeof point.title === 'string' && typeof point.factText === 'string'));
  assert(calls[0]?.materials?.length, '把素材清单给模型');
  assert(calls[0]?.materials?.every(material => typeof material.logicalCode === 'string'
    && typeof material.group === 'string' && typeof material.fileName === 'string'
    && typeof material.description === 'string' && Array.isArray(material.sellingPoints) && Array.isArray(material.actions)));
  assert(!calls[0]?.materials?.some(material => String(material.logicalCode).startsWith('VO')), '卖点对照只看画面镜头');
  assert.equal(materialRun.cached, false);
  const firstRunAt = materialRun.generatedAt;
  assert.match(firstRunAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(materialRun.result.matches.map(match => match.pointId), [pointIds1[0], pointIds1[2]],
    '按卖点库顺序，没有镜头的卖点不出现');
  assert.deepEqual(materialRun.result.matches.map(match => match.materialCodes),
    [['G1', 'P3'], ['S5']], '重复编号去掉，不存在和口播编号丢掉');

  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(view.sellingPointMaterials.stale, false);
  assert.equal(view.sellingPointMaterials.generatedAt, firstRunAt);
  assert.deepEqual(view.sellingPointMaterials.model, fixedModel);
  assert.deepEqual(view.points.map(point => point.count), [2, 0, 1]);
  assert.deepEqual(view.points[0]?.examples.map(example => example.logicalCode), ['G1', 'P3']);
  assert.equal(view.points[0]?.examples[0]?.description, '手按坐垫，坐垫回弹');
  assert.equal(view.points[0]?.examples[0]?.group, '悬念-抗造');
  assert.deepEqual(view.needsFootage.map(point => point.pointId), [pointIds1[1]], '没有镜头的卖点单独列出');

  // 6. 缓存命中：同样卖点库、素材和模型，再点一次不调用模型。
  const cachedRun = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 1, '缓存命中不调用模型');
  assert.equal(cachedRun.cached, true);
  assert.equal(cachedRun.generatedAt, firstRunAt);

  // 6b. 换模型不算过期（工单 13）：卖点库和素材都没变，界面不提示重新对照，照旧显示上次结果。
  const switchedModel = { id: 'fake-other', name: '换上的模型', model: 'fake-other/1' };
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: switchedModel });
  assert.equal(view.sellingPointMaterials.stale, false, '换模型不算过期');
  assert.deepEqual(view.sellingPointMaterials.model, fixedModel, '结果标明是哪个模型对照的');
  assert.deepEqual(view.points.map(point => point.count), [2, 0, 1]);
  assert.deepEqual(view.textModel, switchedModel, '界面选的模型照样带回去显示');
  assert.equal(calls.length, 1, '读取不调用模型');

  // 7. 素材分析结果变了：显示「要重新对照」，点了才重新调用。
  // 同一方法的分析只留第一份，这里先删掉旧结果再存，模拟重新分析后结果不同。
  db.prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .run('p', g1.contentFingerprint);
  saveAnalysis(g1.contentFingerprint, '手按坐垫，回弹更明显');
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(view.sellingPointMaterials.stale, true, '素材分析结果变了要重新对照');
  assert.equal(view.sellingPointMaterials.result?.matches[0]?.materialCodes[0], 'G1', '旧结果还在，界面可以先显示');
  replies.push({ matches: [{ pointId: 'SP1', materialCodes: ['G1'] }, { pointId: 'SP2', materialCodes: ['S5'] }] });
  const afterMaterialChange = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 2, '输入变了要重新调用模型');
  assert.equal(afterMaterialChange.cached, false);
  assert.deepEqual(afterMaterialChange.result.matches.map(match => match.materialCodes), [['G1'], ['S5']]);
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(view.sellingPointMaterials.stale, false);
  assert.deepEqual(view.needsFootage.map(point => point.pointId), [pointIds1[2]]);

  // 8. 口播台词对照：暗示了卖点库里没有的说法的台词要「要你定」；能对上的带卖点 id。
  replies.push({ lines: [
    { line: '养猫三年我终于敢买真皮沙发了', requiresDecision: true, matchedPointId: null,
      suggests: '暗示不怕猫抓，卖点库里没有防猫抓的说法' },
    { line: '养猫三年我终于敢买真皮沙发了', requiresDecision: false, matchedPointId: 'SP1', suggests: '重复行' },
    { line: '不存在的台词', requiresDecision: true, matchedPointId: null, suggests: '不该出现' },
    { line: '买皮沙发踩过坑的先别划走', requiresDecision: false, matchedPointId: 'SP3', suggests: '' },
  ] });
  const voiceRun = await comparisons.reviewVoiceLinesAgainstSellingPoints(db, 'p', batch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.task, 'review_voice_lines_with_selling_points');
  assert.deepEqual(calls[2]?.voiceLines?.map(line => line.line),
    ['养猫三年我终于敢买真皮沙发了', '买皮沙发踩过坑的先别划走']);
  assert.deepEqual(voiceRun.result.lines, [
    { line: '养猫三年我终于敢买真皮沙发了', pointId: null, requiresDecision: true,
      suggests: '暗示不怕猫抓，卖点库里没有防猫抓的说法' },
    { line: '买皮沙发踩过坑的先别划走', pointId: pointIds1[2], requiresDecision: false, suggests: '' },
  ]);
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(view.voiceLines[0]?.requiresDecision, true);
  assert.equal(view.voiceLines[0]?.suggests, '暗示不怕猫抓，卖点库里没有防猫抓的说法');
  assert.equal(view.voiceLines[0]?.pointId, null);
  assert.equal(view.voiceLines[1]?.requiresDecision, false);
  assert.equal(view.voiceLines[1]?.pointId, pointIds1[2]);
  // 界面按计划台词合并，每个原片保留身份；两段素材转写相同也能分别核对。
  assert.deepEqual(view.voiceLineGroups, [
    { line: '养猫三年，我终于敢买真皮沙发了。', takes: [
      { assetId: purple, logicalCode: 'VO1', fileName: vo1.sourceName, text: '养猫三年我终于敢买真皮沙发了', detailsRevision: 0 },
    ], requiresDecision: true,
      suggests: ['暗示不怕猫抓，卖点库里没有防猫抓的说法'] },
    { line: '买皮沙发踩过坑的，先别划走。', takes: [
      { assetId: brown, logicalCode: 'VO2', fileName: vo2.sourceName, text: '买皮沙发踩过坑的先别划走', detailsRevision: 0 },
      { assetId: teal, logicalCode: 'VO3', fileName: vo3.sourceName, text: '买皮沙发踩过坑的先别划走', detailsRevision: 0 },
    ], requiresDecision: false, suggests: [] },
  ]);
  const voiceCached = await comparisons.reviewVoiceLinesAgainstSellingPoints(db, 'p', batch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 3, '口播对照也按内容缓存');
  assert.equal(voiceCached.cached, true);

  // 9. 素材没分析完 / 一段素材都没有：跳过对照，提示先「分析素材」，不调用模型。
  await assert.rejects(() => comparisons.compareSellingPointsWithMaterials(db, 'p', missingBatch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal }), /先.*分析素材/);
  await assert.rejects(() => comparisons.reviewVoiceLinesAgainstSellingPoints(db, 'p', missingBatch,
    { libraryId: library1.id, model: textModel, signal: new AbortController().signal }), /先.*分析素材/);
  assert.equal(calls.length, 3, '素材没分析完不调模型');
  const missingView = comparisons.readViralComparisonsView(db, 'p', missingBatch, { libraryId: library1.id, model: fixedModel });
  assert.equal(missingView.ready, false);
  assert.equal(missingView.blockedReason, 'missing_analysis');
  assert.equal(missingView.materials.missingCount, 1);
  assert.deepEqual(missingView.materials.reasons, ['缺画面分析']);
  assert.deepEqual(missingView.materials.pending.map(item => ({ code: item.logicalCode, fileName: item.fileName, missing: item.missing })), [{
    code: 'G2', fileName: 'G2_钩子镜头_悬念-承重_小红书_单人出镜.mp4', missing: ['缺画面分析'],
  }], '对照提示提供缺口素材身份，不再只有一个数字');
  const emptyView = comparisons.readViralComparisonsView(db, 'p', emptyBatch, { libraryId: library1.id, model: fixedModel });
  assert.equal(emptyView.ready, false);
  assert.equal(emptyView.blockedReason, 'no_materials');

  // 10. 卖点库换版本：新版本没有对照结果，「重新对照」会调用模型。
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library2.id, model: fixedModel });
  assert.equal(view.libraryRevision, 2);
  assert.equal(view.sellingPointMaterials.result, null, '新版本还没对照');
  assert.equal(view.sellingPointMaterials.stale, false);
  replies.push({ matches: [{ pointId: 'SP2', materialCodes: ['S5'] }] });
  const newLibraryRun = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library2.id, model: textModel, signal: new AbortController().signal });
  assert.equal(calls.length, 4, '卖点库换版本要重新调用模型');
  assert.deepEqual(newLibraryRun.result.matches, [{ pointId: pointIds2[1], materialCodes: ['S5'] }]);

  // 11. 模型失败不缓存：写明原因、可重试；重试成功后才存结果。
  const flakyIdentity = { id: 'fake-text-flaky', name: '假文本（会失败）', model: 'fake-text/2' };
  const { createProviderHttpError } = await import('../lib/script-providers/error-diagnostics.ts');
  await assert.rejects(() => comparisons.compareSellingPointsWithMaterials(db, 'p', batch, {
    libraryId: library1.id, model: { ...flakyIdentity, async complete() {
      throw createProviderHttpError({ status: 400, body: '{"error":{"param":"temperature","message":"private"}}' });
    } },
  }), (error: Error) => /HTTP 400.*temperature/.test(error.message) && !error.message.includes('private'));
  const flakyCalls: number[] = [];
  let flakyFailures = 1;
  const flakyModel = {
    ...flakyIdentity,
    async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      flakyCalls.push(flakyCalls.length + 1);
      if (flakyFailures > 0) { flakyFailures -= 1; throw new Error('上游 500'); }
      const prompt = JSON.parse(userPrompt) as Prompt;
      return prompt.task === 'compare_selling_points_with_materials'
        ? { matches: [{ pointId: 'SP1', materialCodes: ['G1'] }] } : { lines: [] };
    },
  } satisfies TextJsonModel;
  await assert.rejects(() => comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: flakyModel, signal: new AbortController().signal }), /调用失败.*重试/);
  const flakyRows = () => Number((db.prepare(`SELECT count(*) AS value FROM live_mixcut_viral_comparisons
    WHERE modelIdentityJson LIKE '%fake-text/2%'`).get() as { value: number }).value);
  assert.equal(flakyRows(), 0, '失败不缓存成结果');
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: flakyIdentity });
  assert.equal(view.sellingPointMaterials.stale, false, '换了模型对照失败：上次的结果照旧显示，内容没变也不提示重新对照');
  assert(view.sellingPointMaterials.result, '失败不会把上次的结果弄丢');
  const retried = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: flakyModel, signal: new AbortController().signal });
  assert.equal(flakyCalls.length, 2, '失败后可重试');
  assert.deepEqual(retried.result.matches[0]?.materialCodes, ['G1']);
  view = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: flakyIdentity });
  assert.equal(view.sellingPointMaterials.stale, false);

  // 格式不对重试一次；仍不对就失败，同样不缓存。
  const badReplies: unknown[] = [];
  const badCalls: number[] = [];
  const badIdentity = { id: 'fake-text-format', name: '假格式', model: 'fake-text/3' };
  const badModel = {
    ...badIdentity,
    async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      badCalls.push(badCalls.length + 1);
      void userPrompt;
      return badReplies.shift() ?? {};
    },
  } satisfies TextJsonModel;
  await assert.rejects(() => comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library2.id, model: badModel, signal: new AbortController().signal }), /格式/);
  assert.equal(badCalls.length, 2, '格式不对重试一次');
  badReplies.push({ matches: [{ pointId: 'SP1', materialCodes: ['P3'] }] });
  const badRecovered = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library2.id, model: badModel, signal: new AbortController().signal });
  assert.deepEqual(badRecovered.result.matches[0]?.materialCodes, ['P3']);

  // 12. 一次「重新对照」把两种对照都补齐；输入没变时再点不调用模型。
  const refreshCalls: Prompt[] = [];
  const refreshReplies: unknown[] = [];
  const refreshModel = {
    ...modelIdentity,
    async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      const prompt = JSON.parse(userPrompt) as Prompt;
      refreshCalls.push(prompt);
      if (!refreshReplies.length) throw new Error('没有准备假回答');
      return refreshReplies.shift();
    },
  } satisfies TextJsonModel;
  refreshReplies.push(
    { matches: [{ pointId: 'SP1', materialCodes: ['G1'] }] },
    { lines: [{ line: '买皮沙发踩过坑的先别划走', requiresDecision: false, matchedPointId: 'SP1', suggests: '' }] },
  );
  const refreshed = await comparisons.refreshViralComparisons(db, 'p', batch,
    { libraryId: library2.id, model: refreshModel, signal: new AbortController().signal });
  assert.equal(refreshed.state, 'completed');
  assert.equal(refreshCalls.length, 2, '两种对照各调一次模型');
  assert.match(refreshed.message, /对照完成/);
  assert.equal(refreshed.view.sellingPointMaterials.stale, false);
  assert.equal(refreshed.view.voiceLineReview.stale, false);
  const refreshedAgain = await comparisons.refreshViralComparisons(db, 'p', batch,
    { libraryId: library2.id, model: refreshModel, signal: new AbortController().signal });
  assert.equal(refreshCalls.length, 2, '输入和模型没变时再点不调用模型');
  assert.equal(refreshedAgain.state, 'completed');
  assert.match(refreshedAgain.message, /已是最新/);

  // 没有模型、素材没分析完：跳过并写明原因，不调用模型。
  const noModel = await comparisons.refreshViralComparisons(db, 'p', batch,
    { libraryId: library2.id, model: null, signal: new AbortController().signal });
  assert.equal(noModel.state, 'skipped');
  assert.match(noModel.message, /AI 模型/);
  const missingRefresh = await comparisons.refreshViralComparisons(db, 'p', missingBatch,
    { libraryId: library2.id, model: refreshModel, signal: new AbortController().signal });
  assert.equal(missingRefresh.state, 'skipped');
  assert.match(missingRefresh.message, /先.*分析素材/);
  const emptyRefresh = await comparisons.refreshViralComparisons(db, 'p', emptyBatch,
    { libraryId: library2.id, model: refreshModel, signal: new AbortController().signal });
  assert.equal(emptyRefresh.state, 'skipped');
  assert.match(emptyRefresh.message, /素材/);
  assert.equal(refreshCalls.length, 2, '跳过时不调用模型');

  // 13. 作为「提取卖点」运行的最后一步：没分析完时跳过并把提示记进运行结果。
  const extractionRun = sellingPoints.readSellingPointsView(db, 'p', library2.id).run!;
  assert.equal(extractionRun.state, 'completed');
  const skipped = await comparisons.compareAfterSellingPointExtraction(db, 'p', missingBatch,
    { libraryId: library2.id, model: refreshModel, signal: new AbortController().signal });
  assert.equal(skipped.state, 'skipped');
  assert.match(skipped.message, /先.*分析素材/);
  const runAfterSkip = sellingPoints.readSellingPointsView(db, 'p', library2.id).run!;
  assert(runAfterSkip.errors.some(item => /先.*分析素材/.test(item)), '跳过原因写进提取运行结果');
  const skippedNoModel = await comparisons.compareAfterSellingPointExtraction(db, 'p', missingBatch,
    { libraryId: library2.id, model: null, signal: new AbortController().signal });
  assert.equal(skippedNoModel.state, 'skipped');
  assert.match(skippedNoModel.message, /AI 模型/);
  assert(sellingPoints.readSellingPointsView(db, 'p', library2.id).run!.errors.some(item => /AI 模型/.test(item)));
  const errorsBeforeAuto = sellingPoints.readSellingPointsView(db, 'p', library2.id).run!.errors.length;

  // 素材分析完、模型也有：最后一步自动对照一次，成功时不再往提取运行里写提示。
  const autoReplies: unknown[] = [];
  const autoModel = {
    id: 'fake-text-auto', name: '假文本（自动对照）', model: 'fake-text/4',
    async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      const prompt = JSON.parse(userPrompt) as Prompt;
      void prompt;
      if (!autoReplies.length) throw new Error('没有准备假回答');
      return autoReplies.shift();
    },
  } satisfies TextJsonModel;
  autoReplies.push(
    { matches: [{ pointId: 'SP3', materialCodes: ['S5'] }] },
    { lines: [] },
  );
  const auto = await comparisons.compareAfterSellingPointExtraction(db, 'p', batch,
    { libraryId: library2.id, model: autoModel, signal: new AbortController().signal });
  assert.equal(auto.state, 'completed');
  assert.match(auto.message, /对照完成/);
  assert.equal(auto.view.sellingPointMaterials.stale, false);
  const runAfterAuto = sellingPoints.readSellingPointsView(db, 'p', library2.id).run!;
  assert.equal(runAfterAuto.errors.length, errorsBeforeAuto, '成功时不往运行结果里写提示');

  // 14. 卖点库换版本：旧版本的对照结果还在，能单独读；新版本不受影响。
  // 同一份内容先后用两个模型对照过时，显示最近一次（第 11 步换模型重试成功的那次），不看界面选的模型。
  const oldLibraryView = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
  assert.equal(oldLibraryView.sellingPointMaterials.stale, false);
  assert.deepEqual(oldLibraryView.sellingPointMaterials.model, flakyIdentity);
  assert.deepEqual(oldLibraryView.sellingPointMaterials.result?.matches.map(match => match.pointId), [pointIds1[0]]);
  assert.equal(oldLibraryView.voiceLineReview.result?.lines.length, 2);

  // 15. 计划台词按标点空白归并。没有计划台词时按转写归并，「要你定」优先。
  const take = (text: string, plannedLine: string | null, requiresDecision = false, suggests = '') => ({
    take: { assetId: text, logicalCode: 'VO1', fileName: '原片.mp4', text, detailsRevision: 0 },
    plannedLine, requiresDecision, suggests,
  });
  assert.deepEqual(comparisons.groupViralVoiceLines([
    take('这是我们家爆款PS866钢琴键沙发好停', '这款是我们家的 PS866 钢琴键沙发。'),
    take('买沙发踩过坑的先别划走', '买皮沙发踩过坑的，先别划走。'),
    take('开始这是我们家爆款PS866钢琴键沙发', '这款是我们家的PS866钢琴键沙发'),
    take('养猫三年我终于敢买真皮沙发了', '养猫三年，我终于敢买真皮沙发了。', true, '暗示不怕猫抓'),
    take('没写台词的原声', null),
    take('养猫三年啊我终于敢买真皮沙发了', '养猫三年，我终于敢买真皮沙发了。', true, '暗示不怕猫抓'),
    take('真皮沙发难打理那是十年前的事了', '真皮沙发难打理？那是十年前的事了。', true, '暗示好打理'),
    take('养猫三年我终于敢买真皮沙发', '养猫三年，我终于敢买真皮沙发了。', true, '暗示耐抓'),
  ]).map(group => ({ ...group, takes: group.takes.map(item => item.text) })), [
    { line: '养猫三年，我终于敢买真皮沙发了。', requiresDecision: true, suggests: ['暗示不怕猫抓', '暗示耐抓'],
      takes: ['养猫三年我终于敢买真皮沙发了', '养猫三年啊我终于敢买真皮沙发了', '养猫三年我终于敢买真皮沙发'] },
    { line: '真皮沙发难打理？那是十年前的事了。', requiresDecision: true, suggests: ['暗示好打理'],
      takes: ['真皮沙发难打理那是十年前的事了'] },
    { line: '这款是我们家的 PS866 钢琴键沙发。', requiresDecision: false, suggests: [],
      takes: ['这是我们家爆款PS866钢琴键沙发好停', '开始这是我们家爆款PS866钢琴键沙发'] },
    { line: '买皮沙发踩过坑的，先别划走。', requiresDecision: false, suggests: [], takes: ['买沙发踩过坑的先别划走'] },
    { line: '没写台词的原声', requiresDecision: false, suggests: [], takes: ['没写台词的原声'] },
  ]);

  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const firstTake = view.voiceLineGroups.flatMap(group => group.takes).find(item => item.assetId === brown)!;
  const saved = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId: firstTake.assetId, voiceOver: { expectedRevision: firstTake.detailsRevision, value: false },
  });
  const corrected = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id });
  assert.equal(corrected.materialRevision, saved.revision);
  assert.deepEqual(corrected.voiceLineGroups.find(group => group.line === '买皮沙发踩过坑的，先别划走。')
    ?.takes.map(item => item.assetId), [teal], '同一句台词的另一条原片还可独立核对');
  assert(catalogModule.readViralMaterialCatalog(db, 'p', batch).items.some(item => item.assetId === brown && !item.voiceOver));

  // 整版对照耗尽推理额度，拆分后每组编号重新从 SP1 开始，全部成功才写缓存。
  const { createProviderOutputError } = await import('../lib/script-providers/error-diagnostics.ts');
  const sizes: number[] = [];
  const splitModel: TextJsonModel = {
    id: 'split', name: '分组测试', model: 'split/1',
    async complete({ userPrompt }) {
      const { sellingPoints } = JSON.parse(userPrompt) as { sellingPoints: { pointId: string }[] };
      sizes.push(sellingPoints.length);
      if (sellingPoints.length === 3) throw createProviderOutputError({ kind: 'output_truncated', maxTokens: 16384 });
      return { matches: sellingPoints.map(({ pointId }) => ({ pointId, materialCodes: ['G1', '不存在'] })) };
    },
  };
  const splitInput = { libraryId: library1.id, model: splitModel };
  const split = await comparisons.compareSellingPointsWithMaterials(db, 'p', batch, splitInput);
  assert.deepEqual(split.result.matches, pointIds1.map(pointId => ({ pointId, materialCodes: ['G1'] })));
  assert.equal((await comparisons.compareSellingPointsWithMaterials(db, 'p', batch, splitInput)).cached, true);
  assert.deepEqual(sizes, [3, 2, 1]);
  let exhaustedCalls = 0;
  const exhausted = { ...splitModel, id: 'exhausted', model: 'exhausted/1', async complete() {
    if (++exhaustedCalls === 2) return { matches: [] };
    throw createProviderOutputError({ kind: 'reasoning_only', reasoningChars: 12000 });
  } };
  await assert.rejects(comparisons.compareSellingPointsWithMaterials(db, 'p', batch,
    { libraryId: library1.id, model: exhausted }), /推理内容/);
  assert.equal(exhaustedCalls, 3);
  assert.equal(db.prepare("SELECT 1 FROM live_mixcut_viral_comparisons WHERE modelIdentityJson LIKE '%exhausted%'").get(), undefined);

  // 16. 工单 04：有 02 摘要的版本走确定性画面证据对照；旧文本模型对照不再用于卖点匹配，旧接口字段保持兼容。
  {
    const { saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
    const evidenceModule = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
    const targetModelCalls: string[] = [];
    const targetModel: TextJsonModel = {
      id: 'target-text', name: '目标文本模型', model: 'target-text/1',
      async complete({ userPrompt }: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
        targetModelCalls.push(String((JSON.parse(userPrompt) as { task?: string }).task));
        return { lines: [] };
      },
    };
    const targetBatch = createBatchProduction(db, 'p', '定向确定性对照', undefined, { planningMode: 'formula' });
    const targetAsset = await video('target-m84.mp4', 'navy', 3);
    const targetBinding = registerFormulaAssetBinding(db, 'p', targetBatch, { assetId: targetAsset,
      sourcePath: '素材/M84_产品卖点展示_床头置物_小红书_单人出镜_放入绘本.mp4' });
    assert.equal(targetBinding.logicalCode, 'M84');
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: targetBinding.contentFingerprint, analysis: analysisOf('手把绘本放入床头置物槽'),
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' },
    });
    const targetLibId = 'lib-target-summary';
    const nowIso = new Date().toISOString();
    const targetSummary = {
      version: 'viral-selling-point-summary/1',
      productSummary: '床头可放绘本，质保资料另列。',
      generatedAt: nowIso,
      model: { id: 'sp-model', name: '卖点模型', model: 'sp/1' },
      themes: [
        {
          id: 'th-target-bed', ordinal: 0, title: '床头能置物', detail: '手从床头放入或取走小物', kind: 'core',
          factIds: ['f-target-bed'],
          visibleRequirements: [{
            id: 'req-target-put', text: '手从床头置物处放入绘本，拍清放入动作和所用位置', factIds: ['f-target-bed'],
          }],
        },
        { id: 'th-target-info', ordinal: 1, title: '质保资料', detail: '质保对象与范围', kind: 'info_only', factIds: ['f-target-info'], visibleRequirements: [] },
      ],
    };
    const targetReport = {
      sourceFingerprint: 'fixture-target',
      pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 2000, tileCount: 1,
        productName: '云朵床', category: '家具', brand: '测试' }],
      summary: targetSummary,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
      .run(targetLibId, 'p', 3, 'fixture-target', '{}', 'ready', JSON.stringify(targetReport), nowIso);
    const insertTargetPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertTargetPoint.run('f-target-bed', targetLibId, 0, '床头置物', '床头置物板可放绘本', '手放入绘本', '详情页原文', '[]', 1, nowIso);
    insertTargetPoint.run('f-target-info', targetLibId, 1, '质保资料', '质保三年', '资料', '详情页原文', '[]', 1, nowIso);
    const targetContext = evidenceModule.buildSellingPointVisionContext({
      libraryId: targetLibId, libraryRevision: 3, summary: targetSummary as never,
    });
    const targetRequest = evidenceModule.sellingPointVisionRequest(targetContext, {
      id: 'fixture-vision', model: 'fixture-vision/1',
      imageCapacity: { maxImages: 10, maxEncodedBytes: 20 * 1024 * 1024 },
    });
    const frames = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, timeUs: index * 300_000 }));
    const normalized = evidenceModule.normalizeSellingPointVisionEvidence([{
      requirementId: 'req-target-put', status: 'supported', seen: true, evidenceFrames: [3, 4],
      subject: '绘本', part: '床头置物处', direction: '放入', observedAction: '手把绘本放入床头置物槽',
      result: '绘本放好', reason: '图3-4 手将绘本放入床头置物槽', uncertainReasons: [],
    }], { request: targetRequest, frames });
    saveFormulaMaterialSellingPointEvidence(db, 'p', {
      contentFingerprint: targetBinding.contentFingerprint,
      set: { version: 'material-selling-point-evidence-set/1', entries: [normalized] },
    });

    const targetView = comparisons.readViralComparisonsView(db, 'p', targetBatch, {
      libraryId: targetLibId, platform: '小红书', model: fixedModel,
    });
    assert.equal(targetView.comparisonVersion, 'viral-selling-point-comparison/1');
    assert.equal(targetView.sellingPointComparison.mode, 'targeted');
    assert.equal(targetView.sellingPointComparison.status, 'complete');
    assert.equal(targetView.sellingPointComparison.themes[0]?.status, 'matched');
    assert.equal(targetView.sellingPointComparison.themes[0]?.statusLabel, '有镜头');
    assert.equal(targetView.sellingPointComparison.themes[1]?.status, 'info_only');
    assert.equal(targetView.sellingPointComparison.themes[1]?.statusLabel, '仅资料');
    assert.equal(targetView.sellingPointComparison.counts.themes.visible, 1);
    assert.equal(targetView.sellingPointComparison.counts.themes.infoOnly, 1);
    assert.equal(targetView.sellingPointComparison.counts.requirements.visible, 1);
    assert.equal(targetView.points.find(point => point.pointId === 'f-target-bed')?.count, 1);
    assert.equal(targetView.points.find(point => point.pointId === 'f-target-bed')?.examples[0]?.logicalCode, 'M84');
    assert.equal(targetView.points.find(point => point.pointId === 'f-target-info')?.count, 0);
    assert.equal(targetView.needsFootage.length, 0, '仅资料事实不进入补拍/缺镜');
    assert.deepEqual(targetView.sellingPointMaterials.result?.matches.find(match => match.pointId === 'f-target-bed')?.materialCodes, ['M84']);
    assert.equal(targetView.sellingPointMaterials.stale, false);

    // 「重新对照」在定向模式下只做确定性读模型 +（如有口播）独立口播对照；不调用文本模型猜卖点匹配、不写旧对照缓存。
    const targetRefresh = await comparisons.refreshViralComparisons(db, 'p', targetBatch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    });
    assert.equal(targetRefresh.state, 'completed');
    assert.match(targetRefresh.message, /对照完成/);
    assert.match(targetRefresh.message, /有镜头 1 项/);
    assert.equal(targetModelCalls.length, 0, '没有口播台词时不调用文本模型');
    const legacyMaterialRows = () => Number((db.prepare(`SELECT count(*) AS value FROM live_mixcut_viral_comparisons
      WHERE kind='selling_point_materials' AND libraryId=?`).get(targetLibId) as { value: number }).value);
    assert.equal(legacyMaterialRows(), 0, '定向模式不写旧 selling_point_materials 文本匹配缓存');
    const targetRefreshAgain = await comparisons.refreshViralComparisons(db, 'p', targetBatch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    });
    assert.equal(targetRefreshAgain.state, 'completed');
    assert.match(targetRefreshAgain.message, /没有重新调用模型/);
    assert.equal(targetModelCalls.length, 0);
    assert.equal(targetRefreshAgain.view.sellingPointComparison.comparisonFingerprint,
      targetRefresh.view.sellingPointComparison.comparisonFingerprint);
    await assert.rejects(() => comparisons.compareSellingPointsWithMaterials(db, 'p', targetBatch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    }), /确定性对照|归纳摘要/);
    assert.equal(targetModelCalls.length, 0, '旧文本匹配入口在定向模式下拒绝且不调用模型');

    // 有摘要但素材尚无当前版本定向证据：待对照，不把未完成标成缺镜，也不调用文本模型。
    const pendingBatch = createBatchProduction(db, 'p', '定向待对照', undefined, { planningMode: 'formula' });
    const pendingAsset = await video('target-pending.mp4', 'olive', 3);
    const pendingBinding = registerFormulaAssetBinding(db, 'p', pendingBatch, { assetId: pendingAsset,
      sourcePath: '素材/M85_产品卖点展示_床头置物_小红书_单人出镜_放入绘本.mp4' });
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: pendingBinding.contentFingerprint, analysis: analysisOf('只有通用分析，尚无定向证据'),
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' },
    });
    const pendingView = comparisons.readViralComparisonsView(db, 'p', pendingBatch, {
      libraryId: targetLibId, platform: '小红书', model: fixedModel,
    });
    assert.equal(pendingView.sellingPointComparison.status, 'pending');
    assert.equal(pendingView.sellingPointComparison.themes[0]?.status, 'pending');
    assert.equal(pendingView.points.every(point => point.count === 0), true);
    assert.equal(pendingView.needsFootage.length, 0, '待对照不显示缺镜/补拍');
    assert.equal(pendingView.sellingPointMaterials.result, null);
    assert.equal(pendingView.sellingPointMaterials.stale, false);
    const pendingRefresh = await comparisons.refreshViralComparisons(db, 'p', pendingBatch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    });
    assert.equal(pendingRefresh.state, 'pending');
    assert.match(pendingRefresh.message, /^待对照：/);
    assert.equal(targetModelCalls.length, 0);
    assert.equal(legacyMaterialRows(), 0);

    // 定向模式下口播台词对照能力保留：使用已有口播台词的批次 + 目标摘要库，只调用口播对照、绝不调用卖点文本匹配。
    const callsBeforeTargetVoice = targetModelCalls.length;
    const targetVoiceRefresh = await comparisons.refreshViralComparisons(db, 'p', batch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    });
    assert.equal(targetVoiceRefresh.state, 'pending', '该批次素材尚无目标卖点库定向证据→对照待对照');
    assert.equal(targetModelCalls.length, callsBeforeTargetVoice + 1, '只发一次口播台词对照');
    assert.equal(targetModelCalls.at(-1), 'review_voice_lines_with_selling_points');
    assert.equal(targetModelCalls.includes('compare_selling_points_with_materials'), false,
      '定向模式绝不再调用文本模型做卖点匹配');
    const targetVoiceRefreshAgain = await comparisons.refreshViralComparisons(db, 'p', batch, {
      libraryId: targetLibId, model: targetModel, signal: new AbortController().signal,
    });
    assert.equal(targetVoiceRefreshAgain.state, 'pending');
    assert.equal(targetModelCalls.length, callsBeforeTargetVoice + 1, '口播对照按缓存命中不重复调用模型');
    assert.equal(targetVoiceRefreshAgain.view.voiceLineReview.stale, false);

    // 旧版本（无摘要）仍走兼容路径，旧接口与 voice-line review 缓存能力保持。
    const legacyView = comparisons.readViralComparisonsView(db, 'p', batch, { libraryId: library1.id, model: fixedModel });
    assert.equal(legacyView.sellingPointComparison.mode, 'legacy');
    assert.equal(legacyView.comparisonVersion, 'viral-selling-point-comparison/1');
    assert.ok(legacyView.sellingPointMaterials.result, '旧版本旧文本对照结果仍可读');
    assert.equal(legacyView.sellingPointMaterials.stale, false);
    assert.equal(legacyView.voiceLineReview.result?.lines.length, 2);
  }

  console.log('viral-comparisons: 对照结果、编号过滤、缓存、换模型不算过期、重新对照、跳过与自动对照、口播台词合并通过');
} finally {
  db.close();
  // 素材分析还会打开临时数据根下的应用库，Windows 删除目录前需释放该连接。
  const { closeDb } = await import('../lib/db.ts');
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
