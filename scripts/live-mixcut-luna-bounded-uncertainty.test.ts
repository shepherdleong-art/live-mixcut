import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import {
  LUNA_PARSER_METHOD,
  type LunaCoarseStageFact,
  type LunaEndpointStageFact,
  type LunaProviderSnapshot,
  type LunaStageCacheIdentity,
} from '../lib/media-core/luna-boundary/contracts.ts';
import { parseLunaEndpointResponse } from '../lib/media-core/luna-boundary/parsing.ts';
import type { LunaPreparedFrame } from '../lib/media-core/luna-boundary/sampling.ts';
import { readAutomaticVideoBoundaryFacts } from '../lib/media-core/effective-boundary-policy.ts';
import { videoEffectiveUsableRanges } from '../lib/media-core/adapters/video-analysis.ts';
import type {
  LunaBoundaryStages,
  LunaCoarseStageInput,
  LunaEndpointStageInput,
} from '../lib/media-core/luna-boundary/service.ts';
import {
  FORMULA_LUNA_FINAL_METHOD,
  runFormulaLunaBoundary,
} from '../lib/live-mixcut/formula/luna-boundary-orchestration.ts';

const US = 1_000_000;
const run08Root = path.resolve(
  'docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-08',
);
const run09Root = path.resolve(
  'docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-09',
);
const run10Root = path.resolve(
  'docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-10',
);
const run11Root = path.resolve(
  'docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-11',
);
type RecordedObservation = {
  sampleId: string;
  type: string;
  stageFact: LunaCoarseStageFact | LunaEndpointStageFact;
};
const observations08 = (JSON.parse(fs.readFileSync(path.join(run08Root, 'stage-observations.json'), 'utf8')) as {
  observations: Array<{
    sampleId: string;
    type: string;
    stageFact: LunaCoarseStageFact | LunaEndpointStageFact;
  }>;
}).observations;
const observations09 = (JSON.parse(fs.readFileSync(path.join(run09Root, 'stage-observations.json'), 'utf8')) as {
  observations: RecordedObservation[];
}).observations;
const observations10 = (JSON.parse(fs.readFileSync(path.join(run10Root, 'stage-observations.json'), 'utf8')) as {
  observations: RecordedObservation[];
}).observations;
const observations11 = (JSON.parse(fs.readFileSync(path.join(run11Root, 'stage-observations.json'), 'utf8')) as {
  observations: RecordedObservation[];
}).observations;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-bounded-uncertainty-'));

function recordedFrom(source: readonly RecordedObservation[], sampleId: string, type: 'coarse' | 'head' | 'tail') {
  const item = source.find(observation => observation.sampleId === sampleId && observation.type === type);
  assert(item, `missing recorded ${sampleId} ${type} stage`);
  return item.stageFact;
}

function recordedFrames(raw: unknown, frameRate: number): Array<LunaPreparedFrame & { contextOnly: boolean }> {
  const value = raw as {
    observations?: Array<{ evidenceFrames?: string[] }>;
    boundary?: { evidenceFrames?: string[] };
  };
  const refs = [
    ...(value.observations ?? []).flatMap(item => item.evidenceFrames ?? []),
    ...(value.boundary?.evidenceFrames ?? []),
  ];
  return [...new Set(refs)].map(frameId => {
    const sourceIndex = Number(frameId.slice(1));
    const timeUs = Math.round(sourceIndex * US / frameRate);
    return { sourceIndex, frameId, timeUs, sourcePtsUs: timeUs, contextOnly: false };
  });
}

function currentIdentity(identity: LunaStageCacheIdentity, sampleId: string): LunaStageCacheIdentity {
  return {
    ...identity,
    key: `bounded-uncertainty-${sampleId}-${identity.stage}-${LUNA_PARSER_METHOD}`,
    methods: { ...identity.methods, parser: LUNA_PARSER_METHOD },
  };
}

