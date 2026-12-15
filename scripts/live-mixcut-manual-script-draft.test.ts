import assert from 'node:assert/strict';

const draft = await import('../lib/live-mixcut/formula/manual-script-draft.ts');

// Excel 剪贴板：相邻两列用 TSV，跨行单元格以双引号包围，内部双引号成对。
const raw = '\uFEFF标题\t文案\r\n'
  + '"第一条标题"\t"第一段正文\r\n\r\n第二段有""引号""\t制表符"\r\n'
  + '第二条标题\t只有一行正文\r\n'
  + '\r\n';
assert.deepEqual(draft.parseTwoColumnScripts(raw, { skipHeader: true }), [
  { title: '第一条标题', bodyText: '第一段正文\n\n第二段有"引号"\t制表符' },
  { title: '第二条标题', bodyText: '只有一行正文' },
], '段内空行、引号内换行、双引号转义、单元格内制表符和 CRLF 统一通过');

assert.deepEqual(draft.parseTwoColumnScripts(`\t只有正文\n只有标题\t\n   \t   \n`), [
  { title: '', bodyText: '只有正文' },
  { title: '只有标题', bodyText: '' },
], '允许一行只填一列供后续补齐，全空或纯空白行跳过');

assert.deepEqual(draft.parseTwoColumnScripts('他说"你好"\t正文也带"原引号"\n'), [
  { title: '他说"你好"', bodyText: '正文也带"原引号"' },
], '非字段起始处的普通引号按原文保留');

assert.deepEqual(draft.parseTwoColumnScripts('""\t正文\n'), [
  { title: '', bodyText: '正文' },
], '显式空引号字段识别为空值');

assert.deepEqual(draft.parseTwoColumnScripts('\n\n说明\t可选表头\n\n甲\t乙\n丙\t丁\n', { skipHeader: true }), [
  { title: '甲', bodyText: '乙' },
  { title: '丙', bodyText: '丁' },
], '跳过表头只跳过首条非空记录，空行不作为数据');

assert.throws(() => draft.parseTwoColumnScripts('只有一列\n第二行'), /两列/);
assert.throws(() => draft.parseTwoColumnScripts('标题\t文案\t多余列'), /第 1 条.*3 列/);
assert.throws(() => draft.parseTwoColumnScripts('"未闭合标题\t文案'), /未闭合/);
assert.throws(() => draft.parseTwoColumnScripts('"标题"后有多余\t文案'), /引号后/);
assert.throws(() => draft.parseTwoColumnScripts('"两行\n标题"\t文案'), /标题.*换行/);
assert.throws(() => draft.parseTwoColumnScripts(''), /没有识别到/);
assert.throws(() => draft.parseTwoColumnScripts('标题\t文案\n', { skipHeader: true }), /表头后没有/);
assert.throws(() => draft.parseTwoColumnScripts('\t'), /没有识别到/);

assert.equal(draft.manualScriptStatus({ title: '', bodyText: '' }), 'blank');
assert.equal(draft.manualScriptStatus({ title: '  ', bodyText: '\n\t' }), 'blank');
assert.equal(draft.manualScriptStatus({ title: ' 标题 ', bodyText: '' }), 'missing_body');
assert.equal(draft.manualScriptStatus({ title: '', bodyText: '正文' }), 'missing_title');
assert.equal(draft.manualScriptStatus({ title: ' 标题 ', bodyText: ' 正文 ' }), 'complete');

let nextKey = 0;
const makeRow = () => ({ key: `row-${++nextKey}`, title: '', bodyText: '' });
const initial = Array.from({ length: 10 }, (_, index) => ({
  key: `initial-${index}`,
  title: index < 8 ? `标题${index + 1}` : '',
  bodyText: index < 7 ? `正文${index + 1}` : index === 7 ? '' : '',
}));
const reduced = draft.resizeManualDrafts(initial, 7, makeRow);
assert.equal(reduced.length, 8, '减少条数只能移除空稿，8 条已填/待补稿全部保留');
assert.deepEqual(reduced.map(row => row.title), ['标题1', '标题2', '标题3', '标题4', '标题5', '标题6', '标题7', '标题8']);
assert.equal(reduced[7]?.bodyText, '', '缺文案的第 8 条也在减量后保留');

const oneFilled = Array.from({ length: 10 }, (_, index) => ({
  key: `small-${index}`,
  title: index === 0 ? '保留首稿' : '',
  bodyText: index === 0 ? '保留正文' : '',
}));
const shrunk = draft.resizeManualDrafts(oneFilled, 3, makeRow);
assert.equal(shrunk.length, 3, '有空稿时只删除空稿直到目标条数');
assert.equal(shrunk[0]?.title, '保留首稿');
assert.deepEqual(shrunk.slice(1).map(row => [row.title, row.bodyText]), [['', ''], ['', '']]);

const grown = draft.resizeManualDrafts(shrunk, 6, makeRow);
assert.equal(grown.length, 6, '增加条数保留已有稿并补空位');
assert.equal(grown[0]?.title, '保留首稿');

const allNonEmpty = Array.from({ length: 4 }, (_, index) => ({
  key: `full-${index}`, title: `标题${index}`, bodyText: `正文${index}`,
}));
assert.deepEqual(draft.resizeManualDrafts(allNonEmpty, 1, makeRow), allNonEmpty,
  '目标条数小于有内容稿数时不静默删除任何已填稿');

const slots = [
  { key: 'a', title: '', bodyText: '' },
  { key: 'b', title: '已有标题', bodyText: '已有正文' },
  { key: 'c', title: '', bodyText: '' },
  { key: 'd', title: '', bodyText: '' },
];
const filled = draft.fillBlankManualSlots(slots, [
  { title: '新1', bodyText: '正文1' },
  { title: '新2', bodyText: '正文2' },
  { title: '新3', bodyText: '正文3' },
  { title: '新4', bodyText: '正文4' },
], makeRow);
assert.equal(filled.firstFilledIndex, 0);
assert.deepEqual(filled.rows.map(row => [row.title, row.bodyText]), [
  ['新1', '正文1'],
  ['已有标题', '已有正文'],
  ['新2', '正文2'],
  ['新3', '正文3'],
  ['新4', '正文4'],
], '两列粘贴只填空白稿位，已填稿不被覆盖，不够时按顺序自动增加');
assert.equal(new Set(filled.rows.map(row => row.key)).size, filled.rows.length, '填入后每行仍有独立标识');

console.log('manual script draft: 两列粘贴解析、缺项状态、减量保稿与只填空位通过');
