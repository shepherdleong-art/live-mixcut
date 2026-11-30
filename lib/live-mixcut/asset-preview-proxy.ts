import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { dataRoot } from '../data-root.ts';
import { probeVideoMedia, type RunFfmpegOptions, type VideoMediaProbe } from '../ffmpeg.ts';
import { assertNoStorageSymlink } from '../media-core/storage-path.ts';
import { processLifecycle } from '../process-lifecycle.ts';
import { sameFileIdentity } from './media-catalog.ts';
import { assetFingerprintDigest } from './fingerprint-format.ts';
import { createPreviewProxyTranscodeRunner, runPreviewProxyTranscode } from './preview-proxy/transcode.ts';
import {
  assertProjectAssetFileIdentity,
  type ProjectAssetFileIdentity,
} from './project-asset-media.ts';

/**
 * 受控预览代理（票 05）。
 *
 * 只服务浏览器播放/核对：HEVC、10bit、.mov 等浏览器不便解码的原片会被转成
 * H.264/yuv420p + AAC 的 MP4，写入 dataRoot()/storage/live-mixcut/cache/previews。
 * 代理不是正式素材来源：
 * - 绝不写原片目录，不修改/移动/重命名原片；
 * - 只按内容指纹和版本化规格复用，不进入 live_mixcut_asset_sources；
 * - 正式生成/导出仍读取原片。
 */
export type PreviewProxyStatus = 'not_needed' | 'pending' | 'ready' | 'generating' | 'failed';

/**
 * 代理规格版本。参数变化必须推进版本号，否则旧缓存会被错误复用。
 * 当前规格：H.264 / yuv420p / AAC 128k / CRF19 / +faststart，高度不超过 720。
 */
export const PREVIEW_PROXY_PROFILE_VERSION = 'asset-preview-h264-720p-v1';

/** 代理缓存最小预留空间；原片越大需要的预留越多，但不超过 512 MiB。 */
export const PREVIEW_PROXY_MIN_FREE_BYTES = 64 * 1024 * 1024;
const PREVIEW_PROXY_MAX_RESERVE_BYTES = 512 * 1024 * 1024;
const PREVIEW_PROXY_TIMEOUT_MS = 10 * 60 * 1000;
const CONTROLLED_CACHE_PROFILE = { cpuFilter: 'scale=-2:min(720\\,ih),format=yuv420p', cpuCrf: 19 };
const CANCELLED_MESSAGE = '预览代理生成已取消';

export interface PreviewProxyRequest {
  assetId: string;
  /** 素材指纹，支持文件身份或 SHA-256。 */
  fingerprint: string;
  sourceFilePath: string;
  /** 快速核验返回的原片身份；生成前后必须仍一致。 */
  fileIdentity: ProjectAssetFileIdentity;
  /** 已探测的媒体信息；缺省时由本模块探测。 */
  probe?: VideoMediaProbe;
}

export interface PreviewProxyOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 覆盖磁盘剩余空间读取；测试可注入 0 观察空间不足失败。 */
  freeBytes?: () => Promise<number>;
  /** 覆盖代理生成命令；测试可注入计数实现。 */
  encode?: (args: string[], options: RunFfmpegOptions & { timeoutMs: number }) => Promise<void>;
  /** 覆盖探测；测试可注入兼容性判定所需结果。 */
  probe?: typeof probeVideoMedia;
}

export interface PreviewProxyResult {
  status: PreviewProxyStatus;
  /** ready 时为代理绝对路径；not_needed/failed 时为 null。 */
  absolutePath: string | null;
  relativePath: string | null;
  message?: string;
}

/** 浏览器 <video> 可靠解码的最低共同子集：H.264 + yuv420p（8bit）。 */
export function isBrowserPlayableMedia(probe: VideoMediaProbe, filePath: string): boolean {
  const codec = (probe.videoCodec || '').toLowerCase();
  const pixelFormat = (probe.pixelFormat || '').toLowerCase();
  const safeAudio = !probe.hasAudio || ['aac', 'mp3'].includes((probe.audioCodec ?? '').toLowerCase());
  // .mov 容器即使编码是 H.264，浏览器兼容性也不稳定；与旧预览衍生物规则一致，
  // 统一走受控代理。
  return codec === 'h264' && pixelFormat === 'yuv420p' && safeAudio
    && path.extname(filePath).toLowerCase() !== '.mov';
}

