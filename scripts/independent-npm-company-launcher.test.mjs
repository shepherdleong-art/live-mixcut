// Launcher/process and public health seam. Only the external LiteLLM executable is a health-only fixture.
// POSIX-only：通过 /bin/bash 执行真实的 scripts/*-litellm.sh 启停受控旁路进程，依赖
// `.venv-litellm/bin/litellm` 布局和可捕获 SIGTERM。Windows 没有 /bin/bash，也不会
// 走这套 POSIX 启动脚本/可执行位语义，所以本用例在 Windows 未覆盖，不能算通过。
// 仓库里的 4 条独立验收中，媒体/探测两条已在 Windows 真跑；公司侧边车这两条仍只
// 覆盖 POSIX；缺口见 docs/verification/company-sidecar-windows-gap.md。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { freePort, poll } from './live-mixcut-production-fixture.mjs';

if (process.platform === 'win32') {
  console.log('SKIP independent-npm-company-launcher.test.mjs: 依赖 POSIX 的 /bin/bash + *-litellm.sh + 可捕获 SIGTERM；Windows 未覆盖（缺口见 docs/verification/company-sidecar-windows-gap.md）');
  process.exit(0);
}

const application = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-npm-company-'));
const config = path.join(application, 'config.yaml');
const runtime = path.join(application, '.venv-litellm');
const binary = path.join(runtime, 'bin/litellm');
const evidence = path.resolve('outputs/verification/pre-review-npm-company');
fs.mkdirSync(evidence, { recursive: true });
assert(!fs.existsSync(config), 'the isolated review checkout has no human config');
assert(!fs.existsSync(runtime), 'the isolated review checkout has no human LiteLLM install');
const env = { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
  CREATIVE_STUDIO_NODE: process.execPath, CREATIVE_STUDIO_LITELLM_PORT: String(await freePort()), NEXT_TELEMETRY_DISABLED: '1' };
delete env.CREATIVE_STUDIO_APPLICATION_ROOT;
const run = name => spawnSync('/bin/bash', [path.join(application, `scripts/${name}-litellm.sh`)], { env, encoding: 'utf8', timeout: 20_000 });
let app;
let appOrigin;
let logs = '';
const report = { dataRoot: root, application, checks: [] };
async function stopApp() {
  if (!app || app.exitCode !== null) return;
  const owned = app;
  owned.kill('SIGTERM');
  await new Promise(resolve => { const timer=setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15000); owned.once('exit', () => { clearTimeout(timer); resolve(); }); });
  assert.equal(owned.exitCode, 0);
  await poll(async () => { try { await fetch(`${appOrigin}/api/company-provider/health`); return false; } catch { return true; } }, 'npm launcher service port closes', 10000);
}
try {
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, `#!${process.execPath}\nconst http=require('node:http');const port=Number(process.argv[process.argv.indexOf('--port')+1]);console.log(JSON.stringify({config:process.argv[process.argv.indexOf('--config')+1]}));http.createServer((req,res)=>{if(req.url!='/health/liveliness')throw Error('unexpected paid/model request');res.writeHead(200).end('{}');}).listen(port,'127.0.0.1');\n`, { mode: 0o755 });
  fs.writeFileSync(config, 'model_list: []\n');
  const started = run('start');
  assert.equal(started.status, 0, started.stderr);
  assert(!fs.existsSync(path.join(root, 'config.yaml')), 'configuration is deliberately only in project root');
  assert(fs.existsSync(path.join(root, 'storage/run/stack.json')), 'the real sidecar launcher recorded its owned process');
  const port = await freePort();
  app = spawn(process.execPath, ['scripts/run-next.mjs', 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    { cwd: application, env, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.on('data', chunk => { logs += chunk; });
  app.stderr.on('data', chunk => { logs += chunk; });
  const origin = `http://127.0.0.1:${port}`;
  appOrigin = origin;
  await poll(async () => { try { return (await fetch(`${origin}/api/company-provider/health`)).ok; } catch { return false; } }, 'real npm start launcher boot', 60_000);
  const response = await fetch(`${origin}/api/company-provider/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  report.health = health;
  assert.equal(health.status, 'ready', `healthy owned proxy with project config is usable from npm launcher: ${JSON.stringify(health)}`);
  report.checks.push('project config is discovered by real npm start launcher');
  console.log('PASS npm launcher project config and owned company proxy');
  await stopApp(); run('stop');
  // A caller's explicit application root must survive the shared dev launcher.
  const override = path.join(root, 'explicit-application');
  fs.mkdirSync(override); fs.writeFileSync(path.join(override, 'config.yaml'), 'model_list: []\n');
  fs.writeFileSync(path.join(root, 'config.yaml'), 'model_list: []\n');
  const restarted = run('start'); assert.equal(restarted.status, 0, restarted.stderr);
  const receipts = fs.readFileSync(path.join(root, 'storage/logs/litellm.out.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(receipts[0].config, config, 'the first sidecar uses the project fallback');
  assert.equal(receipts.at(-1).config, path.join(root, 'config.yaml'), 'data-root config wins while both config files exist');
  report.configReceipts = receipts;
  fs.rmSync(config);
  fs.rmSync(path.join(root, 'config.yaml'));
  const devPort = await freePort();
  appOrigin = `http://127.0.0.1:${devPort}`;
  app = spawn(process.execPath, ['scripts/run-next.mjs', 'dev', '--hostname', '127.0.0.1', '--port', String(devPort)], {
    cwd: application, env: { ...env, CREATIVE_STUDIO_APPLICATION_ROOT: override }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout.on('data', chunk => { logs += chunk; }); app.stderr.on('data', chunk => { logs += chunk; });
  let overrideHealth;
  await poll(async () => {
    try { const response = await fetch(`http://127.0.0.1:${devPort}/api/company-provider/health`); if (!response.ok) return false; overrideHealth = await response.json(); return overrideHealth.status === 'ready'; }
    catch { return false; }
  }, 'real npm dev explicit application override', 60000);
  report.overrideHealth = overrideHealth;
  report.checks.push('real npm dev retains explicit application root; real sidecar start still accepts data-root config');
  console.log('PASS npm dev explicit override and data-root sidecar config');
} catch (error) {
  report.error = error.stack || String(error);
  throw error;
} finally {
  await stopApp();
  report.appExitCode = app?.exitCode;
  const stopped = run('stop');
  report.sidecarStopExitCode = stopped.status;
  report.stateRemoved = !fs.existsSync(path.join(root, 'storage/run/stack.json'));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(runtime, { recursive: true, force: true });
  fs.rmSync(config, { force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
