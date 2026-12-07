let generation = 0;
const waiters = new Set<() => void>();

/** Wake the in-process batch scheduler without polling the queue every 2s. */
export function notifyBatchScheduler(): void {
  generation += 1;
  for (const wake of [...waiters]) wake();
}

/**
 * Wait for a queue/control change. The timeout is only a lease-recovery
 * safety net; normal task creation wakes the scheduler immediately.
 */
export function waitForBatchSchedulerWake(
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const observed = generation;
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      waiters.delete(check);
      resolve();
    };
    const check = (): void => {
      if (generation !== observed) finish();
    };
    const timer = setTimeout(finish, Math.max(1, timeoutMs));
    waiters.add(check);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** Test helper: clear process-wide waiter state. */
export function resetBatchSchedulerWakeForTests(): void {
  generation = 0;
  waiters.clear();
}

