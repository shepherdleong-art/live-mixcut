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
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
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
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=96x128:r=24:d=4.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', video]);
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
  let coarseCalls = 0;
  let endpointCalls = 0;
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
      return Response.json({ choices: [{ message: { content: '{}' } }] });
    }
    const textParts = content.filter((part: { type: string }) => part.type === 'text')
      .map((part: { text: string }) => part.text);
    const prompt = textParts[0];
    const frameIds = [...new Set(textParts.join('\n').match(/F\d{6}/g) ?? [])];
    const frames = content.filter((part: { type: string }) => part.type === 'image_url');
    const durationSec = Number(prompt.match(/真实视频流时长 ([\d.]+) 秒/)?.[1] ?? 0);
    if (prompt.includes('全片粗定位')) {
      coarseCalls++;
      assert(frames.length > 0 && frames.length <= 50, '粗定位只发全片时序图片且不超过全片上限');
      assert(frameIds.length >= 2);
      return Response.json({ model: request.model, choices: [{ message: { content: JSON.stringify({
        summary: '全片均为正式展示',
        cameraSegments: [{ startSec: 0, endSec: durationSec, state: 'formal', motion: '稳定展示',
          evidenceFrames: [frameIds[0], frameIds.at(-1)] }],
        range: { inSec: 0, outSec: durationSec, status: 'confident', confidence: 0.9 },
        inBoundary: { uncertaintySec: [0, 0], reason: '首帧已进入正式状态', evidenceFrames: [frameIds[0]] },
        outBoundary: { uncertaintySec: [durationSec, durationSec], reason: '末帧仍为正式画面', evidenceFrames: [frameIds.at(-1)] },
        limitations: [],
      }) } }] });
    }
    if (prompt.includes('请独立复核')) {
      endpointCalls++;
      assert(frames.length > 0 && frames.length <= 50, '端点复核只发本端局部图片且不超过全片上限');
      const head = prompt.includes('入点：最早可以开始使用的正式画面');
      const endpoint = head ? 0 : Math.max(0, durationSec - 0.001);
      return Response.json({ model: request.model, choices: [{ message: { content: JSON.stringify({
        summary: head ? '首帧已是正式画面' : '末帧仍在正式内容',
        observations: [{ startSec: 0, endSec: durationSec, state: 'formal', motion: '稳定展示',
          evidenceFrames: [frameIds[0], frameIds.at(-1)] }],
        boundary: { timeSec: endpoint, uncertaintySec: head ? [0, 0] : [endpoint, durationSec],
          decision: head ? 'keep_edge' : 'trim', confidence: 0.9,
          reason: head ? '从首帧开始正式拍摄' : '末帧之后退出正式拍摄',
          beforeEvidence: head ? '没有更早画面' : '末段仍在展示',
          afterEvidence: head ? '后续画面连续' : '没有更多正式画面',
          evidenceFrames: [head ? frameIds[0] : frameIds.at(-1)], riskOfDiscardingFormal: '保守保留正式画面' },
        limitations: [],
      }) } }] });
    }
    visualCalls++;
    const total = Number(prompt.match(/给出 (\d+) 张图/)[1]);
    assert.equal(frames.length, total);
    assert(frames.length > 0, 'the real frame extractor must supply images');
    for (const frame of frames) assert.equal((await sharp(Buffer.from(frame.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
    if (holdVisual) {
      enteredVisual?.();
      await new Promise<void>(resolve => { releaseVisual = resolve; });
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: '实际抽帧的蓝色画面', sellingPoints: [], semanticTags: [],
      action: { description: '蓝色画面', kind: 'continuous', startFrame: 1, endFrame: total },
      effectiveRange: { kind: 'entire', startFrame: 1, endFrame: total, startEvidence: ['整段可用'], endEvidence: ['整段可用'], reason: '整段正式内容' },
      qualityIssues: [], coverFrames: [],
      folders: [],
    }) } }] });
  };
  notes = await read(await materials.POST(json(url, { expectedRevision: notes.revision, visionProviderId: provider.id }), route));
  assert.equal(visualCalls, 1, 'manual descriptions must not prevent required visual range analysis');
  assert.equal(coarseCalls, 1, 'one coarse stage runs inside the existing analysis action');
  assert.equal(endpointCalls, 2,
    `two independent endpoint reviews run inside the same action ${JSON.stringify(notes.run?.errors)}`);
  assert.equal(filenameCalls, 0, '文件名整理由程序直接读，不调用文字模型');
  assert(notes.items[0].analysis?.usableOutUs > 0, 'public results expose the real analysed usable range');
  assert.equal(notes.items[0].profile.id, manualId, 'visual range metadata preserves the authoritative manual profile');
  assert.equal(notes.items[0].profile.content.description, '人工说明先保存');
  assert.deepEqual(notes.run.progress, {
    analysisInputs: { [item.source.assetId]: 'ready' },
    organize: { total: 1, done: 1, failed: 0 }, video: { total: 1, done: 1, failed: 0 },
    review: { total: 1, done: 1, failed: 0 },
    boundary: {
      coarse: { total: 1, done: 1, failed: 0, reused: 0 },
      startReview: { total: 1, done: 1, failed: 0, reused: 0 },
      endReview: { total: 1, done: 1, failed: 0, reused: 0 },
      final: { total: 1, done: 1, failed: 0, reused: 0 },
    },
    speech: { total: 0, done: 0, failed: 0, noSpeech: 0, noAudio: 0, unconfigured: 1 },
    classify: { total: 1, done: 1, failed: 0, empty: 1, unknown: 0, manual: 0 },
  });
  const light = await read(await materials.GET(new NextRequest(`${url}&progress=1`), route));
  assert.deepEqual(light.run.progress, notes.run.progress, '动态轮询只取轻量进度');
  assert.equal(light.items, undefined, '轻量进度不返回完整素材列表');
  notes = await read(await materials.POST(json(url, { expectedRevision: notes.revision }), route));
  assert.equal(visualCalls, 1, '画面已有缓存时，无视觉模型也不重复调用');
  assert.equal(coarseCalls, 1, 'completed Luna stages are reused');
  assert.equal(endpointCalls, 2);
  assert.equal(notes.run.providers.vision, null, '公共接口允许全缓存运行省略视觉模型');
  console.log('public material analysis: manual description and real visual ranges coexist');

  const secondVideo = path.join(root, 'G2_绿色细节.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=96x128:r=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', secondVideo]);
  const secondForm = new FormData();
  secondForm.append('files', new File([fs.readFileSync(secondVideo)], 'G2_绿色细节.mp4', { type: 'video/mp4' }));
  await read(await assets.POST(new NextRequest(`http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: secondForm })));
  notes = await read(await materials.GET(new NextRequest(url), route));
  assert.equal(notes.defaultSelection.length, 2, '默认勾选选中脚本用到的素材；还没导入脚本时等于整批可用素材');
  const pendingNamed = notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'G2');
  assert.equal(pendingNamed.analysis, null, '导入后还没点分析，就还没有画面结果');
  const missingModel = await materials.POST(json(url, { expectedRevision: notes.revision }), route);
  assert.equal(missingModel.ok, false, '确有新画面工作时仍必须选择视觉模型');
  assert.match((await missingModel.json()).message, /请先选「AI 模型」/);
  notes = await read(await materials.POST(json(url, { expectedRevision: notes.revision, visionProviderId: provider.id }), route));
  assert.equal(filenameCalls, 0, '一键分析不调用文字模型');
  assert.equal(visualCalls, 2, '同一段内容不重复分析，只补新导入的那段');
  const named = notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'G2');
  assert.equal(named.profile.provenance.basis, 'video_frames');
  assert.equal(named.profile.provenance.visualObservation, true);
  assert.equal(named.profile.content.description, '实际抽帧的蓝色画面', '画面说明优先于程序底稿');
  assert.equal(notes.items[0].profile.id, manualId, '人工说明不被后续画面分析覆盖');
  console.log('public material analysis: one click runs local draft then visual analysis');

  const voiceVideo = path.join(root, 'VO1_口播.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=black:s=96x128:r=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', voiceVideo]);
  const voiceForm = new FormData();
  voiceForm.append('files', new File([fs.readFileSync(voiceVideo)], 'VO1_口播.mp4', { type: 'video/mp4' }));
  await read(await assets.POST(new NextRequest(`http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: voiceForm })));
  notes = await read(await materials.GET(new NextRequest(url), route));
  const voiceItem = notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'VO1');
  notes = await read(await materials.POST(json(url, {
    expectedRevision: notes.revision, bindingIds: [voiceItem.bindingId], visionProviderId: provider.id,
  }), route));
  assert.equal(visualCalls, 3, '口播也补用途所需的视觉观察');
  assert.equal(notes.run.providers.vision.id, provider.id);
  assert(notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'VO1').analysis);
  assert.equal(notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'VO1').speech.status, 'unconfigured');

  const thirdVideo = path.join(root, 'G3_红色细节.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=96x128:r=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', thirdVideo]);
  const thirdForm = new FormData();
  thirdForm.append('files', new File([fs.readFileSync(thirdVideo)], 'G3_红色细节.mp4', { type: 'video/mp4' }));
  await read(await assets.POST(new NextRequest(`http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: thirdForm })));
  notes = await read(await materials.GET(new NextRequest(url), route));
  holdVisual = true;
  const entered = new Promise<void>(resolve => { enteredVisual = resolve; });
  const late = materials.POST(json(url, { expectedRevision: notes.revision, visionProviderId: provider.id }), route);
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
  assert.equal(notes.items.find((entry: { logicalCode: string }) => entry.logicalCode === 'G3').analysis, null,
    'a late cancelled response must not seed usable ranges for a later model');
  assert.equal(notes.items[0].profile.id, manualId, '已保存的结果在停止后保留');
  console.log('public material analysis: explicit cancellation rejects late provider results');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
