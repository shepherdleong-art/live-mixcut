#!/usr/bin/env node
/**
 * Windows 下本项目独立 LiteLLM 侧车的启停逻辑，语义对齐 scripts/start-litellm.sh /
 * scripts/stop-litellm.sh：
 *   - 只使用 <project>/.venv-litellm 里的 litellm，不碰旧应用或系统安装；
 *   - 端口默认 4001（macOS 版默认 4000；本机 4000 可能已被旧应用占用）；
 *   - 就绪后写 <dataRoot>/storage/run/stack.json，界面据此显示「LiteLLM 已就绪」；
 *   - 启动时移除 HTTP(S)_PROXY 等变量，公司网关按本机内网路由直连。
 *
 * 用法：node scripts/windows/litellm.mjs <start|stop|status>
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { clearStackState, readStackState, writeStackState } from '../runtime/stack-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataRoot = path.resolve(
  process.env.LIVE_MIXCUT_DATA_ROOT
  || process.env.CREATIVE_STUDIO_DATA_ROOT
  || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut'),
);
// start-desktop.cmd 在桌面服务加载数据目录的 .env.local 前启动代理。
// 只取端口，避免把文件里的其他服务凭证传给代理进程。
function configuredPort() {
  const explicit = process.env.CREATIVE_STUDIO_LITELLM_PORT?.trim();
  if (explicit) return explicit;
  const envFile = path.join(dataRoot, '.env.local');
  if (!fs.existsSync(envFile)) return undefined;
  return parseEnv(fs.readFileSync(envFile, 'utf8')).CREATIVE_STUDIO_LITELLM_PORT;
}

const requestedPort = Number(configuredPort() || 4001);
const port = Number.isInteger(requestedPort) && requestedPort >= 1 && requestedPort <= 65535 ? requestedPort : 4001;

const litellmExe = path.join(root, '.venv-litellm', 'Scripts', 'litellm.exe');
const configFile = [path.join(dataRoot, 'config.yaml'), path.join(root, 'config.yaml')]
  .find((candidate) => fs.existsSync(candidate));
const logDir = path.join(dataRoot, 'storage', 'logs');
const stackStopScript = path.join(root, 'stop-litellm.cmd');
const healthUrl = `http://127.0.0.1:${port}/health/liveliness`;

function fail(message) {
  process.stderr.write(`\n${message}\n`);
  process.exit(1);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function healthOk(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(healthUrl, { signal: controller.signal });
    return response.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 端口被非本应用进程占用时返回 true：任何 HTTP 响应都算占用。 */
async function portOccupied() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    await fetch(healthUrl, { signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function currentStack() {
  try {
    return readStackState(dataRoot);
  } catch {
    return null;
  }
}

async function alreadyReady(stack) {
  const pid = Number(stack?.litellmPid);
  const statePort = Number(stack?.proxyPort || stack?.litellmPort);
  if (!processAlive(pid) || statePort !== port) return false;
  return healthOk();
}

async function start() {
  if (!configFile) {
    fail(`缺少配置文件：${path.join(dataRoot, 'config.yaml')} 或 ${path.join(root, 'config.yaml')}`);
  }
  if (!fs.existsSync(litellmExe)) {
    fail(`缺少 LiteLLM：${litellmExe}\n请先在项目根运行：py -3.12 -m venv .venv-litellm，再用 .venv-litellm\\Scripts\\python -m pip install -r requirements-litellm.txt`);
  }

  const stack = currentStack();
  if (stack && await alreadyReady(stack)) {
    process.stdout.write(`LiteLLM 已就绪: ${healthUrl}\n`);
    return;
  }

  if (await portOccupied()) {
    fail(`端口 ${port} 已被其他进程占用，未启动 LiteLLM。\n`
      + '如果是旧应用的代理，请保持它运行并改用其它端口：设置 CREATIVE_STUDIO_LITELLM_PORT 后再启动。');
  }

  clearStackState(dataRoot);
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(path.join(dataRoot, 'storage', 'run'), { recursive: true });

  const childEnv = { ...process.env };
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    delete childEnv[name];
  }
  childEnv.LITELLM_LOCAL_MODEL_COST_MAP = 'True';
  childEnv.PYTHONUTF8 = '1';

  const stdoutFd = fs.openSync(path.join(logDir, 'litellm.out.log'), 'a');
  const stderrFd = fs.openSync(path.join(logDir, 'litellm.err.log'), 'a');
  const child = spawn(
    litellmExe,
    ['--config', configFile, '--host', '127.0.0.1', '--port', String(port)],
    { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', stdoutFd, stderrFd], env: childEnv },
  );
  child.unref();

  let exited = false;
  child.on('exit', () => { exited = true; });

  process.stdout.write(`正在启动 LiteLLM（仅监听 127.0.0.1:${port}）…\n`);
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (exited) break;
    if (await healthOk()) {
      ready = true;
      break;
    }
    await delay(2000);
  }

  if (!ready) {
    if (!exited && processAlive(child.pid)) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    }
    clearStackState(dataRoot);
    fail(`LiteLLM 60 秒内未就绪，请查看 ${path.join(logDir, 'litellm.err.log')}`);
  }

  writeStackState(dataRoot, {
    version: 1,
    litellmPid: child.pid,
    litellmPort: port,
    proxyPort: port,
    litellmRuntime: 'venv-litellm',
    litellmInterpreter: litellmExe,
    stopScript: stackStopScript,
    startedAt: new Date().toISOString().replace(/Z$/, ''),
  });
  process.stdout.write(`LiteLLM 已就绪: ${healthUrl}\n`);
}

function commandLineOf(pid) {
  // PowerShell 5.1 默认按控制台代码页输出；项目路径含中文，必须显式切到
  // UTF-8，否则 Node 按 utf8 解码会得到乱码，路径比对永远失败（停不掉进程）。
  const command = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; '
    + `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`;
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true },
  );
  return (result.stdout || '').replace(/^﻿/, '').trim();
}

async function stop() {
  const stack = currentStack();
  if (!stack) {
    process.stdout.write('没有发现由本项目启动的 LiteLLM。\n');
    return;
  }
  const pid = Number(stack.litellmPid);
  if (processAlive(pid)) {
    const commandLine = commandLineOf(pid).toLowerCase();
    const expected = litellmExe.toLowerCase().replace(/\//g, '\\');
    if (!commandLine.includes(expected)) {
      process.stdout.write('状态文件中的 PID 不属于本项目 LiteLLM，未结束该进程。\n');
    } else {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      process.stdout.write('LiteLLM 已停止。\n');
    }
  }
  clearStackState(dataRoot);
}

async function status() {
  const stack = currentStack();
  if (!stack) {
    process.stdout.write('LiteLLM 未启动（无 stack.json）。\n');
    return;
  }
  const pid = Number(stack.litellmPid);
  const statePort = Number(stack.proxyPort || stack.litellmPort || port);
  const alive = processAlive(pid);
  const healthy = alive ? await healthOk() : false;
  process.stdout.write(
    `LiteLLM ${healthy && statePort === port ? '已就绪' : '未就绪'}：pid=${pid || '-'} port=${statePort} `
    + `health=${healthy ? 'ok' : 'fail'}\n`,
  );
}

const action = process.argv[2];
if (action === 'start') await start();
else if (action === 'stop') await stop();
else if (action === 'status') await status();
else {
  process.stderr.write('用法: node scripts/windows/litellm.mjs <start|stop|status>\n');
  process.exit(2);
}
