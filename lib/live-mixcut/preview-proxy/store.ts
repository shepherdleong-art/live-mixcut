import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { dataRoot } from '../../data-root.ts';
import { probeVideoMedia, type VideoMediaProbe } from '../../ffmpeg.ts';
import { assertNoStorageSymlink } from '../../media-core/storage-path.ts';
import { BatchDomainError } from '../errors.ts';
import { assetFingerprintDigest } from '../fingerprint-format.ts';
import { previewProxyAbsolutePath } from '../asset-preview-proxy.ts';
import { projectAssetFileIdentity } from '../project-asset-media.ts';
import {
  listAssetSources,
  listAssetSourcesForAssets,
  parseStatIdentityJson,
  statMatchesIdentityJson,
  type FileStatIdentity,
  resolveSourceFilePath,
  type BatchAssetSourceView,
} from '../media-catalog.ts';
import { getFormulaCollection } from '../formula/collection-store.ts';
import { getFormulaMaterialIndex } from '../formula/material-bindings.ts';
import { BATCH_PROXY_LONG_EDGE, BATCH_PROXY_SHORT_EDGE } from './batch-size.ts';

/**
 * 批次预览代理（人工有效片段快速保存规格）。
 *
 * 与旧的受控缓存代理不同，这一版把代理写在原片旁边的 `proxy` 子目录，
 * 让剪辑师能带走整个素材文件夹并在多个批次复用：
 *   A机/IMG_9959.MP4  →  A机/proxy/IMG_9959_proxy.mp4
 *
 * 数据库只登记工作台生成的对应关系、准备状态和时间轴缩略图，原片内容
 * 永远不被改写；重新扫描素材目录时按这份登记和文件名规则排除代理。
 */

export const PREVIEW_PROXY_PROFILE = 'preview-proxy-720p-h264-v2';

/** 代理目录名，同时也是重新扫描素材目录时要跳过的目录名。 */
export const PREVIEW_PROXY_DIRECTORY = 'proxy';
/** 代理文件名后缀；重新扫描时同样跳过。 */
export const PREVIEW_PROXY_SUFFIX = '_proxy';

/** 时间轴缩略图数量；与片段编辑器固定取样点一致。 */
export const FILMSTRIP_FRAME_COUNT = 8;

export type PreviewProxyStatus = 'pending' | 'generating' | 'ready' | 'not_needed' | 'failed';
export type BatchPreviewMode = 'enabled' | 'skipped';

