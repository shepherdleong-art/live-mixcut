import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { CURRENT_LUNA_FINAL_METHOD } from '../lib/media-core/luna-boundary/final-method.ts';

/**
 * 工单 03：整批素材就绪判断。
 *
 * 最近一次分析只说明「这次跑完了没有」；整批计数按正式生成规则判断能不能成片。
 * 已停用单列，人工片段优先，有画面说明但缺有效片段仍算待处理。
 * 真实临时 SQLite 与真实 ffmpeg；不调用任何模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-readiness-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
const db = new Database(path.join(root, 'test.db'));
const US = 1_000_000;

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','就绪'),('other','别的任务');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex, setFormulaMaterialDisabled, setFormulaMaterialDisabledBatch } =
    await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaAssetRanges, saveFormulaAssetRanges, saveFormulaFullClipRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaLunaBindingDecision } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
  const { decideLunaMaterialBoundary } = await import('../lib/live-mixcut/formula/effective-boundary-decision.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { readFormulaMaterialReadiness } = await import('../lib/live-mixcut/formula/material-readiness.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '就绪批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  // 自动规则两端各内缩一秒；短片会让最终范围不足 13 帧，所以测试用 6 秒。
  // 每段画面内容不同，避免按内容指纹合并成同一素材。
  async function video(seconds = 6): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    const color = `0x${(0x101010 * sequence).toString(16).padStart(6, '0').slice(-6)}`;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=96x128:r=25:d=${seconds}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  function saveAnalysis(contentFingerprint: string, durationUs: number) {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint,
      analysis: {
        method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs, summary: '产品展示',
        sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: durationUs, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: durationUs, description: '产品展示', labels: [], qualityScore: 1 }],
      },
      provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture/1' },
    });
  }
  const provider = { id: 'luna-fixture', model: 'fixture-luna', executionScope: 'hosted' };
  function factsFor(contentFingerprint: string, durationUs: number, overrides: {
    startStatus?: 'complete' | 'pending';
    endStatus?: 'complete' | 'pending';
    coarseStatus?: 'complete' | 'pending';
  } = {}) {
    const referenceKind = (kind: 'coarse_location' | 'start_review' | 'end_review') => kind;
    return {
      cacheIdentity: {
        method: CURRENT_LUNA_FINAL_METHOD, projectTaskScope: 'project:p',
        contentFingerprint, provider,
        methods: { coarse: 'luna-coarse/1', startReview: 'luna-edge-review/1', endReview: 'luna-edge-review/1',
          prompt: 'luna-boundary-prompt/1', sampling: 'boundary-sampling/1', motion: 'boundary-motion/1',
          parser: 'boundary-parser/1', asr: null },
      },
      videoStream: { startUs: 0, endUs: durationUs, durationUs, frameRate: 25, variableFrameRate: false },
      coarseLocation: { status: overrides.coarseStatus ?? 'complete', method: 'luna-coarse/1',
        rangeUs: overrides.coarseStatus === 'pending' ? null : { startUs: 0, endUs: durationUs - 500_000 },
        reference: { kind: referenceKind('coarse_location'), method: 'luna-coarse/1', cacheKey: `coarse-${contentFingerprint.slice(0, 6)}` },
        message: null },
      startReview: { status: overrides.startStatus ?? 'complete', method: 'luna-edge-review/1',
        windowUs: { startUs: 0, endUs: 1_000_000 }, endpointUs: overrides.startStatus === 'pending' ? null : 0,
        reference: { kind: referenceKind('start_review'), method: 'luna-edge-review/1', cacheKey: `start-${contentFingerprint.slice(0, 6)}` },
        message: null },
      endReview: { status: overrides.endStatus ?? 'complete', method: 'luna-edge-review/1',
        windowUs: { startUs: durationUs - 1_500_000, endUs: durationUs },
        endpointUs: overrides.endStatus === 'pending' ? null : durationUs - 500_000,
        reference: { kind: referenceKind('end_review'), method: 'luna-edge-review/1', cacheKey: `end-${contentFingerprint.slice(0, 6)}` },
        message: null },
    };
  }
  function storeDecision(binding: { id: string; contentFingerprint: string }, durationUs: number, overrides = {}) {
    const collection = getFormulaCollection(db, 'p', batch)!;
    const note = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === binding.id)!;
    const decision = decideLunaMaterialBoundary({
      ...factsFor(binding.contentFingerprint, durationUs, overrides),
      // 夹具已把类型明确成画面镜头；事实必须用同一来源，否则会被判成口播身份已变化。
      voice: { status: 'no', source: 'manual' },
      plannedLine: null,
      speech: { status: 'no_audio_stream' },
    });
    assert(decision.facts, `decision must produce facts: ${decision.pendingReasons.join('；')}`);
    saveFormulaLunaBindingDecision(db, {
      projectId: 'p', batchId: batch, collectionId: collection.id,
      bindingId: binding.id, contentFingerprint: binding.contentFingerprint,
      inputFingerprint: note.inputFingerprint, decisionKey: `readiness-${binding.id.slice(0, 8)}`,
      facts: decision.facts, analysisId: note.analysis?.id ?? null,
      assertActive: () => {}, assertCurrent: () => {},
    });
    return decision;
  }

  // 这组夹具的口播类型来自旧编号兼容资料（M 编号本身不表达口播），
  // 用素材详情把类型明确成画面镜头，才能单独验证边界原因。
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  async function markNonVoice(assetId: string) {
    const current = (await import('../lib/live-mixcut/formula/material-view.ts'))
      .readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === assetId)!;
    await saveFormulaMaterialDetails(db, 'p', batch, {
      assetId, voiceOver: { expectedRevision: current.detailsRevision, value: false },
    });
  }

  // M1：完整 Luna 事实 → 就绪。
  const readyAsset = await video();
  const ready = registerFormulaAssetBinding(db, 'p', batch, { assetId: readyAsset, sourcePath: '素材/M1_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(readyAsset);
  saveAnalysis(ready.contentFingerprint, 6 * US);
  const readyDecision = storeDecision(ready, 6 * US);
  assert.equal(readyDecision.status, 'complete');

  // M2：只有画面说明，没有有效片段依据 → 缺画面分析/证据。
  const bareAsset = await video();
  const bare = registerFormulaAssetBinding(db, 'p', batch, { assetId: bareAsset, sourcePath: '素材/M2_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(bareAsset);
  saveAnalysis(bare.contentFingerprint, 6 * US);

  // M3：入点待复核。
  const startAsset = await video();
  const startPending = registerFormulaAssetBinding(db, 'p', batch, { assetId: startAsset, sourcePath: '素材/M3_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(startAsset);
  saveAnalysis(startPending.contentFingerprint, 6 * US);
  storeDecision(startPending, 6 * US, { startStatus: 'pending' });

  // M4：粗定位不足，两端都无法复核。
  const coarseAsset = await video();
  const coarsePending = registerFormulaAssetBinding(db, 'p', batch, { assetId: coarseAsset, sourcePath: '素材/M4_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(coarseAsset);
  saveAnalysis(coarsePending.contentFingerprint, 6 * US);
  storeDecision(coarsePending, 6 * US, { coarseStatus: 'pending', startStatus: 'pending', endStatus: 'pending' });

  // M5：完整自动事实 + 人工片段；人工优先，仍算就绪。
  const manualAsset = await video(4);
  const manual = registerFormulaAssetBinding(db, 'p', batch, { assetId: manualAsset, sourcePath: '素材/M5_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(manualAsset);
  saveAnalysis(manual.contentFingerprint, 4 * US);
  storeDecision(manual, 4 * US);
  const ranges = readFormulaAssetRanges(db, 'p', batch);
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: manualAsset, contentFingerprint: manual.contentFingerprint,
    expectedInputRevision: ranges.inputRevision,
    expectedRangeRevision: ranges.items.find(item => item.assetId === manualAsset)?.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 400_000, outUs: 2_800_000 }],
  });

  // M6：已停用。
  const disabledAsset = await video();
  const disabled = registerFormulaAssetBinding(db, 'p', batch, { assetId: disabledAsset, sourcePath: '素材/M6_产品展示_整体外观_抖音_无人出镜.mp4' });
  await markNonVoice(disabledAsset);
  saveAnalysis(disabled.contentFingerprint, 6 * US);
  storeDecision(disabled, 6 * US);
  setFormulaMaterialDisabled(db, 'p', batch, disabledAsset, true);

  // 同一编号两个来源：按绑定分别判断，不因一个来源就绪就掩盖另一个。
  const altAsset = await video();
  const alt = registerFormulaAssetBinding(db, 'p', batch, { assetId: altAsset, sourcePath: '素材/M1_产品展示_备选_抖音_无人出镜.mp4' });
  await markNonVoice(altAsset);
  saveAnalysis(alt.contentFingerprint, 6 * US);

  // 脚本引用：M1 被两条脚本引用；M3 被一条引用。
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow(['1', '抖音', 1, 5, '【M1】', '第一句。']);
  sheet.addRow(['2', '抖音', 2, 5, '【M1】【M3】', '第二句。']);
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()),
    expectedRevision: index.revision,
  });
  assert.deepEqual(session.preview.issues, [], JSON.stringify(session.preview.issues));
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });

  const view = readFormulaMaterialReadiness(db, 'p', batch);
  assert.equal(view.counts.total, 7, JSON.stringify(view.counts));
  assert.equal(view.counts.disabled, 1, '停用素材单列');
  // M1 的两个来源按各自绑定判断：一个完整就绪，一个只有说明没有有效片段。
  assert.equal(view.counts.pending, 4, `待处理应为 M1 备选/M2/M3/M4，实际 ${JSON.stringify(view.assets.map(asset => [asset.codes, asset.kind]))}`);
  assert.equal(view.counts.ready, 2, 'M1 主来源与 M5 人工片段就绪');

  const byCode = (code: string) => view.assets.filter(asset => asset.codes[0] === code);
  assert.equal(byCode('M1').filter(asset => asset.ready).length, 1);
  assert.equal(byCode('M1').filter(asset => asset.kind === 'needs_evidence').length, 1);
  assert.equal(byCode('M2')[0]!.kind === 'needs_evidence' || byCode('M2')[0]!.kind === 'no_analysis', true,
    `M2 只有说明没有有效片段，实际 ${byCode('M2')[0]!.kind}`);
  assert.equal(byCode('M3')[0]!.kind, 'start_pending');
  assert.equal(byCode('M3')[0]!.referencedScripts.join(','), '2', 'M3 只被脚本 2 引用');
  assert.equal(byCode('M4')[0]!.kind, 'coarse_pending');
  assert.equal(byCode('M5')[0]!.ready, true, '人工片段优先，完整自动事实不能把它判成待处理');
  assert.equal(byCode('M6')[0]!.disabled, true);

  // 只按当前勾选脚本收窄：M1 一条引用，M3 一条；M2/M4 不在勾选里。
  const scoped = readFormulaMaterialReadiness(db, 'p', batch, ['M1']);
  assert.equal(scoped.counts.pending, 1, '同编号的另一个来源仍按自己的绑定报缺口');
  assert.equal(scoped.counts.ready, 1);
  assert.equal(scoped.counts.disabled, 0, '范围外的停用项不混进所选脚本计数');
  assert.equal(scoped.assets.every(asset => asset.codes.every(code => code === 'M1')), true);
  const scopedBoth = readFormulaMaterialReadiness(db, 'p', batch, ['M1', 'M3']);
  assert.equal(scopedBoth.counts.pending, 2);
  assert.equal(scopedBoth.counts.ready, 1);
  assert.equal(scopedBoth.assets.find(asset => asset.codes[0] === 'M3')!.referencedScripts.join(','), '2');

  // 最近一次运行与整批计数分开：这里没有分析运行记录。
  assert.equal(view.lastRun, null);
  // 模拟「最近一次只跑了 M1」：运行记录只说明这次范围，不改整批判断。
  const now = new Date().toISOString();
  const readyNote = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === ready.id)!;
  db.prepare(`INSERT INTO live_mixcut_formula_material_organize_runs
    (id,collectionId,providerId,providerName,model,promptVersion,inputJson,state,total,succeeded,skipped,errorsJson,message,startedAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('run-single', getFormulaCollection(db, 'p', batch)!.id,
    'fixture', '可控画面', 'fixture/1', 'prompt/1', JSON.stringify({ bindingIds: [readyNote.bindingId] }),
    'completed', 1, 1, 0, '[]', null, now, now);
  const withRun = readFormulaMaterialReadiness(db, 'p', batch);
  assert.equal(withRun.lastRun?.total, 1, '最近一次运行只说明本次范围');
  assert.equal(withRun.lastRun?.succeeded, 1);
  assert.equal(withRun.lastRun?.codes.join(','), 'M1');
  assert.equal(withRun.counts.total, view.counts.total, '运行记录不改整批总数');
  assert.equal(withRun.counts.pending, view.counts.pending, '运行记录不改整批待处理数');

  // 文案检查：不再裸露「粗定位证据不足」「有效片段证据不足」等底层术语。
  const m4Asset = withRun.assets.find(asset => asset.codes[0] === 'M4')!;
  assert.equal(m4Asset.label, '画面扫描未完成');
  assert.equal(m4Asset.reasons.some(text => /粗定位证据|Luna/.test(text)), false,
    `面向用户的原因不应暴露底层术语: ${m4Asset.reasons.join('；')}`);
  assert.equal(m4Asset.canUseFullClip, true);

  // 一键/批量「使用全片」：无需打开弹窗即可直接将待处理素材设为全片就绪。
  const fullClipResult = await saveFormulaFullClipRanges(db, 'p', batch, {
    assetIds: [startAsset, coarseAsset],
  });
  assert.deepEqual(fullClipResult.updatedAssetIds.sort(), [startAsset, coarseAsset].sort());
  assert.equal(fullClipResult.skipped.length, 0);
  const afterFullClip = readFormulaMaterialReadiness(db, 'p', batch);
  assert.equal(afterFullClip.assets.find(asset => asset.assetId === startAsset)?.ready, true);
  assert.equal(afterFullClip.assets.find(asset => asset.assetId === coarseAsset)?.ready, true);
  assert.equal(afterFullClip.counts.pending, view.counts.pending - 2);

  // ── 工单 01：批量标为废片与恢复 ─────────────────────────────────────────
  // 批量要能一次处理「暂时无法分析」（M2 只有说明）和「无法整段使用」（M3/M4 未定片段）
  // 这类素材；同一条已经标为废片的素材算跳过，不重复写、不多推版本。
  const revisionBeforeBatch = getFormulaCollection(db, 'p', batch)!.revision;
  const markBatch = setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [bareAsset, manualAsset, disabledAsset, startAsset],
    disabled: true,
    expectedRevision: revisionBeforeBatch,
  });
  assert.deepEqual(markBatch.changedAssetIds.sort(), [bareAsset, manualAsset, startAsset].sort(),
    JSON.stringify(markBatch));
  assert.deepEqual(markBatch.unchangedAssetIds, [disabledAsset], '已经标为废片的素材按跳过回报，不重复写入');
  assert.equal(markBatch.changed.length, 4, '逐项回报 changed，界面才能说明成功范围');
  assert.equal(markBatch.changed.filter(item => item.changed).length, 3);
  assert.equal(getFormulaCollection(db, 'p', batch)!.revision, revisionBeforeBatch + 1, '一次批量只推进一次版本');
  const afterMark = readFormulaMaterialReadiness(db, 'p', batch);
  assert.equal(afterMark.counts.disabled, 4);
  assert.equal(afterMark.assets.find(asset => asset.assetId === bareAsset)?.disabled, true,
    '没有分析结论的素材同样可以标为废片');
  assert.equal(afterMark.assets.find(asset => asset.assetId === bareAsset)?.canMarkDiscarded, true);

  // 重复提交同一批不改数据。
  const revisionAfterMark = getFormulaCollection(db, 'p', batch)!.revision;
  const repeatBatch = setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [bareAsset, manualAsset], disabled: true, expectedRevision: revisionAfterMark });
  assert.deepEqual(repeatBatch.changedAssetIds, []);
  assert.equal(repeatBatch.unchangedAssetIds.length, 2);
  assert.equal(getFormulaCollection(db, 'p', batch)!.revision, revisionAfterMark, '没有变化就不改版本');

  // 版本过期时整批拒绝，一条也不写。
  assert.throws(() => setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [coarseAsset], disabled: true, expectedRevision: revisionBeforeBatch }),
  /刷新后重试/);
  assert.equal(readFormulaMaterialReadiness(db, 'p', batch).assets.find(asset => asset.assetId === coarseAsset)?.disabled, false);

  // 恢复：分析结论与人工有效片段都在，不用重做整理。
  const restoreBatch = setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [bareAsset, manualAsset, disabledAsset, startAsset], disabled: false,
    expectedRevision: getFormulaCollection(db, 'p', batch)!.revision });
  assert.deepEqual(restoreBatch.changedAssetIds.sort(), [bareAsset, manualAsset, disabledAsset, startAsset].sort());
  const restored = readFormulaMaterialReadiness(db, 'p', batch);
  assert.equal(restored.counts.disabled, 0);
  assert.equal(restored.assets.find(asset => asset.assetId === manualAsset)?.ready, true, '恢复后人工片段仍然就绪');
  assert.equal(restored.assets.find(asset => asset.assetId === bareAsset)?.available, true);
  const restoredBareNote = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === bare.id)!;
  assert.equal(restoredBareNote.analysis?.description, '产品展示', '恢复后画面分析结论还在');
  assert.equal(restoredBareNote.excluded, false);
  const restoredRange = readFormulaAssetRanges(db, 'p', batch).items.find(item => item.assetId === manualAsset);
  assert.deepEqual([restoredRange?.saved?.ranges[0]?.inUs, restoredRange?.saved?.ranges[0]?.outUs], [400_000, 2_800_000],
    '恢复使用保留人工有效片段');

  // 生成不使用废片：主镜头即使被人工指定到该原片也不取，补镜与替代池同样跳过。
  setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [bareAsset, startAsset], disabled: true,
    expectedRevision: getFormulaCollection(db, 'p', batch)!.revision });
  const { captureFormulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const frozen = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
  const generationRequest = ({ input: { materialSnapshot: frozen } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const generationSelection = ({ slots: [
    { slotId: 'm1', logicalCode: 'M1', assetId: readyAsset },
    // 人工指定到已标为废片的原片：编号仍在公式里，但不能拿废片填画面。
    { slotId: 'm2', logicalCode: 'M2', assetId: bareAsset },
  ] }) as unknown as import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const scheduled = buildFormulaSchedulingMaterials(db, 'p', generationRequest, generationSelection, new Map());
  assert.deepEqual(scheduled.find(material => material.logicalCode === 'M2')?.files, [], '废片不能当主镜头');
  const scheduledAssetIds = new Set(scheduled.flatMap(material => material.files.map(file => file.assetId)));
  assert.equal(scheduledAssetIds.has(bareAsset), false, '废片不进候选');
  assert.equal(scheduledAssetIds.has(startAsset), false, '补镜和替代从全量素材挑，也不能取废片');
  assert.equal(scheduledAssetIds.has(coarseAsset), true, '其余可用素材照常进入补镜与替代池');

  // 输入已锁定时，批量标记明确拒绝，不改任何数据。
  db.prepare(`INSERT INTO live_mixcut_production_versions
    (id,batchId,versionNumber,copyCount,defaultsJson,createdAt,inputState,frozenAt,planningMode)
    VALUES ('pv-lock',?,1,1,'{}',?,'frozen',?,'formula')`).run(batch, now, now);
  db.prepare('UPDATE live_mixcut_productions SET currentVersionId=? WHERE id=?').run('pv-lock', batch);
  const revisionWhileLocked = getFormulaCollection(db, 'p', batch)!.revision;
  assert.throws(() => setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [coarseAsset], disabled: true, expectedRevision: revisionWhileLocked }),
  /冻结/);
  assert.equal(getFormulaCollection(db, 'p', batch)!.revision, revisionWhileLocked, '锁定拒绝时不改版本');
  assert.equal(readFormulaMaterialReadiness(db, 'p', batch).assets.find(asset => asset.assetId === coarseAsset)?.disabled, false);
  db.prepare('UPDATE live_mixcut_productions SET currentVersionId=NULL WHERE id=?').run(batch);
  // 失败后手动设了片段，随后单独分析别的原片。仍须能在待处理中找到并重试失败项。
  {
    const assetId = await video();
    const failed = registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: 'C0970.MP4' });
    await markNonVoice(assetId);
    const collection = getFormulaCollection(db, 'p', batch)!;
    const insert = db.prepare(`INSERT INTO live_mixcut_formula_material_organize_runs
      (id,collectionId,providerId,providerName,model,promptVersion,inputJson,state,total,succeeded,skipped,errorsJson,message,startedAt,updatedAt)
      VALUES (?,?,'fixture','可控画面','fixture/1','prompt/1',?,?,1,?,0,?,NULL,?,?)`);
    insert.run('failed-video', collection.id, JSON.stringify({ bindingIds: [failed.id] }), 'failed', 0,
      JSON.stringify([{ bindingId: failed.id, stage: 'video', message: '模型正文为空' }]), now, now);
    await saveFormulaAssetRanges(db, 'p', batch, {
      assetId, contentFingerprint: failed.contentFingerprint,
      expectedInputRevision: readFormulaAssetRanges(db, 'p', batch).inputRevision,
      expectedRangeRevision: 0, confirmed: true, ranges: [{ inUs: 400_000, outUs: 2_800_000 }],
    });
    insert.run('other-video', collection.id, JSON.stringify({ bindingIds: [ready.id] }), 'completed', 1, '[]', now, now);
    const pending = () => readFormulaMaterialReadiness(db, 'p', batch).assets.find(item => item.assetId === assetId)!;
    assert.equal(pending().ready, false, '已保存人工片段不能隐藏画面分析失败');
    assert.equal(pending().label, '画面分析失败');
    assert.match(pending().reasons.join(' '), /模型正文为空/);
    assert.equal(pending().canUseFullClip, false, '补分析不能引导覆盖已有人工片段');
    assert.equal(readFormulaMaterialReadiness(db, 'p', batch, [failed.logicalCode!])
      .assets.find(item => item.assetId === assetId)?.ready, true, '按编号取段仍尊重已有人工片段');
    saveAnalysis(failed.contentFingerprint, 6 * US);
    assert.equal(pending().ready, true, '补齐分析后自动移出待处理');
    assert.equal(readFormulaAssetRanges(db, 'p', batch).items.find(item => item.assetId === assetId)?.saved?.ranges[0]?.inUs, 400_000);
  }
  console.log('material readiness: batch counts, per-binding classification, scope, plain labels and full-clip passed');
  console.log('material readiness: batch discard/restore keeps analysis and manual ranges, and generation never uses discarded footage');
} finally {
  db.close();
  (await import('../lib/db.ts')).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
