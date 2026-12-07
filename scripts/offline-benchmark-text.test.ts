/**
 * 工单 01 · 离线对照实验的纯逻辑：文本归一、字错率、专词/数字差错、口令命中、SRT。
 *
 * 只测外部可观测行为：喂进参考文本与识别文本，断言字错率、差错计数与字幕内容。
 * 不碰 ffmpeg、不碰网络、不碰任何真实素材。
 *
 * 运行：node scripts/live-mixcut-port/run-tests.mjs scripts/offline-benchmark-text.test.ts
 */
import assert from 'node:assert/strict';
import {
  digitMismatches, digitSpans, domainTermMismatches, normalizeText, tokenize,
} from '../experiments/offline-benchmark/lib/normalize.mjs';
import { alignTokens, characterErrorRate } from '../experiments/offline-benchmark/lib/cer.mjs';
import { aggregateCommandScores, scoreCommands } from '../experiments/offline-benchmark/lib/commands.mjs';
import { buildSrt, cuesFromWords, formatSrtTime, srtForSample } from '../experiments/offline-benchmark/lib/srt.mjs';

// ── 归一化 ──────────────────────────────────────────────────────────────
assert.equal(normalizeText('先别急着看款式，买新床第一件事看木材'), '先别急着看款式买新床第一件事看木材', '句读不参与计分');
assert.equal(normalizeText('  胡桃楸 和 黑胡桃  '), '胡桃楸和黑胡桃', '空白不参与计分');
assert.equal(normalizeText('ＡＢＣ１２３'), 'abc123', 'NFKC 全半角统一并小写');
assert.equal(normalizeText('1米5还是1米8？'), '1米5还是1米8', '数字保留含义，问号去掉');
// 复用生产的 speechContent：NFKC 之后两个数字之间的逗号属于「数字含义」，保留。
// 参考与识别走同一把尺子，所以这不会制造假差错，只会让数字片段保持成组。
assert.equal(normalizeText('1234，5678'), '1234,5678', '数字之间的逗号按千分位保留');
assert.equal(normalizeText('1,234元'), '1,234元', '数字之间的千分位逗号属于数字含义，保留');

assert.deepEqual(tokenize('胡桃楸'), ['胡', '桃', '楸'], '汉字逐字计分');
assert.deepEqual(tokenize('OK卡'), ['ok', '卡'], '拉丁字母串整体计 1 个 token');
assert.deepEqual(tokenize('1.8m'), ['1.8', 'm'], '小数不拆开');
assert.equal(tokenize('先别急着看款式').length, 7, '七个字就是七个 token');

// ── 数字片段 ────────────────────────────────────────────────────────────
const spans = digitSpans('1米5还是1米8？');
assert.deepEqual(spans.map(span => span.canonical), ['1', '5', '1', '8']);
assert.deepEqual(spans.map(span => span.kind), ['arabic', 'arabic', 'arabic', 'arabic']);
assert.deepEqual(digitSpans('七八千').map(span => span.kind), ['chinese'], '中文概数单独识别');
assert.deepEqual(digitSpans('1,234').map(span => span.canonical), ['1234'], '千分位归一');

// ── 编辑距离对齐 ────────────────────────────────────────────────────────
const aligned = alignTokens(['胡', '桃', '楸'], ['胡', '桃', '秋']);
assert.equal(aligned.substitutions, 1);
assert.equal(aligned.insertions, 0);
assert.equal(aligned.deletions, 0);
assert.equal(aligned.distance, 1);
assert.equal(alignTokens(['a', 'b'], ['a', 'b', 'c']).insertions, 1, '多识别出的字算插入');
assert.equal(alignTokens(['a', 'b', 'c'], ['a']).deletions, 2, '漏识别算删除');
assert.deepEqual(alignTokens([], []), { ops: [], substitutions: 0, insertions: 0, deletions: 0, distance: 0 });

// 替换优先，不把一次替换拆成「删除 + 插入」两笔
const substitution = alignTokens(['胡', '桃', '楸'], ['胡', '桃', '秋']);
assert.equal(substitution.ops.filter(op => op.type === 'substitution').length, 1);

// ── 字错率 ──────────────────────────────────────────────────────────────
const cer = characterErrorRate('先别急着看款式', '先别急看款式');
assert.equal(cer.applicable, true);
assert.equal(cer.referenceLength, 7);
assert.equal(cer.deletions, 1);
assert.equal(cer.errors, 1);
assert.equal(cer.rate, 1 / 7);

const perfect = characterErrorRate('胡桃楸和黑胡桃到底差在哪？', '胡桃楸和黑胡桃到底差在哪');
assert.equal(perfect.rate, 0, '标点差异不制造差错');

const emptyReference = characterErrorRate('', '随便说了两句');
assert.equal(emptyReference.applicable, false, '无正式口播时字错率记不适用');
assert.equal(emptyReference.rate, null);
assert.equal(emptyReference.spuriousRecognizedLength, 6, '误识别字数单列（「随便说了两句」六个字）');

// ── 专词与数字差错 ──────────────────────────────────────────────────────
const terms = ['胡桃楸', '黑胡桃', '实木', '贴皮'];
const domain = domainTermMismatches('胡桃楸和黑胡桃到底差在哪', '胡桃秋和黑胡桃到底差在哪', terms);
assert.equal(domain.expectedCount, 2);
assert.equal(domain.matchedCount, 1);
assert.equal(domain.mismatchCount, 1, '专词「胡桃楸」被识别成「胡桃秋」算 1 处差错');

