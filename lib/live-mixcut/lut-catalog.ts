import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { dataRoot } from '../data-root.ts';
import { runFfmpeg } from '../ffmpeg.ts';
import { assertNoStorageSymlink, resolveStoragePath } from '../media-core/storage-path.ts';
import {
  buildLutVerificationArgs,
  COLOR_SNAPSHOT_OFF,
  makeColorSnapshot,
  type ColorSnapshotV1,
} from './color-pipeline.ts';
import { BatchDomainError } from './errors.ts';
import { computeFingerprintFromBuffer, fingerprintsEqual, normalizeFingerprint } from './fingerprint.ts';

export type BatchLutStatus = 'active' | 'archived';

export interface BatchLutRow {
  id: string;
  contentFingerprint: string;
  displayName: string;
  relativePath: string;
  /** 导入时实测的 `.cube` 字节数；文案库迁移找不到文件时为 null。 */
  fileSizeBytes: number | null;
  verifiedAt: string | null;
  status: BatchLutStatus;
  createdAt: string;
  updatedAt: string;
}

/** 兼容旧格式:只有 lutId 的输入快照。 */
export type ColorSnapshotInput = ColorSnapshotV1 | { lutId: string | null };

/**
 * 服务端按**应用级 LUT 资产**构建完整 ColorSnapshotV1(客户端只允许提交 lutId)。
 *
 * - lutId 为 null/空 → 完整关闭快照。
 * - lutId 非空 → 必须能解析出受管 LUT 资产(存在、active)。LUT 不再从属于任何任务，
 *   旧任务留档在 `.bak` 里，新任务与旧任务共用同一份资产表；
 *   指纹一律以 live_mixcut_lut_catalog.contentFingerprint 为准;调用方如果提供了指纹,
 *   必须与受管内容一致,否则拒绝。lutFingerprint 永远不可能为空字符串——
 *   空字符串绕过在这里被彻底禁止。
 * - 'unresolved:' 标记视为无效输入,直接拒绝(不允许把迁移期脏数据当新输入)。
 */
export function resolveColorSnapshot(
  db: Database.Database,
  input: ColorSnapshotInput | undefined | null,
): ColorSnapshotV1 {
  const raw = input ?? { lutId: null };
  const lutId = raw.lutId ?? null;
  if (!lutId) {
    return COLOR_SNAPSHOT_OFF;
  }
  const providedFingerprint = 'lutFingerprint' in raw && typeof raw.lutFingerprint === 'string'
    ? raw.lutFingerprint
    : null;
  if (providedFingerprint && providedFingerprint.startsWith('unresolved:')) {
    throw new BatchDomainError('invalid_input', '色彩快照携带了无法解析的 LUT 指纹标记');
  }
  const lut = db.prepare(`
    SELECT id, status, contentFingerprint FROM live_mixcut_lut_catalog WHERE id = ?
  `).get(lutId) as { id: string; status: BatchLutStatus; contentFingerprint: string } | undefined;
  if (!lut) {
    throw new BatchDomainError('not_found', 'LUT 不存在');
  }
  if (lut.status !== 'active') {
    throw new BatchDomainError('conflict', '归档的 LUT 不能进入新的批次选择');
  }
  if (providedFingerprint && !fingerprintsEqual(providedFingerprint, lut.contentFingerprint)) {
    throw new BatchDomainError('invalid_input', '色彩快照中的 LUT 指纹与受管内容不一致');
  }
  return makeColorSnapshot(lut.id, normalizeFingerprint(lut.contentFingerprint));
}

function nowIso(now?: () => Date): string {
  return (now ?? (() => new Date()))().toISOString();
}

/**
 * 登记一份已经核验并复制到受管目录的 LUT 内容(纯领域接口,不做文件 IO/FFmpeg 验证——
 * 那些属于 D3 LutCatalog Module 的导入 Adapter)。
 * 同内容指纹只保留一份身份,重复导入复用同一 id;
 * 同名不同内容永远建立新身份,不覆盖旧内容,已冻结批次版本的引用不受影响。
 */
