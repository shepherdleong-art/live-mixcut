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
