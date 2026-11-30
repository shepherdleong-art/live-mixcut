import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataRoot } from '../../data-root.ts';
import { runFfmpeg } from '../../ffmpeg.ts';
import { assertNoStorageSymlink } from '../../media-core/storage-path.ts';
import { resolveSourceFilePath } from '../media-catalog.ts';
import { assertProjectAssetFileIdentity, projectAssetFileIdentity, projectAssetMimeType } from '../project-asset-media.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';

const jobs = new Map<string, Promise<void>>();

/** The audio player and waveform use the original recording on its original time axis.
 * A seekable audio-only file avoids fetching 4K video packets for every audio seek. */
export async function previewSourceAudio(projectId: string, source: FormulaVerifiedCandidate, signal: AbortSignal) {
  const original = resolveSourceFilePath(source.location);
  const key = createHash('sha256').update(JSON.stringify([projectId, source.assetId, source.contentFingerprint,
    source.fileIdentity, source.media.durationUs])).digest('hex');
  const target = assertNoStorageSymlink(dataRoot(), path.join('storage/live-mixcut/cache/source-audio-v1', key + '.flac'));
  const readCache = () => {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    return stat?.isFile() && stat.size > 0
      ? { absolutePath: target, identity: projectAssetFileIdentity(stat), mimeType: 'audio/flac' } : null;
  };
  signal.throwIfAborted();
  const cached = readCache();
  if (cached) return cached;

  let job = jobs.get(target);
  if (!job) {
    job = (async () => {
      const temp = target + '.' + randomUUID() + '.flac';
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      try {
        assertProjectAssetFileIdentity(original, source.fileIdentity);
        await runFfmpeg(['-copyts', '-start_at_zero', '-i', original, '-map', '0:a:0',
          '-af', 'aresample=async=1:first_pts=0,apad', '-t', (source.media.durationUs / 1e6).toFixed(6),
          '-c:a', 'flac', '-compression_level', '1', '-y', temp], { timeoutMs: 120_000 });
        assertProjectAssetFileIdentity(original, source.fileIdentity);
        await fs.promises.rename(temp, target);
      } finally {
        await fs.promises.unlink(temp).catch(() => undefined);
      }
    })().finally(() => jobs.delete(target));
    jobs.set(target, job);
  }
  // Concurrent range/waveform readers share the extraction. Cancelling one reader
  // must not cancel the other reader's audio.
  await job.catch(() => undefined);
  signal.throwIfAborted();
  assertProjectAssetFileIdentity(original, source.fileIdentity);
  return readCache() ?? { absolutePath: original, identity: source.fileIdentity, mimeType: projectAssetMimeType(original) };
}
