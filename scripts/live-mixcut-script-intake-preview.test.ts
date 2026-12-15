import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { previewFormulaScriptIntake } from '../lib/live-mixcut/formula/script-intake-preview.ts';
import { FORMULA_WORKBOOK_LIMITS } from '../lib/live-mixcut/formula/workbook-budget.ts';

async function workbookBytes(workbook: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function main() {
  const workbook = new ExcelJS.Workbook();
  const scripts = workbook.addWorksheet('40条抖音脚本');
  scripts.addRow(['序号', '标题', '文案', '备注', '生成口令']);
  scripts.addRow([1, '第一条标题', '第一条正文\n第二行', '文案反馈', '这是明显更长但仍然无关的生成口令列']);
  scripts.addRow([2, '第二条标题', '第二条正文\n第二行', '反馈', '这是明显更长但仍然无关的生成口令列']);

  const preview = await previewFormulaScriptIntake(await workbookBytes(workbook));
  assert.equal(preview.status, 'ready');
  assert.equal(preview.selection?.sheetName, '40条抖音脚本');
  assert.equal(preview.selection?.titleColumn, 2);
  assert.equal(preview.selection?.bodyColumn, 3);
  assert.equal(preview.counts.importableRows, 2);
  assert.deepEqual(preview.samples, [
    { row: 2, title: '第一条标题', bodyText: '第一条正文\n第二行' },
    { row: 3, title: '第二条标题', bodyText: '第二条正文\n第二行' },
  ]);
  assert.deepEqual(preview.matchCounts, { exact: 2, normalized: 0, manual: 0 });
  console.log('script-intake-preview: 精确表头自动匹配两列并保留原行号与多行正文');

  const variant = new ExcelJS.Workbook();
  const swapped = variant.addWorksheet('移动表头并交换列');
  swapped.addRow(['本页是脚本说明，不是表头']);
  swapped.addRow([]);
  swapped.addRow(['序号', '生成口令', '口播\r\n文案\r\n', '　发布\n标题　', '文案反馈', '备注']);
  swapped.addRow([1, '明显比标题和正文都长的生成口令干扰列', '第一段\r\n第二段\r', '已交换位置的标题一', '无关反馈', '备注一']);
  swapped.addRow([2, '另一条明显更长的生成口令干扰列', '第三段\r\n第四段', '已交换位置的标题二', '无关反馈', '备注二']);
  const late = variant.addWorksheet('表头在第二十一行');
  for (let row = 1; row < 21; row++) late.addRow([`前二十行内的说明 ${row}`]);
  late.addRow(['标题', '文案']);
  late.addRow(['不应自动识别', '第二十一行之后才是表头']);

  const normalizedPreview = await previewFormulaScriptIntake(await workbookBytes(variant));
  assert.equal(normalizedPreview.status, 'ready');
  assert.equal(normalizedPreview.selection?.sheetName, '移动表头并交换列');
  assert.equal(normalizedPreview.selection?.headerRow, 3);
  assert.equal(normalizedPreview.selection?.titleColumn, 4);
  assert.equal(normalizedPreview.selection?.bodyColumn, 3);
  assert.equal(normalizedPreview.selection?.titleHeader, '发布标题');
  assert.equal(normalizedPreview.selection?.bodyHeader, '口播文案');
  assert.equal(normalizedPreview.selection?.titleMatch, 'normalized');
  assert.equal(normalizedPreview.selection?.bodyMatch, 'normalized');
  assert.deepEqual(normalizedPreview.matchCounts, { exact: 0, normalized: 2, manual: 0 });
  const lateSheetOption = normalizedPreview.sheets.find(sheet => sheet.name === '表头在第二十一行')!;
  assert.equal(lateSheetOption.headerRows.length, 20);
  assert.equal(lateSheetOption.headerRows.includes(21), false);
  assert.deepEqual(normalizedPreview.samples, [
    { row: 4, title: '已交换位置的标题一', bodyText: '第一段\n第二段\n' },
    { row: 5, title: '已交换位置的标题二', bodyText: '第三段\n第四段' },
  ]);
  assert.equal(normalizedPreview.counts.importableRows, 2);
  console.log('script-intake-preview: 前二十行扫描、表头清理、别名、交换列与无关长列通过');

  const ambiguous = new ExcelJS.Workbook();
  const firstPage = ambiguous.addWorksheet('脚本甲');
  firstPage.addRow(['标题', '文案']);
  firstPage.addRow(['甲标题', '甲正文']);
  const secondPage = ambiguous.addWorksheet('脚本乙');
  secondPage.addRow(['视频标题', '脚本文案']);
  secondPage.addRow(['乙标题', '乙正文']);
  const ambiguousResult = await previewFormulaScriptIntake(await workbookBytes(ambiguous));
  assert.equal(ambiguousResult.status, 'selection_required');
  assert.equal(ambiguousResult.reason, 'ambiguous');
  assert.equal(ambiguousResult.selection, null);
  assert.deepEqual(ambiguousResult.candidates.map(item => [item.sheetName, item.titleColumn, item.bodyColumn]), [
    ['脚本甲', 1, 2],
    ['脚本乙', 1, 2],
  ]);
  assert.deepEqual(ambiguousResult.sheets.map(sheet => [sheet.name, sheet.headerRows]), [
    ['脚本甲', [1, 2]],
    ['脚本乙', [1, 2]],
  ]);
  assert.equal(ambiguousResult.counts.importableRows, 0);
  const manuallyChosen = await previewFormulaScriptIntake(await workbookBytes(ambiguous), {
    sheetId: secondPage.id, headerRow: 1, titleColumn: 1, bodyColumn: 2,
  });
  assert.equal(manuallyChosen.status, 'ready');
  assert.equal(manuallyChosen.selection?.source, 'manual');
  assert.equal(manuallyChosen.selection?.sheetName, '脚本乙');
  assert.equal(manuallyChosen.selection?.titleMatch, 'manual');
  assert.equal(manuallyChosen.selection?.bodyMatch, 'manual');
  assert.deepEqual(manuallyChosen.matchCounts, { exact: 0, normalized: 0, manual: 2 });
  assert.deepEqual(manuallyChosen.samples, [{ row: 2, title: '乙标题', bodyText: '乙正文' }]);
  console.log('script-intake-preview: 多页候选要求手选并可用手选映射预览');

  const bodyOnly = new ExcelJS.Workbook();
  const bodySheet = bodyOnly.addWorksheet('两列都像正文');
  bodySheet.addRow(['口播文案', '正文']);
  bodySheet.addRow(['人工认定标题', '人工认定正文']);
  const unmatchedBytes = await workbookBytes(bodyOnly);
  const unmatched = await previewFormulaScriptIntake(unmatchedBytes);
  assert.equal(unmatched.status, 'selection_required');
  assert.equal(unmatched.reason, 'no_match');
  assert.deepEqual(unmatched.candidates, []);
  assert.equal(unmatched.sheets.length, 1);
  assert.equal(unmatched.sheets[0]!.name, '两列都像正文');
  assert.deepEqual(unmatched.sheets[0]!.headerRows, [1, 2]);
  assert.deepEqual(unmatched.sheets[0]!.samples[0], {
    row: 1,
    cells: [{ column: 1, text: '口播文案' }, { column: 2, text: '正文' }],
  });
  const corrected = await previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: bodySheet.id, headerRow: 1, titleColumn: 1, bodyColumn: 2,
  });
  assert.equal(corrected.status, 'ready');
  assert.deepEqual(corrected.samples, [{ row: 2, title: '人工认定标题', bodyText: '人工认定正文' }]);
  await assert.rejects(() => previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: bodySheet.id, headerRow: 1, titleColumn: 2, bodyColumn: 2,
  }), /同一列/);
  await assert.rejects(() => previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: bodySheet.id, headerRow: 1, titleColumn: 1, bodyColumn: 3,
  }), /超出|越界/);
  await assert.rejects(() => previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: bodySheet.id, headerRow: 21, titleColumn: 1, bodyColumn: 2,
  }), /前 20 行/);
  await assert.rejects(() => previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: 9999, headerRow: 1, titleColumn: 1, bodyColumn: 2,
  }), /工作表不存在/);
  console.log('script-intake-preview: 无匹配返回工作表/表头/样例并拒绝同列越界');

  const gaps = new ExcelJS.Workbook();
  const gapSheet = gaps.addWorksheet('缺项与空行');
  gapSheet.addRow(['说明行']);
  gapSheet.addRow(['标题', '文案']);
  gapSheet.addRow(['  第一行标题  ', '\r\n第一段  \r\n\r\n第二段\t尾\r']);
  gapSheet.addRow(['   ', '\r\n\t']);
  gapSheet.addRow(['只有标题', '']);
  gapSheet.addRow(['', '只有正文\n第二行']);
  gapSheet.addRow(['空行后的标题', '空行后的正文\n第二行']);
  gapSheet.addRow([]);
  gapSheet.addRow(['第三条完整', '第三条正文']);
  gapSheet.addRow(['第四条完整', '第四条正文']);
  const gapPreview = await previewFormulaScriptIntake(await workbookBytes(gaps));
  assert.equal(gapPreview.status, 'ready');
  assert.equal(gapPreview.selection?.headerRow, 2);
  assert.deepEqual(gapPreview.counts, {
    importableRows: 4,
    incompleteRows: 2,
    emptyRowsSkipped: 2,
    missingTitle: 1,
    missingBody: 1,
    formulaCells: 0,
    errorCells: 0,
  });
  assert.deepEqual(gapPreview.issues.map(issue => [issue.sheet, issue.row, issue.field, issue.code]), [
    ['缺项与空行', 5, 'bodyText', 'missing_body'],
    ['缺项与空行', 6, 'title', 'missing_title'],
  ]);
  assert.deepEqual(gapPreview.samples, [
    { row: 3, title: '  第一行标题  ', bodyText: '\n第一段  \n\n第二段\t尾\n' },
    { row: 7, title: '空行后的标题', bodyText: '空行后的正文\n第二行' },
    { row: 9, title: '第三条完整', bodyText: '第三条正文' },
  ]);
  assert.deepEqual(gapPreview.importableRows, [
    { row: 3, title: '  第一行标题  ', bodyText: '\n第一段  \n\n第二段\t尾\n' },
    { row: 7, title: '空行后的标题', bodyText: '空行后的正文\n第二行' },
    { row: 9, title: '第三条完整', bodyText: '第三条正文' },
    { row: 10, title: '第四条完整', bodyText: '第四条正文' },
  ], '预览除前三条外还返回完整可导入列表供确认追加，避免漏掉第 4 条之后');
  assert.deepEqual(gapPreview.incompleteRows, [
    { sheetId: gapSheet.id, sheet: '缺项与空行', row: 5, title: '只有标题', bodyText: '', fixable: true },
    { sheetId: gapSheet.id, sheet: '缺项与空行', row: 6, title: '', bodyText: '只有正文\n第二行', fixable: true },
  ], '不完整行保留已填另一半和原行号，供界面补齐或缺项定位');
  console.log('script-intake-preview: 空行跳过、缺项定位原行、原文本与 LF 多行保留通过');

  const guarded = new ExcelJS.Workbook();
  const notes = guarded.addWorksheet('公式表头说明页');
  notes.getCell('A1').value = { formula: '"标题"', result: '标题' };
  notes.getCell('B1').value = { formula: '"文案"', result: '文案' };
  notes.getCell('C1').value = '备注';
  notes.getCell('D1').value = '备注';
  notes.getCell('A2').value = { formula: '"无关页公式"', result: '无关页公式' };
  notes.getCell('B2').value = { error: ExcelJS.ErrorValue.Value };
  const guardedSheet = guarded.addWorksheet('脚本页');
  guardedSheet.addRow(['序号', '标题', '文案', '文案反馈', '备注', '备注', '无关公式']);
  guardedSheet.getCell('G2').value = { formula: '"无关列缓存"', result: '无关列缓存' };
  guardedSheet.getCell('D2').value = { formula: '"反馈缓存"', result: '反馈缓存' };
  guardedSheet.getCell('E2').value = { error: ExcelJS.ErrorValue.Ref };
  guardedSheet.getRow(2).getCell(1).value = 1;
  guardedSheet.getRow(2).getCell(2).value = '正常标题一';
  guardedSheet.getRow(2).getCell(3).value = '正常正文一\n第二行';
  guardedSheet.getRow(2).getCell(6).value = '备注二';
  guardedSheet.addRow([2, { formula: '"公式标题缓存"', result: '公式标题缓存' }, '正文不能取错位', '', '', '', '']);
  guardedSheet.addRow([3, '错误标题', { error: ExcelJS.ErrorValue.Value }, '', '', '', '']);
  guardedSheet.addRow([4, '正常标题二', '正常正文二', '', '', '', '']);
  guardedSheet.addRow([5, { formula: '"缓存标题"', result: '缓存标题' }, { formula: '"缓存正文"', result: '缓存正文' }, '', '', '', '']);
  guardedSheet.addRow([6, '正常标题三', '正常正文三', '', '', '', '']);
  const guardedPreview = await previewFormulaScriptIntake(await workbookBytes(guarded));
  assert.equal(guardedPreview.status, 'ready');
  assert.equal(guardedPreview.selection?.sheetName, '脚本页');
  assert.equal(guardedPreview.selection?.titleColumn, 2);
  assert.equal(guardedPreview.selection?.bodyColumn, 3);
  assert.deepEqual(guardedPreview.counts, {
    importableRows: 3,
    incompleteRows: 3,
    emptyRowsSkipped: 0,
    missingTitle: 0,
    missingBody: 0,
    formulaCells: 3,
    errorCells: 1,
  });
  assert.deepEqual(guardedPreview.issues.map(issue => [issue.row, issue.column, issue.field, issue.code]), [
    [3, 2, 'title', 'formula'],
    [4, 3, 'bodyText', 'error'],
    [6, 2, 'title', 'formula'],
    [6, 3, 'bodyText', 'formula'],
  ]);
  assert.match(guardedPreview.issues[0]!.message, /计算公式/);
  assert.match(guardedPreview.issues[1]!.message, /错误值/);
  assert.deepEqual(guardedPreview.samples, [
    { row: 2, title: '正常标题一', bodyText: '正常正文一\n第二行' },
    { row: 5, title: '正常标题二', bodyText: '正常正文二' },
    { row: 7, title: '正常标题三', bodyText: '正常正文三' },
  ]);
  assert.deepEqual(guardedPreview.incompleteRows.map(row => [
    row.row, row.title, row.bodyText, row.fixable,
  ]), [
    [3, '', '正文不能取错位', false],
    [4, '错误标题', '', false],
    [6, '', '', false],
  ], '公式或错误值所在行只允许明确跳过，且不回传公式缓存值');
  const serializedGuarded = JSON.stringify(guardedPreview);
  for (const cached of ['公式标题缓存', '缓存标题', '缓存正文', '反馈缓存', '无关列缓存', '无关页公式']) {
    assert.equal(serializedGuarded.includes(cached), false, `预览不得暴露缓存值 ${cached}`);
  }
  assert.equal(guardedPreview.candidates.length, 1, '公式缓存的「标题/文案」不得被当作表头');
  console.log('script-intake-preview: 仅所选两列报告公式错误并忽略无关页列和缓存值');

  const competingBodies = new ExcelJS.Workbook();
  const multiBodySheet = competingBodies.addWorksheet('同页多正文列');
  multiBodySheet.addRow(['序号', '标题', '文案', '口播文案', '备注', '备注']);
  multiBodySheet.addRow([1, '多正文标题', '普通正文', '口播正文', '备注一', '备注二']);
  const multiBodyBytes = await workbookBytes(competingBodies);
  const multiBody = await previewFormulaScriptIntake(multiBodyBytes);
  assert.equal(multiBody.status, 'selection_required');
  assert.equal(multiBody.reason, 'ambiguous');
  assert.deepEqual(multiBody.candidates.map(candidate => [
    candidate.sheetName, candidate.titleColumn, candidate.bodyColumn, candidate.bodyMatch,
  ]), [
    ['同页多正文列', 2, 3, 'exact'],
    ['同页多正文列', 2, 4, 'exact'],
  ]);
  const pickedBody = await previewFormulaScriptIntake(multiBodyBytes, {
    sheetId: multiBodySheet.id, headerRow: 1, titleColumn: 2, bodyColumn: 4,
  });
  assert.equal(pickedBody.status, 'ready');
  assert.equal(pickedBody.selection?.bodyHeader, '口播文案');
  assert.deepEqual(pickedBody.samples, [{ row: 2, title: '多正文标题', bodyText: '口播正文' }]);
  console.log('script-intake-preview: 同页「文案」与「口播文案」不自动拼接并要求人工选择');

  const exactAliasBook = new ExcelJS.Workbook();
  exactAliasBook.addWorksheet('精确别名').addRows([
    ['发布标题', '正文'],
    ['精确别名标题', '精确别名正文'],
  ]);
  const exactAlias = await previewFormulaScriptIntake(await workbookBytes(exactAliasBook));
  assert.equal(exactAlias.status, 'ready');
  assert.equal(exactAlias.selection?.titleHeader, '发布标题');
  assert.equal(exactAlias.selection?.bodyHeader, '正文');
  assert.deepEqual(exactAlias.matchCounts, { exact: 2, normalized: 0, manual: 0 });

  await assert.rejects(() => previewFormulaScriptIntake(
    Buffer.alloc(FORMULA_WORKBOOK_LIMITS.bytes + 1),
  ), /10 MiB/);
  await assert.rejects(() => previewFormulaScriptIntake(Buffer.from('不是工作簿')), /XLSX/);
  await assert.rejects(() => previewFormulaScriptIntake(unmatchedBytes, {
    sheetId: bodySheet.id, headerRow: 1.5, titleColumn: 1, bodyColumn: 2,
  }), /有效整数/);
  console.log('script-intake-preview: 精确别名、预算边界与参数整数校验通过');
}

await main();
