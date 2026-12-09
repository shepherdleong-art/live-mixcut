import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import { fixtureStages, type StagePlan } from './luna-workflow-stage-fixture.ts';
import { createLunaBoundaryStages, type LunaStageCompletionRequest } from '../lib/media-core/luna-boundary/service.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-analysis-ready-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;

const db = new Database(path.join(root, 'workbench.db'));
const { closeDb } = await import('../lib/db.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { listAssetSources, registerManagedCopy, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { cancelFormulaMaterialAnalysis, readFormulaMaterialNotes, readFormulaMaterialProgress, organizeFormulaMaterialNotes } =
  await import('../lib/live-mixcut/formula/material-notes.ts');
const { readFormulaMaterialReadiness } = await import('../lib/live-mixcut/formula/material-readiness.ts');
const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
const { readFormulaLunaBindingDecision, saveFormulaLunaBindingDecision } =
  await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');

const newBatch = (name: string) => createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' });
const readNotes = (batchId: string) => readFormulaMaterialNotes(db, 'p', batchId);
async function importVideo(batchId: string, filename: string, color: string, audio = false, duration = 5) {
  const file = path.join(root, filename);
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=${duration}`,
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:a', 'aac', '-shortest'] : []),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
  return registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: filename });
}
const model = {
  id: 'ready-vision', name: 'Ready fixture', model: 'ready/1',
  async analyze() {
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 5 * US, summary: '产品展示',
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [], usableRanges: [],
      scenes: [{ startUs: 0, endUs: 5 * US, description: '产品展示', labels: [], qualityScore: 1 }],
      folders: [], foldersMethod: 'material-folders/1',
      speechObservation: { onCamera: 'no' as const, reason: '画面没有对镜说话' },
    };
  },
};
const visualPlan: StagePlan = {
  coarse: { startUs: 0, endUs: 4 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 4 * US },
};

const coarseProvider = {
  id: 'mixed-luna', name: 'Mixed Luna fixture', model: 'mixed-luna/1', executionScope: 'fixture', imageLimit: 50,
};

function fixedLunaReply(request: LunaStageCompletionRequest) {
  const label = (value: string) => {
    const [, id, seconds] = value.match(/^(F\d+) \| 判断用素材相对时间 ([\d.]+)s/) ?? [];
    assert(id && seconds, value);
    return { id, seconds: Number(seconds) };
  };
  const first = label(request.images[0].label);
  const last = label(request.images.at(-1)!.label);
  const head = request.stage === 'head_review';
  const edge = head ? first : last;
  return {
    raw: request.stage === 'coarse' ? {
      summary: '固定粗定位',
      cameraSegments: [{ startSec: first.seconds, endSec: last.seconds, state: 'formal',
        motion: '平稳', evidenceFrames: [first.id, last.id] }],
      range: { inSec: first.seconds, outSec: last.seconds, status: 'confident' },
      inBoundary: { uncertaintySec: [first.seconds, first.seconds], reason: '正式起幅', evidenceFrames: [first.id] },
      outBoundary: { uncertaintySec: [last.seconds, last.seconds], reason: '正式落幅', evidenceFrames: [last.id] },
      limitations: [],
    } : {
      summary: '固定端点复核', observations: [], limitations: [],
      boundary: {
        timeSec: edge.seconds, uncertaintySec: [edge.seconds, edge.seconds], decision: head ? 'keep_edge' : 'trim',
        reason: '可核对正式画面边界', beforeEvidence: '画面稳定', afterEvidence: '可见该端画面',
        evidenceFrames: [edge.id], riskOfDiscardingFormal: '保留构图',
      },
    },
    metadata: { responseModel: coarseProvider.model },
  };
}

async function checkCoarseWindowsShareRunCapacity(rateLimited = false) {
  const batchId = newBatch(rateLimited ? '限流时排队窗口等待降速' : '长素材粗定位共享模型名额');
  const short = await importVideo(batchId, 'P31_short.mp4', rateLimited ? 'tomato' : 'olive');
  const long = await importVideo(batchId, 'P32_long.mp4', rateLimited ? 'plum' : 'navy', false, 20);
  const slow = await importVideo(batchId, 'P33_slow.mp4', rateLimited ? 'gold' : 'teal');
  const headStarted = Promise.withResolvers<void>();
  const tailQueued = Promise.withResolvers<void>();
  const releaseShortTail = Promise.withResolvers<void>();
  const bothWindowsStarted = Promise.withResolvers<void>();
  const releaseSlow = Promise.withResolvers<void>();
  const releaseShortHead = Promise.withResolvers<void>();
  const releaseLimitedHead = Promise.withResolvers<void>();
  const active = new Set<string>();
  let peak = 0;
  let mixed: string[] = [];
  const longFrameCounts: number[] = [];
  const responseOrder: string[] = [];
  let limitedHeadAttempts = 0;
  const measured = async <T>(name: string, operation: () => Promise<T>) => {
    active.add(name);
    peak = Math.max(peak, active.size);
    try { return await operation(); } finally { active.delete(name); }
  };
  const service = createLunaBoundaryStages({
    provider: coarseProvider,
    complete: request => {
      const source = [short, long, slow].find(row => request.userPrompt.includes(row.sourceName))!;
      if (source.id === long.id && request.stage === 'coarse') {
        const firstWindow = request.images[0].label.startsWith('F000000 ');
        const name = firstWindow ? 'long head coarse' : 'long tail coarse';
        return measured(name, async () => {
          longFrameCounts.push(request.images.length);
          if (firstWindow) {
            if (rateLimited) {
              if (++limitedHeadAttempts === 1) {
                await releaseLimitedHead.promise;
                throw new Error('HTTP 429 rate limit exceeded');
              }
            } else {
              await bothWindowsStarted.promise;
            }
          } else {
            mixed = [...active].sort();
            bothWindowsStarted.resolve();
            releaseSlow.resolve();
          }
          responseOrder.push(name);
          return fixedLunaReply(request);
        });
      }
      return measured(`${source.sourceName} ${request.stage}`, async () => {
        if (source.id === short.id && request.stage === 'head_review') {
          headStarted.resolve();
          await (rateLimited ? releaseShortHead.promise : bothWindowsStarted.promise);
        }
        if (source.id === short.id && request.stage === 'end_review') await releaseShortTail.promise;
        return fixedLunaReply(request);
      });
    },
  });
  let scheduledLongWindows = 0;
  const stages = {
    ...service,
    locateCoarse: (input: Parameters<typeof service.locateCoarse>[0]) => service.locateCoarse({
      ...input,
      callRequest: (operation, signal, onTerminalFailure) => {
        if (input.sourceName === long.sourceName && ++scheduledLongWindows === 2) tailQueued.resolve();
        return input.callRequest!(operation, signal, onTerminalFailure);
      },
    }),
  };
  const timeout = setTimeout(() => {
    headStarted.resolve();
    releaseShortTail.resolve();
    bothWindowsStarted.resolve();
    releaseSlow.resolve();
    releaseShortHead.resolve();
    releaseLimitedHead.resolve();
  }, 15_000);
  const running = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [short.id, long.id, slow.id],
    lunaBoundary: { stages },
    rateLimitDelaysMs: [0],
    // 这个用例要固定"4 个共享名额"的时序；自适应升速交给并发用例覆盖。
    analysisConcurrency: { initial: 4, max: 4, recoveryMs: 600_000 },
  }, {
    ...model,
    analyze: input => measured(input.sourceName ?? input.assetId, async () => {
      if (input.assetId === slow.assetId) await releaseSlow.promise;
      if (input.assetId === long.assetId) await headStarted.promise;
      return model.analyze();
    }),
  });
  try {
    await Promise.race([tailQueued.promise, running.then(() => assert.fail('second coarse window must be scheduled'))]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...active].sort(), ['P31_short.mp4 end_review', 'P31_short.mp4 head_review', 'P33_slow.mp4',
      'long head coarse'], 'a fifth request waits until a shared permit is released');
    if (rateLimited) {
      releaseLimitedHead.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(active.has('long head coarse'), false, 'the first coarse window has returned 429');
      assert.deepEqual(mixed, [], 'a queued window may not start after 429 while other calls are still active');
      releaseShortHead.resolve();
      releaseSlow.resolve();
    }
    releaseShortTail.resolve();
    const notes = await running;
    assert.equal(notes.run?.state, 'completed', JSON.stringify(notes.run?.errors));
    assert.equal(notes.run?.succeeded, 3);
    assert.equal(peak, 4, 'coarse windows, endpoint reviews and picture requests share the run cap');
    if (rateLimited) {
      assert.deepEqual(mixed, ['long tail coarse'], 'the queued window starts after the gate drops to one active call');
      assert.equal(limitedHeadAttempts, 2, 'only the window that returned 429 is retried');
      assert.deepEqual(longFrameCounts, [40, 40, 40]);
    } else {
      assert.deepEqual(mixed, ['P31_short.mp4 head_review', 'P33_slow.mp4', 'long head coarse', 'long tail coarse']);
      assert.deepEqual(longFrameCounts, [40, 40]);
      assert.deepEqual(responseOrder, ['long tail coarse', 'long head coarse']);
    }
    const facts = notes.items.find(item => item.bindingId === long.id)?.analysis?.boundary?.automaticFacts;
    assert.deepEqual(facts?.coarseLocation.rangeUs, { startUs: 0, endUs: 19_960_000 });
    assert.deepEqual(facts?.finalRangeUs, { startUs: US, endUs: 18_960_000 });
    const material = readFormulaMaterialView(db, 'p', batchId).items.find(item => item.assetId === long.assetId);
    assert.deepEqual([material?.usableInUs, material?.usableOutUs], [US, 18_960_000]);
  } finally {
    clearTimeout(timeout);
    releaseShortTail.resolve();
    bothWindowsStarted.resolve();
    releaseSlow.resolve();
    releaseShortHead.resolve();
    releaseLimitedHead.resolve();
    await running;
  }
}

async function checkCoarseWindowLateResults(mode: 'failed' | 'stopped' | 'mutated', color: string) {
  const batchId = newBatch(`长素材窗口迟到结果-${mode}`);
  const long = await importVideo(batchId, `P34_long_${mode}.mp4`, color, false, 20);
  const bothStarted = Promise.withResolvers<void>();
  const headReply = Promise.withResolvers<void>();
  const tailReply = Promise.withResolvers<void>();
  const lateReply = Promise.withResolvers<void>();
  let requests = 0;
  let tailAborted = false;
  const stages = createLunaBoundaryStages({
    provider: coarseProvider,
    complete: async request => {
      assert.equal(request.stage, 'coarse');
      const head = request.images[0].label.startsWith('F000000 ');
      requests += 1;
      if (requests === 2) bothStarted.resolve();
      if (head) {
        await headReply.promise;
        if (mode === 'failed') return { ...fixedLunaReply(request), raw: null };
      } else {
        request.signal?.addEventListener('abort', () => { tailAborted = true; }, { once: true });
        await tailReply.promise;
        lateReply.resolve();
      }
      return fixedLunaReply(request);
    },
  });
  const running = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [long.id],
    lunaBoundary: { stages },
  }, model);
  try {
    await Promise.race([bothStarted.promise, running.then(() => assert.fail('both coarse requests must start')),
      delay(15_000, undefined, { ref: false }).then(() => assert.fail('timed out waiting for both coarse requests'))]);
    if (mode === 'stopped') {
      const notes = readNotes(batchId);
      cancelFormulaMaterialAnalysis(db, 'p', batchId, { expectedRevision: notes.revision, runId: notes.run!.id });
    } else if (mode === 'mutated') {
      const [original] = listAssetSources(db, long.assetId);
      fs.appendFileSync(resolveSourceFilePath(original.locationJson), Buffer.from('mutated fixture'));
    }
    headReply.resolve();
    const result = await Promise.race([running,
      delay(10_000, undefined, { ref: false }).then(() => assert.fail('the late sibling must not block the batch'))]);
    assert.equal(result.run?.state, mode === 'stopped' ? 'cancelled' : 'failed');
    assert(tailAborted);
    if (mode === 'failed') {
      assert(result.run?.errors.some(error => error.phase === 'coarse'
        && /0–10 秒：粗定位没有返回 JSON 对象/.test(error.message)));
    }
    tailReply.resolve();
    await lateReply.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 2, 'a failed window does not allow either endpoint review');
    assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_stage_cache
      WHERE contentFingerprint=?`).get(long.contentFingerprint) as { count: number }).count, 0);
    const facts = readNotes(batchId).items.find(item => item.bindingId === long.id)?.analysis?.boundary?.automaticFacts;
    assert.notEqual(facts?.status, 'complete');
    assert.equal(facts?.coarseLocation.reference ?? null, null);
    assert.equal(facts?.finalRangeUs ?? null, null);
    if (mode === 'failed') {
      const retryStages = createLunaBoundaryStages({
        provider: coarseProvider,
        complete: async request => request.images[0].label.startsWith('F000000 ')
          ? fixedLunaReply(request) : { ...fixedLunaReply(request), raw: null },
      });
      const retry = await organizeFormulaMaterialNotes(db, 'p', batchId, {
        expectedRevision: readNotes(batchId).revision, bindingIds: [long.id], lunaBoundary: { stages: retryStages },
      }, null);
      const reason = retry.run?.errors.find(error => error.phase === 'coarse')?.message;
      assert.match(reason ?? '', /10–20 秒/);
      const persisted = readNotes(batchId).items[0].analysis?.boundary?.automaticFacts;
      assert.equal(persisted?.coarseLocation.message, reason, '素材资料显示第二次失败的窗口');
    }
  } finally {
    headReply.resolve();
    tailReply.resolve();
    await running;
  }
}

