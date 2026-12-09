import assert from 'node:assert/strict';
import { parseJsonResponse } from '../lib/script-providers/openai-compatible.ts';

// 模型偶尔把裸换行写进 JSON 字符串；解析器要能修复，而不是让整次调用失败。
const raw = '```json\n{"quote": "豪横大 开张牛皮\n拒绝边角料拼接", "ok": true}\n```';
const parsed = parseJsonResponse<{ quote: string; ok: boolean }>(raw, '测试供应商');
assert.equal(parsed.ok, true);
assert.equal(parsed.quote, '豪横大 开张牛皮\n拒绝边角料拼接');

// 正常 JSON 不受影响。
assert.deepEqual(parseJsonResponse('{"a":1}', '测试供应商'), { a: 1 });

// 持久化错误只包含本地诊断。
const invalid = (() => {
  try {
    parseJsonResponse('{not json https://cos.example.com/a.jpg?q-signature=SECRET&x-cos-security-token=TOKEN '
      + '"url":"data:image/jpeg;base64,QUJD" 说明\n  换行', '测试供应商');
    return null;
  } catch (error) {
    return error as Error;
  }
})();
assert.ok(invalid instanceof Error, '坏 JSON 必须抛错');
assert.match(invalid.message, /无效 JSON/);
assert.doesNotMatch(invalid.message, /cos\.example\.com|SECRET|TOKEN|QUJD|说明|换行/,
  '持久化错误不得回显模型正文或凭证');

const markup = { summary: '原声中有 <think>mark</think> 和 ```text' };
assert.deepEqual(parseJsonResponse('说明：' + JSON.stringify(markup), '测试供应商'), markup);
const scalar = '[字幕] ' + markup.summary;
assert.equal(parseJsonResponse('<think>推理</think>\n```json\n' + JSON.stringify(scalar) + '\n```', '测试供应商'), scalar);
assert.throws(() => parseJsonResponse('{"folders":["hook"],"summary":"unfinished', '测试供应商',
  { finishReason: 'length' }), /截断/);

// ── 护栏 1：思考标签（大小写、thinking 变体、未闭合尾部）──
assert.deepEqual(parseJsonResponse('<THINK>先想想</THINK>{"a":1}', '测试供应商'), { a: 1 });
assert.deepEqual(parseJsonResponse('<Think>先想想</Think>\n{"a":1}', '测试供应商'), { a: 1 });
assert.deepEqual(parseJsonResponse('<thinking>推理</thinking>{"a":1}', '测试供应商'), { a: 1 });
// 未闭合的尾部思考块：只有开标签时正文不可信，仍按无效 JSON 报错。
assert.throws(() => parseJsonResponse('<think>只有思考没有正文', '测试供应商'), /无效 JSON/);
// 未闭合标签在 JSON 之前：同样拒绝，不能把思考过程当正文。
assert.throws(() => parseJsonResponse('<think>\n{"a":1}', '测试供应商'), /无效 JSON/);
// 未闭合标签在 JSON 之后：只剥尾部噪音，JSON 保留。
assert.deepEqual(parseJsonResponse('{"a":1}<think>尾部未闭合思考', '测试供应商'), { a: 1 });

// ── 护栏 1：Markdown 围栏（任意位置、未闭合、带语言名）──
assert.deepEqual(parseJsonResponse('说明如下：\n```json\n{"a":"b"}\n```\n以上', '测试供应商'), { a: 'b' });
assert.deepEqual(parseJsonResponse('<thinking>a</thinking>\n```JSON\n{"a":"b"}\n```\n以上', '测试供应商'), { a: 'b' });
assert.deepEqual(parseJsonResponse('```\n{"a":1}\n```', '测试供应商'), { a: 1 });
// 围栏未闭合：剥掉开标记后仍能提取。
assert.deepEqual(parseJsonResponse('```json\n{"a":1}', '测试供应商'), { a: 1 });

// ── 护栏 1：前后说明文字 + 字符串内括号/转义引号 ──
const quoted = parseJsonResponse<{ q: string; n: number[][] }>(
  '说明文字 {"q":"a{b}c\\"d","n":[1,[2]]} 后续说明', '测试供应商');
assert.equal(quoted.q, 'a{b}c"d');
assert.deepEqual(quoted.n, [1, [2]]);

// 首个顶层数组；字符串里的括号与转义引号不参与平衡。
assert.deepEqual(
  parseJsonResponse<unknown[]>('前缀 [1,2,{"a":"]"}] 后缀', '测试供应商'),
  [1, 2, { a: ']' }],
);
// 说明文字里的方括号不是 JSON：跳过它，继续找真正的顶层对象。
assert.deepEqual(parseJsonResponse('参考 [注意] 结果 {"a":1} 结束', '测试供应商'), { a: 1 });

// ── 护栏 3：finish_reason=length + 解析失败 → 截断诊断 ──
const truncation = (() => {
  try {
    return parseJsonResponse('{"summary":"半截', '测试供应商', { finishReason: 'length', maxTokens: 16384 });
  } catch (error) {
    return error as Error;
  }
})();
assert.ok(truncation instanceof Error, '截断必须抛错');
assert.match(truncation.message, /截断/);
assert.match(truncation.message, /最大输出 Token/);
assert.match(truncation.message, /16384/);
assert.doesNotMatch(truncation.message, /无效 JSON/, '截断不能退化成含糊的无效 JSON');

// 解析成功时 length 不报错：有些模型给完整 JSON 之后才置 length。
assert.deepEqual(parseJsonResponse('{"a":1}', '测试供应商', { finishReason: 'length' }), { a: 1 });
// 其它 finish_reason 仍按无效 JSON 报错。
assert.throws(() => parseJsonResponse('{not json', '测试供应商', { finishReason: 'stop' }), /无效 JSON/);

console.log('script-provider-json-repair: 裸控制字符、思考标签、围栏、括号平衡与截断诊断通过');
