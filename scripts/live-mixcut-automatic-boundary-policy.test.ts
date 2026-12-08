import assert from 'node:assert/strict';
import { readBoundaryFilmingCommands, resolveAutomaticVideoBoundary, AUTOMATIC_VIDEO_BOUNDARY_METHOD,
  type FilmingCommand } from '../lib/media-core/effective-boundary-policy.ts';
const US = 1_000_000;
const word = (text: string, start: number, end: number): FilmingCommand => ({ text, startUs: Math.round(start * US), endUs: Math.round(end * US) });
const range = (words: FilmingCommand[] = [], text = words.map(item => item.text).join(' '), duration = 10, plannedLine?: string) =>
  resolveAutomaticVideoBoundary({ durationUs: Math.round(duration * US), plannedLine,
    speech: { status: 'transcribed', text, words } });
const bounds = (boundary: ReturnType<typeof range>) => [boundary.startUs, boundary.endUs];
assert.deepEqual(bounds(range()), [US, 9 * US]);
const both = range([word('321action', 0.2, 1.8), word('产品展示', 3, 7), word('OK cut', 8.4, 8.8)]);
assert.deepEqual(bounds(both), [1_800_000, 8_400_000]);
assert.equal(both.policy?.method, AUTOMATIC_VIDEO_BOUNDARY_METHOD);
assert.equal(both.policy?.startSource, 'command');
assert.equal(both.policy?.endSource, 'command');
assert.deepEqual(bounds(range([word('action', 0.2, 0.6)])), [600_000, 9 * US], '口令覆盖该端，不能再裁 1 秒');
assert.deepEqual(bounds(range([word('cut', 9.4, 9.8)])), [US, 9_400_000]);
const split = range([word('3', 0.2, 0.4), word('2', 0.6, 0.8), word('1', 1, 1.2), word('ACTION!', 1.4, 1.8),
  word('台词', 3, 7), word('OK,', 8.4, 8.5), word('CUT!', 8.6, 8.8)]);
assert.deepEqual(bounds(split), [1_800_000, 8_400_000]);
assert.match(split.policy!.endCommand!.text, /^OK/);
assert.deepEqual(bounds(range([word('三', 0.2, 0.4), word('二', 0.6, 0.8), word('一', 1, 1.2), word('开始', 1.4, 1.8),
  word('停机', 8.4, 8.8)])), [1_800_000, 8_400_000]);
assert.deepEqual(bounds(range([word('好舒服', 0.1, 0.8), word('OK', 9.2, 9.6)])), [US, 9_200_000],
  '孤立成句的 OK 现在作为停拍口令');
const joinedOkay = [word('系', 0.79, 0.91), word('啦', 1.03, 1.11), word('OK', 8.59, 9.07), word('come', 9.15, 9.27)];
assert.deepEqual(readBoundaryFilmingCommands({ status: 'transcribed', text: '系啦。OK, come.', words: joinedOkay }, 9_270_000, ''),
  { valid: true, start: null, end: null }, 'G06 的 ASR 逗号不能把连读的 OK 变成停拍口令');
assert.deepEqual(bounds(range([word('good', 8.3, 8.5), word('OK', 8.58, 8.7)], 'good, OK.')), [US, 9 * US],
  '前面紧接一句话的 OK 仍属于普通应答');
assert.deepEqual(bounds(range([word('产品展示', 3, 7), word('OK', 8.4, 8.5), word('cut', 8.6, 8.8)], '产品展示。OK, cut.')),
  [US, 8_400_000], '连续的完整 OK cut 按停拍处理');
assert.deepEqual(bounds(range([word('好', 0.1, 0.4), word('可以', 0.6, 0.9)])), [US, 9 * US],
  '普通「好」「可以」仍不能单独成为口令');
assert.deepEqual(bounds(range([word('三', 0.2, 0.4), word('二', 0.6, 0.8), word('一', 1, 1.2), word('开', 1.4, 1.8)])),
  [1_800_000, 9 * US], '「三二一开」是完整开拍口令');
assert.deepEqual(bounds(range([word('三', 0.2, 0.4), word('二', 0.6, 0.8), word('一', 1, 1.2), word('来', 1.4, 1.8)])),
  [1_800_000, 9 * US], '「三二一来」是完整开拍口令');
