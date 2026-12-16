import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import {
  LUNA_COARSE_METHOD,
  LUNA_COARSE_PROMPT_METHOD,
  LUNA_ENDPOINT_METHOD,
  LUNA_ENDPOINT_PROMPT_METHOD,
  LUNA_PARSER_METHOD,
  LUNA_SAMPLING_METHOD,
  LUNA_STAGE_CACHE_METHOD,
  type LunaCoarseStageFact,
  type LunaEndpointStageFact,
  type LunaProviderSnapshot,
  type LunaStageCacheIdentity,
} from '../lib/media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../lib/media-core/luna-boundary/motion.ts';
import { COMBINED_VISUAL_BOUNDARY_METHOD, readAutomaticVideoBoundaryFacts } from '../lib/media-core/effective-boundary-policy.ts';
import type { VideoContentModel } from '../lib/media-core/adapters/video-analysis.ts';
import { INLINE_FORMAL_TAIL_METHOD } from '../lib/media-core/luna-boundary/formal-tail.ts';
import { MATERIAL_VISION_GRID_METHOD } from '../lib/media-core/adapters/material-vision-grid.ts';
import { MATERIAL_STEADY_EDGE_METHOD } from '../lib/media-core/adapters/material-steady-edges.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from '../lib/live-mixcut/formula/material-folders.ts';
import { analysisLimiterFor } from '../lib/live-mixcut/formula/analysis-concurrency.ts';
import type {
  LunaBoundaryStages,
  LunaCoarseStageInput,
  LunaEndpointStageInput,
} from '../lib/media-core/luna-boundary/service.ts';
import type { LunaPreparedVideo } from '../lib/media-core/luna-boundary/probe.ts';
import {
  loadFormulaLunaStageCache, saveFormulaLunaBindingDecision,
} from '../lib/live-mixcut/formula/material-luna-boundary-store.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-material-orchestration-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;

const db = new Database(path.join(root, 'workbench.db'));
assert.equal(path.resolve(db.name), path.join(root, 'workbench.db'));
const { closeDb } = await import('../lib/db.ts');

type StageCalls = {
  analyze: number;
  prepare: number;
  coarse: number;
  head: number;
  tail: number;
};

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function providerSnapshot(model = 'GPT-5-6-Luna-Standard'): LunaProviderSnapshot {
  return {
    id: 'luna-fixture',
    name: 'Luna fixture',
    model,
    executionScope: 'fixture',
    supportsImageInput: true,
    capacity: {
      source: 'provider_declared',
      imageLimit: 50,
      encodedByteLimit: 20 * 1024 * 1024,
      providerDeclaredImageLimit: 50,
      providerDeclaredEncodedByteLimit: 20 * 1024 * 1024,
    },
  };
}

function prepared(filePath: string, durationUs: number): LunaPreparedVideo {
  const stat = fs.statSync(filePath);
  return {
    source: { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs },
    timing: {
      containerStartUs: 0,
      sourceStartUs: 0,
      sourceEndUs: durationUs,
      durationUs,
      firstFrameSourcePtsUs: 0,
      lastFrameSourcePtsUs: Math.round(durationUs - 40_000),
      frameRate: 25,
      variableFrameRate: false,
      frameCount: Math.round(durationUs / 40_000),
      timeBase: '1/1000',
      width: 64,
      height: 64,
    },
    frames: Array.from({ length: Math.round(durationUs / 40_000) }, (_, index) => ({
      sourceIndex: index,
      frameId: `F${String(index).padStart(6, '0')}`,
      timeUs: Math.round(index * 40_000),
      sourcePtsUs: Math.round(index * 40_000),
    })),
  };
}

function stageIdentity(input: LunaCoarseStageInput | LunaEndpointStageInput, edge?: 'head' | 'tail',
  providerModel = 'GPT-5-6-Luna-Standard') {
  const provider = providerSnapshot(providerModel);
  const promptInputsSha256 = createHash('sha256').update(JSON.stringify({
    sourceName: input.sourceName?.trim() || null,
    logicalCode: input.logicalCode?.trim() || null,
    ...('reviewRequestId' in input && input.reviewRequestId ? { reviewRequestId: input.reviewRequestId } : {}),
  })).digest('hex');
  const asrEvidenceSha256 = input.asrEvidenceIdentityJson || input.speechReference
    ? createHash('sha256').update(JSON.stringify({
      speechReference: input.speechReference ?? null,
      asrEvidenceIdentityJson: input.asrEvidenceIdentityJson ?? null,
      asrCleaningMethod: input.asrCleaningMethod ?? null,
    })).digest('hex')
    : null;
  return {
    method: LUNA_STAGE_CACHE_METHOD as typeof LUNA_STAGE_CACHE_METHOD,
    stage: edge === 'head' ? 'start_review' as const : edge === 'tail' ? 'end_review' as const : 'coarse' as const,
    key: `fixture-${edge ?? 'coarse'}-${input.contentFingerprint}`
      + ('reviewRequestId' in input && input.reviewRequestId ? `-${input.reviewRequestId}` : ''),
    projectTaskScope: input.projectTaskScope,
    contentFingerprint: input.contentFingerprint,
    source: { ...input.prepared.source },
    videoStream: {
      containerStartUs: input.prepared.timing.containerStartUs,
      sourceStartUs: input.prepared.timing.sourceStartUs,
      sourceEndUs: input.prepared.timing.sourceEndUs,
      durationUs: input.prepared.timing.durationUs,
      frameRate: input.prepared.timing.frameRate,
      variableFrameRate: input.prepared.timing.variableFrameRate,
      frameCount: input.prepared.timing.frameCount,
    },
    provider: {
      id: provider.id,
      model: provider.model,
      executionScope: provider.executionScope,
    },
    methods: {
      stage: edge ? LUNA_ENDPOINT_METHOD : LUNA_COARSE_METHOD,
      prompt: edge ? LUNA_ENDPOINT_PROMPT_METHOD : LUNA_COARSE_PROMPT_METHOD,
      sampling: LUNA_SAMPLING_METHOD,
      motion: edge ? LUNA_MOTION_METHOD : null,
      parser: LUNA_PARSER_METHOD,
    },
    inputs: {
      speechSha256: null,
      promptInputsSha256,
      asrEvidenceSha256,
      intervalsUs: edge ? [{ startUs: 0, endUs: 3_000_000 }] : [{ startUs: 0, endUs: 3_000_000 }],
      frameTimesUs: [],
      frameHashes: [],
      candidateUs: 'candidateUs' in input ? input.candidateUs : null,
    },
  };
}

type FakeStageOptions = {
  endpointFailure?: LunaEndpointStageInput['edge'];
  coarseFailures?: number;
  rateLimitCoarseAttempts?: number;
  providerModel?: string;
  delayMs?: number;
  coarseStatus?: 'complete' | 'uncertain';
  coarseRangeUs?: { startUs: number; endUs: number };
  tailStatus?: 'complete' | 'uncertain';
};

