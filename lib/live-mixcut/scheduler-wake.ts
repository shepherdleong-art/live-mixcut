import { processLifecycle } from '../process-lifecycle.ts';

function wakeState(): { generation: number; waiters: Set<() => void> } {
  return processLifecycle.schedulerWake ??= { generation: 0, waiters: new Set() };
}

/** Wake the in-process batch scheduler without polling the queue every 2s. */
export function notifyBatchScheduler(): void {
  const state = wakeState();
  state.generation += 1;
  for (const wake of [...state.waiters]) wake();
}

/** Read the current wake generation before scanning the queue so signals arriving mid-run are never lost. */
export function readBatchSchedulerWakeGeneration(): number {
  return wakeState().generation;
}

/**
 * Wait for a queue/control change. The timeout is only a lease-recovery
 * safety net; normal task creation wakes the scheduler immediately.
 */
export function waitForBatchSchedulerWake(
  timeoutMs = 30_000,
  signal?: AbortSignal,
  sinceGeneration?: number,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const state = wakeState();
  const observed = sinceGeneration ?? state.generation;
  if (state.generation !== observed) {
    return new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      state.waiters.delete(check);
      resolve();
    };
    const check = (): void => {
      if (state.generation !== observed) finish();
    };
    const timer = setTimeout(finish, Math.max(1, timeoutMs));
    state.waiters.add(check);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** Test helper: clear process-wide waiter state. */
export function resetBatchSchedulerWakeForTests(): void {
  const state = wakeState();
  state.generation = 0;
  state.waiters.clear();
}

