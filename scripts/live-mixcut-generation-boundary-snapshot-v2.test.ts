import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { CURRENT_LUNA_FINAL_METHOD } from '../lib/media-core/luna-boundary/final-method.ts';

/**
 * Ticket 06: freeze the effective boundary separately from the material view.
 *
 * The snapshot keeps the exact decision range and the inward render-aligned
 * range, including per-edge sources and version identities. Scheduling must
 * read that frozen state without consulting today's analysis or media row.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-generation-boundary-v2-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const db = new Database(path.join(root, 'test.db'));
const US = 1_000_000;

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','边界快照');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex, mapFormulaAssetBinding } =
    await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaAssetRanges, saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaLunaBindingDecision } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
  const {
    captureFormulaGenerationMaterialSnapshot, formulaGenerationBoundaryGap,
    formulaGenerationBoundaryForBinding, formulaGenerationMaterialSnapshot, speechCacheForGeneration,
  } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { decideLunaMaterialBoundary } = await import('../lib/live-mixcut/formula/effective-boundary-decision.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { saveFormulaSourceSpeechCache, formulaSourceSpeechFromCache, formulaVoiceoverSpeechGap } =
    await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { saveFormulaMaterialSpeechEvidence } = await import('../lib/live-mixcut/formula/material-speech-reference.ts');
  const { formulaLunaAsrReference } = await import('../lib/live-mixcut/formula/luna-boundary-orchestration.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '边界快照测试', undefined, { planningMode: 'formula' });

  let sequence = 0;
  async function video(seconds: number, withAudio = false): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg([
      '-f', 'lavfi', '-i', `color=0x202830:s=96x128:r=25:d=${seconds}`,
      ...(withAudio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'aac', '-shortest'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file,
    ]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  function saveAnalysis(contentFingerprint: string, durationUs: number, description: string) {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint,
      analysis: {
        method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
        durationUs,
        summary: description,
        sellingPoints: [],
        semanticTags: [],
        qualityIssues: [],
        coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: durationUs, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: durationUs, description, labels: [], qualityScore: 1 }],
      },
      provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1' },
    });
  }

  const provider = { id: 'luna-fixture', model: 'GPT-5-6-Luna-Standard', executionScope: 'hosted' };
  const evidence = {
    cacheIdentity: {
      method: CURRENT_LUNA_FINAL_METHOD,
      projectTaskScope: 'project:p',
      contentFingerprint: 'placeholder',
      provider,
      methods: {
        coarse: 'luna-coarse/1', startReview: 'luna-edge-review/1', endReview: 'luna-edge-review/1',
        prompt: 'luna-boundary-prompt/1', sampling: 'boundary-sampling/1',
        motion: 'boundary-motion/1', parser: 'boundary-parser/1', asr: null,
      },
    },
    videoStream: { startUs: 0, endUs: 8 * US, durationUs: 8 * US, frameRate: 25, variableFrameRate: false },
    coarseLocation: {
      status: 'complete' as const, method: 'luna-coarse/1', rangeUs: { startUs: 0, endUs: 7_550_000 },
      reference: { kind: 'coarse_location' as const, method: 'luna-coarse/1', cacheKey: 'coarse-s02' }, message: null,
    },
    startReview: {
      status: 'complete' as const, method: 'luna-edge-review/1',
      windowUs: { startUs: 0, endUs: 3 * US }, endpointUs: 0,
      reference: { kind: 'start_review' as const, method: 'luna-edge-review/1', cacheKey: 'start-s02' }, message: null,
    },
    endReview: {
      status: 'complete' as const, method: 'luna-edge-review/1',
      windowUs: { startUs: 5 * US, endUs: 8 * US }, endpointUs: 7_550_000,
      reference: { kind: 'end_review' as const, method: 'luna-edge-review/1', cacheKey: 'end-s02' }, message: null,
    },
  };

  const asset = await video(8);
  const binding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: asset, sourcePath: '素材/S02_产品展示_整体外观_抖音_无人出镜.mp4',
  });
  saveAnalysis(binding.contentFingerprint, 8 * US, '尾部倾斜的产品展示');
  const note = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === binding.id)!;
  const decision = decideLunaMaterialBoundary({
    ...evidence,
    cacheIdentity: { ...evidence.cacheIdentity, contentFingerprint: binding.contentFingerprint },
    voice: { status: 'no', source: 'legacy_code' },
    plannedLine: null,
    speech: { status: 'no_audio_stream' },
  });
  assert.equal(decision.status, 'complete');
  assert.deepEqual(decision.finalRangeUs, { startUs: 1_000_000, endUs: 6_550_000 });
  assert.deepEqual(decision.renderRangeUs, { startUs: 1_000_000, endUs: 6_520_000 });
  const collection = getFormulaCollection(db, 'p', batch)!;
  saveFormulaLunaBindingDecision(db, {
    projectId: 'p', batchId: batch, collectionId: collection.id,
    bindingId: binding.id, contentFingerprint: binding.contentFingerprint,
    inputFingerprint: note.inputFingerprint, decisionKey: 's02-luna-facts',
    facts: decision.facts!, analysisId: note.analysis?.id ?? null,
    assertActive: () => {}, assertCurrent: () => {},
  });

  const frozenAt = new Date().toISOString();
  const snapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), frozenAt);
  assert.equal(snapshot.structureVersion, 'formula-generation-material-snapshot/2');
  const frozen = snapshot.boundaries?.byBinding[binding.id];
  assert(frozen, 'the snapshot must freeze a boundary per binding');
  assert.equal(frozen.version, 'luna_boundary_facts');
  assert.equal(frozen.method, 'luna-boundary-facts/1');
  assert.equal(frozen.status, 'complete');
  assert.deepEqual(frozen.exactRangeUs, { startUs: 1_000_000, endUs: 6_550_000 });
  assert.deepEqual(frozen.renderRangeUs, { startUs: 1_000_000, endUs: 6_520_000 });
  assert.deepEqual(frozen.edges.start.source, 'visual_review_inset');
  assert.deepEqual(frozen.edges.end.source, 'visual_review_inset');
  assert.equal(frozen.edges.start.offsetUs, 1_000_000);
  assert.equal(frozen.edges.end.offsetUs, -1_000_000);
  assert.equal(frozen.cacheIdentity?.provider.model, 'GPT-5-6-Luna-Standard');
  assert.equal(frozen.durationUs, 8 * US);

  for (const [index, staleMethod] of [
    'formula-luna-binding-final/1',
    'formula-luna-binding-final/2',
    'formula-luna-binding-final/3',
  ].entries()) {
    const staleFacts = structuredClone(decision.facts!);
    staleFacts.cacheIdentity.method = staleMethod;
    saveFormulaLunaBindingDecision(db, {
      projectId: 'p', batchId: batch, collectionId: collection.id,
      bindingId: binding.id, contentFingerprint: binding.contentFingerprint,
      inputFingerprint: note.inputFingerprint, decisionKey: `s02-stale-method-${index}`,
      facts: staleFacts, analysisId: note.analysis?.id ?? null,
      assertActive: () => {}, assertCurrent: () => {},
    });
    const staleSnapshot = captureFormulaGenerationMaterialSnapshot(
      db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString(),
    );
    const staleState = staleSnapshot.boundaries?.byBinding[binding.id];
    assert(staleState);
    assert.notEqual(staleState.status, 'complete', `${staleMethod} must not freeze as a complete boundary`);
    assert.equal(staleState.renderRangeUs, null, `${staleMethod} must not provide a render range to generation`);
    assert.equal(staleState.stale, true, `${staleMethod} must be marked stale`);
    assert.equal(formulaGenerationBoundaryGap(staleSnapshot, ['S02']).missingSources, 1,
      `new generation must reject ${staleMethod}`);
  }

  const request = ({ input: { materialSnapshot: snapshot } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const selection = ({ slots: [{ slotId: 's02', logicalCode: 'S02', assetId: asset }] }) as unknown as
    import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const materials = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map());
  const file = materials.find(material => material.logicalCode === 'S02')!.files[0]!;
  assert.deepEqual(file.hardRange, { inUs: 1_000_000, outUs: 6_520_000 });
  assert.deepEqual([file.usableInUs, file.usableOutUs], [1_000_000, 6_520_000]);
  assert.equal(file.durationUs, 8 * US);

  const plan = assignFormulaVoice({
    script: { scriptNumber: '1', copyIndex: 1, lines: ['这一行读五秒。'], codes: ['S02'] },
    materials, judgment: null, voiceMode: 'mixed',
  });
  const timeline = arrangeFormulaTime({
    plan, materials, judgment: null, scriptNumber: '1', copyIndex: 1,
    narrations: [{ lineIndex: 0, text: '这一行读五秒。', durationUs: 5 * US, words: [] }],
  });
  const clips = timeline.clips.filter(clip => clip.assetId === asset);
  assert.ok(clips.length > 0);
  for (const clip of clips) {
    assert.ok(clip.sourceInUs >= 1_000_000, JSON.stringify(clip));
    assert.ok(clip.sourceOutUs <= 6_520_000, `scheduled out must stay at the inward frame, got ${clip.sourceOutUs}`);
  }
  assert.equal(Math.max(...clips.map(clip => clip.sourceOutUs)), 6_520_000,
    'tail continuation stops at the inward-aligned render end, not 6.55 or 6.56');

  // Current DB duration changes after the freeze must not affect /2 scheduling.
  db.prepare('UPDATE live_mixcut_assets SET mediaJson=? WHERE id=?').run(JSON.stringify({
    durationUs: 99 * US, durationSec: 99, mimeType: 'video/mp4',
  }), asset);
  const afterDurationEdit = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map());
  assert.equal(afterDurationEdit.find(material => material.logicalCode === 'S02')!.files[0]?.durationUs, 8 * US);

  // The old snapshot remains frozen after a manual edit; a new capture uses the manual range.
  const ranges = readFormulaAssetRanges(db, 'p', batch);
  const rangeItem = ranges.items.find(item => item.assetId === asset)!;
  await saveFormulaAssetRanges(db, 'p', batch, {
    assetId: asset, contentFingerprint: binding.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: rangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 1_200_000, outUs: 6_000_000 }],
  });
  assert.equal(buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map())
    .find(material => material.logicalCode === 'S02')!.files[0]?.hardRange?.outUs, 6_520_000,
  'an old request keeps the frozen automatic range');
  const manualSnapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
  const manual = manualSnapshot.boundaries?.byBinding[binding.id];
  assert(manual);
  assert.equal(manual.version, 'manual');
  assert.deepEqual(manual.exactRangeUs, { startUs: 1_200_000, endUs: 6_000_000 });
  assert.deepEqual(manual.renderRangeUs, { startUs: 1_200_000, endUs: 6_000_000 });

  // Gap preflight accepts manual or complete Luna facts and rejects legacy,
  // unknown, incomplete, and stale-looking states.
  assert.equal(formulaGenerationBoundaryGap(snapshot, ['S02']).missingSources, 0);
  assert.equal(formulaGenerationBoundaryGap(manualSnapshot, ['S02']).missingSources, 0);
  const legacySnapshot = structuredClone(snapshot);
  const legacyState = legacySnapshot.boundaries!.byBinding[binding.id];
  legacyState.version = 'legacy_visual';
  legacyState.method = 'legacy-visual/1';
  assert.equal(formulaGenerationBoundaryGap(legacySnapshot, ['S02']).missingSources, 1);
  const legacyCommandsSnapshot = structuredClone(snapshot);
  const legacyCommandsState = legacyCommandsSnapshot.boundaries!.byBinding[binding.id];
  legacyCommandsState.version = 'legacy_filming_commands';
  legacyCommandsState.method = 'filming-commands/1';
  assert.equal(formulaGenerationBoundaryGap(legacyCommandsSnapshot, ['S02']).missingSources, 1);
  const incompleteSnapshot = structuredClone(snapshot);
  const incompleteState = incompleteSnapshot.boundaries!.byBinding[binding.id];
  incompleteState.status = 'needs_evidence';
  incompleteState.renderRangeUs = null;
  assert.equal(formulaGenerationBoundaryGap(incompleteSnapshot, ['S02']).missingSources, 1);
  const unknownSnapshot = structuredClone(snapshot);
  unknownSnapshot.boundaries!.byBinding[binding.id].version = 'unknown';
  assert.equal(formulaGenerationBoundaryGap(unknownSnapshot, ['S02']).missingSources, 1);
  const tooShortSnapshot = structuredClone(snapshot);
  const tooShortState = tooShortSnapshot.boundaries!.byBinding[binding.id];
  tooShortState.exactRangeUs = { startUs: 1_000_000, endUs: 1_440_000 };
  tooShortState.renderRangeUs = { startUs: 1_000_000, endUs: 1_440_000 };
  assert.equal(formulaGenerationBoundaryGap(tooShortSnapshot, ['S02']).missingSources, 1);
  assert.equal(formulaGenerationBoundaryForBinding(request, binding.id)?.renderRangeUs?.endUs, 6_520_000);

  // Referenced ASR evidence is frozen even when today's service identity differs or is absent.
  const voiceAsset = await video(6, true);
  const voiceBinding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: voiceAsset, sourcePath: '素材/VO9_口播_口播-真人_抖音_单人出镜_“实际台词”.mp4',
  });
  saveAnalysis(voiceBinding.contentFingerprint, 6 * US, '口播画面');
  const voiceNote = readFormulaMaterialNotes(db, 'p', batch).items.find(item => item.bindingId === voiceBinding.id)!;
  const speechService = captureFormulaSpeechService();
  const cache = saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: voiceBinding.contentFingerprint,
    serviceIdentityJson: JSON.stringify({ provider: 'previous-asr', model: 'asr-old' }),
    result: {
      algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: voiceAsset,
      contentFingerprint: voiceBinding.contentFingerprint, status: 'transcribed', sourceId: voiceAsset,
      mediaDurationUs: 6 * US, reviewStatus: 'pending', text: '实际台词',
      words: [{ text: '实际台词', startUs: 2 * US, endUs: 4 * US }],
      audioStreamIndex: 0, transcriptionIdentity: speechService.identity,
    },
  });
  assert(cache);
  saveFormulaMaterialSpeechEvidence(db, {
    collectionId: collection.id, assetId: voiceAsset, contentFingerprint: voiceBinding.contentFingerprint,
    voice: { status: 'yes', source: 'vision_audio', reason: '口播', hasAudio: true,
      analysisId: voiceNote.analysis?.id ?? null },
    reference: {
      source: 'source_speech', text: '实际台词', plannedLine: '实际台词', actualText: '实际台词',
      inUs: 1_800_000, outUs: 4_200_000, mediaDurationUs: 6 * US, voiceStatus: 'yes',
      speechCacheId: cache.id, serviceIdentityJson: cache.serviceIdentityJson,
    },
  });
  const voiceNoteAfter = readFormulaMaterialNotes(db, 'p', batch).items
    .find(item => item.bindingId === voiceBinding.id)!;
  const asrReference = formulaLunaAsrReference(cache)!;
  const voiceDecision = decideLunaMaterialBoundary({
    cacheIdentity: {
      ...evidence.cacheIdentity, contentFingerprint: voiceBinding.contentFingerprint,
      provider: { id: 'asr-fixture', model: 'asr/1', executionScope: 'local' },
      methods: { ...evidence.cacheIdentity.methods, asr: 'formula-source-speech/1' },
    },
    videoStream: { startUs: 0, endUs: 6 * US, durationUs: 6 * US, frameRate: 25, variableFrameRate: false },
    coarseLocation: { status: 'complete', method: 'luna-coarse/1',
      rangeUs: { startUs: 1_000_000, endUs: 5 * US },
      reference: { kind: 'coarse_location', method: 'luna-coarse/1', cacheKey: 'coarse-vo9' }, message: null },
    startReview: { status: 'not_required', method: null, windowUs: null, endpointUs: null,
      reference: null, message: null },
    endReview: { status: 'not_required', method: null, windowUs: null, endpointUs: null,
      reference: null, message: null },
    voice: { status: 'yes', source: 'legacy_code' },
    plannedLine: '实际台词',
    speech: { status: 'transcribed', text: '实际台词',
      words: [{ text: '实际台词', startUs: 2 * US, endUs: 4 * US }],
      reference: asrReference, commandReference: asrReference },
  });
  assert.equal(voiceDecision.status, 'complete');
  assert.deepEqual(voiceDecision.finalRangeUs, { startUs: 1_500_000, endUs: 4_200_000 });
  const { readAutomaticVideoBoundaryFacts } = await import('../lib/media-core/effective-boundary-policy.ts');
  assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: voiceDecision.facts }).issues, []);
  saveFormulaLunaBindingDecision(db, {
    projectId: 'p', batchId: batch, collectionId: collection.id,
    bindingId: voiceBinding.id, contentFingerprint: voiceBinding.contentFingerprint,
    inputFingerprint: voiceNoteAfter.inputFingerprint, decisionKey: 'vo9-asr-facts',
    facts: voiceDecision.facts!, analysisId: voiceNoteAfter.analysis?.id ?? null,
    assertActive: () => {}, assertCurrent: () => {},
  });
  const voiceSnapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
  assert(voiceSnapshot.sourceSpeech.some(entry => entry.id === cache.id),
    'the referenced ASR row is part of the frozen evidence');
  const frozenVoice = voiceSnapshot.boundaries?.byBinding[voiceBinding.id];
  assert.equal(frozenVoice?.version, 'luna_boundary_facts');
  assert.equal(frozenVoice?.route, 'speech_asr');
  assert.equal(frozenVoice?.status, 'complete', JSON.stringify({
    plannedLine: frozenVoice?.bindingInputs?.plannedLine,
    notePlannedLine: readFormulaMaterialNotes(db, 'p', batch).items
      .find(item => item.bindingId === voiceBinding.id)?.plannedLine,
    pendingReasons: frozenVoice?.pendingReasons,
  }));
  assert.deepEqual(frozenVoice?.exactRangeUs, { startUs: 1_500_000, endUs: 4_200_000 });
  assert.deepEqual(frozenVoice?.renderRangeUs, { startUs: 1_520_000, endUs: 4_200_000 });
  assert.equal(frozenVoice?.edges.start.source, 'asr_cleaned');
  assert.equal(frozenVoice?.edges.end.source, 'asr_cleaned');
  assert.equal(formulaGenerationBoundaryGap(voiceSnapshot, ['VO9']).missingSources, 0);
  assert.equal(formulaVoiceoverSpeechGap(db, 'p', batch, ['VO9']).missingSources, 0,
    'the referenced ASR row satisfies the speech gap even though the current service is unconfigured');
  const voiceRequest = ({ input: { materialSnapshot: voiceSnapshot } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const voiceSelection = ({ slots: [{ slotId: 'vo9', logicalCode: 'VO9', assetId: voiceAsset }] }) as unknown as
    import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const voiceSpeechResult = formulaSourceSpeechFromCache(cache, voiceAsset, voiceAsset, '实际台词');
  const voiceMaterials = buildFormulaSchedulingMaterials(db, 'p', voiceRequest, voiceSelection,
    new Map([[voiceAsset, { stageId: 'speech', result: voiceSpeechResult }]]));
  const voiceFile = voiceMaterials.find(material => material.logicalCode === 'VO9')!.files[0]!;
  assert.deepEqual(voiceFile.hardRange, { inUs: 1_520_000, outUs: 4_200_000 });
  assert.deepEqual([voiceFile.usableInUs, voiceFile.usableOutUs], [1_800_000, 4_200_000],
    '排片仍用口播证据里的 0.2 秒原声范围，有效片段边界不改变排片余量');
  const voicePlan = assignFormulaVoice({
    script: { scriptNumber: '9', copyIndex: 1, lines: ['实际台词'], codes: ['VO9'] },
    materials: voiceMaterials, judgment: null, voiceMode: 'mixed',
  });
  const voiceTimeline = arrangeFormulaTime({
    plan: voicePlan, materials: voiceMaterials, judgment: null, scriptNumber: '9', copyIndex: 1, narrations: [],
  });
  assert.equal(voiceTimeline.sounds.find(sound => sound.kind === 'source')!.sourceOutUs, 4_200_000);
  for (const clip of voiceTimeline.clips.filter(clip => clip.assetId === voiceAsset)) {
    assert(clip.sourceInUs >= 1_520_000 && clip.sourceOutUs <= 4_200_000, JSON.stringify(clip));
  }

  const sameContentOther = saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: voiceBinding.contentFingerprint,
    serviceIdentityJson: JSON.stringify({ provider: 'another-asr', model: 'asr-other' }),
    result: {
      algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: voiceAsset,
      contentFingerprint: voiceBinding.contentFingerprint, status: 'transcribed', sourceId: voiceAsset,
      mediaDurationUs: 6 * US, reviewStatus: 'pending', text: '同内容但不同转写',
      words: [{ text: '同内容但不同转写', startUs: 1_000_000, endUs: 2_000_000 }],
      audioStreamIndex: 0, transcriptionIdentity: speechService.identity,
    },
  });
  assert(sameContentOther);
  saveFormulaMaterialSpeechEvidence(db, {
    collectionId: collection.id, assetId: voiceAsset, contentFingerprint: voiceBinding.contentFingerprint,
    voice: { status: 'yes', source: 'vision_audio', reason: '口播', hasAudio: true,
      analysisId: voiceNote.analysis?.id ?? null },
    reference: {
      source: 'source_speech', text: '同内容但不同转写', plannedLine: '实际台词', actualText: '同内容但不同转写',
      inUs: 800_000, outUs: 2_200_000, mediaDurationUs: 6 * US, voiceStatus: 'yes',
      speechCacheId: sameContentOther.id, serviceIdentityJson: sameContentOther.serviceIdentityJson,
    },
  });
  const exactSpeechSnapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert(exactSpeechSnapshot.sourceSpeech.some(entry => entry.id === cache.id),
    'the ASR row keyed by the frozen boundary must be captured even when the material reference points elsewhere');
  const exactRequest = ({ input: { materialSnapshot: exactSpeechSnapshot } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  assert.equal(speechCacheForGeneration(exactRequest, voiceAsset, voiceBinding.contentFingerprint, voiceBinding.id)?.id,
    cache.id, 'generation follows the frozen ASR reference, not merely matching content');
  const missingFrozen = structuredClone(exactSpeechSnapshot);
  missingFrozen.sourceSpeech = missingFrozen.sourceSpeech.filter(entry => entry.id !== cache.id);
  const missingRequest = ({ input: { materialSnapshot: missingFrozen } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  assert.equal(speechCacheForGeneration(missingRequest, voiceAsset, voiceBinding.contentFingerprint, voiceBinding.id),
    null, 'a same-content transcript cannot substitute for missing frozen ASR evidence');

  const aliasBinding = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: voiceAsset, sourcePath: '素材/VO99_口播_同内容另一绑定.mp4',
  });
  mapFormulaAssetBinding(db, 'p', batch, aliasBinding.id, {
    logicalCode: 'VO99', expectedRevision: getFormulaCollection(db, 'p', batch)!.revision,
  });
  const aliasSnapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert(aliasSnapshot.boundaries?.byAsset[voiceAsset]?.status === 'complete',
    'the donor binding still has a complete asset-level projection');
  const aliasWithoutBinding = structuredClone(aliasSnapshot);
  delete aliasWithoutBinding.boundaries!.byBinding[aliasBinding.id];
  assert(aliasWithoutBinding.view.items.find(item => item.assetId === voiceAsset)?.sources
    .some(source => source.bindingId === aliasBinding.id && source.logicalCode === 'VO99'),
  JSON.stringify(aliasWithoutBinding.view.items.find(item => item.assetId === voiceAsset)?.sources
    .map(source => ({ bindingId: source.bindingId, code: source.logicalCode }))));
  assert.equal(formulaGenerationBoundaryGap(aliasWithoutBinding, ['VO99']).missingSources, 1,
    'a missing binding decision cannot be satisfied by the same asset donor row');
  const aliasRequest = ({ input: { materialSnapshot: aliasWithoutBinding } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const aliasSelection = ({ slots: [{
    slotId: 'vo99', logicalCode: 'VO99', assetId: voiceAsset,
  }] }) as unknown as import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const aliasMaterials = buildFormulaSchedulingMaterials(db, 'p', aliasRequest, aliasSelection, new Map());
  assert.equal(aliasMaterials.find(material => material.logicalCode === 'VO99')?.files.length, 0,
    'scheduling must not donate another binding range to the missing binding');

  // /1 snapshots keep their old shape and do not gain the /2 boundary projection.
  const v1 = structuredClone(snapshot) as unknown as Record<string, unknown>;
  v1.structureVersion = 'formula-generation-material-snapshot/1';
  delete v1.boundaries;
  const parsedV1 = formulaGenerationMaterialSnapshot({ input: { materialSnapshot: v1 } } as never);
  assert.equal(parsedV1?.structureVersion, 'formula-generation-material-snapshot/1');
  assert.equal(parsedV1?.boundaries, undefined);
  assert.equal(getFormulaMaterialIndex(db, 'p', batch).bindings.length, 3);

  // New-rule generation rejects an old automatic result until analysis is
  // completed or a legal manual range is set; the manual path then succeeds.
  const preflightBatch = createBatchProduction(db, 'p', '生成前置检查', undefined, { planningMode: 'formula' });
  const legacyAsset = await video(4);
  const legacyBinding = registerFormulaAssetBinding(db, 'p', preflightBatch, {
    assetId: legacyAsset, sourcePath: '素材/P9_产品展示_整体外观_抖音_无人出镜.mp4',
  });
  saveAnalysis(legacyBinding.contentFingerprint, 4 * US, '旧分析边界');
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '抖音', 1, 3, 'P9', '合法文案'],
  ]);
  const imported = await createFormulaImportSession(db, 'p', preflightBatch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: readFormulaMaterialNotes(db, 'p', preflightBatch).revision,
  });
  confirmFormulaImportSession(db, 'p', preflightBatch, imported.id, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', preflightBatch).revision, excludedKeys: [],
  });
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
  production.packaging = { mode: 'none', templateIds: [] };
  db.exec(`CREATE TABLE IF NOT EXISTS final_edit_tts_providers
    (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT OR REPLACE INTO final_edit_tts_providers
      (id,name,type,baseUrl,apiKey,keyEnv,model,enabled)
      VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const settings = await saveFormulaSettings(db, 'p', preflightBatch, {
    expectedInputRevision: readFormulaMaterialView(db, 'p', preflightBatch).revision,
    expectedSettingsRevision: 0, scriptsSessionId: imported.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production },
  });
  await assert.rejects(() => createFormulaGenerationRequest(db, 'p', preflightBatch, {
    requestKey: 'legacy-boundary', settingsId: settings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', preflightBatch).revision,
    rulesVersion: 'formula-generation/2',
  }), /新规则确认的有效片段|请先点「分析素材」/);
  const preflightRanges = readFormulaAssetRanges(db, 'p', preflightBatch);
  const preflightRangeItem = preflightRanges.items.find(item => item.assetId === legacyAsset)!;
  await saveFormulaAssetRanges(db, 'p', preflightBatch, {
    assetId: legacyAsset, contentFingerprint: legacyBinding.contentFingerprint,
    expectedInputRevision: preflightRanges.inputRevision,
    expectedRangeRevision: preflightRangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 500_000, outUs: 3_500_000 }],
  });
  const accepted = await createFormulaGenerationRequest(db, 'p', preflightBatch, {
    requestKey: 'manual-boundary', settingsId: settings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', preflightBatch).revision,
    rulesVersion: 'formula-generation/2',
  });
  const acceptedSnapshot = formulaGenerationMaterialSnapshot(accepted)!;
  assert.equal(acceptedSnapshot.boundaries?.byBinding[legacyBinding.id]?.version, 'manual');

  console.log('generation boundary snapshot v2: exact/render, freeze, manual, gap, ASR evidence, /1 compatibility passed');
} finally {
  db.close();
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('formula-generation-boundary-v2-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
