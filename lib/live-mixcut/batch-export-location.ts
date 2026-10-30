import type Database from 'better-sqlite3';
import { BatchDomainError } from './errors.ts';

/**
 * 一个任务只有一个导出目录和「成片」文件夹，不再按批次分子目录。
 * 版本号按同一套冻结导出身份（原脚本号、份次、包装）在文件夹内接着排。
 */
export function resolveLiveMixcutBatchExport(db: Database.Database, projectId: string, batchId: string): {
  exportDirName: string; batchExportDirName: string;
} {
  const row = db.prepare(`SELECT p.exportDirName FROM live_mixcut_projects p
    JOIN live_mixcut_productions b ON b.projectId=p.id
    WHERE p.id=? AND b.id=? AND p.deletedAt IS NULL AND b.deletedAt IS NULL`)
    .get(projectId, batchId) as { exportDirName: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '批次不存在');
  return { exportDirName: row.exportDirName, batchExportDirName: '' };
}

export function getLiveMixcutBatchExportDirName(db: Database.Database, projectId: string, batchId: string): string {
  return resolveLiveMixcutBatchExport(db, projectId, batchId).exportDirName;
}

