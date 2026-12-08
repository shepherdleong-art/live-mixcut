import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-vision-transport-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_APPLICATION_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
const fixtureCos = 'vision-transport-fixture.invalid';
process.env.CREATIVE_STUDIO_COS_DOMAIN = fixtureCos;
process.env.CREATIVE_STUDIO_COS_SIGN_HOST = fixtureCos;
process.env.CREATIVE_STUDIO_COS_SECRET_ID = 'fixture-cos-id';
process.env.CREATIVE_STUDIO_COS_SECRET_KEY = 'fixture-cos-key';
process.env.CREATIVE_STUDIO_COS_PREFIX = 'vision-test/';
process.env.CREATIVE_STUDIO_COS_COMPRESS = '1';
process.env.CREATIVE_STUDIO_COS_MAX_DIM = '256';

interface MessagePart {
  type: string;
  text?: string;
  image_url?: { url: string };
}

const expectedGrids = new Map<string, readonly Buffer[]>();
const objects = new Map<string, Buffer>();
const modelCalls: Array<{ sourceName: string; stage: 'first' | 'tail'; images: number }> = [];
const fixtureErrors: string[] = [];
const outboundAttempts: string[] = [];
let mediaRequests = 0;

function reply(prompt: string, invalidTail: boolean) {
  const frameIds = [...prompt.matchAll(/(F\d+)=[\d.]+ 秒/gu)].map(match => match[1]);
  const overview = frameIds.filter(id => id.length < 7);
  const tail = frameIds.filter(id => /^F1\d{5}$/u.test(id));
  const tailShape = prompt.split('\n').find(line => line.startsWith('{"summary":') && line.includes('"observations"'));
  assert.ok(overview.length && tail.length >= 2 && tailShape);
  const draft = JSON.parse(tailShape);
  const citations = [tail[0], invalidTail ? overview.at(-1) : tail.at(-1)];
  return {
    summary: '合成画面的固定展示', folders: [], speech: { onCamera: 'no', reason: '没有说话的人物' },
    effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '首帧构图成立' },
      end: { frame: Number(overview.at(-1)!.slice(1)), certainty: 'clear', reason: '末帧仍在展示' } },
    finalSecond: { summary: '末秒持续展示', observations: [{ ...draft.observations[0],
      motion: '构图稳定', evidenceFrames: citations }],
    boundary: { ...draft.boundary, reason: '末秒持续展示', beforeEvidence: '构图保持稳定', evidenceFrames: citations } },
  };
}

const fixture = http.createServer(async (request, response) => {
  try {
    if (request.url === '/health/liveliness') {
      response.writeHead(200).end('{}');
      return;
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      model: string;
      response_format?: { type: string };
      messages: Array<{ role: string; content: MessagePart[] }>;
    };
    assert.equal(payload.model, 'fixture-vision');
    assert.equal(payload.response_format?.type, 'json_object');
    const parts = payload.messages.find(message => message.role === 'user')!.content;
    const prompt = parts[0].text ?? '';
    const sourceName = prompt.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
    assert.ok(expectedGrids.has(sourceName));
    const images = parts.filter(part => part.type === 'image_url').map(part => {
      const url = new URL(part.image_url!.url);
      assert.equal(url.origin, `https://${fixtureCos}`);
      assert.ok(url.searchParams.has('q-signature'));
      const image = objects.get(url.pathname);
      assert.ok(image?.length, '推理请求只能引用已准备的模拟 COS 对象');
      return image;
    });
    const isTail = prompt.includes('请独立复核出点');
    modelCalls.push({ sourceName, stage: isTail ? 'tail' : 'first', images: images.length });
    if (!isTail) {
      assert.deepEqual(parts.slice(1).map(part => part.type), ['text', 'image_url', 'text', 'image_url']);
      assert.match(parts[1].text ?? '', /全片画面宫格/);
      assert.match(parts[3].text ?? '', /末秒密集取证宫格/);
      assert.deepEqual(images, expectedGrids.get(sourceName), '对象存储内的两张宫格必须与本机原图逐字节一致');
    } else {
      assert(images.length > 2 && images.length <= 40, '独立复核追加密集画面');
    }
    const raw = isTail ? { summary: '独立复核也未证实片尾', observations: [], boundary: {
      timeSec: null, uncertaintySec: [2.9, 3], decision: 'uncertain', reason: '无法核实最后的画面', evidenceFrames: [],
    } } : reply(prompt, sourceName === 'G62_末秒错帧.mp4');
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ model: 'fixture-vision', choices: [{ message: { content: JSON.stringify(raw) } }] }));
  } catch (error) {
    fixtureErrors.push(error instanceof Error ? error.message : String(error));
    response.writeHead(500).end('{}');
  }
});

