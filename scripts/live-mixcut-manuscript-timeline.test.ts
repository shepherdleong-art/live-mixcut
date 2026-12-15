import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-manuscript-timeline-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO projects (id,name) VALUES ('p','无预估成稿排时间');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { readFormulaTimeline, queueFormulaTimeline } = await import('../lib/live-mixcut/formula/timeline-store.ts');
  const { selectFormulaOutputV2 } = await import('../lib/live-mixcut/formula/selection-v2.ts');
  const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
  const { mapFormulaAudio } = await import('../lib/live-mixcut/formula/audio-mapping.ts');
  const { inspectFormulaNarrationAudio } = await import('../lib/live-mixcut/formula/narration.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batchId = createBatchProduction(db, 'p', '无预估成稿实际排时间', undefined, { planningMode: 'formula' });
  const bindings: Array<{ contentFingerprint: string }> = [];
  for (const code of ['M1', 'M2']) {
    const source = path.join(root, `${code}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${code === 'M1' ? 'red' : 'blue'}:s=64x64:r=25:d=4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', source]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: source });
    bindings.push(registerFormulaAssetBinding(db, 'p', batchId, {
      assetId, sourcePath: `实拍/${code}_展示_整体外观_全平台_无人出镜.mp4`,
    }));
  }
  await seedFormulaMaterialAnalysis({ db }, 'p', batchId, { fullRanges: true });
  for (const binding of bindings) {
    db.prepare(`UPDATE live_mixcut_formula_material_analysis
      SET durationUs=4000000, usableInUs=0, usableOutUs=4000000,
        analysisJson=json_set(analysisJson, '$.durationUs', 4000000, '$.usableRanges', json(?))
      WHERE projectId='p' AND contentFingerprint=?`)
      .run(JSON.stringify([{ startUs: 0, endUs: 4_000_000, qualityScore: 1 }]), binding.contentFingerprint);
  }
  const append = appendFormulaScripts(db, 'p', batchId, {
    requestId: 'append-no-duration',
    expectedRevision: getFormulaCollection(db, 'p', batchId)?.revision ?? 0,
    scripts: [{ title: '无预估时长新稿', bodyText: '完整配音第一句。\n完整配音第二句。' }],
  });
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'narration', tts: null };
  production.packaging = { mode: 'none', templateIds: [] };
  const saved = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: append.revision,
    expectedSettingsRevision: 0,
    scriptsSessionId: append.scriptsSessionId,
    settings: { selections: [{ key: append.appended[0]!.key, copies: 1 }], platform: '小红书',
      bgm: { mode: 'none', trackIds: [] }, production },
  });
  assert.equal(saved.saved!.settings.timing?.overrideDurationSec ?? null, null);
  assert.equal(readFormulaSettings(db, 'p', batchId).scripts[0]!.targetDurationSec, undefined, '新稿没有预估时长');

  const matchModel = {
    id: 'fixture-match', name: '测试逐句配镜', model: 'fixture-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as { script: { lines: Array<{ lineIndex: number }> } };
      return { lines: body.script.lines.map(line => ({
        lineIndex: line.lineIndex,
        candidates: [{ code: line.lineIndex === 0 ? 'M1' : 'M2', score: 9 }],
      })) };
    },
  };
  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'manuscript-no-duration',
    settingsId: saved.saved!.id,
    expectedInputRevision: saved.inputRevision,
    rulesVersion: 'formula-generation/2',
    matchModel,
  });
  assert.equal(request.input.scripts[0]!.targetDurationSec, undefined);
  assert.deepEqual(db.prepare(`SELECT s.targetDurationSec AS script, snap.targetDurationSec AS snapshot
    FROM live_mixcut_script_snapshots snap JOIN live_mixcut_scripts s ON s.id=snap.sourceScriptId
    WHERE snap.batchVersionId=?`).get(request.batchVersionId), { script: 0, snapshot: 0 },
  '无预估时长的成稿及快照不套用旧默认 15 秒');
  assert.deepEqual(request.outputs[0]!.slots.map(slot => slot.logicalCode), ['M1', 'M2']);
  const frozenRequest = readFormulaGenerationRequest(db, 'p', batchId, request.id);
  const planId = frozenRequest.outputs[0]!.planId;

  const selection = await selectFormulaOutputV2(db, 'p', frozenRequest, frozenRequest.outputs[0]!,
    new AbortController().signal, {
      verify: (assetId, fingerprint, sources, signal) =>
        verifyFormulaCandidate(db, 'p', assetId, fingerprint, sources, signal),
    });
  assert.equal(selection.status, 'selected');
  const selectedNotes = frozenRequest.input.materialNotes.filter(note =>
    selection.slots.some(slot => slot.assetId === note.source.assetId));
  assert.deepEqual(selectedNotes.map(note => [note.analysis!.usableInUs, note.analysis!.usableOutUs]),
    [[0, 4_000_000], [0, 4_000_000]], '夹具素材须有真实四秒有效片段');
  const selectStageId = (db.prepare("SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
    .get(planId) as { id: string }).id;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
    .run(selectStageId, JSON.stringify(selection), now);

  const bodyText = frozenRequest.input.scripts[0]!.bodyText;
  const mapping = await mapFormulaAudio({
    mode: 'narration', bodyText, packagingEnabled: false,
    slots: selection.slots.map(slot => ({ slotId: slot.slotId, assetId: slot.assetId!,
      contentFingerprint: slot.candidate!.contentFingerprint, speechStageId: null, speech: null })),
  }, async () => null, new AbortController().signal);
  assert.equal(mapping.status, 'mapped');
  if (mapping.status !== 'mapped') throw new Error('配音映射未成立');
  const mappingStageId = randomUUID();
  db.prepare('INSERT INTO live_mixcut_formula_audio_mapping_stages (id,selectionStageId,revision,inputJson,createdAt) VALUES (?,?,1,?,?)')
    .run(mappingStageId, selectStageId, JSON.stringify({ formatVersion: 1, speechStageIds: [] }), now);
  db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
    .run(mappingStageId, JSON.stringify(mapping), now);

  const voiceWav = path.join(root, 'voice-6.4s.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=6.4', '-ar', '48000', '-ac', '1',
    '-c:a', 'pcm_s16le', '-y', voiceWav]);
  const relativePath = `live-mixcut/narration/${createHash('sha256').update('p').digest('hex')}/fixture-${randomUUID()}/voice.wav`;
  const absoluteAudio = path.join(root, 'storage', relativePath);
  fs.mkdirSync(path.dirname(absoluteAudio), { recursive: true });
  fs.copyFileSync(voiceWav, absoluteAudio);
  const measured = inspectFormulaNarrationAudio(relativePath);
  assert.equal(measured.durationUs, 6_400_000);
  const narrationInput = mapping.narrations[0]!;
  const narrationResult = {
    status: 'ready' as const, executionReady: false as const, algorithmVersion: 'formula-narration-stage/1' as const,
    items: [{ ...narrationInput, audio: { relativePath, ...measured, words: [
      { text: '完整配音第一句', startUs: 100_000, endUs: 3_000_000 },
      { text: '完整配音第二句', startUs: 3_200_000, endUs: 6_200_000 },
    ] } }],
  };
  const narrationStageId = randomUUID();
  db.prepare('INSERT INTO live_mixcut_formula_narration_stages (id,audioMappingStageId,inputJson,createdAt) VALUES (?,?,?,?)')
    .run(narrationStageId, mappingStageId, JSON.stringify({ formatVersion: 1, service: null,
      narrations: mapping.narrations, reuseKeys: [], fixture: true }), now);
  db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
    .run(narrationStageId, JSON.stringify(narrationResult), now);

  queueFormulaTimeline(db, 'p', batchId, selectStageId, frozenRequest);
  const timelineStage = db.prepare(`SELECT t.id,t.inputJson FROM live_mixcut_formula_timeline_stages t
    JOIN live_mixcut_formula_audio_mapping_stages a ON a.id=t.audioMappingStageId
    WHERE a.selectionStageId=? ORDER BY t.createdAt DESC LIMIT 1`).get(selectStageId) as
      { id: string; inputJson: string } | undefined;
  assert(timelineStage);
  const storedInput = JSON.parse(timelineStage.inputJson) as { target: unknown; speechMarginUs: number };
  assert.equal(storedInput.target, null, '排时间冻结输入的目标时长留空，不能伪造 15 秒');
  assert.equal(storedInput.speechMarginUs, 200_000);

  const executor = createFormulaStageExecutor(async () => null);
  for (let round = 0; round < 12; round += 1) {
    if (readFormulaTimeline(db, 'p', batchId, planId).result?.status === 'planned') break;
    const pending = db.prepare("SELECT 1 FROM live_mixcut_tasks WHERE batchId=? AND status='queued' LIMIT 1").get(batchId);
    if (!pending) break;
    await runPendingOnce({ db, workerId: `manuscript-timeline-${round}`, concurrency: 1, executors: [executor], log: () => {} });
  }
  const timeline = readFormulaTimeline(db, 'p', batchId, planId).result;
  assert(timeline?.status === 'planned', `无预估成稿应真实走完排时间：${JSON.stringify(readFormulaTimeline(db, 'p', batchId, planId))}`);
  assert.equal(timeline.duration.target, null, '无预估时长不能显示伪造的目标值');
  assert.equal(timeline.duration.bodyFrames, 160, '6.4 秒真实配音应排成 160 帧，不是 15 秒硬编码');
  assert.equal(timeline.duration.totalFrames, 180);
  assert.equal(timeline.duration.totalDurationUs, 7_200_000);
  assert.notEqual(timeline.duration.totalDurationUs, 15_000_000);
  const narrationTrack = timeline.audio.find(track => track.kind === 'narration');
  assert(narrationTrack, '排时间结果必须保留完整配音轨');
  assert.equal(narrationTrack.sourceOutUs - narrationTrack.sourceInUs, 6_400_000);
  assert.deepEqual(timeline.words.map(word => word.text), ['完整配音第一句', '完整配音第二句']);
  console.log('manuscript timeline: 无预估时长按实际声音排完，目标为空且不退回 15 秒');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
