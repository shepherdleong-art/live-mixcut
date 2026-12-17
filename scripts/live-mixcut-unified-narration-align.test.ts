import assert from 'node:assert/strict';
import {
  UNIFIED_NARRATION_VERSION,
  UNIFIED_NARRATION_ALIGN_VERSION,
  UNIFIED_NARRATION_PAUSE_POLICY,
  alignUnifiedNarration,
  type UnifiedNarrationAlignInput,
  type UnifiedNarrationAlignResult,
} from '../lib/live-mixcut/formula/unified-narration-align.ts';

function ok(input: UnifiedNarrationAlignInput) {
  const result = alignUnifiedNarration(input);
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  return result.alignment;
}

function fail(input: UnifiedNarrationAlignInput, code: string) {
  const result: UnifiedNarrationAlignResult = alignUnifiedNarration(input);
  if (result.ok) assert.fail(`应拒绝并对齐失败，实际通过：${code}`);
  assert.equal(result.error.code, code, result.error.message);
  assert.ok(result.error.message.length > 0);
  assert.equal('alignment' in result, false);
  return result.error;
}

// 正常多行、重复句、数字、标点/空格、每行多词/单词。
{
  const lines = [
    { lineIndex: 0, text: '把10本书放好。' },
    { lineIndex: 1, text: '把10本书放好。' },
    { lineIndex: 2, text: ' 坐 得 稳。' },
  ];
  const words = [
    { text: '把', startUs: 100_000, endUs: 300_000 },
    { text: '10', startUs: 300_000, endUs: 600_000 },
    { text: '本', startUs: 600_000, endUs: 800_000 },
    { text: '书', startUs: 800_000, endUs: 1_000_000 },
    { text: '放好。', startUs: 1_000_000, endUs: 1_400_000 },
    { text: '把', startUs: 1_600_000, endUs: 1_800_000 },
    { text: '10', startUs: 1_800_000, endUs: 2_100_000 },
    { text: '本书', startUs: 2_100_000, endUs: 2_400_000 },
    { text: '放好', startUs: 2_400_000, endUs: 2_700_000 },
    { text: '坐', startUs: 3_200_000, endUs: 3_500_000 },
    { text: '得稳。', startUs: 3_500_000, endUs: 3_900_000 },
  ];
  const aligned = ok({ lines, words, durationUs: 5_000_000 });
  assert.equal(aligned.version, UNIFIED_NARRATION_VERSION);
  assert.equal(aligned.alignmentVersion, UNIFIED_NARRATION_ALIGN_VERSION);
  assert.equal(aligned.durationUs, 5_000_000);
  assert.equal(aligned.pausePolicy, UNIFIED_NARRATION_PAUSE_POLICY);
  assert.equal(aligned.text, '把10本书放好。\n把10本书放好。\n 坐 得 稳。');
  assert.equal(aligned.words.length, words.length, '每个词恰好分配一次');
  assert.deepEqual(aligned.lines.map(line => line.lineIndex), [0, 1, 2]);
  assert.deepEqual(aligned.lines.map(line => line.words.map(word => word.text)), [
    ['把', '10', '本', '书', '放好。'],
    ['把', '10', '本书', '放好'],
    ['坐', '得稳。'],
  ]);
  assert.deepEqual(aligned.lines.map(line => [line.speechStartUs, line.speechEndUs]), [
    [100_000, 1_400_000],
    [1_600_000, 2_700_000],
    [3_200_000, 3_900_000],
  ]);
  // 固定规则：片头静音归第一行；句间与句尾停顿归前一行，窗口连续覆盖 [0, durationUs]。
  assert.deepEqual(aligned.lines.map(line => [line.windowStartUs, line.windowEndUs]), [
    [0, 1_600_000],
    [1_600_000, 3_200_000],
    [3_200_000, 5_000_000],
  ]);
  assert.equal(aligned.lines[0].windowEndUs, aligned.lines[1].windowStartUs);
  assert.equal(aligned.lines[1].windowEndUs, aligned.lines[2].windowStartUs);
  assert.equal(aligned.lines[0].windowStartUs, 0);
  assert.equal(aligned.lines.at(-1)!.windowEndUs, 5_000_000);
  assert.deepEqual(aligned.lines[0].words.map(word => word.text), ['把', '10', '本', '书', '放好。']);
  assert.deepEqual(aligned.lines[1].words.map(word => word.text), ['把', '10', '本书', '放好']);
  // 每个词起止单调、不跨行、不越界。
  let previousEnd = 0;
  const seen = new Set<string>();
  for (const word of aligned.words) {
    assert.ok(word.startUs >= previousEnd, '词时间必须单调不重叠');
    assert.ok(word.endUs > word.startUs);
    assert.ok(word.startUs >= 0 && word.endUs <= 5_000_000);
    const line = aligned.lines.find(item => item.lineIndex === word.lineIndex)!;
    assert.ok(word.startUs >= line.speechStartUs && word.endUs <= line.speechEndUs);
    assert.ok(word.startUs >= line.windowStartUs && word.endUs <= line.windowEndUs);
    const key = `${word.lineIndex}:${word.text}:${word.startUs}:${word.endUs}`;
    assert.equal(seen.has(key), false, '同一个词不能分配两次');
    seen.add(key);
    previousEnd = word.endUs;
  }
  assert.deepEqual(aligned.words.map(word => word.lineIndex), [0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2]);
  // 总文本、数字与字符逐字一致；重复句按顺序消费第二组词。
  assert.equal(aligned.words.map(word => word.text).join('').replace(/[。\s]/g, ''), '把10本书放好把10本书放好坐得稳');
  assert.deepEqual(aligned.lines[0].words.filter(word => word.text === '10').length, 1);
  assert.deepEqual(aligned.lines[1].words.filter(word => word.text === '10').length, 1);
  assert.ok(aligned.words.slice(0, 5).every(word => word.startUs < 1_500_000));
  assert.ok(aligned.words.slice(5, 9).every(word => word.startUs >= 1_600_000 && word.startUs < 2_700_000));
  assert.ok(aligned.words.slice(9).every(word => word.startUs >= 3_200_000));
}

