/**
 * 任务级详情页：导入、存储、排序、删除。
 *
 * 详情页属于实拍混剪任务（projectId），不挂在批次下，所以换批次能看到同一份。
 * 文件放在 `dataRoot()/storage/live-mixcut/viral/<projectId>/detail/`，按内容指纹命名，
 * 同一内容只存一份；路径一律经过 `resolveStoragePath` 校验，防止目录穿越。
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type Database from 'better-sqlite3';
import { dataRoot } from '../../data-root.ts';
import { resolveStoragePath } from '../../media-core/storage-path.ts';
import { BatchDomainError } from '../errors.ts';

export const DETAIL_PAGE_LIMITS = {
  /** 单张图片上限：长图 1200×59589 约 8 MiB，留足余量。 */
  fileBytes: 32 * 1024 * 1024,
  /** 单次请求最多几张，够一段详情页拆图使用。 */
  fileCount: 30,
  /** 单次请求总大小。 */
  requestBytes: 128 * 1024 * 1024,
  /** 像素上限，拒绝解压炸弹。 */
  maxPixels: 200_000_000,
} as const;

export type DetailPageMime = 'image/jpeg' | 'image/png' | 'image/webp';

const EXTENSION_BY_MIME: Record<DetailPageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** 只认图片魔数，不信任浏览器给的文件名和 Content-Type。 */
export function detectDetailPageMime(bytes: Buffer): DetailPageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export interface ViralDetailImageView {
  id: string;
  sourceName: string;
  width: number;
  height: number;
  contentFingerprint: string;
  sortOrder: number;
  createdAt: string;
  /** 相对 `dataRoot()/storage/live-mixcut/` 的路径，仅供服务端自己读。 */
  storagePath: string;
}

interface DetailImageRow {
  id: string; projectId: string; sourceName: string; storagePath: string; contentFingerprint: string;
  width: number; height: number; sortOrder: number; createdAt: string;
}

const DETAIL_IMAGE_COLUMNS = 'id,projectId,sourceName,storagePath,contentFingerprint,width,height,sortOrder,createdAt';

/** 详情页文件根目录：`dataRoot()/storage/live-mixcut`；数据库里的 storagePath 相对它。 */
export function detailPageStorageRoot(): string {
  return path.join(dataRoot(), 'storage', 'live-mixcut');
}

/** 存储相对路径：`viral/<projectId>/detail/<指纹>.<ext>`。 */
export function detailPageRelativePath(projectId: string, fingerprint: string, mime: DetailPageMime): string {
  return path.posix.join('viral', projectId, 'detail', `${fingerprint}.${EXTENSION_BY_MIME[mime]}`);
}

/** 服务端读图前重新校验路径，旧记录被改坏时也只报错、不会越界读。 */
export function resolveDetailPageFilePath(storagePath: string): string {
  return resolveStoragePath(detailPageStorageRoot(), storagePath);
}

function assertProject(db: Database.Database, projectId: string): void {
  const project = db.prepare('SELECT id FROM live_mixcut_projects WHERE id=? AND deletedAt IS NULL').get(projectId);
  if (!project) throw new BatchDomainError('not_found', '任务不存在');
}

function safeProjectId(projectId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new BatchDomainError('invalid_input', '任务标识无效');
  return projectId;
}

function viewOf(row: DetailImageRow): ViralDetailImageView {
  return { id: row.id, sourceName: row.sourceName, width: row.width, height: row.height,
    contentFingerprint: row.contentFingerprint, sortOrder: row.sortOrder, createdAt: row.createdAt, storagePath: row.storagePath };
}

export function listDetailPageImages(db: Database.Database, projectId: string): ViralDetailImageView[] {
  assertProject(db, projectId);
  const rows = db.prepare(`SELECT ${DETAIL_IMAGE_COLUMNS} FROM live_mixcut_viral_detail_images
    WHERE projectId=? ORDER BY sortOrder ASC, rowid ASC`).all(projectId) as DetailImageRow[];
  return rows.map(viewOf);
}

export function findDetailPageImage(db: Database.Database, projectId: string, imageId: string): ViralDetailImageView | null {
  const row = db.prepare(`SELECT ${DETAIL_IMAGE_COLUMNS} FROM live_mixcut_viral_detail_images
    WHERE id=? AND projectId=?`).get(imageId, projectId) as DetailImageRow | undefined;
  return row ? viewOf(row) : null;
}

/** 读原图给界面预览；路径重新校验，记录被改坏时也只报错、不会越界读。 */
export function readDetailPageImageFile(db: Database.Database, projectId: string, imageId: string): {
  image: ViralDetailImageView; bytes: Buffer; mimeType: DetailPageMime;
} {
  const image = findDetailPageImage(db, projectId, imageId);
  if (!image) throw new BatchDomainError('not_found', '详情页不存在');
  const extension = path.extname(image.storagePath).toLowerCase();
  const mimeType: DetailPageMime = extension === '.png' ? 'image/png' : extension === '.webp' ? 'image/webp' : 'image/jpeg';
  return { image, bytes: fs.readFileSync(resolveDetailPageFilePath(image.storagePath)), mimeType };
}

/**
 * 详情页来源指纹：按导入顺序把每张图的内容指纹和宽高串起来。
 * 卖点库版本和提取运行都记它，图换了自然要重新提取。
 */
export function detailPageSourceFingerprint(db: Database.Database, projectId: string): string {
  const images = listDetailPageImages(db, projectId);
  return createHash('sha256').update(JSON.stringify(images.map(image =>
    ({ contentFingerprint: image.contentFingerprint, width: image.width, height: image.height })))).digest('hex');
}

export interface ImportDetailPageResult {
  image: ViralDetailImageView;
  reused: boolean;
}

