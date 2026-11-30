#!/usr/bin/env node
/**
 * Windows 桌面入口的启动逻辑。`start-desktop.cmd` 只负责定位本文件并透传参数。
 *
 * 启动顺序与 macOS 的 `start-desktop.command` 一致：
 *   依赖 → 包装运行时 → 构建 → 桌面壳编译 → 数据根检查 → Electron。
 * 下面各处用「Windows 差异」标出平台必需的不同之处。
 *
 * 为什么逻辑不写在 .cmd 里：cmd.exe 按系统代码页解析批处理文件，UTF-8 中文提示
 * 会变成乱码。判定和中文输出放在 Node 里，批处理文件保持纯 ASCII。
 *
 * 参数：
 *   --rebuild    跳过构建戳比对，强制重新构建。
 *   --no-pause   启动失败时不等待按键（供脚本调用；批处理侧识别）。
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasWebPreview } from './start-web-preview.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
process.chdir(root);

/** Electron 43 的安装脚本要求 Node >= 22.12；更低版本连二进制都解不出来。 */
const MINIMUM_NODE = [22, 12, 0];
const args = process.argv.slice(2);
const forceRebuild = args.includes('--rebuild');

function fail(message) {
  process.stderr.write(`\n${message}\n`);
  process.exit(1);
}

function checkNodeVersion() {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  const [wantMajor, wantMinor, wantPatch] = MINIMUM_NODE;
  const tooOld = major < wantMajor
    || (major === wantMajor && (minor < wantMinor
      || (minor === wantMinor && patch < wantPatch)));
  if (tooOld) {
    fail(
      `实拍混剪需要 Node.js ${MINIMUM_NODE.join('.')} 或更高版本，当前是 v${process.versions.node}。\n`
      + '请安装 Node.js 22（x64）后重新运行 start-desktop.cmd。',
    );
  }
}

/**
 * npm 的调用方式：在 npm 脚本里直接用 node 跑 npm-cli.js；双击启动时 PATH 里
 * 只有 npm.cmd，而 Node 20 之后不再允许直接 spawn .cmd，必须经过 shell。
 */
function npmInvocation() {
  const npmCli = process.env.npm_execpath;
  if (npmCli && existsSync(npmCli)) {
    return { command: process.execPath, args: [npmCli], shell: false };
  }
  return { command: 'npm', args: [], shell: true };
}

function runNpm(npmArgs, label) {
  const invocation = npmInvocation();
  const result = spawnSync(
    invocation.command,
    [...invocation.args, ...npmArgs],
    { cwd: root, stdio: 'inherit', shell: invocation.shell, windowsHide: false },
  );
  if (result.error) {
    fail(`${label}未能启动：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${label}失败（${result.status === null ? result.signal : `退出码 ${result.status}`}）。`);
  }
}

/**
 * Windows 差异：electron 43 的 package.json 不再声明 postinstall，`npm ci` 只
 * 写入包目录而不解压二进制。缺 dist 时补跑一次官方 install.js，复用已下载的
 * 缓存；这一步在 macOS 上由同一份 install.js 完成，所以不是新引入的行为。
 */
