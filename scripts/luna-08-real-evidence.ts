import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import Database from 'better-sqlite3';

const US = 1_000_000;
const FPS = 25;
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const runId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-07';
const runRoot = process.env.LUNA08_RUN_EVIDENCE_ROOT
  ? path.resolve(process.env.LUNA08_RUN_EVIDENCE_ROOT)
  : path.join(evidenceRoot, 'real-run', `authorized-${runId}`);
const sourceFrozenPath = path.join(evidenceRoot, 'frozen/source-media.frozen.json');
const replayInputPath = path.join(evidenceRoot, 'frozen/replay-inputs.json');
const replayResultPath = path.join(evidenceRoot, 'replay/results.json');
const referencesPath = path.join(evidenceRoot, 'frozen/references.frozen.json');

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface HumanRange {
  inUs: number;
  outUs: number;
  recordId: string;
  savedAt: string;
}

interface SourceFrozenSample {
  sampleId: string;
  sourcePath: string;
  size: number;
  mtimeNs: number;
  sha256: string;
  videoDurationUs: number;
}

interface ReplaySample {
  sampleId: string;
  durationUs: number;
  voice: 'yes' | 'no';
  coarseRangeUs: RangeUs;
  speech: { status: string; text: string; words: Array<{ text: string; startUs: number; endUs: number }> } | null;
}

interface ReplayResultSample {
  sampleId: string;
  route: string;
  reviewedRangeUs: RangeUs | null;
  finalRangeUs: RangeUs;
  renderRangeUs: RangeUs;
  fullOutputFrames: number;
}

interface ReplayResultRow {
  sampleId: string;
  humanReference: { inUs: number; outUs: number } | null;
  metrics: Record<string, ReturnType<typeof rangeMetrics>> | null;
}

interface RunJson {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  project: { id: string; name: string; batchId: string };
  isolatedDb: { path: string };
  productionDb: {
    path: string;
    sha256Before: string;
    sha256After: string;
    unchanged: boolean;
    filesBefore: Record<string, { sha256: string | null }>;
    filesAfter: Record<string, { sha256: string | null }>;
  };
  destinations: Record<string, unknown>;
  provider: { providerId: string; providerName: string; model: string; executionScope: string };
  speechService: { configured: boolean; identity: Record<string, unknown> };
  calls: Record<string, unknown>;
  sourceVerificationBefore: Array<{ sampleId: string; sha256Unchanged: boolean; mtimeUnchanged: boolean; sizeUnchanged: boolean }>;
  sourceVerificationAfter: Array<{ sampleId: string; sha256Unchanged: boolean; mtimeUnchanged: boolean; sizeUnchanged: boolean }>;
  previews: Array<{
    sampleId: string;
    kind: 'exact' | 'render';
    range: RangeUs;
    file: string;
    sha256: string;
    fullDecodePassed: boolean;
  }>;
}

interface NetworkCall {
  kind: string;
  method: string;
  httpStatus: number | null;
  durationMs: number;
  responseModel?: string | null;
  usage?: Record<string, number> | null;
}

interface AutomaticFacts {
  status?: string;
  route?: string;
  coarseLocation?: { status?: string; rangeUs?: RangeUs | null };
  reviewedRangeUs?: RangeUs | null;
  finalRangeUs?: RangeUs | null;
  renderRangeUs?: RangeUs | null;
  cacheIdentity?: { videoStream?: { durationUs?: number } };
}

