import { seedLiveMixcutProjects, seedFormulaManualRanges } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 10（T7）：改稿后再生成，检查成片能分别核对前后两版。
 *
 * 真实临时 SQLite、真实 ffmpeg 与真实排片/渲染执行器；外部配音与对齐用本机替身。
 * 验证：两次制作各对应自己的输入版本；成片计划保留两版片段与文案；
 * 同一请求重试只开工一次；旧版仍能读回。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-two-versions-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
// 原声识别走本机替身；测试只关心两次制作各自冻结的版本，不调用真实收费服务。
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({ text: '测试原声。',
  words: [{ word: '测试原声', start: 0.2, end: 2.6 }] });
const db = new Database(path.join(root, 'test.db'));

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
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { createBatchRenderExecutor } = await import('../lib/live-mixcut/batch-render-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchWorkspace } = await import('../lib/live-mixcut/batch-workspace.ts');
  const { readFormulaOutputVersions, readFormulaGenerationHistory } = await import('../lib/live-mixcut/formula/output-versions.ts');
  const { rewriteFormulaScriptFullText, confirmFormulaDraftSession } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','两版');");
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batchId = createBatchProduction(db, 'p', '两版批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  const assetsByCode = new Map<string, string>();
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x181818 * sequence).toString(16).padStart(6, '0').slice(-6)}:s=64x96:r=25:d=3`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  for (const code of ['M74', 'M67', 'M97', 'M35', 'M25']) {
    const assetId = await video();
    assetsByCode.set(code, assetId);
    registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: `素材/${code}_展示_整体外观_抖音_无人出镜.mp4` });
  }
  // 成片要能读完整篇文案：夹具用整段有效片段，不是 1 秒测试范围。
  seedFormulaManualRanges({ db }, 'p', batchId, { fullRanges: true });

  const originalText = '这张沙发坐下去就不想起来。\n靠背支撑很到位。\n半青皮摸起来很细腻。\n扶手宽度刚刚好。\n点下方链接看看。';
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('脚本').addRows([['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [4, '抖音', 5, 5, '【M74】【M67】【M97】【M35】【M25】', originalText]]);
  const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const inputRevision = getFormulaMaterialIndex(db, 'p', batchId).revision;
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: '脚本.xlsx',
    bytes: Buffer.from(await workbook.xlsx.writeBuffer()), expectedRevision: inputRevision });
  assert.deepEqual(imported.preview.issues, [], JSON.stringify(imported.preview.issues));
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: inputRevision, excludedKeys: [] });

  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'original', tts: null };
  production.packaging = { mode: 'none', templateIds: [] };
  const scriptKey = (readFormulaInputs(db, 'p', batchId).scripts!.rows[0] as { key: string }).key;
  const confirmedInputs = readFormulaInputs(db, 'p', batchId);
  const settings = await saveFormulaSettings(db, 'p', batchId, { expectedInputRevision: confirmedInputs.revision, expectedSettingsRevision: 0,
    scriptsSessionId: imported.id, settings: { selections: [{ key: scriptKey, copies: 1 }],
      bgm: { mode: 'none', trackIds: [] }, production } });
  const firstRequest = await createFormulaGenerationRequest(db, 'p', batchId,
    { requestKey: 'version-1', settingsId: settings.saved!.id, expectedInputRevision: confirmedInputs.revision });
  assert.equal(firstRequest.outputs.length, 1);
  const planId = firstRequest.outputs[0]!.planId;
  const work = () => runPendingOnce({ db, workerId: 'two-versions',
    log: entry => { if (entry.level === 'error' || entry.level === 'warn') console.error(`${entry.level}: ${entry.message}`); },
    executors: [createFormulaStageExecutor(), createBatchRenderExecutor()] });
  await work();
  const firstWorkspace = getBatchWorkspace(db, 'p', batchId);
  assert.equal(firstWorkspace.formulaGeneration?.ready, 1, JSON.stringify(firstWorkspace.counts));
  const firstVersion = readFormulaOutputVersions(db, 'p', batchId, planId);
  assert.equal(firstVersion.length, 1);
  assert.deepEqual(firstVersion[0]!.clips.map(clip => clip.assetId).length, 5, '第一版按原稿配了 5 段画面');

  // 同一请求重试：不另开工，也不新增版本。
  assert.deepEqual((await createFormulaGenerationRequest(db, 'p', batchId,
    { requestKey: 'version-1', settingsId: settings.saved!.id, expectedInputRevision: confirmedInputs.revision })).outputs,
  firstRequest.outputs, '同一生成请求重试返回同一批成片');
  await work();
  assert.equal(readFormulaOutputVersions(db, 'p', batchId, planId).length, 1, '重试没有多出制作版本');

  // 按现有「修改输入」流程改稿：移动 M35 对应句、删 M67、新增一句（手工补上镜头）。
  const { beginFormulaInputRevision } = await import('../lib/live-mixcut/formula/input-revision.ts');
  const { readFormulaInputEditing } = await import('../lib/live-mixcut/formula/input-editing.ts');
  const editing = readFormulaInputEditing(db, 'p', batchId);
  const revisionInputs = readFormulaInputs(db, 'p', batchId);
  beginFormulaInputRevision(db, 'p', batchId, {
    expectedBatchVersionId: editing.batchVersionId!, expectedInputRevision: revisionInputs.revision,
  });
  const inputs = readFormulaInputs(db, 'p', batchId);
  const rewritten = await rewriteFormulaScriptFullText(db, 'p', batchId, {
    scriptsSessionId: inputs.scripts!.sessionId, scriptKey,
    text: '扶手宽度刚刚好。\n这张沙发坐下去就不想起来。\n半青皮摸起来很细腻。\n坐垫回弹很慢。\n点下方链接看看。',
    expectedRevision: inputs.revision, expectedDraftRevision: 0,
  });
  assert.deepEqual(rewritten.map.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', '', 'M25']);
  const { assignFormulaLineShots } = await import('../lib/live-mixcut/formula/script-line-shots.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const candidate = getFormulaMaterialIndex(db, 'p', batchId).bindings.find(binding => binding.logicalCode === 'M67')!;
  saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: candidate.contentFingerprint,
    provider: { id: 'fixture', name: 'fixture', model: 'fixture' }, analysis: {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 3_000_000, summary: '坐垫按压回弹',
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 3_000_000, qualityScore: 1 }],
      scenes: [{ startUs: 0, endUs: 3_000_000, description: '坐垫按压回弹', labels: [], qualityScore: 1 }] } });
  const assigned = await assignFormulaLineShots(db, 'p', batchId, {
    scriptsSessionId: rewritten.session.id, scriptKey, platform: '抖音',
    model: { id: 'fixture-ranking', name: 'fixture', model: 'fixture/1',
      async complete() { return { lines: [{ lineIndex: 0, candidates: [{ code: 'M67', score: 9 }], voiceOverIndex: null }] }; } },
  });
  assert.deepEqual(assigned.assigned.map(item => item.code), ['M67']);
  const draftInputs = readFormulaInputs(db, 'p', batchId);
  const draft = draftInputs.drafts.find(item => item.id === rewritten.session.id)!;
  confirmFormulaDraftSession(db, 'p', batchId, draft.id, {
    expectedRevision: draftInputs.revision, expectedDraftRevision: draft.draftRevision });

  const revised = readFormulaInputs(db, 'p', batchId);
  const revisedSettings = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: revised.revision, expectedSettingsRevision: settings.saved!.revision,
    scriptsSessionId: revised.scripts!.sessionId,
    settings: { selections: [{ key: scriptKey, copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production },
  });
  const secondRequest = await createFormulaGenerationRequest(db, 'p', batchId,
    { requestKey: 'version-2', settingsId: revisedSettings.saved!.id, expectedInputRevision: revised.revision });
  assert.deepEqual(secondRequest.outputs[0]!.slots.map(slot => slot.logicalCode), ['M35', 'M74', 'M97', 'M67', 'M25']);
  await work();
  const secondWorkspace = getBatchWorkspace(db, 'p', batchId);
  assert.equal(secondWorkspace.formulaGeneration?.ready, 1, JSON.stringify(secondWorkspace.counts));

  // 两次生成冻结了两个批次输入版本；检查成片按脚本号和份次把两版串起来。
  const history = readFormulaGenerationHistory(db, 'p', batchId, secondRequest.outputs[0]!.planId);
  assert.equal(history.length, 2, '两次制作各保留一版');
  assert.equal(history[0]!.current, true, '最新的在前');
  assert.equal(history[1]!.current, false);
  assert(history[0]!.batchVersionNumber > history[1]!.batchVersionNumber, '新版属于更新的批次输入版本');
  // 新版按改稿后的顺序：M35 提前、M67 换到新句位置；旧版保持原顺序。
  // 已渲染版本的编排只保存素材身份，这里按夹具登记反查编号。
  const codeOf = new Map([...assetsByCode].map(([code, assetId]) => [assetId, code]));
  const codes = (entry: typeof history[number]) => entry.clips.map(clip =>
    clip.formulaSourceId ?? codeOf.get(clip.assetId) ?? '');
  assert.deepEqual(codes(history[0]!), ['M35', 'M74', 'M97', 'M67', 'M25'], '新版实际编排包含新句的镜头');
  assert.deepEqual(codes(history[1]!), ['M74', 'M67', 'M97', 'M35', 'M25'], '旧版仍保留修改前的编号顺序');
  assert(assetsByCode.get('M35'), '夹具素材已登记');
  assert.notDeepEqual(history[0]!.clips.map(clip => clip.assetId), history[1]!.clips.map(clip => clip.assetId),
    '两版实际使用的镜头顺序不同');
  // 旧版按自己的计划仍能读回修改前的镜头顺序。
  const oldPlan = history[1]!.planId;
  const oldVersions = readFormulaOutputVersions(db, 'p', batchId, oldPlan);
  assert.equal(oldVersions.length, 1);
  assert.deepEqual(oldVersions[0]!.clips.map(clip => clip.assetId), history[1]!.clips.map(clip => clip.assetId),
    '旧版仍能读回修改前的镜头顺序');
  assert.notEqual(history[0]!.planId, oldPlan, '新版是新的成片计划');
  console.log('output two versions: two generations, per-version clips/text, retry once, old version readable');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
