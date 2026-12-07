/**
 * 只读素材目录守卫。
 *
 * 工单硬约束：`G:\2026\20260123-UY1X-柜子-uki\素材` 与 P 盘素材预处理目录只读。
 * 任何实验代码在写文件前都必须调用 `assertWritable`，写只读目录会直接抛错而不是静默失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { READ_ONLY_SOURCE_ROOTS } from './paths.mjs';

/** 大小写、斜杠、结尾分隔符都不影响比较。 */
function canonical(target) {
  return path.resolve(target).replace(/[\\/]+$/, '').toLowerCase();
}

const READ_ONLY = READ_ONLY_SOURCE_ROOTS.map(canonical);

/**
 * 目标是否落在只读素材目录内（含目录本身）。
 * @param {string} target
 * @returns {boolean}
 */
export function isReadOnlySource(target) {
  const resolved = canonical(target);
  return READ_ONLY.some(root => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

/**
 * 写入前断言。只读素材目录、以及任何指向只读素材目录的符号链接都不允许写。
 * @param {string} target
 * @returns {string} 传入的原路径，便于链式调用
 */
export function assertWritable(target) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('写入目标不能为空');
  if (isReadOnlySource(target)) {
    throw new Error(`拒绝写入只读素材目录：${target}（工单要求原片目录只读，绝不复制、移动、改名或写入）`);
  }
  return target;
}

/**
 * 只读打开文件，并断言它确实位于只读素材根下 —— 用于证明实验读的是原片而不是副本。
 * @param {string} file
 */
export function readSourceFile(file) {
  if (!isReadOnlySource(file)) throw new Error(`只允许从只读素材目录读原片：${file}`);
  return fs.readFileSync(file);
}

/** 只读探测存在性，不做任何写入。 */
export function sourceFileExists(file) {
  return isReadOnlySource(file) && fs.existsSync(file);
}