export function createManagedLut(
  db: Database.Database,
  input: {
    contentFingerprint: string;
    displayName: string;
    relativePath: string;
    fileSizeBytes: number;
    verifiedAt?: string;
    now?: () => Date;
  },
): string {
  const fingerprint = normalizeFingerprint(input.contentFingerprint);
  const createdAt = nowIso(input.now);
  return db.transaction(() => {
    const existing = db.prepare(`
      SELECT id FROM live_mixcut_lut_catalog WHERE contentFingerprint = ?
    `).get(fingerprint) as { id: string } | undefined;
    if (existing) {
      return existing.id;
    }
    const id = randomUUID();
    db.prepare(`
      INSERT INTO live_mixcut_lut_catalog
        (id, contentFingerprint, displayName, relativePath, fileSizeBytes, verifiedAt, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      id,
      fingerprint,
      input.displayName,
      input.relativePath,
      input.fileSizeBytes,
      input.verifiedAt ?? createdAt,
      createdAt,
      createdAt,
    );
    return id;
  })();
}

export function getLut(db: Database.Database, lutId: string): BatchLutRow | undefined {
  return db.prepare(`
    SELECT * FROM live_mixcut_lut_catalog WHERE id = ?
  `).get(lutId) as BatchLutRow | undefined;
}

/** 应用级 LUT 资产列表;默认只列出 active,供任意新任务的批次选择器使用。 */
export function listLutAssets(
  db: Database.Database,
  options: { includeArchived?: boolean } = {},
): BatchLutRow[] {
  if (options.includeArchived) {
    return db.prepare(`
      SELECT * FROM live_mixcut_lut_catalog ORDER BY createdAt, id
    `).all() as BatchLutRow[];
  }
  return db.prepare(`
    SELECT * FROM live_mixcut_lut_catalog WHERE status = 'active' ORDER BY createdAt, id
  `).all() as BatchLutRow[];
}

/** 素材池、公式批次的冻结快照或当前生成设置仍在引用时，保留受管文件。 */
function isLutReferenced(db: Database.Database, lutId: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM live_mixcut_asset_pool_items
    WHERE json_extract(colorJson, '$.lutId') = ?
    UNION ALL SELECT 1 FROM live_mixcut_production_versions
    WHERE json_extract(defaultsJson, '$.colorSnapshot.lutId') = ?
    UNION ALL SELECT 1 FROM live_mixcut_formula_settings s
    WHERE json_extract(s.contentJson, '$.production.lutId') = ?
      AND NOT EXISTS (SELECT 1 FROM live_mixcut_formula_settings newer
                      WHERE newer.collectionId = s.collectionId AND newer.revision > s.revision)
    LIMIT 1
  `).get(lutId, lutId, lutId);
  return Boolean(row);
}

/**
 * 归档 LUT:从新选择列表隐藏,但文件与历史引用关系继续保留,可以恢复。
 * 归档本身不检查引用——它总是允许的,是安全的"软删除"。
 */
export function archiveLut(db: Database.Database, lutId: string, now?: () => Date): void {
  const result = db.prepare(`
    UPDATE live_mixcut_lut_catalog SET status = 'archived', updatedAt = ? WHERE id = ?
  `).run(nowIso(now), lutId);
  if (result.changes === 0) {
    throw new BatchDomainError('not_found', 'LUT 不存在');
  }
}

/** 恢复一份已归档 LUT,重新出现在新批次选择列表中。 */
export function restoreLut(db: Database.Database, lutId: string, now?: () => Date): void {
  const result = db.prepare(`
    UPDATE live_mixcut_lut_catalog SET status = 'active', updatedAt = ? WHERE id = ?
  `).run(nowIso(now), lutId);
  if (result.changes === 0) {
    throw new BatchDomainError('not_found', 'LUT 不存在');
  }
}

/**
 * 只有没有任何草稿、批次版本、成片版本或历史任务引用时,才允许物理清理受管 LUT 文件。
 * 仍被引用时只能归档;调用方应该先 archiveLut,再定期用这个函数找出真正可以清理的记录。
 * 数据库行删除和受管文件删除在同一次调用内一起完成,不留下孤儿文件或悬空记录。
 */
export function deleteLutIfUnreferenced(db: Database.Database, lutId: string): boolean {
  const relativePath = db.transaction(() => {
    const lut = db.prepare(`
      SELECT relativePath FROM live_mixcut_lut_catalog WHERE id = ?
    `).get(lutId) as { relativePath: string } | undefined;
    if (!lut) {
      throw new BatchDomainError('not_found', 'LUT 不存在');
    }
    if (isLutReferenced(db, lutId)) {
      return null;
    }
    db.prepare(`DELETE FROM live_mixcut_lut_catalog WHERE id = ?`).run(lutId);
    return lut.relativePath;
  })();
  if (relativePath === null) {
    return false;
  }
  try {
    const absolutePath = resolveManagedLutPath(relativePath);
    if (fs.existsSync(absolutePath)) {
      fs.unlinkSync(absolutePath);
    }
  } catch {
    // 数据库行已经是权威身份来源,文件删除失败(例如已经被手动清理)不影响
    // "这个 LUT 身份已经清理"的结果——不会有代码再通过旧 id 读到它。
  }
  return true;
}

/** 把受管相对路径解析成文件系统绝对路径,拒绝越界、绝对路径输入和符号链接。 */
export function resolveManagedLutPath(relativePath: string): string {
  const root = dataRoot();
  const resolved = resolveStoragePath(root, relativePath);
  assertNoStorageSymlink(root, relativePath);
  return resolved;
}

export class LutImportError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'LutImportError';
    this.code = code;
    this.status = status;
  }
}

