import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { processLifecycle } from '../lib/process-lifecycle.ts';
import { probeAudioChannels } from '../lib/media-core/audio-channels.ts';
import { detectVideoScenes } from '../lib/media-core/scene-detect.ts';

// 保持本机媒体输入打开，直到取消真实的 FFprobe / FFmpeg 子进程。
const server = createServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
const input = `http://127.0.0.1:${address.port}/input`;
const spawned: ChildProcess[] = [];
const children = channel('child_process');
const recordChild = (event: unknown) => spawned.push((event as { process: ChildProcess }).process);
children.subscribe(recordChild);

function activePid(): number {
  assert.equal(processLifecycle.ffmpegProcesses.size, 1, 'media child must be registered');
  const child = spawned.at(-1);
  assert.ok(child?.pid && child.exitCode === null && child.signalCode === null, 'media child must be running');
  return child.pid;
}

function assertReaped(pid: number) {
  assert.equal(processLifecycle.ffmpegProcesses.size, 0, 'media child must close before settling');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'media child must be reaped');
}

try {
  const probeController = new AbortController();
  const probeStarted = once(server, 'request', { signal: AbortSignal.timeout(10_000) });
  const probing = probeAudioChannels(input, { signal: probeController.signal });
  await probeStarted;
  const probePid = activePid();
  probeController.abort();
  assert.equal(await probing, 0);
  assertReaped(probePid);

  const sceneController = new AbortController();
  const sceneStarted = once(server, 'request', { signal: AbortSignal.timeout(10_000) });
  const detecting = detectVideoScenes({ filePath: input, durationUs: 1_000_000, signal: sceneController.signal });
  await sceneStarted;
  const scenePid = activePid();
  sceneController.abort();
  await assert.rejects(detecting, (error: unknown) => (error as Error).name === 'AbortError');
  assertReaped(scenePid);
  console.log('live-mixcut media lifecycle: audio probe and scene ffmpeg are owned, aborted and reaped');
} finally {
  children.unsubscribe(recordChild);
  server.closeAllConnections();
  server.close();
}
