import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { dataRoot } from '../data-root.ts';
import { probeVideoMedia, runFfmpeg, type VideoMediaProbe } from '../ffmpeg.ts';
import { assertNoStorageSymlink } from '../media-core/storage-path.ts';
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
export type PreviewProxyStatus = 'not_needed' | 'ready' | 'generating' | 'failed';

/**
 * 代理规格版本。参数变化必须推进版本号，否则旧缓存会被错误复用。
 * 当前规格：H.264 / yuv420p / AAC 128k / CRF19 / +faststart，高度不超过 720。
 */
export const PREVIEW_PROXY_PROFILE_VERSION = 'asset-preview-h264-720p-v1';

/** 代理缓存最小预留空间；原片越大需要的预留越多，但不超过 512 MiB。 */
export const PREVIEW_PROXY_MIN_FREE_BYTES = 64 * 1024 * 1024;
const PREVIEW_PROXY_MAX_RESERVE_BYTES = 512 * 1024 * 1024;
const PREVIEW_PROXY_TIMEOUT_MS = 10 * 60 * 1000;

export interface PreviewProxyRequest {
  assetId: string;
  /** 素材内容指纹，可带或不带 `sha256:` 前缀。 */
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
  encode?: (args: string[], options: { signal?: AbortSignal; timeoutMs: number }) => Promise<void>;
  /** 覆盖探测；测试可注入兼容性判定所需结果。 */
  probe?: (filePath: string) => Promise<VideoMediaProbe>;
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
  const value = fingerprint.replace(/^sha256:/, '').replace(/[^0-9a-f]/gi, '').toLowerCase();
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
  } catch {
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

/** 单路生成去重：同一代理文件只允许一个 in-flight 任务。 */
const inflight = new Map<string, Promise<PreviewProxyResult>>();
/** 最近一次失败状态可查询；成功或重新开始生成时清除。 */
const lastFailures = new Map<string, string>();

function publishStatus(absolutePath: string): void {
  lastFailures.delete(absolutePath);
}

/**
 * 确保受控预览代理可用。
 *
 * - 可直放原片返回 not_needed（调用方继续 Range 服务原片）；
 * - 已有代理文件返回 ready；
 * - 同 key 并发只生成一次，其余请求等待同一个 Promise；
 * - 生成前检查磁盘空间，写 `.part.mp4` 后原子 rename；失败删除残留；
 * - 生成前后复核原片身份，原片变化时失败但不会改写来源健康状态。
 */
export async function ensureAssetPreviewProxy(
  request: PreviewProxyRequest,
  options: PreviewProxyOptions = {},
): Promise<PreviewProxyResult> {
  const probe = options.probe ?? probeVideoMedia;
  let media: VideoMediaProbe;
  try {
    media = request.probe ?? await probe(request.sourceFilePath);
  } catch {
    return failure('无法读取原片媒体信息，预览代理未生成；原片状态不会被标记为离线');
  }
  if (!media.errorMessage && isBrowserPlayableMedia(media, request.sourceFilePath)) {
    return { status: 'not_needed', absolutePath: null, relativePath: null };
  }
  if (media.errorMessage || media.durationUs <= 0 || media.width <= 0 || media.height <= 0) {
    return failure('无法读取原片媒体信息，预览代理未生成；原片状态不会被标记为离线');
  }

  const absolutePath = previewProxyAbsolutePath(request.assetId, request.fingerprint);
  publishStatus(absolutePath);
  const existing = inflight.get(absolutePath);
  if (existing) return existing;

  const task = generateProxy(request, absolutePath, options, probe)
    .finally(() => {
      if (inflight.get(absolutePath) === task) inflight.delete(absolutePath);
    });
  inflight.set(absolutePath, task);
  return task;
}

async function generateProxy(
  request: PreviewProxyRequest,
  absolutePath: string,
  options: PreviewProxyOptions,
  probe: (filePath: string) => Promise<VideoMediaProbe>,
): Promise<PreviewProxyResult> {
  const encode = options.encode ?? ((args, opts) => runFfmpeg(args, opts));
  const timeoutMs = options.timeoutMs ?? PREVIEW_PROXY_TIMEOUT_MS;
  const relativePath = previewProxyRelativePath(request.assetId, request.fingerprint);
  let temporaryPath = '';
  try {
    if (fs.existsSync(absolutePath)) {
      try {
        const stat = fs.lstatSync(absolutePath);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
          publishStatus(absolutePath);
          return { status: 'ready', absolutePath, relativePath };
        }
      } catch {
        // 损坏/不可读的缓存按未命中处理，下面重建。
      }
    }

    const sourceStat = fs.lstatSync(request.sourceFilePath);
    const freeBytes = await (options.freeBytes ?? defaultFreeBytes)();
    if (freeBytes < reserveBytes(sourceStat.size)) {
      const message = `磁盘剩余空间不足，预览代理未生成（剩余 ${Math.floor(freeBytes / (1024 * 1024))}MB）`;
      lastFailures.set(absolutePath, message);
      return failure(message);
    }

    const directory = path.dirname(absolutePath);
    fs.mkdirSync(directory, { recursive: true });
    temporaryPath = `${absolutePath}.${randomUUID()}.part.mp4`;
    if (options.signal?.aborted) throw new Error('预览代理生成已取消');
    // 代理只服务预览；生成前先确认原片仍是快速核验时的同一普通文件。
    assertProjectAssetFileIdentity(request.sourceFilePath, request.fileIdentity);

    await encode([
      '-y',
      '-i', request.sourceFilePath,
      '-map', '0:v:0',
      '-map', '0:a?',
      // 只缩放与像素格式归一，不应用色彩/LUT；只下采样不放大。
      '-vf', 'scale=-2:min(720\\,ih),format=yuv420p',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '19',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      '-f', 'mp4',
      '-y',
      temporaryPath,
    ], { signal: options.signal, timeoutMs });

    if (options.signal?.aborted) throw new Error('预览代理生成已取消');
    // FFmpeg 读取期间原片仍可能被替换；身份变化则删除产物，不发布。
    assertProjectAssetFileIdentity(request.sourceFilePath, request.fileIdentity);

    const proxyProbe = await probe(temporaryPath);
    if (proxyProbe.errorMessage || proxyProbe.durationUs <= 0 || proxyProbe.width <= 0 || proxyProbe.height <= 0) {
      throw new Error('预览代理产物无法解码');
    }
    const publishedStat = fs.lstatSync(temporaryPath);
    if (!publishedStat.isFile() || publishedStat.isSymbolicLink() || publishedStat.size <= 0) {
      throw new Error('预览代理产物不是有效的普通文件');
    }
    try {
      fs.renameSync(temporaryPath, absolutePath);
      temporaryPath = '';
    } catch (error) {
      // 另一个进程可能已原子发布同一 key；只要目标有效就复用。
      const current = fs.existsSync(absolutePath) ? fs.lstatSync(absolutePath) : null;
      if (!current || !current.isFile() || current.size <= 0) throw error;
    }
    publishStatus(absolutePath);
    return { status: 'ready', absolutePath, relativePath };
  } catch (error) {
    const cancelled = options.signal?.aborted === true || (error instanceof Error && /取消|abort/i.test(error.message));
    const message = cancelled
      ? '预览代理生成已取消'
      : error instanceof Error ? error.message : '预览代理生成失败';
    lastFailures.set(absolutePath, message);
    return failure(message);
  } finally {
    if (temporaryPath) {
      try {
        fs.rmSync(temporaryPath, { force: true });
      } catch {
        // Windows 上杀毒/索引可能短暂占用临时文件；不能让清理失败覆盖
        // 已经确定的 failed/cancelled 结果。下次同 key 会覆盖重建。
      }
    }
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
  if (lastFailures.has(absolutePath)) return 'failed';
  try {
    const stat = fs.lstatSync(absolutePath);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) return 'ready';
  } catch {
    // 尚未生成。
  }
  return 'generating';
}
