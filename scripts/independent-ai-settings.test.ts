import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import http from 'node:http';
register('./typescript-extension-loader.mjs', import.meta.url);

// Confirmed seam: settings public routes, their persisted provider adapters and
// external HTTP transport. The actual database and local media code stay real.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-ai-settings-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const { NextRequest } = await import('next/server.js');
const script = await import('../app/api/providers/script/route.ts');
const scriptItem = await import('../app/api/providers/script/[id]/route.ts');
const asr = await import('../app/api/providers/asr/route.ts');
const tts = await import('../app/api/providers/tts/route.ts');
const ttsItem = await import('../app/api/providers/tts/[id]/route.ts');
const ttsPreview = await import('../app/api/providers/tts/[id]/preview/route.ts');
const company = await import('../app/api/company-provider/health/route.ts');
const { completeJson } = await import('../lib/script-providers/index.ts');
const { closeDb } = await import('../lib/db.ts');
const request = (body: unknown, method = 'PUT') => new NextRequest('http://localhost/api/providers', {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const responseJson = async (response: Response) => {
  assert.equal(response.status, 200);
  return response.json();
};
try {
  const firstAsr = await asr.GET();
  assert.equal(firstAsr.status, 200, 'ASR settings are available before creating the first task');
  assert.equal((await firstAsr.json()).provider.configured, false);
  const gpt = (await responseJson(await script.GET())).find((item: { id: string }) => item.id === 'gpt');
  assert.equal(gpt.executionScope, 'company', 'the existing company Luna preset is retained');
  assert.equal(gpt.model, 'GPT-5-6-Luna-Standard');
  assert.equal(gpt.configured, false, 'an empty independent library contains no preset credentials');
  await responseJson(await scriptItem.PUT(request({ name: '公司理解模型' }), { params: Promise.resolve({ id: 'gpt' }) }));
  assert.equal((await responseJson(await script.GET())).find((item: { id: string }) => item.id === 'gpt').name, '公司理解模型');
  const created = await responseJson(await script.POST(request({ name: '本地验收模型', type: 'openai-compatible',
    apiStyle: 'openai-compatible', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-private-key',
    model: 'fixture-model', supportsVision: true, executionScope: 'external' }, 'POST')));
  assert.equal(created.baseUrl, 'https://fixture.invalid', 'saved connection is available when reopening the editor');
  assert.equal(created.configured, true);
  assert.equal(JSON.stringify(created).includes('fixture-private-key'), false);
  const params = { params: Promise.resolve({ id: created.id }) };
  await responseJson(await scriptItem.PUT(request({ name: '已修改模型', enabled: false }), params));
  closeDb();
  const reread = (await responseJson(await script.GET())).find((item: { id: string }) => item.id === created.id);
  assert.equal(reread.name, '已修改模型');
  assert.equal(reread.baseUrl, 'https://fixture.invalid');
  assert.equal(reread.configured, false);
  assert.equal(reread.enabled, 0);
  await assert.rejects(completeJson({ providerId: created.id, systemPrompt: 'fixture', userPrompt: 'fixture' }), /已停用/);
  await responseJson(await scriptItem.PUT(request({ enabled: true }), params));
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), 'https://fixture.invalid/v1/chat/completions');
      assert.equal(JSON.parse(String(init?.body)).model, 'fixture-model');
      return Response.json({ choices: [{ message: { content: '{"connected":true}' } }] });
    };
    assert.deepEqual(await completeJson({ providerId: created.id, systemPrompt: 'fixture', userPrompt: 'fixture' }), { connected: true });
  } finally { globalThis.fetch = originalFetch; }

  process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-env-key';
  assert.equal((await responseJson(await asr.GET())).provider.keySource, 'env');
  await responseJson(await asr.PUT(request({ apiKey: 'fixture-asr-key', baseUrl: 'https://fixture.invalid/asr' })));
  closeDb();
  const storedAsr = (await responseJson(await asr.GET())).provider;
  assert.equal(storedAsr.keySource, 'database');
  assert.equal(storedAsr.baseUrl, 'https://fixture.invalid/asr');
  await responseJson(await asr.PUT(request({ enabled: false })));
  assert.equal((await responseJson(await asr.GET())).provider.configured, false, 'explicit disable prevents environment fallback');
  assert.equal(JSON.stringify(storedAsr).includes('fixture-asr-key'), false);

  const ttsParams = { params: Promise.resolve({ id: 'vapi-qwen3-tts' }) };
  await responseJson(await ttsItem.PUT(request({ apiKey: 'fixture-tts-key', baseUrl: 'https://fixture.invalid', enabled: true }), ttsParams));
  closeDb();
  const storedTts = (await responseJson(await tts.GET())).find((item: { id: string }) => item.id === 'vapi-qwen3-tts');
  assert.equal(storedTts.baseUrl, 'https://fixture.invalid');
  assert.equal(storedTts.configured, true);
  assert.equal(JSON.stringify(storedTts).includes('fixture-tts-key'), false);
  const originalTtsFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ error: { message: 'upstream echoed fixture-tts-key' } }, { status: 401 });
    const failed = await ttsPreview.POST(request({ voice: 'Cherry', speed: 1 }, 'POST'), ttsParams);
    assert.equal(failed.status, 400);
    const feedback = await failed.text();
    assert.equal(feedback.includes('fixture-tts-key'), false, 'upstream failures cannot echo the configured key through settings preview');
    assert.match(feedback, /401/);
  } finally { globalThis.fetch = originalTtsFetch; }
  await responseJson(await ttsItem.PUT(request({ enabled: false }), ttsParams));
  assert.equal((await responseJson(await tts.GET())).find((item: { id: string }) => item.id === 'vapi-qwen3-tts').configured, false);
  const doubaoParams = { params: Promise.resolve({ id: 'doubao-seed-tts-2' }) };
  await responseJson(await ttsItem.PUT(request({ apiKey: 'fixture-doubao-key', enabled: true }), doubaoParams));
  try {
    globalThis.fetch = async () => Response.json({ code: 45000030, message: 'upstream echoed fixture-doubao-key' },
      { status: 401, headers: { 'X-Tt-Logid': 'fixture-doubao-key' } });
    const failed = await ttsPreview.POST(request({ speed: 1 }, 'POST'), doubaoParams);
    assert.equal(failed.status, 400);
    const feedback = await failed.text();
    assert.equal(feedback.includes('fixture-doubao-key'), false, 'Doubao failures and arbitrary headers cannot echo the key');
    assert.match(feedback, /45000030/);
  } finally { globalThis.fetch = originalTtsFetch; }

  const applicationRoot = path.join(root, 'application');
  fs.mkdirSync(applicationRoot);
  fs.writeFileSync(path.join(applicationRoot, 'config.yaml'), 'model_list: []\n');
  process.env.CREATIVE_STUDIO_APPLICATION_ROOT = applicationRoot;
  const health = http.createServer((request, response) => {
    assert.equal(request.url, '/health/liveliness');
    response.writeHead(200).end('{}');
  });
  await new Promise<void>(resolve => health.listen(0, '127.0.0.1', resolve));
  try {
    const address = health.address();
    assert(address && typeof address === 'object');
    const run = path.join(root, 'storage', 'run');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'stack.json'), JSON.stringify({ litellmPid: process.pid, proxyPort: address.port }));
    assert.equal((await responseJson(await company.GET())).status, 'ready', 'company config root is independent of the data/state root');
  } finally { await new Promise<void>(resolve => health.close(() => resolve())); }
  console.log('independent AI settings public API persistence and redaction passed');
} finally {
  delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
  delete process.env.CREATIVE_STUDIO_APPLICATION_ROOT;
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
