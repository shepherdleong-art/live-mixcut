import assert from 'node:assert/strict';
import { chatCompletion } from '../lib/script-providers/openai-compatible.ts';
import type { ChatResponseMetadata } from '../lib/script-providers/openai-compatible.ts';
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
  });
  console.log('luna boundary provider metadata: configured and response identity captured');
} finally {
  globalThis.fetch = originalFetch;
}
