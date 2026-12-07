import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { register } from 'node:module';

// POSIX-only：用 /bin/bash 执行真实的 scripts/start-litellm.sh 与 scripts/stop-litellm.sh，
// 依赖 POSIX 可执行位、`.venv-litellm/bin/litellm` 布局和可捕获 SIGTERM。
// Windows 没有 /bin/bash，也没有这套 POSIX 启动布局（Windows 侧车是
// `.venv-litellm/Scripts/litellm.exe` + scripts/windows/litellm.mjs），所以本用例
// 在 Windows 未覆盖，不能算通过。仓库里的 4 条独立验收中，媒体/探测两条已在
// Windows 真跑，公司侧边车这两条仍只覆盖 POSIX；缺口见
// docs/verification/company-sidecar-windows-gap.md。
if (process.platform === 'win32') {
  console.log('SKIP independent-company-startup.test.mjs: 依赖 POSIX 的 /bin/bash + .venv-litellm/bin/litellm + 可捕获 SIGTERM；Windows 未覆盖（缺口见 docs/verification/company-sidecar-windows-gap.md）');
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
