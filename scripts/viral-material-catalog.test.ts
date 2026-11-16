import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ViralPlatform } from '../lib/live-mixcut/viral/platforms.ts';

// 文件名解析是纯函数：编造文件名，不连数据库。
const { parseMaterialFilename } = await import('../lib/live-mixcut/formula/parse.ts');
const { normalizeViralPlatforms } = await import('../lib/live-mixcut/viral/platforms.ts');

// 1. 分镜总表格式：第 3 段是素材分组，第 4 段是平台标注（按 _ 切分，从 0 数）。
const hook = parseMaterialFilename('G1_钩子镜头_悬念-抗造_抖快-淘宝信息流_单人出镜_成人跳坐.mp4');
assert.equal(hook.logicalCode, 'G1');
assert.equal(hook.group, '悬念-抗造');
assert.deepEqual(hook.platforms, ['淘宝信息流', '抖音'], '抖快算抖音，多平台按固定顺序列出');

const material = parseMaterialFilename('GB9_产品卖点展示_材质-牛皮_小红书_单人出镜_手指划过皮面.mp4');
assert.deepEqual([material.logicalCode, material.group, material.platforms], ['GB9', '材质-牛皮', ['小红书']]);

const detail = parseMaterialFilename('P3_产品卖点展示_全景_详情页_单人出镜.mp4');
assert.deepEqual([detail.logicalCode, detail.group, detail.platforms], ['P3', '全景', ['详情页']]);

// 全平台等于不限：平台数组为空。
const allPlatforms = parseMaterialFilename('S1_产品卖点展示_整体外观_全平台_无人出镜.mp4');
assert.deepEqual(allPlatforms.platforms, [], '全平台表示不限');
assert.equal(allPlatforms.group, '整体外观');

// 没写平台标注也是不限。
const noPlatform = parseMaterialFilename('G2_钩子镜头_悬念-承重_单人出镜.mp4');
assert.deepEqual(noPlatform.platforms, [], '没写平台标注表示不限');
assert.equal(noPlatform.group, '悬念-承重');

// 2. 文件名不按分镜总表格式时：分组为空、平台不限、不报错。
for (const name of ['red.mp4', 'G1.mp4', 'G1_正面.mp4', '没有编号_钩子镜头_悬念-抗造_抖快.mp4']) {
  const parsed = parseMaterialFilename(name);
  assert.equal(parsed.group, '', `${name} 的分组为空`);
  assert.deepEqual(parsed.platforms, [], `${name} 的平台不限`);
}

// 3. 原有返回字段的语义不变。
assert.equal(parseMaterialFilename('G10_大景.mp4').logicalCode, 'G10');
assert.equal(parseMaterialFilename('P100abc.mp4').logicalCode, null);
assert.equal(parseMaterialFilename('G1_预览_PREVIEW.mp4').excludedReason, 'preview');
assert.equal(parseMaterialFilename('VO7_口播_单人出镜_“客厅不大，还想放真皮沙发？”.mp4').voLine, '客厅不大，还想放真皮沙发？');
assert.equal(parseMaterialFilename('S1_整体外观_全平台_无人出镜.mp4').wide, true);
assert.equal(parseMaterialFilename('P3_全景_产品展示_单人出镜.mp4').wideExperience, true);

// 4. 平台换算本身：多平台用「-」连接；未知写法忽略，不报错。
assert.deepEqual(normalizeViralPlatforms('抖快'), ['抖音']);
assert.deepEqual(normalizeViralPlatforms('淘宝信息流'), ['淘宝信息流']);
assert.deepEqual(normalizeViralPlatforms('小红书-详情页'), ['小红书', '详情页']);
assert.deepEqual(normalizeViralPlatforms('抖快-淘宝信息流'), ['淘宝信息流', '抖音']);
assert.deepEqual(normalizeViralPlatforms('全平台'), []);
assert.deepEqual(normalizeViralPlatforms(''), []);
assert.deepEqual(normalizeViralPlatforms('没有这个平台'), []);

