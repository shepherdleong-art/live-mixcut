import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { probeVideoMedia, runFfmpeg, type VideoMediaProbe } from '../../ffmpeg.ts';
import { assertNoStorageSymlink } from '../../media-core/storage-path.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { computeFileSha256, listAssetSources, sameFileIdentity, statIdentityJson, statMatchesIdentityJson, resolveSourceFilePath } from '../media-catalog.ts';
import { createPreviewProxyTranscodeRunner, runPreviewProxyTranscode } from './transcode.ts';
import {
  FILMSTRIP_FRAME_COUNT,
  PREVIEW_PROXY_PROFILE,
  describeProxyFailure,
  filmstripAbsolutePath,
  filmstripCacheRelativePath,
  getPreviewProxyRow,
  isDirectlyPlayable,
  choosePreviewSource,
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
 * - 先写临时文件，探测通过后只在空闲目标名上发布成品；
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
  encode?: typeof runFfmpeg;
  /** 测试注入：覆盖磁盘剩余空间检查。 */
  freeBytes?: (directory: string) => Promise<number>;
  linkFile?: typeof fsPromises.link;
  probe?: (filePath: string) => Promise<VideoMediaProbe>;
  now?: () => Date;
}

const PROXY_TIMEOUT_MS = 10 * 60 * 1000;
const FILMSTRIP_TIMEOUT_MS = 60_000;
const MIN_FREE_BYTES = 64 * 1024 * 1024;

const execFileAsync = promisify(execFile);

/** 硬链接和两个桌面系统的同卷移动均在目标已存在时拒绝发布。 */
async function publishProxyFile(temporary: string, target: string, options: GenerateProxyOptions): Promise<void> {
  try {
    await (options.linkFile ?? fsPromises.link)(temporary, target);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new Error('代理文件名已被占用，重试时将另选文件名');
    // exFAT 等移动素材盘不支持硬链接。使用同目录原子移动，不复制半成品。
    if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EACCES', 'EINVAL', 'UNKNOWN'].includes(code ?? '')) throw error;
  }

  try {
    if (process.platform === 'win32') {
      const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      await execFileAsync(powershell, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; [IO.File]::Move($env:MIXCUT_PROXY_TEMP, $env:MIXCUT_PROXY_TARGET)",
      ], { windowsHide: true, timeout: 30_000, signal: options.signal,
        env: { ...process.env, MIXCUT_PROXY_TEMP: temporary, MIXCUT_PROXY_TARGET: target } });
    } else if (process.platform === 'darwin') {
      const move = `ObjC.import('Foundation');
        function run(argv) {
          const error = Ref();
          if (!$.NSFileManager.defaultManager.moveItemAtPathToPathError(argv[0], argv[1], error)) {
            throw Error(ObjC.unwrap(error[0].localizedDescription));
          }
        }`;
      await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', move, temporary, target],
        { timeout: 30_000, signal: options.signal });
    } else {
      throw new Error('当前系统与素材盘不支持安全发布代理');
    }
  } catch (error) {
    if (fs.existsSync(target)) throw new Error('代理文件名已被占用，重试时将另选文件名');
    throw error;
  }
}

async function defaultFreeBytes(directory: string): Promise<number> {
  try {
    const stat = await fsPromises.statfs(directory);
    return stat.bavail * stat.bsize;
  } catch {
    // 某些文件系统不支持 statfs：不因检查器不可用阻断预览。
    return Number.MAX_SAFE_INTEGER;
  }
}

function fileIdentity(filePath: string): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    throw new Error('原片不可读或已离线', { cause: error });
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('原片不是安全的普通文件');
  return stat;
}

