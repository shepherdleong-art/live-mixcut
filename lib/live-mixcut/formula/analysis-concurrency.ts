/**
 * 素材画面分析的在线调用自适应并发。
 *
 * 移植第一阶段写脚本的调速机制（`lib/live-mixcut/viral/copy-run.ts` 的
 * `AdaptiveCopyLimiter` + `copywriter.ts` 的带抖动退避），按本单要求补三处差异：
 * 1. 遇限流/超时**减半**（旧实现直接压到 1）；
 * 2. 恢复不靠全局定时器，按下次恢复时间惰性判断，避免长跑里
 *    一直挂着一个 setInterval，也避免没在跑的时候凭空涨并发；
 * 3. 成功/失败按**每次真实上游调用**计数，而不是每个素材任务（一条素材可能有
 *    1 次画面 + 2 次边界调用）。
 *
 * 进程内按 provider 共享：同一供应商的多个批次共用一个额度，重启不保留降速状态
 * （冷启动回到初始 4 路）。
 */
import { positiveInt } from '../../positive-int.ts';
import { isProviderDiagnosticError } from '../../script-providers/error-diagnostics.ts';

export const ANALYSIS_CONCURRENCY_DEFAULT_INITIAL = 4;
export const ANALYSIS_CONCURRENCY_DEFAULT_MAX = 12;
export const ANALYSIS_CONCURRENCY_DEFAULT_SUCCESS_STREAK = 4;
export const ANALYSIS_CONCURRENCY_DEFAULT_RECOVERY_MS = 60_000;
export const ANALYSIS_CONCURRENCY_DEFAULT_DELAYS_MS: readonly number[] = [2_000, 10_000, 30_000];
export const ANALYSIS_CONCURRENCY_DEFAULT_THROTTLE_DEDUPE_MS = 1_000;

export interface AnalysisConcurrencyConfig {
  /** 起始并发，也是降速后恢复的上限。 */
  initial: number;
  /** 连续成功后逐步升到的配置上限。 */
  max: number;
  /** 连续多少次真实调用成功升一档。 */
  successStreak: number;
  rateLimitDelaysMs: readonly number[];
  /** 限流后多久恢复一档（每次翻倍，回到 initial 为止）。 */
  recoveryMs: number;
  /**
   * 同一波并发请求会一起收到 429。一次降速窗口内只减半一次，
   * 否则 4 路同时 429 会连环压到 1（旧实现就是直接压到 1）。
   */
  throttleDedupeMs: number;
  /** 抖动系数，默认 0.5–1.5；夹在 [0.1, 2]。 */
  jitter?: () => number;
  now?: () => number;
}

export function analysisConcurrencyConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): AnalysisConcurrencyConfig {
  const initial = positiveInt(env.CREATIVE_STUDIO_ANALYSIS_CONCURRENCY_INITIAL, ANALYSIS_CONCURRENCY_DEFAULT_INITIAL, 64);
  const max = Math.max(initial, positiveInt(env.CREATIVE_STUDIO_ANALYSIS_CONCURRENCY_MAX, ANALYSIS_CONCURRENCY_DEFAULT_MAX, 64));
  return {
    initial,
    max,
    successStreak: positiveInt(env.CREATIVE_STUDIO_ANALYSIS_CONCURRENCY_SUCCESS_STREAK, ANALYSIS_CONCURRENCY_DEFAULT_SUCCESS_STREAK, 64),
    rateLimitDelaysMs: ANALYSIS_CONCURRENCY_DEFAULT_DELAYS_MS,
    recoveryMs: positiveInt(env.CREATIVE_STUDIO_ANALYSIS_RECOVERY_MS, ANALYSIS_CONCURRENCY_DEFAULT_RECOVERY_MS, 600_000),
    throttleDedupeMs: ANALYSIS_CONCURRENCY_DEFAULT_THROTTLE_DEDUPE_MS,
  };
}

interface AnalysisWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
  onAbort: () => void;
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('画面分析已停止');
  error.name = 'AbortError';
  return error;
}

/** 批次和供应商各持一份额度，等待者按入队顺序领取并可随时取消。 */
export class AnalysisPermitPool {
  private active = 0;
  private readonly waiters: AnalysisWaiter[] = [];
  private readonly limit: () => number;

  constructor(limit: () => number) { this.limit = limit; }

  get activeCount(): number { return this.active; }

