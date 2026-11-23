import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { parseViralTemplateWorkbook, classifyViralTemplate } from '../lib/live-mixcut/viral/template-import.ts';
import {
  getViralTemplateLibraryOverview,
  importViralTemplateLibrary,
  listViralTemplateEntries,
  readViralTemplateStyleCache,
  recommendViralTemplates,
  setViralTemplateEntryDisabled,
  writeViralTemplateStyleCache,
} from '../lib/live-mixcut/viral/templates.ts';

/**
 * 04 爆文模板库：导入、判定、版本、停用、按品类挑模板、文风缓存。
 * 小 xlsx 全部现场用 exceljs 生成，不提交二进制夹具；真实用户表只在本机存在时读取验证。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-templates-'));
const db = new Database(path.join(root, 'test.db'));
db.pragma('foreign_keys = ON');

/** 造一份 xlsx：每张表给 name 与二维行数据，返回 Buffer。 */
async function workbookBytes(sheets: Array<{ name: string; rows: unknown[][] }>): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = book.addWorksheet(sheet.name);
    for (const row of sheet.rows) worksheet.addRow(row);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

const HEADERS = ['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID'];

function templateRow(input: {
  scriptCode: string; category: string; subCategory: string; name: string; title: string;
  refText: string; structureText?: string; structureSummary?: string; templateId: string;
}): unknown[] {
  return [
    input.scriptCode, input.category, input.subCategory, input.name, input.title, input.refText,
    input.structureText ?? '', input.structureSummary ?? '', input.templateId,
  ];
}

/** 第一版：5 条可用 + 2 条不可用 + 1 条待检查。 */
function firstVersionRows(): unknown[][] {
  return [
    HEADERS,
    templateRow({ scriptCode: 'J1', category: '沙发', subCategory: '真皮沙发', name: '云朵真皮沙发', title: '云朵真皮沙发标题', refText: '标题：云朵真皮沙发\n正文：客厅不大，放一张真皮沙发刚刚好。', templateId: 'tpl1' }),
    templateRow({ scriptCode: 'J2', category: '沙发', subCategory: '真皮沙发', name: '意式真皮沙发', title: '意式真皮沙发标题', refText: '正文：真皮沙发也能很好打理。', templateId: 'tpl2' }),
    templateRow({ scriptCode: 'J3', category: '沙发', subCategory: '布艺沙发', name: '奶油布艺沙发', title: '奶油布艺沙发标题', refText: '正文：奶油风客厅，布艺沙发更温柔。', templateId: 'tpl3' }),
    templateRow({ scriptCode: 'J4', category: '沙发', subCategory: '布艺沙发', name: '小户型布艺沙发', title: '小户型布艺沙发标题', refText: '正文：小户型也能放下的大沙发。', templateId: 'tpl4' }),
    templateRow({ scriptCode: 'J5', category: '床', subCategory: '实木床', name: '原木实木床', title: '原木实木床标题', refText: '正文：原木色卧室，睡得更踏实。', templateId: 'tpl5' }),
    templateRow({ scriptCode: 'J6', category: '沙发', subCategory: '功能沙发', name: '占位模板', title: '占位', refText: '测试文本', templateId: 'tpl6' }),
    templateRow({ scriptCode: 'J7', category: '沙发', subCategory: '功能沙发', name: '歌词模板', title: '歌词', refText: '正文：当我家太陌生，呜呜呜，当我家太陌生，呜呜呜', templateId: 'tpl7' }),
    templateRow({ scriptCode: 'J8', category: '沙发', subCategory: '功能沙发', name: '空文案模板', title: '空', refText: '', templateId: 'tpl8' }),
  ];
}

/** 第二版：在沙发/真皮沙发下再加一条，用来验证新版本与旧版本并存。 */
function secondVersionRows(): unknown[][] {
  return [
    ...firstVersionRows(),
    templateRow({ scriptCode: 'J9', category: '沙发', subCategory: '真皮沙发', name: '复古真皮沙发', title: '复古真皮沙发标题', refText: '正文：复古真皮沙发，越用越有味道。', templateId: 'tpl9' }),
  ];
}

