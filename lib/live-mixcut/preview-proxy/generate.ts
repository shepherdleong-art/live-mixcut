import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { probeVideoMedia, runFfmpeg, type VideoMediaProbe } from '../../ffmpeg.ts';
import { resolveSourceFilePath } from '../media-catalog.ts';
import {
  FILMSTRIP_FRAME_COUNT,
  PREVIEW_PROXY_PROFILE,
  describeProxyFailure,
  filmstripAbsolutePath,
  filmstripCacheRelativePath,
  getPreviewProxyRow,
  isDirectlyPlayable,
  isProxyReadable,
  previewProxyScaleFilter,
  updatePreviewProxyRow,
  writeAssetFilmstrip,
  readAssetFilmstrip,
  type FilmstripEntry,
  type PreviewProxyRow,
} from './store.ts';

/**
 * 生成一条预览代理，并一并准备时间轴缩略图。
 *
 * - 先写 `<proxy>.part.mp4`，探测通过后才原子改名，半成品永远不会被当作成品；
 * - 目标目录只读或空间不足时直接失败并给出原因，不影响其他目录；
 * - 原片身份在编码前后各核验一次，避免把变化中的内容发布成代理；
 * - 缩略图写受控缓存（工作台数据目录），不写入原片目录。
 */

export interface GenerateProxyResult {
  ok: boolean;
  reason?: string;
}

export interface GenerateProxyOptions {
  signal?: AbortSignal;
  /** 测试注入：覆盖编码命令。 */
  encode?: (args: string[], options: { signal?: AbortSignal; timeoutMs: number }) => Promise<void>;
  /** 测试注入：覆盖磁盘剩余空间检查。 */
  freeBytes?: (directory: string) => Promise<number>;
  probe?: (filePath: string) => Promise<VideoMediaProbe>;
  now?: () => Date;
}

const PROXY_TIMEOUT_MS = 10 * 60 * 1000;
const FILMSTRIP_TIMEOUT_MS = 60_000;
const MIN_FREE_BYTES = 64 * 1024 * 1024;

async function defaultFreeBytes(directory: string): Promise<number> {
  try {
    const stat = await fsPromises.statfs(directory);
    return stat.bavail * stat.bsize;
  } catch {
    // 某些文件系统不支持 statfs：不因检查器不可用阻断预览。
    return Number.MAX_SAFE_INTEGER;
  }
}

function fileIdentity(filePath: string): { dev: number; ino: number; size: number; mtimeMs: number } {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('原片不是安全的普通文件');
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}

function sameIdentity(
  left: { dev: number; ino: number; size: number; mtimeMs: number },
  right: { dev: number; ino: number; size: number; mtimeMs: number },
): boolean {
  return left.dev === right.dev && left.ino === right.ino
    && left.size === right.size && left.mtimeMs === right.mtimeMs;
}

/** 时间轴取样点：等距铺满原片，与片段编辑器的固定 8 格一致。 */
export function filmstripSampleTimes(durationUs: number, count = FILMSTRIP_FRAME_COUNT): number[] {
  if (!Number.isSafeInteger(durationUs) || durationUs <= 0) return [];
  const last = Math.max(0, durationUs - 40_000);
  return Array.from({ length: count }, (_, index) => Math.round(last * (index / Math.max(1, count - 1))));
}

