import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 票 09：真实临时 SQLite + ffmpeg 媒体上的片段、说明、平台、类型与编号编辑。
 * 不调用模型；范围必须经过实际媒体核验，人工边界优先，字段版本参与保存和撤销。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-details-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousAsrKey = process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
const previousAsrUrl = process.env.CREATIVE_STUDIO_VOLC_ASR_URL;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
// 原声边界用可控的假 ASR 身份写入缓存；不发起任何网络调用。
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
const dbPath = path.join(root, 'workbench.db');
let db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','资料编辑');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { LIVE_MIXCUT_MIGRATIONS } = await import('../lib/live-mixcut/schema.ts');
  const latestSchemaVersion = LIVE_MIXCUT_MIGRATIONS.at(-1)?.version;
  const { createBatchProduction, createBatchProductionVersion, updateBatchProductionStatus } =
    await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, saveFormulaMaterialNote } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { saveFormulaMaterialDetails, undoFormulaMaterialDetails } =
    await import('../lib/live-mixcut/formula/material-details.ts');
  const { readFormulaMaterialDetailAssignments } =
    await import('../lib/live-mixcut/formula/material-detail-store.ts');
  const { BatchDomainError } = await import('../lib/live-mixcut/errors.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  // 先模拟一个 v14 数据库：保留已有批次资料，再由 v15 增量升级；重复检查不得重复迁移。
  db.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  const appliedAt = new Date().toISOString();
  for (const migration of LIVE_MIXCUT_MIGRATIONS.filter(item => item.version <= 14)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO live_mixcut_schema_migrations (version,appliedAt) VALUES (?,?)')
      .run(migration.version, appliedAt);
  }
  db.prepare(`INSERT INTO live_mixcut_projects
    (id,name,productName,exportDirName,createdAt,updatedAt) VALUES (?,?,?,?,?,?)`)
    .run('legacy-batch', '旧批次', '旧商品', 'legacy', appliedAt, appliedAt);
  assert.equal(Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_mixcut_formula_material_detail_versions'").get()),
    false);
  const migrated = await checkBatchProductionReadiness(options);
  assert.equal(migrated.available, true);
  assert.equal(migrated.targetVersion, latestSchemaVersion);
  assert.equal(migrated.appliedVersions.includes(15), true);
  assert.equal(migrated.appliedVersions.includes(16), true);
  assert.equal((db.prepare("SELECT name FROM live_mixcut_projects WHERE id='legacy-batch'").get() as { name: string } | undefined)?.name, '旧批次',
    '升级保留已有批次资料');
  assert.equal(Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_mixcut_formula_material_detail_versions'").get()),
    true);
  const rerun = await checkBatchProductionReadiness(options);
  assert.equal(rerun.available, true);
  assert.equal(rerun.schemaState, 'current');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_schema_migrations WHERE version=?')
    .get(latestSchemaVersion) as { count: number }).count,
    1, '重复安全检查不会重复迁移');
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  const batch = createBatchProduction(db, 'p', '资料编辑验收', undefined, { planningMode: 'formula' });

  const media = path.join(root, 'source.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=96x160:r=25:d=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', media]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: media, displayName: 'source.mp4' });
  const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: '相机/G1_钩子.mp4' });
  const alias = registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: '备份/G1_同一素材.mp4' });

  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: binding.contentFingerprint,
    analysis: {
      method: VIDEO_ACTION_ANALYSIS_METHOD,
      durationUs: 3_000_000,
      summary: '人物从桌面拿起产品并转了一圈',
      sellingPoints: ['金属脚'],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [500_000],
      usableRanges: [{ startUs: 200_000, endUs: 2_800_000, qualityScore: 0.9 }],
      scenes: [],
      action: {
        description: '拿起并转动产品',
        seen: true,
        kind: 'discrete',
        startUs: 1_000_000,
        doneUs: 2_000_000,
        endUs: 2_800_000,
        prepUs: [800_000, 950_000],
        reason: '动作完整',
        stepUs: 100_000,
      },
    },
    provider: { id: 'fixture', name: '验收画面', model: 'fixture/1' },
  });

  const notes = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, binding.id, {
    expectedRevision: notes.revision,
    expectedProfileId: null,
    content: {
      description: '原始画面说明',
      category: '外观展示',
      sellingPoints: ['金属脚'],
      actions: ['旋转展示'],
      speech: 'no',
      evidence: [],
    },
  });
  const originalProfile = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === binding.id)!.profile!;
  let view = readFormulaMaterialView(db, 'p', batch);
  const initialInputRevision = view.revision;
  const initialRange = await saveFormulaAssetRanges(db, 'p', batch, {
    assetId,
    contentFingerprint: binding.contentFingerprint,
    expectedInputRevision: initialInputRevision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '原始片段', inUs: 200_000, outUs: 2_800_000, protected: null }],
  });
  assert.equal(initialRange.items.find(item => item.assetId === assetId)?.saved?.revision, 1);
  view = readFormulaMaterialView(db, 'p', batch);
  let item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.sources.length, 2, '同内容两个来源共享一条素材身份');
  assert.equal(item.descriptionBindingId, binding.id);
  assert.equal(item.descriptionProfileId, originalProfile.id);
  assert.equal(item.range?.revision, 1);
  const revisionBeforeEdit = view.revision;

  const combined = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    profile: {
      bindingId: binding.id,
      expectedProfileId: originalProfile.id,
      description: '修正后的画面说明',
    },
    range: { expectedRevision: 1, inUs: 500_000, outUs: 2_600_000 },
    platforms: { expectedRevision: 0, value: ['小红书'] },
    voiceOver: { expectedRevision: 0, value: false },
    logicalCode: { bindingId: binding.id, expected: 'G1', value: 'G9' },
  });
  assert.ok(combined.change?.profile);
  assert.ok(combined.change?.range);
  assert.ok(combined.change?.details);
  assert.ok(combined.change?.logicalCode);
  assert.equal(combined.revision, revisionBeforeEdit + 1, '一次有效资料修改只推进一个资料版本');
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '修正后的画面说明');
  assert.equal(item.category, '外观展示', '只改说明，其他人工内容字段保留');
  assert.deepEqual(item.sellingPoints, ['金属脚']);
  assert.deepEqual(item.actions, ['旋转展示']);
  assert.equal(item.speech, 'no');
  assert.equal(item.descriptionOrigin, 'manual');
  assert.equal(item.descriptionProfileId, combined.change.profile.afterProfileId);
  assert.deepEqual([item.usableInUs, item.usableOutUs], [520_000, 2_600_000],
    '预览与成片取用按人工决策向内对齐完整输出帧');
  assert.deepEqual(item.range?.ranges.map(range => [range.inUs, range.outUs]), [[500_000, 2_600_000]],
    '人工记录本身保留未对齐的精确决策值');
  assert.equal(item.rangeStatus, 'current');
  assert.equal(item.usableRangeOrigin, 'manual');
  assert.equal(item.range?.revision, 2);
  assert.equal(item.range?.ranges[0].protected, null, '动作打点保留为分析事实，不锁死人工片段');
  assert.deepEqual(item.platforms, ['小红书']);
  assert.equal(item.platformsOrigin, 'manual');
  assert.equal(item.voiceOver, false);
  assert.equal(item.voiceOverOrigin, 'manual');
  assert.equal(item.detailsRevision, 1);
  assert.equal(item.sources[0].platforms.includes('小红书'), true);
  assert.equal(item.sources[1].platforms.includes('小红书'), true, '同素材其他来源读取同一平台限制');
  assert.equal(item.sources.every(source => source.voiceOver === false), true, '同素材其他来源读取同一类型');
  assert.equal(item.sources.find(source => source.bindingId === binding.id)?.logicalCode, 'G9');
  assert.equal(item.sources.find(source => source.bindingId === alias.id)?.logicalCode, 'G1',
    '编号是来源级别名，不擅自改写同一素材的其他旧编号');
  assert.equal(view.revision, combined.revision);
  assert.equal(readFormulaMaterialView(db, 'p', batch).revision, combined.revision,
    '统一资料版本随有效编辑推进');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_material_profiles WHERE bindingId=?')
    .get(binding.id) as { count: number }).count, 2, '说明以新 revision 追加，旧记录保留');

  // 非法范围保留数据库旧值；起点/终点、真实时长与最短帧数都由服务端拒绝。
  const beforeInvalid = readFormulaMaterialView(db, 'p', batch);
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    range: { expectedRevision: 2, inUs: 2_500_000, outUs: 1_500_000 },
  }), /起点必须小于终点/);
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    range: { expectedRevision: 2, inUs: 500_000, outUs: 3_200_000 },
  }), /超出原片实际时长/);
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    range: { expectedRevision: 2, inUs: 1_500_000, outUs: 1_800_000 },
  }), /完整输出帧/);
  const afterInvalid = readFormulaMaterialView(db, 'p', batch);
  assert.deepEqual([afterInvalid.items[0].usableInUs, afterInvalid.items[0].usableOutUs],
    [beforeInvalid.items[0].usableInUs, beforeInvalid.items[0].usableOutUs]);
  assert.equal(afterInvalid.revision, beforeInvalid.revision, '非法范围不推进资料版本');

  // 字段隔离：只改平台时说明、范围、编号、类型不变；只改说明时平台、范围不变。
  const platformOnly = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    platforms: { expectedRevision: 1, value: ['抖音', '详情页'] },
  });
  assert.deepEqual(platformOnly.change?.details?.after.platforms, ['抖音', '详情页']);
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '修正后的画面说明');
  assert.deepEqual([item.usableInUs, item.usableOutUs], [520_000, 2_600_000]);
  assert.equal(item.sources.find(source => source.bindingId === binding.id)?.logicalCode, 'G9');
  const descriptionOnly = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    profile: {
      bindingId: binding.id,
      expectedProfileId: combined.change.profile.afterProfileId,
      description: '只修改说明',
    },
  });
  assert.equal(descriptionOnly.change?.range, undefined);
  assert.equal(descriptionOnly.change?.details, undefined);
  assert.equal(descriptionOnly.change?.logicalCode, undefined);
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.deepEqual(item.platforms, ['抖音', '详情页']);
  assert.equal(item.range?.revision, 2);

  // 旧表单版本不能覆盖后来完成的说明，也不能覆盖平台/类型字段。
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    profile: {
      bindingId: binding.id,
      expectedProfileId: combined.change.profile.afterProfileId,
      description: '旧表单说明',
    },
  }), (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    platforms: { expectedRevision: 1, value: ['淘宝信息流'] },
  }), (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '只修改说明', '说明冲突后仍是后来完成的值');
  assert.deepEqual(item.platforms, ['抖音', '详情页']);

  // 完整字段保存后一次撤销，恢复说明、范围、平台、类型和编号。
  const currentProfileId = item.descriptionProfileId!;
  const undoable = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    profile: {
      bindingId: binding.id,
      expectedProfileId: currentProfileId,
      description: '撤销目标说明',
    },
    range: { expectedRevision: 2, inUs: 300_000, outUs: 2_700_000 },
    platforms: { expectedRevision: 2, value: ['淘宝信息流'] },
    voiceOver: { expectedRevision: 2, value: true },
    logicalCode: { bindingId: binding.id, expected: 'G9', value: 'G7' },
  });
  assert.ok(undoable.change);
  {
    const typeNotes = readFormulaMaterialNotes(db, 'p', batch).items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(typeNotes.voiceOver, true);
    assert.notEqual(typeNotes.speech?.status, 'transcribed', '人工改类型不能伪造原声转写');
    const typedView = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === assetId)!;
    assert.equal(typedView.voiceOver, true);
    assert.equal(typedView.sources.every(source => source.voiceOver), true,
      '同素材其他来源读取同一人工类型');
  }
  const undoRevision = undoable.revision;
  const undoResult = undoFormulaMaterialDetails(db, 'p', batch, undoable.change);
  assert.equal(undoResult.revision, undoRevision + 1);
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '只修改说明');
  assert.deepEqual([item.usableInUs, item.usableOutUs], [520_000, 2_600_000]);
  assert.equal(item.range?.ranges[0].protected, null);
  assert.deepEqual(item.platforms, ['抖音', '详情页']);
  assert.equal(item.voiceOver, false);
  assert.equal(item.sources.find(source => source.bindingId === binding.id)?.logicalCode, 'G9');
  assert.equal(item.detailsRevision, 4, '撤销追加新版本，不就地改写已保存版本');
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_material_detail_versions
    WHERE collectionId=? AND assetId=?`).get(getFormulaCollection(db, 'p', batch)!.id, assetId) as { count: number }).count,
  4, '平台/类型历史完整保留');

  // 跨字段冲突：外部只改平台也会使整条撤销拒绝，不部分恢复说明或其他字段。
  item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === assetId)!;
  const conflictChange = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    profile: {
      bindingId: binding.id,
      expectedProfileId: item.descriptionProfileId,
      description: '跨字段撤销前说明',
    },
    range: { expectedRevision: item.range!.revision, inUs: 400_000, outUs: 2_500_000 },
    platforms: { expectedRevision: item.detailsRevision, value: ['小红书'] },
    logicalCode: { bindingId: binding.id, expected: 'G9', value: 'G6' },
  });
  assert.ok(conflictChange.change);
  const currentDetailsRevision = conflictChange.change.details!.after.revision;
  await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    platforms: { expectedRevision: currentDetailsRevision, value: ['详情页'] },
  });
  assert.throws(() => undoFormulaMaterialDetails(db, 'p', batch, conflictChange.change),
    (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '跨字段撤销前说明', '冲突时不部分恢复说明');
  assert.deepEqual([item.usableInUs, item.usableOutUs], [400_000, 2_480_000],
    '冲突时不部分恢复范围；生效范围按出点向内对齐完整帧');
  assert.deepEqual(item.platforms, ['详情页'], '保留其他窗口的新平台值');
  assert.equal(item.sources.find(source => source.bindingId === binding.id)?.logicalCode, 'G6',
    '冲突时不部分恢复编号');

  // 文件夹变化不能顺手改平台、类型或编号。
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId,
    folders: ['hook_opening', 'promo_ending'],
    expectedRevision: 0,
  });
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.deepEqual(item.platforms, ['详情页']);
  assert.deepEqual(item.folders, ['hook_opening', 'promo_ending']);
  assert.equal(item.sources.find(source => source.bindingId === binding.id)?.logicalCode, 'G6');

  // 人工边界可修正原声建议；保存不篡改原声识别事实。
  const speechMedia = path.join(root, 'speech.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=96x160:r=25:d=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', speechMedia]);
  const speechAssetId = await registerManagedCopy(db, 'p', { sourcePath: speechMedia, displayName: 'speech.mp4' });
  const voiceBinding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: speechAssetId, sourcePath: '语音/VO2_原声测试.mp4',
  });
  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true);
  saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: voiceBinding.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: {
      status: 'transcribed', algorithmVersion: 'formula-source-speech/1', executionReady: false,
      assetId: speechAssetId, contentFingerprint: voiceBinding.contentFingerprint, sourceId: 'fixture-source',
      mediaDurationUs: 3_000_000, reviewStatus: 'pending', text: '这款真舒服',
      words: [
        { text: '这款', startUs: 900_000, endUs: 1_200_000 },
        { text: '真', startUs: 1_200_000, endUs: 1_400_000 },
        { text: '舒服', startUs: 1_400_000, endUs: 1_700_000 },
      ],
      audioStreamIndex: 0, transcriptionIdentity: null,
    },
  });
  const voiceNote = readFormulaMaterialNotes(db, 'p', batch).items.find(candidate => candidate.bindingId === voiceBinding.id)!;
  assert.equal(voiceNote.speech?.status, 'transcribed');
  const speechInUs = voiceNote.speech!.inUs!;
  const speechOutUs = voiceNote.speech!.outUs!;
  await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId: speechAssetId,
    range: { expectedRevision: 0, inUs: speechInUs + 1, outUs: speechOutUs },
  });
  assert.deepEqual(readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === speechAssetId)?.range?.ranges
    .map(range => [range.inUs, range.outUs]), [[speechInUs + 1, speechOutUs]], '裁入原声建议内仍可保存人工边界');
  await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId: speechAssetId,
    range: { expectedRevision: 1, inUs: speechInUs - 100_000, outUs: speechOutUs + 100_000 },
  });
  const voiceItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === speechAssetId)!;
  assert.equal(voiceItem.range?.ranges[0].protected, null, '原声建议不锁死人工片段');
  assert.equal(voiceItem.sources.every(source => source.speech?.status === 'transcribed'), true);

  // 重启后所有有效值与版本回读一致。
  db.close();
  db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  view = readFormulaMaterialView(db, 'p', batch);
  item = view.items.find(candidate => candidate.assetId === assetId)!;
  assert.equal(item.description, '跨字段撤销前说明');
  assert.deepEqual([item.usableInUs, item.usableOutUs], [400_000, 2_480_000]);
  assert.deepEqual(item.platforms, ['详情页']);
  assert.equal(item.range?.ranges[0].protected, null);
  assert.equal(item.sources.length, 2);
  assert.equal(item.sources.every(source => source.platforms.includes('详情页')), true);
  assert.equal(readFormulaMaterialDetailAssignments(db, getFormulaCollection(db, 'p', batch)!.id, [assetId])
    .get(assetId)?.revision, 6);
  assert.equal(view.items.find(candidate => candidate.assetId === speechAssetId)?.range?.ranges[0].protected,
    null, '重启后人工片段仍不带自动保护');

  // 只读批次拒绝保存和撤销，但读取仍看到真实资料。
  createBatchProductionVersion(db, batch, { copyCount: 1 });
  updateBatchProductionStatus(db, 'p', batch, 'running');
  const frozen = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === assetId)!;
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId,
    platforms: { expectedRevision: frozen.detailsRevision, value: [] },
  }), /冻结/);
  assert.throws(() => undoFormulaMaterialDetails(db, 'p', batch, conflictChange.change), /冻结/);
  assert.equal(readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === assetId)?.description,
    '跨字段撤销前说明');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_material_organize_runs')
    .get() as { count: number }).count, 0, '资料编辑没有发起或伪造模型分析');

  console.log('formula-material-details: 合法/非法范围、人工边界优先、说明与范围字段隔离、平台/类型/编号、版本推进、多来源一致、完整撤销、跨字段冲突、只读拒绝与重启回读通过');
} finally {
  try { db.close(); } catch { /* already closed */ }
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousAsrKey === undefined) delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  else process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = previousAsrKey;
  if (previousAsrUrl === undefined) delete process.env.CREATIVE_STUDIO_VOLC_ASR_URL;
  else process.env.CREATIVE_STUDIO_VOLC_ASR_URL = previousAsrUrl;
  fs.rmSync(root, { recursive: true, force: true });
}
