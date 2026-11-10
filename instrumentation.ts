import { processLifecycle } from './lib/process-lifecycle';
const SHUTDOWN_TIMEOUT_MS = 15_000;

type GracefulShutdown = (opts: { timeoutMs: number }) => Promise<unknown>;
type ProcessSignalHost = {
  once(event: 'SIGTERM' | 'SIGINT', listener: () => void): void;
  exit(code?: number): never;
};

function registerProcessShutdownHandlers(gracefulShutdown: GracefulShutdown): void {
  if (processLifecycle.signalHandlersRegistered) return;
  processLifecycle.signalHandlersRegistered = true;
  const runtimeProcess = (globalThis as typeof globalThis & { process?: ProcessSignalHost }).process;
  if (!runtimeProcess) return;

  const handleSignal = () => {
    void gracefulShutdown({ timeoutMs: SHUTDOWN_TIMEOUT_MS }).then(
      () => runtimeProcess.exit(0),
      () => runtimeProcess.exit(0),
    );
  };
  runtimeProcess.once('SIGTERM', handleSignal);
  runtimeProcess.once('SIGINT', handleSignal);
}

/** Start only live-mixcut recovery and shared usage bookkeeping. */
export async function register(): Promise<void> {
 if (process.env.NEXT_RUNTIME !== 'nodejs') return;
 // 数据根不可用（移动硬盘没挂、链接悬空）时，getDb() 会抛 ENOENT 并让整个服务
 // 起不来，桌面端只表现为健康检查超时。先翻译成一句能照做的话。
 const { dataRootUnavailableReason } = await import('./lib/data-root');
 const unavailable = dataRootUnavailableReason();
 if (unavailable) throw new Error(unavailable);
 const { gracefulShutdown } = await import('./lib/shutdown');
 registerProcessShutdownHandlers(gracefulShutdown);
 const { getDb } = await import('./lib/db');
 const { recoverInterruptedUsageCalls, drainBillableUsageCalls } = await import('./lib/usage-ledger');
 recoverInterruptedUsageCalls(getDb());
 drainBillableUsageCalls(getDb());
 const { startBatchSchedulerAfterReadiness } = await import('./lib/live-mixcut/bootstrap');
 void startBatchSchedulerAfterReadiness();
}