export interface PreviewProxyRow {
  id: string;
  projectId: string;
  assetId: string;
  contentFingerprint: string;
  sourceId: string;
  sourceKind: 'linked' | 'managed';
  sourceDirectory: string;
  proxyFileName: string;
  proxyPath: string;
  profileVersion: string;
  status: PreviewProxyStatus;
  failureReason: string | null;
  mediaJson: string;
  filmstripJson: string;
  priorityAt: string | null;
  attemptCount: number;
  readyAt: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface FilmstripEntry {
  /** 在原片时间轴上的取样点（微秒）。 */
  us: number;
  /** 相对 dataRoot() 的受控缓存路径。 */
  relativePath: string;
}

export interface PreviewProxyItemView {
  assetId: string;
  assetName: string;
  logicalCodes: string[];
  status: PreviewProxyStatus;
  progressPercent: number | null;
  /** 失败时的具体原因（目录只读、空间不足、原片不可读等）。 */
  failureReason: string | null;
  /** 原片当前是否可读；false 时状态区要标「原片离线」。 */
  originalOnline: boolean;
  /** 代理文件当前是否可读。 */
  proxyReadable: boolean;
  proxyFileName: string | null;
  /** 可直接播放原片时说明为什么不需要代理。 */
  directPlayable: boolean;
  width: number | null;
  height: number | null;
  durationUs: number | null;
  priority: boolean;
  filmstrip: FilmstripEntry[];
  updatedAt: string | null;
}

export interface PreviewProxyView {
  batchId: string;
  mode: BatchPreviewMode | null;
  decidedAt: string | null;
  editable: boolean;
  /** 逐条状态；顺序即队列顺序（被点开的素材排在前面）。 */
  items: PreviewProxyItemView[];
  counts: Record<PreviewProxyStatus, number>;
  processing: string | null;
  lastFailure: { assetId: string; reason: string } | null;
}

function nowIso(now?: () => Date): string {
  return (now?.() ?? new Date()).toISOString();
}

function hash(value: string, length = 12): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

/**
 * 720p 及以下、容器和音轨都能直放的 H.264 不需要代理。
 * 显示尺寸已按旋转归一，所以按「长边 ≤ 1280 且短边 ≤ 720」判断横竖屏。
 */
export function isDirectlyPlayable(media: VideoMediaProbe, filePath: string): boolean {
  const codec = (media.videoCodec || '').toLowerCase();
  const pixelFormat = (media.pixelFormat || '').toLowerCase();
  const audioSafe = !media.hasAudio || ['aac', 'mp3'].includes((media.audioCodec ?? '').toLowerCase());
  const extension = path.extname(filePath).toLowerCase();
  // .mov 即使内部是 H.264，容器兼容性也不稳定，统一走代理。
  const containerSafe = extension === '.mp4' || extension === '.webm';
  const longEdge = Math.max(media.width, media.height);
  const shortEdge = Math.min(media.width, media.height);
  return codec === 'h264' && pixelFormat === 'yuv420p' && audioSafe && containerSafe
    && longEdge <= BATCH_PROXY_LONG_EDGE && shortEdge <= BATCH_PROXY_SHORT_EDGE;
}

/**
 * 代理尺寸：横屏放入 1280 × 720，竖屏放入 720 × 1280，小画面不放大。
 * 用 ffmpeg 表达式实现，force_divisible_by=2 保证 yuv420p 合法。
 */
export function previewProxyScaleFilter(): string {
  // 分项拼接。生产构建合并相邻模板字符串时曾丢失宽度表达式末尾的 ))'。
  return [
    `scale=w='if(gt(iw,ih),min(iw,${BATCH_PROXY_LONG_EDGE}),min(iw,${BATCH_PROXY_SHORT_EDGE}))'`,
    `h='if(gt(iw,ih),min(ih,${BATCH_PROXY_SHORT_EDGE}),min(ih,${BATCH_PROXY_LONG_EDGE}))'`,
    'force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p',
  ].join(':');
}

/** 代理文件名：`<原片基名>_proxy.mp4`，同目录重名时追加指纹短码。 */
export function previewProxyFileName(
  sourceFileName: string,
  fingerprint: string,
  disambiguate = false,
): string {
  const base = path.parse(sourceFileName).name;
  const raw = assetFingerprintDigest(fingerprint).replace(/[^0-9a-f]/gi, '').toLowerCase();
  const suffix = disambiguate ? `-${(raw || hash(sourceFileName, 16)).slice(0, 8)}` : '';
  return `${base}${PREVIEW_PROXY_SUFFIX}${suffix}.mp4`;
}

/** 判断某个文件名是否是工作台生成的预览代理（含未完成的临时文件）。 */
export function isPreviewProxyArtifact(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.part.mp4')) return true;
  const parsed = path.parse(lower);
  if (parsed.ext !== '.mp4') return false;
  return new RegExp(`${PREVIEW_PROXY_SUFFIX.replace('_', '_')}(-[0-9a-f]{8})?$`).test(parsed.name);
}

export function sourceDirectoryOf(source: BatchAssetSourceView): string {
  return path.dirname(resolveSourceFilePath(source.locationJson));
}

function sourceNameOf(source: BatchAssetSourceView): string {
  return path.basename(resolveSourceFilePath(source.locationJson));
}

export function proxyDirectoryFor(sourceDirectory: string): string {
  return path.join(sourceDirectory, PREVIEW_PROXY_DIRECTORY);
}

export function getBatchPreviewMode(
  db: Database.Database,
  projectId: string,
  batchId: string,
): { mode: BatchPreviewMode; decidedAt: string } | null {
  const row = db.prepare(`
    SELECT mode, decidedAt FROM live_mixcut_batch_preview_proxy_settings
    WHERE batchId = ? AND projectId = ?
  `).get(batchId, projectId) as { mode: BatchPreviewMode; decidedAt: string } | undefined;
  return row ?? null;
}

export function setBatchPreviewMode(
  db: Database.Database,
  projectId: string,
  batchId: string,
  mode: BatchPreviewMode,
  now?: () => Date,
): void {
  const timestamp = nowIso(now);
  db.prepare(`
    INSERT INTO live_mixcut_batch_preview_proxy_settings (batchId, projectId, mode, decidedAt, updatedAt)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(batchId) DO UPDATE SET mode = excluded.mode, updatedAt = excluded.updatedAt
  `).run(batchId, projectId, mode, timestamp, timestamp);
}

/** 批次内需要预览代理的素材（有正式来源、未停用、有编号）。 */
export function listBatchPreviewAssets(
  db: Database.Database,
  projectId: string,
  batchId: string,
): Array<{ assetId: string; contentFingerprint: string; names: string[]; logicalCodes: string[] }> {
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const usable = index.bindings.filter(binding => binding.logicalCode && binding.excludedReason !== 'preview');
  const grouped = new Map<string, { assetId: string; contentFingerprint: string; names: string[]; logicalCodes: string[] }>();
  for (const binding of usable) {
    const current = grouped.get(binding.assetId);
    if (current) {
      if (!current.names.includes(binding.sourceName)) current.names.push(binding.sourceName);
      if (binding.logicalCode && !current.logicalCodes.includes(binding.logicalCode)) {
        current.logicalCodes.push(binding.logicalCode);
      }
      continue;
    }
    grouped.set(binding.assetId, {
      assetId: binding.assetId,
      contentFingerprint: binding.contentFingerprint,
      names: [binding.sourceName],
      logicalCodes: binding.logicalCode ? [binding.logicalCode] : [],
    });
  }
  return [...grouped.values()];
}

export function choosePreviewSource(sources: BatchAssetSourceView[]): BatchAssetSourceView | null {
  const formal = sources.filter(source => source.sourceKind === 'linked' || source.sourceKind === 'managed');
  return formal.find(source => source.health === 'healthy') ?? formal[0] ?? null;
}

export function getPreviewProxyRow(
  db: Database.Database,
  projectId: string,
  assetId: string,
): PreviewProxyRow | null {
  return (db.prepare(`
    SELECT * FROM live_mixcut_asset_preview_proxies
    WHERE projectId = ? AND assetId = ? AND profileVersion = ?
  `).get(projectId, assetId, PREVIEW_PROXY_PROFILE) as PreviewProxyRow | undefined) ?? null;
}

/**
 * 决定这条原片的代理文件名。
 *
 * 同目录同名异扩展（IMG_1.MP4 / IMG_1.MOV）或已存在无关同名文件时，
 * 追加指纹短码分别定位；已经登记给本素材的文件保持稳定，重试不会换名。
 */
export function resolvePreviewProxyTarget(
  db: Database.Database,
  projectId: string,
  assetId: string,
  source: BatchAssetSourceView,
  fingerprint: string,
): { proxyFileName: string; proxyPath: string; sourceDirectory: string } {
  const sourceDirectory = sourceDirectoryOf(source);
  const sourceName = sourceNameOf(source);
  const directory = proxyDirectoryFor(sourceDirectory);
  const existing = getPreviewProxyRow(db, projectId, assetId);
  if (existing && existing.sourceDirectory === sourceDirectory && isProxyReadable(existing)) {
    return { sourceDirectory, proxyFileName: existing.proxyFileName, proxyPath: existing.proxyPath };
  }
  const reserved = db.prepare(`SELECT 1 FROM live_mixcut_asset_preview_proxies
    WHERE proxyPath = ? AND id <> ? LIMIT 1`);
  for (let attempt = 0; ; attempt++) {
    const suffix = attempt < 2 ? fingerprint : hash(`${fingerprint}:${attempt}`);
    const proxyFileName = previewProxyFileName(sourceName, suffix, attempt > 0);
    const proxyPath = path.join(directory, proxyFileName);
    if (reserved.get(proxyPath, existing?.id ?? '') || fs.existsSync(proxyPath)) continue;
    return { proxyFileName, proxyPath, sourceDirectory };
  }
}

/** 登记/更新一条素材的代理准备任务；已有成品或登记时保持状态。 */
export function upsertPreviewProxyRow(
  db: Database.Database,
  input: {
    projectId: string;
    assetId: string;
    contentFingerprint: string;
    source: BatchAssetSourceView;
    fingerprint: string;
    /** 明确要求重新准备（重试）时把 failed 重置为 pending。 */
    retry?: boolean;
    /** 用户点开这条素材：提到待处理队列首位。 */
    prioritize?: boolean;
    now?: () => Date;
  },
): PreviewProxyRow {
  const timestamp = nowIso(input.now);
  return db.transaction(() => {
    const existing = getPreviewProxyRow(db, input.projectId, input.assetId);
    const target = resolvePreviewProxyTarget(
      db,
      input.projectId,
      input.assetId,
      input.source,
      input.fingerprint,
    );
    if (existing) {
      const nextStatus: PreviewProxyStatus = input.retry && (existing.status === 'failed' || existing.status === 'not_needed')
        ? 'pending'
        : existing.status;
      db.prepare(`
        UPDATE live_mixcut_asset_preview_proxies
        SET sourceId = ?, sourceKind = ?, sourceDirectory = ?, proxyFileName = ?, proxyPath = ?,
            status = ?, failureReason = CASE WHEN ? THEN NULL ELSE failureReason END,
            priorityAt = CASE WHEN ? THEN ? ELSE priorityAt END,
            updatedAt = ?
        WHERE id = ?
      `).run(
        input.source.id,
        input.source.sourceKind,
        target.sourceDirectory,
        target.proxyFileName,
        target.proxyPath,
        nextStatus,
        input.retry ? 1 : 0,
        input.prioritize ? 1 : 0,
        timestamp,
        timestamp,
        existing.id,
      );
      return getPreviewProxyRow(db, input.projectId, input.assetId)!;
    }
    const id = randomUUID();
    db.prepare(`
      INSERT INTO live_mixcut_asset_preview_proxies
        (id, projectId, assetId, contentFingerprint, sourceId, sourceKind, sourceDirectory,
         proxyFileName, proxyPath, profileVersion, status, failureReason, mediaJson, filmstripJson,
         priorityAt, attemptCount, readyAt, updatedAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '{}', '{}', ?, 0, NULL, ?, ?)
    `).run(
      id,
      input.projectId,
      input.assetId,
      input.contentFingerprint,
      input.source.id,
      input.source.sourceKind,
      target.sourceDirectory,
      target.proxyFileName,
      target.proxyPath,
      PREVIEW_PROXY_PROFILE,
      input.prioritize ? timestamp : null,
      timestamp,
      timestamp,
    );
    return getPreviewProxyRow(db, input.projectId, input.assetId)!;
  }).immediate();
}

export function updatePreviewProxyRow(
  db: Database.Database,
  rowId: string,
  patch: {
    status?: PreviewProxyStatus;
    failureReason?: string | null;
    mediaJson?: string;
    filmstripJson?: string;
    readyAt?: string | null;
    attemptCount?: number;
    priorityAt?: string | null;
  },
  now?: () => Date,
): void {
  const current = db.prepare('SELECT * FROM live_mixcut_asset_preview_proxies WHERE id = ?')
    .get(rowId) as PreviewProxyRow | undefined;
  if (!current) return;
  db.prepare(`
    UPDATE live_mixcut_asset_preview_proxies
    SET status = ?, failureReason = ?, mediaJson = ?, filmstripJson = ?,
        readyAt = ?, attemptCount = ?, priorityAt = ?, updatedAt = ?
    WHERE id = ?
  `).run(
    patch.status ?? current.status,
    patch.failureReason === undefined ? current.failureReason : patch.failureReason,
    patch.mediaJson ?? current.mediaJson,
    patch.filmstripJson ?? current.filmstripJson,
    patch.readyAt === undefined ? current.readyAt : patch.readyAt,
    patch.attemptCount ?? current.attemptCount,
    patch.priorityAt === undefined ? current.priorityAt : patch.priorityAt,
    nowIso(now),
    rowId,
  );
}

/** 进程重启后把遗留的「生成中」收敛为待处理，避免状态永远卡住。 */
export function recoverPreviewProxyRows(db: Database.Database): number {
  return db.prepare(`
    UPDATE live_mixcut_asset_preview_proxies
    SET status = 'pending', updatedAt = ?
    WHERE status = 'generating'
  `).run(nowIso()).changes;
}

/** 该素材登记的代理是否仍可读（成品完整写入后才算）。 */
export function readableProxyIdentity(row: PreviewProxyRow | null): FileStatIdentity | null {
  if (!row || row.status !== 'ready') return null;
  try {
    const absolutePath = assertNoStorageSymlink(row.sourceDirectory, row.proxyPath, { allowAbsolute: true });
    const stat = fs.lstatSync(absolutePath);
    const identity = JSON.parse(row.mediaJson).proxyIdentity;
    return stat.isFile() && stat.size > 0 && statMatchesIdentityJson(stat, identity ?? null)
      ? parseStatIdentityJson(identity) : null;
  } catch {
    return null;
  }
}

export function isProxyReadable(row: PreviewProxyRow | null): boolean {
  return readableProxyIdentity(row) !== null;
}

/** 只返回与成片保存的原片身份匹配的代理。 */
export function readFrozenAssetPreviewProxy(db: Database.Database, projectId: string, assetId: string, fingerprint: string) {
  const row = getPreviewProxyRow(db, projectId, assetId);
  if (row?.contentFingerprint !== fingerprint) return null;
  const identity = readableProxyIdentity(row);
  return identity ? { absolutePath: row.proxyPath, identity, mimeType: 'video/mp4', previewSource: 'proxy' as const } : null;
}

/** 用已核对的素材身份查旧缓存，只读取已发布的文件。 */
export function readLegacyPreviewProxy(assetId: string, fingerprint: string) {
  try {
    const file = previewProxyAbsolutePath(assetId, fingerprint);
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size > 0 ? { path: file, identity: projectAssetFileIdentity(stat) } : null;
  } catch {
    return null;
  }
}

export function filmstripCacheRelativePath(
  assetId: string,
  fingerprint: string,
  index: number,
): string {
  const raw = assetFingerprintDigest(fingerprint).replace(/[^0-9a-f]/gi, '').toLowerCase();
  return path.join(
    'storage',
    'live-mixcut',
    'cache',
    'filmstrip',
    hash(assetId, 16),
    `${raw.slice(0, 24)}-${PREVIEW_PROXY_PROFILE}`,
    `${String(index + 1).padStart(2, '0')}.jpg`,
  );
}

export function filmstripAbsolutePath(relativePath: string): string {
  return assertNoStorageSymlink(dataRoot(), relativePath);
}

export function readFilmstrip(row: PreviewProxyRow | null): FilmstripEntry[] {
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.filmstripJson) as { entries?: FilmstripEntry[] };
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(entry => typeof entry.us === 'number' && typeof entry.relativePath === 'string'
      && fs.existsSync(filmstripAbsolutePath(entry.relativePath)));
  } catch {
    return [];
  }
}

