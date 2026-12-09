// Explicit developer setup; the running application never downloads dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { copyTree } from './runtime/copy-tree.mjs';

const root = process.cwd();
const packaging = path.join(root, 'packaging');
const contract = JSON.parse(fs.readFileSync(path.join(packaging, 'film-runtime.json'), 'utf8'));
// 安装边界契约：schemaVersion 1 是 HyperFrames 运行时，2 起改为 puppeteer-core。
// 旧 checkout 带着 v1 契约来跑这个脚本时必须立刻给出可操作提示，
// 而不是等安装完依赖后在缺 hyperframes 的地方报一句难定位的错。
const SUPPORTED_RUNTIME_SCHEMA_VERSION = 2;
if (contract.schemaVersion !== SUPPORTED_RUNTIME_SCHEMA_VERSION) {
  throw new Error(`包装运行时契约版本不匹配：packaging/film-runtime.json 的 schemaVersion=${JSON.stringify(contract.schemaVersion)}，`
    + `本脚本只支持 ${SUPPORTED_RUNTIME_SCHEMA_VERSION}。schemaVersion 1 的旧安装使用 HyperFrames，`
    + '请重新获取工作台代码（或运行迁移脚本）后再执行 npm run setup:packaging。');
}
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('请通过 npm run setup:packaging 运行');
const result = spawnSync(process.execPath, [npmCli, 'ci', '--prefix', packaging, '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'inherit', windowsHide: true });
if (result.status !== 0) throw new Error('包装依赖安装失败');
const { install, Browser } = await import(pathToFileURL(path.join(packaging, 'node_modules/@puppeteer/browsers/lib/main.js')).href);
const cacheDir = path.join(root, '.cache', 'packaging-browser');
const browser = await install({ browser: Browser.CHROMEHEADLESSSHELL, buildId: contract.chromeVersion, cacheDir });
const target = path.join(packaging, 'runtime', 'chrome-headless-shell');
fs.mkdirSync(target, { recursive: true });
copyTree(path.dirname(browser.executablePath), target);
const puppeteerCoreVersion = JSON.parse(fs.readFileSync(path.join(packaging, 'node_modules/puppeteer-core/package.json'), 'utf8')).version;
if (puppeteerCoreVersion !== contract.puppeteerCoreVersion) throw new Error('包装依赖版本与运行时契约不一致');
console.log(`包装运行时已安装（puppeteer-core ${puppeteerCoreVersion} / Chrome ${contract.chromeVersion}）`);
