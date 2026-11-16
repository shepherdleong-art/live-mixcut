import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import Database from 'better-sqlite3';

const US = 1_000_000;
const experimentRoot = path.resolve(
  process.env.LUNA08_EXPERIMENT_ROOT
    ?? 'I:/实拍混剪工作台-PUIKIN/outputs/verification/luna-boundary-refinement',
);
const productionDbPath = path.resolve(
  process.env.LUNA08_PRODUCTION_DB ?? 'I:/LiveMixcutData/data/workbench.db',
);
const productionDataRoot = path.resolve(
  process.env.LUNA08_PRODUCTION_DATA_ROOT ?? 'I:/LiveMixcutData',
);
const outputRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const frozenRoot = path.join(outputRoot, 'frozen');
const generatedAt = new Date().toISOString();

const expected = {
  S01: {
    exact: [1_000_000, 6_800_000], render: [1_000_000, 6_800_000], frames: 145,
    route: 'non_speech_visual_inset',
  },
  S02: {
    exact: [1_000_000, 6_550_000], render: [1_000_000, 6_520_000], frames: 138,
    route: 'non_speech_visual_inset',
  },
  S03: {
    exact: [1_000_000, 7_800_000], render: [1_000_000, 7_800_000], frames: 170,
    route: 'non_speech_visual_inset',
  },
  S04: {
    exact: [1_000_000, 5_500_000], render: [1_000_000, 5_480_000], frames: 112,
    route: 'non_speech_visual_inset',
  },
  S05: {
    exact: [2_510_000, 6_310_000], render: [2_520_000, 6_280_000], frames: 94,
    route: 'speech_asr',
  },
  S06: {
    exact: [2_080_000, 5_120_000], render: [2_080_000, 5_120_000], frames: 76,
    route: 'speech_asr',
  },
  S07: {
    exact: [1_640_000, 5_400_000], render: [1_640_000, 5_400_000], frames: 94,
    route: 'speech_asr',
  },
} as const;

interface SourceSample {
  sampleId: keyof typeof expected;
  sourcePath: string;
  sourceStat: { size: number; mtimeNs: number };
  videoDurationSec: number;
  coarseFrames: Array<{ file: string; sha256: string }>;
  denseFrames: Array<{ file: string; sha256: string }>;
  speechReference: unknown;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(filePath), new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback();
    },
  }));
  return hash.digest('hex');
}

function mtimeNs(stat: fs.BigIntStats): number {
  return Number(stat.mtimeNs);
}

function range(startUs: number, endUs: number) {
  return { startUs, endUs };
}

function valueOrNull<T>(value: T | undefined | null): T | null {
  return value ?? null;
}

function managedAbsolutePath(locationJson: string): string | null {
  try {
    const location = JSON.parse(locationJson) as { kind?: string; relativePath?: string };
    return location.kind === 'managed' && location.relativePath
      ? path.resolve(productionDataRoot, location.relativePath) : null;
  } catch {
    return null;
  }
}

function linkedAbsolutePath(locationJson: string): string | null {
  try {
    const location = JSON.parse(locationJson) as { kind?: string; absolutePath?: string };
    return location.kind === 'linked' && location.absolutePath
      ? path.resolve(location.absolutePath) : null;
  } catch {
    return null;
  }
}

function comparablePath(value: string): string {
  return path.resolve(value).replaceAll('/', '\\').toLowerCase();
}