export interface AssetFilmstripRow {
  projectId: string;
  assetId: string;
  contentFingerprint: string;
  mediaPath: string;
  durationUs: number;
  profileVersion: string;
  entriesJson: string;
  updatedAt: string;
}

/**
 * 时间轴缩略图与代理开关解耦：片段编辑器随时需要拖动看画面，
 * 即使批次跳过批量代理也要能准备一次并复用。
 */
export function readAssetFilmstrip(
  db: Database.Database,
  projectId: string,
  assetId: string,
): { row: AssetFilmstripRow | null; entries: FilmstripEntry[] } {
  const row = (db.prepare(`
    SELECT * FROM live_mixcut_asset_filmstrips WHERE projectId = ? AND assetId = ?
  `).get(projectId, assetId) as AssetFilmstripRow | undefined) ?? null;
  if (!row) return { row: null, entries: [] };
  try {
    const parsed = JSON.parse(row.entriesJson) as { entries?: FilmstripEntry[] };
    const entries = Array.isArray(parsed.entries) ? parsed.entries.filter(entry =>
      typeof entry.us === 'number' && typeof entry.relativePath === 'string'
      && fs.existsSync(filmstripAbsolutePath(entry.relativePath))) : [];
    return { row, entries };
  } catch {
    return { row, entries: [] };
  }
}