function fakeStages(calls: StageCalls, options: FakeStageOptions = {}): LunaBoundaryStages {
  const provider = providerSnapshot(options.providerModel);
  let endpointFailure = options.endpointFailure;
  let coarseFailures = options.coarseFailures ?? 0;
  let rateLimitCoarseAttempts = options.rateLimitCoarseAttempts ?? 0;
  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    async prepareVideo(input) {
      calls.prepare += 1;
      return prepared(input.filePath, 3 * US);
    },
    async locateCoarse(input): Promise<LunaCoarseStageFact> {
      const identity = stageIdentity(input, undefined, provider.model);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached?.stage === 'coarse') return cached;
      calls.coarse += 1;
      if (rateLimitCoarseAttempts > 0) {
        rateLimitCoarseAttempts -= 1;
        return {
          stage: 'coarse',
          method: LUNA_COARSE_METHOD,
          status: 'failed',
          timing: input.prepared.timing,
          provider,
          evidence: null,
          request: null,
          response: null,
          warnings: [],
          corrections: [],
          failure: { code: 'provider_failed', message: 'HTTP 429 rate limit exceeded' },
          cacheIdentity: identity,
        };
      }
      if (coarseFailures > 0) {
        coarseFailures -= 1;
        return {
          stage: 'coarse',
          method: LUNA_COARSE_METHOD,
          status: 'failed',
          timing: input.prepared.timing,
          provider,
          evidence: null,
          request: null,
          response: null,
          warnings: [],
          corrections: [],
          failure: { code: 'invalid_response', message: 'fixture 粗定位失败' },
          cacheIdentity: identity,
        };
      }
      if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
      const status = options.coarseStatus ?? 'complete';
      return {
        stage: 'coarse',
        method: LUNA_COARSE_METHOD,
        status,
        timing: input.prepared.timing,
        provider,
        evidence: {
          summary: '全片正式展示',
          cameraSegments: [],
          rangeUs: options.coarseRangeUs ?? { startUs: 0, endUs: 3 * US },
          rangeStatus: status === 'complete' ? 'confident' : 'uncertain',
          inBoundary: { uncertaintyUs: { startUs: 0, endUs: 0 }, reason: '首帧', evidenceFrames: [] },
          outBoundary: { uncertaintyUs: { startUs: 3 * US, endUs: 3 * US }, reason: '末帧', evidenceFrames: [] },
          limitations: [],
        },
        request: null,
        response: {
          metadata: { requestedModel: provider.model, responseModel: provider.model, httpStatus: 200, requestId: 'coarse' },
          raw: { fixture: 'coarse' },
        },
        warnings: status === 'uncertain'
          ? ['模型粗定位状态为 uncertain，范围仅作为临时候选；必须由入点/出点复核决定最终边界']
          : [],
        corrections: [],
        failure: null,
        cacheIdentity: identity,
      };
    },
    async reviewEndpoint(input): Promise<LunaEndpointStageFact> {
      const identity = stageIdentity(input, input.edge, provider.model);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached && cached.stage !== 'coarse') return cached;
      if (input.edge === 'head') calls.head += 1;
      else calls.tail += 1;
      const endpoint = input.edge === 'head' ? 0 : 3 * US;
      if (input.edge === endpointFailure) {
        endpointFailure = undefined;
        return {
          stage: input.edge === 'head' ? 'head_review' : 'end_review',
          edge: input.edge,
          method: LUNA_ENDPOINT_METHOD,
          status: 'failed',
          timing: input.prepared.timing,
          provider,
          candidateUs: input.candidateUs,
          inspectedIntervalsUs: [],
          windowUs: null,
          evidence: null,
          motion: [],
          request: null,
          response: null,
          warnings: [],
          corrections: [],
          failure: { code: 'invalid_response', message: 'fixture 端点复核暂时失败' },
          cacheIdentity: identity,
        };
      }
      const status = input.edge === 'tail' ? options.tailStatus ?? 'complete' : 'complete';
      return {
        stage: input.edge === 'head' ? 'head_review' : 'end_review',
        edge: input.edge,
        method: LUNA_ENDPOINT_METHOD,
        status,
        timing: input.prepared.timing,
        provider,
        candidateUs: input.candidateUs,
        inspectedIntervalsUs: [{ startUs: 0, endUs: 3 * US }],
        windowUs: { startUs: 0, endUs: 3 * US },
        evidence: {
          summary: '端点复核',
          observations: [],
          decision: status === 'complete' ? (input.edge === 'head' ? 'keep_edge' : 'trim') : 'uncertain',
          endpointUs: status === 'complete' ? endpoint : null,
          uncertaintyUs: status === 'complete'
            ? { startUs: endpoint, endUs: endpoint }
            : { startUs: 2_800_000, endUs: 3_000_000 },
          confidence: status === 'complete' ? 0.9 : 0.4,
          reason: status === 'complete' ? '正式画面端点' : '尾部退出原因仍不确定',
          beforeEvidence: '',
          afterEvidence: '',
          evidenceFrames: [],
          riskOfDiscardingFormal: '',
          limitations: [],
        },
        motion: [],
        request: null,
        response: {
          metadata: { requestedModel: provider.model, responseModel: provider.model, httpStatus: 200, requestId: input.edge },
          raw: status === 'uncertain'
            ? {
              fixture: input.edge,
              observations: [{
                startSec: 2.8,
                endSec: 3,
                state: 'uncertain',
                motion: '保留原始尾部观察',
                evidenceFrames: [],
              }],
            }
            : { fixture: input.edge },
        },
        warnings: status === 'uncertain' ? ['端点不确定'] : [],
        corrections: [],
        failure: null,
        cacheIdentity: identity,
      };
    },
  };
}

