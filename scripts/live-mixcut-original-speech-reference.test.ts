import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'original-speech-reference-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

interface Held {
  entered: Promise<void>;
  released: Promise<void>;
  notifyEntered(): void;
  release(): void;
}

function held(): Held {
  let notifyEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { notifyEntered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return { entered, released, notifyEntered, release };
}

let asrCalls = 0;
let asrMode: 'ok' | 'no_speech' | 'fail' = 'ok';
let asrHold: Held | null = null;
const fixtureErrors: string[] = [];
const asrTranscript = { text: '来，今天很好', utterances: [{ words: [
  { text: '来', start_time: 1000, end_time: 1200 },
  { text: '今天', start_time: 1200, end_time: 1600 },
  { text: '很', start_time: 1600, end_time: 1800 },
  { text: '好', start_time: 1800, end_time: 2000 },
] }] };
const fixture = http.createServer(async (request, response) => {
  try {
    for await (const chunk of request) void chunk;
    assert.match(request.url ?? '', /^\/asr(?:-v2)?$/);
    asrCalls += 1;
    asrHold?.notifyEntered();
    if (asrHold) await asrHold.released;
    if (response.destroyed) return;
    if (asrMode === 'fail') {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"fixture asr failed"}');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Api-Status-Code': asrMode === 'no_speech' ? '20000003' : '20000000',
    }).end(JSON.stringify(asrMode === 'ok' ? { result: asrTranscript } : {}));
  } catch (error) {
    if (!request.destroyed && !response.destroyed) {
      fixtureErrors.push(error instanceof Error ? error.message : String(error));
    }
    if (!response.headersSent && !response.destroyed) response.writeHead(500);
    if (!response.writableEnded && !response.destroyed) response.end('fixture error');
  }
});
await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
const address = fixture.address();
assert(address && typeof address === 'object');
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = `http://127.0.0.1:${address.port}/asr`;

