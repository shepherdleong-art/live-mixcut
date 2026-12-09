import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type Database from 'better-sqlite3';
import { dataRoot } from '../data-root.ts';
import { getDb } from '../db.ts';
import { probeDurationSec } from '../ffmpeg.ts';
import { assertNoStorageSymlink } from '../media-core/storage-path.ts';
import { BGM_EXTENSIONS } from '../media-core/bgm-catalog.ts';
import {
  bgmTableHasLoudnessColumn,
  measureBgmLoudness,
  persistBgmLoudnessTrack,
  readBgmLoudness,
  updateBgmLoudnessForTrack,
} from '../media-core/bgm-loudness.ts';
import { BatchDomainError } from './errors.ts';
import { LIVE_MIXCUT_PREFERENCES_FILE } from './ai-model.ts';

const SYNC_CACHE_FILE = 'bgm-source-sync-cache.json';
const MAX_SOURCE_FILE_BYTES = 256 * 1024 * 1024;
const MAX_SAMPLE_ERRORS = 20;
const SYNC_CONCURRENCY = 4;

export interface BgmSourceSyncError {
  filename: string;
  message: string;
}

export interface BgmSourceSyncStatus {
  state: 'idle' | 'scanning' | 'syncing' | 'completed' | 'cancelled' | 'failed';
  sourceDir: string | null;
  total: number;
  processed: number;
  imported: number;
  reused: number;
  skipped: number;
  failed: number;
  currentFile: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorMessage: string | null;
  sampleErrors: BgmSourceSyncError[];
}

interface SyncCacheEntry {
  size: number;
  mtimeMs: number;
  fingerprint: string;
  trackId: string;
  relativePath: string;
}

type SyncCacheMap = Record<string, SyncCacheEntry>;

interface BgmSyncRuntime {
  status: BgmSourceSyncStatus;
  controller: AbortController | null;
  promise: Promise<BgmSourceSyncStatus> | null;
}

const GLOBAL_SYNC_KEY = '__creativeStudioBgmSourceSync';

function getRuntime(): BgmSyncRuntime {
  const store = globalThis as Record<string, unknown>;
  let runtime = store[GLOBAL_SYNC_KEY] as BgmSyncRuntime | undefined;
  if (!runtime) {
    runtime = {
      status: createIdleStatus(null),
      controller: null,
      promise: null,
    };
    store[GLOBAL_SYNC_KEY] = runtime;
  }
  return runtime;
}

function createIdleStatus(sourceDir: string | null): BgmSourceSyncStatus {
  return {
    state: 'idle',
    sourceDir,
    total: 0,
    processed: 0,
    imported: 0,
    reused: 0,
    skipped: 0,
    failed: 0,
    currentFile: '',
    startedAt: null,
    finishedAt: null,
    errorMessage: null,
    sampleErrors: [],
  };
}

function preferencesPath(): string {
  return path.join(dataRoot(), 'data', LIVE_MIXCUT_PREFERENCES_FILE);
}

function syncCachePath(): string {
  return path.join(dataRoot(), 'data', SYNC_CACHE_FILE);
}

