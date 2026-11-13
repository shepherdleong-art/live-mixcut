import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 票 02 的统一素材资料视图：
 * 按素材身份（projectId + contentFingerprint）去重，保留全部来源绑定、旧编号别名、
 * 文件名兼容字段、素材表字段、人工说明、有效片段、多来源约束与归档状态。
 *
 * 用真实临时 SQLite 与真实 ffmpeg 媒体；不调用任何模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-view-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
// 原声识别用可控的假服务身份，不发起任何网络调用。
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
const db = new Database(path.join(root, 'workbench.db'));
try {
  const { dataRoot } = await import('../lib/data-root.ts');
  assert.equal(dataRoot(), root);
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction, createBatchProductionVersion, updateBatchProductionStatus } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { readFormulaMaterialNotes, saveFormulaMaterialNote } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { markAssetArchived } = await import('../lib/live-mixcut/assets.ts');
  const { selectFormulaScript } = await import('../lib/live-mixcut/formula/script-selection.ts');
  const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
  // 新模块：统一素材资料视图（红阶段还不存在，import 会直接失败）。
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');

  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','统一资料'),('other','其他任务');");
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  const baseReadiness = await checkBatchProductionReadiness(options);
  seedLiveMixcutProjects(options, ['p', 'other']);
  assert.equal(baseReadiness.available, true, JSON.stringify(baseReadiness));
  const formulaReadiness = await checkBatchProductionReadiness(options);
  seedLiveMixcutProjects(options, ['p', 'other']);
  assert.equal(formulaReadiness.available, true, JSON.stringify(formulaReadiness));

  const batch = createBatchProduction(db, 'p', '统一资料批次', undefined, { planningMode: 'formula' });
  const otherBatch = createBatchProduction(db, 'p', '另一个集合', undefined, { planningMode: 'formula' });

  async function video(name: string, color: string, seconds = 1): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file, displayName: name });
  }

  // 同内容两个来源：编号 G1 与旧别名 G10；另一份同内容多来源保留别名 VO7。
  const red = await video('red.mp4', 'red', 2);
  const g1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '素材/G1_正面.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '素材/G10_旧别名.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '素材/GB9.preview.mp4' });
  const talking = registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '素材/VO7_口播_单人出镜_“这款坐着真舒服。”.mp4' });
  // 同内容第二个新来源：没有更明确资料，继承已有资料并保留来源。
  const redSecond = registerFormulaAssetBinding(db, 'p', batch, { assetId: red, sourcePath: '拍摄/原片_IMG_2026_001.mp4' });
  // 同名不同内容：不同素材身份，不互相覆盖。
  const blue = await video('second.mp4', 'blue', 2);
  registerFormulaAssetBinding(db, 'p', batch, { assetId: blue, sourcePath: '拍摄/原片_IMG_2026_001.mp4' });
  // 同内容但不同项目：不能混进本任务资料。
  await video('green.mp4', 'green', 2);
  const otherAsset = await registerManagedCopy(db, 'other', { sourcePath: path.join(root, 'green.mp4') });
  const otherBatchId = createBatchProduction(db, 'other', '其他批次', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'other', otherBatchId, { assetId: otherAsset, sourcePath: '素材/G1_正面.mp4' });

  // 素材表：旧平台标注、分组、台词、类型与全景属性进入明确字段。
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('素材');
  sheet.addRow(['逻辑编号', '画面描述', '素材分组', '平台标注', '口播台词', '类型', '是否全景']);
  sheet.addRow(['G1', '3cm 金属脚', '材质-金属', '抖快-淘宝信息流', '旧台词', '口播', '否']);
  let index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, { kind: 'materials', filename: '素材.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()), expectedRevision: index.revision });
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });
  index = getFormulaMaterialIndex(db, 'p', batch);

  // 画面分析（项目级，跨来源共享）与旧人工说明（按绑定，最近修订胜出）。
  saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: g1.contentFingerprint, analysis: {
    method: VIDEO_ACTION_ANALYSIS_METHOD,
    summary: '金属脚细节', sellingPoints: ['金属脚'], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [200_000],
    usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 1_000_000, description: '展示金属脚', labels: [], qualityScore: 0.8 }],
  }, provider: { id: 'fixture', name: '验收画面模型', model: 'fixture-vision' } });
  const firstNotes = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, g1.id, {
    expectedRevision: firstNotes.revision, expectedProfileId: null,
    content: { description: '旧人工说明 v1', category: '外观展示', sellingPoints: [], actions: ['正面展示'], speech: 'no', evidence: [] },
  });
  const secondNotes = readFormulaMaterialNotes(db, 'p', batch);
  assert.ok(secondNotes.revision > firstNotes.revision, '人工说明保存推进统一资料版本');
  // 同一绑定上的人工值只有一份（appendProfile），这里再加一份更新的，验证「最近修订」优先。
  saveFormulaMaterialNote(db, 'p', batch, g1.id, {
    expectedRevision: secondNotes.revision, expectedProfileId: secondNotes.items.find(item => item.bindingId === g1.id)?.profile?.id ?? null,
    content: { description: '旧人工说明 v2（最近）', category: '材质展示', sellingPoints: ['金属'], actions: ['转展示'], speech: 'no', evidence: [] },
  });
  assert.ok(readFormulaMaterialNotes(db, 'p', batch).revision > secondNotes.revision,
    '后续人工说明继续推进资料版本');

  // 口播原声缓存：读回实际原声与有效区间。
  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true, '测试用假 ASR 服务须可用');
  const speechWords = [
    { text: '这款', startUs: 300_000, endUs: 500_000 },
    { text: '坐着', startUs: 500_000, endUs: 700_000 },
    { text: '真', startUs: 700_000, endUs: 900_000 },
    { text: '舒服', startUs: 900_000, endUs: 1_100_000 },
  ];
  saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: talking.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { status: 'transcribed', algorithmVersion: 'formula-source-speech/1', executionReady: false,
      assetId: red, contentFingerprint: talking.contentFingerprint, sourceId: 'fixture-source',
      mediaDurationUs: 2_000_000, reviewStatus: 'pending', text: '这款坐着真舒服', words: speechWords,
      audioStreamIndex: 0, transcriptionIdentity: speechService.identity } as never,
  });

  // 人工有效片段（asset-ranges，按素材身份）。
  const inputRevisionBeforeRange = readFormulaMaterialView(db, 'p', batch).revision;
  const ranges = await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: red, contentFingerprint: g1.contentFingerprint,
    expectedInputRevision: inputRevisionBeforeRange, expectedRangeRevision: 0,
    confirmed: true, ranges: [{ label: '主展示', inUs: 200_000, outUs: 1_800_000, protected: null }],
  });
  assert.ok(ranges.items.find(item => item.assetId === red)?.saved, '有效片段已保存');

  // 统一视图。
  let view = readFormulaMaterialView(db, 'p', batch);
  assert.equal(view.collectionId, getFormulaCollection(db, 'p', batch)?.id);
  assert.equal(view.revision > 0, true);
  // 素材身份去重：同一指纹只出一条，全部来源可追溯。
  assert.equal(view.items.length, 2, `按素材身份去重后应有 2 条，实际 ${view.items.length}`);
  const redItem = view.items.find(item => item.assetId === red)!;
  const blueItem = view.items.find(item => item.assetId === blue)!;
  assert.ok(redItem && blueItem);
  assert.equal(redItem.sources.length, 5, '同内容全部来源都在');
  assert.equal(blueItem.sources.length, 1);
  assert.equal(redItem.contentFingerprint, g1.contentFingerprint);
  // 编号别名与旧编号映射。
  assert.deepEqual(redItem.codes.map(code => code.logicalCode).sort(), ['G1', 'G10', 'GB9', 'VO7'], '旧编号别名保留');
  assert.equal(redItem.codes.find(code => code.logicalCode === 'G1')?.defined, true, '素材表已定义');
  assert.equal(redItem.codes.find(code => code.logicalCode === 'G10')?.candidateAssetIds.length, 1, '旧别名仍是同一条素材');
  assert.equal(blueItem.codes.length, 0, '没有编号的素材不编造编号');
  // 来源级字段：文件名兼容读取进入明确字段。
  const g1Source = redItem.sources.find(source => source.bindingId === g1.id)!;
  assert.equal(g1Source.logicalCode, 'G1');
  assert.equal(g1Source.filenameCode, 'G1');
  assert.equal(g1Source.group, '材质-金属', '素材分组读素材表字段');
  assert.deepEqual(g1Source.platforms, ['淘宝信息流', '抖音'], '平台标注读素材表字段（平台固定顺序）');
  assert.equal(g1Source.plannedLine, '旧台词', '口播台词（计划台词）读素材表字段');
  assert.equal(g1Source.voiceOver, true, '素材表的计划台词明确表示口播，不依赖编号前缀');
  assert.equal(g1Source.wide, false);
  assert.equal(g1Source.wideExperience, false);
  // 表格口径与文件名口径都不丢，两者独立表达。
  assert.equal(g1Source.filename.platforms.length, 0, '文件名口径单独保留');
  assert.deepEqual(g1Source.filename.platforms, []);
  assert.equal(g1Source.filename.group, '');
  // 无编号原始文件名来源继承同内容已有资料。
  const rawSource = redItem.sources.find(source => source.bindingId === redSecond.id)!;
  assert.equal(rawSource.logicalCode, null, '原文件名没有编号');
  assert.equal(rawSource.filenameCode, null);
  assert.equal(rawSource.plannedLine, '旧台词', '继承素材表台词');
  assert.deepEqual(rawSource.platforms, ['淘宝信息流', '抖音'], '继承平台限定');
  assert.equal(rawSource.voiceOver, true, '同素材来源继承计划台词与口播类型');
  // 预览文件排除。
  assert.equal(redItem.sources.find(source => source.bindingId === g1.id)?.excluded, false);
  const previewSource = redItem.sources.find(source => source.sourcePath === '素材/GB9.preview.mp4')!;
  assert.equal(previewSource.excluded, true);
  assert.equal(previewSource.excludedReason, 'preview');
  // 说明：同素材多个旧人工值按最近修订解析。
  assert.equal(redItem.description, '旧人工说明 v2（最近）', '最近的人工修订生效');
  assert.equal(redItem.descriptionOrigin, 'manual');
  assert.equal(redItem.descriptionBasis, 'manual');
  // 画面分析 / 有效片段。
  assert.equal(redItem.usableInUs, 200_000);
  assert.equal(redItem.usableOutUs, 1_800_000);
  assert.equal(redItem.analysis !== null, true);
  // 原声事实（口播）。
  const talkingSource = redItem.sources.find(source => source.bindingId === talking.id)!;
  assert.equal(talkingSource.voiceOver, true, 'VO 编号是口播');
  assert.equal(talkingSource.plannedLine, '这款坐着真舒服。', '计划台词沿用绑定的文件名台词');
  assert.equal(talkingSource.speech?.status, 'transcribed');
  assert.equal(talkingSource.speech?.text, '这款坐着真舒服');
  assert.notEqual(talkingSource.speech?.inUs, null);
  // 用途（文件夹）：旧资料没有用途字段 → 空集合，仍可打开。
  assert.deepEqual(redItem.folders, []);
  assert.equal(blueItem.folders.length, 0);
  // 类型与全景。
  assert.equal(redItem.voiceOver, true, '素材级类型按有效资料');
  assert.equal(redItem.wide, false);
  assert.equal(redItem.wideExperience, false);
  // 档案状态。
  assert.equal(redItem.status, 'online');
  markAssetArchived(db, 'p', blue);
  view = readFormulaMaterialView(db, 'p', batch);
  assert.equal(view.items.find(item => item.assetId === blue)?.status, 'archived', '归档状态可回读');
  assert.equal(view.items.find(item => item.assetId === blue)?.available, false);

  // 旧消费方等价：公开资料读数、脚本素材清单和公式选片结果与改动前一致。
  const catalog = readViralMaterialCatalog(db, 'p', batch);
  assert.equal(catalog.items.some(item => item.logicalCode === 'G1' && item.description === '旧人工说明 v2（最近）'), true);
  // 写文案清单改读结构化资料；旧消费方仍能按同一编号和素材身份取用。
  const g1Catalog = catalog.items.find(item => item.logicalCode === 'G1')!;
  assert.deepEqual(g1Catalog.platforms, ['淘宝信息流', '抖音']);
  assert.equal(g1Catalog.group, '材质-金属');
  const selection = selectFormulaScript({ scriptNumber: '1', copyIndex: 1, codes: ['G1', 'VO7'],
    bindings: index.bindings.map(binding => ({ assetId: binding.assetId, contentFingerprint: binding.contentFingerprint,
      fileName: binding.sourceName, logicalCode: binding.logicalCode, available: binding.available, excludedReason: binding.excludedReason })) });
  assert.deepEqual(selection.codes.map(code => code.logicalCode), ['G1', 'VO7']);
  assert.equal(selection.codes.find(code => code.logicalCode === 'G1')?.missing, false);
  assert.equal(selection.codes.find(code => code.logicalCode === 'VO7')?.missing, false);
  assert.equal(selection.codes.find(code => code.logicalCode === 'VO7')?.file?.assetId, red, '同号多文件仍由同一素材身份选中');

  // 素材身份级人工保护：人工说明写在 G1 来源，另一个来源后来完成 AI。
  // 人工字段仍由素材身份共享；AI 只补齐没有被人工覆盖的字段。
  const collection = getFormulaCollection(db, 'p', batch)!;
  const profileNotes = readFormulaMaterialNotes(db, 'p', batch);
  const g1Note = profileNotes.items.find(item => item.bindingId === g1.id)!;
  const rawNote = profileNotes.items.find(item => item.bindingId === redSecond.id)!;
  const later = Date.now();
  db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
    (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    'identity-manual-description', collection.id, g1.id, 3, g1Note.inputFingerprint,
    JSON.stringify(g1Note.source),
    JSON.stringify({ description: '跨来源人工说明', category: '人工旧类别', sellingPoints: [],
      actions: ['人工动作'], speech: 'no', evidence: [] }),
    'manual', JSON.stringify({ basis: 'manual', manualFields: ['description'] }),
    new Date(later + 1_000).toISOString(),
  );
  db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
    (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    'identity-late-ai', collection.id, redSecond.id, 1, rawNote.inputFingerprint,
    JSON.stringify(rawNote.source),
    JSON.stringify({ description: '迟到 AI 说明', category: '迟到的 AI 类别', sellingPoints: ['AI 卖点'],
      actions: ['AI 动作'], speech: 'yes', evidence: [] }),
    'ai', JSON.stringify({ basis: 'video_frames' }), new Date(later + 2_000).toISOString(),
  );
  const identityView = readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === red)!;
  assert.equal(identityView.description, '跨来源人工说明', '人工说明按素材身份保护，不被另一来源的迟到 AI 覆盖');
  assert.equal(identityView.descriptionOrigin, 'manual');
  assert.equal(identityView.category, '材质展示', '早先人工改过的类别也继续按素材身份保护');
  assert.deepEqual(identityView.sellingPoints, ['金属']);
  assert.deepEqual(identityView.actions, ['转展示']);
  assert.equal(identityView.descriptionBindingId, g1.id, '说明仍指向人工修订所在来源，便于追溯与撤销');

  // 同一内容在新批次复用画面分析和原声缓存，但用途和人工说明仍按资料集合隔离。
  registerFormulaAssetBinding(db, 'p', otherBatch, { assetId: red, sourcePath: '其他批次/red.mp4' });
  const reused = readFormulaMaterialView(db, 'p', otherBatch).items.find(item => item.assetId === red)!;
  assert.equal(reused.analysis?.id, identityView.analysis?.id, '画面分析按项目内容指纹跨批次复用');
  assert.equal(reused.sources[0].speech?.status, 'transcribed', '原声识别缓存跨批次复用');
  assert.deepEqual(reused.folders, [], '用途不跨资料集合');
  assert.notEqual(reused.description, '跨来源人工说明', '人工说明不跨资料集合');

  // 旧绑定行若已有 wide/wideExperience/voLine 字段，旧值优先于文件名解析回退。
  // 模拟历史库增加过的列；当前正式迁移没有这些列，但旧资料索引仍要兼容。
  db.exec(`ALTER TABLE live_mixcut_formula_asset_bindings ADD COLUMN wide INTEGER;
    ALTER TABLE live_mixcut_formula_asset_bindings ADD COLUMN wideExperience INTEGER;
    ALTER TABLE live_mixcut_formula_asset_bindings ADD COLUMN voLine TEXT;`);
  db.prepare(`UPDATE live_mixcut_formula_asset_bindings
    SET wide=1, wideExperience=1, voLine='旧行台词' WHERE id=?`).run(g1.id);
  const legacyBinding = getFormulaMaterialIndex(db, 'p', batch).bindings.find(binding => binding.id === g1.id)!;
  assert.equal(legacyBinding.wide, true, '旧行 wide=1 不被无标记文件名覆盖');
  assert.equal(legacyBinding.wideExperience, true, '旧行 wideExperience=1 不被无标记文件名覆盖');
  assert.equal(legacyBinding.voLine, '旧行台词', '旧行口播台词优先于文件名回退');

  // 旧批次 / 只读批次。
  assert.equal(readFormulaMaterialView(db, 'p', otherBatch).items.length, 1, '资料集合按批次隔离');
  assert.throws(() => readFormulaMaterialView(db, 'other', batch), /不存在/);
  createBatchProductionVersion(db, batch, { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', batch, 'running');
  assert.throws(() => saveFormulaMaterialNote(db, 'p', batch, g1.id, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, expectedProfileId: null,
    content: { description: '冻结写入', category: '', sellingPoints: [], actions: [], speech: 'unknown', evidence: [] },
  }), /冻结/, '只读批次仍拒绝写入');
  // 只读批次读取资料不触发模型调用或重排：读取是纯读。
  const frozenView = readFormulaMaterialView(db, 'p', batch);
  assert.equal(frozenView.items.length, 2, '冻结批次资料仍可读取');

  // 没有新分类字段的旧资料可正常打开（本测试全程没有用途表）。
  console.log('formula-material-view: 素材身份去重、来源追溯、旧编号别名、兼容字段、人工说明最近修订、有效片段、原声、归档、只读批次与旧消费方等价通过');
} finally {
  db.close();
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT; else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
}
