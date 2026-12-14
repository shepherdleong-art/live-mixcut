import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { dataRoot } from '../data-root.ts';
import { runFfmpeg, probeVideoMedia, type VideoMediaProbe } from '../ffmpeg.ts';
import {
  isDetectedVideoContainerCompatible,
  SUPPORTED_VIDEO_MIME_BY_EXTENSION,
} from '../video-file-format.ts';
import { BatchDomainError } from './errors.ts';
import {
  computeFileSha256,
  listAssetSources,
  matchesLinkedFileIdentity,
  resolveSourceFilePath,
  saveLinkedFileMedia,
  statIdentityJson,
  statMatchesIdentityJson,
  type BatchAssetSourceView,
} from './media-catalog.ts';
import { getAsset, syncAssetStatusFromSources, type BatchAssetRow } from './assets.ts';
import { assertNoStorageSymlink } from '../media-core/storage-path.ts';
import { assetFingerprintDigest, isLinkedFileFingerprint } from './fingerprint-format.ts';

export interface VerifiedProjectAssetMedia {
  asset: BatchAssetRow;
  source: BatchAssetSourceView;
  filePath: string;
  fingerprint: string;
  fileIdentity: ProjectAssetFileIdentity;
  media: VideoMediaProbe;
}

export interface ProjectAssetFileIdentity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs?: number;
}

export interface MaterializedAssetThumbnail {
  absolutePath: string;
  relativePath: string;
  fingerprint: string;
}

export type ProjectAssetThumbnailFit = 'cover' | 'source' | 'task';

/**
 * 时间轴逐帧取样用的帧图规格。
 *
 * 只服务浏览与选段，不是正式原片，也不写进原片目录；缓存按内容指纹和取样
 * 时间版本化，同一帧重复请求不会重复解码。
 */
export interface MaterializedAssetFrame {
  absolutePath: string;
  relativePath: string;
  fingerprint: string;
  timeUs: number;
}

const FRAME_MIN_INTERVAL_US = 50_000;
const FRAME_CACHE_VERSION = 'frame-v1';

/** 完整核验时的整文件 SHA-256；测试可注入计数/替身，生产默认顺序读盘。 */
export type ProjectAssetHashFile = (filePath: string) => Promise<string>;

export interface ResolveVerifiedProjectAssetMediaOptions {
  /**
   * 预览、缩略图、Range 与代理生成使用的快速路径：来源 healthy 且当前
   * stat(dev/ino/size/mtimeMs) 与最近一次完整核验身份完全一致时，信任上次
   * 结论，不再重复读完整文件。身份缺失/不一致/来源非 healthy 会退回完整核验。
   *
   * 默认（不传或 false）永远是严格路径：完整 SHA-256 + 最终文件身份复核。
   * 正式生成、人工区间保存等关键动作不得传 fast。
   */
  fast?: boolean;
  /** 覆盖整文件哈希实现；用于测试观察哈希次数，生产不传。 */
  hashFile?: ProjectAssetHashFile;
}

export interface MaterializeAssetThumbnailOptions {
  hashFile?: ProjectAssetHashFile;
}

const thumbnailJobs = new Map<string, Promise<MaterializedAssetThumbnail>>();

function storageRoot(): string {
  return path.join(dataRoot(), 'storage');
}

function thumbnailRelativePath(
  projectId: string,
  assetId: string,
  fingerprint: string,
  fit: ProjectAssetThumbnailFit = 'cover',
): string {
  const safeProject = createHash('sha256').update(projectId).digest('hex').slice(0, 12);
  const safeAsset = createHash('sha256').update(assetId).digest('hex').slice(0, 12);
  const variant = fit === 'task' ? '-task-480.webp' : fit === 'source' ? '-source.jpg' : '.jpg';
  return path.join('live-mixcut/media', 'thumbnails', safeProject, safeAsset, `${fingerprint.slice(0, 24)}${variant}`);
}

function assertRegularFile(filePath: string): fs.Stats {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('素材不是安全的普通文件');
  return stat;
}

export function projectAssetFileIdentity(stat: fs.Stats, includeChangeTime = false): ProjectAssetFileIdentity {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs,
    ...(includeChangeTime ? { ctimeMs: stat.ctimeMs } : {}) };
}

export function matchesProjectAssetFileIdentity(
  stat: fs.Stats,
  expected: ProjectAssetFileIdentity,
): boolean {
  const actual = projectAssetFileIdentity(stat);
  return actual.dev === expected.dev
    && actual.ino === expected.ino
    && actual.size === expected.size
    && actual.mtimeMs === expected.mtimeMs
    && (expected.ctimeMs === undefined || stat.ctimeMs === expected.ctimeMs);
}

