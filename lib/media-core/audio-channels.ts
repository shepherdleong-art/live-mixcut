import { resolveFfprobePath, spawnMediaProcess } from './../ffmpeg.ts';

const CHANNEL_PROBE_TIMEOUT_MS = 10_000;

/**
 * Read the channel count of a file's first audio stream.
 *
 * Audio-only inputs (narration WAVs, music beds) have no video stream, so
 * `probeVideoMedia` rejects them. The upmix chain needs a real count to pick
 * between duplicating a mono source and passing a stereo pair through, so this
 * probe stays deliberately narrow. Returns 0 when the count cannot be read.
 */
export function probeAudioChannels(filePath: string, options: { signal?: AbortSignal } = {}): Promise<number> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnMediaProcess>['child'];
    let signal: AbortSignal;
    try {
      const owned = spawnMediaProcess(resolveFfprobePath(), ['-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=channels', '-of', 'csv=p=0', filePath], options.signal);
      child = owned.child;
      signal = owned.signal;
    } catch { resolve(0); return; }
    let out = '';
    let settled = false;
    let timedOut = false;
    let spawnError = false;
    const finish = (channels: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(channels);
    };
    const onAbort = () => { child.kill('SIGKILL'); };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, CHANNEL_PROBE_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    child.stdout?.on('data', (chunk) => { out += String(chunk); });
    child.once('error', () => { spawnError = true; });
    child.once('close', () => {
      if (timedOut || spawnError || signal.aborted) { finish(0); return; }
      const channels = Number.parseInt(out.trim(), 10);
      finish(Number.isFinite(channels) && channels > 0 ? channels : 0);
    });
  });
}