async function checkReadyBeforeSlowVideo() {
  const batchId = newBatch('先就绪先出结果');
  const slow = await importVideo(batchId, 'P1_slow.mp4', 'blue');
  const fast = await importVideo(batchId, 'P2_fast.mp4', 'red');
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const stages = fixtureStages(db, calls, new Map([['*', visualPlan]]));
  const slowStarted = Promise.withResolvers<void>();
  const releaseSlow = Promise.withResolvers<void>();
  const running = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision,
    bindingIds: [slow.id, fast.id],
    lunaBoundary: { stages },
  }, {
    ...model,
    async analyze(input: { assetId: string }) {
      if (input.assetId === slow.assetId) {
        slowStarted.resolve();
        await releaseSlow.promise;
      }
      return model.analyze();
    },
  });
  try {
    await Promise.race([slowStarted.promise, running.then(() => assert.fail('慢素材未开始分析'))]);
    const deadline = Date.now() + 5_000;
    const readFastFacts = () => readNotes(batchId).items.find(item => item.bindingId === fast.id)
      ?.analysis?.boundary?.automaticFacts;
    while (readFastFacts()?.status !== 'complete' && Date.now() < deadline) await delay(25);
    assert.deepEqual(readFastFacts()?.renderRangeUs, { startUs: US, endUs: 3 * US },
      '慢素材仍在等待画面时，快素材已保存本轮有效片段');
    const progress = readFormulaMaterialProgress(db, 'p', batchId).run;
    assert.equal(progress?.state, 'running');
    assert.deepEqual(progress?.progress.video, { total: 2, done: 1, failed: 0 });
    assert.deepEqual(progress?.progress.review, { total: 1, done: 1, failed: 0 });
  } finally {
    releaseSlow.resolve();
    await running;
  }
  const notes = await running;
  assert.equal(notes.run?.state, 'completed');
  assert.equal(notes.run?.succeeded, 2);
  assert.deepEqual(notes.run?.progress.review, { total: 2, done: 2, failed: 0 });
  assert.deepEqual(notes.run?.progress.boundary.final, { total: 2, done: 2, failed: 0, reused: 0 });
  assert.deepEqual(calls, { prepare: 2, coarse: 2, head: 2, tail: 2 });
  assert(notes.items.every(item => item.analysis?.boundary?.automaticFacts?.status === 'complete'));
  assert(notes.items.every(item => item.analysis?.boundary?.automaticFacts?.audio.status === 'no_audio_stream'),
    '本机已核验没有音轨，和未配置原声服务区分开');
}

