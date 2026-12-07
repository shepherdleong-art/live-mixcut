import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { dataRoot } from '../data-root.ts';

/**
 * Software-owned shared clip cache.
 *
 * The cache deliberately lives below the internal data root. It stores only
 * normalized pictures (trim/retime/framing/color), never source audio,
 * subtitles or packaging. The caller still resolves and fingerprint-checks the
 * original source before asking for a cache entry.
 */
export const SEGMENT_CACHE_VERSION = 'segment-cache/1';
export const SEGMENT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SegmentCacheKeyInput {
  assetFingerprint: string;
  sourceStartUs: number;
  sourceEndUs: number;
  targetFrames: number;
  width: number;
  height: number;
  fps: number;
  framing: { scale: number; offsetX: number; offsetY: number };
  colorSnapshot: unknown;
  lutFingerprint: string | null;
}

export interface SegmentCacheRequest extends SegmentCacheKeyInput {
  dataRootPath?: string;
}

export interface SegmentCacheEntry {
  key: string;
  path: string;
  hit: boolean;
}

export interface SegmentCacheStats {
  entries: number;
  bytes: number;
  oldestUsedAt: string | null;
  newestUsedAt: string | null;
}

interface SegmentCacheMeta {
  version: typeof SEGMENT_CACHE_VERSION;
  key: string;
  createdAt: string;
  lastUsedAt: string;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

export function segmentCacheEnabled(): boolean {
  return process.env.CREATIVE_STUDIO_SEGMENT_CACHE !== 'off';
}

export function segmentCacheRoot(rootPath = dataRoot()): string {
  return path.resolve(rootPath, 'storage', 'live-mixcut', 'cache', 'segments-v1');
}

export function computeSegmentCacheKey(input: SegmentCacheKeyInput): string {
  return createHash('sha256').update(stableJson({
    version: SEGMENT_CACHE_VERSION,
    assetFingerprint: input.assetFingerprint,
    sourceStartUs: input.sourceStartUs,
    sourceEndUs: input.sourceEndUs,
    targetFrames: input.targetFrames,
    width: input.width,
    height: input.height,
    fps: input.fps,
    framing: input.framing,
    colorSnapshot: input.colorSnapshot,
    lutFingerprint: input.lutFingerprint,
  })).digest('hex');
}

function entryDirectory(input: SegmentCacheRequest, key = computeSegmentCacheKey(input)): string {
  return path.join(segmentCacheRoot(input.dataRootPath), key);
}

function entryVideoPath(input: SegmentCacheRequest, key = computeSegmentCacheKey(input)): string {
  return path.join(entryDirectory(input, key), 'clip.mkv');
}

function metaPath(directory: string): string {
  return path.join(directory, 'meta.json');
}

function readMeta(directory: string): SegmentCacheMeta | null {
  try {
    const value = JSON.parse(fs.readFileSync(metaPath(directory), 'utf8')) as Partial<SegmentCacheMeta>;
    if (value.version !== SEGMENT_CACHE_VERSION || typeof value.key !== 'string'
      || typeof value.createdAt !== 'string' || typeof value.lastUsedAt !== 'string') return null;
    return value as SegmentCacheMeta;
  } catch {
    return null;
  }
}

async function writeMeta(directory: string, meta: SegmentCacheMeta, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await fsp.mkdir(directory, { recursive: true });
  const temporary = `${metaPath(directory)}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fsp.writeFile(temporary, JSON.stringify(meta, null, 2), { encoding: 'utf8', signal });
    await fsp.rename(temporary, metaPath(directory));
  } finally {
    await fsp.unlink(temporary).catch(() => undefined);
  }
}

function readableEntry(input: SegmentCacheRequest, key: string): string | null {
  const directory = entryDirectory(input, key);
  const video = entryVideoPath(input, key);
  try {
    const stat = fs.lstatSync(video);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0) return null;
    const meta = readMeta(directory);
    if (!meta || meta.version !== SEGMENT_CACHE_VERSION || meta.key !== key) {
      // A cache written by a previous process can be adopted after its file
      // identity has been checked; it remains inside the internal root.
      const now = new Date().toISOString();
      void writeMeta(directory, { version: SEGMENT_CACHE_VERSION, key, createdAt: now, lastUsedAt: now });
    }
    return video;
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<SegmentCacheEntry>>();

/**
 * Return a verified cache entry, or materialize one with the supplied
 * callback. The callback must write an H.264/FFV1-style video-only file to the
 * temporary path; this function verifies the non-empty regular file and
 * atomically publishes it below the internal root.
 */
export async function getOrCreateSegmentCache(
  input: SegmentCacheRequest,
  create: (temporaryPath: string, signal?: AbortSignal) => Promise<void>,
  options: { signal?: AbortSignal } = {},
): Promise<SegmentCacheEntry> {
  const key = computeSegmentCacheKey(input);
  const signal = options.signal;
  signal?.throwIfAborted();
  const cached = readableEntry(input, key);
  if (cached) {
    const directory = entryDirectory(input, key);
    const previous = readMeta(directory);
    if (previous) {
      await writeMeta(directory, { ...previous, lastUsedAt: new Date().toISOString() }, signal);
    }
    return { key, path: cached, hit: true };
  }
  const existing = inflight.get(key);
  if (existing) return existing;
  if (!segmentCacheEnabled()) {
    // In disabled mode the caller gets a private temporary file. It is still
    // returned through the same shape so the render path stays identical.
    const directory = entryDirectory(input, key);
    await fsp.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `clip-${process.pid}-${Date.now()}.mkv`);
    await create(temporary, signal);
    return { key, path: temporary, hit: false };
  }
  const job = (async (): Promise<SegmentCacheEntry> => {
    const directory = entryDirectory(input, key);
    await fsp.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `.clip-${process.pid}-${Date.now()}.mkv.tmp`);
    try {
      await create(temporary, signal);
      signal?.throwIfAborted();
      const stat = await fsp.lstat(temporary);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0) {
        throw new Error('镜头缓存生成结果为空');
      }
      const now = new Date().toISOString();
      await fsp.rename(temporary, entryVideoPath(input, key));
      await writeMeta(directory, { version: SEGMENT_CACHE_VERSION, key, createdAt: now, lastUsedAt: now }, signal);
      return { key, path: entryVideoPath(input, key), hit: false };
    } finally {
      await fsp.unlink(temporary).catch(() => undefined);
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}

function cacheDirectories(root: string): string[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(root, entry.name));
  } catch {
    return [];
  }
}

export function getSegmentCacheStats(rootPath = dataRoot()): SegmentCacheStats {
  let entries = 0;
  let bytes = 0;
  let oldest: number | null = null;
  let newest: number | null = null;
  for (const directory of cacheDirectories(segmentCacheRoot(rootPath))) {
    const video = path.join(directory, 'clip.mkv');
    try {
      const stat = fs.lstatSync(video);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0) continue;
      entries += 1;
      bytes += stat.size;
      const meta = readMeta(directory);
      const usedAt = Date.parse(meta?.lastUsedAt ?? '');
      const value = Number.isFinite(usedAt) ? usedAt : stat.mtimeMs;
      oldest = oldest === null ? value : Math.min(oldest, value);
      newest = newest === null ? value : Math.max(newest, value);
    } catch {
      // Ignore abandoned temporary directories.
    }
  }
  return {
    entries,
    bytes,
    oldestUsedAt: oldest === null ? null : new Date(oldest).toISOString(),
    newestUsedAt: newest === null ? null : new Date(newest).toISOString(),
  };
}

export async function cleanupSegmentCache(
  options: { rootPath?: string; now?: number; ttlMs?: number; signal?: AbortSignal } = {},
): Promise<number> {
  const rootPath = options.rootPath ?? dataRoot();
  const root = segmentCacheRoot(rootPath);
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? SEGMENT_CACHE_TTL_MS;
  let deleted = 0;
  for (const directory of cacheDirectories(root)) {
    options.signal?.throwIfAborted();
    const video = path.join(directory, 'clip.mkv');
    try {
      const stat = fs.lstatSync(video);
      const meta = readMeta(directory);
      const usedAt = Date.parse(meta?.lastUsedAt ?? '');
      const lastUsed = Number.isFinite(usedAt) ? usedAt : stat.mtimeMs;
      if (now - lastUsed <= ttlMs) continue;
      await fsp.rm(directory, { recursive: true, force: true });
      deleted += 1;
    } catch {
      // A half-written entry is also old enough to remove once its directory
      // is under the cache root; never touch another path.
      try { await fsp.rm(directory, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
  return deleted;
}

export async function clearSegmentCache(options: { rootPath?: string; signal?: AbortSignal } = {}): Promise<void> {
  options.signal?.throwIfAborted();
  const root = segmentCacheRoot(options.rootPath ?? dataRoot());
  await fsp.rm(root, { recursive: true, force: true });
  await fsp.mkdir(root, { recursive: true });
}

