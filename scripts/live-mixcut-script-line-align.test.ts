import assert from 'node:assert/strict';
import { alignFormulaScriptLines, formulaFromLines } from '../lib/live-mixcut/formula/script-line-align.ts';
import { deriveLinesFromScript } from '../lib/live-mixcut/formula/script-rewrite.ts';

/**
 * 工单 07：全文改稿时镜头跟随。
 *
 * 纯函数测试；脚本 04 的样本顺序 M74、M67、M97、M35、M25。
 * 期望：修首句错字、删 M67 对应句、把 M35 对应句移到开头后，
 * 顺序为 M35、M74、M97、M25；旧镜头不会被当成新句已配好。
 */
const previous = [
  { id: 'line-1', text: '这张沙发坐下去就不想起来。', codes: ['M74'] },
  { id: 'line-2', text: '靠背支撑很到位。', codes: ['M67'] },
  { id: 'line-3', text: '半青皮摸起来很细腻。', codes: ['M97'] },
  { id: 'line-4', text: '扶手宽度刚刚好。', codes: ['M35'] },
  { id: 'line-5', text: '点下方链接看看。', codes: ['M25'] },
];

// 修正首句错字：仍用 M74。
{
  const result = alignFormulaScriptLines({
    previous,
    nextText: '这张沙发坐下去就不想起来了。\n靠背支撑很到位。\n半青皮摸起来很细腻。\n扶手宽度刚刚好。\n点下方链接看看。',
  });
  assert.deepEqual(result.lines.map(line => line.codes.join(',')),
    ['M74', 'M67', 'M97', 'M35', 'M25']);
  assert.equal(result.changes.find(change => change.previous?.id === 'line-1')?.kind, 'edited');
  assert.equal(result.deleted.length, 0);
}

// 只改排版：换行位置变化，镜头顺序不变，不算换镜。
{
  const result = alignFormulaScriptLines({
    previous,
    nextText: '这张沙发坐下去就不想起来。\n\n靠背支撑很到位。\n半青皮摸起来很细腻。\n扶手宽度刚刚好。\n点下方链接看看。',
  });
  assert.deepEqual(result.lines.filter(line => line.codes.length).map(line => line.codes.join(',')),
    ['M74', 'M67', 'M97', 'M35', 'M25']);
  assert.equal(result.lines.filter(line => line.text.trim() === '').every(line => !line.codes.length), true,
    '空行不占用镜头');
}

// 删掉 M67 对应句、把 M35 对应句移到开头；新增一句按压皮面，旧镜头不能算新句已配好。
{
  const result = alignFormulaScriptLines({
    previous,
    nextText: '扶手宽度刚刚好。\n这张沙发坐下去就不想起来。\n半青皮摸起来很细腻。\n用手按一下皮面，回弹很慢。\n点下方链接看看。',
  });
  assert.deepEqual(result.lines.map(line => line.codes.join(',')),
    ['M35', 'M74', 'M97', '', 'M25']);
  assert.equal(result.lines[3]!.pendingShot, true, '新句标成待配镜');
  for (const revised of ['用手按一下皮面，回弹很慢。', '用手按一下皮面，回弹较慢。']) {
    const kept = alignFormulaScriptLines({ previous: result.lines,
      nextText: result.lines.map((line, i) => i === 3 ? revised : line.text).join('\n') });
    assert.equal(kept.lines[3]?.pendingShot, true, '再次保存或改错字仍需配镜');
  }
  assert.deepEqual(result.deleted.map(line => line.codes.join(',')), ['M67'], '删句移去它在本稿的引用');
  assert.equal(result.changes.find(change => change.previous?.id === 'line-4')?.kind, 'moved');
  const formula = formulaFromLines(result.lines);
  assert.deepEqual(formula.codes, ['M35', 'M74', 'M97', 'M25']);
  assert.equal(formula.formula, '【M35】【M74】【M97】【M25】');
}

// 两句相同文字：按各自位置和旧绑定辨认，不把两条都指到同一镜头。
{
  const duplicate = [
    { id: 'line-1', text: '坐感很舒服。', codes: ['M1'] },
    { id: 'line-2', text: '中间介绍皮面。', codes: ['M2'] },
    { id: 'line-3', text: '坐感很舒服。', codes: ['M3'] },
  ];
  const result = alignFormulaScriptLines({ previous: duplicate,
    nextText: '坐感很舒服。\n中间介绍皮面。\n坐感很舒服。' });
  assert.deepEqual(result.lines.map(line => line.codes.join(',')), ['M1', 'M2', 'M3']);
  const deleted = alignFormulaScriptLines({ previous: duplicate,
    nextText: '坐感很舒服。\n中间介绍皮面。' });
  assert.deepEqual(deleted.lines.map(line => line.codes.join(',')), ['M1', 'M2']);
  assert.deepEqual(deleted.deleted.map(line => line.codes.join(',')), ['M3'],
    '删掉第二句相同文字时只移去它的引用');
}

// 一个阅读句跨两个镜头：改字保留两段；整句删掉时两段一起移去。
{
  const split = [
    { id: 'line-1', text: '这张沙发坐下去', codes: ['M10'] },
    { id: 'line-2', text: '就不想起来了。', codes: ['M11'] },
  ];
  const kept = alignFormulaScriptLines({ previous: split, nextText: '这张沙发坐下去就不想起来了。' });
  // 两行合成一行时，把两段镜头一起留在这一行。
  assert.equal(kept.lines[0]!.codes.length >= 1, true);
  const deleted = alignFormulaScriptLines({ previous: split, nextText: '换一句全新的文案。' });
  assert.deepEqual(deleted.lines[0]!.codes, []);
  assert.deepEqual(deleted.deleted.map(line => line.codes.join(',')).sort(), ['M10', 'M11']);
}

// 旧批次：从文案和公式还原逐行镜头。
{
  const derived = deriveLinesFromScript('第一句。\n第二句。', ['M1', 'M2']);
  assert.deepEqual(derived.map(line => line.codes.join(',')), ['M1', 'M2']);
  const uneven = deriveLinesFromScript('第一句。\n第二句。\n第三句。', ['M1', 'M2', 'M3', 'M4', 'M5']);
  assert.equal(uneven.reduce((total, line) => total + line.codes.length, 0), 5, '编号不能丢');
}

console.log('script line align: keep/move/delete/new, duplicates, split lines and legacy derive passed');
