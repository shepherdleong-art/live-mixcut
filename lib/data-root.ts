import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// The independent app never defaults to Creative Studio's checkout or business database.
// Each platform uses the same per-user location the desktop shell picks on its own
// (Electron's app.getPath('appData')): %APPDATA%\LiveMixcut on Windows,
// ~/Library/Application Support/LiveMixcut on macOS. Dev server, desktop shell and
// the stop script therefore resolve one directory without extra environment variables.
const defaultDataRoot = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut')
  : path.join(os.homedir(), 'Library', 'Application Support', 'LiveMixcut');
let resolvedRoot: string | null = null;
export function dataRoot(): string {
  // 延迟到第一次真正读数据时再取环境变量：模块可能被 schema/readiness 的静态 import
  // 提前加载，而测试/桌面壳会在 import 之后再设置 LIVE_MIXCUT_DATA_ROOT。
  if (resolvedRoot === null) {
    resolvedRoot = path.resolve(process.env.LIVE_MIXCUT_DATA_ROOT || process.env.CREATIVE_STUDIO_DATA_ROOT
      || defaultDataRoot);
  }
  return resolvedRoot;
}

/** 从路径本身往上找到第一个存在的祖先；沿途任何一级是悬空链接都返回它。 */
function findUnmountedLink(target: string): string | null {
  // parent 在循环体里算，不写成 `for (...; current = path.dirname(current))`：
  // Turbopack 16.2.7 不会重写 for 更新表达式里的 `path.dirname`，产物里会留下裸
  // `path` 标识符，instrumentation 一加载就抛 ReferenceError（HTTP 500 → 桌面端
  // 健康检查超时）。语义与原文一致，只是把更新表达式挪进循环体。
  let current = target;
  for (;;) {
    const parent = path.dirname(current);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      if (parent === current) return null;
      current = parent;
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        fs.statSync(current);
      } catch {
        return current;
      }
    }
    return null;
  }
}

/**
 * 数据根不可用时返回一句能照做的中文提示，可用时返回 null。
 *
 * 数据根本身可以是指向移动硬盘的链接（素材和库都放在外接盘）。盘没挂上时
 * 链接变成悬空链接：`mkdir` 直接 ENOENT，服务带着一整屏堆栈启动失败并卡在
 * 健康检查里，用户只看到「点了没反应」。这里提前把这种情况翻译成一句能操作的话。
 *
 * 数据根不存在时不算不可用：首次使用会按需创建。
 */
export function dataRootUnavailableReason(target: string = dataRoot()): string | null {
  // 悬空链接可能就在数据根本身，也可能是上面某一级（盘符目录）没挂上。
  const unmounted = findUnmountedLink(target);
  if (unmounted) {
    let linkTarget = unmounted;
    try {
      linkTarget = fs.readlinkSync(unmounted);
    } catch {
      // 读不到链接正文时就用路径本身，提示仍然可操作。
    }
    return `数据目录链接指向的磁盘没有挂载：${linkTarget}（悬空位置 ${unmounted}，数据根 ${target}）。`
      + '请插上移动硬盘后重试；也可以用 LIVE_MIXCUT_DATA_ROOT 指向一个本机目录。';
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    // 路径确实还不存在：首次使用，交给调用方按需创建。
    return null;
  }
  if (!stat.isDirectory()) {
    return `数据根不是目录：${target}。请检查 LIVE_MIXCUT_DATA_ROOT 指向的位置。`;
  }
  try {
    fs.accessSync(target, fs.constants.W_OK);
  } catch {
    return `数据根不可写：${target}。请检查目录权限，或用 LIVE_MIXCUT_DATA_ROOT 指向一个可写目录。`;
  }
  return null;
}
