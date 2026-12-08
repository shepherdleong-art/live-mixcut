// 冒烟：合并 integration 之后，样本构建所依赖的包装目录/模板/项目资源仍可解析（不改任何文件）。
const runtime = await import(new URL('../../lib/media-core/packaging-runtime.ts', import.meta.url).href);
const fs = await import('node:fs');
const path = await import('node:path');

const dir = runtime.resolvePackagingDir();
const templateDir = runtime.resolvePackagingTemplateDir(dir, 'overlay-minimal');
const browser = runtime.packagingBrowserExecutable(dir);
console.log(JSON.stringify({
  packagingDir: dir,
  packagingDirExists: fs.existsSync(path.join(dir, 'package.json')),
  templateDir,
  templateIndexExists: fs.existsSync(path.join(templateDir, 'index.html')),
  browser,
  browserExists: fs.existsSync(browser),
}, null, 2));