export interface LutUpload {
  filename: string;
  mimeType: string;
  data: Buffer;
}

// 常见 17/33/65 点位 .cube 文本文件通常只有几百 KB;8MB 是留了充足余量的上限,
// 不是产品承诺的精确阈值。
const MAX_LUT_FILE_BYTES = 8 * 1024 * 1024;

function validateLutUpload(upload: LutUpload): { originalFilename: string } {
  const normalizedName = upload.filename.replace(/\\/g, '/');
  const extension = path.extname(normalizedName).toLowerCase();
  if (extension !== '.cube') {
    throw new LutImportError('unsupported_lut_format', 'V1 只支持 .cube LUT 文件');
  }
  if (upload.data.length === 0) {
    throw new LutImportError('empty_upload', '上传文件为空');
  }
  if (upload.data.length > MAX_LUT_FILE_BYTES) {
    throw new LutImportError('lut_too_large', 'LUT 文件超出大小限制');
  }
  const base = path.posix.basename(normalizedName).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return { originalFilename: base || `upload${extension}` };
}

/** 用本地真实 FFmpeg 对一帧极小合成画面做 lut3d 验证,拒绝损坏或不支持的 .cube 内容。 */
async function verifyLutWithFfmpeg(lutAbsolutePath: string): Promise<void> {
  const probeOutput = `${lutAbsolutePath}.verify-${randomUUID()}.jpg`;
  try {
    await runFfmpeg([
      ...buildLutVerificationArgs(lutAbsolutePath),
      probeOutput,
    ], { timeoutMs: 10_000 });
  } catch {
    throw new LutImportError('invalid_lut_content', 'LUT 文件验证失败,可能已损坏或格式不受支持');
  } finally {
    try { fs.unlinkSync(probeOutput); } catch { /* 验证失败时可能从未生成,忽略 */ }
  }
}

/**
 * LutCatalog 的导入入口:校验普通文件/扩展名/大小上限 -> 完整 SHA-256 去重 ->
 * 临时文件落盘 -> 真实 FFmpeg lut3d 验证通过后原子改名进受管目录 -> 登记身份。
 * 同一内容重复导入复用身份(reused: true);同名不同内容永远建立新身份。
 * 只接受已经读入内存的文件内容,不接受也不解析任何调用方提交的本机路径字符串——
 * 桌面原生文件选择器是后续 Phase G 的另一个 Adapter,这里先只支持浏览器上传。
 */
export async function importLut(
  db: Database.Database,
  upload: LutUpload,
  now?: () => Date,
): Promise<{ id: string; reused: boolean }> {
  const { originalFilename } = validateLutUpload(upload);
  const fingerprint = computeFingerprintFromBuffer(upload.data);

  const existing = db.prepare(`
    SELECT id FROM live_mixcut_lut_catalog WHERE contentFingerprint = ?
  `).get(fingerprint) as { id: string } | undefined;
  if (existing) {
    return { id: existing.id, reused: true };
  }

  const fingerprintHex = fingerprint.slice('sha256:'.length);
  const relativePath = path.join('storage', 'luts', `${fingerprintHex}.cube`);
  const absolutePath = resolveManagedLutPath(relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });

  // 临时文件名必须保留 .cube 扩展名——FFmpeg 的 lut3d filter 按扩展名识别 LUT 格式,
  // 把随机后缀直接拼在 .cube 之后会让 ffmpeg 把 ".tmp-<uuid>" 当成(无法识别的)扩展名。
  const tempPath = `${absolutePath.slice(0, -'.cube'.length)}.tmp-${randomUUID()}.cube`;
  fs.writeFileSync(tempPath, upload.data);
  try {
    await verifyLutWithFfmpeg(tempPath);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw error;
  }
  if (fs.existsSync(absolutePath)) {
    // 同一指纹的极小概率并发导入:目标已经被另一次调用原子落位,丢弃临时文件即可。
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
  } else {
    fs.renameSync(tempPath, absolutePath);
  }

  const id = createManagedLut(db, {
    contentFingerprint: fingerprint,
    displayName: originalFilename,
    relativePath,
    fileSizeBytes: upload.data.length,
    verifiedAt: nowIso(now),
    now,
  });
  return { id, reused: false };
}