async function checkSpeechTimeoutRoutes() {
  const batchId = newBatch('原声超时只阻塞口播的有效片段');
  const speech = await importVideo(batchId, 'VO1_speech.mp4', 'orange', true);
  const demonstration = await importVideo(batchId, 'P1_demonstration.mp4', 'purple', true);
  const silent = await importVideo(batchId, 'P2_silent.mp4', 'green');
  const unknown = await importVideo(batchId, '待确认镜头.mp4', 'brown', true);
  await saveFormulaMaterialDetails(db, 'p', batchId, { assetId: speech.assetId, voiceOver: { expectedRevision: 0, value: true } });
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const stages = fixtureStages(db, calls, new Map([['*', visualPlan]]));
  const originalFetch = globalThis.fetch;
  process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://analysis-fixture.invalid';
  process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture-key';
  let active = 0;
  let peak = 0;
  let timeouts = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://analysis-fixture.invalid/v1/audio/transcriptions');
    const signal = init?.signal;
    assert(signal && !signal.aborted);
    active += 1;
    peak = Math.max(active, peak);
    try {
      return await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          assert.equal(signal.reason.name, 'TimeoutError');
          timeouts += 1;
          reject(signal.reason);
        }, { once: true });
      });
    } finally {
      active -= 1;
    }
  };
  try {
    const notes = await organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: readNotes(batchId).revision,
      bindingIds: [speech.id, demonstration.id, silent.id, unknown.id],
      speechTimeoutMs: 3_000,
      lunaBoundary: { stages },
    }, {
      ...model,
      async analyze(input: { assetId: string }) {
        const result = await model.analyze();
        return input.assetId === unknown.assetId ? {
          ...result, speechObservation: { onCamera: 'unknown', reason: '画面不能确认是否对镜说话' },
        } : result;
      },
    });
    assert.equal(peak, 3, '三个有声原片同时遇到同一类原声服务超时');
    assert.equal(timeouts, 3);
    const factsFor = (bindingId: string) => notes.items.find(item => item.bindingId === bindingId)
      ?.analysis?.boundary?.automaticFacts;
    const demonstrationFacts = factsFor(demonstration.id);
    assert.deepEqual(demonstrationFacts?.renderRangeUs, { startUs: US, endUs: 3 * US });
    assert.equal(demonstrationFacts?.audio.status, 'failed');
    assert.match(demonstrationFacts?.audio.message ?? '', /原声检查失败.*可重试/);
    assert.equal(factsFor(speech.id)?.status, 'needs_evidence');
    assert.equal(factsFor(speech.id)?.audio.status, 'failed');
    assert.equal(factsFor(speech.id)?.renderRangeUs, null);
    assert.equal(factsFor(silent.id)?.audio.status, 'no_audio_stream');
    assert.equal(factsFor(silent.id)?.status, 'complete');
    assert.equal(factsFor(unknown.id)?.route, 'unknown');
    assert.deepEqual(notes.run?.progress.speech, { total: 4, done: 1, failed: 3, noSpeech: 0, noAudio: 1, unconfigured: 0 });
    assert.equal(notes.run?.errors.filter(error => error.stage === 'speech').length, 3);
    assert.equal(notes.run?.succeeded, 1);
    const readiness = readFormulaMaterialReadiness(db, 'p', batchId);
    assert.equal(readiness.assets.find(asset => asset.assetId === speech.assetId)?.kind, 'speech_pending');
    assert.equal(readiness.assets.find(asset => asset.assetId === unknown.assetId)?.label, '未确认是否口播');
    await saveFormulaMaterialDetails(db, 'p', batchId, {
      assetId: unknown.assetId, voiceOver: { expectedRevision: 0, value: false },
    });
    await saveFormulaMaterialDetails(db, 'p', batchId, {
      assetId: speech.assetId, voiceOver: { expectedRevision: 1, value: false },
    });
    const corrected = readFormulaMaterialReadiness(db, 'p', batchId);
    assert.notEqual(corrected.assets.find(asset => asset.assetId === unknown.assetId)?.kind, 'voice_unconfirmed');
    assert.notEqual(corrected.assets.find(asset => asset.assetId === speech.assetId)?.kind, 'speech_pending');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
    delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
  }

  const collection = getFormulaCollection(db, 'p', batchId)!;
  const previous = readFormulaLunaBindingDecision(db, collection.id, demonstration.id)!;
  const visualWarning = '已保存的出点取证提示';
  // Seed an accepted final decision whose resolved edge differs from the raw review endpoint.
  const savedFacts = {
    ...previous.facts,
    reviewedRangeUs: { startUs: 0, endUs: 3_910_000 },
    finalRangeUs: { startUs: US, endUs: 2_910_000 },
    renderRangeUs: { startUs: US, endUs: 2_880_000 },
    edges: {
      ...previous.facts.edges,
      end: { ...previous.facts.edges.end, basisUs: 3_910_000, finalUs: 2_910_000, reason: visualWarning },
    },
    warnings: [...previous.facts.warnings, visualWarning],
  };
  saveFormulaLunaBindingDecision(db, {
    ...previous, projectId: 'p', batchId, decisionKey: `${previous.decisionKey}-saved-exact`, facts: savedFacts,
    assertActive: () => {}, assertCurrent: () => {},
  });
  const savedView = readFormulaMaterialView(db, 'p', batchId).items.find(item => item.assetId === demonstration.assetId);
  assert.deepEqual([savedView?.usableInUs, savedView?.usableOutUs], [US, 2_880_000]);
  const notes = await organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [demonstration.id], lunaBoundary: { stages: null },
  }, null);
  const facts = notes.items.find(item => item.bindingId === demonstration.id)?.analysis?.boundary?.automaticFacts;
  assert.equal(facts?.audio.status, 'unconfigured');
  assert.equal(facts?.audio.checked, false);
  assert.equal(facts?.asr.status, 'unconfigured');
  assert.deepEqual(facts?.reviewedRangeUs, savedFacts.reviewedRangeUs);
  assert.deepEqual(facts?.finalRangeUs, savedFacts.finalRangeUs);
  assert.deepEqual(facts?.renderRangeUs, savedFacts.renderRangeUs);
  assert.deepEqual(facts?.edges, savedFacts.edges);
  assert.deepEqual(facts?.warnings, ['声音未确认：ASR 未配置', visualWarning]);
  assert.deepEqual(calls, { prepare: 2, coarse: 2, head: 2, tail: 2 }, '声音未配置时从已完成的画面依据更新本地结果');
}

