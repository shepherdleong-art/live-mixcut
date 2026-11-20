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
} from '../lib/media-core/luna-boundary/contracts.ts';
import { LUNA_MOTION_METHOD } from '../lib/media-core/luna-boundary/motion.ts';
import { prepareLunaVideo } from '../lib/media-core/luna-boundary/probe.ts';
import type {
  LunaBoundaryStages,
  LunaCoarseStageInput,
  LunaEndpointStageInput,
} from '../lib/media-core/luna-boundary/service.ts';
import { loadFormulaLunaStageCache } from '../lib/live-mixcut/formula/material-luna-boundary-store.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-workflow-regression-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
const db = new Database(path.join(root, 'workbench.db'));

type StageCalls = { prepare: number; coarse: number; head: number; tail: number };
type ReviewPlan = {
  endpointUs: number;
  status?: 'complete' | 'uncertain' | 'failed';
  delayMs?: number;
  ignoreAbort?: boolean;
};
type StagePlan = {
  coarse: { startUs: number; endUs: number };
  head: ReviewPlan;
  tail: ReviewPlan;
  mutateSourceOnCoarse?: boolean;
};

function providerSnapshot(model = 'GPT-5-6-Luna-Standard'): LunaProviderSnapshot {
  return {
    id: 'luna-workflow-fixture',
    name: 'Luna workflow fixture',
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

function stageIdentity(input: LunaCoarseStageInput | LunaEndpointStageInput,
  edge: 'head' | 'tail' | null, provider: LunaProviderSnapshot) {
  const interval = { startUs: 0, endUs: Math.min(3 * US, input.prepared.timing.durationUs) };
  const promptInputsSha256 = createHash('sha256').update(JSON.stringify({
    sourceName: input.sourceName?.trim() || null,
    logicalCode: input.logicalCode?.trim() || null,
  })).digest('hex');
  const asrEvidenceSha256 = input.asrEvidenceIdentityJson || input.speechReference
    ? createHash('sha256').update(JSON.stringify({
      speechReference: input.speechReference ?? null,
      asrEvidenceIdentityJson: input.asrEvidenceIdentityJson ?? null,
      asrCleaningMethod: input.asrCleaningMethod ?? null,
    })).digest('hex')
    : null;
  const key = createHash('sha256').update(JSON.stringify({
    contentFingerprint: input.contentFingerprint,
    sourceName: input.sourceName,
    logicalCode: input.logicalCode,
    edge,
    provider: [provider.id, provider.model, provider.executionScope],
    timing: input.prepared.timing,
    source: input.prepared.source,
  })).digest('hex');
  return {
    method: LUNA_STAGE_CACHE_METHOD as typeof LUNA_STAGE_CACHE_METHOD,
    stage: edge === 'head' ? 'start_review' as const : edge === 'tail' ? 'end_review' as const : 'coarse' as const,
    key,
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
      intervalsUs: edge ? [interval] : [interval],
      frameTimesUs: input.prepared.frames.map(frame => frame.timeUs),
      frameHashes: input.prepared.frames.map(frame => frame.frameId),
      candidateUs: 'candidateUs' in input ? input.candidateUs : null,
    },
  };
}

function waitIgnoringAbort(delayMs: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

function fixtureStages(calls: StageCalls, plans: Map<string, StagePlan>,
  provider = providerSnapshot()): LunaBoundaryStages {
  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    async prepareVideo(input) {
      calls.prepare += 1;
      return prepareLunaVideo({ filePath: input.filePath, signal: input.signal });
    },
    async locateCoarse(input): Promise<LunaCoarseStageFact> {
      const identity = stageIdentity(input, null, provider);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached?.stage === 'coarse') return cached;
      calls.coarse += 1;
      const sourceName = input.sourceName ?? '';
      const plan = plans.get(sourceName) ?? plans.get('*');
      if (!plan) throw new Error(`missing fixture stage plan for ${input.sourceName}`);
      if (plan.mutateSourceOnCoarse) {
        fs.appendFileSync(input.prepared.source.path, Buffer.from('source-mutated-after-prepare'));
      }
      return {
        stage: 'coarse',
        method: LUNA_COARSE_METHOD,
        status: 'complete',
        timing: input.prepared.timing,
        provider,
        evidence: {
          summary: '全片正式展示',
          cameraSegments: [],
          rangeUs: plan.coarse,
          rangeStatus: 'confident',
          inBoundary: { uncertaintyUs: { startUs: 0, endUs: 0 }, reason: '首帧', evidenceFrames: [] },
          outBoundary: { uncertaintyUs: { startUs: 0, endUs: 0 }, reason: '末帧', evidenceFrames: [] },
          limitations: [],
        },
        request: null,
        response: {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: 'coarse',
          },
          raw: { fixture: 'coarse' },
        },
        warnings: [],
        corrections: [],
        failure: null,
        cacheIdentity: identity,
      };
    },
    async reviewEndpoint(input): Promise<LunaEndpointStageFact> {
      const identity = stageIdentity(input, input.edge, provider);
      const cached = loadFormulaLunaStageCache(db, 'p', identity);
      if (cached && cached.stage !== 'coarse') return cached;
      if (input.edge === 'head') calls.head += 1;
      else calls.tail += 1;
      const sourceName = input.sourceName ?? '';
      const plan = plans.get(sourceName) ?? plans.get('*');
      if (!plan) throw new Error(`missing fixture stage plan for ${input.sourceName}`);
      const edgePlan = input.edge === 'head' ? plan.head : plan.tail;
      if (edgePlan.delayMs) await waitIgnoringAbort(edgePlan.delayMs);
      const durationUs = input.prepared.timing.durationUs;
      const endpointUs = Math.max(0, Math.min(durationUs, edgePlan.endpointUs));
      const windowUs = {
        startUs: Math.max(0, Math.min(endpointUs - 1_500_000, durationUs - 3_000_000)),
        endUs: Math.min(durationUs, Math.max(endpointUs + 1_500_000, 3_000_000)),
      };
      const status = edgePlan.status ?? 'complete';
      return {
        stage: input.edge === 'head' ? 'head_review' : 'end_review',
        edge: input.edge,
        method: LUNA_ENDPOINT_METHOD,
        status,
        timing: input.prepared.timing,
        provider,
        candidateUs: input.candidateUs,
        inspectedIntervalsUs: [windowUs],
        windowUs,
        evidence: {
          summary: '端点复核',
          observations: [],
          decision: status === 'complete' ? (input.edge === 'head' ? 'keep_edge' : 'trim') : 'uncertain',
          endpointUs: status === 'complete' ? endpointUs : null,
          uncertaintyUs: { startUs: endpointUs, endUs: endpointUs },
          confidence: status === 'complete' ? 0.9 : 0.3,
          reason: '正式画面端点',
          beforeEvidence: '',
          afterEvidence: '',
          evidenceFrames: [],
          riskOfDiscardingFormal: '',
          limitations: [],
        },
        motion: [],
        request: null,
        response: status === 'failed' ? null : {
          metadata: {
            requestedModel: provider.model, responseModel: provider.model,
            httpStatus: 200, requestId: input.edge,
          },
          raw: { fixture: input.edge },
        },
        warnings: [],
        corrections: [],
        failure: status === 'failed'
          ? { code: 'invalid_response', message: 'fixture endpoint failed' }
          : null,
        cacheIdentity: identity,
      };
    },
  };
}

const baseModel = {
  id: 'workflow-vision-fixture',
  name: 'Workflow vision fixture',
  model: 'workflow-vision/1',
  async analyze(input: { assetId: string }) {
    return {
      method: 'video-boundary-analysis/1',
      durationUs: 1,
      summary: `素材 ${input.assetId}`,
      sellingPoints: [],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [],
      usableRanges: [],
      scenes: [{ startUs: 0, endUs: 1, description: '产品展示', labels: [], qualityScore: 1 }],
      folders: [],
      foldersMethod: 'material-folders/1',
      speechObservation: { onCamera: 'no' as const, reason: '画面展示' },
    };
  },
  async classify() {
    return { folders: [], reason: 'fixture' };
  },
};