async function main(): Promise<void> {
  fs.mkdirSync(frozenRoot, { recursive: true });
  const samples = readJson<SourceSample[]>(path.join(experimentRoot, 'samples.json'));
  const references = readJson<{
    sourceReferencePath: string;
    sourceReferenceTextSha256: string;
    samples: Record<string, Record<string, unknown>>;
  }>(path.join(experimentRoot, 'references.json'));
  const summary = readJson<{
    rows: Array<Record<string, number | string | boolean | null>>;
  }>(path.join(experimentRoot, 'summary.json'));
  const trim = readJson<{
    version: string;
    trimEachEndSec: number;
    minimumFullOutputFrames: number;
    outputFps: number;
    newModelCalls: number;
    newTranscriptionCalls: number;
    samples: Array<Record<string, unknown>>;
  }>(path.join(experimentRoot, 'trim-comparison.json'));
  const speech = readJson<{
    version: string;
    marginUs: number;
    newModelCalls: number;
    newTranscriptionCalls: number;
    samples: Array<Record<string, unknown>>;
  }>(path.join(experimentRoot, 'speech-comparison.json'));
  const validation = readJson<Record<string, unknown>>(path.join(experimentRoot, 'validation.json'));

  const sourceManifest: Array<Record<string, unknown>> = [];
  const replaySamples: Array<Record<string, unknown>> = [];
  let sourceBytesHashed = 0;
  const frameVerification = {
    coarse: { checked: 0, matched: 0, mismatched: 0, missing: 0 },
    dense: { checked: 0, matched: 0, mismatched: 0, missing: 0 },
  };

  const speechComparisonById = new Map(
    speech.samples.map(item => [String(item.sampleId), item]),
  );

  for (const sample of samples) {
    const sampleExpected = expected[sample.sampleId];
    if (!sampleExpected) throw new Error(`unexpected sample ${sample.sampleId}`);
    const source = path.resolve(sample.sourcePath);
    if (!fs.existsSync(source)) throw new Error(`source missing: ${sample.sampleId}`);
    const before = fs.statSync(source, { bigint: true });
    if (!before.isFile()) throw new Error(`source is not a file: ${sample.sampleId}`);
    const beforeSize = Number(before.size);
    const beforeMtimeNs = mtimeNs(before);
    if (beforeSize !== sample.sourceStat.size || beforeMtimeNs !== sample.sourceStat.mtimeNs) {
      throw new Error(`${sample.sampleId} source identity differs from frozen experiment`);
    }
    const sourceSha256 = await sha256File(source);
    const after = fs.statSync(source, { bigint: true });
    if (Number(after.size) !== beforeSize || mtimeNs(after) !== beforeMtimeNs) {
      throw new Error(`${sample.sampleId} changed while hashing`);
    }
    sourceBytesHashed += beforeSize;
    const sourceMode = sample.sourcePath.toLowerCase().includes('livemixcutdata')
      ? 'managed' : 'linked';
    sourceManifest.push({
      sampleId: sample.sampleId,
      sourcePath: sample.sourcePath,
      sourceMode,
      size: beforeSize,
      mtimeNs: beforeMtimeNs,
      sha256: sourceSha256,
      videoDurationUs: Math.round(sample.videoDurationSec * US),
      sourceStatMatchesFrozenExperiment: true,
      sourceUnchangedDuringHash: true,
    });

    const frameGroups: Array<['coarse' | 'dense', SourceSample['coarseFrames']]> = [
      ['coarse', sample.coarseFrames],
      ['dense', sample.denseFrames],
    ];
    for (const [kind, frames] of frameGroups) {
      for (const frame of frames) {
        frameVerification[kind].checked += 1;
        if (!fs.existsSync(frame.file)) {
          frameVerification[kind].missing += 1;
          continue;
        }
        if (await sha256File(frame.file) === frame.sha256) frameVerification[kind].matched += 1;
        else frameVerification[kind].mismatched += 1;
      }
    }

    const row = summary.rows.find(item => item.sampleId === sample.sampleId);
    if (!row) throw new Error(`missing summary row ${sample.sampleId}`);
    const isSpeech = sample.sampleId === 'S05' || sample.sampleId === 'S06'
      || sample.sampleId === 'S07';
    const speechSample = speechComparisonById.get(sample.sampleId);
    if (isSpeech && !speechSample) throw new Error(`missing speech sample ${sample.sampleId}`);
    const speechReference = sample.speechReference as {
      status: 'transcribed' | 'no_speech' | 'no_audio_stream';
      text: string;
      words: Array<{ text: string; startSec: number; endSec: number }>;
    };
    const coarseInSec = Number(row.coarseInSec);
    const coarseOutSec = Number(row.coarseOutSec);
    const refinedInSec = Number(row.refinedInSec);
    const refinedOutSec = Number(row.refinedOutSec);
    replaySamples.push({
      sampleId: sample.sampleId,
      durationUs: Math.round(sample.videoDurationSec * US),
      frameRate: null,
      variableFrameRate: null,
      voice: isSpeech ? 'yes' : 'no',
      plannedLine: typeof speechSample?.plannedLine === 'string' ? speechSample.plannedLine : null,
      coarseRangeUs: range(Math.round(coarseInSec * US), Math.round(coarseOutSec * US)),
      startEndpointUs: Math.round(refinedInSec * US),
      endEndpointUs: Math.round(refinedOutSec * US),
      speech: {
        status: speechReference.status,
        text: speechReference.text,
        words: speechReference.words.map(word => ({
          text: word.text,
          startUs: Math.round(word.startSec * US),
          endUs: Math.round(word.endSec * US),
        })),
      },
      expected: {
        exactRangeUs: range(sampleExpected.exact[0], sampleExpected.exact[1]),
        renderRangeUs: range(sampleExpected.render[0], sampleExpected.render[1]),
        fullOutputFrames: sampleExpected.frames,
        route: sampleExpected.route,
      },
    });
  }

  const frozenReferences: Record<string, unknown> = {
    version: 'luna08-human-references/1',
    generatedAt,
    humanReferenceCount: 0,
    sourceExperimentReferenceSha256: references.sourceReferenceTextSha256,
    rule: 'Only existing saved human ranges are human ground truth. Provisional observations and ASR/report inferences are not labels.',
    samples: {},
  };
  const humanReferenceEntries: Array<Record<string, unknown>> = [];
  for (const sample of samples) {
    const record = references.samples[sample.sampleId] ?? {};
    const humanRanges = Array.isArray(record.humanSavedRanges) ? record.humanSavedRanges : [];
    const humanRange = humanRanges.length ? humanRanges[0] as { inSec: number; outSec: number } : null;
    if (humanRange) {
      humanReferenceEntries.push({
        sampleId: sample.sampleId,
        inSec: humanRange.inSec,
        outSec: humanRange.outSec,
        recordId: record.humanSavedRangeRecordId ?? null,
        savedAt: record.humanSavedAt ?? null,
      });
    }
    (frozenReferences.samples as Record<string, unknown>)[sample.sampleId] = {
      sampleId: sample.sampleId,
      humanRange: humanRange ? {
        inUs: Math.round(humanRange.inSec * US),
        outUs: Math.round(humanRange.outSec * US),
        recordId: record.humanSavedRangeRecordId ?? null,
        savedAt: record.humanSavedAt ?? null,
      } : null,
      provisionalEvidence: {
        cameraObservation: valueOrNull(record.cameraObservation as string | undefined),
        observationSource: valueOrNull(record.observationSource as string | undefined),
        ambiguous: record.ambiguous ?? null,
        isHumanGroundTruth: false,
      },
    };
  }
  (frozenReferences as { humanReferenceCount: number }).humanReferenceCount = humanReferenceEntries.length;
  (frozenReferences as { humanReferenceSamples: unknown }).humanReferenceSamples = humanReferenceEntries;

  const db = new Database(productionDbPath, { readonly: true });
  const assetRows = db.prepare(`SELECT a.id,a.projectId,a.locationJson,a.contentFingerprint,a.mediaJson,
    s.locationJson AS sourceLocationJson FROM live_mixcut_assets a
    LEFT JOIN live_mixcut_asset_sources s ON s.assetId=a.id
    WHERE a.mediaKind='video'`).all() as Array<{
      id: string; projectId: string; locationJson: string; contentFingerprint: string;
      mediaJson: string; sourceLocationJson: string | null;
    }>;
  const pathToAsset = new Map<string, typeof assetRows[number]>();
  for (const row of assetRows) {
    for (const locationJson of [row.locationJson, row.sourceLocationJson]) {
      if (!locationJson) continue;
      const absolutePath = linkedAbsolutePath(locationJson) ?? managedAbsolutePath(locationJson);
      if (absolutePath) pathToAsset.set(comparablePath(absolutePath), row);
    }
  }
  const asrManifest: Array<Record<string, unknown>> = [];
  for (const sample of samples) {
    const sourcePath = comparablePath(sample.sourcePath);
    const asset = pathToAsset.get(sourcePath);
    const matchingCaches = asset ? db.prepare(`SELECT id,projectId,contentFingerprint,serviceIdentityJson,
      mediaDurationUs,status,transcriptJson,createdAt FROM live_mixcut_formula_source_speech_cache
      WHERE projectId=? AND contentFingerprint=? ORDER BY createdAt,id`)
      .all(asset.projectId, asset.contentFingerprint) as Array<Record<string, unknown>> : [];
    const sampleSpeech = sample.speechReference as { text?: string };
    const caches = matchingCaches.filter(cache => {
      try {
        return JSON.parse(String(cache.transcriptJson)).text === (sampleSpeech.text ?? '');
      } catch {
        return false;
      }
    });
    asrManifest.push({
      sampleId: sample.sampleId,
      sourcePath: sample.sourcePath,
      assetId: asset?.id ?? null,
      projectId: asset?.projectId ?? null,
      contentFingerprint: asset?.contentFingerprint ?? null,
      cacheMatches: caches.length,
      caches: caches.map(cache => ({
        id: cache.id,
        projectId: cache.projectId,
        contentFingerprint: cache.contentFingerprint,
        serviceIdentityJson: cache.serviceIdentityJson,
        serviceIdentitySha256: sha256Text(String(cache.serviceIdentityJson)),
        mediaDurationUs: cache.mediaDurationUs,
        status: cache.status,
        transcriptJson: JSON.parse(String(cache.transcriptJson)),
        transcriptSha256: sha256Text(String(cache.transcriptJson)),
        createdAt: cache.createdAt,
      })),
      frozenSpeechReferenceSha256: sha256Text(JSON.stringify(sample.speechReference)),
    });
  }

  const providerRows = db.prepare(`SELECT id,name,type,apiStyle,baseUrl,model,enabled,supportsVision,
    executionScope,(length(apiKey)>0) AS hasDatabaseKey,keyEnv FROM script_providers ORDER BY id`).all();
  const asrProviderRows = db.prepare(`SELECT id,name,type,baseUrl,keyEnv,resourceId,model,enabled
    FROM live_mixcut_asr_providers ORDER BY id`).all();
  db.close();

  const artifactFiles = new Set<string>([
    'samples.json', 'references.json', 'summary.json', 'trim-comparison.json',
    'speech-comparison.json', 'validation.json', 'experiment-prompts.md',
    'report.md', 'trim-report.md', 'speech-report.md', 'index.html', 'comparison.csv',
  ]);
  for (const sample of samples) {
    const sampleDir = path.join(experimentRoot, sample.sampleId);
    if (!fs.existsSync(sampleDir)) continue;
    for (const file of fs.readdirSync(sampleDir)) {
      if (/\.(json|mp4|jpg)$/i.test(file)) artifactFiles.add(`${sample.sampleId}/${file}`);
    }
  }
  const artifacts: Array<Record<string, unknown>> = [];
  for (const relativePath of [...artifactFiles].sort()) {
    const filePath = path.join(experimentRoot, relativePath);
    if (!fs.existsSync(filePath)) continue;
    const stat = fs.statSync(filePath);
    artifacts.push({
      relativePath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256: await sha256File(filePath),
    });
  }
  const promptArtifacts = artifacts.filter(item => /(?:prompt|\.request\.json$)/i.test(String(item.relativePath)));
  const stageArtifacts = artifacts.filter(item => /(?:\.request\.json$|\.result\.json$|selected.*\.json$|trim-range\.json$|speech-range\.json$)/i.test(String(item.relativePath)));

  const methodFiles = [
    'lib/media-core/luna-boundary/contracts.ts',
    'lib/media-core/luna-boundary/prompts.ts',
    'lib/media-core/luna-boundary/sampling.ts',
    'lib/media-core/luna-boundary/motion.ts',
    'lib/media-core/luna-boundary/parsing.ts',
    'lib/media-core/luna-boundary/service.ts',
    'lib/live-mixcut/formula/effective-boundary-decision.ts',
    'lib/live-mixcut/source-speech-clean.ts',
    'lib/live-mixcut/formula/speech-cache.ts',
    'lib/media-core/render-contract.ts',
  ];
  const methodHashes = [];
  for (const file of methodFiles) {
    methodHashes.push({ path: file, sha256: await sha256File(path.resolve(file)) });
  }

  const versionManifest = {
    version: 'luna08-version-manifest/1',
    generatedAt,
    git: {
      branch: process.env.LUNA08_GIT_BRANCH ?? null,
      commit: process.env.LUNA08_GIT_COMMIT ?? null,
      baseCommit: process.env.LUNA08_BASE_COMMIT ?? null,
    },
    experiment: {
      root: experimentRoot,
      modelAlias: 'GPT-5-6-Luna-Standard',
      modelIdentityScope: 'configured and returned alias, not underlying weights',
      coarse: 'luna-coarse/1',
      endpointReview: 'luna-edge-review/1',
      coarsePrompt: 'luna-coarse-prompt/1',
      endpointPrompt: 'luna-edge-prompt/1',
      sampling: 'luna-boundary-sampling/1',
      motion: 'luna-motion-block-ransac-partial-affine/1',
      parser: 'luna-boundary-parser/1',
      asrRange: speech.version,
      asrMarginUs: speech.marginUs,
      trimRule: trim.version,
      trimEachEndSec: trim.trimEachEndSec,
      outputFps: trim.outputFps,
      minimumFullOutputFrames: trim.minimumFullOutputFrames,
      newModelCallsDuringHistoricalTrim: trim.newModelCalls,
      newTranscriptionCallsDuringHistoricalTrim: trim.newTranscriptionCalls,
      acceptedAnalysisCalls: validation.acceptedAnalysisCalls ?? null,
      verifiedPromptHashes: validation.verifiedPromptHashes ?? null,
      verifiedFrameHashes: validation.verifiedFrameHashes ?? null,
    },
    configuredProviders: providerRows,
    configuredAsrProviders: asrProviderRows,
    methodFileHashes: methodHashes,
    promptArtifacts,
    stageArtifacts,
    allArtifactHashes: artifacts,
  };

  const replayInputs = {
    version: 'luna08-replay-inputs/1',
    generatedAt,
    sourceExperiment: experimentRoot,
    samples: replaySamples,
  };

  writeJson(path.join(frozenRoot, 'source-media.frozen.json'), {
    version: 'luna08-source-media/1',
    generatedAt,
    sourceBytesHashed,
    sampleCount: sourceManifest.length,
    samples: sourceManifest,
  });
  writeJson(path.join(frozenRoot, 'asr-caches.frozen.json'), {
    version: 'luna08-asr-caches/1',
    generatedAt,
    productionDbPath,
    samples: asrManifest,
  });
  writeJson(path.join(frozenRoot, 'references.frozen.json'), frozenReferences);
  writeJson(path.join(frozenRoot, 'version-manifest.json'), versionManifest);
  writeJson(path.join(frozenRoot, 'experiment-artifacts.frozen.json'), {
    version: 'luna08-experiment-artifacts/1',
    generatedAt,
    experimentRoot,
    frameVerification,
    artifacts,
  });
  writeJson(path.join(frozenRoot, 'replay-inputs.json'), replayInputs);
  writeJson(path.join(frozenRoot, 'freeze-summary.json'), {
    version: 'luna08-freeze-summary/1',
    generatedAt,
    experiment: {
      frozenSamples: samples.map(sample => sample.sampleId),
      validation: validation.status ?? null,
      frozenReferenceTextSha256: validation.frozenReferenceTextSha256 ?? null,
    },
    originalMedia: {
      count: sourceManifest.length,
      bytesHashed: sourceBytesHashed,
      allStatsMatched: sourceManifest.every(item => item.sourceStatMatchesFrozenExperiment),
      allUnchangedDuringHash: sourceManifest.every(item => item.sourceUnchangedDuringHash),
      sha256: Object.fromEntries(sourceManifest.map(item => [item.sampleId, item.sha256])),
    },
    asr: {
      samplesWithMatchingCache: asrManifest.filter(item => Number(item.cacheMatches) > 0).length,
      totalMatchingCaches: asrManifest.reduce((sum, item) => sum + Number(item.cacheMatches), 0),
    },
    prompts: {
      artifactsHashed: promptArtifacts.length,
      stageArtifactsHashed: stageArtifacts.length,
    },
    frames: frameVerification,
    humanReferences: {
      count: humanReferenceEntries.length,
      entries: humanReferenceEntries,
    },
  });

  console.log(JSON.stringify({
    outputRoot,
    sourceSamples: sourceManifest.length,
    sourceBytesHashed,
    asrSamplesWithCache: asrManifest.filter(item => Number(item.cacheMatches) > 0).length,
    humanReferences: humanReferenceEntries.length,
    artifactsHashed: artifacts.length,
    frames: frameVerification,
  }, null, 2));
}

await main();
