// 当前桌面占用 .next 时，在独立目录构建同一份源码用于生产浏览器验收。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { prepareBuildInputs, materializeBuildLinks, BUILD_DIRS, BUILD_FILES } from '../../scripts/build-production.mjs';
import { scanWatchedSources } from '../../scripts/runtime/build-stamp.mjs';
import { copyTree } from '../../scripts/runtime/copy-tree.mjs';

const root = process.cwd();
const evidence = path.join(root, '.scratch', 'effective-range-editor');
const reuse = process.argv.includes('--reuse');
const stage = reuse ? JSON.parse(fs.readFileSync(path.join(evidence, 'preview-build.json'), 'utf8')).stage
  : fs.mkdtempSync(path.join(root, '.cache', 'effective-range-preview-'));
if (path.dirname(path.resolve(stage)) !== path.join(root, '.cache') || !path.basename(stage).startsWith('effective-range-preview-')) {
  throw new Error('验收构建目录必须在本工作区缓存内');
}
const sourceStamp = scanWatchedSources(root);
console.log('准备独立生产验收目录…');
if (reuse) {
  for (const name of [...BUILD_DIRS, ...BUILD_FILES]) {
    if (fs.existsSync(path.join(root, name))) copyTree(path.join(root, name), path.join(stage, name));
  }
} else prepareBuildInputs(root, stage);
function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: stage, windowsHide: true,
    env: { ...process.env, CREATIVE_STUDIO_DATA_ROOT: stage, LIVE_MIXCUT_DATA_ROOT: stage },
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  fs.appendFileSync(path.join(evidence, 'preview-build.log'), `${result.stdout ?? ''}\n${result.stderr ?? ''}\n`);
  if (result.error || result.status !== 0) throw result.error ?? new Error(`构建失败：${result.stderr?.slice(-2000)}`);
}
console.log('编译独立生产版本…');
run(path.join(stage, 'node_modules', 'next', 'dist', 'bin', 'next'), ['build']);
materializeBuildLinks(stage);
// 同步器只复制明确的打包资源；此链接仅供复制，不进入编译或最终产物。
const packagingLink = path.join(stage, 'packaging');
fs.symlinkSync(path.join(root, 'packaging'), packagingLink, 'junction');
try { run(path.join(root, 'scripts', 'sync-standalone-assets.mjs')); }
finally { fs.unlinkSync(packagingLink); }
if (scanWatchedSources(root).newestMs !== sourceStamp.newestMs) throw new Error('编译期间源码有变化，不能作为最终验收构建');
fs.writeFileSync(path.join(evidence, 'preview-build.json'), JSON.stringify({ stage, sourceStamp, builtAt: new Date().toISOString() }, null, 2));
console.log(`独立生产构建完成：${stage}`);
