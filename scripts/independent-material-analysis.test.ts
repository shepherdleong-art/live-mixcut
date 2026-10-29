import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import sharp from 'sharp';
register('./typescript-extension-loader.mjs', import.meta.url);

// Confirmed seam: public task/import/analysis APIs, real SQLite/files/probe/FFmpeg,
// with only the configured external provider's HTTP response replaced.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-material-analysis-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const { NextRequest } = await import('next/server.js');
const projects = await import('../app/api/live-mixcut/projects/route.ts');
const providers = await import('../app/api/providers/script/route.ts');
const assets = await import('../app/api/live-mixcut/assets/import/route.ts');
const materials = await import('../app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb } = await import('../lib/db.ts');
const originalFetch = globalThis.fetch;
const json = (url: string, body: unknown, method = 'POST', signal?: AbortSignal) => new NextRequest(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
});
const read = async (response: Response) => {
  const body = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(body)}`);
  return body;
};
try {
  const provider = await read(await providers.POST(json('http://localhost/api/providers/script', {
    name: '受控理解模型', baseUrl: 'https://analysis-fixture.invalid', apiKey: 'fixture-only',
    model: 'fixture-model', supportsVision: true, executionScope: 'external',
  })));
  const project = (await read(await projects.POST(json('http://localhost/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'ANALYSIS04', editorName: '技术验收',
  })))).project;
  const url = `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-notes?projectId=${project.id}`;
  const route = { params: Promise.resolve({ id: project.batchId }) };
  const video = path.join(root, 'G1_展示.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=96x128:r=24:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', video]);
  const form = new FormData();
  form.append('files', new File([fs.readFileSync(video)], 'G1_展示.mp4', { type: 'video/mp4' }));
  await read(await assets.POST(new NextRequest(`http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: form })));
  let notes = await read(await materials.GET(new NextRequest(url), route));
  const item = notes.items[0];
  notes = await read(await materials.PATCH(json(url, { bindingId: item.bindingId, expectedRevision: notes.revision,
    expectedProfileId: null, content: { description: '人工说明先保存', category: '', sellingPoints: [], actions: [], speech: 'unknown', evidence: [] },
  }, 'PATCH'), route));
  const manualId = notes.items[0].profile.id;
  let visualCalls = 0;
  let filenameCalls = 0;
  let holdVisual = false;
  let enteredVisual: (() => void) | undefined;
  let releaseVisual: (() => void) | undefined;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://analysis-fixture.invalid/v1/chat/completions');
    const request = JSON.parse(String(init?.body));
    const content = request.messages.find((message: { role: string }) => message.role === 'user').content;
    if (typeof content === 'string') {
      filenameCalls++;
      const prompt = JSON.parse(content);
      assert.equal(prompt.kind, 'material_names');
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items: prompt.items.map((source: { bindingId: string; filename: string }) => ({
        bindingId: source.bindingId, content: { description: source.filename, category: '', sellingPoints: [], actions: [], speech: 'unknown',
          evidence: [{ field: 'description', source: 'filename', quote: source.filename }], conflicts: [] },
      })) }) } }] });
    }
    visualCalls++;
    const prompt = content.find((part: { type: string }) => part.type === 'text').text;
    const ranges = JSON.parse(prompt.match(/场景区间 (\[.*?\])（总时长/)[1]);
    const frames = content.filter((part: { type: string }) => part.type === 'image_url');
    assert(frames.length > 0, 'the real frame extractor must supply images');
    for (const frame of frames) assert.equal((await sharp(Buffer.from(frame.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
    if (holdVisual) {
      enteredVisual?.();
      await new Promise<void>(resolve => { releaseVisual = resolve; });
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: '实际抽帧的蓝色画面', sellingPoints: [], semanticTags: [],
      scenes: ranges.map((range: object) => ({ ...range, description: '蓝色画面', labels: [], qualityScore: 1 })),
      usableRanges: ranges.map((range: object) => ({ ...range, qualityScore: 1 })), qualityIssues: [], coverFrameTimesUs: [],
    }) } }] });
  };
  notes = await read(await materials.POST(json(url, { expectedRevision: notes.revision, providerId: provider.id }), route));
  assert.equal(visualCalls, 1, 'manual descriptions must not prevent required visual range analysis');
  assert(notes.items[0].analysis?.usableOutUs > 0, 'public results expose the real analysed usable range');
  assert.equal(notes.items[0].profile.id, manualId, 'visual range metadata preserves the authoritative manual profile');
  assert.equal(notes.items[0].profile.content.description, '人工说明先保存');
  console.log('public material analysis: manual description and real visual ranges coexist');

  const secondVideo = path.join(root, 'G2_绿色细节.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=96x128:r=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', secondVideo]);
  const secondForm = new FormData();
  secondForm.append('files', new File([fs.readFileSync(secondVideo)], 'G2_绿色细节.mp4', { type: 'video/mp4' }));
  await read(await assets.POST(new NextRequest(`http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: secondForm })));
  notes = await read(await materials.GET(new NextRequest(url), route));
  notes = await read(await materials.POST(json(url, { mode: 'filename', expectedRevision: notes.revision, providerId: provider.id }), route));
  assert.equal(filenameCalls, 1, 'explicit filename organization uses the existing text provider protocol');
  assert.equal(visualCalls, 1, 'filename organization does not upload or analyse video frames');
  const named = notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'G2');
  assert.equal(named.profile.content.description, 'G2_绿色细节.mp4');
  assert.equal(named.profile.provenance.basis, 'filename_and_table');
  assert.equal(named.profile.provenance.visualObservation, false);
  assert.equal(named.analysis, null, 'filename descriptions cannot masquerade as visually verified ranges');
  assert.equal(notes.items[0].profile.id, manualId);
  console.log('public material analysis: filename organization is explicit and distinct from video understanding');

  holdVisual = true;
  const entered = new Promise<void>(resolve => { enteredVisual = resolve; });
  const late = materials.POST(json(url, { mode: 'video', expectedRevision: notes.revision, providerId: provider.id }), route);
  try {
    await entered;
    notes = await read(await materials.GET(new NextRequest(url), route));
    assert.equal(notes.run.state, 'running');
    const stopped = await materials.PATCH(json(url, { action: 'cancel', runId: notes.run.id, expectedRevision: notes.revision }, 'PATCH'), route);
    notes = await read(stopped);
    assert.equal(notes.run.state, 'cancelled', 'stopping persists invalidation independently of the browser connection');
  } finally {
    holdVisual = false;
    releaseVisual?.();
    await late;
  }
  notes = await read(await materials.GET(new NextRequest(url), route));
  assert.equal(notes.run.state, 'cancelled');
  assert.equal(notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'G2').analysis, null,
    'a late cancelled response must not seed usable ranges for a later model');
  console.log('public material analysis: explicit cancellation rejects late provider results');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