// 每行单词、无标点、UTF-8/英文数字混排。
{
  const aligned = ok({
    lines: [{ lineIndex: 4, text: 'S10' }, { lineIndex: 7, text: '两' }],
    words: [{ text: 'S10', startUs: 0, endUs: 400_000 }, { text: '两', startUs: 400_000, endUs: 800_000 }],
    durationUs: 800_000,
  });
  assert.deepEqual(aligned.lines.map(line => line.lineIndex), [4, 7]);
  assert.deepEqual(aligned.lines.map(line => line.words.length), [1, 1]);
  assert.deepEqual(aligned.lines.map(line => [line.windowStartUs, line.windowEndUs]), [[0, 400_000], [400_000, 800_000]]);
  assert.equal(aligned.lines[0].words[0].text, 'S10');
}

// 每行多词、词边界正好贴行边界（句间无停顿）也连续。
{
  const aligned = ok({
    lines: [{ lineIndex: 0, text: '一二' }, { lineIndex: 1, text: '三四' }],
    words: [
      { text: '一', startUs: 50_000, endUs: 150_000 }, { text: '二', startUs: 150_000, endUs: 300_000 },
      { text: '三', startUs: 300_000, endUs: 450_000 }, { text: '四', startUs: 450_000, endUs: 600_000 },
    ],
    durationUs: 600_000,
  });
  assert.deepEqual(aligned.lines.map(line => [line.windowStartUs, line.windowEndUs]), [[0, 300_000], [300_000, 600_000]]);
  assert.equal(aligned.lines[0].speechEndUs, aligned.lines[1].speechStartUs);
}

