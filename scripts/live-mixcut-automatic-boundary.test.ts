import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import type { VideoContentAnalysis, VideoContentModel } from '../lib/media-core/adapters/video-analysis.ts';
import type { FormulaGenerationRequest } from '../lib/live-mixcut/formula/generation.ts';
import type { FormulaSelection } from '../lib/live-mixcut/formula/selection.ts';

/**
 * Historical direct-caller compatibility. The production analysis endpoint
 * always supplies the Luna boundary route; current end-to-end coverage lives
 * in `live-mixcut-luna-workflow-regression.test.ts`.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automatic-boundary-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://boundary-fixture.test';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'local-fixture-only';
const originalFetch = globalThis.fetch;
const db = new Database(path.join(root, 'test.db'));
const US = 1_000_000;
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','自动边界');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis, readFormulaMaterialAnalysis, formulaMaterialAnalysisGap } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { captureFormulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { FORMULA_MATERIAL_FOLDER_METHOD } = await import('../lib/live-mixcut/formula/material-folders.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '自动边界测试', undefined, { planningMode: 'formula' });
  let sequence = 0;
  async function video(seconds = 10, audio = false) {
    sequence += 1;
    const file = path.join(root, `${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=c=0x${(0x203040 + sequence * 0x10101).toString(16)}:s=96x128:r=25:d=${seconds}`,
      ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'aac', '-shortest'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
    return registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: `素材/M${sequence}_产品展示.mp4` });
  }
  const provider = { id: 'fixture', name: '本机测试', model: 'fixture' };
  function observed(seconds: number): VideoContentAnalysis {
    return { method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: seconds * US,
      summary: '产品展示', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [], scenes: [],
      folders: ['atmosphere_opening'], foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
      speechObservation: { onCamera: 'no', reason: '无人对镜说话' },
      usableRanges: [{ startUs: 0, endUs: seconds * US, qualityScore: 1 }],
      boundary: { status: 'model_entire', startUs: 0, endUs: seconds * US, raw: {}, corrections: [],
        evidence: { startReason: '全片', endReason: '全片', startEvidence: [], endEvidence: [], usedAudioEvidence: false, reviewed: false } },
      action: { description: '持续运镜', kind: 'continuous', seen: true, startUs: 0, endUs: seconds * US,
        doneUs: null, prepUs: null, reason: '', stepUs: 500_000 } };
  }
  let visionCalls = 0;
  let reviewCalls = 0;
  let asrCalls = 0;
  const model = (seconds = 10): VideoContentModel => ({ ...provider,
    analyze: async () => { visionCalls += 1; return observed(seconds); },
    reviewBoundary: async () => { reviewCalls += 1; throw new Error('legacy direct caller keeps the retired adapter unused'); } });
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/boundary-fixture\.test\//);
    const audio = Buffer.from(await ((init!.body as FormData).get('file') as Blob).arrayBuffer());
    assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
    asrCalls += 1;
    return Response.json({ text: '3 2 1 action. 产品展示。OK cut.', words: [
      { word: '3', start: 0.2, end: 0.4 }, { word: '2', start: 0.6, end: 0.8 },
      { word: '1', start: 1, end: 1.2 }, { word: 'action', start: 1.4, end: 1.8 },
      { word: '产品展示', start: 3, end: 7 }, { word: 'OK', start: 8.4, end: 8.5 }, { word: 'cut', start: 8.6, end: 8.8 },
    ] });
  };
  const readItem = (assetId: string) => readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === assetId)!;
  const analyze = (id: string, selectedModel: VideoContentModel | null) => organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, bindingIds: [id], rateLimitDelaysMs: [],
  }, selectedModel);
  const silent = await video();
  const silentRun = await analyze(silent.id, model());
  assert.equal(silentRun.run?.state, 'completed', JSON.stringify(silentRun.run?.errors));
  assert.deepEqual([readItem(silent.assetId).usableInUs, readItem(silent.assetId).usableOutUs], [US, 9 * US],
    'legacy direct callers preserve their frozen pre-Luna default');
  assert.equal(readItem(silent.assetId).automaticBoundary?.policy?.audioStatus, 'no_audio_stream');
  assert.equal(asrCalls, 0, '无音轨不调用识别');
  await analyze(silent.id, null);
  assert.equal(visionCalls, 1, '缓存重算不需要模型');

  const spoken = await video(10, true);
  await saveFormulaMaterialDetails(db, 'p', batch, { assetId: spoken.assetId, voiceOver: { expectedRevision: 0, value: false } });
  const spokenRun = await analyze(spoken.id, model());
  assert.equal(spokenRun.run?.state, 'completed', JSON.stringify(spokenRun.run?.errors));
  assert.equal(asrCalls, 1, '人工明确非口播仍识别画外拍摄口令');
  assert.equal(readItem(spoken.assetId).voiceOver, false);
  assert.deepEqual([readItem(spoken.assetId).usableInUs, readItem(spoken.assetId).usableOutUs], [1_800_000, 8_400_000]);
  await analyze(spoken.id, null);
  assert.equal(asrCalls, 1, '同一内容与识别服务复用成功缓存');
  assert.equal(reviewCalls, 0);

  // 已存边界按自己的版本读取，不再在 readback 时用旧首尾规则重新裁切。
  const cached = await video();
  saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: cached.contentFingerprint, analysis: observed(10), provider });
  const beforeRead = readFormulaMaterialAnalysis(db, 'p', cached.contentFingerprint)!;
  assert.deepEqual([readItem(cached.assetId).usableInUs, readItem(cached.assetId).usableOutUs], [0, 10 * US],
    'stored visual range is not reinterpreted as the old local one-second policy');
  assert.equal(readFormulaMaterialAnalysis(db, 'p', cached.contentFingerprint)!.analyzedAt, beforeRead.analyzedAt);
  assert.equal(readFormulaMaterialAnalysis(db, 'p', cached.contentFingerprint)!.analysis.boundary?.status, 'model_entire');
  delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
  assert.deepEqual([readItem(spoken.assetId).usableInUs, readItem(spoken.assetId).usableOutUs], [1_800_000, 8_400_000]);
  process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'local-fixture-only';

  const freeze = () => captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
  const snapshot = freeze();
  const request = { input: { materialSnapshot: snapshot } } as unknown as FormulaGenerationRequest;
  const selection = { slots: [{ slotId: 'slot-1', logicalCode: spoken.logicalCode, assetId: spoken.assetId }] } as unknown as FormulaSelection;
  const scheduled = () => buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map()).find(item => item.logicalCode === spoken.logicalCode)!.files[0];
  assert.deepEqual([scheduled().usableInUs, scheduled().usableOutUs], [1_800_000, 8_400_000]);
  await saveFormulaMaterialDetails(db, 'p', batch, { assetId: spoken.assetId, range: { expectedRevision: 0, inUs: 410_000, outUs: 9_610_000 } });
  await analyze(spoken.id, null);
  assert.deepEqual([readItem(spoken.assetId).usableInUs, readItem(spoken.assetId).usableOutUs],
    [440_000, 9_600_000], '人工决策按完整输出帧向内对齐后用于预览');
  assert.deepEqual([scheduled().usableInUs, scheduled().usableOutUs], [1_800_000, 8_400_000], '冻结后人工改动不改历史快照');
  const updatedRequest = { input: { materialSnapshot: freeze() } } as unknown as FormulaGenerationRequest;
  const updated = buildFormulaSchedulingMaterials(db, 'p', updatedRequest, selection, new Map()).find(item => item.logicalCode === spoken.logicalCode)!.files[0];
  assert.deepEqual([updated.usableInUs, updated.usableOutUs], [440_000, 9_600_000], '新快照按人工边界向内对齐帧');

  // 同一新规则也约束口播；旧快照无 policy 时沿用原行为。
  const voiceSnapshot = structuredClone(snapshot);
  voiceSnapshot.view.items.find(item => item.assetId === spoken.assetId)!.voiceOver = true;
  voiceSnapshot.view.items.find(item => item.assetId === spoken.assetId)!.plannedLine = '完整原声台词';
  const speechResult = { algorithmVersion: 'formula-source-speech/1' as const, executionReady: false as const,
    assetId: spoken.assetId, contentFingerprint: spoken.contentFingerprint, sourceId: 'fixture', mediaDurationUs: 10 * US,
    status: 'transcribed' as const, reviewStatus: 'pending' as const, text: '完整原声台词',
    words: [{ text: '完整原声台词', startUs: 100_000, endUs: 9_800_000 }], audioStreamIndex: 0 as const, transcriptionIdentity: null };
  const speech = new Map([[spoken.assetId, { stageId: 'speech', result: speechResult }]]);
  const voiceRequest = { input: { materialSnapshot: voiceSnapshot } } as unknown as FormulaGenerationRequest;
  const voiceMaterials = buildFormulaSchedulingMaterials(db, 'p', voiceRequest, selection, speech);
  const voiceFile = voiceMaterials.find(item => item.logicalCode === spoken.logicalCode)!.files[0];
  assert.equal(voiceMaterials.find(item => item.logicalCode === spoken.logicalCode)!.voLine, '完整原声台词');
  assert.equal(voiceMaterials.find(item => item.logicalCode === spoken.logicalCode)!.isVo, true);
  assert.equal(voiceFile.speech?.text, '完整原声台词');
  assert.deepEqual([voiceFile.usableInUs, voiceFile.usableOutUs], [1_800_000, 8_400_000]);
  const plan = assignFormulaVoice({ script: { scriptNumber: '1', copyIndex: 1, lines: ['完整原声台词'], codes: [spoken.logicalCode!] },
    materials: voiceMaterials, judgment: null, voiceMode: 'mixed' });
  const timeline = arrangeFormulaTime({ plan, materials: voiceMaterials, judgment: null, scriptNumber: '1', copyIndex: 1, narrations: [] });
  for (const clip of timeline.clips.filter(item => item.assetId === spoken.assetId)) {
    assert(clip.sourceInUs >= 1_800_000 && clip.sourceOutUs <= 8_400_000,
      JSON.stringify({ clip, file: voiceFile }));
  }
  const manualVoiceSnapshot = structuredClone(updatedRequest.input.materialSnapshot!);
  const manualVoiceItem = manualVoiceSnapshot.view.items.find(item => item.assetId === spoken.assetId)!;
  manualVoiceItem.voiceOver = true;
  manualVoiceItem.plannedLine = '完整原声台词';
  const manualVoiceRequest = { input: { materialSnapshot: manualVoiceSnapshot } } as unknown as FormulaGenerationRequest;
  const manualVoiceMaterials = buildFormulaSchedulingMaterials(db, 'p', manualVoiceRequest, selection, speech);
  const manualPlan = assignFormulaVoice({ script: { scriptNumber: '1', copyIndex: 1, lines: ['完整原声台词'], codes: [spoken.logicalCode!] },
    materials: manualVoiceMaterials, judgment: null, voiceMode: 'mixed' });
  const manualTimeline = arrangeFormulaTime({ plan: manualPlan, materials: manualVoiceMaterials, judgment: null,
    scriptNumber: '1', copyIndex: 1, narrations: [] });
  for (const clip of manualTimeline.clips.filter(item => item.assetId === spoken.assetId)) {
    assert(clip.sourceInUs >= 410_000 && clip.sourceOutUs <= 9_610_000, '人工边界也限制片尾续放');
  }
  const legacySnapshot = structuredClone(voiceSnapshot);
  legacySnapshot.structureVersion = 'formula-generation-material-snapshot/1';
  delete legacySnapshot.boundaries;
  const old = legacySnapshot.view.items.find(item => item.assetId === spoken.assetId)!;
  delete old.automaticBoundary;
  old.analysis!.boundary = observed(10).boundary!;
  const legacyRequest = { input: { materialSnapshot: legacySnapshot } } as unknown as FormulaGenerationRequest;
  const legacy = buildFormulaSchedulingMaterials(db, 'p', legacyRequest, selection, speech).find(item => item.logicalCode === spoken.logicalCode)!.files[0];
  assert.deepEqual([legacy.usableInUs, legacy.usableOutUs], [0, 10 * US], '历史口播快照不重新解释');

  const short = await video(2);
  await analyze(short.id, model(2));
  assert.equal(readItem(short.assetId).automaticBoundary?.status, 'incomplete');
  assert.equal(readItem(short.assetId).needsModel, true,
    'a sparse-only result still requires one explicit Luna decision; known needs_manual facts then stop retries');
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, [short.logicalCode!]).missingSources, 1);
  const callsBefore = visionCalls;
  await analyze(short.id, null);
  assert.equal(visionCalls, callsBefore);
  await saveFormulaMaterialDetails(db, 'p', batch, { assetId: short.assetId, range: { expectedRevision: 0, inUs: 100_000, outUs: 1_800_000 } });
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, [short.logicalCode!]).missingSources, 0);
  // 即使上游忽略取消，迟到的拍摄口令也不能写入缓存或改变边界。
  const cancelled = await video(10, true);
  const controller = new AbortController();
  const successfulFetch = globalThis.fetch;
  let notifySpeech!: () => void;
  let releaseSpeech!: () => void;
  const speechStarted = new Promise<void>(resolve => { notifySpeech = resolve; });
  const speechReleased = new Promise<void>(resolve => { releaseSpeech = resolve; });
  globalThis.fetch = async (url, init) => { notifySpeech(); await speechReleased; return successfulFetch(url, init); };
  const cancellingRun = organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, bindingIds: [cancelled.id], signal: controller.signal,
  }, model());
  await speechStarted;
  controller.abort();
  releaseSpeech();
  assert.equal((await cancellingRun).run?.state, 'cancelled');
  const { readFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  assert.equal(readFormulaSourceSpeechCache(db, 'p', cancelled.contentFingerprint, JSON.stringify(captureFormulaSpeechService().identity)), null);
  assert.equal(readItem(cancelled.assetId).automaticBoundary?.evidence.usedAudioEvidence, false);
  globalThis.fetch = successfulFetch;
  assert.equal(reviewCalls, 0);
  console.log('automatic boundary legacy compatibility: direct-call defaults/cues/manual/frozen/scheduling/short passed');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  const lifecycle = (globalThis as typeof globalThis & { __liveMixcutProcessLifecycle?: { databases: Map<string, Database.Database> } }).__liveMixcutProcessLifecycle;
  for (const database of lifecycle?.databases.values() ?? []) { try { database.close(); } catch { /* already closed */ } }
  lifecycle?.databases.clear();
  fs.rmSync(root, { recursive: true, force: true });
}
