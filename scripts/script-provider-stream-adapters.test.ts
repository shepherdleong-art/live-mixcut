import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { completeAnthropicMessagesJson } from '../lib/script-providers/anthropic-messages.ts';
import {
  ProviderDiagnosticError,
  createProviderEmptyOutputError,
  createProviderHttpError,
  normalizeProviderError,
} from '../lib/script-providers/error-diagnostics.ts';
import { geminiNativeCall } from '../lib/script-providers/gemini-native.ts';
import { completeOpenAiCompatibleJson } from '../lib/script-providers/openai-compatible.ts';
import { completeOpenAiResponsesJson } from '../lib/script-providers/openai-responses.ts';
import type { ProviderConfig } from '../lib/script-providers/types.ts';
import type { ScriptProviderRuntimeConfig } from '../lib/script-providers/config.ts';

register('./typescript-extension-loader.mjs', import.meta.url);
const budgetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'script-provider-budgets-'));
process.env.LIVE_MIXCUT_DATA_ROOT = budgetRoot;
const { closeDb, getDb } = await import('../lib/db.ts');
const { resolveTextJsonModel } = await import('../lib/media-core/adapters/text-json.ts');
const { resolveSellingPointModel } = await import('../lib/live-mixcut/viral/extract-model.ts');
const { geminiCompleteJson } = await import('../lib/script-providers/gemini.ts');

const encoder = new TextEncoder();

const config: ProviderConfig = {
  id: 'qwen',
  name: 'Qwen',
  apiStyle: 'openai-compatible',
  keyEnv: 'QWEN_API_KEY',
  baseUrlEnv: 'QWEN_BASE_URL',
  modelEnv: 'QWEN_MODEL',
  defaultModel: 'qwen3.6-max-preview',
  defaultBaseUrl: 'https://chat.example/v1',
  maxTokens: 4096,
};

const runtime: ScriptProviderRuntimeConfig = {
  id: 'qwen',
  name: 'Qwen',
  apiStyle: 'openai-compatible',
  baseUrl: 'https://chat.example/v1',
  apiKey: 'key',
  model: 'qwen3.6-max-preview',
  maxTokens: 4096,
  enabled: true,
  configured: true,
  missing: [],
  hasApiKey: true,
  supportsVision: true,
  visionCostPerRequest: 0,
  executionScope: 'external',
};

const anthropicConfig: ProviderConfig = {
  id: 'kimi',
  name: 'Kimi',
  apiStyle: 'anthropic-messages',
  keyEnv: 'KIMI_API_KEY',
  baseUrlEnv: 'KIMI_BASE_URL',
  modelEnv: 'KIMI_MODEL',
  defaultModel: 'kimi-k3',
  defaultBaseUrl: 'https://anthropic.example/v1',
  maxTokens: 4096,
};

const anthropicRuntime: ScriptProviderRuntimeConfig = {
  id: 'kimi',
  name: 'Kimi',
  apiStyle: 'anthropic-messages',
  baseUrl: 'https://anthropic.example/v1',
  apiKey: 'key',
  model: 'kimi-k3',
  maxTokens: 4096,
  enabled: true,
  configured: true,
  missing: [],
  hasApiKey: true,
  supportsVision: true,
  visionCostPerRequest: 0,
  executionScope: 'external',
};

const responsesConfig: ProviderConfig = {
  id: 'gpt',
  name: 'GPT',
  apiStyle: 'openai-responses',
  keyEnv: 'GPT_API_KEY',
  baseUrlEnv: 'GPT_BASE_URL',
  modelEnv: 'GPT_MODEL',
  defaultModel: 'gpt-5.5',
  defaultBaseUrl: 'https://responses.example/v1',
  maxTokens: 4096,
};

const responsesRuntime: ScriptProviderRuntimeConfig = {
  id: 'gpt',
  name: 'GPT',
  apiStyle: 'openai-responses',
  baseUrl: 'https://responses.example/v1',
  apiKey: 'key',
  model: 'gpt-5.5',
  maxTokens: 4096,
  enabled: true,
  configured: true,
  missing: [],
  hasApiKey: true,
  supportsVision: true,
  visionCostPerRequest: 0,
  executionScope: 'external',
};

const geminiConfig: ProviderConfig = {
  id: 'gemini',
  name: 'Gemini',
  apiStyle: 'native-gemini',
  keyEnv: 'GEMINI_API_KEY',
  baseUrlEnv: 'GEMINI_BASE_URL',
  modelEnv: 'GEMINI_MODEL',
  defaultModel: 'gemini-3.5-flash',
  defaultBaseUrl: 'https://gemini.example',
  maxTokens: 8192,
};

const geminiRuntime: ScriptProviderRuntimeConfig = {
  ...responsesRuntime,
  id: 'gemini',
  name: 'Gemini',
  apiStyle: 'native-gemini',
  baseUrl: 'https://gemini.example',
  model: 'gemini-3.5-flash',
  maxTokens: 8192,
};

