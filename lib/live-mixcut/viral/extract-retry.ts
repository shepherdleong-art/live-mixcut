import { BatchDomainError } from '../errors.ts';
import {
  isProviderDiagnosticError,
  normalizeProviderError,
  ProviderDiagnosticError,
  type ProviderErrorCategory,
} from '../../script-providers/error-diagnostics.ts';
import { AdaptiveAnalysisLimiter } from '../formula/analysis-concurrency.ts';
import { VIRAL_EXTRACT_CONCURRENCY } from './extract-estimate.ts';

export interface ViralExtractConcurrencyOptions {
  initial?: number;
  max?: number;
  successStreak?: number;
  throttleDedupeMs?: number;
}

export interface ViralExtractRetryOptions {
  retryAmbiguousCompany400?: boolean;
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
  const cap = VIRAL_EXTRACT_CONCURRENCY;
  const initial = Math.max(1, Math.min(cap, Math.floor(options.initial ?? cap)));
  const max = Math.max(initial, Math.min(cap, Math.floor(options.max ?? cap)));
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
  stopDispatch?: (error: Error) => void,
): Promise<T> {
  const runtime = retryRuntime(retryOptions);
  let throttleRetries = 0;
  let transientRetries = 0;
  for (;;) {
    signal.throwIfAborted();
    await limiter.acquire(signal);
    let delay: number;
    try {
      signal.throwIfAborted();
      const result = await work();
      signal.throwIfAborted();
      limiter.success();
      return result;
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      const info = viralExtractErrorInfo(error);
      const ambiguous = retryOptions.retryAmbiguousCompany400 && info.providerError?.ambiguousCompany400;
      const disposition = ambiguous ? 'throttle' : retryDisposition(info.error, info.providerError);
      if (disposition === 'throttle') limiter.throttle();
      const throttleLimit = ambiguous ? Math.min(1, runtime.maxThrottleRetries) : runtime.maxThrottleRetries;
      if (disposition === 'throttle' && throttleRetries < throttleLimit) {
        delay = jitteredDelay(delayAt(runtime.throttleDelaysMs, throttleRetries), runtime.jitter);
        throttleRetries += 1;
      } else if (disposition === 'transient' && transientRetries < runtime.maxTransientRetries) {
        delay = jitteredDelay(delayAt(runtime.transientDelaysMs, transientRetries), runtime.jitter);
        transientRetries += 1;
      } else {
        stopDispatch?.(info.error);
        throw info.error;
      }
    } finally {
      limiter.release();
    }
    await runtime.sleep(delay, signal);
  }
}

/** 每次实际请求单独领取额度，组内校验重写不占用第二层额度。 */
export type ViralExtractRequest = <R>(work: (signal: AbortSignal) => Promise<R>) => Promise<R>;

/** 保持输入顺序。终止错误先停止派发和退避，再等在飞工作收尾。 */
export async function mapViralExtractJobs<T, R>(
  items: readonly T[],
  limiter: AdaptiveAnalysisLimiter,
  retryOptions: ViralExtractRetryOptions,
  signal: AbortSignal,
  worker: (item: T, request: ViralExtractRequest, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const dispatch = new AbortController();
  const dispatchSignal = AbortSignal.any([signal, dispatch.signal]);
  const stopDispatch = (error: Error) => dispatch.abort(error);
  const request: ViralExtractRequest = work => runViralExtractRetry(
    limiter, retryOptions, dispatchSignal, () => work(dispatchSignal), stopDispatch,
  );
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, limiter.max) }, async () => {
    while (!dispatchSignal.aborted) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index]!, request, index);
      } catch (error) {
        stopDispatch(viralExtractErrorInfo(error, signal).error);
      }
    }
  });
  await Promise.all(runners);
  dispatchSignal.throwIfAborted();
  return results;
}

/** 看图请求沿用外部信号，其他批失败后已在飞的切片仍能保存断点。 */
export function mapWithViralExtractRetry<T, R>(
  items: readonly T[],
  limiter: AdaptiveAnalysisLimiter,
  retryOptions: ViralExtractRetryOptions,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  return mapViralExtractJobs(items, limiter, retryOptions, signal,
    (item, request, index) => request(() => worker(item, index)));
}
