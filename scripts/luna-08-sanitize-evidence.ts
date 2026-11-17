import fs from 'node:fs';
import path from 'node:path';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const runId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-08';
const runRoot = process.env.LUNA08_RUN_EVIDENCE_ROOT
  ? path.resolve(process.env.LUNA08_RUN_EVIDENCE_ROOT)
  : path.join(evidenceRoot, 'real-run', `authorized-${runId}`);

type JsonObject = Record<string, unknown>;

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;
}

function safeRequest(value: unknown): JsonObject | null {
  const request = asObject(value);
  if (!request) return null;
  const images = Array.isArray(request.images) ? request.images : [];
  return {
    method: request.method ?? null,
    promptSha256: request.promptSha256 ?? null,
    imageCount: images.length,
    imageSha256: images.flatMap(image => {
      const entry = asObject(image);
      return typeof entry?.sha256 === 'string' ? [entry.sha256] : [];
    }),
    intervalsUs: request.intervalsUs ?? null,
    budget: request.budget ?? null,
    note: 'Prompt text and request body omitted; only reproducibility metadata retained.',
  };
}

function sanitizeFact(value: unknown): JsonObject | null {
  const fact = asObject(value);
  if (!fact) return null;
  const { request: _request, ...rest } = fact;
  return {
    ...rest,
    request: safeRequest(_request),
  };
}

function sanitizeObservation(value: unknown): JsonObject | null {
  const observation = asObject(value);
  if (!observation) return null;
  return {
    ...observation,
    stageFact: observation.stageFact === null ? null : sanitizeFact(observation.stageFact),
  };
}

function sanitizeStageCache(value: unknown): unknown {
  const cache = asObject(value);
  if (!cache) return value;
  const samples = asObject(cache.samples);
  if (!samples) return cache;
  return {
    ...cache,
    samples: Object.fromEntries(Object.entries(samples).map(([sampleId, entries]) => [
      sampleId,
      Array.isArray(entries)
        ? entries.map(entry => {
          const row = asObject(entry);
          return row ? { ...row, fact: sanitizeFact(row.fact) } : entry;
        })
        : entries,
    ])),
  };
}

const observationsPath = path.join(runRoot, 'stage-observations.json');
const observationsJsonlPath = path.join(runRoot, 'stage-observations.jsonl');
const stageCachePath = path.join(runRoot, 'stage-cache-by-sample.json');

const observations = readJson<{ version: string; observations: unknown[] }>(observationsPath);
const sanitizedObservations = observations.observations
  .map(sanitizeObservation)
  .filter((item): item is JsonObject => Boolean(item));
writeJson(observationsPath, {
  version: observations.version,
  observations: sanitizedObservations,
});

const jsonl = fs.readFileSync(observationsJsonlPath, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map(line => sanitizeObservation(JSON.parse(line)))
  .filter((item): item is JsonObject => Boolean(item));
fs.writeFileSync(
  observationsJsonlPath,
  `${jsonl.map(item => JSON.stringify(item)).join('\n')}\n`,
  'utf8',
);

const stageCache = readJson<unknown>(stageCachePath);
writeJson(stageCachePath, sanitizeStageCache(stageCache));

const outputText = fs.readdirSync(runRoot)
  .filter(name => name.endsWith('.json') || name.endsWith('.jsonl'))
  .map(name => fs.readFileSync(path.join(runRoot, name), 'utf8'))
  .join('\n');
const forbidden = [
  '"systemPrompt"',
  '"userPrompt"',
  'q-signature=',
  'Authorization: Bearer',
  'CREATIVE_STUDIO_COS_SECRET_ID=',
  'CREATIVE_STUDIO_COS_SECRET_KEY=',
  'CREATIVE_STUDIO_VOLC_ASR_API_KEY=',
].filter(token => outputText.includes(token));

writeJson(path.join(runRoot, 'sanitization.json'), {
  version: 'luna08-evidence-sanitization/1',
  runId,
  policy: 'Request prompt/body fields replaced by reproducibility metadata; no credentials, signed URLs, image bytes, or audio bytes retained.',
  sanitizedFiles: [
    'stage-observations.json',
    'stage-observations.jsonl',
    'stage-cache-by-sample.json',
  ],
  observationCount: sanitizedObservations.length,
  forbiddenTokensFound: forbidden,
  passed: forbidden.length === 0,
});

if (forbidden.length) {
  throw new Error(`unsafe evidence tokens remain in ${runRoot}: ${forbidden.join(', ')}`);
}

console.log(JSON.stringify({
  runId,
  observationCount: sanitizedObservations.length,
  passed: true,
}, null, 2));