  async acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.active < this.limit() && !this.waiters.length) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: AnalysisWaiter = {
        resolve, reject, signal,
        onAbort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(abortError(signal));
        },
      };
      this.waiters.push(waiter);
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      this.pump();
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    this.pump();
  }

  pump(): void {
    while (this.active < this.limit() && this.waiters.length) {
      const waiter = this.waiters.shift()!;
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal.aborted) { waiter.reject(abortError(waiter.signal)); continue; }
      this.active += 1;
      waiter.resolve();
    }
  }
}

export class AdaptiveAnalysisLimiter {
  initial: number;
  max: number;
  successStreak: number;
  rateLimitDelaysMs: readonly number[];
  recoveryMs: number;
  throttleDedupeMs: number;
  private jitter: () => number;
  private now: () => number;
  private currentLimit: number;
  private readonly permits = new AnalysisPermitPool(() => this.currentLimit);
  private streak = 0;
  private lastReductionAt: number | null = null;
  private nextRecoveryAt: number | null = null;

  constructor(config: Partial<AnalysisConcurrencyConfig> = {}) {
    const initial = positiveInt(config.initial, ANALYSIS_CONCURRENCY_DEFAULT_INITIAL, 64);
    this.initial = initial;
    this.max = Math.max(initial, positiveInt(config.max, ANALYSIS_CONCURRENCY_DEFAULT_MAX, 64));
    this.successStreak = positiveInt(config.successStreak, ANALYSIS_CONCURRENCY_DEFAULT_SUCCESS_STREAK, 64);
    this.rateLimitDelaysMs = config.rateLimitDelaysMs ?? ANALYSIS_CONCURRENCY_DEFAULT_DELAYS_MS;
    this.recoveryMs = positiveInt(config.recoveryMs, ANALYSIS_CONCURRENCY_DEFAULT_RECOVERY_MS, 600_000);
    this.throttleDedupeMs = Number.isSafeInteger(config.throttleDedupeMs) && Number(config.throttleDedupeMs) >= 0
      ? Number(config.throttleDedupeMs) : ANALYSIS_CONCURRENCY_DEFAULT_THROTTLE_DEDUPE_MS;
    this.jitter = config.jitter ?? (() => 0.5 + Math.random());
    this.now = config.now ?? Date.now;
    this.currentLimit = initial;
  }

  get limit(): number { return this.currentLimit; }

  get activeCount(): number { return this.permits.activeCount; }

  /**
   * 显式配置（测试或运营覆盖）：只改配置并重新从 initial 起步，**不换实例**。
   * 同一供应商的在飞/排队请求仍共用同一个额度，不会被替换成第二份 limiter。
   */
  reconfigure(overrides: Partial<AnalysisConcurrencyConfig>): void {
    if (overrides.initial !== undefined) this.initial = positiveInt(overrides.initial, this.initial, 64);
    this.max = Math.max(this.initial, positiveInt(
      overrides.max ?? this.max, ANALYSIS_CONCURRENCY_DEFAULT_MAX, 64,
    ));
    if (overrides.successStreak !== undefined) {
      this.successStreak = positiveInt(overrides.successStreak, this.successStreak, 64);
    }
    if (overrides.rateLimitDelaysMs !== undefined) this.rateLimitDelaysMs = overrides.rateLimitDelaysMs;
    if (overrides.recoveryMs !== undefined) {
      this.recoveryMs = positiveInt(overrides.recoveryMs, this.recoveryMs, 600_000);
    }
    if (overrides.throttleDedupeMs !== undefined) {
      this.throttleDedupeMs = Number.isSafeInteger(overrides.throttleDedupeMs) && Number(overrides.throttleDedupeMs) >= 0
        ? Number(overrides.throttleDedupeMs) : this.throttleDedupeMs;
    }
    if (overrides.jitter !== undefined) this.jitter = overrides.jitter;
    if (overrides.now !== undefined) this.now = overrides.now;
    this.currentLimit = this.initial;
    this.streak = 0;
    this.lastReductionAt = null;
    this.nextRecoveryAt = null;
    this.permits.pump();
  }

  /** 限流或超时：减半（下限 1），清零成功计数，等待恢复窗口。 */
  throttle(): void {
    this.streak = 0;
    const at = this.now();
    // 一波并发请求会同时收到 429：同一个降速窗口内只减半一次。
    if (this.lastReductionAt !== null && at - this.lastReductionAt < this.throttleDedupeMs) return;
    this.lastReductionAt = at;
    this.nextRecoveryAt = at + this.recoveryMs;
    this.currentLimit = Math.max(1, Math.floor(this.currentLimit / 2));
  }