export function writeAssetFilmstrip(
  db: Database.Database,
  input: {
    projectId: string;
    assetId: string;
    contentFingerprint: string;
    mediaPath: string;
    durationUs: number;
    entries: FilmstripEntry[];
  },
  now?: () => Date,
): void {
  db.prepare(`
    INSERT INTO live_mixcut_asset_filmstrips
      (projectId, assetId, contentFingerprint, mediaPath, durationUs, profileVersion, entriesJson, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(projectId, assetId) DO UPDATE SET
      contentFingerprint = excluded.contentFingerprint, mediaPath = excluded.mediaPath,
      durationUs = excluded.durationUs, profileVersion = excluded.profileVersion,
      entriesJson = excluded.entriesJson, updatedAt = excluded.updatedAt
  `).run(
    input.projectId,
    input.assetId,
    input.contentFingerprint,
    input.mediaPath,
    input.durationUs,
    PREVIEW_PROXY_PROFILE,
    JSON.stringify({ entries: input.entries }),
    nowIso(now),
  );
}

/** 已登记的代理对应的原片时长（登记时探测的原片时长，不是代理容器时长）。 */
export function registeredAssetDurationUs(db: Database.Database, projectId: string, assetId: string): number | null {
  const row = db.prepare('SELECT mediaJson FROM live_mixcut_assets WHERE id = ? AND projectId = ?')
    .get(assetId, projectId) as { mediaJson: string } | undefined;
  if (!row) return null;
  try {
    const media = JSON.parse(row.mediaJson) as { durationUs?: number; durationSec?: number };
    if (Number.isSafeInteger(media.durationUs) && (media.durationUs as number) > 0) return media.durationUs as number;
    if (typeof media.durationSec === 'number' && media.durationSec > 0) return Math.round(media.durationSec * 1_000_000);
  } catch {
    // 损坏的登记资料按未知处理，由调用方给出原因。
  }
  return null;
}

