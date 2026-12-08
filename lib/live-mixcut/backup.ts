import {
  SchemaUpgradeBackupError,
  type SchemaUpgradeBackupManifest,
  type SchemaUpgradeDiskSpaceProbe,
} from '../schema-upgrade/backup.ts';

/**
 * 实拍混剪只沿用 lib/schema-upgrade/ 的备份/锁/审计实现，本模块只导出类型别名。
 *
 * 旧版本这里还有 `createValidatedBatchSchemaBackup`，但零调用；收敛升级由
 * `lib/live-mixcut/schema.ts` 直接调用 `createValidatedSchemaUpgradeBackup` 并额外
 * 要求同目录单文件 `.bak`，所以不再保留这层薄封装。
 */
export type BatchSchemaBackupManifest = SchemaUpgradeBackupManifest;
export type BatchSchemaDiskSpaceProbe = SchemaUpgradeDiskSpaceProbe;
export type BatchSchemaBackupFailureCode = SchemaUpgradeBackupError['code'];
export { SchemaUpgradeBackupError as BatchSchemaBackupError };
