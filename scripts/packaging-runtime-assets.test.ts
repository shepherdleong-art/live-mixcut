// 工单 04：包装目录定位与「执行检查」资源清单的回归。
//
// 背景：`checkBatchFormulaExecution` 与 `resolvePackagingDir` 过去都用
// `packaging/package-video.mjs`（HyperFrames 全片 CLI）当锚点。该脚本已删除，
// 现在必须改为「实际参与截图渲染的模板与资源」。本文件固定这份清单的形状，
// 并回归删除后不得再出现的引用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  packagingBrowserExecutable, packagingRenderAssetFiles, resolvePackagingDir, resolvePackagingTemplateDir,
} from '../lib/media-core/packaging-runtime.ts';
import { PACKAGING_TEMPLATE_IDS } from '../lib/media-core/packaging-vars.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const packagingDir = path.join(repoRoot, 'packaging');
process.env.CREATIVE_STUDIO_PACKAGING_DIR = packagingDir;

// ── 1. 包装目录锚点 ───────────────────────────────────────────────────────
assert.equal(resolvePackagingDir(), packagingDir, '包装目录必须解析到仓库 packaging 目录');
assert.ok(fs.existsSync(path.join(packagingDir, 'package.json')), '锚点 package.json 必须存在');
assert.equal(fs.existsSync(path.join(packagingDir, 'package-video.mjs')), false,
  'package-video.mjs 已删除，不能再作为目录锚点');

// ── 2. 旧模板名回退仍生效 ─────────────────────────────────────────────────
assert.equal(path.basename(resolvePackagingTemplateDir(packagingDir, 'overlay-basic')), 'overlay-poster',
  '历史 overlay-basic 字段必须安全回退到现行默认模板');
assert.throws(() => resolvePackagingTemplateDir(packagingDir, 'overlay-nope'), /包装模板/,
  '未知模板必须给出可操作的错误');

// ── 3. 每套现行模板的「参与渲染资源」清单 ───────────────────────────────
for (const template of PACKAGING_TEMPLATE_IDS) {
  const templateDir = path.join(packagingDir, 'templates', template);
  const files = packagingRenderAssetFiles(packagingDir, template);
  assert.ok(files.length > 0, `${template}: 资源清单不能为空`);
  assert.equal(new Set(files).size, files.length, `${template}: 资源清单不得重复`);

  // 清单里每一项都必须真实存在（缺失即「执行检查」失败的可操作原因）。
  for (const file of files) assert.ok(fs.existsSync(file), `${template}: 清单项不存在 ${file}`);

  // 必须包含模板页与模板本地 GSAP（时间线依赖）。
  assert.ok(files.includes(path.join(templateDir, 'index.html')), `${template}: 缺少 index.html`);
  assert.ok(files.includes(path.join(templateDir, 'gsap.min.js')), `${template}: 缺少 gsap.min.js`);

  // 必须包含 assets/** 的全部贴图。
  const assetsDir = path.join(templateDir, 'assets');
  const expectedAssets = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).map(name => path.join(assetsDir, name)).sort()
    : [];
  assert.deepEqual(files.filter(file => file.startsWith(assetsDir + path.sep)), expectedAssets,
    `${template}: assets 清单必须完整且稳定`);

  // palette.json 只有海报模板有；有则必须包含。
  assert.equal(files.includes(path.join(templateDir, 'palette.json')),
    fs.existsSync(path.join(templateDir, 'palette.json')), `${template}: palette.json 清单与磁盘不一致`);

  // 常驻浏览器可执行文件必须在清单里（缺了封面截图直接失败）。
  assert.ok(files.includes(packagingBrowserExecutable(packagingDir)), `${template}: 缺少常驻浏览器`);

  // 清单不得包含已被删除的遗留脚本。
  for (const stale of ['package-video.mjs', '_t-verify.mjs', 'win-hide-spawn.cjs']) {
    assert.equal(files.some(file => path.basename(file) === stale), false, `${template}: 清单仍含 ${stale}`);
  }
  // 只收本模板目录下的资源，不能把其它模板算进来。
  const others = PACKAGING_TEMPLATE_IDS.filter(candidate => candidate !== template)
    .map(candidate => path.join(packagingDir, 'templates', candidate) + path.sep);
  assert.equal(files.some(file => others.some(prefix => file.startsWith(prefix))), false,
    `${template}: 清单混入了其它模板的资源`);
}