export function assertProjectAssetFileIdentity(
  filePath: string,
  expected: ProjectAssetFileIdentity,
): void {
  if (!matchesProjectAssetFileIdentity(assertRegularFile(filePath), expected)) {
    throw new BatchDomainError('conflict', '素材文件在核验后发生变化,请重新登记素材');
  }
}

function assertVideoContainer(filePath: string, media: VideoMediaProbe): void {
  const extension = path.extname(filePath).toLowerCase();
  if (!SUPPORTED_VIDEO_MIME_BY_EXTENSION[extension]) {
    throw new Error('仅支持 MP4、MOV、AVI、WebM 视频文件');
  }
  if (media.errorMessage || media.durationUs <= 0 || media.width <= 0 || media.height <= 0) {
    throw new Error('无法读取视频容器或媒体信息');
  }
  if (!isDetectedVideoContainerCompatible(filePath, media.format)) {
    throw new Error('视频内容与文件扩展名不一致');
  }
}

function markSourceHealth(
  db: Database.Database,
  source: BatchAssetSourceView,
  health: 'healthy' | 'offline' | 'changed',
): void {
  if (source.health !== health) {
    db.prepare(`UPDATE live_mixcut_asset_sources SET health = ? WHERE id = ?`).run(health, source.id);
  }
}

/** 从登记时保存的媒体信息还原一次轻量探测结果；缺少关键字段时返回 null。 */
function mediaFromAsset(asset: BatchAssetRow & { mediaJson: unknown }): VideoMediaProbe | null {
  const media = asset.mediaJson as unknown as Record<string, unknown> | null | undefined;
  const durationSec = typeof media?.durationSec === 'number' ? media.durationSec : 0;
  const width = typeof media?.width === 'number' ? media.width : 0;
  const height = typeof media?.height === 'number' ? media.height : 0;
  if (!(durationSec > 0 && width > 0 && height > 0)) return null;
  return {
    durationUs: Math.round(durationSec * 1_000_000),
    width,
    height,
    fps: typeof media?.fps === 'number' ? media.fps : 0,
    format: typeof media?.format === 'string' ? media.format : '',
    videoCodec: typeof media?.videoCodec === 'string' ? media.videoCodec : undefined,
    pixelFormat: typeof media?.pixelFormat === 'string' ? media.pixelFormat : undefined,
    hasAudio: typeof media?.hasAudio === 'boolean' ? media.hasAudio : undefined,
    audioCodec: typeof media?.audioCodec === 'string' ? media.audioCodec : undefined,
  };
}

function persistVerifiedIdentity(
  db: Database.Database,
  source: BatchAssetSourceView,
  identityJson: string,
): void {
  if (source.lastVerifiedIdentityJson === identityJson) return;
  db.prepare(`UPDATE live_mixcut_asset_sources SET lastVerifiedIdentityJson = ? WHERE id = ?`)
    .run(identityJson, source.id);
}

/**
 * 从项目素材库解析并重新核验一个来源。调用方不能传入路径；这里只读
 * projectId + assetId，检查来源健康、文件身份与容器。
 *
 * 快速路径（fast=true，仅限预览/缩略图/Range/代理）：来源 healthy 且
 * dev/ino/size/mtimeMs 与 lastVerifiedIdentityJson 完全一致时直接复用上次
 * 完整核验结论，不再重复整文件哈希。身份缺失、不一致或来源非 healthy 时
 * 退回下面的完整核验，不会把同名同大小当成同内容。
 *
 * 原路径轻量登记的素材按文件身份核验，并按需读取媒体信息。
 * 旧素材的严格路径供正式生成、人工区间保存等关键动作使用：完整 SHA-256（两次）
 * + FFprobe + 最终普通文件身份复核；成功后持久化本次身份供快速路径复用。
 */