const originalFetch = globalThis.fetch;
let closeDb: (() => void) | undefined;
try {
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const address = fixture.address();
  assert(address && typeof address === 'object');
  const gateway = `http://127.0.0.1:${address.port}`;
  fs.writeFileSync(path.join(root, 'config.yaml'), 'model_list: []\n');
  const runtime = path.join(root, 'storage', 'run');
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(runtime, 'stack.json'), JSON.stringify({ litellmPid: process.pid, proxyPort: address.port }));
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === gateway) return originalFetch(input, init);
    if (url.origin === `https://${fixtureCos}`) {
      mediaRequests++;
      const request = new Request(input, init);
      if (request.method === 'GET') {
        assert.equal(request.headers.get('range'), 'bytes=0-0');
        return new Response(null, { status: objects.has(url.pathname) ? 206 : 404 });
      }
      assert.equal(request.method, 'PUT');
      assert.equal(request.headers.get('content-type'), 'image/jpeg');
      objects.set(url.pathname, Buffer.from(await request.arrayBuffer()));
      return new Response();
    }
    outboundAttempts.push(url.origin);
    throw new Error('此回归只允许本机网关和模拟对象存储');
  };

  const { NextRequest } = await import('next/server.js');
  const projects = await import('../app/api/live-mixcut/projects/route.ts');
  const providers = await import('../app/api/providers/script/route.ts');
  const notes = await import('../app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts');
  const { getDb, closeDb: closeDatabase } = await import('../lib/db.ts');
  closeDb = closeDatabase;
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { prepareMaterialVisionGrid } = await import('../lib/media-core/adapters/material-vision-grid.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { INLINE_FORMAL_TAIL_METHOD } = await import('../lib/media-core/luna-boundary/formal-tail.ts');
  const { readAutomaticVideoBoundaryFacts } = await import('../lib/media-core/effective-boundary-policy.ts');
  const json = (url: string, body: unknown) => new NextRequest(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const providerResponse = await providers.POST(json('http://localhost/api/providers/script', {
    name: '本机网关测试', baseUrl: gateway, apiKey: 'fixture-locally-generated-key', model: 'fixture-vision',
    supportsVision: true, executionScope: 'company',
  }));
  assert.equal(providerResponse.status, 200);
  const provider = await providerResponse.json();
  const projectResponse = await projects.POST(json('http://localhost/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'VISION07', editorName: '宫格请求验收',
  }));
  const created = await projectResponse.json();
  assert.equal(projectResponse.status, 201, JSON.stringify(created));
  const { project } = created;
  const db = getDb();
  const route = { params: Promise.resolve({ id: project.batchId }) };
  const url = `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-notes?projectId=${project.id}`;

  for (const example of [
    { sourceName: 'G61_首轮保尾.mp4', color: '0x326483', stage: 'formal' },
    { sourceName: 'G62_末秒错帧.mp4', color: '0x714832', stage: 'fallback' },
    { sourceName: 'G63_没有受控传输.mp4', color: '0x157421', stage: 'blocked' },
  ]) {
    const video = path.join(root, example.sourceName);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${example.color}:s=96x160:r=25:d=3`, '-c:v', 'libx264', '-y', video]);
    const assetId = await registerManagedCopy(db, project.id, { sourcePath: video });
    const { id: bindingId } = registerFormulaAssetBinding(db, project.id, project.batchId, { assetId, sourcePath: example.sourceName });
    if (example.stage === 'blocked') {
      delete process.env.CREATIVE_STUDIO_COS_DOMAIN;
    } else {
      const grid = await prepareMaterialVisionGrid({ filePath: video, cacheDir: path.join(root, 'expected-grid') }, { includeDenseTail: true });
      assert.ok(grid.denseTail);
      expectedGrids.set(example.sourceName, [grid.jpeg, grid.denseTail.jpeg]);
    }
    const countBefore = modelCalls.length;
    const mediaBefore = mediaRequests;
    const response = await notes.POST(json(url, { expectedRevision: readFormulaMaterialNotes(db, project.id, project.batchId).revision,
      bindingIds: [bindingId], visionProviderId: provider.id, dynamicGrid: true }), route);
    const result = await response.json() as ReturnType<typeof readFormulaMaterialNotes>;
    assert.equal(response.status, 200, JSON.stringify(result));
    const item = result.items.find(row => row.bindingId === bindingId);
    assert.ok(item, JSON.stringify(result.run?.errors));
    const facts = item.analysis?.boundary?.automaticFacts;
    const stages = modelCalls.slice(countBefore).map(call => call.stage);
    if (example.stage === 'formal') {
      assert.deepEqual(stages, ['first']);
      assert.equal(facts?.endReview.method, INLINE_FORMAL_TAIL_METHOD, JSON.stringify(result.run?.errors));
      assert.equal(facts?.finalRangeUs?.endUs, 3_000_000);
      assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: facts }).issues, []);
    } else if (example.stage === 'fallback') {
      assert.deepEqual(stages, ['first', 'tail']);
      assert.equal(facts?.status, 'needs_evidence');
      assert.equal(facts?.renderRangeUs, null);
    } else {
      assert.deepEqual(stages, []);
      assert.equal(mediaRequests, mediaBefore);
      assert.equal(item.analysis, null);
      assert.match(result.run?.errors.map(error => error.message).join('\n') ?? '', /受控媒体传输尚未就绪/);
    }
  }
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(outboundAttempts, []);
  console.log('workbench company vision transport: byte-identical grids, inline proof, independent fallback, and media gate passed');
} finally {
  globalThis.fetch = originalFetch;
  if (fixture.listening) {
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
  closeDb?.();
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
}
