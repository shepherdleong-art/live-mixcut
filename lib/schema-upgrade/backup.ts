import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import packageMetadata from '../../package.json' with { type: 'json' };

export type SchemaUpgradeScope = 'batch-production' | 'video-provider-gateway' | 'script-studio' | 'creative-canvas' | 'live-mixcut';

/** 备份目录 slug；新增 scope 必须同时更新这里与 cleanupInterruptedSchemaUpgradeBackups 的匹配。 */
export const SCOPE_SLUGS: Record<SchemaUpgradeScope, string> = {
  'batch-production': 'batch',
  'video-provider-gateway': 'video-gateway',
  'script-studio': 'script-studio',
  'creative-canvas': 'canvas',
  'live-mixcut': 'live-mixcut',
};

/** 与数据库同目录的单文件旧库备份；数据库被替换后这就是可恢复的本体。 */
export interface SchemaUpgradeFileBackup {
  path: string;
  bytes: number;
  sha256: string;
}

export interface SchemaUpgradeBackupManifest {
  kind: 'schema-upgrade';
  scope: SchemaUpgradeScope;
  applicationVersion: string;
  createdAt: string;
  dataRootIdentity: string;
  sourceDatabaseFile: string;
  sourceVersions: number[];
  targetVersion: number;
  databaseBytes: number;
  sha256: string;
  integrityCheck: 'ok';
  foreignKeyViolations: 0;
  /** 仅当调用方要求单文件备份时存在（实拍混剪收敛升级必需）。 */
  fileBackup?: SchemaUpgradeFileBackup;
}

export type SchemaUpgradeBackupFailureCode =
  | 'backup_failed'
  | 'backup_validation_failed'
  | 'insufficient_disk_space';

export type SchemaUpgradeDiskSpaceProbe = (directory: string) => Promise<number>;

export class SchemaUpgradeBackupError extends Error {
  readonly code: SchemaUpgradeBackupFailureCode;

  constructor(code: SchemaUpgradeBackupFailureCode, message: string) {
    super(message);
    this.name = 'SchemaUpgradeBackupError';
    this.code = code;
  }
}

class BackupValidationError extends Error {}

function mainDatabasePath(db: Database.Database): string {
  const row = db.prepare(`PRAGMA database_list`).all()
    .find((entry) => (entry as { name: string }).name === 'main') as { file: string } | undefined;
  if (!row?.file) throw new Error('schema 升级只支持文件数据库');
  return path.resolve(row.file);
}

function dataRootIdentity(sourcePath: string): string {
  const inferredDataRoot = path.dirname(path.dirname(sourcePath));
  return createHash('sha256').update(inferredDataRoot).digest('hex');
}

async function availableDiskBytes(directory: string): Promise<number> {
  const stat = await fsPromises.statfs(directory);
  return stat.bavail * stat.bsize;
}

/**
 * 单份工件需要的空余空间：整库大小 + max(16MB, 10%)。
 * 目录备份与同目录单文件 `.bak` 各按一份预检（两者可能落在不同卷上）。
 */
function requiredBackupBytes(db: Database.Database): number {
  const pageCount = db.pragma('page_count', { simple: true }) as number;
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const databaseBytes = pageCount * pageSize;
  return databaseBytes + Math.max(16 * 1024 * 1024, Math.ceil(databaseBytes * 0.1));
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

function validateBackupDatabase(backupPath: string): void {
  const backupDb = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    const integrityRows = backupDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== 'ok') {
      throw new BackupValidationError('数据库完整性检查未通过');
    }
    const foreignKeyViolations = backupDb.pragma('foreign_key_check') as unknown[];
    if (foreignKeyViolations.length > 0) {
      throw new BackupValidationError('数据库外键检查未通过');
    }
    // 备份必须能独立打开并读到结构：只看文件大小无法发现「只拷贝了 WAL 之外的空壳」。
    const tableCount = (backupDb.prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).get() as { n: number }).n;
    if (tableCount === 0) {
      throw new BackupValidationError('数据库备份不含任何业务表');
    }
  } finally {
    backupDb.close();
  }
}

async function publishBackupDirectory(stagingDirectory: string, publishedDirectory: string): Promise<void> {
  // Windows 会短暂拒绝刚写好的目录重命名。只重试发布同一份已验证备份；持续失败仍阻止迁移。
  const retryDelaysMs = [20, 50, 100, 200];
  for (let attempt = 0; ; attempt++) {
    try {
      await fsPromises.rename(stagingDirectory, publishedDirectory);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')
        || attempt >= retryDelaysMs.length) throw error;
      await delay(retryDelaysMs[attempt]);
    }
  }
}