// 磁盘上缺少被模板引用的贴图时，执行检查应指出具体文件。
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-missing-asset-'));
  const template = path.join(root, 'templates', 'overlay-journal');
  try {
    fs.mkdirSync(template, { recursive: true });
    fs.writeFileSync(path.join(template, 'index.html'), '<img src="assets/cover-frame.png">');
    fs.writeFileSync(path.join(template, 'gsap.min.js'), '');
    const browser = packagingBrowserExecutable(root);
    if (!process.env.HYPERFRAMES_BROWSER_PATH) {
      fs.mkdirSync(path.dirname(browser), { recursive: true });
      fs.writeFileSync(browser, '');
    }
    assert.throws(() => packagingRenderAssetFiles(root, 'overlay-journal'), /cover-frame\.png/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// ── 4. 浏览器可执行文件路径策略 ──────────────────────────────────────────
delete process.env.HYPERFRAMES_BROWSER_PATH;
assert.equal(packagingBrowserExecutable(packagingDir),
  path.join(packagingDir, 'runtime', 'chrome-headless-shell',
    process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'));
process.env.HYPERFRAMES_BROWSER_PATH = path.join(repoRoot, 'custom-chrome');
assert.equal(packagingBrowserExecutable(packagingDir), path.join(repoRoot, 'custom-chrome'),
  'HYPERFRAMES_BROWSER_PATH 仍是受支持的历史遗留覆盖入口');
delete process.env.HYPERFRAMES_BROWSER_PATH;

// ── 5. 删除回归：仓库里不得再有遗留脚本/模板/依赖引用 ────────────────────
const legacyPaths = [
  'packaging/package-video.mjs', 'packaging/_t-verify.mjs', 'packaging/win-hide-spawn.cjs',
  'packaging/templates/overlay-basic',
];
for (const relative of legacyPaths) {
  assert.equal(fs.existsSync(path.join(repoRoot, relative)), false, `遗留路径必须已删除：${relative}`);
}

function walk(directory: string, result: string[] = []): string[] {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'outputs') continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(target, result);
    else if (/\.(?:ts|tsx|mjs|cjs|js|json)$/.test(entry.name)) result.push(target);
  }
  return result;
}

// 生产代码（app / lib / components / scripts）不得再引用被删脚本。
const productionRoots = ['app', 'lib', 'components', 'scripts'].map(name => path.join(repoRoot, name));
for (const file of productionRoots.flatMap(root => walk(root))) {
  if (path.basename(file) === 'packaging-runtime-assets.test.ts') continue;
  if (path.basename(file) === 'packaging-runtime.ts') continue; // 该文件用注释记录历史锚点
  const source = fs.readFileSync(file, 'utf8');
  for (const stale of ['package-video.mjs', '_t-verify.mjs', 'win-hide-spawn.cjs']) {
    assert.equal(source.includes(stale), false, `${path.relative(repoRoot, file)} 仍引用已删除的 ${stale}`);
  }
}

// 依赖变化：hyperframes 消失，puppeteer-core 成为直接依赖。
const packagingPackage = JSON.parse(fs.readFileSync(path.join(packagingDir, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
};
assert.equal(packagingPackage.dependencies?.hyperframes, undefined, 'packaging 不得再依赖 hyperframes');
assert.equal(packagingPackage.dependencies?.['puppeteer-core'], '25.14.0', 'puppeteer-core 必须是钉死的直接依赖');
assert.equal(packagingPackage.dependencies?.['@puppeteer/browsers'], '3.2.5',
  '@puppeteer/browsers 必须显式声明（setup-packaging-runtime 依赖它的内部路径）');

const lock = JSON.parse(fs.readFileSync(path.join(packagingDir, 'package-lock.json'), 'utf8')) as {
  lockfileVersion: number;
  packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
};
assert.equal(lock.lockfileVersion, 3);
assert.equal(Object.keys(lock.packages).some(key => key.includes('hyperframes')), false, '锁文件不得再含 hyperframes');
assert.deepEqual(lock.packages[''].dependencies, { '@puppeteer/browsers': '3.2.5', 'puppeteer-core': '25.14.0' });
assert.equal(lock.packages['node_modules/puppeteer-core'].version, '25.14.0');

const contract = JSON.parse(fs.readFileSync(path.join(packagingDir, 'film-runtime.json'), 'utf8')) as Record<string, unknown>;
assert.equal(contract.schemaVersion, 2, '运行时契约语义已变，schemaVersion 必须为 2');
assert.equal(contract.puppeteerCoreVersion, packagingPackage.dependencies?.['puppeteer-core']);
assert.equal(contract.hyperframesVersion, undefined, '契约不得再声明 hyperframesVersion');
assert.equal(typeof contract.chromeVersion, 'string', 'chromeVersion 必须保留（setup 按它下载浏览器）');

// 构建脚本：资源同步允许列表不得再要求被删文件，否则 npm run build 直接失败。
const syncSource = fs.readFileSync(path.join(repoRoot, 'scripts/sync-packaging-assets.mjs'), 'utf8');
assert.equal(syncSource.includes('package-video.mjs'), false, 'sync-packaging-assets 仍要求 package-video.mjs');
assert.equal(syncSource.includes('win-hide-spawn.cjs'), false, 'sync-packaging-assets 仍要求 win-hide-spawn.cjs');

// 安装脚本：版本校验对象必须是 puppeteer-core。
const setupSource = fs.readFileSync(path.join(repoRoot, 'scripts/setup-packaging-runtime.mjs'), 'utf8');
assert.equal(setupSource.includes('hyperframesVersion'), false, 'setup-packaging-runtime 仍引用旧版契约字段');
assert.ok(setupSource.includes('puppeteerCoreVersion'), 'setup-packaging-runtime 必须校验 puppeteerCoreVersion');
assert.ok(setupSource.includes('SUPPORTED_RUNTIME_SCHEMA_VERSION'), 'setup-packaging-runtime 必须校验运行时契约版本');

// 安装边界：旧安装（schemaVersion 1 / HyperFrames）必须快速失败并给出可操作提示。
{
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-runtime-schema-'));
  try {
    fs.mkdirSync(path.join(tempRoot, 'packaging'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'packaging', 'film-runtime.json'), JSON.stringify({
      schemaVersion: 1, hyperframesVersion: '0.8.134', chromeVersion: '152.0.7977.30',
    }, null, 2));
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/setup-packaging-runtime.mjs')], {
      cwd: tempRoot, encoding: 'utf8',
      env: { ...process.env, npm_execpath: '' },
    });
    assert.notEqual(result.status, 0, '旧契约必须让安装脚本失败');
    assert.match(result.stderr, /schemaVersion=1/, '错误必须指出实际的旧契约版本');
    assert.match(result.stderr, /只支持 2/, '错误必须说明受支持的版本');
    assert.match(result.stderr, /HyperFrames|旧安装/, '错误必须说明旧安装来源与恢复动作');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

// 执行检查必须走统一的资源清单，而不是旧的文件存在性检查。
const rendererSource = fs.readFileSync(path.join(repoRoot, 'lib/live-mixcut/batch-renderer.ts'), 'utf8');
assert.ok(rendererSource.includes('packagingRenderAssetFiles(directory, packaging.template)'),
  'checkBatchFormulaExecution 必须展开 packagingRenderAssetFiles');

console.log('PASS packaging runtime assets, template asset manifest, dependency and deletion regressions');
