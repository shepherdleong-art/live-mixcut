import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 票 11：统一资料贯通选片与成片。
 *
 * 真实 SQLite、真实视频/音频、真实 FFmpeg，外部识别/AI/配音可控替身。
 * 重点断言生成冻结后的资料身份、人工范围、计划台词与实际原声、平台和结构版本，
 * 以及冻结后再改资料只影响新请求。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-generation-material-snapshot-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const originalFetch = globalThis.fetch;
const db = new Database(path.join(root, 'test.db'));

const ANALYSIS_PROVIDER = { id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1' };

try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { saveFormulaAssetRanges, readFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { saveFormulaMaterialSpeechEvidence } = await import('../lib/live-mixcut/formula/material-speech-reference.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { formulaGenerationMaterialSnapshot, plannedLineForGeneration } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { beginFormulaInputRevision } = await import('../lib/live-mixcut/formula/input-revision.ts');
  const { readFormulaInputEditing } = await import('../lib/live-mixcut/formula/input-editing.ts');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { readFormulaSelection } = await import('../lib/live-mixcut/formula/selection-store.ts');
  const { readFormulaJudgmentStage, readFormulaVoiceStage, readFormulaVoiceResult, readFormulaVoiceNarrationResult } =
    await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { readFormulaScheduleResult } = await import('../lib/live-mixcut/formula/schedule.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');

  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','生成资料快照');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  let colorSeed = 0x203040;
  async function video(name: string, seconds = 2, withAudio = false): Promise<string> {
    colorSeed = (colorSeed + 0x171717) & 0xffffff;
    const file = path.join(root, `${name}.mp4`);
    await runFfmpeg(withAudio
      ? ['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=96x128:r=25:d=${seconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=660:duration=${seconds}`, '-c:a', 'aac', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
      : ['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=96x128:r=25:d=${seconds}`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  function analyse(contentFingerprint: string, description: string, action?: {
    startUs: number; doneUs: number | null; endUs: number; seen: boolean;
  }) {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint,
      analysis: {
        method, durationUs: 2_000_000, summary: description, sellingPoints: [], semanticTags: [],
        qualityIssues: [], coverFrameTimesUs: [300_000],
        usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
        scenes: [{ startUs: 0, endUs: 2_000_000, description, labels: [], qualityScore: 0.9 }],
        ...(action ? { action: { ...action, description, kind: 'continuous' as const, prepUs: null,
          reason: '动作完成打点', stepUs: 0 } } : {}),
      },
      provider: ANALYSIS_PROVIDER,
    });
  }

  async function setRange(assetId: string, inUs: number, outUs: number) {
    const current = readFormulaAssetRanges(db, 'p', currentBatchId);
    const item = current.items.find(candidate => candidate.assetId === assetId)!;
    return saveFormulaAssetRanges(db, 'p', currentBatchId, {
      assetId, contentFingerprint: item.contentFingerprint, expectedInputRevision: current.inputRevision,
      expectedRangeRevision: item.saved?.revision ?? 0, confirmed: true, ranges: [{ inUs, outUs }],
    });
  }

  async function importScript(batchId: string, rows: unknown[][]) {
    const notes = readFormulaMaterialNotes(db, 'p', batchId);
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('脚本').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      ...rows,
    ]);
    const imported = await createFormulaImportSession(db, 'p', batchId, {
      kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      expectedRevision: notes.revision,
      scriptMetadata: { origin: 'manuscript', requiresLineMatching: true },
    });
    confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: notes.revision, excludedKeys: [] });
    return imported;
  }

  async function saveSettings(batchId: string, scriptsSessionId: string, mode: 'mixed' | 'narration', keys: string[]) {
    const production = defaultFormulaProductionSettings();
    production.audio = { mode, tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
    production.packaging = { mode: 'none', templateIds: [] };
    return saveFormulaSettings(db, 'p', batchId, {
      expectedInputRevision: readFormulaMaterialView(db, 'p', batchId).revision,
      expectedSettingsRevision: readFormulaSettings(db, 'p', batchId).saved?.revision ?? 0, scriptsSessionId,
      settings: { selections: keys.map(key => ({ key, copies: 1 })), bgm: { mode: 'none', trackIds: [] }, production },
    });
  }

  const voiceWav = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1',
    '-c:a', 'pcm_s16le', '-y', voiceWav]);
  let ttsCalls = 0;
  let modelCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      ttsCalls += 1;
      return Response.json({ output: { audio: { data: fs.readFileSync(voiceWav).toString('base64') } } });
    }
    if (init?.body instanceof FormData && init.body.has('prompt')) {
      const prompt = String(init.body.get('prompt'));
      return Response.json({ words: [{ word: prompt.replace(/[。！？，]/g, ''), start: 0.1, end: 0.9 }] });
    }
    throw new Error(`unexpected external request: ${String(url)}`);
  };
  const model = {
    id: 'fixture-model', name: '可控判断', model: 'fixture-judgment/1',
    async complete(input: { userPrompt: string }) {
      modelCalls += 1;
      const payload = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number }> };
        materials: Array<{ assetId: string }>;
      };
      return { similar: [], bestVo: null,
        related: payload.script.lines.map(line => ({ lineIndex: line.lineIndex,
          assetIds: payload.materials.map(item => item.assetId) })) };
    },
  };
  const executor = createFormulaStageExecutor(async () => model);
  // 新规矩：一次生成先逐句配镜。这里注入假模型，按句首选 M1/P1/P3（P2 没有素材），
  // 首选编号在这个平台的素材里不可用时回落，模拟真实配镜的候选范围。
  const lineMatchModel = {
    id: 'fixture-line-match', name: '测试逐句配镜', model: 'fixture-line-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number }> };
        materials: Array<{ code: string }>;
      };
      const available = new Set(body.materials.map(item => item.code));
      const preferred = body.script.lines.length >= 3 ? ['M1', 'P1', 'P3'] : ['M1', 'P1'];
      const fallback = [...available][0] ?? null;
      return { lines: body.script.lines.map(line => {
        const wanted = preferred[line.lineIndex];
        const code = wanted && available.has(wanted) ? wanted : fallback;
        return { lineIndex: line.lineIndex, candidates: code ? [{ code, score: 9 }] : [] };
      }) };
    },
  };

  // ---- 原声＋配音：M1 明确类型、计划台词／实际原声、同号轮换、缺号替代和人工范围 ----
  const mixedBatch = createBatchProduction(db, 'p', '统一资料生成', undefined, { planningMode: 'formula' });
  let currentBatchId = mixedBatch;
  const m1Asset = await video('IMG_20261113_140000', 2, true);
  const m1Binding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: m1Asset, sourcePath: '手机/IMG_20261113_140000.mp4', assignDefaultCode: true,
  });
  assert.equal(m1Binding.logicalCode, 'M1');
  registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: m1Asset, sourcePath: '备份/M1_通用口播_口播-真人_抖音_单人出镜_“坐得稳。”.mp4',
  });
  const p1a = await video('P1-a');
  const p1b = await video('P1-b');
  const p3 = await video('P3');
  const p4 = await video('P4');
  const p1aBinding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: p1a, sourcePath: '素材/P1_产品展示_整体外观_抖音_无人出镜_A.mp4',
  });
  const p1bBinding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: p1b, sourcePath: '素材/P1_产品展示_整体外观_抖音_无人出镜_B.mp4',
  });
  const p3Binding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: p3, sourcePath: '素材/P3_产品卖点展示_细节-扶手_抖音_无人出镜.mp4',
  });
  // 同一素材的第二个来源只标小红书；脚本平台为抖音时，后续阶段不能拿
  // 素材卡片的平台并集或先遇到的来源错误沿用小红书限制。
  registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: p3, sourcePath: '备份/P3_产品卖点展示_细节-扶手_小红书_无人出镜.mp4',
  });
  const p4Binding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: p4, sourcePath: '素材/P4_产品卖点展示_细节-坐感_小红书_无人出镜.mp4',
  });
  analyse(m1Binding.contentFingerprint, '人物对镜头说坐感');
  analyse(p1aBinding.contentFingerprint, '产品正面', { startUs: 500_000, doneUs: 900_000, endUs: 1_300_000, seen: true });
  // 同号两份文件都要有动作打点：选片会按稳定编号在两者间轮换，
  // 缺少动作会让最后一句的取段变成长满有效片段，掩盖结尾镜头测试。
  analyse(p1bBinding.contentFingerprint, '产品正面另一份', { startUs: 500_000, doneUs: 900_000, endUs: 1_300_000, seen: true });
  analyse(p3Binding.contentFingerprint, '扶手细节', { startUs: 400_000, doneUs: 1_000_000, endUs: 1_500_000, seen: true });
  analyse(p4Binding.contentFingerprint, '坐感细节');

  // 公式外的结尾氛围素材：冻结后改用途，验证旧请求仍读冻结用途、新请求才读新用途。
  const endingAsset = await video('E1-ending');
  const endingBinding = registerFormulaAssetBinding(db, 'p', mixedBatch, {
    assetId: endingAsset, sourcePath: '素材/E1_产品展示_氛围_抖音_无人出镜.mp4',
  });
  analyse(endingBinding.contentFingerprint, '结尾氛围');
  await setRange(endingAsset, 100_000, 1_900_000);
  saveFormulaMaterialFolders(db, 'p', mixedBatch, {
    assetId: endingAsset, folders: ['atmosphere_ending'], expectedRevision: 0,
  });

  let m1View = readFormulaMaterialView(db, 'p', mixedBatch).items.find(item => item.assetId === m1Asset)!;
  await saveFormulaMaterialDetails(db, 'p', mixedBatch, {
    assetId: m1Asset,
    voiceOver: { expectedRevision: m1View.detailsRevision, value: true },
    platforms: { expectedRevision: m1View.detailsRevision, value: ['抖音'] },
  });
  const speechService = captureFormulaSpeechService();
  saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: m1Binding.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: {
      algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: m1Asset,
      contentFingerprint: m1Binding.contentFingerprint, status: 'transcribed', sourceId: m1Asset,
      mediaDurationUs: 2_000_000, reviewStatus: 'pending', text: '三二一开始。坐得稳。OK',
      words: [
        { text: '三二一开始', startUs: 0, endUs: 200_000 },
        { text: '坐得稳', startUs: 250_000, endUs: 1_500_000 },
        { text: 'OK', startUs: 1_800_000, endUs: 1_900_000 },
      ],
      audioStreamIndex: 0, transcriptionIdentity: speechService.identity,
    },
  });
  const m1Note = readFormulaMaterialNotes(db, 'p', mixedBatch).items.find(item => item.source.assetId === m1Asset)!;
  saveFormulaMaterialSpeechEvidence(db, {
    collectionId: getFormulaCollection(db, 'p', mixedBatch)!.id,
    assetId: m1Asset, contentFingerprint: m1Binding.contentFingerprint,
    voice: { status: 'yes', source: 'vision_audio', reason: '人工确认口播且真实音轨可识别',
      hasAudio: true, analysisId: m1Note.analysis?.id ?? null },
    reference: {
      source: 'planned_line', text: '坐得稳。', plannedLine: '坐得稳。', actualText: '坐得稳',
      inUs: 200_000, outUs: 1_680_000, mediaDurationUs: 2_000_000, voiceStatus: 'yes',
      speechCacheId: null, serviceIdentityJson: JSON.stringify(speechService.identity),
    },
  });
  // 人工区间必须覆盖实际原声；切掉半个词的区间由排时间检查明确拒绝。
  await setRange(m1Asset, 200_000, 1_680_000);
  await setRange(p1a, 100_000, 1_900_000);
  await setRange(p1b, 100_000, 1_900_000);
  await setRange(p3, 100_000, 1_900_000);

  const script = await importScript(mixedBatch, [[12, '抖音', 4, 9, 'M1 P2 P1 P3', '坐得稳。\n轻松擦洗。\n很结实。']]);
  const settings = await saveSettings(mixedBatch, script.id, 'mixed', ['1:2']);
  const request1 = await createFormulaGenerationRequest(db, 'p', mixedBatch, {
    requestKey: 'snapshot-old', settingsId: settings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', mixedBatch).revision, rulesVersion: 'formula-generation/2',
    matchModel: lineMatchModel,
  });
  const snapshot1 = formulaGenerationMaterialSnapshot(request1);
  assert(snapshot1);
  assert.equal(snapshot1.structureVersion, 'formula-generation-material-snapshot/2');
  assert.equal(snapshot1.boundaries?.structureVersion, 'formula-generation-boundary-freeze/1');
  assert.equal(snapshot1.revision, request1.input.inputRevision);
  assert.equal(snapshot1.frozenAt, request1.input.materialSnapshot!.frozenAt);
  const frozenM1 = snapshot1.view.items.find(item => item.assetId === m1Asset)!;
  assert.equal(frozenM1.voiceOver, true);
  assert.equal(frozenM1.plannedLine, '坐得稳。');
  assert.equal(frozenM1.speechReference?.actualText, '坐得稳');
  assert.equal(frozenM1.range?.ranges[0]?.inUs, 200_000);
  assert.equal(frozenM1.range?.ranges[0]?.outUs, 1_680_000);
  assert.equal(plannedLineForGeneration(request1, m1Asset), '坐得稳。');
  assert.equal(snapshot1.sourceSpeech.find(item => item.contentFingerprint === m1Binding.contentFingerprint)?.status, 'transcribed');
  assert.deepEqual(snapshot1.view.items.find(item => item.assetId === endingAsset)?.folders, ['atmosphere_ending'],
    '生成快照冻结当时用途');
  const frozenBeforeEdits = JSON.stringify(snapshot1);

  // 冻结后再改资料：先显式打开下一份输入，再改说明、范围、平台、类型和文件夹。
  const editing = readFormulaInputEditing(db, 'p', mixedBatch);
  assert.equal(editing.canRevise, true);
  beginFormulaInputRevision(db, 'p', mixedBatch, {
    expectedBatchVersionId: editing.batchVersionId!, expectedInputRevision: readFormulaMaterialView(db, 'p', mixedBatch).revision,
  });
  m1View = readFormulaMaterialView(db, 'p', mixedBatch).items.find(item => item.assetId === m1Asset)!;
  await saveFormulaMaterialDetails(db, 'p', mixedBatch, {
    assetId: m1Asset,
    profile: { bindingId: m1View.descriptionBindingId!, expectedProfileId: m1View.descriptionProfileId,
      description: '新草稿里的口播说明' },
    voiceOver: { expectedRevision: m1View.detailsRevision, value: false },
    platforms: { expectedRevision: m1View.detailsRevision, value: ['小红书'] },
  });
  await setRange(m1Asset, 200_000, 1_800_000);
  saveFormulaMaterialFolders(db, 'p', mixedBatch, {
    assetId: endingAsset, folders: ['hook_opening'], expectedRevision: 1,
  });
  const afterEdit = readFormulaMaterialView(db, 'p', mixedBatch).items.find(item => item.assetId === m1Asset)!;
  const afterEndingEdit = readFormulaMaterialView(db, 'p', mixedBatch).items.find(item => item.assetId === endingAsset)!;
  assert.deepEqual(afterEndingEdit.folders, ['hook_opening'], '新资料改成开头用途');
  assert.equal(afterEdit.voiceOver, false);
  assert.deepEqual(afterEdit.platforms, ['小红书']);
  assert.equal(afterEdit.range?.ranges[0]?.outUs, 1_800_000);

  await runPendingOnce({ db, workerId: 'snapshot-old-run', concurrency: 1, executors: [executor], log: () => {} });
  const oldSelectStage = (db.prepare("SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
    .get(request1.outputs[0].planId) as { id: string }).id;
  const oldSelection = readFormulaSelection(db, 'p', mixedBatch, request1.outputs[0].planId)!;
  assert.equal(oldSelection.slots.find(slot => slot.logicalCode === 'M1')?.assetId, m1Asset,
    '旧请求仍按冻结前的 M1 口播类型选片');
  const p1Candidates = [p1a, p1b].sort((left, right) => left.localeCompare(right));
  assert.equal(oldSelection.slots.find(slot => slot.logicalCode === 'P1')?.assetId, p1Candidates[0],
    '同号多个文件仍按旧公式轮换顺序选第一份');
  assert.equal(oldSelection.slots.length, 3, '新规矩按句出槽位，不再沿用导入公式的四段');
  assert.equal(oldSelection.slots.some(slot => slot.logicalCode === 'P2'), false, '模型不得编出没有素材的编号');
  const oldVoice = readFormulaVoiceResult(db, oldSelectStage)!;
  assert.equal(oldVoice.plan.lines[0].fate?.type, 'source');
  const sourceFate = oldVoice.plan.lines[0].fate;
  if (sourceFate?.type !== 'source') throw new Error('planned source line was not bound');
  assert.equal(sourceFate.basis, 'planned');
  assert.equal(oldVoice.plan.items.some(item => item.kind === 'shot' && item.substitution), false,
    '每句都配到合格画面时不产生替代镜头');
  const oldJudgment = readFormulaJudgmentStage(db, (db.prepare(`SELECT id FROM live_mixcut_formula_judgment_stages
    WHERE selectionStageId=?`).get(oldSelectStage) as { id: string }).id);
  assert.equal(oldJudgment.input.judgment.materials.some(item => item.logicalCode === 'P4'), false,
    '平台不符的素材不进入判断池');
  assert.equal(oldJudgment.input.judgment.materials.find(item => item.logicalCode === 'P3')?.fileName
    .includes('_抖音_'), true, '同一素材多来源时，判断池按脚本平台选中可用来源');
  const oldVoiceStage = readFormulaVoiceStage(db, (db.prepare(`SELECT id FROM live_mixcut_formula_voice_stages
    WHERE selectionStageId=?`).get(oldSelectStage) as { id: string }).id);
  assert.equal(oldVoiceStage.input.materials.some(item => item.logicalCode === 'P4'), false,
    '平台不符的素材不进入补镜和替代池');
  const p3Materials = oldVoiceStage.input.materials.filter(item => item.logicalCode === 'P3');
  assert.equal(p3Materials.length, 1);
  assert.deepEqual(p3Materials[0].platforms, ['抖音'], '定声音和排时间使用被选中来源的平台限制');
  assert.equal(p3Materials[0].files[0]?.fileName.includes('_抖音_'), true);
  assert.deepEqual(oldVoiceStage.input.script.codes, ['M1', 'P1', 'P3'], '定声音用逐句匹配后的编号公式');
  const frozenEndingMaterial = oldVoiceStage.input.materials.find(item => item.logicalCode === endingBinding.logicalCode);
  assert.deepEqual(frozenEndingMaterial?.folders, ['atmosphere_ending'], '排时间材料读取冻结快照里的用途');
  const oldSchedule = readFormulaScheduleResult(db, oldSelectStage)!;
  if (!oldSchedule) {
    throw new Error(JSON.stringify(db.prepare(`SELECT t.id,t.workType,t.status,t.targetId,a.errorCode,a.errorMessage
      FROM live_mixcut_tasks t LEFT JOIN live_mixcut_task_attempts a ON a.taskId=t.id WHERE t.batchId=?`).all(mixedBatch)));
  }
  const oldVoClip = oldSchedule.timeline.clips.find(clip => clip.kind === 'vo')!;
  assert.deepEqual([oldVoClip.sourceInUs, oldVoClip.sourceOutUs], [200_000, 1_680_000],
    '人工有效片段和实际原声共同限定旧请求的取段');
  const oldSound = oldSchedule.timeline.sounds.find(sound => sound.kind === 'source')!;
  assert.equal(oldSound.text, '坐得稳', '实际播放和字幕使用清洗后的实际原声');
  assert(oldSchedule.timeline.words.some(word => word.text === '坐得稳'));
  const oldEndingClips = oldSchedule.timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.equal(oldEndingClips.length, 0, '逐句都配到画面时不再补公式外的结尾镜头');
  assert.equal(oldVoice.plan.lines[0].fate?.logicalCode, 'M1', '冻结前 M1 明确类型不被前缀误判');
  assert.equal(JSON.stringify(formulaGenerationMaterialSnapshot(readFormulaGenerationRequest(db, 'p', mixedBatch, request1.id))),
    frozenBeforeEdits, '旧请求快照不被冻结后的资料修改覆盖');

  // 新请求读取新资料；平台排除 M1，类型变更后全部文案改由配音承担。
  const request2 = await createFormulaGenerationRequest(db, 'p', mixedBatch, {
    requestKey: 'snapshot-new', settingsId: settings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', mixedBatch).revision, rulesVersion: 'formula-generation/2',
    matchModel: lineMatchModel,
  });
  const snapshot2 = formulaGenerationMaterialSnapshot(request2)!;
  const newM1 = snapshot2.view.items.find(item => item.assetId === m1Asset)!;
  assert.equal(newM1.voiceOver, false);
  assert.deepEqual(newM1.platforms, ['小红书']);
  assert.equal(newM1.description, '新草稿里的口播说明');
  assert.equal(newM1.range?.ranges[0]?.outUs, 1_800_000);
  assert.deepEqual(snapshot2.view.items.find(item => item.assetId === endingAsset)?.folders, ['hook_opening'],
    '新请求读取修改后的用途');
  await runPendingOnce({ db, workerId: 'snapshot-new-run', concurrency: 1, executors: [executor], log: () => {} });
  const newSelectStage = (db.prepare("SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
    .get(request2.outputs[0].planId) as { id: string }).id;
  const newVoice = readFormulaVoiceResult(db, newSelectStage)!;
  assert.equal(newVoice.plan.lines[0].fate, null, '新平台和新类型使 M1 不再承担原声');
  assert.equal(newVoice.mode, 'mixed');
  const newSchedule = readFormulaScheduleResult(db, newSelectStage)!;
  assert.equal(newSchedule.timeline.sounds.some(sound => sound.kind === 'source'), false,
    '新请求没有把已改平台的口播强行塞回画面');
  assert.equal(newSchedule.timeline.clips.some(clip => clip.kind === 'filler' && clip.fillerCause === 'ending'
    && clip.assetId === endingAsset), false, '改成开头用途后，新排时间不再把它当结尾偏好');
  // 脚本三行都不再由 M1 承担原声，三行都要配音。
  assert.equal(readFormulaVoiceNarrationResult(db, newSelectStage)?.items.length, 3);

  // ---- 统一配音：口播画面仍可当画面，不伪造实际原声引用；原声＋配音缺识别时明确拦住 ----
  const narrationBatch = createBatchProduction(db, 'p', '统一配音画面', undefined, { planningMode: 'formula' });
  currentBatchId = narrationBatch;
  const silentVoice = await video('IMG_20261113_150000', 2, false);
  const silentBinding = registerFormulaAssetBinding(db, 'p', narrationBatch, {
    assetId: silentVoice, sourcePath: '手机/IMG_20261113_150000.mp4', assignDefaultCode: true,
  });
  const still = await video('P1-still');
  const stillBinding = registerFormulaAssetBinding(db, 'p', narrationBatch, {
    assetId: still, sourcePath: '素材/P1_产品展示_整体外观_抖音_无人出镜.mp4',
  });
  analyse(silentBinding.contentFingerprint, '口播画面没有音轨');
  analyse(stillBinding.contentFingerprint, '产品展示');
  const silentView = readFormulaMaterialView(db, 'p', narrationBatch).items.find(item => item.assetId === silentVoice)!;
  await saveFormulaMaterialDetails(db, 'p', narrationBatch, {
    assetId: silentVoice, voiceOver: { expectedRevision: silentView.detailsRevision, value: true },
  });
  await setRange(silentVoice, 200_000, 1_500_000);
  // 2 秒样本不能首尾各去 1 秒；此用例明确人工保留片段，继续验证声音与冻结资料。
  await setRange(still, 200_000, 1_800_000);
  const narrationScript = await importScript(narrationBatch, [[3, '抖音', 2, 4, 'M1 P1', '口播画面。\n轻松擦洗。']]);
  const mixedAttempt = await saveSettings(narrationBatch, narrationScript.id, 'mixed', ['1:2']);
  await assert.rejects(() => createFormulaGenerationRequest(db, 'p', narrationBatch, {
    requestKey: 'missing-speech', settingsId: mixedAttempt.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', narrationBatch).revision, rulesVersion: 'formula-generation/2',
  }), /有效原声区间|口播没有有效原声/, '原声＋配音缺必要识别时明确提示');
  const narrationSettings = await saveSettings(narrationBatch, narrationScript.id, 'narration', ['1:2']);
  const narrationRequest = await createFormulaGenerationRequest(db, 'p', narrationBatch, {
    requestKey: 'narration-picture', settingsId: narrationSettings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', narrationBatch).revision, rulesVersion: 'formula-generation/2',
    matchModel: lineMatchModel,
  });
  const narrationSnapshot = formulaGenerationMaterialSnapshot(narrationRequest)!;
  assert.equal(narrationSnapshot.view.items.find(item => item.assetId === silentVoice)?.speechReference, null,
    '没有可用原声时不制造引用');
  await runPendingOnce({ db, workerId: 'narration-run', concurrency: 1, executors: [executor], log: () => {} });
  const narrationSelect = (db.prepare("SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'")
    .get(narrationRequest.outputs[0].planId) as { id: string }).id;
  const narrationVoice = readFormulaVoiceResult(db, narrationSelect)!;
  assert.equal(narrationVoice.mode, 'narration');
  assert.equal(narrationVoice.plan.items.some(item => item.kind === 'shot' && item.logicalCode === 'M1'), true,
    '统一配音时明确标记的口播画面仍作画面使用');
  const narrationSchedule = readFormulaScheduleResult(db, narrationSelect)!;
  assert(narrationSchedule.timeline.clips.some(clip => clip.assetId === silentVoice && clip.kind === 'shot'));
  assert(narrationSchedule.timeline.sounds.every(sound => sound.kind === 'narration'),
    '统一配音不伪造原声播放');

  console.log(`generation material snapshot tests passed; tts=${ttsCalls}, model=${modelCalls}`);
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('formula-generation-material-snapshot-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
