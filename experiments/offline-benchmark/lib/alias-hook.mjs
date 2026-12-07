/**
 * `@/` 路径别名解析钩子（只用于实验脚本，不进生产构建）。
 *
 * 仓库的 tsconfig 把 `@/*` 映射到仓库根，但测试运行器是裸 `node --import`，
 * 没有别名解析。生产模块一旦经过 `@/lib/db`（例如 `lib/script-providers/store.ts`）
 * 就无法被直接 import。这里用 `module.registerHooks` 做一次最小映射，
 * 让实验可以**只读复用**生产代码，而不需要改任何生产文件。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs <script>
 */
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)), '..', '..');
const repoRoot = process.env.OFFLINE_BENCHMARK_REPO_ROOT
  ? path.resolve(process.env.OFFLINE_BENCHMARK_REPO_ROOT)
  : DEFAULT_REPO_ROOT;

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs'];

/** 生产代码在少数文件里用无扩展名相对导入（走打包器解析）；Node ESM 需要补扩展名。 */
function withExtension(target) {
  if (path.extname(target)) return fs.existsSync(target) ? target : null;
  for (const extension of EXTENSIONS) {
    const candidate = `${target}${extension}`;
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const extension of EXTENSIONS) {
    const candidate = path.join(target, `index${extension}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const TS_PARENT = /\.(?:ts|tsx|mts)$/u;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@' || specifier.startsWith('@/')) {
      const relative = specifier === '@' ? '' : specifier.slice(2);
      const resolved = withExtension(path.join(repoRoot, relative));
      if (resolved) return nextResolve(pathToFileURL(resolved).href, context);
      return nextResolve(specifier, context);
    }
    // 只对 TS 源文件补扩展名：TS 源码走 ESM 加载，返回 file URL 是合法的。
    // 第三方 .js（CJS）里的无扩展名 require 必须原样交给 CJS 加载器，否则会拿到 URL 而报错。
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier)
      && context.parentURL && TS_PARENT.test(context.parentURL)) {
      const parent = fileURLToPath(context.parentURL);
      const resolved = withExtension(path.resolve(path.dirname(parent), specifier));
      if (resolved) return nextResolve(pathToFileURL(resolved).href, context);
    }
    return nextResolve(specifier, context);
  },
});
