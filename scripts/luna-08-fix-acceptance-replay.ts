import fs from 'node:fs';
import path from 'node:path';
import {
  decideLunaMaterialBoundary,
  type EffectiveBoundarySpeech,
  type LunaMaterialBoundaryDecision,
} from '../lib/live-mixcut/formula/effective-boundary-decision.ts';
import type {
  VideoAutomaticBoundaryFacts,
} from '../lib/media-core/effective-boundary-policy.ts';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const outputRoot = path.join(
  evidenceRoot,
  'real-run',
  process.env.LUNA08_REAL_RUN_OUTPUT_NAME ?? 'authorized-luna08-20261117-08',
);

type AutomaticFacts = VideoAutomaticBoundaryFacts;

interface ReadbackItem {
  sampleId: string;
  automaticFacts: AutomaticFacts | null;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function factsFor(runId: string, sampleId: string): AutomaticFacts {
  const readback = readJson<{ items: ReadbackItem[] }>(
    path.join(evidenceRoot, 'real-run', `authorized-${runId}`, 'readback.json'),
  );
  const item = readback.items.find(candidate => candidate.sampleId === sampleId);
  if (!item?.automaticFacts) throw new Error(`missing ${sampleId} automatic facts in ${runId}`);
  return item.automaticFacts;
}

function replay(facts: AutomaticFacts, promptMethod: string, parserMethod: string): LunaMaterialBoundaryDecision {
  const speech = facts.audio.status === 'transcribed'
    ? {
      status: 'transcribed' as const,
      text: '',
      words: [],
      reference: facts.asr.reference,
    }
    : { status: facts.audio.status } satisfies EffectiveBoundarySpeech;
  const coarseRange = facts.coarseLocation.rangeUs;
  if (!coarseRange) throw new Error('expected a coarse range for acceptance replay');
  return decideLunaMaterialBoundary({
    manualRange: null,
    manualRangeRevision: null,
    voice: {
      status: facts.bindingInputs.speechType === 'speech' ? 'yes'
        : facts.bindingInputs.speechType === 'non_speech' ? 'no' : 'unknown',
      source: facts.bindingInputs.speechTypeSource,
    },
    plannedLine: facts.bindingInputs.plannedLine,
    speech,
    videoStream: {
      startUs: facts.cacheIdentity.videoStream.startUs,
      endUs: facts.cacheIdentity.videoStream.endUs,
      durationUs: facts.cacheIdentity.videoStream.durationUs,
      frameRate: facts.cacheIdentity.videoStream.frameRate,
      variableFrameRate: facts.cacheIdentity.videoStream.variableFrameRate,
    },
    cacheIdentity: {
      method: 'automatic-boundary-evidence/1',
      projectTaskScope: 'project:luna08-fix-acceptance-replay',
      contentFingerprint: facts.cacheIdentity.contentFingerprint,
      provider: facts.cacheIdentity.provider,
      methods: {
        coarse: facts.cacheIdentity.methods.coarse,
        startReview: facts.cacheIdentity.methods.startReview,
        endReview: facts.cacheIdentity.methods.endReview,
        prompt: promptMethod,
        sampling: facts.cacheIdentity.methods.sampling,
        motion: facts.cacheIdentity.methods.motion,
        parser: parserMethod,
        asr: facts.cacheIdentity.methods.asr,
      },
    },
    coarseLocation: facts.coarseLocation,
    startReview: facts.startReview,
    endReview: facts.endReview,
  });
}

function safeDecision(decision: LunaMaterialBoundaryDecision) {
  return {
    status: decision.status,
    route: decision.route,
    reviewedRangeUs: decision.reviewedRangeUs,
    finalRangeUs: decision.finalRangeUs,
    renderRangeUs: decision.renderRangeUs,
    pendingReasons: decision.pendingReasons,
    warnings: decision.warnings,
    facts: decision.facts
      ? {
        status: decision.facts.status,
        coarseLocation: decision.facts.coarseLocation,
        startReview: decision.facts.startReview,
        endReview: decision.facts.endReview,
        reviewedRangeUs: decision.facts.reviewedRangeUs,
        edges: decision.facts.edges,
        finalRangeUs: decision.facts.finalRangeUs,
        renderRangeUs: decision.facts.renderRangeUs,
        pendingReasons: decision.facts.pendingReasons,
        warnings: decision.facts.warnings,
      }
      : null,
  };
}

const s02Source = factsFor('luna08-20261117-07', 'S02');
const s02Decision = replay(s02Source, 'luna-edge-prompt/2', 'luna-boundary-parser/2');
const s02RawHeadUs = s02Source.startReview.endpointUs;
const s02GuardWarning = s02Decision.warnings.find(message => message.includes('未超过强制 1 秒内缩')) ?? null;
const s02Result = {
  sourceRun: 'luna08-20261117-07',
  rawHeadEndpointUs: s02RawHeadUs,
  rawEndEndpointUs: s02Source.endReview.endpointUs,
  finalStartUs: s02Decision.finalRangeUs?.startUs ?? null,
  guardWarning: s02GuardWarning,
  decision: safeDecision(s02Decision),
  checks: {
    rawHeadRemained800ms: s02RawHeadUs === 800_000,
    finalStartIs1000ms: s02Decision.finalRangeUs?.startUs === 1_000_000,
    rawHeadPreservedInFacts: s02Decision.facts?.startReview.endpointUs === 800_000,
    guardWarningPresent: Boolean(s02GuardWarning),
  },
};

let s03Result: Record<string, unknown>;
try {
  const s03Source = factsFor('luna08-20261117-08', 'S03');
  const s03Decision = replay(s03Source, 'luna-edge-prompt/2', 'luna-boundary-parser/2');
  s03Result = {
    sourceRun: 'luna08-20261117-08',
    headReviewStatus: s03Source.startReview.status,
    headRawEndpointUs: s03Source.startReview.endpointUs,
    tailReviewStatus: s03Source.endReview.status,
    tailRawEndpointUs: s03Source.endReview.endpointUs,
    tailMessage: s03Source.endReview.message,
    decision: safeDecision(s03Decision),
    checks: {
      bothReviewStagesPresent: Boolean(s03Source.startReview.method && s03Source.endReview.method),
      failedClosedWithoutRange: s03Decision.status === 'needs_evidence'
        && s03Decision.finalRangeUs === null
        && s03Decision.renderRangeUs === null,
    },
  };
} catch (error) {
  s03Result = {
    sourceRun: 'luna08-20261117-08',
    error: error instanceof Error ? error.message : String(error),
  };
}

const output = {
  version: 'luna08-fix-acceptance-replay/1',
  generatedAt: new Date().toISOString(),
  networkCalls: 0,
  purpose: 'Deterministic current-decision replay of actual prior stage facts; no provider, ASR, human range, or new source input.',
  s02RedundantHeadTrim: s02Result,
  s03ProvisionalRange: s03Result,
};
writeJson(path.join(outputRoot, 'fix-acceptance-replay.json'), output);
console.log(JSON.stringify(output, null, 2));