/**
 * 历史素材缺少可信时长时，在素材在线读取环节补齐。
 * 只读元数据，不读完整文件、不算指纹。
 */
export async function backfillAssetDuration(
  db: Database.Database,
  projectId: string,
  assetId: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const registered = registeredAssetDurationUs(db, projectId, assetId);
  if (registered) return registered;
  const source = choosePreviewSource(listAssetSources(db, assetId));
  if (!source) return null;
  let filePath: string;
  try {
    filePath = resolveSourceFilePath(source.locationJson);
    if (!fs.existsSync(filePath)) return null;
  } catch {
    return null;
  }
  const media = await probeVideoMedia(filePath, { signal });
  if (media.errorMessage || !Number.isSafeInteger(media.durationUs) || media.durationUs <= 0) return null;
  db.prepare(`
    UPDATE live_mixcut_assets
    SET mediaJson = json_set(mediaJson, '$.durationSec', ?), updatedAt = ?
    WHERE id = ? AND projectId = ? AND json_extract(mediaJson, '$.durationSec') IS NULL
  `).run(media.durationUs / 1_000_000, nowIso(), assetId, projectId);
  return media.durationUs;
}

function rowOriginalOnline(source: BatchAssetSourceView | null): boolean {
  if (!source) return false;
  try {
    const stat = fs.lstatSync(resolveSourceFilePath(source.locationJson));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 片段编辑器轮询当前素材；不构建整批索引和缩略图列表。 */
export function readBatchAssetPreviewState(db: Database.Database, projectId: string, batchId: string, assetId: string) {
  const collection = getFormulaCollection(db, projectId, batchId);
  const binding = collection && db.prepare('SELECT contentFingerprint FROM live_mixcut_formula_asset_bindings WHERE collectionId = ? AND assetId = ?')
    .get(collection.id, assetId) as { contentFingerprint: string } | undefined;
  if (!binding) throw new BatchDomainError('not_found', '素材不在当前批次');
  const row = getPreviewProxyRow(db, projectId, assetId);
  const sources = listAssetSources(db, assetId);
  const originalOnline = sources.some(source => (source.sourceKind === 'linked' || source.sourceKind === 'managed') && rowOriginalOnline(source));
  const proxyReadable = isProxyReadable(row) || (originalOnline && Boolean(readLegacyPreviewProxy(assetId, binding.contentFingerprint)));
  return {
    status: proxyReadable ? 'ready' : row?.status === 'ready' ? 'pending' : row?.status ?? 'pending',
    failureReason: proxyReadable ? null : row?.failureReason ?? null,
    originalOnline,
    proxyReadable,
  };
}

export function readPreviewProxyView(
  db: Database.Database,
  projectId: string,
  batchId: string,
  progressForAsset?: (assetId: string) => number | null,
): PreviewProxyView {
  const assets = listBatchPreviewAssets(db, projectId, batchId);
  const setting = getBatchPreviewMode(db, projectId, batchId);
  const editable = getFormulaCollection(db, projectId, batchId) !== undefined;
  const rows = db.prepare(`
    SELECT * FROM live_mixcut_asset_preview_proxies
    WHERE projectId = ? AND profileVersion = ?
  `).all(projectId, PREVIEW_PROXY_PROFILE) as PreviewProxyRow[];
  const rowByAsset = new Map(rows.map(row => [row.assetId, row]));
  const counts: Record<PreviewProxyStatus, number> = {
    pending: 0, generating: 0, ready: 0, not_needed: 0, failed: 0,
  };
  const sourcesByAsset = listAssetSourcesForAssets(db, assets.map(asset => asset.assetId));
  const items = assets.map(asset => {
    const row = rowByAsset.get(asset.assetId) ?? null;
    const sources = sourcesByAsset.get(asset.assetId) ?? [];
    const source = sources.find(candidate => candidate.id === row?.sourceId) ?? choosePreviewSource(sources);
    let media: { width?: number; height?: number } = {};
    try { media = JSON.parse(row?.mediaJson ?? '{}') as { width?: number; height?: number }; } catch { /* 空状态 */ }
    const proxyReadable = isProxyReadable(row);
    const status: PreviewProxyStatus = row?.status === 'ready' && !proxyReadable ? 'pending' : row?.status ?? 'pending';
    counts[status] += 1;
    return {
      assetId: asset.assetId,
      assetName: asset.names[0] ?? asset.assetId,
      logicalCodes: asset.logicalCodes,
      status,
      progressPercent: status === 'generating' ? progressForAsset?.(asset.assetId) ?? null : null,
      failureReason: row?.failureReason ?? null,
      originalOnline: rowOriginalOnline(source),
      proxyReadable,
      // 可直接使用原片的素材没有代理文件，不显示不存在的代理文件名。
      proxyFileName: status === 'not_needed' ? null : row?.proxyFileName ?? null,
      directPlayable: status === 'not_needed',
      width: typeof media.width === 'number' ? media.width : null,
      height: typeof media.height === 'number' ? media.height : null,
      durationUs: registeredAssetDurationUs(db, projectId, asset.assetId),
      priority: Boolean(row?.priorityAt),
      filmstrip: readFilmstrip(row),
      updatedAt: row?.updatedAt ?? null,
    };
  });
  items.sort((left, right) => {
    const leftRow = rowByAsset.get(left.assetId);
    const rightRow = rowByAsset.get(right.assetId);
    if (leftRow?.priorityAt && rightRow?.priorityAt) return leftRow.priorityAt.localeCompare(rightRow.priorityAt);
    if (leftRow?.priorityAt) return -1;
    if (rightRow?.priorityAt) return 1;
    return (leftRow?.createdAt ?? '').localeCompare(rightRow?.createdAt ?? '');
  });
  const generating = items.find(item => item.status === 'generating');
  const failed = items.filter(item => item.status === 'failed')
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  return {
    batchId,
    mode: setting?.mode ?? null,
    decidedAt: setting?.decidedAt ?? null,
    editable,
    items,
    counts,
    processing: generating?.assetId ?? null,
    lastFailure: failed ? { assetId: failed.assetId, reason: failed.failureReason ?? '预览代理生成失败' } : null,
  };
}

/** 生成失败时给用户看的可照做原因。 */
export function describeProxyFailure(error: unknown): string {
  if (error instanceof Error && error.name === 'AbortError') return '预览代理生成已取消';
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof BatchDomainError) return error.message;
  if (/ENOSPC|no space|空间不足/i.test(message)) return '目标磁盘空间不足，预览代理未生成；清理空间后可单条重试';
  if (/EACCES|EPERM|EROFS|read-only|只读|拒绝访问/i.test(message)) {
    return '目标目录只读或没有写入权限，预览代理未生成；恢复权限后可单条重试';
  }
  if (/ENOENT|不存在|离线|不可读/.test(message)) return '原片不可读或已离线，无法生成预览代理';
  return `预览代理生成失败：${message.slice(0, 200)}`;
}

export function assertPreviewProxyBatchEditable(
  db: Database.Database,
  projectId: string,
  batchId: string,
): void {
  if (!db.prepare('SELECT 1 FROM live_mixcut_productions WHERE id = ? AND projectId = ? AND deletedAt IS NULL')
    .get(batchId, projectId)) {
    throw new BatchDomainError('not_found', '批次不存在');
  }
}

/** 只接受与核验来源、当前规格、登记文件身份一致的成品。 */
export async function validateAnalysisProxy(row: PreviewProxyRow, source: BatchAssetSourceView,
  fingerprint: string, original: VideoMediaProbe, signal: AbortSignal): Promise<void> {
  const invalid = () => new BatchDomainError('invalid_input', '代理已失效或与原片不匹配，请重新准备该条代理后重试');
  if (row.contentFingerprint !== fingerprint || row.profileVersion !== PREVIEW_PROXY_PROFILE
    || row.sourceId !== source.id || row.sourceKind !== source.sourceKind
    || row.sourceDirectory !== sourceDirectoryOf(source)
    || path.basename(row.proxyPath) !== row.proxyFileName
    || path.dirname(row.proxyPath) !== proxyDirectoryFor(row.sourceDirectory)
    || !row.proxyFileName.startsWith(path.parse(sourceNameOf(source)).name + PREVIEW_PROXY_SUFFIX)
    || !isPreviewProxyArtifact(row.proxyFileName) || row.proxyFileName.toLowerCase().endsWith('.part.mp4')
    || !isProxyReadable(row)) throw invalid();
  const registered = JSON.parse(row.mediaJson);
  const media = await probeVideoMedia(row.proxyPath, { signal }).catch(() => null);
  signal.throwIfAborted();
  if (original.hasAudio && media && !media.hasAudio) {
    throw new BatchDomainError('invalid_input', '原片有声音，但代理缺少音轨，请重新准备该条代理');
  }
  // Compare measured streams only. Allow two AAC frames of encoder padding/rounding at 44.1/48 kHz.
  if (original.audioDurationSource === 'stream' && media?.audioDurationSource === 'stream'
    && original.audioDurationUs && media.audioDurationUs && media.audioDurationUs + 50_000 < original.audioDurationUs) {
    throw new BatchDomainError('invalid_input', '代理音轨不完整，请重新准备该条代理');
  }
  if (!media || media.errorMessage || !isDirectlyPlayable(media, row.proxyPath)
    || media.width !== registered.width || media.height !== registered.height
    || media.durationUs !== registered.durationUs || registered.sourceDurationUs !== original.durationUs
    || Math.abs(media.width * original.height / original.width - media.height) > 3 || !isProxyReadable(row)) throw invalid();
}
