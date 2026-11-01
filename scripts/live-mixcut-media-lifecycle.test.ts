import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-media-lifecycle-'));
const ffprobe = path.join(root, 'ffprobe-wrapper');
const ffmpeg = path.join(root, 'ffmpeg-wrapper');
const probePid = path.join(root, 'probe.pid');
const scenePid = path.join(root, 'scene.pid');
const script = (pidFile: string) => `#!/bin/sh
if [ "$1" = "-version" ]; then exit 0; fi
echo $$ > '${pidFile}'
exec sleep 60
`;
fs.writeFileSync(ffprobe, script(probePid), { mode: 0o755 });
fs.writeFileSync(ffmpeg, script(scenePid), { mode: 0o755 });
process.env.CREATIVE_STUDIO_FFPROBE = ffprobe;
process.env.CREATIVE_STUDIO_FFMPEG = ffmpeg;

const { processLifecycle } = await import('../lib/process-lifecycle.ts');
const { probeAudioChannels } = await import('../lib/media-core/audio-channels.ts');
const { detectVideoScenes } = await import('../lib/media-core/scene-detect.ts');

async function waitFor(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

try {
  const probeController = new AbortController();
  const probing = probeAudioChannels('fixture.wav', { signal: probeController.signal });
  await waitFor(() => fs.existsSync(probePid) && processLifecycle.ffmpegProcesses.size === 1,
    'audio probe child was not registered');
  const probeProcess = Number(fs.readFileSync(probePid, 'utf8'));
  probeController.abort();
  assert.equal(await probing, 0);
  assert.equal(processLifecycle.ffmpegProcesses.size, 0, 'audio probe must close before settling');
  assert.equal(alive(probeProcess), false, 'audio probe child must be reaped');

  const sceneController = new AbortController();
  const detecting = detectVideoScenes({
    filePath: 'fixture.mp4', durationUs: 1_000_000, signal: sceneController.signal,
  });
  await waitFor(() => fs.existsSync(scenePid) && processLifecycle.ffmpegProcesses.size === 1,
    'scene child was not registered');
  const sceneProcess = Number(fs.readFileSync(scenePid, 'utf8'));
  sceneController.abort();
  await assert.rejects(detecting, (error: unknown) => (error as Error).name === 'AbortError');
  assert.equal(processLifecycle.ffmpegProcesses.size, 0, 'scene child must close before rejecting');
  assert.equal(alive(sceneProcess), false, 'scene child must be reaped');

  console.log('live-mixcut media lifecycle: audio probe and scene ffmpeg are owned, aborted and reaped');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