async function checkSameSourceBindings() {
  const batchId = newBatch('同一原片的两个编号');
  const first = await importVideo(batchId, 'P21_“计划甲”.mp4', 'pink');
  const second = registerFormulaAssetBinding(db, 'p', batchId, {
    assetId: first.assetId, sourcePath: 'P22_“计划乙”.mp4',
  });
  assert.equal(first.contentFingerprint, second.contentFingerprint);
  await saveFormulaMaterialDetails(db, 'p', batchId, {
    assetId: first.assetId, voiceOver: { expectedRevision: 0, value: false },
  });
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const separatePlan: StagePlan = { ...visualPlan, head: { endpointUs: 1_400_000 } };
  const stages = fixtureStages(db, calls, new Map([
    [first.sourceName, visualPlan], [second.sourceName, separatePlan],
  ]));
  const releaseSecond = Promise.withResolvers<void>();
  const running = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [first.id, second.id], lunaBoundary: { stages },
  }, {
    ...model,
    async analyze(input: { sourceName?: string | null }) {
      if (input.sourceName === first.sourceName) throw new Error('first binding vision failed');
      await releaseSecond.promise;
      return model.analyze();
    },
  });
  try {
    const deadline = Date.now() + 10_000;
    const firstFailed = () => readFormulaMaterialProgress(db, 'p', batchId).run?.progress.video.failed === 1;
    while (!firstFailed() && Date.now() < deadline) await delay(25);
    assert(firstFailed(), '第一条画面失败后，仍可等待另一绑定同内容的观察');
  } finally {
    releaseSecond.resolve();
    await running;
  }
  const notes = await running;
  const firstItem = notes.items.find(item => item.bindingId === first.id);
  const secondItem = notes.items.find(item => item.bindingId === second.id);
  const firstFacts = firstItem?.analysis?.boundary?.automaticFacts;
  const secondFacts = secondItem?.analysis?.boundary?.automaticFacts;
  assert.deepEqual([firstItem?.logicalCode, secondItem?.logicalCode], ['P21', 'P22']);
  assert.deepEqual([firstItem?.plannedLine, secondItem?.plannedLine], ['计划甲', '计划乙']);
  assert.deepEqual([firstFacts?.bindingInputs.plannedLine, secondFacts?.bindingInputs.plannedLine], ['计划甲', '计划乙']);
  assert.deepEqual(firstFacts?.renderRangeUs, { startUs: US, endUs: 3 * US });
  assert.deepEqual(secondFacts?.renderRangeUs, { startUs: 1_400_000, endUs: 3 * US });
  assert(firstFacts?.coarseLocation.reference && secondFacts?.coarseLocation.reference);
  assert.notEqual(firstFacts.coarseLocation.reference.cacheKey, secondFacts.coarseLocation.reference.cacheKey);
  assert(firstFacts.startReview.reference && secondFacts.startReview.reference);
  assert.notEqual(firstFacts.startReview.reference.cacheKey, secondFacts.startReview.reference.cacheKey);
  assert.deepEqual(notes.run?.progress.review, { total: 2, done: 2, failed: 0 });
  assert.deepEqual(calls, { prepare: 2, coarse: 2, head: 2, tail: 2 });

  const retryNames: string[] = [];
  const repaired = await organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: notes.revision, bindingIds: [first.id, second.id], lunaBoundary: { stages },
  }, { ...model, async analyze(input) {
    retryNames.push(input.sourceName!);
    return { ...await model.analyze(), sellingPoints: ['甲的卖点'] };
  } });
  assert.deepEqual(retryNames, [first.sourceName], '只补缺少自己画面回答的编号');
  const unchanged = await organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: repaired.revision, bindingIds: [first.id, second.id], lunaBoundary: { stages },
  }, null);
  assert.deepEqual(unchanged.items.find(item => item.bindingId === first.id)?.profile?.content.sellingPoints, ['甲的卖点']);
  assert.deepEqual(calls, { prepare: 2, coarse: 2, head: 2, tail: 2 }, '重复分析已经完成的编号没有模型调用');
  assert.deepEqual(unchanged.run?.progress.boundary.final, { total: 2, done: 2, failed: 0, reused: 2 });
  assert.deepEqual(unchanged.run?.progress.boundary.coarse, { total: 2, done: 2, failed: 0, reused: 2 });
  return first;
}

