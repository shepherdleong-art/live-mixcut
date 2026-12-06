import { processLifecycle } from './process-lifecycle.ts';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataRoot } from './data-root.ts';
import { closeDb } from './db.ts';
import { abortRunningFfmpegProcesses, waitForFfmpegIdle } from './ffmpeg.ts';
import { abortRunningBatchTasks, getBatchSchedulerController, waitForBatchTasksIdle } from './live-mixcut/runner.ts';
import { disposePackagingStaticRenderer } from './media-core/packaging-static-render.ts';
export interface GracefulShutdownResult { stopped: boolean; pendingTasks: number }
export function stopControlledSidecar(): void {
  const stackFile = path.join(dataRoot(), 'storage', 'run', 'stack.json');
  if (!fs.existsSync(stackFile)) return;

  const stack = JSON.parse(
    fs.readFileSync(stackFile, 'utf-8').replace(/^\uFEFF/, ''),
  ) as { stopScript?: string };
  const controlledScriptsDirs = new Set([
    path.resolve(process.cwd(), 'scripts'),
    path.resolve(dataRoot(), 'scripts'),
  ]);
  if (process.env.CREATIVE_STUDIO_APPLICATION_ROOT) controlledScriptsDirs.add(path.resolve(process.env.CREATIVE_STUDIO_APPLICATION_ROOT, 'scripts'));
  const stopScript = typeof stack.stopScript === 'string' ? path.resolve(stack.stopScript) : '';
  const stopScriptName = path.basename(stopScript);
  const isControlledStopScript = controlledScriptsDirs.has(path.dirname(stopScript))
    && (stopScriptName === 'stop-stack.ps1' || stopScriptName === 'stop-litellm.sh');
  if (!isControlledStopScript || !fs.existsSync(stopScript)) return;

  if (process.platform === 'win32' && stopScriptName === 'stop-stack.ps1') {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', stopScript],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.on('error', () => undefined);
    child.unref();
  } else if (process.platform !== 'win32' && stopScriptName === 'stop-litellm.sh') {
    const child = spawn('/bin/bash', [stopScript], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
  }
}


/** Stop claims first, cancel live work and drain media children before closing SQLite. */
export function gracefulShutdown(opts: { timeoutMs: number }): Promise<GracefulShutdownResult> {
 if (processLifecycle.shutdownPromise) return processLifecycle.shutdownPromise;
 processLifecycle.shuttingDown = true;
 processLifecycle.shutdownPromise = (async () => {
  const deadline = Date.now() + Math.max(0,opts.timeoutMs);
  const remaining = () => Math.max(0,deadline - Date.now());
  const controller = getBatchSchedulerController();
  const stopped = controller?.stop();
  abortRunningBatchTasks();
  for (const controller of processLifecycle.requestControllers) controller.abort();
  abortRunningFfmpegProcesses();
  let pendingTasks = await waitForBatchTasksIdle(remaining());
  pendingTasks += await waitForFfmpegIdle(remaining());
  while (processLifecycle.requestControllers.size && remaining() > 0) {
   await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
  pendingTasks += processLifecycle.requestControllers.size;
  if (stopped) await Promise.race([stopped,new Promise<void>(resolve => {
   const timer = setTimeout(resolve,remaining()); timer.unref();
  })]);
  await disposePackagingStaticRenderer();
  closeDb();
  stopControlledSidecar();
  return { stopped: pendingTasks === 0, pendingTasks };
 })().catch(() => ({ stopped: false, pendingTasks: 1 }));
 return processLifecycle.shutdownPromise;
}