async function setup() {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','Luna 编排');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, []);
  const batchId = createBatchProduction(db, 'p', 'Luna 批次', undefined, { planningMode: 'formula' });
  const file = path.join(root, 'G1_展示.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=64x64:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
  const binding = registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: '素材/G1_展示.mp4' });
  return {
    batchId, assetId, binding, filePath: file,
    createBatch: (name: string) => createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' }),
    bind: (targetBatchId: string, sourcePath: string) =>
      registerFormulaAssetBinding(db, 'p', targetBatchId, { assetId, sourcePath }),
    addVideo: async (targetBatchId: string, name: string, color: string) => {
      const target = path.join(root, name);
      await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=3`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', target]);
      const nextAssetId = await registerManagedCopy(db, 'p', { sourcePath: target });
      return {
        assetId: nextAssetId,
        binding: registerFormulaAssetBinding(db, 'p', targetBatchId, {
          assetId: nextAssetId,
          sourcePath: `素材/${name}`,
        }),
      };
    },
  };
}

try {
  const fixture = await setup();
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD, analyzeVideoWithVision } = await import('../lib/media-core/adapters/video-analysis.ts');
  const calls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const visualObservation = () => ({
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs: 3 * US,
    summary: '绿色产品展示',
    sellingPoints: [],
    semanticTags: [],
    usableRanges: [],
    qualityIssues: [],
    coverFrameTimesUs: [],
    scenes: [{ startUs: 0, endUs: 3 * US, description: '绿色产品展示', labels: [], qualityScore: 1 }],
    speechObservation: { onCamera: 'no' as const, reason: '没有对镜说话' },
    folders: [],
    foldersMethod: 'material-folders/1',
  });
  const model = {
    id: 'luna-fixture',
    name: 'Luna fixture',
    model: 'GPT-5-6-Luna-Standard',
    async analyze() {
      calls.analyze += 1;
      return visualObservation();
    },
    async classify() {
      return { folders: [], reason: 'fixture 沿用已有画面观察' };
    },
  };
  const stages = fakeStages(calls);
  const combinedCases = [
    { name: '两端清楚', color: 'gold', head: 0, tail: 0, continuous: true, status: 'complete' },
    { name: '仅入点待核', color: 'lavender', head: 1, tail: 0, continuous: true, status: 'complete' },
    { name: '仅出点待核', color: 'orchid', head: 0, tail: 1, continuous: true, status: 'complete' },
    { name: '中间有废片', color: 'plum', head: 0, tail: 0, continuous: false, status: 'needs_manual' },
    { name: '连续性未知', color: 'tan', head: 0, tail: 0, continuous: null, status: 'needs_evidence' },
  ] as const;
  for (const [index, test] of combinedCases.entries()) {
    const batchId = fixture.createBatch(test.name);
    await fixture.addVideo(batchId, `P${90 + index}_${test.name}.mp4`, test.color);
    const combinedCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
    const combinedModel: VideoContentModel = {
      ...model,
      async analyze(input) {
        assert.equal(input.combinedBoundary, true);
        combinedCalls.analyze += 1;
        return {
          ...visualObservation(),
          folders: ['hook_opening'],
          foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
          combinedBoundary: {
            method: COMBINED_VISUAL_BOUNDARY_METHOD,
            continuous: test.continuous,
            start: { timeUs: 0, certainty: test.head ? 'uncertain' : 'clear', reason: '第一帧已开始展示' },
            end: { timeUs: test.head ? 2_800_000 : 3 * US, certainty: test.tail ? 'uncertain' : 'clear', reason: '展示结束' },
          },
        };
      },
      async classify() { assert.fail('the first visual reply already includes folders'); },
    };
    const combinedStages = fakeStages(combinedCalls);
    const analyzeCombined = (selectedStages = combinedStages) => organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision,
      lunaBoundary: { stages: selectedStages },
    }, combinedModel);
    if (test.head) {
      const partial = await analyzeCombined({
        ...combinedStages,
        async prepareVideo() { throw new Error('fixture 复核准备失败'); },
      });
      const partialFacts = partial.items[0].analysis?.boundary?.automaticFacts;
      assert.equal(partialFacts?.status, 'needs_evidence');
      assert.match(partialFacts.startReview.message ?? '', /复核准备失败/);
      assert.equal(partialFacts.endReview.reference?.kind, 'visual_analysis');
    }
    const result = await analyzeCombined();
    const item = result.items[0];
    const facts = item.analysis?.boundary?.automaticFacts;
    assert.equal(facts?.status, test.status, JSON.stringify(facts ?? result.run?.errors));
    assert.equal(facts.coarseLocation.reference?.kind, 'visual_analysis');
    if (test.status === 'complete') {
      const out = test.head ? 1_800_000 : 2 * US;
      assert.deepEqual([item.analysis?.usableInUs, item.analysis?.usableOutUs], [US, out]);
      assert.equal(facts.startReview.reference?.kind, test.head ? 'start_review' : 'visual_analysis');
      assert.equal(facts.endReview.reference?.kind, test.tail ? 'end_review' : 'visual_analysis');
    } else {
      assert.equal(facts.renderRangeUs, null);
      assert.ok(facts.pendingReasons.length);
    }
    assert.deepEqual(item.folders, ['hook_opening']);
    assert.equal(result.run?.progress.boundary.coarse.total, 0);
    assert.deepEqual(combinedCalls, { analyze: 1, coarse: 0, prepare: test.head + test.tail,
      head: test.head, tail: test.tail });
    const repeated = await analyzeCombined();
    assert.equal(repeated.items[0].analysis?.boundary?.automaticFacts?.status, test.status);
    assert.deepEqual(combinedCalls, { analyze: 1, coarse: 0, prepare: test.head + test.tail,
      head: test.head, tail: test.tail });
  }
  {
    const batchId = fixture.createBatch('宫格片尾保护与手动复核');
    await fixture.addVideo(batchId, 'P106_宫格片尾.mp4', 'maroon');
    const localCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
    const localModel: VideoContentModel = { ...model, async analyze(input) {
      assert.equal(input.dynamicGrid, true);
      localCalls.analyze++;
      return { ...visualObservation(), imageLayout: MATERIAL_VISION_GRID_METHOD, folders: [],
        steadyEdges: { method: MATERIAL_STEADY_EDGE_METHOD, head: { timeUs: 300_000, reason: 'occlusion', samples: 3 },
          tail: { timeUs: 2_200_000, reason: 'motion', samples: 8 } },
        foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD, combinedBoundary: { method: COMBINED_VISUAL_BOUNDARY_METHOD,
          continuous: true, start: { timeUs: 340_000, certainty: 'uncertain', sparseClaim: true, reason: '黑场后开始展示' },
          end: { timeUs: 3 * US, certainty: 'clear', reason: '最后一帧仍在展示' } } };
    } };
    const base = fakeStages(localCalls);
    let provideProof = true;
    const reviewIds: string[] = [];
    const reviewPermits: number[] = [];
    const localStages: LunaBoundaryStages = { ...base, async reviewEndpoint(input) {
      reviewPermits.push(analysisLimiterFor(base.provider.id).activeCount);
      if (input.edge === 'tail') assert.equal(input.candidateUs, 2_200_000, '运动起点仅用于选取出点取证窗口');
      if (input.edge === 'tail' && input.reviewRequestId) reviewIds.push(input.reviewRequestId);
      const fact = await base.reviewEndpoint(input);
      if (input.edge !== 'tail' || !provideProof || !fact.evidence) return fact;
      const images = Array.from({ length: 10 }, (_, index) => ({
        index: index + 1, frameId: `F${100 + index}`, label: `F${100 + index}`, timeUs: 2 * US + index * 100_000,
        sourcePtsUs: 2 * US + index * 100_000, contextOnly: false, sha256: 'a'.repeat(64),
        encodedBytes: 10, cacheName: `f${index}.jpg`,
      }));
      return { ...fact, evidence: { ...fact.evidence, decision: 'keep_edge', observations: [
        { state: 'formal', startUs: 2 * US, endUs: 3 * US, motion: '持续展示', evidenceFrames: ['F100', 'F109'] },
      ] }, request: { method: LUNA_ENDPOINT_PROMPT_METHOD, systemPrompt: 'fixture', userPrompt: 'fixture', promptSha256: 'a'.repeat(64),
        images, intervalsUs: [{ startUs: 2 * US, endUs: 3 * US }], budget: { maxImages: 40, maxEncodedBytes: 1000,
          imageCount: 10, encodedBytes: 100, base64Bytes: 140, estimatedJsonBytes: 500, source: 'provider_declared' } } };
    } };
    const first = await organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision, dynamicGrid: true, lunaBoundary: { stages: localStages },
    }, localModel);
    assert.deepEqual(localCalls, { analyze: 1, prepare: 1, coarse: 0, head: 0, tail: 1 });
    const firstFacts = first.items[0].analysis?.boundary?.automaticFacts;
    assert.equal(firstFacts?.status, 'complete', JSON.stringify(first.run?.errors));
    assert.equal(firstFacts.startReview.endpointUs, 300_000);
    assert.equal(firstFacts.finalRangeUs?.startUs, 300_000);
    assert.equal(firstFacts.endReview.keepFormalTail, true);
    assert.equal(firstFacts.finalRangeUs?.endUs, 3 * US);
    assert.equal(firstFacts.edges.end.offsetUs, 0);
    const review = () => organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision, bindingIds: [first.items[0].bindingId],
      reviewBoundaryOnly: true, lunaBoundary: { stages: localStages },
    }, localModel);
    reviewPermits.length = 0;
    const refreshed = await review();
    assert.equal(refreshed.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs?.endUs, 3 * US);
    assert.equal(localCalls.analyze, 1);
    assert.equal(localCalls.head, 1);
    assert.equal(localCalls.tail, 2);
    assert.equal(reviewPermits.length, 2);
    assert(reviewPermits.every(count => count > 0), '仅复核已有画面时，首尾请求都要占用实际供应商的额度');
    provideProof = false;
    const failed = await review();
    assert.equal(failed.run?.state, 'failed');
    assert.equal(failed.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs?.endUs, 3 * US,
      '一次证据不足的手动复核保留此前可用的自动范围');
    assert.equal(new Set(reviewIds).size, 2);
    assert.equal(localCalls.analyze, 1);
  }
  for (const valid of [true, false]) {
    const scene = valid ? '首轮保尾' : '首轮片尾帧引用不合法';
    const batchId = fixture.createBatch(scene);
    await fixture.addVideo(batchId, valid ? 'P107_首轮保尾.mp4' : 'P108_片尾证据无效.mp4', valid ? '0x71933B' : '0x326981');
    const firstRoundCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
    const firstRoundModel: VideoContentModel = { ...model, async analyze(input) {
      firstRoundCalls.analyze++;
      assert.equal(input.dynamicGrid, true);
      return analyzeVideoWithVision({ ...input, videoJobId: input.assetId, providerId: model.id }, {
        complete: async <T>(request: Parameters<typeof import('../lib/script-providers/index.ts').completeJson>[0]) => {
          assert.equal(request.images?.length, 2);
          const tailIds = [...request.userPrompt.matchAll(/(F1\d{5})=/gu)].map(match => match[1]);
          assert.ok(tailIds.length >= 10);
          const cited = [tailIds[0], valid ? tailIds.at(-1) : 'F6'];
          return {
            summary: '静止的产品展示持续至末尾', folders: [], speech: { onCamera: 'no', reason: '没有人物' },
            effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '第一帧是正式构图' },
              end: { frame: 6, certainty: 'clear', reason: '末帧仍在展示' } },
            finalSecond: { summary: '末秒保持展示', observations: [
              { startSec: 2, endSec: 3, state: 'formal', motion: '构图稳定', evidenceFrames: cited },
            ], boundary: { timeSec: 3, uncertaintySec: [3, 3], decision: 'keep_edge', reason: '末帧仍在展示',
              beforeEvidence: '全段构图稳定', afterEvidence: '视频流结束', evidenceFrames: cited } },
          } as T;
        },
      });
    } };
    const firstRoundBase = fakeStages(firstRoundCalls);
    const firstRoundStages: LunaBoundaryStages = { ...firstRoundBase, async reviewEndpoint(input) {
      const fact = await firstRoundBase.reviewEndpoint(input);
      if (input.edge !== 'tail' || !input.reviewRequestId || !fact.evidence) return fact;
      const endpointUs = 2_700_000;
      return { ...fact, evidence: { ...fact.evidence, endpointUs, uncertaintyUs: { startUs: endpointUs, endUs: endpointUs } } };
    } };
    const analyze = (reviewBoundaryOnly = false, bindingId?: string) => organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision, dynamicGrid: true, reviewBoundaryOnly,
      bindingIds: bindingId ? [bindingId] : undefined, lunaBoundary: { stages: firstRoundStages },
    }, firstRoundModel);
    const result = await analyze();
    const facts = result.items[0].analysis?.boundary?.automaticFacts;
    assert.equal(firstRoundCalls.analyze, 1, JSON.stringify(result.run?.errors));
    assert.equal(firstRoundCalls.tail, valid ? 0 : 1);
    assert.ok(facts, JSON.stringify(result.run?.errors));
    assert.deepEqual(readAutomaticVideoBoundaryFacts({ automaticFacts: facts }).issues, []);
    if (valid) {
      assert.equal(facts.endReview.method, INLINE_FORMAL_TAIL_METHOD);
      assert.equal(facts.endReview.keepFormalTail, true);
      assert.equal(facts.endReview.reference?.cacheKey, facts.coarseLocation.reference?.cacheKey);
      assert.equal(facts.edges.end.offsetUs, 0);
      assert.equal(facts.finalRangeUs?.endUs, 3 * US);
      const stored = readFormulaMaterialNotes(db, 'p', batchId).items[0].analysis?.boundary?.automaticFacts;
      assert.equal(stored?.finalRangeUs?.endUs, 3 * US);
      const changed = structuredClone(facts);
      changed.endReview.reference!.cacheKey = 'another-analysis';
      assert.match(readAutomaticVideoBoundaryFacts({ automaticFacts: changed }).issues.join(' '), /keepFormalTail/);
      const cached = await analyze();
      assert.equal(cached.run?.progress.boundary.final.reused, 1, '同一份首轮保尾结论可直接复用');
      const manual = await analyze(true, result.items[0].bindingId);
      assert.equal(manual.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs?.endUs, 1_700_000);
      assert.equal(firstRoundCalls.tail, 1, '手动复核重新请求出点');
      assert.equal(firstRoundCalls.analyze, 1, '手动复核复用首轮画面观察');
      const afterReview = await analyze();
      assert.equal(afterReview.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs?.endUs, 1_700_000,
        '后续分析继续使用更晚的独立复核结论');
      assert.equal(firstRoundCalls.tail, 1);
    } else {
      assert.notEqual(facts.endReview.method, INLINE_FORMAL_TAIL_METHOD);
      assert.notEqual(facts.endReview.keepFormalTail, true);
    }
  }
  {
    // 明确内部废片（continuous === false）且首尾均 uncertain 时，必须直接进入 needs_manual，
    // 绝不能丢弃 no_usable 判定并回退到全量 Luna 复核（默认分图与宫格模式均适用）。
    const gapBatch = fixture.createBatch('中间有废片不回退');
    await fixture.addVideo(gapBatch, 'G99_内部废片.mp4', 'gray');
    const gapCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
    const gapModel: VideoContentModel = { ...model, async analyze() {
      gapCalls.analyze += 1;
      return {
        ...visualObservation(),
        combinedBoundary: {
          method: COMBINED_VISUAL_BOUNDARY_METHOD,
          continuous: false,
          start: { timeUs: null, certainty: 'uncertain', reason: '开头不确定' },
          end: { timeUs: null, certainty: 'uncertain', reason: '结尾不确定' },
          note: '中间有明显遮挡废片',
        },
      };
    } };
    const gapNotes = await organizeFormulaMaterialNotes(db, 'p', gapBatch, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', gapBatch).revision,
      lunaBoundary: { stages: fakeStages(gapCalls) },
    }, gapModel);
    const gapFacts = gapNotes.items[0].analysis?.boundary?.automaticFacts;
    assert.equal(gapFacts?.status, 'needs_manual');
    assert.equal(gapFacts?.coarseLocation.rangeStatus, 'no_usable');
    assert.deepEqual(gapCalls, { analyze: 1, prepare: 0, coarse: 0, head: 0, tail: 0 },
      '明确内部废片不得丢弃 no_usable 或回退到全量 Luna 复核');
  }
  const reviewsEntered = new Set<LunaEndpointStageInput['edge']>();
  const firstReviewEntered = Promise.withResolvers<void>();
  const bothReviewsEntered = Promise.withResolvers<void>();
  const releaseReviews = Promise.withResolvers<void>();
  let notes = readFormulaMaterialNotes(db, 'p', fixture.batchId);
  const firstRun = organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
    expectedRevision: notes.revision,
    lunaBoundary: {
      stages: {
        ...stages,
        async reviewEndpoint(input) {
          reviewsEntered.add(input.edge);
          firstReviewEntered.resolve();
          if (reviewsEntered.size === 2) bothReviewsEntered.resolve();
          await releaseReviews.promise;
          return stages.reviewEndpoint(input);
        },
      },
    },
  }, model);
  await firstReviewEntered.promise;
  let reviewTimer: ReturnType<typeof setTimeout> | undefined;
  const overlapped = await Promise.race([
    bothReviewsEntered.promise.then(() => true),
    new Promise<boolean>(resolve => { reviewTimer = setTimeout(() => resolve(false), 1_000); }),
  ]);
  clearTimeout(reviewTimer);
  releaseReviews.resolve();
  notes = await firstRun;

  assert.equal(overlapped, true, 'the head and tail are both in flight before either answer returns');
  assert.equal(notes.run?.state, 'completed');
  assert.equal(calls.analyze, 1, 'identity observation still runs in the same explicit analysis');
  assert.equal(calls.coarse, 1, 'one full-frame coarse pass');
  assert.equal(calls.head, 1);
  assert.equal(calls.tail, 1);
  assert.equal(calls.prepare, 1, 'all Luna stages share one prepared video');
  const item = notes.items[0];
  assert.deepEqual([item.analysis?.usableInUs, item.analysis?.usableOutUs], [1 * US, 2 * US]);
  assert.equal(item.analysis?.boundary?.automaticFacts?.method, 'luna-boundary-facts/1');
  assert.equal(item.analysis?.boundary?.automaticFacts?.route, 'non_speech_visual_inset');
  assert.equal(item.analysis?.boundary?.automaticFacts?.cacheIdentity.provider.model, 'GPT-5-6-Luna-Standard');
  assert.deepEqual(item.analysis?.boundary?.automaticFacts?.reviewedRangeUs, { startUs: 0, endUs: 3 * US });
  assert.deepEqual(item.analysis?.boundary?.automaticFacts?.finalRangeUs, { startUs: 1 * US, endUs: 2 * US });
  assert.deepEqual(item.analysis?.boundary?.automaticFacts?.renderRangeUs, { startUs: 1 * US, endUs: 2 * US });
  assert.equal(item.needsModel, false, 'complete Luna facts remove the model requirement on refresh');
  const { formulaMaterialAnalysisGap } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  assert.equal(formulaMaterialAnalysisGap(db, 'p', fixture.batchId, ['G1']).missingSources, 0,
    'generation gap reads the binding-scoped Luna facts');
  assert.deepEqual(notes.run?.progress.boundary, {
    coarse: { total: 1, done: 1, failed: 0, reused: 0 },
    startReview: { total: 1, done: 1, failed: 0, reused: 0 },
    endReview: { total: 1, done: 1, failed: 0, reused: 0 },
    final: { total: 1, done: 1, failed: 0, reused: 0 },
  });
  const readOnlyCalls = { ...calls };
  const readOnlyRevision = notes.revision;
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  readFormulaMaterialNotes(db, 'p', fixture.batchId);
  readFormulaMaterialNotes(db, 'p', fixture.batchId);
  readFormulaMaterialView(db, 'p', fixture.batchId);
  assert.deepEqual(calls, readOnlyCalls, 'opening/refreshing material pages never starts Luna work');
  assert.equal(readFormulaMaterialNotes(db, 'p', fixture.batchId).revision, readOnlyRevision,
    'read-only projection does not write material state');

  const beforeReuse = { ...calls };
  notes = await organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
    expectedRevision: notes.revision,
    lunaBoundary: { stages },
  }, model);
  assert.deepEqual(calls, beforeReuse, 'successful stages and final facts are reused without model calls');
  assert.deepEqual([notes.items[0].analysis?.usableInUs, notes.items[0].analysis?.usableOutUs], [1 * US, 2 * US]);
  assert.deepEqual(notes.run?.progress.boundary, {
    coarse: { total: 1, done: 1, failed: 0, reused: 1 },
    startReview: { total: 1, done: 1, failed: 0, reused: 1 },
    endReview: { total: 1, done: 1, failed: 0, reused: 1 },
    final: { total: 1, done: 1, failed: 0, reused: 1 },
  });

  let mutationSequence = 0;
  const mutateLatestDecision = (bindingId: string, mutate: (facts: Record<string, unknown>) => void) => {
    const row = db.prepare(`SELECT collectionId,contentFingerprint,inputFingerprint,decisionKey,factsJson,analysisId
      FROM live_mixcut_formula_luna_binding_decisions
      WHERE bindingId=? ORDER BY revision DESC LIMIT 1`).get(bindingId) as {
        collectionId: string; contentFingerprint: string; inputFingerprint: string; decisionKey: string;
        factsJson: string; analysisId: string | null;
      };
    const facts = JSON.parse(row.factsJson) as Record<string, unknown>;
    mutate(facts);
    saveFormulaLunaBindingDecision(db, {
      projectId: 'p', batchId: fixture.batchId, collectionId: row.collectionId, bindingId,
      contentFingerprint: row.contentFingerprint, inputFingerprint: row.inputFingerprint,
      decisionKey: `mutant-${++mutationSequence}`,
      facts: facts as unknown as import('../lib/media-core/effective-boundary-policy.ts').VideoAutomaticBoundaryFacts,
      analysisId: row.analysisId, assertActive: () => {}, assertCurrent: () => {},
    });
    notes = readFormulaMaterialNotes(db, 'p', fixture.batchId);
  };
  const methodUpgrades: Array<[string, (methods: Record<string, unknown>) => void]> = [
    ['prompt', methods => { methods.prompt = 'luna-edge-prompt/0'; }],
    ['sampling', methods => { methods.sampling = 'luna-boundary-sampling/0'; }],
    ['parser', methods => { methods.parser = 'luna-boundary-parser/0'; }],
  ];
  for (const [label, mutateMethod] of methodUpgrades) {
    mutateLatestDecision(fixture.binding.id, facts => {
      mutateMethod((facts.cacheIdentity as { methods: Record<string, unknown> }).methods);
    });
    notes = await organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
      expectedRevision: notes.revision,
      lunaBoundary: { stages },
    }, model);
    assert.equal(notes.run?.progress.boundary.final.reused, 0,
      `${label} method upgrade must invalidate a complete binding decision`);
  }
  mutateLatestDecision(fixture.binding.id, facts => {
    (facts.cacheIdentity as { provider: { model: string } }).provider.model = 'GPT-5-6-Luna-Changed';
  });
  notes = await organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
    expectedRevision: notes.revision,
    lunaBoundary: { stages },
  }, model);
  assert.equal(notes.run?.progress.boundary.final.reused, 0,
    'model configuration upgrade must invalidate a complete binding decision');
  for (const staleMethod of [
    'formula-luna-binding-final/1',
    'formula-luna-binding-final/2',
    'formula-luna-binding-final/3',
    'formula-luna-binding-final/4',
    'formula-luna-binding-final/5',
    'formula-luna-binding-final/6',
    'formula-luna-binding-final/0',
  ]) {
    mutateLatestDecision(fixture.binding.id, facts => {
      (facts.cacheIdentity as { method: string }).method = staleMethod;
    });
    const staleItem = notes.items.find(candidate => candidate.bindingId === fixture.binding.id)!;
    assert.equal(staleItem.analysis?.boundary?.status, 'incomplete',
      `${staleMethod} must project as an incomplete boundary, not current semantics`);
    assert.deepEqual([staleItem.analysis?.usableInUs, staleItem.analysis?.usableOutUs], [0, 0],
      `${staleMethod} must not remain usable in material analysis`);
    assert.equal(staleItem.automaticBoundary?.automaticFacts?.cacheIdentity.method, staleMethod,
      'the historical Luna fact remains available for audit');
    assert.match(staleItem.analysis?.boundary?.corrections.join('\n') ?? '', /最终方法|重新分析/);
    const staleViewItem = readFormulaMaterialView(db, 'p', fixture.batchId).items
      .find(candidate => candidate.assetId === fixture.assetId)!;
    assert.equal(staleViewItem.usableInUs, null, `${staleMethod} must not fill a usable range in the material view`);
    assert.equal(staleViewItem.usableOutUs, null);
    assert.match(staleViewItem.analysis?.boundary?.corrections.join('\n') ?? '', /最终方法|重新分析/);
    assert.equal(formulaMaterialAnalysisGap(db, 'p', fixture.batchId, ['G1']).missingSources, 1,
      `${staleMethod} must remain a generation gap`);
    notes = await organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
      expectedRevision: notes.revision,
      lunaBoundary: { stages },
    }, model);
    assert.equal(notes.run?.progress.boundary.final.reused, 0,
      `${staleMethod} must invalidate a complete binding decision`);
  }
  mutateLatestDecision(fixture.binding.id, facts => {
    facts.status = 'needs_manual';
    facts.renderRangeUs = null;
    facts.pendingReasons = ['fixture needs manual'];
    (facts.cacheIdentity as { methods: Record<string, unknown> }).methods.parser = 'stale-parser/0';
  });
  notes = await organizeFormulaMaterialNotes(db, 'p', fixture.batchId, {
    expectedRevision: notes.revision,
    lunaBoundary: { stages },
  }, model);
  assert.equal(notes.run?.progress.boundary.final.reused, 0,
    'method upgrades also invalidate a needs-manual decision');

  const provisionalBatch = fixture.createBatch('Luna 临时粗定位缓存');
  const provisionalAsset = await fixture.addVideo(provisionalBatch, 'G16_临时粗定位.mp4', 'sienna');
  const provisionalCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const provisionalStages = fakeStages(provisionalCalls, {
    coarseStatus: 'uncertain',
    coarseRangeUs: { startUs: 0, endUs: 3 * US },
  });
  let provisionalNotes = readFormulaMaterialNotes(db, 'p', provisionalBatch);
  provisionalNotes = await organizeFormulaMaterialNotes(db, 'p', provisionalBatch, {
    expectedRevision: provisionalNotes.revision,
    bindingIds: [provisionalAsset.binding.id],
    lunaBoundary: { stages: provisionalStages },
  }, model);
  const provisionalFacts = provisionalNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(provisionalNotes.run?.state, 'completed',
    'a provisional coarse result must remain reviewable rather than becoming a run failure');
  assert.equal(provisionalFacts?.status, 'complete');
  assert.equal(provisionalFacts?.coarseLocation.status, 'pending');
  assert.equal(provisionalFacts?.coarseLocation.rangeStatus, 'uncertain');
  assert.deepEqual(provisionalFacts?.coarseLocation.rangeUs, { startUs: 0, endUs: 3 * US });
  assert.deepEqual([provisionalCalls.coarse, provisionalCalls.head, provisionalCalls.tail], [1, 1, 1]);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_stage_cache
    WHERE contentFingerprint=? AND stage='coarse'`)
    .get(provisionalAsset.binding.contentFingerprint) as { count: number }).count, 1,
  'the provisional coarse fact must be persisted in the content stage cache');

  db.prepare(`DELETE FROM live_mixcut_formula_luna_binding_decisions
    WHERE bindingId=?`).run(provisionalAsset.binding.id);
  provisionalNotes = readFormulaMaterialNotes(db, 'p', provisionalBatch);
  provisionalNotes = await organizeFormulaMaterialNotes(db, 'p', provisionalBatch, {
    expectedRevision: provisionalNotes.revision,
    bindingIds: [provisionalAsset.binding.id],
    lunaBoundary: { stages: provisionalStages },
  }, model);
  assert.deepEqual([provisionalCalls.coarse, provisionalCalls.head, provisionalCalls.tail], [1, 1, 1],
    'a persisted provisional coarse fact and its endpoint facts must be reused without provider calls');
  assert.equal(provisionalNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'complete');

  const uncertainEndpointBatch = fixture.createBatch('Luna 不确定端点缓存');
  const uncertainEndpointAsset = await fixture.addVideo(
    uncertainEndpointBatch, 'G17_尾部不确定.mp4', 'olive',
  );
  const uncertainEndpointCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const uncertainEndpointStages = fakeStages(uncertainEndpointCalls, { tailStatus: 'uncertain' });
  let uncertainEndpointNotes = readFormulaMaterialNotes(db, 'p', uncertainEndpointBatch);
  uncertainEndpointNotes = await organizeFormulaMaterialNotes(db, 'p', uncertainEndpointBatch, {
    expectedRevision: uncertainEndpointNotes.revision,
    bindingIds: [uncertainEndpointAsset.binding.id],
    lunaBoundary: { stages: uncertainEndpointStages },
  }, model);
  const uncertainFacts = uncertainEndpointNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(uncertainFacts?.status, 'needs_evidence');
  assert.equal(uncertainFacts?.endReview.status, 'uncertain');
  assert.equal(uncertainFacts?.finalRangeUs, null);
  const uncertainStageRow = db.prepare(`SELECT identityJson,factJson,cacheKey
    FROM live_mixcut_formula_luna_stage_cache
    WHERE contentFingerprint=? AND stage='end_review'
    ORDER BY createdAt DESC, rowid DESC LIMIT 1`)
    .get(uncertainEndpointAsset.binding.contentFingerprint) as {
      identityJson: string; factJson: string; cacheKey: string;
    } | undefined;
  assert(uncertainStageRow, 'uncertain endpoint evidence must be persisted rather than leaving a dangling reference');
  const persistedUncertainFact = JSON.parse(uncertainStageRow.factJson) as LunaEndpointStageFact;
  assert.equal(persistedUncertainFact.status, 'uncertain');
  assert.deepEqual(
    (persistedUncertainFact.response?.raw as { observations: Array<{ motion: string }> }).observations[0].motion,
    '保留原始尾部观察',
    'the raw uncertain observations remain available for later audit or retry',
  );
  assert.equal(uncertainFacts?.endReview.reference?.cacheKey, uncertainStageRow.cacheKey);
  const loadedUncertain = loadFormulaLunaStageCache(
    db, 'p', JSON.parse(uncertainStageRow.identityJson) as LunaStageCacheIdentity,
  );
  assert.equal(loadedUncertain?.stage, 'end_review');
  assert.equal(loadedUncertain?.status, 'uncertain');
  assert.equal(loadedUncertain?.response?.raw instanceof Object, true);
  uncertainEndpointNotes = await organizeFormulaMaterialNotes(db, 'p', uncertainEndpointBatch, {
    expectedRevision: uncertainEndpointNotes.revision,
    bindingIds: [uncertainEndpointAsset.binding.id],
    lunaBoundary: { stages: uncertainEndpointStages },
  }, model);
  assert.equal(uncertainEndpointCalls.tail, 1,
    'the persisted uncertain endpoint stage must be reusable by a later retry');
  assert.equal(uncertainEndpointNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'needs_evidence');

  // Same content, same asset, two bindings with different prompt inputs must
  // retain distinct binding-level decisions rather than last-write-wins.
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const aliasBatch = fixture.createBatch('Luna 绑定隔离');
  const aliasA = fixture.bind(aliasBatch, '素材/VO1_口播_“计划甲”.mp4');
  const aliasB = fixture.bind(aliasBatch, '素材/P8_展示.mp4');
  await saveFormulaMaterialDetails(db, 'p', aliasBatch, {
    assetId: fixture.assetId,
    voiceOver: { expectedRevision: 0, value: false },
  });
  let aliasNotes = readFormulaMaterialNotes(db, 'p', aliasBatch);
  aliasNotes = await organizeFormulaMaterialNotes(db, 'p', aliasBatch, {
    expectedRevision: aliasNotes.revision,
    bindingIds: [aliasA.id],
    lunaBoundary: { stages },
  }, model);
  aliasNotes = await organizeFormulaMaterialNotes(db, 'p', aliasBatch, {
    expectedRevision: aliasNotes.revision,
    bindingIds: [aliasB.id],
    lunaBoundary: { stages },
  }, model);
  const aliasItemA = aliasNotes.items.find(item => item.bindingId === aliasA.id)!;
  const aliasItemB = aliasNotes.items.find(item => item.bindingId === aliasB.id)!;
  assert.equal(aliasItemA.plannedLine, '计划甲');
  assert.equal(aliasItemB.plannedLine, null);
  assert.equal(aliasItemA.analysis?.boundary?.automaticFacts?.bindingInputs.plannedLine, '计划甲');
  assert.equal(aliasItemB.analysis?.boundary?.automaticFacts?.bindingInputs.plannedLine, null);
  assert.deepEqual([aliasItemA.analysis?.usableInUs, aliasItemA.analysis?.usableOutUs], [1 * US, 2 * US]);
  assert.deepEqual([aliasItemB.analysis?.usableInUs, aliasItemB.analysis?.usableOutUs], [1 * US, 2 * US]);
  const changedProviderCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  aliasNotes = await organizeFormulaMaterialNotes(db, 'p', aliasBatch, {
    expectedRevision: aliasNotes.revision,
    bindingIds: [aliasA.id],
    lunaBoundary: {
      stages: fakeStages(changedProviderCalls, { providerModel: 'GPT-5-6-Luna-Changed' }),
    },
  }, model);
  assert.deepEqual([
    changedProviderCalls.coarse, changedProviderCalls.head, changedProviderCalls.tail,
  ], [1, 1, 1], 'an actual provider/model change invalidates the content-scoped stages');
  assert.equal(
    aliasNotes.items.find(item => item.bindingId === aliasA.id)
      ?.analysis?.boundary?.automaticFacts?.cacheIdentity.provider.model,
    'GPT-5-6-Luna-Changed',
  );

  // One endpoint reports failure before the other succeeds. A retry needs only the failed endpoint.
  for (const { edge, throws, name, color } of [
    { edge: 'tail', throws: false, name: 'G7_出点失败.mp4', color: 'navy' },
    { edge: 'head', throws: false, name: 'G15_入点失败.mp4', color: 'plum' },
    { edge: 'head', throws: true, name: 'G16_端点抛错.mp4', color: 'salmon' },
  ] as const) {
    const retryBatch = fixture.createBatch(name);
    const retryAsset = await fixture.addVideo(retryBatch, name, color);
    const retryCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
    const retryBase = fakeStages(retryCalls, { endpointFailure: throws ? undefined : edge });
    const failedReview = edge === 'head' ? 'startReview' : 'endReview';
    const goodReview = edge === 'head' ? 'endReview' : 'startReview';
    const returnedIdentities = new Map<LunaEndpointStageInput['edge'], LunaStageCacheIdentity>();
    const failedMessage = throws ? 'fixture 端点请求抛错' : 'fixture 端点复核暂时失败';
    let retryNotes = await organizeFormulaMaterialNotes(db, 'p', retryBatch, {
      expectedRevision: readFormulaMaterialNotes(db, 'p', retryBatch).revision,
      bindingIds: [retryAsset.binding.id],
      lunaBoundary: {
        stages: {
          ...retryBase,
          async reviewEndpoint(input) {
            if (input.edge === edge && throws) {
              retryCalls[input.edge] += 1;
              throw new Error(failedMessage);
            }
            if (input.edge !== edge) {
              await waitFor(() => Boolean(readFormulaMaterialNotes(db, 'p', retryBatch)
                .run?.progress.boundary[failedReview].failed), 'the failed endpoint should finish first');
            }
            const fact = await retryBase.reviewEndpoint(input);
            assert.ok(fact.cacheIdentity);
            returnedIdentities.set(input.edge, fact.cacheIdentity);
            return fact;
          },
        },
      },
    }, model);
    const retryFacts = retryNotes.items[0].analysis?.boundary?.automaticFacts;
    assert.equal(retryFacts?.status, 'needs_evidence');
    assert.equal(retryFacts[failedReview].message, failedMessage);
    assert.equal(retryFacts[failedReview].reference, null);
    const goodIdentity = returnedIdentities.get(edge === 'head' ? 'tail' : 'head');
    assert.ok(goodIdentity);
    assert.equal(retryFacts[goodReview].reference?.cacheKey, goodIdentity.key);
    assert.equal(loadFormulaLunaStageCache(db, 'p', goodIdentity)?.status, 'complete');
    assert.deepEqual(retryNotes.run?.progress.boundary, {
      coarse: { total: 1, done: 1, failed: 0, reused: 0 },
      [goodReview]: { total: 1, done: 1, failed: 0, reused: 0 },
      [failedReview]: { total: 1, done: 0, failed: 1, reused: 0 },
      final: { total: 1, done: 1, failed: 0, reused: 0 },
    });
    assert.equal(retryCalls.coarse, 1);
    const callsBeforeRetry = { ...retryCalls };
    retryNotes = await organizeFormulaMaterialNotes(db, 'p', retryBatch, {
      expectedRevision: retryNotes.revision,
      bindingIds: [retryAsset.binding.id],
      lunaBoundary: { stages: retryBase },
    }, model);
    assert.deepEqual(retryCalls, {
      ...callsBeforeRetry,
      prepare: callsBeforeRetry.prepare + 1,
      [edge]: callsBeforeRetry[edge] + 1,
    }, 'retry reuses coarse and the successful endpoint and calls only the missing endpoint');
    assert.equal(retryNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'complete');
    assert.deepEqual([retryNotes.items[0].analysis?.usableInUs, retryNotes.items[0].analysis?.usableOutUs],
      [1 * US, 2 * US]);
  }

  const timeoutBatch = fixture.createBatch('Luna 端点超时');
  await fixture.addVideo(timeoutBatch, 'G37_端点超时.mp4', 'cyan');
  const timeoutCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const timeoutBase = fakeStages(timeoutCalls);
  const releaseTimedOutHead = Promise.withResolvers<void>();
  const lateHead = Promise.withResolvers<LunaEndpointStageFact>();
  let headTimedOut = false;
  const timeoutNotes = await organizeFormulaMaterialNotes(db, 'p', timeoutBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', timeoutBatch).revision,
    boundaryTimeoutMs: 2_000,
    lunaBoundary: {
      stages: {
        ...timeoutBase,
        async reviewEndpoint(input) {
          if (input.edge !== 'head') return timeoutBase.reviewEndpoint(input);
          input.signal!.addEventListener('abort', () => { headTimedOut = true; }, { once: true });
          await releaseTimedOutHead.promise;
          const fact = await timeoutBase.reviewEndpoint(input);
          lateHead.resolve(fact);
          return fact;
        },
      },
    },
  }, model);
  releaseTimedOutHead.resolve();
  assert.equal(headTimedOut, true);
  const lateHeadFact = await lateHead.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(lateHeadFact.cacheIdentity);
  assert.equal(loadFormulaLunaStageCache(db, 'p', lateHeadFact.cacheIdentity), null);
  const timeoutFacts = timeoutNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(timeoutFacts?.status, 'needs_evidence', 'the timed-out endpoint leaves a persisted partial decision');
  assert.match(timeoutFacts.startReview.message ?? '', /timeout|超时/i);
  assert.equal(timeoutFacts.endReview.status, 'complete');
  assert.ok(timeoutFacts.endReview.reference);
  const recoveredTimeout = await organizeFormulaMaterialNotes(db, 'p', timeoutBatch, {
    expectedRevision: timeoutNotes.revision,
    lunaBoundary: { stages: timeoutBase },
  }, model);
  assert.deepEqual([timeoutCalls.coarse, timeoutCalls.head, timeoutCalls.tail], [1, 2, 1]);
  assert.deepEqual(recoveredTimeout.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs,
    { startUs: 1 * US, endUs: 2 * US });

  // A provider 429 becomes a thrown stage failure so the existing shared gate
  // retries it and reduces concurrency; it must never persist as a failed fact.
  const limitedBatch = fixture.createBatch('Luna 429');
  await fixture.addVideo(limitedBatch, 'G8_限流.mp4', 'silver');
  const limitedCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  let limitedNotes = readFormulaMaterialNotes(db, 'p', limitedBatch);
  limitedNotes = await organizeFormulaMaterialNotes(db, 'p', limitedBatch, {
    expectedRevision: limitedNotes.revision,
    lunaBoundary: { stages: fakeStages(limitedCalls, { rateLimitCoarseAttempts: 1 }) },
    rateLimitDelaysMs: [1],
  }, model);
  assert.equal(limitedNotes.run?.state, 'completed');
  assert.deepEqual([limitedCalls.coarse, limitedCalls.head, limitedCalls.tail], [2, 1, 1]);
  assert.equal(limitedNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'complete');

  // Four endpoints share the run's work/call gates; no material bypasses them.
  const poolBatch = fixture.createBatch('Luna 并发池');
  const poolAssets = [];
  for (let index = 0; index < 5; index += 1) {
    poolAssets.push(await fixture.addVideo(poolBatch, `G${20 + index}_并发.mp4`,
      ['red', 'orange', 'green', 'blue', 'white'][index]));
  }
  const poolCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const poolBase = fakeStages(poolCalls);
  const fourCoarseEntered = Promise.withResolvers<void>();
  const fourEndpointsEntered = Promise.withResolvers<void>();
  const poolTimeout = setTimeout(() => {
    fourCoarseEntered.resolve();
    fourEndpointsEntered.resolve();
  }, 30_000);
  let activeCoarse = 0;
  let maxActiveCoarse = 0;
  let activeEndpoints = 0;
  let maxActiveEndpoints = 0;
  let peakConcurrentRequests = 0;
  const poolStages: LunaBoundaryStages = {
    ...poolBase,
    async locateCoarse(input) {
      activeCoarse += 1;
      maxActiveCoarse = Math.max(maxActiveCoarse, activeCoarse);
      peakConcurrentRequests = Math.max(peakConcurrentRequests, activeCoarse + activeEndpoints);
      if (activeCoarse === 4) fourCoarseEntered.resolve();
      try {
        await fourCoarseEntered.promise;
        return await poolBase.locateCoarse(input);
      }
      finally { activeCoarse -= 1; }
    },
    async reviewEndpoint(input) {
      activeEndpoints += 1;
      maxActiveEndpoints = Math.max(maxActiveEndpoints, activeEndpoints);
      peakConcurrentRequests = Math.max(peakConcurrentRequests, activeCoarse + activeEndpoints);
      if (activeEndpoints === 4) fourEndpointsEntered.resolve();
      try {
        await fourEndpointsEntered.promise;
        return await poolBase.reviewEndpoint(input);
      } finally { activeEndpoints -= 1; }
    },
  };
  let poolNotes = readFormulaMaterialNotes(db, 'p', poolBatch);
  poolNotes = await organizeFormulaMaterialNotes(db, 'p', poolBatch, {
    expectedRevision: poolNotes.revision,
    bindingIds: poolAssets.map(item => item.binding.id),
    lunaBoundary: { stages: poolStages },
    // 这个用例验"在线调用共享 4 个名额"的时序；自适应升速由并发用例覆盖。
    analysisConcurrency: { initial: 4, max: 4, recoveryMs: 600_000 },
  }, model);
  clearTimeout(poolTimeout);
  assert.equal(poolNotes.run?.state, 'completed');
  assert.equal(maxActiveCoarse, 4);
  assert.equal(maxActiveEndpoints, 4);
  assert.equal(peakConcurrentRequests, 4, 'coarse and endpoint requests share a four-call ceiling across materials');
  assert.equal(poolCalls.coarse, 5);
  assert.equal(poolCalls.head, 5);
  assert.equal(poolCalls.tail, 5);

  const limitedPoolBatch = fixture.createBatch('Luna 并发限流');
  const limitedPoolAssets = [];
  for (let index = 0; index < 3; index += 1) {
    limitedPoolAssets.push(await fixture.addVideo(limitedPoolBatch, `G${30 + index}_限流池.mp4`,
      ['pink', 'khaki', 'wheat'][index]));
  }
  const limitedPoolCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  let limitedPoolNotes = readFormulaMaterialNotes(db, 'p', limitedPoolBatch);
  limitedPoolNotes = await organizeFormulaMaterialNotes(db, 'p', limitedPoolBatch, {
    expectedRevision: limitedPoolNotes.revision,
    bindingIds: limitedPoolAssets.map(item => item.binding.id),
    lunaBoundary: {
      stages: fakeStages(limitedPoolCalls, { rateLimitCoarseAttempts: 1, delayMs: 30 }),
    },
    rateLimitDelaysMs: [1],
  }, model);
  assert.equal(limitedPoolNotes.run?.state, 'completed');
  assert.equal(limitedPoolCalls.coarse, 4, 'one 429 retry while all three materials complete');
  assert(limitedPoolNotes.items.every(item =>
    item.analysis?.boundary?.automaticFacts?.status === 'complete'));

  // Stop after the head was saved while the tail ignores abort.
  const cancelBatch = fixture.createBatch('Luna 取消');
  const heldAsset = await fixture.addVideo(cancelBatch, 'G9_HOLD_取消.mp4', 'maroon');
  const fastAsset = await fixture.addVideo(cancelBatch, 'G10_完成.mp4', 'teal');
  const cancelCalls: StageCalls = { analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 };
  const heldEntered = Promise.withResolvers<void>();
  const heldReleased = Promise.withResolvers<void>();
  const heldHeadIdentity = Promise.withResolvers<LunaStageCacheIdentity>();
  const lateTail = Promise.withResolvers<LunaEndpointStageFact>();
  const cancelBase = fakeStages(cancelCalls);
  const cancelStages: LunaBoundaryStages = {
    ...cancelBase,
    async reviewEndpoint(input) {
      if (!input.sourceName?.includes('HOLD')) return cancelBase.reviewEndpoint(input);
      if (input.edge === 'tail') {
        heldEntered.resolve();
        await heldReleased.promise;
      }
      const fact = await cancelBase.reviewEndpoint(input);
      assert.ok(fact.cacheIdentity);
      if (input.edge === 'head') heldHeadIdentity.resolve(fact.cacheIdentity);
      else lateTail.resolve(fact);
      return fact;
    },
  };
  let cancelNotes = readFormulaMaterialNotes(db, 'p', cancelBatch);
  const cancellingRun = organizeFormulaMaterialNotes(db, 'p', cancelBatch, {
    expectedRevision: cancelNotes.revision,
    bindingIds: [heldAsset.binding.id, fastAsset.binding.id],
    lunaBoundary: { stages: cancelStages },
  }, model);
  await heldEntered.promise;
  const headIdentity = await heldHeadIdentity.promise;
  await waitFor(() => Boolean(
    loadFormulaLunaStageCache(db, 'p', headIdentity)
    && readFormulaMaterialNotes(db, 'p', cancelBatch).items.find(item => item.bindingId === fastAsset.binding.id)
      ?.analysis?.boundary?.automaticFacts?.status === 'complete',
  ), 'the held material head and the other material must be readable before cancellation');
  const running = readFormulaMaterialNotes(db, 'p', cancelBatch).run;
  assert.equal(running?.state, 'running');
  const { cancelFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-notes.ts');
  cancelFormulaMaterialAnalysis(db, 'p', cancelBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', cancelBatch).revision,
    runId: running!.id,
  });
  cancelNotes = await cancellingRun;
  heldReleased.resolve();
  const lateTailFact = await lateTail.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelNotes.run?.state, 'cancelled');
  const { readFormulaLunaBindingDecision } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
  const collection = db.prepare('SELECT id FROM live_mixcut_formula_collections WHERE batchId=?')
    .get(cancelBatch) as { id: string };
  assert.equal(readFormulaLunaBindingDecision(db, collection.id, heldAsset.binding.id), null,
    'late held response cannot write a binding decision');
  assert.ok(lateTailFact.cacheIdentity);
  assert.equal(loadFormulaLunaStageCache(db, 'p', lateTailFact.cacheIdentity), null);
  assert.equal(loadFormulaLunaStageCache(db, 'p', headIdentity)?.status, 'complete',
    'the held material retains the head evidence saved before cancellation');
  const completedFast = readFormulaLunaBindingDecision(db, collection.id, fastAsset.binding.id);
  assert.equal(completedFast?.facts.status, 'complete', 'other completed material survives cancellation');

  // A manual range saved while coarse/review is in flight wins and prevents the
  // stale automatic result from creating a binding decision.
  const manualRaceBatch = fixture.createBatch('Luna 人工并发');
  const manualRaceAsset = await fixture.addVideo(manualRaceBatch, 'G11_人工并发.mp4', 'olive');
  let enteredManualRace!: () => void;
  let releaseManualRace!: () => void;
  const manualRaceEntered = new Promise<void>(resolve => { enteredManualRace = resolve; });
  const manualRaceReleased = new Promise<void>(resolve => { releaseManualRace = resolve; });
  const manualRaceBase = fakeStages({ analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 });
  const manualRaceStages: LunaBoundaryStages = {
    ...manualRaceBase,
    async locateCoarse(input) {
      if (input.sourceName?.includes('G11')) {
        enteredManualRace();
        await manualRaceReleased;
      }
      return manualRaceBase.locateCoarse(input);
    },
  };
  let manualRaceNotes = readFormulaMaterialNotes(db, 'p', manualRaceBatch);
  const manualRaceRun = organizeFormulaMaterialNotes(db, 'p', manualRaceBatch, {
    expectedRevision: manualRaceNotes.revision,
    lunaBoundary: { stages: manualRaceStages },
  }, model);
  await manualRaceEntered;
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  await saveFormulaAssetRanges(db, 'p', manualRaceBatch, {
    assetId: manualRaceAsset.assetId,
    contentFingerprint: manualRaceAsset.binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialNotes(db, 'p', manualRaceBatch).revision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ label: '人工范围', inUs: 500_000, outUs: 2_500_000 }],
  });
  releaseManualRace();
  manualRaceNotes = await manualRaceRun;
  const manualRaceCollection = db.prepare('SELECT id FROM live_mixcut_formula_collections WHERE batchId=?')
    .get(manualRaceBatch) as { id: string };
  assert.equal(readFormulaLunaBindingDecision(db, manualRaceCollection.id, manualRaceAsset.binding.id), null,
    'the in-flight automatic result cannot overwrite the manual revision');
  const savedManual = (await import('../lib/live-mixcut/formula/asset-ranges.ts'))
    .readFormulaAssetRanges(db, 'p', manualRaceBatch).items[0].saved;
  assert.deepEqual(savedManual?.ranges.map(range => [range.inUs, range.outUs]), [[500_000, 2_500_000]]);
  assert.equal(manualRaceNotes.items[0].needsModel, false, 'a valid manual range removes the Luna model requirement');

  // A manual voice correction during the visual pass invalidates the routed
  // result instead of committing binding inputs for the old identity.
  const voiceRaceBatch = fixture.createBatch('Luna 口播并发');
  const voiceRaceAsset = await fixture.addVideo(voiceRaceBatch, 'G12_口播并发.mp4', 'purple');
  let enteredVoiceRace!: () => void;
  let releaseVoiceRace!: () => void;
  const voiceRaceEntered = new Promise<void>(resolve => { enteredVoiceRace = resolve; });
  const voiceRaceReleased = new Promise<void>(resolve => { releaseVoiceRace = resolve; });
  const voiceRaceBase = fakeStages({ analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 });
  const voiceRaceStages: LunaBoundaryStages = {
    ...voiceRaceBase,
    async locateCoarse(input) {
      if (input.sourceName?.includes('G12')) {
        enteredVoiceRace();
        await voiceRaceReleased;
      }
      return voiceRaceBase.locateCoarse(input);
    },
  };
  let voiceRaceNotes = readFormulaMaterialNotes(db, 'p', voiceRaceBatch);
  const voiceRaceRun = organizeFormulaMaterialNotes(db, 'p', voiceRaceBatch, {
    expectedRevision: voiceRaceNotes.revision,
    lunaBoundary: { stages: voiceRaceStages },
  }, model);
  await voiceRaceEntered;
  await saveFormulaMaterialDetails(db, 'p', voiceRaceBatch, {
    assetId: voiceRaceAsset.assetId,
    voiceOver: { expectedRevision: 0, value: true },
  });
  releaseVoiceRace();
  voiceRaceNotes = await voiceRaceRun;
  const voiceRaceCollection = db.prepare('SELECT id FROM live_mixcut_formula_collections WHERE batchId=?')
    .get(voiceRaceBatch) as { id: string };
  assert.equal(readFormulaLunaBindingDecision(db, voiceRaceCollection.id, voiceRaceAsset.binding.id), null,
    'stale non-speech facts cannot be saved after a manual voice correction');
  assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_formula_luna_stage_cache WHERE contentFingerprint=?')
    .get(voiceRaceAsset.binding.contentFingerprint) as { count: number }).count, 0,
  'the stale voice result also cannot seed the content stage cache');
  assert.equal(voiceRaceNotes.items[0].voiceType, 'yes');
  assert.equal(voiceRaceNotes.items[0].voiceTypeSource, 'manual');

  // Classification and boundary commits fail independently in both directions.
  const classifyFailureBatch = fixture.createBatch('Luna 归类失败');
  // 使用已有画面观察的同一提示词，测试旧用途词表的补归类路径。
  fixture.bind(classifyFailureBatch, '素材/G1_展示.mp4');
  let classifyFailureNotes = readFormulaMaterialNotes(db, 'p', classifyFailureBatch);
  classifyFailureNotes = await organizeFormulaMaterialNotes(db, 'p', classifyFailureBatch, {
    expectedRevision: classifyFailureNotes.revision,
    lunaBoundary: { stages: fakeStages({ analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 }) },
  }, {
    ...model,
    async classify() { throw new Error('fixture 补归类失败'); },
  });
  assert(classifyFailureNotes.run?.errors.some(error => error.stage === 'classify'));
  assert.equal(classifyFailureNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'complete',
    'a classification failure does not erase a successful Luna boundary');

  const boundaryFailureBatch = fixture.createBatch('Luna 边界失败');
  await fixture.addVideo(boundaryFailureBatch, 'G14_边界失败.mp4', 'coral');
  let boundaryFailureNotes = readFormulaMaterialNotes(db, 'p', boundaryFailureBatch);
  boundaryFailureNotes = await organizeFormulaMaterialNotes(db, 'p', boundaryFailureBatch, {
    expectedRevision: boundaryFailureNotes.revision,
    lunaBoundary: {
      stages: fakeStages({ analyze: 0, prepare: 0, coarse: 0, head: 0, tail: 0 }, { coarseFailures: 1 }),
    },
  }, model);
  assert.equal(boundaryFailureNotes.items[0].analysis?.boundary?.automaticFacts?.status, 'needs_evidence');
  assert.equal(boundaryFailureNotes.items[0].classification?.status, 'empty',
    'a boundary failure keeps the completed folder classification');
  console.log('luna material orchestration: explicit analysis, stages, range and cache reuse passed');
} finally {
  closeDb();
  db.close();
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