try {
  // 真实迁移门禁：新库一次跑完当前全部迁移，包含本任务追加的 scriptCode 列。
  // 不写死尾部版本号：后续任务追加迁移时这条不该失败。
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  assert.equal(readiness.available, true);
  assert.deepEqual(readiness.appliedVersions, Array.from({ length: readiness.targetVersion }, (_, index) => index + 1));
  assert.ok(readiness.appliedVersions.includes(11), '新库包含本任务追加的 scriptCode 迁移');

  // 1. 列名识别与别名：子类/名称/文案 也能认出；缺列时明确报错。
  const aliasBytes = await workbookBytes([{
    name: '全部模板',
    rows: [
      ['编号', '类目', '子类', '名称', '标题', '文案', '结构', '结构摘要', '模板ID'],
      ['J1', '沙发', '真皮沙发', '云朵真皮沙发', '云朵标题', '正文：真皮沙发正文。', '钩子>痛点>卖点>逼单', '', 'tpl1'],
    ],
  }]);
  const aliasParsed = await parseViralTemplateWorkbook(aliasBytes);
  assert.equal(aliasParsed.entries.length, 1);
  assert.equal(aliasParsed.entries[0]!.scriptCode, 'J1');
  assert.equal(aliasParsed.entries[0]!.category, '沙发');
  assert.equal(aliasParsed.entries[0]!.subCategory, '真皮沙发');
  assert.equal(aliasParsed.entries[0]!.name, '云朵真皮沙发');
  assert.equal(aliasParsed.entries[0]!.status, 'usable');
  // 结构拆解没写时退回结构摘要；都空时用默认段落结构。
  assert.equal(aliasParsed.entries[0]!.structureText, '钩子>痛点>卖点>逼单');
  const summaryOnlyBytes = await workbookBytes([{
    name: '全部模板',
    rows: [
      ['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要'],
      ['J2', '沙发', '真皮沙发', '摘要模板', '摘要标题', '正文：有结构摘要的模板。', '', '痛点>卖点>逼单'],
    ],
  }]);
  const summaryParsed = await parseViralTemplateWorkbook(summaryOnlyBytes);
  assert.equal(summaryParsed.entries[0]!.structureText, '痛点>卖点>逼单');
  assert.equal(summaryParsed.entries[0]!.structureSummary, '痛点>卖点>逼单');
  await assert.rejects(() => parseViralTemplateWorkbook(Buffer.from('not an xlsx')), /XLSX/);
  const noHeaderBytes = await workbookBytes([{ name: '全部模板', rows: [['随便', '一张', '表'], ['a', 'b', 'c']] }]);
  const noHeader = await parseViralTemplateWorkbook(noHeaderBytes);
  assert.equal(noHeader.entries.length, 0);
  assert.deepEqual(noHeader.report.issues.map((issue) => issue.code), ['viral_template_sheet_missing']);
  await assert.rejects(() => importViralTemplateLibrary(db, { bytes: noHeaderBytes }), /未找到含「参考文案」/);
  console.log('PASS 列名识别与别名、结构回退、坏文件拒绝');

  // 2. 判定纯函数：占位、空、语气词、歌词。
  assert.deepEqual(classifyViralTemplate('测试文本'), { status: 'unusable', reason: '参考文案为占位内容（无有效文案）' });
  assert.deepEqual(classifyViralTemplate('无'), { status: 'unusable', reason: '参考文案为占位内容（无有效文案）' });
  assert.deepEqual(classifyViralTemplate(''), { status: 'unusable', reason: '参考文案为空，无法用于改写' });
  assert.deepEqual(classifyViralTemplate('   '), { status: 'unusable', reason: '参考文案为空，无法用于改写' });
  assert.equal(classifyViralTemplate('标题：只是标题\n正文：测试文本').status, 'unusable');
  assert.deepEqual(classifyViralTemplate('哎耶耶耶'), { status: 'unusable', reason: '参考文案正文为语气词占位（无有效信息）' });
  assert.deepEqual(classifyViralTemplate('正文：当我家太陌生，呜呜呜，当我家太陌生，呜呜呜'), { status: 'needs_check', reason: '正文疑似歌词/背景音内容，待人工检查' });
  assert.equal(classifyViralTemplate('正文：客厅放一张真皮沙发，猫抓也不怕。').status, 'usable');
  assert.equal(classifyViralTemplate('正文：我爸觉得这张沙发很贵。嘿嘿，我没告诉他还有活动。').status, 'usable');
  console.log('PASS 可用/不可用/待检查判定');

  // 3. 导入第一版：报告数字、状态、当前版本。
  const firstBytes = await workbookBytes([{ name: '全部模板', rows: firstVersionRows() }]);
  const first = await importViralTemplateLibrary(db, {
    bytes: firstBytes, filename: '模板文案-第一版.xlsx', now: () => new Date('2026-11-09T02:00:00.000Z'),
  });
  assert.equal(first.created, true);
  assert.equal(first.library.revision, 1);
  assert.equal(first.library.report.totalRows, 8);
  assert.equal(first.library.report.usableRows, 5);
  assert.equal(first.library.report.unusableRows, 2);
  assert.equal(first.library.report.needsCheckRows, 1);
  assert.equal(first.counts.total, 8);
  assert.equal(first.library.sourceFilename, '模板文案-第一版.xlsx');
  const overview1 = getViralTemplateLibraryOverview(db);
  assert.equal(overview1.library?.revision, 1);
  assert.equal(overview1.versions.length, 1);
  assert.deepEqual(overview1.counts, { total: 8, usable: 5, unusable: 2, needsCheck: 1, disabled: 0 });
  assert.deepEqual(overview1.categories, [
    { category: '床', count: 1 },
    { category: '沙发', count: 7 },
  ]);
  console.log('PASS 第一版导入与导入报告');

  // 4. 列表：类目筛选、状态筛选、搜索、分页。
  assert.equal(listViralTemplateEntries(db, {}).total, 8);
  assert.equal(listViralTemplateEntries(db, { category: '沙发' }).total, 7);
  assert.equal(listViralTemplateEntries(db, { status: 'unusable' }).total, 2);
  assert.equal(listViralTemplateEntries(db, { status: 'needs_check' }).total, 1);
  const searched = listViralTemplateEntries(db, { q: '真皮' });
  assert.deepEqual(searched.entries.map((entry) => entry.scriptCode), ['J1', 'J2']);
  const searchedByCode = listViralTemplateEntries(db, { q: 'J5' });
  assert.deepEqual(searchedByCode.entries.map((entry) => entry.scriptCode), ['J5']);
  const paged = listViralTemplateEntries(db, { page: 2, pageSize: 3 });
  assert.equal(paged.total, 8);
  assert.equal(paged.entries.length, 3);
  assert.equal(new Set(paged.entries.map((entry) => entry.id)).size, 3);
  assert.throws(() => listViralTemplateEntries(db, { status: 'bogus' as never }), /无效的模板状态筛选/);
  console.log('PASS 列表筛选、搜索与分页');

  // 5. 再次导入生成新版本：旧版保留、新版本成为当前版本。
  const secondBytes = await workbookBytes([{ name: '全部模板', rows: secondVersionRows() }]);
  const second = await importViralTemplateLibrary(db, {
    bytes: secondBytes, filename: '模板文案-第二版.xlsx', now: () => new Date('2026-11-09T03:00:00.000Z'),
  });
  assert.equal(second.library.revision, 2);
  assert.equal(second.counts.total, 9);
  const overview2 = getViralTemplateLibraryOverview(db);
  assert.equal(overview2.library?.revision, 2);
  assert.equal(overview2.versions.length, 2);
  assert.equal(overview2.versions[0]!.revision, 2);
  assert.equal(overview2.versions[0]!.current, true);
  assert.equal(overview2.versions[1]!.current, false);
  assert.equal(overview2.versions[1]!.totalRows, 8);
  // 旧版本的条目仍在，能按版本号单独读到。
  assert.equal(listViralTemplateEntries(db, { libraryId: first.library.id }).total, 8);
  assert.equal(listViralTemplateEntries(db, { libraryId: second.library.id }).total, 9);
  console.log('PASS 新版本切换与旧版本保留');

  // 6. 自动挑模板：同子类目优先，不够扩到同类目；类目外不外扩。
  const pickSub = recommendViralTemplates(db, { category: '沙发', subCategory: '真皮沙发', limit: 5 });
  assert.equal(pickSub.recommendations.length, 5);
  assert.deepEqual(
    pickSub.recommendations.slice(0, 3).map((item) => item.entry.scriptCode),
    ['J1', 'J2', 'J9'],
  );
  assert.ok(pickSub.recommendations.slice(0, 3).every((item) => item.tier === 'sub_category'));
  assert.deepEqual(
    pickSub.recommendations.slice(3).map((item) => item.entry.scriptCode),
    ['J3', 'J4'],
  );
  assert.ok(pickSub.recommendations.slice(3).every((item) => item.tier === 'category'));
  // 类目外（床）不会混进沙发的结果。
  assert.ok(pickSub.recommendations.every((item) => item.entry.category === '沙发'));
  // 没有同类目模板时默认不扩到其它类目；显式放宽才给其它类目。
  const pickOther = recommendViralTemplates(db, { category: '餐桌', limit: 3 });
  assert.equal(pickOther.recommendations.length, 0);
  assert.match(pickOther.message ?? '', /没有「餐桌」类目的可用模板/);
  const pickExpanded = recommendViralTemplates(db, { category: '餐桌', limit: 3, expandBeyondCategory: true });
  assert.equal(pickExpanded.recommendations.length, 3);
  assert.ok(pickExpanded.recommendations.every((item) => item.tier === 'other_category'));
  // 卖点关键词参与打分。
  const pickKeyword = recommendViralTemplates(db, { category: '沙发', keywords: ['奶油'], limit: 3 });
  assert.equal(pickKeyword.recommendations[0]!.entry.scriptCode, 'J3');
  assert.ok(pickKeyword.recommendations[0]!.reasons.some((reason) => reason.includes('命中卖点关键词')));
  // 子类目没写时按类目打分排序，仍然不混入其它类目。
  const pickCategory = recommendViralTemplates(db, { category: '沙发', limit: 2 });
  assert.ok(pickCategory.recommendations.every((item) => item.entry.category === '沙发'));
  console.log('PASS 按品类挑模板：子类目优先、扩到同类目、关键词打分');

  // 7. 停用：列表可筛、自动挑模板跳过、可再启用。
  const target = listViralTemplateEntries(db, { q: 'J1' }).entries[0]!;
  assert.equal(target.disabled, false);
  const disabled = setViralTemplateEntryDisabled(db, target.id, true);
  assert.equal(disabled.disabled, true);
  assert.equal(listViralTemplateEntries(db, { disabled: 'disabled' }).total, 1);
  assert.equal(listViralTemplateEntries(db, { disabled: 'enabled' }).total, 8);
  assert.equal(getViralTemplateLibraryOverview(db).counts.disabled, 1);
  const pickAfterDisable = recommendViralTemplates(db, { category: '沙发', subCategory: '真皮沙发', limit: 5 });
  assert.ok(pickAfterDisable.recommendations.every((item) => item.entry.id !== target.id));
  assert.deepEqual(
    pickAfterDisable.recommendations.slice(0, 2).map((item) => item.entry.scriptCode),
    ['J2', 'J9'],
  );
  const enabled = setViralTemplateEntryDisabled(db, target.id, false);
  assert.equal(enabled.disabled, false);
  assert.equal(recommendViralTemplates(db, { category: '沙发', subCategory: '真皮沙发', limit: 5 })
    .recommendations[0]!.entry.scriptCode, 'J1');
  assert.throws(() => setViralTemplateEntryDisabled(db, 'missing-entry', true), /不存在/);
  console.log('PASS 停用/启用与自动挑模板排除');

  // 8. 文风分析缓存：按模板内容指纹 + 模型身份命中；换模型不命中；重复写不覆盖。
  const entry = listViralTemplateEntries(db, { q: 'J1' }).entries[0]!;
  const modelIdentity = { providerId: 'local-fake', model: 'fake-text-model' };
  assert.equal(readViralTemplateStyleCache(db, entry.contentFingerprint, modelIdentity), null);
  writeViralTemplateStyleCache(db, {
    templateFingerprint: entry.contentFingerprint,
    modelIdentity,
    analysis: { tone: '口语、短句', rhythm: '三段' },
    now: () => new Date('2026-11-09T04:00:00.000Z'),
  });
  const hit = readViralTemplateStyleCache<{ tone: string; rhythm: string }>(db, entry.contentFingerprint, modelIdentity);
  assert.deepEqual(hit?.analysis, { tone: '口语、短句', rhythm: '三段' });
  assert.equal(hit?.createdAt, '2026-11-09T04:00:00.000Z');
  assert.equal(readViralTemplateStyleCache(db, entry.contentFingerprint, { model: 'other-model' }), null);
  writeViralTemplateStyleCache(db, {
    templateFingerprint: entry.contentFingerprint,
    modelIdentity: { model: 'fake-text-model', providerId: 'local-fake' },
    analysis: { tone: '不应覆盖' },
  });
  assert.deepEqual(readViralTemplateStyleCache(db, entry.contentFingerprint, modelIdentity)?.analysis,
    { tone: '口语、短句', rhythm: '三段' });
  // 内容相同的模板在不同版本里指纹一致，换库后缓存仍可用。
  assert.equal(entry.contentFingerprint, listViralTemplateEntries(db, { libraryId: first.library.id, q: 'J1' }).entries[0]!.contentFingerprint);
  console.log('PASS 文风分析缓存');

  // 9. 真实用户模板表：存在才读（只读本机 Downloads，不提交进仓库）。
  //    期望与 creative studio 的导入报告一致：380 行、376 可用、3 不可用、1 待检查。
  const realXlsx = '/Users/liangpeijian/Downloads/种草爆文库_模板文案_按类目_20260917(1).xlsx';
  if (fs.existsSync(realXlsx)) {
    const realParsed = await parseViralTemplateWorkbook(fs.readFileSync(realXlsx));
    assert.equal(realParsed.report.totalRows, 380);
    assert.equal(realParsed.report.usableRows, 376);
    assert.equal(realParsed.report.unusableRows, 3);
    assert.equal(realParsed.report.needsCheckRows, 1);
    assert.equal(realParsed.report.statusCounts.usable, 376);
    assert.equal(realParsed.report.statusCounts.unusable, 3);
    assert.equal(realParsed.report.statusCounts.needs_check, 1);
    // 第一行脚本编号 J327、模板 ID 与默认结构都要读出来。
    assert.equal(realParsed.entries[0]!.scriptCode, 'J327');
    assert.equal(realParsed.entries[0]!.sourceTemplateId, 'tpl1788399475618847');
    assert.equal(realParsed.entries[0]!.structureText, '钩子>痛点>卖点>逼单');
    const realImport = await importViralTemplateLibrary(db, {
      bytes: fs.readFileSync(realXlsx), filename: '种草爆文库_模板文案_按类目.xlsx',
    });
    assert.equal(realImport.library.revision, 3);
    assert.equal(realImport.counts.total, 380);
    assert.equal(realImport.counts.usable, 376);
    assert.equal(realImport.counts.unusable, 3);
    assert.equal(realImport.counts.needsCheck, 1);
    const realPick = recommendViralTemplates(db, { category: '沙发', subCategory: '真皮沙发', limit: 6 });
    assert.ok(realPick.recommendations.length > 0);
    assert.ok(realPick.recommendations.every((item) => item.entry.category === '沙发'));
    console.log('PASS 真实 xlsx：380 行 / 376 可用 / 3 不可用 / 1 待检查');
  } else {
    // 本机没有这份用户表时跳过；380/376/3/1 只是用户现有文件的导入报告，不进仓库。
    console.log('SKIP 真实 xlsx 不在本机，跳过 380/376/3/1 核对');
  }

  console.log('viral-templates: 导入、判定、版本、停用、挑模板、文风缓存全部通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