/**
 * 单文件 `.bak` 的暂存名形如 `.${fileNamePrefix}.<timestamp>.bak.tmp`。
 * 前缀是调用方参数（不同 scope 可能不同），清理模式必须由它派生，
 * 不能写死 `workbench.db`，否则其它前缀的中断残留永远清不掉。
 */
function fileBackupTempPattern(fileNamePrefix: string): RegExp {
  const escaped = path.basename(fileNamePrefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\.${escaped}\\..*\\.bak\\.tmp$`);
}

async function removeInterruptedFileBackupTemps(directory: string, fileNamePrefix: string): Promise<void> {
  const pattern = fileBackupTempPattern(fileNamePrefix);
  let entries;
  try {
    entries = await fsPromises.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isFile() && pattern.test(entry.name)) {
      await fsPromises.rm(path.join(directory, entry.name), { force: true });
    }
  }
}

function uniqueFileBackupTarget(directory: string, fileNamePrefix: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const stem = path.join(directory, `${fileNamePrefix}.${stamp}`);
  const conflict = (target: string): boolean => (
    fs.existsSync(target) || fs.existsSync(path.join(directory, `.${path.basename(target)}.tmp`))
  );
  let target = `${stem}.bak`;
  for (let index = 1; conflict(target); index++) target = `${stem}-${index}.bak`;
  return target;
}

/**
 * 用 SQLite 在线备份 API（`db.backup()`）写一份与库同目录的单文件旧库。
 * 不能用 fs.copyFile：WAL 模式下已提交但未 checkpoint 的帧会丢。
 * 先写 `.tmp` 并独立打开校验，最后重命名成 `workbench.db.pre-v2-lean.<timestamp>.bak`。
 */
async function prepareSingleFileBackup(params: {
  db: Database.Database;
  sourcePath: string;
  fileNamePrefix: string;
  now: Date;
  diskSpaceProbe: SchemaUpgradeDiskSpaceProbe;
}): Promise<{ tempPath: string; fileBackup: SchemaUpgradeFileBackup }> {
  const { db, sourcePath, fileNamePrefix, now, diskSpaceProbe } = params;
  const directory = path.dirname(sourcePath);
  await removeInterruptedFileBackupTemps(directory, fileNamePrefix);
  const availableBytes = await diskSpaceProbe(directory);
  if (availableBytes < requiredBackupBytes(db)) {
    throw new SchemaUpgradeBackupError('insufficient_disk_space', '项目盘空间不足，无法生成旧库单文件备份');
  }
  const target = uniqueFileBackupTarget(directory, fileNamePrefix, now);
  const tempPath = path.join(directory, `.${path.basename(target)}.tmp`);
  await fsPromises.rm(tempPath, { force: true });
  try {
    await db.backup(tempPath);
    validateBackupDatabase(tempPath);
    const stat = await fsPromises.stat(tempPath);
    if (!stat.isFile() || stat.size <= 0) throw new BackupValidationError('数据库单文件备份为空');
    return {
      tempPath,
      fileBackup: { path: target, bytes: stat.size, sha256: await sha256File(tempPath) },
    };
  } catch (error) {
    await fsPromises.rm(tempPath, { force: true });
    throw error;
  }
}

export interface SchemaUpgradeFileBackupOption {
  /** 目标文件名前缀，例如 `workbench.db.pre-v2-lean`；生成 `<prefix>.<timestamp>.bak`。 */
  fileNamePrefix: string;
}

export async function createValidatedSchemaUpgradeBackup(params: {
  db: Database.Database;
  backupRoot: string;
  scope: SchemaUpgradeScope;
  sourceVersions: number[];
  targetVersion: number;
  now: Date;
  diskSpaceProbe?: SchemaUpgradeDiskSpaceProbe;
  /** 需要与库同目录的单文件 `.bak` 时传入（实拍混剪收敛升级必需）。 */
  fileBackup?: SchemaUpgradeFileBackupOption;
}): Promise<{ directory: string; manifest: SchemaUpgradeBackupManifest }> {
  const {
    db,
    backupRoot,
    scope,
    sourceVersions,
    targetVersion,
    now,
    diskSpaceProbe = availableDiskBytes,
    fileBackup: fileBackupOption,
  } = params;
  let sourcePath: string;
  try {
    sourcePath = mainDatabasePath(db);
  } catch {
    throw new SchemaUpgradeBackupError('backup_failed', 'schema 升级只支持文件数据库');
  }
  const timestamp = now.toISOString().replace(/[:.]/g, '-');
  const uniqueSuffix = randomUUID().slice(0, 8);
  const scopeSlug = SCOPE_SLUGS[scope];
  const directoryName = `pre-${scopeSlug}-v${targetVersion}-${timestamp}-${uniqueSuffix}`;
  const stagingDirectory = path.join(backupRoot, `.${directoryName}`);
  const publishedDirectory = path.join(backupRoot, directoryName);
  const backupPath = path.join(stagingDirectory, 'workbench.db');

  await fsPromises.mkdir(backupRoot, { recursive: true });
  try {
    const availableBytes = await diskSpaceProbe(backupRoot);
    if (availableBytes < requiredBackupBytes(db)) {
      throw new SchemaUpgradeBackupError(
        'insufficient_disk_space',
        '项目盘空间不足，无法安全创建数据库升级备份',
      );
    }
  } catch (error) {
    if (error instanceof SchemaUpgradeBackupError) throw error;
    throw new SchemaUpgradeBackupError('backup_failed', '无法检查数据库备份所需空间');
  }

  let preparedFileBackup: { tempPath: string; fileBackup: SchemaUpgradeFileBackup } | null = null;
  try {
    if (fileBackupOption) {
      preparedFileBackup = await prepareSingleFileBackup({
        db,
        sourcePath,
        fileNamePrefix: fileBackupOption.fileNamePrefix,
        now,
        diskSpaceProbe,
      });
    }
  } catch (error) {
    if (error instanceof SchemaUpgradeBackupError) throw error;
    throw new SchemaUpgradeBackupError(
      error instanceof BackupValidationError ? 'backup_validation_failed' : 'backup_failed',
      error instanceof BackupValidationError ? '数据库单文件备份未通过完整性检查' : '无法生成数据库单文件备份',
    );
  }

  await fsPromises.mkdir(stagingDirectory, { recursive: false });
  let publishedFileBackupPath: string | null = null;
  try {
    await db.backup(backupPath);
    validateBackupDatabase(backupPath);
    const stat = await fsPromises.stat(backupPath);
    if (!stat.isFile() || stat.size <= 0) {
      throw new BackupValidationError('数据库备份文件为空');
    }

    // 先原子发布单文件本体，再写清单：清单记录的是最终 `.bak` 路径，
    // 不能在文件还没落位时就让清单「先存在」。发布失败按升级失败处理并清理。
    if (preparedFileBackup) {
      await fsPromises.rename(preparedFileBackup.tempPath, preparedFileBackup.fileBackup.path);
      publishedFileBackupPath = preparedFileBackup.fileBackup.path;
    }

    const manifest: SchemaUpgradeBackupManifest = {
      kind: 'schema-upgrade',
      scope,
      applicationVersion: packageMetadata.version,
      createdAt: now.toISOString(),
      dataRootIdentity: dataRootIdentity(sourcePath),
      sourceDatabaseFile: path.basename(sourcePath),
      sourceVersions,
      targetVersion,
      databaseBytes: stat.size,
      sha256: await sha256File(backupPath),
      integrityCheck: 'ok',
      foreignKeyViolations: 0,
      ...(preparedFileBackup ? { fileBackup: preparedFileBackup.fileBackup } : {}),
    };
    await fsPromises.writeFile(
      path.join(stagingDirectory, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx' },
    );
    await publishBackupDirectory(stagingDirectory, publishedDirectory);
    return { directory: publishedDirectory, manifest };
  } catch (error) {
    await fsPromises.rm(stagingDirectory, { recursive: true, force: true });
    if (preparedFileBackup) {
      await fsPromises.rm(preparedFileBackup.tempPath, { force: true });
      if (publishedFileBackupPath) await fsPromises.rm(publishedFileBackupPath, { force: true });
    }
    if (error instanceof SchemaUpgradeBackupError) throw error;
    throw new SchemaUpgradeBackupError(
      error instanceof BackupValidationError ? 'backup_validation_failed' : 'backup_failed',
      error instanceof BackupValidationError
        ? '数据库备份未通过完整性检查'
        : '无法完成数据库安全备份',
    );
  }
}

export async function cleanupInterruptedSchemaUpgradeBackups(backupRoot: string): Promise<number> {
  let entries;
  try {
    entries = await fsPromises.readdir(backupRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  const interrupted = entries.filter((entry) => (
    entry.isDirectory()
    && /^\.pre-(?:batch|video-gateway|script-studio|canvas|live-mixcut)-v\d+-/.test(entry.name)
  ));
  for (const entry of interrupted) {
    await fsPromises.rm(path.join(backupRoot, entry.name), { recursive: true, force: true });
  }
  return interrupted.length;
}
