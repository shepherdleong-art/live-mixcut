import { processLifecycle } from '../process-lifecycle.ts';

type MediaLane = 'export' | 'proxy' | 'interactive' | 'analysis';

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

class MediaLanePool {
  private active = 0;
  private readonly queue: Waiter[] = [];
  readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (processLifecycle.shuttingDown || signal?.aborted) return Promise.reject(abortError());
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      waiter.onAbort = () => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        reject(abortError());
      };
      signal?.addEventListener('abort', waiter.onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  private release(): void {
    while (this.queue.length) {
      const next = this.queue.shift()!;
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      if (next.signal?.aborted || processLifecycle.shuttingDown) {
        next.reject(abortError());
        continue;
      }
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }
}

function configuredLimit(environment: string, fallback: number): number {
  const value = Number(process.env[environment] ?? fallback);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export const mediaWorkPools: Record<MediaLane, MediaLanePool> = {
  export: new MediaLanePool(configuredLimit('CREATIVE_STUDIO_EXPORT_ENCODER_CONCURRENCY', 2)),
  proxy: new MediaLanePool(configuredLimit('CREATIVE_STUDIO_PROXY_CONCURRENCY', 4)),
  interactive: new MediaLanePool(configuredLimit('CREATIVE_STUDIO_INTERACTIVE_MEDIA_CONCURRENCY', 2)),
  // 素材分析的本机解码（ffmpeg 抽帧 + sharp 渲染）单独限并发：
  // 在线调用并发自适应到 10～12 时，同时解码的素材数量仍有硬上限。
  analysis: new MediaLanePool(configuredLimit('CREATIVE_STUDIO_MATERIAL_DECODE_CONCURRENCY', 4)),
};

export function withMediaLane<T>(lane: MediaLane, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return mediaWorkPools[lane].run(task, signal);
}

function abortError(): Error {
  const error = new Error('媒体任务已中止');
  error.name = 'AbortError';
  return error;
}

