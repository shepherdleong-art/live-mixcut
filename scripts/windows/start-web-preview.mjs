import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const port = 3216;
const origin = `http://127.0.0.1:${port}`;

function pathHash(directory) {
  const path = existsSync(directory) ? realpathSync(directory) : resolve(directory);
  return createHash('sha256').update(path.toLowerCase()).digest('hex').slice(0, 16);
}

function instancePrefix(dataDir) {
  return `web-preview-${pathHash(dataDir)}-`;
}

async function readInstanceId(serviceOrigin) {
  try {
    const url = new URL(serviceOrigin);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) return undefined;
    const response = await fetch(new URL('/api/desktop/health', url), {
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return undefined;
    const { instanceId } = await response.json();
    return typeof instanceId === 'string' ? instanceId : undefined;
  } catch {
    return undefined;
  }
}

export async function hasWebPreview(dataDir) {
  return (await readInstanceId(origin))?.startsWith(instancePrefix(dataDir)) ?? false;
}

async function hasDesktopService(dataDir) {
  const stateFile = join(dataDir, 'storage', 'run', 'electron-service.json');
  if (!existsSync(stateFile)) return false;
  const { origin: desktopOrigin, instanceId } = JSON.parse(readFileSync(stateFile, 'utf8'));
  return Boolean(instanceId) && await readInstanceId(desktopOrigin) === instanceId;
}

function startLiteLLM(dataDir, env) {
  if (!existsSync(join(root, '.venv-litellm', 'Scripts', 'litellm.exe'))) return;
  if (![dataDir, root].some(directory => existsSync(join(directory, 'config.yaml')))) return;
  const result = spawnSync(process.execPath, ['scripts/windows/litellm.mjs', 'start'], {
    cwd: root, env, stdio: 'inherit', windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    console.warn('LiteLLM 未能启动。网页仍可打开，可在「辅助 AI 设置」查看状态。');
  }
}

async function startPreview() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('请使用 Node.js 22 或更新版本。');
  const { dataRoot, dataRootUnavailableReason } = await import('../../lib/data-root.ts');
  const dataDir = dataRoot();
  const unavailable = dataRootUnavailableReason();
  if (unavailable) throw new Error(unavailable);
  if (await hasDesktopService(dataDir)) {
    throw new Error('桌面端正在使用这个数据目录。请先关闭桌面端，再打开网页预览。');
  }

  const dataEnvFile = join(dataDir, '.env.local');
  if (existsSync(dataEnvFile)) process.loadEnvFile(dataEnvFile);
  const instanceId = `${instancePrefix(dataDir)}${pathHash(root)}`;
  const env = {
    ...process.env,
    LIVE_MIXCUT_DATA_ROOT: dataDir,
    CREATIVE_STUDIO_DATA_ROOT: dataDir,
    CREATIVE_STUDIO_APPLICATION_ROOT: root,
    CREATIVE_STUDIO_INSTANCE_ID: instanceId,
    NODE_ENV: 'development',
    NEXT_TELEMETRY_DISABLED: '1',
  };

  startLiteLLM(dataDir, env);
  if (await readInstanceId(origin) === instanceId) {
    console.log(`网页预览已在运行 ${origin}`);
    return;
  }
  if (!existsSync(join(root, 'node_modules', 'next', 'dist', 'bin', 'next'))) {
    throw new Error('项目依赖尚未安装。请在项目目录运行 npm ci，再双击 start-web-preview.cmd。');
  }

  const logs = join(root, '.cache', 'web-preview');
  mkdirSync(logs, { recursive: true });
  const logFile = join(logs, 'next.log');
  const log = openSync(logFile, 'a');
  let child;
  try {
    child = spawn(process.execPath, ['scripts/run-next.mjs', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: root, env, detached: true, windowsHide: true, stdio: ['ignore', log, log],
    });
  } finally {
    closeSync(log);
  }
  let launchError;
  child.on('error', error => { launchError = error; });
  child.unref();

  console.log('正在启动网页预览，首次打开页面时会按需编译。');
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await readInstanceId(origin) === instanceId) {
      console.log(`网页预览已就绪 ${origin}`);
      return;
    }
    if (launchError || child.exitCode !== null || child.signalCode !== null) break;
    await delay(500);
  }
  throw new Error(`网页预览启动失败。${launchError ? ` ${launchError.message}` : ''}\n请查看 ${logFile}`);
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try {
    await startPreview();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