// 所有失败原因。
{
  const base = { lines: [{ lineIndex: 0, text: '坐得稳。' }], durationUs: 1_000_000 };
  let error = fail({ ...base, words: [] }, 'no_words');
  assert.ok(error.message.includes('词'));
  error = fail({ lines: [], words: [{ text: '坐', startUs: 0, endUs: 100_000 }], durationUs: 1_000_000 }, 'no_lines');
  assert.ok(error.message.length > 0);
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '  。 ' }], words: [{ text: '坐', startUs: 0, endUs: 100_000 }] }, 'empty_line');
  assert.equal(error.lineIndex, 0);
  assert.ok(error.message.includes('第 1 行'));
  error = fail({ lines: [{ lineIndex: 0, text: '坐' }, { lineIndex: 0, text: '稳' }], words: [{ text: '坐', startUs: 0, endUs: 100_000 }, { text: '稳', startUs: 100_000, endUs: 200_000 }], durationUs: 1_000_000 }, 'duplicate_line');
  error = fail({ ...base, durationUs: 0, words: [{ text: '坐', startUs: 0, endUs: 100_000 }] }, 'invalid_duration');
  error = fail({ ...base, durationUs: 1.5, words: [{ text: '坐', startUs: 0, endUs: 100_000 }] }, 'invalid_duration');
  error = fail({ ...base, words: [{ text: '   ', startUs: 0, endUs: 100_000 }] }, 'empty_word');
  assert.equal(error.wordIndex, 0);
  error = fail({ ...base, words: [{ text: '坐', startUs: 0, endUs: 0 }] }, 'invalid_word_time');
  assert.equal(error.wordIndex, 0);
  error = fail({ ...base, words: [{ text: '坐', startUs: 'x' as unknown as number, endUs: 100_000 }] }, 'invalid_word_time');
  error = fail({ ...base, words: [{ text: '坐', startUs: 0, endUs: 100_000 }, { text: '得', startUs: 90_000, endUs: 200_000 }] }, 'word_time_overlap');
  assert.equal(error.wordIndex, 1);
  assert.equal(error.previousWordIndex, 0);
  error = fail({ ...base, words: [{ text: '坐', startUs: -1, endUs: 100_000 }] }, 'word_out_of_bounds');
  assert.equal(error.wordIndex, 0);
  error = fail({ ...base, words: [{ text: '坐得稳', startUs: 100_000, endUs: 1_000_001 }] }, 'word_out_of_bounds');
  assert.equal(error.wordIndex, 0);
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '坐得稳' }, { lineIndex: 1, text: '坐得稳' }], words: [
    { text: '坐', startUs: 0, endUs: 100_000 }, { text: '得', startUs: 100_000, endUs: 200_000 },
    { text: '稳坐', startUs: 200_000, endUs: 400_000 },
  ] }, 'cross_line_word');
  assert.equal(error.lineIndex, 0);
  assert.equal(error.wordIndex, 2);
  assert.equal(error.toLineIndex, 1);
  assert.ok(error.message.includes('跨'));
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '把10本书放好' }], words: [
    { text: '把', startUs: 0, endUs: 100_000 }, { text: '十', startUs: 100_000, endUs: 200_000 },
  ] }, 'digit_mismatch');
  assert.equal(error.lineIndex, 0);
  assert.equal(error.wordIndex, 1);
  assert.equal(error.expected, '1');
  assert.equal(error.actual, '十');
  assert.ok(error.message.includes('数字'));
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '要2个' }], words: [{ text: '要两', startUs: 0, endUs: 100_000 }] }, 'digit_mismatch');
  assert.equal(error.wordIndex, 0);
  assert.equal(error.expected, '2');
  assert.equal(error.actual, '两');
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '要10个' }], words: [{ text: '要11', startUs: 0, endUs: 100_000 }] }, 'digit_mismatch');
  assert.equal(error.expected, '0');
  assert.equal(error.actual, '1');
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '你好' }], words: [{ text: '你他', startUs: 0, endUs: 100_000 }] }, 'text_mismatch');
  assert.equal(error.expected, '好');
  assert.equal(error.actual, '他');
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '坐' }], words: [{ text: '坐得', startUs: 0, endUs: 100_000 }] }, 'extra_text');
  assert.equal(error.lineIndex, 0);
  assert.equal(error.wordIndex, 0);
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '坐' }], words: [{ text: '坐', startUs: 0, endUs: 100_000 }, { text: '稳', startUs: 100_000, endUs: 200_000 }] }, 'extra_text');
  assert.equal(error.wordIndex, 1);
  error = fail({ ...base, lines: [{ lineIndex: 0, text: '坐得' }, { lineIndex: 1, text: '稳' }], words: [{ text: '坐', startUs: 0, endUs: 100_000 }, { text: '得', startUs: 100_000, endUs: 200_000 }] }, 'missing_text');
  assert.equal(error.lineIndex, 1);
  assert.equal(error.expected, '稳');
  assert.ok(error.message.includes('第 2 行'));
  error = fail({ ...base, lines: [{ lineIndex: -1, text: '坐' }], words: [{ text: '坐', startUs: 0, endUs: 100_000 }] }, 'invalid_line');
}

console.log('unified narration alignment tests passed');
