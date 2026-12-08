import type Database from 'better-sqlite3';

interface SchedulerInstance {
  stopped: boolean;
  loopPromise: Promise<void> | null;
  stopController: AbortController;
}
interface SchedulerController {
  stop(): Promise<void>;
  readonly running: boolean;
}
interface ProcessLifecycle {
  databases: Map<string, Database.Database>;
  taskControllers: Set<AbortController>;
  requestControllers: Set<AbortController>;
  ffmpegProcesses: Set<{ abort(): void }>;
  schedulerInstance: SchedulerInstance | null;
  schedulerController: SchedulerController | null;
  schedulerWake: { generation: number; waiters: Set<() => void> };
  schedulerDraining: boolean;
  shutdownPromise: Promise<{ stopped: boolean; pendingTasks: number }> | null;
  shuttingDown: boolean;
  signalHandlersRegistered: boolean;
}

// Next instrumentation and route bundles can evaluate separate module copies.
// The Node process must still own exactly one set of lifecycle handles.
const host = globalThis as typeof globalThis & { __liveMixcutProcessLifecycle?: ProcessLifecycle };
export const processLifecycle: ProcessLifecycle = host.__liveMixcutProcessLifecycle ??= {
  databases: new Map(), taskControllers: new Set(), requestControllers: new Set(), ffmpegProcesses: new Set(),
  schedulerInstance: null, schedulerController: null,
  schedulerWake: { generation: 0, waiters: new Set() }, schedulerDraining: false,
  shutdownPromise: null,
  shuttingDown: false, signalHandlersRegistered: false,
};