interface StageObservation {
  type: string;
  sampleId: string;
  durationMs: number;
  status: string | null;
  error: string | null;
  stageFact: {
    status?: string;
    warnings?: string[];
    corrections?: string[];
    failure?: { code: string; message: string } | null;
    response?: { raw?: unknown; metadata?: { responseModel?: string | null; requestId?: string | null } };
    evidence?: {
      summary?: string;
      decision?: string;
      reason?: string;
      riskOfDiscardingFormal?: string;
      uncertaintyUs?: { startUs: number; endUs: number } | null;
      rangeUs?: { startUs: number; endUs: number } | null;
    } | null;
  } | null;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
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

function rangeMetrics(actual: RangeUs | null, human: HumanRange | null) {
  if (!actual || !human) return null;
  const inSignedErrorSec = (actual.startUs - human.inUs) / US;
  const outSignedErrorSec = (actual.endUs - human.outUs) / US;
  return {
    inSignedErrorSec,
    outSignedErrorSec,
    inAbsoluteErrorSec: Math.abs(inSignedErrorSec),
    outAbsoluteErrorSec: Math.abs(outSignedErrorSec),
    endpointMeanAbsoluteErrorSec: (Math.abs(inSignedErrorSec) + Math.abs(outSignedErrorSec)) / 2,
    headResidueSec: Math.max(0, human.inUs - actual.startUs) / US,
    tailResidueSec: Math.max(0, actual.endUs - human.outUs) / US,
    falseHeadTrimSec: Math.max(0, actual.startUs - human.inUs) / US,
    falseTailTrimSec: Math.max(0, human.outUs - actual.endUs) / US,
  };
}

function countFullOutputFrames(range: RangeUs): number {
  return Math.floor(range.endUs * FPS / US) - Math.ceil(range.startUs * FPS / US);
}

function textContent(value: string): string {
  return value.normalize('NFKC').replace(/[\s，。！？；：、!?,;:…“”‘’"'（）()【】\[\]]/gu, '').toLowerCase();
}

function wordsEqual(
  left: Array<{ text: string; startUs: number; endUs: number }> | undefined,
  right: Array<{ text: string; startUs: number; endUs: number }> | undefined,
): boolean {
  return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
}

function probeMedia(filePath: string): {
  formatDurationUs: number | null;
  videoDurationUs: number | null;
  audioDurationUs: number | null;
} {
  const text = execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', filePath,
  ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const payload = JSON.parse(text) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; duration?: string }>;
  };
  const secondsToUs = (value: string | undefined): number | null => {
    if (value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * US) : null;
  };
  return {
    formatDurationUs: secondsToUs(payload.format?.duration),
    videoDurationUs: secondsToUs(payload.streams?.find(stream => stream.codec_type === 'video')?.duration),
    audioDurationUs: secondsToUs(payload.streams?.find(stream => stream.codec_type === 'audio')?.duration),
  };
}

function fullDecode(filePath: string): { passed: boolean; error: string | null } {
  const run = spawnSync('ffmpeg', ['-v', 'error', '-i', filePath, '-map', '0', '-f', 'null', '-'], {
    encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
  });
  return {
    passed: run.status === 0,
    error: run.status === 0 ? null : (run.stderr || run.stdout || run.error?.message || 'decode failed').trim(),
  };
}

function firstFrameSsim(sourcePath: string, previewPath: string, startUs: number): number | null {
  const run = spawnSync('ffmpeg', [
    '-hide_banner', '-ss', (startUs / US).toFixed(6), '-i', sourcePath, '-i', previewPath,
    '-filter_complex',
    '[0:v]trim=start_frame=0:end_frame=1,scale=320:180:force_original_aspect_ratio=decrease,'
      + 'pad=320:180:(ow-iw)/2:(oh-ih)/2,format=gray,setpts=PTS-STARTPTS[a];'
      + '[1:v]trim=start_frame=0:end_frame=1,scale=320:180:force_original_aspect_ratio=decrease,'
      + 'pad=320:180:(ow-iw)/2:(oh-ih)/2,format=gray,setpts=PTS-STARTPTS[b];'
      + '[a][b]ssim',
    '-frames:v', '1', '-f', 'null', '-',
  ], { encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  const match = /All:([0-9.]+)/.exec(`${run.stderr ?? ''}\n${run.stdout ?? ''}`);
  return match ? Number(match[1]) : null;
}

function networkSummary(calls: NetworkCall[]) {
  const byEndpoint = calls.reduce<Record<string, number>>((counts, call) => {
    const key = `${call.kind}:${call.method}:${call.httpStatus ?? 'network_error'}`;
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const models = [...new Set(calls.filter(call => call.kind === 'luna_model')
    .map(call => call.responseModel).filter((value): value is string => Boolean(value)))];
  const modelCalls = calls.filter(call => call.kind === 'luna_model');
  const asrCalls = calls.filter(call => call.kind === 'volc_asr');
  const usage = modelCalls.reduce<Record<string, number>>((total, call) => {
    for (const [key, value] of Object.entries(call.usage ?? {})) total[key] = (total[key] ?? 0) + value;
    return total;
  }, {});
  return {
    byEndpoint,
    responseModels: models,
    modelDurationMs: {
      count: modelCalls.length,
      min: modelCalls.length ? Math.min(...modelCalls.map(call => call.durationMs)) : null,
      max: modelCalls.length ? Math.max(...modelCalls.map(call => call.durationMs)) : null,
      total: modelCalls.reduce((sum, call) => sum + call.durationMs, 0),
    },
    asrDurationMs: {
      count: asrCalls.length,
      min: asrCalls.length ? Math.min(...asrCalls.map(call => call.durationMs)) : null,
      max: asrCalls.length ? Math.max(...asrCalls.map(call => call.durationMs)) : null,
      total: asrCalls.reduce((sum, call) => sum + call.durationMs, 0),
    },
    modelUsage: usage,
  };
}

async function main(): Promise<void> {
  const run = readJson<RunJson>(path.join(runRoot, 'run.json'));
  const summary = readJson<{
    run: { state: string; errors: Array<{ stage: string; phase?: string; message: string }> };
    samples: Array<{
      sampleId: string;
      route: string | null;
      status: string | null;
      exactRangeUs: RangeUs | null;
      renderRangeUs: RangeUs | null;
      pendingReasons: string[];
      warnings: string[];
      failure: unknown;
      voiceType: string | null;
    }>;
  }>(path.join(runRoot, 'summary.json'));
  const asr = readJson<{ samples: Record<string, Array<{
    status: string;
    mediaDurationUs: number;
    transcript: { text: string; words: Array<{ text: string; startUs: number; endUs: number }> };
    transcriptSha256: string;
    serviceIdentityJson: string;
  }>> }>(path.join(runRoot, 'asr-by-sample.json'));
  const network = readJson<{ calls: NetworkCall[]; counts: Record<string, number> }>(
    path.join(runRoot, 'network-calls.json'),
  );
  const observations = readJson<{ observations: StageObservation[] }>(
    path.join(runRoot, 'stage-observations.json'),
  ).observations;
  const preflight = readJson<{ bindings: Array<{ sampleId: string; assetId: string; bindingId: string; contentFingerprint: string }> }>(
    path.join(runRoot, 'preflight.json'),
  );
  const readback = readJson<{ items: Array<{ sampleId: string; automaticFacts?: AutomaticFacts | null }> }>(
    path.join(runRoot, 'readback.json'),
  );
  const sourceFrozen = readJson<{ samples: SourceFrozenSample[] }>(sourceFrozenPath).samples;
  const replayInput = readJson<{ samples: ReplaySample[] }>(replayInputPath).samples;
  const replayResult = readJson<{ samples: ReplayResultSample[]; rows: ReplayResultRow[] }>(replayResultPath);
  const references = readJson<{ samples: Record<string, { humanRange: HumanRange | null }> }>(referencesPath);
  const sourceById = new Map(sourceFrozen.map(sample => [sample.sampleId, sample]));
  const replayById = new Map(replayInput.map(sample => [sample.sampleId, sample]));
  const replayResultById = new Map(replayResult.samples.map(sample => [sample.sampleId, sample]));
  const replayRowById = new Map(replayResult.rows.map(row => [row.sampleId, row]));
  const readbackById = new Map(readback.items.map(item => [item.sampleId, item]));

  const db = new Database(run.isolatedDb.path, { readonly: true });
  const visualBySample = new Map<string, {
    durationUs: number;
    summary: string;
    speechObservation: { onCamera: 'yes' | 'no' | 'unknown'; reason: string } | null;
    action: Record<string, unknown> | null;
    qualityIssues: string[];
  }>();
  for (const binding of preflight.bindings) {
    const row = db.prepare(`SELECT analysisJson,durationUs FROM live_mixcut_formula_material_analysis
      WHERE projectId=? AND contentFingerprint=?`).get(run.project.id, binding.contentFingerprint) as
      { analysisJson: string; durationUs: number } | undefined;
    if (!row) continue;
    const analysis = JSON.parse(row.analysisJson) as {
      summary?: string;
      speechObservation?: { onCamera?: 'yes' | 'no' | 'unknown'; reason?: string };
      action?: Record<string, unknown>;
      qualityIssues?: string[];
    };
    visualBySample.set(binding.sampleId, {
      durationUs: row.durationUs,
      summary: analysis.summary ?? '',
      speechObservation: analysis.speechObservation ? {
        onCamera: analysis.speechObservation.onCamera ?? 'unknown',
        reason: analysis.speechObservation.reason ?? '',
      } : null,
      action: analysis.action ?? null,
      qualityIssues: analysis.qualityIssues ?? [],
    });
  }
  db.close();

  const mediaVerification = [];
  for (const preview of run.previews) {
    const absolute = path.join(runRoot, preview.file);
    const source = sourceById.get(preview.sampleId);
    const coordinateFrameSsim = source
      ? firstFrameSsim(source.sourcePath, absolute, preview.range.startUs) : null;
    const probed = probeMedia(absolute);
    const decoded = fullDecode(absolute);
    const expectedUs = preview.range.endUs - preview.range.startUs;
    const hashes = fs.existsSync(absolute) ? await sha256File(absolute) : null;
    mediaVerification.push({
      ...preview,
      absolutePath: absolute,
      exists: fs.existsSync(absolute),
      hashMatches: hashes === preview.sha256,
      sha256Current: hashes,
      ...probed,
      expectedVideoDurationUs: expectedUs,
      videoDurationDeltaUs: probed.videoDurationUs === null ? null : probed.videoDurationUs - expectedUs,
      videoDurationWithinOneFrame: probed.videoDurationUs !== null
        && Math.abs(probed.videoDurationUs - expectedUs) <= US / FPS,
      decodePassedNow: decoded.passed,
      decodeErrorNow: decoded.error,
      coordinateFrameSsim,
      coordinateFramePassed: coordinateFrameSsim !== null && coordinateFrameSsim >= 0.95,
      rangeCoordinatesSource: coordinateFrameSsim !== null && coordinateFrameSsim >= 0.95,
    });
  }

  const currentSourceVerification = [];
  for (const sample of sourceFrozen) {
    const stat = fs.statSync(sample.sourcePath, { bigint: true });
    const sha256 = await sha256File(sample.sourcePath);
    currentSourceVerification.push({
      sampleId: sample.sampleId,
      path: sample.sourcePath,
      size: Number(stat.size),
      mtimeNs: Number(stat.mtimeNs),
      sha256,
      sha256Unchanged: sha256 === sample.sha256,
      sizeUnchanged: Number(stat.size) === sample.size,
      mtimeUnchanged: Number(stat.mtimeNs) === sample.mtimeNs,
    });
  }
  const productionDbCurrentSha256 = await sha256File(run.productionDb.path);

  const samples = summary.samples.map(sample => {
    const previous = replayResultById.get(sample.sampleId)!;
    const previousRow = replayRowById.get(sample.sampleId)!;
    const frozen = replayById.get(sample.sampleId)!;
    const source = sourceById.get(sample.sampleId)!;
    const human = references.samples[sample.sampleId]?.humanRange ?? null;
    const visual = visualBySample.get(sample.sampleId) ?? null;
    const asrEntry = asr.samples[sample.sampleId]?.[0] ?? null;
    const facts = readbackById.get(sample.sampleId)?.automaticFacts ?? null;
    const videoDurationUs = facts?.cacheIdentity?.videoStream?.durationUs ?? source.videoDurationUs;
    const actualCoarse = facts?.coarseLocation?.rangeUs ?? null;
    const actualReviewed = facts?.reviewedRangeUs ?? null;
    const ranges = {
      defaultTrim: { startUs: 1_000_000, endUs: Math.max(0, videoDurationUs - 1_000_000) },
      coarse: actualCoarse,
      reviewed: actualReviewed,
      exact: sample.exactRangeUs,
      render: sample.renderRangeUs,
    };
    const priorRanges = {
      defaultTrim: { startUs: 1_000_000, endUs: Math.max(0, frozen.durationUs - 1_000_000) },
      coarse: frozen.coarseRangeUs,
      reviewed: previous.reviewedRangeUs,
      exact: previous.finalRangeUs,
      render: previous.renderRangeUs,
    };
    const conflicts: string[] = [];
    if (sample.voiceType === 'yes' && visual?.speechObservation?.onCamera === 'no') {
      conflicts.push('voice=yes but visual observation says no on-camera speech');
    }
    if (sample.voiceType === 'no' && visual?.speechObservation?.onCamera === 'yes') {
      conflicts.push('voice=no but visual observation says on-camera speech');
    }
    if (sample.voiceType === 'no' && asrEntry?.status === 'transcribed') {
      conflicts.push('voice=no but ASR found speech; whether it is off-camera/background is unverified without listening');
    }
    if (sample.voiceType === 'yes' && asrEntry?.status === 'no_speech') {
      conflicts.push('voice=yes but ASR reported no speech');
    }
    if (visual?.action && Number(visual.action.startUs) === 0
      && visual.action.kind === 'continuous'
      && actualReviewed && actualReviewed.startUs > 0) {
      conflicts.push('full-clip visual action says continuous from 0s, but endpoint review found a later formal start');
    }
    const coarseStage = observations.find(item => item.sampleId === sample.sampleId && item.type === 'coarse');
    if (coarseStage?.status === 'uncertain') {
      const provisional = Boolean(coarseStage.stageFact?.evidence?.rangeUs);
      conflicts.push(provisional
        ? 'coarse visual stage returned uncertain; its structurally valid range was used only as a provisional candidate for endpoint review'
        : 'coarse visual stage returned uncertain without a usable provisional range; no endpoint calls were generated');
    }
    const corrected = observations.filter(item => item.sampleId === sample.sampleId
      && (item.stageFact?.corrections?.length ?? 0) > 0)
      .flatMap(item => (item.stageFact?.corrections ?? []).map(message => ({ type: item.type, message })));
    const asrVideoDurationConflict = asrEntry
      ? asrEntry.mediaDurationUs - videoDurationUs : null;
    const outputFrames = sample.renderRangeUs ? countFullOutputFrames(sample.renderRangeUs) : null;
    return {
      sampleId: sample.sampleId,
      route: sample.route,
      status: sample.status,
      voiceType: sample.voiceType,
      pendingReasons: sample.pendingReasons,
      warnings: sample.warnings,
      failure: sample.failure,
      provider: run.provider,
      source: {
        path: source.sourcePath,
        sha256: source.sha256,
        videoDurationUs,
        visualAnalysisDurationUs: visual?.durationUs ?? null,
        asrMediaDurationUs: asrEntry?.mediaDurationUs ?? null,
        asrMinusVideoDurationUs: asrVideoDurationConflict,
      },
      visualObservation: visual,
      asr: asrEntry,
      asrComparison: frozen.speech ? {
        statusChanged: asrEntry?.status !== frozen.speech.status,
        textEqual: asrEntry?.transcript.text === frozen.speech.text,
        textContentEqual: textContent(asrEntry?.transcript.text ?? '') === textContent(frozen.speech.text),
        wordsEqual: wordsEqual(asrEntry?.transcript.words, frozen.speech.words),
      } : null,
      ranges,
      priorRanges,
      priorMetrics: previousRow.metrics,
      humanReference: human,
      metrics: human ? Object.fromEntries(Object.entries(ranges).map(([kind, range]) => [
        kind, rangeMetrics(range, human),
      ])) : null,
      priorMetricsAgainstHuman: previousRow.metrics,
      actualVersusPriorExact: sample.exactRangeUs ? {
        startDeltaUs: sample.exactRangeUs.startUs - previous.finalRangeUs.startUs,
        endDeltaUs: sample.exactRangeUs.endUs - previous.finalRangeUs.endUs,
      } : null,
      fullOutputFrames: outputFrames,
      conflicts,
      corrections: corrected,
      manualAdjustmentNeed: sample.status !== 'complete'
        ? 'required_missing_automatic_evidence'
        : human
          ? 'required_to_reproduce_saved_human_range_without_an_established_tolerance'
          : 'undetermined_no_human_reference',
      severeFailure: sample.status !== 'complete'
        ? 'no_automatic_range_produced'
        : human && Math.max(
          Math.abs((sample.exactRangeUs?.startUs ?? 0) - human.inUs),
          Math.abs((sample.exactRangeUs?.endUs ?? 0) - human.outUs),
        ) >= 500_000
          ? 'human_reference_endpoint_delta_at_least_0_5s'
          : null,
    };
  });

  const comparison = {
    version: 'luna08-real-comparison/1',
    generatedAt: new Date().toISOString(),
    runId,
    runState: summary.run.state,
    runErrors: summary.run.errors,
    provider: run.provider,
    destinations: run.destinations,
    speechService: run.speechService,
    calls: {
      recorded: run.calls,
      network: networkSummary(network.calls),
    },
    integrity: {
      sourceFrozen: sourceFrozen.length,
      runSourceHashesBeforeUnchanged: run.sourceVerificationBefore.every(item =>
        item.sha256Unchanged && item.sizeUnchanged && item.mtimeUnchanged),
      runSourceHashesAfterUnchanged: run.sourceVerificationAfter.every(item =>
        item.sha256Unchanged && item.sizeUnchanged && item.mtimeUnchanged),
      currentSourceHashesUnchanged: currentSourceVerification.every(item =>
        item.sha256Unchanged && item.sizeUnchanged && item.mtimeUnchanged),
      productionDbUnchangedDuringRun: run.productionDb.unchanged,
      productionDbSha256Before: run.productionDb.sha256Before,
      productionDbSha256After: run.productionDb.sha256After,
      productionDbSha256Current: productionDbCurrentSha256,
      productionDbStillMatchesRunEnd: productionDbCurrentSha256 === run.productionDb.sha256After,
      productionDbWalShmSha256AtRunEnd: run.productionDb.filesAfter,
    },
    mediaVerification,
    mediaSummary: {
      previewCount: mediaVerification.length,
      allExist: mediaVerification.every(item => item.exists),
      allHashesMatch: mediaVerification.every(item => item.hashMatches),
      allDecodeNow: mediaVerification.every(item => item.decodePassedNow),
      allVideoDurationsWithinOneFrame: mediaVerification.every(item => item.videoDurationWithinOneFrame),
      allCoordinateFramesMatch: mediaVerification.every(item => item.coordinateFramePassed),
    },
    samples,
    currentSourceVerification,
    interpretationLimits: [
      'Only S01 and S02 have saved human ranges; all other samples remain without human boundary labels.',
      'The one-second inset rule was proposed after seeing S01/S02, so these are not an independent holdout.',
      'No human listening pass was performed for S05-S07; ASR and visible mouth movement are machine evidence, not human truth.',
      'No manual adjustment was applied in this run.',
    ],
  };
  writeJson(path.join(runRoot, 'comparison.json'), comparison);

  const sec = (value: number | null | undefined) => value === null || value === undefined
    ? '' : (value / US).toFixed(6);
  const num = (value: number | null | undefined) => value === null || value === undefined
    ? '' : value.toFixed(6);
  const csvHeaders = [
    'sampleId', 'status', 'route', 'priorExactInSec', 'priorExactOutSec',
    'actualExactInSec', 'actualExactOutSec', 'actualRenderInSec', 'actualRenderOutSec',
    'fullOutputFrames', 'humanInSec', 'humanOutSec',
    'exactInSignedErrorSec', 'exactOutSignedErrorSec', 'exactEndpointMAE',
    'renderInSignedErrorSec', 'renderOutSignedErrorSec', 'renderEndpointMAE',
    'headResidueSec', 'tailResidueSec', 'falseHeadTrimSec', 'falseTailTrimSec',
    'defaultTrimEndpointMAE', 'coarseEndpointMAE', 'reviewedEndpointMAE', 'exactVersusPriorStartUs', 'exactVersusPriorEndUs',
  ];
  const csvRows = samples.map(sample => {
    const exact = sample.metrics?.exact;
    const render = sample.metrics?.render;
    return [
      sample.sampleId, sample.status, sample.route ?? '',
      sec(sample.priorRanges.exact.startUs), sec(sample.priorRanges.exact.endUs),
      sec(sample.ranges.exact?.startUs), sec(sample.ranges.exact?.endUs),
      sec(sample.ranges.render?.startUs), sec(sample.ranges.render?.endUs),
      sample.fullOutputFrames ?? '', sec(sample.humanReference?.inUs), sec(sample.humanReference?.outUs),
      num(exact?.inSignedErrorSec), num(exact?.outSignedErrorSec), num(exact?.endpointMeanAbsoluteErrorSec),
      num(render?.inSignedErrorSec), num(render?.outSignedErrorSec), num(render?.endpointMeanAbsoluteErrorSec),
      num(exact?.headResidueSec), num(exact?.tailResidueSec),
      num(exact?.falseHeadTrimSec), num(exact?.falseTailTrimSec),
      num(sample.metrics?.defaultTrim?.endpointMeanAbsoluteErrorSec),
      num(sample.metrics?.coarse?.endpointMeanAbsoluteErrorSec),
      num(sample.metrics?.reviewed?.endpointMeanAbsoluteErrorSec),
      sample.actualVersusPriorExact?.startDeltaUs ?? '', sample.actualVersusPriorExact?.endDeltaUs ?? '',
    ].map(value => {
      const text = String(value);
      return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }).join(',');
  });
  fs.writeFileSync(path.join(runRoot, 'comparison.csv'),
    `${[csvHeaders.join(','), ...csvRows].join('\n')}\n`, 'utf8');

  const humanSamples = samples.filter(sample => sample.humanReference);
  const averageDefined = (values: Array<number | null | undefined>): number | null => {
    const defined = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    return defined.length ? defined.reduce((sum, value) => sum + value, 0) / defined.length : null;
  };
  const actualHumanExactMae = averageDefined(humanSamples.map(
    sample => sample.metrics?.exact?.endpointMeanAbsoluteErrorSec));
  const priorHumanExactMae = averageDefined(humanSamples.map(
    sample => sample.priorMetricsAgainstHuman?.final?.endpointMeanAbsoluteErrorSec));
  const result = {
    runId,
    state: summary.run.state,
    completedBoundaries: samples.filter(sample => sample.status === 'complete').length,
    incomplete: samples.filter(sample => sample.status !== 'complete').map(sample => ({
      sampleId: sample.sampleId,
      status: sample.status,
      pendingReasons: sample.pendingReasons,
    })),
    modelCalls: networkSummary(network.calls).modelDurationMs.count,
    asrCalls: networkSummary(network.calls).asrDurationMs.count,
    modelCostMicros: Number(run.calls.modelCostMicros ?? 0),
    actualHumanExactMae,
    priorHumanExactMae,
    allMediaDecoded: comparison.mediaSummary.allDecodeNow,
    allMediaVideoDurationsValid: comparison.mediaSummary.allVideoDurationsWithinOneFrame,
    sourceHashesUnchanged: comparison.integrity.currentSourceHashesUnchanged,
    productionDbUnchangedDuringRun: comparison.integrity.productionDbUnchangedDuringRun,
    artifacts: [
      path.join(runRoot, 'comparison.json'),
      path.join(runRoot, 'comparison.csv'),
    ],
  };
  writeJson(path.join(runRoot, 'comparison-summary.json'), result);
  console.log(JSON.stringify(result, null, 2));
}

await main();
