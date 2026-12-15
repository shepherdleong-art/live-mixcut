import { seedLiveMixcutProjects, seedFormulaManualRanges } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 06：逐条脚本可生成判断与「只选可生成的 N 条」。
 *
 * 真实临时 SQLite；素材就绪用人工片段夹具明确标成可用，缺口段用没有边界依据的素材。
 * 只验证选择与计数，不启动制作，也不调用模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-readiness-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','脚本就绪');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { readFormulaScriptReview, saveFormulaScriptSelection } = await import('../lib/live-mixcut/formula/script-review.ts');
  const { readFormulaScriptReadiness, selectOnlyReadyScripts } = await import('../lib/live-mixcut/formula/script-readiness.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '脚本就绪批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x1a1a1a * sequence).toString(16).padStart(6, '0').slice(-6)}:s=96x128:r=25:d=4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  // 编号 1..4 各一份；只有 1、2 有人工片段。
  for (let index = 1; index <= 4; index += 1) {
    const assetId = await video();
    registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath: `素材/M${index}_展示_整体外观_抖音_无人出镜.mp4` });
  }
  const rangeDb = { db };
  seedFormulaManualRanges(rangeDb, 'p', batch);
  // 只给 M1/M2 人工片段：先清掉刚补的全部，再单独补这两条。
  db.prepare('DELETE FROM live_mixcut_formula_asset_ranges').run();
  db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
    SELECT 'range-' || b.assetId, b.collectionId, b.assetId, b.contentFingerprint, 1, ?, ?
    FROM live_mixcut_formula_asset_bindings b WHERE b.logicalCode IN ('M1','M2')`)
    .run(JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
      ranges: [{ id: 'r1', label: '测试片段', inUs: 0, outUs: 2_000_000, protected: null }] }),
    new Date().toISOString());

  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow(['1', '抖音', 1, 5, '【M1】', '第一条：全部就绪。']);
  sheet.addRow(['2', '抖音', 2, 5, '【M1】【M3】', '第二条：缺 M3。']);
  sheet.addRow(['3', '抖音', 1, 5, '【M4】', '第三条：缺 M4。']);
  sheet.addRow(['4', '抖音', 1, 5, '【M2】', '第四条：全部就绪。']);
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()),
    expectedRevision: index.revision,
  });
  assert.deepEqual(session.preview.issues, [], JSON.stringify(session.preview.issues));
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });

  // 全选 4 条：1、4 就绪；2、3 有缺口，共 2 段（M3、M4），影响 2 条。
  const review = readFormulaScriptReview(db, 'p', batch);
  const allKeys = review.scripts.map(script => script.key);
  const all = readFormulaScriptReadiness(db, 'p', batch, allKeys);
  assert.equal(all.counts.selected, 4);
  assert.equal(all.counts.ready, 2, JSON.stringify(all.scripts.map(script => [script.scriptNumber, script.state, script.gaps])));
  assert.equal(all.counts.blocked, 2);
  assert.equal(all.missingSources, 2);
  assert.equal(all.affectedScripts, 2);
  const byNumber = (number: string) => all.scripts.find(script => script.scriptNumber === number)!;
  assert.equal(byNumber('1').state, 'ready');
  assert.equal(byNumber('4').state, 'ready');
  assert.equal(byNumber('2').gaps[0]!.code, 'M3');
  assert.equal(byNumber('3').gaps[0]!.code, 'M4');

  // 只勾 2 条时，N 只数当前勾选里的可生成条数。
  const partial = readFormulaScriptReadiness(db, 'p', batch, [byNumber('1').key, byNumber('2').key]);
  assert.equal(partial.counts.selected, 2);
  assert.equal(partial.counts.ready, 1);
  assert.equal(partial.counts.blocked, 1);

  // 保存混合选择（含多份），一键只保留可生成脚本，原份数保留。
  const saved = await saveFormulaScriptSelection(db, 'p', batch, {
    expectedInputRevision: review.inputRevision, expectedSettingsRevision: review.settingsRevision,
    scriptsSessionId: review.scriptsSessionId!,
    items: [
      { key: byNumber('1').key, copies: 2 },
      { key: byNumber('2').key, copies: 1 },
      { key: byNumber('3').key, copies: 1 },
      { key: byNumber('4').key, copies: 3 },
    ],
  });
  assert.equal(saved.totalCopies, 7);
  const only = await selectOnlyReadyScripts(db, 'p', batch, {
    expectedInputRevision: saved.inputRevision, expectedSettingsRevision: saved.settingsRevision,
    scriptsSessionId: saved.scriptsSessionId!, selected: allKeys,
  });
  assert.deepEqual([...only.kept].sort(), [byNumber('1').key, byNumber('4').key].sort());
  assert.deepEqual([...only.removed].sort(), [byNumber('2').key, byNumber('3').key].sort());
  const afterOnly = readFormulaScriptReview(db, 'p', batch);
  assert.equal(afterOnly.selection.items.length, 2);
  assert.equal(afterOnly.totalCopies, 5, '保留 2 + 3 份，不重置份数');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_generation_requests').get() as { count: number }).count, 0,
    '一键只调整勾选，不创建制作请求');

  // 原先没勾的脚本不会被补回来。
  const onlyFromTwo = await selectOnlyReadyScripts(db, 'p', batch, {
    expectedInputRevision: afterOnly.inputRevision, expectedSettingsRevision: afterOnly.settingsRevision,
    scriptsSessionId: afterOnly.scriptsSessionId!,
    selected: afterOnly.selection.items.map(item => item.key),
  });
  assert.equal(onlyFromTwo.removed.length, 0);
  assert.equal(onlyFromTwo.kept.length, 2);
  assert.equal(readFormulaScriptReview(db, 'p', batch).selection.items.length, 2);

  // 全部有缺口时没有可用的一键缩小；空选择也不补入。
  const blockedKeys = [byNumber('2').key, byNumber('3').key];
  await saveFormulaScriptSelection(db, 'p', batch, {
    expectedInputRevision: afterOnly.inputRevision, expectedSettingsRevision: afterOnly.settingsRevision,
    scriptsSessionId: afterOnly.scriptsSessionId!,
    items: blockedKeys.map(key => ({ key, copies: 1 })),
  });
  const blockedView = readFormulaScriptReadiness(db, 'p', batch, blockedKeys);
  assert.equal(blockedView.counts.ready, 0);
  assert.equal(blockedView.counts.blocked, 2);
  const current = readFormulaScriptReview(db, 'p', batch);
  await assert.rejects(() => selectOnlyReadyScripts(db, 'p', batch, {
    expectedInputRevision: current.inputRevision, expectedSettingsRevision: current.settingsRevision,
    scriptsSessionId: current.scriptsSessionId!, selected: blockedKeys,
  }), /没有可生成/);
  assert.equal(readFormulaScriptReview(db, 'p', batch).selection.items.length, 2, '失败时保留原勾选');
  // 同一编号的两个来源只有一个就绪时，正式生成仍会拒绝。跨脚本只计同一绑定一次。
  const alias = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: await video(), sourcePath: '另一机位/M1_展示_整体外观_抖音_无人出镜.mp4' });
  const alternate = readFormulaScriptReadiness(db, 'p', batch, [byNumber('1').key, byNumber('2').key]);
  assert.equal(alternate.counts.ready, 0);
  assert.equal(alternate.missingSources, 2, '同一 M1 缺口只计一次，另有 M3');
  assert.deepEqual(alternate.scripts[0]!.gaps[0]!.assetIds, [alias.assetId]);

  // 整篇外部配音覆盖：本批勾选的脚本都有保存且未过期的外部配音时，不再要求 TTS 音色；
  // 只覆盖一部分时仍要说明还差几条，空选择也不能当成全部覆盖。
  const { saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { readFormulaExternalNarrations, saveFormulaExternalNarration } = await import('../lib/live-mixcut/formula/external-narration.ts');
  const coverageReview = readFormulaScriptReview(db, 'p', batch);
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'mixed', tts: null };
  await saveFormulaSettings(db, 'p', batch, {
    expectedInputRevision: coverageReview.inputRevision, expectedSettingsRevision: coverageReview.settingsRevision,
    scriptsSessionId: coverageReview.scriptsSessionId!,
    settings: { selections: [byNumber('1').key, byNumber('4').key].map(key => ({ key, copies: 1 })),
      bgm: { mode: 'none', trackIds: [] }, production },
  });
  const noVoice = readFormulaScriptReadiness(db, 'p', batch, [byNumber('1').key, byNumber('4').key]);
  assert(noVoice.globalIssues.includes('配音音色未选择，暂时不能生成'), JSON.stringify(noVoice.globalIssues));
  const emptySelection = readFormulaScriptReadiness(db, 'p', batch, []);
  assert(emptySelection.globalIssues.includes('配音音色未选择，暂时不能生成'), '空选择不能当成全部覆盖');

  const externalVoice = path.join(root, '外部配音.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=4', '-ar', '48000', '-ac', '2',
    '-c:a', 'pcm_s16le', '-y', externalVoice]);
  const cover = async (key: string, text: string) => {
    const current = readFormulaExternalNarrations(db, 'p', batch);
    await saveFormulaExternalNarration(db, 'p', batch, { scriptKey: key, scriptsSessionId: current.scriptsSessionId!,
      expectedInputRevision: current.inputRevision, expectedNarrationRevision: 0, confirmed: true,
      filename: '外部配音.wav', bytes: fs.readFileSync(externalVoice),
      srt: `1\n00:00:00,125 --> 00:00:03,875\n${text}\n` });
  };
  await cover(byNumber('1').key, '第一条：全部就绪。');
  await cover(byNumber('4').key, '第四条：全部就绪。');
  const fullyCovered = readFormulaScriptReadiness(db, 'p', batch, [byNumber('1').key, byNumber('4').key]);
  assert(!fullyCovered.globalIssues.some(issue => issue.includes('配音音色')), JSON.stringify(fullyCovered.globalIssues));
  const partlyCovered = readFormulaScriptReadiness(db, 'p', batch, [byNumber('1').key, byNumber('2').key]);
  assert(partlyCovered.globalIssues.includes('还有 1 条脚本没有外部配音，请先确认或选择配音音色'),
    JSON.stringify(partlyCovered.globalIssues));

  // 工单 01：已标为废片的指定编号要指出受影响脚本和编号；同编号还有合格原片时继续可用。
  const { setFormulaMaterialDisabledBatch } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const m2Asset = (db.prepare(`SELECT assetId FROM live_mixcut_formula_asset_bindings
    WHERE logicalCode='M2' ORDER BY sourcePath LIMIT 1`).get() as { assetId: string }).assetId;
  setFormulaMaterialDisabledBatch(db, 'p', batch, {
    assetIds: [m2Asset], disabled: true,
    expectedRevision: getFormulaCollection(db, 'p', batch)!.revision });
  const discarded = readFormulaScriptReadiness(db, 'p', batch, [byNumber('4').key]);
  assert.equal(discarded.counts.ready, 0, JSON.stringify(discarded.scripts));
  assert.equal(discarded.affectedScripts, 1);
  assert.equal(discarded.missingSources, 1);
  const discardedGap = discarded.scripts[0]!.gaps[0]!;
  assert.equal(discardedGap.code, 'M2', '缺口要指出具体编号');
  assert.equal(discardedGap.kind, 'disabled', '缺口说明这是废片，不是没素材');
  assert.equal(discardedGap.label, '废片');
  assert.deepEqual(discardedGap.assetIds, [m2Asset], '缺口指向被标废片的原片，保留人工换片入口');

  // 同一编号补上一份合格原片后，这个编号继续可用，不再报缺口。
  const m2AlternateAsset = await video();
  const m2Alternate = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: m2AlternateAsset, sourcePath: '另一机位/M2_展示_整体外观_抖音_无人出镜.mp4' });
  db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
    VALUES ('range-m2-alt',(SELECT collectionId FROM live_mixcut_formula_asset_bindings WHERE id=?),?,?,1,?,?)`)
    .run(m2Alternate.id, m2AlternateAsset, m2Alternate.contentFingerprint,
      JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
        ranges: [{ id: 'r-alt', label: '另一机位', inUs: 0, outUs: 2_000_000, protected: null }] }),
      new Date().toISOString());
  const usableAgain = readFormulaScriptReadiness(db, 'p', batch, [byNumber('4').key]);
  assert.equal(usableAgain.counts.ready, 1, JSON.stringify(usableAgain.scripts));
  assert.deepEqual(usableAgain.scripts[0]!.gaps, [], '同编号还有合格原片时不报缺口');

  // 工单 06：混合批次里自动配镜稿不等同于「缺配镜」；缺平台要统一选择，旧稿缺固定编号/错平台仍拦住。
  const { getFormulaCollection: collectionOf } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const readinessBatch = createBatchProduction(db, 'p', '混合就绪与平台', undefined, { planningMode: 'formula' });
  const readyAsset = await video();
  const readyBinding = registerFormulaAssetBinding(db, 'p', readinessBatch, {
    assetId: readyAsset, sourcePath: '素材/M1_展示_整体外观_抖音_无人出镜.mp4' });
  const otherPlatformAsset = await video();
  const otherPlatformBinding = registerFormulaAssetBinding(db, 'p', readinessBatch, {
    assetId: otherPlatformAsset, sourcePath: '素材/X1_展示_材质_小红书_无人出镜.mp4' });
  const readinessCollection = collectionOf(db, 'p', readinessBatch)!;
  for (const [assetId, fingerprint] of [[readyAsset, readyBinding.contentFingerprint],
    [otherPlatformAsset, otherPlatformBinding.contentFingerprint]] as const) {
    db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
      (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
      .run(`range-${assetId}`, readinessCollection.id, assetId, fingerprint,
        JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
          ranges: [{ id: `r-${assetId}`, label: '测试片段', inUs: 0, outUs: 2_000_000, protected: null }] }),
        new Date().toISOString());
  }
  const mixedBook = new ExcelJS.Workbook();
  mixedBook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    ['1', '抖音', 1, 5, '【M1】', '旧抖音稿'],
    ['2', '抖音', 1, 5, '【X1】', '旧稿只指向小红书素材'],
    ['3', '抖音', 1, 5, '【M1】', '旧稿缺固定编号'],
    ['4', '本地验收', 1, 5, '【M1】', '旧稿未识别平台'],
  ]);
  const mixedDraft = await createFormulaImportSession(db, 'p', readinessBatch, {
    kind: 'scripts', filename: '旧六列.xlsx',
    bytes: Buffer.from(await mixedBook.xlsx.writeBuffer()),
    expectedRevision: collectionOf(db, 'p', readinessBatch)!.revision,
  });
  const missingNumberPreview = JSON.parse(JSON.stringify(mixedDraft.preview)) as {
    rows: Array<{ scriptNumber: string; codes: string[] }>;
  };
  missingNumberPreview.rows.find(row => row.scriptNumber === '3')!.codes = [];
  db.prepare('UPDATE live_mixcut_formula_import_sessions SET previewJson=? WHERE id=?')
    .run(JSON.stringify(missingNumberPreview), mixedDraft.id);
  confirmFormulaImportSession(db, 'p', readinessBatch, mixedDraft.id, {
    expectedRevision: mixedDraft.baseRevision, excludedKeys: [],
  });
  const appended = appendFormulaScripts(db, 'p', readinessBatch, {
    requestId: 'readiness-mixed-append',
    expectedRevision: collectionOf(db, 'p', readinessBatch)!.revision,
    scripts: [
      { title: '自动配镜新稿', bodyText: '新稿正文 A' },
      { title: '未勾选新稿', bodyText: '新稿正文 B' },
    ],
  });
  const mixedRows = readFormulaScriptReview(db, 'p', readinessBatch).scripts;
  const oldReady = mixedRows.find(script => script.scriptNumber === '1')!;
  const oldWrongPlatform = mixedRows.find(script => script.scriptNumber === '2')!;
  const oldMissingCodes = mixedRows.find(script => script.scriptNumber === '3')!;
  const oldUnknownPlatform = mixedRows.find(script => script.scriptNumber === '4')!;
  const autoScript = mixedRows.find(script => script.title === '自动配镜新稿')!;
  const unselectedAuto = mixedRows.find(script => script.title === '未勾选新稿')!;
  assert(autoScript.requiresLineMatching && unselectedAuto.requiresLineMatching);
  const mixedSaved = await saveFormulaSettings(db, 'p', readinessBatch, {
    expectedInputRevision: readFormulaScriptReview(db, 'p', readinessBatch).inputRevision,
    expectedSettingsRevision: 0,
    scriptsSessionId: appended.scriptsSessionId,
    settings: {
      selections: [oldReady.key, oldWrongPlatform.key, oldMissingCodes.key, autoScript.key]
        .map(key => ({ key, copies: 1 })),
      bgm: { mode: 'none', trackIds: [] },
    },
  });
  const withoutPlatform = readFormulaScriptReadiness(db, 'p', readinessBatch,
    [oldReady.key, oldWrongPlatform.key, oldMissingCodes.key, autoScript.key]);
  const autoWithoutPlatform = withoutPlatform.scripts.find(script => script.key === autoScript.key)!;
  assert.equal(autoWithoutPlatform.state, 'blocked', '缺平台的新稿不能直接放行');
  assert.equal(autoWithoutPlatform.scriptReasons.some(reason => reason.includes('还没有配镜')), false,
    '生成时自动配镜不等同于缺固定编号或未配镜');
  assert(withoutPlatform.globalIssues.some(issue => issue.includes('平台')), JSON.stringify(withoutPlatform.globalIssues));
  const legacyUnknownOnly = readFormulaScriptReadiness(db, 'p', readinessBatch, [oldUnknownPlatform.key]);
  assert.equal(legacyUnknownOnly.scripts[0]!.state, 'ready', '旧六列表的非空历史平台名仍按旧的不限平台规则放行');
  assert.equal(legacyUnknownOnly.scripts[0]!.scriptReasons.some(reason => reason.includes('平台')), false);
  assert.equal(legacyUnknownOnly.globalIssues.some(reason => reason.includes('平台')), false);
  const legacyMixed = readFormulaScriptReadiness(db, 'p', readinessBatch, [oldUnknownPlatform.key, autoScript.key],
    { platformSelected: '小红书' });
  assert.equal(legacyMixed.scripts.find(row => row.key === oldUnknownPlatform.key)!.platform, '',
    '统一平台只补缺项，保留旧公式稿的不限平台语义');
  const missingFixed = withoutPlatform.scripts.find(script => script.key === oldMissingCodes.key)!;
  assert.equal(missingFixed.state, 'blocked');
  assert(missingFixed.scriptReasons.some(reason => /缺少固定编号/.test(reason)), JSON.stringify(missingFixed.scriptReasons));
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  await assert.rejects(() => createFormulaGenerationRequest(db, 'p', readinessBatch, {
    requestKey: 'missing-platform', settingsId: mixedSaved.saved!.id,
    expectedInputRevision: mixedSaved.inputRevision, rulesVersion: 'formula-generation/2',
  }), /平台/);
  const provisional = readFormulaScriptReadiness(db, 'p', readinessBatch,
    [oldReady.key, autoScript.key], { platformSelected: '小红书' });
  assert.equal(provisional.scripts.find(script => script.key === autoScript.key)!.state, 'ready',
    '生成设置里刚选、尚未保存的统一平台也立即进入只读检查');
  assert.equal(provisional.globalIssues.some(issue => issue.includes('平台')), false);

  const withPlatform = await saveFormulaSettings(db, 'p', readinessBatch, {
    expectedInputRevision: mixedSaved.inputRevision,
    expectedSettingsRevision: mixedSaved.saved!.revision,
    scriptsSessionId: appended.scriptsSessionId,
    settings: { ...mixedSaved.saved!.settings, platform: '小红书' },
  });
  const readiness = readFormulaScriptReadiness(db, 'p', readinessBatch,
    [oldReady.key, oldWrongPlatform.key, oldMissingCodes.key, autoScript.key]);
  const byKey = (key: string) => readiness.scripts.find(script => script.key === key)!;
  assert.equal(byKey(oldReady.key).state, 'ready', '旧稿沿用自身抖音平台，不被统一小红书覆盖');
  assert.equal(byKey(autoScript.key).state, 'ready', '自动配镜新稿有统一平台后按生成时配镜放行');
  assert.equal(byKey(oldWrongPlatform.key).state, 'blocked', '旧稿固定编号的素材平台不符仍拦住');
  assert.equal(byKey(oldMissingCodes.key).state, 'blocked', '旧稿缺固定编号不能被当成自动配镜');
  assert.equal(readiness.globalIssues.some(issue => issue.includes('平台')), false);
  assert.equal(withPlatform.saved!.settings.platform, '小红书');
  console.log('script readiness: discarded code names the affected script, and a usable source keeps the code');
  console.log('script readiness: full external narration coverage lifts the TTS requirement, partial coverage still blocks');
  console.log('script readiness: per-script gaps, deduped sources, only-ready keeps copies, no request created');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