function replayStages(sampleId: string, filePath: string,
  source: readonly RecordedObservation[] = observations08): LunaBoundaryStages {
  const coarse = recordedFrom(source, sampleId, 'coarse') as LunaCoarseStageFact;
  const head = recordedFrom(source, sampleId, 'head') as LunaEndpointStageFact;
  const tail = recordedFrom(source, sampleId, 'tail') as LunaEndpointStageFact;
  const provider = coarse.provider as LunaProviderSnapshot;
  const timing = coarse.timing;
  const stat = fs.statSync(filePath);
  const calls = { prepare: 0, coarse: 0, head: 0, tail: 0 };

  const identity = (
    input: LunaCoarseStageInput | LunaEndpointStageInput,
    source: LunaStageCacheIdentity,
  ) => {
    const next = currentIdentity(source, sampleId);
    return {
      ...next,
      projectTaskScope: input.projectTaskScope,
      contentFingerprint: input.contentFingerprint,
      videoStream: {
        ...next.videoStream,
        durationUs: input.prepared.timing.durationUs,
      },
    };
  };

  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    async prepareVideo() {
      calls.prepare += 1;
      return {
        source: { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs },
        timing,
        frames: [],
      };
    },
    async locateCoarse(input) {
      calls.coarse += 1;
      return {
        ...coarse,
        timing: input.prepared.timing,
        cacheIdentity: identity(input, coarse.cacheIdentity!),
      };
    },
    async reviewEndpoint(input) {
      const source = input.edge === 'head' ? head : tail;
      if (input.edge === 'head') calls.head += 1;
      else calls.tail += 1;
      const raw = source.response!.raw;
      const parsed = parseLunaEndpointResponse(raw, {
        edge: input.edge,
        durationUs: input.prepared.timing.durationUs,
        frames: recordedFrames(raw, input.prepared.timing.frameRate ?? 60),
        intervalsUs: source.inspectedIntervalsUs,
      });
      return {
        ...source,
        timing: input.prepared.timing,
        candidateUs: input.candidateUs,
        status: parsed.status,
        evidence: parsed.evidence,
        warnings: parsed.warnings,
        corrections: parsed.corrections,
        failure: parsed.failure,
        cacheIdentity: identity(input, source.cacheIdentity!),
      };
    },
    getCalls: () => calls,
  } as LunaBoundaryStages & { getCalls: () => typeof calls };
}

async function replay(sampleId: string, filePath: string,
  source: readonly RecordedObservation[] = observations08) {
  const stages = replayStages(sampleId, filePath, source);
  const controller = new AbortController();
  const result = await runFormulaLunaBoundary({
    projectId: 'bounded-uncertainty-project',
    contentFingerprint: `bounded-${sampleId}`,
    inputFingerprint: `bounded-${sampleId}-input`,
    sourceName: `${sampleId}.mp4`,
    logicalCode: sampleId,
    plannedLine: null,
    durationUs: recordedFrom(source, sampleId, 'coarse').timing.durationUs,
    filePath,
    candidate: { media: { fps: 25 } } as never,
    manualRange: null,
    manualRangeRevision: null,
    manualRangeIssue: null,
    voice: { status: 'no', source: 'manual' },
    speechEntry: null,
    speechConfigured: false,
    speechFailed: false,
    stages,
    existingDecision: null,
    cacheDir: path.join(root, `cache-${sampleId}`),
    signal: controller.signal,
    callStage: operation => operation(controller.signal),
    assertActive: () => {},
    assertCurrent: () => {},
    cachedStageExists: () => false,
  });
  return { result, calls: (stages as unknown as { getCalls: () => Record<string, number> }).getCalls() };
}