async function setup() {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','Luna workflow');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const speechIdentity = JSON.stringify(captureFormulaSpeechService().identity);

  async function batch(name: string) {
    return createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' });
  }
  async function video(batchId: string, name: string, args: string[]) {
    const file = path.join(root, name);
    await runFfmpeg([...args, '-y', file]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
    const binding = registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: name });
    return { assetId, binding, filePath: file };
  }
  async function voice(batchId: string, assetId: string, value: boolean) {
    await saveFormulaMaterialDetails(db, 'p', batchId, { assetId, voiceOver: { expectedRevision: 0, value } });
  }
  async function speech(
    binding: { id: string; assetId: string; contentFingerprint: string },
    mediaDurationUs: number,
    status: 'transcribed' | 'no_audio_stream' | 'no_speech',
    text = '',
    words: Array<{ text: string; startUs: number; endUs: number }> = [],
  ) {
    const identity = captureFormulaSpeechService().identity;
    const saved = saveFormulaSourceSpeechCache(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      serviceIdentityJson: speechIdentity,
      result: status === 'transcribed'
        ? {
          algorithmVersion: 'formula-source-speech/1',
          executionReady: false,
          assetId: binding.assetId,
          contentFingerprint: binding.contentFingerprint,
          sourceId: binding.assetId,
          mediaDurationUs,
          status,
          reviewStatus: 'pending',
          text,
          words,
          audioStreamIndex: 0,
          transcriptionIdentity: identity,
        }
        : {
          algorithmVersion: 'formula-source-speech/1',
          executionReady: false,
          assetId: binding.assetId,
          contentFingerprint: binding.contentFingerprint,
          sourceId: binding.assetId,
          mediaDurationUs,
          status,
        },
    });
    assert(saved);
    return saved;
  }
  return { batch, video, voice, speech };
}

