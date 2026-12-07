import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { register } from 'node:module';

// POSIX-only: 用 /bin/bash 跑 start/stop-litellm.sh，并依赖可执行位与 SIGTERM 语义。
// Windows 对应的公司侧边车契约由独立的 Windows 启动入口（scripts/windows/start-desktop.mjs）覆盖，
// 这里在非 POSIX 平台显式跳过，而不是假装通过。
if (process.platform === 'win32') {
  console.log('SKIP independent-company-startup.test.mjs: 该用例验证 POSIX 下的 litellm 侧边车启停脚本（/bin/bash + 可执行位 + SIGTERM），Windows 不适用');
  process.exit(0);
}

register('./typescript-extension-loader.mjs', import.meta.url);
const { inspectCompanyProviderRuntime } = await import('../lib/company-provider-runtime.ts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'independent-company-startup-')));
const application = path.join(root, 'application');
const data = path.join(root, 'data');
fs.mkdirSync(data);
for (const name of ['scripts/start-litellm.sh', 'scripts/stop-litellm.sh', 'scripts/runtime/ports.mjs', 'scripts/runtime/stack-state.mjs']) {
  const target = path.join(application, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.resolve(name), target);
}
const executable = path.join(application, '.venv-litellm/bin/litellm');
fs.mkdirSync(path.dirname(executable), { recursive: true });
fs.writeFileSync(executable, `#!${process.execPath}\nconst http=require('node:http');const port=Number(process.argv[process.argv.indexOf('--port')+1]);http.createServer((req,res)=>{if(req.url!='/health/liveliness')throw Error('unexpected model request');res.writeHead(200).end('{}');}).listen(port,'127.0.0.1');\n`, { mode: 0o755 });
fs.writeFileSync(path.join(data, 'config.yaml'), 'model_list: []\n');
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const env = { ...process.env, LIVE_MIXCUT_DATA_ROOT: data, CREATIVE_STUDIO_DATA_ROOT: data,
  CREATIVE_STUDIO_LITELLM_PORT: String(port), CREATIVE_STUDIO_NODE: process.execPath };
const run = name => spawnSync('/bin/bash', [path.join(application, `scripts/${name}-litellm.sh`)], { env, encoding: 'utf8', timeout: 15_000 });
try {
  const started = run('start');
  assert.equal(started.status, 0, started.stderr);
  assert.equal((await inspectCompanyProviderRuntime({ root: data, applicationRoot: application })).status, 'ready');
  assert.equal(run('start').status, 0, 'starting the owned healthy sidecar is idempotent');
  const stopped = run('stop');
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(fs.existsSync(path.join(data, 'storage/run/stack.json')), false);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/health/liveliness`));
  console.log('independent company sidecar config/state isolation, start and stop passed (fake health-only executable)');
} finally {
  run('stop');
  fs.rmSync(root, { recursive: true, force: true });
}