function rawFingerprint(fingerprint: string): string {
  const value = assetFingerprintDigest(fingerprint).replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (!value) throw new Error('预览代理缺少素材内容指纹');
  return value;
}

export function previewProxyRelativePath(assetId: string, fingerprint: string): string {
  const assetHash = createHash('sha256').update(assetId).digest('hex').slice(0, 16);
  return path.join(
    'live-mixcut',
    'cache',
    'previews',
    assetHash,
    `${rawFingerprint(fingerprint)}-${PREVIEW_PROXY_PROFILE_VERSION}.mp4`,
  );
}

export function previewProxyAbsolutePath(assetId: string, fingerprint: string): string {
  const storageRoot = path.join(dataRoot(), 'storage');
  return assertNoStorageSymlink(storageRoot, previewProxyRelativePath(assetId, fingerprint));
}

async function defaultFreeBytes(): Promise<number> {
  try {
    const stat = await fsPromises.statfs(dataRoot());
    return stat.bavail * stat.bsize;
  } catch (error) {
    if (cacheFilesystemFailure(error)) throw error;
    // 某些平台/文件系统不支持 statfs：不因检查器不可用阻断预览。
    return Number.MAX_SAFE_INTEGER;
  }
}

function reserveBytes(sourceSize: number): number {
  return Math.min(
    PREVIEW_PROXY_MAX_RESERVE_BYTES,
    Math.max(PREVIEW_PROXY_MIN_FREE_BYTES, Math.floor(sourceSize / 2)),
  );
}

function failure(message: string): PreviewProxyResult {
  return { status: 'failed', absolutePath: null, relativePath: null, message };
}

function filesystemErrorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

function cacheFilesystemFailure(error: unknown): string | undefined {
  switch (filesystemErrorCode(error)) {
    case 'ENOSPC':
    case 'EDQUOT':
      return '目标磁盘空间不足，预览代理未生成；清理空间后可单条重试';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return '目标目录只读或没有写入权限，预览代理未生成；恢复权限后可单条重试';
  }
}

interface ProxyGeneration {
  controller: AbortController;
  result: Promise<PreviewProxyResult>;
  waiters: number;
}

/** 同一代理文件只生成一次，请求全部离开后才能中止共享任务。 */
const inflight = new Map<string, ProxyGeneration>();
/** 最近一次失败状态可查询；成功或重新开始生成时清除。 */
const lastFailures = new Map<string, string>();

/** 租约心跳间隔与默认有效期（进程崩溃后到期即可被清理）。 */
const PREVIEW_PROXY_LEASE_HEARTBEAT_MS = 5_000;
export const PREVIEW_PROXY_LEASE_TTL_MS = 15 * 60 * 1000;

export interface PreviewProxyLeaseInfo {
  assetId: string;
  fingerprint: string;
  profileVersion: string;
  pid: number;
  token: string;
  startedAt: string;
  renewedAt: string;
}

export interface PreviewProxyLease {
  /** `<proxy>.lease` 绝对路径，供测试/诊断观察。 */
  path: string;
  token: string;
  renew(): void;
  release(): void;
}

export function previewProxyLeasePath(absoluteProxyPath: string): string {
  return `${absoluteProxyPath}.lease`;
}