const domainClean = domainTermMismatches('买实木床最怕一句话这是实木', '买实木床最怕一句话这是实木', terms);
assert.equal(domainClean.mismatchCount, 0);
assert.equal(domainClean.expectedCount, 2, '同一专词出现两次都要计');

// 「计划写 1米5、识别输出 一米五」在语义上是同一个数，不能算数字差错：
// 纯单字中文数字逐字映射成阿拉伯数字，含量词单位的串仍保留字面。
const digitsSameBySpelling = digitMismatches('1米5还是1米8', '一米五还是一米八');
assert.equal(digitsSameBySpelling.expectedCount, 4);
assert.equal(digitsSameBySpelling.mismatchCount, 0, '阿拉伯/中文书写形式差异不算数字差错');

// 真正换了数字才算差错。
const digits = digitMismatches('1米5还是1米8', '1米6还是1米8');
assert.equal(digits.expectedCount, 4);
assert.equal(digits.mismatchCount, 1, '「5」被识别成「6」算 1 处数字差错');

// 概数不做数值化，「七八千」写对了就是对的。
assert.equal(digitMismatches('要七八千', '要七八千').mismatchCount, 0);
assert.equal(digitSpans('千万别无脑贪大').length, 0, '「千万」在这里是副词，不是数字片段');
assert.deepEqual(digitSpans('要七八千').map(span => span.canonical), ['七八千'], '概数保留字面，不猜成 78000');

const digitsClean = digitMismatches('1米5还是1米8', '1米5还是1米8');
assert.equal(digitsClean.mismatchCount, 0);

// ── 口令命中 ────────────────────────────────────────────────────────────
const hitStart = scoreCommands({
  truth: { start: { startUs: 400_000, endUs: 800_000 }, end: null },
  detected: { valid: true, start: { text: '三二一走', startUs: 420_000, endUs: 810_000 }, end: null, reason: null },
  toleranceUs: 500_000,
});
assert.equal(hitStart.startCommandTruthCount, 1);
assert.equal(hitStart.startHitCount, 1, '开拍口令误差 10ms，算命中');
assert.equal(hitStart.noCommandSideCount, 1, '停拍端真实没有口令');
assert.equal(hitStart.falsePositiveCount, 0);

const falsePositive = scoreCommands({
  truth: { start: null, end: null },
  detected: { valid: true, start: { text: '开', startUs: 100_000, endUs: 200_000 }, end: null, reason: null },
  toleranceUs: 500_000,
});
assert.equal(falsePositive.startCommandTruthCount, 0, 'A 组开拍端真实没有口令');
assert.equal(falsePositive.falsePositiveCount, 1, '无口令端检出开拍口令算误报');
assert.equal(falsePositive.noCommandSideCount, 2);

const miss = scoreCommands({
  truth: { start: null, end: { startUs: 5_000_000, endUs: 5_400_000 } },
  detected: { valid: true, start: null, end: { text: '停', startUs: 6_000_000, endUs: 6_200_000 }, reason: null },
  toleranceUs: 500_000,
});
assert.equal(miss.endCommandTruthCount, 1);
assert.equal(miss.endHitCount, 0, '停拍口令偏差 1 秒，超出容差算未命中');
assert.equal(miss.details[1].outcome, 'miss');

const aggregate = aggregateCommandScores([hitStart, falsePositive, miss]);
assert.equal(aggregate.startCommandTruthCount, 1);
assert.equal(aggregate.startHitCount, 1);
assert.equal(aggregate.endCommandTruthCount, 1);
assert.equal(aggregate.endHitCount, 0);
assert.equal(aggregate.noCommandSideCount, 4);
assert.equal(aggregate.falsePositiveCount, 1);
assert.equal(aggregate.startFalsePositiveCount, 1);
assert.equal(aggregate.endMissCount, 1);

// ── SRT ─────────────────────────────────────────────────────────────────
assert.equal(formatSrtTime(3_723_456), '01:02:03,456');
assert.equal(formatSrtTime(0), '00:00:00,000');
assert.equal(buildSrt([{ startMs: 1000, endMs: 2500, text: '先别急着看款式' }]),
  '1\n00:00:01,000 --> 00:00:02,500\n先别急着看款式\n');

const words = [
  { text: '先', startUs: 0, endUs: 200_000 },
  { text: '别', startUs: 200_000, endUs: 400_000 },
  { text: '急', startUs: 400_000, endUs: 600_000 },
  { text: '，', startUs: 600_000, endUs: 620_000 },
  { text: '看', startUs: 900_000, endUs: 1_100_000 },
];
const cues = cuesFromWords(words, { maxChars: 3, maxGapMs: 400 });
assert.equal(cues.length, 2, '句读与静音都要断行');
assert.deepEqual(cues.map(cue => cue.text), ['先别急，', '看']);
assert.equal(cues[0].startMs, 0);
assert.equal(cues[1].startMs, 900);

const missingTimestamps = srtForSample({ sampleId: 'V01', engine: 'fireredasr2', words: [], wordTimestampsAvailable: false });
assert.equal(missingTimestamps.status, 'missing_word_timestamps');
assert.equal(missingTimestamps.content, null, '没有字级时间就不生成字幕，不伪造均分时间');

const generated = srtForSample({ sampleId: 'V01', engine: 'engine-a', words });
assert.equal(generated.status, 'generated');
assert.equal(generated.cueCount, 2);
assert.match(generated.content!, /^1\n00:00:00,000 --> /u);

console.log('离线实验纯逻辑：归一化、字错率、专词/数字差错、口令命中、SRT 全部通过');
