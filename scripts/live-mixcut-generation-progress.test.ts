// 制作进度摘要的四类数量（配镜 / 制作 / 待补 / 就绪）是界面「一行数量」的唯一来源，
// 这里只测归并规矩本身：状态与阶段决定落哪一类，四类之和必须等于总条数。
import assert from 'node:assert/strict';

const { summarizeFormulaGeneration } = await import('../lib/live-mixcut/formula/progress.ts');
type Items = Parameters<typeof summarizeFormulaGeneration>[0];

function item(phase: string, status: Items[number]['status']): Items[number] {
  return { planId: `${phase}:${status}`, scriptNumber: '1', copyIndex: 1, phase, status, detail: '', retryTaskId: null };
}

// 与规格「进度、预览与人工决定」表一致：还在逐句找画面算配镜，配镜定了之后
// 排时间、配音、过制作检查都算制作，等人补齐或重试算待补，能审片算就绪。
const items: Items = [
  item('选片', 'pending'),
  item('选片', 'running'),
  item('生成配音', 'running'),
  item('等待下一阶段', 'pending'),
  item('核对原声', 'needs_attention'),
  item('待审片', 'ready'),
];
const counts = summarizeFormulaGeneration(items);
assert.deepEqual(counts, { matching: 2, producing: 2, needsReview: 1, ready: 1 });
assert.equal(counts.matching + counts.producing + counts.needsReview + counts.ready, items.length,
  '四类数量之和必须等于本次请求的总条数，不能有既没归配镜也没归制作的漏项');

const empty = summarizeFormulaGeneration([]);
assert.deepEqual(empty, { matching: 0, producing: 0, needsReview: 0, ready: 0 }, '零条时不显示任何数量');

// 「待补」先取现有缺口与需处理的并集：只要有缺口或需处理，就不能再算作制作中。
const gaps: Items = [item('选片', 'needs_attention'), item('检查画面、声音与包装', 'needs_attention')];
assert.deepEqual(summarizeFormulaGeneration(gaps), { matching: 0, producing: 0, needsReview: 2, ready: 0 });

console.log('制作进度四类数量：配镜/制作/待补/就绪归并与总和守恒通过');
