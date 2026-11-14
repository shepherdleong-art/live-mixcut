/**
 * Windows 测试收尾兼容层（只用于测试运行器，不进入生产代码）。
 *
 * 很多既有测试在 finally 里删除临时数据根，但同一进程里还有懒打开的全局
 * SQLite 连接（例如读取原声服务配置时调用 getDb()）。Windows 不允许删除
 * 仍被打开的文件，rmSync 因此报 EBUSY，并把已经通过的断言伪装成失败。
 *
 * 这里只在删除遇到 EBUSY 时，先关闭 processLifecycle 记录的连接再重试一次；
 * 其他错误和真实断言失败照常抛出，不掩盖问题。
 */
import fs from 'node:fs';

const originalRmSync = fs.rmSync.bind(fs);

fs.rmSync = ((target, options) => {
  try {
    return originalRmSync(target, options);
  } catch (error) {
    if (!error || typeof error !== 'object' || error.code !== 'EBUSY') throw error;
    const lifecycle = globalThis.__liveMixcutProcessLifecycle;
    for (const connection of lifecycle?.databases?.values() ?? []) {
      try { connection.close(); } catch { /* already closed */ }
    }
    return originalRmSync(target, options);
  }
});