try {
  const fixture = await setup();
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } =
    await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { captureFormulaGenerationMaterialSnapshot } =
    await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { formulaGenerationBoundaryGap } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
  const {
    saveFormulaMaterialAnalysis, formulaMaterialAnalysisGap,
  } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { resolveAutomaticVideoBoundary } = await import('../lib/media-core/effective-boundary-policy.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const workflowModel = {
    ...baseModel,
    async analyze(input: { assetId: string }) {
      return { ...(await baseModel.analyze(input)), method: VIDEO_BOUNDARY_ANALYSIS_METHOD };
    },
  };
  const unknownVoiceModel = {
    ...workflowModel,
    async analyze(input: { assetId: string }) {
      return {
        ...(await workflowModel.analyze(input)),
        speechObservation: { onCamera: 'unknown' as const, reason: '画面与声音都不能确认口播身份' },
      };
    },
  };
  const analyzeBinding = async (batchId: string, bindingId: string, stages: LunaBoundaryStages,
    extra: {
      boundaryTimeoutMs?: number;
      rateLimitDelaysMs?: number[];
      model?: typeof workflowModel | typeof unknownVoiceModel;
    } = {}) => {
    const notes = readFormulaMaterialNotes(db, 'p', batchId);
    return organizeFormulaMaterialNotes(db, 'p', batchId, {
      expectedRevision: notes.revision,
      bindingIds: [bindingId],
      lunaBoundary: { stages },
      ...(extra.boundaryTimeoutMs === undefined ? {} : { boundaryTimeoutMs: extra.boundaryTimeoutMs }),
      ...(extra.rateLimitDelaysMs === undefined ? {} : { rateLimitDelaysMs: extra.rateLimitDelaysMs }),
    }, extra.model ?? workflowModel);
  };

  // T01: explicit analysis -> persisted/read-back facts -> frozen generation range.
  const t01Batch = await fixture.batch('T01 visual inset');
  const t01 = await fixture.video(t01Batch, 'T01_silent_9s.mp4', [
    '-f', 'lavfi', '-i', 'color=green:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(t01Batch, t01.assetId, false);
  const t01Calls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const t01Plans = new Map<string, StagePlan>([[
    'T01_silent_9s.mp4',
    { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } },
  ]]);
  let t01Notes = readFormulaMaterialNotes(db, 'p', t01Batch);
  t01Notes = await organizeFormulaMaterialNotes(db, 'p', t01Batch, {
    expectedRevision: t01Notes.revision,
    lunaBoundary: { stages: fixtureStages(t01Calls, t01Plans) },
  }, workflowModel);
  assert.equal(t01Notes.run?.state, 'completed', JSON.stringify(t01Notes.run?.errors));
  assert.deepEqual([t01Calls.prepare, t01Calls.coarse, t01Calls.head, t01Calls.tail], [1, 1, 1, 1]);
  const t01Facts = t01Notes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(t01Facts?.method, 'luna-boundary-facts/1',
    JSON.stringify(t01Notes.items[0].analysis?.boundary));
  assert.equal(t01Facts?.status, 'complete');
  assert.deepEqual(t01Facts?.finalRangeUs, { startUs: 1 * US, endUs: 7 * US });
  assert.deepEqual([t01Notes.items[0].analysis?.usableInUs, t01Notes.items[0].analysis?.usableOutUs],
    [1 * US, 7 * US]);
  const t01View = readFormulaMaterialView(db, 'p', t01Batch).items[0];
  assert.deepEqual([t01View.usableInUs, t01View.usableOutUs], [1 * US, 7 * US]);
  const t01Snapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', t01Batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.deepEqual(t01Snapshot.boundaries?.byBinding[t01.binding.id]?.renderRangeUs,
    { startUs: 1 * US, endUs: 7 * US });

  const readRevision = readFormulaMaterialNotes(db, 'p', t01Batch).revision;
  const beforeRepeat = { ...t01Calls };
  t01Notes = await organizeFormulaMaterialNotes(db, 'p', t01Batch, {
    expectedRevision: t01Notes.revision,
    lunaBoundary: { stages: fixtureStages(t01Calls, t01Plans) },
  }, workflowModel);
  assert.deepEqual(t01Calls, beforeRepeat, 'repeat analysis reuses complete facts without stage calls');
  assert.deepEqual([t01Notes.items[0].analysis?.usableInUs, t01Notes.items[0].analysis?.usableOutUs],
    [1 * US, 7 * US]);
  assert.equal(readFormulaMaterialNotes(db, 'p', t01Batch).revision, readRevision,
    'readback and cached retry do not re-inset or advance the collection');

  // T12: the frozen range reaches the scheduling seam unchanged; later edits
  // create a new snapshot and never reinterpret the old one.
  const t01Request = ({ input: { materialSnapshot: t01Snapshot } }) as unknown as
    import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const t01Selection = ({
    slots: [{ slotId: 't01', logicalCode: t01.binding.logicalCode, assetId: t01.assetId }],
  }) as unknown as import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const t01Materials = buildFormulaSchedulingMaterials(db, 'p', t01Request, t01Selection, new Map());
  const t01File = t01Materials.find(item => item.logicalCode === t01.binding.logicalCode)!.files[0]!;
  assert.deepEqual(t01File.hardRange, { inUs: 1 * US, outUs: 7 * US });
  assert.deepEqual([t01File.usableInUs, t01File.usableOutUs], [1 * US, 7 * US]);
  const t01Plan = assignFormulaVoice({
    script: {
      scriptNumber: '1', copyIndex: 1,
      lines: ['展示三秒。'], codes: [t01.binding.logicalCode!],
    },
    materials: t01Materials,
    judgment: null,
    voiceMode: 'narration',
  });
  const t01Timeline = arrangeFormulaTime({
    plan: t01Plan,
    materials: t01Materials,
    judgment: null,
    scriptNumber: '1',
    copyIndex: 1,
    narrations: [{ lineIndex: 0, text: '展示三秒。', durationUs: 3 * US, words: [] }],
  });
  const t01Clips = t01Timeline.clips.filter(clip => clip.assetId === t01.assetId);
  assert(t01Clips.length > 0);
  for (const clip of t01Clips) {
    assert(clip.sourceInUs >= 1 * US && clip.sourceOutUs <= 7 * US, JSON.stringify(clip));
  }

  const { readFormulaAssetRanges, saveFormulaAssetRanges } =
    await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const t01Ranges = readFormulaAssetRanges(db, 'p', t01Batch);
  await saveFormulaAssetRanges(db, 'p', t01Batch, {
    assetId: t01.assetId,
    contentFingerprint: t01.binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialNotes(db, 'p', t01Batch).revision,
    expectedRangeRevision: t01Ranges.items.find(item => item.assetId === t01.assetId)?.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '人工范围', inUs: 2 * US, outUs: 6 * US }],
  });
  assert.deepEqual(
    buildFormulaSchedulingMaterials(db, 'p', t01Request, t01Selection, new Map())
      .find(item => item.logicalCode === t01.binding.logicalCode)!.files[0]!.hardRange,
    { inUs: 1 * US, outUs: 7 * US },
    'an old request keeps its frozen automatic range after a manual edit',
  );
  const t01ManualSnapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', t01Batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.deepEqual(t01ManualSnapshot.boundaries?.byBinding[t01.binding.id]?.renderRangeUs,
    { startUs: 2 * US, endUs: 6 * US });

  // T02: the one-second inset is based on the reviewed range, not source zero.
  const t02Batch = await fixture.batch('T02 nonzero reviewed range');
  const t02 = await fixture.video(t02Batch, 'T02_visual_10s.mp4', [
    '-f', 'lavfi', '-i', 'color=navy:s=96x96:r=25:d=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(t02Batch, t02.assetId, false);
  const t02Calls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const t02Plans = new Map<string, StagePlan>([[
    'T02_visual_10s.mp4',
    { coarse: { startUs: 2_400_000, endUs: 8 * US }, head: { endpointUs: 2_400_000 }, tail: { endpointUs: 8 * US } },
  ]]);
  const t02Notes = await analyzeBinding(t02Batch, t02.binding.id, fixtureStages(t02Calls, t02Plans));
  const t02Facts = t02Notes.items[0].analysis?.boundary?.automaticFacts;
  assert.deepEqual(t02Facts?.reviewedRangeUs, { startUs: 2_400_000, endUs: 8 * US });
  assert.deepEqual(t02Facts?.finalRangeUs, { startUs: 2_400_000, endUs: 7 * US });
  assert.equal(t02Facts?.edges.start.offsetUs, 0, '明确正式起幅不再叠加固定 1 秒；出点仍内缩');
  assert.deepEqual([t02Notes.items[0].analysis?.usableInUs, t02Notes.items[0].analysis?.usableOutUs],
    [2_400_000, 7 * US]);
  assert.deepEqual([readFormulaMaterialView(db, 'p', t02Batch).items[0].usableInUs,
    readFormulaMaterialView(db, 'p', t02Batch).items[0].usableOutUs], [2_400_000, 7 * US]);
  const t02Snapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', t02Batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.deepEqual(t02Snapshot.boundaries?.byBinding[t02.binding.id]?.renderRangeUs,
    { startUs: 2_400_000, endUs: 7 * US });

  // T03/T04: existing word-level ASR records win over their differing planned
  // lines, keep 0.2 seconds of natural speech margin, and never add a second
  // one-second trim.
  const speechBatch = await fixture.batch('T03 speech ASR ranges');
  const s05 = await fixture.video(speechBatch, 'S05_VO14_价格钩子.mp4', [
    '-f', 'lavfi', '-i', 'color=maroon:s=96x96:r=25:d=8',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
  const s06 = await fixture.video(speechBatch,
    'S06_VO1_痛点_“买皮沙发踩过坑的，先别划走”.mp4', [
      '-f', 'lavfi', '-i', 'color=olive:s=96x96:r=25:d=7',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=7',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]);
  const s07 = await fixture.video(speechBatch,
    'S07_VO16_省钱钩子_“正在选客厅沙发的，这条看完能省三千”.mp4', [
      '-f', 'lavfi', '-i', 'color=teal:s=96x96:r=25:d=7',
      '-f', 'lavfi', '-i', 'sine=frequency=620:duration=7',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]);
  await fixture.voice(speechBatch, s05.assetId, true);
  await fixture.voice(speechBatch, s06.assetId, true);
  await fixture.voice(speechBatch, s07.assetId, true);
  await fixture.speech(s05.binding, 7_680_000, 'transcribed',
    '三二一开始。这沙发啊，看着像一万块的，其实你猜多少钱？好，OK。', [
      { text: '三二一开始', startUs: 0, endUs: 2_150_000 },
      { text: '这', startUs: 2_710_000, endUs: 3_070_000 },
      { text: '沙', startUs: 3_070_000, endUs: 3_270_000 },
      { text: '发', startUs: 3_270_000, endUs: 3_390_000 },
      { text: '啊', startUs: 3_390_000, endUs: 3_550_000 },
      { text: '看', startUs: 3_590_000, endUs: 3_750_000 },
      { text: '着', startUs: 3_750_000, endUs: 3_830_000 },
      { text: '像', startUs: 3_830_000, endUs: 4_030_000 },
      { text: '一', startUs: 4_030_000, endUs: 4_230_000 },
      { text: '万', startUs: 4_230_000, endUs: 4_390_000 },
      { text: '块', startUs: 4_390_000, endUs: 4_550_000 },
      { text: '的', startUs: 4_550_000, endUs: 4_830_000 },
      { text: '其', startUs: 4_910_000, endUs: 5_110_000 },
      { text: '实', startUs: 5_110_000, endUs: 5_230_000 },
      { text: '你', startUs: 5_230_000, endUs: 5_430_000 },
      { text: '猜', startUs: 5_430_000, endUs: 5_630_000 },
      { text: '多', startUs: 5_630_000, endUs: 5_790_000 },
      { text: '少', startUs: 5_790_000, endUs: 5_910_000 },
      { text: '钱', startUs: 5_910_000, endUs: 6_110_000 },
      { text: '好', startUs: 6_630_000, endUs: 6_730_000 },
      { text: 'OK', startUs: 6_730_000, endUs: 6_830_000 },
    ]);
  await fixture.speech(s06.binding, 6_720_000, 'transcribed',
    '三二一开始。买沙发踩过坑的先别划走。OK.', [
      { text: '三二一开始', startUs: 0, endUs: 1_960_000 },
      { text: '买', startUs: 2_280_000, endUs: 2_560_000 },
      { text: '沙', startUs: 2_560_000, endUs: 2_840_000 },
      { text: '发', startUs: 2_840_000, endUs: 3_000_000 },
      { text: '踩', startUs: 3_120_000, endUs: 3_280_000 },
      { text: '过', startUs: 3_280_000, endUs: 3_520_000 },
      { text: '坑', startUs: 3_520_000, endUs: 3_720_000 },
      { text: '的', startUs: 3_720_000, endUs: 3_960_000 },
      { text: '先', startUs: 4_040_000, endUs: 4_240_000 },
      { text: '别', startUs: 4_240_000, endUs: 4_440_000 },
      { text: '划', startUs: 4_480_000, endUs: 4_640_000 },
      { text: '走', startUs: 4_640_000, endUs: 4_920_000 },
      { text: 'OK', startUs: 6_170_000, endUs: 6_370_000 },
    ]);
  await fixture.speech(s07.binding, 6_720_000, 'transcribed',
    '正在选客厅沙发的，这条看完能省3000。', [
      { text: '正', startUs: 1_840_000, endUs: 2_040_000 },
      { text: '在', startUs: 2_040_000, endUs: 2_240_000 },
      { text: '选', startUs: 2_240_000, endUs: 2_440_000 },
      { text: '客', startUs: 2_480_000, endUs: 2_640_000 },
      { text: '厅', startUs: 2_640_000, endUs: 2_800_000 },
      { text: '沙', startUs: 2_840_000, endUs: 3_040_000 },
      { text: '发', startUs: 3_040_000, endUs: 3_120_000 },
      { text: '的', startUs: 3_120_000, endUs: 3_400_000 },
      { text: '这', startUs: 3_480_000, endUs: 3_680_000 },
      { text: '条', startUs: 3_680_000, endUs: 3_880_000 },
      { text: '看', startUs: 3_880_000, endUs: 4_040_000 },
      { text: '完', startUs: 4_040_000, endUs: 4_240_000 },
      { text: '能', startUs: 4_240_000, endUs: 4_480_000 },
      { text: '省', startUs: 4_480_000, endUs: 4_680_000 },
      { text: '3000', startUs: 4_720_000, endUs: 5_200_000 },
    ]);
  const speechCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  let speechNotes = readFormulaMaterialNotes(db, 'p', speechBatch);
  speechNotes = await organizeFormulaMaterialNotes(db, 'p', speechBatch, {
    expectedRevision: speechNotes.revision,
    lunaBoundary: { stages: fixtureStages(speechCalls, new Map()) },
  }, workflowModel);
  assert.deepEqual(speechCalls, { prepare: 0, coarse: 0, head: 0, tail: 0 },
    'confirmed speech uses cached ASR and does not call Luna');
  const s05Facts = speechNotes.items.find(item => item.logicalCode === 'S05')
    ?.analysis?.boundary?.automaticFacts;
  const s06Facts = speechNotes.items.find(item => item.logicalCode === 'S06')
    ?.analysis?.boundary?.automaticFacts;
  const s07Facts = speechNotes.items.find(item => item.logicalCode === 'S07')
    ?.analysis?.boundary?.automaticFacts;
  assert.deepEqual(s05Facts?.finalRangeUs, { startUs: 2_210_000, endUs: 6_310_000 });
  assert.deepEqual(s05Facts?.renderRangeUs, { startUs: 2_240_000, endUs: 6_280_000 });
  assert.deepEqual(s06Facts?.finalRangeUs, { startUs: 1_960_000, endUs: 5_120_000 });
  assert.deepEqual(s07Facts?.finalRangeUs, { startUs: 1_340_000, endUs: 5_400_000 });
  assert.deepEqual(s07Facts?.renderRangeUs, { startUs: 1_360_000, endUs: 5_400_000 });
  assert.equal(s05Facts?.asr.cleaned?.text, '这沙发啊看着像一万块的其实你猜多少钱');
  assert.equal(s06Facts?.asr.cleaned?.text, '买沙发踩过坑的先别划走');
  assert.equal(s07Facts?.asr.cleaned?.text, '正在选客厅沙发的这条看完能省3000');
  speechNotes = await organizeFormulaMaterialNotes(db, 'p', speechBatch, {
    expectedRevision: speechNotes.revision,
    lunaBoundary: { stages: fixtureStages(speechCalls, new Map()) },
  }, workflowModel);
  assert.deepEqual(speechCalls, { prepare: 0, coarse: 0, head: 0, tail: 0 });
  assert.equal(speechNotes.run?.progress.boundary.final.reused, 3,
    'all three ASR-only decisions reuse without visual-stage or provider calls');
  assert(s05Facts?.route === 'speech_asr' && s06Facts?.route === 'speech_asr'
    && s07Facts?.route === 'speech_asr');

  // T04: 2026-11-17 起孤立成句的「OK」视为完整停拍口令；泛化的「好」「可以」
  // 仍不是口令，非口播应继续走视觉分支。
  const ordinaryBatch = await fixture.batch('T04 ordinary words');
  const ordinary = await fixture.video(ordinaryBatch, 'P3_展示_普通词.mp4', [
    '-f', 'lavfi', '-i', 'color=silver:s=96x96:r=25:d=10',
    '-f', 'lavfi', '-i', 'sine=frequency=700:duration=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
  await fixture.voice(ordinaryBatch, ordinary.assetId, false);
  await fixture.speech(ordinary.binding, 10 * US, 'transcribed', '好舒服。可以。准备开始。', [
    { text: '好舒服', startUs: 200_000, endUs: 800_000 },
    { text: '可以', startUs: 3_000_000, endUs: 3_200_000 },
    { text: '准备开始', startUs: 7_000_000, endUs: 7_400_000 },
  ]);
  const ordinaryCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const ordinaryPlans = new Map<string, StagePlan>([[
    'P3_展示_普通词.mp4',
    { coarse: { startUs: 0, endUs: 9 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 9 * US } },
  ]]);
  const ordinaryNotes = await analyzeBinding(ordinaryBatch, ordinary.binding.id,
    fixtureStages(ordinaryCalls, ordinaryPlans));
  const ordinaryFacts = ordinaryNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(ordinaryFacts?.route, 'non_speech_visual_inset');
  assert.deepEqual(ordinaryFacts?.finalRangeUs, { startUs: 1 * US, endUs: 8 * US });
  assert.equal(ordinaryFacts?.commands.start, null);
  assert.equal(ordinaryFacts?.commands.end, null);
  assert.deepEqual(ordinaryCalls, { prepare: 1, coarse: 1, head: 1, tail: 1 });

  // T05: full commands control both edges with zero offset. One-sided commands
  // only lock that edge; the other edge still uses the reviewed visual inset.
  const commandBatch = await fixture.batch('T05 command combinations');
  const commandVideos = await Promise.all([
    fixture.video(commandBatch, 'P4_双端口令全.mp4', [
      '-f', 'lavfi', '-i', 'color=red:s=96x96:r=25:d=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]),
    fixture.video(commandBatch, 'P5_仅开拍.mp4', [
      '-f', 'lavfi', '-i', 'color=green:s=96x96:r=25:d=10',
      '-f', 'lavfi', '-i', 'sine=frequency=450:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]),
    fixture.video(commandBatch, 'P6_仅停拍.mp4', [
      '-f', 'lavfi', '-i', 'color=blue:s=96x96:r=25:d=10',
      '-f', 'lavfi', '-i', 'sine=frequency=460:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]),
    fixture.video(commandBatch, 'P7_口令冲突.mp4', [
      '-f', 'lavfi', '-i', 'color=yellow:s=96x96:r=25:d=10',
      '-f', 'lavfi', '-i', 'sine=frequency=470:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    ]),
  ]);
  for (const item of commandVideos) await fixture.voice(commandBatch, item.assetId, false);
  await fixture.speech(commandVideos[0].binding, 10 * US, 'transcribed', '321 action. 产品展示. OK cut.', [
    { text: '321action', startUs: 200_000, endUs: 800_000 },
    { text: '产品展示', startUs: 3 * US, endUs: 7 * US },
    { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
  ]);
  await fixture.speech(commandVideos[1].binding, 10 * US, 'transcribed', 'action. 产品展示.', [
    { text: 'action', startUs: 200_000, endUs: 800_000 },
    { text: '产品展示', startUs: 3 * US, endUs: 8 * US },
  ]);
  await fixture.speech(commandVideos[2].binding, 10 * US, 'transcribed', '产品展示. OK cut.', [
    { text: '产品展示', startUs: 1 * US, endUs: 8 * US },
    { text: 'OKcut', startUs: 8_400_000, endUs: 8_800_000 },
  ]);
  await fixture.speech(commandVideos[3].binding, 10 * US, 'transcribed', '321 action.', [
    { text: '321action', startUs: 8 * US, endUs: 8_500_000 },
  ]);
  const bothCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const bothNotes = await analyzeBinding(commandBatch, commandVideos[0].binding.id,
    fixtureStages(bothCalls, new Map()));
  const bothFacts = bothNotes.items.find(item => item.bindingId === commandVideos[0].binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(bothFacts?.route, 'non_speech_commands');
  assert.deepEqual(bothFacts?.finalRangeUs, { startUs: 800_000, endUs: 8_400_000 });
  assert.deepEqual([bothFacts?.edges.start.offsetUs, bothFacts?.edges.end.offsetUs], [0, 0]);
  assert.deepEqual(bothCalls, { prepare: 0, coarse: 0, head: 0, tail: 0 });

  const startCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const startPlans = new Map<string, StagePlan>([[
    'P5_仅开拍.mp4',
    { coarse: { startUs: 0, endUs: 9 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 9 * US } },
  ]]);
  const startNotes = await analyzeBinding(commandBatch, commandVideos[1].binding.id,
    fixtureStages(startCalls, startPlans));
  const startFacts = startNotes.items.find(item => item.bindingId === commandVideos[1].binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(startFacts?.route, 'non_speech_mixed_commands', JSON.stringify(startFacts?.commands));
  assert.deepEqual(startFacts?.finalRangeUs, { startUs: 800_000, endUs: 8 * US });
  assert.deepEqual([startFacts?.edges.start.offsetUs, startFacts?.edges.end.offsetUs], [0, -1_000_000]);
  assert.deepEqual(startCalls, { prepare: 1, coarse: 1, head: 0, tail: 1 });

  const endCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const endPlans = new Map<string, StagePlan>([[
    'P6_仅停拍.mp4',
    { coarse: { startUs: 0, endUs: 9 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 9 * US } },
  ]]);
  const endNotes = await analyzeBinding(commandBatch, commandVideos[2].binding.id,
    fixtureStages(endCalls, endPlans));
  const endFacts = endNotes.items.find(item => item.bindingId === commandVideos[2].binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(endFacts?.route, 'non_speech_mixed_commands');
  assert.deepEqual(endFacts?.finalRangeUs, { startUs: 1 * US, endUs: 8_400_000 });
  assert.deepEqual([endFacts?.edges.start.offsetUs, endFacts?.edges.end.offsetUs], [1_000_000, 0]);
  assert.deepEqual(endCalls, { prepare: 1, coarse: 1, head: 1, tail: 0 });

  const conflictCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const conflictPlans = new Map<string, StagePlan>([[
    'P7_口令冲突.mp4',
    { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } },
  ]]);
  const conflictNotes = await analyzeBinding(commandBatch, commandVideos[3].binding.id,
    fixtureStages(conflictCalls, conflictPlans));
  const conflictFacts = conflictNotes.items.find(item => item.bindingId === commandVideos[3].binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(conflictFacts?.status, 'needs_manual');
  assert.deepEqual(conflictFacts?.pendingReasons,
    ['逐端证据合成后的范围顺序非法或超出真实视频流；不扩大范围']);
  assert.equal(conflictFacts?.finalRangeUs, null);
  assert.equal(conflictFacts?.renderRangeUs, null);
  assert.equal(conflictFacts?.edges.start.finalUs, null);
  assert.deepEqual(conflictCalls, { prepare: 1, coarse: 1, head: 0, tail: 1 });

  // T06: absent audio, unconfigured ASR, invalid word times and unknown voice
  // identity remain distinct; a visual result can coexist with sound uncertainty.
  const soundBatch = await fixture.batch('T06 sound states');
  const noAudio = await fixture.video(soundBatch, 'P10_无音轨.mp4', [
    '-f', 'lavfi', '-i', 'color=gray:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  const asrUnconfigured = await fixture.video(soundBatch, 'P11_未配置.mp4', [
    '-f', 'lavfi', '-i', 'color=cyan:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  const invalidSpeech = await fixture.video(soundBatch, 'P12_非法词时.mp4', [
    '-f', 'lavfi', '-i', 'color=magenta:s=96x96:r=25:d=10',
    '-f', 'lavfi', '-i', 'sine=frequency=720:duration=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
  const unknownVoice = await fixture.video(soundBatch, '身份未知镜头.mp4', [
    '-f', 'lavfi', '-i', 'color=khaki:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(soundBatch, noAudio.assetId, false);
  await fixture.voice(soundBatch, asrUnconfigured.assetId, false);
  await fixture.voice(soundBatch, invalidSpeech.assetId, false);
  await fixture.speech(noAudio.binding, 9 * US, 'no_audio_stream');
  await fixture.speech(invalidSpeech.binding, 10 * US, 'transcribed', '产品展示OK', [
    { text: '产品', startUs: 3 * US, endUs: 4 * US },
    { text: '展示OK', startUs: 3_500_000, endUs: 5 * US },
  ]);
  const soundPlans = new Map<string, StagePlan>([
    ['P10_无音轨.mp4', { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } }],
    ['P11_未配置.mp4', { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } }],
    ['P12_非法词时.mp4', { coarse: { startUs: 0, endUs: 9 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 9 * US } }],
  ]);
  const noAudioCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const noAudioNotes = await analyzeBinding(soundBatch, noAudio.binding.id,
    fixtureStages(noAudioCalls, soundPlans));
  const noAudioFacts = noAudioNotes.items.find(item => item.bindingId === noAudio.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(noAudioFacts?.status, 'complete');
  assert.equal(noAudioFacts?.audio.status, 'no_audio_stream');
  assert.deepEqual(noAudioFacts?.finalRangeUs, { startUs: 1 * US, endUs: 7 * US });

  const unconfiguredCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const unconfiguredNotes = await analyzeBinding(soundBatch, asrUnconfigured.binding.id,
    fixtureStages(unconfiguredCalls, soundPlans));
  const unconfiguredFacts = unconfiguredNotes.items.find(item => item.bindingId === asrUnconfigured.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(unconfiguredFacts?.status, 'complete');
  assert.equal(unconfiguredFacts?.audio.status, 'unconfigured');
  assert.equal(unconfiguredFacts?.audio.checked, false);
  assert(unconfiguredFacts?.warnings.some(message => message.includes('声音未确认')));

  const invalidCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const invalidNotes = await analyzeBinding(soundBatch, invalidSpeech.binding.id,
    fixtureStages(invalidCalls, soundPlans));
  const invalidFacts = invalidNotes.items.find(item => item.bindingId === invalidSpeech.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(invalidFacts?.status, 'complete');
  assert.equal(invalidFacts?.asr.status, 'invalid_timestamps');
  assert.equal(invalidFacts?.audio.status, 'invalid_timestamps');
  assert.deepEqual(invalidFacts?.finalRangeUs, { startUs: 1 * US, endUs: 8 * US });

  const unknownCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const unknownNotes = await analyzeBinding(soundBatch, unknownVoice.binding.id,
    fixtureStages(unknownCalls, soundPlans), { model: unknownVoiceModel });
  const unknownFacts = unknownNotes.items.find(item => item.bindingId === unknownVoice.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(unknownFacts?.status, 'needs_evidence');
  assert.equal(unknownFacts?.route, 'unknown');
  assert.deepEqual(unknownFacts?.finalRangeUs, null);
  assert.deepEqual(unknownCalls, { prepare: 0, coarse: 0, head: 0, tail: 0 },
    'unknown voice identity does not guess a visual or ASR route');

  // T07: a reviewed range that leaves fewer than 13 complete frames stays
  // needs_manual; uncertain output stays needs_evidence. Neither falls back to
  // the entire source.
  const shortBatch = await fixture.batch('T07 short range');
  const shortVideo = await fixture.video(shortBatch, 'P14_极短.mp4', [
    '-f', 'lavfi', '-i', 'color=white:s=96x96:r=25:d=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(shortBatch, shortVideo.assetId, false);
  const shortPlans = new Map<string, StagePlan>([[
    'P14_极短.mp4',
    {
      coarse: { startUs: 0, endUs: 2_400_000 },
      head: { endpointUs: 0 },
      tail: { endpointUs: 2_400_000 },
    },
  ]]);
  const shortNotes = await analyzeBinding(shortBatch, shortVideo.binding.id,
    fixtureStages({ prepare: 0, coarse: 0, head: 0, tail: 0 }, shortPlans));
  const shortFacts = shortNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(shortFacts?.status, 'needs_manual');
  assert.deepEqual(shortFacts?.finalRangeUs, { startUs: 1_000_000, endUs: 1_400_000 });
  assert.equal(shortFacts?.renderRangeUs, null);
  assert.match(shortFacts?.pendingReasons.join('\n') ?? '', /13 个完整输出帧/);
  assert.deepEqual([shortNotes.items[0].analysis?.usableInUs, shortNotes.items[0].analysis?.usableOutUs], [0, 0]);

  const uncertainBatch = await fixture.batch('T07 uncertain output');
  const uncertain = await fixture.video(uncertainBatch, 'P15_不确定.mp4', [
    '-f', 'lavfi', '-i', 'color=coral:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(uncertainBatch, uncertain.assetId, false);
  const uncertainPlans = new Map<string, StagePlan>([[
    'P15_不确定.mp4',
    {
      coarse: { startUs: 0, endUs: 8 * US },
      head: { endpointUs: 0 },
      tail: { endpointUs: 8 * US, status: 'uncertain' },
    },
  ]]);
  const uncertainNotes = await analyzeBinding(uncertainBatch, uncertain.binding.id,
    fixtureStages({ prepare: 0, coarse: 0, head: 0, tail: 0 }, uncertainPlans));
  const uncertainFacts = uncertainNotes.items[0].analysis?.boundary?.automaticFacts;
  assert.equal(uncertainFacts?.status, 'needs_evidence');
  assert.equal(uncertainFacts?.finalRangeUs, null);
  assert.equal(uncertainFacts?.renderRangeUs, null);

  // T08: real decode timing must win over container/audio length. VFR and a
  // non-zero source PTS survive the whole explicit-analysis path.
  const mediaBatch = await fixture.batch('T08 media boundaries');
  const audioTail = await fixture.video(mediaBatch, 'T08_audio_tail.mp4', [
    '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=25:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
  ]);
  await fixture.voice(mediaBatch, audioTail.assetId, false);
  const audioTailPlans = new Map<string, StagePlan>([[
    'T08_audio_tail.mp4',
    { coarse: { startUs: 0, endUs: 4 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 4 * US } },
  ]]);
  const audioTailNotes = await analyzeBinding(mediaBatch, audioTail.binding.id,
    fixtureStages({ prepare: 0, coarse: 0, head: 0, tail: 0 }, audioTailPlans));
  const audioTailFacts = audioTailNotes.items.find(item => item.bindingId === audioTail.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert(audioTailFacts);
  assert(audioTailFacts.durationUs >= 3_900_000 && audioTailFacts.durationUs <= 4_100_000,
    `audio tail extended the video stream: ${audioTailFacts.durationUs}`);
  assert.deepEqual(audioTailFacts.finalRangeUs, { startUs: 1 * US, endUs: 3 * US });
  assert(audioTailFacts.renderRangeUs!.endUs <= audioTailFacts.durationUs);

  const vfr = await fixture.video(mediaBatch, 'T08_vfr_offset.webm', [
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=4',
    '-af', 'anull', '-vf', "select='lt(n,20)+not(mod(n,4))'", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-muxpreload', '0', '-muxdelay', '0', '-output_ts_offset', '5', '-f', 'matroska',
  ]);
  await fixture.voice(mediaBatch, vfr.assetId, false);
  const vfrPlans = new Map<string, StagePlan>([[
    'T08_vfr_offset.webm',
    {
      coarse: { startUs: 0, endUs: 3_880_000 },
      head: { endpointUs: 0 },
      tail: { endpointUs: 3_880_000 },
    },
  ]]);
  const vfrNotes = await analyzeBinding(mediaBatch, vfr.binding.id,
    fixtureStages({ prepare: 0, coarse: 0, head: 0, tail: 0 }, vfrPlans));
  const vfrFacts = vfrNotes.items.find(item => item.bindingId === vfr.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(vfrFacts?.cacheIdentity.videoStream.startUs, 5 * US);
  assert.equal(vfrFacts?.cacheIdentity.videoStream.variableFrameRate, true);
  assert(vfrFacts!.durationUs >= 3_800_000 && vfrFacts!.durationUs <= 4_100_000);
  assert.deepEqual(vfrFacts?.finalRangeUs, { startUs: 1 * US, endUs: 2_880_000 });

  const marker = await fixture.video(mediaBatch, 'T08_last_marker.mp4', [
    '-f', 'lavfi', '-i', 'color=blue:s=96x96:r=25:d=4',
    '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='eq(n,99)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(mediaBatch, marker.assetId, false);
  const markerPlans = new Map<string, StagePlan>([[
    'T08_last_marker.mp4',
    {
      coarse: { startUs: 0, endUs: 3_960_000 },
      head: { endpointUs: 0 },
      tail: { endpointUs: 3_960_000 },
    },
  ]]);
  const markerNotes = await analyzeBinding(mediaBatch, marker.binding.id,
    fixtureStages({ prepare: 0, coarse: 0, head: 0, tail: 0 }, markerPlans));
  const markerFacts = markerNotes.items.find(item => item.bindingId === marker.binding.id)
    ?.analysis?.boundary?.automaticFacts;
  assert.equal(markerFacts?.endReview.endpointUs, 3_960_000);
  assert.deepEqual(markerFacts?.finalRangeUs, { startUs: 1 * US, endUs: 2_960_000 });
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const lastFramePng = path.join(root, 'T08_last_frame.png');
  await runFfmpeg(['-i', marker.filePath, '-vf', "select='eq(n,99)'", '-frames:v', '1', '-y', lastFramePng]);
  const { default: sharp } = await import('sharp');
  const decoded = await sharp(lastFramePng).raw().toBuffer({ resolveWithObject: true });
  const center = (Math.floor(decoded.info.height / 2) * decoded.info.width
    + Math.floor(decoded.info.width / 2)) * decoded.info.channels;
  assert(decoded.data[center] > 180 && decoded.data[center + 1] < 80 && decoded.data[center + 2] < 80,
    `the decoded last frame is not the red tail marker: ${[...decoded.data.subarray(center, center + 3)]}`);

  // T09: identical content keeps stage evidence reusable but manual, visual and
  // speech bindings retain independent final ranges.
  const aliasBatches = [
    await fixture.batch('T09 manual binding'),
    await fixture.batch('T09 visual binding'),
    await fixture.batch('T09 speech binding'),
    await fixture.batch('T09 visual duplicate'),
  ];
  const aliasSource = await fixture.video(aliasBatches[1], 'P16_同内容_8s.mp4', [
    '-f', 'lavfi', '-i', 'color=0x2468ac:s=96x96:r=25:d=8',
    '-f', 'lavfi', '-i', 'sine=frequency=500:duration=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const aliasBindings = [
    registerFormulaAssetBinding(db, 'p', aliasBatches[0], {
      assetId: aliasSource.assetId, sourcePath: 'P16_同内容_8s.mp4',
    }),
    aliasSource.binding,
    registerFormulaAssetBinding(db, 'p', aliasBatches[2], {
      assetId: aliasSource.assetId, sourcePath: 'P16_同内容_8s.mp4',
    }),
    registerFormulaAssetBinding(db, 'p', aliasBatches[3], {
      assetId: aliasSource.assetId, sourcePath: 'P16_同内容_8s.mp4',
    }),
  ];
  assert.equal(new Set(aliasBindings.map(binding => binding.contentFingerprint)).size, 1);
  await fixture.voice(aliasBatches[0], aliasSource.assetId, false);
  await fixture.voice(aliasBatches[1], aliasSource.assetId, false);
  await fixture.voice(aliasBatches[2], aliasSource.assetId, true);
  await fixture.voice(aliasBatches[3], aliasSource.assetId, false);
  await fixture.speech(aliasBindings[2], 8 * US, 'transcribed', '实际口播台词', [
    { text: '实际口播台词', startUs: 2_400_000, endUs: 4 * US },
  ]);
  const aliasRanges = readFormulaAssetRanges(db, 'p', aliasBatches[0]);
  await saveFormulaAssetRanges(db, 'p', aliasBatches[0], {
    assetId: aliasSource.assetId,
    contentFingerprint: aliasSource.binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialNotes(db, 'p', aliasBatches[0]).revision,
    expectedRangeRevision: aliasRanges.items.find(item => item.assetId === aliasSource.assetId)?.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '人工范围', inUs: 2 * US, outUs: 6 * US }],
  });
  const aliasPlans = new Map<string, StagePlan>([[
    'P16_同内容_8s.mp4',
    { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } },
  ]]);
  const aliasCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const aliasStages = fixtureStages(aliasCalls, aliasPlans);
  await analyzeBinding(aliasBatches[1], aliasBindings[1].id, aliasStages);
  assert.deepEqual(aliasCalls, { prepare: 1, coarse: 1, head: 1, tail: 1 });
  await analyzeBinding(aliasBatches[3], aliasBindings[3].id, aliasStages);
  assert.deepEqual(aliasCalls, { prepare: 2, coarse: 1, head: 1, tail: 1 },
    'same content and prompt identity reuse all successful model stages; only the local probe repeats');
  await analyzeBinding(aliasBatches[0], aliasBindings[0].id, aliasStages);
  await analyzeBinding(aliasBatches[2], aliasBindings[2].id, aliasStages);
  assert.deepEqual(aliasCalls, { prepare: 2, coarse: 1, head: 1, tail: 1 },
    'manual and speech bindings use their own route without touching visual stages');
  const aliasManualView = readFormulaMaterialView(db, 'p', aliasBatches[0]).items
    .find(item => item.assetId === aliasSource.assetId)!;
  assert.deepEqual([aliasManualView.usableInUs, aliasManualView.usableOutUs], [2 * US, 6 * US]);
  const aliasVisual = readFormulaMaterialNotes(db, 'p', aliasBatches[1]).items
    .find(item => item.bindingId === aliasBindings[1].id)
    ?.analysis?.boundary?.automaticFacts;
  const aliasDuplicate = readFormulaMaterialNotes(db, 'p', aliasBatches[3]).items
    .find(item => item.bindingId === aliasBindings[3].id)
    ?.analysis?.boundary?.automaticFacts;
  const aliasSpeech = readFormulaMaterialNotes(db, 'p', aliasBatches[2]).items
    .find(item => item.bindingId === aliasBindings[2].id)
    ?.analysis?.boundary?.automaticFacts;
  assert.deepEqual(aliasVisual?.finalRangeUs, { startUs: 1 * US, endUs: 7 * US });
  assert.deepEqual(aliasDuplicate?.finalRangeUs, { startUs: 1 * US, endUs: 7 * US });
  assert.deepEqual(aliasSpeech?.finalRangeUs, { startUs: 1_900_000, endUs: 4_200_000 });
  const aliasSnapshots = aliasBatches.map(batchId => captureFormulaGenerationMaterialSnapshot(
    db, 'p', batchId, captureFormulaSpeechService(), new Date().toISOString(),
  ));
  assert.deepEqual(aliasSnapshots[0].boundaries?.byBinding[aliasBindings[0].id]?.renderRangeUs,
    { startUs: 2 * US, endUs: 6 * US });
  assert.deepEqual(aliasSnapshots[1].boundaries?.byBinding[aliasBindings[1].id]?.renderRangeUs,
    { startUs: 1 * US, endUs: 7 * US });
  assert.deepEqual(aliasSnapshots[2].boundaries?.byBinding[aliasBindings[2].id]?.renderRangeUs,
    { startUs: 1_920_000, endUs: 4_200_000 });
  assert.deepEqual(aliasSnapshots[3].boundaries?.byBinding[aliasBindings[3].id]?.renderRangeUs,
    { startUs: 1 * US, endUs: 7 * US });

  // T14: old visual, old command policy, new Luna facts and an unknown future
  // version coexist without being reinterpreted as one another.
  const mixedBatch = await fixture.batch('T14 mixed boundary versions');
  const legacyVisual = await fixture.video(mixedBatch, 'L1_旧视觉.mp4', [
    '-f', 'lavfi', '-i', 'color=0x111111:s=96x96:r=25:d=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  const legacyCommands = await fixture.video(mixedBatch, 'L2_旧口令.mp4', [
    '-f', 'lavfi', '-i', 'color=0x333333:s=96x96:r=25:d=10',
    '-f', 'lavfi', '-i', 'sine=frequency=480:duration=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
  const newFacts = await fixture.video(mixedBatch, 'L3_新事实.mp4', [
    '-f', 'lavfi', '-i', 'color=0x555555:s=96x96:r=25:d=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  const unknownFuture = await fixture.video(mixedBatch, 'L4_未知版本.mp4', [
    '-f', 'lavfi', '-i', 'color=0x777777:s=96x96:r=25:d=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  for (const item of [legacyVisual, legacyCommands, newFacts, unknownFuture]) {
    await fixture.voice(mixedBatch, item.assetId, false);
  }
  const oldVisualBoundary = {
    status: 'model_entire' as const,
    startUs: 0,
    endUs: 10 * US,
    raw: {},
    corrections: [],
    evidence: {
      startReason: '旧视觉全片',
      endReason: '旧视觉全片',
      startEvidence: [],
      endEvidence: [],
      usedAudioEvidence: false,
      reviewed: false,
    },
  };
  const analysisBase = {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    summary: '旧方法画面分析',
    sellingPoints: [],
    semanticTags: [],
    qualityIssues: [],
    coverFrameTimesUs: [],
    usableRanges: [],
    scenes: [{ startUs: 0, endUs: 10 * US, description: '产品展示', labels: [], qualityScore: 1 }],
    folders: [],
    foldersMethod: 'material-folders/1',
    speechObservation: { onCamera: 'no' as const, reason: '产品展示' },
  };
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: legacyVisual.binding.contentFingerprint,
    analysis: { ...analysisBase, durationUs: 10 * US, boundary: oldVisualBoundary },
    provider: { id: 'old-visual', name: '旧视觉', model: 'legacy/1' },
  });
  const oldCommandBoundary = resolveAutomaticVideoBoundary({
    durationUs: 10 * US,
    speech: null,
    plannedLine: null,
    audioStatus: 'unconfigured',
  });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: legacyCommands.binding.contentFingerprint,
    analysis: { ...analysisBase, durationUs: 10 * US, boundary: oldCommandBoundary },
    provider: { id: 'old-commands', name: '旧口令', model: 'legacy/1' },
  });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: unknownFuture.binding.contentFingerprint,
    analysis: {
      ...analysisBase,
      durationUs: 10 * US,
      boundary: oldVisualBoundary,
    },
    provider: { id: 'future', name: '未来版本', model: 'future/9' },
  });
  {
    const row = db.prepare(`SELECT id,analysisJson FROM live_mixcut_formula_material_analysis
      WHERE projectId='p' AND contentFingerprint=?`).get(unknownFuture.binding.contentFingerprint) as
      { id: string; analysisJson: string };
    const stored = JSON.parse(row.analysisJson);
    stored.boundary = {
      ...oldVisualBoundary,
      automaticFacts: { method: 'future-boundary/9' },
    };
    db.prepare('UPDATE live_mixcut_formula_material_analysis SET analysisJson=? WHERE id=?')
      .run(JSON.stringify(stored), row.id);
  }
  const mixedPlan = new Map<string, StagePlan>([[
    'L3_新事实.mp4',
    { coarse: { startUs: 0, endUs: 9 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 9 * US } },
  ]]);
  const mixedCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const mixedNotes = await analyzeBinding(mixedBatch, newFacts.binding.id,
    fixtureStages(mixedCalls, mixedPlan));
  assert.deepEqual(mixedCalls, { prepare: 1, coarse: 1, head: 1, tail: 1 });
  const itemFor = (bindingId: string) => mixedNotes.items.find(item => item.bindingId === bindingId)!;
  assert.equal(itemFor(legacyVisual.binding.id).analysis?.boundaryVersion, 'legacy_visual');
  assert.equal(itemFor(legacyCommands.binding.id).analysis?.boundaryVersion, 'legacy_filming_commands');
  assert.equal(itemFor(newFacts.binding.id).analysis?.boundaryVersion, 'luna_boundary_facts');
  assert.equal(itemFor(unknownFuture.binding.id).analysis?.boundaryVersion, 'unknown');
  assert.equal(itemFor(newFacts.binding.id).analysis?.boundary?.automaticFacts?.status, 'complete');
  assert.equal(itemFor(legacyVisual.binding.id).analysis?.boundary?.automaticFacts, undefined);
  assert.equal(itemFor(unknownFuture.binding.id).analysis?.boundary?.status, 'incomplete');
  assert.match(itemFor(unknownFuture.binding.id).analysis?.boundary?.corrections.join('\n') ?? '',
    /不匹配|无法识别/);

  const preManualGap = formulaMaterialAnalysisGap(db, 'p', mixedBatch, ['L1', 'L2', 'L3', 'L4']);
  assert.equal(preManualGap.missingByCode.L3 ?? 0, 0);
  assert.equal(preManualGap.missingByCode.L1, 1);
  assert.equal(preManualGap.missingByCode.L2, 1);
  assert.equal(preManualGap.missingByCode.L4, 1);
  const mixedSnapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', mixedBatch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.equal(mixedSnapshot.boundaries?.byBinding[legacyVisual.binding.id]?.version, 'legacy_visual');
  assert.equal(mixedSnapshot.boundaries?.byBinding[legacyCommands.binding.id]?.version, 'legacy_filming_commands');
  assert.equal(mixedSnapshot.boundaries?.byBinding[newFacts.binding.id]?.version, 'luna_boundary_facts');
  assert.equal(mixedSnapshot.boundaries?.byBinding[unknownFuture.binding.id]?.status, 'unknown');
  const mixedGenerationGap = formulaGenerationBoundaryGap(mixedSnapshot, ['L1', 'L2', 'L3', 'L4']);
  assert.equal(mixedGenerationGap.missingByCode.L3 ?? 0, 0);
  assert.equal(mixedGenerationGap.missingByCode.L1, 1);
  assert.equal(mixedGenerationGap.missingByCode.L2, 1);
  assert.equal(mixedGenerationGap.missingByCode.L4, 1);

  const mixedRanges = readFormulaAssetRanges(db, 'p', mixedBatch);
  await saveFormulaAssetRanges(db, 'p', mixedBatch, {
    assetId: legacyVisual.assetId,
    contentFingerprint: legacyVisual.binding.contentFingerprint,
    expectedInputRevision: readFormulaMaterialNotes(db, 'p', mixedBatch).revision,
    expectedRangeRevision: mixedRanges.items.find(item => item.assetId === legacyVisual.assetId)?.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ label: '人工解除缺口', inUs: 1 * US, outUs: 9 * US }],
  });
  assert.equal(formulaMaterialAnalysisGap(db, 'p', mixedBatch, ['L1']).missingSources, 0);
  assert.equal(formulaGenerationBoundaryGap(mixedSnapshot, ['L1']).missingSources, 1,
    'an existing snapshot does not gain a later manual range');
  const mixedManualSnapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', mixedBatch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.equal(mixedManualSnapshot.boundaries?.byBinding[legacyVisual.binding.id]?.version, 'manual');
  assert.equal(formulaGenerationBoundaryGap(mixedManualSnapshot, ['L1']).missingSources, 0);

  // T15: classification and boundary commits stay independent; a manual folder
  // choice survives a later classification failure and never rewrites the range.
  const t15Batch = await fixture.batch('T15 folder and boundary isolation');
  const t15 = await fixture.video(t15Batch, 'T15_manual_folder.mp4', [
    '-f', 'lavfi', '-i', 'color=purple:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(t15Batch, t15.assetId, false);
  const t15Calls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const t15Plans = new Map<string, StagePlan>([[
    'T15_manual_folder.mp4',
    { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } },
  ]]);
  const t15Analyzed = await analyzeBinding(t15Batch, t15.binding.id,
    fixtureStages(t15Calls, t15Plans));
  assert.deepEqual(t15Analyzed.items[0].analysis?.boundary?.automaticFacts?.finalRangeUs,
    { startUs: 1 * US, endUs: 7 * US });
  const { FORMULA_MATERIAL_FOLDERS } = await import('../lib/live-mixcut/formula/material-folders.ts');
  assert.deepEqual(FORMULA_MATERIAL_FOLDERS, [
    { id: 'hook_opening', label: '钩子开头', description: '开头用来抓住注意力的强冲突、反差或悬念画面' },
    { id: 'pain_opening', label: '痛点开头', description: '开头直接呈现用户痛点、麻烦或不满意场景' },
    { id: 'speech_opening', label: '口播开头', description: '开头有人对镜头说话，适合用口播抓住注意力' },
    { id: 'atmosphere_opening', label: '氛围开头', description: '适合开场的整体外观、空间氛围、人物状态或产品就位画面；不要求强冲突、痛点或卖点验证' },
    { id: 'selling_process', label: '卖点过程验证', description: '演示产品功能、材质、效果或使用过程的卖点画面' },
    { id: 'experience_process', label: '体验过程验证', description: '人物实际体验、试坐、试用产品并给出真实反应的过程' },
    { id: 'promo_ending', label: '促销结尾', description: '适合放在结尾的促销、价格、优惠或行动号召画面' },
    { id: 'atmosphere_ending', label: '氛围结尾', description: '适合放在结尾的氛围、收束或品牌感画面' },
  ], 'the eight material-use definitions stay stable');
  const { readFormulaMaterialFolderItem } =
    await import('../lib/live-mixcut/formula/material-folder-query.ts');
  const { saveFormulaMaterialFolders } =
    await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const t15FoldersBefore = readFormulaMaterialFolderItem(db, 'p', t15Batch, t15.assetId);
  const savedT15Folders = saveFormulaMaterialFolders(db, 'p', t15Batch, {
    assetId: t15.assetId,
    folders: ['atmosphere_ending', 'selling_process'],
    expectedRevision: t15FoldersBefore.foldersRevision,
  });
  assert.deepEqual(savedT15Folders.folders, ['selling_process', 'atmosphere_ending'],
    'manual folders use the stable vocabulary order');

  const t15Failure = await fixture.video(t15Batch, 'T15_classify_failure.mp4', [
    '-f', 'lavfi', '-i', 'color=brown:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(t15Batch, t15Failure.assetId, false);
  const t15FailureCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const t15FailurePlans = new Map<string, StagePlan>([[
    'T15_classify_failure.mp4',
    { coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US } },
  ]]);
  const t15FailureObservation = await workflowModel.analyze({ assetId: t15Failure.assetId });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: t15Failure.binding.contentFingerprint,
    analysis: {
      ...t15FailureObservation,
      durationUs: 9 * US,
      boundary: resolveAutomaticVideoBoundary({
        durationUs: 9 * US,
        speech: null,
        plannedLine: null,
        audioStatus: 'unconfigured',
      }),
    },
    provider: { id: workflowModel.id, name: workflowModel.name, model: workflowModel.model },
  });
  const t15FailureNotes = await analyzeBinding(t15Batch, t15Failure.binding.id,
    fixtureStages(t15FailureCalls, t15FailurePlans), {
      model: {
        ...workflowModel,
        async classify() {
          throw new Error('fixture 补归类失败');
        },
      },
    });
  assert(t15FailureNotes.run?.errors.some(error => error.stage === 'classify'));
  const t15FailureItem = t15FailureNotes.items
    .find(item => item.bindingId === t15Failure.binding.id)!;
  assert.equal(t15FailureItem.analysis?.boundary?.automaticFacts?.status, 'complete',
    'a classification failure does not erase a successful Luna boundary');
  assert.deepEqual(t15FailureItem.analysis?.boundary?.automaticFacts?.finalRangeUs,
    { startUs: 1 * US, endUs: 7 * US });
  const t15View = readFormulaMaterialView(db, 'p', t15Batch);
  const t15ManualItem = t15View.items.find(item => item.assetId === t15.assetId)!;
  assert.deepEqual(t15ManualItem.folders, ['selling_process', 'atmosphere_ending']);
  assert.equal(t15ManualItem.foldersOrigin, 'manual');
  assert.equal(t15ManualItem.foldersRevision, savedT15Folders.revision);
  assert.deepEqual([t15ManualItem.usableInUs, t15ManualItem.usableOutUs],
    [1 * US, 7 * US], 'manual folders and classification failure never rewrite the boundary');
  const t15Snapshot = captureFormulaGenerationMaterialSnapshot(
    db, 'p', t15Batch, captureFormulaSpeechService(), new Date().toISOString(),
  );
  assert.deepEqual(t15Snapshot.boundaries?.byBinding[t15.binding.id]?.renderRangeUs,
    { startUs: 1 * US, endUs: 7 * US });
  assert.deepEqual(t15Snapshot.boundaries?.byBinding[t15Failure.binding.id]?.renderRangeUs,
    { startUs: 1 * US, endUs: 7 * US });

  // T10: an upstream that ignores abort must still time out before it can save.
  const timeoutBatch = await fixture.batch('T10 Luna timeout');
  const timeoutVideo = await fixture.video(timeoutBatch, 'T10_timeout.mp4', [
    '-f', 'lavfi', '-i', 'color=blue:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(timeoutBatch, timeoutVideo.assetId, false);
  const timeoutCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const timeoutPlans = new Map<string, StagePlan>([[
    'T10_timeout.mp4',
    {
      coarse: { startUs: 0, endUs: 8 * US },
      head: { endpointUs: 0, delayMs: 2_000, ignoreAbort: true },
      tail: { endpointUs: 8 * US },
    },
  ]]);
  let timeoutNotes = readFormulaMaterialNotes(db, 'p', timeoutBatch);
  const timeoutStarted = Date.now();
  timeoutNotes = await organizeFormulaMaterialNotes(db, 'p', timeoutBatch, {
    expectedRevision: timeoutNotes.revision,
    boundaryTimeoutMs: 400,
    lunaBoundary: { stages: fixtureStages(timeoutCalls, timeoutPlans) },
  }, workflowModel);
  const timeoutElapsed = Date.now() - timeoutStarted;
  // 400ms 超时 + 收尾/落库开销；机器负载高时会擦边，2s 仍能证明没有等待完整 2s 的上游延迟。
  assert.ok(timeoutElapsed < 2_000, `Luna timeout did not abort promptly: ${timeoutElapsed}ms`);
  assert.equal(timeoutCalls.head, 1);
  assert.equal(timeoutCalls.tail, 0, 'a timed-out head review must not continue to the tail stage');
  assert.equal(timeoutNotes.run?.state, 'failed');
  assert.equal(timeoutNotes.items[0].analysis?.boundary?.automaticFacts?.status === 'complete', false);
  assert(timeoutNotes.run?.errors.some(error => error.stage === 'review' && error.phase === 'finalize'));

  // T10: a source change after probe must not let stale stage facts land.
  const mutatedBatch = await fixture.batch('T10 source changed');
  const mutated = await fixture.video(mutatedBatch, 'T10_source_changed.mp4', [
    '-f', 'lavfi', '-i', 'color=orange:s=96x96:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
  ]);
  await fixture.voice(mutatedBatch, mutated.assetId, false);
  const mutatedCalls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
  const mutatedPlans = new Map<string, StagePlan>([[
    'T10_source_changed.mp4',
    {
      coarse: { startUs: 0, endUs: 8 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 8 * US },
      mutateSourceOnCoarse: true,
    },
  ]]);
  let mutatedNotes = readFormulaMaterialNotes(db, 'p', mutatedBatch);
  mutatedNotes = await organizeFormulaMaterialNotes(db, 'p', mutatedBatch, {
    expectedRevision: mutatedNotes.revision,
    rateLimitDelaysMs: [],
    lunaBoundary: { stages: fixtureStages(mutatedCalls, mutatedPlans) },
  }, workflowModel);
  assert.equal(mutatedNotes.run?.state, 'failed');
  assert.equal(mutatedCalls.head, 0);
  assert.equal(mutatedCalls.tail, 0);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_stage_cache
    WHERE contentFingerprint=?`).get(mutated.binding.contentFingerprint) as { count: number }).count, 0);
  assert.equal((db.prepare(`SELECT count(*) AS count FROM live_mixcut_formula_luna_binding_decisions
    WHERE contentFingerprint=?`).get(mutated.binding.contentFingerprint) as { count: number }).count, 0);
  assert.equal(mutatedNotes.items[0].analysis?.boundary?.automaticFacts?.status === 'complete', false);

  console.log('luna workflow regression: T01-T15 workflow, isolation and fail-closed evidence passed');
} finally {
  db.close();
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('luna-workflow-regression-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
