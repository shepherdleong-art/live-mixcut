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
 const { gracefulShutdown } = await import('./lib/shutdown');
 registerProcessShutdownHandlers(gracefulShutdown);
 const { getDb } = await import('./lib/db');
 const { recoverInterruptedUsageCalls, drainBillableUsageCalls } = await import('./lib/usage-ledger');
 recoverInterruptedUsageCalls(getDb());
 drainBillableUsageCalls(getDb());
 const { startBatchSchedulerAfterReadiness } = await import('./lib/live-mixcut/bootstrap');
 void startBatchSchedulerAfterReadiness();
}
