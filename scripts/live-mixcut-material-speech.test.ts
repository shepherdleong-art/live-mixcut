import { seedLiveMixcutProjects, seedFormulaManualRanges } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';

// 只替代外部识别服务的 HTTP 响应；抽音轨、探测、SQLite 和清洗都真实执行。
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-material-speech-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'live-mixcut.db'));
assert.equal(path.resolve(db.name), path.join(root, 'live-mixcut.db'));
const { closeDb } = await import('../lib/db.ts');
const originalFetch = globalThis.fetch;
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','口播原声');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { currentAnalysisConcurrency, speechAnalysisProviderKey } = await import('../lib/live-mixcut/formula/analysis-concurrency.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { formulaVoiceoverSpeechGap, readFormulaSourceSpeechCache, formulaSourceSpeechFromCache, listFormulaSourceSpeechCaches, formulaSpeechCacheRange } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  let asrCalls = 0;
  let asrStatus = '20000000';
  let asrAlways429 = false;
  let asr429BeforeSuccess: number | null = null;
  const asrAttempts = new Map<string, number>();
  const asrKey = (init?: RequestInit) => createHash('sha256').update(String(init?.body ?? '')).digest('hex');
  const asrTranscript = { text: '来，今天很好', utterances: [{ words: [
    { text: '来', start_time: 1000, end_time: 1200 },
    { text: '今天', start_time: 1200, end_time: 1600 },
    { text: '很', start_time: 1600, end_time: 1800 },
    { text: '好', start_time: 1800, end_time: 2000 },
  ] }] };
  globalThis.fetch = async (input, init) => {
    assert(String(input).startsWith('https://asr-fixture.invalid/'));
    asrCalls += 1;
    const key = asrKey(init);
    const attempt = (asrAttempts.get(key) ?? 0) + 1;
    asrAttempts.set(key, attempt);
    if (asrAlways429 || (asr429BeforeSuccess !== null && attempt <= asr429BeforeSuccess)) {
      return new Response('{}', { status: 429, headers: { 'X-Api-Status-Code': '55000031' } });
    }
    if (asrStatus !== '20000000') return new Response('{}', { headers: { 'X-Api-Status-Code': asrStatus } });
    return Response.json({ result: asrTranscript }, { headers: { 'X-Api-Status-Code': '20000000' } });
  };

  let colorCursor = 0x202020;
  async function video(name: string, withAudio: boolean, seconds = 3, frequency = 440) {
    const file = path.join(root, `${name}.mp4`);
    colorCursor += 6151;
    const color = `0x${(colorCursor & 0xffffff).toString(16).padStart(6, '0')}`;
    await runFfmpeg(withAudio
      ? ['-f', 'lavfi', '-i', `color=${color}:s=48x48:r=24:d=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`,
        '-c:a', 'aac', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
      : ['-f', 'lavfi', '-i', `color=${color}:s=48x48:r=24:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  const vision = (active: { current: number; max: number }, wait = () => new Promise<void>(resolve => setTimeout(resolve, 500))) => ({
    id: 'speech-pool-vision', name: '画面', model: 'pool/1',
    analyze: async () => {
      active.current += 1; active.max = Math.max(active.max, active.current);
      await wait();
      active.current -= 1;
      return { method, durationUs: 3_000_000, summary: '画面', sellingPoints: [], semanticTags: [], qualityIssues: [],
        coverFrameTimesUs: [], usableRanges: [{ startUs: 0, endUs: 3_000_000, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: 3_000_000, description: '画面', labels: [], qualityScore: 1 }], folders: [] };
    } });

  // 独立的识别端点，避免并发 1 的限额影响后面的四路测试。
  const originalEndpoint = process.env.CREATIVE_STUDIO_VOLC_ASR_URL;
  process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/held';
  const heldBatch = createBatchProduction(db, 'p', '共享等待', undefined, { planningMode: 'formula' });
  const heldFile = path.join(root, 'held.mov');
  await marker(heldFile, 'yellow', 661);
  const held = await registerManagedCopy(db, 'p', { sourcePath: heldFile });
  const light = await video('ready', false);
  registerFormulaAssetBinding(db, 'p', heldBatch, { assetId: held, sourcePath: 'G1_等待.mov' });
  registerFormulaAssetBinding(db, 'p', heldBatch, { assetId: light, sourcePath: 'G2_就绪.mp4' });
  const proxyQueue = await import('../lib/live-mixcut/preview-proxy/queue.ts');
  (await import('../lib/live-mixcut/preview-proxy/store.ts')).setBatchPreviewMode(db, 'p', heldBatch, 'enabled');
  const release = proxyQueue.holdPreviewProxyQueueForTests(db);
  const observed: string[] = [];
  const readyVision = vision({ current: 0, max: 0 }, async () => {});
  const running = organizeFormulaMaterialNotes(db, 'p', heldBatch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', heldBatch).revision, analysisConcurrency: { initial: 1, max: 1 } },
    { ...readyVision, id: 'held-vision', analyze: async input => { observed.push(input.assetId); return readyVision.analyze(); } });
  try {
    for (let i = 0; i < 200 && !observed.length; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(observed, [light]);
    assert.equal(proxyQueue.pendingPreviewProxyItems(db).length, 1);
  } finally {
    const current = readFormulaMaterialNotes(db, 'p', heldBatch);
    (await import('../lib/live-mixcut/formula/material-notes.ts')).cancelFormulaMaterialAnalysis(db, 'p', heldBatch,
      { expectedRevision: current.revision, runId: current.run!.id });
    process.env.CREATIVE_STUDIO_VOLC_ASR_URL = originalEndpoint;
    release();
    await running;
    await proxyQueue.waitForPreviewProxyQueue(db);
  }

  // 真实登记一对不同标记的原片与代理。识别请求中的 WAV 可直接测频。
  const pair = createBatchProduction(db, 'p', '配对取证', undefined, { planningMode: 'formula' });
  const camera = path.join(root, 'camera.mov');
  async function marker(file: string, color: string, hz: number) {
    await runFfmpeg(['-f','lavfi','-i', `color=${color}:s=96x64:r=25:d=3`, '-f','lavfi','-i',
      `sine=frequency=${hz}:duration=3`, '-c:a','aac','-c:v','libx264','-y',file]);
  }
  await marker(camera, 'red', 440);
  const asset = await registerManagedCopy(db, 'p', { sourcePath: camera });
  registerFormulaAssetBinding(db, 'p', pair, { assetId: asset, sourcePath: 'G8_取证.mov' });
  const store = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const queue = await import('../lib/live-mixcut/preview-proxy/queue.ts');
  const { statIdentityJson } = await import('../lib/live-mixcut/media-catalog.ts');
  store.setBatchPreviewMode(db, 'p', pair, 'enabled');
  queue.enqueueBatchPreviewProxies(db, 'p', pair);
  queue.kickPreviewProxyQueue(db);
  await queue.waitForPreviewProxyQueue(db);
  const bad = store.getPreviewProxyRow(db, 'p', asset)!;
  await runFfmpeg(['-i', camera, '-r', '20', '-c:v', 'libx264', '-c:a', 'aac', '-y', bad.proxyPath]);
  store.updatePreviewProxyRow(db, bad.id, { status: 'ready', mediaJson: JSON.stringify({
    ...JSON.parse(bad.mediaJson), ...await (await import('../lib/ffmpeg.ts')).probeVideoMedia(bad.proxyPath),
    proxyIdentity: statIdentityJson(fs.statSync(bad.proxyPath)),
  }) });
  const originalBytes = fs.readFileSync(bad.proxyPath);
  const rejected = await organizeFormulaMaterialNotes(db, 'p', pair,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', pair).revision }, vision({ current: 0, max: 0 }));
  assert.match(JSON.stringify(rejected.run?.errors), /时间映射/);
  assert.equal(store.getPreviewProxyRow(db, 'p', asset)?.status, 'failed');
  store.upsertPreviewProxyRow(db, { projectId: 'p', assetId: asset, contentFingerprint: bad.contentFingerprint,
    fingerprint: bad.contentFingerprint.replace(/^sha256:/, ''),
    source: (await import('../lib/live-mixcut/media-catalog.ts')).listAssetSources(db, asset)[0], retry: true });
  queue.enqueuePreviewProxy(db, 'p', asset, { front: true });
  queue.kickPreviewProxyQueue(db);
  await queue.waitForPreviewProxyQueue(db);
  const row = store.getPreviewProxyRow(db, 'p', asset)!;
  assert.notEqual(row.proxyPath, bad.proxyPath);
  assert.deepEqual(fs.readFileSync(bad.proxyPath), originalBytes);
  assert.equal(row.status, 'ready', row.failureReason ?? '');
  await marker(row.proxyPath, 'blue', 880);
  store.updatePreviewProxyRow(db, row.id, { status: 'ready', mediaJson: JSON.stringify({
    ...JSON.parse(row.mediaJson), ...await (await import('../lib/ffmpeg.ts')).probeVideoMedia(row.proxyPath), proxyIdentity: statIdentityJson(fs.statSync(row.proxyPath)),
  }) });
  store.setBatchPreviewMode(db, 'p', pair, 'skipped');
  let crossings = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const wav = Buffer.from(JSON.parse(String(init?.body)).audio.data, 'base64');
    for (let i = 16000; i < 48000; i += 2) {
      if (wav.readInt16LE(i) <= 0 && wav.readInt16LE(i+2) > 0) crossings++;
    }
    return previous(url, init);
  };
  const model = vision({ current: 0, max: 0 });
  const pixel = path.join(root, 'pixel.rgb');
  const paired = await organizeFormulaMaterialNotes(db, 'p', pair,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', pair).revision }, { ...model,
      analyze: async ({ filePath }) => {
        await runFfmpeg(['-i',filePath,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-y',pixel]);
        return model.analyze();
      } });
  assert.deepEqual(paired.run?.errors, []);
  assert.ok(fs.readFileSync(pixel)[2] > 240);
  assert.ok(Math.abs(crossings - 880) < 5, String(crossings));
  const { listFormulaMaterialAnalyses } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  assert.equal(listFormulaMaterialAnalyses(db, 'p').get(row.contentFingerprint)?.analysis.analysisEvidence?.method, 'packet-pts/1');
  globalThis.fetch = previous;
  // 原片有声但代理漏音轨，不能把它缓存成无声或无人声。
  const silent = path.join(root, 'silent.mp4');
  await runFfmpeg(['-i',row.proxyPath,'-an','-c:v','copy','-y',silent]);
  fs.copyFileSync(silent, row.proxyPath);
  const { listAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
  const { probeVideoMedia } = await import('../lib/ffmpeg.ts');
  const changed = { ...row, mediaJson: JSON.stringify({ ...JSON.parse(row.mediaJson),
    proxyIdentity: statIdentityJson(fs.statSync(row.proxyPath)) }) };
  await assert.rejects(store.validateAnalysisProxy(changed, listAssetSources(db, asset)[0],
    row.contentFingerprint, await probeVideoMedia(camera), new AbortController().signal), /缺少音轨/);
  await runFfmpeg(['-i', silent, '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
    '-c:v', 'copy', '-c:a', 'aac', '-y', row.proxyPath]);
  const truncated = { ...row, mediaJson: JSON.stringify({ ...JSON.parse(row.mediaJson),
    proxyIdentity: statIdentityJson(fs.statSync(row.proxyPath)) }) };
  await assert.rejects(store.validateAnalysisProxy(truncated, listAssetSources(db, asset)[0],
    row.contentFingerprint, await probeVideoMedia(camera), new AbortController().signal), /音轨不完整/);
  asrCalls = 0;
  asrAttempts.clear();

  // 等首轮四路同时到达，避免用固定 HTTP 延迟跟本机音轨解码速度赛跑。
  const batchA = createBatchProduction(db, 'p', '混合并发', undefined, { planningMode: 'formula' });
  const combo = { current: 0, max: 0 };
  const firstWave = Promise.withResolvers<void>();
  const waitForFirstWave = () => {
    if (combo.current === 4) firstWave.resolve();
    return firstWave.promise;
  };
  const originalFetchStub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    combo.current += 1; combo.max = Math.max(combo.max, combo.current);
    await waitForFirstWave();
    combo.current -= 1;
    return originalFetchStub(input, init);
  };
  const visionA = vision(combo, waitForFirstWave);
  const voA1 = await video('VO1_口播', true);
  const voA2 = await video('VO3_口播', true);
  const nonA1 = await video('G1_画面', true);
  const nonA2 = await video('G2_画面', true);
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: voA1, sourcePath: '素材/VO1_口播.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: voA2, sourcePath: '素材/VO3_口播.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: nonA1, sourcePath: '素材/G1_画面.mp4' });
  registerFormulaAssetBinding(db, 'p', batchA, { assetId: nonA2, sourcePath: '素材/G2_画面.mp4' });
  let notes = readFormulaMaterialNotes(db, 'p', batchA);
  assert.deepEqual(notes.speechService, { configured: true, name: '火山 Flash ASR' });
  const firstWaveTimeout = setTimeout(firstWave.resolve, 15_000);
  try {
    notes = await organizeFormulaMaterialNotes(db, 'p', batchA, { expectedRevision: notes.revision }, visionA);
  } finally {
    clearTimeout(firstWaveTimeout);
    globalThis.fetch = originalFetchStub;
  }
  assert.equal(combo.max, 4, '画面和口播合计最多 4 条在飞');
  assert.equal(asrCalls, 4, '所有素材都检查原声和画外拍摄口令');
  assert.deepEqual(notes.run?.progress.speech, { total: 4, done: 4, failed: 0, noSpeech: 0, noAudio: 0, unconfigured: 0 });
  const firstVo = notes.items.find(item => item.logicalCode === 'VO1')!;
  assert.equal(firstVo.speech?.status, 'transcribed');
  assert.equal(firstVo.speech?.text, '今天很好', '开头的口令被剪掉，实际说话保留');
  assert.equal(firstVo.speech?.inUs, 1_200_000, '实际说话起点，不能伸进剪掉的口令');
  assert.equal(firstVo.speech?.outUs, 2_200_000, '结束各加 0.2 秒');
  assert.equal(firstVo.speech?.plannedLine, null);
  assert(firstVo.analysis, '口播也补用途所需的视觉观察');
  const voiceView = readFormulaMaterialView(db, 'p', batchA).items.find(item => item.assetId === voA1)!;
  assert.equal(voiceView.usableInUs, 1_000_000, '口播也遵守默认裁剪；单独「来」不直接作为开拍依据');
  assert.equal(voiceView.usableOutUs, 2_000_000);
  assert.equal(notes.run?.succeeded, 4);

  // 换批次复用同一内容：不再调识别服务。
  const batchB = createBatchProduction(db, 'p', '复用原声', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', batchB, { assetId: voA1, sourcePath: '素材/VO1_口播_“来”.mp4' });
  const callsBeforeReuse = asrCalls;
  let notesB = readFormulaMaterialNotes(db, 'p', batchB);
  notesB = await organizeFormulaMaterialNotes(db, 'p', batchB, { expectedRevision: notesB.revision }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeReuse, '同一内容换批次复用缓存，不再调识别服务');
  const reused = notesB.items[0];
  assert.equal(reused.speech?.text, '来今天很好', '文件名台词变了只重新清洗，保护台词本身不被误剪');
  assert.equal(reused.speech?.inUs, 800_000);
  assert.equal(reused.speech?.outUs, 2_200_000);
  assert.equal(reused.speech?.plannedLine, '来');

  // 识别服务身份变了要重跑。
  process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe-v2';
  const batchC = createBatchProduction(db, 'p', '换服务', undefined, { planningMode: 'formula' });
  registerFormulaAssetBinding(db, 'p', batchC, { assetId: voA1, sourcePath: '素材/VO1_口播.mp4' });
  let notesC = readFormulaMaterialNotes(db, 'p', batchC);
  notesC = await organizeFormulaMaterialNotes(db, 'p', batchC, { expectedRevision: notesC.revision }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeReuse + 1, '服务身份变了要重新识别');
  assert.equal(notesC.items[0].speech?.status, 'transcribed');
  process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';

  // 四种异常状态分别可见，且都不让整轮直接停。
  const batchD = createBatchProduction(db, 'p', '没有音轨', undefined, { planningMode: 'formula' });
  const noAudioAsset = await video('VO4_无声', false);
  registerFormulaAssetBinding(db, 'p', batchD, { assetId: noAudioAsset, sourcePath: '素材/VO4_无声.mp4' });
  let notesD = readFormulaMaterialNotes(db, 'p', batchD);
  notesD = await organizeFormulaMaterialNotes(db, 'p', batchD, { expectedRevision: notesD.revision }, vision({ current: 0, max: 0 }));
  assert.equal(notesD.items[0].speech?.status, 'no_audio_stream');
  assert.equal(notesD.run?.progress.speech.noAudio, 1);
  assert.equal(notesD.run?.state, 'completed');

  const batchE = createBatchProduction(db, 'p', '没有人声', undefined, { planningMode: 'formula' });
  const noSpeechAsset = await video('VO5_无人声', true);
  registerFormulaAssetBinding(db, 'p', batchE, { assetId: noSpeechAsset, sourcePath: '素材/VO5_无人声.mp4' });
  asrStatus = '20000003';
  let notesE = readFormulaMaterialNotes(db, 'p', batchE);
  notesE = await organizeFormulaMaterialNotes(db, 'p', batchE, { expectedRevision: notesE.revision }, vision({ current: 0, max: 0 }));
  assert.equal(notesE.items[0].speech?.status, 'no_speech');
  assert.equal(notesE.run?.progress.speech.noSpeech, 1);
  assert.equal(notesE.run?.state, 'completed');

  const batchF = createBatchProduction(db, 'p', '识别失败', undefined, { planningMode: 'formula' });
  const failedAsset = await video('VO6_失败', true);
  registerFormulaAssetBinding(db, 'p', batchF, { assetId: failedAsset, sourcePath: '素材/VO6_失败.mp4' });
  asrStatus = '45000010';
  const callsBeforeFailure = asrCalls;
  let notesF = readFormulaMaterialNotes(db, 'p', batchF);
  notesF = await organizeFormulaMaterialNotes(db, 'p', batchF, { expectedRevision: notesF.revision }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeFailure + 1, '非 429 配置错误不重试');
  assert.equal(notesF.run?.state, 'failed', '识别失败只让这一条未完成');
  assert.equal(notesF.items[0].speech?.status, 'failed');
  assert.equal(notesF.run?.errors[0].stage, 'speech');
  assert.match(notesF.run!.errors[0].message, /火山原声识别失败/);
  assert.equal(notesF.run?.progress.speech.failed, 1);

  const batchG = createBatchProduction(db, 'p', '没配服务', undefined, { planningMode: 'formula' });
  const unconfiguredAsset = await video('VO7_未配置', true);
  registerFormulaAssetBinding(db, 'p', batchG, { assetId: unconfiguredAsset, sourcePath: '素材/VO7_未配置.mp4' });
  delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  const callsBeforeUnconfigured = asrCalls;
  let notesG = readFormulaMaterialNotes(db, 'p', batchG);
  assert.deepEqual(notesG.speechService, { configured: false, name: 'OpenAI 兼容原声识别' });
  notesG = await organizeFormulaMaterialNotes(db, 'p', batchG, { expectedRevision: notesG.revision }, vision({ current: 0, max: 0 }));
  assert.equal(notesG.items[0].speech?.status, 'unconfigured');
  assert.equal(notesG.run?.state, 'completed', '未配置识别服务不算失败');
  assert.equal(notesG.run?.progress.speech.unconfigured, 1);
  assert.equal(asrCalls, callsBeforeUnconfigured, '未配置时不调用识别服务');
  process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr-key';
  asrStatus = '20000000';

  // 生成前检查：原声＋配音模式缺口播区间拦；统一配音模式不拦。
  const batchH = createBatchProduction(db, 'p', '生成检查', undefined, { planningMode: 'formula' });
  const gateAsset = await video('VO2_口播', true);
  registerFormulaAssetBinding(db, 'p', batchH, { assetId: gateAsset, sourcePath: '素材/VO2_口播.mp4' });
  seedFormulaManualRanges({ db }, 'p', batchH);
  const scripts = new ExcelJS.Workbook();
  scripts.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '抖音', 1, 3, 'VO2', '这条口播。'],
  ]);
  const revisionH = readFormulaMaterialNotes(db, 'p', batchH).revision;
  const scriptSession = await createFormulaImportSession(db, 'p', batchH, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await scripts.xlsx.writeBuffer()), expectedRevision: revisionH });
  confirmFormulaImportSession(db, 'p', batchH, scriptSession.id, { expectedRevision: revisionH, excludedKeys: [] });
  const gap = formulaVoiceoverSpeechGap(db, 'p', batchH, ['VO2']);
  assert.deepEqual(gap.missingCodes, ['VO2']);
  assert.equal(gap.missingSources, 1);
  const mixed = defaultFormulaProductionSettings();
  mixed.audio = { mode: 'mixed', tts: null }; mixed.packaging = { mode: 'none', templateIds: [] };
  const mixedSettings = await saveFormulaSettings(db, 'p', batchH, { expectedInputRevision: readFormulaMaterialNotes(db, 'p', batchH).revision,
    expectedSettingsRevision: 0, scriptsSessionId: scriptSession.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production: mixed } });
  await assert.rejects(() => createFormulaGenerationRequest(db, 'p', batchH, { requestKey: 'mixed-blocked',
    settingsId: mixedSettings.saved!.id, expectedInputRevision: readFormulaMaterialNotes(db, 'p', batchH).revision }),
  /有效片段|原声区间|分析素材/);
  const narration = defaultFormulaProductionSettings();
  narration.audio = { mode: 'narration', tts: null }; narration.packaging = { mode: 'none', templateIds: [] };
  const narrationSettings = await saveFormulaSettings(db, 'p', batchH, { expectedInputRevision: readFormulaMaterialNotes(db, 'p', batchH).revision,
    expectedSettingsRevision: mixedSettings.saved!.revision, scriptsSessionId: scriptSession.id,
    settings: { selections: [{ key: '1:2', copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production: narration } });
  const created = await createFormulaGenerationRequest(db, 'p', batchH, { requestKey: 'narration-allowed',
    settingsId: narrationSettings.saved!.id, expectedInputRevision: readFormulaMaterialNotes(db, 'p', batchH).revision });
  assert.equal(created.outputs.length, 1, '统一配音模式不要求口播原声区间');

  // 生成使用的缓存结果与界面一致，并且还原时不用再调识别服务。
  const identityJson = JSON.stringify(captureFormulaSpeechService().identity);
  assert.equal(listFormulaSourceSpeechCaches(db, 'p', identityJson).has(firstVo.source.contentFingerprint), true);
  const entry = readFormulaSourceSpeechCache(db, 'p', firstVo.source.contentFingerprint, identityJson);
  const cached = entry ? formulaSourceSpeechFromCache(entry, voA1, 'source', null) : null;
  assert.equal(cached?.status, 'transcribed');
  assert.equal(cached?.cleaned?.text, '今天很好');
  const callsBeforeRestore = asrCalls;
  assert(cached, '缓存能还原成生成用的原声结果');
  assert.equal(asrCalls, callsBeforeRestore, '还原缓存不调用识别服务');

  // 余量不能伸进结尾口令，也不能超出素材时长。
  const tailRange = formulaSpeechCacheRange({ id: 'tail', projectId: 'p', contentFingerprint: 'tail', serviceIdentityJson: 's',
    mediaDurationUs: 3_000_000, status: 'transcribed', text: '今天很好。OK.', words: [
      { text: '今天', startUs: 1_200_000, endUs: 1_600_000 }, { text: '很', startUs: 1_600_000, endUs: 1_800_000 },
      { text: '好', startUs: 1_800_000, endUs: 2_000_000 }, { text: 'OK', startUs: 2_100_000, endUs: 2_200_000 },
    ], noSpeech: null, transcriptionIdentity: null, createdAt: 'fixture' }, null)!;
  assert.equal(tailRange.inUs, 1_000_000);
  assert.equal(tailRange.outUs, 2_100_000, '后 0.2 秒余量停在结尾口令之前');
  const durationRange = formulaSpeechCacheRange({ id: 'duration', projectId: 'p', contentFingerprint: 'duration', serviceIdentityJson: 's',
    mediaDurationUs: 2_000_000, status: 'transcribed', text: '今天很好', words: [
      { text: '今天', startUs: 1_200_000, endUs: 1_600_000 }, { text: '很', startUs: 1_600_000, endUs: 1_800_000 },
      { text: '好', startUs: 1_800_000, endUs: 2_000_000 },
    ], noSpeech: null, transcriptionIdentity: null, createdAt: 'fixture' }, null)!;
  assert.equal(durationRange.outUs, 2_000_000, '后 0.2 秒余量不能超出素材时长');

  // 持续 429：初次请求加三次重试，失败不写缓存。
  const batchJ = createBatchProduction(db, 'p', '持续限流', undefined, { planningMode: 'formula' });
  const limitedAssetJ = await video('VO8_持续限流', true);
  registerFormulaAssetBinding(db, 'p', batchJ, { assetId: limitedAssetJ, sourcePath: '素材/VO8_持续限流.mp4' });
  asrAlways429 = true;
  asrAttempts.clear();
  const callsBeforeJ = asrCalls;
  let notesJ = readFormulaMaterialNotes(db, 'p', batchJ);
  notesJ = await organizeFormulaMaterialNotes(db, 'p', batchJ,
    { expectedRevision: notesJ.revision, rateLimitDelaysMs: [1, 1, 1] }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeJ + 4, '持续 429 恰好请求四次');
  assert.equal(notesJ.run?.state, 'failed');
  assert.equal(notesJ.run?.progress.speech.failed, 1);
  assert.equal(readFormulaSourceSpeechCache(db, 'p', notesJ.items[0].source.contentFingerprint, identityJson), null, '失败不写缓存');
  asrAlways429 = false;

  // 第四次成功：结果正常保存，口播同样补视觉观察。
  const batchK = createBatchProduction(db, 'p', '末次成功', undefined, { planningMode: 'formula' });
  const limitedAssetK = await video('VO9_末次成功', true);
  registerFormulaAssetBinding(db, 'p', batchK, { assetId: limitedAssetK, sourcePath: '素材/VO9_末次成功.mp4' });
  asr429BeforeSuccess = 3;
  asrAttempts.clear();
  const callsBeforeK = asrCalls;
  let notesK = readFormulaMaterialNotes(db, 'p', batchK);
  notesK = await organizeFormulaMaterialNotes(db, 'p', batchK,
    { expectedRevision: notesK.revision, rateLimitDelaysMs: [1, 1, 1] }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeK + 4, '前三次限流、第四次成功也恰好请求四次');
  assert.equal(notesK.run?.state, 'completed');
  assert.equal(notesK.run?.providers.vision?.id, 'speech-pool-vision');
  assert.equal(readFormulaSourceSpeechCache(db, 'p', notesK.items[0].source.contentFingerprint, identityJson)?.status, 'transcribed');

  // 两个视觉模型同时跑各自的批次，原声服务对两个批次共享一次降速。
  const batchL = createBatchProduction(db, 'p', '口播降速', undefined, { planningMode: 'formula' });
  const batchM = createBatchProduction(db, 'p', '另一画面模型', undefined, { planningMode: 'formula' });
  const speechKey = speechAnalysisProviderKey(captureFormulaSpeechService().identity.endpointHash);
  for (let index = 0; index < 4; index += 1) {
    const asset = await video(`VO1${index}_降速`, true, 3, 500 + index * 10);
    registerFormulaAssetBinding(db, 'p', index < 2 ? batchL : batchM, { assetId: asset, sourcePath: `素材/VO1${index}_降速.mp4` });
  }
  asr429BeforeSuccess = 1;
  asrAttempts.clear();
  const retryActiveL = { current: 0, max: 0 };
  const retryConcurrencyL: number[] = [];
  const baseFetchL = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const attempt = (asrAttempts.get(asrKey(init)) ?? 0) + 1;
    if (attempt > 1) {
      retryConcurrencyL.push(currentAnalysisConcurrency(speechKey));
      retryActiveL.current += 1;
      retryActiveL.max = Math.max(retryActiveL.max, retryActiveL.current);
      try {
        await new Promise(resolve => setTimeout(resolve, 30));
        return await baseFetchL(input, init);
      } finally { retryActiveL.current -= 1; }
    }
    await new Promise(resolve => setTimeout(resolve, 30));
    return baseFetchL(input, init);
  };
  const callsBeforeL = asrCalls;
  const [notesL, notesM] = await Promise.all([
    organizeFormulaMaterialNotes(db, 'p', batchL, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', batchL).revision, rateLimitDelaysMs: [1, 1, 1],
      analysisConcurrency: { initial: 4, max: 4, successStreak: 64, throttleDedupeMs: 10_000, recoveryMs: 600_000 },
    }, vision({ current: 0, max: 0 })),
    organizeFormulaMaterialNotes(db, 'p', batchM, { expectedRevision: readFormulaMaterialNotes(db, 'p', batchM).revision },
      { ...vision({ current: 0, max: 0 }), id: 'other-vision' }),
  ]);
  globalThis.fetch = baseFetchL;
  assert.equal(asrCalls, callsBeforeL + 8, '四段口播每段恰好两次请求');
  assert([...asrAttempts.values()].every(value => value === 2));
  // 4 条一起 429 只减半一次：4→2，不再像旧实现那样直接压到 1 路。
  assert.equal(retryConcurrencyL.length, 4);
  assert(retryConcurrencyL.every(value => value === 2), `429 后重试额度应为 2，实际 ${retryConcurrencyL.join(',')}`);
  assert(retryActiveL.max <= 2, '重试不超过减半后的 2 路');
  assert.equal(notesL.run?.state, 'completed');
  assert.equal(notesM.run?.state, 'completed');
  assert.equal(currentAnalysisConcurrency('speech-pool-vision'), 4);
  assert.equal(currentAnalysisConcurrency('other-vision'), 4);
  const callsBeforeCachedL = asrCalls;
  await organizeFormulaMaterialNotes(db, 'p', batchL,
    { expectedRevision: notesL.revision }, vision({ current: 0, max: 0 }));
  assert.equal(asrCalls, callsBeforeCachedL, '已缓存口播不重复识别');
  asr429BeforeSuccess = null;

  console.log('formula-material-speech: 跨批次原声额度、0.2 秒区间、缓存复用、台词重洗、服务变更、四种状态、生成前检查与 429 降速通过');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