function writeLeaseFile(leasePath: string, info: PreviewProxyLeaseInfo): void {
  const temporaryPath = `${leasePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(info));
    try {
      fs.renameSync(temporaryPath, leasePath);
    } catch (error) {
      // Windows 上目标已存在时 rename 可能失败；租约文件不是不可变数据，
      // 直接覆盖即可。若覆盖也失败才把错误交给调用方。
      if (!fs.existsSync(leasePath)) throw error;
      fs.rmSync(leasePath, { force: true });
      fs.renameSync(temporaryPath, leasePath);
    }
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function readPreviewProxyLease(
  absoluteProxyPath: string,
): PreviewProxyLeaseInfo | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(previewProxyLeasePath(absoluteProxyPath), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const info = parsed as Partial<PreviewProxyLeaseInfo>;
    if (typeof info.token !== 'string' || typeof info.renewedAt !== 'string'
      || !Number.isFinite(Date.parse(info.renewedAt))) return null;
    return info as PreviewProxyLeaseInfo;
  } catch {
    return null;
  }
}

function isLeaseActive(absoluteProxyPath: string, now: number, ttlMs: number): boolean {
  const info = readPreviewProxyLease(absoluteProxyPath);
  if (!info) return false;
  return now - Date.parse(info.renewedAt) <= ttlMs;
}

/**
 * 获取代理生成/读取租约。租约文件 `<proxy>.lease` 记录 pid/token/时间戳；
 * 生成期间每 5 秒续租，完成/失败/取消后释放。进程崩溃后心跳停止，
 * 超过 TTL 的租约可被清理函数删除。
 */
export function acquirePreviewProxyLease(
  absoluteProxyPath: string,
  input: { assetId: string; fingerprint: string },
): PreviewProxyLease {
  const leasePath = previewProxyLeasePath(absoluteProxyPath);
  // 同进程已由 inflight 去重；这里再挡住另一个进程正在使用的活动租约，
  // 避免互相覆盖心跳。进程崩溃后的过期租约允许直接接管。
  const existingLease = readPreviewProxyLease(absoluteProxyPath);
  if (existingLease && Date.now() - Date.parse(existingLease.renewedAt) <= PREVIEW_PROXY_LEASE_TTL_MS) {
    throw new Error('该预览代理正在生成或使用中');
  }
  fs.mkdirSync(path.dirname(leasePath), { recursive: true });
  const token = randomUUID();
  const startedAt = new Date().toISOString();
  const info: PreviewProxyLeaseInfo = {
    assetId: input.assetId,
    fingerprint: input.fingerprint,
    profileVersion: PREVIEW_PROXY_PROFILE_VERSION,
    pid: process.pid,
    token,
    startedAt,
    renewedAt: startedAt,
  };
  writeLeaseFile(leasePath, info);
  const timer = setInterval(() => {
    info.renewedAt = new Date().toISOString();
    try {
      writeLeaseFile(leasePath, info);
    } catch {
      // 心跳失败不中断正在运行的 FFmpeg；清理函数仍会按 TTL 判断。
    }
  }, PREVIEW_PROXY_LEASE_HEARTBEAT_MS);
  timer.unref?.();
  let released = false;
  return {
    path: leasePath,
    token,
    renew() {
      if (released) return;
      info.renewedAt = new Date().toISOString();
      try {
        writeLeaseFile(leasePath, info);
      } catch {
        // 同上：续租失败不改变已开始的生成结果。
      }
    },
    release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      try {
        const current = readPreviewProxyLease(absoluteProxyPath);
        if (current?.token === token) fs.rmSync(leasePath, { force: true });
      } catch {
        // 租约文件可能已被清理；释放是幂等的。
      }
    },
  };
}

export interface PreviewProxyCleanupOptions {
  /** 删除最后修改超过该时长的代理（默认 7 天）。 */
  maxAgeMs?: number;
  /** 缓存总量上限（默认 2 GiB）；只删除无租约代理，租约内不会被删。 */
  maxBytes?: number;
  /** 租约超过该时长未续租即视为过期（默认 15 分钟）。 */
  leaseTtlMs?: number;
  /** 无租约 `.part` 至少保留该时长，避免误删别进程刚创建的文件（默认 1 小时）。 */
  orphanPartAgeMs?: number;
  now?: () => number;
}

export interface PreviewProxyCleanupResult {
  deletedProxies: number;
  deletedPartFiles: number;
  deletedLeaseFiles: number;
  preservedLeased: number;
  freedBytes: number;
  errors: number;
}

const DEFAULT_CLEANUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CLEANUP_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_ORPHAN_PART_AGE_MS = 60 * 60 * 1000;

function previewCacheRoot(): string {
  return path.join(dataRoot(), 'storage', 'live-mixcut', 'cache', 'previews');
}

function walkFiles(directory: string): string[] {
  const files: string[] = [];
  const walk = (current: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) files.push(absolute);
    }
  };
  walk(directory);
  return files;
}

/** 从 `.part.mp4` 临时文件推导最终代理路径。 */
function finalPathOfPart(partPath: string): string | null {
  const match = /\.([0-9a-f-]{36})\.part\.mp4$/i.exec(partPath);
  return match ? partPath.slice(0, match.index) : null;
}

/**
 * 受控预览代理缓存清理。
 *
 * 只扫描 `dataRoot()/storage/live-mixcut/cache/previews`：
 * - 租约内（未过期）的代理及其 `.part` 一律保留；
 * - 过期租约、无租约且超过保留时长的孤立 `.part` 删除；
 * - 超过 maxAgeMs 的无租约代理删除；
 * - 超过 maxBytes 时从最旧的无租约代理开始删，直到回到上限之下。
 *
 * 不触碰原片目录、缩略图、正式来源或正式候选。
 */
export async function cleanupAssetPreviewProxyCache(
  options: PreviewProxyCleanupOptions = {},
): Promise<PreviewProxyCleanupResult> {
  const root = previewCacheRoot();
  const result: PreviewProxyCleanupResult = {
    deletedProxies: 0,
    deletedPartFiles: 0,
    deletedLeaseFiles: 0,
    preservedLeased: 0,
    freedBytes: 0,
    errors: 0,
  };
  if (!fs.existsSync(root)) return result;

  const now = options.now?.() ?? Date.now();
  const leaseTtlMs = options.leaseTtlMs ?? PREVIEW_PROXY_LEASE_TTL_MS;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_CLEANUP_MAX_AGE_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_CLEANUP_MAX_BYTES;
  const orphanPartAgeMs = options.orphanPartAgeMs ?? DEFAULT_ORPHAN_PART_AGE_MS;
  const files = walkFiles(root);
  const activeProxyPaths = new Set<string>();

  // 先处理租约，建立受保护集合。无效/过期租约立即删除。
  for (const file of files) {
    if (!file.endsWith('.lease')) continue;
    const proxyPath = file.slice(0, -'.lease'.length);
    const info = readPreviewProxyLease(proxyPath);
    if (info && now - Date.parse(info.renewedAt) <= leaseTtlMs) {
      activeProxyPaths.add(proxyPath);
      result.preservedLeased += 1;
      continue;
    }
    try {
      fs.rmSync(file, { force: true });
      result.deletedLeaseFiles += 1;
    } catch {
      result.errors += 1;
    }
  }

  // 孤立 `.part`：没有活动租约且超过保留时长才删除。
  for (const file of files) {
    if (!file.endsWith('.part.mp4')) continue;
    const finalPath = finalPathOfPart(file);
    if (finalPath && activeProxyPaths.has(finalPath)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(file);
    } catch {
      continue;
    }
    if (now - stat.mtimeMs < orphanPartAgeMs) continue;
    try {
      fs.rmSync(file, { force: true });
      result.deletedPartFiles += 1;
      result.freedBytes += stat.size;
    } catch {
      result.errors += 1;
    }
  }

  type ProxyEntry = { file: string; size: number; mtimeMs: number };
  const proxies: ProxyEntry[] = [];
  for (const file of files) {
    if (!file.endsWith('.mp4') || file.endsWith('.part.mp4')) continue;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) continue;
      proxies.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      continue;
    }
  }

  const deleted = new Set<string>();
  // 超龄代理（只删无租约的）。
  for (const entry of proxies) {
    if (activeProxyPaths.has(entry.file)) continue;
    if (now - entry.mtimeMs <= maxAgeMs) continue;
    try {
      fs.rmSync(entry.file, { force: true });
      deleted.add(entry.file);
      result.deletedProxies += 1;
      result.freedBytes += entry.size;
    } catch {
      result.errors += 1;
    }
  }

  // 总量上限：从最旧的无租约代理开始删；保护中的代理绝不删除。
  let remainingBytes = proxies
    .filter(entry => !deleted.has(entry.file))
    .reduce((total, entry) => total + entry.size, 0);
  if (remainingBytes > maxBytes) {
    const removable = proxies
      .filter(entry => !deleted.has(entry.file) && !activeProxyPaths.has(entry.file))
      .sort((left, right) => left.mtimeMs - right.mtimeMs || left.file.localeCompare(right.file));
    for (const entry of removable) {
      if (remainingBytes <= maxBytes) break;
      try {
        fs.rmSync(entry.file, { force: true });
        deleted.add(entry.file);
        result.deletedProxies += 1;
        result.freedBytes += entry.size;
        remainingBytes -= entry.size;
      } catch {
        result.errors += 1;
      }
    }
  }

  // 代理被删除后，对应的过期租约也不应残留。
  for (const file of files) {
    if (!file.endsWith('.lease')) continue;
    const proxyPath = file.slice(0, -'.lease'.length);
    if (!deleted.has(proxyPath)) continue;
    try {
      fs.rmSync(file, { force: true });
      result.deletedLeaseFiles += 1;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

const OPPORTUNISTIC_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
let lastOpportunisticCleanupAt = 0;

/** 预览生成前机会式清理：不阻塞请求，失败静默。 */
function maybeCleanupOpportunistically(): void {
  const now = Date.now();
  if (now - lastOpportunisticCleanupAt < OPPORTUNISTIC_CLEANUP_INTERVAL_MS) return;
  lastOpportunisticCleanupAt = now;
  void cleanupAssetPreviewProxyCache().catch(() => undefined);
}

function clearProxyFailure(absolutePath: string): void {
  lastFailures.delete(absolutePath);
}

/**
 * 确保受控预览代理可用。
 *
 * - 可直放原片返回 not_needed（调用方继续 Range 服务原片）；
 * - 已有代理文件返回 ready；
 * - 同 key 并发只生成一次，请求可分别取消等待；
 * - 生成前检查磁盘空间，写 `.part.mp4` 后原子 rename；失败删除残留；
 * - 生成前后复核原片身份，原片变化时失败但不会改写来源健康状态。
 */
export async function ensureAssetPreviewProxy(
  request: PreviewProxyRequest,
  options: PreviewProxyOptions = {},
): Promise<PreviewProxyResult> {
  const cancelled = () => processLifecycle.shuttingDown || options.signal?.aborted;
  if (cancelled()) return failure(CANCELLED_MESSAGE);

  let absolutePath: string;
  try {
    absolutePath = previewProxyAbsolutePath(request.assetId, request.fingerprint);
  } catch (error) {
    const message = cacheFilesystemFailure(error);
    if (message) return failure(message);
    throw error;
  }
  let generation = inflight.get(absolutePath);
  // 上一个任务已中止时，等它清理临时文件和租约后才重试。
  while (generation?.controller.signal.aborted) {
    await generation.result;
    if (cancelled()) return failure(CANCELLED_MESSAGE);
    generation = inflight.get(absolutePath);
  }
  if (!generation) {
    const controller = new AbortController();
    processLifecycle.requestControllers.add(controller);
    const result = generateProxy(request, absolutePath, options, controller.signal).finally(() => {
      inflight.delete(absolutePath);
      processLifecycle.requestControllers.delete(controller);
    });
    generation = { controller, result, waiters: 0 };
    inflight.set(absolutePath, generation);
  }
  return waitForProxyGeneration(generation, options.signal);
}

async function waitForProxyGeneration(generation: ProxyGeneration, signal?: AbortSignal): Promise<PreviewProxyResult> {
  generation.waiters += 1;
  let onAbort: (() => void) | undefined;
  try {
    if (!signal) return await generation.result;
    const cancellation = new Promise<PreviewProxyResult>(resolve => {
      onAbort = () => resolve(failure(CANCELLED_MESSAGE));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    return await Promise.race([generation.result, cancellation]);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    generation.waiters -= 1;
    if (generation.waiters === 0 && signal?.aborted) {
      generation.controller.abort();
      // 末个请求离开时，等待子进程退出并释放租约后才返回。
      await generation.result;
    }
  }
}

async function generateProxy(
  request: PreviewProxyRequest,
  absolutePath: string,
  options: PreviewProxyOptions,
  signal: AbortSignal,
): Promise<PreviewProxyResult> {
  const probe = options.probe ?? probeVideoMedia;
  const timeoutMs = options.timeoutMs ?? PREVIEW_PROXY_TIMEOUT_MS;
  const encode = options.encode;
  const transcode = encode ? createPreviewProxyTranscodeRunner({
    run: (args, opts) => encode(args, { ...opts, timeoutMs: opts?.timeoutMs ?? timeoutMs }),
  }) : runPreviewProxyTranscode;
  const relativePath = previewProxyRelativePath(request.assetId, request.fingerprint);
  let temporaryPath = '';
  let lease: PreviewProxyLease | null = null;
  try {
    let media: VideoMediaProbe | undefined;
    try {
      media = request.probe ?? await probe(request.sourceFilePath, { signal });
    } catch {
      // 探测失败与损坏文件都按媒体信息不可读处理。
    }
    signal.throwIfAborted();
    if (media && !media.errorMessage && isBrowserPlayableMedia(media, request.sourceFilePath)) {
      return { status: 'not_needed', absolutePath: null, relativePath: null };
    }
    if (!media || media.errorMessage || media.durationUs <= 0 || media.width <= 0 || media.height <= 0) {
      return failure('无法读取原片媒体信息，预览代理未生成；原片状态不会被标记为离线');
    }

    maybeCleanupOpportunistically();
    clearProxyFailure(absolutePath);
    if (fs.existsSync(absolutePath)) {
      try {
        const stat = fs.lstatSync(absolutePath);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
          clearProxyFailure(absolutePath);
          return { status: 'ready', absolutePath, relativePath };
        }
      } catch {
        // 损坏/不可读的缓存按未命中处理，下面重建。
      }
    }

    const validateSource = () => {
      try {
        assertProjectAssetFileIdentity(request.sourceFilePath, request.fileIdentity);
      } catch (error) {
        const code = filesystemErrorCode(error);
        if (code && /^E[A-Z0-9]+$/.test(code)) throw new Error('原片不可读或已离线，无法生成预览代理', { cause: error });
        throw error;
      }
    };
    validateSource();

    // 从磁盘空间检查开始就持有租约：清理函数不会删除本 key 的代理或
    // `.part`；心跳在 FFmpeg 编码期间持续续租。失败/取消也会在 finally 释放。
    lease = acquirePreviewProxyLease(absolutePath, {
      assetId: request.assetId,
      fingerprint: request.fingerprint,
    });

    const freeBytes = await (options.freeBytes ?? defaultFreeBytes)();
    signal.throwIfAborted();
    if (freeBytes < reserveBytes(request.fileIdentity.size)) {
      const message = `磁盘剩余空间不足，预览代理未生成（剩余 ${Math.floor(freeBytes / (1024 * 1024))}MB）`;
      lastFailures.set(absolutePath, message);
      return failure(message);
    }

    temporaryPath = `${absolutePath}.${randomUUID()}.part.mp4`;
    await transcode({
      assetId: request.assetId,
      sourcePath: request.sourceFilePath,
      temporaryPath,
      profile: CONTROLLED_CACHE_PROFILE,
      validateSource,
    }, { signal, timeoutMs });

    signal.throwIfAborted();
    const publishedStat = fs.lstatSync(temporaryPath);
    if (!publishedStat.isFile() || publishedStat.isSymbolicLink() || publishedStat.size <= 0) {
      throw new Error('预览代理产物不是有效的普通文件');
    }
    const proxyProbe = await probe(temporaryPath, { signal });
    signal.throwIfAborted();
    if (proxyProbe.errorMessage || proxyProbe.durationUs <= 0 || proxyProbe.width <= 0 || proxyProbe.height <= 0) {
      throw new Error('预览代理产物无法解码');
    }
    if (!sameFileIdentity(publishedStat, fs.lstatSync(temporaryPath))) {
      throw new Error('预览代理产物在校验期间发生变化');
    }
    validateSource();
    try {
      fs.renameSync(temporaryPath, absolutePath);
      temporaryPath = '';
    } catch (error) {
      // 另一个进程可能已原子发布同一 key；只要目标有效就复用。
      const current = fs.existsSync(absolutePath) ? fs.lstatSync(absolutePath) : null;
      if (!current || !current.isFile() || current.size <= 0) throw error;
    }
    clearProxyFailure(absolutePath);
    return { status: 'ready', absolutePath, relativePath };
  } catch (error) {
    const cancelled = signal.aborted || (error instanceof Error && error.name === 'AbortError');
    const message = cancelled
      ? CANCELLED_MESSAGE
      : cacheFilesystemFailure(error) ?? (error instanceof Error ? error.message : '预览代理生成失败');
    lastFailures.set(absolutePath, message);
    return failure(message);
  } finally {
    if (temporaryPath) {
      try {
        fs.rmSync(temporaryPath, { force: true });
      } catch {
        // Windows 上杀毒/索引可能短暂占用临时文件；不能让清理失败覆盖
        // 已经确定的失败结果。残留文件由受控缓存定期清理。
      }
    }
    lease?.release();
  }
}

/** 查询代理状态；needsProxy=false 时直接报告 not_needed。 */
export function getPreviewProxyStatus(
  assetId: string,
  fingerprint: string,
  needsProxy: boolean,
): PreviewProxyStatus {
  if (!needsProxy) return 'not_needed';
  const absolutePath = previewProxyAbsolutePath(assetId, fingerprint);
  if (inflight.has(absolutePath)) return 'generating';
  try {
    const stat = fs.lstatSync(absolutePath);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) return 'ready';
  } catch {
    // 尚未生成。
  }
  if (lastFailures.has(absolutePath)) return 'failed';
  if (isLeaseActive(absolutePath, Date.now(), PREVIEW_PROXY_LEASE_TTL_MS)) return 'generating';
  // 需要代理、尚未生成、没有失败也没有活动租约/在飞任务：明确说 pending，不伪装成 generating。
  return 'pending';
}