export async function resolveVerifiedProjectAssetMedia(
  db: Database.Database,
  projectId: string,
  assetId: string,
  options: ResolveVerifiedProjectAssetMediaOptions = {},
): Promise<VerifiedProjectAssetMedia> {
  const hashFile = options.hashFile ?? computeFileSha256;
  const asset = getAsset(db, projectId, assetId);
  if (!asset) throw new BatchDomainError('not_found', '素材不存在');
  if (asset.status !== 'online') {
    throw new BatchDomainError(
      'conflict',
      asset.status === 'archived' ? '素材已归档' : '素材来源离线,请先重新同步或定位原片',
    );
  }

  const sources = listAssetSources(db, assetId);
  const linkedFile = isLinkedFileFingerprint(asset.contentFingerprint);
  let sawChanged = false;
  let sawOffline = false;
  let sawUnreadableMedia = false;
  for (const source of sources) {
    let filePath: string;
    let currentStat: fs.Stats;
    try {
      filePath = resolveSourceFilePath(source.locationJson);
      // linked 文件可以位于系统的符号链接目录（例如 macOS /var -> /private/var），
      // 受控 storage 来源的父级安全性已由 resolveSourceFilePath/resolveStoragePath
      // 核验；这里统一再核验最终路径本身不是符号链接。
      currentStat = assertRegularFile(filePath);
    } catch {
      sawOffline = true;
      markSourceHealth(db, source, 'offline');
      continue;
    }

    if (linkedFile) {
      if (!matchesLinkedFileIdentity(currentStat, source)) {
        sawChanged = true;
        markSourceHealth(db, source, 'changed');
        continue;
      }
      const fileIdentity = projectAssetFileIdentity(currentStat, true);
      const media = mediaFromAsset(asset) ?? await probeVideoMedia(filePath);
      try {
        assertVideoContainer(filePath, media);
      } catch {
        sawUnreadableMedia = true;
        continue;
      }
      try {
        assertProjectAssetFileIdentity(filePath, fileIdentity);
      } catch {
        sawChanged = true;
        markSourceHealth(db, source, 'changed');
        continue;
      }
      saveLinkedFileMedia(db, assetId, media);
      markSourceHealth(db, source, 'healthy');
      return { asset, source, filePath, fingerprint: assetFingerprintDigest(asset.contentFingerprint), fileIdentity, media };
    }

    // 快速路径：身份完整一致时跳过整文件哈希；媒体信息优先取登记时保存的
    // 轻量结果，缺少时才做一次只读元数据的 FFprobe（仍不读完整文件）。
    if (options.fast && source.health === 'healthy' && statMatchesIdentityJson(currentStat, source.lastVerifiedIdentityJson)) {
      const fingerprint = assetFingerprintDigest(asset.contentFingerprint);
      let media = mediaFromAsset(asset);
      if (!media) {
        try {
          media = await probeVideoMedia(filePath);
        } catch {
          media = null;
        }
      }
      if (fingerprint && media && !media.errorMessage
        && media.durationUs > 0 && media.width > 0 && media.height > 0) {
        return {
          asset,
          source,
          filePath,
          fingerprint,
          fileIdentity: projectAssetFileIdentity(currentStat),
          media,
        };
      }
      // 媒体信息不完整时不能凭身份缓存冒充可用；落入完整核验重新探测。
    }

    let fingerprint: string;
    try {
      fingerprint = await hashFile(filePath);
    } catch {
      sawOffline = true;
      markSourceHealth(db, source, 'offline');
      continue;
    }
    if (asset.contentFingerprint !== `sha256:${fingerprint}`) {
      sawChanged = true;
      markSourceHealth(db, source, 'changed');
      continue;
    }

    let media: VideoMediaProbe;
    try {
      media = await probeVideoMedia(filePath);
      if (asset.mediaKind === 'video') assertVideoContainer(filePath, media);
    } catch {
      sawChanged = true;
      markSourceHealth(db, source, 'changed');
      continue;
    }
    // FFprobe 读取期间文件仍可能变化；在最终 SHA-256 前后固定同一普通
    // 文件身份，并再次比对登记指纹，后续打开时还会用该身份复核 fd。
    let beforeFinalHash: fs.Stats;
    let finalFingerprint: string;
    let afterFinalHash: fs.Stats;
    try {
      beforeFinalHash = assertRegularFile(filePath);
      finalFingerprint = await hashFile(filePath);
      afterFinalHash = assertRegularFile(filePath);
    } catch {
      sawOffline = true;
      markSourceHealth(db, source, 'offline');
      continue;
    }
    if (
      !matchesProjectAssetFileIdentity(afterFinalHash, projectAssetFileIdentity(beforeFinalHash))
      || asset.contentFingerprint !== `sha256:${finalFingerprint}`
    ) {
      sawChanged = true;
      markSourceHealth(db, source, 'changed');
      continue;
    }
    markSourceHealth(db, source, 'healthy');
    // 完整核验通过后记录最终文件身份，供下一次快速路径复用。必须使用最终
    // 哈希之后的 stat，不能把探测前的旧身份写回去。
    persistVerifiedIdentity(db, source, statIdentityJson(afterFinalHash));
    const finalAssetState = getAsset(db, projectId, assetId);
    if (finalAssetState?.status !== 'online') {
      throw new BatchDomainError('conflict', '素材在核验期间变为离线或归档');
    }

    // 返回的内容指纹与文件身份是后续最终打开/发布必须再次匹配的边界。
    return {
      asset,
      source,
      filePath,
      fingerprint: finalFingerprint,
      fileIdentity: projectAssetFileIdentity(afterFinalHash),
      media,
    };
  }

  syncAssetStatusFromSources(db, assetId);
  if (sawChanged) {
    throw new BatchDomainError('conflict', '素材内容已变化,请重新登记素材');
  }
  if (sawUnreadableMedia) throw new BatchDomainError('conflict', '无法读取原片媒体信息，请检查视频格式或文件是否损坏');
  if (sawOffline || sources.length === 0) {
    throw new BatchDomainError('conflict', '素材来源离线或不可读,请重新定位原片');
  }
  throw new BatchDomainError('conflict', '素材没有可用来源');
}