async function checkSameSourceReadiness() {
  const batchId = newBatch('同源编号共用已核验的画面和原声');
  const first = await importVideo(batchId, 'P24_first.mp4', 'chocolate', true);
  const second = registerFormulaAssetBinding(db, 'p', batchId, {
    assetId: first.assetId, sourcePath: 'P25_slow.mp4',
  });
  const slowVisionStarted = Promise.withResolvers<void>();
  const releaseVision = Promise.withResolvers<void>();
  const releaseSpeech = Promise.withResolvers<void>();
  let transcriptions = 0;
  const originalFetch = globalThis.fetch;
  process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alias-asr-fixture.invalid';
  process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture-key';
  globalThis.fetch = async url => {
    assert.equal(String(url), 'https://alias-asr-fixture.invalid/v1/audio/transcriptions');
    if (++transcriptions > 1) return new Response('{}', { status: 500 });
    await releaseSpeech.promise;
    return Response.json({ text: '现场人声', words: [{ word: '现场人声', start: 1.1, end: 2.2 }] });
  };
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const stages = fixtureStages(db, calls, new Map([['*', visualPlan]]));
  const running = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [first.id, second.id], lunaBoundary: { stages },
  }, {
    ...model,
    async analyze(input: { sourceName?: string | null }) {
      if (input.sourceName === second.sourceName) {
        slowVisionStarted.resolve();
        await releaseVision.promise;
        return { ...await model.analyze(), sellingPoints: ['细节展示'], speechObservation: { onCamera: 'yes', reason: '重复请求给出冲突结果' } };
      }
      await slowVisionStarted.promise;
      return { ...await model.analyze(), sellingPoints: ['前后对比'] };
    },
  });
  const boundaries = (notes: ReturnType<typeof readNotes>) => [first, second].map(binding =>
    notes.items.find(item => item.bindingId === binding.id)?.analysis?.boundary?.automaticFacts);
  try {
    const deadline = Date.now() + 8_000;
    while ((!transcriptions || readNotes(batchId).run?.progress.video.done !== 1) && Date.now() < deadline) await delay(25);
    assert.equal(readNotes(batchId).run?.progress.video.done, 1, '已有一份可复用观察，另一次画面请求仍在飞');
    releaseSpeech.resolve();
    while (!boundaries(readNotes(batchId)).every(facts => facts?.status === 'complete') && Date.now() < deadline) await delay(25);
    const ready = readNotes(batchId);
    assert.equal(transcriptions, 1, '同内容的编号共用一次原声服务请求');
    assert.equal(ready.run?.state, 'running');
    assert.deepEqual(boundaries(ready).map(facts => facts?.audio.status), ['transcribed', 'transcribed'],
      '两个编号都应在重复画面请求结束前保存自己的有效片段');
    assert.deepEqual(ready.run?.progress.boundary.final, { total: 2, done: 2, failed: 0, reused: 0 });
    const readyFacts = boundaries(ready);
    releaseVision.resolve();
    const final = await running;
    assert.equal(final.run?.state, 'completed');
    assert.deepEqual(boundaries(final), readyFacts, '迟到的重复画面观察不能使已保存的绑定事实失效');
    for (const notes of [final, await organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: final.revision, bindingIds: [first.id, second.id], lunaBoundary: { stages },
    }, null)]) {
      assert.deepEqual([first, second].map(binding => notes.items.find(item => item.bindingId === binding.id)?.profile?.content.sellingPoints),
        [['前后对比'], ['细节展示']], '同源不同提示词的卖点分别保存，重读缓存时也保留');
    }
    const sources = readFormulaMaterialView(db, 'p', batchId).items[0].sources;
    assert.deepEqual([first, second].map(binding => sources.find(source => source.bindingId === binding.id)?.observation?.sellingPoints),
      [['前后对比'], ['细节展示']], '素材详情按所选编号读取自己的画面卖点');
    // 升级前的画面缓存只认识原片。同一份旧回答不能填到两个编号。
    db.prepare(`UPDATE live_mixcut_formula_material_analysis SET analysisJson=json_remove(
      analysisJson, '$.profilePromptKey', '$.profileVariants') WHERE projectId=? AND contentFingerprint=?`)
      .run('p', first.contentFingerprint);
    const legacy = readNotes(batchId);
    assert(legacy.items.every(item => item.needsVideoObservation));
    const repaired = await organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: legacy.revision, bindingIds: [second.id], lunaBoundary: { stages },
    }, { ...model, async analyze() { return { ...await model.analyze(), sellingPoints: ['补录细节'] }; } });
    assert.equal(repaired.items.find(item => item.bindingId === first.id)?.needsVideoObservation, true);
    assert.deepEqual(repaired.items.find(item => item.bindingId === second.id)?.profile?.content.sellingPoints, ['补录细节']);
  } finally {
    slowVisionStarted.resolve();
    releaseVision.resolve();
    releaseSpeech.resolve();
    await running;
    globalThis.fetch = originalFetch;
    delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
    delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
  }
}