console.log('viral-material-catalog: 文件名分组与平台标注解析通过');

// 5. 素材清单：真实 SQLite 和文件；画面分析用假模型，原声结果直接写缓存。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-material-catalog-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
// 配一个本机回环的原声识别地址，只为拿到固定的服务身份；测试不发起任何识别请求。
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','素材清单');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
  const { isViralPlatformUsable } = await import('../lib/live-mixcut/viral/platforms.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  async function video(name: string, color: string, seconds = 1) {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  const batch = createBatchProduction(db, 'p', '素材清单', undefined, { planningMode: 'formula' });
  const red = await video('red.mp4', 'red', 3);
  const orange = await video('orange.mp4', 'orange');
  const purple = await video('purple.mp4', 'purple');
  const brown = await video('brown.mp4', 'brown');
  const green = await video('green.mp4', 'green', 3);
  const g1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: red,
    sourcePath: '素材/G1_钩子镜头_悬念-抗造_抖快-淘宝信息流_单人出镜_成人跳坐.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red,
    sourcePath: '素材/P3_产品卖点展示_全景_详情页_单人出镜.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: red,
    sourcePath: '素材/S5_产品卖点展示_整体外观_全平台_无人出镜.mp4' });
  const g2 = registerFormulaAssetBinding(db, 'p', batch, { assetId: orange,
    sourcePath: '素材/G2_钩子镜头_悬念-承重_小红书_单人出镜.mp4' });
  const platformSpecific = await video('platform-specific.mp4', 'navy');
  // 同一素材的两份来源各带不同编号和平台；按平台取清单时，编号也必须来自
  // 该平台选中的来源，不能拿另一份来源的编号配这份来源的文件。
  registerFormulaAssetBinding(db, 'p', batch, { assetId: platformSpecific,
    sourcePath: '素材/T1_产品展示_整体外观_抖音_无人出镜.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: platformSpecific,
    sourcePath: '素材/T2_产品展示_整体外观_小红书_无人出镜.mp4' });
  const vo1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: purple,
    sourcePath: '素材/VO1_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_无计划台词.mp4' });
  const vo2 = registerFormulaAssetBinding(db, 'p', batch, { assetId: brown,
    sourcePath: '素材/VO2_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“预算想买真皮沙发的，机会来了。”.mp4' });
  const vo3 = registerFormulaAssetBinding(db, 'p', batch, { assetId: green,
    sourcePath: '素材/VO3_通用口播话术_口播-真人站沙发旁_全平台_单人出镜_“真皮沙发难打理？那是十年前的事了。”.mp4' });
  // 没有编号和预览文件不产生新候选；同一素材的预览别名也不能借另一个来源混进来。
  registerFormulaAssetBinding(db, 'p', batch, { assetId: orange, sourcePath: '素材/正面.mp4' });
  registerFormulaAssetBinding(db, 'p', batch, { assetId: orange, sourcePath: '素材/G9_钩子镜头_悬念-抗造_抖快_PREVIEW.mp4' });
  assert.deepEqual([g2.logicalCode, vo2.logicalCode], ['G2', 'VO2'], '绑定按文件名读出编号，口播由 VO 编号判断');

  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true, '测试环境里的原声识别服务已配置');
  // 先写原声缓存：分析时直接复用，不向占位地址发请求。
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo1.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: purple,
      contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: '三二一开始。买皮沙发踩过坑的，先别划走。OK.',
      words: [
        { text: '三二一开始', startUs: 0, endUs: 1_200_000 },
        { text: '买皮沙发踩过坑的', startUs: 1_200_000, endUs: 3_000_000 },
        { text: '先别划走', startUs: 3_000_000, endUs: 4_000_000 },
        { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 },
      ], audioStreamIndex: 0, transcriptionIdentity: null } });
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo3.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: green,
      contentFingerprint: vo3.contentFingerprint, status: 'no_speech', sourceId: 'fixture-source',
      mediaDurationUs: 480_000 } });

  // 画面分析用可控的假回答；VO1、VO3 也分析，验证「确认没人声但可作为画面」。
  const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async () => ({
    method, durationUs: 3_000_000, summary: '红色布艺沙发正面，手按压坐垫',
    sellingPoints: ['坐垫易清洁'], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 3_000_000, description: '手按压坐垫', labels: [], qualityScore: 0.9 }],
  }) };
  let notes = readFormulaMaterialNotes(db, 'p', batch);
  await organizeFormulaMaterialNotes(db, 'p', batch,
    { expectedRevision: notes.revision, bindingIds: [g1.id, vo1.id, vo3.id] }, vision);
  const { readFormulaAssetRanges, saveFormulaAssetRanges } =
    await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const rangeView = readFormulaAssetRanges(db, 'p', batch);
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: red,
    contentFingerprint: g1.contentFingerprint,
    expectedInputRevision: rangeView.inputRevision,
    expectedRangeRevision: rangeView.items.find(item => item.assetId === red)?.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '人工确认画面', inUs: 600_000, outUs: 2_500_000, protected: null }],
  });
  const greenRangeView = readFormulaAssetRanges(db, 'p', batch);
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: green,
    contentFingerprint: vo3.contentFingerprint,
    expectedInputRevision: greenRangeView.inputRevision,
    expectedRangeRevision: greenRangeView.items.find(item => item.assetId === green)?.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '人工确认画面', inUs: 600_000, outUs: 2_500_000, protected: null }],
  });

  // 用途只作取用参考：多用途不会把同一素材拆成多个候选。
  saveFormulaMaterialFolders(db, 'p', batch, { assetId: red, folders: ['hook_opening', 'selling_process'],
    expectedRevision: 0 });
  saveFormulaMaterialFolders(db, 'p', batch, { assetId: purple, folders: ['speech_opening'],
    expectedRevision: 0 });

  const catalog = readViralMaterialCatalog(db, 'p', batch);
  notes = readFormulaMaterialNotes(db, 'p', batch);
  assert.equal(catalog.revision, notes.revision, '清单跟着素材资料版本走');
  assert.equal(catalog.platform, null);
  assert.deepEqual(catalog.items.map(item => item.logicalCode).sort(), ['G1', 'G2', 'T1', 'VO1', 'VO2', 'VO3'],
    '同一素材的多个旧别名只保留一个稳定编号；确认没人声的口播仍作为画面候选');

  const itemOf = (code: string) => catalog.items.find(item => item.logicalCode === code)!;
  const g1Item = itemOf('G1');
  assert.equal(g1Item.assetId, red);
  assert.equal(g1Item.contentFingerprint, g1.contentFingerprint);
  assert.equal(g1Item.category, '', '类别来自结构化资料，不从编号前缀猜');
  assert.equal(g1Item.group, '悬念-抗造');
  assert.deepEqual(g1Item.platforms, ['淘宝信息流', '抖音', '详情页'],
    '同一素材多个来源的明确平台标注全部保留');
  assert.equal(g1Item.fileName, 'G1_钩子镜头_悬念-抗造_抖快-淘宝信息流_单人出镜_成人跳坐.mp4');
  assert.equal(g1Item.description, '红色布艺沙发正面，手按压坐垫');
  assert.deepEqual(g1Item.sellingPoints, ['坐垫易清洁']);
  assert.deepEqual(g1Item.actions, ['手按压坐垫']);
  assert.deepEqual([g1Item.usableInUs, g1Item.usableOutUs], [600_000, 2_480_000],
    'the exact 2.50-second decision is read as the last complete 25 fps frame');
  assert.equal(g1Item.voiceOver, false);
  assert.deepEqual(g1Item.folders, ['hook_opening', 'selling_process']);
  assert.deepEqual(g1Item.sourceCodes, ['G1', 'P3', 'S5'], '旧别名只供追溯，不各算一个候选');
  assert.deepEqual(g1Item.missing, []);

  const g2Item = itemOf('G2');
  assert.deepEqual(g2Item.platforms, ['小红书']);
  assert.deepEqual(g2Item.missing, ['缺画面分析'], '没看画面的素材写明缺什么');
  assert.deepEqual([g2Item.description, g2Item.usableInUs, g2Item.usableOutUs], ['', null, null]);

  const vo1Item = itemOf('VO1');
  assert.equal(vo1Item.voiceOver, true);
  assert.equal(vo1Item.voLine, null, '没有计划台词时不伪造台词');
  assert.equal(vo1Item.speechText, '买皮沙发踩过坑的先别划走', '带清洗后的实际原声');
  assert.equal(vo1Item.voiceReference?.source, 'source_speech');
  assert.equal(vo1Item.voiceReference?.text, '买皮沙发踩过坑的先别划走');
  assert.equal(vo1Item.voiceReference?.plannedLine, null);
  assert.deepEqual([vo1Item.usableInUs, vo1Item.usableOutUs], [1_200_000, 4_200_000], '口播按原声起止算有效片段');
  assert.deepEqual(vo1Item.missing, []);

  const vo2Item = itemOf('VO2');
  assert.deepEqual(vo2Item.missing, ['缺原声识别：尚未识别', '缺画面分析'], '没识别原声的口播写明真实缺口');
  assert.equal(vo2Item.speechText, null);

  const vo3Item = itemOf('VO3');
  assert.equal(vo3Item.voiceOver, false, '确认没人声不能当口播');
  assert.equal(vo3Item.voiceReference, null);
  assert.deepEqual(vo3Item.missing, [], '确认没人声但画面分析完整，不挡写脚本');
  assert.deepEqual([vo3Item.usableInUs, vo3Item.usableOutUs], [600_000, 2_480_000],
    '确认没人声的口播镜头沿用画面有效片段，仍可作为画面取用');

  // 6. 按平台取清单：同一素材只要有一份符合平台的来源就出现；编号、文件名和
  // 平台限制都取那份来源。只标了别的平台且没有不限来源的素材不出现。
  const platformCatalog = (platform: ViralPlatform) => readViralMaterialCatalog(db, 'p', batch, { platform });
  for (const [platform, expected] of [
    ['抖音', ['G1', 'T1', 'VO1', 'VO2', 'VO3']],
    ['淘宝信息流', ['G1', 'VO1', 'VO2', 'VO3']],
    ['小红书', ['G2', 'S5', 'T2', 'VO1', 'VO2', 'VO3']],
    ['详情页', ['P3', 'VO1', 'VO2', 'VO3']],
  ] as const) {
    const scoped = platformCatalog(platform);
    assert.equal(scoped.platform, platform);
    assert.deepEqual(scoped.items.map(item => item.logicalCode).sort(), [...expected].sort(), `${platform} 的清单`);
    assert(scoped.items.every(item => isViralPlatformUsable(item.platforms, platform)), `${platform} 的清单里没有别的平台的素材`);
  }
  const douyinPlatformSpecific = platformCatalog('抖音').items.find(item => item.assetId === platformSpecific)!;
  const xhsPlatformSpecific = platformCatalog('小红书').items.find(item => item.assetId === platformSpecific)!;
  assert.equal(douyinPlatformSpecific.logicalCode, 'T1');
  assert.equal(douyinPlatformSpecific.fileName.startsWith('T1_'), true);
  assert.equal(xhsPlatformSpecific.logicalCode, 'T2');
  assert.equal(xhsPlatformSpecific.fileName.startsWith('T2_'), true);
  assert.throws(() => readViralMaterialCatalog(db, 'p', batch, { platform: '快手' as unknown as ViralPlatform }), /平台/);

  console.log('viral-material-catalog: 清单去重、结构字段、平台合并、计划/实际原声与缺口语义通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
