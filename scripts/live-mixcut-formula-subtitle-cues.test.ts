import assert from 'node:assert/strict';
import { groupFormulaSubtitleWords } from '../lib/live-mixcut/formula/subtitle-cues.ts';

// 字幕显示不带逗号、句号、问号；数字里的点保留。
const cues = groupFormulaSubtitleWords([
  { id: 'w1', text: '就怕', sourceInUs: 0, sourceOutUs: 300_000 },
  { id: 'w2', text: '才坐几年，', sourceInUs: 300_000, sourceOutUs: 900_000 },
  { id: 'w3', text: '框架晃动嘎吱响。', sourceInUs: 900_000, sourceOutUs: 2_000_000 },
  { id: 'w4', text: '厚', sourceInUs: 2_000_000, sourceOutUs: 2_200_000 },
  { id: 'w5', text: '1.4mm', sourceInUs: 2_200_000, sourceOutUs: 2_800_000 },
]);
assert.equal(cues.length, 3);
assert.equal(cues[0].text, '就怕才坐几年');
assert.equal(cues[1].text, '框架晃动嘎吱响');
assert.equal(cues[2].text, '厚1.4mm', '数字里的点不被当成句号删掉');
console.log('live-mixcut-formula-subtitle-cues: 字幕去标点、保留数字小数点通过');

// 长句按 12 字切开；最后一段不能只剩一两个字。
const longCue = groupFormulaSubtitleWords([
  { id: 'a1', text: '预算', sourceInUs: 0, sourceOutUs: 200_000 },
  { id: 'a2', text: '少', sourceInUs: 200_000, sourceOutUs: 300_000 },
  { id: 'a3', text: '又', sourceInUs: 300_000, sourceOutUs: 400_000 },
  { id: 'a4', text: '想买', sourceInUs: 400_000, sourceOutUs: 600_000 },
  { id: 'a5', text: '真皮', sourceInUs: 600_000, sourceOutUs: 800_000 },
  { id: 'a6', text: '沙发', sourceInUs: 800_000, sourceOutUs: 1_000_000 },
  { id: 'a7', text: '的', sourceInUs: 1_000_000, sourceOutUs: 1_100_000 },
  { id: 'a8', text: '机会', sourceInUs: 1_100_000, sourceOutUs: 1_300_000 },
  { id: 'a9', text: '来了', sourceInUs: 1_300_000, sourceOutUs: 1_500_000 },
]);
assert.ok(longCue.every(cue => [...cue.text].length <= 14), '每条字幕不超过 14 字');
assert.ok([...longCue.at(-1)!.text].length >= 4, '最后一条不能是「来了」这种两字孤行');
console.log('live-mixcut-formula-subtitle-cues: 长句切分与防孤行通过');
