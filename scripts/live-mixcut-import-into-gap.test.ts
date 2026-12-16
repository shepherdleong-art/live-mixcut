/**
 * 工单 09：从预览导入新原片补当前句。
 *
 * 从「一次生成」的真实入口验收：一条成片还剩一处句级缺口，剪辑师先前已有
 * 人工补镜；此时从缺口导入新原片，坏媒体/离线失败都不能动草稿、缺口和此前
 * 的人工选择；成功后新原片进入项目素材库（不新建批次绑定、不推进集合版本、
 * 不改写生成请求与 materialSnapshot），按显式 assetId 排预览代理，并只把
 * 显式选中的原片放进当前 outputVersion 的这一句。补齐后照常审片、导出，
 * 对应台词处能看到导入素材的实际画面。数据库、媒体和渲染都是真的，模型全部
 * 注入假的，不调用任何收费服务。
 */
import { seedLiveMixcutProjects, seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

const ps838Source = process.env.PS838_GAP_SOURCE;
const targetLine = ps838Source ? '颈和腰都能靠住。' : '很稳当。';
const sourceStartUs = ps838Source ? 3_760_000 : 0;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-import-gap-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
let db = new Database(path.join(root, 'test.db'));
assert.equal(fs.realpathSync((db.pragma('database_list') as { file: string }[])[0].file), fs.realpathSync(path.join(root, 'test.db')));
const originalFetch = globalThis.fetch;
try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy, listAssetSources, verifyAssetSources, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, setFormulaMaterialDisabled } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { createBatchRenderExecutor } = await import('../lib/live-mixcut/batch-render-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchWorkspace } = await import('../lib/live-mixcut/batch-workspace.ts');
  const { getBatchOutputArrangementView } = await import('../lib/live-mixcut/output-arrangement.ts');
  const { setBatchPlanReviews } = await import('../lib/live-mixcut/review.ts');
  const { orchestrateBatchExport } = await import('../lib/live-mixcut/export-orchestrator.ts');
  const { applyFormulaShotGapFill } = await import('../lib/live-mixcut/formula/manual-shot-recovery.ts');
  const { importFormulaShotGapMedia } = await import('../lib/live-mixcut/formula/shot-gap-import.ts');
  const { setBatchPreviewMode, getPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const { waitForPreviewProxyQueue } = await import('../lib/live-mixcut/preview-proxy/queue.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','从预览导入补镜');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);
    INSERT INTO final_edit_tts_providers VALUES ('vapi-qwen3-tts','测试音色','vapi-qwen-json-url','https://voice.example','fixture',NULL,'qwen3-tts-flash',1);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const voice = path.join(root, 'voice.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', voice]);

  /** 造一条 4 秒的纯色原片并登记为项目素材；返回 assetId。 */
  const material = async (name: string, color: string) => {
    const file = path.join(root, `${name}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  };
  const assetIds: string[] = [];
  const colors = ['red', 'blue', 'green', 'yellow', 'white'] as const;
  for (const [index, color] of colors.entries()) {
    if (ps838Source && index === 2) {
      const file = path.join(root, 'G3_倚靠.mp4');
      await runFfmpeg(['-ss', '3.76', '-i', ps838Source, '-t', '3.72', '-an', '-vf', 'scale=360:640',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
      assetIds.push(await registerManagedCopy(db, 'p', { sourcePath: file }));
    } else {
      assetIds.push(await material(`G${index + 1}`, color));
    }
  }

  const book = new ExcelJS.Workbook();
  book.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [12, '抖音', 3, 6, 'G1 G2 G3', `这里有一个特别的开场动作\n坐得稳。\n${targetLine}`],
    [34, '抖音', 2, 6, 'G4 G5', '客厅更显大\n很结实。'],
  ]);
  const batchId = createBatchProduction(db, 'p', '从预览导入新原片', undefined, { planningMode: 'formula' });
  const bindings = ['G1_近景_材质.mp4', 'G2_中景_使用.mp4', 'G3_全景_空间.mp4', 'G4_特写_细节.mp4', 'G5_近景_动作.mp4'];
  for (const [index, sourcePath] of bindings.entries()) {
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: assetIds[index]!, sourcePath });
  }
  await seedFormulaMaterialAnalysis({ db }, 'p', batchId);
  if (ps838Source) setFormulaMaterialDisabled(db, 'p', batchId, assetIds[2]!, true);
  const materialsRevision = ps838Source ? 6 : 5;
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename: 'AI脚本-验收.xlsx',
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: materialsRevision,
    scriptMetadata: { origin: 'manuscript', requiresLineMatching: true } });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: materialsRevision, excludedKeys: [] });
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'narration', tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } };
  production.packaging = { mode: 'none', templateIds: [] };
  const settings = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: materialsRevision + 1, expectedSettingsRevision: 0, scriptsSessionId: imported.id,
    settings: { selections: [{ key: '1:2', copies: 1 }, { key: '1:3', copies: 1 }],
      bgm: { mode: 'none', trackIds: [] }, production },
  });
  /** 逐句配镜：脚本 12 的第 1、3 句没有候选（两处缺口），其余按编号配齐。 */
  const gapMatchModel = {
    id: 'fixture-line-match', name: '测试逐句配镜', model: 'fixture-line-match/1',
    async complete(input: { userPrompt: string }) {
      const body = JSON.parse(input.userPrompt) as {
        script: { lines: Array<{ lineIndex: number; text: string }> };
        materials: Array<{ code: string }>;
      };
      const available = new Set(body.materials.map(item => item.code));
      if (ps838Source) assert.ok(!available.has('G3'), '已排除的倚靠镜头不能参与配镜');
      const preferred = (text: string): string[] => {
        if (text.includes('开场动作')) return [];
        if (text.includes('坐得稳')) return ['G2'];
        if (text.includes('颈和腰都能靠住')) return ['G3'];
        if (text.includes('很稳当')) return [];
        if (text.includes('显大')) return ['G4'];
        return ['G5'];
      };
      return { lines: body.script.lines.map(line => {
        const code = preferred(line.text)[0];
        return { lineIndex: line.lineIndex, candidates: code && available.has(code) ? [{ code, score: 9 }] : [] };
      }) };
    },
  };
  const judgmentModel = { id: 'fixture', name: '测试判断', model: 'fixture-judgment',
    async complete() { return { similar: [], bestVo: null, related: [] }; } };
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/speech')) {
      const body = JSON.parse(String(init!.body)) as { input: string };
      assert.ok(body.input.trim());
      return Response.json({ output: { audio: { data: fs.readFileSync(voice).toString('base64') } } });
    }
    if (init?.body instanceof FormData && init.body.has('prompt')) {
      const text = String(init.body.get('prompt'));
      return Response.json({ words: [{ word: text.replace(/[。！？，]/g, ''), start: 0.1, end: 0.9 }] });
    }
    return Response.json({ text: '', words: [] });
  };
  const executor = createFormulaStageExecutor(async () => judgmentModel);
  const renderExecutor = createBatchRenderExecutor();
  const drain = async (workerId: string) => {
    for (let round = 0; round < 16; round += 1) {
      await runPendingOnce({ db, workerId, concurrency: 1, executors: [executor, renderExecutor], log: () => {} });
    }
  };
  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'import-gap', settingsId: settings.saved!.id, expectedInputRevision: materialsRevision + 1,
    rulesVersion: 'formula-generation/2', matchModel: gapMatchModel,
  });
  const plan = request.outputs.find(output => output.scriptNumber === '12')!;
  const readyPlan = request.outputs.find(output => output.scriptNumber === '34')!;
  const linked = { kind: 'linked' as const, sourcePath: path.join(root, 'missing.mp4') };
  await assert.rejects(importFormulaShotGapMedia(db, 'p', batchId, plan.planId, linked), /候选版本/);
  await drain('import-gap');
  for (const [task, batch, output] of [
    ['other', batchId, plan.planId], ['p', 'other', plan.planId], ['p', batchId, 'other'],
  ]) {
    await assert.rejects(importFormulaShotGapMedia(db, task, batch, output, linked), /不存在|不属于/);
  }
  db.exec('SAVEPOINT stopped');
  try {
    db.prepare("UPDATE live_mixcut_productions SET controlState='stopped' WHERE id=?").run(batchId);
    await assert.rejects(importFormulaShotGapMedia(db, 'p', batchId, plan.planId, linked), /已停止/);
  } finally {
    db.exec('ROLLBACK TO stopped; RELEASE stopped');
  }

  const view = () => getBatchOutputArrangementView(db, 'p', batchId, plan.planId);
  const versionCount = () => (db.prepare('SELECT COUNT(*) AS n FROM live_mixcut_output_versions WHERE planId=?')
    .get(plan.planId) as { n: number }).n;
  const checkRows = () => (db.prepare(`SELECT COUNT(*) AS n FROM live_mixcut_formula_schedule_execution_checks WHERE outputVersionId=?`)
    .get(view().outputVersionId) as { n: number }).n;
  const arrangementJson = (planId: string) => (db.prepare('SELECT arrangementJson FROM live_mixcut_output_versions WHERE id=?')
    .get(getBatchOutputArrangementView(db, 'p', batchId, planId).outputVersionId) as { arrangementJson: string }).arrangementJson;
  const proofCount = () => {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='live_mixcut_formula_schedule_manual_media'").get()
      ? 'live_mixcut_formula_schedule_manual_media' : 'live_mixcut_formula_manual_media';
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE outputVersionId=?`).get(view().outputVersionId) as { n: number }).n;
  };
  const proofRow = () => {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='live_mixcut_formula_schedule_manual_media'").get()
      ? 'live_mixcut_formula_schedule_manual_media' : 'live_mixcut_formula_manual_media';
    return db.prepare(`SELECT proofJson FROM ${table} WHERE outputVersionId=? ORDER BY createdAt,id`)
      .all(view().outputVersionId) as Array<{ proofJson: string }>;
  };
  /** 生成请求的冻结输入（含 materialSnapshot）与素材绑定/集合版本：导入补镜一律不能改。 */
  const frozenBytes = () => ({
    inputJson: (db.prepare('SELECT inputJson FROM live_mixcut_formula_generation_requests WHERE id=?')
      .get(request.id) as { inputJson: string }).inputJson,
    bindings: (db.prepare('SELECT COUNT(*) AS n FROM live_mixcut_formula_asset_bindings').get() as { n: number }).n,
    collectionRevision: (db.prepare('SELECT revision FROM live_mixcut_formula_collections WHERE batchId=?')
      .get(batchId) as { revision: number }).revision,
    readyArrangement: arrangementJson(readyPlan.planId),
  });

  // 一、草稿有两处缺口：第 1、3 句。先把第一处用素材库原片补掉，制造「此前的人工选择」。
  const initial = view();
  assert.ok(initial.outputVersionId);
  assert.equal(initial.shotGaps.length, 2, '同一条成片留下两处句级缺口');
  const first = initial.shotGaps.find(gap => gap.lineIndex === 0)!;
  const second = initial.shotGaps.find(gap => gap.lineIndex === 2)!;
  assert.ok(first && second);
  const gapLengthUs = (gap: { timelineStartUs: number; timelineEndUs: number }) => gap.timelineEndUs - gap.timelineStartUs;
  const fill = (gap: { gapId: string; timelineStartUs: number; timelineEndUs: number }, assetId: string, options: {
    inUs?: number; outUs?: number; requestKey?: string; expectedEditRevision?: number; expectedOutputVersionId?: string;
  } = {}) => applyFormulaShotGapFill(db, 'p', batchId, plan.planId, {
    type: 'apply_shot_gap', gapId: gap.gapId, assetId,
    requestKey: options.requestKey ?? `shot-gap:${gap.gapId}`,
    expectedOutputVersionId: options.expectedOutputVersionId ?? view().outputVersionId!,
    expectedEditRevision: options.expectedEditRevision ?? view().editRevision,
    media: { contentFingerprint: view().poolAssets.find(asset => asset.assetId === assetId)!.contentFingerprint,
      inUs: options.inUs ?? 0, outUs: options.outUs ?? gapLengthUs(gap),
      protected: null, sound: 'mute', segments: [], confirmed: true },
  });
  const firstResult = await fill(first, assetIds[4]!);
  assert.equal(firstResult.changed, true);
  assert.equal(firstResult.gapCount, 1, '补掉第一处后只剩导入要补的这一处');
  const beforeImport = view();
  const beforeBytes = frozenBytes();
  const beforeArrangement = arrangementJson(plan.planId);
  assert.equal(proofCount(), 1, '此前的人工选择写在核验记录里');
  assert.equal(checkRows(), 0, '还有缺口时不排执行检查');

  // 二、坏媒体导入失败：草稿、缺口位置与此前的人工选择都不变，也不写半成品。
  const badMedia = path.join(root, '坏媒体.mp4');
  fs.writeFileSync(badMedia, 'this is not a video container');
  for (const kind of ['managed', 'linked'] as const) {
    await assert.rejects(() => importFormulaShotGapMedia(db, 'p', batchId, plan.planId,
      { sourcePath: badMedia, kind, displayName: '坏媒体.mp4' }), /无法读取|损坏|媒体|视频/,
    '坏媒体要给出可照做的中文原因');
    assert.deepEqual(view().poolAssets.map(asset => asset.assetId), beforeImport.poolAssets.map(asset => asset.assetId),
      '导入失败不登记项目素材');
  }
  assert.equal(arrangementJson(plan.planId), beforeArrangement, '导入失败不改当前草稿（arrangement 字节不变）');
  assert.equal(view().shotGaps.length, 1, '导入失败不改变缺口位置');
  assert.equal(view().clips.length, beforeImport.clips.length, '导入失败不写半成品画面');
  assert.equal(proofCount(), 1, '导入失败不新增核验记录');
  assert.deepEqual(frozenBytes(), beforeBytes, '导入失败不改冻结输入、集合版本、素材绑定');

  // 三、成功导入：只登记项目素材，不建批次绑定、不推进集合版本、不改生成请求。
  // 批次把预览代理开关设为「跳过」，显式 assetId 仍必须排队（否则 4K/HEVC 预览 503）。
  // PS838 等价夹具：真实 mp4 用合成动态画面（testsrc2），导出后按帧核对画面确实在动。
  setBatchPreviewMode(db, 'p', batchId, 'skipped');
  const importedFile = ps838Source ?? path.join(root, 'X9_导入_靠包.mp4');
  if (!ps838Source) await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x736:r=25:d=4', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-y', importedFile]);
  const receipt = await importFormulaShotGapMedia(db, 'p', batchId, plan.planId,
    { sourcePath: importedFile, kind: 'managed', displayName: path.basename(importedFile) });
  assert.equal(receipt.sourceKind, 'managed');
  assert.equal(receipt.previewProxy, 'queued', '新素材按显式 assetId 排预览代理');
  assert.ok(receipt.contentFingerprint);
  assert.deepEqual(frozenBytes(), beforeBytes, '导入成功也不改生成请求、materialSnapshot、集合版本与素材绑定');
  assert.ok(view().poolAssets.some(asset => asset.assetId === receipt.assetId), '新原片进入审片素材池，可预览、可调入出点');
  assert.equal(proofCount(), 1, '导入本身不写核验记录，只有应用到本句才写');
  await waitForPreviewProxyQueue(db);
  const proxyRow = getPreviewProxyRow(db, 'p', receipt.assetId);
  assert.ok(proxyRow, '导入的素材必须有预览代理登记（即使批次代理开关为跳过）');
  assert.ok(['ready', 'not_needed'].includes(proxyRow.status), `代理应可播或免转码：${proxyRow.status} ${proxyRow.failureReason ?? ''}`);

  // 四、离线失败：导入后原片不可读时，应用到本句整体拒绝，草稿保持。
  if (!ps838Source) {
    assert.equal(proxyRow.status, 'ready');
    const managedPath = resolveSourceFilePath(listAssetSources(db, receipt.assetId)[0]!.locationJson);
    const proxyTime = fs.statSync(proxyRow.proxyPath).mtimeMs;
    fs.renameSync(managedPath, managedPath + '.offline');
    await assert.rejects(fill(second, receipt.assetId), /恢复工作台数据|从备份恢复原文件/);
    assert.equal(view().shotGaps.length, 1);
    fs.renameSync(managedPath + '.offline', managedPath);
    await verifyAssetSources(db, receipt.assetId);
    assert.equal(listAssetSources(db, receipt.assetId)[0]!.health, 'healthy');
    assert.equal(fs.statSync(proxyRow.proxyPath).mtimeMs, proxyTime);
  }
  const offlineFile = path.join(root, 'X10_离线.mp4');
  fs.copyFileSync(importedFile, offlineFile);
  const offline = await importFormulaShotGapMedia(db, 'p', batchId, plan.planId,
    { sourcePath: offlineFile, kind: 'linked' });
  assert.equal(offline.sourceKind, 'linked', '桌面原路径登记也是正式来源');
  fs.rmSync(resolveSourceFilePath({ kind: 'linked', absolutePath: offlineFile }));
  await assert.rejects(() => applyFormulaShotGapFill(db, 'p', batchId, plan.planId, {
    type: 'apply_shot_gap', gapId: second.gapId, assetId: offline.assetId,
    requestKey: `shot-gap:${second.gapId}:offline`,
    expectedOutputVersionId: view().outputVersionId!,
    expectedEditRevision: view().editRevision,
    media: { contentFingerprint: offline.contentFingerprint, inUs: 0, outUs: gapLengthUs(second),
      protected: null, sound: 'mute', segments: [], confirmed: true },
  }), /无法读取|内容已变化|重新选择/, '离线原片要指出可重试的原因');
  assert.equal(view().shotGaps.length, 1, '离线失败不改变缺口位置');
  assert.equal(proofCount(), 1, '离线失败不新增核验记录');
  assert.equal(view().clips.length, beforeImport.clips.length, '离线失败不写半成品画面');

  // 五、真的应用到本句：只消费这一处缺口，冻结输入与其他成片保持原样。
  const versionsBefore = versionCount();
  const editRevisionBefore = view().editRevision;
  const sourceEndUs = sourceStartUs + gapLengthUs(second);
  if (ps838Source) assert.ok(sourceEndUs <= 7_480_000, '所选区间须在 M39 已核对的有效片段内');
  const selectedRange = { inUs: sourceStartUs, outUs: sourceEndUs };
  const applyResult = await fill(second, receipt.assetId, selectedRange);
  assert.equal(applyResult.changed, true);
  assert.equal(applyResult.gapCount, 0);
  assert.equal(applyResult.nextGapId, null);
  const after = view();
  assert.equal(after.shotGaps.length, 0, '缺口清零后移除 shotGaps');
  assert.equal(after.editRevision, editRevisionBefore + 1);
  const filler = after.clips.find(clip => clip.timelineStartUs === second.timelineStartUs)!;
  assert.equal(filler.assetId, receipt.assetId, '导入的原片放进这一句');
  assert.deepEqual([filler.sourceStartUs, filler.sourceEndUs], [sourceStartUs, sourceEndUs], '等长放进缺口');
  assert.ok(filler.formulaSourceId, '补镜写入可追溯的核验记录');
  const proofs = proofRow().map(row => JSON.parse(row.proofJson) as { id: string; imported?: { sourceKind: string } });
  assert.equal(proofs.length, 2);
  const importedProof = proofs.find(proof => proof.id === filler.formulaSourceId)!;
  assert.equal(importedProof.imported?.sourceKind, 'managed', 'proof 记录「导入补镜」及来源 managed');
  const poolPickProof = proofs.find(proof => proof.id !== filler.formulaSourceId)!;
  assert.equal(poolPickProof.imported, undefined, '素材库内的普通补镜不标成导入');
  assert.ok(after.reviewContext!.issues.some(issue => issue.message.includes('人工选定区间')
    && issue.message.includes('导入补镜') && issue.message.includes('浏览器上传')),
  '审片视图能看出这是导入补镜及来源');
  assert.deepEqual(frozenBytes(), beforeBytes, '补齐后冻结输入与其他成片的版本仍保持原样');
  assert.equal(checkRows(), 1, '最后一处补齐只排一次执行检查');
  const replay = await fill(second, receipt.assetId,
    { ...selectedRange, expectedEditRevision: editRevisionBefore, expectedOutputVersionId: after.outputVersionId! });
  assert.equal(replay.replayed, true);
  assert.equal(checkRows(), 1, '重复请求不重复排执行检查');
  assert.equal(versionCount(), versionsBefore, '补镜不产生重复成片版本');

  // 六、审片确认后导出：对应台词处能看到导入素材的实际画面，新素材进入渲染契约。
  await drain('import-gap-after-fill');
  const card = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === plan.planId)!;
  assert.equal(card.productionReady, true, JSON.stringify(card.blockers));
  assert.equal(card.approvable, true);
  const readyCard = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === readyPlan.planId)!;
  assert.equal(readyCard.approvable, true, '同批其他成片不受导入补镜影响');
  const reviewResult = setBatchPlanReviews(db, 'p', batchId, { decision: 'approved',
    items: [{ planId: plan.planId, ...view().reviewContext! }] }).results[0];
  assert.equal(reviewResult.status, 'saved');
  await orchestrateBatchExport(db, 'p', batchId, [plan.planId], { wakeScheduler: () => {} });
  await drain('import-gap-export');
  assert.equal((await orchestrateBatchExport(db, 'p', batchId, [plan.planId], { wakeScheduler: () => {} })).items[0].status,
    'published', '导出不因新素材不在冻结池而 skip');
  const outputVersionId = view().outputVersionId;
  assert.equal(outputVersionId, after.outputVersionId, '导出不产生新成片版本，也不重排');
  const formal = getBatchWorkspace(db, 'p', batchId).cards.find(item => item.planId === plan.planId)!.currentFormalArtifact!;
  assert.ok(formal.video.relativePath);
  const introSec = 20 / 25;
  const exported = path.join(root, 'storage', formal.video.relativePath);
  /** 在导出成片的对应台词处抽一帧；同一段取早晚两帧，画面应当不同。 */
  const frameAt = async (offsetSec: number, name: string) => {
    const file = path.join(root, name);
    await runFfmpeg(['-ss', String(introSec + second.timelineStartUs / 1e6 + offsetSec), '-i', exported,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-y', file]);
    return fs.readFileSync(file);
  };
  const earlyFrame = await frameAt(0.08, 'frame-early.rgb');
  const lateFrame = await frameAt(0.72, 'frame-late.rgb');
  assert.equal(earlyFrame.length, lateFrame.length);
  assert.notDeepEqual(earlyFrame, lateFrame, '对应台词处看到导入素材的实际动作：画面随时间变化，不是静帧');
  assert.ok(earlyFrame.some(byte => byte > 40), '对应台词处不是黑场，能看到导入素材的画面');
  const contractText = JSON.stringify(view().formulaPreview);
  assert.ok(contractText.includes(receipt.assetId), '导入素材进入预览/渲染读取的成片契约');
  assert.ok(contractText.includes(String(0)), '人工区间进入成片契约');

  // 七、退出重进：关库重开后读回同一段导入补镜与清零的缺口。
  db.close();
  db = new Database(path.join(root, 'test.db'));
  db.pragma('foreign_keys=ON');
  assert.equal((await checkBatchProductionReadiness({ ...options, db })).available, true);
  seedLiveMixcutProjects({ ...options, db }, ['p']);
  const reloaded = view();
  assert.equal(reloaded.shotGaps.length, 0, '刷新后不再显示缺口');
  const reloadedFiller = reloaded.clips.find(clip => clip.timelineStartUs === second.timelineStartUs)!;
  assert.equal(reloadedFiller.assetId, receipt.assetId, '刷新后读回导入的原片');
  assert.equal(reloadedFiller.formulaSourceId, filler.formulaSourceId, '刷新后读回同一条人工取段');

  const evidenceDir = path.resolve('outputs', ps838Source ? 'ps838-import-gap' : 'live-mixcut-import-into-gap');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const exportStartSec = introSec + second.timelineStartUs / 1e6;
  const offsets = [0.08, 0.48, 0.88];
  if (ps838Source) {
    fs.copyFileSync(exported, path.join(evidenceDir, 'export.mp4'));
    for (const offset of offsets) {
      assert.ok(offset < gapLengthUs(second) / 1e6);
      for (const [name, file, start] of [['source', importedFile, sourceStartUs / 1e6],
        ['export', exported, exportStartSec]] as const) {
        await runFfmpeg(['-ss', String(start + offset), '-i', file, '-frames:v', '1', '-vf', 'scale=-2:480',
          '-y', path.join(evidenceDir, `${name}-${offset}.jpg`)]);
      }
    }
  }
  fs.writeFileSync(path.join(evidenceDir, 'summary.json'), JSON.stringify({
    ...(ps838Source ? { source: path.basename(importedFile), contentFingerprint: receipt.contentFingerprint, targetLine,
      sourceStartUs, sourceEndUs, exportStartSec, exportEndSec: exportStartSec + gapLengthUs(second) / 1e6,
      offsets, proxyStatus: proxyRow.status, exportStatus: 'published' } : {}),
    status: 'passed', frozenBatchImport: true, badMediaKeepsDraft: true, offlineKeepsDraft: true,
    explicitProxyQueued: true, noBindingPollution: true, frozenInputUnchanged: true,
    otherOutputUnchanged: true, singleExecutionCheck: true, exportedFrameMoves: true, replayed: true,
  }, null, 2));
  console.log('从预览导入补镜：冻结批次导入、失败保留、只补当前句、导出可见实际画面 全部通过');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  (await import('../lib/db.ts')).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