async function materializeThumbnail(
  db: Database.Database,
  source: VerifiedProjectAssetMedia,
  absolutePath: string,
  relativePath: string,
  fit: ProjectAssetThumbnailFit,
  hashFile: ProjectAssetHashFile,
): Promise<MaterializedAssetThumbnail> {
  if (fs.existsSync(absolutePath)) {
    assertRegularFile(absolutePath);
    return { absolutePath, relativePath, fingerprint: source.fingerprint };
  }
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const temporaryPath = `${absolutePath}.${randomUUID()}.tmp${path.extname(absolutePath)}`;
  try {
    assertProjectAssetFileIdentity(source.filePath, source.fileIdentity);
    const { readFrozenAssetPreviewProxy } = await import('./preview-proxy/store.ts');
    const proxy = readFrozenAssetPreviewProxy(db, source.asset.projectId, source.asset.id, source.asset.contentFingerprint);
    const inputPath = proxy?.absolutePath ?? source.filePath;
    if (proxy) assertProjectAssetFileIdentity(inputPath, proxy.identity);
    const frameUs = Math.max(0, Math.min(1_000_000, Math.floor(source.media.durationUs * 0.1)));
    await runFfmpeg([
      '-ss', (frameUs / 1_000_000).toFixed(6),
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', fit === 'task'
        ? 'scale=480:360:force_original_aspect_ratio=increase,crop=480:360,setsar=1'
        : fit === 'source'
        ? 'scale=960:960:force_original_aspect_ratio=decrease'
        : 'scale=960:540:force_original_aspect_ratio=increase,crop=960:540',
      ...(fit === 'task' ? ['-c:v', 'libwebp', '-quality', '82'] : ['-q:v', '3']),
      '-y', temporaryPath,
    ], { timeoutMs: 60_000 });

    // Do not publish a frame derived from a file that changed while FFmpeg read it.
    const beforeAfterHash = assertRegularFile(source.filePath);
    if (proxy) assertProjectAssetFileIdentity(inputPath, proxy.identity);
    const afterFingerprint = proxy || isLinkedFileFingerprint(source.asset.contentFingerprint)
      ? source.fingerprint : await hashFile(source.filePath);
    const afterAfterHash = assertRegularFile(source.filePath);
    if (
      afterFingerprint !== source.fingerprint
      || !matchesProjectAssetFileIdentity(beforeAfterHash, source.fileIdentity)
      || !matchesProjectAssetFileIdentity(afterAfterHash, source.fileIdentity)
    ) {
      throw new BatchDomainError('conflict', '素材在缩略图生成期间发生变化');
    }
    assertRegularFile(temporaryPath);
    await rename(temporaryPath, absolutePath).catch((error: unknown) => {
      // Another request may have atomically published the same deterministic cache.
      if (!fs.existsSync(absolutePath)) throw error;
    });
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
  return { absolutePath, relativePath, fingerprint: source.fingerprint };
}

/**
 * 生成受控、稳定身份的缩略图。缓存 key 只依赖项目/素材/完整指纹，临时
 * 文件原子发布，原片永远不被改写。
 *
 * 快速路径：先以身份缓存解析来源；身份一致时只 stat，命中已发布缓存就
 * 直接返回。只有缓存未命中才生成一次，并在发布前用同一完整指纹复核。
 */
export async function materializeProjectAssetThumbnail(
  db: Database.Database,
  projectId: string,
  assetId: string,
  fit: ProjectAssetThumbnailFit = 'cover',
  options: MaterializeAssetThumbnailOptions = {},
): Promise<MaterializedAssetThumbnail> {
  const hashFile = options.hashFile ?? computeFileSha256;
  const source = await resolveVerifiedProjectAssetMedia(db, projectId, assetId, { fast: true, hashFile });
  const relativePath = thumbnailRelativePath(projectId, assetId, source.fingerprint, fit);
  const absolutePath = assertNoStorageSymlink(storageRoot(), relativePath);
  if (!absolutePath.startsWith(`${path.resolve(storageRoot())}${path.sep}`)) {
    throw new Error('缩略图缓存路径越界');
  }
  if (fs.existsSync(absolutePath)) {
    assertRegularFile(absolutePath);
    return { absolutePath, relativePath, fingerprint: source.fingerprint };
  }
  const key = absolutePath;
  let job = thumbnailJobs.get(key);
  if (!job) {
    job = materializeThumbnail(db, source, absolutePath, relativePath, fit, hashFile);
    thumbnailJobs.set(key, job);
    void job.finally(() => {
      if (thumbnailJobs.get(key) === job) thumbnailJobs.delete(key);
    }).catch(() => undefined);
  }
  return job;
}

export function projectAssetMimeType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.mov': return 'video/quicktime';
    case '.webm': return 'video/webm';
    case '.avi': return 'video/x-msvideo';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    case '.webp': return 'image/webp';
    default: return 'video/mp4';
  }
}