async function verifyPreviewSource(
  sourcePath: string, lastVerifiedIdentityJson: string | null, fingerprint: string,
  signal?: AbortSignal,
): Promise<fs.Stats> {
  const before = fileIdentity(sourcePath);
  if (!statMatchesIdentityJson(before, lastVerifiedIdentityJson)) {
    const digest = await computeFileSha256(sourcePath, signal).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new Error('原片不可读或已离线', { cause: error });
    });
    if (digest !== fingerprint.replace(/^sha256:/, '') || !sameFileIdentity(before, fileIdentity(sourcePath))) {
      throw new Error('原片内容与登记时不同，请重新链接或登记正确的原片');
    }
  }
  return before;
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
  expectedIdentity = fileIdentity(mediaPath),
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
      // 末帧可持续到容器结束。按 25fps 抽样的位置可能晚于实际视频的最后一个 PTS。
      // 从目标点往前找最近的视频帧；低帧率或片尾只剩音频时也能还原屏显内容。
      let lookbackUs = 1_000_000;
      while (!fs.existsSync(temporaryPath)) {
        const beginUs = Math.max(0, us - lookbackUs);
        await run([
          '-ss', (beginUs / 1_000_000).toFixed(6), '-i', mediaPath,
          '-t', ((us - beginUs + 1) / 1_000_000).toFixed(6), '-map', '0:v:0',
          '-vf', 'scale=320:320:force_original_aspect_ratio=decrease',
          '-fps_mode', 'passthrough', '-update', '1', '-q:v', '5', '-y', temporaryPath,
        ], { signal: options.signal, timeoutMs: FILMSTRIP_TIMEOUT_MS });
        if (beginUs === 0 && !fs.existsSync(temporaryPath)) throw new Error('时间轴缩略图没有生成');
        lookbackUs *= 2;
      }
      if (!sameFileIdentity(expectedIdentity, fileIdentity(mediaPath))) throw new Error('原片在准备时间轴期间发生变化');
      fs.renameSync(temporaryPath, absolutePath);
      entries.push({ us, relativePath });
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  }
  if (!sameFileIdentity(expectedIdentity, fileIdentity(mediaPath))) throw new Error('原片在准备时间轴期间发生变化');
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
  const probe = options.probe ?? ((filePath: string) => probeVideoMedia(filePath, { signal: options.signal }));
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
  const source = listAssetSources(db, assetId).find(item => item.id === row.sourceId);
  if (!source) {
    const reason = '原片来源已不存在，无法生成预览代理';
    updatePreviewProxyRow(db, row.id, { status: 'failed', failureReason: reason }, options.now);
    return { ok: false, reason };
  }
  let sourcePath: string;
  try {
    sourcePath = resolveSourceFilePath(source.locationJson);
  } catch {
    const reason = '原片来源位置无效，无法生成预览代理';
    updatePreviewProxyRow(db, row.id, { status: 'failed', failureReason: reason }, options.now);
    return { ok: false, reason };
  }

  updatePreviewProxyRow(db, row.id, { status: 'generating', failureReason: null }, options.now);
  let temporaryPath = '';
  try {
    options.signal?.throwIfAborted();
    const before = await verifyPreviewSource(sourcePath, source.lastVerifiedIdentityJson, row.contentFingerprint, options.signal);
    const media = await probe(sourcePath);
    options.signal?.throwIfAborted();
    if (media.errorMessage || media.durationUs <= 0 || media.width <= 0 || media.height <= 0) {
      throw new Error('原片不可读或媒体信息不完整');
    }
    const direct = isDirectlyPlayable(media, sourcePath);
    if (!direct) {
      const directory = assertNoStorageSymlink(row.sourceDirectory, path.dirname(row.proxyPath), { allowAbsolute: true });
      await fsPromises.mkdir(directory, { recursive: true });
      const freeBytes = await (options.freeBytes ?? defaultFreeBytes)(directory);
      if (freeBytes < MIN_FREE_BYTES) throw new Error('目标磁盘空间不足');
    }
    // 缩略图直接从原片取，不依赖代理是否就绪；可直接播放的素材也走同一条路径。
    const entries = await materializeFilmstrip(row, sourcePath, media.durationUs, options, before);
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

    const transcode = options.encode ? createPreviewProxyTranscodeRunner({ run: options.encode }) : runPreviewProxyTranscode;
    const validateSource = () => {
      if (!sameFileIdentity(before, fileIdentity(sourcePath))) throw new Error('原片在生成代理期间发生变化');
    };
    temporaryPath = `${row.proxyPath}.${randomUUID()}.part.mp4`;
    await transcode({
      assetId, sourcePath, temporaryPath, media, validateSource,
      profile: { cpuFilter: previewProxyScaleFilter(), cpuCrf: 23, hardware: 'cuda' },
    }, { signal: options.signal, timeoutMs: PROXY_TIMEOUT_MS });
    options.signal?.throwIfAborted();
    const published = fs.lstatSync(temporaryPath);
    if (!published.isFile() || published.size <= 0) throw new Error('预览代理产物不是有效文件');
    const proxyProbe = await probe(temporaryPath);
    if (proxyProbe.errorMessage || proxyProbe.durationUs <= 0 || proxyProbe.width <= 0 || proxyProbe.height <= 0) {
      throw new Error('预览代理产物无法解码');
    }
    options.signal?.throwIfAborted();
    validateSource();
    if (!sameFileIdentity(published, fs.lstatSync(temporaryPath))) throw new Error('预览代理产物在校验期间发生变化');
    assertNoStorageSymlink(row.sourceDirectory, path.dirname(row.proxyPath), { allowAbsolute: true });
    await publishProxyFile(temporaryPath, row.proxyPath, options);
    updatePreviewProxyRow(db, row.id, {
      status: 'ready',
      failureReason: null,
      mediaJson: JSON.stringify({
        width: proxyProbe.width,
        height: proxyProbe.height,
        durationUs: proxyProbe.durationUs,
        sourceDurationUs: media.durationUs,
        proxyIdentity: statIdentityJson(published),
      }),
      filmstripJson: JSON.stringify({ entries }),
      readyAt: new Date().toISOString(),
      priorityAt: null,
      attemptCount: row.attemptCount + 1,
    }, options.now);
    return { ok: true };
  } catch (error) {
    if (processLifecycle.shuttingDown) {
      updatePreviewProxyRow(db, row.id, { status: 'pending', failureReason: null }, options.now);
      return { ok: false };
    }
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
  try {
    let mediaPath: string;
    let durationUs: number;
    let before: fs.Stats;
    if (proxyRow && isProxyReadable(proxyRow)) {
      mediaPath = proxyRow.proxyPath;
      const registered = JSON.parse(proxyRow.mediaJson) as { sourceDurationUs: number };
      durationUs = registered.sourceDurationUs;
      before = fileIdentity(mediaPath);
    } else {
      const source = choosePreviewSource(listAssetSources(db, assetId));
      if (!source) return { ok: false, reason: '原片离线，暂时不能准备时间轴缩略图' };
      mediaPath = resolveSourceFilePath(source.locationJson);
      before = await verifyPreviewSource(mediaPath, source.lastVerifiedIdentityJson, asset.contentFingerprint, options.signal);
      const media = await (options.probe ?? probeVideoMedia)(mediaPath);
      if (media.errorMessage || media.durationUs <= 0) return { ok: false, reason: '无法读取原片媒体信息' };
      durationUs = media.durationUs;
    }
    const entries = await materializeFilmstrip(
      { assetId, contentFingerprint: asset.contentFingerprint }, mediaPath, durationUs, options, before,
    );
    writeAssetFilmstrip(db, {
      projectId,
      assetId,
      contentFingerprint: asset.contentFingerprint,
      mediaPath,
      durationUs,
      entries,
    }, options.now);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: describeProxyFailure(error) };
  }
}

/** 供诊断与验收读取的代理规格版本。 */
export { PREVIEW_PROXY_PROFILE };