function ensureElectronBinary() {
  const electronDir = join(root, 'node_modules', 'electron');
  const executable = join(electronDir, 'dist', 'electron.exe');
  if (existsSync(executable)) return executable;
  const installer = join(electronDir, 'install.js');
  if (!existsSync(installer)) {
    fail('node_modules 不完整（缺少 electron 包），请删除 node_modules 后重新运行 start-desktop.cmd。');
  }
  console.log('正在准备 Electron 运行时二进制…');
  const result = spawnSync(process.execPath, ['install.js'], {
    cwd: electronDir,
    stdio: 'inherit',
    windowsHide: false,
  });
  if (result.error) {
    fail(`Electron 运行时安装未能启动：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail('Electron 运行时安装失败。首次安装需要网络；离线环境请先准备好 Electron 缓存目录。');
  }
  if (!existsSync(executable)) {
    fail(`Electron 运行时仍不可用：${executable}\n请检查网络后重试，或手动运行 node node_modules/electron/install.js。`);
  }
  return executable;
}

/** 与桌面壳一致的默认数据根：Windows 用 %APPDATA%\\LiveMixcut（Roaming）。 */
function windowsDataRoot() {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'LiveMixcut');
}

/**
 * 构建戳判定：0=产物新鲜，1=源码更新，2=依赖清单更新（先 npm ci 再重建）。
 * mac 入口对任何非零结果都只重建；这里按 build-stamp 自己写明的语义，依赖清单
 * 变化时先补一次 npm ci，否则构建会沿用旧依赖。
 */
function resolveBuildPlan() {
  if (forceRebuild) {
    return { build: true, reinstallDeps: false, reason: '已指定 --rebuild' };
  }
  const stampPath = join(root, '.next', 'standalone', '.build-stamp');
  const check = spawnSync(
    process.execPath,
    ['scripts/runtime/build-stamp.mjs', 'check', stampPath, '.'],
    { cwd: root, encoding: 'utf8' },
  );
  const detail = (check.stdout ?? '').trim();
  if (check.status === 0) return { build: false, reinstallDeps: false, reason: '' };
  if (check.status === 2) return { build: true, reinstallDeps: true, reason: detail || '依赖清单已更新' };
  return { build: true, reinstallDeps: false, reason: detail || '构建戳缺失或无法读取' };
}

checkNodeVersion();

// 与 mac 入口一致：LIVE_MIXCUT_DATA_ROOT → CREATIVE_STUDIO_DATA_ROOT → 平台默认。
const dataRoot = process.env.LIVE_MIXCUT_DATA_ROOT
  || process.env.CREATIVE_STUDIO_DATA_ROOT
  || windowsDataRoot();
if (await hasWebPreview(dataRoot)) {
  fail('网页预览正在使用这个数据目录。请先在网页右上角点击「停止服务」，再启动桌面端。');
}

if (!existsSync(join(root, 'node_modules'))) {
  console.log('首次运行：正在安装依赖（npm ci）…');
  runNpm(['ci', '--no-audit', '--no-fund'], '安装依赖');
}

const electronExecutable = ensureElectronBinary();

if (!existsSync(join(root, 'packaging', 'runtime', 'chrome-headless-shell'))) {
  console.log('首次运行：正在准备包装运行时（Chrome headless shell），需要网络…');
  runNpm(['run', 'setup:packaging'], '准备包装运行时');
}

const plan = resolveBuildPlan();
if (plan.build) {
  console.log(`构建产物需要更新：${plan.reason}`);
  if (plan.reinstallDeps) {
    runNpm(['ci', '--no-audit', '--no-fund'], '按更新的依赖清单安装依赖');
  }
  console.log('正在构建应用（首次构建需要几分钟）…');
  runNpm(['run', 'build'], '构建应用');
} else {
  console.log('构建产物是最新的，跳过构建。');
}

runNpm(['run', 'build:desktop'], '编译桌面壳');

if (await hasWebPreview(dataRoot)) {
  fail('网页预览正在使用这个数据目录。请先在网页右上角点击「停止服务」，再启动桌面端。');
}

const childEnv = {
  ...process.env,
  LIVE_MIXCUT_DATA_ROOT: dataRoot,
  CREATIVE_STUDIO_DATA_ROOT: dataRoot,
  CREATIVE_STUDIO_APPLICATION_ROOT: root,
};

// 数据根不可用时在启动前说清原因，否则服务会崩在 getDb()，用户只看到健康检查超时。
const dataRootCheck = spawnSync(
  process.execPath,
  ['--no-warnings', 'scripts/runtime/data-root-check.mjs'],
  { cwd: root, env: childEnv, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: false },
);
if (dataRootCheck.status !== 0) {
  fail('实拍混剪没有启动：上面是数据目录的问题。');
}
console.log(`数据目录：${dataRoot}`);

// Windows 差异：本机环境可能设置了 ELECTRON_RUN_AS_NODE（例如其他工具的 Node
// 兼容开关）。它会让 electron.exe 按纯 Node 运行，窗口永远打不开。
delete childEnv.ELECTRON_RUN_AS_NODE;
// 桌面壳在开发模式下要从 PATH 里找 node.exe 拉起私有服务。直接把当前 Node 交给
// 它，避免 PATH 里恰好没有真实 node.exe（只有 shim）时启动失败。
childEnv.CREATIVE_STUDIO_NODE ||= process.execPath;

// 公司 LiteLLM 代理由 start-desktop.cmd 顶部的 litellm.mjs start 负责拉起；
// 直接运行本脚本（例如经 npm 调用）时不会启动它，可单独运行 start-litellm.cmd。
const litellmExe = join(root, '.venv-litellm', 'Scripts', 'litellm.exe');
const litellmConfig = [join(dataRoot, 'config.yaml'), join(root, 'config.yaml')]
  .some((candidate) => existsSync(candidate));
if (existsSync(litellmExe) && litellmConfig) {
  console.log('提示：检测到 .venv-litellm 与 config.yaml；直接运行本脚本不会启动 LiteLLM，请用 start-desktop.cmd 或 start-litellm.cmd。');
}

const passthrough = args.filter((argument) => argument !== '--rebuild' && argument !== '--no-pause');
console.log('正在启动实拍混剪…');
const electron = spawn(electronExecutable, ['.', ...passthrough], {
  cwd: root,
  env: childEnv,
  stdio: 'inherit',
  windowsHide: false,
});

electron.on('error', (error) => {
  fail(`无法启动 Electron：${error.message}`);
});
electron.on('exit', (code, signal) => {
  if (signal) {
    process.exit(1);
  }
  process.exit(code ?? 0);
});
