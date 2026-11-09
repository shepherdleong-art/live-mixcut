import assert from 'node:assert/strict';
import { parseJsonResponse } from '../lib/script-providers/openai-compatible.ts';

// 模型偶尔把裸换行写进 JSON 字符串；解析器要能修复，而不是让整次调用失败。
const raw = '```json\n{"quote": "豪横大 开张牛皮\n拒绝边角料拼接", "ok": true}\n```';
const parsed = parseJsonResponse<{ quote: string; ok: boolean }>(raw, '测试供应商');
assert.equal(parsed.ok, true);
assert.equal(parsed.quote, '豪横大 开张牛皮\n拒绝边角料拼接');

// 正常 JSON 不受影响。
assert.deepEqual(parseJsonResponse('{"a":1}', '测试供应商'), { a: 1 });

// 真正的坏 JSON 仍按原样报错，并带原始回复片段。
assert.throws(() => parseJsonResponse('{not json', '测试供应商'), /无效 JSON/);

console.log('script-provider-json-repair: 裸控制字符修复、正常 JSON 与坏 JSON 通过');
