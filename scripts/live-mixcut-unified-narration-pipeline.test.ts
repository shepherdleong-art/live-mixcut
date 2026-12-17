import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
import { buildLegacyLiveMixcutDatabase } from './fixtures/legacy-live-mixcut-schema.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

// 06 内部统一配音整稿合成：隔离临时库 + 假 TTS/对齐（真实小媒体文件），不联网不收费。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-unified-pipeline-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const db = new Database(path.join(root, 'test.db'));
const originalFetch = globalThis.fetch;
const scriptText = '把10本书放好。\n把10本书放好。\n坐得稳。';
const scriptLines = scriptText.split('\n');

function goodWordsFor(prompt: string) {
  const lines = prompt.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const words: Array<{ word: string; start: number; end: number }> = [];
  let cursor = 100_000;
  for (const [index, line] of lines.entries()) {
    if (index > 0) cursor += 500_000;
    const tokens = line.includes('把10本') ? ['把', '10', '本', '书', '放好'] : [...line.replace(/[，。！？；：、\s]/gu, '')];
    for (const token of tokens) {
      words.push({ word: token, start: cursor / 1_000_000, end: (cursor + 250_000) / 1_000_000 });
      cursor += 250_000;
    }
  }
  return words;
}

try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { readFormulaGenerationProgress } = await import('../lib/live-mixcut/formula/progress.ts');
  const { showsNarrationFallbackAction } = await import('../lib/live-mixcut/formula/trial-rules.ts');
  const progressItem = (batchId: string) => readFormulaGenerationProgress(db, 'p', batchId, [])!.items[0]!;
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { createBatchRenderExecutor } = await import('../lib/live-mixcut/batch-render-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { retryTask } = await import('../lib/live-mixcut/scheduler.ts');
  const { readFormulaVoiceNarrationResult, readFormulaVoiceNarrationResultOfStage } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { readFormulaScheduleResult, readFormulaScheduleStageId, readFormulaScheduleStage, resolveFormulaScheduleMedia } =
    await import('../lib/live-mixcut/formula/schedule.ts');
  const { schedulePresentationTimeline } = await import('../lib/live-mixcut/formula/schedule-output.ts');
  const { fallbackFormulaVoiceNarrationPerLine } = await import('../lib/live-mixcut/formula/unified-narration-fallback.ts');
  const { getBatchOutputArrangementView, applyBatchOutputClipEdit } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { resolveFormulaRenderAudio } = await import('../lib/live-mixcut/formula/render-audio.ts');
  const { createMusicDuckingEnvelope, musicDuckingGainAtTime } = await import('../lib/media-core/music-ducking.ts');
  const { readFormulaSelection } = await import('../lib/live-mixcut/formula/selection-store.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  db.pragma('foreign_keys=ON');
  const legacyVersion = '2026-12-08T08:00:00.000Z';
  assert.equal(buildLegacyLiveMixcutDatabase(db, 24).at(-1), 24);
  db.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,createdAt,updatedAt)
    VALUES ('legacy-task','旧任务','旧产品','旧导出',?,?)`).run(legacyVersion, legacyVersion);
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','统一配音整稿');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const g1 = path.join(root, 'g1.mp4'), g2 = path.join(root, 'g2.mp4'), g3 = path.join(root, 'g3.mp4');
  const voice = path.join(root, 'voice.wav');
  for (const [file, color] of [[g1, 'blue'], [g2, 'green'], [g3, 'red']] as const) {
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=10`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
  }
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-ar', '48000', '-ac', '1', '-y', voice]);
  const g1Id = await registerManagedCopy(db, 'p', { sourcePath: g1 });
  const g2Id = await registerManagedCopy(db, 'p', { sourcePath: g2 });
  const g3Id = await registerManagedCopy(db, 'p', { sourcePath: g3 });

  let syntheses = 0, alignmentCalls = 0;
  const spokenTexts: string[] = [];
  let alignmentMode: 'good' | 'digit' | 'crossLine' = 'good';
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      syntheses += 1;
      const body = JSON.parse(String(init!.body)) as { input: string };
      spokenTexts.push(body.input);
      return Response.json({ output: { audio: { data: fs.readFileSync(voice).toString('base64') } } });
    }
    if (String(url).startsWith('https://alignment.example/')) {
      alignmentCalls += 1;
      const prompt = init?.body instanceof FormData ? String(init.body.get('prompt') ?? '') : '';
      let words = goodWordsFor(prompt);
      if (alignmentMode === 'digit') {
        words = words.map(word => word.word === '10' ? { ...word, word: '十' } : word);
      } else if (alignmentMode === 'crossLine' && words.length > 5) {
        const merged = {
          word: `${words[4].word}${words[5].word}`, start: words[4].start, end: words[5].end,
        };
        words = [...words.slice(0, 4), merged, ...words.slice(6)];
      }
      return Response.json({ words });
    }
    throw new Error(`禁止测试访问其他网络地址：${String(url)}`);
  };
  const model = { id: 'fixture', name: '测试模型', model: 'fixture/1', async complete() {
    return { similar: [], bestVo: null, related: [] };
  } };
  const executor = createFormulaStageExecutor(async () => model);
  const renderExecutor = createBatchRenderExecutor();
  const runAll = async (workerId: string) => runPendingOnce({ db, workerId, concurrency: 1, executors: [executor, renderExecutor], log: () => {} });

  let batchCounter = 0;
  async function setupBatch(label: string, unified = true, mode: 'narration' | 'mixed' = 'narration', voiceName = 'Cherry',
    createRequest = true) {
    batchCounter += 1;
    const batchId = createBatchProduction(db, 'p', `${label}-${batchCounter}`, undefined, { planningMode: 'formula' });
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: g1Id, sourcePath: 'G1_静物_正面.mp4' });
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: g2Id, sourcePath: 'G2_静物_侧面.mp4' });
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: g3Id, sourcePath: 'G3_静物_特写.mp4' });
    await seedFormulaMaterialAnalysis({ db }, 'p', batchId, { fullRanges: true });
    const book = new ExcelJS.Workbook();
    book.addWorksheet('脚本').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      [12, '抖音', 3, 16, 'G1 G2 G3', scriptText],
    ]);
    const inputRevision = (db.prepare('SELECT revision FROM live_mixcut_formula_collections WHERE batchId=?')
      .get(batchId) as { revision: number } | undefined)?.revision ?? 0;
    const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: '脚本.xlsx',
      bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: inputRevision });
    const confirmed = confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: inputRevision, excludedKeys: [] });
    const production = defaultFormulaProductionSettings();
    production.audio = mode === 'narration'
      ? { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: voiceName, speed: 1 } }
      : { mode: 'mixed', tts: { providerId: 'vapi-qwen3-tts', voice: voiceName, speed: 1 } };
    production.packaging = { mode: 'none', templateIds: [] };
    const settings = await saveFormulaSettings(db, 'p', batchId, { expectedInputRevision: confirmed.revision, expectedSettingsRevision: 0,
      scriptsSessionId: imported.id, settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production } });
    if (!createRequest) {
      return { batchId, request: null as never, planId: '', selectStageId: '', inputRevision: confirmed.revision, settingsId: settings.saved!.id };
    }
    const request = await createFormulaGenerationRequest(db, 'p', batchId, { requestKey: `req-${batchCounter}`,
      settingsId: settings.saved!.id, expectedInputRevision: confirmed.revision, rulesVersion: 'formula-generation/2',
      ...(unified ? { unifiedNarrationVersion: 'single-take/1' as const } : {}) });
    const planId = request.outputs[0].planId;
    const selectStageId = (db.prepare("SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
      .get(planId) as { id: string }).id;
    return { batchId, request, planId, selectStageId, inputRevision: confirmed.revision, settingsId: settings.saved!.id };
  }

  function scheduleRow(planId: string) {
    const row = db.prepare(`SELECT f.outputVersionId,o.arrangementJson,f.scheduleStageId FROM live_mixcut_formula_schedule_output_versions f
      JOIN live_mixcut_output_versions o ON o.id=f.outputVersionId
      JOIN live_mixcut_formula_schedule_stages s ON s.id=f.scheduleStageId
      WHERE s.selectionStageId=(SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select' ORDER BY revision DESC LIMIT 1)`)
      .get(planId) as { outputVersionId: string; arrangementJson: string; scheduleStageId: string } | undefined;
    return row;
  }

  // 1. 正常整稿：3 行（含数字 10 与重复句）只合成一次、对齐一次、排片只有一个 narration sound。
  {
    const before = syntheses;
    const main = await setupBatch('整稿一次');
    assert.equal(main.request.input.unifiedNarrationVersion, 'single-take/1');
    const { formulaNarrationReuseKey } = await import('../lib/live-mixcut/formula/narration.ts');
    const frozenService = main.request.input.ttsService!;
    const wholeKey = formulaNarrationReuseKey(scriptText, frozenService);
    assert.notEqual(wholeKey, formulaNarrationReuseKey(`${scriptText}\n多一句。`, frozenService), '文本变化使整稿缓存失效');
    assert.notEqual(wholeKey, formulaNarrationReuseKey(scriptText, {
      ...frozenService, voice: { ...frozenService.voice, voice: 'Ethan' } }), '音色变化使整稿缓存失效');
    assert.notEqual(wholeKey, formulaNarrationReuseKey(scriptText, {
      ...frozenService, voice: { ...frozenService.voice, speed: 1.2 } }), '语速变化使整稿缓存失效');
    const result = await runAll('main-pipeline');
    assert.ok(result >= 0);
    assert.equal(syntheses - before, 1, '整稿只调用一次 TTS');
    assert.equal(spokenTexts.at(-1), scriptText, 'TTS 收到全部原文行连成一份，保留数字与重复句');
    const narration = readFormulaVoiceNarrationResult(db, main.selectStageId)!;
    assert.equal(narration.algorithmVersion, 'formula-narration-stage/2');
    assert.equal(narration.narrationMode, 'single-take/1');
    assert.deepEqual(narration.items, [], '整稿模式不伪造逐行声源条目');
    assert.ok(narration.unifiedNarration);
    assert.equal(narration.unifiedNarration!.version, 'single-take/1');
    assert.equal(narration.unifiedNarration!.audio.durationUs, 5_000_000);
    assert.equal(narration.unifiedNarration!.lines.length, 3);
    assert.deepEqual(narration.unifiedNarration!.lines.map(line => line.lineIndex), [0, 1, 2]);
    assert.deepEqual(narration.unifiedNarration!.lines.map(line => line.words.map(word => word.text)), [
      ['把', '10', '本', '书', '放好'], ['把', '10', '本', '书', '放好'], ['坐', '得', '稳'],
    ]);
    assert.deepEqual(narration.unifiedNarration!.lines.map(line => [line.speechStartUs, line.speechEndUs]), [
      [100_000, 1_350_000], [1_850_000, 3_100_000], [3_600_000, 4_350_000],
    ]);
    assert.deepEqual(narration.unifiedNarration!.lines.map(line => [line.windowStartUs, line.windowEndUs]), [
      [0, 1_850_000], [1_850_000, 3_600_000], [3_600_000, 5_000_000],
    ]);
    assert.equal(narration.unifiedNarration!.words.length, 13);
    assert.equal(narration.unifiedNarration!.audio.words.length, 13);

    const schedule = readFormulaScheduleResult(db, main.selectStageId)!;
    assert.equal(schedule.status, 'planned');
    const narrationSounds = schedule.timeline.sounds.filter(sound => sound.kind === 'narration');
    assert.equal(narrationSounds.length, 1, '排片只有一个 narration sound');
    const sound = narrationSounds[0];
    assert.equal(sound.id, 'narration:unified');
    assert.equal(sound.narrationId, 'unified');
    assert.equal(sound.unifiedNarrationVersion, 'single-take/1');
    assert.deepEqual(sound.lineIndexes, [0, 1, 2]);
    assert.deepEqual(sound.lineWindows, [
      { lineIndex: 0, timelineStartUs: 0, timelineEndUs: 1_850_000 },
      { lineIndex: 1, timelineStartUs: 1_850_000, timelineEndUs: 3_600_000 },
      { lineIndex: 2, timelineStartUs: 3_600_000, timelineEndUs: 5_000_000 },
    ], '审片使用原始行窗口，不用画面帧边界反推声音时间');
    assert.equal(sound.timelineStartUs, 0);
    assert.equal(sound.timelineEndUs, 5_000_000);
    assert.equal(sound.timelineEndFrame, 125);
    assert.equal(sound.sourceInUs, 0);
    assert.equal(sound.sourceOutUs, 5_000_000);
    assert.equal(sound.relativePath, narration.unifiedNarration!.audio.relativePath);
    assert.equal(sound.contentFingerprint, narration.unifiedNarration!.audio.fingerprint);
    assert.equal(sound.externalNarrationId, undefined);
    assert.equal(schedule.timeline.words.length, 13);
    assert.deepEqual(schedule.timeline.words.map(word => word.text),
      ['把', '10', '本', '书', '放好', '把', '10', '本', '书', '放好', '坐', '得', '稳']);
    assert.ok(schedule.timeline.words.every(word => word.soundId === 'narration:unified'));
    assert.equal(schedule.timeline.words.filter(word => word.text === '10').length, 2, '重复句中的数字 10 两次逐字正确');
    assert.equal(schedule.timeline.words.some(word => word.text === '十' || word.text === '两'), false);
    assert.deepEqual(schedule.timeline.words.map(word => [word.startUs, word.endUs]),
      narration.unifiedNarration!.words.map(word => [word.startUs, word.endUs]));
    const clipsByCode = new Map(schedule.timeline.clips.filter(clip => clip.kind === 'shot').map(clip => [clip.logicalCode, clip]));
    assert.equal(clipsByCode.get('G1')!.timelineStartFrame, 0);
    assert.equal(clipsByCode.get('G1')!.timelineEndFrame, 47, '第一镜预算 = 第一行真实窗口 ceil(1.85s)=47 帧');
    assert.equal(clipsByCode.get('G2')!.timelineStartFrame, 47);
    assert.equal(clipsByCode.get('G2')!.timelineEndFrame, 90, '第二镜预算 = 第二行真实窗口 3.6s→90 帧，不重复加停顿');
    assert.equal(clipsByCode.get('G3')!.timelineStartFrame, 90);
    assert.deepEqual(['G1', 'G2', 'G3'].map(code => clipsByCode.get(code)!.lineIndexes), [[0], [1], [2]],
      '两句文字相同且分界不在整帧时，画面仍按各自行窗口归属，不能套用整段声音的全部行号');
    assert.equal(schedule.audioLoudness?.length, 1, '自动调平只测整段实际人声一次');
    assert.equal(schedule.audioLoudness![0].soundId, 'narration:unified');
    assert.equal(schedule.audioLoudness![0].status, 'measured');
    assert.equal(schedule.audioLoudness![0].sourceInUs, 0);
    assert.equal(schedule.audioLoudness![0].sourceOutUs, 5_000_000);

    const scheduleStageId = readFormulaScheduleStageId(db, main.selectStageId)!;
    const selection = readFormulaSelection(db, 'p', main.batchId, main.planId)!;
    const presentation = schedulePresentationTimeline(scheduleStageId, schedule, selection);
    const presentationTrack = presentation.audio.find(item => item.kind === 'narration')!;
    assert.equal(presentationTrack.narrationId, 'unified', '投影按整段 id，不伪装成首行 line-0');
    assert.equal(presentationTrack.relativePath, narration.unifiedNarration!.audio.relativePath);
    assert.deepEqual(presentationTrack.slotIds, ['line:0', 'line:1', 'line:2']);
    assert.equal(presentation.words.length, 13);

    const row = scheduleRow(main.planId);
    assert.ok(row, '整稿排片生成成片版本');
    const arrangement = JSON.parse(row!.arrangementJson) as {
      productionReady: boolean; formula: { audioSources: Array<{ mediaId: string; kind: string; words: unknown[]; sourceDurationUs: number;
        verifiedInUs: number; verifiedOutUs: number; externalNarrationId?: string; timingSource?: string }> };
      audioPlan: { clips: Array<{ id: string; kind: string; mediaId: string; sourceInUs: number; sourceOutUs: number;
        timelineStartUs: number; timelineEndUs: number; gainDb: number; autoGainDb?: number; status?: string; measuredLufs?: number | null }> };
      subtitle: { cues: Array<{ text: string }> };
    };
    assert.equal(arrangement.productionReady, true, '整稿成片通过制作检查，可审片');
    assert.equal(arrangement.formula.audioSources.length, 1);
    assert.equal(arrangement.formula.audioSources[0].mediaId, 'narration:unified');
    assert.equal(arrangement.formula.audioSources[0].kind, 'narration');
    assert.equal(arrangement.formula.audioSources[0].sourceDurationUs, 5_000_000);
    assert.equal(arrangement.formula.audioSources[0].verifiedInUs, 0);
    assert.equal(arrangement.formula.audioSources[0].verifiedOutUs, 5_000_000);
    assert.equal(arrangement.formula.audioSources[0].words.length, 13);
    assert.equal(arrangement.formula.audioSources[0].externalNarrationId, undefined);
    assert.equal(arrangement.formula.audioSources[0].timingSource, undefined);
    assert.equal(arrangement.audioPlan.clips.length, 1, '成片声音计划只有一个整段配音 clip，只播一次');
    const audioClip = arrangement.audioPlan.clips[0];
    assert.equal(audioClip.kind, 'narration');
    assert.equal(audioClip.mediaId, 'narration:unified');
    assert.equal(audioClip.sourceInUs, 0);
    assert.equal(audioClip.sourceOutUs, 5_000_000);
    assert.equal(audioClip.timelineStartUs, 0);
    assert.equal(audioClip.timelineEndUs, 5_000_000);
    assert.equal(audioClip.status, 'measured');
    assert.equal(audioClip.gainDb, 0);
    assert.ok(typeof audioClip.autoGainDb === 'number' && Math.abs(audioClip.autoGainDb) <= 20);
    assert.equal(arrangement.subtitle.cues.length, 3);
    assert.deepEqual(arrangement.subtitle.cues.map(cue => cue.text), ['把10本书放好', '把10本书放好', '坐得稳'],
      '字幕逐字正确，含数字 10 与重复句，无多余重复');
    const subtitleText = arrangement.subtitle.cues.map(cue => cue.text).join('');
    assert.equal((subtitleText.match(/10/g) ?? []).length, 2);

    const view = getBatchOutputArrangementView(db, 'p', main.batchId, main.planId);
    assert.equal(view.editable, true);
    assert.equal(view.outputVersionId, row!.outputVersionId);
    assert.equal(view.audioPlan?.clips.length, 1);
    assert.equal(view.formulaPreview?.audioTimeline.clips.length, 1);
    assert.equal(view.formulaPreview?.audioTimeline.clips[0].sourceDurationUs, 5_000_000);
    const silenceIssues = (view.reviewContext?.issues ?? []).filter(issue => issue.kind === 'self_check'
      && ['middle_silence', 'tail_silence', 'opening_silence'].includes(issue.code ?? ''));
    assert.deepEqual(silenceIssues, [], '真实词区间不被句间正常停顿误报成片头/片中间/片尾静音');

    const media = await resolveFormulaScheduleMedia(db, 'p', main.batchId, main.planId, main.selectStageId,
      scheduleStageId, row!.outputVersionId, 'audio', 'narration:unified', new AbortController().signal);
    assert.equal(fs.readFileSync(media.absolutePath).subarray(0, 4).toString(), 'RIFF');
    assert.equal(fs.realpathSync(media.absolutePath), fs.realpathSync(path.join(root, 'storage', narration.unifiedNarration!.audio.relativePath)));

    // BGM ducking 用真实词区间：正常句间 0.5s 停顿不再压低 BGM。
    const renderAudio = await resolveFormulaRenderAudio({ db, projectId: 'p', batchId: main.batchId,
      batchVersionId: main.request.batchVersionId, planId: main.planId, outputVersionId: row!.outputVersionId },
    row!.arrangementJson, new AbortController().signal);
    assert.ok(renderAudio);
    assert.equal(renderAudio.mode, 'narration');
    assert.equal(renderAudio.audioFiles.get('narration:unified'), media.absolutePath);
    assert.ok(renderAudio.duckingClips);
    assert.equal(renderAudio.duckingClips!.length, 13);
    const envelope = createMusicDuckingEnvelope(renderAudio.duckingClips!, { version: 1, enabled: true,
      reductionDb: 8, attackMs: 100, releaseMs: 250 });
    assert.equal(envelope.windows.length, 3, '每行真实说话区间一条压低窗，句间停顿独立');
    assert.ok(musicDuckingGainAtTime(envelope, 1_000_000) < 1);
    assert.equal(musicDuckingGainAtTime(envelope, 1_600_000), 1, '正常句间停顿不被误压低');

    // 手动配音音量独立相加，不覆盖整段自动调平量。
    const edit = applyBatchOutputClipEdit(db, 'p', main.batchId, main.planId, { type: 'set_narration_gain', gainDb: -4,
      expectedEditRevision: view.editRevision, expectedOutputVersionId: view.outputVersionId! });
    const afterGain = getBatchOutputArrangementView(db, 'p', main.batchId, main.planId);
    assert.equal(afterGain.editRevision, edit.editRevision);
    const afterClip = afterGain.audioPlan!.clips[0];
    assert.equal(afterClip.autoGainDb, audioClip.autoGainDb, '手动音量独立，不改自动调平量');
    assert.equal(afterGain.audioPlan!.clips.length, 1);
    const previewGain = afterGain.formulaPreview!.audioTimeline.clips.find(clip => clip.id === 'narration:unified')!.gainDb;
    const beforePreviewGain = view.formulaPreview!.audioTimeline.clips.find(clip => clip.id === 'narration:unified')!.gainDb;
    assert.ok(Math.abs((previewGain - beforePreviewGain) - (-4)) <= 0.001, '预览音量 = 自动调平 + 手动 -4dB');
  }

  // 2. 结构对齐失败（词跨行：整段字表通过但无法无歧义映回行）→ 失败可见；重试只重跑对齐，不再合成整段声音。
  {
    alignmentMode = 'crossLine';
    const beforeSynth = syntheses;
    const retryBatch = await setupBatch('整稿对齐重试', true, 'narration', 'Ethan');
    await runAll('retry-initial');
    assert.equal(syntheses - beforeSynth, 1, '首次整稿合成一次并保存声音');
    assert.equal(readFormulaVoiceNarrationResult(db, retryBatch.selectStageId), null, '跨行词不能产出可用对齐结果');
    const failedStage = db.prepare(`SELECT n.id FROM live_mixcut_formula_voice_narration_stages n
      JOIN live_mixcut_formula_voice_stages v ON v.id=n.voiceStageId WHERE v.selectionStageId=? ORDER BY v.revision DESC LIMIT 1`)
      .get(retryBatch.selectStageId) as { id: string };
    const failedTask = db.prepare(`SELECT t.id,t.status,a.errorMessage FROM live_mixcut_tasks t
      LEFT JOIN live_mixcut_task_attempts a ON a.taskId=t.id AND a.attemptNumber=t.attemptCount
      WHERE t.workType='formula_stage' AND t.targetId=? ORDER BY t.createdAt DESC,t.rowid DESC LIMIT 1`).get(failedStage.id) as
      { id: string; status: string; errorMessage: string };
    assert.equal(failedTask.status, 'failed');
    assert.ok(failedTask.errorMessage.includes('整稿配音未可靠对齐'), failedTask.errorMessage);
    assert.ok(failedTask.errorMessage.includes('cross_line_word'), failedTask.errorMessage);
    assert.ok(failedTask.errorMessage.includes('跨'), failedTask.errorMessage);
    assert.ok(failedTask.errorMessage.includes('可重试对齐'), failedTask.errorMessage);
    assert.equal(scheduleRow(retryBatch.planId), undefined, '对齐失败不发布残缺成片');
    alignmentMode = 'good';
    const alignmentBefore = alignmentCalls;
    retryTask(db, 'p', failedTask.id);
    await runAll('retry-alignment');
    assert.equal(syntheses - beforeSynth, 1, '重试对齐复用已保存的整段声音，不再调用 TTS');
    assert.ok(alignmentCalls > alignmentBefore, '重试确实再次请求对齐');
    const retryNarration = readFormulaVoiceNarrationResult(db, retryBatch.selectStageId)!;
    assert.equal(retryNarration.narrationMode, 'single-take/1');
    assert.equal(retryNarration.unifiedNarration?.lines.length, 3);
    const retrySchedule = readFormulaScheduleResult(db, retryBatch.selectStageId)!;
    assert.equal(retrySchedule.timeline.sounds.filter(sound => sound.kind === 'narration').length, 1);
  }

  // 3. 对齐失败（错数字：整段字表不通过）→ 失败明确，显式回退逐行成功排片/审片。
  {
    alignmentMode = 'digit';
    const beforeSynth = syntheses;
    const fallbackBatch = await setupBatch('整稿回退逐行', true, 'narration', 'Nofish');
    await runAll('fallback-initial');
    assert.equal(syntheses - beforeSynth, 1);
    assert.equal(readFormulaVoiceNarrationResult(db, fallbackBatch.selectStageId), null);
    const failedStage = db.prepare(`SELECT n.id FROM live_mixcut_formula_voice_narration_stages n
      JOIN live_mixcut_formula_voice_stages v ON v.id=n.voiceStageId WHERE v.selectionStageId=? ORDER BY v.revision DESC LIMIT 1`)
      .get(fallbackBatch.selectStageId) as { id: string };
    const failedTask = db.prepare(`SELECT t.id,t.status,a.errorMessage FROM live_mixcut_tasks t
      LEFT JOIN live_mixcut_task_attempts a ON a.taskId=t.id AND a.attemptNumber=t.attemptCount
      WHERE t.workType='formula_stage' AND t.targetId=? ORDER BY t.createdAt DESC,t.rowid DESC LIMIT 1`).get(failedStage.id) as
      { id: string; status: string; errorMessage: string };
    assert.equal(failedTask.status, 'failed');
    assert.ok(failedTask.errorMessage.includes('整稿配音未可靠对齐'), failedTask.errorMessage);
    assert.ok(failedTask.errorMessage.includes('重试对齐'), failedTask.errorMessage);
    assert.equal(scheduleRow(fallbackBatch.planId), undefined);
    assert.equal(showsNarrationFallbackAction(progressItem(fallbackBatch.batchId)), true);
    alignmentMode = 'good';
    const fallback = fallbackFormulaVoiceNarrationPerLine(db, 'p', fallbackBatch.batchId, fallbackBatch.planId,
      { reason: '整稿数字对齐失败，显式回退逐行配音' });
    assert.equal(fallback.status, 'queued');
    assert.equal(fallback.fallback.version, 'per-line/1');
    assert.equal(fallback.fallback.from, 'single-take/1');
    assert.equal(fallback.fallback.reason, '整稿数字对齐失败，显式回退逐行配音');
    assert.equal(fallback.fallback.failedStageId, failedStage.id);
    assert.notEqual(fallback.narrationStageId, failedStage.id, '创建同片新 narration stage');
    const queued = progressItem(fallbackBatch.batchId);
    assert.equal(queued.phase, '生成配音', '回退复用的定声音结果不能卡住进度');
    assert.equal(queued.status, 'pending');
    assert.equal(queued.retryTaskId, null);
    assert.equal(showsNarrationFallbackAction(queued), false);
    const { formulaTaskPermission } = await import('../lib/live-mixcut/formula/execution-gate.ts');
    assert.equal(formulaTaskPermission(db, { batchId: fallbackBatch.batchId, workType: 'formula_stage',
      targetId: failedStage.id }), 'superseded');
    const synthBeforeFallbackRun = syntheses;
    await runAll('fallback-per-line');
    const perLineResult = readFormulaVoiceNarrationResultOfStage(db, fallback.narrationStageId)!;
    assert.equal(perLineResult.algorithmVersion, 'formula-narration-stage/2');
    assert.equal(perLineResult.narrationMode, 'per-line/1');
    assert.equal(perLineResult.unifiedNarration, undefined, '回退结果不冒充整稿对齐');
    assert.equal(perLineResult.unifiedNarrationFallback?.version, 'per-line/1');
    assert.equal(perLineResult.unifiedNarrationFallback?.reason, '整稿数字对齐失败，显式回退逐行配音');
    assert.deepEqual(perLineResult.items.map(item => item.lineIndex), [0, 1, 2]);
    assert.deepEqual(perLineResult.items.map(item => item.text), scriptLines);
    assert.equal(syntheses - synthBeforeFallbackRun, 2, '逐行只合成两个唯一文本（重复行复用逐行缓存）');
    assert.equal((db.prepare('SELECT 1 FROM live_mixcut_stage_results WHERE stageId=?').get(failedStage.id)), undefined,
      '原失败整稿阶段不伪造结果，保留失败记录');
    const fallbackSchedule = readFormulaScheduleResult(db, fallbackBatch.selectStageId)!;
    const fallbackSounds = fallbackSchedule.timeline.sounds.filter(sound => sound.kind === 'narration');
    assert.equal(fallbackSounds.length, 3, '回退后完全走旧逐行声源，不混用整段 WAV');
    assert.deepEqual(fallbackSounds.map(sound => sound.id), ['narration:0', 'narration:1', 'narration:2']);
    assert.ok(fallbackSounds.every(sound => sound.unifiedNarrationVersion === undefined && sound.relativePath !== undefined));
    assert.equal(fallbackSchedule.timeline.words.length, 13);
    assert.equal(fallbackSchedule.timeline.words.filter(word => word.text === '10').length, 2);
    const fallbackRow = scheduleRow(fallbackBatch.planId);
    assert.ok(fallbackRow, '回退逐行后可成功排片');
    const fallbackArrangement = JSON.parse(fallbackRow!.arrangementJson) as {
      productionReady: boolean; audioPlan: { clips: Array<{ kind: string }> } };
    assert.equal(fallbackArrangement.productionReady, true, '回退逐行成片通过制作检查，可审片');
    assert.equal(fallbackArrangement.audioPlan.clips.filter(clip => clip.kind === 'narration').length, 3);
    const fallbackStageInput = JSON.parse((db.prepare('SELECT inputJson FROM live_mixcut_formula_voice_narration_stages WHERE id=?')
      .get(fallback.narrationStageId) as { inputJson: string }).inputJson) as Record<string, unknown>;
    assert.equal(fallbackStageInput.unifiedNarrationFallback instanceof Object, true);
    assert.equal((fallbackStageInput.unifiedNarrationFallback as { version: string }).version, 'per-line/1');
    assert.equal('unifiedNarration' in fallbackStageInput, false);
    assert.throws(() => fallbackFormulaVoiceNarrationPerLine(db, 'p', fallbackBatch.batchId, fallbackBatch.planId),
      /已经回退|才能显式回退/);
  }

  // 4. 默认关闭（不传版本）仍走旧逐行，结果格式保持原样；显式回退对未启用整稿的请求拒绝。
  {
    const ordinary = await setupBatch('默认逐行', false, 'narration', 'Ryan');
    assert.equal(ordinary.request.input.unifiedNarrationVersion, undefined);
    await runAll('ordinary-per-line');
    const narration = readFormulaVoiceNarrationResult(db, ordinary.selectStageId)!;
    assert.equal(narration.algorithmVersion, 'formula-narration-stage/2');
    assert.equal(narration.items.length, 3);
    assert.equal('unifiedNarration' in narration, false);
    assert.equal('narrationMode' in narration, false);
    assert.equal('unifiedNarrationFallback' in narration, false);
    const schedule = readFormulaScheduleResult(db, ordinary.selectStageId)!;
    assert.equal(schedule.timeline.sounds.filter(sound => sound.kind === 'narration').length, 3);
    assert.equal(schedule.timeline.words.filter(word => word.text === '10').length, 2);
    const stageInput = db.prepare(`SELECT n.inputJson FROM live_mixcut_formula_voice_narration_stages n
      JOIN live_mixcut_formula_voice_stages v ON v.id=n.voiceStageId WHERE v.selectionStageId=?`).get(ordinary.selectStageId) as
      { inputJson: string };
    assert.equal('unifiedNarrationVersion' in JSON.parse(stageInput.inputJson), false);
    const scheduleInput = db.prepare(`SELECT inputJson FROM live_mixcut_formula_schedule_stages WHERE selectionStageId=?`)
      .get(ordinary.selectStageId) as { inputJson: string };
    assert.equal('unifiedNarrationVersion' in JSON.parse(scheduleInput.inputJson), false);
    assert.throws(() => fallbackFormulaVoiceNarrationPerLine(db, 'p', ordinary.batchId, ordinary.planId),
      /没有启用整稿配音/);
  }

  // 5. 请求校验：无效版本、非统一配音模式、外部整篇冲突都不静默启用。
  {
    const mixedBatch = await setupBatch('混用校验', false, 'mixed', 'Cherry', false);
    await assert.rejects(() => createFormulaGenerationRequest(db, 'p', mixedBatch.batchId, { requestKey: 'mixed-unified',
      settingsId: mixedBatch.settingsId, expectedInputRevision: mixedBatch.inputRevision, rulesVersion: 'formula-generation/2',
      unifiedNarrationVersion: 'single-take/1' }), /整稿配音只支持统一配音模式/);
    const validBatch = await setupBatch('版本校验', false, 'narration', 'Cherry', false);
    await assert.rejects(() => createFormulaGenerationRequest(db, 'p', validBatch.batchId, { requestKey: 'bad-version',
      settingsId: validBatch.settingsId, expectedInputRevision: validBatch.inputRevision, rulesVersion: 'formula-generation/2',
      unifiedNarrationVersion: 'single-take/999' as never }), /不支持这次生成的整稿配音版本/);
  }

  console.log('formula unified narration pipeline tests passed');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('formula-unified-pipeline-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