try {
  assert.equal(FORMULA_LUNA_FINAL_METHOD, 'formula-luna-binding-final/7');
  const s03File = path.join(root, 'S03.mp4');
  const s04File = path.join(root, 'S04.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=64x64:r=25:d=9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s03File]);
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=64x64:r=25:d=7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s04File]);

  const s03 = await replay('S03', s03File);
  assert.deepEqual([s03.calls.prepare, s03.calls.coarse, s03.calls.head, s03.calls.tail], [1, 1, 1, 1]);
  assert.equal(s03.result.start?.status, 'complete');
  assert.equal(s03.result.end?.status, 'complete');
  assert.equal((s03.result.end as LunaEndpointStageFact).evidence?.endpointUs, 8_703_000);
  assert.deepEqual(s03.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 7_703_000 },
    'S03 must complete at the exact conservative tail edge minus the mandatory one-second inset');
  assert.deepEqual(s03.result.decision.renderRangeUs, { startUs: 1_000_000, endUs: 7_680_000 });
  assert.equal(((s03.result.end as LunaEndpointStageFact).response?.raw as {
    boundary: { decision: string };
  }).boundary.decision, 'uncertain', 'the raw uncertain response must remain on the stage fact');
  assert.deepEqual((s03.result.end as LunaEndpointStageFact).evidence?.uncertaintyUs,
    { startUs: 8_703_000, endUs: 8_903_000 });
  assert.match(s03.result.decision.warnings.join('\n'), /保守/);
  assert.equal(s03.result.decision.facts?.endReview.resolution, 'bounded_uncertainty');
  assert.deepEqual(s03.result.decision.facts?.endReview.uncertaintyUs,
    { startUs: 8_703_000, endUs: 8_903_000 });
  assert.equal(s03.result.decision.facts?.cacheIdentity.method, FORMULA_LUNA_FINAL_METHOD);
  assert.equal(s03.result.decision.facts?.cacheIdentity.methods.parser, LUNA_PARSER_METHOD);
  assert.deepEqual(readAutomaticVideoBoundaryFacts({
    automaticFacts: s03.result.decision.facts,
  }).issues, []);
  assert.deepEqual(videoEffectiveUsableRanges({
    automaticFacts: s03.result.decision.facts!,
    status: 'automatic',
    startUs: 1_000_000,
    endUs: 7_680_000,
    evidence: {
      startReason: '', endReason: '', startEvidence: [], endEvidence: [],
      usedAudioEvidence: false, reviewed: true,
    },
    raw: null,
    corrections: [],
  }), [{ startUs: 1_000_000, endUs: 7_680_000, qualityScore: 1 }]);

  const s04 = await replay('S04', s04File);
  assert.deepEqual([s04.calls.prepare, s04.calls.coarse, s04.calls.head, s04.calls.tail], [1, 1, 1, 1]);
  assert.equal(s04.result.start?.status, 'complete');
  assert.equal(s04.result.end?.status, 'complete');
  assert.equal((s04.result.start as LunaEndpointStageFact).evidence?.endpointUs, 900_000);
  assert.deepEqual(s04.result.decision.finalRangeUs, { startUs: 900_000, endUs: 5_303_000 },
    'S04 的 0.9s 是保守合成的正端点，直接作为正式起幅；出点仍内缩一秒');
  assert.deepEqual(s04.result.decision.renderRangeUs, { startUs: 920_000, endUs: 5_280_000 });
  assert.equal(s04.result.decision.facts?.edges.start.offsetUs, 0,
    '入点内缩只对 0 秒边沿生效，正端点不再叠加');
  assert.equal(((s04.result.start as LunaEndpointStageFact).response?.raw as {
    boundary: { decision: string };
  }).boundary.decision, 'uncertain', 'the raw uncertain head response must remain on the stage fact');
  assert.deepEqual((s04.result.start as LunaEndpointStageFact).evidence?.uncertaintyUs,
    { startUs: 600_000, endUs: 900_000 });
  assert.match(s04.result.decision.warnings.join('\n'), /保守/);
  assert.equal(s04.result.decision.facts?.startReview.resolution, 'bounded_uncertainty');
  assert.deepEqual(s04.result.decision.facts?.startReview.uncertaintyUs,
    { startUs: 600_000, endUs: 900_000 });
  assert.equal(s04.result.decision.facts?.cacheIdentity.methods.parser, LUNA_PARSER_METHOD);
  assert.deepEqual(readAutomaticVideoBoundaryFacts({
    automaticFacts: s04.result.decision.facts,
  }).issues, []);

  const s01Run09 = await replay('S01', s03File, observations09);
  assert.equal(s01Run09.result.decision.status, 'complete');
  assert.deepEqual(s01Run09.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 6_800_000 },
    'S01 keeps its existing range when the reported uncertainty overlaps the observed transition');
  assert.deepEqual(s01Run09.result.decision.renderRangeUs, { startUs: 1_000_000, endUs: 6_800_000 });

  const s03Run09 = await replay('S03', s03File, observations09);
  assert.deepEqual([s03Run09.calls.prepare, s03Run09.calls.coarse, s03Run09.calls.head, s03Run09.calls.tail],
    [1, 1, 1, 1]);
  assert.equal(s03Run09.result.end?.status, 'uncertain');
  assert.equal((s03Run09.result.end as LunaEndpointStageFact).evidence?.endpointUs, null);
  assert.equal(((s03Run09.result.end as LunaEndpointStageFact).response?.raw as {
    boundary: { decision: string };
  }).boundary.decision, 'trim', 'the contradictory raw label remains available for audit');
  assert.equal(s03Run09.result.decision.status, 'needs_evidence');
  assert.equal(s03Run09.result.decision.finalRangeUs, null);
  assert.equal(s03Run09.result.decision.renderRangeUs, null);
  assert.notDeepEqual(s03Run09.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 7_803_000 });
  assert.match(s03Run09.result.decision.pendingReasons.join('\n'), /出点复核/);

  const s03Run10 = await replay('S03', s03File, observations10);
  assert.deepEqual([s03Run10.calls.prepare, s03Run10.calls.coarse, s03Run10.calls.head, s03Run10.calls.tail],
    [1, 1, 1, 1]);
  assert.equal((s03Run10.result.end as LunaEndpointStageFact).evidence?.endpointUs, 8_703_000,
    'the observed uncertain segment is narrower than the reported interval; use its start for the tail');
  assert.deepEqual(s03Run10.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 7_703_000 });
  assert.deepEqual(s03Run10.result.decision.renderRangeUs, { startUs: 1_000_000, endUs: 7_680_000 });
  assert.deepEqual((s03Run10.result.end as LunaEndpointStageFact).evidence?.uncertaintyUs,
    { startUs: 8_703_000, endUs: 8_903_000 },
    'the raw reported interval remains distinct from the narrower observed uncertain segment');
  assert.match(s03Run10.result.decision.warnings.join('\n'), /8\.703/);
  assert.match(s03Run10.result.decision.warnings.join('\n'), /8\.903/);
  assert.equal(s03Run10.result.decision.facts?.endReview.resolution, 'bounded_uncertainty');

  const s01Run10 = await replay('S01', s03File, observations10);
  assert.equal(s01Run10.result.decision.status, 'complete');
  assert.deepEqual(s01Run10.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 6_703_000 },
    'a quantized observed uncertain segment inside the reported interval resolves conservatively');
  assert.deepEqual(s01Run10.result.decision.renderRangeUs, { startUs: 1_000_000, endUs: 6_680_000 });

  const s01Run11 = await replay('S01', s03File, observations11);
  assert.equal(s01Run11.result.decision.status, 'complete');
  assert.equal((s01Run11.result.end as LunaEndpointStageFact).evidence?.resolution, 'observed_formal_edge');
  assert.equal((s01Run11.result.end as LunaEndpointStageFact).evidence?.endpointUs, 7_700_000);
  assert.deepEqual(s01Run11.result.decision.finalRangeUs, { startUs: 1_000_000, endUs: 6_700_000 },
    'a live uncertain review with observed formal→release resolves at the formal end');
  assert.deepEqual(s01Run11.result.decision.renderRangeUs, { startUs: 1_000_000, endUs: 6_680_000 });

  const s03Run11 = await replay('S03', s03File, observations11);
  assert.equal(s03Run11.result.decision.status, 'complete');
  assert.equal((s03Run11.result.start as LunaEndpointStageFact).evidence?.resolution, 'observed_formal_edge');
  assert.equal((s03Run11.result.start as LunaEndpointStageFact).evidence?.endpointUs, 1_500_000);
  assert.equal((s03Run11.result.end as LunaEndpointStageFact).evidence?.resolution, 'observed_formal_edge');
  assert.equal((s03Run11.result.end as LunaEndpointStageFact).evidence?.endpointUs, 8_803_000);
  assert.deepEqual(s03Run11.result.decision.finalRangeUs, { startUs: 1_500_000, endUs: 7_803_000 },
    '观察到的 formal 起点是正时间点，直接作为正式起幅；出点仍内缩一秒');
  assert.deepEqual(s03Run11.result.decision.renderRangeUs, { startUs: 1_520_000, endUs: 7_800_000 });

  console.log('luna formal edge: run 08–11 bounded/observed edge replays passed');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
