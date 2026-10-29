// Run after npm run build. Validate shipped API contracts, including clean git-archive builds.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const base = '/api/live-mixcut/batches/[id]';
const contracts = [
  ['GET', `${base}/formula/outputs/[planId]/manual-audio`],
  ['GET', `${base}/formula/outputs/[planId]/narration`],
  ['GET', `${base}/formula/outputs/[planId]/preview/media`],
  ['GET', `${base}/formula/outputs/[planId]/preview`],
  ['POST', `${base}/formula/outputs/[planId]/restore-line`],
  ['GET', `${base}/formula/outputs/[planId]/selection`],
  ['GET', `${base}/outputs/[planId]/arrangement`],
  ['POST', `${base}/outputs/[planId]/clips`],
  ['GET', `${base}/outputs/[planId]/media`],
  ['GET', `${base}/outputs/[planId]/packaging-preview`],
  ['POST', `${base}/outputs/review`],
];
const manifest = JSON.parse(fs.readFileSync(path.join(buildRoot, '.next/server/app-paths-manifest.json'), 'utf8'));
for (const [, route] of contracts) assert(manifest[`${route}/route`], `生产构建缺少审片/预览公开接口 ${route}`);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-output-api-'));
const standalone = path.join(buildRoot, '.next/standalone');
let logs = '';
let origin;
const server = spawn(process.execPath, [path.join(standalone, 'runtime/server-entry.js')], {
  cwd: standalone,
  env: { ...process.env, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '0',
    LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
    CREATIVE_STUDIO_SERVER_ROOT: standalone, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', chunk => {
  logs += chunk.toString();
  const match = logs.match(/__CREATIVE_STUDIO_READY__ (\{[^\n]+\})/);
  if (match) origin = `http://127.0.0.1:${JSON.parse(match[1]).port}`;
});
server.stderr.on('data', chunk => { logs += chunk.toString(); });
try {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`生产服务提前退出: ${logs}`);
    if (origin) {
      try { if ((await fetch(origin)).ok) break; } catch { /* startup */ }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(origin, `生产服务未启动: ${logs}`);
  for (const [method, route] of contracts) {
    const url = `${origin}${route.replace('[id]', 'missing-batch').replace('[planId]', 'missing-output')}`;
    const response = await fetch(url, { method, ...(method === 'POST' ? {
      headers: { 'Content-Type': 'application/json' }, body: '{}',
    } : {}), signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, 400, `${method} ${route} 应返回缺少项目的接口错误`);
    const body = await response.json();
    assert.match(body.message, /缺少.*项目|缺少 projectId/, route);
  }
  console.log('PASS shipped output APIs: preview, editing, narration, packaging and review error contracts');
} finally {
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await Promise.race([once(server, 'exit'), new Promise(resolve => { const timer = setTimeout(resolve, 10_000); timer.unref(); })]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  fs.rmSync(root, { recursive: true, force: true });
}