/**
 * 导入一张详情页。内容相同的图片只存一份、保留原来的顺序（重复导入同一张不改变顺序）。
 * 校验顺序：任务存在 → 图片格式 → 像素上限 → 落库。
 */
export async function importDetailPageImage(db: Database.Database, projectId: string, input: {
  sourceName: string; bytes: Buffer;
}): Promise<ImportDetailPageResult> {
  assertProject(db, projectId);
  const safeId = safeProjectId(projectId);
  if (!input.bytes.length) throw new BatchDomainError('invalid_input', '图片文件为空');
  if (input.bytes.length > DETAIL_PAGE_LIMITS.fileBytes) throw new BatchDomainError('invalid_input', '单张详情页不能超过 32 MiB');
  const mime = detectDetailPageMime(input.bytes);
  if (!mime) throw new BatchDomainError('invalid_input', '仅支持 JPG、PNG、WebP 图片');
  const fingerprint = createHash('sha256').update(input.bytes).digest('hex');
  const existing = db.prepare(`SELECT ${DETAIL_IMAGE_COLUMNS} FROM live_mixcut_viral_detail_images
    WHERE projectId=? AND contentFingerprint=?`).get(projectId, fingerprint) as DetailImageRow | undefined;
  if (existing) return { image: viewOf(existing), reused: true };
  let metadata: sharp.Metadata;
  try { metadata = await sharp(input.bytes).metadata(); }
  catch { throw new BatchDomainError('invalid_input', '无法读取图片尺寸，请确认文件未损坏'); }
  const width = Number(metadata.width);
  const height = Number(metadata.height);
  if (!width || !height) throw new BatchDomainError('invalid_input', '无法读取图片尺寸，请确认文件未损坏');
  if (width * height > DETAIL_PAGE_LIMITS.maxPixels) throw new BatchDomainError('invalid_input', '图片像素过大，请压缩后重试');
  const relativePath = detailPageRelativePath(safeId, fingerprint, mime);
  const filePath = resolveStoragePath(detailPageStorageRoot(), relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // 相同内容之前可能已经按别的名字存过；文件名由指纹决定，重复写同一份内容没有意义。
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, input.bytes, { flag: 'wx' });
  const sourceName = input.sourceName.trim().slice(0, 200) || `详情页-${randomUUID()}.${EXTENSION_BY_MIME[mime]}`;
  const sortOrder = Number((db.prepare('SELECT max(sortOrder) AS value FROM live_mixcut_viral_detail_images WHERE projectId=?')
    .get(projectId) as { value: number | null }).value ?? -1) + 1;
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  db.transaction(() => {
    db.prepare(`INSERT INTO live_mixcut_viral_detail_images
      (id,projectId,sourceName,storagePath,contentFingerprint,width,height,sortOrder,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, safeId, sourceName, relativePath, fingerprint, width, height, sortOrder, createdAt);
  }).immediate();
  const row = db.prepare(`SELECT ${DETAIL_IMAGE_COLUMNS} FROM live_mixcut_viral_detail_images WHERE id=?`).get(id) as DetailImageRow;
  return { image: viewOf(row), reused: false };
}

/**
 * 调整详情页的读取顺序（工单 06）。只接受当前全部图片 id 的一个排列，避免丢图或并进别的任务的图。
 * 不改内容指纹/版本；顺序变化会改变 sourceFingerprint，因此后续提取需要按新顺序重做。
 */
export function reorderDetailPageImages(db: Database.Database, projectId: string, imageIds: readonly string[]): ViralDetailImageView[] {
  assertProject(db, projectId);
  const current = listDetailPageImages(db, projectId);
  const unique = new Set(imageIds);
  if (imageIds.length !== current.length || unique.size !== current.length || current.some(image => !unique.has(image.id))) {
    throw new BatchDomainError('conflict', '详情页列表已被改动，请刷新后重试');
  }
  if (current.every((image, index) => image.id === imageIds[index])) return current;
  db.transaction(() => {
    const update = db.prepare('UPDATE live_mixcut_viral_detail_images SET sortOrder=? WHERE id=? AND projectId=?');
    imageIds.forEach((id, index) => update.run(index, id, projectId));
  }).immediate();
  return listDetailPageImages(db, projectId);
}

/** 删除一张详情页；文件只在没有别的记录共用时删除（正常不会共用，防御性处理）。 */
export function removeDetailPageImage(db: Database.Database, projectId: string, imageId: string): boolean {
  assertProject(db, projectId);
  const row = db.prepare(`SELECT ${DETAIL_IMAGE_COLUMNS} FROM live_mixcut_viral_detail_images
    WHERE id=? AND projectId=?`).get(imageId, projectId) as DetailImageRow | undefined;
  if (!row) return false;
  db.transaction(() => {
    db.prepare('DELETE FROM live_mixcut_viral_detail_images WHERE id=?').run(row.id);
    // 删掉后把后面的顺序补齐，保证「按顺序读」不留空位。
    const remaining = db.prepare(`SELECT id FROM live_mixcut_viral_detail_images WHERE projectId=? ORDER BY sortOrder ASC, rowid ASC`)
      .all(projectId) as Array<{ id: string }>;
    const update = db.prepare('UPDATE live_mixcut_viral_detail_images SET sortOrder=? WHERE id=?');
    remaining.forEach((item, index) => update.run(index, item.id));
  }).immediate();
  const shared = db.prepare('SELECT 1 FROM live_mixcut_viral_detail_images WHERE storagePath=? LIMIT 1').get(row.storagePath);
  if (!shared) {
    try { fs.rmSync(resolveDetailPageFilePath(row.storagePath), { force: true }); }
    catch { /* 文件已不在或路径被改坏：数据库记录已经删掉，不因此失败 */ }
  }
  return true;
}