async function caughtError(promise: Promise<unknown>): Promise<ProviderDiagnosticError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ProviderDiagnosticError, `expected ProviderDiagnosticError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected provider call to reject');
}

function streamResponse(chunks: string[]): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const originalFetch = globalThis.fetch;
const textChunks = [
  'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"think"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"{\\"ok\\":"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"true}"}}]}\n\n',
  'data: {"choices":[],"usage":{"total_tokens":12}}\n\n',
  'data: [DONE]\n\n',
];

const anthropicChunks = [
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"reason "}}\n\n',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\\"ok\\":"}}\n\n',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"true}"}}\n\n',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
  'data: {"type":"message_stop"}\n\n',
];

try {
  // 供应商错误必须先形成可判定的本地类别；上游正文只用于本地识别，不能回显。
  {
    const upstreamSecret = 'prompt=原声台词 key=private-key url=https://signed.example/private';
    for (const body of [
      JSON.stringify({ error: { code: 400001, message: upstreamSecret } }),
      JSON.stringify({ error: { code: '400001', message: upstreamSecret } }),
      JSON.stringify({ error: { message: 'request parameters are malformed', detail: upstreamSecret } }),
    ]) {
      const error = createProviderHttpError({
        status: 400,
        body,
        executionScope: 'company',
        providerName: 'Qwen',
      });
      assert.equal(error.category, 'company_gateway_rejected');
      assert.equal(error.httpStatus, 400);
      assert.match(error.message, /400001/);
      assert.match(error.message, /上游网关拒绝请求/);
      assert.equal(error.message.includes(upstreamSecret), false);
      assert.equal(JSON.stringify(error).includes('原声台词'), false);
    }

    const external = createProviderHttpError({
      status: 400,
      body: JSON.stringify({ error: { code: '400001', message: 'request parameters are malformed' } }),
      executionScope: 'external',
      providerName: 'Qwen',
    });
    assert.notEqual(external.category, 'company_gateway_rejected', '外部直连不得误判为公司网关');

    const quota = createProviderHttpError({
      status: 429,
      body: JSON.stringify({ error: { code: 'insufficient_quota', message: upstreamSecret } }),
      executionScope: 'company',
      providerName: 'DeepSeek',
    });
    assert.equal(quota.category, 'quota_exceeded');
    assert.equal(quota.message.includes(upstreamSecret), false);

    const rateLimit = createProviderHttpError({
      status: 429,
      body: JSON.stringify({ error: { message: upstreamSecret } }),
      executionScope: 'company',
      providerName: 'DeepSeek',
    });
    assert.equal(rateLimit.category, 'rate_limited');
    assert.equal(rateLimit.message.includes(upstreamSecret), false);
    assert.equal(createProviderHttpError({
      status: 429, body: JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Too many tokens per minute' } }),
    }).category, 'rate_limited');
    assert.equal(createProviderHttpError({
      status: 400, executionScope: 'company', body: JSON.stringify({ request_id: '400001', error: { message: 'Bad input' } }),
    }).category, 'unsupported_parameter');

    const specificParameter = createProviderHttpError({
      status: 400,
      body: JSON.stringify({ error: { code: 400001, message: 'temperature is not supported' } }),
      executionScope: 'company',
      providerName: 'Qwen',
    });
    assert.equal(specificParameter.category, 'unsupported_parameter', '更具体的参数原因优先于 400001');

    const embeddedStatus = createProviderHttpError({
      status: 400,
      body: JSON.stringify({ error: { status: 429, code: 400001 } }),
      executionScope: 'company',
      providerName: 'Qwen',
    });
    assert.equal(embeddedStatus.category, 'company_gateway_rejected', '正文数字不能冒充真实 HTTP 状态');
    assert.equal(embeddedStatus.httpStatus, 400);

    const genericCompanyBody = JSON.stringify({
      error: { code: 400001, type: 'invalid_request_error', message: 'request parameters are malformed' },
    });
    const genericCompany = createProviderHttpError({
      status: 400,
      body: genericCompanyBody,
      executionScope: 'company',
      providerName: 'Qwen',
    });
    assert.equal(genericCompany.category, 'company_gateway_rejected',
      '通用 invalid_request_error 不能把公司 400001 提前判成参数错误');

    const statusMatrix: Array<[number, string]> = [
      [401, 'auth_failed'],
      [403, 'auth_failed'],
      [404, 'model_not_found'],
      [402, 'quota_exceeded'],
      [429, 'rate_limited'],
      [408, 'timeout'],
      [504, 'timeout'],
      [500, 'server_error'],
      [503, 'server_error'],
      [451, 'content_rejected'],
    ];
    for (const [status, expected] of statusMatrix) {
      const error = createProviderHttpError({
        status,
        body: genericCompanyBody,
        executionScope: 'company',
        providerName: 'Qwen',
      });
      assert.equal(error.category, expected, `HTTP ${status} 的具体状态优先于公司 400001`);
    }

    const externalGeneric = createProviderHttpError({
      status: 400,
      body: genericCompanyBody,
      executionScope: 'external',
      providerName: 'Qwen',
    });
    assert.notEqual(externalGeneric.category, 'company_gateway_rejected',
      '外部直连的同一 400001 文案不得误判为公司网关');

    const parameterWithGenericType = createProviderHttpError({
      status: 400,
      body: JSON.stringify({
        error: { code: 400001, type: 'invalid_request_error', param: 'temperature', message: 'invalid value' },
      }),
      executionScope: 'company',
      providerName: 'Qwen',
    });
    assert.equal(parameterWithGenericType.category, 'unsupported_parameter',
      '明确 param 仍优先于公司 400001 和通用错误类型');
  }

  // 四类适配器的 HTTP / 流式错误路径都必须抛本地类别，正文与任意异常不得外泄。
  {
    const secret = 'prompt=原声台词 key=private-key url=https://signed.example/private';
    const companyRuntime = { ...runtime, executionScope: 'company' as const };

    globalThis.fetch = async () => new Response(JSON.stringify({
      error: { code: 400001, message: `request parameters are malformed ${secret}` },
    }), { status: 400 });
    const compatibleHttp = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, companyRuntime));
    assert.equal(compatibleHttp.category, 'company_gateway_rejected');
    assert.equal(compatibleHttp.message.includes(secret), false);

    globalThis.fetch = async () => streamResponse([
      `data: ${JSON.stringify({ error: { code: '400001', message: secret } })}\n\n`,
    ]);
    const compatibleStream = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, companyRuntime));
    assert.equal(compatibleStream.category, 'company_gateway_rejected');
    assert.equal(compatibleStream.message.includes(secret), false);

    globalThis.fetch = async () => new Response(JSON.stringify({
      error: { code: 'insufficient_quota', message: secret },
    }), { status: 429 });
    const responsesHttp = await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, responsesRuntime));
    assert.equal(responsesHttp.category, 'quota_exceeded');
    assert.equal(responsesHttp.message.includes(secret), false);

    globalThis.fetch = async () => streamResponse([
      `data: ${JSON.stringify({ type: 'error', error: { code: 'rate_limit_exceeded', message: secret } })}\n\n`,
    ]);
    const responsesStream = await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, responsesRuntime));
    assert.equal(responsesStream.category, 'rate_limited');
    assert.equal(responsesStream.message.includes(secret), false);
    globalThis.fetch = async () => streamResponse(['data: {"type":"error","error":"Too Many Requests"}\n\n']);
    assert.equal((await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, responsesRuntime))).category, 'rate_limited');

    globalThis.fetch = async () => new Response(JSON.stringify({
      type: 'error', error: { type: 'authentication_error', message: secret },
    }), { status: 401 });
    const anthropicHttp = await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, anthropicRuntime));
    assert.equal(anthropicHttp.category, 'auth_failed');
    assert.equal(anthropicHttp.message.includes(secret), false);

    globalThis.fetch = async () => streamResponse([
      `data: ${JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: secret } })}\n\n`,
    ]);
    const anthropicStream = await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, anthropicRuntime));
    assert.equal(anthropicStream.category, 'rate_limited');
    assert.equal(anthropicStream.message.includes(secret), false);

    globalThis.fetch = async () => new Response(JSON.stringify({
      error: { code: 451, status: 'PERMISSION_DENIED', message: secret },
    }), { status: 451 });
    const geminiHttp = await caughtError(geminiNativeCall(geminiConfig, 'prompt', geminiRuntime, {}));
    assert.equal(geminiHttp.category, 'content_rejected');
    assert.equal(geminiHttp.message.includes(secret), false);

    globalThis.fetch = async () => {
      throw new Error(`普通中文台词 ${secret}`);
    };
    const unknown = await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, responsesRuntime));
    assert.equal(unknown.category, 'unknown');
    assert.equal(unknown.message, '上游未提供可安全识别的原因');
    assert.equal(unknown.message.includes('普通中文台词'), false);
    assert.equal(normalizeProviderError(new TypeError('普通中文台词')).category, 'unknown');
  }

  // 输出侧失败也必须给 02/03/04 可复用的稳定类别，并保持 SSE 载荷不外泄。
  {
    const outputRuntime = { ...runtime, model: 'output-category-model', baseUrl: 'https://output.example/v1' };
    assert.equal(createProviderEmptyOutputError({
      providerName: 'Qwen', finishReason: 'content_filter',
    }).category, 'content_rejected');
    assert.equal(createProviderEmptyOutputError({
      providerName: 'Qwen', finishReason: 'max_tokens', maxTokens: 2048,
    }).category, 'output_truncated');
    assert.equal(createProviderEmptyOutputError({
      providerName: 'Qwen', reasoning: '只有思考',
    }).category, 'reasoning_only');
    assert.equal(createProviderEmptyOutputError({
      providerName: 'Qwen',
    }).category, 'empty_response');

    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '' } }] });
    assert.equal((await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime))).category, 'empty_response');

    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '{"half":' }, finish_reason: 'content_filter' }],
    });
    const compatibleContentFilter = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime));
    assert.equal(compatibleContentFilter.category, 'content_rejected',
      '非流式 content_filter 必须终止为内容审核拒绝');
    assert.doesNotMatch(compatibleContentFilter.message, /无效 JSON/);

    const refusal = '上游拒绝原文';
    globalThis.fetch = async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: null, refusal } }] });
    const refused = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime));
    assert.equal(refused.category, 'content_rejected');
    assert.ok(!refused.message.includes(refusal));
    globalThis.fetch = async () => streamResponse(['data: {"type":"response.refusal.delta","delta":"refused"}\n\n']);
    assert.equal((await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, responsesRuntime))).category, 'content_rejected');
    globalThis.fetch = async () => Response.json({ content: [{ type: 'text', text: '{"partial":true}' }], stop_reason: 'refusal' });
    assert.equal((await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, anthropicRuntime))).category, 'content_rejected');
    globalThis.fetch = async () => Response.json({ content: [{ type: 'thinking', thinking: '原始推理' }], stop_reason: 'end_turn' });
    assert.equal((await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, anthropicRuntime))).category, 'reasoning_only');

    globalThis.fetch = async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"{\\"half\\":"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const compatibleContentFilterStream = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, outputRuntime));
    assert.equal(compatibleContentFilterStream.category, 'content_rejected',
      '流式 content_filter 必须终止为内容审核拒绝');
    assert.doesNotMatch(compatibleContentFilterStream.message, /无效 JSON/);

    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '', reasoning_content: '只有思考' } }],
    });
    assert.equal((await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime))).category, 'reasoning_only');

    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: 'not-json' } }] });
    assert.equal((await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime))).category, 'invalid_json');

    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '{"half":' }, finish_reason: 'length' }],
    });
    assert.equal((await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user',
    }, outputRuntime))).category, 'output_truncated');

    const streamSecret = 'prompt=原声台词 key=private-key url=https://signed.example/private';
    globalThis.fetch = async () => streamResponse([`data: {not-json ${streamSecret}}\n\n`]);
    const compatibleInvalidStream = await caughtError(completeOpenAiCompatibleJson(config, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, outputRuntime));
    assert.equal(compatibleInvalidStream.category, 'invalid_json');
    assert.equal(compatibleInvalidStream.message.includes(streamSecret), false);

    globalThis.fetch = async () => streamResponse([`data: {not-json ${streamSecret}}\n\n`]);
    const responsesInvalidStream = await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, { ...responsesRuntime, model: 'responses-invalid-stream' }));
    assert.equal(responsesInvalidStream.category, 'invalid_json');
    assert.equal(responsesInvalidStream.message.includes(streamSecret), false);

    globalThis.fetch = async () => streamResponse([`data: {not-json ${streamSecret}}\n\n`]);
    const anthropicInvalidStream = await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, { ...anthropicRuntime, model: 'anthropic-invalid-stream' }));
    assert.equal(anthropicInvalidStream.category, 'invalid_json');
    assert.equal(anthropicInvalidStream.message.includes(streamSecret), false);

    globalThis.fetch = async () => streamResponse([
      'data: {"type":"response.output_text.delta","delta":"{\\"half\\":"}\n\n',
      'data: {"type":"response.completed","response":{"id":"fixture","status":"incomplete",' +
        '"incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
    ]);
    assert.equal((await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, { ...responsesRuntime, model: 'responses-truncated' }))).category, 'output_truncated');

    globalThis.fetch = async () => streamResponse([
      'data: {"type":"response.output_text.delta","delta":"{\\"half\\":"}\n\n',
      'data: {"type":"response.incomplete","response":{"id":"fixture","status":"incomplete",' +
        '"incomplete_details":{"reason":"content_filter"}}}\n\n',
    ]);
    assert.equal((await caughtError(completeOpenAiResponsesJson(responsesConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, { ...responsesRuntime, model: 'responses-content-filter' }))).category, 'content_rejected');

    globalThis.fetch = async () => streamResponse([
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"half\\":"}}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n',
    ]);
    assert.equal((await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user', stream: true,
    }, { ...anthropicRuntime, model: 'anthropic-truncated' }))).category, 'output_truncated');

    globalThis.fetch = async () => Response.json({
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"half":' }] } }],
    });
    assert.equal((await caughtError(geminiCompleteJson({
      systemPrompt: 'system', userPrompt: 'user',
    }, { ...geminiRuntime, model: 'gemini-truncated' }))).category, 'output_truncated');

    const geminiJson = () => geminiCompleteJson({ systemPrompt: 'system', userPrompt: 'user' }, geminiRuntime);
    for (const [response, expected] of [
      [{ candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'output_truncated'],
      [{ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: '{"partial":true}' }] } }] }, 'content_rejected'],
      [{ promptFeedback: { blockReason: 'BLOCKLIST' } }, 'content_rejected'],
      [{ candidates: [{ content: { parts: [{ thought: true, text: '原始推理' }] } }] }, 'reasoning_only'],
    ] as const) {
      globalThis.fetch = async () => Response.json(response);
      const failure = await caughtError(geminiJson());
      assert.equal(failure.category, expected);
      assert.doesNotMatch(failure.message, /原始推理/);
    }
    globalThis.fetch = async () => Response.json({
      candidates: [{ content: { parts: [{ thought: true, text: '原始推理' }, { text: '{"ok":' }, { text: 'true}' }] } }],
    });
    assert.deepEqual(await geminiJson(), { ok: true });

    globalThis.fetch = async () => new Response(
      '{not-json prompt=原声台词 key=private-key url=https://signed.example/private',
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const anthropicBadBody = await caughtError(completeAnthropicMessagesJson(anthropicConfig, {
      systemPrompt: 'system', userPrompt: 'user',
    }, { ...anthropicRuntime, model: 'anthropic-invalid-response-body' }));
    assert.equal(anthropicBadBody.category, 'invalid_json',
      'Anthropic 非流式响应体坏 JSON 必须分类为 invalid_json');
    assert.doesNotMatch(anthropicBadBody.message, /原声台词|private-key|signed\.example/);

    const geminiBadBody = await caughtError(geminiNativeCall(geminiConfig, 'prompt', {
      ...geminiRuntime, model: 'gemini-invalid-response-body',
    }, {}));
    assert.equal(geminiBadBody.category, 'invalid_json',
      'Gemini native 响应体坏 JSON 必须分类为 invalid_json');
  }

  // 共享文本入口与卖点三类调用都发送运行时有效上限；显式参数和默认超时优先。
  {
    const db = getDb();
    const updateBudget = (maxTokens: number) => {
      db.prepare(`UPDATE script_providers
        SET baseUrl=?, apiKey=?, model=?, maxTokens=?, enabled=1, supportsVision=1, executionScope='external'
        WHERE id='qwen'`).run('https://budget.example/v1', 'fixture-key', 'fixture-model', maxTokens);
    };
    const usage = { refType: 'provider-budget-test', refId: 'fixture' };
    const requestedBudgets: number[] = [];
    const requestedDelays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: Parameters<typeof setTimeout>[0], timeout?: number,
      ...args: unknown[]) => {
      if (typeof timeout === 'number') requestedDelays.push(timeout);
      return originalSetTimeout(handler, timeout, ...args);
    }) as typeof setTimeout;
    try {
      globalThis.fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body || '{}')) as { max_tokens?: number };
        requestedBudgets.push(Number(body.max_tokens));
        return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
      };

      updateBudget(2048);
      let textModel = await resolveTextJsonModel('qwen', usage);
      assert.deepEqual(await textModel.complete({ systemPrompt: 'system', userPrompt: 'user', signal: new AbortController().signal }),
        { ok: true });
      assert.equal(requestedBudgets.at(-1), 2048);
      assert.ok(requestedDelays.some(delay => delay >= 120_000), '共享文本默认超时至少 120000ms');

      updateBudget(16384);
      textModel = await resolveTextJsonModel('qwen', usage);
      await textModel.complete({ systemPrompt: 'system', userPrompt: 'user', signal: new AbortController().signal });
      assert.equal(requestedBudgets.at(-1), 16384);

      textModel = await resolveTextJsonModel('qwen', usage, { maxTokens: 777, timeoutMs: 12_345 });
      await textModel.complete({ systemPrompt: 'system', userPrompt: 'user', signal: new AbortController().signal });
      assert.equal(requestedBudgets.at(-1), 777);
      assert.ok(requestedDelays.includes(12_345), '显式超时必须覆盖默认值');
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }

    const sellingPointBudgets: number[] = [];
    const sellingPointDelays: number[] = [];
    const originalSellingPointSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: Parameters<typeof setTimeout>[0], timeout?: number,
      ...args: unknown[]) => {
      if (typeof timeout === 'number') sellingPointDelays.push(timeout);
      return originalSetTimeout(handler, timeout, ...args);
    }) as typeof setTimeout;
    try {
      globalThis.fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          max_tokens?: number;
          messages?: Array<{ content?: string | Array<{ type?: string; text?: string }> }>;
        };
        sellingPointBudgets.push(Number(body.max_tokens));
        const content = body.messages?.[1]?.content;
        const prompt = typeof content === 'string'
          ? content
          : content?.find(part => part.type === 'text')?.text ?? '';
        const task = (JSON.parse(prompt) as { task?: string }).task;
        const jsonCompletion = (value: unknown) => Response.json({
          choices: [{ message: { content: JSON.stringify(value) } }],
        });
        if (task === 'extract_detail_page_selling_points') {
          return jsonCompletion({
            productName: '测试产品', category: '测试品类', brand: '测试品牌',
            sellingPoints: [{
              title: '测试卖点', factText: '测试事实', evidenceQuote: '测试事实',
              tileRefs: ['tile_1'], limits: [], confidence: 'high',
            }],
          });
        }
        if (task === 'visual_evidence_closed_question') return jsonCompletion({ quote: '测试事实' });
        if (task === 'organize_product_selling_points') {
          return jsonCompletion({ sellingPoints: [{ title: '整理卖点', detail: '整理详解', factIds: ['F1'] }] });
        }
        throw new Error(`unexpected task ${String(task)}`);
      };

      const signal = new AbortController().signal;
      const tiles = [{ index: 1, mimeType: 'image/jpeg' as const, imageBase64: 'ZmFrZQ==', width: 10, height: 10, top: 0 }];
      updateBudget(2048);
      let sellingPointModel = await resolveSellingPointModel('qwen');
      await sellingPointModel.extract({
        pageIndex: 0, filename: 'page.jpg', pageWidth: 10, pageHeight: 10, tileCount: 1,
        startIndex: 1, tiles, signal,
      });
      await sellingPointModel.recheck({ claim: '测试事实', tiles, signal });
      await sellingPointModel.organize({
        facts: [{ id: 'F1', title: '测试卖点', fact: '测试事实', evidenceQuote: '测试事实', limits: [] }],
        signal,
      });
      assert.deepEqual(sellingPointBudgets.slice(-3), [2048, 2048, 2048]);

      updateBudget(16384);
      sellingPointModel = await resolveSellingPointModel('qwen');
      await sellingPointModel.extract({
        pageIndex: 0, filename: 'page.jpg', pageWidth: 10, pageHeight: 10, tileCount: 1,
        startIndex: 1, tiles, signal,
      });
      await sellingPointModel.recheck({ claim: '测试事实', tiles, signal });
      await sellingPointModel.organize({
        facts: [{ id: 'F1', title: '测试卖点', fact: '测试事实', evidenceQuote: '测试事实', limits: [] }],
        signal,
      });
      assert.deepEqual(sellingPointBudgets.slice(-3), [16384, 16384, 16384]);

      db.prepare(`INSERT OR REPLACE INTO script_providers
        (id,name,type,apiStyle,baseUrl,apiKey,model,maxTokens,enabled,isBuiltin,supportsVision,executionScope)
        VALUES ('fixture-zero-token','零上限测试模型','openai-compatible','openai-compatible',
          'https://budget.example/v1','fixture-key','fixture-model',0,1,0,1,'external')`).run();
      sellingPointModel = await resolveSellingPointModel('fixture-zero-token');
      await sellingPointModel.extract({
        pageIndex: 0, filename: 'page.jpg', pageWidth: 10, pageHeight: 10, tileCount: 1,
        startIndex: 1, tiles, signal,
      });
      await sellingPointModel.recheck({ claim: '测试事实', tiles, signal });
      await sellingPointModel.organize({
        facts: [{ id: 'F1', title: '测试卖点', fact: '测试事实', evidenceQuote: '测试事实', limits: [] }],
        signal,
      });
      assert.deepEqual(sellingPointBudgets.slice(-3), [8000, 4096, 8000]);
      assert.deepEqual(sellingPointDelays.slice(-3), [240_000, 240_000, 240_000]);
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '{}' } }] });
      assert.equal((await caughtError(sellingPointModel.recheck({ claim: '测试事实', tiles, signal }))).category, 'invalid_json');
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '{"quote":null}' } }] });
      assert.deepEqual(await sellingPointModel.recheck({ claim: '测试事实', tiles, signal }), { quote: null });
    } finally {
      globalThis.setTimeout = originalSellingPointSetTimeout;
    }
  }

  let requests = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const textDeltas: string[] = [];
  const reasoningDeltas: string[] = [];
  globalThis.fetch = async (_input, init) => {
    requests += 1;
    bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return streamResponse(textChunks);
  };

  await completeOpenAiCompatibleJson(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onTextDelta: (accumulated) => textDeltas.push(accumulated),
    onReasoningDelta: (accumulated) => reasoningDeltas.push(accumulated),
  }, runtime);

  assert.equal(requests, 1);
  assert.equal(bodies[0].stream, true);
  assert.deepEqual(bodies[0].stream_options, { include_usage: true });
  assert.ok(textDeltas.length >= 2);
  assert.equal(textDeltas[textDeltas.length - 1], '{"ok":true}');
  assert.ok(reasoningDeltas.length >= 1);
  assert.equal(reasoningDeltas[reasoningDeltas.length - 1], 'think');

  // temperature=1 重试后，请求体必须仍然保留流式参数。
  requests = 0;
  bodies.length = 0;
  textDeltas.length = 0;
  reasoningDeltas.length = 0;
  let first = true;
  globalThis.fetch = async (_input, init) => {
    requests += 1;
    bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    if (first) {
      first = false;
      return new Response('temperature 0.5 is not supported by this model', {
        status: 400,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    return streamResponse(textChunks);
  };

  await completeOpenAiCompatibleJson(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    temperature: 0.5,
    onTextDelta: (accumulated) => textDeltas.push(accumulated),
    onReasoningDelta: (accumulated) => reasoningDeltas.push(accumulated),
  }, runtime);

  assert.equal(requests, 2);
  assert.equal(bodies[1].temperature, 1);
  assert.equal(bodies[1].stream, true);
  assert.deepEqual(bodies[1].stream_options, { include_usage: true });
  assert.equal(textDeltas[textDeltas.length - 1], '{"ok":true}');
  assert.equal(reasoningDeltas[reasoningDeltas.length - 1], 'think');

  // 旧库的 16384、调用方传入的上限都不能覆盖公司 DeepSeek 的网关默认值。
  {
    const deepseek = { ...runtime, id: 'deepseek', model: 'DeepSeek-V4-1-Flash-OpenAi',
      maxTokens: 16384, executionScope: 'company' as const };
    const sent: Record<string, unknown>[] = [];
    globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      if (sent.length === 1) return new Response('unsupported parameter response_format', { status: 400 });
      return body.stream ? streamResponse(textChunks)
        : Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    };
    const prompts = { systemPrompt: 'system', userPrompt: 'user' };
    await completeOpenAiCompatibleJson(config, prompts, deepseek);
    await completeOpenAiCompatibleJson(config, { ...prompts, maxTokens: 4096, stream: true,
      images: [{ mimeType: 'image/jpeg', imageUrl: 'https://example.test/image.jpg' }] }, deepseek);
    assert.equal(sent.length, 3);
    for (const body of sent) {
      assert.ok(!('max_tokens' in body) && !('max_completion_tokens' in body), '公司 DeepSeek 不发送输出上限');
    }
    const { toScriptProviderMeta } = await import('../lib/script-providers/config.ts');
    assert.equal(toScriptProviderMeta(deepseek).maxTokens, undefined);
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '' }, finish_reason: 'length' }] });
    await assert.rejects(completeOpenAiCompatibleJson(config, prompts, deepseek),
      (error: ProviderDiagnosticError) => error.category === 'output_truncated' && !/16384|请提高最大输出/.test(error.message));
  }

  // 公司 Luna 命中的模型在首请求即带 temperature=1，不产生 400 往返。
  requests = 0;
  bodies.length = 0;
  const companyRuntime = {
    ...runtime,
    model: 'GPT-5-6-Luna-Standard',
  };
  globalThis.fetch = async (_input, init) => {
    requests += 1;
    bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return streamResponse(textChunks);
  };
  await completeOpenAiCompatibleJson(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    temperature: 0.5,
    stream: true,
  }, companyRuntime);
  assert.equal(requests, 1);
  assert.equal(bodies[0].temperature, 1);
  assert.equal(bodies[0].stream, true);
  assert.deepEqual(bodies[0].stream_options, { include_usage: true });

  // 只有正文、没有推理时，onReasoningDelta 必须从不触发。
  requests = 0;
  let reasoningCalled = false;
  globalThis.fetch = async (_input, init) => {
    requests += 1;
    bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return streamResponse([
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\n\n',
      'data: {"choices":[]}\n\n',
      'data: [DONE]\n\n',
    ]);
  };
  await completeOpenAiCompatibleJson(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onTextDelta: () => undefined,
    onReasoningDelta: () => {
      reasoningCalled = true;
    },
  }, runtime);
  assert.equal(requests, 1);
  assert.equal(reasoningCalled, false);

  // anthropic-messages：thinking_delta / text_delta 分流，并发送 stream + thinking 参数。
  let anthropicRequests = 0;
  let anthropicBody: Record<string, unknown> = {};
  const anthropicTextDeltas: string[] = [];
  const anthropicReasoningDeltas: string[] = [];
  globalThis.fetch = async (_input, init) => {
    anthropicRequests += 1;
    anthropicBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return streamResponse(anthropicChunks);
  };
  await completeAnthropicMessagesJson(anthropicConfig, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onTextDelta: (accumulated) => anthropicTextDeltas.push(accumulated),
    onReasoningDelta: (accumulated) => anthropicReasoningDeltas.push(accumulated),
  }, anthropicRuntime);
  assert.equal(anthropicRequests, 1);
  assert.equal(anthropicBody.stream, true);
  assert.deepEqual(anthropicBody.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal(anthropicTextDeltas[anthropicTextDeltas.length - 1], '{"ok":true}');
  assert.equal(anthropicReasoningDeltas[anthropicReasoningDeltas.length - 1], 'reason ');

  // openai-responses：正文与推理字段按 schema 分流。
  let responsesBody: Record<string, unknown> = {};
  const responsesTextDeltas: string[] = [];
  const responsesReasoningDeltas: string[] = [];
  globalThis.fetch = async (_input, init) => {
    responsesBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return streamResponse([
      'data: {"type":"response.reasoning_summary_text.delta","delta":"think"}\n\n',
      'data: {"type":"response.output_text.delta","delta":"{\\"ok\\":"}\n\n',
      'data: {"type":"response.output_text.delta","delta":"true}"}\n\n',
      'data: {"type":"response.completed"}\n\n',
    ]);
  };
  await completeOpenAiResponsesJson(responsesConfig, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onTextDelta: (accumulated) => responsesTextDeltas.push(accumulated),
    onReasoningDelta: (accumulated) => responsesReasoningDeltas.push(accumulated),
  }, responsesRuntime);
  assert.equal(responsesBody.stream, true);
  assert.deepEqual(responsesBody.reasoning, { summary: 'auto' });
  assert.equal(responsesTextDeltas[responsesTextDeltas.length - 1], '{"ok":true}');
  assert.equal(responsesReasoningDeltas[responsesReasoningDeltas.length - 1], 'think');

  // ── 护栏 2/3/4：OpenAI-compatible 的 400 降级、截断诊断与推理/正文分离 ──
  // 每个用例用独立模型名，避免模块级进程内记忆互相污染。
  const guardRuntime = (model: string) => ({ ...runtime, model, baseUrl: 'https://guard.example/v1' });
  const isTruncationError = (error: unknown) => error instanceof Error
    && /截断/.test(error.message) && !/无效 JSON/.test(error.message);
  const isReasoningOnlyError = (error: unknown) => error instanceof Error
    && /reasoning_content/.test(error.message) && !/空响应/.test(error.message);

  // response_format 被 400 拒绝 → 移除该字段重试一次，并记住该模型。
  {
    const guard = guardRuntime('guard-response-format-model');
    let guardRequests = 0;
    const guardBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = async (_input, init) => {
      guardRequests += 1;
      const requestBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      guardBodies.push(requestBody);
      if ('response_format' in requestBody) {
        return new Response("Invalid parameter: 'response_format' is not supported by this model", { status: 400 });
      }
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    };
    assert.deepEqual(
      await completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard),
      { ok: true },
    );
    assert.equal(guardRequests, 2, 'response_format 被拒只重试一次');
    assert.deepEqual(guardBodies[0].response_format, { type: 'json_object' });
    assert.equal('response_format' in guardBodies[1], false, '重试请求必须移除 response_format');

    // 记忆：后续调用首请求就不再发送 response_format。
    guardRequests = 0;
    guardBodies.length = 0;
    await completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard);
    assert.equal(guardRequests, 1);
    assert.equal('response_format' in guardBodies[0], false, '命中记忆后首请求即不带 response_format');
  }

  // temperature 先被拒、response_format 再被拒：两项各重试一次，最终成功。
  {
    const guard = guardRuntime('guard-cascade-model');
    const cascadeBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = async (_input, init) => {
      const requestBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      cascadeBodies.push(requestBody);
      if (requestBody.temperature !== 1) {
        return new Response('temperature 0.5 is not supported by this model', { status: 400 });
      }
      if ('response_format' in requestBody) {
        return new Response('response_format: json_object is unsupported by this model', { status: 400 });
      }
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    };
    assert.deepEqual(
      await completeOpenAiCompatibleJson(config, {
        systemPrompt: 'system', userPrompt: 'user', temperature: 0.5,
      }, guard),
      { ok: true },
    );
    assert.equal(cascadeBodies.length, 3, '两项连续被拒各重试一次');
    assert.deepEqual(
      cascadeBodies.map((requestBody) => [requestBody.temperature, 'response_format' in requestBody]),
      [[0.5, true], [1, true], [1, false]],
    );
  }

  // 降级后收到空的 429 仍保留 HTTP 状态，下次请求重新尝试原有参数。
  {
    const guard = guardRuntime('guard-unsuccessful-fallback');
    const options = { systemPrompt: 'system', userPrompt: 'user' };
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) return new Response('unsupported response_format', { status: 400 });
      if (bodies.length === 2) return new Response(null, { status: 429 });
      return Response.json({ choices: [{ message: { content: '{}' } }] });
    };
    await assert.rejects(completeOpenAiCompatibleJson(config, options, guard), /HTTP 429/);
    await completeOpenAiCompatibleJson(config, options, guard);
    assert.deepEqual(bodies.map(body => 'response_format' in body), [true, false, true]);
  }

  // 无关 400 不重试。
  {
    const guard = guardRuntime('guard-unrelated-400-model');
    let guardRequests = 0;
    globalThis.fetch = async () => {
      guardRequests += 1;
      return new Response('invalid_api_key', { status: 400 });
    };
    await assert.rejects(
      completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard),
      /请求失败（HTTP 400）/,
    );
    assert.equal(guardRequests, 1, '无关 400 不得重试');
  }

  // 用户取消：外部 signal 已 abort 时翻译成「脚本生成已取消」。
  {
    const guard = guardRuntime('guard-abort-model');
    const controller = new AbortController();
    controller.abort();
    globalThis.fetch = async () => {
      throw new DOMException('aborted', 'AbortError');
    };
    await assert.rejects(
      completeOpenAiCompatibleJson(config, {
        systemPrompt: 'system', userPrompt: 'user', signal: controller.signal,
      }, guard),
      /脚本生成已取消/,
    );
  }

  // 非流式 finish_reason=length 且正文半截 → 截断诊断，而不是「无效 JSON」。
  {
    const guard = guardRuntime('guard-length-model');
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '{"summary":"半截' }, finish_reason: 'length' }],
    });
    await assert.rejects(
      completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard),
      isTruncationError,
    );
  }

  // 流式 finish_reason=length 且正文半截 → 同样给截断诊断。
  {
    const guard = guardRuntime('guard-stream-length-model');
    globalThis.fetch = async () => streamResponse([
      'data: {"choices":[{"delta":{"content":"{\\"summary\\":\\"半截"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    await assert.rejects(
      completeOpenAiCompatibleJson(config, {
        systemPrompt: 'system', userPrompt: 'user', stream: true,
      }, guard),
      isTruncationError,
    );
  }

  // 非流式只有 reasoning_content、正文为空 → 明确诊断，不当空响应盲目重试。
  {
    const guard = guardRuntime('guard-reasoning-only-model');
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '', reasoning_content: '想了很久但没有给出正文' } }],
    });
    await assert.rejects(
      completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard),
      isReasoningOnlyError,
    );
  }

  // 流式只有推理增量、没有正文 → 同样给明确诊断。
  {
    const guard = guardRuntime('guard-stream-reasoning-only-model');
    globalThis.fetch = async () => streamResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"只有思考"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    await assert.rejects(
      completeOpenAiCompatibleJson(config, {
        systemPrompt: 'system', userPrompt: 'user', stream: true,
      }, guard),
      isReasoningOnlyError,
    );
  }

  // 同时有正文和推理时，正文优先，推理内容绝不能顶替正文解析。
  {
    const guard = guardRuntime('guard-content-priority-model');
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: '{"ok":true}', reasoning_content: '{"ok":false}' }, finish_reason: 'stop' }],
    });
    assert.deepEqual(
      await completeOpenAiCompatibleJson(config, { systemPrompt: 'system', userPrompt: 'user' }, guard),
      { ok: true },
    );
  }
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(budgetRoot, { recursive: true, force: true });
}

console.log('script provider stream adapters tests passed');