assert.deepEqual(bounds(range([word('三秒走', 0.2, 1.0)])), [1_000_000, 9 * US],
  '「三秒走」是「三二一走」的常见误听');
assert.deepEqual(bounds(range([word('三二一嚟', 0.2, 1.0)])), [1_000_000, 9 * US],
  '「嚟」是粤语「来」，也是完整开拍口令');
assert.deepEqual(bounds(range([word('321', 0.1, 0.9), word('走', 0.9, 1.4), word('好', 6.2, 6.5), word('卡', 6.6, 6.8)], '321，走！好卡。')),
  [1_400_000, 6_200_000], '「好卡」连读也识别为完整停拍口令');
assert.deepEqual(bounds(range([word('二一走', 0.2, 1.0), word('好的卡', 8.0, 8.6)], '二一走。好的卡。')),
  [1_000_000, 8_000_000], '开头漏录「3」的「二一走」与「好的卡」都识别为完整口令');
assert.deepEqual(bounds(range([word('321ZOU', 0.2, 1.2), word('好卡', 7.5, 8.0)], '321ZOU. 好卡。')),
  [1_200_000, 7_500_000], 'ASR 拼成字母的「321ZOU」也识别为开拍口令');
assert.deepEqual(bounds(range([word('321', 0.2, 0.9), word('走', 0.9, 1.3), word('好看', 7.5, 8.0)], '321，走！好看。')),
  [1_300_000, 9 * US], '「好看」不误判为停拍口令');
const retake = range([
  word('三', 0.29, 0.49), word('二', 0.57, 0.69), word('一', 0.73, 0.89), word('开', 0.89, 1.09),
  word('三', 2.81, 2.97), word('二', 3.01, 3.13), word('一', 3.13, 3.29), word('来', 3.41, 3.45),
]);
assert.deepEqual(bounds(retake), [3_450_000, 9 * US],
  '第一次口令没开成、不停机再喊一次时，取最后一次开拍口令');
const retakeWithStop = range([
  word('三二一开', 0.89, 1.09),
  word('三二一开始', 3.41, 3.85),
  word('台词', 4, 6),
  word('OK cut', 8.4, 8.8),
], '三二一开。三二一开始！台词。OK cut。');
assert.deepEqual(bounds(retakeWithStop), [3_850_000, 8_400_000],
  '多次开拍口令时，入点取停拍口令之前最后一次');
assert.deepEqual(bounds(range([word('action', 0.2, 0.6), word('camera', 0.6, 0.9), word('cutting', 9, 9.4)], 'action camera cutting')), [US, 9 * US]);
assert.deepEqual(bounds(range([word('321action', 0.2, 1.8)], '321action', 10, '321 action 是产品的名称')), [US, 9 * US]);
assert.deepEqual(bounds(range([word('321action产品展示', 0.2, 3)])), [US, 9 * US], '没有逐词时间不能猜口令结束点');
const long = [word('action', 0.2, 0.8), ...Array.from({ length: 50 }, (_, i) => word('展示', 2 + i * 0.1, 2.05 + i * 0.1)), word('OKcut', 8.4, 8.8)];
assert.deepEqual(bounds(range(long)), [800_000, 8_400_000], '中间台词多也不能漏掉结尾口令');
for (const words of [[word('action', -1, 1)], [word('cut', 9, 11)], [word('action', 2, 1)],
  [word('action', 1, 2), word('cut', 1.5, 2.5)], [{ text: 'action', startUs: NaN, endUs: US }]]) {
  const boundary = range(words);
  assert.deepEqual(bounds(boundary), [US, 9 * US]);
  assert.equal(boundary.policy?.audioStatus, 'invalid_timestamps');
}
for (const duration of [0, 1, 2, 2.5]) {
  assert.equal(range([], '', duration).status, 'incomplete');
  assert.deepEqual(bounds(range([], '', duration)), [null, null], '短片不补全片');
}
assert.deepEqual(bounds(range([], '', 2.52)), [US, 1_520_000]);
assert.equal(range([word('action', 0, 1.001), word('cut', 1.521, 1.8)], '', 3).status, 'incomplete', '至少保留 13 个完整帧');
assert.equal(resolveAutomaticVideoBoundary({ durationUs: 10 * US, audioStatus: 'unconfigured' }).policy?.audioStatus, 'unconfigured');
console.log('automatic policy: default/both/one-sided/split/Chinese/false positives/timestamps/short/full frames passed');
