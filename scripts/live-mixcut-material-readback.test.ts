import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import type { VideoAutomaticBoundaryFacts } from '../lib/media-core/effective-boundary-policy.ts';

/**
 * Ticket 05: material list/detail/editor must read the persisted boundary version,
 * never re-run the legacy trim or treat an old result as a completed Luna review.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-readback-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'workbench.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','回读');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const {
    formulaMaterialAnalysisGap, saveFormulaMaterialAnalysis,
  } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const {
    readFormulaMaterialNotes, saveFormulaMaterialNote,
  } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { BatchDomainError } = await import('../lib/live-mixcut/errors.ts');
  const { saveFormulaLunaBindingDecision } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
  const {
    formatBoundarySeconds,
    formulaBoundaryEdgeLabel, formulaBoundaryGapMessages, formulaBoundaryHeadline,
    formulaBoundaryUserSummary, humanizeBoundaryDetails,
  } = await import('../lib/live-mixcut/formula/material-boundary-presentation.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD, readStoredVideoEffectiveBoundary,
    videoBoundaryAudioLabel, videoBoundaryLabel,
  } = await import('../lib/media-core/effective-boundary-policy.ts');
  const { CURRENT_LUNA_FINAL_METHOD } = await import('../lib/media-core/luna-boundary/final-method.ts');
  const { alignRangeInwardToFrames } = await import('../lib/media-core/render-contract.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '回读验收', undefined, { planningMode: 'formula' });
  const source = path.join(root, 'source.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=96x160:r=25:d=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', source]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: source });
  const binding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId, sourcePath: '原片/G1_旧视觉边界.mp4',
  });
  const collectionId = getFormulaCollection(db, 'p', batch)!.id;
  const durationUs = 8_000_000;
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: binding.contentFingerprint,
    provider: { id: 'legacy-vision', name: '旧画面模型', model: 'legacy-vision/1' },
    analysis: {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
      durationUs,
      summary: '旧视觉边界',
      sellingPoints: [],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [],
      scenes: [],
      boundary: {
        status: 'model_entire',
        startUs: 0,
        endUs: durationUs,
        evidence: {
          startReason: '旧模型判断开头可直接使用',
          endReason: '旧模型判断结尾可直接使用',
          startEvidence: [],
          endEvidence: [],
          usedAudioEvidence: false,
          reviewed: false,
        },
        raw: null,
        corrections: [],
      },
      usableRanges: [{ startUs: 0, endUs: durationUs, qualityScore: 1 }],
    },
  });

  const gap = formulaMaterialAnalysisGap(db, 'p', batch, ['G1']);
  assert.deepEqual(gap.missingCodes, ['G1'],
    '旧视觉边界仍可浏览，但不能冒充已完成新 Luna 流程');
  assert.equal(gap.missingSources, 1);
  const legacyNote = readFormulaMaterialNotes(db, 'p', batch).items
    .find(item => item.bindingId === binding.id)!;
  assert.equal(legacyNote.analysis?.boundaryVersion, 'legacy_visual');
  assert.match(videoBoundaryLabel(legacyNote.automaticBoundary!), /旧/,
    '旧视觉边界保留自己的范围与来源，不冒充 Luna 完成');
  assert.match(formulaBoundaryHeadline({
    boundary: legacyNote.automaticBoundary ?? null,
    version: legacyNote.analysis?.boundaryVersion ?? null,
    issues: legacyNote.analysis?.boundaryIssues ?? [],
    analysisPresent: true,
    analysisLegacy: false,
    manualStatus: null,
  }), /旧版自动边界/);
  assert.match(formulaBoundaryGapMessages({
    boundary: legacyNote.automaticBoundary ?? null,
    version: legacyNote.analysis?.boundaryVersion ?? null,
    issues: legacyNote.analysis?.boundaryIssues ?? [],
    analysisPresent: true,
    analysisLegacy: false,
    manualStatus: null,
    manualIssue: null,
  }).join('；'), /没有完成本轮 Luna 复核/);
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId,
    contentFingerprint: binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialView(db, 'p', batch).revision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '人工确认', inUs: 100_000, outUs: 7_900_000, protected: null }],
  });
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G1']).missingSources, 0,
    '合法人工范围可以直接解除旧版本缺口');

  const missingSource = path.join(root, 'missing.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=96x160:r=25:d=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', missingSource]);
  const missingAsset = await registerManagedCopy(db, 'p', { sourcePath: missingSource });
  const missingBinding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: missingAsset, sourcePath: '原片/G2_尚未分析.mp4',
  });
  const missingNote = readFormulaMaterialNotes(db, 'p', batch).items
    .find(item => item.bindingId === missingBinding.id)!;
  assert.equal(missingNote.automaticBoundary, null,
    '缺少画面分析时不能伪造旧首尾一秒建议');
  const missingItem = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === missingAsset)!;
  assert.deepEqual([missingItem.usableInUs, missingItem.usableOutUs], [null, null],
    '没有持久化边界时不能把全片或旧默认值当成生效范围');
  assert.equal(missingItem.needsModel, true);
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G2']).missingSources, 1);

  const visualFacts = (finalEndUs: number, suffix: string,
    contentFingerprint: string): VideoAutomaticBoundaryFacts => {
    const finalRangeUs = { startUs: 1_000_000, endUs: finalEndUs };
    const renderRangeUs = alignRangeInwardToFrames(finalRangeUs, durationUs)!;
    return {
    method: LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD,
    status: 'complete',
    route: 'non_speech_visual_inset',
    durationUs,
    coarseLocation: {
      status: 'complete',
      method: 'luna-coarse/1',
      rangeUs: { startUs: 0, endUs: finalEndUs + 1_000_000 },
      reference: { kind: 'coarse_location', method: 'luna-coarse/1', cacheKey: `coarse-${suffix}` },
      message: null,
    },
    startReview: {
      status: 'complete',
      method: 'luna-edge-review/1',
      windowUs: { startUs: 0, endUs: 3_000_000 },
      endpointUs: 0,
      reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: `start-${suffix}` },
      message: null,
    },
    endReview: {
      status: 'complete',
      method: 'luna-edge-review/1',
      windowUs: { startUs: Math.max(0, finalEndUs - 1_500_000), endUs: durationUs },
      endpointUs: finalEndUs + 1_000_000,
      reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: `end-${suffix}` },
      message: null,
    },
    reviewedRangeUs: { startUs: 0, endUs: finalEndUs + 1_000_000 },
    asr: { status: 'not_applicable', reference: null, wordRangeUs: null, cleaned: null, message: null },
    commands: { start: null, end: null },
    edges: {
      start: {
        source: 'visual_review_inset', status: 'resolved', basisUs: 0, offsetUs: 1_000_000,
        finalUs: 1_000_000,
        reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: `start-${suffix}` },
        reason: '按画面复核入点向内保留一秒',
      },
      end: {
        source: 'visual_review_inset', status: 'resolved', basisUs: finalEndUs + 1_000_000,
        offsetUs: -1_000_000, finalUs: finalEndUs,
        reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: `end-${suffix}` },
        reason: '按画面复核出点向内保留一秒',
      },
    },
    finalRangeUs,
    renderRangeUs,
    audio: {
      status: 'no_audio_stream', checked: false, reference: null, message: '没有音轨，不调用 ASR',
    },
    pendingReasons: [],
    warnings: [],
    failure: null,
    cacheIdentity: {
      method: CURRENT_LUNA_FINAL_METHOD,
      projectTaskScope: 'project:p',
      contentFingerprint,
      videoStream: {
        startUs: 0, endUs: durationUs, durationUs, frameRate: 25, variableFrameRate: false,
      },
      provider: { id: 'luna', model: 'gpt-5-6-luna-standard', executionScope: 'hosted' },
      methods: {
        coarse: 'luna-coarse/1', startReview: 'luna-edge-review/1', endReview: 'luna-edge-review/1',
        prompt: 'luna-boundary-prompt/1', sampling: 'boundary-sampling/1',
        motion: 'boundary-motion/1', parser: 'boundary-parser/1', asr: null,
      },
    },
    bindingInputs: {
      method: 'automatic-boundary-inputs/1', speechType: 'non_speech',
      speechTypeSource: 'legacy_code', plannedLine: null,
      asrCleaningMethod: null, manualRangeRevision: null,
    },
  };
  };

  const saveStoredFacts = (bindingId: string, contentFingerprint: string,
    facts: VideoAutomaticBoundaryFacts, summary: string) => {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint,
      provider: { id: 'fixture-vision', name: '画面观察', model: 'fixture-vision/1' },
      analysis: {
        method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
        durationUs,
        summary,
        sellingPoints: [],
        semanticTags: [],
        qualityIssues: [],
        coverFrameTimesUs: [],
        scenes: [],
        usableRanges: [{ startUs: 0, endUs: durationUs, qualityScore: 1 }],
      },
    });
    const note = readFormulaMaterialNotes(db, 'p', batch).items
      .find(item => item.bindingId === bindingId)!;
    saveFormulaLunaBindingDecision(db, {
      projectId: 'p',
      batchId: batch,
      collectionId,
      bindingId,
      contentFingerprint,
      inputFingerprint: note.inputFingerprint,
      decisionKey: randomUUID(),
      facts,
      analysisId: note.analysis?.id ?? null,
      assertActive: () => {},
      assertCurrent: () => {},
    });
  };

  const s01Facts = visualFacts(6_800_000, 's01', missingBinding.contentFingerprint);
  saveStoredFacts(missingBinding.id, missingBinding.contentFingerprint, s01Facts, 'S01 Luna 边界');
  const revisionBeforeReads = getFormulaCollection(db, 'p', batch)!.revision;
  const firstNotes = readFormulaMaterialNotes(db, 'p', batch);
  const secondNotes = readFormulaMaterialNotes(db, 'p', batch);
  const s01Note = firstNotes.items.find(item => item.bindingId === missingBinding.id)!;
  const s01NoteAgain = secondNotes.items.find(item => item.bindingId === missingBinding.id)!;
  assert.deepEqual([s01Note.automaticBoundary?.startUs, s01Note.automaticBoundary?.endUs],
    [1_000_000, 6_800_000]);
  assert.deepEqual([s01NoteAgain.automaticBoundary?.startUs, s01NoteAgain.automaticBoundary?.endUs],
    [1_000_000, 6_800_000], '连续刷新不能再次内缩');
  assert.deepEqual(s01NoteAgain.automaticBoundary?.automaticFacts?.reviewedRangeUs,
    { startUs: 0, endUs: 7_800_000 });
  assert.deepEqual(s01NoteAgain.automaticBoundary?.automaticFacts?.finalRangeUs,
    { startUs: 1_000_000, endUs: 6_800_000 });
  assert.deepEqual(s01NoteAgain.automaticBoundary?.automaticFacts?.renderRangeUs,
    { startUs: 1_000_000, endUs: 6_800_000 });
  assert.equal(s01NoteAgain.analysis?.boundaryVersion, 'luna_boundary_facts');
  assert.equal(getFormulaCollection(db, 'p', batch)!.revision, revisionBeforeReads,
    'read refresh does not write collection state');

  const s02Source = path.join(root, 's02.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=96x160:r=25:d=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s02Source]);
  const s02Asset = await registerManagedCopy(db, 'p', { sourcePath: s02Source });
  const s02Binding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: s02Asset, sourcePath: '原片/G3_S02.mp4',
  });
  const s02Facts = visualFacts(6_550_000, 's02', s02Binding.contentFingerprint);
  saveStoredFacts(s02Binding.id, s02Binding.contentFingerprint, s02Facts, 'S02 Luna 边界');
  const s02View = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.deepEqual([s02View.usableInUs, s02View.usableOutUs], [1_000_000, 6_520_000],
    '编辑器与预览从 renderRangeUs 初始化');
  assert.deepEqual(s02View.automaticBoundary?.automaticFacts?.finalRangeUs,
    { startUs: 1_000_000, endUs: 6_550_000 }, '原始决策范围仍单独保留');
  assert.deepEqual(s02View.automaticBoundary?.automaticFacts?.renderRangeUs,
    { startUs: 1_000_000, endUs: 6_520_000 });
  assert.equal(s02View.analysis?.boundaryVersion, 'luna_boundary_facts');
  assert.equal(formulaBoundaryEdgeLabel(s02View.automaticBoundary?.automaticFacts?.edges.start),
    'AI 画面判断 · 已确定');
  assert.equal(formulaBoundaryEdgeLabel(s02View.automaticBoundary?.automaticFacts?.edges.end),
    'AI 画面判断 · 已确定');
  assert.equal(formulaBoundaryHeadline({
    boundary: s02View.automaticBoundary ?? null,
    version: s02View.analysis?.boundaryVersion ?? null,
    issues: s02View.analysis?.boundaryIssues ?? [],
    analysisPresent: true,
    analysisLegacy: false,
    manualStatus: null,
  }), '按 Luna 复核内缩一秒');
  const observedAudioFacts = structuredClone(s01Facts);
  observedAudioFacts.audio = {
    status: 'transcribed', checked: true, reference: null, message: null,
  };
  const observedAudioBoundary = readStoredVideoEffectiveBoundary({
    automaticFacts: observedAudioFacts,
    startUs: observedAudioFacts.renderRangeUs?.startUs ?? null,
    endUs: observedAudioFacts.renderRangeUs?.endUs ?? null,
  })!;
  assert.equal(videoBoundaryAudioLabel(observedAudioBoundary),
    '已检查声音，未发现完整现场口令',
    '非口播只看到声音时不能谎称识别出口播台词');
  const failedAudioFacts = structuredClone(s01Facts);
  failedAudioFacts.audio = {
    status: 'failed', checked: false, reference: null, message: '声音检查失败；视觉边界成功仍可保留并重试',
  };
  const failedAudioBoundary = readStoredVideoEffectiveBoundary({
    automaticFacts: failedAudioFacts,
    startUs: failedAudioFacts.renderRangeUs?.startUs ?? null,
    endUs: failedAudioFacts.renderRangeUs?.endUs ?? null,
  })!;
  assert.equal(videoBoundaryAudioLabel(failedAudioBoundary),
    '声音检查失败；视觉边界成功仍可保留并重试');
  const evidencePending = structuredClone(s01Facts);
  evidencePending.status = 'needs_evidence';
  evidencePending.renderRangeUs = null;
  evidencePending.pendingReasons = ['口播身份待确认'];
  const evidenceBoundary = readStoredVideoEffectiveBoundary({ automaticFacts: evidencePending })!;
  assert.match(videoBoundaryLabel(evidenceBoundary), /待补证据/);
  const manualRequired = structuredClone(s01Facts);
  manualRequired.status = 'needs_manual';
  manualRequired.renderRangeUs = null;
  manualRequired.pendingReasons = ['不足 13 个完整输出帧'];
  assert.match(videoBoundaryLabel(readStoredVideoEffectiveBoundary({ automaticFacts: manualRequired })!), /需手动设置/);
  const failedBoundaryFacts = structuredClone(s01Facts);
  failedBoundaryFacts.status = 'failed';
  failedBoundaryFacts.renderRangeUs = null;
  failedBoundaryFacts.failure = {
    stage: 'end_review', code: 'provider_timeout', message: '出点复核超时',
  };
  assert.match(videoBoundaryLabel(readStoredVideoEffectiveBoundary({ automaticFacts: failedBoundaryFacts })!), /失败/);

  const collection = getFormulaCollection(db, 'p', batch)!;
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: s02Asset,
    contentFingerprint: s02Binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialView(db, 'p', batch).revision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '人工 S02', inUs: 1_100_000, outUs: 6_450_000, protected: null }],
  });
  const manualView = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.deepEqual(manualView.range?.ranges.map(range => [range.inUs, range.outUs]),
    [[1_100_000, 6_450_000]], '人工决策值原样保存');
  assert.deepEqual([manualView.usableInUs, manualView.usableOutUs], [1_120_000, 6_440_000],
    '预览与排时间使用人工范围的向内完整帧对齐值');
  assert.equal(manualView.rangeStatus, 'current');
  assert.equal(manualView.usableRangeOrigin, 'manual');

  // Historical rows predate the current immutability trigger. Drop it only in
  // this isolated fixture so the read projection is exercised against that shape.
  db.exec('DROP TRIGGER live_mixcut_formula_range_immutable');
  db.prepare(`UPDATE live_mixcut_formula_asset_ranges
    SET contentFingerprint='stale-content'
    WHERE collectionId=? AND assetId=? AND revision=(
      SELECT max(revision) FROM live_mixcut_formula_asset_ranges WHERE collectionId=? AND assetId=?
    )`).run(collection.id, s02Asset, collection.id, s02Asset);
  const staleManual = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.equal(staleManual.rangeStatus, 'stale_content');
  assert.match(staleManual.manualRangeIssue ?? '', /内容/);
  assert.equal(staleManual.usableRangeOrigin, 'automatic',
    '旧内容的人工范围不能覆盖当前素材');
  assert.deepEqual([staleManual.usableInUs, staleManual.usableOutUs], [1_000_000, 6_520_000]);

  const staleSaved = db.prepare(`SELECT contentJson FROM live_mixcut_formula_asset_ranges
    WHERE collectionId=? AND assetId=? ORDER BY revision DESC LIMIT 1`)
    .get(collection.id, s02Asset) as { contentJson: string };
  const legacyRanges = JSON.parse(staleSaved.contentJson) as {
    ranges: Array<{ id: string; label: string; inUs: number; outUs: number; protected: null }>;
  };
  legacyRanges.ranges.push({
    id: 'legacy-second-range', label: '旧多段', inUs: 6_700_000, outUs: 7_400_000, protected: null,
  });
  db.prepare(`UPDATE live_mixcut_formula_asset_ranges
    SET contentFingerprint=?, contentJson=?
    WHERE collectionId=? AND assetId=? AND revision=(
      SELECT max(revision) FROM live_mixcut_formula_asset_ranges WHERE collectionId=? AND assetId=?
    )`).run(s02Binding.contentFingerprint, JSON.stringify(legacyRanges),
    collection.id, s02Asset, collection.id, s02Asset);
  const multipleManual = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.equal(multipleManual.rangeStatus, 'unsupported_multiple');
  assert.match(multipleManual.manualRangeIssue ?? '', /一个连续/);
  assert.equal(multipleManual.usableRangeOrigin, 'automatic');
  assert.deepEqual([multipleManual.usableInUs, multipleManual.usableOutUs], [1_000_000, 6_520_000],
    '旧多段范围不能用 min/max 拼成一个伪连续范围');

  const beforeManualSave = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  const savedDetails = await saveFormulaMaterialDetails(db, 'p', batch, {
    assetId: s02Asset,
    range: {
      expectedRevision: beforeManualSave.range!.revision,
      inUs: 1_200_000,
      outUs: 6_400_000,
    },
  });
  assert(savedDetails.change?.range);
  const reopenedManual = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.deepEqual(reopenedManual.range?.ranges.map(range => [range.inUs, range.outUs]),
    [[1_200_000, 6_400_000]], '保存后重新读取人工决策值');
  assert.deepEqual([reopenedManual.usableInUs, reopenedManual.usableOutUs], [1_200_000, 6_400_000]);
  assert.equal(reopenedManual.rangeStatus, 'current');
  assert.equal(reopenedManual.usableRangeOrigin, 'manual');
  assert.deepEqual(reopenedManual.automaticBoundary?.automaticFacts?.finalRangeUs,
    { startUs: 1_000_000, endUs: 6_550_000 }, '人工保存不能覆盖自动边界事实');
  await assert.rejects(saveFormulaMaterialDetails(db, 'p', batch, {
    assetId: s02Asset,
    range: {
      expectedRevision: beforeManualSave.range!.revision,
      inUs: 1_300_000,
      outUs: 6_300_000,
    },
  }), (error: unknown) => error instanceof BatchDomainError && error.code === 'conflict');
  assert.deepEqual(readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)?.range?.ranges.map(range => [range.inUs, range.outUs]),
  [[1_200_000, 6_400_000]], '并发修订冲突不能覆盖已保存的人工范围');

  const notesBeforeMetadata = readFormulaMaterialNotes(db, 'p', batch);
  saveFormulaMaterialNote(db, 'p', batch, s02Binding.id, {
    expectedRevision: notesBeforeMetadata.revision,
    expectedProfileId: null,
    content: {
      description: '边界之外的人工说明', category: '展示', sellingPoints: [], actions: ['保持'],
      speech: 'no', evidence: [],
    },
  });
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: s02Asset, folders: ['selling_process'], expectedRevision: 0,
  });
  const metadataView = readFormulaMaterialView(db, 'p', batch).items
    .find(item => item.assetId === s02Asset)!;
  assert.equal(metadataView.description, '边界之外的人工说明');
  assert.deepEqual(metadataView.folders, ['selling_process']);
  assert.deepEqual(metadataView.automaticBoundary?.automaticFacts?.finalRangeUs,
    { startUs: 1_000_000, endUs: 6_550_000 }, '边界回读不覆盖说明和用途，自动事实也不被改写');
  assert.equal(metadataView.automaticBoundary?.automaticFacts?.status, 'needs_evidence',
    '人工范围修订后，旧的自动建议明确失效而非冒充当前结果');
  assert.deepEqual([metadataView.usableInUs, metadataView.usableOutUs], [1_200_000, 6_400_000],
    '人工范围仍优先于已失效的自动建议');
  assert.equal(formulaBoundaryHeadline({
    boundary: metadataView.automaticBoundary ?? null,
    version: metadataView.analysis?.boundaryVersion ?? null,
    issues: metadataView.analysis?.boundaryIssues ?? [],
    analysisPresent: true,
    analysisLegacy: false,
    manualStatus: metadataView.rangeStatus,
  }), '人工有效片段已生效', '人工已生效时标题不再附带“自动建议：边界待补证据”');
  const manualSummary = formulaBoundaryUserSummary({
    boundary: metadataView.automaticBoundary ?? null,
    version: metadataView.analysis?.boundaryVersion ?? null,
    issues: metadataView.analysis?.boundaryIssues ?? [],
    analysisPresent: true,
    analysisLegacy: false,
    manualStatus: metadataView.rangeStatus,
    manualRange: { startUs: 1_200_000, endUs: 6_400_000 },
    usableRange: { startUs: 1_200_000, endUs: 6_400_000 },
  });
  assert.equal(manualSummary.tone, 'ok');
  assert.equal(manualSummary.title, '当前按人工设定生效：1.2 – 6.4 秒');
  assert.equal(formatBoundarySeconds(8_553_333), '8.55');
  assert.equal(formatBoundarySeconds(1_940_000), '1.94');
  const humanized = humanizeBoundaryDetails([
    '模型端点未给出可精确到帧的数值；已按明确观察到的 formal 状态终点保守取 8.303s，原始响应保留',
    '模型粗定位状态为 uncertain，范围仅作为临时候选；必须由入点/出点复核决定最终边界',
    '自动边界事实状态为 needs_evidence',
    '入点复核未完成',
    '口播身份已变化，需要重新计算 Luna 边界',
    '人工有效片段修订已变化，需要重新计算',
    '入点复核未完成',
  ]);
  assert.equal(humanized.some(line => /\b(formal|uncertain|needs_evidence)\b/.test(line)), false,
    '面向用户的边界说明不应裸露英文内部状态名');
  assert.equal(humanized.includes('开头还没定好'), true);
  assert.equal(humanized.includes('自动识别没能定出完整开头和结尾'), false,
    '已有更具体原因时省略笼统的兜底状态提示');
  assert.equal(new Set(humanized).size, humanized.length, '说明列表去重');

  const changesBeforeReads = (db.prepare('SELECT total_changes() AS changes').get() as { changes: number }).changes;
  const actualFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('readback must not call a model or speech provider');
  }) as typeof fetch;
  try {
    readFormulaMaterialNotes(db, 'p', batch);
    readFormulaMaterialNotes(db, 'p', batch);
    readFormulaMaterialView(db, 'p', batch);
  } finally {
    globalThis.fetch = actualFetch;
  }
  assert.equal(fetchCalls, 0, '打开、刷新和展开资料不触发模型调用');
  assert.equal((db.prepare('SELECT total_changes() AS changes').get() as { changes: number }).changes,
    changesBeforeReads, '只读回读没有数据库写入');

  console.log('material readback: legacy gaps stay explicit and missing analysis synthesizes no range');
} finally {
  db.close();
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
}