  /** 一次真实上游调用成功：连续成功后升一档，最多到配置上限。 */
  success(): void {
    this.recoverIfDue();
    this.streak += 1;
    if (this.streak >= this.successStreak && this.currentLimit < this.max) {
      this.currentLimit += 1;
      this.streak = 0;
      this.permits.pump();
    }
  }

  /** 退避延迟：base × jitter，最小 50ms；抖动夹在 [0.1, 2]。 */
  backoffMs(attempt: number): number {
    const index = Math.max(0, Math.min(this.rateLimitDelaysMs.length - 1, Math.floor(attempt)));
    const base = Math.max(0, Math.floor(Number(this.rateLimitDelaysMs[index]) || 0));
    if (!base) return 0;
    const raw = Number(this.jitter());
    const factor = Math.max(0.1, Math.min(2, Number.isFinite(raw) ? raw : 1));
    return Math.max(50, Math.round(base * factor));
  }

  async acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.recoverIfDue();
    await this.permits.acquire(signal);
  }

  release(): void {
    this.permits.release();
  }

  /** 限流后的恢复：每个 recoveryMs 窗口恢复一档（翻倍，回到 initial 为止）。 */
  private recoverIfDue(): void {
    if (this.nextRecoveryAt === null) return;
    if (this.currentLimit >= this.initial) { this.nextRecoveryAt = null; return; }
    const at = this.now();
    if (at < this.nextRecoveryAt) return;
    this.currentLimit = Math.min(this.initial, this.currentLimit * 2);
    this.nextRecoveryAt = this.currentLimit < this.initial ? at + this.recoveryMs : null;
    this.permits.pump();
  }
}

const providerLimiters = new Map<string, AdaptiveAnalysisLimiter>();

/** 原声识别按冻结的端点共享额度，与画面供应商的配置行独立。 */
export function speechAnalysisProviderKey(endpointHash: string): string {
  return `asr:${endpointHash}`;
}

/**
 * 按供应商取共享 limiter。同一供应商永远是同一个实例，跨任务、跨批次共享额度；
 * 显式 `overrides`（测试或运营配置）只重置这个实例的配置与自适应状态，绝不重建第二份，
 * 否则同一供应商会各自持有一份额度，进度里读到的也不是实际在用的那一份。
 */
export function analysisLimiterFor(providerId: string, overrides?: Partial<AnalysisConcurrencyConfig>): AdaptiveAnalysisLimiter {
  const key = providerId || 'default';
  const existing = providerLimiters.get(key);
  if (existing) {
    if (overrides) existing.reconfigure(overrides);
    return existing;
  }
  const limiter = new AdaptiveAnalysisLimiter({ ...analysisConcurrencyConfigFromEnv(), ...(overrides ?? {}) });
  providerLimiters.set(key, limiter);
  return limiter;
}

export function currentAnalysisConcurrency(providerId: string): number {
  return providerLimiters.get(providerId || 'default')?.limit
    ?? analysisConcurrencyConfigFromEnv().initial;
}

/** 测试专用：清空进程内降速状态，等价于冷启动。 */
export function resetAnalysisConcurrencyForTest(): void {
  providerLimiters.clear();
}

/**
 * 限流：429、明确的服务繁忙/排队上限、以及超时。超时以前不算限流
 * （旧 `isRateLimitError` 只认 429/限流），规格要求它同样触发降速。
 */
export function isAnalysisThrottleError(error: unknown): boolean {
  if (isProviderDiagnosticError(error)) return error.category === 'rate_limited' || error.category === 'timeout';
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : '';
  return /(^|\D)429(\D|$)|rate.?limit|too many requests|限流|服务繁忙|服务器繁忙|temporarily unavailable|overloaded|并发.{0,12}(?:上限|超限)|(?<!connection )timeout|timed out|超时/i
    .test(message);
}

/** 瞬时错误：限流之外还包括 5xx 与网络中断；这类只重试一次，不降速。 */
export function isAnalysisTransientError(error: unknown): boolean {
  if (isAnalysisThrottleError(error)) return true;
  if (isProviderDiagnosticError(error)) return error.category === 'network_error' || error.category === 'server_error';
  const message = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : '';
  return /\b5\d\d\b|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|fetch failed/i.test(message);
}