let db: Database.Database | null = null;
try {
  db = new Database(path.join(root, 'live-mixcut.db'));
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','原始口播');");

  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { readLiveMixcutAppliedVersions } = await import('../lib/live-mixcut/schema.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const {
    organizeFormulaMaterialNotes, readFormulaMaterialNotes, cancelFormulaMaterialAnalysis,
  } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const {
    readFormulaMaterialSpeechReferences, readFormulaMaterialVoiceObservations,
  } = await import('../lib/live-mixcut/formula/material-speech-reference.ts');
  const {
    readFormulaSourceSpeechCache, formulaSourceSpeechFromCache,
  } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  type VideoContentAnalysis = import('../lib/media-core/adapters/video-analysis.ts').VideoContentAnalysis;

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  const readiness = await checkBatchProductionReadiness(options);
  assert.equal(readiness.available, true, JSON.stringify(readiness));
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  const appliedVersions = readLiveMixcutAppliedVersions(db);
  assert.ok(appliedVersions.includes(17), '原始口播资料表采用追加迁移 v17');
  assert.equal(appliedVersions.at(-1), 19, 'Luna 阶段与绑定事实采用追加迁移 v19');

  let colorCursor = 0x202020;
  async function video(name: string, withAudio: boolean, seconds = 3): Promise<string> {
    const file = path.join(root, `${name}.mp4`);
    colorCursor = (colorCursor + 0x1d47) & 0xffffff;
    const color = `0x${colorCursor.toString(16).padStart(6, '0')}`;
    await runFfmpeg(withAudio
      ? ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-f', 'lavfi',
        '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'aac', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
      : ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`, '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db!, 'p', { sourcePath: file });
  }

  interface VisionBehavior {
    onCamera: 'yes' | 'no' | 'unknown';
    reason: string;
    folders: string[];
  }
  const visionBehaviors = new Map<string, VisionBehavior>();
  const visionCalls: string[] = [];
  const vision = {
    id: 'original-speech-vision', name: '原始口播画面替身', model: 'fixture/raw-speech',
    async analyze(input: { sourceName?: string | null }): Promise<VideoContentAnalysis> {
      const sourceName = input.sourceName ?? '';
      visionCalls.push(sourceName);
      const behavior = visionBehaviors.get(sourceName) ?? {
        onCamera: 'unknown' as const, reason: '画面证据不足', folders: [],
      };
      return {
        method,
        durationUs: 3_000_000,
        summary: `画面观察：${sourceName}`,
        sellingPoints: [],
        semanticTags: [],
        usableRanges: [{ startUs: 300_000, endUs: 2_800_000, qualityScore: 1 }],
        qualityIssues: [],
        coverFrameTimesUs: [300_000],
        scenes: [{ startUs: 0, endUs: 3_000_000, description: '人物或产品在画面中', labels: [], qualityScore: 1 }],
        action: { description: '展示', seen: true, kind: 'continuous', startUs: 300_000,
          doneUs: null, endUs: 2_800_000, prepUs: null, reason: '第一帧开始展示', stepUs: 250_000 },
        speechObservation: { onCamera: behavior.onCamera, reason: behavior.reason },
        folders: behavior.folders,
      };
    },
  };

  async function add(batchId: string, name: string, withAudio = true, assignDefaultCode = false) {
    const assetId = await video(name, withAudio);
    const binding = registerFormulaAssetBinding(db!, 'p', batchId, {
      assetId,
      sourcePath: `拍摄/${name}.mp4`,
      assignDefaultCode,
    });
    return { assetId, binding };
  }

  function references(batchId: string) {
    return readFormulaMaterialSpeechReferences(db!, 'p', batchId);
  }

  function viewItem(batchId: string, assetId: string) {
    return readFormulaMaterialView(db!, 'p', batchId).items.find(item => item.assetId === assetId)!;
  }

  // 1. 无 VO、无计划台词的原始文件名 + 软件 M1 编号：仍由画面和真实音轨识别出口播。
  const mainBatch = createBatchProduction(db, 'p', '原始口播主路径', undefined, { planningMode: 'formula' });
  const rawName = 'IMG_20261113_120000';
  visionBehaviors.set(`${rawName}.mp4`, { onCamera: 'yes', reason: '人物正面看镜头并开口说话', folders: ['speech_opening'] });
  const raw = await add(mainBatch, rawName, true, true);
  let mainNotes = readFormulaMaterialNotes(db, 'p', mainBatch);
  let rawNote = mainNotes.items.find(item => item.source.assetId === raw.assetId)!;
  assert.equal(rawNote.logicalCode, 'M1');
  assert.equal(rawNote.automaticCode, true);
  assert.equal(rawNote.voiceType, 'unknown', 'M1 是自动编号，不能据此判断非口播');
  let beforeAsr = asrCalls;
  mainNotes = await organizeFormulaMaterialNotes(db, 'p', mainBatch, {
    expectedRevision: mainNotes.revision, visionTimeoutMs: 20_000,
  }, vision);
  assert.equal(asrCalls, beforeAsr + 1, '原始素材有音轨，同一轮调用一次原声识别');
  rawNote = mainNotes.items.find(item => item.source.assetId === raw.assetId)!;
  assert.equal(rawNote.voiceType, 'yes');
  assert.equal(rawNote.voiceTypeSource, 'vision_audio');
  assert.equal(rawNote.plannedLine, null);
  assert.equal(rawNote.speech?.status, 'transcribed');
  assert.equal(rawNote.speech?.text, '今天很好', '开头口令被既有清洗规则剪掉');
  assert.deepEqual(rawNote.folders, ['speech_opening']);
  let rawItem = viewItem(mainBatch, raw.assetId);
  let rawReference = rawItem.speechReference!;
  assert.equal(rawReference.source, 'source_speech');
  assert.equal(rawReference.text, '今天很好');
  assert.equal(rawReference.actualText, '今天很好');
  assert.equal(rawReference.plannedLine, null);
  assert.equal(rawReference.assetId, raw.assetId);
  assert.equal(rawReference.contentFingerprint, rawItem.contentFingerprint);
  assert.equal(rawReference.inUs, 1_200_000);
  assert.equal(rawReference.outUs, 2_200_000);
  assert.equal(rawReference.mediaDurationUs, 3_000_000);
  assert.equal(rawReference.voiceStatus, 'yes');
  assert.equal(rawReference.revision, 1);
  assert.equal(rawReference.algorithmVersion, 'formula-material-speech-reference/1');

  // 2. 同一输入命中原声缓存，不重复调用，也不追加引用版本。
  beforeAsr = asrCalls;
  mainNotes = await organizeFormulaMaterialNotes(db, 'p', mainBatch, {
    expectedRevision: mainNotes.revision,
  }, null);
  assert.equal(asrCalls, beforeAsr, '缓存命中不重复调用识别服务');
  assert.equal(references(mainBatch).get(raw.assetId)?.revision, 1);

  // 3. 识别服务身份变化时缓存失效；恢复原服务后旧缓存仍可复用。
  process.env.CREATIVE_STUDIO_VOLC_ASR_URL = `http://127.0.0.1:${address.port}/asr-v2`;
  beforeAsr = asrCalls;
  mainNotes = await organizeFormulaMaterialNotes(db, 'p', mainBatch, {
    expectedRevision: mainNotes.revision,
  }, null);
  assert.equal(asrCalls, beforeAsr + 1, '服务身份变化使原声缓存失效');
  assert.equal(references(mainBatch).get(raw.assetId)?.revision, 3, '换服务先撤回旧引用，再用新识别结果追加一版');
  process.env.CREATIVE_STUDIO_VOLC_ASR_URL = `http://127.0.0.1:${address.port}/asr`;

  // 4. 输入新增计划台词：沿用旧脚本的台词引用，实际原声另存，不覆盖计划台词，也不重转写。
  const materials = new ExcelJS.Workbook();
  materials.addWorksheet('素材').addRows([
    ['逻辑编号', '口播台词', '画面描述'],
    ['M1', '这条真舒服', '人物对镜头介绍坐感'],
  ]);
  const materialRevision = readFormulaMaterialNotes(db, 'p', mainBatch).revision;
  const materialSession = await createFormulaImportSession(db, 'p', mainBatch, {
    kind: 'materials', filename: '素材资料.xlsx',
    bytes: Buffer.from(await materials.xlsx.writeBuffer()), expectedRevision: materialRevision,
  });
  confirmFormulaImportSession(db, 'p', mainBatch, materialSession.id, {
    expectedRevision: materialRevision, excludedKeys: [],
  });
  beforeAsr = asrCalls;
  mainNotes = await organizeFormulaMaterialNotes(db, 'p', mainBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', mainBatch).revision,
  }, null);
  assert.equal(asrCalls, beforeAsr, '只改计划台词时复用原始转写，只重新清洗与引用');
  rawNote = mainNotes.items.find(item => item.source.assetId === raw.assetId)!;
  assert.equal(rawNote.plannedLine, '这条真舒服');
  assert.equal(rawNote.speech?.plannedLine, '这条真舒服');
  rawReference = references(mainBatch).get(raw.assetId)!;
  assert.equal(rawReference.source, 'planned_line');
  assert.equal(rawReference.text, '这条真舒服');
  assert.equal(rawReference.plannedLine, '这条真舒服');
  assert.equal(rawReference.actualText, '今天很好');
  assert.equal(rawReference.revision, 4);

  // 5. 文件夹修改不改变类型、原声或引用。
  rawNote = readFormulaMaterialNotes(db, 'p', mainBatch).items.find(item => item.source.assetId === raw.assetId)!;
  saveFormulaMaterialFolders(db, 'p', mainBatch, {
    assetId: raw.assetId, folders: ['pain_opening'], expectedRevision: rawNote.foldersRevision,
  });
  rawItem = viewItem(mainBatch, raw.assetId);
  assert.deepEqual(rawItem.folders, ['pain_opening']);
  assert.equal(rawItem.voiceType, 'yes');
  assert.equal(rawItem.speechReference?.revision, 4);
  assert.equal(rawItem.speechReference?.text, '这条真舒服');

  // 6. 旧 VO 计划台词与实际原声不同：保留计划台词，实际原声仍按旧路径可还原。
  const legacyBatch = createBatchProduction(db, 'p', '旧 VO 兼容', undefined, { planningMode: 'formula' });
  visionBehaviors.set('VO2_口播_“来”.mp4', { onCamera: 'unknown', reason: '画面未确认口型', folders: ['speech_opening'] });
  const legacy = await add(legacyBatch, 'VO2_口播_“来”');
  let legacyNotes = readFormulaMaterialNotes(db, 'p', legacyBatch);
  legacyNotes = await organizeFormulaMaterialNotes(db, 'p', legacyBatch, {
    expectedRevision: legacyNotes.revision,
  }, vision);
  const legacyReference = references(legacyBatch).get(legacy.assetId)!;
  assert.equal(legacyNotes.items[0].voiceType, 'yes');
  assert.equal(legacyNotes.items[0].plannedLine, '来');
  assert.equal(legacyReference.source, 'planned_line');
  assert.equal(legacyReference.text, '来');
  assert.equal(legacyReference.actualText, '来今天很好');
  assert.equal(legacyReference.inUs, 800_000, '计划台词是「来」时不清掉开头这个字');
  const identityJson = JSON.stringify(captureFormulaSpeechService().identity);
  const legacyCache = readFormulaSourceSpeechCache(db, 'p', legacyNotes.items[0].source.contentFingerprint, identityJson);
  assert(legacyCache);
  const legacyRestored = formulaSourceSpeechFromCache(legacyCache, legacy.assetId, 'fixture-source', '来');
  assert.equal(legacyRestored.status, 'transcribed');
  assert.equal(legacyRestored.status === 'transcribed' ? legacyRestored.cleaned?.text : null, '来今天很好',
    '旧 VO 生成路径仍能从缓存还原实际原声');

  // 7. 背景说话：音轨有字，但画面明确不是对镜口播；文字可追溯，不生成口播引用。
  const backgroundBatch = createBatchProduction(db, 'p', '背景说话', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_客厅背景.mp4', { onCamera: 'no', reason: '人物背对镜头，旁边有人说话', folders: ['atmosphere_ending'] });
  const background = await add(backgroundBatch, 'IMG_客厅背景');
  let backgroundNotes = readFormulaMaterialNotes(db, 'p', backgroundBatch);
  backgroundNotes = await organizeFormulaMaterialNotes(db, 'p', backgroundBatch, {
    expectedRevision: backgroundNotes.revision,
  }, vision);
  const backgroundNote = backgroundNotes.items[0];
  assert.equal(backgroundNote.voiceType, 'no');
  assert.equal(backgroundNote.voiceTypeSource, 'vision_audio');
  assert.equal(backgroundNote.speech?.status, 'transcribed');
  assert.equal(backgroundNote.speech?.text, '今天很好');
  assert.equal(viewItem(backgroundBatch, background.assetId).speechReference, null,
    '背景或旁人讲话不能自动成为对镜口播引用');
  assert.deepEqual(backgroundNote.folders, ['atmosphere_ending']);

  // 8. 有讲话画面但无音轨：不调用原声服务，仍保留画面用途。
  const silentBatch = createBatchProduction(db, 'p', '无声口型', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_无声口型.mp4', { onCamera: 'yes', reason: '人物明显对镜头说话', folders: ['promo_ending'] });
  const silent = await add(silentBatch, 'IMG_无声口型', false);
  beforeAsr = asrCalls;
  let silentNotes = readFormulaMaterialNotes(db, 'p', silentBatch);
  silentNotes = await organizeFormulaMaterialNotes(db, 'p', silentBatch, {
    expectedRevision: silentNotes.revision,
  }, vision);
  assert.equal(asrCalls, beforeAsr, '没有音轨时不调用原声服务');
  assert.equal(silentNotes.items[0].voiceType, 'yes');
  assert.equal(silentNotes.items[0].speech?.status, 'no_audio_stream');
  assert.equal(silentNotes.items[0].speech?.hasAudio, false);
  assert.deepEqual(silentNotes.items[0].folders, ['promo_ending']);
  assert.equal(viewItem(silentBatch, silent.assetId).speechReference, null);

  // 9. 有音轨但没有人声：画面结论仍在，引用为空。
  const noSpeechBatch = createBatchProduction(db, 'p', '无人声', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_无人声.mp4', { onCamera: 'yes', reason: '人物对镜头说话', folders: ['speech_opening'] });
  const noSpeech = await add(noSpeechBatch, 'IMG_无人声');
  asrMode = 'no_speech';
  let noSpeechNotes = readFormulaMaterialNotes(db, 'p', noSpeechBatch);
  noSpeechNotes = await organizeFormulaMaterialNotes(db, 'p', noSpeechBatch, {
    expectedRevision: noSpeechNotes.revision,
  }, vision);
  assert.equal(noSpeechNotes.items[0].speech?.status, 'no_speech');
  assert.equal(noSpeechNotes.items[0].voiceType, 'yes');
  assert.equal(viewItem(noSpeechBatch, noSpeech.assetId).speechReference, null);
  asrMode = 'ok';

  // 10. 识别失败：画面、用途和引用缺口分开记录，其他素材的画面分析继续。
  const failureBatch = createBatchProduction(db, 'p', '识别失败', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_识别失败甲.mp4', { onCamera: 'yes', reason: '甲对镜头说话', folders: ['speech_opening'] });
  visionBehaviors.set('G2_产品空镜.mp4', { onCamera: 'no', reason: '乙是产品空镜', folders: ['promo_ending'] });
  const failA = await add(failureBatch, 'IMG_识别失败甲');
  const failB = await add(failureBatch, 'G2_产品空镜');
  asrMode = 'fail';
  let failureNotes = readFormulaMaterialNotes(db, 'p', failureBatch);
  failureNotes = await organizeFormulaMaterialNotes(db, 'p', failureBatch, {
    expectedRevision: failureNotes.revision,
  }, vision);
  assert.equal(failureNotes.run?.state, 'failed');
  assert.equal(failureNotes.run?.progress.video.done, 2, '原声失败不阻断两条画面分析');
  assert.equal(failureNotes.run?.progress.speech.failed, 2,
    'non-voice materials also check for off-camera filming commands');
  assert(failureNotes.items.every(item => item.analysis));
  assert.deepEqual(failureNotes.items.find(item => item.source.assetId === failA.assetId)?.folders, ['speech_opening']);
  assert.deepEqual(failureNotes.items.find(item => item.source.assetId === failB.assetId)?.folders, ['promo_ending']);
  assert.equal(references(failureBatch).size, 0);
  assert.match(failureNotes.run!.errors.find(error => error.stage === 'speech')?.message ?? '', /原声识别失败/);
  asrMode = 'ok';

  // 11. 未配置服务：明确记录缺口，画面与归类照常完成。
  const unconfiguredBatch = createBatchProduction(db, 'p', '未配置原声', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_未配置.mp4', { onCamera: 'yes', reason: '对镜说话', folders: ['speech_opening'] });
  const unconfigured = await add(unconfiguredBatch, 'IMG_未配置');
  delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  beforeAsr = asrCalls;
  let unconfiguredNotes = readFormulaMaterialNotes(db, 'p', unconfiguredBatch);
  unconfiguredNotes = await organizeFormulaMaterialNotes(db, 'p', unconfiguredBatch, {
    expectedRevision: unconfiguredNotes.revision,
  }, vision);
  assert.equal(asrCalls, beforeAsr, '未配置不发起原声请求');
  assert.equal(unconfiguredNotes.run?.state, 'completed');
  assert.equal(unconfiguredNotes.run?.progress.speech.unconfigured, 1);
  assert.equal(unconfiguredNotes.items[0].speech?.status, 'unconfigured');
  assert.equal(unconfiguredNotes.items[0].analysis !== null, true);
  assert.deepEqual(unconfiguredNotes.items[0].folders, ['speech_opening']);
  assert.equal(viewItem(unconfiguredBatch, unconfigured.assetId).speechReference, null);
  process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-key';

  // 12. 停止：已完成的画面保留，迟到的原声不写缓存/引用；重试只补未完成原声。
  const stopBatch = createBatchProduction(db, 'p', '停止重试原声', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_停止口播.mp4', { onCamera: 'yes', reason: '对镜说话', folders: ['speech_opening'] });
  const stopped = await add(stopBatch, 'IMG_停止口播');
  let stopNotes = readFormulaMaterialNotes(db, 'p', stopBatch);
  asrHold = held();
  const stopRun = organizeFormulaMaterialNotes(db, 'p', stopBatch, {
    expectedRevision: stopNotes.revision,
  }, vision);
  await asrHold.entered;
  assert(visionCalls.includes('IMG_停止口播.mp4'));
  stopNotes = readFormulaMaterialNotes(db, 'p', stopBatch);
  cancelFormulaMaterialAnalysis(db, 'p', stopBatch, {
    expectedRevision: stopNotes.revision, runId: stopNotes.run!.id,
  });
  asrHold.release();
  stopNotes = await stopRun;
  asrHold = null;
  assert.equal(stopNotes.run?.state, 'cancelled');
  assert(stopNotes.items[0].analysis, '停止后已完成的画面观察保留');
  assert.equal(references(stopBatch).size, 0, '迟到原声不写引用');
  assert.equal(readFormulaSourceSpeechCache(db, 'p', stopNotes.items[0].source.contentFingerprint, identityJson), null,
    '迟到原声不写缓存');
  beforeAsr = asrCalls;
  stopNotes = await organizeFormulaMaterialNotes(db, 'p', stopBatch, {
    expectedRevision: stopNotes.revision,
  }, null);
  assert.equal(asrCalls, beforeAsr + 1, '重试只补未完成原声');
  assert.equal(stopNotes.run?.state, 'completed');
  assert(references(stopBatch).get(stopped.assetId));

  // 13. 分析中人工改用途：用途立即生效，同一轮已完成原声和引用仍落库。
  const manualFolderBatch = createBatchProduction(db, 'p', '人工用途与原声独立', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_人工用途.mp4', { onCamera: 'yes', reason: '对镜说话', folders: ['speech_opening'] });
  const manualFolder = await add(manualFolderBatch, 'IMG_人工用途');
  let manualNotes = readFormulaMaterialNotes(db, 'p', manualFolderBatch);
  asrHold = held();
  const manualRun = organizeFormulaMaterialNotes(db, 'p', manualFolderBatch, {
    expectedRevision: manualNotes.revision,
  }, vision);
  await asrHold.entered;
  manualNotes = readFormulaMaterialNotes(db, 'p', manualFolderBatch);
  saveFormulaMaterialFolders(db, 'p', manualFolderBatch, {
    assetId: manualFolder.assetId,
    folders: ['pain_opening'],
    expectedRevision: manualNotes.items[0].foldersRevision,
  });
  asrHold.release();
  manualNotes = await manualRun;
  asrHold = null;
  assert.deepEqual(manualNotes.items[0].folders, ['pain_opening'], '人工用途保留');
  assert(manualNotes.items[0].speech?.status === 'transcribed', '改用途不阻止原声完成');
  assert(references(manualFolderBatch).get(manualFolder.assetId), '改用途不阻止统一引用落库');

  // 14. 人工类型仍高于迟到结果；实际原声缓存保留，但不冒充口播引用。
  const manualTypeBatch = createBatchProduction(db, 'p', '人工类型优先', undefined, { planningMode: 'formula' });
  visionBehaviors.set('IMG_人工类型.mp4', { onCamera: 'yes', reason: 'AI 看到对镜说话', folders: ['speech_opening'] });
  const manualType = await add(manualTypeBatch, 'IMG_人工类型');
  let manualTypeNotes = readFormulaMaterialNotes(db, 'p', manualTypeBatch);
  await saveFormulaMaterialDetails(db, 'p', manualTypeBatch, {
    assetId: manualType.assetId,
    voiceOver: { expectedRevision: 0, value: false },
  });
  manualTypeNotes = readFormulaMaterialNotes(db, 'p', manualTypeBatch);
  beforeAsr = asrCalls;
  manualTypeNotes = await organizeFormulaMaterialNotes(db, 'p', manualTypeBatch, {
    expectedRevision: manualTypeNotes.revision,
  }, vision);
  assert.equal(asrCalls, beforeAsr + 1,
    'non-voice material still runs the sound check for off-camera filming commands');
  assert.equal(manualTypeNotes.items[0].voiceType, 'no');
  assert.equal(manualTypeNotes.items[0].voiceTypeSource, 'manual');
  assert.equal(manualTypeNotes.items[0].speech, null);
  assert.equal(viewItem(manualTypeBatch, manualType.assetId).speechReference, null);
  assert(manualTypeNotes.items[0].analysis, '人工类型不阻断画面分析');

  // 15. 旧非 VO 编号已明确画面类型：画面看不清时也不因分类额外转写。
  const legacyNoBatch = createBatchProduction(db, 'p', '旧非口播不强制转写', undefined, { planningMode: 'formula' });
  visionBehaviors.set('G1_明确画面.mp4', { onCamera: 'unknown', reason: '画面没有足够证据确认口型', folders: ['promo_ending'] });
  const legacyNo = await add(legacyNoBatch, 'G1_明确画面');
  let legacyNoNotes = readFormulaMaterialNotes(db, 'p', legacyNoBatch);
  assert.equal(legacyNoNotes.items[0].voiceType, 'no');
  beforeAsr = asrCalls;
  legacyNoNotes = await organizeFormulaMaterialNotes(db, 'p', legacyNoBatch, {
    expectedRevision: legacyNoNotes.revision,
  }, vision);
  assert.equal(asrCalls, beforeAsr + 1,
    'legacy non-voice material also checks sound for off-camera filming commands');
  assert.equal(legacyNoNotes.items[0].voiceType, 'no');
  assert.equal(legacyNoNotes.items[0].voiceTypeSource, 'legacy_code');
  assert(legacyNoNotes.items[0].analysis, '非口播仍补用途所需的画面观察');
  assert.equal(viewItem(legacyNoBatch, legacyNo.assetId).speechReference, null);

  // 16. 重启后用真实数据库回读类型、原声、来源和版本。
  const collectionId = getFormulaCollection(db, 'p', mainBatch)!.id;
  const voiceObservations = readFormulaMaterialVoiceObservations(db, collectionId, [raw.assetId]);
  assert.equal(voiceObservations.get(raw.assetId)?.status, 'yes');
  db.close();
  db = new Database(path.join(root, 'live-mixcut.db'));
  db.pragma('foreign_keys=ON');
  rawItem = viewItem(mainBatch, raw.assetId);
  assert.equal(rawItem.voiceType, 'yes');
  assert.equal(rawItem.plannedLine, '这条真舒服');
  assert.equal(rawItem.speechReference?.source, 'planned_line');
  assert.equal(rawItem.speechReference?.actualText, '今天很好');
  assert.equal(rawItem.speechReference?.revision, 4);
  assert.equal(viewItem(backgroundBatch, background.assetId).speechReference, null);
  const restartedBackground = readFormulaMaterialNotes(db, 'p', backgroundBatch).items
    .find(item => item.source.assetId === background.assetId)!;
  assert.equal(restartedBackground.speech?.text, '今天很好');
  assert.deepEqual(fixtureErrors, [], '本地 ASR HTTP 替身契约成立');
  console.log('原始口播与原声引用：M 编号、旧 VO、背景说话、无音轨、无人声、失败/未配置、缓存、停止重试、人工用途与重启回读通过');
} finally {
  if (asrHold) asrHold.release();
  await new Promise<void>(resolve => fixture.close(() => resolve()));
  if (db?.open) db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
