import { BatchDomainError } from '../errors.ts';
import {
  isProviderDiagnosticError,
  normalizeProviderError,
  ProviderDiagnosticError,
  type ProviderErrorCategory,
} from '../../script-providers/error-diagnostics.ts';
import { AdaptiveAnalysisLimiter } from '../formula/analysis-concurrency.ts';

export interface ViralExtractConcurrencyOptions {
  initial?: number;
  max?: number;
  successStreak?: number;
  throttleDedupeMs?: number;
}

export interface ViralExtractRetryOptions {
  throttleDelaysMs?: readonly number[];
  transientDelaysMs?: readonly number[];
  maxThrottleRetries?: number;
  maxTransientRetries?: number;
  jitter?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const THROTTLE_CATEGORIES = new Set<ProviderErrorCategory>([
  'rate_limited',
  'timeout',
  'company_gateway_rejected',
]);

const TRANSIENT_CATEGORIES = new Set<ProviderErrorCategory>([
  'server_error',
  'network_error',
  'empty_response',
  'invalid_json',
]);

const DEFAULT_THROTTLE_DELAYS_MS = [2_000, 10_000, 30_000] as const;
const DEFAULT_TRANSIENT_DELAYS_MS = [250, 1_000, 2_500] as const;

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException('本次提取已停止', 'AbortError');
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function delayAt(delays: readonly number[], attempt: number): number {
  const index = Math.max(0, Math.min(delays.length - 1, attempt));
  return Math.max(0, Math.floor(Number(delays[index]) || 0));
}

function jitteredDelay(base: number, jitter: () => number): number {
  if (!base) return 0;
  const raw = Number(jitter());
  const factor = Math.max(0.5, Math.min(1.5, Number.isFinite(raw) ? raw : 1));
  return Math.round(base * factor);
}

export interface ViralExtractErrorInfo {
  error: Error;
  providerError: ProviderDiagnosticError | null;
  message: string;
}

/**
 * Persist/display only locally safe labels. ProviderDiagnosticError and
 * BatchDomainError already contain local text; every other exception is
 * normalized by the provider boundary into a fixed safe hint.
 */
export function viralExtractErrorInfo(error: unknown, signal?: AbortSignal): ViralExtractErrorInfo {
  if (signal?.aborted) {
    const normalized = new ProviderDiagnosticError('cancelled', '本次提取已停止');
    return { error: normalized, providerError: normalized, message: normalized.message };
  }
  if (error instanceof BatchDomainError) {
    return { error, providerError: null, message: error.message };
  }
  const normalized = isProviderDiagnosticError(error) ? error : normalizeProviderError(error);
  return { error: normalized, providerError: normalized, message: normalized.message };
}

function retryDisposition(error: Error, providerError: ProviderDiagnosticError | null):
  'abort' | 'throttle' | 'transient' | 'terminal' {
  if (error instanceof BatchDomainError) return 'terminal';
  if (!providerError || providerError.category === 'cancelled') return 'abort';
  if (THROTTLE_CATEGORIES.has(providerError.category)) return 'throttle';
  if (TRANSIENT_CATEGORIES.has(providerError.category)) return 'transient';
  return 'terminal';
}

export function createViralExtractLimiter(options: ViralExtractConcurrencyOptions = {}): AdaptiveAnalysisLimiter {
  const initial = Math.max(1, Math.min(4, Math.floor(options.initial ?? 4)));
  const max = Math.max(initial, Math.min(4, Math.floor(options.max ?? 4)));
  return new AdaptiveAnalysisLimiter({
    initial,
    max,
    successStreak: Math.max(1, Math.floor(options.successStreak ?? 2)),
    throttleDedupeMs: options.throttleDedupeMs ?? 1_000,
  });
}

interface RetryRuntime {
  throttleDelaysMs: readonly number[];
  transientDelaysMs: readonly number[];
  maxThrottleRetries: number;
  maxTransientRetries: number;
  jitter: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

function retryRuntime(options: ViralExtractRetryOptions = {}): RetryRuntime {
  return {
    throttleDelaysMs: options.throttleDelaysMs ?? DEFAULT_THROTTLE_DELAYS_MS,
    transientDelaysMs: options.transientDelaysMs ?? DEFAULT_TRANSIENT_DELAYS_MS,
    maxThrottleRetries: Math.max(0, Math.floor(options.maxThrottleRetries ?? 3)),
    maxTransientRetries: Math.max(0, Math.floor(options.maxTransientRetries ?? 2)),
    jitter: options.jitter ?? (() => 0.5 + Math.random()),
    sleep: options.sleep ?? defaultSleep,
  };
}

/**
 * Execute one logically independent model call with category-aware retries.
 * A permit is held only for the actual request, never during backoff sleep.
 */
export async function runViralExtractRetry<T>(
  limiter: AdaptiveAnalysisLimiter,
  retryOptions: ViralExtractRetryOptions,
  signal: AbortSignal,
  work: () => Promise<T>,
  stopped: () => Error | null = () => null,
): Promise<T> {
  const runtime = retryRuntime(retryOptions);
  let throttleRetries = 0;
  let transientRetries = 0;
  for (;;) {
    signal.throwIfAborted();
    const alreadyStopped = stopped();
    if (alreadyStopped) throw alreadyStopped;
    await limiter.acquire(signal);
    try {
      const stoppedAfterWait = stopped();
      if (stoppedAfterWait) throw stoppedAfterWait;
      signal.throwIfAborted();
      const result = await work();
      signal.throwIfAborted();
      limiter.success();
      return result;
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      const info = viralExtractErrorInfo(error);
      const disposition = retryDisposition(info.error, info.providerError);
      if (disposition === 'abort' || disposition === 'terminal') throw info.error;
      if (disposition === 'throttle') {
        limiter.throttle();
        if (throttleRetries >= runtime.maxThrottleRetries) throw info.error;
        const delay = jitteredDelay(delayAt(runtime.throttleDelaysMs, throttleRetries), runtime.jitter);
        throttleRetries += 1;
        await runtime.sleep(delay, signal);
      } else {
        if (transientRetries >= runtime.maxTransientRetries) throw info.error;
        const delay = jitteredDelay(delayAt(runtime.transientDelaysMs, transientRetries), runtime.jitter);
        transientRetries += 1;
        await runtime.sleep(delay, signal);
      }
    } finally {
      limiter.release();
    }
  }
}

/**
 * Preserve input order while a shared limiter controls actual in-flight calls.
 * After the first terminal error no new work is dispatched; already-running
 * requests are allowed to settle before the error is rethrown.
 */
export async function mapWithViralExtractRetry<T, R>(
  items: readonly T[],
  limiter: AdaptiveAnalysisLimiter,
  retryOptions: ViralExtractRetryOptions,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  let fatal: Error | null = null;
  const runners = Array.from({ length: Math.max(1, limiter.max) }, async () => {
    while (!fatal) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await runViralExtractRetry(
          limiter,
          retryOptions,
          signal,
          () => worker(items[index]!, index),
          () => fatal,
        );
      } catch (error) {
        if (!fatal) fatal = viralExtractErrorInfo(error, signal).error;
      }
    }
  });
  await Promise.all(runners);
  if (fatal) throw fatal;
  return results;
}
