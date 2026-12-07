// Observe a real FFmpeg worker at the OS process boundary, then signal the supported service.
// POSIX-only: /bin/ps 观察真实媒体子进程树、#!/bin/sh 包装器拖慢解码、可捕获 SIGTERM。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import ffmpeg from 'ffmpeg-static';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';

// Windows 的 SIGTERM 等价于 TerminateProcess，应用没有机会在退出前回收媒体子进程；
// 该平台对应的「服务退出前先落账」契约由 independent-inflight-shutdown 用 /api/shutdown 覆盖。
if (process.platform === 'win32') {
  console.log('SKIP independent-media-shutdown.test.mjs: 该用例验证 POSIX 信号语义（/bin/ps + #!/bin/sh + SIGTERM），Windows 走 /api/shutdown（见 independent-inflight-shutdown）');
  process.exit(0);
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-media-signal-'));
const wrapper = path.join(directory, 'realtime-ffmpeg');
const quote = text => `'${text.replaceAll("'", "'\"'\"'")}'`;
// Slow actual decoding to real time so shutdown is deterministic. No media output is mocked.
fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(ffmpeg)} -re "$@"\n`, { mode: 0o755 });
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/06-recovery/media',
  env: { CREATIVE_STUDIO_FFMPEG: wrapper } });
const report = {};
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'MEDIA06' });
  await fixture.request(`${context.base}/formula/generation${context.q}`, {
    requestKey: 'media-shutdown', settingsId: context.settings.saved.id, expectedInputRevision: context.settings.inputRevision,
  });
  const server = fixture.serverProcess;
  const media = await poll(() => {
    const processList = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' });
    assert.equal(processList.status, 0, processList.stderr);
    return processList.stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
      .map(([, pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command }))
      .find(child => child.parent === server.pid && child.command.includes('ffmpeg'));
  }, 'actual app FFmpeg child', 20_000);
  const task = (await fixture.request(`${context.base}/tasks${context.q}`)).tasks.find(item => item.status === 'running');
  assert(task);
  const priorAttempt = task.attempts.find(item => item.status === 'running');
  assert(priorAttempt);
  const exited = once(server, 'exit'); server.kill('SIGTERM');
  const [code, signal] = await exited;
  const exitAt = Date.now();
  assert.equal(alive(media.pid), false, 'the actual media child must be reaped before the app exits');
  Object.assign(report, { media, code, signal, exitAt, taskId: task.id, childReapedAtExit: true });
  await new Promise(resolve => setTimeout(resolve, 200));
  await fixture.start();
  const resumed = await fixture.request(`/api/live-mixcut/tasks/${task.id}${context.q}`);
  const prior = resumed.attempts.find(item => item.id === priorAttempt.id);
  assert.equal(prior.status, 'interrupted');
  assert(Date.parse(prior.finishedAt) <= exitAt);
  await poll(async () => {
    const workspace = await fixture.request(`${context.base}/workspace${context.q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
    return workspace.formulaGeneration?.ready === 1;
  }, 'interrupted actual-media task recovers', 90_000);
  const completed = await fixture.request(`/api/live-mixcut/tasks/${task.id}${context.q}`);
  assert.equal(completed.status, 'succeeded');
  assert.equal(completed.attemptCount, 2);
  Object.assign(report, { prior, completed, recovered: true });
  console.log('PASS actual FFmpeg child drains before signal exit and interrupted source preparation recovers');
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  await fixture.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
