import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeStackState } from './runtime/stack-state.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-proxy-port-'));
const env = { ...process.env, LIVE_MIXCUT_DATA_ROOT: root };
delete env.CREATIVE_STUDIO_LITELLM_PORT;
const status = async () => (await promisify(execFile)(process.execPath,
  ['scripts/windows/litellm.mjs', 'status'], { env, windowsHide: true })).stdout;
const server = http.createServer((req, res) => {
  assert.equal(req.url, '/health/liveliness');
  res.writeHead(200).end('{}');
});
try {
  writeStackState(root, { litellmPid: 0 });
  assert.match(await status(), /port=4001 /);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  writeStackState(root, { litellmPid: process.pid, proxyPort: port });
  const file = path.join(root, '.env.local');
  fs.writeFileSync(file, `CREATIVE_STUDIO_LITELLM_PORT="${port}"\r\n`);
  assert.match(await status(), /已就绪.*health=ok/);
  fs.writeFileSync(file, 'CREATIVE_STUDIO_LITELLM_PORT=4001\n');
  env.CREATIVE_STUDIO_LITELLM_PORT = String(port);
  assert.match(await status(), /已就绪.*health=ok/);
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
