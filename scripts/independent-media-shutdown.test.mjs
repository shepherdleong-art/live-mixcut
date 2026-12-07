// Observe a real FFmpeg worker at the OS process boundary, then signal the supported service.
// 跨平台：POSIX 用 `#!/bin/sh` 包装器 + /bin/ps + 可捕获 SIGTERM；Windows 不能 spawn
// shebang 脚本、SIGTERM 也等价 TerminateProcess，所以改用 NODE_OPTIONS 预载的
// windows-media-wrapper-hook.mjs（仍然 spawn 真 FFmpeg 子进程）+ 进程树观察 +
// 应用实际的 /api/shutdown 契约。两种分支都断言真实媒体子进程在服务退出前被回收。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import ffmpeg from 'ffmpeg-static';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
import { listProcessTree, processAlive } from './process-tree-observation.mjs';

const isWindows = process.platform === 'win32';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcut-media-signal-'));
const wrapper = path.join(directory, 'realtime-ffmpeg');
const quote = text => `'${text.replaceAll("'", "'\"'\"'")}'`;
// POSIX：慢速真实解码，shutdown 时机确定；没有伪造媒体输出。
if (!isWindows) fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(ffmpeg)} -re "$@"\n`, { mode: 0o755 });
// Windows：包装器进程不可行（Node 会先解析 `-y`/`-ss`/`-version` 等参数），
// 改由预载模块在 spawn 边界注入 `-re`；子进程仍是真实 FFmpeg，PID/退出码/stderr 均为真。
const wrapperEnv = isWindows
  ? {
    CREATIVE_STUDIO_FFMPEG: ffmpeg,
    NODE_OPTIONS: `--import ${pathToFileURL(path.resolve('scripts/windows-media-wrapper-hook.mjs')).href}`,
    LIVE_MIXCUT_WRAPPER_FFMPEG: ffmpeg,
    LIVE_MIXCUT_WRAPPER_FFMPEG_MODE: 'realtime',
  }
  : { CREATIVE_STUDIO_FFMPEG: wrapper };
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/06-recovery/media',
  env: wrapperEnv });
const report = { platform: process.platform, wrapper: isWindows ? 'node --import windows-media-wrapper-hook.mjs' : wrapper };
// 真实媒体子进程：POSIX 是包装器 exec 后的 FFmpeg；Windows 是应用直接 spawn 的真 FFmpeg。
const mediaChild = () => listProcessTree()
  .find(entry => entry.ppid === fixture.serverProcess.pid && entry.command.includes('ffmpeg'));
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'MEDIA06' });
  await fixture.request(`${context.base}/formula/generation${context.q}`, {
    requestKey: 'media-shutdown', settingsId: context.settings.saved.id, expectedInputRevision: context.settings.inputRevision,
  });
  const server = fixture.serverProcess;
  // 进程内调度器的兜底唤醒间隔是 30s（生成请求创建的任务最多等一个间隔），
  // 观察窗口必须覆盖它，否则会把「还没开始」误判成「没有媒体子进程」。
  const media = await poll(mediaChild, 'actual app FFmpeg child', 60_000);
  assert.equal(processAlive(media.pid), true, 'the actual media child is running before shutdown');
  assert.equal(media.ppid, server.pid, 'the media child really belongs to the production service process');
  const task = (await fixture.request(`${context.base}/tasks${context.q}`)).tasks.find(item => item.status === 'running');
  assert(task);
  const priorAttempt = task.attempts.find(item => item.status === 'running');
  assert(priorAttempt);
  const exited = once(server, 'exit');
  let shutdown;
  if (isWindows) {
    // Windows 的 SIGTERM 是 TerminateProcess，应用没有机会落账；走公开的优雅退出接口。
    const response = await fetch(`${fixture.origin}/api/shutdown`, { method: 'POST' });
    assert(response.ok, await response.clone().text());
    shutdown = await response.json();
  } else {
    server.kill('SIGTERM');
  }
  const [code, signal] = await exited;
  const exitAt = Date.now();
  // 这条用例真正要验证的东西：服务退出前，真实媒体子进程树已经被回收。
  assert.equal(processAlive(media.pid), false, 'the actual media child must be reaped before the app exits');
  assert.equal(listProcessTree().some(entry => entry.ppid === server.pid && entry.command.includes('ffmpeg')), false,
    'no FFmpeg child of the service survives its exit');
  if (isWindows) {
    assert.equal(shutdown.stopped, true, 'graceful shutdown drains all owned work');
    assert.equal(shutdown.pendingTasks, 0);
  }
  Object.assign(report, { media, code, signal, exitAt, taskId: task.id, childReapedAtExit: true, shutdown });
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
  console.log(`PASS actual FFmpeg child (${process.platform}) drains before service exit and interrupted source preparation recovers`);
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  await fixture.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
