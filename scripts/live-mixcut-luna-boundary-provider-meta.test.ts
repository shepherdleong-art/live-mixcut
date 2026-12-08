import assert from 'node:assert/strict';
import { chatCompletion } from '../lib/script-providers/openai-compatible.ts';
import type { ChatResponseMetadata } from '../lib/script-providers/openai-compatible.ts';
import { chatCompletion as anthropicChatCompletion } from '../lib/script-providers/anthropic-messages.ts';
import { chatCompletion as responsesChatCompletion } from '../lib/script-providers/openai-responses.ts';
import { geminiNativeCall } from '../lib/script-providers/gemini-native.ts';
import type { ScriptProviderRuntimeConfig } from '../lib/script-providers/config.ts';
import type { ProviderConfig } from '../lib/script-providers/types.ts';

const config: ProviderConfig = {
  id: 'fixture',
  name: 'Fixture',
  apiStyle: 'openai-compatible',
  keyEnv: 'FIXTURE_KEY',
  baseUrlEnv: 'FIXTURE_URL',
  modelEnv: 'FIXTURE_MODEL',
  defaultModel: 'GPT-5-6-Luna-Standard',
  defaultBaseUrl: 'https://fixture.invalid',
  maxTokens: 8192,
};
const runtime: ScriptProviderRuntimeConfig = {
  id: 'fixture',
  name: 'Fixture',
  apiStyle: 'openai-compatible',
  baseUrl: 'https://fixture.invalid',
  apiKey: 'redacted',
  model: 'GPT-5-6-Luna-Standard',
  maxTokens: 8192,
  enabled: true,
  configured: true,
  missing: [],
  hasApiKey: true,
  supportsVision: true,
  visionCostPerRequest: 0,
  executionScope: 'external',
};

const originalFetch = globalThis.fetch;
let metadata: ChatResponseMetadata | null = null;
try {
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: 'request-123',
    model: 'GPT-5-6-Luna-Standard',
    choices: [{ message: { content: '{"ok":true}' } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'header-123' } });
  const raw = await chatCompletion(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    temperature: 1,
    onResponseMetadata: value => { metadata = value; },
  }, runtime);
  assert.equal(raw, '{"ok":true}');
  assert.deepEqual(metadata, {
    requestedModel: 'GPT-5-6-Luna-Standard',
    responseModel: 'GPT-5-6-Luna-Standard',
    httpStatus: 200,
    requestId: 'header-123',
    finishReason: null,
  });

  globalThis.fetch = async () => new Response([
    'data: {"id":"stream-123","model":"gpt-5-6-luna-stream","choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}',
    '',
    'data: {"id":"stream-123","model":"gpt-5-6-luna-stream","choices":[{"delta":{},"finish_reason":"stop"}]}',
    '',
  ].join('\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  metadata = null;
  await chatCompletion(config, {
    systemPrompt: 'system',
    userPrompt: 'user',
    stream: true,
    onResponseMetadata: value => { metadata = value; },
  }, runtime);
  assert.deepEqual(metadata, {
    requestedModel: 'GPT-5-6-Luna-Standard',
    responseModel: 'gpt-5-6-luna-stream',
    httpStatus: 200,
    requestId: 'stream-123',
    finishReason: 'stop',
  }, 'OpenAI-compatible streaming metadata must expose event model, id and finish_reason');

  globalThis.fetch = async () => new Response(JSON.stringify({
    id: 'msg-123',
    model: 'claude-returned-model',
    content: [{ type: 'text', text: '{"ok":true}' }],
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'anthropic-header' } });
  const anthropicConfig = { ...config, id: 'anthropic-fixture', name: 'Anthropic fixture', apiStyle: 'anthropic-messages' as const };
  const anthropicRuntime = { ...runtime, id: 'anthropic-fixture', name: 'Anthropic fixture', apiStyle: 'anthropic-messages' as const };
  metadata = null;
  await anthropicChatCompletion(anthropicConfig, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onResponseMetadata: value => { metadata = value; },
  }, anthropicRuntime);
  assert.deepEqual(metadata, {
    requestedModel: 'GPT-5-6-Luna-Standard',
    responseModel: 'claude-returned-model',
    httpStatus: 200,
    requestId: 'anthropic-header',
    finishReason: null,
  }, 'Anthropic non-streaming metadata must expose the response model');

  globalThis.fetch = async () => new Response([
    'data: {"type":"message_start","message":{"id":"msg-stream","model":"claude-stream-model"}}',
    '',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\\"ok\\":true}"}}',
    '',
  ].join('\n'), { status: 200, headers: { 'content-type': 'text/event-stream', 'x-request-id': 'anthropic-stream' } });
  metadata = null;
  await anthropicChatCompletion(anthropicConfig, {
    systemPrompt: 'system',
    userPrompt: 'user',
    stream: true,
    onResponseMetadata: value => { metadata = value; },
  }, anthropicRuntime);
  assert.deepEqual(metadata, {
    requestedModel: 'GPT-5-6-Luna-Standard',
    responseModel: 'claude-stream-model',
    httpStatus: 200,
    requestId: 'anthropic-stream',
    finishReason: null,
  }, 'Anthropic streaming metadata must expose the message_start model');

  globalThis.fetch = async () => new Response([
    'data: {"type":"response.created","response":{"id":"resp-123","model":"gpt-5-6-luna-canonical"}}',
    '',
    'data: {"type":"response.output_text.delta","delta":"{\\"ok\\":true}"}',
    '',
    'data: {"type":"response.completed","response":{"id":"resp-123","model":"gpt-5-6-luna-canonical"}}',
    '',
  ].join('\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const responsesConfig = { ...config, id: 'responses-fixture', name: 'Responses fixture', apiStyle: 'openai-responses' as const };
  const responsesRuntime = { ...runtime, id: 'responses-fixture', name: 'Responses fixture', apiStyle: 'openai-responses' as const };
  metadata = null;
  await responsesChatCompletion(responsesConfig, {
    systemPrompt: 'system',
    userPrompt: 'user',
    onResponseMetadata: value => { metadata = value; },
  }, responsesRuntime);
  assert.deepEqual(metadata, {
    requestedModel: 'GPT-5-6-Luna-Standard',
    responseModel: 'gpt-5-6-luna-canonical',
    httpStatus: 200,
    requestId: 'resp-123',
    finishReason: null,
  }, 'Responses streaming metadata must expose the response model and id');

  globalThis.fetch = async () => new Response(JSON.stringify({
    modelVersion: 'gemini-returned-001',
    candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'gemini-header' } });
  metadata = null;
  await geminiNativeCall(
    { ...config, id: 'gemini-fixture', name: 'Gemini fixture', defaultModel: 'gemini-configured' },
    'prompt',
    {
      ...runtime, id: 'gemini-fixture', name: 'Gemini fixture', apiStyle: 'native-gemini',
      baseUrl: 'https://gemini.invalid', model: 'gemini-configured',
    },
    { onResponseMetadata: value => { metadata = value; } },
  );
  assert.deepEqual(metadata, {
    requestedModel: 'gemini-configured',
    responseModel: 'gemini-returned-001',
    httpStatus: 200,
    requestId: 'gemini-header',
    finishReason: null,
  }, 'Gemini native metadata must expose modelVersion');

  console.log('luna boundary provider metadata: all protocol adapters expose response identity');
} finally {
  globalThis.fetch = originalFetch;
}