async function checkSharedSpeechDispatchesAllReadyBindings() {
  const batchId = newBatch('同一份转写完成后并发复核四个编号');
  const first = await importVideo(batchId, 'P41_first.mp4', 'salmon', true);
  const bindings = [first, ...['P42', 'P43', 'P44'].map(code =>
    registerFormulaAssetBinding(db, 'p', batchId, { assetId: first.assetId, sourcePath: `${code}_detail.mp4` }))];
  const bindingIds = bindings.map(binding => binding.id);
  const prepared = await organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds,
  }, model);
  assert.equal(prepared.run?.state, 'completed');

  const originalFetch = globalThis.fetch;
  let speechRequests = 0;
  process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://fanout-fixture.invalid';
  process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
  globalThis.fetch = async url => {
    assert.equal(String(url), 'https://fanout-fixture.invalid/v1/audio/transcriptions');
    speechRequests++;
    return Response.json({ text: '现场人声', words: [{ word: '现场人声', start: 1, end: 2 }] });
  };
  const fixture = fixtureStages(db, { prepare: 0, coarse: 0, head: 0, tail: 0 }, new Map([['*', visualPlan]]));
  const entered = new Set<string>();
  const allStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: prepared.revision, bindingIds, lunaBoundary: { stages: {
      ...fixture, async locateCoarse(input) {
        entered.add(input.sourceName!);
        if (entered.size === bindings.length) allStarted.resolve();
        await release.promise;
        return fixture.locateCoarse(input);
      },
    } },
  }, null);
  try {
    await Promise.race([allStarted.promise, run.then(() => assert.fail('粗定位未全部开始')),
      delay(10_000, undefined, { ref: false }).then(() => assert.fail('粗定位仍在等待另一编号结束'))]);
    release.resolve();
    assert.equal((await run).run?.state, 'completed');
    assert.equal(speechRequests, 1);
  } finally {
    release.resolve();
    globalThis.fetch = originalFetch;
    delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
    delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
    await run;
  }
}