async function materializeFilmstrip(
  identity: { assetId: string; contentFingerprint: string },
  mediaPath: string,
  durationUs: number,
  options: GenerateProxyOptions,
): Promise<FilmstripEntry[]> {
  const run = options.encode ?? ((args, opts) => runFfmpeg(args, opts));
  const entries: FilmstripEntry[] = [];
  for (const [index, us] of filmstripSampleTimes(durationUs).entries()) {
    options.signal?.throwIfAborted();
    const relativePath = filmstripCacheRelativePath(identity.assetId, identity.contentFingerprint, index);
    const absolutePath = filmstripAbsolutePath(relativePath);
    if (fs.existsSync(absolutePath)) {
      const stat = fs.lstatSync(absolutePath);
      if (stat.isFile() && stat.size > 0) {
        entries.push({ us, relativePath });
        continue;
      }
    }
    await fsPromises.mkdir(path.dirname(absolutePath), { recursive: true });
    const temporaryPath = `${absolutePath}.${randomUUID()}.part.jpg`;
    try {
      await run([
        '-ss', (us / 1_000_000).toFixed(6),
        '-i', mediaPath,
        '-frames:v', '1',
        '-vf', 'scale=320:320:force_original_aspect_ratio=decrease',
        '-q:v', '5',
        '-y', temporaryPath,
      ], { signal: options.signal, timeoutMs: FILMSTRIP_TIMEOUT_MS });
      if (!fs.existsSync(temporaryPath)) throw new Error('时间轴缩略图没有生成');
      fs.renameSync(temporaryPath, absolutePath);
      entries.push({ us, relativePath });
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  }
  return entries;
}

/**
 * 执行一条代理准备任务。调用方负责队列顺序；这里只处理单条素材。
 * 直接可放的 720p 及以下 H.264 标记为 not_needed，并仍然准备时间轴缩略图。
 */
export async function prepareAssetPreviewProxy(
  db: Database.Database,
  projectId: string,
  assetId: string,
  options: GenerateProxyOptions = {},
): Promise<GenerateProxyResult> {
  const probe = options.probe ?? ((filePath: string) => probeVideoMedia(filePath));
  const row = getPreviewProxyRow(db, projectId, assetId);
  if (!row) return { ok: false, reason: '没有登记这条素材的预览代理任务' };
  if (isProxyReadable(row)) {
    if (!row.filmstripJson || row.filmstripJson === '{}') {
      const entries = await materializeFilmstrip(row, row.proxyPath, durationOf(row), options).catch(() => []);
      if (entries.length) updatePreviewProxyRow(db, row.id, { filmstripJson: JSON.stringify({ entries }) }, options.now);
    }
    return { ok: true };
  }

  // 来源位置以数据库为准；sourceId 不是路径，重新读取来源行。
  const source = db.prepare(`
    SELECT locationJson FROM live_mixcut_asset_sources WHERE id = ? AND assetId = ?
  `).get(row.sourceId, assetId) as { locationJson: string } | undefined;
  if (!source) {
    const reason = '原片来源已不存在，无法生成预览代理';
    updatePreviewProxyRow(db, row.id, { status: 'failed', failureReason: reason }, options.now);
    return { ok: false, reason };
  }
  let sourcePath: string;
  try {
    sourcePath = resolveSourceFilePath(JSON.parse(source.locationJson));
  } catch {
    const reason = '原片来源位置无效，无法生成预览代理';
    updatePreviewProxyRow(db, row.id, { status: 'failed', failureReason: reason }, options.now);
    return { ok: false, reason };
  }

  updatePreviewProxyRow(db, row.id, { status: 'generating', failureReason: null }, options.now);
  let temporaryPath = '';
  try {
    options.signal?.throwIfAborted();
    const before = fileIdentity(sourcePath);
    const media = await probe(sourcePath);
    if (media.errorMessage || media.durationUs <= 0 || media.width <= 0 || media.height <= 0) {
      throw new Error('原片不可读或媒体信息不完整');
    }
    const directory = path.dirname(row.proxyPath);
    await fsPromises.mkdir(directory, { recursive: true });
    const freeBytes = await (options.freeBytes ?? defaultFreeBytes)(directory);
    if (freeBytes < MIN_FREE_BYTES) {
      throw new Error(`磁盘空间不足（剩余 ${Math.floor(freeBytes / (1024 * 1024))}MB）`);
    }

    const direct = isDirectlyPlayable(media, sourcePath);
    // 缩略图直接从原片取，不依赖代理是否就绪；可直接播放的素材也走同一条路径。
    const entries = await materializeFilmstrip(row, sourcePath, media.durationUs, options);
    writeAssetFilmstrip(db, {
      projectId,
      assetId,
      contentFingerprint: row.contentFingerprint,
      mediaPath: direct ? sourcePath : row.proxyPath,
      durationUs: media.durationUs,
      entries,
    }, options.now);

    if (direct) {
      updatePreviewProxyRow(db, row.id, {
        status: 'not_needed',
        failureReason: null,
        mediaJson: JSON.stringify({ width: media.width, height: media.height, durationUs: media.durationUs }),
        filmstripJson: JSON.stringify({ entries }),
        readyAt: new Date().toISOString(),
        priorityAt: null,
      }, options.now);
      return { ok: true };
    }

    const encode = options.encode ?? ((args, opts) => runFfmpeg(args, opts));
    temporaryPath = `${row.proxyPath}.${randomUUID()}.part.mp4`;
    await encode([
      '-y',
      '-i', sourcePath,
      '-map', '0:v:0',
      '-map', '0:a?',
      '-vf', previewProxyScaleFilter(),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      '-f', 'mp4',
      temporaryPath,
    ], { signal: options.signal, timeoutMs: PROXY_TIMEOUT_MS });
    options.signal?.throwIfAborted();
    if (!sameIdentity(before, fileIdentity(sourcePath))) throw new Error('原片在生成代理期间发生变化');
    const proxyProbe = await probe(temporaryPath);
    if (proxyProbe.errorMessage || proxyProbe.durationUs <= 0 || proxyProbe.width <= 0 || proxyProbe.height <= 0) {
      throw new Error('预览代理产物无法解码');
    }
    const published = fs.lstatSync(temporaryPath);
    if (!published.isFile() || published.size <= 0) throw new Error('预览代理产物不是有效文件');
    fs.renameSync(temporaryPath, row.proxyPath);
    temporaryPath = '';
    updatePreviewProxyRow(db, row.id, {
      status: 'ready',
      failureReason: null,
      mediaJson: JSON.stringify({
        width: proxyProbe.width,
        height: proxyProbe.height,
        durationUs: proxyProbe.durationUs,
        sourceDurationUs: media.durationUs,
      }),
      filmstripJson: JSON.stringify({ entries }),
      readyAt: new Date().toISOString(),
      priorityAt: null,
      attemptCount: row.attemptCount + 1,
    }, options.now);
    return { ok: true };
  } catch (error) {
    const reason = describeProxyFailure(error);
    updatePreviewProxyRow(db, row.id, {
      status: 'failed',
      failureReason: reason,
      priorityAt: null,
      attemptCount: row.attemptCount + 1,
    }, options.now);
    return { ok: false, reason };
  } finally {
    if (temporaryPath) fs.rmSync(temporaryPath, { force: true });
  }
}

function durationOf(row: PreviewProxyRow): number {
  try {
    const media = JSON.parse(row.mediaJson) as { durationUs?: number };
    return typeof media.durationUs === 'number' && media.durationUs > 0 ? media.durationUs : 0;
  } catch {
    return 0;
  }
}

/**
 * 只准备时间轴缩略图（不生成代理）。
 *
 * 用于跳过了批量代理、或素材本身可直接播放的情况：片段编辑器打开时需要
 * 一次准备好缩略图，之后拖动不再逐点取帧。已有缩略图直接复用。
 */
export async function prepareAssetFilmstrip(
  db: Database.Database,
  projectId: string,
  assetId: string,
  options: GenerateProxyOptions = {},
): Promise<{ ok: boolean; reason?: string }> {
  const existing = readAssetFilmstrip(db, projectId, assetId);
  if (existing.entries.length > 0) return { ok: true };
  const proxyRow = getPreviewProxyRow(db, projectId, assetId);
  const asset = db.prepare('SELECT contentFingerprint FROM live_mixcut_assets WHERE id = ? AND projectId = ?')
    .get(assetId, projectId) as { contentFingerprint: string } | undefined;
  if (!asset) return { ok: false, reason: '素材不存在' };
  const source = db.prepare(`
    SELECT locationJson FROM live_mixcut_asset_sources
    WHERE assetId = ? AND sourceKind IN ('linked', 'managed') AND health = 'healthy'
    ORDER BY createdAt, id LIMIT 1
  `).get(assetId) as { locationJson: string } | undefined;
  if (!source) return { ok: false, reason: '原片离线，暂时不能准备时间轴缩略图' };
  let sourcePath: string;
  try {
    sourcePath = resolveSourceFilePath(JSON.parse(source.locationJson));
    if (!fs.existsSync(sourcePath)) return { ok: false, reason: '原片离线，暂时不能准备时间轴缩略图' };
  } catch {
    return { ok: false, reason: '原片来源位置无效' };
  }
  try {
    const media = await (options.probe ?? ((filePath: string) => probeVideoMedia(filePath)))(sourcePath);
    if (media.errorMessage || media.durationUs <= 0) return { ok: false, reason: '无法读取原片媒体信息' };
    // 代理已就绪时从代理取帧更快；否则直接读原片。
    const mediaPath = proxyRow && isProxyReadable(proxyRow) ? proxyRow.proxyPath : sourcePath;
    const entries = await materializeFilmstrip(
      { assetId, contentFingerprint: asset.contentFingerprint },
      mediaPath,
      media.durationUs,
      options,
    );
    writeAssetFilmstrip(db, {
      projectId,
      assetId,
      contentFingerprint: asset.contentFingerprint,
      mediaPath,
      durationUs: media.durationUs,
      entries,
    }, options.now);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: describeProxyFailure(error) };
  }
}

/** 供诊断与验收读取的代理规格版本。 */
export { PREVIEW_PROXY_PROFILE };