function readJsonObject(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function normalizeBgmSourceDirInput(raw: string): string {
  let value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

export function readBgmSourceDir(): string | null {
  const prefs = readJsonObject(preferencesPath());
  const raw = prefs.bgmSourceDir;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function isSameOrChildPath(parent: string, child: string): boolean {
  const resolvedParent = path.resolve(parent);
  const resolvedChild = path.resolve(child);
  const rel = path.relative(resolvedParent, resolvedChild);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function validateBgmSourceDir(raw: string): string {
  const cleaned = normalizeBgmSourceDirInput(raw);
  if (!cleaned) {
    throw new BatchDomainError('invalid_input', '请输入音乐库文件夹路径');
  }
  if (cleaned.includes('\0')) {
    throw new BatchDomainError('invalid_input', '文件夹路径格式无效');
  }
  if (!path.isAbsolute(cleaned)) {
    throw new BatchDomainError('invalid_input', '请填写完整的本机或网络盘绝对路径，例如 P:\\音乐文件\\premiumbeat音乐');
  }
  const resolved = path.resolve(cleaned);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new BatchDomainError('invalid_input', `找不到文件夹或无法访问：${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new BatchDomainError('invalid_input', `该路径不是文件夹：${resolved}`);
  }
  try {
    fs.readdirSync(resolved);
  } catch {
    throw new BatchDomainError('invalid_input', `没有权限读取该文件夹：${resolved}`);
  }
  const managedBgmRoot = path.join(dataRoot(), 'storage', 'bgm');
  if (isSameOrChildPath(managedBgmRoot, resolved) || isSameOrChildPath(resolved, managedBgmRoot)) {
    throw new BatchDomainError('invalid_input', '不能把工作台内部曲库目录设为外部音乐源目录');
  }
  return resolved;
}

export function saveBgmSourceDir(raw: string | null): string | null {
  const file = preferencesPath();
  const current = readJsonObject(file);
  if (raw === null || !normalizeBgmSourceDirInput(raw)) {
    const next = { ...current };
    delete next.bgmSourceDir;
    writeJsonAtomic(file, next);
    const runtime = getRuntime();
    if (!runtime.promise) {
      runtime.status = createIdleStatus(null);
    }
    return null;
  }
  const validated = validateBgmSourceDir(raw);
  writeJsonAtomic(file, { ...current, bgmSourceDir: validated });
  return validated;
}

export function getBgmSourceSyncStatus(): BgmSourceSyncStatus {
  const runtime = getRuntime();
  const configured = readBgmSourceDir();
  if (!runtime.promise && runtime.status.state === 'idle' && runtime.status.sourceDir !== configured) {
    runtime.status = createIdleStatus(configured);
  }
  return {
    ...runtime.status,
    sampleErrors: [...runtime.status.sampleErrors],
  };
}

export function isBgmSourceSyncRunning(): boolean {
  const state = getRuntime().status.state;
  return state === 'scanning' || state === 'syncing';
}

export function cancelBgmSourceSync(): BgmSourceSyncStatus {
  const runtime = getRuntime();
  if (runtime.controller && !runtime.controller.signal.aborted) {
    runtime.controller.abort();
  }
  return getBgmSourceSyncStatus();
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[ .]+$/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)) {
    return '_';
  }
  return cleaned;
}

function numberedFilename(filename: string, index: number): string {
  if (index === 0) return filename;
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  return `${stem}(${index})${ext}`;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
}

async function copyFileToBgmDir(
  sourcePath: string,
  storageRoot: string,
  category: string | null,
  filename: string,
): Promise<{ relativePath: string; absolutePath: string }> {
  const targetDir = category
    ? path.join(storageRoot, 'bgm', category)
    : path.join(storageRoot, 'bgm');
  fs.mkdirSync(targetDir, { recursive: true });
  assertNoStorageSymlink(storageRoot, category ? `bgm/${category}` : 'bgm');

  const temporaryPath = path.join(targetDir, `.sync-${crypto.randomUUID()}.tmp`);
  await fs.promises.copyFile(sourcePath, temporaryPath, fs.constants.COPYFILE_EXCL);
  try {
    for (let index = 0; ; index += 1) {
      const candidate = numberedFilename(filename, index);
      const absolutePath = path.join(targetDir, candidate);
      try {
        await fs.promises.link(temporaryPath, absolutePath);
        const relativePath = category ? `bgm/${category}/${candidate}` : `bgm/${candidate}`;
        return { relativePath, absolutePath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
    }
  } finally {
    await fs.promises.rm(temporaryPath, { force: true });
  }
}

interface DiscoveredAudioFile {
  absolutePath: string;
  category: string | null;
  filename: string;
  displayLabel: string;
  size: number;
  mtimeMs: number;
}

function discoverAudioFiles(
  rootDir: string,
  signal: AbortSignal,
  errors: BgmSourceSyncError[],
): DiscoveredAudioFile[] {
  const results: DiscoveredAudioFile[] = [];

  const walk = (directory: string, depth: number, topCategory: string | null) => {
    if (signal.aborted) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (errors.length < MAX_SAMPLE_ERRORS) {
        errors.push({
          filename: path.relative(rootDir, directory) || rootDir,
          message: error instanceof Error ? error.message : '无法读取子目录',
        });
      }
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const entry of entries) {
      if (signal.aborted) return;
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const nextCategory = depth === 0 ? sanitizeSegment(entry.name) : topCategory;
        walk(fullPath, depth + 1, nextCategory);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!BGM_EXTENSIONS.has(ext)) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      const safeFile = sanitizeSegment(entry.name);
      results.push({
        absolutePath: fullPath,
        category: topCategory,
        filename: safeFile,
        displayLabel: topCategory ? `${topCategory}/${entry.name}` : entry.name,
        size: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs),
      });
    }
  };

  walk(rootDir, 0, null);
  return results;
}

function readSyncCache(): SyncCacheMap {
  const raw = readJsonObject(syncCachePath());
  const cache: SyncCacheMap = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (
      typeof item.size === 'number'
      && typeof item.mtimeMs === 'number'
      && typeof item.fingerprint === 'string'
      && typeof item.trackId === 'string'
      && typeof item.relativePath === 'string'
    ) {
      cache[key] = {
        size: item.size,
        mtimeMs: item.mtimeMs,
        fingerprint: item.fingerprint,
        trackId: item.trackId,
        relativePath: item.relativePath,
      };
    }
  }
  return cache;
}

export interface SyncBgmFolderDependencies {
  db?: Database.Database;
  storageRoot?: string;
  probeDurationSec?: (filePath: string) => Promise<number>;
}

async function runSyncJob(
  sourceDir: string,
  runtime: BgmSyncRuntime,
  signal: AbortSignal,
  deps?: SyncBgmFolderDependencies,
): Promise<BgmSourceSyncStatus> {
  const db = deps?.db ?? getDb();
  const storageRoot = deps?.storageRoot ?? path.join(dataRoot(), 'storage');
  const probe = deps?.probeDurationSec ?? probeDurationSec;
  const withLoudness = bgmTableHasLoudnessColumn(db);

  runtime.status = {
    state: 'scanning',
    sourceDir,
    total: 0,
    processed: 0,
    imported: 0,
    reused: 0,
    skipped: 0,
    failed: 0,
    currentFile: '',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    errorMessage: null,
    sampleErrors: [],
  };

  const cache = readSyncCache();
  let cacheDirty = false;
  const recordError = (filename: string, message: string) => {
    runtime.status.failed += 1;
    if (runtime.status.sampleErrors.length < MAX_SAMPLE_ERRORS) {
      runtime.status.sampleErrors.push({ filename, message });
    }
  };

  try {
    const validatedDir = validateBgmSourceDir(sourceDir);
    const files = discoverAudioFiles(validatedDir, signal, runtime.status.sampleErrors);
    runtime.status.total = files.length;
    runtime.status.state = 'syncing';

    if (signal.aborted) {
      runtime.status.state = 'cancelled';
      runtime.status.finishedAt = new Date().toISOString();
      return getBgmSourceSyncStatus();
    }

    let cursor = 0;
    const checkTrackExists = db.prepare(`
      SELECT id, relativePath, durationUs${withLoudness ? ', loudnessJson' : ''}
      FROM final_edit_bgm_tracks
      WHERE id = ? AND status = 'ready'
    `);
    const findByFingerprint = db.prepare(`
      SELECT id, relativePath, durationUs${withLoudness ? ', loudnessJson' : ''}
      FROM final_edit_bgm_tracks
      WHERE fileFingerprint = ? AND status = 'ready'
    `);

    const processFile = async (item: DiscoveredAudioFile) => {
      if (signal.aborted) return;
      runtime.status.currentFile = item.displayLabel;

      try {
        if (item.size <= 0) {
          recordError(item.displayLabel, '文件为空');
          return;
        }
        if (item.size > MAX_SOURCE_FILE_BYTES) {
          recordError(item.displayLabel, '超过单文件 256 MB 限制');
          return;
        }

        const cacheKey = process.platform === 'win32'
          ? item.absolutePath.toLowerCase()
          : item.absolutePath;
        const cached = cache[cacheKey];
        if (cached && cached.size === item.size && cached.mtimeMs === item.mtimeMs) {
          const existingRow = checkTrackExists.get(cached.trackId) as
            { id: string; relativePath: string; durationUs: number; loudnessJson?: unknown } | undefined;
          if (existingRow) {
            const managedPath = path.resolve(storageRoot, existingRow.relativePath);
            if (fs.existsSync(managedPath)) {
              runtime.status.skipped += 1;
              return;
            }
          }
        }

        const fingerprint = await sha256File(item.absolutePath);
        if (signal.aborted) return;

        const existingByHash = findByFingerprint.get(fingerprint) as
          { id: string; relativePath: string; durationUs: number; loudnessJson?: unknown } | undefined;
        if (existingByHash) {
          const managedPath = path.resolve(storageRoot, existingByHash.relativePath);
          if (fs.existsSync(managedPath)) {
            if (withLoudness && !readBgmLoudness(existingByHash.loudnessJson)) {
              const measured = await measureBgmLoudness(managedPath, existingByHash.durationUs, signal);
              updateBgmLoudnessForTrack(db, existingByHash.id, measured);
            }
            cache[cacheKey] = {
              size: item.size,
              mtimeMs: item.mtimeMs,
              fingerprint,
              trackId: existingByHash.id,
              relativePath: existingByHash.relativePath,
            };
            cacheDirty = true;
            runtime.status.reused += 1;
            return;
          }
        }

        const placed = await copyFileToBgmDir(item.absolutePath, storageRoot, item.category, item.filename);
        let kept = false;
        try {
          if (signal.aborted) return;
          const durationSec = await probe(placed.absolutePath);
          if (!Number.isFinite(durationSec) || durationSec <= 0) {
            recordError(item.displayLabel, '音频时长无效或文件损坏');
            return;
          }
          const durationUs = Math.round(durationSec * 1_000_000);
          const loudness = withLoudness
            ? await measureBgmLoudness(placed.absolutePath, durationUs, signal)
            : null;
          if (signal.aborted) return;

          const format = path.extname(item.filename).slice(1).toLowerCase();
          const id = existingByHash?.id || fingerprint.slice(0, 32);
          persistBgmLoudnessTrack(db, {
            id,
            relativePath: placed.relativePath,
            fileFingerprint: fingerprint,
            durationUs,
            format,
            loudness,
            scannedAt: new Date().toISOString(),
          });

          const saved = db.prepare(`
            SELECT id, relativePath FROM final_edit_bgm_tracks WHERE fileFingerprint = ? AND status = 'ready'
          `).get(fingerprint) as { id: string; relativePath: string } | undefined;

          if (!saved) {
            recordError(item.displayLabel, '无法写入曲库索引');
            return;
          }
          if (saved.relativePath !== placed.relativePath) {
            cache[cacheKey] = {
              size: item.size,
              mtimeMs: item.mtimeMs,
              fingerprint,
              trackId: saved.id,
              relativePath: saved.relativePath,
            };
            cacheDirty = true;
            runtime.status.reused += 1;
            return;
          }

          kept = true;
          cache[cacheKey] = {
            size: item.size,
            mtimeMs: item.mtimeMs,
            fingerprint,
            trackId: saved.id,
            relativePath: saved.relativePath,
          };
          cacheDirty = true;
          runtime.status.imported += 1;
        } finally {
          if (!kept) {
            fs.rmSync(placed.absolutePath, { force: true });
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        recordError(item.displayLabel, error instanceof Error ? error.message : '导入失败');
      } finally {
        runtime.status.processed += 1;
        if (cacheDirty && runtime.status.processed % 25 === 0) {
          try {
            writeJsonAtomic(syncCachePath(), cache);
            cacheDirty = false;
          } catch { /* best effort checkpoint */ }
        }
      }
    };

    const workerCount = Math.min(SYNC_CONCURRENCY, Math.max(1, files.length));
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        for (;;) {
          if (signal.aborted) return;
          const index = cursor;
          cursor += 1;
          if (index >= files.length) return;
          await processFile(files[index]);
        }
      }),
    );

    if (cacheDirty) {
      try {
        writeJsonAtomic(syncCachePath(), cache);
      } catch { /* best effort */ }
    }

    runtime.status.currentFile = '';
    runtime.status.state = signal.aborted ? 'cancelled' : 'completed';
    runtime.status.finishedAt = new Date().toISOString();
    return getBgmSourceSyncStatus();
  } catch (error) {
    runtime.status.currentFile = '';
    runtime.status.state = signal.aborted ? 'cancelled' : 'failed';
    runtime.status.errorMessage = error instanceof Error ? error.message : '音乐库目录同步失败';
    runtime.status.finishedAt = new Date().toISOString();
    return getBgmSourceSyncStatus();
  } finally {
    runtime.controller = null;
    runtime.promise = null;
  }
}

/**
 * 启动后台音乐库目录抓取任务（单实例，避免重复并发）。
 * 已有同步进行中时直接返回当前进度。
 */
export function startBgmSourceSync(
  explicitSourceDir?: string | null,
  deps?: SyncBgmFolderDependencies,
): { started: boolean; status: BgmSourceSyncStatus; promise: Promise<BgmSourceSyncStatus> } {
  const runtime = getRuntime();
  if (runtime.promise) {
    return { started: false, status: getBgmSourceSyncStatus(), promise: runtime.promise };
  }
  const sourceDir = explicitSourceDir !== undefined ? explicitSourceDir : readBgmSourceDir();
  if (!sourceDir) {
    throw new BatchDomainError('invalid_input', '尚未设置音乐库路径');
  }
  // 先同步校验目录存在且可读，立即给前端明确反馈。
  const validated = validateBgmSourceDir(sourceDir);
  const controller = new AbortController();
  runtime.controller = controller;
  const promise = runSyncJob(validated, runtime, controller.signal, deps);
  runtime.promise = promise;
  return { started: true, status: getBgmSourceSyncStatus(), promise };
}

/** 仅供测试清理进程内同步状态。 */
export function resetBgmSourceSyncStateForTests(): void {
  const runtime = getRuntime();
  runtime.controller?.abort();
  runtime.controller = null;
  runtime.promise = null;
  runtime.status = createIdleStatus(null);
}
