import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 06：混合批次生成、统一平台与正文文本边界（隔离工作树）。
 *
 * 使用临时 SQLite、真实短视频与人工有效片段；逐句配镜模型由测试注入并记录收到的输入。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-generation-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'test.db'));
let fixtureSequence = 0;

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','脚本生成');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { previewFormulaScriptIntake } = await import('../lib/live-mixcut/formula/script-intake-preview.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batchId = createBatchProduction(db, 'p', '混合批次生成', undefined, { planningMode: 'formula' });

  async function addMaterial(targetBatchId: string, spec: { code: string; group: string;
    platform: '抖音' | '小红书'; description: string }) {
    fixtureSequence += 1;
    const source = path.join(root, `fixture-${fixtureSequence}.mp4`);
    const color = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'white', 'gray', 'teal', 'navy'][fixtureSequence - 1]!;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', source]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: source });
    const binding = registerFormulaAssetBinding(db, 'p', targetBatchId, {
      assetId,
      sourcePath: `素材/${spec.code}_展示_${spec.group}_${spec.platform}_无人出镜.mp4`,
    });
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      provider: { id: 'fixture', name: '测试画面模型', model: 'fixture-vision' },
      analysis: {
        method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 4_000_000,
        summary: spec.description, sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: 4_000_000, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: 4_000_000, description: spec.description, labels: [], qualityScore: 1 }],
      },
    });
    const collection = getFormulaCollection(db, 'p', targetBatchId)!;
    db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
      (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
      .run(randomUUID(), collection.id, assetId, binding.contentFingerprint, JSON.stringify({
        origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
        ranges: [{ id: randomUUID(), label: '测试有效片段', inUs: 0, outUs: 2_000_000, protected: null }],
      }), new Date().toISOString());
    return { assetId, binding };
  }

  await addMaterial(batchId, { code: 'D1', group: '材质-牛皮', platform: '抖音', description: '抖音专属皮面细节' });
  await addMaterial(batchId, { code: 'D2', group: '空间-客厅', platform: '抖音', description: '抖音专属客厅全景' });
  await addMaterial(batchId, { code: 'X1', group: '材质-牛皮', platform: '小红书', description: '小红书专属皮面细节' });

  const legacyBook = new ExcelJS.Workbook();
  legacyBook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [10, '抖音', 2, 8, '【D1】【D2】', '旧稿正文第一句\n旧稿正文第二句'],
  ]);
  const legacySession = await createFormulaImportSession(db, 'p', batchId, {
    kind: 'scripts', filename: '旧六列脚本.xlsx', bytes: Buffer.from(await legacyBook.xlsx.writeBuffer()),
    expectedRevision: getFormulaCollection(db, 'p', batchId)?.revision ?? 0,
  });
  confirmFormulaImportSession(db, 'p', batchId, legacySession.id, {
    expectedRevision: legacySession.baseRevision, excludedKeys: [],
  });

  const independentTitle = '独立标题T06';
  const independentBody = '正文首句T06\n正文第二句T06';
  const prefixedTitle = '标题前缀T06';
  const prefixedBody = '标题前缀T06，原句保留\n第二句正文';
  const intakeBook = new ExcelJS.Workbook();
  intakeBook.addWorksheet('脚本').addRows([
    ['标题', '文案', '钩子', '反馈', '生成口令'],
    [independentTitle, independentBody, '钩子独有标记T06', '反馈独有标记T06', '口令独有标记T06'],
    [prefixedTitle, prefixedBody, '钩子独有标记T06', '反馈独有标记T06', '口令独有标记T06'],
    ['未选标题T06', '未选正文T06\n不应参与配镜', '钩子独有标记T06', '反馈独有标记T06', '口令独有标记T06'],
  ]);
  const intake = await previewFormulaScriptIntake(Buffer.from(await intakeBook.xlsx.writeBuffer()));
  assert.equal(intake.status, 'ready');
  assert.equal(intake.samples.length, 3);
  const beforeAppend = getFormulaCollection(db, 'p', batchId)!;
  const appended = appendFormulaScripts(db, 'p', batchId, {
    requestId: 'append-t06-manuscripts',
    expectedRevision: beforeAppend.revision,
    scripts: intake.samples.map(sample => ({ title: sample.title, bodyText: sample.bodyText })),
  });
  assert.equal(appended.appendedCount, 3);
  const scripts = readFormulaSettings(db, 'p', batchId).scripts;
  const legacy = scripts.find(script => script.scriptNumber === '10')!;
  const independent = scripts.find(script => script.title === independentTitle)!;
  const prefixed = scripts.find(script => script.title === prefixedTitle)!;
  const unselected = scripts.find(script => script.title === '未选标题T06')!;
  assert(legacy && independent && prefixed && unselected);

  const current = readFormulaSettings(db, 'p', batchId);
  const saved = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: current.inputRevision,
    expectedSettingsRevision: 0,
    scriptsSessionId: appended.scriptsSessionId,
    settings: {
      selections: [
        { key: legacy.key, copies: 1 },
        { key: independent.key, copies: 1 },
        { key: prefixed.key, copies: 1 },
      ],
      platform: '小红书',
      bgm: { mode: 'none', trackIds: [] },
    },
  });
  assert.equal(saved.saved!.settings.platform, '小红书');

  const prompts: Array<Record<string, unknown>> = [];
  const matchModel = {
    id: 'fixture', name: '测试逐句配镜模型', model: 'fixture-line-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as {
        script: { scriptNumber: string; platform: string; lines: Array<{ lineIndex: number; text: string }> };
        materials: Array<{ code: string }>;
      };
      prompts.push(body as unknown as Record<string, unknown>);
      const codes = new Set(body.materials.map(material => material.code));
      if (body.script.scriptNumber === '10') throw new Error('旧公式稿不应进入逐句配镜');
      return { lines: body.script.lines.map(line => ({
        lineIndex: line.lineIndex,
        candidates: line.text === '正文第二句T06'
          ? [{ code: 'D1', score: 9 }]
          : [...codes].sort().map(code => ({ code, score: 8 })),
      })) };
    },
  };
  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'mixed-generation', settingsId: saved.saved!.id, expectedInputRevision: saved.inputRevision,
    rulesVersion: 'formula-generation/2', matchModel,
  });

  assert.equal(prompts.length, 2, '只对两篇勾选的新稿调用逐句配镜模型');
  assert.equal(request.outputs.length, 3, '旧稿与两篇新稿参与，未选稿不参与');
  assert.equal(request.outputs.some(output => output.scriptKey === unselected.key), false);
  const legacyOutput = request.outputs.find(output => output.scriptKey === legacy.key)!;
  const independentOutput = request.outputs.find(output => output.scriptKey === independent.key)!;
  const prefixedOutput = request.outputs.find(output => output.scriptKey === prefixed.key)!;
  assert.deepEqual(legacyOutput.slots.map(slot => slot.logicalCode), ['D1', 'D2'], '旧稿保留人工编号顺序');
  assert.deepEqual(independentOutput.slots.map(slot => slot.logicalCode), ['X1', ''],
    '新稿只用统一平台可用素材，错平台候选不冒充配镜结果');
  assert.deepEqual(prefixedOutput.slots.map(slot => slot.logicalCode), ['X1', 'X1']);

  for (const prompt of prompts) {
    const materials = (prompt.materials as Array<{ code: string }>).map(material => material.code);
    assert.deepEqual(materials, ['X1'], '统一平台过滤后的素材事实才交给配镜模型');
  }
  const independentPrompt = prompts.find(prompt =>
    (prompt.script as { lines: Array<{ text: string }> }).lines[0]!.text === '正文首句T06')!;
  const prefixedPrompt = prompts.find(prompt =>
    (prompt.script as { lines: Array<{ text: string }> }).lines[0]!.text === '标题前缀T06，原句保留')!;
  assert(independentPrompt && prefixedPrompt);
  assert.deepEqual((prefixedPrompt.script as { lines: Array<{ text: string }> }).lines.map(line => line.text),
    ['标题前缀T06，原句保留', '第二句正文'], '正文已有标题前缀时原句保持不变');
  const serialized = JSON.stringify({ prompts, request });
  for (const marker of ['钩子独有标记T06', '反馈独有标记T06', '口令独有标记T06']) {
    assert.equal(serialized.includes(marker), false, `${marker} 不得进入配镜、朗读或字幕文本`);
  }
  assert.equal(JSON.stringify(prompts).includes(independentTitle), false, '独立标题不进入逐句配镜文本');
  assert.equal(JSON.stringify(request).includes(prefixedTitle), true, '标题只留在独立标题与正文原句');

  assert.equal(request.input.settings.settings.platform, '小红书');
  assert.equal(request.input.scripts.find(script => script.key === legacy.key)!.platform, '抖音',
    '旧稿已有平台不被批次统一平台覆盖');
  assert.equal(request.input.scripts.find(script => script.key === independent.key)!.platform, '小红书',
    '缺平台的新稿在冻结请求中取得统一平台');
  const frozen = readFormulaGenerationRequest(db, 'p', batchId, request.id);
  assert.deepEqual(frozen.outputs, request.outputs);

  // 后台生成路径：旧稿立即保留固定顺序并生成固定配镜依据；新稿等待真实阶段逐句匹配。
  const backgroundBatchId = createBatchProduction(db, 'p', '后台混合生成', undefined, { planningMode: 'formula' });
  const bgD1 = await addMaterial(backgroundBatchId, { code: 'D1', group: '材质-牛皮', platform: '抖音', description: '抖音专属皮面细节' });
  const bgD2 = await addMaterial(backgroundBatchId, { code: 'D2', group: '空间-客厅', platform: '抖音', description: '抖音专属客厅全景' });
  const bgX1 = await addMaterial(backgroundBatchId, { code: 'X1', group: '材质-牛皮', platform: '小红书', description: '小红书专属皮面细节' });
  const bgBook = new ExcelJS.Workbook();
  bgBook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [10, '抖音', 2, 8, '【D1】【D2】', '旧稿后台第一句\n旧稿后台第二句'],
  ]);
  const bgOldDraft = await createFormulaImportSession(db, 'p', backgroundBatchId, {
    kind: 'scripts', filename: '旧六列.xlsx', bytes: Buffer.from(await bgBook.xlsx.writeBuffer()),
    expectedRevision: getFormulaCollection(db, 'p', backgroundBatchId)?.revision ?? 0,
  });
  confirmFormulaImportSession(db, 'p', backgroundBatchId, bgOldDraft.id, {
    expectedRevision: bgOldDraft.baseRevision, excludedKeys: [],
  });
  const bgAppended = appendFormulaScripts(db, 'p', backgroundBatchId, {
    requestId: 'background-mixed-append',
    expectedRevision: getFormulaCollection(db, 'p', backgroundBatchId)!.revision,
    scripts: [{ title: '后台标题T06', bodyText: '后台正文第一句\n后台正文第二句' }],
  });
  const bgSettings = await saveFormulaSettings(db, 'p', backgroundBatchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', backgroundBatchId).inputRevision,
    expectedSettingsRevision: 0,
    scriptsSessionId: bgAppended.scriptsSessionId,
    settings: {
      selections: readFormulaSettings(db, 'p', backgroundBatchId).scripts
        .map(script => ({ key: script.key, copies: 1 })),
      platform: '小红书',
      bgm: { mode: 'none', trackIds: [] },
    },
  });
  let bgModelCalls = 0;
  const bgPromptScripts: Array<{ scriptNumber: string; platform: string; lines: Array<{ text: string }> }> = [];
  const bgMatchModel = {
    id: 'fixture-bg-match', name: '后台逐句配镜模型', model: 'fixture-bg-match/1',
    async complete(input: { userPrompt: string }) {
      bgModelCalls += 1;
      const body = JSON.parse(input.userPrompt) as {
        script: { scriptNumber: string; platform: string; lines: Array<{ lineIndex: number; text: string }> };
        materials: Array<{ code: string }>;
      };
      bgPromptScripts.push(body.script);
      assert.deepEqual(body.materials.map(material => material.code), ['X1']);
      return { lines: body.script.lines.map(line => ({
        lineIndex: line.lineIndex,
        candidates: [{ code: 'X1', score: 9 }],
      })) };
    },
  };
  const bgJudgmentModel = {
    id: 'fixture-judgment', name: '后台判断模型', model: 'fixture-judgment/1',
    async complete() { return { similar: [], bestVo: null, related: [] }; },
  };
  const bgRequest = await createFormulaGenerationRequest(db, 'p', backgroundBatchId, {
    requestKey: 'background-mixed-generation', settingsId: bgSettings.saved!.id,
    expectedInputRevision: bgSettings.inputRevision, rulesVersion: 'formula-generation/2',
    backgroundMatching: true,
  });
  const bgOldOutput = bgRequest.outputs.find(output => output.scriptNumber === '10')!;
  const bgAutoOutput = bgRequest.outputs.find(output => output.scriptNumber !== '10')!;
  assert.deepEqual(bgOldOutput.slots.map(slot => slot.logicalCode), ['D1', 'D2'],
    '后台请求创建后旧稿立即保留固定编号顺序');
  assert.deepEqual(bgAutoOutput.slots.map(slot => slot.logicalCode), ['', ''],
    '自动配镜稿在匹配完成前保留句位但不伪造编号');
  assert.equal(bgModelCalls, 0, '创建后台请求时不提前调用配镜模型');
  const { readFormulaLineMatch } = await import('../lib/live-mixcut/formula/line-match-store.ts');
  assert(readFormulaLineMatch(db, bgOldOutput.planId), '旧稿有确定性的固定配镜依据');
  assert.equal(readFormulaLineMatch(db, bgAutoOutput.planId), null, '新稿等待后台逐句配镜');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { readFormulaSelection } = await import('../lib/live-mixcut/formula/selection-store.ts');
  const { readFormulaVoiceStage } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const bgExecutor = createFormulaStageExecutor(async () => bgJudgmentModel, async () => bgMatchModel);
  for (let round = 0; round < 16; round += 1) {
    if (readFormulaSelection(db, 'p', backgroundBatchId, bgOldOutput.planId)
      && readFormulaSelection(db, 'p', backgroundBatchId, bgAutoOutput.planId)) break;
    await runPendingOnce({ db, workerId: `bg-selection-${round}`, concurrency: 1, executors: [bgExecutor], log: () => {} });
  }
  const bgOldSelection = readFormulaSelection(db, 'p', backgroundBatchId, bgOldOutput.planId);
  const bgAutoSelection = readFormulaSelection(db, 'p', backgroundBatchId, bgAutoOutput.planId);
  assert(bgOldSelection && bgAutoSelection, '两条成片都完成了实际后台选片');
  assert.equal(bgModelCalls, 1, '后台只为自动配镜新稿调用一次配镜模型');
  assert.equal(bgPromptScripts.length, 1);
  assert.equal(bgPromptScripts[0]!.scriptNumber, bgAutoOutput.scriptNumber);
  assert.equal(bgPromptScripts[0]!.platform, '小红书');
  assert.deepEqual(bgPromptScripts[0]!.lines.map(line => line.text), ['后台正文第一句', '后台正文第二句']);
  assert.deepEqual(bgOldSelection!.slots.map(slot => [slot.logicalCode, slot.assetId]), [
    ['D1', bgD1.assetId], ['D2', bgD2.assetId],
  ], '旧稿按原编号顺序取各自平台的合格素材');
  assert.deepEqual(bgAutoSelection!.slots.map(slot => [slot.logicalCode, slot.assetId]), [
    ['X1', bgX1.assetId], ['X1', bgX1.assetId],
  ], '新稿使用统一平台小红书配出的素材');
  const voiceStageId = (planId: string) => (db.prepare(`SELECT id FROM live_mixcut_formula_voice_stages
    WHERE selectionStageId=(SELECT id FROM live_mixcut_formula_stages WHERE planId=? AND kind='select'
      ORDER BY revision DESC LIMIT 1) ORDER BY revision DESC LIMIT 1`).get(planId) as { id: string } | undefined)?.id;
  for (let round = 0; round < 24; round += 1) {
    if (voiceStageId(bgOldOutput.planId) && voiceStageId(bgAutoOutput.planId)) break;
    const pending = db.prepare("SELECT 1 FROM live_mixcut_tasks WHERE batchId=? AND status='queued' LIMIT 1")
      .get(backgroundBatchId);
    if (!pending) break;
    await runPendingOnce({ db, workerId: `bg-voice-${round}`, concurrency: 1, executors: [bgExecutor], log: () => {} });
  }
  const oldVoiceId = voiceStageId(bgOldOutput.planId);
  const autoVoiceId = voiceStageId(bgAutoOutput.planId);
  assert(oldVoiceId && autoVoiceId, '后台判断完成后两条都进入定声音阶段');
  const oldVoiceInput = readFormulaVoiceStage(db, oldVoiceId).input;
  const autoVoiceInput = readFormulaVoiceStage(db, autoVoiceId).input;
  assert.deepEqual(oldVoiceInput.script.codes, ['D1', 'D2']);
  assert.equal(oldVoiceInput.materials.some(material => material.logicalCode === 'X1'), false,
    '旧稿执行与声音字幕素材不越过抖音平台限制');
  assert.deepEqual(autoVoiceInput.script.codes, ['X1', 'X1']);
  assert.deepEqual(autoVoiceInput.script.lines, ['后台正文第一句', '后台正文第二句']);
  assert.equal(autoVoiceInput.materials.some(material => ['D1', 'D2'].includes(material.logicalCode)), false,
    '新稿执行与声音字幕素材不越过统一小红书平台限制');
  assert.equal(JSON.stringify(autoVoiceInput.script).includes('后台标题T06'), false,
    '标题不进入朗读或字幕文本');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const autoVoicePlan = assignFormulaVoice({ script: autoVoiceInput.script, materials: autoVoiceInput.materials,
    judgment: autoVoiceInput.judgment, voiceMode: autoVoiceInput.voiceMode, lineTakes: autoVoiceInput.lineTakes });
  assert.deepEqual(autoVoicePlan.lines.map(line => line.text), ['后台正文第一句', '后台正文第二句']);
  assert.equal(JSON.stringify(autoVoicePlan).includes('后台标题T06'), false);

  // 旧冻结空槽 AI 请求：用升级前的请求结构（缺少 requiresLineMatching/新契约字段）验证仍能后台配镜和按条重试。
  const legacyAiBatchId = createBatchProduction(db, 'p', '旧冻结空槽 AI 后台', undefined, { planningMode: 'formula' });
  const legacyX1 = await addMaterial(legacyAiBatchId, { code: 'X1', group: '材质-牛皮', platform: '小红书',
    description: '旧冻结请求的小红书皮面细节' });
  const legacyAiBook = new ExcelJS.Workbook();
  legacyAiBook.addWorksheet('AI 脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '小红书', 2, 8, '【X1】【X1】', '旧后台第一句\n旧后台第二句'],
  ]);
  const legacyAiDraft = await createFormulaImportSession(db, 'p', legacyAiBatchId, {
    kind: 'scripts', filename: 'AI脚本-旧冻结.xlsx',
    bytes: Buffer.from(await legacyAiBook.xlsx.writeBuffer()),
    expectedRevision: getFormulaCollection(db, 'p', legacyAiBatchId)?.revision ?? 0,
    scriptMetadata: { origin: 'ai_script', requiresLineMatching: true, titles: { '1': '旧后台标题' } },
  });
  confirmFormulaImportSession(db, 'p', legacyAiBatchId, legacyAiDraft.id, {
    expectedRevision: legacyAiDraft.baseRevision, excludedKeys: [],
  });
  const legacyAiRow = readFormulaSettings(db, 'p', legacyAiBatchId).scripts[0]!;
  const legacyAiSettings = await saveFormulaSettings(db, 'p', legacyAiBatchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', legacyAiBatchId).inputRevision,
    expectedSettingsRevision: 0, scriptsSessionId: legacyAiDraft.id,
    settings: { selections: [{ key: legacyAiRow.key, copies: 1 }], platform: '小红书',
      bgm: { mode: 'none', trackIds: [] } },
  });
  const legacyAiRequest = await createFormulaGenerationRequest(db, 'p', legacyAiBatchId, {
    requestKey: 'legacy-frozen-ai-background', settingsId: legacyAiSettings.saved!.id,
    expectedInputRevision: legacyAiSettings.inputRevision, rulesVersion: 'formula-generation/2',
    backgroundMatching: true,
  });
  assert.deepEqual(legacyAiRequest.outputs[0]!.slots.map(slot => slot.logicalCode), ['', ''],
    '旧冻结空槽 AI 请求等待后台配镜');
  db.exec('DROP TRIGGER IF EXISTS live_mixcut_formula_generation_immutable');
  const legacyStored = db.prepare('SELECT inputJson FROM live_mixcut_formula_generation_requests WHERE id=?')
    .get(legacyAiRequest.id) as { inputJson: string };
  const legacyInput = JSON.parse(legacyStored.inputJson) as { scripts: Array<Record<string, unknown>> };
  for (const script of legacyInput.scripts) {
    delete script.requiresLineMatching;
    delete script.origin;
    delete script.scriptId;
    delete script.displayTitle;
    delete script.title;
  }
  db.prepare('UPDATE live_mixcut_formula_generation_requests SET inputJson=? WHERE id=?')
    .run(JSON.stringify(legacyInput), legacyAiRequest.id);
  const legacyFrozen = readFormulaGenerationRequest(db, 'p', legacyAiBatchId, legacyAiRequest.id);
  assert.equal('requiresLineMatching' in legacyFrozen.input.scripts[0]!, false);
  let legacyMatchCalls = 0;
  const legacyMatchModel = {
    id: 'fixture-legacy-ai', name: '旧冻结后台配镜', model: 'fixture-legacy-ai/1',
    async complete(input: { userPrompt: string }) {
      legacyMatchCalls += 1;
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number }> };
        materials: Array<{ code: string }>;
      };
      assert.deepEqual(body.materials.map(material => material.code), ['X1']);
      return { lines: body.script.lines.map(line => ({
        lineIndex: line.lineIndex, candidates: [{ code: 'X1', score: 9 }],
      })) };
    },
  };
  const legacyExecutor = createFormulaStageExecutor(async () => bgJudgmentModel, async () => legacyMatchModel);
  for (let round = 0; round < 12; round += 1) {
    if (readFormulaSelection(db, 'p', legacyAiBatchId, legacyAiRequest.outputs[0]!.planId)) break;
    const pending = db.prepare("SELECT 1 FROM live_mixcut_tasks WHERE batchId=? AND status='queued' LIMIT 1")
      .get(legacyAiBatchId);
    if (!pending) break;
    await runPendingOnce({ db, workerId: `legacy-ai-bg-${round}`, concurrency: 1, executors: [legacyExecutor], log: () => {} });
  }
  const legacyAiSelection = readFormulaSelection(db, 'p', legacyAiBatchId, legacyAiRequest.outputs[0]!.planId);
  assert(legacyAiSelection, '旧冻结空槽 AI 请求必须仍能后台逐句配镜并完成选片');
  assert.equal(legacyMatchCalls, 1);
  assert.deepEqual(legacyAiSelection.slots.map(slot => [slot.logicalCode, slot.assetId]),
    [['X1', legacyX1.assetId], ['X1', legacyX1.assetId]]);
  assert.equal(readFormulaLineMatch(db, legacyAiRequest.outputs[0]!.planId)?.document.status, 'complete');
  const { retryFormulaLineMatching } = await import('../lib/live-mixcut/formula/line-matching-retry.ts');
  const legacyRetried = await retryFormulaLineMatching(db, 'p', legacyAiBatchId, legacyAiRequest.outputs[0]!.planId, {
    requestKey: 'legacy-ai-retry-1', expectedRevision: 1, model: legacyMatchModel,
  });
  assert.equal(legacyRetried.revision, 2);
  assert.equal(legacyRetried.status, 'complete');
  assert.equal(legacyRetried.queued, true);
  assert.deepEqual(legacyRetried.slots.map(slot => slot.logicalCode), ['X1', 'X1']);

  // 旧公式稿的人工指定素材后来失效（这里错平台）：仍锁定原编号与原素材检查，不换号、不调模型。
  const invalidBatchId = createBatchProduction(db, 'p', '旧稿指定素材失效', undefined, { planningMode: 'formula' });
  const invalidM1 = await addMaterial(invalidBatchId, { code: 'M1', group: '材质', platform: '抖音', description: '有效抖音素材' });
  const invalidX1 = await addMaterial(invalidBatchId, { code: 'X1', group: '材质', platform: '小红书', description: '仅小红书素材' });
  const invalidBook = new ExcelJS.Workbook();
  invalidBook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [20, '抖音', 2, 8, '【M1】【X1】', '旧稿有效句\n旧稿错平台句'],
  ]);
  const invalidDraft = await createFormulaImportSession(db, 'p', invalidBatchId, {
    kind: 'scripts', filename: '旧六列.xlsx', bytes: Buffer.from(await invalidBook.xlsx.writeBuffer()),
    expectedRevision: getFormulaCollection(db, 'p', invalidBatchId)?.revision ?? 0,
  });
  confirmFormulaImportSession(db, 'p', invalidBatchId, invalidDraft.id, {
    expectedRevision: invalidDraft.baseRevision, excludedKeys: [],
  });
  const invalidRow = readFormulaSettings(db, 'p', invalidBatchId).scripts[0]!;
  const invalidSaved = await saveFormulaSettings(db, 'p', invalidBatchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', invalidBatchId).inputRevision,
    expectedSettingsRevision: 0, scriptsSessionId: invalidDraft.id,
    settings: { selections: [{ key: invalidRow.key, copies: 1 }], platform: '小红书',
      bgm: { mode: 'none', trackIds: [] } },
  });
  const { saveFormulaSelectionRules } = await import('../lib/live-mixcut/formula/selection-rules.ts');
  await saveFormulaSelectionRules(db, 'p', invalidBatchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', invalidBatchId).inputRevision,
    expectedRulesRevision: 0,
    scriptsSessionId: invalidDraft.id,
    rules: { primary: [{ logicalCode: 'X1', assetId: invalidX1.assetId }], overrides: [], rotation: [], replacements: [] },
  });
  let forbiddenModelCalls = 0;
  const invalidRequest = await createFormulaGenerationRequest(db, 'p', invalidBatchId, {
    requestKey: 'fixed-invalid-primary', settingsId: invalidSaved.saved!.id,
    expectedInputRevision: readFormulaSettings(db, 'p', invalidBatchId).inputRevision,
    rulesVersion: 'formula-generation/2', backgroundMatching: true,
  });
  const invalidOutput = invalidRequest.outputs[0]!;
  assert.deepEqual(invalidOutput.slots.map(slot => slot.logicalCode), ['M1', ''],
    '旧稿保留 M1 位置，失效的 X1 留在缺口，不拿别的编号顶上');
  const invalidMatch = readFormulaLineMatch(db, invalidOutput.planId)!;
  assert.equal(invalidMatch.document.modelIdentity, null, '旧公式稿不调用配镜模型');
  assert.equal(invalidMatch.document.lines[1]!.status, 'no_candidate');
  const { planFormulaFixedLineMatching } = await import('../lib/live-mixcut/formula/line-matching.ts');
  const actionCheck = planFormulaFixedLineMatching({
    ...invalidRequest.input,
    materialSnapshot: invalidRequest.input.materialSnapshot!,
    scripts: [{ ...invalidRow, bodyText: '坐下试试。', codes: ['M1'] }],
  });
  assert.equal(actionCheck[0]!.lines[0]!.status, 'no_candidate', '固定编号也必须有明确动作打点');
  const { buildFormulaSchedulingLineTakes } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const unevenRequest = { ...invalidRequest, input: { ...invalidRequest.input,
    scripts: [{ ...invalidRequest.input.scripts[0]!, bodyText: '只有一句' }] } };
  const takes = buildFormulaSchedulingLineTakes(db, unevenRequest, [], invalidOutput.planId);
  assert.equal(takes.length, 2, '文案行数和编号数不同仍保留逐镜核验结果');
  assert.deepEqual(takes[1]!.candidates, [], '指定主片失效时不能由其他镜头替代');
  assert.match(String(invalidMatch.document.lines[1]!.reason), /平台|人工固定/);
  const invalidExecutor = createFormulaStageExecutor(async () => bgJudgmentModel, async () => {
    forbiddenModelCalls += 1;
    return bgMatchModel;
  });
  for (let round = 0; round < 8; round += 1) {
    if (readFormulaSelection(db, 'p', invalidBatchId, invalidOutput.planId)) break;
    await runPendingOnce({ db, workerId: `invalid-fixed-${round}`, concurrency: 1, executors: [invalidExecutor], log: () => {} });
  }
  const invalidSelection = readFormulaSelection(db, 'p', invalidBatchId, invalidOutput.planId)!;
  assert.equal(forbiddenModelCalls, 0, '旧稿选片也不调用逐句配镜模型');
  assert.equal(invalidSelection.status, 'needs_attention');
  assert.deepEqual(invalidSelection.slots.map(slot => [slot.logicalCode, slot.assetId]),
    [['M1', invalidM1.assetId], ['', null]]);
  assert.deepEqual(invalidSelection.lineGaps?.map(gap => [gap.lineIndex, gap.status]),
    [[1, 'no_candidate']], '错平台指定素材留下普通缺口，不误标匹配未完成');

  // 自动配镜稿没有可用素材：生成请求仍成立，留下缺口而不是伪造编号或拦住成片。
  const emptyBatchId = createBatchProduction(db, 'p', '新稿无素材缺口', undefined, { planningMode: 'formula' });
  const { createFormulaManuscriptSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const emptyDraft = createFormulaManuscriptSession(db, 'p', emptyBatchId, {
    expectedRevision: 0, scripts: [{ title: '无素材新稿', bodyText: '这句没有可用画面' }],
  });
  confirmFormulaImportSession(db, 'p', emptyBatchId, emptyDraft.id, {
    expectedRevision: 0, expectedDraftRevision: 0, excludedKeys: [],
  });
  const emptySettings = await saveFormulaSettings(db, 'p', emptyBatchId, {
    expectedInputRevision: readFormulaSettings(db, 'p', emptyBatchId).inputRevision,
    expectedSettingsRevision: 0, scriptsSessionId: emptyDraft.id,
    settings: { selections: [{ key: emptyDraft.preview.rows[0]!.key, copies: 1 }], platform: '小红书',
      bgm: { mode: 'none', trackIds: [] } },
  });
  const emptyRequest = await createFormulaGenerationRequest(db, 'p', emptyBatchId, {
    requestKey: 'auto-empty-materials', settingsId: emptySettings.saved!.id,
    expectedInputRevision: emptySettings.inputRevision, rulesVersion: 'formula-generation/2',
    backgroundMatching: true,
  });
  assert.deepEqual(emptyRequest.outputs[0]!.slots.map(slot => slot.logicalCode), [''],
    '匹配前保留句位，不伪造编号');
  const noCandidateModel = {
    id: 'fixture-empty', name: '空候选模型', model: 'fixture-empty/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as { script: { lines: Array<{ lineIndex: number }> } };
      return { lines: body.script.lines.map(line => ({ lineIndex: line.lineIndex, candidates: [] })) };
    },
  };
  const emptyExecutor = createFormulaStageExecutor(async () => bgJudgmentModel, async () => noCandidateModel);
  for (let round = 0; round < 12; round += 1) {
    if (readFormulaSelection(db, 'p', emptyBatchId, emptyRequest.outputs[0]!.planId)) break;
    await runPendingOnce({ db, workerId: `empty-auto-${round}`, concurrency: 1, executors: [emptyExecutor], log: () => {} });
  }
  const emptySelection = readFormulaSelection(db, 'p', emptyBatchId, emptyRequest.outputs[0]!.planId)!;
  assert.equal(emptySelection.status, 'needs_attention');
  assert.deepEqual(emptySelection.slots.map(slot => slot.logicalCode), ['']);
  assert.deepEqual(emptySelection.lineGaps?.map(gap => [gap.lineIndex, gap.status]), [[0, 'no_candidate']],
    '无可用素材是普通缺口，保留后续补镜语义');
  // 旧六列表的全平台稿无需另选平台。模拟升级前已入队、尚未执行首次配镜的请求。
  const fixedBatch = createBatchProduction(db, 'p', '跨版本固定稿', undefined, { planningMode: 'formula' });
  const fixedAsset = await addMaterial(fixedBatch, { code: 'F1', group: '展示', platform: '抖音', description: '展示外观' });
  const fixedBook = new ExcelJS.Workbook();
  fixedBook.addWorksheet('旧稿').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, '全平台', 1, 4, '【F1】', '旧稿正文'],
  ]);
  const fixedDraft = await createFormulaImportSession(db, 'p', fixedBatch, {
    kind: 'scripts', filename: '旧公式.xlsx', bytes: Buffer.from(await fixedBook.xlsx.writeBuffer()),
    expectedRevision: getFormulaCollection(db, 'p', fixedBatch)!.revision,
  });
  confirmFormulaImportSession(db, 'p', fixedBatch, fixedDraft.id, {
    expectedRevision: fixedDraft.baseRevision, excludedKeys: [],
  });
  const fixedView = readFormulaSettings(db, 'p', fixedBatch);
  const fixedSettings = await saveFormulaSettings(db, 'p', fixedBatch, {
    expectedInputRevision: fixedView.inputRevision, expectedSettingsRevision: 0, scriptsSessionId: fixedDraft.id,
    settings: { selections: [{ key: fixedView.scripts[0]!.key, copies: 1 }], bgm: { mode: 'none', trackIds: [] } },
  });
  const fixedRequest = await createFormulaGenerationRequest(db, 'p', fixedBatch, {
    requestKey: 'legacy-fixed', settingsId: fixedSettings.saved!.id, expectedInputRevision: fixedSettings.inputRevision,
    rulesVersion: 'formula-generation/2', backgroundMatching: true,
  });
  const fixedOutput = fixedRequest.outputs[0]!;
  assert.equal(readFormulaLineMatch(db, fixedOutput.planId)?.document.lines[0]?.code, 'F1');
  db.prepare('DELETE FROM live_mixcut_formula_line_matches WHERE planId=?').run(fixedOutput.planId);
  db.exec('DROP TRIGGER IF EXISTS live_mixcut_formula_generation_output_immutable');
  db.prepare('UPDATE live_mixcut_formula_generation_outputs SET slotsJson=? WHERE planId=?')
    .run(JSON.stringify(fixedOutput.slots.map(slot => ({ ...slot, logicalCode: '' }))), fixedOutput.planId);
  db.prepare(`UPDATE live_mixcut_formula_generation_requests SET inputJson=json_remove(inputJson,
    '$.scripts[0].requiresLineMatching', '$.scripts[0].origin', '$.scripts[0].scriptId', '$.scripts[0].displayTitle')
    WHERE id=?`).run(fixedRequest.id);
  const fixedExecutor = createFormulaStageExecutor(async () => bgJudgmentModel, async () => {
    throw new Error('续跑旧公式稿不能调用配镜模型');
  });
  for (let round = 0; round < 12 && !readFormulaSelection(db, 'p', fixedBatch, fixedOutput.planId); round++) {
    await runPendingOnce({ db, workerId: 'legacy-fixed', concurrency: 1, executors: [fixedExecutor], log: () => {} });
  }
  assert.equal(readFormulaSelection(db, 'p', fixedBatch, fixedOutput.planId)?.slots[0]?.assetId, fixedAsset.assetId);
  assert.equal(readFormulaLineMatch(db, fixedOutput.planId)?.document.lines[0]?.code, 'F1');
  console.log('script generation: mixed routing, unified platform, frozen request and body-only text passed');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