async function checkLateBoundaryAfterManualEdit(source: Awaited<ReturnType<typeof importVideo>>) {
  const editedBatch = newBatch('保存人工有效片段的资料集合');
  const otherBatch = newBatch('同一原片的另一个资料集合');
  const edited = registerFormulaAssetBinding(db, 'p', editedBatch, {
    assetId: source.assetId, sourcePath: 'P31_“计划丙”.mp4',
  });
  const other = registerFormulaAssetBinding(db, 'p', otherBatch, {
    assetId: source.assetId, sourcePath: 'P32_“计划丁”.mp4',
  });
  for (const batchId of [editedBatch, otherBatch]) {
    await saveFormulaMaterialDetails(db, 'p', batchId, {
      assetId: source.assetId, voiceOver: { expectedRevision: 0, value: false },
    });
  }
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const fixture = fixtureStages(db, calls, new Map([['*', visualPlan]]));
  const reviewStarted = Promise.withResolvers<void>();
  const releaseReview = Promise.withResolvers<void>();
  const stages = {
    ...fixture,
    async reviewEndpoint(input: Parameters<typeof fixture.reviewEndpoint>[0]) {
      if (input.sourceName === edited.sourceName && input.edge === 'head') {
        reviewStarted.resolve();
        await releaseReview.promise;
      }
      return fixture.reviewEndpoint(input);
    },
  };
  const classificationModel = { ...model, async classify() { return { folders: [] }; } };
  const analyze = (batchId: string, bindingId: string) => organizeFormulaMaterialNotes(db, 'p', batchId, {
    expectedRevision: readNotes(batchId).revision, bindingIds: [bindingId], lunaBoundary: { stages },
  }, classificationModel);
  const editedRun = analyze(editedBatch, edited.id);
  const otherRun = analyze(otherBatch, other.id);
  try {
    await Promise.race([reviewStarted.promise, editedRun.then(() => assert.fail('人工修改前端点复核未开始'))]);
    await saveFormulaAssetRanges(db, 'p', editedBatch, {
      assetId: source.assetId, contentFingerprint: source.contentFingerprint,
      expectedInputRevision: readNotes(editedBatch).revision, expectedRangeRevision: 0,
      confirmed: true, ranges: [{ label: '人工范围', inUs: 2 * US, outUs: 4 * US }],
    });
  } finally {
    releaseReview.resolve();
    await Promise.all([editedRun, otherRun]);
  }
  const editedView = readFormulaMaterialView(db, 'p', editedBatch).items[0];
  assert.deepEqual([editedView.usableInUs, editedView.usableOutUs], [2 * US, 4 * US]);
  const editedNotes = await editedRun;
  assert.equal(editedNotes.items[0].analysis?.boundary?.automaticFacts, undefined, '迟到的自动范围没有落库');
  const otherNotes = await otherRun;
  const otherFacts = otherNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(otherNotes.run?.state, 'completed');
  assert.equal(otherFacts?.bindingInputs.plannedLine, '计划丁');
  assert.deepEqual(otherFacts?.renderRangeUs, { startUs: US, endUs: 3 * US });
}

try {
  db.pragma('foreign_keys = ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','素材分析');");
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  await checkCoarseWindowsShareRunCapacity();
  await checkCoarseWindowsShareRunCapacity(true);
  await checkCoarseWindowLateResults('failed', 'indigo');
  await checkCoarseWindowLateResults('stopped', 'maroon');
  await checkCoarseWindowLateResults('mutated', 'aqua');
  await checkReadyBeforeSlowVideo();
  await checkSpeechTimeoutRoutes();
  const sameSource = await checkSameSourceBindings();
  await checkSameSourceReadiness();
  await checkSharedSpeechDispatchesAllReadyBindings();
  await checkLateBoundaryAfterManualEdit(sameSource);
  console.log('素材分析就绪派发通过');
} finally {
  closeDb();
  db.close();
  assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
