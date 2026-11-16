import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { probeVideoMedia, runFfmpeg } from '../lib/ffmpeg.ts';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const experimentRoot = path.resolve(
  process.env.LUNA08_EXPERIMENT_ROOT
    ?? 'I:/实拍混剪工作台-PUIKIN/outputs/verification/luna-boundary-refinement',
);
const mediaRoot = path.join(evidenceRoot, 'media');

interface FrozenSource {
  sampleId: string;
  sourcePath: string;
  size: number;
  mtimeNs: number;
  sha256: string;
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sourceFrozen = JSON.parse(fs.readFileSync(
  path.join(evidenceRoot, 'frozen/source-media.frozen.json'), 'utf8',
)) as { samples: FrozenSource[] };

fs.mkdirSync(mediaRoot, { recursive: true });
const sourceVerification = [];
for (const sample of sourceFrozen.samples) {
  const stat = fs.statSync(sample.sourcePath, { bigint: true });
  const sha256 = await sha256File(sample.sourcePath);
  let decodeError: string | null = null;
  const started = Date.now();
  try {
    await runFfmpeg(['-v', 'error', '-i', sample.sourcePath, '-map', '0', '-f', 'null', '-']);
  } catch (error) {
    decodeError = errorText(error);
  }
  sourceVerification.push({
    sampleId: sample.sampleId,
    path: sample.sourcePath,
    size: Number(stat.size),
    mtimeNs: Number(stat.mtimeNs),
    sha256,
    statUnchanged: Number(stat.size) === sample.size && Number(stat.mtimeNs) === sample.mtimeNs,
    sha256Unchanged: sha256 === sample.sha256,
    fullDecodePassed: decodeError === null,
    decodeDurationMs: Date.now() - started,
    error: decodeError,
  });
}

const previewPlan: Record<string, string[]> = {
  S01: ['preview-coarse', 'preview-refined', 'preview-trim', 'preview-manual'],
  S02: ['preview-coarse', 'preview-refined', 'preview-trim', 'preview-manual'],
  S03: ['preview-coarse', 'preview-refined', 'preview-trim'],
  S04: ['preview-coarse', 'preview-refined', 'preview-trim'],
  S05: ['preview-coarse', 'preview-refined', 'preview-speech'],
  S06: ['preview-coarse', 'preview-refined', 'preview-speech'],
  S07: ['preview-coarse', 'preview-refined', 'preview-speech'],
};

const previewVerification = [];
for (const [sampleId, names] of Object.entries(previewPlan)) {
  for (const name of names) {
    const source = path.join(experimentRoot, sampleId, `${name}.mp4`);
    const identityPath = path.join(experimentRoot, sampleId, `${name}.json`);
    if (!fs.existsSync(source) || !fs.existsSync(identityPath)) {
      previewVerification.push({
        sampleId, name, sourcePath: source, copied: false, error: 'missing historical preview or identity file',
      });
      continue;
    }
    const targetDir = path.join(mediaRoot, sampleId);
    fs.mkdirSync(targetDir, { recursive: true });
    const target = path.join(targetDir, `${name}.mp4`);
    fs.copyFileSync(source, target);
    const identity = JSON.parse(fs.readFileSync(identityPath, 'utf8')) as {
      identity?: { rangeSec?: [number, number] };
      actualDurationSec?: number;
      fullyDecoded?: boolean;
    };
    const probed = await probeVideoMedia(target);
    let decodeError: string | null = null;
    try {
      await runFfmpeg(['-v', 'error', '-i', target, '-map', '0', '-f', 'null', '-']);
    } catch (error) {
      decodeError = errorText(error);
    }
    previewVerification.push({
      sampleId,
      name,
      sourcePath: source,
      evidencePath: path.relative(evidenceRoot, target).replaceAll('\\', '/'),
      copied: true,
      sourceSha256: await sha256File(source),
      copiedSha256: await sha256File(target),
      rangeSec: identity.identity?.rangeSec ?? null,
      historicalFullyDecoded: identity.fullyDecoded ?? null,
      historicalActualDurationSec: identity.actualDurationSec ?? null,
      probedDurationUs: probed.durationUs,
      fullDecodePassed: decodeError === null,
      error: decodeError,
    });
  }
}

const allPreviewsCopied = previewVerification.every(item => item.copied && item.fullDecodePassed);
const allSourcesValid = sourceVerification.every(item =>
  item.statUnchanged && item.sha256Unchanged && item.fullDecodePassed);
fs.writeFileSync(path.join(evidenceRoot, 'media-verification.json'), `${JSON.stringify({
  version: 'luna08-media-verification/1',
  generatedAt: new Date().toISOString(),
  sources: sourceVerification,
  previews: previewVerification,
  summary: {
    sourceCount: sourceVerification.length,
    allSourcesValid,
    previewCount: previewVerification.length,
    allPreviewsCopied,
  },
}, null, 2)}\n`, 'utf8');
fs.writeFileSync(path.join(evidenceRoot, 'media-manifest.csv'),
  `${[
    'sampleId,name,evidencePath,sourceSha256,copiedSha256,rangeInSec,rangeOutSec,probedDurationUs,fullDecodePassed',
    ...previewVerification.map(item => [
      item.sampleId, item.name, item.evidencePath ?? '',
      item.sourceSha256 ?? '', item.copiedSha256 ?? '',
      item.rangeSec?.[0] ?? '', item.rangeSec?.[1] ?? '',
      item.probedDurationUs ?? '', item.fullDecodePassed ?? false,
    ].join(',')),
  ].join('\n')}\n`, 'utf8');

console.log(JSON.stringify({
  sourceCount: sourceVerification.length,
  allSourcesValid,
  previewCount: previewVerification.length,
  allPreviewsCopied,
}, null, 2));