function frameRelativePath(projectId: string, assetId: string, fingerprint: string, timeUs: number): string {
  const safeProject = createHash('sha256').update(projectId).digest('hex').slice(0, 12);
  const safeAsset = createHash('sha256').update(assetId).digest('hex').slice(0, 12);
  return path.join('live-mixcut/media', 'frames', safeProject, safeAsset,
    `${fingerprint.slice(0, 24)}-${FRAME_CACHE_VERSION}-${timeUs}.jpg`);
}

/**
 * 取指定时间的原片帧图，供时间轴拖动时辨认内容。
 *
 * 取样时间会对齐到 50 毫秒并向内收在真实时长内；同一内容同一时间的帧图
 * 复用同一缓存文件。原片身份在生成前后各核验一次，不把变化中的画面当正式依据。
 */
export async function materializeProjectAssetFrame(
  db: Database.Database,
  projectId: string,
  assetId: string,
  requestedUs: number,
  options: MaterializeAssetThumbnailOptions = {},
): Promise<MaterializedAssetFrame> {
  if (!Number.isFinite(requestedUs) || requestedUs < 0) throw new BatchDomainError('invalid_input', '帧时间无效');
  const hashFile = options.hashFile ?? computeFileSha256;
  const source = await resolveVerifiedProjectAssetMedia(db, projectId, assetId, { fast: true, hashFile });
  const durationUs = source.media.durationUs;
  if (!Number.isSafeInteger(durationUs) || durationUs <= 0) {
    throw new BatchDomainError('conflict', '无法读取原片时长，暂时不能按时间取帧');
  }
  const maxUs = Math.max(0, durationUs - 40_000);
  const timeUs = Math.min(maxUs, Math.round(requestedUs / FRAME_MIN_INTERVAL_US) * FRAME_MIN_INTERVAL_US);
  const relativePath = frameRelativePath(projectId, assetId, source.fingerprint, timeUs);
  const absolutePath = assertNoStorageSymlink(storageRoot(), relativePath);
  if (!absolutePath.startsWith(`${path.resolve(storageRoot())}${path.sep}`)) throw new Error('帧图缓存路径越界');
  if (fs.existsSync(absolutePath)) {
    assertRegularFile(absolutePath);
    return { absolutePath, relativePath, fingerprint: source.fingerprint, timeUs };
  }
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const temporaryPath = `${absolutePath}.${randomUUID()}.tmp.jpg`;
  try {
    assertProjectAssetFileIdentity(source.filePath, source.fileIdentity);
    await runFfmpeg([
      '-ss', (timeUs / 1_000_000).toFixed(6),
      '-i', source.filePath,
      '-frames:v', '1',
      '-vf', 'scale=320:320:force_original_aspect_ratio=decrease',
      '-q:v', '5',
      '-y', temporaryPath,
    ], { timeoutMs: 30_000 });
    const afterFingerprint = isLinkedFileFingerprint(source.asset.contentFingerprint)
      ? source.fingerprint : await hashFile(source.filePath);
    const afterHash = assertRegularFile(source.filePath);
    if (afterFingerprint !== source.fingerprint || !matchesProjectAssetFileIdentity(afterHash, source.fileIdentity)) {
      throw new BatchDomainError('conflict', '素材在取帧期间发生变化');
    }
    assertRegularFile(temporaryPath);
    await rename(temporaryPath, absolutePath).catch((error: unknown) => {
      if (!fs.existsSync(absolutePath)) throw error;
    });
    return { absolutePath, relativePath, fingerprint: source.fingerprint, timeUs };
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}
