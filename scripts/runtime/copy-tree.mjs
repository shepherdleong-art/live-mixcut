// 复制目录树的共享实现。
//
// 起因：Windows 上路径含非 ASCII 字符（本项目工作目录就叫「…实拍混剪工作台」）时，
// 本机 node-runtime v22.22.3 的 fs.cpSync 会在复制中途原生崩溃（0xC0000409，
// 2026-11-11 在本机复现；纯 ASCII 路径正常，手写递归复制正常）。崩溃发生在原生层，
// try/catch 兜不住，所以只能先判定路径再决定走哪条实现。
//
// 包装管线时代（已删除的 HyperFrames 全片 CLI）里早有同样动机的手写 copyDir
// （2026-09-01 实测），这里把它抽成共享工具，供构建、包装资源同步等脚本复用。
import fs from 'node:fs';
import path from 'node:path';

function hasNonAscii(value) {
  return /[^\x00-\x7f]/.test(value);
}

/** 原生 fs.cpSync 在这些路径上是否安全（不安全的路径会崩进程，不能靠 catch）。 */
export function canUseNativeCopy(...paths) {
  return process.platform !== 'win32' || !paths.some(hasNonAscii);
}

/**
 * 复制 source 到 target，签名对齐 fs.cpSync 的常用子集：
 *   { recursive: true, force, filter, dereference, verbatimSymlinks }
 *
 * 原生安全时直接用 fs.cpSync，行为与原实现完全一致；否则手写递归复制。手写实现
 * 一律跟随链接（交付负载必须自包含，链接目标直接复制内容），并覆盖已存在的目标。
 */
export function copyTree(source, target, options = {}) {
  const {
    force = true,
    filter,
    dereference = false,
    verbatimSymlinks = false,
  } = options;

  if (canUseNativeCopy(source, target)) {
    fs.cpSync(source, target, { recursive: true, force, filter, dereference, verbatimSymlinks });
    return;
  }

  manualCopy(source, target, { filter });
}

function manualCopy(source, target, { filter }) {
  if (filter && !filter(source, target)) return;
  // 跟随链接：只复制内容，交付负载里不保留链接。
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      manualCopy(path.join(source, entry), path.join(target, entry), { filter });
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}
